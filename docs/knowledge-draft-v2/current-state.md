# Current state and base reconciliation

The schema prerequisite is `700aa61951bb9baaefde4c6536dd267dd1862af6`, the tested `#1818` schema lane for `#1817`. The drawing branch starts one commit later at `db077cb0aa2074d4188ed57b9020bc42dcaf5390` (`#1819` retrieval). The paired app inventory uses its local `origin/main` at `c846c4366b35cbf6739510407d5b4fae131aab56`. Before build dispatch, repeat the inventory against the actual integration base for all `#1817` work and reconcile differences. The source probes below read immutable Git objects. They establish the code inventory and permissions declared at those pins. The paired tests in [Verification](verification.md) exercise runtime behavior later.

## Keep-or-drop recommendations

| Unit                     | Evidence at the pin                                                                                                                                                                                    | Recommendation for owner approval                                                                                                                          |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `KD-1` proposal tools    | `propose_save` normalizes known kinds. Final answer validation refuses write payloads on second opinions. `knowledge_draft` is absent.                                                                 | Keep restrictions and current kinds. Add the scoped variant in the general Doc flow.                                                                       |
| `KD-2` app parser        | Both proposal and receipt use strict discriminated kinds. The app rejects a Doc response containing an unknown kind. It already supports `/knowledge?item=…&version=…`.                                | Keep the typed parser and link. Add a new card and opt-in projection so the Engine can ship first.                                                         |
| `KD-3` confirmation door | The existing partner route accepts `idempotency_key` and `edits`, then locks the owning partner's turn. The receipt is partner scoped. The route has legacy fallback branches.                         | Keep route, lock, receipt, and legacy behavior. Add a strict action variant for the knowledge card.                                                        |
| `KD-4` draft writer      | Partner create and edit routes write revision children, including `phase`, `concept`, `gate_on`, and supersession. Creation produces a shared item. Concept links have only `SELECT` for Engine roles. | Reuse the create path and SQL constraints. Keep the read-only concept link grant and resolve `Q-KD-1`. Confirm the scope for private evidence in `Q-KD-3`. |
| `KD-5` review            | Knowledge reads project gates, scopes, and predecessors. The existing decision route handles submission and approval.                                                                                  | Keep existing review and let a saved draft enter through the existing exact-revision link.                                                                 |
| `KD-6` direct approval   | SQL permits a direct partner to submit then approve. For a lesson the transition is `draft → reference`. The SQL decision helper and draft writer are separate at the pin.                             | Keep transition and date checks. Compose the calls inside the existing confirmation transaction.                                                           |
| `KD-7` visibility        | `live_knowledge_revision` suppresses a predecessor only when the edge points to the current qualifying replacement revision. `#1819` adds ranked retrieval with a separate historical-lesson branch.   | Keep retrieval semantics and resolve `Q-KD-2`. No removals from the pinned prerequisite.                                                                   |
| `KD-8` saved card        | `saveNextChange` hashes the request, replays same-key saves, and refuses mismatches. Chat history projects the receipt by `confirmation_key`.                                                          | Keep existing receipt, replay, and reload paths. Include the action and edits in the new variant's hash input.                                             |

`#1819` modifies `src/doc-tools.ts` and its tests above the schema pin. Start Engine implementation on a base that preserves ranked search, full-item reads, read budgets, and any intervening `#1817` gates. Merge the new variant into that code. The App pin is an inventory reference for the distributed contract. [Lane order](lanes.md)

## Mounted routes at the pin

| Route                                                                                                                             | Mount and authorization                                                                                                | Existing entry point                                                                                |
| --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `POST /api/engine/doc/turns`                                                                                                      | `worker.ts` mounts `docRoutes()` under `partnerApp` with the partner-session middleware.                               | `doc.ts` parses and reserves a turn.                                                                |
| `GET /api/engine/doc/conversations/:id`                                                                                           | Same partner mount. History reads filter by `ACTING_USER`.                                                             | `doc.ts` reads answer and receipt projection.                                                       |
| `POST /api/engine/doc/conversations/:id/turns/:turn/edit`                                                                         | Same partner mount.                                                                                                    | `doc.ts` reserves a replacement turn through the Ask path.                                          |
| `POST /api/engine/doc/turns/:id/confirmation`                                                                                     | Same partner mount with `userStamp`.                                                                                   | `doc-confirmation.ts` calls `answerNextSave` with a partner receipt.                                |
| `POST /api/engine/doc/link/claim`, `POST /api/engine/doc/link/result`, and `/api/engine/doc/mcp`                                  | The Worker mounts the Doc Link doors directly. Claim and tool authorization is independent of the partner app session. | These doors run the tools and complete an answer. Partner confirmation stays on its separate route. |
| `POST /api/engine/knowledge/drafts` and `POST /api/engine/knowledge/:item/revisions`                                              | `partnerApi.route("/api/engine", knowledgeDrafts)` under `userStamp`. The handlers require a user stamp.               | `knowledge/drafts.ts` creates a shared item draft or writes another draft version.                  |
| `GET /api/engine/knowledge`, `GET /api/engine/knowledge/:item/:version`, and `POST /api/engine/knowledge/:item/:version/decision` | `partnerApi.route("/api/engine", knowledgeReview)` under `userStamp`. The decision handler requires a user stamp.      | `knowledge/review.ts` reads or decides a revision.                                                  |

## Source inventory probes

Each line declares `id`, `repo`, `present` or `absent`, `path`, and extended regex. `engine` uses the schema prerequisite, `retrieval` uses the documented #1819 overlay, and `app` uses the paired app pin. The verifier checks the fence and the complete ordered ID list before reading source. It treats Git errors as failures. Run the Bash block with this Markdown path as the first argument, the Engine checkout as the second, and the app checkout as the third. [Exact commands](verification.md#rerun-the-gate-1-checks)

```text
KD-1-tool|engine|present|src/doc-tools.ts|"propose_save"
KD-1-answer|engine|present|src/doc-tools.ts|export function validateDocAnswer
KD-1-opinion-fence|engine|present|src/doc-tools.ts|Object\.hasOwn\(context, "second_opinion_of"\)
KD-1-proposal-absent|engine|absent|src/doc-tools.ts|knowledge_draft
KD-1-mcp-mount|engine|present|src/worker.ts|app\.all\("/api/engine/doc/mcp"
KD-2-app-proposal|app|present|src/ui/doc-chat.tsx|const proposal = z\.discriminatedUnion\("kind"
KD-2-app-confirmation|app|present|src/ui/doc-chat.tsx|const confirmation = z\.discriminatedUnion\("kind"
KD-2-app-card-absent|app|absent|src/ui/doc-chat.tsx|knowledge_draft
KD-2-app-link|app|present|src/ui/doc-chat.tsx|/knowledge\?item=\$
KD-3-doc-mount|engine|present|src/worker.ts|partnerApp\.route\("/api/engine/doc", docRoutes\(\)\)
KD-3-session|engine|present|src/worker.ts|partnerApp\.use\("/api/engine/\*", requirePartnerSession\)
KD-3-confirmation-route|engine|present|src/doc.ts|\.post\("/turns/:id/confirmation", userStamp, confirmDocSave\)
KD-3-lock|engine|present|src/doc-confirmation.ts|where id = \$\{turn_id\} and owner_user_id = \$\{ACTING_USER\} for update
KD-3-action-absent|engine|absent|src/doc-confirmation.ts|save_draft|approve_live
KD-4-drafts-mount|engine|present|src/worker.ts|partnerApi\.route\("/api/engine", knowledgeDrafts\)
KD-4-draft-writer|engine|present|src/knowledge/drafts.ts|function writeDraft\(
KD-4-source-check|engine|present|src/knowledge/drafts.ts|knowledge_source_accessible\(activity_id, document_id\)
KD-4-scope-fields|engine|present|src/knowledge/drafts.ts|workflow_id, todo_key, phase, concept
KD-4-gates|engine|present|schema/next.sql|constraint knowledge_revision_gate_on_check
KD-4-supersession-write|engine|present|src/knowledge/drafts.ts|insert into knowledge_supersession \(item_id, version, supersedes_item_id\)
KD-4-supersession-privacy|engine|present|schema/next.sql|constraint = 'knowledge_supersession_privacy'
KD-4-concept-read-grant|engine|present|schema/next.sql|grant select on knowledge_concept_link to engine, engine_reader
KD-4-concept-write-absent|engine|absent|schema/next.sql|grant .*(insert|update|delete|all).* on (table )?knowledge_concept_link
KD-5-review-mount|engine|present|src/worker.ts|partnerApi\.route\("/api/engine", knowledgeReview\)
KD-5-review-basics|engine|present|src/knowledge/review.ts|"r\.gate_on"
KD-5-review-supersedes|engine|present|src/knowledge/review.ts|as\("supersedes"\)
KD-6-sql-decision|engine|present|schema/next.sql|create function decide_knowledge_revision\(
KD-6-partner-only|engine|present|schema/next.sql|and nullif\(current_setting\('engine.job', true\), ''\) is null
KD-6-lesson-transition|engine|present|schema/next.sql|item\.kind = 'lesson' and new\.status = 'reference'
KD-6-atomic-path-absent|engine|absent|src/doc-confirmation.ts|decide_knowledge_revision
KD-7-current-status|engine|present|schema/next.sql|r\.status in \('approved', 'retired'\) and r\.effective_on <= on_day
KD-7-live-suppression|engine|present|schema/next.sql|cross join lateral current_knowledge_revision\(s\.item_id, on_day\) newer
KD-7-ranked-tool|retrieval|present|src/doc-tools.ts|"search_knowledge"
KD-7-lesson-retrieval|retrieval|present|src/doc-knowledge.ts|i\.kind = 'lesson' and status = 'reference'
KD-8-receipt-replay|engine|present|src/next-save.ts|return \{ replayed: true, \.\.\.prior\.answer \}
KD-8-receipt-scope|engine|present|src/doc-confirmation.ts|partnerReceipt: true
KD-8-history-receipt|engine|present|src/doc.ts|from save_receipt where idempotency_key = t\.confirmation_key
KD-8-shared-proposal|engine|present|src/doc-reads.ts|sources, proposal: null
```

````bash
#!/usr/bin/env bash
set -euo pipefail

spec=${1:?Pass current-state.md}
engine=${2:?Pass the Engine checkout}
app=${3:?Pass the app checkout}
engine_pin=700aa61951bb9baaefde4c6536dd267dd1862af6
retrieval_pin=db077cb0aa2074d4188ed57b9020bc42dcaf5390
app_pin=c846c4366b35cbf6739510407d5b4fae131aab56

fail() { printf 'FAIL %s\n' "$*" >&2; exit 1; }

rows=$(awk '
  /^```text[[:space:]]*$/ { count++; inside = 1; next }
  inside && /^```[[:space:]]*$/ { inside = 0; next }
  inside { print }
  END { if (count != 1 || inside) exit 1 }
' "$spec") || fail 'expected exactly one closed text probe fence'

expected_ids=(
  KD-1-tool KD-1-answer KD-1-opinion-fence KD-1-proposal-absent KD-1-mcp-mount
  KD-2-app-proposal KD-2-app-confirmation KD-2-app-card-absent KD-2-app-link
  KD-3-doc-mount KD-3-session KD-3-confirmation-route KD-3-lock KD-3-action-absent
  KD-4-drafts-mount KD-4-draft-writer KD-4-source-check KD-4-scope-fields KD-4-gates
  KD-4-supersession-write KD-4-supersession-privacy KD-4-concept-read-grant KD-4-concept-write-absent
  KD-5-review-mount KD-5-review-basics KD-5-review-supersedes
  KD-6-sql-decision KD-6-partner-only KD-6-lesson-transition KD-6-atomic-path-absent
  KD-7-current-status KD-7-live-suppression KD-7-ranked-tool KD-7-lesson-retrieval
  KD-8-receipt-replay KD-8-receipt-scope KD-8-history-receipt KD-8-shared-proposal
)
expected=$(printf '%s\n' "${expected_ids[@]}")
actual=$(printf '%s\n' "$rows" | cut -d '|' -f 1)
[[ "$actual" == "$expected" ]] || fail 'ordered probe ID list differs'

count=0
while IFS='|' read -r id repo wanted path pattern; do
  case "$repo" in
    engine) root=$engine; commit=$engine_pin ;;
    retrieval) root=$engine; commit=$retrieval_pin ;;
    app) root=$app; commit=$app_pin ;;
    *) fail "$id invalid repo $repo" ;;
  esac
  [[ "$wanted" == present || "$wanted" == absent ]] || fail "$id invalid expectation"
  [[ -n "$path" && -n "$pattern" ]] || fail "$id incomplete probe"
  git -C "$root" cat-file -e "$commit:$path" || fail "$id missing base file"
  if git -C "$root" grep -q -E -e "$pattern" "$commit" -- "$path"; then
    found=present
  else
    [[ $? == 1 ]] || fail "$id git grep failed"
    found=absent
  fi
  [[ "$wanted" == "$found" ]] || fail "$id expected $wanted, found $found"
  count=$((count + 1))
done <<< "$rows"
printf 'PASS %d/%d source probes\n' "$count" "${#expected_ids[@]}"
````

## Negative controls

| Control            | Change to a temporary copy                                | Required output                                            |
| ------------------ | --------------------------------------------------------- | ---------------------------------------------------------- |
| Invert expectation | Change `KD-1-proposal-absent` from `absent` to `present`. | `FAIL KD-1-proposal-absent expected present, found absent` |
| Remove fence       | Remove the whole `text` block, including its delimiters.  | `FAIL expected exactly one closed text probe fence`        |
| Drop row           | Remove `KD-1-tool` and leave the fence intact.            | `FAIL ordered probe ID list differs`                       |
