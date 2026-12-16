from collections import defaultdict
from contextlib import closing, contextmanager
import ctypes
from dataclasses import dataclass
from datetime import datetime, timezone
import os
from pathlib import Path
import plistlib
import re
import sqlite3
import stat
import subprocess
import tempfile
import time


ADDRESS = re.compile(r"[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+")
SENT_FOLDERS = {"sent", "sent items", "sent mail"}
CACHE_PATH = re.compile(r"~/Files/S0/\d+/Attachments/\d+/[^/\\:\x00-\x1f\x7f]+")


def addresses(text):
    return tuple(dict.fromkeys(a.lower() for a in ADDRESS.findall(text or "")))


def iso(stamp):
    return datetime.fromtimestamp(stamp, timezone.utc).isoformat()


def ensure_outlook(running, launch, pause, attempts=30):
    if running():
        return
    launch()
    for _ in range(attempts):
        if running():
            return
        pause(1)
    raise RuntimeError("outlook_start_timeout")


OUTLOOK_PROCESS = '/Microsoft Outlook[.]app/Contents/MacOS/Microsoft Outlook$'


def start_outlook(run=subprocess.run, pause=time.sleep):
    def running():
        result = run(["/usr/bin/pgrep", "-f", "-u", str(os.getuid()), OUTLOOK_PROCESS],
                     capture_output=True, timeout=10)
        if result.returncode not in {0, 1}:
            raise RuntimeError("outlook_process_check_failed")
        return result.returncode == 0

    def launch():
        run(["/usr/bin/open", "-g", "-a", "Microsoft Outlook"],
            check=True, capture_output=True, timeout=20)

    ensure_outlook(running, launch, pause)


@dataclass
class Snapshot:
    messages: list[dict]
    sent: list[dict]
    events: list[dict]
    meta: dict
    attachments: list[dict]


def folder_path(folders, ident):
    parts, seen = [], set()
    while ident is not None and ident in folders and ident not in seen:
        seen.add(ident)
        folder = folders[ident]
        if not folder["name"]:
            return ""
        parts.append(folder["name"])
        status = folder.get("parent_status", "folder" if folder.get("parent_id") else "top")
        if status == "top":
            return "/".join(reversed(parts))
        if status != "folder":
            return ""
        ident = folder.get("parent_id")
    return ""


def object_fields(db, tables):
    if not {"message_keys", "message_objects"} <= tables:
        return {}
    recipients = defaultdict(lambda: defaultdict(list))
    if "recipients" in tables:
        for key, kind, address in db.execute(
                "select local_key, kind, address from recipients where kind in ('to', 'cc') order by position"):
            recipients[key][kind].append(address)
    result = {}
    for row in db.execute("""
        select o.*, k.message_id from message_objects o join (
            select message_id, min(local_key) as local_key from message_keys
            group by message_id having count(distinct local_key) = 1
        ) k using (local_key)
    """):
        fields = {name: row[name] for name in ("subject", "conversation_id", "sender", "account_id", "folder_id")
                  if row[name] is not None and row[name] != ""}
        if row["recipients_status"] == "listed" and recipients[row["local_key"]]:
            for kind, field in (("to", "recipients"), ("cc", "cc")):
                fields[field] = ", ".join(recipients[row["local_key"]][kind])
        result[row["message_id"]] = fields
    return result


def read_snapshot(database: Path, config) -> Snapshot:
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        db.row_factory = sqlite3.Row
        folders = {row["id"]: dict(row) for row in db.execute("select * from folders")}
        linked = defaultdict(list)
        for ident, folder in db.execute("select message_id, folder_id from message_folders"):
            linked[ident].append(folder)
        tables = {name for name, in db.execute("select name from sqlite_master where type='table'")}
        projected = object_fields(db, tables)
        messages, sent = [], []
        for row in db.execute("select * from messages"):
            item = dict(row)
            fields = projected.get(row["id"], {})
            if fields.get("sender") and fields["sender"].lower() != (item["sender"] or "").lower():
                item["sender_name"] = None
            item.update(fields)
            folder_ids = linked[row["id"]]
            owners = {folders.get(folder, {}).get("account_id") for folder in folder_ids}
            account, folder = item.get("account_id"), item.get("folder_id")
            typed = (account == config.account_id and folder is not None
                     and folders.get(folder, {"account_id": account})["account_id"] == account)
            scoped = owners == {config.account_id} and not item["folder_links_unresolved"]
            if account not in {None, config.account_id} or not (scoped or typed and owners <= {None, account}):
                continue
            item["folders"] = [folder_path(folders, folder) for folder in folder_ids]
            messages.append(item)
            if (scoped and item["sent_item_id"] and (item["sender"] or "").lower() == config.account
                    and all(path.lower() in SENT_FOLDERS for path in item["folders"])):
                sent.append(item)
        if not sent:
            raise RuntimeError("outlook_mailbox_scope_unverified")
        admitted = {item["id"] for item in messages}
        attached = []
        if {"attachments", "message_keys"} <= tables:
            attached = [dict(row) for row in db.execute("""
                select a.*, k.message_id from attachments a join (
                    select local_key, min(message_id) as message_id from message_keys
                    group by local_key having count(distinct message_id) = 1
                ) k on k.local_key = a.message_key
            """) if row["message_id"] in admitted]
        attendees = defaultdict(list)
        for ident, name, address in db.execute("select event_id, name, email from event_attendees"):
            attendees[ident].append((name, (address or "").lower()))
        events = [dict(row) | {"attendees": attendees[row["id"]]} for row in db.execute("select * from events")]
        meta = dict(db.execute("select key, value from meta"))
        return Snapshot(messages, sent, events, meta, attached)


def regular_source(root, relative):
    path = root
    for part in relative.parts:
        if part in {".", "..", "/"}:
            raise ValueError("invalid_outlook_path")
        path = path / part
        if path.is_symlink():
            raise ValueError("outlook_source_symlink")
    info = path.stat()
    if not stat.S_ISREG(info.st_mode):
        raise ValueError("outlook_source_not_regular")
    return path, info.st_size


def clone_file(source, target):
    clone = ctypes.CDLL(None, use_errno=True).clonefile
    clone.argtypes = (ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int)
    clone.restype = ctypes.c_int
    no_symlinks = 0x0001 | 0x0008
    if clone(os.fsencode(source), os.fsencode(target), no_symlinks):
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code))
    if not stat.S_ISREG(target.lstat().st_mode):
        raise ValueError("outlook_clone_not_regular")
    target.chmod(0o600)


@contextmanager
def snapshot(config, run=subprocess.run, clone=clone_file):
    with tempfile.TemporaryDirectory(prefix="work-", dir=config.work_root) as directory:
        work = Path(directory)
        files, copy, database = work / "Files", work / "store.hxd", work / "store.db"
        files.mkdir(mode=0o700)
        source, _ = regular_source(config.profile, Path("HxStore.hxd"))
        clone(source, copy)
        for sidecar in config.profile.glob("Files/S0/*/EFMData/*.dat"):
            relative = sidecar.relative_to(config.profile)
            try:
                source, _ = regular_source(config.profile, relative)
                target = work / relative
                target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                clone(source, target)
            except FileNotFoundError:
                continue
        run([str(config.decoder), "db", str(copy), str(database), str(files)],
            check=True, capture_output=True, timeout=900)
        decoded = read_snapshot(database, config)

        def attachment(path):
            if not isinstance(path, str) or not CACHE_PATH.fullmatch(path):
                return None
            if path.rsplit("/", 1)[1] in {".", ".."}:
                return None
            relative = Path(path[2:])
            try:
                source, size = regular_source(config.profile, relative)
                if not 0 < size <= 25 * 1024 * 1024:
                    return None
                target = work / relative
                target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                if not target.exists():
                    clone(source, target)
                with target.open("rb") as file:
                    return file.read(25 * 1024 * 1024 + 1)
            except FileNotFoundError:
                return None

        yield decoded, attachment


def sender_ready(config, run=subprocess.run):
    preferences = plistlib.loads((config.profile / "ProfilePreferences.plist").read_bytes())
    account = preferences.get("DefaultAccountIdentifier") or ""
    if not account.casefold().startswith(config.account + "_"):
        raise RuntimeError("outlook_default_sender_mismatch")
    observation = run(["/usr/sbin/ioreg", "-c", "IOHIDSystem"], capture_output=True,
                      check=True, text=True, timeout=15)
    idle = re.search(r'"HIDIdleTime" = (\d+)', observation.stdout)
    if not idle:
        raise RuntimeError("studio_idle_time_unavailable")
    return int(idle[1]) >= 300 * 10**9


def automation_error(error):
    if isinstance(error, subprocess.TimeoutExpired):
        return "outlook_automation_timeout"
    if isinstance(error, subprocess.CalledProcessError):
        stderr = error.stderr or ""
        if isinstance(stderr, bytes):
            stderr = stderr.decode(errors="replace")
        if stderr.rstrip().endswith("(-1743)"):
            return "outlook_automation_denied"
    return "outlook_automation_unavailable"


def outlook_automation_ready(run=subprocess.run, timeout=10) -> bool:
    try:
        run(["/usr/bin/osascript", "-e", 'tell application "Microsoft Outlook" to return working offline'],
            check=True, capture_output=True, timeout=timeout)
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired, OSError) as error:
        print(f"outlook-outbox {automation_error(error)}", flush=True)
        return False
    return True


def script_string(value):
    tokens = {"\n": "linefeed", "\r": "return", "\t": "tab"}
    parts = re.split(r"([\n\r\t])", value)
    return "(" + " & ".join(tokens.get(part, '"' + part.replace("\\", "\\\\").replace('"', '\\"') + '"')
                             for part in parts) + ")"


def press_outlook(draft, run=subprocess.run, attachments=()):
    subject, body, recipient = (script_string(draft[name]) for name in ("subject", "body", "to"))
    cc_value = (draft.get("cc") or "").strip()
    cc_line = ""
    cc_count = 0
    if cc_value:
        cc_line = f"\n            make new cc recipient at draftMessage with properties {{email address:{{address:{script_string(cc_value)}}}}}"
        cc_count = 1
    if any(not Path(path).is_absolute() for path in attachments):
        raise ValueError("attachment_path_not_absolute")
    files = "".join(f"set attachmentFile{index} to POSIX file {script_string(str(path))}\n"
                    for index, path in enumerate(attachments))
    attach = "".join(f"            make new attachment at draftMessage with properties {{file:attachmentFile{index}}}\n"
                     for index in range(len(attachments)))
    script = f'''{files}tell application "Microsoft Outlook"
        set draftMessage to make new outgoing message with properties {{subject:{subject}, plain text content:{body}}}
        try
            make new to recipient at draftMessage with properties {{email address:{{address:{recipient}}}}}{cc_line}
{attach}            if (count of to recipients of draftMessage) is not 1 then error "Unexpected To count"
            if (count of cc recipients of draftMessage) is not {cc_count} then error "Unexpected Cc count"
            if (count of bcc recipients of draftMessage) is not 0 then error "Unexpected Bcc count"
            if (count of attachments of draftMessage) is not {len(attachments)} then error "Unexpected attachment count"
        on error
            try
                delete draftMessage
            on error
                return "abort_cleanup_failed"
            end try
            return "aborted_before_dispatch"
        end try
        send draftMessage
        return "pressed"
    end tell
    '''
    reply = run(["/usr/bin/osascript", "-"], input=script, capture_output=True,
                check=True, timeout=120, text=True)
    return reply.stdout.strip()
