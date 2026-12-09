"""Replay a pinned DoctorCRE scenario inside Foreman's offline rig."""

import json
import os
import shutil
import subprocess
import sys
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryFile

STATE = Path("/rig/state.json")
LOADER = Path("/opt/doctorcre/replay-loader.mjs")

RUN_EVENT = r"""
import { readFileSync, writeFileSync } from "node:fs";
const { kind, module, name, inputs, state } = JSON.parse(readFileSync(0, "utf8"));
let outcome;
try {
  const candidate = (await import(module))[name];
  if (kind === "call") {
    const value = await candidate(inputs, state);
    outcome = typeof value?.result === "string" ? value : {
      result: typeof value === "string" ? value : JSON.stringify(value ?? null),
    };
  } else {
    const { url, method, headers, body, env = {} } = inputs;
    const request = new Request(url, {
      method, headers, body: typeof body === "string" ? body : JSON.stringify(body),
    });
    const response = await (typeof candidate === "function"
      ? candidate(request, env) : candidate.fetch(request, env));
    if (!(response instanceof Response)) throw new TypeError("Expected a Response");
    const contentType = response.headers.get("content-type") ?? "";
    const payload = response.body === null ? null
      : /[+/]json(?:;|$)/i.test(contentType) ? await response.json() : await response.text();
    outcome = {
      result: String(response.status),
      effects: { response: { headers: Object.fromEntries(response.headers), body: payload } },
    };
  }
} catch (error) {
  outcome = { result: "raised " + (error instanceof Error ? error.name : "Error") };
}
writeFileSync(Number(process.argv[1]), JSON.stringify({
  result: outcome.result, saved_fields: outcome.saved_fields ?? {}, effects: outcome.effects ?? {},
}));
process.exit(0);
"""


def object_value(value, label):
    if not isinstance(value, dict):
        raise ValueError(f"{label} must be an object")
    return value


def nonempty(value, label):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{label} must be a nonempty string")
    return value


def module_path(candidate, value, populated):
    name = nonempty(value, "module")
    parts = name.split("/")
    if (
        "\\" in name
        or "\0" in name
        or ":" in name
        or any(part in {"", ".", ".."} for part in parts)
    ):
        raise ValueError(f"Invalid candidate module path: {name!r}")
    path = candidate
    for part in parts:
        path /= part
        if path.is_symlink():
            raise ValueError(f"Symlink in candidate module path: {name!r}")
    if populated and not path.is_file():
        raise ValueError(f"Candidate module is missing: {name!r}")
    return path.as_uri()


@dataclass(frozen=True)
class Event:
    row: tuple[str, str, int]
    kind: str
    inputs: dict
    module: str | None
    export: str | None
    next_step: str | None
    transitions: dict

    @property
    def step(self):
        return ".".join(self.row[:2])


def route(events, index, step):
    if step is None:
        return None
    nonempty(step, "next_step")
    for successor in range(index + 1, len(events)):
        if events[successor].step == step:
            return successor
    raise ValueError(f"No event for {step!r} after {events[index].row!r}")


def fixture_events(root):
    candidate = root / "candidate"
    if candidate.is_symlink() or not candidate.is_dir():
        raise ValueError("Expected a regular candidate directory")
    populated = next(candidate.iterdir(), None) is not None
    fixture = object_value(json.loads((root / "fixture.json").read_bytes()), "fixture")
    declared = fixture["events"]
    if not isinstance(declared, list) or not declared:
        raise ValueError("events must be a nonempty list")
    occurrences = Counter()
    events = []
    for spec in declared:
        spec = object_value(spec, "event")
        address = nonempty(spec["stage"], "stage"), nonempty(spec["step"], "step")
        occurrences[address] += 1
        kind = spec["kind"]
        if kind not in ("call", "http", "state"):
            raise ValueError(f"Unknown event kind: {kind!r}")
        allowed = {"stage", "step", "kind", "inputs", "next_step", "transitions"}
        module = export = None
        if kind != "state":
            allowed.update(("module", "export"))
            module = module_path(candidate, spec["module"], populated)
            export = nonempty(spec["export"], "export")
        if unknown := spec.keys() - allowed:
            raise ValueError(f"Unknown event fields: {sorted(unknown)}")
        inputs = object_value(spec["inputs"], "inputs")
        if kind == "http" and "url" not in inputs:
            raise ValueError("HTTP inputs require a url")
        next_step = spec.get("next_step", "")
        if "next_step" in spec and next_step is not None:
            nonempty(next_step, "next_step")
        events.append(
            Event(
                (*address, occurrences[address]),
                kind,
                inputs,
                module,
                export,
                next_step,
                object_value(spec.get("transitions", {}), "transitions"),
            )
        )
    return events, candidate


def replacement(payload, events, index):
    event = events[index]
    row = payload["row"]
    if not isinstance(row, list) or row != list(event.row) or type(row[2]) is not int:
        raise ValueError(f"Replacement row must match {event.row!r}")
    successor = route(events, index, payload["next_step"])
    outcome = object_value(payload["outcome"], "replacement outcome")
    nonempty(outcome["result"], "replacement result")
    object_value(outcome["saved_fields"], "replacement saved_fields")
    object_value(outcome["effects"], "replacement effects")
    return successor, outcome


def preflight(events, payload):
    if shutil.which("node") is None or not os.access(LOADER, os.R_OK):
        raise ValueError("Node and the replay loader are required")
    for index, event in enumerate(events):
        resolve(event.inputs, {"values": {}, "sources": {}}, set())
        if event.next_step != "":
            route(events, index, event.next_step)
        for step in event.transitions.values():
            route(events, index, step)
    indices = {event.row: index for index, event in enumerate(events)}
    requests = payload["replacements"]
    if not isinstance(requests, list):
        raise ValueError("replacements must be a list")
    for request in requests:
        index = indices.get(tuple(request["row"]))
        if index is None:
            raise ValueError(f"Unknown replacement row: {request['row']!r}")
        replacement(request, events, index)


def resolve(value, state, sources):
    if isinstance(value, dict):
        if value.keys() == {"$state"}:
            key = nonempty(value["$state"], "$state")
            if key in state["sources"]:
                sources.add(tuple(state["sources"][key]))
            return state["values"].get(key)
        return {key: resolve(item, state, sources) for key, item in value.items()}
    if isinstance(value, list):
        return [resolve(item, state, sources) for item in value]
    return value


def run_event(event, candidate, inputs, values):
    if event.kind == "state":
        return {"result": "state", "saved_fields": {}, "effects": {}}
    data = dict(
        kind=event.kind,
        module=event.module,
        name=event.export,
        inputs=inputs,
        state=values,
    )
    with TemporaryFile(dir=STATE.parent) as reply:
        fd = reply.fileno()
        subprocess.run(
            [
                "node",
                "--import",
                str(LOADER),
                "--input-type=module",
                "--eval",
                RUN_EVENT,
                str(fd),
            ],
            input=json.dumps(data).encode(),
            pass_fds=(fd,),
            stdout=sys.stderr,
            env={**os.environ, "REPLAY_CANDIDATE": str(candidate)},
            check=True,
        )
        reply.seek(0)
        outcome = json.load(reply)
    if not isinstance(outcome["result"], str):
        raise ValueError("Candidate result must be a string")
    object_value(outcome["saved_fields"], "candidate saved_fields")
    object_value(outcome["effects"], "candidate effects")
    return outcome


def apply_outcome(state, event, index, successor, outcome):
    fields = outcome["saved_fields"]
    state.update(
        last=index,
        cursor=successor,
        result=outcome["result"],
        previous={"values": state["values"], "sources": state["sources"]},
        values={**state["values"], **fields},
        sources={**state["sources"], **dict.fromkeys(fields, event.row)},
    )


def observe(events, candidate, state):
    index = state["cursor"]
    if index is None:
        return {"final_result": state["result"]}
    event = events[index]
    inputs, causes = {}, {}
    for key, value in event.inputs.items():
        sources = set()
        inputs[key] = resolve(value, state, sources)
        if len(sources) == 1:
            (causes[key],) = sources
    outcome = run_event(event, candidate, inputs, state["values"])
    step = event.transitions.get(outcome["result"], event.next_step)
    if step == "":
        successor = index + 1 if index + 1 < len(events) else None
        step = events[successor].step if successor is not None else None
    else:
        successor = route(events, index, step)
    apply_outcome(state, event, index, successor, outcome)
    return dict(row=event.row, inputs=inputs, next_step=step, causes=causes, **outcome)


def main():
    operation, export = sys.argv[1:]
    root = Path(export).resolve()
    events, candidate = fixture_events(root)
    starting = object_value(
        json.loads((root / "starting-state.json").read_bytes()), "starting state"
    )
    payload = json.load(sys.stdin)
    if operation == "preflight":
        preflight(events, payload)
        print("{}")
        return
    state = (
        json.loads(STATE.read_bytes())
        if STATE.exists()
        else {
            "cursor": 0,
            "values": starting,
            "sources": {},
        }
    )
    if operation == "next":
        reply = observe(events, candidate, state)
    elif operation == "replace":
        index = state["last"]
        successor, outcome = replacement(payload, events, index)
        state.update(state["previous"])
        apply_outcome(state, events[index], index, successor, outcome)
        reply = {"next_step": payload["next_step"], "residual_effects": {}}
    else:
        raise ValueError(f"Unknown replay operation: {operation!r}")
    pending = STATE.with_suffix(".pending")
    pending.write_text(json.dumps(state, allow_nan=False), encoding="utf-8")
    pending.replace(STATE)
    print(json.dumps(reply, allow_nan=False))


if __name__ == "__main__":
    main()
