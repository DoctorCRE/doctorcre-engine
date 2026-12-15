from datetime import timedelta
from hashlib import sha256
from io import BytesIO
import json
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from subprocess import TimeoutExpired

from studio.mail.engine import Reply
from studio.mail.intake import capture
from studio.mail.lease_text import has_text, pdf_text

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


SOURCE = "00000000-0000-4000-8000-000000000003"
READING = {"field": "commencement_on", "value": "2027-01-01", "page": 1, "start": 19, "end": 34,
           "method": "structured_extraction"}


def filed_mail(data, name="scan0042.pdf"):
    mail = {"id": 1, "message_id": "file@example.net", "sent_unix": NOW.timestamp(),
            "sender": SENDER, "body_kind": "full", "body": "Fixture attachment"}
    item = {"id": 2, "message_id": 1, "name": name, "size": len(data),
            "name_verified": 1, "path": f"~/Files/S0/1/Attachments/1/{name}"}
    return SimpleNamespace(messages=[mail], attachments=[item], events=[], meta={}, sent=[])


def door_for(data, extraction, download=None, filings=None):
    digest = sha256(data).hexdigest()
    receipts = iter(filings or [Reply(201, {"status": "filed", "deal_id": DEAL, "document_id": DRAFT})])
    return Engine(**{
        "/jobs/leads/sources": {"senders": []}, "/jobs/invoice-emails/senders": {"senders": []},
        "/jobs/filed-emails?limit=200": {"emails": []}, "/jobs/calendar/agenda": {},
        "/jobs/activities": {"status": "stored"}, f"/jobs/files/{digest}": {"content_type": "application/pdf"},
        "/jobs/attachments": lambda _: next(receipts),
        f"/jobs/documents/{DRAFT}": lambda _: download or Reply(200, data=data),
        f"/jobs/deals/{DEAL}/documents/{DRAFT}/extractions": extraction,
    })


def text_posts(door):
    return [body for method, path, body in door.calls if method == "POST" and path.endswith("/extractions")]


class LeaseTextTests(unittest.TestCase):
    def test_every_filed_pdf_posts_its_unchanged_pages_once_whatever_its_name(self):
        data = pdf("Premises schedule", "Commencement Date: January 1, 2027")
        copy = filed_mail(data)
        door = door_for(data, {"existing": False, "structured_allowed": False},
                        filings=[Reply(202, {"status": "waiting_for_link"}),
                                 Reply(201, {"status": "filed", "deal_id": DEAL, "document_id": DRAFT}),
                                 Reply(201, {"status": "filed", "deal_id": DEAL, "document_id": DRAFT})])
        state = {}
        capture(CONFIG, state, lambda: None, door, copy, NOW, lambda _: data)
        self.assertEqual(text_posts(door), [])
        copy.attachments = []
        capture(CONFIG, state, lambda: None, door, copy, NOW + timedelta(days=1), self.fail)
        copy.attachments = [dict(filed_mail(data).attachments[0], id=3)]
        capture(CONFIG, json.loads(json.dumps(state)), lambda: None, door, copy, NOW + timedelta(days=2),
                lambda _: data)
        [posted] = text_posts(door)
        self.assertEqual(posted["pages"], ["Premises schedule", "Commencement Date: January 1, 2027"])
        self.assertEqual(posted["sha256"], sha256(data).hexdigest())
        self.assertEqual(posted["coverage"], "complete")
        self.assertIsNone(posted["model"])

    def test_no_text_is_posted_for_wrong_bytes_or_a_denied_download(self):
        data = pdf("LEASE AGREEMENT")
        for name, download in [("wrong-bytes.pdf", Reply(200, data=pdf("Other"))),
                               ("denied.pdf", Reply(404, {"error": "not_found"}, data=data))]:
            with self.subTest(name=name):
                door = door_for(data, {}, download=download,
                                filings=[Reply(202, {"status": "waiting_for_link"}),
                                         Reply(201, {"status": "filed", "deal_id": DEAL, "document_id": DRAFT})])
                state, copy = {}, filed_mail(data, name)
                capture(CONFIG, state, lambda: None, door, copy, NOW, lambda _: data)
                copy.attachments = []
                capture(CONFIG, state, lambda: None, door, copy, NOW + timedelta(days=1), self.fail)
                self.assertEqual(text_posts(door), [])

    def test_filed_non_pdf_skips_text_and_model_extraction(self):
        buffer = BytesIO()
        with ZipFile(buffer, "w") as archive:
            archive.writestr("[Content_Types].xml", "<Types/>")
            archive.writestr("word/document.xml", "<document/>")
        word = buffer.getvalue()
        door = door_for(word, {"existing": False, "structured_allowed": True, "extraction_id": SOURCE})
        config = SimpleNamespace(**(vars(CONFIG) | {"claude": "/fixture/claude"}))
        with patch("subprocess.run") as model:
            self.assertTrue(capture(config, {}, lambda: None, door, filed_mail(word, "notes.docx"), NOW,
                                    lambda _: word))
        self.assertIn("/jobs/attachments", [path for _, path, _ in door.calls])
        self.assertEqual(text_posts(door), [])
        model.assert_not_called()

    def test_page_text_maps_to_exact_coverage_without_moving_pages(self):
        from pypdf import PageObject
        from pypdf.errors import PdfReadError

        blank = pdf("", "")
        mixed = pdf("LEASE AGREEMENT", "", "Signature page")
        encrypted = BytesIO()
        writer = PdfWriter(clone_from=BytesIO(pdf("LEASE AGREEMENT")))
        writer.encrypt(user_password="", owner_password="example", algorithm="RC4-128")
        writer.write(encrypted)
        oversized = PdfWriter()
        for _ in range(1001):
            oversized.add_blank_page(width=72, height=72)
        many = BytesIO()
        oversized.write(many)
        cases = [
            (pdf("LEASE AGREEMENT", "Commencement"), "complete", ["LEASE AGREEMENT", "Commencement"]),
            (blank, "no_text", ["", ""]),
            (mixed, "partial", ["LEASE AGREEMENT", "", "Signature page"]),
            (encrypted.getvalue(), "unavailable", []),
            (b"%PDF-1.7\nnot a document\n%%EOF", "unavailable", []),
            (many.getvalue(), "unavailable", []),
            (pdf("x" * 250001, "y" * 250000), "unavailable", []),
        ]
        for data, coverage, pages in cases:
            with self.subTest(coverage=coverage, pages=len(pages)):
                text = pdf_text(data)
                self.assertEqual((text["coverage"], text["pages"]), (coverage, pages))
                self.assertEqual(text["sha256"], sha256(data).hexdigest())
        original = PageObject.extract_text
        calls = iter(range(3))

        def failing_middle(page, *args, **kwargs):
            if next(calls) == 1:
                raise PdfReadError("example damaged page")
            return original(page, *args, **kwargs)

        with patch.object(PageObject, "extract_text", failing_middle):
            self.assertEqual(pdf_text(pdf("LEASE", "Damaged", "Signature page"))["pages"],
                             ["LEASE", "", "Signature page"])
        with patch.object(PageObject, "extract_text", side_effect=PdfReadError("example")):
            self.assertEqual(pdf_text(pdf("LEASE"))["coverage"], "unavailable")
        self.assertFalse(has_text("\t\x1c\x85\xa0\u1680\u2000\u200a\u2028\u202f\u205f\u3000"))
        self.assertTrue(has_text("\u200b"))

    def test_an_unreadable_attachment_does_not_stop_its_sibling(self):
        good = pdf("LEASE AGREEMENT")
        bad = b"%PDF-1.7\nnot a document\n%%EOF"
        files = {"good.pdf": good, "bad.pdf": bad}
        mail = filed_mail(good).messages[0]
        attachments = [{"id": n, "message_id": 1, "name": name, "size": len(data), "name_verified": 1,
                        "path": name} for n, (name, data) in enumerate(files.items(), 2)]
        copy = SimpleNamespace(messages=[mail], attachments=attachments, events=[], meta={}, sent=[])
        documents = iter([DRAFT, SOURCE])
        door = door_for(good, lambda _: Reply(201, {"existing": False, "structured_allowed": False}))
        door.routes.update({
            f"/jobs/files/{sha256(bad).hexdigest()}": {},
            "/jobs/attachments": lambda _: Reply(201, {"status": "filed", "deal_id": DEAL,
                                                       "document_id": next(documents)}),
            f"/jobs/deals/{DEAL}/documents/{SOURCE}/extractions": {},
        })
        self.assertTrue(capture(CONFIG, {}, lambda: None, door, copy, NOW, files.get))
        self.assertEqual(sorted(post["coverage"] for post in text_posts(door)), ["complete", "unavailable"])

    def test_only_a_fresh_eligible_receipt_permits_one_configured_model_call(self):
        allowed = {"existing": False, "structured_allowed": True, "extraction_id": SOURCE}
        cases = [
            ("allowed", allowed, "/fixture/claude", {"structured_output": {"readings": [READING]}}, 1, 2),
            ("abstains", allowed, "/fixture/claude", {"structured_output": {"readings": []}}, 1, 2),
            ("refused", dict(allowed, structured_allowed=False, savable=False), "/fixture/claude", None, 0, 1),
            ("replay", dict(allowed, existing=True), "/fixture/claude", None, 0, 1),
            ("bad id", dict(allowed, extraction_id="example"), "/fixture/claude", None, 0, 1),
            ("no provider", allowed, None, None, 0, 1),
            ("invalid reply", allowed, "/fixture/claude", {"structured_output": {"readings": "none"}}, 1, 1),
            ("timeout", allowed, "/fixture/claude", TimeoutExpired("claude", 180), 1, 1),
        ]
        for name, receipt, claude, reply, calls, posts in cases:
            with self.subTest(name=name):
                data = pdf("LEASE AGREEMENT", "Commencement Date: January 1, 2027")
                config = SimpleNamespace(**(vars(CONFIG) | {"claude": claude}))
                door = door_for(data, lambda body: Reply(201, receipt) if body["method"] == "pdf_text"
                                else Reply(503))
                outcome = ({"side_effect": reply} if isinstance(reply, Exception)
                           else {"return_value": SimpleNamespace(stdout=json.dumps(reply))})
                state = {}
                with patch("subprocess.run", **outcome) as model:
                    capture(config, state, lambda: None, door, filed_mail(data), NOW, lambda _: data)
                    restarted = json.loads(json.dumps(state))
                    capture(config, restarted, lambda: None, door, filed_mail(data, "again.pdf"),
                            NOW + timedelta(hours=1), lambda _: data)
                self.assertEqual(model.call_count, calls)
                bodies = text_posts(door)
                self.assertEqual(len(bodies), posts)
                if posts == 2:
                    text, structured = bodies
                    self.assertEqual(structured["source_id"], SOURCE)
                    self.assertEqual(structured["sha256"], text["sha256"])
                    self.assertEqual(structured["readings"], [READING] if name == "allowed" else [])
                    self.assertEqual(structured["text_format_version"], text["text_format_version"])
                    self.assertNotEqual(structured["idempotency_key"], text["idempotency_key"])
                    self.assertEqual(json.loads(model.call_args.kwargs["input"]),
                                     {"pages": text["pages"]})

    def test_malformed_model_replies_post_nothing_and_the_sibling_still_runs(self):
        malformed = [None, [], "readings", {"structured_output": None},
                     {"structured_output": {"readings": [], "extra": 1}}]
        valid = {"structured_output": {"readings": []}}
        for reply in malformed:
            with self.subTest(reply=reply):
                files = {"lease-a.pdf": pdf("LEASE AGREEMENT", "First"),
                         "lease-b.pdf": pdf("LEASE AGREEMENT", "Second")}
                mail = filed_mail(files["lease-a.pdf"]).messages[0]
                attachments = [{"id": n, "message_id": 1, "name": name, "size": len(data), "name_verified": 1,
                                "path": name} for n, (name, data) in enumerate(files.items(), 2)]
                copy = SimpleNamespace(messages=[mail], attachments=attachments, events=[], meta={}, sent=[])
                documents = iter([DRAFT, SOURCE])
                receipt = lambda body: Reply(201, {"existing": False, "structured_allowed": True,
                                                   "extraction_id": SOURCE} if body["method"] == "pdf_text" else {})
                door = door_for(files["lease-a.pdf"], receipt)
                door.routes.update({
                    f"/jobs/files/{sha256(files['lease-b.pdf']).hexdigest()}": {},
                    "/jobs/attachments": lambda _: Reply(201, {"status": "filed", "deal_id": DEAL,
                                                               "document_id": next(documents)}),
                    f"/jobs/deals/{DEAL}/documents/{SOURCE}/extractions": receipt,
                })
                config = SimpleNamespace(**(vars(CONFIG) | {"claude": "/fixture/claude"}))
                outputs = [SimpleNamespace(stdout=json.dumps(item)) for item in (reply, valid)]
                with patch("subprocess.run", side_effect=outputs) as model:
                    self.assertTrue(capture(config, {}, lambda: None, door, copy, NOW, files.get))
                self.assertEqual(model.call_count, 2)
                bodies = text_posts(door)
                self.assertEqual([body["method"] for body in bodies],
                                 ["pdf_text", "pdf_text", "structured_extraction"])
                self.assertEqual(bodies[2]["readings"], [])
                self.assertEqual(bodies[2]["sha256"], sha256(files["lease-b.pdf"]).hexdigest())

    def test_a_complete_generic_pdf_posts_structured_extraction(self):
        allowed = {"existing": False, "structured_allowed": True, "extraction_id": SOURCE}
        pages = ["Closing summary", "Commencement Date: January 1, 2027"]
        data = pdf(*pages)
        door = door_for(data, lambda body: Reply(201, allowed if body["method"] == "pdf_text" else {}))
        reply = SimpleNamespace(stdout=json.dumps({"structured_output": {"readings": [READING]}}))
        config = SimpleNamespace(**(vars(CONFIG) | {"claude": "/fixture/claude"}))
        with patch("subprocess.run", return_value=reply) as model:
            self.assertTrue(capture(config, {}, lambda: None, door, filed_mail(data, "closing-summary.pdf"), NOW,
                                    lambda _: data))
        model.assert_called_once()
        self.assertEqual(json.loads(model.call_args.kwargs["input"]), {"pages": pages})
        text, structured = text_posts(door)
        self.assertEqual((text["method"], text["coverage"]), ("pdf_text", "complete"))
        self.assertEqual(structured["method"], "structured_extraction")
        self.assertEqual(structured["source_id"], SOURCE)
        self.assertEqual(structured["sha256"], sha256(data).hexdigest())
        self.assertEqual(structured["readings"], [READING])

    def test_incomplete_pdfs_post_coverage_without_invoking_the_model(self):
        refused = {"existing": False, "structured_allowed": False, "extraction_id": SOURCE}
        reply = SimpleNamespace(stdout=json.dumps({"structured_output": {"readings": []}}))
        config = SimpleNamespace(**(vars(CONFIG) | {"claude": "/fixture/claude"}))
        cases = [
            ("partial", pdf("LEASE AGREEMENT", "")),
            ("no_text", pdf("", "")),
            ("unavailable", b"%PDF-1.7\nnot a document\n%%EOF"),
        ]
        for coverage, data in cases:
            with self.subTest(coverage=coverage):
                door = door_for(data, refused)
                with patch("subprocess.run", return_value=reply) as model:
                    self.assertTrue(capture(config, {}, lambda: None, door, filed_mail(data, "lease.pdf"), NOW,
                                            lambda _: data))
                model.assert_not_called()
                [text] = text_posts(door)
                self.assertEqual((text["method"], text["coverage"]), ("pdf_text", coverage))
