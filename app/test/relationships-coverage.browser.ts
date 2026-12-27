import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test, { after, type TestContext } from "node:test";
import { expect } from "@playwright/test";
import { build } from "esbuild";
import type { Locator, Page, Route } from "playwright";
import { z } from "zod";
import type { Decision, Named, RelationshipRefusal, Service } from "../../shared/relationships-core-wire.ts";
import type { CoverageBook, OriginReviewItem, OriginReviewPage } from "../../shared/relationships-coverage-wire.ts";
import { type DealOriginCommand, type Origin, originKinds } from "../../shared/relationships-origin-wire.ts";
import type { RecordBody } from "../../shared/relationships-record-wire.ts";
import { animationsSettled, chromium } from "./browser-harness.ts";
import { ownedServer } from "./fixture-probe.ts";

const shots = "out/test-artifacts/relationships-coverage";
await mkdir(shots, { recursive: true });
const { url: origin, stop } = await ownedServer();
after(stop);

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const version = (n: number) => String(n).padStart(64, "0");
const named = (n: number, name: string): Named => ({ id: id(n), name });
const bayside = named(1, "Example Bayside Lending");
const harbor = named(2, "Example Harbor Capital");
const summit = named(3, "Example Summit Bank");
const avery = named(10, "Avery Example");
const blake = named(11, "Blake Example");
const market = named(20, "Example County");

const base = { idempotency_key: z.uuid(), version: z.string().regex(/^[0-9a-f]{64}$/), deal_id: z.guid() };
const originBody = z.union([
  z.strictObject({
    ...base,
    kind: z.literal("referred"),
    source_party_id: z.guid(),
    introduction_id: z.guid().optional(),
  }),
  z.strictObject({ ...base, kind: z.enum(originKinds).exclude(["referred", "unanswered"]) }),
]) satisfies z.ZodType<DealOriginCommand>;

/** One open seat and the firms where it has an eligible name. */
type Seat = { deal: Named; service: Service; firms: Named[] };
const seats: Seat[] = [
  { deal: named(31, "Example Dental lease"), service: "lender", firms: [bayside] },
  { deal: named(32, "Example Vet purchase"), service: "attorney", firms: [bayside] },
  { deal: named(33, "Example Pediatrics lease"), service: "lender", firms: [bayside] },
  { deal: named(34, "Example Eye Care lease"), service: "title", firms: [harbor, summit] },
  { deal: named(35, "Example Ortho lease"), service: "inspector", firms: [] },
];

const itemOf = (n: number, more: Partial<Origin> = {}): OriginReviewItem => {
  const deal = named(40 + n, `Example Practice ${n} lease`);
  const client = named(50 + n, `Example Practice ${n}`);
  return {
    deal,
    client,
    facts: [
      {
        id: `contact:${id(60 + n)}`,
        text: `Example Practice ${n} called Dell`,
        on: "2026-11-02",
        precision: "day",
        trust: "observed",
        partner: "dell",
      },
    ],
    origin: {
      deal,
      client,
      kind: "unanswered",
      source: null,
      introduction_id: null,
      suggestions: [],
      has_earlier_deal: false,
      version: version(n),
      ...more,
    },
  };
};
const introduction = id(70);
const suggested = (source: Named, introduction_id: string | null): Origin["suggestions"][number] => ({
  source,
  introduction_id,
  fact: {
    id: `origin:${id(41)}`,
    text: `${source.name} introduced Example Practice 1`,
    on: "2026-10-05",
    precision: "day",
    trust: "suggested",
    partner: null,
  },
});

type Example = {
  seats: Seat[];
  /** Whether a firm left out also leaves the list. */
  dropsExcluded: boolean;
  /** Firms on each page. */
  pageSize: number;
  items: OriginReviewItem[];
  /** Answers already saved, which the queue leaves out. */
  saved: Origin[];
  answered: number;
  resolved: number;
};
const example = (more: Partial<Example> = {}): Example => ({
  seats,
  dropsExcluded: false,
  pageSize: 10,
  items: [
    itemOf(1, { suggestions: [suggested(avery, introduction), suggested(blake, null)] }),
    itemOf(2, { has_earlier_deal: true }),
    itemOf(3),
    itemOf(4),
  ],
  saved: [],
  answered: 2,
  resolved: 1,
  ...more,
});

function coverageOf(engine: Example, query: URLSearchParams): CoverageBook {
  const out = query.getAll("exclude_firms");
  const left = (seat: Seat) => seat.firms.filter((firm) => !out.includes(firm.id));
  const q = query.get("q") ?? "";
  const all = [bayside, harbor, summit].filter(
    (firm) =>
      firm.name.includes(q) &&
      engine.seats.some((seat) => seat.firms.includes(firm)) &&
      !(engine.dropsExcluded && out.includes(firm.id)),
  );
  const from = Number(query.get("cursor") ?? 0);
  const affected = engine.seats.flatMap((seat) =>
    left(seat).length > 0 ? [] : [{ seat, status: seat.firms.length > 0 ? ("lost" as const) : "already_empty" }],
  );
  return {
    view: "team",
    mode: "coverage",
    firms: all.slice(from, from + engine.pageSize).map((firm) => {
      const dependent = engine.seats.filter((seat) => seat.firms.includes(firm));
      return {
        firm,
        seats_dependent: dependent.length,
        seats_lost_if_excluded: dependent.filter((seat) => left(seat).every((one) => one === firm)).length,
        deals_dependent: new Set(dependent.map((seat) => seat.deal.id)).size,
        deals_lost_if_excluded: new Set(
          dependent.filter((seat) => left(seat).every((one) => one === firm)).map((seat) => seat.deal.id),
        ).size,
      };
    }),
    impact: {
      lost: affected.filter(({ status }) => status === "lost").length,
      already_empty: affected.filter(({ status }) => status !== "lost").length,
      deals: affected.map(({ seat: { deal, service }, status }) => ({
        deal,
        service,
        status: status === "lost" ? "lost" : "already_empty",
        client: null,
        market,
        due_on: status === "lost" ? "2026-12-30" : null,
      })),
    },
    total: all.length,
    next_cursor: from + engine.pageSize < all.length ? String(from + engine.pageSize) : null,
  };
}

function originsOf({ items, answered, resolved }: Example, cursor: string | null): OriginReviewPage {
  const item = items.find(({ deal }) => !cursor || deal.id > cursor) ?? null;
  return {
    mode: "origins",
    item,
    remaining: items.length,
    answered,
    resolved,
    total: items.length + answered,
    next_cursor: item && item !== items.at(-1) ? item.deal.id : null,
  };
}

function recordOf({ saved }: Example, node: string | null): Decision<RecordBody> {
  const answer = saved.find(({ deal }) => `deal:${deal.id}` === node);
  assert.ok(answer, `${node} has a saved answer`);
  return {
    view: "team",
    subject: { kind: "deal", id: answer.deal.id },
    headline: "Nothing is needed now",
    reason: "No service needs a name.",
    limit: null,
    facts: [],
    actions: [],
    version: version(80),
    body: { context: "deal", origin: answer, seat: null, seats: [], roster: [] },
  };
}

/** The other partner answers the first deal, so the queue starts at the next one. */
function answeredFirst(engine: Example, answer: Partial<Origin>) {
  const [first, ...rest] = engine.items;
  assert.ok(first);
  engine.items = rest;
  engine.saved = [{ ...first.origin, ...answer }];
}

function save(engine: Example, body: unknown) {
  const { deal_id, kind } = originBody.parse(body);
  engine.items = engine.items.filter(({ deal }) => deal.id !== deal_id);
  engine.answered += 1;
  if (kind !== "unknown" && kind !== "disputed") engine.resolved += 1;
  return { version: version(90) };
}

// Holds what the page holds: the filters, who is left out, the seat opened and the open sheet.
const { outputFiles } = await build({
  stdin: {
    contents: `
      import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
      import { useState } from "react";
      import { createRoot } from "react-dom/client";
      import AttributeOrigins from "./src/ui/relationships/attribute-origins.tsx";
      import { createRelationshipsClient } from "./src/ui/relationships/client.ts";
      import Coverage from "./src/ui/relationships/coverage.tsx";
      const { readOnly, leftOut, filters: asked } = JSON.parse(window.coverageSetup);
      const api = createRelationshipsClient((path, init) => fetch(path, init));
      function Host() {
        const cache = useQueryClient();
        const [excluded, setExcluded] = useState(leftOut);
        const [filters, setFilters] = useState(asked);
        const [opened, setOpened] = useState("");
        const [reviewing, setReviewing] = useState(false);
        const refresh = () => cache.refetchQueries({ queryKey: ["relationships"], type: "active" });
        return (
          <div className="rmap" data-place="record">
            <div className="rmap-actions">
              <button type="button" className="v2-btn" onClick={() => setReviewing(true)}>Attribute origins</button>
              <button type="button" className="v2-btn" onClick={refresh}>Refresh all</button>
              <output>{opened}</output>
            </div>
            <Coverage
              api={api}
              filters={filters}
              excluded={excluded}
              onExclude={setExcluded}
              hrefOf={({ deal, service }) => "/relationships?view=team&node=deal:" + deal.id + "&service=" + service}
              onSeat={(event, { deal, service }) => {
                event.preventDefault();
                setOpened(deal.name + " " + service);
              }}
              all={<a href="/relationships?view=team">All seats</a>}
              onClear={() => setFilters({})}
            />
            {reviewing && (
              <AttributeOrigins
                api={api}
                off={readOnly ? "Changes are not saved in read-only view." : null}
                refresh={refresh}
                onClose={() => setReviewing(false)}
              />
            )}
          </div>
        );
      }
      const page = document.getElementById("relationshipsPage");
      const host = document.createElement("div");
      host.className = page.className;
      page.replaceWith(host);
      createRoot(host).render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <Host />
        </QueryClientProvider>,
      );
    `,
    loader: "tsx",
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: "esm",
  platform: "browser",
  target: "es2022",
  jsx: "automatic",
  external: ["*.generated.js"],
  define: { "process.env.NODE_ENV": '"production"' },
});
const [hostScript] = outputFiles;
assert.ok(hostScript);
const hostSource = hostScript.text;

type Setup = {
  width?: number;
  theme?: "light" | "dark";
  readOnly?: boolean;
  engine?: Example;
  leftOut?: { people: string[]; firms: string[] };
  filters?: { q?: string };
  /** Refuses or fails the next saves, in order. */
  refusals?: (RelationshipRefusal | "down")[];
  /** The read that fails from the start. */
  down?: "book" | "review" | "decision";
  /** Expected failures, which Chromium logs. */
  failures?: boolean;
};

async function open(
  t: TestContext,
  {
    width = 1440,
    theme = "light",
    readOnly = false,
    engine = example(),
    leftOut = { people: [], firms: [] },
    filters = {},
    refusals = [],
    down,
    failures = false,
  }: Setup = {},
) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
  await page.clock.setFixedTime("2026-12-24T18:00:00Z");
  await page.addInitScript(
    (chosen) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme: chosen })),
    theme,
  );
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !(failures && /Failed to load resource/.test(message.text())))
      problems.push(message.text());
  });
  await page.route("https://**", (route) => {
    problems.push(`external request ${route.request().url()}`);
    return route.abort();
  });
  t.after(() => assert.deepEqual(problems, [], "the page is quiet"));
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic", read_only: readOnly } }),
  );
  await page.route("**/api/engine/parties/search?**", (route) =>
    route.fulfill({ json: { parties: [{ id: blake.id, display_name: blake.name, kind: "person" }] } }),
  );
  const posts: Record<string, unknown>[] = [];
  const reads: { down: Setup["down"]; held?: Promise<void> } = { down };
  const saves: { held?: Promise<void> } = {};
  await page.route("**/api/engine/relationships/**", async (route: Route) => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    const path = pathname.split("/relationships/")[1];
    if (request.method() === "POST") {
      assert.equal(path, "deal-origin");
      const body = request.postDataJSON();
      posts.push(body);
      await saves.held;
      const refused = refusals.shift();
      if (refused === "down") return route.fulfill({ status: 503, json: { error: "unavailable" } });
      if (refused) return route.fulfill({ status: 409, json: refused });
      return route.fulfill({ json: save(engine, body) });
    }
    if (searchParams.get("mode") === "seats")
      return route.fulfill({ json: { view: "team", mode: "seats", groups: [], total: 0, next_cursor: null } });
    await reads.held;
    if (reads.down === path) return route.fulfill({ status: 503, json: { error: "unavailable" } });
    if (path === "decision") {
      assert.equal(searchParams.get("form"), "record");
      return route.fulfill({ json: recordOf(engine, searchParams.get("node")) });
    }
    return route.fulfill({
      json: path === "review" ? originsOf(engine, searchParams.get("cursor")) : coverageOf(engine, searchParams),
    });
  });
  await page.route("**/js/coverage-host.js", (route) =>
    route.fulfill({ contentType: "text/javascript", body: hostSource }),
  );
  await page.goto(`${origin}/relationships?mode=live&view=team`);
  await expect(page.locator("#rmapRail")).toBeVisible();
  await page.evaluate(
    (value) => Object.assign(window, { coverageSetup: value }),
    JSON.stringify({ readOnly, leftOut, filters }),
  );
  await page.addScriptTag({ url: "/js/coverage-host.js", type: "module" });
  const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true });
  const opener = button("Attribute origins");
  await expect(opener).toBeVisible();
  return {
    page,
    engine,
    posts,
    reads,
    saves,
    button,
    opener,
    coverage: page.getByRole("region", { name: "Coverage" }),
    sheet: page.getByRole("dialog", { name: "Set who referred each deal" }),
  };
}

/** Nothing runs past its box, and every control has room for a thumb on a phone. */
async function fits(page: Page, pane: Locator, phone: boolean) {
  await animationsSettled(page);
  const wide = await pane.evaluate((node) =>
    [document.documentElement, node, ...node.querySelectorAll("*")]
      // A chip's button reaches past its box on purpose, to make room for a thumb.
      .filter((one) => !one.matches(".v2-chip, .v2-chip button"))
      .filter((one) => one.scrollWidth > one.clientWidth && one.clientWidth > 0)
      .filter((one) => getComputedStyle(one).display !== "inline")
      .map((one) => `${one.tagName}.${one.className} ${one.scrollWidth}>${one.clientWidth}`),
  );
  assert.deepEqual(wide, []);
  if (!phone) return;
  for (const control of await pane.locator("button, a, label.rmap-choice, input[type=search]").all()) {
    const box = await control.boundingBox();
    assert.ok(box && box.width >= 44 && box.height >= 44, `${await control.textContent()}: ${JSON.stringify(box)}`);
  }
}

for (const width of [1440, 728, 390])
  for (const theme of ["light", "dark"] as const) {
    const phone = width === 390;
    test(`leaving out a firm shows the seats it held at ${width}px in ${theme}`, async (t) => {
      const { page, posts, button, coverage } = await open(t, { width, theme });
      const look = async (name: string) => {
        await fits(page, coverage, phone);
        await page.screenshot({ path: `${shots}/${name}-${width}-${theme}.png` });
      };
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      const impact = coverage.getByRole("status");
      await expect(impact).toHaveText("0 seats lost · 1 already empty");
      await expect(coverage.getByRole("listitem").filter({ hasText: bayside.name })).toContainText(
        "On 3 deals · only option on 3",
      );
      await expect(coverage.getByRole("listitem").filter({ hasText: harbor.name })).toContainText(
        "On 1 deal · only option on 0",
      );
      await look("coverage");

      await button(`Exclude ${bayside.name}`).focus();
      await page.keyboard.press("Enter");
      await expect(impact).toHaveText("3 seats lost · 1 already empty");
      const restore = coverage.getByRole("listitem").getByRole("button", { name: `Restore ${bayside.name}` });
      await expect(restore).toBeFocused();
      const links = coverage.getByRole("link");
      await expect(links).toHaveCount(4);
      await expect(links.first()).toHaveText(
        /Example Dental lease.*Lost · Lender · Example County.*client unknown · Due Dec 30, 2026/,
      );
      await expect(links.last()).toHaveText(/Example Ortho lease.*Inspector · Example County/);
      await expect(links.first()).toHaveAttribute(
        "href",
        `/relationships?view=team&node=deal:${id(31)}&service=lender`,
      );
      await look("excluded");
      await links.nth(1).focus();
      await page.keyboard.press("Enter");
      await expect(page.locator("output")).toHaveText("Example Vet purchase attorney");

      await restore.click();
      await expect(impact).toHaveText("0 seats lost · 1 already empty");
      await button(`Exclude ${harbor.name}`).click();
      await expect(coverage.getByRole("listitem").filter({ hasText: summit.name })).toContainText("only option on 1");
      await button(`Exclude ${summit.name}`).click();
      await expect(impact).toHaveText("1 seat lost · 1 already empty");
      await coverage
        .getByRole("group")
        .getByRole("button", { name: `Restore ${harbor.name}` })
        .press("Enter");
      await expect(impact).toHaveText("0 seats lost · 1 already empty");
      await expect(coverage.getByRole("heading", { name: "Coverage", exact: true })).toBeFocused();
      await button("Restore all").click();
      await expect(coverage.getByRole("group")).toHaveCount(0);
      await expect(coverage).not.toContainText(/private/i);
      assert.equal(posts.length, 0, "leaving a firm out saves nothing");
    });

    test(`origins are answered or skipped one deal at a time at ${width}px in ${theme}`, async (t) => {
      const { page, posts, opener, sheet } = await open(t, { width, theme });
      const deal = sheet.getByRole("heading", { level: 3 });
      const submit = sheet.getByRole("button", { name: "Save origin" });
      const skip = sheet.getByRole("button", { name: "Skip" });
      const look = async (name: string) => {
        await fits(page, sheet, phone);
        await page.screenshot({ path: `${shots}/${name}-${width}-${theme}.png` });
      };
      await opener.press("Enter");
      await expect(deal).toHaveText("Example Practice 1 lease");
      await expect(deal).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(sheet).toHaveCount(0);
      await expect(opener).toBeFocused();

      await opener.click();
      await expect(sheet).toContainText("4 deals to answer · 2 of 6 answered · 1 resolved");
      await expect(sheet).toContainText("Example Practice 1 called Dell · Nov 2, 2026");
      await expect(sheet.getByRole("radio", { name: /Returning client/ })).toBeDisabled();
      await expect(submit).toBeDisabled();
      const cited = sheet.getByRole("radio", { name: /Referred by Avery Example/ });
      await expect(cited).toHaveAccessibleName(/introduced Example Practice 1 · Oct 5, 2026 · Confirmed introduction/);
      await expect(sheet.getByRole("radio", { name: /Referred by Blake Example/ })).toHaveAccessibleName(
        /Suggested, not counted/,
      );
      await sheet.getByRole("radio", { name: /Referred by someone else/ }).check();
      await expect(submit).toBeDisabled();
      await look("origins");
      await cited.focus();
      await page.keyboard.press("Space");
      await submit.click();

      await expect(deal).toHaveText("Example Practice 2 lease");
      await expect(deal).toBeFocused();
      await expect(sheet).toContainText("3 deals to answer · 3 of 6 answered · 2 resolved");
      await skip.focus();
      await page.keyboard.press("Enter");
      await expect(deal).toHaveText("Example Practice 3 lease");
      assert.equal(posts.length, 1, "skipping answers nothing");
      await sheet.getByRole("radio", { name: /Don’t know/ }).check();
      await submit.click();
      await expect(deal).toHaveText("Example Practice 4 lease");
      await expect(sheet).toContainText("2 deals to answer · 4 of 6 answered · 2 resolved");
      await skip.click();
      await expect(sheet.getByRole("heading", { name: "You’ve seen them all" })).toBeVisible();
      await look("origins-seen");

      await sheet.getByRole("button", { name: "Start again" }).click();
      await expect(deal).toHaveText("Example Practice 2 lease");
      await sheet.getByRole("radio", { name: /Returning client/ }).check();
      await submit.click();
      await expect(deal).toHaveText("Example Practice 4 lease");
      await sheet.getByRole("radio", { name: /Found us directly/ }).check();
      await submit.click();
      await expect(sheet.getByRole("heading", { name: "All deal origins answered" })).toBeVisible();
      await expect(sheet).toContainText("0 deals to answer · 6 of 6 answered · 4 resolved");
      await expect(sheet).not.toContainText(/private/i);
      await look("origins-done");
      await page.keyboard.press("Escape");
      await expect(opener).toBeFocused();
      assert.deepEqual(
        posts.map(({ idempotency_key, ...body }) => body),
        [
          {
            deal_id: id(41),
            kind: "referred",
            source_party_id: avery.id,
            introduction_id: introduction,
            version: version(1),
          },
          { deal_id: id(43), kind: "unknown", version: version(3) },
          { deal_id: id(42), kind: "returning", version: version(2) },
          { deal_id: id(44), kind: "direct", version: version(4) },
        ],
      );
    });
  }

test("a firm that leaves the list keeps its name and moves focus to the heading", async (t) => {
  const { button, coverage } = await open(t, { engine: example({ dropsExcluded: true }) });
  await button(`Exclude ${bayside.name}`).press("Enter");
  await expect(coverage.getByRole("listitem").filter({ hasText: bayside.name })).toHaveCount(0);
  await expect(coverage.getByRole("heading", { name: "Coverage", exact: true })).toBeFocused();
  await coverage.getByRole("button", { name: `Restore ${bayside.name}` }).click();
  await expect(button(`Exclude ${bayside.name}`)).toBeVisible();
});

test("the last counts give way while the next comparison loads", async (t) => {
  const { reads, button, coverage } = await open(t);
  await expect(coverage).toContainText("0 seats lost · 1 already empty");
  const { promise, resolve } = Promise.withResolvers<void>();
  reads.held = promise;
  await button(`Exclude ${bayside.name}`).click();
  await expect(coverage.getByRole("status")).toHaveText("Updating this comparison…");
  resolve();
  await expect(coverage.getByRole("status")).toHaveText("3 seats lost · 1 already empty");
});

test("people left out on another seat stay out until restored", async (t) => {
  const { coverage } = await open(t, { leftOut: { people: [avery.id], firms: [] } });
  await expect(coverage.getByRole("group")).toContainText("A person");
  await coverage.getByRole("button", { name: "Restore A person" }).click();
  await expect(coverage.getByRole("group")).toHaveCount(0);
});

test("a long firm list loads the rest on request", async (t) => {
  const { button, coverage } = await open(t, { engine: example({ pageSize: 2 }) });
  await expect(coverage).not.toContainText(summit.name);
  await button("Show more of 3 firms").click();
  await expect(coverage).toContainText(summit.name);
  await expect(button("Show more of 3 firms")).toHaveCount(0);
});

test("no firms offers one next move, with and without a filter", async (t) => {
  const { page, coverage } = await open(t, { engine: example({ seats: [] }) });
  await expect(coverage).toContainText("A firm appears here once an open seat has an eligible name there.");
  await expect(coverage.getByRole("link").or(coverage.getByRole("button"))).toHaveText(["All seats"]);
  await page.screenshot({ path: `${shots}/empty.png` });
  const filtered = await open(t, { filters: { q: "Nobody" } });
  await expect(filtered.coverage).toContainText("Try another name, service or owner.");
  await expect(filtered.coverage.getByRole("alert")).toHaveCount(0);
  await filtered.button("Clear filters").click();
  await expect(filtered.coverage).toContainText(bayside.name);
  await expect(filtered.coverage.getByRole("heading", { name: "Coverage", exact: true })).toBeFocused();
});

test("coverage offers Retry when it cannot load, and keeps what it had when a refresh fails", async (t) => {
  const { reads, button, coverage } = await open(t, { down: "book", failures: true });
  await expect(coverage.getByRole("alert")).toContainText("Coverage didn’t load");
  await expect(coverage).not.toContainText("No firms to compare");
  reads.down = undefined;
  await button("Retry").click();
  await expect(coverage).toContainText("0 seats lost · 1 already empty");
  await expect(coverage.getByRole("alert")).toHaveCount(0);

  reads.down = "book";
  await button("Refresh all").click();
  await expect(coverage).toContainText("This may be out of date");
  await expect(coverage).toContainText("0 seats lost · 1 already empty");
  await button(`Exclude ${bayside.name}`).click();
  await expect(coverage.getByRole("alert")).toContainText("Coverage didn’t load");
  await expect(coverage).not.toContainText("already empty");
  await coverage.getByRole("button", { name: `Restore ${bayside.name}` }).click();
  await expect(coverage).toContainText("This may be out of date");
  reads.down = undefined;
  await button("Retry").click();
  await expect(coverage).not.toContainText("This may be out of date");
});

test("another referrer is picked by name", async (t) => {
  const { posts, opener, sheet } = await open(t);
  await opener.click();
  await sheet.getByRole("button", { name: "Skip" }).click();
  await expect(sheet).toContainText("Example Practice 2 lease");
  await sheet.getByRole("radio", { name: "Referred" }).check();
  await sheet.getByRole("searchbox", { name: "Who referred them?" }).fill("Blake");
  await sheet.getByRole("button", { name: blake.name }).click();
  await sheet.getByRole("button", { name: "Save origin" }).click();
  await expect(sheet).toContainText("Example Practice 3 lease");
  const { idempotency_key, ...body } = posts[0] ?? {};
  assert.deepEqual(body, { deal_id: id(42), kind: "referred", source_party_id: blake.id, version: version(2) });
});

test("a refused answer keeps the choice, shows what changed and reuses its key only for the same save", async (t) => {
  const engine = example();
  const { posts, opener, sheet } = await open(t, {
    engine,
    refusals: [
      "down",
      { error: "version_conflict", current_version: version(8) },
      { error: "version_conflict", current_version: version(9) },
    ],
    failures: true,
  });
  await opener.click();
  const chosen = sheet.getByRole("radio", { name: /Referred by Avery Example/ });
  const submit = sheet.getByRole("button", { name: "Save origin" });
  const problem = sheet.getByRole("alert");
  await chosen.check();
  await submit.click();
  await expect(problem).toContainText("unavailable right now");
  await expect(chosen).toBeChecked();

  const [first, ...rest] = engine.items;
  assert.ok(first);
  engine.items = [
    {
      ...first,
      client: named(59, "Example New Client"),
      origin: { ...first.origin, suggestions: [], version: version(8) },
    },
    ...rest,
  ];
  await submit.click();
  await expect(problem).toContainText("This changed since you opened it.");
  await expect(problem).toContainText("Now Client: Example New Client");
  await expect(problem).toContainText("Now Suggested: Nobody");
  await expect(sheet.getByRole("radio", { name: "Referred" })).toBeChecked();
  await expect(sheet.getByText(avery.name, { exact: true })).toBeVisible();

  answeredFirst(engine, { kind: "referred", source: blake, version: version(9) });
  await submit.click();
  await expect(problem).toContainText("Now Saved answer: Referred by Blake Example");
  await expect(sheet.getByRole("heading", { level: 3 })).toHaveText("Example Practice 1 lease");
  await expect(sheet.getByText(avery.name, { exact: true })).toBeVisible();
  const [lost, retried, moved] = posts;
  assert.deepEqual(retried, lost, "sending the same answer again keeps its key");
  assert.equal(moved?.version, version(8));
  assert.notEqual(moved?.idempotency_key, lost?.idempotency_key);
  await sheet.getByRole("button", { name: "Next deal" }).click();
  await expect(sheet.getByRole("heading", { level: 3 })).toHaveText("Example Practice 2 lease");
  await expect(problem).toHaveCount(0);
});

const conflict: RelationshipRefusal = { error: "version_conflict", current_version: version(8) };

for (const width of [1440, 390])
  test(`a deal the other partner answered first stays open with the draft and the saved answer at ${width}px`, async (t) => {
    const engine = example();
    const { page, posts, opener, sheet } = await open(t, { width, engine, refusals: [conflict], failures: true });
    const deal = sheet.getByRole("heading", { level: 3 });
    const draft = sheet.getByRole("radio", { name: /Don’t know/ });
    const submit = sheet.getByRole("button", { name: "Save origin" });
    const problem = sheet.getByRole("alert");
    await opener.click();
    await draft.check();
    answeredFirst(engine, { kind: "direct", version: version(8) });
    await submit.click();

    await expect(problem).toContainText("This changed since you opened it.");
    await expect(problem).toContainText("Now Saved answer: Found us directly");
    await expect(deal).toHaveText("Example Practice 1 lease");
    await expect(draft).toBeChecked();
    assert.equal(posts.length, 1, "a conflict is the partner's to retry");
    await fits(page, sheet, width === 390);
    await page.screenshot({ path: `${shots}/origins-conflict-${width}.png` });

    await submit.click();
    await expect(deal).toHaveText("Example Practice 2 lease");
    await expect(problem).toHaveCount(0);
    const { idempotency_key, ...body } = posts[1] ?? {};
    assert.deepEqual(body, { deal_id: id(41), kind: "unknown", version: version(8) });
  });

test("moving on from a deal the other partner answered first saves nothing", async (t) => {
  const engine = example();
  const { posts, opener, sheet } = await open(t, { engine, refusals: [conflict], failures: true });
  const deal = sheet.getByRole("heading", { level: 3 });
  await opener.click();
  await sheet.getByRole("radio", { name: /Don’t know/ }).check();
  answeredFirst(engine, { kind: "direct", version: version(8) });
  await sheet.getByRole("button", { name: "Save origin" }).click();
  await sheet.getByRole("button", { name: "Next deal" }).click();
  await expect(deal).toHaveText("Example Practice 2 lease");
  await expect(deal).toBeFocused();
  await expect(sheet.getByRole("alert")).toHaveCount(0);
  await expect(sheet.getByRole("button", { name: "Skip" })).toBeEnabled();
  await expect(deal, "the next deal is not skipped too").toHaveText("Example Practice 2 lease");
  await expect(sheet.getByRole("radio", { checked: true })).toHaveCount(0);
  assert.equal(posts.length, 1);
});

test("a saved answer that cannot load keeps the draft, and offers Retry and the next deal", async (t) => {
  const engine = example();
  const { reads, opener, sheet } = await open(t, { engine, refusals: [conflict], down: "decision", failures: true });
  const deal = sheet.getByRole("heading", { level: 3 });
  const draft = sheet.getByRole("radio", { name: /Don’t know/ });
  const next = sheet.getByRole("button", { name: "Next deal" });
  await opener.click();
  await draft.check();
  answeredFirst(engine, { kind: "direct", version: version(8) });
  await sheet.getByRole("button", { name: "Save origin" }).click();
  await expect(sheet).toContainText("The saved answer didn’t load.");
  await expect(deal).toHaveText("Example Practice 1 lease");
  await expect(draft).toBeChecked();
  await expect(sheet.getByRole("button", { name: "Save origin" })).toBeDisabled();
  await expect(next).toBeEnabled();
  reads.down = undefined;
  const { promise, resolve } = Promise.withResolvers<void>();
  reads.held = promise;
  await sheet.getByRole("button", { name: "Retry" }).click();
  await expect(sheet).not.toContainText("The saved answer didn’t load.");
  await expect(sheet.getByRole("button", { name: "Save origin" })).toBeDisabled();
  resolve();
  await expect(sheet.getByRole("alert")).toContainText("Now Saved answer: Found us directly");
  await expect(draft).toBeChecked();
  await expect(sheet.getByRole("button", { name: "Save origin" })).toBeEnabled();
  await next.click();
  await expect(deal).toHaveText("Example Practice 2 lease");
});

test("a save that landed without a reply keeps the deal, and saving again repeats it", async (t) => {
  const engine = example();
  const { posts, opener, sheet } = await open(t, { engine, refusals: ["down"], failures: true });
  const deal = sheet.getByRole("heading", { level: 3 });
  const draft = sheet.getByRole("radio", { name: /Found us directly/ });
  const submit = sheet.getByRole("button", { name: "Save origin" });
  await opener.click();
  await draft.check();
  answeredFirst(engine, { kind: "direct", version: version(8) });
  await submit.click();
  await expect(sheet.getByRole("alert")).toContainText("unavailable right now");
  await expect(deal).toHaveText("Example Practice 1 lease");
  await expect(draft).toBeChecked();
  await submit.click();
  await expect(deal).toHaveText("Example Practice 2 lease");
  assert.deepEqual(posts[1], posts[0]);
});

test("a queue that moves on during a save keeps the deal and draft until the save answers", async (t) => {
  const engine = example();
  const { page, posts, saves, opener, sheet } = await open(t, { engine, refusals: [conflict], failures: true });
  const draft = sheet.getByRole("radio", { name: /Don’t know/ });
  await opener.click();
  await draft.check();
  const { promise, resolve } = Promise.withResolvers<void>();
  saves.held = promise;
  await sheet.getByRole("button", { name: "Save origin" }).click();
  await expect.poll(() => posts.length).toBe(1);
  answeredFirst(engine, { kind: "direct", version: version(8) });
  // The open sheet covers this button, and the page's own live refresh needs no tap.
  await page.getByText("Refresh all").dispatchEvent("click");
  await expect(sheet).toContainText("3 deals to answer");
  resolve();
  await expect(sheet.getByRole("alert")).toContainText("Now Saved answer: Found us directly");
  await expect(sheet.getByRole("heading", { level: 3 })).toHaveText("Example Practice 1 lease");
  await expect(draft).toBeChecked();
});

test("origins offer Retry when they cannot load, and turn off when a refresh fails", async (t) => {
  const { reads, opener, sheet } = await open(t, { down: "review", failures: true });
  await opener.click();
  const retry = sheet.getByRole("button", { name: "Retry" });
  await expect(sheet.getByRole("alert")).toContainText("Referral review didn’t load");
  await expect(sheet).not.toContainText("All deal origins answered");
  reads.down = undefined;
  await retry.click();
  const answer = sheet.getByRole("radio", { name: /Found us directly/ });
  await answer.check();
  reads.down = "review";
  await sheet.getByRole("button", { name: "Save origin" }).click();
  await expect(sheet).toContainText("This may be out of date");
  await expect(answer).toBeDisabled();
  await expect(sheet).toContainText("Reload this before you answer.");
  reads.down = undefined;
  await retry.click();
  await expect(sheet.getByRole("heading", { level: 3 })).toHaveText("Example Practice 2 lease");
});

for (const width of [1440, 390])
  test(`a read-only session compares firms, skips deals and saves nothing at ${width}px`, async (t) => {
    const { page, posts, button, coverage, opener, sheet } = await open(t, { width, readOnly: true });
    await button(`Exclude ${bayside.name}`).click();
    await expect(coverage).toContainText("3 seats lost · 1 already empty");
    await opener.click();
    await expect(sheet).toContainText("Changes are not saved in read-only view.");
    for (const choice of await sheet.getByRole("radio").all()) await expect(choice).toBeDisabled();
    await expect(sheet.getByRole("button", { name: "Save origin" })).toBeDisabled();
    await sheet.getByRole("button", { name: "Skip" }).click();
    await expect(sheet.getByRole("heading", { level: 3 })).toHaveText("Example Practice 2 lease");
    await fits(page, sheet, width === 390);
    assert.equal(posts.length, 0);
  });
