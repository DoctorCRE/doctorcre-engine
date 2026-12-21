"""Run one Studio nightly slot, report its exit, and scan for missed runs."""

import argparse
from contextlib import closing, contextmanager
from datetime import date, datetime, time, timedelta, timezone
import fcntl
import json
import os
from pathlib import Path
import shutil
import signal
import sqlite3
import subprocess
import sys
from uuid import uuid4
from zoneinfo import ZoneInfo

from dispatch import load_config
from heartbeat import report_job_heartbeat
import transport


CENTRAL = ZoneInfo("America/Chicago")
DUE = time(2, 5)
GRACE = timedelta(minutes=30)
RUN_LIMIT = 25 * 60


def emit(**receipt):
    try:
        print(json.dumps(receipt), flush=True)
    except OSError:
        pass


@contextmanager
def locked(root: Path, name: str, *, wait=False):
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (root / f"{name}.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX if wait else fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            yield False
        else:
            yield True


@contextmanager
def ledger(root: Path):
    with closing(sqlite3.connect(root / "nightly.sqlite3")) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS run
                      (day TEXT PRIMARY KEY, started REAL NOT NULL, exit_code INTEGER)""")
        db.execute("""CREATE TABLE IF NOT EXISTS spool
                      (id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload TEXT NOT NULL,
                       delivered INTEGER NOT NULL DEFAULT 0)""")
        db.execute("BEGIN IMMEDIATE")
        yield db


def enqueue(db, event_id, kind, **fields):
    event = {"id": event_id, "kind": kind, **fields}
    db.execute("INSERT OR IGNORE INTO spool (id, kind, payload) VALUES (?, ?, ?)",
               (event_id, kind, json.dumps(event)))


def flush(root: Path, report: dict, priority=None):
    with ledger(root) as db:
        pending = db.execute(
            """SELECT id, payload FROM spool WHERE delivered = 0
               ORDER BY id = ? DESC, rowid LIMIT 10""", (priority,),
        ).fetchall()
    for event_id, payload in pending:
        with locked(root, "deliver", wait=event_id == priority) as acquired:
            if not acquired:
                return
            with ledger(root) as db:
                if db.execute("SELECT delivered FROM spool WHERE id = ?", (event_id,)).fetchone()[0]:
                    continue
            headers = {"Idempotency-Key": event_id}
            if report.get("token"):
                headers["Authorization"] = f"Bearer {report['token']}"
            try:
                status, _ = transport.request("POST", report["url"], headers, json.loads(payload))
            except (transport.RequestError, ValueError):
                status = 0
            if not 200 <= status < 300:
                emit(status="spooled", id=event_id, http_status=status)
                return
            with ledger(root) as db:
                db.execute("UPDATE spool SET delivered = 1 WHERE id = ?", (event_id,))


def stop_child(process):
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    process.wait()


def child_exit(command):
    process = subprocess.Popen(command, start_new_session=True)
    try:
        code = process.wait(timeout=RUN_LIMIT)
    except subprocess.TimeoutExpired:
        stop_child(process)
        return 124
    except Stopped:
        stop_child(process)
        raise
    return code if code >= 0 else 128 - code


class Stopped(Exception):
    def __init__(self, signum, _frame):
        self.code = 128 + signum


def _exit_failure_kind(code: int) -> str:
    if code == 124:
        return "timeout"
    if code == 127:
        return "spawn_error"
    return f"exit_{code}"


def run(root: Path, day: date, command, report: dict, *, retry=False, engine=None):
    with locked(root, "nightly") as acquired:
        if not acquired:
            emit(run_date=day.isoformat(), status="already_running")
            return 0
        slot = day.isoformat()
        with ledger(root) as db:
            previous = db.execute("SELECT exit_code FROM run WHERE day = ?", (slot,)).fetchone()
            if previous is not None and (not retry or previous[0] == 0):
                emit(run_date=slot, status="already_started")
                return 0
            db.execute("INSERT OR REPLACE INTO run VALUES (?, ?, NULL)",
                       (slot, datetime.now(CENTRAL).timestamp()))
        started_at = datetime.now(timezone.utc)
        try:
            code = child_exit(command)
        except OSError:
            code = 127
        except Stopped as stop:
            code = stop.code
        finished_at = datetime.now(timezone.utc)
        event = None
        try:
            with ledger(root) as db:
                db.execute("UPDATE run SET exit_code = ? WHERE day = ?", (code, slot))
                if code:
                    event = f"job-failed-{slot}"
                    enqueue(db, event, "job_failed", run_date=slot, exit_code=code)
                else:
                    outstanding = db.execute(
                        "SELECT id FROM spool WHERE id IN (?, ?) ORDER BY rowid",
                        (f"job-failed-{slot}", f"missed-run-{slot}"),
                    ).fetchall()
                    for (issue,) in outstanding:
                        enqueue(db, f"recovered-{issue}", "recovered", run_date=slot, resolves=issue)
            emit(run_date=slot, status="failed" if code else "succeeded", exit_code=code)
            flush(root, report, event)
        except (OSError, sqlite3.Error):
            emit(run_date=slot, status="local_reporting_failed", exit_code=code)
            code = code or 1
        if engine is not None:
            report_job_heartbeat(
                engine,
                job_name="studio_nightly",
                outcome="ok" if code == 0 else "failed",
                failure_kind=None if code == 0 else _exit_failure_kind(code),
                expected_interval_minutes=1440,
                started_at=started_at,
                finished_at=finished_at,
            )
        return code


def scan(root: Path, report: dict, now: datetime, start_on: date, disk_path: Path | None = None, *, engine=None):
    started_at = datetime.now(timezone.utc)
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    try:
        disk = shutil.disk_usage(disk_path or root)
        if disk[0] == 0:
            disk = None
    except OSError:
        disk = None
    now = now.astimezone(CENTRAL)
    day = now.date()
    due = datetime.combine(day, DUE, CENTRAL)
    if now.timestamp() - due.timestamp() < GRACE.total_seconds():
        day -= timedelta(days=1)
    slot = day.isoformat()
    disk_receipt = {"disk_error": "unavailable"}
    with ledger(root) as db:
        if disk is not None:
            total, _, free = disk
            free_percent = round(free * 100 / total, 1)
            disk_receipt = {"free_percent": free_percent}
            latest = db.execute(
                "SELECT id, kind FROM spool WHERE kind IN ('disk_low', 'disk_recovered') ORDER BY rowid DESC LIMIT 1"
            ).fetchone()
            if free * 10 < total and (latest is None or latest[1] == "disk_recovered"):
                enqueue(db, f"disk-low-{uuid4()}", "disk_low", free_percent=free_percent)
            elif free * 10 >= total and latest and latest[1] == "disk_low":
                enqueue(db, f"recovered-{latest[0]}", "disk_recovered", resolves=latest[0])
        started = db.execute("SELECT started, exit_code FROM run WHERE day = ?", (slot,)).fetchone()
        overdue = started and started[1] is None and now.timestamp() - started[0] > RUN_LIMIT + 60
        if day >= start_on and (started is None or overdue):
            enqueue(db, f"missed-run-{slot}", "missed_run", run_date=slot)
    flush(root, report)
    if engine is not None:
        report_job_heartbeat(
            engine,
            job_name="studio_watchdog",
            outcome="ok" if disk is not None else "failed",
            failure_kind=None if disk is not None else "disk_unavailable",
            expected_interval_minutes=30,
            started_at=started_at,
            finished_at=datetime.now(timezone.utc),
        )
    emit(status="scanned", checked_date=slot, **disk_receipt)
    return int(disk is None)


def _engine_from_config(config: dict):
    raw = config.get("engine")
    if not isinstance(raw, dict):
        return None
    try:
        return transport.Engine(**raw)
    except (TypeError, ValueError):
        return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["nightly", "watchdog", "retry"])
    parser.add_argument("config", type=Path)
    parser.add_argument("--date", type=date.fromisoformat)
    args = parser.parse_args()
    if (args.mode == "retry") != (args.date is not None):
        parser.error("retry requires --date")
    os.umask(0o077)
    try:
        config = load_config(args.config)
        root = Path(config["state_dir"])
        report = config["report"]
        transport.https_url(report["url"])
        engine = _engine_from_config(config)
        now = datetime.now(CENTRAL)
        start_on = date.fromisoformat(config["start_on"])
        if args.mode == "watchdog":
            disk_path = Path(config["disk_path"]) if "disk_path" in config else None
            return scan(root, report, now, start_on, disk_path, engine=engine)
        day = args.date or now.date()
        if day > now.date():
            raise ValueError("future run date")
        if day < start_on:
            emit(run_date=day.isoformat(), status="before_activation")
            return 0
        for signum in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
            signal.signal(signum, Stopped)
        command = [sys.executable, "-B", str(Path(__file__).with_name("dispatch.py")),
                   str(args.config), day.isoformat()]
        return run(root, day, command, report, retry=args.mode == "retry", engine=engine)
    except Stopped as stop:
        return stop.code
    except (OSError, ValueError, sqlite3.Error, TypeError, KeyError):
        emit(status="scheduler_error")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
