import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";
import { buildArtifact } from "../scripts/artifact.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { uiBundle } from "../scripts/ui-bundle.mjs";
import { chromium, componentDocument } from "./browser-harness.ts";
import { ownedServer } from "./fixture-probe.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const deal = "00000000-0000-4000-8000-000000000111";
const change = {
  id: "00000000-0000-4000-8000-000000000321",
  version: "a".repeat(64),
  kind: "offer",
  title: "Offer · 1 Example Way",
  subject: "Example LOI attached · broker@example.test",
  evidence: "Attached is the LOI with a sixty month term.",
  received_at: "2026-12-06T22:30:00Z",
  reported_acceptance: false,
  differences: [{ label: "Rent ($/sf/year)", before: "Not recorded", after: "24.5" }],
  actions: ["round", "dismiss"],
  file_round: null,
  disputed: ["term_months"],
  sources: [
    {
      field: "term_months",
      label: "Term (months)",
      email: "60",
      file: "72",
      document_id: "00000000-0000-4000-8000-000000000222",
      document_name: "Example LOI with a deliberately long synthetic file name for narrow phones.pdf",
      version: 2,
      page: 3,
      quote: "Lease term: seventy-two (72) months from the commencement date.",
      disputed: true,
    },
    {
      field: "rent_per_sf_yr",
      label: "Rent ($/sf/year)",
      email: null,
      file: "24.5",
      document_id: "00000000-0000-4000-8000-000000000222",
      document_name: "Example LOI with a deliberately long synthetic file name for narrow phones.pdf",
      version: 2,
      page: 3,
      quote: "$24.50 per SF per year",
      disputed: false,
    },
  ],
};

// The same report forwarded in a second email has the same version.
const forwarded = {
  ...change,
  id: "00000000-0000-4000-8000-000000000322",
  title: "Offer · forwarded copy",
  differences: [],
};

test("email and attached file terms stay side by side until the partner chooses a source", async (t) => {
  const artifact = temporaryDirectory("doctorcre-mail-changes-", t);
  await buildArtifact({ root, outDir: artifact, commit: "3".repeat(40) });
  const bundle = await uiBundle((path) =>
    path === "src/ui/index.tsx"
      ? Promise.resolve(`
          import { createRoot } from "react-dom/client";
          import { MailChanges } from "./deal-mail-changes";
          export function mount(el, deal, port) {
            const root = createRoot(el);
            root.render(<MailChanges deal={deal} port={port} canSave />);
            return { dispose() { root.unmount(); } };
          }
        `)
      : readFile(new URL(`../${path}`, import.meta.url), "utf8"),
  );
  const server = await ownedServer({ env: { DOCTORCRE_FIXTURE_ROOT: `${artifact}/site` } });
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const [width, height, touch] of [
    [320, 640, true],
    [390, 844, true],
    [1440, 900, false],
  ] as const)
    await t.test(`${width}px`, async () => {
      const context = await browser.newContext({
        viewport: { width, height },
        ...(touch && { isMobile: true, hasTouch: true }),
      });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      try {
        await page.route("**/mail-changes.js{,?v=*}", (route) =>
          route.fulfill({ contentType: "application/javascript", body: bundle }),
        );
        await componentDocument(page, server.url, {
          headers: { "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self'" },
          html: `<!doctype html><html lang="en"><head><title>Mail changes fixture</title><meta name="viewport" content="width=device-width,initial-scale=1">${["tokens", "primitives", "system", "app", "deal-command-center"].map((sheet) => `<link rel="stylesheet" href="/css/${sheet}.css">`).join("")}</head><body><main class="dcc"></main></body></html>`,
          dispose: (page) => page.evaluate(() => Reflect.get(window, "mailTest")?.dispose()),
        });
        await page.evaluate(
          async ({ deal, changes }) => {
            const modulePath = "/mail-changes.js";
            const { mount } = await import(modulePath);
            const posts: unknown[] = [];
            const port = {
              async request(_path: string, init?: RequestInit) {
                if (init?.method === "POST") {
                  posts.push(JSON.parse(String(init.body)));
                  return Response.json({ status: "saved" });
                }
                return Response.json({ changes: posts.length ? [] : changes });
              },
              refresh() {},
            };
            const mounted = mount(document.querySelector("main"), deal, port);
            Reflect.set(window, "mailTest", { posts, dispose: () => mounted.dispose() });
          },
          { deal, changes: [change, forwarded] },
        );
        await page.getByRole("button", { name: "Review email changes (2)" }).click();
        const dialog = page.getByRole("dialog", { name: "Review email changes" });
        const [first, second] = [change, forwarded].map((item) =>
          dialog.locator("section.dcc-mail-change", { has: page.getByRole("heading", { name: item.title }) }),
        );
        if (!first || !second) throw Error("Missing change");
        await expect(first.getByRole("note")).toContainText("The email and the attached file disagree");
        await expect(first.locator("dl").last()).toContainText("Proposed: 24.5");
        const file = first.getByRole("region", { name: "Terms read from the attached file" });
        const term = file.locator("dl > div", { hasText: "Term (months)" });
        await expect(term.getByRole("definition")).toHaveText([
          "Email says 60",
          `File says 72 in ${change.sources[0]?.document_name}, version 2, page 3: ${change.sources[0]?.quote}`,
        ]);
        await expect(file.locator("dl > div", { hasText: "Rent" }).getByRole("definition").first()).toHaveText(
          "Email says nothing",
        );

        const record = first.getByRole("button", { name: "Record new round" });
        await expect(record).toBeDisabled();
        const overflow = await dialog.evaluate((element) =>
          [element, ...element.querySelectorAll("*")]
            .filter((node) => node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX !== "auto")
            .map((node) => node.outerHTML.slice(0, 80)),
        );
        assert.deepEqual(overflow, []);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
        if (touch)
          for (const button of await dialog.getByRole("button").all()) {
            const box = await button.boundingBox();
            assert.ok(box && box.width >= 44 && box.height >= 44, `${await button.textContent()} is a full target`);
          }

        await first.getByRole("button", { name: "Use file · 72" }).click();
        await expect(first.getByRole("button", { name: "Use file · 72" })).toHaveAttribute("aria-pressed", "true");
        await expect(record).toBeEnabled();
        await expect(second.getByRole("button", { name: "Use file · 72" })).toHaveAttribute("aria-pressed", "false");
        await expect(second.getByRole("button", { name: "Record new round" })).toBeDisabled();
        // Neither source of a disputed term matches the record, even with no other change.
        await expect(second).not.toContainText("The current record matches this report.");
        await record.click();
        await expect(dialog).not.toBeVisible();
        const posts = await page.evaluate(() => Reflect.get(window, "mailTest").posts);
        assert.partialDeepStrictEqual(posts, [
          { action: "round", version: change.version, use: { term_months: "file" } },
        ]);
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    });
});
