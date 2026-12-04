# Marketing screen v2: the partner control room

This is the Gate 1 drawing for [Time Warp #2134](https://github.com/DoctorCRE/doctorcre-engine/issues/2134): expand the Marketing screen into a full multi-partner control room. It is reconciled against Engine `ff2a593d39182ce0bcfa1b6e9cafa4935dc3dff9`, where the per-partner foundation is already live: **Mine** by default, **All partners** and one view per partner, per-partner LinkedIn sync rows, Campaign Book templates in R2, and the marketing knowledge store.

Open [the blueprint](index.html) for the owner-facing diagrams and the interactive screen preview. The pages below are the engineering contract.

| Page                                               | What it covers                                                                                               |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| [Flows](flows.md)                                  | Steps `MU-1`..`MU-14`, inputs, outputs, wire shapes, refusals, access                                        |
| [Current state](current-state.md)                  | Pinned commit, keep-or-drop table, executable source probe, routes at the pin                                |
| [Slices](slices.md) and [slices.yaml](slices.yaml) | Five build slices, file ownership, dependencies, proofs                                                      |
| [Lanes](lanes.md)                                  | Three parallel lanes, serialized App files, integration order                                                |
| [Questions](questions.md)                          | Open owner decisions with recommendations                                                                    |
| [Decisions](decisions.md)                          | Settled rulings this drawing carries                                                                         |
| [Glossary](glossary.md)                            | Terms and API nouns                                                                                          |
| [Verification](verification.md)                    | Probe record, negative controls, replay scenario, contract assertions, render checks                         |
| [Foreman plan](foreman-plan.yaml)                  | Large-plan index with [replay fixture](replay-fixture.json) and [starting state](replay-starting-state.json) |
| [Views](views/)                                    | Mermaid sources and rendered SVGs used by the blueprint                                                      |

## What changes for a partner

1. **Mine opens on a status strip**: posts awaiting your approval, your next automatic post, your own LinkedIn sync, and how many of your accounts have a post this week.
2. **All partners opens on a team snapshot**: one row per partner, read from the Engine's partner list, with counts, sync health and day-7 numbers.
3. **Sync notices belong to their owner**: a partner never sees another partner's LinkedIn sign-in notice in **Mine**.
4. **Queue has a Calendar and a List**: a Monday-to-Sunday grid of post cards, and the existing fast list. Either opens a review workspace with a slide switcher, expandable checks, an edit diff and real source titles.
5. **Templates tab**: the Campaign Book as a filterable gallery with live, script-free previews, rest dates per account, freshness and day-7 results.
6. **Scorecard names every average**, and a **Brain & voice** tab shows the approved claims, playbook and visual rules, your private voice guide, and the lessons waiting for your decision.

## System boundaries

- **Engine Worker and `next` database.** Three read changes: the queue names idea sources (MU-9), a template gallery and sandboxed preview router (MU-10, MU-11), and a brain read (MU-13). No migration, grant or saved field. Row security keeps each voice guide private.
- **App.** The Marketing screen gains a status strip, team snapshot, calendar, review workspace, Templates and Brain & voice tabs. It still holds no marketing rule: approval, rotation and rest dates come from the Engine. Pure helpers live in `.ts` modules with tests.
- **R2 `post_media`.** Template HTML is served only through MU-11 with a policy that blocks scripts and network requests, and is drawn only inside `<iframe sandbox="">`.

## Out of scope

Drag-to-reschedule, template approval or upload from the gallery, editing knowledge outside Knowledge, adding a third account partner (question Q2), and any change to how posts are drafted, checked, approved or published.

All examples in this folder are made up. Partners appear as `Example Partner A`, `B` and `C` with slugs `partner_a`..`partner_c`, a company as `Example Company`, a practice as `Example Dental` and a market as `Harbor City`.
