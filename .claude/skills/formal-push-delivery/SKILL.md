---
name: formal-push-delivery
description: Check contract date warning and morning summary pushes when changing their claim, reservation, finishing writes, reconciliation, lease expiry, or the combined morning sweep.
---

# Push delivery

`AtMostOneSend` counts pushes the provider records for one row. `NoTerminalResurrection` keeps a delivered, skipped, cancelled or combined row in that state. `ExclusiveClaim` allows one worker at a time to hold the live reservation. `DeliveredMeansSent` marks a row delivered only after the provider records its push.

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
  state=$(mktemp -d "$PWD/out/tlc-push-delivery.XXXXXX")
  for config in PushDelivery MorningDigest; do
    (cd .claude/skills/formal-push-delivery && "${JAVA:-java}" -Djava.io.tmpdir="$state" -XX:+UseParallelGC -jar "$jar" -workers 1 -metadir "$state/$config" -config "$config.cfg" PushDelivery.tla)
  done
  TEST_FILES='["engine/deals/date-warnings.race.test.ts","engine/morning-digest.race.test.ts"]' node scripts/database-check.ts --ci
)
```

## Model boundary

`PushDelivery.cfg` checks one contract date warning and `MorningDigest.cfg` checks one morning summary, which adds `combined`. Each run has two dispatch workers, two reconcilers and three attempts. Each action is one committed transaction. Claims hold the row lock, and each finishing or reconciling write compares state, reservation time and attempt count. The provider answers reconciliation by dedupe key, which every attempt of a row shares. `AtMostOneSend` holds only while the sender call settles or aborts before the 5-minute lease expires. Both configurations assume `SenderTimeoutBelowLease = TRUE`. Date warnings and the morning summary take their push sender as an injected dependency, and nothing in this code bounds it, so the proof holds only for a sender that settles or aborts within the lease.

Follow the claim, finishing writes and reconciliation in [date warnings](../../../engine/deals/date-warnings.ts) and [the morning summary](../../../engine/morning-digest.ts). `reserve_attention_sweep` and `keep_morning_digest_sweep` in [the schema](../../../schema/next.sql) move only a pending or retry-ready summary to `combined`. The model abstracts due times, quiet hours, preferences and payload contents.

## Failures and sync

Expect both configurations and the four race cases to pass. On separate scratch copies, remove the attempt check from `FinishWrite`, let `Reserve` claim a reserved row, drop the uncertain-or-stale filter from `ReconRead`, or drop the attempt from `Live`. TLC should report `NoTerminalResurrection`, `AtMostOneSend`, `AtMostOneSend` or `ExclusiveClaim` respectively. With `MorningDigest.cfg`, let `Combine` take a reserved row and expect `AtMostOneSend`. Set `SenderTimeoutBelowLease = FALSE` in a scratch copy of either configuration and expect `AtMostOneSend` (a 9-state trace for `PushDelivery.cfg`): the lease expires while the first sender is in flight, reconciliation finds no send, and a second worker reserves and sends. Recheck the original model.

Compare each counterexample with the production route and database constraints. Report reachable traces with the partner-visible outcome.

Code synced at `946b868bf6737ba5cde379ce4b49b62d517baa32`. Review changes since that commit to the linked files. Update the sync commit after reconciling the model, running the race cases and checking the scratch variants.
