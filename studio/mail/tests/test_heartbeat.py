from contextlib import redirect_stderr, redirect_stdout
from datetime import datetime, timedelta, timezone
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from urllib.error import HTTPError, URLError

from studio.mail import __main__ as mail_main
from studio.mail.engine import JobError
from studio.mail.heartbeat import (
    COMMIT_SHA_RE,
    FAILURE_KIND_RE,
    JOB_NAME_RE,
    build_heartbeat,
    failure_kind_for,
    report_job_heartbeat,
    resolve_commit_sha,
    sanitize_failure_kind,
)


START = datetime(2026, 12, 20, 12, 0, 0, tzinfo=timezone.utc)
END = START + timedelta(seconds=12)
PRIVATE_TEXT = "Example Clinic at 12 Example Street refused owner@example.test"


def write_credentials(root: Path, url="https://engine.example.invalid"):
    path = root / "engine.env"
    path.write_text(
        f"ENGINE_URL={url}\n"
        "ENGINE_ACCESS_CLIENT_ID=fixture-id\n"
        "ENGINE_ACCESS_CLIENT_SECRET=fixture-secret\n"
    )
    path.chmod(0o600)
    return path


class FakeResponse:
    def __init__(self, status=200, payload=b'{"recorded":true}'):
        self.status = status
        self._payload = payload

    def read(self):
        return self._payload

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class MailHeartbeatTests(unittest.TestCase):
    def test_ok_run_omits_failure_kind_and_posts_partner_scoped_headers(self):
        captured = []

        def opener(request, timeout=None):
            captured.append((request, timeout))
            return FakeResponse(200)

        with TemporaryDirectory() as tmp:
            creds = write_credentials(Path(tmp))
            ok = report_job_heartbeat(
                creds,
                job_name="mail_capture",
                outcome="ok",
                failure_kind="ShouldBeOmitted",
                expected_interval_minutes=10,
                started_at=START,
                finished_at=END,
                for_user="dell",
                commit_sha="abc1234",
                opener=opener,
            )
        self.assertTrue(ok)
        self.assertEqual(len(captured), 1)
        request, timeout = captured[0]
        self.assertEqual(request.full_url, "https://engine.example.invalid/jobs/heartbeat")
        self.assertEqual(request.get_method(), "POST")
        self.assertEqual(timeout, 15)
        headers = {k.lower(): v for k, v in request.header_items()}
        self.assertEqual(headers["cf-access-client-id"], "fixture-id")
        self.assertEqual(headers["cf-access-client-secret"], "fixture-secret")
        self.assertEqual(headers["engine-job"], "job_health")
        self.assertEqual(headers["engine-for-user"], "dell")
        self.assertEqual(headers["content-type"], "application/json")
        body = json.loads(request.data.decode("utf-8"))
        self.assertEqual(
            body,
            {
                "job_name": "mail_capture",
                "outcome": "ok",
                "commit_sha": "abc1234",
                "expected_interval_minutes": 10,
                "started_at": START.isoformat(),
                "finished_at": END.isoformat(),
            },
        )
        self.assertNotIn("failure_kind", body)
        self.assertRegex(body["job_name"], JOB_NAME_RE)
        self.assertRegex(body["commit_sha"], COMMIT_SHA_RE)

    def test_failed_run_sanitizes_failure_kind_and_strips_business_content(self):
        self.assertEqual(sanitize_failure_kind("ECONNRESET"), "ECONNRESET")
        self.assertEqual(sanitize_failure_kind("HTTP_503"), "HTTP_503")
        self.assertEqual(sanitize_failure_kind(PRIVATE_TEXT), "unknown")
        self.assertEqual(sanitize_failure_kind("owner@example.test"), "unknown")
        self.assertEqual(sanitize_failure_kind("x" * 81), "unknown")
        self.assertEqual(sanitize_failure_kind(""), "unknown")
        self.assertEqual(sanitize_failure_kind(None), "unknown")

        self.assertEqual(failure_kind_for(RuntimeError(PRIVATE_TEXT)), "RuntimeError")
        self.assertEqual(failure_kind_for(JobError("job_list_unavailable")), "job_list_unavailable")
        self.assertEqual(failure_kind_for(JobError(PRIVATE_TEXT)), "JobError")
        self.assertEqual(failure_kind_for(TimeoutError(PRIVATE_TEXT)), "TimeoutError")

        payload = build_heartbeat(
            job_name="outlook_outbox",
            outcome="failed",
            failure_kind=PRIVATE_TEXT,
            started_at=END,
            finished_at=START,
            commit_sha="not-a-sha",
            expected_interval_minutes=10,
        )
        self.assertEqual(payload["outcome"], "failed")
        self.assertEqual(payload["failure_kind"], "unknown")
        self.assertRegex(payload["failure_kind"], FAILURE_KIND_RE)
        self.assertNotIn("commit_sha", payload)
        self.assertEqual(payload["started_at"], END.isoformat())
        self.assertEqual(payload["finished_at"], END.isoformat())
        self.assertNotIn("Example", json.dumps(payload))

    def test_commit_sha_resolution_validates_and_handles_missing_git(self):
        resolve_commit_sha.cache_clear()
        sha = resolve_commit_sha(str(Path(__file__).resolve().parent))
        self.assertIsNotNone(sha)
        self.assertRegex(sha, COMMIT_SHA_RE)

        resolve_commit_sha.cache_clear()
        with patch("studio.mail.heartbeat.subprocess.run", side_effect=OSError("no git")):
            self.assertIsNone(resolve_commit_sha("/nonexistent/repo"))

        resolve_commit_sha.cache_clear()
        with patch(
            "studio.mail.heartbeat.subprocess.run",
            return_value=SimpleNamespace(returncode=0, stdout="NOT-A-VALID-SHA\n"),
        ):
            self.assertIsNone(resolve_commit_sha("/invalid/sha"))

    def test_network_and_http_failures_never_raise(self):
        errors = [
            URLError("connection refused"),
            HTTPError("https://engine.example.invalid/jobs/heartbeat", 503, "Unavailable", {}, None),
            OSError("network unreachable"),
        ]
        with TemporaryDirectory() as tmp:
            creds = write_credentials(Path(tmp))
            for err in errors:
                with self.subTest(error=type(err).__name__):
                    stderr = StringIO()
                    with redirect_stderr(stderr):
                        ok = report_job_heartbeat(
                            creds,
                            job_name="mail_capture",
                            outcome="ok",
                            started_at=START,
                            finished_at=END,
                            for_user="joe",
                            opener=lambda _req, timeout=None, e=err: (_ for _ in ()).throw(e),
                        )
                    self.assertFalse(ok)
                    self.assertIn("mail_capture", stderr.getvalue())

    def test_mail_main_reports_ok_and_failed_heartbeats_for_intake_and_triage(self):
        recorded = []

        def fake_report(creds, **kwargs):
            recorded.append((creds, kwargs))
            return True

        fake_config = SimpleNamespace(
            owner="dell",
            credentials=Path("/tmp/example-engine.env"),
            work_root=Path("/tmp/example-work"),
            attachment_max_bytes=1024,
        )

        with patch.object(mail_main.Config, "load", return_value=fake_config), \
                patch.object(mail_main, "private_directory"), \
                patch.object(mail_main, "http_door", return_value=lambda *a: None), \
                patch.object(mail_main, "run_intake", return_value=True), \
                patch.object(mail_main, "run_router", return_value=True), \
                patch.object(mail_main, "report_job_heartbeat", side_effect=fake_report):
            self.assertEqual(mail_main.main(["--config", "/tmp/c.json", "intake"]), 0)

        self.assertEqual(len(recorded), 1)
        _, call_kwargs = recorded[0]
        self.assertEqual(call_kwargs["job_name"], "mail_capture")
        self.assertEqual(call_kwargs["outcome"], "ok")
        self.assertEqual(call_kwargs["for_user"], "dell")
        self.assertEqual(call_kwargs["expected_interval_minutes"], 10)
        self.assertIsNone(call_kwargs.get("failure_kind"))

        recorded.clear()
        with patch.object(mail_main.Config, "load", return_value=fake_config), \
                patch.object(mail_main, "private_directory"), \
                patch.object(mail_main, "http_door", return_value=lambda *a: None), \
                patch.object(mail_main, "run_intake", side_effect=JobError(PRIVATE_TEXT)), \
                patch.object(mail_main, "report_job_heartbeat", side_effect=fake_report):
            self.assertEqual(mail_main.main(["--config", "/tmp/c.json", "intake"]), 1)

        self.assertEqual(len(recorded), 1)
        _, fail_kwargs = recorded[0]
        self.assertEqual(fail_kwargs["job_name"], "mail_capture")
        self.assertEqual(fail_kwargs["outcome"], "failed")
        self.assertEqual(fail_kwargs["failure_kind"], "JobError")
        self.assertEqual(fail_kwargs["for_user"], "dell")

    def test_an_unfinished_run_names_the_phase_that_failed(self):
        fake_config = SimpleNamespace(
            owner="dell",
            credentials=Path("/tmp/example-engine.env"),
            work_root=Path("/tmp/example-work"),
            attachment_max_bytes=1024,
        )
        for job, captured, routed, kind in (
            ("intake", False, True, "intake_failed"),
            ("intake", True, False, "routing_failed"),
            ("intake", False, False, "intake_and_routing_failed"),
            ("triage", True, False, "routing_failed"),
        ):
            with self.subTest(job=job, kind=kind):
                recorded, output = [], StringIO()
                with patch.object(mail_main.Config, "load", return_value=fake_config), \
                        patch.object(mail_main, "private_directory"), \
                        patch.object(mail_main, "http_door", return_value=lambda *a: None), \
                        patch.object(mail_main, "run_intake", return_value=captured), \
                        patch.object(mail_main, "run_router", return_value=routed), \
                        patch.object(mail_main, "report_job_heartbeat", side_effect=lambda *a, **kw: recorded.append(kw)), \
                        redirect_stdout(output):
                    self.assertEqual(mail_main.main(["--config", "/tmp/c.json", job]), 1)
                self.assertEqual([call["failure_kind"] for call in recorded], [kind])
                sent = build_heartbeat(job_name="mail_capture", outcome="failed", failure_kind=kind,
                                       started_at=START, finished_at=END)
                self.assertEqual(sent["failure_kind"], kind)
                self.assertEqual(output.getvalue(), f"outlook-{job} incomplete: {kind}; pending work retained\n")

    def test_outbox_reports_heartbeat_on_sweep_success_and_failure(self):
        recorded, deliveries = [], []
        sweeps = iter([False, RuntimeError(PRIVATE_TEXT)])

        def fake_live(credentials, sweep_fn):
            self.assertEqual(sweep_fn(deliveries=False), False)
            with self.assertRaises(RuntimeError):
                sweep_fn()

        def fake_sweep(*args, **kwargs):
            deliveries.append(kwargs["deliveries"])
            outcome = next(sweeps)
            if isinstance(outcome, Exception):
                raise outcome
            return outcome

        fake_config = SimpleNamespace(
            owner="joe",
            credentials=Path("/tmp/example-engine.env"),
            send_state=Path("/tmp/example-send"),
            work_root=Path("/tmp/example-work"),
            attachment_max_bytes=1024,
        )
        with patch.object(mail_main, "private_directory"), \
                patch.object(mail_main, "bind"), \
                patch.object(mail_main, "lead_outreach_door", return_value=None), \
                patch.object(mail_main, "sweep", side_effect=fake_sweep), \
                patch.object(mail_main, "run_live", side_effect=fake_live), \
                patch.object(mail_main, "report_job_heartbeat", side_effect=lambda *a, **kw: recorded.append(kw)):
            mail_main.run_outbox(fake_config, lambda *a: None)

        self.assertEqual(deliveries, [False, True])
        self.assertEqual(len(recorded), 2)
        self.assertEqual(recorded[0]["job_name"], "outlook_outbox")
        self.assertEqual(recorded[0]["outcome"], "ok")
        self.assertEqual(recorded[0]["for_user"], "joe")
        self.assertEqual(recorded[0]["expected_interval_minutes"], 10)
        self.assertEqual(recorded[1]["outcome"], "failed")
        self.assertEqual(recorded[1]["failure_kind"], "RuntimeError")


if __name__ == "__main__":
    unittest.main()
