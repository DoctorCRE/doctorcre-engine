from datetime import timedelta
from hashlib import sha256
from io import BytesIO
import json
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from studio.mail.engine import Reply
from studio.mail.intake import capture

from test_runtime import CONFIG, DEAL, DRAFT, Engine, NOW, SENDER


def pdf(*pages):
    writer = PdfWriter()
    for text in pages:
        page = writer.add_blank_page(width=612, height=792)
        page[NameObject("/Resources")] = DictionaryObject({
            NameObject("/Font"): DictionaryObject({NameObject("/F1"): DictionaryObject({
                NameObject("/Type"): NameObject("/Font"), NameObject("/Subtype"): NameObject("/Type1"),
                NameObject("/BaseFont"): NameObject("/Helvetica"),
            })}),
        })
        stream = DecodedStreamObject()
        stream.set_data(f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode())
        page[NameObject("/Contents")] = writer._add_object(stream)
    buffer = BytesIO()
    writer.write(buffer)
    return buffer.getvalue()


class LeaseTextTests(unittest.TestCase):
    def test_filed_pdf_uses_receipt_ids_and_only_an_unsavable_candidate_runs_claude(self):
        for title, savable, existing in [("LEASE AGREEMENT", True, False),
                                         ("LETTER OF INTENT", False, False),
                                         ("LEASE AGREEMENT", None, False),
                                         ("LEASE AGREEMENT", False, True)]:
            with self.subTest(title=title, savable=savable, existing=existing):
                self.exercise_extraction(title, savable, existing)

    def exercise_extraction(self, title, savable, existing):
        config = SimpleNamespace(**(vars(CONFIG) | {"claude": "/fixture/claude"}))
        page_text = [title, "Commencement Date: January 1, 2027"]
        data = pdf(*page_text)
        digest = sha256(data).hexdigest()
        mail = {"id": 1, "message_id": "lease@example.net", "sent_unix": NOW.timestamp(),
                "sender": SENDER, "body_kind": "full", "body": "Fixture attachment"}
        item = {"id": 2, "message_id": 1, "name": "example.pdf", "size": len(data),
                "name_verified": 1, "path": "~/Files/S0/1/Attachments/1/example.pdf"}
        copy = SimpleNamespace(messages=[mail], attachments=[item], events=[], meta={}, sent=[])
        route = f"/jobs/deals/{DEAL}/documents/{DRAFT}/extractions"
        receipts = iter([Reply(202, {"status": "waiting_for_link"}),
                         Reply(201, {"status": "filed", "deal_id": DEAL, "document_id": DRAFT, "existing": True}),
                         Reply(201, {"status": "filed", "deal_id": DEAL, "document_id": DRAFT, "existing": True})])
        door = Engine(**{
            "/jobs/leads/sources": {"senders": []}, "/jobs/invoice-emails/senders": {"senders": []},
            "/jobs/filed-emails?limit=200": {"emails": []}, "/jobs/calendar/agenda": {},
            "/jobs/activities": {"status": "stored"}, f"/jobs/files/{digest}": {"content_type": "application/pdf"},
            "/jobs/attachments": lambda _: next(receipts),
            f"/jobs/documents/{DRAFT}": lambda _: Reply(200, data=data),
            route: lambda body: (Reply(201, {"existing": existing, "candidate": {"savable": savable}})
                                 if body["method"] == "pdf_text" else Reply(503)),
        })
        reading = {"field": "commencement_on", "value": "2027-01-01", "page": 1, "start": 19, "end": 34,
                   "method": "structured_extraction"}
        state = {}
        with patch("subprocess.run", return_value=SimpleNamespace(stdout=json.dumps({
                "structured_output": {"readings": [reading]}}))) as claude:
            capture(config, state, lambda: None, door, copy, NOW, lambda _: data)
            self.assertFalse(any(path == route for _, path, _ in door.calls))
            copy.attachments = []
            capture(config, state, lambda: None, door, copy, NOW + timedelta(days=1), self.fail)
            state = json.loads(json.dumps(state))
            copy.attachments = [dict(item, id=3)]
            capture(config, state, lambda: None, door, copy, NOW + timedelta(days=2), lambda _: data)
            attempts = int(savable is False and not existing)
            self.assertEqual(claude.call_count, attempts)
            if attempts:
                args, kwargs = claude.call_args
                self.assertEqual(args[0][0], "/fixture/claude")
                self.assertIn("--no-session-persistence", args[0])
                self.assertEqual(json.loads(kwargs["input"]), {"pages": page_text})
        requests = [body for method, path, body in door.calls if method == "POST" and path == route]
        self.assertEqual([body["method"] for body in requests], ["pdf_text"] + ["structured_extraction"] * attempts)
        self.assertEqual(requests[0]["pages"], page_text)
        self.assertIsNone(requests[0]["model"])
        if attempts:
            self.assertEqual(requests[1]["readings"], [reading])
            self.assertEqual(requests[1]["model"], CONFIG.model)
            self.assertEqual(requests[0]["text_format_version"], requests[1]["text_format_version"])
            self.assertNotEqual(requests[0]["idempotency_key"], requests[1]["idempotency_key"])
