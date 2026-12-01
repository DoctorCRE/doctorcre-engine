# Reconcile the starting commit

This reconciliation inspects the exact `origin/main` engine commit below before any `#1817` builder starts. It audits existing knowledge tables, Doc MCP tools, Mac Doc Link allowlists, QuickPart email drafting, OpenXML workbook inspection, shared-chat source tracking, and the `#1816` Deal Workbench engine batch that just landed on `main`.

- **Engine `9a51a442b7fc895676c301cdf7a9059e506d3ed9`** (`origin/main`) includes `#1816` (*Add clause comments, scalar deal restore, and since-last-visit history*), existing knowledge store tables and review/draft doors (`#1519`), Doc MCP `read_playbook` and `read_guidance`, `email_template` tables and `draftFromTemplate`, R2 skill staging (`stageSkillResult`), and `isCompleteWorkbook`.
- **App** needs no companion code changes in `#1817`: all six v1 slices (`#1818`–`#1823`) operate through the engine's existing MCP, confirmation, draft-approval, and knowledge-review contracts. v2 follow-up `#1824` (`BK-18`) is explicitly reserved and out of v1 scope.

All 17 v1 steps (`BK-1`–`BK-17`) retain implementation work on `9a51a442b7fc895676c301cdf7a9059e506d3ed9`; zero v1 units are already done on `main`.

## Keep or drop

| Unit and source | Starting behavior or difference at `9a51a442` | Recommended disposition |
| --- | --- | --- |
| `BK-1` · `#1818` ontology tables | `schema/next.sql` has `knowledge_item`, `knowledge_revision`, `knowledge_source`, `knowledge_scope`, `knowledge_topic`, `knowledge_revision_topic`, and `email_template*`. None of `knowledge_concept`, `knowledge_concept_synonym`, `company_document_template`, `knowledge_concept_link`, or `knowledge_supersession` exists. | Keep all existing knowledge and `email_template` tables intact. Add the five thin ontology tables with stamps, forced RLS, `exclude_knowledge_change`, and `protect_knowledge_history()`. |
| `BK-2` · `#1818` scopes, `gate_on`, FTS/trgm | `knowledge_scope` supports 9 selectors (`deal_kind`, `practice_type`, `practice_stage`, `market_id`, `market_city`, `client_party_id`, `deal_id`, `workflow_id`, `todo_key`) with no `phase` or `concept`. `knowledge_revision` has neither `gate_on` nor `search_vector` / trigram title index. | Keep existing 9 scope selectors, `guard_knowledge_scope`, and `merge_knowledge_client`. Extend `knowledge_scope` with `(phase, concept)`, `knowledge_revision` with `(gate_on, search_vector)`, and mirror them in `src/knowledge/review.ts` and `src/knowledge/drafts.ts`. |
| `BK-3` · `#1818` supersession, lesson RLS, share sources | `current_knowledge_revision` resolves per-item effective approvals only. `doc_knowledge_owner` RLS (`schema/next.sql:7095`) requires `r.status = 'approved'`, which blocks pinning sealed `lesson` (`status = 'reference'`) citations. `remember_doc_share_sources` (`schema/next.sql:4628`) checks `reads` delta only, and `doc_share_visible_turns` (`schema/next.sql:4675`) has no `'knowledge'` or `'knowledge_source'` arm (`else false` withholds shared turns that read knowledge). | Keep `current_knowledge_revision` for single-item callers (`workflow_plan_for_deal`, `playbook_snapshot`). Add `live_knowledge_revision(uuid, date)` on top of it, widen `doc_knowledge_owner` to `r.status in ('approved', 'reference')`, check combined `reads + knowledge_reads` delta in `remember_doc_share_sources`, and add recipient-scoped `'knowledge'` and `'knowledge_source'` visibility to `doc_share_visible_turns`. |
| `BK-4` · `#1818` SQL deal postures | `dealKnowledgeTraits` (`src/knowledge/market.ts:67`) reads `deal_kind`, `client_party_id`, `practice_type`, and `practice_stage` only; no posture derivation function exists. | Keep `dealKnowledgeTraits`. Add deterministic SQL `deal_active_concepts(uuid)` deriving `competing_leverage`, `cash_deal_cya`, `renewal_posture`, `de_novo_startup`, and data-driven `posture` synonym matches. |
| `BK-5` · `#1818` migration & catalog | `src/ontology/catalog.test.ts:12` rewinds `#1816` tables (`record_seen_change`, `record_seen`, `deal_field_restore`, `activity_document_citation`, `deal_document_comment`) first; `src/next-database.test.ts:4731` audits exact table privileges. | Keep `#1816` rewind and privilege checks intact. Prepend `BK-1`–`BK-4` rewinds, add `schema/add-brokerage-ontology.sql`, and regenerate `src/next-database.d.ts` and `docs/database/`. |
| `BK-6` · `#1819` dual read pools & allowlist | `DocClaimState` (`src/doc-tools.ts:311`) shares one `reads <= 4` counter across record and knowledge tools. **Surprise at `9a51a442`:** `withDocTools` (`src/doc-tool-session.ts:96–100`) only saves `claim_state` when `reads`, `comparison`, or `skill_artifact` changes, and `docTools` in `scripts/doc-link-backends.ts:62–74` omits `draft_from_template` and `stage_skill_result` as well as the new tools (`docLinkPromptBoundary = "3"`). | Keep `reads <= 4` (`9` for `compare_lois`) for business records. Add `knowledge_reads <= 4` (`0` default), save `claim_state` in `withDocTools` on any state hash change, unlock all five tools in `docTools`, and bump `docLinkPromptBoundary` to `"4"`. |
| `BK-7` · `#1819` `search_knowledge` | `read_playbook` and `read_guidance` (`src/doc-knowledge.ts`) require exact topic/trait filters, use `current_knowledge_revision`, exclude `lesson`, and immediately register every returned item in `claim_state.sources`. | Keep `read_playbook` and `read_guidance` working on `live_knowledge_revision` inside the `knowledge_reads` pool for existing workflow callers. Add `search_knowledge` (synonym + posture expansion, 4-tier recency-wins sort, max 8 compact cards, uncitable). |
| `BK-8` · `#1819` `read_knowledge_items` | No selective multi-item reader exists, `lender_term` uses generic `approved_knowledge` / `stale_approved_knowledge`, and `prepareDocShareTurn` (`src/doc-reads.ts:288`) maps non-record source `href`s to `""`. | Add `read_knowledge_items` (1–3 IDs, live approved + sealed `lesson` reference rows, `dated_lender_snapshot` and `historical_lesson` labels, `claim_state.sources` registration) and preserve `/api/engine/knowledge/<id>/<version>` links on shared turns. |
| `BK-9` · `#1820` Gate 1 no skim-citing | `validateDocAnswer` (`src/doc-tools.ts:665`) throws generic `Error("Doc cited an unread record")`, which becomes a bare `422` without structured error keys. | Keep `Error("Doc cited an unread record")` for non-knowledge sources. Throw structured `DocAnswerRefusal("unread_knowledge_citation", { missing_keys })` when an unread `knowledge` or `knowledge_source` key is cited. |
| `BK-10` · `#1820` Gate 2 mandatory action rules | `readDocRecord` returns deal facts without `brokerage_context`. `propose()` (`src/doc-tools.ts:497`) is synchronous and checks record source presence only; `validateDocAnswer` (`src/doc-tools.ts:697`) also calls `propose()` directly when a model skips `propose_save`. | Keep existing `propose()` target/field checks. Add compact uncitable `brokerage_context` to deal reads, and enforce `422 mandatory_rules_unread` in `propose_save`, `draft_from_file_template`, `validate_answer`, and `finishDocTurn`. |
| `BK-11` · `#1820` Gate 3 advisory fence & 1-shot retry | `withDocTools` and `finishDocTurn` lock `doc_turn` without selecting `t.question`. `scripts/doc-link.ts:787` and `src/doc-backup.ts:136` run a 1-shot `422` correction retry **only** for `DocVisualRefusal` (`fields`), marking any other `422` immediately `failed`. | Select `t.question` in `withDocTools` and `finishDocTurn`, enforce concept-matched advisory compliance (`0` extra reads / `0` false positives on plain factual lookups), and generalize the 1-shot `422` loop to handle `DocAnswerRefusal` alongside `DocVisualRefusal`. |
| `BK-12` · `#1820` Gate 6 dated snapshot caveat | `docPrompt` (`src/doc-prompt.ts:7`) asks Doc in prose to "label stale observations with source dates", with no mechanical check or structured caveat badge. | Enforce `422 dated_snapshot_requires_caveat` when citing `dated_lender_snapshot` or `stale_approved_knowledge` without snapshot/checked date and live-verification wording, and emit structured `caveats` badges. |
| `BK-13` · `#1821` Gate 4 & universal QuickParts | `registerTemplateDraft` (`src/doc-tools.ts:1009`) is registered **only** on `requirement_email` deal skills. **Surprise at `9a51a442`:** `draftFromTemplate` (`src/email-templates/draft.ts:97`) filters `t.phase = deal.phase` without `t.event is null`, causing `negotiation` (`rfp_loi` + `financials`) and `closing` (`closing_documents` + `lease_execution`) to collide into `choose_template`! | Register `draft_from_template` across deal, vendor, and reply chats, prefer `t.event is null` on phase lookups, add `vendor_party_id` pre-assignment binding, `resolved_choices`, and `custom_blocks`, and enforce `422 template_required` / `422 template_variant_undecided`. |
| `BK-14` · `#1821` Gate 5 unfilled-slot fence | `docEmailValues` (`src/doc-email.ts:32`) and `reply_draft` submission (`src/reply-drafts.ts:323, 1005`) allow arbitrary printable text, so `[[FILL: ...]]` or `[[CHOOSE: ...]]` can currently be approved for mailbox release on both `doc_email_draft` and managed/legacy `reply_draft` paths. | Keep `[[FILL: ...]]` and `[[CHOOSE: ...]]` allowed on `propose_save` and draft `edit` doors. Refuse `409 unfilled_template_slots` in `changeDocEmail("approve")` and both `POST /reply-drafts/:id/submission` paths before freezing any release. |
| `BK-15` · `#1822` `.docx`/`.xlsx` templates | `src/doc-workbook.ts` validates `.xlsx` ZIP/OpenXML structure (`isCompleteWorkbook`), and `src/doc-skill-results.ts` stages `website_preview` and `loi_comparison` only. Mac Doc Link disables shell execution (`--tools ""` / `shell_type: "disabled"`). | Keep `isCompleteWorkbook` and `stageSkillResult` (`website_preview`, `website_publish`, `loi_comparison`). Extend `doc-workbook.ts` + new `src/doc-file-templates.ts` for Worker-native `.xlsx`/`.docx` population (`422 formula_cell_protected`, `fullCalcOnLoad`, red `[[FILL]]`, clause injection), add `document_template` staging/preview/filing, and add `scripts/load-document-templates.ts`. |
| `BK-16` · `#1823` offline ontology copy | `schema/copy-knowledge.sql` copies `knowledge_item`, `knowledge_revision`, `knowledge_source`, 9-column `knowledge_scope`, and `knowledge_revision_topic` with SHA-256 `source_fingerprint` and `copy_fingerprint` guards. | Keep SHA-256 reconciliation guards and `knowledge_import_reconciliation` behavior intact. Extend `copy-knowledge.sql` idempotently for concepts, synonyms, concept links, supersessions, `phase`/`concept` scopes, and `gate_on`. |
| `BK-17` · `#1823` partner batch approval | `decide_knowledge_revision` (`schema/next.sql:5606`) already requires `knowledge_partner() is not null` and latest revision lock; HTTP `POST /knowledge/:item/:version/decision` approves one item at a time. | Keep `decide_knowledge_revision` and the single-item HTTP door untouched. Add `scripts/approve-knowledge-batch.ts` verifying canonical SHA-256 digests and calling `decide_knowledge_revision` idempotently under an approving partner's `app_user` ID. |
| `BK-18` · `#1824` v2 `knowledge_draft` card | `proposal` (`src/doc-tools.ts:245`) supports 7 business save kinds and no `knowledge_draft` kind. | Keep `knowledge_draft` absent in `#1817`; reserve it cleanly for v2 `#1824` ([D-BK-10](decisions.md)). |

## Landed `#1816` behavior to preserve at `9a51a442`

Commit `9a51a442b7fc895676c301cdf7a9059e506d3ed9` merged PR `#1816` immediately before this batch. Every lane touching Doc or schema files must keep all five `#1816` contracts below intact:

| Path | `#1816` behavior at `9a51a442` | Preservation rule in `#1817` |
| --- | --- | --- |
| `src/doc-tools.ts` | `DocumentSource`, `isDocumentSource`, `documentClauseContext` (`deal` + `clause` anchor), `read("deal:<id>")` and `read_document_text` support in general clause chats, and `propose()` refusal on `document` targets. | Keep `clauseContext` reads and `DocumentSource` citations working alongside `brokerage_context` and dual `4 + 4` pools (`1816/clause-tools`). |
| `src/doc-queue.ts` | `claimDocTurn` projects `documentClauseContext` on ordinary and second-opinion turns; `promoteWaiting` skips `proposeDocPreference` on `documentClauseContext`. | Keep both clause hooks intact when adding `initialClaim.knowledge_reads`, `t.question` selection, and `DocAnswerRefusal` handling (`1816/clause-queue`). |
| `src/doc-email.ts` | `checkDocEmailDestination` and `changeDocEmail("edit" \| "approve")` refuse `409 draft_changed` (`reason: "destination_unavailable"`) when `projectClauseEmailDraftComments` reports unavailable clause extractions. | Keep clause-comment availability checks on both `edit` and `approve`; run Gate 5 `409 unfilled_template_slots` on `approve` only (`1816/clause-email`). |
| `src/doc.ts` | `projectTurnContexts` projects `documentClauseContext` and `storedClauseDraftContext` (`withholdClauseProposal` when unavailable), and `GET /email-drafts/:id` wraps cards with `projectClauseEmailCard`. | Leave clause turn/card projection untouched (`1816/clause-routes`). |
| `src/worker.ts`, `src/ontology/catalog.test.ts`, `src/next-database.test.ts` | Mounts `dealFieldRestore`, `recordVisitReads`, and `recordVisitSaves`; rewinds `record_seen*`, `deal_field_restore`, `activity_document_citation`, and `deal_document_comment`. | Prepend `#1818` catalog rewinds without disturbing `#1816` tables or routes (`1816/restore-visits`, `BK-5`). |

## Source inventory

Run the Bash block below from the engine repository root. It reads `docs/brokerage-knowledge/current-state.md` unless `DRAWING` supplies another path. The first 18 rows check one primary anchor per drawn unit (`BK-1`–`BK-18`) at `9a51a442b7fc895676c301cdf7a9059e506d3ed9`. The remaining 22 rows check supporting code catches and `#1816` preservation anchors. The script verifies a single closed `text` fence, exact ordered probe IDs, file existence at the pin, and expected `present` / `absent` status for all 40 rows.

```text
BK-1|engine|absent|schema/next.sql|create table (if not exists )?knowledge_concept
BK-2|engine|absent|schema/next.sql|search_vector tsvector|gate_on text\[\]
BK-3|engine|absent|schema/next.sql|create function live_knowledge_revision
BK-4|engine|absent|schema/next.sql|create function deal_active_concepts
BK-5|engine|present|src/ontology/catalog.test.ts|drop table next\.record_seen_change
BK-6|engine|absent|src/doc-tools.ts|knowledge_reads
BK-7|engine|absent|src/doc-knowledge.ts|searchDocKnowledge|search_knowledge
BK-8|engine|absent|src/doc-knowledge.ts|readKnowledgeItems|read_knowledge_items
BK-9|engine|absent|src/doc-tools.ts|unread_knowledge_citation
BK-10|engine|absent|src/doc-tools.ts|mandatory_rules_unread
BK-11|engine|absent|src/doc-tools.ts|mandatory_advisory_rules_unread|DocAnswerRefusal
BK-12|engine|absent|src/doc-tools.ts|dated_snapshot_requires_caveat
BK-13|engine|absent|src/doc-tools.ts|template_required|template_variant_undecided
BK-14|engine|absent|src/doc-email.ts|unfilled_template_slots
BK-15|engine|absent|src/doc-tools.ts|draft_from_file_template|formula_cell_protected
BK-16|engine|absent|schema/copy-knowledge.sql|knowledge_concept|knowledge_supersession|gate_on
BK-17|engine|present|schema/next.sql|create function decide_knowledge_revision
BK-18|engine|absent|src/doc-tools.ts|knowledge_draft
BK-1/email-templates|engine|present|schema/next.sql|create table if not exists email_template
BK-2/scope-table|engine|present|schema/next.sql|create table knowledge_scope
BK-3/current-rev|engine|present|schema/next.sql|create function current_knowledge_revision
BK-3/lesson-rls|engine|present|schema/next.sql|doc_knowledge_revision\.version\) and r\.status = 'approved'
BK-3/share-delta|engine|present|schema/next.sql|new\.claim_state ->> 'reads'\)::int - coalesce
BK-3/share-kinds|engine|absent|schema/next.sql|when 'knowledge' then
BK-6/session-save|engine|present|src/doc-tool-session.ts|turn\.state\.reads !== reads
BK-6/session-kreads|engine|absent|src/doc-tool-session.ts|knowledge_reads
BK-6/link-allowlist|engine|absent|scripts/doc-link-backends.ts|search_knowledge|draft_from_template|stage_skill_result
BK-6/prompt-boundary|engine|present|src/doc-prompt.ts|docLinkPromptBoundary = "3"
BK-11/link-retry|engine|present|scripts/doc-link.ts|let retriedVisual = false
BK-11/backup-retry|engine|present|src/doc-backup.ts|status instanceof DocVisualRefusal
BK-13/phase-query|engine|present|src/email-templates/draft.ts|\.where\("t\.phase", "=", deal\.phase
BK-13/skill-only|engine|present|src/doc-tools.ts|if \(skill\.kind === "deal"\) registerTemplateDraft\(skill\.id\)
BK-14/reply-submit|engine|absent|src/reply-drafts.ts|unfilled_template_slots
BK-15/workbook-check|engine|present|src/doc-workbook.ts|export async function isCompleteWorkbook
BK-15/skill-stage|engine|present|src/doc-skill-results.ts|export async function stageSkillResult
1816/clause-tools|engine|present|src/doc-tools.ts|const clauseContext = documentClauseContext\.safeParse
1816/clause-queue|engine|present|src/doc-queue.ts|projectDocumentClauseContext\(tx, documentClause\)
1816/clause-email|engine|present|src/doc-email.ts|isClauseCommentsUnavailable\(comments\)
1816/clause-routes|engine|present|src/doc.ts|projectClauseEmailCard\(
1816/restore-visits|engine|present|src/worker.ts|partnerApi\.route\("/api/engine", dealFieldRestore\)
```

````sh
engine_base=9a51a442b7fc895676c301cdf7a9059e506d3ed9
engine_root=${ENGINE:-.}
drawing=${DRAWING:-docs/brokerage-knowledge/current-state.md}
expected_ids='BK-1 BK-2 BK-3 BK-4 BK-5 BK-6 BK-7 BK-8 BK-9 BK-10 BK-11 BK-12 BK-13 BK-14 BK-15 BK-16 BK-17 BK-18 BK-1/email-templates BK-2/scope-table BK-3/current-rev BK-3/lesson-rls BK-3/share-delta BK-3/share-kinds BK-6/session-save BK-6/session-kreads BK-6/link-allowlist BK-6/prompt-boundary BK-11/link-retry BK-11/backup-retry BK-13/phase-query BK-13/skill-only BK-14/reply-submit BK-15/workbook-check BK-15/skill-stage 1816/clause-tools 1816/clause-queue 1816/clause-email 1816/clause-routes 1816/restore-visits'
probes=$(awk '
  /^```text$/ { fences++; in_probe=1; next }
  in_probe && /^```$/ { in_probe=0; closes++; next }
  in_probe { print }
  END { if (fences != 1 || closes != 1 || in_probe) exit 1 }
' "$drawing") || { printf '%s\n' 'Expected one closed probe table'; exit 1; }
actual_ids=$(printf '%s\n' "$probes" | cut -d '|' -f1 | paste -sd ' ' -)
if [ -z "$probes" ] || [ "$actual_ids" != "$expected_ids" ]; then
  printf '%s\n' 'Probe IDs missing, duplicated, extra or reordered'
  exit 1
fi

failed=0
count=0
while IFS='|' read -r unit repo expected path pattern; do
  count=$((count + 1))
  case $repo in
    engine) root=$engine_root commit=$engine_base ;;
    *) printf '%s invalid repo %s\n' "$unit" "$repo"; failed=1; continue ;;
  esac
  case $expected in
    present|absent) ;;
    *) printf '%s invalid expectation %s\n' "$unit" "$expected"; failed=1; continue ;;
  esac
  if [ -z "$path" ] || [ -z "$pattern" ] || ! git -C "$root" cat-file -e "$commit:$path"; then
    printf '%s missing probe input or source file %s\n' "$unit" "$path"
    failed=1
    continue
  fi
  if git -C "$root" grep -q -E -e "$pattern" "$commit" -- "$path"; then
    actual=present
  elif [ "$?" -eq 1 ]; then
    actual=absent
  else
    actual=error
  fi
  printf '%s %s (expected %s) %s\n' "$unit" "$actual" "$expected" "$path"
  if [ "$actual" != "$expected" ]; then failed=1; fi
done <<< "$probes"
printf '%s probes ran\n' "$count"
test "$count" -eq 40 && test "$failed" -eq 0
````

### Documented negative controls

Before Gate 1 approval and before dispatching any lane, run all three negative controls against temporary copies via `DRAWING=<tmpfile>` and verify each fails with non-zero exit status:

1. **Inverted expectation:** flip `BK-1|engine|absent|...` to `BK-1|engine|present|...` — must print `BK-1 absent (expected present) schema/next.sql` and exit `1`.
2. **Missing fence:** delete the ` ```text ... ``` ` probe block — must print `Expected one closed probe table` and exit `1` before running any probe.
3. **Dropped row:** remove the `BK-7|...` line while keeping the `text` fence closed — must print `Probe IDs missing, duplicated, extra or reordered` and exit `1`.

## Mounted routes and entry points at the pin

Paths below are mounted in [`src/worker.ts`](https://github.com/DoctorCRE/doctorcre-engine/blob/9a51a442b7fc895676c301cdf7a9059e506d3ed9/src/worker.ts) under `/api/engine` unless marked otherwise.

| Current entry | Input and output evidence at `9a51a442` | Shape the `#1817` build must prove |
| --- | --- | --- |
| `ALL /api/engine/doc/mcp` (`src/doc-mcp.ts`, `src/doc-tool-session.ts`, `src/doc-tools.ts`) | Bearer Mac credential + `Doc-Claim-Id`. Registers `find`, `find_vendors`, `read`, `mail_priorities`, `read_document_text`, `read_mail`, `read_playbook`, `read_guidance`, `propose_save`, `validate_answer`, plus `draft_from_template` on `requirement_email` only and `stage_skill_result` on `client_website`/`compare_lois`. Single `reads <= 4` pool; `withDocTools` persists only when `reads`, `comparison`, or `skill_artifact` changes. | Dual `reads <= 4` + `knowledge_reads <= 4` pools, full `claim_state` persistence in `withDocTools`, `search_knowledge` (max 8 compact cards), `read_knowledge_items` (1–3 full revisions), deal `brokerage_context`, universal `draft_from_template`, `draft_from_file_template`, and Gates 1, 2, 3, 4, and 6. |
| `POST /api/engine/doc/link/claim` and `POST /api/engine/doc/link/result` (`src/doc-link-routes.ts`, `src/doc-queue.ts`, `scripts/doc-link.ts`, `src/doc-backup.ts`) | Requires `Doc-Link-Prompt-Boundary: 3` for chat readiness. `finishDocTurn` validates the answer, inserts `approved`-only `doc_knowledge_revision` rows, and returns JSON `422` only on `DocVisualRefusal`. | Prompt boundary `"4"` with all 5 tools in `docTools`, `doc_knowledge_owner` pinning both `'approved'` and `'reference'` (`lesson`) revisions, Gate 2/3/4/6 enforcement at completion, and 1-shot `422` recovery on `DocAnswerRefusal` in both `doc-link` and `doc-backup`. |
| `POST /api/engine/doc/email-drafts/:id/edit` and `POST /api/engine/doc/email-drafts/:id/approval` (`src/doc-email.ts`) | Signed-in partner saves edits or freezes per-recipient `reply_draft_release` copies. Checks `#1816` `isClauseCommentsUnavailable` and vendor/DNC holds, with no template-slot check. | Keep `#1816` clause checks and marker preservation on `edit`; refuse `409 unfilled_template_slots` with `{ slots, version }` on `approval` when any `[[FILL:` or `[[CHOOSE:` marker remains in `subject` or `body`. |
| `POST /api/engine/reply-drafts/:id/edit` and `POST /api/engine/reply-drafts/:id/submission` (`src/reply-drafts.ts`) | Signed-in mailbox owner edits pending `reply_draft` or submits managed (`delivery_contract: "managed"`) or legacy reply approval. | Preserve `[[FILL:` and `[[CHOOSE:` markers on `edit`; refuse `409 unfilled_template_slots` on both managed and legacy `submission` paths before writing `status = 'approved'` or `reply_draft_release`. |
| `GET /api/engine/doc/turns/:id/skill-artifact/:sha256` and `POST /api/engine/doc/turns/:id/confirmation` (`src/doc-skill-results.ts`, `src/doc-confirmation.ts`) | Serves staged HTML (`website_preview`/`website_publish`) and `.xlsx` (`loi_comparison`) from `doc-skills/{turn}/{sha256}`, and files `loi_comparison` on `compare_lois` sessions. | Serve and file staged `.docx` and `.xlsx` `document_template` artifacts on both deal skill turns and general deal turns with SHA-256 and OpenXML completeness checks, while preserving `[[FILL:`/`[[CHOOSE:` markers on confirmed email/reply drafts. |
| `POST /api/engine/doc/conversations/:id/shares/preview`, `POST .../shares`, `GET /api/engine/doc/shares/:id`, `POST .../continue` (`src/doc.ts`, `schema/next.sql`) | `remember_doc_share_sources` tracks single-step `reads` deltas; `doc_share_visible_turns` allows `deal`, `client`, `lead`, `contact`, and `email` refs only. | Track combined `reads + knowledge_reads` deltas, evaluate recipient-scoped `'knowledge'` and `'knowledge_source'` visibility in `doc_share_visible_turns`, and project `/api/engine/knowledge/<id>/<version>` links in `prepareDocShareTurn`. |
| `GET /api/engine/knowledge`, `GET /api/engine/knowledge/:item/:version`, `POST /api/engine/knowledge/drafts`, `POST /api/engine/knowledge/:item/revisions`, `POST .../decision` (`src/knowledge/review.ts`, `src/knowledge/drafts.ts`) | Partner session reads/writes 9-selector scopes, topics, sources, and revision status transitions via `decide_knowledge_revision`. | Include `gate_on`, `supersedes` / `supersedes_item_ids`, and `scopes.(phase, concept)` without breaking existing callers. |
| Offline owner scripts (`schema/copy-knowledge.sql`, `scripts/load-email-templates.ts`, new `scripts/load-document-templates.ts`, new `scripts/approve-knowledge-batch.ts`) | Owner SQL copies legacy knowledge with SHA-256 guards; `load-email-templates.ts` loads `.emltpl` + `.txt` variants. | Idempotent ontology/supersession/`gate_on` copy in `copy-knowledge.sql`, R2 `company-templates/<sha256>` + `company_document_template` loader, and partner-stamped SHA-256 batch approval via `decide_knowledge_revision`. |

The 18 unit probes and 22 supporting probes match `9a51a442b7fc895676c301cdf7a9059e506d3ed9`. All three negative controls fail as specified.
