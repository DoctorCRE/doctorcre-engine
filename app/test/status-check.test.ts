// V5-UX-C15 — one test per checkable-done clause, plus the static page rules.
//
// The refusal reasons below deliberately carry the shape of CARR's own /health
// body, runbook path included, because the clause that matters most here is
// that none of it can reach a rendered sentence (CR-AC-26).

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { FixtureHtmlRewriter } from "./fixtures/worker-html.ts";

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

type StatusRead = { state: string; observed_at?: string; payload?: unknown; reason?: string; id?: string };
type Snapshot = { saved_at: string; reads: StatusRead[] };
type SnapshotStorage = Pick<Storage, "getItem" | "setItem">;

type StatusModel = {
  appCheckText: (release: StatusRead | undefined) => string;
  readSnapshot: (storage: SnapshotStorage | null) => Snapshot | null;
  snapshotFromReads: (reads: Record<string, StatusRead>, nowMs: number) => Snapshot;
  statusHeadline: (options: { release: StatusRead; snapshot?: Snapshot | null; jobsNeedingAttention?: number }) => {
    scenario: number;
    headline: string;
    lastKnown: boolean;
    lastKnownAsOf?: string;
    action: string;
  };
  writeSnapshot: (storage: SnapshotStorage | null, snapshot: Snapshot) => boolean;
  APP_READ_ID: string;
  SNAPSHOT_KEY: string;
  PROVIDER_LINKS: readonly { href: string; id: string }[];
  SNAPSHOT_READ_KEYS: readonly string[];
};
function isStatusModel(value: unknown): value is StatusModel {
  return (
    typeof value === "object" &&
    value !== null &&
    "appCheckText" in value &&
    typeof value.appCheckText === "function" &&
    "readSnapshot" in value &&
    typeof value.readSnapshot === "function" &&
    "snapshotFromReads" in value &&
    typeof value.snapshotFromReads === "function" &&
    "statusHeadline" in value &&
    typeof value.statusHeadline === "function" &&
    "writeSnapshot" in value &&
    typeof value.writeSnapshot === "function" &&
    "APP_READ_ID" in value &&
    typeof value.APP_READ_ID === "string" &&
    "SNAPSHOT_KEY" in value &&
    typeof value.SNAPSHOT_KEY === "string" &&
    "PROVIDER_LINKS" in value &&
    Array.isArray(value.PROVIDER_LINKS) &&
    "SNAPSHOT_READ_KEYS" in value &&
    Array.isArray(value.SNAPSHOT_READ_KEYS)
  );
}
const statusModel: unknown = await import(import.meta.resolve("../src/ui/js/status-model.ts"));
if (!isStatusModel(statusModel)) throw new Error("Missing expected exports from ../src/ui/js/status-model.ts");
const {
  appCheckText,
  readSnapshot,
  snapshotFromReads,
  statusHeadline,
  writeSnapshot,
  APP_READ_ID,
  SNAPSHOT_KEY,
  PROVIDER_LINKS,
  SNAPSHOT_READ_KEYS,
} = statusModel;

const root = new URL("..", import.meta.url);
const read = (file: string) => readFile(new URL(file, root), "utf8");
const html = await read("status.html");
const pageJs = await read("src/ui/js/status.ts");
const routes = (await import("../src/ui/js/routes.ts")).routeContract;

const LEAKY = "database probe failed: connection refused. Runbook: DNA/runbooks/database-down.md";
const CLOCK = "2026-09-17T15:04:00.000Z";

const answered = (observed_at = CLOCK) => ({ state: "read", observed_at, payload: { ok: true } });
const refused = (reason = LEAKY) => ({ state: "unknown", reason });

const release = {
  state: "read",
  observed_at: CLOCK,
  payload: { service: "doctorcre-app", environment: "staging", source_commit: "a".repeat(40) },
};

/* ------------------------------------------------------------------ headline */

test("scenario 1: the app answered about its release", () => {
  const model = statusHeadline({ release });
  assert.equal(model.scenario, 1);
  assert.equal(model.headline, "DoctorCRE is available.");
  assert.equal(model.lastKnown, false);
});

test("one failing job changes the available headline and an app outage takes precedence", () => {
  assert.equal(statusHeadline({ release, jobsNeedingAttention: 1 }).headline, "1 system job needs attention.");
  assert.equal(
    statusHeadline({ release: refused(), jobsNeedingAttention: 1 }).headline,
    "The DoctorCRE app itself did not answer.",
  );
});

test("scenario 3: the app did not answer and a snapshot exists, timestamped and captioned", () => {
  const snapshot = snapshotFromReads({ [APP_READ_ID]: answered() }, Date.parse(CLOCK));
  const model = statusHeadline({ release: refused(), snapshot });
  assert.equal(model.scenario, 3);
  assert.equal(model.headline, "The DoctorCRE app itself did not answer.");
  assert.equal(model.lastKnown, true);
  assert.match(required(model.lastKnownAsOf), /^as of \d{1,2}:\d{2} (AM|PM)$/);
  assert.equal(model.action, "Check the provider status pages below.");
});

test("scenario 4: the app did not answer and nothing is stored on this device", () => {
  const model = statusHeadline({ release: refused(), snapshot: null });
  assert.equal(model.scenario, 4);
  assert.equal(model.lastKnown, false);
  assert.equal(model.action, "Check the provider status pages below.");
});

const times: [string, string, string][] = [
  ["winter", "2026-01-17T17:00:00Z", "11:00 AM"],
  ["summer", "2026-07-17T17:00:00Z", "12:00 PM"],
];
for (const [season, instant, central] of times) {
  test(`the current and saved check times use Central time in ${season}`, () => {
    const read = answered(instant);
    const snapshot = snapshotFromReads({ [APP_READ_ID]: read }, Date.parse(instant));
    assert.equal(appCheckText(read), `Checked ${central}`);
    assert.equal(appCheckText(snapshot.reads[0]), `Checked ${central}`);
    assert.equal(statusHeadline({ release: refused(), snapshot }).lastKnownAsOf, `as of ${central}`);
  });
}

test("check time is unavailable when the app refuses or returns an invalid instant", () => {
  assert.equal(appCheckText(refused()), "Check time unavailable");
  assert.equal(appCheckText(answered("invalid")), "Check time unavailable");
});

/* ------------------------------------------------------------------- snapshot */

test("the snapshot holds no payload rows", () => {
  const snapshot = snapshotFromReads(
    {
      [APP_READ_ID]: answered(),
    },
    Date.parse(CLOCK),
  );
  assert.equal(snapshot.saved_at, CLOCK);
  assert.equal(snapshotFromReads({}, 0).saved_at, "1970-01-01T00:00:00.000Z");
  assert.equal(snapshot.reads.length, 1);
  for (const row of snapshot.reads) {
    assert.deepEqual(Object.keys(row).sort(), [...SNAPSHOT_READ_KEYS].sort(), `${row.id} carries a key it may not`);
  }
  const stored = JSON.stringify(snapshot);
  for (const leak of ["title", "human_ref", "count", "items", "payload", "ref", "severity"]) {
    assert.ok(!stored.includes(`"${leak}"`), `the snapshot leaked ${leak}`);
  }
});

test("snapshots fall back on invalid data or refused storage and report unexpected failures", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const store = new Map<string, string>();
  const storage: SnapshotStorage = {
    getItem: (key) => (store.has(key) ? required(store.get(key)) : null),
    setItem: (key, value) => store.set(key, value),
  };
  assert.equal(readSnapshot(storage), null, "an empty device has no snapshot");

  store.set(SNAPSHOT_KEY, "{not json");
  assert.equal(readSnapshot(storage), null);
  store.set(SNAPSHOT_KEY, JSON.stringify({ schema: "something-else", saved_at: CLOCK, reads: [] }));
  assert.equal(readSnapshot(storage), null);
  store.set(
    SNAPSHOT_KEY,
    JSON.stringify({ schema: "doctorcre-status-snapshot.v1", saved_at: "not a time", reads: [] }),
  );
  assert.equal(readSnapshot(storage), null);

  const snapshot = snapshotFromReads({ [APP_READ_ID]: answered() }, Date.parse(CLOCK));
  const blocked = {
    getItem: () => {
      throw new DOMException("Synthetic storage refusal", "SecurityError");
    },
    setItem: () => {
      throw new DOMException("Synthetic storage quota", "QuotaExceededError");
    },
  };
  const failing = {
    getItem: () => {
      throw new TypeError("Synthetic read details");
    },
    setItem: () => {
      throw new TypeError("Synthetic write details");
    },
  };
  for (const unavailable of [null, blocked, failing]) {
    assert.equal(readSnapshot(unavailable), null);
    assert.equal(writeSnapshot(unavailable, snapshot), false);
  }
  assert.deepEqual(
    warn.mock.calls.map((call) => call.arguments),
    [
      ["Could not read the saved status snapshot", { name: "TypeError" }],
      ["Could not save the status snapshot", { name: "TypeError" }],
    ],
  );

  assert.equal(writeSnapshot(storage, snapshot), true);
  const back = required(readSnapshot(storage));
  assert.equal(back.saved_at, CLOCK);
  assert.equal(back.reads.length, 1);
  for (const row of back.reads) assert.deepEqual(Object.keys(row), [...SNAPSHOT_READ_KEYS]);
});

/* -------------------------------------------------------------- scope and links */

test("the provider links are anchors this page never fetches", () => {
  assert.deepEqual(
    PROVIDER_LINKS.map((link) => link.href),
    ["https://www.cloudflarestatus.com/", "https://neonstatus.com/", "https://www.githubstatus.com/"],
  );
  for (const link of PROVIDER_LINKS) {
    assert.ok(!pageJs.includes(`fetch("${link.href}`), `${link.id} must never be fetched`);
    assert.ok(!pageJs.includes(link.href), `${link.id} belongs in the model, not in a page fetch`);
  }
  assert.match(pageJs, /target: "_blank", rel: "noopener"/);
});

/* --------------------------------------------------------------- static page */

test("the route is pinned", () => {
  assert.equal(routes.routes["/status"], "status.html");
});

test("an unsigned visitor can follow a System deep link to the existing status page", async (t) => {
  Object.defineProperty(globalThis, "HTMLRewriter", { configurable: true, value: FixtureHtmlRewriter });
  t.after(() => Reflect.deleteProperty(globalThis, "HTMLRewriter"));
  const { handleDoctorcreRequest } = await import("../src/worker.ts");
  const origin = "https://example.test";
  const env = {
    APP_ENV: "fixture",
    ASSETS: {
      fetch: async (request: Request) =>
        new URL(request.url).pathname === "/status.html"
          ? new Response(html, { headers: { "content-type": "text/html" } })
          : new Response(null, { status: 404 }),
    },
    PARTNER_APP: {
      fetch: async () => new Response(null, { status: 401 }),
    },
  };
  const response = await handleDoctorcreRequest(new Request(origin + "/system?mode=live"), env);
  assert.equal(response.status, 308);
  assert.equal(response.headers.get("location"), origin + "/status?mode=live");
  const page = await handleDoctorcreRequest(new Request(origin + "/status?mode=live"), env);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<h1[^>]*>System<\/h1>/);
});

test("the page is read-only: no command dock, no Doc mount, no write verb", () => {
  assert.match(html, /<title>System · DoctorCRE<\/title>/);
  assert.doesNotMatch(html, /doc-fab|docChat|docTranscript/, "Doc needs CARR and cannot be the fallback");
  assert.doesNotMatch(html, /command-dock|commandDock|receipt-dock/, "there is no command dock here");
  assert.doesNotMatch(pageJs, /mountDocDock|mountCommandDock/);
  for (const write of ["addLoop", "patchDealField", "closeIncident", "adjudicate", "updateDeal", "setNextStep"]) {
    assert.ok(!pageJs.includes(write), `the status page must not ${write}`);
  }
  assert.doesNotMatch(html, /<form\b/, "nothing on this page is submitted");
  assert.equal([...html.matchAll(/aria-live="polite" role="status"/g)].length, 1, "one status live region");
  assert.doesNotMatch(html, /<p class="(?:intro|lede|description)"/);
  for (const match of html
    .replace(/\d{4}-\d{2}-\d{2}T\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?Z?/g, "<iso>")
    .matchAll(/\b\d{1,2}:\d{2}\b(.{0,4})/g)) {
    assert.match(required(match[1]), /^\s*(AM|PM)/, `"${match[0]}" prints without AM or PM`);
  }
});

test("the page reaches nothing but its own origin", () => {
  for (const match of pageJs.matchAll(/fetch\(`?([^`")]*)/g)) {
    assert.match(required(match[1]), /^[/$]/, `${match[1]} is not a same-origin path`);
  }
});

test("the scoreboard admits complete counts and rejects private text or invalid counts", () => {
  assert.ok("docScoreboardRows" in statusModel && typeof statusModel.docScoreboardRows === "function");
  const read = statusModel.docScoreboardRows;
  const row = {
    partner: "joe",
    drafts: { sent_unchanged: 0, sent_edited: 0, dropped: 0, waiting: 0 },
    suggestions: { accepted: 0, decided: 0, by_kind: [] },
    timeliness: { decided_within_two_workdays: 0, total_shown: 0 },
    background_runs: { approved: 0, total: 0, produced_item: 0, failed: 0 },
    handled_automatically: { total: 0, undone: 0 },
    rejection_reasons: [],
  };
  const payload = { schema: "doc-scoreboard.v1", window_days: 7, generated_at: CLOCK, partners: [row] };
  assert.ok(read(payload));
  for (const malformed of [
    { ...payload, schema: "doc-scoreboard.v0" },
    { ...payload, window_days: 8 },
    { ...payload, generated_at: "2026-02-30T15:00:00.000Z" },
    { ...payload, partners: [row, row] },
    { ...payload, partners: [{ ...row, subject: LEAKY }] },
    { ...payload, partners: [{ ...row, drafts: { ...row.drafts, waiting: -1 } }] },
    { ...payload, partners: [{ ...row, handled_automatically: { total: 1, undone: 2 } }] },
    { ...payload, partners: [{ ...row, rejection_reasons: [{ reason: LEAKY, count: 1 }] }] },
    {
      ...payload,
      partners: [
        { ...row, suggestions: { accepted: 1, decided: 1, by_kind: [{ kind: LEAKY, accepted: 1, decided: 1 }] } },
      ],
    },
  ]) {
    assert.equal(read(malformed), null);
  }
});
