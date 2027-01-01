from dataclasses import dataclass
from datetime import datetime, timezone
import argparse
import json
import os
from pathlib import Path
import stat
import subprocess
from zoneinfo import ZoneInfo

from .agenda import agenda
from .engine import JobError, http_door, private_file
from .heartbeat import failure_kind_for, report_job_heartbeat
from .intake import capture
from .lead_outreach import lead_outreach_door
from .live import run_live
from .outbox import managed_bindings, sweep
from .outlook import ADDRESS, outlook_automation_ready, press_outlook, sender_ready, snapshot, start_outlook
from .router import classify, route
from .state import locked, read, save


def absolute(value):
    path = Path(value).expanduser()
    if not path.is_absolute():
        raise ValueError("studio_paths_must_be_absolute")
    return path


@dataclass(frozen=True)
class Config:
    owner: str
    account: str
    partner_cc: str
    internal_domain: str
    account_id: int
    timezone: ZoneInfo
    profile: Path
    decoder: Path
    credentials: Path
    intake_state: Path
    router_state: Path
    send_state: Path
    work_root: Path
    claude: Path | None
    model: str
    attachment_max_bytes: int

    @classmethod
    def load(cls, file):
        private_file(file)
        values = json.loads(file.read_text())
        owner, account, partner = values["owner"], values["account"].strip().lower(), values["partner_cc"].strip().lower()
        ident = values["folder_account_id"]
        domain = values["internal_domain"].strip().lower()
        attachment_limit = values.get("attachment_max_bytes", 25 * 1024 * 1024)
        if (owner not in {"joe", "dell"} or not all(ADDRESS.fullmatch(a) for a in (account, partner))
                or account == partner or account.rpartition("@")[2] != domain
                or type(ident) is not int or ident <= 0 or type(attachment_limit) is not int or attachment_limit < 0):
            raise ValueError("studio_mailbox_config_invalid")
        return cls(owner, account, partner, domain, ident, ZoneInfo(values["timezone"]),
                   absolute(values["profile"]), absolute(values["decoder"]), absolute(values["engine_credentials"]),
                   absolute(values["intake_state"]), absolute(values["router_state"]), absolute(values["send_state"]),
                   absolute(values["work_root"]), absolute(values["claude"]) if values.get("claude") else None,
                   values.get("model", "haiku"),
                   attachment_limit)

    @property
    def binding(self):
        return {"schema": "outlook-ledger-binding/v1", "mailbox_owner": self.owner, "mailbox_account": self.account}


def bind(path, config, *, retained=False):
    expected = config.binding
    existing = read(path)
    if existing is not None:
        if existing not in (expected, {**expected, "provenance": "operator_attested"}):
            raise ValueError("studio_state_mailbox_mismatch")
    elif retained:
        raise ValueError("retained_studio_state_requires_mailbox_binding")
    else:
        save(path, expected)


def private_directory(path):
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise PermissionError("studio_private_directory_required")


def now():
    return datetime.now(timezone.utc)


def run_intake(config, door, *, copy=snapshot, start=start_outlook, clock=now):
    home = config.intake_state.parent

    def save_agenda(payload):
        path = home / "agenda.json"
        if path.exists() or path.is_symlink():
            private_file(path)
        save(path, payload)

    private_directory(home)
    with locked(home / "lock") as acquired:
        if not acquired:
            return True
        state = read(config.intake_state, {})
        bind(home / "binding.json", config, retained=bool(state))
        start()
        observed = clock()
        with copy(config) as (copied, load_attachment):
            return capture(config, state, lambda: save(config.intake_state, state), door, copied,
                           observed, load_attachment, bindings=managed_bindings(config), save_agenda=save_agenda)


def run_router(config, door):
    if config.claude is None:
        raise JobError("studio_router_model_required")
    home = config.router_state.parent
    private_directory(home)
    with locked(home / "run.lock") as acquired:
        if not acquired:
            return True
        bind(home / "binding.json", config)
        state = read(config.router_state, {})
        return route(config, state, lambda: save(config.router_state, state), door,
                     lambda mail, deals, steps, today: classify(config.claude, config.model, mail, deals, steps, today),
                     now())


def policy(config, draft, door, run=subprocess.run):
    recipients = sorted({addr for addr in (draft.get("to"), draft.get("cc")) if addr})
    reply = door("POST", "/jobs/mail-contact-policy", {"emails": recipients})
    if not reply.ok:
        raise JobError("studio_contact_policy_unavailable")
    entries = reply.body.get("recipients")
    if not isinstance(entries, list) or any(not isinstance(row, dict) or
            not isinstance(row.get("email"), str) or type(row.get("blocked")) is not bool for row in entries):
        raise JobError("studio_contact_policy_unreadable")
    if (len(entries) != len(recipients) or {r["email"] for r in entries} != set(recipients)):
        raise JobError("studio_contact_policy_unreadable")
    if any(r["blocked"] for r in entries):
        raise JobError("studio_policy_blocks_recipient")
    return sender_ready(config, run)


OUTBOX_INTERVAL_MINUTES = 10
JOB_HEARTBEAT = {
    "intake": ("mail_capture", 10),
    "triage": ("mail_triage", 1440),
    "outbox": ("outlook_outbox", OUTBOX_INTERVAL_MINUTES),
}


def run_outbox(config, door):
    private_directory(config.send_state)
    bind(config.send_state / "binding.json", config)

    def sent():
        with snapshot(config) as (copied, _):
            return copied.sent

    outreach = lead_outreach_door(config.credentials, config.owner)

    def tracked_sweep(deliveries=True):
        started = now()
        try:
            pending = sweep(config, config.send_state, door, sent, press_outlook, lambda draft: policy(config, draft, door), now,
                            outreach=outreach, preflight=outlook_automation_ready, deliveries=deliveries)
        except Exception as error:
            report_job_heartbeat(
                config.credentials,
                job_name="outlook_outbox",
                outcome="failed",
                failure_kind=failure_kind_for(error),
                expected_interval_minutes=OUTBOX_INTERVAL_MINUTES,
                started_at=started,
                finished_at=now(),
                for_user=config.owner,
            )
            raise
        report_job_heartbeat(
            config.credentials,
            job_name="outlook_outbox",
            outcome="ok",
            expected_interval_minutes=OUTBOX_INTERVAL_MINUTES,
            started_at=started,
            finished_at=now(),
            for_user=config.owner,
        )
        return pending

    run_live(config.credentials, tracked_sweep)


def inspect(config):
    with snapshot(config) as (copied, _):
        display = agenda(copied.events, copied.meta, config, now())
        print(json.dumps({"mailbox": config.owner, "messages": len(copied.messages), "sent": len(copied.sent),
                          "attachments": len(copied.attachments), "agenda_items": len(display["items"]),
                          "follow_up_reviews": len(display["follow_up_reviews"])}))


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", required=True, type=absolute)
    parser.add_argument("job", choices=("intake", "outbox", "triage", "inspect"))
    args = parser.parse_args(argv)
    os.umask(0o077)
    started = now()
    config = None
    try:
        config = Config.load(args.config)
        private_directory(config.work_root)
        door = http_door(config.credentials, config.owner, config.attachment_max_bytes)
        if args.job == "inspect":
            inspect(config)
        elif args.job == "outbox":
            run_outbox(config, door)
        else:
            captured = run_intake(config, door) if args.job == "intake" else True
            routed = run_router(config, door)
            unfinished = [phase for phase, done in (("intake", captured), ("routing", routed)) if not done]
            failure = f"{'_and_'.join(unfinished)}_failed" if unfinished else None
            job_name, interval = JOB_HEARTBEAT[args.job]
            report_job_heartbeat(
                config.credentials,
                job_name=job_name,
                outcome="failed" if failure else "ok",
                failure_kind=failure,
                expected_interval_minutes=interval,
                started_at=started,
                finished_at=now(),
                for_user=config.owner,
            )
            print(f"outlook-{args.job} {f'incomplete: {failure}; pending work retained' if failure else 'completed'}", flush=True)
            return 1 if failure else 0
    except (OSError, RuntimeError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        if config is not None and args.job in JOB_HEARTBEAT:
            job_name, interval = JOB_HEARTBEAT[args.job]
            report_job_heartbeat(
                config.credentials,
                job_name=job_name,
                outcome="failed",
                failure_kind=failure_kind_for(error),
                expected_interval_minutes=interval,
                started_at=started,
                finished_at=now(),
                for_user=config.owner,
            )
        code = f" {error}" if isinstance(error, JobError) else ""
        print(f"outlook-{args.job} failed {type(error).__name__}{code}", flush=True)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
