from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest

from studio.mail.engine import JobError, Reply
from studio.mail.lead_outreach import DAY, in_send_window, lead_outreach_door, sweep_lead_outreach
from studio.mail.outbox import sweep


NOW = datetime(2026, 12, 14, 15, 7, tzinfo=timezone.utc)
ACCOUNT = "owner@example.test"
PARTNER = "partner@example.test"
DOCTOR = "doctor@example.net"
SEND = "00000000-0000-4000-8000-0000000000a1"
NEXT_SEND = "00000000-0000-4000-8000-0000000000a2"
CONFIG = SimpleNamespace(owner="joe", account=ACCOUNT, partner_cc=PARTNER, timezone=timezone.utc)
DUE = "/jobs/lead-outreach/due?owner=joe&limit=3"
RECEIPT = f"/jobs/lead-outreach/sends/{SEND}/receipt"
BODY = "Dr. Example,\n\nA short note about your lease window.\n\nPartner"
DIGEST = sha256(BODY.encode()).hexdigest()


def due(**changes):
    send = {"id": SEND, "enrollment_id": "00000000-0000-4000-8000-0000000000b1", "step_order": 1,
            "owner_user_id": "00000000-0000-4000-8000-0000000000c1", "recipient_email": DOCTOR,
            "subject": "Your lease window", "scheduled_for": (NOW - timedelta(minutes=3)).isoformat(),
            "body": BODY, "body_sha256": DIGEST}
    return {"schema_version": "lead-outreach-due.v1", "sends": [{**send, **changes}]}


def sent_item(**changes):
    return {"sent_item_id": "item-1", "sender": ACCOUNT, "subject": "Your lease window", "recipients": DOCTOR,
            "cc": PARTNER, "sent_unix": int(NOW.timestamp()), "sent_at": NOW.isoformat(), **changes}


class Engine:
    def __init__(self, **routes):
        self.routes = routes
        self.calls = []

    def __call__(self, method, path, payload=None):
        self.calls.append((method, path, payload))
        answer = self.routes[path]
        return answer(payload) if callable(answer) else Reply(200, answer)

    def posted(self, path=RECEIPT):
        return [body for method, route, body in self.calls if method == "POST" and route == path]


class LeadOutreachTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.presses = []

    def press(self, draft):
        self.presses.append(draft)
        return "pressed"

    def run_sweep(self, engine, sent, press=None, allowed=lambda _: True, at=NOW):
        return sweep_lead_outreach(CONFIG, self.root, engine, lambda: sent, press or self.press, allowed, lambda: at)

    def test_presses_once_then_reports_the_sent_item(self):
        engine = Engine(**{DUE: due(scheduled_for=NOW.isoformat()), RECEIPT: {}})
        sent = []
        checked = []

        def allowed(draft):
            checked.append(draft.copy())
            return True

        self.assertTrue(self.run_sweep(engine, sent, allowed=allowed))
        expected = [{"to": DOCTOR, "cc": CONFIG.partner_cc, "subject": "Your lease window", "body": BODY}]
        self.assertEqual(checked, expected)
        self.assertEqual(self.presses, expected)
        self.assertEqual(engine.calls[0], ("GET", DUE, None))
        self.run_sweep(engine, sent, press=self.fail, at=NOW + timedelta(minutes=1))
        self.assertEqual(engine.posted(), [])
        sent.append(sent_item(sent_unix=int(NOW.timestamp()) + 20))
        for minutes in (2, 3):
            self.run_sweep(engine, sent, press=self.fail, at=NOW + timedelta(minutes=minutes))
        receipt = {"status": "sent", "sent_item_id": "item-1", "sent_at": NOW.isoformat(), "body_sha256": DIGEST}
        self.assertEqual(engine.posted(), [receipt, receipt])
        self.assertEqual(list((self.root / "lead-outreach").glob("*.json")), [])
        self.assertEqual(len(self.presses), 1)

    def test_central_evening_window_allows_sends_through_9_pm(self):
        for instant, allowed in (
            ("2026-12-15T00:00:00Z", True),
            ("2026-12-15T03:00:00Z", True),
            ("2026-12-15T03:01:00Z", False),
            ("2026-12-15T05:00:00Z", False),
        ):
            with self.subTest(instant=instant):
                self.assertEqual(in_send_window(datetime.fromisoformat(instant)), allowed)

    def test_overdue_backlog_waits_for_working_hours_and_one_send_per_slot(self):
        friday = "2026-03-06T18:00:00Z"
        backlog = due(scheduled_for=friday)
        backlog["sends"] += due(id=NEXT_SEND, subject="Another note", scheduled_for=friday)["sends"]
        engine = Engine(**{DUE: backlog, RECEIPT: {}})
        for instant in ("2026-03-07T15:00:00Z", "2026-03-09T12:44:59Z", "2026-03-09T16:16:00Z"):
            self.run_sweep(engine, [], at=datetime.fromisoformat(instant))
            self.assertEqual(self.presses, [], instant)

        opens = datetime.fromisoformat("2026-03-09T12:45:00Z")
        self.run_sweep(engine, [], at=opens)
        self.assertEqual([draft["subject"] for draft in self.presses], ["Your lease window"])
        self.run_sweep(engine, [], at=opens + timedelta(minutes=1))
        self.assertEqual(len(self.presses), 1)

        actual = opens + timedelta(seconds=30)
        delivered = sent_item(sent_unix=actual.timestamp(), sent_at=actual.isoformat())
        next_slot = actual + timedelta(minutes=22)
        self.run_sweep(engine, [delivered], at=next_slot - timedelta(seconds=1))
        self.assertEqual(len(self.presses), 1)
        engine.routes[DUE]["sends"].pop(0)
        self.run_sweep(engine, [delivered], at=next_slot)
        self.assertEqual([draft["subject"] for draft in self.presses], ["Your lease window", "Another note"])

    def test_outstanding_receipt_preserves_capacity_and_can_recover_next_day(self):
        engine = Engine(**{DUE: due(), RECEIPT: lambda _: Reply(503)})
        self.run_sweep(engine, [])
        engine.routes[DUE]["sends"] += due(id=NEXT_SEND, subject="Another note")["sends"]

        actual = sent_item()
        self.run_sweep(engine, [actual], at=NOW + timedelta(minutes=30))
        self.assertEqual(len(self.presses), 1)
        self.assertEqual(engine.posted()[0]["status"], "sent")

        self.run_sweep(engine, [actual], at=NOW + timedelta(days=1))
        self.assertEqual([draft["subject"] for draft in self.presses], ["Your lease window", "Another note"])

    def test_contact_policy_can_run_past_the_end_of_a_window(self):
        near_close = datetime.fromisoformat("2026-12-14T17:15:59Z")
        times = [near_close]

        def allowed(_):
            times[0] += timedelta(seconds=1)
            return True

        engine = Engine(**{DUE: due()})
        sweep_lead_outreach(CONFIG, self.root, engine, list, self.press, allowed, lambda: times[0])
        self.assertEqual(self.presses, [])

    def test_recent_sent_item_without_partner_cc_is_reconciled_without_pressing(self):
        engine = Engine(**{DUE: due(), RECEIPT: {}})
        earlier = sent_item(cc="", subject="  your LEASE   window", sent_unix=int(NOW.timestamp()) - 7200)
        self.run_sweep(engine, [earlier], press=self.fail, allowed=self.fail)
        self.assertEqual(engine.posted()[0]["sent_item_id"], "item-1")

    def test_sent_item_older_than_a_day_does_not_block_the_send(self):
        engine = Engine(**{DUE: due(), RECEIPT: {}})
        self.run_sweep(engine, [sent_item(sent_unix=int(NOW.timestamp()) - DAY - 60)])
        self.assertEqual(len(self.presses), 1)

    def test_do_not_contact_cancels_without_pressing(self):
        def blocked(_):
            raise JobError("studio_policy_blocks_recipient")
        engine = Engine(**{DUE: due(), RECEIPT: {}})
        self.run_sweep(engine, [], press=self.fail, allowed=blocked)
        self.assertEqual(engine.posted(), [{"status": "cancelled", "reason": "do_not_contact"}])

    def test_unavailable_policy_defers_without_cancelling(self):
        def unavailable(_):
            raise JobError("studio_contact_policy_unavailable")
        engine = Engine(**{DUE: due()})
        with self.assertRaises(JobError):
            self.run_sweep(engine, [], press=self.fail, allowed=unavailable)
        self.assertEqual(engine.posted(), [])

    def test_lost_press_is_never_repeated_and_fails_after_a_day(self):
        def lost(draft):
            self.presses.append(draft)
            raise OSError("the script's answer was lost")
        engine = Engine(**{DUE: due(), RECEIPT: {}})
        self.run_sweep(engine, [], press=lost)
        self.run_sweep(engine, [], press=lost, at=NOW + timedelta(hours=6))
        self.assertEqual(engine.posted(), [])
        engine.routes[DUE] = due(id="00000000-0000-4000-8000-0000000000a2", subject="Another note")
        engine.routes[DUE]["sends"][0]["id"] = "00000000-0000-4000-8000-0000000000a2"
        engine.routes["/jobs/lead-outreach/sends/00000000-0000-4000-8000-0000000000a2/receipt"] = {}
        self.run_sweep(engine, [], press=self.press, at=NOW + timedelta(seconds=DAY + 1))
        self.assertEqual(engine.posted(), [{"status": "failed", "reason": f"unconfirmed_after_{DAY}"}])
        self.assertEqual(len(self.presses), 2)

    def test_partner_at_keyboard_future_and_invalid_sends_wait(self):
        engine = Engine(**{DUE: due()})
        self.run_sweep(engine, [], press=self.fail, allowed=lambda _: False)
        engine.routes[DUE] = due(scheduled_for=(NOW + timedelta(minutes=5)).isoformat())
        self.run_sweep(engine, [], press=self.fail, allowed=self.fail)
        engine.routes[DUE] = due(body_sha256="0" * 64)
        self.run_sweep(engine, [], press=self.fail, allowed=self.fail)
        engine.routes[DUE] = due(recipient_email=PARTNER)
        self.run_sweep(engine, [], press=self.fail, allowed=self.fail)
        self.assertEqual(list(self.root.glob("lead-outreach/*.json")), [])

    def test_aborted_press_reports_failure(self):
        engine = Engine(**{DUE: due(), RECEIPT: {}})
        self.run_sweep(engine, [], press=lambda _: "aborted_before_dispatch")
        self.assertEqual(engine.posted(), [{"status": "failed", "reason": "aborted_before_dispatch"}])

    def test_receipt_retries_on_outage_and_keeps_a_refusal(self):
        answers = [Reply(503), Reply(422, {"error": "send_not_queued"})]
        engine = Engine(**{DUE: {"schema_version": "lead-outreach-due.v1", "sends": []},
                           RECEIPT: lambda _: answers.pop(0)})
        record = {"id": SEND, "recipient": DOCTOR, "subject": "Your lease window", "body_sha256": DIGEST,
                  "at": int(NOW.timestamp()), "receipt": {"status": "failed", "reason": "aborted_before_dispatch"}}
        path = self.root / "lead-outreach" / f"{SEND}.json"
        from studio.mail.state import read, save
        save(path, record)
        for _ in range(3):
            self.run_sweep(engine, [], press=self.fail)
        self.assertEqual(len(engine.posted()), 2)
        self.assertEqual(read(path)["refused"], "send_not_queued")

    def test_outbox_sweep_runs_outreach_and_survives_its_failure(self):
        legacy = {"/jobs/reply-drafts?limit=100": {"owner": "joe", "drafts": []},
                  "/jobs/reply-drafts?limit=100&unconfirmed=true": {"owner": "joe", "drafts": []},
                  "/jobs/reply-draft-releases": {"releases": []}}
        outreach = Engine(**{DUE: due(), RECEIPT: {}})
        self.assertTrue(sweep(CONFIG, self.root, Engine(**legacy), list, self.press, lambda _: True, lambda: NOW,
                              outreach=outreach))
        self.assertEqual(len(self.presses), 1)
        self.assertFalse(sweep(CONFIG, self.root, Engine(**legacy), self.fail, self.fail, self.fail, lambda: NOW))
        broken = Engine(**{DUE: lambda _: Reply(500)})
        self.assertTrue(sweep(CONFIG, self.root, Engine(**legacy), list, self.fail, lambda _: True, lambda: NOW,
                              outreach=broken))


class DoorTests(unittest.TestCase):
    def test_door_names_the_lead_outreach_job_and_partner(self):
        seen = []

        @contextmanager
        def opener(request, timeout):
            seen.append(request)
            yield SimpleNamespace(status=200, read=lambda: b'{"ok": true}')

        with TemporaryDirectory() as directory:
            path = Path(directory) / "engine.env"
            path.write_text("ENGINE_URL=https://engine.example.test\nENGINE_ACCESS_CLIENT_ID=id\n"
                            "ENGINE_ACCESS_CLIENT_SECRET=secret\n")
            path.chmod(0o600)
            door = lead_outreach_door(path, "joe", opener)
            self.assertEqual(door("GET", DUE).body, {"ok": True})
            with self.assertRaises(ValueError):
                door("GET", "/jobs/reply-drafts")
        request = seen[0]
        self.assertEqual(request.full_url, "https://engine.example.test" + DUE)
        self.assertEqual(request.get_header("Engine-job"), "lead_outreach")
        self.assertEqual(request.get_header("Engine-for-user"), "joe")
        self.assertEqual(request.get_header("Cf-access-client-id"), "id")


if __name__ == "__main__":
    unittest.main()
