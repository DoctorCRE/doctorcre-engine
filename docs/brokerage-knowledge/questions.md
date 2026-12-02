# Questions for the owner

Every owner decision affecting Project Batch [#1817](https://github.com/DoctorCRE/doctorcre-engine/issues/1817) (`#1818`–`#1823` and v2 reservation `#1824`) is settled in [Decisions](decisions.md). Code inspection at `9a51a442b7fc895676c301cdf7a9059e506d3ed9` surfaced four implementation catches (`withDocTools` `knowledge_reads` persistence, `remember_doc_share_sources` + `doc_share_visible_turns` knowledge visibility, 1-shot `DocAnswerRefusal` recovery in `doc-link` and `doc-backup`, and completion-time Gate 2/Gate 4 re-verification in `validate_answer`/`finishDocTurn`), all of which are resolved directly by the settled rulings and existing Doc contracts without requiring new owner choices.

If a builder or trace writer encounters an undrawn choice, stop only the affected step and record it in the table below with drawing reference, current behavior, concrete example, options, costs, and recommendation.

| ID  | Drawing ref | Current behavior and concrete example                                            | Options and costs | Recommendation | Status  |
| --- | ----------- | -------------------------------------------------------------------------------- | ----------------- | -------------- | ------- |
| —   | —           | None open — all `#1817` design choices are settled in [Decisions](decisions.md). | —                 | —              | Settled |
