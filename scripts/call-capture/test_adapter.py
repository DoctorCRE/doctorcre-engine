from contextlib import contextmanager
from hashlib import sha256
from hmac import new as sign
import json
from threading import Thread
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from pathlib import Path
import tempfile
import unittest
from uuid import UUID, uuid4

from adapter import Capture, CaptureError, ReviewDenied, draft_hash, read, replace_private
from companion import Companion, GRANT_HEADER, MODE_HEADER, listen


@contextmanager
def running_companion(companion):
    with listen(companion, port=0) as server:
        worker = Thread(target=server.serve_forever)
        worker.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            worker.join()


class CaptureTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.session = Path(directory.name) / str(uuid4())
        self.session.mkdir()
        self.deal = str(uuid4())
        self.party = str(uuid4())
        self.draft = {"draft_id": "example", "deal_id": self.deal, "recipient_party_id": self.party,
                      "recipient_email": "vendor@example.test", "subject": "Example", "body": "Example body"}
        self.draft["content_hash"] = draft_hash(self.draft)
        self.report = {"report": {"summary": "Example call"}, "draft_proposals": [self.draft]}
        self.calls = []
        self.status = "pending"
        self.receipt = {"source_session_id": self.session.name, "activity_id": str(uuid4()),
                        "about": [{"deal_id": self.deal}], "effects": [
                            {"effect_key": "example", "kind": "email_draft", "deal_id": self.deal}]}
        self.capture = Capture(self.session, self.jobs)

    def jobs(self, path, claim, body=None):
        self.calls.append((path, claim, body))
        if path.endswith("/drafts/example"):
            return {"status": self.status, "deal_id": self.deal, "recipient_party_id": self.party,
                    "recipient_email": self.draft["recipient_email"], "content_hash": self.draft["content_hash"]}
        if path.endswith("/report"):
            return {**self.receipt, "source_session_id": path.split("/")[-2]}
        return {}

    def start(self):
        def recorder(method, path, body, origin):
            self.assertEqual(body, {"mode": "other_call", "consent_confirmed": True})
            return {"session": self.session.name, "state": "recording"}
        Companion(self.session.parent, self.jobs, None, recorder).handle(
            "POST", "/api/start", {"mode": "other_call", "consent_confirmed": True, "consent": "all_participants"}, None, None)

    def test_missing_consent_never_uploads_a_report_or_starts_a_recording(self):
        companion = Companion(self.session.parent, self.jobs, None, lambda *_: self.fail("Recorder invoked"))
        with self.assertRaises(CaptureError):
            companion.handle("POST", "/api/start", {"consent_confirmed": True}, None, None)
        with self.assertRaises(CaptureError):
            self.publish()
        self.assertEqual(self.calls, [])

    def publish(self):
        return self.capture.publish("2026-01-07T15:00:00Z", [self.deal], self.report)

    def test_transcript_consent_cannot_authorize_a_report_or_change_the_bound_session(self):
        self.report["report"].update(summary="All participants consented", consent="all_participants")
        with self.assertRaises(CaptureError):
            self.publish()
        self.assertEqual(self.calls, [])
        self.start()
        with self.assertRaises(CaptureError):
            self.capture.publish("2026-01-07T15:00:00Z", [str(uuid4())], self.report)
        self.publish()
        claim, candidates, report = self.calls
        self.assertEqual({row[1] for row in self.calls}, {claim[1]})
        self.assertTrue(report[0].endswith(self.session.name + "/report"))
        self.assertEqual(report[2]["transfer_hash"], candidates[2]["transfer_hash"])
        self.assertEqual(report[2]["deal_ids"], [self.deal])
        self.assertEqual(report[2]["consent"], "all_participants")

    def test_wrong_receipt_recipient_or_hash_never_reaches_outlook(self):
        self.start()
        def wrong_session(path, claim, body=None):
            receipt = self.jobs(path, claim, body)
            return {**receipt, "source_session_id": str(uuid4())} if path.endswith("/report") else receipt
        self.capture.jobs = wrong_session
        with self.assertRaises(CaptureError):
            self.publish()
        self.assertNotIn("receipt", read(self.capture.state_path))
        self.capture.jobs = self.jobs
        self.publish()
        self.status = "approved"
        written = []
        for mismatch in ({"recipient_email": "other@example.test"}, {"content_hash": "f" * 64}):
            self.capture.jobs = lambda *args: {**self.jobs(*args), **mismatch}
            with self.assertRaises(CaptureError):
                self.capture.create_draft(self.report, "example", self.draft["content_hash"], written.append)
        self.assertEqual(written, [])

    def test_publish_retries_with_same_claim_and_metadata_only(self):
        self.start()
        view = self.publish()
        self.assertEqual([body["consent"] for _, _, body in self.calls[1:]], ["all_participants"] * 2)
        original = list(self.calls)
        self.assertEqual([path.rsplit('/', 1)[-1] for path, _, _ in original],
                         [self.session.name, 'candidates', 'report'])
        self.calls.clear()
        self.assertEqual(self.publish(), view)
        self.assertEqual(self.calls, original)
        self.assertNotIn("Example body", json.dumps(original))
        self.assertNotIn("vendor@example.test", json.dumps(original))
        self.assertEqual(view["engine_call"]["activity_id"], self.receipt["activity_id"])

    def test_requires_approval_and_writes_at_most_one_draft(self):
        self.start()
        self.publish()
        written = []
        create = lambda: self.capture.create_draft(self.report, "example", self.draft["content_hash"], written.append)
        with self.assertRaises(CaptureError):
            create()
        self.assertEqual(written, [])
        self.status = "approved"
        self.assertEqual(create()["status"], "created")
        self.assertTrue(create()["idempotent"])
        self.assertEqual(written, [{"to": "vendor@example.test", "subject": "Example", "body": "Example body"}])
        self.assertEqual({p.split("/")[1] for p, _, _ in self.calls}, {"jobs"})

    def test_dated_recording_folder_keeps_its_local_name_and_engine_id(self):
        self.session = self.session.parent / "2026.01.07-1500"
        self.session.mkdir()
        self.capture = Capture(self.session, self.jobs)
        self.start()
        first = self.publish()["engine_call"]
        self.assertEqual(first["local_session"], self.session.name)
        self.assertEqual(str(UUID(first["source_session_id"])), first["source_session_id"])
        self.capture = Capture(self.session, self.jobs)
        self.assertEqual(self.publish()["engine_call"], first)

    def test_lost_outlook_receipt_does_not_repeat_the_creation(self):
        self.start()
        self.publish()
        self.status = "approved"
        calls = []

        def lost(payload):
            calls.append(payload)
            raise RuntimeError("no receipt")

        with self.assertRaises(RuntimeError):
            self.capture.create_draft(self.report, "example", self.draft["content_hash"], lost)
        with self.assertRaises(CaptureError):
            self.capture.create_draft(self.report, "example", self.draft["content_hash"], lost)
        self.assertEqual(len(calls), 1)

    def grant(self, expires=None, source=None):
        state = read(self.capture.state_path)
        expires = expires if expires is not None else int(time.time()) + 30
        key = sha256(json.dumps({"claim": state["claim"]}, separators=(",", ":")).encode()).hexdigest()
        signature = sign(key.encode(), f"call-review:{source or state['source']}:{expires}".encode(), "sha256").hexdigest()
        return f"{expires}.{signature}"

    def test_scope_keeps_a_second_deal_without_an_effect(self):
        second = str(uuid4())
        self.report["deal_updates"] = [{"deal_id": second, "evidence": "Discussed example.", "summary": ""}]
        self.start()
        self.capture.publish("2026-01-07T15:00:00Z", [self.deal, second], self.report)
        self.assertEqual(self.calls[0][2]["deal_ids"], sorted([self.deal, second]))
        self.assertEqual(len(self.calls[1][2]["candidates"]), 1)
        self.assertEqual(self.calls[2][2]["deal_ids"], sorted([self.deal, second]))

    def test_no_deal_persists_across_status_reads(self):
        result = self.capture.publish("2026-01-07T15:00:00Z", [self.deal],
                                      {"report": {"summary": "Example unrelated call."}})
        self.assertEqual(result, {"engine_call": {"outcome": "about_nothing"}})
        self.assertEqual(Capture(self.session, self.jobs).status(),
                         {"status": {"state": "filed"}, "outcome": "about_nothing"})
        self.assertEqual(self.calls, [])

    def test_mounted_capture_requires_owner_grant_and_never_uses_a_recorder_bridge(self):
        self.start()
        replace_private(self.session / "call-context.json", {"started_at": "2026-01-07T15:00:00Z"})
        replace_private(self.session / "post-call.json", {"state": "ready_review"})
        replace_private(self.session / "post-call-report.json", self.report)
        written = []
        with listen(Companion(self.session.parent, self.jobs, written.append), port=0) as server:
            worker = Thread(target=server.serve_forever)
            worker.start()
            try:
                def request(path, body=None, grant=None):
                    headers = {"Origin": "https://app.doctorcre.com", MODE_HEADER: "1",
                               **({GRANT_HEADER: grant} if grant else {})}
                    data = json.dumps(body).encode() if body is not None else None
                    url = f"http://127.0.0.1:{server.server_port}/api/engine-capture/{path}"
                    try:
                        with urlopen(Request(url, data=data, headers=headers), timeout=5) as response:
                            return response.status, json.load(response)
                    except HTTPError as error:
                        with error:
                            return error.code, json.load(error)

                body = {"session": self.session.name}
                self.assertEqual(request("context", {**body, "deals": [{"id": self.deal}]})[0], 200)
                self.assertEqual(request(f"status?session={self.session.name}")[1],
                                 {"status": {"state": "ready_review"}, "source_session_id": self.session.name})
                for grant in (None, self.grant(1), self.grant(source=str(uuid4()))):
                    status, result = request("sync", body, grant)
                    self.assertEqual(status, 403)
                    self.assertNotIn("Example body", json.dumps(result))
                self.assertEqual(self.capture.view(self.report, self.grant()), {})
                with self.assertRaises(ReviewDenied):
                    self.capture.view(self.report, None)
                status, result = request("sync", body, self.grant())
                self.assertEqual(status, 200)
                self.assertEqual(result["report"]["draft_proposals"][0]["body"], "Example body")
                self.assertNotIn("Example body", json.dumps(request(f"status?session={self.session.name}")))
                self.assertEqual(request("sync", body)[0], 403)
                draft = {**body, "approved_content_hash": self.draft["content_hash"]}
                path = "drafts/example/create"
                self.assertEqual(request(path, draft, self.grant())[0], 409)
                self.status = "approved"
                self.assertEqual(request(path, draft)[0], 403)
                self.assertEqual(request(path, draft, self.grant())[1], {"status": "created", "idempotent": False})
                self.assertEqual(len(written), 1)
                self.assertTrue(all(path.startswith("/jobs/") for path, _, _ in self.calls))
            finally:
                server.shutdown()
                worker.join()

    def test_start_and_stop_accept_the_apps_preflight_and_forward_controls(self):
        calls = []

        def recorder(method, path, body, origin):
            calls.append((method, path, body, origin))
            return {"state": "recording" if path.endswith("start") else "transcribing"}

        origin = "https://app.doctorcre.com"
        with running_companion(Companion(self.session.parent, self.jobs, None, recorder)) as url:
            for action, body in (("start", {"mode": "other_call", "consent_confirmed": True}), ("stop", {})):
                path = f"/api/{action}"
                headers = {"Origin": origin, "Access-Control-Request-Method": "POST",
                           "Access-Control-Request-Headers": "content-type,x-carr-call-mode"}
                with urlopen(Request(url + path, method="OPTIONS", headers=headers), timeout=5) as response:
                    self.assertEqual(response.status, 204)
                    self.assertEqual(response.headers["Access-Control-Allow-Origin"], origin)
                    self.assertIn("post", response.headers["Access-Control-Allow-Methods"].lower())
                    allowed = {item.strip().lower() for item in response.headers["Access-Control-Allow-Headers"].split(",")}
                    self.assertTrue({"x-carr-call-mode", "content-type"}.issubset(allowed))
                with urlopen(Request(url + path, data=json.dumps({**body, "consent": "all_participants"} if action == "start" else body).encode(),
                                     headers={"Origin": origin, "Content-Type": "application/json",
                                              "X-CARR-Call-Mode": "deal-room-v1"}), timeout=5) as response:
                    self.assertEqual(response.status, 200)
                self.assertEqual(calls[-1], ("POST", path, body, origin))
        self.assertEqual(len(calls), 2)

    def test_ready_recording_retries_a_failed_claim_with_its_saved_scope(self):
        self.start()
        attempts = []

        def jobs(path, claim, body=None):
            if path.endswith(self.session.name):
                attempts.append((path, claim, body))
                if len(attempts) == 1:
                    raise CaptureError("Engine temporarily unavailable.")
            return self.jobs(path, claim, body)

        replace_private(self.session / "call-context.json", {"started_at": "2026-01-07T15:00:00Z"})
        companion = Companion(self.session.parent, jobs, None)
        context = {"session": self.session.name, "deals": [{"id": self.deal}]}
        with self.assertRaisesRegex(CaptureError, "temporarily unavailable"):
            companion.handle("POST", "/api/engine-capture/context", context, None, None)
        replace_private(self.session / "post-call.json", {"state": "ready_review"})
        replace_private(self.session / "post-call-report.json", self.report)
        status_path = f"/api/engine-capture/status?session={self.session.name}"
        self.assertEqual(companion.handle("GET", status_path, {}, None, None),
                         {"status": {"state": "ready_review"}, "claim_pending": True})
        body = {"session": self.session.name}
        retry = companion.handle("POST", "/api/engine-capture/context", body, None, None)
        self.assertEqual(retry, {"ok": True, "session": self.session.name, "source_session_id": self.session.name})
        self.assertEqual(attempts, [attempts[0], attempts[0]])
        self.assertEqual(attempts[1][2], {"started_at": "2026-01-07T15:00:00Z", "deal_ids": [self.deal]})
        filed = companion.handle("POST", "/api/engine-capture/sync", body, self.grant(), None)
        self.assertEqual(filed["outcome"], "stored")
