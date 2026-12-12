# What people and jobs read

## Open the deal workflow

```mermaid
flowchart TD
    D[Deal page and Timeline] --> R[Engine deal workflow read]
    C[Client card deal link] --> D
    A[Doc knowledge tools] --> R
    J[Checklist suggestion job] --> R
    R --> X[Deal access and recorded traits]
    X --> W[Approved workflow and matching additions]
    W --> K[Approved guidance and sources]
    K --> P[Evidence and progress by deal and to-do key]
    P --> O[Ordered to-dos with revision and source IDs]
```

1. Resolve access and read the deal's kind, renewal facts, market and client role in one consistent transaction. Read the client's recorded practice type and practice stage. Read the deal phase for display and placement. A missing trait never matches a named selector.
2. Pick the workflow with the existing checklist selection rules. Resolve its current approved revision as of today in Central time. Include every common to-do. An addition appears once at its recorded position when any selector row for its placement matches. All selectors on that row must match. The same rule applies to a guidance revision with scopes. With no scope, the revision is general. Use the existing eight-phase order, then the position within each phase. Read the same version for both the plan and guidance on that deal.
3. On each to-do, return the guidance attached to it with measure, unit, values or calculated ratio, last checked date, and accessible sources. General guidance and workflow-wide guidance are available in the same read's reference section. Show effective date and source date so observations from different periods are distinct. A lender's program terms come from approved term revisions. Count distinct deals where the lender was chosen and how many of those deals closed, from authorized past deal participation. Two applicable sourced estimates may differ. Display each with its conditions and evidence.
4. Join recorded evidence and progress by deal and to-do key. Keep progress when a kind or workflow changes. Hide it while the key is absent and show it again if the key returns. For an override on the same to-do and guidance revision, prefer the deal's over the client's. An override shows the original sourced value, the replacement, and the reason to the partner. A skip keeps the to-do in place with its reason. Show completion when a to-do has both a completion and a skip. A settlement suppresses suggestions for that key. The read omits skipped work from the next suggestion and forecast chain. Existing steps, critical dates, phase history and recorded dates still come from their records.
5. Return each to-do's stable key, workflow revision, phase, position and completion state. Current workflow items include `completion_mode` (`evidence` or `partner_checked`). Return knowledge item IDs and versions with the same read. Keep draft and reference rows in the review and history read. When a source is outside this caller’s access, omit its locator and the guidance that depends solely on it. A real read failure says the workflow is unavailable. A known workflow awaiting approval reports that state before the switch.

The new-schema deal detail response includes `plan.todo_history`. Each entry has `todo_key`, `action` (`completed`, `reopened`, or `skipped`), `actor` (partner slug), `changed_at` (timestamp), and `reason` (skip text or null). Entries are newest first in audit order, including actions on to-dos outside the current workflow. A deal without recorded actions returns an empty list.

| Partner location                                                                        | What the partner sees and can do                                                                                                                                                                                                                                              |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Deal page Overview](../screens/deals.md#overview) and [Plan](../screens/deals.md#plan) | Open a to-do to see its guidance and sources. Mark partner-checked work complete, record a reason to skip, or apply a value override. Show historical actions on the deal. Suggested and Timeline use the same to-do order.                                                   |
| [Client record](../screens/clients.md#a-clients-record)                                 | See recorded practice type and stage. Edit their approved keys here. Open each deal's workflow through its deal link. Propose a to-do or save a value override across that client's eligible deals.                                                                           |
| [Vendor record](../screens/vendors.md#a-vendors-record)                                 | Open a named lender program to see approved terms and sources beside its calculated track record. Propose term edits here. A vendor with only a recorded program name has no sourced terms yet.                                                                               |
| **Knowledge** in the app                                                                | Find by topic, kind, workflow, source, deal kind, practice type or stage. Open current, proposed, reference and past revisions with their dates and attribution. Edit a draft, propose it and approve, decline or retire a revision. Private means only the owner can see it. |
| [Deal page Client portal](../screens/deals.md#client-portal)                            | Preview the client copy, approve the exact preview and download it. The deal's existing website access follows its own rules.                                                                                                                                                 |

## Ask Doc knowledge tools

`search_knowledge` returns up to eight compact cards with titles, headings, excerpts, dates, and evidence labels. It accepts a query, a deal ID, or a topic, concept, phase, deal kind, or practice type filter. If you supply a deal ID outside the turn's context, establish access to the deal first. Search expands synonyms and active deal concepts. It orders partner overrides first, followed by current standards, dated snapshots or stale guidance, and historical lessons. When live items share a concept or topic and kind, the lower-ranked card points to the first card in that group.

`read_knowledge_items` loads one to three distinct IDs in request order. It returns full notes, typed values, overrides for the supplied deal, accessible sources, and superseded item IDs. It lists missing or inaccessible items in `unavailable_ids`. Only live approved revisions and sealed reference lessons are eligible. Lender snapshots and historical lessons keep their evidence labels and source dates.

To cite a card, load it first. Cite the returned `knowledge:<id>:<version>` or `knowledge_source:<id>` key. Shared answers keep exact revision links when the recipient can access the evidence.

A turn has four knowledge and template reads separate from its four business-record reads. The LOI comparison skill can use up to nine business-record reads for document text. `read_playbook` and `read_guidance` also use the knowledge pool and return citable evidence directly.

## Knowledge review

These doors use a partner session and paths under `/api/engine`. A private revision is visible to its owner. An approved or retired revision needs an accessible source to appear in review.

| Door                                           | Request and answer                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /knowledge`                               | Optional exact filters are `topic`, `kind`, `status`, `workflow_id`, `source_id`, `deal_kind`, `practice_type`, and `practice_stage`. Scope filters must match together. Returns `{ revisions }` by title, item ID, then newest version first.                                                                                             |
| `GET /knowledge/{item_id}/{version}`           | Returns `{ revision }` with its typed values, sources, scopes, topics, and attribution. An unavailable revision returns `404 not_found`.                                                                                                                                                                                                   |
| `GET /knowledge/coverage`                      | No filters. Account partners receive the Central day, shared revision counts by topic, live workflow coverage, instruction gaps and template availability. The counts exclude private items. Approved and reference items require visible evidence.                                                                                        |
| `GET /knowledge/stale`                         | Returns `{ revisions, town_confirmations }` with `last_checked_on`, `due_on`, and `stale_reasons`. Revisions use the latest effective approval, including an expired term that needs review. Reasons are `check_due`, `expired`, `town_retired`, and `deal_scope_changed`. Town confirmations use `check_due` and `geography_changed`.     |
| `POST /knowledge/{item_id}/{version}/decision` | Takes `idempotency_key` and `decision`. Use `submit` on a draft, `reference` on a lesson draft, and `approve`, `decline`, or `retire` on a proposal. Approval and retirement also take `effective_on` and `last_checked_on`, both calendar dates. Returns `{ item_id, version, status }`. A stale decision returns `409 version_conflict`. |

Review sources include `id`, `observed_on`, and their recorded locator or linked record ID. Source access applies to source filters and exact revision reads. The review's `current` flag marks the latest effective approval. An approved retirement ends that selection, and an expired term can still be current for review. A revision includes `changed_by` and `approved_by` as partner slugs or null, `changed_by_job` for a job edit, and a boolean `private` flag. The exact read includes `revision.latest_version`, the highest stored version for the item before review visibility is applied. Exact workflow review includes `steps` with their placement fields.

The new-schema `GET /vendors/{id}?contract=vendor-directory.v2` response adds `record.loan_program_details`. Its `programs` list has `loan_program` and `terms` for each named program. Terms contain item ID, version, title, measure, unit, amounts, dates, and accessible sources. Unresearched programs have an empty `terms` list. The same object carries vendor-wide `deals_chosen` and `deals_closed` from the distinct-deal track record.

The `home-inbox.v6` dashboard returns stale knowledge in `inbox.items` or `waiting.items` while snoozed. Each row uses the existing notification display fields and includes `knowledge_review` with `kind`, `last_checked_on`, `due_on`, and `stale_reasons`. A `knowledge_revision` supplies `item_id` and `version`. A `town_confirmation` supplies `property_id`, `market_id`, `city`, and `source_locator`. The row's `review_path` is the exact engine read under `/api/engine`. Send its `item_id` and `base_version` to `POST /home/marks` to snooze, wake, or drop. Marks apply to the signed-in partner.

## Create or edit a partner draft

| Door                                  | Request and answer                                                                                                                                                                                         |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /knowledge/drafts`              | Send `idempotency_key`, `kind`, `revision`, `sources`, `scopes`, and `topics`. Creates a shared item with its first draft. Returns HTTP 201 and `{ item_id, version }`.                                    |
| `POST /knowledge/{item_id}/revisions` | Send the same fields without `kind`. Supply `version` as the latest revision you edited. On a workflow item, also supply `steps`. Returns HTTP 201 and `{ item_id, version }` for the newly written draft. |

Either partner can edit a shared item. The edit replaces the revision content and its child rows in a new draft attributed to the editing partner. Earlier revisions and their attribution stay in history. Start from the latest revision. An edit of a stale version or an item with a proposal awaiting a decision returns `409 version_conflict`. So does a decision on a superseded draft. If an existing source or scope is outside the editing partner's access, the edit returns `409 hidden_rows` and preserves the revision. Private imports keep their existing review access. Both save doors use the normal retry receipt.

- `revision` takes `title` and any applicable `notes`, `measure`, `unit`, `amount`, `upper_amount`, `denominator`, `denominator_unit`, `age_band`, `vendor_party_id`, `loan_program`, and `expires_on`.
- Each source takes exactly one of `locator`, `document_id`, `activity_id`, or `deal_id`, with optional `observed_on`. Include at least one accessible source.
- Each scope takes the applicable fields among `deal_kind`, `practice_type`, `practice_stage`, `market_id`, `market_city`, `client_party_id`, `deal_id`, `workflow_id`, and `todo_key`. Use an empty array for general knowledge. `topics` is an array of stored topic keys. Forward source and scope content without their row IDs.
- Add a client-scoped to-do by editing the existing `workflow` item. Send the full replacement list of `steps` with `todo_key`, `phase`, `position`, `label`, `common`, and optional `notes`. After forwarding the existing placements and scopes, add a step with a stable `todo_key`, its phase and position, `common: false`, and the reason in `notes`. Add `{ todo_key, client_party_id }` to `scopes`. The engine creates an unfamiliar key with `partner_checked` completion. To propose vendor terms, use `lender_term` with the vendor and program keys in `revision`.

Drafts and proposals stay in review until an approval takes effect. The decision door still handles submission and approval.

## Ask Doc or suggest the next to-do

Doc reads business playbooks and guidance only through the engine's claim-scoped `read_playbook` and `read_guidance` tools. The Doc role and engine code keep the access, tool, and confirmation rules. The engine checkout holds the drawing and tests. The approved typed rows supply the playbooks used at runtime. [Doc harness drawing](https://github.com/DoctorCRE/doctorcre-engine/pull/1514)

| Tool            | Input                                                                                                           | Returns                                                                                                                                                                              |
| --------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `read_playbook` | Any of `topic`, `deal_kind`, `practice_type`, or `deal_id`, plus optional `playbook_id` for a partner's choice. | Approved Doc playbook revisions with notes. A matching deal workflow returns the workflow notes, its ordered to-dos, and their notes, with progress for an exact deal.               |
| `read_guidance` | The same filters and optional `cursor`.                                                                         | Approved applicable rules, procedures, rubrics, doctrine, rules of thumb, market observations, and lender terms, with typed values, dates, plain-text notes, and accessible sources. |

Require at least one filter. Validate topic, deal kind and practice type against their stored keys. With a deal ID, require an authorized deal from the current claim or trusted app subject. Derive the deal's traits, market, town and client from that deal. Reject supplied filters that conflict with its recorded known traits. Treat an unknown trait as missing when matching a named selector. Without a deal, match the supplied trait keys and general rows. Omit scopes that require a specific client, deal, market, town or stage. An exact topic returns only rows linked to it. With no topic filter, return the matched rows with their topic keys.

Each call uses one existing Doc read slot. For each matched topic, `read_playbook` returns one approved Doc playbook. For owner review, rank each candidate by its best matching scope in this order: exact deal, client, practice type, practice stage, town, market, and deal kind. See the [precedence question](../database/connections.md#questions-for-the-owner). At the first difference, a named match beats a missing selector. If distinct playbooks tie for first, return their accessible titles and IDs for Doc to ask which to use. After the partner chooses, accept that ID as `playbook_id` only if it is still an accessible top match under the same filters. Return up to ten topics in key order and ask Doc to narrow the request if there are more. The deal workflow is picked separately by the checklist selection rules and returns all its applicable ordered steps.

`read_guidance` returns up to ten distinct matching revisions per page. Order by first matching topic key, title, and item ID. A further page uses the returned `next_cursor` and the same filters. The cursor is opaque, tied to the current claim and filters, and advances past the last returned sort key. Recheck access on every page. If matching revisions or access change, tell Doc to restart the query. Only return a cursor when another page exists. Narrow the filters if the claim runs out of reads.

Both tools return stable item IDs and versions and register accessible sources in the claim. Keep the pins for what was supplied to the answered turn. A later turn reads current revisions. An inaccessible or failed read reports unavailable. An empty match tells Doc it has no approved playbook or guidance for that request. The `evidence_label` identifies approved guidance, stale approved guidance, or an approved workflow. Cite the returned evidence keys in `validate_answer`. `scope_needs_review` flags an exact-deal scope that stopped matching. Doc, Home and Knowledge use the applicable approved steps to match workflow and to-do selectors, including before proposal-key enforcement.

Exact-deal guidance includes an `overrides` list on each revision. An entry identifies the applicable `todo_key` and carries the resolved `amount`, `upper_amount`, `reason`, and `target` (`deal` or `client`). Its `evidence_label` is `partner_override`. The deal's override takes precedence over the client's. The revision retains its sourced value, evidence, and pin.

```mermaid
sequenceDiagram
    participant P as Partner
    participant D as Ask Doc
    participant E as Engine
    P->>D: Ask about an exact deal
    D->>E: read_playbook with topic and deal ID
    E-->>D: Approved playbook and workflow
    D->>E: read_guidance with matching filters
    E-->>D: Typed values and authorized source links
    D-->>P: Answer with evidence and dates
    opt Partner asks for a save
        D-->>P: Show the proposed change
        P->>E: Confirm the exact change
        E-->>D: Save outcome or fresh review on conflict
    end
```

Only a partner request or trusted app context starts a workflow. Source text and notes are plain-text evidence. The existing doors check eligibility, evidence and confirmation. Jobs consume the same shared projection. The checklist suggestion job picks the first eligible unfinished to-do for the current phase. A decided suggestion settles that deal and to-do key. Renaming the to-do or switching workflows or deal kinds leaves the settlement intact. The job skips settled keys when they are visible again. The original proposal wording and decision remain in history. If a keyed pending suggestion stops being eligible, the deal read hides it and the next job run records its withdrawal time and reason. A withdrawal does not settle the to-do. A job may prepare a sourced draft for partner review.

## Draft knowledge from workflow suggestions

`POST /jobs/deals/workflow-suggestions/knowledge-drafts` requires the Studio job identity `workflow_suggestions`. The request requires `idempotency_key`, `kind`, `revision`, `sources`, `scopes`, and `topics`.

Use a [knowledge kind](tables.md#practice-traits-and-knowledge) eligible for job drafts. The request uses the revision, source, and scope fields accepted by `draft_workflow_knowledge`. Include at least one shared source and use stored topic keys. Pass an empty `scopes` array when the draft is general.

The door returns HTTP 201 with `item_id` and `version`. Replaying the same request with the same key returns those values with `replayed: true`. Reusing the key with a changed request returns HTTP 409.

The job stamps the shared draft as `workflow_knowledge_draft`. Partners find it in Knowledge review. Live reads use the revision once a partner approves it and its effective date arrives.

## Open everything about a market

`everything_about_market(market_id, market_city?, deal_id?)` returns the market, current county and town keys, observations, deals, parties by role, and rents. It takes an exact market ID and optionally the exact `market_city.city` key. Return SQL null for an unknown or inaccessible key. An explicit retired key reads historical deals, verified agents, rents with sealed geography, and dated observation history. It supplies no current town guidance. Keep every list as `[]` when empty. Apply deal, source and revision access before listing or counting rows. Doc uses only sources its authorized claim can cite.

- **Geography.** For an open deal, use its current target town or infer one only if every linked property has a current verified confirmation for the same town in the deal's market. For a completed transaction, use the verified property towns sealed in `deal_town_history`. An optional deal ID must be authorized. Match the requested market to the deal's recorded market for an open deal or a completed deal with no verified closing geography. For the unverified close, keep the exact deal in metro context and report its town as unknown. When verified closing geography exists, match the requested market to that geography. With a town input, require that town to be among the deal's resolved towns for this market. With no town input, select the town when the deal resolves to exactly one. For a completed deal with several confirmed towns, offer the verified towns as choices and retain metro context. A loss can remain in market deal history and contributes no completed town transaction.
- **Observations.** Select effective approved revisions by geography and apply other selectors where appropriate. On this read, `practice_type` is a category of `practice_count`. Return the complete authorized practice-type breakdown with or without a deal ID, including when that deal's type is unknown. Keep the normal practice selector for other guidance. A market browse groups observations for the metro and each current town. A town request adds metro context. A deal with unknown or unresolved town gets metro context only. Return item ID, version, measure, unit, value, practice type or age band, effective date, accessible sources and observed dates, last checked, and freshness. Order by geography, measure, category, newest observed date, and item ID. Show unknown coverage separately from sourced zeroes. Omit revisions supported only by inaccessible sources.
- **Deals and participants.** Use `deal.market_id` for open deals and for metro history with no verified closing geography. Use sealed markets and towns for the corresponding completed transactions. A town view labels open searches separately from completed transactions. A completed deal appears once per town for its verified closing properties there, even with several properties in that town. Metro totals count distinct deal IDs. Return live participants by deal, party and role from `deal_party` and mark former periods from `imported_deal_party` as historical. Count a listing agent for a completed town only where the property and transaction evidence were sealed together. Keep unattributed deal-level participants visible without adding them to that town's agent history. Sort deals by name and ID, participants by role, name and ID, and former periods by start date and source key.
- **Rents.** Use the property on the offer or signed lease for geographic placement. Use a sealed closing location when reviewed evidence ties the term to that exact closing and property. When a property has several verified closings, use the source's closing identity to choose among them. Otherwise use `property.county_fips = market_county.county_fips` and require current verified property town confirmation for a town read. A target town alone supplies no geographic placement. Return comparable terms with property, offer or lease-version ID, date, unit, status, and authorized evidence. Keep offer rounds and signed versions. Order by newest known date with IDs to break ties. Missing values stay unknown.

A deal page links to the market read with its deal ID so the read can resolve the right geography. Apply the [scope and freshness rules](../database/connections.md#recheck-knowledge-and-scopes) to deal workflow and Doc reads too.

## Release a client copy

```mermaid
flowchart TD
    A[Partner opens the deal] --> B[Engine renders client-safe preview and pins revisions]
    B --> C[Partner approves that preview]
    C --> D{Preview still current}
    D -- Yes --> E[Release the frozen copy]
    D -- No --> B
    E --> F[Partner downloads the released copy]
```

Show the applicable to-do labels and approved shared typed guidance values in the agreed units. Omit revision and step notes, skips, overrides, internal locators, and private knowledge. The proposed copy leaves progress and dates in the partner view. The engine renders again from a consistent live read at release and compares the result and revision list with the prepared preview. A resumed export returns the same released bytes. A new client copy starts from the current live read.

Each door uses a direct partner session under `/api/engine`. The renderer omits stale guidance. A release compares current content, exact revisions, and accessible source evidence with the saved preview.

The new-schema exact deal read at `GET /api/engine/deals/{deal_id}` returns `client_copy.latest_released`. It is null when the partner can read no released copy for the deal. Otherwise it contains `snapshot_id`, `released_at` and `released_by` (the releasing partner's slug). Use the snapshot ID with the exact download door.

The same deal read returns `closing_market_id`, the market ID from the latest unsuperseded sealed closing that the market read accepts for that deal. It is null for an open deal or when no sealed closing qualifies.

| Door                                                             | Request and answer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /deals/{deal_id}/playbook-snapshots`                       | Send `{ idempotency_key }`. Returns HTTP 201 and `{ snapshot_id, content }` with the exact preview text.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `POST /deals/{deal_id}/playbook-snapshots/{snapshot_id}/release` | Send `{ idempotency_key }` after the partner confirms that preview. Returns `{ snapshot_id }`. A changed preview returns `409 preview_changed`.                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `GET /deals/{deal_id}/playbook-snapshots`                        | Requires a direct partner session. Accepts no query parameters. Undeclared fields return 400 and caller authority fields return 403, including when sent together. Returns HTTP 200 with `Cache-Control: no-store` and `{ snapshots }` for a visible deal. Each released copy has `snapshot_id`, `released_at` in ISO 8601 UTC, and `released_by` as the releasing partner's slug. Orders copies by release time descending, then snapshot ID descending. A visible deal with no releases returns `{ snapshots: [] }`. Download a listed copy with `GET /deals/{deal_id}/playbook-snapshots/{snapshot_id}`. |
| `GET /deals/{deal_id}/playbook-snapshots/{snapshot_id}`          | Downloads the released UTF-8 text as `playbook.txt`. An unreleased copy or a snapshot belonging to another deal returns `404 not_found`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
