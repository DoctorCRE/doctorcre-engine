# Continue an Ask Doc conversation across models

Batch 2A keeps an Ask Doc conversation usable when the partner switches models, the Mac misses a turn, or the provider discards a session. Postgres holds the conversation, its branch history, and a compact snapshot on each answered turn. A compatible Mac session can resume from its last saved turn after the engine checks that the partner can still see every source that session received.

The starting commit is `9a51a442b7fc895676c301cdf7a9059e506d3ed9`. The target covers the engine Worker, Neon `next` schema, and Mac Doc Link for Claude and Codex, with the existing Anthropic Worker backup. The [Ask Doc screen design](../screens/doc.md#choose-who-answers-watch-it-arrive-see-it-drawn) and [model picker issue](https://github.com/DoctorCRE/doctorcre-engine/issues/1507) supply the user-facing contract. [Brokerage knowledge #1817](https://github.com/DoctorCRE/doctorcre-engine/issues/1817) supplies live knowledge, read pools, and answer validation. Batch 2A's implementation issue IDs are pending with the coordinator.

| Page                              | What to review                                                    |
| --------------------------------- | ----------------------------------------------------------------- |
| [Blueprint](index.html)           | Offline statecharts with zoom and pan                             |
| [Flows](flows.md)                 | Steps MC-1 through MC-12, storage, payloads, and refusal behavior |
| [Current state](current-state.md) | Pinned source inventory, keep-or-drop table, and mounted routes   |
| [Slices](slices.md)               | Build units, paths, and acceptance proofs                         |
| [Lanes](lanes.md)                 | File ownership and integration order                              |
| [Questions](questions.md)         | Open decisions for the owner                                      |
| [Decisions](decisions.md)         | Settled requirements and their sources                            |
| [Glossary](glossary.md)           | Terms used in the drawing                                         |
| [Verification](verification.md)   | Base probe, three negative controls, and the integrated scenario  |
