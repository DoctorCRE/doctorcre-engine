from contextlib import redirect_stderr
from datetime import date, datetime, timedelta, timezone
from io import StringIO
import json
from pathlib import Path
import shutil
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from zoneinfo import ZoneInfo

from heartbeat import (
    COMMIT_SHA_RE,
    FAILURE_KIND_RE,
    JOB_NAME_RE,
    build_heartbeat,
    report_job_heartbeat,
    resolve_commit_sha,
    sanitize_failure_kind,
)
import schedule
import transport


START = datetime(2026, 12, 20, 8, 5, 0, tzinfo=timezone.utc)
END = START + timedelta(seconds=42)
DAY = date(2026, 12, 20)
PRIVATE_TEXT = "Example Clinic at 12 Example Street refused owner@example.test"


class NightlyHeartbeatTests(unittest.TestCase):
    def test_ok_and_failed_heartbeat_payloads_match_engine_contract(self):
        calls = []

        def fake_request(method, url, headers, body):
            calls.append((method, url, headers, body))
            return 200, {"recorded": True}

        engine = transport.Engine("https://engine.example.invalid", "fixture-id", "fixture-secret")
        with patch.object(transport, "request", side_effect=fake_request):
            ok = report_job_heartbeat(
                engine,
                job_name="studio_nightly",
                outcome="ok",
                failure_kind="IgnoredOnOk",
                expected_interval_minutes=1440,
                started_at=START,
                finished_at=END,
                commit_sha="deadbeef",
            )
            failed = report_job_heartbeat(
                engine,
                job_name="studio_nightly",
                outcome="failed",
                failure_kind=PRIVATE_TEXT,
                expected_interval_minutes=1440,
                started_at=END,
                finished_at=START,
                commit_sha="not-a-sha",
            )
        self.assertTrue(ok)
        self.assertTrue(failed)
        self.assertEqual(len(calls), 2)

        method, url, headers, ok_body = calls[0]
        self.assertEqual((method, url), ("POST", "https://engine.example.invalid/jobs/heartbeat"))
        self.assertEqual(headers["CF-Access-Client-Id"], "fixture-id")
        self.assertEqual(headers["CF-Access-Client-Secret"], "fixture-secret")
        self.assertEqual(headers["Engine-Job"], "job_health")
        self.assertNotIn("Engine-For-User", headers)
        self.assertEqual(
            ok_body,
            {
                "job_name": "studio_nightly",
                "outcome": "ok",
                "commit_sha": "deadbeef",
                "expected_interval_minutes": 1440,
                "started_at": START.isoformat(),
                "finished_at": END.isoformat(),
            },
        )
        self.assertNotIn("failure_kind", ok_body)
        self.assertRegex(ok_body["job_name"], JOB_NAME_RE)
        self.assertRegex(ok_body["commit_sha"], COMMIT_SHA_RE)

        _, _, _, fail_body = calls[1]
        self.assertEqual(fail_body["outcome"], "failed")
        self.assertEqual(fail_body["failure_kind"], "unknown")
        self.assertRegex(fail_body["failure_kind"], FAILURE_KIND_RE)
        self.assertNotIn("commit_sha", fail_body)
        self.assertEqual(fail_body["started_at"], END.isoformat())
        self.assertEqual(fail_body["finished_at"], END.isoformat())
        self.assertNotIn("Example", json.dumps(fail_body))

    def test_sanitization_and_commit_sha_resolution(self):
        self.assertEqual(sanitize_failure_kind("exit_1"), "exit_1")
        self.assertEqual(sanitize_failure_kind("timeout"), "timeout")
        self.assertEqual(sanitize_failure_kind(PRIVATE_TEXT), "unknown")
        self.assertEqual(sanitize_failure_kind("bad@email.test"), "unknown")
        self.assertEqual(sanitize_failure_kind("x" * 81), "unknown")

        resolve_commit_sha.cache_clear()
        sha = resolve_commit_sha(str(Path(__file__).resolve().parent))
        self.assertIsNotNone(sha)
        self.assertRegex(sha, COMMIT_SHA_RE)

        resolve_commit_sha.cache_clear()
        with patch("heartbeat.subprocess.run", side_effect=OSError("missing git")):
            self.assertIsNone(resolve_commit_sha("/missing"))

        resolve_commit_sha.cache_clear()
        with patch(
            "heartbeat.subprocess.run",
            return_value=SimpleNamespace(returncode=0, stdout="INVALID\n"),
        ):
            self.assertIsNone(resolve_commit_sha("/bad-sha"))

        payload = build_heartbeat(
            job_name="studio_watchdog",
            outcome="ok",
            started_at=START,
            finished_at=END,
            commit_sha="0123456789abcdef",
            expected_interval_minutes=30,
        )
        self.assertEqual(payload["commit_sha"], "0123456789abcdef")

    def test_heartbeat_outage_never_raises(self):
        engine = transport.Engine("https://engine.example.invalid", "fixture-id", "fixture-secret")
        for behavior in (
            lambda *a, **kw: (_ for _ in ()).throw(transport.RequestError("down")),
            lambda *a, **kw: (503, {"error": "database_unavailable"}),
        ):
            stderr = StringIO()
            with patch.object(transport, "request", side_effect=behavior), redirect_stderr(stderr):
                result = report_job_heartbeat(
                    engine,
                    job_name="studio_nightly",
                    outcome="ok",
                    started_at=START,
                    finished_at=END,
                )
            self.assertFalse(result)
            self.assertIn("studio_nightly", stderr.getvalue())

    def test_schedule_run_and_watchdog_report_heartbeats_without_failing_on_outage(self):
        heartbeats = []
        engine = transport.Engine("https://engine.example.invalid", "fixture-id", "fixture-secret")
        report_cfg = {"url": "https://alerts.example.invalid/receipt"}

        def fake_request(method, url, headers, body):
            if url.endswith("/jobs/heartbeat"):
                heartbeats.append((headers, body))
                return 503, {}
            return 204, {}

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with patch.object(transport, "request", side_effect=fake_request):
                self.assertEqual(
                    schedule.run(root, DAY, ["sh", "-c", "exit 0"], report_cfg, engine=engine),
                    0,
                )
                self.assertEqual(
                    schedule.run(root, date(2026, 12, 21), ["sh", "-c", "exit 17"], report_cfg, engine=engine),
                    17,
                )
                with patch.object(shutil, "disk_usage", return_value=(100, 50, 50)):
                    self.assertEqual(
                        schedule.scan(
                            root,
                            report_cfg,
                            datetime(2026, 12, 20, 3, 0, tzinfo=ZoneInfo("America/Chicago")),
                            DAY,
                            engine=engine,
                        ),
                        0,
                    )

        self.assertEqual(len(heartbeats), 3)
        self.assertEqual(heartbeats[0][0]["Engine-Job"], "job_health")
        self.assertEqual(heartbeats[0][1]["job_name"], "studio_nightly")
        self.assertEqual(heartbeats[0][1]["outcome"], "ok")
        self.assertEqual(heartbeats[0][1]["expected_interval_minutes"], 1440)
        self.assertNotIn("failure_kind", heartbeats[0][1])

        self.assertEqual(heartbeats[1][1]["job_name"], "studio_nightly")
        self.assertEqual(heartbeats[1][1]["outcome"], "failed")
        self.assertEqual(heartbeats[1][1]["failure_kind"], "exit_17")

        self.assertEqual(heartbeats[2][1]["job_name"], "studio_watchdog")
        self.assertEqual(heartbeats[2][1]["outcome"], "ok")
        self.assertEqual(heartbeats[2][1]["expected_interval_minutes"], 30)


if __name__ == "__main__":
    unittest.main()
