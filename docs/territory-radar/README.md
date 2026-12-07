# Territory Radar: a weekly development radar and Monday morning snapshot

This is the Gate 1 drawing for [#2402](https://github.com/DoctorCRE/doctorcre-engine/issues/2402): collect early commercial development signals across the partners' Gulf Coast territory every week, keep them deduplicated with category, stage and confidence, email each partner a snapshot at 6:30 a.m. Central every Monday, serve a feed the App can show, and let partners ask Doc about it. It is reconciled against Engine `5508a06139e076e138a66c721810f64d5881be99`.

Open [the blueprint](index.html) for the owner-facing diagrams. The pages below are the engineering contract.

| Page                                               | What it covers                                                                                                                                          |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Flows](flows.md)                                  | Steps `TR-1`..`TR-22`: inputs, outputs, wire shapes, saved fields, refusals, access                                                                     |
| [Sources](sources.md)                              | The 54 enabled public sources and the gated ones with their open alternatives                                                                           |
| [Current state](current-state.md)                  | Pinned commit, keep-or-drop table, executable source probe, entry points at the pin                                                                     |
| [Slices](slices.md) and [slices.yaml](slices.yaml) | Seven build slices, file ownership, dependencies, proofs                                                                                                |
| [Lanes](lanes.md)                                  | Four lanes, disjoint write sets, start and integration order                                                                                            |
| [Questions](questions.md)                          | Open owner decisions with recommended defaults                                                                                                          |
| [Decisions](decisions.md)                          | Owner rulings and the architecture decisions this drawing makes                                                                                         |
| [Glossary](glossary.md)                            | Terms and API nouns                                                                                                                                     |
| [Verification](verification.md)                    | Probe record, negative controls, replay scenario, contract assertions, render record                                                                    |
| [Foreman plan](foreman-plan.yaml)                  | Large-plan index with [replay fixture](replay-fixture.json), [starting state](replay-starting-state.json) and [expected results](expected-results.json) |
| [Views](views/)                                    | Mermaid sources and rendered SVGs used by the blueprint                                                                                                 |

## Goal

Every Monday at 6:30 a.m. Central each partner has one email naming the five developments they should not miss, the rest grouped by area, and unconfirmed talk kept apart in a Rumor Watch. Each item links to the public record or headline it came from and says when a project moved a stage. The same items are stored once, searchable by Doc, readable by Marketing Signal Radar, and ready for the App's Territory Radar screen.

## Scope

1. **Sources.** 54 live-verified public sources across ten corridors: 11 CivicClerk agenda calendars through one adapter, NWFWMD notices of receipt, FDEP environmental resource permits, Alabama CON announcements, the Florida statewide parcel layer (paged), 11 direct RSS feeds, 12 Google News `site:` feeds for paywalled papers' headlines, and 16 agenda, EDC and firm pages. Gated sources are recorded, disabled, and point to their open alternative.
2. **Collector.** A weekly job on the Mac Studio, Sunday 20:00 Central, reads the sources, splits agenda PDFs locally, places, classifies and groups signals with fixed rules, and posts one batch to the Engine.
3. **Engine.** A job door saves the batch idempotently and tracks stage changes. Partner routes serve the feed, the weekly snapshot and per-partner watch, pin and dismiss. The existing quarter-hour schedule composes the snapshot and emails each partner once from 06:30 Central on Monday.
4. **Ask Doc.** A read-only `search_territory_radar` tool answers questions like "What's coming to Nine Mile Rd?".
5. **Contract.** `shared/territory-radar.ts` is the one wire contract the collector, the Engine and the App import.

## Non-goals

- The App's Territory Radar screen and Monday Home card. App Work (seat-v) builds them after `shared/territory-radar.ts` lands, against TR-15..TR-17 only.
- Any login, paywall, CAPTCHA or bot-challenge bypass, article bodies from paywalled papers, Reddit, and permit portals without a proven public search.
- A model pass over agenda text (question Q3), the Legistar archive and Sunbiz bulk files (question Q4).
- New cron triggers, bindings, secrets or sender addresses.

## Success criteria

- Every slice criterion in [slices.yaml](slices.yaml) passes on the integrated head with `npm run check`.
- The 44-row [replay fixture](replay-fixture.json) returns every expected result in [verification](verification.md#synthetic-replay-scenario).
- The negative controls fail as drawn: a gated source cannot be enabled, a second email to the same partner in the same week cannot be sent, and the six non-Monday days open no database connection.
- After deploy, the coordinator runs the checks in [verification](verification.md#after-deploy): one live Sunday run, one Monday email to each partner, Doc answers one territory question.

## System boundaries

- **Mac Studio.** `studio/territory-radar/` runs weekly under launchd, holds only conditional-request validators and the run's PDF cache, and talks to the Engine only through `/jobs/territory-radar/*` with the existing Access service token.
- **Engine Worker and `next` database.** One additive migration (`schema/add-territory-radar.sql`) with six tables and two job rows; one job module, one partner module, one scheduled branch, one Doc tool. The database wakes for the Sunday batch and the Monday send window, not around the clock.
- **Email.** The existing `PORTAL_MAIL` binding; recipients come from account partners' `party_email` rows.
- **Readers.** `engine_reader` selects the six tables for Marketing Signal Radar (seat-b). The App reads through the partner routes.

DoctorCRE is agentic business management software for the partners; it is not a brokerage. All examples in this folder are made up: partners are `Example Partner A` and `B`, developments are `Harbor City Medical Office` and `Example …` names, and hosts end in `example.test`. Public agencies, places and publications in [sources](sources.md) are public civic data.
