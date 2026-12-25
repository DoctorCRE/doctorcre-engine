// The App browser matrix for Relationships, Phase 2 Introductions. Controls are found by role, by wording the Engine
// sends or the drawing fixes, and by the address contract, never by class name, so the page can be built any way that
// passes. An answer can be a radio or a button, and can save at once or from its form's own button.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect as baseExpect } from "@playwright/test";
import type { Locator, Page } from "playwright";
import type { Partner } from "../../shared/directory.ts";
import type { LeadProfileV2 } from "../../shared/lead-management-wire.ts";
import type {
  Action,
  Decision,
  Evidence,
  Fact,
  Named,
  PartySubject,
  RelationshipRefusal,
} from "../../shared/relationships-core-wire.ts";
import type { OriginReviewPage } from "../../shared/relationships-coverage-wire.ts";
import type {
  ActiveAsk,
  ActivePermission,
  AskBasis,
  AskReceipt,
  Connector,
  IntroBody,
  IntroBook,
  IntroBookRow,
  IntroState,
  RouteOption,
} from "../../shared/relationships-intro-wire.ts";
import type { LeadRouteSummary, RecordBody } from "../../shared/relationships-record-wire.ts";
import type { RefBook } from "../../shared/relationships-ref-wire.ts";
import type { Claim, ReviewPage } from "../../shared/relationships-review-wire.ts";
import type { TeamBook } from "../../shared/relationships-team-wire.ts";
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
const versionOf = (digit: string) => digit.repeat(64);
const changed = versionOf("b");

const partnerNames = { joe: "Joe", dell: "Dell" } as const;
const userIds = { joe: id(11), dell: id(12) } as const;
const otherPartner = { joe: "dell", dell: "joe" } as const;

const longName = "Example Consolidated Pediatric and Adolescent Orthodontic Specialists of the Northern Coast";
const stateOf = (n: number): IntroState => (n < 39 ? "way_in" : n === 39 ? "someone_to_ask" : "none");
const target = (n: number): IntroBookRow => ({
  target: { id: id(100 + n), name: `Example Target ${String(n).padStart(2, "0")}${n % 5 ? "" : ` ${longName}`}` },
  kind: n % 4 ? "lead" : "vendor",
  owner: n % 2 ? "joe" : "dell",
  state: stateOf(n),
  sentence: `Row ${n} has a sentence of its own.`,
  firms: { people: 9, known_firms: 7, uncertain: 0 },
});
const targets = Array.from({ length: 40 }, (_, n) => target(n + 1));
const [firstTarget = target(1)] = targets;
const withoutRoute = target(40);

const firstFirm = { id: id(701), name: "Example First Firm" };
const secondFirm = { id: id(702), name: "Example Second Firm" };
const avery = { id: id(711), name: "Example Avery" };
const blake = { id: id(712), name: "Example Blake" };
const casey = { id: id(713), name: "Example Casey" };
const emery = { id: id(714), name: "Example Emery" };
const drew = { id: id(715), name: "Example Drew" };
const firstSentence = ({ name }: Named) => `${name}, would you introduce me to this practice?`;

const headline = "An offer to introduce is open for this practice.";
const reason = "The offer was made two weeks ago.";
const limit = "Only one partner heard this offer.";
const oldOffer = "This offer is 91 days old. Check it still stands.";
const conflictFact = "The other partner recorded something new here.";
const whoAdvises = "Who advises this practice?";
const answerLabel = "Record what Example Avery said";
const permissionLabel = "Update Example Avery's permission";
const evidenceSentence = "Example Avery offered an introduction to this practice by phone.";
const offerFact: Fact = {
  id: `link:${id(801)}`,
  text: "Example Avery offered to introduce us",
  on: "2026-12-10",
  precision: "day",
  trust: "offered",
  partner: "dell",
};
const evidence: Evidence = {
  id: offerFact.id,
  sentence: evidenceSentence,
  on: offerFact.on,
  precision: "day",
  trust: "offered",
  partner: "dell",
  provenance: "Recorded offer",
  disagreement: null,
  corrections: [],
};

const openAsk = (viewer: Partner, assigned_to: Partner, about: Named = firstTarget.target): ActiveAsk => ({
  id: id(901),
  connector: avery,
  target: about,
  basis: "offer",
  requested_by: otherPartner[assigned_to],
  assigned_to,
  asked_on: "2026-12-23",
  next_step_id: id(902),
  can_answer: viewer === assigned_to,
  version: versionOf("d"),
});
const permissionFor = (viewer: Partner, granted_to: Partner): ActivePermission => ({
  id: id(903),
  connector: avery,
  target: firstTarget.target,
  granted_to,
  channel: "call",
  granted_on: "2026-12-24",
  expires_on: "2027-02-22",
  can_end: viewer === granted_to,
  version: versionOf("e"),
});
const claim = (n: number, introduced: string): Claim => ({
  id: id(920 + n),
  activity_id: id(930 + n),
  vendor: avery,
  introduced_party: { id: id(940 + n), name: introduced },
  made_by: "vendor",
  deal: { id: id(950 + n), name: `Example Deal ${n}` },
  quote: `Looping in ${introduced} for a first call.`,
  on: "2026-12-20",
  mailbox_partner: "dell",
  facts: [],
  version: versionOf(String(n)),
});
const claims = [claim(1, "Example Marlow"), claim(2, "Example Rowan")] as const;

const leadId = id(1);
const recordHeadline = "One relationship answer for this lead.";
const leadRoute: LeadRouteSummary = {
  sentence: "Dell can ask Example Avery, who offered to introduce us.",
  limit: "The offer is from September. Check first.",
  connector: avery,
  basis: "recheck",
  partner: "dell",
  routes: 2,
};
const lead: LeadProfileV2 = {
  schema_version: "lead-profile.v2",
  id: leadId,
  candidate_id: null,
  party_id: leadId,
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

type EngineState = {
  viewer: Partner;
  readOnly: boolean;
  targets: IntroBookRow[];
  asks: ActiveAsk[];
  permissions: ActivePermission[];
  claims: Claim[];
  leadRoute: LeadRouteSummary | null;
  /** What every Relationships read answers instead of its data. */
  refusal: { status: number; body: unknown } | null;
  /** The other partner's save lands before ours: what the next command is refused with, and what else it changes. */
  conflict: { refusal: RelationshipRefusal; lands(state: EngineState): void } | null;
  conflicted: boolean;
  reads: URL[];
  legacyReads: URL[];
  writes: { command: string; body: unknown }[];
  refused: Set<string>;
};

function book(state: EngineState, query: URLSearchParams): IntroBook {
  const asked = query.get("q")?.toLowerCase() ?? "";
  const rows = state.targets.filter(
    (row) =>
      row.target.name.toLowerCase().includes(asked) &&
      (!query.has("kind") || row.kind === query.get("kind")) &&
      (!query.has("owner") || row.owner === query.get("owner")),
  );
  const group = (value: IntroState) => {
    const held = rows.filter((row) => row.state === value);
    return held.length ? [{ state: value, count: held.length, rows: held }] : [];
  };
  return {
    view: "intro",
    mode: "targets",
    groups: [...group("way_in"), ...group("someone_to_ask"), ...group("none")],
    total: rows.length,
    next_cursor: null,
  };
}
const noSeats: TeamBook = { view: "team", mode: "seats", groups: [], total: 0, next_cursor: null };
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

/** The other partner holds Avery's offer. The viewer holds everyone else. */
function connectors(state: EngineState): { routes: RouteOption[]; someone_to_ask: Connector[] } {
  const { viewer, asks, permissions } = state;
  const connector = (
    person: Named,
    firms: Named[],
    basis: AskBasis,
    { holder = viewer, facts = [], limit = null }: { holder?: Partner; facts?: Fact[]; limit?: string | null } = {},
  ): Connector => {
    const open = asks.find((ask) => ask.connector.id === person.id) ?? null;
    return {
      connector: person,
      firms,
      facts,
      limit,
      handoff: {
        assigned_to: { user_id: userIds[holder], partner: holder },
        basis,
        party_link_id: basis === "roster" ? null : `${person.id.slice(0, -4)}8${person.id.slice(-3)}`,
        label: `Ask ${holder === viewer ? person.name : partnerNames[holder]}`,
        blocked: open ? `${partnerNames[open.assigned_to]} already has this ask.` : null,
        version: versionOf("c"),
      },
      open_ask: open,
      last_answer: null,
    };
  };
  const route = (offered_to: Partner | null, option: Connector): RouteOption => ({
    ...option,
    kind: "connector",
    offered_to,
    permission: permissions.find((permission) => permission.connector.id === option.connector.id) ?? null,
    first_sentence: firstSentence(option.connector),
  });
  const other = otherPartner[viewer];
  return {
    routes: [
      route(other, connector(avery, [firstFirm], "offer", { holder: other, facts: [offerFact] })),
      route(null, connector(blake, [firstFirm], "acquaintance")),
      route(viewer, connector(casey, [secondFirm], "recheck", { limit: oldOffer })),
      route(null, connector(emery, [], "acquaintance")),
    ],
    someone_to_ask: [connector(drew, [], "roster")],
  };
}

function actionsFor({ viewer, asks, permissions }: EngineState): Action[] {
  const action = (command: Action["command"], label: string): Action => ({ command, label, blocked: null });
  if (asks.some(({ can_answer }) => can_answer)) return [action("ask-response", answerLabel)];
  if (permissions.some(({ can_end }) => can_end)) return [action("name-permission-end", permissionLabel)];
  return asks.length || permissions.length ? [] : [action("ask", `Ask ${partnerNames[otherPartner[viewer]]}`)];
}

function introDecision(state: EngineState, query: URLSearchParams): Decision<IntroBody> {
  const node = query.get("node") ?? "";
  const row = [...targets, withoutRoute].find(({ target }) => node.endsWith(target.id)) ?? firstTarget;
  const people = query.getAll("exclude_people");
  const firms = query.getAll("exclude_firms");
  const { routes, someone_to_ask } = connectors(state);
  const left =
    row.state === "none"
      ? []
      : routes.filter(
          (option) =>
            option.kind === "direct" ||
            !(people.includes(option.connector.id) || option.firms.some((firm) => firms.includes(firm.id))),
        );
  const known = left.flatMap((option) => (option.kind === "connector" ? [option.firms] : []));
  const shared = {
    view: "intro",
    subject: { kind: "party", id: row.target.id, context: row.kind },
    version: state.conflicted ? changed : versionOf("a"),
  } as const;
  const body: IntroBody = {
    target: { ...row.target, firms: [], owner: row.owner },
    firms: {
      people: known.length,
      known_firms: new Set(known.flatMap((firms) => (firms.length === 1 ? firms.map((firm) => firm.id) : []))).size,
      uncertain: known.filter((firms) => firms.length !== 1).length,
    },
    shown: left.slice(0, 3),
    rest: left.slice(3),
    someone_to_ask: row.state === "none" ? [] : someone_to_ask,
    open_asks: state.asks.filter((ask) => ask.target.id === row.target.id),
    permissions: state.permissions.filter((permission) => permission.target.id === row.target.id),
  };
  if (row.state === "none")
    return {
      ...shared,
      headline: whoAdvises,
      reason: "Nobody on record knows them.",
      limit: null,
      facts: [],
      actions: [],
      body,
    };
  return {
    ...shared,
    headline,
    reason: state.conflicted ? conflictFact : reason,
    limit,
    facts: [offerFact],
    actions: actionsFor(state),
    body,
  };
}

function leadDecision({ leadRoute: route }: EngineState): Decision<RecordBody> {
  return {
    view: "intro",
    subject: { kind: "party", id: leadId, context: "lead" },
    headline: recordHeadline,
    reason: route ? "Both partners' mail was checked." : whoAdvises,
    limit: null,
    facts: [],
    actions: [],
    body: { context: "lead", holder: "dell", route, contact: null },
    version: versionOf("a"),
  };
}

function review({ claims }: EngineState, query: URLSearchParams): ReviewPage {
  const after = claims.findIndex(({ id }) => id === query.get("cursor")) + 1;
  const item = claims[after] ?? null;
  return { mode: "claims", item, remaining: claims.length, next_cursor: claims[after + 1] && item ? item.id : null };
}

async function save(state: EngineState, command: string, request: Request): Promise<Response> {
  const body: unknown = await request.json();
  state.writes.push({ command, body });
  if (state.readOnly)
    return Response.json({ error: "read_only_session" } satisfies RelationshipRefusal, { status: 403 });
  if (state.conflict) {
    const { refusal, lands } = state.conflict;
    state.conflict = null;
    state.conflicted = true;
    lands(state);
    return Response.json(refusal, { status: 409 });
  }
  const { viewer } = state;
  if (command === "ask") {
    state.asks = [openAsk(viewer, otherPartner[viewer])];
    return Response.json({ version: changed, ask_id: id(901), next_step_id: id(902) } satisfies AskReceipt);
  }
  if (command.startsWith("ask/")) {
    state.asks = [];
    const named = body !== null && typeof body === "object" && "response" in body && body.response === "use_my_name";
    if (named) state.permissions = [permissionFor(viewer, viewer)];
    return Response.json({ version: changed, ...(named && { permission_id: id(903) }) });
  }
  if (command.startsWith("name-permission/")) state.permissions = [];
  if (command.startsWith("review/")) state.claims = state.claims.filter(({ id }) => command !== `review/${id}`);
  return Response.json({ version: changed });
}

const relationships = "/api/engine/relationships/";
async function relationshipsAnswer(state: EngineState, request: Request, url: URL): Promise<Response> {
  const read = url.pathname.slice(relationships.length);
  if (request.method !== "GET") return save(state, read, request);
  state.reads.push(url);
  if (state.refusal) return Response.json(state.refusal.body, { status: state.refusal.status });
  const { searchParams } = url;
  if (searchParams.get("mode") === "origins") return Response.json(noOrigins);
  if (read === "book" && searchParams.get("view") === "ref") return Response.json(noSources);
  if (read === "book") return Response.json(searchParams.get("view") === "intro" ? book(state, searchParams) : noSeats);
  if (read.startsWith("evidence/")) return Response.json(evidence);
  if (read === "review") return Response.json(review(state, searchParams));
  if (read !== "decision" || searchParams.get("view") !== "intro")
    return Response.json({ error: "not_found" }, { status: 404 });
  return Response.json(
    searchParams.get("form") === "record" ? leadDecision(state) : introDecision(state, searchParams),
  );
}

function engine(state: EngineState) {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const answer = async () => {
      if (url.pathname === "/auth/session")
        return Response.json({
          actor: { slug: state.viewer },
          csrf_token: "synthetic-csrf",
          ...(state.readOnly && { read_only: true }),
        });
      if (url.pathname.startsWith(relationships)) return relationshipsAnswer(state, request, url);
      if (url.pathname === `/api/engine/lead-management/profile/${leadId}`) return Response.json(lead);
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
    viewer: "joe",
    readOnly: false,
    targets,
    asks: [],
    permissions: [],
    claims: [...claims],
    leadRoute,
    refusal: null,
    conflict: null,
    conflicted: false,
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

const list = "/relationships?view=intro&mode=live";
const hrefOf = ({ target, kind }: IntroBookRow) =>
  `${relationshipsHref({ kind: "party", id: target.id, context: kind }, "intro")}&mode=live`;

const visible = (locator: Locator) => locator.filter({ visible: true });
const main = (page: Page) => page.getByRole("main");
const control = (scope: Page | Locator, name: string | RegExp) =>
  visible(scope.getByRole("button", { name }).or(scope.getByRole("link", { name })));
const targetLink = (page: Page, n: number) =>
  control(page, new RegExp(`Example Target ${String(n).padStart(2, "0")}`)).first();
const tab = (page: Page, name: string) => page.getByRole("tab", { name, exact: true });
const search = (page: Page) =>
  visible(page.getByRole("searchbox").or(page.getByRole("textbox", { name: /find|search/i })));
const dialogs = (page: Page) => visible(page.getByRole("dialog"));
const evidenceButton = (page: Page) => page.getByRole("button", { name: offerFact.text }).first();
const retry = (scope: Page | Locator) => scope.getByRole("button", { name: /^(retry|try again)$/i });
const askOther = (page: Page, partner: Partner = "dell") =>
  control(main(page), new RegExp(`^Ask ${partnerNames[partner]}\\b`)).first();
const whoElse = (page: Page) => visible(page.getByRole("button", { name: /^who else\?/i })).first();
const toConfirm = (page: Page) => control(page, /to confirm/i).first();
const answerOpener = (page: Page) =>
  control(main(page), /^(record|add|log|answer)\b.*\b(answer|said|response|reply)\b/i).first();
const permissionOpener = (page: Page) =>
  control(main(page), /^(record|update|manage)\b.*\b(permission|name)\b/i).first();
const text = (page: Page, value: string | RegExp) => visible(main(page).getByText(value)).first();

const answers = {
  will_introduce: /\b(will|can) introduce\b|\bmake the introduction\b/i,
  use_my_name: /\buse (my|their|.+['’]s) name\b/i,
  not_now: /\bnot now\b/i,
  doesnt_know: /\b(does|do)(n['’]t| not) know\b/i,
} as const;
const usedName = /^(use|used|using)\b|^(i|we|record|mark)\b.*\bus(e|ed|ing)\b/i;
const tookBack = /\brevoked?\b|\bwithdr[ae]wn?\b|\b(took|take|taken)\b.*\bback\b/i;
const confirmClaim = /^(confirm|yes)\b/i;
const dismissClaim = /^(dismiss|no\b|not\b)/i;

const lastRead = (state: EngineState, name: string) =>
  state.reads.findLast(({ pathname }) => pathname === `${relationships}${name}`);

async function openTarget(app: App, row: IntroBookRow = firstTarget) {
  await app.open(hrefOf(row));
  await expect(text(app.page, row.state === "none" ? whoAdvises : headline)).toBeVisible();
}

/** The open sheet, or the page when nothing is open over it. */
async function top(page: Page) {
  const open = dialogs(page);
  return (await open.count()) ? open.last() : main(page);
}
const choice = (scope: Locator, name: RegExp) =>
  visible(scope.getByRole("radio", { name }).or(scope.getByRole("button", { name }))).first();
const submit = (scope: Locator) =>
  visible(scope.getByRole("button", { name: /^(save|record|send|ask|hand|request|confirm|add|put|create|yes)\b/i }));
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
  await chosen.press("Space");
  await finish(app, chosen, sent);
}

async function pick(menu: Locator, option: RegExp) {
  const label = await menu.locator("option", { hasText: option }).first().textContent();
  await menu.selectOption({ label: label ?? "" });
}

/** How a connector gave leave to use their name. Returns whether it is still chosen. */
async function chooseCall(page: Page) {
  const scope = await top(page);
  const call = visible(
    scope
      .getByRole("radio", { name: /\b(call|phone)\b/i })
      .or(scope.getByRole("button", { name: /\b(call|phone)\b/i })),
  ).first();
  const menu = visible(scope.getByRole("combobox")).first();
  await expect(call.or(menu).first()).toBeVisible();
  if (await call.count()) {
    await call.press("Space");
    return () => isChosen(call);
  }
  await pick(menu, /call|phone/i);
  const value = await menu.inputValue();
  return async () => (await menu.inputValue()) === value;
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
async function saveIsOff(app: App, opener: Locator, name?: RegExp) {
  const { page } = app;
  const onPage = name && choice(main(page), name);
  await expect(onPage ? onPage.or(opener).first() : opener).toBeVisible();
  if (!(onPage && (await onPage.count()))) {
    if (await opener.isDisabled()) {
      await opener.click({ force: true });
      await expect(dialogs(page)).toHaveCount(0);
      return;
    }
    await opener.click();
    await expect(dialogs(page).last()).toBeVisible();
  }
  const scope = await top(page);
  if (name) {
    await expect(choice(scope, name)).toBeVisible();
    if (await choice(scope, name).isEnabled()) await choice(scope, name).press("Space");
  }
  for (const button of await submit(scope).all()) await expect(button).toBeDisabled();
  if (await dialogs(page).count()) await page.keyboard.press("Escape");
  await expect(dialogs(page)).toHaveCount(0);
}

/** One person or firm to leave out, from its own button or from **Who else?**. */
const leaveOut = (page: Page, name: string) =>
  visible(
    page.getByRole("button", { name: new RegExp(`(leave out|exclude|remove).*${name}`, "i") }).or(
      page.getByRole("checkbox", {
        name: new RegExp(`^((leave out|exclude|remove|everyone at|everyone from|all of) )*${name}`, "i"),
      }),
    ),
  ).last();

async function exclude({ page, state }: App, { id, name }: Named, list: "exclude_people" | "exclude_firms") {
  await whoElse(page).click();
  await leaveOut(page, name).press("Space");
  await expect.poll(() => lastRead(state, "decision")?.searchParams.getAll(list)).toEqual([id]);
  if (await dialogs(page).count()) await escapeTo(page, whoElse(page));
}

const offered = (page: Page, person: Named) => text(page, firstSentence(person));

async function excludeAvery(app: App) {
  await expect(offered(app.page, avery)).toBeVisible();
  await exclude(app, avery, "exclude_people");
  await expect(offered(app.page, avery)).toBeHidden();
  await expect(offered(app.page, blake)).toBeVisible();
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
async function openSheet(page: Page, opener: Locator) {
  await opener.click();
  const sheet = dialogs(page).last();
  await expect(sheet).toBeVisible();
  return sheet;
}

matrix("Overflow: the page, every pane and every sheet fit", async (app) => {
  const { page, state } = app;
  await app.open(list);
  await expect(targetLink(page, 5)).toBeVisible();
  await fits(page);
  await openSheet(page, toConfirm(page));
  await fits(page);
  await openTarget(app, target(5));
  await fits(page);
  await openEvidence(app);
  await fits(page);
  if (app.width !== 1440) await escapeTo(page, evidenceButton(page));
  await openSheet(page, askOther(page));
  await fits(page);
  await escapeTo(page, askOther(page));
  await whoElse(page).click();
  await fits(page);
  state.asks = [openAsk("joe", "joe")];
  await openTarget(app);
  await reveal(page, answers.use_my_name, answerOpener(page));
  await fits(page);
});

matrix("Keyboard: tabs, rows, chips and sheets are reachable and show focus", async (app) => {
  const { page, state } = app;
  await app.open(list);
  await expect(targetLink(page, 1)).toBeVisible();
  await expect(tab(page, "Introductions")).toHaveAttribute("aria-selected", "true");
  await reach(page, tab(page, "Introductions"));
  await page.keyboard.press("ArrowRight");
  await expect(tab(page, "Referrals")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(tab(page, "Introductions")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(tab(page, "Deal team")).toBeFocused();

  await app.open(list);
  await expect(targetLink(page, 1)).toBeVisible();
  await reach(page, search(page));
  await reach(page, targetLink(page, 2));
  await page.keyboard.press("Enter");
  await expect(text(page, headline)).toBeVisible();

  await reach(page, evidenceButton(page));
  await page.keyboard.press("Enter");
  await expect(visible(page.getByText(evidenceSentence)).first()).toBeVisible();
  if (app.width !== 1440) await escapeTo(page, evidenceButton(page));
  await reach(page, whoElse(page));
  await page.keyboard.press("Enter");
  await reach(page, leaveOut(page, avery.name));
  await page.keyboard.press("Space");
  await expect(offered(page, avery)).toBeHidden();

  await openTarget(app);
  await reach(page, askOther(page));
  await page.keyboard.press("Enter");
  const sheet = dialogs(page).last();
  await expect(sheet).toBeVisible();
  await expect.poll(() => sheet.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await reach(page, submit(sheet).last());

  state.asks = [openAsk("joe", "joe")];
  await openTarget(app);
  await reveal(page, answers.will_introduce, answerOpener(page));
  const scope = await top(page);
  const every = new RegExp(
    Object.values(answers)
      .map(({ source }) => source)
      .join("|"),
    "i",
  );
  const chips = visible(scope.getByRole("radio", { name: every }).or(scope.getByRole("button", { name: every })));
  await expect(chips).toHaveCount(4);
  await reach(page, chips.first());
  const radios = await chips.first().evaluate((element) => element.matches("[type=radio], [role=radio]"));
  await page.keyboard.press(radios ? "ArrowDown" : "Tab");
  await expect(chips.nth(1)).toBeFocused();
});

matrix("Escape closes only the top sheet and returns focus to its opener", async (app) => {
  const { page, state } = app;
  await app.open(list);
  await expect(targetLink(page, 1)).toBeVisible();
  await openSheet(page, toConfirm(page));
  await escapeTo(page, toConfirm(page));
  await openTarget(app);
  const address = page.url();
  await openSheet(page, askOther(page));
  await escapeTo(page, askOther(page));
  if (app.width !== 1440) {
    await openEvidence(app);
    await escapeTo(page, evidenceButton(page));
  }
  await expect(text(page, headline)).toBeVisible();
  assert.equal(page.url(), address);
  assert.deepEqual(state.writes, []);
});

matrix("Back restores the subject, filters, exclusions, scroll and focus", async (app) => {
  const { page, state } = app;
  await app.open(list);
  await search(page).fill("Example Target");
  await expect.poll(() => lastRead(state, "book")?.searchParams.get("q")).toBe("Example Target");
  const row = targetLink(page, 31);
  await row.scrollIntoViewIfNeeded();
  await row.focus();
  const before = await row.boundingBox();
  await page.keyboard.press("Enter");
  await expect(text(page, headline)).toBeVisible();
  await expect(page).toHaveURL((url) => url.href.includes(id(131)));
  const subject = page.url();
  await excludeAvery(app);

  await tab(page, "Referrals").click();
  await expect.poll(() => lastRead(state, "book")?.searchParams.get("view")).toBe("ref");
  assert.deepEqual(state.legacyReads, []);
  await expect(page.getByText(headline)).toBeHidden();
  await page.goBack();
  await expect(text(page, headline)).toBeVisible();
  assert.equal(page.url(), subject);
  await expect(offered(page, blake)).toBeVisible();
  await expect(offered(page, avery)).toBeHidden();
  assert.deepEqual(lastRead(state, "decision")?.searchParams.getAll("exclude_people"), [avery.id]);

  // An exclusion may be its own Back step, so go back until the subject is gone.
  await settles(async () => {
    if (page.url().includes(id(131))) await page.goBack();
    assert.ok(!page.url().includes(id(131)));
  }, WAIT);
  await expect(search(page)).toHaveValue("Example Target");
  assert.equal(lastRead(state, "book")?.searchParams.get("q"), "Example Target");
  await expect(row).toBeFocused();
  await settles(async () => {
    const after = await row.boundingBox();
    assert.ok(before && after && Math.abs(after.y - before.y) <= 4, `${before?.y} became ${after?.y}`);
  }, WAIT);
});

matrix(
  "Targets: primary actions are at least 44 × 44 px",
  async (app) => {
    const { page, state } = app;
    await app.open(list);
    await expect(targetLink(page, 1)).toBeVisible();
    for (const name of ["Deal team", "Introductions", "Referrals"]) await touchable(tab(page, name));
    for (const target of [search(page), targetLink(page, 1), toConfirm(page)]) await touchable(target);
    await openSheet(page, toConfirm(page));
    await expect(choice(await top(page), confirmClaim)).toBeVisible();
    await touchableSheet(page);
    await openTarget(app);
    for (const target of [askOther(page), evidenceButton(page), whoElse(page)]) await touchable(target);
    await openSheet(page, askOther(page));
    await touchableSheet(page);
    await escapeTo(page, askOther(page));
    await whoElse(page).click();
    await touchable(leaveOut(page, avery.name));

    state.asks = [openAsk("joe", "joe")];
    await openTarget(app);
    for (const name of Object.values(answers)) await touchable(await reveal(page, name, answerOpener(page)));
    if (await dialogs(page).count()) await touchableSheet(page);
    state.asks = [];
    state.permissions = [permissionFor("joe", "joe")];
    await openTarget(app);
    for (const name of [usedName, tookBack]) await touchable(await reveal(page, name, permissionOpener(page)));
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
  await pick(menu, option);
}

matrix("Targets list: exact counts, search, filters and one sentence each", async (app) => {
  const { page, state } = app;
  await app.open(list);
  await expect(targetLink(page, 1)).toBeVisible();
  await expect(targetLink(page, 40)).toBeAttached();
  await expect(text(page, firstTarget.sentence)).toBeVisible();
  await expect(text(page, /\b38\b/)).toBeVisible();
  const query = lastRead(state, "book")?.searchParams;
  assert.deepEqual([query?.get("view"), query?.get("mode")], ["intro", "targets"]);

  await narrow(page, /owner|partner|held/i, /^\s*dell('s)?\b/i);
  await expect.poll(() => lastRead(state, "book")?.searchParams.get("owner")).toBe("dell");
  await expect(targetLink(page, 1)).toHaveCount(0);
  await narrow(page, /kind|type|role/i, /^\s*vendors?\b/i);
  await expect.poll(() => lastRead(state, "book")?.searchParams.get("kind")).toBe("vendor");
  await expect(targetLink(page, 2)).toHaveCount(0);
  await search(page).fill("Example Target 08");
  await expect.poll(() => lastRead(state, "book")?.searchParams.get("q")).toBe("Example Target 08");
  await expect(targetLink(page, 4)).toHaveCount(0);

  await targetLink(page, 8).click();
  await expect(text(page, headline)).toBeVisible();
  const decided = lastRead(state, "decision")?.searchParams;
  assert.deepEqual(
    [decided?.get("view"), decided?.get("node"), decided?.get("context")],
    ["intro", `party:${id(108)}`, "vendor"],
  );
  assert.deepEqual(state.writes, []);
});

const firmCount = (count: "1|one" | "2|two") => new RegExp(`\\b(${count})\\s+(\\w+\\s+){0,2}firms?\\b`, "i");

matrix("Routes: three options, their firms and limits, then the rest on demand", async (app) => {
  const { page } = app;
  await openTarget(app);
  for (const fact of [reason, limit, oldOffer]) await expect(text(page, fact)).toBeVisible();
  for (const { name } of [avery, blake, casey, firstFirm, secondFirm])
    await expect(text(page, new RegExp(name))).toBeVisible();
  await expect(offered(page, avery)).toBeVisible();
  await expect(text(page, firmCount("2|two"))).toBeVisible();

  await expect(text(page, /someone to ask/i)).toBeVisible();
  await expect(text(page, new RegExp(drew.name))).toBeVisible();

  const fourth = visible(main(page).getByText(new RegExp(emery.name)));
  await expect(fourth).toHaveCount(0);
  await control(main(page), /^(show|see|view)\b.*\b(all|more|other|others|rest|\d+)\b/i)
    .first()
    .click();
  await expect(fourth.first()).toBeVisible();
  await openEvidence(app);
  assert.equal(decodeURIComponent(app.state.reads.at(-1)?.pathname ?? ""), `${relationships}evidence/${offerFact.id}`);
});

matrix("Who else? leaves out a person or a whole firm, and one tap restores", async (app) => {
  const { page, state } = app;
  await openTarget(app);
  await excludeAvery(app);
  await exclude(app, firstFirm, "exclude_firms");
  await expect(offered(page, blake)).toBeHidden();
  await expect(offered(page, casey)).toBeVisible();
  await expect(text(page, firmCount("1|one"))).toBeVisible();
  await expect(text(page, firmCount("2|two"))).toBeHidden();

  const restore = control(page, /^(restore|bring back|put back|include|undo)\b/i);
  await expect(restore.first()).toBeVisible();
  await settles(async () => {
    if (await restore.count()) await restore.first().click();
    assert.equal(await restore.count(), 0);
  }, WAIT);
  await expect(offered(page, avery)).toBeVisible();
  await expect(text(page, firmCount("2|two"))).toBeVisible();
  assert.deepEqual(state.writes, []);
});

for (const viewer of ["joe", "dell"] as const) {
  const holder = otherPartner[viewer];
  matrix(`Ask ${partnerNames[holder]} hands the ask to the partner who holds the offer`, async (app) => {
    const { page, state } = app;
    state.viewer = viewer;
    await openTarget(app);
    const handoff = connectors(state).routes.flatMap((option) =>
      option.kind === "connector" ? [option.handoff] : [],
    )[0];
    const sheet = await openSheet(page, askOther(page, holder));
    assert.deepEqual(state.writes, [], "opening the sheet asks nothing");
    await submit(sheet).last().click();
    await expect.poll(() => state.writes.length).toBe(1);
    assert.deepEqual(sentBody(state, "ask"), {
      connector_party_id: avery.id,
      target_party_id: firstTarget.target.id,
      assigned_to_user_id: userIds[holder],
      basis: "offer",
      party_link_id: handoff?.party_link_id,
      version: handoff?.version,
    });
    await expect(dialogs(page)).toHaveCount(0);
    await settles(async () => {
      const again = askOther(page, holder);
      assert.ok(!(await again.count()) || (await again.isDisabled()), "one ask at a time");
    }, WAIT);
    assert.equal(state.writes.length, 1);
  });
}

for (const response of ["will_introduce", "not_now", "doesnt_know"] as const)
  matrix(`Answer: ${response} is recorded once`, async (app) => {
    const { page, state } = app;
    const ask = openAsk("joe", "joe");
    state.asks = [ask];
    await openTarget(app);
    await choose(app, answers[response], answerOpener(page));
    assert.deepEqual(sentBody(state, `ask/${ask.id}/response`), { response, version: ask.version });
    await expect(dialogs(page)).toHaveCount(0);
    await expect(choice(main(page), answers[response])).toHaveCount(0);
    assert.equal(state.writes.length, 1);
  });

matrix("Answer: leave to use a name records how it was given and can then be used", async (app) => {
  const { page, state } = app;
  const ask = openAsk("joe", "joe");
  state.asks = [ask];
  await openTarget(app);
  const chosen = await reveal(page, answers.use_my_name, answerOpener(page));
  await chosen.press("Space");
  await chooseCall(page);
  await finish(app, chosen, 0);
  const granted = { response: "use_my_name", channel: "call", version: ask.version };
  const sent = sentBody(state, `ask/${ask.id}/response`);
  assert.deepEqual(sent, "expires_on" in sent ? { ...granted, expires_on: "2027-02-22" } : granted);
  await expect(dialogs(page)).toHaveCount(0);
  await reveal(page, usedName, permissionOpener(page));
});

for (const [as, name] of [
  ["used", usedName],
  ["revoked", tookBack],
] as const)
  matrix(`Permission: the partner who was given the name records it ${as}`, async (app) => {
    const { page, state } = app;
    const permission = permissionFor("joe", "joe");
    state.permissions = [permission];
    await openTarget(app);
    await expect(text(page, /\bFeb(ruary)? 2[12]\b/)).toBeVisible();
    await choose(app, name, permissionOpener(page));
    assert.deepEqual(sentBody(state, `name-permission/${permission.id}/end`), { as, version: permission.version });
    await expect(dialogs(page)).toHaveCount(0);
    await expect(choice(main(page), name)).toHaveCount(0);
    assert.equal(state.writes.length, 1);
  });

matrix("Permission: the other partner sees the name and cannot use it", async (app) => {
  const { page, state } = app;
  state.permissions = [permissionFor("joe", "dell")];
  await openTarget(app);
  await expect(text(page, /\bFeb(ruary)? 2[12]\b/)).toBeVisible();
  await expect(text(page, /\bDell\b/)).toBeVisible();
  for (const name of [usedName, tookBack])
    for (const button of await visible(main(page).getByRole("button", { name })).all())
      await expect(button).toBeDisabled();
  assert.deepEqual(state.writes, []);
});

matrix("To confirm: a claim from either mailbox is confirmed or dismissed, one at a time", async (app) => {
  const { page, state } = app;
  const [first, second] = claims;
  await app.open(list);
  await expect(toConfirm(page)).toBeVisible();
  const sheet = await openSheet(page, toConfirm(page));
  for (const fact of [first.quote, first.vendor.name, first.introduced_party.name, "Dell"])
    await expect(visible(sheet.getByText(fact)).first()).toBeVisible();
  await expect(sheet.getByText(second.quote)).toHaveCount(0);
  await choose(app, confirmClaim, toConfirm(page));
  assert.deepEqual(sentBody(state, `review/${first.id}`), { decision: "confirm", version: first.version });

  await expect(visible(sheet.getByText(second.quote)).first()).toBeVisible();
  await expect(sheet.getByText(first.quote)).toHaveCount(0);
  await choose(app, dismissClaim, toConfirm(page));
  assert.deepEqual(sentBody(state, `review/${second.id}`), { decision: "dismiss", version: second.version });
  await expect(page.getByText(second.quote)).toHaveCount(0);
  await expect(visible(page.getByRole("dialog").getByRole("button", { name: confirmClaim }))).toHaveCount(0);
  assert.equal(state.writes.length, 2);
});

matrix("To confirm: skipping a claim decides nothing", async (app) => {
  const { page, state } = app;
  const [first, second] = claims;
  await app.open(list);
  const sheet = await openSheet(page, toConfirm(page));
  await expect(visible(sheet.getByText(first.quote)).first()).toBeVisible();
  await control(sheet, /\b(skip|later|next)\b/i)
    .first()
    .click();
  await expect(visible(sheet.getByText(second.quote)).first()).toBeVisible();
  assert.equal(lastRead(state, "review")?.searchParams.get("cursor"), first.id);
  assert.deepEqual(state.writes, []);
});

matrix("Read-only: search and exclusions work, and nothing is posted", async (app) => {
  const { page, state } = app;
  state.readOnly = true;
  await app.open(list);
  await search(page).fill("Example Target 07");
  await expect.poll(() => lastRead(state, "book")?.searchParams.get("q")).toBe("Example Target 07");
  await expect(targetLink(page, 8)).toHaveCount(0);
  await saveIsOff(app, toConfirm(page), confirmClaim);
  await targetLink(page, 7).click();
  await expect(text(page, headline)).toBeVisible();
  await saveIsOff(app, askOther(page));
  await excludeAvery(app);
  await expect(text(page, /read-only/i)).toBeVisible();

  state.asks = [openAsk("joe", "joe")];
  await openTarget(app);
  await saveIsOff(app, answerOpener(page), answers.not_now);
  state.asks = [];
  state.permissions = [permissionFor("joe", "joe")];
  await openTarget(app);
  await saveIsOff(app, permissionOpener(page), usedName);
  await expect(text(page, /read-only/i)).toBeVisible();
  assert.deepEqual(state.writes, []);
});

matrix("Failure: a first load that fails offers Retry", async (app) => {
  const { page, state } = app;
  state.refusal = { status: 503, body: { error: "unavailable" } };
  await app.open(list);
  await expect(text(page, /unavailable right now/i)).toBeVisible();
  await expect(retry(page).first()).toBeVisible();
  await expect(targetLink(page, 1)).toHaveCount(0);
  state.refusal = null;
  await retry(page).first().click();
  await expect(targetLink(page, 1)).toBeVisible();
  await expect(retry(page)).toHaveCount(0);
});

matrix("Failure: an Engine without Introductions leaves the earlier page in reach", async (app) => {
  const { page, state } = app;
  state.refusal = { status: 404, body: { error: "view_unavailable" } };
  await app.open(list);
  const earlier = page.getByRole("tab", { name: "Network", exact: true });
  const way = visible(page.locator('main a[href*="view=map"]')).first();
  await expect(earlier.or(way).first()).toBeVisible();
  if (!(await earlier.count())) await way.click();
  await expect(earlier).toBeVisible();
  await expect.poll(() => state.legacyReads.length).toBeGreaterThan(0);
});

matrix("Failure: a refresh that fails keeps the answer, marks it stale and stops saves", async (app) => {
  const { page, state } = app;
  await openTarget(app);
  const stale = visible(
    page.getByText(/stale|out of date|(couldn.t|could not|can.t) (be )?(refresh|update)|may have changed|unavailable/i),
  );
  await expect(stale).toHaveCount(0);
  await expect(askOther(page)).toBeEnabled();
  state.refusal = { status: 503, body: { error: "unavailable" } };
  const reads = state.reads.length;
  const refresh = visible(page.getByRole("button", { name: /refresh/i }));
  if (await refresh.count()) await refresh.first().click();
  else await returnToTab(page);
  await expect.poll(() => state.reads.length).toBeGreaterThan(reads);
  await expect(stale.first()).toBeVisible();
  await expect(text(page, headline)).toBeVisible();
  await expect(offered(page, avery)).toBeVisible();
  await saveIsOff(app, askOther(page));
  assert.deepEqual(state.writes, []);
});

matrix("Failure: a conflict keeps the answer being recorded and shows the new fact", async (app) => {
  const { page, state } = app;
  const ask = openAsk("joe", "joe");
  state.asks = [ask];
  state.conflict = {
    refusal: { error: "version_conflict", current_version: versionOf("f") },
    lands: (state) => {
      state.asks = [{ ...ask, version: versionOf("f") }];
    },
  };
  await openTarget(app);
  const chosen = await reveal(page, answers.use_my_name, answerOpener(page));
  await chosen.press("Space");
  const stillCall = await chooseCall(page);
  await finish(app, chosen, 0);
  await expect(page.getByText(/changed since you opened it/i).first()).toBeVisible();
  await expect(page.getByText(conflictFact).first()).toBeVisible();
  await expect(chosen).toBeVisible();
  assert.ok(await isChosen(chosen), "the answer is still chosen");
  assert.ok(await stillCall(), "how it was given is still chosen");
  assert.equal(state.writes.length, 1, "a conflict is the partner's to retry");
});

matrix("Failure: a second ask is refused and shows the ask that came first", async (app) => {
  const { page, state } = app;
  const first = openAsk("joe", "dell", target(2).target);
  state.conflict = {
    refusal: { error: "ask_already_open", ask_id: first.id },
    lands: (state) => {
      state.asks = [first];
    },
  };
  await openTarget(app);
  const sheet = await openSheet(page, askOther(page));
  await submit(sheet).last().click();
  await expect.poll(() => state.writes.length).toBe(1);
  await expect(page.getByText(conflictFact).first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  assert.equal(state.writes.length, 1, "a refused ask is not sent again");
});

matrix("Failure: a permission that has ended is not used and shows the new fact", async (app) => {
  const { page, state } = app;
  state.permissions = [permissionFor("joe", "joe")];
  state.conflict = {
    refusal: { error: "permission_ended" },
    lands: (state) => {
      state.permissions = [];
    },
  };
  await openTarget(app);
  await choose(app, usedName, permissionOpener(page));
  await expect(page.getByText(conflictFact).first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  assert.equal(state.writes.length, 1, "a refused use is not sent again");
});

matrix("Empty: no targets is not an error and offers one next move", async (app) => {
  const { page, state } = app;
  state.targets = [];
  await app.open(list);
  const message = text(page, /^(no|nobody|nothing)\b/i);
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
});

matrix("Empty: a target nobody can reach asks who advises them, and that is not an error", async (app) => {
  const { page, state } = app;
  await openTarget(app, withoutRoute);
  await expect(askOther(page)).toHaveCount(0);
  await expect(retry(page)).toHaveCount(0);
  await expect(main(page).getByRole("alert").filter({ hasText: /\S/ })).toHaveCount(0);
  await expect(visible(main(page).getByText(new RegExp(avery.name)))).toHaveCount(0);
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
  await openSheet(page, toConfirm(page));
  await escapeTo(page, toConfirm(page));
  await targetLink(page, 1).click();
  await expect(text(page, headline)).toBeVisible();
  await openEvidence(app);
  if (app.width !== 1440) await escapeTo(page, evidenceButton(page));
  await submit(await openSheet(page, askOther(page)))
    .last()
    .click();
  await expect(dialogs(page)).toHaveCount(0);
  assert.equal(state.writes.length, 1);
  await tab(page, "Deal team").click();
  await expect.poll(() => lastRead(state, "book")?.searchParams.get("view")).toBe("team");
  await tab(page, "Introductions").click();
  await expect.poll(() => lastRead(state, "book")?.searchParams.get("view")).toBe("intro");
  await tab(page, "Referrals").click();
  await expect.poll(() => lastRead(state, "book")?.searchParams.get("view")).toBe("ref");
  assert.deepEqual(state.legacyReads, []);
  await page.waitForLoadState("networkidle");
});

const recordSection = (page: Page) => page.locator("section, [role=region]").filter({ hasText: recordHeadline }).last();

matrix("The lead record shows its best way in as one line and opens Introductions", async (app) => {
  const { page, state, width } = app;
  await app.open(`/leads/${leadId}?mode=live`);
  await expect(page.getByText(recordHeadline)).toBeVisible();
  const section = recordSection(page);
  await expect(section.getByText(leadRoute.sentence)).toHaveCount(1);
  await expect(section.getByText(leadRoute.sentence)).toBeVisible();
  await expect(section.getByText(leadRoute.limit ?? "")).toBeVisible();

  const map = section.getByRole("link", { name: "Open full map" });
  const href = await map.evaluate((link) => (link instanceof HTMLAnchorElement ? link.href : ""));
  const about: PartySubject = { kind: "party", id: leadId, context: "lead" };
  const expected = new URL(relationshipsHref(about, "intro"), href);
  assert.equal(new URL(href).pathname, expected.pathname);
  for (const [name, value] of expected.searchParams) assert.equal(new URL(href).searchParams.get(name), value, name);

  if (width === 390) await touchable(map);
  await animationsSettled(page);
  for (const pane of [page.locator("html"), section])
    assert.ok(await pane.evaluate(({ scrollWidth, clientWidth }) => scrollWidth <= clientWidth), `${pane} overflows`);
  assert.deepEqual(state.writes, []);
});

matrix("The lead record without a way in asks who advises the practice", async (app) => {
  const { page, state } = app;
  state.leadRoute = null;
  await app.open(`/leads/${leadId}?mode=live`);
  await expect(page.getByText(recordHeadline)).toBeVisible();
  await expect(visible(recordSection(page).getByText(/who advises/i)).first()).toBeVisible();
  await expect(page.getByText(leadRoute.sentence)).toHaveCount(0);
});
