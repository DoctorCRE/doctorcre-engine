import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import { build } from "esbuild";
import type { Page } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import { chromium } from "./browser-harness.ts";

const PREFERENCES_PATH = "/api/engine/preferences/contract-date-warnings";
const MORNING_SUMMARY_PATH = "/api/engine/preferences/morning-summary";

type WarningState = {
  offsets: {
    option_notice: number[];
    lease_end: number[];
    loi_expiry: number[];
    other: number[];
  };
  delivery_time: string;
  push_enabled: boolean;
  push_to_device: boolean;
  effective_from: string | null;
  base_version: number;
};

type SaveBody = {
  idempotency_key: string;
  base_version: number;
  offsets: WarningState["offsets"];
  delivery_time: string;
  push_enabled: boolean;
};

type MorningSummaryState = {
  enabled: boolean;
  delivery_time: string;
  cutoff_time: string;
  effective_from: string | null;
  revision: number;
  push_to_device: boolean;
  quiet_from: string | null;
  quiet_until: string | null;
  time_zone: string;
};

function defaultState(): WarningState {
  return {
    offsets: {
      option_notice: [180, 90, 30],
      lease_end: [365, 180, 90],
      loi_expiry: [3, 1],
      other: [7],
    },
    delivery_time: "08:00",
    push_enabled: true,
    push_to_device: false,
    effective_from: null,
    base_version: 0,
  };
}

function defaultMorningSummaryState(): MorningSummaryState {
  return {
    enabled: false,
    delivery_time: "07:30",
    cutoff_time: "12:00",
    effective_from: null,
    revision: 0,
    push_to_device: false,
    quiet_from: null,
    quiet_until: null,
    time_zone: "America/Chicago",
  };
}

let cachedBundle: Buffer | undefined;
async function settingsBundle() {
  if (!cachedBundle) {
    const built = await build({
      entryPoints: ["src/ui/date-reminder-settings.tsx"],
      bundle: true,
      write: false,
      format: "esm",
      platform: "browser",
      target: "es2022",
      jsx: "automatic",
      define: { "process.env.NODE_ENV": '"production"' },
    });
    const output = built.outputFiles[0];
    assert.ok(output, "expected browser bundle output");
    cachedBundle = Buffer.from(output.contents);
  }
  return cachedBundle;
}

async function mountHostPage(
  t: TestContext,
  options: {
    width: number;
    theme: "light" | "dark";
    partnerName?: "Joe" | "Dell";
    includePrefForm?: boolean;
    onRequest: (method: string, body: unknown) => Promise<{ status: number; json: unknown }>;
    onMorningSummaryRequest?: (method: string, body: unknown) => Promise<{ status: number; json: unknown }>;
    consoleErrors?: string[];
  },
) {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      APP_ENV: "fixture",
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      PARTNER_APP: { fetch: async () => new Response("synthetic") },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: options.width, height: 900 },
    colorScheme: options.theme,
    hasTouch: options.width === 390,
  });
  t.after(() => page.close());

  if (options.consoleErrors) {
    const errors = options.consoleErrors;
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    page.on("pageerror", (error) => {
      errors.push(error.message);
    });
  }

  const bundle = await settingsBundle();
  const prefFormMarkup = options.includePrefForm
    ? `<section class="settings-group" id="quietHoursBlock" aria-labelledby="quietHoursTitle">
      <h2 id="quietHoursTitle">Notifications</h2>
      <form class="pref-form" id="prefForm" data-disabled="false" novalidate></form>
    </section>`
    : "";
  await page.route("**/date-reminders-host.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html>
<html lang="en" data-theme="${options.theme}" data-density="comfortable" data-motion="full">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Settings · Contract-date warnings</title>
  <link rel="stylesheet" href="/css/tokens.css">
  <link rel="stylesheet" href="/css/primitives.css">
  <link rel="stylesheet" href="/css/system.css">
  <link rel="stylesheet" href="/css/settings.css">
  <link rel="stylesheet" href="/css/date-reminder-settings.css">
</head>
<body>
  <main id="main" class="shell settings">
    <h1 class="sr-only">Settings</h1>
    ${prefFormMarkup}
    <div id="dateReminderSettings"></div>
  </main>
  <script type="module" src="/ui-date-reminder-settings-boot.js"></script>
</body>
</html>`,
    }),
  );
  await page.route("**/ui-date-reminder-settings.test.js{,?v=*}", (route) =>
    route.fulfill({ contentType: "application/javascript", body: bundle }),
  );
  await page.route("**/ui-date-reminder-settings-boot.js{,?v=*}", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `import { mountDateReminderSettings } from "/ui-date-reminder-settings.test.js";
const root = document.querySelector("#dateReminderSettings");
if (!root) throw Error("Missing mount container");
const request = (path, init) => fetch(path, init);
const partnerName = ${JSON.stringify(options.partnerName ?? null)};
window.reminderSettingsHandle = mountDateReminderSettings(root, partnerName ? { request, partnerName } : { request });`,
    }),
  );
  await page.route(`**${PREFERENCES_PATH}`, async (route) => {
    const request = route.request();
    const method = request.method();
    const raw = request.postData();
    const body: unknown = raw ? JSON.parse(raw) : undefined;
    const reply = await options.onRequest(method, body);
    await route.fulfill({ status: reply.status, json: reply.json });
  });
  const onMorning =
    options.onMorningSummaryRequest ?? (async () => ({ status: 200, json: defaultMorningSummaryState() }));
  await page.route(`**${MORNING_SUMMARY_PATH}`, async (route) => {
    const request = route.request();
    const method = request.method();
    const raw = request.postData();
    const body: unknown = raw ? JSON.parse(raw) : undefined;
    const reply = await onMorning(method, body);
    await route.fulfill({ status: reply.status, json: reply.json });
  });

  await page.goto(`${server.origin}/date-reminders-host.html`);
  await page.waitForFunction(() => Boolean(Reflect.get(window, "reminderSettingsHandle")));
  return page;
}

async function axeViolations(page: Page) {
  await page.addScriptTag({ path: "node_modules/axe-core/axe.min.js" });
  // A Save that just turned primary is mid-fade; axe must read the settled colours.
  await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished)));
  return page.evaluate(async () => {
    const axe: unknown = Reflect.get(window, "axe");
    if (typeof axe !== "object" || axe === null || !("run" in axe) || typeof axe.run !== "function") {
      throw Error("axe unavailable");
    }
    const result: { violations: { id: string; description: string }[] } = await axe.run(document.body);
    return result.violations.map((v) => `${v.id}: ${v.description}`);
  });
}

test("loads all date kinds in plain English, validates invalid offsets, and saves with base_version", async (t) => {
  let state = defaultState();
  const saves: SaveBody[] = [];

  const page = await mountHostPage(t, {
    width: 1440,
    theme: "dark",
    partnerName: "Joe",
    onRequest: async (method, body) => {
      if (method === "GET") return { status: 200, json: state };
      assert.equal(method, "POST");
      // Synthetic fixture server parses the POST payload shaped by the browser under test.
      const save = body as SaveBody;
      saves.push(save);
      state = {
        offsets: {
          option_notice: [...save.offsets.option_notice].sort((a, b) => b - a),
          lease_end: [...save.offsets.lease_end].sort((a, b) => b - a),
          loi_expiry: [...save.offsets.loi_expiry].sort((a, b) => b - a),
          other: [...save.offsets.other].sort((a, b) => b - a),
        },
        delivery_time: save.delivery_time,
        push_enabled: save.push_enabled,
        push_to_device: state.push_to_device,
        effective_from: "2026-12-01T14:30:00.000Z",
        base_version: state.base_version + 1,
      };
      return { status: 200, json: { ok: true, ...state } };
    },
  });

  const section = page.getByRole("region", { name: "Contract-date warnings" });
  await expect(section.getByLabel("Option notice")).toHaveValue("180, 90, 30");
  await expect(section.getByLabel("Lease end")).toHaveValue("365, 180, 90");
  await expect(section.getByLabel("LOI expiry")).toHaveValue("3, 1");
  await expect(section.getByLabel("Other critical dates")).toHaveValue("7");
  await expect(section.getByLabel("Send at")).toHaveValue("08:00");
  await expect(section.locator("#date-warning-push-enabled")).toHaveCount(0);
  await expect(section.getByRole("switch", { name: /phone push/i })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Morning phone summary" })).toHaveCount(0);
  await expect(section.getByText("Days before, e.g. 90, 30, 7")).toHaveCount(4);

  const text = (await section.textContent()) ?? "";
  assert.doesNotMatch(text, /\b(option_notice|lease_end|loi_expiry)\b/);
  assert.doesNotMatch(text, /phone push|device push/i);
  assert.doesNotMatch(
    text,
    /Personal warning schedule|future warning dates only|not sent retroactively|Delivery time \(Central\)/i,
  );

  await section.getByLabel("Option notice").fill("0, 90");
  await section.getByRole("button", { name: "Save warning settings" }).click();
  await expect(section.getByLabel("Option notice")).toHaveAttribute("aria-invalid", "true");
  await expect(section.getByRole("alert")).toContainText(/1 to 3650/i);
  assert.equal(saves.length, 0);

  await section.getByLabel("Option notice").fill("90, 90");
  await section.getByRole("button", { name: "Save warning settings" }).click();
  await expect(section.getByRole("alert")).toContainText(/duplicate/i);
  assert.equal(saves.length, 0);

  await section.getByLabel("Option notice").fill("60/120/15");
  await section.getByLabel("Other critical dates").fill("14, 3");
  await section.getByLabel("Send at").fill("09:30");
  await section.getByRole("button", { name: "Save warning settings" }).click();

  await expect(section.getByRole("status")).toContainText(/saved/i);
  await expect(section.getByLabel("Option notice")).toHaveValue("120, 60, 15");
  await expect(section.getByLabel("Other critical dates")).toHaveValue("14, 3");
  await expect(section.getByLabel("Send at")).toHaveValue("09:30");

  assert.equal(saves.length, 1);
  const firstSave = saves[0];
  assert.ok(firstSave);
  assert.match(firstSave.idempotency_key, /^[0-9a-f-]{36}$/i);
  assert.equal(firstSave.base_version, 0);
  assert.deepEqual(firstSave.offsets, {
    option_notice: [120, 60, 15],
    lease_end: [365, 180, 90],
    loi_expiry: [3, 1],
    other: [14, 3],
  });
  assert.equal(firstSave.delivery_time, "09:30");
  assert.equal(firstSave.push_enabled, true);

  await section.getByLabel("LOI expiry").fill("5, 2");
  await section.getByRole("button", { name: "Save warning settings" }).click();
  await expect(section.getByLabel("LOI expiry")).toHaveValue("5, 2");
  assert.equal(saves.length, 2);
  assert.equal(saves[1]?.base_version, 1);
  assert.notEqual(saves[1]?.idempotency_key, firstSave.idempotency_key);
});

test("handles 409 version conflict by reloading fresh settings instead of overwriting", async (t) => {
  let state = defaultState();
  let getCount = 0;
  let postCount = 0;
  const versionsSent: number[] = [];

  const page = await mountHostPage(t, {
    width: 1440,
    theme: "light",
    partnerName: "Dell",
    onRequest: async (method, body) => {
      if (method === "GET") {
        getCount++;
        return { status: 200, json: state };
      }
      postCount++;
      // Synthetic fixture server inspects the POST payload sent by the component.
      const save = body as SaveBody;
      versionsSent.push(save.base_version);
      if (postCount === 1) {
        state = {
          ...state,
          offsets: { ...state.offsets, lease_end: [270, 120, 60] },
          delivery_time: "07:15",
          base_version: 4,
        };
        return { status: 409, json: { error: "version_conflict", current_version: 4 } };
      }
      assert.equal(save.base_version, 4);
      state = { ...state, offsets: save.offsets, delivery_time: save.delivery_time, base_version: 5 };
      return { status: 200, json: { ok: true, ...state } };
    },
  });

  const section = page.getByRole("region", { name: "Contract-date warnings" });
  await expect(section.getByLabel("Lease end")).toHaveValue("365, 180, 90");

  await section.getByLabel("Lease end").fill("200, 100");
  await section.getByRole("button", { name: "Save warning settings" }).click();

  await expect(section.getByRole("status")).toContainText(/changed/i);
  await expect(section.getByLabel("Lease end")).toHaveValue("270, 120, 60");
  await expect(section.getByLabel("Send at")).toHaveValue("07:15");
  assert.equal(getCount, 2);

  await section.getByLabel("Lease end").fill("270, 90, 30");
  await section.getByRole("button", { name: "Save warning settings" }).click();
  await expect(section.getByRole("status")).toContainText(/saved/i);
  await expect(section.getByLabel("Lease end")).toHaveValue("270, 90, 30");
  assert.deepEqual(versionsSent, [0, 4]);
});

test("handles load failure retry, save 500 retry with same idempotency_key, and session expiry cleanup", async (t) => {
  let state = defaultState();
  let getAttempts = 0;
  let postAttempts = 0;
  const keys: string[] = [];

  const page = await mountHostPage(t, {
    width: 390,
    theme: "dark",
    onRequest: async (method, body) => {
      if (method === "GET") {
        getAttempts++;
        if (getAttempts === 1) return { status: 500, json: { error: "database_unavailable" } };
        return { status: 200, json: state };
      }
      postAttempts++;
      // Synthetic fixture server inspects the POST payload sent by the component.
      const save = body as SaveBody;
      keys.push(save.idempotency_key);
      if (postAttempts === 1) return { status: 500, json: { error: "database_unavailable" } };
      state = { ...state, offsets: save.offsets, base_version: 1 };
      return { status: 200, json: { ok: true, ...state } };
    },
  });

  const section = page.getByRole("region", { name: "Contract-date warnings" });
  await expect(section.getByRole("status")).toContainText(/couldn’t load/i);
  await section.getByRole("button", { name: "Retry" }).click();
  await expect(section.getByLabel("Option notice")).toHaveValue("180, 90, 30");

  await section.getByLabel("Other critical dates").fill("10, 5");
  await section.getByRole("button", { name: "Save warning settings" }).click();
  await expect(section.getByRole("status")).toContainText(/couldn’t save/i);
  await expect(section.getByLabel("Other critical dates")).toHaveValue("10, 5");

  await section.getByRole("button", { name: "Try again" }).click();
  await expect(section.getByRole("status")).toContainText(/saved/i);
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);

  await page.evaluate(() => window.dispatchEvent(new Event("doctorcre-session-invalidated")));
  await expect(section.getByText(/session ended/i)).toBeVisible();
  await expect(section.getByLabel("Option notice")).toHaveCount(0);

  await page.evaluate(() => {
    const handle: { dispose?: () => void } | undefined = Reflect.get(window, "reminderSettingsHandle");
    handle?.dispose?.();
  });
  assert.equal(await page.locator("#dateReminderSettings").innerHTML(), "");
});

test("fits 390px and 1440px in light and dark themes with zero axe violations and no morning summary requests", async (t) => {
  for (const width of [390, 1440]) {
    for (const theme of ["light", "dark"] as const) {
      await t.test(`${width}px ${theme}`, async (t) => {
        const consoleErrors: string[] = [];
        let morningSummaryRequests = 0;
        const state = { ...defaultState(), push_to_device: true };
        const page = await mountHostPage(t, {
          width,
          theme,
          consoleErrors,
          onRequest: async () => ({ status: 200, json: state }),
          onMorningSummaryRequest: async () => {
            morningSummaryRequests++;
            return { status: 200, json: defaultMorningSummaryState() };
          },
        });
        const section = page.getByRole("region", { name: "Contract-date warnings" });
        await expect(section.getByLabel("Option notice")).toHaveValue("180, 90, 30");
        await expect(page.getByRole("region", { name: "Morning phone summary" })).toHaveCount(0);
        assert.equal(morningSummaryRequests, 0);

        const fit = await page.evaluate(() => {
          const sections = [...document.querySelectorAll("section.settings-group")];
          return {
            docFits: document.documentElement.scrollWidth <= window.innerWidth,
            sectionsFit: sections.every((node) => node.scrollWidth <= node.clientWidth),
          };
        });
        assert.equal(fit.docFits, true, `document overflow at ${width}px ${theme}`);
        assert.equal(fit.sectionsFit, true, `section overflow at ${width}px ${theme}`);

        assert.deepEqual(await axeViolations(page), [], `axe violations at ${width}px ${theme}`);
        assert.deepEqual(consoleErrors, [], `console errors at ${width}px ${theme}`);
      });
    }
  }
});
