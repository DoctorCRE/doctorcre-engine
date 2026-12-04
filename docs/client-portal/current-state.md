# Current behavior at the pinned base

The source pin is `beee0fdb5483b2fec52ddc4cdeb60ab0e474bdec` from `origin/main`. The projection below checks committed code. It cannot attest to deployed routes, DNS, Cloudflare account settings, the legacy Share Worker's deployed script, or production rows. No production record, website content or credential was read for this drawing.

## Keep-or-drop reconciliation

| Unit                                                                                                                            | Evidence at the pin                                                                                                                                                                                                                 | Recommended disposition                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Doc-built website registration (`deal_client_website`)                                                                          | One active registration per deal, keyed by slug, tied to a deal and client party, with a bcrypt password hash. `deal_client_website_attempt` and `deal_client_website_grant` hold password throttling and 60-second partner grants. | **Keep** slug, deal and client party as migration identity and redirect key (WS-3, WS-5). **Drop** the password hash, attempts and site grants per site after its cutover is verified (WS-6). Never translate them into portal credentials. |
| Published website contents (`schema/add-client-website-contents.sql`)                                                           | Numbered immutable revisions, ordered property rows and photo approvals per revision and property. Read through a partner-authenticated path.                                                                                       | **Keep** as the pinned source for portal website rendering (WS-2) and shortlist identity (TR-1). Release by exact revision (SH-4).                                                                                                          |
| Doc publish path (`engine/doc-skill-results.ts`)                                                                                | Private preview with sandbox CSP, exact-content approval, then publish through `CLIENT_WEBSITE_PUBLISHER`, which the committed Engine service lists omit. The confirmation takes a legacy password.                                 | **Keep** preview, exact-content approval, idempotency and last-good semantics. **Change** the publish target to a portal website release with no password field (WS-1).                                                                     |
| `share.doctorcre.com` legacy Share Worker                                                                                       | Lives outside this repo. Password or grant gate per site, encrypted static assets, some sites keep shortlist notes in D1. `CLIENT_WEBSITE_ORIGIN` points the App and Engine at it.                                                  | **Keep** serving unmigrated slugs through a pass-through binding during cutover (WS-5). **Drop** each slug's gate and assets after its verified migration (WS-6). Keep `CLIENT_WEBSITE_ORIGIN` until the last slug migrates.                |
| App `/client-portal` route                                                                                                      | `app/src/worker.js` redirects `client-portal.html?deal=` to the deal's `client-portal` tab and otherwise serves `client-website-moved.html`.                                                                                        | **Keep** as a partner bookmark redirect (WS-7).                                                                                                                                                                                             |
| App fixture password portal (`app/client-portal.html`, `app/js/client-portal*.js`, `app/css/client-portal.css` and their tests) | A fixture-only slug-and-password page reading `read-client-portal`, which the walk tests list as refused. The live route never serves it.                                                                                           | **Drop** in CP7. The real portal replaces it on its own host.                                                                                                                                                                               |
| Partner deal tab (`app/src/ui/deal-client-portal.ts`, `app/js/client-portal-link.js`)                                           | Shows the registered share URL, "Copy client link" and "Open as client" (mints a website grant).                                                                                                                                    | **Keep** the tab. **Change** Copy to the portal deep link and Open as client to the preview launch, and add enrollment, sharing, requests, tour publish and client messages sections (CP3–CP8).                                             |
| Website grant pattern (`engine/deals/client-website-access.ts`)                                                                 | Digest-only, 60-second, partner-attributed, delete-on-redeem grant through a named entrypoint.                                                                                                                                      | **Keep** the pattern for the preview grant with its own table, purpose and session kind (PV-1–PV-3).                                                                                                                                        |
| Named Engine entrypoints (`engine/worker-entry.ts`)                                                                             | `PartnerApp`, `LiveDoor` and `ClientWebsiteAccess` extend `WorkerEntrypoint`. No `ClientPortal`.                                                                                                                                    | **Add** `ClientPortal` beside them (CP2). Keep the others unchanged.                                                                                                                                                                        |
| Database connections (`engine/next-connection.ts`, `wrangler.jsonc`)                                                            | `nextTransaction` uses `set local role engine_reader` or `engine` and transaction-local `set_config`. Hyperdrive bindings are `DATABASE`, `DATABASE_WRITER` and `PARTNER_AUTH_DATABASE`.                                            | **Keep** the transaction-local pattern. **Add** `CLIENT_PORTAL_DATABASE` (caching disabled) and `portalTransaction` with its own login and roles (DB-1, DB-3). Never reuse `engine` or `engine_reader` for portal requests.                 |
| Row-level security                                                                                                              | RLS exists for Doc chat and knowledge tables, and `force row level security` is applied by helper blocks in `schema/next.sql`. No portal principal or policy exists.                                                                | **Keep** the precedent. **Add** `schema/client-portal.sql` with FORCE RLS on every `portal_*` table (DB-5).                                                                                                                                 |
| Contacts and deal parties (`party_email`, `deal_party`)                                                                         | An address is unique per party, so one mailbox can match several parties. Deal roles include client and client contact.                                                                                                             | **Keep** as the identity source. **Add** explicit enrollment and a one-mailbox-one-contact index (DB-2). Company links grant nothing.                                                                                                       |
| `DEAL_DOCUMENTS` R2 and file rules                                                                                              | Partner uploads stream through the bucket binding. `engine/post-media.ts` caps files at 25 MiB. Partner downloads use attachment and nosniff. No quarantine prefix, no scan and no portal authorization.                            | **Keep** the bucket, streaming helpers and 25 MiB cap. **Add** the disjoint `portal-quarantine/<uuid>` prefix, checks and request-scoped finalize (DC-3–DC-6).                                                                              |
| `document`                                                                                                                      | Versioned deal files with hash, size, type and supersession.                                                                                                                                                                        | **Keep**. Accepted uploads file once into it (DC-6). Releases pin an exact version (SH-4).                                                                                                                                                  |
| `tour_plan` and `tour_stop`                                                                                                     | Plans with a revision counter, planned day and time, internal notes, and ordered property stops.                                                                                                                                    | **Keep** as the partner source. **Add** a client-safe published revision that never copies internal notes (TR-3).                                                                                                                           |
| `deal_property`                                                                                                                 | Links a property to a deal.                                                                                                                                                                                                         | **Keep** as the release subject for the shortlist (TR-1).                                                                                                                                                                                   |
| `activity` and `activity_about`                                                                                                 | Notes, calls, meetings and email linked to a deal. Partner Activity merges internal sources.                                                                                                                                        | **Keep**. Portal messages add one `note` Activity per message with the client as `from_party_id` (MS-3). The portal roles get no grant on these tables.                                                                                     |
| `home_update`                                                                                                                   | Owner-scoped durable update rows with read state.                                                                                                                                                                                   | **Keep**. Client messages, completed uploads and reschedule requests add `kind = 'update'` rows for owning partners (MS-3, DC-5, TR-5).                                                                                                     |
| Phone push (`engine/phone-push/outbox.ts`, `schema/add-partner-push-devices.sql`)                                               | Enrolled devices, events and deliveries with owner filtering, dedupe and quiet hours.                                                                                                                                               | **Keep** and admit portal events through it after commit (MS-4).                                                                                                                                                                            |
| Live notices (`engine/live/partner-ping.ts`, `LIVE_DOOR`)                                                                       | Post-commit partner live notices through the live channel.                                                                                                                                                                          | **Keep** and emit portal notices after commit (MS-4).                                                                                                                                                                                       |
| Client Copy (`playbook_snapshot`)                                                                                               | Partner-scoped approved revisions, downloadable while a new preview is pending.                                                                                                                                                     | **Keep**. Release an exact approved revision to the portal (SH-4).                                                                                                                                                                          |
| Transactional mail                                                                                                              | No `send_email` binding. Outbound mail goes through local Outlook.                                                                                                                                                                  | **Add** the `PORTAL_MAIL` Cloudflare send binding restricted to `portal@doctorcre.com`. Leave Outlook and inbound MX untouched.                                                                                                             |
| Turnstile                                                                                                                       | No widget, secret or Siteverify call.                                                                                                                                                                                               | **Add** per environment (AU-1, AU-2).                                                                                                                                                                                                       |

## Mounted entry points at the pin

| Entry point                                        | Baseline behavior                                                                                              |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| App `/client-portal` (`client-portal.html`)        | Redirects `?deal=` to `/deals?deal=…&tab=client-portal`, else serves the moved page. Partner sign-in required. |
| App deal tab "Client website"                      | Copy client link and Open as client through the website grant.                                                 |
| `ClientWebsiteAccess` entrypoint                   | Redeems a website grant or checks a site password for the legacy Share Worker.                                 |
| `PartnerApp` entrypoint                            | Every partner screen read and save, behind the App's partner cookie forwarding.                                |
| `LiveDoor` entrypoint                              | Due timers, replies and phone push for the live channel.                                                       |
| Doc publish confirm                                | Approves exact website content and publishes through the optional website publisher.                           |
| `GET /api/engine/deals/:deal/tours` and tour saves | Partner tour plans and stops with revision checks.                                                             |
| `client.doctorcre.com`                             | Not mounted. No route, binding, cookie or entrypoint exists.                                                   |

## Executable source inventory

Each row is `id|repo|expected|path|extended regex`. Extract the Bash block below and run it from the repository root. The verifier reads this drawing and projects the pinned Git object. It never queries a live database.

```text
HOST-WEBSITE-ORIGIN|engine|present|app/wrangler.jsonc|"CLIENT_WEBSITE_ORIGIN": "https://share.doctorcre.com"
HOST-PORTAL-ORIGIN|engine|absent|app/wrangler.jsonc|CLIENT_PORTAL
HOST-PARTNER-BINDING|engine|present|app/wrangler.jsonc|"entrypoint": "PartnerApp"
HOST-MOVED-ROUTE|engine|present|app/src/worker.js|routeAsset === 'client-portal.html'
HOST-PARTNER-COOKIE|engine|present|app/src/worker.js|__Host-doctorcre_session
ENTRY-PARTNER|engine|present|engine/worker-entry.ts|export class PartnerApp extends WorkerEntrypoint
ENTRY-LIVE|engine|present|engine/worker-entry.ts|export class LiveDoor extends WorkerEntrypoint
ENTRY-WEBSITE|engine|present|engine/worker-entry.ts|export class ClientWebsiteAccess extends WorkerEntrypoint
ENTRY-PORTAL|engine|absent|engine/worker-entry.ts|class ClientPortal extends
ENTRY-TURNSTILE|engine|absent|engine/worker-entry.ts|[Tt]urnstile|siteverify
DB-AUTH-HYPERDRIVE|engine|present|wrangler.jsonc|"binding": "PARTNER_AUTH_DATABASE"
DB-PORTAL-HYPERDRIVE|engine|absent|wrangler.jsonc|CLIENT_PORTAL_DATABASE
DB-MAIL-BINDING|engine|absent|wrangler.jsonc|send_email
DB-READER|engine|present|engine/next-connection.ts|set local role engine_reader
DB-STAMP|engine|present|engine/next-connection.ts|set_config\('engine.user_id'
DB-AUTH-ROLE|engine|present|schema/partner-auth.sql|create role engine_partner_auth nologin
DB-AUTH-GUARD|engine|present|schema/partner-auth.sql|rolbypassrls
DB-RLS-PARTNER|engine|present|schema/next.sql|alter table doc_conversation enable row level security
DB-FORCE-PRECEDENT|engine|present|schema/next.sql|force row level security
DB-PORTAL-ROLE|engine|absent|schema/next.sql|engine_client_portal|client_portal_preview
DB-TEST-LOADER|engine|present|scripts/test-database.ts|export async function loadNextSection
DB-DRAWINGS|engine|present|engine/database-drawings.test.ts|next\.deal_phase_change
WEB-REGISTRATION|engine|present|schema/next.sql|create table deal_client_website \(
WEB-GRANT|engine|present|schema/next.sql|create table deal_client_website_grant \(
WEB-REVISION|engine|present|schema/add-client-website-contents.sql|create table if not exists deal_client_website_revision
WEB-PHOTO|engine|present|schema/add-client-website-contents.sql|create table if not exists deal_client_website_photo_approval
WEB-GRANT-TTL|engine|present|engine/deals/client-website-access.ts|interval '60 seconds'
WEB-PUBLISHER|engine|present|engine/doc-skill-results.ts|CLIENT_WEBSITE_PUBLISHER
WEB-LINK|engine|present|app/src/ui/deal-client-portal.ts|Copy client link
WEB-LEGACY-PAGE|engine|present|app/js/client-portal-client.js|read-client-portal
PARTY-EMAIL|engine|present|schema/next.sql|create table party_email \(
PARTY-DEAL|engine|present|schema/next.sql|create table deal_party \(
DOC-TABLE|engine|present|schema/next.sql|create table document \(
DOC-BUCKET|engine|present|engine/attachments.ts|c\.env\.DEAL_DOCUMENTS
DOC-CAP|engine|present|engine/post-media.ts|MAX_FILE_BYTES = 25 \* 1024 \* 1024
DOC-QUARANTINE|engine|absent|engine/attachments.ts|portal-quarantine
PROP-DEAL|engine|present|schema/next.sql|create table deal_property \(
TOUR-PLAN|engine|present|schema/next.sql|create table tour_plan \(
TOUR-STOP|engine|present|schema/next.sql|create table tour_stop \(
TOUR-READ|engine|present|engine/deals/tours.ts|const toursPath = "/deals/:deal/tours"
ACT-TABLE|engine|present|schema/next.sql|create table activity \(
ACT-ABOUT|engine|present|schema/next.sql|create table activity_about \(
HOME-UPDATE|engine|present|schema/next.sql|create table home_update \(
PUSH-QUIET|engine|present|engine/phone-push/outbox.ts|quiet_until
PUSH-DEVICE|engine|present|schema/add-partner-push-devices.sql|create table if not exists next\.partner_push_device
LIVE-PING|engine|present|engine/live/partner-ping.ts|export async function stagePartnerPing
COPY-SNAPSHOT|engine|present|schema/next.sql|create table playbook_snapshot \(
```

````bash
set -euo pipefail
root=$(git -C "${1:-.}" rev-parse --show-toplevel)
drawing=${2:-"$root/docs/client-portal/current-state.md"}
pin=beee0fdb5483b2fec52ddc4cdeb60ab0e474bdec

if ! rows=$(awk '
	$0 == "```text" { count++; open = 1; next }
	open && $0 == "```" { open = 0; next }
	open { print }
	END { if (count != 1 || open) exit 1 }
' "$drawing"); then
	echo "FAIL probe fence: expected one closed text fence" >&2
	exit 1
fi
expected_ids="HOST-WEBSITE-ORIGIN HOST-PORTAL-ORIGIN HOST-PARTNER-BINDING HOST-MOVED-ROUTE HOST-PARTNER-COOKIE ENTRY-PARTNER ENTRY-LIVE ENTRY-WEBSITE ENTRY-PORTAL ENTRY-TURNSTILE DB-AUTH-HYPERDRIVE DB-PORTAL-HYPERDRIVE DB-MAIL-BINDING DB-READER DB-STAMP DB-AUTH-ROLE DB-AUTH-GUARD DB-RLS-PARTNER DB-FORCE-PRECEDENT DB-PORTAL-ROLE DB-TEST-LOADER DB-DRAWINGS WEB-REGISTRATION WEB-GRANT WEB-REVISION WEB-PHOTO WEB-GRANT-TTL WEB-PUBLISHER WEB-LINK WEB-LEGACY-PAGE PARTY-EMAIL PARTY-DEAL DOC-TABLE DOC-BUCKET DOC-CAP DOC-QUARANTINE PROP-DEAL TOUR-PLAN TOUR-STOP TOUR-READ ACT-TABLE ACT-ABOUT HOME-UPDATE PUSH-QUIET PUSH-DEVICE LIVE-PING COPY-SNAPSHOT"
ids=$(printf '%s\n' "$rows" | cut -d '|' -f 1 | paste -sd ' ' -)
if [[ "$ids" != "$expected_ids" ]]; then
	echo "FAIL ordered probe IDs" >&2
	exit 1
fi

count=0
while IFS='|' read -r id repo expected path pattern; do
	[[ "$repo" == engine && "$expected" =~ ^(present|absent)$ && -n "$pattern" ]]
	git -C "$root" cat-file -e "$pin:$path"
	actual=present
	if git -C "$root" grep -q -E -e "$pattern" "$pin" -- "$path"; then
		:
	elif [[ $? -eq 1 ]]; then
		actual=absent
	else
		echo "FAIL $id: git grep failed" >&2
		exit 1
	fi
	if [[ "$actual" != "$expected" ]]; then
		echo "FAIL $id: expected $expected, found $actual" >&2
		exit 1
	fi
	count=$((count + 1))
done <<< "$rows"
printf 'PASS %s: %d/%d source probes\n' "$pin" "$count" "$count"
````

## Negative controls

Create temporary copies of this file and use the same verifier and pin.

1. Flip `ENTRY-PORTAL` from absent to present. The exact ID must fail the source check.
2. Remove the complete text fence. The verifier must fail before probing.
3. Drop the `COPY-SNAPSHOT` row and keep the fence. The verifier must fail the ordered IDs check.

The following reproduces the base result and all three controls. A probe script extracted from the unmodified drawing runs against every variant.

`````sh
set -eu
drawing=docs/client-portal/current-state.md
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
awk '$0 == "````bash" { run = 1; next } run && $0 == "````" { exit } run' "$drawing" > "$scratch/probe"
bash "$scratch/probe" . "$drawing"
sed 's/^ENTRY-PORTAL|engine|absent|/ENTRY-PORTAL|engine|present|/' "$drawing" > "$scratch/inverted"
awk '$0 == "```text" { skip = 1; next } skip && $0 == "```" { skip = 0; next } !skip' "$drawing" > "$scratch/missing-fence"
sed '/^COPY-SNAPSHOT|/d' "$drawing" > "$scratch/dropped-row"
for control in inverted missing-fence dropped-row; do
  status=0
  result=$(bash "$scratch/probe" . "$scratch/$control" 2>&1) || status=$?
  printf '%s (exit %s)\n%s\n' "$control" "$status" "$result"
  test "$status" -eq 1
done
`````

[Exact results](README.md#gate-1-proof)
