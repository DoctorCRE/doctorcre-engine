# Lanes

At most three builders run at once. Each lane owns its files exclusively. Shared files are changed by one slice at a time in the integration order below; a later slice rebases on the merged one before touching them.

| Lane                  | Slices in order       | Exclusive files                                                                                                                                                                                                                                                                                                                |
| --------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A. Posts and review   | #2091 → #2096         | `engine/marketing/identifier-scan.ts`, `engine/marketing/schema.test.ts`, `engine/marketing/review*.ts`, `engine/marketing/bridge.ts`, `engine/marketing/lessons.ts`, their tests, `schema/add-marketing-approval.sql`, `schema/add-post-handoff.sql`                                                                          |
| B. Numbers            | #2093 → #2092         | `engine/marketing/meta-sync.ts`, `engine/marketing/week.ts`, `engine/marketing/readings.ts`, `engine/marketing/links.ts`, their tests, `schema/add-metric-sync.sql`, `schema/add-marketing-brief.sql`                                                                                                                          |
| C. Content and screen | #2094 → #2095 → #2097 | `scripts/load-marketing-knowledge.ts`, `scripts/load-campaign-book.ts`, `engine/marketing/knowledge-import.test.ts`, `engine/marketing/fixtures/`, `engine/marketing/spikes.ts` and test, `studio/marketing/`, `app/marketing.html`, `app/src/ui/marketing*.tsx`, `app/test/marketing.browser.ts`, `docs/screens/marketing.md` |

## Serialized shared files

| File                        | Touched by (in order)      | Rule                                                                                                 |
| --------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------- |
| `schema/next.sql`           | #2091, #2093, #2092, #2096 | Each slice edits only its named block. #2091 merges first; every other slice rebases before editing. |
| `engine/next-database.d.ts` | #2091, #2093, #2092, #2096 | Regenerated, never hand-edited. Regenerate after each rebase.                                        |
| `docs/database/tables/`     | #2091, #2093, #2092, #2096 | Regenerated from the schema.                                                                         |
| `engine/post-intake.ts`     | #2091, then #2092          | #2092 adds only the `links[]` hook.                                                                  |
| `engine/worker.ts`          | #2092, #2095, #2096        | One `route` line per new router; no other edits.                                                     |
| `engine/worker-entry.ts`    | #2093, #2096               | One fan-out line per job.                                                                            |
| `app/js/routes.js`          | #2097                      | Bump `routeContract.version`.                                                                        |
| `docs/new-database.md`      | #2091                      | Marketing section only.                                                                              |

## Start and integration order

1. Start #2091 (A), #2093 (B) and #2094 (C). #2093 and #2094 do not touch `schema/next.sql` until #2091 merges; #2094 needs no schema change of its own.
2. Merge #2091. Then #2093 rebases and merges.
3. Start #2096 (A) and #2092 (B) on the merged base. C continues #2094, then starts #2095.
4. Merge in this order: #2094, #2092, #2096, #2095.
5. Start or finish #2097 (C) on the integrated head and merge last.

The batch plans one independent review and one fix round per slice. After 3 review rounds on one family of finding, stop and question the premise.
