"""Run the retained Engine jobs and print counts without record content."""

import argparse
from collections import Counter
from datetime import date
import json
import os
from pathlib import Path
from uuid import NAMESPACE_URL, UUID, uuid5

import cadence
from transport import Engine, RequestError


SWEEPS = (
    ("nightly_checklist", "checklist-reminders", ("queued", "already_queued")),
    ("workflow_suggestions", "workflow-suggestions", ("proposed", "already_proposed")),
    ("attention_alerts", "attention-alerts", ("alerted", "unchanged", "cleared")),
)


def sweep(engine, job, path, fields, day):
    body = {"idempotency_key": str(uuid5(NAMESPACE_URL, f"engine|{job}|{day}"))}
    if job == "nightly_checklist":
        body["run_date"] = day.isoformat()
    status, answer = engine.call(job, "POST", f"deals/{path}", body=body)
    if status != 200:
        raise RequestError(f"HTTP {status}")
    if not isinstance(answer, dict):
        raise ValueError("invalid sweep receipt")
    counts = {field: answer[field] for field in fields}
    if any(type(value) is not int or value < 0 for value in counts.values()):
        raise ValueError("invalid sweep counts")
    return {**counts, "replayed": answer.get("replayed") is True}


def invoices(engine, refusals: Path | None):
    job = "lead_stage"
    status, reply = engine.call(job, "GET", "invoice-emails")
    if status != 200:
        raise RequestError(f"HTTP {status}")
    if not isinstance(reply, dict) or not isinstance(reply.get("invoices"), list):
        raise ValueError("invalid invoice list")
    counts = Counter(applied=0, attached=0, replayed=0, waiting=0, refused=0)
    for invoice in reply["invoices"]:
        invoice_id = str(UUID(invoice["invoice_id"]))
        target = invoice["target"]
        if target is None:
            counts["waiting"] += 1
            continue
        refused = refusals / invoice_id if refusals is not None else None
        if refused is not None and refused.exists():
            counts["refused"] += 1
            continue
        owner = target["for_user"]
        if not isinstance(owner, str) or not owner:
            raise ValueError("invalid invoice owner")
        deal, payment = (str(UUID(target[name])) for name in ("deal_id", "payment_id"))
        key = uuid5(NAMESPACE_URL, json.dumps(["apply-invoice-email", invoice_id, deal, payment, owner]))
        body = {"idempotency_key": str(key), "deal_id": deal, "payment_id": payment}
        status, answer = engine.call(job, "POST", f"invoice-emails/{invoice_id}/apply", body=body, for_user=owner)
        if isinstance(answer, dict) and status == 422 and answer.get("error") == "database_refused_the_statement":
            if refused is not None:
                refused.touch(mode=0o600)
            counts["refused"] += 1
            continue
        if (status != 200 or not isinstance(answer, dict)
                or any(answer.get(k) != v for k, v in
                       (("invoice_id", invoice_id), ("deal_id", deal), ("payment_id", payment)))
                or answer.get("status") not in ("applied", "attached")):
            raise RequestError(f"unexpected invoice receipt (HTTP {status})")
        if answer["status"] == "attached":
            UUID(answer["application_id"])
        elif answer["application_id"] is not None:
            raise ValueError("invalid invoice application")
        counts["replayed" if answer.get("replayed") is True else answer["status"]] += 1
    return dict(counts)


def payment_receipts(engine, refusals: Path | None):
    job = "lead_stage"
    route = "payment-receipt-emails"
    status, reply = engine.call(job, "GET", route)
    if status != 200:
        raise RequestError(f"HTTP {status}")
    if not isinstance(reply, dict) or not isinstance(reply.get("receipts"), list):
        raise ValueError("invalid payment receipt list")
    counts = Counter(applied=0, attached=0, replayed=0, waiting=0, refused=0)
    for receipt in reply["receipts"]:
        receipt_id = str(UUID(receipt["receipt_id"]))
        target = receipt["target"]
        if target is None:
            counts["waiting"] += 1
            continue
        refused = refusals / f"payment-receipt-{receipt_id}" if refusals is not None else None
        if refused is not None and refused.exists():
            counts["refused"] += 1
            continue
        owner = target["for_user"]
        if not isinstance(owner, str) or not owner:
            raise ValueError("invalid payment receipt owner")
        deal = str(UUID(target["deal_id"]))
        payment = None if target["payment_id"] is None else str(UUID(target["payment_id"]))
        key = uuid5(NAMESPACE_URL, json.dumps(["apply-payment-receipt-email", receipt_id, deal, payment, owner]))
        body = {"idempotency_key": str(key), "deal_id": deal, "payment_id": payment}
        status, answer = engine.call(job, "POST", f"{route}/{receipt_id}/apply", body=body, for_user=owner)
        if isinstance(answer, dict) and status in (409, 422):
            if refused is not None and answer.get("error") in {"key_reuse", "database_refused_the_statement"}:
                refused.touch(mode=0o600)
            counts["refused"] += 1
            continue
        if (status != 200 or not isinstance(answer, dict)
                or answer.get("receipt_id") != receipt_id or answer.get("deal_id") != deal
                or answer.get("status") not in ("applied", "attached")
                or (payment is not None and answer.get("payment_id") != payment)
                or (payment is None and answer["status"] != "applied")):
            raise RequestError(f"unexpected payment receipt (HTTP {status})")
        UUID(answer["payment_id"])
        if answer["application_id"] is not None:
            if answer["status"] == "applied":
                raise ValueError("invalid payment receipt application")
            UUID(answer["application_id"])
        counts["replayed" if answer.get("replayed") is True else answer["status"]] += 1
    return dict(counts)


def run(engine: Engine, rules: dict, day: date, refusals: Path | None = None):
    results = {}
    jobs = [(job, sweep, (engine, job, path, counts, day)) for job, path, counts in SWEEPS]
    jobs.extend([("cadence", cadence.run, (engine, rules, day)),
                 ("invoice_emails", invoices, (engine, refusals)),
                 ("payment_receipt_emails", payment_receipts, (engine, refusals))])
    for job, execute, args in jobs:
        try:
            results[job] = execute(*args)
        except RequestError as error:
            results[job] = {"error": str(error)}
        except (KeyError, TypeError, ValueError, AttributeError, OverflowError, OSError):
            results[job] = {"error": "invalid input, receipt or local state"}
    return results


def load_config(path: Path):
    with path.open() as file:
        if os.fstat(file.fileno()).st_mode & 0o077:
            raise ValueError("nightly configuration must be private")
        return json.load(file)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("config", type=Path)
    parser.add_argument("day", type=date.fromisoformat)
    args = parser.parse_args()
    os.umask(0o077)
    try:
        config = load_config(args.config)
        engine = Engine(**config["engine"])
        refusals = Path(config["state_dir"]) / "invoice-refusals"
        refusals.mkdir(parents=True, exist_ok=True)
        jobs = run(engine, config["cadence"], args.day, refusals)
    except (OSError, ValueError, TypeError, KeyError):
        print(json.dumps({"status": "invalid_config"}))
        return 78
    print(json.dumps({"run_date": args.day.isoformat(), "jobs": jobs}))
    return int(any("error" in receipt for receipt in jobs.values()))


if __name__ == "__main__":
    raise SystemExit(main())
