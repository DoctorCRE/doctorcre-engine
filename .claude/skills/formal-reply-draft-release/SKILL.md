---
name: formal-reply-draft-release
description: Check managed Home and Doc releases when changing cancellation, review holds, claim leases, dispatch grants, or outcome reconciliation.
---

# Reply draft release

Check that each approved revision gets at most one grant and the draft sends at most once. A grant must match the approved copy and the live conditions at the dispatch update.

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
    --test-name-pattern='future approval is hidden|Cancel returns the exact approved reply|scheduled dispatch still close|preparation lease can expire|pre-fence failure needs the exact claim|current statement snapshot|loses dispatch|non-mail nudge' \
    engine/reply-drafts.test.ts engine/doc-deal-mail.test.ts
)
```

## Model boundary

TLC starts with one scheduled approval and explores four relative draft revisions and two claim tokens per revision. One worker holds the draft lock from `ownerDispatchReview` through `grantDispatch` in [reply drafts](../../../engine/reply-drafts.ts). The lease can expire while the worker prepares the copy or waits for the sender.

After [owner review](../../../engine/doc-deal-mail.ts), an updater can change one fact before the grant. Basis versions 1 and 2 stand for the reviewed evidence and a replacement. The remaining cases cover a [recipient change or hold](../../../engine/doc-email.ts), quiet hours, a competing draft for the same recipient, and a paused watch. These are alternatives across copy types. Compare the [release predicate](../../../schema/add-doc-deal-decisions.sql) with `doc_release_matches` in [the current schema](../../../schema/next.sql).

The [schedule](../../../schema/add-reply-draft-schedule.sql) and [release](../../../schema/add-reply-draft-release.sql) constraints govern cancellation and outcomes. The model abstracts [wakeups](../../../engine/live/reply-delivery.ts), attachment checks, and prior Sent matches. It assumes the [Outlook outbox](../../../studio/mail/outbox.py) sends once after grant and binding, and reports `not_submitted` only if Send never happened.

## Failures and sync

Use separate scratch copies for each check. Recheck the original model afterwards.

- Remove `GrantAllowed` from `Dispatch`, then separately remove only the basis comparison from `GrantAllowed`. Both must violate `NeverGrantStaleOrWithheld`.
- To see a stable grant, add `NoGrants == Len(grants) = 0` to the module and `INVARIANT NoGrants` to the config. Expect a counterexample with basis 1 and clear conditions. Blocking all grants must violate `StableCopyCanDispatch`.
- Remove the recorded-dispatch check from `OwnerPreflight` or `ChangeSchedule` to violate `AtMostOneSend` or `NeverSendCancelled`, respectively. Removing the current review check from `OwnerPreflight` must violate `NeverSendStaleRevision`.

Compare each trace with the route and database constraints. Report reachable traces with the partner-visible outcome.

Code synced at `35da37d4a92b842bd612efca94693075e201ee31`. Review changes since that commit to the linked files. Update the sync commit after reconciling the model, running the product cases and checking the scratch variants.
