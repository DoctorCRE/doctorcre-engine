---
name: formal-reply-draft-release
description: Check managed Home reply releases when changing cancellation, review holds, claim leases, dispatch grants, or outcome reconciliation.
---

# Reply draft release

`AtMostOneSend` counts dispatch grants per approved revision and sends across the draft. `NeverSendCancelled` keeps a cancelled revision out of the grant history. `NeverSendStaleRevision` requires the current draft revision and review evidence at each grant.

## Run

Use Java 11 or later and [TLA+ tools v1.7.4](https://github.com/tlaplus/tlaplus/releases/tag/v1.7.4). Before working offline, download the pinned jar from the repo root.

```sh
mkdir -p out
curl -fL https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar -o out/tla2tools-1.7.4.jar
```

Use the disposable PostgreSQL 18 server and synthetic `engine_verify` snapshot from the [engine verification skill](../verify-engine/SKILL.md). Set `TEST_DATABASE_URL` to that local server. Use an absolute `TLA2TOOLS_JAR` path for a preloaded jar or set `JAVA` to select a local Java binary. Run from the repo root.

```sh
(
  set -eu
  jar=${TLA2TOOLS_JAR:-"$PWD/out/tla2tools-1.7.4.jar"}
  printf '%s  %s\n' 936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88 "$jar" | shasum -a 256 -c -
  mkdir -p out
  state=$(mktemp -d "$PWD/out/tlc-reply-release.XXXXXX")
  (cd .claude/skills/formal-reply-draft-release && "${JAVA:-java}" -Djava.io.tmpdir="$state" -XX:+UseParallelGC -jar "$jar" -workers 1 -metadir "$state/states" ReplyDraftRelease.tla)
  TEST_COPY_SNAPSHOT=${TEST_COPY_SNAPSHOT:-engine_verify} node --test \
    --test-name-pattern='future approval is hidden|Cancel returns the exact approved reply|scheduled dispatch still close|preparation lease can expire|pre-fence failure needs the exact claim' \
    engine/reply-drafts.test.ts
)
```

## Model boundary

TLC explores one managed Home draft starting with a scheduled approval, four relative revisions and two tokens per revision. Each action represents a committed row-locked transition. A lease can expire while a worker prepares, and a grant survives expiry and conflicting Sent captures. Due time and lease expiry are ordered events. The model assumes the worker sends once after a grant and binding, and reports `not_submitted` only if Send never happened.

Follow the revision check, review hold and dispatch fence in [reply drafts](../../../engine/reply-drafts.ts), and the schedule and outcome constraints in [the schedule migration](../../../schema/add-reply-draft-schedule.sql) and [the release migration](../../../schema/add-reply-draft-release.sql). [Deadline discovery](../../../engine/live/reply-delivery.ts) supplies wakeups. The model covers eligibility and safety and abstracts wakeup delivery, recipient and attachment validation, and eventual completion.

## Failures and sync

Expect all five product cases to pass. On separate scratch copies, remove the recorded-dispatch check from `Dispatch`, the same check from `ChangeSchedule`, or the live review-evidence check from `Dispatch`. TLC should report `AtMostOneSend`, `NeverSendCancelled`, or `NeverSendStaleRevision` respectively. Recheck the original model.

Compare each counterexample with the production route and database constraints. Report reachable traces with the partner-visible outcome.

Code synced at `fda383ae4c15b53c1f4e859081e1e1d96913a13e`. Review changes since that commit to the linked files and the [Outlook outbox](../../../studio/mail/outbox.py). Update the sync commit after reconciling the model, running the product cases and checking the scratch variants.
