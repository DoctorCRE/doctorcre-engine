# Tables and constraints

These are proposed tables in `next`. Columns are required unless marked `?`. UUID primary keys default to `gen_random_uuid()` and new timestamps default to the transaction time unless supplied by history import or set by a transition. Dates and numbers are finite. Slugs are lowercase letters, digits and underscores, starting with a letter. Labels, reasons and other supplied text must contain a nonspace character. Foreign keys restrict deletion unless the existing merge contract calls for moving a link.

Every new table and every changed existing table uses the [change stamps](../new-database.md#users-jobs-and-who-changed-what) and `record_change`. The four stamp columns are `changed_at timestamptz`, `changed_by_user_id uuid? → app_user`, `changed_by_job text? → job`, and `changed_for_user_id uuid? → app_user`. The transaction supplies the actor. Keep the existing distinction between a partner and a job working for one.

## Practice traits and knowledge

```mermaid
erDiagram
    direction LR
    practice_type ||--o{ client_vertical : lists_label
    practice_type o|--o{ vendor_vertical : identifies
    practice_stage o|--o{ party_role : describes_client
    app_user o|--o{ knowledge_item : owns_privately
    app_user o|--o{ knowledge_revision : approves
    knowledge_item ||--|{ knowledge_revision : versions
    knowledge_revision ||--o{ knowledge_source : cites
    knowledge_revision ||--o{ knowledge_scope : applies
    document o|--o{ knowledge_source : supports
    activity o|--o{ knowledge_source : supports
    deal o|--o{ knowledge_source : supports
    practice_type o|--o{ knowledge_scope : matches
    practice_stage o|--o{ knowledge_scope : matches
    market o|--o{ knowledge_scope : matches
    market_city o|--o{ knowledge_scope : narrows_to_town
    market_city o|--o{ deal : target_town
    market_city ||--o{ property_market_city : confirmed_town
    property ||--o{ property_market_city : confirmed_for
    deal_kind o|--o{ knowledge_scope : matches
    party_role o|--o{ knowledge_scope : client
    deal o|--o{ knowledge_scope : matches
    vendor_loan_program o|--o{ knowledge_revision : sets_terms
```

| Table                                         | Columns and keys                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `practice_type`, `practice_stage`             | Each has `slug text PK`, `label text UNIQUE`. A practice stage is a business trait, such as starting or established.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Existing `client_vertical`, `vendor_vertical` | Clients keep the listed label FK to `practice_type(label)`. Read the exact slug through that label. A subtype-only edit keeps the match, a listed label change replaces it, and clearing the label clears the match. Unlisted client labels are refused. Vendors keep their free-text labels and add a nullable reviewed `practice_type` FK to the slug. An unmatched vendor label stays as recorded.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Existing `party_role`                         | Add `practice_stage text? → practice_stage`. A check allows it only on the client role. A client can record a stage before a practice type is known.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `knowledge_item`                              | `id uuid PK`, `kind text` from `workflow`, `playbook`, `rule_of_thumb`, `market_observation`, `lender_term`, `company_rule`, `doctrine`, `procedure`, `rubric`, or `lesson`, `private_to_user_id uuid? → app_user`. Null means shared. Kind and visibility are fixed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `knowledge_revision`                          | `item_id uuid → knowledge_item`, `version integer > 0` (together PK), `title text`, `notes text?`, `status text` from `draft`, `proposed`, `approved`, `declined`, `retired`, or `reference`, `effective_on date?`, `last_checked_on date?`, `approved_by_user_id uuid? → app_user`, `approved_at timestamptz?`, `import_key text? UNIQUE`. Typed columns below.                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `knowledge_source`                            | `id uuid PK`, `item_id uuid, version integer → knowledge_revision`, `observed_on date?`, `locator text?`, `document_id uuid? → document`, `activity_id uuid? → activity`, `deal_id uuid? → deal`. Exactly one locator or record reference. `UNIQUE NULLS NOT DISTINCT` on revision and the four locator columns. A locator identifies an exact publication, dated export record, or checked-in definition.                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `knowledge_scope`                             | `id uuid PK`, `item_id uuid, version integer → knowledge_revision`, `deal_kind text? → deal_kind`, `practice_type text? → practice_type`, `practice_stage text? → practice_stage`, `market_id uuid? → market`, `client_party_id uuid?`, `client_role text` generated as `client`, `deal_id uuid? → deal`, `workflow_id uuid? → workflow`, `todo_key text? → todo`. Client pair references `party_role`. At least one selector. On guidance, a named workflow and to-do constrain the same current step. On a workflow revision, see [step placement and selectors](#step-placement-and-selectors). Unique selectors per revision with nulls equal. If a scope names a deal and a client or deal kind, they must match the deal at save. Later changes leave the approved scope intact and require both selectors to match. |

A revision's typed columns are `measure text?`, `unit text?`, `amount numeric?`, `upper_amount numeric?`, `denominator numeric?`, `denominator_unit text?`, `vendor_party_id uuid?`, `loan_program text?`, and `expires_on date?`. The program pair references `vendor_loan_program(party_id, loan_program)`. One lender term revision holds one comparable term. Conditions that the engine can match are scope fields. Every revision can carry plain-text notes for judgment, exceptions, examples, and nuance. Keep facts queryable in their typed columns and links.

| Kind                                           | Typed checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rule of thumb, market observation, lender term | Require measure, unit and amount. A range has `upper_amount > amount`. A ratio uses a positive denominator with a denominator unit. Keep numerator and denominator as measured. Require at least one scope with a market for an observation and a market on every one of its scopes. Require both program columns for a lender term only. A lender term may have an exclusive expiry after its effective date. A market observation requires at least one dated source before approval. |
| Company rule, procedure, rubric                | Require notes. A rule also has a scope row, such as a workflow or a to-do. The notes describe the practice or judgment. Existing engine code and constraints govern actions.                                                                                                                                                                                                                                                                                                            |
| Playbook, doctrine, lesson, workflow           | A playbook, doctrine item, or lesson requires notes. Lessons have reference status when sealed. The deal workflow has separate ordered step rows.                                                                                                                                                                                                                                                                                                                                       |

For the first use, the measure and unit pairs are `space_per_operatory` (`square_feet_per_operatory`), `asking_rent` (`usd_per_square_foot_per_year`), `vacant_area` (`square_feet` over surveyed `square_feet`), `loan_amount` (USD), `loan_term` (months), `ltv` (fraction), and `minimum_dscr` (ratio). The database checks measure and unit pairs by item kind, required denominators, nonnegative amounts, positive whole months, vacancy numerator at most the surveyed area, and LTV within zero and one. Calculated vacancy is vacant area divided by surveyed area. A denominator is accepted only for the measure that calls for an observed denominator.

### Market measures and town scope

Add `market_city text?` to `knowledge_scope`. `knowledge_scope(market_id, market_city)` references `market_city(market_id, city)`. A named town requires a market. Include the town in the scope's uniqueness key and selector match. A market-wide scope has an empty town. A town scope matches the town of the deal or the town requested by the market read. An exact-deal selector and its named geography must match at save and approval. Keep a sealed scope when a correction makes it inapplicable. Review it through a new revision.

| Measure                   | Unit                 | Value rule                                                                                     |
| ------------------------- | -------------------- | ---------------------------------------------------------------------------------------------- |
| `practice_count`          | `practice_locations` | Nonnegative whole number. A named `practice_type` is required                                  |
| `population`              | `people`             | Nonnegative whole number                                                                       |
| `households`              | `households`         | Nonnegative whole number                                                                       |
| `median_household_income` | `usd`                | Nonnegative amount in the source release's US dollars                                          |
| `age_band_population`     | `people`             | Nonnegative whole number and one `age_band` of `0_17`, `18_34`, `35_54`, `55_64`, or `65_plus` |

These pairs extend the typed checks for `market_observation`. Require an amount and leave `upper_amount`, `denominator` and `denominator_unit` empty. Add `age_band text?` to `knowledge_revision` and require it only for `age_band_population`. At approval require exactly one scope with a market and an optional town. Allow `practice_type` on this scope only for `practice_count`, and require it there. Leave all other selectors empty for these five measures. A dated source names the publication or record, the matching geography, the observation period end as `observed_on`, and the counting method in the cited source or revision notes. At least one dated source is required and dated sources on that revision share the same observation date. Keep separate items when independent series or geographies must be read side by side. Successive releases in one series can use new revisions. A measured zero requires a source, like any other value.

Use the existing town key for market geography. Add nullable `retired_on date` to `market_city`. A town is current before that date in Central time. Keep existing references and create a distinct key for a corrected identity. Keep the case-insensitive uniqueness rule. A change in letter case alone keeps the same identity and key. Add nullable `deal.market_city` and a composite FK `(market_id, market_city)` to `market_city(market_id, city)`. Require a market when a town is set. A town newly set on an open deal or approved on a revision must be current.

For owner review, exclude retired towns from live deal, knowledge, property and Leads matching. The Leads board still needs a unique current market after matching normalized names. A market name that duplicates its retired town alias cannot place a lead in that market through the market-name fallback. A current town key takes precedence over that retired alias. Retain the lead's original city text. If it only matches a retired alias and there is no current match, leave the market unassigned and surface it for partner review. An exact retired key remains available to history reads. [Owner questions](../database/connections.md#questions-for-the-owner)

`property_market_city` stores one confirmed town per property and market. Its key is `(property_id, market_id)`. Require `property_id` referencing `property(id)` and `(market_id, city)` referencing `market_city(market_id, city)`. Require `source_locator`, `observed_on`, `last_checked_on`, `confirmed_address` and `confirmed_county_fips`. Require a nonblank source and finite dates ordered from observed to checked. At confirmation the database checks that the town is current, the confirmed address and county equal the property's current values, and the confirmed county belongs to the market in `market_county`. The reviewer confirms that the municipal source places the address in the named town. The read checks the same current geography when using the link. A later address or boundary correction leaves the stored confirmation visible for review. A new confirmation writes change history. [Connection inventory and freshness rules](../database/connections.md#recheck-knowledge-and-scopes)

Record verified completed-deal geography in `deal_town_history`. Each row has an ID, required `deal_id` and `property_id` FKs, required `market_id, city` FK to `market_city`, confirmed county, closing date, evidence locator, `confirmed_by_user_id` referencing a partner, and confirmation time. Identify the closing by either `close_phase_at` with a composite FK to `deal_phase_change(deal_id, happened_at)` for a recorded close, or a stable reviewed `import_key` for an imported closing without a recorded close event. Require exactly one, and verify that the evidence places that transaction at this property. A signed lease, a confirmed accepted offer or a reviewed closing record can supply the connection. The confirming partner reviews the locator for the exact property. SQL checks the recorded Closed event or the reviewed import key, and checks the listing-agent role. A later review can use verified historical geography. An unresolved property or town stays unknown. No target town or toured property supplies closing evidence.

Seal each confirmation. An address or county correction, town retirement or deal reopening keeps it readable. Record a correction as a new row with `supersedes_id` referencing the exact superseded confirmation. Require a single chain per closing and property, keep the prior rows, and read the latest reviewed version for attribution. Allow distinct completed properties and closings on one deal. Attach `deal_town_history_agent(history_id, party_id)` with FKs to the confirmation and the recorded party. Require a nonempty set of evidence locators that tie the party's listing agent role to that closing and property. Keep these links with their confirmation. On a party merge, rekey a lone link to the surviving party. If both parties have a link on the same confirmation, keep the survivor's link, combine the distinct evidence locators on it, and remove the duplicate in the same audited merge. Change history records the original party IDs and each link's evidence before the merge. Keep one row per confirmation and party, and count the surviving party once in the town read.

A market must keep a county for every observation that can be effective now or later. Approval and county changes use the same [current and future revision check](../database/connections.md#new-connections-and-when-they-become-due).

### Topics and Doc playbooks

```mermaid
erDiagram
    knowledge_item ||--|{ knowledge_revision : versions
    knowledge_revision ||--o{ knowledge_revision_topic : covers
    knowledge_topic ||--o{ knowledge_revision_topic : identifies
    knowledge_revision ||--o{ knowledge_scope : applies
    deal_kind o|--o{ knowledge_scope : matches
    practice_type o|--o{ knowledge_scope : matches
    deal o|--o{ knowledge_scope : matches
```

| Table                      | Columns and keys                                                                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `knowledge_topic`          | `slug text PK`, `label text UNIQUE`. Start with `deal_workflow`, `deal_follow_up`, `email_reply`, and `email_filing`.                                        |
| `knowledge_revision_topic` | `item_id uuid, version integer → knowledge_revision`, `topic text → knowledge_topic` (all three PK). Topic links inherit revision access and freeze with it. |

Approval requires a topic for each playbook, workflow, or guidance revision. A Doc playbook keeps its judgment and guidance in the revision's notes. The notes can describe the context and choices a partner should consider. The engine's tool and confirmation contract governs execution.

The first three playbooks cover deal follow-up, exact-email reply, and exact-email filing. The shared deal workflow also links to `deal_follow_up` so that one call can return the follow-up playbook and the deal to-dos. Email playbooks can be general. Deal playbooks and guidance can have scopes by deal kind, practice type and exact deal. A topic link answers what a revision covers. The scope answers where it applies. Both may change with a new approved revision.

### Approval and history

Each item has one sequential revision chain. Revision 1 starts it and version N supersedes N minus 1. Allocate versions under an item row lock and allow one unsealed draft or proposal per item. Partner edits and job suggestions land in drafts. A direct partner submits a draft, then approves it or declines it. A direct partner can revise by creating a new draft or retire an item by approving a retirement revision. Private items are limited to their owner, and either partner can propose or decide shared items, including their own proposal. An approval or retirement sets the actor and time once. A pending write checks the expected revision or status and rejects stale saves.

Allow only the draft to be edited. A proposal freezes its content, scopes, sources, topic links, and playbook steps. The [audited client merge](#merge-client-links) can canonicalize client references on those frozen rows. A database transition guard and deferred constraints check the kind's payload, scope, source and topic rules, the existing partner role, the current version, and the allowed status transition. Approval requires at least one source, a last-checked date, and an effective date. A retirement records its reason in notes and goes through the same actor, source, and date checks. Require last checked no later than approval and source observation no later than last checked when the dates are known. Approved and retirement effective dates never go backward in a chain. A same-day revision with the higher version wins. Live readers pick the highest approved or retirement version effective on the business day. Retirement or a term past expiry contributes no live guidance. Expiry does not revive an older revision. Reference rows are readable as history or lessons. Declines retain the proposal and its actor in `change`. They do not advance the live version.

## Workflows and progress

```mermaid
erDiagram
    direction LR
    knowledge_item ||--o| workflow : describes
    deal_kind ||--o{ workflow : selects
    todo ||--o{ typical_length : times
    todo ||--o{ deal_plan_date : dates
    todo ||--o{ playbook_step : appears_in
    workflow ||--o{ playbook_step : includes
    todo ||--o{ deal_todo_progress : identifies
    deal ||--o{ deal_todo_progress : tracks
    deal_todo_progress ||--o{ playbook_completion : records
    knowledge_revision ||--o{ playbook_step : orders
    phase ||--o{ playbook_step : groups
    workflow o|--o{ knowledge_scope : targets
    todo o|--o{ knowledge_scope : targets
    playbook_step o|--o{ knowledge_scope : selects_addition
    todo ||--o{ playbook_override : targets
    knowledge_revision o|--o{ playbook_override : overrides
    party_role o|--o{ playbook_override : client
    deal o|--o{ playbook_override : deal
    playbook_step ||--o{ playbook_completion : pins_completion_revision
    todo o|--o{ proposal : identifies_suggested_step
```

| Table                                       | Columns and keys                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workflow`                                  | `id uuid PK → knowledge_item` of kind workflow, `deal_kind text → deal_kind`, `selector text` from `standard`, `renewal`, and `fallback`, unique kind and selector. Only `lease` uses renewal and only `other` uses fallback. Workflow items are shared.                                                                                                                                                                    |
| `todo`                                      | `key text PK`, `completion_mode text` checked to be `evidence`, `partner_checked`, or `timing_only`. The key and mode stay fixed. A to-do has one key across all workflows and deal kinds.                                                                                                                                                                                                                                  |
| `playbook_step`                             | `workflow_id uuid → workflow`, `version integer`. The workflow and version pair references `knowledge_revision(item_id,version)`. `todo_key text → todo` (triple PK), `phase text → phase`, `position integer > 0`, `label text`, `common boolean`, `notes text?`. Position is unique within phase and revision. The phase must be one of the eight ordered checklist phases.                                               |
| Existing `typical_length`, `deal_plan_date` | Add FK `todo → todo(key)` after checking every current key. Keep typical lengths keyed by kind and to-do. Keep plan dates keyed by deal and to-do. `before_research` stays a timing-only key.                                                                                                                                                                                                                               |
| Existing `proposal`                         | Add nullable `todo_key text? → todo`. Other proposal kinds leave it null. Workflow suggestions require it after cutover. Proposal history retains the original wording and decision.                                                                                                                                                                                                                                        |
| `playbook_override`                         | `id uuid PK`, `todo_key text → todo`, `client_party_id uuid?`, `client_role text` generated as `client`, `deal_id uuid? → deal`, `item_id uuid, version integer → knowledge_revision`, `amount numeric`, `upper_amount numeric?`, `reason text`, `ended_at timestamptz?`. Client pair references `party_role`. Exactly one client or deal. One live override per target, to-do, and quantitative revision with nulls equal. |
| `deal_todo_progress`                        | `deal_id uuid → deal`, `todo_key text → todo` (together PK), `settled boolean` default false, `skip_reason text?`, `completed_at timestamptz?`. A skip requires a nonblank reason. The proposal decision and settlement save in one transaction.                                                                                                                                                                            |
| `playbook_completion`                       | History only. `id uuid PK`, `deal_id uuid, todo_key text → deal_todo_progress`, `workflow_id uuid, version integer, todo_key text → playbook_step`, `completed_at timestamptz`. The versioned FK records what the partner checked.                                                                                                                                                                                          |

### Step placement and selectors

Each workflow revision has one ordered `playbook_step` per to-do key. On a `knowledge_scope` owned by a workflow revision, `(item_id, version, todo_key)` must identify that revision's added placement. Leave `workflow_id`, `deal_kind`, `market_id`, and `market_city` empty on these rows. Require at least one practice type, practice stage, client, or deal selector.

The approval constraint checks the placements and their selectors together. Each addition needs at least one selector row. A common placement accepts none. All selectors in a row must match, and any matching row makes the addition appear once at its recorded position. A client or deal addition records its reason in the placement notes.

The approval constraint rejects a workflow with zero common to-dos or a revision that loses or retags a previously approved common key. Workflow items cannot retire. The first approved revision must include the approved baseline keys for its selector. A database constraint locks the owning item when checking a revision and all its member rows. Freeze the whole approved ordering. Seed the lease and purchase standard workflows and the existing renewal order under lease. A recorded renewal uses the renewal order. An imported renewal with its old lease unrecorded falls back to the current standard kind as it does today. If the current engine cannot pick a template, use the fallback with its existing unconditional to-dos and carry forward its unknown-kind indicator. Keep old-system readers on their current templates until their own switch. The old land checklist remains a source for owner review until a new kind mapping is approved.

Install the nullable proposal key before upgrading the writer. Keep the current reader until old writers drain. Lock proposal writes, finish the [one-time mapping](import.md#map-existing-to-dos), and enforce the required key in that transaction. Switch to the new progress read after reconciliation and enforcement.

Workflows choose which keys appear and their order. Deal progress uses `(deal_id, todo_key)` even if the workflow or kind changes. Changing the selection hides progress for an absent key. If the key returns, so does its progress. A partner skips a deal to-do with a reason. Value overrides stay attached to their exact guidance revision and must pass its measurement checks.

At S9 cutover, remove the hard-coded `deal_plan_date_workflow_todo` triggers on date writes and deal kind or reason edits, along with their hard-coded validator. The to-do FK checks that the key exists. `write_deal_plan_date` locks the deal and checks visibility in its current approved workflow before saving or clearing a date. Reset clears the visible dates. An absent key keeps its saved date and history. The Plan hides that date without blocking kind corrections or renewal links, and shows it again when the key returns.

A database trigger locks the deal and checks that a manual completion is for an applicable, currently approved `playbook_step` and a stable `todo` with mode `partner_checked`. It saves progress and its history row in one transaction. Reopening clears completion on the progress row and keeps the history. Evidence-backed to-dos keep their existing record checks. Timing-only keys cannot appear in `playbook_step`.

The SQL save doors are `write_deal_todo_skip(deal, todo, reason)`, `complete_deal_todo(deal, workflow, version, todo)`, and `reopen_deal_todo(deal, todo)`. A keyed proposal decision settles the same progress row. The workflow suggestion job can check suppression through `workflow_todo_suppressed(deal, todo)` for a currently visible step.

### Merge client links

A duplicate client merge carries the reviewed practice type and stage to the survivor. Conflicting reviewed types, stages, or live override values require a partner decision. Use the existing owner-owned merge transaction and its `merge_of` audit marker.

1. Lock both parties, their client roles, and the affected link rows. Ensure the surviving client role exists. Move the deal's client reference before checking any link it shares with that client.
2. Before deleting or moving the duplicate role, group affected links by their key after substituting the surviving role. Keep existing survivor rows for identical selectors and identical live overrides. Delete each redundant duplicate link before rekeying the remaining links. Keep the unique and role FK constraints active. A conflict between different payloads stops the merge.
3. The merge function alone can delete redundant sealed links or change their client reference. Recheck the resulting scopes and placement selectors at commit. Every coalesced deletion writes a single merge-stamped `change` row whose `record` identifies the discarded original and whose `coalesced_into jsonb?` identifies the retained original's key. Keep the discarded row in `old_value`. The new audit field is allowed only on a merge deletion. Finish removing the duplicate role after every link points at the survivor.

Vendor merges preserve term revisions and sources when rekeying identical named programs.

## Snapshots and Doc sources

```mermaid
erDiagram
    deal ||--o{ playbook_snapshot : has
    app_user ||--o{ playbook_snapshot : prepares
    app_user o|--o{ playbook_snapshot : releases
    playbook_snapshot ||--|{ playbook_snapshot_revision : pins
    knowledge_revision ||--o{ playbook_snapshot_revision : used
    doc_turn ||--o{ doc_knowledge_revision : cites
    knowledge_revision ||--o{ doc_knowledge_revision : used
```

| Table                        | Columns and keys                                                                                                                                                                                                                                                                                                                               |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `playbook_snapshot`          | `id uuid PK`, `deal_id uuid → deal`, `prepared_by_user_id uuid → app_user`, `prepared_at timestamptz`, `content text`, `released_by_user_id uuid? → app_user`, `released_at timestamptz?`. Content is the exact client-facing text reviewed and exported. Release actor and time are both null or both set, with time at or after preparation. |
| `playbook_snapshot_revision` | `snapshot_id uuid → playbook_snapshot`, `item_id uuid, version integer → knowledge_revision` (all three PK). Every snapshot pins its workflow and the guidance used in the rendered copy.                                                                                                                                                      |
| `doc_knowledge_revision`     | `turn_id uuid → doc_turn`, `item_id uuid, version integer → knowledge_revision` (all three PK). Store revisions the engine supplied as evidence for the answered turn. This row follows the turn's deletion policy and access.                                                                                                                 |

Creation fixes snapshot content and its revision links in one transaction. The release transaction checks the exact snapshot and requires a direct partner, an accessible deal, and current, approved, shared revisions. The snapshot renderer includes applicable to-do labels and approved shared typed guidance values. It uses the public display label for each measure. Deal and client overrides remain internal under the proposed release policy. Revision and step notes, record IDs, private sources, and internal source locators stay inside the practice. A change in the preview inputs before release requires a new preview. After release, the authorized export returns the same bytes even if live data changes. Release alone sends nothing.

## Row access and change history

Force row-level security on knowledge tables and deny unconditional reader and writer grants. Use the existing transaction identity and role-scoped engine doors. Scope, source, topic-link, and playbook step rows inherit the parent's visibility and status. Topic vocabulary follows the practice vocabulary's access rules. A signed-in partner can read shared history, their own private history, and deal or client links they can already open. Lookups of a source record or its display label use the source's own access rule. An inaccessible source never yields a title, URL, or record ID.

Doc reads under its turn's partner and current subject access. Its evidence links inherit the turn owner and the revision's visibility. Approved jobs get only the approved shared projection for their named task. A job that proposes a revision can only insert a shared draft through its door, stamped as that job. Approval, retirement, exceptions, manual completion, and release require a direct account partner. Scope, attribution and transition checks apply even to a write that bypasses the app. Vocabulary and stable workflow keys are readable to both partners. Only partner-approved changes to the vocabulary reach the database. Existing tables keep their access rules.

Snapshot versions and previews are visible through the exact deal to authorized partners. The export reads only the released artifact via the partner's door. Child rows and FK checks cannot be used to probe private IDs through that door. Restrict raw `change`, `save_receipt`, and history lookups for all new tables to the owner or a projection with the same row access. An ordinary history, job, export, or cross-partner Doc request cannot reveal private titles, source keys or counts.
