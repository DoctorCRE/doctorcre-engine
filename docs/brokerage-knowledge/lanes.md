# Lane plan and exclusive write ownership

- **Parent batch:** [#1817](https://github.com/DoctorCRE/doctorcre-engine/issues/1817) (*Doc searches, follows, and drafts from brokerage knowledge and company templates*), [Flows](flows.md), [Current state](current-state.md), and [Slices](slices.md).
- **Pinned starting commit:** Engine `9a51a442b7fc895676c301cdf7a9059e506d3ed9` (`origin/main`, including `#1816`). Rerun the [40-probe source inventory](current-state.md#source-inventory) before dispatching `Lane S` and before integrating.
- **Hard concurrency cap:** **At most 3 concurrent builder agents** at any time (`active_builders <= 3`). Every builder runs in its own isolated T3 worktree (`isolation: "worktree"`) and requires a complete `## Gate 1 Proof` block in its brief before editing any file.
- **v2 exclusion:** `#1824` (`BK-18`) has no lane in `#1817`.

## Execution waves and dependency order

```mermaid
flowchart LR
    PIN["Pinned base 9a51a442"] --> LS["Stage 0 (1 builder): Lane S · #1818 (BK-1..BK-5)"]
    LS --> LA1["Wave 1 (builder 1/3): Lane A · #1819 (BK-6..BK-8)"]
    LS --> LB["Wave 1 (builder 2/3): Lane B · #1821 (BK-13..BK-14)"]
    LS --> LC1["Wave 1 (builder 3/3): Lane C · #1822 (BK-15)"]
    LA1 --> LA2["Wave 2 (Lane A cont.): #1820 (BK-9..BK-12)"]
    LC1 --> LC2["Wave 2 (Lane C cont.): #1823 (BK-16..BK-17)"]
    LA2 --> INT["Stage 3 (1 integrator): tw/1817-batch shared wiring + check"]
    LB --> INT
    LC2 --> INT
```

| Stage / Wave | Active lanes (`<= 3` cap) | Base commit | Slices and order | Milestone handoff |
| --- | --- | --- | --- | --- |
| **Stage 0** | `Lane S` (`1 / 3` builders) | Approved Gate 1 drawing on `9a51a442` | `#1818` (`BK-1`–`BK-5`) | Produces `H_1818` with full ontology schema, `live_knowledge_revision`, `deal_active_concepts`, `'reference'` lesson RLS, shared-chat SQL visibility updates, regenerated `src/next-database.d.ts`, and `npm run check` green. |
| **Wave 1** | `Lane A`, `Lane B`, `Lane C` (`3 / 3` builders) | Exact commit `H_1818` | `Lane A`: `#1819` (`BK-6`–`BK-8`)<br>`Lane B`: `#1821` (`BK-13`–`BK-14`)<br>`Lane C`: `#1822` (`BK-15`) | Each lane builds and proves its owned modules in isolation with `npm run check` green; zero file overlap across `Lane A`, `Lane B`, and `Lane C`. |
| **Wave 2** | `Lane A`, `Lane C` (plus `Lane B` if still finishing; `<= 3` builders) | Each lane's completed Wave 1 commit (`H_1819`, `H_1822`) | `Lane A`: `#1820` (`BK-9`–`BK-12`)<br>`Lane C`: `#1823` (`BK-16`–`BK-17`) | `#1823` starts on `Lane C` only after `#1822` completes (or another builder slot frees), preserving `active_builders <= 3` at every instant. |
| **Stage 3** | `Integration` (`1` owner on `tw/1817-batch`) | `H_1820` merged with `H_1821` and `H_1823` | Serialized shared-file wiring, doc updates, Gate 2 trace check, synthetic run, and Gate 3 review | Wires exported `Lane B` and `Lane C` tool/confirmation adapters into `src/doc-tools.ts` and `src/doc-confirmation.ts`, verifies `scripts/doc-link-backends.ts` and `schema/next.sql` share functions, updates companion docs, and runs full `npm run check` + synthetic end-to-end verification. |

## Exclusive write ownership by lane

No two concurrent builders may edit the same file. Shared dispatch and schema hotspots are serialized explicitly below.

| Lane | Proposed branch | Exclusive write files | Forbidden files (owned elsewhere or serialized at Integration) |
| --- | --- | --- | --- |
| `Lane S` · Schema & Ontology (`#1818`) | `tw/1818-ontology-schema` | `schema/next.sql`, `schema/add-brokerage-ontology.sql`, `schema/add-doc-shared-chats.sql`, `src/ontology/catalog.test.ts`, `src/next-database.test.ts`, `src/next-database.d.ts`, `src/knowledge/schema.test.ts`, `src/knowledge/review.ts`, `src/knowledge/review.test.ts`, `src/knowledge/drafts.ts`, `docs/database/*`, `docs/knowledge/tables.md` | All `src/doc-*.ts`, `src/email-templates/*`, `src/reply-drafts.ts`, `scripts/doc-link*.ts`, `schema/copy-knowledge.sql` |
| `Lane A` · Retrieval, Gates & Recovery (`#1819` → `#1820`) | `tw/1819-1820-retrieval-gates` | `src/doc-knowledge.ts`, `src/doc-knowledge-gates.ts`, `src/doc-knowledge-gates.test.ts`, `src/doc-tool-session.ts`, `src/doc-reads.ts`, `src/doc-tools.ts`, `src/doc-queue.ts`, `src/doc-link-routes.ts`, `src/doc-backup.ts`, `src/doc-backup.test.ts`, `scripts/doc-link.ts`, `scripts/doc-link-backends.ts`, `src/doc-link.test.ts`, `src/doc-prompt.ts`, `src/doc-mcp-workflows.test.ts`, `docs/knowledge/reads.md` | `schema/next.sql`, `src/email-templates/*`, `src/doc-email.ts`, `src/reply-drafts.ts`, `src/doc-record-save.ts`, `src/doc-confirmation.ts`, `src/doc-workbook.ts`, `src/doc-file-templates.ts`, `src/doc-skill-results.ts`, `schema/copy-knowledge.sql` |
| `Lane B` · QuickParts & Mailbox Fence (`#1821`) | `tw/1821-quickparts-fence` | `src/email-templates/template.ts`, `src/email-templates/draft.ts`, `src/email-templates/templates.test.ts`, `src/doc-email.ts`, `src/doc-email.test.ts`, `src/reply-drafts.ts`, `src/reply-drafts.test.ts`, `src/doc-record-save.ts`, `src/doc-confirmation.ts` | `src/doc-tools.ts`, `src/doc-queue.ts`, `scripts/doc-link-backends.ts`, `schema/next.sql`, `src/doc-skill-results.ts` |
| `Lane C` · File Templates & Import (`#1822` → `#1823`) | `tw/1822-1823-files-and-import` | `#1822`: `src/doc-workbook.ts`, `src/doc-workbook.test.ts`, `src/doc-file-templates.ts`, `src/doc-file-templates.test.ts`, `src/doc-skill-results.ts`, `scripts/load-document-templates.ts`, `src/load-document-templates.test.ts`<br>`#1823`: `schema/copy-knowledge.sql`, `scripts/approve-knowledge-batch.ts`, `src/knowledge/copy-and-approve.test.ts`, `docs/knowledge/import.md` | `src/doc-tools.ts`, `src/doc-confirmation.ts`, `scripts/doc-link-backends.ts`, `schema/next.sql` |
| `Integration` · Batch Assembly (`#1817`) | `tw/1817-batch` | Merges `Lane A`, `Lane B`, and `Lane C` onto `H_1818`, wires the thin adapter calls across `src/doc-tools.ts` and `src/doc-confirmation.ts`, verifies `scripts/doc-link-backends.ts` and `schema/next.sql` share updates, and updates `docs/screens/doc.md` and `docs/decisions.md`. | Adds zero undrawn features, flags, or retries. |

## Explicit serialization rules for shared hotspots

1. **`schema/next.sql` (including `remember_doc_share_sources` and `doc_share_visible_turns`):**
   - Edited **only** in Stage 0 by `Lane S` (`#1818`), before `Lane A`, `Lane B`, and `Lane C` fork from `H_1818`. Neither `Lane A`, `Lane B`, nor `Lane C` touches `schema/next.sql`, `src/next-database.d.ts`, `src/ontology/catalog.test.ts`, or `src/next-database.test.ts`. Any post-merge schema check happens exclusively on `Integration` (`tw/1817-batch`).
2. **`src/doc-tools.ts` and `src/doc-queue.ts`:**
   - During Waves 1–2, **only `Lane A`** edits `src/doc-tools.ts` and `src/doc-queue.ts` (adding `knowledge_reads`, `search_knowledge`, `read_knowledge_items`, `DocAnswerRefusal`, and Gates 1, 2, 3, and 6).
   - `Lane B` exports `draftFromTemplate` and `checkMandatoryEmailTemplate` from `src/email-templates/draft.ts` and tests them directly in `src/email-templates/templates.test.ts` without editing `src/doc-tools.ts`.
   - `Lane C` exports `draftFromFileTemplate` from `src/doc-file-templates.ts` and `fileDocTemplateArtifact` / `document_template` schemas from `src/doc-skill-results.ts`, testing them directly in `src/doc-file-templates.test.ts` without editing `src/doc-tools.ts` or `src/doc-confirmation.ts`.
   - At **Stage 3 (`Integration`)**, the single integration owner wires `Lane B`'s universal `draft_from_template` + `checkMandatoryEmailTemplate` hook and `Lane C`'s `draft_from_file_template` + `fileDocTemplateArtifact` hook into `src/doc-tools.ts`, `src/doc-queue.ts`, and `src/doc-confirmation.ts` (~35 lines total), then runs paired MCP integration tests.
3. **`scripts/doc-link-backends.ts`:**
   - Edited **once** by `Lane A` in `#1820` to add all five tool names (`search_knowledge`, `read_knowledge_items`, `draft_from_template`, `draft_from_file_template`, `stage_skill_result`) to `docTools` alongside the `docLinkPromptBoundary = "4"` bump in `src/doc-prompt.ts`. `Lane B` and `Lane C` never edit `scripts/doc-link-backends.ts`; `Integration` verifies all five names resolve against the merged `registerDocTools` surface.
4. **`src/doc-confirmation.ts`:**
   - Owned by `Lane B` during Wave 1 (verifying `[[FILL: ...]]` / `[[CHOOSE: ...]]` preservation through `reply_draft` and `reply_revision` confirmation). `Lane C` leaves `src/doc-confirmation.ts` untouched during Wave 1, and `Integration` adds the 6-line `skill?.kind === "document_template"` branch calling `fileDocTemplateArtifact`.

## Integration checklist before Gate 2 / Gate 3

1. Verify `git diff --name-only H_1818..LaneA`, `H_1818..LaneB`, and `H_1818..LaneC` are pairwise disjoint.
2. Merge `Lane A`, `Lane B`, and `Lane C` onto `tw/1817-batch`, complete the serialized `src/doc-tools.ts` + `src/doc-confirmation.ts` wiring and companion doc updates (`docs/screens/doc.md`, `docs/decisions.md`), and confirm zero lost or duplicated `#1816` blocks (`1816/clause-tools`, `1816/clause-queue`, `1816/clause-email`, `1816/clause-routes`, `1816/restore-visits`).
3. Run `npm run schema:drift`, `npm run test:migration`, and `npm run check` (must finish under 3 minutes).
4. Complete **Gate 2** (independent `expected-trace.md` derivation and fresh trace check) **before** executing the synthetic scenario in [Verification](verification.md).
