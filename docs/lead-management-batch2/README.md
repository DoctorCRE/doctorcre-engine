# Lead Management System — Batch 2

Batch 2 adds three automated capture lanes (Medicare enrollment, Florida Sunbiz formations and Florida licensure drop-ins) to the healthcare lead reservoir. It also adds practice-website contact checks, an Ask Doc reservoir search, an all-time campaign scorecard, warm replies on Home, the three Gate 3 hardening fixes from Batch 1 and one-partner-per-prospect outreach holds. Batch 1 is live and the owner approved "Do it all" on the issue, so the partners can now widen capture and see which plays turn emails into deals.

- Issue: [#2723](https://github.com/DoctorCRE/doctorcre-engine/issues/2723) (follows [#2705](https://github.com/DoctorCRE/doctorcre-engine/issues/2705), drawing [../lead-management/](../lead-management/README.md)).
- Boundaries: touches the lead reservoir and its classification, Lead Radar job doors and Studio collectors, lead campaigns and outreach receipts, the Leads Sources, Campaigns, Categories and Profile tabs, the Home v6 dashboard read and Today queue, and one Ask Doc read tool. Leaves alone: the five-lane worked Leads board and `/api/engine/leads/*`, `candidate_review` human-only promotion, the Batch 1 sequence copy and scheduler, Joe's installed Studio mail labels and state, Territory Radar, and every non-lead Home card.

| Page                                 | Holds                                                                  |
| ------------------------------------ | ---------------------------------------------------------------------- |
| [index.html](index.html)             | The drawing the owner approves                                         |
| [flows.md](flows.md)                 | Every drawn step, with stable IDs                                      |
| [current-state.md](current-state.md) | Keep or drop, and the base probes                                      |
| [plan.json](plan.json)               | The base commit, and each slice's lane, steps, files and prerequisites |
| [questions.md](questions.md)         | Open owner decisions                                                   |
| [decisions.md](decisions.md)         | Settled rulings                                                        |
| [glossary.md](glossary.md)           | Terms                                                                  |
| [verification.md](verification.md)   | The synthetic scenario and projection checks                           |

## Lanes

Three lanes that never write the same file. Studio and App start from the finished engine-core Slice 1 commit, as in Batch 1.

| Lane                | Slices                                                                                                                                                                | Steps                                            |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `engine-core`       | Shared contracts, parsers and migration. Capture doors, enrichment, verifier mode, CoStar and indexed reads. Holds, race fix, scorecard, Doc search and warm replies. | LM-1, LM-2, LM-5, LM-6, LM-8..LM-16              |
| `studio-collectors` | PECOS, Sunbiz, FL DOH CLI, NPPES websites, website contact check, verifier upgrade and daily agent. Second-partner outbox guide.                                      | LM-3, LM-4, LM-5, LM-7, LM-8, LM-9, LM-14, LM-17 |
| `app-ui`            | Sources, Campaigns scorecard, hold badges and Home warm reply card.                                                                                                   | LM-18..LM-21                                     |

## Design choices the drawing makes

The owner can overrule any of these at Gate 1. Each one answers a gap the scope left open.

1. **Classification lives in the database.** F08's stored columns are Postgres generated columns over immutable functions that port the Batch 1 classifier. The migration fills them, every write keeps them current, and the TS classifier stops deciding play, vertical, channel and place, so two copies cannot drift (LM-2, LM-15).
2. **PECOS adds only new enrollments.** The PECOS files have no enrollment date, so "newly enrolled" means present in the newest release and absent from the previous one. A first run with no previous release only corroborates known NPIs. This keeps about 190k Florida and Alabama enrollments out of the reservoir (LM-3).
3. **Sunbiz `PLLC` and `PA` need a healthcare word or credential.** On their own they mostly name law and accounting firms (LM-4).
4. **Direct addresses are never outreach email.** NPPES Direct endpoints are clinical-messaging addresses. Only an `https` practice website is kept (LM-7).
5. **The race fix keeps an in-flight send `queued` on a reply.** Its receipt can still land, and a bounce receipt after an early bounce no longer refuses (LM-13).
6. **Holds cover drafts.** Enroll retires the caller's earlier drafts and any draft over 24 hours old, so an abandoned preview cannot block the other partner (LM-16).
7. **The Profile badge uses `lead-profile.v2` behind `contract=`.** The preceding App's strict v1 parser keeps working during the Engine-first release (LM-16).
8. **The scorecard is a new read** (`/campaigns/scorecard`). The pin has no `GET /campaigns`. Today's counts stay on `/outreach/queue` (LM-11).
9. **A warm reply is `stopped_reply` with a promoted party.** The pin has no `replied` enrollment status (LM-12).
10. **The Sunbiz login stays out of the repository.** The published public account goes in the Studio env, with a pinned host key (LM-4).
