"""Choose cadence successors from Engine records and the approved local rules."""

from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import date, timedelta
from urllib.parse import urlencode
from uuid import NAMESPACE_URL, uuid5

from transport import Engine, RequestError


@dataclass(frozen=True)
class Rule:
    id: str
    lane: str
    subject_type: str
    trigger: str
    interval_days: int
    action_template: str
    status_filter: tuple[str, ...] = ()

    def __post_init__(self):
        if (not self.id or not self.lane or type(self.interval_days) is not int
                or self.interval_days < 0 or not self.action_template.strip()
                or self.subject_type not in ("client", "lead", "vendor")
                or self.trigger not in ("on_complete", "on_date")
                or (self.trigger == "on_date" and (self.lane, self.subject_type) != ("lease_event", "lead"))):
            raise ValueError("invalid cadence rule")

    def allows(self, subject: dict) -> bool:
        status = subject["client_status"]
        if self.subject_type == "lead" and status == "active_deal":
            return False
        return bool(subject["owner_party_id"] and status not in ("cold", "paused")
                    and (not self.status_filter or status in self.status_filter))


def read_collection(engine: Engine, collection: str, **filters):
    query = {"collection": collection, "limit": 500, **filters}
    cursors = set()
    while True:
        status, reply = engine.call("cadence", "GET", "cadence?" + urlencode(query))
        if status != 200:
            raise RequestError(f"HTTP {status}")
        if not isinstance(reply, dict) or not isinstance(reply.get("items"), list):
            raise ValueError("invalid cadence page")
        yield from reply["items"]
        cursor = reply["next_cursor"]
        if cursor is None:
            return
        if not isinstance(cursor, str) or cursor in cursors:
            raise ValueError("invalid cadence cursor")
        cursors.add(cursor)
        query["after"] = cursor


@dataclass(frozen=True)
class Step:
    rule: Rule
    subject: dict
    owner: str
    event_on: date
    milestone_on: date
    due_on: date

    def body(self):
        party = self.subject["id"]
        # Preserve the earlier caller's keys across relocation and late milestone runs.
        key = uuid5(NAMESPACE_URL, f"engine|cadence|{party}|{self.rule.id}|{self.milestone_on}")
        what = self.rule.action_template
        for field, value in (("subject", self.subject["name"]), ("ref", self.subject["ref"] or ""),
                             ("date", self.event_on.isoformat())):
            what = what.replace("{" + field + "}", value)
        return {"idempotency_key": str(key), "party_id": party, "owner_party_id": self.owner,
                "what": what.strip(), "due_on": self.due_on.isoformat()}


def plan(rules, subjects, completions, legacy, today, lookback):
    milestones = defaultdict(list)
    for rule in rules:
        if rule.trigger == "on_date":
            milestones[rule.lane].append(rule)
            continue
        by_id = subjects[rule.subject_type]
        for done_on, entry in completions:
            subject = by_id.get(entry["party_id"])
            if (subject is None or not rule.allows(subject) or (today - done_on).days > lookback
                    or f"cadence:{rule.id}:{entry['id']}" in legacy):
                continue
            due = done_on + timedelta(days=rule.interval_days)
            yield Step(rule, subject, entry["owner_party_id"] or subject["owner_party_id"], done_on, due, due)

    for group in milestones.values():
        for index, rule in enumerate(group):
            tighter = group[index + 1].interval_days if index + 1 < len(group) else 0
            for subject in subjects[rule.subject_type].values():
                if subject["estimated_lease_on"] is None or not rule.allows(subject):
                    continue
                event = date.fromisoformat(subject["estimated_lease_on"])
                fire = event - timedelta(days=rule.interval_days)
                end = event - timedelta(days=tighter)
                if not fire <= today <= end:
                    continue
                ids = [subject["id"], *(entry["value"] for entry in subject["old_ids"])]
                if any(f"cadence:{rule.id}:date:{key}:{event}" in legacy for key in ids):
                    continue
                yield Step(rule, subject, subject["owner_party_id"], event, fire, max(fire, today))


def run(engine: Engine, config: dict, today: date):
    lookback = config["lookback_days"]
    if type(lookback) is not int or lookback < 0:
        raise ValueError("invalid cadence lookback")
    rules = sorted((Rule(**rule) for rule in config["rules"]),
                   key=lambda rule: (rule.lane, -rule.interval_days, rule.id))
    legacy = set(config["legacy_spawn_keys"])
    subjects = {
        kind: {row["id"]: row for row in read_collection(engine, f"{kind}s")}
        for kind in ("client", "lead", "vendor")
    }
    occupied = {(row["party_id"], row["owner_party_id"])
                for row in read_collection(engine, "next_steps", status="open")}
    completions = sorted(
        ((date.fromisoformat(row["done_at"][:10]), row)
         for row in read_collection(engine, "next_steps", status="done") if row["done_at"] is not None),
        key=lambda entry: (entry[0], entry[1]["id"]),
    )
    counts = Counter(created=0, occupied=0, replayed=0)
    for step in plan(rules, subjects, completions, legacy, today, lookback):
        slot = step.subject["id"], step.owner
        if slot in occupied:
            counts["occupied"] += 1
            continue
        status, reply = engine.call("cadence", "POST", "next-steps", body=step.body())
        error = reply.get("error") if isinstance(reply, dict) else None
        if status == 409 and error == "open_step_exists":
            occupied.add(slot)
            counts["occupied"] += 1
        elif status == 409 and error == "key_reuse":
            counts["replayed"] += 1
        elif status == 201 and isinstance(reply, dict) and reply.get("next_step_id") and reply.get("change_id"):
            if reply.get("replayed") is True:
                counts["replayed"] += 1
            else:
                occupied.add(slot)
                counts["created"] += 1
        else:
            raise RequestError(f"unexpected cadence receipt (HTTP {status})")
    return dict(counts)
