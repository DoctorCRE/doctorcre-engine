from contextlib import redirect_stdout
from io import StringIO
import json
import os
from datetime import date, datetime
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, call, patch
from uuid import NAMESPACE_URL, uuid5
from zoneinfo import ZoneInfo

import cadence
import dispatch
import schedule
import transport


def uid(value):
    return f"10000000-0000-4000-8000-{value:012d}"


DAY = date(2026, 6, 20)
ACTOR = uid(1)
SUBJECT = uid(2)
LEAD = uid(3)
INVOICE = uid(4)
RULES = {
    "lookback_days": 60,
    "legacy_spawn_keys": [],
    "rules": [
        {"id": "follow", "lane": "client_touch", "subject_type": "client",
         "trigger": "on_complete", "interval_days": 14, "action_template": "Call {subject}"},
        {"id": "early", "lane": "lease_event", "subject_type": "lead",
         "trigger": "on_date", "interval_days": 60, "action_template": "Early {ref}"},
        {"id": "close", "lane": "lease_event", "subject_type": "lead",
         "trigger": "on_date", "interval_days": 30, "action_template": "Check {date}"},
    ],
}


class FakeEngine:
    def __init__(self):
        self.calls = []
        self.effects = {}
        self.open = []
        self.closed = False
        self.blocked = False

    def __call__(self, method, url, headers, body):
        assert headers["CF-Access-Client-Id"] == "fixture-id"
        assert headers["CF-Access-Client-Secret"] == "fixture-secret"
        path, _, query = url.removeprefix("https://engine.example.invalid/jobs/").partition("?")
        actor = (headers["Engine-Job"], headers.get("Engine-For-User"))
        self.calls.append((method, path, query, actor, body))
        if path == "cadence":
            assert method == "GET" and actor == ("cadence", None)
            return 200, self.cadence_page(query)
        if path == "payment-receipt-emails":
            assert method == "GET" and actor == ("lead_stage", None)
            return 200, {"receipts": []}
        if method == "GET":
            assert path == "invoice-emails" and actor == ("lead_stage", None)
            return 200, {"invoices": [
                {"invoice_id": INVOICE, "target": {
                    "for_user": "fixture-partner", "deal_id": uid(5), "payment_id": uid(6),
                }} if not self.closed else {"invoice_id": INVOICE, "target": None},
                {"invoice_id": uid(7), "target": None},
            ]}
        key = body["idempotency_key"]
        if key in self.effects:
            return self.effects[key][0], {**self.effects[key][1], "replayed": True}
        if path == "next-steps":
            assert actor == ("cadence", None)
            if self.blocked:
                return 409, {"error": "open_step_exists"}
            self.open.append({key: body[key] for key in ("party_id", "owner_party_id")})
            result = 201, {"next_step_id": uid(8), "change_id": "1"}
        elif path == f"invoice-emails/{INVOICE}/apply":
            assert actor == ("lead_stage", "fixture-partner")
            self.closed = True
            result = 200, {"invoice_id": INVOICE, "deal_id": uid(5), "payment_id": uid(6),
                           "status": "applied", "application_id": None}
        else:
            job, counts = {
                "deals/checklist-reminders": ("nightly_checklist", {"queued": 1, "already_queued": 0}),
                "deals/workflow-suggestions": ("workflow_suggestions", {"proposed": 1, "already_proposed": 0}),
                "deals/attention-alerts": ("attention_alerts", {"alerted": 1, "unchanged": 0, "cleared": 0}),
            }[path]
            assert actor == (job, None)
            if job == "nightly_checklist":
                assert body["run_date"] == DAY.isoformat()
            result = 200, counts
        self.effects[key] = result
        return result

    def cadence_page(self, query):
        from urllib.parse import parse_qs
        params = parse_qs(query)
        collection = params["collection"][0]
        if collection == "next_steps":
            rows = self.open if params["status"] == ["open"] else [
                {"id": uid(11), "party_id": SUBJECT, "owner_party_id": ACTOR,
                 "done_at": "2026-06-18T15:00:00.000Z"},
            ]
            return {"items": rows, "next_cursor": None}
        if collection == "vendors":
            return {"items": [], "next_cursor": None}
        if collection == "leads":
            rows = [{"id": LEAD, "name": "Fixture Lead", "ref": "L-FIXTURE", "owner_party_id": ACTOR,
                     "client_status": None, "old_ids": [{"value": "old-fixture"}],
                     "estimated_lease_on": "2026-07-19"}]
            return {"items": rows, "next_cursor": None}
        if "after" in params:
            return {"items": [], "next_cursor": None}
        return {"items": [
            {"id": SUBJECT, "name": "Fixture Client", "ref": None, "owner_party_id": uid(10),
             "client_status": "engaged", "old_ids": []},
        ], "next_cursor": SUBJECT}


class DispatchTests(unittest.TestCase):
    def test_all_routes_stamp_the_job_and_converge(self):
        server = FakeEngine()
        with patch.object(transport, "request", side_effect=server):
            engine = transport.Engine("https://engine.example.invalid", "fixture-id", "fixture-secret")
            first = dispatch.run(engine, RULES, DAY)
            second = dispatch.run(engine, RULES, DAY)
        self.assertEqual(first["nightly_checklist"]["queued"], 1)
        self.assertEqual(first["workflow_suggestions"]["proposed"], 1)
        self.assertEqual(first["attention_alerts"]["alerted"], 1)
        self.assertEqual(first["cadence"]["created"], 2)
        self.assertEqual(first["invoice_emails"]["applied"], 1)
        self.assertEqual(first["payment_receipt_emails"],
                         {"applied": 0, "attached": 0, "replayed": 0, "waiting": 0, "refused": 0})
        self.assertEqual(second["cadence"]["created"], 0)
        self.assertEqual(second["invoice_emails"]["applied"], 0)
        self.assertEqual(len(server.effects), 6)
        self.assertTrue(any(f"after={SUBJECT}" in call[2] for call in server.calls))
        writes = [call[4] for call in server.calls if call[1] == "next-steps"]
        self.assertEqual([(body["party_id"], body["owner_party_id"], body["due_on"], body["what"])
                          for body in writes],
                         [(SUBJECT, ACTOR, "2026-07-02", "Call Fixture Client"),
                          (LEAD, ACTOR, "2026-06-20", "Check 2026-07-19")])
        self.assertEqual(writes[1]["idempotency_key"],
                         str(uuid5(NAMESPACE_URL, f"engine|cadence|{LEAD}|close|2026-06-19")))
        invoice = next(call[4] for call in server.calls if call[1].endswith("/apply"))
        self.assertEqual(invoice, {
            "deal_id": uid(5), "payment_id": uid(6),
            "idempotency_key": str(uuid5(NAMESPACE_URL, json.dumps(
                ["apply-invoice-email", INVOICE, uid(5), uid(6), "fixture-partner"]))),
        })

    def test_active_client_is_excluded_from_prospect_cadence_only(self):
        rules = [cadence.Rule(**rule) for rule in RULES["rules"]]
        subject = {"id": LEAD, "name": "Fixture Clinic", "ref": "L-FIXTURE",
                   "owner_party_id": ACTOR, "client_status": "active_deal",
                   "estimated_lease_on": "2026-07-19", "old_ids": []}
        subjects = {"client": {LEAD: subject}, "lead": {LEAD: subject}}
        completions = [(DAY, {"party_id": LEAD, "owner_party_id": ACTOR, "id": uid(11)})]
        steps = cadence.plan(rules, subjects, completions, set(), DAY, 60)
        self.assertEqual([step.rule.id for step in steps], ["follow"])

    def test_cadence_honors_legacy_evidence_and_concurrent_open_step(self):
        server = FakeEngine()
        server.blocked = True
        rules = {**RULES, "legacy_spawn_keys": ["cadence:close:date:old-fixture:2026-07-19"]}
        with patch.object(transport, "request", side_effect=server):
            engine = transport.Engine("https://engine.example.invalid", "fixture-id", "fixture-secret")
            result = dispatch.run(engine, rules, DAY)
        writes = [call[4]["party_id"] for call in server.calls if call[1] == "next-steps"]
        self.assertEqual(writes, [SUBJECT])
        self.assertEqual(result["cadence"]["created"], 0)
        self.assertEqual(result["invoice_emails"]["applied"], 1)

    def test_failure_does_not_skip_later_jobs(self):
        server = FakeEngine()

        def request(method, url, headers, body):
            if url.endswith("workflow-suggestions"):
                return 503, {}
            return server(method, url, headers, body)

        with patch.object(transport, "request", side_effect=request):
            engine = transport.Engine("https://engine.example.invalid", "fixture-id", "fixture-secret")
            result = dispatch.run(engine, RULES, DAY)
        self.assertEqual(result["workflow_suggestions"]["error"], "HTTP 503")
        self.assertEqual(result["invoice_emails"]["applied"], 1)

    def test_lost_sweep_receipt_reuses_the_same_key_on_recovery(self):
        server = FakeEngine()
        missed = None

        def request(method, url, headers, body):
            nonlocal missed
            answer = server(method, url, headers, body)
            if missed is None and url.endswith("attention-alerts"):
                missed = body["idempotency_key"]
                raise transport.RequestError("request did not complete")
            return answer

        with patch.object(transport, "request", side_effect=request):
            engine = transport.Engine("https://engine.example.invalid", "fixture-id", "fixture-secret")
            first = dispatch.run(engine, RULES, DAY)
            second = dispatch.run(engine, RULES, DAY)
        self.assertIn("error", first["attention_alerts"])
        self.assertTrue(second["attention_alerts"]["replayed"])
        self.assertEqual([call[4]["idempotency_key"] for call in server.calls
                          if call[1].endswith("attention-alerts")], [missed, missed])
        self.assertEqual(len(server.effects), 6)

    def test_isolated_entrypoint_has_no_checkout_or_environment_dependency(self):
        with tempfile.TemporaryDirectory(dir=os.environ.get("NIGHTLY_TEST_TMP")) as tmp:
            root = Path(tmp)
            for script in Path(dispatch.__file__).parent.glob("*.py"):
                shutil.copy(script, root)
            curl = root / "curl"
            curl.write_text(
                f"#!{sys.executable}\n"
                "import json, sys\n"
                "assert '--max-time' in sys.argv and '--disable' in sys.argv\n"
                "config = sys.stdin.read()\n"
                "assert 'CF-Access-Client-Id: fixture-id' in config\n"
                "if 'checklist-reminders' in config: result = {'queued': 0, 'already_queued': 0}\n"
                "elif 'workflow-suggestions' in config: result = {'proposed': 0, 'already_proposed': 0}\n"
                "elif 'attention-alerts' in config: result = {'alerted': 0, 'unchanged': 0, 'cleared': 0}\n"
                "elif 'invoice-emails' in config: result = {'invoices': []}\n"
                "elif 'payment-receipt-emails' in config: result = {'receipts': []}\n"
                "else: result = {'items': [], 'next_cursor': None}\n"
                "print(json.dumps(result))\nprint(200, end='')\n"
            )
            curl.chmod(0o700)
            config = root / "private.json"
            config.write_text(json.dumps({
                "engine": {"origin": "https://engine.example.invalid",
                           "access_id": "fixture-id", "access_secret": "fixture-secret"},
                "report": {"url": "https://alerts.example.invalid/receipt"},
                "state_dir": str(root / "state"), "start_on": "2000-01-01", "cadence": RULES,
            }))
            config.chmod(0o600)
            cmd = [sys.executable, "-B", "schedule.py", "nightly", str(config)]
            env = {"PATH": str(root), "HOME": str(root), "TZ": "America/Chicago"}
            first = subprocess.run(cmd, cwd=root, env=env, capture_output=True, text=True, check=True)
            second = subprocess.run(cmd, cwd=root, env=env, capture_output=True, text=True, check=True)
            self.assertEqual(json.loads(first.stdout.splitlines()[0])["jobs"]["invoice_emails"]["applied"], 0)
            self.assertEqual(json.loads(first.stdout.splitlines()[0])["jobs"]["payment_receipt_emails"]["applied"], 0)
            self.assertEqual(json.loads(second.stdout)["status"], "already_started")


class PaymentReceiptDispatchTests(unittest.TestCase):
    def test_lost_paid_receipt_response_reconciles_the_pending_list_before_replay(self):
        route = "payment-receipt-emails"
        target = {"deal_id": uid(5), "payment_id": uid(6), "for_user": "example-partner"}
        receipt = {"receipt_id": uid(20), "target": target}
        engine = Mock(spec=transport.Engine)
        engine.call.side_effect = [
            (200, {"receipts": [receipt]}), (503, {}),
            (200, {"receipts": []}),
        ]
        with self.assertRaises(transport.RequestError):
            dispatch.payment_receipts(engine, None)
        self.assertEqual(dispatch.payment_receipts(engine, None),
                         {"applied": 0, "attached": 0, "replayed": 0, "waiting": 0, "refused": 0})
        self.assertEqual([args[:3] for args, _ in engine.call.call_args_list], [
            ("lead_stage", "GET", route),
            ("lead_stage", "POST", f"{route}/{receipt['receipt_id']}/apply"),
            ("lead_stage", "GET", route),
        ])

    def test_applies_attaches_and_counts_replayed_receipts(self):
        deal, payment = uid(5), uid(6)
        owner = "example-partner"
        target = {"deal_id": deal, "payment_id": payment, "for_user": owner}
        receipts = [
            {"receipt_id": uid(20), "target": {**target, "payment_id": None}},
            {"receipt_id": uid(21), "target": target},
            {"receipt_id": uid(22), "target": target},
            {"receipt_id": uid(23), "target": target},
            {"receipt_id": uid(24), "target": None},
        ]
        applied = {"receipt_id": uid(20), "deal_id": deal, "payment_id": payment,
                   "status": "applied", "application_id": None}
        attached = {**applied, "receipt_id": uid(21), "status": "attached"}
        engine = Mock(spec=transport.Engine)
        engine.call.side_effect = [
            (200, {"receipts": receipts}), (200, applied), (200, attached),
            (200, {**attached, "receipt_id": uid(22), "application_id": uid(20)}),
            (200, {**applied, "receipt_id": uid(23), "replayed": True}),
        ]
        self.assertEqual(dispatch.payment_receipts(engine, None),
                         {"applied": 1, "attached": 2, "replayed": 1, "waiting": 1, "refused": 0})
        expected = [call("lead_stage", "GET", "payment-receipt-emails")]
        for receipt_id, selected in ((uid(20), None), (uid(21), payment),
                                     (uid(22), payment), (uid(23), payment)):
            key = uuid5(NAMESPACE_URL, json.dumps(
                ["apply-payment-receipt-email", receipt_id, deal, selected, owner]))
            expected.append(call(
                "lead_stage", "POST", f"payment-receipt-emails/{receipt_id}/apply",
                body={"idempotency_key": str(key), "deal_id": deal, "payment_id": selected},
                for_user=owner,
            ))
        self.assertEqual(engine.call.call_args_list, expected)

    def test_rejects_an_apply_response_that_does_not_confirm_the_selected_target(self):
        target = {"deal_id": uid(5), "payment_id": uid(6), "for_user": "example-partner"}
        receipt = {"receipt_id": uid(20), "target": target}
        answer = {"receipt_id": uid(20), "deal_id": uid(5), "payment_id": uid(6),
                  "status": "applied", "application_id": None}
        for field, value in (("receipt_id", uid(21)), ("deal_id", uid(7)),
                             ("payment_id", uid(8)), ("status", "captured")):
            with self.subTest(field=field):
                engine = Mock(spec=transport.Engine)
                engine.call.side_effect = [(200, {"receipts": [receipt]}), (200, {**answer, field: value})]
                with self.assertRaises(transport.RequestError):
                    dispatch.payment_receipts(engine, None)

    def test_refusals_do_not_collide_with_invoices_or_freeze_a_stale_target(self):
        deal, payment = uid(5), uid(6)
        target = {"deal_id": deal, "payment_id": payment, "for_user": "example-partner"}
        engine = Mock(spec=transport.Engine)
        receipts = {"receipts": [{"receipt_id": rid, "target": target}
                                 for rid in (INVOICE, uid(25), uid(26), uid(27))]}
        corrected = {"receipts": [*receipts["receipts"][:2], {
            "receipt_id": uid(26), "target": {**target, "payment_id": uid(28)},
        }, receipts["receipts"][3]]}

        def applied(receipt_id, payment_id):
            return 200, {"receipt_id": receipt_id, "deal_id": deal, "payment_id": payment_id,
                         "status": "applied", "application_id": None}

        engine.call.side_effect = [
            (200, receipts), (409, {"error": "key_reuse"}),
            (422, {"error": "database_refused_the_statement"}),
            (422, {"error": "receipt_target_changed"}), applied(uid(27), payment),
            (200, corrected), applied(uid(26), uid(28)), applied(uid(27), payment),
        ]
        with tempfile.TemporaryDirectory(dir=os.environ.get("NIGHTLY_TEST_TMP")) as tmp:
            refusals = Path(tmp)
            (refusals / INVOICE).touch()
            first = dispatch.payment_receipts(engine, refusals)
            second = dispatch.payment_receipts(engine, refusals)
            self.assertFalse((refusals / uid(25)).exists())
        self.assertEqual(first, {"applied": 1, "attached": 0, "replayed": 0, "waiting": 0, "refused": 3})
        self.assertEqual(second, {"applied": 2, "attached": 0, "replayed": 0, "waiting": 0, "refused": 2})


class ScheduleTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir=os.environ.get("NIGHTLY_TEST_TMP"))
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.events = []
        self.online = False

    def send(self, *args):
        self.events.append(args[3])
        return (204 if self.online else 503), {}

    def test_nonzero_exit_is_reported_immediately_and_replayed_with_same_id(self):
        config = {"url": "https://alerts.example.invalid/receipt", "token": "fixture-token"}
        with patch.object(transport, "request", side_effect=self.send) as request:
            self.assertEqual(schedule.run(self.root, DAY, ["sh", "-c", "exit 17"], config), 17)
            self.assertEqual(request.call_args.args[2]["Authorization"], "Bearer fixture-token")
            self.assertEqual(self.events[0]["exit_code"], 17)
            self.assertEqual(len(self.events), 1)
            self.online = True
            schedule.flush(self.root, config)
            self.assertEqual(self.events[0], self.events[1])
            schedule.flush(self.root, config)
            self.assertEqual(len(self.events), 2)
            self.assertEqual(schedule.run(self.root, DAY, ["sh", "-c", "exit 8"], config), 0)
            self.assertEqual(schedule.run(self.root, DAY, ["sh", "-c", "exit 0"], config, retry=True), 0)
            self.assertEqual([event["kind"] for event in self.events], ["job_failed", "job_failed", "recovered"])

    def test_watchdog_reports_a_miss_and_disk_pressure_once_per_episode(self):
        self.online = True
        config = {"url": "https://alerts.example.invalid/receipt"}
        central = ZoneInfo("America/Chicago")
        before = datetime(2026, 6, 20, 2, 30, tzinfo=central)
        after = datetime(2026, 6, 20, 3, 0, tzinfo=central)
        with patch.object(transport, "request", side_effect=self.send), \
                patch.object(shutil, "disk_usage", return_value=(100, 95, 5)):
            schedule.scan(self.root, config, before, DAY)
            schedule.scan(self.root, config, after, DAY)
            schedule.scan(self.root, config, after, DAY)
        self.assertEqual([event["kind"] for event in self.events], ["disk_low", "missed_run"])
        with patch.object(transport, "request", side_effect=self.send), \
                patch.object(shutil, "disk_usage", return_value=(100, 80, 20)):
            schedule.run(self.root, DAY, ["sh", "-c", "exit 0"], config, retry=True)
            schedule.scan(self.root, config, after, DAY)
        self.assertEqual([event["kind"] for event in self.events],
                         ["disk_low", "missed_run", "recovered", "disk_recovered"])

    def test_unavailable_disk_still_reports_missed_slot_and_flushes_pending_alert(self):
        config = {"url": "https://alerts.example.invalid/receipt"}
        previous = date(2026, 6, 19)
        due = datetime(2026, 6, 20, 3, 0, tzinfo=ZoneInfo("America/Chicago"))
        cases = [("missing_path", shutil.disk_usage), ("zero_capacity", lambda _: (0, 0, 0))]
        for case, disk_usage in cases:
            with self.subTest(case=case):
                root = self.root / case
                self.events.clear()
                self.online = False
                output = StringIO()
                with patch.object(transport, "request", side_effect=self.send), \
                        patch.object(shutil, "disk_usage", side_effect=disk_usage):
                    self.assertEqual(schedule.run(root, previous, ["sh", "-c", "exit 17"], config), 17)
                    self.online = True
                    with redirect_stdout(output):
                        result = schedule.scan(root, config, due, previous, root / "backup-volume")
                self.assertEqual([event["kind"] for event in self.events],
                                 ["job_failed", "job_failed", "missed_run"])
                self.assertEqual(self.events[0], self.events[1])
                self.assertEqual(self.events[2]["run_date"], DAY.isoformat())
                self.assertEqual(json.loads(output.getvalue())["disk_error"], "unavailable")
                self.assertEqual(result, 1)

    def test_later_success_leaves_a_miss_open_until_the_actual_slot_succeeds(self):
        self.online = True
        config = {"url": "https://alerts.example.invalid/receipt"}
        due = datetime(2026, 6, 20, 3, 0, tzinfo=ZoneInfo("America/Chicago"))
        with patch.object(transport, "request", side_effect=self.send), \
                patch.object(shutil, "disk_usage", return_value=(100, 80, 20)):
            schedule.scan(self.root, config, due, DAY)
            schedule.run(self.root, date(2026, 6, 21), ["sh", "-c", "exit 0"], config)
            self.assertEqual([event["kind"] for event in self.events], ["missed_run"])
            schedule.run(self.root, DAY, ["sh", "-c", "exit 0"], config, retry=True)
        self.assertEqual([event["kind"] for event in self.events], ["missed_run", "recovered"])
        self.assertEqual(self.events[1]["resolves"], self.events[0]["id"])
        self.assertEqual(self.events[1]["run_date"], DAY.isoformat())

    def test_failed_child_without_a_normal_exit_keeps_signal_status(self):
        self.online = True
        config = {"url": "https://alerts.example.invalid/receipt"}
        with patch.object(transport, "request", side_effect=self.send):
            self.assertEqual(schedule.run(self.root, DAY, ["sh", "-c", "kill -TERM $$"], config), 143)
        self.assertEqual(self.events[0]["exit_code"], 143)

    def test_templates_have_one_nightly_schedule_and_half_hour_watchdog(self):
        root = Path(schedule.__file__).parent
        plans = [plistlib.loads(file.read_bytes()) for file in root.glob("*.plist")]
        self.assertEqual(len(plans), 2)
        calendars = {plan["ProgramArguments"][3]: plan["StartCalendarInterval"] for plan in plans}
        self.assertEqual(calendars["nightly"], {"Hour": 2, "Minute": 5})
        self.assertEqual(calendars["watchdog"], [{"Minute": 0}, {"Minute": 30}])
        self.assertTrue(all(not plan.get("KeepAlive") and not plan.get("RunAtLoad") for plan in plans))


if __name__ == "__main__":
    unittest.main()
