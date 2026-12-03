import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "deploy-baseline.py"
LEGACY = "a" * 40
COMBINED = "b" * 40
WRONG_WORKFLOW_HEAD = "c" * 40


class Baseline(unittest.TestCase):
    def baseline(self, runs, steps):
        with tempfile.TemporaryDirectory() as directory:
            gh = Path(directory, "gh")
            gh.write_text(f"""#!/usr/bin/env python3
import sys
if sys.argv[2].startswith("repos/Example/monorepo/actions/workflows/deploy.yml/runs?"):
    print({json.dumps([dict(workflow_runs=runs)])!r})
elif sys.argv[2] == "repos/Example/monorepo/actions/runs/2/attempts/3/jobs?per_page=100":
    print({json.dumps(dict(jobs=[dict(name="Publish Workers", steps=steps)]))!r})
else:
    sys.exit(99)
""")
            gh.chmod(0o755)
            return subprocess.run(
                ["python3", SCRIPT],
                env={**os.environ, "PATH": f"{directory}:{os.environ['PATH']}",
                     "GITHUB_REPOSITORY": "Example/monorepo", "GITHUB_RUN_ID": "3"},
                cwd=directory, text=True, capture_output=True, timeout=10, check=False)

    def legacy(self):
        return dict(id=1, event="push", conclusion="success", head_sha=LEGACY,
                    run_started_at="2000-01-01T00:00:01Z", created_at="2000-01-01T00:00:00Z")

    def combined(self):
        return dict(id=2, event="workflow_run", run_attempt=3, conclusion="failure",
                    head_sha=WRONG_WORKFLOW_HEAD, display_title=f"deploy {COMBINED}",
                    run_started_at="2000-01-01T00:00:02Z", created_at="2000-01-01T00:00:00Z")

    def test_legacy_push_is_baseline(self):
        result = self.baseline([self.legacy()], [])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(set(result.stdout.splitlines()), {f"production={LEGACY}", f"staging={LEGACY}"})

    def test_combined_engine_verification_carries_the_baseline_after_an_app_failure(self):
        result = self.baseline([self.legacy(), self.combined()],
                               [dict(name="Engine production verified", conclusion="success")])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(set(result.stdout.splitlines()), {f"production={COMBINED}", f"staging={LEGACY}"})

    def test_skipped_combined_run_does_not_replace_the_baseline(self):
        run = {**self.combined(), "conclusion": "success"}
        result = self.baseline([self.legacy(), run], [dict(name="Engine production verified", conclusion="skipped")])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(set(result.stdout.splitlines()), {f"production={LEGACY}", f"staging={LEGACY}"})

    def test_missing_baseline_fails_closed(self):
        result = self.baseline([], [])
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("No previous healthy Engine deploy", result.stderr)


if __name__ == "__main__":
    unittest.main(verbosity=2)
