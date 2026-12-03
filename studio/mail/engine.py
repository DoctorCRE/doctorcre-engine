from dataclasses import dataclass, field
import json
import os
from pathlib import Path
import stat
from typing import Callable
from urllib.error import HTTPError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from http.client import HTTPException


@dataclass(frozen=True)
class Reply:
    status: int
    body: dict = field(default_factory=dict)
    data: bytes | None = None
    content_type: str | None = None

    @property
    def ok(self):
        return 200 <= self.status < 300

    @property
    def error(self):
        return self.body.get("error")

    @property
    def retry(self):
        return (self.status in {0, 401, 403, 408, 429} or self.status >= 500
                or self.error in {"unauthorized", "unknown_job", "actor_not_provisioned"})


Door = Callable[[str, str, dict | bytes | None], Reply]


class JobError(RuntimeError):
    pass


def private_file(path: Path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise PermissionError("private_file_required")


def credentials(path, job, owner=None):
    private_file(path)
    values = {}
    for line in path.read_text().splitlines():
        line = line.strip().removeprefix("export ")
        if not line or line.startswith("#"):
            continue
        name, _, value = line.partition("=")
        values[name.strip()] = value.strip().strip("\"'")
    url = urlsplit(values["ENGINE_URL"])
    if (url.scheme != "https" or not url.hostname or url.username or url.password
            or url.query or url.fragment):
        raise ValueError("invalid_engine_url")
    headers = {"Engine-Job": job, "User-Agent": "DoctorCRE-Studio-Mail/1"}
    for header, name in [("CF-Access-Client-Id", "ENGINE_ACCESS_CLIENT_ID"),
                         ("CF-Access-Client-Secret", "ENGINE_ACCESS_CLIENT_SECRET")]:
        value = values[name]
        if not value or not value.isascii() or any(ord(c) <= 32 or ord(c) >= 127 for c in value):
            raise ValueError("invalid_engine_credential")
        headers[header] = value
    if owner:
        headers["Engine-For-User"] = owner
    return url, headers


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def http_door(path, owner, max_bytes=0, opener=None):
    opener = opener or build_opener(NoRedirect()).open

    def call(method, route, payload=None):
        url, headers = credentials(path, "mail_capture", owner)
        if not route.startswith("/jobs/"):
            raise ValueError("invalid_job_route")
        binary = isinstance(payload, bytes)
        download = method == "GET" and "/documents/" in route
        headers["Content-Type"] = "application/octet-stream" if binary else "application/json"
        if payload is not None and not binary:
            payload = json.dumps(payload, ensure_ascii=False).encode()
        request = Request(url.geturl().rstrip("/") + route, data=payload, headers=headers, method=method)
        try:
            with opener(request, timeout=60) as response:
                if download:
                    return Reply(response.status, data=response.read(max_bytes + 1),
                                 content_type=response.headers.get("Content-Type"))
                return Reply(response.status, decode(response.read()))
        except HTTPError as error:
            with error:
                return Reply(error.code, decode(error.read()))
        except (OSError, HTTPException):
            return Reply(0)
    return call


def decode(data):
    try:
        value = json.loads(data)
    except ValueError:
        return {}
    return value if isinstance(value, dict) else {}


def pages(door, route, field, *, owner=None, query=None, after=None):
    used = {after}
    while True:
        params = dict(query or {})
        if after:
            params["after"] = after
        reply = door("GET", route + ("?" + urlencode(params) if params else ""), None)
        rows = reply.body.get(field)
        if not reply.ok or not isinstance(rows, list) or (owner and reply.body.get("owner") != owner):
            raise JobError("job_list_unavailable")
        next_cursor = reply.body.get("next_cursor")
        if next_cursor is not None and (not isinstance(next_cursor, str) or not next_cursor or next_cursor in used):
            raise JobError("invalid_job_cursor")
        yield rows, next_cursor, reply.body
        if next_cursor is None:
            return
        used.add(next_cursor)
        after = next_cursor
