import json
from pathlib import Path
import tempfile
import unittest
from uuid import UUID, uuid4

from adapter import Capture, CaptureError, draft_hash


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

    def publish(self):
        return self.capture.publish("2026-01-07T15:00:00Z", [self.deal], self.report)

    def test_publish_retries_with_same_claim_and_metadata_only(self):
        view = self.publish()
        original = list(self.calls)
        self.assertEqual([path.rsplit('/', 1)[-1] for path, _, _ in original],
                         [self.session.name, 'candidates', 'report', 'example'])
        self.calls.clear()
        self.assertEqual(self.publish(), view)
        self.assertEqual(self.calls, original)
        self.assertNotIn("Example body", json.dumps(original))
        self.assertNotIn("vendor@example.test", json.dumps(original))
        self.assertEqual(view["engine_call"]["activity_id"], self.receipt["activity_id"])

    def test_requires_approval_and_writes_at_most_one_draft(self):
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
        first = self.publish()["engine_call"]
        self.assertEqual(first["local_session"], self.session.name)
        self.assertEqual(str(UUID(first["source_session_id"])), first["source_session_id"])
        self.capture = Capture(self.session, self.jobs)
        self.assertEqual(self.publish()["engine_call"], first)

    def test_lost_outlook_receipt_does_not_repeat_the_creation(self):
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
