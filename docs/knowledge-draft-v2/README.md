# Save brokerage knowledge from Ask Doc

[#1824](https://github.com/DoctorCRE/doctorcre-engine/issues/1824) adds a confirmation card to Ask Doc. A partner edits a proposed knowledge entry and chooses **Save draft for review** or **Approve live now**. Both actions use the existing confirmation route. A saved draft goes to Knowledge for review. Live approval publishes eligible guidance or records a lesson as historical reference.

This Gate 1 drawing extends [the `BK-18` reservation](../brokerage-knowledge/flows.md#6-v2-reservation-1824-bk-18--not-built-in-1817) in [#1817](https://github.com/DoctorCRE/doctorcre-engine/issues/1817). It reuses the partner Knowledge writer, SQL transitions, and retrieval rules. The Engine owns validation, identity, the transaction, and receipts. The app owns the card, edits, action selection, and retries. The drawing has explicit owner questions about concept links, lesson supersession, and private evidence.

Before enabling Knowledge draft confirmation on an existing database, apply the [source-lock migration](../../schema/add-doc-knowledge-draft-source-lock.sql). It installs one function that locks cited records and their access links through confirmation commit.

| Page                                | Contents                                                                                   |
| ----------------------------------- | ------------------------------------------------------------------------------------------ |
| [Interactive blueprint](index.html) | Overview, confirmation, and supersession statecharts with pan and zoom.                    |
| [Flows](flows.md)                   | `KD-1` through `KD-8`, API shapes, row writes, and refusal paths.                          |
| [Current state](current-state.md)   | Pinned prerequisites, mounted routes, keep-or-drop recommendations, and executable probes. |
| [Slices](slices.md)                 | File ownership, dependencies, and acceptance proofs for #1824.                             |
| [Lanes](lanes.md)                   | Engine-first release and paired app integration.                                           |
| [Questions](questions.md)           | Choices reserved for the owner.                                                            |
| [Decisions](decisions.md)           | Prior owner ruling and settled scope supplied to the designer.                             |
| [Glossary](glossary.md)             | Terms used in both repositories.                                                           |
| [Verification](verification.md)     | Gate 1 checks and the paired synthetic scenario for a future candidate.                    |
