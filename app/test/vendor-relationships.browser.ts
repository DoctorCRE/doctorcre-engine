import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import type { Page, Route } from "playwright";
import type { Decision } from "../../shared/relationships-core-wire.ts";
import type { RecordBody } from "../../shared/relationships-record-wire.ts";
import type { VendorWarmPaths, WarmDraft } from "../../shared/warm-paths.ts";
import type { VendorRelationships } from "../src/ui/vendor-relationships.tsx";
import { chromium } from "./browser-harness.ts";
import { ownedServer as startFixtureServer } from "./fixture-probe.ts";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.ts";

const shots = "out/test-artifacts/vendor-relationships";
await mkdir(shots, { recursive: true });
const vendorId = "00000000-0000-4000-8000-000000000001";
const vendorDecision: Decision<RecordBody> = {
  view: "ref",
  subject: { kind: "party", id: vendorId, context: "vendor" },
  headline: "No referrals yet",
  reason: "Did they refer 3 deals?",
  limit: null,
  version: "a".repeat(64),
  facts: [],
  actions: [],
  body: { context: "vendor", level: 2, owner: "dell", credit: { credited: 0, to_confirm: 3 }, contact: null },
};
const vendorName = "Demo Partner 01";
const client = (n: number) => ({ party_id: `c${n}`, name: `Example Client ${n}` });
const relationships: VendorRelationships = {
  relationship_partner: "joe",
  sent_us: [
    {
      introduction_id: "s1",
      client: client(1),
      deal: { id: "d1", name: "Example first office", open: false },
      introduced_on: "2026-03-02",
    },
    { introduction_id: "s2", client: client(2), deal: null, introduced_on: null },
  ],
  we_sent_them: [
    {
      introduction_id: "w1",
      client: client(3),
      deal: { id: "d3", name: "Example second office", open: true },
      introduced_on: "2026-11-10",
      introduced_by: "joe",
      chosen: true,
    },
    {
      introduction_id: "w2",
      client: client(4),
      deal: { id: "d4", name: "Example new office", open: true },
      introduced_on: "2026-10-02",
      introduced_by: null,
      chosen: false,
    },
  ],
  worked_with: [{ id: "d5", name: "Example renewal", open: true, client: client(5) }],
  knows: [{ party_id: "k1", name: "Example Pelican Bank" }],
  can_introduce: [{ party_id: "o1", name: "Example Oral Surgeon" }],
  counts: { sent_us: 2, we_sent_them: 2, chosen: 1, knows: 1 },
};
const nothing: VendorRelationships = {
  relationship_partner: "dell",
  sent_us: [],
  we_sent_them: [],
  worked_with: [],
  knows: [],
  can_introduce: [],
  counts: { sent_us: 0, we_sent_them: 0, chosen: 0, knows: 0 },
};

type Answer = (route: Route) => Promise<void>;
const answer =
  (body: VendorRelationships): Answer =>
  (route) =>
    route.fulfill({ json: body });

async function openCard(
  t: TestContext,
  read: Answer,
  { width = 1440, height = 900, scheme = "dark", touch = false } = {},
) {
  const server = await startFixtureServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce", hasTouch: touch });
  await page.addInitScript((theme) => {
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme }));
  }, scheme);
  await page.route("https://**", (r) => r.abort());
  await page.route("**/api/v1/business/**", (r) => r.fulfill({ json: directoryFixture(r.request().url()) }));
  await page.route("**/auth/session", (r) => r.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }));
  await page.route("**/api/engine/relationships/decision?*", (r) => r.fulfill({ json: vendorDecision }));
  let reads = 0;
  await page.route("**/api/engine/vendors/*/relationships", (route) => {
    reads++;
    return read(route);
  });
  await page.goto(`${server.url}/vendors?all=true&record=${vendorId}&mode=live`);
  const panel = page.locator("#recordPanel");
  const section = panel.locator(".vendor-relationships-section");
  await section.waitFor({ state: "attached" });
  return { page, panel, section, reads: () => reads };
}

const settle = (page: Page) =>
  page.evaluate(() => new Promise((frame) => requestAnimationFrame(() => requestAnimationFrame(frame))));

test("a vendor's card counts and draws who they sent us, who we sent them and who they know", async (t) => {
  const { page, section, reads } = await openCard(t, answer(relationships));
  await section.locator(".vendor-diagram").waitFor();
  const summary = section.getByRole("region", { name: "Relationships" });
  await summary.getByText("Did they refer 3 deals?", { exact: true }).waitFor({ timeout: 5_000 });
  assert.equal(await summary.getByText("No referrals yet", { exact: true }).count(), 1);
  assert.equal(await summary.getByText("0 confirmed referrals", { exact: true }).count(), 0);
  assert.equal(await section.getByRole("heading", { name: "Introduction history" }).isVisible(), true);
  assert.equal(await section.locator(".vendor-diagram-counts").textContent(), "Sent us 2We sent them 2Chosen 1Knows 1");
  const groups = await section
    .locator(".deal-diagram-junction > span")
    .evaluateAll((spans) => spans.map((span) => span.textContent));
  assert.deepEqual(groups, [
    "Sent us 2",
    "We sent them 2",
    "On deals, source not recorded 1",
    "Knows 1",
    "Can introduce us to 1",
  ]);
  const boxes = await section
    .locator(".deal-diagram-box")
    .evaluateAll((nodes) => nodes.map((node) => [node.getAttribute("data-tone"), node.textContent]));
  assert.deepEqual(boxes, [
    ["client", `${vendorName}Vendor`],
    ["person", "JJoe"],
    ["chosen", "Example Client 1Example first office · Deal closed"],
    ["introduced", "Example Client 2No deal yet"],
    ["chosen", "Example Client 3Example second office · Chosen"],
    ["introduced", "Example Client 4Example new office · Introduced"],
    ["onDeal", "Example Client 5Example renewal · On the deal"],
    ["person", "Example Pelican Bank"],
    ["offered", "Example Oral SurgeonOffered"],
  ]);
  await settle(page);
  assert.equal(reads(), 1, "one read per card open");
});

test("opening relationships shows sides in place of the table, with who introduced each and when", async (t) => {
  const { page, section } = await openCard(t, answer(relationships));
  const opener = section.getByRole("button", { name: `Open ${vendorName}'s relationships large` });
  await opener.click();
  const opened = page.locator(".client-deal-opened .vendor-diagram[data-size='sides']");
  await opened.waitFor();
  assert.equal(await page.locator("#listRegion").isVisible(), false, "the table steps aside");
  const side = (name: string) =>
    opened.locator(`[data-side='${name}'] .deal-diagram-text > b`).evaluateAll((n) => n.map((b) => b.textContent));
  assert.equal(
    await opened.locator("[data-tone='client'] .rel-shape").getAttribute("data-relationship"),
    await page.locator("#recordPanel [data-relationship]").first().getAttribute("data-relationship"),
    "the vendor's box carries the relationship its card shows",
  );
  await page.screenshot({ path: `${shots}/sides-1440-dark.png` });
  assert.deepEqual(await side("left"), ["Example Client 1", "Example Client 2"]);
  assert.deepEqual(await side("right"), ["Example Client 3", "Example Client 4", "Example Client 5"]);
  assert.deepEqual(await opened.locator(".deal-diagram-date").allTextContents(), [
    "Sent Mar 2, 2026",
    "Joe introduced Nov 10, 2026",
    "Introduced by: not recorded",
  ]);
  const links = await opened
    .locator(".vendor-diagram-links path")
    .evaluateAll((paths) => paths.map((path) => path.getAttribute("data-line")));
  assert.deepEqual(links, ["chosen", "plain", "chosen", "plain", "dashed"], "a line to every box beside the vendor");
  const [partner, vendor] = await opened
    .locator(".vendor-diagram-middle .deal-diagram-box")
    .evaluateAll((nodes) => nodes.slice(0, 2).map((node) => node.getBoundingClientRect().top));
  assert.ok((partner ?? 0) < (vendor ?? 0), "the partner sits above the vendor");
  await page.getByRole("button", { name: "Back to the table" }).click();
  assert.equal(await page.locator("#listRegion").isVisible(), true, "the table returns");
  assert.equal(await opener.evaluate((node) => node === document.activeElement), true, "focus returns to the opener");
});

test("a vendor with nothing recorded can open the map without showing relationship items", async (t) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { page, section } = await openCard(t, async (route) => {
    await held;
    return answer(nothing)(route);
  });
  await section.locator(".record-note").waitFor();
  release();
  await section.locator(".record-note").waitFor({ state: "detached" });
  await settle(page);
  assert.equal(await section.getByRole("heading", { name: "Relationships", exact: true }).isVisible(), true);
  assert.equal(await section.locator(".vendor-diagram, .vendor-diagram-counts").count(), 0);
  assert.equal(await section.locator(".vendor-diagram").getByRole("listitem").count(), 0);
  const map = section.getByRole("link", { name: "Open full map", exact: true });
  assert.equal(await map.isVisible(), true);
  assert.equal(await map.getAttribute("href"), `/relationships?node=party:${vendorId}&view=ref&context=vendor`);
});

test("the card says it is loading, then a failed read says so and Try again reads again", async (t) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let fail = true;
  const { section } = await openCard(t, async (route) => {
    await held;
    return fail ? route.fulfill({ status: 500, json: { error: "internal" } }) : answer(relationships)(route);
  });
  assert.equal(await section.locator(".record-note").textContent(), "Loading relationships…");
  release();
  const retry = section.getByRole("button", { name: "Try again" });
  await retry.waitFor();
  assert.equal(await section.locator(".record-note").textContent(), "Couldn't load relationships. Try again");
  fail = false;
  await retry.click();
  await section.locator(".vendor-diagram").waitFor();
});

for (const [width, height] of [
  [1440, 900],
  [1280, 640],
  [390, 844],
] as const)
  test(`the card's relationships fit at ${width}x${height}`, async (t) => {
    const { page, panel, section } = await openCard(t, answer(relationships), { width, height });
    await section.locator(".vendor-diagram").waitFor();
    assert.equal(await panel.evaluate((node) => node.scrollWidth > node.clientWidth), false, "no sideways scroll");
    assert.equal(await section.locator(".client-deal-open").isVisible(), width > 767, "large view is for a computer");
    if (width > 767) {
      await section.locator(".client-deal-open").click();
      const frame = page.locator(".client-deal-opened");
      await frame.locator(".vendor-diagram-links path").first().waitFor({ state: "attached" });
      assert.equal(
        await frame.evaluate((node) => node.scrollWidth > node.clientWidth),
        false,
        "sides fit beside the card",
      );
    }
  });

const clientAttributed = {
  ...relationships,
  client_brought_in: [
    {
      introduction_id: "c-intro-1",
      client: client(6),
      deal: { id: "d6", name: "Example client lease", open: true },
      introduced_on: "2026-11-12",
      chosen: true,
    },
    {
      introduction_id: "c-intro-2",
      client: client(7),
      deal: { id: "d7", name: "Example second lease", open: true },
      introduced_on: null,
      chosen: false,
    },
    { introduction_id: "c-intro-3", client: client(8), deal: null, introduced_on: null, chosen: false },
  ],
  worked_with: [
    ...relationships.worked_with,
    { id: "d9", name: "Example unconfirmed introduction", open: true, client: client(9) },
  ],
};

for (const width of [390, 1440]) {
  for (const scheme of ["dark", "light"]) {
    test(`client attribution shows exact deals and preserves the existing counts at ${width}px in ${scheme}`, async (t) => {
      const { page, panel, section } = await openCard(t, answer(clientAttributed), { width, scheme });
      await page.evaluate(() => (document.documentElement.dataset.colorAssist = "on"));
      await section.locator(".vendor-diagram").waitFor();
      const assertBranch = async (view: ReturnType<Page["locator"]>, large: boolean) => {
        const branch = view.locator(".deal-diagram-junction").filter({ hasText: "Client brought in" });
        assert.equal(await branch.count(), 1, "Client brought in branch");
        assert.deepEqual(await branch.locator("b").allTextContents(), [
          "Example Client 6",
          "Example Client 7",
          "Example Client 8",
        ]);
        const chosen = branch.locator('[data-tone="chosen"]');
        assert.equal(await chosen.locator("svg path").count(), 1);
        assert.match((await chosen.textContent()) ?? "", /Chosen/);
        assert.equal(
          await chosen.getByRole("link", { name: "Example client lease" }).getAttribute("href"),
          "/deals?deal=d6",
        );
        const introduced = branch.locator('[data-tone="introduced"]');
        assert.equal(await introduced.locator("svg circle:not([class])").count(), 2);
        assert.deepEqual(await introduced.locator(".deal-diagram-word").allTextContents(), [
          "Introduced",
          "Introduced",
        ]);
        assert.equal(await introduced.getByRole("link").getAttribute("href"), "/deals?deal=d7");
        assert.deepEqual(
          await branch.locator(".deal-diagram-date").allTextContents(),
          large ? ["Introduced Nov 12, 2026"] : [],
        );
        const unattributed = view
          .locator(".deal-diagram-junction")
          .filter({ hasText: "On deals, source not recorded" });
        assert.equal(await unattributed.getAttribute("data-line"), "dashed");
        assert.deepEqual(await unattributed.locator("b").allTextContents(), ["Example Client 5", "Example Client 9"]);
      };

      assert.equal(
        await section.locator(".vendor-diagram-counts").textContent(),
        "Sent us 2We sent them 2Chosen 1Knows 1",
      );
      await assertBranch(section, false);
      assert.equal(await panel.evaluate((node) => node.scrollWidth > node.clientWidth), false);
      if (width === 1440) {
        await section.getByRole("button", { name: `Open ${vendorName}'s relationships large` }).click();
        const opened = page.locator(".client-deal-opened .vendor-diagram");
        await opened.waitFor();
        await assertBranch(opened, true);
      }
    });
  }
}

const draft = (kind: WarmDraft["kind"]) => ({
  kind,
  text: `Hi Example Connector, this is the ${kind} draft.\n\nThanks,\nJoe`,
});
const warm: VendorRelationships = {
  ...relationships,
  warm_paths: {
    status: "proposed",
    routes: [
      {
        id: "offer1",
        via: [{ party_id: "offer1", name: "Example Connector" }],
        reason: "Example Connector offered an introduction.",
        drafts: [draft("permission"), draft("intro")],
      },
    ],
    credits: [],
    drafts: [],
  },
};

test("in-network vendors do not offer a cold introduction", async (t) => {
  const { section } = await openCard(
    t,
    answer({
      ...warm,
      warm_paths: {
        status: "in_network",
        routes: [
          {
            id: "route",
            via: [{ party_id: "p1", name: "Example Contact" }],
            reason: "Known path",
            drafts: [draft("cold")],
          },
        ],
        credits: [],
        drafts: [draft("cold"), draft("follow_up")],
      },
    }),
  );
  const paths = section.getByRole("region", { name: "Warm paths" });
  await paths.waitFor();
  assert.equal(await paths.getByRole("button", { name: "Cold introduction" }).count(), 0);
  assert.equal(await paths.getByRole("button", { name: "Follow-up" }).count(), 1);
});

for (const width of [320, 390, 1440]) {
  test(`warm path drafts copy locally with usable controls at ${width}px`, async (t) => {
    const { page, panel, section, reads } = await openCard(t, answer(warm), { width, touch: true });
    await page.evaluate(() => {
      Object.defineProperty(navigator.clipboard, "writeText", {
        value: async (text: string) => document.body.setAttribute("data-test-clipboard", text),
      });
    });
    const paths = section.getByRole("region", { name: "Warm paths" });
    await paths.waitFor({ timeout: 5_000 });
    await panel.locator("#recordScroll").evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    const refresh = await paths.getByRole("button", { name: "Refresh paths" }).boundingBox();
    const footer = await panel.locator("#recordFooter").boundingBox();
    assert.ok(refresh && footer && refresh.y + refresh.height <= footer.y, "Refresh paths clears the footer");
    assert.match((await paths.textContent()) ?? "", /Proposed.*offered an introduction/);
    const count = await section.locator(".vendor-diagram-counts").textContent();
    for (const [label, kind] of [
      ["Permission request", "permission"],
      ["Warm introduction", "intro"],
    ] as const) {
      await paths.getByRole("button", { name: label, exact: true }).click();
      assert.equal(await paths.getByRole("status").textContent(), "");
      await paths.getByRole("button", { name: "Copy draft" }).click();
      assert.equal(await paths.getByRole("status").textContent(), "Copied");
      assert.equal(await page.locator("body").getAttribute("data-test-clipboard"), draft(kind).text);
    }
    assert.equal(await section.locator(".vendor-diagram-counts").textContent(), count);
    assert.equal(reads(), 1);
    assert.equal(await paths.locator("[style]").count(), 0);
    assert.equal(await panel.evaluate((node) => node.scrollWidth > node.clientWidth), false);
    const sizes = await paths.getByRole("button").evaluateAll((nodes) =>
      nodes.map((node) => {
        const { width, height } = node.getBoundingClientRect();
        return { width, height };
      }),
    );
    assert.ok(
      sizes.every(({ width, height }) => width >= 44 && height >= 44),
      JSON.stringify(sizes),
    );
    await paths.getByRole("button", { name: "Refresh paths" }).click();
    await paths.waitFor();
    assert.equal(reads(), 2);
    assert.equal(await paths.getByRole("button", { name: "Copy draft" }).count(), 0);
  });
}

test("recorded follow-through shows its status and replaces repeat-introduction drafts", async (t) => {
  let status: VendorWarmPaths["status"] = "introduced";
  const { page, section } = await openCard(t, (route) =>
    answer({
      ...warm,
      warm_paths: {
        status,
        routes: [],
        drafts: status === "directory_only" ? [] : [draft("thank_you"), draft("follow_up")],
        credits: status === "worked" ? [{ maker: "Joe", outcomes: 1 }] : [],
      },
    })(route),
  );
  const paths = section.getByRole("region", { name: "Warm paths" });
  await paths.waitFor({ timeout: 5_000 });
  assert.match((await paths.textContent()) ?? "", /Introduced/);
  assert.equal(await paths.getByRole("button", { name: "Warm introduction" }).count(), 0);
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, "writeText", {
      value: async (text: string) => document.body.setAttribute("data-test-clipboard", text),
    });
  });
  for (const [label, kind] of [
    ["Thank-you", "thank_you"],
    ["Follow-up", "follow_up"],
  ] as const) {
    await paths.getByRole("button", { name: label, exact: true }).click();
    await paths.getByRole("button", { name: "Copy draft" }).click();
    assert.equal(await page.locator("body").getAttribute("data-test-clipboard"), draft(kind).text);
  }
  for (const [next, label] of [
    ["selected", "Selected"],
    ["worked", "Worked"],
    ["directory_only", "Directory only"],
  ] as const) {
    status = next;
    await paths.getByRole("button", { name: "Refresh paths" }).click();
    await paths.getByText(new RegExp(label)).first().waitFor();
  }
});
