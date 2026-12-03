import json
import sqlite3
import unittest
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace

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
                         timezone=timezone.utc, internal_domain="example.test", attachment_max_bytes=1024)


class Engine:
    def __init__(self, **routes):
        self.routes = routes
        self.calls = []

    def __call__(self, method, path, payload=None):
        self.calls.append((method, path, payload))
        answer = self.routes[path]
        return answer(payload) if callable(answer) else Reply(200, answer)


class OutlookStartup(unittest.TestCase):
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
    def test_retried_lead_and_note_keep_the_same_request_and_calendar_replaces(self):
        state = {}
        failures = [503, 200]
        engine = Engine(**{
            "/jobs/leads/sources": {"senders": [{"address": SENDER}]},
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
                             body=draft["body"], body_kind="full", recipients=SENDER, cc=PARTNER,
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
            for _ in range(3):
                sweep(CONFIG, Path(directory), engine, lambda: sent, press,
                      lambda _: True, lambda: NOW)
        self.assertEqual(len(sends), 1)
        self.assertEqual(len(receipts), 2)
        self.assertEqual(receipts[0], receipts[1])
        self.assertEqual(receipts[0]["sent_item_id"], "item-1")
