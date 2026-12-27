import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import test from "node:test";
import { chromium } from "./browser-harness.ts";
import { ownedServer as startFixtureServer } from "./fixture-probe.ts";

const renderedText = "innerText";

type Profile = {
  vertical: string | null;
  deal_type: string;
  city: string | null;
  state: string | null;
  won_deals: number;
  clients: number;
  evidence: { deal_id: string; deal_name?: string; closed_on: string }[];
  hypothesis?: string;
};

const board: { deals: Record<string, unknown>[] } = JSON.parse(
  await readFile(new URL("./fixtures/charts-synthetic.json", import.meta.url), "utf8"),
);
board.deals.push(
  { ...board.deals[0], id: "synthetic-open", name: "Synthetic open case", phase: "research", outcome: null },
  { ...board.deals[0], id: "synthetic-lost", name: "Synthetic lost case", phase: "closed", outcome: "lost" },
);
const snapshot = (): { schema_version: string; coverage: string; profiles: Profile[] } => ({
  schema_version: "ideal-client-profile.v1",
  coverage: "recorded_closed_won_only",
  profiles: [
    {
      vertical: "Dental",
      deal_type: "lease",
      city: "Demo City",
      state: "TX",
      won_deals: 2,
      clients: 1,
      evidence: [
        {
          deal_id: "00000000-0000-4000-8000-000000000001",
          deal_name: "Example Orthodontic Specialists of the Northern Coast",
          closed_on: "2025-02-01",
        },
        { deal_id: "00000000-0000-4000-8000-000000000002", closed_on: "2025-03-01" },
      ],
      hypothesis: "Historical fit, not a prediction or qualification rule.",
    },
    {
      vertical: null,
      deal_type: "additional_office",
      city: null,
      state: null,
      won_deals: 1,
      clients: 1,
      evidence: [{ deal_id: "00000000-0000-4000-8000-000000000003", closed_on: "2025-04-01" }],
    },
  ],
});
for (const width of [1280, 390])
  for (const theme of ["light", "dark"]) {
    test(`historical fit is lazy, evidenced and clear at ${width} ${theme}`, async (t) => {
      const server = await startFixtureServer();
      t.after(() => server.stop());
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width, height: 1000 } });
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.addInitScript(
        (theme) =>
          localStorage.setItem(
            "doctorcre.visual-preferences",
            JSON.stringify({ theme, walkthroughSeen: { joe: true } }),
          ),
        theme,
      );
      let reads: unknown[] = [],
        boardReads = 0,
        mode = "ready",
        held: (() => void) | undefined;
      await page.route(/\/(?:auth\/session|api\/system-work\/session)$/, (route) =>
        route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic-session" } }),
      );
      await page.route("**/mcp", async (route) => {
        const req = route.request().postDataJSON();
        const name = req.params.name;
        let payload: object = {};
        if (name === "deal-room-board") {
          boardReads++;
          payload = board;
        }
        if (name === "ideal-client-profile") {
          reads.push(req.params.arguments);
          const delayed = req.params.arguments.city === "Delayed";
          if (delayed) await new Promise<void>((resolve) => (held = resolve));
          const profile = snapshot();
          const first = profile.profiles[0];
          const evidence = first?.evidence[0];
          if (!first || !evidence) throw Error("Expected a historical profile with evidence");
          if (delayed) first.city = "Stale response";
          if (mode === "empty") profile.profiles = [];
          if (mode === "invalid") profile.coverage = "all_deals";
          if (mode === "invalid-date") evidence.closed_on = "2026-02-31";
          payload =
            mode === "overflow"
              ? { error: "client_profile_limit_exceeded" }
              : mode === "refused"
                ? { error: "forbidden" }
                : profile;
        }
        return route.fulfill({
          json: {
            jsonrpc: "2.0",
            id: req.id,
            result: {
              isError: "error" in payload && Boolean(payload.error),
              content: [{ type: "text", text: JSON.stringify(payload) }],
            },
          },
        });
      });
      await page.goto(`${server.url}/?view=charts&mode=live`);
      await page.locator("#chartAccounts tbody tr").first().waitFor();
      const buckets = await page.locator("#chartsCanvas")[renderedText]();
      const region = page.getByRole("region", { name: "Historical client fit", exact: true });
      assert.equal(await region.count(), 1);
      assert.equal(reads.length, 0);
      const summary = region.locator("summary").first();
      await summary.focus();
      await page.keyboard.press("Enter");
      await region.getByText("Dental", { exact: true }).waitFor();
      assert.equal(reads.length, 1);
      assert.equal(await page.evaluate(() => document.activeElement?.tagName), "SUMMARY");
      const dental = region.getByRole("row").filter({ hasText: "Dental" });
      assert.equal(
        await region.getByRole("columnheader", { name: "Transaction city / State", exact: true }).count(),
        1,
      );
      assert.equal(
        await dental.getByText("Demo City / TX", { exact: true }).getAttribute("data-label"),
        "Transaction city / State",
      );
      assert.doesNotMatch(
        (await region.textContent()) ?? "",
        /Loaded recorded|grouped by vertical|Closing date window applies|loaded historical groups match|Unrecorded \/ Unrecorded|additional_office/,
      );
      assert.equal(
        await region.getByRole("option", { name: "Additional office" }).getAttribute("value"),
        JSON.stringify("additional_office"),
      );
      assert.deepEqual((await region.locator("tbody tr").last().locator("td").allTextContents()).slice(0, 4), [
        "Unrecorded",
        "Additional office",
        "—",
        "1 deal",
      ]);
      assert.match(await dental[renderedText](), /2 deals/);
      assert.match(await dental[renderedText](), /1 client/);
      assert.match(await region[renderedText](), /Unrecorded/);
      assert.doesNotMatch(await region[renderedText](), /Synthetic open case|Synthetic lost case/);
      assert.equal(
        await region.getByRole("row").count(),
        3,
        "only the two server profile groups, regardless of open or lost board records",
      );
      assert.doesNotMatch((await region.textContent()) ?? "", /Historical fit, not a prediction or qualification rule/);
      await dental.locator("summary").click();
      assert.equal(await dental.getByRole("link").count(), 2);
      const evidence = dental.getByRole("link").first();
      assert.equal(await evidence.getAttribute("href"), "/deals?deal=00000000-0000-4000-8000-000000000001");
      assert.match(await evidence[renderedText](), /Feb 2025/);
      assert.equal(await evidence.locator("time").getAttribute("datetime"), "2025-02-01");
      assert.equal(await evidence.getAttribute("title"), null);
      await evidence.click();
      assert.equal(new URL(page.url()).searchParams.get("deal"), "00000000-0000-4000-8000-000000000001");
      await page.goBack();
      await region.locator("summary").first().click();
      await region.getByText("Dental", { exact: true }).waitFor();
      await region.getByRole("row").filter({ hasText: "Dental" }).locator("summary").click();
      const dateLines = await dental.locator("time").evaluateAll((dates) =>
        dates.map((date) => {
          const text = document.createRange();
          text.selectNodeContents(date);
          return new Set([...text.getClientRects()].map(({ top }) => Math.round(top))).size;
        }),
      );
      assert.deepEqual(dateLines, [1, 1], "each closing month and year stays on one line");
      if (width === 390) {
        const [list, row] = await Promise.all([dental.locator("ul").boundingBox(), dental.boundingBox()]);
        assert.ok(list && row && list.width > row.width * 0.9, "the wins list takes the full card on a phone");
      }
      assert.equal(await region.evaluate((el) => el.scrollWidth <= el.clientWidth), true);
      assert.deepEqual(
        await page
          .locator("#chartsCanvas > *")
          .evaluateAll((cards) =>
            cards.filter((card) => card.getBoundingClientRect().right > innerWidth).map((card) => card.id),
          ),
        [],
      );
      const documentScroll = await page.evaluate(() => {
        window.scrollTo({ left: 100, behavior: "instant" });
        return {
          viewport: window.innerWidth,
          pageWidth: document.documentElement.scrollWidth,
          pageScrollX: window.scrollX,
        };
      });
      assert.ok(documentScroll.pageWidth <= documentScroll.viewport, JSON.stringify(documentScroll));
      assert.equal(documentScroll.pageScrollX, 0, "Charts cannot scroll the document sideways");
      await mkdir("out/test-artifacts/client-fit", { recursive: true });
      await region.locator(".chart-scroll").evaluate((el) => {
        el.scrollLeft = 0;
      });
      await region.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `out/test-artifacts/client-fit/${width}-${theme}.png` });
      await region.getByLabel("City", { exact: true }).fill("Delayed");
      const delayed = page.waitForRequest(
        (req) => req.url().endsWith("/mcp") && Boolean(req.postData()?.includes("Delayed")),
      );
      await region.getByRole("button", { name: "Apply filters" }).click();
      await delayed;
      await region.getByLabel("City", { exact: true }).fill("Demo City");
      await region.getByLabel("State", { exact: true }).fill("TX");
      await region.getByLabel("Vertical", { exact: true }).fill("Dental");
      await region.getByRole("button", { name: "Apply filters" }).click();
      await region.getByText("Dental", { exact: true }).waitFor();
      const delayedReply = page.waitForResponse(
        (response) => response.url().endsWith("/mcp") && Boolean(response.request().postData()?.includes("Delayed")),
      );
      if (!held) throw Error("Expected the delayed profile request to be held");
      held();
      await (await delayedReply).finished();
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.doesNotMatch(await region[renderedText](), /Stale response/);
      assert.deepEqual(reads.at(-1), { city: "Demo City", state: "TX", vertical: "Dental" });
      assert.equal(await page.locator("#chartsCanvas")[renderedText](), buckets);
      mode = "overflow";
      await region.getByRole("button", { name: "Refresh history" }).click();
      await region.getByRole("alert").waitFor();
      assert.match(await region[renderedText](), /Narrow.*filters/);
      assert.equal(await region.getByRole("table").count(), 0);
      mode = "invalid-date";
      await region.getByRole("button", { name: "Refresh history" }).click();
      await region.getByRole("alert").waitFor();
      assert.equal(await region.getByRole("table").count(), 0);
      assert.match(await region[renderedText](), /Historical client fit unavailable/);
      mode = "invalid";
      await region.getByRole("button", { name: "Refresh history" }).click();
      await region.getByRole("alert").waitFor();
      assert.equal(await region.getByRole("table").count(), 0);
      mode = "empty";
      await region.getByRole("button", { name: "Refresh history" }).click();
      await region
        .getByText("No completed wins match these filters. No historical client profile can be inferred.")
        .waitFor();
      mode = "ready";
      await region.getByRole("button", { name: "Refresh history" }).click();
      await region.getByText("Dental", { exact: true }).waitFor();
      assert.equal(boardReads, 2, "one board read per visit; profile filters do not read the board");
      mode = "refused";
      await region.getByRole("button", { name: "Refresh history" }).click();
      await page.waitForURL("**/public-shell/session-ended.html");
      assert.doesNotMatch(await page.locator("body")[renderedText](), /Demo City/);
      assert.deepEqual(errors, []);
      mode = "ready";
      await page.goto(`${server.url}/?view=charts&mode=live`);
      await region.locator("summary").first().click();
      await region.getByText("Dental", { exact: true }).waitFor();
      await page.evaluate(() => window.dispatchEvent(new Event("doctorcre-session-invalidated")));
      assert.equal(await region.getByRole("table").count(), 0);
      assert.doesNotMatch(await region[renderedText](), /Demo City/);
    });
  }
