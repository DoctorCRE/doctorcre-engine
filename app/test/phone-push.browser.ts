import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import test from "node:test";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import { chromium } from "./browser-harness.ts";

test("phone push controls at phone and desktop sizes in both themes", async (t) => {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: { APP_ENV: "fixture" },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  await mkdir("out/test-artifacts/phone-push", { recursive: true });
  for (const width of [390, 1440])
    for (const theme of ["light", "dark"] as const) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme });
      try {
        await page.route("**/push-test.html", (route) =>
          route.fulfill({
            contentType: "text/html",
            body: '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/tokens.css"><link rel="stylesheet" href="/css/system.css"><link rel="stylesheet" href="/css/settings.css"></head><body><main id="test" class="shell"></main></body></html>',
          }),
        );
        await page.goto(`${server.origin}/push-test.html`);
        await page.evaluate(async (theme) => {
          document.documentElement.dataset.theme = theme;
          const { mountPhonePush } = await import("/js/ui-phone-push.generated.js");
          const root = document.querySelector("#test");
          if (!root) throw Error("Missing test host");
          const calls: string[] = [];
          const view = mountPhonePush(root, {
            installation: "11111111-1111-4111-8111-111111111111",
            supported: () => true,
            permission: () => "granted",
            requestPermission: async () => {
              calls.push("permission");
              return "granted";
            },
            subscribe: async () => ({
              endpoint: "https://web.push.apple.com/synthetic",
              p256dh: "synthetic",
              auth: "synthetic",
            }),
            unsubscribe: async () => {
              calls.push("unsubscribe");
              return true;
            },
            call: async (verb, args) => {
              calls.push(verb);
              return {
                ok: true,
                schema_version: "web-push-registry.v1",
                replayed: false,
                installation_id: args.installation_id,
                generation: verb.startsWith("register") ? 1 : 2,
                state: verb.startsWith("register") ? "active" : "revoked",
              };
            },
            changed() {},
          });
          Reflect.set(window, "pushCalls", calls);
          Reflect.set(window, "pushView", view);
        }, theme);
        assert.equal(await page.evaluate(() => Reflect.get(window, "pushCalls").length), 0);
        await page
          .getByText("Also turn on Device push in Notifications and save.", {
            exact: true,
          })
          .waitFor();
        const turnOn = page.getByRole("button", { name: "Turn on", exact: true });
        assert.equal(await turnOn.getAttribute("aria-describedby"), "browserNotificationsName");
        assert.equal(await page.locator("#browserNotificationsName").textContent(), "Alerts on this device");
        await turnOn.click();
        await page.getByRole("button", { name: "Turn off" }).waitFor();
        assert.match((await page.getByRole("status").textContent()) ?? "", /^On for this device\.$/);
        await page.screenshot({ path: `out/test-artifacts/phone-push/${width}-${theme}.png` });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        await page.getByRole("button", { name: "Turn off" }).click();
        await page.getByRole("button", { name: "Turn on" }).waitFor();
        const calls: unknown = await page.evaluate(() => Reflect.get(window, "pushCalls"));
        assert.deepEqual(calls, ["permission", "register", "revoke", "unsubscribe"]);
        await page.evaluate(() => Reflect.get(window, "pushView").retire());
        await page.getByText("Session ended. Sign in again to manage this device.").waitFor();
        assert.equal(await page.getByRole("button").isDisabled(), true);
      } finally {
        await page.close();
      }
    }
});

test("phone push bundle keeps Settings phone alert controls hidden without calling Engine routes", async (t) => {
  const config = JSON.parse(await readFile(new URL("./fixtures/phone-push/config.json", import.meta.url), "utf8"));
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: { APP_ENV: "fixture" },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  try {
    const calls: string[] = [];
    page.on("request", (request) => {
      const { pathname } = new URL(request.url());
      if (pathname.startsWith("/api/engine/phone-push/") || pathname === "/auth/session") calls.push(pathname);
    });
    await page.route("**/push-test.html", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<html data-deals-saves-from-engine><nav class="settings-nav"><a href="#phonePush">Phone alerts</a></nav><label for="deviceOptIn"><input id="deviceOptIn" type="checkbox"></label><div id="phonePush"></div><script type="module" src="/js/ui-phone-push.generated.js"></script></html>',
      }),
    );
    await page.route("**/auth/session", (route) =>
      route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
    );
    await page.route("**/api/engine/phone-push/config", (route) => route.fulfill({ json: config }));
    await page.goto(`${server.origin}/push-test.html`, { waitUntil: "networkidle" });

    assert.deepEqual(calls, []);
    assert.equal(await page.locator("#phonePush").isVisible(), false);
    assert.equal(await page.locator("#phonePush").innerHTML(), "");
    assert.equal(await page.locator('.settings-nav a[href="#phonePush"]').isVisible(), false);
    assert.equal(await page.locator('label[for="deviceOptIn"]').isVisible(), false);
    assert.equal(await page.getByText(/unavailable/i).count(), 0);
  } finally {
    await page.close();
  }
});
