import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Page } from "playwright";
import { relationshipNetworkFixture } from "../src/ui/js/relationship-network-fixture.ts";
import { animationsSettled, chromium } from "./browser-harness.ts";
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

function outboundNetwork(network: Network) {
  const centre = "party:demo-lender";
  const [offer] = network.edges;
  if (!offer) throw Error("Missing introduction fixture");
  const won = network.nodes.find((entry) => entry.id === "deal:demo-won");
  if (!won) throw Error("Missing won deal fixture");
  // relationship-network-fixture.js omits outcome, which shared/relationships.ts carries on deal nodes.
  (won as { outcome?: string }).outcome = "won";
  network.edges = [
    offer,
    { ...offer, id: "demo-to-deal", from: centre, to: "deal:demo-won", kind: "referred" },
    { ...offer, id: "demo-to-open-deal", from: centre, to: "deal:demo-open", kind: "referred" },
    ...["party:demo-client", "party:demo-build"].map((to) => ({
      ...offer,
      id: `demo-to-${to}`,
      from: centre,
      to,
      kind: "works_with",
    })),
    ...[
      { from: "party:demo-lead", to: "party:demo-therapy" },
      { from: "party:demo-client", to: "party:demo-coded" },
      { from: "party:demo-build", to: "party:demo-tagged" },
    ].map(({ from, to }) => ({
      ...offer,
      id: `demo-from-${from}`,
      from,
      to,
      kind: "works_with",
    })),
  ];
  return network;
}

async function openRelationships(
  t: TestContext,
  width: number,
  height: number,
  more = 240,
  view = "",
  shape = (network: Network) => network,
  centre = view ? "" : "party:demo-client",
  theme?: "light" | "dark",
) {
  const server = await ownedServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce", hasTouch: width <= 760 });
  if (theme) {
    await page.addInitScript((theme) => {
      localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme }));
    }, theme);
  }
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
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
  await page.goto(
    `${server.url}/relationships?mode=live&earlier=1${view ? `&view=${view}` : ""}${centre ? `&node=${encodeURIComponent(centre)}` : ""}`,
  );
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

function networkWithVendorTypes(network: Network) {
  const types = new Map([
    ["party:demo-lender", "Lender"],
    ["party:demo-build", "Contractor"],
  ]);
  return { ...network, nodes: network.nodes.map((node) => ({ ...node, vendor_type: types.get(node.id) })) };
}

for (const [width, height] of [
  [390, 844],
  [1280, 800],
  [1440, 900],
] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`Network categories open and return at ${width}x${height} in ${theme}`, async (t) => {
      const page = await openRelationships(t, width, height, 0, "", networkWithVendorTypes, "", theme);
      const tab = (name: string) => page.getByRole("tab", { name, exact: true });
      const panel = page.getByRole("tabpanel", { name: "Network" });
      const button = (name: string | RegExp) => panel.getByRole("button", { name });
      const clients = button(/^Clients 5$/);
      const lenders = button(/^Lenders 1$/);
      const allCategories = button("All categories");
      const lens = panel.locator(".rel-lens-focus");
      const detail = page.locator("#networkDetail");
      async function expectFit() {
        assert.equal((await pageScrolls(page)).sideways, false);
        assert.deepEqual(
          await panel.evaluate((p) =>
            [p, ...p.querySelectorAll("#networkCanvas, ul")]
              .filter((node) => node.checkVisibility() && node.scrollWidth > node.clientWidth)
              .map((node) => node.id || node.className),
          ),
          [],
        );
      }

      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(clients).toBeVisible({ timeout: 2000 });
      await expect(lenders).toBeVisible();
      await expect(button(/^Contractors 1$/)).toBeVisible();
      await expect(button(/^Deals 3$/)).toBeVisible();
      await expect(button(/^Contacts 2$/)).toBeVisible();
      await expect(lens).toHaveCount(0);
      await expect(detail).toBeHidden();
      assert.equal(new URL(page.url()).searchParams.has("node"), false);
      await expectFit();
      if (width === 390) assert.ok(await lenders.evaluate((tile) => tile.getBoundingClientRect().height >= 44));

      await clients.click();
      await expect(panel.getByRole("heading", { name: "Clients" })).toBeVisible();
      await expect(button(/Demo Healthcare Lending/)).toHaveCount(0);
      const dental = button(/Demo Coastal Dental.*Client · Demo Coast.*4 connections/);
      await expect(dental).toBeVisible();
      await page.locator("#networkFilter").click();
      await page.locator("#networkSearch").fill("Demo Therapy");
      await expect(dental).toHaveCount(0);
      await expect(button(/Demo Therapy Group/)).toBeVisible();
      await page.locator("#networkReset").click();
      await page.keyboard.press("Escape");
      await expectFit();
      if (width === 390) {
        for (const control of [allCategories, dental]) {
          const box = await control.boundingBox();
          assert.ok(box && box.width >= 44 && box.height >= 44);
        }
      }

      await dental.click();
      await expect(lens).toContainText("Demo Coastal Dental");
      await expect(page.locator("#networkCentreName")).toHaveText("Demo Coastal Dental");
      assert.equal(new URL(page.url()).searchParams.get("node"), "party:demo-client");
      if (width > 390) await expect(detail).toContainText("Demo Coastal Dental");
      await expectFit();
      await allCategories.click();
      await expect(clients).toBeVisible();
      await expect(lens).toHaveCount(0);
      await expect(detail).toBeHidden();
      assert.equal(new URL(page.url()).searchParams.has("node"), false);

      if (width === 1440) {
        await button(/^Deals 3$/).click();
        await button(/Demo Dental Relocation/).click();
        await expect(lens).toContainText("Demo Dental Relocation");
        assert.equal(new URL(page.url()).searchParams.get("node"), "deal:demo-won");
        await allCategories.click();
      }

      for (const [name, content] of [
        ["Deal Teams", ".rel-teams"],
        ["List", "#networkNodes [data-node]"],
        ["Referrals", "#networkReferrals [data-node]"],
      ] as const) {
        await tab(name).click();
        await expect(tab(name)).toHaveAttribute("aria-selected", "true");
        await expect(page.locator(content).first()).toBeVisible();
        assert.equal((await pageScrolls(page)).sideways, false);
      }
      await tab("Network").click();
      await expect(lenders).toBeVisible();
      const url = new URL(page.url());
      url.searchParams.set("node", "party:demo-lender");
      await page.goto(url.href);
      await expect(lens).toContainText("Demo Healthcare Lending");
      await expect(detail).toContainText("Demo Healthcare Lending");
      await expect(clients).toHaveCount(0);
      await expectFit();
    });
  }
}

test("Tapping a scrolled category row brings the focused card and All categories into view at 390x844", async (t) => {
  const page = await openRelationships(
    t,
    390,
    844,
    26,
    "",
    (network) => {
      const extra = network.nodes.filter((node) => node.id.startsWith("party:demo-many-"));
      const vendors = new Map(extra.slice(-6).map((node, i) => [node.id, `Demo vendor type ${i + 1}`]));
      network.nodes = network.nodes.map((node) => {
        if (!extra.includes(node)) return node;
        const vendor_type = vendors.get(node.id);
        return vendor_type ? { ...node, kind: "vendor", vendor_type } : { ...node, kind: "client" };
      });
      const [edge] = network.edges;
      if (!edge) throw Error("Missing relationship fixture");
      network.edges.push(
        ...extra.slice(0, 20).flatMap(({ id: to }) =>
          Array.from(vendors.keys(), (from) => ({
            ...edge,
            id: `${from}-introduced-${to}`,
            from,
            to,
            kind: "introduced",
          })),
        ),
      );
      return network;
    },
    "",
  );
  const clients = page.getByRole("button", { name: "Clients 25" });
  const allCategories = page.getByRole("button", { name: "All categories" });
  const row = page.getByRole("button", { name: /Demo Practice 019.*6 connections/ });
  await clients.tap();
  await row.evaluate((button) => button.scrollIntoView({ block: "center", behavior: "instant" }));
  const listScroll = await page.evaluate(() => scrollY);
  assert.ok(listScroll > 300, `the category list scrolled down the page: ${listScroll}px`);
  await row.tap();

  const card = page.locator(".rel-lens-focus");
  await expect(card).toContainText("Demo Practice 019");
  await animationsSettled(page);
  await expect(allCategories).toBeInViewport({ ratio: 1 });
  await expect(card).toBeInViewport({ ratio: 1 });
  await expect(card).toBeFocused();
  assert.ok(
    await card.evaluate((button) => {
      const { x, y, width, height } = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }),
    "the focused card is above the phone navigation",
  );

  await page.evaluate(() => window.scrollTo({ top: 160, behavior: "instant" }));
  assert.ok(await page.evaluate(() => scrollY > 0));
  await expect(allCategories).toBeInViewport({ ratio: 1 });
  await allCategories.tap();
  await expect(clients).toBeInViewport({ ratio: 1 });
  assert.equal(await page.evaluate(() => scrollY), 0);
});

test("Pivoting from a deal to its referring lender keeps a breadcrumb back to the deal", async (t) => {
  const page = await openRelationships(t, 390, 844, 0, "", networkWithVendorTypes, "");
  const map = page.getByRole("tabpanel", { name: "Network" });
  const card = map.locator(".rel-lens-focus");
  await map.getByRole("button", { name: "Deals 3" }).tap();
  await map.getByRole("button", { name: /Demo Dental Relocation/ }).tap();
  await expect(card).toContainText("Demo Dental Relocation");
  await map.getByRole("button", { name: "Demo Healthcare Lending, Lender · Demo Coast, Referred" }).tap();
  await expect(card).toContainText("Demo Healthcare Lending");
  await expect(map.locator('.rel-lens-grid [data-node="deal:demo-won"]')).toHaveCount(0);

  const trail = map.getByRole("navigation", { name: "Trail" });
  await expect(trail.getByRole("button")).toHaveText(["Demo Dental Relocation", "Demo Healthcare Lending"]);
  await trail.getByRole("button", { name: "Demo Dental Relocation" }).tap();
  await expect(card).toContainText("Demo Dental Relocation");
  assert.equal(new URL(page.url()).searchParams.get("node"), "deal:demo-won");
});

test("Warm paths display all three routes to the same record", async (t) => {
  const centre = "party:demo-lender";
  const target = "party:demo-therapy";
  const page = await openRelationships(
    t,
    1440,
    900,
    0,
    "",
    (network) => {
      const graph = outboundNetwork(network);
      const [edge] = graph.edges;
      if (!edge) throw Error("Missing relationship fixture");
      graph.edges.push(
        ...["party:demo-client", "party:demo-build"].map((from) => ({
          ...edge,
          id: `demo-to-therapy-${from}`,
          from,
          to: target,
          kind: "works_with",
        })),
      );
      return graph;
    },
    centre,
  );
  const path = page.locator(".rel-path").filter({ has: page.locator(`button[data-node="${target}"]`) });
  await expect(path.locator(".rel-path-tag")).toHaveText("Via 1 contact · 3 paths");
});

for (const [width, height] of [
  [1280, 640],
  [1440, 900],
] as const)
  test(`Relationships fits one screen at ${width}x${height} and each view scrolls inside itself`, async (t) => {
    const page = await openRelationships(t, width, height, 240, "", outboundNetwork, "party:demo-lender");
    const lens = page.locator("#networkCanvas .rel-lens");
    await expect(lens).toBeVisible();
    const outgoing = lens.locator("[data-side=out]");
    await expect(outgoing.locator(".rel-node")).toHaveCount(3);
    await expect(lens.locator("[data-side=in]")).toHaveCount(0);
    await expect(lens.locator(".rel-lens-focus")).toContainText("1 open deal");
    await expect(page.locator("#relationshipConnections")).toHaveText("Connections 5");
    await expect(outgoing.getByText("Introduction on offer", { exact: true })).toBeVisible();
    if (width === 1280) {
      const list = await outgoing.locator(".rel-lens-list").evaluate((node) => ({
        viewport: node.clientHeight,
        content: node.scrollHeight,
      }));
      assert.ok(list.content <= list.viewport, `all three outbound cards fit: ${JSON.stringify(list)}`);
    } else {
      const gaps = await lens.evaluate((node) => {
        const bounds = (selector: string) => {
          const element = node.querySelector(selector);
          if (!element) throw Error(`Missing ${selector}`);
          return element.getBoundingClientRect();
        };
        const lens = node.getBoundingClientRect();
        return {
          heading: bounds("[data-side=out] .rel-node").top - bounds("#lensOut").bottom,
          above: bounds(".rel-lens-grid").top - lens.top,
          below: lens.bottom - bounds(".rel-paths").bottom,
        };
      });
      assert.ok(gaps.heading <= 8, `heading gap: ${gaps.heading}px`);
      assert.ok(
        Math.abs(gaps.above - gaps.below) <= 1,
        `the lens sits centred in a tall canvas: ${JSON.stringify(gaps)}`,
      );
      await expect(lens.locator(".rel-lens-focus")).not.toContainText(/\bconnections?\b/);
    }
    assert.equal(
      await page
        .locator("#networkCanvas svg[data-layout], #networkZoom, #networkLegend [data-edge=introducer]")
        .count(),
      0,
    );
    const size = await lens
      .locator(".rel-card-name")
      .first()
      .evaluate((name) => parseFloat(getComputedStyle(name).fontSize));
    assert.ok(size >= 14, `card names render at ${size}px`);
    assert.deepEqual(await pageScrolls(page), { down: false, sideways: false });
    const well = await page.locator(".rel-map").boundingBox();
    assert.ok(well && well.y <= 112 && well.y + well.height <= height);
    assert.ok((await bottom(page, "#networkLegend")) <= height);
    const closeBefore = await page.locator("#networkDetailClose").boundingBox();
    const card = lens.locator(".rel-node").first();
    const id = await card.getAttribute("data-node");
    await card.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    assert.equal(
      await card.evaluate((el) => getComputedStyle(el).outlineOffset),
      "-2px",
      "map card focus ring stays inset so it never cuts through incoming arrowheads",
    );
    await card.click();
    await expect(lens.locator(".rel-lens-focus")).toHaveAttribute("data-node", id ?? "");
    await expect(lens.locator(".rel-crumb")).toHaveCount(2);
    await expect(page.locator("#networkDetailOpen")).toBeHidden();
    const closeAfter = await page.locator("#networkDetailClose").boundingBox();
    assert.ok(
      closeBefore && closeAfter && Math.abs(closeAfter.x + closeAfter.width - (closeBefore.x + closeBefore.width)) <= 1,
      `close button stays pinned to the trailing edge when Open is hidden: ${JSON.stringify({ closeBefore, closeAfter })}`,
    );
    assert.equal((await page.locator("#networkPaneHost").boundingBox())?.width, 400);
    assert.deepEqual(
      await lens.locator(".rel-card").evaluateAll((cards) => {
        const frame = document.getElementById("networkCanvas")?.getBoundingClientRect();
        if (!frame) throw Error("Missing canvas");
        return cards
          .filter((node) => {
            const box = node.getBoundingClientRect();
            return box.left < frame.left || box.right > frame.right || box.top < frame.top || box.bottom > frame.bottom;
          })
          .map((node) => node.getAttribute("data-node"));
      }),
      [],
    );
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

test("Network maps a chosen connected record and still opens isolated records", async (t) => {
  const page = await openRelationships(t, 1440, 900, 1_000);
  const canvas = page.locator("#networkCanvas");
  const centre = canvas.locator(".rel-lens-focus");
  const summary = page.locator("#networkSummary");
  const isolated = "party:demo-coded";
  await expect(centre).toHaveAttribute("data-node", "party:demo-client");
  await expect(canvas.locator('[data-side="in"] .rel-node')).toHaveAttribute("data-node", "party:demo-build");
  await expect(canvas.locator('[data-side="out"] .rel-node')).toHaveAttribute("data-node", "party:demo-lead");
  await expect(canvas.locator(".rel-path")).toContainText("Demo Healthcare Lending");
  assert.equal(await canvas.locator("path.rel-edge").count(), 2);
  assert.equal(await summary.textContent(), "4 connected records · 3 relationships");
  const listed = (await groups(page)).flatMap((group) => {
    const counts = group.rows.map((row) => row.connections);
    assert.deepEqual(
      counts,
      [...counts].sort((a, b) => b - a),
      group.heading,
    );
    return group.rows;
  });
  assert.equal(listed.find((row) => row.connections === 4)?.id, "party:demo-client");
  assert.equal(listed.find((row) => row.id === isolated)?.connections, 0);
  await page.locator("#listTab").click();
  const opener = page.locator(`#networkNodes [data-node="${isolated}"]`);
  await opener.focus();
  await page.keyboard.press("Enter");
  assert.match((await page.locator("#networkDetail").textContent()) ?? "", /No connections recorded/);
  await page.keyboard.press("Escape");
  await page.locator("#networkDetail").waitFor({ state: "detached" });
  assert.equal(await opener.evaluate((row) => row === document.activeElement), true);
  await page.locator("#mapTab").click();
  await expect(centre).toHaveAttribute("data-node", isolated);
  await expect(canvas.locator(".rel-node")).toHaveCount(0);
  await expect(page.locator("#networkCentreName")).toHaveText("Demo Coded Dental");
  await page.locator("#networkFilter").click();
  await page.locator("#networkSearch").fill("Demo Practice 00");
  await expect(canvas.locator("path.rel-edge")).toHaveCount(0);
  await expect(canvas.locator(".rel-lens-focus")).toHaveCount(0);
  await expect(canvas.getByRole("button", { name: /^Contacts / })).toBeVisible();
  await expect(page.locator("#networkCentreName")).toHaveText("Choose a record");
});

test("pivot keeps a breadcrumb and every wire stays between columns", async (t) => {
  const page = await openRelationships(t, 1280, 640);
  const lens = page.locator(".rel-lens");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.locator("html").evaluate((root) => root.setAttribute("data-motion", "full"));
  const demoLead = lens.locator(".rel-node").nth(1);
  await expect(demoLead).toHaveAttribute("data-node", "party:demo-lead");
  const animation = await lens.evaluateHandle((lens) => ({
    started: new Promise<{ duration: number; transform: string; sideOpacity: number[] }>((resolve) => {
      lens.parentElement?.addEventListener(
        "click",
        () => {
          const effect = document.querySelector(".rel-lens-focus")?.getAnimations()[0]?.effect;
          const first = effect instanceof KeyframeEffect ? effect.getKeyframes()[0] : undefined;
          const sideOpacity = [...document.querySelectorAll(".rel-lens-side")].map((side) => {
            const effect = side.getAnimations()[0]?.effect;
            return effect instanceof KeyframeEffect ? Number(effect.getKeyframes()[0]?.opacity) : NaN;
          });
          resolve({ duration: Number(effect?.getTiming().duration), transform: String(first?.transform), sideOpacity });
        },
        { once: true },
      );
    }),
  }));
  await demoLead.click();
  const { duration, translate, sideOpacity } = await animation.evaluate(async ({ started }) => {
    const { duration, transform, sideOpacity } = await started;
    const { m41, m42 } = new DOMMatrix(transform);
    return { duration, translate: [m41, m42], sideOpacity };
  });
  assert.equal(duration, 220);
  assert.ok(
    translate.every((delta) => Math.abs(delta) <= 24),
    `first focus translation: ${translate}`,
  );
  assert.equal(sideOpacity.length, 1);
  await expect(lens.locator("[data-side=out]")).toHaveCount(0);
  assert.ok(
    sideOpacity.every((opacity) => opacity >= 0.4),
    `first side opacity: ${sideOpacity}`,
  );
  await expect(lens.locator(".rel-lens-focus")).toHaveAttribute("data-node", "party:demo-lead");
  const left = lens.locator('[data-side=in] [data-node="party:demo-lender"]');
  await left.click();
  await expect(lens.locator(".rel-crumb")).toHaveCount(3);
  await lens.locator(".rel-crumb").first().click();
  await expect(lens.locator(".rel-crumb")).toHaveCount(0);
  await expect(lens.locator(".rel-lens-focus")).toBeFocused();

  await lens.locator(".rel-lens-focus").press("ArrowRight");
  await expect(lens.locator("[data-side=out] .rel-node").first()).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(lens.locator(".rel-lens-focus")).toBeFocused();
  await lens.locator(".rel-lens-focus").press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(lens.locator(".rel-lens-focus")).toHaveAttribute("data-node", "party:demo-lead");
  const wires = lens.locator(".rel-lens-wires");
  await expect(wires.locator(".rel-edge")).toHaveCount(2);
  await animationsSettled(page);
  const geometry = await wires.evaluate((svg) => {
    const frame = svg.getBoundingClientRect();
    const column = svg.parentElement?.querySelector("[data-side=in]")?.getBoundingClientRect();
    const focus = svg.parentElement?.querySelector(".rel-lens-focus")?.getBoundingClientRect();
    const paths = [...svg.querySelectorAll<SVGPathElement>("path.rel-edge")];
    if (!column || !focus) throw Error("Missing lens columns");
    const start = focus.left - frame.left;
    const end = column.right - frame.left;
    const inGutter = (x: number) => x <= start + 1 && x >= end - 16;
    const yAt = (path: SVGPathElement, x: number) => {
      let low = 0,
        high = path.getTotalLength();
      for (let i = 0; i < 16; i++) {
        const middle = (low + high) / 2;
        if (path.getPointAtLength(middle).x > x) low = middle;
        else high = middle;
      }
      return path.getPointAtLength((low + high) / 2).y;
    };
    const [first, second] = paths;
    if (!first || !second) throw Error("Expected two wires fanned from the focus card");
    const order = Math.sign(yAt(first, end) - yAt(second, end));
    return {
      inGutter: paths.every(
        (path) => inGutter(path.getPointAtLength(0).x) && inGutter(path.getPointAtLength(path.getTotalLength()).x),
      ),
      ordered:
        order !== 0 &&
        Array.from({ length: 25 }, (_, i) => end + ((start - end) * i) / 26).every(
          (x) => Math.sign(yAt(first, x) - yAt(second, x)) === order,
        ),
    };
  });
  assert.deepEqual(geometry, { inGutter: true, ordered: true });
  await expect(wires.locator('.rel-edge.is-active[data-edge-from="party:demo-client"]')).toHaveCount(1);
});

test("Show N more expands one side and scrolls inside it", async (t) => {
  const page = await openRelationships(t, 1280, 640, 12, "", (network) => {
    const [template] = network.edges;
    if (!template) throw Error("Missing fixture edge");
    network.edges = network.nodes
      .filter((node) => node.id.startsWith("party:demo-many-"))
      .slice(0, 9)
      .map(({ id }) => ({
        ...template,
        id: `from-${id}`,
        from: id,
        to: "party:demo-client",
        kind: "introduced",
        via: null,
      }));
    network.referrals = [];
    network.suggestions = [];
    return network;
  });
  const side = page.locator('[data-side="in"]');
  const cards = side.locator(".rel-node");
  await expect(cards).toHaveCount(6);
  await side.getByRole("button", { name: "Show 3 more" }).click();
  await expect(cards).toHaveCount(9);
  await expect(cards.nth(6)).toBeFocused();
  assert.ok(
    await side
      .locator(".rel-lens-list")
      .evaluate((node) => node.scrollTop > 0 && node.scrollHeight > node.clientHeight),
  );
  assert.deepEqual(await pageScrolls(page), { down: false, sideways: false });
  await expect(page.locator('[data-side="out"] .rel-node')).toHaveCount(0);
  await expect(page.locator(".rel-lens-wires .rel-edge")).not.toHaveCount(9);
});

for (const theme of ["light", "dark"]) {
  test(`network cards give hover feedback and retain a selection ring in ${theme} mode`, async (t) => {
    const page = await openRelationships(t, 1440, 900, 0);
    await page.locator("html").evaluate((root, theme) => root.setAttribute("data-theme", theme), theme);
    const tab = page.locator("#mapTab");
    const shadow = () => tab.evaluate((node) => getComputedStyle(node).boxShadow);
    const rest = await shadow();
    await tab.hover();
    if (theme === "dark") {
      await expect.poll(shadow).toMatch(/rgba\(255, 255, 255, 0\.1\) 0px 0px 0px 99px inset/);
    } else {
      await expect.poll(shadow).not.toBe(rest);
    }
    await page.mouse.move(0, 0);
    const lens = page.locator(".rel-lens");
    const card = lens.locator('.rel-node[data-node="party:demo-build"]');
    const appearance = () =>
      card.evaluate((node) => {
        const { backgroundColor, borderTopColor } = getComputedStyle(node);
        return { backgroundColor, borderTopColor };
      });
    const before = await appearance();
    await card.hover();
    const hovered = await appearance();
    assert.notEqual(hovered.backgroundColor, before.backgroundColor);
    assert.notEqual(hovered.borderTopColor, before.borderTopColor);
    await page.getByRole("button", { name: "All categories" }).focus();
    await page.keyboard.press("Tab");
    await expect(card).toBeFocused();
    const outline = await card.evaluate((node) => {
      const style = getComputedStyle(node);
      const sample = document.createElement("span");
      sample.style.color = "var(--focus)";
      node.append(sample);
      const expected = getComputedStyle(sample).color;
      sample.remove();
      return { expected, shown: style.outlineColor, width: style.outlineWidth };
    });
    assert.deepEqual(outline, { expected: outline.expected, shown: outline.expected, width: "2px" });
    await card.click();
    const crumb = lens.locator(".rel-crumb[aria-current] .rel-crumb-name");
    await expect(crumb).toHaveText("Demo Practice Builders");
    assert.ok(await crumb.evaluate((node) => node.scrollWidth <= node.clientWidth));
    const selected = lens.locator('.rel-lens-focus[data-node="party:demo-build"]');
    await expect(selected).toHaveClass(/is-selected/);
    const accent = await selected.evaluate((node) => getComputedStyle(node).borderTopColor);
    await expect(selected).toHaveCSS("border-top-width", "1px");
    assert.ok(!(await selected.evaluate((node) => getComputedStyle(node).boxShadow)).includes(accent));
  });
}

test("Relationships List, Network and Deal Teams stay usable on a phone", async (t) => {
  const page = await openRelationships(t, 390, 844, 240, "list");
  await page.screenshot({ path: `${shots}/relationships-390.png` });
  assert.equal((await pageScrolls(page)).sideways, false, "nothing scrolls sideways");
  assert.equal(
    await page.getByRole("tab", { name: "List" }).getAttribute("aria-selected"),
    "true",
    "an explicit List link opens on List",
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
  await page.getByRole("tab", { name: "Network" }).click();
  const canvas = page.locator("#networkCanvas");
  const lens = canvas.locator(".rel-lens");
  await expect(lens).toBeVisible();
  assert.equal(await page.locator("#networkZoom").count(), 0);
  await expect(lens.locator(".rel-lens-wires")).toHaveCSS("display", "none");
  const lensColumns = await lens
    .locator(".rel-lens-grid > :is(section, div)")
    .evaluateAll((columns) => columns.map((column) => column.getBoundingClientRect().x));
  assert.ok(lensColumns.every((x) => x === lensColumns[0]));
  assert.deepEqual(
    await lens.locator("button").evaluateAll((buttons) =>
      buttons
        .filter((button) => {
          const box = button.getBoundingClientRect();
          return box.width < 44 || box.height < 44;
        })
        .map((button) => button.textContent),
    ),
    [],
  );
  await lens.locator(".rel-node").first().click();
  await expect(lens.locator(".rel-crumb")).toHaveCount(2);
  await expect(sheet).toHaveCount(0);
  await lens.locator(".rel-lens-focus").click();
  await expect(sheet).toBeVisible();
  assert.equal((await sheet.boundingBox())?.width, 390);
  await page.locator("#networkDetailClose").click();
  assert.equal(await canvas.evaluate((node) => node.scrollWidth <= node.clientWidth), true);
  await page.getByRole("tab", { name: "Deal Teams" }).click();
  const camps = await canvas
    .locator(".rel-camp")
    .evaluateAll((columns) => columns.map((column) => column.getBoundingClientRect().x));
  assert.ok(camps.length > 1 && camps.every((x) => x === camps[0]));
  assert.equal((await pageScrolls(page)).sideways, false);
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

test("vendor cards read as their type and city and clients stay Client", async (t) => {
  const page = await openRelationships(t, 1440, 900, 0, "", (network) => {
    const [offer] = network.edges;
    if (!offer) throw Error("Missing fixture edge");
    network.nodes = network.nodes.map((node) =>
      node.id === "party:demo-lender" ? { ...node, vendor_type: "Lender", city: "Demo City" } : node,
    );
    network.edges.push({
      ...offer,
      id: "demo-vendor-client",
      kind: "knows",
      from: "party:demo-client",
      to: "party:demo-lender",
    });
    return network;
  });
  const lens = page.locator(".rel-lens");
  const meta = (id: string) => lens.locator(`.rel-card[data-node="${id}"] .rel-card-meta`);
  await expect(meta("party:demo-lender")).toHaveText("Lender · Demo City");
  await expect(meta("party:demo-build")).toHaveText("Vendor · Demo Coast");
  await expect(meta("party:demo-client")).toHaveText("Client · Demo Coast");
  const lender = lens.getByRole("button", { name: /^Demo Healthcare Lending, Lender · Demo City\b/ });
  await expect(lender).toHaveCount(1);
  await lender.click();
  await expect(page.locator("#networkDetail .v2-pane-eyebrow")).toHaveText("Lender");
});

test("a direct record link opens the detail pane at 1024", async (t) => {
  const page = await openRelationships(t, 1024, 768, 0);
  await expect(page.locator(".rel-lens-focus")).toContainText("Demo Coastal Dental");
  await expect(page.locator("#relationshipTitle")).toHaveText("Demo Coastal Dental");
});

test("empty inbound side collapses, focus stays centered in its column, and warm paths stay compact", async (t) => {
  const wide = await openRelationships(t, 1440, 900, 0, "", outboundNetwork, "party:demo-lender");
  await expect(wide.locator("#networkDetail")).toBeVisible();
  const wideMetrics = await wide.locator(".rel-lens").evaluate((lens) => {
    const outSide = lens.querySelector("[data-side=out]")?.getBoundingClientRect();
    const grid = lens.querySelector(".rel-lens-grid")?.getBoundingClientRect();
    const paths = lens.querySelector(".rel-paths")?.getBoundingClientRect();
    const centre = lens.querySelector(".rel-lens-centre")?.getBoundingClientRect();
    const focus = lens.querySelector<HTMLElement>(".rel-lens-focus");
    if (!outSide || !grid || !paths || !centre || !focus) throw Error("Missing lens parts");
    const focusBox = focus.getBoundingClientRect();
    const widestChild = Math.max(...[...focus.children].map((child) => child.getBoundingClientRect().right));
    const padEnd = parseFloat(getComputedStyle(focus).paddingInlineEnd);
    return {
      pathsGap: paths.top - grid.bottom,
      outChannel: outSide.left - focusBox.right,
      leftGap: focusBox.left - grid.left,
      focusWidth: focusBox.width,
      centreWidth: centre.width,
      focusSlack: focusBox.right - widestChild,
      padEnd,
    };
  });
  assert.ok(wideMetrics.pathsGap <= 24, `warm paths gap: ${wideMetrics.pathsGap}`);
  assert.ok(wideMetrics.outChannel >= 56, `out channel at 1440: ${wideMetrics.outChannel}`);
  assert.ok(Math.abs(wideMetrics.leftGap - (wideMetrics.centreWidth - wideMetrics.focusWidth) / 2) < 1);
  if (wideMetrics.focusWidth > 200) {
    assert.ok(
      wideMetrics.focusSlack <= wideMetrics.padEnd + 1,
      `focus slack ${wideMetrics.focusSlack} <= ${wideMetrics.padEnd + 1}`,
    );
  }
  assert.ok(wideMetrics.focusWidth <= wideMetrics.centreWidth);
  await wide.keyboard.press("Escape");
  await expect(wide.locator("#networkDetail")).toHaveCount(0);
  const fullCanvasFocus = await wide.locator(".rel-lens").evaluate((lens) => {
    const centre = lens.querySelector(".rel-lens-centre")?.getBoundingClientRect();
    const focus = lens.querySelector<HTMLElement>(".rel-lens-focus");
    if (!centre || !focus) throw Error("Missing focus card");
    const focusBox = focus.getBoundingClientRect();
    const widestChild = Math.max(...[...focus.children].map((child) => child.getBoundingClientRect().right));
    const padEnd = parseFloat(getComputedStyle(focus).paddingInlineEnd);
    return { focusWidth: focusBox.width, centreWidth: centre.width, focusSlack: focusBox.right - widestChild, padEnd };
  });
  assert.ok(
    fullCanvasFocus.focusWidth < fullCanvasFocus.centreWidth,
    `focus narrower than centre: ${JSON.stringify(fullCanvasFocus)}`,
  );
  if (fullCanvasFocus.focusWidth > 200) {
    assert.ok(
      fullCanvasFocus.focusSlack <= fullCanvasFocus.padEnd + 1,
      `focus slack ${fullCanvasFocus.focusSlack} <= ${fullCanvasFocus.padEnd + 1}`,
    );
  }

  const laptop = await openRelationships(t, 1280, 640, 0, "", outboundNetwork, "party:demo-lender");
  await expect(laptop.locator("#networkDetail")).toBeVisible();
  const laptopChannels = await laptop.locator(".rel-lens-grid").evaluate((grid) => {
    const outSide = grid.querySelector("[data-side=out]")?.getBoundingClientRect();
    const focus = grid.querySelector(".rel-lens-focus")?.getBoundingClientRect();
    if (!outSide || !focus) throw Error("Missing lens columns");
    return { leftGap: focus.left - grid.getBoundingClientRect().left, outChannel: outSide.left - focus.right };
  });
  assert.ok(laptopChannels.outChannel >= 48, `out channel at 1280: ${laptopChannels.outChannel}`);
  await expect(laptop.locator(".rel-lens-grid [data-side=in]")).toHaveCount(0);
  assert.ok(laptopChannels.leftGap < laptopChannels.outChannel);
});

test("wires fan from distinct points with directional arrowheads, dots for knows, and active accent", async (t) => {
  const page = await openRelationships(t, 1280, 640, 0, "", (network) => {
    const [offer] = network.edges;
    if (!offer) throw Error("Missing fixture edge");
    network.edges.push({
      ...offer,
      id: "demo-lead-knows-build",
      from: "party:demo-lead",
      to: "party:demo-build",
      kind: "knows",
    });
    return network;
  });
  const lens = page.locator(".rel-lens");
  await lens.locator('.rel-node[data-node="party:demo-lead"]').click();
  await expect(lens.locator(".rel-lens-focus")).toHaveAttribute("data-node", "party:demo-lead");
  const wires = await lens.locator(".rel-lens-wires").evaluate((svg) => {
    const frame = svg.getBoundingClientRect();
    const focus = svg.parentElement?.querySelector(".rel-lens-focus")?.getBoundingClientRect();
    if (!focus) throw Error("Missing focus card");
    const edges = [...svg.querySelectorAll<SVGPathElement>("path.rel-edge")];
    const ends = [...svg.querySelectorAll<SVGPathElement>("path.rel-edge-end")];
    const sample = document.createElement("span");
    sample.style.color = "var(--accent)";
    document.body.append(sample);
    const accent = getComputedStyle(sample).color;
    sample.remove();
    const inboundStarts = edges
      .filter((edge) => edge.dataset.edgeTo === "party:demo-lead")
      .map((edge) => Math.round(edge.getPointAtLength(0).y * 10) / 10);
    const arrowCheck = ends
      .filter((end) => end.dataset.edgeEnd === "arrow")
      .map((end) => {
        const tipX = Number(end.getAttribute("d")?.match(/^M\s+([\d.]+)/)?.[1]);
        return Math.abs(tipX - (focus.left - frame.left));
      });
    const knowsCard = svg.parentElement?.querySelector<HTMLElement>('.rel-node[data-node="party:demo-build"]');
    const knowsEndIndex = edges.findIndex((edge) => edge.dataset.edgeTo === "party:demo-build");
    const activeEnd = ends.find((end) => end.classList.contains("is-active"));
    return {
      edgeCount: edges.length,
      endCount: ends.length,
      inboundStarts,
      arrowDeltas: arrowCheck,
      knowsDirected: knowsCard?.dataset.directed ?? null,
      knowsEndKind: knowsEndIndex >= 0 ? (ends[knowsEndIndex]?.dataset.edgeEnd ?? null) : null,
      activeFill: activeEnd ? getComputedStyle(activeEnd).fill : null,
      accent,
    };
  });
  assert.equal(wires.edgeCount, 3);
  assert.equal(wires.endCount, wires.edgeCount);
  assert.equal(new Set(wires.inboundStarts).size, 2, `distinct wire start ys: ${JSON.stringify(wires.inboundStarts)}`);
  assert.ok(wires.arrowDeltas.length === 2 && wires.arrowDeltas.every((delta) => delta <= 1));
  assert.equal(wires.knowsDirected, "false");
  assert.equal(wires.knowsEndKind, "dot");
  assert.equal(wires.activeFill, wires.accent);
});

test("trail hides at depth 1 and uses a neutral current crumb after pivoting", async (t) => {
  const page = await openRelationships(t, 1440, 900, 0);
  const lens = page.locator(".rel-lens");
  await expect(lens.locator(".rel-trail")).toHaveCount(0);
  await lens.locator('.rel-node[data-node="party:demo-lead"]').click();
  await expect(lens.locator(".rel-crumb")).toHaveCount(2);
  const crumb = await lens.locator(".rel-crumb[aria-current]").evaluate((node) => {
    const sample = document.createElement("span");
    sample.style.color = "var(--accent)";
    sample.style.borderTopColor = "var(--ring)";
    document.body.append(sample);
    const expected = {
      accent: getComputedStyle(sample).color,
      ring: getComputedStyle(sample).borderTopColor,
    };
    sample.remove();
    const style = getComputedStyle(node);
    return { boxShadow: style.boxShadow, borderTopColor: style.borderTopColor, ...expected };
  });
  assert.equal(crumb.boxShadow.includes(crumb.accent), false, `crumb shadow avoids accent: ${crumb.boxShadow}`);
  assert.equal(crumb.borderTopColor, crumb.ring);
});

test("warm paths show glyphs, count one arrow per hop, right-align the tag, hold 36px height and fit at 1280 with pane open", async (t) => {
  const page = await openRelationships(t, 1440, 900, 0, "", outboundNetwork, "party:demo-lender");
  const metrics = await page.locator(".rel-paths").evaluate((section) => {
    const rows = [...section.querySelectorAll<HTMLElement>(".rel-path")];
    return rows.map((row) => {
      const nodes = [...row.querySelectorAll<HTMLElement>(".rel-path-node")];
      const tag = row.querySelector<HTMLElement>(".rel-path-tag");
      const lastNode = nodes.at(-1);
      if (!tag || !lastNode) throw Error("Missing warm path parts");
      return {
        allGlyphs: nodes.every((node) => Boolean(node.querySelector("svg.rel-glyph"))),
        tagEnd:
          row.getBoundingClientRect().right -
          parseFloat(getComputedStyle(row).paddingRight) -
          tag.getBoundingClientRect().right,
        arrows: row.querySelectorAll(".rel-path-track > [aria-hidden='true']").length,
        hops: Number(/(\d) hops/.exec(tag.textContent ?? "")?.[1] ?? Number.NaN),
        boxed: getComputedStyle(row).borderTopWidth !== "0px" && !row.matches(".rel-path + .rel-path"),
        height: row.getBoundingClientRect().height,
        repeated: row.textContent?.includes("Demo Healthcare Lending"),
      };
    });
  });
  assert.ok(metrics.length > 0);
  for (const row of metrics) {
    assert.equal(row.allGlyphs, true);
    assert.ok(Math.abs(row.tagEnd) <= 1, `tag meets the row's trailing edge: ${row.tagEnd}`);
    if (!Number.isNaN(row.hops)) assert.equal(row.arrows, row.hops, "one arrow per hop");
    assert.equal(row.boxed, false, "a warm path is a hairline row, not a box");
    assert.ok(row.height >= 36, `row height: ${row.height}`);
    assert.equal(row.repeated, false);
  }

  const destination =
    "Demo Center for Specialty Care and Community Health Education at the Example Regional Medical Campus";
  const laptop = await openRelationships(
    t,
    1280,
    640,
    0,
    "",
    (network) => {
      const target = network.nodes.find((node) => node.id === "party:demo-coded");
      if (!target) throw Error("Missing destination");
      target.name = destination;
      return outboundNetwork(network);
    },
    "party:demo-lender",
  );
  await expect(laptop.locator("#networkDetail")).toBeVisible();
  await expect(laptop.locator(".rel-path-node").getByText(destination)).toBeVisible();
  const overflows = await laptop.locator(".rel-path").evaluateAll((rows) =>
    rows.flatMap((row) => {
      const box = row.getBoundingClientRect();
      return [...row.querySelectorAll(":scope > *, .rel-path-node > span")]
        .filter((child) => !child.classList.contains("sr-only"))
        .filter((child) => {
          const rect = child.getBoundingClientRect();
          return rect.right > box.right + 1 || rect.left < box.left - 1 || child.scrollWidth > child.clientWidth + 1;
        })
        .map((child) => child.textContent?.trim() ?? child.className);
    }),
  );
  assert.deepEqual(overflows, []);
});

test("filtering out the chosen record closes the pane and shows matching categories", async (t) => {
  const page = await openRelationships(t, 1440, 900, 0);
  await expect(page.locator("#networkDetail")).toBeVisible();
  await page.locator("#networkFilter").click();
  const search = page.locator("#networkSearch");
  await search.fill("Demo Practice Builders");
  await expect(page.locator("#networkCentreName")).toHaveText("Choose a record");
  await expect(page.getByRole("button", { name: "Other vendors 1", exact: true })).toBeVisible();
  await expect(page.locator("#networkDetail")).toHaveCount(0);
  await search.fill("no matching record anywhere");
  await expect(page.locator("#networkDetail")).toHaveCount(0);
  assert.equal(new URL(page.url()).searchParams.has("node"), false);
});

test("pane omits empty Doc tab, selects whole connection rows, exposes accessible kinds, and syncs map center", async (t) => {
  const page = await openRelationships(t, 1440, 900, 0);
  await expect(page.locator('#networkDetail [role="group"][aria-label="Record view"]')).toHaveCount(0);
  const firstExcerpt = page.locator("#networkDetail .rel-connection-excerpt").first();
  if ((await firstExcerpt.count()) > 0) {
    const targetName =
      (await page.locator("#networkDetail .rel-connection-btn .v2-row-title").first().textContent())?.trim() ?? "";
    await firstExcerpt.click();
    await expect(page.locator("#relationshipTitle")).toHaveText(targetName);
  }
  await page.locator("#referralsTab").click();
  const referrer = page.locator("#networkReferrals .rel-row").first();
  await expect(referrer.locator(".sr-only")).toHaveText("Vendor, ");
  await page.locator("#mapTab").click();
  const pathButton = page.locator(".rel-path-node").first();
  await expect(pathButton).toHaveAttribute("aria-label", /, (Vendor|Client|Lead|Contact|Deal)$/);
  const dealConnection = page.locator('#networkDetail [data-open-node^="deal:"]').first();
  if ((await dealConnection.count()) > 0) {
    const id = await dealConnection.getAttribute("data-open-node");
    await dealConnection.click();
    await expect(page.locator(".rel-lens-focus")).toHaveAttribute("data-node", id ?? "");
  }
});

test("singular closed deal wording, multi-offer selection continuity, paired details, and Deal Teams legend/tab centering", async (t) => {
  const page = await openRelationships(
    t,
    1440,
    900,
    0,
    "referrals",
    (network) => {
      const [offer] = network.suggestions;
      const [edge] = network.edges;
      if (offer && edge) {
        network.edges.push(
          {
            ...edge,
            id: "demo-offer-second",
            from: "party:demo-build",
            to: offer.to,
            via: null,
            kind: "can_introduce",
            summary: "Second introducer reaching the same lead.",
            detail: "Second introducer detail.",
          },
          {
            ...edge,
            id: "demo-pair-1",
            from: "party:demo-lender",
            to: "party:demo-build",
            kind: "knows",
            summary: "First shared note",
            detail: "First full detail body for verification.",
          },
          {
            ...edge,
            id: "demo-pair-2",
            from: "party:demo-lender",
            to: "party:demo-build",
            kind: "works_with",
            summary: "Second shared note",
            detail: "Second full detail body for verification.",
          },
        );
        network.suggestions.push({
          ...offer,
          id: "demo-offer-second",
          from: "party:demo-build",
          via: null,
          reason: "Second introducer reaching the same lead.",
        });
      }
      return network;
    },
    "party:demo-lender",
  );
  await expect(page.locator("#networkDetail")).toContainText("100% · Won 1 of 1 closed deal");
  await expect(page.locator("#networkDetail")).not.toContainText("1 closed deals");
  const secondOffer = page.locator('#networkIntroductions [data-suggestion="demo-offer-second"]');
  await secondOffer.click();
  await expect(secondOffer).toHaveClass(/is-selected/);
  await secondOffer.focus();
  await page.locator("#networkRefresh").click();
  await expect(page.locator('#networkIntroductions [data-suggestion="demo-offer-second"]')).toHaveClass(/is-selected/);
  await page.locator("#listTab").click();
  await page.locator('#networkNodes [data-node^="deal:"]').first().click();
  await expect(page.locator("#networkCentreName")).not.toHaveText("Most connected");
  await page.locator("#mapTab").click();
  await expect(page.locator("#networkCentreName")).not.toHaveText("Most connected");
  await page.locator("#listTab").click();
  await page.locator('#networkNodes [data-node="party:demo-lender"]').click();
  const paired = page
    .locator("#networkDetail .rel-connection")
    .filter({ has: page.locator('[data-open-node="party:demo-build"]') });
  const childTags = await paired
    .locator(":scope > *")
    .evaluateAll((els) => els.map((el) => `${el.tagName}:${el.getAttribute("data-entry") ?? ""}`));
  const firstNoteIdx = childTags.indexOf("P:");
  const firstDetailsIdx = childTags.findIndex((tag) => tag.startsWith("DETAILS:demo-pair-"));
  assert.ok(firstNoteIdx >= 0 && firstDetailsIdx === firstNoteIdx + 1, `paired details order: ${childTags.join(", ")}`);
  await page.locator("#teamsTab").click();
  assert.equal(await page.locator("#teamsTab").evaluate((el) => getComputedStyle(el).textAlign), "center");
  await expect(page.locator("#networkLegend li:has(.rel-line)").first()).toBeHidden();
  await page.locator("#mapTab").click();
  await page.locator("#networkOwner").getByRole("button", { name: "Dell" }).click();
  await page.locator("#networkCentre").click();
  await expect(page.locator('#networkCentreChoices [data-centre="party:demo-lender"]')).toHaveCount(0);
  await page.keyboard.press("Escape");
});
