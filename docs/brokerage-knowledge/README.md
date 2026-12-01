# Brokerage knowledge, rule gates, and company templates

This target drawing specifies Project Batch [#1817](https://github.com/DoctorCRE/doctorcre-engine/issues/1817) (*Doc searches, follows, and drafts from brokerage knowledge and company templates*). It covers six v1 build slices ([#1818](https://github.com/DoctorCRE/doctorcre-engine/issues/1818)–[#1823](https://github.com/DoctorCRE/doctorcre-engine/issues/1823), steps `BK-1`–`BK-17`) and reserves the v2 in-chat knowledge drafting follow-up ([#1824](https://github.com/DoctorCRE/doctorcre-engine/issues/1824), step `BK-18`) without building it in `#1817`.

Ask Doc searches brokerage playbooks, company rules, rules of thumb, market observations, dated lender snapshots, and sealed lessons in two steps, enforces applicable compliance rules and company templates mechanically before saving or answering, populates Word and Excel templates inside the Worker, and blocks mailbox approval whenever unfilled template markers remain.

| Page | What it covers |
| --- | --- |
| [Blueprint HTML](index.html) | Preserved standalone Foreman-style HTML blueprint with pan/zoom Mermaid ELK statechart SVGs (`views/*.mmd`, `views/*.svg`) |
| [Flows](flows.md) | Drawn steps `BK-1`–`BK-18`, inputs, outputs, typed saved fields, error codes, shared state, and access boundaries |
| [Current state](current-state.md) | Pinned engine base `9a51a442`, keep-or-drop reconciliation, `#1816` preservation, executable 40-probe inventory, 3 negative controls, and mounted routes |
| [Slices](slices.md) | Build slices `#1818`–`#1823` (plus reserved `#1824`), drawn step IDs, file scope, dependencies, and acceptance proofs |
| [Lanes](lanes.md) | Parallel build lanes under the 3-builder cap, exclusive write ownership, serialized shared files, and integration order |
| [Questions](questions.md) | Open owner decisions (none open; all `#1817` choices are settled) |
| [Decisions](decisions.md) | Settled owner rulings and code-reconciled invariants carried into this drawing |
| [Glossary](glossary.md) | Domain terms and schema/API nouns introduced or reused in this batch |
| [Verification](verification.md) | Drawing probe + negative-control checks, cohesive synthetic scenario (`BK-1`–`BK-17`), and integrated response/contract projection assertions |

## Scope and system boundaries

- **Engine-only batch (`DoctorCRE/doctorcre-engine`).** All six v1 slices ship in the engine Worker, PostgreSQL `next` schema, Mac Doc Link allowlist/runner, and owner offline import/approval scripts, reconciled against pinned `origin/main` commit `9a51a442b7fc895676c301cdf7a9059e506d3ed9` (which includes `#1816`: clause comments, scalar deal restore, and per-partner record visit history).
- **Thin PostgreSQL ontology only.** Every concept, synonym, supersession edge, posture derivation, full-text rank, trigram alias match, and rule gate runs in PostgreSQL (`next` tables, constraints, `tsvector`, `pg_trgm`, RLS, and deterministic SQL functions) and TypeScript in `src/`. No GraphDB, vector database, external search service, or new npm package is added.
- **Public repository and template storage boundary.** Code, SQL, tests, issues, pull requests, and documentation never contain real client names, contacts, deals, addresses, emails, phone numbers, real vendor/lender/partner firm names, or internal training prose. All firm- and program-specific triggers enter the database privately as rows in `knowledge_concept` and `knowledge_concept_synonym`. Binary `.docx` and `.xlsx` company templates live exclusively in Cloudflare R2 (`DEAL_DOCUMENTS` bucket) under `company-templates/<sha256>` and are never committed to Git.
- **Present-tense companions.** [System](../system.md), [Ask Doc](../screens/doc.md), [Knowledge store](../knowledge/README.md), [Knowledge tables](../knowledge/tables.md), [Knowledge reads](../knowledge/reads.md), and [Knowledge import](../knowledge/import.md) remain the present-tense references until the integrated batch updates them in the same pull request.
