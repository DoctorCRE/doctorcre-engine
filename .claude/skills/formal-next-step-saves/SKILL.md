---
name: formal-next-step-saves
description: Check strict next-step edits and idempotency receipts when changing the step row lock, version check, save receipt, or transaction commit.
---

# Strict next-step saves

- `StrictVersion` checks that every committed strict edit uses the step version current at its write. A stale Undo could otherwise overwrite a save the partner never saw.
- `ReceiptSafety` checks that a key commits at most once. For a request that completes with a receipt already present when it took the key lock, it checks that a matching retry gets the original answer and changed arguments get `key_reuse`. A retry after a lost response could otherwise appear to fail or report another request's result.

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

A pass ends with TLC finding no error after exploring 1,460 distinct states and all three product tests passing. The tests run the real SQL and save handlers. They exercise the strict date Undo, concurrent receipts and key reuse on the shared save layer, and lifecycle receipt replay after a newer change.

## Match the model to the code

| Model step | Code |
| --- | --- |
| `ReadWordingVersion` | A caller reads the latest step `change_id` before sending its edit. The date edit and its retry carry the same earlier `seen_change_id`. |
| `LockKey`, `ReadReceipt` | `runNextSave` in `engine/next-save.ts` takes the transaction-scoped advisory lock, reads `save_receipt`, and resolves a matching or mismatched `request_hash` before it runs the change. `answerNextSave` in `engine/next-door.ts` wires the step route into this transaction. |
| `LockStep`, `CheckVersion` | `changeStep` in `engine/next-steps.ts` calls `lockStep` before `checkStepVersion` and `unseenChanges`. `engine/seen-change.ts` reads the history version and checks touched fields. |
| `Commit`, `RollBack` | `nextTransaction` in `engine/next-connection.ts` commits or aborts the entire save at `READ COMMITTED`. The write, `record_change` trigger and `save_receipt` insert become durable together. `schema/next.sql` gives the receipt key its primary key. |

The model starts with one existing step and one read version. It explores four requests across two keys. The date edit and its identical retry share a key with a conflicting request. A wording edit uses its own key and can read before or after a committed edit. Each successful write changes one field, and versions are relative positions in the step's history. The retry can race the original request or arrive after it commits, regardless of whether its response arrived. Locks on the step and key last through commit or rollback. The bound covers strict edits. It excludes no-op edits, other row writers, status and owner-slot rules, receipt visibility policies, hash collisions, and eventual success.

## Read a failure

TLC prints the invariant name and the shortest trace it found. Use `phase`, `seenVersion`, `history`, `receiptAtLock`, and `reply` to identify the payload and the transaction that won. `LockKey` captures `receiptAtLock` independently of `ReadReceipt`. If the code cannot take a step in the trace, correct the model. If the code can reach it, give the partner-visible outcome and the trace in save terms. Keep the property and file a product issue.

On scratch variants, removing `strict_version` handling from `changeStep` lets the stale date Undo return `200`. Bypassing the replay return in `runNextSave` makes a retry fail despite an existing receipt. In the model, removing the exact-version comparison while retaining `crossed` breaks `StrictVersion`. In `ReadReceipt`, replace `LET prior == receipt[Key(r)]` with `LET prior == NoReceipt`. TLC reports a `ReceiptSafety` violation when the matching retry returns `version_conflict` despite the committed receipt. Restore the lookup and confirm TLC passes.

## Keep it in step

Code synced at `23241ee49d7cc4c961ddca217ca9ce4ded57797a`. Review changes since that commit to `engine/next-steps.ts`, `engine/next-save.ts`, `engine/next-door.ts`, `engine/next-connection.ts`, `engine/seen-change.ts`, and `schema/next.sql`, plus any new writer of these records. Include the pre-move paths when comparing with the sync commit. Update the mapped action when a guard, lock, snapshot, or transaction boundary changes. Move the sync commit only after confirming the model matches, running the check, and repeating the scratch break. Use pstack `maintain-formal-verification-skill` when several unreviewed changes have accumulated.
