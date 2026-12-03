# Verification

## Reproduce the forecast mismatch

Run from the engine checkout with Node 22.15 or later and the engine's installed npm dependencies. Set `VISUALS_DEPS` to the path of an engine checkout with dependencies if this worktree has none. With no `VISUALS_ENGINE_BASE`, the probe reproduces the historical engine snapshot. At dispatch, set `VISUALS_ENGINE_BASE` to the exact refreshed engine commit named in [Lanes](lanes.md). The probe loads source and seeds from that commit, compiles the lookup without a database, and runs the actual detail and board projections on synthetic facts.

```sh
node --input-type=module - <<'JS'
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire, registerHooks, stripTypeScriptTypes } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const auditPin = "7ee5c7fdbc87e197289e5522336f7a3e205f7a8e";
const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
const engine = git("rev-parse", "--verify", "--end-of-options", (process.env.VISUALS_ENGINE_BASE ?? auditPin) + "^{commit}").trim();
const read = (path) => git("show", engine + ":" + path);
const deps = pathToFileURL(resolve(process.env.VISUALS_DEPS ?? ".", "package.json")).href;
const sourceDir = git("ls-tree", "--name-only", engine, "--", "engine").trim() || "src";
const src = pathToFileURL(resolve(sourceDir) + "/").href;

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith(src)) return { url: specifier, shortCircuit: true };
    if (context.parentURL?.startsWith(src)) {
      if (specifier.startsWith(".")) return { url: new URL(specifier, context.parentURL).href, shortCircuit: true };
      return next(specifier, { ...context, parentURL: deps });
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!url.startsWith(src)) return next(url, context);
    const path = url.slice(src.length);
    let source = read(sourceDir + "/" + path);
    if (path === "deals/plan-read.ts" && process.env.VISUALS_LOOKUP_DRIFT === "1") {
      const changed = source.replace("t.deal_kind = ${kind}", "t.deal_kind = 'lease'");
      assert.notEqual(changed, source, "the lookup drift control must change the candidate source");
      source = changed;
    }
    return { format: "module", source: stripTypeScriptTypes(source), shortCircuit: true };
  },
});

const { boardTimeline, planForRead, typicalLengthsOf } = await import(src + "deals/plan-read.ts");
const { planOf } = await import(src + "deals/plan.ts");
const { DummyDriver, Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler, sql } = createRequire(deps)("kysely");
const db = new Kysely({ dialect: {
  createAdapter: () => new PostgresAdapter(),
  createDriver: () => new DummyDriver(),
  createIntrospector: (db) => new PostgresIntrospector(db),
  createQueryCompiler: () => new PostgresQueryCompiler(),
} });

const detail = read(sourceDir + "/deals/next-detail.ts");
const board = read(sourceDir + "/deals/next-board.ts");
assert.match(detail, /typicalLengthsOf\(eb\.ref\("d\.kind"\)\)\.as\("typical_lengths"\)/);
assert.match(detail, /= planForRead\([\s\S]*?lengths: typical_lengths/);
assert.match(detail, /plan: \{[^]*?\.\.\.plan,/);
assert.match(board, /\.\.\.planFactsOf\(db, eb\.ref\("board\.id"\), eb\.ref\("board\.kind"\)\),[^]*?\.as\("timeline_facts"\)/);
assert.match(board, /boardTimeline\(\{\s*\.\.\.deal,\s*\.\.\.timeline_facts/);
assert.match(read(sourceDir + "/deals/plan-read.ts"), /lengths: typicalLengthsOf\(kind\)/);
for (const column of ["d.kind", "board.kind"]) {
  const lookup = typicalLengthsOf(sql.ref(column)).compile(db).sql;
  const [table, field] = column.split(".");
  assert.ok(lookup.includes('from typical_length t where t.deal_kind = "' + table + '"."' + field + '"'),
    "duration lookup must use the stored kind for " + column);
}

const seed = [...read("schema/seed-typical-lengths.sql").matchAll(/\('([a-z_]+)', '([a-z0-9_]+)', (\d+)\)/g)];
assert.equal(seed.length, 19);
assert.ok(seed.every((row) => row[1] === "lease"));
const lengthsFor = (kind) => Object.fromEntries(seed.filter((row) => row[1] === kind).map((row) => [row[2], Number(row[3])]));

const baseline = read("schema/next.sql").split("create function workflow_baseline()")[1]?.split("\nend;")[0];
assert.ok(baseline, "the workflow baseline must exist");
const rows = [...baseline.matchAll(/\('([^']+)', '([^']+)', '([^']+)', array\[([^\]]*)\]::text\[\], '([^']+)', (\d+)\)/g)];
function workflow(template, finished = {}) {
  const steps = rows.filter((row) => row[4].includes("'" + template + "'"));
  return {
    id: "fixture-workflow", version: 1, state: "current",
    selector: template === "renewal" ? "renewal" : "standard", deal_kind: "lease",
    steps: steps.map(([, todo_key, phase, label, , completion_mode, placement]) => ({
        todo_key, phase, label, completion_mode,
        position: 1 + steps.filter((row) => row[2] === phase && Number(row[6]) < Number(placement)).length,
        notes: null, skipped: false, skip_reason: null, settled: false,
        finished_on: finished[todo_key] ?? null,
      })),
  };
}
const facts = {
  id: "fixture-deal", owner: null, lease: null, invoiced_on: null,
  reason: null, type: "lease", renewal_lease_unrecorded: false,
  phase: "negotiation", outcome: null, today: "2026-11-29",
  workflow: workflow("lease", { loi_submission: "2026-11-20" }),
  phase_spans: [{ phase: "negotiation", from_on: "2026-11-12", to_on: null }],
  steps: [], commissions: [], attention: null, own_dates: {},
  critical_dates: [{ id: "fixture-date", kind: "loi_expiry", due_on: "2026-11-30", status: "open", source: null }],
};
const estimated = (plan) => plan.rows.filter((row) => row.state === "expected" && row.expected_to_on);
function project(kind, overrides = {}, signing = null) {
  const input = { ...facts, kind, lengths: lengthsFor(kind), ...overrides };
  const { plan } = planForRead(input);
  const { timeline } = boardTimeline(input);
  assert.equal(plan.expected_signing_on, signing);
  assert.equal(timeline.expected_signing_on, signing);
  assert.deepEqual(timeline.stale, plan.stale);
  assert.equal(plan.rows.find((row) => row.kind === "critical_date")?.on, "2026-11-30");
  assert.equal(timeline.dates.find((row) => row.id === "critical-date:fixture-date")?.on, "2026-11-30");
  return plan;
}

const lease = project("lease", {}, "2027-03-10");
assert.deepEqual(estimated(lease).map(({ id, expected_to_on }) => [id, expected_to_on]), [
  ["business_terms", "2026-12-31"], ["contract_draft", "2027-01-10"],
  ["attorney_comments", "2027-01-31"], ["legal_review", "2027-02-10"],
  ["ti_scope", "2027-02-24"], ["executed_lease", "2027-03-10"],
  ["commencement_letter", "2027-03-20"], ["executed_comp", "2027-03-27"],
  ["expiration_recorded", "2027-04-02"], ["invoice_recorded", "2027-04-05"],
  ["commission_received", "2027-05-05"],
]);
assert.equal(lease.rows.find((row) => row.id === "loi_grid")?.expected_to_on, "2026-12-11");
assert.ok(lease.arrows.some((arrow) => arrow.to === "critical-date:fixture-date" && arrow.at_risk));
for (const kind of [null, "other", "purchase", "land"]) assert.equal(estimated(project(kind)).length, 0);

for (const [phase, gap] of [["research", "current_lease_abstraction"], ["site_selection", "renewal_analysis"]]) {
  const renewal = project("lease", {
    phase, reason: "renewal", phase_spans: [{ phase, from_on: "2026-11-12", to_on: null }],
    workflow: workflow("renewal", { representation: "2026-11-14", requirements: "2026-11-18", market_survey: "2026-11-20" }),
  });
  const firstUnfinished = renewal.rows.find((row) => row.kind === "todo" && row.phase === phase && row.state === "expected");
  assert.equal(firstUnfinished?.id, gap);
  assert.equal(firstUnfinished.typical_days, null);
  assert.equal(estimated(renewal).length, 0);
  assert.equal(renewal.stale, null);
}

project("lease", {
  reason: "renewal", workflow: workflow("renewal", { loi_submission: "2026-11-20" }),
}, "2027-03-10");

const { ti_scope, ...lengthsWithoutTi } = lengthsFor("lease");
const partial = project("lease", { lengths: lengthsWithoutTi });
assert.equal(ti_scope, 14);
assert.equal(estimated(partial).at(-1)?.id, "legal_review");
assert.equal(partial.rows.find((row) => row.id === "ti_scope")?.typical_days, null);

const stale = project("lease", { today: "2027-01-02" });
assert.deepEqual(stale.stale, { phase: "negotiation", days: 43 });
assert.equal(estimated(stale).length, 0);

const galleryIds = new Set(["loi_submission", "loi_grid", "business_terms", "contract_draft", "attorney_comments", "executed_lease", "commencement_letter"]);
const galleryChecklist = planForRead({ ...facts, lengths: lengthsFor("lease") }).checklist;
const gallery = planOf({
  ...facts, lengths: lengthsFor(process.env.VISUALS_NEGATIVE === "1" ? null : "lease"),
  checklist: { phases: galleryChecklist.phases.map((phase) => ({
    ...phase, items: phase.items.filter((item) => galleryIds.has(item.id)),
  })) },
});
assert.equal(estimated(gallery).length, 5, "the gallery lease must project five successor bars");
assert.equal(gallery.expected_signing_on, "2027-02-14");
console.log(engine + " both projections: full lease March 10, renewal gaps and stale lease undated, gallery lease February 14");
JS
```

Use both negative controls. Prefix the same command with `VISUALS_NEGATIVE=1` to remove only the gallery fixture kind. Expect `the gallery lease must project five successor bars` with actual 0 and expected 5. For the dispatch probe, keep the refreshed engine base and prefix the command with `VISUALS_LOOKUP_DRIFT=1`. This substitutes a constant lease selector in memory. Expect `duration lookup must use the stored kind for d.kind`. A different failure does not pass either control.

## Browser evidence in this drawing

The app Plan entry from the audit pin was bundled and mounted in Chromium. It received synthetic results from the pinned engine's `planOf` and an inert request function. The bundle used the app's timeline and token CSS. Its surrounding header was simulated. The lease fixture rendered five expected bars and six visible workflow arrows at 1440 px in each theme. Its selected Month zoom showed the shortened sequence through February 14 signing. The full release fixture below includes the remaining baseline steps. Its date list rendered the same projection at 390 px. Removing the kind match left zero expected bars at 1440 px while a recorded LOI expiry remained. The coordinator's signed-in walk is recorded separately in [Current state](current-state.md#plan-in-production).

The static gallery was exercised at 1440x900 and 390x844 in both themes. At each size, its document fit the viewport width. Fan and restack, changing the add kind, stepping to the next Activity match, and sign-out confirmation changed the mockup's local state. The gallery made no API calls.

## Synthetic release trace

Use the approved drawing, the exact release candidates of both repos, and a fresh rehearsal copy with synthetic records. Seed and approve the baseline workflow in the fixture, then check the selected revision and ordered steps returned by the effective checklist before checking dates. Run through the same app and writer doors a partner uses. The terminal result is one corrected lease with a dated staircase in Plan and the same signing date in Deals Timeline. An unresolved deal keeps recorded facts and says why there are no expected dates. The two cases share the same phase, workflow dates and critical date.

| Row          | Trigger and inputs                                                                                                                                                                         | Expected result and persistent fields                                                                                                                                                                                                                          | Comparison or stand-in                                                                                                                                                                                                             |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R01 · V-01.1 | Research has stamped evidence of lease for A. B has conflicting evidence. Both have null kind. File pins IDs and versions.                                                                 | Rehearsal write changes A's kind to `lease` once. B kind stays null. Each keeps phase, reason, owner, critical dates and target dates.                                                                                                                         | Compare exact rows and one kind change stamp. If the rehearsal apply fails, set only A's kind by the authorized fixture writer and mark later rows as after a stand-in.                                                            |
| R02 · V-01.2 | Open A in Negotiating with the current baseline lease workflow, LOIs sent November 20, 2026, Central today November 29, and the 19 seed durations. LOI expires November 30.                | Both read doors return signing on **March 10, 2027**. Terms comparison ends December 11, 2026. The November 30 LOI expiry remains a recorded diamond with an at-risk arrow.                                                                                    | Assert detail `plan.expected_signing_on` and board `timeline.expected_signing_on`. Compare the effective checklist and all dated detail rows to the probe. If a read fails, use the corresponding pinned projection as a stand-in. |
| R03 · V-01.2 | Open A at 1440x900 and 1280x640 in both themes. Then open at 390x844.                                                                                                                      | Existing chart and date list show the same days. View the sequence through signing at Month zoom. Today, milestones, Recorded only, exact edit and Undo still work.                                                                                            | Assert expected and recorded attributes, arrow endpoints and visible bounds. Check date list text and page width.                                                                                                                  |
| R04 · V-01.2 | Open B. Repeat with known purchase, land and Other, including a saved target on one unsupported deal. Open A with the TI scope length removed.                                             | B names the missing kind. Each unsupported kind names the missing timing profile and shows recorded dates only. The saved target stays intact. A keeps projected dates through Healthcare lease review on February 10 and says the forecast stops at TI scope. | Verify `kind_not_recorded`, `no_typical_lengths`, and `missing_todo_length` with `ti_scope`. Assert null signing in both read doors, retained milestones, and zero new date writes.                                                |
| R05 · V-01.3 | A to-do has four eligible samples, then five. One invalid/copied start day and a second kind each have extra examples.                                                                     | The fifth eligible sample admits the median. Reading leaves the stored days unchanged. A partner's **Use measured** edit changes the one kind/key pair.                                                                                                        | Compare stored default, measure count, version and new forecast after save. Existing measurement support defines eligible to-dos.                                                                                                  |
| R06 · V-01.2 | Open a lease with the recorded renewal workflow in Research after intake, then a renewal in Site Selection after market survey. Repeat in Negotiating after LOI submission with R02 dates. | Research stops at Current lease abstraction. Site Selection stops at Renewal versus relocation analysis. In Negotiating, the earlier untimed steps are behind the current phase and signing projects to March 10.                                              | Assert the exact gap keys in detail, null signing in both read doors for each early renewal, and March 10 in both for Negotiating. Check that recorded milestones remain.                                                          |
| R07 · V-01.2 | Open A with R02 facts and no saved targets on January 2, 2027. Terms comparison has sat 43 days against a 21-day length.                                                                   | Both reads report stale in Negotiating with 43 days and no signing date. Detail has no timing gap prompt. The recorded LOI expiry is still available under the existing milestone filters.                                                                     | Assert `stale`, null detail `forecast_gap`, null signing, zero dated expected rows, and a recorded November 30 LOI expiry in both reads.                                                                                           |

Run the other [slice proofs](slices.md) on the same integrated heads. If a stand-in changes a later input, record the changed value and run on from there. Record any unexercised path. Re-run from the original seed state after fixes.

## Production read-back owner

The coordinator owns the read and the evidence stays in private plans. The research handoff needs the distinct active/open deal kinds using the board's actual eligibility rules, duration coverage by effective workflow key, stale counts, and counts of dated forecast rows and real milestones after the approved apply. Take a few exact representative screen reads for evidence. Record the worker revision and route switches. Do not use a screenshot or an all-state count to infer the open-deal breakdown. Match any newly untimed profile to its actual owner before changing defaults.
