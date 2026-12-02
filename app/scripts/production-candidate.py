"""Select a checked commit; authorize its exact App predecessor inside production."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess

APP = Path(__file__).resolve().parent.parent
SHA = re.compile(r"[0-9a-f]{40}")
VERSION = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")


def command(*args):
    return subprocess.check_output(args, cwd=APP, text=True, timeout=45).strip()


def github(path):
    return json.loads(command("gh", "api", f"repos/{os.environ['GITHUB_REPOSITORY']}/{path}"))


def ancestor(older, newer):
    status = subprocess.run(["git", "merge-base", "--is-ancestor", older, newer],
                            cwd=APP, timeout=30, check=False).returncode
    if status > 1:
        raise ValueError("Git could not establish source ancestry")
    return status == 0


def known(sha):
    return subprocess.run(["git", "cat-file", "-e", f"{sha}^{{commit}}"], cwd=APP,
                          stderr=subprocess.DEVNULL, timeout=30, check=False).returncode == 0


def fields(value):
    sha, version = value.get("source_commit"), value.get("provider_version_id")
    if not isinstance(sha, str) or not SHA.fullmatch(sha) or not isinstance(version, str) or not VERSION.fullmatch(version):
        raise ValueError("Invalid App release identity")
    return sha, version


def public_app():
    value = json.loads(command("curl", "--fail", "--silent", "--show-error",
                               "--max-time", "20", "--header", "x-doctorcre-release-reader: 1",
                               "https://app.doctorcre.com/app-release"))
    if value.get("service") != "doctorcre-app" or value.get("environment") != "production":
        raise ValueError("Invalid App production release")
    return fields(value)


def checked_source():
    repository = os.environ["GITHUB_REPOSITORY"]
    event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
    run = event["workflow_run"]
    sha, run_id, attempt = run["head_sha"], run["id"], run["run_attempt"]
    if (event.get("action") != "completed" or event.get("repository", {}).get("full_name") != repository
            or not isinstance(sha, str) or not SHA.fullmatch(sha)
            or type(run_id) is not int or run_id <= 0 or type(attempt) is not int or attempt <= 0):
        raise ValueError("Invalid check completion identity")

    def trusted(value):
        return (value.get("id") == run_id and value.get("run_attempt") == attempt
                and value.get("head_sha") == sha and value.get("head_branch") == "main"
                and value.get("event") == "push" and value.get("status") == "completed"
                and value.get("conclusion") == "success" and value.get("name") == "check"
                and value.get("path") == ".github/workflows/check.yml"
                and (value.get("head_repository") or {}).get("full_name") == repository
                and (value.get("repository") or {}).get("full_name") == repository)

    if not trusted(run):
        raise ValueError("Completion is not a successful same-repository main push check")
    if not trusted(github(f"actions/runs/{run_id}")):
        raise ValueError("Latest check attempt no longer matches successful completion")
    if command("git", "rev-parse", "HEAD") != sha:
        raise ValueError("Checkout differs from the checked source")
    command("git", "fetch", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main")
    main = command("git", "rev-parse", "origin/main")
    if not ancestor(sha, main):
        raise ValueError("Checked source is outside current main")
    return sha, main


def disposition(source, main, live, *, authorize):
    sha, version = live
    if known(sha):
        if not ancestor(sha, main):
            raise ValueError("Live App source is unrelated to main")
        return "eligible" if ancestor(sha, source) else "skipped-superseded"
    if not authorize:
        return "needs-legacy-authorization"
    pinned = re.findall(r"^Legacy App source: ([0-9a-f]{40})$", (APP / "IMPORT-SOURCE.md").read_text(), re.MULTILINE)
    if (pinned != [sha] or os.environ.get("APP_LEGACY_SOURCE_SHA") != sha
            or os.environ.get("APP_LEGACY_VERSION_ID") != version):
        raise ValueError("Live App does not match the frozen legacy SHA and version")
    return "eligible"


def engine_current(lane, baseline, source, main):
    if not SHA.fullmatch(baseline) or not ancestor(baseline, main):
        raise ValueError("Engine deploy baseline is outside current main")
    name = "doctorcre-engine-staging" if lane == "staging" else "doctorcre-engine"
    if not ancestor(baseline, source):
        return False
    try:
        health = json.loads(command("curl", "--fail", "--silent", "--show-error", "--max-time", "15",
                                    f"https://{name}.joe-bookout-carr-us.workers.dev/health"))
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired, json.JSONDecodeError):
        health = {}
    if not isinstance(health, dict) or health.get("ok") is not True:
        print(f"Engine {lane} public health unavailable; provider identity must prove forward ancestry")
        return True
    if not VERSION.fullmatch(health.get("version", "")):
        raise ValueError(f"Invalid Engine {lane} version identity")
    release = health.get("release", "")
    if SHA.fullmatch(release):
        if not ancestor(release, main):
            raise ValueError(f"Live Engine {lane} source is outside current main")
        if not ancestor(release, source):
            return False
    elif release and (not re.fullmatch("[0-9a-f]{7}", release) or not baseline.startswith(release)):
        raise ValueError(f"Live legacy Engine {lane} tag disagrees with its healthy deploy")
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--authorize", action="store_true")
    parser.add_argument("--engine-source")
    parser.add_argument("--engine-staging-source")
    args = parser.parse_args()
    source, main_sha = checked_source()
    live = public_app()
    result = disposition(source, main_sha, live, authorize=args.authorize)
    for lane, baseline in (("production", args.engine_source), ("staging", args.engine_staging_source)):
        if baseline and not engine_current(lane, baseline, source, main_sha):
            result = "skipped-superseded"
    if args.authorize and result != "eligible":
        raise ValueError("Candidate was superseded before publication")
    with Path(os.environ["GITHUB_OUTPUT"]).open("a") as output:
        output.write(f"source_commit={source}\ndisposition={result}\n"
                     f"live_source={live[0]}\nlive_version={live[1]}\n")
    print(f"{result}: {source}")


if __name__ == "__main__":
    main()
