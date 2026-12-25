import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Locator, Page, Route } from "playwright";
import type {
  Action,
  Decision,
  Evidence,
  Exclusions,
  Fact,
  PartySubject,
} from "../../shared/relationships-core-wire.ts";
import type { OriginReviewPage } from "../../shared/relationships-coverage-wire.ts";
import type {
  ActiveAsk,
  ActivePermission,
  Connector,
  FirmSummary,
  IntroBody,
  IntroBook,
  IntroBookRow,
  RouteOption,
} from "../../shared/relationships-intro-wire.ts";
import type { RefBook } from "../../shared/relationships-ref-wire.ts";
import type { ReviewPage } from "../../shared/relationships-review-wire.ts";
import type { TeamBook } from "../../shared/relationships-team-wire.ts";
import { relationshipNetworkFixture } from "../src/ui/js/relationship-network-fixture.ts";
import { addressHref, readTargetAddress } from "../src/ui/relationships/boot-address.ts";
import { earlierQuery, mapView } from "../src/ui/relationships/boot-query.ts";
import { introBookQuery } from "../src/ui/relationships/wire.ts";
import { animationsSettled, chromium, settles } from "./browser-harness.ts";
import { ownedServer } from "./fixture-probe.ts";

const shots = "out/test-artifacts/relationships-intro-view";
await mkdir(shots, { recursive: true });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const party = (n: number, name: string) => ({ id: id(n), name });
const version = (turn: number) => String(turn).padStart(64, "0");
const lending = party(101, "Example Lending");
const harbor = party(102, "Harbor Example Bank");
const pediatrics = party(201, "Example Pediatrics");
const vet = party(202, "Example Vet Group");
const supply = party(203, "Example Dental Supply");
const vision = party(204, "Example Vision");
const avery = party(11, "Avery Example");
const blake = party(12, "Blake Example");
const casey = party(13, "Casey Example");
const drew = party(14, "Drew Example");
const emery = party(15, "Emery Example");
const gale = party(16, "Gale Example");

const linked = (n: number, text: string): Fact => ({
  id: `link:${id(500 + n)}`,
  text,
  on: "2026-11-02",
  precision: "day",
  trust: "offered",
  partner: "dell",
});
const connector = (
  who: Connector["connector"],
  firms: Connector["firms"],
  more: Partial<Connector> = {},
): Connector => ({
  connector: who,
  firms,
  facts: [linked(Number(who.id.slice(-2)), `${who.name} offered to introduce Dell`)],
  limit: null,
  handoff: {
    assigned_to: { user_id: id(2), partner: "dell" },
    basis: "offer",
    party_link_id: id(600),
    label: "Ask Dell",
    blocked: null,
    version: version(1),
  },
  open_ask: null,
  last_answer: null,
  ...more,
});
const basis = (one: Connector, handoff: Partial<Connector["handoff"]>) => ({ ...one.handoff, ...handoff });
const route = (
  one: Connector,
  offered_to: "joe" | "dell" | null,
  permission: ActivePermission | null = null,
): RouteOption & { kind: "connector" } => ({
  ...one,
  kind: "connector",
  offered_to,
  permission,
  first_sentence: `${one.connector.name}, are you still happy to introduce us?`,
});

const openAsk = (more: Partial<ActiveAsk> = {}): ActiveAsk => ({
  id: id(801),
  connector: blake,
  target: pediatrics,
  basis: "acquaintance",
  requested_by: "dell",
  assigned_to: "joe",
  asked_on: "2026-12-20",
  next_step_id: id(802),
  can_answer: true,
  version: version(1),
  ...more,
});
const permission = (n: number, who: typeof drew, can_end: boolean): ActivePermission => ({
  id: id(n),
  connector: who,
  target: pediatrics,
  granted_to: can_end ? "joe" : "dell",
  channel: "call",
  granted_on: "2026-12-24",
  expires_on: "2027-02-22",
  can_end,
  version: version(1),
});

/** A made-up Engine that answers with the shared contract. */
function example(more: IntroBookRow[] = []) {
  const state: { turn: number; claims: number; ask: ActiveAsk; held: ActivePermission | null } = {
    turn: 1,
    claims: 3,
    ask: openAsk(),
    held: null,
  };
  const routes = () => {
    const known = connector(blake, [lending], { open_ask: state.ask, limit: "Blake works with Avery." });
    const older = connector(casey, [harbor], {
      last_answer: { ask_id: id(803), response: "not_now", on: "2026-10-01", partner: "dell" },
    });
    return [
      route(connector(avery, [lending]), "dell"),
      route({ ...known, handoff: basis(known, { basis: "acquaintance", label: "Ask Joe" }) }, null, state.held),
      route(
        {
          ...older,
          handoff: basis(older, { basis: "recheck", blocked: "Dell already has an open step with them." }),
        },
        "dell",
      ),
      route(connector(drew, []), "joe", permission(811, drew, true)),
      route(connector(emery, [lending, harbor]), "dell", permission(812, emery, false)),
    ];
  };
  const toAsk = connector(gale, [harbor]);
  const summary = (options: RouteOption[]): FirmSummary => {
    const people = options.filter((one) => one.kind === "connector");
    const known = people.flatMap(({ firms }) => (firms.length === 1 ? firms : []));
    return {
      people: people.length,
      known_firms: new Set(known.map((firm) => firm.id)).size,
      uncertain: people.filter(({ firms }) => firms.length !== 1).length,
    };
  };
  const none = { people: 0, known_firms: 0, uncertain: 0 };
  const rows = (): IntroBookRow[] => [
    {
      target: pediatrics,
      kind: "lead",
      owner: "joe",
      state: "way_in",
      sentence: "Avery Example offered to introduce Dell.",
      firms: summary(routes()),
    },
    {
      target: vet,
      kind: "client",
      owner: "dell",
      state: "way_in",
      sentence: "Dell already talks with them.",
      firms: none,
    },
    {
      target: supply,
      kind: "vendor",
      owner: null,
      state: "someone_to_ask",
      sentence: "Ask Gale Example if they know them.",
      firms: none,
    },
    { target: vision, kind: "lead", owner: "dell", state: "none", sentence: "Who advises this practice?", firms: none },
    ...more,
  ];
  const book = (search: URLSearchParams): IntroBook => {
    const query = introBookQuery.parse(Object.fromEntries(search));
    const found = rows().filter(
      (one) =>
        (!query.q || one.target.name.toLowerCase().includes(query.q.toLowerCase())) &&
        (!query.kind || one.kind === query.kind) &&
        (!query.owner || one.owner === query.owner),
    );
    const from = Number(query.cursor ?? 0);
    const page = found.slice(from, from + 50);
    return {
      view: "intro",
      mode: "targets",
      groups: (["way_in", "someone_to_ask", "none"] as const).map((group) => ({
        state: group,
        count: found.filter((one) => one.state === group).length,
        rows: page.filter((one) => one.state === group),
      })),
      total: found.length,
      next_cursor: from + 50 < found.length ? String(from + 50) : null,
    };
  };
  const decision = (subject: PartySubject, left: Exclusions): Decision<IntroBody> | null => {
    const row = rows().find((one) => one.target.id === subject.id && one.kind === subject.context);
    if (!row) return null;
    const kept = (one: Connector) =>
      !left.people.includes(one.connector.id) && !one.firms.some((firm) => left.firms.includes(firm.id));
    const direct: RouteOption = {
      kind: "direct",
      partner: "dell",
      facts: [{ ...linked(40, "Dell spoke with them"), id: `contact:${id(540)}`, trust: "observed" }],
      limit: "The last call was brief.",
      first_sentence: "How did the new exam rooms turn out?",
    };
    const open = row.target.id === pediatrics.id;
    const options = open ? routes().filter(kept) : row.target.id === vet.id ? [direct] : [];
    return {
      view: "intro",
      subject,
      headline: options.length ? `Start with the first way in to ${row.target.name}.` : "Nobody can introduce you yet.",
      reason: "The strongest supported conversation comes first.",
      limit: open ? "Two of these people share one firm." : null,
      facts: open
        ? [{ ...linked(60, "An email may have introduced them"), id: `introduction:${id(560)}`, trust: "suggested" }]
        : [],
      actions: [],
      version: version(state.turn),
      body: {
        target: { ...row.target, firms: [], owner: row.owner },
        firms: summary(options),
        shown: options.slice(0, 3),
        rest: options.slice(3),
        someone_to_ask:
          row.target.id === supply.id && kept(toAsk)
            ? [{ ...toAsk, handoff: basis(toAsk, { basis: "roster", label: "Ask Joe", party_link_id: null }) }]
            : [],
        open_asks: open && state.ask.target === pediatrics ? [state.ask] : [],
        permissions: open
          ? [...(state.held ? [state.held] : []), permission(811, drew, true), permission(812, emery, false)]
          : [],
      },
    };
  };
  const corrections: Readonly<Record<string, Action>> = {
    ask: { command: "ask-response", label: "Record the answer", blocked: null },
    permission: { command: "name-permission-end", label: "Record its use", blocked: null },
    introduction: { command: "review", label: "Review this introduction", blocked: null },
  };
  const evidence = (about: string): Evidence => {
    const [kind = ""] = about.split(":");
    const correct = corrections[kind];
    return {
      id: `link:${id(500)}`,
      sentence: `Made-up evidence for one ${kind}.`,
      on: null,
      precision: "unknown",
      trust: "recorded",
      partner: "dell",
      provenance: "Saved by Dell after a call",
      disagreement: null,
      corrections: correct ? [correct] : [],
    };
  };
  const review = (): ReviewPage => ({ mode: "claims", item: null, remaining: state.claims, next_cursor: null });
  return { state, book, decision, evidence, review };
}
type Example = ReturnType<typeof example>;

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

function answer(route: Route, engine: Example) {
  const { pathname, searchParams } = new URL(route.request().url());
  const [, read = "", about = ""] = /\/relationships\/([^/]+)(?:\/(.+))?$/.exec(pathname) ?? [];
  if (searchParams.get("view") === "team") return route.fulfill({ json: noSeats });
  if (searchParams.get("view") === "ref") return route.fulfill({ json: noSources });
  if (searchParams.get("mode") === "origins") return route.fulfill({ json: noOrigins });
  if (read === "book") return route.fulfill({ json: engine.book(searchParams) });
  if (read === "review") return route.fulfill({ json: engine.review() });
  if (read === "evidence") return route.fulfill({ json: engine.evidence(decodeURIComponent(about)) });
  const [, node = ""] = (searchParams.get("node") ?? "").split(":");
  const context = introBookQuery.shape.kind.parse(searchParams.get("context") ?? undefined) ?? "lead";
  const left = { people: searchParams.getAll("exclude_people"), firms: searchParams.getAll("exclude_firms") };
  const decision = engine.decision({ kind: "party", id: node, context }, left);
  return decision
    ? route.fulfill({ json: decision })
    : route.fulfill({ status: 400, json: { error: "context_mismatch" } });
}

type Setup = {
  width?: number;
  theme?: "light" | "dark";
  readOnly?: boolean;
  engine?: Example;
  /** Answers in place of the made-up Engine when it returns true. */
  instead?: (route: Route) => boolean | Promise<boolean>;
  /** A failed read is part of the scenario, and Chromium logs it. */
  failures?: boolean;
};

/** What the page hands to a sheet, printed by a stand-in. The sheets themselves have their own checks. */
const standIn = (name: string) => `export default function StandIn({ about, off, onClose, refresh }) {
  globalThis.sheet = { close: onClose, refresh };
  const { kind = "claims" } = about ?? {};
  const one = about?.connector ?? about?.ask ?? about?.permission;
  return ["${name}", kind, one?.connector?.name, one?.version ?? one?.handoff?.version, off].filter(Boolean).join(" | ");
}`;

/** The page names its two lazy sheets by chunk, in the order it declares them. */
async function standInSheets(page: Page) {
  const sheets = new Map<string, string>();
  await page.route(/\/js\/ui-shared-[^/]+\.js/, async (route) => {
    const name = new URL(route.request().url()).pathname.split("/").at(-1) ?? "";
    const stand = sheets.get(name);
    if (stand) return route.fulfill({ contentType: "text/javascript", body: stand });
    const response = await route.fetch();
    const body = await response.text();
    if (body.includes('"toConfirm"'))
      for (const [index, [, chunk = ""]] of [...body.matchAll(/import\("\.\/(ui-shared-[^"?]+)[^"]*"\)/g)].entries())
        sheets.set(chunk, standIn(index === 0 ? "Handoff" : "Review"));
    return route.fulfill({ response, body });
  });
}

async function open(t: TestContext, address: string, setup: Setup = {}) {
  const { width = 1440, theme = "light", readOnly = false, engine = example(), instead, failures = false } = setup;
  const server = await ownedServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    reducedMotion: "reduce",
    hasTouch: width <= 760,
  });
  await page.addInitScript(
    (chosen) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme: chosen })),
    theme,
  );
  const problems: string[] = [];
  const posts: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !(failures && /Failed to load resource/.test(message.text())))
      problems.push(message.text());
  });
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin !== server.url && url.protocol === "https:") problems.push(`external request ${url.origin}`);
    if (request.method() === "POST" && url.pathname.includes("/relationships/")) posts.push(url.pathname);
  });
  t.after(() => assert.deepEqual(problems, [], "the page is quiet"));
  await page.route("https://**", (route) => route.abort());
  await page.route(/\/(api\/system-work\/session|auth\/session)$/, (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic-session", read_only: readOnly } }),
  );
  await page.route("**/api/v1/business/relationships**", (route) =>
    route.fulfill({ json: relationshipNetworkFixture(new Date().toISOString()) }),
  );
  await page.route("**/api/engine/relationships/**", async (route) => {
    if (!(await instead?.(route))) await answer(route, engine);
  });
  await standInSheets(page);
  await page.goto(`${server.url}/relationships?mode=live&${address}`);
  return { page, engine, posts };
}

const at = (target: typeof pediatrics, context: string) => `view=intro&node=party:${target.id}&context=${context}`;
const onPediatrics = at(pediatrics, "lead");
const headline = (page: Page) => page.locator("#rmapHeadline");
const rail = (page: Page) => page.locator("#rmapRail");
const targetLink = (page: Page, name: RegExp) => rail(page).getByRole("link", { name });
const dialogs = (page: Page) => page.getByRole("dialog");
const counts = (page: Page) => page.locator('[aria-labelledby="rmapWays"] [role="status"].rmap-counts');
const names = (page: Page) => page.locator('[aria-labelledby="rmapWays"] .rmap-candidate h4');
const option = (page: Page, name: string) => page.locator(".rmap-candidate").filter({ hasText: name }).first();
const sheet = (page: Page, text: string) => page.locator("#rmapPanel").getByText(text);
const closeSheet = (page: Page) => page.evaluate("sheet.close()");

async function fits(page: Page) {
  await animationsSettled(page);
  const wide = await page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll(".rmap, .rmap *, .rmap-sheet, .rmap-sheet *")]
      // A chip's 44px touch area reaches past its drawn edge on purpose.
      .filter((node) => !node.matches(".v2-chip, .v2-chip button"))
      .filter((node) => node.checkVisibility() && node.scrollWidth > node.clientWidth && node.clientWidth > 0)
      .filter((node) => getComputedStyle(node).display !== "inline")
      .map((node) => `${node.tagName}.${node.className} ${node.scrollWidth}>${node.clientWidth}`),
  );
  assert.deepEqual(wide, [], "nothing runs past its box");
}

async function touchable(controls: Locator) {
  assert.ok((await controls.count()) > 0, "there is something to touch");
  for (const control of await controls.all()) {
    const box = await control.boundingBox();
    assert.ok(box && box.width >= 44 && box.height >= 44, `${await control.textContent()}: ${JSON.stringify(box)}`);
  }
}

test("Introductions opens on the new page, and dated links keep the earlier one", () => {
  for (const [search, expected] of [
    ["", "team"],
    ["?view=team", "team"],
    ["?view=intro", "intro"],
    [`?${onPediatrics}&q=Example`, "intro"],
    ["?view=intro&node=party:1&step=2", null],
    ["?view=intro&node=party:1&activity=2", null],
    ["?view=ref", "ref"],
    ["?view=referrals", null],
    ["?view=map", null],
    ["?node=party:1", null],
  ] as const)
    assert.equal(mapView(search), expected, search);
  assert.equal(earlierQuery("?view=intro&context=lead&node=party:1"), "view=map&node=party%3A1");
});

test("an address names its target and filters, and refuses a deal", () => {
  const about = { kind: "party", id: pediatrics.id, context: "lead" } as const;
  const href = addressHref("?mode=live", { kind: "record", about }, { q: "a b", kind: "lead", owner: "dell" }, "intro");
  assert.match(href, /mode=live/);
  assert.deepEqual(readTargetAddress(new URL(href, "https://example.test").search), {
    place: { kind: "record", about },
    filters: { q: "a b", kind: "lead", owner: "dell" },
  });
  assert.deepEqual(readTargetAddress(`?view=intro&node=party:${vet.id}`).place, { kind: "role", party: vet.id });
  for (const search of [
    `node=deal:${id(1)}`,
    `node=party:${vet.id}&context=client&deal=${id(1)}&service=lender`,
    `node=party:${vet.id}&context=deal`,
    "node=party:example&context=lead",
  ])
    assert.deepEqual(readTargetAddress(search).place, { kind: "invalid" }, search);
  assert.deepEqual(readTargetAddress("?kind=lender&owner=example").filters, {
    q: undefined,
    kind: undefined,
    owner: undefined,
  });
});

for (const width of [1440, 728, 390])
  for (const theme of ["light", "dark"] as const)
    test(`a partner compares the ways in at ${width}px in ${theme}`, async (t) => {
      const { page, posts } = await open(t, "view=intro", { width, theme });
      const wide = width === 1440;
      const phone = width === 390;
      const capture = (name: string) => page.screenshot({ path: `${shots}/${name}-${width}-${theme}.png` });
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(page.getByRole("tab", { name: "Introductions" })).toHaveAttribute("aria-selected", "true");
      await expect(page.locator("#networkSummary")).toHaveText("4 targets");
      await expect(rail(page).getByRole("heading")).toHaveText(["Way in 2", "Someone to ask 1", "No way in yet 1"]);
      await expect(
        targetLink(page, /Pediatrics Lead · Joe Avery.*5 people across 2 known firms · 2 with firm/),
      ).toBeVisible();
      await expect(rail(page).getByRole("button", { name: "To confirm 3" })).toBeVisible();
      await fits(page);
      if (phone) await touchable(rail(page).locator("a, button"));
      await capture("list");

      const first = targetLink(page, /Pediatrics/);
      await first.focus();
      await page.keyboard.press("Enter");
      await expect(headline(page)).toHaveText("Start with the first way in to Example Pediatrics.");
      if (wide) await expect(first).toBeFocused();
      else await expect(headline(page)).toBeFocused();
      await expect(rail(page)).toHaveCount(wide ? 1 : 0);
      await expect(page.locator("#rmapEvidence")).toHaveCount(wide ? 1 : 0);
      await expect(page.locator(".rmap-subject")).toHaveText("Example PediatricsLeadFirm unknownOwner Joe");
      await expect(counts(page)).toHaveText("5 people across 2 known firms · 2 with firm uncertain");
      await expect(names(page)).toHaveText([
        "Avery Example Example Lending",
        "Blake Example Example Lending",
        "Casey Example Harbor Example Bank",
      ]);
      await expect(option(page, "Avery Example")).toContainText("Offered to introduce us · The offer was to Dell");
      await expect(option(page, "Avery Example")).toContainText(
        "First sentence Avery Example, are you still happy to introduce us?",
      );
      await expect(option(page, "Casey Example")).toContainText("Offered before. Check that it still stands");
      await expect(option(page, "Casey Example")).toContainText("Casey Example said not now");
      await expect(option(page, "Casey Example").getByRole("button", { name: "Ask Dell" })).toBeDisabled();
      await expect(option(page, "Casey Example")).toContainText("Dell already has an open step with them.");
      await expect(page.locator("#rmapDecision .v2-btn--primary")).toHaveText(["Ask Dell"]);
      await fits(page);
      if (phone) await touchable(page.locator("#rmapDecision").locator(".v2-btn, .rmap-fact, .rmap-subject a"));
      await capture("target");

      const still = page.getByRole("region", { name: "Still open" });
      await expect(still).toContainText("Joe can use Drew Example’s name once on a call, through Feb 21, 2027");
      await page.locator("#allRoutes").focus();
      await page.keyboard.press("Enter");
      await expect(names(page)).toHaveCount(5);
      await expect(names(page).nth(3)).toHaveText("Drew Example Firm unknown");
      await expect(names(page).nth(4)).toHaveText(
        "Emery Example Firm uncertain: Example Lending or Harbor Example Bank",
      );
      await expect(still).toHaveCount(0);
      await expect(option(page, "Emery Example")).toContainText("Dell can use Emery Example’s name once");
      await expect(option(page, "Emery Example").getByRole("button", { name: "Update permission" })).toHaveCount(0);
      await fits(page);
      await capture("all");

      for (const [about, kind] of [
        [`fact-${avery.id}-link:${id(511)}`, "link"],
        [`fact-${blake.id}-ask:${id(801)}`, "ask"],
        [`fact-${drew.id}-permission:${id(811)}`, "permission"],
      ]) {
        const fact = page.locator(`[id="${about}"]`);
        await fact.focus();
        await page.keyboard.press("Enter");
        const evidence = wide ? page.getByRole("complementary", { name: "Evidence" }) : dialogs(page);
        await expect(evidence).toContainText(`Made-up evidence for one ${kind}.`);
        await fits(page);
        await capture(`evidence-${kind}`);
        if (wide) continue;
        if (phone) {
          const box = await dialogs(page).boundingBox();
          assert.ok(
            box && box.x === 0 && box.width === 390 && Math.round(box.y + box.height) === 900,
            "a bottom sheet",
          );
          await touchable(dialogs(page).getByRole("button"));
        }
        await page.keyboard.press("Escape");
        await expect(page.locator(".rmap-sheet")).toHaveCount(0);
        await expect(fact).toBeFocused();
      }
      assert.deepEqual(posts, [], "looking saves nothing");
    });

for (const width of [1440, 728, 390])
  test(`leaving people and firms out compares at once, and Back restores it at ${width}px`, async (t) => {
    const many = Array.from(
      { length: 70 },
      (_, n): IntroBookRow => ({
        target: party(1000 + n, `Example practice ${String(n).padStart(2, "0")}`),
        kind: "vendor",
        owner: "dell",
        state: "none",
        sentence: "Who advises this practice?",
        firms: { people: 0, known_firms: 0, uncertain: 0 },
      }),
    );
    const { page, posts } = await open(t, "view=intro", { width, engine: example(many) });
    await page.locator("#targetOwner").selectOption("dell");
    await page.locator("#targetKind").selectOption("vendor");
    await expect(page.locator("#networkSummary")).toHaveText("70 targets");
    await expect(rail(page).getByRole("heading")).toHaveText(["No way in yet 70"]);
    await page.locator("#moreTargets").click();
    await expect(rail(page).locator(".rmap-seat")).toHaveCount(70);
    const far = targetLink(page, /practice 65/);
    await far.click();
    await expect(headline(page)).toHaveText("Nobody can introduce you yet.");
    await page.goBack();
    await expect(far).toBeFocused();
    await expect(far).toBeInViewport();
    await expect(page.locator("#targetKind")).toHaveValue("vendor");

    await page.locator("#targetOwner").selectOption("");
    await page.locator("#targetKind").selectOption("");
    await page.locator("#targetSearch").fill("example p");
    await expect(page.locator("#networkSummary")).toHaveText("71 targets");
    await targetLink(page, /Pediatrics/).click();

    await page.getByRole("button", { name: "Leave out Avery Example" }).click();
    await expect(page.getByRole("heading", { name: "Ways in" })).toBeFocused();
    await expect(counts(page)).toHaveText("4 people across 2 known firms · 2 with firm uncertain");
    await page.getByRole("button", { name: "Restore Avery Example" }).click();
    await expect(counts(page)).toHaveText("5 people across 2 known firms · 2 with firm uncertain");

    await page.getByRole("button", { name: "Who else?" }).click();
    await page.getByRole("checkbox", { name: "Example Lending", exact: true }).check();
    await fits(page);
    if (width === 390) await touchable(dialogs(page).locator(".rmap-choice"));
    await page.screenshot({ path: `${shots}/who-else-${width}.png` });
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Who else?" })).toBeFocused();
    await expect(counts(page)).toHaveText("2 people across 1 known firm · 1 with firm uncertain");
    await expect(names(page)).toHaveText(["Casey Example Harbor Example Bank", "Drew Example Firm unknown"]);
    await expect(
      page.getByRole("region", { name: "Still open" }).getByRole("button", { name: "Record answer" }),
      "an ask stays in reach when its connector is left out",
    ).toBeEnabled();
    await fits(page);
    assert.doesNotMatch(page.url(), /exclude/, "a shared link never names who was left out");

    const next = `[id="fact-${casey.id}-link:${id(513)}"]`;
    if (width === 1440) await targetLink(page, /practice 03/).click();
    else {
      await page.getByRole("button", { name: "Targets" }).click();
      await expect(dialogs(page).locator("#targetSearch")).toHaveValue("example p");
      await fits(page);
      await page.screenshot({ path: `${shots}/drawer-${width}.png` });
      await targetLink(page, /practice 03/).click();
      await expect(dialogs(page)).toHaveCount(0);
    }
    await expect(headline(page)).toHaveText("Nobody can introduce you yet.");
    await expect(page.locator(".rmap-left-out")).toHaveCount(0);
    await page.goBack();
    await expect(names(page)).toHaveText(["Casey Example Harbor Example Bank", "Drew Example Firm unknown"]);
    if (width === 1440) await expect(targetLink(page, /practice 03/)).toBeFocused();
    else await expect(headline(page)).toBeFocused();

    await page.locator(next).focus();
    await page.goto(new URL("/relationships?mode=live&view=list", page.url()).href);
    await expect(page.locator("#listTab")).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("button", { name: "Restore Example Lending" })).toBeVisible();
    await expect(page.locator(next)).toBeFocused();
    await page.reload();
    await page.getByRole("button", { name: "Restore all" }).click();
    await expect(counts(page)).toHaveText("5 people across 2 known firms · 2 with firm uncertain");
    assert.deepEqual(posts, [], "comparing saves nothing");
  });

test("leaving everybody out is not the same as having no way in", async (t) => {
  const { page } = await open(t, onPediatrics, { width: 390 });
  await page.getByRole("button", { name: "Who else?" }).click();
  for (const name of ["Example Lending", "Harbor Example Bank"])
    await page.getByRole("checkbox", { name, exact: true }).check();
  await page.getByRole("checkbox", { name: "Drew Example" }).check();
  await page.keyboard.press("Escape");
  await expect(page.getByText("Nobody is left once those are out.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "No way in recorded" })).toHaveCount(0);
});

for (const width of [1440, 728, 390])
  test(`each button opens its own sheet with the facts on screen at ${width}px`, async (t) => {
    const { page, engine, posts } = await open(t, onPediatrics, { width });
    await option(page, "Avery Example").getByRole("button", { name: "Ask Dell" }).click();
    await expect(sheet(page, `Handoff | ask | Avery Example | ${version(1)}`)).toBeVisible();
    await closeSheet(page);
    await expect(sheet(page, "Handoff |")).toHaveCount(0);

    await option(page, "Blake Example").getByRole("button", { name: "Record answer" }).click();
    await expect(sheet(page, `Handoff | answer | Blake Example | ${version(1)}`)).toBeVisible();
    engine.state.ask = openAsk({ version: version(2) });
    await page.evaluate("sheet.refresh()");
    await expect(sheet(page, `Handoff | answer | Blake Example | ${version(2)}`)).toBeVisible();
    await closeSheet(page);

    await page.locator("#allRoutes").click();
    await option(page, "Drew Example").getByRole("button", { name: "Update permission" }).click();
    await expect(sheet(page, "Handoff | permission | Drew Example")).toBeVisible();
    await closeSheet(page);

    await page.locator(`[id="fact-${blake.id}-ask:${id(801)}"]`).click();
    await page.getByRole("button", { name: "Record the answer" }).click();
    await expect(sheet(page, "Handoff | answer | Blake Example")).toBeAttached();
    await closeSheet(page);
    if (width !== 1440) await page.keyboard.press("Escape");
    await page.locator(`[id="fact-decision-introduction:${id(560)}"]`).click();
    await page.getByRole("button", { name: "Review this introduction" }).click();
    await expect(sheet(page, "Review | claims")).toBeAttached();
    await closeSheet(page);
    if (width !== 1440) {
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Targets" }).click();
      if (width === 390) await touchable(dialogs(page).locator("button, a, input, select"));
    }
    const confirm = page.getByRole("button", { name: "To confirm 3" });
    await confirm.click();
    await expect(sheet(page, "Review | claims")).toBeAttached();
    engine.state.claims = 2;
    await page.evaluate("sheet.refresh()");
    await expect(page.getByRole("button", { name: "To confirm 2" })).toBeVisible();
    await closeSheet(page);
    if (width !== 1440) {
      await page.keyboard.press("Escape");
      await expect(page.getByRole("button", { name: "Targets" })).toBeFocused();
    }
    assert.deepEqual(posts, [], "opening a sheet saves nothing");
  });

for (const width of [1440, 728, 390])
  test(`a read-only session compares but cannot save at ${width}px`, async (t) => {
    const { page, posts } = await open(t, onPediatrics, { width, readOnly: true });
    await expect(page.locator("#rmapBlocked")).toHaveText("Changes are not saved in read-only view.");
    await expect(page.locator("#networkSummary")).toHaveText("4 targets · Read-only view");
    await page.locator("#allRoutes").click();
    const moves = page.locator(".rmap-candidate .rmap-action button");
    await expect(moves).toHaveCount(4);
    for (const move of await moves.all()) await expect(move).toBeDisabled();
    await page.getByRole("button", { name: "Leave out Avery Example" }).click();
    await expect(counts(page)).toHaveText("4 people across 2 known firms · 2 with firm uncertain");
    await page.locator(`[id="fact-${blake.id}-ask:${id(801)}"]`).click();
    await expect(page.getByRole("button", { name: "Record the answer" })).toBeDisabled();
    if (width !== 1440) {
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Targets" }).click();
    }
    await page.getByRole("button", { name: "To confirm 3" }).click();
    await expect(sheet(page, "Review | claims | Changes are not saved in read-only view.")).toBeAttached();
    await closeSheet(page);
    await page.locator("#targetSearch").fill("vet");
    await expect(page.locator("#networkSummary")).toHaveText("1 target · Read-only view");
    assert.deepEqual(posts, []);
  });

for (const width of [1440, 390])
  test(`a failed first read offers Retry, and a failed refresh keeps the target at ${width}px`, async (t) => {
    let down = true;
    const instead = async (route: Route) => {
      if (down) await route.fulfill({ status: 503, json: { error: "unavailable" } });
      return down;
    };
    const { page, posts } = await open(t, onPediatrics, { width, instead, failures: true });
    const failed = page.locator("#rmapDecision, .rmap-decision").getByRole("alert");
    await expect(failed).toContainText("Relationships didn’t load");
    await expect(page.getByRole("heading", { name: "No way in recorded" })).toHaveCount(0);
    await fits(page);
    down = false;
    await failed.getByRole("button", { name: "Retry" }).click();
    await expect(names(page)).toHaveCount(3);

    down = true;
    await page.locator("#networkRefresh").click();
    const stale = page.locator("#rmapDecision").getByRole("status").filter({ hasText: "This may be out of date" });
    await expect(stale).toBeVisible();
    await expect(names(page)).toHaveCount(3);
    const ask = option(page, "Avery Example").getByRole("button", { name: "Ask Dell" });
    await expect(ask).toBeDisabled();
    await expect(page.locator("#rmapBlocked")).toHaveText("Refresh this target before you change it.");
    await fits(page);
    down = false;
    await stale.getByRole("button", { name: "Retry" }).click();
    await expect(ask).toBeEnabled();
    await expect(stale).toHaveCount(0);
    assert.deepEqual(posts, []);
  });

for (const refused of [
  { status: 404, json: { error: "view_unavailable" } },
  { status: 404, contentType: "text/plain", body: "404 Not Found" },
])
  test(`an Engine without Introductions opens the earlier page (${refused.json ? "named" : "plain"} 404)`, async (t) => {
    const instead = async (route: Route) => {
      if (route.request().url().includes("view=team")) return false;
      await route.fulfill(refused);
      return true;
    };
    const { page } = await open(t, "view=team", { instead, failures: true });
    await page.getByRole("tab", { name: "Introductions" }).click();
    await expect(page.locator("#mapTab")).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#rmapPanel")).toHaveCount(0);
    await page.goBack();
    await expect(page.getByRole("tab", { name: "Deal team" })).toHaveAttribute("aria-selected", "true");
  });

test("a target with no way in offers one next move, and an empty list is not an error", async (t) => {
  const { page } = await open(t, at(vision, "lead"), { width: 390 });
  const none = page.locator('.rmap-block[data-state="empty"]');
  await expect(none).toContainText("Who advises this practice?");
  await expect(none.getByRole("link")).toHaveAttribute("href", `/leads/${vision.id}`);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await fits(page);
  await page.screenshot({ path: `${shots}/no-way-in.png` });
  await page.getByRole("button", { name: "Targets" }).click();
  await dialogs(page).locator("#targetSearch").fill("nobody");
  await expect(page.getByRole("heading", { name: "No targets match" })).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(targetLink(page, /Pediatrics/)).toBeVisible();
});

test("a direct conversation comes first, and a shared deal is only a question", async (t) => {
  const { page } = await open(t, at(vet, "client"));
  await expect(names(page)).toHaveText(["Dell already talks with them Direct conversation"]);
  await expect(option(page, "Dell already talks")).toContainText("How did the new exam rooms turn out?");
  await expect(page.getByRole("button", { name: "Who else?" })).toHaveCount(0);
  await targetLink(page, /Dental Supply/).click();
  await expect(names(page)).toHaveCount(0);
  await expect(counts(page)).toHaveText("0 people across 0 known firms");
  const toAsk = page.locator("#rmapDecision").getByRole("region", { name: "Someone to ask 1" });
  await expect(toAsk).toContainText("Do you know them?");
  await expect(toAsk).not.toContainText("First sentence");
  await fits(page);
  await page.screenshot({ path: `${shots}/someone-to-ask.png` });
  await toAsk.getByRole("button", { name: "Ask Joe" }).click();
  await expect(sheet(page, "Handoff | ask | Gale Example")).toBeVisible();
});

test("a usable name stays in reach while the same person has an open ask", async (t) => {
  const engine = example();
  engine.state.ask = openAsk({ target: vision, can_answer: false, assigned_to: "dell" });
  engine.state.held = permission(813, blake, true);
  const { page } = await open(t, onPediatrics, { engine });
  await expect(option(page, "Blake Example").getByRole("button", { name: "Update permission" })).toBeVisible();
  const row = page.locator('[aria-labelledby="rmapWays"] .rmap-candidate').filter({ hasText: "Blake Example" });
  await expect(row).toContainText("Open ask: Dell is asking Blake Example about Example Vision");
  await expect(row.getByRole("button")).toHaveText(["Leave out", /Open ask/, /offered to introduce/]);
});

test("Back never shows one target’s comparison as another’s while it loads", async (t) => {
  const held = Promise.withResolvers<void>();
  let slow = false;
  const instead = async (route: Route) => {
    if (slow && route.request().url().includes(`${pediatrics.id}&context`)) await held.promise;
    return false;
  };
  const { page } = await open(t, onPediatrics, { instead });
  await page.getByRole("button", { name: "Leave out Avery Example" }).click();
  await targetLink(page, /Dental Supply/).click();
  await page.getByRole("button", { name: "Leave out Gale Example" }).click();
  await page.reload();
  await expect(page.locator(".rmap-subject")).toContainText("Example Dental Supply");
  await expect(page.getByRole("button", { name: "Restore Gale Example" })).toBeVisible();
  slow = true;
  await page.goBack();
  await expect(page.getByText("Loading this target…")).toBeVisible();
  await expect(page.locator(".rmap-subject")).toHaveCount(0);
  held.resolve();
  await expect(page.locator(".rmap-subject")).toContainText("Example Pediatrics");
  await expect(page.getByRole("button", { name: "Restore Avery Example" })).toBeVisible();
});

test("tabs switch in place, arrows move focus, and Back returns", async (t) => {
  const { page } = await open(t, onPediatrics);
  const tab = (name: string) => page.getByRole("tab", { name });
  await tab("Introductions").focus();
  await page.keyboard.press("ArrowRight");
  await expect(tab("Referrals")).toBeFocused();
  await page.keyboard.press("Home");
  await expect(tab("Deal team")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(tab("Deal team")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("group", { name: "Seat filters" })).toBeVisible();
  assert.doesNotMatch(page.url(), /node=/);
  await page.goBack();
  await expect(names(page)).toHaveCount(3);
  await expect(page.getByRole("group", { name: "Target filters" })).toBeVisible();
  await tab("Referrals").click();
  await expect(tab("Referrals")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("group", { name: "Source filters" })).toBeVisible();
});

test("a link without a role asks which one, and a link to a deal explains itself", async (t) => {
  const both: IntroBookRow = {
    target: pediatrics,
    kind: "client",
    owner: "joe",
    state: "way_in",
    sentence: "Avery Example offered to introduce Dell.",
    firms: { people: 1, known_firms: 1, uncertain: 0 },
  };
  const { page } = await open(t, `view=intro&node=party:${pediatrics.id}`, { engine: example([both]), failures: true });
  const roles = page.locator(".rmap-roles").getByRole("link");
  await expect(roles).toHaveCount(2);
  await roles.filter({ hasText: "Lead" }).click();
  await expect(names(page)).toHaveCount(3);
  await page.goto(new URL(`/relationships?mode=live&view=intro&node=deal:${id(1)}`, page.url()).href);
  await expect(page.getByRole("heading", { name: "This link doesn’t match a record" })).toBeVisible();
  await page.getByRole("link", { name: "All targets" }).click();
  await expect(targetLink(page, /Pediatrics Lead/)).toBeVisible();
  await page.goto(new URL(`/relationships?mode=live&${at(pediatrics, "vendor")}`, page.url()).href);
  await expect(page.getByRole("alert")).toContainText("does not hold that role");
});

for (const width of [1440, 390])
  test(`earlier links keep opening the earlier page at ${width}px`, async (t) => {
    const { page } = await open(t, "view=list", { width });
    await expect(page.locator("#listTab")).toHaveAttribute("aria-selected", "true");
    const node = "node=party:demo-lender";
    for (const [address, tab] of [
      [`${node}&step=${id(1)}`, "mapTab"],
      [`view=intro&${node}&activity=${id(1)}`, "mapTab"],
      ["view=map", "mapTab"],
      ["view=teams", "teamsTab"],
      ["view=referrals", "referralsTab"],
    ] as const) {
      await page.goto(new URL(`/relationships?mode=live&${address}`, page.url()).href);
      await expect(page.locator(`#${tab}`)).toHaveAttribute("aria-selected", "true");
    }
    await settles(async () => assert.equal(await page.locator("#rmapPanel").count(), 0));
  });
