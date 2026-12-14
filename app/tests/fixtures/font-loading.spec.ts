import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";

const pages = {
  "Home Charts": {
    url: "https://ideas.fixture.test/?view=charts",
    file: "/charts.html",
    ready: async (page: Page) => {
      await expect(page.locator(".chart-card").first()).toBeVisible();
    },
  },
};

for (const [name, spec] of Object.entries(pages))
  for (const font of ["held", "available"])
    test(`${name} opens its shell and content with the ${font} self-hosted font`, async ({ page }) => {
      let fontRequests = 0;
      const thirdParty: string[] = [];
      await page.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== "https://ideas.fixture.test") {
          thirdParty.push(url.hostname);
          return route.abort();
        }
        const path = url.pathname === "/" && url.searchParams.get("view") === "charts" ? spec.file : url.pathname;
        if (path === "/css/fonts/InterVariable.woff2") {
          fontRequests++;
          if (font === "held") return;
        }
        if (
          !/^\/(?:ideas\.html|charts\.html|manifest\.webmanifest|(?:css|js|public-shell|tours|data|contracts)\/[^?]*)$/.test(
            path,
          ) ||
          path.includes("..")
        )
          return route.abort();
        const contentType =
          path.endsWith(".js") || path.endsWith(".mjs")
            ? "text/javascript"
            : path.endsWith(".css")
              ? "text/css"
              : path.endsWith(".json")
                ? "application/json"
                : path.endsWith(".woff2")
                  ? "font/woff2"
                  : "text/html";
        try {
          await route.fulfill({ contentType, body: await readFile(new URL(`../..${path}`, import.meta.url)) });
        } catch {
          await route.fulfill({ status: 404, body: "" });
        }
      });
      // A held preload delays the load event, so wait only for the document; the shell and content must still show.
      await page.goto(spec.url, { timeout: 3000, waitUntil: "domcontentloaded" });
      await expect(page.getByRole("button", { name: "Joe: account and settings", exact: true })).toBeVisible();
      await spec.ready(page);
      expect(fontRequests).toBeGreaterThan(0);
      if (font === "available")
        await expect.poll(() => page.evaluate(() => document.fonts.check("16px Inter"))).toBe(true);
      expect(thirdParty).toEqual([]);
    });
