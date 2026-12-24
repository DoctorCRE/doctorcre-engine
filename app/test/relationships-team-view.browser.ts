import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Locator, Page, Route } from "playwright";
import type { Decision, Evidence, Exclusions, Service } from "../../shared/relationships-core-wire.ts";
import type { Candidate, SeatRow, SeatState, TeamBody, TeamBook } from "../../shared/relationships-team-wire.ts";
import { relationshipNetworkFixture } from "../src/ui/js/relationship-network-fixture.ts";
import { addressHref, readAddress } from "../src/ui/relationships/boot-address.ts";
import { earlierQuery } from "../src/ui/relationships/boot-query.ts";
import { seatBookQuery } from "../src/ui/relationships/wire.ts";
import { animationsSettled, chromium, returnToTab, settles } from "./browser-harness.ts";
import { ownedServer } from "./fixture-probe.ts";
import { seatAnswerCommand, seatChoiceCommand, seatOfferCommand } from "./fixtures/relationships-commands.ts";

const shots = "out/test-artifacts/relationships-team-view";
await mkdir(shots, { recursive: true });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const party = (n: number, name: string) => ({ id: id(n), name });
const lending = party(101, "Example Lending");
const harbor = party(102, "Harbor Example Bank");
const client = party(201, "Example Pediatrics");
const deal = party(1, "Example Pediatrics second office");
const lease = party(2, "Example Vet lease");
const market = party(301, "Example Bay");

const candidate = (n: number, name: string, firms: Candidate["firms"], missing: string[] = []): Candidate => ({
  ...party(n, name),
  firms,
  missing,
  facts: [
    {
      id: `contact:${id(n + 500)}`,
      text: `${name} closed a loan for a practice in Example Bay`,
      on: "2026-06-02",
      precision: "day",
      trust: "recorded",
      partner: "joe",
    },
  ],
});
const lenders = [
  candidate(11, "Avery Example", [lending]),
  candidate(12, "Blake Example", [lending]),
  candidate(13, "Casey Example", [harbor]),
  candidate(14, "Drew Example", []),
  candidate(15, "Emery Example", [lending, harbor]),
];
const unverified = candidate(16, "Gale Example", [harbor], ["dated work in this market"]);

const row = (on: SeatRow["deal"], service: Service, more: Partial<SeatRow> = {}): SeatRow => ({
  deal: on,
  service,
  owner: "joe",
  client,
  market,
  state: "open",
  due_on: "2026-12-30",
  steps: 2,
  provider: null,
  ...more,
});

const HEADLINES: Readonly<Record<SeatState, string>> = {
  open: "Ask Example Pediatrics about a lender.",
  wants_names: "Choose names to offer.",
  names_offered: "Wait for the client to choose.",
  chosen: "The client chose Casey Example.",
  has_own: "They have their own lender.",
  declined: "They declined help with a lender.",
};
const version = (turn: number) => String(turn).padStart(64, "0");

/** A made-up Engine that answers with the shared contract and keeps one lender seat. */
function example(rows: SeatRow[] = []) {
  const seat: {
    state: SeatState;
    turn: number;
    offers: string[][];
    provider: SeatRow["provider"];
    client: typeof client;
    /** The seat of a deal whose address names no service. */
    next: Service | null;
  } = { state: "open", turn: 1, offers: [], provider: null, client, next: "lender" };
  const lender = () => row(deal, "lender", { state: seat.state, provider: seat.provider, client: seat.client });
  const seats = () => [
    lender(),
    row(deal, "attorney", { due_on: "2027-01-05", steps: 1 }),
    row(lease, "contractor", { market: null, owner: "dell", due_on: null, client: null, steps: 1 }),
    ...rows,
  ];
  const book = (search: URLSearchParams): TeamBook => {
    const query = seatBookQuery.parse(Object.fromEntries(search));
    const found = seats().filter(
      (one) =>
        (!query.q || one.deal.name.toLowerCase().includes(query.q.toLowerCase())) &&
        (!query.kind || one.service === query.kind) &&
        (!query.owner || one.owner === query.owner),
    );
    const from = Number(query.cursor ?? 0);
    const page = found.slice(from, from + 50);
    const states = [...new Set(page.map(({ state }) => state))];
    return {
      view: "team",
      mode: "seats",
      groups: states.map((state) => ({
        state,
        count: found.filter((one) => one.state === state).length,
        rows: page.filter((one) => one.state === state),
      })),
      total: found.length,
      next_cursor: from + 50 < found.length ? String(from + 50) : null,
    };
  };
  const decision = (about: Decision<TeamBody>["subject"], left: Exclusions): Decision<TeamBody> => {
    const service = about.kind === "deal" ? (about.service ?? seat.next) : "lender";
    const shown = seats().find(
      (one) => one.service === service && (about.kind === "party" || one.deal.id === about.id),
    );
    const kept = (one: Candidate) =>
      !left.people.includes(one.id) && !one.firms.some((firm) => left.firms.includes(firm.id));
    const eligible = service === "lender" ? lenders.filter(kept) : [];
    const known = eligible.flatMap(({ firms }) => (firms.length === 1 ? firms : []));
    return {
      view: "team",
      subject: about,
      headline: service === "lender" ? HEADLINES[seat.state] : `Ask about the ${service}.`,
      reason: "The financing review is Dec 30.",
      limit: "Avery and Blake share one firm.",
      facts: [
        {
          id: `seat:${deal.id}:lender`,
          text: "The client used Casey Example last time",
          on: "2024-03-11",
          precision: "day",
          trust: "recorded",
          partner: "dell",
        },
        {
          id: `origin:${deal.id}`,
          text: "First came through an advisor",
          on: null,
          precision: "unknown",
          trust: "suggested",
          partner: null,
        },
      ],
      actions: [
        { command: "seat-answer", label: "Record the client’s answer", blocked: null },
        {
          command: "seat-offer",
          label: "Record names offered",
          blocked: seat.state === "open" ? "Ask the client first." : null,
        },
        {
          command: "seat-choice",
          label: "Record the client’s choice",
          blocked: seat.state === "open" ? "Ask the client first." : null,
        },
      ],
      version: version(seat.turn),
      body: {
        seat: shown ?? null,
        seats: seats().filter((one) => one.deal.id === deal.id),
        roster: [{ ...party(401, "Morgan Example"), role: "contractor", role_label: "Contractor", firms: [harbor] }],
        offers: seat.offers.map((names, turn) => ({
          id: id(701 + turn),
          offered_on: "2026-12-24",
          offered_by: "joe",
          names: lenders
            .filter((one) => names.includes(one.id))
            .map(({ id, name, firms }) => ({ id, name, firm: firms[0] ?? null })),
        })),
        candidates: {
          people: eligible.length,
          known_firms: new Set(known.map((firm) => firm.id)).size,
          uncertain: eligible.filter(({ firms }) => firms.length !== 1).length,
          shown: eligible.slice(0, 3),
          rest: eligible.slice(3),
          check_first: service === "lender" && kept(unverified) ? [unverified] : [],
        },
      },
    };
  };
  const evidence = (about: string): Evidence => ({
    id: about.startsWith("seat:") ? `seat:${deal.id}:lender` : `contact:${id(511)}`,
    sentence: "Example Pediatrics borrowed through Casey Example in 2024.",
    on: "2024-03-11",
    precision: "day",
    trust: "recorded",
    partner: "dell",
    provenance: "Saved by Dell from the closing call",
    disagreement: "An older note names another lender.",
    corrections: [{ command: "seat-answer", label: "Correct the answer", blocked: null }],
  });
  const save = (command: string, body: unknown) => {
    if (command === "seat-answer") {
      const { answer } = seatAnswerCommand.parse(body);
      seat.state = answer;
    } else if (command === "seat-offer") {
      seat.offers.push(seatOfferCommand.parse(body).provider_party_ids);
      seat.state = "names_offered";
    } else {
      const chosen = seatChoiceCommand.parse(body).provider_party_id;
      seat.provider = lenders.find((one) => one.id === chosen) ?? null;
      seat.state = "chosen";
    }
    seat.turn++;
  };
  const receipts = new Map<string, string>();
  return { seat, book, decision, evidence, save, receipts };
}
type Example = ReturnType<typeof example>;

async function answer(route: Route, engine: Example) {
  const request = route.request();
  const { pathname, searchParams } = new URL(request.url());
  const [, read = "", about = ""] = /\/relationships\/([^/]+)(?:\/(.+))?$/.exec(pathname) ?? [];
  if (request.method() === "POST") {
    const body = request.postDataJSON();
    const saved = engine.receipts.get(body.idempotency_key);
    if (saved) return route.fulfill({ json: { version: saved, replayed: true } });
    if (body.version !== version(engine.seat.turn))
      return route.fulfill({
        status: 409,
        json: { error: "version_conflict", current_version: version(engine.seat.turn) },
      });
    engine.save(read, body);
    engine.receipts.set(body.idempotency_key, version(engine.seat.turn));
    return route.fulfill({ json: { version: version(engine.seat.turn) } });
  }
  if (read === "book") return route.fulfill({ json: engine.book(searchParams) });
  if (read === "evidence") return route.fulfill({ json: engine.evidence(decodeURIComponent(about)) });
  const context = searchParams.get("context");
  if (context === "lead") return route.fulfill({ status: 400, json: { error: "context_mismatch" } });
  const [kind, node = ""] = (searchParams.get("node") ?? "").split(":");
  const service = seatBookQuery.shape.kind.parse(searchParams.get("service") ?? undefined);
  const subject =
    kind === "deal"
      ? ({ kind, id: node, ...(service && { service }) } as const)
      : ({ kind: "party", id: node, context: context === "vendor" ? "vendor" : "client" } as const);
  const left = { people: searchParams.getAll("exclude_people"), firms: searchParams.getAll("exclude_firms") };
  return route.fulfill({ json: engine.decision(subject, left) });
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
  await page.goto(`${server.url}/relationships?mode=live${address && `&${address}`}`);
  return { page, engine, posts };
}

const seatAddress = `view=team&node=deal:${deal.id}&context=deal&deal=${deal.id}&service=lender`;
const headline = (page: Page) => page.locator("#rmapHeadline");
const seatLink = (page: Page, name: RegExp) => page.locator("#rmapRail").getByRole("link", { name });
const sheet = (page: Page) => page.getByRole("dialog").last();
const counts = (page: Page) => page.locator(".rmap-counts");
const shownNames = (page: Page) => page.locator('[aria-labelledby="rmapCandidates"] .rmap-candidate h4 a');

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
  for (const control of await controls.all()) {
    const box = await control.boundingBox();
    assert.ok(box && box.width >= 44 && box.height >= 44, `${await control.textContent()}: ${JSON.stringify(box)}`);
  }
}

test("an address opens the earlier page only for its own links", () => {
  for (const [search, expected] of [
    ["", null],
    ["?view=team", null],
    [`?${seatAddress}&q=Example`, null],
    ["?view=intro&context=lead&node=party:1", "view=map&node=party%3A1"],
    ["?view=ref&deal=1&service=lender", "view=referrals"],
    ["?view=teams&deal=deal:1", "view=teams&deal=deal%3A1"],
    ["?view=list&kind=vendor", "view=list&kind=vendor"],
    ["?node=party:1", "node=party%3A1"],
    ["?node=party:1&step=2", "node=party%3A1&step=2"],
    ["?view=team&node=party:1&activity=2", "node=party%3A1&activity=2"],
  ] as const)
    assert.equal(earlierQuery(search), expected, search);
});

test("an address names its seat and filters, and refuses parts that disagree", () => {
  const seat = { kind: "deal", id: deal.id, service: "lender" } as const;
  const from = `?view=team&mode=live&node=party:${client.id}&context=client&deal=${deal.id}&service=lender`;
  assert.deepEqual(readAddress(from).place, {
    kind: "record",
    about: { kind: "party", id: client.id, context: "client" },
    seat: { deal_id: deal.id, service: "lender" },
  });
  const href = addressHref(from, { kind: "record", about: seat }, { q: "a b", kind: "title", owner: "dell" });
  const again = readAddress(new URL(href, "https://example.test").search);
  assert.match(href, /mode=live/);
  assert.deepEqual(again, {
    place: { kind: "record", about: seat },
    filters: { q: "a b", kind: "title", owner: "dell" },
  });
  assert.doesNotMatch(addressHref(from, { kind: "list" }, {}), /node|deal|service|context/);
  assert.deepEqual(readAddress(`?view=team&node=party:${client.id}`).place, { kind: "role", party: client.id });
  for (const search of [
    "node=deal:example",
    `node=deal:${deal.id}&context=client`,
    `node=deal:${deal.id}&deal=${lease.id}`,
    `node=party:${client.id}&context=deal`,
    `node=party:${client.id}&context=client&service=lender`,
    `node=party:${client.id}&context=client&deal=${deal.id}`,
    `node=party:${client.id}&context=client&deal=${deal.id}&service=architect`,
    `node=party:${client.id}:lender&context=client`,
    "node=party:example",
  ])
    assert.deepEqual(readAddress(search).place, { kind: "invalid" }, search);
  assert.deepEqual(readAddress("?kind=architect&owner=example&q=%20"), {
    place: { kind: "list" },
    filters: { q: undefined, kind: undefined, owner: undefined },
  });
});

for (const width of [1440, 728, 390])
  for (const theme of ["light", "dark"] as const)
    test(`a partner works one seat from question to choice at ${width}px in ${theme}`, async (t) => {
      const { page, engine, posts } = await open(t, "view=team", { width, theme });
      const phone = width === 390;
      const capture = (name: string) => page.screenshot({ path: `${shots}/${name}-${width}-${theme}.png` });
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(
        seatLink(page, /second office Lender · Example Bay Client not asked Due Dec 30, 2026/),
      ).toBeVisible();
      await expect(seatLink(page, /Vet lease Contractor · market unknown.*No due date · Dell/)).toBeVisible();
      await expect(page.locator("#networkSummary")).toHaveText("3 seats");
      await fits(page);
      if (phone) assert.ok(((await page.locator("#seatSearch").boundingBox())?.width ?? 0) > 300, "search has room");
      await capture("list");

      const first = seatLink(page, /Lender/);
      await first.focus();
      await page.keyboard.press("Enter");
      await expect(headline(page)).toHaveText(HEADLINES.open);
      await expect(page.locator("#rmapRail")).toBeVisible({ visible: width === 1440 });
      await expect(page.locator("#rmapEvidence")).toHaveCount(width === 1440 ? 1 : 0);
      if (width === 1440) await expect(first).toBeFocused();
      else await expect(headline(page)).toBeFocused();
      await expect(counts(page)).toHaveText("5 people · 2 known firms · 2 with firm uncertain");
      await expect(shownNames(page)).toHaveText(["Avery Example", "Blake Example", "Casey Example"]);
      await expect(page.getByText("Avery Example and Blake Example are at one firm, Example Lending.")).toBeVisible();
      await expect(page.getByRole("region", { name: /Check first/ })).toContainText(
        "Missing: dated work in this market",
      );
      await expect(page.locator(".rmap-actions .v2-btn--primary")).toHaveText("Record the client’s answer");
      await expect(page.getByRole("button", { name: "Record names offered" })).toBeDisabled();
      await expect(page.locator("#rmapBlocked")).toHaveText("Ask the client first.");
      await fits(page);
      if (phone) await touchable(page.locator(".rmap-actions .v2-btn, .rmap-fact, #whoElse"));
      await capture("seat");

      const fact = page.locator(`[id="fact-decision-seat:${deal.id}:lender"]`);
      await fact.focus();
      await page.keyboard.press("Enter");
      const evidence = width === 1440 ? page.getByRole("complementary", { name: "Evidence" }) : sheet(page);
      await expect(evidence).toContainText("borrowed through Casey Example in 2024");
      await expect(evidence).toContainText("Saved by Dell from the closing call");
      await expect(evidence).toContainText("An older note names another lender.");
      await fits(page);
      await capture("evidence");
      await evidence.getByRole("button", { name: "Correct the answer" }).click();
      await expect(sheet(page)).toContainText("What did the client say?");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(width === 1440 ? 0 : 1);
      await expect(evidence.getByRole("button", { name: "Correct the answer" })).toBeFocused();
      if (width !== 1440) {
        await page.keyboard.press("Escape");
        await expect(fact).toBeFocused();
        if (phone) {
          await fact.click();
          const box = await sheet(page).boundingBox();
          assert.ok(
            box && box.x === 0 && box.width === 390 && Math.round(box.y + box.height) === 900,
            "a bottom sheet",
          );
          await touchable(sheet(page).getByRole("button"));
          await page.keyboard.press("Escape");
        }
      }

      await page.getByRole("button", { name: "Record the client’s answer" }).click();
      await expect(sheet(page).getByRole("button", { name: "Record answer" })).toBeDisabled();
      await sheet(page).getByRole("radio", { name: "They want names" }).check();
      await fits(page);
      if (phone) await touchable(sheet(page).locator("button, label"));
      await capture("answer");
      assert.equal(posts.length, 0, "opening and choosing save nothing");
      await sheet(page).getByRole("button", { name: "Record answer" }).click();
      await expect(headline(page)).toHaveText(HEADLINES.wants_names);
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(page.locator("#open-seat-answer")).toBeFocused();

      await page.getByRole("button", { name: "Record names offered" }).click();
      const names = sheet(page).getByRole("checkbox");
      await expect(names).toHaveCount(5);
      await expect(sheet(page)).not.toContainText("Gale Example");
      for (const n of [0, 1, 2]) await names.nth(n).check();
      await expect(names.nth(3)).toBeDisabled();
      await names.nth(2).uncheck();
      await fits(page);
      await capture("offer");
      await sheet(page).getByRole("button", { name: "I offered these names" }).click();
      await expect(headline(page)).toHaveText(HEADLINES.names_offered);
      assert.deepEqual(engine.seat.offers, [[id(11), id(12)]]);
      await expect(page.getByRole("region", { name: "Names offered", exact: true })).toContainText(
        "Dec 24, 2026 · Joe",
      );

      await page.getByRole("button", { name: "Record the client’s choice" }).click();
      await expect(sheet(page).getByRole("group", { name: "Names you offered" }).getByRole("radio")).toHaveCount(2);
      await sheet(page).getByRole("group", { name: "Someone else" }).getByRole("radio", { name: /Casey/ }).check();
      await fits(page);
      await sheet(page).getByRole("button", { name: "Record choice" }).click();
      await expect(headline(page)).toHaveText(HEADLINES.chosen);
      assert.deepEqual(
        posts.map((path) => path.split("/").at(-1)),
        ["seat-answer", "seat-offer", "seat-choice"],
      );
      await capture("chosen");
    });

for (const width of [1440, 728, 390])
  test(`leaving people out compares at once, and Back restores the seat at ${width}px`, async (t) => {
    const many = Array.from({ length: 70 }, (_, n) =>
      row(party(1000 + n, `Example practice ${String(n).padStart(2, "0")}`), "title", { owner: "dell" }),
    );
    const { page, posts } = await open(t, "view=team", { width, engine: example(many) });
    await page.locator("#seatOwner").selectOption("dell");
    await expect(page.locator("#networkSummary")).toHaveText("71 seats");
    await page.locator("#moreSeats").click();
    await expect(page.locator("#rmapRail .rmap-seat")).toHaveCount(71);
    const far = seatLink(page, /Example practice 65/);
    await far.scrollIntoViewIfNeeded();
    await far.click();
    await expect(headline(page)).toHaveText("Ask about the title.");
    await page.goBack();
    await expect(far).toBeFocused();
    await expect(far).toBeInViewport();
    await expect(page.locator("#seatOwner")).toHaveValue("dell");
    await page.reload();
    await expect(far).toBeFocused();
    await expect(far).toBeInViewport();

    await page.locator("#seatOwner").selectOption("");
    await page.locator("#seatSearch").fill("second office");
    await expect(page.locator("#networkSummary")).toHaveText("2 seats");
    await seatLink(page, /Lender/).click();
    await expect(counts(page)).toHaveText("5 people · 2 known firms · 2 with firm uncertain");

    await page.getByRole("button", { name: "Leave out Avery Example" }).click();
    await expect(page.getByRole("heading", { name: "Who can be offered" })).toBeFocused();
    await expect(shownNames(page)).toHaveText(["Blake Example", "Casey Example", "Drew Example"]);
    await page.getByRole("button", { name: "Restore Avery Example" }).click();

    await page.locator("#whoElse").click();
    await sheet(page).getByRole("checkbox", { name: "Avery Example" }).check();
    await expect(counts(page)).toHaveText("4 people · 2 known firms · 2 with firm uncertain");
    await expect(shownNames(page)).toHaveText(["Blake Example", "Casey Example", "Drew Example"]);
    await sheet(page).getByRole("checkbox", { name: "Avery Example" }).uncheck();
    await sheet(page).getByRole("checkbox", { name: "Example Lending", exact: true }).check();
    await expect(counts(page)).toHaveText("2 people · 1 known firm · 1 with firm uncertain");
    await fits(page);
    await page.keyboard.press("Escape");
    await expect(page.locator("#whoElse")).toBeFocused();
    const restore = page.getByRole("button", { name: "Restore Example Lending" });
    await expect(restore).toBeVisible();
    assert.doesNotMatch(page.url(), /exclude/, "a shared link never names who was left out");
    await fits(page);
    if (width === 390) await touchable(page.getByRole("button", { name: "Restore all" }));
    await page.screenshot({ path: `${shots}/left-out-${width}.png` });

    await page.locator("#other-seat-00000000-0000-4000-8000-000000000001-attorney").click();
    await expect(headline(page)).toHaveText("Ask about the attorney.");
    await expect(restore).toHaveCount(0);
    await page.goBack();
    await expect(headline(page)).toHaveText(HEADLINES.open);
    await expect(shownNames(page)).toHaveText(["Casey Example", "Drew Example"]);
    await expect(page.locator("#other-seat-00000000-0000-4000-8000-000000000001-attorney")).toBeFocused();

    await page.reload();
    await expect(restore).toBeVisible();
    await expect(page.locator("#other-seat-00000000-0000-4000-8000-000000000001-attorney")).toBeFocused();
    await restore.click();
    await expect(counts(page)).toHaveText("5 people · 2 known firms · 2 with firm uncertain");

    await page.getByRole("link", { name: "All seats" }).click();
    await expect(seatLink(page, /Lender/)).toBeFocused();
    await expect(page.locator("#seatSearch")).toHaveValue("second office");
    assert.deepEqual(posts, [], "comparing saves nothing");
  });

for (const width of [1440, 728, 390])
  test(`a read-only session compares but cannot save at ${width}px`, async (t) => {
    const { page, posts } = await open(t, seatAddress, { width, readOnly: true });
    await expect(headline(page)).toHaveText(HEADLINES.open);
    for (const action of await page.locator(".rmap-actions button").all()) await expect(action).toBeDisabled();
    await expect(page.locator("#rmapBlocked")).toContainText("Changes are not saved in read-only view.");
    await expect(page.locator("#networkSummary")).toContainText("Read-only view");
    await page.locator("#whoElse").click();
    await sheet(page).getByRole("checkbox", { name: "Harbor Example Bank", exact: true }).check();
    await expect(counts(page)).toHaveText("3 people · 1 known firm · 1 with firm uncertain");
    await page.keyboard.press("Escape");
    await page.locator(`[id="fact-decision-seat:${deal.id}:lender"]`).click();
    await expect(page.getByRole("button", { name: "Correct the answer" })).toBeDisabled();
    if (width !== 1440) await page.keyboard.press("Escape");
    await page.getByRole("link", { name: "All seats" }).click();
    await page.locator("#seatSearch").fill("vet");
    await expect(page.locator("#networkSummary")).toHaveText("1 seat · Read-only view");
    assert.deepEqual(posts, []);
  });

test("an Engine without these routes reads as updating, and the earlier views still open", async (t) => {
  let released = false;
  const instead = async (route: Route) => {
    if (released) return false;
    await route.fulfill({ status: 404, contentType: "text/plain", body: "404 Not Found" });
    return true;
  };
  const { page } = await open(t, seatAddress, { instead, failures: true });
  await expect(page.getByRole("heading", { name: "Relationships is updating" })).toBeVisible();
  await fits(page);
  released = true;
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(headline(page)).toHaveText(HEADLINES.open);
  released = false;
  await page.reload();
  await expect(page.getByRole("heading", { name: "Relationships is updating" })).toBeVisible();
  await page.locator("#tab-team").focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "Introductions" })).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("tab", { name: "Referrals" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#referralsTab")).toHaveAttribute("aria-selected", "true");
  await page.locator("#networkDealTeam").click();
  await expect(page.locator("#rmapPanel")).toBeVisible();
});

for (const width of [1440, 390])
  test(`a failed first read offers Retry, and a failed refresh keeps the seat at ${width}px`, async (t) => {
    let down = true;
    const instead = async (route: Route) => {
      if (down) await route.fulfill({ status: 503, json: { error: "unavailable" } });
      return down;
    };
    const { page, posts } = await open(t, seatAddress, { width, instead, failures: true });
    const failed = page.getByRole("alert").filter({ hasText: "Relationships didn’t load" });
    await expect(failed).toBeVisible();
    down = false;
    await failed.getByRole("button", { name: "Retry" }).click();
    await expect(headline(page)).toHaveText(HEADLINES.open);

    down = true;
    await page.locator("#networkRefresh").click();
    const stale = page.locator("#rmapDecision").getByRole("status").filter({ hasText: "This may be out of date" });
    await expect(stale).toBeVisible();
    await expect(headline(page)).toHaveText(HEADLINES.open);
    await expect(page.locator("#open-seat-answer")).toBeDisabled();
    await expect(page.locator("#rmapBlocked")).toContainText("Refresh this seat before you change it.");
    down = false;
    await stale.getByRole("button", { name: "Retry" }).click();
    await expect(page.locator("#open-seat-answer")).toBeEnabled();
    await expect(stale).toHaveCount(0);
    assert.deepEqual(posts, []);
  });

test("a conflict keeps the partner’s choice, shows the new fact, and saves on the next try", async (t) => {
  const { page, engine, posts } = await open(t, seatAddress, { width: 390, failures: true });
  await page.locator("#open-seat-answer").click();
  await sheet(page).getByRole("radio", { name: "They declined help" }).check();
  engine.save("seat-answer", {
    idempotency_key: id(900),
    version: version(1),
    deal_id: deal.id,
    service: "lender",
    answer: "wants_names",
  });
  await sheet(page).getByRole("button", { name: "Record answer" }).click();
  const refused = sheet(page).getByRole("alert");
  await expect(refused).toContainText("This changed since you opened it.");
  await expect(refused).toContainText(`Now: ${HEADLINES.wants_names}`);
  await expect(sheet(page).getByRole("radio", { name: "They declined help" })).toBeChecked();
  await fits(page);
  await sheet(page).getByRole("button", { name: "Record answer" }).click();
  await expect(headline(page)).toHaveText(HEADLINES.declined);
  assert.equal(posts.length, 2);
});

type Sent = { idempotency_key: string; version: string; service: Service };
/** Records every save. While `lose` holds, a save lands and its reply does not. */
function losing(engine: Example, lose: { replies: boolean }) {
  const sent: Sent[] = [];
  const instead = async (route: Route) => {
    if (route.request().method() !== "POST") return false;
    const body = route.request().postDataJSON();
    sent.push(body);
    if (!lose.replies) return false;
    const command = new URL(route.request().url()).pathname.split("/").at(-1) ?? "";
    if (body.version === version(engine.seat.turn)) {
      engine.save(command, body);
      engine.receipts.set(body.idempotency_key, version(engine.seat.turn));
    }
    await route.fulfill({ status: 503, json: { error: "unavailable" } });
    return true;
  };
  return { sent, instead };
}

test("a refresh behind an open answer never moves it to a new client", async (t) => {
  const engine = example();
  const { sent, instead } = losing(engine, { replies: false });
  const { page } = await open(t, seatAddress, { width: 390, engine, instead, failures: true });
  await page.locator("#open-seat-answer").click();
  await sheet(page).getByRole("radio", { name: "They declined help" }).check();
  engine.seat.client = party(202, "Example Dental");
  engine.seat.turn++;
  await returnToTab(page);
  await expect(page.locator(".rmap-subject")).toContainText("Example Dental");
  const record = sheet(page).getByRole("button", { name: "Record answer" });
  await record.click();
  const refused = sheet(page).getByRole("alert");
  await expect(refused).toContainText("This changed since you opened it.");
  await expect(refused).toContainText(`Now: ${HEADLINES.open}`);
  await expect(refused).toContainText("The client is now Example Dental.");
  await fits(page);
  await page.screenshot({ path: `${shots}/new-client.png` });
  assert.deepEqual(
    sent.map((one) => one.version),
    [version(1)],
  );
  assert.equal(engine.seat.state, "open", "the first client's answer is not saved for the second");
  await expect(sheet(page).getByRole("radio", { name: "They declined help" })).toBeChecked();

  engine.seat.client = party(203, "Example Vision");
  engine.seat.turn++;
  await returnToTab(page);
  await expect(page.locator(".rmap-subject")).toContainText("Example Vision");
  await record.click();
  await settles(() => assert.equal(sent.length, 2));
  assert.equal(sent[1]?.version, version(2), "a second change needs its own review");
  await expect(refused).toContainText("Example Vision");
  await record.click();
  await expect(headline(page)).toHaveText(HEADLINES.declined);
  assert.equal(sent[2]?.version, version(3));
});

test("a draft stays on the seat it was opened on when the deal moves to another need", async (t) => {
  const engine = example();
  const { sent, instead } = losing(engine, { replies: false });
  const address = `view=team&node=deal:${deal.id}&context=deal`;
  const { page } = await open(t, address, { engine, instead, failures: true });
  await page.locator("#open-seat-answer").click();
  await sheet(page).getByRole("radio", { name: "They declined help" }).check();
  engine.seat.next = "attorney";
  engine.seat.turn++;
  await returnToTab(page);
  await expect(headline(page)).toHaveText("Ask about the attorney.");
  for (const count of [1, 2]) {
    await sheet(page).getByRole("button", { name: "Record answer" }).click();
    await settles(() => assert.equal(sent.length, count));
    await expect(sheet(page).getByRole("alert")).toContainText("This changed since you opened it.");
    await expect(sheet(page).getByRole("alert")).not.toContainText("Now:");
  }
  assert.deepEqual(
    sent.map((one) => [one.service, one.version]),
    [
      ["lender", version(1)],
      ["lender", version(1)],
    ],
  );
  engine.seat.next = null;
  await returnToTab(page);
  await expect(page.locator(".rmap-actions button")).toHaveCount(0);
  await expect(sheet(page).getByRole("radio", { name: "They declined help" })).toBeChecked();
});

test("a retry after a lost reply repeats the first offer, and changed names wait for a review", async (t) => {
  const engine = example();
  engine.seat.state = "wants_names";
  const lose = { replies: true };
  const { sent, instead } = losing(engine, lose);
  const { page } = await open(t, seatAddress, { engine, instead, failures: true });
  const offer = async (...names: string[]) => {
    await page.locator("#open-seat-offer").click();
    for (const name of names) await sheet(page).getByRole("checkbox", { name }).check();
  };
  const submit = sheet(page).getByRole("button", { name: /^I offered/ });
  await offer("Avery Example", "Casey Example");
  await submit.click();
  await expect(sheet(page).getByRole("alert")).toContainText(`Now: ${HEADLINES.names_offered}`);
  lose.replies = false;
  await submit.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1], sent[0]);
  assert.deepEqual(engine.seat.offers, [[id(11), id(13)]]);

  lose.replies = true;
  await offer("Avery Example");
  await submit.click();
  await expect(sheet(page).getByRole("alert")).toContainText("unavailable right now");
  lose.replies = false;
  await sheet(page).getByRole("checkbox", { name: "Blake Example" }).check();
  await submit.click();
  await expect(sheet(page).getByRole("alert")).toContainText("This changed since you opened it.");
  assert.notEqual(sent[3]?.idempotency_key, sent[2]?.idempotency_key);
  assert.equal(engine.seat.offers.length, 2, "changed names add nothing unseen");
  await submit.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  assert.deepEqual(engine.seat.offers.at(-1), [id(11), id(12)]);
});

test("a lost answer retries the same save, and a changed choice is a new one", async (t) => {
  let down = false;
  const sent: { idempotency_key: string; answer: string }[] = [];
  const instead = async (route: Route) => {
    if (route.request().method() !== "POST") {
      if (down) await route.fulfill({ status: 503, json: { error: "unavailable" } });
      return down;
    }
    sent.push(route.request().postDataJSON());
    await route.fulfill({ status: 503, json: { error: "unavailable" } });
    return true;
  };
  const { page } = await open(t, seatAddress, { instead, failures: true });
  await page.locator("#open-seat-answer").click();
  const record = async (name: string, count: number) => {
    await sheet(page).getByRole("radio", { name }).check();
    await sheet(page).getByRole("button", { name: "Record answer" }).click();
    await settles(() => assert.equal(sent.length, count));
    await expect(sheet(page).getByRole("alert")).toContainText("Relationships is unavailable right now.");
    await expect(sheet(page).getByRole("alert")).not.toContainText("Now:");
  };
  await record("They want names", 1);
  await record("They want names", 2);
  await record("They declined help", 3);
  const keys = sent.map((one) => one.idempotency_key);
  assert.equal(keys[0], keys[1]);
  assert.notEqual(keys[1], keys[2]);

  down = true;
  await sheet(page).getByRole("button", { name: "Record answer" }).click();
  await expect(sheet(page)).toContainText("Refresh this seat before you change it.");
  await page.keyboard.press("Escape");
  await expect(page.locator("#open-seat-answer")).toBeDisabled();
  await expect(headline(page)).toBeFocused();
});

test("an empty list is not an error and offers one next move", async (t) => {
  const empty = { view: "team", mode: "seats", groups: [], total: 0, next_cursor: null } satisfies TeamBook;
  let none = false;
  const instead = async (route: Route) => {
    if (none) await route.fulfill({ json: empty });
    return none;
  };
  const { page } = await open(t, "view=team&q=nobody", { width: 390, instead });
  await expect(page.getByRole("heading", { name: "No seats match" })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(seatLink(page, /Lender/)).toBeVisible();
  await expect(page.locator("#seatSearch")).toHaveValue("");
  none = true;
  await page.locator("#networkRefresh").click();
  await expect(page.getByRole("heading", { name: "No open seats" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open Deals" })).toBeVisible();
  await fits(page);
});

test("a party with two roles asks which one without a failed read", async (t) => {
  const { page } = await open(t, `view=team&node=party:${client.id}`);
  await expect(page.getByRole("heading", { name: "Which role?" })).toBeVisible();
  const roles = page.locator(".rmap-roles").getByRole("link");
  await expect(roles).toHaveCount(2);
  await fits(page);
  await roles.filter({ hasText: "Client" }).click();
  await expect(headline(page)).toHaveText(HEADLINES.open);
  assert.equal(new URL(page.url()).searchParams.get("context"), "client");
  await page.goBack();
  await expect(roles).toHaveCount(2);
});

test("a link whose person and role disagree explains itself", async (t) => {
  const { page } = await open(t, `view=team&node=party:${client.id}&context=lead`, { failures: true });
  await expect(page.getByRole("alert")).toContainText("does not hold that role");
  await page.getByRole("alert").getByRole("link", { name: "All seats" }).click();
  await expect(seatLink(page, /Lender/)).toBeVisible();
});

for (const width of [1440, 390])
  test(`earlier links keep opening the earlier page at ${width}px`, async (t) => {
    const { page } = await open(t, "view=list", { width });
    await expect(page.locator("#listTab")).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#networkNodes [data-node]").first()).toBeVisible();
    await expect(page.locator("#rmapPanel")).toHaveCount(0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    const node = "node=party:demo-lender";
    for (const [address, tab] of [
      [`${node}&step=${id(1)}`, "mapTab"],
      [`${node}&activity=${id(1)}`, "mapTab"],
      ["view=intro", "mapTab"],
      ["view=teams", "teamsTab"],
      ["view=referrals", "referralsTab"],
      ["view=ref", "referralsTab"],
    ] as const) {
      await page.goto(new URL(`/relationships?mode=live&${address}`, page.url()).href);
      await expect(page.locator(`#${tab}`)).toHaveAttribute("aria-selected", "true");
    }
  });
