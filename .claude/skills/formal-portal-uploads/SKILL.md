---
name: formal-portal-uploads
description: Check client portal file requests when changing upload recording, partner review, re-upload, revocation, or the request row lock.
---

# Portal uploads

`CoupledState` keeps a document request in review exactly while one upload is in review, and accepted exactly when one upload is accepted. `DecidedOnce` lets one review decision commit per upload. `NoTerminalResurrection` keeps an accepted or returned upload in that state. `NoUploadAfterRevoke` refuses a new upload from a revoked client.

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
  state=$(mktemp -d "$PWD/out/tlc-portal-uploads.XXXXXX")
  (cd .claude/skills/formal-portal-uploads && "${JAVA:-java}" -Djava.io.tmpdir="$state" -XX:+UseParallelGC -jar "$jar" -workers 1 -metadir "$state/states" PortalUploads.tla)
  TEST_FILES='["engine/client-portal/uploads.race.test.ts"]' node scripts/database-check.ts --ci
)
```

## Model boundary

TLC explores one document request, three client upload attempts and two partner reviewers. A client checks the request, stores the file outside any transaction, then records it under the request row lock. A reviewer picks an upload outside the lock, then rechecks and decides under the request row lock. Revocation can land at any point.

Follow `portalUpload` in [uploads](../../../engine/client-portal/uploads.ts), `reviewUpload` in [partner requests](../../../engine/deals/client-portal/requests.ts), and `portal_record_upload` and the `portal_upload` constraints in [the portal schema](../../../schema/client-portal.sql). A same-attempt retry returns the recorded upload and is outside the model. The model abstracts file checks, malware verdicts, storage cleanup and notices.

## Failures and sync

Expect the model and the three race cases to pass. On separate scratch copies, let `Record` add an attempt while the request is in review, drop the upload state check from `Review`, or drop the revocation check from `Record`. TLC should report `CoupledState`, `CoupledState` or `NoUploadAfterRevoke` respectively. Moving the `Review` checks into `Pick`, before the lock, should report `DecidedOnce`. Recheck the original model.

Compare each counterexample with the production route and database constraints. Report reachable traces with the client- and partner-visible outcome.

Code synced at `946b868bf6737ba5cde379ce4b49b62d517baa32`. Review changes since that commit to the linked files. Update the sync commit after reconciling the model, running the race cases and checking the scratch variants.
