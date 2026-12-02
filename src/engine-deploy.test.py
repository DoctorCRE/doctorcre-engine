import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "deploy-engine.sh"
SOURCE = "1" * 40
BEFORE = "00000000-0000-4000-8000-000000000001"
AFTER = "00000000-0000-4000-8000-000000000002"
OLD = "2" * 40

MOCK = r"""#!/usr/bin/env python3
import json
import os
from pathlib import Path
import sys
tool = Path(sys.argv[0]).name
config = Path("state.json")
state = json.loads(config.read_text())
args = sys.argv[1:]
command = " ".join(args[:2])
with open("calls.jsonl", "a") as trace:
    trace.write(json.dumps([tool, *args]) + "\n")
if tool == "curl":
    preview = "preview.workers.dev" in args[-1]
    current = state["after"] if preview else state["active"]
    bad = state["fail"] == ("preview" if preview else "live") and current == state["after"]
    version = state["prior"] if not preview and current == state["after"] and state["fail"] == "wrong-version" else current
    print(json.dumps(dict(ok=not bad, version=version,
                         release=state["source"] if current == state["after"] else state["old"])))
elif tool == "wrangler":
    if command == "deployments status":
        print(json.dumps(dict(versions=[dict(percentage=100, version_id=state["active"])])))
    elif command == "versions view":
        print(json.dumps(dict(id=args[2], annotations={"workers/tag": state["provider_tag"]})))
    elif command == "versions upload" or args[0] == "deploy":
        assert args[args.index("--tag")+1] == state["source"]
        if command == "versions upload":
            result = dict(type="version-upload", version_id=state["after"])
            if state["preview"]:
                result["preview_url"] = "https://preview.workers.dev"
        else:
            result = dict(type="deploy", version_id=state["after"])
            assert "crons" not in Path(args[args.index("--config")+1]).read_text()
            state["active"] = state["after"]
        Path(os.environ["WRANGLER_OUTPUT_FILE_PATH"]).write_text(json.dumps(result))
    elif command == "versions deploy":
        state["active"] = args[2].split("@")[0]
    elif args[0] == "rollback":
        state["active"] = args[1]
    elif command != "triggers deploy":
        sys.exit(98)
config.write_text(json.dumps(state))
"""


class Deploy(unittest.TestCase):
    def ship(self, lane, mode, *, failure=None, current=BEFORE, recovery=None, preview=True):
        with tempfile.TemporaryDirectory() as temp:
            cwd = Path(temp)
            bin = cwd / "node_modules/.bin"
            bin.mkdir(parents=True)
            module = cwd / "node_modules/wrangler"
            module.mkdir()
            (module / "index.js").write_text(
                'exports.experimental_readRawConfig = () => ({ rawConfig: {triggers: {crons: ["*"]} } });')
            for name in ("wrangler", "curl", "sleep"):
                script = bin / name
                script.write_text(MOCK if name != "sleep" else "#!/bin/sh\nexit 0\n")
                script.chmod(0o755)
            source = SOURCE
            argument = BEFORE
            provider_tag = ""
            if mode == "capture":
                def git(*args):
                    return subprocess.check_output(["git", *args], cwd=cwd, text=True).strip()
                git("init", "-q", "-b", "main")
                for message in ("captured", "descendant"):
                    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
                        "-c", "commit.gpgSign=false", "commit", "--allow-empty", "-qm", message)
                argument = git("rev-parse", "HEAD^")
                source = git("rev-parse", "HEAD")
                if recovery == "ancestor":
                    provider_tag = argument
                elif recovery == "older-candidate":
                    provider_tag = source
                    source = argument
            state = cwd / "state.json"
            state.write_text(json.dumps(dict(active=current, after=AFTER, prior=BEFORE, source=source,
                                             old=OLD, provider_tag=provider_tag, fail=failure, preview=preview)))
            output = cwd / "github-output"
            child = subprocess.run(
                ["bash", SCRIPT, lane, str(mode).lower(), argument],
                env={**os.environ, "PATH": f"{bin}:{os.environ['PATH']}", "SOURCE_SHA": source,
                     "RUNNER_TEMP": temp, "GITHUB_OUTPUT": str(output)},
                cwd=cwd, text=True, capture_output=True, timeout=10, check=False)
            calls = [json.loads(line) for line in (cwd / "calls.jsonl").read_text().splitlines()]
            return child, calls, json.loads(state.read_text())["active"], output.read_text() if output.exists() else ""

    def test_exact_preview_and_live_health_precede_triggers(self):
        child, calls, active, output = self.ship("staging", False)
        self.assertEqual(child.returncode, 0, child.stderr + child.stdout)
        self.assertEqual(active, AFTER)
        self.assertEqual(output.strip(), f"version={AFTER}")
        preview = next(i for i, args in enumerate(calls) if "https://preview.workers.dev/health" in args)
        promote = next(i for i, args in enumerate(calls) if args[:3] == ["wrangler", "versions", "deploy"])
        health = next(i for i, args in enumerate(calls) if i > promote and args[0] == "curl")
        triggers = next(i for i, args in enumerate(calls) if args[:3] == ["wrangler", "triggers", "deploy"])
        self.assertLess(preview, promote)
        self.assertLess(health, triggers)

    def test_bad_preview_leaves_traffic_untouched(self):
        child, calls, active, _ = self.ship("staging", False, failure="preview")
        self.assertEqual(child.returncode, 1)
        self.assertEqual(active, BEFORE)
        self.assertFalse(any(args[:3] == ["wrangler", "versions", "deploy"] for args in calls))

    def test_bad_live_version_restores_the_captured_version(self):
        child, calls, active, _ = self.ship("production", False, failure="wrong-version")
        self.assertEqual(child.returncode, 1)
        self.assertEqual(active, BEFORE)
        self.assertTrue(any(args[:3] == ["wrangler", "rollback", BEFORE] for args in calls))
        self.assertFalse(any(args[:3] == ["wrangler", "triggers", "deploy"] for args in calls))

    def test_missing_preview_uses_a_direct_deploy_then_checks_health_before_triggers(self):
        for lane in ("staging", "production"):
            with self.subTest(lane=lane):
                child, calls, active, output = self.ship(lane, False, preview=False)
                self.assertEqual(child.returncode, 0, child.stderr + child.stdout)
                self.assertEqual(active, AFTER)
                self.assertEqual(output.strip(), f"version={AFTER}")
                direct = next(i for i, args in enumerate(calls) if args[:2] == ["wrangler", "deploy"])
                self.assertEqual(calls[direct + 1][0], "curl")
                self.assertEqual(calls[direct + 2][:3], ["wrangler", "triggers", "deploy"])

    def test_missing_preview_does_not_make_a_failed_live_check_forward_only(self):
        for lane in ("staging", "production"):
            with self.subTest(lane=lane):
                child, calls, active, _ = self.ship(lane, False, failure="live", preview=False)
                self.assertEqual(child.returncode, 1)
                self.assertEqual(active, BEFORE)
                self.assertTrue(any(args[:3] == ["wrangler", "rollback", BEFORE] for args in calls))
                self.assertNotIn("migration recovery", child.stdout)

    def test_failed_migration_never_rolls_back(self):
        child, calls, active, _ = self.ship("production", True, failure="live")
        self.assertEqual(child.returncode, 1)
        self.assertEqual(active, AFTER)
        self.assertIn("migration recovery is forward only", child.stdout)
        self.assertFalse(any(args[:2] == ["wrangler", "rollback"] for args in calls))

    def test_drift_refuses_deployment_before_upload(self):
        child, calls, active, _ = self.ship("production", False, current=AFTER)
        self.assertEqual(child.returncode, 1)
        self.assertEqual(active, AFTER)
        self.assertEqual([args[:3] for args in calls], [["wrangler", "deployments", "status"]])


    def test_capture_can_prove_a_forward_fix_when_public_health_is_down(self):
        child, calls, active, output = self.ship("production", "capture", failure="live", current=AFTER, recovery="ancestor")
        self.assertEqual(child.returncode, 0, child.stderr + child.stdout)
        self.assertEqual(output.strip(), f"production={AFTER}")
        self.assertEqual(active, AFTER)
        self.assertEqual([call[:3] for call in calls[:2]],
                         [["wrangler", "deployments", "status"], ["wrangler", "versions", "view"]])

    def test_capture_refuses_an_older_candidate_and_an_unhealthy_untagged_worker(self):
        for recovery in ("older-candidate", None):
            with self.subTest(recovery=recovery):
                child, _, active, output = self.ship("production", "capture", failure="live", current=AFTER, recovery=recovery)
                self.assertNotEqual(child.returncode, 0)
                self.assertEqual(active, AFTER)
                self.assertEqual(output, "")


if __name__ == "__main__":
    unittest.main(verbosity=2)
