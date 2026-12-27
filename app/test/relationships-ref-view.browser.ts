import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import axe from "axe-core";
import type { Locator, Page, Route } from "playwright";
import type { StepRead } from "../../shared/deals.ts";
import type { Decision, Evidence, Fact } from "../../shared/relationships-core-wire.ts";
import type { OriginReviewPage } from "../../shared/relationships-coverage-wire.ts";
import type { IntroBook } from "../../shared/relationships-intro-wire.ts";
import type {
  LineageNode,
  RefBody,
  RefBook,
  SavedOutcome,
  SourceKind,
  SourceRow,
  StripMark,
} from "../../shared/relationships-ref-wire.ts";
import type { ReviewPage } from "../../shared/relationships-review-wire.ts";
import type { SeatRow, TeamBody, TeamBook } from "../../shared/relationships-team-wire.ts";
import { addressHref, readAddress, readSourceAddress } from "../src/ui/relationships/boot-address.ts";
import { refBookQuery } from "../src/ui/relationships/wire.ts";
import { animationsSettled, chromium } from "./browser-harness.ts";
import { ownedServer } from "./fixture-probe.ts";

const shots = "out/test-artifacts/relationships-ref-view";
await mkdir(shots, { recursive: true });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const party = (n: number, name: string) => ({ id: id(n), name });
const version = (turn: number) => String(turn).padStart(64, "0");
const lending = party(101, "Example Lending");
const avery = party(11, "Avery Example");
const blake = party(12, "Blake Example");
const pediatrics = party(201, "Example Pediatrics");
const vet = party(202, "Example Vet Group");
const vision = party(203, "Example Vision");
const cedar = party(301, "Example Cedar purchase");
const harbor = party(302, "Example Harbor lease");
const grove = party(303, "Example Grove lease");

const monthOf = (index: number) => new Date(Date.UTC(2025, index, 1));
const long = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", year: "numeric" });
const busy: Readonly<Record<number, StripMark[]>> = {
  0: ["contact"],
  8: ["referral", "contact", "offer", "outcome"],
  23: ["referral"],
};
const strip = Array.from({ length: 24 }, (_, index) => {
  const marks = busy[index] ?? [];
  return {
    month: monthOf(index).toISOString().slice(0, 7),
    marks,
    summary: `${long.format(monthOf(index))}: ${marks.length ? marks.map((mark) => `1 ${mark}`).join(", ") : "nothing recorded"}`,
  };
});

const node = (who: typeof avery, more: Partial<LineageNode> = {}): LineageNode => ({
  party: who,
  repeated: false,
  deals: [],
  children: [],
  ...more,
});
const lineage = {
  credited_deals: 3,
  root: node(avery, {
    deals: [{ ...cedar, client: pediatrics }],
    children: [
      node(pediatrics, {
        deals: [{ ...harbor, client: vet }],
        children: [node(vet, { deals: [{ ...grove, client: null }], children: [node(avery, { repeated: true })] })],
      }),
    ],
  }),
};

const about = (factId: Fact["id"], text: string): Fact => ({
  id: factId,
  text,
  on: "2026-11-02",
  precision: "day",
  trust: "recorded",
  partner: "dell",
});

const rowOf = (who: typeof avery, kind: SourceKind, more: Partial<SourceRow> = {}): SourceRow => ({
  party: who,
  kind,
  owner: "dell",
  level: kind === "vendor" ? 2 : null,
  off_system: false,
  counts: { offered: 0, chosen: 0, referred: 0, to_confirm: 0 },
  last_referral_on: null,
  last_contact_on: null,
  sentence: "No shared contact on record",
  ...more,
});

/** A made-up Engine that answers with the shared contract and keeps what a partner saves. */
function example(more: SourceRow[] = []) {
  const outcomes: SavedOutcome[] = [];
  const state = { turn: 1, off: false, thanked: false, left: 7, outcomes };
  const rows = (): SourceRow[] => [
    rowOf(avery, "vendor", {
      off_system: state.off,
      counts: { offered: 4, chosen: 2, referred: 1, to_confirm: 3 },
      last_referral_on: "2026-12-04",
      last_contact_on: "2026-11-02",
      sentence: "Last contact in Nov 2026",
    }),
    rowOf(blake, "vendor", { owner: null, level: null, off_system: true, sentence: "Last contact in Jan 2020" }),
    rowOf(pediatrics, "client", { owner: "joe", counts: { offered: 0, chosen: 0, referred: 1, to_confirm: 0 } }),
    rowOf(vision, "lead", { owner: "joe" }),
    ...more,
  ];
  const book = (search: URLSearchParams): RefBook => {
    const query = refBookQuery.parse(Object.fromEntries(search));
    const found = rows().filter(
      (one) =>
        (query.include_contacts || one.kind !== "contact") &&
        (!query.q || one.party.name.toLowerCase().includes(query.q.toLowerCase())) &&
        (!query.kind || one.kind === query.kind) &&
        (!query.owner || one.owner === query.owner),
    );
    const from = Number(query.cursor ?? 0);
    const page = found.slice(from, from + 50);
    return {
      view: "ref",
      mode: "sources",
      groups: (["vendor", "client", "lead", "contact"] as const).map((kind) => ({
        kind,
        count: found.filter((one) => one.kind === kind).length,
        rows: page.filter((one) => one.kind === kind),
      })),
      total: found.length,
      next_cursor: from + 50 < found.length ? String(from + 50) : null,
    };
  };
  const lines = (): RefBody["brief"]["lines"] => [
    ...(state.thanked
      ? []
      : [
          {
            kind: "thank" as const,
            text: "Thank Avery for Example Cedar purchase, which opened Dec 4.",
            fact: about(`origin:${cedar.id}`, "Avery Example referred Example Cedar purchase"),
            chips: [
              { label: "Thanked", outcome: { kind: "thanked", deal_id: cedar.id, milestone: "opened" } as const },
            ],
          },
        ]),
    {
      kind: "reply",
      text: "Avery asked about meeting Example Vet Group.",
      fact: about(`link:${id(502)}`, "Avery Example asked to meet Example Vet Group"),
      chips: [
        { label: "Interested", outcome: { kind: "interested", about_party_id: vet.id } },
        { label: "Not now", outcome: { kind: "not_now", about_party_id: vet.id } },
      ],
    },
    {
      kind: "check_in",
      text: "Ask whether the new lending program opened.",
      fact: about(`contact:${id(503)}`, "Avery Example mentioned a new lending program"),
      chips: [],
    },
  ];
  const decision = (sourceId: string, context: SourceKind): Decision<RefBody> | null => {
    const row = rows().find((one) => one.party.id === sourceId && one.kind === context);
    if (!row) return null;
    const { party: who, owner, level, off_system, counts } = row;
    const known = who === avery;
    return {
      view: "ref",
      subject: { kind: "party", id: sourceId, context },
      headline: known ? "Thank Avery Example for their last referral." : `Nothing to follow up with ${who.name}.`,
      reason: "Their latest referral opened this month.",
      limit: null,
      facts: known ? [about(`offer:${id(504)}`, "Offered on Example Harbor lease")] : [],
      actions: [],
      version: version(state.turn),
      body: {
        source: { ...who, firms: known ? [lending] : [], owner, level, off_system, counts },
        strip: known ? strip : strip.map((month) => ({ ...month, marks: [] })),
        lineage: known ? lineage : { root: node(who), credited_deals: 0 },
        contact:
          known || who === blake
            ? {
                id: `contact:${id(505)}`,
                kind: "email",
                on: "2026-11-02",
                direction: "from_them",
                partner: "dell",
                count: 12,
              }
            : null,
        brief: { lines: known ? lines() : [], off_system },
        outcomes: known ? state.outcomes : [],
        outcome_version: version(state.turn),
        off_system_version: context === "vendor" ? version(100 + state.turn) : null,
      },
    };
  };
  const saved = (n: number, more: { kind: "interested" | "not_now" }): SavedOutcome => ({
    id: id(900 + n),
    happened_on: "2026-12-24",
    partner: "dell",
    about: vet,
    ...more,
  });
  const save = (command: string, body: Record<string, unknown>) => {
    const [held, taken] =
      command === "outcome" ? [version(state.turn), body.version] : [version(100 + state.turn), body.version];
    if (held !== taken) return null;
    state.turn += 1;
    if (command === "off-system") state.off = body.off_system === true;
    else if (body.kind === "thanked") {
      state.thanked = true;
      state.outcomes.unshift({
        id: id(900 + state.turn),
        happened_on: "2026-12-24",
        partner: "joe",
        kind: "thanked",
        deal: cedar,
        milestone: "opened",
      });
    } else state.outcomes.unshift(saved(state.turn, { kind: body.kind === "interested" ? "interested" : "not_now" }));
    return { version: version(state.turn) };
  };
  const evidence = (factId: string): Evidence => ({
    id: `outcome:${id(1)}`,
    sentence: `Made-up evidence for one ${factId.split(":")[0]}.`,
    on: null,
    precision: "unknown",
    trust: "recorded",
    partner: "dell",
    provenance: "Saved by Dell after a call",
    disagreement: null,
    corrections: [{ command: "deal-origin", label: "Change origin", blocked: null }],
  });
  const origins = (): OriginReviewPage => ({
    mode: "origins",
    item: null,
    remaining: state.left,
    answered: 3,
    resolved: 2,
    total: 10,
    next_cursor: null,
  });
  return { state, book, decision, save, saved, evidence, origins };
}
type Example = ReturnType<typeof example>;

const seat = (n: number): SeatRow => ({
  deal: party(400 + n, `Example deal ${n}`),
  service: "lender",
  client: vet,
  market: party(500, "Example City"),
  due_on: null,
  state: "open",
  provider: null,
  owner: "joe",
  steps: 1,
});
const seats: TeamBook = {
  view: "team",
  mode: "seats",
  groups: [{ state: "open", count: 2, rows: [seat(1), seat(2)] }],
  total: 2,
  next_cursor: null,
};
const openSeat = (chosen: SeatRow): Decision<TeamBody> => ({
  view: "team",
  subject: { kind: "deal", id: chosen.deal.id, service: chosen.service },
  headline: `Ask about ${chosen.deal.name}.`,
  reason: "Nobody has asked the client yet.",
  limit: null,
  facts: [],
  actions: [],
  version: version(1),
  body: { seat: chosen, seats: [chosen], roster: [], offers: [], candidates: null },
});

function answer(route: Route, engine: Example) {
  const request = route.request();
  const { pathname, searchParams } = new URL(request.url());
  const [, read = "", what = ""] = /\/relationships\/([^/]+)(?:\/(.+))?$/.exec(pathname) ?? [];
  if (request.method() === "POST") {
    const receipt = engine.save(read, request.postDataJSON());
    return receipt
      ? route.fulfill({ json: receipt })
      : route.fulfill({
          status: 409,
          json: { error: "version_conflict", current_version: version(engine.state.turn) },
        });
  }
  if (read === "review") return route.fulfill({ json: engine.origins() });
  if (read === "evidence") return route.fulfill({ json: engine.evidence(decodeURIComponent(what)) });
  if (searchParams.get("view") === "team") return route.fulfill({ json: read === "book" ? seats : openSeat(seat(1)) });
  if (read === "book") return route.fulfill({ json: engine.book(searchParams) });
  const [, sourceId = ""] = (searchParams.get("node") ?? "").split(":");
  const context = refBookQuery.shape.kind.parse(searchParams.get("context") ?? undefined) ?? "vendor";
  const decision = engine.decision(sourceId, context);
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

/** What the page hands to Coverage or Set who referred each deal, printed by a stand-in. Each has its own checks. */
const standIn = `export default function StandIn(props) {
  globalThis.given = props;
  if (!("excluded" in props)) return ["Origins", Object.keys(props).sort().join(), props.off].filter(Boolean).join(" | ");
  const { filters, excluded } = props;
  return ["Coverage", Object.keys(props).sort().join(" "), JSON.stringify(filters), excluded.firms.length + " out"].join(" | ");
}`;

/** The page names its lazy parts by chunk, in the order it declares them. The first two belong to Introductions. */
async function standInParts(page: Page) {
  const parts = new Set<string>();
  await page.route(/\/js\/ui-shared-[^/]+\.js/, async (route) => {
    const name = new URL(route.request().url()).pathname.split("/").at(-1) ?? "";
    if (parts.has(name)) return route.fulfill({ contentType: "text/javascript", body: standIn });
    const response = await route.fetch();
    const body = await response.text();
    if (body.includes('"attributeOrigins"'))
      for (const [, chunk = ""] of [...body.matchAll(/import\("\.\/(ui-shared-[^"?]+)[^"]*"\)/g)].slice(2))
        parts.add(chunk);
    return route.fulfill({ response, body });
  });
}

type Post = { path: string; body: Record<string, unknown> };

async function open(t: TestContext, address: string, setup: Setup = {}) {
  const { width = 1440, theme = "light", readOnly = false, engine = example(), instead, failures = false } = setup;
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const server = await ownedServer();
  cleanup.defer(() => server.stop());
  const browser = await chromium.launch();
  cleanup.defer(() => browser.close());
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    reducedMotion: "reduce",
    hasTouch: width <= 760,
  });
  cleanup.defer(() => page.unrouteAll({ behavior: "ignoreErrors" }));
  await page.addInitScript(
    (chosen) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme: chosen })),
    theme,
  );
  const problems: string[] = [];
  const posts: Post[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !(failures && /Failed to load resource/.test(message.text())))
      problems.push(message.text());
  });
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin !== server.url && url.protocol === "https:") problems.push(`external request ${url.origin}`);
    if (request.method() === "POST" && url.pathname.includes("/relationships/"))
      posts.push({ path: url.pathname.split("/relationships/")[1] ?? "", body: request.postDataJSON() });
  });
  cleanup.defer(() => assert.deepEqual(problems, [], "the page is quiet"));
  await page.route("https://**", (route) => route.abort());
  await page.route(/\/(api\/system-work\/session|auth\/session)$/, (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic-session", read_only: readOnly } }),
  );
  await page.route("**/api/engine/relationships/**", async (route) => {
    if (!(await instead?.(route))) await answer(route, engine);
  });
  await standInParts(page);
  await page.goto(`${server.url}/relationships?mode=live&${address}`);
  return { page, engine, posts };
}

const at = ({ id: sourceId }: typeof avery, context: SourceKind) =>
  `view=ref&node=party:${sourceId}&context=${context}`;
const onAvery = at(avery, "vendor");
const headline = (page: Page) => page.locator("#rmapHeadline");
const rail = (page: Page) => page.locator("#rmapRail");
const sourceLink = (page: Page, name: RegExp) => rail(page).getByRole("link", { name });
const dialogs = (page: Page) => page.getByRole("dialog");
const brief = (page: Page) => page.getByRole("region", { name: "Before the call" });
const chip = (page: Page, name: string) => brief(page).getByRole("button", { name, exact: true });
const offSystem = (page: Page) => brief(page).getByRole("checkbox", { name: /In touch in person/ });
const lineageOf = (page: Page) => page.getByRole("region", { name: "Where their referrals led" });
const outcomes = (page: Page) => page.getByRole("region", { name: "Saved after calls" });
const given = (page: Page, text: string) => page.locator("#rmapPanel").getByText(text);
const tab = (page: Page, name: string) => page.getByRole("tab", { name });

async function fits(page: Page) {
  await animationsSettled(page);
  const wide = await page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll(".rmap, .rmap *, .rmap-sheet, .rmap-sheet *")]
      .filter((element) => element.checkVisibility() && element.clientWidth > 0)
      .filter((element) => element.scrollWidth > element.clientWidth)
      .filter((element) => getComputedStyle(element).display !== "inline")
      .map((element) => `${element.tagName}.${element.className} ${element.scrollWidth}>${element.clientWidth}`),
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

test("an address names its source, its filters and the Coverage list", () => {
  const who = { kind: "party", id: avery.id, context: "vendor" } as const;
  const filters = { q: "a b", kind: "vendor", owner: "dell" } as const;
  const href = addressHref("?mode=live&list=coverage", { kind: "record", about: who }, filters, "ref");
  assert.match(href, /mode=live/);
  assert.doesNotMatch(href, /list=/);
  assert.deepEqual(readSourceAddress(new URL(href, "https://example.test").search), {
    place: { kind: "record", about: who },
    filters,
  });
  const coverage = addressHref("?mode=live", { kind: "coverage" }, { kind: "lender" });
  assert.equal(coverage, "/relationships?view=team&list=coverage&mode=live&kind=lender");
  assert.deepEqual(readAddress(coverage.slice(coverage.indexOf("?"))), {
    place: { kind: "coverage" },
    filters: { q: undefined, kind: "lender", owner: undefined },
  });
  assert.equal(readAddress(`?list=coverage&node=deal:${id(1)}`).place.kind, "record");
});

for (const width of [1440, 728, 390])
  for (const theme of ["light", "dark"] as const)
    test(`a partner reads one source before a call at ${width}px in ${theme}`, async (t) => {
      const { page, posts } = await open(t, "view=ref", { width, theme });
      const wide = width === 1440;
      const phone = width === 390;
      const capture = (name: string) =>
        page.screenshot({ path: `${shots}/${name}-${width}-${theme}.png`, fullPage: phone });
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(tab(page, "Referrals")).toHaveAttribute("aria-selected", "true");
      await expect(page.locator("#networkSummary")).toHaveText("4 sources");
      await expect(rail(page).getByRole("heading")).toHaveText(["Vendors 2", "Clients 1", "Leads 1"]);
      await expect(sourceLink(page, /Avery/)).toHaveText(
        "Avery ExampleOwner Dell · EstablishedOffered 4 · Chosen 2 · Referred 1 · 3 to confirmLast referral Dec 4, 2026 · Last contact in Nov 2026",
      );
      await expect(sourceLink(page, /Blake/)).toContainText("In touch in person");
      await expect(sourceLink(page, /Blake/)).not.toContainText("Last contact");
      await expect(rail(page).getByRole("button", { name: "Set who referred each deal 7" })).toBeVisible();
      await fits(page);
      if (phone) await touchable(rail(page).locator("a, button"));
      await capture("list");

      const first = sourceLink(page, /Avery/);
      await first.focus();
      await page.keyboard.press("Enter");
      await expect(headline(page)).toHaveText("Thank Avery Example for their last referral.");
      if (wide) await expect(first).toBeFocused();
      else await expect(headline(page)).toBeFocused();
      await expect(rail(page)).toHaveCount(wide ? 1 : 0);
      await expect(page.locator(".rmap-subject")).toHaveText("Avery ExampleVendorExample LendingOwner DellEstablished");
      await expect(page.locator(".rmap-figures")).toHaveText("Offered4Chosen2Referred1 3 to confirm");
      await expect(brief(page).locator(".rmap-brief > li")).toHaveCount(3);
      await expect(brief(page)).toContainText("Last contact: email from them, 12 contacts on record");

      const months = page.getByRole("list", { name: "Each month, oldest first" });
      await expect(months.getByRole("img")).toHaveCount(24);
      await expect(months.getByRole("img").first()).toHaveAccessibleName("January 2025: 1 contact");
      await expect(months.getByRole("img").last()).toHaveAccessibleName("December 2026: 1 referral");
      await expect(months.getByRole("img").nth(8).locator("i")).toHaveCount(4);
      await expect(page.locator(".rmap-months ol")).toBeHidden();
      await page.locator(".rmap-months summary").focus();
      await page.keyboard.press("Enter");
      await expect(page.locator(".rmap-months li")).toHaveText(strip.map(({ summary }) => summary));
      await fits(page);
      if (phone)
        await touchable(
          page.locator("#rmapDecision").locator(".v2-btn, .rmap-fact, .rmap-choice, a, .rmap-months summary"),
        );
      await capture("source");

      await expect(lineageOf(page)).toContainText("3 deals in all, each counted once");
      await expect(lineageOf(page).getByRole("link", { name: cedar.name })).toHaveAttribute(
        "href",
        `/deals?deal=${cedar.id}`,
      );
      await expect(lineageOf(page)).toContainText("Example Grove leaseclient unknown");
      const address = page.url();
      await lineageOf(page).getByRole("link", { name: "Avery Example is already shown. Go there" }).press("Enter");
      await expect(page.locator(`[id="lineage-${avery.id}"]`)).toBeFocused();
      assert.equal(page.url(), address, "jumping inside the tree leaves the address alone");

      const fact = page.locator(`[id="fact-brief-thank-origin:${cedar.id}"]`);
      await fact.focus();
      await page.keyboard.press("Enter");
      const evidence = wide ? page.getByRole("complementary", { name: "Evidence" }) : dialogs(page);
      await expect(evidence).toContainText("Made-up evidence for one origin.");
      await fits(page);
      await capture("evidence");
      if (!wide) {
        if (phone) await touchable(dialogs(page).getByRole("button"));
        await page.keyboard.press("Escape");
        await expect(dialogs(page)).toHaveCount(0);
        await expect(fact).toBeFocused();
      }
      assert.deepEqual(posts, [], "looking saves nothing");
    });

for (const width of [1440, 728, 390])
  test(`after a call each chip saves one outcome at ${width}px`, async (t) => {
    const { page, posts } = await open(t, onAvery, { width });
    await chip(page, "Thanked").focus();
    await page.keyboard.press("Enter");
    await expect(chip(page, "Thanked")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Before the call" })).toBeFocused();
    await expect(outcomes(page)).toContainText("Thanked for Example Cedar purchase opening");
    await chip(page, "Not now").click();
    await expect(outcomes(page).getByRole("listitem")).toHaveText([
      /Not now on Example Vet Group.*Dell/,
      /Thanked for Example Cedar purchase opening.*Joe/,
    ]);
    assert.deepEqual(
      posts.map(({ path, body: { idempotency_key, happened_on, ...body } }) => {
        assert.match(String(idempotency_key), /^[0-9a-f-]{36}$/);
        assert.match(String(happened_on), /^\d{4}-\d\d-\d\d$/);
        return { path, ...body };
      }),
      [
        {
          path: "outcome",
          party_id: avery.id,
          version: version(1),
          kind: "thanked",
          deal_id: cedar.id,
          milestone: "opened",
        },
        { path: "outcome", party_id: avery.id, version: version(2), kind: "not_now", about_party_id: vet.id },
      ],
      "the second save follows the first without a reload",
    );
    await outcomes(page)
      .getByRole("button", { name: /Thanked for/ })
      .click();
    const evidence = width === 1440 ? page.getByRole("complementary", { name: "Evidence" }) : dialogs(page);
    await expect(evidence).toContainText("Made-up evidence for one outcome.");
    await fits(page);
  });

for (const width of [1440, 390])
  test(`off the system replaces the last contact, and turns back at ${width}px`, async (t) => {
    const { page, posts } = await open(t, onAvery, { width });
    await expect(brief(page)).toContainText("Last contact:");
    await offSystem(page).focus();
    await page.keyboard.press("Space");
    await expect(offSystem(page)).toBeChecked();
    await expect(offSystem(page)).toBeFocused();
    await expect(page.locator("#rmapDecision")).not.toContainText("Last contact:");
    await expect(brief(page).getByText("In touch in person", { exact: true }).first()).toBeVisible();
    await fits(page);
    await page.screenshot({ path: `${shots}/off-system-${width}.png` });
    await offSystem(page).click();
    await expect(brief(page)).toContainText("Last contact:");
    assert.deepEqual(
      posts.map(({ path, body }) => [path, body.off_system, body.version]),
      [
        ["off-system", true, version(101)],
        ["off-system", false, version(102)],
      ],
    );
    await page.goto(new URL(`/relationships?mode=live&${at(pediatrics, "client")}`, page.url()).href);
    await expect(brief(page)).toContainText("No shared contact on record");
    await expect(offSystem(page), "only a vendor can be off the system").toHaveCount(0);
  });

test("a save whose reply was lost keeps its key, and a partner’s earlier save is shown", async (t) => {
  let lost = true;
  const instead = async (route: Route) => {
    if (route.request().method() !== "POST" || !lost) return false;
    lost = false;
    await route.fulfill({ status: 503, json: { error: "unavailable" } });
    return true;
  };
  const { page, engine, posts } = await open(t, onAvery, { instead, failures: true });
  await chip(page, "Interested").click();
  const failed = brief(page).getByRole("alert");
  await expect(failed).toContainText("Relationships is unavailable right now. Try again.");
  await chip(page, "Interested").click();
  await expect(outcomes(page)).toContainText("Interested in Example Vet Group");
  await expect(failed).toHaveCount(0);
  assert.equal(posts[0]?.body.idempotency_key, posts[1]?.body.idempotency_key);

  lost = true;
  await chip(page, "Not now").click();
  await expect(failed).toContainText("Try again.");
  await expect(failed, "nothing changed, so nothing is called new").not.toContainText("Now");

  engine.state.turn += 1;
  engine.state.outcomes.unshift(engine.saved(50, { kind: "not_now" }));
  await chip(page, "Interested").click();
  await expect(failed).toContainText("This changed since you opened it.");
  await expect(failed).toContainText("Now Latest outcome: Not now on Example Vet Group, Dec 24, 2026");
  await expect(chip(page, "Interested")).toBeEnabled();
  await fits(page);
  await chip(page, "Interested").click();
  await expect(outcomes(page).getByRole("listitem")).toHaveCount(3);
  await expect(failed).toHaveCount(0);
  assert.equal(posts.length, 5);
  assert.notEqual(posts[3]?.body.idempotency_key, posts[4]?.body.idempotency_key);
});

for (const width of [1440, 728, 390])
  test(`Back restores the source, filters, scroll and focus at ${width}px`, async (t) => {
    const many = Array.from({ length: 70 }, (_, n) =>
      rowOf(party(1000 + n, `Example source ${String(n).padStart(2, "0")}`), "vendor"),
    );
    const { page, posts } = await open(t, "view=ref", { width, engine: example(many) });
    await page.locator("#sourceOwner").selectOption("dell");
    await page.locator("#sourceKind").selectOption("vendor");
    await expect(page.locator("#networkSummary")).toHaveText("71 sources");
    await expect(rail(page).getByRole("heading")).toHaveText(["Vendors 71"]);
    await page.locator("#moreSources").click();
    await expect(rail(page).locator(".rmap-seat")).toHaveCount(71);
    const far = sourceLink(page, /source 65/);
    await far.click();
    await expect(headline(page)).toHaveText("Nothing to follow up with Example source 65.");
    await page.goBack();
    await expect(far).toBeFocused();
    await expect(far).toBeInViewport();
    await expect(page.locator("#sourceKind")).toHaveValue("vendor");

    await page.locator("#sourceSearch").fill("avery");
    await expect(page.locator("#networkSummary")).toHaveText("1 source");
    await sourceLink(page, /Avery/).click();
    const fact = page.locator(`[id="fact-decision-offer:${id(504)}"]`);
    await fact.focus();
    await tab(page, "Deal team").click();
    await expect(page.locator("#networkSummary")).toHaveText("2 seats");
    await page.goBack();
    await expect(headline(page)).toHaveText("Thank Avery Example for their last referral.");
    await expect(tab(page, "Referrals")).toHaveAttribute("aria-selected", "true");
    if (width !== 1440) {
      await page.getByRole("button", { name: "Sources" }).click();
      await expect(dialogs(page).locator("#sourceSearch")).toHaveValue("avery");
      await fits(page);
      if (width === 390) await touchable(dialogs(page).locator("button, a, input, select"));
      await page.screenshot({ path: `${shots}/drawer-${width}.png` });
      await page.keyboard.press("Escape");
      await expect(page.getByRole("button", { name: "Sources" })).toBeFocused();
    }
    await expect(page.locator("#sourceSearch")).toHaveCount(width === 1440 ? 1 : 0);
    if (width === 1440) {
      await page.getByRole("link", { name: "All sources" }).click();
      await expect(sourceLink(page, /Avery/), "the list returns to the row it opened").toBeFocused();
    }
    assert.deepEqual(posts, []);
  });

for (const width of [1440, 728, 390])
  test(`Set who referred each deal opens over the sources and refreshes the page at ${width}px`, async (t) => {
    const { page, engine } = await open(t, onAvery, { width });
    if (width !== 1440) await page.getByRole("button", { name: "Sources" }).click();
    await page.getByRole("button", { name: "Set who referred each deal 7" }).click();
    await expect(given(page, "Origins | api,off,onClose,refresh")).toBeAttached();
    engine.state.left = 6;
    engine.state.turn += 1;
    engine.state.thanked = true;
    await page.evaluate("given.refresh()");
    await expect(page.getByRole("button", { name: "Set who referred each deal 6" })).toBeVisible();
    await expect(chip(page, "Thanked")).toHaveCount(0);
    await page.evaluate("given.onClose()");
    await expect(given(page, "Origins |")).toHaveCount(0);
  });

for (const width of [1440, 728, 390])
  test(`Deal team switches between Seats and Coverage, and Back restores who is left out at ${width}px`, async (t) => {
    const { page, posts } = await open(t, "view=team", { width });
    const mode = (name: string) => page.getByRole("button", { name, exact: true });
    await expect(mode("Seats")).toHaveAttribute("aria-pressed", "true");
    await fits(page);
    if (width === 390) await touchable(page.locator("#relationshipsFilters").locator("button, input, select"));
    await page.screenshot({ path: `${shots}/seats-${width}.png` });
    await page.locator("#seatOwner").selectOption("joe");
    await mode("Coverage").click();
    await expect(
      given(page, 'Coverage | all api excluded filters hrefOf onClear onExclude onSeat | {"owner":"joe"} | 0 out'),
    ).toBeVisible();
    await expect(mode("Coverage")).toBeFocused();
    await expect(rail(page)).toBeVisible({ visible: width === 1440 });
    await page.locator("#seatService").selectOption("lender");
    await expect(given(page, '{"kind":"lender","owner":"joe"}')).toBeVisible();
    await page.evaluate(`given.onExclude({ people: [], firms: ["${lending.id}"] })`);
    await expect(given(page, "1 out")).toBeVisible();
    assert.doesNotMatch(page.url(), /exclude|firms/, "a shared link never names who was left out");
    await fits(page);

    const one = `{ deal: { id: "${seat(1).deal.id}", name: "" }, service: "lender" }`;
    assert.match(
      String(await page.evaluate(`given.hrefOf(${one})`)),
      new RegExp(`node=deal%3A${seat(1).deal.id}&view=team&context=deal&deal=${seat(1).deal.id}&service=lender`),
    );
    await mode("Coverage").focus();
    await page.evaluate(`given.onSeat(new MouseEvent("click", { cancelable: true }), ${one})`);
    await expect(headline(page)).toHaveText("Ask about Example deal 1.");
    await expect(page.locator(".rmap-left-out"), "a seat starts with nobody left out").toHaveCount(0);
    await page.goBack();
    await expect(given(page, "1 out")).toBeVisible();
    await expect(mode("Coverage")).toBeFocused();
    await page.reload();
    await expect(given(page, "1 out")).toBeVisible();
    await mode("Seats").click();
    await expect(given(page, "Coverage |")).toHaveCount(0);
    await expect(page.locator("#seatService")).toHaveValue("lender");
    await page.goBack();
    await expect(given(page, "1 out")).toBeVisible();
    assert.deepEqual(posts, [], "comparing saves nothing");
  });

for (const width of [1440, 728, 390])
  test(`a read-only session reads everything and saves nothing at ${width}px`, async (t) => {
    const { page, posts } = await open(t, onAvery, { width, readOnly: true });
    const reason = "Changes are not saved in read-only view.";
    await expect(page.locator("#networkSummary")).toHaveText("4 sources · Read-only view");
    for (const name of ["Thanked", "Interested", "Not now"]) await expect(chip(page, name)).toBeDisabled();
    await expect(offSystem(page)).toBeDisabled();
    await expect(brief(page)).toContainText(reason);
    if (width !== 1440) await page.getByRole("button", { name: "Sources" }).click();
    await page.getByRole("button", { name: "Set who referred each deal 7" }).click();
    await expect(given(page, `Origins | api,off,onClose,refresh | ${reason}`)).toBeAttached();
    await page.evaluate("given.onClose()");
    await page.locator("#sourceSearch").fill("vision");
    await expect(page.locator("#networkSummary")).toHaveText("1 source · Read-only view");
    assert.deepEqual(posts, []);
  });

for (const width of [1440, 390])
  test(`a failed first read offers Retry, and a failed refresh keeps the source at ${width}px`, async (t) => {
    let down = true;
    const instead = async (route: Route) => {
      if (down) await route.fulfill({ status: 503, json: { error: "unavailable" } });
      return down;
    };
    const { page, posts } = await open(t, onAvery, { width, instead, failures: true });
    const failed = page.locator(".rmap-decision").getByRole("alert");
    await expect(failed).toContainText("Relationships didn’t load");
    await expect(page.getByRole("heading", { name: "No sources yet" })).toHaveCount(0);
    await fits(page);
    down = false;
    await failed.getByRole("button", { name: "Retry" }).click();
    await expect(chip(page, "Thanked")).toBeEnabled();

    down = true;
    await page.locator("#networkRefresh").click();
    const stale = page.locator("#rmapDecision").getByRole("status").filter({ hasText: "This may be out of date" });
    await expect(stale).toBeVisible();
    await expect(headline(page)).toHaveText("Thank Avery Example for their last referral.");
    await expect(chip(page, "Thanked")).toBeDisabled();
    await expect(offSystem(page)).toBeDisabled();
    await expect(brief(page)).toContainText("Refresh this source before you change it.");
    await fits(page);
    down = false;
    await stale.getByRole("button", { name: "Retry" }).click();
    await expect(chip(page, "Thanked")).toBeEnabled();
    await expect(stale).toHaveCount(0);
    assert.deepEqual(posts, []);
  });

for (const refused of [
  { status: 404, json: { error: "view_unavailable" } },
  { status: 404, contentType: "text/plain", body: "404 Not Found" },
])
  test(`an Engine without Referrals reads as updating until it answers (${refused.json ? "named" : "plain"} 404)`, async (t) => {
    let released = false;
    const instead = async (route: Route) => {
      if (released || route.request().url().includes("view=team")) return false;
      await route.fulfill(refused);
      return true;
    };
    const { page } = await open(t, "view=team", { instead, failures: true });
    await page.getByRole("tab", { name: "Referrals" }).click();
    await expect(page.getByRole("heading", { name: "Relationships is updating" })).toBeVisible();
    await expect(page.getByText("Referrals will be here shortly.")).toBeVisible();
    await fits(page);
    released = true;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(sourceLink(page, /Avery/)).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("tab", { name: "Deal team" })).toHaveAttribute("aria-selected", "true");
  });

test("a source with nothing on record is not an error, and an empty list offers one next move", async (t) => {
  const { page } = await open(t, at(vision, "lead"), { width: 390 });
  await expect(brief(page)).toContainText("Nothing on record to bring up.");
  await expect(lineageOf(page)).toContainText("No deals from Example Vision yet.");
  await expect(outcomes(page)).toHaveCount(0);
  await expect(page.locator(".rmap-figures")).toHaveText("Offered0Chosen0Referred0 0 to confirm");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await fits(page);
  await page.getByRole("button", { name: "Sources" }).click();
  await dialogs(page).locator("#sourceSearch").fill("nobody");
  await expect(page.getByRole("heading", { name: "No sources match" })).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(sourceLink(page, /Avery/)).toBeVisible();
});

test("tabs switch in place, arrows move focus, and Back returns", async (t) => {
  const { page } = await open(t, onAvery);
  await tab(page, "Referrals").focus();
  await page.keyboard.press("ArrowRight");
  await expect(tab(page, "Deal team")).toBeFocused();
  await page.keyboard.press("End");
  await expect(tab(page, "Referrals")).toBeFocused();
  await expect(page.getByRole("group", { name: "Source filters" })).toBeVisible();
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await expect(tab(page, "Deal team")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("group", { name: "Seat filters" })).toBeVisible();
  assert.doesNotMatch(page.url(), /node=/);
  await tab(page, "Referrals").click();
  await expect(page.locator("#networkSummary")).toHaveText("4 sources");
  await page.goBack();
  await page.goBack();
  await expect(headline(page)).toHaveText("Thank Avery Example for their last referral.");
});

test("a link without a role asks which one, and a link to a deal explains itself", async (t) => {
  const { page } = await open(t, `view=ref&node=party:${avery.id}`, {
    engine: example([rowOf(avery, "client")]),
    failures: true,
  });
  const roles = page.locator(".rmap-roles").getByRole("link");
  await expect(roles).toHaveCount(2);
  await roles.filter({ hasText: "Vendor" }).click();
  await expect(chip(page, "Thanked")).toBeVisible();
  await page.goto(new URL(`/relationships?mode=live&view=ref&node=deal:${id(1)}`, page.url()).href);
  await expect(page.getByRole("heading", { name: "This link doesn’t match a record" })).toBeVisible();
  await expect(page.getByText("Referrals opens a person or firm.")).toBeVisible();
  await page.getByRole("link", { name: "All sources" }).click();
  await expect(sourceLink(page, /Avery/).first()).toBeVisible();
  await page.goto(new URL(`/relationships?mode=live&${at(vision, "vendor")}`, page.url()).href);
  await expect(page.getByRole("alert")).toContainText("does not hold that role");
});

const friend = party(401, "Drew Example");
const step = id(601);
const call = id(602);
/** Answers for a record's own sections, one next step and one activity. */
const linked =
  (engine: Example) =>
  async (route: Route): Promise<boolean> => {
    const { pathname, searchParams } = new URL(route.request().url());
    const record = searchParams.get("form") === "record";
    const section = record && searchParams.get("node") === `party:${avery.id}` && searchParams.get("context");
    if (pathname.endsWith(`/evidence/contact:${call}`) || pathname.endsWith(`/evidence/contact%3A${call}`))
      await route.fulfill({
        json: {
          ...engine.evidence(`contact:${call}`),
          id: `contact:${call}`,
          sentence: "Drew asked for the example plan.",
          on: "2026-12-01",
          provenance: "Note by Dell",
        },
      });
    else if (section === "vendor")
      await route.fulfill({
        json: {
          ...engine.decision(avery.id, "vendor"),
          headline: "Avery referred 1 deal.",
          body: {
            context: "vendor",
            level: 2,
            owner: "dell",
            credit: { credited: 1, to_confirm: 3 },
            contact: null,
          },
        },
      });
    else if (section === "client")
      await route.fulfill({
        json: {
          ...engine.decision(avery.id, "client"),
          view: "team",
          headline: "Avery needs a lender.",
          body: {
            context: "client",
            how_found: null,
            referred_by: null,
            origin: null,
            seat: null,
            earlier_choices: [],
            contact: null,
          },
        },
      });
    else if (record) await route.fulfill({ status: 400, json: { error: "context_mismatch" } });
    else return false;
    return true;
  };
const readStep = (page: Page, who: typeof avery) =>
  page.route(`**/api/engine/next-steps/${step}`, (route) =>
    route.fulfill({
      json: {
        id: step,
        what: "Send the example plan",
        party: who,
        due: "2026-12-28",
        status: "open",
        cadence: "every_month",
        change_id: 4,
      } satisfies StepRead,
    }),
  );

test("a record saved without a view or role opens each role on its own view", async (t) => {
  const engine = example([rowOf(avery, "client")]);
  const { page } = await open(t, `node=party:${avery.id}`, { engine, instead: linked(engine), failures: true });
  const roles = page.locator(".rmap-roles").getByRole("link");
  await expect(roles).toHaveText(["VendorAvery referred 1 deal.", "ClientAvery needs a lender."]);
  await roles.filter({ hasText: "Client" }).click();
  await expect(tab(page, "Deal team")).toHaveAttribute("aria-selected", "true");
  assert.match(page.url(), /view=team&context=client/);
  await page.goBack();
  await roles.filter({ hasText: "Vendor" }).click();
  await expect(chip(page, "Thanked")).toBeVisible();
  const recents = () => page.evaluate(() => sessionStorage.getItem("doctorcre.quick-switcher.recents.v1") ?? "[]");
  await expect
    .poll(async () => JSON.parse(await recents())[0])
    .toEqual({
      id: `party:${avery.id}`,
      label: "Avery Example",
      kind: "Contact",
      href: `/relationships?node=party%3A${avery.id}&view=ref&context=vendor`,
    });
});

for (const width of [1440, 390])
  test(`a saved next step opens its only role with the step in focus at ${width}px`, async (t) => {
    const engine = example([rowOf(friend, "contact", { owner: null })]);
    const { page } = await open(t, "view=referrals", { width, engine, instead: linked(engine), failures: true });
    await expect(rail(page).getByRole("heading")).toHaveText(["Vendors 2", "Clients 1", "Leads 1", "Contacts 1"]);
    await readStep(page, friend);
    const focused = page.getByRole("region", { name: "Next step" });
    for (const address of [`node=party:${friend.id}&step=${step}`, `step=${step}`]) {
      await page.goto(new URL(`/relationships?mode=live&${address}`, page.url()).href);
      await expect(headline(page)).toHaveText("Nothing to follow up with Drew Example.");
      await expect(focused).toHaveText("Next stepSend the example planDue Dec 28, 2026 · Repeats · Every month");
      await expect(focused.getByRole("heading")).toBeFocused();
      const { searchParams } = new URL(page.url());
      assert.deepEqual(
        ["view", "context", "step"].map((name) => searchParams.get(name)),
        ["ref", "contact", step],
      );
    }
    await expect(page.locator(".rmap-subject")).toContainText("Drew ExampleContact");
    await expect(page.locator(".rmap-subject").getByRole("link")).toHaveCount(0);
    await fits(page);
    await page.screenshot({ path: `${shots}/step-${width}.png` });
    await page.goto(
      new URL(`/relationships?mode=live&node=party:${friend.id}&view=ref&context=contact&activity=${call}`, page.url())
        .href,
    );
    await expect(page.getByRole("region", { name: "Activity" })).toHaveText(
      "ActivityDrew asked for the example plan.Dec 1, 2026 · Note by Dell",
    );
    await tab(page, "Deal team").click();
    await expect(page.locator(".rmap-focused")).toHaveCount(0);
  });

const noTargets: IntroBook = { view: "intro", mode: "targets", groups: [], total: 0, next_cursor: null };
const noClaims: ReviewPage = { mode: "claims", item: null, remaining: 0, next_cursor: null };
/** Introductions and Deal team refuse a record that holds none of their roles, as the Engine does. */
async function onlyInReferrals(route: Route): Promise<boolean> {
  const { pathname, searchParams } = new URL(route.request().url());
  const view = searchParams.get("view");
  if (searchParams.get("mode") === "claims") await route.fulfill({ json: noClaims });
  else if (pathname.endsWith("/decision") && view !== "ref")
    await route.fulfill({ status: 400, json: { error: "context_mismatch" } });
  else if (view === "intro") await route.fulfill({ json: noTargets });
  else return false;
  return true;
}
async function opensInReferrals(page: Page, context: "contact" | "lead") {
  await expect(headline(page)).toHaveText("Nothing to follow up with Drew Example.");
  await expect(tab(page, "Referrals")).toHaveAttribute("aria-selected", "true");
  const focused = page.getByRole("region", { name: "Next step" });
  await expect(focused).toContainText("Send the example plan");
  await expect(focused.getByRole("heading")).toBeFocused();
  const { searchParams } = new URL(page.url());
  assert.deepEqual(
    ["mode", "view", "node", "context", "step"].map((name) => searchParams.get(name)),
    ["live", "ref", `party:${friend.id}`, context, step],
  );
}

for (const width of [1440, 390])
  test(`a Network or List link to a contact opens Referrals with its step in focus at ${width}px`, async (t) => {
    const engine = example([rowOf(friend, "contact", { owner: null })]);
    const { page } = await open(t, "view=ref", { width, engine, instead: onlyInReferrals, failures: true });
    await readStep(page, friend);
    for (const view of ["map", "list"]) {
      const saved = `/relationships?mode=live&view=${view}&node=party:${friend.id}&step=${step}`;
      await page.goto(new URL(saved, page.url()).href);
      await opensInReferrals(page, "contact");
    }
    await fits(page);
    await page.screenshot({ path: `${shots}/saved-step-${width}.png` });
  });

for (const context of ["contact", "lead"] as const)
  test(`Deal team hands a ${context} to Referrals with the linked step in focus`, async (t) => {
    const engine = example([rowOf(friend, context, { owner: null })]);
    const { page } = await open(t, "view=ref", { engine, instead: onlyInReferrals, failures: true });
    await readStep(page, friend);
    const saved = `/relationships?mode=live&view=teams&node=party:${friend.id}&step=${step}`;
    await page.goto(new URL(saved, page.url()).href);
    await expect(page.getByRole("heading", { name: "This record is not a client or vendor" })).toBeVisible();
    await page.getByRole("link", { name: "Open in Referrals" }).click();
    await opensInReferrals(page, context);
  });

test("a step that is gone says so and leaves its record open", async (t) => {
  const { page } = await open(t, `${onAvery}&step=${step}`, { failures: true });
  await expect(page.getByRole("alert")).toContainText("This next step didn’t load");
  await expect(chip(page, "Thanked")).toBeVisible();
});

/** Axe's color-contrast violations inside one element. */
async function unreadable(page: Page, element: Locator) {
  await page.addScriptTag({ content: axe.source });
  return element.evaluate(async (node) => {
    const run: unknown = Reflect.get(Reflect.get(window, "axe") ?? {}, "run");
    if (typeof run !== "function") throw Error("Missing axe");
    const { violations }: { violations: { nodes: { failureSummary: unknown }[] }[] } = await run(node, {
      runOnly: ["color-contrast"],
    });
    return violations.flatMap(({ nodes }) => nodes.map(({ failureSummary }) => failureSummary));
  });
}

test("the count in the Sources drawer and the date on a chosen fact stay readable in dark", async (t) => {
  const { page } = await open(t, onAvery, { width: 728, theme: "dark" });
  await page.getByRole("button", { name: "Sources" }).click();
  const count = page.getByRole("button", { name: "Set who referred each deal 7" });
  await expect(count).toBeVisible();
  assert.deepEqual(await unreadable(page, count), []);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1440, height: 900 });
  const fact = page.locator(`[id="fact-brief-thank-origin:${cedar.id}"]`);
  await fact.click();
  await expect(fact).toHaveAttribute("aria-current", "true");
  await page.mouse.move(0, 0);
  assert.deepEqual(await unreadable(page, fact), []);
});
