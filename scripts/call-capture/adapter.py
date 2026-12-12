"""Publish private recorder reports and create explicitly approved Outlook drafts."""

import argparse
from collections.abc import Callable
from contextlib import contextmanager
import fcntl
from hashlib import sha256
from hmac import compare_digest, new as sign
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from tempfile import NamedTemporaryFile
from urllib.error import HTTPError
from urllib.parse import quote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from uuid import UUID, uuid4


class CaptureError(Exception):
    pass


class ReviewDenied(CaptureError):
    pass


def digest(value):
    return sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def draft_hash(draft):
    return digest({field: draft[field] for field in ("recipient_party_id", "subject", "body")})


def replace_private(path, value):
    with NamedTemporaryFile(dir=path.parent, mode="w", delete=False) as file:
        try:
            json.dump(value, file)
            file.flush()
            os.fsync(file.fileno())
            os.replace(file.name, path)
        finally:
            Path(file.name).unlink(missing_ok=True)


def read(path, fallback=None):
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        return fallback


def candidates(report):
    for owner in ("joe", "dell"):
        field = f"{owner}_tasks"
        for index, task in enumerate(report.get(field, [])):
            yield {"effect_key": f"{field}:{index}", "kind": "next_step",
                   "deal_id": task["deal_id"], "evidence": task["evidence"],
                   "what": task["title"], "owner": owner,
                   **({"due_on": task["due_on"]} if task.get("due_on") else {})}
    for index, update in enumerate(report.get("deal_updates", [])):
        common = {"deal_id": update["deal_id"], "evidence": update["evidence"]}
        if update.get("summary", "").strip():
            yield {**common, "effect_key": f"update:{index}", "kind": "log_call", "what": update["summary"], "automatic": True}
        if step := update.get("next_step"):
            yield {**common, "effect_key": f"step:{index}", "kind": "next_step", "what": step["text"],
                   **({"automatic": True} if step.get("apply") == "automatic" else {}),
                   **({"due_on": step["next_date"]} if step.get("next_date") else {})}
        if phase := update.get("phase_move"):
            yield {**common, "effect_key": f"phase:{index}", "kind": "phase_move", "to": phase["value"],
                   **({"automatic": True} if phase.get("apply") == "automatic" else {}),
                   **({"on": phase["started_on"]} if phase.get("started_on") else {})}
    for draft in report.get("draft_proposals", []):
        if draft["content_hash"] != draft_hash(draft):
            raise CaptureError("Draft content has changed.")
        yield {"effect_key": draft["draft_id"], "kind": "email_draft", "deal_id": draft["deal_id"],
               "recipient_party_id": draft["recipient_party_id"], "content_hash": draft["content_hash"]}


class Capture:
    def __init__(self, directory: Path, jobs: Callable):
        self.directory = directory
        self.jobs = jobs
        self.state_path = directory / "engine-capture.json"

    def path(self, state):
        return f"/jobs/call-captures/{UUID(state['source'])}"

    def claim(self, started_at, recorded_deals):
        with self.locked() as state:
            result = self.jobs(self.path(state), state["claim"], {
                "started_at": started_at, "deal_ids": sorted(set(recorded_deals)),
            })
            if not state.get("claimed"):
                state["claimed"] = True
                replace_private(self.state_path, state)
            return result

    def authorize_review(self, grant):
        state = read(self.state_path, {})
        expires, _, signature = (grant or "").partition(".")
        if not state.get("claim") or not expires.isascii() or not expires.isdecimal() or len(expires) > 12:
            raise ReviewDenied("Open this recording from its owner’s signed-in App.")
        key = sha256(json.dumps({"claim": state["claim"]}, separators=(",", ":")).encode()).hexdigest()
        expected = sign(key.encode(), f"call-review:{state['source']}:{expires}".encode(), "sha256").hexdigest()
        if int(expires) <= time.time() or not compare_digest(signature.encode(), expected.encode()):
            raise ReviewDenied("Open this recording from its owner’s signed-in App.")

    @contextmanager
    def locked(self):
        lock = os.open(self.directory / ".engine-capture.lock", os.O_RDWR | os.O_CREAT, 0o600)
        with os.fdopen(lock, "r+") as file:
            fcntl.flock(file, fcntl.LOCK_EX)
            state = read(self.state_path)
            if state is None:
                try:
                    source = UUID(self.directory.name)
                except ValueError:
                    source = uuid4()
                state = {"source": str(source), "claim": str(uuid4()), "drafts": {}}
                replace_private(self.state_path, state)
            yield state

    def publish(self, started_at, recorded_deals, report):
        items = list(candidates(report))
        deal_ids = sorted({item["deal_id"] for field in ("deal_updates", "joe_tasks", "dell_tasks", "draft_proposals")
                           for item in report.get(field, [])})
        if not set(deal_ids).issubset(recorded_deals):
            raise CaptureError("The report names a deal outside the recorded context.")
        if not deal_ids:
            with self.locked() as state:
                if state.get("receipt"):
                    raise CaptureError("A filed call cannot change its deal scope.")
                state["about_nothing"] = True
                replace_private(self.state_path, state)
            return {"engine_call": {"outcome": "about_nothing"}}
        # Consent comes from the start of this recording, never the transcript or model.
        consent = read(self.state_path, {}).get("consent")
        if consent != "all_participants":
            raise CaptureError("Recording consent is unavailable. Log manual notes on the deal.")
        narrative = report["report"]
        sections = [narrative.get("summary", "").strip()]
        for field in ("decisions", "open_questions"):
            sections.extend(narrative.get(field, []))
        summary = "\n\n".join(section for section in sections if section) or None
        transfer_hash = digest({"candidates": items, "deal_ids": deal_ids, "summary": summary})
        self.claim(started_at, recorded_deals)
        with self.locked() as state:
            if state.get("about_nothing"):
                raise CaptureError("A finished call cannot change its deal scope.")
            claim = state["claim"]
            path = self.path(state)
            self.jobs(path + "/candidates", claim, {"transfer_hash": transfer_hash, "candidates": items, "consent": consent})
            receipt = self.jobs(path + "/report", claim, {
                "transfer_hash": transfer_hash, "deal_ids": deal_ids, "summary": summary, "consent": consent,
            })
            if receipt.get("source_session_id") != state["source"] or not receipt.get("activity_id"):
                raise CaptureError("Engine call receipt did not match.")
            state["receipt"] = receipt
            replace_private(self.state_path, state)
            return {"engine_call": {**receipt, "local_session": self.directory.name, "outcome": "stored"}}

    def status(self):
        state = read(self.state_path, {})
        status = read(self.directory / "post-call.json", {"state": "awaiting_context"})
        outcome = "stored" if state.get("receipt") else "about_nothing" if state.get("about_nothing") else None
        result = {"status": {"state": "filed" if outcome else status["state"]}}
        if not state.get("about_nothing"):
            if state.get("claimed") or state.get("receipt"):
                result["source_session_id"] = state["source"]
            elif state.get("scope", {}).get("deal_ids"):
                result["claim_pending"] = True
        if outcome:
            result["outcome"] = outcome
        return result

    def view(self, report, grant):
        self.authorize_review(grant)
        state = read(self.state_path, {})
        receipt = state.get("receipt")
        if not receipt:
            return {}
        effects = {item["effect_key"]: item for item in receipt["effects"] if item["kind"] == "email_draft"}
        drafts = []
        for draft in report.get("draft_proposals", []):
            key = draft["draft_id"]
            if key not in effects:
                continue
            decision = self.jobs(f"{self.path(state)}/drafts/{quote(key, safe='')}", state["claim"])
            if decision.get("content_hash") != draft_hash(draft) or decision["deal_id"] != draft["deal_id"] or (
                decision["recipient_party_id"], decision["recipient_email"]
            ) != (draft["recipient_party_id"], draft["recipient_email"]):
                continue
            local = state["drafts"].get(key, {})
            status = local.get("status", decision["status"])
            drafts.append({**draft, "candidate_id": key,
                           "status": {"approved": "confirmed", "dismissed": "skipped"}.get(status, status)})
        return {"report": report["report"],
                "engine_call": {**receipt, "local_session": self.directory.name, "outcome": "stored"},
                "draft_proposals": drafts}

    def create_draft(self, report, key, approved_hash, create_outlook_draft):
        local = next((item for item in report.get("draft_proposals", []) if item["draft_id"] == key), None)
        if local is None or approved_hash != draft_hash(local):
            raise CaptureError("Approve the current draft content before creating it.")
        with self.locked() as state:
            if not state.get("receipt"):
                raise CaptureError("File this call before creating a draft.")
            expected = {"status": "approved", "content_hash": approved_hash, "deal_id": local["deal_id"],
                        "recipient_party_id": local["recipient_party_id"], "recipient_email": local["recipient_email"]}
            answer = self.jobs(f"{self.path(state)}/drafts/{quote(key, safe='')}", state["claim"])
            if answer != expected:
                raise CaptureError("Engine approval or the exact recipient did not match.")
            prior = state["drafts"].get(key)
            if prior:
                if prior == {"content_hash": approved_hash, "status": "created"}:
                    return {"status": "created", "idempotent": True}
                raise CaptureError("Check Outlook for this draft before retrying.")
            state["drafts"][key] = {"content_hash": approved_hash, "status": "needs_attention"}
            replace_private(self.state_path, state)
            create_outlook_draft({"to": answer["recipient_email"], "subject": local["subject"], "body": local["body"]})
            state["drafts"][key]["status"] = "created"
            replace_private(self.state_path, state)
            return {"status": "created", "idempotent": False}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        raise CaptureError("Engine jobs redirected the call capture request.")


def engine_jobs():
    origin = os.environ["DOCTORCRE_ENGINE_ORIGIN"].rstrip("/")
    url = urlsplit(origin)
    if url.scheme != "https" or not url.hostname or url.path or url.username or url.password or url.query or url.fragment:
        raise CaptureError("Set DOCTORCRE_ENGINE_ORIGIN to the HTTPS Engine origin.")
    headers = {"CF-Access-Client-Id": os.environ["DOCTORCRE_JOBS_CLIENT_ID"],
               "CF-Access-Client-Secret": os.environ["DOCTORCRE_JOBS_CLIENT_SECRET"],
               "Engine-Job": "call_capture", "Engine-For-User": os.environ["DOCTORCRE_CALL_PARTNER"]}
    opener = build_opener(NoRedirect())

    def request(path, claim, body=None):
        request_headers = {**headers, "Capture-Claim": claim, "Content-Type": "application/json"}
        try:
            with opener.open(Request(origin + path, data=json.dumps(body).encode() if body is not None else None,
                                     headers=request_headers), timeout=15) as response:
                return json.load(response)
        except HTTPError as error:
            raise CaptureError(f"Engine refused call capture (HTTP {error.code}).") from None
    return request


def create_outlook_draft(payload):
    result = subprocess.run([os.environ["DOCTORCRE_OUTLOOK_DRAFT_EXECUTABLE"]], input=json.dumps(payload),
                            text=True, capture_output=True, timeout=90, check=False)
    if result.returncode:
        raise CaptureError("Outlook did not confirm draft creation. Check Outlook before retrying.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operation", choices=("claim", "publish", "report", "create-draft"))
    parser.add_argument("session_dir", type=Path)
    args = parser.parse_args()
    try:
        capture = Capture(args.session_dir, engine_jobs())
        if args.operation == "claim":
            body = json.load(sys.stdin)
            print(json.dumps(capture.claim(body["started_at"], body["deal_ids"])))
            return
        if args.operation == "report":
            print(json.dumps(capture.status()))
            return
        report = read(args.session_dir / "post-call-report.json")
        if report is None:
            raise CaptureError("The local call report is unavailable.")
        body = json.load(sys.stdin)
        if args.operation == "publish":
            result = capture.publish(body["started_at"], body["deal_ids"], report)
        else:
            result = capture.create_draft(report, body["draft_id"], body["approved_content_hash"], create_outlook_draft)
        print(json.dumps(result))
    except (CaptureError, OSError, subprocess.SubprocessError, KeyError, ValueError) as error:
        print(json.dumps({"error": str(error) if isinstance(error, CaptureError) else "Local call capture could not finish."}))
        sys.exit(1)


if __name__ == "__main__":
    main()
