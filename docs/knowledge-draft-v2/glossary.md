# Knowledge draft glossary

| Term                 | Meaning                                                                                                                                                        |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ask Doc              | The partner's private, signed-in chat with Doc.                                                                                                                |
| Doc turn             | One question and its answer, saved in `doc_turn` with an owning `app_user` ID.                                                                                 |
| Proposal             | Typed `doc_turn.answer.proposal` JSON. It supplies values for the card before the partner confirms.                                                            |
| Confirmation action  | The partner's explicit `save_draft` or `approve_live` choice.                                                                                                  |
| Edit override        | A field the partner supplies at confirmation. Omitted fields retain their proposed values.                                                                     |
| Idempotency key      | UUID for one submission. A committed match returns the original result.                                                                                        |
| Confirmation key     | `doc_turn.confirmation_key`. It points to the committed save receipt.                                                                                          |
| Save receipt         | `save_receipt` row with the request hash, response, and partner receipt scope.                                                                                 |
| Direct partner       | The account partner who owns the turn and confirms it through the app. SQL reads that partner's `app_user` ID through `ACTING_USER` and `knowledge_partner()`. |
| Business day         | The current date in the timezone used by `knowledge_business_day()`.                                                                                           |
| Item                 | `knowledge_item`, the stable UUID, kind, and privacy boundary for one entry.                                                                                   |
| Revision             | `knowledge_revision`, keyed by item UUID and version. It stores content, status, gate actions, and approval metadata.                                          |
| Draft                | An unreviewed revision with status `draft`. Knowledge review can open it. Doc retrieval excludes it.                                                           |
| Proposed revision    | A sealed revision awaiting a decision. Chat live approval passes through this state inside the transaction.                                                    |
| Approved revision    | The `approved` status. The existing read rules determine whether the revision is live for a reader on a given day.                                             |
| Reference lesson     | Historical knowledge with status `reference`. The lesson retrieval branch can return it as historical context.                                                 |
| Scope                | `knowledge_scope` selectors that limit where the revision applies. Selectors can include a deal phase and an ontology concept.                                 |
| Topic                | A catalog slug attached to a revision through `knowledge_revision_topic`.                                                                                      |
| Source               | A revision's provenance. `knowledge_source` stores one locator or record reference and an optional observation date per row.                                   |
| Gate action          | A `knowledge_revision.gate_on` value naming the context in which a company rule can require a read.                                                            |
| Concept link         | `knowledge_concept_link` connects a concept to an item or template with an enforcement setting. The Engine reads these rows at the pin.                        |
| Predecessor          | An earlier item selected by `supersedes_item_ids`.                                                                                                             |
| Supersession edge    | `knowledge_supersession` row from an exact replacement revision to a predecessor item. The existing read function uses it when the replacement qualifies.      |
| Compatibility opt-in | The proposed `knowledge_draft=1` query parameter that identifies app requests able to handle the new card.                                                     |
