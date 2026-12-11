import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Page } from "playwright";
import { relationshipNetworkFixture } from "../js/relationship-network-fixture.js";
import { chromium } from "./browser-harness.mjs";
import { ownedServer } from "./fixture-probe.ts";

const shots = "out/test-artifacts/relationships-first-screen";
await mkdir(shots, { recursive: true });

// The engine sorts by name, so notes in brackets, numbers and codes lead the list.
function crowdedNetwork(now: string, more: number) {
  const network = relationshipNetworkFixture(now);
  const [template] = network.nodes;
  if (!template) throw Error("the fixture has no nodes");
  const node = (id: string, name: string, kind: string, ref?: string) => ({
    ...template,
    id,
    record_id: id,
    name,
    kind,
    territory: "",
    verticals: [],
    ...(ref ? { ref } : {}),
  });
  const placeholders = [
    node("party:demo-note", "(new practice, moving north)", "contact"),
    node("party:demo-via", "(via referral)", "lead"),
    node("party:demo-site", "demo-site.com", "contact"),
    node("party:demo-digits", "4410", "client"),
    node("party:demo-code", "V-CPA-901", "vendor"),
  ];
  const many = Array.from({ length: more }, (_, i) =>
    node(`party:demo-many-${i}`, `Demo Practice ${String(i).padStart(3, "0")}`, "contact"),
  );
  network.nodes = [
    ...placeholders,
    ...network.nodes,
    node("party:demo-coded", "Demo Coded Dental", "client", "C-042"),
    node("party:demo-tagged", "Demo Tagged Dental (C-913)", "client", "C-913"),
    ...many,
  ];
  network.edges = network.edges.filter((edge) => edge.id !== "demo-client-sent");
  const [offer] = network.suggestions;
  if (offer) offer.reason = "Met C-042 and L-777 at the demo meetup.";
  return network;
}

type Network = ReturnType<typeof crowdedNetwork>;

async function openRelationships(
  t: TestContext,
  width: number,
  height: number,
  more = 240,
  view = "",
  shape = (network: Network) => network,
) {
  const server = await ownedServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (["warning", "error"].includes(message.type()) && /\belk\b|elkjs/i.test(message.text()))
      errors.push(message.text());
  });
  t.after(() => assert.deepEqual(errors, [], "the page raised no errors"));
  await page.route("https://**", (route) => route.abort());
  await page.route("**/api/v1/business/relationships**", async (route) =>
    route.fulfill({ json: shape(crowdedNetwork(await page.evaluate(() => new Date().toISOString()), more)) }),
  );
  await page.route(/\/(api\/system-work\/session|auth\/session)$/, (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic-session" } }),
  );
  await page.route("**/mcp", (route) => {
    const request = route.request().postDataJSON();
    return route.fulfill({
      json: { jsonrpc: "2.0", id: request.id, result: { content: [{ type: "text", text: "{}" }] } },
    });
  });
  await page.goto(`${server.url}/relationships?mode=live${view ? `&view=${view}` : ""}`);
  await page.locator("#networkNodes [data-node]").first().waitFor({ state: "attached" });
  return page;
}

const bottom = (page: Page, selector: string) =>
  page.evaluate(
    (selector) => Math.round(document.querySelector(selector)?.getBoundingClientRect().bottom ?? 0),
    selector,
  );
const pageScrolls = (page: Page) =>
  page.evaluate(() => ({
    down: document.documentElement.scrollHeight > innerHeight,
    sideways: document.documentElement.scrollWidth > innerWidth,
  }));
/** Each group's rows in order, as [record id, name, connections]. */
const groups = (page: Page) =>
  page.locator("#networkNodes .rel-group").evaluateAll((sections) =>
    sections.map((section) => ({
      heading: section.querySelector("h3")?.textContent?.trim() ?? "",
      rows: [...section.querySelectorAll<HTMLElement>("[data-node]")].map((row) => ({
        id: row.dataset.node ?? "",
        name: row.querySelector(".rel-row-name")?.textContent ?? "",
        connections: Number(row.textContent?.match(/(\d+) connections?$/)?.[1]),
      })),
    })),
  );
const placeholder = /^(?:An old record|Unnamed )/;

for (const [width, height] of [
  [1280, 640],
  [1440, 900],
] as const)
  test(`Relationships fits one screen at ${width}x${height} and each view scrolls inside itself`, async (t) => {
    const page = await openRelationships(t, width, height);
    const map = page.locator('#networkCanvas svg[data-layout="layered"]');
    const name = map.locator(".rel-node-name").first();
    await name.waitFor();
    assert.equal(await page.locator("#appToolsSlot #networkZoom").isVisible(), true);
    const renderedSize = await name.evaluate((node) => {
      const group = node.closest<SVGGElement>(".rel-node");
      return parseFloat(getComputedStyle(node).fontSize) * (group?.getScreenCTM()?.a ?? 0);
    });
    assert.ok(renderedSize >= 12.5, `map labels render at ${renderedSize}px`);
    const strokes = await map
      .locator(".rel-edge")
      .evaluateAll((edges) => edges.map((edge) => getComputedStyle(edge).vectorEffect));
    assert.ok(strokes.length > 0 && strokes.every((stroke) => stroke === "non-scaling-stroke"));
    assert.equal(await page.locator('#networkLegend [data-edge="introducer"]').count(), 1);
    await page.screenshot({ path: `${shots}/relationships-${width}.png` });
    assert.deepEqual(await pageScrolls(page), { down: false, sideways: false }, "the page itself never scrolls");
    const well = await page.locator(".rel-map").boundingBox();
    assert.ok(well && well.y <= 112, `the map starts near the top, not at ${well?.y}px`);
    assert.ok(well && well.y + well.height <= height, "the map ends on screen");
    assert.ok((await bottom(page, "#networkLegend")) <= height, "the legend sits on screen");
    await map.locator(".rel-node-card").first().click();
    const selectedName = page.locator(".rel-pan-space .is-selected .rel-node-name");
    await selectedName.waitFor();
    const selectedSize = await selectedName.evaluate((node) => {
      const group = node.closest<SVGGElement>(".rel-node");
      return parseFloat(getComputedStyle(node).fontSize) * (group?.getScreenCTM()?.a ?? 0);
    });
    assert.ok(selectedSize >= 12.5, `selected map labels render at ${selectedSize}px`);
    const selectedCard = await map.locator(".is-selected .rel-node-card").boundingBox();
    const canvas = await page.locator("#networkCanvas").boundingBox();
    assert.ok(selectedCard && canvas && selectedCard.x >= canvas.x && selectedCard.y >= canvas.y);
    assert.ok(selectedCard.x + selectedCard.width <= canvas.x + canvas.width);
    assert.ok(selectedCard.y + selectedCard.height <= canvas.y + canvas.height);
    await page.keyboard.press("Escape");
    await page.locator("#networkFilter").click();
    const clipped = await page.evaluate(() => {
      const ruler = document.createElement("canvas").getContext("2d");
      if (!ruler) throw Error("no canvas");
      return [...document.querySelectorAll<HTMLSelectElement>(".rel-filter-menu select")].flatMap((select) => {
        const style = getComputedStyle(select);
        ruler.font = style.font;
        const text = select.selectedOptions[0]?.text ?? "";
        const room = select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 16;
        return ruler.measureText(text).width > room ? [text] : [];
      });
    });
    assert.deepEqual(clipped, [], "every filter shows its whole choice");
    await page.locator("#networkFilter").focus();
    await page.keyboard.press("Escape");
    await page.locator("#listTab").click();
    assert.deepEqual(await pageScrolls(page), { down: false, sideways: false });
    assert.ok((await bottom(page, "#listView")) <= height, "the list ends on screen");
    assert.equal(
      await page.locator("#listView").evaluate((list) => list.scrollHeight > list.clientHeight),
      true,
      "the list scrolls inside itself",
    );
    const first = page.locator("#networkNodes [data-node]").first();
    const before = await first.boundingBox();
    assert.equal(before?.height, 36, "a list row is one 36px line");
    await first.hover();
    await page.mouse.wheel(0, 400);
    await page.waitForFunction(
      (top) => (document.querySelector("#networkNodes [data-node]")?.getBoundingClientRect().top ?? top) < top - 100,
      before?.y ?? 0,
    );
    assert.equal(
      await page.evaluate(() => document.getElementById("appMainSlot")?.scrollTop),
      0,
      "only the list moved",
    );
    assert.equal(
      await page
        .locator("#networkNodes .rel-group-heading")
        .first()
        .evaluate((heading) => getComputedStyle(heading).position),
      "sticky",
      "group headings stay in view while their rows scroll",
    );
  });

test("placeholder names do not lead and never read as people or companies", async (t) => {
  const page = await openRelationships(t, 1440, 900, 0, "list");
  const listed = await groups(page);
  const names = listed.flatMap((group) => group.rows.map((row) => row.name));
  assert.equal(names.length, 15, "every record still shows");
  assert.equal(listed.find((group) => group.heading.startsWith("Clients"))?.rows[0]?.name, "Demo Coastal Dental");
  for (const group of listed) {
    const first = group.rows.findIndex((row) => placeholder.test(row.name));
    if (first >= 0)
      assert.ok(
        group.rows.slice(first).every((row) => placeholder.test(row.name)),
        `placeholders follow the named ${group.heading}`,
      );
  }
  assert.deepEqual(
    names.filter((name) => placeholder.test(name)).sort(),
    [
      "An old record",
      "Unnamed client (4410)",
      "Unnamed contact (demo-site.com)",
      "Unnamed contact (new practice, moving north)",
      "Unnamed lead (via referral)",
    ],
    "placeholders say what they are",
  );
  const intros = await page.locator("#networkIntroductions").textContent();
  assert.match(intros ?? "", /Met Demo Coded Dental and an old record at the demo meetup\./);
  const shown = await page.locator("#main").textContent();
  assert.doesNotMatch(shown ?? "", /V-CPA-901|C-042|C-913|L-777/, "no old record code shows");
  await page.locator('#networkNodes [data-node="party:demo-tagged"]').click();
  assert.equal(
    await page.locator("#relationshipTitle").textContent(),
    "Demo Tagged Dental",
    "the pane names the record as the list does",
  );
});

test("Relationships starts with connected records and still opens isolated records", async (t) => {
  const page = await openRelationships(t, 1440, 900, 1_000);
  const canvas = page.locator("#networkCanvas");
  const nodes = canvas.locator("[data-node]");
  const more = page.locator("#networkMore");
  const summary = page.locator("#networkSummary");
  const isolated = "party:demo-coded";
  await nodes.first().waitFor();
  const listed = await groups(page);
  for (const group of listed) {
    const counts = group.rows.map((row) => row.connections);
    assert.deepEqual(
      counts,
      [...counts].sort((a, b) => b - a),
      `${group.heading} lead with the most connected`,
    );
  }
  const all = listed.flatMap((group) => group.rows);
  assert.equal(Math.max(...all.map((row) => row.connections)), 4);
  assert.equal(all.find((row) => row.connections === 4)?.id, "party:demo-client");
  assert.equal(all.find((row) => row.id === isolated)?.connections, 0);
  // The Network is people only: deals, and a record whose only link is a deal, stay on Deal Teams.
  assert.deepEqual((await nodes.evaluateAll((rows) => rows.map((row) => row.getAttribute("data-node")))).sort(), [
    "party:demo-build",
    "party:demo-client",
    "party:demo-lead",
    "party:demo-lender",
  ]);
  assert.equal(await canvas.locator('path.rel-edge:not([data-edge="introducer"])').count(), 3);
  assert.equal(await summary.textContent(), "4 connected records · 3 relationships");
  assert.equal(await more.isHidden(), true);
  await page.locator("#listTab").click();
  const opener = page.locator(`#networkNodes [data-node="${isolated}"]`);
  await opener.focus();
  await page.keyboard.press("Enter");
  assert.match((await page.locator("#networkDetail").textContent()) ?? "", /No connections recorded/);
  await page.keyboard.press("Escape");
  await page.locator("#networkDetail").waitFor({ state: "detached" });
  assert.equal(await opener.evaluate((row) => row === document.activeElement), true);
  await page.locator("#mapTab").click();
  assert.equal(await nodes.first().getAttribute("data-node"), isolated, "the chosen record leads the map");
  assert.equal(await nodes.first().evaluate((node) => node.classList.contains("is-selected")), true);
  assert.equal(await page.locator("#networkCentreName").textContent(), "Demo Coded Dental");
  await page.locator("#networkFilter").click();
  await page.locator("#networkSearch").fill("Demo Practice 00");
  assert.equal(await nodes.count(), 10);
  assert.equal(await canvas.locator("path.rel-edge").count(), 0);
  assert.equal(await summary.textContent(), "No relationships among these records");
  assert.equal(await more.isHidden(), true);
});

test("the docked map fits the selected neighborhood with readable labels", async (t) => {
  const hub = "party:demo-lender";
  const page = await openRelationships(t, 1280, 640, 0, "", (network) => {
    const [edge] = network.edges;
    if (!edge) throw Error("Missing fixture edge");
    const leaves = ["party:demo-client", "party:demo-lead", "party:demo-build", "party:demo-therapy"];
    return {
      ...network,
      edges: [
        ...leaves.map((from, index) => ({ ...edge, id: `demo-hub-${index}`, from, to: hub, via: null })),
        { ...edge, id: "demo-neighbor-link", from: "party:demo-client", to: "party:demo-lead", via: null },
      ],
      referrals: [],
      suggestions: [],
    };
  });
  const map = page.locator('#networkCanvas svg[data-layout="layered"]');
  await map.locator(`[data-node="${hub}"] > .rel-node-card`).click();
  const near = page.locator(".rel-pan-space .is-near > .rel-node-card");
  await near.first().waitFor();
  const cards = await near.evaluateAll((nodes) => {
    const frame = document.getElementById("networkCanvas")?.getBoundingClientRect();
    if (!frame) throw Error("Missing canvas");
    return nodes.map((node) => {
      const { left, right, top, bottom, width } = node.getBoundingClientRect();
      return {
        left: left - frame.left,
        right: frame.right - right,
        top: top - frame.top,
        bottom: frame.bottom - bottom,
        scale: width / Number(node.getAttribute("width")),
      };
    });
  });
  assert.equal(cards.length, 5);
  assert.ok(
    cards.every(({ left, right, top, bottom, scale }) => Math.min(left, right, top, bottom) >= 8 && scale >= 0.899),
    JSON.stringify(cards),
  );
  assert.ok(Math.abs(Math.min(...cards.map(({ left }) => left)) - Math.min(...cards.map(({ right }) => right))) <= 2);
});

test("the selected card stays visible when the closed pane opens and the map starts to pan", async (t) => {
  const page = await openRelationships(t, 1440, 900, 0);
  const pane = page.locator("#networkPaneToggle");
  if ((await pane.getAttribute("aria-expanded")) === "true") await pane.click();
  assert.equal(await pane.getAttribute("aria-expanded"), "false");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const canvas = page.locator("#networkCanvas");
  const pan = await canvas.evaluateHandle((canvas) => {
    const start = { x: canvas.scrollLeft, y: canvas.scrollTop };
    const finished = new Promise<{
      animations: number;
      framedAtClick: boolean;
      layouts: string[];
      scrolled: boolean;
      obscured: { card: DOMRect | undefined; frame: DOMRect; elapsed: number }[];
    }>((resolve) => {
      canvas.addEventListener(
        "click",
        () => {
          const obscured: { card: DOMRect | undefined; frame: DOMRect; elapsed: number }[] = [];
          const layouts = new Set<string>();
          const animations = new Set<Animation>();
          const begin = performance.now();
          const framedAtClick = Boolean(canvas.querySelector(".rel-pan-space"));
          const sample = () => {
            const card = canvas.querySelector(".is-selected > .rel-node-card")?.getBoundingClientRect();
            const frame = canvas.getBoundingClientRect();
            if (
              !card ||
              card.left >= frame.right ||
              card.right <= frame.left ||
              card.top >= frame.bottom ||
              card.bottom <= frame.top
            )
              obscured.push({ card: card?.toJSON(), frame: frame.toJSON(), elapsed: performance.now() - begin });
            layouts.add(canvas.querySelector("svg")?.dataset.layout ?? "");
            for (const animation of canvas.querySelector(".rel-pan-space")?.getAnimations() ?? [])
              animations.add(animation);
            if (performance.now() - begin < 300 || canvas.querySelector(".rel-pan-space")?.getAnimations().length)
              requestAnimationFrame(sample);
            else
              resolve({
                animations: animations.size,
                framedAtClick,
                layouts: [...layouts],
                scrolled: canvas.scrollLeft !== start.x || canvas.scrollTop !== start.y,
                obscured,
              });
          };
          sample();
        },
        { once: true },
      );
    });
    return { finished };
  });
  const map = canvas.locator('svg[data-layout="layered"]');
  await map.locator('[data-node="party:demo-lead"] > .rel-node-card').click();
  await map.locator('[data-node="party:demo-lead"].is-selected').waitFor();
  const observation = await pan.evaluate(({ finished }) => finished);
  assert.equal(await pane.getAttribute("aria-expanded"), "true");
  assert.deepEqual(observation.layouts, ["layered"]);
  assert.equal(observation.framedAtClick, true);
  assert.equal(observation.animations, 1);
  assert.ok(observation.scrolled && observation.obscured.length === 0, JSON.stringify(observation));
  const fontSize = await map.locator(".is-selected .rel-node-name").evaluate((name) => {
    const transform = name.closest("foreignObject")?.getScreenCTM();
    if (!transform) throw Error("Expected a visible record name");
    return parseFloat(getComputedStyle(name).fontSize) * transform.a;
  });
  assert.ok(fontSize >= 11.5, `selected record name renders at ${fontSize}px`);
});

test("the desktop zoom track matches the owner control", async (t) => {
  const page = await openRelationships(t, 1440, 900, 0);
  const track = (id: string) =>
    page.locator(`#appToolsSlot #${id}`).evaluate((node) => {
      const { backgroundColor, borderRadius } = getComputedStyle(node);
      return { backgroundColor, borderRadius, height: node.getBoundingClientRect().height };
    });
  const [zoom, owner] = await Promise.all([track("networkZoom"), track("networkOwner")]);
  assert.equal(zoom.backgroundColor, owner.backgroundColor);
  assert.equal(zoom.borderRadius, owner.borderRadius);
  assert.ok(Math.abs(zoom.height - owner.height) <= 0.5, JSON.stringify({ zoom, owner }));
});

for (const theme of ["light", "dark"]) {
  test(`network cards give hover feedback and retain a selection ring in ${theme} mode`, async (t) => {
    const page = await openRelationships(t, 1440, 900, 0);
    await page.locator("html").evaluate((root, theme) => root.setAttribute("data-theme", theme), theme);
    const map = page.locator('#networkCanvas svg[data-layout="layered"]');
    const node = map.locator('[data-node="party:demo-build"]');
    const card = node.locator(".rel-node-card");
    const appearance = () =>
      card.evaluate((node) => {
        const { fill, stroke, strokeWidth } = getComputedStyle(node);
        return { fill, stroke, strokeWidth };
      });
    const before = await appearance();
    await card.hover();
    const hovered = await appearance();
    assert.notEqual(hovered.stroke, before.stroke);
    assert.notEqual(hovered.fill, before.fill);
    assert.equal(hovered.strokeWidth, "1px");
    await card.click();
    await expect(map.locator('[data-node="party:demo-build"].is-selected > .rel-node-card')).toHaveCSS(
      "stroke-width",
      "1.5px",
    );
  });
}

test("Relationships stays usable on a phone", async (t) => {
  const page = await openRelationships(t, 390, 844);
  await page.screenshot({ path: `${shots}/relationships-390.png` });
  assert.equal((await pageScrolls(page)).sideways, false, "nothing scrolls sideways");
  assert.equal(
    await page.getByRole("tab", { name: "List" }).getAttribute("aria-selected"),
    "true",
    "a phone opens on List",
  );
  const first = await page.locator("#networkNodes [data-node]").first().boundingBox();
  assert.ok(first && first.y <= 300, `the list starts on the first screen, at ${first?.y}px`);
  assert.ok(first && first.height >= 44, "rows are full touch targets");
  const listed = await groups(page);
  assert.equal(listed.flatMap((group) => group.rows).length, 255, "the list holds every record");
  for (const group of listed)
    assert.equal(group.heading.match(/\d+$/)?.[0], String(group.rows.length), `${group.heading} counts its rows`);
  const small = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("#appTopbar button, #appToolsSlot button, #appTabsSlot button")]
      .filter((node) => node.getClientRects().length)
      .map((node) => [node.id || node.textContent?.trim(), node.getBoundingClientRect().height] as const)
      .filter(([, h]) => h < 44),
  );
  assert.deepEqual(small, [], "every header, band and view control is a 44px touch target");
  const [views, filter] = await Promise.all([
    page.getByRole("tablist", { name: "Relationship views" }).boundingBox(),
    page.locator("#networkFilter").boundingBox(),
  ]);
  assert.ok(
    views && filter && views.y + views.height <= filter.y + 1,
    "the views sit above Owner and Filter, as on Deals",
  );
  await page.locator('#networkNodes [data-node="party:demo-lender"]').click();
  const sheet = page.locator("dialog#networkDetail[open]");
  await sheet.waitFor();
  const box = await sheet.boundingBox();
  assert.equal(box?.width, 390, "the record opens in a full-width bottom sheet");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.locator("#networkDetailClose").click();
  await sheet.waitFor({ state: "detached" });
  for (const name of ["Network", "Deal Teams"]) {
    await page.getByRole("tab", { name }).click();
    const canvas = page.locator("#networkCanvas");
    await canvas.locator(".rel-node").first().waitFor();
    const zoom = page.getByRole("group", { name: "Zoom" });
    assert.ok(await zoom.isVisible(), `zoom shows on ${name}`);
    for (const control of ["Zoom out", "Fit", "Zoom in"]) {
      const target = await zoom.getByRole("button", { name: control, exact: true }).boundingBox();
      assert.ok(target && target.width >= 44 && target.height >= 44, `${control} is a 44px target`);
    }
    const [controls, drawing] = await Promise.all([zoom.boundingBox(), canvas.boundingBox()]);
    assert.ok(controls && drawing);
    assert.ok(controls.x >= 0 && controls.x + controls.width <= 390, "zoom sits whole on screen");
    assert.ok(controls.y + controls.height <= drawing.y + 0.5, "zoom sits above the map, over no card");
    await zoom.getByRole("button", { name: "Zoom in" }).click();
    assert.match((await page.locator("#networkScene").getAttribute("transform")) ?? "", /scale\(1\.2\)/);
    await zoom.getByRole("button", { name: "Fit" }).click();
    await canvas.locator('svg[data-fitted="true"]').waitFor();
    assert.equal((await pageScrolls(page)).sideways, false, "the phone map never scrolls sideways");
  }
});

test("the keyboard moves through the views and rows without the map", async (t) => {
  const page = await openRelationships(t, 1440, 900, 0);
  const map = page.getByRole("tab", { name: "Network" });
  await map.focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(new URL(page.url()).searchParams.get("view"), "teams");
  await page.keyboard.press("ArrowRight");
  assert.equal(await page.getByRole("tab", { name: "List" }).evaluate((tab) => tab === document.activeElement), true);
  assert.equal(new URL(page.url()).searchParams.get("view"), "list");
  const rows = page.locator("#networkNodes [data-node]");
  await rows.first().focus();
  await page.keyboard.press("Tab");
  assert.equal(await rows.nth(1).evaluate((row) => row === document.activeElement), true, "Tab moves to the next row");
  await page.keyboard.press("Enter");
  assert.equal(
    await page.locator("#relationshipTitle").textContent(),
    await rows.nth(1).locator(".rel-row-name").textContent(),
  );
});

test("vendor cards on the map read as their type and city; clients stay Client", async (t) => {
  const page = await openRelationships(t, 1440, 900, 0, "", (network) => {
    network.nodes = network.nodes.map((node) =>
      node.id === "party:demo-lender" ? { ...node, vendor_type: "Lender", city: "Demo City" } : node,
    );
    return network;
  });
  const meta = (id: string) => page.locator(`#networkCanvas [data-node="${id}"] .rel-node-meta`).textContent();
  await page.locator('#networkCanvas [data-node="party:demo-lender"]').waitFor();
  assert.equal(await meta("party:demo-lender"), "Lender · Demo City");
  assert.equal(await meta("party:demo-build"), "Vendor · Demo Coast", "a vendor without a type keeps the kind");
  assert.equal(await meta("party:demo-client"), "Client · Demo Coast");
  assert.match(
    (await page.locator('#networkCanvas [data-node="party:demo-lender"]').getAttribute("aria-label")) ?? "",
    /, Lender · Demo City$/,
  );
  await page.locator("#networkZoomIn").click();
  const lender = page.locator('#networkCanvas [data-node="party:demo-lender"]');
  await lender.click();
  await page.locator("#networkDetail").waitFor();
  assert.equal(await page.locator("#networkDetail .v2-pane-eyebrow").textContent(), "Lender");
  await page.waitForFunction(() => {
    const canvas = document.getElementById("networkCanvas");
    const selected = canvas?.querySelector('svg[data-layout="layered"] [data-node="party:demo-lender"].is-selected');
    if (!canvas || !selected) return false;
    const frame = canvas.getBoundingClientRect();
    const near = [...canvas.querySelectorAll(".is-near > .rel-node-card, .rel-edge.is-active")].map((node) =>
      node.getBoundingClientRect(),
    );
    const left = Math.min(...near.map((box) => box.left));
    const right = Math.max(...near.map((box) => box.right));
    return (
      Math.abs((left + right - frame.left - frame.right) / 2) <= 1 &&
      left >= frame.left &&
      right <= frame.right &&
      near.every((box) => box.top >= frame.top && box.bottom <= frame.bottom)
    );
  });
});

test("selecting a record whose arrowhead merged still highlights its own arrowhead", async (t) => {
  const page = await openRelationships(t, 1440, 900, 0, "", (network) => {
    const [template] = network.edges;
    if (!template) throw Error("the fixture has no edges");
    network.edges = [
      ...network.edges,
      { ...template, id: "demo-merged-arrow-1", from: "party:demo-build", to: "party:demo-lead", kind: "referred" },
      {
        ...template,
        id: "demo-merged-arrow-2",
        from: "party:demo-build",
        to: "party:demo-lead",
        kind: "can_introduce",
      },
      { ...template, id: "demo-merged-arrow-3", from: "party:demo-build", to: "party:demo-lead", kind: "introduced" },
    ];
    return network;
  });
  await page.locator('#networkCanvas [data-node="party:demo-build"]').waitFor();
  await page.locator('#networkCanvas [data-node="party:demo-build"]').click();
  await page.locator('#networkCanvas [data-node="party:demo-build"].is-selected').waitFor();
  await page.waitForFunction(() =>
    [...document.querySelectorAll<SVGPathElement>("#networkCanvas path.rel-edge.is-active")].some(
      (path) => path.dataset.edge !== "introducer" && !path.hasAttribute("marker-end"),
    ),
  );
  const marker = await page.evaluate(() => {
    const actives = [...document.querySelectorAll<SVGPathElement>("#networkCanvas path.rel-edge.is-active")];
    const merged = actives.find((path) => path.dataset.edge !== "introducer" && !path.hasAttribute("marker-end"));
    const intro = document.querySelector<SVGPathElement>(
      '#networkCanvas path.rel-edge.is-active[data-edge="introducer"]',
    );
    return {
      activeCount: actives.length,
      found: Boolean(merged),
      activeMarker: merged ? getComputedStyle(merged).getPropertyValue("marker-end") : "",
      introMarker: intro ? getComputedStyle(intro).getPropertyValue("marker-end") : "none",
      referralWidths: actives
        .filter((path) => path.dataset.edge === "referred")
        .map((path) => getComputedStyle(path).strokeWidth),
      otherWidths: actives
        .filter((path) => path.dataset.edge !== "referred" && path.dataset.edge !== "introducer")
        .map((path) => getComputedStyle(path).strokeWidth),
    };
  });
  assert.match(
    marker.activeMarker,
    /relationshipArrowActive/,
    `selected merged link restores active arrowhead (${JSON.stringify(marker)})`,
  );
  assert.equal(marker.introMarker, "none", "introducer link stays without an arrowhead");
  assert.ok(marker.referralWidths.length > 0 && marker.referralWidths.every((width) => width === "3px"));
  assert.ok(marker.otherWidths.length > 0 && marker.otherWidths.every((width) => width === "2px"));
});

test("an introducer path leaves the card at a side and keeps its tooltip", async (t) => {
  const via = "party:demo-build";
  const page = await openRelationships(t, 1440, 900, 0, "", (network) => ({
    ...network,
    edges: network.edges.map((edge) => (edge.id === "demo-client-referral" ? { ...edge, via } : edge)),
  }));
  const path = page.locator('svg[data-layout="layered"] path[data-edge="introducer"]');
  await path.first().waitFor();
  const dots = page.locator('svg[data-layout="layered"] circle.rel-edge-junction[r="2.5"]');
  assert.equal(await dots.count(), await path.count());
  await path.waitFor();
  const start = await path.evaluate((node, via) => {
    if (!(node instanceof SVGPathElement)) throw Error("The map needs an introducer path");
    const card = node.ownerSVGElement?.querySelector(`[data-node="${via}"]`);
    const rect = card?.querySelector(".rel-node-card");
    if (!(card instanceof SVGGElement) || !(rect instanceof SVGRectElement)) {
      throw Error("The map needs an introducer path and card");
    }
    const matrix = card.transform.baseVal.getItem(0).matrix;
    const { x, y } = node.getPointAtLength(0);
    const dx = x - matrix.e;
    const dy = y - matrix.f;
    return Math.min(dx, dy, Math.abs(rect.width.baseVal.value + 1 - dx), Math.abs(rect.height.baseVal.value + 1 - dy));
  }, via);
  assert.ok(start >= 0 && start <= 1, `the link starts on a card edge: ${start}`);
  assert.equal(await path.locator("title").textContent(), "Introducer");
});
