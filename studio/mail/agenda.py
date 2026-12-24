from collections import Counter, defaultdict
from datetime import datetime, time, timedelta
from hashlib import sha256
import json
import re

from .outlook import iso


def series(goid):
    return goid[:32] + "00000000" + goid[40:] if len(goid) >= 40 else goid


def signature(event):
    return (event.get("subject"), event.get("location"), event["end_unix"] - event["start_unix"],
            sorted((name or "", email or "") for name, email in event["attendees"]))


def meeting_subject(event):
    subject = (event.get("subject") or "").strip()
    # HxStore can supply its Windows time zone as the decoded subject.
    return "" if subject.casefold() == "central standard time" else subject


def agenda(events, meta, config, now):
    zone = config.timezone
    first_day = datetime.combine(now.astimezone(zone).date(), time.min, zone)
    today = first_day.timestamp()
    first = (first_day - timedelta(days=31)).timestamp()
    last = (first_day + timedelta(days=14)).timestamp()
    observed = now.timestamp()
    groups = defaultdict(list)
    for event in events:
        if event.get("goid"):
            groups[event["goid"]].append(event)
    series_with_occurrences = {series(goid) for goid in groups if goid != series(goid)}
    items, reviews, occurrences = [], [], []
    warnings = Counter()
    for goid, copies in groups.items():
        if goid in series_with_occurrences:
            continue
        in_window = [e for e in copies if e["start_unix"] < last
                     and (e["end_unix"] > first or e["end_unix"] == e["start_unix"] == first)]
        if not in_window or not all(config.account in [
                (e.get("organizer_email") or "").lower(), *(email for _, email in e["attendees"])
        ] for e in copies):
            continue
        cancelled = any(e.get("lifecycle_status") == "canceled"
                        or re.match(r"\s*cancell?ed\s*:", e.get("subject") or "", re.I) for e in copies)
        # A richer older copy must not displace one that was already in the brief.
        current = [e for e in in_window if e["end_unix"] > today or e["end_unix"] == e["start_unix"] == today]
        recent = [e for e in in_window if observed - 86400 < e["end_unix"] <= observed]
        event = max(current or recent or in_window,
                    key=lambda e: (len(e["attendees"]), len(meeting_subject(e)), e["end_unix"]))
        start, end = event["start_unix"], event["end_unix"]
        title = meeting_subject(event) or max(
            (meeting_subject(e) for e in in_window if (e["start_unix"], e["end_unix"]) == (start, end)),
            key=len, default="",
        )
        occurrence = {"key": sha256(goid.encode()).hexdigest()[:16], "start": iso(start), "end": iso(end)}
        occurrences.append({**occurrence, "status": "cancelled" if cancelled else "scheduled"})
        if cancelled:
            warnings["canceled_hidden"] += 1
            continue
        local_start, local_end = (datetime.fromtimestamp(t, zone) for t in (start, end))
        all_day = local_start.time() == local_end.time() == time.min and local_end.date() > local_start.date()
        times = sorted({e["start_unix"] for e in copies})
        conflict = any(signature(e) != signature(event) for e in copies)
        item = {
            **occurrence,
            "title": title or "Meeting", "location": event.get("location") or None,
            "all_day": all_day, "recurring": goid != series(goid), "candidates": len(copies),
            "time_changed": len(times) > 1, "times": [iso(t) for t in times] if len(times) > 1 else [],
            "conflict": conflict, "attendee_count": len(event["attendees"]),
            "organizer": {"name": event.get("organizer_name") or None,
                          "email": (event.get("organizer_email") or "").lower() or None},
            "attendees": [{"name": n or None, "email": a or None} for n, a in event["attendees"][:50]],
        }
        if item["time_changed"] and (current or recent):
            warnings["time_changed"] += 1
        items.append(item)
        if observed - 86400 < end <= observed and end > start and not (all_day or conflict or item["time_changed"]):
            reviews.append({name: item[name] for name in ("key", "title", "start", "end")} | {
                "state": "needs_review",
                "prompt": "Confirm whether this meeting happened. If it did, record the outcome and decide the next step.",
            })
    items.sort(key=lambda item: (item["start"], item["title"], item["key"]))
    occurrences.sort(key=lambda occurrence: (occurrence["start"], occurrence["key"]))
    reviews.sort(key=lambda item: (item["end"], item["key"]), reverse=True)
    warnings["follow_up_trimmed"] = max(0, len(reviews) - 100)
    warnings["recurring_unverified"] = len(series_with_occurrences)
    warnings["undecoded"] = max(0, int(meta.get("event_identities", 0)) -
                                len({(e.get("goid"), e["start_unix"]) for e in events}))
    del reviews[100:]
    payload = {
        "schema": "carr-calendar-agenda.v1", "source": "outlook_hxstore", "lifecycle": "unverified",
        "observed_at": iso(observed), "window_start": iso(first), "window_end": iso(last),
        "time_zone": str(zone), "items": items, "follow_up_reviews": reviews,
    }
    ended = sorted((item for item in items if item["end"] <= payload["observed_at"]),
                   key=lambda item: item["end"], reverse=True)
    while True:
        payload["warnings"] = [{"code": "responses_unverified"}, {"code": "group_invites_not_shown"}] + [
            {"code": code, "count": count} for code, count in warnings.items() if count
        ]
        if len(json.dumps(payload).encode()) <= 200_000:
            return {**payload, "occurrences": occurrences}
        if ended:
            items.remove(ended.pop())
            warnings["ended_trimmed"] += 1
        elif reviews:
            reviews.pop()
            warnings["follow_up_trimmed"] += 1
        else:
            items.pop()
            warnings["trimmed"] += 1
