# Pinned starting state

The starting commit is `550a25b0bb20008539379ac2fc59d28b24c3a2bc`, fetched from `origin/main`. The projection reads Git objects at that commit. It establishes which code and migrations are shipped. The live database's active release is resolved at claim time.

## Keep-or-drop reconciliation

| Unit                          | Evidence at the pin                                                                                                                                                                                                                                                                                                                     | Recommended disposition                                                                                                                                                                                                                                                                                                        |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| O1 publication and definition | `schema/add-ontology.sql` seeds `open-deals-1`, business and physical catalog mappings, and the approved `open_deals` revision 1. The board already has **What counts?** and a live definition read.                                                                                                                                    | Keep the catalog, metric, definition door, and board entry point.                                                                                                                                                                                                                                                              |
| O2 publication and inventory  | `schema/add-ontology-connections.sql` installs the published-only view. The separate `approve-ontology-connections.sql` publishes `connections-1` after exact-version approval. It copies the prior active members and adds the reader privilege binding. The Engine reads active or exact published inventory with `?release=`.        | Keep the install, approval, and historical inventory. `connections-1` is a shipped successor definition. Which successor is active in a deployed database is independent of the Git pin.                                                                                                                                       |
| O2 named traversal gap        | The seed maps physical foreign keys and concepts. The fixed `deal_client` and `deal_listing_agents` keys from the design are absent from the seed. Existing client, deal, and Knowledge readers implement underlying behavior. The signed-in inventory UI, snapshot cutover, and phase guards are outside the mounted Engine inventory. | Add the Doc-required named members and fixed read bindings to an approved successor. Carry role and access checks forward. Leave inventory rendering and link cutover, unrelated guards, and generalized traversal with their own work. Include an existing phase requirement only where its database binding already applies. |
| O3 shared metric              | `readOpenDeals` implements revisions 1 and 2. Revision 2 has separate propose and approve SQL. Monday review uses the Home scope. The next-schema team board and Own Claude's team read use `readLocalOpenDeals`. Current National Accounts headline comes through the board rows. The inventory and definition routes exist.           | Reuse existing count, scopes and result. Bind the Doc read to its claim's member. Preserve existing counts and compare same-scope, same-day inputs for board, Home, National Accounts, and any already-wired consumer.                                                                                                         |
| O3 remaining consumer wiring  | There is no `read_metric` in Doc's registered tool list, and no claim map or persistent ontology pin. The older active-only metric definition read is insufficient for an in-flight older lease or exact historical readback.                                                                                                           | Add the Doc claim consumer, exact-member reader, and turn citation. Leave unrelated job changes, new metric meanings, and unsupported scopes outside this batch.                                                                                                                                                               |
| S4 and Knowledge S13          | Current Doc tools provide exact `find` and `read`, and registered `read_playbook` and `read_guidance`. Completion saves `doc_knowledge_revision` pins.                                                                                                                                                                                  | Keep these read and pin contracts. Add published-path evidence and protect the existing read budget and topic rules.                                                                                                                                                                                                           |
| S5 confirmation               | The exact mailbox read checks `email_mailbox` and review access. The confirmation door locks the owner turn, keeps an existing same-conversation draft, and uses an idempotent partner receipt. Replay returns the stored answer directly through the generic save door.                                                                | Keep write identity, idempotency, existing draft wording, and exact review. Project both initial responses and replays against current access. A check confined to the change callback misses replay.                                                                                                                          |
| S9 signed-in projection       | The chat read has context-specific projections, and `hideMailAnswerReviewLinks` can clear email review hrefs. There is no reply basis or general whole-answer access-loss projection for reply draft evidence.                                                                                                                          | Extend the existing response assembly to cover free text, proposal, evidence and receipt. Keep private data for checks and replay. Omit inaccessible or duplicate evidence from the response without retargeting.                                                                                                              |
| S9 later claim and App        | Continuity already tracks observed sources for reuse, has fresh and fallback history, and does special context projection. The App has `ProposalEditor` and `SavedProposal`.                                                                                                                                                            | Extend the existing provenance and reuse checks. Reuse the card entry points for the disclosure and keep pre-S9 turns readable.                                                                                                                                                                                                |

## Mounted entry points

| Entry                                                                                            | Baseline behavior                                                                                                    |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `GET /api/engine/ontology/connections`                                                           | Published inventory. Optional exact `release` key. Missing exact release returns 404. No active release returns 503. |
| `GET /api/engine/ontology/definitions/open_deals`, `GET /api/engine/ontology/metrics/open_deals` | Active definition and typed-scope count. An unavailable definition returns 503.                                      |
| `GET /api/engine/deals?workspace=team`, current Monday review, Own Claude team read              | Reuse the current Local Deals or Home count. The deal rows and Monday items survive a metric being unavailable.      |
| `POST /api/engine/doc/turns`, `GET /api/engine/doc/conversations/:id`                            | Start a private turn and reopen its conversation through the signed-in Doc routes.                                   |
| Doc Link claim and completion, chat backup, `registerDocTools`                                   | Lease existing chat work and pass ordinary sources through the existing tool session and answer validator.           |
| `POST /api/engine/doc/turns/:id/confirmation`                                                    | Signed-in owner confirmation for the exact proposal with optional edits and an idempotency key.                      |
| Ask Doc and reply review                                                                         | Proposed and saved card views. The review link identifies the exact draft. Submission stays in reply review.         |

## Executable source inventory

Each row is `id|repo|expected|path|extended regex`. Extract the Bash block below to run it without editing the repository.

```text
O1-SEED|engine|present|schema/add-ontology.sql|values \('open_deals', 1, 'open_deals.v1'
O1-BOARD|engine|present|app/pipeline.html|What counts
O2-VIEW|engine|present|engine/ontology/connections.ts|next_partner.ontology_connections
O2-PUBLISH|engine|present|schema/approve-ontology-connections.sql|set active = true where key = 'connections-1'
O2-HISTORY|engine|present|engine/ontology/routes.ts|release === undefined \? 503 : 404
O2-NAMED-PATHS|engine|absent|schema/add-ontology.sql|'deal_(client|listing_agents)'
O2-APP|engine|absent|app/src|/ontology/connections
O3-REV2|engine|present|schema/approve-open-deals-ontology.sql|values \('open-deals-2', 'metric', 'open_deals', 2\)
O3-REGISTERED|engine|present|engine/ontology/open-deals.ts|export async function readOpenDeals\(
O3-HOME|engine|present|engine/monday-review/read.ts|readOpenDeals\(db, \{ surface: "home" \}
O3-BOARD|engine|present|engine/deals/routes.ts|await readLocalOpenDeals\(db, headline\)
O3-OWN|engine|present|engine/own-claude/reads.ts|await readLocalOpenDeals\(db\)
S8-METRIC|engine|absent|engine/doc-tools.ts|"read_metric"
S8-MAP|engine|absent|engine/doc-queue.ts|ontology_(release|publication)
S8-PINS|engine|absent|schema|create table( if not exists)? doc_ontology_revision
S8-KNOWLEDGE|engine|present|engine/doc-queue.ts|insertInto\("doc_knowledge_revision"\)
S8-HISTORY|engine|absent|engine/doc.ts|ontology.*(citation|revision)
S9-MAIL|engine|present|engine/doc-mail.ts|where\("mailbox.user_id", "=", userId\)
S9-SAVE|engine|present|engine/doc-confirmation.ts|confirmed_doc_turn_id: turn_id
S9-REPLAY|engine|present|engine/next-save.ts|return \{ replayed: true, \.\.\.prior.answer \}
S9-BASIS|engine|absent|engine/doc-tools.ts|proposal_basis|why_doc_acted
S9-PROJECTION|engine|present|engine/doc.ts|projectTurnContexts\(tx, turns\)
S9-CONTINUITY|engine|present|engine/doc-queue.ts|parseProviderSources\(candidate.observed_sources\)
S9-APP|engine|present|app/src/ui/doc-chat.tsx|function SavedProposal\(
S9-DISCLOSURE|engine|absent|app/src/ui/doc-chat.tsx|Why Doc acted
```

````bash
set -euo pipefail
root=$(git -C "${1:-.}" rev-parse --show-toplevel)
drawing=${2:-"$root/docs/doc-ontology-reasoning/current-state.md"}
pin=550a25b0bb20008539379ac2fc59d28b24c3a2bc

if ! rows=$(awk '
	$0 == "```text" { count++; open = 1; next }
	open && $0 == "```" { open = 0; next }
	open { print }
	END { if (count != 1 || open) exit 1 }
' "$drawing"); then
	echo "FAIL probe fence: expected one closed text fence" >&2
	exit 1
fi
expected_ids="O1-SEED O1-BOARD O2-VIEW O2-PUBLISH O2-HISTORY O2-NAMED-PATHS O2-APP O3-REV2 O3-REGISTERED O3-HOME O3-BOARD O3-OWN S8-METRIC S8-MAP S8-PINS S8-KNOWLEDGE S8-HISTORY S9-MAIL S9-SAVE S9-REPLAY S9-BASIS S9-PROJECTION S9-CONTINUITY S9-APP S9-DISCLOSURE"
ids=$(printf '%s\n' "$rows" | cut -d '|' -f 1 | paste -sd ' ' -)
if [[ "$ids" != "$expected_ids" ]]; then
	echo "FAIL ordered probe IDs" >&2
	exit 1
fi

count=0
while IFS='|' read -r id repo expected path pattern; do
	[[ "$repo" == engine && "$expected" =~ ^(present|absent)$ && -n "$pattern" ]]
	git -C "$root" cat-file -e "$pin:$path"
	actual=present
	if git -C "$root" grep -q -E -e "$pattern" "$pin" -- "$path"; then
		:
	elif [[ $? -eq 1 ]]; then
		actual=absent
	else
		echo "FAIL $id: git grep failed" >&2
		exit 1
	fi
	if [[ "$actual" != "$expected" ]]; then
		echo "FAIL $id: expected $expected, found $actual" >&2
		exit 1
	fi
	count=$((count + 1))
done <<< "$rows"
printf 'PASS %s: %d/%d source probes\n' "$pin" "$count" "$count"
````

## Negative controls

Use temporary copies of this file. Preserve the pinned commit in each run.

1. Flip `S8-METRIC` from absent to present. The exact ID must fail the source check.
2. Remove the text fence and its body. The verifier must fail before any probes.
3. Drop the `S9-APP` data row, leaving the fence intact. The ordered ID check must fail before any probes.

[Gate 1 proof and exact output](README.md#gate-1-proof)
