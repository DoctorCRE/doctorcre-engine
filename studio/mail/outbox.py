from collections import Counter
from datetime import datetime
from enum import IntFlag
from hashlib import sha256
import json
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from typing import Callable, ContextManager, NamedTuple
from urllib.parse import urlencode
from uuid import UUID, uuid4, uuid5

from .engine import JobError, pages, private_file
from .intake import full_text
from .lead_outreach import sweep_lead_outreach
from .outlook import ADDRESS, addresses, iso
from .state import key, locked, read, save, sync


DAY = 86400
SUPERSEDED = {"draft_changed", "version_conflict", "already_sent"}
NOT_PRESSED = {"aborted_before_dispatch", "abort_cleanup_failed"}
DIGEST = re.compile("[a-f0-9]{64}")
# Outlook's own limit for one attached file.
ATTACHMENT_FILE_MAX = 25 * 2**20


class Pending(IntFlag):
    POLL = 1
    UNRESOLVED = 2


def text_digest(draft):
    copy = {field: draft[field] for field in ("subject", "body")}
    return sha256(json.dumps(copy, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def draft_key(draft):
    return key("outlook-outbox", draft["draft_id"], str(draft["version"]))


def normalize_subject(subject):
    return " ".join(subject.casefold().split())


def fingerprint(config, draft):
    identity = ["send", config.account, normalize_subject(draft["subject"]),
                sorted({draft["to"], draft["cc"]})]
    return sha256(json.dumps(identity).encode()).hexdigest()


def valid_uuid(value):
    if not isinstance(value, str) or str(UUID(value)) != value:
        raise ValueError("invalid_draft_id")
    return value


def validate(config, draft):
    valid_uuid(draft["draft_id"])
    if (type(draft["version"]) is not int or draft["version"] < 1
            or not 0 < len(draft["subject"].strip()) <= 998 or "\r" in draft["subject"] or "\n" in draft["subject"]
            or not 0 < len(draft["body"].strip()) <= 20_000
            or not ADDRESS.fullmatch(draft["to"]) or draft["cc"] != config.partner_cc
            or draft["to"] in {config.account, config.partner_cc}
            or draft["sha256"] != text_digest(draft)
            or any(ord(c) < 32 and c not in "\n\r\t" for c in draft["subject"] + draft["body"])):
        raise ValueError("invalid_draft")


def read_presses(root):
    path = root / "ledger.jsonl"
    if not path.exists() and not path.is_symlink():
        return []
    private_file(path)
    return [json.loads(line) for line in path.read_text().splitlines()]


def append_press(root, row, presses):
    path = root / "ledger.jsonl"
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "a") as file:
        file.write(json.dumps(row) + "\n")
        file.flush()
        os.fsync(file.fileno())
    sync(root)
    presses.append(row)


def sent_proof(config, draft, sent, at):
    matched = {}
    for item in sent:
        if (item.get("sent_item_id") and (item.get("sender") or "").lower() == config.account
                and at - 5 <= item["sent_unix"] <= at + DAY
                and item["subject"] == draft["subject"]
                and set(addresses(item.get("recipients")) + addresses(item.get("cc"))) == {draft["to"], draft["cc"]}):
            matched[item["sent_item_id"]] = item
    if len(matched) > 1:
        raise JobError("ambiguous_sent_receipt")
    if not matched:
        return None
    item = next(iter(matched.values()))
    return {"sent_item_id": item["sent_item_id"], "sent_at": item.get("sent_at") or iso(item["sent_unix"])}


def possible_prior_send(config, draft, sent, at):
    expected = {draft["to"], draft["cc"]}
    subject = normalize_subject(draft["subject"])
    body = draft["body"].split()
    for item in sent:
        if ((item.get("sender") or "").lower() != config.account
                or normalize_subject(item.get("subject") or "") != subject
                or item["sent_unix"] > at + 5):
            continue
        recipients = set(addresses(item.get("recipients")) + addresses(item.get("cc")))
        if item["sent_unix"] >= at - DAY and recipients <= expected:
            return True
        if item.get("sent_item_id") and recipients == expected and full_text(item) and item["body"].split() == body:
            return True
    return False


def submit_receipt(door, receipt):
    body = {k: receipt[k] for k in ("idempotency_key", "sha256", "status")}
    body["version"] = receipt["base_version"]
    if body["status"] == "sent":
        body.update(sent_item_id=receipt["sent_item_id"], sent_at=receipt["sent_at"])
    else:
        body["reason"] = receipt["reason"]
    return door("POST", f"/jobs/reply-drafts/{valid_uuid(receipt['proposal_id'])}/delivery", body)


def deliver(config, root, door, draft, rows, presses, sent, now, unconfirmed):
    settled = next((row for row in reversed(rows) if row["state"] == "done" and row.get("sent_at")
                    and row.get("sent_item_id")), None)
    first = min(row["at"] for row in rows)
    proof = ({name: settled[name] for name in ("sent_at", "sent_item_id")} if settled
             else sent_proof(config, draft, sent(), first))
    if not proof and now.timestamp() < first + DAY:
        return True
    if not proof and unconfirmed:
        return False
    ident = draft_key(draft)
    receipt = {"proposal_id": draft["draft_id"], "base_version": draft["version"], "sha256": draft["sha256"],
               "idempotency_key": ident, "status": "failed", "reason": f"unconfirmed_after_{DAY}"}
    if proof:
        if not settled:
            append_press(root, {**rows[-1], **proof, "state": "done", "at": int(now.timestamp())}, presses)
        receipt.update(proof, status="sent", sender_account=config.account,
                       idempotency_key=str(uuid5(UUID(ident), "sent:" + proof["sent_item_id"])))
        receipt.pop("reason")
    path = root / "outbox" / (ident + ".json")
    save(path, receipt)
    return record_receipt(door, path, receipt)


def record_abort(door, path, draft, reason):
    receipt = {"proposal_id": draft["draft_id"], "base_version": draft["version"], "sha256": draft["sha256"],
               "idempotency_key": draft_key(draft), "status": "failed", "reason": reason}
    save(path, receipt)
    return record_receipt(door, path, receipt)


def record_receipt(door, path, receipt):
    if receipt.get("refused"):
        return False
    reply = submit_receipt(door, receipt)
    if reply.ok:
        state = "sent" if receipt["status"] == "sent" else {
            "aborted_before_dispatch": "not_submitted",
            "abort_cleanup_failed": "cleanup_failed",
        }.get(receipt.get("reason"))
        if state:
            claim = path.parent / "claims" / (receipt["proposal_id"] + ".json")
            save(claim, {"version": receipt["base_version"], "state": state})
        path.unlink(missing_ok=True)
        sync(path.parent)
        return False
    if reply.error in SUPERSEDED:
        save(path, {**receipt, "refused": reply.error})
        print("outlook-outbox retained superseded delivery receipt", flush=True)
        return False
    return True


def check_legacy(config, draft, root, door, presses, sent, press, allowed, now, unconfirmed, preflight=None):
    validate(config, draft)
    ident = draft_key(draft)
    draft_id = draft["draft_id"]
    folder = root / "outbox"
    receipt_path = folder / (ident + ".json")
    claim = folder / "claims" / (draft_id + ".json")
    if receipt_path.exists() or (folder / "managed" / receipt_path.name).exists():
        return False
    prior = read(claim)
    if prior and prior.get("state") == "sent":
        return False
    rows = [row for row in presses if row["key"] == ident]
    if rows:
        reason = rows[-1]["state"]
        if reason in NOT_PRESSED:
            if prior and prior.get("state") in {"not_submitted", "cleanup_failed"} and prior["version"] >= draft["version"]:
                return False
            return record_abort(door, receipt_path, draft, reason)
        return deliver(config, root, door, draft, rows, presses, sent, now, unconfirmed)
    if unconfirmed:
        return False
    if prior and not (prior.get("state") == "not_submitted" and draft["version"] > prior["version"]):
        # A new revision cannot make an uncertain earlier press safe to repeat.
        return True
    if draft.get("document_ids"):
        raise JobError("legacy_reply_attachments_unsupported")
    at = now.timestamp()
    print_ = fingerprint(config, draft)
    latest = {row["key"]: row for row in presses}
    if any(row["fingerprint"] == print_ and row["at"] >= at - DAY and row["state"] != "aborted_before_dispatch"
           for row in latest.values()):
        return True
    today = now.astimezone(config.timezone).date()
    if sum(row["state"] == "pressing" and datetime.fromtimestamp(row["at"], config.timezone).date() == today
           for row in presses) >= 10:
        return True
    if not allowed(draft):
        return True
    if possible_prior_send(config, draft, sent(), at):
        raise JobError("reply_possible_match_in_sent")
    if preflight is not None and not preflight():
        return True
    save(claim, {"key": ident, "version": draft["version"], "at": at})
    row = {"key": ident, "kind": "send", "state": "pressing", "fingerprint": print_,
           "at": int(at), "sent_item_id": None}
    append_press(root, row, presses)
    try:
        result = press(draft)
    except OSError:
        return True
    if result in NOT_PRESSED:
        append_press(root, {**row, "state": result}, presses)
        return record_abort(door, receipt_path, draft, result)
    return True


class Prepared(NamedTuple):
    binding: str
    send: Callable[[], None]


# The transport must return an Outlook binding that the decoder can prove in Sent.
SavedTransport = Callable[[dict, list[Path]], ContextManager[Prepared]]


def dispatch_release(config, root, door, row, transport: SavedTransport, allowed, sent, now, preflight=None):
    ident, version = valid_uuid(row["draft_id"]), row["version"]
    if type(version) is not int or version < 1:
        raise ValueError("invalid_release_version")
    endpoint = f"/jobs/reply-drafts/{ident}"
    pending = root / "outbox" / "managed"
    filename = key("outlook-outbox", ident, str(version)) + ".json"
    path = pending / filename
    previous = read(path)
    if previous and (previous.get("binding") or previous.get("failure")):
        return False
    managed = [read(record) for record in pending.glob("*.json")]
    if (any(record["attempt"]["draft_id"] == ident and record.get("binding") and not record.get("failure_recorded")
            for record in managed)
            or (root / "outbox" / filename).exists()
            or (root / "outbox" / "claims" / (ident + ".json")).exists()
            or any(entry["key"] == path.stem for entry in read_presses(root))):
        raise JobError("earlier_reply_delivery_uncertain")
    if preflight is not None and not preflight():
        return True
    claim = door("POST", endpoint + "/claim", {"idempotency_key": str(uuid4()), "version": version})
    if claim.error == "draft_changed":
        return False
    if not claim.ok:
        raise JobError("release_claim_failed")
    manifest = claim.body["manifest"]
    digest = sha256(json.dumps(manifest, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()
    if (digest != claim.body["manifest_sha256"] or manifest["draft_id"] != ident
            or type(manifest["approved_revision"]) is not int or manifest["approved_revision"] != version):
        raise ValueError("release_manifest_mismatch")
    expires = datetime.fromisoformat(claim.body["claim_expires_at"])
    draft = {**manifest, "version": version, "sha256": text_digest(manifest)}
    validate(config, draft)
    sent_items = sent()
    if possible_prior_send(config, draft, sent_items, now().timestamp()):
        raise JobError("reply_possible_match_in_sent")
    if not allowed(draft):
        raise JobError("reply_contact_policy_refused")
    claim_token = valid_uuid(claim.body["claim_token"])
    attempt = valid_uuid(claim.body["attempt_id"]) if claim.body["attempt_id"] else str(uuid5(UUID(path.stem), "managed"))
    identity = {"draft_id": ident, "version": version, "attempt_id": attempt}
    binding_record = {
        "profile": {"owner": config.owner, "account": config.account},
        "attempt": {"draft_id": ident, "approved_revision": version, "attempt_id": attempt,
                    "mailbox_user_id": valid_uuid(manifest["mailbox_user_id"])},
    }
    with TemporaryDirectory(prefix="release-", dir=root) as directory:
        documents = stage_documents(config, door, endpoint, version, claim_token, manifest["attachments"], Path(directory))
        with transport(draft, documents) as prepared:
            if expires <= now() or not prepared.binding:
                return True
            if any(item.get("sent_item_id") and item.get("binding_id") == prepared.binding
                   and (item.get("sender") or "").lower() == config.account for item in sent_items):
                raise JobError("reply_binding_found_in_sent")
            path.parent.mkdir(mode=0o700, exist_ok=True)
            sync(path.parent.parent)
            if any((record.get("binding") or {}).get("binding_id") == prepared.binding
                   and record["attempt"]["mailbox_user_id"] == manifest["mailbox_user_id"] for record in managed):
                raise JobError("duplicate_outlook_binding")
            save(path, {**binding_record, "binding": {"binding_id": prepared.binding, "route": "saved_item"}})
            payload = {"idempotency_key": str(uuid5(UUID(attempt), "dispatch")), "version": version,
                       "attempt_id": attempt, "claim_token": claim_token, "manifest_sha256": digest,
                       "staged_attachments": manifest["attachments"]}
            granted = door("POST", endpoint + "/dispatch", payload)
            if not exact(granted, identity) or granted.body.get("granted") is not True:
                raise JobError("release_dispatch_unconfirmed")
            payload = {"idempotency_key": str(uuid5(UUID(attempt), "binding")), "version": version,
                       "attempt_id": attempt, "binding_id": prepared.binding}
            if not exact(door("POST", endpoint + "/binding", payload), {**identity, "binding_id": prepared.binding}):
                raise JobError("release_binding_unconfirmed")
            prepared.send()
    return False


def exact(reply, expected):
    return reply.ok and all(reply.body.get(name) == value for name, value in expected.items())


def managed_bindings(config):
    profile = {"owner": config.owner, "account": config.account}
    observed = Counter()
    for path in (config.send_state / "outbox" / "managed").glob("*.json"):
        row = read(path)
        if row.get("profile") == profile and row.get("binding"):
            observed[row["attempt"]["mailbox_user_id"], row["binding"]["binding_id"]] += 1
    return observed


def valid_attachment(file):
    name = file["name"]
    if (not isinstance(name, str) or not name or name in {".", ".."} or re.search(r"[/\\:\x00-\x1f]", name)
            or type(file["bytes"]) is not int or not 0 < file["bytes"] <= ATTACHMENT_FILE_MAX
            or type(file["sha256"]) is not str or not DIGEST.fullmatch(file["sha256"])):
        raise ValueError("invalid_release_attachment")
    return file


def stage_documents(config, door, endpoint, version, claim, attachments, directory):
    paths = []
    if sum(valid_attachment(entry)["bytes"] for entry in attachments) > config.attachment_max_bytes:
        raise ValueError("release_attachments_too_large")
    for index, file in enumerate(attachments):
        query = urlencode({"version": version, "claim_token": claim})
        reply = door("GET", f"{endpoint}/documents/{valid_uuid(file['document_id'])}?{query}", None)
        if (not reply.ok or reply.data is None or reply.content_type != file["content_type"]
                or len(reply.data) != file["bytes"] or sha256(reply.data).hexdigest() != file["sha256"]):
            raise JobError("release_attachment_unverified")
        folder = directory / str(index)
        folder.mkdir(mode=0o700)
        path = folder / file["name"]
        fd = os.open(path, os.O_CREAT | os.O_WRONLY | os.O_EXCL, 0o600)
        with os.fdopen(fd, "wb") as output:
            output.write(reply.data)
        paths.append(path)
    return paths


def sweep_deliveries(config, root, door, press, allowed, clock, managed, preflight, observe):
    folder = root / "outbox"
    presses = read_presses(root)
    retry = False
    blocked = set()
    for path in sorted(folder.glob("*.json")):
        receipt = read(path)
        if (type(receipt["base_version"]) is not int or receipt["base_version"] < 1
                or path.stem != key("outlook-outbox", receipt["proposal_id"], str(receipt["base_version"]))
                or not DIGEST.fullmatch(receipt["sha256"])):
            raise ValueError("outbox_receipt_identity_mismatch")
        if receipt["status"] == "sent" and not receipt.get("sent_at") and not receipt.get("refused"):
            matches = [item for item in observe() if item.get("sent_item_id") == receipt["sent_item_id"]
                       and (item.get("sender") or "").lower() == config.account]
            if len(matches) != 1:
                blocked.add(receipt["proposal_id"])
                retry = True
                continue
            receipt["sent_at"] = matches[0].get("sent_at") or iso(matches[0]["sent_unix"])
            save(path, receipt)
        retry |= record_receipt(door, path, receipt)
        if path.exists():
            blocked.add(receipt["proposal_id"])

    cursor_path = folder / "engine-reconcile-cursor"
    cursor = read(cursor_path, {})
    for unconfirmed in (False, True):
        unresolved = False
        query = {"limit": 100, **({"unconfirmed": "true"} if unconfirmed else {})}
        resume = cursor.get("after") if unconfirmed else None
        for drafts, after, _ in pages(door, "/jobs/reply-drafts", "drafts", owner=config.owner, query=query, after=resume):
            for draft in drafts:
                if draft["draft_id"] in blocked:
                    continue
                try:
                    unresolved |= check_legacy(config, draft, root, door, presses, observe, press, allowed,
                                               clock(), unconfirmed, preflight)
                except (JobError, ValueError) as error:
                    print(f"outlook-outbox draft deferred {error if isinstance(error, JobError) else type(error).__name__}",
                          flush=True)
                    unresolved = True
            if unconfirmed:
                carried = bool(cursor.get("unresolved")) or unresolved
                save(cursor_path, ({"after": after} | ({"unresolved": True} if carried else {})) if after else {})
                unresolved |= after is not None or carried
                break
        retry |= unresolved
    waiting_for_transport = False
    for route in ("/jobs/reply-draft-releases", "/jobs/doc-email-releases"):
        try:
            for releases, _, _ in pages(door, route, "releases"):
                if managed is None:
                    if releases:
                        waiting_for_transport = True
                        break
                    continue
                for row in releases:
                    if row["draft_id"] in blocked:
                        continue
                    try:
                        retry |= dispatch_release(config, root, door, row, managed, allowed, observe, clock, preflight)
                    except (JobError, ValueError, OSError):
                        retry = True
        except (JobError, ValueError, OSError):
            retry = True
    if waiting_for_transport:
        print("outlook-outbox managed_transport_unavailable", flush=True)
    return retry or waiting_for_transport


def sweep(config, root, door, sent, press, allowed, clock, managed=None, outreach=None, preflight=None,
          deliveries=True):
    if not ADDRESS.fullmatch(config.partner_cc) or config.partner_cc == config.account:
        raise ValueError("partner_copy_required")
    folder = root / "outbox"
    with locked(folder / "lock") as running, locked(root / "lock") as sending:
        if not (running and sending):
            return Pending.POLL | Pending.UNRESOLVED
        observed = None

        def observe():
            nonlocal observed
            if observed is None:
                observed = sent()
            return observed

        retry = deliveries and sweep_deliveries(config, root, door, press, allowed, clock, managed, preflight, observe)
        poll = False
        if outreach is not None:
            try:
                poll = sweep_lead_outreach(config, root, outreach, observe, press, allowed, clock, preflight)
            except (JobError, ValueError, OSError) as error:
                print(f"outlook-outbox lead outreach deferred {error if isinstance(error, JobError) else type(error).__name__}",
                      flush=True)
                # Outreach retries on its own minute poll, apart from the delivery backoff.
                poll = True
        return (Pending.UNRESOLVED if retry else Pending(0)) | (Pending.POLL if poll else Pending(0))
