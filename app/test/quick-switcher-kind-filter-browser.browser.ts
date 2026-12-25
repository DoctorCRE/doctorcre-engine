import assert from "node:assert/strict";
import { test } from "node:test";
import { contractFixture, observeKindFilter } from "../scripts/prove-quick-switcher-kind-filter.ts";
import { chromium } from "./browser-harness.ts";
import { ownedServer as startFixtureServer } from "./fixture-probe.ts";
import { required } from "./test-values.ts";

type QuickSwitcherModule = {
  openQuickSwitcher(options: {
    opener: Element | null;
    pages: { label: string; href: string }[];
    search: (query: string) => Promise<unknown>;
  }): void;
};
declare const window: Window &
  typeof globalThis & {
    payload: unknown;
    reads: number;
    held: boolean;
    openFixture(): void;
    resolveSearch(value: unknown): void;
  };

const server = await startFixtureServer();
test.after(server.stop);

for (const theme of ["light", "dark"] as const)
  for (const width of [390, 1440])
    test(`kind filtering, query and keyboard at ${width} ${theme}`, async () => {
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme });
        await page.goto(server.url);
        await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
        await observeKindFilter(page, contractFixture());
        const bounds = required(await page.locator("[data-quick-switcher]").boundingBox());
        assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
        const input = page.getByRole("combobox", { name: "Jump to", exact: true });
        await page
          .getByRole("group", { name: "Destination kind" })
          .getByRole("button", { name: "Contacts", exact: true })
          .click();
        await input.fill("Fixture Contact");
        await page.getByRole("option", { name: /Fixture Contact.*Contact/ }).waitFor();
        await input.press("ArrowUp");
        await input.press("Enter");
        await page.waitForURL(
          "**/relationships?node=party:22222222-2222-4222-8222-222222222222&view=ref&context=contact",
        );
      } finally {
        await browser.close();
      }
    });

test("error retry, close, recents and late session disposal", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(server.url);
    const fixture = contractFixture();
    await page.evaluate(async (fixture) => {
      const { openQuickSwitcher }: QuickSwitcherModule = await import(String("/js/ui-quick-switcher.generated.js"));
      window.payload = fixture;
      window.reads = 0;
      window.openFixture = () =>
        openQuickSwitcher({
          opener: document.querySelector(".quick-switcher-toggle"),
          pages: [{ label: "Fixture Page", href: "/calendar" }],
          search: () => {
            window.reads++;
            if (window.held) return new Promise((resolve) => (window.resolveSearch = resolve));
            if (window.payload === null) return Promise.reject(Error("Unavailable"));
            return Promise.resolve(window.payload);
          },
        });
      window.openFixture();
    }, fixture);
    const kind = page.getByRole("group", { name: "Destination kind" });
    const input = page.getByRole("combobox", { name: "Jump to", exact: true });
    assert.equal(await page.evaluate(() => window.reads), 0, "No search on open");

    await kind.getByRole("button", { name: "Deals", exact: true }).click();
    await input.fill(" Fixture ");
    await page.getByRole("option", { name: /Fixture Deal.*Deal/ }).waitFor();
    await input.press("ArrowDown");

    await page.evaluate(() => (window.payload = null));
    await input.fill(" RetryMe ");
    await page.getByRole("status").filter({ hasText: "Search unavailable." }).waitFor();
    assert.equal(await input.getAttribute("aria-activedescendant"), null);
    assert.equal(await input.inputValue(), " RetryMe ");

    await page.evaluate((fixture) => (window.payload = fixture), fixture);
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await page.getByRole("option", { name: /Fixture Deal.*Deal/ }).waitFor();
    assert.equal(await input.getAttribute("aria-activedescendant"), "quick-option-0");

    await input.press("Escape");
    assert.equal(await page.locator(".quick-switcher-toggle").evaluate((el) => el === document.activeElement), true);

    await page.evaluate(() => {
      window.held = true;
      window.openFixture();
    });
    assert.equal(await kind.getByRole("button", { name: "All", exact: true }).getAttribute("aria-pressed"), "true");
    await input.fill("Fixture");
    await page.evaluate(() => dispatchEvent(new Event("doctorcre-session-invalidated")));
    await page.evaluate((fixture) => window.resolveSearch?.(fixture), fixture);
    assert.equal(await page.locator("[data-quick-switcher]").count(), 0);
    assert.equal(await page.evaluate(() => sessionStorage.getItem("doctorcre.quick-switcher.recents.v1")), null);
  } finally {
    await browser.close();
  }
});

for (const mode of ["empty", "contacts only", "reject"])
  test(`${mode} keeps local filtering and reports counts`, async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.goto(server.url);
      const fixture = contractFixture();
      const payload =
        mode === "empty"
          ? { schema_version: "search.v1", deals: [], parties: [], files: [], emails: [] }
          : mode === "contacts only"
            ? { ...fixture, deals: [], files: [], emails: [] }
            : fixture;
      await page.evaluate(
        async ({ payload, mode }) => {
          const { openQuickSwitcher }: QuickSwitcherModule = await import(String("/js/ui-quick-switcher.generated.js"));
          openQuickSwitcher({
            opener: document.querySelector(".quick-switcher-toggle"),
            pages: [],
            search: () => (mode === "reject" ? Promise.reject(Error("Unavailable")) : Promise.resolve(payload)),
          });
        },
        { payload, mode },
      );
      const group = page.getByRole("group", { name: "Destination kind" });
      await group.getByRole("button", { name: "Contacts", exact: true }).click();
      await page.getByRole("combobox", { name: "Jump to", exact: true }).fill("Fixture");
      if (mode === "contacts only") {
        await page.getByRole("option", { name: /Fixture Contact.*Contact/ }).waitFor();
        await page.getByText("1 result", { exact: true }).waitFor();
      } else
        await page
          .getByRole("status")
          .filter({ hasText: mode === "reject" ? "Search unavailable." : "No matches." })
          .waitFor();
      await page.getByRole("combobox").press("Escape");
    } finally {
      await browser.close();
    }
  });

for (const theme of ["light", "dark"] as const)
  for (const width of [390, 1440])
    test(`files and emails open their canonical deal deep links with pointer and Enter at ${width} ${theme}`, async () => {
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme });
        const payload = contractFixture();
        const file = required(payload.files[0]);
        const email = required(payload.emails?.[0]);
        const targets = [
          {
            chip: "Files",
            query: file.name,
            name: new RegExp(`${file.name.replace(".", "\\.")}.*File`),
            expected: `/deals?deal=${file.deal_id}&document=${file.id}`,
            recentId: `file:${file.id}`,
          },
          {
            chip: "Emails",
            query: email.subject,
            name: new RegExp(`${email.subject}.*Email`),
            expected: `/deals?deal=${email.deal_id}&tab=activity&email=${email.id}`,
            recentId: `email:${email.id}`,
          },
        ];
        for (const [index, target] of targets.entries()) {
          await page.goto(server.url);
          await page.getByRole("button", { name: "Quick switcher" }).waitFor();
          await page.evaluate(async (payload) => {
            const { openQuickSwitcher }: QuickSwitcherModule = await import(
              String("/js/ui-quick-switcher.generated.js")
            );
            openQuickSwitcher({
              opener: document.querySelector(".quick-switcher-toggle"),
              pages: [],
              search: async () => payload,
            });
          }, payload);
          await page
            .getByRole("group", { name: "Destination kind" })
            .getByRole("button", { name: target.chip, exact: true })
            .click();
          const input = page.getByRole("combobox", { name: "Jump to", exact: true });
          await input.fill(target.query);
          const choice = page.getByRole("option", { name: target.name });
          await choice.waitFor();
          if (index === 0) await choice.click();
          else await input.press("Enter");
          await page.waitForURL((url) => url.pathname === "/deals");
          assert.equal(new URL(page.url()).pathname + new URL(page.url()).search, target.expected);
        }
        const recents: { id: string }[] = await page.evaluate(() =>
          JSON.parse(String(sessionStorage.getItem("doctorcre.quick-switcher.recents.v1"))),
        );
        assert.deepEqual(
          recents
            .filter((entry) => !entry.id.startsWith("page:"))
            .slice(0, 2)
            .map((entry) => entry.id),
          targets.map((target) => target.recentId).reverse(),
        );
      } finally {
        await browser.close();
      }
    });
