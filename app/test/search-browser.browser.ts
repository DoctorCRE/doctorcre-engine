import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import type { Page } from "playwright";
import { chromium } from "./browser-harness.ts";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.ts";
import { detail, emptyQuietFollowUps, leads, workspace } from "./leads-workspace-fixture.ts";
import { required } from "./test-values.ts";

type QuickSwitcherModule = {
  openQuickSwitcher(options: {
    opener: Element | null;
    pages: { label: string; href: string }[];
    search: (query: string) => Promise<unknown>;
  }): void;
};
type Box = { left: number; right: number; top: number; bottom: number };
declare const window: Window & typeof globalThis & { compositionEvents: [string, string][] };

const { SAVED_VIEWS_KEY }: { SAVED_VIEWS_KEY: string } = await import(
  import.meta.resolve("../src/ui/js/search-model.ts")
);

const renderedText = "innerText";

const scopedViewsKey = `${SAVED_VIEWS_KEY}:joe`;

async function pixelAt(page: Page, x: number, y: number) {
  const png = await page.screenshot({
    clip: { x: Math.round(x), y: Math.round(y), width: 1, height: 1 },
    animations: "disabled",
    caret: "hide",
  });
  return page.evaluate(
    async (bytes: number[]) => {
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: "image/png" }));
      const context = new OffscreenCanvas(1, 1).getContext("2d");
      if (!context) throw Error("Expected a 2D canvas");
      context.drawImage(bitmap, 0, 0);
      return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    },
    [...png],
  );
}

const tokenRgb = (page: Page, token: string) =>
  page.evaluate((token) => {
    const probe = document.createElement("i");
    probe.style.color = `var(${token})`;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    const channels = color.match(/\d+/g);
    if (!channels) throw Error(`Expected an rgb color for ${token}`);
    return channels.slice(0, 3).map(Number);
  }, token);

const near = (a: number[], b: number[], tolerance = 4) =>
  a.every((value, i) => Math.abs(value - Number(b[i])) <= tolerance);

test("the Search placeholder fits the empty field at 390px", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
  await page.goto(`${server.origin}/search?mode=fixture`);
  const field = page.getByRole("searchbox", { name: "Name, email or domain" });
  await field.waitFor();
  const { room, textWidth } = await field.evaluate(async (node: HTMLInputElement) => {
    await document.fonts.ready;
    const style = getComputedStyle(node);
    const canvas = document.createElement("canvas").getContext("2d");
    if (!canvas) throw Error("Expected a 2D canvas");
    canvas.font = style.font;
    return {
      room: node.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
      textWidth: canvas.measureText(node.placeholder).width,
    };
  });
  assert.ok(textWidth > 0 && textWidth <= room, `placeholder needs ${textWidth}px in a ${room}px field`);
});

test("S2 saved search stays under the keyboard while its results update", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const artifacts = new URL("../out/test-artifacts/s2-verification/", import.meta.url);
  await mkdir(artifacts, { recursive: true });
  for (const width of [1440, 390])
    for (const theme of ["dark", "light"])
      for (const [label, name] of [
        ["plain", "Demo saved search"],
        ["punctuation", `Demo's "saved" <search> & view`],
      ] as const) {
        await t.test(`${width} ${theme} ${label}`, async () => {
          const page = await browser.newPage({
            viewport: { width, height: width === 390 ? 844 : 960 },
            reducedMotion: "reduce",
          });
          const errors: string[] = [];
          page.on("pageerror", (error) => errors.push(error.message));
          await page.addInitScript(
            ({ theme, key, name }) => {
              localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme }));
              localStorage.setItem(key, JSON.stringify([{ name, query: "Demo Dental", kinds: [] }]));
            },
            { theme, key: scopedViewsKey, name },
          );
          await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
          await page.goto(`${server.origin}/search?mode=fixture&q=Demo`);
          await page.locator('.app-shell-search[aria-current="page"]').waitFor();
          const title = required(await page.getByRole("heading", { level: 1, name: "Search" }).boundingBox());
          assert.ok(
            title.y < required(await page.getByRole("searchbox", { name: "Name, email or domain" }).boundingBox()).y,
          );
          await page.locator("details[data-search=views] > summary").click();
          const saved = page.getByRole("link", { name, exact: true });
          await saved.waitFor({ state: "visible" });
          await saved.focus();
          await page.keyboard.press("Enter");
          await page.waitForFunction(
            () => document.querySelector("#searchResults")?.getAttribute("aria-busy") === "false",
          );
          assert.equal(await page.locator("#searchQuery").inputValue(), "Demo Dental");
          assert.equal(
            await page.evaluate(() =>
              document.activeElement instanceof HTMLElement ? document.activeElement.dataset.view : undefined,
            ),
            name,
          );
          await page.keyboard.press("Tab");
          assert.equal(
            await page.evaluate(() =>
              document.activeElement instanceof HTMLElement ? document.activeElement.dataset.rename : undefined,
            ),
            name,
          );
          await page.screenshot({ path: new URL(`search-${width}-${theme}-${label}.png`, artifacts).pathname });
          await page.locator("#resetViewsButton").click();
          assert.equal(await page.locator("[data-view]").count(), 0);
          assert.equal(await page.evaluate((key) => localStorage.getItem(key), scopedViewsKey), "[]");
          await page.locator("#saveViewName").fill("Demo replacement");
          await page.locator("#saveViewButton").click();
          assert.equal(await page.getByRole("link", { name: "Demo replacement", exact: true }).isVisible(), true);
          page.once("dialog", (dialog) => dialog.accept("Demo renamed"));
          await page.locator('[data-rename="Demo replacement"]').click();
          assert.equal(await page.getByRole("link", { name: "Demo renamed", exact: true }).isVisible(), true);
          assert.equal(await page.getByRole("link", { name: "Demo replacement", exact: true }).count(), 0);
          assert.deepEqual(errors, []);
          await page.close();
        });
      }
});

for (const answer of ["Demo renamed", null]) {
  test(`Search Rename ${answer === null ? "cancel" : "accept"} keeps keyboard focus`, async (t) => {
    const server = await fixtureServer();
    t.after(() => server.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.addInitScript(
      (key) =>
        localStorage.setItem(
          key,
          JSON.stringify([
            { name: "Demo saved search", query: "Demo Dental", kinds: [] },
            { name: "Other saved search", query: "Demo", kinds: [] },
          ]),
        ),
      scopedViewsKey,
    );
    await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
    await page.goto(`${server.origin}/search?mode=fixture&q=Demo`);
    await page.locator("details[data-search=views] > summary").click();
    const rename = page.locator('[data-rename="Demo saved search"]');
    await rename.focus();
    page.once("dialog", (dialog) => (answer === null ? dialog.dismiss() : dialog.accept(answer)));
    await page.keyboard.press("Enter");
    assert.equal(
      await page.evaluate(() =>
        document.activeElement instanceof HTMLElement ? document.activeElement.dataset.rename : undefined,
      ),
      answer || "Demo saved search",
    );
    await page.keyboard.press("Tab");
    assert.equal(
      await page.evaluate(() =>
        document.activeElement instanceof HTMLElement ? document.activeElement.dataset.view : undefined,
      ),
      "Other saved search",
    );
  });
}

test("Search Rename keeps duplicate names and queries consistent without replacing focused controls", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addInitScript(
    (key) =>
      localStorage.setItem(
        key,
        JSON.stringify([
          { name: "First", query: "First query", kinds: [] },
          { name: "Second", query: "Second query", kinds: [] },
        ]),
      ),
    scopedViewsKey,
  );
  await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
  await page.goto(`${server.origin}/search?mode=fixture&q=Demo`);
  await page.locator("details[data-search=views] > summary").click();
  for (const name of ["Second", `Shared 'name' <&>`]) {
    page.once("dialog", (dialog) => dialog.accept(name));
    await page.locator("[data-rename]").first().focus();
    await page.keyboard.press("Enter");
  }
  assert.deepEqual(
    await page.locator("[data-view]").evaluateAll((nodes: HTMLAnchorElement[]) =>
      nodes.map((node) => ({
        name: node.dataset.view,
        text: node.textContent,
        query: new URL(node.href).searchParams.get("q"),
      })),
    ),
    [
      { name: `Shared 'name' <&>`, text: `Shared 'name' <&>`, query: "First query" },
      { name: `Shared 'name' <&>`, text: `Shared 'name' <&>`, query: "Second query" },
    ],
  );
  assert.equal(
    await page.evaluate(() =>
      document.activeElement instanceof HTMLElement ? document.activeElement.dataset.rename : undefined,
    ),
    `Shared 'name' <&>`,
  );
});

test("Global Search shows openable records with one count in both themes", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const artifacts = new URL("../out/test-artifacts/global-search/", import.meta.url);
  await mkdir(artifacts, { recursive: true });
  const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
  const deal = {
    id: "d01",
    name: "Demo Dental North",
    phase: "site_selection",
    owner: "joe",
    ref: "D-010",
    client_ref: "C-013",
  };
  const lead = required(leads[0]);
  const record = (n: number, name: string, roles: string[], kind = "person") => ({
    id: id(n),
    name,
    roles,
    kind,
    city: null,
    lead_id: roles.includes("lead") ? id(n) : null,
    deals: [],
  });
  const parties = [
    {
      ...record(2, "Demo Practice 02", ["client", "lead"], "company"),
      deals: [{ id: deal.id, name: deal.name, ref: deal.ref }],
    },
    { ...record(3, lead.doctor_name, ["lead"]), id: lead.party_id, lead_id: lead.id },
    record(4, "Demo Therapy Group", [], "company"),
    record(5, "Demo Partner 05", ["vendor"], "company"),
  ];
  const legacy = {
    parties: [],
    deals: [],
    organizations: [],
    lead_client_links: [],
    deals_via_link: [],
    connections: [
      {
        from_name: required(parties[0]).name,
        to_name: required(parties[2]).name,
        from_ref: "C-DEMO-2",
        to_ref: id(4),
        kind: "knows",
        note: null,
      },
    ],
    note: "Synthetic search results.",
  };
  const legacyLinked = {
    ...legacy,
    schema_version: "search-relations.v1",
    deals_via_link: [{ ...deal, invoiced_on: null, closed_on: null, lane: null, outcome: null }],
  };
  for (const width of [390, 1440])
    for (const theme of ["light", "dark"]) {
      await t.test(`${width} ${theme}`, async (t) => {
        const page = await browser.newPage({ viewport: { width, height: 900 } });
        page.setDefaultTimeout(4000);
        t.after(() => page.close());
        await page.addInitScript(
          ({ theme, key }) => {
            localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme }));
            localStorage.setItem(
              key,
              JSON.stringify([
                { name: "Linked deals", query: "Versioned linked", kinds: ["deals_via_link"] },
                { name: "Legacy linked deals", query: "Legacy linked", kinds: ["deals_via_link", "connections"] },
                { name: "Connections", query: "Legacy connections", kinds: ["connections"] },
              ]),
            );
          },
          { theme, key: scopedViewsKey },
        );
        const reads: string[] = [];
        await page.route("**/mcp", (route) => {
          const { id, params } = route.request().postDataJSON();
          if (["find", "find-and-catch-up"].includes(params.name)) reads.push(params.name);
          let payload = {};
          if (params.name === "find") {
            const query = params.arguments.query;
            assert.equal(
              route.request().headers()["x-doctorcre-search"],
              query.startsWith("Legacy ") ? undefined : "search.v1",
            );
            if (query.startsWith("Legacy ")) payload = legacy;
            else payload = { schema_version: "search.v1", parties, deals: query === "Versioned linked" ? [] : [deal] };
          }
          if (params.name === "lead-board") {
            payload = { ...workspace(), ...(params.arguments.lead_id === lead.id && { detail: detail(lead) }) };
          }
          if (params.name === "quiet-follow-ups") payload = emptyQuietFollowUps();
          return route.fulfill({
            json: { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } },
          });
        });
        await page.route("**/api/engine/find?*", (route) => {
          const params = new URL(route.request().url()).searchParams;
          assert.equal(route.request().method(), "GET");
          assert.equal(params.get("contract"), "search-relations.v1");
          return route.fulfill({
            json:
              params.get("query") === "Legacy linked"
                ? legacyLinked
                : { ...legacy, schema_version: "search-relations.v1" },
          });
        });
        await page.route("**/{auth/session,api/system-work/session}", (route) =>
          route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
        );
        await page.route(`**/api/engine/relationships/decision?node=party%3A${id(4)}&**`, (route) =>
          route.fulfill({ status: 400, json: { error: "context_mismatch" } }),
        );
        await page.route("**/api/v1/business/{clients,vendors}**", (route) =>
          route.fulfill({ json: directoryFixture(route.request().url()) }),
        );
        await page.goto(`${server.origin}/search?mode=live`);
        assert.deepEqual(reads, []);
        for (const label of ["Search by name", "Scope", "Saved views", "Search coverage"]) {
          assert.equal(await page.getByText(label, { exact: true }).isVisible(), false);
        }
        await page.locator("#searchQuery").fill("practice.example");
        await page.locator("#searchQuery").press("Enter");
        try {
          await page
            .locator("#searchCount")
            .filter({ hasText: /^5 results$/ })
            .waitFor();
        } catch (error) {
          throw new Error(JSON.stringify({ reads, screen: await page.locator("main")[renderedText]() }), {
            cause: error,
          });
        }
        assert.deepEqual(reads, ["find"]);
        assert.equal(
          await page
            .locator(".search-results > section")
            .nth(1)
            .evaluate((node) => getComputedStyle(node).marginBlockStart),
          width === 390 ? "16px" : "4px",
        );
        assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
        assert.equal(await page.getByRole("link", { name: required(parties[0]).name, exact: true }).count(), 1);
        // A row names what tells it apart; the group heading already says Clients, so a client row adds only its other role.
        assert.match(await page.locator("#searchResults")[renderedText](), /Also a lead/);
        assert.doesNotMatch(await page.locator("#searchResults")[renderedText](), /Client · Lead/);
        const dealRow = page
          .locator(".search-row")
          .filter({ has: page.getByRole("heading", { name: deal.name, exact: true }) });
        assert.match(await dealRow[renderedText](), /D-010/);
        assert.match(await dealRow[renderedText](), /Site selection · Joe/);
        assert.equal(
          await dealRow.locator(".search-meta").evaluate((meta) => {
            const phase = meta.querySelector("[data-phase]");
            if (!phase) throw Error("Expected a deal phase");
            return getComputedStyle(phase).color !== getComputedStyle(meta).color;
          }),
          true,
        );
        assert.doesNotMatch(await dealRow[renderedText](), /C-013|d01/);
        assert.doesNotMatch(
          await page.locator("main")[renderedText](),
          /Ref |00000000|site_selection|Multiple matches|retired aliases/,
        );
        const links = [
          [required(parties[0]).name, `/clients?record=${id(2)}`, "#recordTitle"],
          [lead.doctor_name, `/leads?lead=${lead.id}`, "#leadDetail #detailTitle"],
          [
            required(parties[2]).name,
            `/relationships?node=party%3A${id(4)}`,
            ".rmap-block h2",
            "This record is not a lead, client or vendor",
          ],
          [required(parties[3]).name, `/vendors?record=${id(5)}`, "#recordTitle"],
          [deal.name, `/deals?deal=${deal.id}`, "#panelTitle"],
        ] as const;
        await page.screenshot({ path: new URL(`search-${width}-${theme}.png`, artifacts).pathname, fullPage: true });
        const searchUrl = `${server.origin}/search?mode=live&q=practice.example`;
        for (const [name, href, title, heading = name] of links) {
          await t.test(`opens ${name} from Search`, async () => {
            await page.goto(searchUrl);
            const result = page.getByRole("heading", { name, exact: true }).getByRole("link");
            await result.click();
            const pane = page.getByRole(width === 390 ? "dialog" : "complementary", { name: "Selected result" });
            await pane.getByRole("heading", { name, exact: true }).waitFor();
            assert.equal(new URL(page.url()).pathname, "/search", "a click selects the result and stays on Search");
            if (width === 390) await pane.getByRole("link", { name: "Open", exact: true }).click();
            else await result.press("Enter");
            await page.waitForURL(`${server.origin}${href}`);
            await page
              .locator(title)
              .and(page.getByRole("heading", { name: heading, exact: true }))
              .waitFor();
          });
        }
        await t.test("opens scopes saved by the prior app", async () => {
          await page.goto(searchUrl);
          const results = page.locator("#searchResults");
          await page.locator("details[data-search=views] > summary").click();
          await page.locator('[data-view="Linked deals"]').click();
          const linkedDeal = results.getByRole("link", { name: `${deal.name} · ${deal.ref}`, exact: true });
          await linkedDeal.waitFor();
          assert.equal(await linkedDeal.getAttribute("href"), "/deals?deal=d01");
          assert.equal(await results.getByRole("heading", { name: lead.doctor_name, exact: true }).count(), 0);
          const savedAddress = new URL(page.url());
          savedAddress.searchParams.set("mode", "live");
          await page.goto(savedAddress.href);
          await linkedDeal.waitFor();
          await page.locator("details[data-search=views] > summary").click();
          await page.locator('[data-view="Connections"]').click();
          await results.getByRole("link", { name: required(parties[2]).name, exact: true }).waitFor();
          assert.equal(await results.getByRole("heading", { name: deal.name, exact: true }).count(), 0);
          await page.locator('[data-view="Legacy linked deals"]').click();
          await results.getByRole("link", { name: required(parties[2]).name, exact: true }).waitFor();
          await dealRow.getByRole("link", { name: deal.name, exact: true }).waitFor();
          assert.equal(await dealRow.locator(".search-meta").textContent(), "D-010 · Site selection · Joe");
          await dealRow.getByRole("link", { name: deal.name, exact: true }).focus();
          await page.keyboard.press("Enter");
          await page.waitForURL(`${server.origin}/deals?deal=${deal.id}`);
          await page
            .locator("#panelTitle")
            .and(page.getByRole("heading", { name: deal.name, exact: true }))
            .waitFor();
        });
      });
    }
});

test("Search selects from the whole row and Escape returns to its link", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 640 }, reducedMotion: "reduce" });
  const searchUrl = `${server.origin}/search?mode=live&q=Demo`;
  const pane = page.getByRole("complementary", { name: "Selected result" });
  const row = page.locator(".search-row:has(.search-deal-links a)").first();
  const title = row.getByRole("heading").getByRole("link");
  const linkedDeal = row.locator(".search-deal-links").getByRole("link").first();
  await page.route("**/{auth/session,api/system-work/session}", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route("**/mcp", (route) => {
    const { id, params } = route.request().postDataJSON();
    const payload =
      params.name === "find"
        ? {
            schema_version: "search.v1",
            deals: [],
            parties: [
              {
                id: "demo-party",
                name: "Demo Dental",
                kind: "company",
                roles: ["client"],
                city: "Example Bay",
                lead_id: null,
                deals: [{ id: "demo-deal", name: "Demo Relocation" }],
              },
            ],
          }
        : {};
    return route.fulfill({
      json: { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } },
    });
  });
  await page.goto(searchUrl);
  await title.waitFor();
  const name = await title[renderedText]();
  const href = await title.getAttribute("href");

  await t.test("metadata and padding hit the record link", async () => {
    const points = await row.evaluate((row) => {
      const { left, bottom } = row.getBoundingClientRect();
      const metaLine = row.querySelector(".search-meta");
      if (!metaLine) throw Error("Expected the row's metadata");
      const meta = metaLine.getBoundingClientRect();
      return [
        { x: meta.left + 4, y: meta.top + meta.height / 2 },
        { x: left + 4, y: bottom - 4 },
      ];
    });
    for (const { x, y } of points) {
      assert.equal(
        await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("a")?.getAttribute("href"), {
          x,
          y,
        }),
        href,
      );
      await page.mouse.click(x, y);
      assert.equal(await pane.getByRole("heading", { name, exact: true }).isVisible(), true);
      await pane.getByRole("button", { name: "Close" }).click();
    }
  });

  await t.test("Escape from the row or pane restores focus, including after another dialog closes", async () => {
    await title.click();
    await page.keyboard.press("Escape");
    assert.equal(await pane.isVisible(), false);
    assert.equal(await title.evaluate((link) => document.activeElement === link), true);
    await title.click();
    await page.evaluate(() => {
      const dialog = document.createElement("dialog");
      dialog.id = "search-test-dialog";
      dialog.append(document.createElement("button"));
      document.body.append(dialog);
      dialog.showModal();
    });
    await page.keyboard.press("Escape");
    await page.locator("#search-test-dialog").waitFor({ state: "hidden" });
    assert.equal(await pane.isVisible(), true);
    await pane.getByRole("button", { name: "Close" }).focus();
    await page.keyboard.press("Escape");
    assert.equal(await pane.isVisible(), false);
    assert.equal(await title.evaluate((link) => document.activeElement === link), true);
  });

  await t.test("modified clicks, linked deals, Enter and double-click retain their destinations", async () => {
    await page.goto(searchUrl);
    const [tab] = await Promise.all([
      page.context().waitForEvent("page"),
      title.click({ modifiers: ["ControlOrMeta"] }),
    ]);
    await tab.waitForURL(`${server.origin}${href}`);
    await tab.close();
    assert.equal(await pane.isVisible(), false);
    const dealHref = await linkedDeal.getAttribute("href");
    await linkedDeal.click();
    await page.waitForURL(`${server.origin}${dealHref}`);
    await page.goto(searchUrl);
    await title.press("Enter");
    await page.waitForURL(`${server.origin}${href}`);
    await page.goto(searchUrl);
    await title.dblclick();
    await page.waitForURL(`${server.origin}${href}`);
  });

  await t.test("a row without a destination has no hover or click affordance", async () => {
    await page.goto(`${server.origin}/search?mode=fixture&q=Demo`);
    const unlinked = page.locator(".search-row:has(h3:not(:has(a)))").first();
    await unlinked.waitFor();
    const before = await unlinked.evaluate((node) => getComputedStyle(node).backgroundColor);
    await unlinked.hover();
    await unlinked.click();
    assert.equal(await unlinked.evaluate((node) => getComputedStyle(node).backgroundColor), before);
    assert.equal(await pane.isVisible(), false);
  });
});

test("Search shows readable deal references and opens deals by canonical ID", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  const readable = { id: "00000000-0000-4000-8000-000000000001", name: "Demo Dental Relocation", ref: "D-104" };
  const copied = {
    id: "00000000-0000-4000-8000-000000000002",
    name: "Demo Dental Expansion",
    ref: "  ABCDEF01-2345-6789-ABCD-EF0123456789  ",
  };
  const fallback = {
    id: "abcdef01-2345-6789-abcd-ef012345678a",
    name: "Demo Dental Renewal",
    ref: "abcdef01-2345-6789-abcd-ef012345678a",
  };
  const missing = { id: "00000000-0000-4000-8000-000000000004", name: "Demo Dental Move" };
  const deals = [readable, missing, copied, fallback];
  const payload = {
    schema_version: "search.v1",
    deals: deals.map((deal) => ({ ...deal, phase: "site_selection", owner: "joe" })),
    parties: [
      { id: "demo-party", name: "Demo Dental", kind: "company", roles: ["client"], city: null, lead_id: null, deals },
    ],
  };
  await page.route("**/mcp", (route) => {
    const { id, params } = route.request().postDataJSON();
    const result = params.name === "find" ? payload : {};
    return route.fulfill({
      json: { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(result) }] } },
    });
  });
  await page.route("**/{auth/session,api/system-work/session}", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  const results = page.locator("#searchResults");
  const href = (deal: { id: string }) => `/deals?deal=${deal.id}`;
  await t.test("direct deals", async () => {
    await page.goto(`${server.origin}/search?mode=live&q=Demo`);
    for (const deal of deals) {
      const heading = page.getByRole("heading", { name: deal.name, exact: true });
      const row = results.locator(".search-row").filter({ has: heading });
      assert.equal(await row.getByRole("link").getAttribute("href"), href(deal));
      assert.equal(
        await row.locator(".search-meta").textContent(),
        deal === readable ? "D-104 · Site selection · Joe" : "Site selection · Joe",
        deal.name,
      );
    }
  });
  await t.test("deals linked from a party", async () => {
    await page.goto(`${server.origin}/search?mode=live&q=Demo&kinds=deals_via_link`);
    for (const deal of deals) {
      const link = results.locator(`.search-deal-links a[href="${href(deal)}"]`);
      assert.equal(
        await link.textContent(),
        deal === readable ? "Demo Dental Relocation · D-104" : deal.name,
        deal.name,
      );
    }
  });
});

test("Turning Clients off from All returns its practice and deal to their groups, and any chip back on folds them again", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const practice = { id: "demo-practice", name: "Example Family Dental" };
  const personDeal = { id: "demo-deal-3", name: "Avery Example Relocation" };
  const standalone = { id: "demo-deal-2", name: "Demo Dental Expansion" };
  const payload = {
    schema_version: "search.v1",
    parties: [
      {
        id: "demo-person",
        kind: "person",
        name: "Avery Example",
        city: "Sampleton",
        lead_id: null,
        roles: ["client"],
        deals: [personDeal],
        companies: [practice],
      },
      { ...practice, kind: "company", city: null, lead_id: null, roles: [], deals: [personDeal] },
    ],
    deals: [personDeal, standalone].map((deal) => ({ ...deal, phase: "site_selection", owner: "joe" })),
  };
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    await t.test(`${width}x${height}`, async (t) => {
      const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
      page.setDefaultTimeout(4000);
      t.after(() => page.close());
      await page.route("**/mcp", (route) => {
        const { id, params } = route.request().postDataJSON();
        const result = params.name === "find" ? payload : {};
        return route.fulfill({
          json: { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(result) }] } },
        });
      });
      await page.route("**/{auth/session,api/system-work/session}", (route) =>
        route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
      );
      await page.goto(`${server.origin}/search?mode=live&q=Example`);
      const count = page.locator("#searchCount");
      await count.filter({ hasText: "2 results" }).waitFor();
      const rows = (group: string) => page.locator(`[data-group="${group}"] .search-row h3`).allTextContents();
      assert.deepEqual(await rows("clients"), ["Avery Example"]);
      assert.deepEqual(await rows("deals"), [standalone.name]);
      const chip = (name: string) => page.getByRole("button", { name, exact: true });
      await chip("Clients 1").click();
      await count.filter({ hasText: "3 results" }).waitFor();
      assert.equal(await chip("Clients 1").getAttribute("aria-pressed"), "false");
      assert.equal(await chip("Companies 1").getAttribute("aria-pressed"), "true");
      assert.equal(await chip("Deals 2").getAttribute("aria-pressed"), "true");
      assert.deepEqual(await rows("clients"), []);
      assert.deepEqual(await rows("organizations"), [practice.name]);
      assert.deepEqual(await rows("deals"), [personDeal.name, standalone.name]);
      await chip("Clients 1").click();
      for (const name of ["Deals 2", "Clients 1", "Companies 1"]) {
        await chip(name).click();
        await chip(name).and(page.locator('[aria-pressed="false"]')).waitFor();
        await chip(name).click();
        await count.filter({ hasText: "2 results" }).waitFor();
        assert.equal(await chip("All 2").getAttribute("aria-pressed"), "true", name);
        assert.deepEqual(
          await page
            .locator("[data-chip]")
            .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label"))),
          ["Clients 1", "Companies 1", "Deals 2"],
          name,
        );
        assert.deepEqual(await rows("clients"), ["Avery Example"], name);
        assert.deepEqual(await rows("organizations"), [], name);
        assert.deepEqual(await rows("deals"), [standalone.name], name);
      }
      const kinds = () => new URL(page.url()).searchParams.get("kinds");
      for (const name of ["Clients 1", "Deals 2", "Linked deals 1"]) await chip(name).click();
      await page.waitForURL((url) => url.searchParams.get("kinds") === "organizations,deals_via_link");
      await chip("Deals 2").click();
      await page.waitForURL(() => kinds() !== "organizations,deals_via_link");
      assert.equal(kinds(), "organizations,deals");
      assert.equal(await chip("Linked deals 1").count(), 0);
    });
  }
});

test("Back restores a typed search and scope, and clearing removes it", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const { promise: seedReady, resolve: releaseSeed } = Promise.withResolvers<void>();
  t.after(() => releaseSeed());
  await page.route("**/data/board-seed.json", async (route) => {
    await seedReady;
    await route.continue();
  });
  await page.goto(`${server.origin}/search?mode=fixture`);
  releaseSeed();
  await page.getByText("Save search", { exact: true }).waitFor({ state: "attached" });
  await page.locator("#searchQuery").fill("Demo");
  await page.locator("#searchResults a").first().waitFor();
  assert.equal(new URL(page.url()).searchParams.get("q"), "Demo");
  const chip = page.locator("#searchChips [data-chip]").first();
  await chip.click();
  const selected = await chip.getAttribute("data-chip");
  const result = page.locator("#searchResults a").first();
  const destination = await result.getAttribute("href");
  await page.route(`**${destination}`, (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Record</title>" }),
  );
  await result.press("Enter");
  await page.goBack();
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>("#searchQuery")?.value === "Demo", null, {
    timeout: 3000,
  });
  await page.locator(`#searchChips [data-chip="${selected}"][aria-pressed="false"]`).waitFor();
  await page.locator("#searchResults a").first().waitFor();
  await page.locator("#searchQuery").fill("");
  await page.waitForURL((url) => !url.searchParams.has("q"));
});

test("A late search response cannot restore an earlier query", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const { promise: delayed, resolve: release } = Promise.withResolvers<void>();
  const { promise: responseFinished, resolve: finished } = Promise.withResolvers<void>();
  const { promise: first, resolve: started } = Promise.withResolvers<void>();
  await page.route("**/mcp", async (route) => {
    const { id, params } = route.request().postDataJSON();
    if (params.name === "find" && params.arguments.query === "Earlier") {
      started();
      await delayed;
    }
    await route
      .fulfill({
        json: {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify({ schema_version: "search.v1", parties: [], deals: [] }) }],
          },
        },
      })
      .catch(() => {});
    if (params.name === "find" && params.arguments.query === "Earlier") finished();
  });
  await page.route("**/{auth/session,api/system-work/session}", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.goto(`${server.origin}/search?mode=live`);
  await page.locator("#searchQuery").fill("Earlier");
  await first;
  await page.locator("#searchQuery").fill("");
  release();
  await responseFinished;
  await page.waitForFunction(() => document.querySelector<HTMLElement>("#searchState")?.dataset.state === "idle");
  assert.equal(new URL(page.url()).searchParams.has("q"), false);
  assert.equal(await page.locator("#searchQuery").inputValue(), "");
  assert.equal(await page.locator("#searchResults a").count(), 0);
});

test("Back restores typing when leaving before the search debounce", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("**/record-for-search-test", (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Record</title>" }),
  );
  await page.goto(`${server.origin}/search?q=Demo&kinds=deals`);
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>("#searchQuery")?.value === "Demo");
  const historyLength = await page.evaluate(() => history.length);
  await page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>("#searchQuery");
    if (!input) throw Error("Expected #searchQuery");
    input.value = "Demo Dental";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    location.assign("/record-for-search-test");
  });
  await page.waitForURL("**/record-for-search-test");
  await page.goBack();
  await page.waitForFunction(
    () => document.querySelector<HTMLInputElement>("#searchQuery")?.value === "Demo Dental",
    null,
    {
      timeout: 3000,
    },
  );
  assert.equal(new URL(page.url()).searchParams.get("kinds"), "deals");
  assert.equal(await page.evaluate(() => history.length), historyLength + 1);
  await page.waitForFunction(() => document.querySelector("#searchResults")?.getAttribute("aria-busy") === "false");
});

test("Search keeps typing entered while the page loads", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const { promise: layoutReady, resolve: releaseLayout } = Promise.withResolvers<void>();
  t.after(() => releaseLayout());
  const { promise: layoutRequest, resolve: layoutRequested } = Promise.withResolvers<void>();
  await page.route("**/js/ui-app-layout.generated.js{,?v=*}", async (route) => {
    layoutRequested();
    await layoutReady;
    await route.continue();
  });
  const { promise: moduleReady, resolve: releaseModule } = Promise.withResolvers<void>();
  t.after(() => releaseModule());
  const { promise: requested, resolve: moduleRequested } = Promise.withResolvers<void>();
  await page.route("**/js/ui-search.generated.js{,?v=*}", async (route) => {
    moduleRequested();
    await moduleReady;
    await route.continue();
  });
  const queries: string[] = [];
  await page.route("**/mcp", (route) => {
    const { id, params } = route.request().postDataJSON();
    if (params.name === "find") queries.push(params.arguments.query);
    return route.fulfill({
      json: {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify({ schema_version: "search.v1", parties: [], deals: [] }) }],
        },
      },
    });
  });
  await page.route("**/{auth/session,api/system-work/session}", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  const navigation = page.goto(`${server.origin}/search?mode=live`);
  await Promise.all([requested, layoutRequest]);
  const input = page.locator("#searchQuery");
  await input.fill("Demo Dental");
  await input.evaluate((node: HTMLInputElement) => node.setSelectionRange(5, 5));
  releaseLayout();
  await page.locator("#appLayout").waitFor({ state: "attached" });
  assert.equal(await input.evaluate((node) => document.activeElement === node), true);
  assert.equal(await input.evaluate((node: HTMLInputElement) => node.selectionStart), 5);
  await page.keyboard.insertText("New ");
  releaseModule();
  await navigation;
  assert.equal(await input.evaluate((node) => document.activeElement === node), true);
  assert.equal(await input.evaluate((node: HTMLInputElement) => node.selectionStart), 9);
  await page.waitForFunction(() => document.querySelector<HTMLElement>("#searchState")?.dataset.state === "no_match");
  assert.equal(await page.locator("#searchQuery").inputValue(), "Demo New Dental");
  assert.deepEqual(queries, ["Demo New Dental"]);
  assert.equal(new URL(page.url()).searchParams.get("q"), "Demo New Dental");
});

for (const nativeMove of [true, false]) {
  test(`Search keeps IME composition through shell layout (state-preserving move ${nativeMove})`, async (t) => {
    const server = await fixtureServer();
    t.after(() => server.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    if (!nativeMove)
      await page.addInitScript(() => {
        Object.defineProperty(Element.prototype, "moveBefore", { value: undefined });
      });
    const { promise: layoutGate, resolve: releaseLayout } = Promise.withResolvers<void>();
    const { promise: searchGate, resolve: releaseSearch } = Promise.withResolvers<void>();
    const { promise: layoutRequest, resolve: layoutRequested } = Promise.withResolvers<void>();
    const { promise: searchRequest, resolve: searchRequested } = Promise.withResolvers<void>();
    t.after(() => {
      releaseLayout();
      releaseSearch();
    });
    await page.route("**/js/ui-app-layout.generated.js{,?v=*}", async (route) => {
      layoutRequested();
      await layoutGate;
      await route.continue();
    });
    await page.route("**/js/ui-search.generated.js{,?v=*}", async (route) => {
      searchRequested();
      await searchGate;
      await route.continue();
    });
    await page.route("**/mcp", (route) => {
      const { id } = route.request().postDataJSON();
      return route.fulfill({
        json: {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify({ schema_version: "search.v1", parties: [], deals: [] }) }],
          },
        },
      });
    });
    await page.route("**/{auth/session,api/system-work/session}", (route) =>
      route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
    );
    const navigation = page.goto(`${server.origin}/search?mode=live`);
    await Promise.all([layoutRequest, searchRequest]);
    assert.equal(await page.evaluate(() => typeof Element.prototype.moveBefore === "function"), nativeMove);
    const input = page.locator("#searchQuery");
    await input.focus();
    await input.evaluate((node: HTMLInputElement) => {
      window.compositionEvents = [];
      for (const type of ["compositionstart", "compositionupdate", "compositionend"] as const)
        node.addEventListener(type, (event) => window.compositionEvents.push([event.type, event.data]));
    });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 });
    releaseLayout();
    await page.locator("#appLayout").waitFor({ state: "attached" });
    await cdp.send("Input.imeSetComposition", { text: "日本", selectionStart: 2, selectionEnd: 2 });
    await cdp.send("Input.insertText", { text: "日本" });
    assert.equal(await input.inputValue(), "日本");
    const events = await page.evaluate(() => window.compositionEvents);
    assert.deepEqual(
      events.filter(([type]) => type !== "compositionupdate"),
      [
        ["compositionstart", ""],
        ["compositionend", "日本"],
      ],
    );
    assert.ok(events.some(([type, data]) => type === "compositionupdate" && data === "に"));
    assert.ok(events.some(([type, data]) => type === "compositionupdate" && data === "日本"));
    assert.equal(await input.evaluate((node) => document.activeElement === node), true);
    releaseSearch();
    await navigation;
    if (!nativeMove) {
      await page.locator("#searchForm button").focus();
      assert.equal(await input.evaluate((node) => Boolean(node.closest("#appMainSlot"))), false);
      await page.locator("a[data-app-nav-item]").first().focus();
      await page.locator("#appMainSlot #searchQuery").waitFor({ state: "attached" });
    }
  });
}

test("Fallback waits for composition to end after focus leaves", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.addInitScript(() => {
    Object.defineProperty(Element.prototype, "moveBefore", { value: undefined });
  });
  const { promise: gate, resolve: releaseLayout } = Promise.withResolvers<void>();
  const { promise: requested, resolve: layoutRequested } = Promise.withResolvers<void>();
  t.after(() => releaseLayout());
  await page.route("**/js/ui-app-layout.generated.js{,?v=*}", async (route) => {
    layoutRequested();
    await gate;
    await route.continue();
  });
  const navigation = page.goto(`${server.origin}/search?mode=fixture`);
  await requested;
  const input = page.locator("#searchQuery");
  await input.focus();
  await input.dispatchEvent("compositionstart", { data: "" });
  releaseLayout();
  await navigation;
  await page.locator("a[data-app-nav-item]").first().focus();
  assert.equal(await input.evaluate((node) => Boolean(node.closest("#appMainSlot"))), false);
  await input.dispatchEvent("compositionend", { data: "日本" });
  await page.locator("#appMainSlot #searchQuery").waitFor({ state: "attached" });
});

test("The search control opens a lead in its Leads drawer", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const lead = required(leads[0]);
  await page.route("**/mcp", (route) => {
    const { id, params } = route.request().postDataJSON();
    const payload =
      params.name === "lead-board"
        ? { ...workspace(), ...(params.arguments.lead_id === lead.id && { detail: detail(lead) }) }
        : params.name === "quiet-follow-ups"
          ? emptyQuietFollowUps()
          : {};
    return route.fulfill({
      json: { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } },
    });
  });
  await page.route("**/{auth/session,api/system-work/session}", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.goto(`${server.origin}/search?mode=live`);
  await page.getByRole("button", { name: "Quick switcher" }).waitFor();
  await page.evaluate(
    async (party) => {
      const { openQuickSwitcher }: QuickSwitcherModule = await import(String("/js/ui-quick-switcher.generated.js"));
      openQuickSwitcher({
        opener: document.querySelector(".quick-switcher-toggle"),
        pages: [],
        search: async () => ({ schema_version: "search.v1", deals: [], parties: [party], files: [], emails: [] }),
      });
    },
    {
      id: lead.party_id,
      kind: "person",
      name: lead.doctor_name,
      city: null,
      lead_id: lead.id,
      roles: ["lead"],
      deals: [],
    },
  );
  await page.getByRole("combobox", { name: "Jump to" }).fill(lead.doctor_name);
  await page.getByRole("option", { name: new RegExp(`${lead.doctor_name}.*Contact`) }).click();
  await page.waitForURL(`${server.origin}/leads?lead=${lead.id}`);
  await page
    .locator("#leadDetail #detailTitle")
    .and(page.getByRole("heading", { name: lead.doctor_name, exact: true }))
    .waitFor();
});

test("Search holds still on a computer: one title, one-line rows, results scroll under the search box", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const parties = Array.from({ length: 30 }, (_, n) => ({
    id: id(n + 1),
    name: `Demo Practice ${n + 1}`,
    kind: "company",
    roles: ["client"],
    city: "Demo City",
    lead_id: null,
    deals: [],
  }));
  await page.route("**/mcp", (route) => {
    const { id: rid, params } = route.request().postDataJSON();
    const payload = params.name === "find" ? { schema_version: "search.v1", parties, deals: [] } : {};
    return route.fulfill({
      json: { jsonrpc: "2.0", id: rid, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } },
    });
  });
  await page.route("**/{auth/session,api/system-work/session}", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.goto(`${server.origin}/search?mode=live&q=Demo`);
  await page.locator("#searchCount").filter({ hasText: "30 results" }).waitFor();
  const titles = await page
    .getByRole("heading", { name: "Search", exact: true })
    .evaluateAll((nodes) =>
      nodes.filter((node) => node.checkVisibility()).map((node) => node.closest("#appTopbar") !== null),
    );
  assert.deepEqual(titles, [true], "the title shows once, in the top bar");
  const row = page.locator(".search-row").first();
  const [nameBox, metaBox] = await Promise.all([row.locator("h3").boundingBox(), row.locator("p").boundingBox()]);
  const name = required(nameBox),
    meta = required(metaBox);
  assert.ok(meta.y >= name.y + name.height - 1, "a result is two lines: its name, then what it is");
  const box = await page.locator("#searchQuery").boundingBox();
  await page.locator(".search-row").last().scrollIntoViewIfNeeded();
  assert.equal(await page.evaluate(() => document.scrollingElement?.scrollTop), 0);
  assert.deepEqual(await page.locator("#searchQuery").boundingBox(), box, "the search box stays put");
  const saveSearch = page.locator("details[data-search=views] > summary");
  assert.ok(await saveSearch.isVisible());
  assert.ok(required(await saveSearch.boundingBox()).y + 32 <= 640);
  assert.equal(await page.locator("#saveViewButton").isVisible(), false);
});

test("older Client and Vendor links open the card at its current address", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const id = "00000000-0000-4000-8000-000000000001";
  await page.route("**/{auth/session,api/system-work/session}", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  for (const [dataset, parameter, ref, name] of [
    ["clients", "record", "C-013", "Demo Practice 01"],
    ["vendors", "id", "V-CPA-006", "Demo Partner 01"],
  ] as const) {
    const recordReads: string[] = [];
    await page.route(`**/api/v1/business/${dataset}**`, (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith(`/${ref}`)) {
        recordReads.push(ref);
        url.pathname = `/api/v1/business/${dataset}/${id}`;
      } else if (url.pathname.endsWith(`/${id}`)) {
        recordReads.push(id);
      }
      return route.fulfill({ json: directoryFixture(url.href) });
    });
    await page.goto(`${server.origin}/${dataset}?owner=joe&${parameter}=${ref}`);
    await page.locator("#recordTitle").filter({ hasText: name }).waitFor({ timeout: 4000 });
    const url = new URL(page.url());
    assert.equal(url.searchParams.get("record"), id);
    assert.equal(url.searchParams.get("owner"), "joe");
    assert.equal(url.searchParams.has("id"), false);
    assert.deepEqual(recordReads, [ref]);
  }
});

for (const [width, height] of [
  [320, 700],
  [390, 844],
  [900, 700],
] as const) {
  test(`Search rows with long names stay inside a ${width}-wide window`, async (t) => {
    const server = await fixtureServer();
    t.after(() => server.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const touch = width <= 390;
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: touch, reducedMotion: "reduce" });
    const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const deals = [
      { id: id(90), name: "Demo Deal Alpha With A Very Long Linked Deal Name Here" },
      { id: id(91), name: "Demo Deal Beta With Another Long Name" },
    ];
    const parties = Array.from({ length: 4 }, (_, n) => ({
      id: id(n + 1),
      name: `Demo Practice With A Long Made Up Name Number ${n + 1}`,
      kind: "company",
      roles: ["client"],
      city: "Example North Basin and Greater Meadow Valley Metropolitan Area",
      lead_id: null,
      deals,
    }));
    await page.route("**/mcp", (route) => {
      const { id: rid, params } = route.request().postDataJSON();
      const payload = params.name === "find" ? { schema_version: "search.v1", parties, deals: [] } : {};
      return route.fulfill({
        json: { jsonrpc: "2.0", id: rid, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } },
      });
    });
    await page.route("**/{auth/session,api/system-work/session}", (route) =>
      route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
    );
    await page.goto(`${server.origin}/search?mode=live&q=Demo`);
    await page.locator("#searchCount").filter({ hasText: "4 results" }).waitFor();
    const fit = await page.evaluate(() => {
      const results = document.querySelector(".search-results");
      const link = document.querySelector(".search-row .search-deal-links li:nth-child(2)");
      if (!results || !link) throw Error("Expected the results and a second linked deal");
      return {
        page: document.documentElement.scrollWidth,
        results: results.scrollWidth - results.clientWidth,
        linkRight: link.getBoundingClientRect().right,
        inner: innerWidth,
      };
    });
    assert.ok(fit.page <= fit.inner, `the page does not scroll sideways (${fit.page} > ${fit.inner})`);
    assert.equal(fit.results, 0, "the results do not scroll sideways");
    assert.ok(fit.linkRight <= fit.inner, "the second linked deal sits inside the window");
    if (touch) {
      const toolbar = await page.locator(".search-toolbar").evaluate((bar) => {
        const box = (selector: string) => {
          const node = bar.querySelector(selector);
          if (!node) throw Error(`Expected ${selector}`);
          return node.getBoundingClientRect();
        };
        const field = box("#searchQuery");
        const submit = box('button[type="submit"]');
        const count = box("#searchCount");
        const scope = box("#searchChips");
        return {
          field: field.height,
          submit: submit.height,
          chip: box(".chip").height,
          countFits: count.top >= field.top && count.bottom <= field.bottom,
          scopeBelow: scope.top >= field.bottom,
        };
      });
      assert.ok(Math.min(toolbar.field, toolbar.submit, toolbar.chip) >= 44);
      assert.ok(toolbar.countFits && toolbar.scopeBelow, "the count stays with the field and the filters stay below");
      const meta = await page.locator(".search-meta").evaluateAll((nodes) =>
        nodes.map((node) => {
          const text = document.createRange();
          text.selectNodeContents(node);
          return {
            boxes: node.getClientRects().length,
            lines: new Set([...text.getClientRects()].map((rect) => rect.top)).size,
          };
        }),
      );
      assert.deepEqual(
        meta,
        Array.from({ length: 4 }, () => ({ boxes: 1, lines: 1 })),
      );
      const [firstLink, secondLink] = await page
        .locator(".search-deal-links")
        .first()
        .getByRole("link")
        .evaluateAll((links) =>
          links.map((link) => {
            const { top, bottom, height } = link.getBoundingClientRect();
            return { top, bottom, height };
          }),
        );
      const first = required(firstLink),
        second = required(secondLink);
      assert.ok(first.height >= 44 && second.height >= 44, "each linked deal has a 44px touch target");
      assert.ok(second.top >= first.bottom && second.top - first.bottom <= 1, "stacked links meet without overlapping");
      const row = page.locator(".search-row").first();
      const title = row.getByRole("heading").getByRole("link");
      const line = required(await row.locator(".search-meta").boundingBox());
      await page.touchscreen.tap(line.x + 4, line.y + line.height / 2);
      const sheet = page.getByRole("dialog", { name: "Selected result" });
      assert.equal(
        await sheet.getByRole("heading", { name: required(parties[0]).name, exact: true }).isVisible(),
        true,
      );
      await sheet.getByRole("button", { name: "Close" }).tap();
      assert.equal(await sheet.isVisible(), false);
      assert.equal(await title.evaluate((link) => document.activeElement === link), true);
      await row.locator(".search-deal-links a").first().tap();
      await page.waitForURL(`${server.origin}/deals?deal=${required(deals[0]).id}`);
    }
  });
}

async function seedRecentSearches(page: Page, origin: string, recents: string[]) {
  const { promise: sessionReady, resolve: releaseSession } = Promise.withResolvers<void>();
  await page.route("**/{auth/session,api/system-work/session}", async (route) => {
    if (new URL(route.request().url()).pathname === "/auth/session") await sessionReady;
    await route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } });
  });
  await page.goto(`${origin}/search?mode=live`);
  releaseSession();
  await page.getByRole("button", { name: "Joe: account and settings", exact: true }).waitFor();
  await page.evaluate(
    (list) => localStorage.setItem("doctorcre.recent-searches.v1:joe", JSON.stringify(list)),
    recents,
  );
}

test("Five long recent searches at 1280x640 never show a cut-off chip and leave the result count whole", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
  const recents = [
    "a long clinic name search",
    "another quite long practice name",
    "third long made up search text",
    "fourth long made up search text",
    "fifth long made up search text",
  ];
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const parties = [
    { id: id(1), name: "Demo Dental Person", kind: "person", roles: [], city: null, lead_id: null, deals: [] },
    ...Array.from({ length: 3 }, (_, n) => ({
      id: id(n + 2),
      name: `Demo Dental Practice ${n}`,
      kind: "company",
      roles: ["client"],
      city: null,
      lead_id: null,
      deals: [],
    })),
    { id: id(9), name: "Demo Dental Vendor", kind: "company", roles: ["vendor"], city: null, lead_id: null, deals: [] },
  ];
  await page.route("**/mcp", (route) => {
    const { id: rid, params } = route.request().postDataJSON();
    const payload =
      params.name === "find"
        ? {
            schema_version: "search.v1",
            parties,
            deals: [{ id: "d01", name: "Demo Dental Deal", phase: "site_selection", owner: "joe" }],
          }
        : {};
    return route.fulfill({
      json: { jsonrpc: "2.0", id: rid, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } },
    });
  });
  await seedRecentSearches(page, server.origin, recents);
  await page.goto(`${server.origin}/search?mode=live&q=Demo%20Dental`);
  await page
    .locator("#searchCount")
    .filter({ hasText: /^\d+ results$/ })
    .waitFor();
  await page.locator("#recentSearches .chip").first().waitFor();
  const fit = await page.evaluate(() => {
    const box = (node: Element) => node.getBoundingClientRect();
    const recent = document.querySelector("#recentSearches");
    const count = document.querySelector("#searchCount");
    if (!recent || !count) throw Error("Expected the recent searches and the count");
    const bar = box(recent);
    const label = (chip: Element) => {
      if (!chip.firstElementChild) throw Error("Expected a chip label");
      return chip.firstElementChild;
    };
    const chips = [...document.querySelectorAll<HTMLElement>("#recentSearches .chip")].map((chip) => ({
      chip,
      rect: box(chip),
    }));
    return {
      count: { overflow: count.scrollWidth - count.clientWidth, left: box(count).left, right: box(count).right },
      bar: { left: bar.left, right: bar.right, bottom: bar.bottom },
      chips: chips.map(({ chip, rect }) => ({
        text: chip.dataset.recent,
        title: chip.title,
        rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
        ellipsis: getComputedStyle(label(chip)).textOverflow,
      })),
    };
  });
  const shown = fit.chips.filter((chip) => chip.rect.top < fit.bar.bottom);
  assert.ok(shown.length > 0, "at least the newest chip shows");
  assert.deepEqual(
    shown.map((chip) => chip.text),
    recents.slice(0, shown.length),
    "the newest chips stay",
  );
  for (const chip of fit.chips) {
    assert.equal(chip.title, chip.text, "the full text is the title");
    assert.equal(chip.ellipsis, "ellipsis");
  }
  for (const chip of shown) {
    assert.ok(
      chip.rect.left >= fit.bar.left - 0.5 &&
        chip.rect.right <= fit.bar.right + 0.5 &&
        chip.rect.bottom <= fit.bar.bottom + 0.5,
      `${chip.text} is whole inside the row`,
    );
  }
  assert.equal(fit.count.overflow, 0, "the results count is not cut");
  assert.ok(fit.count.right <= 1280, "the results count sits whole at the end of the band");
});

test("Tab from the search box reaches every recent search and slides each into view", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
  const recents = [
    "a long clinic name search for downtown dental",
    "another quite long practice name in midtown",
    "third long made up search text for a vendor",
    "fourth long made up search text for a lead",
    "fifth long made up search text for a deal",
  ];
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const parties = [
    { id: id(1), name: "Demo Dental Person", kind: "person", roles: [], city: null, lead_id: null, deals: [] },
    ...Array.from({ length: 3 }, (_, n) => ({
      id: id(n + 2),
      name: `Demo Dental Practice ${n}`,
      kind: "company",
      roles: ["client"],
      city: null,
      lead_id: null,
      deals: [],
    })),
    { id: id(9), name: "Demo Dental Vendor", kind: "company", roles: ["vendor"], city: null, lead_id: null, deals: [] },
  ];
  await page.route("**/mcp", (route) => {
    const { id: rid, params } = route.request().postDataJSON();
    const payload =
      params.name === "find"
        ? {
            schema_version: "search.v1",
            parties,
            deals: [{ id: "d01", name: "Demo Dental Deal", phase: "site_selection", owner: "joe" }],
          }
        : {};
    return route.fulfill({
      json: { jsonrpc: "2.0", id: rid, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } },
    });
  });
  await seedRecentSearches(page, server.origin, recents);
  await page.goto(`${server.origin}/search?mode=live&q=Demo%20Dental`);
  await page
    .locator("#searchCount")
    .filter({ hasText: /^\d+ results$/ })
    .waitFor();
  await page.locator("#recentSearches .chip").first().waitFor();
  assert.equal(await page.locator("#recentSearches .chip").count(), 5);

  const tabFromSearch = async () => {
    await page.locator("#searchQuery").focus();
    const landed: { text: string; chip: Box; row: Box }[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press("Tab");
      const focus = await page.evaluate(() => {
        const chip = document.activeElement;
        const bar = document.querySelector("#recentSearches");
        if (!(chip instanceof HTMLElement) || !bar?.contains(chip) || !chip.dataset.recent) return null;
        const box = chip.getBoundingClientRect();
        const row = bar.getBoundingClientRect();
        return {
          text: chip.dataset.recent,
          chip: { left: box.left, right: box.right, top: box.top, bottom: box.bottom },
          row: { left: row.left, right: row.right, top: row.top, bottom: row.bottom },
        };
      });
      if (!focus) {
        if (landed.length) break;
        continue;
      }
      if (seen.has(focus.text)) break;
      seen.add(focus.text);
      landed.push(focus);
    }
    return landed;
  };

  const inside = (chip: Box, row: Box) =>
    chip.left >= row.left - 0.5 &&
    chip.right <= row.right + 0.5 &&
    chip.top >= row.top - 0.5 &&
    chip.bottom <= row.bottom + 0.5;

  // Recent searches have their own row under the band; it slides sideways, so every chip is reachable and none is held back.
  const pass = await tabFromSearch();
  assert.deepEqual(
    pass.map((focus) => focus.text),
    recents,
    "Tab reaches every recent search, newest first",
  );
  for (const focus of pass) assert.ok(inside(focus.chip, focus.row), `${focus.text} is inside the row when focused`);
});

test("Every scope pill sits whole beside the count on a computer, slides on a phone, and a match reads as emphasis", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, height, theme] of [
    [1440, 900, "dark"],
    [1280, 640, "light"],
    [390, 844, "dark"],
  ] as const) {
    await t.test(`${width}x${height} ${theme}`, async (t) => {
      const page = await browser.newPage({ viewport: { width, height }, colorScheme: theme, reducedMotion: "reduce" });
      t.after(() => page.close());
      await page.addInitScript(
        (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
        theme,
      );
      await page.goto(`${server.origin}/search?mode=fixture&q=a`);
      await page.locator("#searchChips [data-chip-all]").waitFor();
      await page
        .locator("#searchCount")
        .filter({ hasText: /\d+ results/ })
        .waitFor();
      const fit = await page.evaluate(() => {
        const box = (node: Element) => node.getBoundingClientRect();
        const strip = document.getElementById("searchChips");
        const counter = document.getElementById("searchCount");
        const mark = document.querySelector(".search-row mark");
        const form = document.getElementById("searchForm");
        if (!strip || !counter || !mark || !form) throw Error("Expected the scope strip, count, match and form");
        const count = box(counter);
        const style = getComputedStyle(mark);
        return {
          strip: {
            left: box(strip).left,
            right: box(strip).right,
            slides: strip.scrollWidth > strip.clientWidth,
            scrollPadding: getComputedStyle(strip).scrollPaddingLeft,
          },
          chips: [...strip.querySelectorAll<HTMLElement>(".chip")].map((chip) => ({
            left: box(chip).left,
            right: box(chip).right,
            top: box(chip).top,
            label: chip.textContent,
            count: chip.dataset.count,
          })),
          count: { left: count.left, top: count.top, bottom: count.bottom },
          form: {
            top: box(form).top,
            bottom: box(form).bottom,
          },
          sideways: document.documentElement.scrollWidth - innerWidth,
          mark: { line: style.textDecorationLine, shadow: style.boxShadow, weight: Number(style.fontWeight) },
        };
      });
      assert.equal(fit.sideways, 0, "the page does not scroll sideways");
      if (width >= 1024) {
        assert.equal(fit.strip.slides, false, `every pill fits (${JSON.stringify(fit.chips)})`);
        for (const chip of fit.chips)
          assert.ok(
            chip.right <= fit.strip.right + 0.5 && chip.right <= fit.count.left,
            "a pill never runs under the count",
          );
      } else {
        assert.equal(fit.strip.slides, true);
        assert.equal(new Set(fit.chips.map((chip) => Math.round(chip.top))).size, 1);
        assert.ok(
          fit.count.top >= fit.form.top && fit.count.bottom <= fit.form.bottom,
          "the count sits beside the search form",
        );
      }
      assert.equal(fit.mark.line, "none");
      assert.equal(fit.mark.shadow, "none", "a match draws no rule under it");
      assert.ok(fit.mark.weight >= 600, "a match is heavier than the name around it");
      const seams = await page.locator(".search-row + .search-row").evaluateAll((rows) =>
        rows.map((row) => {
          const style = getComputedStyle(row);
          const seam = getComputedStyle(row, "::before");
          return {
            shadow: style.boxShadow,
            height: seam.height,
            radius: seam.borderRadius,
            left: seam.left,
            padding: style.paddingLeft,
          };
        }),
      );
      assert.ok(seams.length > 0, "the fixture includes neighboring rows");
      for (const seam of seams) {
        assert.deepEqual(seam, {
          shadow: "none",
          height: "1px",
          radius: "0px",
          left: seam.padding,
          padding: seam.padding,
        });
      }
      await t.test("names include the visible counts", async () => {
        for (const chip of fit.chips) {
          const name = `${chip.label} ${chip.count}`;
          assert.equal(await page.getByRole("button", { name, exact: true }).count(), 1, name);
        }
      });
      await t.test("All leads the pills and carries the ring while no type is chosen", async () => {
        assert.equal(required(fit.chips[0]).label, "All");
        assert.equal(await page.locator("#searchChips [data-chip-all]").getAttribute("aria-pressed"), "true");
        assert.equal(
          await page.locator("#searchChips").evaluate((strip) => getComputedStyle(strip, "::after").display),
          width < 1024 ? "grid" : "none",
        );
      });
      // A keyboard-focused result draws one rounded ring on its row; the shell's own ring never adds a second one.
      await page.keyboard.press("Tab");
      const ring = await page
        .locator(".search-row h3 a")
        .first()
        .evaluate((link) => {
          link.focus();
          const row = link.closest(".search-row");
          if (!row) throw Error("Expected the result row");
          return {
            visible: link.matches(":focus-visible"),
            link: getComputedStyle(link).outlineStyle,
            row: getComputedStyle(row).outlineStyle,
            radius: getComputedStyle(row).borderTopLeftRadius,
          };
        });
      assert.deepEqual(ring, { visible: true, link: "none", row: "solid", radius: ring.radius });
      assert.notEqual(ring.radius, "0px");
      const firstOfPair = page.locator(".search-row:has(+ .search-row) h3 a").first();
      await firstOfPair.click();
      const selected = page.locator('.search-row[data-selected="true"]');
      await selected.waitFor({ state: "attached" });
      assert.match(await selected.evaluate((row) => getComputedStyle(row).boxShadow), /inset/);
      assert.deepEqual(
        await selected.evaluate((row) => {
          const next = row.nextElementSibling;
          if (!next) throw Error("Expected the following row");
          return [row, next].map((neighbor) => getComputedStyle(neighbor, "::before").backgroundColor.endsWith(", 0)"));
        }),
        [true, true],
      );
    });
  }
});

test("Singleton groups leave room for seven results at 1280×640", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const theme of ["light", "dark"] as const) {
    await t.test(theme, async (t) => {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 640 },
        colorScheme: theme,
        reducedMotion: "reduce",
      });
      t.after(() => page.close());
      await page.addInitScript(
        (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
        theme,
      );
      await page.goto(`${server.origin}/search?mode=fixture&q=Pensacola`);
      const results = page.locator("#searchResults");
      await results.locator(".search-row").first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      const fit = await results.evaluate((results) => {
        const { top, bottom } = results.getBoundingClientRect();
        const rows = [...results.querySelectorAll(".search-row")];
        const bottomOf = (node: Element | null) => {
          if (!node) throw Error("Expected a row heading");
          return node.getBoundingClientRect().bottom;
        };
        return {
          firstGroups: [...results.querySelectorAll("[data-group]")]
            .slice(0, 4)
            .map((group) => group.querySelectorAll(".search-row").length),
          visible: rows.filter((row) => {
            const box = row.getBoundingClientRect();
            return box.top >= top - 0.5 && box.bottom <= bottom + 0.5;
          }).length,
          allFit: rows.every((row) => {
            const height = row.getBoundingClientRect().height;
            const meta = row.querySelector(".search-meta");
            if (!meta && !row.querySelector(".search-deal-links")) return height >= 32 && height < 48;
            return height >= 48 && (!meta || meta.getBoundingClientRect().top >= bottomOf(row.querySelector("h3")));
          }),
          sticky: [...results.querySelectorAll(".search-group-title")].every(
            (title) => getComputedStyle(title).position === "sticky",
          ),
          scrollTop: document.scrollingElement?.scrollTop,
        };
      });
      assert.deepEqual(fit.firstGroups, [1, 1, 1, 1]);
      assert.ok(fit.visible >= 7, `Only ${fit.visible} results are fully visible`);
      assert.ok(fit.allFit);
      assert.ok(fit.sticky);
      assert.equal(fit.scrollTop, 0);
      const fold = await results.evaluate((results) => {
        const { display, backgroundImage } = getComputedStyle(results, "::after");
        const height = results.scrollHeight;
        const override = document.createElement("style");
        override.textContent = ".search-results::after { display: none !important; }";
        document.head.append(override);
        const without = results.scrollHeight;
        override.remove();
        const box = results.getBoundingClientRect();
        return { display, backgroundImage, height, without, x: box.left + 40, y: box.bottom - 1 };
      });
      assert.equal(fold.display, "block", "more results below show the fold hairline");
      assert.equal(fold.backgroundImage, "none");
      assert.equal(fold.height, fold.without, "the hairline adds no scroll height");
      assert.ok(
        near(await pixelAt(page, fold.x, fold.y), await tokenRgb(page, "--fg-3")),
        "the hairline sits on the list frame’s last pixel row",
      );
      await results.evaluate((results) => {
        results.scrollTop = results.scrollHeight;
      });
      await page.waitForFunction(() => {
        const results = document.querySelector("#searchResults");
        if (!results) throw Error("Expected #searchResults");
        return getComputedStyle(results, "::after").display === "none";
      });
    });
  }
});

test("Search reading pane frames facts and linked deals, contextualizes Ask Doc, and tints selection", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const payload = {
    schema_version: "search.v1",
    deals: [{ id: "d-craft-1", name: "Demo Cedar Renewal", phase: "negotiation", owner: "joe", ref: "D-201" }],
    parties: [
      {
        id: "p-craft-1",
        name: "Demo Cedar Practice",
        kind: "company",
        roles: ["client"],
        city: "Example City",
        lead_id: null,
        deals: [
          { id: "d-craft-2", name: "Demo Cedar Expansion", ref: "D-202" },
          { id: "d-craft-3", name: "Demo Cedar Lease", ref: "demo cedar lease" },
        ],
      },
    ],
  };
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  t.after(() => page.close());
  await page.addInitScript(() =>
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme: "light" })),
  );
  await page.route("**/{auth/session,api/system-work/session}", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route("**/mcp", (route) => {
    const { id, params } = route.request().postDataJSON();
    const result = params.name === "find" ? payload : {};
    return route.fulfill({
      json: { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(result) }] } },
    });
  });
  await page.goto(`${server.origin}/search?mode=live&q=Cedar`);
  const dealRow = page.locator('[data-group="deals"] .search-row').first();
  await dealRow.locator("h3 a").click();
  const pane = page.locator("#searchPane");
  await pane.locator(".v2-pane-facts").waitFor();

  const dealStyle = await page.evaluate(() => {
    function must<T>(node: T | null, name: string) {
      if (!node) throw Error(`Expected ${name}`);
      return node;
    }
    const row = must(document.querySelector('[data-group="deals"] .search-row[data-selected="true"]'), "the row");
    const facts = must(document.querySelector("#searchPane .v2-pane-facts"), "the facts");
    const phase = must(facts.querySelector('[data-phase="negotiation"]'), "the phase");
    const input = must(document.querySelector<HTMLInputElement>("#searchPane form input"), "the Ask Doc input");
    const ask = must(document.querySelector("#searchPane form a"), "Ask Doc");
    const open = must(document.querySelector("#searchPane .v2-pane-band a"), "Open");
    const eyebrowInBand = Boolean(document.querySelector("#searchPane .v2-pane-band > .v2-pane-eyebrow"));
    const save = must(document.querySelector<HTMLDetailsElement>("details[data-search=views]"), "save search");
    const warmShadow = getComputedStyle(row).boxShadow;
    document.documentElement.dataset.colorAssist = "on";
    const assistShadow = getComputedStyle(row).boxShadow;
    delete document.documentElement.dataset.colorAssist;
    return {
      rowBg: getComputedStyle(row).backgroundColor,
      warmShadow,
      assistShadow,
      factsBorder: getComputedStyle(facts).borderTopWidth,
      factsRadius: getComputedStyle(facts).borderTopLeftRadius,
      phaseToneDiffers:
        getComputedStyle(phase).color !== getComputedStyle(must(facts.querySelector("dd"), "a fact")).color,
      placeholder: input.placeholder,
      askHasIcon: Boolean(ask.querySelector(".v2-icon")),
      openHasIcon: Boolean(open.querySelector(".v2-icon")),
      eyebrowInBand,
      saveStartsClosed: !save.open,
    };
  });
  assert.notEqual(dealStyle.rowBg, "rgba(0, 0, 0, 0)");
  assert.match(dealStyle.warmShadow, /inset/);
  assert.notEqual(dealStyle.assistShadow, dealStyle.warmShadow);
  assert.match(dealStyle.assistShadow, /inset/);
  assert.equal(dealStyle.factsBorder, "1px");
  assert.notEqual(dealStyle.factsRadius, "0px");
  assert.equal(dealStyle.phaseToneDiffers, true);
  assert.equal(dealStyle.placeholder, "Ask about this deal");
  assert.equal(dealStyle.askHasIcon, true);
  assert.equal(dealStyle.openHasIcon, true);
  assert.equal(dealStyle.eyebrowInBand, true);
  assert.equal(dealStyle.saveStartsClosed, true);

  const chip = page.locator("#searchChips [data-chip]").first();
  await chip.hover();
  assert.equal(
    await chip.evaluate((node) => getComputedStyle(node).boxShadow),
    "none",
    "hovering an unchosen type chip while All is active never draws the selected ring",
  );

  await page.locator('[data-group="clients"] .search-row h3 a').first().click();
  const dealCard = await pane
    .locator(".search-pane-deals a")
    .first()
    .evaluate((link) => ({
      border: getComputedStyle(link).borderTopWidth,
      decoration: getComputedStyle(link).textDecorationLine,
      hasIcon: Boolean(link.querySelector(".v2-icon")),
      placeholder: document.querySelector<HTMLInputElement>("#searchPane form input")?.placeholder,
    }));
  assert.equal(dealCard.border, "1px");
  assert.equal(dealCard.decoration, "none");
  assert.equal(dealCard.hasIcon, true);
  assert.equal(dealCard.placeholder, "Ask about this client");
  const linkedLabels = ["Demo Cedar Expansion · D-202", "Demo Cedar Lease"];
  assert.deepEqual(await page.locator('[data-group="clients"] .search-deal-links a').allTextContents(), linkedLabels);
  assert.deepEqual(await pane.locator(".search-pane-deals a > span").allTextContents(), linkedLabels);
});

test("Phone scope pills never clip mid-word behind the overflow cap across arbitrary kind combinations", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    reducedMotion: "reduce",
  });
  t.after(() => page.close());
  const payload = {
    schema_version: "search.v1",
    parties: [
      {
        id: "00000000-0000-4000-8000-000000000301",
        name: "Harbor Client Group",
        kind: "company",
        roles: ["client"],
        city: "Mobile",
        lead_id: null,
        deals: [],
      },
      {
        id: "00000000-0000-4000-8000-000000000302",
        name: "Harbor Vendor Builders",
        kind: "company",
        roles: ["vendor"],
        city: "Mobile",
        lead_id: null,
        deals: [],
      },
      {
        id: "00000000-0000-4000-8000-000000000303",
        name: "Harbor Holdings LLC",
        kind: "company",
        roles: [],
        city: "Mobile",
        lead_id: null,
        deals: [],
      },
    ],
    deals: [{ id: "deal-304", name: "Harbor Medical Suite", phase: "research", owner: "joe" }],
  };
  await page.route("**/{auth/session,api/system-work/session}", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route("**/mcp", (route) => {
    const { id, params } = route.request().postDataJSON();
    const result = params.name === "find" ? payload : {};
    return route.fulfill({
      json: { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(result) }] } },
    });
  });
  await page.goto(`${server.origin}/search?mode=live&q=Harbor`);
  await page.locator('#searchChips [data-chip="deals"]').waitFor();
  await page.evaluate(() => document.fonts.ready);

  const initial = await page.evaluate(() => {
    const bar = document.getElementById("searchChips");
    if (!bar) throw Error("Expected #searchChips");
    const row = bar.getBoundingClientRect();
    const cap = Number.parseFloat(getComputedStyle(bar, "::after").width) || 24;
    const limit = row.right - cap;
    return {
      slides: bar.scrollWidth > bar.clientWidth,
      limit,
      chips: [...bar.querySelectorAll(".chip")].map((chip) => ({
        label: chip.textContent,
        right: chip.getBoundingClientRect().right,
        opacity: getComputedStyle(chip).opacity,
        clipped: chip.hasAttribute("data-chip-clipped"),
      })),
    };
  });
  assert.equal(initial.slides, true);
  for (const chip of initial.chips) {
    if (chip.opacity !== "0") {
      assert.ok(
        chip.right <= initial.limit + 0.5,
        `${chip.label} (${chip.right}) must not cross cap edge (${initial.limit})`,
      );
    }
  }

  await page.evaluate(() => {
    const bar = document.getElementById("searchChips");
    if (!bar) throw Error("Expected #searchChips");
    bar.scrollLeft = bar.scrollWidth;
    bar.dispatchEvent(new Event("scroll"));
  });
  const endState = await page.evaluate(() =>
    [...document.querySelectorAll("#searchChips .chip")].map((chip) => ({
      label: chip.textContent,
      opacity: getComputedStyle(chip).opacity,
      clipped: chip.hasAttribute("data-chip-clipped"),
    })),
  );
  assert.equal(
    endState.every((chip) => chip.opacity === "1" && !chip.clipped),
    true,
  );

  // Reopening a mid-row or end-row filter pill keeps it revealed and clear of the cap after scroll snap settles.
  for (const [url, kind] of [
    [`${server.origin}/search?mode=live&q=Harbor&kinds=organizations`, "organizations"],
    [`${server.origin}/search?mode=fixture&q=a&kinds=clients`, "clients"],
  ] as const) {
    await page.goto(url);
    await page.locator(`#searchChips [data-chip="${kind}"][aria-pressed="true"]`).waitFor();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const reopened = await page.evaluate((chipId) => {
      const bar = document.getElementById("searchChips");
      const chip = bar?.querySelector(`[data-chip="${chipId}"]`);
      if (!bar || !chip) throw Error(`Expected the ${chipId} chip`);
      const row = bar.getBoundingClientRect();
      const cap = Number.parseFloat(getComputedStyle(bar, "::after").width) || 24;
      const overflowEnd = bar.scrollWidth - bar.clientWidth - bar.scrollLeft > 1;
      const limit = overflowEnd ? row.right - cap : row.right;
      const box = chip.getBoundingClientRect();
      return {
        opacity: getComputedStyle(chip).opacity,
        clipped: chip.hasAttribute("data-chip-clipped"),
        left: box.left,
        right: box.right,
        rowLeft: row.left,
        limit,
        scrollLeft: bar.scrollLeft,
      };
    }, kind);
    assert.equal(reopened.opacity, "1", `${kind} chip stays visible (${JSON.stringify(reopened)})`);
    assert.equal(reopened.clipped, false, `${kind} chip is not clipped (${JSON.stringify(reopened)})`);
    assert.ok(
      reopened.left >= reopened.rowLeft - 0.5 && reopened.right <= reopened.limit + 0.5,
      `reopened ${kind} chip sits clear of the cap (${JSON.stringify(reopened)})`,
    );
  }

  // Tabbing into Companies from a full fixture view scrolls it clear of the overflow cap too.
  await page.goto(`${server.origin}/search?mode=fixture&q=a`);
  await page.locator('#searchChips [data-chip="organizations"]').waitFor();
  await page.locator("#searchChips [data-chip-all]").focus();
  let focusedCompanies = null;
  for (let step = 0; step < 10; step++) {
    await page.keyboard.press("Tab");
    focusedCompanies = await page.evaluate(() => {
      const chip = document.activeElement;
      const bar = document.getElementById("searchChips");
      if (!(chip instanceof HTMLElement) || chip.dataset.chip !== "organizations" || !bar) return null;
      const row = bar.getBoundingClientRect();
      const cap = Number.parseFloat(getComputedStyle(bar, "::after").width) || 24;
      const overflowEnd = bar.scrollWidth - bar.clientWidth - bar.scrollLeft > 1;
      const limit = overflowEnd ? row.right - cap : row.right;
      const box = chip.getBoundingClientRect();
      return { left: box.left, right: box.right, rowLeft: row.left, limit, opacity: getComputedStyle(chip).opacity };
    });
    if (focusedCompanies) break;
  }
  assert.ok(focusedCompanies, "Tab reaches the Companies scope chip");
  assert.equal(focusedCompanies.opacity, "1");
  assert.ok(
    focusedCompanies.left >= focusedCompanies.rowLeft - 0.5 && focusedCompanies.right <= focusedCompanies.limit + 0.5,
    `focused Companies chip clears the overflow cap (${JSON.stringify(focusedCompanies)})`,
  );
});
