# Reconcile the starting commits

The November 29 queue snapshot predates these mains. This reconciliation reads the exact commits below. It covers partner entry points, the storage and access contracts they use, and any older behavior a test fixture could mask. Deployment and data completeness are separate checks.

- Engine `7ee5c7fdbc87e197289e5522336f7a3e205f7a8e` includes Doc's deal update, reply and filing work and copied deal phase source events. The Graphify map at `e0816087` identified the read path. Git checks the newer commit. The old CARR map located the predecessor behavior for deal reads and negotiation. File-level checks below use the engine and app mains.
- App `14bc49d294c82bd447199307096ad20e50b4fbd5` includes the List grouping and polish from the previous pin `b26fc96edafda702cddf9b4b2a0dcf5845ed4d86` plus the Ask Doc launch and review work. [List grouping](https://github.com/DoctorCRE/doctorcre-app/pull/1779) · [App #1796](https://github.com/DoctorCRE/doctorcre-app/pull/1796)
- The earlier right-click menu issue covered Deals and Home. Its closure leaves the directory extension in G09. [App issue 1380](https://github.com/DoctorCRE/doctorcre-app/issues/1380)

All 26 units retain work. No unit is fully done on these bases. A shipped portion stays in its current owner or test path. The drawing carries forward narrower existing behavior where an idea extends it. The owner still needs to approve the drawing, outstanding questions, and any recommended change to the base.

## Keep or drop

| Unit and source                          | Starting behavior or difference                                                                                                                                                                                             | Recommended disposition                                                                                                                                                       |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-board · Gr8r 16, Later line 75         | The phase Set is shared in memory. A drop on a folded column already calls the normal move path. The folded render has a two-name preview.                                                                                  | Keep the move handler. Keep the device persistence and approved strip presentation in scope. Treat Later line 75's list fit as covered by the newer List work.                |
| D-list · Gr8r 11, App #1779              | List phase grouping, folds, Parked and one-line desktop rows landed. The board query has client, market, last touch, first entry by phase, and next critical date. It does not promise latest phase entry or List progress. | Keep the shipped fit and grouping. Add remaining groups, column selection and exact inline edits. Check what the existing read supplies before adding the two optional facts. |
| D-owner · Deal A4, Later line 90         | The acceptance engine reads `edits.owner_party_id`. The edit form submission sends only `what` and `due_on`.                                                                                                                | Keep the decision door. Add the owner control and obtain exact current partner IDs.                                                                                           |
| D-tours · Deal C3, Later line 89         | Tour editor shows deal-linked properties and search. The engine site registration owns access. The linked list is independent of website order and contents.                                                                | Keep ordered stop save and property search. Wait for the stored site-contents contract before wiring website properties.                                                      |
| D-packet · Deal C4                       | The tour stop-list preview can copy text. The editor has no packet action.                                                                                                                                                  | Keep Copy stop list. Add browser printing after the ordered tour is saved.                                                                                                    |
| T-leases · Timeline D5, Gr8r 1           | The ending view exists. The renewal form and engine save already carry `renews_lease_id` through the normal creation path. The Timeline mount supplies deal rows.                                                           | Keep the view and create door. Add the authorized 24-month lane read and preselection. Confirm record availability outside this drawing.                                      |
| T-more · Timeline L1–L3                  | The checklist includes purchase and land. The adjustable typical-length map serves lease tasks only.                                                                                                                        | Keep the existing length and checklist behavior. Add the missing timings and evidence once the workflow and values are approved.                                              |
| T3-02 · T3 idea 2                        | Existing change history supports actor and evidence reads and save concurrency. The by-user Updates feed tracks its own read state. Engine #1627 retains the exact source event when a copied phase has one.                | Keep copied phase provenance. Keep save versions and Updates marks independent. Add a record visit boundary and partner-visible delta after field history and panel design.   |
| T3-03 · T3 idea 3                        | Activity has copied and native change facts. The engine exposes specific automatic phase Undo.                                                                                                                              | Keep the existing Undo as a specific action. Add evidence-backed earlier values and approved restores through the normal save rules.                                          |
| T3-06 · T3 idea 6                        | The legacy deal detail returns `negotiation_rounds`. The next detail omits both legacy rounds and typed offers. The schema stores `offer`, its documents, and claims.                                                       | Keep the native typed source. Add the partner projection and Documents comparison. The current fixture and legacy payload are insufficient evidence for a current route.      |
| T3-09 · T3 idea 9                        | Current next detail returns attention, a workflow checklist, and Plan. They give the foundations for a common evaluation but no approved UI check summary and fix links.                                                    | Keep the current sources. Supply one evaluation for relevant Overview, path, attention, and Monday review facts.                                                              |
| T3-13 · T3 idea 13                       | Record links currently escape text and link authorized results by exact URLs. They have no summary interaction.                                                                                                             | Keep exact navigation and add preview using existing read facts where available.                                                                                              |
| T3-14 · T3 idea 14                       | The engine stores typed numerical terms and commission rules. Filed terms and claims are historical facts. Documents has no what-if editor.                                                                                 | Keep recorded data read-only. Add a local copy and approve estimate semantics before calculating.                                                                             |
| T3-15 · T3 idea 15                       | The viewer opens extracted pages of an exact version. Existing deal notes can show in Activity. The viewer has no durable clause-comment flow.                                                                              | Keep exact version identity and ordinary note behavior. Add the approved comment and draft handoff.                                                                           |
| T3-24 · T3 idea 24                       | Search has device-local saved views keyed by actor. Its entry shape serves Search filters. List pages use separate controls.                                                                                                | Keep Search behavior and reuse the device and actor convention. Add list-specific filter and sort adapters.                                                                   |
| T3-27 · T3 idea 27                       | The worker mounts the current workflow-suggestions jobs. Those jobs serve checklist suggestions. The named phase-move and lead-arrival rules need their own approved contract. Copied phase source IDs describe history.    | Keep existing job ownership and approval. Draw a narrow event handoff from committed records before any new job is stored.                                                    |
| T3-28 · T3 idea 28                       | Plan computes on-pace attention. The deal read has no drawn dated-goal contract.                                                                                                                                            | Keep forecast attention. Add goal evidence and progress once T3-04, T3-08, and T3-09 exist.                                                                                   |
| T3-32 · T3 idea 32                       | A shared app keyboard registry is mounted. It has no literal registration for the requested reopen action.                                                                                                                  | Keep the shared registry. Use the approved panel's close state to implement app-owned reopen.                                                                                 |
| T3-34 · T3 idea 34                       | Add deal accepts an exact existing client. The team suggestion is absent from the creation form. Deal People and the participant save can handle individual additions.                                                      | Keep client selection and single-participant saves. Add authorized history for the chosen client if needed.                                                                   |
| T3-35 · T3 idea 35                       | Deal editors use plain textarea input and existing note saves. Current links in rendered notes escape the text.                                                                                                             | Keep the saved text and escaping. Add continuation in the applicable editors.                                                                                                 |
| G02 · Gr8r 2, November 25 offsets ruling | The schema constrains confirmed/open dates separately from proposed and resolved dates. Home and Calendar have date reads. No offset-scheduled warning is defined in the current Updates and date read.                     | Keep the usual Calendar, Coming up and attention reads. Add scheduled owner-specific warnings and existing push delivery.                                                     |
| G05 · Gr8r 5                             | The app already calculates the Central business day. Home Snooze has day presets and its own 8 AM conversion.                                                                                                               | Keep both. Add shared date choices and text parsing to covered editors.                                                                                                       |
| G09 · Gr8r 9, App #1380                  | App #1380 closed the small menu work for Deals and Home. Directory app files have their own detail drawer and action wiring and do not mount the shared row menu.                                                           | Keep the shared menu and its Deals and Home mounts. Add the approved Leads, Clients, and Vendors actions.                                                                     |
| G10 · Gr8r 10                            | Engine details render a filed list and text dialog in `src/ui/js/pipeline.ts`. The shared viewer mounts on legacy details. [G10 mount at the pin](#g10-mount-at-the-pin)                                                           | Replace the engine list and text dialog with the G10 viewer on next-schema details. Keep the upload gate and the legacy mount. Count all authorized files by kind.            |
| G15 · Gr8r 15                            | Updates keeps per-partner rows and read state. The morning summary time and schedule are absent from today's Settings.                                                                                                      | Keep current delivery and Home counts. Add an opt-in schedule and deduplicated delivery.                                                                                      |
| G18 · Gr8r 18                            | Directory already opens a card beside the table and uses a phone drawer. The current card handling has no common expand and return contract.                                                                                | Keep per-kind record reads. Use one approved page-aware route contract for expand and return.                                                                                 |

### G10 mount at the pin

The engine path renders its filed list from `detail.documents` and opens a separate extracted-text dialog. With saves enabled, its component mount is the upload form. The legacy detail path calls `mountDealDocuments`, which supports loaded-file search and a type selector. Engine byte reads use attachment disposition. [Engine list](https://github.com/DoctorCRE/doctorcre-app/blob/14bc49d294c82bd447199307096ad20e50b4fbd5/js/pipeline.js#L2092) · [Engine text dialog](https://github.com/DoctorCRE/doctorcre-app/blob/14bc49d294c82bd447199307096ad20e50b4fbd5/js/pipeline.js#L1740-L1806) · [Upload and legacy mounts](https://github.com/DoctorCRE/doctorcre-app/blob/14bc49d294c82bd447199307096ad20e50b4fbd5/js/pipeline.js#L2509-L2529)

## App changes since the first pin

App #1796 changed seven paths between the two pins. Keep each behavior when mounting this batch. The current engine includes the companion work in `e0816087` (engine #1623).

| Path                                                                                                 | Change and disposition                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/ui/js/pipeline.ts`                                                                                     | Keep **Ask Doc for an update** on the engine Overview, with the exact deal and `workflow=deal_follow_up`. Deals preserves the launch in new Overview and panel mounts.                                   |
| `src/ui/doc-chat.tsx`                                                                                | Keep typed `deal_follow_up`, `email_reply` and `email_filing` contexts, proposal-ID-specific filing launches and source labels/links. Documents adds the exact clause context when it receives the file. |
| `src/ui/home/inbox.tsx`                                                                              | Keep exact filing review reconstruction when it shares a conversation with a reply.                                                                                                                      |
| `src/ui/home/review-card.tsx`                                                                        | Keep the exact proposal/email filing link and the reply launch based on the review's source email.                                                                                                       |
| `test/deal-overview.browser.ts`, `test/doc-chat.browser.ts`, `test/home-sections-browser.browser.ts` | Keep the launched context, answer/source and Home review regression coverage.                                                                                                                            |

None of these changes delivers a clause selection, a lead-triggered new draft, or D-D3 approval and new mail. Retain all 26 slices.

## Source inventory

Run the Bash block from the engine root with an app clone in `APP` that has the pinned app commit. It reads this file unless `DRAWING` supplies another copy. The first 26 rows select one code anchor per unit on the pinned mains. The remaining rows check supporting facts that affect the disposition. The command checks the exact ordered probe IDs, then reports every path and result and fails on any drift. An absent anchor is evidence about that selected file at that commit. Use [mounted routes](#mounted-routes-at-the-pins) and [the response projection](verification.md#verify-the-response-projection) to check behavior at the paired build heads.

```text
D-board|app|present|src/ui/js/pipeline.ts|collapsedColumns: new Set
D-list|app|present|src/ui/js/pipeline.ts|function dealListGroupHtml
D-owner|engine|present|src/proposals.ts|owner_party_id: editedOwner
D-tours|app|present|src/ui/deal-tour-plans.ts|Deal properties
D-packet|app|present|src/ui/deal-tour-plans.ts|Copy stop list
T-leases|engine|present|schema/next.sql|create view lease_ending
T-more|engine|present|src/deals/typical-lengths.ts|new Map.*lease.*LEASE_TODOS
T3-02|engine|present|src/seen-change.ts|export async function unseenChanges
T3-03|engine|present|src/deals/next-change.ts|export const automaticPhaseUndo
T3-06|engine|absent|src/deals/next-detail.ts|negotiation_rounds|rent_per_sf_yr|offer_claim
T3-09|engine|present|src/deals/next-detail.ts|checklist: workflowChecklist
T3-13|app|present|src/ui/record-links.ts|function linkRecordNames
T3-14|engine|present|schema/next.sql|rent_per_sf_yr numeric
T3-15|app|present|src/ui/deal-documents.tsx|key=\{dealId \+ opened.id \+ opened.content_hash\}
T3-24|app|present|src/ui/js/search-model.ts|doctorcre.saved-views.v1
T3-27|engine|present|src/worker.ts|app.route.*workflowSuggestions
T3-28|engine|present|src/deals/plan.ts|export function forecastAttention
T3-32|app|absent|src/ui/keyboard-shortcuts.ts|Cmd\+Shift\+T|reopenClosedRecord
T3-34|app|present|src/ui/js/pipeline.ts|function openAddDeal
T3-35|app|present|src/ui/js/pipeline.ts|dealUpdate.*textarea|textarea.*dealUpdate
G02|engine|present|schema/next.sql|constraint critical_date_confirmed_when_real
G05|app|present|js/business-date.js|export function businessDay
G09|app|present|src/ui/card-quick-menu.ts|export function bindCardQuickMenu
G10|engine|present|src/attachments.ts|Content-Disposition.*attachment
G15|engine|present|src/updates.ts|u.user_id
G18|app|present|src/ui/js/workspace-business.ts|A record opens as a card beside the table
D-board/drop|app|present|src/ui/js/pipeline.ts|beginMove\(event.dataTransfer.getData
D-owner/app|app|present|src/ui/js/pipeline.ts|edits = \{ what, due_on
T-leases/save|engine|present|src/deals/next-change.ts|renews_lease_id: clearable
T3-02/source|engine|present|schema/next.sql|alter table deal_phase_change add column source_event_id
T3-06/legacy|engine|present|src/deals/detail.ts|negotiation_rounds: rounds
T3-06/table|engine|present|schema/next.sql|^create table offer \(
G09/mount|app|absent|src/ui/js/workspace-business.ts|bindCardQuickMenu
G09/leads|app|absent|src/ui/js/leads-workspace-app.ts|bindCardQuickMenu
G10/search|app|present|src/ui/deal-documents.tsx|Search loaded documents
Doc/deal-update|app|present|src/ui/js/pipeline.ts|workflow=deal_follow_up
Doc/turn-context|app|present|src/ui/doc-chat.tsx|context: z.union.*dealFollowUp.*emailReply.*emailFiling
Doc/exact-filing|app|present|src/ui/home/inbox.tsx|value.requested_item_id === key && !ref
Doc/reply-launch|app|present|src/ui/home/review-card.tsx|workflow: "email_reply"
Doc/filing-launch|app|present|src/ui/home/review-card.tsx|proposal: proposal.id
```

````sh
engine_base=7ee5c7fdbc87e197289e5522336f7a3e205f7a8e
app_base=14bc49d294c82bd447199307096ad20e50b4fbd5
: "${APP:?set APP to the app clone}"
drawing=${DRAWING:-docs/deal-workbench/current-state.md}
expected_ids='D-board D-list D-owner D-tours D-packet T-leases T-more T3-02 T3-03 T3-06 T3-09 T3-13 T3-14 T3-15 T3-24 T3-27 T3-28 T3-32 T3-34 T3-35 G02 G05 G09 G10 G15 G18 D-board/drop D-owner/app T-leases/save T3-02/source T3-06/legacy T3-06/table G09/mount G09/leads G10/search Doc/deal-update Doc/turn-context Doc/exact-filing Doc/reply-launch Doc/filing-launch'
probes=$(awk '
  /^```text$/ { fences++; in_probe=1; next }
  in_probe && /^```$/ { in_probe=0; closes++; next }
  in_probe { print }
  END { if (fences != 1 || closes != 1 || in_probe) exit 1 }
' "$drawing") || { printf '%s\n' 'Expected one closed probe table'; exit 1; }
actual_ids=$(printf '%s\n' "$probes" | cut -d '|' -f1 | paste -sd ' ' -)
if [ -z "$probes" ] || [ "$actual_ids" != "$expected_ids" ]; then
  printf '%s\n' 'Probe IDs missing, duplicated, extra or reordered'
  exit 1
fi

failed=0
count=0
while IFS='|' read -r unit repo expected path pattern; do
  count=$((count + 1))
  case $repo in
    engine) root=. commit=$engine_base ;;
    app) root=$APP commit=$app_base ;;
    *) printf '%s invalid repo %s\n' "$unit" "$repo"; failed=1; continue ;;
  esac
  case $expected in
    present|absent) ;;
    *) printf '%s invalid expectation %s\n' "$unit" "$expected"; failed=1; continue ;;
  esac
  if [ -z "$path" ] || [ -z "$pattern" ] || ! git -C "$root" cat-file -e "$commit:$path"; then
    printf '%s missing probe input or source file %s\n' "$unit" "$path"
    failed=1
    continue
  fi
  if git -C "$root" grep -q -E -e "$pattern" "$commit" -- "$path"; then
    actual=present
  elif [ "$?" -eq 1 ]; then
    actual=absent
  else
    actual=error
  fi
  printf '%s %s (expected %s) %s\n' "$unit" "$actual" "$expected" "$path"
  if [ "$actual" != "$expected" ]; then failed=1; fi
done <<< "$probes"
printf '%s probes ran\n' "$count"
test "$count" -eq 40 && test "$failed" -eq 0
````

Run three negative controls using `DRAWING` and a modified copy. Changing the T3-06 expectation from `absent` to `present` fails on the current output. Deleting the probe fence fails before running probes. Dropping a single probe row while retaining the fence fails the ID check. Rerun the inventory on actual lane bases before dispatch.

## Mounted routes at the pins

Paths below live under `/api/engine` unless marked otherwise. The engine mounts the partner routes in `src/worker.ts`; app `src/worker.ts` forwards signed-in calls and gates switched surfaces. The app also maps its existing Deals board/detail RPC names to the first two GET routes. A route accepting a path does not prove the desired shape.

| Current entry                                                                                           | Input and output evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Shape the build must prove                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /deals` and `POST /next-steps/:step/changes`                                                       | Board takes workspace and optional account ID. Next board emits `open_actions` with ID, due date and borrowed marker. Step save takes `idempotency_key`, `seen_change_id`, the field and optional `strict_version`. It checks version but has no open-state guard. The app proxy uses general forwarding for `/changes`. [Step save](https://github.com/DoctorCRE/doctorcre-engine/blob/7ee5c7fdbc87e197289e5522336f7a3e205f7a8e/src/next-steps.ts#L324-L376) · [App proxy](https://github.com/DoctorCRE/doctorcre-app/blob/14bc49d294c82bd447199307096ad20e50b4fbd5/src/worker.ts#L1268-L1323) | Read date, exact step ID, writability and seen version together. A List command opts into the locked open-state guard and the app proxy checks both Deals switches.        |
| `GET /deals/:deal` and `POST /deals/:deal/changes`                                                      | Detail takes the deal path ID. Next detail exposes Plan, checklist and documents, with no typed offers. Deal changes take `idempotency_key`, `seen_change_id` and editable fields or phase.                                                                                                                                                                                                                                                                                                                                                                                                     | T3-06 typed rounds, exact source documents and claims. T3-03 uses its own Restore and Undo receipts and existing deal validation.                                          |
| `GET /deals/:deal/tours`, `GET /deals/:deal/tours/:tour` and matching POSTs                             | Current saves accept `planned_on`, optional notes, ordered stops and a key, plus a revision on edit. Reply is `{ id, revision }`. Detail reads plan and stops. App gates Tours separately.                                                                                                                                                                                                                                                                                                                                                                                                      | Read and save planned start time and approved stop-time inputs. Return the entire print snapshot with the committed revision.                                              |
| `GET /clients/:client/leases`, `POST /deals`                                                            | The read returns exact tenant leases with `lease_id`, `address`, `expiration_on` and `renewed_by`. Add deal accepts the exact `renews_lease_id` with a renewal reason.                                                                                                                                                                                                                                                                                                                                                                                                                          | Timeline's separate signed-in read includes every approved row fact and the open renewal. The existing create path accepts the exact source lease with a successor client. |
| `POST /proposals/:id/decision`                                                                          | Exact proposal, decision and key, with optional `edits` holding `what`, `due_on`, `owner_party_id`. Response gives status and created record ID.                                                                                                                                                                                                                                                                                                                                                                                                                                                | Select a current eligible partner by exact ID. Preserve accept/refusal behavior.                                                                                           |
| `GET /documents/:id` and `GET /deals/:deal/documents/:document/text`                                    | Bytes use an exact file ID with attachment disposition. The text read selects the newest produced extraction for the exact deal and document, ordered by extraction time and ID. It returns only `{ pages }`, with an empty array when the document has no produced extraction. [`src/deals/next-detail.ts:235–255`](https://github.com/DoctorCRE/doctorcre-engine/blob/7ee5c7fdbc87e197289e5522336f7a3e205f7a8e/src/deals/next-detail.ts#L235-L255)                                                                                                                                            | G10 exposes the file hash and extraction ID to the selection viewer and resolves an exact authorized extraction on reopen. T3-15 binds the clause to that extraction.      |
| `GET /updates/changes`, `POST /updates/read`, `POST /deals/:deal/phase/undo`                            | Updates change feed and delivery marks have their own state. Automatic phase Undo uses exact phase event and version with a key.                                                                                                                                                                                                                                                                                                                                                                                                                                                                | T3-02 adds signed-in record snapshot/acknowledgment. T3-03 adds a history source/restore receipt and an exact Undo receipt. These use distinct record-level contracts.     |
| `POST /doc/turns` and `POST /doc/turns/:id/confirmation`                                                | Turns take question, idempotency key and typed context. The result identifies the conversation and turn. Confirmation uses the exact turn and a separate key for the existing proposed save.                                                                                                                                                                                                                                                                                                                                                                                                    | Validate clause, deal or lead context under current access.                                                                                                                |
| `GET /reply-drafts/:id` and `POST /reply-drafts/:id/submission`                                         | Home reads the exact reply draft and source thread under current mailbox access. Submission checks the draft revision and idempotency key, takes recipients, subject, body and document IDs, and returns an approval receipt. [`src/reply-drafts.ts:258–323`](https://github.com/DoctorCRE/doctorcre-engine/blob/7ee5c7fdbc87e197289e5522336f7a3e205f7a8e/src/reply-drafts.ts#L258-L323) · [`src/reply-drafts.ts:325–397`](https://github.com/DoctorCRE/doctorcre-engine/blob/7ee5c7fdbc87e197289e5522336f7a3e205f7a8e/src/reply-drafts.ts#L325-L397)                                           | Keep the existing reply review. D-D3 adds owner-bound new-mail draft, revision, review link and delivery receipt.                                                          |
| `POST /jobs/leads/email-intake`, phase save, `GET /calendar/critical-dates` and `GET/POST /preferences` | Intake commits lead and source IDs under the job/acting partner. Critical dates are read under the Deals schema switch. Preferences read versioned quiet hours and push opt-in.                                                                                                                                                                                                                                                                                                                                                                                                                 | Durable event and run IDs, exact critical date warning occurrence, partner schedule and stable sender key. Existing preferences and switches still apply.                  |

The 26 unit probes and 14 supporting probes match the pinned mains. The missing fence, dropped row and inverted T3-06 expectation each fail.
