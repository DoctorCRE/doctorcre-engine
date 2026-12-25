// The App browser matrix for Relationships, Phase 1. Controls are found by role, by wording the Engine sends and by
// the address contract, never by class name, so the page can be built any way that passes.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect as baseExpect } from "@playwright/test";
import type { Locator, Page } from "playwright";
import type { LeadProfileV2 } from "../../shared/lead-management-wire.ts";
import {
  type Action,
  type Decision,
  type Evidence,
  type Fact,
  type RelationshipContext,
  type RelationshipRefusal,
  recordViews,
  type Subject,
} from "../../shared/relationships-core-wire.ts";
import type { OriginReviewPage } from "../../shared/relationships-coverage-wire.ts";
import type { Origin } from "../../shared/relationships-origin-wire.ts";
import type { RecordBody } from "../../shared/relationships-record-wire.ts";
import type { RefBook } from "../../shared/relationships-ref-wire.ts";
import type { Candidate, SeatRow, SeatState, TeamBody, TeamBook } from "../../shared/relationships-team-wire.ts";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import { relationshipNetworkFixture } from "../src/ui/js/relationship-network-fixture.ts";
import { relationshipsHref } from "../src/ui/js/routes.ts";
import { animationsSettled, chromium, quietLiveSocket, returnToTab, settles } from "./browser-harness.ts";
import { directoryFixture, vendorRoster } from "./fixtures/vendor-directory.synthetic.ts";

const WAIT = 10_000;
const expect = baseExpect.configure({ timeout: WAIT });
const now = "2026-12-24T17:00:00Z";
const assets = appAssetSnapshot();
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const opened = "a".repeat(64);
const changed = "b".repeat(64);

const firm = { id: id(701), name: "Example First Firm" };
const candidate = (n: number, name: string, firms = [firm]): Candidate => ({
  id: id(710 + n),
  name,
  firms,
  facts: [],
  missing: [],
});
const avery = candidate(1, "Example Avery");
const names = [
  avery,
  candidate(2, "Example Blake", []),
  candidate(3, "Example Casey"),
  candidate(4, "Example Drew", []),
];

const longName = "Example Consolidated Pediatric and Adolescent Orthodontic Specialists of the Northern Coast";
const seat = (n: number): SeatRow => ({
  deal: { id: id(100 + n), name: `Example Deal ${String(n).padStart(2, "0")}${n % 5 ? "" : ` ${longName}`}` },
  service: "lender",
  owner: n % 2 ? "joe" : "dell",
  client: { id: id(200 + n), name: `Example Client ${n}` },
  market: n % 3 ? { id: id(300), name: "Example North Bay" } : null,
  state: "wants_names",
  due_on: "2027-01-15",
  steps: 1,
  provider: null,
});
const seats = Array.from({ length: 40 }, (_, n) => seat(n + 1));
const [firstSeat = seat(1)] = seats;

const headline = "This client wants lender names.";
const reason = "Nobody has offered a lender on this deal yet.";
const conflictHeadline = "This client already has a lender.";
const conflictFact = "Dell recorded that the client has their own lender.";
const evidenceSentence = "Example Avery wrote to Joe about lending on this deal.";
const seatFact: Fact = {
  id: `contact:${id(801)}`,
  text: "Example Avery wrote on Dec 1, 2026",
  on: "2026-12-01",
  precision: "day",
  trust: "observed",
  partner: "joe",
};
const answerLabel = "Record the client's answer";
const offerLabel = "Offer names";
const seatActions: Action[] = [
  { command: "seat-answer", label: answerLabel, blocked: null },
  { command: "seat-offer", label: offerLabel, blocked: null },
];

const recordId = id(1);
const recordDeal = { id: id(500), name: "Example Second Office" };
const originLabel = "Say how this deal came in";
const dealOrigin: Origin = {
  deal: recordDeal,
  client: { id: recordId, name: "Demo Practice 01" },
  kind: "unanswered",
  source: null,
  introduction_id: null,
  suggestions: [],
  has_earlier_deal: false,
  version: opened,
};
const contact = {
  id: seatFact.id,
  kind: "email",
  on: "2026-12-01",
  direction: "from_them",
  partner: "dell",
  count: 3,
} satisfies NonNullable<Extract<RecordBody, { context: "lead" }>["contact"]>;
const records = {
  client: {
    url: `/clients?all=true&record=${recordId}&mode=live`,
    subject: { kind: "party", id: recordId, context: "client" },
    body: {
      context: "client",
      how_found: null,
      referred_by: null,
      origin: dealOrigin,
      seat: null,
      earlier_choices: [],
      contact,
    },
  },
  vendor: {
    url: `/vendors?all=true&record=${recordId}&mode=live`,
    subject: { kind: "party", id: recordId, context: "vendor" },
    body: { context: "vendor", level: 1, owner: "joe", credit: { credited: 2, to_confirm: 1 }, contact },
  },
  lead: {
    url: `/leads/${recordId}?mode=live`,
    subject: { kind: "party", id: recordId, context: "lead" },
    body: { context: "lead", holder: "dell", route: null, contact },
  },
  deal: {
    url: `/deals?mode=live&deal=${recordDeal.id}`,
    subject: { kind: "deal", id: recordDeal.id },
    body: { context: "deal", origin: dealOrigin, seat: null, seats: [], roster: [] },
  },
} satisfies Record<RelationshipContext, { url: string; subject: Subject; body: RecordBody }>;
const recordHeadline = "One relationship answer for this record.";

const lead: LeadProfileV2 = {
  schema_version: "lead-profile.v2",
  id: recordId,
  candidate_id: null,
  party_id: recordId,
  name: "Example Imported Lead",
  practice_name: "Example Practice",
  play_category: "lease_renewal",
  vertical: "dental",
  county: "Example",
  city: "Example City",
  state: "FL",
  license: null,
  npi: null,
  specialty: null,
  estimated_lease_on: null,
  lease_estimate_source: null,
  action_channel: "walk_in",
  emails: [],
  phones: [],
  address: null,
  do_not_contact: false,
  provenance: { source: "costar-lease-csv", first_seen_at: now, promotion: null, signals: [] },
  territory_radar: [],
  timeline: [],
  enrolled_by: null,
};
const dealDetail = {
  ...recordDeal,
  deal_id: recordDeal.id,
  client_name: "Demo Practice 01",
  client_id: recordId,
  phase: "site_selection",
  owner: "joe",
  seen: 4,
  kind: "lease",
  critical_dates: [],
  participants: [],
  vendors: [],
  correspondence: [],
  documents: [],
  email_follow_ups: [],
  activities: [],
  next_actions: [],
};

type EngineState = {
  readOnly: boolean;
  seats: SeatRow[];
  /** What every Relationships read answers instead of its data. */
  refusal: { status: number; body: unknown } | null;
  /** The other partner's save lands before ours. */
  conflict: boolean;
  origin: Origin;
  reads: URL[];
  legacyReads: URL[];
  writes: { command: string; body: unknown }[];
  refused: Set<string>;
};

const noSources: RefBook = { view: "ref", mode: "sources", groups: [], total: 0, next_cursor: null };
const noOrigins: OriginReviewPage = {
  mode: "origins",
  item: null,
  remaining: 0,
  answered: 0,
  resolved: 0,
  total: 0,
  next_cursor: null,
};

function book(state: EngineState, query: URLSearchParams): TeamBook {
  const asked = query.get("q")?.toLowerCase() ?? "";
  const rows = state.seats.filter(
    (row) =>
      row.deal.name.toLowerCase().includes(asked) &&
      (!query.has("kind") || row.service === query.get("kind")) &&
      (!query.has("owner") || row.owner === query.get("owner")),
  );
  const group = (value: SeatState) => {
    const held = rows.filter((row) => row.state === value);
    return held.length ? [{ state: value, count: held.length, rows: held }] : [];
  };
  return {
    view: "team",
    mode: "seats",
    groups: [...group("wants_names"), ...group("has_own")],
    total: rows.length,
    next_cursor: null,
  };
}

function seatDecision(state: EngineState, query: URLSearchParams): Decision<TeamBody> {
  const node = query.get("node") ?? "";
  const row = state.seats.find(({ deal, client }) => node.endsWith(deal.id) || (client && node.endsWith(client.id)));
  const about = row ?? firstSeat;
  const settled = about.state === "has_own";
  const people = query.getAll("exclude_people");
  const firms = query.getAll("exclude_firms");
  const eligible = names.filter(
    (name) => !people.includes(name.id) && !name.firms.some(({ id }) => firms.includes(id)),
  );
  return {
    view: "team",
    subject:
      query.get("context") === "client" && about.client
        ? { kind: "party", id: about.client.id, context: "client" }
        : { kind: "deal", id: about.deal.id, service: about.service },
    headline: settled ? conflictHeadline : headline,
    reason: settled ? conflictFact : reason,
    limit: null,
    facts: [seatFact],
    actions: seatActions,
    body: {
      seat: about,
      seats: [about],
      roster: [],
      offers: [],
      candidates: {
        people: eligible.length,
        known_firms: eligible.some(({ firms }) => firms.length) ? 1 : 0,
        uncertain: eligible.filter(({ firms }) => !firms.length).length,
        shown: eligible.slice(0, 3),
        rest: eligible.slice(3),
        check_first: [],
      },
    },
    version: settled ? changed : opened,
  };
}

function recordDecision(state: EngineState, context: RelationshipContext): Decision<RecordBody> {
  const { subject, body } = records[context];
  const asks = "origin" in body && state.origin.kind === "unanswered";
  return {
    view: recordViews[context],
    subject,
    headline: recordHeadline,
    reason: "Both partners' mail was checked.",
    limit: null,
    facts: [seatFact],
    actions: asks ? [{ command: "deal-origin", label: originLabel, blocked: null }] : [],
    body: "origin" in body ? { ...body, origin: state.origin } : body,
    version: opened,
  };
}

const evidence: Evidence = {
  id: seatFact.id,
  sentence: evidenceSentence,
  on: seatFact.on,
  precision: "day",
  trust: "observed",
  partner: "joe",
  provenance: "Email in Joe's mailbox",
  disagreement: null,
  corrections: [],
};

async function save(state: EngineState, command: string, request: Request): Promise<Response> {
  const body: unknown = await request.json();
  state.writes.push({ command, body });
  if (state.readOnly)
    return Response.json({ error: "read_only_session" } satisfies RelationshipRefusal, { status: 403 });
  if (state.conflict) {
    state.seats = state.seats.map((row, n) => (n ? row : { ...row, state: "has_own" }));
    return Response.json({ error: "version_conflict", current_version: changed } satisfies RelationshipRefusal, {
      status: 409,
    });
  }
  if (command === "deal-origin") state.origin = { ...state.origin, kind: "direct", version: changed };
  return Response.json({ version: changed });
}

const relationships = "/api/engine/relationships/";
async function relationshipsAnswer(state: EngineState, request: Request, url: URL): Promise<Response> {
  const read = url.pathname.slice(relationships.length);
  if (request.method !== "GET") return save(state, read, request);
  state.reads.push(url);
  if (state.refusal) return Response.json(state.refusal.body, { status: state.refusal.status });
  if (url.searchParams.get("mode") === "origins") return Response.json(noOrigins);
  if (read === "book")
    return Response.json(url.searchParams.get("view") === "ref" ? noSources : book(state, url.searchParams));
  if (read.startsWith("evidence/")) return Response.json(evidence);
  if (read !== "decision") return Response.json({ error: "not_found" }, { status: 404 });
  if (url.searchParams.get("form") !== "record") return Response.json(seatDecision(state, url.searchParams));
  const asked = url.searchParams.get("context");
  return asked === "client" || asked === "vendor" || asked === "lead" || asked === "deal"
    ? Response.json(recordDecision(state, asked))
    : Response.json({ error: "invalid_field_value" }, { status: 400 });
}

function engine(state: EngineState) {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const answer = async () => {
      if (url.pathname === "/auth/session")
        return Response.json({
          actor: { slug: "joe" },
          csrf_token: "synthetic-csrf",
          ...(state.readOnly && { read_only: true }),
        });
      if (url.pathname.startsWith(relationships)) return relationshipsAnswer(state, request, url);
      if (url.pathname === `/api/engine/lead-management/profile/${recordId}`) return Response.json(lead);
      if (url.pathname === `/api/engine/deals/${recordDeal.id}`) return Response.json(dealDetail);
      if (url.pathname === "/api/engine/deals")
        return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [dealDetail] });
      return Response.json({ error: "not_found" }, { status: 404 });
    };
    const response = await answer();
    if (!response.ok) state.refused.add(url.pathname);
    return response;
  };
}

const stepText = "Call the sample builder about the example schedule";
const noteText = "Example note about the sample builder";
function legacyNetwork(url: URL) {
  const party_id = "demo-build";
  return {
    ...relationshipNetworkFixture(now),
    ...(url.searchParams.has("step") && { focused_step: { party_id, what: stepText, status: "open" } }),
    ...(url.searchParams.has("activity") && {
      focused_activity: { kind: "note", party_id, summary: noteText, occurred_at: now },
    }),
  };
}

const widths = [1440, 728, 390] as const;
type Width = (typeof widths)[number];
type Theme = "light" | "dark";
type App = { page: Page; state: EngineState; width: Width; problems: string[]; open(path: string): Promise<void> };

async function launch(t: TestContext, width: Width, theme: Theme): Promise<App> {
  const state: EngineState = {
    readOnly: false,
    seats,
    refusal: null,
    conflict: false,
    origin: dealOrigin,
    reads: [],
    legacyReads: [],
    writes: [],
    refused: new Set(),
  };
  const answer = engine(state);
  const server = await startWorkerFixture({
    assets: await assets,
    env: {
      PARTNER_SIGN_IN: "engine",
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      GIT_SHA: "0".repeat(40),
      ENGINE_ROUTING: { get: async () => "on" },
      PARTNER_APP: { fetch: answer },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width, height: width === 390 ? 844 : 900 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(WAIT);
  await page.clock.setFixedTime(new Date(now));
  await quietLiveSocket(page);
  await page.addInitScript(
    (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
    theme,
  );
  const roster = vendorRoster({ now: Date.parse(now) });
  await page.route("**/api/v1/business/**", (route) => {
    const url = new URL(route.request().url());
    if (!url.pathname.endsWith("/relationships"))
      return route.fulfill({ json: directoryFixture(url.href, { now: Date.parse(now), roster }) });
    state.legacyReads.push(url);
    return route.fulfill({ json: legacyNetwork(url) });
  });

  // The fixture server refuses an escaped colon, which every evidence address has.
  await page.route(`**${relationships}**`, async (route) => {
    const request = route.request();
    const body = request.postData();
    const reply = await answer(
      new Request(request.url(), { method: request.method(), ...(body === null ? {} : { body }) }),
    );
    await route.fulfill({ status: reply.status, json: await reply.json() });
  });

  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const { url } = message.location();
    const expected = /^Failed to load resource/.test(message.text()) && state.refused.has(new URL(url).pathname);
    if (!expected) problems.push(message.text());
  });
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (/^(http|ws)/.test(url.protocol) && url.origin !== server.origin) problems.push(`External request: ${url}`);
  });
  return {
    page,
    state,
    width,
    problems,
    async open(path) {
      await page.goto(`${server.origin}${path}`);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    },
  };
}

function matrix(name: string, run: (app: App) => Promise<void>, at: readonly Width[] = widths) {
  for (const width of at)
    for (const theme of ["light", "dark"] as const)
      test(`${name} at ${width} px in ${theme}`, async (t) => {
        const app = await launch(t, width, theme);
        await run(app);
        assert.deepEqual(app.problems, [], "no console errors and no external requests");
      });
}

const seatList = "/relationships?view=team&mode=live";
const seatHref = `${relationshipsHref({ kind: "deal", id: firstSeat.deal.id, service: firstSeat.service }, "team")}&mode=live`;

const control = (scope: Page | Locator, name: string | RegExp) =>
  scope.getByRole("button", { name }).or(scope.getByRole("link", { name }));
const seatLink = (page: Page, n: number) =>
  control(page, new RegExp(`Example Deal ${String(n).padStart(2, "0")}`)).first();
const tab = (page: Page, name: string) => page.getByRole("tab", { name, exact: true });
const search = (page: Page) =>
  page
    .getByRole("searchbox")
    .or(page.getByRole("textbox", { name: /find|search/i }))
    .filter({ visible: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const dialogs = (page: Page) => page.getByRole("dialog").filter({ visible: true });
const evidenceButton = (page: Page) => page.getByRole("button", { name: seatFact.text }).first();
const leaveOutAvery = (page: Page) => page.getByRole("button", { name: /(leave out|exclude).*Example Avery/i });
const candidateName = (page: Page, name: string) => page.getByText(name, { exact: true }).filter({ visible: true });
const retry = (scope: Page | Locator) => scope.getByRole("button", { name: /^(retry|try again)$/i });

async function openSeat(app: App) {
  await app.open(seatHref);
  await expect(app.page.getByText(headline)).toBeVisible();
}

const lastRead = (state: EngineState, name: string) =>
  state.reads.findLast(({ pathname }) => pathname === `${relationships}${name}`);

async function excludeAvery({ page, state }: App) {
  await expect(candidateName(page, "Example Avery").first()).toBeVisible();
  await leaveOutAvery(page).click();
  await expect(leaveOutAvery(page)).toHaveCount(0);
  await expect(candidateName(page, "Example Blake").first()).toBeVisible();
  assert.deepEqual(lastRead(state, "decision")?.searchParams.getAll("exclude_people"), [avery.id]);
}

/** Each visible pane or scroller whose content is wider than it is. Cut-off text with an ellipsis is deliberate. */
const overflowing = (page: Page) =>
  page.evaluate(() => {
    const panes = "html, body, main, section, aside, nav, form, dialog, [role=tabpanel], [role=region], [role=dialog]";
    return [...document.querySelectorAll("html, body, body *")]
      .filter((element) => {
        const { overflowX, overflowY, textOverflow } = getComputedStyle(element);
        const scrolls = [overflowX, overflowY].some((value) => value === "auto" || value === "scroll");
        return (
          (element.matches(panes) || scrolls) &&
          element.clientWidth > 1 &&
          element.checkVisibility() &&
          textOverflow !== "ellipsis" &&
          element.scrollWidth > element.clientWidth
        );
      })
      .map((element) => `${element.tagName} ${element.id || element.className}: ${element.scrollWidth}`);
  });

async function fits(page: Page) {
  await animationsSettled(page);
  assert.deepEqual(await overflowing(page), []);
}

async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  for (let presses = 0; presses < 200; presses++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  assert.fail(`Tab never reached ${target}`);
}

/** Compares pixels, so any focus style counts and an invisible one does not. */
async function focusShows(page: Page, target: Locator) {
  await expect(target).toBeFocused();
  await animationsSettled(page);
  const box = await target.boundingBox();
  assert.ok(box);
  const clip = { x: Math.max(0, box.x - 6), y: Math.max(0, box.y - 6), width: box.width + 12, height: box.height + 12 };
  const focused = await page.screenshot({ clip, animations: "disabled" });
  await target.evaluate((element) => element instanceof HTMLElement && element.blur());
  const blurred = await page.screenshot({ clip, animations: "disabled" });
  await target.evaluate((element) => element instanceof HTMLElement && element.focus());
  assert.ok(!focused.equals(blurred), `${target} shows no focus`);
}

/** A radio or checkbox is pressed through its label. */
async function touchable(target: Locator) {
  await expect(target).toBeVisible();
  const { width, height } = await target.evaluate((element) => {
    const box = (element.closest("label") ?? element).getBoundingClientRect();
    return { width: box.width, height: box.height };
  });
  assert.ok(width >= 44 && height >= 44, `${target} is ${width} × ${height}`);
}

async function openAnswer(page: Page) {
  await button(page, answerLabel).click();
  const sheet = dialogs(page).last();
  await expect(sheet).toBeVisible();
  return sheet;
}
const answerChoice = (sheet: Locator) => sheet.getByRole("radio", { name: /own/i });
const submit = (sheet: Locator) => sheet.getByRole("button", { name: /^(save|record)/i });

async function escapeTo(page: Page, opener: Locator) {
  await page.keyboard.press("Escape");
  await expect(dialogs(page)).toHaveCount(0);
  // A dialog's close event comes a task later, and its handler may move focus.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(opener).toBeFocused();
}

async function openEvidence({ page, width }: App) {
  await evidenceButton(page).click();
  await expect(page.getByText(evidenceSentence)).toBeVisible();
  await expect(dialogs(page)).toHaveCount(width === 1440 ? 0 : 1);
}

matrix("Overflow: the page and every pane fit", async (app) => {
  const { page } = app;
  await app.open(seatList);
  await expect(seatLink(page, 5)).toBeVisible();
  await fits(page);
  await openSeat(app);
  await fits(page);
  await openEvidence(app);
  await fits(page);
  if (app.width !== 1440) await escapeTo(page, evidenceButton(page));
  await openAnswer(page);
  await fits(page);
});

matrix("Keyboard: tabs, rows, chips and sheets are reachable and show focus", async (app) => {
  const { page } = app;
  await app.open(seatList);
  await expect(seatLink(page, 1)).toBeVisible();
  await tabTo(page, tab(page, "Deal team"));
  await expect(tab(page, "Deal team")).toHaveAttribute("aria-selected", "true");
  await focusShows(page, tab(page, "Deal team"));
  await page.keyboard.press("ArrowRight");
  await expect(tab(page, "Introductions")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(tab(page, "Referrals")).toBeFocused();
  await app.open(seatList);
  await tabTo(page, search(page));
  await focusShows(page, search(page));
  await tabTo(page, seatLink(page, 2));
  await focusShows(page, seatLink(page, 2));
  await page.keyboard.press("Enter");
  await expect(page.getByText(headline)).toBeVisible();

  await tabTo(page, evidenceButton(page));
  await focusShows(page, evidenceButton(page));
  await page.keyboard.press("Enter");
  await expect(page.getByText(evidenceSentence)).toBeVisible();
  if (app.width !== 1440) await escapeTo(page, evidenceButton(page));

  await tabTo(page, leaveOutAvery(page));
  await focusShows(page, leaveOutAvery(page));
  await page.keyboard.press("Enter");
  await expect(leaveOutAvery(page)).toHaveCount(0);

  await tabTo(page, button(page, answerLabel));
  await focusShows(page, button(page, answerLabel));
  await page.keyboard.press("Enter");
  const sheet = dialogs(page).last();
  await expect(sheet).toBeVisible();
  await expect.poll(() => sheet.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await tabTo(page, sheet.getByRole("radio").first());
  await focusShows(page, sheet.getByRole("radio").first());
  await page.keyboard.press("ArrowDown");
  await expect(sheet.getByRole("radio").nth(1)).toBeFocused();
});

matrix("Escape closes only the top sheet and returns focus to its opener", async (app) => {
  const { page } = app;
  await openSeat(app);
  const address = page.url();
  await openAnswer(page);
  await escapeTo(page, button(page, answerLabel));
  if (app.width !== 1440) {
    await openEvidence(app);
    await escapeTo(page, evidenceButton(page));
  }
  await expect(page.getByText(headline)).toBeVisible();
  assert.equal(page.url(), address);
  assert.deepEqual(app.state.writes, []);
});

matrix("Back restores the subject, filters, exclusions, scroll and focus", async (app) => {
  const { page, state } = app;
  await app.open(seatList);
  await search(page).fill("Example Deal");
  await expect.poll(() => lastRead(state, "book")?.searchParams.get("q")).toBe("Example Deal");
  const row = seatLink(page, 30);
  await row.scrollIntoViewIfNeeded();
  await row.focus();
  const before = await row.boundingBox();
  await page.keyboard.press("Enter");
  await expect(page.getByText(headline)).toBeVisible();
  await expect(page).toHaveURL((url) => url.href.includes(id(130)));
  const subject = page.url();
  await excludeAvery(app);

  await tab(page, "Referrals").click();
  await expect.poll(() => lastRead(state, "book")?.searchParams.get("view")).toBe("ref");
  assert.deepEqual(state.legacyReads, []);
  await expect(page.getByText(headline)).toBeHidden();
  await page.goBack();
  await expect(page.getByText(headline)).toBeVisible();
  assert.equal(page.url(), subject);
  await expect(candidateName(page, "Example Blake").first()).toBeVisible();
  await expect(leaveOutAvery(page)).toHaveCount(0);
  assert.deepEqual(lastRead(state, "decision")?.searchParams.getAll("exclude_people"), [avery.id]);

  // An exclusion may be its own Back step, so go back until the subject is gone.
  await settles(async () => {
    if (page.url().includes(id(130))) await page.goBack();
    assert.ok(!page.url().includes(id(130)));
  }, WAIT);
  await expect(search(page)).toHaveValue("Example Deal");
  assert.equal(lastRead(state, "book")?.searchParams.get("q"), "Example Deal");
  await expect(row).toBeFocused();
  await settles(async () => {
    const after = await row.boundingBox();
    assert.ok(before && after && Math.abs(after.y - before.y) <= 4, `${before?.y} became ${after?.y}`);
  }, WAIT);
});

matrix(
  "Targets: primary actions are at least 44 × 44 px",
  async (app) => {
    const { page } = app;
    await app.open(seatList);
    await expect(seatLink(page, 1)).toBeVisible();
    for (const name of ["Deal team", "Introductions", "Referrals"]) await touchable(tab(page, name));
    await touchable(search(page));
    await touchable(seatLink(page, 1));
    await openSeat(app);
    for (const target of [
      button(page, answerLabel),
      button(page, offerLabel),
      evidenceButton(page),
      leaveOutAvery(page),
    ])
      await touchable(target);
    const sheet = await openAnswer(page);
    for (const target of [...(await sheet.getByRole("radio").all()), ...(await sheet.getByRole("button").all())])
      await touchable(target);
  },
  [390],
);

matrix("Read-only: search and exclusions work, and nothing is posted", async (app) => {
  const { page, state } = app;
  state.readOnly = true;
  await app.open(seatList);
  await search(page).fill("Example Deal 07");
  await expect.poll(() => lastRead(state, "book")?.searchParams.get("q")).toBe("Example Deal 07");
  await expect(seatLink(page, 8)).toHaveCount(0);
  await seatLink(page, 7).click();
  await expect(page.getByText(headline)).toBeVisible();
  await excludeAvery(app);
  for (const label of [answerLabel, offerLabel]) {
    await expect(button(page, label)).toBeDisabled();
    await button(page, label).click({ force: true });
  }
  await expect(dialogs(page)).toHaveCount(0);
  await expect(
    page
      .getByRole("main")
      .getByText(/read-only/i)
      .first(),
  ).toBeVisible();
  assert.deepEqual(state.writes, []);
});

matrix("Failure: a first load that fails offers Retry", async (app) => {
  const { page, state } = app;
  // An Engine deployed before this page has none of its routes.
  state.refusal = { status: 404, body: { error: "not_found" } };
  await app.open(seatList);
  await expect(page.getByText("Relationships is updating")).toBeVisible();
  await expect(retry(page)).toBeVisible();
  state.refusal = { status: 503, body: { error: "unavailable" } };
  await retry(page).click();
  await expect(page.getByText(/unavailable right now/i)).toBeVisible();
  await expect(page.getByText("Relationships is updating")).toBeHidden();
  state.refusal = null;
  await retry(page).click();
  await expect(seatLink(page, 1)).toBeVisible();
  await expect(retry(page)).toHaveCount(0);
});

matrix("Failure: a refresh that fails keeps the answer, marks it stale and stops saves", async (app) => {
  const { page, state } = app;
  await openSeat(app);
  const stale = page
    .getByText(/stale|out of date|(couldn.t|could not|can.t) (be )?(refresh|update)|may have changed|unavailable/i)
    .filter({ visible: true });
  await expect(stale).toHaveCount(0);
  await expect(button(page, answerLabel)).toBeEnabled();
  state.refusal = { status: 503, body: { error: "unavailable" } };
  const reads = state.reads.length;
  const refresh = page.getByRole("button", { name: /refresh/i }).filter({ visible: true });
  if (await refresh.count()) await refresh.first().click();
  else await returnToTab(page);
  await expect.poll(() => state.reads.length).toBeGreaterThan(reads);
  await expect(stale.first()).toBeVisible();
  await expect(page.getByText(headline)).toBeVisible();
  await expect(button(page, answerLabel)).toBeDisabled();
  await expect(button(page, offerLabel)).toBeDisabled();
});

matrix("Failure: a conflict keeps the choice and shows the new fact", async (app) => {
  const { page, state } = app;
  state.conflict = true;
  await openSeat(app);
  const sheet = await openAnswer(page);
  await answerChoice(sheet).press("Space");
  await submit(sheet).click();
  await expect(page.getByText(/changed since you opened it/i).first()).toBeVisible();
  await expect(page.getByText(conflictFact).first()).toBeVisible();
  await expect(sheet).toBeVisible();
  await expect(answerChoice(sheet)).toBeChecked();
  assert.equal(state.writes.length, 1, "a conflict is the partner's to retry");
  const [write] = state.writes;
  assert.equal(write?.command, "seat-answer");
  assert.ok(write.body && typeof write.body === "object" && "idempotency_key" in write.body);
  const { idempotency_key: _, ...sent } = write.body;
  assert.deepEqual(sent, {
    deal_id: firstSeat.deal.id,
    service: "lender",
    answer: "has_own",
    version: opened,
  });
});

matrix("Empty: no open seats is not an error and offers one next move", async (app) => {
  const { page, state } = app;
  state.seats = [];
  await app.open(seatList);
  const message = page
    .getByRole("main")
    .getByText(/^(no|nothing)\b/i)
    .filter({ visible: true })
    .first();
  await expect(message).toBeVisible();
  await expect(page.getByText(/unavailable right now|is updating/i)).toHaveCount(0);
  await expect(retry(page)).toHaveCount(0);
  await expect(page.getByRole("main").getByRole("alert").filter({ hasText: /\S/ })).toHaveCount(0);
  const moves = await message.evaluate((element) => {
    const found = (from: Element) => from.querySelectorAll("a[href], button").length;
    let near: Element | null = element;
    while (near && !found(near) && near.tagName !== "MAIN") near = near.parentElement;
    return near ? found(near) : 0;
  });
  assert.equal(moves, 1);
});

matrix("Legacy links still open the earlier views", async (app) => {
  const { page, state } = app;
  const entry = "11111111-1111-4111-8111-111111111111";
  const build = "node=party%3Ademo-build&mode=live";
  for (const [link, text] of [
    ["view=list&mode=live", "Demo Coastal Dental"],
    [`${build}&step=${entry}`, stepText],
    [`${build}&activity=${entry}`, noteText],
  ] as const) {
    await app.open(`/relationships?${link}`);
    await expect(page.getByText(text).filter({ visible: true }).first()).toBeVisible();
    await expect(page.getByRole("tab", { name: "Network", exact: true })).toBeVisible();
  }
  assert.deepEqual(state.legacyReads.at(-1)?.searchParams.get("activity"), entry);
  assert.deepEqual(state.reads, []);
});

matrix("Console: a whole visit logs no errors and stays on this site", async (app) => {
  const { page } = app;
  await app.open(seatList);
  await seatLink(page, 1).click();
  await expect(page.getByText(headline)).toBeVisible();
  await openEvidence(app);
  if (app.width !== 1440) await escapeTo(page, evidenceButton(page));
  const sheet = await openAnswer(page);
  await answerChoice(sheet).press("Space");
  await submit(sheet).click();
  await expect(dialogs(page)).toHaveCount(0);
  assert.equal(app.state.writes.length, 1);
  await tab(page, "Referrals").click();
  await expect.poll(() => lastRead(app.state, "book")?.searchParams.get("view")).toBe("ref");
  assert.deepEqual(app.state.legacyReads, []);
  await page.waitForLoadState("networkidle");
});

for (const context of ["client", "vendor", "lead", "deal"] as const) {
  const { url, subject } = records[context];
  matrix(`The ${context} record shows one relationship answer and opens the full map`, async (app) => {
    const { page, state, width } = app;
    state.refusal = { status: 503, body: { error: "unavailable" } };
    await app.open(url);
    const failed = page
      .locator("section, [role=region]")
      .filter({ hasText: "Relationships is unavailable right now", has: retry(page) })
      .last();
    await expect(failed).toBeVisible();
    state.refusal = null;
    await retry(failed).click();
    await expect(page.getByText(recordHeadline)).toBeVisible();
    await expect(page.getByText(recordHeadline)).toHaveCount(1);
    const read = lastRead(state, "decision")?.searchParams;
    assert.equal(read?.get("form"), "record");
    assert.equal(read.get("view"), recordViews[context]);

    const section = page.locator("section, [role=region]").filter({ hasText: recordHeadline }).last();
    const map = section.getByRole("link", { name: "Open full map" });
    await expect(map).toHaveCount(1);
    await expect(page.getByText("See recorded relationships in the full map.")).toHaveCount(0);
    const target = await map.evaluate((link) => (link instanceof HTMLAnchorElement ? link.href : ""));
    const { pathname, searchParams } = new URL(target);
    const expected = new URL(relationshipsHref(subject, recordViews[context]), target);
    assert.equal(pathname, expected.pathname);
    for (const [name, value] of expected.searchParams) assert.equal(searchParams.get(name), value, name);

    if (width === 390) await touchable(map);
    await animationsSettled(page);
    for (const pane of [page.locator("html"), section])
      assert.ok(await pane.evaluate(({ scrollWidth, clientWidth }) => scrollWidth <= clientWidth), `${pane} overflows`);
    assert.deepEqual(state.writes, []);
  });
}

/** The question may be open on the page or behind its own button. */
async function chooseDirect(page: Page) {
  const direct = page.getByRole("radio", { name: /direct/i }).or(page.getByRole("button", { name: /direct/i }));
  await expect(page.getByText(recordHeadline)).toBeVisible();
  const ask = page.getByRole("button", { name: originLabel, exact: true });
  if (await ask.count()) await ask.click();
  await direct.first().press("Space");
}

for (const context of ["client", "deal"] as const) {
  matrix(`The ${context} record saves where its deal came from`, async ({ page, state, open }) => {
    await open(records[context].url);
    await chooseDirect(page);
    const save = page.getByRole("button", { name: /^save( answer| origin)?$/i }).filter({ visible: true });
    if (!state.writes.length && (await save.count())) await save.first().click();
    await expect.poll(() => state.writes.length).toBe(1);
    const [write] = state.writes;
    assert.equal(write?.command, "deal-origin");
    assert.ok(write.body && typeof write.body === "object" && "idempotency_key" in write.body);
    const { idempotency_key: _, ...sent } = write.body;
    assert.deepEqual(sent, { deal_id: recordDeal.id, kind: "direct", version: opened });
    await expect(page.getByRole("button", { name: originLabel, exact: true })).toHaveCount(0);
  });

  matrix(`The ${context} record explains why a read-only partner cannot answer`, async ({ page, state, open }) => {
    state.readOnly = true;
    await open(records[context].url);
    await expect(page.getByText(recordHeadline)).toBeVisible();
    const controls = page
      .getByRole("button", { name: originLabel, exact: true })
      .or(page.getByRole("radio", { name: /direct/i }))
      .or(page.getByRole("button", { name: /direct/i }));
    await expect(controls.first()).toBeDisabled();
    const section = page.locator("section, [role=region]").filter({ hasText: recordHeadline }).last();
    await expect(section.getByText(/read-only/i).first()).toBeVisible();
    assert.deepEqual(state.writes, []);
  });
}
