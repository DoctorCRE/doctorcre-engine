# Verify the drawing and paired feature

## Rerun the Gate 1 checks

Run these commands from the Engine root. Set `app` to a checkout containing the paired app pin in [Current state](current-state.md). The second command block requires each negative control to exit `1` with its expected line.

```bash
spec=docs/knowledge-draft-v2/current-state.md
app=/path/to/doctorcre-app
scratch=$(mktemp -d)
awk '/^`+bash$/ { p=1; next } p && /^`+$/ { exit } p' "$spec" > "$scratch/probe"
test -s "$scratch/probe" && bash "$scratch/probe" "$spec" "$PWD" "$app"
```

````bash
sed 's/^KD-1-proposal-absent|engine|absent|/KD-1-proposal-absent|engine|present|/' \
  "$spec" > "$scratch/inverted.md"
awk '/^```text$/ { p=1; next } p && /^```$/ { p=0; next } !p' \
  "$spec" > "$scratch/no-fence.md"
sed '/^KD-1-tool|/d' "$spec" > "$scratch/dropped.md"

expect_failure() {
  local output status
  status=0
  output=$(bash "$scratch/probe" "$1" "$PWD" "$app" 2>&1) || status=$?
  printf '%s\n' "$output"
  [[ "$status" == 1 && "$output" == "$2" ]]
}

expect_failure "$scratch/inverted.md" 'FAIL KD-1-proposal-absent expected present, found absent' &&
expect_failure "$scratch/no-fence.md" 'FAIL expected exactly one closed text probe fence' &&
expect_failure "$scratch/dropped.md" 'FAIL ordered probe ID list differs'
````

Run `npx biome ci docs/knowledge-draft-v2/` with the repository's Biome version. Scan the drawing, the SVG labels, and the HTML text for real names, records, contact details, and secrets. The checked-in HTML embeds the Mermaid renderings and runs offline. Compare each embedded diagram with its sibling SVG.

Render the three source charts through Foreman's `render.mjs` using Mermaid ELK with `htmlLabels: false`. Check edge label overlap and connectors through labels or unrelated nodes. Also check for distinct connector intersections. Open the standalone HTML, switch among all seven views, and exercise the controls on each diagram. [Interactive blueprint](index.html)

## Paired synthetic scenario

Use the normal app-to-Engine routes, a disposable migrated database, and two synthetic partner sessions. Seed a shared, current approved `company_rule` called “Check renewal notices,” a topic `renewal_review`, and the `renewal_posture` concept. Use the pinned database clock's business day in assertions. Use synthetic locators such as `Training note, page 2`. The test runs against a future candidate after the owner answers the open questions. [Questions](questions.md)

| Checkpoint                                                                               | Expected observation                                                                                                                                                                                     |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `KD-1` Propose a replacement titled “Confirm the renewal notice window”                  | The answer stores the proposal and predecessor ID. The proposal alone produces zero new Knowledge rows or receipts.                                                                                      |
| `KD-2` Edit the title and select **Save draft for review**                               | The card shows both actions and the exact scope and source. The request contains the edit and the selected action.                                                                                       |
| `KD-3`–`KD-5` Read the result from chat and Knowledge                                    | The receipt points to a `draft` with the edited title and saved children. Search and full read exclude the draft. The predecessor stays eligible.                                                        |
| `KD-6` Use a second proposal for the same predecessor and select **Approve live now**    | Exactly one new revision becomes `approved` on the business day. Its approval and receipt identify the second proposal's confirming partner. No committed reader sees its intermediate `proposed` state. |
| `KD-7` Search and read the revision from another opted-in owner turn                     | Eligible guidance returns the approved replacement. The predecessor is suppressed. The full read registers the exact revision as citation evidence.                                                      |
| `KD-6`, `KD-7` Approve a separate lesson                                                 | The lesson becomes `reference`. Eligible historical retrieval labels it as a lesson. Current guidance excludes it.                                                                                       |
| `KD-8` Repeat the original approval after simulating a lost response and reload the chat | Identical key, action, and overrides replay the original result. The chat shows the saved card and its exact Knowledge link. Row counts stay constant.                                                   |

## Project the paired response contracts

| Query or demand               | Assertion on the integrated candidate                                                                                                                                                                                           |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner history, compatible app | `answer.proposal.kind = 'knowledge_draft'`. Before save, `confirmation = null`. After save, the projected confirmation matches the receipt's `result`. The app parser accepts both.                                             |
| Owner history, old app        | Both new card fields project as `null` where applicable. The text and existing card kinds still pass the old parser. Cover turn responses from create, edit, and reload.                                                        |
| Shared chat and other partner | Shared chat has no proposal or receipt. Confirmation by a different partner receives `404 not_found` without modifying either partner's records.                                                                                |
| Model or job                  | The model can produce proposal JSON only. A second opinion refuses it. A job identity cannot commit a direct Knowledge decision.                                                                                                |
| Edits and source access       | Omitted values persist, `notes: null` clears it where allowed, and explicit array replacement works. An empty source array fails validation. Revoke record access after proposal and expect `422 knowledge_source_unavailable`. |
| Deferred database refusal     | Omit the required approval topic and request `approve_live`. Verify neither item nor revision, children, receipt, nor turn confirmation key commits. Correct the input and confirm the still-open card.                         |
| Competing saves               | Submit both actions with different keys to one turn. Exactly one commits. The other gets `409 already_confirmed`. After a commit, changing the action or edits under the same key gets `409 key_reuse`.                         |
| Supersession predicates       | Verify that only the exact qualifying replacement revision suppresses the predecessor. A draft, a reference row, or an inaccessible replacement leaves the predecessor eligible under the existing read function.               |
| Response shape                | HTTP `200` is `{ result }`. Replay adds top-level `replayed: true`. `result` has `kind`, the matching `action` and `status`, UUID `item_id`, positive integer `version`, and the existing exact-revision link.                  |

Use the Engine's `npm run check` and the app's existing Doc chat test path on the integrated candidate. Run the paired flow through the actual card and routes before the coordinator requests merge approval.
