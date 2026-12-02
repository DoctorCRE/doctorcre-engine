# Verification

## Gate 1 source inventory

Run from the engine root. The script under test stays the same for each input. The command checks that all three controls exit with status 1.

```bash
set -euo pipefail
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
source_doc=docs/attention-os/current-state.md
awk '
  BEGIN { tick=sprintf("%c",96); prefix="^" tick tick tick tick "*" }
  $0 ~ prefix "bash$" { on=1; next }
  on && $0 ~ prefix "$" { exit }
  on { print }
' "$source_doc" > "$work/probe.sh"
test -s "$work/probe.sh"
sed 's/^AO-1|engine|absent|/AO-1|engine|present|/' "$source_doc" > "$work/inverted.md"
awk '
  BEGIN { fence=sprintf("%c%c%c",96,96,96) }
  $0 == fence "text" { skip=1; next }
  skip && $0 == fence { skip=0; next }
  !skip { print }
' "$source_doc" > "$work/missing.md"
sed '/^S-01|/d' "$source_doc" > "$work/dropped.md"
bash "$work/probe.sh"
for control in inverted missing dropped; do
  status=0
  bash "$work/probe.sh" "$work/$control.md" || status=$?
  printf '%s exit %s\n' "$control" "$status"
  test "$status" -eq 1
done
```

Run `npx biome ci docs/attention-os/` for the checked-in HTML and SVG documents. Generate SVGs from the four versioned Mermaid definitions using Foreman's `docs/graph/blueprint/render.mjs` from the Tools Graph repo, Mermaid CLI 11.4.2, layout `elk`, and `flowchart.htmlLabels: false`. The renderer checks label/label and label/node overlap plus connector intrusion into another label or node. Verify connector pairs separately for interior crossings. Confirm the committed SVGs retain the checked geometry after XML cleanup. Check the HTML's local links and diagram controls. Scan the staged drawing and vectors for real business identifiers, secrets, email addresses, phone numbers and private source paths.

## Synthetic paired run

Use made-up partner IDs A and B, a Deal fixture owned by A, a Lead fixture and source messages limited to the permitted mailboxes. Use a controlled clock, explicit commit ordering and test push sinks. Capture exact engine/app SHAs and fixture digest before the run.

| Checkpoint             | Fixture and action                                                                                                                                                                                                                                                                         | Observable result                                                                                                                                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| V1 · AO-1, AO-12       | Open Settings for both partners. A saves a different schedule while B keeps defaults. Save an invalid list and retry a successful save key.                                                                                                                                                | Only A changes. The saved schedule is authoritative after reload. Invalid fields preserve state. Same-key replay returns the same saved outcome. Old app calls omitting the field preserve the schedule.                                          |
| V2 · AO-2, AO-3, AO-10 | Commit a due-soon confirmed date, direct ask, routine proposal and ordinary field edit. Create then settle another routine proposal before launch. Read just before and at a sweep.                                                                                                        | Only the urgent sources appear immediately. The eligible routine proposal contributes once at release. The settled proposal and Tier 3 item add nothing to attention counts. Existing history still exposes the authorized edit.                  |
| V3 · AO-4              | Queue 26 Doc events during quiet hours, with one then resolved or inaccessible. End quiet before the morning window. Run two overlapping dispatcher ticks, simulate an uncertain outcome and run again. Repeat with opt-out, a quiet interval spanning the first window and #1825 enabled. | No burst at quiet end. At most one grouped push with only eligible counts, one consumed reservation, and no later individual send of its members. No phone push for opt-out or zero eligible events. The #1825 case follows the approved Q3 rule. |
| V4 · AO-5, AO-11       | Create a Deal proposal and an eligible unfiled shared email with A in To and B in CC. Open both Home queues, direct card and authorized Deal card.                                                                                                                                         | Each proposal appears only in the current holder's actionable Home. The Deal badge identifies the exact proposal holder. An inaccessible source contributes no badge, count or detail. Cover's empty queue and actor are preserved.               |
| V5 · AO-6, AO-7        | A hands the proposal to B, replays the key, then B settles while a competing transfer uses stale state. Exercise an inaccessible recipient and each approved terminal transition.                                                                                                          | One holder and one ask after the transfer. Refused transfer changes neither table. Settlement clears the ask in the same transaction, including before first read. No stale or duplicated notification remains.                                   |
| V6 · AO-8, AO-9, AO-11 | Open the Deal prior to any visit for either partner. Commit a new edit with a higher ID ahead of the transaction holding a lower ID. Read and acknowledge the represented snapshot, then commit the lower ID.                                                                              | Baseline returns zero history. A's receipt affects A only. The lower ID remains unseen on the next read. Out-of-order valid receipt saves never remove acknowledged keys.                                                                         |
| V7 · AO-8, AO-9, AO-11 | Use a limit smaller than total unseen, switch records mid-read, leave a pane hidden, remove source access between read and save, and try an invalid or other-partner receipt.                                                                                                              | Only represented keys are acknowledged. Wrong-generation and hidden responses cause no POST. Invalid or revoked source is refused with zero writes. Dates and known nulls render distinctly from unknown values.                                  |
| V8 · AO-10–AO-12       | Use app and engine on exact paired heads, then test old engine responses and proxy authorization.                                                                                                                                                                                          | Expected screens render through the signed-in proxy. Old shapes still work. Absent capability is distinguishable from an empty state and a failed supported read.                                                                                 |

## Response and contract projection

| Contract                      | Assertion on integrated head                                                                                                                                                                                                                                         |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Preferences                   | Reads and committed saves return the same ordered `sweep_times: string[]`, preserve legacy keys, and reject stale `base_version` without modifying the row.                                                                                                          |
| Home v6                       | `schema_version`, `reminders`, `inbox` and `waiting` keep their types. `attention_sweep` is additive. All item IDs resolve under the same current partner auth. Cover omits the field.                                                                               |
| Updates and count             | Existing tab cursors still work. Tier-scoped cursors cannot be reused in a different scope. Source lifetime, holder, access, hold and mark eligibility agree between released lists and attention counts. Quiet activity never contributes to unread.                |
| Proposal handoff              | Commit locks the pending proposal and updates holder and ask together. An ask satisfies exactly one source constraint. Terminal proposal changes leave no open ask. Direct decisions and handoffs recheck holder and source access.                                  |
| Deal overview                 | Each projected proposal and holder tuple matches an authorized current proposal. Hidden source gives no projection. Existing Deal owner and attention fields retain their meaning.                                                                                   |
| Visit read and acknowledgment | Fields and kinds remain compatible with the paired app parser. Baseline and late-lower-ID proofs use real distinct transactions. Receipt authentication and exact set inclusion are checked server-side. Verify a route refusal produces no visit or seen-key write. |
| Push                          | Release and reservation test drives the existing scheduled entry and a fake sink. Logs and phone payload contain only eligible data. Same reservation prevents duplicate sends across concurrent and retried ticks.                                                  |

## Approved producer matrix

Keep released work and its marks. Keep held alerts at their existing `held_until` and existing delivery path without duplicate assignments or pushes. Classify new events forward.

During migration pre-apply, the old Worker still supersedes same-activity filing alternatives and can save routine proposals and eligible reply drafts without sweep assignments. The new Worker shows those items as already released and scopes filing settlement to the deciding holder. The pre-applied migration supports both Workers.

| Producer and status                                                                                                  | Contract                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Open confirmed critical date due in 0–3 Central days                                                                 | Tier 1. Deduplicate against the existing warning using the stable occurrence key.                                                                            |
| Direct partner mention or open ask; urgent deal blocker requiring action                                             | Tier 1.                                                                                                                                                      |
| Blocked or failed reply; blocked or failed Doc follow-up with a structured unresolved state requiring partner action | Tier 1.                                                                                                                                                      |
| Blocked or failed reply or Doc follow-up without that structured unresolved actionable state                         | Retain existing producer path.                                                                                                                               |
| New routine proposal, non-urgent reply, workflow suggestion                                                          | Tier 2 when authorized and eligible.                                                                                                                         |
| Ordinary edit, copied history, automatic filing                                                                      | Tier 3.                                                                                                                                                      |
| Checklist reminder, ordinary attention reason, tour feedback, longer-horizon warning                                 | Retain existing path unless explicitly migrated. A migration shares the stable occurrence key and suppresses the existing reminder to prevent a second send. |

Verify eligible and excluded examples for every conditional producer, cutover held and released states, and zero duplicate sends. Verify earlier and simultaneous summary cases, retry fencing, ordered authorized fallback, revisions and ask history. Exercise receipt scope, expiry, rotation, large exact baselines and rollback of both visit tables. Verify both DST occurrences map to the earlier instant.
