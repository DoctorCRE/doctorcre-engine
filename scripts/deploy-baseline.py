"""Find the latest verified Engine production commit in either deploy workflow shape."""
import json
import os
import re
import subprocess

SHA = re.compile(r"[0-9a-f]{40}")


def api(path, *args):
    repository = os.environ["GITHUB_REPOSITORY"]
    return json.loads(subprocess.check_output(
        ["gh", "api", f"repos/{repository}/{path}", *args], text=True, timeout=90))


def baseline():
    pages = api("actions/workflows/deploy.yml/runs?branch=main&status=completed&per_page=100",
                "--paginate", "--slurp")
    runs = sorted((run for page in pages for run in page["workflow_runs"]),
                  key=lambda run: run["run_started_at"] or run["created_at"], reverse=True)
    healthy = {}
    for run in runs:
        if str(run["id"]) == os.environ.get("GITHUB_RUN_ID"):
            continue
        if run["event"] == "push" and run["conclusion"] == "success" and SHA.fullmatch(run["head_sha"]):
            for lane in ("production", "staging"):
                healthy.setdefault(lane, run["head_sha"])
            return healthy
        match = re.fullmatch(r"deploy ([0-9a-f]{40})", run["display_title"])
        if run["event"] != "workflow_run" or not match:
            continue
        jobs = api(f"actions/runs/{run['id']}/attempts/{run['run_attempt']}/jobs?per_page=100")["jobs"]
        for job in jobs:
            if job["name"] != "Publish Workers":
                continue
            passed = {step["name"] for step in job["steps"] if step["conclusion"] == "success"}
            for lane in ("production", "staging"):
                if f"Engine {lane} verified" in passed:
                    healthy.setdefault(lane, match[1])
        if len(healthy) == 2:
            return healthy
    raise ValueError("No previous healthy Engine deploy found for both lanes")


if __name__ == "__main__":
    for lane, source in baseline().items():
        print(f"{lane}={source}")
