# Territory Radar App UI & Monday Home Card

Brings Territory Radar into the DoctorCRE partner app with a compact Monday Morning Home Card and a dedicated `/territory-radar` screen built natively on the incoming DoctorCRE v2 unified workspace shell. Partners scan the curated weekly snapshot, filter Gulf Coast and extended development signals, manage private Watch / Pin / Dismiss states safely, and hand any signal straight into Ask Doc.

- Issue: `DoctorCRE/doctorcre-engine#2533` (Show weekly territory development radar and Monday morning snapshot in the app)
- Boundaries: Touches App UI, App routes/navigation/bundle registration, and screen docs only. Leaves `engine/` and `shared/territory-radar.ts` untouched (all partner endpoints, snapshot composition, and Doc search are already live on `main`). **Dispatch prerequisite:** Build dispatch waits for BOTH (1) owner approval of this Gate 1 drawing commit AND (2) merge of DoctorCRE v2 (`#2501`), at which point the base commit and keep-or-drop table will be reconciled to post-`#2501` `origin/main` before opening any `app/` file lease.
- Legal and privacy boundary: DoctorCRE is agentic business-management software, never a brokerage. This repository is public: all fixtures, examples, and diagrams use synthetic records only (zero real client, contact, deal, street-address, email, phone, or secret data). Public Gulf Coast corridors and civic source names from `shared/territory-radar.ts` are public civic reference data.

| Page                                 | Holds                                                                                   |
| ------------------------------------ | --------------------------------------------------------------------------------------- |
| [index.html](index.html)             | The owner-facing interactive blueprint (4 plain-English views + Major TypeScript Files) |
| [flows.md](flows.md)                 | Every drawn step (`TRU-1`..`TRU-12`), with inputs, results, saved fields, and effects   |
| [current-state.md](current-state.md) | Keep-or-drop table and locked base probes against `origin/main`                         |
| [plan.json](plan.json)               | Pinned base commit, 2 non-overlapping build lanes, and 3 ordered slices                 |
| [questions.md](questions.md)         | Open Gate 1 product and UX decisions for owner ruling                                   |
| [decisions.md](decisions.md)         | Settled architectural and carried Engine rulings                                        |
| [glossary.md](glossary.md)           | Plain-English terms used across the drawing                                             |
| [verification.md](verification.md)   | Synthetic end-to-end scenario and integrated-head checks                                |
