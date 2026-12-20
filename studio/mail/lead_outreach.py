from datetime import datetime
from hashlib import sha256
from http.client import HTTPException
import json
import subprocess
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, build_opener
from uuid import UUID
from zoneinfo import ZoneInfo

from .engine import JobError, NoRedirect, Reply, credentials, decode
from .intake import message_id
from .outlook import ADDRESS, addresses, automation_error, iso
from .state import read, save, sync


DAY = 86400
MIN_GAP = 22 * 60
CENTRAL = ZoneInfo("America/Chicago")
DUE_VERSION = "lead-outreach-due.v1"
NOT_PRESSED = {"aborted_before_dispatch", "abort_cleanup_failed"}
BLOCKED = "studio_policy_blocks_recipient"


def lead_outreach_door(path, owner, opener=None):
    opener = opener or build_opener(NoRedirect()).open

    def call(method, route, payload=None):
        if not route.startswith("/jobs/lead-outreach/"):
            raise ValueError("invalid_job_route")
        url, headers = credentials(path, "lead_outreach", owner)
        headers["Content-Type"] = "application/json"
        data = None if payload is None else json.dumps(payload).encode()
        request = Request(url.geturl().rstrip("/") + route, data=data, headers=headers, method=method)
        try:
            with opener(request, timeout=60) as response:
                return Reply(response.status, decode(response.read()))
        except HTTPError as error:
            with error:
                return Reply(error.code, decode(error.read()))
        except (OSError, HTTPException):
            return Reply(0)
    return call


def subject_key(subject):
    return " ".join(subject.casefold().split())


def checked(config, send):
    try:
        recipient, subject, body = send["recipient_email"], send["subject"], send["body"]
        valid = (str(UUID(send["id"])) == send["id"]
                 and ADDRESS.fullmatch(recipient) and recipient == recipient.lower()
                 and recipient not in {config.account, config.partner_cc}
                 and 0 < len(subject.strip()) <= 998 and not {"\r", "\n"} & set(subject)
                 and 0 < len(body.strip()) <= 20_000
                 and not any(ord(c) < 32 and c not in "\n\r\t" for c in subject + body)
                 and sha256(body.encode()).hexdigest() == send["body_sha256"]
                 and datetime.fromisoformat(send["scheduled_for"]).tzinfo is not None)
    except (KeyError, TypeError, AttributeError, ValueError):
        valid = False
    if not valid:
        raise ValueError("invalid_lead_outreach_send")
    return send


def sent_match(config, record, items, since, until):
    subject = subject_key(record["subject"])
    matches = sorted((item for item in items
                      if item.get("sent_item_id") and (item.get("sender") or "").lower() == config.account
                      and since <= item["sent_unix"] <= until
                      and subject_key(item.get("subject") or "") == subject
                      and record["recipient"] in addresses(item.get("recipients"))),
                     key=lambda item: item["sent_unix"])
    if not matches:
        return None
    item = matches[0]
    receipt = {"status": "sent", "sent_item_id": item["sent_item_id"],
               "sent_at": item.get("sent_at") or iso(item["sent_unix"]), "body_sha256": record["body_sha256"]}
    if mid := message_id(item):
        receipt["sent_message_id"] = mid
    return receipt


def submit(door, ident, receipt):
    return door("POST", f"/jobs/lead-outreach/sends/{ident}/receipt", receipt)


# The receipt is saved before it is posted, so a lost answer is posted again and never re-sent.
def settle(door, path, record):
    save(path, record)
    reply = submit(door, record["id"], record["receipt"])
    if reply.ok:
        path.unlink()
        sync(path.parent)
    elif not reply.retry:
        save(path, {**record, "refused": reply.error or str(reply.status)})
        print(f"outlook-outbox lead outreach receipt refused {reply.error or reply.status}", flush=True)


def reconcile(config, door, path, record, sent, at):
    if "receipt" not in record:
        receipt = sent_match(config, record, sent(), record["at"] - 5, record["at"] + DAY)
        if not receipt and at < record["at"] + DAY:
            return
        record["receipt"] = receipt or {"status": "failed", "reason": f"unconfirmed_after_{DAY}"}
    settle(door, path, record)


def in_send_window(now):
    local = now.astimezone(CENTRAL)
    minute = local.hour * 60 + local.minute
    return local.weekday() < 5 and (465 <= minute <= 675 or 810 <= minute <= 1260)


def local_delivery_blocks(path, record, now):
    receipt = record.get("receipt")
    if receipt is None:
        delivery = datetime.fromtimestamp(record["at"], CENTRAL)
    elif receipt["status"] == "sent":
        delivery = datetime.fromisoformat(receipt["sent_at"]).astimezone(CENTRAL)
    else:
        return False
    # A delivery the Engine hasn't counted may have used today's last slot.
    return (now.timestamp() - delivery.timestamp() < MIN_GAP
            or (path.exists() and delivery.date() == now.astimezone(CENTRAL).date()))


def dispatch(config, door, path, send, sent, press, allowed, clock, preflight=None):
    at = clock().timestamp()
    record = {"id": send["id"], "recipient": send["recipient_email"], "subject": send["subject"],
              "body_sha256": send["body_sha256"], "at": int(at)}
    receipt = sent_match(config, record, sent(), at - DAY, at + 5)
    if receipt:
        settle(door, path, {**record, "receipt": receipt})
        return
    draft = {"to": send["recipient_email"], "cc": config.partner_cc, "subject": send["subject"], "body": send["body"]}
    try:
        if not allowed(draft):
            return
    except JobError as error:
        if str(error) != BLOCKED:
            raise
        submit(door, send["id"], {"status": "cancelled", "reason": "do_not_contact"})
        return
    if preflight is not None and not preflight():
        return
    now = clock()
    if not in_send_window(now):
        return
    record["at"] = int(now.timestamp())
    save(path, record)
    try:
        result = press(draft)
    except subprocess.TimeoutExpired:
        print("outlook-outbox lead outreach press timed out; awaiting sent reconciliation", flush=True)
        return
    except (subprocess.CalledProcessError, OSError) as error:
        reason = automation_error(error)
        if reason == "outlook_automation_denied":
            path.unlink()
            sync(path.parent)
            print(f"outlook-outbox lead outreach {reason}", flush=True)
        else:
            print(f"outlook-outbox lead outreach {reason}; awaiting sent reconciliation", flush=True)
        return
    if result in NOT_PRESSED:
        settle(door, path, {**record, "receipt": {"status": "failed", "reason": result}})


def sweep_lead_outreach(config, root, door, sent, press, allowed, clock, preflight=None):
    # A send with a local record was pressed or answered already; only Sent can settle it now.
    folder = root / "lead-outreach"
    now = clock()
    at = now.timestamp()
    pending = sorted(folder.glob("*.json"))
    delivery_blocked = False
    for path in pending:
        record = read(path)
        if not record.get("refused"):
            reconcile(config, door, path, record, sent, at)
        delivery_blocked |= local_delivery_blocks(path, record, now)
    if delivery_blocked or not in_send_window(now):
        return True
    held = {path.stem for path in pending}
    reply = door("GET", "/jobs/lead-outreach/due?" + urlencode({"owner": config.owner, "limit": 3}), None)
    sends = reply.body.get("sends")
    if not reply.ok or reply.body.get("schema_version") != DUE_VERSION or not isinstance(sends, list):
        raise JobError("lead_outreach_due_unavailable")
    for send in sends:
        try:
            send = checked(config, send)
        except ValueError:
            print("outlook-outbox lead outreach send deferred invalid_lead_outreach_send", flush=True)
            continue
        if send["id"] in held or datetime.fromisoformat(send["scheduled_for"]) > now:
            continue
        dispatch(config, door, folder / (send["id"] + ".json"), send, sent, press, allowed, clock, preflight)
        break
    # Scheduled sends raise no live notice, so the outbox keeps polling while outreach is on.
    return True
