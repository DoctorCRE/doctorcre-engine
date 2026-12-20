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

test("real phone push startup reveals controls only for valid configuration and keeps them hidden otherwise", async (t) => {
  const config = JSON.parse(await readFile(new URL("./fixtures/phone-push/config.json", import.meta.url), "utf8"));
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: { APP_ENV: "fixture" },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [outcome, payload] of [
    ["configured", config],
    ["absent", { error: "push_not_configured" }],
    ["invalid", { error: "push_config_invalid" }],
    ["wrong schema", { ...config, schema_version: "web-push-config.v2" }],
    ["unavailable", { ...config }],
    ["retired", { ...config }],
  ] as const) {
    await t.test(outcome, async () => {
      const page = await browser.newPage();
      try {
        const calls: string[] = [];
        const paths: string[] = [];
        page.on("request", (request) => paths.push(new URL(request.url()).pathname));
        await page.addInitScript(() => {
          window.addEventListener(
            "doctorcre-phone-push-availability",
            (event) => {
              Reflect.set(window, "phonePushAvailability", event instanceof CustomEvent ? event.detail : null);
            },
            { once: true },
          );
          Object.defineProperty(Notification, "permission", { value: "granted" });
          Notification.requestPermission = async () => "granted";
          navigator.serviceWorker.register = async () => navigator.serviceWorker.ready;
          Object.defineProperty(navigator.serviceWorker, "ready", {
            value: Promise.resolve({
              pushManager: {
                getSubscription: async () => null,
                subscribe: async (options: PushSubscriptionOptionsInit) => {
                  if (!(options.applicationServerKey instanceof Uint8Array)) throw Error("Expected decoded key bytes");
                  Reflect.set(window, "subscribedKey", Array.from(options.applicationServerKey));
                  return {
                    options,
                    toJSON: () => ({
                      endpoint: "https://web.push.apple.com/synthetic",
                      keys: { p256dh: "synthetic", auth: "synthetic" },
                    }),
                  };
                },
              },
            }),
          });
        });
        await page.route("**/push-test.html", (route) =>
          route.fulfill({
            contentType: "text/html",
            body: '<html data-deals-saves-from-engine><nav class="settings-nav"><a href="#phonePush" hidden>Phone alerts</a></nav><label for="deviceOptIn" hidden><input id="deviceOptIn" type="checkbox"></label><div id="phonePush" hidden></div><script type="module" src="/js/ui-phone-push.generated.js"></script></html>',
          }),
        );
        await page.route("**/auth/session", (route) =>
          route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
        );
        await page.route("**/api/engine/phone-push/*", async (route) => {
          const request = route.request();
          const door = new URL(request.url()).pathname.split("/").at(-1);
          assert.ok(door);
          calls.push(door);
          if (door === "config") {
            assert.equal(request.method(), "GET");
            if (outcome === "unavailable") {
              await route.abort("failed");
              return;
            }
            if (outcome === "retired")
              await page.evaluate(() => window.dispatchEvent(new Event("doctorcre-offline-session-revoked")));
            await route.fulfill({ json: payload, status: "error" in payload ? 503 : 200 });
          } else if (door === "devices") {
            assert.equal(request.method(), "GET");
            await route.fulfill({ json: { ok: true, schema_version: "web-push-registry.v1", subscriptions: [] } });
          } else {
            assert.ok(door === "register" || door === "revoke");
            assert.equal(request.method(), "POST");
            assert.equal(request.headers()["x-carr-csrf"], "synthetic");
            const body = request.postDataJSON();
            if (door === "register") {
              assert.equal(body.endpoint, "https://web.push.apple.com/synthetic");
              assert.equal(body.vapid_key_version, config.vapid_key_version);
            } else {
              assert.equal(body.base_generation, 1);
              assert.equal("endpoint" in body, false);
            }
            await route.fulfill({
              json: {
                ok: true,
                schema_version: "web-push-registry.v1",
                replayed: false,
                installation_id: body.installation_id,
                generation: door === "register" ? 1 : 2,
                state: door === "register" ? "active" : "revoked",
              },
            });
          }
        });
        await page.goto(`${server.origin}/push-test.html`);
        if (outcome === "configured") {
          await page.getByText("Off on this device", { exact: true }).waitFor({ timeout: 3000 });
          assert.equal(await page.locator("#phonePush").isVisible(), true);
          assert.equal(await page.locator('.settings-nav a[href="#phonePush"]').isVisible(), true);
          assert.equal(await page.locator('label[for="deviceOptIn"]').isVisible(), true);
          assert.deepEqual(await page.evaluate(() => Reflect.get(window, "phonePushAvailability")), {
            available: true,
          });
          assert.equal(paths.includes("/public-shell/web-push-config.json"), false);
          assert.equal(paths.includes("/mcp"), false);
          assert.equal(calls.filter((verb) => verb === "config").length, 1);
          await page.getByRole("button", { name: "Turn on" }).click();
          await page.getByRole("button", { name: "Turn off" }).waitFor();
          assert.deepEqual(
            await page.evaluate(() => Reflect.get(window, "subscribedKey")),
            Array.from(Buffer.from(config.public_key, "base64url")),
          );
          await page.getByRole("button", { name: "Turn off" }).click();
          await page.getByText("Off on this device", { exact: true }).waitFor();
          assert.deepEqual(calls.slice(-2), ["register", "revoke"]);
          await page.evaluate(() => window.dispatchEvent(new Event("doctorcre-offline-session-revoked")));
          await page.getByText("Session ended. Sign in again to manage this device.", { exact: true }).waitFor();
        } else {
          await page.waitForFunction(() => Reflect.get(window, "phonePushAvailability") !== undefined, undefined, {
            timeout: 3000,
          });
          assert.deepEqual(await page.evaluate(() => Reflect.get(window, "phonePushAvailability")), {
            available: false,
          });
          assert.equal(paths.includes("/public-shell/web-push-config.json"), false);
          assert.equal(paths.includes("/mcp"), false);
          assert.equal(calls.filter((verb) => verb === "config").length, 1);
          assert.equal(await page.locator("#phonePush").isVisible(), false);
          assert.equal(await page.locator("#phonePush").innerHTML(), "");
          assert.equal(await page.locator('.settings-nav a[href="#phonePush"]').isVisible(), false);
          assert.equal(await page.locator('label[for="deviceOptIn"]').isVisible(), false);
          assert.equal(await page.getByText(/unavailable/i).count(), 0);
          assert.equal(await page.getByRole("button").count(), 0);
          await page.evaluate(() => {
            window.dispatchEvent(new Event("focus"));
            document.dispatchEvent(new Event("visibilitychange"));
            window.dispatchEvent(new Event("doctorcre-offline-session-revoked"));
          });
          assert.deepEqual(calls, ["config"]);
          assert.equal(await page.locator("#phonePush").isVisible(), false);
          assert.equal(await page.locator("#phonePush").innerHTML(), "");
        }
      } finally {
        await page.close();
      }
    });
  }
});

test("fresh Updates installation activates the root worker before enrollment", async (t) => {
  const config = JSON.parse(await readFile(new URL("./fixtures/phone-push/config.json", import.meta.url), "utf8"));
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: { APP_ENV: "fixture" },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const outcome of ["active", "failed", "timeout", "retired"] as const) {
    await t.test(outcome, async () => {
      const page = await browser.newPage({
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15",
      });
      try {
        await page.addInitScript((outcome) => {
          const original = window.matchMedia.bind(window);
          window.matchMedia = (query) => {
            const result = original(query);
            if (query === "(display-mode: standalone)") Object.defineProperty(result, "matches", { value: true });
            return result;
          };
          if (outcome === "failed")
            navigator.serviceWorker.register = async () => {
              throw Error("Installation failed");
            };
          if (outcome === "timeout" || outcome === "retired")
            navigator.serviceWorker.register = () => new Promise(() => {});
        }, outcome);
        await page.route("**/fresh-push.html", (route) =>
          route.fulfill({
            contentType: "text/html",
            body: '<html data-updates-from-engine><div id="phonePush"></div><script type="module" src="/js/ui-phone-push.generated.js"></script></html>',
          }),
        );
        await page.route("**/auth/session", (route) =>
          route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
        );
        await page.route("**/api/engine/phone-push/config", (route) => route.fulfill({ json: config }));
        await page.route("**/api/engine/phone-push/devices", (route) =>
          route.fulfill({ json: { ok: true, schema_version: "web-push-registry.v1", subscriptions: [] } }),
        );
        await page.goto(`${server.origin}/fresh-push.html`);
        if (outcome === "retired") {
          await page.getByText("Preparing phone notifications…", { exact: true }).waitFor();
          await page.evaluate(() => window.dispatchEvent(new Event("doctorcre-offline-session-revoked")));
          await page.getByText("Session ended. Sign in again to manage this device.", { exact: true }).waitFor();
        } else if (outcome !== "active") {
          await page
            .getByText("Phone notification setup failed. Reopen Settings to try again.", { exact: true })
            .waitFor({ timeout: 15000 });
        } else {
          await page.getByText("Off on this device", { exact: true }).waitFor({ timeout: 15000 });
          assert.equal(
            await page.evaluate(async () => {
              const registration = await navigator.serviceWorker.getRegistration("/");
              return (
                registration?.active?.scriptURL === `${location.origin}/sw.js` &&
                registration.scope === `${location.origin}/`
              );
            }),
            true,
            "Updates must activate its worker without visiting Deal Room",
          );
        }
        if (outcome !== "active") assert.equal(await page.getByRole("button").count(), 0);
      } finally {
        await page.close();
      }
    });
  }
});
