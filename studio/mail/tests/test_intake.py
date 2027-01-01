from collections import Counter
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Barrier, Lock, get_ident
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from studio.mail import intake
from studio.mail.engine import JobError, Reply, decode
from studio.mail.intake import Intake, LEAD_LABELS, capture
from studio.mail.state import key, read, save

from test_lease_text import SOURCE, pdf
from test_runtime import ACCOUNT, CONFIG, DEAL, DRAFT, Engine, NOW, SENDER


def message(mid, **fields):
    return {"id": mid, "message_id": f"{mid}@example.test", "sent_unix": NOW.timestamp(),
            "subject": "Re: Sample deal", "sender": SENDER, "body_kind": "full", "body": "Sample email",
            **fields}


def snapshot(*messages, attachments=()):
    return SimpleNamespace(messages=messages, sent=[], events=[], meta={}, attachments=attachments)


def refusal(row):
    return {name: row[name] for name in ("outcome", "refusal_status", "refusal_error", "refused_at",
                                         "refusal_attempts", "next_retry_at") if name in row}


class PaymentReceiptParsingTests(unittest.TestCase):
    def test_reads_flattened_receipt_with_net_amount_and_split_type(self):
        body = ("Partner, A payment was received for: Client: Example Clinic - East Location "
                "Net Amount: $7,790.70 Total Amount Paid: $43,281.65 "
                "Split Type: Agent Commission Split Paid Status: Paid")
        self.assertEqual(intake.parse_payment_receipt_email("Payment confirmation", body),
                         {"deal_or_client_name": "Example Clinic - East Location", "amount": "43281.65"})
        self.assertEqual(intake.parse_payment_receipt_email("Payment confirmation", body.replace("Net Amount:", "Gross Amount:")),
                         {"deal_or_client_name": "Example Clinic - East Location", "amount": "43281.65"})

    def test_reads_multiline_and_flattened_outlook_receipts(self):
        examples = [
            ("Client: Example Clinic LLC\r\nTotal Amount Paid: $12,150.00\r\nPaid Status: pAiD",
             "Example Clinic LLC", "12150.00"),
            ("Payment confirmation Client: Example Dental - Main St Total Amount Paid: $12,150.00 "
             "Paid Status: Paid Reference: 12345", "Example Dental - Main St", "12150.00"),
            ("Deal: Example Plaza Invoice Number: 201 Amount Paid: 50 Paid Status: Paid",
             "Example Plaza", "50"),
            ("Client:    Deal: Example Plaza Check: 101 Amount Paid: $0.01 Paid Status: Paid",
             "Example Plaza", "0.01"),
        ]
        for body, name, amount in examples:
            with self.subTest(body=body):
                self.assertEqual(intake.parse_payment_receipt_email("Payment confirmation", body),
                                 {"deal_or_client_name": name, "amount": amount})

    def test_requires_paid_status_name_and_positive_decimal(self):
        for body in (
            "Client: Example Clinic Amount Paid: 50 Paid Status: Pending",
            "Client: Example Clinic Amount Paid: 50 Paid Status: Unpaid",
            "Client: Example Clinic Amount Paid: 50",
            "Amount Paid: 50 Paid Status: Paid",
            "Client: Example\0 Clinic Amount Paid: 50 Paid Status: Paid",
            "Client: Example Clinic Paid Status: Paid",
            *(f"Client: Example Clinic Amount Paid: {amount} Paid Status: Paid"
              for amount in ("$0.00", "-1.00", "+1", "1e2", "1.001", "1,00", "1000000000000", "٥")),
        ):
            with self.subTest(body=body):
                self.assertIsNone(intake.parse_payment_receipt_email("Payment confirmation", body))


class MailBatchTests(unittest.TestCase):
    def setUp(self):
        self.path = Path(self.enterContext(TemporaryDirectory())) / "state.json"
        self.flushes = 0
        self.thread = get_ident()

    def intake(self, state, door, config=CONFIG, at=None):
        def flush():
            self.assertEqual(get_ident(), self.thread)
            save(self.path, state)
            self.flushes += 1

        return Intake(config, state, flush, door, NOW if at is None else datetime.fromtimestamp(at, timezone.utc))

    def test_self_note_waits_for_full_copy_and_keeps_its_split_and_sent_observation(self):
        full = {**message("self"), "id": "inbox", "sender": ACCOUNT.upper(),
                "recipients": ACCOUNT, "body": "Visit the site.\nEarlier text",
                "authored": "Visit the site.", "history": "Earlier text"}
        sent = {**full, "id": "sent", "sent_item_id": "outlook-sent",
                "body_kind": "preview", "body": "Visit"}
        for mails in ((full, sent), (sent, full)):
            worker = self.intake({}, self.fail)
            worker.stage(SimpleNamespace(messages=mails, sent=[sent]), {}, Counter())
            email = worker.emails[full["message_id"]]["request"]["email"]
            self.assertEqual((email["body"], email["authored"], email["history"]),
                             (full["body"], full["authored"], full["history"]))
            self.assertEqual(email["sent_capture"]["sent_item_id"], "outlook-sent")
        worker = self.intake({}, self.fail)
        worker.stage(SimpleNamespace(messages=[sent], sent=[sent]), {}, Counter())
        later = Intake(CONFIG, worker.state, self.fail, self.fail, NOW + timedelta(hours=3))
        later.stage(SimpleNamespace(messages=[sent], sent=[sent]), {}, Counter())
        self.assertNotIn("request", later.emails[full["message_id"]])

    def test_waking_after_five_days_asleep_catches_up_every_missed_email(self):
        day = 24 * 3600
        state = {"high_water": int(NOW.timestamp()) - 5 * day}
        missed = [message(mid, sent_unix=NOW.timestamp() - age)
                  for mid, age in (("four-days", 4 * day), ("two-days", 2 * day), ("ten-minutes", 600))]
        settled = message("before-sleep", sent_unix=NOW.timestamp() - 6 * day)
        worker = self.intake(state, self.fail)
        worker.stage(snapshot(settled, *missed), {}, Counter())
        self.assertEqual(sorted(worker.emails), sorted(mail["message_id"] for mail in missed))
        self.assertTrue(all("request" in worker.emails[mail["message_id"]] for mail in missed))

    def test_self_only_sent_does_not_hide_an_outside_participant_on_a_visible_copy(self):
        sent = {**message("self"), "sender": ACCOUNT, "recipients": ACCOUNT,
                "sent_item_id": "outlook-sent"}
        inbox = {**sent, "id": "inbox", "cc": SENDER}
        for mails in ((inbox, sent), (sent, inbox)):
            worker = self.intake({}, self.fail)
            worker.stage(SimpleNamespace(messages=mails, sent=[sent]), {}, Counter())
            email = worker.emails[sent["message_id"]]["request"]["email"]
            self.assertIn({"address": SENDER, "kind": "cc"}, email["recipients"])
            self.assertEqual(email["sent_capture"]["sent_item_id"], "outlook-sent")

    def test_attachment_display_names_keep_source_names_and_keys(self):
        examples = [
            ("Example__Lease_Draft.pdf", "Example Lease Draft.pdf"),
            (" Example _-_ Lease_-_Draft  -  v2.docx ", "Example - Lease - Draft - v2.docx"),
            ("Example Lease (Draft) - v2.pdf", "Example Lease (Draft) - v2.pdf"),
            ("Example...Lease__12-10-26_07.23.26.PDF", "Example.Lease 12-10-26 07.23.26.PDF"),
            (" ___.pdf ", "___.pdf"),
        ]
        data = pdf("EXAMPLE LEASE")
        digest = sha256(data).hexdigest()
        mail = message("sample-attachments")
        attachments = [
            {"id": ident, "message_id": mail["id"], "name": original, "size": len(data),
             "name_verified": True, "path": f"attachment-{ident}"}
            for ident, (original, _) in enumerate(examples, 1)
        ]
        door = Engine(**{f"/jobs/files/{digest}": {},
                         "/jobs/attachments": lambda _: Reply(202, {"status": "waiting_for_link"})})
        worker = self.intake({}, door)
        worker.attachments(snapshot(mail, attachments=attachments), lambda _: data)

        requests = [request for _, path, request in door.calls if path == "/jobs/attachments"]
        self.assertEqual([request["name"] for request in requests], [display for _, display in examples])
        self.assertEqual([request["attachment_key"] for request in requests], ["1", "2", "3", "4", "5"])
        self.assertEqual([request["idempotency_key"] for request in requests], [
            key("engine", CONFIG.owner, CONFIG.account, "attachment", mail["message_id"], str(ident), digest)
            for ident in range(1, 6)
        ])
        self.assertEqual([attachment["name"] for attachment in attachments], [original for original, _ in examples])
        self.assertFalse(worker.failed)
        self.assertTrue(all("outcome" not in row for row in worker.files.values()))

    def test_pdf_kinds_follow_the_filename_then_the_subject(self):
        data = pdf("Example")
        mail = message("classified", subject="Signed representation agreement")
        names = ["Lease_Amendment.pdf", "Signed-LOI.pdf", "Lease.pdf", "Representation Agreement Draft.pdf",
                 "Signed Representation Agreement.pdf", "Scan.pdf", "Floor_plan.pdf", "PSA.pdf", "Proposal.pdf"]
        attachments = [{"id": n, "message_id": mail["id"], "name": name, "size": len(data),
                        "name_verified": True, "path": name} for n, name in enumerate(names)]
        door = Engine(**{f"/jobs/files/{sha256(data).hexdigest()}": {}})
        worker = self.intake({}, door)
        worker.upload_attachments(snapshot(mail, attachments=attachments), lambda _: data)
        self.assertEqual([row["request"]["kind"] for row in worker.files.values()],
                         ["amendment", "loi", "lease", "representation_agreement", "signed_representation_agreement",
                          "signed_representation_agreement", "floor_plan", "purchase_agreement", "proposal"])

    def test_bulk_headers_reach_capture_without_forwarding_unrelated_headers(self):
        mail = message("bulk", headers={"List-Unsubscribe": "<mailto:off@example.test>", "X-Other": "ignored"})
        worker = self.intake({}, self.fail)
        worker.stage(snapshot(mail), {}, Counter())
        self.assertEqual(worker.emails[mail["message_id"]]["request"]["email"]["headers"],
                         {"list-unsubscribe": "<mailto:off@example.test>"})

    def test_snapshot_can_supply_raw_bulk_headers(self):
        mail = message("raw", headers="Subject: Example\r\nPrecedence: bulk\r\n")
        worker = self.intake({}, self.fail)
        worker.stage(snapshot(mail), {}, Counter())
        self.assertEqual(worker.emails[mail["message_id"]]["request"]["email"]["headers"], {"precedence": "bulk"})

    def test_incomplete_attachment_receipt_keeps_request_and_files_sibling(self):
        data = pdf("LEASE AGREEMENT")
        mail = message("attachments")
        copied = snapshot(mail, attachments=[
            {"id": n, "message_id": mail["id"], "name": f"lease-{n}.pdf", "size": len(data),
             "name_verified": True, "path": f"attachment-{n}"} for n in (1, 2)
        ])
        filed = {"status": "filed", "deal_id": DEAL, "document_id": DRAFT, "existing": False}
        extraction = f"/jobs/deals/{DEAL}/documents/{DRAFT}/extractions"
        for receipt in (
            Reply(202, {}), Reply(201, decode(b"[]")), Reply(201, {"status": "unknown"}),
            Reply(201, {"status": "filed", "deal_id": DEAL}),
            Reply(201, {"status": "filed", "document_id": DRAFT}),
            Reply(201, dict(filed, deal_id=" ")), Reply(201, dict(filed, document_id="")),
            Reply(201, dict(filed, document_id=[])), Reply(201, dict(filed, deal_id="invalid")),
            Reply(200, filed),
            Reply(201, {"status": "waiting_for_link"}), Reply(202, {"error": "file_not_uploaded"}),
        ):
            with self.subTest(receipt=receipt):
                replies = iter([receipt, Reply(201, filed), Reply(201, dict(filed, existing=True))])
                door = Engine(**{f"/jobs/files/{sha256(data).hexdigest()}": {}, extraction: {},
                                 "/jobs/attachments": lambda _: next(replies)})
                worker = self.intake({}, door)
                worker.attachments(copied, lambda _: data)
                saved = read(self.path)
                files = saved["engine_mail"]["files"]
                pending = files["attachments@example.test/1"]
                self.assertNotIn("outcome", pending)
                self.assertNotIn("filed", pending)
                self.assertTrue(worker.failed)
                self.assertEqual(files["attachments@example.test/2"]["outcome"], "filed")
                self.assertEqual([path for method, path, _ in door.calls if method == "POST"],
                                 ["/jobs/attachments", "/jobs/attachments", extraction])

                retry = self.intake(saved, door)
                retry.attachments(snapshot(), self.fail)
                self.assertFalse(retry.failed)
                requests = [body for _, path, body in door.calls if path == "/jobs/attachments"]
                self.assertEqual([body["attachment_key"] for body in requests], ["1", "2", "1"])
                self.assertEqual(requests[0], requests[2])
                self.assertEqual(pending["outcome"], "filed")

    def test_internal_floor_plan_preserves_empty_envelope_and_authored_split_after_wait(self):
        door = Engine(**{"/jobs/activities": {"activity_id": DRAFT}})
        worker = self.intake({}, door)
        mail = message("floor", sender=f"team@{CONFIG.internal_domain}", subject="Floor plan",
                       body="742 North Fable Rd", authored="742 North Fable Rd", history="")
        worker.stage(snapshot(mail), {}, Counter())
        worker.at += 7200
        worker.stage(snapshot(mail), {}, Counter())
        worker.send_mail({})
        [(method, path, payload)] = door.calls
        self.assertEqual((method, path), ("POST", "/jobs/activities"))
        self.assertEqual(payload["email"]["recipients"], [])
        self.assertEqual(payload["email"]["authored"], mail["body"])
        self.assertEqual(worker.emails[mail["message_id"]]["outcome"], "stored")

    def test_twenty_emails_overlap_and_flush_once(self):
        joined = Barrier(4, timeout=3)
        threads = set()
        lock = Lock()

        def submit(request):
            with lock:
                threads.add(get_ident())
            joined.wait()
            return Reply(201, {"activity_id": request["email"]["message_id"]})

        door = Engine(**{"/jobs/activities": submit})
        worker = self.intake({}, door)
        messages = [message(f"mail-{i}") for i in range(20)]
        worker.stage(snapshot(*messages), {}, Counter())
        worker.send_mail({})

        self.assertEqual(len(threads), 4)
        self.assertEqual(self.flushes, 1)
        self.assertFalse(worker.failed)
        self.assertCountEqual([request["idempotency_key"] for _, _, request in door.calls],
                              [key("engine", CONFIG.owner, CONFIG.account, mail["message_id"], "activity")
                               for mail in messages])
        stored = read(self.path)["engine_mail"]["emails"]
        self.assertEqual({mid: (row["outcome"], row["activity_id"]) for mid, row in stored.items()},
                         {mail["message_id"]: ("stored", mail["message_id"]) for mail in messages})

    def test_next_batch_starts_after_the_previous_receipts_are_durable(self):
        def submit(request):
            if request["email"]["message_id"] == "mail-20@example.test":
                saved = read(self.path)["engine_mail"]["emails"]
                self.assertEqual(sum(row.get("outcome") == "stored" for row in saved.values()), 20)
            return Reply(201)

        worker = self.intake({}, Engine(**{"/jobs/activities": submit}))
        worker.stage(snapshot(*(message(f"mail-{i}") for i in range(21))), {}, Counter())
        worker.send_mail({})
        self.assertEqual(self.flushes, 2)

    def test_partial_batch_keeps_acknowledged_emails_and_replays_pending_keys(self):
        for problem, expected_failed, retried in [(Reply(503), True, True),
                (Reply(409, {"error": "email_not_stored"}), True, True),
                (Reply(422), True, False), (JobError("lost reply"), False, True)]:
            with self.subTest(problem=problem):
                blocked = "blocked@example.test"

                def submit(request):
                    if request["email"]["message_id"] != blocked:
                        return Reply(201, {"status": "stored", "activity_id": DRAFT})
                    if isinstance(problem, JobError):
                        raise problem
                    return problem

                door = Engine(**{"/jobs/activities": submit})
                worker = self.intake({}, door)
                worker.stage(snapshot(message("blocked"), message("acknowledged")), {}, Counter())
                worker.save()
                if isinstance(problem, JobError):
                    with self.assertRaisesRegex(JobError, "lost reply"):
                        worker.send_mail({})
                else:
                    worker.send_mail({})
                self.assertEqual(worker.failed, expected_failed)
                saved = read(self.path)
                emails = saved["engine_mail"]["emails"]
                ack = emails["acknowledged@example.test"]
                self.assertEqual((ack["outcome"], ack["activity_id"]), ("stored", DRAFT))
                self.assertNotIn("outcome", emails[blocked])
                original = next(request for _, _, request in door.calls if request["email"]["message_id"] == blocked)

                retry = Engine(**{"/jobs/activities": {"status": "stored"}})
                self.intake(saved, retry).send_mail({})
                self.assertEqual(retry.calls, [("POST", "/jobs/activities", original)] if retried else [])

    def test_lead_fallback_is_durable_before_post_and_after_reply(self):
        for split in (True, False):
            with self.subTest(split=split):
                config = SimpleNamespace(**(vars(CONFIG) | {"owner": "dell", "account": "dell@example.test"}))
                body = "Name: Example Prospect\nEmail: prospect@example.test\nRequest: Find a suite"
                mail = message("lead", body=body, authored=body, history="Earlier email")
                mid = mail["message_id"]
                sources = {SENDER: LEAD_LABELS}

                def fallback(request):
                    row = read(self.path)["engine_mail"]["emails"][mid]
                    self.assertEqual(row["request"], request)
                    self.assertNotIn("outcome", row)
                    return Reply(201, {"activity_id": DRAFT})

                door = Engine(**{"/jobs/leads/email-intake": lambda _: Reply(422),
                                 "/jobs/activities": fallback})
                worker = self.intake({}, door, config)
                worker.stage(snapshot(mail), sources, Counter())
                if not split:
                    worker.emails[mid].pop("send_lead_split")
                staged = worker.emails[mid]["request"]
                worker.send_mail(sources)
                lead = {**staged, "idempotency_key": key("engine", "dell", config.account, mid, "lead-intake")}
                if not split:
                    lead["email"] = {k: v for k, v in lead["email"].items() if k not in {"authored", "history"}}
                activity = {"kind": "email", "idempotency_key": key("engine", "dell", config.account, mid, "activity"),
                            "email": staged["email"], "happened_at": NOW.isoformat()}
                self.assertEqual(door.calls, [("POST", "/jobs/leads/email-intake", lead),
                                             ("POST", "/jobs/activities", activity)])
                row = read(self.path)["engine_mail"]["emails"][mid]
                self.assertEqual((row["request"], row["outcome"], row["activity_id"]), (activity, "stored", DRAFT))
                self.assertEqual(row.get("send_lead_split"), True if split else None)

    def test_report_without_a_contact_channel_reaches_intake(self):
        body = "Example Lead Report EXAMPLE CLINIC LLC Dental · EXAMPLE CITY, FL Contact: AVERY SAMPLE · —"
        worker = self.intake({}, self.fail)
        worker.stage(snapshot(message("report", body=body), message("ordinary", body="Contact: AVERY SAMPLE · —")),
                     {SENDER: {"name": "Contact"}}, Counter())
        request = worker.emails["report@example.test"]["request"]
        self.assertEqual(request["kind"], "lead_source")
        self.assertEqual(request["prospect"], {"kind": "person", "name": "AVERY SAMPLE"})
        self.assertEqual(worker.emails["ordinary@example.test"]["request"]["kind"], "email")

    def test_lead_key_reuse_records_refusal_without_fallback(self):
        door = Engine(**{"/jobs/leads/email-intake": lambda _: Reply(409, {"error": "key_reuse"})})
        worker = self.intake({}, door)
        sources = {SENDER: LEAD_LABELS}
        worker.stage(snapshot(message("lead", body="Name: Example Prospect\nEmail: prospect@example.test\nRequest: Space")),
                     sources, Counter())
        worker.send_mail(sources)
        row = read(self.path)["engine_mail"]["emails"]["lead@example.test"]
        at = int(NOW.timestamp())
        self.assertEqual(refusal(row), {"refusal_status": 409, "refusal_error": "key_reuse", "refused_at": at,
                                        "refusal_attempts": 1, "next_retry_at": at + 600})
        self.assertEqual(row["request"]["kind"], "lead_source")
        self.assertEqual([path for _, path, _ in door.calls], ["/jobs/leads/email-intake"])

    def test_refused_email_backs_off_then_settles_with_its_reason(self):
        mid = "refused@example.test"
        door = Engine(**{"/jobs/activities": lambda _: Reply(422, {"error": "invalid_field_value"})})
        state = {}
        self.intake(state, door).stage(snapshot(message("refused")), {}, Counter())
        at = int(NOW.timestamp())
        for attempt, delay in enumerate((600, 3600, 21600, 86400, None), 1):
            worker = self.intake(state, door, at=at)
            worker.send_mail({})
            self.assertEqual(len(door.calls), attempt)
            state = read(self.path)
            reason = {"refusal_status": 422, "refusal_error": "invalid_field_value", "refused_at": at,
                      "refusal_attempts": attempt}
            if delay is None:
                self.assertEqual(refusal(state["engine_mail"]["emails"][mid]), {**reason, "outcome": "refused"})
                self.assertFalse(worker.failed)
                break
            self.assertEqual(refusal(state["engine_mail"]["emails"][mid]), {**reason, "next_retry_at": at + delay})
            self.assertTrue(worker.failed)
            early = self.intake(state, door, at=at + delay - 1)
            early.send_mail({})
            self.assertFalse(early.failed)
            self.assertEqual(len(door.calls), attempt)
            at += delay
        self.intake(state, door, at=at + 86400).send_mail({})
        self.assertEqual(len(door.calls), 5)
        self.assertEqual(len({request["idempotency_key"] for _, _, request in door.calls}), 1)

    def test_refused_email_that_stores_on_retry_clears_its_refusal(self):
        replies = iter([Reply(400, {"error": "invalid_field_value"}), Reply(201, {"activity_id": DRAFT})])
        door = Engine(**{"/jobs/activities": lambda _: next(replies)})
        worker = self.intake({}, door)
        worker.stage(snapshot(message("retried")), {}, Counter())
        worker.send_mail({})
        later = self.intake(read(self.path), door, at=int(NOW.timestamp()) + 600)
        later.send_mail({})
        row = read(self.path)["engine_mail"]["emails"]["retried@example.test"]
        self.assertEqual((refusal(row), row["activity_id"]), ({"outcome": "stored"}, DRAFT))
        self.assertFalse(later.failed)

    def test_about_nothing_settles_at_once_without_a_refusal(self):
        door = Engine(**{"/jobs/activities": lambda _: Reply(422, {"error": "about_nothing"})})
        worker = self.intake({}, door)
        worker.stage(snapshot(message("nothing")), {}, Counter())
        worker.send_mail({})
        self.assertEqual(refusal(worker.emails["nothing@example.test"]), {"outcome": "about_nothing"})
        self.assertFalse(worker.failed)

    def test_refused_link_note_waits_for_its_retry_time(self):
        filed = [{"activity_id": DRAFT, "deal_ids": [DEAL], "happened_at": NOW.isoformat(),
                  "body": "See https://loopnet.com/example"}]
        replies = iter([Reply(422, {"error": "invalid_field_value"}), Reply(201)])
        door = Engine(**{"/jobs/filed-emails?limit=200": {"emails": filed, "next_cursor": "next"},
                         "/jobs/activities": lambda _: next(replies)})
        at = int(NOW.timestamp())
        worker = self.intake({}, door)
        worker.links()
        self.assertTrue(worker.failed)
        self.assertEqual([refusal(row)["next_retry_at"] for row in worker.notes.values()], [at + 600])
        self.intake(read(self.path), door, at=at + 599).links()
        self.assertEqual(sum(path == "/jobs/activities" for _, path, _ in door.calls), 1)
        state = read(self.path)
        retried = self.intake(state, door, at=at + 600)
        retried.links()
        self.assertEqual([refusal(row) for row in retried.notes.values()], [{"outcome": "stored"}])
        self.assertEqual(state["engine_links_cursor"], "next")

    def test_refused_attachment_waits_for_its_retry_time(self):
        data = pdf("EXAMPLE LEASE")
        mail = message("attachment-refused")
        copied = snapshot(mail, attachments=[{"id": 1, "message_id": mail["id"], "name": "lease.pdf", "size": len(data),
                                              "name_verified": True, "path": "lease.pdf"}])
        door = Engine(**{f"/jobs/files/{sha256(data).hexdigest()}": {},
                         "/jobs/attachments": lambda _: Reply(422, {"error": "invalid_field_value"})})
        at = int(NOW.timestamp())
        worker = self.intake({}, door)
        worker.attachments(copied, lambda _: data)
        self.assertTrue(worker.failed)
        self.assertEqual(refusal(worker.files["attachment-refused@example.test/1"])["next_retry_at"], at + 600)
        self.intake(read(self.path), door, at=at + 599).attachments(snapshot(), self.fail)
        self.assertEqual(sum(path == "/jobs/attachments" for _, path, _ in door.calls), 1)
        self.intake(read(self.path), door, at=at + 600).attachments(snapshot(), self.fail)
        self.assertEqual(sum(path == "/jobs/attachments" for _, path, _ in door.calls), 2)

    def test_capture_finishes_email_batch_before_invoice_attachment_and_pdf(self):
        data = pdf("LEASE AGREEMENT")
        digest = sha256(data).hexdigest()
        lease = message("lease")
        attach = {"id": 1, "message_id": lease["id"], "name": "example.pdf", "size": len(data),
                  "name_verified": True, "path": "example.pdf"}
        copied = snapshot(lease, message("other", sender="other@example.net"), attachments=[attach])
        links_path = "/jobs/filed-emails?limit=200"
        file_path = f"/jobs/files/{digest}"
        extraction_path = f"/jobs/deals/{DEAL}/documents/{DRAFT}/extractions"

        def invoice_senders(_):
            emails = read(self.path)["engine_mail"]["emails"]
            self.assertEqual({mid: row["outcome"] for mid, row in emails.items()},
                             {"lease@example.test": "stored", "other@example.test": "stored"})
            return Reply(200, {"senders": [SENDER]})

        door = Engine(**{
            "/jobs/leads/sources": {"senders": []}, "/jobs/activities": {"status": "stored"},
            "/jobs/invoice-emails/senders": invoice_senders, "/jobs/invoice-emails": {},
            file_path: {}, "/jobs/attachments": lambda _: Reply(201, {
                "status": "filed", "deal_id": DEAL, "document_id": DRAFT, "existing": False}),
            extraction_path: {}, links_path: {"emails": [{"activity_id": DRAFT, "deal_ids": [DEAL],
                "happened_at": NOW.isoformat(), "body": "See https://loopnet.com/example"}], "next_cursor": "next"},
            "/jobs/calendar/agenda": {},
        })
        state = {}
        self.assertTrue(capture(CONFIG, state, lambda: save(self.path, state), door, copied, NOW, lambda _: data))
        self.assertEqual([path for _, path, _ in door.calls],
                         ["/jobs/leads/sources", "/jobs/activities", "/jobs/activities", "/jobs/invoice-emails/senders",
                          "/jobs/invoice-emails", file_path, "/jobs/attachments", extraction_path,
                          "/jobs/document-extractions/pending", links_path, "/jobs/activities", "/jobs/calendar/agenda"])
        saved = read(self.path)
        self.assertEqual(saved["engine_mail"]["emails"][lease["message_id"]]["invoice"], "stored")
        self.assertEqual(saved["engine_links_cursor"], "next")
        note = saved["engine_mail"]["notes"][f"{DRAFT}|{DEAL}"]
        self.assertEqual(note["outcome"], "stored")
        self.assertEqual(note["request"]["idempotency_key"], key("engine", CONFIG.owner, CONFIG.account, "links", DRAFT, DEAL))

    def test_capture_extracts_an_uploaded_pdf_once_and_continues_after_a_bad_download(self):
        data = pdf("LEASE AGREEMENT")
        digest = sha256(data).hexdigest()
        upload = {"deal_id": DEAL, "document_id": DRAFT, "sha256": digest}
        path = f"/jobs/deals/{DEAL}/documents/{DRAFT}/extractions"
        config = SimpleNamespace(**{**vars(CONFIG), "claude": "example"})
        structured = {"method": "structured_extraction", "model": config.model, "extractor_version": "v1",
                      "text_format_version": "pypdf-pages-v1", "readings": []}
        for failure in (Reply(503), Reply(200, data=b"wrong bytes"), OSError()):
            with self.subTest(failure=failure):
                def download(_):
                    if isinstance(failure, OSError):
                        raise failure
                    return failure

                door = Engine(**{
                    "/jobs/leads/sources": {"senders": []}, "/jobs/invoice-emails/senders": {"senders": []},
                    "/jobs/document-extractions/pending": {"documents": [
                        None, dict(upload, deal_id="invalid"), dict(upload, document_id=SOURCE), upload, upload,
                    ]},
                    f"/jobs/documents/{SOURCE}": download,
                    f"/jobs/documents/{DRAFT}": lambda _: Reply(200, data=data),
                    path: lambda _: Reply(201, {"extraction_id": SOURCE, "existing": False, "structured_allowed": True}),
                    "/jobs/filed-emails?limit=200": {"emails": [], "next_cursor": "next"}, "/jobs/calendar/agenda": {},
                })
                state = {}
                with patch.object(intake, "structured_text", return_value=structured) as model:
                    ok = capture(config, state, lambda: save(self.path, state), door, snapshot(), NOW, self.fail)
                self.assertEqual(ok, isinstance(failure, Reply) and failure.ok)
                self.assertIn(("GET", "/jobs/document-extractions/pending", None), door.calls)
                self.assertEqual(door.calls.count(("GET", f"/jobs/documents/{DRAFT}", None)), 1)
                text, terms = [body for method, route, body in door.calls if method == "POST" and route == path]
                self.assertEqual((text["method"], text["pages"], text["sha256"]), ("pdf_text", ["LEASE AGREEMENT"], digest))
                model.assert_called_once_with(config.claude, config.model, text["pages"])
                self.assertEqual((terms["method"], terms["source_id"], terms["sha256"]),
                                 ("structured_extraction", SOURCE, digest))
                self.assertEqual(read(self.path)["engine_mail"]["extractions"], {DRAFT: int(NOW.timestamp())})
                self.assertEqual(state["engine_links_cursor"], "next")
                self.assertEqual(door.calls[-1][:2], ("PUT", "/jobs/calendar/agenda"))

    def test_invoice_capture_after_activity_about_nothing(self):
        mail = message("invoice", subject="Invoice 201 - Sample Plaza (Example Tenant)")
        door = Engine(**{"/jobs/activities": lambda _: Reply(422, {"error": "about_nothing"}),
                         "/jobs/invoice-emails/senders": {"senders": [SENDER]},
                         "/jobs/invoice-emails": {}})
        worker = self.intake({}, door)
        worker.stage(snapshot(mail), {}, Counter())
        worker.send_mail({})
        worker.invoices()
        row = worker.emails[mail["message_id"]]
        self.assertEqual(row["outcome"], "about_nothing")
        self.assertEqual(row["invoice"], "stored")
        posts = [request for method, path, request in door.calls
                 if method == "POST" and path == "/jobs/invoice-emails"]
        self.assertEqual(len(posts), 1)
        self.assertEqual((posts[0]["deal_name"], posts[0]["client_name"]),
                         ("Sample Plaza", "Example Tenant"))
        worker.send_mail({})
        self.assertEqual(sum(path == "/jobs/activities" for _, path, _ in door.calls), 1)

    def test_invoice_capture_skips_activity_refusal(self):
        mail = message("invoice", subject="Invoice 201 - Sample Plaza (Example Tenant)")
        door = Engine(**{"/jobs/activities": lambda _: Reply(400, {"error": "invalid_field_value"}),
                         "/jobs/invoice-emails/senders": {"senders": [SENDER]},
                         "/jobs/invoice-emails": {}})
        worker = self.intake({}, door)
        worker.stage(snapshot(mail), {}, Counter())
        worker.send_mail({})
        worker.invoices()
        self.assertNotIn("outcome", worker.emails[mail["message_id"]])
        self.assertFalse(any(path == "/jobs/invoice-emails" for _, path, _ in door.calls))

    def test_invoice_capture_posts_parsed_deal_evidence(self):
        examples = [
            ("Invoice 101 - Sample Plaza (Example Tenant)",
             "Invoice for the lease of 100  Fictional\t Way,.; for the agreed term for this tenant.",
             {"deal_name": "Sample Plaza", "client_name": "Example Tenant",
              "property_address": "100 Fictional Way"}),
            ("  Re: Fwd: aw: FW: iNvOiCe 102 – Sample Center ( Example Buyer )  ",
             "Invoice FOR THE PURCHASE OF 200 Fictional Way for the agreed amount.",
             {"deal_name": "Sample Center", "client_name": "Example Buyer",
              "property_address": "200 Fictional Way"}),
            ("Invoice 103 — Sample Annex", "Invoice details attached.", {"deal_name": "Sample Annex"}),
            ("Invoice 104 - Sample Warehouse ( )", "Invoice for the sale of ,.; for the agreed amount.",
             {"deal_name": "Sample Warehouse"}),
            ("Invoice 105 - (Example Tenant)", "Invoice details attached.", {"deal_name": "(Example Tenant)"}),
            ("Invoice 106 - Sample Campus (Example Tenant (West))",
             "Invoice for the lease of 300 Fictional Way\nSuite 2 for the agreed term.",
             {"deal_name": "Sample Campus (Example Tenant (West))"}),
            ("Final Deal Split Reviewer", "Invoice details attached.", {"deal_name": "Final Deal Split Reviewer"}),
        ]
        for subject, body, fields in examples:
            with self.subTest(subject=subject):
                mail = message("invoice", subject=subject, body=body)
                door = Engine(**{"/jobs/activities": {"status": "stored"},
                                 "/jobs/invoice-emails/senders": {"senders": [SENDER]},
                                 "/jobs/invoice-emails": {}})
                worker = self.intake({}, door)
                worker.stage(snapshot(mail), {}, Counter())
                worker.send_mail({})
                worker.invoices()

                ref = "mail:" + sha256(mail["message_id"].encode()).hexdigest()
                self.assertEqual([request for method, path, request in door.calls
                                  if method == "POST" and path == "/jobs/invoice-emails"], [{
                    "idempotency_key": key("invoice-email", ref), "evidence_ref": ref, "sender": SENDER,
                    "occurred_at": NOW.isoformat(), **fields,
                }])

    def test_invoice_capture_persists_skips_and_does_not_revisit_them(self):
        messages = [message(f"skip-{i}", subject=subject) for i, subject in enumerate([
            "Final Deal Split Review: Sample Plaza",
            "Re: final deal split review - Sample Plaza",
            "   ",
            " Fwd: Re: ",
        ])]
        door = Engine(**{"/jobs/activities": {"status": "stored"},
                         "/jobs/invoice-emails/senders": {"senders": [SENDER]}, "/jobs/invoice-emails": {}})
        worker = self.intake({}, door)
        worker.stage(snapshot(*messages), {}, Counter())
        worker.send_mail({})
        worker.invoices()

        self.assertNotIn("/jobs/invoice-emails", [path for _, path, _ in door.calls])
        saved = read(self.path)
        emails = saved["engine_mail"]["emails"]
        self.assertEqual([emails[mail["message_id"]].get("invoice") for mail in messages],
                         ["skipped"] * len(messages))

        door.calls.clear()
        flushes = self.flushes
        self.intake(saved, door).invoices()
        self.assertEqual(door.calls, [("GET", "/jobs/invoice-emails/senders", None)])
        self.assertEqual(self.flushes, flushes)

    def test_capture_posts_trusted_receipt_preview_after_activity_about_nothing(self):
        preview = "Client: Example Clinic Total Amount Paid: $12,150.00 Paid Status: Paid Reference: 12345"
        sender = "accounting@billing.example.test"
        trusted = message("paid", sender=sender, body_kind="preview", body=None, preview=preview)
        untrusted = message("other-paid", sender="unknown@billing.example.test", body=preview)
        senders = "/jobs/payment-receipt-emails/senders"
        route = "/jobs/payment-receipt-emails"
        door = Engine(**{
            "/jobs/leads/sources": {"senders": []},
            "/jobs/activities": lambda _: Reply(422, {"error": "about_nothing"}),
            "/jobs/invoice-emails/senders": {"senders": []},
            senders: {"senders": [sender.upper()]}, route: {},
            "/jobs/filed-emails?limit=200": {"emails": []},
            "/jobs/calendar/agenda": {},
        })
        mid = trusted["message_id"]
        state = {"engine_mail": {"emails": {mid: {
            "seen": NOW.timestamp() - 7200, "sent": NOW.timestamp(),
        }}}}
        copied = snapshot(trusted, untrusted)
        self.assertTrue(capture(CONFIG, state, lambda: save(self.path, state), door,
                                copied, NOW, lambda _: None))

        ref = "mail:" + sha256(mid.encode()).hexdigest()
        emails = read(self.path)["engine_mail"]["emails"]
        self.assertEqual(emails[mid]["outcome"], "about_nothing")
        self.assertEqual(emails[untrusted["message_id"]]["outcome"], "about_nothing")
        self.assertEqual([call for call in door.calls if call[1] in (senders, route)], [
            ("GET", senders, None),
            ("POST", route, {
                "idempotency_key": key("payment-receipt-email", ref), "evidence_ref": ref,
                "sender": sender, "occurred_at": NOW.isoformat(),
                "deal_or_client_name": "Example Clinic", "amount": "12150.00",
            }),
        ])
        self.intake(read(self.path), door).payment_receipts()
        self.assertEqual(sum(path == route for _, path, _ in door.calls), 1)

    def test_payment_receipt_reuses_its_evidence_after_a_temporary_failure(self):
        sender = "accounting@billing.example.test"
        paid = message("payment-retry", sender=sender, body="Client: Example Clinic Amount Paid: 50 Paid Status: Paid")
        route = "/jobs/payment-receipt-emails"
        replies = iter([Reply(503), Reply(200), Reply(200)])
        door = Engine(**{
            "/jobs/activities": {"status": "stored"},
            f"{route}/senders": {"senders": [sender]}, route: lambda _: next(replies),
        })
        worker = self.intake({}, door)
        worker.stage(snapshot(paid), {}, Counter())
        worker.send_mail({})
        worker.payment_receipts()
        self.assertTrue(worker.failed)

        retried = self.intake(read(self.path), door)
        retried.payment_receipts()
        self.assertFalse(retried.failed)
        self.intake(read(self.path), door).payment_receipts()
        posts = [body for method, path, body in door.calls if method == "POST" and path == route]
        self.assertEqual(len(posts), 2)
        self.assertEqual(posts[0], posts[1])

    def test_quoted_replies_repeating_a_listing_link_post_one_link_note(self):
        listing = "https://loopnet.com/example"
        brochure = "https://drive.google.com/file/example"
        filed = [{"activity_id": f"00000000-0000-4000-8000-00000000001{n}", "deal_ids": [DEAL],
                  "happened_at": NOW.isoformat(), "body": body}
                 for n, body in enumerate([f"See {listing}", f"Thanks\n> See {listing}",
                                           f"Thanks\n> See {listing}", f"Brochure {brochure}\n> See {listing}"])]
        door = Engine(**{"/jobs/filed-emails?limit=200": {"emails": filed},
                         "/jobs/activities": {"status": "stored"}})
        self.intake({}, door).links()
        notes = [body["summary"] for _, path, body in door.calls if path == "/jobs/activities"]
        self.assertEqual(notes, [f"Links from matched email\nlisting: {listing}",
                                 f"Links from matched email\ndocument: {brochure}"])
