# Verification

## Verify the drawing

1. Run the source inventory and the three negative controls with the `sh` block at the end of [current state](current-state.md#negative-controls) from the repository root. The base run must print `PASS ... 61/61 source probes` and each control must exit 1.
2. Validate the Foreman package against Foreman's own loaders: `LargePlan` reads [foreman-plan.yaml](foreman-plan.yaml) at the drawing commit, `clean_slices` checks every listed path at the base, `resolve_lanes` checks lane assignment, ordering and disjoint ownership, and `read_replay_pins` checks the fixture and the tracked adapter.
3. Render `views/*.mmd` with `@mermaid-js/mermaid-cli` 11.4.2 and Foreman's `render.mjs` and `mermaid.json` (`layout: "elk"`, `htmlLabels: false`). It fails on any label overlapping a node or label and any connector crossing a node or label. A second pass checks connectors against each other. Every view must report zero.
4. Run `npx biome check docs/deal-capture-plan-linking/` from the repository root with the repository's own `node_modules`. It must exit 0.

## Gate 1 results

Recorded by the designer on the drawing commit against `af2290ab15e3dc30acda5e54b1eabacdacb3e5c5`.

```text
PASS af2290ab15e3dc30acda5e54b1eabacdacb3e5c5: 61/61 source probes
inverted (exit 1)
FAIL CAL-OCCURRENCE: expected present, found absent
missing-fence (exit 1)
FAIL probe fence: expected one closed text fence
dropped-row (exit 1)
FAIL ordered probe IDs
```

```text
SVG overlap check passed for 4 diagrams.
overview: 10 nodes, 10 connectors, 5 labels, 0 connector crossings
wave1-plan-and-money: 22 nodes, 23 connectors, 12 labels, 0 connector crossings
wave2-live-capture: 21 nodes, 22 connectors, 16 labels, 0 connector crossings
wave3-portfolio-backfill: 11 nodes, 12 connectors, 7 labels, 0 connector crossings
```

The connector check was itself tested on a complete three-by-three graph, which cannot be drawn without crossings. It reported 9 crossings. Only `wave2-live-capture` changed in this revision. The other three views were re-rendered for the check and kept as committed.

Foreman's loaders from `bookout-labs/tools` main at `522ed70d3` accepted the package read at the drawing commit:

```text
index keys: base brief decisions drawing fixture glossary integration keep_or_drop lanes projection slices starting_state
slices in dependency order: W2-A mail links, W2-C records, W2-D Studio, W2-B lease
lane lane-mail-and-lease: 2 slices, 21 files
lane lane-records: 1 slice, 26 files
lane lane-studio-capture: 1 slice, 10 files
lane file overlap: none, 57 distinct files
integration projection_check: repository check
fixture: DoctorCRE/doctorcre-engine#2140, .claude/skills/verify-engine/replay.py tracked at base, foreman-doctorcre-replay:1, 120 s, 13 events
starting state: UTF-8 JSON object
```

Adding `schema/next.sql` to the Studio slice made `resolve_lanes` refuse the plan with "schema/next.sql is owned by both lane lane-records and lane lane-studio-capture", so the disjointness check is live. The adapter's own `fixture_events` parser accepted all 13 events, and every `$state` reference resolves in the starting state. `npx biome check docs/deal-capture-plan-linking/` exited 0 with no errors.

## Synthetic replay checkpoints

The [fixture](replay-fixture.json) runs on the integrated head in the `foreman-doctorcre-replay:1` image with the [starting state](replay-starting-state.json). Every name, address, day, digest and amount is made up. The Gate 2 trace writer derives the authoritative expected trace from this drawing. The designer's checkpoints below are what that trace must reach.

| Observation                       | Checkpoint                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `links.same_mailbox_conversation` | `{ outcome: "linked", deal_id: <cedar>, rule: "conversation" }`. Joe's own filing 20 days earlier with the same two outside addresses decides it. Dell's filing of the same conversation to Birch is ignored.                                                                                                                                                                                                |
| `links.closed_deal_ambiguity`     | `{ outcome: "review", reason: "several_deals" }`. The open Birch deal and the closed first-office deal of the same client both share the address and the property.                                                                                                                                                                                                                                           |
| `links.reviewed_conflict`         | `{ outcome: "conflict", code: "link_conflict", reviewed_deal_id: <cedar> }`. An explicit binding to Birch cannot sit beside a partner's reviewed Cedar link.                                                                                                                                                                                                                                                 |
| `attachments.accepted_link`       | In order: `synthetic-attachment-1` is `file` to Cedar, `-2` is `reuse_document` with the existing document, `-3` is `object_missing` and `-4` is `object_mismatch`.                                                                                                                                                                                                                                          |
| `attachments.other_mailbox`       | All four attachments are `not_in_mailbox`, because Dell's mailbox does not hold the message.                                                                                                                                                                                                                                                                                                                 |
| `lease.executed_candidate`        | `document_type` is `lease` and `executed` is true. `executed_on` 2026-10-15, `commencement_on` 2027-01-01, `expiration_on` 2036-12-31, `premises_address` and `suite_label` are found with their citations. `rent_per_sf_yr` is contradictory between 32.50 and 34.00, although the structured reading carries confidence 0.99. `problems` is exactly `rent_per_sf_yr_contradictory` and `savable` is false. |
| `lease.unsigned_draft`            | `executed` is false because only the tenant signed and no execution date exists. `problems` includes `document_not_executed` and `executed_on_missing`. `savable` is false.                                                                                                                                                                                                                                  |
| `lease.target`                    | `{ status: "resolved", property_id: <100 Example Way>, suite_ids: [<suite 210>] }`.                                                                                                                                                                                                                                                                                                                          |
| `calendar.moved`                  | `action` is `moved`. The row has revision 2, status `moved`, the 2026-12-09 times and `observed_at` 2026-12-04T14:00:00Z.                                                                                                                                                                                                                                                                                    |
| `calendar.stale`                  | `action` is `stale` and the row equals the stored revision 1.                                                                                                                                                                                                                                                                                                                                                |
| `calls.cedar_purpose`             | `requirements` is `proved_on_day` from `call_report` on 2026-11-18. `market_survey` is `open`.                                                                                                                                                                                                                                                                                                               |
| `calls.birch_no_purpose`          | Both steps are `open`. The same call filed to Birch proves nothing there without its own purpose row.                                                                                                                                                                                                                                                                                                        |
| `snapshot.final`                  | Records the three synthetic deals. No event writes saved state.                                                                                                                                                                                                                                                                                                                                              |

## Response and contract projection on the integrated head

Run this from the repository root on the combined head after the three lanes merge. Each row must match. It complements `npm run check` and the Studio unit tests, which run the behavior tests named in [slices](slices.md).

```sh
set -eu
head=$(git rev-parse HEAD)
while IFS='|' read -r id expected file pattern; do
	if git grep -q -E -e "$pattern" "$head" -- "$file"; then actual=present; else actual=absent; fi
	test "$actual" = "$expected" || { echo "FAIL $id: expected $expected, found $actual"; exit 1; }
done <<'ROWS'
LINK-LADDER|present|engine/activity/link-ladder.ts|export function linkLadder
LINK-OLD-INHERITANCE|absent|engine/activity/filing-evidence.ts|export async function knownMailDestination
LINK-OPEN-ONLY|absent|engine/activity/filing-evidence.ts|not in \('closed', 'dead'\)
LINK-CONFLICT|present|engine/answer.ts|link_conflict
ATT-DISPOSITIONS|present|engine/attachment-filing.ts|export function attachmentDispositions
ATT-WAITING|present|engine/attachments.ts|waiting_for_link
ATT-FOLDER-RULE|absent|studio/mail/intake.py|def linked_deal
LEASE-READINGS|present|engine/deals/lease-candidate.ts|export function leaseReadingsOf
LEASE-CANDIDATE|present|engine/deals/lease-candidate.ts|export function leaseCandidateOf
LEASE-TARGET|present|engine/deals/lease-candidate.ts|export function leaseTargetOf
LEASE-EXTRACTIONS|present|engine/deals/lease-intake.ts|/deals/:deal/documents/:document/extractions
LEASE-SAVE|present|engine/deals/lease-intake.ts|/deals/:deal/leases
LEASE-COMMENCEMENT|present|schema/next.sql|'lease_commencement', l\.commencement_on
LEASE-MIGRATION|present|schema/add-live-capture-records.sql|'lease_commencement', l\.commencement_on
CAL-TABLE|present|schema/next.sql|create table calendar_occurrence \(
CAL-MIGRATION|present|schema/add-live-capture-records.sql|create table (if not exists )?calendar_occurrence \(
CAL-CHANGE|present|engine/calendar/occurrences.ts|export function occurrenceChange
CALL-TABLE|present|schema/next.sql|create table call_purpose \(
CALL-MIGRATION|present|schema/add-live-capture-records.sql|create table (if not exists )?call_purpose \(
CALL-RULE|present|engine/deals/step-evidence.ts|call_report
INV-SENDERS|present|engine/invoice-evidence.ts|/invoice-emails/senders
INV-STUDIO|present|studio/mail/intake.py|/jobs/invoice-emails
PDF-READER|present|studio/mail/requirements.txt|pypdf
ROWS
echo "PASS integrated projection on $head"
```

Contract assertions the batch tests must make:

- `POST /jobs/activities` keeps its request shape and adds `link` to its receipt. `POST /jobs/activities/:activity_id/about` answers `409 link_conflict` with `reviewed_deal_id` for a job beside a reviewed link and is unchanged for partners.
- `POST /jobs/attachments` without `deal_id` answers `201 { status: "filed", document_id, existing }` or `202 { status: "waiting_for_link" }`, or `409 email_not_stored`, `409 file_not_uploaded` or `422 object_mismatch` with no write. With `deal_id` it keeps today's shape.
- `POST /jobs/deals/:deal/documents/:document/extractions` answers `201 { extraction_id, existing, coverage, structured_allowed, candidate }` or `403 unknown_job`, `404 not_found`, `409 pdf_text_missing`, `409 target_changed`, `409 extraction_attempted`, `409 key_reuse`, `422 sha256_mismatch` or `422 invalid_field_value`, each with no partial write.
- `POST /deals/:deal/leases` answers `201 { ok, lease_id, lease_version_id, version, proposed }` or `403 unknown_job`, `404 deal_not_found`, `404 not_found`, `409 target_changed`, `409 version_conflict` with `current_version`, `422 document_not_lease` or `422 document_not_executed` unless attested, `422 property_unresolved` with `choices` or `422 invalid_field_value`, each with no partial write.
- `PUT /jobs/calendar/agenda` keeps its snapshot shape and `409 agenda_superseded`. Occurrences never change `activity` rows.
- `POST /jobs/call-captures/:source/report` keeps its receipt. `/candidates` and `/report` without `consent: "all_participants"` (missing or `"not_obtained"`), or `purposes` naming an unknown deal, step or participant, answer `422 invalid_field_value`.
- `POST /jobs/invoice-emails`, `GET /jobs/invoice-emails` and the nightly dispatch keep their shapes. `GET /jobs/invoice-emails/senders` answers `{ senders }` for `mail_capture` and `403 unknown_job` otherwise.
- No Wave 2 read writes `deal_todo_progress`, `playbook_completion`, `deal_plan_date`, `critical_date` status, `activity_about` or `deal_phase_change`.

## On the real screen

After merge the coordinator checks, on production, one partner's newly captured thread on a deal page (linked by rule or waiting in filing review), one filed attachment in that deal's files, the proposed lease dates on a deal whose lease a partner saved through the new door, and the deal's Plan step proof. Record the check in the PR. The lease candidate review needs an App screen, which is a follow-up outside this engine batch.
