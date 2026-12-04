import type { Browser } from "@e2e-dev/web";
import { expect } from "e2e";
import { type SurfaceFinding, spatialTest, surfaceFindings } from "./spatial.ts";

const test = spatialTest();
// Together these pages load every App stylesheet.
const pages = [
  "/",
  "/deals",
  "/deals?view=national",
  "/leads",
  "/calendar",
  "/clients",
  "/vendors",
  "/relationships",
  "/knowledge",
  "/invoices",
  "/leases",
  "/updates",
  "/settings",
  "/status",
  "/search",
  "/inbox",
  "/doc-chats",
  "/review-workflows",
  "/client-portal",
];
const key = (finding: SurfaceFinding) => `${finding.kind} ${finding.sheet} ${finding.selector} ${finding.value}`;

test("V3 every loaded stylesheet keeps status off colored edges, corners on tokens and one rule per shared element", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  const findings = new Set<string>();
  for (const path of pages) {
    await app.open(path);
    await expect(browser.locator("#appShell, body").first()).toBeVisible();
    for (const finding of await surfaceFindings(browser)) findings.add(key(finding));
  }
  expect([...findings].sort(), `${findings.size} surface findings`).toEqual([]);
});

test("V3 surface check catches a second chip rule inside a width query and passes a pointer variant", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  await app.open("/settings");
  const before = new Set((await surfaceFindings(browser)).map(key));
  const plant = (css: string) =>
    browser.evaluate((text) => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(text);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      return null;
    }, css);
  const added = async () => (await surfaceFindings(browser)).filter((finding) => !before.has(key(finding)));

  await plant("@media (pointer: coarse) { .glass { min-height: 44px; } }");
  expect(await added()).toEqual([]);
  await plant("@media (min-width: 761px) { .glass { min-height: 30px; } }");
  const planted = await added();
  expect(
    planted.some((f) => f.kind === "duplicate-rule" && f.selector === ".glass"),
    JSON.stringify(planted),
  ).toBe(true);
});

test("V3 surface check catches a planted edge, literal corner, second chip rule and background-only badge rule", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  await app.open("/settings");
  const before = new Set((await surfaceFindings(browser)).map(key));
  await browser.evaluate(() => {
    const planted = new CSSStyleSheet();
    planted.replaceSync(
      ".planted-card { border-radius: var(--radius-3); } .planted-card.planted-warn { border-left: 3px solid red; } .planted-corner { border-radius: 7px; } .chip { min-height: 30px; } .receipt-badge { background: var(--surface-2); }",
    );
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, planted];
    return null;
  });
  const planted = (await surfaceFindings(browser)).filter((finding) => !before.has(key(finding)));
  expect(
    planted.some((f) => f.kind === "status-edge" && f.selector === ".planted-card.planted-warn"),
    JSON.stringify(planted),
  ).toBe(true);
  expect(
    planted.some((f) => f.kind === "literal-radius" && f.selector === ".planted-corner"),
    JSON.stringify(planted),
  ).toBe(true);
  expect(
    planted.some((f) => f.kind === "duplicate-rule" && f.selector === ".chip"),
    JSON.stringify(planted),
  ).toBe(true);
  expect(
    planted.some((f) => f.kind === "duplicate-rule" && f.selector === ".receipt-badge"),
    JSON.stringify(planted),
  ).toBe(true);
});

/** A1-6: a hairline box on a status-tinted surface, a leading status glyph and the message in the status ink. */
function noticeLook(browser: Browser, selector: string) {
  return browser.evaluate((query) => {
    const node = document.querySelector(query);
    if (!node) return null;
    const style = getComputedStyle(node);
    const probe = document.createElement("span");
    probe.style.color = style.getPropertyValue("--notice-ink");
    node.append(probe);
    const ink = getComputedStyle(probe).color;
    probe.remove();
    return {
      hairline: Number.parseFloat(style.borderTopWidth) > 0 && style.borderTopStyle === "solid",
      tinted:
        style.backgroundColor !== "rgba(0, 0, 0, 0)" &&
        style.backgroundColor !== getComputedStyle(document.body).backgroundColor,
      glyph: getComputedStyle(node, "::before").content.replace(/"/g, ""),
      inked: style.color === ink,
    };
  }, selector);
}

test("V3 notices show the drawn status treatment: Add deal refusal, invoice outage and toast", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  const drawn = (glyph: string) => ({ hairline: true, tinted: true, glyph, inked: true });

  await app.open("/deals");
  await browser.locator("#addDealOpen").click();
  await browser.locator("#addDealName").fill("Example refused deal");
  await browser.evaluate(() => {
    document.getElementById("addDealForm")?.dispatchEvent(new Event("submit", { cancelable: true }));
    return null;
  });
  await expect(browser.locator("#addDealError")).toHaveText("Enter a deal name and an existing client.");
  expect(await noticeLook(browser, "#addDealError")).toEqual(drawn("!!"));

  await browser.route(/\/mcp$/, (route) => route.fulfill({ status: 503, json: { error: "unavailable" } }));
  await app.open("/invoices?mode=live");
  await expect(browser.locator("#invoiceNotice")).toHaveText("Invoices temporarily unavailable");
  expect(await noticeLook(browser, "#invoiceNotice")).toEqual(drawn("!"));

  await browser.evaluate(async () => {
    // The App's own toast module, loaded by URL in the page.
    const toast = "/js/toast.js";
    const { showToast } = await import(toast);
    showToast("Example saved");
    return null;
  });
  await expect(browser.locator(".toast")).toHaveText("Example saved");
  expect(await noticeLook(browser, ".toast")).toEqual(drawn("✓"));
});
