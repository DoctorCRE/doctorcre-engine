---
name: formal-doc-chat-claims
description: Check automatic retries of one Doc chat turn when changing Mac prompt release, backup dispatch, credit refusals, or claim expiry.
---

# Doc chat claims

The start boundary protects against spending a partner's plan or prepaid credits twice. `NoAutomaticSecondStart` treats a Mac prompt grant and an uncertain initial backup request as potentially spent.

## Run

Use Java 11 or later and [TLA+ tools v1.7.4](https://github.com/tlaplus/tlaplus/releases/tag/v1.7.4). TLC explores the lease and outcome orderings in the model. Before working offline, download the pinned jar from the repo root:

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
  state=$(mktemp -d "$PWD/out/tlc-doc-chat.XXXXXX")
  (cd .claude/skills/formal-doc-chat-claims && "${JAVA:-java}" -Djava.io.tmpdir="$state" -XX:+UseParallelGC -jar "$jar" -workers 1 -metadir "$state/states" DocChatClaims.tla)
  TEST_COPY_SNAPSHOT=${TEST_COPY_SNAPSHOT:-engine_verify} node --test \
    --test-name-pattern='backup waits for an active Mac|first-request backup credit refusal|backup never resends a prompt|ready polling reclaims the same turn' \
    engine/doc.test.ts engine/doc-backup.test.ts
)
```

## Model boundary

The model covers one partner and turn, up to three fresh sequential claim tokens and one abstract continuation per backup claim. Missing, late and stale completions can expire or leave state unchanged. It counts an unreceived Mac grant and a backup request of unknown outcome as starts. It assumes runners honor the grant and deadline and that an explicit first-request credit refusal means no run started. It excludes partner-initiated Retry, mail jobs, prioritization, tool validation and eventual completion.

Follow the Mac grant in [the queue](../../../engine/doc-queue.ts) and [the Mac link](../../../scripts/doc-link.ts). Compare the backup start and continuation boundary in [dispatch](../../../engine/doc-backup.ts) and [the client](../../../engine/doc-backup-client.ts).

## Failures and sync

Expect all four selected product cases to pass. On a scratch variant, let `Expire` requeue every expired claim or let `FinishBackup` retry after a continuation refusal. The analogous changes in `expireDocTurns` and `answerTurn` must fail product tests. Restore the variants.

Read TLC's counterexample against the code. Correct an impossible model transition. For a reachable one, keep the invariant and report the trace and partner-visible outcome.

Code synced at `23241ee49d7cc4c961ddca217ca9ce4ded57797a`. Review changes since that commit to `engine/doc-queue.ts`, `engine/doc-backup.ts`, `engine/doc-backup-client.ts`, `engine/doc-link-routes.ts`, `scripts/doc-link.ts`, and `schema/next.sql`, plus any new turn writer. Include paths before the Engine move when comparing. Change the sync commit only after reconciling the model, running both checks and verifying that a scratch break fails.
