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
python3 -B studio/nightly/backup.py verify "$ARTIFACT" --identity "$RESTORE_IDENTITY" \
  --port "$DISPOSABLE_PGPORT" --user "$DISPOSABLE_PGUSER" --assertions "$RESTORE_ASSERTIONS"
```

Verify an approved artifact on an isolated, throwaway local PostgreSQL server.
Use a private writable artifact directory on a protected volume for the
temporary decrypted archive. The restore creates and drops a fresh database on
the supplied loopback port. The assertion file must return one PostgreSQL
boolean `true` after checking the expected schema objects and row integrity.
Verification restores without original owners and grants.
[PostgreSQL pg_restore](https://www.postgresql.org/docs/18/app-pgrestore.html)

### Rehearse a scoped Engine restore

By default, verification starts from `template0`. For an archive limited to
`next` and `doctorcre_auth`, use `--template` to clone a local database with
trusted, empty prerequisite definitions. Keep the archive's schemas out of
the template. Verification skips `pg_restore --clean` for a custom template,
so a conflicting archive object can fail the restore instead of being replaced.

Run from the repository root at the archive's revision. Use an isolated
host with PostgreSQL 18, age, and the `en_US.UTF-8` locale installed.
Set `DISPOSABLE_PGPORT` to an unused port.
Use absolute paths and keep the archive directory, `RESTORE_WORKDIR`, inputs,
and output private on a protected local volume. The verifier writes temporary
plaintext beside the archive. Use a trusted archive and trusted SQL files.
Restore executes SQL under the local administrator. Keep identities, rows,
and diagnostics out of Git and shared logs.
[PostgreSQL restore security](https://www.postgresql.org/docs/18/app-pgrestore.html)

For partner reads, set `PARTNER_INPUTS` to a private directory with these
files prepared independently of the data archive:

- `schema.dump` is a custom, schema-only dump from an approved reference at
  the archive's schema revision. On that reference, use
  `pg_dump --schema-only --format=custom --strict-names -n next -n doctorcre_auth -n next_partner -f schema.dump`.
  Retain the original owners and ACLs, including column and function grants.
- `roles.sql` creates the remaining owners, access roles, and policy roles as
  local `NOLOGIN` roles. Include the intended Engine role memberships for the
  rehearsal. Use reviewed role definitions and omit login secrets and global
  role dumps. For archive-only verification, leave `PARTNER_INPUTS` unset and
  add any missing policy roles as `NOLOGIN` in the role setup below.
- `reads.sql` checks ownership, effective grants, both partner scopes and
  denied reads as described below. It must return exactly one boolean
  `true` after all checks pass.

Confirm the source, schema revision, and checksums of the archive and trusted
definitions against the approved recovery record. Provide matching definitions
for any prerequisites outside the three schemas in `restore_prereqs`. Stop if
any input is missing or its provenance or revision is uncertain.

The temporary server requires a random password on loopback.
[PostgreSQL password files](https://www.postgresql.org/docs/18/libpq-pgpass.html)
If shutdown fails, keep the working directory private until the server
has stopped, then remove that directory.

```sh
env -i PATH="$PATH" LC_ALL=en_US.UTF-8 sh -s -- "${ARTIFACT:?}" "${RESTORE_IDENTITY:?}" "${RESTORE_ASSERTIONS:?}" \
	"${RESTORE_WORKDIR:?}" "${DISPOSABLE_PGPORT:?}" "${PARTNER_INPUTS:-}" <<'SH'
set -eu
umask 077
case "$5" in ''|*[!0-9]*) exit 1 ;; esac
for input in "$1" "$2" "$3"; do
	test -r "$input" && test -s "$input" || exit 1
done
partner=$6
if [ -n "$partner" ]; then
	for input in schema.dump roles.sql reads.sql; do
		test -r "$partner/$input" && test -s "$partner/$input" || {
			echo "Missing partner recovery input: $input" >&2
			exit 1
		}
	done
fi
scratch=$(mktemp -d "$4/restore.XXXXXXXX")
exec 3>&2
step='server setup'
cleanup() {
	if [ "$?" -ne 0 ]; then
		echo "Restore rehearsal failed during $step." >&3
	fi
	if [ -f "$scratch/pg/postmaster.pid" ]; then
		pg_ctl -D "$scratch/pg" -m fast -w stop || {
			echo "Check the server before removing $scratch" >&3
			exit 1
		}
	fi
	rm -rf "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
export PGHOST=127.0.0.1 PGPORT="$5" PGUSER=postgres PGDATABASE=postgres
export HOME="$scratch"
python3 -c 'import secrets; print(secrets.token_hex(32))' > "$scratch/password"
printf '127.0.0.1:%s:*:postgres:%s\n' "$PGPORT" "$(cat "$scratch/password")" > "$HOME/.pgpass"
initdb -D "$scratch/pg" -U postgres -A scram-sha-256 --pwfile="$scratch/password" \
	-E UTF8 --locale-provider=libc --locale=en_US.UTF-8 \
	> "$scratch/init.log" 2>&1
pg_ctl -D "$scratch/pg" -l "$scratch/postgres.log" \
	-o "-h 127.0.0.1 -p $PGPORT -k '' -c max_locks_per_transaction=256" -w start

step='prerequisite setup'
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
if [ -n "$partner" ]; then
	step='partner role setup'
	psql -Xqw -1 -v ON_ERROR_STOP=1 -f "$partner/roles.sql" > "$scratch/roles.log" 2>&1
fi
step='archive verification'
python3 -B studio/nightly/backup.py verify "$1" --identity "$2" --assertions "$3" \
	--port "$PGPORT" --user "$PGUSER" --template restore_prereqs
if [ -n "$partner" ]; then
	{
		step='partner archive decryption'
		age --decrypt --identity "$2" -- "$1" > "$scratch/data.dump"
		step='partner database creation'
		createdb -w --template=restore_prereqs partner_rehearsal
		step='partner schema restore'
		pg_restore -w -1 -d partner_rehearsal --section=pre-data "$partner/schema.dump"
		step='partner data restore'
		pg_restore -w -1 -d partner_rehearsal --data-only --strict-names \
			-n next -n doctorcre_auth "$scratch/data.dump"
		step='partner post-data restore'
		pg_restore -w -1 -d partner_rehearsal --section=post-data "$partner/schema.dump"
		step='row checks'
		PGOPTIONS='-c default_transaction_read_only=on' \
			psql -XqAtw -1 -v ON_ERROR_STOP=1 -d partner_rehearsal -f "$3" > "$scratch/rows.out"
		test "$(cat "$scratch/rows.out")" = t
		step='partner ownership, grants and read checks'
		PGOPTIONS='-c default_transaction_read_only=on' \
			psql -XqAtw -1 -v ON_ERROR_STOP=1 -d partner_rehearsal -f "$partner/reads.sql" > "$scratch/reads.out"
		test "$(cat "$scratch/reads.out")" = t
	} > "$scratch/partner-restore.log" 2>&1
	echo 'Partner access verified.'
fi
SH
```

The assertion file should compare expected counts and values from the archive's
snapshot and check a cross-schema relationship. This example checks one
synthetic partner and the linked sign-in row. Use the expected values for your
archive and keep the assertion file private.

```sql
SELECT (SELECT array_agg(slug ORDER BY slug) FROM next.app_user) = ARRAY['fixture-partner']
   AND (SELECT array_agg(u.id ORDER BY u.id)
        FROM doctorcre_auth."user" u JOIN next.app_user p ON p.id = u.partner_user_id
        WHERE p.is_account_partner) = ARRAY['fixture-auth'];
```

Start `reads.sql` as the rehearsal administrator. Compare the owners of
`next`, `next_partner` and `doctorcre_auth` in `pg_namespace` and the owners of
`next_partner.home_update` and `doctorcre_auth.partner` in `pg_class` with
independently recorded reference roles. Fail on a missing object or a
different owner. Use `has_column_privilege` to verify that
`engine_partner_auth` can update `doctorcre_auth.session.last_seen_at` and
cannot update `doctorcre_auth.session.token`. Raise an exception on any
mismatch before checking visibility.

Then assume the local equivalent of the Engine login and switch
to `engine_reader`. Use `SET LOCAL search_path = next_partner, next, pg_temp`
and set `engine.user_id` to each synthetic partner UUID in turn. Query
`home_update` and compare the exact expected IDs and values for each scope.
Include a row for each partner so an empty result fails. Clear the user ID
and require zero visible updates. Assert that
`engine_reader` gets SQLSTATE `42501` when reading `doctorcre_auth."user"`.
Also check that `engine_partner_auth` can read the expected sign-in mappings
through `doctorcre_auth.partner`.

Only `Partner access verified.` and a zero exit status confirm the partner
rehearsal. The second restore loads the data between the trusted schema
dump's pre-data and post-data sections, so foreign keys and triggers are
installed after the rows. Any restore error or failed assertion stops the
rehearsal. The local server and restored databases are disposable. Before
serving requests on a recovery target, compare database and object ownership,
effective grants, role memberships, and protected view definitions to the
approved reference. Verify both partner reads and the denial through the
intended Engine login on that target. Rehearse login provisioning and actual
sign-in separately. This procedure covers the matching schema definitions
and the rows and sequence values in `next` and `doctorcre_auth`.
It leaves database-level settings and ACLs, live
credentials, and data outside the selected schemas to their own recovery steps.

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
and record its timestamp, checksum, schemas and row checks privately. Before
retiring the outgoing backup, record its last run and archive state, disable
both triggers, and check for other users before revoking its credential.

## Local tests

```sh
PYTHONPATH=studio/nightly python3 -B -m unittest discover -s studio/nightly/tests -v
```

Set `NIGHTLY_TEST_PGPORT` to the port of a throwaway loopback PostgreSQL server
with a local `postgres` login to include the age restore tests. They generate
disposable identities and fixtures, check constraints and row values, reject
truncated ciphertext, and test cleanup for a scoped archive.
