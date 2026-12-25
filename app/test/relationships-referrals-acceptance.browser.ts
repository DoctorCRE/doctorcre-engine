// The App browser matrix for Relationships, Phase 3: Referrals, the call brief, Coverage and Attribute origins. Controls
// are found by role, by wording the Engine sends or the drawing fixes, and by the address contract, never by class name,
// so the page can be built any way that passes. A chip or an answer can save at once or from its form's own button.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect as baseExpect } from "@playwright/test";
import type { Locator, Page } from "playwright";
import type {
  Action,
  Decision,
  Evidence,
  Fact,
  Named,
  RelationshipRefusal,
} from "../../shared/relationships-core-wire.ts";
import type {
  CoverageBook,
  CoverageFirmRow,
  CoverageImpact,
  OriginReviewItem,
  OriginReviewPage,
} from "../../shared/relationships-coverage-wire.ts";
import type { IntroBook } from "../../shared/relationships-intro-wire.ts";
import {
  type BriefLine,
  type LineageNode,
  type RefBody,
  type RefBook,
  type SourceCounts,
  type SourceRow,
  type StripMark,
  type StripMonth,
  stripLength,
} from "../../shared/relationships-ref-wire.ts";
import type { SeatRow, TeamBody, TeamBook } from "../../shared/relationships-team-wire.ts";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import { relationshipNetworkFixture } from "../src/ui/js/relationship-network-fixture.ts";
import { relationshipsHref } from "../src/ui/js/routes.ts";
import { animationsSettled, chromium, quietLiveSocket, returnToTab, settles } from "./browser-harness.ts";
import { directoryFixture, vendorRoster } from "./fixtures/vendor-directory.synthetic.ts";

const WAIT = 10_000;
const expect = baseExpect.configure({ timeout: WAIT });
const now = "2026-12-24T17:00:00Z";
const today = "2026-12-24";
const assets = appAssetSnapshot();
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const versionOf = (digit: string) => digit.repeat(64);
const changed = versionOf("b");

const longName = "Example Consolidated Pediatric and Adolescent Orthodontic Specialists of the Northern Coast";
const padded = (n: number) => String(n).padStart(2, "0");
const isClient = (n: number) => n % 4 === 0;
const firstCounts: SourceCounts = { offered: 17, chosen: 13, referred: 19, to_confirm: 11 };
const source = (n: number): SourceRow => ({
  party: { id: id(100 + n), name: `Example Source ${padded(n)}${n % 5 ? "" : ` ${longName}`}` },
  kind: isClient(n) ? "client" : "vendor",
  owner: n % 2 ? "joe" : "dell",
  level: isClient(n) ? null : 2,
  off_system: false,
  counts: n === 1 ? firstCounts : { offered: 2, chosen: 1, referred: 3, to_confirm: 0 },
  last_referral_on: "2026-12-10",
  last_contact_on: "2026-10-03",
  sentence: `Row ${n} has a sentence of its own.`,
});
const sources = Array.from({ length: 40 }, (_, n) => source(n + 1));
const [firstSource = source(1)] = sources;

const headline = "This source has sent practices our way.";
const lastContact = "Last shared contact in October 2026.";
const offTheSystem = "Off the system";
const conflictFact = "The other partner recorded something new here.";
const evidenceSentence = "Example Avery sent this practice to us by phone.";
const sourceFact: Fact = {
  id: `origin:${id(801)}`,
  text: "A partner confirmed the first practice they sent",
  on: "2026-12-10",
  precision: "day",
  trust: "recorded",
  partner: "dell",
};
const evidence: Evidence = {
  id: sourceFact.id,
  sentence: evidenceSentence,
  on: sourceFact.on,
  precision: "day",
  trust: "recorded",
  partner: "dell",
  provenance: "Recorded by Dell",
  disagreement: null,
  corrections: [],
};

const monthNames = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", year: "numeric" });
const marked: Readonly<Record<string, { marks: StripMark[]; counts: string }>> = {
  "2025-01": { marks: ["referral"], counts: "1 deal referred" },
  "2026-03": { marks: ["contact", "offer"], counts: "2 contacts and 1 offer" },
  "2026-12": { marks: ["contact", "outcome"], counts: "1 contact and 1 thank-you" },
};
const strip = Array.from({ length: stripLength }, (_, n): StripMonth => {
  const first = new Date(Date.UTC(2025, n, 1));
  const month = first.toISOString().slice(0, 7);
  const { marks, counts } = marked[month] ?? { marks: [], counts: "nothing recorded" };
  return { month, marks, summary: `${monthNames.format(first)}: ${counts}` };
});
const markedSummaries = strip.flatMap(({ marks, summary }) => (marks.length ? [summary] : []));

const clientX = { id: id(511), name: "Example Client Xavier" };
const clientY = { id: id(512), name: "Example Client Yolanda" };
const lineageDeals = {
  first: { id: id(521), name: "Example Lineage Deal One" },
  second: { id: id(522), name: "Example Lineage Deal Two" },
  third: { id: id(523), name: "Example Lineage Deal Three" },
};
/** The source sent X, X sent Y and Y sent the source. */
const lineageOf = (party: Named): LineageNode => ({
  party,
  repeated: false,
  deals: [{ ...lineageDeals.first, client: clientX }],
  children: [
    {
      party: clientX,
      repeated: false,
      deals: [{ ...lineageDeals.second, client: clientY }],
      children: [
        {
          party: clientY,
          repeated: false,
          deals: [{ ...lineageDeals.third, client: party }],
          children: [{ party, repeated: true, deals: [], children: [] }],
        },
      ],
    },
  ],
});

const thankedDeal = { id: id(531), name: "Example Harbor Deal" };
const replyAbout = { id: id(532), name: "Example Rowan Practice" };
const thankLine: BriefLine = {
  kind: "thank",
  text: "Thank them for the Harbor deal that opened this month.",
  fact: { ...sourceFact, id: `origin:${thankedDeal.id}`, text: "They sent the Harbor deal" },
  chips: [{ label: "Thanked them", outcome: { kind: "thanked", deal_id: thankedDeal.id, milestone: "opened" } }],
};
const replyLine: BriefLine = {
  kind: "reply",
  text: "Ask whether they want to meet the Rowan practice.",
  fact: { ...sourceFact, id: `link:${id(802)}`, text: "They offered to meet new practices" },
  chips: [
    { label: "Interested", outcome: { kind: "interested", about_party_id: replyAbout.id } },
    { label: "Not now", outcome: { kind: "not_now", about_party_id: replyAbout.id } },
  ],
};
const checkInLine: BriefLine = {
  kind: "check_in",
  text: "Ask how the move to their new office went.",
  fact: { ...sourceFact, id: `contact:${id(803)}`, text: "They wrote about a new office" },
  chips: [],
};
const briefLines = [thankLine, replyLine, checkInLine] as const;

const avery = { id: id(711), name: "Example Avery" };
const originItem = (n: number, name: string, suggested: Named | null = null): OriginReviewItem => {
  const deal = { id: id(600 + n), name: `Example Origin Deal ${name}` };
  const client = { id: id(610 + n), name: `Example Origin Client ${name}` };
  const fact: Fact = {
    id: `origin:${deal.id}`,
    text: `A note about how the ${name} deal began`,
    on: "2026-11-02",
    precision: "day",
    trust: "suggested",
    partner: null,
  };
  return {
    deal,
    client,
    origin: {
      deal,
      client,
      kind: "unanswered",
      source: null,
      introduction_id: null,
      suggestions: suggested ? [{ source: suggested, introduction_id: null, fact }] : [],
      has_earlier_deal: false,
      version: versionOf(String(n)),
    },
    facts: [fact],
  };
};
const origins = [originItem(1, "One", avery), originItem(2, "Two"), originItem(3, "Three")] as const;

const seat = (n: number, deal: Named): SeatRow => ({
  deal,
  service: "lender",
  owner: n % 2 ? "joe" : "dell",
  client: { id: id(200 + n), name: `Example Client ${n}` },
  market: { id: id(300), name: "Example North Bay" },
  state: "open",
  due_on: "2027-01-15",
  steps: 1,
  provider: null,
});
const seats = Array.from({ length: 6 }, (_, n) =>
  seat(n + 1, { id: id(150 + n), name: `Example Deal ${padded(n + 1)}` }),
);
const onlyFirm = { id: id(701), name: "Example First Firm" };
const lostSeats = [
  seat(11, { id: id(851), name: "Example Coverage Deal One" }),
  seat(12, { id: id(852), name: `Example Coverage Deal Two ${longName}` }),
  seat(13, { id: id(853), name: "Example Coverage Deal Three" }),
];
const emptySeat = seat(14, { id: id(854), name: "Example Uncovered Deal" });
const [, , lastLost = emptySeat] = lostSeats;
const firms: CoverageFirmRow[] = [
  { firm: onlyFirm, seats_dependent: 3, seats_lost_if_excluded: 3 },
  ...Array.from({ length: 20 }, (_, n) => ({
    firm: { id: id(720 + n), name: `Example Shared Firm ${padded(n + 1)}` },
    seats_dependent: 6,
    seats_lost_if_excluded: 0,
  })),
];
const seatHeadline = "This client has not been asked about a lender.";

type EngineState = {
  readOnly: boolean;
  sources: SourceRow[];
  /** What the brief still says. */
  lines: BriefLine[];
  /** Whether the account holds anything besides its name. */
  blank: boolean;
  offSystem: boolean;
  origins: OriginReviewItem[];
  answered: number;
  resolved: number;
  /** Whether any seat depends on anybody. */
  covered: boolean;
  /** What every Relationships read answers instead of its data. */
  refusal: { status: number; body: unknown } | null;
  /** The other partner's save lands before ours, and this is what else it changes. */
  conflict: ((state: EngineState) => void) | null;
  conflicted: boolean;
  reads: URL[];
  legacyReads: URL[];
  writes: { command: string; body: unknown }[];
  refused: Set<string>;
};

const accountVersion = ({ conflicted }: EngineState) => versionOf(conflicted ? "f" : "a");
const rowNow = (state: EngineState, row: SourceRow): SourceRow =>
  state.offSystem && row.party.id === firstSource.party.id ? { ...row, off_system: true, sentence: offTheSystem } : row;

function refBook(state: EngineState, query: URLSearchParams): RefBook {
  const asked = query.get("q")?.toLowerCase() ?? "";
  const rows = state.sources.filter(
    (row) =>
      row.party.name.toLowerCase().includes(asked) &&
      (!query.has("kind") || row.kind === query.get("kind")) &&
      (!query.has("owner") || row.owner === query.get("owner")),
  );
  const group = (kind: SourceRow["kind"]) => {
    const held = rows.filter((row) => row.kind === kind).map((row) => rowNow(state, row));
    return held.length ? [{ kind, count: held.length, rows: held }] : [];
  };
  return {
    view: "ref",
    mode: "sources",
    groups: [...group("vendor"), ...group("client")],
    total: rows.length,
    next_cursor: null,
  };
}

function refDecision(state: EngineState, query: URLSearchParams): Decision<RefBody> {
  const node = query.get("node") ?? "";
  const { party, kind, owner, level, counts, off_system } = rowNow(
    state,
    sources.find((row) => node.endsWith(row.party.id)) ?? firstSource,
  );
  const version = accountVersion(state);
  const vendor = kind === "vendor";
  const actions: Action[] = [
    { command: "outcome", label: "After the call", blocked: null },
    { command: "off-system", label: off_system ? "Put back on the system" : "Mark off the system", blocked: null },
  ];
  const body: RefBody = {
    source: { ...party, firms: [], owner, level, off_system, counts },
    strip,
    lineage: { root: lineageOf(party), credited_deals: 3 },
    contact: {
      id: `contact:${id(804)}`,
      kind: "email",
      on: "2026-10-03",
      direction: "from_them",
      partner: "dell",
      count: 4,
    },
    brief: { lines: state.lines, off_system },
    outcomes: [],
    outcome_version: version,
    off_system_version: vendor ? version : null,
  };
  return {
    view: "ref",
    subject: { kind: "party", id: party.id, context: kind },
    headline,
    reason: state.conflicted ? conflictFact : off_system ? offTheSystem : lastContact,
    limit: null,
    facts: state.blank ? [] : [sourceFact],
    actions: actions.filter(({ command }) => vendor || command !== "off-system"),
    version,
    body: state.blank
      ? {
          ...body,
          source: { ...body.source, counts: { offered: 0, chosen: 0, referred: 0, to_confirm: 0 } },
          strip: strip.map((month) => ({ ...month, marks: [] })),
          lineage: { root: { party, repeated: false, deals: [], children: [] }, credited_deals: 0 },
          contact: null,
          brief: { lines: [], off_system },
        }
      : body,
  };
}

const teamBook = (rows: SeatRow[]): TeamBook => ({
  view: "team",
  mode: "seats",
  groups: [{ state: "open", count: rows.length, rows }],
  total: rows.length,
  next_cursor: null,
});
const noTargets: IntroBook = { view: "intro", mode: "targets", groups: [], total: 0, next_cursor: null };

const affected = (
  { deal, service, client, market, due_on }: SeatRow,
  status: CoverageImpact["deals"][number]["status"],
) => ({ deal, service, client, market, due_on, status });
function coverageBook({ covered }: EngineState, query: URLSearchParams): CoverageBook {
  const lost = query.getAll("exclude_firms").includes(onlyFirm.id) ? lostSeats : [];
  const shown = covered ? firms : [];
  return {
    view: "team",
    mode: "coverage",
    firms: shown,
    impact: covered
      ? {
          lost: lost.length,
          already_empty: 1,
          deals: [...lost.map((row) => affected(row, "lost")), affected(emptySeat, "already_empty")],
        }
      : { lost: 0, already_empty: 0, deals: [] },
    total: shown.length,
    next_cursor: null,
  };
}

function teamDecision(query: URLSearchParams): Decision<TeamBody> {
  const node = query.get("node") ?? "";
  const about = [...seats, ...lostSeats, emptySeat].find(({ deal }) => node.endsWith(deal.id)) ?? emptySeat;
  return {
    view: "team",
    subject: { kind: "deal", id: about.deal.id, service: about.service },
    headline: seatHeadline,
    reason: "Nobody has asked yet.",
    limit: null,
    facts: [],
    actions: [],
    version: versionOf("a"),
    body: { seat: about, seats: [about], roster: [], offers: [], candidates: null },
  };
}

function originReview({ origins, answered, resolved }: EngineState, query: URLSearchParams): OriginReviewPage {
  const after = origins.findIndex(({ deal }) => deal.id === query.get("cursor")) + 1;
  const item = origins[after] ?? null;
  return {
    mode: "origins",
    item,
    remaining: origins.length,
    answered,
    resolved,
    total: origins.length + answered,
    next_cursor: item && origins[after + 1] ? item.deal.id : null,
  };
}

const fieldOf = (body: unknown, name: string): unknown =>
  body !== null && typeof body === "object" ? Reflect.get(body, name) : undefined;

async function save(state: EngineState, command: string, request: Request): Promise<Response> {
  const body: unknown = await request.json();
  state.writes.push({ command, body });
  if (state.readOnly)
    return Response.json({ error: "read_only_session" } satisfies RelationshipRefusal, { status: 403 });
  if (state.conflict) {
    const lands = state.conflict;
    state.conflict = null;
    state.conflicted = true;
    lands(state);
    return Response.json({ error: "version_conflict", current_version: versionOf("f") } satisfies RelationshipRefusal, {
      status: 409,
    });
  }
  if (command === "off-system") state.offSystem = fieldOf(body, "off_system") === true;
  if (command === "outcome") {
    const done = fieldOf(body, "kind") === "thanked" ? "thank" : "reply";
    state.lines = state.lines.filter(({ kind }) => kind !== done);
  }
  if (command === "deal-origin") {
    state.origins = state.origins.filter(({ deal }) => deal.id !== fieldOf(body, "deal_id"));
    state.answered++;
    if (fieldOf(body, "kind") !== "unknown") state.resolved++;
  }
  return Response.json({ version: changed });
}

const relationships = "/api/engine/relationships/";
async function relationshipsAnswer(state: EngineState, request: Request, url: URL): Promise<Response> {
  const read = url.pathname.slice(relationships.length);
  if (request.method !== "GET") return save(state, read, request);
  state.reads.push(url);
  if (state.refusal) return Response.json(state.refusal.body, { status: state.refusal.status });
  const { searchParams } = url;
  const view = searchParams.get("view");
  if (read.startsWith("evidence/")) return Response.json(evidence);
  if (read === "review" && searchParams.get("mode") === "origins")
    return Response.json(originReview(state, searchParams));
  if (read === "review") return Response.json({ mode: "claims", item: null, remaining: 0, next_cursor: null });
  if (read === "book" && view === "ref") return Response.json(refBook(state, searchParams));
  if (read === "book" && view === "intro") return Response.json(noTargets);
  if (read === "book")
    return Response.json(searchParams.get("mode") === "coverage" ? coverageBook(state, searchParams) : teamBook(seats));
  if (read === "decision" && view === "ref") return Response.json(refDecision(state, searchParams));
  if (read === "decision" && view === "team") return Response.json(teamDecision(searchParams));
  return Response.json({ error: "not_found" }, { status: 404 });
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
    sources,
    lines: [...briefLines],
    blank: false,
    offSystem: false,
    origins: [...origins],
    answered: 17,
    resolved: 13,
    covered: true,
    refusal: null,
    conflict: null,
    conflicted: false,
    reads: [],
    legacyReads: [],
    writes: [],
    refused: new Set(),
  };
  const answer = engine(state);
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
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
  cleanup.defer(() => server.close());
  const browser = await chromium.launch();
  cleanup.defer(() => browser.close());
  const page = await browser.newPage({
    viewport: { width, height: width === 390 ? 844 : 900 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  cleanup.defer(() => page.unrouteAll({ behavior: "ignoreErrors" }));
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

const list = "/relationships?view=ref&mode=live";
const teamList = "/relationships?view=team&mode=live";
const hrefOf = ({ party, kind }: SourceRow) =>
  `${relationshipsHref({ kind: "party", id: party.id, context: kind }, "ref")}&mode=live`;

const visible = (locator: Locator) => locator.filter({ visible: true });
const main = (page: Page) => page.getByRole("main");
const control = (scope: Page | Locator, name: string | RegExp) =>
  visible(scope.getByRole("button", { name }).or(scope.getByRole("link", { name })));
const sourceLink = (page: Page, n: number) => control(page, new RegExp(`Example Source ${padded(n)}`)).first();
const tab = (page: Page, name: string) => page.getByRole("tab", { name, exact: true });
const search = (page: Page) =>
  visible(page.getByRole("searchbox").or(page.getByRole("textbox", { name: /find|search/i }))).first();
const dialogs = (page: Page) => visible(page.getByRole("dialog"));
const evidenceButton = (page: Page) => page.getByRole("button", { name: sourceFact.text }).first();
const retry = (scope: Page | Locator) => scope.getByRole("button", { name: /^(retry|try again)$/i });
const text = (page: Page, value: string | RegExp) => visible(main(page).getByText(value)).first();
const attributeOrigins = (page: Page) => control(page, /attribute origins/i).first();
const afterCall = (page: Page) =>
  control(main(page), /\bafter (the|this|your) call\b|^(record|log)\b.*\b(call|said|answer|outcome)\b/i).first();
const systemSwitch = (page: Page) => {
  const name = /\b(off|on) the system\b|\boff[- ]system\b/i;
  return visible(
    main(page)
      .getByRole("button", { name })
      .or(main(page).getByRole("switch", { name }))
      .or(main(page).getByRole("checkbox", { name })),
  ).first();
};

const chips = { thanked: /\bthanked\b/i, interested: /(?<!\bnot )\binterested\b/i, not_now: /\bnot now\b/i } as const;
const originAnswers = {
  referred: /\breferred\b/i,
  direct: /\bdirect(ly)?\b/i,
  unknown: /\bunknown\b|\bdon['’]t know\b/i,
} as const;

const lastRead = (state: EngineState, name: string) =>
  state.reads.findLast(({ pathname }) => pathname === `${relationships}${name}`);
const lastCoverage = (state: EngineState) =>
  state.reads.findLast(({ searchParams }) => searchParams.get("mode") === "coverage")?.searchParams;

async function openSource(app: App, row: SourceRow = firstSource) {
  await app.open(hrefOf(row));
  await expect(text(app.page, headline)).toBeVisible();
}

/** Whether these words give this number for this thing, with the number on either side. */
function says(words: string, count: number, thing: string) {
  const number = `\\b(${count}${["|zero|no", "|one", "|two", "|three"][count] ?? ""})\\b`;
  const between = "[^\\w]+([a-z'’]+[^\\w]+){0,4}?";
  return new RegExp(`${number}${between}(${thing})|\\b(${thing})\\w*${between}${number}`, "i").test(words);
}
/** What a scope reads out, without the structure around it. */
const wordsOf = async (scope: Locator) => (await scope.ariaSnapshot()).replaceAll(/\[[^\]]*\]/g, "");
const shows = (scope: Locator, count: number, thing: string) =>
  settles(async () => {
    const words = await wordsOf(scope);
    assert.ok(says(words, count, thing), `${count} ${thing} in: ${words}`);
  }, WAIT);

/** The outermost section that holds the source's headline: the account without the list beside it. */
const account = (page: Page) =>
  main(page).locator("section, article, [role=region]").filter({ hasText: headline }).first();

/** The open sheet, or the page when nothing is open over it. */
async function top(page: Page) {
  const open = dialogs(page);
  return (await open.count()) ? open.last() : main(page);
}
const choice = (scope: Locator, name: RegExp) =>
  visible(scope.getByRole("radio", { name }).or(scope.getByRole("button", { name }))).first();
const submit = (scope: Locator) =>
  visible(scope.getByRole("button", { name: /^(save|record|send|log|confirm|done|yes)\b/i }));
const isChosen = (target: Locator) =>
  target.evaluate(
    (element) =>
      element.matches(":checked") ||
      ["aria-pressed", "aria-checked", "aria-selected"].some((name) => element.getAttribute(name) === "true"),
  );

/** Shows a choice that may sit on the page or in a sheet behind its own button. */
async function reveal(page: Page, name: RegExp, opener: Locator) {
  await expect(
    choice(await top(page), name)
      .or(opener)
      .first(),
  ).toBeVisible();
  if (!(await choice(await top(page), name).count())) await opener.click();
  await settles(async () => assert.ok(await choice(await top(page), name).isVisible()), WAIT);
  return choice(await top(page), name);
}

/** Saves what was chosen: either the choice did, or its form's own button does. */
async function finish({ page, state }: App, chosen: Locator, sent: number) {
  const next = await settles(async () => {
    if (state.writes.length > sent) return "saved";
    const scope = await top(page);
    assert.ok(!(await chosen.count()) || (await isChosen(chosen)), "the choice is not made yet");
    assert.ok(await submit(scope).last().isEnabled(), "the form cannot be saved yet");
    return "ready";
  }, WAIT);
  if (next === "ready")
    await submit(await top(page))
      .last()
      .click();
  await expect.poll(() => state.writes.length).toBe(sent + 1);
}

async function choose(app: App, name: RegExp, opener: Locator) {
  const sent = app.state.writes.length;
  const chosen = await reveal(app.page, name, opener);
  await expect(chosen).toBeEnabled();
  await chosen.press("Space");
  await finish(app, chosen, sent);
  return chosen;
}

/** Marks a vendor off the system or back on it, through a confirmation if the page asks for one. */
async function switchSystem({ page, state }: App) {
  const sent = state.writes.length;
  await expect(systemSwitch(page)).toBeEnabled();
  await systemSwitch(page).press("Space");
  await settles(async () => assert.ok(state.writes.length > sent || (await dialogs(page).count())), WAIT);
  if (state.writes.length === sent)
    await visible(
      dialogs(page)
        .last()
        .getByRole("button", { name: /^(save|record|confirm|mark|put|yes)\b/i }),
    )
      .last()
      .click();
  await expect.poll(() => state.writes.length).toBe(sent + 1);
  await expect(dialogs(page)).toHaveCount(0);
}

function sentBody(state: EngineState, command: string) {
  const write = state.writes.at(-1);
  assert.equal(write?.command, command);
  assert.ok(write.body && typeof write.body === "object" && "idempotency_key" in write.body);
  const { idempotency_key, ...sent } = write.body;
  assert.match(String(idempotency_key), /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  return sent;
}

/** The control is off, or its sheet opens for reading with every save off. */
async function saveIsOff({ page }: App, name: RegExp, opener: Locator) {
  await expect(choice(main(page), name).or(opener).first()).toBeVisible();
  if (!(await choice(main(page), name).count())) {
    if (await opener.isDisabled()) return;
    await opener.click();
    await expect(dialogs(page).last()).toBeVisible();
  }
  const scope = await top(page);
  await expect(choice(scope, name)).toBeVisible();
  if (await choice(scope, name).isEnabled()) {
    await choice(scope, name).press("Space");
    await expect(submit(scope).last()).toBeVisible();
  }
  for (const button of await submit(scope).all()) await expect(button).toBeDisabled();
  if (await dialogs(page).count()) await page.keyboard.press("Escape");
  await expect(dialogs(page)).toHaveCount(0);
}

const coverageMode = (page: Page) => {
  const name = /^coverage\b/i;
  return visible(page.getByRole("tab", { name }).or(page.getByRole("radio", { name })))
    .or(control(page, name))
    .first();
};
async function openCoverage(app: App) {
  await app.open(teamList);
  await expect(control(app.page, /Example Deal 01/).first()).toBeVisible();
  await coverageMode(app.page).click();
}
const lostLink = (page: Page) => control(main(page), new RegExp(lastLost.deal.name)).first();
const whoElse = (page: Page) => control(main(page), /^who else\?/i).first();
/** One firm to leave out, from its own button or from **Who else?**. */
const leaveOut = (page: Page, name: string) =>
  visible(
    page.getByRole("button", { name: new RegExp(`(leave out|exclude|remove).*${name}`, "i") }).or(
      page.getByRole("checkbox", {
        name: new RegExp(`^((leave out|exclude|remove|everyone at|everyone from|all of) )*${name}`, "i"),
      }),
    ),
  ).last();
const restore = (page: Page) => control(page, /^(restore|bring back|put back|include|undo)\b/i);

async function revealLeaveOut(page: Page) {
  await expect(leaveOut(page, onlyFirm.name).or(whoElse(page)).first()).toBeVisible();
  if (!(await leaveOut(page, onlyFirm.name).count())) await whoElse(page).click();
  await expect(leaveOut(page, onlyFirm.name)).toBeVisible();
  return leaveOut(page, onlyFirm.name);
}
async function excludeFirm({ page, state }: App) {
  await (await revealLeaveOut(page)).press("Space");
  await expect.poll(() => lastCoverage(state)?.getAll("exclude_firms")).toEqual([onlyFirm.id]);
  if (await dialogs(page).count()) await escapeTo(page, whoElse(page));
  await expect(lostLink(page)).toBeVisible();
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

async function reach(page: Page, target: Locator) {
  await tabTo(page, target);
  await focusShows(page, target);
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
async function touchableSheet(page: Page) {
  const sheet = dialogs(page).last();
  await expect(sheet).toBeVisible();
  await animationsSettled(page);
  for (const role of ["button", "radio", "checkbox"] as const)
    for (const target of await visible(sheet.getByRole(role)).all()) await touchable(target);
}

async function escapeTo(page: Page, opener: Locator) {
  await page.keyboard.press("Escape");
  await expect(dialogs(page)).toHaveCount(0);
  // A dialog's close event comes a task later, and its handler may move focus.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(opener).toBeFocused();
}

async function openEvidence({ page, width }: App) {
  await evidenceButton(page).click();
  await expect(visible(page.getByText(evidenceSentence)).first()).toBeVisible();
  await expect(dialogs(page)).toHaveCount(width === 1440 ? 0 : 1);
}
async function openOrigins(page: Page) {
  await attributeOrigins(page).click();
  const sheet = dialogs(page).last();
  await expect(sheet).toBeVisible();
  await expect(visible(sheet.getByText(/Example Origin Deal/)).first()).toBeVisible();
  return sheet;
}

matrix("Overflow: the page, every pane and every sheet fit", async (app) => {
  const { page } = app;
  await app.open(list);
  await expect(sourceLink(page, 5)).toBeVisible();
  await fits(page);
  await openOrigins(page);
  await fits(page);
  await openSource(app, source(5));
  await fits(page);
  await openEvidence(app);
  await fits(page);
  if (app.width !== 1440) await escapeTo(page, evidenceButton(page));
  await reveal(page, chips.thanked, afterCall(page));
  await fits(page);
  await openCoverage(app);
  await revealLeaveOut(page);
  await fits(page);
  if (await dialogs(page).count()) await escapeTo(page, whoElse(page));
  await excludeFirm(app);
  await fits(page);
});

matrix("Keyboard: tabs, rows, chips and sheets are reachable and show focus", async (app) => {
  const { page, state } = app;
  await app.open(list);
  await expect(sourceLink(page, 1)).toBeVisible();
  await expect(tab(page, "Referrals")).toHaveAttribute("aria-selected", "true");
  await reach(page, tab(page, "Referrals"));
  await page.keyboard.press("ArrowLeft");
  await expect(tab(page, "Introductions")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(tab(page, "Referrals")).toBeFocused();

  await app.open(list);
  await expect(sourceLink(page, 1)).toBeVisible();
  await reach(page, search(page));
  await reach(page, attributeOrigins(page));
  await page.keyboard.press("Enter");
  const sheet = dialogs(page).last();
  await expect(sheet).toBeVisible();
  await expect.poll(() => sheet.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await expect(visible(sheet.getByText(/Example Origin Deal/)).first()).toBeVisible();
  await reach(page, control(sheet, /\b(skip|later|next)\b/i).first());
  await escapeTo(page, attributeOrigins(page));

  await reach(page, sourceLink(page, 2));
  await page.keyboard.press("Enter");
  await expect(text(page, headline)).toBeVisible();
  await reach(page, evidenceButton(page));
  await page.keyboard.press("Enter");
  await expect(visible(page.getByText(evidenceSentence)).first()).toBeVisible();
  if (app.width !== 1440) await escapeTo(page, evidenceButton(page));
  await reach(page, systemSwitch(page));
  await reveal(page, chips.thanked, afterCall(page));
  await reach(page, choice(await top(page), chips.thanked));

  await openCoverage(app);
  await reach(page, await revealLeaveOut(page));
  await page.keyboard.press("Space");
  await expect.poll(() => lastCoverage(state)?.getAll("exclude_firms")).toEqual([onlyFirm.id]);
  if (await dialogs(page).count()) await escapeTo(page, whoElse(page));
  await reach(page, lostLink(page));
  await page.keyboard.press("Enter");
  await expect(text(page, seatHeadline)).toBeVisible();
  assert.deepEqual(state.writes, []);
});

matrix("Escape closes only the top sheet and returns focus to its opener", async (app) => {
  const { page, state } = app;
  await app.open(list);
  await expect(sourceLink(page, 1)).toBeVisible();
  await openOrigins(page);
  await escapeTo(page, attributeOrigins(page));
  await openSource(app);
  const address = page.url();
  if (app.width !== 1440) {
    await openEvidence(app);
    await escapeTo(page, evidenceButton(page));
  }
  await expect(text(page, headline)).toBeVisible();
  assert.equal(page.url(), address);
  assert.deepEqual(state.writes, []);
});

/** Goes somewhere from this control and notes where it stood. Returns the check that Back put it there again. */
async function leaveFrom(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  await target.focus();
  const before = await target.boundingBox();
  await page.keyboard.press("Enter");
  return async () => {
    await expect(target).toBeFocused();
    await settles(async () => {
      const after = await target.boundingBox();
      assert.ok(before && after && Math.abs(after.y - before.y) <= 4, `${before?.y} became ${after?.y}`);
    }, WAIT);
  };
}

matrix("Back restores the source, search, scroll and focus", async (app) => {
  const { page, state } = app;
  await app.open(list);
  await search(page).fill("Example Source");
  await expect.poll(() => lastRead(state, "book")?.searchParams.get("q")).toBe("Example Source");
  await expect(sourceLink(page, 31)).toBeVisible();
  const isBack = await leaveFrom(page, sourceLink(page, 31));
  await expect(text(page, headline)).toBeVisible();
  await expect(page).toHaveURL((url) => url.href.includes(id(131)));
  const subject = page.url();

  await tab(page, "Introductions").click();
  await expect.poll(() => lastRead(state, "book")?.searchParams.get("view")).toBe("intro");
  await expect(page.getByText(headline)).toBeHidden();
  await page.goBack();
  await expect(text(page, headline)).toBeVisible();
  assert.equal(page.url(), subject);

  await page.goBack();
  await expect(page).toHaveURL((url) => !url.href.includes(id(131)));
  await expect(search(page)).toHaveValue("Example Source");
  assert.equal(
    state.reads.findLast(({ searchParams }) => searchParams.get("mode") === "sources")?.searchParams.get("q"),
    "Example Source",
  );
  await isBack();
});

matrix("Back from a seat restores Coverage, the firm left out, scroll and focus", async (app) => {
  const { page, state } = app;
  await openCoverage(app);
  await excludeFirm(app);
  const isBack = await leaveFrom(page, lostLink(page));
  await expect(text(page, seatHeadline)).toBeVisible();
  await expect(page).toHaveURL((url) => url.href.includes(lastLost.deal.id));
  const reads = state.reads.length;
  await page.goBack();
  await expect(lostLink(page)).toBeVisible();
  await expect(page.getByText(seatHeadline)).toBeHidden();
  await shows(main(page), 3, "los[te]");
  for (const { searchParams } of state.reads.slice(reads))
    if (searchParams.get("mode") === "coverage")
      assert.deepEqual(searchParams.getAll("exclude_firms"), [onlyFirm.id], "nobody returns by going back");
  await isBack();
  assert.deepEqual(state.writes, []);
});

matrix(
  "Targets: primary actions are at least 44 × 44 px",
  async (app) => {
    const { page } = app;
    await app.open(list);
    await expect(sourceLink(page, 1)).toBeVisible();
    for (const name of ["Deal team", "Introductions", "Referrals"]) await touchable(tab(page, name));
    for (const target of [search(page), sourceLink(page, 1), attributeOrigins(page)]) await touchable(target);
    await openOrigins(page);
    await touchableSheet(page);
    await openSource(app);
    for (const target of [evidenceButton(page), systemSwitch(page)]) await touchable(target);
    for (const name of Object.values(chips)) await touchable(await reveal(page, name, afterCall(page)));
    if (await dialogs(page).count()) await touchableSheet(page);
    await openCoverage(app);
    await touchable(coverageMode(page));
    await touchable(await revealLeaveOut(page));
    if (await dialogs(page).count()) await escapeTo(page, whoElse(page));
    await excludeFirm(app);
    await touchable(lostLink(page));
    await touchable(restore(page).first());
  },
  [390],
);

/** Narrows the list by a menu, or by a button behind **Filter**. */
async function narrow(page: Page, name: RegExp, option: RegExp) {
  const menu = visible(page.getByRole("combobox", { name })).first();
  const chip = visible(
    page.getByRole("button", { name: option }).or(page.getByRole("radio", { name: option })),
  ).first();
  const filter = visible(page.getByRole("button", { name: /^filters?\b/i })).first();
  await expect(menu.or(chip).or(filter).first()).toBeVisible();
  if (!((await menu.count()) || (await chip.count()))) await filter.click();
  await expect(menu.or(chip).first()).toBeVisible();
  if (!(await menu.count())) return chip.click();
  const label = await menu.locator("option", { hasText: option }).first().textContent();
  await menu.selectOption({ label: label ?? "" });
}

matrix("Sources: exact totals, search, filters and one sentence each", async (app) => {
  const { page, state } = app;
  await app.open(list);
  await expect(sourceLink(page, 1)).toBeVisible();
  await expect(sourceLink(page, 40)).toBeAttached();
  await expect(text(page, firstSource.sentence)).toBeVisible();
  for (const count of [/\b30\b/, /\b10\b/]) await expect(text(page, count)).toBeVisible();
  const query = lastRead(state, "book")?.searchParams;
  assert.deepEqual([query?.get("view"), query?.get("mode")], ["ref", "sources"]);

  await narrow(page, /owner|partner|held/i, /^\s*dell('s)?\b/i);
  await expect.poll(() => lastRead(state, "book")?.searchParams.get("owner")).toBe("dell");
  await expect(sourceLink(page, 1)).toHaveCount(0);
  await narrow(page, /kind|type|role/i, /^\s*vendors?\b/i);
  await expect.poll(() => lastRead(state, "book")?.searchParams.get("kind")).toBe("vendor");
  await expect(sourceLink(page, 4)).toHaveCount(0);
  await search(page).fill("Example Source 06");
  await expect.poll(() => lastRead(state, "book")?.searchParams.get("q")).toBe("Example Source 06");
  await expect(sourceLink(page, 2)).toHaveCount(0);

  await sourceLink(page, 6).click();
  await expect(text(page, headline)).toBeVisible();
  const decided = lastRead(state, "decision")?.searchParams;
  assert.deepEqual(
    [decided?.get("view"), decided?.get("node"), decided?.get("context")],
    ["ref", `party:${id(106)}`, "vendor"],
  );
  assert.deepEqual(state.writes, []);
});

matrix("Account: offered, chosen and referred stay three counts, never a balance", async (app) => {
  const { page, state } = app;
  await openSource(app);
  await expect(text(page, lastContact)).toBeVisible();
  const { offered, chosen, referred, to_confirm } = firstCounts;
  await shows(account(page), offered, "offer");
  await shows(account(page), chosen, "chos|choice");
  await shows(account(page), referred, "referr|originat|sent");
  await shows(account(page), to_confirm, "confirm");
  const words = await wordsOf(account(page));
  assert.doesNotMatch(words, /\d\s*%|\bpercent\b|\bbalance\b|\bowed?s?\b|\bquiet\b/i);
  assert.doesNotMatch(words, new RegExp(`\\b${offered + chosen + referred}\\b`), "the counts never add up");

  await openEvidence(app);
  assert.equal(decodeURIComponent(state.reads.at(-1)?.pathname ?? ""), `${relationships}evidence/${sourceFact.id}`);
});

matrix("Strip: 24 months read in words, from the first to this one", async (app) => {
  const { page } = app;
  await openSource(app);
  const inWords = async () => {
    const words = await wordsOf(main(page));
    for (const summary of markedSummaries) assert.ok(words.includes(summary), `${summary} is read out`);
  };
  // The words may sit behind a button of their own.
  const disclosure = visible(main(page).locator("summary, button")).filter({
    hasText: /\b(words|text|table|list|months?)\b/i,
  });
  const readOut = await inWords().then(
    () => true,
    () => false,
  );
  if (!readOut && (await disclosure.count())) await disclosure.first().click();
  await settles(inWords, WAIT);
});

matrix("Lineage: a chain that returns to its source stops and links back", async (app) => {
  const { page, state } = app;
  await openSource(app);
  const { first, second, third } = lineageDeals;
  for (const { name } of [first, second, third]) await expect(text(page, new RegExp(name))).toBeVisible();
  for (const { name } of [clientX, clientY]) await expect(text(page, new RegExp(name))).toBeVisible();
  await shows(account(page), 3, "deals?|credit");

  const chain = main(page).locator("*").filter({ hasText: first.name }).filter({ hasText: third.name }).last();
  const back = control(chain, new RegExp(firstSource.party.name)).last();
  await expect(back).toBeVisible();
  await back.click();
  await expect(text(page, headline)).toBeVisible();
  await expect(page).toHaveURL((url) => url.href.includes(firstSource.party.id));
  await expect(visible(main(page).getByText(new RegExp(third.name)))).toHaveCount(1);
  assert.equal(lastRead(state, "decision")?.searchParams.get("node"), `party:${firstSource.party.id}`);
  assert.deepEqual(state.writes, []);
});

for (const { label, outcome } of [...thankLine.chips, ...replyLine.chips])
  matrix(`Brief: “${label}” is saved once, on its own, and its line goes`, async (app) => {
    const { page, state } = app;
    await openSource(app);
    for (const line of briefLines) await expect(text(page, line.text)).toBeVisible();
    await reveal(page, chips[outcome.kind], afterCall(page));
    assert.deepEqual(state.writes, [], "leaving the call blank saves nothing");

    await choose(app, chips[outcome.kind], afterCall(page));
    assert.deepEqual(sentBody(state, "outcome"), {
      party_id: firstSource.party.id,
      happened_on: today,
      ...outcome,
      version: versionOf("a"),
    });
    const [said, left] = outcome.kind === "thanked" ? [thankLine, replyLine] : [replyLine, thankLine];
    await expect(visible(page.getByText(said.text))).toHaveCount(0);
    if (await dialogs(page).count()) await page.keyboard.press("Escape");
    await expect(text(page, left.text)).toBeVisible();
    await expect(text(page, checkInLine.text)).toBeVisible();
    assert.equal(state.writes.length, 1);
  });

const lastContactWording = /\blast (shared |recorded )?contact\b|\bno (shared )?contact on record\b/i;

matrix("Off the system replaces the last contact, and can be undone", async (app) => {
  const { page, state } = app;
  const command = { party_id: firstSource.party.id, version: versionOf("a") };
  await openSource(app);
  await expect(text(page, lastContact)).toBeVisible();
  await switchSystem(app);
  assert.deepEqual(sentBody(state, "off-system"), { ...command, off_system: true });
  await expect(visible(account(page).getByText(/off the system/i)).first()).toBeVisible();
  await settles(async () => assert.doesNotMatch(await wordsOf(account(page)), lastContactWording), WAIT);

  await switchSystem(app);
  assert.deepEqual(sentBody(state, "off-system"), { ...command, off_system: false });
  await expect(text(page, lastContact)).toBeVisible();
  assert.equal(state.writes.length, 2);
});

matrix("A client who sends practices has no off-system switch", async (app) => {
  const { page, state } = app;
  await openSource(app, source(4));
  await expect(text(page, thankLine.text)).toBeVisible();
  await expect(systemSwitch(page)).toHaveCount(0);
  assert.equal(lastRead(state, "decision")?.searchParams.get("context"), "client");
});

matrix("Attribute origins: skipping answers nothing, and the deal returns", async (app) => {
  const { page, state } = app;
  const [first, second] = origins;
  await app.open(list);
  await expect(sourceLink(page, 1)).toBeVisible();
  const sheet = await openOrigins(page);
  for (const { name } of [first.deal, first.client ?? first.deal])
    await expect(visible(sheet.getByText(new RegExp(name))).first()).toBeVisible();
  await expect(sheet.getByText(new RegExp(second.deal.name))).toHaveCount(0);
  await control(sheet, /\b(skip|later|next)\b/i)
    .first()
    .click();
  await expect(visible(sheet.getByText(new RegExp(second.deal.name))).first()).toBeVisible();
  assert.equal(lastRead(state, "review")?.searchParams.get("cursor"), first.deal.id);
  await escapeTo(page, attributeOrigins(page));

  await openOrigins(page);
  await expect(visible(dialogs(page).last().getByText(new RegExp(first.deal.name))).first()).toBeVisible();
  assert.deepEqual(state.writes, []);
});

matrix("Attribute origins: Don’t know answers a deal without resolving it", async (app) => {
  const { page, state } = app;
  const [first, second] = origins;
  await app.open(list);
  await expect(sourceLink(page, 1)).toBeVisible();
  const sheet = await openOrigins(page);
  await choose(app, originAnswers.unknown, attributeOrigins(page));
  assert.deepEqual(sentBody(state, "deal-origin"), {
    deal_id: first.deal.id,
    kind: "unknown",
    version: first.origin.version,
  });
  await expect(visible(sheet.getByText(new RegExp(second.deal.name))).first()).toBeVisible();
  await expect(visible(sheet.getByText(new RegExp(first.deal.name)))).toHaveCount(0);
  await settles(async () => {
    const words = await wordsOf(sheet);
    assert.match(words, /\b(18|2|two)\b/i, "one more is answered, so two are left");
    assert.ok(!says(words, 14, "resolved"), "an unknown answer resolves nothing");
  }, WAIT);
  assert.equal(state.writes.length, 1);
});

matrix("Attribute origins: a suggested source is confirmed as the referrer", async (app) => {
  const { page, state } = app;
  const [{ deal, origin }] = origins;
  await app.open(list);
  await expect(sourceLink(page, 1)).toBeVisible();
  const sheet = await openOrigins(page);
  const suggested = choice(sheet, new RegExp(avery.name));
  if (!(await suggested.count())) await choice(sheet, originAnswers.referred).press("Space");
  if (await suggested.count()) await suggested.press("Space");
  await settles(async () => assert.ok(state.writes.length || (await submit(sheet).last().isEnabled())), WAIT);
  if (!state.writes.length) await submit(sheet).last().click();
  await expect.poll(() => state.writes.length).toBe(1);
  assert.deepEqual(sentBody(state, "deal-origin"), {
    deal_id: deal.id,
    kind: "referred",
    source_party_id: avery.id,
    version: origin.version,
  });
});

matrix("Coverage: leaving out a firm shows the seats it loses apart from one already empty", async (app) => {
  const { page, state } = app;
  await openCoverage(app);
  await expect(text(page, new RegExp(onlyFirm.name))).toBeVisible();
  await expect(text(page, new RegExp(emptySeat.deal.name))).toBeVisible();
  await expect(lostLink(page)).toHaveCount(0);
  assert.deepEqual(lastCoverage(state)?.getAll("exclude_firms"), []);

  await excludeFirm(app);
  for (const { deal } of lostSeats) await expect(text(page, new RegExp(deal.name))).toBeVisible();
  await expect(text(page, new RegExp(emptySeat.deal.name))).toBeVisible();
  await shows(main(page), 3, "los[te]");
  await shows(main(page), 1, "(already )?empty");
  assert.ok(!says(await wordsOf(main(page)), 4, "los[te]"), "an empty seat is never counted as lost");

  await expect(restore(page).first()).toBeVisible();
  await settles(async () => {
    if (await restore(page).count()) await restore(page).first().click();
    assert.equal(await restore(page).count(), 0);
  }, WAIT);
  await expect(lostLink(page)).toHaveCount(0);
  await expect(text(page, new RegExp(emptySeat.deal.name))).toBeVisible();
  assert.deepEqual(state.writes, []);
});

matrix("Coverage: an affected seat opens its own decision", async (app) => {
  const { page, state } = app;
  await openCoverage(app);
  await excludeFirm(app);
  await lostLink(page).click();
  await expect(text(page, seatHeadline)).toBeVisible();
  await expect(page).toHaveURL((url) => url.href.includes(lastLost.deal.id));
  const decided = state.reads.find(({ pathname }) => pathname === `${relationships}decision`)?.searchParams;
  assert.deepEqual(
    [decided?.get("view"), decided?.get("node"), decided?.get("service")],
    ["team", `deal:${lastLost.deal.id}`, "lender"],
  );
  assert.deepEqual(state.writes, []);
});

matrix("Read-only: search and exclusions work, and nothing is posted", async (app) => {
  const { page, state } = app;
  state.readOnly = true;
  await app.open(list);
  await search(page).fill("Example Source 07");
  await expect.poll(() => lastRead(state, "book")?.searchParams.get("q")).toBe("Example Source 07");
  await expect(sourceLink(page, 2)).toHaveCount(0);
  await saveIsOff(app, originAnswers.direct, attributeOrigins(page));
  await sourceLink(page, 7).click();
  await expect(text(page, headline)).toBeVisible();
  for (const name of Object.values(chips)) await saveIsOff(app, name, afterCall(page));
  await expect(systemSwitch(page)).toBeDisabled();
  await expect(text(page, /read-only/i)).toBeVisible();

  await openCoverage(app);
  await excludeFirm(app);
  assert.deepEqual(state.writes, []);
});

matrix("Failure: a first load that fails offers Retry", async (app) => {
  const { page, state } = app;
  const failure = { status: 503, body: { error: "unavailable" } };
  state.refusal = failure;
  await app.open(list);
  await expect(text(page, /unavailable right now/i)).toBeVisible();
  await expect(retry(page).first()).toBeVisible();
  await expect(sourceLink(page, 1)).toHaveCount(0);
  state.refusal = null;
  await retry(page).first().click();
  await expect(sourceLink(page, 1)).toBeVisible();
  await expect(retry(page)).toHaveCount(0);

  await app.open(teamList);
  await expect(control(page, /Example Deal 01/).first()).toBeVisible();
  state.refusal = failure;
  await coverageMode(page).click();
  await expect(text(page, /unavailable right now/i)).toBeVisible();
  state.refusal = null;
  await retry(page).first().click();
  await expect(text(page, new RegExp(onlyFirm.name))).toBeVisible();
  await expect(retry(page)).toHaveCount(0);
});

matrix("Failure: an Engine without Referrals leaves the earlier page in reach", async (app) => {
  const { page, state } = app;
  state.refusal = { status: 404, body: { error: "view_unavailable" } };
  await app.open(list);
  const earlier = page.getByRole("tab", { name: "Network", exact: true });
  const way = visible(page.locator('main a[href*="view=referrals"], main a[href*="view=map"]')).first();
  await expect(earlier.or(way).first()).toBeVisible();
  if (!(await earlier.count())) await way.click();
  await expect(earlier).toBeVisible();
  await expect.poll(() => state.legacyReads.length).toBeGreaterThan(0);
});

const staleNotice = (page: Page) =>
  visible(
    page.getByText(/stale|out of date|(couldn.t|could not|can.t) (be )?(refresh|update)|may have changed|unavailable/i),
  );
/** A refresh the partner asked for, or coming back to the tab, that the Engine cannot answer. */
async function failToRefresh({ page, state }: App) {
  await expect(staleNotice(page)).toHaveCount(0);
  state.refusal = { status: 503, body: { error: "unavailable" } };
  const reads = state.reads.length;
  const refresh = visible(page.getByRole("button", { name: /refresh/i }));
  if (await refresh.count()) await refresh.first().click();
  else await returnToTab(page);
  await expect.poll(() => state.reads.length).toBeGreaterThan(reads);
  await expect(staleNotice(page).first()).toBeVisible();
}

matrix("Failure: a refresh that fails keeps the answer, marks it stale and stops saves", async (app) => {
  const { page, state } = app;
  await openSource(app);
  await expect(systemSwitch(page)).toBeEnabled();
  await failToRefresh(app);
  await expect(text(page, headline)).toBeVisible();
  await expect(text(page, thankLine.text)).toBeVisible();
  await expect(systemSwitch(page)).toBeDisabled();
  for (const name of Object.values(chips)) await saveIsOff(app, name, afterCall(page));
  state.refusal = null;

  await openCoverage(app);
  await excludeFirm(app);
  await failToRefresh(app);
  await expect(lostLink(page)).toBeVisible();
  assert.deepEqual(state.writes, []);
});

matrix("Failure: a conflict after a call keeps the chip and shows the new fact", async (app) => {
  const { page, state } = app;
  state.conflict = () => {};
  await openSource(app);
  await choose(app, chips.interested, afterCall(page));
  await expect(page.getByText(/changed since you opened it/i).first()).toBeVisible();
  await expect(page.getByText(conflictFact).first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  assert.equal(state.writes.length, 1, "a conflict is the partner's to retry");
  await expect(choice(await top(page), chips.interested)).toBeVisible();
  await expect(visible(page.getByText(replyLine.text)).first()).toBeVisible();
});

matrix("Failure: a conflict in Attribute origins keeps the answer and shows the new fact", async (app) => {
  const { page, state } = app;
  const [first] = origins;
  state.conflict = (state) => {
    state.origins = state.origins.map((item) =>
      item.deal.id === first.deal.id
        ? {
            ...item,
            origin: { ...item.origin, version: versionOf("f") },
            facts: item.facts.map((fact) => ({ ...fact, text: conflictFact })),
          }
        : item,
    );
  };
  await app.open(list);
  await expect(sourceLink(page, 1)).toBeVisible();
  const sheet = await openOrigins(page);
  const chosen = await choose(app, originAnswers.direct, attributeOrigins(page));
  await expect(visible(sheet.getByText(/changed since you opened it/i)).first()).toBeVisible();
  await expect(visible(sheet.getByText(conflictFact)).first()).toBeVisible();
  await expect(chosen).toBeVisible();
  assert.ok(await isChosen(chosen), "the answer is still chosen");
  assert.equal(state.writes.length, 1, "a conflict is the partner's to retry");
});

/** An empty state says so, is not an error and offers one next move. */
async function isEmpty(page: Page, message: Locator) {
  await expect(message).toBeVisible();
  await expect(page.getByText(/unavailable right now|is updating/i)).toHaveCount(0);
  await expect(retry(page)).toHaveCount(0);
  await expect(main(page).getByRole("alert").filter({ hasText: /\S/ })).toHaveCount(0);
  const moves = await message.evaluate((element) => {
    const found = (from: Element) => from.querySelectorAll("a[href], button").length;
    let near: Element | null = element;
    while (near && !found(near) && near.tagName !== "MAIN") near = near.parentElement;
    return near ? found(near) : 0;
  });
  assert.equal(moves, 1);
}

matrix("Empty: no sources is not an error and offers one next move", async (app) => {
  const { page, state } = app;
  state.sources = [];
  await app.open(list);
  await isEmpty(page, text(page, /^(no|nobody|nothing)\b/i));
});

matrix("Empty: Coverage with no open seats is not an error and offers one next move", async (app) => {
  const { page, state } = app;
  state.covered = false;
  await openCoverage(app);
  await isEmpty(page, text(page, /^(no|nobody|nothing|every)\b/i));
  assert.deepEqual(state.writes, []);
});

matrix("Empty: Attribute origins with nothing left says so", async (app) => {
  const { page, state } = app;
  state.origins = [];
  await app.open(list);
  await expect(sourceLink(page, 1)).toBeVisible();
  await attributeOrigins(page).click();
  const sheet = dialogs(page).last();
  await expect(visible(sheet.getByText(/\b(no|nothing|none|every|all)\b/i)).first()).toBeVisible();
  await expect(choice(sheet, originAnswers.direct)).toHaveCount(0);
  await expect(retry(page)).toHaveCount(0);
});

matrix("Empty: a source with nothing on record is not an error", async (app) => {
  const { page, state } = app;
  state.blank = true;
  await openSource(app);
  await expect(retry(page)).toHaveCount(0);
  await expect(main(page).getByRole("alert").filter({ hasText: /\S/ })).toHaveCount(0);
  await expect(visible(page.getByText(new RegExp(lineageDeals.first.name)))).toHaveCount(0);
  await expect(choice(main(page), chips.thanked)).toHaveCount(0);
  assert.deepEqual(state.writes, []);
});

matrix("Legacy links still open the earlier views", async (app) => {
  const { page, state } = app;
  const entry = "11111111-1111-4111-8111-111111111111";
  const build = "node=party%3Ademo-build&mode=live";
  for (const [link, shown] of [
    ["view=list&mode=live", "Demo Coastal Dental"],
    [`${build}&step=${entry}`, stepText],
    [`${build}&activity=${entry}`, noteText],
  ] as const) {
    await app.open(`/relationships?${link}`);
    await expect(visible(page.getByText(shown)).first()).toBeVisible();
    await expect(page.getByRole("tab", { name: "Network", exact: true })).toBeVisible();
  }
  assert.deepEqual(state.legacyReads.at(-1)?.searchParams.get("activity"), entry);
  assert.deepEqual(state.reads, []);
});

matrix("Console: a whole visit logs no errors and stays on this site", async (app) => {
  const { page, state } = app;
  await app.open(list);
  await expect(sourceLink(page, 1)).toBeVisible();
  await openOrigins(page);
  await escapeTo(page, attributeOrigins(page));
  await sourceLink(page, 1).click();
  await expect(text(page, headline)).toBeVisible();
  await openEvidence(app);
  if (app.width !== 1440) await escapeTo(page, evidenceButton(page));
  await choose(app, chips.thanked, afterCall(page));
  await expect(visible(page.getByText(thankLine.text))).toHaveCount(0);
  if (await dialogs(page).count()) await page.keyboard.press("Escape");
  await expect(dialogs(page)).toHaveCount(0);
  await tab(page, "Introductions").click();
  await expect.poll(() => lastRead(state, "book")?.searchParams.get("view")).toBe("intro");
  await tab(page, "Referrals").click();
  await expect.poll(() => lastRead(state, "book")?.searchParams.get("view")).toBe("ref");
  await openCoverage(app);
  await excludeFirm(app);
  await lostLink(page).click();
  await expect(text(page, seatHeadline)).toBeVisible();
  await page.waitForLoadState("networkidle");
  assert.equal(state.writes.length, 1);
});
