import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import worker from "../src/worker.ts";
import { chromium } from "./browser-harness.ts";

const origin = "https://portal.example.test";
const id = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const deal = { id: id(1), name: "Cedar Dental · North clinic", has_website: true };
const assets = await appAssetSnapshot();
const shots = process.env.CLIENT_PORTAL_SHOTS;
if (shots) await mkdir(shots, { recursive: true });

function portalPages(preview: boolean, partner: string | null) {
  const name = "Example Contact";
  const author = partner ?? "Example Partner";
  const current = { ...deal, partner_first_name: partner };
  const viewer = { name, preview, app_origin: preview ? "https://app.example.test" : null, deals: [current] };
  const access = { viewer, deal: deal.id, preview, writable: !preview, csrf: preview ? null : "test-csrf" };
  const properties = ["Cedar Medical Center", "North Park Offices"].map((name, index) => ({
    property_id: id(index + 2),
    name,
    address: `${index + 1} Example Avenue`,
    size_sf: 3200 + index * 200,
    rate: index ? "$24 per sq ft" : "$26 per sq ft",
    photo_href: null,
  }));
  const date = "2027-01-12";
  return {
    home: {
      viewer,
      deal: current,
      phase_label: "Site selection",
      unread: 1,
      updated_at: "2027-01-05T13:10:00Z",
      next_step: { what: "Confirm your tour of the two shortlisted spaces", due_on: "2027-01-08", owner: author },
      overview: { documents: 2, requested: 1, properties: 2, tours: 1, next_tour: date },
      dates: [
        { label: "loi_expiry", due_on: "2027-01-27" },
        { label: "lease_commencement", due_on: "2027-05-01" },
      ],
    },
    documents: {
      ...access,
      requests: [
        {
          id: id(4),
          label: "Current lease",
          requested_by: author,
          due_on: date,
          state: "requested",
          accepted_types: ["application/pdf", "image/png", "image/jpeg"],
          review_note: null,
          upload: null,
        },
      ],
      documents: ["Suite floor plans.pdf", "Lease comparison.xlsx"].map((label, index) => ({
        release_id: id(5 + index),
        label,
        version_at: "2027-01-04T18:00:00Z",
      })),
    },
    properties: {
      ...access,
      properties: properties.map((property, index) => ({
        ...property,
        release_id: id(7 + index),
        suite_label: index ? "Suite 210" : "Suite 110",
        has_photo: false,
        estimated_monthly_cost: index ? "8100" : null,
        cost_as_of_on: "2027-01-04",
        parking_summary: "On-site parking",
        build_out_contribution: "$40 per sq ft",
        space_notes: "Accessible entrance near the lobby.",
        reactions: index ? [] : [{ author: name, mine: true, reaction: "love", note: "Great location.", tags: [] }],
      })),
    },
    tours: {
      ...access,
      tours: [
        {
          id: id(9),
          tour_plan_id: id(10),
          responses: [],
          itinerary: {
            date,
            time_zone: "America/Chicago",
            stops: properties.map(({ property_id, address }, index) => ({
              property_id,
              address,
              suite: index ? "210" : "110",
              time: index ? "10:30" : "09:30",
              note: "Meet in the lobby.",
            })),
          },
        },
      ],
    },
    website: { viewer, deal_id: deal.id, release_id: id(11), properties },
    messages: {
      viewer,
      deal: current,
      unread: 1,
      composer: preview ? null : { csrf: access.csrf, idempotency_key: id(12) },
      messages: [
        {
          author_kind: "client",
          author: name,
          body: "Can we see both spaces on Tuesday?",
          sent_at: "2027-01-04T20:00:00Z",
        },
        {
          author_kind: "broker",
          author,
          body: "Yes, we’ll start at Cedar Medical Center at 9:30.",
          sent_at: "2027-01-05T13:10:00Z",
        },
      ],
    },
  };
}

const expected = {
  home: "Confirm your tour",
  documents: "Current lease",
  properties: "Cedar Medical Center",
  tours: "Meet in the lobby",
  website: "3,200 sq ft",
  messages: "Can we see both spaces",
};

for (const [width, height, partner] of [
  [320, 640, null],
  [390, 844, "Dell"],
  [1440, 900, "Joe"],
] as const) {
  test(`client and partner navigate the same deal at ${width}px without preview writes`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height } });
    if (width === 390) await page.addInitScript(() => localStorage.setItem("dealroom-theme", "light"));
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.on("requestfailed", (request) => errors.push(request.url()));
    const pages = new Map<string, unknown>();
    const env = {
      APP_ENV: "fixture",
      GIT_SHA: "",
      CLIENT_PORTAL_ORIGIN: origin,
      CLIENT_PORTAL: {
        async fetch(request: Request) {
          const data = pages.get(new URL(request.url).pathname);
          return data
            ? Response.json(data, { headers: { "x-portal-csrf": "proof" } })
            : new Response(null, { status: 404 });
        },
      },
      ASSETS: {
        async fetch(request: Request) {
          const path = new URL(request.url).pathname;
          const asset = assets.get(path) ?? assets.get(`${path}.html`);
          return asset
            ? new Response(new Uint8Array(asset.body), { headers: { "content-type": asset.contentType } })
            : new Response(null, { status: 404 });
        },
      },
    };
    await page.route(`${origin}/**`, async (route) => {
      const request = route.request();
      assert.equal(request.method(), "GET");
      const response = await worker.fetch(new Request(request.url(), { headers: request.headers() }), env);
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()),
      });
    });

    let dashboard = "";
    for (const preview of [false, true]) {
      const prefix = preview ? "/preview" : "";
      const base = `${prefix}/deals/${deal.id}`;
      const content = portalPages(preview, partner);
      pages.clear();
      for (const [key, data] of Object.entries(content)) pages.set(key === "home" ? base : `${base}/${key}`, data);
      await page.goto(origin + base);
      const nav = page.locator('nav[aria-label="Deal sections"]');
      const main = page.locator("main");
      if (!preview) dashboard = (await main.textContent()) ?? "";
      else assert.equal(await main.textContent(), dashboard, "Same home content, counts and dates");
      for (const [section, sample] of Object.entries(expected)) {
        const path = section === "home" ? base : `${base}/${section}`;
        if (section !== "home") {
          const links = section === "documents" ? main : nav;
          const link = links.locator(`a[href="${path}"]`);
          if (section === "website") {
            assert.equal(await link.getAttribute("target"), "_blank");
            await page.goto(origin + path);
          } else {
            await link.click();
            await page.waitForURL(origin + path);
          }
        }
        assert.equal(await nav.locator('[aria-current="page"]').getAttribute("href"), path);
        assert.equal(await page.locator(".portal-preview-banner").isVisible(), preview);
        assert.ok((await main.textContent())?.includes(sample), section);
        const message = partner ? `Message ${partner}` : "Send a message";
        if (section === "home") assert.equal(await main.getByRole("link", { name: message, exact: true }).count(), 1);
        if (section === "properties")
          assert.equal(
            await main.getByRole("link", { name: partner ? `Ask ${partner}` : message, exact: true }).count(),
            1,
          );
        if (section === "messages") assert.equal(await main.getByText(message, { exact: true }).count(), 1);
        if (preview)
          assert.ok(await page.getByText("Partner Preview · Viewing as Example Contact", { exact: true }).isVisible());
        assert.doesNotMatch((await page.locator("body").textContent()) ?? "", /\bbroker\b/i);
        const editable = await main
          .locator("input:not([type=hidden]):enabled, textarea:enabled, button[type=submit]:enabled")
          .count();
        assert.equal(editable > 0, !preview && section !== "home" && section !== "website", section);
        if (section === "documents") assert.equal(await main.locator(`a[href="${prefix}/files/${id(5)}"]`).count(), 1);
        if (preview)
          assert.equal(await page.locator('[href^="/deals"], [action^="/deals"], [href^="/files"]').count(), 0);
        await page.evaluate(() => document.fonts.ready);
        if (shots)
          await page.screenshot({ path: `${shots}/${preview ? "preview" : "client"}-${width}-${section}.png` });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, section);
        assert.ok(
          await nav.getByRole("link").evaluateAll((links) =>
            links.every((link) => {
              const { x, right, height, bottom } = link.getBoundingClientRect();
              return x >= 0 && right <= innerWidth && height >= 44 && bottom <= innerHeight;
            }),
          ),
          section,
        );
      }
      await nav.locator(`a[href="${base}"]`).click();
      await page.waitForURL(origin + base);
      assert.equal(await main.textContent(), dashboard);
    }
    assert.deepEqual(errors, []);
  });
}
