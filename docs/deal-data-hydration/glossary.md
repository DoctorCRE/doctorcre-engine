# Glossary

| Name                         | Meaning                                                                                                                                                                            |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Active cohort                | Approved intersection with current Next Local Deals and National Accounts eligibility. A row can be in the cohort while absent from a narrower screen window.                      |
| Ordinary next step           | A deal action in `next_step` with no checklist title or call activity. Coverage also requires open state and that action's own `due_on`.                                           |
| Plan target                  | A partner-chosen calendar day on an applicable to-do, stored in `deal_plan_date`. A null row records a clear. A forecast is a separate projection.                                 |
| Settlement                   | The accepted or dismissed outcome of a keyed workflow suggestion. The workflow uses `deal_todo_progress.settled` to suppress recurrence.                                           |
| Completion                   | A direct check on a current applicable partner-checked to-do. The event carries exact workflow version in `playbook_completion`; current completion lives in `deal_todo_progress`. |
| Fact-driven to-do            | A plan item the existing workflow determines from recorded deal facts. Its projection can change when exact lease, date or payment evidence is supplied.                           |
| Source identity and revision | Immutable namespace and source record key identify evidence. Revision or digest pins its reviewed contents. A revision change requires new comparison.                             |
| Destination identity         | The exact Next primary or natural key of the fact. Existing preserved UUIDs and reviewed aliases take precedence over a newly derived key.                                         |
| Logical slot                 | The existing business relationship or action whose prior edit, removal or replacement can prevent an insert even when the candidate's physical key is missing.                     |
| Protected                    | Existing value or historical choice that the reconciliation will preserve. Direct partner or on-behalf edits can protect a slot even when the latest stamp is a job.               |
| Exception queue              | The unresolved entries of the private run report. Each has an immutable candidate identity, reason, dependencies and next review.                                                  |
| Filed document               | A typed `document` authorized for the deal with verified object bytes and version metadata. A mail attachment or provider file locator alone remains evidence.                     |
| Lease version and option     | One exact signed term set and an option within that version. `current_lease` selects the latest version per lease.                                                                 |
| Payment and invoice evidence | A `commission_payment` records installment amount and actual lifecycle dates. `invoice_email` records a separate capture or application and can point to that exact payment.       |
| Deal party and party link    | `deal_party` assigns a role on the deal. `party_link` records how two parties know or could introduce one another and is shared beyond that deal.                                  |
| Tour plan                    | A planned itinerary with an explicit day, ordered stops and a revision. Completion associates a same-deal tour meeting.                                                            |
| Rehearsal                    | Applying and replaying the inspected diff in Staging on a restricted production copy before any live write.                                                                        |
