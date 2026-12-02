# Verify the drawing and the integrated batch

## Run the pinned base probe

Run the following from the engine checkout. It extracts the verifier from [Current state](current-state.md) once, then runs the same verifier against the original and each damaged copy.

````bash
set -euo pipefail
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
base=docs/doc-continuity/current-state.md

awk '/^```bash$/ { inside=1; next } inside && /^```$/ { exit } inside' "$base" > "$scratch/verify.sh"
bash "$scratch/verify.sh" "$base"

sed 's/^MC-2d|engine|absent|/MC-2d|engine|present|/' "$base" > "$scratch/inverted.md"
awk '/^```text$/ { inside=1; next } inside && /^```$/ { inside=0; next } !inside' "$base" > "$scratch/no-fence.md"
sed '/^MC-4c|/d' "$base" > "$scratch/dropped.md"

check_control() {
  local name=$1 expected=$2 status=0
  bash "$scratch/verify.sh" "$scratch/$name.md" > "$scratch/$name.log" 2>&1 || status=$?
  [[ "$status" == 1 ]]
  rg -xF "$expected" "$scratch/$name.log"
  if [[ "$name" != inverted ]] && rg -q '^PASS ' "$scratch/$name.log"; then
    echo "Malformed inventory ran probes: $name" >&2
    return 1
  fi
  echo "$name exited $status as expected"
}

check_control inverted 'FAIL MC-2d expected present, found absent schema/next.sql'
check_control no-fence 'FAIL probe fence: expected exactly one closed text block'
check_control dropped 'FAIL probe IDs: ordered inventory differs'
````

Run `./node_modules/.bin/biome ci docs/doc-continuity/` for the preserved HTML and SVGs. Use the Foreman renderer with its Mermaid ELK configuration for [the four diagram sources](views/). Check label and node overlap, connector intersections with unrelated labels and nodes, and connector crossings. Open the blueprint offline and verify each diagram's drag, zoom, Fit, and keyboard controls.

## Follow one conversation across models

Use two synthetic partners, an invented deal and knowledge item, and a synthetic message visible in Partner A's mailbox only. Use a distinct fake marker in the message body so tests can check every model input and answer for unintended disclosure. Stub model runners and the clock. Use an isolated test database and exercise mounted routes, not direct fixture writes as a substitute for Doc actions.

| Checkpoint                    | Action and expected result                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| V1 · MC-1, MC-2, MC-6, MC-10  | Partner A asks Claude about the synthetic deal. First claim is fresh and uses its own captioned source reads. Successful completion saves the answer, frozen working state, and exact native ID and cursor together.                                                                                                                                                                     |
| V2 · MC-3, MC-5, MC-9         | Ask Claude a follow-up after a relevant deal value or knowledge revision changes. Resume passes the access checks. Capture the model request and assert it receives only the current turn, delta, projected state, and preferences. Reject the initial empty-source answer. The one correction reads the current version and succeeds.                                                   |
| V3 · MC-4, MC-7               | Switch to Codex. Assert fresh authorized history, preserved working state, a new current claim header, and a separate native ID. Resume Codex on a subsequent turn and assert the read-only config override and actual process cwd.                                                                                                                                                      |
| V4 · MC-2, MC-4, MC-8         | Expire an otherwise valid TTL using the fixture clock. Verify fresh hydration. In a separate branch of the fixture, pretend the provider discarded an unexpired native session. Verify one fresh startup attempt, within the same claim, before any prompt bytes or accepted tool call.                                                                                                  |
| V5 · MC-3, MC-4, MC-9         | Revoke access to the exact synthetic mailbox message a native session observed. Verify the pointer is removed and fresh input carries neither the message marker nor transitive answer prose or a working-state ref for it. A fake session that answers with empty sources cannot bypass Gate 0 when the current context still requires a fresh read.                                    |
| V6 · MC-5, MC-7, MC-8         | Edit a turn after the parent pointer has advanced past the anchor. Verify cold hydration starts before the edit and parent turns remain openable. Repeat with exact-predecessor state. If the implementation selects a native fork, assert a fresh ID and preservation of the parent pointer. Otherwise record that the optional fork path was not exercised and verify fresh hydration. |
| V7 · MC-11                    | Ask for a second opinion in the same chat. Verify an empty history, no working state, no native reuse, live reads, and separate attribution. Continue a recipient-visible share as Partner B. Verify no sender-native ID, private message, or state crosses the share.                                                                                                                   |
| V8 · MC-10, MC-12             | Make the Mac temporarily unavailable and trigger the existing backup path. Verify both Anthropic cache breakpoints in the request, safe hydration, and backup attribution. Verify the Mac cursor stayed unchanged. Apply the settled Q1 expectation to the next Mac claim.                                                                                                               |
| V9 · MC-8 to MC-10            | Reject twice in the same claim. Verify the runner stops with no accepted answer or cursor movement. Repeat with a cancelled or expired claim, an old MCP claim ID, and a duplicate completion.                                                                                                                                                                                           |
| V10 · MC-2, MC-6, MC-7, MC-11 | Change the prompt boundary and rotate the Link in separate fixtures. Neither old ID can resume. A legacy Link receives its compatible fresh shape. File-bearing turns are ephemeral and their attachment references never appear in later hydration.                                                                                                                                     |

For Codex CLI 0.172.0, record the `codex app-server` request and response for `thread/start`, `thread/resume`, or `thread/fork`. Capture the Engine's empty 204 for `kind: "started"` before the stub receives `turn/start`. Check the returned thread ID, read-only sandbox, actual process cwd, and a current MCP claim header. Check that an unsafe or unverifiable `CODEX_HOME` blocks startup before prompt release.

## Project the integrated contracts

Run `npm run check` before opening the integrated review. Exercise both migration paths and the real route handlers with synthetic fixtures. Capture server and model-facing responses separately, since a warm claim contains fallback history intended only for the Link.

| Projection            | Assertions                                                                                                                                                                                                                                                                                                                                |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Persisted state       | Confirm provider, owner, AppThread, exact turn cursor, native ID, boundary, source inventory, stale metadata, and expiry types. Test RLS and the Link hash guard with another partner and an old pairing. Test the 2,048-byte cap with multibyte input and check unknown JSON keys, null legacy state, and invalid provider/cursor pairs. |
| Dispatch union        | Fresh has safe history. Resume and fork include the authorized native ID and ordered delta. The runner does not forward fallback history during native execution. Verify matching positions on separate branches cannot establish ancestry.                                                                                               |
| Access and provenance | Test an inaccessible deal ref, a mailbox ref, a related message from a thread read, and an uncitable knowledge search result delivered to the model. Test incomplete source capture and a superseded or retired knowledge pin. Unknown visibility prevents reuse.                                                                         |
| Answer validation     | Confirm `422 follow_up_requires_read` at the result route and the same error key at MCP. With refreshed evidence, verify accepted source keys, a successful answer, and atomic cursor advancement. Test one shared recoverable attempt with #1820 and visual refusals, plus an allowed source-free general answer.                        |
| Public output         | Reload or share the chat and compare answer attribution, citations, visual blocks, and existing save confirmations. No new provider IDs, Link hashes, state snapshots, or observed refs appear in those responses.                                                                                                                        |
| Backup                | Assert a single ephemeral breakpoint on the stable system block and a final-tool breakpoint when tools are present. Verify tool calls use the current claim and that neither caching nor changing runners seeds citation keys.                                                                                                            |

Compare every version 1 checkpoint and projected value using the exact [2A-G1 contract](flows.md#2a-g1-working-state-and-freshness). Change each supported source independently and compare the exact `stale_refs` array. Test identical and conflicting duplicates, tie order, optional eviction, and refusal of an oversized mandatory core. Independently compare SQL character and UTF-8 byte lengths. For every 2A-G2 invalidation, query by owner, conversation, and provider and assert zero rows before any successful replacement. Check that eligible rows left by backup and switches keep SQL-null `stale_reason` and their original expiry.

Exercise the fresh `schema/next.sql` path and upgrade an existing checkout with `schema/add-doc-continuity.sql`. Compare schema shape, constraints, RLS, and a legacy null checkpoint on both paths. On each path verify the 12-answered-turn window and fresh fallback when the full native delta exceeds it. Read a sourced visual and previously confirmed save before and after the upgrade, edit, and provider switch.

Gate 1 verifies source inventory and the drawing. V1–V10 and the integrated projections run only on the approved build candidate.
