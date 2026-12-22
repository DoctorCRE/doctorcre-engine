---
name: formal-next-step-saves
description: Check strict next-step edits and idempotency receipts when changing the step row lock, version check, save receipt, or transaction commit.
---

# Strict next-step saves

[NextStepSaves.tla](NextStepSaves.tla) models strict edits and idempotency receipts on `next_step` rows. `StrictVersion` protects a partner's newer wording or date from stale Undo. `ReceiptSafety` protects the original result when a response is lost and prevents a key from recording a second effect.

## Run

Use Java 11 or later and [TLA+ tools v1.7.4](https://github.com/tlaplus/tlaplus/releases/tag/v1.7.4). TLC explores the lock and retry orderings in the model. Before working offline, download the pinned jar from the repo root:

```sh
mkdir -p out
curl -fL https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar -o out/tla2tools-1.7.4.jar
```

Use the disposable PostgreSQL 18 server and synthetic `engine_verify` snapshot from the [engine verification skill](../verify-engine/SKILL.md). Set `TEST_DATABASE_URL` to that local server. Use an absolute `TLA2TOOLS_JAR` path to a preloaded jar or `JAVA` to select a local Java binary, if needed. Run from the repo root:

```sh
(
  set -eu
  jar=${TLA2TOOLS_JAR:-"$PWD/out/tla2tools-1.7.4.jar"}
  printf '%s  %s\n' 936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88 "$jar" | shasum -a 256 -c -
  mkdir -p out
  state=$(mktemp -d "$PWD/out/tlc-next-step.XXXXXX")
  (cd .claude/skills/formal-next-step-saves && "${JAVA:-java}" -Djava.io.tmpdir="$state" -XX:+UseParallelGC -jar "$jar" -workers 1 -metadir "$state/states" NextStepSaves.tla)
  TEST_COPY_SNAPSHOT=${TEST_COPY_SNAPSHOT:-engine_verify} node --test \
    --test-name-pattern='undo changes a step date|a retried save lands once|Home can finish and undo a step' \
    engine/next-steps.test.ts engine/next-save.test.ts
)
```

## Model boundary

The model starts with one step, one read version and four requests across two keys. The date edit and identical retry share a key with mismatched arguments. A wording edit uses the other key and can observe either version. Writes change one field, versions are relative history positions, and locks last through transaction end. The bound excludes no-op edits, other writers, owner-slot and status rules, receipt visibility, hash collisions and eventual success.

Compare the key boundary in [the save layer](../../../engine/next-save.ts), the version boundary in [next steps](../../../engine/next-steps.ts), and the commit boundary in [the connection](../../../engine/next-connection.ts).

## Failures and sync

Expect all three selected product cases to pass. To check the property on a scratch variant, remove the exact version check while retaining `crossed`, or make `ReadReceipt` ignore the receipt captured at lock. The analogous changes in `changeStep` and `runNextSave` must fail product tests. Restore the variants.

Read TLC's counterexample against the code. Correct an impossible model transition. For a reachable one, keep the invariant and report the trace and partner-visible outcome.

Code synced at `23241ee49d7cc4c961ddca217ca9ce4ded57797a`. Review changes since that commit to `engine/next-steps.ts`, `engine/next-save.ts`, `engine/next-door.ts`, `engine/next-connection.ts`, `engine/seen-change.ts`, and `schema/next.sql`, plus any new writer of these records. Include paths before the Engine move when comparing. Change the sync commit only after reconciling the model, running both checks and verifying that a scratch break fails.
