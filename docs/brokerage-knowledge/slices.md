# Build slices

Each slice maps 1-to-1 to its GitHub sub-issue under [#1817](https://github.com/DoctorCRE/doctorcre-engine/issues/1817) and implements the named steps in [Flows](flows.md). Every builder dispatch must carry a complete `## Gate 1 Proof` block pointing to the human-approved drawing SHA on an ancestor commit, or immediately return `BLOCKED: Gate 1 unverified`.

## Builder report contract

Every builder reports: branch name, exact commit SHA, drawn step IDs implemented, changed files (excluding generated/lockfile counts per `AGENTS.md`), failing-before and passing-after test proofs, `npm run check` exit status, and any open risk or question.

---

## Slice 1 · [#1818](https://github.com/DoctorCRE/doctorcre-engine/issues/1818) — Store brokerage concepts, synonyms, phase scopes, supersessions, and company document templates

**Lane:** `Lane S` (Schema & Ontology Foundation — runs first from `9a51a442b7fc895676c301cdf7a9059e506d3ed9`).

### Drawn steps

Implement [`BK-1`, `BK-2`, `BK-3`, `BK-4`, and `BK-5`](flows.md#1-thin-postgresql-brokerage-ontology-1818-bk-1bk-5).

### Acceptance and proofs

| Step   | Observable result                                                                                                                                                                                                                                                                                                                                                                                 | Hermetic proof required                                                                                                                                                                                                                                                                                                                            |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BK-1` | All 5 ontology tables enforce slugs, role/kind enums, `r2_key = 'company-templates/' \|\| sha256`, zero scope columns on `knowledge_concept_link`, acyclic/same-privacy `knowledge_supersession`, stamps, forced RLS, and `change` exclusion.                                                                                                                                                     | Reject invalid slugs, invalid `company_document_template.role`/extension mismatch, multi-target or mismatched `enforcement` on `knowledge_concept_link`, self/cyclic/cross-partner-private `knowledge_supersession`, and verify zero rows leak through `change` or `next_partner.change`.                                                          |
| `BK-2` | `knowledge_scope` accepts `phase` (excluding `dead`) and `concept`; `knowledge_revision` enforces and seals `gate_on` (`company_rule` only) and maintains weighted `search_vector` + GIN/trgm indexes; Knowledge review and drafts round-trip `gate_on`, `supersedes`, and `phase`/`concept` scopes.                                                                                              | Exercise `phase`-only and `concept`-only scopes, client merge coalescing with `(phase, concept)`, `gate_on` rejection on non-`company_rule` or sealed `'proposed'` revisions, `search_vector` title-over-notes rank, and `GET/POST /knowledge*` round-trip.                                                                                        |
| `BK-3` | `live_knowledge_revision` hides items superseded by a live accessible revision and restores them if the superseding item retires, expires, or has future `effective_on`; `doc_knowledge_owner` accepts `'approved'` and `'reference'` only; `remember_doc_share_sources` and `doc_share_visible_turns` preserve recipient-visible knowledge turns and withhold private/inaccessible-source turns. | Approve v1 item A, approve superseding item B -> A absent from `live_knowledge_revision`; retire B -> A returns. Insert `'reference'` lesson into `doc_knowledge_revision` (passes) and `'draft'`/`'proposed'`/`'retired'` (rejected). Test multi-pool share delta and recipient visibility for shared vs private-mailbox-sourced knowledge turns. |
| `BK-4` | `deal_active_concepts(deal_id)` derives `competing_leverage`, `cash_deal_cya`, `renewal_posture`, `de_novo_startup`, and data-driven `posture` synonym matches (`client_brand`, `how_found_detail`, `introduction`, `deal_party`).                                                                                                                                                                | Seed synthetic deals covering 1 vs 2 active property options, accepted/rejected/withdrawn offers, purchase with/without lender, renewal reason vs `renews_lease_id`, start-up reason vs client `practice_stage`, and synonym matches for `Example Partner Program`.                                                                                |
| `BK-5` | `schema/add-brokerage-ontology.sql` is idempotent and drift-free; catalog rewind, privilege audit, Kysely types, and DB drawings are clean.                                                                                                                                                                                                                                                       | Pass `npm run schema:drift`, `npm run test:migration`, `engine/ontology/catalog.test.ts`, `engine/next-database.test.ts`, and `npm run check`.                                                                                                                                                                                                     |

### Files

- `schema/next.sql`, `schema/add-brokerage-ontology.sql`, `schema/add-doc-shared-chats.sql`
- `engine/ontology/catalog.test.ts`, `engine/next-database.test.ts`, `engine/next-database.d.ts`
- `engine/knowledge/schema.test.ts`, `engine/knowledge/review.ts`, `engine/knowledge/review.test.ts`, `engine/knowledge/drafts.ts`
- `docs/database/*`, `docs/knowledge/tables.md`

### Depends on

Approved `#1817` drawing commit on `9a51a442b7fc895676c301cdf7a9059e506d3ed9`.

### Non-goals

MCP tool registration, enforcement gates, email/file template drafting, and offline inventory import.

---

## Slice 2 · [#1819](https://github.com/DoctorCRE/doctorcre-engine/issues/1819) — Search brokerage knowledge by keyword and deal posture with compact cards and recency precedence

**Lane:** `Lane A` (Retrieval, Gates & Recovery — starts from completed `#1818` commit `H_1818`).

### Drawn steps

Implement [`BK-6` (dual pools + `withDocTools` persistence), `BK-7`, and `BK-8`](flows.md#2-dual-read-pools-and-two-step-knowledge-retrieval-1819-bk-6bk-8).

### Acceptance and proofs

| Step   | Observable result                                                                                                                                                                                                                                                                                                                                                        | Hermetic proof required                                                                                                                                                                                                                                                                                                                                                   |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BK-6` | Business-record reads (`reads <= 4`) and knowledge/template calls (`knowledge_reads <= 4`) are tracked independently; existing claims without `knowledge_reads` default to `0`; `withDocTools` persists `claim_state` when only `knowledge_reads` / `sources` change.                                                                                                    | Spend all 4 `reads` on records and still complete 4 `knowledge_reads` (and vice versa); fail the 5th `knowledge_reads` call with `"Doc knowledge read limit exceeded"`; exercise HTTP `/api/engine/doc/mcp` where `read_knowledge_items` runs without a record read and prove `doc_turn.claim_state.sources` persists for `finishDocTurn`.                                |
| `BK-7` | `search_knowledge` expands query synonyms (`pg_trgm` + exact) and `deal_active_concepts(deal_id)`, excludes superseded items via `live_knowledge_revision`, ranks candidates across all 4 tiers with recency-wins (`recency_winner`, `newer_peer`), extracts `##` `headings[]` and `ts_headline` `snippet`, caps at 8 cards, and leaves `claim_state.sources` untouched. | Seed >8 matching items across Tier 1 (`partner_override`), Tier 2 (`current_carr_standard`, two non-superseded peers + one superseded item), Tier 3 (`lender_term` + stale item), and Tier 4 (`lesson`). Verify exact 8-card order, `recency_winner`/`newer_peer` annotation, posture expansion on `Example Dental`, and `Object.keys(claim_state.sources).length === 0`. |
| `BK-8` | `read_knowledge_items` loads 1–3 live approved or `'reference'` lesson items, assigns `dated_lender_snapshot` / `historical_lesson` / `stale_approved_knowledge` / `approved_knowledge` labels, registers `knowledge:<id>:<version>` and accessible `knowledge_source:<id>` keys, and projects `/api/engine/knowledge/<id>/<version>` in `prepareDocShareTurn`.          | Read 3 items (live rule, lender term, reference lesson) + 1 retired/private item in a separate call -> verify `unavailable_ids`, `doc_knowledge_revision` pin insertion for both approved and reference rows, and shared-chat preview/read retention.                                                                                                                     |

### Files

- `engine/doc-knowledge.ts`, `engine/doc-tool-session.ts`, `engine/doc-reads.ts`, `engine/doc-tools.ts`, `engine/doc-queue.ts`
- `engine/doc-mcp-workflows.test.ts` (or dedicated `engine/doc-knowledge-search.test.ts`)
- `docs/knowledge/reads.md`

### Depends on

Slice 1 (`#1818`).

### Non-goals

Blocking `propose_save` or `validate_answer` on mandatory rules, templates, or dated caveats (Slice 3 `#1820`).

---

## Slice 3 · [#1820](https://github.com/DoctorCRE/doctorcre-engine/issues/1820) — Enforce mandatory brokerage rules and dated snapshot caveats in Doc turns

**Lane:** `Lane A` (runs sequentially on `Lane A` immediately after `#1819`).

### Drawn steps

Implement [`BK-6` (Mac allowlist + prompt boundary `"4"`), `BK-9`, `BK-10`, `BK-11`, and `BK-12`](flows.md#3-six-mechanical-no-bypass-gates-1820--1821-bk-9bk-14).

### Acceptance and proofs

| Step    | Observable result                                                                                                                                                                                                                                                                                                                                               | Hermetic proof required                                                                                                                                                                                                                                                                                                                          |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `BK-9`  | Citing an unread knowledge item or knowledge source in `answer.sources` or `visuals` after `search_knowledge` fails with `422 unread_knowledge_citation` (`missing_keys`), while unread non-knowledge refs still throw `"Doc cited an unread record"`.                                                                                                          | Run `search_knowledge` without `read_knowledge_items` and submit `validate_answer` / `finishDocTurn` citing the card's `item_id:version` -> assert `422 unread_knowledge_citation`.                                                                                                                                                              |
| `BK-10` | `read("deal:<id>")` returns compact uncitable `brokerage_context`; `propose_save`, `validate_answer`, and `finishDocTurn` refuse `422 mandatory_rules_unread` until all matching `gate_on` / `mandatory_read` `company_rule` items are in `claim_state.sources`.                                                                                                | Read a deal with active `competing_leverage` and a `company_rule` (`gate_on = '{email_draft,deal_save}'`): verify `brokerage_context` lists the rule, `propose_save` refuses `422 mandatory_rules_unread` (consuming 0 read slots), direct `finishDocTurn` with `proposal` also refuses `422`, and calling `read_knowledge_items` unblocks both. |
| `BK-11` | Concept-matched `'advisory'` `company_rule` items refuse unread answers (`422 mandatory_advisory_rules_unread`), plain factual lookups pass with 0 extra reads / 0 false positives, and `scripts/doc-link.ts` + `engine/doc-backup.ts` perform a 1-shot `422` correction pass on `DocAnswerRefusal` and unlock the 5 tools under `docLinkPromptBoundary = "4"`. | Prove plain deal owner/phase lookup passes with 0 knowledge reads; prove an advisory question triggers `422 mandatory_advisory_rules_unread`, recovers in 1 shot in both `runDocLink` and `dispatchDocBackup` by calling `read_knowledge_items` on the same `claim_id`, and settles as `failed` if the retry still violates the gate.            |
| `BK-12` | Citing `dated_lender_snapshot` or `stale_approved_knowledge` without both the snapshot/checked date and live-verification caveat wording refuses `422 dated_snapshot_requires_caveat`; passing answers carry structured `caveats` badges.                                                                                                                       | Cite a `lender_term` (`observed_on: 2026-10-15`) without date -> `422`; with date but no verify-live-terms caveat -> `422`; with both -> `200`/`204` and saved `answer.caveats` badge.                                                                                                                                                           |

### Files

- `engine/doc-knowledge-gates.ts`, `engine/doc-knowledge-gates.test.ts`
- `engine/doc-reads.ts`, `engine/doc-tools.ts`, `engine/doc-queue.ts`, `engine/doc-link-routes.ts`, `engine/doc-backup.ts`, `engine/doc-backup.test.ts`
- `scripts/doc-link.ts`, `scripts/doc-link-backends.ts`, `engine/doc-link.test.ts`, `engine/doc-prompt.ts`

### Depends on

Slice 2 (`#1819`).

### Non-goals

QuickPart variant/slot drafting (`#1821`) and `.docx`/`.xlsx` binary template population (`#1822`).

---

## Slice 4 · [#1821](https://github.com/DoctorCRE/doctorcre-engine/issues/1821) — Draft stage emails from company QuickParts with custom context and unfilled-slot protection

**Lane:** `Lane B` (QuickPart Email Templates & Mailbox Fence — starts in parallel with `Lane A` from `H_1818`; shared `engine/doc-tools.ts` hook wired at Integration).

### Drawn steps

Implement [`BK-13` and `BK-14`](flows.md#bk-13--gate-4--mandatory-quickpart-gate-and-universal-draft_from_template).

### Acceptance and proofs

| Step    | Observable result                                                                                                                                                                                                                                                                                                                                                                                                                         | Hermetic proof required                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BK-13` | `draftFromTemplate` resolves `event is null` phase triggers without colliding on `negotiation` or `closing`, binds pre-assignment `vendor_party_id` facts, applies `resolved_choices` (validating exact template options) and `custom_blocks` (`after_opening`, `before_signoff`, `ps`), runs across deal/vendor/reply contexts, and `checkMandatoryEmailTemplate` enforces `422 template_required` and `422 template_variant_undecided`. | Exercise `negotiation` (`rfp_loi` picked over `financials`) and `closing` (`closing_documents` picked over `lease_execution`); bind an unassigned vendor via `vendor_party_id`; resolve one `[[CHOOSE: ...]]` option and reject an invented choice; insert all 3 `custom_blocks`; verify `template_required` and `template_variant_undecided` refusals.                                                                                                        |
| `BK-14` | `[[FILL: ...]]` and `[[CHOOSE: ...]]` survive `propose_save`, `save_plan` `requirement_email`, `reply_draft`, `reply_revision`, and `edit` routes verbatim; `POST /api/engine/doc/email-drafts/:id/approval` and both managed and legacy `POST /api/engine/reply-drafts/:id/submission` paths refuse `409 unfilled_template_slots` while `#1816` clause-comment availability checks still hold.                                           | Save and edit both a `doc_email_draft` and a `reply_draft` containing `[[FILL: Allowance]]` and `[[CHOOSE: 5 years \| 10 years]]` (succeeds); attempt approval on `doc_email_draft`, managed `reply_draft`, and non-managed `reply_draft` (all refuse `409 unfilled_template_slots` with exact `slots` list and 0 `reply_draft_release` rows); fill markers and approve (succeeds); verify `#1816` unavailable-clause draft still refuses `409 draft_changed`. |

### Files

- `engine/email-templates/template.ts`, `engine/email-templates/draft.ts`, `engine/email-templates/templates.test.ts`
- `engine/doc-email.ts`, `engine/doc-email.test.ts`
- `engine/reply-drafts.ts`, `engine/reply-drafts.test.ts`
- `engine/doc-record-save.ts`, `engine/doc-confirmation.ts`
- Integration-serialized hook in `engine/doc-tools.ts` (`registerTemplateDraft` universal registration + Gate 4 call in `propose_save` / `validateDocAnswer`)

### Depends on

Slice 1 (`#1818`).

### Non-goals

Changing Outlook transport schemas or building new-mail UI outside existing draft cards.

---

## Slice 5 · [#1822](https://github.com/DoctorCRE/doctorcre-engine/issues/1822) — Fill company Word and Excel templates from deal facts inside the engine

**Lane:** `Lane C` (File Templates & Offline Import — starts in parallel with `Lane A` and `Lane B` from `H_1818`; shared `engine/doc-tools.ts` / `engine/doc-confirmation.ts` hook wired at Integration).

### Drawn steps

Implement [`BK-15`](flows.md#4-worker-native-docxxlsx-template-population-1822-bk-15).

### Acceptance and proofs

| Step    | Observable result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Hermetic proof required                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BK-15` | `loadDocumentTemplates` validates `.docx`/`.xlsx` files, uploads bytes to `company-templates/<sha256>`, and upserts `company_document_template`. `draftFromFileTemplate` verifies Gate 2 (`422 mandatory_rules_unread`), checks R2 SHA-256, refuses `.xlsx` formula overwrites (`422 formula_cell_protected`), sets `<calcPr fullCalcOnLoad="1"/>`, populates `.docx` split runs while keeping missing `[[FILL: ...]]` runs in red (`C00000`) and injecting `clause_library` blocks, stages output to `doc-skills/{turn}/{sha256}`, serves downloads, and files into Deal Documents on confirmation. | Build synthetic `.xlsx` (with `<f>SUM(B4:B9)</f>` in `B10`) and `.docx` (with split `<w:r>` `[[FILL: ...]]` and `[[CLAUSE: ...]]` runs) in memory: prove `loadDocumentTemplates` rejects corrupt archives and stores valid ones; prove writing `B10` refuses `422 formula_cell_protected`; prove writing `B4:B9` preserves `<f>`, sets `fullCalcOnLoad="1"`, and passes `isCompleteWorkbook`; prove `.docx` fills known deal facts, keeps unfilled `[[FILL: ...]]` in red `<w:color w:val="C00000"/>`, injects mandatory clause text, passes `isCompleteWordDocument`, downloads via `openDocSkillArtifact`, and files via `fileDocTemplateArtifact`. |

### Files

- `engine/doc-workbook.ts`, `engine/doc-workbook.test.ts`
- `engine/doc-file-templates.ts`, `engine/doc-file-templates.test.ts`
- `engine/doc-skill-results.ts`
- `scripts/load-document-templates.ts`, `engine/load-document-templates.test.ts`
- Integration-serialized hooks in `engine/doc-tools.ts` (`draft_from_file_template` tool + `document_template` artifact check) and `engine/doc-confirmation.ts` (`document_template` filing branch)

### Depends on

Slice 1 (`#1818`). Checking `AGENTS.md` § "Choosing how to do something" items 1–3: Cloudflare R2 + Workers runtime + existing `saxes` package (`package.json`) cover all OpenXML parsing and ZIP repacking with zero new dependencies; `scripts/load-document-templates.ts` covers the repeatable offline R2/DB registration step.

### Non-goals

Committing `.docx`/`.xlsx` binaries to Git, running LibreOffice or shell tools on Mac Doc Link, or recalculating spreadsheet formulas in JavaScript.

---

## Slice 6 · [#1823](https://github.com/DoctorCRE/doctorcre-engine/issues/1823) — Load brokerage concept bindings and batch-approve reviewed knowledge inventories

**Lane:** `Lane C` (runs sequentially on `Lane C` immediately after `#1822` frees its builder slot).

### Drawn steps

Implement [`BK-16` and `BK-17`](flows.md#5-offline-ontology-import-and-partner-batch-approval-1823-bk-16bk-17).

### Acceptance and proofs

| Step    | Observable result                                                                                                                                                                                                                                                                                                                             | Hermetic proof required                                                                                                                                                                                                                                                                                                          |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BK-16` | `schema/copy-knowledge.sql` idempotently loads `knowledge_concept`, `knowledge_concept_synonym`, `knowledge_concept_link`, `knowledge_supersession`, `knowledge_scope.(phase, concept)`, and `knowledge_revision.gate_on` while preserving SHA-256 `source_fingerprint` and `copy_fingerprint` reconciliation guards.                         | Run `copy-knowledge.sql` twice on synthetic ontology + split destinations + supersession chain + `gate_on` rules -> second run mutates 0 rows with identical IDs and counts; mutate `source_record` under an existing `source_key` -> aborts with `check_violation` leaving prior rows and partner edits intact.                 |
| `BK-17` | `approveKnowledgeBatch` (`scripts/approve-knowledge-batch.ts`) verifies exact canonical SHA-256 digests against stored revisions, rejects non-partners, jobs, or tampered revisions atomically, transitions `draft`/`proposed` items via `decide_knowledge_revision` under the approving partner's `app_user` ID, and is idempotent on rerun. | Approve a mixed batch of `draft` rules, `proposed` lender terms, and `draft` lessons (`reference`): verify tamper failure rolls back whole batch, non-partner/job identity fails, valid run stamps `approved_by_user_id = partner.id` and `save_receipt`s, and immediate rerun reports `already_decided` with 0 extra mutations. |

### Files

- `schema/copy-knowledge.sql`
- `scripts/approve-knowledge-batch.ts`
- `engine/knowledge/copy-and-approve.test.ts`
- `docs/knowledge/import.md`

### Depends on

Slice 1 (`#1818`). Checking `AGENTS.md` § "Choosing how to do something" items 1–3: PostgreSQL `decide_knowledge_revision` enforces transition and partner invariants; `scripts/approve-knowledge-batch.ts` runs the repeatable digest-verified batch step.

### Non-goals

Automatic job-driven approval of knowledge without a partner's `app_user` identity.

---

## Reserved v2 follow-up · [#1824](https://github.com/DoctorCRE/doctorcre-engine/issues/1824) — Doc proposes new or updated brokerage knowledge for partner approval

**Status:** Reserved (`BK-18`) — **do not dispatch or implement in `#1817`**. Ships as its own follow-up after `#1817` merges and passes staging verification.
