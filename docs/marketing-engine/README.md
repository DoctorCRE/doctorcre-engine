# Marketing engine, Phase 1

This is the Gate 1 drawing for [project batch #2090](https://github.com/DoctorCRE/doctorcre-engine/issues/2090): marketing posts learn from past results, pass human checks, and get reviewed in the app. It covers LinkedIn, Instagram and Facebook. The drawing is reconciled against Engine `b1eff735efbd50300645abd37e029423dca7abe7`.

Open [the blueprint](index.html) for the owner-facing diagrams. The pages below are the engineering contract.

| Page                              | What it covers                                                                |
| --------------------------------- | ----------------------------------------------------------------------------- |
| [Flows](flows.md)                 | Steps `MK-1`..`MK-14`, inputs, outputs, saved fields, refusals, access        |
| [Current state](current-state.md) | Pinned commit, keep-or-drop table, executable source probe, routes at the pin |
| [Slices](slices.md)               | One slice per issue `#2091`..`#2097`, file ownership, dependencies, proofs    |
| [Lanes](lanes.md)                 | Parallel lanes, serialized shared files, integration order                    |
| [Questions](questions.md)         | Open owner decisions (none)                                                   |
| [Decisions](decisions.md)         | Settled owner rulings of 2026-12-03                                           |
| [Glossary](glossary.md)           | Domain terms and schema nouns                                                 |
| [Verification](verification.md)   | Probe, negative controls, synthetic end-to-end scenario, contract assertions  |
| [Views](views/)                   | Mermaid sources and rendered SVGs used by the blueprint                       |

## Slices

| Issue                                                              | Outcome                                                                             |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| [#2091](https://github.com/DoctorCRE/doctorcre-engine/issues/2091) | Marketing posts support hybrid approval, rotation rules, and quality checks         |
| [#2092](https://github.com/DoctorCRE/doctorcre-engine/issues/2092) | Weekly marketing brief shows day-7 averages, tracked clicks, and lead attribution   |
| [#2093](https://github.com/DoctorCRE/doctorcre-engine/issues/2093) | Facebook and Instagram post numbers sync daily with freshness alerts                |
| [#2094](https://github.com/DoctorCRE/doctorcre-engine/issues/2094) | Marketing voice, playbooks, and Campaign Book templates live in the knowledge store |
| [#2095](https://github.com/DoctorCRE/doctorcre-engine/issues/2095) | Weekly content workflow drafts from anonymized activity and passes local AI checks  |
| [#2096](https://github.com/DoctorCRE/doctorcre-engine/issues/2096) | Partners can edit, approve, or cancel posts and feed lessons back to the brain      |
| [#2097](https://github.com/DoctorCRE/doctorcre-engine/issues/2097) | Partners review weekly posts, log LinkedIn numbers, and approve lessons in the app  |

## System boundaries

- **Engine Worker and `next` database.** Owns every saved row, every refusal and every read. Posts, reviews, readings, links, attribution and knowledge stay in `schema/next.sql` tables. Raw numbers never enter the knowledge store; only a partner-approved interpretation does.
- **Studio on the Mac Studio.** Runs the weekly content workflow, the local AI writing detector, the visual checks and the daily LinkedIn Chrome sync, which reads post analytics in the partner's already signed-in Chrome. It reaches the Engine only through the Access-protected `/intake/*` door. Draft text and LinkedIn numbers leave the Mac only as finished intake requests.
- **External services.** The Phase 1 publisher bridge hands cleared posts to an external scheduling service and reads back delivery. The Meta Graph Insights API supplies Facebook and Instagram readings. A free image-authenticity API checks only non-local images. Tokens live in Worker secrets or KV, never in the database.
- **App.** The partner Marketing screen calls `/api/engine/marketing/*` through the existing signed-in proxy. It holds no business rule of its own.

## Out of scope

Direct Meta and LinkedIn publishing and retirement of the external scheduler are Phase 2. Consented real-deal posts, website search data, the newsletter and paid ads are Phase 3. Weekly partner voice interviews, talking-head video and X are Phase 4. Each later phase gets its own drawing.

All examples in this folder are made up. Partners appear as `partner_a` and `partner_b`, practices as `Example Dental`, and markets as `Example Metro` and `Harbor City`.
