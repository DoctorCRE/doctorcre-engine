# Reconcile the starting commits

The November 29 queue snapshot predates these mains. This reconciliation reads the exact commits below. It covers partner entry points, the storage and access contracts they use, and any older behavior a test fixture could mask. It makes no claim about deployment or data completeness.

- Engine `7ee5c7fdbc87e197289e5522336f7a3e205f7a8e` includes Doc's deal update, reply and filing work and copied deal phase source events. The Graphify map at `e0816087` identified the read path. Git checks the newer commit. The old CARR map located the predecessor behavior for deal reads and negotiation. File-level checks below use the engine and app mains.
- App `b26fc96edafda702cddf9b4b2a0dcf5845ed4d86` includes the List phase grouping, polished Deals page, Calendar phone change and app Foreman setup. [List grouping](https://github.com/DoctorCRE/doctorcre-app/pull/1779)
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
| G10 · Gr8r 10                            | The current Documents mount supports loaded-file search, a type selector, upload, versions and extracted text. The engine sends byte reads with attachment disposition.                                                     | Keep working search, versions and text. Add chip counts, layouts, preview, sources and progress. Verify the exact access path before altering byte response behavior.         |
| G15 · Gr8r 15                            | Updates keeps per-partner rows and read state. The morning summary time and schedule are absent from today's Settings.                                                                                                      | Keep current delivery and Home counts. Add an opt-in schedule and deduplicated delivery.                                                                                      |
| G18 · Gr8r 18                            | Directory already opens a card beside the table and uses a phone drawer. The current card handling has no common expand and return contract.                                                                                | Keep per-kind record reads. Use one approved page-aware route contract for expand and return.                                                                                 |

## Project from code

Run from the engine root with an app clone in `APP` that has fetched the app pin. The first 26 rows select one code anchor per unit on the pinned mains. The remaining rows check supporting facts that affect the disposition. The command prints the observed state and source location and exits with failure for drift. An absent anchor is evidence about that selected file at that commit. Inspect full route and save chains using the table above before building.

```text
D-board|app|present|js/pipeline.js|collapsedColumns: new Set
D-list|app|present|js/pipeline.js|function dealListGroupHtml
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
T3-24|app|present|js/search-model.js|doctorcre.saved-views.v1
T3-27|engine|present|src/worker.ts|app.route.*workflowSuggestions
T3-28|engine|present|src/deals/plan.ts|export function forecastAttention
T3-32|app|absent|src/ui/keyboard-shortcuts.ts|Cmd\+Shift\+T|reopenClosedRecord
T3-34|app|present|js/pipeline.js|function openAddDeal
T3-35|app|present|js/pipeline.js|dealUpdate.*textarea|textarea.*dealUpdate
G02|engine|present|schema/next.sql|constraint critical_date_confirmed_when_real
G05|app|present|js/business-date.js|export function businessDay
G09|app|present|src/ui/card-quick-menu.ts|export function bindCardQuickMenu
G10|engine|present|src/attachments.ts|Content-Disposition.*attachment
G15|engine|present|src/updates.ts|u.user_id
G18|app|present|js/workspace-business.js|A record opens as a card beside the table
D-board/drop|app|present|js/pipeline.js|beginMove\(event.dataTransfer.getData
D-owner/app|app|present|js/pipeline.js|edits = \{ what, due_on
T-leases/save|engine|present|src/deals/next-change.ts|renews_lease_id: clearable
T3-02/source|engine|present|schema/next.sql|alter table deal_phase_change add column source_event_id
T3-06/legacy|engine|present|src/deals/detail.ts|negotiation_rounds: rounds
T3-06/table|engine|present|schema/next.sql|^create table offer \(
G09/mount|app|absent|js/workspace-business.js|bindCardQuickMenu
G09/leads|app|absent|js/leads-workspace-app.js|bindCardQuickMenu
G10/search|app|present|src/ui/deal-documents.tsx|Search loaded documents
```

````sh
engine_base=7ee5c7fdbc87e197289e5522336f7a3e205f7a8e
app_base=b26fc96edafda702cddf9b4b2a0dcf5845ed4d86
failed=0
while IFS='|' read -r unit repo expected path pattern; do
  root=. commit=$engine_base
  if [ "$repo" = app ]; then root=$APP commit=$app_base; fi
  if ! git -C "$root" cat-file -e "$commit:$path"; then
    printf '%s missing source file %s\n' "$unit" "$path"
    failed=1
    continue
  fi
  if lines=$(git -C "$root" grep -n -E -e "$pattern" "$commit" -- "$path"); then
    actual=present
  elif [ "$?" -eq 1 ]; then
    actual=absent
  else
    actual=error
  fi
  printf '%s %s (expected %s) %s\n' "$unit" "$actual" "$expected" "$path"
  if [ "$actual" = present ]; then
    printf '%s\n' "$lines" | cut -d: -f2,3 | head -3
  fi
  if [ "$actual" != "$expected" ]; then failed=1; fi
done < <(sed -n '/^```text$/,/^```$/p' docs/deal-workbench/current-state.md | sed '1d;$d')
test "$failed" -eq 0
````

Change T3-06's expectation to `present` for a negative control. The check should flag the missing current projection even though the typed table and the legacy fixture exist. The same comparison after implementation should assert the approved partner output and should use a response test for forms, values, and access. Before dispatch rerun on the actual lane bases and record any new differences here.

The 26 unit probes and nine supporting probes matched the stated expectations. The negative control failed on T3-06 as expected.
