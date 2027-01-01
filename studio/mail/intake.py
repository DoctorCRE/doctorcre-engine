from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from email.parser import HeaderParser
from hashlib import sha256
from html import unescape
import io
from itertools import islice
import json
from os.path import splitext
import re
import subprocess
from urllib.parse import parse_qs, unquote, urlencode, urlsplit
from zipfile import BadZipFile, ZipFile

from .agenda import agenda
from .engine import JobError
from .lease_text import pdf_text, structured_text
from .outlook import ADDRESS, addresses, iso
from .state import key


LEAD_LABELS = {"name": "Name", "email": "Email", "phone": "Phone",
               "street_address": "Street Address", "city": "City", "request": "Request"}
KEEP = 30 * 86400
MAIL_BATCH_SIZE = 20
MAIL_WORKERS = 4
# Waits after each refusal; the attempt after the last wait settles the row as refused.
REFUSAL_BACKOFF = (600, 3600, 6 * 3600, 86400)
MAX_REFUSAL_ATTEMPTS = len(REFUSAL_BACKOFF) + 1
REFUSAL_FIELDS = ("refusal_status", "refusal_error", "refused_at", "refusal_attempts", "next_retry_at")
UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
PAYMENT_RECEIPT_LABEL = re.compile(
    r"(?<!\S)(client|deal|(?:total\s+)?amount\s+paid|(?:net|gross)\s+amount|split\s+type|paid\s+status|date|property|"
    r"(?:invoice|check|reference)(?:\s+(?:number|no\.?))?)\s*:", re.I,
)


def message_id(mail):
    return (mail.get("message_id") or "").strip().strip("<>")


def attachment_display_name(filename: str) -> str:
    original = filename.strip()
    stem, extension = splitext(original)
    stem = re.sub(r"\s+-\s*|-\s+", " - ", stem.replace("_", " "))
    stem = " ".join(re.sub(r"\.{2,}", ".", stem).split())
    return stem + extension if stem else original


def attachment_kind(filename, subject):
    for value in (filename, subject):
        text = re.sub(r"[^a-z0-9]+", " ", value.lower())
        if re.search(r"\b(?:representation|rep) agreement\b", text):
            if re.search(r"\b(?:signed|executed)\b", text) and not re.search(r"\b(?:draft|unsigned|not signed|not executed)\b", text):
                return "signed_representation_agreement"
            return "representation_agreement"
        for kind, pattern in (
            ("purchase_agreement", r"psa|purchase (?:and sale )?agreement"),
            ("floor_plan", r"floor ?plan"), ("proposal", "proposal"),
            ("amendment", "amendment|amended|addendum"), ("counter", "counter|counteroffer|counter offer"),
            ("invoice", "invoice|bill"), ("loi", "loi|letter of intent"), ("lease", "lease|sublease"),
        ):
            if re.search(rf"\b(?:{pattern})\b", text):
                return kind
    return "other"


def full_text(mail):
    return (mail.get("body_kind") in {"full", "body"}
            and mail.get("body_completeness") not in {"preview", "partial"}
            and mail.get("body") is not None)


def recipient_rows(mail, field):
    return [address.lower() for address in ADDRESS.findall(mail.get(field) or "")]


def self_note_envelope(mail, account):
    return ((mail.get("sender") or "").strip().lower() == account
            and recipient_rows(mail, "recipients") == [account]
            and not recipient_rows(mail, "cc"))


def select_copy(copies, account):
    def ordinary(copy):
        mail, _, sent = copy
        return (sent is not None, full_text(mail), len(mail.get("body") or ""))

    bound = [copy for copy in copies if copy[2] and copy[2]["binding_id"]]
    self_copies = [copy for copy in copies if self_note_envelope(copy[0], account)]
    if bound or not self_copies:
        return max(bound or copies, key=ordinary)

    outside = [copy for copy in copies if copy[1] != account
               or any(address != account for field in ("recipients", "cc")
                      for address in addresses(copy[0].get(field)))]
    mail, sender, sent = max(outside, key=ordinary) if outside else max(
        self_copies, key=lambda copy: (full_text(copy[0]), len(copy[0].get("body") or ""), copy[2] is not None))
    return mail, sender, sent or max(copies, key=ordinary)[2]


def parse_invoice_email(subject: str, body: str) -> dict[str, str] | None:
    subject = re.sub(r"^(?:\s*(?:re|fwd?|aw)\s*:\s*)+", "", subject, flags=re.I).strip()
    if not subject or re.match(r"Final Deal Split Review\b", subject, re.I):
        return None

    fields = {"deal_name": subject}
    if invoice := re.fullmatch(r"Invoice\s+\d+\s+[-–—]\s+(.+)", subject, re.I):
        deal_name = invoice[1].strip()
        client = re.search(r"\(([^()]*)\)$", deal_name)
        if client and client.start():
            deal_name = deal_name[:client.start()].rstrip()
            if client_name := client[1].strip():
                fields["client_name"] = client_name
        fields["deal_name"] = deal_name

    if property_match := re.search(
        r"\bfor the (?:lease|purchase|sale|sublease|renewal|expansion) of ([^\r\n]+?) for ", body, re.I
    ):
        if address := " ".join(property_match[1].split()).rstrip(" ,.;"):
            fields["property_address"] = address
    return fields


def parse_payment_receipt_email(subject: str, body: str) -> dict[str, str] | None:
    fields = {}
    for line in body.splitlines():
        parts = PAYMENT_RECEIPT_LABEL.split(line)
        for label, value in zip(parts[1::2], parts[2::2]):
            fields.setdefault(" ".join(label.lower().split()), value.strip())

    name = fields.get("client") or fields.get("deal")
    if not name or "\0" in name or fields.get("paid status", "").lower() != "paid":
        return None
    amount = fields.get("total amount paid", fields.get("amount paid", "")).removeprefix("$").strip()
    if "," in amount and not re.fullmatch(r"[0-9]{1,3}(?:,[0-9]{3})+(?:\.[0-9]{1,2})?", amount):
        return None
    amount = amount.replace(",", "")
    if not re.fullmatch(r"0*[0-9]{1,12}(?:\.[0-9]{1,2})?", amount) or not amount.strip("0."):
        return None
    return {"deal_or_client_name": name, "amount": amount}


def lead_notice(body, sender, labels):
    report = labels.get("name") == "Contact" and "Lead Report" in body
    fields = {value.strip().casefold(): field for field, value in labels.items()}
    names = "|".join(re.escape(name) for name in sorted(fields, key=len, reverse=True))
    anchor = r"^[ \t]*" if labels == LEAD_LABELS else r"(?<!\S)"
    found = list(re.finditer(rf"{anchor}({names})[ \t]*:", body, re.I | re.M))
    facts, spans = {}, {}
    for index, match in enumerate(found):
        field = fields[match[1].casefold()]
        end = found[index + 1].start() if index + 1 < len(found) else len(body)
        value = body[match.end():end].lstrip(" \t").split("\n", 1)[0].strip()
        chunks = re.split(r"\s+·\s+", value)
        if field in facts:
            return {}
        facts[field] = chunks[0]
        spans[field] = (match.start(1), match.end() + len(body[match.end():end].split("\n", 1)[0]))
        for extra in (chunks[1:3] if report else chunks[1:]):
            if report:
                # Flattened reports append listing commentary to the last contact slot.
                prefix = re.match(rf"(?:{ADDRESS.pattern}|\+?[(\d][\d ().-]*\d)(?=\s|$)", extra)
                if not prefix:
                    continue
                extra = prefix[0]
            kind = ("email" if ADDRESS.fullmatch(extra)
                    else "phone" if re.fullmatch(r"\+?[\d ().-]+", extra) else None)
            if kind:
                if kind in facts:
                    return {}
                facts[kind] = extra
                spans[kind] = spans[field]
    if not facts.get("name") or ("request" in labels and not facts.get("request")):
        return {}
    prospect = {"kind": "person", "name": facts["name"]}
    address = facts.get("email", "").lower()
    if ADDRESS.fullmatch(address) and address != sender:
        prospect["email"] = address
    raw_phone = facts.get("phone", "")
    phone = re.sub(r"[ ().-]", "", raw_phone)
    if re.fullmatch(r"[2-9]\d{2}[2-9]\d{6}", phone):
        phone = "+1" + phone
    elif re.fullmatch(r"1[2-9]\d{2}[2-9]\d{6}", phone):
        phone = "+" + phone
    if re.fullmatch(r"\+(?:1[2-9]\d{2}[2-9]\d{6}|[2-9]\d{6,14})", phone):
        prospect["phone"] = phone
    if facts.get("street_address") and facts.get("city"):
        prospect.update(street_address=facts["street_address"], city=facts["city"])
    if len(prospect) == 2 and not report:
        return {}
    selected = [span for field, span in spans.items() if field in prospect or field == "request"]
    return {"kind": "lead_source", "prospect": prospect,
            "evidence": body[min(a for a, _ in selected):max(b for _, b in selected)].strip()}


def clean_links(text):
    def unwrap(match):
        token = unescape(match[0])
        try:
            wrapped = urlsplit(token)
            if (wrapped.hostname or "").endswith(".safelinks.protection.outlook.com"):
                destination = parse_qs(wrapped.query).get("url", [])
                if len(destination) == 1 and urlsplit(destination[0]).scheme in {"http", "https"}:
                    return destination[0]
        except ValueError:
            pass
        return token
    return re.sub(r"https?://[^\s<>\"']+", unwrap, text)


def email_links(body):
    links = {}
    for raw in re.findall(r"https?://[^\s<>\"']+", clean_links(body), re.I):
        url = raw.rstrip(".,;!?)]")
        try:
            parsed = urlsplit(url)
        except ValueError:
            continue
        if not re.fullmatch(r"[A-Za-z0-9.-]+(?::\d+)?", parsed.netloc) or re.search(r"[\\\x00-\x1f\x7f]", unquote(url)):
            continue
        host = parsed.hostname
        if host in {"loopnet.com", "costar.com", "crexi.com"} or host.endswith((".loopnet.com", ".costar.com", ".crexi.com")):
            links[url] = "listing"
        elif host in {"drive.google.com", "docs.google.com", "dropbox.com", "onedrive.live.com", "sharepoint.com", "box.com"} or host.endswith((".dropbox.com", ".sharepoint.com", ".box.com")):
            links[url] = "shared_folder" if "/folders/" in parsed.path.lower() else "document"
        if len(links) == 20:
            break
    return sorted((kind, url) for url, kind in links.items())


def deal_document(data):
    if data.startswith(b"%PDF-"):
        return b"%%EOF" in data[-1024:]
    if data.startswith(bytes.fromhex("d0cf11e0a1b11ae1")):
        return True
    if data.startswith(b"PK\x03\x04"):
        try:
            with ZipFile(io.BytesIO(data)) as archive:
                names = archive.namelist()
                return "[Content_Types].xml" in names and any(n.startswith(("word/", "xl/", "ppt/")) for n in names)
        except BadZipFile:
            pass
    return False


def requeue_refused(state, since=None, until=None):
    book = state.get("engine_mail", {})
    rows = [row for name in ("emails", "notes", "files") for row in book.get(name, {}).values()
            if row.get("outcome") == "refused"
            and (since is None or row["sent"] >= since) and (until is None or row["sent"] < until)]
    for row in rows:
        for name in ("outcome", "next_retry_at", "refusal_attempts"):
            row.pop(name, None)
    return len(rows)


def sent_captures(snapshot, bindings, state):
    by_item, by_message, by_binding = defaultdict(set), defaultdict(set), defaultdict(set)
    captures = {}
    for mail in snapshot.sent:
        mid, item = message_id(mail), mail.get("sent_item_id")
        if not mid or not item:
            continue
        binding, mailbox = mail.get("binding_id"), mail.get("mailbox_user_id")
        if bindings[mailbox, binding] != 1:
            binding = None
        observed = mail.get("sent_at")
        if observed:
            try:
                if datetime.fromisoformat(observed).utcoffset() is None:
                    raise ValueError("naive_sent_time")
            except ValueError:
                binding, observed = None, None
        by_item[item].add((mid, binding, observed))
        by_message[mid].add(item)
        if binding:
            by_binding[binding].add(item)
        captures[mail["id"]] = (mid, item, binding, observed)

    ambiguity = state.setdefault("sent_capture_ambiguity", {})
    for field, groups in (("items", by_item), ("messages", by_message), ("bindings", by_binding)):
        ambiguity[field] = sorted(set(ambiguity.get(field, ())) | {name for name, values in groups.items() if len(values) > 1})
    return {
        row: {"sent_item_id": item, "sent_at": observed,
              "binding_id": None if (item in ambiguity["items"] or mid in ambiguity["messages"]
                                     or binding in ambiguity["bindings"]) else binding}
        for row, (mid, item, binding, observed) in captures.items()
        if len({details[0] for details in by_item[item]}) == 1
    }


class Intake:
    def __init__(self, config, state, save, door, now):
        self.config, self.state, self.save, self.door = config, state, save, door
        self.at = int(now.timestamp())
        self.scope = f"{config.owner}|{config.account}"
        self.failed = False
        book = state.setdefault("engine_mail", {})
        self.emails = book.setdefault("emails", {})
        self.notes = book.setdefault("notes", {})
        self.files = book.setdefault("files", {})
        self.extractions = book.setdefault("extractions", {})

    def identity(self, *parts):
        return key("engine", self.scope, *parts)

    def due(self, entry):
        return "outcome" not in entry and entry.get("next_retry_at", 0) <= self.at

    def answer(self, entry, reply):
        if reply.retry or reply.error in {"email_not_stored", "file_not_uploaded"}:
            self.failed = True
            return
        if not (reply.ok or reply.error == "about_nothing"):
            self.refuse(entry, reply)
            return
        for name in REFUSAL_FIELDS:
            entry.pop(name, None)
        entry["outcome"] = reply.body.get("status", "stored") if reply.ok else "about_nothing"
        if reply.body.get("activity_id"):
            entry["activity_id"] = reply.body["activity_id"]

    def refuse(self, entry, reply):
        attempts = entry.get("refusal_attempts", 0) + 1
        entry.update(refusal_status=reply.status, refusal_error=reply.error, refused_at=self.at,
                     refusal_attempts=attempts)
        if attempts >= MAX_REFUSAL_ATTEMPTS:
            entry.pop("next_retry_at", None)
            entry["outcome"] = "refused"
        else:
            entry["next_retry_at"] = self.at + REFUSAL_BACKOFF[attempts - 1]
            self.failed = True

    def sources(self):
        reply = self.door("GET", "/jobs/leads/sources", None)
        if not reply.ok or not isinstance(reply.body.get("senders"), list):
            self.failed = True
            return None
        result = {}
        for source in reply.body["senders"]:
            sender = source.get("address") or source.get("domain")
            fields = source.get("fields") or LEAD_LABELS
            if sender and "name" in fields and fields.keys() <= LEAD_LABELS.keys():
                result[sender.lower()] = fields
        return result

    def stage(self, snapshot, sources, bindings):
        offers = defaultdict(list)
        account = self.config.account.strip().lower()
        captures = sent_captures(snapshot, bindings, self.state)
        high = self.state.get("high_water") or self.at
        since = min(high - 6 * 3600, self.at - 48 * 3600)
        copied = set()
        for request in self.state.get("requests", {}).values():
            if (request.get("verb") == "log-activity" and request.get("acknowledged")
                    and request.get("disposition") != "moved_to_engine"):
                payload = json.loads(request["payload"])
                if payload.get("kind") in {"email_in", "email_out"}:
                    copied.add(message_id(payload))
        for mail in snapshot.messages:
            mid, stamp = message_id(mail), mail.get("sent_unix")
            sender = (mail.get("sender") or "").strip().lower()
            if (not mid or mid in copied or not ADDRESS.fullmatch(sender) or not stamp
                    or stamp > self.at + 300 or (stamp < since and mid not in self.emails)):
                continue
            sent = captures.get(mail.get("id"))
            offers[mid].append((mail, sender, sent))
        for mid, copies in offers.items():
            mail, sender, sent = select_copy(copies, account)
            full = full_text(mail)
            entry = self.emails.setdefault(mid, {"seen": self.at, "sent": mail["sent_unix"]})
            previous = entry.get("request")
            if previous:
                before = previous["email"].get("sent_capture")
                enriched = (before and sent and not before["binding_id"] and sent["binding_id"]
                            and before["sent_item_id"] == sent["sent_item_id"]
                            and before.get("sent_at") in (None, sent["sent_at"]))
                if "outcome" in entry and sent and previous["kind"] == "email" and (not before or enriched):
                    entry["request"] = self.with_sent(previous, mid, sent)
                    entry.pop("outcome", None)
                elif (before and before.get("binding_id") and "outcome" not in entry
                      and (mid in self.state["sent_capture_ambiguity"]["messages"]
                           or before["binding_id"] in self.state["sent_capture_ambiguity"]["bindings"]
                           or before["sent_item_id"] in self.state["sent_capture_ambiguity"]["items"])):
                    entry["request"] = self.with_sent(previous, mid, {**before, "binding_id": None})
                continue
            recipients = [{"address": address, "kind": kind} for field, kind in
                          (("recipients", "to"), ("cc", "cc")) for address in recipient_rows(mail, field)]
            if not full and not (sent and sent["binding_id"]) and self_note_envelope(mail, account):
                continue
            external = sender.rpartition("@")[2] != self.config.internal_domain
            if self.at - entry["seen"] < 7200 and not (full and (external or recipients)):
                continue
            if sources is None and external:
                continue
            body = clean_links(mail.get("body") or mail.get("preview") or "")
            email = {"message_id": mid, "sender": sender, "recipients": recipients,
                     "subject": mail.get("subject") or "", "body": body}
            headers = mail.get("headers")
            if isinstance(headers, str):
                headers = dict(HeaderParser().parsestr(headers).items())
            if isinstance(headers, dict):
                bulk = {key.lower(): value for key, value in headers.items()
                        if key.lower() in {"list-unsubscribe", "precedence"} and isinstance(value, str)}
                if bulk:
                    email["headers"] = bulk
            for name in ("sender_name", "conversation_id"):
                if mail.get(name):
                    email[name] = mail[name]
            if full and all(isinstance(mail.get(name), str) for name in ("authored", "history")):
                email.update({name: mail[name] for name in ("authored", "history")})
            labels = (sources or {}).get(sender) or (sources or {}).get(sender.rpartition("@")[2])
            lead = lead_notice(body, sender, labels) if labels and full and external else {}
            request = {"idempotency_key": self.identity(mid, "lead-intake" if lead else "activity"), "kind": "email",
                       "happened_at": iso(mail["sent_unix"]), "email": email, **lead}
            entry["request"] = self.with_sent(request, mid, sent) if sent else request
            if lead and "authored" in email:
                entry["send_lead_split"] = True

    def with_sent(self, request, mid, sent):
        return {**request, "idempotency_key": self.identity(mid, "activity-sent", json.dumps(sent, sort_keys=True)),
                "email": {**request["email"], "sent_capture": sent}}

    def send_mail(self, sources):
        waiting = ((mid, entry) for mid, entry in self.emails.items()
                   if entry.get("request") and self.due(entry)
                   and (sources is not None or entry["request"]["kind"] != "lead_source"))
        with ThreadPoolExecutor(max_workers=MAIL_WORKERS) as pool:
            while batch := list(islice(waiting, MAIL_BATCH_SIZE)):
                fallbacks = self.send_mail_batch(pool, batch)
                if fallbacks:
                    # The saved request must already point to the activity if its reply is lost.
                    self.send_mail_batch(pool, fallbacks)

    def send_mail_batch(self, pool, batch):
        jobs, fallbacks = [], []
        error = None
        try:
            for mid, entry in batch:
                request = entry["request"]
                route = "/jobs/activities"
                if request["kind"] == "lead_source":
                    route = "/jobs/leads/email-intake"
                    if not entry.get("send_lead_split"):
                        request = {**request, "email": {name: value for name, value in request["email"].items()
                                                        if name not in {"authored", "history"}}}
                jobs.append((mid, entry, pool.submit(self.door, "POST", route, request)))

            for mid, entry, submitted in jobs:
                try:
                    reply = submitted.result()
                except Exception as raised:
                    # A sibling request may already have a receipt to save.
                    if error is None:
                        error = raised
                    continue
                request = entry["request"]
                if (request["kind"] == "lead_source"
                        and not (reply.ok or reply.retry or reply.error == "key_reuse")):
                    entry["request"] = {"idempotency_key": self.identity(mid, "activity"), "kind": "email",
                                        "happened_at": request["happened_at"], "email": request["email"]}
                    fallbacks.append((mid, entry))
                else:
                    self.answer(entry, reply)
            if error is not None:
                raise error
        finally:
            self.save()
        return fallbacks

    def accounting_senders(self, route):
        reply = self.door("GET", f"{route}/senders", None)
        senders = reply.body.get("senders")
        if not reply.ok or not isinstance(senders, list) or not all(isinstance(s, str) for s in senders):
            self.failed = True
            return None
        return {sender.lower() for sender in senders}

    def invoices(self):
        route = "/jobs/invoice-emails"
        trusted = self.accounting_senders(route)
        if not trusted:
            return
        for mid, entry in self.emails.items():
            if "invoice" in entry or entry.get("outcome") in {None, "refused"}:
                continue
            mail = entry["request"]["email"]
            if mail["sender"] not in trusted:
                continue
            fields = parse_invoice_email(mail["subject"], mail["body"])
            if fields is None:
                entry["invoice"] = "skipped"
                self.save()
                continue
            ref = "mail:" + sha256(mid.encode()).hexdigest()
            receipt = self.door("POST", route, {
                "idempotency_key": key("invoice-email", ref), "evidence_ref": ref, "sender": mail["sender"],
                "occurred_at": entry["request"]["happened_at"], **fields,
            })
            if receipt.retry:
                self.failed = True
                continue
            entry["invoice"] = "stored" if receipt.ok else "refused"
            self.save()

    def payment_receipts(self):
        route = "/jobs/payment-receipt-emails"
        trusted = None
        for mid, entry in self.emails.items():
            if "payment_receipt" in entry or entry.get("outcome") in {None, "refused"}:
                continue
            request = entry["request"]
            mail = request["email"]
            fields = parse_payment_receipt_email(mail["subject"], mail["body"])
            if fields is None:
                continue
            if trusted is None:
                trusted = self.accounting_senders(route)
                if not trusted:
                    return
            if mail["sender"] not in trusted:
                continue
            ref = "mail:" + sha256(mid.encode()).hexdigest()
            receipt = self.door("POST", route, {
                "idempotency_key": key("payment-receipt-email", ref), "evidence_ref": ref,
                "sender": mail["sender"], "occurred_at": request["happened_at"], **fields,
            })
            if receipt.retry:
                self.failed = True
                continue
            entry["payment_receipt"] = "stored" if receipt.ok else "refused"
            self.save()

    def links(self):
        cursor = self.state.get("engine_links_cursor")
        query = {"limit": 200}
        if cursor:
            query["after"] = cursor
        response = self.door("GET", "/jobs/filed-emails?" + urlencode(query), None)
        if not response.ok or not isinstance(response.body.get("emails"), list):
            self.failed = True
            return
        # Quoted replies repeat a thread's links, so each deal gets a link noted once.
        noted = {(row["request"]["about"][0]["deal_id"], line.split(": ", 1)[-1])
                 for row in self.notes.values() if "request" in row
                 for line in row["request"]["summary"].splitlines()[1:]}
        for mail in response.body["emails"]:
            stamp = datetime.fromisoformat(mail["happened_at"]).timestamp()
            links = email_links(mail.get("body") or "")
            if not links or stamp < self.at - KEEP:
                continue
            for deal in mail["deal_ids"]:
                activity = mail["activity_id"]
                ident = f"{activity}|{deal}"
                fresh = [(kind, url) for kind, url in links if (deal, url) not in noted]
                if ident in self.notes or not fresh:
                    continue
                noted.update((deal, url) for _, url in fresh)
                self.notes[ident] = {"sent": stamp, "request": {
                    "kind": "note", "idempotency_key": self.identity("links", activity, deal),
                    "happened_at": mail["happened_at"], "about": [{"deal_id": deal}],
                    "summary": "\n".join(["Links from matched email", *(f"{kind}: {url}" for kind, url in fresh)]),
                }}
        self.save()
        for row in self.notes.values():
            if self.due(row):
                self.answer(row, self.door("POST", "/jobs/activities", row["request"]))
        if all("outcome" in row for row in self.notes.values()):
            self.state["engine_links_cursor"] = response.body.get("next_cursor")
        self.save()

    def upload_attachments(self, snapshot, load):
        messages = {row.get("id"): row for row in snapshot.messages}
        pdfs = {}
        total, count = 0, 0
        for attachment in snapshot.attachments:
            if count == 50 or total >= 100 * 1024 * 1024:
                break
            mail = messages[attachment["message_id"]]
            mid = message_id(mail)
            attachment_key = str(attachment["id"])
            ident = f"{mid}/{attachment_key}"
            if (not mid or ident in self.files or self.at - KEEP > (mail.get("sent_unix") or 0)
                    or not attachment.get("name_verified") or not attachment.get("name")):
                continue
            data = load(attachment["path"])
            if not data or len(data) > 25 * 1024 * 1024 or len(data) != attachment["size"] or not deal_document(data):
                continue
            count += 1
            total += len(data)
            digest = sha256(data).hexdigest()
            reply = self.door("PUT", f"/jobs/files/{digest}", data)
            if not reply.ok:
                self.failed |= reply.retry
                continue
            is_pdf = data.startswith(b"%PDF-")
            if is_pdf:
                pdfs[ident] = data
            self.files[ident] = {"sent": mail["sent_unix"], "content_type": "application/pdf" if is_pdf else None,
                                 "request": {
                                     "idempotency_key": self.identity("attachment", mid, attachment_key, digest),
                                     "sha256": digest, "name": attachment_display_name(attachment["name"]),
                                     "kind": attachment_kind(attachment["name"], mail.get("subject") or ""),
                                     "message_id": mid, "attachment_key": attachment_key, "bytes": len(data),
                                 }}
            self.save()
        return pdfs

    def attachments(self, snapshot, load):
        for ident, row in list(self.files.items()):
            if row["sent"] < self.at - KEEP or ("outcome" not in row and "request" not in row):
                del self.files[ident]
        pdfs = self.upload_attachments(snapshot, load)
        for ident, row in list(self.files.items()):
            if not self.due(row):
                continue
            if "filed" not in row:
                request = row["request"]
                email = self.emails.get(request["message_id"])
                if email and "outcome" not in email:
                    continue
                reply = self.door("POST", "/jobs/attachments", request)
                status = reply.body.get("status")
                if reply.status == 202 and status == "waiting_for_link":
                    continue
                if reply.ok:
                    filed = {name: reply.body.get(name) for name in ("deal_id", "document_id")}
                    if (reply.status == 201 and status == "filed"
                            and all(isinstance(value, str) and UUID.fullmatch(value) for value in filed.values())):
                        row["filed"] = filed
                    else:
                        self.failed = True
                elif reply.error == "file_not_uploaded":
                    del self.files[ident]
                    self.failed = True
                else:
                    self.answer(row, reply)
                self.save()
            if "filed" in row and (row["content_type"] != "application/pdf" or
                                   self.read_lease(row["filed"], row["request"]["sha256"], pdfs.get(ident))):
                row["outcome"] = "filed"
                del row["filed"]
                self.save()

    def pending_pdfs(self):
        reply = self.door("GET", "/jobs/document-extractions/pending", None)
        if reply.retry:
            self.failed = True
            return
        documents = reply.body.get("documents", [])
        if not reply.ok or not isinstance(documents, list):
            return
        for filed in documents:
            if not isinstance(filed, dict):
                continue
            ids = (filed.get("deal_id"), filed.get("document_id"))
            digest = filed.get("sha256")
            if not all(isinstance(value, str) and UUID.fullmatch(value) for value in ids):
                continue
            if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
                continue
            try:
                self.read_lease(filed, digest)
            except (JobError, OSError, ValueError, subprocess.SubprocessError):
                self.failed = True

    def read_lease(self, filed, digest, data=None):
        deal, document = filed["deal_id"], filed["document_id"]
        if document in self.extractions:
            return True
        if data is None:
            downloaded = self.door("GET", f"/jobs/documents/{document}", None)
            if downloaded.retry:
                self.failed = True
                return False
            data = downloaded.data if downloaded.ok else None
        if data is None or sha256(data).hexdigest() != digest:
            return True
        text = pdf_text(data)
        path = f"/jobs/deals/{deal}/documents/{document}/extractions"
        receipt = self.post_extraction(path, document, text)
        if receipt.retry:
            self.failed = True
            return False
        if not receipt.ok:
            return True
        self.extractions[document] = self.at
        self.save()
        source = receipt.body.get("extraction_id")
        if (self.config.claude is not None and receipt.body.get("structured_allowed") is True
                and receipt.body.get("existing") is False and isinstance(source, str) and UUID.fullmatch(source)):
            try:
                structured = structured_text(self.config.claude, self.config.model, text["pages"])
            except (JobError, OSError, ValueError, subprocess.SubprocessError):
                print("outlook-intake lease structured extraction failed", flush=True)
                return True
            self.post_extraction(path, document, {**structured, "source_id": source, "sha256": text["sha256"]})
        return True

    def post_extraction(self, path, document, request):
        ident = self.identity("lease-extraction-v2", document, request["method"], request["text_format_version"],
                              request["extractor_version"], request["model"] or "", request.get("source_id", ""))
        return self.door("POST", path, {**request, "idempotency_key": ident})


def capture(config, state, save, door, snapshot, now, attachment, bindings=None, *, save_agenda=None):
    worker = Intake(config, state, save, door, now)
    sources = worker.sources()
    worker.stage(snapshot, sources, bindings if bindings is not None else Counter())
    save()
    worker.send_mail(sources)
    worker.invoices()
    worker.payment_receipts()
    try:
        worker.attachments(snapshot, attachment)
    except (OSError, JobError):
        worker.failed = True
    worker.pending_pdfs()
    worker.links()
    if not snapshot.events and snapshot.meta.get("event_identities", 0) > 0:
        print("outlook-intake calendar decode produced no events", flush=True)
        worker.failed = True
    else:
        payload = agenda(snapshot.events, snapshot.meta, config, now)
        if save_agenda is not None:
            save_agenda(payload)
        occurrences = payload["occurrences"]
        for offset in range(0, max(1, len(occurrences)), 500):
            batch = payload if len(occurrences) <= 500 else {**payload, "occurrences": occurrences[offset:offset + 500]}
            published = door("PUT", "/jobs/calendar/agenda", batch)
            if not published.ok:
                worker.failed |= published.error != "agenda_superseded"
                break
    if not worker.failed:
        state["high_water"] = worker.at
        for entries in (worker.emails, worker.notes):
            for ident, entry in list(entries.items()):
                if "outcome" in entry and entry.get("sent", worker.at) < worker.at - KEEP:
                    del entries[ident]
        for document, extracted in list(worker.extractions.items()):
            if extracted < worker.at - KEEP:
                del worker.extractions[document]
    save()
    return not worker.failed
