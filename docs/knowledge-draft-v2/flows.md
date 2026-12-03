# Knowledge draft confirmation flows

The contracts below describe the Gate 1 candidate. The owner questions identify branches that require a ruling before implementation. [Questions](questions.md)

| Step   | Input                                                                  | Result                                                                                       |
| ------ | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `KD-1` | A write-capable, opted-in Ask Doc turn and an explicit partner request | A strictly validated `knowledge_draft` proposal on the answer                                |
| `KD-2` | The owning partner reads that turn in a compatible app                 | An editable card with two explicit actions                                                   |
| `KD-3` | A confirmation request with an action, a UUID key, and optional edits  | A typed action and final draft input under the owner lock, or a refusal                      |
| `KD-4` | Valid final draft input and direct partner identity                    | A new `knowledge_item`, its `draft` revision, and its child rows inside the save transaction |
| `KD-5` | `save_draft`                                                           | A committed `draft` and a partner receipt                                                    |
| `KD-6` | `approve_live`                                                         | A committed `approved` revision or `reference` lesson and a partner receipt                  |
| `KD-7` | Knowledge review or a fresh Doc retrieval                              | The existing review and retrieval rules use the saved status and supersession edges          |
| `KD-8` | A repeat confirmation, a conflict, or chat reload                      | A replayed result, a refusal, or the saved card from the original receipt                    |

## KD-1 · Propose knowledge in Ask Doc

Extend `propose_save` and final answer validation with a strict `knowledge_draft` variant. The model tool prepares JSON. The completed turn stores the validated object in `doc_turn.answer.proposal` with `answer.kind = "answer"`. The tool and answer completion create zero Knowledge rows and zero confirmation receipts. Use it for explicit requests to capture brokerage knowledge. A second opinion remains read-only, and a dedicated record skill retains its current proposal allowlist. The Mac and hosted answer paths enforce the same validation.

```ts
type KnowledgeDraftProposal = {
	kind: "knowledge_draft";
	knowledge_kind: KnowledgeKind;
	revision: KnowledgeRevisionInput;
	scopes: ScopeInput[];
	topics: Slug[];
	sources: [SourceInput, ...SourceInput[]];
	gate_on?: GateAction[];
	concept_links?: ConceptLinkInput[];
	supersedes_item_ids?: UUID[];
};
```

| Input                 | Shape and constraints                                                                                                                                                                                                                                                                                                      |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `knowledge_kind`      | `playbook`, `rule_of_thumb`, `market_observation`, `lender_term`, `company_rule`, `doctrine`, `procedure`, `rubric`, or `lesson`. The partner draft door owns the existing kind list.                                                                                                                                      |
| `revision`            | Required nonblank `title`. Optional nullable `notes`, `measure`, `unit`, `amount`, `upper_amount`, `denominator`, `denominator_unit`, `age_band`, `vendor_party_id`, `loan_program`, and `expires_on`. The draft door owns the text, finite number or unsigned decimal string, slug, UUID, date, and nullable field rules. |
| `scopes`              | Array of strict scope objects. Each may contain nullable `deal_kind`, `practice_type`, `practice_stage`, `market_id`, `market_city`, `client_party_id`, `deal_id`, `workflow_id`, `todo_key`, `phase`, and `concept`. `phase` uses the existing eight-phase enum. SQL checks selector presence and scope combinations.     |
| `topics`              | Array of existing topic slugs. SQL enforces topic identity and uniqueness. Approval requires a topic.                                                                                                                                                                                                                      |
| `sources`             | Nonempty array. Each source contains exactly one of `locator`, `document_id`, `activity_id`, or `deal_id`. Optional `observed_on` uses a calendar date. The Engine checks access to record sources again when the partner confirms.                                                                                        |
| `gate_on`             | Optional unique subset of `advisory`, `email_draft`, `save_plan`, `deal_save`, and `document_draft`. Only `company_rule` can have a nonempty array. The writer places it on `revision.gate_on`. An omitted value becomes the existing empty-array default.                                                                 |
| `concept_links`       | Reserved optional array of `{ concept: Slug, enforcement: "advisory" \| "mandatory_read" }`. `Q-KD-1` covers nonempty values. A scope's `concept` and a concept link have distinct meanings.                                                                                                                               |
| `supersedes_item_ids` | Optional unique UUID array, normalized to lowercase. Each UUID identifies a predecessor item. The draft writer saves one edge per ID for the new revision. `Q-KD-2` covers lessons.                                                                                                                                        |

The proposal supplies content and selectors. The partner supplies the action, and the Engine assigns the item ID, version, status, identity, and approval dates. Required arrays remain explicit on the proposal. Use only current authorized record references for model-originated record sources. If Doc lacks a usable source, ask for one. An invalid model proposal follows the existing invalid-answer path. A write proposal on a second-opinion turn returns `422` through the existing read-only answer fence.

For Engine-first release, the proposed compatibility contract uses `knowledge_draft=1` on the app's Doc requests that start or return turns. This includes create, edit, and conversation history. The Engine records capability on a new eligible turn in existing turn context JSON. Claims and retries use that stored capability. Turn responses for older callers project the new proposal and receipt as `null`, leaving the answer text and legacy proposal kinds readable. A compatible owner sees the new variant, including after reload. The shared-chat `view` sets `answer.proposal` to `null` and omits the `confirmation` property. Owner history projects `confirmation` as a result object or `null`. See `Q-KD-3` for private evidence in the answer text itself. [Base app parser and routes](current-state.md)

## KD-2 · Render the partner card

The paired app extends the `proposal`, `confirmation`, and response schemas in `src/ui/doc-chat.tsx`. A `knowledge_draft` card has its own fields and never expects a generic Doc `target`. Show the proposed kind, revision content, scopes, topics, sources, gates, and predecessors. Use the existing inline card styling with **Save draft for review** as the primary action and **Approve live now** as the secondary action. Only an explicit selection can approve live. For a lesson, explain that live approval adds historical reference. Maintain the existing owner-only private edit state keyed by turn, and keep the original proposal available to compare against edited values.

The app freezes the selected action and submitted edits while a request is active. If a network or server failure leaves the result uncertain, retry the frozen request and key. If a definitive validation failure leaves the card pending, keep the edits and allow correction with a new key. While the outcome is uncertain, the card offers retry or reconciliation via chat reload before accepting a different action. The app displays the saved card in chat and gives the partner a link to the exact Knowledge revision.

## KD-3 · Validate and lock the confirmation

`POST /api/engine/doc/turns/:id/confirmation` accepts this new variant on a knowledge card. The existing request shape still applies to existing cards.

```ts
type ConfirmKnowledgeDraft = {
	idempotency_key: UUID;
	action: "save_draft" | "approve_live";
	edits?: Partial<{
		revision: Partial<KnowledgeRevisionInput>;
		scopes: ScopeInput[];
		topics: Slug[];
		sources: SourceInput[];
		gate_on: GateAction[];
		concept_links: ConceptLinkInput[];
		supersedes_item_ids: UUID[];
	}>;
};
```

Load the stored proposal by turn ID and `ACTING_USER` under the existing `FOR UPDATE` lock. Check that the answered turn has a matching, unconfirmed `knowledge_draft`. Merge `edits.revision` field by field. Each supplied array replaces the stored array, including `[]` where the final schema permits it. Omitted properties retain the stored values. Explicit `null` clears only nullable revision fields. Validate the final object with the same schema as the proposal. The proposal kind and `knowledge_kind` stay fixed. The request has no keys for actor, status, dates, item ID, or version. Authorization and action choice come from the partner confirmation request.

| Condition                                                                            | Outcome                                                                                   |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| Invalid or missing session                                                           | Existing partner-session refusal. A job has no confirmation route.                        |
| Invalid turn UUID or turn outside the caller's ownership                             | `404 not_found`                                                                           |
| Malformed JSON                                                                       | `400 invalid_json`                                                                        |
| Missing or unsupported action, unknown request or edit keys, or invalid edited shape | `400 missing_required` or `400 invalid_field_value` with offending fields where available |
| Missing proposal or action on a different proposal kind                              | `409 no_proposal`                                                                         |
| Prior confirmation with another key                                                  | `409 already_confirmed`                                                                   |
| Same key with a different action, turn, or edits                                     | `409 key_reuse`                                                                           |
| Record source fails the caller access check                                          | `422 knowledge_source_unavailable`                                                        |
| SQL integrity rule rejects a final draft or approval                                 | `422 database_refused_the_statement`                                                      |
| `decide_knowledge_revision` reports a stale status or version                        | `409 version_conflict`, following Knowledge review                                        |
| Nonempty concept links, lesson predecessor IDs, or private evidence                  | `Q-KD-1`, `Q-KD-2`, and `Q-KD-3` govern these branches.                                   |

The existing save door treats a missing write binding or an unclassified database failure as `503 database_unavailable`. Refusals during the write throw through the save transaction. No failed attempt consumes the card or writes a receipt.

## KD-4 · Write the draft once

Reuse the create path in `engine/knowledge/drafts.ts` as a transaction-scoped writer. Call it inside `answerNextSave` without making a second HTTP request or receipt. The new item follows the existing create route. A replacement creates a new item with explicit predecessor IDs. The proposal carries no existing item and expected version pair for editing that item's revision chain. The existing `/knowledge/:item/revisions` route still edits a draft version from Knowledge.

| Record                     | Saved data                                                                                                                                                      |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `knowledge_item`           | Generated UUID `id`, `kind = knowledge_kind`, and the existing shared create path's `private_to_user_id = null`. `Q-KD-3` covers private evidence.              |
| `knowledge_revision`       | `(item_id uuid, version positive integer)`, validated revision fields, `gate_on text[]`, and initial `status = 'draft'`. The database assigns the next version. |
| `knowledge_scope`          | One row per scope with `(item_id, version)`, including optional `phase` and `concept`.                                                                          |
| `knowledge_revision_topic` | One row per selected topic slug keyed to `(item_id, version)`.                                                                                                  |
| `knowledge_source`         | One row per source with generated UUID, `(item_id, version)`, its single locator or foreign key, and optional `observed_on date`.                               |
| `knowledge_supersession`   | One row per predecessor with `(item_id uuid, version integer, supersedes_item_id uuid)`. Existing guards enforce visibility, matching privacy, and acyclicity.  |

`answerNextSave` uses the direct partner's `app_user` ID and the `engine` role. `knowledge_partner()` requires an account partner with no job stamp. Source checks use that same transaction and identity. SQL owns scope, measure, source, topic, and supersession invariants. `Q-KD-1` records the separate write boundary for `knowledge_concept_link`.

## KD-5 · Save draft for review

Keep the new revision in `draft`. Commit the draft rows, `doc_turn.confirmation_key`, and the partner-scoped `save_receipt` together. The card reads **Saved as draft** and links to the existing `/knowledge?item=<uuid>&version=<integer>` review page. Knowledge can submit the draft later through its existing decision route. Doc guidance search and full reads exclude it. Predecessor visibility follows their current live revisions.

## KD-6 · Approve live now

In the same transaction as `KD-4`, call `decide_knowledge_revision(item_id, version, 'draft', 'proposed')`, then `decide_knowledge_revision(item_id, version, 'proposed', 'approved', day, day)`. Use `knowledge_business_day()` for both dates, which makes the revision effective today in the existing business timezone. The database sets `approved_by_user_id` to the confirming partner and `approved_at` to its statement timestamp. Existing source-date, scope, topic, and kind checks still apply.

For a `lesson`, call `decide_knowledge_revision(item_id, version, 'draft', 'reference')`. The row has null approval dates and approver fields. The save receipt and normal change stamps identify the confirming partner. The app renders **Saved as historical reference**. `Q-KD-2` covers a lesson with predecessor IDs.

Commit the final status, draft rows, turn key, and receipt together. The `proposed` state is internal to this transaction. A failed SQL statement or deferred check rolls back every row, including the turn key and receipt.

## KD-7 · Read the saved knowledge

Knowledge review shows the exact revision, its status, scopes, sources, topics, gates, and predecessor IDs. Doc's ranked search and full-item reads reuse the landed `#1819` retrieval implementation when the paired feature ships. An eligible `approved` revision becomes live on commit. Its exact current revision can suppress predecessor items in `live_knowledge_revision` when the replacement is effective, unexpired, and visible to the reader. A draft leaves the predecessor eligible. If the replacement ceases to qualify, the SQL function evaluates the predecessor on its own eligibility again. Existing full-read citation rules and earlier knowledge citations still apply. [Brokerage retrieval contract](../brokerage-knowledge/flows.md)

A `reference` lesson uses the existing historical-lesson retrieval branch. It remains separate from current guidance and the approved-revision supersession query. A reference row alone never suppresses a predecessor at the pin.

## KD-8 · Return, replay, and reload the receipt

A committed request returns HTTP `200` with the existing `{ result }` envelope. The receipt's result is one of these action and status pairs.

```ts
type KnowledgeDraftResult = {
	kind: "knowledge_draft";
	item_id: UUID;
	version: number; // Positive integer
	href: string; // /knowledge?item=<uuid>&version=<integer>
} & (
	| { action: "save_draft"; status: "draft" }
	| { action: "approve_live"; status: "approved" | "reference" }
);
```

The confirmation door keeps `verb = 'doc-confirmation'`, `knowledge_user_id = ACTING_USER`, and the existing partner receipt scope. The hash includes the stamp, turn ID, explicit action, and edits. A matching receipt replays `result` with top-level `replayed: true` before acquiring the turn lock. A distinct key on the same confirmed turn reaches `409 already_confirmed`. Concurrent submissions can commit only one result. On reload, the app uses `turn.confirmation` from the original receipt and renders its action and saved status. Later decisions appear on the linked Knowledge record.
