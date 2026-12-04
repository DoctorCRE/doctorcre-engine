# Deal capture and plan linking

Issues: [#2133 Capture deal evidence automatically and keep every deal plan accurate](https://github.com/DoctorCRE/doctorcre-engine/issues/2133) (Wave 1, shipped in [#2138](https://github.com/DoctorCRE/doctorcre-engine/pull/2138)) and [#2140 Capture live deal mail, attachments, leases, meetings, calls, and invoices into deal plans](https://github.com/DoctorCRE/doctorcre-engine/issues/2140) (Wave 2).

A deal can have a confirmed client, filed files and an invoice and still show an empty Plan. The Plan accepts only four kinds of proof. Its forecast stops at the first step without a typical length. Real money cannot be recorded until the partners' commission splits exist. Most mail, files, meetings and calls never reach a deal. This drawing fixes those in three waves on the existing normalized records. The private December 4 audit holds the production measurements behind it.

Open the [interactive blueprint](index.html) for the partner-readable picture.

## Three waves

| Wave                                      | Outcome for the partners                                                                                                                                                              | Steps          | Status                                                     |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ---------------------------------------------------------- |
| 1. Accurate Plan from facts already saved | Every screen, Ask Doc and the suggestion job agree on what is done and why. The Plan forecasts expected signing with any gap named. Invoices and receipts record before splits exist. | DC-1 to DC-11  | Shipped in #2138 and live                                  |
| 2. Live capture                           | Mail, attachments, signed leases, meetings, calls and invoice mail reach the right deal by fixed rules or wait for a partner. Signed leases propose their key dates.                  | DC-12 to DC-20 | Executable batch in [foreman-plan.yaml](foreman-plan.yaml) |
| 3. Portfolio backfill                     | Every past deal, open or ended, is filled in once from its sources, rehearsed on staging, with no messages to clients.                                                                | DC-21 to DC-24 | Drawn. Built after Wave 2.                                 |

## System boundaries

- **Engine owns every fact and every read.** The board, deal page, Plan, Invoices, Ask Doc, Ontology and jobs read the same `deal_state` and step proof. No screen derives deal state on its own.
- **Partners own decisions.** Checks, skips, confirmed dates, conflicts, uncertain links and every lease save stay partner choices. A derived read never writes them. No model output saves a deal link or a lease term.
- **Studio owns local capture.** Mailbox access, attachments, lease page text and the calendar run on the partner's Mac. A second mailbox never sees the first one's mail. The Engine owns every link rule, lease rule and saved record.
- **No outbound effect.** Nothing in this drawing sends mail, publishes to the client portal or changes a deal's phase on its own beyond today's approved invoice rule.
- **Public repository.** Every example and fixture here is made up. Real identifiers stay in the private plans repository.

## Pages

| Page                                                                                                 | What it holds                                                                                              |
| ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| [index.html](index.html)                                                                             | Interactive blueprint with the four diagrams and the key decisions.                                        |
| [flows.md](flows.md)                                                                                 | Every step with inputs, outputs, saved fields, errors, shared state and access.                            |
| [current-state.md](current-state.md)                                                                 | Pinned base, Wave 2 keep-or-drop table, mounted routes, source probes and negative controls.               |
| [slices.md](slices.md)                                                                               | Wave 2 slices with files and proofs, Wave 1 as shipped and the Wave 3 roadmap.                             |
| [lanes.md](lanes.md)                                                                                 | Parallel lanes, file ownership and integration order.                                                      |
| [questions.md](questions.md)                                                                         | Owner decisions. All five are approved and none is open.                                                   |
| [decisions.md](decisions.md)                                                                         | Settled rulings carried forward verbatim.                                                                  |
| [glossary.md](glossary.md)                                                                           | Terms this drawing adds or narrows.                                                                        |
| [verification.md](verification.md)                                                                   | How to verify the drawing, the recorded Gate 1 results, replay checkpoints and integrated-head assertions. |
| [foreman-plan.yaml](foreman-plan.yaml), [slices.yaml](slices.yaml)                                   | Foreman large-plan index and slices.                                                                       |
| [replay-fixture.json](replay-fixture.json), [replay-starting-state.json](replay-starting-state.json) | Synthetic replay for Wave 2.                                                                               |
| [views/](views/)                                                                                     | Mermaid sources and checked SVGs.                                                                          |
