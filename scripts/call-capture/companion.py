"""Loopback handlers for DoctorCRE's native post-call review."""

import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit
from urllib.request import ProxyHandler, Request, build_opener
from uuid import UUID

from adapter import Capture, CaptureError, ReviewDenied, create_outlook_draft, engine_jobs, NoRedirect, read, replace_private

MODE_HEADER = "X-DoctorCRE-Call-Mode"
GRANT_HEADER = "X-DoctorCRE-Capture-Grant"
RECORDER_HEADER = "X-CARR-Call-Mode"
ORIGINS = {
    "https://app.doctorcre.com",
    "https://doctorcre-app-staging.joe-bookout-carr-us.workers.dev",
    "http://127.0.0.1:8787",
    "http://localhost:8787",
}


class Companion:
    def __init__(self, recordings, jobs, create_draft, recorder=None):
        self.recordings = recordings.resolve()
        self.jobs = jobs
        self.create_draft = create_draft
        self.recorder = recorder

    def capture(self, session):
        directory = (self.recordings / session).resolve()
        if directory.parent != self.recordings or directory.name != session or not directory.is_dir():
            raise CaptureError("Recording unavailable.")
        return Capture(directory, self.jobs)

    def claim(self, capture, index):
        metadata_path = capture.directory / "call-context.json"
        with capture.locked() as state:
            source = state["source"]
            scope = state.get("scope")
            if scope is None:
                metadata = read(metadata_path, {})
                recorded = metadata.get("call_context") or index
                if "deals" not in recorded:
                    raise CaptureError("Recorded deal context is unavailable.")
                scope = {"started_at": metadata["started_at"],
                         "deal_ids": sorted({str(UUID(deal["id"])) for deal in recorded["deals"]})}
                metadata["call_context"] = recorded
                replace_private(metadata_path, metadata)
                state["scope"] = scope
                replace_private(capture.state_path, state)
        response = {"ok": True, "session": capture.directory.name}
        if scope["deal_ids"]:
            capture.claim(scope["started_at"], scope["deal_ids"])
            response["source_session_id"] = source
        return response

    def publish(self, capture, report):
        state = read(capture.state_path, {})
        scope = state.get("scope")
        if scope is None:
            metadata = read(capture.directory / "call-context.json", {})
            index = metadata.get("call_context", {"deals": []})
            self.claim(capture, index)
            scope = read(capture.state_path)["scope"]
        return capture.publish(scope["started_at"], scope["deal_ids"], report)

    def handle(self, method, url, body, grant, origin):
        path = urlsplit(url)
        if (method, path.path) in {("GET", "/api/state"), ("POST", "/api/start"), ("POST", "/api/stop")}:
            if not self.recorder:
                raise CaptureError("Recorder control is unavailable.")
            if path.path != "/api/start":
                return self.recorder(method, path.path, body, origin)
            if body.get("consent_confirmed") is not True or body.get("consent") != "all_participants":
                raise CaptureError("Confirm everyone agreed to recording and a recap before starting.")
            result = self.recorder(method, path.path, {k: v for k, v in body.items() if k != "consent"}, origin)
            if result.get("state") == "recording" and result.get("session"):
                capture = self.capture(result["session"])
                with capture.locked() as state:
                    state["consent"] = body["consent"]
                    replace_private(capture.state_path, state)
            return result
        if method == "GET" and path.path == "/api/engine-capture/status":
            return self.capture(parse_qs(path.query).get("session", [""])[0]).status()
        if method != "POST":
            raise CaptureError("Unknown call capture action.")
        capture = self.capture(body["session"])
        if path.path == "/api/engine-capture/context":
            return self.claim(capture, body)
        capture.authorize_review(grant)
        report = read(capture.directory / "post-call-report.json")
        if report is None:
            return capture.status()
        if path.path == "/api/engine-capture/sync":
            if not capture.status().get("outcome"):
                self.publish(capture, report)
            return {**capture.status(), "report": capture.view(report, grant)}
        parts = path.path.split("/")
        if len(parts) == 6 and parts[1:4] == ["api", "engine-capture", "drafts"] and parts[-1] == "create":
            return capture.create_draft(report, unquote(parts[4]), body["approved_content_hash"], self.create_draft)
        raise CaptureError("Unknown call capture action.")


def listen(companion, port=4682):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def reply(self, status, value=None):
            self.send_response(status)
            self.send_header("Cache-Control", "no-store")
            origin = self.headers.get("Origin")
            if origin in ORIGINS:
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Access-Control-Allow-Private-Network", "true")
                self.send_header("Vary", "Origin")
            if status == 204:
                self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                self.send_header("Access-Control-Allow-Headers",
                                 f"Content-Type, {MODE_HEADER}, {GRANT_HEADER}, {RECORDER_HEADER}")
                self.end_headers()
                return
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(value).encode())

        def dispatch(self):
            self.connection.settimeout(10)
            if self.headers.get_all("Host") != [f"127.0.0.1:{self.server.server_port}"] or self.headers.get("Origin") not in ORIGINS:
                self.reply(403, {"error": "Call companion origin refused."})
                return
            if self.command == "OPTIONS":
                self.reply(204)
                return
            control = self.path in ("/api/state", "/api/start", "/api/stop")
            if not control and self.headers.get(MODE_HEADER) != "1":
                self.reply(403, {"error": "Call companion header required."})
                return
            if control and self.command == "POST" and self.headers.get(RECORDER_HEADER) != "deal-room-v1":
                self.reply(403, {"error": "Recorder header required."})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 <= length <= 256 * 1024:
                    raise ValueError("input size")
                body = json.loads(self.rfile.read(length)) if length else {}
                if not isinstance(body, dict):
                    raise ValueError("input shape")
                result = companion.handle(self.command, self.path, body, self.headers.get(GRANT_HEADER), self.headers.get("Origin"))
                self.reply(200, result)
            except ReviewDenied as error:
                self.reply(403, {"error": str(error)})
            except CaptureError as error:
                self.reply(409, {"error": str(error)})
            except (OSError, KeyError, TypeError, ValueError):
                self.reply(503, {"error": "Local call capture could not finish."})

        do_GET = do_POST = do_OPTIONS = dispatch

    return ThreadingHTTPServer(("127.0.0.1", port), Handler)


def local_recorder(port):
    if not 1 <= port <= 65535 or port == 4682:
        raise ValueError("Recorder control needs a separate loopback port.")
    opener = build_opener(ProxyHandler({}), NoRedirect())

    def request(method, path, body, origin):
        payload = json.dumps(body).encode() if method == "POST" else None
        headers = {"Origin": origin, RECORDER_HEADER: "deal-room-v1", "Content-Type": "application/json"}
        with opener.open(Request(f"http://127.0.0.1:{port}{path}", data=payload, headers=headers), timeout=10) as response:
            return json.load(response)
    return request


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("recordings", type=Path)
    parser.add_argument("--publish", metavar="SESSION")
    parser.add_argument("--recorder-port", type=int, default=4684)
    args = parser.parse_args()
    companion = Companion(args.recordings, engine_jobs(), create_outlook_draft, local_recorder(args.recorder_port))
    if args.publish:
        capture = companion.capture(args.publish)
        companion.publish(capture, read(capture.directory / "post-call-report.json"))
        return
    with listen(companion) as server:
        server.serve_forever()


if __name__ == "__main__":
    main()
