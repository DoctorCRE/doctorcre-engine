from dataclasses import dataclass
import json
from random import uniform
from queue import Empty, Full, Queue
from threading import Thread
from time import monotonic, sleep
from urllib.parse import urlencode

from .engine import credentials
from .outbox import Pending

RETRY_INTERVAL = 60


@dataclass(frozen=True)
class Cursor:
    epoch: str
    seq: int

    def after(self):
        return f"{self.epoch}:{self.seq}"


def listen(connect, request, *, now=monotonic, pause=sleep, jitter=uniform, errors=(OSError,)):
    cursor, delay = None, 1
    startup_requested = False
    while True:
        try:
            with connect(cursor.after() if cursor else None) as socket:
                ping_at, waiting = now() + 30, False
                while True:
                    remaining = ping_at - now()
                    if remaining <= 0:
                        if waiting:
                            raise ConnectionError("live_heartbeat_timeout")
                        socket.send("ping")
                        ping_at, waiting = now() + 30, True
                        continue
                    try:
                        message = socket.recv(timeout=remaining)
                    except TimeoutError:
                        continue
                    if message == "pong":
                        waiting, delay = False, 1
                        continue
                    try:
                        frame = json.loads(message)
                    except ValueError:
                        continue
                    if not isinstance(frame, dict):
                        continue
                    seq, kind, epoch = frame.get("seq"), frame.get("type"), frame.get("epoch")
                    if type(seq) is not int or not 0 <= seq <= 2**53 - 1:
                        continue
                    if kind in {"reset", "hello"} and isinstance(epoch, str) and epoch and ":" not in epoch:
                        delay = 1
                        starting = cursor is None
                        cursor = Cursor(epoch, seq)
                        if starting or kind == "reset":
                            request()
                            startup_requested = True
                    elif kind == "notice" and cursor is not None and seq > cursor.seq:
                        if frame.get("topic") == "reply_delivery":
                            request()
                        cursor = Cursor(cursor.epoch, seq)
        except errors as error:
            if not startup_requested:
                request()
                startup_requested = True
            print(f"outlook-outbox live reconnect {type(error).__name__}", flush=True)
            pause(jitter(delay / 2, delay))
            delay = min(60, delay * 2)


def retry_sweeps(sweep, wait, *, now=monotonic, idle_interval=600):
    deliver_at, poll_at, backoff = now() + idle_interval, None, RETRY_INTERVAL
    while True:
        due = deliver_at if poll_at is None else min(deliver_at, poll_at)
        notified = wait(max(0, due - now()))
        deliveries = notified or now() >= deliver_at
        try:
            pending = sweep(deliveries=deliveries)
        except Exception as error:
            print(f"outlook-outbox sweep failed {type(error).__name__}", flush=True)
            deliver_at, poll_at = now() + RETRY_INTERVAL, None
            continue
        # Outreach polls every minute; between delivery retries a sweep runs outreach alone.
        poll_at = now() + RETRY_INTERVAL if pending & Pending.POLL else None
        if not deliveries:
            continue
        if pending & Pending.UNRESOLVED:
            print(f"outlook-outbox retrying unresolved delivery in {backoff}s", flush=True)
            deliver_at, backoff = now() + backoff, min(idle_interval, backoff * 2)
        else:
            deliver_at, backoff = now() + idle_interval, RETRY_INTERVAL


def run_live(credential_file, sweep, *, idle_interval=600):
    from websockets.exceptions import WebSocketException
    from websockets.sync.client import connect

    requested = Queue(maxsize=1)

    def request():
        try:
            requested.put_nowait(None)
        except Full:
            pass

    def socket(after):
        try:
            url, headers = credentials(credential_file, "outlook-outbox")
            target = url._replace(scheme="wss", path=url.path.rstrip("/") + "/jobs/live",
                                  query=urlencode({"after": after}) if after else "")
            return connect(target.geturl(), additional_headers=headers, user_agent_header=None, proxy=None, ping_interval=None,
                           open_timeout=20, close_timeout=2, max_size=8192)
        except (ValueError, KeyError):
            raise ConnectionError("outbox_live_credentials_invalid") from None

    def wait(timeout):
        try:
            requested.get(timeout=timeout)
            return True
        except Empty:
            return False

    Thread(target=retry_sweeps, args=(sweep, wait), kwargs={"idle_interval": idle_interval}, daemon=True).start()
    listen(socket, request, errors=(OSError, WebSocketException))
