"""Bounded HTTPS requests for the Engine and the incident receiver."""

from dataclasses import dataclass
import json
import subprocess
from urllib.parse import urlsplit


class RequestError(RuntimeError):
    pass


def https_url(url: str):
    parsed = urlsplit(url)
    if (parsed.scheme != "https" or not parsed.hostname or parsed.username is not None
            or parsed.password is not None or parsed.fragment or any(c.isspace() or ord(c) < 32 for c in url)):
        raise ValueError("expected an HTTPS URL")
    return parsed


def request(method: str, url: str, headers: dict[str, str], body: dict | None):
    https_url(url)
    options = [("url", url), ("request", method)]
    for name, value in headers.items():
        if not value or any(ord(c) < 32 or ord(c) > 126 for c in value):
            raise ValueError("invalid request header")
        options.append(("header", f"{name}: {value}"))
    if body is not None:
        options.extend([("header", "Content-Type: application/json"), ("data-binary", json.dumps(body))])
    # Keep private request bodies and credentials out of the process arguments.
    config = "".join(f"{name} = {json.dumps(value, ensure_ascii=False)}\n" for name, value in options)
    try:
        result = subprocess.run(
            ["curl", "--disable", "--silent", "--proto", "=https", "--max-time", "15",
             "--max-filesize", "8388608", "--write-out", "\n%{http_code}", "--config", "-"],
            input=config.encode(), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=20,
        )
        if result.returncode:
            raise RequestError(f"transport exit {result.returncode}")
        data, status = result.stdout.rsplit(b"\n", 1)
        try:
            reply = json.loads(data)
        except ValueError:
            reply = None
        return int(status), reply
    except (OSError, subprocess.TimeoutExpired, ValueError):
        raise RequestError("request did not complete") from None


@dataclass(frozen=True)
class Engine:
    origin: str
    access_id: str
    access_secret: str

    def __post_init__(self):
        parsed = https_url(self.origin)
        if parsed.path.rstrip("/") or parsed.query:
            raise ValueError("expected an Engine origin")

    def call(self, job: str, method: str, path: str, *, body=None, for_user=None):
        headers = {
            "CF-Access-Client-Id": self.access_id,
            "CF-Access-Client-Secret": self.access_secret,
            "Engine-Job": job,
        }
        if for_user is not None:
            headers["Engine-For-User"] = for_user
        return request(method, self.origin.rstrip("/") + "/jobs/" + path, headers, body)
