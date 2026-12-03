# Save documents to a Deal and a local synced folder

Open the [interactive drawing](index.html). It shows the folder boundary, exact-file approval, the combined save, and recovery after a partial save.

[#1888](https://github.com/DoctorCRE/doctorcre-engine/issues/1888) gives both managed Mac Doc Link runners the same approved local save. [#1894](https://github.com/DoctorCRE/doctorcre-engine/issues/1894) adds one confirmation for a filled Word or Excel template, with the Deal and the exact Mac folder destination on that card. A partner can also choose either destination alone when available. A local save confirms that the Mac placed the file in the folder. The sync provider handles any later upload.

| Drawing reference                  | Contents                                                                 |
| ---------------------------------- | ------------------------------------------------------------------------ |
| [Flows](flows.md)                  | Stable step IDs, inputs, refusal reasons, receipts, and write boundaries |
| [Starting state](current-state.md) | Pinned source inventory and the keep-or-drop table                       |
| [Slices](slices.md)                | Ownership, prerequisite, and acceptance by issue                         |
| [Lanes](lanes.md)                  | Build sequence after owner approval                                      |
| [Decisions](decisions.md)          | Prior rulings and proposed decisions for this drawing                    |
| [Questions](questions.md)          | Owner decisions to settle at Gate 1                                      |
| [Glossary](glossary.md)            | Terms used in the drawing                                                |
| [Verification](verification.md)    | Gate 1 commands and proposed implementation proofs                       |

## Gate 1 Proof

- **Pinned base** `0722a5bc1efa1e69c2ef1e4a2ac232db62203ad0`.
- **Projection and negative controls** 21/21 probes passed at the pin. All 3 negative controls failed as expected. See the [recorded runs](current-state.md#recorded-results).
- **Drawing checks** Five Mermaid ELK diagrams passed with zero overlaps and zero crossings. Scoped Biome 2.6.8 CI returned zero errors. The package used synthetic examples and passed the privacy grep. See [verification](verification.md#drawing-checks).
- **Keep-or-drop and owner approval** Pending explicit owner approval of the drawing commit and [reconciliation table](current-state.md#keep-or-drop). The coordinator supplies the approved drawing SHA and approval reference after that decision. Gate 1 remains open.
