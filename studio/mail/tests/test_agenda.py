from datetime import datetime, timedelta
import json
from types import SimpleNamespace
import unittest
from zoneinfo import ZoneInfo

from studio.mail.agenda import agenda


CENTRAL = ZoneInfo("America/Chicago")
ACCOUNT = "owner@example.test"
CONFIG = SimpleNamespace(timezone=CENTRAL, account=ACCOUNT)
NOW = datetime(2026, 12, 23, 12, tzinfo=CENTRAL)


def event(title, start, end=None, **extra):
    end = end if end is not None else start + timedelta(hours=1)
    return {"goid": title, "subject": title, "start_unix": start.timestamp(),
            "end_unix": end.timestamp(), "organizer_email": ACCOUNT, "attendees": [], **extra}


class AgendaTests(unittest.TestCase):
    def test_uses_a_real_subject_from_the_same_occurrence_or_the_meeting_fallback(self):
        recently_ended = NOW - timedelta(hours=2)
        mislabeled = event("Central Standard Time", recently_ended, goid="example-visit",
                           attendees=[("Example guest", "guest@example.test")])
        duplicate = event("Tour", recently_ended, goid="example-visit")
        no_subject = event("Central Standard Time", NOW + timedelta(days=1))
        valid = event("Central Standard Time rollout", NOW + timedelta(days=2))

        payload = agenda([mislabeled, duplicate, no_subject, valid], {}, CONFIG, NOW)

        self.assertEqual([item["title"] for item in payload["items"]],
                         ["Tour", "Meeting", "Central Standard Time rollout"])
        self.assertEqual(payload["items"][0]["attendee_count"], 1)

    def test_keeps_earlier_meetings_and_cancellations_without_reviewing_old_meetings(self):
        old = event("Earlier visit", NOW - timedelta(days=22))
        cancelled = event("Cancelled visit", NOW - timedelta(days=3), lifecycle_status="canceled")
        cutoff = event("At review cutoff", NOW - timedelta(hours=25), NOW - timedelta(hours=24))
        recent = event("Recent visit", NOW - timedelta(hours=24), NOW - timedelta(hours=23))
        just_ended = event("Just ended", NOW - timedelta(hours=1), NOW)
        active = event("Still meeting", NOW - timedelta(minutes=15), NOW + timedelta(minutes=15))
        future = event("Upcoming visit", NOW + timedelta(days=1))
        outside = event("Before history", NOW - timedelta(days=33))
        beyond = event("Beyond reach", NOW + timedelta(days=14))
        payload = agenda([future, old, outside, cancelled, active, recent, dict(old), just_ended, cutoff, beyond],
                         {}, CONFIG, NOW)

        self.assertEqual(payload["window_start"], "2026-11-22T06:00:00+00:00")
        self.assertEqual(payload["window_end"], "2027-01-06T06:00:00+00:00")
        self.assertEqual([item["title"] for item in payload["items"]],
                         ["Earlier visit", "At review cutoff", "Recent visit", "Just ended", "Still meeting", "Upcoming visit"])
        scheduled = [{**{field: item[field] for field in ("key", "start", "end")}, "status": "scheduled"}
                     for item in payload["items"]]
        self.assertEqual(payload["occurrences"][:1] + payload["occurrences"][2:], scheduled)
        self.assertEqual(payload["occurrences"][1]["status"], "cancelled")
        self.assertEqual(payload["occurrences"][1]["start"], "2026-12-20T18:00:00+00:00")
        self.assertEqual([review["title"] for review in payload["follow_up_reviews"]], ["Just ended", "Recent visit"])

    def test_a_richer_historical_copy_does_not_displace_a_copy_already_in_the_agenda(self):
        for start, expected in [(NOW + timedelta(days=1), "2026-12-24T18:00:00+00:00"),
                                (NOW - timedelta(hours=18), "2026-12-23T00:00:00+00:00")]:
            with self.subTest(start=start):
                visible = event("Moved visit", start)
                old = event("Moved visit", NOW - timedelta(days=4),
                            attendees=[("Example guest", "guest@example.test")])
                payload = agenda([old, visible], {}, CONFIG, NOW)

                self.assertEqual([item["start"] for item in payload["items"]], [expected])
                self.assertEqual([item["start"] for item in payload["occurrences"]], [expected])
                self.assertIn({"code": "time_changed", "count": 1}, payload["warnings"])

    def test_a_time_change_in_history_stays_on_the_meeting_without_a_forward_warning(self):
        old = event("Moved visit", NOW - timedelta(days=4))
        older = event("Moved visit", NOW - timedelta(days=5))
        payload = agenda([old, older], {}, CONFIG, NOW)

        self.assertTrue(payload["items"][0]["time_changed"])
        self.assertNotIn("time_changed", [warning["code"] for warning in payload["warnings"]])

    def test_snapshot_size_drops_the_oldest_end_before_the_upcoming_meeting(self):
        # The first meeting to start ends later. Only two full items fit.
        large = {"location": "x" * 70_000}
        longer = event("Longer visit", NOW - timedelta(days=22), NOW - timedelta(days=2), **large)
        oldest_end = event("Oldest end", NOW - timedelta(days=15), NOW - timedelta(days=12), **large)
        upcoming = event("Upcoming visit", NOW + timedelta(days=1), **large)
        payload = agenda([upcoming, oldest_end, longer], {}, CONFIG, NOW)

        self.assertEqual([item["title"] for item in payload["items"]], ["Longer visit", "Upcoming visit"])
        self.assertIn({"code": "ended_trimmed", "count": 1}, payload["warnings"])
        self.assertEqual(len(payload["occurrences"]), 3)
        self.assertLessEqual(len(json.dumps(payload).encode()), 200_000)
