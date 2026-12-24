import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { TestContext } from "node:test";
// Charts in a real browser: what jsdom cannot judge — the phone layout, the
// Details disclosure's motion and keyboard focus across a repaint.
import test from "node:test";
import type { Locator, Page } from "playwright";
import { CHROMIUM_SAFETY_ARGS } from "../scripts/chromium-safety-args.ts";
import { chromium } from "./browser-harness.ts";
import capture from "./fixtures/charts-synthetic.json" with { type: "json" };

async function renderedText(locator: Locator): Promise<string> {
  await locator.waitFor({ state: "attached" });
  const texts = await locator.allInnerTexts();
  const [text] = texts;
  if (texts.length !== 1 || text === undefined) throw Error("Expected one element for rendered text");
  return text;
}

const root = new URL("../", import.meta.url);

async function open(
  t: TestContext,
  {
    width = 1280,
    motion = "no-preference",
    onBoardRead = () => {},
  }: {
    width?: number;
    motion?: "no-preference" | "reduce";
    onBoardRead?: () => void;
  } = {},
) {
  const browser = await chromium.launch({ args: [...CHROMIUM_SAFETY_ARGS] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: motion });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // Reports lives at /, where a first visit opens the walkthrough; these tests read the page after it.
  await page.addInitScript(() =>
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ walkthroughSeen: { joe: true } })),
  );
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (["/api/system-work/session", "/auth/session"].includes(url.pathname))
      return route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic-session" } });
    if (url.origin !== "http://localhost") return route.abort();
    if (url.pathname === "/mcp") {
      const { name } = route.request().postDataJSON().params;
      if (name === "deal-room-board") onBoardRead();
      const body = name === "deal-room-board" ? capture : { ok: true };
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ result: { content: [{ type: "text", text: JSON.stringify(body) }] } }),
      });
    }
    if (url.pathname.startsWith("/api/") || url.pathname === "/app-release")
      return route.fulfill({ contentType: "application/json", body: "{}" });
    const file = url.pathname === "/" ? "charts.html" : url.pathname.slice(1);
    try {
      return route.fulfill({
        body: await readFile(new URL(file, root)),
        contentType: /\.m?js$/.test(file)
          ? "text/javascript"
          : file.endsWith(".css")
            ? "text/css"
            : file.endsWith(".json")
              ? "application/json"
              : "text/html",
      });
    } catch {
      return route.fulfill({ status: 404, body: "" });
    }
  });
  await page.goto("http://localhost/?view=charts&mode=live");
  await page.locator("#chartAccounts tbody tr").first().waitFor();
  t.after(() => assert.deepEqual(errors, []));
  return page;
}

const shownColumns = (page: Page, table: string) =>
  page.locator(table).evaluate((node) => {
    const shown = (cell: Element) => getComputedStyle(cell).display !== "none";
    const row = node.querySelector("tbody tr");
    if (!row) throw Error("Missing chart table row");
    return {
      head: [...node.querySelectorAll("thead th")].filter(shown).map((cell) => (cell.textContent ?? "").trim()),
      row: [...row.children].filter(shown).length,
    };
  });

test("Reports keeps account name words together on a narrow desktop", async (t) => {
  const page = await open(t, { width: 1024 });
  const account = page.locator("#chartAccounts tbody th").first();
  const split = await account.evaluate((cell) => {
    const first = "Example ";
    cell.textContent = `${first}Prequalification`;
    const text = cell.firstChild;
    if (!text) throw Error("Missing account name");
    const word = document.createRange();
    word.setStart(text, first.length);
    word.setEnd(text, text.textContent?.length ?? first.length);
    return word.getClientRects().length > 1;
  });
  assert.equal(split, false);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});

for (const width of [390, 1440])
  test(`Market × Attention keeps every deal and drills into the missing market at ${width}px`, async (t) => {
    let reads = 0;
    const page = await open(t, {
      width,
      onBoardRead: () => {
        reads++;
      },
    });
    const card = page.getByRole("region", { name: "Market × Attention" });
    const swatches = card.locator(".market-attention-grid [data-biv]");
    const missing = card.getByRole("button", { name: /No market on file/ });
    assert.match(await renderedText(card), /↑ Attention[\s\S]*More deals →/);
    assert.deepEqual(
      await swatches.evaluateAll((nodes) =>
        nodes.map((node) => (node instanceof HTMLElement ? node.dataset.biv : undefined)),
      ),
      ["c1", "c2", "c3", "b1", "b2", "b3", "a1", "a2", "a3"],
    );
    assert.equal(
      (await swatches.allInnerTexts()).reduce((total, text) => total + Number(text), 0),
      capture.deals.length,
    );
    for (const theme of ["dark", "light"])
      for (const assist of ["off", "on"]) {
        await page.evaluate(
          ([theme, assist]) => Object.assign(document.documentElement.dataset, { theme, colorAssist: assist }),
          [theme, assist],
        );
        const code = await missing.getAttribute("data-biv");
        if (code === null) throw Error("Missing market attention code");
        const swatch = card.locator(`.market-attention-grid [data-biv="${code}"]`);
        const colors = (node: Element) => [getComputedStyle(node).backgroundColor, getComputedStyle(node).color];
        assert.deepEqual(await missing.evaluate(colors), await swatch.evaluate(colors));
        assert.deepEqual(
          await card.locator(".market-attention-grid .market-attention-code:visible").allTextContents(),
          assist === "on" ? ["C1", "C2", "C3", "B1", "B2", "B3", "A1", "A2", "A3"] : [],
        );
        assert.deepEqual(
          await missing.locator(".market-attention-code:visible").allTextContents(),
          assist === "on" ? [code.toUpperCase()] : [],
        );
        assert.equal(
          await card.evaluate(
            (node) => node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= innerWidth,
          ),
          true,
        );
      }
    await missing.focus();
    await page.keyboard.press("Enter");
    const url = new URL(page.url());
    assert.equal(url.searchParams.get("group"), "market");
    assert.equal(url.searchParams.get("pick"), "__none__");
    assert.equal(await missing.getAttribute("aria-pressed"), "true");
    assert.equal(await missing.evaluate((node) => node === document.activeElement), true);
    assert.match(await renderedText(page.locator("#chartsSelection")), /34 of 74 records/);
    await page.getByRole("button", { name: "Clear this slice" }).click();
    assert.equal(await missing.getAttribute("aria-pressed"), "false");
    assert.equal(reads, 1);
  });

test("Charts on a phone keep every accounts and owner column under its own header", async (t) => {
  const page = await open(t, { width: 360 });
  assert.match(await page.locator("#chartAccounts").ariaSnapshot(), /Details for Example Network 1/);
  assert.match(await page.locator("#chartPhase").ariaSnapshot(), /caption:.*records/);
  const accounts = await shownColumns(page, "#chartAccounts table");
  assert.deepEqual(accounts.head, [
    "Account",
    "Open",
    "Flagged",
    "Overdue",
    "Stale",
    "Parked",
    "Last review",
    "Details",
  ]);
  assert.equal(accounts.row, accounts.head.length);
  await page.locator("#ownerDisclosure summary").click();
  const owners = await shownColumns(page, "#chartOwners table");
  assert.deepEqual(owners.head, ["Owner", "Records"]);
  assert.equal(owners.row, 2);
  const phase = await shownColumns(page, "#chartPhase table");
  assert.equal(phase.head.length, 2);
  assert.equal(phase.row, 2);
  assert.deepEqual(
    await page
      .locator("#chartsCanvas > *")
      .evaluateAll((cards) =>
        cards.filter((card) => card.getBoundingClientRect().right > innerWidth).map((card) => card.id),
      ),
    [],
  );
  assert.equal(
    await page.locator("#chartAccounts .chart-scroll").evaluate((node) => node.scrollWidth > node.clientWidth),
    true,
  );
});

for (const motion of ["no-preference", "reduce"] satisfies ("no-preference" | "reduce")[])
  test(`Charts account Details open on the shared motion (${motion})`, async (t) => {
    const page = await open(t, { motion });
    const details = page.locator("#chartAccounts details").first();
    assert.equal(await details.evaluate((node) => (node instanceof HTMLDetailsElement ? node.open : undefined)), false);
    await details.locator("summary").focus();
    await page.keyboard.press("Enter");
    assert.equal(await details.evaluate((node) => (node instanceof HTMLDetailsElement ? node.open : undefined)), true);
    const style = await details.evaluate((node) => {
      const content = node.querySelector("dl");
      const summary = node.querySelector("summary");
      if (!content || !summary) throw Error("Missing chart details content or summary");
      return {
        enter: getComputedStyle(content).animationName,
        chevron: getComputedStyle(summary, "::after").transitionDuration,
      };
    });
    // V2: the opened content just appears; only the chevron turns, and not under reduced motion.
    assert.equal(style.enter, "none");
    if (motion === "reduce") assert.equal(style.chevron, "0s");
    else assert.notEqual(style.chevron, "0s");
  });

test("Charts keep keyboard focus on the slice control across its repaint", async (t) => {
  const page = await open(t);
  const pick = page.locator('#chartPhase [data-pick="pending"]');
  await pick.focus();
  await page.keyboard.press("Enter");
  assert.equal(await page.locator('#chartPhase [data-pick="pending"]').getAttribute("aria-pressed"), "true");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-pick")), "pending");
  await page.locator("#chartsClear").focus();
  await page.keyboard.press("Enter");
  assert.equal(await page.locator("#chartsClear").count(), 0);
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute("data-pick")),
    "pending",
    "focus returns to the slice that was cleared",
  );
});

for (const width of [390, 1440])
  test(`Reports offers no tab that leaves for Home at ${width}px`, async (t) => {
    const page = await open(t, { width });
    const home = page.locator('a[href="/"]').filter({ hasText: "Overview" });
    assert.equal(await home.count(), 0);
    assert.equal(await page.getByRole("navigation", { name: "Home pages" }).count(), 0);
    await page.locator("#selfAvatar").click();
    const reports = page.locator("#accountMenu").getByRole("link", { name: "Reports", exact: true });
    assert.equal(await reports.getAttribute("aria-current"), "page");
  });
