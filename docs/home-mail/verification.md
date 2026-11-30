# Verify the drawing

## Reconcile a starting head

1. Pin engine and app main in [Current state](current-state.md). From the engine worktree, run the projection below with the app checkout path and both exact commits. The pins in this drawing are engine `7ee5c7fdbc87e197289e5522336f7a3e205f7a8e` and app `14bc49d294c82bd447199307096ad20e50b4fbd5`.
2. P15 tests only `readNextCalendarDates`, the switched reader called by `src/deals/routes.ts:106`. Its negative control admits proposals in that reader alone. The legacy reader still has the original literal. The projection must report only P15 changed.
3. Check that the unit disposition table matches the selected queue rows. Every kept unit has one slice heading and one lane. Every slice cites existing flow IDs, and every flow has a slice. Expand each slice's Files section by repo and verify that no file is in two lanes. Each internal prerequisite must precede its dependent in its lane or be named as a cross-lane handoff.
4. Inspect call paths and history for behavioral differences a literal omits. Reconcile them with the keep-or-drop table at the actual starting heads. [Current state](current-state.md#keep-or-drop)

```sh
python3 - /path/to/doctorcre-app ENGINE_SHA APP_SHA <<'PY'
from pathlib import Path
import re
import subprocess
import sys

app, engine_sha, app_sha = sys.argv[1:]
repos = {"engine": (".", engine_sha), "app": (app, app_sha)}
drawing = Path("docs/home-mail/current-state.md").read_text()
probes = re.findall(
    r"^\| (P\d+)\s*\| (engine|app)\s*\| `([^`]+)`\s*\| `([^`]+)`\s*\| (present|absent)\s*\|$",
    drawing, re.MULTILINE,
)
assert [probe[0] for probe in probes] == [f"P{n:02}" for n in range(1, 34)]


def source(repo, path):
    directory, sha = repos[repo]
    return subprocess.check_output(
        ["git", "-C", directory, "show", f"{sha}:{path}"], text=True
    )


def scope(content, name):
    if not name:
        return content
    start = f"export async function {name}("
    assert content.count(start) == 1, name
    return content.split(start, 1)[1].split("\n}\n", 1)[0]


def mismatches(overrides=None):
    result = {}
    for probe, repo, location, literal, expected in probes:
        path, _, name = location.partition("#")
        content = (overrides or {}).get((repo, path))
        if content is None:
            content = source(repo, path)
        actual = "present" if literal in scope(content, name) else "absent"
        if actual != expected:
            result[probe] = (expected, actual)
    return result


baseline = mismatches()
assert not baseline, baseline
print(f"{len(probes)} pinned probes match")

_, repo, location, old, _ = probes[14]
path, _, active = location.partition("#")
content = source(repo, path)
active_body = scope(content, active)
assert active_body.count(old) == 1
mutated = content.replace(
    active_body,
    active_body.replace(old, '.where("cd.status", "in", ["open", "proposed"])'),
    1,
)
assert scope(mutated, "readCalendarDates") == scope(content, "readCalendarDates")
assert old in scope(mutated, "readCalendarDates")
changed = mismatches({(repo, path): mutated})
assert changed == {"P15": ("present", "absent")}, changed
print("Active-reader mutation changes P15 alone; the legacy reader is untouched")
PY
```

## Exercise the joined build

Use synthetic records, separate Joe and Dell sessions, a frozen Central calendar day, a recorded thread in the allowed mailbox, and an Outlook stand-in on the delivery boundary. Use a stored mail split. Freeze provider outcomes in automated tests. Run the existing engine and app checks on the integrated heads. In isolated staging, exercise only the approved local Outlook and prepaid paths with synthetic records.

| Sequence         | Starting inputs                                                                                                                       | Expected observable result                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HM01–HM03        | One pending reply with two kinds of subordinate decisions. The answered message is second. One confirmed deal date is within 14 days. | Home counts the approved kinds, opens the exact review, and displays the Coming up row with the exact Calendar date link.                                                                                                                                                                                                                                                                                                                                                          |
| HM07–HM08        | One existing silence warning, then a second eligible source with the same deal, owner and reason, plus one inaccessible source.       | Both exact eligible sources queue once. The live OpenAI result saves a stamped pending draft under the existing reply scope. The inaccessible source queues no draft. No send occurs.                                                                                                                                                                                                                                                                                              |
| HM09, HM12, HM10 | An exact scheduled draft, a recorded newer reply, then a current scheduled draft with two attachments.                                | The stale approval cannot dispatch. Home and Doc show the authorized reply. For the current draft, reclaim expired preparation and fence dispatch once. Lose the Send result and show Pending. Replay the same scan with the exact outgoing item and assert one intake-stamped confirmation.                                                                                                                                                                                       |
| HM10             | An exact match, an identical independently sent item, incomplete or ambiguous scans, and a separate proven pre-send abort.            | Only the exact attempt match becomes Confirmed sent, in either arrival order and after capture recovery. Unresolved legacy and managed attempts stay Pending. The proven abort shows Failed and the eligible recovery action. Verify exact marks on a mixed Home conversation, filed Deal and Lead messages, and a Doc card with mixed copy outcomes. Retry only the copy proven never submitted. See [T3-20](slices.md#slice-t3-20--stop-a-stale-reply-before-approval-and-send). |
| HM05–HM06        | One coverable step, one private draft, and two partners attempting to take the step.                                                  | Exactly one take, stamped as the acting user. The privacy, conflict, and covered-view results match the ruling.                                                                                                                                                                                                                                                                                                                                                                    |
| HM13–HM16        | A proposed date, a confirmed date, a late step, an undated step, and two timed meetings.                                              | The proposal is marked in Calendar. Move and undo the step through its current version. Add a step from a day. List and Home observe their distinct eligibility rules.                                                                                                                                                                                                                                                                                                             |
| HM18–HM19        | A repeating step with two identical bullets and a dated fact.                                                                         | Tick one item and refresh without completing the step. Complete it by accepting a Home proposal and see one successor, with only the ruled state carried forward.                                                                                                                                                                                                                                                                                                                  |
| HM20–HM21, HM17  | One addressed note and over 100 unread updates.                                                                                       | Recipient opens the exact ask from both views, reads it and gets the ruled Home result. One reply or step resolves it. Each tab counts its eligible source state across pages. The other partner's read times stay intact.                                                                                                                                                                                                                                                         |
| HM11, HM04       | A long exact thread and a busy Home on a phone and a short laptop.                                                                    | The reply and quote can be read, the chip returns to the exact message, and keyboard or touch actions stay reachable.                                                                                                                                                                                                                                                                                                                                                              |
| HM22             | After its separate ruling, a saved conditional reply with an exact answer before the deadline.                                        | Release is withheld according to the approved evidence rule. Test confirmed silence and unknown evidence as separate runs.                                                                                                                                                                                                                                                                                                                                                         |

For the integrated run, derive the detailed expected trace from the approved drawing and work backward from these outcomes. Pin the fixtures, contracts and candidate heads. Record undefined values as drawing questions before the run.
