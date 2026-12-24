import json
import plistlib
import sqlite3
import unittest
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import Mock, patch

from studio.mail import outlook
from studio.mail.agenda import agenda
from studio.mail.engine import Reply
from studio.mail.intake import capture
from studio.mail.live import listen
from studio.mail.outbox import sweep, text_digest
from studio.mail.outlook import ensure_outlook, read_snapshot
from studio.mail.state import key, save


NOW = datetime(2026, 12, 2, 15, tzinfo=timezone.utc)
ACCOUNT = "owner@example.test"
PARTNER = "partner@example.test"
SENDER = "sender@example.net"
DRAFT = "00000000-0000-4000-8000-000000000001"
DEAL = "00000000-0000-4000-8000-000000000002"
CONFIG = SimpleNamespace(owner="joe", account=ACCOUNT, partner_cc=PARTNER, account_id=1,
                         timezone=timezone.utc, internal_domain="example.test", attachment_max_bytes=1024,
                         claude=None, model="haiku")


class Engine:
    def __init__(self, **routes):
        self.routes = {"/jobs/document-extractions/pending": {"documents": []},
                       "/jobs/doc-email-releases": {"releases": [], "next_cursor": None}, **routes}
        self.calls = []

    def __call__(self, method, path, payload=None):
        self.calls.append((method, path, payload))
        answer = self.routes[path]
        return answer(payload) if callable(answer) else Reply(200, answer)


class OutlookStartup(unittest.TestCase):
    def test_automation_preflight_reads_outlook_offline_status_with_a_short_timeout(self):
        run = Mock()
        self.assertTrue(outlook.outlook_automation_ready(run))
        script = 'tell application "Microsoft Outlook" to return working offline'
        run.assert_called_once_with(["/usr/bin/osascript", "-e", script],
                                    check=True, capture_output=True, timeout=10)

    def test_launch_agent_uses_the_outbox_app_identity(self):
        launchd = Path(__file__).parents[1] / "launchd"
        label = "com.doctorcre.outlook-outbox"
        agent = plistlib.loads((launchd / f"{label}.plist").read_bytes())
        info = plistlib.loads((launchd / "Info.plist").read_bytes())
        self.assertEqual(info["CFBundleIdentifier"], label)
        self.assertEqual(info["CFBundleExecutable"], "DoctorCREOutbox")
        self.assertIs(info["LSUIElement"], True)
        self.assertEqual(info["NSAppleEventsUsageDescription"],
                         "DoctorCRE Outbox sends approved emails through Microsoft Outlook.")
        self.assertEqual(agent["AssociatedBundleIdentifiers"], [label])
        self.assertEqual(agent["ProgramArguments"],
                         ["{{OUTBOX_APP}}/Contents/MacOS/DoctorCREOutbox", "{{PYTHON}}", "-B", "-m",
                          "studio.mail", "--config", "{{CONFIG}}", "outbox"])

    def test_intake_launch_agent_catches_up_at_login_and_wake_then_runs_every_ten_minutes(self):
        launchd = Path(__file__).parents[1] / "launchd"
        agent = plistlib.loads((launchd / "com.doctorcre.outlook-intake.plist").read_bytes())
        self.assertEqual(agent["Label"], "com.doctorcre.outlook-intake")
        self.assertIs(agent.get("RunAtLoad"), True)
        # A calendar schedule runs a tick missed in sleep at wake; StartInterval drops it.
        self.assertNotIn("StartInterval", agent)
        self.assertEqual(agent.get("StartCalendarInterval"),
                         [{"Minute": minute} for minute in range(0, 60, 10)])

    def test_already_running(self):
        ensure_outlook(lambda: True, self.fail, self.fail)

    def test_launches_and_waits(self):
        states = iter([False, False, True])
        actions = []
        ensure_outlook(lambda: next(states), lambda: actions.append("launch"), actions.append)
        self.assertEqual(actions, ["launch", 1])

    def test_reports_start_failure(self):
        with self.assertRaises(RuntimeError):
            ensure_outlook(lambda: False, lambda: None, lambda _: None)


class SnapshotTests(unittest.TestCase):
    def test_reads_only_selected_scope_and_proves_sent_item(self):
        with TemporaryDirectory() as work:
            database = Path(work) / "copy.sqlite"
            with sqlite3.connect(database) as connection:
                connection.executescript("""
                    CREATE TABLE messages (id, sender, subject, body, sent_unix, message_id,
                      folder_links_unresolved, sent_item_id, body_kind, recipients, cc);
                    CREATE TABLE folders (id, account_id, name, parent_id);
                    CREATE TABLE message_folders (message_id, folder_id);
                    CREATE TABLE events (id);
                    CREATE TABLE event_attendees (event_id, name, email);
                    CREATE TABLE meta (key, value);
                    INSERT INTO folders VALUES (1,1,'Sent Items',NULL), (2,2,'Sent Items',NULL),
                      (3,1,'Inbox',NULL);
                    INSERT INTO message_folders VALUES (1,1), (2,2), (3,1), (3,2), (4,3);
                """)
                for n in range(1, 6):
                    connection.execute("INSERT INTO messages VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                                       (n, ACCOUNT if n < 4 else SENDER, "Sample", "Body text",
                                        int(NOW.timestamp()), f"<example{n}@example.test>", 0,
                                        f"item-{n}", "full", SENDER, PARTNER))
            original = database.read_bytes()
            snapshot = read_snapshot(database, CONFIG)
            self.assertEqual([mail["id"] for mail in snapshot.messages], [1, 4])
            self.assertEqual([mail["sent_item_id"] for mail in snapshot.sent], ["item-1"])
            self.assertEqual(database.read_bytes(), original)


class IntakeTests(unittest.TestCase):
    def test_pending_pdf_read_failure_still_captures_links_and_agenda(self):
        for status in (503, 404):
            with self.subTest(status=status):
                door = Engine(**{
                    "/jobs/leads/sources": {"senders": []},
                    "/jobs/invoice-emails/senders": {"senders": []},
                    "/jobs/document-extractions/pending": lambda _: Reply(status),
                    "/jobs/filed-emails?limit=200": {"emails": [], "next_cursor": "next"},
                    "/jobs/calendar/agenda": {},
                })
                state = {}
                snapshot = SimpleNamespace(messages=[], sent=[], events=[], attachments=[], meta={})
                self.assertEqual(capture(CONFIG, state, lambda: None, door, snapshot, NOW, self.fail), status == 404)
                self.assertEqual("high_water" in state, status == 404)
                self.assertEqual(state["engine_links_cursor"], "next")
                self.assertEqual(door.calls[-1][:2], ("PUT", "/jobs/calendar/agenda"))

    def test_failed_calendar_decode_keeps_saved_agenda_and_watermark(self):
        previous = {"items": [{"title": "Existing visit"}]}
        saved = [previous]

        def replace_agenda(payload):
            saved.append(payload)
            return Reply(200)

        door = Engine(**{"/jobs/leads/sources": {"senders": []},
                         "/jobs/invoice-emails/senders": {"senders": []},
                         "/jobs/filed-emails?limit=200": {"emails": []},
                         "/jobs/calendar/agenda": replace_agenda})
        prior_high_water = int(NOW.timestamp()) - 60
        state = {"high_water": prior_high_water}
        snapshot = SimpleNamespace(messages=[], sent=[], events=[], attachments=[],
                                   meta={"event_identities": 7, "events_decoded": 0})
        local = []
        self.assertFalse(capture(CONFIG, state, lambda: None, door, snapshot, NOW, self.fail,
                                 save_agenda=local.append))
        self.assertEqual(saved, [previous])
        self.assertEqual(local, [])
        self.assertEqual(state["high_water"], prior_high_water)

        snapshot.meta["event_identities"] = 0
        self.assertTrue(capture(CONFIG, state, lambda: None, door, snapshot, NOW, self.fail,
                                save_agenda=local.append))
        self.assertEqual(saved[-1]["items"], [])
        self.assertEqual(len(local), 1)
        self.assertIs(local[0], saved[-1])
        self.assertEqual(state["high_water"], int(NOW.timestamp()))

    def test_retried_lead_and_note_keep_the_same_request_and_calendar_replaces(self):
        state = {}
        failures = [503, 200]
        engine = Engine(**{
            "/jobs/leads/sources": {"senders": [{"address": SENDER}]},
            "/jobs/invoice-emails/senders": {"senders": []},
            "/jobs/leads/email-intake": lambda _: Reply(failures.pop(0), {"status": "stored"}),
            "/jobs/filed-emails?limit=200": {"emails": [{"activity_id": DRAFT,
                "happened_at": NOW.isoformat(), "deal_ids": [DEAL],
                "body": "Details at https://loopnet.com/example-offer"}]},
            "/jobs/activities": {"status": "stored"},
            "/jobs/calendar/agenda": {},
        })
        mail = {"sender": SENDER, "subject": "Enquiry", "message_id": "<notice@example.net>",
                "sent_unix": NOW.timestamp(), "body_kind": "full",
                "body": "Name: Sample Person\nEmail: person@example.net\nRequest: Find a suite"}
        event = dict(goid="stable-occurrence", start_unix=NOW.timestamp(), end_unix=NOW.timestamp() + 60,
                     subject="First title", organizer_email=ACCOUNT, attendees=[])
        for title in ("First title", "Changed title", "Changed title"):
            snapshot = SimpleNamespace(messages=[mail], events=[dict(event, subject=title)], sent=[],
                                       meta={}, attachments=[])
            capture(CONFIG, state, lambda: None, engine, snapshot, NOW, lambda _: None)
        leads = [request for _, path, request in engine.calls if path.endswith("/email-intake")]
        notes = [request for _, path, request in engine.calls if path == "/jobs/activities"]
        agendas = [request for _, path, request in engine.calls if path.endswith("/agenda")]
        self.assertEqual(len(leads), 2)
        self.assertEqual(leads[0], leads[1])
        self.assertEqual(len(notes), 1)
        self.assertEqual(agendas[0]["items"][0]["key"], agendas[1]["items"][0]["key"])
        self.assertEqual(agendas[1]["items"][0]["title"], "Changed title")

    def test_calendar_rejects_ambiguous_partner_scope_and_hides_cancelled_occurrence(self):
        event = dict(goid="one", start_unix=NOW.timestamp(), end_unix=NOW.timestamp() + 60,
                     subject="Example visit", organizer_email=ACCOUNT, attendees=[])
        self.assertFalse(agenda([event, dict(event, organizer_email=PARTNER)], {}, CONFIG, NOW)["items"])
        self.assertFalse(agenda([event, dict(event, subject="Canceled: Example visit")], {},
                                CONFIG, NOW)["items"])


class LiveTests(unittest.TestCase):
    def test_startup_sweeps_during_upgrade_outage_and_catches_up_on_recovery(self):
        opened, requested = [], []

        @contextmanager
        def connect(after):
            opened.append(after)
            if len(opened) <= 3:
                raise ConnectionError("upgrade unavailable")
            if len(opened) == 4:
                self.assertEqual(requested, [1])
            if len(opened) > 5:
                raise LookupError("fake finished")
            frames = iter(['{"type":"hello","epoch":"a","seq":7}'])

            def receive(timeout):
                frame = next(frames, None)
                if frame is None:
                    raise ConnectionError("peer closed")
                return frame
            yield SimpleNamespace(recv=receive)

        with self.assertRaises(LookupError):
            listen(connect, lambda: requested.append(len(opened)), pause=lambda _: None)
        self.assertEqual(opened, [None, None, None, None, "a:7", "a:7"])
        self.assertEqual(requested, [1, 4])

    def test_startup_replay_reset_and_exact_resume(self):
        opened, requested = [], []
        sets = iter([
            [{"type": "hello", "epoch": "a", "seq": 4},
             {"type": "notice", "topic": "reply_delivery", "seq": 5}],
            [{"type": "notice", "topic": "reply_delivery", "seq": 6},
             {"type": "hello", "epoch": "a", "seq": 7}],
            [{"type": "reset", "epoch": "b", "seq": 1}],
        ])

        @contextmanager
        def connect(after):
            opened.append(after)
            if len(opened) > 3:
                raise StopIteration
            frames = iter(next(sets))
            def receive(timeout):
                frame = next(frames, None)
                if frame is None:
                    raise ConnectionError
                return json.dumps(frame)
            yield SimpleNamespace(recv=receive)

        with self.assertRaises(RuntimeError):  # contextmanager translates StopIteration
            listen(connect, lambda: requested.append(len(opened)), pause=lambda _: None)
        self.assertEqual(opened, [None, "a:5", "a:7", "b:1"])
        self.assertEqual(requested, [1, 1, 2, 3])


class OutboxTests(unittest.TestCase):
    def test_partial_recent_sent_defers_press_without_recording_delivery(self):
        draft = {"draft_id": DRAFT, "version": 15, "subject": "Example reply",
                 "body": "Thanks for the update.", "to": SENDER, "cc": PARTNER, "document_ids": []}
        draft["sha256"] = text_digest(draft)
        sent = {"sent_item_id": "partial-item", "sender": ACCOUNT, "subject": draft["subject"],
                "recipients": SENDER, "cc": None, "sent_unix": int(NOW.timestamp()) - 60}
        door = Engine(**{"/jobs/reply-drafts?limit=100": {"owner": "joe", "drafts": [draft]},
                         "/jobs/reply-drafts?limit=100&unconfirmed=true": {"owner": "joe", "drafts": []},
                         "/jobs/reply-draft-releases": {"releases": []}})
        presses = []
        with TemporaryDirectory() as directory:
            root = Path(directory)
            self.assertTrue(sweep(CONFIG, root, door, lambda: [sent], presses.append, lambda _: True, lambda: NOW))
            self.assertEqual(presses, [])
            self.assertFalse((root / "ledger.jsonl").exists())
            self.assertFalse(any(path.endswith("/delivery") for _, path, _ in door.calls))

            unrelated_mail = {**sent, "recipients": "unrelated@example.net", "cc": PARTNER}
            distinct = [unrelated_mail, {**sent, "sent_unix": int((NOW - timedelta(days=2)).timestamp())},
                        {**sent, "sender": PARTNER}]
            self.assertTrue(sweep(CONFIG, root, door, lambda: distinct, presses.append, lambda _: True, lambda: NOW))
            self.assertEqual(presses, [draft])

    def test_recovers_abort_receipt_after_interruption_before_save(self):
        reason = "aborted_before_dispatch"
        draft = {"draft_id": DRAFT, "version": 15, "subject": "Example reply",
                 "body": "Thanks for the update.", "to": SENDER, "cc": PARTNER, "document_ids": []}
        draft["sha256"] = text_digest(draft)
        endpoint = f"/jobs/reply-drafts/{DRAFT}/delivery"
        door = Engine(**{"/jobs/reply-drafts?limit=100": {"owner": "joe", "drafts": [draft]},
                         "/jobs/reply-drafts?limit=100&unconfirmed=true": {"owner": "joe", "drafts": []},
                         "/jobs/reply-draft-releases": {"releases": []}, endpoint: {}})
        presses = []

        def abort(row):
            presses.append(row)
            return reason

        def interrupt_receipt(path, value):
            if path == receipt_path:
                raise InterruptedError("interrupted after abort was saved to the ledger")
            save(path, value)

        with TemporaryDirectory() as directory:
            root = Path(directory)
            ident = key("outlook-outbox", DRAFT, "15")
            receipt_path = root / "outbox" / (ident + ".json")
            with patch("studio.mail.outbox.save", side_effect=interrupt_receipt):
                with self.assertRaises(InterruptedError):
                    sweep(CONFIG, root, door, list, abort, lambda _: True, lambda: NOW)
            self.assertEqual(json.loads((root / "ledger.jsonl").read_text().splitlines()[-1])["state"], reason)
            self.assertFalse(receipt_path.exists())
            for _ in range(2):
                self.assertFalse(sweep(CONFIG, root, door, self.fail, self.fail, self.fail, lambda: NOW))
            approved = {**draft, "version": 19}
            door.routes["/jobs/reply-drafts?limit=100"]["drafts"] = [approved]
            sends = []
            self.assertTrue(sweep(CONFIG, root, door, list, sends.append, lambda _: True, lambda: NOW))
            self.assertEqual(sends, [approved])
        self.assertEqual(presses, [draft])
        self.assertEqual([body for _, path, body in door.calls if path == endpoint], [{
            "idempotency_key": ident, "version": 15, "sha256": draft["sha256"], "status": "failed", "reason": reason,
        }])

    def test_refused_legacy_receipt_blocks_a_new_revision(self):
        previous = key("outlook-outbox", DRAFT, "15")
        row = {"draft_id": DRAFT, "version": 19, "subject": "Revised example",
               "body": "Revised body.", "to": SENDER, "cc": PARTNER, "document_ids": []}
        row["sha256"] = text_digest(row)
        engine = Engine(**{
            "/jobs/reply-drafts?limit=100": {"owner": "joe", "drafts": [row]},
            "/jobs/reply-drafts?limit=100&unconfirmed=true": {"owner": "joe", "drafts": []},
            "/jobs/reply-draft-releases": {"releases": []},
        })
        with TemporaryDirectory() as directory:
            root = Path(directory)
            old = root / "outbox" / (previous + ".json")
            save(old, {"proposal_id": DRAFT, "idempotency_key": previous, "status": "sent",
                       "base_version": 15, "sha256": "0" * 64, "refused": "draft_changed",
                       "sent_item_id": "example-item", "sent_at": NOW.isoformat()})
            self.assertFalse(sweep(CONFIG, root, engine, self.fail, self.fail, self.fail, lambda: NOW))
            self.assertTrue(old.is_file())

    def test_lost_press_and_receipt_reconcile_without_another_send(self):
        sends, sent, receipts = [], [], []
        draft = {"draft_id": DRAFT, "version": 15, "subject": "Example reply",
                 "body": "Thanks for the update.", "to": SENDER, "cc": PARTNER, "document_ids": []}
        draft["sha256"] = text_digest(draft)
        def press(row):
            sends.append(row)
            sent.append(dict(sent_item_id="item-1", sender=ACCOUNT, subject=draft["subject"],
                             body=draft["body"], body_kind="full", recipients=SENDER, cc=None,
                             sent_unix=int(NOW.timestamp()), sent_at=NOW.isoformat()))
            raise OSError("the script's answer was lost")
        def record(payload):
            receipts.append(payload)
            return Reply(503 if len(receipts) == 1 else 200, {})
        engine = Engine(**{
            "/jobs/reply-drafts?limit=100": {"owner": "joe", "drafts": [draft]},
            "/jobs/reply-drafts?limit=100&unconfirmed=true": {"owner": "joe", "drafts": []},
            "/jobs/reply-draft-releases": {"releases": []},
            f"/jobs/reply-drafts/{DRAFT}/delivery": record,
        })
        with TemporaryDirectory() as directory:
            for _ in range(2):
                sweep(CONFIG, Path(directory), engine, lambda: sent, press,
                      lambda _: True, lambda: NOW)
            self.assertEqual(receipts, [])
            sent[0]["cc"] = PARTNER
            for _ in range(2):
                sweep(CONFIG, Path(directory), engine, lambda: sent, press,
                      lambda _: True, lambda: NOW)
        self.assertEqual(len(sends), 1)
        self.assertEqual(len(receipts), 2)
        self.assertEqual(receipts[0], receipts[1])
        self.assertEqual(receipts[0]["sent_item_id"], "item-1")


class SelfNoteCaptureTests(unittest.TestCase):
    def test_lost_receipt_replays_the_saved_first_envelope_when_the_late_copy_arrives(self):
        paths = ("/jobs/leads/sources", "/jobs/activities", "/jobs/calendar/agenda")
        for sent_first in (False, True):
            with self.subTest(sent_first=sent_first), TemporaryDirectory() as work:
                path = Path(work) / "capture.json"
                mid = "field-note@example.test"
                inbox = {"id": "inbox", "message_id": mid, "sent_unix": NOW.timestamp(),
                         "sender": ACCOUNT, "recipients": ACCOUNT, "body_kind": "full",
                         "subject": "Field notes", "body": "Call the designer.\nThe side entrance works."}
                sent = {**inbox, "id": "sent", "sent_item_id": "example-item", "cc": SENDER}
                first, later = (sent, inbox) if sent_first else (inbox, sent)
                attempts = []

                def receive(payload):
                    attempts.append(payload)
                    return Reply(503, {}) if len(attempts) == 1 else Reply(201, {"activity_id": DRAFT})

                door = Engine(**{paths[0]: {"senders": []}, paths[1]: receive, paths[2]: {},
                                 "/jobs/invoice-emails/senders": {"senders": []},
                                 "/jobs/filed-emails?limit=200": {"emails": []}})

                def run(mail):
                    state = json.loads(path.read_text()) if path.exists() else {}
                    snapshot = SimpleNamespace(messages=[mail], sent=[mail] if mail is sent else [],
                                               events=[], meta={}, attachments=[])
                    return capture(CONFIG, state, lambda: save(path, state), door, snapshot, NOW, self.fail)

                self.assertFalse(run(first))
                self.assertTrue(run(later))
                self.assertEqual(attempts[0], attempts[1])
                self.assertTrue(run(later))
                if sent_first:
                    self.assertEqual(len(attempts), 2)
                    self.assertIn({"address": SENDER, "kind": "cc"}, attempts[0]["email"]["recipients"])
                else:
                    self.assertEqual(len(attempts), 3)
                    self.assertNotEqual(attempts[0]["idempotency_key"], attempts[2]["idempotency_key"])
                    self.assertEqual(attempts[0]["email"], {field: value for field, value in attempts[2]["email"].items()
                                                            if field != "sent_capture"})
