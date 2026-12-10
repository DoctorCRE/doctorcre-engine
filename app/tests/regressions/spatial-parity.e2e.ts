import type { Browser } from "@e2e-dev/web";
import { expect } from "e2e";
import { chat, chatTurns, knowledgeRevisions } from "../fixtures/spatial-records.ts";
import { settled, spatialTest, statusContrast, stubJson } from "./spatial.ts";

const test = spatialTest();
/** Each screen and the record that shows it has finished reading. */
const screens = [
  { path: "/", ready: ".home-move-row" },
  { path: "/deals", ready: ".kanban-card" },
  { path: "/deals?deal=d14", ready: ".deal-path" },
  { path: `/doc-chats?mode=live&id=${chat.id}`, ready: ".doc-chat__turns > li" },
  { path: "/knowledge?shelf=All", ready: ".knowledge-list li" },
];
// v2 statuses: tags, counts, a move's due text and a finished phase's check. Knowledge's revision status
// ("Version 1 · Current") is a plain span, the first on each row's meta line.
const status =
  ':is([class*="badge"], [class*="status"], [class*="pill"], [class*="attention"], [class*="state"], [data-status], .chip[aria-pressed="true"], .v2-tag, .v2-count, .home-move-due, .deal-path-check, .knowledge-list .v2-row-meta > span:first-child)';

/** Every status element on the page by a stable identity, with whether a partner can see it. */
function statusVisibility(browser: Browser) {
  return browser.evaluate((selector) => {
    const seen = new Map<string, number>();
    return [...document.querySelectorAll(selector)].map((node) => {
      const base = `${node.tagName.toLowerCase()}.${String(node.className).trim().replace(/\s+/g, ".")} "${(node.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 40)}"`;
      const index = seen.get(base) ?? 0;
      seen.set(base, index + 1);
      const box = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      const visible = box.width > 0 && box.height > 0 && style.visibility !== "hidden" && Number(style.opacity) !== 0;
      return `${base} #${index} ${visible ? "visible" : "hidden"}`;
    });
  }, status);
}

async function showTheme(browser: Browser, theme: "light" | "dark") {
  await browser.evaluate((next) => {
    document.documentElement.dataset.theme = next;
    return null;
  }, theme);
  await settled(browser);
}

test("V4 every status shows in both themes and reads at 4.5:1 in each", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  await stubJson(app, browser, /\/api\/engine\/doc\/conversations(\?.*)?$/, {
    conversations: [chat],
    next_before: null,
  });
  await stubJson(app, browser, new RegExp(`/api/engine/doc/conversations/${chat.id}(\\?.*)?$`), {
    conversation: chat,
    turns: chatTurns,
  });
  await browser.addInitScript(
    (rows) => sessionStorage.setItem("doctorcre.fixture.knowledge", JSON.stringify({ revisions: rows })),
    knowledgeRevisions,
  );
  const failures: string[] = [];
  let checked = 0;
  for (const { path, ready } of screens) {
    // Wait for every secondary screen read (tours, board snapshots, counts, shares) before comparing light vs dark.
    await browser.goto(path, { waitUntil: "networkidle" });
    await expect(browser.locator(ready).first()).toBeVisible();
    if (path === "/") {
      await expect(browser.locator(".home-read-message").filter({ hasText: /Loading|Updating/ })).toHaveCount(0);
      await expect(browser.locator(".home-next-meeting")).not.toContainText("Loading");
    }
    await settled(browser);
    const sets: Record<string, string[]> = {};
    for (const theme of ["light", "dark"] as const) {
      await showTheme(browser, theme);
      await app.screenshot(`${path} ${theme}`);
      sets[theme] = await statusVisibility(browser);
      const rows = await statusContrast(browser, status);
      checked += rows.length;
      failures.push(...rows.filter((row) => row.ratio < 4.5).map((row) => `${path} ${theme} ${row.name} ${row.ratio}`));
    }
    // A screen may legitimately have no status at all; it then has none in either theme.
    expect(sets.dark, `${path}: the same statuses show in light and dark`).toEqual(sets.light);
  }
  expect(checked).toBeGreaterThan(5);
  expect(failures, `${checked} status words checked`).toEqual([]);
});
