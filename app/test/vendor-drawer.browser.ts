import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { expect } from "@playwright/test";
import { chromium } from "./browser-harness.ts";
import { ownedServer as startFixtureServer } from "./fixture-probe.ts";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.ts";

const shots = "out/test-artifacts/vendor-drawer";
await mkdir(shots, { recursive: true });
const vendorId = "00000000-0000-4000-8000-000000000001";
// The old read lists the person under their party id, not the vendor row's id.
const partyId = "00000000-0000-4000-8000-000000000301";

test("full client and vendor pages leave room for the record and return to the directory", async (t) => {
  const server = await startFixtureServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("**/api/v1/business/**", (route) =>
    route.fulfill({ json: directoryFixture(route.request().url()) }),
  );
  for (const dataset of ["clients", "vendors"]) {
    for (const width of [1440, 1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${server.url}/${dataset}?all=true&record=${vendorId}&record-view=page`);
      await expect(page.locator("body")).toHaveAttribute("data-record-view", "page");
      await expect(page.getByRole("group", { name: "Views", exact: true })).toBeVisible();
      assert.equal(await page.locator("#appToolsSlot").boundingBox(), null, `${dataset} at ${width}px`);
      await expect(page.locator("#filterForm")).toBeHidden();
      const header = width === 390 ? ".app-layout-tabbar" : "#appTopbar";
      const layout = await page.evaluate((selector) => {
        const controls = document.querySelector(selector)?.getBoundingClientRect();
        const main = document.querySelector("#appMainSlot")?.getBoundingClientRect();
        return {
          gap: Math.round((main?.top ?? 0) - (controls?.bottom ?? 0)),
          height: main?.height ?? 0,
        };
      }, header);
      assert.equal(layout.gap, 0, `the record starts below its header at ${width}px`);
      assert.ok(layout.height >= 450, `the record gets most of the viewport at ${width}px`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
      await page.getByRole("button", { name: "Close record" }).click();
      await expect(page.locator("#filterForm")).toBeVisible();
      await expect(page.locator("#recordList .record-row").first()).toBeVisible();
    }
  }
});

test("an old vendor link opens the drawer with its approved client needs", async (t) => {
  const server = await startFixtureServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const description = "A first-floor suite near transit <with parking>";
  await page.route("**/api/v1/business/**", (route) => {
    const url = new URL(route.request().url());
    const linked = url.pathname === "/api/v1/business/vendors/V-DEMO-1";
    if (linked) url.pathname = `/api/v1/business/vendors/${vendorId}`;
    const payload = directoryFixture(url.href);
    if (payload.record) {
      Object.assign(payload.record, {
        client_needs: linked
          ? [
              {
                client_name: "Demo Practice 01",
                deal_name: "Example First Office",
                description,
                applicability: "For the first location",
                source_ref: "Example approval memo",
                source_revision: "v2",
              },
            ]
          : [],
      });
    }
    return route.fulfill({ json: payload });
  });
  const read = page.waitForRequest(
    (request) => new URL(request.url()).pathname === "/api/v1/business/vendors/V-DEMO-1",
  );
  await page.goto(`${server.url}/vendors?id=V-DEMO-1`);
  assert.equal(new URL((await read).url()).searchParams.get("contract"), "vendor-directory.v3");
  const panel = page.locator("#recordPanel");
  const needs = panel.getByRole("region", { name: "Approved client needs" });
  await needs.getByText(description, { exact: true }).waitFor();
  assert.equal(new URL(page.url()).search, `?record=${vendorId}`);
  for (const text of [
    "Demo Practice 01",
    "Example First Office",
    "For the first location",
    "Example approval memo",
    "v2",
  ]) {
    assert.equal(await needs.getByText(text, { exact: true }).isVisible(), true);
  }

  const anotherVendor = "00000000-0000-4000-8000-000000000002";
  await page.goto(`${server.url}/vendors?record=${anotherVendor}`);
  await panel.getByRole("heading", { name: "Demo Partner 02", exact: true }).waitFor();
  assert.equal(await needs.count(), 0);
});

// A person vendor, as production sends one: listed under their own contacts, no deal history yet.
function personVendor(
  url: string,
  contactId: string,
  entries?: {
    id: string;
    kind: string;
    when: string;
    summary: string;
    detail: null;
  }[],
  email = "demo.vendor@example.test",
) {
  const payload = directoryFixture(url);
  // The fixture is declared as a loose record; a detail read carries one vendor record.
  const record = payload.record as (Record<string, unknown> & { relationship: object }) | undefined;
  if (!record) return payload;
  const contact = { phone: "(555) 010-0100", cell: "(555) 010-0199", email };
  Object.assign(record, contact, {
    party_kind: "person",
    name: "Demo Vendor Person",
    territory: "Demo South",
    contact_state: "paused",
    relationship: {
      ...record.relationship,
      ...(entries && { recent_entries: entries }),
      deals_referred: 0,
      deals_worked: 0,
      won: 0,
      lost: 0,
      win_rate: null,
      last_contacted_at: null,
      last_contact_note: null,
    },
    people: [
      {
        company: { id: "00000000-0000-4000-8000-000000000201", name: "Demo Equities" },
        contact: { id: contactId, name: "Demo Vendor Person", ...contact },
        office: null,
        research: { status: "not_researched", finding_id: null, observed_at: null, expires_on: null },
      },
    ],
  });
  return payload;
}

test("the vendor shows each note once and only shows recent activity beyond Conversations", async (t) => {
  const server = await startFixtureServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const note = "Reviewed the sample floor plan.";
  const nextStep = "Schedule the sample walkthrough.";
  for (const { conversations, intro, summaries } of [
    { conversations: true, intro: note, summaries: [note, nextStep] },
    { conversations: true, intro: "Keep the original handoff.", summaries: [note] },
    { conversations: false, intro: note, summaries: [] },
  ]) {
    await page.route("**/auth/session", (route) =>
      route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
    );
    await page.route("**/api/v1/business/**", (route) => {
      const payload = personVendor(
        route.request().url(),
        vendorId,
        conversations ? [{ id: "note-1", kind: "note", when: filedWhen, summary: note, detail: null }] : [],
      );
      if (payload.record) Object.assign(payload.record, { intro_notes: intro, ref: "V-DEMO-ALIAS" });
      return route.fulfill({ json: payload });
    });
    await page.route("**/mcp", (route) => {
      const { id } = route.request().postDataJSON();
      const reply = {
        state: "completed",
        match: { target: vendorId },
        catch_up: {
          subject: { type: "vendor", id: vendorId },
          timeline: summaries.map((summary) => ({
            summary,
            verb: summary === note ? "note" : "next_step",
            occurred_at: filedWhen,
          })),
        },
      };
      return route.fulfill({
        json: { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(reply) }] } },
      });
    });
    const activityRead = page.waitForRequest(
      (request) =>
        new URL(request.url()).pathname === "/mcp" && request.postDataJSON().params?.name === "find-and-catch-up",
    );
    await page.goto(`${server.url}/vendors?mode=live&record=${vendorId}&record-view=page`);
    assert.equal((await activityRead).postDataJSON().params.arguments.ref, vendorId);
    const panel = page.locator("#recordPanel");
    await expect(panel.getByRole("heading", { name: "Demo Vendor Person", level: 2 })).toBeVisible();
    const conversation = panel.getByRole("heading", { name: "Conversations" });
    const introNotes = panel.getByText("Intro notes", { exact: true });
    const activity = panel.getByRole("region", { name: "Recent activity" });
    if (conversations) await expect(conversation).toBeVisible();
    else await expect(conversation).toHaveCount(0);
    if (conversations && intro === note) {
      await expect(introNotes).toHaveCount(0);
      await expect(panel.getByRole("heading", { name: "Notes", exact: true })).toHaveCount(0);
    } else {
      await expect(introNotes).toBeVisible();
    }
    if (summaries.includes(nextStep)) {
      await expect(activity.locator(".activity-what")).toHaveText([nextStep]);
    } else if (conversations) {
      await expect(activity).toBeHidden();
    } else {
      await expect(activity.getByText("No recent activity", { exact: true })).toBeVisible();
    }
    await page.unrouteAll({ behavior: "wait" });
  }
});

for (const [width, height, read, contactId] of [
  [1280, 800, "next", vendorId],
  [1440, 900, "next", vendorId],
  [390, 844, "next", vendorId],
  [1280, 800, "old", partyId],
] as const)
  test(`a person vendor's card shows each fact once at ${width} on the ${read} read`, async (t) => {
    const server = await startFixtureServer();
    t.after(() => server.stop());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height } });
    await page.route("https://**", (r) => r.abort());
    await page.route("**/api/v1/business/**", (r) => r.fulfill({ json: personVendor(r.request().url(), contactId) }));
    await page.goto(`${server.url}/vendors?all=true&record=${vendorId}`);
    const panel = page.locator("#recordPanel");
    await panel.getByRole("region", { name: "Vendor contacts" }).waitFor();
    await page.screenshot({ path: `${shots}/vendor-drawer-${width}-${read}.png` });
    assert.equal(
      await panel.locator("#recordMeta > :first-child").textContent(),
      "Demo Equities",
      "a person vendor's firm follows the name",
    );
    const drawer = await panel.evaluate((node) => ({
      labels: [...node.querySelectorAll("dt")].map((dt) => dt.textContent?.trim()),
      contactStatus: [...node.querySelectorAll(".record-field")]
        .find((field) => field.querySelector("dt")?.textContent === "Contact status")
        ?.querySelector("dd")?.textContent,
      emptySections: [...node.querySelectorAll(".record-section")].filter((section) => !section.textContent?.trim())
        .length,
      // The next section's top border already closes the contact list.
      closingLine: getComputedStyle(node.querySelector(".vendor-contacts > li:last-child") ?? node).borderBottomWidth,
    }));
    for (const label of ["Territory", "Phone", "Mobile", "Email"])
      assert.equal(drawer.labels.filter((text) => text === label).length, 1, `${label} shows once: ${drawer.labels}`);
    assert.equal(drawer.contactStatus, "Paused", "contact status reads as a plain label");
    assert.equal(drawer.emptySections, 0, "no empty section draws its dividers");
    assert.equal(drawer.closingLine, "0px", "no second divider under the last contact");
  });

test("an ordinary contact email reads whole on one line on a 360px phone", async (t) => {
  const email = "intake@syntheticpractice.example";
  const server = await startFixtureServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 780 } });
  await page.route("https://**", (r) => r.abort());
  await page.route("**/api/v1/business/**", (r) =>
    r.fulfill({ json: personVendor(r.request().url(), vendorId, undefined, email) }),
  );
  await page.goto(`${server.url}/vendors?all=true&record=${vendorId}`);
  const contacts = page.locator("#recordPanel").getByRole("region", { name: "Vendor contacts" });
  await contacts.getByText(email).first().waitFor();
  const lines = await contacts
    .locator("dd")
    .filter({ hasText: email })
    .first()
    .evaluate((dd) => {
      const text = document.createRange();
      text.selectNodeContents(dd.querySelector("a") ?? dd);
      return new Set([...text.getClientRects()].map((line) => Math.round(line.top))).size;
    });
  assert.equal(lines, 1, `${email} breaks across ${lines} lines`);
});

test("a vendor card's subtitle joins firm and category on one line and puts Owner on its own", async (t) => {
  const server = await startFixtureServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
  await page.route("https://**", (r) => r.abort());
  await page.route("**/api/v1/business/**", (r) => r.fulfill({ json: personVendor(r.request().url(), vendorId) }));
  await page.goto(`${server.url}/vendors?all=true&record=${vendorId}`);
  await page.locator("#recordPanel").getByRole("region", { name: "Vendor contacts" }).waitFor();
  const meta = await page.evaluate(() =>
    [...document.querySelectorAll("#recordMeta > *")].map((item) => ({
      text: item.textContent?.trim(),
      top: Math.round(item.getBoundingClientRect().top),
      dot: getComputedStyle(item, "::before").content !== "none",
    })),
  );
  assert.deepEqual(
    meta.map(({ text }) => text),
    ["Demo Equities", "Banking", "Owner Joe"],
  );
  const [firm, category, owner] = meta;
  assert.equal(category?.top, firm?.top, "firm and category share a line");
  assert.deepEqual(
    meta.map(({ dot }) => dot),
    [false, true, false],
    "the dot sits between firm and category only",
  );
  assert.ok(owner && category && owner.top > category.top, "Owner is on its own line");
});

test("a vendor link opens the exact conversation entry", async (t) => {
  const server = await startFixtureServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("https://**", (r) => r.abort());
  await page.route("**/api/v1/business/**", (r) => r.fulfill({ json: personVendor(r.request().url(), vendorId) }));
  await page.goto(`${server.url}/vendors?record=${vendorId}&email=demo-entry`);
  await page
    .getByText("Original synthetic email: We discussed the new office and the equipment financing options.")
    .waitFor({ timeout: 5000 });
  assert.equal(new URL(page.url()).searchParams.get("email"), "demo-entry");
});

const filedEmail = "00000000-0000-4000-8000-000000000099";
const filedSummary = "Fwd: Equipment quote sent";
const filedBody = "Synthetic vendor email with the requested equipment quote.";
const filedWhen = "2026-09-30T16:30:00Z";
const earlierBody = "Synthetic vendor email requesting the equipment quote.";

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  for (const theme of ["light", "dark"]) {
    test(`a filed vendor email reveals earlier text at ${width}×${height} in ${theme}`, async (t) => {
      const server = await startFixtureServer();
      t.after(() => server.stop());
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width, height } });
      const quoted = `Quoted <strong>equipment list</strong>: ${"demo-equipment-".repeat(32)}`;
      const quoteOnly = "Synthetic follow-up with only quoted text.";
      await page.addInitScript((value) => {
        localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme: value }));
      }, theme);
      await page.route("**/api/v1/business/**", (route) =>
        route.fulfill({ json: personVendor(route.request().url(), vendorId) }),
      );
      await page.route(`**/api/engine/vendors/${vendorId}/emails/${filedEmail}`, (route) =>
        route.fulfill({
          json: {
            thread: [
              {
                activity_id: "00000000-0000-4000-8000-000000000098",
                happened_at: "2026-09-29T16:30:00Z",
                body: earlierBody,
                folded: " \n ",
              },
              { activity_id: filedEmail, happened_at: filedWhen, body: filedBody, folded: ` \n${quoted}\n ` },
              {
                activity_id: "00000000-0000-4000-8000-000000000100",
                happened_at: "2026-10-01T16:30:00Z",
                body: "",
                folded: quoteOnly,
              },
            ],
          },
        }),
      );
      await page.goto(`${server.url}/vendors?record=${vendorId}&email=${filedEmail}`);
      const panel = page.locator("#recordPanel");
      await panel.getByText(filedBody, { exact: true }).waitFor({ timeout: 5000 });
      assert.equal(await page.locator("html").getAttribute("data-theme"), theme);

      const message = panel.getByRole("article").filter({ hasText: filedBody });
      const toggle = message.getByText("Earlier text", { exact: true });
      const quote = message.getByText(quoted, { exact: true });
      assert.equal(await panel.getByText("Earlier text", { exact: true }).count(), 2);
      assert.equal(await toggle.count(), 1, "the message with quoted text offers a disclosure");
      assert.equal(await quote.isVisible(), false);
      if (width === 390)
        await toggle.evaluate(
          (node) =>
            new Promise<void>((resolve, reject) => {
              const deadline = performance.now() + 2000;
              const check = () =>
                node.getBoundingClientRect().height >= 44
                  ? resolve()
                  : performance.now() > deadline
                    ? reject(new Error(`Earlier text is ${node.getBoundingClientRect().height}px tall`))
                    : requestAnimationFrame(check);
              check();
            }),
        );
      await toggle.click();
      assert.equal(await quote.isVisible(), true);
      assert.equal(await quote.textContent(), quoted);
      assert.ok(await quote.evaluate((node) => node.scrollWidth <= node.clientWidth));
      assert.ok(await panel.evaluate((node) => node.scrollWidth <= node.clientWidth));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const quotedOnlyMessage = panel.getByRole("article").filter({ hasText: quoteOnly });
      await quotedOnlyMessage.getByText("Earlier text", { exact: true }).click();
      assert.equal(await quotedOnlyMessage.getByText(quoteOnly, { exact: true }).isVisible(), true);
    });
  }
}

for (const scenario of ["recent", "older", "other partner", "missing", "expired session"]) {
  const name =
    scenario === "expired session"
      ? "a vendor link clears the card after session expiry"
      : `a vendor link opens the exact ${scenario} filed email`;
  test(name, async (t) => {
    const server = await startFixtureServer();
    t.after(() => server.stop());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    const recent = scenario === "recent" || scenario === "other partner";
    const entries = Array.from({ length: 20 }, (_, index) => ({
      id: recent && index === 0 ? filedEmail : `00000000-0000-4000-8000-${String(index + 200).padStart(12, "0")}`,
      kind: "email_out",
      when: recent && index === 0 ? filedWhen : "2026-10-01T16:30:00Z",
      summary: recent && index === 0 ? filedSummary : "Another vendor correspondence entry",
      detail: null,
    }));
    await page.route("**/api/v1/business/**", (route) =>
      route.fulfill({ json: personVendor(route.request().url(), vendorId, entries) }),
    );
    const requests: string[] = [];
    const path = `/api/engine/vendors/${vendorId}/emails/${filedEmail}`;
    await page.route("**/api/engine/vendors/*/emails/*", (route) => {
      requests.push(new URL(route.request().url()).pathname);
      if (scenario === "expired session") return route.fulfill({ status: 401, json: { error: "unauthorized" } });
      if (scenario === "missing") return route.fulfill({ status: 404, json: { error: filedBody } });
      return route.fulfill({
        json: {
          subject: "Re: Equipment quote",
          thread:
            scenario === "other partner"
              ? []
              : [
                  {
                    activity_id: "00000000-0000-4000-8000-000000000098",
                    sender_name: "Demo Vendor Person",
                    happened_at: "2026-09-29T16:30:00Z",
                    body: `${earlierBody} Parts &amp; labor.\nDemo broker@example.test`,
                    folded: "Terms &amp; conditions.\nDemo broker@example.test",
                  },
                  {
                    activity_id: filedEmail,
                    sender_name: "Joe",
                    happened_at: filedWhen,
                    body: filedBody,
                    folded: null,
                  },
                ],
        },
      });
    });
    const parameter = scenario === "older" ? "id" : "record";
    await page.goto(`${server.url}/vendors?${parameter}=${vendorId}&email=${filedEmail}`);
    if (scenario === "expired session") {
      await page.getByRole("heading", { name: "Your session has ended" }).waitFor({ timeout: 5000 });
      assert.equal(await page.getByRole("heading", { name: "Conversations", exact: true }).count(), 0);
      assert.deepEqual(requests, [path]);
      return;
    }
    const section = page
      .locator("#recordPanel section")
      .filter({ has: page.getByRole("heading", { name: "Conversations", exact: true }) });
    const entry = section.locator("details[open]");
    const text =
      scenario === "missing"
        ? "This email couldn't be loaded."
        : scenario === "other partner"
          ? "This email's text isn't in your mailbox."
          : filedBody;
    await entry.getByText(text, { exact: true }).waitFor({ timeout: 5000 });
    assert.equal(
      await entry.locator(":scope > summary").evaluate((summary) => summary === document.activeElement),
      true,
    );
    if (recent) assert.match((await entry.textContent()) ?? "", /Equipment quote sent/);
    if (scenario === "missing" || scenario === "other partner") {
      assert.equal(await page.getByText(filedBody, { exact: true }).count(), 0);
      assert.equal(await page.getByText(earlierBody, { exact: true }).count(), 0);
    } else {
      assert.equal(await entry.getByText("Re: Equipment quote", { exact: true }).isVisible(), true);
      assert.match((await entry.textContent()) ?? "", /From Demo Vendor Person/);
      assert.doesNotMatch((await entry.locator(":scope > summary").textContent()) ?? "", /Fwd:/);
      const message = entry.getByRole("article").filter({ hasText: earlierBody });
      assert.equal(await message.getByText("Parts & labor").isVisible(), true);
      await message.getByText("Earlier text", { exact: true }).click();
      assert.equal(await message.getByText("Terms & conditions").isVisible(), true);
      assert.doesNotMatch((await message.textContent()) ?? "", /broker@example\.test/);
    }
    assert.deepEqual(requests, [path]);
  });
}

test("Client and vendor drawers link across roles and open the matching record", async (t) => {
  const sharedId = "00000000-0000-4000-8000-000000000001";
  const aliasId = "00000000-0000-4000-8000-000000000099";
  const soloId = "00000000-0000-4000-8000-000000000002";
  const server = await startFixtureServer();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
  const detailRequests: string[] = [];

  await page.route("https://**", (route) => route.abort());
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route("**/api/v1/business/**", (route) => {
    const url = new URL(route.request().url());
    const match = /^\/api\/v1\/business\/(clients|vendors)\/([^/]+)$/.exec(url.pathname);
    if (match) {
      detailRequests.push(`${match[1]}:${url.searchParams.get("cross_roles") ?? ""}`);
      const [, dataset, rawId] = match;
      if (rawId === aliasId) url.pathname = `/api/v1/business/${dataset}/${sharedId}`;
      const payload = directoryFixture(url.href);
      if (payload.record && typeof payload.record === "object") {
        if (rawId === aliasId) Object.assign(payload.record, { id: aliasId, party_id: sharedId });
        if (rawId === sharedId || rawId === aliasId) {
          Object.assign(payload.record, dataset === "clients" ? { also_vendor: true } : { also_client: true });
        } else if (rawId === soloId) {
          Object.assign(payload.record, dataset === "clients" ? { also_vendor: false } : { also_client: false });
        }
      }
      return route.fulfill({ json: payload });
    }
    return route.fulfill({ json: directoryFixture(url.href) });
  });

  await page.goto(`${server.url}/clients?record=${aliasId}`);
  const panel = page.locator("#recordPanel");
  const toVendor = panel.getByRole("link", { name: "Also a vendor · open", exact: true });
  await toVendor.waitFor({ state: "visible" });
  assert.equal(await toVendor.getAttribute("href"), `/vendors?record=${sharedId}`);
  assert.equal(detailRequests[0], "clients:true");
  const map = panel.getByRole("link", { name: "Open full map", exact: true });
  const mapHref = `/relationships?node=party:${sharedId}`;
  assert.equal(await map.getAttribute("href"), `${mapHref}&view=team&context=client`);

  await toVendor.click();
  await page.waitForURL((url) => url.pathname === "/vendors" && url.searchParams.get("record") === sharedId);
  const toClient = panel.getByRole("link", { name: "Also a client · open", exact: true });
  await toClient.waitFor({ state: "visible" });
  assert.equal(await toClient.getAttribute("href"), `/clients?record=${sharedId}`);
  assert.equal(await map.getAttribute("href"), `${mapHref}&view=ref&context=vendor`);
  assert.equal(detailRequests.includes("vendors:true"), true);

  await toClient.click();
  await page.waitForURL((url) => url.pathname === "/clients" && url.searchParams.get("record") === sharedId);
  await panel.getByRole("link", { name: "Also a vendor · open", exact: true }).waitFor({ state: "visible" });

  await page.goto(`${server.url}/clients?record=${soloId}`);
  await panel.getByRole("heading", { name: "Demo Practice 02", exact: true }).waitFor();
  assert.equal(await panel.locator("[data-cross-role-link]").count(), 0);

  await page.goto(`${server.url}/vendors?record=${soloId}`);
  await panel.getByRole("heading", { name: "Demo Partner 02", exact: true }).waitFor();
  assert.equal(await panel.locator("[data-cross-role-link]").count(), 0);
  assert.equal(await map.getAttribute("href"), `/relationships?node=party:${soloId}&view=ref&context=vendor`);
  await map.click();
  await page.waitForURL(
    (url) => url.pathname === "/relationships" && url.searchParams.get("node") === `party:${soloId}`,
  );

  const omittedId = "00000000-0000-4000-8000-000000000003";
  await page.goto(`${server.url}/clients?record=${omittedId}`);
  await panel.getByRole("heading", { name: "Demo Practice 03", exact: true }).waitFor();
  assert.equal(await panel.locator("[data-cross-role-link]").count(), 0);

  await page.goto(`${server.url}/vendors?record=${sharedId}&record-view=page`);
  const pageLink = panel.getByRole("link", { name: "Also a client · open", exact: true });
  await pageLink.waitFor({ state: "visible" });
  assert.equal(await map.getAttribute("href"), `${mapHref}&view=ref&context=vendor`);
  const linkBox = await pageLink.boundingBox();
  const contactsBox = await panel.getByRole("region", { name: "Vendor contacts" }).boundingBox();
  assert.ok(linkBox && contactsBox && linkBox.y < contactsBox.y, "full-page cross-role link stays above contacts");
});

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  test(`Client and Vendor contact phone, mobile, and email render safe tappable links at ${width}px`, async (t) => {
    const server = await startFixtureServer();
    t.after(() => server.stop());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height } });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const malformedId = "00000000-0000-4000-8000-000000000002";
    await page.route("https://**", (route) => route.abort());
    await page.route("**/api/v1/business/**", (route) => {
      const url = new URL(route.request().url());
      const payload = directoryFixture(url.href);
      const record = payload.record && typeof payload.record === "object" ? payload.record : null;
      if (record && url.pathname.endsWith(`/${vendorId}`)) {
        if (url.pathname.includes("/clients/")) {
          Object.assign(record, {
            name: "Demo Tappable Client",
            phone: "+1 (555) 010-2200",
            cell: "555-010-2299",
            email: "client.desk@example.test",
          });
        } else {
          Object.assign(record, {
            party_kind: "org",
            name: "Demo Tappable Vendor",
            phone: "555-010-3300",
            cell: "+1-555-010-3399",
            email: "vendor.desk@example.test",
            people: [
              {
                company: { id: "00000000-0000-4000-8000-000000000201", name: "Demo Tappable Vendor" },
                contact: {
                  id: "00000000-0000-4000-8000-000000000101",
                  name: "Demo Contact Alpha",
                  email: "alpha@example.test",
                  phone: "(555) 010-4400 x12",
                  cell: "555.010.4499",
                },
                office: null,
                research: { status: "not_researched", finding_id: null, observed_at: null, expires_on: null },
              },
            ],
          });
        }
      } else if (record && url.pathname.endsWith(`/${malformedId}`)) {
        Object.assign(record, {
          party_kind: "org",
          name: "Demo Malformed Contact",
          phone: "TBD",
          cell: "javascript:alert(1)",
          email: "one@example.test, two@example.test",
          people: [
            {
              company: { id: "00000000-0000-4000-8000-000000000202", name: "Demo Malformed Contact" },
              contact: {
                id: "00000000-0000-4000-8000-000000000102",
                name: "Demo Contact Bad",
                email: "bad@example.test\nBcc:evil@example.test",
                phone: "no digits here",
                cell: "123",
              },
              office: null,
              research: { status: "not_researched", finding_id: null, observed_at: null, expires_on: null },
            },
          ],
        });
      }
      return route.fulfill({ json: payload });
    });

    const panel = page.locator("#recordPanel");
    for (const path of [`/clients?all=true&record=${vendorId}`, `/clients?record=${vendorId}&record-view=page`]) {
      await page.goto(`${server.url}${path}`);
      const phoneCall = panel.locator('a[href="tel:+15550102200"]');
      await phoneCall.waitFor({ state: "visible" });
      assert.equal(await phoneCall.textContent(), "(555) 010-2200");
      assert.match((await phoneCall.getAttribute("aria-label")) ?? "", /^Call /);
      const phoneSms = panel.locator('a[href="sms:+15550102200"]');
      assert.equal(await phoneSms.textContent(), "Text");
      assert.match((await phoneSms.getAttribute("aria-label")) ?? "", /^Text /);
      const cellCall = panel.locator('a[href="tel:5550102299"]');
      assert.equal(await cellCall.textContent(), "(555) 010-2299");
      assert.equal(await panel.locator('a[href="sms:5550102299"]').textContent(), "Text");
      const emailLink = panel.locator('#recordBody a[href="mailto:client.desk@example.test"]');
      assert.equal(await emailLink.textContent(), "client.desk@example.test");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      if (width === 390) {
        for (const locator of [phoneCall, phoneSms, cellCall, emailLink]) {
          const box = await locator.boundingBox();
          assert.ok(box && box.height >= 44, `phone tap target >= 44px on ${path}: ${JSON.stringify(box)}`);
        }
      }
    }

    await page.goto(`${server.url}/vendors?all=true&record=${vendorId}`);
    await panel.getByRole("region", { name: "Vendor contacts" }).waitFor();
    const contacts = panel.getByRole("region", { name: "Vendor contacts" });
    assert.equal(await contacts.locator('a[href="tel:5550104400;ext=12"]').textContent(), "(555) 010-4400 x12");
    assert.equal(await contacts.locator('a[href="sms:5550104400"]').textContent(), "Text");
    assert.equal(await contacts.locator('a[href="tel:5550104499"]').textContent(), "(555) 010-4499");
    assert.equal(await contacts.locator('a[href="sms:5550104499"]').textContent(), "Text");
    assert.equal(await contacts.locator('a[href="mailto:alpha@example.test"]').textContent(), "alpha@example.test");
    assert.equal(await panel.locator('a[href="tel:5550103300"]').textContent(), "(555) 010-3300");
    assert.equal(await panel.locator('a[href="sms:5550103300"]').textContent(), "Text");
    assert.equal(await panel.locator('a[href="tel:+15550103399"]').textContent(), "(555) 010-3399");
    assert.equal(
      await panel.locator('#recordBody a[href="mailto:vendor.desk@example.test"]').textContent(),
      "vendor.desk@example.test",
    );
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

    await page.goto(`${server.url}/vendors?all=true&record=${malformedId}`);
    await panel.getByRole("region", { name: "Vendor contacts" }).waitFor();
    assert.equal(
      await panel
        .locator('#recordBody a[href^="tel:"], #recordBody a[href^="sms:"], #recordBody a[href^="mailto:"]')
        .count(),
      0,
    );
    assert.equal(await panel.getByText("TBD", { exact: true }).isVisible(), true);
    assert.equal(await panel.getByText("one@example.test, two@example.test", { exact: true }).isVisible(), true);
    assert.deepEqual(errors, []);
  });
}
