---
name: formal-proposal-status
description: Check workflow step suggestions when changing proposal decisions, the suggestions job, withdrawal, the pending index, or the proposal and deal lock order.
---

# Proposal status

`DecidedOnce` lets one decision commit per proposal. `NoTerminalResurrection` keeps an accepted, dismissed or withdrawn proposal in that state. `AtMostOnePending` keeps one pending suggestion per deal. `AcceptOnlyCurrentStep` accepts only the deal's current checklist to-do. `NeverReproposeDecided` keeps an accepted or dismissed to-do out of new suggestions. `NoLockCycle` rules out the job waiting on a row a decision holds while that decision waits on the job's deal lock.

## Run

Use Java 11 or later and [TLA+ tools v1.7.4](https://github.com/tlaplus/tlaplus/releases/tag/v1.7.4). Before working offline, download the pinned jar from the repo root.

```sh
mkdir -p out
curl -fL https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar -o out/tla2tools-1.7.4.jar
```

Start the disposable PostgreSQL 18 server from the [engine verification skill](../verify-engine/SKILL.md) and set `TEST_DATABASE_URL` to it. Use an absolute `TLA2TOOLS_JAR` path for a preloaded jar or set `JAVA` to select a local Java binary. Run from the repo root.

```sh
(
  set -eu
  jar=${TLA2TOOLS_JAR:-"$PWD/out/tla2tools-1.7.4.jar"}
  printf '%s  %s\n' 936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88 "$jar" | shasum -a 256 -c -
  mkdir -p out
  state=$(mktemp -d "$PWD/out/tlc-proposal-status.XXXXXX")
  (cd .claude/skills/formal-proposal-status && "${JAVA:-java}" -Djava.io.tmpdir="$state" -XX:+UseParallelGC -jar "$jar" -workers 1 -metadir "$state/states" ProposalStatus.tla)
  TEST_FILES='["engine/deals/workflow-suggestions.race.test.ts"]' node scripts/database-check.ts --ci
)
```

## Model boundary

TLC explores one deal with two checklist to-dos, three proposal slots, two decision clicks and two suggestion job runs. A click locks its proposal row, then commits under the deal lock. A job locks free pending rows with `skip locked`, takes the deal lock, then withdraws and inserts. Other deal writers move the current to-do under the deal lock. The current to-do follows the fallback checklist, which `workflowSuggestionStep` in [the suggestion read](../../../engine/deals/workflow-suggestion-read.ts) advances past accepted and dismissed to-dos alike.

Follow `lockDecision` and the decision route in [proposals](../../../engine/proposals.ts), `propose` in [workflow suggestions](../../../engine/deals/workflow-suggestions.ts), and `decide_proposal`, `withdraw_workflow_suggestion` and `proposal_one_pending_workflow_step` in [the schema](../../../schema/next.sql). The route's pending check and the `proposal_final` trigger are one guard in the model, because each alone refuses a second decision. The model abstracts sibling grouping, edits, handoffs and the saved next step.

## Failures and sync

Expect the model and both race cases to pass. On separate scratch copies, let `ClickCommit` decide a non-pending proposal, drop its current to-do check, let `JobLockDeal` withdraw a suggestion the job does not hold, drop the pending check from `Insert`, or add the to-do to `decided` only on accept. TLC should report `DecidedOnce`, `AcceptOnlyCurrentStep`, `NoLockCycle`, `AtMostOnePending` or `NeverReproposeDecided` respectively. Recheck the original model.

Compare each counterexample with the production route and database constraints. Report reachable traces with the partner-visible outcome.

Code synced at `946b868bf6737ba5cde379ce4b49b62d517baa32`. Review changes since that commit to the linked files. Update the sync commit after reconciling the model, running the race cases and checking the scratch variants.
