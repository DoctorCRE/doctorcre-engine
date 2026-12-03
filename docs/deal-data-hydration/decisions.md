# Decisions carried forward

- **2026-11-18 · Phase effective dates.** “Phase effective date is its own critical-date kind for new saves.” [Existing owner decision](../new-database.md#owner-decisions)
- **System ownership.** The legacy tables remain legacy-owned. The Engine owns writes in the Next schema. The existing release boundary keeps the new authority in place after a committed effect unless the owner authorizes a reversal and the effects are accounted for. [Ownership and going back](../system.md#who-owns-which-records)
- **Recorded workflow decisions.** The existing workflow uses the applicable approved revision. A partner checks a partner-checked to-do, while a recorded fact can satisfy a fact-driven item. [Workflow playbook](../screens/knowledge.md#deal-workflow-playbook)
- **Tour history.** A planned tour has its own plan and stops. Completing a tour records the associated meeting. [Tours on a deal](../screens/deals.md#tours)

- **2026-12-03 · Gate 1.** Joe approved drawing `08e3aec934d69ad33da0674fbface37138cb6144`, the keep-or-drop table and the recommended defaults for Q01–Q08. The batch uses Option B, Coordinator lanes. [Recorded approval](https://github.com/DoctorCRE/doctorcre-engine/issues/2030#issuecomment-7385647168)

| Question | Approved default                                                                                                                                                                         |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q01      | Intersect reviewed deals with the active Next cohort. Refer any historical dependency that needs its own write to a separate decision.                                                   |
| Q02      | Preserve prior workflow decisions. Use the real time of a direct partner confirmation and reconcile only exact target days for missing applicable keys.                                  |
| Q03      | Use the current proposal and partner confirmation path for missing dates. Preserve terminal decisions and review ambiguous option terms.                                                 |
| Q04      | Require the relevant partner or mailbox owner to approve exact external evidence, shared wording, authorized filing, reviewed relationships and ordered itineraries.                     |
| Q05      | Hold dates that change the active cohort for a direct partner decision through the existing invoice path. Queue uncertain installments and receipt dates.                                |
| Q06      | Require successful Staging rehearsal and explicit production approval. Record the writer quiet window and residual exceptions. Review a changed deal before applying its refreshed diff. |
| Q07      | Hydrate scoped typed space needs for existing consumers. A new Deal Detail projection needs approval in the governing screen drawing.                                                    |
| Q08      | Use Option B, Coordinator lanes, for the approved drawing and keep-or-drop table.                                                                                                        |
