# Starting state and reconciliation

Pinned base `0722a5bc1efa1e69c2ef1e4a2ac232db62203ad0`. The upstream branch can move. The probe addresses the commit directly.

## Keep-or-drop

| Unit                                      | Evidence at the pin                                                                                                                                                                                                                  | Recommended disposition                                                                                                                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| LF-1 to LF-4, folder boundary             | `scripts/doc-link.ts` parses three strict config shapes. `scripts/doc-file-write.ts` canonicalizes the target or existing parent and binds device and inode. It has no configured root, raw traversal rejection, or conflict policy. | Keep config compatibility and identity binding. Add folder configuration and guarded publication. Drop unrestricted path resolution and implicit overwrite from the new runner surface. |
| LF-5 and LF-9, publication and replay     | `prepareDocFileWrite` has a closure-local `dispatched` latch and calls the caller-supplied writer. `src/next-save.ts` hashes and replays committed partner saves.                                                                    | Keep Engine receipt semantics. Replace the closure as the sole local dedupe fence with durable per-operation reconciliation.                                                            |
| LF-6, both Mac runners                    | Claude removes native tools on the managed path and Codex's isolated model disables shell and patch. The file-write adapter has no caller in the runner scripts at the pin.                                                          | Keep driver isolation and normal model selection. Wire the same managed write adapter to both runners.                                                                                  |
| LF-7, exact preview                       | The Engine binding validates exactly one inline encoding against SHA-256 and byte count. The shared App scope view shows a hash for binary bytes. The protected skill endpoint serves exact template bytes from R2.                  | Keep inline bounds and private artifact download. Drop digest-only copy on a pending file card. Consume the template card delivered by #1885.                                           |
| LF-8, F6 approval                         | `src/doc-approval.ts` requires a working, released, uncancelled, live claim and an active grant on an exact binding. `src/doc-link-routes.ts` authenticates the Mac and gates the prompt boundary.                                   | Keep decision replay, liveness, revocation and identity fences. Add a scoped filing claim for answered templates. Ask the owner to confirm per-operation approval copy.                 |
| LF-10 and LF-11, Deal filing              | The template artifact is staged in private R2. The answered turn is locked and checked against the selected Deal and digest. The handler writes the Deal document, confirms once, and uses the existing save receipt.                | Keep the answered-turn template and Deal-only confirmation. Share the existing persistence path for combined confirmation.                                                              |
| LF-12 and LF-13, combined and local retry | The template confirmation returns a Deal document receipt and has no local leg. The file-write approval check has no Deal receipt fence.                                                                                             | Keep the Deal result unchanged as local status advances. New combined authorization requires the committed Deal receipt. No Deal entry point in local retry.                            |
| #1885 and #1868                           | At the pin the App lacks the `document_template` card shape. #1885 owns that fix. #1868 owns the separate workflow graph.                                                                                                            | Build #1894 only after its #1885 prerequisite is available. The Gate 1 commit touches neither worker's files.                                                                           |

## Mounted entry points

All paths below start with `/api/engine/doc`.

| Entry                                                                    | Caller and pinned behavior                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /link`, `POST /link`, `POST /link/revoke`                           | Signed-in partner reads link status, issues a link or revokes it. Settings has no local folder at the pin.                                                                                                                                                                   |
| `POST /link/claim`, `POST /link/progress`, `POST /link/result`           | Authenticated Mac claims, reports progress and returns a result. Chat, judgment and child claims exist.                                                                                                                                                                      |
| `POST /link/file-write`                                                  | Authenticated Mac submits strict `request` or `check` JSON. A valid request returns `201 { id }`; a permitted check returns `204`. Invalid body is `400`, and an unavailable action or insufficient isolation boundary is `404`. No local dispatch is mounted by this route. |
| `POST /approvals/:id/decision`, `GET /grants`, `POST /grants/:id/revoke` | Signed-in owner records a decision with a UUID idempotency key, inspects grants, or revokes a grant. First decisions on lost claims receive `409 doc_approval_expired`.                                                                                                      |
| `GET /turns/:id/skill-artifact/:sha256`                                  | Signed-in owner downloads the exact staged artifact named by the answered turn.                                                                                                                                                                                              |
| `POST /turns/:id/confirmation`                                           | Signed-in owner confirms the answered template with `edits: { kind: "document_template", deal_id, sha256 }` and an idempotency key. Result includes `kind`, `deal_id`, `document_id` and `href`.                                                                             |

## Source inventory

Each row is `id|repo|expected|path|ERE pattern`. An absent anchor is a scoped claim about the named source file, backed by the code inspection in the reconciliation table.

```text
LF1/config|engine|present|scripts/doc-link.ts|export const docLinkConfigSchema
LF1/root|engine|absent|scripts/doc-link.ts|local_document_root
LF2/realpath|engine|present|scripts/doc-file-write.ts|realpathSync\(dirname\(requested\)\)
LF3/binding|engine|present|src/doc-file-binding.ts|kind: z.enum\(\["file", "missing"\]\)
LF4/recheck|engine|present|scripts/doc-file-write.ts|isDeepStrictEqual\(current, bound\)
LF5/latch|engine|present|scripts/doc-file-write.ts|let dispatched = false
LF6/dispatch|engine|absent|scripts/doc-link.ts|prepareDocFileWrite
LF6/claude|engine|present|scripts/doc-link-backends.ts|\["--tools", ""\]
LF6/codex|engine|present|scripts/doc-link-backends.ts|shell_type: z.literal\("disabled"\)
LF7/bytes|engine|present|src/doc-file-binding.ts|bytes.sha256 === binding.sha256
LF7/preview-gap|engine|present|app/src/ui/doc-link-settings.tsx|SHA-256 \{scope.file_write.sha256\}
LF8/claim|engine|present|src/doc-approval.ts|t.claim_id = a.claim_id
LF8/revoke|engine|present|src/doc-approval.ts|g.revoked_at is null
LF8/route|engine|present|src/worker.ts|"/api/engine/doc/link/file-write"
LF9/replay|engine|present|src/next-save.ts|replayed: true, ...prior.answer
LF10/template|engine|present|src/doc-file-templates.ts|export async function draftFromFileTemplate
LF10/card-gap|engine|absent|app/src/ui/doc-chat.tsx|document_template
LF11/once|engine|present|src/doc-confirmation.ts|if \(turn.confirmation_key\) return fail\(409, "already_confirmed"\)
LF11/filing|engine|present|src/doc-skill-results.ts|const \{ document \} = await fileDealVersion
LF12/combined|engine|absent|src/doc-confirmation.ts|local_only|local_target
LF13/retry|engine|absent|src/doc-approval.ts|retry_local
```

Run this Bash block from the checkout root. Pass an alternate Markdown file as the second argument for negative controls.

````bash
#!/usr/bin/env bash
set -euo pipefail
root=${1:-.}
inventory=${2:-$root/docs/doc-local-filing/current-state.md}
commit=0722a5bc1efa1e69c2ef1e4a2ac232db62203ad0
expected_ids='LF1/config LF1/root LF2/realpath LF3/binding LF4/recheck LF5/latch LF6/dispatch LF6/claude LF6/codex LF7/bytes LF7/preview-gap LF8/claim LF8/revoke LF8/route LF9/replay LF10/template LF10/card-gap LF11/once LF11/filing LF12/combined LF13/retry'
rows=$(awk '
  /^```text$/ { opened++; in_fence=1; next }
  /^```$/ && in_fence { closed++; in_fence=0; next }
  in_fence { print }
  END { if (opened != 1 || closed != 1 || in_fence) exit 1 }
' "$inventory") || { echo 'FAIL: expected exactly one closed text fence'; exit 1; }
ids=$(awk -F'|' '{ print $1 }' <<< "$rows" | paste -sd ' ' -)
[[ "$ids" == "$expected_ids" ]] || { echo 'FAIL: ordered probe IDs differ'; exit 1; }
git -C "$root" cat-file -e "$commit^{commit}"
count=0
while IFS='|' read -r id repo expected path pattern; do
  [[ "$repo" == engine && ( "$expected" == present || "$expected" == absent ) && -n "$pattern" ]]
  git -C "$root" cat-file -e "$commit:$path"
  actual=present
  git -C "$root" grep -q -E -e "$pattern" "$commit" -- "$path" || {
    grep_status=$?
    [[ "$grep_status" == 1 ]] || exit "$grep_status"
    actual=absent
  }
  if [[ "$actual" != "$expected" ]]; then
    echo "FAIL $id: expected $expected, observed $actual"
    exit 1
  fi
  count=$((count + 1))
done <<< "$rows"
echo "PASS $count probes at $commit"
````

## Recorded results

The controls use temporary Markdown copies. The pinned Git tree is read-only in every run.

| Case                 | Mutation                                    | Expected refusal                                   |
| -------------------- | ------------------------------------------- | -------------------------------------------------- |
| Inverted expectation | Flip `LF1/root` from absent to present.     | `FAIL LF1/root: expected present, observed absent` |
| Missing fence        | Remove the entire `text` block.             | `FAIL: expected exactly one closed text fence`     |
| Dropped row          | Remove `LF4/recheck` with the fence intact. | `FAIL: ordered probe IDs differ`                   |

```text-output
PASS 21 probes at 0722a5bc1efa1e69c2ef1e4a2ac232db62203ad0
FAIL LF1/root: expected present, observed absent
inverted rejected (1)
FAIL: expected exactly one closed text fence
no-fence rejected (1)
FAIL: ordered probe IDs differ
dropped rejected (1)
```
