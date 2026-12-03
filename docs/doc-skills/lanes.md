# Lanes plan

- **Drawing and original brief** [Issue #1630](https://github.com/DoctorCRE/doctorcre-engine/issues/1630) and the [drawing](README.md). The scope is the 18 Doc skills rows in the November 29 After queue. Approval and build issue numbers are pending.
- **Base** The engine and app pins and [projection](reconcile.md#projection-signals) are in [Reconcile main](reconcile.md). Repeat on the actual starting heads before dispatch.
- **Agent cap** Three lane owners proposed, with at most one active writer per lane. The coordinator sets the actual cap when scheduling.
- **Integration** One project batch. The coordinator records the approved drawing head and chooses the batch branches after approval. The app batch starts from a reconciled head that contains the landed harness UI in app #1796. Check the engine and app heads together before rollout.

## Base decisions

Use the [keep-or-drop table](reconcile.md#keep-or-drop). Apply approved keeps to the corresponding drawing and make approved removals part of their named slice. Keep every unrelated base behavior under its current owner.

## Lanes

The exclusive files for a lane are the union of its labeled paths in [Slices](slices.md). Paths are scoped to their named repository. Each slice gives that lane's edits and proofs. One owner serializes all edits to a shared path inside its lane.

| Lane and proposed branch label          | Starting head or gate                                                                                                                          | Slices in order                                                                                                               | Exclusive write files                                                                                                                                                                                  | Status                                   |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| Engine Foreman · doc-skills engine      | Approved, reconciled engine head. Questions gate their affected work.                                                                          | D-D1, D-D3, D-D5, D-D6, D-D8, V-outreach, Doc-stop, Doc-file, T3-08, T3-10, T3-11, T3-17, T3-19, T3-25, T3-29, T3-30a, T3-30b | All named engine paths. This includes the Doc link runner scripts and their tests, shared `engine/doc.ts`, `engine/doc-queue.ts`, Doc schema and generated files, and engine screen and contract docs. | Planned                                  |
| App · doc-skills app                    | Approved, reconciled app head containing app #1796. Consume each named contract at the corresponding engine head.                              | D-D1, D-D3, D-D6, V-outreach, D-D7, Doc-stop, Doc-file, T3-08, T3-10, T3-11, T3-17, T3-19, T3-25, T3-29, T3-30a, T3-30b       | All named app paths. The owner serializes `src/ui/doc-chat.tsx`, its browser proof, settings files and record entry points.                                                                            | Planned                                  |
| Mac skills · partner-owned installation | Q07 inventory and agreed reads, saves and runner scope. Use the completed engine D-D1 contract, then D-D6 and D-D3 where the skill needs them. | D-D8, V-outreach skill, T3-29 Catch me up                                                                                     | The installed website, requirement email, LOI comparison, outreach and Catch me up skill and fixture paths pinned by inventory.                                                                        | Inventory and approved path list pending |

### Shared boundaries and order

1. Engine Foreman starts from the landed [Foreman #1378 U5](https://github.com/DoctorCRE/doctorcre-engine/issues/1378) publisher for current states. Foreman alone extends the shared Doc queue and its notice tests for saved progress, cancel requests and settlement. The app handles `doc_turn` by re-reading the authorized conversation for the owner’s tabs. U16 can retire polling after those notices work. With U6/U8, `doc_work` wakes the owner’s Mac to claim available work, including a successor queued by cancellation. The running Mac receives cancel from the HTTPS progress response and acknowledges it over HTTPS.
2. Engine Foreman owns all claim-scoped tools, exact result confirmations and read-backs for D-D8 and T3-29. Complete the corresponding tool and result boundaries before the Mac lane uses them. The Mac lane owns the installed skill logic and its fixture, including Catch me up. The app lane owns the record buttons and the deal panel.
3. Run the owner-only socket and re-read proof from Doc-stop on the paired heads. Check the two original companion harness flows and the exact Home filing flow on the app #1796 baseline before and after the affected app edits.

The engine V-outreach contract is usable by the Mac and app lanes once its engine portion is complete. The live vendor proof also needs the Mac portion. The D-D7 app entry can be built against the agreed D-D8.4 contract, and its live proof needs the completed skill. T3-11 similarly needs a verified lead result contract before its combined proof. The Mac lane has no write to either repo. If the verified transport or publisher handoff needs an outside edit, record its repository, dependency and owner before dispatch.

App-only recall in T3-30a can be built independently of history editing. D-D6 and Doc-file share the composer and use distinct approved file routes. Place both on the same app lane. On engine, use the same ownership for Doc routes and their fixtures. The coordinator can advance another independent slice within a lane while one waits for a ruling, keeping a single writer and the listed prerequisites.

Before integration, compare each lane's changed paths with the slice file list. Record new paths before they are edited and give each one an owner. Run each repository's check and the combined signed-in trace on the paired heads. Use an exact synthetic lead and a second lead with the same visible name. Start Reach out, answer Doc's question, edit the draft and approve once, then reopen from the result. Record record IDs, queue and answer state, filing, delivery evidence, and update. Repeat the approval and check for a duplicate submission or notification. The coordinator writes and checks the expected trace from the approved drawing before that run.

## Running drawing questions

Use the [question list](questions.md) for current behavior, choices, costs, and recommendations. Record the owner's choice and approved drawing revision beside the affected ID.
