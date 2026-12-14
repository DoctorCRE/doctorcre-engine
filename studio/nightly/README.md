# Studio nightly jobs

One Studio LaunchAgent runs the retained Engine work at 02:05 Central. A second
agent checks at :00 and :30. The nightly entry point needs Python 3.11 or later,
the system curl, and the Studio's jobs Access service token. Backup and restore
also use PostgreSQL client tools and age. The directory can run on its own.

| Work                  | Engine door                                                        | Actor                                                              |
| --------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| Checklist reminders   | POST `/jobs/deals/checklist-reminders`                             | `nightly_checklist`                                                |
| Checklist suggestions | POST `/jobs/deals/workflow-suggestions`                            | `workflow_suggestions`                                             |
| Deal attention        | POST `/jobs/deals/attention-alerts`                                | `attention_alerts`                                                 |
| Cadence               | GET `/jobs/cadence`, POST `/jobs/next-steps`                       | `cadence`, with the existing step or subject owner on the new step |
| Invoice closing       | GET `/jobs/invoice-emails`, POST `/jobs/invoice-emails/{id}/apply` | `lead_stage`, for the owner named by the Engine on apply           |

The Engine handles invoice capture through the mailbox intake actor. This job
applies only the Engine's eligible targets. Evidence with no target stays
pending. A database refusal leaves the evidence in the Engine and a marker in
`invoice-refusals/`. Reconcile those records through the normal invoice review.
Remove a marker after fixing its cause and approving a retry.

## Private configuration

Set the configuration file mode to `0600`. Use absolute paths and separate
settings, state, and incident destinations for staging and production. The
following values are examples. Set `start_on` to the first authorized Central
nightly date. The watchdog checks the filesystem containing `state_dir`. Set
`disk_path` if the monitored backup volume is different.

```json
{
	"engine": {
		"origin": "https://engine.example.invalid",
		"access_id": "fixture-id",
		"access_secret": "fixture-secret"
	},
	"report": {
		"url": "https://incidents.example.invalid/studio-nightly",
		"token": "fixture-token"
	},
	"state_dir": "/absolute/private/studio-nightly-state",
	"start_on": "2026-06-20",
	"cadence": {
		"lookback_days": 365,
		"legacy_spawn_keys": [],
		"rules": [
			{
				"id": "fixture-rule",
				"lane": "client_touch",
				"subject_type": "client",
				"trigger": "on_complete",
				"interval_days": 30,
				"action_template": "Follow up with {subject}",
				"status_filter": ["engaged"]
			}
		]
	}
}
```

The operator exports the active rules, lookback and prior `cadence-spawn`
event keys read-only at the rehearsal snapshot, then refreshes them after the
last old run. Preserve rule IDs. Supported dated rules use the `lease_event`
lane for leads. The example rule is synthetic. Review unsupported active rows
with the coordinator before switching. Copy existing invoice refusal markers
by invoice UUID into the new private `invoice-refusals/` directory. Reconcile
captured invoices, refused targets, and existing deal/payment closes before
transferring the writer.

The incident receiver accepts HTTPS POST with a JSON body containing `id`,
`kind` and the applicable date, exit code, free percentage, or incident to
resolve. It returns 2xx after durable acceptance and deduplicates on
`Idempotency-Key`. A configured token uses Bearer authentication. Have the
operator verify this contract with the retained incident destination. Retries
use the same key even when the receiver stored the event but its response was
lost.

Each job logs only aggregate counts and safe errors. HTTP calls have a
15-second cap, and the scheduler gives the dispatcher 25 minutes. The local
SQLite file records started and completed dates and spools incidents across
restarts. The watchdog retries pending deliveries, checks the latest due slot
after 30 minutes of grace, and reports disk pressure below 10% available.
If the disk path is unavailable or reports zero capacity, the watchdog still
checks the schedule and flushes alerts, logs `disk_error: unavailable`, and
exits nonzero.
Launchd can coalesce runs after a sleeping Mac wakes. After a missed or failed
slot, check the actual jobs and run the following with the affected Central
date once the cause is fixed. A successful run for that date resolves its
incidents. Jobs use the Engine's current records on recovery.

```sh
python3 -B studio/nightly/schedule.py retry "$NIGHTLY_CONFIG" --date YYYY-MM-DD
```

## Studio cutover

1. Put this directory at a stable absolute path. Keep logs and state on a
   private local volume outside the checkout. In the two plist templates,
   substitute the absolute Python executable, runtime directory, configuration
   file, log directory, and executable search path for the bracketed values.
   XML-escape the substitutions, precreate the log directory, and validate the
   finished files with `plutil -lint`. Run both agents under the same Studio
   account in a Central-time macOS session. [Apple launchd property-list reference](https://github.com/apple-oss-distributions/launchd/blob/main/man/launchd.plist.5)
2. In rehearsal, verify each Engine job identity and its migrations. Compare
   Engine effects and actors against the old run for the same synthetic data
   or approved copy. Verify that a second run creates no duplicates.
   Exercise a failed child and receiver outage, then restore the receiver and
   verify one incident and its recovery. Rehearse the encrypted restore below.
3. On the target host, inventory `com.carr.nightly-record-layer`,
   `com.carr.job-watchdog`, the old lead-stage and invoice writers, and any
   other schedules that invoke the retained routes.
   Record their labels, launch commands, last relevant receipts and state
   paths. Transfer each writer once. Withdraw the moved steps from a mixed
   old job before enabling their replacements. Keep the old guarded steps
   that still have active consumers until their owners approve a destination.
   Confirm the old steps are idle and that their state stops advancing.
4. Bootstrap the rendered `com.doctorcre.studio-nightly` and
   `com.doctorcre.studio-watchdog` plists with
   `launchctl bootstrap "gui/$(id -u)" /absolute/path/to/rendered.plist`.
   Use `launchctl print "gui/$(id -u)/<label>"` to confirm the commands and paths.
   Observe an authorized 02:05 run and watchdog tick. Compare counts, written
   actors and invoice close results, and verify the old launch commands and
   state paths stay idle throughout that cycle. Record both revisions and the
   observed results in the cutover evidence. If transfer must stop, first
   boot out the new writer. Reconcile any completed writes and retain both
   sets of receipts before the coordinator decides whether to restore the old
   schedule.

**Needs owner call** for any change or sunset to active availability matching,
exports, lead-stage advancement, calendar archive or corpus publication.
Invoice capture and Engine invoice closing have separate owners from lead-stage
advancement. For any retained old stage job, bring its exact selector, allowed
transitions, evidence and pending work to the coordinator before proposing a
replacement. Inventory the remaining mixed-chain steps before disabling their
old label.

## Encrypted backup and restore

Use a dedicated read-only backup identity with the approved schema privileges
and a PostgreSQL client at least as new as the server. Set libpq connection
settings using a private service file and password file. Set
`BACKUP_AGE_RECIPIENT` to the recovery public key. Keep the recovery identity
with the restore operator. Pass the complete, approved schema selection.
`pg_dump` requires every schema selection to match and streams directly into
age. A completed ciphertext is published at a new path only after both
commands succeed.
[PostgreSQL pg_dump](https://www.postgresql.org/docs/18/app-pgdump.html) ·
[age manual](https://github.com/FiloSottile/age/blob/main/doc/age.1.ronn)

```sh
python3 -B studio/nightly/backup.py create "$ARTIFACT" --schema "$BACKUP_SCHEMA"
```

An encrypted upload records that a copy was made. To verify recovery,
restore the artifact and complete all four checks on the same database.
Prepare these inputs from the approved snapshot and schema revision.

- `counts.sql` returns one boolean after comparing restored table counts to
  the recorded counts. Include the tables needed for the recovery.
- `constraints.sql` returns one boolean after comparing the expected
  constraint definitions and their validation or enforcement status. Check
  the linked rows where the recovery depends on a cross-schema relationship.
- `permissions.sql` returns one boolean after checking object ownership,
  intended role memberships, allowed operations, and denied operations.
- `references.sql` returns one JSON array of paths relative to the local file
  copy. Select the file keys from the restored database, including every
  applicable bucket and attachment store. Match the copy's bucket-relative
  layout. Return `[]` when the restored data has no file references. For
  example, for documents in a copy organized by bucket and key:

  ```sql
  SELECT coalesce(json_agg(file_path ORDER BY file_path), '[]'::json)
  FROM (SELECT DISTINCT r2_bucket || '/' || r2_key AS file_path FROM next.document) AS files;
  ```

Stage the corresponding file copy privately before verification. The verifier
opens every referenced file under that copy and reports the position of an
unavailable entry without printing its path. The checks run in read-only
transactions. Verification reports the failing check or returns
`"status": "verified"` with the four completed checks.

### Rehearse a scoped Engine restore

Run from the repository root at the archive's revision. Use a separate,
disposable host or VM with PostgreSQL 18, age, and the `en_US.UTF-8` locale.
Keep it offline with only local PostgreSQL running. Leave the Engine, App,
launchd schedules, mail clients and outbound senders stopped and keep their
credentials off the host. The verifier requires PostgreSQL background workers
and preloaded libraries to be disabled. The rehearsal database allows
connections only from the local administrator. Use that administrator to
assume the required roles inside the permission check.

Keep the archive directory, `RESTORE_WORKDIR`, `RESTORE_CHECKS`, and local file
copy private on a protected volume. The verifier writes temporary plaintext
beside the archive. Use a trusted archive and trusted SQL files. Restore
executes SQL under the local administrator. Keep identities, rows, and
diagnostics out of Git and shared logs.
[PostgreSQL restore security](https://www.postgresql.org/docs/18/app-pgrestore.html)

The example below restores an archive of `next` and `doctorcre_auth`. Set
`PARTNER_INPUTS` to a private directory containing these files.

- `schema.dump` is a custom schema-only dump from the approved reference at
  the archive's revision. It supplies definitions and grants for all three
  schemas, including the partner read views. Keep owners, column grants and
  function grants in the dump.

  ```sh
  pg_dump --schema-only --format=custom --strict-names -n next -n doctorcre_auth -n next_partner -f schema.dump
  ```

- `roles.sql` creates the remaining owners, access roles, and policy roles
  as local `NOLOGIN` roles and sets their intended memberships. Use reviewed
  role definitions. Keep login secrets and global role dumps off the host.

Confirm the archive, keys, counts and definitions against the approved
recovery record. Provide trusted, empty prerequisite definitions in
`restore_prereqs` for dependencies outside the restored schemas. For a
self-contained archive, omit `--schema-dump` and `--template` to restore the
archive's own definitions, owners and grants into a fresh database. Create
the corresponding local `NOLOGIN` roles first.

```sh
env -i PATH="$PATH" LC_ALL=en_US.UTF-8 sh -s -- "${ARTIFACT:?}" "${RESTORE_IDENTITY:?}" "${RESTORE_CHECKS:?}" \
	"${RESTORE_WORKDIR:?}" "${DISPOSABLE_PGPORT:?}" "${PARTNER_INPUTS:?}" "${RESTORE_FILES:?}" <<'SH'
set -eu
umask 077
case "$5" in ''|*[!0-9]*) exit 1 ;; esac
scratch=$(mktemp -d "$4/restore.XXXXXXXX")
cleanup() {
	if [ -f "$scratch/pg/postmaster.pid" ]; then
		pg_ctl -D "$scratch/pg" -m fast -w stop || {
			echo "Check the server before removing $scratch" >&2
			exit 1
		}
	fi
	rm -rf "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
export PGHOST=127.0.0.1 PGPORT="$5" PGUSER=postgres PGDATABASE=postgres
export PGPASSFILE="$scratch/pgpass"
python3 -c 'import secrets; print(secrets.token_hex(32))' > "$scratch/password"
printf '127.0.0.1:%s:*:postgres:%s\n' "$PGPORT" "$(cat "$scratch/password")" > "$PGPASSFILE"
initdb -D "$scratch/pg" -U postgres -A scram-sha-256 --pwfile="$scratch/password" \
	-E UTF8 --locale-provider=libc --locale=en_US.UTF-8 \
	> "$scratch/init.log" 2>&1
pg_ctl -D "$scratch/pg" -l "$scratch/postgres.log" \
	-o "-h 127.0.0.1 -p $PGPORT -k '' -c max_locks_per_transaction=256 -c max_worker_processes=0" -w start

psql -Xqw -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE engine NOLOGIN;
CREATE ROLE engine_reader NOLOGIN;
CREATE ROLE client_portal NOLOGIN;
CREATE ROLE client_portal_preview NOLOGIN;
CREATE ROLE portal_projection_owner NOLOGIN;
CREATE DATABASE restore_prereqs TEMPLATE template0;
SQL
psql -Xqw -v ON_ERROR_STOP=1 -d restore_prereqs -f schema/business.sql \
	-c 'CREATE EXTENSION btree_gist WITH SCHEMA public' > "$scratch/prereqs.log" 2>&1
psql -Xqw -1 -v ON_ERROR_STOP=1 -f "$6/roles.sql" > "$scratch/roles.log" 2>&1
python3 -B studio/nightly/backup.py verify "$1" --identity "$2" --port "$PGPORT" --user "$PGUSER" \
	--template restore_prereqs --schema-dump "$6/schema.dump" \
	--counts "$3/counts.sql" --constraints "$3/constraints.sql" \
	--permissions "$3/permissions.sql" --references "$3/references.sql" --files-root "$7"
SH
```

In `permissions.sql`, check the independently recorded owners of `next`,
`next_partner`, `doctorcre_auth`, `next_partner.home_update` and
`doctorcre_auth.partner`. Check that `engine_partner_auth` can update
`doctorcre_auth.session.last_seen_at` and is denied updates to
`doctorcre_auth.session.token`. Assume the local equivalent of the Engine
login and switch to `engine_reader`. Use
`SET LOCAL search_path = next_partner, next, pg_temp` and set `engine.user_id`
to each partner's ID. Require the expected visible rows for both scopes
and zero rows with the ID cleared. Check that reading
`doctorcre_auth."user"` as `engine_reader` produces SQLSTATE `42501`.
Check the expected sign-in mappings through `doctorcre_auth.partner` as
`engine_partner_auth`.

Before turning on a recovered target, compare its database ownership and
grants to the approved reference. Verify partner reads and denied access
through the intended Engine login. Rehearse login provisioning and sign-in
separately. Before resuming sends, reconcile pending drafts against the
Engine and Outlook Sent, and apply only the payment receipts the Engine
still lists as pending.

### Verify the cloud backup before cutover

The [Nightly cloud backup](../../.github/workflows/backup-nightly.yml) runs at
02:35 UTC. The `backup` job uses the `main`-only `backup` GitHub Environment for
its secrets (`DOCTORCRE_BACKUP_DATABASE_URL`, `DOCTORCRE_BACKUP_AGE_RECIPIENT` and
the R2 credentials). Keep `DOCTORCRE_CLOUD_BACKUP_ENABLED` a repository-level
variable: GitHub evaluates the job's `if:` before it loads environment variables,
so an environment-level value reads empty and silently skips every scheduled run
while manual dispatch still passes. Until R2 archiving is configured, it uploads the age-encrypted PostgreSQL
archive as an Actions artifact kept for 3 days. Once `DOCTORCRE_BACKUP_R2_BUCKET`
is set, it skips that upload so the archive is not stored on the public
repository's Actions storage.

Set the `DOCTORCRE_BACKUP_DATABASE_URL` secret to the direct TLS connection URL
for the replacement read-only login. It needs schema usage, reads on the
selected tables and sequences, and permission to bypass row-level security
where enabled. PostgreSQL aborts the dump if a policy would filter rows.
Set `DOCTORCRE_BACKUP_AGE_RECIPIENT` to the
recovery public key. The default schemas are `next doctorcre_auth public ops`.
To select a subset, list those schemas separated by spaces in the
`DOCTORCRE_BACKUP_SCHEMAS` variable.

For the second off-host copy, set `DOCTORCRE_BACKUP_R2_ACCOUNT_ID` and
`DOCTORCRE_BACKUP_R2_BUCKET` and provide the bucket-scoped read/write secrets
`DOCTORCRE_BACKUP_R2_ACCESS_KEY_ID` and `DOCTORCRE_BACKUP_R2_SECRET_ACCESS_KEY`.
Set all four R2 values before dispatching a rehearsal: that run uploads the
object, reads it back to compare the ciphertext, and skips the fallback Actions
artifact upload. If readback fails, clear `DOCTORCRE_BACKUP_R2_BUCKET` so
scheduled runs keep the 3-day Actions artifact fallback.

Dispatch an authorized rehearsal before setting `DOCTORCRE_CLOUD_BACKUP_ENABLED`
to `true` for scheduled runs. Restore the artifact in a disposable database
and record its timestamp, checksum, schemas and all four verification results privately. Before
retiring the outgoing backup, record its last run and archive state, disable
both triggers, and check for other users before revoking its credential.

## Local tests

```sh
PYTHONPATH=studio/nightly python3 -B -m unittest discover -s studio/nightly/tests -v
```

Set `NIGHTLY_TEST_PGPORT` to the port of a throwaway loopback PostgreSQL server
with a local `postgres` login and `max_worker_processes=0` to include the age
restore tests.
