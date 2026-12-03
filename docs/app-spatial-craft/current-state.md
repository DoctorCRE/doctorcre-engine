# Pinned starting state

The starting commit is `a2e581a36055f8785d79030b76e4b2372a37b8b8`, fetched from `origin/main`. The projection reads Git objects at that commit. It establishes which styles, markup, routes and screen rules shipped. The density figures come from a synthetic-fixture audit of the same commit at 1440×900 and 390×844. That audit used the App's QA fixture server with made-up deals and contacted no Staging or Production data.

## Keep-or-drop reconciliation

| Unit                                 | Evidence at the pin                                                                                                                                                                                                                                                                      | Recommended disposition                                                                                                                                                                             |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Token scale                          | `tokens.css` defines `--space-1` to `--space-7`, `--radius-1` 4px, `--radius-2` 6px, `--radius-3` 10px and `--radius-round`. The colors and both themes are already token driven.                                                                                                        | **Keep.** Every change in this batch uses the existing tokens. No new token is added.                                                                                                               |
| Status edges on rounded boxes        | About 18 rules paint a 2–3px colored edge on a rounded box. `.card.attention`, `.healthy`, `.urgent` and `.refreshing` in `system.css` make it the default status idiom. Others are in Deal path, playbook lanes, chat turns, Inbox rows, toasts, banners, calendar blocks and Activity. | **Drop** the edge. Status becomes a word, a small glyph or a status-tinted surface ([A1](flows.md#a1-status-without-colored-edges)). Keep the color-assist patterns, which exist for accessibility. |
| Duplicate surface and badge classes  | `.glass` is defined in `system.css`, `workspace.css` and `invoice-tracker.css`. `.chip` has two competing full rules, 44px and 36px high. `.nav-badge` and `.receipt-badge` each have two rules.                                                                                         | **Drop** the duplicates. Keep one canonical rule in `system.css` for each ([A2](flows.md#a2-one-rule-per-shared-element)).                                                                          |
| Literal corner sizes                 | 22 literal radii off the scale (5–20px) in Inbox, Calls, Call review, Status, Knowledge, Coordinate review and two shared files. 19 more literals equal a token value but bypass it.                                                                                                     | **Drop** every literal. Map each to `--radius-1`, `--radius-2`, `--radius-3` or `--radius-round` ([A3](flows.md#a3-corners-from-tokens-only)).                                                      |
| Home summary strip                   | `home.tsx` renders four summary tiles that repeat the counts in the tiles below. Active Deals can show a bare dash. The Home screen file requires the strip.                                                                                                                             | **Drop**, subject to [Q1](questions.md#q1-home-summary-strip). The screen file changes in the same pull request.                                                                                    |
| Deals second header row              | `pipeline.html` gives the deployment badge, Updated time, refresh and **Add deal** a second 56px row under the top bar.                                                                                                                                                                  | **Drop** the row. Its controls join the top bar ([B2](flows.md#b2-deals-board)).                                                                                                                    |
| Board columns                        | The Deals screen file says each column is as tall as its cards. The board grid stretches empty columns to about 680px.                                                                                                                                                                   | **Keep** the rule and fix conformance. Empty columns end after their heading and **+ Add deal**.                                                                                                    |
| Deal Tours and Documents tabs        | The Deals screen file lists six tabs. An empty Tours or Documents tab leaves 94% of the screen blank.                                                                                                                                                                                    | **Merge** an empty tab into Overview as one compact row until the deal has a tour or a file, subject to [Q3](questions.md#q3-empty-tours-and-documents-tabs). Deep links keep working.              |
| Knowledge and Deal workflow playbook | Two routes, `/knowledge` and `/deal-workflow`. The Knowledge screen file already opens the playbook from Knowledge.                                                                                                                                                                      | **Merge** as two tabs on one Knowledge page, subject to [Q4](questions.md#q4-knowledge-and-playbook). `/deal-workflow` and its deal query keep working.                                             |
| Status and Settings                  | `/status` is ungated and the deploy workflow checks it. Settings is a signed-in page.                                                                                                                                                                                                    | **Merge** for partners: Settings gains an App status section. **Keep** `/status` as the ungated release check, outside navigation, subject to [Q5](questions.md#q5-status-and-settings).            |
| Retired Tours and Calls entries      | The quick switcher still lists **Tours** at `/tours`. `/calls` is still a route and has a navigation icon, and serves a retired page. The Worker already redirects old tour paths to Deals.                                                                                              | **Drop** both entries. **Keep** every bookmark working through a Worker redirect ([C4](flows.md#c4-retire-old-tours-and-calls-entries)).                                                            |
| Lead to deal handoff                 | The Leads drawer has no **Turn into deal**. Conversion lives only in the Prospects lane on Deals.                                                                                                                                                                                        | **Add** the action in the drawer, using the existing conversion, subject to [Q6](questions.md#q6-turn-into-deal-from-the-lead-drawer).                                                              |
| Tour start time and packet           | The Engine tour save already accepts `planned_start_time`. The App planner does not show it. No packet generation exists in Engine or App.                                                                                                                                               | **Add** the start time control (App only). **Leave** packet generation out of this batch, subject to [Q7](questions.md#q7-tour-start-time-and-packet).                                              |
| Browser regression suite             | `e2e.regressions.config.ts` already runs desktop 1440 and phone 390 in light and dark against the QA fixture server. No spec measures density or overflow.                                                                                                                               | **Keep** the suite and its config. Add spatial specs to it ([verification](verification.md)).                                                                                                       |

## Measured baseline

From the synthetic-fixture audit of the pinned commit. "Data" is the share of the first screen holding records. The benchmark is the Clients table at 50%.

| Screen                | Data above fold | Chrome | First record y | Main cause                                                 |
| --------------------- | --------------: | -----: | -------------: | ---------------------------------------------------------- |
| Ask Doc               |              4% |    13% |          730px | Composer and chrome fill the fold before the conversation. |
| Knowledge             |              4% |    14% |           67px | Two rows, then about 750px of empty page.                  |
| Deal workflow         |              4% |     3% |           63px | A one-line unavailable state is the whole page.            |
| Closing anniversaries |              4% |     9% |           76px | Near-empty page with no compact empty state.               |
| National Accounts     |              6% |    29% |           48px | One 330px card in a grid. 75% of the width is blank.       |
| Deal Tours            |              6% |    10% |           60px | Helper text and buttons around an empty list.              |
| Deal Documents        |              6% |    10% |           60px | Nearly empty tab.                                          |
| Calendar              |              8% |    23% |           61px | 34 empty 150px month cells. Phone chrome 37%.              |
| Invoices              |              8% |    34% |           66px | Tabs, filters and bucket strip. Phone chrome 45%.          |
| Deals board           |             10% |      — |              — | Second header row and stretched empty columns.             |
| Home                  |             19% |      — |              — | Summary strip and tile footers take about 45% of the fold. |
| Clients table         |             50% |      — |              — | Benchmark. Hairline rows.                                  |

All 37 audited views had 0px horizontal overflow at both sizes. The fixture used short names and lists under 20 items, so long names and long lists are untested.

## Executable source inventory

Each row is `id|repo|expected|path|extended regex`. Extract the Bash block below to run it without editing the repository.

```text
A1-CARD-EDGE|engine|present|app/css/system.css|^\.card\.attention \{ border-left: 3px solid
A1-PATH-EDGE|engine|present|app/css/deal-path.css|box-shadow: inset 0 2px 0 var\(--accent\)
A1-LANE-EDGE|engine|present|app/css/deal-playbook.css|border-top: 3px solid var\(--lane-color\)
A1-TURN-EDGE|engine|present|app/css/conversations.css|border-left-width: 3px
A1-INBOX-EDGE|engine|present|app/css/inbox.css|box-shadow:inset 3px 0 var\(--accent\)
A1-TOAST-EDGE|engine|present|app/css/app-shell.css|^\.toast \{.*border-left: 3px solid
A1-ACTIVITY-EDGE|engine|present|app/css/deal-activity.css|border-inline-start: 2px solid var\(--accent\)
A1-CALENDAR-EDGE|engine|present|app/css/calendar.css|^\.cal-blocks \.cal-chip \{.*border-inline-start: 3px solid
A2-GLASS-SYSTEM|engine|present|app/css/system.css|^\.glass \{
A2-GLASS-WORKSPACE|engine|present|app/css/workspace.css|^\.glass \{
A2-GLASS-INVOICE|engine|present|app/css/invoice-tracker.css|^\.glass \{
A2-CHIP-SHELL|engine|present|app/css/app-shell.css|^\.chip \{.*min-height: var\(--touch\)
A2-CHIP-BUSINESS|engine|present|app/css/workspace-business.css|^\.chip \{.*min-height: 36px
A2-NAV-BADGE-SYSTEM|engine|present|app/css/system.css|^\.nav-badge \{
A2-NAV-BADGE-SHELL|engine|present|app/css/app-shell.css|\.nav-badge:not\(\[hidden\]\) \{
A2-RECEIPT-SYSTEM|engine|present|app/css/system.css|^\.receipt-badge \{
A2-RECEIPT-SHELL|engine|present|app/css/app-shell.css|^\.receipt-badge \{
A3-RADIUS-TOKENS|engine|present|app/css/tokens.css|--radius-3: 10px;
A3-RADIUS-STATUS|engine|present|app/css/status.css|border-radius: 12px
A3-RADIUS-INBOX|engine|present|app/css/inbox.css|border-radius:12px
A3-RADIUS-CALLS|engine|present|app/css/phone-calls.css|border-radius: 16px
A3-RADIUS-REVIEW|engine|present|app/css/call-review.css|border-radius: 16px
A3-RADIUS-KNOWLEDGE|engine|present|app/css/knowledge.css|border-radius: 8px
B1-HOME-STRIP|engine|present|app/src/ui/home/home.tsx|className="home-kpi-strip"
B1-HOME-STRIP-RULE|engine|present|docs/screens/home-inbox.md|The top summary strip shows four
B2-DEALS-STATUS-ROW|engine|present|app/pipeline.html|id="deploymentBadge"
B2-COLUMN-RULE|engine|present|docs/screens/deals.md|borderless panel as tall as its cards
B2-COLUMN-GRID|engine|present|app/css/app-shell.css|^\.has-app-layout \.stage-columns \{ display: grid
B3-DEAL-TABS-RULE|engine|present|docs/screens/deals.md|Tabs in order: Overview, Plan, Activity, Tours, Documents and Client website
B4-HEADER-RULE|engine|present|docs/design-principles.md|starts 112px or less from the top
C1-WORKFLOW-ROUTE|engine|present|app/js/routes.js|\["/deal-workflow","deal-workflow.html"
C1-KNOWLEDGE-ROUTE|engine|present|app/js/routes.js|\["/knowledge","knowledge.html"
C2-STATUS-UNGATED|engine|present|app/src/worker.js|UNGATED_PAGES = new Set\(\["/status"\]\)
C2-SETTINGS-ROUTE|engine|present|app/js/routes.js|\["/settings","settings.html"
C4-TOURS-SWITCHER|engine|present|app/js/routes.js|toursDestination = \{ label: "Tours", href: "/tours" \}
C4-TOURS-REDIRECT|engine|present|app/src/worker.js|function oldToursPage\(
C4-CALLS-ROUTE|engine|present|app/js/routes.js|\["/calls","calls.html"
C4-CALLS-ICON|engine|present|app/js/navigation.js|"/calls":
D1-LEAD-CONVERT|engine|absent|app/js/leads-client.js|Turn into deal
D1-PROSPECT-CONVERT|engine|present|app/src/ui/prospect-management.tsx|Turn into deal
D2-TOUR-START-ENGINE|engine|present|engine/deals/tours.ts|planned_start_time: clearable\(
D2-TOUR-START-APP|engine|present|app/src/ui/deal-tour-plans.ts|"planned_start_time" \| "stops"
D2-TOUR-PACKET|engine|absent|app/src/ui/deal-tour-plans.ts|Generate tour packet
V1-REGRESSION-SIZES|engine|present|app/e2e.regressions.config.ts|targets: \[1440, 390\]
V1-SPATIAL-SPEC|engine|absent|app/tests/regressions|scrollWidth|aboveFold
```

````bash
set -euo pipefail
root=$(git -C "${1:-.}" rev-parse --show-toplevel)
drawing=${2:-"$root/docs/app-spatial-craft/current-state.md"}
pin=a2e581a36055f8785d79030b76e4b2372a37b8b8

if ! rows=$(awk '
	$0 == "```text" { count++; open = 1; next }
	open && $0 == "```" { open = 0; next }
	open { print }
	END { if (count != 1 || open) exit 1 }
' "$drawing"); then
	echo "FAIL probe fence: expected one closed text fence" >&2
	exit 1
fi
expected_ids="A1-CARD-EDGE A1-PATH-EDGE A1-LANE-EDGE A1-TURN-EDGE A1-INBOX-EDGE A1-TOAST-EDGE A1-ACTIVITY-EDGE A1-CALENDAR-EDGE A2-GLASS-SYSTEM A2-GLASS-WORKSPACE A2-GLASS-INVOICE A2-CHIP-SHELL A2-CHIP-BUSINESS A2-NAV-BADGE-SYSTEM A2-NAV-BADGE-SHELL A2-RECEIPT-SYSTEM A2-RECEIPT-SHELL A3-RADIUS-TOKENS A3-RADIUS-STATUS A3-RADIUS-INBOX A3-RADIUS-CALLS A3-RADIUS-REVIEW A3-RADIUS-KNOWLEDGE B1-HOME-STRIP B1-HOME-STRIP-RULE B2-DEALS-STATUS-ROW B2-COLUMN-RULE B2-COLUMN-GRID B3-DEAL-TABS-RULE B4-HEADER-RULE C1-WORKFLOW-ROUTE C1-KNOWLEDGE-ROUTE C2-STATUS-UNGATED C2-SETTINGS-ROUTE C4-TOURS-SWITCHER C4-TOURS-REDIRECT C4-CALLS-ROUTE C4-CALLS-ICON D1-LEAD-CONVERT D1-PROSPECT-CONVERT D2-TOUR-START-ENGINE D2-TOUR-START-APP D2-TOUR-PACKET V1-REGRESSION-SIZES V1-SPATIAL-SPEC"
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

`V1-SPATIAL-SPEC` uses a pattern with `|`, which the row parser keeps because `read` assigns the rest of the line to the last field.

## Negative controls

Use temporary copies of this file. Preserve the pinned commit in each run.

1. Flip `D1-LEAD-CONVERT` from absent to present. The exact ID must fail the source check.
2. Remove the text fence and its body. The verifier must fail before any probes.
3. Drop the `C4-CALLS-ROUTE` data row, leaving the fence intact. The ordered ID check must fail before any probes.

[Gate 1 proof and exact output](README.md#gate-1-proof)
