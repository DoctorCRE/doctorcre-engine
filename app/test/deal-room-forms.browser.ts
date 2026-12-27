import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { uiAssets } from "../scripts/ui-bundle.ts";
import { chromium } from "./browser-harness.ts";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";
import { required } from "./test-values.ts";

const formsAppAsset = (async () => {
  const source = await readFile(new URL("../src/ui/js/app.ts", import.meta.url), "utf8");
  const assets = await uiAssets((path) =>
    path === "src/ui/js/app.ts"
      ? Promise.resolve(
          `${source}\nReflect.set(globalThis, "formsApp", { state, nextStepForm, parkDealForm, marketAgentForm, addAccountForm, addMarketDealForm, accountOwnerForm });`,
        )
      : readFile(new URL(`../${path}`, import.meta.url)),
  );
  return required(assets.get("js/ui-app.generated.js"));
})();

declare const window: Window & typeof globalThis & { formsApp: Forms; formDeal: Deal; formRequests: Step[] };
type Deal = { id: string; account_client_id: string; seen?: number };
type Step = { text: string; next_date: string };
type FormName =
  | "nextStepForm"
  | "parkDealForm"
  | "marketAgentForm"
  | "addAccountForm"
  | "addMarketDealForm"
  | "accountOwnerForm";
type Forms = Record<FormName, (id: string) => unknown> & {
  state: {
    deals: Map<string, Deal>;
    accountId: string;
    client: {
      getDeal(id: string): Promise<{ deal: Deal; next_actions: object[] }>;
      setNextStep(request: Step): Promise<{ ok: boolean }>;
    };
  };
};

const directory =
  process.env.DEAL_ROOM_FORMS_EVIDENCE ||
  fileURLToPath(new URL("../out/test-artifacts/deal-room-forms/", import.meta.url));

for (const width of [390, 1440])
  for (const theme of ["light", "dark"] as const) {
    test(`Deal Room forms preserve fields and recovery at ${width}px in ${theme}`, async (t) => {
      const server = await fixtureServer();
      t.after(() => server.close());
      const browser = await chromium.launch();
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme });
      t.after(async () => {
        try {
          await page.unrouteAll({ behavior: "wait" });
        } finally {
          await browser.close();
        }
      });
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const body = await formsAppAsset;
      await page.route("**/js/ui-app.generated.js{,?v=*}", (route) =>
        route.fulfill({
          contentType: "text/javascript",
          body,
        }),
      );
      await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
      await page.goto(`${server.origin}/deals?view=national&mode=fixture`);
      await page.locator(".account-card").first().click();
      await page.evaluate((theme) => {
        document.documentElement.dataset.theme = theme;
      }, theme);
      await mkdir(directory, { recursive: true });
      const expected = [
        ["nextStepForm", ["text", "next_date"]],
        ["parkDealForm", ["reason", "note"]],
        ["marketAgentForm", ["agent_party_id"]],
        ["addAccountForm", ["name", "owner"]],
        [
          "addMarketDealForm",
          ["name", "market_id", "location_mode", "client_id", "location_kind", "location_name", "agent_party_id"],
        ],
        ["accountOwnerForm", ["owner"]],
      ] as const;
      await page.evaluate(() => {
        const app = window.formsApp;
        app.state.client.getDeal = async (id) => ({
          deal: { id, account_client_id: "", seen: 1 },
          next_actions: [{ id: "synthetic-step", owner: "joe", description: "Synthetic current step", change_id: 1 }],
        });
      });
      for (const [method, fields] of expected) {
        await page.evaluate(async (method) => {
          const app = window.formsApp;
          const deal = [...app.state.deals.values()].find((row) => row.account_client_id === app.state.accountId);
          if (!deal) throw Error("Missing account deal");
          await app[method](deal.id);
        }, method);
        assert.deepEqual(
          await page.locator("#dialogBody [name]").evaluateAll((nodes) =>
            nodes.map((node) => {
              if (!("name" in node)) throw Error("Missing field name");
              return node.name;
            }),
          ),
          fields,
        );
        await page.waitForFunction(() => document.querySelector("#dialogBody")?.contains(document.activeElement));
        assert.equal(
          await page.locator("#dialogForm").evaluate((form) => {
            if (!(form instanceof HTMLFormElement)) throw Error("Missing dialog form");
            return form.checkValidity();
          }),
          method === "parkDealForm" || method === "accountOwnerForm" || method === "nextStepForm",
        );
        assert.doesNotMatch((await page.locator("#dialogBody").textContent()) ?? "", /Salesforce|triage/, method);
        if (method === "parkDealForm") {
          const note = page.getByLabel("Context (optional)");
          await note.fill("- Call after the holidays");
          await note.press("End");
          await note.press("Enter");
          assert.equal(
            await note.inputValue(),
            "- Call after the holidays\n- ",
            "parking context continues dash bullets",
          );
        }
        if (method === "addMarketDealForm") {
          await page.locator("#marketLocationMode").selectOption("new");
          assert.equal(await page.locator("#existingMarketLocation").isHidden(), true);
          assert.equal(await page.locator("#marketLocation").isDisabled(), true);
          assert.equal(await page.locator("#marketLocationName").isDisabled(), false);
          await page.locator("#marketLocationMode").selectOption("existing");
          assert.equal(await page.locator("#marketLocation").isDisabled(), false);
        }
        await page.screenshot({ path: join(directory, `${method}-${width}-${theme}.png`), fullPage: true });
        await page.keyboard.press("Escape");
      }
      await page.evaluate(() => {
        const app = window.formsApp;
        const deal = [...app.state.deals.values()].find((row) => row.account_client_id === app.state.accountId);
        if (!deal) throw Error("Missing account deal");
        window.formDeal = deal;
        window.formRequests = [];
        app.state.client.getDeal = async () => ({ deal: { ...deal, seen: 1 }, next_actions: [] });
        app.state.client.setNextStep = async (request) => {
          window.formRequests.push(structuredClone(request));
          if (window.formRequests.length === 1) throw new Error("Synthetic unanswered write");
          if (window.formRequests.length === 2)
            throw Object.assign(new Error("Synthetic refusal"), {
              status: 400,
              payload: { error: "invalid_argument", hint: "Synthetic refusal" },
            });
          return { ok: true };
        };
        return app.nextStepForm(deal.id);
      });
      await page.locator("#stepText").fill("Synthetic recovery step");
      const quickDates = page.getByRole("group", { name: "Quick dates" });
      assert.equal(await quickDates.count(), 1);
      await page.locator("#stepDate").fill("Nov 4, 2026");
      assert.equal(await page.getByText("Wednesday, November 4, 2026", { exact: true }).isVisible(), true);
      await page.locator("#dialogSubmit").click();
      await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>("#stepText")?.disabled);
      assert.equal(await page.locator("#dialogSubmit").textContent(), "Check outcome");
      assert.equal(await quickDates.getByRole("button", { name: "Tomorrow" }).isDisabled(), true);
      await page.keyboard.press("Escape");
      await page.evaluate(() => window.formsApp.nextStepForm(window.formDeal.id));
      assert.equal(await page.locator("#stepText").inputValue(), "Synthetic recovery step");
      assert.equal(await page.locator("#stepText").isDisabled(), true);
      assert.equal(await page.locator("#stepDate").inputValue(), "2026-11-04");
      assert.equal(await quickDates.getByRole("button", { name: "Tomorrow" }).isDisabled(), true);
      await page.locator("#dialogSubmit").click();
      await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>("#stepText")?.disabled === false);
      assert.equal(await page.locator("#formDialog").isVisible(), true);
      assert.match(required(await page.locator("#formError").textContent()), /Synthetic refusal/);
      const requests = await page.evaluate(() => window.formRequests);
      assert.deepEqual(requests[1], requests[0]);
      assert.equal(required(requests[0]).next_date, "2026-11-04");
      assert.equal(await quickDates.getByRole("button", { name: "Tomorrow" }).isEnabled(), true);
      await page.locator("#stepText").fill("Synthetic corrected step");
      await page.locator("#dialogSubmit").click();
      await page.locator("#formDialog").waitFor({ state: "hidden" });
      assert.equal(await page.evaluate(() => window.formRequests[2]?.text), "Synthetic corrected step");
      assert.deepEqual(errors, []);
    });
  }
