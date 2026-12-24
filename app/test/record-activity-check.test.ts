import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

type RecordRef = { name: string; ref: string | null; id?: string; party_id?: string };
type ActivityRow = { what: string; actor: string | null; filedOn?: string | null; stepOwner?: string | null };
type Activity =
  | { state: "ready" | "empty"; rows: ActivityRow[] }
  | { state: "not_found" | "ambiguous" | "mismatch" | "no_ref" | "unavailable"; count?: number };
type ActivityModule = {
  ACTIVITY_LIMIT: number;
  activityCopy(view: { state: string; count?: number }): string;
  activityRequest(record: RecordRef, dataset?: string): { ref: string; query: string; limit: number } | null;
  activityState(record: RecordRef, answer: unknown, dataset?: string): Activity;
};
function isActivityModule(value: unknown): value is ActivityModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "ACTIVITY_LIMIT" in value &&
    typeof value.ACTIVITY_LIMIT === "number" &&
    "activityCopy" in value &&
    typeof value.activityCopy === "function" &&
    "activityRequest" in value &&
    typeof value.activityRequest === "function" &&
    "activityState" in value &&
    typeof value.activityState === "function"
  );
}
const activity: unknown = await import(import.meta.resolve("../src/ui/js/record-activity-model.ts"));
if (!isActivityModule(activity)) throw new Error("Expected record activity exports");
const { ACTIVITY_LIMIT, activityCopy, activityRequest, activityState } = activity;
function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

function rows(activity: Activity) {
  if (!("rows" in activity)) throw new Error("Expected an activity timeline");
  return activity.rows;
}

const ROOT = new URL("../", import.meta.url);
const read = (path: string) => readFile(new URL(path, ROOT), "utf8");

const vendor = { id: "7d1c5b52-0000-4000-8000-000000000001", ref: "V-CPA-006", name: "Demo Gulf Coast CPA" };
function completed<T>(target: string | null, timeline: T) {
  return {
    state: "completed",
    query: vendor.name,
    match: { kind: "vendor", name: vendor.name, target },
    catch_up: { timeline },
  };
}
const row = (
  overrides: {
    entry_kind?: string;
    actor?: string;
    verb?: string;
    summary?: string | null;
    occurred_at?: string | null;
    filed_on?: { kind: string; name: string } | null;
    step_owner?: string | null;
  } = {},
) => ({
  entry_kind: "activity",
  occurred_at: "2026-09-18T15:30:00.000Z",
  actor: "joe",
  verb: "log-activity",
  summary: "Called about the Q3 referral",
  detail: { secret: "never shown" },
  owed: null,
  ...overrides,
});

test("the request is the record's own name, bounded; a record with no name or no ref sends nothing", () => {
  assert.deepEqual(activityRequest(vendor), { query: "Demo Gulf Coast CPA", limit: ACTIVITY_LIMIT, ref: vendor.ref });
  assert.equal(activityRequest({ ...vendor, name: "  " }), null);
  assert.equal(activityRequest({ ...vendor, ref: null }), null, "without a ref the answer could never be verified");
  assert.equal(activityRequest({ ...vendor, name: "x".repeat(201) }), null);
  assert.ok(ACTIVITY_LIMIT >= 1 && ACTIVITY_LIMIT <= 50);
});

test("the timeline shows only when the single match IS this record, by ref", () => {
  const state = activityState(
    vendor,
    completed("V-CPA-006", [row(), row({ entry_kind: "event", verb: "update-vendor", summary: null })]),
  );
  assert.equal(state.state, "ready");
  assert.equal(rows(state).length, 2);
  assert.deepEqual(rows(state)[0], {
    when: "2026-09-18T15:30:00.000Z",
    actor: "Joe",
    what: "Called about the Q3 referral",
    kind: "activity",
    owed: null,
  });
  assert.equal(required(rows(state)[1]).what, "Update vendor", "a row with no summary is named by its verb, in words");
  assert.ok(!JSON.stringify(state).includes("never shown"), "the raw detail object is never carried to the page");
  assert.equal(activityState(vendor, completed("v-cpa-006", [row()])).state, "ready", "refs compare without case");
});

const authorCases: [string, string][] = [
  ["vendors", "V-CPA-006"],
  ["clients", "C-901"],
];
for (const [dataset, ref] of authorCases)
  test(`${dataset} activity names a job author plainly`, () => {
    const timeline = ["agent", "old_system", "call_capture"].map((actor, index) =>
      row({ actor, occurred_at: `2026-09-1${8 - index}T15:30:00.000Z` }),
    );
    const state = activityState({ ...vendor, ref }, completed(ref, timeline), dataset);
    assert.deepEqual(
      rows(state).map((item) => item.actor),
      ["Written by the assistant", "Imported from prior records", null],
    );
  });

test("a unique match that is a DIFFERENT record is refused, never shown under this name", () => {
  assert.deepEqual(activityState(vendor, completed("C-127", [row()])), { state: "mismatch" });
  assert.deepEqual(activityState(vendor, completed(null, [row()])), { state: "mismatch" });
});

test("vendor activity uses the party UUID even when the feed returns a different display reference", () => {
  const record = { ...vendor, party_id: "00000000-0000-4000-8000-000000000302" };
  assert.equal(activityRequest(record, "vendors")?.ref, record.party_id);
  const answer = completed(record.party_id, [row()]);
  const replyFor = (id: string, type = "vendor") => ({
    ...answer,
    catch_up: { ...answer.catch_up, subject: { type, id } },
  });
  assert.equal(activityState(record, replyFor(record.party_id), "vendors").state, "ready");
  assert.equal(activityState(record, replyFor(record.party_id, "client"), "vendors").state, "ready");
  assert.deepEqual(activityState(record, replyFor(vendor.id), "vendors"), { state: "mismatch" });
  assert.deepEqual(activityState(record, replyFor(record.party_id, "deal"), "vendors"), { state: "mismatch" });
});

test("no match, several matches and a malformed answer are each their own state", () => {
  assert.deepEqual(activityState(vendor, { state: "not_found", candidates: [] }), { state: "not_found" });
  assert.deepEqual(activityState(vendor, { state: "needs_disambiguation", candidate_count: 3, candidates: [] }), {
    state: "ambiguous",
    count: 3,
  });
  assert.deepEqual(activityState(vendor, { state: "needs_disambiguation", candidates: [{}, {}] }), {
    state: "ambiguous",
    count: 2,
  });
  assert.deepEqual(activityState(vendor, completed("V-CPA-006", "soon")), { state: "unavailable" });
  assert.deepEqual(activityState(vendor, null), { state: "unavailable" });
  assert.deepEqual(activityState({ ...vendor, ref: "" }, completed("V-CPA-006", [row()])), { state: "no_ref" });
});

test("a verified record with no timeline rows is empty, which is not the same as unreadable", () => {
  assert.deepEqual(activityState(vendor, completed("V-CPA-006", [])), { state: "empty", rows: [] });
  assert.notEqual(activityCopy({ state: "empty" }), activityCopy({ state: "unavailable" }));
});

test("every state has plain copy, and the unverifiable ones say why nothing is shown", () => {
  for (const state of ["loading", "empty", "not_found", "ambiguous", "mismatch", "no_ref", "unavailable"]) {
    assert.ok(activityCopy({ state, count: 2 }).length > 10, state);
  }
  assert.match(activityCopy({ state: "ambiguous", count: 2 }), /2 matching records/);
  assert.match(activityCopy({ state: "mismatch" }), /different record/i);
});

test("the Vendors and Clients panel uses the activity adapter and validates exact records", async () => {
  const js = await read("src/ui/js/workspace-business-panel.ts");
  assert.match(js, /findAndCatchUp\(/);
  assert.match(js, /activityState\(/);
  assert.match(js, /activityRequest\(/);
  // V2 (S3a): history rows answer the pointer with a token-timed hairline step
  // and never move; no entrance keyframe and no transform, in either motion mode.
  const css = await read("css/workspace-business.css");
  const rule = css.match(/\.activity-row\s*\{[^}]*\}/);
  assert.ok(rule, "the activity row is styled");
  assert.match(rule[0], /transition:[^;]*var\(--duration-hover\)/, "the hover step uses the shared duration token");
  assert.doesNotMatch(css, /@keyframes\s+(receipt-in|activity-rail)/, "no decorative entrance or rail keyframes");
  assert.doesNotMatch(css, /\.activity-row[^{]*\{[^}]*(animation|transform)\s*:/, "rows neither animate in nor move");
});

const sortCases: [string, string][] = [
  ["client", "C-901"],
  ["vendor", "V-901"],
];
for (const [kind, ref] of sortCases)
  test(`${kind} recent activity shows newest first and undated entries last`, () => {
    const timeline = [
      row({ summary: "Undated update", occurred_at: null }),
      row({ summary: "Earlier update", occurred_at: "2026-10-01T12:00:00.123001Z" }),
      row({ summary: "Latest update", occurred_at: "2026-10-01T07:00:00.123002-05:00" }),
      row({ summary: "Historic update", occurred_at: "1969-12-31T12:00:00Z" }),
      row({ summary: "Invalid date update", occurred_at: "unknown" }),
    ];
    const answer = completed(ref, timeline);
    answer.match.kind = kind;
    const result = activityState({ ...vendor, ref }, answer);
    assert.equal(result.state, "ready");
    assert.deepEqual(
      rows(result).map((item) => item.what),
      ["Latest update", "Earlier update", "Historic update", "Undated update", "Invalid date update"],
    );
    assert.equal(required(answer.catch_up.timeline[0]).summary, "Undated update");
  });

test("matching client and lead names resolve the requested client timeline", () => {
  const client = { name: "Example Practice", ref: "C-901" };
  const candidates = [
    { ref: "C-901", summary: "Client update" },
    { ref: "L-901", summary: "Lead update" },
  ];
  const request = activityRequest(client);
  const match = candidates.find((candidate) => candidate.ref === required(request).ref);
  assert.ok(match);
  const result = activityState(client, completed(match.ref, [row({ summary: match.summary })]));
  assert.equal(result.state, "ready");
  assert.equal(required(rows(result)[0]).what, "Client update");
});

test("a client entry filed to a deal, company or person names where it was filed", () => {
  const client = { name: "Example Practice", ref: "C-901" };
  const result = activityState(
    client,
    completed("C-901", [
      row({ summary: "Toured the suite", filed_on: { kind: "deal", name: " Example Suite Lease " } }),
      row({ summary: "Signed the lease", filed_on: { kind: "company", name: "Example Dental Group" } }),
      row({ summary: "Sent the plans", filed_on: { kind: "person", name: "Pat Example" } }),
      row({ summary: "Called the practice", filed_on: null }),
      row({ summary: "Unknown filing", filed_on: { kind: "property", name: "Example" } }),
    ]),
    "clients",
  );
  assert.deepEqual(
    rows(result).map(({ what, filedOn }) => ({ what, filedOn })),
    [
      { what: "Toured the suite", filedOn: "on deal Example Suite Lease" },
      { what: "Signed the lease", filedOn: "on Example Dental Group" },
      { what: "Sent the plans", filedOn: "on Pat Example" },
      { what: "Called the practice", filedOn: null },
      { what: "Unknown filing", filedOn: null },
    ],
  );
});

test("a client's next step names its owner, so two partners' identical steps read apart", () => {
  const client = { name: "Example Practice", ref: "C-901" };
  const step = {
    summary: "Run the rent comparison",
    verb: "next_step",
    filed_on: { kind: "deal", name: "Example Suite Lease" },
  };
  const result = activityState(
    client,
    completed("C-901", [
      row({ ...step, step_owner: "dell" }),
      row({ ...step, step_owner: "joe" }),
      row({ ...step, step_owner: null }),
      row({ summary: "Called the practice", filed_on: null }),
    ]),
    "clients",
  );
  assert.deepEqual(
    rows(result).map(({ what, stepOwner }) => ({ what, stepOwner })),
    [
      { what: "Run the rent comparison", stepOwner: "Dell’s step" },
      { what: "Run the rent comparison", stepOwner: "Joe’s step" },
      { what: "Run the rent comparison", stepOwner: null },
      { what: "Called the practice", stepOwner: null },
    ],
  );
});
