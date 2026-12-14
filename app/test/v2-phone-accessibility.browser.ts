import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import test from "node:test";
import { buildArtifact } from "../scripts/artifact.mjs";
import { inspectPhoneAccessibility } from "../scripts/phone-accessibility.ts";
import { assertPhoneTargets } from "../scripts/phone-target-contract.ts";
import { createQaServer } from "../scripts/qa-fixture-server.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { walkV2Accessibility } from "../scripts/v2-accessibility-walk.ts";
import { chromium } from "./browser-harness.mjs";
import { homeReminderDashboard } from "./fixtures/home-reminder.ts";

const properties = [
  { id: "11111111-1111-4111-8111-111111111111", name: "Example Square", address: "1 Sample Road" },
  { id: "22222222-2222-4222-8222-222222222222", name: "Example Plaza", address: "2 Sample Road" },
];

test("V2 phone targets have zero undersized or covered controls in both themes", { timeout: 600_000 }, async (t) => {
  const root = await temporaryDirectory("v2-phone-a11y-", t);
  await buildArtifact({ root: process.cwd(), outDir: root, commit: "1".repeat(40) });
  const server = await (await createQaServer({ buildRoot: `${root}/site` })).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const shots = process.env.PHONE_A11Y_SHOTS || `${root}/shots`;
  await mkdir(shots, { recursive: true });
  const results: (Awaited<ReturnType<typeof walkV2Accessibility>>[number] & { width: number; theme: string })[] = [];
  for (const width of [390, 1440])
    for (const theme of ["light", "dark"] as const) {
      const page = await browser.newPage({
        viewport: { width, height: 900 },
        colorScheme: theme,
        reducedMotion: "reduce",
      });
      await page.addInitScript(
        (theme) =>
          localStorage.setItem(
            "doctorcre.visual-preferences",
            JSON.stringify({ theme, walkthroughSeen: { joe: true, dell: true } }),
          ),
        theme,
      );
      await page.request.post(`${server.origin}/api/test/seed`, {
        data: { namespace: `phone-${width}-${theme}`, reset: true },
      });
      const recording = JSON.parse(
        await readFile(new URL("./fixtures/vendor-meetings/recordings.json", import.meta.url), "utf8"),
      );
      await page.route("**/mcp", (route) => {
        const request = route.request().postDataJSON();
        if (request.params?.name !== "read-vendor-meetings") return route.fallback();
        return route.fulfill({
          json: {
            jsonrpc: "2.0",
            id: request.id,
            result: { content: [{ type: "text", text: JSON.stringify(recording[request.params.arguments.view]) }] },
          },
        });
      });
      await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
        route.fulfill({ json: homeReminderDashboard }),
      );
      await page.route(
        (url) => url.origin === server.origin && url.pathname === "/deals",
        async (route) => {
          const response = await route.fetch();
          await route.fulfill({
            response,
            body: (await response.text()).replace("<html ", "<html data-deal-tours-from-engine "),
          });
        },
      );
      await page.route("**/api/engine/deals/*/tours", (route) =>
        route.fulfill({ json: { tours: [], past_tours: [] } }),
      );
      await page.route("**/api/engine/properties/search?**", (route) => route.fulfill({ json: { properties } }));
      const rows = await walkV2Accessibility(page, server.origin, async (name) => {
        await page.screenshot({ path: `${shots}/${name}-${width}-${theme}.png`, fullPage: true });
        await writeFile(`${shots}/${name}-${width}-${theme}.aria.txt`, await page.locator("body").ariaSnapshot());
        if (name === "Home") {
          assert.equal(await page.getByRole("checkbox").count(), 0, "Home rows carry tags, not checkboxes");
          const calendar =
            // A computer shows the schedule's Open Calendar; a phone shows the Next meeting link instead.
            (await page.locator('main a[href^="/calendar"]').filter({ visible: true }).first().boundingBox()) ??
            assert.fail("a Calendar link is drawn");
          // Design rule 1: a control is the touch token, 28px with a mouse and 44px on a touch screen.
          const floor = await page.evaluate(() =>
            Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--touch")),
          );
          assert.ok(
            floor >= 28 && calendar.width >= floor && calendar.height >= floor,
            "The Calendar link is a full target",
          );
        }
        if (name === "Vendors Research") {
          assert.equal(
            await page.locator("#recordList > li.record-item").count(),
            62,
            "Audit includes all fixture vendors",
          );
        }
        if (width === 390 && name === "Vendors Research") {
          const box = await page.locator('label[for="searchInput"]').boundingBox();
          assert.equal(box?.width, 1, "Search label keeps its original sr-only width");
          assert.equal(box?.height, 1, "Search label keeps its original sr-only height");
        }
        if (name === "Tour planner") {
          const planner = page.getByRole("tabpanel", { name: "Client portal", exact: true });
          for (const { name } of properties) {
            await planner.getByLabel("Property name or address").fill(name);
            await planner.getByRole("button", { name: "Search properties" }).click();
            await planner.getByRole("button", { name: new RegExp(name) }).click();
          }
          const stops = planner.getByRole("list", { name: "Tour stops", exact: true });
          const first = stops.getByRole("listitem").first();
          await first.getByRole("button", { name: "Move down", exact: true }).focus();
          await page.keyboard.press("Enter");
          assert.match((await stops.getByRole("listitem").last().textContent()) ?? "", /Example Square/);

          if (width === 390) {
            const audit = await inspectPhoneAccessibility(page);
            assert.deepEqual(audit.small, [], "Tour stop controls are full-sized");
            assert.deepEqual(audit.covered, [], "Tour stop controls are unobstructed");
          }
          if (width === 390 && theme === "light") {
            await t.test("Phone audit catches a 20 px Save tour button", async () => {
              const save = planner.getByRole("button", { name: "Save tour", exact: true });
              const style = await save.getAttribute("style");
              try {
                await save.evaluate((node) => {
                  node.style.setProperty("height", "20px", "important");
                  node.style.setProperty("min-height", "20px", "important");
                  node.style.setProperty("padding", "0", "important");
                });
                assert.equal(await save.evaluate((node) => node.getBoundingClientRect().height), 20);
                const audit = await inspectPhoneAccessibility(page);
                assert.ok(audit.small.some((target) => target.text === "Save tour" && target.height === 20));
              } finally {
                await save.evaluate((node, before) => {
                  if (before === null) node.removeAttribute("style");
                  else node.setAttribute("style", before);
                }, style);
              }
            });
          }
        }
      });
      results.push(...rows.map((row) => ({ ...row, width, theme })));
      await page.close();
    }
  await writeFile(`${shots}/results.json`, JSON.stringify(results, null, 2));
  assertPhoneTargets(results);
});
