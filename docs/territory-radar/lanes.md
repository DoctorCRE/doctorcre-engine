# Lanes

Four lanes, one builder each, at most four agents at once. No file belongs to two lanes (76 files, checked in [verification](verification.md#plan-checks)). `.foreman/`, `.github/workflows/`, `.claude/skills/verify-engine/`, `package.json`, `wrangler.jsonc`, `AGENTS.md` and `app/**` are untouched.

| Lane              | Slices, in order | Exclusive write set                                                                                                                                                                                                                                                                          | Starts when                     |
| ----------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `contract-schema` | E1, E2           | `shared/territory-radar.ts`, `docs/glossary.md`, `schema/next.sql`, `schema/add-territory-radar.sql`, `engine/territory-radar/{contract,schema}.test.ts`, `engine/next-database.test.ts`, `engine/ontology/catalog.test.ts`, `docs/new-database.md`, `docs/database/**` entries listed in E2 | Approval                        |
| `collector`       | C1, C2           | `studio/territory-radar/**`, `engine/territory-radar/studio-adapters.test.ts`, `engine/territory-radar/studio-collector.test.ts`                                                                                                                                                             | E1 merged into the batch branch |
| `engine`          | M1, M2           | `engine/territory-radar/{schedule,snapshot,email,delivery,jobs,ingest,routes,partner-state}.ts` and their tests, `engine/worker-entry.ts`, `engine/worker-start-rpc.test.ts`, `engine/worker.ts`, `docs/system.md`                                                                           | E2 merged into the batch branch |
| `doc-search`      | D1               | `engine/territory-radar/doc-tool{,.test}.ts`, `engine/doc-tools.ts`, `engine/doc-prompt.ts`, `engine/doc-backup.test.ts`, `engine/doc-link-mac-policy.test.ts`                                                                                                                               | E2 merged into the batch branch |

## Serialized shared files

- `schema/next.sql` and `schema/add-territory-radar.sql`: E2 only. Other lanes read the tables, never edit them.
- `engine/worker.ts` (mounts): M2 only. `engine/worker-entry.ts` (scheduled branch): M1 only.
- `engine/doc-tools.ts`: D1 only.
- `shared/territory-radar.ts`: E1 only. A lane that needs a contract change asks the `contract-schema` builder; it never edits the file.

## Integration order

1. `contract-schema` lands E1, then E2.
2. `collector`, `engine` and `doc-search` run in parallel from the batch branch with E1 and E2.
3. The integrated head runs `npm run check`, the replay, the source probe and the plan checks in [verification](verification.md).
4. One fresh review and one fix round; the owner's go-ahead before batch auto-merge.
