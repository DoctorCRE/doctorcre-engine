# Verification

## Reproduce the forecast mismatch

Run from the engine checkout with Node 22 or later. The probe reads the pinned implementation and seed from Git. It projects the seed as the exact lookup in `typicalLengthsOf` does, then calls the existing engine date function. It needs neither a database nor a production connection.

```sh
node --input-type=module - <<'JS'
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";

const engine = "7ee5c7fdbc87e197289e5522336f7a3e205f7a8e";
const read = (path) => execFileSync("git", ["show", `${engine}:${path}`], { encoding: "utf8" });
const lookup = read("src/deals/plan-read.ts");
assert.match(lookup, /from typical_length t where t\.deal_kind = \$\{kind\}/);
assert.match(read("src/deals/next-detail.ts"), /typicalLengthsOf\(eb\.ref\("d\.kind"\)\)/);
assert.match(lookup, /lengths: typicalLengthsOf\(kind\)/);
const source = stripTypeScriptTypes(read("src/deals/plan.ts"));
const { planOf } = await import("data:text/javascript," + encodeURIComponent(source));
const seed = [...read("schema/seed-typical-lengths.sql").matchAll(/\('([a-z_]+)', '([a-z0-9_]+)', (\d+)\)/g)];
assert.equal(seed.length, 19);
const lengthsFor = (kind) => Object.fromEntries(seed.filter((row) => row[1] === kind).map((row) => [row[2], Number(row[3])]));
const item = (id, label, finished_on = null) => ({ id, label, status: finished_on ? "complete" : "pending", finished_on });
const facts = {
  phase: "negotiation", outcome: null, today: "2026-11-29",
  checklist: { phases: [
    { id: "negotiation", items: [item("loi_submission", "LOIs sent", "2026-11-20"), item("loi_grid", "Terms comparison"), item("business_terms", "Agreed business terms")] },
    { id: "legal", items: [item("contract_draft", "Lease draft to attorney"), item("attorney_comments", "Attorney comments")] },
    { id: "closing", items: [item("executed_lease", "Executed lease"), item("commencement_letter", "Commencement letter")] },
  ] },
  phase_spans: [{ phase: "negotiation", from_on: "2026-11-12", to_on: null }],
  steps: [],
  critical_dates: [{ id: "fixture-date", kind: "loi_expiry", label: "LOI expiry", due_on: "2026-11-30", status: "open" }],
};
const planAt = (kind) => planOf({ ...facts, lengths: lengthsFor(kind) });
const estimated = (plan) => plan.rows.filter((row) => row.state === "expected" && row.expected_to_on);
for (const kind of [null, "other", "purchase"]) {
  const plan = planAt(kind);
  assert.equal(estimated(plan).length, 0);
  assert.equal(plan.expected_signing_on, null);
  assert.equal(plan.rows.find((row) => row.kind === "critical_date")?.on, "2026-11-30");
}
const plan = planAt(process.env.VISUALS_NEGATIVE === "1" ? null : "lease");
assert.equal(estimated(plan).length, 5, "the lease must project five successor bars");
assert.equal(plan.expected_signing_on, "2027-02-14");
assert.ok(plan.arrows.some((arrow) => arrow.from === "business_terms" && arrow.to === "contract_draft"));
assert.ok(plan.arrows.some((arrow) => arrow.to === "critical-date:fixture-date" && arrow.at_risk));
console.log("Null, Other and Purchase have no matching seed. The lease projects five bars and signing on February 14.");
JS
```

For the negative control, prefix the same command with `VISUALS_NEGATIVE=1`. This changes only the positive case's input kind. The assertion must fail with `the lease must project five successor bars`, actual 0 and expected 5. A different failure does not pass the negative control.

## Browser evidence in this drawing

The app Plan entry from the audit pin was bundled and mounted in Chromium. It received synthetic results from the pinned engine's `planOf` and an inert request function. The bundle used the app's timeline and token CSS. Its surrounding header was simulated. The lease fixture rendered five expected bars and six visible workflow arrows at 1440 px in each theme. Its selected Month zoom showed the sequence through signing. Its date list rendered the same projection at 390 px. Removing the kind match left zero expected bars at 1440 px while a recorded LOI expiry remained. The coordinator's signed-in walk is recorded separately in [Current state](current-state.md#plan-in-production).

The static gallery was exercised at 1440x900 and 390x844 in both themes. At each size, its document fit the viewport width. Fan and restack, changing the add kind, stepping to the next Activity match, and sign-out confirmation changed the mockup's local state. The gallery made no API calls.

## Synthetic release trace

Use the approved drawing, the exact release candidates of both repos, and a fresh rehearsal copy with synthetic records. Run through the same app and writer doors a partner uses. The terminal result is one corrected lease with a dated staircase in Plan and the same signing date in Deals Timeline. An unresolved deal keeps recorded facts and says why there are no expected dates. The two cases share the same phase, workflow dates and critical date.

| Row          | Trigger and inputs                                                                                                                    | Expected result and persistent fields                                                                                                                                                       | Comparison or stand-in                                                                                                                                                  |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R01 · V-01.1 | Research has stamped evidence of lease for A. B has conflicting evidence. Both have null kind. File pins IDs and versions.            | Rehearsal write changes A's kind to `lease` once. B kind stays null. Each keeps phase, reason, owner, critical dates and target dates.                                                      | Compare exact rows and one kind change stamp. If the rehearsal apply fails, set only A's kind by the authorized fixture writer and mark later rows as after a stand-in. |
| R02 · V-01.2 | Open A at Negotiating with LOIs sent November 20, Central today November 29, and the seeded lease durations. LOI expires November 30. | Detail and board project the same February 14 signing. Terms comparison expires later than LOI expiry, which is still a recorded November 30 diamond with a red arrow. No projection write. | Use the dates in the probe. If the reader fails, supply the pinned pure-plan result and mark browser rows as after a stand-in.                                          |
| R03 · V-01.2 | Open A at 1440x900 and 1280x640 in both themes. Then open at 390x844.                                                                 | Existing chart and date list show the same days. Month shows Negotiating through Closing. Today, milestones, Recorded only, exact edit and Undo still work.                                 | Browser assertions for expected/recorded attributes, path endpoints and actual visible bounds. Check date list text and no page overflow.                               |
| R04 · V-01.2 | Open B. Repeat with known purchase and a lease missing one effective duration.                                                        | B names missing kind. Purchase names the unsupported kind under Q1. The lease names the first unmeasured sequential to-do and retains earlier dates. All three retain recorded facts.       | Assert distinct reasons and no stored new dates. Try stale separately and confirm existing age takes precedence.                                                        |
| R05 · V-01.3 | A to-do has four eligible samples, then five. One invalid/copied start day and a second kind each have extra examples.                | The fifth eligible sample admits the median. Reading leaves the stored days unchanged. A partner's **Use measured** edit changes the one kind/key pair.                                     | Compare stored default, measure count, version and new forecast after save. Existing measurement support defines eligible to-dos.                                       |

Run the other [slice proofs](slices.md) on the same integrated heads. If a stand-in changes a later input, record the changed value and run on from there. Record any unexercised path. Re-run from the original seed state after fixes.

## Production read-back owner

The coordinator owns the read and the evidence stays in private plans. The research handoff needs the distinct active/open deal kinds using the board's actual eligibility rules, duration coverage by effective workflow key, stale counts, and counts of dated forecast rows and real milestones after the approved apply. Take a few exact representative screen reads for evidence. Record the worker revision and route switches. Do not use a screenshot or an all-state count to infer the open-deal breakdown. Match any newly untimed profile to its actual owner before changing defaults.
