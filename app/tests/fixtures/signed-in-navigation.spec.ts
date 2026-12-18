import { expect, test } from "@playwright/test";
import { ownedServer as startFixtureServer } from "../../test/fixture-probe.ts";

const origin = "https://doctorcre-app-staging.joe-bookout-carr-us.workers.dev";
const maxConcurrentForwards = 16;
test.use({ baseURL: origin });

let server: Awaited<ReturnType<typeof startFixtureServer>>;
test.beforeEach(async ({ page }) => {
  server = await startFixtureServer();
  const fixtureOrigin = server.url;
  let activeForwards = 0;
  const waiting: (() => void)[] = [];
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/auth/session")
      return route.fulfill({
        json: { actor: { slug: "joe", display_name: "Joe" }, csrf_token: "synthetic-session" },
      });
    if (url.pathname.startsWith("/api/") || url.pathname === "/mcp") return route.fulfill({ json: {} });
    // Leave room under the fixture's connection limit for sockets still closing.
    if (activeForwards < maxConcurrentForwards) activeForwards++;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      const response = await route.fetch({ url: `${fixtureOrigin}${url.pathname}${url.search}` });
      await route.fulfill({ response });
    } finally {
      const next = waiting.shift();
      if (next) next();
      else activeForwards--;
    }
  });
});
test.afterEach(() => server?.stop());

test("serves a burst of app asset requests during signed-in navigation", async ({ page }) => {
  await page.goto("/leads");
  const statuses = await page.evaluate(() =>
    Promise.all(
      Array.from({ length: 384 }, async (_, index) => {
        const response = await fetch(`/js/ui-market-map-shell.generated.js?asset=${index}`);
        await response.arrayBuffer();
        return response.status;
      }),
    ),
  );
  expect(statuses.filter((status) => status !== 200)).toEqual([]);
});

import "../staging/signed-in.spec.ts";
