# Glossary

Terms follow [the brokerage glossary](../glossary.md). This page defines only the words this drawing adds or narrows.

| Term | Meaning |
| --- | --- |
| Deal state | One deal's phase, outcome, closed day, invoiced day, cohort, parked flag and how its current phase entry is known. The `deal_state` view (DC-1). |
| Cohort | `open`, `closed_won` or `lost`, by the board's rules. Parked deals are `open` with `parked` true. |
| Phase entry basis | How the current phase's start is known: `recorded_move` (a native phase move), `imported_history` (an imported event with its own day) or `seeded_unknown` (an import that only observed the phase). |
| Step | One placement of a to-do in the deal's selected approved workflow, keyed by `todo_key`. |
| Track | A step's place in the workflow: `main` (carries the forecast), `alongside` (runs beside it), `conditional` or `after_close`. |
| Completion mode | How the approved workflow says a step finishes: `evidence`, `partner_checked` or `timing_only`. Unchanged by this drawing. |
| Proof | A saved fact tied to this exact deal that a rule in the evidence table accepts for a step, with its source and, when known, its day (DC-3). |
| Corroborating source | A second saved fact that agrees with the proof on the same step. Cited, never counted twice. |
| Conflict | Two saved facts that disagree on a step's day or value. Shown once for the partner to settle. |
| Partner check | A partner marking a step done through the workflow check door. Stored in `deal_todo_progress` and journaled in `playbook_completion`. |
| Partner skip | A partner recording that a step does not apply, with who and why. |
| Legacy attestation | A completion saved before this drawing outside the check door. Shown with its original stamps. No journal row is invented. |
| Step state | The settled result for one step: `partner_skipped`, `partner_checked`, `proved_on_day`, `proved_day_unknown`, `conflict` or `open` (DC-4). |
| Forecast kind | The timing profile the Plan uses: the selected workflow's deal kind, or `renewal` for the Renewal selector (DC-2). |
| Typical length | The usual number of days a step takes for a forecast kind. `typical_length`. |
| Confirmed target | A partner's working date for a step. `deal_plan_date.target_on`. |
| Forecast chain | The ordered main-track steps whose expected days follow one another (DC-7). |
| Forecast gap | The one main step with neither a typical length nor a target that ends later estimates. Named on the Plan. |
| Installment | One part of a commission invoiced and paid on its own. `commission_payment`. |
| Gross | The whole fee the brokerage collects on a deal. `commission.gross`. Unknown until saved. |
| Split | Each partner's and third party's share of a known gross. `commission_split`. Pending until the gross and the owner's ladder exist. |
| Invoice occurrence | One dated invoice fact for a deal with its source: an imported marker or an installment's invoice. `deal_invoice` (DC-10). |
| Installment grain | Matching invoice mail to exactly one installment instead of to the deal's earliest invoice day. |
| Schedule | The installments that make up the gross. `complete` only when they add up to a known gross. |
| Scoped capture identity | The mailbox or source, source key and content hash that make a captured item unique (DC-12). |
| Link ladder | The four fixed rules, in order, that tie a captured item to a deal or send it to review (DC-13). |
| Portfolio backfill | One rehearsed, reviewed and resumable replay of past sources across every deal (DC-21 to DC-24). |
