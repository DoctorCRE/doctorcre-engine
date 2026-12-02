# Reconcile the starting commit

The engine pin is `9a51a442b7fc895676c301cdf7a9059e506d3ed9`, the `origin/main` commit that introduced clause comments, scalar deal restore, and since-last-visit history in [#1816](https://github.com/DoctorCRE/doctorcre-engine/pull/1816). The probes below read Git objects from that commit regardless of the checked-out branch or the current value of `origin/main`. All twelve target steps have implementation work at the pin.

## Keep or drop

| Unit                      | Evidence at the pin                                                                                                                                                                                                                                                             | Recommended disposition                                                                                                                                             |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MC-1 AppThread            | `schema/next.sql` defines owner-scoped `doc_conversation` and `doc_turn`, paired fork keys, one pending and one waiting turn, and claim constraints. `branchHistory` in `src/doc.ts` bounds the parent prefix.                                                                  | Keep canonical rows, branch shape, queue order, idempotency, and ownership.                                                                                         |
| MC-2 ProviderThread       | `doc_link` identifies the Mac by hash. `doc_link_provider` tracks model readiness, and `docLinkState` derives Link status. The pin contains no table called `doc_link_status` or `doc_provider_thread`.                                                                         | Keep readiness and model routing. Add session storage separately from readiness.                                                                                    |
| MC-3 Live access          | `remember_doc_share_sources` accumulates the claim's source refs and related thread email. `doc_share_visible_turns` checks a recipient's mailbox and safe prefix. The trigger tracks one read counter at this pin.                                                             | Keep the share behavior and reuse its provenance semantics. Extend claim capture and check every native ref again before reuse, including #1817 knowledge refs.     |
| MC-4 Cold history         | `recentDocTurns` supplies up to 12 answered pairs, excludes file-bearing turns, and hides mail review links. It does not exclude second opinions or withhold all prose derived from revoked sources. `claimDocTurn` already projects current email quotes and document clauses. | Keep ordered branch history, the bound, and current context projectors. Replace the unfiltered model-facing history path with authorized cold and delta projection. |
| MC-5 Dispatch mode        | `claimDocTurn` supplies `history` on each ordinary claim. The Link parses a single turn claim shape and sends that history to the model.                                                                                                                                        | Keep the claim and routing entry points. Add fresh, resume, and eligible fork dispatch and keep cold inputs available for startup fallback.                         |
| MC-6 Claude               | `runClaude` starts with `--no-session-persistence` and passes claim-local MCP configuration, a tool allowlist, and isolation flags. The pin's prompt boundary is `"3"`.                                                                                                         | Keep isolation and per-claim config. Replace universal ephemerality with eligible persistence, session ID capture, and boundary checks.                             |
| MC-7 Codex                | `runCodex` uses `exec --ephemeral`, fresh-only `--sandbox read-only`, an isolated config, and a process `cwd`. The adapter pins `0.172.0` and detects `thread.started` without storing the thread ID.                                                                           | Keep the fresh isolation and auth contract. Add subcommand-specific config and session ID capture.                                                                  |
| MC-8 Startup fallback     | The Link releases a prompt through `kind: "started"` on `/link/result`. The queue requeues eligible prompt-unreleased startup failures. No same-claim resume fallback exists at the pin.                                                                                        | Keep the release acknowledgement and existing settlement. Add one fresh attempt within an eligible unreleased claim.                                                |
| MC-9 Gate 0               | `validateDocAnswer` allows a general answer without sources when other evidence conditions are false. Completion and MCP both validate answers. Existing structured correction is visual-only on the Mac and Worker.                                                            | Keep general answers and existing checks. Extend the shared #1820 correction contract with `follow_up_requires_read`.                                               |
| MC-10 Working state       | `finishDocTurn` checks the active claim, writes the answer, settles waiting work and records knowledge revisions. `doc_turn` has no `working_state`.                                                                                                                            | Keep existing settlement and attribution. Freeze bounded state and advance the session cursor atomically with acceptance.                                           |
| MC-11 Opinions and shares | `claimDocTurn` gives opinions empty history. `readOrContinueShare` copies only approved visible turn data into the recipient's new conversation. File URLs are claim-scoped.                                                                                                    | Keep both isolation contracts. Exclude opinion and file content from session state and leave all sender-native metadata out of share continuation.                  |
| MC-12 Backup              | The Worker builds a stateless Messages request, passes the raw system string and mapped tool definitions, and calls the same tool and completion contracts. The Anthropic client contains no cache breakpoint.                                                                  | Keep eligibility, credit behavior, and the shared claim path. Add working state and ephemeral cache breakpoints.                                                    |

At the pin, [brokerage knowledge #1817](https://github.com/DoctorCRE/doctorcre-engine/issues/1817) has its own drawing at `docs/brokerage-knowledge/` on the #1817 drawing branch. Its approved contracts are prerequisites for Batch 2A's integration. This probe expects their new implementation symbols to be absent at the common starting commit.

## Source inventory

Each row lists the ID, repository, expectation, path, and POSIX extended regular expression. `present` and `absent` describe source signatures. They do not prove runtime behavior.

```text
MC-1a|engine|present|schema/next.sql|^create table doc_conversation
MC-1b|engine|present|schema/next.sql|^create table doc_turn
MC-1c|engine|present|schema/next.sql|doc_turn_one_pending
MC-1d|engine|present|src/doc.ts|^const branchHistory =
MC-2a|engine|present|schema/next.sql|^create table doc_link_provider
MC-2b|engine|present|src/doc-link.ts|^export function docLinkState
MC-2c|engine|absent|schema/next.sql|^create (table|view) doc_link_status
MC-2d|engine|absent|schema/next.sql|^create table doc_provider_thread
MC-3a|engine|present|schema/next.sql|^create function remember_doc_share_sources
MC-3b|engine|present|schema/next.sql|^create function doc_share_visible_turns
MC-3c|engine|present|schema/next.sql|select from email_mailbox where activity_id = ref.id and user_id = recipient
MC-3d|engine|absent|schema/next.sql|observed_sources
MC-4a|engine|present|src/doc.ts|not has_question_files order by position desc limit 12
MC-4b|engine|present|src/doc.ts|answer: hideMailAnswerReviewLinks[(]answer[)]
MC-4c|engine|present|src/doc-queue.ts|context: await projectEmailQuoteContext
MC-4d|engine|present|src/doc-queue.ts|context: await projectDocumentClauseContext
MC-5a|engine|present|src/doc-queue.ts|: await recentDocTurns
MC-5b|engine|present|scripts/doc-link.ts|history: claim.history
MC-5c|engine|absent|scripts/doc-link.ts|delta_turns
MC-6a|engine|present|scripts/doc-link-backends.ts|--no-session-persistence
MC-6b|engine|present|src/doc-prompt.ts|^export const docLinkPromptBoundary = "3"
MC-6c|engine|present|scripts/doc-link-backends.ts|"Doc-Claim-Id": task.chat.claimId
MC-6d|engine|absent|scripts/doc-link-backends.ts|--fork-session
MC-7a|engine|present|scripts/doc-link-backends.ts|^export const codexVersion = "0[.]172[.]0"
MC-7b|engine|present|scripts/doc-link-backends.ts|--ephemeral
MC-7c|engine|present|scripts/doc-link-backends.ts|--sandbox
MC-7d|engine|present|scripts/doc-link-backends.ts|event.type === "thread[.]started"
MC-7e|engine|absent|scripts/doc-link-backends.ts|thread_id
MC-8a|engine|present|src/doc-link-routes.ts|kind === "started"
MC-8b|engine|present|src/doc-queue.ts|!turn.claim_state.prompt_released
MC-8c|engine|absent|scripts/doc-link.ts|fallback_history
MC-9a|engine|present|src/doc-tools.ts|Doc record answer has no sources
MC-9b|engine|present|src/doc-tools.ts|"validate_answer"
MC-9c|engine|absent|src/doc-tools.ts|follow_up_requires_read
MC-9d|engine|absent|src/doc-tools.ts|knowledge_reads
MC-9e|engine|absent|schema/next.sql|live_knowledge_revision
MC-10a|engine|present|src/doc-queue.ts|^export async function finishDocTurn
MC-10b|engine|absent|schema/next.sql|working_state
MC-11a|engine|present|src/doc-queue.ts|const history = opinionContext
MC-11b|engine|present|src/doc.ts|select [*] from read_doc_chat_share
MC-11c|engine|present|src/doc.ts|turn -> 'evidence', null
MC-12a|engine|present|src/doc-backup.ts|answered_by: "backup"
MC-12b|engine|present|src/doc-backup-client.ts|system: request.system
MC-12c|engine|absent|src/doc-backup-client.ts|cache_control
```

## Verify the source inventory

Run this verifier from the engine checkout. Its optional first argument selects the Markdown file under test. The probe inventory and the expected ID order are independent.

````bash
#!/usr/bin/env bash
set -euo pipefail

root=$(git rev-parse --show-toplevel)
file=${1:-"$root/docs/doc-continuity/current-state.md"}
commit=9a51a442b7fc895676c301cdf7a9059e506d3ed9
expected_ids='MC-1a MC-1b MC-1c MC-1d MC-2a MC-2b MC-2c MC-2d MC-3a MC-3b MC-3c MC-3d MC-4a MC-4b MC-4c MC-4d MC-5a MC-5b MC-5c MC-6a MC-6b MC-6c MC-6d MC-7a MC-7b MC-7c MC-7d MC-7e MC-8a MC-8b MC-8c MC-9a MC-9b MC-9c MC-9d MC-9e MC-10a MC-10b MC-11a MC-11b MC-11c MC-12a MC-12b MC-12c'

if ! rows=$(awk '
  /^```text[[:space:]]*$/ { count++; inside = 1; next }
  inside && /^```[[:space:]]*$/ { inside = 0; next }
  inside { print }
  END { if (count != 1 || inside) exit 1 }
' "$file"); then
  echo "FAIL probe fence: expected exactly one closed text block" >&2
  exit 1
fi

ids=$(awk -F '|' '{ printf "%s%s", (NR == 1 ? "" : " "), $1 }' <<< "$rows")
if [[ "$ids" != "$expected_ids" ]]; then
  echo "FAIL probe IDs: ordered inventory differs" >&2
  exit 1
fi

git -C "$root" cat-file -e "$commit^{commit}"
passed=0
failed=0
while IFS='|' read -r id repo expected path pattern; do
  if [[ "$repo" != engine || ! "$expected" =~ ^(present|absent)$ ||
        -z "$path" || -z "$pattern" ]]; then
    echo "FAIL $id invalid inventory row" >&2
    exit 1
  fi
  git -C "$root" cat-file -e "$commit:$path"
  actual=present
  if git -C "$root" grep -q -E -e "$pattern" "$commit" -- "$path"; then
    :
  else
    status=$?
    if [[ "$status" != 1 ]]; then
      echo "FAIL $id git grep exited $status" >&2
      exit 1
    fi
    actual=absent
  fi
  if [[ "$actual" == "$expected" ]]; then
    echo "PASS $id $actual $path"
    passed=$((passed + 1))
  else
    echo "FAIL $id expected $expected, found $actual $path"
    failed=$((failed + 1))
  fi
done <<< "$rows"

echo "Base $commit: $passed passed, $failed failed"
[[ "$failed" == 0 ]]
````

## Negative controls

Use the commands in [Verification](verification.md) to make and test three temporary copies:

1. Invert the expectation for `MC-2d`. The run must report `FAIL MC-2d expected present, found absent schema/next.sql` and exit 1.
2. Remove the `text` fence with its contents. The run must report `FAIL probe fence: expected exactly one closed text block` before running any probes and exit 1.
3. Remove the `MC-4c` row while leaving the fence closed. The run must report `FAIL probe IDs: ordered inventory differs` before running any probes and exit 1.

## Mounted routes and entry points at the pin

Paths below are relative to `/api/engine/doc` unless a function is named.

| Door                                                                                                                       | Pin behavior                                                                                                               | Target touchpoint                                                                                                                                |
| -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /link`, `POST /link`, `POST /link/revoke`                                                                             | Partner reads status, pairs, or revokes the Link. `src/doc-link.ts` derives status from Link data.                         | Keep readiness and pair boundaries. The old hash cannot resume a session after a pairing change.                                                 |
| `POST /link/claim`                                                                                                         | `src/worker.ts` mounts the Link-credential route. `claimDocLink` returns 200 with work or 204 without it.                  | Add private dispatch mode and the safe model input to eligible claims.                                                                           |
| `POST /link/result`, `POST /link/progress`                                                                                 | Link-authenticated routes accept start, progress, and completion. Successful completion returns 204.                       | Keep current semantics and validate native session data only for an eligible active claim. Share Gate 0's structured 422 with the MCP validator. |
| `ALL /mcp`, `GET /link/attachments/:id`                                                                                    | Verify Link and current `Doc-Claim-Id`. The tool session locks the working turn, and attachment URLs are claim-bound.      | Rebuild the claim binding on every invocation. Keep file-bearing work ephemeral.                                                                 |
| `POST /turns`, `GET /conversations`, `GET /conversations/:id`                                                              | Signed-in partner reserves turns and reloads the conversation.                                                             | Keep app payload and attribution private to the owner.                                                                                           |
| `POST /conversations/:id/turns/:turn/edit`, `POST /turns/:id/cancel`, `POST /turns/:id/question`                           | Branch edit or waiting-turn controls under partner auth. Branch edits may require retirement review.                       | Keep existing `404` and `409` behavior. Select the eligible branch prefix for session reuse.                                                     |
| `POST /turns/:id/second-opinion`                                                                                           | Queues a read-only alternative on an eligible provider.                                                                    | Keep it independent and out of ordinary session memory.                                                                                          |
| `POST /conversations/:id/shares/preview`, `POST /conversations/:id/shares`, `GET /shares/:id`, `POST /shares/:id/continue` | Project or copy approved recipient-visible canonical turns.                                                                | Keep recipient checks and omit sender-native information.                                                                                        |
| Worker `dispatchDocBackup`                                                                                                 | Claims eligible backup work and uses in-memory MCP. `answerTurn` calls `finishDocTurn` under the backup owner transaction. | Use the same live projection, evidence gates, and settlement as Mac claims.                                                                      |
