"""Best-effort job heartbeat reporting to the Engine's System health ledger."""

from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path
import re
import subprocess
import sys

import transport


JOB_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9_.-]{0,79}$")
FAILURE_KIND_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,80}$")
COMMIT_SHA_RE = re.compile(r"^[0-9a-f]{7,40}$")
HEARTBEAT_ACTOR = "job_health"
_UNSET = object()


def sanitize_failure_kind(raw) -> str:
    if isinstance(raw, str) and FAILURE_KIND_RE.fullmatch(raw):
        return raw
    return "unknown"


@lru_cache(maxsize=8)
def resolve_commit_sha(repo_dir: str | None = None) -> str | None:
    target = repo_dir or str(Path(__file__).resolve().parent)
    try:
        result = subprocess.run(
            ["git", "-C", target, "rev-parse", "HEAD"],
            capture_output=True,
            text=True,
            timeout=2,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if result.returncode != 0:
        return None
    sha = result.stdout.strip().lower()
    return sha if COMMIT_SHA_RE.fullmatch(sha) else None


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)


def build_heartbeat(
    *,
    job_name: str,
    outcome: str,
    started_at: datetime,
    finished_at: datetime,
    failure_kind: str | None = None,
    commit_sha: str | None = None,
    expected_interval_minutes: int | None = None,
) -> dict:
    if not isinstance(job_name, str) or not JOB_NAME_RE.fullmatch(job_name):
        raise ValueError("invalid_job_name")
    if outcome not in ("ok", "failed"):
        raise ValueError("invalid_outcome")
    started = _aware(started_at)
    finished = _aware(finished_at)
    if finished < started:
        finished = started
    payload: dict = {
        "job_name": job_name,
        "outcome": outcome,
        "started_at": started.isoformat(),
        "finished_at": finished.isoformat(),
    }
    if outcome == "failed":
        payload["failure_kind"] = sanitize_failure_kind(failure_kind)
    if isinstance(commit_sha, str):
        sha = commit_sha.strip().lower()
        if COMMIT_SHA_RE.fullmatch(sha):
            payload["commit_sha"] = sha
    if type(expected_interval_minutes) is int and 1 <= expected_interval_minutes <= 43_200:
        payload["expected_interval_minutes"] = expected_interval_minutes
    return payload


def report_job_heartbeat(
    engine: transport.Engine,
    *,
    job_name: str,
    outcome: str,
    failure_kind: str | None = None,
    expected_interval_minutes: int | None = None,
    started_at: datetime | None = None,
    finished_at: datetime | None = None,
    for_user: str | None = None,
    commit_sha=_UNSET,
) -> bool:
    try:
        now = datetime.now(timezone.utc)
        finished = finished_at or now
        started = started_at or finished
        sha = resolve_commit_sha() if commit_sha is _UNSET else commit_sha
        payload = build_heartbeat(
            job_name=job_name,
            outcome=outcome,
            started_at=started,
            finished_at=finished,
            failure_kind=failure_kind,
            commit_sha=sha,
            expected_interval_minutes=expected_interval_minutes,
        )
        status, _ = engine.call(HEARTBEAT_ACTOR, "POST", "heartbeat", body=payload, for_user=for_user)
        if 200 <= status < 300:
            return True
        sys.stderr.write(f"heartbeat failed for {job_name}: HTTP_{status}\n")
        return False
    except (transport.RequestError, ValueError, TypeError, OSError) as error:
        sys.stderr.write(f"heartbeat failed for {job_name}: {type(error).__name__}\n")
        return False
