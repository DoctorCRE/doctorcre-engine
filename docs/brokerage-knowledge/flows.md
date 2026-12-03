# Flows, schemas, and enforcement contracts

The `BK-1`–`BK-18` step IDs key the [base reconciliation](current-state.md), [slice specifications](slices.md), [lane plan](lanes.md), and [verification trace](verification.md). Every step below uses made-up examples only.

## Architecture overview

```mermaid
flowchart TD
    P["Partner in Ask Doc"] --> C["Doc turn claim: reads <= 4, knowledge_reads <= 4"]
    C --> RD["read(deal): facts + brokerage_context (uncitable metadata)"]
    RD --> DAC["SQL deal_active_concepts + live_knowledge_revision"]
    C --> SK["search_knowledge: synonym + posture expansion, max 8 cards"]
    DAC --> SK
    SK -. "Gate 1: uncitable" .-> RKI["read_knowledge_items: max 3 full revisions"]
    RKI --> SRC["claim_state.sources + withDocTools save + doc_knowledge_revision"]
    DAC --> G2["Gate 2: mandatory_rules_unread (422)"]
    DAC --> G3["Gate 3: mandatory_advisory_rules_unread (422 1-shot)"]
    DAC --> G4["Gate 4: template_required / template_variant_undecided (422)"]
    G4 --> DFT["draft_from_template: QuickPart + custom_blocks + resolved_choices"]
    DFT --> G5["Gate 5: preserve [[FILL]] / [[CHOOSE]]; 409 unfilled_template_slots on approve"]
    G2 --> FT["draft_from_file_template: R2 .docx/.xlsx -> doc-skills/turn/sha256"]
    SRC --> G6["Gate 6: dated_snapshot_requires_caveat (422 1-shot) + caveats badge"]
```

## Drawn step index (`BK-1`–`BK-18`)

| ID      | Issue   | Summary                                                                                                                                                  | Primary touchpoints                                                                                                                                                                |
| ------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BK-1`  | `#1818` | Five thin PostgreSQL brokerage ontology tables with checks, FKs, trigram indexes, stamps, RLS, and `change` exclusion                                    | `schema/next.sql`, `schema/add-brokerage-ontology.sql`                                                                                                                             |
| `BK-2`  | `#1818` | `knowledge_scope.(phase, concept)` and `knowledge_revision.(gate_on, search_vector)` extensions + partner Knowledge review/draft parity                  | `schema/next.sql`, `engine/knowledge/review.ts`, `engine/knowledge/drafts.ts`                                                                                                      |
| `BK-3`  | `#1818` | `live_knowledge_revision(uuid, date)`, `doc_knowledge_owner` `'reference'` lesson RLS, and shared-chat knowledge source visibility                       | `schema/next.sql`, `schema/add-doc-shared-chats.sql`                                                                                                                               |
| `BK-4`  | `#1818` | Deterministic SQL `deal_active_concepts(uuid)` deriving structural postures and data-driven synonym postures                                             | `schema/next.sql`                                                                                                                                                                  |
| `BK-5`  | `#1818` | Idempotent migration, `catalog.test.ts` rewind, `next-database.test.ts` grant audit, Kysely types, and DB drawings                                       | `schema/add-brokerage-ontology.sql`, `engine/ontology/catalog.test.ts`, `engine/next-database.test.ts`, `engine/next-database.d.ts`, `docs/database/`                              |
| `BK-6`  | `#1819` | Dual `4 + 4` read-slot pools (`reads`, `knowledge_reads`), `withDocTools` persistence fix, Mac allowlist, and prompt boundary `"4"`                      | `engine/doc-tools.ts`, `engine/doc-queue.ts`, `engine/doc-tool-session.ts`, `scripts/doc-link-backends.ts`, `engine/doc-prompt.ts`                                                 |
| `BK-7`  | `#1819` | Synonym- and posture-expanded `search_knowledge` returning at most 8 compact cards with 4-tier recency-wins precedence                                   | `engine/doc-knowledge.ts`, `engine/doc-tools.ts`                                                                                                                                   |
| `BK-8`  | `#1819` | `read_knowledge_items` (1–3 IDs), evidence registration, `dated_lender_snapshot` / `historical_lesson` labels, and `prepareDocShareTurn` knowledge links | `engine/doc-knowledge.ts`, `engine/doc-reads.ts`, `engine/doc-tools.ts`                                                                                                            |
| `BK-9`  | `#1820` | **Gate 1**: No skim-citing (`422 unread_knowledge_citation` when citing unread knowledge)                                                                | `engine/doc-knowledge-gates.ts`, `engine/doc-tools.ts`                                                                                                                             |
| `BK-10` | `#1820` | **Gate 2**: Deal `brokerage_context` on `read(deal)` + action-scoped mandatory rules (`422 mandatory_rules_unread`)                                      | `engine/doc-reads.ts`, `engine/doc-knowledge-gates.ts`, `engine/doc-tools.ts`, `engine/doc-queue.ts`                                                                               |
| `BK-11` | `#1820` | **Gate 3**: Concept-matched advisory compliance fence (`422 mandatory_advisory_rules_unread`) + 1-shot `DocAnswerRefusal` recovery loop                  | `engine/doc-knowledge-gates.ts`, `engine/doc-tools.ts`, `engine/doc-queue.ts`, `engine/doc-link-routes.ts`, `scripts/doc-link.ts`, `engine/doc-backup.ts`                          |
| `BK-12` | `#1820` | **Gate 6**: Dated lender snapshot and stale knowledge caveat check (`422 dated_snapshot_requires_caveat`) + structured `caveats` badge                   | `engine/doc-knowledge-gates.ts`, `engine/doc-tools.ts`                                                                                                                             |
| `BK-13` | `#1821` | **Gate 4**: Mandatory QuickPart gate (`422 template_required` / `422 template_variant_undecided`) + universal `draft_from_template`                      | `engine/email-templates/draft.ts`, `engine/email-templates/template.ts`, `engine/doc-tools.ts`, `engine/doc-queue.ts`                                                              |
| `BK-14` | `#1821` | **Gate 5**: Verbatim `[[FILL: ...]]` / `[[CHOOSE: ...]]` preservation + `409 unfilled_template_slots` fence on email and reply approval                  | `engine/email-templates/template.ts`, `engine/doc-email.ts`, `engine/reply-drafts.ts`, `engine/doc-record-save.ts`, `engine/doc-confirmation.ts`                                   |
| `BK-15` | `#1822` | Worker-native `.docx`/`.xlsx` template population (`422 formula_cell_protected`, `fullCalcOnLoad`, red `[[FILL]]`, clause injection) + R2 loader         | `engine/doc-workbook.ts`, `engine/doc-file-templates.ts`, `engine/doc-skill-results.ts`, `engine/doc-tools.ts`, `engine/doc-confirmation.ts`, `scripts/load-document-templates.ts` |
| `BK-16` | `#1823` | Idempotent offline ontology, scope, supersession, and `gate_on` import in `schema/copy-knowledge.sql`                                                    | `schema/copy-knowledge.sql`, `docs/knowledge/import.md`                                                                                                                            |
| `BK-17` | `#1823` | Partner-stamped, SHA-256 fingerprint-verified batch approval CLI and library (`scripts/approve-knowledge-batch.ts`)                                      | `scripts/approve-knowledge-batch.ts`                                                                                                                                               |
| `BK-18` | `#1824` | v2 reservation only: in-chat `propose_save(kind: "knowledge_draft")` card with **Save draft for review** and **Approve live now**                        | Deferred to `#1824` (not built in `#1817`)                                                                                                                                         |

---

## 1. Thin PostgreSQL brokerage ontology (`#1818`, `BK-1`–`BK-5`)

### `BK-1` · Ontology, template catalog, concept link, and supersession tables

Create five tables in `next` (`schema/next.sql` and `schema/add-brokerage-ontology.sql`). Ensure `pg_trgm` is installed in `public` (already present in `schema/next.sql`).

1. **`knowledge_concept`**
   - `slug text primary key check (slug ~ '^[a-z][a-z0-9_]*$')`
   - `label text not null unique check (btrim(label) = label and label <> '')`
   - `definition text not null check (definition ~ '\S')`
   - `kind text not null check (kind in ('term', 'posture', 'clause', 'calculation', 'document_type'))`
   - Seed the four built-in structural `posture` rows idempotently (`on conflict (slug) do nothing`):
     - `('competing_leverage', 'Competing leverage', 'Two or more active property options give negotiating leverage across landlords or sellers.', 'posture')`
     - `('cash_deal_cya', 'Cash purchase protection', 'Purchase transaction with no financing lender recorded on the deal.', 'posture')`
     - `('renewal_posture', 'Lease renewal posture', 'Renewal deal or deal linked to an existing lease being renewed.', 'posture')`
     - `('de_novo_startup', 'De novo start-up', 'First-location or start-up practice transaction.', 'posture')`

2. **`knowledge_concept_synonym`**
   - `alias text primary key check (alias = lower(btrim(alias)) and alias <> '')`
   - `concept text not null references knowledge_concept (slug)`
   - Indexes: `knowledge_concept_synonym_concept on knowledge_concept_synonym (concept)` and `knowledge_concept_synonym_trgm on knowledge_concept_synonym using gin (alias public.gin_trgm_ops)`.

3. **`company_document_template`**
   - `key text primary key check (key ~ '^[a-z][a-z0-9_]*$')`
   - `name text not null check (btrim(name) = name and name <> '')`
   - `file_name text not null check (file_name ~ '^[^/\\]+\.(docx|xlsx)$')`
   - `format text not null check (format in ('docx', 'xlsx') and right(file_name, length(format) + 1) = '.' || format)`
   - `role text not null check (role in ('loi', 'rfp', 'comparison_grid', 'financial_model', 'checklist', 'clause_library', 'letter', 'agreement', 'intake', 'other'))`
   - `r2_key text not null check (r2_key = 'company-templates/' || sha256)`
   - `sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$')`
   - `bytes integer not null check (bytes > 0)`
   - `phase text references phase (slug) check (phase in ('pending', 'research', 'site_selection', 'negotiation', 'legal', 'due_diligence', 'closing', 'closed'))`
   - `deal_kind text references deal_kind (slug)`
   - `todo_key text references todo (key)`
   - `schema_spec jsonb not null default '{}'::jsonb check (jsonb_typeof(schema_spec) = 'object')`
   - `retired_on date check (isfinite(retired_on))`

4. **`knowledge_concept_link`**
   - `id uuid primary key default gen_random_uuid()`
   - `concept text not null references knowledge_concept (slug)`
   - `knowledge_item_id uuid references knowledge_item (id)`
   - `email_template_key text references email_template (key)`
   - `document_template_key text references company_document_template (key)`
   - `enforcement text not null check (enforcement in ('advisory', 'mandatory_read', 'mandatory_template'))`
   - Constraints:
     - `knowledge_concept_link_one_target`: `check (num_nonnulls(knowledge_item_id, email_template_key, document_template_key) = 1)`
     - `knowledge_concept_link_enforcement_target`: `check ((enforcement <> 'mandatory_read' or knowledge_item_id is not null) and (enforcement <> 'mandatory_template' or knowledge_item_id is null))`
     - `knowledge_concept_link_unique`: `unique nulls not distinct (concept, knowledge_item_id, email_template_key, document_template_key)`
   - Indexes on non-null foreign keys (`concept`, `knowledge_item_id`, `email_template_key`, `document_template_key`). Zero scope columns exist on this table ([D-BK-03](decisions.md)).

5. **`knowledge_supersession`**
   - `item_id uuid not null`, `version integer not null`, `supersedes_item_id uuid not null references knowledge_item (id)`
   - `primary key (item_id, version, supersedes_item_id)`
   - `foreign key (item_id, version) references knowledge_revision (item_id, version)`
   - `check (item_id <> supersedes_item_id)`
   - Index: `knowledge_supersession_superseded on knowledge_supersession (supersedes_item_id)`.
   - Attach `guard_knowledge_child` (`before insert or update or delete`) so supersession rows are editable only on the current `'draft'` revision under the parent `knowledge_item` row lock.
   - Add `guard_knowledge_supersession()` (`before insert or update`, `security definer`):
     - Locks both `item_id` and `supersedes_item_id` in UUID order (`order by id for key share` / `for update` on `item_id`) to prevent concurrent cycle insertion.
     - Rejects cross-privacy supersession: if `supersedes_item.private_to_user_id` is non-null and distinct from `owning_item.private_to_user_id` (or if a private item attempts to supersede a shared item, or vice versa across partners), raises `check_violation`.
     - Supersession writes support `READ COMMITTED` and `SERIALIZABLE`. The cycle check rejects `REPEATABLE READ` with SQLSTATE `40001` because the transaction snapshot can predate a concurrent edge.
     - Rejects cycles: walks `with recursive reach(id) as (select new.supersedes_item_id union select s.supersedes_item_id from reach r join knowledge_supersession s on s.item_id = r.id)` and raises `check_violation` (`'Knowledge supersession cannot form a cycle'`) if `new.item_id` is reachable.

**Stamps, RLS, grants, and history protection across all five tables:**

- Add the standard four change-stamp columns (`changed_by_user_id`, `changed_by_job`, `changed_for_user_id`, `changed_at`), `stamp_change`, and `record_change` to all five tables.
- `enable row level security` and `force row level security` on all five tables, with owner policy `knowledge_owner` (`using (true) with check (true)` to table owner).
- Partner read policies (`for select to engine, engine_reader`):
  - `knowledge_concept`, `knowledge_concept_synonym`, `company_document_template`: `knowledge_partner() is not null`.
  - `knowledge_concept_link`: `knowledge_partner() is not null and (knowledge_item_id is null or exists (select from knowledge_item i where i.id = knowledge_item_id))`.
  - `knowledge_supersession`: `knowledge_partner() is not null and exists (select from knowledge_item i where i.id = item_id) and exists (select from knowledge_item s where s.id = supersedes_item_id)`.
- Engine write grants:
  - `knowledge_concept`, `knowledge_concept_synonym`, `company_document_template`: owner/loader-populated (no `insert`/`update`/`delete` to `engine`; `select` to `engine, engine_reader`), matching `email_template` and `knowledge_topic`.
  - `knowledge_concept_link`: owner/copy-populated (`select` to `engine, engine_reader`; no `insert`/`update`/`delete` to `engine` in v1).
  - `knowledge_supersession`: `select` to `engine, engine_reader`; `insert (item_id, version, supersedes_item_id)` and `delete` to `engine` with RLS check requiring `knowledge_partner() is not null` and accessible `item_id` and `supersedes_item_id` (draft-guarded by `guard_knowledge_child`), so partner Knowledge drafts can maintain supersession links.
- Exclude all five table names from `change` in both `exclude_knowledge_change` and `protect_knowledge_history()`.

### `BK-2` · Scope and revision search/gating extensions

1. **`knowledge_scope` extensions**
   - Add `phase text references phase (slug) check (phase in ('pending', 'research', 'site_selection', 'negotiation', 'legal', 'due_diligence', 'closing', 'closed'))`.
   - Add `concept text references knowledge_concept (slug)`.
   - Update the selector presence check (`knowledge_scope_check1` / named constraint) to `num_nonnulls(deal_kind, practice_type, practice_stage, market_id, client_party_id, deal_id, workflow_id, todo_key, phase, concept) > 0`.
   - Replace the selector uniqueness constraint with `unique nulls not distinct (item_id, version, deal_kind, practice_type, practice_stage, market_id, market_city, client_party_id, deal_id, workflow_id, todo_key, phase, concept)`.
   - Add partial index `knowledge_scope_concept on knowledge_scope (concept) where concept is not null` and `knowledge_scope_phase on knowledge_scope (phase) where phase is not null`.
   - Grant `insert (phase, concept)` and `update (phase, concept)` on `knowledge_scope` (consistent with existing `engine` privileges on `knowledge_scope`: `engine` inserts new draft scopes and `merge_knowledge_client` updates `client_party_id`).
   - Update SQL functions:
     - `guard_knowledge_scope()`: workflow-owned scopes reject `num_nonnulls(new.workflow_id, new.deal_kind, new.market_id, new.phase, new.concept) <> 0`; when `new.deal_id is not null and new.phase is not null` (outside a client merge), verify the deal's current phase matches `new.phase`.
     - `check_knowledge_scope_approval()`: 5-measure `market_observation` rows continue requiring `num_nonnulls(deal_kind, practice_stage, client_party_id, deal_id, workflow_id, todo_key, phase, concept) = 0`.
     - `merge_knowledge_client()`: include `d.phase, d.concept` in the duplicate-coalesce `is not distinct from` tuple, and update `guard_knowledge_child()` merge bypass unchanged (`to_jsonb(new) - array['client_party_id', 'client_role']`).
     - `draft_workflow_knowledge()`: include `phase, concept` in the `insert into knowledge_scope` column list.

2. **`knowledge_revision` extensions**
   - Add `gate_on text[] not null default '{}'::text[]` with constraint `knowledge_revision_gate_on_check`:

     ```sql
     check (
       coalesce(array_ndims(gate_on), 0) <= 1
       and array_position(gate_on, null) is null
       and gate_on <@ array['advisory', 'email_draft', 'save_plan', 'deal_save', 'document_draft']::text[]
     )
     ```
   - Update `check_knowledge_revision()` / `guard_knowledge_revision()`:
     - Only `item.kind = 'company_rule'` may carry non-empty `gate_on` (`cardinality(new.gate_on) = 0 or item.kind = 'company_rule'`); otherwise raise `check_violation`.
     - In `guard_knowledge_revision()`, include `new.gate_on` in the sealed-proposal tuple (`if old.status = 'proposed' and (..., new.gate_on) is distinct from (..., old.gate_on)`).
   - Add stored generated column:

     ```sql
     search_vector tsvector generated always as (
       setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
       setweight(to_tsvector('english', coalesce(notes, '')), 'B')
     ) stored
     ```
   - Add GIN indexes:
     - `knowledge_revision_search_idx on knowledge_revision using gin (search_vector)`
     - `knowledge_revision_title_trgm_idx on knowledge_revision using gin (title public.gin_trgm_ops)`
     - `knowledge_revision_gate_on_idx on knowledge_revision using gin (gate_on) where cardinality(gate_on) > 0`
   - Grant `insert (gate_on)` and `update (gate_on)` on `knowledge_revision` to `engine` (draft-only updates remain enforced by `guard_knowledge_revision()`).

3. **Partner Knowledge review and draft parity (`engine/knowledge/review.ts`, `engine/knowledge/drafts.ts`)**
   - `reviewRows` selects `r.gate_on`, `supersedes` (`uuid[]` ordered by `supersedes_item_id`), and `s.phase`, `s.concept` on `scopes`, and updates `stale_reasons` (`deal_scope_changed`) to check `s.phase` against the deal's current phase when `s.deal_id` is non-null.
   - `knowledgeDrafts` (`POST /knowledge/drafts` and `POST /knowledge/:item/revisions`) accepts optional `gate_on` on `revision`, optional `phase` and `concept` on `scopes`, and optional `supersedes_item_ids: uuid[]` (default `[]`), writing `knowledge_supersession` rows in `writeDraft`.

### `BK-3` · Live supersession, `'reference'` citation RLS, and shared-chat knowledge visibility

1. **`live_knowledge_revision(wanted_item uuid, on_day date default knowledge_business_day())`**
   - Returns `setof knowledge_revision` (`language sql stable`, `search_path = pg_catalog, next, pg_temp`, granted to `engine, engine_reader`):

     ```sql
     select r.* from current_knowledge_revision(wanted_item, on_day) r
     where not exists (
       select from knowledge_supersession s
       cross join lateral current_knowledge_revision(s.item_id, on_day) newer
       where s.supersedes_item_id = wanted_item
         and newer.version = s.version
     );
     ```
   - If the superseding item's revision is still `draft`/`proposed`, has `effective_on > on_day`, is retired or expired on `on_day`, or has no accessible source for the caller, `current_knowledge_revision(s.item_id, on_day)` returns empty and `wanted_item` remains live.

2. **`doc_knowledge_owner` RLS policy (`schema/next.sql:7092`)**
   - Replace `and r.status = 'approved'` with:

     ```sql
     and r.status in ('approved', 'reference')
     and exists (select from knowledge_item i where i.id = r.item_id)
     ```
   - Allows `finishDocTurn` to pin cited sealed `lesson` rows (`status = 'reference'`) alongside `'approved'` rows in `doc_knowledge_revision`, while still rejecting `'draft'`, `'proposed'`, `'declined'`, `'retired'`, and another partner's private items.

3. **Shared Doc chat source tracking and recipient visibility (`schema/next.sql:4620–4697`, `schema/add-doc-shared-chats.sql`)**
   - In `remember_doc_share_sources()`:
     - Replace the single-pool `reads` delta check with the combined delta across both pools:

       ```sql
       if (
         coalesce((new.claim_state ->> 'reads')::int, 0) - coalesce((old.claim_state ->> 'reads')::int, 0) +
         coalesce((new.claim_state ->> 'knowledge_reads')::int, 0) - coalesce((old.claim_state ->> 'knowledge_reads')::int, 0)
       ) > 1 and new.claim_id = old.claim_id then
         new.share_sources := null;
         return new;
       end if;
       ```

   - Add helper `knowledge_source_accessible_to(viewer uuid, source_activity uuid, source_document uuid, source_deal uuid) returns boolean` (`stable`, `search_path = pg_catalog, next, pg_temp`) that evaluates mailbox and document access against explicit `viewer` (never `knowledge_partner()`, because during `POST /conversations/:id/shares/preview` `current_setting('engine.user_id')` is the sender while `recipient` is the target partner!).
   - In `doc_share_visible_turns(history jsonb, recipient uuid)`, extend `case kind`:
     - `when 'knowledge'`: `exists (select from knowledge_item i join knowledge_revision r on r.item_id = i.id where i.id = ref.id and (i.private_to_user_id is null or i.private_to_user_id = recipient) and r.status in ('approved', 'reference') and (not (evidence ? 'version') or (pg_input_is_valid(evidence ->> 'version', 'integer') and r.version = (evidence ->> 'version')::integer)) and exists (select from knowledge_source s where (s.item_id, s.version) = (r.item_id, r.version) and knowledge_source_accessible_to(recipient, s.activity_id, s.document_id, s.deal_id)))`
     - `when 'knowledge_source'`: `exists (select from knowledge_source s join knowledge_item i on i.id = s.item_id join knowledge_revision r on (r.item_id, r.version) = (s.item_id, s.version) where s.id = ref.id and (i.private_to_user_id is null or i.private_to_user_id = recipient) and r.status in ('approved', 'reference') and knowledge_source_accessible_to(recipient, s.activity_id, s.document_id, s.deal_id))`

### `BK-4` · Deterministic SQL `deal_active_concepts(wanted_deal uuid)`

Create `deal_active_concepts(wanted_deal uuid) returns table (concept text, label text, kind text, matched_by text)` (`language sql stable`, `search_path = pg_catalog, next, pg_temp`, granted to `engine, engine_reader`):

- Returns zero rows when `knowledge_partner() is null` or `not exists (select from deal d where d.id = wanted_deal)`.
- Computes active `posture` concepts from two deterministic SQL sources:
  1. **Structural deal facts (`matched_by = 'structural'`):**
     - `competing_leverage`: the deal has **at least 2** distinct active property options, defined as `property_id`s appearing in `deal_property` or `offer` for `wanted_deal` when `not exists (select from offer a where a.deal_id = wanted_deal and a.status = 'accepted')` and the latest `offer` for `(wanted_deal, property_id)` (ordered by `round desc, offered_at desc, id desc limit 1`) either does not exist or has `status not in ('rejected', 'withdrawn')`.
     - `cash_deal_cya`: `deal.kind = 'purchase'` and `not exists (select from deal_party dp where dp.deal_id = wanted_deal and dp.role = 'lender')`.
     - `renewal_posture`: `deal.reason = 'renewal' or deal.renews_lease_id is not null`.
     - `de_novo_startup`: `deal.reason = 'start_up'` or the deal's client `party_role` (`role = 'client'`) has `practice_stage in ('starting', 'pre_opening', 'start_up', 'de_novo')`.
  2. **Data-driven synonym match (`matched_by = 'synonym'`):**
     - Collects normalized lowercase text haystacks (`lower(btrim(val))`) from:
       - Active `client_brand` brand organization `party.name` for the deal's client (`(cb.started_on is null or cb.started_on <= knowledge_business_day()) and (cb.ended_on is null or cb.ended_on > knowledge_business_day())`).
       - Deal client `party.how_found_detail`.
       - Confirmed `introduction` vendor `party.name` where `introduction.deal_id = wanted_deal`.
       - Non-client `deal_party` `party.name` (`dp.role <> 'client'`).
     - Matches `knowledge_concept c` (`c.kind = 'posture'`) joined to `knowledge_concept_synonym syn` (`syn.concept = c.slug`) where any haystack equals `syn.alias` or contains `syn.alias` on non-alphanumeric word boundaries (`(' ' || regexp_replace(haystack, '[^a-z0-9]+', ' ', 'g') || ' ') like ('% ' || regexp_replace(syn.alias, '[^a-z0-9]+', ' ', 'g') || ' %')`).
- Deduplicates by `c.slug` (preferring `'structural'` over `'synonym'` when both match) and orders by `c.slug collate "C"`.

### `BK-5` · Standalone migration, catalog rewind, audit tests, types, and DB drawings

- `schema/add-brokerage-ontology.sql` applies idempotently (`if not exists` / `create or replace` / `drop ... if exists` guards) on top of existing databases and produces zero drift against `schema/next.sql` (`npm run schema:drift` and `npm run test:migration`).
- Register all new functions in the `search_path` + `revoke execute ... from public` loop (`schema/next.sql:6975`).
- `engine/ontology/catalog.test.ts` rewinds all `BK-1`–`BK-4` objects cleanly before the historical catalog snapshot check.
- `engine/next-database.test.ts` registers `knowledge_concept`, `knowledge_concept_synonym`, `company_document_template`, `knowledge_concept_link`, and `knowledge_supersession` in its privilege and constraint assertions.
- Regenerate `engine/next-database.d.ts` and `docs/database/` (`npm run types:next` and `scripts/draw-database.ts`).

---

## 2. Dual read pools and two-step knowledge retrieval (`#1819`, `BK-6`–`BK-8`)

### `BK-6` · Dual read-slot pools, `withDocTools` persistence, and Mac tool allowlist

1. **`DocClaimState` (`engine/doc-tools.ts`, `engine/doc-queue.ts`)**
   - Extend `DocClaimState`:

     ```ts
     export type DocClaimState = {
       reads: number;
       knowledge_reads?: number;
       template_drafts?: Record<string, RecordedTemplateDraft>;
       // ...existing fields preserved
     };
     ```
   - `initialClaim` in `engine/doc-queue.ts` initializes `{ reads: 0, knowledge_reads: 0, sources: {} }`. Any in-flight claim without `knowledge_reads` defaults `(state.knowledge_reads ?? 0)` to `0`.
   - Business-record tools (`find`, `find_vendors`, `read`, `mail_priorities`, `read_document_text`, `read_mail`) increment `state.reads` (`limit = 4`, or `9` on `compare_lois` `read_document_text`).
   - Knowledge and company-template tools (`search_knowledge`, `read_knowledge_items`, `read_playbook`, `read_guidance`, `draft_from_template`, `draft_from_file_template`) use a dedicated `readKnowledge(run, { optional })` helper that checks `(state.knowledge_reads ?? 0) >= 4` (throwing `"Doc knowledge read limit exceeded"`) and increments `state.knowledge_reads = (state.knowledge_reads ?? 0) + 1` without touching `state.reads`.

2. **Critical persistence fix in `engine/doc-tool-session.ts` (`withDocTools`)**
   - Snapshot `const beforeHash = sortedHash(turn.state);` before `await run(...)`.
   - After `await run(...)`, persist `claim_state: turn.state` back to `doc_turn` whenever `sortedHash(turn.state) !== beforeHash` (covering `reads`, `knowledge_reads`, `sources`, `comparison`, `skill_artifact`, `template_drafts`, `knowledge_pages`, and `numeric_facts`). Without this check, an HTTP MCP call that only increments `knowledge_reads` and populates `sources` or `template_drafts` would never write `claim_state` back to `doc_turn`.

3. **Mac Doc Link allowlist and prompt boundary (`scripts/doc-link-backends.ts`, `engine/doc-prompt.ts`, `engine/doc-link-routes.ts`)**
   - Add `"search_knowledge"`, `"read_knowledge_items"`, `"draft_from_template"`, `"draft_from_file_template"`, and `"stage_skill_result"` to `docTools` in `scripts/doc-link-backends.ts`.
   - Bump `docLinkPromptBoundary` in `engine/doc-prompt.ts` from `"3"` to `"4"`. Update `supportsIsolatedPrompt` in `engine/doc-link-routes.ts` to accept `"2"`, `"3"`, or `docLinkPromptBoundary` so rolling restarts stay backwards-safe while gating new chat readiness on `"4"`.

### `BK-7` · Ranked `search_knowledge` tool (compact cards, 4-tier recency-wins)

Register `search_knowledge` on both general and skill turns in `registerDocTools`:

- **Input (`z.strictObject`):**

  ```ts
  {
    query: z.string().trim().min(1).max(200).optional(),
    deal_id: z.string().regex(UUID).transform((id) => id.toLowerCase()).optional(),
    topic: key.optional(),
    concept: key.optional(),
    phase: phaseSlug.optional(),
    deal_kind: key.optional(),
    practice_type: key.optional(),
    kinds: z.array(knowledgeSearchKind).min(1).max(9).optional(),
    include_lessons: z.boolean().optional(),
  }
  ```

  Requires at least one of `query`, `deal_id`, `topic`, `concept`, `phase`, `deal_kind`, or `practice_type`. If `deal_id` is supplied and `!canReadDeal(deal_id)`, returns `{ status: "unavailable" }`. When `deal_id` is supplied, derives `deal_kind`, `practice_type`, `practice_stage`, `phase`, market/town geography, and `deal_active_concepts(deal_id)`, and returns `{ status: "unavailable" }` if explicit `deal_kind`, `practice_type`, or `phase` conflicts with the deal's known trait.
- **Query and posture expansion:**
  - Expands `query` through `knowledge_concept_synonym` (`alias = lower(query)`, word-boundary substring match, or `length(alias) >= 4 and public.word_similarity(alias, lower(query)) >= 0.6`), unions with explicit `concept` and `deal_active_concepts(deal_id)`.
- **Candidate selection:**
  - Live items: `knowledge_item i` (`i.kind <> 'workflow'`) joined to `live_knowledge_revision(i.id) r` and `accessibleRevisionSources`.
  - Historical lessons (when `include_lessons !== false` and `kinds` is omitted or includes `'lesson'`): `knowledge_item i` (`i.kind = 'lesson'`) joined to latest `knowledge_revision r` (`r.status = 'reference'`) and `accessibleRevisionSources`.
  - Scope matching: unscoped revisions match; scoped revisions match when at least one `knowledge_scope` row satisfies every non-null selector (`deal_id`, `client_party_id`, `practice_type`, `practice_stage`, `market_city`, `market_id`, `deal_kind`, `phase`, `concept` in active/matched concepts, `workflow_id`, `todo_key`). Without `deal_id`, scopes requiring `deal_id`, `client_party_id`, `practice_stage`, `market_id`, or `market_city` are excluded (matching existing `readDocKnowledge` rules).
  - Query filter: when `query` or `concept` is supplied, requires a match on `r.search_vector @@ websearch_to_tsquery('english', query)`, `public.word_similarity(query, r.title) >= 0.35`, `s.concept = any(expanded_concepts)`, or `exists (select from knowledge_concept_link l where l.knowledge_item_id = i.id and l.concept = any(expanded_concepts))`.
- **4-tier recency-wins precedence:**
  1. Tier 1 (`"partner_override"`): live revision having an active `playbook_override` (`ended_at is null`) for `deal_id` or its `client_party_id`.
  2. Tier 2 (`"current_carr_standard"`): live non-stale (`freshness.stale = false`) approved revision of kind `company_rule`, `doctrine`, `procedure`, `playbook`, `rubric`, or `rule_of_thumb`.
  3. Tier 3 (`"dated_snapshot"`): live `lender_term` (`evidence_label: "dated_lender_snapshot"`), live `market_observation`, or any stale live approved revision (`freshness.stale = true`, `evidence_label: "stale_approved_knowledge"`).
  4. Tier 4 (`"historical_lesson"`): sealed `lesson` (`status = 'reference'`, `evidence_label: "historical_lesson"`).
- **Deterministic tie-break order:**
  `precedence_tier ASC`, `scope_specificity_rank DESC` (9-element int array `[deal_id, client_party_id, concept, phase, practice_type, practice_stage, market_city, market_id, deal_kind]`), `relevance DESC` (`ts_rank_cd(r.search_vector, tsq) + concept_match_boost + similarity`), `coalesce(r.effective_on, source.observed_on) DESC NULLS LAST`, `r.approved_at DESC NULLS LAST`, `r.item_id ASC`.
- **Recency winner annotation:**
  - Group live candidates by `(coalesce(primary_concept, primary_topic, ''), i.kind)`. The first candidate in that group sets `recency_winner: true, newer_peer: null`. Any lower-ranked live peer in the same group sets `recency_winner: false, newer_peer: { item_id, version, title, effective_on }`. Lessons (`Tier 4`) set `recency_winner: false, newer_peer: null`.
- **Compact card output (max 8 cards):**

  ```ts
  {
    cards: Array<{
      item_id: string;
      version: number;
      kind: string;
      precedence_tier: "partner_override" | "current_carr_standard" | "dated_snapshot" | "historical_lesson";
      evidence_label: "partner_override" | "approved_knowledge" | "stale_approved_knowledge" | "dated_lender_snapshot" | "historical_lesson";
      title: string;
      headings: string[]; // up to 8 markdown ##+ headings stripped of leading #'s
      snippet: string;    // ts_headline plain text or <= 240-char excerpt
      effective_on: string | null;
      last_checked_on: string | null;
      observed_on: string | null;
      freshness: { due_on: string; stale: boolean } | null;
      gate_on: string[];
      concepts: string[];
      recency_winner: boolean;
      newer_peer: { item_id: string; version: number; title: string; effective_on: string | null } | null;
    }>;
    active_concepts: Array<{ concept: string; label: string; kind: string; matched_by: string }>;
    total_matches: number;
    truncated: boolean;
  }
  ```
- Consumes 1 `knowledge_reads` slot (`optional: true`). **Never** calls `remember()` and **never** writes to `claim_state.sources`.

### `BK-8` · Full `read_knowledge_items` tool

Register `read_knowledge_items` on both general and skill turns in `registerDocTools`:

- **Input (`z.strictObject`):**

  ```ts
  {
    item_ids: z.array(z.string().regex(UUID).transform((id) => id.toLowerCase()))
      .min(1).max(3)
      .refine((ids) => new Set(ids).size === ids.length),
    deal_id: z.string().regex(UUID).transform((id) => id.toLowerCase()).optional(),
  }
  ```
- Consumes 1 `knowledge_reads` slot (`optional: true`). If `deal_id` is supplied and `!canReadDeal(deal_id)`, returns `{ status: "unavailable" }`.
- Loads up to 3 revisions in requested `item_ids` order:
  - For `i.kind <> 'lesson'`: `live_knowledge_revision(i.id)` with `accessibleRevisionSources`.
  - For `i.kind = 'lesson'`: latest `r.status = 'reference'` revision with `accessibleRevisionSources`.
  - Any requested ID that is missing, private to another user, retired, expired, superseded by a live revision, or lacking accessible sources is omitted from `items` and listed in `unavailable_ids: string[]`.
- Computes `evidence_label` and `snapshot_date`:
  - `i.kind === "lender_term"` -> `evidence_label = "dated_lender_snapshot"`, `snapshot_date = observed_on ?? last_checked_on ?? effective_on`.
  - `i.kind === "lesson"` -> `evidence_label = "historical_lesson"`, `snapshot_date = observed_on ?? effective_on`.
  - `freshness.stale === true` -> `evidence_label = "stale_approved_knowledge"`, `snapshot_date = last_checked_on ?? observed_on ?? effective_on`.
  - Otherwise -> `evidence_label = "approved_knowledge"` (with `overrides` entries carrying `"partner_override"` when `deal_id` is supplied), `snapshot_date = last_checked_on ?? effective_on`.
- Registers `KnowledgeEvidence` in `claim_state.sources`:
  - `knowledge:<item_id>:<version>` storing `{ ref: { kind: "knowledge", id: item_id }, label: title, href: "/api/engine/knowledge/" + item_id + "/" + version, version, evidence_label, snapshot_date }` (with `citation()` projecting `{ ref, label, href, version }` on saved `doc_turn.answer.sources` so wire shape stays clean while `claim_state.sources` retains `evidence_label` and `snapshot_date` for Gate 6).
  - Each accessible source as `knowledge_source:<source.id>` (recording `parent_knowledge_key: "knowledge:<item_id>:<version>"` on the in-memory `ClaimSource` so citing a `knowledge_source` also pins the owning `(item_id, version)` in `doc_knowledge_revision` and triggers Gate 6 when applicable!).
  - Numeric chart facts via `rememberGuidanceFacts`.
- In `engine/doc-reads.ts` (`prepareDocShareTurn`), preserve optional `version: z.number().int().positive().optional()` on `shareAnswer` source items and emit `href: ref.kind === "knowledge" && version ? \`/api/engine/knowledge/${ref.id}/${version}\` : kind ? recordLink[kind] + ref.id : ""`, while including `version`in`evidence`for`knowledge` refs.

---

## 3. Six mechanical no-bypass gates (`#1820` & `#1821`, `BK-9`–`BK-14`)

### Refusal error summary

| Gate      | Step    | Enforced in                                                                    | Status                                  | Error code                                         | Structured body fields                                                                                             |
| --------- | ------- | ------------------------------------------------------------------------------ | --------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Gate 1    | `BK-9`  | `validate_answer`, `finishDocTurn`                                             | `422` (`DocAnswerRefusal`)              | `unread_knowledge_citation`                        | `missing_keys: string[]`                                                                                           |
| Gate 2    | `BK-10` | `propose_save`, `draft_from_file_template`, `validate_answer`, `finishDocTurn` | `422` (`DocAnswerRefusal` / tool error) | `mandatory_rules_unread`                           | `missing_rules: Array<{ item_id: string; version: number; title: string; concept: string \| null }>`               |
| Gate 3    | `BK-11` | `validate_answer`, `finishDocTurn`                                             | `422` (`DocAnswerRefusal`)              | `mandatory_advisory_rules_unread`                  | `missing_rules: Array<{ item_id: string; version: number; title: string; concept: string }>`                       |
| Gate 4    | `BK-13` | `propose_save`, `validate_answer`, `finishDocTurn`                             | `422` (`DocAnswerRefusal` / tool error) | `template_required` / `template_variant_undecided` | `template_key: string`, `template_name: string`, `unresolved_axes?: string[]`                                      |
| Gate 5    | `BK-14` | `POST /doc/email-drafts/:id/approval`, `POST /reply-drafts/:id/submission`     | `409` (`SaveRefusal`)                   | `unfilled_template_slots`                          | `slots: Array<{ field: "subject" \| "body"; marker: string }>`, `version: number`                                  |
| Gate 6    | `BK-12` | `validate_answer`, `finishDocTurn`                                             | `422` (`DocAnswerRefusal`)              | `dated_snapshot_requires_caveat`                   | `items: Array<{ item_id: string; version: number; title: string; evidence_label: string; snapshot_date: string }>` |
| File cell | `BK-15` | `draft_from_file_template`                                                     | `422` (tool error)                      | `formula_cell_protected`                           | `sheet: string`, `cell: string`                                                                                    |

### `BK-9` · Gate 1 — No skim-citing

- `search_knowledge` never populates `claim_state.sources`.
- In `validateDocAnswer`, when resolving `answer.sources` or `visuals` citations:
  - Detect any unread reference shaped like `knowledge:<uuid>:<version>`, `knowledge_source:<uuid>`, or `{ ref: { kind: "knowledge" | "knowledge_source", id } }` that is absent from `claim_state.sources`.
  - Collect all such missing knowledge keys in order and throw `new DocAnswerRefusal("unread_knowledge_citation", { missing_keys })`.
  - Non-knowledge unread references (e.g. `deal:<uuid>`) continue throwing `new Error("Doc cited an unread record")` so existing record-citation contracts and tests remain unchanged.

### `BK-10` · Gate 2 — Deal `brokerage_context` and action-scoped mandatory rules

1. **Compact `brokerage_context` on `read({ source: "deal:<id>" })` (`engine/doc-reads.ts`)**
   - Every deal read in `readDocRecord` (general chat, clause context, and deal skills) and `readCatchUpDeal` attaches `brokerage_context`:

     ```ts
     brokerage_context: {
       active_concepts: Array<{ concept: string; label: string; kind: string; matched_by: string }>;
       mandatory_rules: Array<{
         item_id: string;
         version: number;
         title: string;
         gate_on: string[];
         concept: string | null;
       }>;
       mandatory_templates: Array<{
         kind: "email" | "document";
         key: string;
         name: string;
         role: string | null;
         phase: string | null;
         concept: string | null;
       }>;
     }
     ```
   - `brokerage_context` contains titles, IDs, and versions only — never `notes` — and never registers items in `claim_state.sources`.

2. **Action-to-`gate_on` mapping and enforcement**
   - Map proposed actions to required `gate_on` tokens:
     - `new_email`, `new_email_revision`, `reply_draft`, `reply_revision` -> `['email_draft']`
     - `save_plan` -> `['save_plan']` (plus `'email_draft'` when `lines` contains `requirement_email`)
     - `note` or `next_step` targeting a `deal` -> `['deal_save']`
     - `draft_from_file_template` or `document_template` proposal -> `['document_draft']`
   - Query live `company_rule` items (`live_knowledge_revision`) applicable to the target deal's traits/phase/geography/`deal_active_concepts(deal_id)` (or general unscoped `company_rule` items when no deal is bound) where either:
     - `r.gate_on && required_actions::text[]`, OR
     - `exists (select from knowledge_concept_link l where l.knowledge_item_id = i.id and l.enforcement = 'mandatory_read' and l.concept = any(active_concepts) and (cardinality(r.gate_on) = 0 or r.gate_on && required_actions::text[]))`.
   - If any required `(item_id, version)` is absent from `claim_state.sources`:
     - `propose_save` and `draft_from_file_template` return `{ ...toolResult({ status: 422, error: "mandatory_rules_unread", missing_rules }), isError: true }` (without consuming a read slot on `propose_save` or `draft_from_file_template` refusal!).
     - `validate_answer` and `finishDocTurn` re-verify the same SQL check when `proposal != null` so skipping `propose_save` cannot bypass Gate 2, throwing `DocAnswerRefusal("mandatory_rules_unread", { missing_rules })`.

### `BK-11` · Gate 3 — Advisory compliance fence and 1-shot `DocAnswerRefusal` recovery

1. **Question + context availability**
   - Select `t.question` alongside `t.context` in both `withDocTools` (`engine/doc-tool-session.ts:37`) and `finishDocTurn` (`engine/doc-queue.ts:879`), passing `question` into `registerDocTools` and `validateDocAnswerAsync` / `finishDocTurn`.

2. **Concept-matched advisory compliance evaluation (`engine/doc-knowledge-gates.ts`)**
   - When `kind === "answer"` (skipping `clarification` and `refusal`):
     - First resolve `question_concepts` from `knowledge_concept_synonym` matches on `turn.question` (exact alias, word-boundary phrase match, or `length(alias) >= 5 and public.word_similarity(alias, lower(question)) >= 0.65`).
     - **Zero-false-positive rule (`D-BK-06`, `D-BK-12` / `DG-1`):** If `question_concepts` is empty, **Gate 3 passes immediately with 0 extra reads and 0 false positives** (plain factual lookups such as _"Who owns this deal and what phase is it in?"_ never fire Gate 3 even on deals carrying active postures; Gate 2 still always enforces deal postures on `propose_save` and `draft_from_file_template`).
     - When `question_concepts` is non-empty, set `matched_concepts = question_concepts ∪ deal_active_concepts(deal_id)` for any deal in `context` or read into `claim_state.sources`.
     - Query live `company_rule` revisions (`live_knowledge_revision`) whose scopes match the turn's deal/traits (or are unscoped) AND `'advisory' = any(r.gate_on)` AND the rule is tied to at least one `c in matched_concepts` via `s.concept = c` on a matching `knowledge_scope` row or `(l.knowledge_item_id = i.id and l.concept = c and l.enforcement in ('advisory', 'mandatory_read'))` in `knowledge_concept_link`.
     - If any matched advisory rule is absent from `claim_state.sources`, throw `new DocAnswerRefusal("mandatory_advisory_rules_unread", { missing_rules })`.

3. **Generalized 1-shot `DocAnswerRefusal` recovery loop**
   - Define `export class DocAnswerRefusal extends Error` in `engine/doc-tools.ts` with `readonly body: { status: 422; error: string; [key: string]: unknown }`.
   - `validate_answer` (`engine/doc-tools.ts`), `finishDocTurn` (`engine/doc-queue.ts`), and `completeDocLink` (`engine/doc-link-routes.ts`) handle `DocVisualRefusal | DocAnswerRefusal` identically: `validate_answer` returns `{ ...toolResult(error.body), isError: true }`; `finishDocTurn` rethrows it; `completeDocLink` responds HTTP `422` with `Response.json(error.body, { status: 422, headers: noStore })`.
   - In `scripts/doc-link.ts` (`lines 132, 740, 783–807`) and `engine/doc-backup.ts` (`lines 81, 125, 136–140`):
     - Generalize `visualRefusal` to `turnRefusal` accepting either `{ status: 422, fields: string[] }` or `{ status: 422, error: z.enum(["unread_knowledge_citation", "mandatory_rules_unread", "mandatory_advisory_rules_unread", "dated_snapshot_requires_caveat", "template_required", "template_variant_undecided"]) }.passthrough()`.
     - Allow **at most one** retry per turn (`let retriedRefusal = false`), sending `correction: { ...(fields ? { fields } : { error, ...details }), answer }` on the same live `claim_id` with remaining time budget so the model can call `read_knowledge_items` or `draft_from_template`, add required caveats, and call `validate_answer` again. If the retry also returns `422`, fail the turn cleanly (`kind: "failed"`).
   - Update `docPrompt` in `engine/doc-prompt.ts` with a lean paragraph instructing Doc to use `search_knowledge` -> `read_knowledge_items` from the 4-slot knowledge pool, read any `mandatory_rules` before proposing or answering, use `draft_from_template` / `draft_from_file_template` when required while keeping `[[FILL: ...]]` and `[[CHOOSE: ...]]` intact for missing partner facts, include snapshot dates and live-verification caveats on dated snapshots, and resolve any `422` `correction.error` in one pass.

### `BK-12` · Gate 6 — Dated lender snapshot and stale knowledge caveat

- In `validateDocAnswer` when `kind === "answer"`:
  - Inspect every cited source in `answer.sources` and `visuals` (resolving `knowledge_source:<id>` back to its parent `knowledge:<id>:<version>` entry in `claim_state.sources`).
  - Collect distinct cited knowledge revisions whose `evidence_label` is `"dated_lender_snapshot"` or `"stale_approved_knowledge"`.
  - For each such revision, let `snapshot_date` be its `YYYY-MM-DD` date (`observed_on ?? last_checked_on ?? effective_on`). Verify that `answer.text`:
    1. Mentions `snapshot_date` either as `YYYY-MM-DD` or as its UTC calendar `Month D, YYYY` / `Mon D, YYYY` rendering (e.g. `2026-10-15`, `October 15, 2026`, or `Oct 15, 2026`), AND
    2. Matches explicit live-verification caveat wording: `/\b(?:verify|confirm|re-?verify|re-?check|check)\b[^.!?\n]{0,80}\b(?:live|current|latest|lender|today|updated|terms|rates)\b|\bsubject to change\b|\bbefore relying\b/i`.
  - If either condition is missing on any cited item, throw `new DocAnswerRefusal("dated_snapshot_requires_caveat", { items: missing.map(({ id, version, label, evidence_label, snapshot_date }) => ({ item_id: id, version, title: label, evidence_label, snapshot_date })) })`.
  - When all cited items pass, attach structured `caveats` to the validated answer whenever at least one such item was cited:

    ```ts
    caveats: Array<{
      item_id: string;
      version: number;
      title: string;
      kind: "dated_lender_snapshot" | "stale_approved_knowledge";
      snapshot_date: string;
      text: string;
    }>
    ```

    where `text` is `"Snapshot from <snapshot_date> — verify live terms with lender"` for `dated_lender_snapshot` and `"Last checked <snapshot_date> — verify current source before relying"` for `stale_approved_knowledge`.

### `BK-13` · Gate 4 — Mandatory QuickPart gate and universal `draft_from_template`

1. **Universal `draft_from_template` registration (`engine/doc-tools.ts`, `engine/email-templates/draft.ts`, `engine/email-templates/template.ts`)**
   - Register `draft_from_template` on all non-`readOnly` turns (both `skill` sessions and general/vendor/reply chats), consuming 1 `knowledge_reads` slot.
   - Input schema (`z.strictObject`):

     ```ts
     {
       template_key: z.string().regex(/^[a-z][a-z0-9_]*$/).optional(),
       deal_id: z.string().regex(UUID).transform((id) => id.toLowerCase()).optional(),
       event: z.string().regex(/^[a-z][a-z0-9_]*$/).optional(),
       vendor_party_id: z.string().regex(UUID).transform((id) => id.toLowerCase()).optional(),
       email_id: z.string().regex(UUID).transform((id) => id.toLowerCase()).optional(),
       line_id: docPlanLineId.optional(),
       answers: z.strictObject({
         property_type: z.enum(variantAxes.property_type).optional(),
         financing: z.enum(variantAxes.financing).optional(),
         space: z.enum(variantAxes.space).optional(),
         tone: z.enum(variantAxes.tone).optional(),
       }).optional(),
       resolved_choices: z.array(z.strictObject({
         field: z.enum(["subject", "body"]).optional(),
         index: z.number().int().nonnegative().optional(),
         chosen: z.string().min(1).max(500),
       })).max(20).optional(),
       custom_blocks: z.strictObject({
         after_opening: docText.optional(),
         before_signoff: docText.optional(),
         ps: docText.optional(),
       }).optional(),
     }
     ```
   - Target resolution:
     - Resolve `effectiveDealId = deal_id ?? deal ?? (skill?.kind === "deal" ? skill.id : undefined) ?? mailDealId`. Use the selected email's deal when `email_id` is supplied, or the sole deal across the claim's mail reads otherwise. If `effectiveDealId` is present, verify `canReadDeal(effectiveDealId)` (or `state.skill_read` in a deal skill session). Templates whose triggers require no deal (`vendor_meeting_request`, `speaking_opportunities`) work with `effectiveDealId === undefined`.
     - Resolve `effectiveVendorId = vendor_party_id ?? vendor`. When `effectiveVendorId` is supplied, read the authorized vendor `party` (`party_role.role = 'vendor'` or `corporate_vendor`, plus primary/sole email or first eligible outreach contact email) and bind it into `DealFacts.parties` under role `"vendor"` (and its specific vendor category role when single and absent from `deal_party`), enabling `party.vendor.{name,first_name,email}` before `deal_party` assignment exists!
     - Use `email_id` to bind a reply template to an exact message already read with `read_mail`. A reply turn already bound to one email accepts only that message.
     - For a `requirement_email` targeting an earlier `new_deal` in a save plan, pass that deal line's `line_id` and the applicable `template_key`. Gate 4 compares the rendered target with the proposal's line ID and uses the earlier line's phase and deal kind to determine the required template.
   - **Deterministic phase-collision resolution (`engine/email-templates/draft.ts`):**
     - When `template_key` is omitted:
       1. If `event` is supplied, filter `t.event = event` (and `(t.phase is null or t.phase = deal.phase)` and `(t.deal_kind is null or t.deal_kind = deal.kind)`).
       2. If `event` is omitted on a deal with `deal.phase`, first select triggers with `t.phase = deal.phase and t.event is null` and `(t.deal_kind is null or t.deal_kind = deal.kind)`, preferring exact `t.deal_kind = deal.kind` over `t.deal_kind is null`. Thus `negotiation` picks `rfp_loi` (`event is null`) without colliding with `financials` (`event = 'landlord_asks_for_financials'`), `due_diligence` on `purchase` picks `due_diligence_timeline`, `closing` picks `closing_documents` (`event is null`) without colliding with `lease_execution` (`event = 'attorney_clears_lease'`), and `closed` picks `testimonial_request`.
       3. Only if zero `event is null` triggers match `deal.phase` does selection fall back to event-qualified triggers in `deal.phase` (returning `status: "choose_template"` when more than one matches, or `status: "no_template"` when zero match).
   - **`resolved_choices` and `custom_blocks` overlay (`engine/email-templates/template.ts`):**
     - During `fillTemplate`, number `choose` parts sequentially (`0, 1, ...`). A `resolved_choices` entry matching `(index)` (or unambiguous `field` + `chosen` in `part.options`) replaces that `choose` part with `chosen` **only** if `part.options.includes(chosen)` (rejecting invented text that is not one of the template's options with `422 invalid_template_choice`). Unresolved `choose` parts still emit `[[CHOOSE: a | b]]` and appear in `unfilled`.
     - Reject any `custom_blocks` value containing `[[` or `]]` if it does not parse cleanly via `parseAnnotated` (or disallow raw `[[` / `]]` in `custom_blocks` unless valid `[[FILL: ...]]` / `[[CHOOSE: ...]]`). Apply `custom_blocks` deterministically to `body`:
       - `after_opening`: inserted as its own `\n\n` paragraph immediately after the first `\n\n`-delimited paragraph of `body`.
       - `before_signoff`: inserted as its own `\n\n` paragraph immediately before the trailing sign-off block (detected as the final paragraph starting with `Best`, `Thanks`, `Thank you`, `Sincerely`, `Warm regards`, `Regards`, or before the final paragraph when `>= 2` paragraphs exist; appended with `\n\n` if single-paragraph).
       - `ps`: appended at the very end of `body` after `\n\n` (prefixing `P.S. ` if it does not already begin with `P.S.`).
   - Record `{ template_key: about.key, template_name: about.name, status: result.status, ...(result.status === "choose_variant" && { unresolved_axes: result.questions.map((q) => q.axis) }) }` in `claim_state.template_drafts[about.key]`.

2. **Gate 4 enforcement (`propose_save`, `validate_answer`, `finishDocTurn`)**
   - When an email proposal (`new_email`, `reply_draft`, or `save_plan` `requirement_email`; note: `new_email_revision` and `reply_revision` edit an already-created draft and are exempt unless switching templates) targets a deal/vendor/context where a loaded `email_template` (`exists (select from email_template_variant v where v.template_key = e.key)`) is mandated by:
     1. `knowledge_concept_link` (`enforcement = 'mandatory_template'` on an active concept of the deal/turn), OR
     2. An exact stage trigger (`email_template_trigger` with `event is null` matching the deal's `phase` and `deal_kind` on a `new_email` / `requirement_email` draft, or the `vendor_meeting_request` event trigger when the vendor-targeted question matches the meeting concept):
   - Check `claim_state.template_drafts?.[required.key]`:
     - If missing: refuse `422` `{ status: 422, error: "template_required", template_key: required.key, template_name: required.name }`.
     - If `status === "choose_variant"`: refuse `422` `{ status: 422, error: "template_variant_undecided", template_key: required.key, template_name: required.name, unresolved_axes }`.

### `BK-14` · Gate 5 — Verbatim slot preservation and `409 unfilled_template_slots` mailbox fence

- Export `findUnfilledTemplateSlots(input: { subject?: string; body?: string }): Array<{ field: "subject" | "body"; marker: string }>` from `engine/email-templates/template.ts`:
  - Matches every complete `\[\[(?:FILL|CHOOSE):[^[\]]*\]\]` token **and** any unclosed/malformed `\[\[(?:FILL|CHOOSE):[^\n]{0,120}` token in `subject` then `body`, returning ordered `{ field, marker }` entries.
- **Preservation on save and edit:**
  - `propose_save` (`new_email`, `new_email_revision`, `reply_draft`, `reply_revision`, `save_plan` `requirement_email`), `confirmDocSave`, `POST /api/engine/doc/email-drafts/:id/edit`, `POST /api/engine/reply-drafts/:id/edit`, and `applyDocEmailRevision` preserve `[[FILL: ...]]` and `[[CHOOSE: ...]]` markers verbatim.
- **Hard `409` fence on mailbox approval/release:**
  - In `engine/doc-email.ts` (`changeDocEmail("approve")` on `POST /api/engine/doc/email-drafts/:id/approval`): after `exactVersion(draft, version)` and destination checks (keeping `#1816` `projectClauseEmailDraftComments` / `isClauseCommentsUnavailable` intact on both `edit` and `approve`!), check `const slots = findUnfilledTemplateSlots({ subject: content.subject, body: content.body })`. If `slots.length > 0`, call `fail(409, "unfilled_template_slots", { slots, version })` before updating `doc_email_draft` or inserting `reply_draft_release`.
  - In `engine/reply-drafts.ts` (`POST /api/engine/reply-drafts/:id/submission`): after `locked(tx, c, request.draft_id)` and version/status checks — and **before** both `approveRelease` (`delivery_contract === "managed"`) and the legacy non-managed `updateTable("reply_draft").set({ status: "approved", ... })` path — check `const slots = findUnfilledTemplateSlots({ subject: request.subject, body: request.body })`. If `slots.length > 0`, throw `new SaveRefusal(new Refusal(409, "unfilled_template_slots", { slots, version: draft.revision }))`.

---

## 4. Worker-native `.docx`/`.xlsx` template population (`#1822`, `BK-15`)

### Private R2 template loader (`scripts/load-document-templates.ts`)

- CLI usage: `DATABASE_URL=... R2_ACCOUNT_ID=... R2_ACCESS_KEY_ID=... R2_SECRET_ACCESS_KEY=... R2_BUCKET=carr-documents node scripts/load-document-templates.ts <folder>` (also exports `loadDocumentTemplates(db, bucketPut, folder)` for hermetic tests using an in-memory bucket without network).
- Reads `<folder>/manifest.json` containing an array of entries `{ key, name, file_name, role, phase?, deal_kind?, todo_key?, schema_spec?, retired_on? }`.
- For each entry:
  1. Reads `<folder>/<file_name>`, computes `sha256` and `bytes`, and sets `format` (`docx` or `xlsx`) and `r2_key = "company-templates/" + sha256`.
  2. Validates `.xlsx` with `isCompleteWorkbook(bytes)` and `.docx` with `isCompleteWordDocument(bytes)` before uploading or writing SQL.
  3. Uploads bytes idempotently to R2 at `company-templates/<sha256>` with matching MIME type (`application/vnd.openxmlformats-officedocument.wordprocessingml.document` or `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`).
  4. Upserts `next.company_document_template` inside an owner transaction (`engine.job = 'old_system'`).

### Worker-native `draft_from_file_template` (`engine/doc-file-templates.ts`, `engine/doc-workbook.ts`, `engine/doc-skill-results.ts`)

- Register `draft_from_file_template` on non-`readOnly` turns when `turnId` and `skillBindings?.DEAL_DOCUMENTS` are present:
  - **Input (`z.strictObject`):**

    ```ts
    {
      template_key: z.string().regex(/^[a-z][a-z0-9_]*$/),
      deal_id: z.string().regex(UUID).transform((id) => id.toLowerCase()),
      values: z.record(
        z.string().min(1).max(120),
        z.union([z.string().max(4000), z.number().finite(), z.boolean(), z.null()]),
      ).optional(),
      clause_keys: z.array(z.string().regex(/^[a-z][a-z0-9_]*$/)).max(20).optional(),
      name: storedText.optional(),
      document_kind: storedText.optional(),
      supersedes_id: z.string().regex(UUID).transform((id) => id.toLowerCase()).optional(),
    }
    ```
  - **Execution order:**
    1. Verify `canReadDeal(deal_id)` (or `state.skill_read` in a deal skill session).
    2. Enforce **Gate 2** (`document_draft` + `mandatory_read` rules for `deal_id` and any concepts linked to `template_key` in `knowledge_concept_link`). If any rule is unread, return `{ ...toolResult({ status: 422, error: "mandatory_rules_unread", missing_rules }), isError: true }` without consuming a slot.
    3. Consume 1 `knowledge_reads` slot.
    4. Load active `company_document_template` (`key = template_key and retired_on is null`), fetch `company-templates/<sha256>` from `DEAL_DOCUMENTS`, and verify exact `bytes` and `sha256`.
    5. Resolve deal auto-fill facts (`deal.name`, `deal.property_address`, `deal.partner_name`, `party.<role>.{name,first_name,email}`, `date.<kind>`) and merge explicit `values` + mandatory/requested `clause_library` text blocks (from `schema_spec.clauses` and live approved `company_rule`/`playbook` items linked via `knowledge_concept_link`).
    6. **Excel (`.xlsx`) population (`engine/doc-workbook.ts`):**
       - Reject DTDs and custom entities in every XML part, including VML drawings and parts identified by content type or XML markup.
       - Map `schema_spec.cells` (`field -> { sheet?, cell }`) and direct `Sheet!A1` / `A1` keys in `values`.
       - Parse target worksheets with `saxes`. If any targeted cell contains a formula element (`<f>`), abort immediately and return `{ ...toolResult({ status: 422, error: "formula_cell_protected", sheet, cell }), isError: true }`.
       - Write numeric values as `<c r="..." s="..."><v>...</v></c>` and text values as `<c r="..." s="..." t="inlineStr"><is><t xml:space="preserve">...</t></is></c>` (preserving cell style `s` attributes and all untouched cells/formulas).
       - Ensure `xl/workbook.xml` sets `<calcPr fullCalcOnLoad="1"/>` so Excel recalculates dependent formulas on open.
       - Repack the ZIP cleanly (valid local/central headers, CRC-32, `DecompressionStream`/`CompressionStream("deflate-raw")` or stored entries) and verify `await isCompleteWorkbook(outputBytes)` is `true`.
    7. **Word (`.docx`) population (`engine/doc-file-templates.ts`):**
       - Validate package structure via `isCompleteWordDocument` (`[Content_Types].xml`, `_rels/.rels`, `word/document.xml`, optional `word/header*.xml` and `word/footer*.xml`, no DTD/XXE, no external document part relationships, total expanded XML `<= 16 MiB`).
       - Coalesce adjacent `<w:r>` text runs that split `[[FILL: ...]]` or `[[CLAUSE: ...]]` markers across runs while preserving paragraph/run styling.
       - Replace resolved `[[FILL: <label>]]` / `[[FILL: <label> = <source>]]` placeholders with XML-escaped values (stripping red placeholder highlight/color on filled runs).
       - Keep any unresolved `[[FILL: <label>]]` placeholder verbatim inside an explicit red run (`<w:rPr><w:color w:val="C00000"/></w:rPr>`) and record `{ label }` in `unfilled_slots`.
       - Inject required and requested `clause_library` blocks at `[[CLAUSE: <slug>]]` anchors (or append under the designated clauses section in `schema_spec`).
       - Repack ZIP and verify `await isCompleteWordDocument(outputBytes)` is `true`.
    8. Stage `outputBytes` to R2 `doc-skills/${turnId}/${outputSha256}` and store on `state.skill_artifact`. Use the destination deal name and the document kind supplied by the caller. Otherwise use the template role's matching document kind when it exists, or `other`.

       ```ts
       {
         kind: "document_template",
         deal_id,
         deal_name,
         template_key: template.key,
         format: template.format,
         sha256: outputSha256,
         preview_href: `/api/engine/doc/turns/${turnId}/skill-artifact/${outputSha256}`,
         name: name ?? template.file_name,
         document_kind: document_kind ?? matchingDocumentKind ?? "other",
         unfilled_slots,
         ...(supersedes_id && { supersedes_id }),
       }
       ```
    9. Extend `openDocSkillArtifact` (`GET /api/engine/doc/turns/:id/skill-artifact/:sha256`), `validateDocAnswer` (when `state.skill_artifact?.kind === "document_template"` on `kind === "answer"` for either deal skill turns or general deal turns, accept `proposal` omitted or matching `state.skill_artifact`, bypass the `compare_lois`/`client_website`-only `recordSkill` guard, and persist `state.skill_artifact` into `doc_turn.answer.proposal` per `D-BK-12` / `DG-2`), and `confirmDocSave` (`edits: { kind: "document_template", deal_id, sha256 }` -> `fileDocTemplateArtifact` re-validating `isCompleteWorkbook` / `isCompleteWordDocument` and filing via `storeFile` + `fileDealVersion`).

---

## 5. Offline ontology import and partner batch approval (`#1823`, `BK-16`–`BK-17`)

### `BK-16` · Idempotent ontology and knowledge copy (`schema/copy-knowledge.sql`)

- Support optional `pg_temp.knowledge_ontology_input (document jsonb not null)` in the same owner session:
  - `concepts`: `{ slug, label, definition, kind }[]` -> idempotent upsert on `knowledge_concept (slug)` (updating `label`, `definition`, `kind` only when distinct).
  - `synonyms`: `{ alias, concept }[]` -> idempotent upsert on `knowledge_concept_synonym (alias)`.
  - `template_links`: `{ concept, email_template_key?, document_template_key?, enforcement }[]` -> idempotent insert (`on conflict on constraint knowledge_concept_link_unique do update set enforcement = excluded.enforcement where knowledge_concept_link.enforcement is distinct from excluded.enforcement`).
- Extend `pg_temp.knowledge_inventory_input` `destinations` entries with optional:
  - `gate_on text[]` (default `'{}'`, written to `knowledge_revision.gate_on`)
  - `scopes` elements carrying `phase text` and `concept text`
  - `concept_links jsonb` (`[{ concept, enforcement }]` -> inserted into `knowledge_concept_link` for `saved_item` on `first_copy` or idempotently reconciled)
  - `supersedes jsonb` (`[{ source_key, child_key }]` or `uuid[]` -> resolved after the destination loop via `pg_temp.knowledge_copy_target` or existing `knowledge_revision.import_key` and inserted into `knowledge_supersession` in topological order).
- When a destination entry supplies explicit `d.sources` record references (`activity_id`, `document_id`, or `deal_id`), omit inserting a synthetic `locator`-only `knowledge_source` row (`D-BK-12` / `DG-3`) so recipient-scoped shared-chat checks (`doc_share_visible_turns`) evaluate strictly against the backing record's access permissions.
- Keep `source_fingerprint` and `copy_fingerprint` SHA-256 checks untouched: re-running with identical `knowledge_inventory_input` is a zero-mutation no-op; re-running with altered `source_record`, `source_locator`, or `destinations` under an existing `source_key` raises `check_violation`.
- Disable and re-enable `stamp_change` cleanly on `knowledge_concept`, `knowledge_concept_synonym`, `knowledge_concept_link`, and `knowledge_supersession` alongside existing knowledge tables.

### `BK-17` · Partner batch approval (`scripts/approve-knowledge-batch.ts`)

- Export `approveKnowledgeBatch(connectionString: string, manifest: BatchApprovalManifest)` and CLI entry point `DATABASE_URL=... node scripts/approve-knowledge-batch.ts <manifest.json>`, plus `canonicalRevisionSha256(db, itemId, version)` helper so offline review manifests compute the exact same digest.
- **Manifest schema (`z.strictObject`):**

  ```ts
  {
    approving_partner: z.string().regex(/^[a-z][a-z0-9_-]*$/), // slug of is_account_partner = true user
    effective_on: isBusinessDate,
    last_checked_on: isBusinessDate,
    items: z.array(z.strictObject({
      item_id: uuid,
      version: z.number().int().positive(),
      expected_sha256: z.string().regex(/^[0-9a-f]{64}$/),
      decision: z.enum(["approve", "reference"]).optional(), // defaults to "reference" for lesson, "approve" otherwise
    })).min(1),
  }
  ```
- **Invariants:**
  1. Resolves `approving_partner` in `app_user` requiring `is_account_partner = true`. Sets `set local role engine; select set_config('engine.user_id', partner.id::text, true); select set_config('engine.job', '', true);` — **never** runs under a job identity.
  2. Canonical SHA-256 (`sortedHash`) covers `{ kind, private_to_user_id, title, notes, measure, unit, amount, upper_amount, denominator, denominator_unit, age_band, vendor_party_id, loan_program, expires_on, gate_on, topics, scopes, sources, supersedes }`.
  3. Verifies **every** item's stored canonical SHA-256 matches `expected_sha256` before mutating any row; any mismatch rolls back the entire transaction with a descriptive error naming `(item_id, version, expected_sha256, actual_sha256)`.
  4. Transitions each item idempotently via `decide_knowledge_revision`:
     - If already in target status (`approved` with matching `effective_on` and `last_checked_on`, or `reference` for `lesson`), counts as `already_decided` without error.
     - For `decision = "reference"` (`lesson` in `draft`): calls `decide_knowledge_revision(item_id, version, 'draft', 'reference')`.
     - For `decision = "approve"`: if `status = 'draft'`, calls `decide_knowledge_revision(item_id, version, 'draft', 'proposed')` first, then calls `decide_knowledge_revision(item_id, version, 'proposed', 'approved', effective_on, last_checked_on)`.
  5. Writes deterministic `save_receipt` rows (`verb = 'batch-decide-knowledge-revision'`, `knowledge_item_id`, `knowledge_user_id = partner.id`) and returns `{ decided: number, already_decided: number, approver: string }`.

---

## 6. v2 reservation (`#1824`, `BK-18` — not built in `#1817`)

- **`BK-18` (Reserved for `#1824`):** In v2, `propose_save(kind: "knowledge_draft")` will accept `{ kind: "knowledge_draft", knowledge_kind, revision, scopes, topics, sources, supersedes_item_ids? }` and render an Ask Doc confirmation card with two partner actions: **Save draft for review** (`POST /knowledge/drafts` / `/revisions` leaving `status = 'draft'`) and **Approve live now** (writing the draft and calling `decide_knowledge_revision` to `'approved'` under `ACTING_USER`).
- `#1817` builds **no** `knowledge_draft` proposal kind or UI card; `BK-1`–`BK-5` already place `knowledge_supersession`, `knowledge_scope.(phase, concept)`, and `knowledge_revision.gate_on` in their final v2-ready shape so `#1824` requires zero schema migration rework.
