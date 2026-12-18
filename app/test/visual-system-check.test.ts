import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { formatCalendarDate, formatClock, withoutRecordCodes } from "../src/ui/js/visual-system.ts";

function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("Expected a value");
  return value;
}

type Preferences = { theme: string; density: string; motion: string };
type Feedback = { state: string; reason: string; retryable: boolean; refusedEvent?: string };
type Work = { due?: string; pinned?: boolean; blocked?: boolean; blockedOn?: string };
type Priority = { priority: string; reason: string };
type QuickAdd = {
  owner: string;
  ownerDefaulted: boolean;
  due: string | null;
  dueTime: string | null;
  dueLabel: string | null;
  related: string | null;
  action: string | null;
  questions: string[];
  complete: boolean;
};
type VisualSystem = {
  canDispatch(record: Feedback): boolean;
  classifyPriority(item: Work, now: string): Priority;
  contrastRatio(foreground: string, background: string): number;
  createFeedback(id: string, summary: string): Feedback;
  feedbackLabel(record: Feedback): string;
  formatDueStamp(date: string, time?: string): string | null;
  orderWork<T extends Work & { id: string }>(items: T[], now: string): (T & Priority)[];
  parseQuickAdd(text: string, options: number | { now: number; viewer?: string; records?: string[] }): QuickAdd;
  partnerName(value: string | null): string;
  preferenceAttributes(preferences: Preferences): Record<string, string>;
  readTokens(css: string, selector: string): Record<string, string>;
  resolvePreferences(stored?: Partial<Preferences>, system?: { prefersReducedMotion: boolean }): Preferences;
  transitionFeedback(record: Feedback, event: string, detail?: { reason: string }): Feedback;
  weekdayName(date: string): string;
};
const visualFunctions: readonly (keyof VisualSystem)[] = [
  "canDispatch",
  "classifyPriority",
  "contrastRatio",
  "createFeedback",
  "feedbackLabel",
  "formatDueStamp",
  "orderWork",
  "parseQuickAdd",
  "partnerName",
  "preferenceAttributes",
  "readTokens",
  "resolvePreferences",
  "transitionFeedback",
  "weekdayName",
];
function isVisualSystem(value: unknown): value is VisualSystem {
  return (
    typeof value === "object" &&
    value !== null &&
    visualFunctions.every((name) => typeof Reflect.get(value, name) === "function")
  );
}
const visualSystem: unknown = await import(import.meta.resolve("../src/ui/js/visual-system.ts"));
if (!isVisualSystem(visualSystem)) throw new Error("Missing visual system functions");
const {
  canDispatch,
  classifyPriority,
  contrastRatio,
  createFeedback,
  feedbackLabel,
  formatDueStamp,
  orderWork,
  parseQuickAdd,
  partnerName,
  preferenceAttributes,
  readTokens,
  resolvePreferences,
  transitionFeedback,
  weekdayName,
} = visualSystem;

test("preferences resolve to known values, fall back per key, and honour the system motion request only when nothing is stored", () => {
  assert.deepEqual(resolvePreferences(), { theme: "dark", density: "comfortable", motion: "full" });
  assert.deepEqual(resolvePreferences({ theme: "light", density: "loose", motion: "nope" }), {
    theme: "light",
    density: "comfortable",
    motion: "full",
  });
  assert.deepEqual(resolvePreferences({}, { prefersReducedMotion: true }), {
    theme: "dark",
    density: "comfortable",
    motion: "reduced",
  });
  assert.deepEqual(resolvePreferences({ motion: "full" }, { prefersReducedMotion: true }).motion, "full");
  assert.deepEqual(preferenceAttributes(resolvePreferences({ theme: "light" })), {
    "data-theme": "light",
    "data-density": "comfortable",
    "data-motion": "full",
  });
});

test("command feedback: saving is not confirmed, refusal keeps the operation retryable, timeout is unknown and must reconcile before a retry", () => {
  let record = createFeedback("move:c1:LOI", "Demo → LOI");
  assert.equal(feedbackLabel(record), "Ready");
  assert.ok(canDispatch(record));
  record = transitionFeedback(record, "dispatch");
  assert.equal(record.state, "pending");
  assert.equal(feedbackLabel(record), "Saving");
  assert.ok(!canDispatch(record), "a second click while pending is the same operation");
  assert.equal(transitionFeedback(record, "dispatch").refusedEvent, "dispatch");
  const refused = transitionFeedback(record, "refuse", { reason: "stale version" });
  assert.equal(refused.state, "refused");
  assert.equal(refused.reason, "stale version");
  assert.ok(refused.retryable && canDispatch(refused));
  const unknown = transitionFeedback(record, "timeout");
  assert.equal(unknown.state, "unknown");
  assert.match(unknown.reason, /checking before any retry/);
  assert.ok(!canDispatch(unknown), "unknown cannot be retried blindly");
  assert.equal(transitionFeedback(unknown, "dispatch").refusedEvent, "dispatch");
  const checking = transitionFeedback(unknown, "reconcile");
  assert.equal(checking.state, "checking");
  const confirmed = transitionFeedback(checking, "confirm");
  assert.equal(confirmed.state, "confirmed");
  assert.equal(feedbackLabel(confirmed), "Confirmed");
  const undone = transitionFeedback(confirmed, "undo");
  assert.equal(undone.state, "undone");
  assert.ok(canDispatch(undone));
  assert.throws(() => createFeedback("", "x"), TypeError);
});

test("work ordering puts pins first, then overdue, deadline, blocked, ordinary, with a reason for every elevation and a stable order among equals", () => {
  const now = "2026-09-16T14:00:00Z";
  assert.deepEqual(classifyPriority({ due: "2026-09-15" }, now), { priority: "overdue", reason: "due 1 day ago" });
  assert.deepEqual(classifyPriority({ due: "2026-09-18" }, now), { priority: "deadline", reason: "due in 2 days" });
  assert.deepEqual(classifyPriority({ blocked: true, blockedOn: "signed ETL" }, now), {
    priority: "blocked",
    reason: "blocked on signed ETL",
  });
  assert.deepEqual(classifyPriority({ due: "2026-10-02" }, now), { priority: "ordinary", reason: "" });
  assert.deepEqual(classifyPriority({ due: "not a date" }, now).priority, "ordinary");
  const ordered = orderWork(
    [
      { id: "a", due: "2026-10-02" },
      { id: "b", blocked: true },
      { id: "c", due: "2026-09-18" },
      { id: "d", due: "2026-09-15" },
      { id: "e", due: "2026-10-03", pinned: true },
      { id: "f", due: "2026-10-04" },
    ],
    now,
  );
  assert.deepEqual(
    ordered.map((item) => item.id),
    ["e", "d", "c", "b", "a", "f"],
  );
  assert.equal(required(ordered[0]).priority, "ordinary");
});

test("clock and calendar formatting are 12-hour AM/PM and a readable calendar date", () => {
  assert.equal(formatClock("2026-09-16T14:00:00Z"), "2:00 PM");
  assert.equal(formatClock("2026-09-16T00:07:00Z"), "12:07 AM");
  assert.equal(formatClock("2026-09-16T12:00:00Z"), "12:00 PM");
  assert.equal(formatClock("2026-09-16T09:05:00Z"), "9:05 AM");
  assert.equal(formatClock("2026-09-16T23:59:00Z"), "11:59 PM");
  assert.equal(formatClock("not a time"), null);
  assert.equal(formatCalendarDate(null), null);
  assert.equal(formatCalendarDate("2026-09-16"), "Wed, Sep 16, 2026");
  assert.equal(formatCalendarDate("2026-09-18T00:00:00Z"), "Fri, Sep 18, 2026");
  assert.equal(weekdayName("2026-09-16"), "Wednesday");
  assert.equal(formatDueStamp("2026-09-15", "5:00 PM"), "Tue, Sep 15, 2026 · 5:00 PM");
  assert.equal(formatDueStamp("2026-09-15"), "Tue, Sep 15, 2026");
  assert.equal(formatDueStamp("nope", "5:00 PM"), null);
});

test("display names remove the V-SUP three-digit record code", () => {
  assert.equal(withoutRecordCodes("Example (V-SUP-901) Clinic"), "Example Clinic");
});

test("display names preserve ambiguous parentheticals", () => {
  assert.equal(
    withoutRecordCodes("Example Clinic (B-52) (TBD: intake) (V-OTHER-901)"),
    "Example Clinic (B-52) (TBD: intake) (V-OTHER-901)",
  );
});

test("display names fall back to the stored name when it is only a code", () => {
  assert.equal(withoutRecordCodes("(V-SUP-901)"), "(V-SUP-901)");
});

test("Quick add fills owner, due and related from the sentence and never leaves them unknown when the sentence holds them", () => {
  const now = Date.parse("2026-09-16T14:00:00Z");
  const records = ["Demo Gulf Breeze Dental", "Demo Pace Pediatrics", "Demo Crestview Derm"];
  const placeholder = parseQuickAdd("Call Dr. Patel Friday 10 AM about the Demo Crestview Derm LOI", {
    now,
    viewer: "joe",
    records,
  });
  assert.equal(placeholder.owner, "joe", "the viewer owns what the viewer captures");
  assert.equal(placeholder.ownerDefaulted, true);
  assert.equal(placeholder.due, "2026-09-18");
  assert.equal(placeholder.dueTime, "10:00 AM");
  assert.equal(placeholder.dueLabel, "Fri, Sep 18, 2026 · 10:00 AM");
  assert.equal(placeholder.related, "Demo Crestview Derm", "the sentence names a record on the board");
  assert.match(required(placeholder.action), /^Call Dr\. Patel/);
  assert.deepEqual(placeholder.questions, []);
  assert.equal(placeholder.complete, true);

  const named = parseQuickAdd("Send survey window to @dell by friday for Demo Pace Pediatrics", { now, records });
  assert.equal(named.owner, "dell");
  assert.equal(named.ownerDefaulted, false);
  assert.equal(named.due, "2026-09-18");
  assert.equal(named.related, "Demo Pace Pediatrics");

  const iso = parseQuickAdd("Call the CPA by 2026-09-30 @joe", { now });
  assert.equal(iso.due, "2026-09-30");
  assert.equal(iso.owner, "joe");
  assert.equal(iso.action, "Call the CPA");
  assert.equal(iso.dueTime, null);
  assert.equal(iso.dueLabel, "Wed, Sep 30, 2026");

  const viewerIsDell = parseQuickAdd("research exhibitor pricing", { now, viewer: "dell" });
  assert.equal(viewerIsDell.owner, "dell");
  assert.deepEqual(viewerIsDell.questions, [], "an unnamed owner is the viewer, not a question");

  assert.equal(parseQuickAdd("", { now }).action, null);
  assert.deepEqual(parseQuickAdd("", { now }).questions, ["What is the action?"]);
  assert.equal(
    parseQuickAdd("Call the CPA", Date.parse("2026-09-16T14:00:00Z")).owner,
    "joe",
    "a bare number is still accepted as now",
  );
});

test("contrast arithmetic matches the WCAG reference values", () => {
  assert.equal(contrastRatio("#000000", "#ffffff"), 21);
  assert.equal(contrastRatio("#ffffff", "#000000"), 21);
  assert.equal(contrastRatio("#777777", "#ffffff"), 4.48);
  assert.equal(contrastRatio("#fff", "#fff"), 1);
  assert.throws(() => contrastRatio("navy", "#fff"), TypeError);
});

test("graphite surfaces have material tokens, with ambient effects off in light mode and Color Assist", async () => {
  const css = await readFile(new URL("../css/tokens.css", import.meta.url), "utf8");
  const dark = readTokens(css, ":root {");
  const light = readTokens(css, ':root[data-theme="light"]');
  const assist = readTokens(css, ':root[data-color-assist="on"]');

  for (const [token, pattern] of [
    ["--bg-well", /^#/],
    ["--bg-folio", /^#/],
    ["--edge-highlight", /^rgba\(/],
    ["--edge-highlight-strong", /^rgba\(/],
    ["--surface-daylight", /^radial-gradient\(/],
    ["--surface-rail-glow", /^radial-gradient\(/],
    ["--surface-grain", /^url\("data:image\/svg\+xml,/],
    ["--shadow-sheet", /^0 /],
    ["--shadow-folio", /^inset /],
  ] as const) {
    assert.match(required(dark[token]), pattern, token);
  }
  const grainOpacity = Number(required(dark["--surface-grain"]).match(/opacity='([\d.]+)'/)?.[1]);
  assert.ok(grainOpacity >= 0.02 && grainOpacity <= 0.035, "dark grain is a faint matte texture");
  for (const token of [
    "--bg-well",
    "--bg-folio",
    "--edge-highlight",
    "--edge-highlight-strong",
    "--shadow-sheet",
    "--shadow-folio",
  ]) {
    assert.ok(light[token] && light[token] !== dark[token], `light ${token} has its own value`);
  }
  for (const tokens of [light, assist]) {
    assert.equal(tokens["--surface-daylight"], "none");
    assert.equal(tokens["--surface-rail-glow"], "none");
    assert.equal(tokens["--surface-grain"], "none");
  }
});

test("a focused card keeps its focus ring and pressed fill while active", async () => {
  const css = await readFile(new URL("../css/primitives.css", import.meta.url), "utf8");
  const combined = css.match(
    /\.v2-card:is\(:focus-visible, \[data-preview-state="focus"\]\):where\(:active, \[data-preview-state="active"\]\)\s*\{([^}]+)\}/,
  );
  assert.ok(combined?.[1], "expected a style for cards that are both focused and active");
  assert.match(combined[1], /box-shadow:\s*inset 0 0 0 2px var\(--focus\),\s*inset 0 0 0 99px var\(--card-pressed\)/);
});

test("primary, secondary and tertiary text meet WCAG AA across dark and light surfaces", async () => {
  const css = await readFile(new URL("../css/tokens.css", import.meta.url), "utf8");
  const dark = readTokens(css, ":root {");
  const light = { ...dark, ...readTokens(css, ':root[data-theme="light"]') };
  for (const [theme, tokens] of Object.entries({ dark, light })) {
    for (const surface of ["--bg-app", "--bg-well", "--bg-sheet", "--bg-folio", "--bg-raised"]) {
      for (const text of ["--fg-1", "--fg-2", "--fg-3"]) {
        const ratio = contrastRatio(required(tokens[text]), required(tokens[surface]));
        assert.ok(ratio >= 4.5, `${theme} ${text} on ${surface} has ${ratio}:1 contrast`);
      }
    }
  }
});

test("only css/tokens.css declares palette or type tokens", async () => {
  const { readdir } = await import("node:fs/promises");
  for (const name of await readdir(new URL("../css/", import.meta.url))) {
    if (!name.endsWith(".css") || name === "tokens.css") continue;
    const source = await readFile(new URL(`../css/${name}`, import.meta.url), "utf8");
    assert.doesNotMatch(
      source,
      /--(?:surface-\d|hairline(?:-strong)?|fg(?:-muted|-quiet)?|accent(?:-ink|-hover)?|font-size-\d|font-text)\s*:/,
      `css/${name} redeclares a V2 token`,
    );
    assert.doesNotMatch(
      source,
      /--(?:bg-(?:app|well|sheet|folio|raised|overlay)|fg-[1-4]|line-[12]|ring(?:-on-state)?|edge-highlight(?:-strong|-accent)?|surface-(?:daylight|rail-glow|grain)|shadow-(?:sheet|folio))\s*:\s*(?!(?:var|color-mix)\()[^\s;]/,
      `css/${name} hardcodes a surface or palette token`,
    );
  }
});

test("a partner is named by first name only, from a slug or a full name", () => {
  assert.equal(partnerName("joe"), "Joe");
  assert.equal(partnerName("Avery Example"), "Avery");
  assert.equal(partnerName("  quinn  Sample "), "Quinn");
  assert.equal(partnerName(null), "");
});

test("legacy palette aliases resolve to v2 roles in each theme", async () => {
  const css = await readFile(new URL("../css/tokens.css", import.meta.url), "utf8");
  const dark = readTokens(css, ":root {");
  const light = { ...dark, ...readTokens(css, ':root[data-theme="light"]') };
  for (const tokens of [dark, light]) {
    assert.equal(tokens["--ground"], "var(--bg-app)");
    assert.equal(tokens["--fg-quiet"], "var(--fg-3)");
    assert.equal(tokens["--field-border"], "var(--ring)");
    assert.equal(tokens["--status-warn-ink"], "var(--warn-ink)");
  }
});
