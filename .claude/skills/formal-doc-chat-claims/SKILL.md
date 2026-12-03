---
name: formal-doc-chat-claims
description: Check automatic retries of one Doc chat turn when changing Mac prompt release, backup dispatch, credit refusals, or claim expiry.
---

# Doc chat claims

`NoAutomaticSecondStart` checks that a turn cannot start another model run automatically once the engine grants the Mac permission to send the prompt or backup may have accepted the initial request. Requeuing such a turn could silently run it again and use the partner's plan or prepaid credits twice.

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
    engine/doc.test.ts
)
```

A pass ends with TLC finding no error and all four product tests passing with a fake model endpoint. They exercise lease expiry before and after start, a stale start token, and credit refusal before and after tools.

## Match the model to the code

| Model step | Code |
| --- | --- |
| `Claim` | `claimDocWork` and `claimDocTurn` in `engine/doc-queue.ts` serialize claims by owner, recheck the chosen row, and commit the working lease. The Mac stores `prompt_released: false`; backup leaves it unset. |
| `ReleaseMacPrompt` | `startDocTurn` sets `prompt_released` in a guarded update. The `beforePrompt` callback in `scripts/doc-link.ts` requires a `204` before the runner sends. A lost response may consume the grant. |
| `BackupFirstRequest`, `BackupContinuationRefused` | `dispatchDocBackup` commits the claim before `answerTurn` in `engine/doc-backup.ts` calls `askDocBackup`. `exchange` in `engine/doc-backup-client.ts` disables SDK retries and distinguishes a first-request credit refusal from one after tools. |
| `FinishMac`, `FinishBackup` | `finishDocTurn` in `engine/doc-queue.ts` locks the exact live claim and clears it with the result. Pre-start Mac blockers and first-request backup credit refusals requeue. A later credit refusal arrives as `failed` from `answerTurn`. |
| `Clock`, `Expire` | The 15-second start margin and 60-second lease in `engine/doc-queue.ts` give three clock states. An expired claim is cleared by `expireDocTurns`, which requeues only an explicitly unreleased Mac claim. A crash can leave the lease to expire with no completion. |

The model covers one partner, one turn, up to three sequential claim tokens, and up to one abstract backup continuation per claim. Tokens are fresh. It represents a missing, late, or stale completion by allowing the lease to expire or the request to make no state change. It counts a Mac grant even if the runner never receives it, and an uncertain initial backup call even if it never reached the model. It assumes an explicit first-request credit refusal means no model run and that the runners honor the grant and timeout. It excludes explicit partner Retry, mail judgment jobs, readiness and priority between turns, tool validation, and eventual completion. The `next.job` table supplies attribution slugs. The chat lease itself lives in `next.doc_turn`.

## Read a failure

TLC prints the invariant name and a trace. Read `claim`, `lease`, `promptReleased`, `backupStage`, and `turn` to find how an already-startable turn became queued. If the trace depends on a transition the code cannot take, fix the model. If the code can take it, report the trace and the duplicate-run risk in a product issue and keep the property.

On scratch variants, changing `expireDocTurns` to requeue all expired claims allows a second runner to take an expired started turn. Dropping `beforeTools` from the `answerTurn` credit-refusal branch requeues a turn whose model already requested a tool. The product tests catch both. The same transitions in `Expire` and `FinishBackup` violate `NoAutomaticSecondStart` in TLC. Verify that the checks catch the breaks and restore the variants.

## Keep it in step

Code synced at `23241ee49d7cc4c961ddca217ca9ce4ded57797a`. Review changes since that commit to `engine/doc-queue.ts`, `engine/doc-backup.ts`, `engine/doc-backup-client.ts`, `engine/doc-link-routes.ts`, `scripts/doc-link.ts`, and `schema/next.sql`, plus any new turn writer. Include the pre-move paths when comparing with the sync commit. Update the mapped action when ownership, the lease, an external call, or an allowed retry changes. Move the sync commit after matching the model to the code, running the check, and confirming it still catches a scratch break. Use pstack `maintain-formal-verification-skill` when several unreviewed changes have accumulated.
