// V5-UX-B06 — Commercial charts and linked drilldown.
//
// One test per clause of the frozen spec, named B06-1 … B06-12. Each asserts
// over the MODEL (js/charts-model.js) rather than only over the page text,
// because a page that paints the right words from the wrong decision is the
// failure this suite exists to catch.
//
// Every test that needs a payload uses a synthetic `deal-room-board`
// fixture (test/fixtures/charts-synthetic.json), fed
// through the REAL live client adapter over an injected fetch — so the phase
// vocabulary has exactly one owner and the fixture cannot drift from the wire.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { TestContext } from "node:test";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

type LiveClientModule = {
  createLiveClient: (options: { fetchImpl: (path: string, init: { body: string }) => Promise<Response> }) => {
    getBoard: (options?: { workspace: string }) => Promise<Board>;
  };
};
const liveClientModule: unknown = await import(import.meta.resolve("../src/ui/js/live-client.ts"));
// The check types only the exports it exercises.
const { createLiveClient } = liveClientModule as LiveClientModule;

type ChartsModelModule = {
  accountRows: (accounts: unknown[]) => { name: string; review: string; counts: Count[] }[];
  barShare: (row: { count: number }, rows: { count: number }[]) => number;
  bucketRows: (deals: Deal[], field: string) => ChartRow[];
  CHARTS_STATE_COPY: Record<string, { title: string; retry: boolean } | undefined>;
  CHARTS_STATES: readonly string[];
  chartsAddress: (address: Address) => string;
  chartsPhase: (input: Address & { status: string; payload: unknown }) => string;
  classifyBoardFailure: (error: unknown) => string;
  countValue: (
    input: unknown,
  ) => { value: number; text: string; known: true } | { value: null; text: string; known: false };
  DIMENSION_IDS: readonly string[];
  dealsDestination: (
    group: string | null | undefined,
    pick: string | null | undefined,
  ) => { label: string; href: string };
  filterDeals: (deals: Deal[], group: string | null | undefined, pick: string | null | undefined) => Deal[];
  marketAttentionMatrix: (deals: Deal[]) => {
    rows: (ChartRow & { attentionCount: number; attentionRatio: number; cell: { code: string } })[];
    cells: Record<string, { count: number; marketKeys: string[] }>;
  };
  NO_VALUE_KEY: string;
  nextDateCoverage: (deals: Deal[]) => { total: number; withDate: number; without: number; sentence: string };
  ownerRows: (deals: Deal[]) => ChartRow[];
  parseChartsAddress: (search: string | undefined) => Address & { present: boolean };
  phaseRows: (deals: Deal[]) => ChartRow[];
  rowTotal: (rows: ChartRow[]) => number;
  selectionLabel: (group: string | null, pick: string | null) => string;
  touchCoverage: (deals: Deal[]) => { unknown: number; sentence: string };
  validBoardPayload: (payload: unknown) => boolean;
  waitingSummary: (deals: Deal[]) => { attentionLine: string; waitingLine: string };
};
const chartsModelModule: unknown = await import(import.meta.resolve("../src/ui/js/charts-model.ts"));
// The legacy charts-model.js module has no types for these exports.
const chartsModelExports = chartsModelModule as ChartsModelModule;
const {
  accountRows,
  barShare,
  bucketRows,
  CHARTS_STATE_COPY,
  CHARTS_STATES,
  chartsAddress,
  chartsPhase,
  classifyBoardFailure,
  countValue,
  DIMENSION_IDS,
  dealsDestination,
  filterDeals,
  marketAttentionMatrix,
  NO_VALUE_KEY,
  nextDateCoverage,
  ownerRows,
  parseChartsAddress,
  phaseRows,
  rowTotal,
  selectionLabel,
  touchCoverage,
  validBoardPayload,
  waitingSummary,
} = chartsModelExports;

type Deal = { id?: string; [key: string]: unknown };
type Account = { account_name: string; account_client_ref: string; [key: string]: unknown };
type Board = { deals: Deal[]; accounts: Account[]; open_session?: unknown };
type ChartRow = { key: string; label: string; count: number; missing: boolean };
type Count = { id: string; value: number | null; text: string; known: boolean };
type Address = { group?: string | null | undefined; pick?: string | null | undefined };
type ChartClient = { getBoard: (options: { signal: AbortSignal }) => Promise<Board> };
type ChartPage = {
  mountCharts: (options: { client: ChartClient }) => void;
  read: (options?: { push?: boolean }) => Promise<void>;
  view: { status: string; payload: Board | null };
};

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (file: string) => readFile(`${ROOT}${file}`, "utf8");

const pageJs = await read("src/ui/js/charts.ts");
const modelJs = await read("src/ui/js/charts-model.ts");
const css = await read("css/business-workspace.css");
const routes = (await import("../src/ui/js/routes.ts")).routeContract;

/** The synthetic fixture, generated from contract-shaped examples. */
const rawCapture: unknown = JSON.parse(await read("test/fixtures/charts-synthetic.json"));
if (!validBoardPayload(rawCapture)) throw new Error("Expected a synthetic Charts board");
// validBoardPayload verifies both collections in the checked-in capture.
const capture = rawCapture as Board;

test("market attention groups the same board, keeps the missing market, and totals each cell", () => {
  const deals = [
    ...Array.from({ length: 6 }, () => ({ market: "Example Harbor" })),
    ...Array.from({ length: 4 }, (_, index) => ({
      market: "Example Bay",
      attention: { reason: index === 0 ? "Review due" : " " },
    })),
    { market: "Example Hill", attention: { reason: "Review due" } },
    { market: null, attention: { reason: "Review due" } },
    { market: "" },
  ];
  const { rows, cells } = marketAttentionMatrix(deals);
  assert.deepEqual(
    rows.map(({ label, count, attentionCount, attentionRatio, cell, missing }) => [
      label,
      count,
      attentionCount,
      attentionRatio,
      cell.code,
      missing,
    ]),
    [
      ["Example Harbor", 6, 0, 0, "a3", false],
      ["Example Bay", 4, 1, 0.25, "b2", false],
      ["Example Hill", 1, 1, 1, "c1", false],
      ["No market", 2, 1, 0.5, "c1", true],
    ],
  );
  assert.equal(Object.keys(cells).length, 9);
  assert.deepEqual(cells.c1, { count: 3, marketKeys: ["Example Hill", NO_VALUE_KEY] });
  assert.deepEqual(cells.a1, { count: 0, marketKeys: [] });
  assert.equal(
    Object.values(cells).reduce((total, cell) => total + cell.count, 0),
    deals.length,
  );
});

/** A live client over the captured payload: one call recorded per read. */
function captureClient(
  payload = capture,
  { status = 200, throwStatus = null }: { status?: number; throwStatus?: number | null } = {},
) {
  const calls: { path: string; verb: unknown; arguments: unknown }[] = [];
  const client = createLiveClient({
    fetchImpl: async (path, init) => {
      const parsed: unknown = JSON.parse(init.body);
      if (typeof parsed !== "object" || parsed === null || !("id" in parsed) || !("params" in parsed))
        throw new Error("Expected board RPC");
      const params = parsed.params;
      if (typeof params !== "object" || params === null || !("name" in params) || !("arguments" in params))
        throw new Error("Expected RPC parameters");
      const body = { id: parsed.id, params };
      calls.push({ path, verb: body.params?.name, arguments: body.params?.arguments });
      if (throwStatus) return new Response("a body no surface may render", { status: throwStatus });
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { content: [{ text: JSON.stringify(payload) }] } }),
        {
          status,
          headers: { "content-type": "application/json" },
        },
      );
    },
  });
  return { client, calls };
}

const board = await (async () => {
  const { client } = captureClient();
  return client.getBoard({ workspace: "all" });
})();

/* ------------------------------------------------------------------------ B06-1 */

test("B06-1 the phase chart's rows sum to the board's own row count, and pending is 31", () => {
  const rows = phaseRows(board.deals);
  assert.equal(board.deals.length, 74, "the capture is the synthetic 74-row board");
  assert.equal(rowTotal(rows), board.deals.length, "the eight columns plus unplaced account for every row");
  assert.equal(required(rows.find((row) => row.key === "pending")).count, 31);
  assert.equal(required(rows.find((row) => row.key === "research")).count, 17);
  assert.equal(required(rows.find((row) => row.key === "negotiation")).count, 9);
  assert.equal(required(rows.find((row) => row.key === "legal")).count, 6);
  assert.equal(required(rows.find((row) => row.key === "due_diligence")).count, 5);
  assert.equal(required(rows.find((row) => row.key === "closed")).count, 4);
  assert.equal(required(rows.find((row) => row.key === "closing")).count, 1);
  assert.equal(required(rows.find((row) => row.key === "site_selection")).count, 1);

  // A phase outside the eight is PRINTED as unplaced, never dropped and never
  // folded into a neighbouring column.
  const withStranger = [...board.deals, { id: "x", phase: "a phase this board does not have" }];
  const strangerRows = phaseRows(withStranger);
  assert.equal(rowTotal(strangerRows), 75);
  assert.equal(required(strangerRows.at(-1)).key, NO_VALUE_KEY);
  assert.equal(required(strangerRows.at(-1)).count, 1);
  assert.equal(required(strangerRows.at(-1)).label, "Not placed on this board");
});

/* ------------------------------------------------------------------------ B06-2 */

test("B06-2 the page never re-ranks: no count ordering anywhere, and the producer's order survives bucketing", () => {
  for (const [name, source] of [
    ["src/ui/js/charts-model.ts", modelJs],
    ["src/ui/js/charts.ts", pageJs],
  ]) {
    assert.ok(!required(source).includes(".sort("), `${name} contains no .sort(`);
    assert.ok(!required(source).includes(".reverse("), `${name} contains no .reverse(`);
  }
  // ONE ordering call exists in the whole slice, it is in ownerRows, and it
  // orders on the NAME. An ordering on a count would be a ranking.
  const ordering = modelJs.match(/\.toSorted\(/g) || [];
  assert.equal(ordering.length, 1, "exactly one ordering call exists in the model");
  assert.equal((pageJs.match(/\.toSorted\(/g) || []).length, 0, "the page orders nothing at all");
  const ownerBody = modelJs.slice(
    modelJs.indexOf("export function ownerRows("),
    modelJs.indexOf("/* ------------------------------------------------------------- the drilldown */"),
  );
  assert.match(
    ownerBody,
    /\.toSorted\(\(a, b\) => a\.label\.localeCompare\(b\.label\)\)/,
    "the one ordering is by name",
  );
  assert.doesNotMatch(ownerBody, /count/, "the one ordering never reads a count");

  // The phase order is COLUMNS' order, and the segment order is the producer's
  // order of first appearance — both different from an order by count.
  assert.deepEqual(
    phaseRows(board.deals).map((row) => row.key),
    ["pending", "research", "site_selection", "negotiation", "legal", "due_diligence", "closing", "closed"],
  );
  const segments = bucketRows(board.deals, "segment");
  assert.equal(
    required(segments[0]).label,
    "Dermatology",
    "the first segment is the first one the producer sent, not the largest",
  );
  const byCount = [...segments].map((row) => row.count);
  assert.notDeepEqual(
    byCount,
    [...byCount].toSorted((a, b) => b - a),
    "the rendered order is not a ranking by count",
  );
  const accounts = accountRows(capture.accounts);
  assert.deepEqual(
    accounts.map((row) => row.name),
    capture.accounts.map((row) => row.account_name),
    "the account order is the verb's own",
  );
});

/* ------------------------------------------------------------------------ B06-3 */

test("B06-3 a null dimension is a bucket at the end, never a dropped row", () => {
  const segments = bucketRows(board.deals, "segment");
  assert.equal(rowTotal(segments), 74, "the segment buckets account for every row on the board");
  const missing = segments.at(-1);
  assert.equal(required(missing).key, NO_VALUE_KEY);
  assert.equal(required(missing).missing, true);
  assert.equal(required(missing).label, "Not segmented");
  assert.equal(required(missing).count, 49, "the 49 unsegmented records are counted, not omitted");
  assert.equal(segments.filter((row) => row.missing).length, 1, "there is exactly one null bucket and it is last");

  // Every other charted dimension obeys the same rule against the same board.
  const missingCases: [string, number][] = [
    ["market", 34],
    ["owner", 32],
    ["type", 0],
    ["operating_state", 0],
    ["phase", 0],
  ];
  for (const [field, missingCount] of missingCases) {
    const rows = field === "phase" ? phaseRows(board.deals) : bucketRows(board.deals, field);
    assert.equal(rowTotal(rows), 74, `${field} buckets sum to the board`);
    assert.equal(
      rows.filter((row) => row.missing).reduce((total, row) => total + row.count, 0),
      missingCount,
      `${field} null count`,
    );
  }
  // A count of zero is never printed as a bucket that does not exist.
  assert.equal(
    bucketRows(board.deals, "type").some((row) => row.count === 0),
    false,
  );
});

/* ------------------------------------------------------------------------ B06-4 */

test("B06-4 the account counts arrive as strings and are narrowed to numbers, with unknown rather than zero", () => {
  // The producer's own shape: five bigints, every one of them a STRING.
  for (const key of ["open_deals", "attention_deals", "overdue_deals", "stale_deals", "parked_deals"]) {
    assert.equal(typeof required(capture.accounts[0])[key], "string", `${key} arrives as a string`);
  }
  const rows = accountRows(capture.accounts);
  const exampleAccount = rows.find((row) => row.name === "Example Network 1");
  assert.equal(required(required(exampleAccount).counts.find((count) => count.id === "open_deals")).value, 15);
  assert.equal(required(required(exampleAccount).counts.find((count) => count.id === "stale_deals")).value, 15);
  assert.equal(
    typeof required(required(exampleAccount).counts[0]).value,
    "number",
    "a count is a number by the time it is rendered",
  );

  // "0" is TRUTHY as a string. Narrowed it is a real zero, and it is still known.
  const zero = countValue("0");
  assert.equal(zero.value, 0);
  assert.equal(zero.known, true);
  assert.equal(zero.text, "0");
  assert.equal(Boolean("0"), true, "the trap this narrowing exists to close");
  assert.equal(required(zero.value) > 0, false, "a narrowed zero compares as a zero");

  // A count this page cannot read as a number is unknown, and NEVER a zero.
  const bad = countValue("abc");
  assert.equal(bad.value, null);
  assert.equal(bad.known, false);
  assert.equal(bad.text, "unknown");
  assert.equal(countValue(null).text, "unknown");
  assert.equal(countValue(undefined).text, "unknown");
  // A `count(*)` is a string of digits. Everything Number() would happily
  // narrow but Postgres cannot produce is refused rather than charted.
  for (const notACount of [[], true, false, {}, "0x10", "1e3", "-1", "1.5", " ", "９"]) {
    assert.equal(countValue(notACount).text, "unknown", `${JSON.stringify(notACount)} is not a count`);
  }
  assert.equal(countValue(" 12 ").value, 12, "the producer's own whitespace is tolerated");
  assert.equal(countValue("9007199254740993").text, "unknown", "a count past 2^53 is unknown, never silently rounded");
  const broken = accountRows([{ ...capture.accounts[1], open_deals: "abc" }]);
  assert.equal(required(required(broken[0]).counts[0]).text, "unknown");
  assert.equal(
    required(required(broken[0]).counts[3]).text,
    "15",
    "one unreadable count does not take the readable ones down with it",
  );
});

test("the Engine's integer account counts are shown as counts, and only safe whole numbers are", () => {
  const zero = countValue(0);
  assert.deepEqual({ ...zero }, { value: 0, text: "0", known: true });
  assert.deepEqual({ ...countValue(15) }, { value: 15, text: "15", known: true });
  assert.deepEqual({ ...countValue(-0) }, { value: 0, text: "0", known: true });
  const [row] = accountRows([
    {
      account_name: "Example Network 9",
      open_deals: 4,
      attention_deals: 1,
      overdue_deals: 0,
      stale_deals: 2,
      parked_deals: 1,
    },
  ]);
  assert.deepEqual(
    required(row).counts.map((count) => count.text),
    ["4", "1", "0", "2", "1"],
  );
  assert.deepEqual(
    required(row).counts.map((count) => count.value),
    [4, 1, 0, 2, 1],
  );
  for (const notACount of [
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number("9007199254740993"),
  ]) {
    assert.deepEqual(
      { ...countValue(notACount) },
      { value: null, text: "unknown", known: false },
      `${notACount} is not a count`,
    );
  }
});

/* ------------------------------------------------------------------------ B06-5 */

test("B06-5 a missing date is counted as missing and never rendered as a zero or an age", () => {
  const coverage = nextDateCoverage(board.deals);
  assert.equal(coverage.total, 74);
  assert.equal(coverage.withDate, 1);
  assert.equal(coverage.without, 73);
  assert.equal(coverage.sentence, "73 of 74 have no next date on file");
  // No day count, no year, no clock: the card counts records, not time.
  assert.doesNotMatch(coverage.sentence, /\bdays?\b|1970|\d{4}-\d{2}-\d{2}/);

  // `last_touch` null is UNKNOWN, not stale: the board did not say the record
  // went quiet, it said it does not know when it was last touched.
  const touch = touchCoverage(board.deals);
  assert.equal(touch.unknown, 60);
  assert.equal(touch.sentence, "60 of 74 have no contact logged");
  assert.equal(touchCoverage([{}]).sentence, "1 of 1 has no contact logged");
  assert.doesNotMatch(touch.sentence, /1970/);

  // Nothing in the slice ever falls a date back to zero or to now.
  for (const [name, source] of [
    ["src/ui/js/charts-model.ts", modelJs],
    ["src/ui/js/charts.ts", pageJs],
  ]) {
    assert.ok(
      !/new Date\(/.test(required(source).replace("view.readAt = new Date().toISOString();", "")),
      `${name} parses no date into an age`,
    );
    assert.ok(!required(source).includes("Date.now()"), `${name} measures no record against the clock`);
  }
  // None of the 74 has an engine reason, so it is stated as 0 OF 74.
  assert.equal(waitingSummary(board.deals).attentionLine, "0 of 74 need attention");
  const flaggedOnly = board.deals.map((deal, i) => ({
    ...deal,
    attention: i === 0 ? { reason: "A next step is late.", since: "2026-01-02" } : true,
  }));
  assert.equal(waitingSummary(flaggedOnly).attentionLine, "1 of 74 needs attention", "a stored flag is not attention");
});

/* ------------------------------------------------------------------------ B06-6 */

test("B06-6 accounts without a recorded review show Never reviewed", () => {
  assert.equal(capture.accounts.filter((account) => account.last_review_at === null).length, 3);
  const rows = accountRows(capture.accounts);
  assert.equal(rows.length, 3);
  for (const row of rows) assert.equal(row.review, "Never reviewed");
  // It is never a clock, never a zero, and never borrowed from a deal's own
  // last_touch — a different field on a different record.
  for (const row of rows) assert.doesNotMatch(row.review, /\b0\b|days|last touch/i);
  assert.ok(
    !modelJs.slice(modelJs.indexOf("export function accountRows(")).slice(0, 900).includes("last_touch"),
    "the account review clock never falls back to a deal's last touch",
  );
  // A real review time passes through as the producer wrote it.
  assert.equal(
    required(accountRows([{ ...capture.accounts[0], last_review_at: "2026-09-01T12:00:00Z" }])[0]).review,
    "2026-09-01T12:00:00Z",
  );
});

/* ------------------------------------------------------------------------ B06-7 */

test("B06-7 empty, no-match, refused and unavailable are four renderings, and only one offers Retry", async () => {
  // An answered board with no deals is an ANSWER, not an outage.
  assert.equal(chartsPhase({ status: "ready", payload: { deals: [], accounts: [] } }), "empty");
  assert.equal(required(CHARTS_STATE_COPY.empty).title, "No open deals");
  assert.equal(required(CHARTS_STATE_COPY.empty).retry, false, "there is nothing to retry about an answer");

  // 403 is a DECISION taken before the verb ran: named, and no Retry.
  const refused: unknown = await captureClient(capture, { throwStatus: 403 })
    .client.getBoard()
    .catch((error) => error);
  if (typeof refused !== "object" || refused === null || !("status" in refused))
    throw new Error("Expected HTTP refusal");
  assert.equal(refused.status, 403);
  assert.equal(classifyBoardFailure(refused), "refused");
  assert.equal(required(CHARTS_STATE_COPY.refused).retry, false);
  assert.equal(required(CHARTS_STATE_COPY.refused).title, "Sign-in required");
  assert.equal(classifyBoardFailure({ status: 401 }), "refused");

  // 5xx and a network throw are a path that did not answer: Retry is offered.
  const down = await captureClient(capture, { throwStatus: 503 })
    .client.getBoard()
    .catch((error) => error);
  assert.equal(classifyBoardFailure(down), "unavailable");
  assert.equal(classifyBoardFailure(new Error("network")), "unavailable");
  assert.equal(required(CHARTS_STATE_COPY.unavailable).retry, true);
  for (const state of ["unavailable", "unreadable"])
    assert.equal(required(CHARTS_STATE_COPY[state]).title, "Reports couldn't load. Refresh to try again.");

  // A payload whose shape this page cannot read paints nothing from it, and it
  // is never parked on a loading that cannot end (advisory A3).
  assert.equal(chartsPhase({ status: "unreadable", payload: null }), "unreadable");
  assert.equal(chartsPhase({ status: "ready", payload: { deals: [], accounts: {} } }), "unreadable");
  // The word `unknown` belongs to a CELL, not to the page (advisory A1).
  assert.equal(CHARTS_STATE_COPY.unknown, undefined);
  assert.equal(CHARTS_STATES.includes("unknown"), false);
  assert.equal(countValue("abc").text, "unknown", "the cell keeps the word the spec gave it");
  // §4's own wording: a NON-OBJECT payload is the unanswered path (advisory A2).
  assert.match(
    pageJs,
    /view\.status = payload === null \|\| typeof payload !== "object" \? "unavailable" : "unreadable";/,
  );
  assert.equal(chartsPhase({ status: "ready", payload: { deals: board.deals, accounts: [] } }), "partial");
  assert.equal(chartsPhase({ status: "ready", payload: board }), "ready");
  for (const state of CHARTS_STATES) assert.ok(CHARTS_STATE_COPY[state], `${state} carries its own rendered text`);
  assert.equal(
    new Set(CHARTS_STATES.map((state) => required(CHARTS_STATE_COPY[state]).title)).size,
    CHARTS_STATES.length - 1,
    "loading and stale deliberately share one heading; every other state has its own",
  );

  // Authentication is decided by the status without waiting for a diagnostic body.
  assert.equal(Reflect.get(refused, "body"), undefined);
  assert.ok(!pageJs.includes(".body"), "the page never reads an error body");
});

/* ------------------------------------------------------------------------ B06-8 */

/* ------------------------------------------------------------------------ B06-9 */

test("B06-9 Back restores the selection from the address, and a filtered total is a subset of the one it came from", () => {
  const address = chartsAddress({ group: "segment", pick: "Dental" });
  assert.equal(address, "/?charts=1&group=segment&pick=Dental&view=charts");
  const restored = parseChartsAddress(address.slice(address.indexOf("?")));
  assert.equal(restored.present, true);
  assert.equal(restored.group, "segment");
  assert.equal(restored.pick, "Dental");
  // Byte-equal: the address a restored selection produces is the one it came from.
  assert.equal(chartsAddress(restored), address);
  assert.equal(chartsAddress({}), "/?charts=1&view=charts");
  // A dimension this page does not group is dropped rather than carried.
  assert.equal(parseChartsAddress("?charts=1&group=invented&pick=x").group, null);
  assert.equal(parseChartsAddress("?q=Dell").present, false, "the Search tab's address does not open the Charts tab");

  // The filter is taken from the rows already in hand: a subset, always.
  const dental = filterDeals(board.deals, "segment", "Dental");
  assert.equal(dental.length, 7);
  assert.ok(
    dental.every((deal) => board.deals.includes(deal)),
    "every filtered row is one of the rows already in hand",
  );
  assert.equal(rowTotal(phaseRows(dental)), dental.length, "the filtered phase chart totals the filtered rows");
  assert.ok(rowTotal(phaseRows(dental)) <= rowTotal(phaseRows(board.deals)));
  assert.equal(filterDeals(board.deals, "segment", NO_VALUE_KEY).length, 49, "the null bucket is drillable too");
  assert.equal(
    filterDeals(board.deals, "phase", "pending").length,
    31,
    "a phase drilldown speaks the slug, through the adapter's own map",
  );
  assert.equal(filterDeals(board.deals, null, null).length, 74, "no selection filters nothing");
  assert.equal(selectionLabel("segment", "Dental"), "Segment: Dental");
  assert.equal(selectionLabel("segment", NO_VALUE_KEY), "Segment: Not segmented");
  assert.equal(selectionLabel("phase", "due_diligence"), "Phase: Due Diligence");

  // popstate restores and repaints. It reads nothing.
  assert.match(pageJs, /addEventListener\?\.\("popstate", \(\) => restoreFromAddress\(\)\)/);
  const restoreBody = pageJs.slice(pageJs.indexOf("function restoreFromAddress()"), pageJs.indexOf("function wire()"));
  assert.doesNotMatch(restoreBody, /read\(|client\./, "a restore paints from the payload in hand");
  const chooseBody = pageJs.slice(pageJs.indexOf("function choose("), pageJs.indexOf("function restoreFromAddress()"));
  assert.doesNotMatch(chooseBody, /read\(|client\./, "choosing a slice issues no read");
});

/* ----------------------------------------------------------------------- B06-10 */

test("B06-10 one read per paint: getBoard once, and no other verb at all", async () => {
  const { client, calls } = captureClient();
  const answer = await client.getBoard({ workspace: "all" });
  assert.equal(calls.length, 1, "one paint, one call");
  assert.equal(required(calls[0]).verb, "deal-room-board");
  assert.deepEqual(
    required(calls[0]).arguments,
    { workspace: "all" },
    "the schema's two keys, and only the one this tab sends",
  );
  assert.equal(validBoardPayload(answer), true);

  // The render path reads nothing. Every number it paints is in hand already.
  const renderBody = pageJs.slice(pageJs.indexOf("function render("), pageJs.indexOf("export async function read("));
  assert.doesNotMatch(renderBody, /client\./, "the render path issues no read of its own");
  assert.doesNotMatch(renderBody, /fetch\(/, "the render path issues no fetch of its own");
  // `client.` appears exactly once in the whole page, and it is getBoard.
  assert.deepEqual(pageJs.match(/client\.\w+/g), ["client.getBoard"]);
  // Matched over the CODE with the comments stripped, because §6.1 and §6.2 are
  // written down in the model's header: naming a rejected verb in prose is the
  // point, calling it is the failure. `deal-board` is matched without its
  // `room-` prefix so it cannot hide inside the name of the verb this tab reads.
  const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  for (const verb of [/today-triage/, /(?<!room-)deal-board/, /lead-board/, /getDeal/, /patchDealField/]) {
    assert.doesNotMatch(code(pageJs), verb, `the Charts tab never calls ${verb}`);
    assert.doesNotMatch(code(modelJs), verb, `the Charts model never calls ${verb}`);
  }
  // And it writes nothing: the tab offers no action that mutates a record.
  for (const source of [pageJs, modelJs])
    assert.ok(!/idempotency_key|\bwrite\(/.test(source), "the Charts tab sends no write");

  // Owners are listed by name with the unassigned bucket last, never ranked.
  assert.deepEqual(
    ownerRows(board.deals).map((row) => [row.label, row.count]),
    [
      ["Dell", 35],
      ["Joe", 7],
      ["Unassigned", 32],
    ],
  );
});

/* ----------------------------------------------------------------------- B06-11 */

test("B06-11 the synthetic contract example validates, and a payload missing a key is rejected (defect 33e8409b)", () => {
  // Accepts the synthetic contract payload, in both the wire and adapted shapes.
  assert.equal(validBoardPayload(capture), true);
  assert.equal(validBoardPayload(board), true);
  assert.deepEqual(Object.keys(capture).toSorted(), ["accounts", "actor", "deals", "open_session"]);
  assert.equal(capture.deals.length, 74);
  assert.equal(capture.accounts.length, 3);
  assert.equal(capture.open_session, null);

  // And rejects what is not that shape. A payload with `deals` removed is the
  // exact case the defect was filed about.
  const { deals, ...withoutDeals } = capture;
  assert.equal(validBoardPayload(withoutDeals), false);
  const { accounts, ...withoutAccounts } = capture;
  assert.equal(validBoardPayload(withoutAccounts), false);
  assert.equal(validBoardPayload({ ...capture, deals: {} }), false);
  assert.equal(validBoardPayload({ ...capture, deals: [{ name: "no id" }] }), false);
  assert.equal(validBoardPayload(null), false);
  assert.equal(validBoardPayload([]), false);
  assert.equal(validBoardPayload("a string the page must not chart"), false);

  // The nullability the PRODUCER guarantees, not only what this capture holds:
  // every date field is a string or null, never a Date, and field_base is an
  // object that may be empty rather than a null.
  for (const deal of capture.deals) {
    for (const field of ["next_date", "last_touch", "last_review_at", "parked_at"]) {
      assert.ok(deal[field] === null || typeof deal[field] === "string", `${field} is a string or null`);
    }
    assert.equal(typeof deal.attention, "boolean");
    assert.equal(typeof deal.field_base, "object");
  }
  // A bar over an all-zero chart divides by nothing rather than by zero.
  assert.equal(barShare({ count: 0 }, [{ count: 0 }]), 0);
  assert.equal(barShare({ count: 31 }, phaseRows(board.deals)), 100);
});

/* ----------------------------------------------------------------------- B06-12 */

test("B06-12 Charts is a tab on the existing Home route", () => {
  // No route is added. `/business` already resolves, and the gate does not
  // inspect a query string, so `?charts=1` needs no admission of its own.
  assert.equal(routes.routes["/"], "workspace.html");
  assert.equal(routes.routes["/charts"], undefined, "the Charts tab adds no route");
  assert.equal(
    Object.keys(routes.routes).some((route) => route.includes("chart")),
    false,
  );
  assert.equal(chartsAddress({ group: "segment", pick: "Dental" }).startsWith("/?"), true);

  // UX19: the row is the control, it clears the touch floor, the bar is paint,
  // and reduced motion is honoured by having no transition at all.
  assert.match(css, /\.chart-pick \{[^}]*min-height: var\(--touch\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.chart-bar \{ transition: none; \} \}/);
  assert.match(css, /:root\[data-motion="reduced"\] \.chart-bar \{ transition: none; \}/);
  assert.match(css, /@media \(max-width: 480px\) \{\s*\n\s*\.chart-bar-cell, \.chart-bar-head \{ display: none; \}/);
  assert.ok(!css.includes("--share: ") || css.includes("var(--share, 0%)"));
  // No new colour token and no new type scale: the shared visual system stands.
  const b06Css = css.slice(css.indexOf("/* V5-UX-B06 Charts tab"));
  assert.doesNotMatch(b06Css, /#[0-9a-fA-F]{3,8}\b|rgba?\(/, "the Charts block defines no colour of its own");

  // Older segment links still restore their slice.
  assert.deepEqual([...DIMENSION_IDS], ["phase", "type", "segment", "market", "operating_state", "owner"]);
});

/* ----------------------------------------------------------------------- B06-13 */

test("B06-13 a pick no record carries renders the no-match state and draws no chart at all", () => {
  // An address is editable and copyable (§3.4), so a slice that matches nothing
  // is ordinary traffic: a segment that was on the board yesterday and is not
  // today produces exactly this.
  const address = parseChartsAddress("?charts=1&group=segment&pick=NoSuchSegment");
  assert.equal(address.present, true);
  assert.equal(address.group, "segment");
  assert.equal(address.pick, "NoSuchSegment");
  assert.equal(filterDeals(board.deals, "segment", "NoSuchSegment").length, 0);

  // It is its OWN state, with its own heading, and it is not `ready`.
  const phase = chartsPhase({ status: "ready", payload: board, group: "segment", pick: "NoSuchSegment" });
  assert.equal(phase, "no_match");
  assert.equal(required(CHARTS_STATE_COPY.no_match).title, "No matches");
  assert.equal(required(CHARTS_STATE_COPY.no_match).retry, false, "the board answered; there is nothing to retry");
  assert.notEqual(
    required(CHARTS_STATE_COPY.no_match).title,
    required(CHARTS_STATE_COPY.empty).title,
    "an empty board and an empty slice say different things",
  );

  // Every other dimension reaches it the same way, and a pick that DOES match
  // never does.
  for (const [group, pick] of [
    ["market", "Atlantis"],
    ["type", "barter"],
    ["owner", "nobody"],
    ["phase", "abandoned"],
    ["operating_state", "frozen"],
  ]) {
    assert.equal(chartsPhase({ status: "ready", payload: board, group, pick }), "no_match", `${group}=${pick}`);
  }
  assert.equal(chartsPhase({ status: "ready", payload: board, group: "segment", pick: "Dental" }), "ready");
  assert.equal(chartsPhase({ status: "ready", payload: board, group: "segment", pick: NO_VALUE_KEY }), "ready");
  assert.equal(chartsPhase({ status: "ready", payload: board, group: null, pick: null }), "ready");

  assert.equal(selectionLabel("segment", "NoSuchSegment"), "Segment: NoSuchSegment");
});

/* ----------------------------------------------------------------------- B06-14 */

/**
 * A DOM small enough to drive the real `mountCharts` and nothing more. The
 * point of this test is the CALL COUNT at the fetch, which no assertion over
 * the text of `src/ui/js/charts.ts` alone can reach.
 */
test("B06-14 the Charts page paints from its one board read on mount, and Retry takes exactly one more", async (t) => {
  const { document, charts, reads } = await chartDom(t);
  assert.equal(reads(), 1);
  assert.match(
    required(required(document.getElementById("chartsCanvas")).textContent),
    /73 of 74 have no next date on file/,
  );
  assert.match(
    required(required(document.getElementById("chartsReadAt")).textContent),
    /^Updated \d{1,2}:\d{2} (AM|PM)$/,
  );
  assert.equal(required(document.getElementById("chartsState")).hidden, true);
  assert.equal(required(document.querySelector(".chart-bar")).getAttribute("aria-hidden"), "true");
  await charts.read({ push: false });
  assert.equal(reads(), 2);
});

test("Reports names the open deals without a default slice or segment chart", async (t) => {
  const { document } = await chartDom(t);
  assert.equal(document.title, "Reports · DoctorCRE");
  assert.equal(document.querySelector("h1")?.textContent, "Reports");
  assert.equal(document.querySelector(".skip")?.textContent, "Skip to reports");
  assert.equal(document.querySelector("#chartsTitle")?.textContent, "Open deals");
  const canvas = required(document.getElementById("chartsCanvas"));
  assert.doesNotMatch(canvas.textContent, /No slice chosen|records|segment/i);
  assert.equal(canvas.querySelector("#chartPhase .chart-total")?.textContent, "74 deals");
  assert.equal(canvas.querySelector("#chartPhase thead th:nth-child(2)")?.textContent, "Deals");
});

test("a missing slice paints only its selection and clear control", async (t) => {
  const { document } = await chartDom(t, board, { search: "?charts=1&group=segment&pick=NoSuchSegment" });
  assert.equal(document.querySelector("#chartsCanvas .chart-card"), null);
  assert.equal(required(document.querySelector("#chartsCanvas #chartsClear")).textContent, "Clear this slice");
  assert.match(required(required(document.getElementById("chartsState")).textContent), /No matches/);
});

// Exercise the rendered controls without starting a browser or using fetch.
async function chartDom(
  t: TestContext,
  payload: Board | ((reads: number) => Board) = board,
  { poll = false, ready = true, search = "?view=charts" } = {},
) {
  const dom = new JSDOM(await read("charts.html"), { url: `https://example.test/${search}` });
  // `window` switches on the page's background poller; without it there is none.
  const saved = new Map(
    (poll
      ? (["document", "location", "history", "window"] as const)
      : (["document", "location", "history"] as const)
    ).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
  );
  for (const key of saved.keys())
    Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
  t.after(() => {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    dom.window.close();
  });
  const page: unknown = await import(`../src/ui/js/charts.ts?dom=${encodeURIComponent(t.name)}`);
  // The query isolates the page module for each JSDOM document.
  const charts = page as ChartPage;
  let reads = 0;
  const client: ChartClient = {
    getBoard: async () => {
      reads++;
      return typeof payload === "function" ? payload(reads) : payload;
    },
  };
  charts.mountCharts({ client });
  await new Promise((resolve) => setImmediate(resolve));
  if (ready) assert.equal(charts.view.status, "ready");
  return { dom, document: dom.window.document, charts, client, reads: () => reads };
}

test("Deal type labels are readable and keep their filter keys", async (t) => {
  const { document, dom } = await chartDom(t, {
    deals: [
      { id: "demo-lease", type: "lease" },
      { id: "demo-sale-leaseback", type: "sale_leaseback" },
      { id: "demo-sublease", type: "sublease" },
      { id: "demo-second-office", type: "2nd_office" },
    ],
    accounts: [],
  });
  const picks = [...document.querySelectorAll<HTMLButtonElement>("#chartType button[data-pick]")];
  assert.deepEqual(
    picks.map((pick) => [pick.textContent, pick.dataset.pick]),
    [
      ["Lease", "lease"],
      ["Sale-leaseback", "sale_leaseback"],
      ["Sublease", "sublease"],
      ["2nd office", "2nd_office"],
    ],
  );
  required(picks[0]).click();
  assert.equal(new URL(dom.window.location.href).searchParams.get("pick"), "lease");
  assert.match(document.getElementById("chartsSelection")?.textContent ?? "", /Deal type: Lease.*1 of 4 deals/s);
});

test("Reports shows owner names directly and keeps the owner filter", async (t) => {
  const { document } = await chartDom(t, capture);
  const owners = required(document.getElementById("chartOwners"));
  assert.equal(owners.querySelector("details"), null);
  const first = required(owners.querySelector("button"));
  assert.equal(first.textContent, "Dell");
  first.click();
  assert.match(required(document.getElementById("chartsSelection")).textContent, /Owner: Dell/);
});

test("Reports shows readable states, parked reasons and contact coverage", async (t) => {
  const { document } = await chartDom(t, {
    deals: [
      { id: "one", operating_state: "active" },
      ...["client_paused", "other", "prospect_never_active", "waiting_for_reply"].map((parking_reason) => ({
        id: parking_reason,
        operating_state: "parked",
        parking_reason,
        name: "Example",
      })),
    ],
    accounts: [],
  });
  assert.equal(document.querySelector("#chartWaitingTitle")?.textContent, "Active and parked");
  const states = [...document.querySelectorAll("#chartWaiting button")];
  assert.deepEqual(
    states.map((button) => button.textContent),
    ["Active", "Parked"],
  );
  assert.deepEqual(
    [...document.querySelectorAll(".chart-parked li")].map((row) => row.querySelector(".caption")?.textContent),
    ["Client paused", undefined, "Prospect never active", "Waiting for reply"],
  );
  assert.equal(document.querySelector("#chartCoverage .caption")?.textContent, "5 of 5 have no contact logged");
});

test("Markets combine missing values with the old placeholder and read counts aloud", async (t) => {
  const { document } = await chartDom(t, {
    deals: [
      { id: "one", market: "Example Hill", attention: { reason: "Review due" } },
      { id: "two", market: "Market unspecified in source" },
      { id: "three", market: null },
    ],
    accounts: [],
  });
  assert.equal(parseChartsAddress("?group=market&pick=Market+unspecified+in+source").pick, NO_VALUE_KEY);
  const market = required(document.getElementById("chartMarket"));
  assert.equal(market.querySelector("h2")?.textContent, "Markets that need attention");
  assert.doesNotMatch(market.textContent, /↑|→|Market unspecified/);
  const picks = [...market.querySelectorAll("button")];
  assert.deepEqual(
    picks.map((pick) => pick.querySelector(".sr-only")?.textContent),
    ["1 deal, 1 needs attention", "2 deals, 0 need attention"],
  );
  required(picks[1]).click();
  assert.match(required(document.getElementById("chartsSelection")).textContent, /Market: No market.*2 of 3 deals/s);
});

for (const national of [false, true])
  test(`audit 06 chart slices name the Deals scope they open (national: ${national})`, async (t) => {
    const payload = {
      deals: [
        {
          id: "demo-chart-deal",
          name: "Demo chart deal",
          phase: "Research",
          type: "Lease",
          segment: "Dental",
          market: "Demo market",
          owner: "joe",
          operating_state: "active",
          ...(national ? { workspace_kind: "national_account", account_client_id: "demo-account" } : {}),
        },
      ],
      accounts: [],
    };
    const s = await chartDom(t, payload);
    for (const group of DIMENSION_IDS.filter((id) => id !== "segment")) {
      required(s.document.querySelector<HTMLElement>(`[data-group="${group}"]`)).click();
      const link = s.document.querySelector("#chartsSelection a");
      // Deals can hold an owner filter and nothing else; every other slice says
      // it opens the whole local board.
      const [label, href] =
        group === "owner"
          ? ["Open Joe's local deals", "/deals?view=board&owner=joe"]
          : ["Open all local deals", "/deals?view=board"];
      assert.equal(link?.textContent, label);
      assert.equal(link?.getAttribute("href"), href);
      assert.equal(s.reads(), 1, "choosing a slice never reads again");
      required(s.document.getElementById("chartsClear")).click();
    }
  });

test("audit 06 the Deals link carries only a scope Deals can hold", async () => {
  const pipelineJs = await read("src/ui/js/pipeline.ts");
  for (const owner of ["joe", "dell"]) {
    assert.equal(dealsDestination("owner", owner).href, `/deals?view=board&owner=${owner}`);
    assert.match(
      pipelineJs,
      /filter: incomingOwner === "joe" \|\| incomingOwner === "dell" \? incomingOwner : "all"/,
      "Deals reads that owner from its address",
    );
  }
  assert.equal(dealsDestination("owner", "joe").label, "Open Joe's local deals");
  assert.equal(dealsDestination("owner", "dell").label, "Open Dell's local deals");
  for (const [group, pick] of [
    ["owner", NO_VALUE_KEY],
    ["owner", "example-partner"],
    ["owner", "constructor"],
    ["market", "joe"],
    ["phase", "research"],
    [null, null],
  ]) {
    assert.deepEqual(
      { ...dealsDestination(group, pick) },
      { href: "/deals?view=board", label: "Open all local deals" },
    );
  }
});

test("audit 14 chart update time uses AM/PM", async (t) => {
  const s = await chartDom(t);
  assert.match(
    required(required(s.document.getElementById("chartsReadAt")).textContent),
    /^Updated \d{1,2}:\d{2} (AM|PM)$/,
  );
});

test("Reports omits account references and their disclosure", async (t) => {
  const s = await chartDom(t);
  for (const account of capture.accounts) {
    const row = [...s.document.querySelectorAll("#chartAccounts tbody tr")].find(
      (row) => required(row.querySelector("th")).textContent === account.account_name,
    );
    assert.ok(row, "the account heading contains only its name");
    assert.equal(row.querySelector("details"), null);
    assert.ok(!row.textContent.includes(account.account_client_ref));
  }
});

test("audit 14 recorded account review time uses AM/PM", async (t) => {
  const payload = structuredClone(board);
  required(payload.accounts[0]).last_review_at = "2026-10-01T18:05:00Z";
  const s = await chartDom(t, payload);
  const row = s.document.querySelector("#chartAccounts tbody tr");
  assert.match(required(required(row).textContent), /6:05 PM/);
  assert.ok(!required(row).textContent.includes("2026-10-01T18:05:00Z"));
});

test("Charts failed reads replace the update time with Unavailable and Retry can recover", async (t) => {
  const s = await chartDom(t);
  s.client.getBoard = async () => {
    throw Object.assign(new Error("Synthetic unavailable"), { status: 503 });
  };
  await s.charts.read();
  assert.equal(required(s.document.getElementById("chartsReadAt")).textContent, "Unavailable");
  assert.equal(required(s.document.getElementById("chartsState")).dataset.state, "unavailable");
  assert.equal(s.document.querySelectorAll(".chart-table").length, 0);
  s.client.getBoard = async () => board;
  required(s.document.getElementById("chartsRetry")).click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(s.charts.view.status, "ready");
  assert.match(required(required(s.document.getElementById("chartsReadAt")).textContent), / (AM|PM)$/);
});

test("Reports keeps the board, its time and the owner split during refresh", async (t) => {
  const s = await chartDom(t);
  const owner = () => s.document.querySelector("#chartOwners button");
  const before = required(s.document.getElementById("chartsReadAt")).textContent;
  const { promise, resolve: answer } = Promise.withResolvers<Board>();
  s.client.getBoard = () => promise;
  const refresh = s.charts.read();
  assert.equal(required(s.document.getElementById("chartsCanvas")).getAttribute("aria-busy"), "true");
  assert.equal(
    s.document.querySelectorAll(".chart-table").length > 0,
    true,
    "the charts stay while the board is re-read",
  );
  assert.equal(
    required(s.document.getElementById("chartsReadAt")).textContent,
    before,
    "the time still names the board on screen",
  );
  assert.ok(owner());
  answer(board);
  await refresh;
  assert.equal(required(s.document.getElementById("chartsCanvas")).getAttribute("aria-busy"), "false");
  assert.ok(owner());
  required(s.document.querySelector<HTMLElement>('[data-group="phase"]')).click();
  assert.ok(owner());
});

test("Charts back off a failed read before recovering automatically", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const s = await chartDom(
    t,
    (reads) => {
      if (reads === 1) throw Object.assign(new Error("Synthetic unavailable"), { status: 503 });
      return board;
    },
    { poll: true, ready: false },
  );
  assert.equal(s.charts.view.status, "unavailable");
  t.mock.timers.tick(119_999);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(s.reads(), 1, "the first failed read doubles the one-minute cadence");
  assert.equal(s.charts.view.status, "unavailable");
  t.mock.timers.tick(1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(s.charts.view.status, "ready", "recovers after the failure backoff without a Retry press");
  assert.equal(s.reads(), 2);
});

test("Charts paint only the current read: a superseded board answer or failure arrives late and is dropped", async (t) => {
  const s = await chartDom(t);
  const newer = structuredClone(board);
  const held: { resolve: (board: Board) => void; reject: (error: Error) => void; signal: AbortSignal }[] = [];
  s.client.getBoard = ({ signal }) =>
    new Promise((resolve, reject) => {
      held.push({ resolve, reject, signal });
    });
  const superseded = [s.charts.read(), s.charts.read()];
  const current = s.charts.read();
  assert.equal(held.length, 3);
  assert.deepEqual(
    held.map((read) => read.signal.aborted),
    [true, true, false],
    "each newer read cancels the older transport",
  );
  required(held[2]).resolve(newer);
  await current;
  assert.equal(s.charts.view.payload, newer);
  // A transport that ignores abort still answers; neither outcome may repaint.
  required(held[0]).resolve(board);
  required(held[1]).reject(Object.assign(new Error("Synthetic late outage"), { status: 503 }));
  await Promise.all(superseded);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(s.charts.view.status, "ready", "a late failure never reports an outage over the current board");
  assert.equal(s.charts.view.payload, newer, "a late older board never replaces the current one");
});

function required<T>(value: T): NonNullable<T> {
  if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
  return value;
}
