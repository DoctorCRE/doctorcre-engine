import json
import os
import re
import shutil
import subprocess
import sys
import unittest
from contextlib import redirect_stderr
from datetime import timedelta
from hashlib import sha256
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch

from studio.mail.engine import JobError, Reply
from studio.mail.replay import FIXTURE, Replay, ReplayFailure, pending_sources, route_checkpoint, run_scenario
from studio.mail.router import CODEX_CATALOG, CODEX_ISOLATION, PROMPT, classify, pending_plan, proposed_writes, route, thread_predecessor
from studio.mail.state import key, read, save

from test_runtime import ACCOUNT, CONFIG, DEAL, DRAFT, Engine as TestEngine, NOW, PARTNER, SENDER


RECHECK = "/jobs/router-queue/recheck-filings"
MAIL = Path(__file__).parents[1]
SCRIPTS = MAIL.parents[1] / "scripts"
FAKE_CODEX = f"""#!{sys.executable}
import json, sys
args = sys.argv[1:]
catalog = next(a for a in args if a.startswith("model_catalog_json="))
models = json.loads(open(json.loads(catalog.split("=", 1)[1])).read())["models"]
assert models[0]["slug"] == args[args.index("--model") + 1] and models[0]["shell_type"] == "disabled"
open(args[args.index("--output-last-message") + 1], "w").write(json.dumps({{"slug": models[0]["slug"]}}))
"""


class Engine(TestEngine):
    def __call__(self, method, path, payload=None):
        if path == RECHECK and path not in self.routes:
            return Reply(200, {"examined": 0, "filed": 0, "next": None})
        return super().__call__(method, path, payload)


CLIENT = "00000000-0000-4000-8000-000000000010"
COMPANY = "00000000-0000-4000-8000-000000000011"
STEP = "00000000-0000-4000-8000-000000000020"
OTHER_STEP = "00000000-0000-4000-8000-000000000021"
STEP_TEXT = "Please send the example floor plan before Friday."
QUESTION = "Could you confirm the suite number?"
BODY = f"{STEP_TEXT} {QUESTION}"
REVISION = "a" * 64
HUMAN = {"event": "human", "intent": "other", "proof": {"quote": STEP_TEXT}}
SENT = {"event": "sent", "intent": None, "proof": None}


def utf16(text):
    return len(text.encode("utf-16-le")) // 2


def duty(statement, thing, act="request", date=None, intent=None):
    obligor, beneficiary = ("to", "sender") if act == "request" else ("sender", "to")
    return {"act": act, "speaker": "sender", "obligor": obligor, "beneficiary": beneficiary, "polarity": "affirmed",
            "condition": "unconditional", "statement": {"quote": statement}, "object": {"quote": thing},
            "date": date and {"quote": date}, "draft_intent": intent}
TODAY = NOW.date()


def owned(deal=DEAL, mine=True, parked=False, parties=()):
    return {deal: {"deal_id": deal, "owned_by_mailbox_user": mine, "parked": parked, "party_ids": list(parties)}}


def email(to=(ACCOUNT,), cc=(), sender=None, deal=None, subject="Example floor plan", body=BODY, outgoing=False):
    client = {"address": SENDER, "party_id": CLIENT, "internal": False, "client_party_ids": [COMPANY]}
    recipients = [{"address": a, "kind": "to", "internal": a.endswith("example.test")} for a in to]
    recipients += [{"address": a, "kind": "cc", "internal": a.endswith("example.test")} for a in cc]
    if outgoing:
        sender, recipients = {"address": ACCOUNT, "internal": True}, [{**client, "kind": "to"}]
    return {"activity_id": DRAFT, "happened_at": NOW.isoformat(), "subject": subject, "body": body,
            "sender": sender or client, "recipients": recipients, "deal_id": deal, "outgoing": outgoing,
            "mail_source": {"revision": REVISION, "authored": [{"start": 0, "end": utf16(body)}]}}


STEP_ROW = {"kind": "next_step", "evidence": STEP_TEXT, "confidence": .9, "what": "Send the example floor plan",
            "duty": duty(STEP_TEXT, "the example floor plan", date="Friday")}
REPLY_ROW = {"kind": "reply_draft", "evidence": QUESTION, "confidence": .9, "body": "Suite 200.",
             "duty": duty(QUESTION, "the suite number", intent="answer")}


def writes(mail, deals=None, steps=(), proposals=(STEP_ROW, REPLY_ROW), reconciliations=(), todo_results=(),
           contact_updates=(), offers=(), tour_plans=(), response=None):
    human = {**HUMAN, "proof": {"quote": mail["body"]}}
    output = {"response": response or (SENT if mail.get("outgoing") else human), "proposals": list(proposals),
              "reconciliations": list(reconciliations), "todo_results": list(todo_results),
              "contact_updates": list(contact_updates), "offers": list(offers), "tour_plans": list(tour_plans)}
    return list(proposed_writes(CONFIG, mail, deals or {}, output, open_steps=list(steps)))


def kinds(rows):
    return [body.get("kind") or path.rsplit("/", 1)[1] for path, body in rows]


class ClassifierUsageTests(unittest.TestCase):
    def observations(self, stderr):
        rows = [json.loads(line) for line in stderr.getvalue().splitlines()]
        ids = [row.pop("correlation_id") for row in rows]
        self.assertEqual(len(ids), len(set(ids)))
        for ident in ids:
            self.assertRegex(ident, r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
        for row in rows:
            self.assertGreaterEqual(row.pop("elapsed_ms"), 0)
        return rows

    def expected(self, branch="ordinary", outcome="ok", model="haiku", **counts):
        return {"event": "doc_usage", "job": "mail_routing", "mode": "cli", "branch": branch,
                "provider": "claude", "model": model, "outcome": outcome, "input_tokens": None,
                "cache_read_input_tokens": None, "cache_creation_input_tokens": None,
                "cache_creation_5m_input_tokens": None, "cache_creation_1h_input_tokens": None,
                "output_tokens": None, "reasoning_tokens": None, **counts}

    def test_logs_disjoint_counts_once_and_preserves_zero_and_unknown(self):
        usage = {"input_tokens": 11, "cache_read_input_tokens": 23, "cache_creation_input_tokens": 7,
                 "cache_creation": {"ephemeral_5m_input_tokens": 7, "ephemeral_1h_input_tokens": 0},
                 "output_tokens": 53, "output_tokens_details": {"thinking_tokens": 19},
                 "unexpected": "private-provider-value"}
        zeros = dict.fromkeys(("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens",
                              "output_tokens"), 0)
        cases = [({"usage": usage}, self.expected(input_tokens=11, cache_read_input_tokens=23,
                  cache_creation_input_tokens=7, cache_creation_5m_input_tokens=7, cache_creation_1h_input_tokens=0,
                  output_tokens=53, reasoning_tokens=19)),
                 ({}, self.expected()),
                 ({"usage": None}, self.expected()),
                 ({"usage": {"input_tokens": True, "output_tokens": "private-token-value"}}, self.expected()),
                 ({"usage": {**zeros, "output_tokens_details": {"thinking_tokens": 0}}},
                  self.expected(branch="resolved_filing", **zeros, reasoning_tokens=0))]
        with patch("studio.mail.router.subprocess.run") as call, redirect_stderr(StringIO()) as stderr:
            for envelope, expected in cases:
                mail = email(subject="Private subject marker", body="Private message marker")
                if expected["branch"] == "resolved_filing":
                    mail["link_change_id"] = "private-filing-id"
                output = {"response": HUMAN, "proposals": [], "offers": []}
                call.return_value = SimpleNamespace(stdout=json.dumps({
                    "structured_output": output, "session_id": "private-session-id", **envelope,
                }))
                classify("/private/cli", "haiku", mail, [{"deal_id": DEAL}], [], TODAY)
        self.assertEqual(call.call_count, len(cases))
        self.assertEqual(self.observations(stderr), [expected for _, expected in cases])
        for private in (DRAFT, DEAL, SENDER, "Private subject marker", "Private message marker", "/private/cli",
                        "private-provider-value", "private-token-value", "private-session-id", "private-filing-id"):
            self.assertNotIn(private, stderr.getvalue())

    def test_malformed_output_leaves_no_writes_and_logs_available_usage_once(self):
        queue = "/jobs/router-queue?days=3&limit=200"
        for branch in ("ordinary", "resolved_filing"):
            with self.subTest(branch=branch):
                mail = {**email(deal=DEAL), "mailbox_user": CONFIG.owner, "about": [{"deal_id": DEAL}]}
                page = {"emails": [mail], "open_deals": list(owned().values())}
                raw = "private-broken-json"
                expected = self.expected(outcome="invalid_response", model=None)
                if branch == "resolved_filing":
                    page["reviewed"] = [{**mail, "link_change_id": "private-filing-id"}]
                    raw = json.dumps({"structured_output": {"offers": "private-offer"}, "usage": {"input_tokens": 4}})
                    expected = self.expected(branch=branch, outcome="invalid_response", model=None, input_tokens=4)
                door = Engine(**{queue: page})
                state = {}
                with patch("studio.mail.router.subprocess.run", return_value=SimpleNamespace(stdout=raw)) as call, \
                        redirect_stderr(StringIO()) as stderr:
                    self.assertFalse(route(CONFIG, state, lambda: None, door,
                                           lambda *args: classify("/private/cli", "private@outside.test", *args), NOW))
                call.assert_called_once()
                self.assertEqual([entry for entry in door.calls if entry[0] == "POST"], [])
                self.assertEqual(state["studio_pending"], {})
                self.assertEqual(self.observations(stderr), [expected])
                for private in ("private-broken-json", "private-offer", "private@outside.test", "private-filing-id"):
                    self.assertNotIn(private, stderr.getvalue())

    def test_cli_failures_log_once_without_exposing_errors(self):
        failed = subprocess.CalledProcessError(1, ["/private/cli"], output=json.dumps({
            "is_error": True, "error": "private-provider-error", "usage": {"output_tokens": 0},
        }), stderr="private-stderr")
        broken = subprocess.CalledProcessError(1, ["/private/cli"], output="private-invalid-json")
        timed_out = subprocess.TimeoutExpired(["/private/cli"], 180, stderr=b"private-stderr")
        rejected = SimpleNamespace(stdout=failed.stdout)
        with patch("studio.mail.router.subprocess.run", side_effect=[failed, broken, timed_out, rejected]) as call, \
                redirect_stderr(StringIO()) as stderr:
            for failure in (failed, broken, timed_out):
                with self.assertRaises(type(failure)) as caught:
                    classify("/private/cli", "claude-haiku-example", email(), [], [], TODAY)
                self.assertIs(caught.exception, failure)
            with self.assertRaises(JobError):
                classify("/private/cli", "claude-haiku-example", email(), [], [], TODAY)
        self.assertEqual(call.call_count, 4)
        self.assertEqual(self.observations(stderr), [
            self.expected(outcome="request_failed", model="claude-haiku-example", output_tokens=0),
            self.expected(outcome="request_failed", model="claude-haiku-example"),
            self.expected(outcome="timeout", model="claude-haiku-example"),
            self.expected(outcome="request_failed", model="claude-haiku-example", output_tokens=0),
        ])
        self.assertNotIn("private", stderr.getvalue())

    def test_a_limited_claude_plan_falls_back_to_the_codex_subscription_beside_it(self):
        limited = subprocess.CalledProcessError(1, ["claude"], output=json.dumps({"is_error": True}))
        output = {"response": HUMAN, "proposals": [], "offers": []}
        calls = []

        def run(cmd, **options):
            calls.append((cmd, options))
            if len(calls) == 1:
                raise limited
            answer = Path(cmd[cmd.index("--output-last-message") + 1])
            answer.write_text("```json\n" + json.dumps(output) + "\n```\n")
            return subprocess.CompletedProcess(cmd, 0, "", "")

        with TemporaryDirectory() as directory:
            for name in ("claude", "codex"):
                (Path(directory) / name).touch(mode=0o700)
            with patch.dict(os.environ, {"OPENAI_API_KEY": "private-key", "CODEX_API_KEY": "private-key"}), \
                    patch("studio.mail.router.subprocess.run", side_effect=run), \
                    redirect_stderr(StringIO()) as stderr:
                result = classify(Path(directory) / "claude", "haiku", email(), [{"deal_id": DEAL}], [], TODAY)
        self.assertEqual(result["response"], HUMAN)
        codex, options = calls[1]
        instructions = next(part for part in codex if part.startswith("developer_instructions="))
        model = CODEX_CATALOG["models"][0]["slug"]
        catalog = next(part for part in codex if part.startswith("model_catalog_json="))
        self.assertEqual(codex, [
            str(Path(directory) / "codex"), "exec", "--ephemeral", "--skip-git-repo-check",
            "-c", 'model_provider="openai"', "-c", 'cli_auth_credentials_store="auto"',
            "-c", 'forced_login_method="chatgpt"', "-c", instructions, "-c", 'model_reasoning_effort="low"',
            "--strict-config", "-c", 'approval_policy="never"', "-c", "project_doc_max_bytes=0",
            "-c", "skills.include_instructions=false", "-c", "skills.bundled.enabled=false",
            "-c", "analytics.enabled=false", "-c", 'web_search="disabled"',
            "-c", "tools.experimental_request_user_input.enabled=false",
            "--disable", "goals", "--disable", "image_generation", "--disable", "shell_tool", "--disable", "apps",
            "--disable", "plugins", "--disable", "hooks", "--disable", "plugin_hooks", "--disable", "multi_agent",
            "--disable", "multi_agent_v2", "--disable", "code_mode", "--disable", "code_mode_only",
            "--disable", "view_image", "--disable", "tool_suggest", "--disable", "tool_search", "--disable", "sqlite",
            "-c", catalog, "-c", "mcp_servers={}", "--model", model,
            "--ignore-user-config", "--ignore-rules", "--sandbox", "read-only",
            "--output-last-message", codex[codex.index("--output-last-message") + 1], "-",
        ])
        self.assertNotIn("OPENAI_API_KEY", options["env"])
        self.assertNotIn("CODEX_API_KEY", options["env"])
        self.assertEqual(json.loads(options["input"])["mail"]["subject"], email()["subject"])
        self.assertIn('\\"open_deals\\"', next(part for part in codex if part.startswith("developer_instructions=")))
        self.assertEqual(self.observations(stderr), [
            self.expected(outcome="request_failed"),
            {**self.expected(), "provider": "codex", "model": None},
        ])

    def test_mail_codex_isolation_matches_doc_link(self):
        source = (SCRIPTS / "doc-link-backends.ts").read_text()
        listed = re.search(r"const codexIsolationConfig = \[(.*?)\];", source, re.S)[1]
        literals = [double or single for double, single in re.findall(r"\"([^\"]*)\"|'([^']*)'", listed)]
        self.assertEqual(CODEX_ISOLATION, ("--strict-config", *literals))

    def test_mail_carries_doc_links_verified_codex_catalog(self):
        self.assertEqual(CODEX_CATALOG, json.loads((SCRIPTS / "doc-link-codex-model.json").read_text()))

    def test_codex_fallback_runs_from_the_mail_only_studio_install(self):
        with TemporaryDirectory() as directory:
            runtime = Path(directory) / "runtime"
            (runtime / "studio" / "mail").mkdir(parents=True)
            for source in MAIL.glob("*.py"):
                shutil.copy(source, runtime / "studio" / "mail" / source.name)
            codex = Path(directory) / "codex"
            codex.write_text(FAKE_CODEX)
            codex.chmod(0o700)
            script = ("import json, sys; from studio.mail.router import ask_codex; "
                      "print(json.dumps(ask_codex(sys.argv[1], {}, 'prompt', None, '{}', 'ordinary', lambda o: o)))")
            result = subprocess.run([sys.executable, "-I", "-c", f"import sys; sys.path.insert(0, '.'); {script}",
                                     str(codex)], cwd=runtime, capture_output=True, text=True, timeout=60)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), {"slug": CODEX_CATALOG["models"][0]["slug"]})

    def test_a_catalog_that_gives_codex_tools_keeps_the_mail_with_claude_failure(self):
        limited = subprocess.CalledProcessError(1, ["claude"], output=json.dumps({"is_error": True}))
        catalog = json.loads(json.dumps(CODEX_CATALOG))
        catalog["models"][0]["shell_type"] = "default"
        with TemporaryDirectory() as directory:
            for name in ("claude", "codex"):
                (Path(directory) / name).touch(mode=0o700)
            with patch("studio.mail.router.CODEX_CATALOG", catalog), \
                    patch("studio.mail.router.subprocess.run", side_effect=limited) as run, \
                    redirect_stderr(StringIO()), self.assertRaises(JobError):
                classify(Path(directory) / "claude", "haiku", email(), [{"deal_id": DEAL}], [], TODAY)
        self.assertEqual(run.call_count, 1)

    def test_request_keeps_each_system_and_schema_pair_frozen_and_truncates_at_12001(self):
        variants = [(email(), [], TODAY),
                    (email(to=(ACCOUNT, SENDER), cc=("copied@outside.test",), subject="Other example subject",
                           body="x" * 12000 + "!"), [{"id": STEP, "what": "Send the survey"}], TODAY + timedelta(days=1))]
        frozen = {
            "ordinary": ("e4e24ee7451c2eb181ac69469456fdfc56bfd44edb417cc39938a5bba4ce43a4",
                         "4b12ebb0a6313f40f40a641e2d0ad9c1ec415b8a15b8426abe31dec5f469f00d"),
            "resolved_filing": ("1ccb02fa9e5cbbb59dc1e6d5af28a574bcd40231d6c323290af22d100f22d44c",
                                "9eb7d63342562d33f46d92e88cc0877ba09d67b4b684a9eb02e5c8bf0d4c88b6"),
        }
        response = SimpleNamespace(stdout=json.dumps({
            "structured_output": {"response": HUMAN, "proposals": [], "offers": []},
        }))
        for branch, digests in frozen.items():
            with self.subTest(branch=branch), patch("studio.mail.router.subprocess.run", return_value=response) as call, \
                    redirect_stderr(StringIO()):
                for variant, steps, day in variants:
                    mail = {**variant, "link_change_id": "1"} if branch == "resolved_filing" else variant
                    classify("example-cli", "haiku", mail, list(owned().values()), steps, day)
                    args = call.call_args.args[0]
                    actual = tuple(sha256(args[args.index(flag) + 1].encode()).hexdigest()
                                   for flag in ("--system-prompt", "--json-schema"))
                    self.assertEqual(actual, digests)
                    sent = json.loads(call.call_args.kwargs["input"])
                    shared = (sent if branch == "resolved_filing"
                              else json.loads(args[args.index("--append-system-prompt") + 1]))
                    self.assertEqual(shared["today"], day.isoformat())
                    self.assertEqual(sent["open_steps"], steps)
                    self.assertEqual(sent["mail"]["subject"], mail["subject"])
                    self.assertEqual(sent["mail"]["recipients"], mail["recipients"])
                self.assertEqual(sent["mail"]["body"], "x" * 12000)
                self.assertEqual(sent["mail"]["authored"], [[0, 12000]])
                self.assertTrue(sent["mail"]["truncated"])


def listing(n):
    deal, party, person = (f"00000000-0000-4000-8001-{n:012d}", f"00000000-0000-4000-8002-{n:012d}",
                           f"00000000-0000-4000-8003-{n:012d}")
    address, domain = f"{100 + n} Example Parkway", f"clinic{n}.test"
    participants = [{"party_id": party, "name": f"Sample Clinic {n}", "role": "client", "emails": [], "phones": []},
                    {"party_id": person, "name": f"Pat Example {n}", "role": "client_contact",
                     "emails": [f"pat{n}@{domain}"], "phones": [f"555-01{n:02d}"]},
                    {"party_id": f"00000000-0000-4000-8004-{n:012d}", "name": f"Lee Landlord {n}",
                     "role": "landlord_rep", "emails": [f"lee{n}@owner{n}.test"], "phones": []}]
    todos = [{"todo_key": f"step-{i}", "workflow_id": f"workflow-{n}", "version": 3, "title": f"Example task {i}",
              "detail": "Confirm the example requirement with the client and record the outcome.",
              "skipped": False, "partner_edited": False, "completed": False} for i in range(8)]
    return {"deal_id": deal, "name": f"Sample Clinic {n} Relocation", "phase": "touring", "kind": "lease",
            "client_party_id": party, "client_name": f"Sample Clinic {n}", "property": address,
            "properties": [{"property_id": f"00000000-0000-4000-8005-{n:012d}", "address": address,
                            "name": f"Example Plaza {n}"}],
            "offers": [{"round": 1, "property_id": f"00000000-0000-4000-8005-{n:012d}", "from_party_id": party,
                        "status": "open", "offered_at": None}],
            "tour_plans": [{"planned_on": "2026-12-10", "cancelled_at": None, "completed": False}],
            "city": "Example City", "owner_user_id": "00000000-0000-4000-8006-000000000001",
            "owned_by_mailbox_user": n % 2 == 0, "parked": False, "workflow_todos": todos,
            "party_ids": [party, person], "participants": participants}


DIRECTORY = {"deal_id", "name", "phase", "kind", "client_name", "property", "city", "owned_by_mailbox_user", "parked"}


class ClassifierContextTests(unittest.TestCase):
    deals = [listing(n) for n in range(1, 51)]

    def stranger(self, subject="Example question", body="Is any space open near the river?"):
        sender = {"address": "stranger@outside.test", "internal": False}
        return {**email(subject=subject, body=body), "sender": sender}

    def request(self, mail, deals=None, steps=()):
        response = SimpleNamespace(stdout=json.dumps({
            "structured_output": {"response": HUMAN, "proposals": [], "offers": []},
        }))
        with patch("studio.mail.router.subprocess.run", return_value=response) as call, redirect_stderr(StringIO()):
            classify("example-cli", "haiku", mail, self.deals if deals is None else deals, list(steps), TODAY)
        args = call.call_args.args[0]
        return args[args.index("--system-prompt"):], call.call_args.kwargs["input"]

    def sent(self, mail, deals=None, steps=()):
        return self.request(mail, deals, steps)[1]

    def shared(self, mail):
        system = self.request(mail)[0]
        return json.loads(system[system.index("--append-system-prompt") + 1])

    def candidates(self, mail):
        return [deal["deal_id"] for deal in json.loads(self.sent(mail))["candidate_deals"]]

    def test_shared_context_is_one_byte_identical_system_block_across_a_run(self):
        first_system, first = self.request(email())
        second_system, second = self.request(self.stranger(), deals=self.deals[::-1],
                                             steps=[{"id": STEP, "what": "Send the survey"}])
        self.assertEqual(first_system, second_system)
        self.assertEqual(first_system[::2], ["--system-prompt", "--append-system-prompt"])
        self.assertEqual(first_system[1], PROMPT)
        self.assertNotIn(SENDER, first_system[3])
        shared = json.loads(first_system[3])
        self.assertEqual(list(shared), ["today", "open_deals"])
        self.assertEqual(shared["today"], TODAY.isoformat())
        self.assertEqual([row["deal_id"] for row in shared["open_deals"]], sorted(deal["deal_id"] for deal in self.deals))
        self.assertTrue(all(set(row) == DIRECTORY for row in shared["open_deals"]))
        for stdin in (first, second):
            self.assertEqual(list(json.loads(stdin)), ["candidate_deals", "open_steps", "mail"])
            self.assertNotIn('"open_deals"', stdin)

    def test_only_candidate_deals_carry_full_records(self):
        by_party, by_address, by_thread, by_name, by_property, filed = (self.deals[n] for n in (3, 8, 13, 21, 34, 44))
        sender = {"address": f"pat9@clinic9.test", "internal": False}
        mail = {**email(deal=filed["deal_id"], subject="Sample Clinic 22 Relocation update",
                        body="We toured 135 example parkway on Monday."),
                "sender": sender, "thread": [{"deal_id": by_thread["deal_id"]}]}
        mail["recipients"].append({"address": "x@outside.test", "party_id": by_party["party_ids"][1],
                                   "internal": False, "kind": "cc"})
        sent = json.loads(self.sent(mail))
        expected = {deal["deal_id"]: deal for deal in (by_party, by_address, by_thread, by_name, by_property, filed)}
        self.assertEqual({deal["deal_id"]: deal for deal in sent["candidate_deals"]}, expected)
        self.assertEqual(len(self.shared(mail)["open_deals"]), 50)
        self.assertEqual(self.candidates(email(subject="Sample Clinic 2 lease", body="Example Plaza 3 is ready.")),
                         [self.deals[1]["deal_id"], self.deals[2]["deal_id"]])
        crowded = email(deal=filed["deal_id"], body=" ".join(f"Sample Clinic {n}." for n in range(1, 11)))
        self.assertEqual(self.candidates(crowded), [filed["deal_id"], *(deal["deal_id"] for deal in self.deals[:7])])

    def test_the_cap_keeps_the_filing_and_engine_choice_order_ahead_of_looser_ties(self):
        practice = self.deals[:12]
        thread = [{"deal_id": deal["deal_id"]} for deal in practice[:9]]
        sender = {"address": "pat1@clinic1.test", "party_id": practice[0]["party_ids"][1], "internal": False,
                  "client_party_ids": [deal["client_party_id"] for deal in practice[:9]]}
        best, runner_up = practice[11], practice[10]
        suggested = {**self.stranger(), "sender": sender, "thread": thread,
                     "filing_choices": [{"kind": "deal", "id": best["deal_id"], "passage": "street address"},
                                        {"kind": "new_deal", "id": None, "passage": "new"},
                                        {"kind": "deal", "id": runner_up["deal_id"], "passage": "domain"}]}
        self.assertEqual(self.candidates(suggested), [best["deal_id"], runner_up["deal_id"],
                                                      *(deal["deal_id"] for deal in practice[:6])])
        filed = {**suggested, "deal_id": runner_up["deal_id"]}
        self.assertEqual(self.candidates(filed), [runner_up["deal_id"], best["deal_id"],
                                                  *(deal["deal_id"] for deal in practice[:6])])
        threaded = {**self.stranger(), "sender": sender, "thread": thread, "deal_id": best["deal_id"]}
        self.assertEqual(self.candidates(threaded), [best["deal_id"], *(deal["deal_id"] for deal in practice[:7])])
        linked = {**self.stranger(body=" ".join(f"Sample Clinic {n}." for n in range(1, 9))),
                  "thread": [{"deal_id": self.deals[20]["deal_id"]}]}
        self.assertEqual(self.candidates(linked), [self.deals[20]["deal_id"], *(deal["deal_id"] for deal in practice[:7])])

    def test_unexpected_sender_sees_every_open_deal_by_name_client_and_address(self):
        mail = self.stranger(body="Does Sample Clinic 17 still need space?")
        sent = json.loads(self.sent(mail))
        self.assertEqual([deal["deal_id"] for deal in sent["candidate_deals"]], [self.deals[16]["deal_id"]])
        self.assertEqual(self.candidates(self.stranger()), [])
        for deal, row in zip(self.deals, self.shared(mail)["open_deals"]):
            self.assertEqual((row["deal_id"], row["name"], row["client_name"], row["property"]),
                             (deal["deal_id"], deal["name"], deal["client_name"], deal["property"]))

    def test_directory_cuts_a_fifty_deal_request_by_most_of_its_size(self):
        mail = self.stranger(body="Does Sample Clinic 17 still need space?")
        legacy = json.dumps({"today": TODAY.isoformat(), "mail": mail, "open_deals": self.deals, "open_steps": []})
        system, stdin = self.request(mail)
        self.assertLess(len(system[3]) + len(stdin), len(legacy) * .3)

    def test_resolved_filing_sends_only_its_deal(self):
        target = self.deals[4]
        mail = {**email(deal=target["deal_id"]), "mailbox_user": CONFIG.owner, "about": [{"deal_id": target["deal_id"]}]}
        page = {"emails": [mail], "open_deals": self.deals, "reviewed": [{**mail, "link_change_id": "1"}],
                "open_steps": [{"id": STEP, "deal_id": target["deal_id"], "what": "Send the survey"}]}
        response = SimpleNamespace(stdout=json.dumps({"structured_output": {"offers": []}}))
        with patch("studio.mail.router.subprocess.run", return_value=response) as call, redirect_stderr(StringIO()):
            route(CONFIG, {}, lambda: None, Engine(**{"/jobs/router-queue?days=3&limit=200": page}),
                  lambda *args: classify("example-cli", "haiku", *args), NOW)
        sent = json.loads(call.call_args_list[0].kwargs["input"])
        self.assertNotIn("--append-system-prompt", call.call_args_list[0].args[0])
        self.assertEqual(list(sent), ["today", "candidate_deals", "open_steps", "mail"])
        self.assertEqual(sent["candidate_deals"], [{k: target[k] for k in ("deal_id", "name", "properties",
                                                                          "participants")}])
        self.assertEqual(sent["open_steps"], [])

    def test_classifier_disables_claude_auto_memory_in_subprocess_env(self):
        response = SimpleNamespace(stdout=json.dumps({
            "structured_output": {"response": HUMAN, "proposals": [], "offers": []},
        }))
        base_env = {k: v for k, v in os.environ.items() if k != "CLAUDE_CODE_DISABLE_AUTO_MEMORY"}
        for parent_env in (base_env, {**base_env, "CLAUDE_CODE_DISABLE_AUTO_MEMORY": "0"}):
            with self.subTest(parent_value=parent_env.get("CLAUDE_CODE_DISABLE_AUTO_MEMORY")), \
                    patch.dict("studio.mail.router.os.environ", parent_env, clear=True), \
                    patch("studio.mail.router.subprocess.run", return_value=response) as call, \
                    redirect_stderr(StringIO()):
                classify("example-cli", "haiku", email(), [], [], TODAY)
                self.assertEqual(call.call_args.kwargs["env"].get("CLAUDE_CODE_DISABLE_AUTO_MEMORY"), "1")


class FiledIntroductionTests(unittest.TestCase):
    def routed_writes(self, body, *, filed=True, authored=None, lender_name="Avery Reed", evidence=None):
        mail = {**email(body=body), "mailbox_user": CONFIG.owner,
                "about": [{"deal_id": DEAL}] if filed else []}
        mail["recipients"].append({"name": lender_name, "address": "lender@outside.test", "kind": "cc"})
        if authored is not None:
            mail["mail_source"]["authored"] = authored
        if evidence is not None:
            mail["mail_source"]["authored"] = None
            mail["introduction_authored"] = evidence
        door = Engine(**{
            "/jobs/router-queue?days=3&limit=200": {"emails": [mail], "open_deals": []},
            "/jobs/mail-introductions": {"found": True},
        })
        self.assertTrue(route(CONFIG, {}, lambda: None, door, lambda *_: {"proposals": []}, NOW))
        return [request for method, path, request in door.calls if method == "POST" and path == "/jobs/mail-introductions"]

    def test_files_the_exact_authored_introduction_from_an_already_filed_message(self):
        for quote in ("Looping in my lender  Avery Reed.", "I’m connecting you with Avery Reed."):
            with self.subTest(quote=quote):
                before = "Hi! 👋\n"
                request, = self.routed_writes(f"{before}{quote} Please compare notes.")
                self.assertEqual(request["activity_id"], DRAFT)
                self.assertEqual(request["revision"], REVISION)
                self.assertEqual((request["start"], request["end"]), (utf16(before), utf16(before + quote)))
                end = utf16(before + quote)
                self.assertEqual(self.routed_writes(before + quote, evidence=[{"start": 0, "end": end}]), [request])

    def test_cc_names_subjects_quoted_history_and_future_plans_do_not_suggest_introductions(self):
        quote = "Looping in my lender Avery Reed."
        for body in ("Avery Reed.", "Avery Reed has the drawings.", "I will be looping in Avery Reed.",
                     "Looping in Avery Reed tomorrow.", "Connecting you with Avery Reed?",
                     "Looping in Avery Reed and someone else."):
            with self.subTest(body=body):
                self.assertEqual(self.routed_writes(body), [])
        self.assertEqual(self.routed_writes(quote, filed=False), [])
        self.assertEqual(self.routed_writes(quote, lender_name="Avery Reeder"), [])
        self.assertEqual(self.routed_writes(f"Earlier mail below.\n{quote}", authored=[{"start": 0, "end": 19}]), [])
        self.assertEqual(self.routed_writes(f"Earlier mail below.\n{quote}", authored=[], evidence=[{"start": 0, "end": 19}]), [])


class AdmissionTests(unittest.TestCase):
    def test_router_asks_for_terse_proposals_and_verbatim_evidence(self):
        self.assertIn("Use the fewest possible words in next_step and email_lead what,", PROMPT)
        self.assertIn("reply_draft body, and cancellation reason.", PROMPT)
        self.assertIn("Drop implied filler grammar.", PROMPT)
        self.assertIn("Keep every concrete fact", PROMPT)
        self.assertIn("amounts, dates, properties, blockers, and who has the ball", PROMPT)
        self.assertIn("Keep evidence verbatim from the message body.", PROMPT)
        self.assertIn("Quote its evidence verbatim from the subject or body.", PROMPT)

    def test_owned_deal_addressed_to_the_partner_earns_a_step_and_reply(self):
        self.assertEqual(kinds(writes(email(deal=DEAL), owned())), ["next_step", "reply-drafts"])

    def test_ambiguous_mail_keeps_evidence_work_but_never_proposes_an_action(self):
        mail = {**email(), "several_deals": True}
        self.assertEqual(writes(mail, owned()), [])

    def test_confirm_filing_before_checking_guidance_even_if_the_model_returned_a_reply_first(self):
        queue = "/jobs/router-queue?days=3&limit=200"
        mail = {**email(), "mailbox_user": CONFIG.owner}
        for reply in (Reply(200, {"about": [{"deal_id": DEAL}]}), Reply(409)):
            door = Engine(**{queue: {"emails": [mail], "open_deals": list(owned().values())},
                             ABOUT_PATH: lambda _: reply, "/jobs/reply-drafts": {}})
            self.assertTrue(route(CONFIG, {}, lambda: None, door,
                                  lambda *_: {"response": HUMAN, "proposals": [REPLY_ROW, FILE_ROW]}, NOW))
            expected = [queue, ABOUT_PATH] + (["/jobs/reply-drafts"] if reply.ok else [])
            self.assertEqual([path for _, path, _ in door.calls], expected)

    def test_retry_on_a_changed_email_does_not_post_obsolete_drafts_or_steps(self):
        queue = "/jobs/router-queue?days=3&limit=200"
        mail = {**email(deal=DEAL), "mailbox_user": CONFIG.owner, "about": [{"deal_id": DEAL}]}
        state = {"studio_pending": {DRAFT: writes(mail, owned())}}
        mail["body"] = "This request has been withdrawn."
        door = Engine(**{queue: {"emails": [mail], "open_deals": list(owned().values())}})
        self.assertTrue(route(CONFIG, state, lambda: None, door, self.fail, NOW))
        self.assertEqual([path for _, path, _ in door.calls], [queue])

    def test_copied_partner_on_a_broadcast_gets_neither_step_nor_reply(self):
        for mail in (email(to=("agent@outside.test", "other@outside.test"), cc=(ACCOUNT,), deal=DEAL),
                     email(to=(PARTNER,), cc=(ACCOUNT,), deal=DEAL),
                     email(to=(ACCOUNT, PARTNER), sender={"address": PARTNER, "internal": True}, deal=DEAL)):
            self.assertEqual(writes(mail, owned()), [])

    def test_the_other_partner_writing_only_to_this_partner_still_counts(self):
        mail = email(sender={"address": PARTNER, "internal": True}, deal=DEAL)
        self.assertEqual(kinds(writes(mail, owned())), ["next_step", "reply-drafts"])

    def test_parked_or_other_partners_deals_get_no_step(self):
        for deals, mail in ((owned(parked=True), email(deal=DEAL)), ({}, email(deal=DEAL))):
            self.assertEqual(kinds(writes(mail, deals)), ["reply-drafts"])
        # Two direct recipients leave the owner of a request unproven, so neither is proposed.
        self.assertEqual(writes(email(to=(ACCOUNT, "other@outside.test"), deal=DEAL), owned(mine=False)), [])
        self.assertEqual(kinds(writes(email(deal=DEAL), owned(mine=False))), ["next_step", "reply-drafts"])

    def test_a_client_served_only_by_the_other_partner_gets_no_party_step(self):
        theirs = owned(mine=False, parties=[COMPANY])
        self.assertEqual(kinds(writes(email(), theirs)), ["reply-drafts"])
        self.assertEqual(kinds(writes(email(), {**theirs, **owned(deal=STEP, parked=True, parties=[CLIENT])})),
                         ["reply-drafts"])
        both = {**theirs, **owned(deal=STEP, parties=[CLIENT])}
        self.assertEqual(kinds(writes(email(), both)), ["next_step", "reply-drafts"])

    def test_an_open_step_on_the_same_record_blocks_another(self):
        steps = [{"id": STEP, "deal_id": DEAL, "party_id": None, "what": "Send the lease"}]
        self.assertEqual(kinds(writes(email(deal=DEAL), owned(), steps)), ["reply-drafts"])
        party_steps = [{"id": STEP, "deal_id": None, "party_id": CLIENT, "what": "Send the survey"}]
        self.assertEqual(kinds(writes(email(), {}, party_steps)), ["reply-drafts"])

    def test_a_title_beginning_respond_keeps_concrete_work(self):
        row = {**STEP_ROW, "what": "Respond with the revised plan"}
        self.assertEqual(kinds(writes(email(deal=DEAL), owned(), proposals=[row])), ["next_step"])


class MailboxDraftTests(unittest.TestCase):
    def setUp(self):
        self.partner = SimpleNamespace(**{**vars(CONFIG), "owner": "dell", "account": PARTNER, "partner_cc": ACCOUNT})

    def posted(self, config, mail):
        door = Engine(**{
            "/jobs/router-queue?days=3&limit=200": {
                "emails": [{**mail, "mailbox_user": config.owner, "deals": [{"deal_id": DEAL}]}],
                "open_deals": list(owned(mine=config.owner == CONFIG.owner).values()),
            },
            "/jobs/proposals": {},
            "/jobs/reply-drafts": {},
        })
        question = mail["body"]
        output = {"response": {**HUMAN, "proof": {"quote": question}}, "proposals": [
            {**REPLY_ROW, "evidence": question, "duty": duty(question, "the Friday property tour", intent="answer")},
            {"kind": "phase_move", "evidence": question, "confidence": .9},
        ]}
        self.assertTrue(route(config, {}, lambda: None, door, lambda *_: output, NOW))
        return {path: request["idempotency_key"] for method, path, request in door.calls if method == "POST"}

    def test_shared_mail_keeps_one_phase_key_and_drafts_for_neither_direct_recipient(self):
        mail = email(to=(ACCOUNT, PARTNER), body="Could you confirm the Friday property tour?")
        first = self.posted(CONFIG, mail)
        second = self.posted(self.partner, mail)
        self.assertEqual(self.posted(CONFIG, mail), first)
        shared_key = key("studio-mail-router", DRAFT, "phase_move", DEAL)
        self.assertEqual(first, {"/jobs/proposals": shared_key})
        self.assertEqual(second, {"/jobs/proposals": shared_key})

    def test_shared_mail_has_no_draft_for_a_copied_partner(self):
        mail = email(to=(ACCOUNT,), cc=(PARTNER,), body="Could you confirm the Friday property tour?")
        self.assertEqual(self.posted(CONFIG, mail)["/jobs/reply-drafts"],
                         key("studio-mail-router-v2", CONFIG.owner, DRAFT, "reply_draft", REVISION, ""))
        self.assertNotIn("/jobs/reply-drafts", self.posted(self.partner, mail))


FILE_ROW = {"kind": "file_to_deal", "deal_id": DEAL, "confidence": .85, "evidence": BODY}
TODO_ROW = {"todo_key": "market_survey", "completed": True, "result_summary": "Survey sent",
            "result_detail": "Sent the example market survey.", "evidence": "Market survey sent", "confidence": .8}
ABOUT_PATH = f"/jobs/activities/{DRAFT}/about"
RESULT_PATH = f"/jobs/deals/{DEAL}/workflow/todos/market_survey/result"


class DealFilingTests(unittest.TestCase):
    def test_repeat_counterparties_do_not_block_direct_or_resumed_filing(self):
        for role in ("lender", "attorney", "listing_agent", "landlord_rep", "vendor"):
            with self.subTest(role=role):
                mail = {**email(), "mailbox_user": CONFIG.owner}
                deals = {**owned(parties=[CLIENT]), **owned(deal=STEP, parties=[CLIENT])}
                for deal in deals.values():
                    deal["participants"] = [{"party_id": CLIENT, "role": role}]
                queue = {"emails": [mail], "open_deals": list(deals.values())}
                door = Engine(**{"/jobs/router-queue?days=3&limit=200": queue, ABOUT_PATH: lambda _: Reply(503)})
                state = {}
                self.assertFalse(route(CONFIG, state, lambda: None, door, lambda *_: {"proposals": [FILE_ROW]}, NOW))
                door.routes[ABOUT_PATH] = {"about": [{"deal_id": DEAL}]}
                self.assertTrue(route(CONFIG, state, lambda: None, door, self.fail, NOW))
                posts = [payload for _, path, payload in door.calls if path == ABOUT_PATH]
                self.assertEqual(len(posts), 2)
                self.assertEqual(posts[0], posts[1])
                deals[STEP]["participants"].append({"party_id": CLIENT, "role": "client_contact"})
                self.assertEqual(kinds(writes(mail, deals, proposals=[FILE_ROW])), ["file_to_deal"])

    def test_recheck_pages_before_dedup_and_reuses_only_the_uncertain_key(self):
        queue = "/jobs/router-queue?days=3&limit=200"
        answers = iter([Reply(503), Reply(200, {"examined":50,"filed":0,"next":STEP}),
                        Reply(200, {"examined":1,"filed":1,"next":None})])
        door = Engine(**{queue: {"emails": [], "open_deals":[]}, RECHECK: lambda _: next(answers)})
        self.assertTrue(route(CONFIG, {}, lambda: None, door, self.fail, NOW))
        self.assertEqual([path for _,path,_ in door.calls], [RECHECK, RECHECK, RECHECK, queue])
        first, retry, following, _ = [payload for _,_,payload in door.calls]
        self.assertEqual(first, retry)
        self.assertEqual(following["after"], STEP)
        self.assertNotEqual(first["idempotency_key"], following["idempotency_key"])

    def test_proposal_and_direct_filing_thresholds(self):
        for score, expected in ((.59, []), (.60, ["file_to_deal"]), (.849, ["file_to_deal"]), (.85, ["about"])):
            with self.subTest(score=score):
                rows = writes(email(), owned(parties=[CLIENT]), proposals=[{**FILE_ROW, "confidence": score}])
                self.assertEqual(kinds(rows), expected)

    def test_clear_match_files_directly_and_lower_confidence_stays_a_proposal(self):
        mail = email()
        deals = {**owned(parties=[CLIENT]), **owned(deal=STEP, parties=[OTHER_STEP])}
        [(path, request)] = writes(mail, deals, proposals=[FILE_ROW])
        self.assertEqual(path, ABOUT_PATH)
        self.assertEqual(request["about"], [{"deal_id": DEAL}])
        self.assertEqual(writes(mail, deals, proposals=[FILE_ROW]), [(path, request)])
        for confidence in (.60, .849):
            [(path, request)] = writes(mail, owned(), proposals=[{**FILE_ROW, "confidence": confidence}])
            self.assertEqual((path, request["kind"], request["deal_id"]), ("/jobs/proposals", "file_to_deal", DEAL))

    def test_filing_refuses_suppressed_ambiguous_or_unsupported_matches(self):
        for mail in ({**email(), "several_deals": True}, {**email(), "suppressed_deal_ids": [DEAL]}):
            self.assertEqual(writes(mail, owned(), proposals=[FILE_ROW]), [])
        self.assertEqual(writes(email(), owned(), proposals=[{**FILE_ROW, "deal_id": STEP}]), [])
        self.assertEqual(writes(email(), owned(), proposals=[{**FILE_ROW, "evidence": "Unsupported reason"}]), [])

    def test_clear_match_stays_a_proposal_when_another_open_deal_serves_a_participant(self):
        mail = email(subject=TODO_ROW["evidence"])
        mail["recipients"].append({"address": "guest@example.net", "kind": "cc",
                                   "party_id": STEP, "client_party_ids": [OTHER_STEP]})
        target = owned(parties=[CLIENT])
        target[DEAL]["workflow_todos"] = [{"todo_key": TODO_ROW["todo_key"]}]
        for party in (CLIENT, COMPANY, STEP, OTHER_STEP):
            with self.subTest(party=party):
                deals = {**target, **owned(deal="00000000-0000-4000-8000-000000000099", parties=[party])}
                deals["00000000-0000-4000-8000-000000000099"]["client_party_id"] = party
                rows = writes(mail, deals, proposals=[{**FILE_ROW, "confidence": .99}], todo_results=[TODO_ROW])
                self.assertEqual([path for path, _ in rows], ["/jobs/proposals"])
                self.assertEqual((rows[0][1]["kind"], rows[0][1]["deal_id"]), ("file_to_deal", DEAL))

    def test_conversation_inherits_with_added_participants_unless_they_represent_a_competing_client(self):
        prior = {**email(), "activity_id": OTHER_STEP, "deal_id": DEAL, "conversation_id": "example-thread",
                 "happened_at": "2026-12-01T15:00:00+00:00"}
        guest = {"address": "guest@example.net", "party_id": STEP, "client_party_ids": [], "kind": "cc"}
        mail = {**email(), "conversation_id": "example-thread", "thread": [prior]}
        mail["recipients"].append(guest)
        competing = {**owned(), **owned(deal=CLIENT, parties=[STEP])}
        competing[CLIENT]["participants"] = [{"party_id": STEP, "role": "attorney"}]
        self.assertEqual(thread_predecessor(mail, competing), prior)
        competing[CLIENT]["participants"] = [{"party_id": COMPANY, "role": "client"}]
        guest["client_party_ids"] = [COMPANY]
        self.assertIsNone(thread_predecessor(mail, competing))
        competing[CLIENT]["participants"] = [{"party_id": STEP, "role": "client"}]
        guest["client_party_ids"] = []
        self.assertIsNone(thread_predecessor(mail, competing))
        self.assertIsNone(thread_predecessor({**mail, "conversation_id": None,
            "thread": [{**prior, "conversation_id": None}]}, owned()))


SITE = "Example Smiles would also like a third location at 300 Cedar Road next spring."
THIRD_SITE_BODY = f"Thanks for the update on 12 Elm St. {SITE}"
SITE_CHOICES = [
    {"kind": "deal", "id": DEAL, "name": "Example Smiles - Elm Street", "passage": "Thanks for the update on 12 Elm St.", "score": 3},
    {"kind": "new_engagement", "id": None, "name": "300 Cedar Road", "passage": SITE, "score": 2},
]


class NewEngagementTests(unittest.TestCase):
    def third_site(self, **fields):
        return {**email(body=THIRD_SITE_BODY), "filing_choices": SITE_CHOICES, "filing_review": True, **fields}

    def test_a_clear_deal_match_with_a_new_site_goes_to_review_with_the_exact_passage(self):
        row = {**FILE_ROW, "confidence": .99, "evidence": THIRD_SITE_BODY}
        rows = writes(self.third_site(), owned(parties=[CLIENT]), proposals=[row])
        self.assertEqual([(path, body["kind"], body.get("deal_id"), body["evidence"]) for path, body in rows],
                         [("/jobs/proposals", "file_to_deal", DEAL, THIRD_SITE_BODY),
                          ("/jobs/proposals", "possible_new_deal", None, SITE)])

    def test_the_same_deal_match_without_competing_choices_still_files_directly(self):
        mail = self.third_site(filing_choices=SITE_CHOICES[:1], filing_review=False)
        [(path, _)] = writes(mail, owned(parties=[CLIENT]), proposals=[{**FILE_ROW, "evidence": THIRD_SITE_BODY}])
        self.assertEqual(path, ABOUT_PATH)

    def test_a_different_unique_choice_blocks_the_model_target(self):
        mail = self.third_site(filing_choices=[{**SITE_CHOICES[0], "id": STEP}], filing_review=False)
        rows = writes(mail, owned(), proposals=[{**FILE_ROW, "evidence": THIRD_SITE_BODY}])
        self.assertEqual(kinds(rows), ["file_to_deal"])

    def test_two_competing_deals_never_file_directly(self):
        choices = [SITE_CHOICES[0], {**SITE_CHOICES[0], "id": STEP, "score": 3}]
        rows = writes(self.third_site(filing_choices=choices), owned(parties=[CLIENT]),
                      proposals=[{**FILE_ROW, "confidence": .99, "evidence": THIRD_SITE_BODY}])
        self.assertEqual([path for path, _ in rows], ["/jobs/proposals"])

    def test_the_new_engagement_replays_with_one_key_per_passage(self):
        first = writes(self.third_site(), {}, proposals=[])
        self.assertEqual(first, writes(self.third_site(), {}, proposals=[]))
        [(_, request)] = first
        other = SITE.replace("300 Cedar Road", "9 Birch Road")
        [(_, changed)] = writes(self.third_site(filing_choices=[{**SITE_CHOICES[1], "passage": other}],
                                                body=other), {}, proposals=[])
        self.assertNotEqual(request["idempotency_key"], changed["idempotency_key"])

    def test_a_replay_after_lost_state_posts_the_same_prospect_request(self):
        queue = "/jobs/router-queue?days=3&limit=200"
        mail = {**self.third_site(), "mailbox_user": CONFIG.owner}
        posted = []
        for _ in range(2):
            door = Engine(**{queue: {"emails": [mail], "open_deals": list(owned().values())},
                             "/jobs/proposals": lambda payload: Reply(200, {})})
            self.assertTrue(route(CONFIG, {}, lambda: None, door, lambda *_: {"response": HUMAN, "proposals": []}, NOW))
            posted.append([payload for _, path, payload in door.calls if path == "/jobs/proposals"])
        self.assertEqual(len(posted[0]), 1)
        self.assertEqual(posted[0], posted[1])

    def test_a_model_suggested_new_deal_is_not_duplicated(self):
        row = {"kind": "possible_new_deal", "evidence": SITE, "confidence": .9}
        rows = writes(self.third_site(), {}, proposals=[row])
        self.assertEqual(kinds(rows), ["possible_new_deal"])

    def test_sent_mail_and_filed_mail_offer_no_new_engagement(self):
        for fields in ({"outgoing": True}, {"deal_id": DEAL}, {"several_deals": True}, {"lead_source": True}):
            with self.subTest(fields=fields):
                self.assertEqual(writes(self.third_site(**fields), owned(), proposals=[]), [])

    def test_a_routine_email_with_no_site_files_nothing_and_proposes_no_new_deal(self):
        mail = {**email(), "filing_choices": [], "filing_review": False}
        self.assertEqual(writes(mail, owned(parties=[CLIENT]), proposals=[]), [])

    def test_a_clear_single_deal_email_that_omits_its_address_still_files_directly(self):
        mail = {**email(), "filing_choices": [], "filing_review": False}
        [(path, request)] = writes(mail, owned(parties=[CLIENT]), proposals=[FILE_ROW])
        self.assertEqual((path, request["about"]), (ABOUT_PATH, [{"deal_id": DEAL}]))

    def test_a_rechecked_email_offers_no_new_engagement(self):
        output = {"proposals": [], "reconciliations": [], "todo_results": []}
        mail = self.third_site()
        self.assertEqual(len(list(proposed_writes(CONFIG, mail, {}, output))), 1)
        self.assertEqual(list(proposed_writes(CONFIG, mail, {}, output, recheck=True)), [])

    def test_a_reply_in_a_deal_conversation_that_raises_a_competing_site_is_never_filed_by_thread(self):
        prior = {**email(), "activity_id": OTHER_STEP, "deal_id": DEAL, "conversation_id": "example-thread",
                 "happened_at": "2026-12-01T15:00:00+00:00"}
        for review, expected in ((False, [ABOUT_PATH]), (True, [])):
            with self.subTest(filing_review=review):
                mail = {**self.third_site(filing_review=review), "mailbox_user": CONFIG.owner,
                        "conversation_id": "example-thread", "thread": [prior]}
                door = Engine(**{"/jobs/router-queue?days=3&limit=200": {
                    "emails": [mail], "open_deals": list(owned().values())},
                    ABOUT_PATH: {"about": [{"deal_id": DEAL}]}, "/jobs/proposals": {}})
                self.assertTrue(route(CONFIG, {}, lambda: None, door, lambda *_: {"response": HUMAN, "proposals": []}, NOW))
                self.assertEqual([path for _, path, _ in door.calls if path == ABOUT_PATH], expected)

    def test_a_partner_copied_without_a_to_line_gets_no_reply_or_step(self):
        mail = email(to=(), cc=(ACCOUNT,), deal=DEAL)
        self.assertEqual(writes(mail, owned()), [])

    def test_thread_siblings_stay_separate_when_the_thread_names_two_deals(self):
        prior = {**email(), "activity_id": OTHER_STEP, "deal_id": DEAL, "conversation_id": "example-thread",
                 "happened_at": "2026-12-01T15:00:00+00:00"}
        elsewhere = {**prior, "activity_id": STEP, "deal_id": CLIENT}
        mail = {**email(), "conversation_id": "example-thread", "thread": [prior, elsewhere]}
        deals = {**owned(), **owned(deal=CLIENT)}
        self.assertIsNone(thread_predecessor(mail, deals))
        self.assertEqual(thread_predecessor({**mail, "thread": [prior]}, deals), prior)


class WorkflowResultTests(unittest.TestCase):
    def setUp(self):
        self.deals = owned(mine=False)
        self.deals[DEAL]["workflow_todos"] = [
            {"todo_key": "market_survey", "skipped": False, "partner_edited": False, "workflow_id": STEP, "version": 3},
            {"todo_key": "requirements", "skipped": True, "partner_edited": False},
            {"todo_key": "representation", "skipped": False, "partner_edited": True},
        ]

    def test_copied_mail_updates_the_other_partners_deal_on_the_email_chicago_date(self):
        mail = {**email(to=(PARTNER,), cc=(ACCOUNT,), deal=DEAL, subject=TODO_ROW["evidence"]),
                "happened_at": "2026-12-02T03:05:00+00:00"}
        [(path, request)] = writes(mail, self.deals, todo_results=[TODO_ROW])
        self.assertEqual(path, RESULT_PATH)
        self.assertEqual(request, {"idempotency_key": request["idempotency_key"], "result_summary": "Survey sent",
                                   "result_detail": "Sent the example market survey.", "completed": True,
                                   "activity_id": DRAFT, "evidence": TODO_ROW["evidence"], "workflow_id": STEP,
                                   "version": 3, "completed_on": "2026-12-01"})
        self.assertEqual(writes(mail, self.deals, todo_results=[TODO_ROW]), [(path, request)])

    def test_results_require_a_filed_deal_applicable_unprotected_task_and_verbatim_evidence(self):
        mail = email(deal=DEAL, body=TODO_ROW["evidence"])
        for fields in ({"todo_key": "requirements"}, {"todo_key": "representation"}, {"todo_key": "missing"},
                       {"confidence": .79}, {"evidence": "Invented evidence"}, {"evidence": "Survey"},
                       {"result_summary": " "}, {"result_detail": ""}):
            with self.subTest(fields=fields):
                self.assertEqual(writes(mail, self.deals, proposals=[], todo_results=[{**TODO_ROW, **fields}]), [])
        self.assertEqual(writes({**mail, "deal_id": None}, self.deals, proposals=[], todo_results=[TODO_ROW]), [])
        [(path, request)] = writes(mail, self.deals, proposals=[], todo_results=[{**TODO_ROW, "completed": False}])
        self.assertEqual(path, RESULT_PATH)
        self.assertFalse(request["completed"])
        self.assertNotIn("completed_on", request)

    def test_result_posts_only_after_engine_confirms_the_filing(self):
        mail = {**email(subject=TODO_ROW["evidence"]), "mailbox_user": CONFIG.owner}
        for filing in (Reply(200, {"about": [{"deal_id": DEAL}]}), Reply(200, {"about": []}), Reply(409)):
            with self.subTest(filing=filing):
                door = Engine(**{"/jobs/router-queue?days=3&limit=200": {
                    "emails": [mail], "open_deals": list(self.deals.values())},
                    ABOUT_PATH: lambda _: filing, RESULT_PATH: {}})
                self.assertTrue(route(CONFIG, {}, lambda: None, door,
                                      lambda *_: {"response": HUMAN, "proposals": [FILE_ROW], "todo_results": [TODO_ROW]}, NOW))
                expected = [ABOUT_PATH, RESULT_PATH] if filing.body.get("about") else [ABOUT_PATH]
                self.assertEqual([path for _, path, _ in door.calls][1:], expected)

    def test_retry_uses_the_saved_result_plan_after_a_lost_filing_receipt(self):
        queue = "/jobs/router-queue?days=3&limit=200"
        mail = {**email(subject=TODO_ROW["evidence"]), "mailbox_user": CONFIG.owner}
        door = Engine(**{queue: {"emails": [mail], "open_deals": list(self.deals.values())},
                         ABOUT_PATH: lambda _: Reply(503), RESULT_PATH: {}})
        state = {}
        self.assertFalse(route(CONFIG, state, lambda: None, door,
                               lambda *_: {"response": HUMAN, "proposals": [FILE_ROW], "todo_results": [TODO_ROW]}, NOW))
        self.assertEqual([path for _, path, _ in door.calls], [queue, ABOUT_PATH])
        mail["about"] = [{"deal_id": DEAL}]
        self.assertTrue(route(CONFIG, state, lambda: None, door,
                              lambda *_: self.fail("The saved result was already classified"), NOW))
        self.assertEqual([path for _, path, _ in door.calls], [queue, ABOUT_PATH, queue, RESULT_PATH])

    def queue(self):
        mail = {**email(subject=TODO_ROW["evidence"]), "mailbox_user": CONFIG.owner, "about": [{"deal_id": DEAL}]}
        return {"emails": [mail], "open_deals": list(self.deals.values())}

    def test_a_result_pending_from_the_previous_studio_is_classified_again_after_an_update(self):
        queue = "/jobs/router-queue?days=3&limit=200"
        previous = {"idempotency_key": key("studio-mail-router", DRAFT, "todo-result", DEAL, "market_survey"),
                    "result_summary": "Survey sent", "result_detail": "Sent the example market survey.",
                    "completed": True, "completed_on": "2026-12-01"}
        [mail] = self.queue()["emails"]
        context = {**mail, "deal_id": DEAL, "deal": self.deals[DEAL], "several_deals": False}
        plan = pending_plan(CONFIG, context, self.deals, ABOUT_PATH, [[RESULT_PATH, previous]], NOW, {}, False)
        state = {"version": 2, "studio_pending": {DRAFT: plan}}
        refuse = Reply(400, {"error": "missing_required", "fields": ["activity_id", "evidence"]})
        door = Engine(**{queue: self.queue(), RESULT_PATH: lambda body: Reply(200, {}) if "evidence" in body else refuse})
        classified = []
        self.assertTrue(route(CONFIG, state, lambda: None, door,
                              lambda *_: classified.append(1) or {"proposals": [], "todo_results": [TODO_ROW]}, NOW))
        self.assertEqual(len(classified), 1)
        [(_, _, sent)] = [call for call in door.calls if call[1] == RESULT_PATH]
        self.assertEqual((sent["activity_id"], sent["evidence"], sent["workflow_id"], sent["version"]),
                         (DRAFT, TODO_ROW["evidence"], STEP, 3))
        self.assertEqual(state["studio_pending"], {})
        self.assertIn(DRAFT, state["routed"])

    def test_an_engine_that_refuses_the_result_shape_keeps_the_pending_write_until_it_accepts(self):
        queue = "/jobs/router-queue?days=3&limit=200"
        answer = [Reply(400, {"error": "invalid_field_value", "fields": ["activity_id", "evidence"]})]
        door = Engine(**{queue: self.queue(), RESULT_PATH: lambda _: answer[0]})
        state = {"version": 2}
        model = lambda *_: {"proposals": [], "todo_results": [TODO_ROW]}
        for _ in range(5):
            self.assertFalse(route(CONFIG, state, lambda: None, door, model, NOW))
            self.assertNotIn(DRAFT, state["routed"])
            self.assertEqual(state.get("attempts", {}), {})
            self.assertEqual([path for path, _ in state["studio_pending"][DRAFT]["remaining"]], [RESULT_PATH])
            model = lambda *_: self.fail("The pending result was already classified")
        answer[0] = Reply(200, {})
        self.assertTrue(route(CONFIG, state, lambda: None, door, model, NOW))
        self.assertEqual(state["studio_pending"], {})
        self.assertIn(DRAFT, state["routed"])

    def test_inherited_filing_and_sent_copy_can_supply_results(self):
        prior = {**email(), "activity_id": OTHER_STEP, "deal_id": DEAL, "conversation_id": "example-thread",
                 "happened_at": "2026-12-01T15:00:00+00:00"}
        mail = {**email(subject=TODO_ROW["evidence"]), "mailbox_user": CONFIG.owner,
                "conversation_id": "example-thread", "thread": [prior]}
        sent = {**mail, "thread": [], "deals": [{"deal_id": DEAL}], "outgoing": True,
                "sender": {"address": PARTNER, "internal": True}}
        for message, expected in ((mail, [ABOUT_PATH, RESULT_PATH]), (sent, [RESULT_PATH])):
            with self.subTest(message=message):
                door = Engine(**{"/jobs/router-queue?days=3&limit=200": {
                    "emails": [message], "open_deals": list(self.deals.values())},
                    ABOUT_PATH: {"about": [{"deal_id": DEAL}]}, RESULT_PATH: {}})
                self.assertTrue(route(CONFIG, {}, lambda: None, door,
                                      lambda *_: {"response": HUMAN, "proposals": [], "todo_results": [TODO_ROW]}, NOW))
                self.assertEqual([path for _, path, _ in door.calls][1:], expected)


CONTACT_PATH = f"/jobs/parties/{CLIENT}/contact-enrichment"
CONTACT_PHONE = "(202) 555-0101"
CONTACT_ROW = {"party_id": CLIENT, "email": SENDER.upper(), "phone": CONTACT_PHONE, "phone_label": "mobile",
               "evidence": CONTACT_PHONE, "confidence": .85}


class ContactEnrichmentTests(unittest.TestCase):
    def setUp(self):
        self.deals = owned(parties=[CLIENT])
        self.participant = {"party_id": CLIENT, "name": "Example Contact", "emails": [], "phones": []}
        self.deals[DEAL]["participants"] = [self.participant]

    def test_classification_defaults_contact_updates_and_accepts_structured_results(self):
        with patch("studio.mail.router.subprocess.run") as call:
            call.return_value = subprocess.CompletedProcess([], 0, '{"structured_output":{"response":{"event":"unknown","intent":null,"proof":null}, "proposals":[]}}')
            self.assertEqual(classify("example-cli", "example-model", email(), [], [], TODAY)["contact_updates"], [])
            self.assertIn('"contact_updates"', call.call_args.args[0][call.call_args.args[0].index("--json-schema") + 1])
            call.return_value = subprocess.CompletedProcess([], 0, '{"structured_output":{"response":{"event":"unknown","intent":null,"proof":null}, "proposals":[], '
                                                                   '"contact_updates":[{"party_id":"example"}]}}')
            self.assertEqual(classify("example-cli", "example-model", email(), [], [], TODAY)["contact_updates"],
                             [{"party_id": "example"}])

    def test_contact_extraction_keeps_new_values_and_uses_a_deterministic_key(self):
        mail = email(deal=DEAL, body=f"Direct: {CONTACT_PHONE}")
        [(path, request)] = writes(mail, self.deals, proposals=[], contact_updates=[CONTACT_ROW])
        self.assertEqual(path, CONTACT_PATH)
        self.assertEqual(request, {"idempotency_key": key("studio-mail-router", DRAFT, "contact-enrichment",
                                                         CLIENT, SENDER, CONTACT_PHONE),
                                   "activity_id": DRAFT, "email": SENDER, "phone": CONTACT_PHONE, "phone_label": "mobile"})
        self.participant["phones"] = ["+12025550101"]
        [(path, request)] = writes(email(deal=DEAL), self.deals, proposals=[], contact_updates=[CONTACT_ROW])
        self.assertEqual(path, CONTACT_PATH)
        self.assertEqual(request, {"idempotency_key": key("studio-mail-router", DRAFT, "contact-enrichment",
                                                         CLIENT, SENDER, ""),
                                   "activity_id": DRAFT, "email": SENDER})
        self.participant["emails"] = [SENDER]
        self.assertEqual(writes(mail, self.deals, proposals=[], contact_updates=[CONTACT_ROW]), [])

    def test_contact_extraction_filters_unrelated_unsupported_and_internal_candidates(self):
        mail = email(deal=DEAL, body=f"{CONTACT_PHONE} staff@internal.example.org no-reply+alerts@example.net",
                     cc=("colleague@internal.example.org",))
        mail["recipients"][-1]["internal"] = True
        phone_row = {**CONTACT_ROW, "email": None}
        for fields in ({"party_id": COMPANY}, {"confidence": .849}, {"confidence": 1.01},
                       {"evidence": "Invented evidence"}):
            with self.subTest(fields=fields):
                self.assertEqual(writes(mail, self.deals, proposals=[], contact_updates=[{**phone_row, **fields}]), [])
        for address in ("no-reply+alerts@example.net", "staff@internal.example.org", ACCOUNT):
            self.assertEqual(writes(mail, self.deals, proposals=[], contact_updates=[
                {**CONTACT_ROW, "phone": None, "email": address}]), [])
        internal_sender = email(deal=DEAL, sender={"address": ACCOUNT, "internal": False})
        self.assertEqual(writes(internal_sender, self.deals, proposals=[], contact_updates=[
            {**CONTACT_ROW, "email": ACCOUNT, "evidence": "Invented evidence"}]), [])
        self.assertEqual(writes({**mail, "several_deals": True}, self.deals, proposals=[],
                                contact_updates=[CONTACT_ROW]), [])
        self.assertEqual(writes({**mail, "deal_id": None}, self.deals, proposals=[], contact_updates=[CONTACT_ROW]), [])

    def test_contacts_post_only_after_confirmed_filing_and_a_pending_plan_can_resume(self):
        queue = "/jobs/router-queue?days=3&limit=200"
        for filing in (Reply(200, {"about": [{"deal_id": DEAL}]}), Reply(200, {"about": []}), Reply(409), Reply(503)):
            with self.subTest(filing=filing):
                mail = {**email(), "mailbox_user": CONFIG.owner}
                door = Engine(**{queue: {"emails": [mail], "open_deals": list(self.deals.values())},
                                 ABOUT_PATH: lambda _: filing, CONTACT_PATH: {}})
                state = {}
                model = lambda *_: {"response": HUMAN, "proposals": [FILE_ROW], "contact_updates": [{**CONTACT_ROW, "phone": None}]}
                self.assertEqual(route(CONFIG, state, lambda: None, door, model, NOW), not filing.retry)
                expected = [queue, ABOUT_PATH, CONTACT_PATH] if filing.body.get("about") else [queue, ABOUT_PATH]
                self.assertEqual([path for _, path, _ in door.calls], expected)
                if filing.retry:
                    mail["about"] = [{"deal_id": DEAL}]
                    self.assertTrue(route(CONFIG, state, lambda: None, door,
                                          lambda *_: self.fail("The contact plan was already classified"), NOW))
                    self.assertEqual([path for _, path, _ in door.calls], [*expected, queue, CONTACT_PATH])


FIRST_PROPERTY = "00000000-0000-4000-8000-000000000030"
SECOND_PROPERTY = "00000000-0000-4000-8000-000000000031"
OFFER_PATH = f"/jobs/deals/{DEAL}/auto-offers"
TOUR_PATH = f"/jobs/deals/{DEAL}/auto-tour-plans"
OFFER_ROW = {"property_id": FIRST_PROPERTY, "from_party_id": CLIENT, "from_role": "client",
             "rent_per_sf_yr": 25.5, "term_months": 36, "commencement_days_after_delivery": 0,
             "evidence": "The example offer is $25.50 for 36 months.", "confidence": .85}
TOUR_ROW = {"planned_on": "2026-12-08", "planned_start_time": "09:00",
            "stops": [{"property_id": SECOND_PROPERTY, "planned_start_time": "09:00"},
                      {"property_id": FIRST_PROPERTY, "planned_start_time": "10:00"}],
            "evidence": "The example tour is confirmed for December 8.", "confidence": 1}


class OfferTourTests(unittest.TestCase):
    def setUp(self):
        self.deals = owned(parties=[CLIENT])
        self.deals[DEAL].update(properties=[{"property_id": FIRST_PROPERTY}, {"property_id": SECOND_PROPERTY}],
                                participants=[{"party_id": CLIENT, "role": "client"}])
        self.mail = {**email(deal=DEAL, subject=TOUR_ROW["evidence"], body=OFFER_ROW["evidence"]),
                     "happened_at": "2026-12-02T03:00:00+00:00"}

    def writes(self, offers=(), tours=(), mail=None):
        return writes(mail or self.mail, self.deals, proposals=[], offers=offers, tour_plans=tours)

    def test_reviewed_offer_pass_preserves_filing_and_recovers_only_the_same_link(self):
        queue = "/jobs/router-queue?days=3&limit=200"
        for bucket in ("routed", "routing_review"):
            original = {DRAFT: NOW.timestamp() if bucket == "routed" else "write_refused"}
            state = {"version": 2, bucket: original.copy()}
            mail = {**self.mail, "mailbox_user": CONFIG.owner, "about": [{"deal_id": DEAL}]}
            reviewed = {**mail, "link_change_id": "9007199254740993", "thread": [{"subject": "Old terms"}]}
            page = {"emails": [mail], "reviewed": [reviewed], "open_deals": list(self.deals.values())}
            door = Engine(**{queue: page, OFFER_PATH: lambda _: Reply(503)})
            def model(context, deals, steps, day):
                self.assertEqual([row["deal_id"] for row in deals], [DEAL])
                self.assertNotIn("thread", context)
                self.assertNotIn("tour_plans", deals[0])
                return {"offers": [OFFER_ROW], "tour_plans": [TOUR_ROW], "proposals": [FILE_ROW]}
            self.assertFalse(route(CONFIG, state, lambda: None, door, model, NOW))
            door.routes[OFFER_PATH] = {}
            for _ in range(2):
                self.assertTrue(route(CONFIG, state, lambda: None, door, lambda *_: self.fail("reclassified"), NOW))
            posts = [(path, request) for method, path, request in door.calls if method == "POST"]
            self.assertEqual([path for path, _ in posts], [OFFER_PATH, OFFER_PATH])
            self.assertEqual(posts[0], posts[1])
            self.assertEqual(posts[0][1]["link_change_id"], reviewed["link_change_id"])
            self.assertEqual(posts[0][1]["activity_id"], DRAFT)
            self.assertEqual(state[bucket][DRAFT], original[DRAFT])
            reviewed["link_change_id"] = "9007199254740995"
            self.assertTrue(route(CONFIG, state, lambda: None, door, model, NOW))
            self.assertNotEqual(door.calls[-1][2]["idempotency_key"], posts[0][1]["idempotency_key"])

    def test_reviewed_filing_on_a_deal_no_longer_open_skips_offers_and_routes_later_mail(self):
        invoiced, later = "00000000-0000-4000-8000-000000000098", "00000000-0000-4000-8000-000000000097"
        mail = {**self.mail, "mailbox_user": CONFIG.owner, "about": [{"deal_id": DEAL}]}
        reviewed = {**mail, "about": [{"deal_id": invoiced}], "link_change_id": "7"}
        fresh = {**mail, "activity_id": later}
        page = {"emails": [fresh], "reviewed": [reviewed], "open_deals": list(self.deals.values())}
        door = Engine(**{"/jobs/router-queue?days=3&limit=200": page})
        classified = []
        def model(context, deals, steps, day):
            classified.append(context["activity_id"])
            return {"response": SENT, "proposals": [], "offers": [], "tour_plans": [], "reconciliations": [],
                    "todo_results": [], "contact_updates": []}
        state = {}
        self.assertTrue(route(CONFIG, state, lambda: None, door, model, NOW))
        self.assertEqual(classified, [later])
        self.assertEqual(set(state["routed"]), {f"{DRAFT}:7", later})
        self.assertFalse(any(path.startswith(f"/jobs/deals/{invoiced}/") for _, path, _ in door.calls))

    def test_classification_defaults_both_arrays_and_accepts_extractions(self):
        with patch("studio.mail.router.subprocess.run") as call:
            for value in ('{"response":{"event":"unknown","intent":null,"proof":null}, "proposals":[]}',
                          '{"response":{"event":"unknown","intent":null,"proof":null}, "proposals":[], "offers":[{}], "tour_plans":[{}]}'):
                call.return_value = subprocess.CompletedProcess([], 0, f'{{"structured_output":{value}}}')
                result = classify("example-cli", "example-model", self.mail, [], [], TODAY)
                expected = [{}] if "offers" in value else []
                self.assertEqual((result["offers"], result["tour_plans"]), (expected, expected))
            args = call.call_args.args[0]
            schema = args[args.index("--json-schema") + 1]
            self.assertIn('"offers": {"type": "array", "maxItems": 2', schema)
            self.assertIn('"tour_plans": {"type": "array", "maxItems": 1', schema)

    def test_extractions_send_only_save_fields_and_keep_stop_order(self):
        offer = {**OFFER_ROW, "other_terms": "  Example option  ", "evidence": f"  {OFFER_ROW['evidence']}  "}
        rows = self.writes([offer], [TOUR_ROW])
        self.assertEqual([path for path, _ in rows], [OFFER_PATH, TOUR_PATH])
        for (_, request), row in zip(rows, [{**OFFER_ROW, "other_terms": "Example option"}, TOUR_ROW]):
            self.assertEqual(request, {"idempotency_key": request["idempotency_key"], "activity_id": DRAFT,
                                       **{k: v for k, v in row.items() if k != "confidence"}})
        self.assertNotEqual(rows[0][1]["idempotency_key"], rows[1][1]["idempotency_key"])
        self.assertEqual(rows, self.writes([offer], [TOUR_ROW]))

    def test_unfiled_ambiguous_or_ungrounded_candidates_do_not_write(self):
        for fields in ({"deal_id": None}, {"several_deals": True}):
            self.assertEqual(self.writes([OFFER_ROW], [TOUR_ROW], {**self.mail, **fields}), [])
        for fields in ({"confidence": .849}, {"confidence": 1.01}, {"confidence": True},
                       {"evidence": "Invented evidence"}, {"evidence": "example"}):
            with self.subTest(fields=fields):
                self.assertEqual(self.writes([{**OFFER_ROW, **fields}], [{**TOUR_ROW, **fields}]), [])
        for fields in ({"property_id": STEP}, {"from_party_id": COMPANY}, {"from_role": "landlord_rep"},
                       {"expires_on": "2026-02-29"}, {"offered_at": "2026-12-01T12:00:00"},
                       {"commencement_on": "2026-12-08"}, {"status": "unknown"},
                       {"rent_per_sf_yr": -1}, {"term_months": 1.5}):
            with self.subTest(fields=fields):
                self.assertEqual(self.writes([{**OFFER_ROW, **fields}]), [])
        for fields in ({"planned_on": "0000-12-08"}, {"planned_on": "20261208"}, {"planned_start_time": "24:00"},
                       {"stops": []}, {"stops": [{"property_id": STEP}]},
                       {"stops": [{"property_id": FIRST_PROPERTY}] * 2},
                       {"stops": [{"property_id": FIRST_PROPERTY, "planned_start_time": "9:00"}]}):
            with self.subTest(fields=fields):
                self.assertEqual(self.writes(tours=[{**TOUR_ROW, **fields}]), [])

    def test_same_day_summaries_do_not_hide_term_or_route_changes(self):
        context = self.deals[DEAL]
        existing = {"property_id": FIRST_PROPERTY, "from_party_id": CLIENT, "offered_at": "2026-12-01T20:00:00Z"}
        context["offers"] = [existing]
        context["tour_plans"] = [{"planned_on": TOUR_ROW["planned_on"], "cancelled_at": None, "completed": True}]
        counter = {**OFFER_ROW, "rent_per_sf_yr": 24, "evidence": "The revised rent is $24."}
        mail = {**self.mail, "body": self.mail["body"] + " " + counter["evidence"]}
        rows = self.writes([OFFER_ROW, counter], [TOUR_ROW], mail)
        self.assertEqual([path for path, _ in rows], [OFFER_PATH, OFFER_PATH, TOUR_PATH])
        self.assertNotEqual(rows[0][1]["idempotency_key"], rows[1][1]["idempotency_key"])
        self.assertEqual(self.writes([OFFER_ROW, OFFER_ROW]), self.writes([OFFER_ROW]))
        self.assertEqual([path for path, _ in self.writes([{**OFFER_ROW, "offered_at": "2026-12-02T06:00:00Z"}])],
                         [OFFER_PATH])
        context["offers"] = [{**existing, "from_party_id": COMPANY}]
        context["tour_plans"][0]["cancelled_at"] = "2026-12-06T20:00:00Z"
        self.assertEqual([path for path, _ in self.writes([OFFER_ROW], [TOUR_ROW])], [OFFER_PATH, TOUR_PATH])

    def test_offer_and_tour_wait_for_confirmed_filing_and_resume_after_a_lost_receipt(self):
        queue = "/jobs/router-queue?days=3&limit=200"
        for filing in (Reply(200, {"about": [{"deal_id": DEAL}]}), Reply(200, {"about": []}), Reply(409), Reply(503)):
            with self.subTest(filing=filing):
                mail = {**self.mail, "mailbox_user": CONFIG.owner, "deal_id": None,
                        "body": f"{FILE_ROW['evidence']} {OFFER_ROW['evidence']}"}
                door = Engine(**{queue: {"emails": [mail], "open_deals": list(self.deals.values())},
                                 ABOUT_PATH: lambda _: filing, OFFER_PATH: {}, TOUR_PATH: {}})
                model = lambda *_: {"response": HUMAN, "proposals": [FILE_ROW], "offers": [OFFER_ROW], "tour_plans": [TOUR_ROW]}
                state = {}
                self.assertEqual(route(CONFIG, state, lambda: None, door, model, NOW), not filing.retry)
                expected = [ABOUT_PATH, OFFER_PATH, TOUR_PATH] if filing.body.get("about") else [ABOUT_PATH]
                self.assertEqual([path for _, path, _ in door.calls], [queue, *expected])
                if filing.retry:
                    mail["about"] = [{"deal_id": DEAL}]
                    self.assertTrue(route(CONFIG, state, lambda: None, door,
                                          lambda *_: self.fail("The saved extractions were already classified"), NOW))
                    self.assertEqual([path for _, path, _ in door.calls], [queue, *expected, queue, OFFER_PATH, TOUR_PATH])


    def test_revised_same_day_offer_or_itinerary_reaches_the_engine_after_an_outage(self):
        queue = "/jobs/router-queue?days=3&limit=200"
        self.deals[DEAL].update(
            offers=[{"property_id": FIRST_PROPERTY, "from_party_id": CLIENT, "offered_at": "2026-12-01T20:00:00Z"}],
            tour_plans=[{"planned_on": TOUR_ROW["planned_on"], "cancelled_at": None, "completed": False}])
        mail = {**self.mail, "mailbox_user": CONFIG.owner, "about": [{"deal_id": DEAL}]}
        model = lambda *_: {"response": HUMAN, "proposals": [], "offers": [OFFER_ROW], "tour_plans": [TOUR_ROW]}
        for outage, first, retried in ((OFFER_PATH, [OFFER_PATH], [OFFER_PATH, TOUR_PATH]),
                                       (TOUR_PATH, [OFFER_PATH, TOUR_PATH], [TOUR_PATH])):
            with self.subTest(outage=outage):
                door = Engine(**{queue: {"emails": [mail], "open_deals": list(self.deals.values())},
                                 OFFER_PATH: {}, TOUR_PATH: {}, outage: lambda _: Reply(503)})
                state = {}
                self.assertFalse(route(CONFIG, state, lambda: None, door, model, NOW))
                lost = door.calls[-1]
                door.routes[outage] = {}
                self.assertTrue(route(CONFIG, state, lambda: None, door,
                                      lambda *_: self.fail("The saved extractions were already classified"), NOW))
                self.assertEqual([path for _, path, _ in door.calls], [queue, *first, queue, *retried])
                self.assertEqual(door.calls[len(first) + 2], lost)
                self.assertNotIn(DRAFT, state.get("routing_review", {}))

class ReconciliationTests(unittest.TestCase):
    def route_with_steps(self, mail, steps, output, open_deals=()):
        door = Engine(**{"/jobs/router-queue?days=3&limit=200": {
            "emails": [{**mail, "mailbox_user": CONFIG.owner}], "open_deals": list(open_deals), "open_steps": steps},
            f"/jobs/next-steps/{STEP}/reconcile": {"status": "done"}})
        seen = []

        def model(context, deals, given, today):
            seen.append(given)
            return output

        self.assertTrue(route(CONFIG, {}, lambda: None, door, model, NOW))
        return seen, [(path, payload) for method, path, payload in door.calls if method == "POST"]

    def test_closed_deal_full_name_reconciles_across_dash_variants(self):
        for name, mention in (("Example Dental – North Suite", "Example Dental - North Suite"),
                              ("  EXAMPLE DENTAL −\tNC ", "Example Dental - NC")):
            with self.subTest(name=name):
                body = f"Payment received for {mention}."
                steps = [{"id": STEP, "deal_id": DEAL, "party_id": None, "deal_name": name,
                          "party_name": None, "what": "Confirm payment"}]
                output = {"response": {**HUMAN, "proof": {"quote": body}}, "proposals": [], "reconciliations": [
                    {"next_step_id": STEP, "resolution": "done", "evidence": body, "confidence": .9}]}

                seen, posts = self.route_with_steps(email(body=body), steps, output)

                self.assertEqual(seen, [steps])
                self.assertEqual([path for path, _ in posts], [f"/jobs/next-steps/{STEP}/reconcile"])
                self.assertEqual(posts[0][1]["evidence"], body)

    def test_internal_payment_notice_reconciles_a_closed_deal_by_its_final_suffix(self):
        body = "Client: Harbor Clinic\nLocation: TX\nPaid Status: Paid"
        mail = email(to=(ACCOUNT, PARTNER), sender={"address": "accounting@example.test", "internal": True},
                     body=body)
        output = {"response": {**HUMAN, "proof": {"quote": body}},
                  "proposals": [{**row, "evidence": body} for row in (STEP_ROW, REPLY_ROW)],
                  "reconciliations": [{"next_step_id": STEP, "resolution": "done",
                                       "evidence": "Paid Status: Paid", "confidence": .9}]}
        short_suffix = {"id": OTHER_STEP, "deal_id": COMPANY, "deal_name": "Example Dental - TX"}
        for name in ("Dr. Jordan Lee – Harbor Clinic", "Dr. Jordan Lee – Example Region — Harbor Clinic"):
            with self.subTest(name=name):
                step = {"id": STEP, "deal_id": DEAL, "deal_name": name, "what": "Confirm payment"}

                seen, posts = self.route_with_steps(mail, [step, short_suffix], output)

                self.assertEqual(seen, [[step]])
                self.assertEqual([path for path, _ in posts], [f"/jobs/next-steps/{STEP}/reconcile"])
                self.assertEqual(posts[0][1]["evidence"], "Paid Status: Paid")

    def test_party_name_in_the_subject_reconciles_only_the_matching_step(self):
        subject = "Carrier notice: RIVERA\tDiagnostics (A BC)"
        step = {"id": STEP, "deal_id": None, "party_id": COMPANY, "deal_name": None,
                "party_name": "Rivera Diagnostics", "what": "Confirm delivery"}
        open_deals = owned(deal=CLIENT)
        steps = [step, {"id": OTHER_STEP, "deal_id": DEAL, "deal_name": "Summit Optical"},
                 {"id": CLIENT, "deal_id": COMPANY, "deal_name": "Car"},
                 {"id": COMPANY, "deal_id": CLIENT, "deal_name": "Rivera Diagnostics"},
                 {"id": DEAL, "party_id": DEAL, "party_name": "A BC"}]
        output = {"response": HUMAN, "proposals": [], "reconciliations": [
            {"next_step_id": STEP, "resolution": "done", "evidence": subject, "confidence": .9}]}

        seen, posts = self.route_with_steps(email(subject=subject, sender={"address": SENDER}),
                                           steps, output, open_deals.values())

        self.assertEqual(seen, [[step]])
        self.assertEqual([path for path, _ in posts], [f"/jobs/next-steps/{STEP}/reconcile"])
        self.assertEqual(posts[0][1]["evidence"], subject)

    def test_a_canceled_meeting_subject_alone_leaves_the_follow_up_open(self):
        steps = [{"id": STEP, "deal_id": DEAL, "what": "Follow up on the Dec 3 meeting: Example Tour"}]
        for deal in (DEAL, None):
            for subject in ("Canceled: Example Tour", "Cancelled: Example Tour"):
                with self.subTest(deal=deal, subject=subject):
                    mail = email(deal=deal, subject=subject, body="")
                    self.assertEqual(writes(mail, owned(), steps, proposals=()), [])

    def test_a_meeting_cancellation_keeps_the_model_evidence_and_reason(self):
        steps = [{"id": STEP, "deal_id": DEAL, "what": "Follow up on the Dec 3 meeting: Example Tour"}]
        body = "The Dec 3 tour is off."
        mail = email(deal=DEAL, subject="Canceled: Example Tour", body=body)
        row = {"next_step_id": STEP, "resolution": "cancelled", "evidence": body, "confidence": .8,
               "reason": "Organizer canceled the Dec 3 tour."}
        rows = writes(mail, owned(), steps, proposals=(), reconciliations=[row])
        self.assertEqual(rows, [(f"/jobs/next-steps/{STEP}/reconcile", {
            "idempotency_key": key("studio-mail-router", DRAFT, "reconcile", STEP), "activity_id": DRAFT,
            "resolution": "cancelled", "evidence": body, "reason": row["reason"]})])

    def test_an_outgoing_email_completes_a_proven_step_and_frees_its_record(self):
        steps = [{"id": STEP, "deal_id": DEAL, "party_id": None, "what": "Send the example floor plan"}]
        sent = "Attached is the example floor plan you asked for."
        ask = "Please confirm you received the plan."
        good = {"next_step_id": STEP, "resolution": "done", "evidence": sent, "confidence": .9}
        mail = email(deal=DEAL, outgoing=True, body=f"{sent} {ask}")
        follow = {**STEP_ROW, "evidence": ask, "what": "Confirm the plan was received",
                  "duty": duty(ask, "the plan", intent="chase")}
        steps.append({"id": OTHER_STEP, "deal_id": None, "party_id": CLIENT, "what": "Send the example survey"})
        rows = writes(mail, owned(), steps, proposals=[follow], reconciliations=[
            {**good, "next_step_id": CLIENT}, {**good, "next_step_id": OTHER_STEP, "confidence": .7},
            {**good, "evidence": "Not in it at all"},
            {**good, "resolution": "cancelled"}, good, {**good, "resolution": "cancelled", "reason": "Twice"}])
        self.assertEqual(kinds(rows), ["reconcile", "next_step"])
        self.assertEqual(rows[0][1], {"idempotency_key": rows[0][1]["idempotency_key"], "activity_id": DRAFT,
                                      "resolution": "done", "evidence": sent})

    def test_a_completion_drops_the_model_reason_and_a_cancellation_keeps_it(self):
        steps = [{"id": STEP, "deal_id": DEAL, "party_id": None, "what": "Send the example floor plan"}]
        row = {"next_step_id": STEP, "evidence": BODY, "confidence": .9, "reason": "The plan was sent."}
        for resolution, reason in (("done", {}), ("cancelled", {"reason": "The plan was sent."})):
            rows = writes(email(deal=DEAL), owned(), steps, proposals=(),
                          reconciliations=[{**row, "resolution": resolution}])
            self.assertEqual(rows[0][1], {"idempotency_key": rows[0][1]["idempotency_key"], "activity_id": DRAFT,
                                          "resolution": resolution, "evidence": BODY, **reason})

    def test_route_passes_relevant_steps_and_posts_reconciliations_before_proposals(self):
        steps = [{"id": STEP, "deal_id": DEAL, "party_id": None, "what": "Send the example floor plan"},
                 {"id": CLIENT, "deal_id": None, "party_id": COMPANY, "what": "Send the company survey"},
                 {"id": OTHER_STEP, "deal_id": None, "party_id": "00000000-0000-4000-8000-000000000099",
                  "what": "Unrelated work"}]
        mail = {**email(), "mailbox_user": "joe", "deals": [{"deal_id": DEAL}]}
        door = Engine(**{"/jobs/router-queue?days=3&limit=200": {
            "emails": [mail], "open_deals": list(owned().values()), "open_steps": steps},
            f"/jobs/next-steps/{STEP}/reconcile": {"status": "done"}, "/jobs/proposals": {}})
        seen = []
        def model(context, deals, given, today):
            seen.append(given)
            return {"response": HUMAN, "proposals": [STEP_ROW], "reconciliations": [
                {"next_step_id": STEP, "resolution": "done", "evidence": BODY, "confidence": 1}]}
        self.assertTrue(route(CONFIG, {}, lambda: None, door, model, NOW))
        self.assertEqual(seen, [steps[:2]])
        self.assertEqual([path for _, path, _ in door.calls][1:],
                         [f"/jobs/next-steps/{STEP}/reconcile", "/jobs/proposals"])


class RecoveryTests(unittest.TestCase):
    queue = "/jobs/router-queue?days=3&limit=200"

    def setUp(self):
        self.mail = {**email(), "mailbox_user": CONFIG.owner, "about": [{"deal_id": DEAL}]}
        self.page = {"emails": [self.mail], "open_deals": list(owned().values())}
        self.door = Engine(**{self.queue: self.page, "/jobs/proposals": {}, "/jobs/reply-drafts": lambda _: Reply(503)})
        self.state = {}
        self.saved = []

    def save(self):
        self.saved.append(json.loads(json.dumps(self.state)))

    def resume(self):
        self.state = json.loads(json.dumps(self.saved[-1]))
        return route(CONFIG, self.state, self.save, self.door, self.fail, NOW)

    def interrupt(self):
        self.assertFalse(route(CONFIG, self.state, self.save, self.door,
                               lambda *_: {"response": HUMAN, "proposals": [STEP_ROW, REPLY_ROW]}, NOW))
        self.assertEqual([path for _, path, _ in self.door.calls], [self.queue, "/jobs/proposals", "/jobs/reply-drafts"])

    def test_checkpoint_retains_only_unanswered_write_across_restarts(self):
        self.interrupt()
        draft = self.door.calls[-1]
        self.assertNotIn(STEP_ROW["what"], json.dumps(self.saved[-1]))
        for _ in range(3):
            self.assertFalse(self.resume())
            self.assertNotIn(DRAFT, self.state["routed"])
        self.door.routes["/jobs/reply-drafts"] = {}
        self.assertTrue(self.resume())
        self.assertEqual([call for call in self.door.calls[2:] if call[0] == "POST"], [draft] * 5)
        self.assertEqual(self.state["studio_pending"], {})
        self.assertIn(DRAFT, self.state["routed"])

    def test_checkpoint_precedes_the_next_request_even_when_the_worker_stops(self):
        def stop(_):
            raise SystemExit("power loss")
        self.door.routes["/jobs/reply-drafts"] = stop
        with self.assertRaises(SystemExit):
            self.interrupt()
        self.assertNotIn(STEP_ROW["what"], json.dumps(self.saved[-1]))
        self.door.routes["/jobs/reply-drafts"] = {}
        self.assertTrue(self.resume())
        self.assertEqual([p for _, p, _ in self.door.calls].count("/jobs/proposals"), 1)

    def interrupt_with_a_sourceless_result(self):
        self.mail["subject"] = TODO_ROW["evidence"]
        self.page["open_deals"][0]["workflow_todos"] = [{"workflow_id": STEP, "version": 3, "todo_key": "market_survey"}]
        self.assertFalse(route(CONFIG, self.state, self.save, self.door,
                               lambda *_: {"response": HUMAN, "proposals": [STEP_ROW, REPLY_ROW],
                                           "todo_results": [TODO_ROW]}, NOW))
        draft = self.door.calls[-1]
        self.state = json.loads(json.dumps(self.saved[-1]))
        remaining = self.state["studio_pending"][DRAFT]["remaining"]
        self.assertEqual([path for path, _ in remaining], ["/jobs/reply-drafts", RESULT_PATH])
        for field in ("activity_id", "evidence", "workflow_id", "version"):
            del remaining[1][1][field]
        return draft

    def test_a_sourceless_saved_result_is_refreshed_beside_the_original_pending_draft(self):
        draft = self.interrupt_with_a_sourceless_result()
        self.door.routes.update({"/jobs/reply-drafts": {},
                                 RESULT_PATH: lambda body: Reply(200, {}) if "evidence" in body else Reply(400, {})})
        classified = []
        self.assertTrue(route(CONFIG, self.state, self.save, self.door,
                              lambda *_: classified.append(1) or {"proposals": [], "todo_results": [TODO_ROW]}, NOW))
        self.assertEqual(len(classified), 1)
        self.assertEqual([call for call in self.door.calls if call[1] == "/jobs/reply-drafts"], [draft, draft])
        [(_, _, sent)] = [call for call in self.door.calls if call[1] == RESULT_PATH]
        self.assertEqual((sent["activity_id"], sent["evidence"]), (DRAFT, TODO_ROW["evidence"]))
        self.assertEqual(self.state["studio_pending"], {})
        self.assertIn(DRAFT, self.state["routed"])

    def test_a_changed_message_retires_a_plan_with_a_sourceless_result_without_posting(self):
        self.interrupt_with_a_sourceless_result()
        sent = len(self.door.calls)
        self.mail["body"] = "This request has been withdrawn."
        self.door.routes.update({"/jobs/reply-drafts": {}, RESULT_PATH: {}})
        self.assertTrue(route(CONFIG, self.state, self.save, self.door, self.fail, NOW))
        self.assertEqual([call for call in self.door.calls[sent:] if call[0] == "POST"], [])
        self.assertEqual(self.state["routing_review"][DRAFT], "stale_target")
        self.assertEqual(self.state["studio_pending"], {})

    def test_lost_filing_receipt_then_a_second_outage_keeps_the_confirmed_target(self):
        self.mail.update(about=[], subject=TODO_ROW["evidence"])
        self.page["open_deals"][0]["workflow_todos"] = [{"workflow_id": STEP, "version": 3, "todo_key": "market_survey"}]
        self.door.routes.update({ABOUT_PATH: lambda _: Reply(503), RESULT_PATH: lambda _: Reply(403)})
        self.assertFalse(route(CONFIG, self.state, self.save, self.door,
                               lambda *_: {"response": HUMAN, "proposals": [FILE_ROW], "todo_results": [TODO_ROW]}, NOW))
        self.mail["about"] = [{"deal_id": DEAL}]
        self.assertFalse(self.resume())
        self.door.routes[RESULT_PATH] = {}
        self.assertTrue(self.resume())
        self.assertEqual([path for _, path, _ in self.door.calls if path != self.queue],
                         [ABOUT_PATH, RESULT_PATH, RESULT_PATH])

    def test_stale_work_expires_only_after_a_complete_queue_scan(self):
        self.interrupt()
        self.page["emails"] = []
        self.page["next_cursor"] = DRAFT
        self.door.routes[self.queue + "&after=" + DRAFT] = lambda _: Reply(503)
        with self.assertRaisesRegex(JobError, "job_list_unavailable"):
            self.resume()
        self.assertIn(DRAFT, self.state["studio_pending"])
        self.page.pop("next_cursor")
        self.door.routes["/jobs/router-queue?days=7&limit=200"] = self.page
        self.assertTrue(self.resume())
        self.assertNotIn(DRAFT, self.state["studio_pending"])
        self.assertEqual(self.state["routing_review"][DRAFT], "source_unavailable")

    def test_day_four_resumes_only_the_remaining_write_not_other_old_mail(self):
        self.interrupt()
        draft = self.door.calls[-1]
        self.page["emails"] = []
        old = "/jobs/router-queue?days=7&limit=200"
        self.door.routes[old] = {**self.page, "emails": [self.mail, {**self.mail, "activity_id": CLIENT}]}
        self.door.routes["/jobs/reply-drafts"] = {}
        self.assertTrue(route(CONFIG, self.state, self.save, self.door, self.fail, NOW + timedelta(days=4)))
        self.assertEqual(self.door.calls[-1], draft)
        self.assertIn(DRAFT, self.state["routed"])
        self.assertNotIn(CLIENT, self.state["routed"])
        self.assertEqual([p for _, p, _ in self.door.calls].count("/jobs/proposals"), 1)

    def test_after_seven_days_or_permanent_refusal_leave_a_private_reason(self):
        for days, reason in [(8, "recovery_expired"), (1, "write_refused")]:
            with self.subTest(days=days):
                self.setUp()
                self.interrupt()
                self.door.routes["/jobs/reply-drafts"] = lambda _: Reply(422, {"error": BODY})
                self.assertTrue(route(CONFIG, self.state, self.save, self.door, self.fail, NOW + timedelta(days=days)))
                self.assertEqual(self.state["routing_review"][DRAFT], reason)
                self.assertNotIn(DRAFT, self.state["routed"])
                self.assertNotIn(DRAFT, self.state["studio_pending"])
                self.assertNotIn(BODY, json.dumps(self.state))

    def test_failing_backlog_cannot_starve_new_mail_or_later_retries(self):
        self.page["emails"] = [{**self.mail, "activity_id": str(i)} for i in range(25)]
        model = lambda *_: {"response": HUMAN, "proposals": [REPLY_ROW]}
        self.assertFalse(route(CONFIG, self.state, lambda: None, self.door, model, NOW))
        self.page["emails"].append(self.mail)
        self.assertFalse(route(CONFIG, self.state, lambda: None, self.door, model, NOW + timedelta(hours=1)))
        self.assertIn(DRAFT, self.state["studio_pending"])
        for hour in (2, 3):
            self.assertFalse(route(CONFIG, self.state, lambda: None, self.door, self.fail, NOW + timedelta(hours=hour)))
        self.assertGreaterEqual(min(self.state["attempts"].values()), 2)

    def test_same_step_id_with_an_edited_task_date_or_subject_cannot_be_settled(self):
        path = f"/jobs/next-steps/{STEP}/reconcile"
        for change in ({"what": "Send a different plan"}, {"due_on": "2026-12-18"}, {"party_id": CLIENT}):
            with self.subTest(change=change):
                self.setUp()
                step = {"id": STEP, "deal_id": DEAL, "what": "Send the example plan", "due_on": "2026-12-08"}
                self.page["open_steps"] = [step]
                self.door.routes[path] = lambda _: Reply(503)
                output = {"response": HUMAN, "proposals": [], "reconciliations": [
                    {"next_step_id": STEP, "resolution": "done", "evidence": BODY, "confidence": 1}]}
                self.assertFalse(route(CONFIG, self.state, self.save, self.door, lambda *_: output, NOW))
                step.update(change)
                self.assertTrue(self.resume())
                self.assertEqual([p for _, p, _ in self.door.calls], [self.queue, path, self.queue])
                self.assertEqual(self.state["routing_review"][DRAFT], "stale_target")

    def test_changed_mailbox_never_posts_the_saved_draft(self):
        self.interrupt()
        self.mail["mailbox_user"] = "dell"
        with self.assertRaisesRegex(JobError, "mailbox_mismatch"):
            self.resume()
        self.assertEqual(self.door.calls[-1][1], self.queue)

    def test_changed_permissions_filing_or_message_retire_stale_requests(self):
        for change in ({"open_deals": []}, {"open_deals": list(owned(mine=False).values())},
                       {"open_deals": list(owned(parked=True).values())}, {"about": []},
                       {"about": [{"deal_id": STEP}]}, {"about": [{"deal_id": DEAL}, {"deal_id": STEP}]},
                       {"suppressed_deal_ids": [DEAL]}, {"body": BODY + " Actually, cancel that."}):
            with self.subTest(change=change):
                self.setUp()
                self.interrupt()
                (self.page if "open_deals" in change else self.mail).update(change)
                self.assertTrue(self.resume())
                self.assertEqual(self.door.calls[-1][1], self.queue)
                self.assertEqual(self.state["studio_pending"], {})
                self.assertEqual(self.state["routing_review"][DRAFT], "stale_target")
                self.assertNotIn(DRAFT, self.state["routed"])

    def test_partner_edit_after_confirmed_filing_protects_the_task_on_resume(self):
        self.mail.update(about=[], subject=TODO_ROW["evidence"])
        task = {"workflow_id": STEP, "version": 3, "todo_key": "market_survey", "partner_edited": False}
        self.page["open_deals"][0]["workflow_todos"] = [task]
        self.door.routes.update({ABOUT_PATH: {"about": [{"deal_id": DEAL}]}, RESULT_PATH: lambda _: Reply(503)})
        self.assertFalse(route(CONFIG, self.state, self.save, self.door,
                               lambda *_: {"response": HUMAN, "proposals": [FILE_ROW], "todo_results": [TODO_ROW]}, NOW))
        self.mail["about"] = [{"deal_id": DEAL}]
        task["partner_edited"] = True
        self.assertTrue(self.resume())
        self.assertEqual([path for _, path, _ in self.door.calls], [self.queue, ABOUT_PATH, RESULT_PATH, self.queue])


    def test_a_filing_held_for_review_after_an_outage_is_never_replayed(self):
        self.mail["about"] = []
        self.door.routes.update({ABOUT_PATH: lambda _: Reply(503), "/jobs/reply-drafts": {}})
        self.assertFalse(route(CONFIG, self.state, self.save, self.door,
                               lambda *_: {"response": HUMAN, "proposals": [FILE_ROW, REPLY_ROW]}, NOW))
        self.mail["filing_review"] = True
        self.door.routes[ABOUT_PATH] = {"about": [{"deal_id": DEAL}]}
        self.assertTrue(self.resume())
        self.assertEqual([path for _, path, _ in self.door.calls], [self.queue, ABOUT_PATH, self.queue])
        self.assertEqual(self.state["routing_review"][DRAFT], "stale_target")

    def test_restart_after_a_refused_or_proposed_filing_never_posts_an_unfiled_draft(self):
        def stop_after_filing():
            self.save()
            pending = self.state["studio_pending"].get(DRAFT, {"remaining": []})
            if [path for path, _ in pending["remaining"]] == ["/jobs/reply-drafts"]:
                raise SystemExit("power loss")
        for confidence, filing in ((.85, {ABOUT_PATH: lambda _: Reply(409)}), (.7, {})):
            with self.subTest(confidence=confidence):
                self.setUp()
                self.mail["about"] = []
                self.door.routes.update({**filing, "/jobs/reply-drafts": {}})
                with self.assertRaises(SystemExit):
                    route(CONFIG, self.state, stop_after_filing, self.door,
                          lambda *_: {"response": HUMAN, "proposals": [{**FILE_ROW, "confidence": confidence}, REPLY_ROW]}, NOW)
                self.assertTrue(self.resume())
                self.assertNotIn("/jobs/reply-drafts", [path for _, path, _ in self.door.calls])
                self.assertEqual(self.state["studio_pending"], {})

    def thread_mail(self, deal=DEAL):
        prior = {**email(), "activity_id": OTHER_STEP, "deal_id": deal, "conversation_id": "example-thread",
                 "happened_at": "2026-12-01T15:00:00+00:00"}
        self.mail.update(about=[], conversation_id="example-thread", thread=[prior])
        self.page["open_deals"] = [*owned().values(), *owned(deal=STEP).values()]

    def thread_filings(self):
        return [(body["about"], body["idempotency_key"]) for _, path, body in self.door.calls if path == ABOUT_PATH]

    def test_a_replayed_receipt_after_undo_cannot_release_dependent_work(self):
        self.mail.update(about=[])
        self.door.routes[ABOUT_PATH] = lambda _: Reply(503)
        self.assertFalse(route(CONFIG, self.state, self.save, self.door,
                               lambda *_: {"response": HUMAN, "proposals": [FILE_ROW, REPLY_ROW]}, NOW))
        self.door.routes[ABOUT_PATH] = {"about": [{"deal_id": DEAL}], "replayed": True}
        self.door.routes["/jobs/reply-drafts"] = {}
        self.assertTrue(self.resume())
        self.assertNotIn("/jobs/reply-drafts", [path for _, path, _ in self.door.calls])
        self.assertIn(DRAFT, self.state["routing_review"])

    def test_withheld_thread_link_keeps_one_filing_question(self):
        self.thread_mail()
        self.door.routes[ABOUT_PATH] = {"link": {"outcome": "review"}, "about": []}
        self.assertTrue(route(CONFIG, self.state, self.save, self.door,
                              lambda *_: {"response": HUMAN, "proposals": [FILE_ROW, STEP_ROW, REPLY_ROW]}, NOW))
        self.assertEqual([path for _, path, _ in self.door.calls], [self.queue, ABOUT_PATH])
        self.assertIn(DRAFT, self.state["routing_review"])

    def test_an_unanswered_thread_filing_keeps_retrying_with_its_original_key(self):
        self.thread_mail()
        self.door.routes[ABOUT_PATH] = lambda _: Reply(503)
        self.assertFalse(route(CONFIG, self.state, self.save, self.door, self.fail, NOW))
        for _ in range(3):
            self.assertFalse(self.resume())
        self.door.routes[ABOUT_PATH] = {"about": [{"deal_id": DEAL}]}
        self.assertTrue(route(CONFIG, self.state, self.save, self.door, lambda *_: {"response": HUMAN, "proposals": []}, NOW))
        [first, *rest] = self.thread_filings()
        self.assertEqual(rest, [first] * 4)
        self.assertNotIn(DRAFT, self.state["routing_review"])
        self.assertIn(DRAFT, self.state["routed"])

    def test_a_reassigned_thread_predecessor_files_the_new_deal_under_its_own_key(self):
        self.thread_mail()
        self.door.routes[ABOUT_PATH] = lambda _: Reply(503)
        self.assertFalse(route(CONFIG, self.state, self.save, self.door, self.fail, NOW))
        self.thread_mail(deal=STEP)
        self.door.routes[ABOUT_PATH] = {"about": [{"deal_id": STEP}]}
        self.assertTrue(route(CONFIG, self.state, self.save, self.door, lambda *_: {"response": HUMAN, "proposals": []}, NOW))
        [(first, first_key), (second, second_key)] = self.thread_filings()
        self.assertEqual((first, second), ([{"deal_id": DEAL}], [{"deal_id": STEP}]))
        self.assertNotEqual(first_key, second_key)
        self.assertIn(DRAFT, self.state["routed"])


    def test_a_lost_thread_filing_receipt_keeps_the_inherited_limits(self):
        self.thread_mail()
        self.door.routes[ABOUT_PATH] = lambda _: Reply(503)
        self.assertFalse(route(CONFIG, self.state, self.save, self.door, self.fail, NOW))
        self.mail["about"] = [{"deal_id": DEAL}]
        phase = {"kind": "phase_move", "evidence": BODY, "confidence": .9}
        self.assertTrue(route(CONFIG, self.state, self.save, self.door, lambda *_: {"response": HUMAN, "proposals": [phase]}, NOW))
        self.assertEqual([path for _, path, _ in self.door.calls], [self.queue, ABOUT_PATH, self.queue])
        self.assertIn(DRAFT, self.state["routed"])

    def test_a_classifier_outage_after_a_lost_thread_filing_receipt_keeps_the_inherited_limits(self):
        self.thread_mail()
        self.door.routes[ABOUT_PATH] = lambda _: Reply(503)
        self.assertFalse(route(CONFIG, self.state, self.save, self.door, self.fail, NOW))
        self.mail["about"] = [{"deal_id": DEAL}]
        def outage(*_):
            raise ValueError("classifier unavailable")
        self.assertFalse(route(CONFIG, self.state, self.save, self.door, outage, NOW))
        phase = {"kind": "phase_move", "evidence": BODY, "confidence": .9}
        self.assertTrue(route(CONFIG, self.state, self.save, self.door, lambda *_: {"response": HUMAN, "proposals": [phase]}, NOW))
        self.assertNotIn("/jobs/proposals", [path for _, path, _ in self.door.calls])
        self.assertIn(DRAFT, self.state["routed"])

    def test_a_refused_thread_filing_after_an_outage_never_posts_a_draft_or_step_after_restart(self):
        self.thread_mail()
        self.door.routes[ABOUT_PATH] = lambda _: Reply(503)
        self.assertFalse(route(CONFIG, self.state, self.save, self.door, self.fail, NOW))
        self.door.routes.update({ABOUT_PATH: lambda _: Reply(409), "/jobs/reply-drafts": {}})
        def stop_after_plan():
            self.save()
            if self.state["studio_pending"].get(DRAFT, {}).get("remaining"):
                raise SystemExit("power loss")
        with self.assertRaises(SystemExit):
            route(CONFIG, self.state, stop_after_plan, self.door,
                  lambda *_: {"response": HUMAN, "proposals": [STEP_ROW, REPLY_ROW]}, NOW)
        self.assertTrue(self.resume())
        posted = [path for _, path, _ in self.door.calls]
        self.assertNotIn("/jobs/reply-drafts", posted)
        self.assertNotIn("/jobs/proposals", posted)
        self.assertEqual(self.state["routing_review"][DRAFT], "filing_unconfirmed")


class TypedMailTests(unittest.TestCase):
    def posts(self, mail, proposals, response=None, reconciliations=(), steps=()):
        return writes(mail, owned(), steps, proposals=proposals, response=response, reconciliations=reconciliations)

    def step(self, text, thing="the plan", act="request", date=None, intent=None):
        return {"kind": "next_step", "evidence": text, "confidence": .9, "what": "Example partner action",
                "duty": duty(text, thing, act=act, date=date, intent=intent)}

    def test_direction_decides_who_owes_the_task_while_the_mailbox_keeps_it(self):
        cases = (("Please send the plan tomorrow.", "request", False, "to", None),
                 ("I will send the plan tomorrow.", "promise", False, "sender", "chase"),
                 ("I will send the plan tomorrow.", "promise", True, "sender", None),
                 ("Please send the plan tomorrow.", "request", True, "to", "chase"))
        for text, act, outgoing, obligor, intent in cases:
            with self.subTest(text=text, outgoing=outgoing):
                [(path, request)] = self.posts(email(deal=DEAL, body=text, outgoing=outgoing),
                                               [self.step(text, act=act, date="tomorrow", intent=intent)])
                self.assertEqual(path, "/jobs/proposals")
                self.assertNotIn("owner", request)
                self.assertNotIn("owner_party_id", request)
                self.assertNotIn("due_on", request)
                typed = request["mail"]
                self.assertEqual((typed["duty"]["obligor"], typed["duty"]["draft_intent"]), (obligor, intent))
                self.assertEqual(typed["duty"]["date"], {"start": text.index("tomorrow"),
                                                         "end": text.index("tomorrow") + 8, "quote": "tomorrow"})
                self.assertEqual(typed["response"]["event"], "sent" if outgoing else "human")
                self.assertEqual(request["idempotency_key"],
                                 key("studio-mail-router-v2", CONFIG.owner, DRAFT, "next_step", REVISION, DEAL))
        wrong = self.step("I will send the plan tomorrow.", act="promise")
        self.assertEqual(self.posts(email(deal=DEAL, body=wrong["evidence"]), [wrong]), [])

    def test_a_reply_alone_yields_a_draft_and_distinct_duties_may_yield_both(self):
        question = "Could you confirm the suite number?"
        self.assertEqual(kinds(self.posts(email(deal=DEAL, body=question), [REPLY_ROW])), ["reply-drafts"])
        answer_as_step = self.step(question, "the suite number", intent="answer")
        self.assertEqual(self.posts(email(deal=DEAL, body=question), [answer_as_step]), [])
        self.assertEqual(kinds(writes(email(deal=DEAL), owned())), ["next_step", "reply-drafts"])
        same = {**REPLY_ROW, "evidence": STEP_TEXT, "duty": duty(STEP_TEXT, "the example floor plan", intent="answer")}
        self.assertEqual(kinds(writes(email(deal=DEAL), owned(), proposals=[STEP_ROW, same])), ["next_step"])
        twice = "Please send the plan Friday or the Friday after."
        for text, thing, date in ((twice, "the plan", "Friday"), (STEP_TEXT, "the example floor plan", "Monday")):
            [(_, request)] = writes(email(deal=DEAL, body=text), owned(),
                                    proposals=[self.step(text, thing, date=date)])
            self.assertIsNone(request["mail"]["duty"]["date"], date)

    def test_stops_and_unknown_authors_earn_no_task_draft_or_settlement(self):
        steps = [{"id": STEP, "deal_id": DEAL, "party_id": None, "what": "Send the example floor plan"}]
        settle = {"next_step_id": STEP, "resolution": "done", "evidence": STEP_TEXT, "confidence": 1}
        proof = {"quote": STEP_TEXT}
        for response in ({"event": "automatic", "intent": None, "proof": proof},
                         {"event": "bounce", "intent": None, "proof": proof},
                         {"event": "complaint", "intent": None, "proof": proof},
                         {"event": "opt_out", "intent": None, "proof": proof},
                         {"event": "human", "intent": "decline", "proof": proof},
                         {"event": "unknown", "intent": None, "proof": None},
                         {"event": "human", "intent": "other", "proof": {"quote": "Not in this message"}}):
            with self.subTest(response=response):
                self.assertEqual(self.posts(email(deal=DEAL), [STEP_ROW, REPLY_ROW], response, [settle], steps), [])
        interested = {"event": "human", "intent": "interested", "proof": proof}
        self.assertEqual(self.posts(email(deal=DEAL), [], interested), [])
        self.assertEqual(kinds(self.posts(email(deal=DEAL), [STEP_ROW], interested)), ["next_step"])

    def test_only_one_grounded_authored_statement_establishes_a_duty(self):
        history = f"Thanks.\n\nOn Monday someone wrote:\n{STEP_TEXT}"
        quoted = {**email(deal=DEAL, body=history), "mail_source": {"revision": REVISION, "authored": [
            {"start": 0, "end": 7}]}}
        twice = email(deal=DEAL, body=f"{STEP_TEXT} {STEP_TEXT}")
        unsplit = {**email(deal=DEAL), "mail_source": {"revision": REVISION, "authored": None}}
        missing = {k: v for k, v in email(deal=DEAL).items() if k != "mail_source"}
        clipped = email(deal=DEAL, body=STEP_TEXT + " " + "x" * 12000)
        for label, mail, row in (
                ("history only", quoted, STEP_ROW), ("duplicate", twice, STEP_ROW), ("no split", unsplit, STEP_ROW),
                ("no source", missing, STEP_ROW), ("clipped", clipped, STEP_ROW),
                ("wrong object", email(deal=DEAL), {**STEP_ROW, "duty": duty(STEP_TEXT, "the lease")}),
                ("negated", email(deal=DEAL), {**STEP_ROW, "duty": {**STEP_ROW["duty"], "polarity": "negated"}}),
                ("conditional", email(deal=DEAL), {**STEP_ROW, "duty": {**STEP_ROW["duty"], "condition": "conditional"}}),
                ("third party", email(deal=DEAL), {**STEP_ROW, "duty": {**STEP_ROW["duty"], "obligor": "sender"}}),
                ("two recipients", email(to=(ACCOUNT, "other@outside.test"), deal=DEAL), STEP_ROW)):
            with self.subTest(label=label):
                response = {**HUMAN, "proof": {"quote": "Thanks."}} if mail is quoted else None
                self.assertEqual(writes(mail, owned(), proposals=[row], response=response), [])
        emoji = "Hi 😀 team. Please send the 😀 plan today."
        [(_, request)] = writes(email(deal=DEAL, body=emoji), owned(), proposals=[
            self.step("Please send the 😀 plan today.", "😀 plan", date="today")])
        self.assertEqual(request["mail"]["duty"]["statement"], {"start": 12, "end": 42,
                                                                "quote": "Please send the 😀 plan today."})
        self.assertEqual(request["mail"]["duty"]["object"], {"start": 28, "end": 35, "quote": "😀 plan"})

    def test_the_model_reads_only_the_prefix_its_authored_ranges_and_a_valid_response(self):
        body = "😀" * 11999 + "ab" + "z" * 5
        mail = {**email(deal=DEAL, body=body), "mail_source": {"revision": REVISION, "authored": [
            {"start": 0, "end": 2}, {"start": 23998, "end": 24002}]}}
        with patch("studio.mail.router.subprocess.run") as call:
            for output in ('{"proposals":[]}', '{"response":{"event":"maybe","intent":null,"proof":null},"proposals":[]}',
                           '{"response":{"event":"human","intent":"other","proof":null},"proposals":[]}'):
                call.return_value = subprocess.CompletedProcess([], 0, f'{{"structured_output":{output}}}')
                with self.assertRaisesRegex(JobError, "router_model_unavailable"):
                    classify("example-cli", "example-model", mail, [], [], TODAY)
            self.assertEqual(call.call_count, 3)
            sent = json.loads(call.call_args.kwargs["input"])["mail"]
        self.assertEqual(len(sent["body"]), 12000)
        self.assertEqual(sent["authored"], [[0, 1], [11999, 12000]])
        self.assertTrue(sent["truncated"])
        self.assertNotIn("mail_source", sent)

    def test_a_saved_typed_request_resumes_only_on_the_same_revision(self):
        queue = "/jobs/router-queue?days=3&limit=200"
        mail = {**email(deal=DEAL), "mailbox_user": CONFIG.owner, "about": [{"deal_id": DEAL}]}
        door = Engine(**{queue: {"emails": [mail], "open_deals": list(owned().values())},
                         "/jobs/proposals": lambda _: Reply(503)})
        state = {}
        self.assertFalse(route(CONFIG, state, lambda: None, door,
                               lambda *_: {"response": HUMAN, "proposals": [STEP_ROW]}, NOW))
        self.assertIn("mail", state["studio_pending"][DRAFT]["remaining"][0][1])
        mail["mail_source"] = {**mail["mail_source"], "revision": "b" * 64}
        door.routes["/jobs/proposals"] = {}
        self.assertTrue(route(CONFIG, state, lambda: None, door, self.fail, NOW))
        self.assertEqual([path for _, path, _ in door.calls].count("/jobs/proposals"), 1)
        self.assertEqual(state["routing_review"][DRAFT], "stale_target")

    def test_a_task_beside_an_automatic_filing_waits_for_that_deal_and_keys_on_it(self):
        deals = owned(parties=[CLIENT])
        stranger = email(sender={"address": "front@outside.test", "internal": False})
        for mail in (email(), stranger):
            with self.subTest(sender=mail["sender"]["address"]):
                rows = writes(mail, deals, proposals=[STEP_ROW, FILE_ROW])
                self.assertEqual([path for path, _ in rows], [ABOUT_PATH, "/jobs/proposals"])
                task = rows[1][1]
                self.assertEqual((task.get("deal_id"), task.get("party_id")), (DEAL, None))
                self.assertEqual(task["idempotency_key"],
                                 key("studio-mail-router-v2", CONFIG.owner, DRAFT, "next_step", REVISION, DEAL))
        queue = "/jobs/router-queue?days=3&limit=200"
        model = lambda *_: {"response": HUMAN, "proposals": [STEP_ROW, FILE_ROW]}
        for filing in (Reply(200, {"about": [{"deal_id": DEAL}]}), Reply(409), Reply(503)):
            with self.subTest(filing=filing):
                mail = {**email(), "mailbox_user": CONFIG.owner}
                door = Engine(**{queue: {"emails": [mail], "open_deals": list(deals.values())},
                                 ABOUT_PATH: lambda _: filing, "/jobs/proposals": {}})
                state = {}
                self.assertEqual(route(CONFIG, state, lambda: None, door, model, NOW), not filing.retry)
                tasks = [body for _, path, body in door.calls if path == "/jobs/proposals"]
                self.assertEqual([task["deal_id"] for task in tasks], [DEAL] if filing.ok else [])
                if filing.retry:
                    mail["about"] = [{"deal_id": DEAL}]
                    self.assertTrue(route(CONFIG, state, lambda: None, door, self.fail, NOW))
                    tasks = [body for _, path, body in door.calls if path == "/jobs/proposals"]
                    self.assertEqual([(task["deal_id"], task.get("party_id")) for task in tasks], [(DEAL, None)])

    def test_an_automatic_filing_judges_the_task_by_the_filed_deal_not_the_party(self):
        party_step = [{"id": STEP, "deal_id": None, "party_id": CLIENT, "what": "Send the survey"}]
        deals = owned(parties=[CLIENT])
        rows = writes(email(), deals, party_step, proposals=[STEP_ROW, FILE_ROW])
        self.assertEqual([(path, body.get("deal_id")) for path, body in rows],
                         [(ABOUT_PATH, None), ("/jobs/proposals", DEAL)])
        deal_step = [{"id": STEP, "deal_id": DEAL, "party_id": None, "what": "Send the survey"}]
        self.assertEqual([path for path, _ in writes(email(), deals, deal_step, proposals=[STEP_ROW, FILE_ROW])],
                         [ABOUT_PATH])

    def test_only_incoming_mail_settles_a_step_on_a_human_response(self):
        steps = [{"id": STEP, "deal_id": DEAL, "party_id": None, "what": "Send the example floor plan"}]
        settle = {"next_step_id": STEP, "resolution": "done", "evidence": STEP_TEXT, "confidence": 1}
        human = {**HUMAN, "proof": {"quote": BODY}}
        two = email(deal=DEAL, outgoing=True)
        two["recipients"].append({"address": "other@outside.test", "kind": "to", "internal": False})
        other_partner = {**email(deal=DEAL, outgoing=True), "sender": {"address": PARTNER, "internal": True}}
        for label, mail in (("two direct recipients", two), ("the other partner's Sent", other_partner)):
            with self.subTest(label=label):
                self.assertEqual(writes(mail, owned(), steps, proposals=[], reconciliations=[settle],
                                        response=human), [])
        self.assertEqual(kinds(writes(email(deal=DEAL), owned(), steps, proposals=[], reconciliations=[settle],
                                      response=human)), ["reconcile"])

    def test_a_party_task_needs_the_one_outside_party_and_no_filing_in_view(self):
        self.assertEqual(kinds(self.posts(email(), [STEP_ROW])), ["next_step"])
        crowded = email()
        crowded["recipients"].append({"address": "guest@outside.test", "kind": "cc", "internal": False,
                                      "party_id": STEP, "client_party_ids": []})
        reviewed = {**email(), "filing_review": True}
        for label, mail, rows in (("two outside parties", crowded, [STEP_ROW]),
                                  ("filing under review", reviewed, [STEP_ROW]),
                                  ("filing proposed", email(), [STEP_ROW, {**FILE_ROW, "confidence": .7}]),
                                  ("new deal proposed", email(), [
                                      STEP_ROW, {"kind": "possible_new_deal", "confidence": .9, "evidence": BODY}])):
            with self.subTest(label=label):
                self.assertNotIn("next_step", kinds(writes(mail, owned(), proposals=rows)))

    def test_the_partners_own_sent_classification_is_needed_to_settle_from_sent_mail(self):
        steps = [{"id": STEP, "deal_id": DEAL, "party_id": None, "what": "Send the example floor plan"}]
        settle = {"next_step_id": STEP, "resolution": "done", "evidence": STEP_TEXT, "confidence": 1}
        sent = email(deal=DEAL, outgoing=True)
        for response in ({"event": "automatic", "intent": None, "proof": {"quote": STEP_TEXT}},
                         {"event": "unknown", "intent": None, "proof": None}):
            with self.subTest(response=response["event"]):
                self.assertEqual(writes(sent, owned(), steps, proposals=[], reconciliations=[settle],
                                        response=response), [])
        self.assertEqual(kinds(writes(sent, owned(), steps, proposals=[], reconciliations=[settle], response=SENT)),
                         ["reconcile"])

    def test_one_statement_earns_one_review_however_the_excerpt_was_trimmed(self):
        trimmed = QUESTION.rstrip("?")
        step = self.step(trimmed, "the suite number")
        mail = email(deal=DEAL, body=QUESTION)
        self.assertEqual(kinds(writes(mail, owned(), proposals=[REPLY_ROW, step])), ["reply-drafts"])
        self.assertEqual(kinds(writes(mail, owned(), proposals=[step, REPLY_ROW])), ["next_step"])
        self.assertEqual(kinds(writes(email(deal=DEAL), owned())), ["next_step", "reply-drafts"])

    def test_malformed_classifier_output_is_unavailable_rather_than_a_crash(self):
        mail = email(deal=DEAL)
        with patch("studio.mail.router.subprocess.run") as call:
            for response in ({"event": ["human"], "intent": "other", "proof": {"quote": STEP_TEXT}},
                             {"event": "human", "intent": {"other": True}, "proof": {"quote": STEP_TEXT}},
                             {"event": "human", "intent": "other", "proof": {"quote": STEP_TEXT, "start": 0}},
                             {"event": "automatic", "intent": None, "proof": {"quote": 7}}):
                with self.subTest(response=response):
                    output = json.dumps({"response": response, "proposals": []})
                    call.return_value = subprocess.CompletedProcess([], 0, f'{{"structured_output":{output}}}')
                    with self.assertRaisesRegex(JobError, "router_model_unavailable"):
                        classify("example-cli", "example-model", mail, [], [], TODAY)
        listed = {**STEP_ROW, "duty": {**STEP_ROW["duty"], "act": ["request"]}}
        self.assertEqual(writes(mail, owned(), proposals=[listed]), [])


class InboundReplayTests(unittest.TestCase):
    def test_interrupt_keeps_the_filing_request_and_restart_recovers_without_refiling(self):
        queue = "/jobs/router-queue?days=3&limit=200"
        mail = {**email(), "mailbox_user": CONFIG.owner}
        snapshot = {"emails": [mail], "open_deals": list(owned(parties=[CLIENT]).values())}

        def accept(request):
            mail["about"] = request["about"]
            return Reply(200, {"about": request["about"]})

        door = Engine(**{queue: snapshot, ABOUT_PATH: accept})
        with TemporaryDirectory() as work:
            checkpoint = Path(work) / "router.json"
            def model(*_):
                return {"proposals": [FILE_ROW]}

            self.assertEqual(route_checkpoint(CONFIG, checkpoint, door, model, NOW, ABOUT_PATH), "interrupted")
            pending = read(checkpoint)["studio_pending"][DRAFT]["remaining"]
            self.assertEqual(pending, [[ABOUT_PATH, door.calls[-1][2]]])
            self.assertEqual(route_checkpoint(CONFIG, checkpoint, door, self.fail, NOW), "complete")
            self.assertEqual(read(checkpoint)["studio_pending"], {})
            self.assertIn(DRAFT, read(checkpoint)["routed"])
            self.assertEqual([path for _, path, _ in door.calls], [queue, ABOUT_PATH, queue])

    def test_stale_choice_refusal_is_checked_at_the_wire_step(self):
        expected = {"stale-choice": {"wire": [["owner", "POST", "/api/choice", 422, "file_not_on_email"]],
                                     "result": "file_not_on_email"}}
        path = "/api/choice"
        for reply in (Reply(422, {"error": "file_not_on_email"}), Reply(200, {"status": "saved"})):
            with self.subTest(reply=reply):
                proof = Replay(expected)
                choose = proof.observe("owner", lambda *_: reply)

                def action():
                    return choose("POST", path, {}).error

                if reply.status == 422:
                    self.assertEqual(proof.step("stale-choice", action), "file_not_on_email")
                else:
                    with self.assertRaisesRegex(ReplayFailure, "^stale-choice: wire operation 1"):
                        proof.step("stale-choice", action)

    def test_an_earlier_supersession_reading_fails_at_the_second_replacement(self):
        def change(value, version):
            return {"sources": [{"file": value, "version": version, "page": 2, "email": "32"}]}

        current = {"email": "32", "file": "34", "version": 3, "page": 2}
        expected = {"replace-with-34": {"wire": [], "result": [current]}}
        proof = Replay(expected)
        with self.assertRaisesRegex(ReplayFailure, "^replace-with-34: result"):
            proof.step("replace-with-34", lambda: pending_sources({"changes": [change("33", 2)]}))
        result = Replay(expected).step("replace-with-34", lambda: pending_sources({"changes": [change("34", 3)]}))
        self.assertEqual(result, [current])

    def test_wrong_draft_references_fail_at_the_affected_owner_read(self):
        fixture = json.loads(FIXTURE.read_text())
        expected = {
            name: {**step, "wire": [op for op in step["wire"] if op[0] != "studio"]}
            for name, step in fixture["steps"].items() if name != "sign-in"
        }
        deal = fixture["ids"]["deal"]
        changes = f"/api/engine/deals/{deal}/mail-changes"
        decision = "/api/engine/doc/deal-decisions"
        saved = {
            "broker": {"kind": "reply", "id": STEP, "revision": 2},
            "client": {"kind": "doc_email", "turn_id": OTHER_STEP, "version": 3},
        }
        mutations = [
            ("broker", "id", CLIENT), ("broker", "revision", 1),
            ("client", "turn_id", COMPANY), ("client", "version", 2),
        ]
        for failed_step in ("owner-reads-32", "owner-readback"):
            for audience, field, stale in mutations:
                with self.subTest(step=failed_step, field=field), TemporaryDirectory() as folder:
                    work = Path(folder)
                    proof = Replay(expected)
                    save(work / "intake.json", {"engine_mail": {"emails": {fixture["mail"]["id"]: {
                        "activity_id": DRAFT,
                    }}}})
                    save(work / "router.json", {"studio_pending": {DRAFT: {"remaining": [[
                        f"/jobs/activities/{DRAFT}/about", {
                            "idempotency_key": key("studio-mail-router", DRAFT, "file_to_deal", deal, "joe"),
                            "about": [{"deal_id": deal}],
                        },
                    ]]}}})

                    def checkpoint(_config, path, _door, _model, _now, interrupt_at=None):
                        if interrupt_at:
                            return "interrupted"
                        save(path, {"studio_pending": {}, "routing_review": {}, "routed": [DRAFT]})
                        return "complete"

                    def owner(method, path, payload=None):
                        if path == decision:
                            result = expected[proof.current]["result"]
                            drafts = {name: dict(ref) for name, ref in saved.items()}
                            if proof.current == failed_step:
                                drafts[audience][field] = stale
                            return Reply(200, {"decisions": [{
                                "kind": "inbound", "deal_id": deal, "source": {"kind": "email", "activity_id": DRAFT},
                                "comparisons": [{"proposed": rent} for rent in result["rents"]],
                                "effects": [{"kind": "draft", "audience": name, "state": state, "draft": drafts[name]}
                                            for name, _, state in result["drafts"]],
                            }]})
                        if method == "POST":
                            return (Reply(422, {"error": "file_not_on_email"}) if payload["version"] == 2
                                    else Reply(200, {"status": "saved", "round": 3}))
                        self.assertEqual(path, changes)
                        return Reply(200, {"changes": [] if proof.current == "owner-readback" else [{
                            "id": DRAFT, "version": expected[proof.current]["result"][0]["version"],
                            "sources": expected[proof.current]["result"],
                        }]})

                    harness = Engine(**{
                        "/replay/tick": {},
                        "/replay/draft-references/" + DRAFT: saved,
                        "/replay/durable": lambda _: Reply(200, expected[proof.current]["result"]),
                    })
                    other = Engine(**{decision: expected["other-partner-readback"]["result"]})
                    with (patch("studio.mail.replay.capture", return_value=True),
                          patch("studio.mail.replay.route_checkpoint", side_effect=checkpoint)):
                        with self.assertRaisesRegex(ReplayFailure, f"^{failed_step}: saved draft references"):
                            run_scenario(fixture, proof, work, self.fail, {"joe": owner, "dell": other}.__getitem__,
                                         harness, NOW)


class SelfNoteRoutingTests(unittest.TestCase):
    queue = "/jobs/router-queue?days=3&limit=200"
    statement = "Call the designer tomorrow."
    reminder = {**STEP_ROW, "what": "Call the designer", "evidence": statement,
                "duty": duty(statement, "the designer", "promise", "tomorrow")}

    def setUp(self):
        body = "Glasswing Plaza tour. The side entrance works. " + self.statement
        self.mail = {**email(sender={"address": ACCOUNT, "internal": True}, body=body),
                     "mailbox_user": CONFIG.owner, "about": [{"deal_id": DEAL}],
                     "outgoing": True, "self_note": True}
        self.output = {"response": SENT, "proposals": [self.reminder]}
        self.page = {"emails": [self.mail], "open_deals": list(owned().values())}
        self.door = Engine(**{self.queue: self.page, "/jobs/proposals": {}})

    def posts(self):
        return [(path, body) for method, path, body in self.door.calls if method == "POST" and path != RECHECK]

    def test_slice_one_checkpoint_routes_the_same_activity_once(self):
        with TemporaryDirectory() as work:
            path = Path(work) / "state"
            save(path, {"version": 2, "routed": {}, "reply_recheck": {}, "attempts": {},
                        "routing_review": {}, "studio_pending": {}})
            state = read(path)
            self.assertTrue(route(CONFIG, state, lambda: save(path, state), self.door, lambda *_: self.output, NOW))
            self.assertIn(DRAFT, read(path)["routed"])
            self.assertTrue(route(CONFIG, read(path), lambda: None, self.door, self.fail, NOW))
        [(endpoint, request)] = self.posts()
        self.assertEqual((endpoint, request["deal_id"], request["evidence"]),
                         ("/jobs/proposals", DEAL, self.statement))
        self.assertEqual(request["mail"]["response"], SENT)
        self.assertEqual(request["mail"]["duty"]["object"]["quote"], "the designer")
        self.assertEqual(request["idempotency_key"],
                         key("studio-mail-router-v2", CONFIG.owner, DRAFT, "next_step", REVISION, DEAL))

    def test_only_verified_notes_use_the_restricted_classifier(self):
        for flag in (True, False, "true", 1, None):
            with self.subTest(flag=flag), patch("studio.mail.router.subprocess.run") as call:
                mail = {**self.mail, "self_note": flag}
                call.return_value = SimpleNamespace(stdout=json.dumps({"structured_output": self.output}))
                result = classify("cli", "haiku", mail, [], [], TODAY)
                args = call.call_args.args[0]
                schema = json.loads(args[args.index("--json-schema") + 1])["properties"]
                prompt = args[args.index("--system-prompt") + 1]
                if flag is True:
                    self.assertEqual(set(schema), {"response", "proposals"})
                    self.assertEqual(schema["response"]["properties"]["event"]["enum"], ["sent"])
                    self.assertEqual(schema["proposals"]["maxItems"], 1)
                    fields = schema["proposals"]["items"]["properties"]
                    self.assertEqual(fields["kind"]["enum"], ["next_step"])
                    self.assertNotIn("body", fields)
                    self.assertNotIn("reply_draft", prompt)
                    self.assertIn("imperative", prompt)
                else:
                    self.assertEqual(prompt, PROMPT)
                    self.assertEqual(writes({**mail, "deal_id": DEAL}, owned(), proposals=result["proposals"]), [])

    def test_wait_for_a_split_and_one_filing_without_inheriting_a_thread(self):
        for changes in ({"about": []}, {"about": [{"party_id": CLIENT}, {"party_id": COMPANY}]},
                        {"mail_source": {"revision": REVISION, "authored": None}}):
            self.page["emails"] = [{**self.mail, **changes}]
            state = {}
            self.assertTrue(route(CONFIG, state, lambda: None, self.door, self.fail, NOW))
            for name in ("routed", "routing_review", "studio_pending"):
                self.assertEqual(state[name], {})
        self.assertEqual(self.posts(), [])

    def test_ignore_other_writes_and_unsupported_promises(self):
        for change in ({"condition": "reported"}, {"condition": "conditional"}, {"polarity": "negated"},
                       {"polarity": "unclear"}, {"draft_intent": "chase"}, {"date": {"quote": "yesterday"}},
                       {"act": "request", "obligor": "to", "beneficiary": "sender", "draft_intent": "chase"}):
            row = {**self.reminder, "duty": {**self.reminder["duty"], **change}}
            self.assertEqual(writes({**self.mail, "deal_id": DEAL}, owned(), proposals=[row]), [])
        for output in ({"response": SENT, "proposals": []}, {"response": HUMAN, "proposals": [self.reminder]},
                       {"response": SENT, "proposals": [{**self.reminder, "kind": "phase_move"}]},
                       {"response": SENT, "proposals": [self.reminder, self.reminder]}):
            self.assertTrue(route(CONFIG, {}, lambda: None, self.door, lambda *_: output, NOW))
        self.assertEqual(self.posts(), [])

    def test_lost_party_response_reuses_the_plan_only_for_the_same_filed_party_and_promise(self):
        self.mail.update(about=[{"party_id": CLIENT}], filing_review=True)
        self.door.routes["/jobs/proposals"] = lambda _: Reply(503)
        state = {}
        self.assertFalse(route(CONFIG, state, lambda: None, self.door, lambda *_: self.output, NOW))
        [(_, first)] = self.posts()
        self.assertEqual(first["party_id"], CLIENT)
        self.door.routes["/jobs/proposals"] = {"existing": True}
        for change in ("party", "request", "reply", "extra", "revision", "quote", "body", "none"):
            restored = json.loads(json.dumps(state))
            remaining = restored["studio_pending"][DRAFT]["remaining"]
            endpoint, request = remaining[0]
            self.mail["about"] = [{"party_id": COMPANY if change == "party" else CLIENT}]
            if change == "request":
                request["mail"]["duty"].update(act="request", draft_intent="chase")
            if change == "reply":
                remaining[0] = ["/jobs/reply-drafts", request]
            if change == "extra":
                remaining.append([endpoint, request])
            if change == "revision":
                request["mail"]["revision"] = "b" * 64
            if change == "body":
                request["body"] = "Unrelated draft"
            if change == "quote":
                request["mail"]["duty"]["statement"]["start"] = 0
            if change == "none":
                self.page["open_steps"] = [{"id": STEP, "party_id": CLIENT, "what": "Call the designer"}]
            self.assertTrue(route(CONFIG, restored, lambda: None, self.door, self.fail, NOW))
            self.assertEqual(self.posts(), [(endpoint, first)] * (2 if change == "none" else 1))


if __name__ == "__main__":
    unittest.main()
