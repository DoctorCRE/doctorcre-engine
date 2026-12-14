import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import type { Page, WebSocketRoute } from "playwright";
import { chromium, settles } from "./browser-harness.mjs";
import type * as LeadsFixture from "./leads-browser-fixture.mjs";
import { chooseFilter } from "./leads-browser-fixture.mjs";
import { detail, id, workspace } from "./leads-workspace-fixture.mjs";

const renderedText = "innerText";

type LeadWrite = { name: string };
type FixtureOptions = NonNullable<Parameters<typeof LeadsFixture.routeLeads>[1]>;
const {
  routeLeads,
}: {
  routeLeads(page: Page, options?: FixtureOptions & { onWrite?: (request: LeadWrite) => void }): Promise<void>;
} = await import(new URL("./leads-browser-fixture.mjs", import.meta.url).href);

declare const axe: Pick<typeof import("axe-core"), "run">;

const require = createRequire(import.meta.url);
async function capture(page: Page, name: string, measurements: unknown = {}) {
  if (!process.env.LEADS_CRAFT_DIR) return;
  await mkdir(process.env.LEADS_CRAFT_DIR, { recursive: true });
  await page.screenshot({ path: `${process.env.LEADS_CRAFT_DIR}/${name}.png` });
  await writeFile(`${process.env.LEADS_CRAFT_DIR}/${name}.json`, JSON.stringify(measurements, null, 2));
}

async function loadingLayout(page: Page) {
  return page.evaluate(() => {
    const bounds = (node: Element) => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return { x, y, width, height };
    };
    const region = (selector: string) => {
      const node = document.querySelector(selector);
      return node ? bounds(node) : null;
    };
    const columns = document.querySelector(".stage-columns");
    const style = columns && getComputedStyle(columns);
    return {
      viewport: { width: innerWidth, height: innerHeight, clientWidth: document.documentElement.clientWidth },
      document: {
        scrollHeight: document.documentElement.scrollHeight,
        clientHeight: document.documentElement.clientHeight,
        bodyHeight: document.body.scrollHeight,
        readyState: document.readyState,
        fonts: document.fonts.status,
      },
      shell: {
        mounted: document.body.classList.contains("has-app-layout"),
        ...document.querySelector<HTMLElement>("#appLayout")?.dataset,
        sidebar: region("#appSidebar"),
        today: region("#appToday"),
        center: region(".app-layout-center"),
        main: region("#appMainSlot"),
        synced: Boolean(document.querySelector<HTMLTimeElement>("#appSyncTime")?.dateTime),
      },
      board: region("#leadBoard"),
      columns: columns &&
        style && {
          ...bounds(columns),
          display: style.display,
          count: style.columnCount,
          columnWidth: style.columnWidth,
          gap: style.columnGap,
        },
      stages: [...document.querySelectorAll(".stage-column")].map(bounds),
      boardBusy: document.querySelector("#leadBoard")?.getAttribute("aria-busy"),
      mapBusy: document.querySelector("#territoryMap")?.getAttribute("aria-busy"),
    };
  });
}

test("Lead opening and actions are separate accessible keyboard controls", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const writes: LeadWrite[] = [];
  const board = workspace();
  await routeLeads(page, {
    getBoard: () => board,
    onWrite: (value) => {
      writes.push(value);
      if (value.name === "link-lead-client") {
        const lead = board.leads.find((row) => row.id === id(19));
        if (!lead) throw Error("Missing lead to link");
        Object.assign(lead, { client_id: id(901) });
      }
    },
  });
  await page.goto("http://localhost/leads");
  await page.getByRole("button", { name: "Show territory", exact: true }).click();
  await page.locator(".market-marker").first().waitFor();
  await page.locator('[data-expand-stage="new"]').click();
  await page.route("**/__axe.js", (route) =>
    route.fulfill({ path: require.resolve("axe-core/axe.min.js"), contentType: "text/javascript" }),
  );
  await page.addScriptTag({ url: "http://localhost/__axe.js" });
  const violations = await page.evaluate(
    async () => (await axe.run(".leads-workspace", { runOnly: ["nested-interactive"] })).violations,
  );
  await capture(page, "1440-accessibility", violations);
  assert.deepEqual(violations, [], "axe reports zero nested-interactive violations including Claim, Link and Undo");
  const opener = page.locator(".lead-card").first().getByRole("button", { name: "Dr. Example 1", exact: true });
  await opener.focus();
  await page.keyboard.press("Enter");
  await page.locator("#detailStage").waitFor();
  await page.locator("#closeDetail").click();
  await settles(async () =>
    assert.equal(
      await opener.evaluate((node) => node === document.activeElement),
      true,
      "closing details restores the opening control",
    ),
  );
  const row = page.locator(".lead-card").first();
  if (await row.locator("[data-reach-out]").count()) {
    await page.keyboard.press("Tab");
    assert.equal(await row.locator("[data-reach-out]").evaluate((node) => node === document.activeElement), true);
  }
  await page.keyboard.press("Tab");
  assert.equal(
    await page
      .locator(".lead-card")
      .first()
      .getByRole("button", { name: "Claim", exact: true })
      .evaluate((node) => node === document.activeElement),
    true,
  );
  await page.keyboard.press("Space");
  await page.waitForFunction(() => document.querySelector("#moveAnnouncement")?.textContent === "Lead claimed");
  assert.equal(writes.length, 1);
  assert.equal(writes[0]?.name, "claim-lead");
  assert.equal(
    await page.locator("#leadDetail").evaluate((node) => {
      if (!(node instanceof HTMLDialogElement)) throw Error("Missing lead detail dialog");
      return node.open;
    }),
    false,
    "Claim does not open details",
  );
  await page.getByRole("button", { name: "Dr. Example 19", exact: true }).click();
  await page.getByRole("button", { name: "Link to client Example Client Match", exact: true }).click();
  await page.waitForFunction(() => document.querySelector("#moveAnnouncement")?.textContent === "Client linked");
  assert.equal(writes.at(-1)?.name, "link-lead-client");
  await page.locator("#leadDetail").waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Dr. Example 10", exact: true }).click();
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  await settles(async () => assert.equal(await undo.isEnabled(), true, "Undo is available after Link readback"));
  await undo.focus();
  await page.keyboard.press("Enter");
  await page.locator("#stageDialog[open] .stage-proposal").waitFor();
  assert.equal(
    await page.locator("#leadDetail").evaluate((node) => {
      if (!(node instanceof HTMLDialogElement)) throw Error("Missing lead detail dialog");
      return node.open;
    }),
    false,
    "Undo opens stage review only",
  );
  assert.equal(writes.length, 2, "Undo requires review before writing");
  await page.locator("#closeStage").click();
  const boardOpener = page.locator(".lead-card .lead-open").first();
  await boardOpener.focus();
  await page.keyboard.press("Alt+ArrowRight");
  await page.locator("#stageDialog[open] .stage-proposal").waitFor();
  assert.match(await page.locator(".stage-proposal")[renderedText](), /New.*Qualified/s);
  assert.equal(writes.length, 2);
});

test("Delayed native detail close preserves keyboard focus on Claim", async (t) => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const writes: LeadWrite[] = [];
  const { promise: gate, resolve: releaseRefresh } = Promise.withResolvers<void>();
  const { promise: held, resolve: refreshHeld } = Promise.withResolvers<void>();
  t.after(() => {
    releaseRefresh();
    return browser.close();
  });
  await routeLeads(page, { onWrite: (value) => writes.push(value) });
  await page.route("**/mcp", async (route) => {
    const params = route.request().postDataJSON().params;
    if (params.name === "lead-board" && writes.some((write) => write.name === "claim-lead")) {
      refreshHeld();
      await gate;
    }
    await route.fallback();
  });
  await page.goto("http://localhost/leads");
  await page.getByRole("button", { name: "Show territory", exact: true }).click();
  await page.locator(".market-marker").first().waitFor();
  await page.locator('[data-expand-stage="new"]').click();
  await page.locator(".lead-card .lead-open").first().focus();
  await page.keyboard.press("Enter");
  await page.locator("#detailStage").waitFor();
  const closed = await page.evaluate(async () => {
    const dialog = document.querySelector("#leadDetail");
    const control = document.querySelector("#leadBoard [data-claim]");
    const closeButton = document.querySelector("#closeDetail");
    if (!dialog || !(control instanceof HTMLElement) || !(closeButton instanceof HTMLElement))
      throw Error("Missing lead dialog, Claim, or Close control");
    const closed = new Promise<boolean>((resolve) =>
      dialog.addEventListener("close", (event) => resolve(event.isTrusted), { once: true }),
    );
    closeButton.click();
    control.focus();
    const focusedBeforeCleanup = document.activeElement === control;
    const trusted = await closed;
    return { focusedBeforeCleanup, trusted, focusedAfterCleanup: document.activeElement === control };
  });
  assert.deepEqual(closed, { focusedBeforeCleanup: true, trusted: true, focusedAfterCleanup: true });
  await page.keyboard.press("Space");
  await held;
  releaseRefresh();
  assert.deepEqual(
    writes.map((write) => write.name),
    ["claim-lead"],
  );
});

test("Lead actions stay disabled until Claim refresh completes, then one Link click writes", async (t) => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
  const writes: LeadWrite[] = [];
  const { promise: gate, resolve: releaseRefresh } = Promise.withResolvers<void>();
  const { promise: held, resolve: refreshHeld } = Promise.withResolvers<void>();
  t.after(() => {
    releaseRefresh();
    return browser.close();
  });
  await routeLeads(page, { onWrite: (value) => writes.push(value) });
  await page.route("**/mcp", async (route) => {
    const params = route.request().postDataJSON().params;
    if (params.name === "lead-board" && writes.some((write) => write.name === "claim-lead")) {
      refreshHeld();
      await gate;
    }
    await route.fallback();
  });
  await page.goto("http://localhost/leads");
  await page.getByRole("button", { name: "Show territory", exact: true }).click();
  await page.locator(".market-marker").first().waitFor();
  await page.locator('[data-expand-stage="new"]').click();
  await page.getByRole("button", { name: "Dr. Example 19", exact: true }).click();
  await page.locator("#leadDetail").getByRole("button", { name: "Claim", exact: true }).click();
  await held;
  await page.waitForFunction(() => document.querySelector("#moveAnnouncement")?.textContent === "Lead claimed");
  const link = page.getByRole("button", { name: "Link to client Example Client Match", exact: true });
  assert.equal(await link.isDisabled(), true, "Link communicates that Claim readback still owns the write lock");
  assert.equal(await page.getByRole("button", { name: "Claim", exact: true }).first().isDisabled(), true);
  assert.deepEqual(
    writes.map((write) => write.name),
    ["claim-lead"],
  );
  releaseRefresh();
  await link.click();
  await page.waitForFunction(() => document.querySelector("#moveAnnouncement")?.textContent === "Client linked");
  assert.deepEqual(
    writes.map((write) => write.name),
    ["claim-lead", "link-lead-client"],
  );
});

for (const width of [768, 1280, 1440])
  for (const theme of ["light", "dark"] satisfies ("light" | "dark")[]) {
    test(`Lead stages pack independently and names stay readable at ${width}px mouse ${theme}`, async (t) => {
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: { width, height: 1024 },
        reducedMotion: "reduce",
        colorScheme: theme,
      });
      await page.addInitScript(
        (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
        theme,
      );
      await routeLeads(page);
      await page.goto("http://localhost/leads");
      await page.getByRole("button", { name: "Show territory", exact: true }).click();
      await page.locator(".market-marker").first().waitFor();
      await page.locator('[data-expand-stage="new"]').click();
      const layout = await page.evaluate(() => {
        const box = (node: Element) => {
          const r = node.getBoundingClientRect();
          return { x: r.x, y: r.y, width: r.width, bottom: r.bottom };
        };
        const territory = document.querySelector(".territory");
        if (!territory) throw Error("Missing territory panel");
        return {
          stages: [...document.querySelectorAll(".stage-column")].map(box).filter((r) => r.width),
          names: [...document.querySelectorAll(".lead-card h3")].map(box),
          territory: box(territory),
          todayHidden: document.querySelector<HTMLElement>("#appToday")?.inert ?? true,
          overflow: document.documentElement.scrollWidth > innerWidth,
        };
      });
      await capture(page, `${width}-${theme}-first`, layout);
      await page.locator(".territory").scrollIntoViewIfNeeded();
      await capture(page, `${width}-${theme}-territory`, layout);
      assert.equal(layout.overflow, false);
      assert.ok(
        layout.names.every((r) => r.width >= 160),
        "each lead name gets at least 160px of text width",
      );
      for (const stage of layout.stages) {
        if (width > 1023) {
          const first = layout.stages[0];
          if (!first) throw Error("Missing first lead stage");
          assert.equal(stage.y, first.y);
        }
        const previous = layout.stages
          .filter((r) => Math.abs(r.x - stage.x) < 2 && r.y < stage.y)
          .sort((a, b) => b.y - a.y)[0];
        if (previous)
          assert.ok(stage.y - previous.bottom <= 20, `stage gap is ${stage.y - previous.bottom}px at ${width}px`);
      }
      if (width === 768) {
        assert.equal(layout.todayHidden, true, "Today stays hidden on Leads");
        assert.equal(await page.locator(".hot-section").count(), 0, "territory is the only supporting section");
        assert.equal(await page.locator("#appTodayToggle").count(), 0, "Leads omits generic Today");
      }
    });
  }

test("Filtered-empty Leads explains the result and resets every filter without a write", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 768, height: 1024 }, reducedMotion: "reduce" });
  const writes: LeadWrite[] = [];
  await routeLeads(page, { onWrite: (value) => writes.push(value) });
  await page.goto("http://localhost/leads");
  await page.locator(".lead-card").first().waitFor();
  await chooseFilter(page, "stage", "archived");
  await chooseFilter(page, "owner", "example-partner");
  await chooseFilter(page, "market", "Pensacola, FL");
  await page.locator("#leadSearch").fill("no-synthetic-match");
  await capture(page, "768-empty");
  assert.match(await page.locator("#leadBoard")[renderedText](), /No leads match these filters\./);
  await page.getByRole("button", { name: "Reset filters", exact: true }).click();
  for (const selector of ["#leadSearch", "#stageFilter", "#marketFilter"])
    assert.equal(await page.locator(selector).inputValue(), "");
  assert.equal(await page.locator('#ownerScope [data-owner=""]').getAttribute("aria-pressed"), "true");
  assert.equal(await page.locator(".lead-card:visible").count(), 9, "five lanes; Nurture waits in the list");
  assert.deepEqual(writes, []);
});

for (const width of [768, 1280, 1440])
  test(`Leads loading uses board and map skeletons at ${width}px`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 1024 }, reducedMotion: "reduce" });
    await routeLeads(page);
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    t.after(() => release());
    await page.route("**/mcp", async (route) => {
      const params = route.request().postDataJSON().params;
      if (params.name === "lead-board") await held;
      await route.fallback();
    });
    await page.goto("http://localhost/leads");
    await page.locator("#leadBoard .lead-skeleton").first().waitFor();
    await capture(page, `${width}-loading`);
    assert.equal(await page.locator("#leadCount")[renderedText](), "Loading leads…");
    assert.ok((await page.locator("#leadBoard .lead-skeleton").count()) >= 6, "loading reserves stage and card shapes");
    assert.equal(await page.locator("#territoryMap").getAttribute("aria-busy"), "true");
    const loading = await loadingLayout(page);
    release();
    await page.locator(".lead-card").first().waitFor();
    assert.equal(await page.locator("#leadBoard .lead-skeleton").count(), 0);
    const loaded = await loadingLayout(page);
    const loadingStage = loading.stages[0];
    const loadedStage = loaded.stages[0];
    if (!loadingStage || !loadedStage) throw Error("Missing loading or loaded stage");
    assert.ok(
      Math.abs(loadingStage.width - loadedStage.width) < 2,
      `loading and final stage widths match: ${JSON.stringify({ loading, loaded })}`,
    );
    assert.equal(await page.locator("#territoryMap").getAttribute("aria-busy"), "false");
  });

test("A live Leads refresh keeps keyboard focus on the selected Link action", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const board = workspace();
  const lead = board.leads.find((row) => row.id === id(19));
  if (!lead || !("possible_clients" in lead) || !Array.isArray(lead.possible_clients))
    throw Error("Missing lead client matches");
  lead.possible_clients.push({ client_id: id(902), name: "Another example match" });
  let notes = "Initial synthetic note";
  const connected = Promise.withResolvers<WebSocketRoute>();
  await page.routeWebSocket("**/api/engine/live", connected.resolve);
  await routeLeads(page, {
    engineSignIn: true,
    getBoard: () => board,
    getDetail: (row) => ({ ...detail(row), notes }),
  });
  await page.goto("http://localhost/leads?mode=live");
  const expandedStage = page.locator('[data-expand-stage="new"]');
  await expandedStage.waitFor();
  const socket = await connected.promise;
  const firstLiveRead = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/mcp" && response.request().postDataJSON()?.params?.name === "lead-board",
  );
  socket.send(JSON.stringify({ type: "hello", epoch: "demo", seq: 0 }));
  await firstLiveRead;
  await page.locator('#leadBoard[aria-busy="false"]').waitFor();
  await expandedStage.click();
  const card = page.getByRole("button", { name: "Dr. Example 19", exact: true });
  await card.focus();
  await page.keyboard.press("Enter");
  const link = page.getByRole("button", { name: "Link to client Another example match", exact: true });
  await link.waitFor();
  await link.focus();
  const oldCard = await card.elementHandle();
  notes = "Changed synthetic note";
  socket.send(JSON.stringify({ type: "notice", topic: "lead", id: lead.id, version: 1, seq: 1 }));
  await page.getByText(notes, { exact: true }).first().waitFor();
  assert.equal(await link.evaluate((node) => node === document.activeElement), true);
  assert.equal(await oldCard.evaluate((node) => node.isConnected), false);
  await page.keyboard.press("Escape");
  await page.locator("#leadDetail").waitFor({ state: "hidden" });
  await settles(async () => assert.equal(await card.evaluate((node) => node === document.activeElement), true));
});
