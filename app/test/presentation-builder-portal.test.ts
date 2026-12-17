import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { handlePortalHost } from "../src/portal/shell.ts";
import { toursSection } from "../src/portal/tours.ts";
import { websiteSection } from "../src/portal/website.ts";
import { clientViewNodes, clientViewState } from "../src/ui/client-portal/client-view.ts";
import { mountPresentationBuilderShell } from "../src/ui/presentation/builder-shell.ts";
import { extractListings, type SourcePage } from "../src/ui/presentation/listing.ts";
import type { TourPacketClient } from "../src/ui/presentation/tour-packet-contract.ts";

const deal = "00000000-0000-4000-8000-000000000101";
const release = "00000000-0000-4000-8000-000000000102";
const propertyA = "00000000-0000-4000-8000-000000000103";
const suite1Id = "00000000-0000-4000-8000-000000000104";
const suite2Id = "00000000-0000-4000-8000-000000000105";
const crop1 = "00000000-0000-4000-8000-000000000106";
const crop2 = "00000000-0000-4000-8000-000000000107";
const tourPlanId = "00000000-0000-4000-8000-000000000108";
const itineraryId = "00000000-0000-4000-8000-000000000109";
const packetDigest = "a".repeat(64);

test("Client Portal website renders branded multi-suite presentation with bound media, citations, feedback, and escaped text", () => {
  const html = websiteSection({
    deal_id: deal,
    release_id: release,
    viewer: {
      name: "Dr. Example",
      preview: false,
      app_origin: "https://app.example.test",
      deals: [{ id: deal, name: "Example Dental Relocation", has_website: true }],
    },
    properties: [
      {
        property_id: propertyA,
        name: "100 Medical Park",
        address: "100 Medical Park",
        size_sf: 2400,
        rate: "$32/SF NNN",
        photo_href: `/deals/${deal}/website/photos/${propertyA}?release=${release}`,
      },
    ],
    presentation: {
      release_id: release,
      template_version: 1,
      brand: {
        name: "Example Medical Advisory <script>alert(1)</script>",
        disclosure: "Independent brokerage disclosure <b>escaped</b>.",
        primaryColor: "#14213d",
        accentColor: "#d97706",
      },
      candidates: [
        {
          id: suite1Id,
          propertyId: propertyA,
          identity: {
            address: { street: "100 Medical Park", city: "Austin", region: "TX", postalCode: "78701" },
            suite: "200",
          },
          offering: "lease",
          facts: {
            offeredArea: {
              state: "sourced",
              value: { amount: 2400, unit: "sq_ft" },
              evidence: [{ provider: "CoStar", reportDate: "2026-12-01", page: 2 }],
            },
            leaseRate: {
              state: "sourced",
              value: { amount: 32, unit: "USD_per_sq_ft", period: "year", basis: "nnn" },
              evidence: [{ provider: "CoStar", reportDate: "2026-12-01", page: 2 }],
            },
          },
          media: [
            { cropId: crop1, kind: "photo", href: `/deals/${deal}/media/${crop1}?release=${release}` },
            { cropId: crop2, kind: "floor_plan", href: "https://evil.example.test/leak.png" },
          ],
          websiteNote: "Ground floor suite <img src=x onerror=alert(1)> near parking.",
        },
        {
          id: suite2Id,
          propertyId: propertyA,
          identity: {
            address: { street: "100 Medical Park", city: "Austin", region: "TX", postalCode: "78701" },
            suite: "310",
          },
          offering: "lease",
          facts: {
            offeredArea: {
              state: "sourced",
              value: { amount: 3100, unit: "sq_ft" },
              evidence: [{ provider: "CoStar", reportDate: "2026-12-01", page: 3 }],
            },
          },
          media: [{ cropId: crop2, kind: "photo", href: `/deals/${deal}/media/${crop2}?release=${release}` }],
        },
      ],
    },
  });

  const { document } = new JSDOM(html).window;
  assert.equal(document.querySelectorAll("script, img[onerror], b").length, 0);
  const cards = [...document.querySelectorAll("[data-presentation-candidate]")];
  assert.equal(cards.length, 2);
  assert.equal(cards[0]?.getAttribute("data-presentation-candidate"), suite1Id);
  assert.equal(cards[1]?.getAttribute("data-presentation-candidate"), suite2Id);
  assert.match(cards[0]?.textContent ?? "", /100 Medical Park, Suite 200/);
  assert.match(cards[1]?.textContent ?? "", /100 Medical Park, Suite 310/);
  assert.match(cards[0]?.textContent ?? "", /2,400 SF/);
  assert.match(cards[0]?.textContent ?? "", /CoStar/);
  assert.match(cards[0]?.textContent ?? "", /<img src=x onerror=alert\(1\)>/);
  assert.deepEqual(
    [...document.images].map((img) => img.getAttribute("src")),
    [`/deals/${deal}/media/${crop1}?release=${release}`, `/deals/${deal}/media/${crop2}?release=${release}`],
  );
  assert.equal(document.querySelector(`a[href="/deals/${deal}/properties"]`)?.textContent, "Share feedback");
  assert.match(document.body.textContent ?? "", /Example Medical Advisory <script>alert\(1\)<\/script>/);
  assert.match(document.body.textContent ?? "", /Independent brokerage disclosure <b>escaped<\/b>\./);
});

test("Client Portal website keeps legacy rendering unchanged when presentation is null", () => {
  const html = websiteSection({
    deal_id: deal,
    release_id: release,
    presentation: null,
    viewer: {
      name: "Dr. Example",
      preview: false,
      app_origin: "https://app.example.test",
      deals: [{ id: deal, name: "Legacy Deal", has_website: true }],
    },
    properties: [
      {
        property_id: propertyA,
        name: "Legacy Suite",
        address: "50 Legacy Blvd",
        size_sf: 1800,
        rate: "$28/SF",
        photo_href: `/deals/${deal}/website/photos/${propertyA}?release=${release}`,
      },
    ],
  });
  const { document } = new JSDOM(html).window;
  assert.equal(document.querySelectorAll("[data-presentation-candidate]").length, 0);
  assert.match(document.body.textContent ?? "", /Legacy Suite/);
  assert.match(document.body.textContent ?? "", /1,800 sq ft/);
  assert.equal(
    document.images[0]?.getAttribute("src"),
    `/deals/${deal}/website/photos/${propertyA}?release=${release}`,
  );
});

test("Client Portal tours renders enriched tour presentation, bound packet_href download, RSVP form, and legacy fallback", () => {
  const packetHref = `/deals/${deal}/tours/${itineraryId}/packet?pdf=${packetDigest}`;
  const html = toursSection({
    deal,
    preview: false,
    writable: true,
    csrf: "csrf-token",
    tours: [
      {
        id: itineraryId,
        tour_plan_id: tourPlanId,
        itinerary: {
          date: "2026-12-22",
          time_zone: "America/Chicago",
          stops: [
            {
              property_id: propertyA,
              address: "100 Medical Park",
              suite: "200",
              time: "09:30",
              note: "Meet in lobby",
            },
          ],
        },
        responses: [],
        presentation: {
          release_id: release,
          template_version: 1,
          brand: {
            name: "Example Practice",
            disclosure: "Tour disclosure <em>safe</em>",
            primaryColor: "#14213d",
            accentColor: "#d97706",
          },
          packet_href: packetHref,
          candidates: [
            {
              id: suite1Id,
              propertyId: propertyA,
              identity: {
                address: { street: "100 Medical Park", city: "Austin", region: "TX", postalCode: "78701" },
                suite: "200",
              },
              offering: "lease",
              facts: {
                offeredArea: {
                  state: "sourced",
                  value: { amount: 2400, unit: "sq_ft" },
                  evidence: [{ provider: "CoStar", page: 2 }],
                },
              },
              media: [{ cropId: crop1, kind: "photo", href: `/deals/${deal}/media/${crop1}?release=${release}` }],
            },
          ],
        },
      },
    ],
  });
  const { document } = new JSDOM(html).window;
  assert.equal(document.querySelectorAll("em").length, 0);
  const packetLink = document.querySelector<HTMLAnchorElement>(`a[href="${packetHref}"]`);
  assert.ok(packetLink, "renders bound tour packet download link");
  assert.equal(document.images[0]?.getAttribute("src"), `/deals/${deal}/media/${crop1}?release=${release}`);
  assert.match(document.body.textContent ?? "", /2,400 SF/);
  assert.ok(document.querySelector(`form[action="/deals/${deal}/tours/${tourPlanId}/response"]`));
  assert.ok(document.querySelector('button[value="confirmed"]'));

  const legacyHtml = toursSection({
    deal,
    preview: false,
    writable: true,
    csrf: "csrf-token",
    tours: [
      {
        id: itineraryId,
        tour_plan_id: tourPlanId,
        itinerary: {
          date: "2026-12-22",
          time_zone: "America/Chicago",
          stops: [{ property_id: propertyA, address: "50 Legacy Blvd", suite: null, time: "10:00", note: null }],
        },
        responses: [],
        presentation: null,
      },
    ],
  });
  const legacyDoc = new JSDOM(legacyHtml).window.document;
  assert.equal(legacyDoc.querySelector(".portal-packet-download"), null);
  assert.match(legacyDoc.body.textContent ?? "", /50 Legacy Blvd/);
});

test("Client Portal tours matches distinct suites sharing one property_id in stop order", () => {
  const packetHref = `/deals/${deal}/tours/${itineraryId}/packet?pdf=${packetDigest}`;
  const html = toursSection({
    deal,
    preview: false,
    writable: true,
    csrf: "csrf-token",
    tours: [
      {
        id: itineraryId,
        tour_plan_id: tourPlanId,
        itinerary: {
          date: "2026-12-22",
          time_zone: "America/Chicago",
          stops: [
            { property_id: propertyA, address: "100 Medical Park", suite: null, time: "09:00", note: null },
            { property_id: propertyA, address: "100 Medical Park", suite: null, time: "10:00", note: null },
          ],
        },
        responses: [],
        presentation: {
          release_id: release,
          template_version: 1,
          brand: {
            name: "Example Practice",
            primaryColor: "#14294A",
            accentColor: "#D96B27",
          },
          packet_href: packetHref,
          candidates: [
            {
              id: suite1Id,
              propertyId: propertyA,
              identity: { address: { street: "100 Medical Park" }, suite: "200" },
              offering: "lease",
              facts: {
                offeredArea: {
                  state: "sourced",
                  value: { amount: 2400, unit: "sq_ft" },
                  evidence: [{ provider: "CoStar", page: 2 }],
                },
              },
              media: [{ cropId: crop1, kind: "photo", href: `/deals/${deal}/media/${crop1}?release=${release}` }],
            },
            {
              id: suite2Id,
              propertyId: propertyA,
              identity: { address: { street: "100 Medical Park" }, suite: "310" },
              offering: "lease",
              facts: {
                offeredArea: {
                  state: "sourced",
                  value: { amount: 3100, unit: "sq_ft" },
                  evidence: [{ provider: "CoStar", page: 3 }],
                },
              },
              media: [{ cropId: crop2, kind: "photo", href: `/deals/${deal}/media/${crop2}?release=${release}` }],
            },
          ],
        },
      },
    ],
  });
  const { document } = new JSDOM(html).window;
  const stops = [...document.querySelectorAll(".portal-tours ol > li")];
  assert.equal(stops.length, 2);
  assert.match(stops[0]?.textContent ?? "", /2,400 SF/);
  assert.match(stops[1]?.textContent ?? "", /3,100 SF/);
  assert.deepEqual(
    [...document.images].map((img) => img.getAttribute("src")),
    [`/deals/${deal}/media/${crop1}?release=${release}`, `/deals/${deal}/media/${crop2}?release=${release}`],
  );
});

test("Client Portal shell allows scoped presentation media and tour packet routes and blocks malformed queries", async () => {
  const origin = "https://portal.example.test";
  const forwarded: string[] = [];
  const env = {
    CLIENT_PORTAL: {
      async fetch(request: Request) {
        forwarded.push(new URL(request.url).pathname + new URL(request.url).search);
        return new Response("ok", { status: 200, headers: { "Content-Type": "application/octet-stream" } });
      },
    },
    ASSETS: {
      async fetch() {
        return new Response(await readFile(new URL("../portal/deal.html", import.meta.url), "utf8"));
      },
    },
  };

  for (const path of [
    `/deals/${deal}/media/${crop1}?release=${release}`,
    `/preview/deals/${deal}/media/${crop1}?release=${release}`,
    `/deals/${deal}/tours/${itineraryId}/packet?pdf=${packetDigest}`,
    `/preview/deals/${deal}/tours/${itineraryId}/packet?pdf=${packetDigest}`,
  ]) {
    const res = await handlePortalHost(new Request(`${origin}${path}`), env);
    assert.equal(res.status, 200, `allows ${path}`);
  }
  assert.equal(forwarded.length, 4);

  for (const bad of [
    `/deals/${deal}/media/${crop1}`,
    `/deals/${deal}/media/${crop1}?release=not-a-uuid`,
    `/deals/${deal}/tours/${itineraryId}/packet`,
    `/deals/${deal}/tours/${itineraryId}/packet?pdf=short`,
  ]) {
    const res = await handlePortalHost(new Request(`${origin}${bad}`), env);
    assert.equal(res.status, 404, `rejects ${bad}`);
  }
});

test("extractListings applies approved heading aliases with exact provider, heading, and compatible unit only", () => {
  const page: SourcePage = {
    page: 1,
    width: 612,
    height: 792,
    spans: [
      { text: "CoStar Market Report", box: { x: 20, y: 20, width: 200, height: 14 } },
      { text: "Property Address", box: { x: 20, y: 60, width: 120, height: 12 } },
      { text: "Net Usable", box: { x: 180, y: 60, width: 80, height: 12 } },
      { text: "Rental Rate", box: { x: 280, y: 60, width: 80, height: 12 } },
      { text: "100 Medical Park, Austin, TX 78701", box: { x: 20, y: 80, width: 150, height: 12 } },
      { text: "2,400 SF", box: { x: 180, y: 80, width: 70, height: 12 } },
      { text: "$32/SF/yr NNN", box: { x: 280, y: 80, width: 90, height: 12 } },
    ],
    images: [],
    drawing: null,
  };
  const file = { documentId: "00000000-0000-4000-8000-000000000201", digest: "b".repeat(64) };

  const withoutAlias = extractListings([page], file);
  assert.equal(withoutAlias.rows[0]?.facts.offeredArea, undefined);

  const withAlias = extractListings([page], file, [
    { provider: "CoStar", heading: "Net Usable", field: "offeredArea", unit: "sq_ft" },
  ]);
  assert.equal(withAlias.rows[0]?.facts.offeredArea?.state, "sourced");
  if (withAlias.rows[0]?.facts.offeredArea?.state === "sourced") {
    assert.deepEqual(withAlias.rows[0].facts.offeredArea.value, { amount: 2400, unit: "sq_ft" });
  }

  // Wrong provider or incompatible unit is ignored and never relaxes field invariants.
  const wrongProvider = extractListings([page], file, [
    { provider: "LoopNet", heading: "Net Usable", field: "offeredArea", unit: "sq_ft" },
  ]);
  assert.equal(wrongProvider.rows[0]?.facts.offeredArea, undefined);

  const incompatibleUnit = extractListings([page], file, [
    { provider: "CoStar", heading: "Net Usable", field: "offeredArea", unit: "acre" },
  ]);
  assert.equal(incompatibleUnit.rows[0]?.facts.offeredArea, undefined);
});

test("Composed Manage builder shell supports media approval, website sharing approval gate, tour publish, and Shared items release state", async () => {
  const { window } = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://app.example.test/deals" });
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevEl = globalThis.Element;
  const prevHtmlEl = globalThis.HTMLElement;
  const prevEvent = globalThis.CustomEvent;
  Object.defineProperty(globalThis, "document", { configurable: true, value: window.document });
  Object.defineProperty(globalThis, "window", { configurable: true, value: window });
  Object.defineProperty(globalThis, "Element", { configurable: true, value: window.Element });
  Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: window.HTMLElement });
  Object.defineProperty(globalThis, "CustomEvent", { configurable: true, value: window.CustomEvent });

  const digestHash = "c".repeat(64);
  const stopId = "00000000-0000-4000-8000-000000000301";
  const partyId = "00000000-0000-4000-8000-000000000302";
  const propReleaseId = "00000000-0000-4000-8000-000000000303";
  let draftRevision = 1;
  let cropApproval: "held" | "website" | "tour" | "both" = "held";
  let publishedWebsite = false;
  let publishedTour = false;
  const publishCalls: unknown[] = [];
  const editCalls: unknown[] = [];

  const currentDraft = () => ({
    revision: draftRevision,
    properties: [{ id: propertyA, address: "100 Medical Park", name: "Medical Park" }],
    presentation: {
      brand: { kind: "practice" as const },
      websiteOrder: [suite1Id],
      candidates: {
        [suite1Id]: {
          id: suite1Id,
          propertyId: propertyA,
          source: { kind: "partner" as const, rowKey: "k1", attestation: "Partner entry" },
          identity: { address: { street: "100 Medical Park", city: "Austin", region: "TX" }, suite: "200" },
          offering: "lease" as const,
          facts: {},
          media: [{ cropId: crop1, kind: "photo" as const, approval: cropApproval }],
        },
      },
      tour: {
        target: { date: "2026-12-22", timeZone: "America/Chicago" },
        stops: [
          { id: stopId, candidateId: suite1Id, appointmentLocal: "09:30", destination: { state: "pending" as const } },
        ],
      },
    },
  });

  const fetchImpl = async (path: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? "GET";
    if (path.endsWith("/presentation") && method === "GET") return Response.json(currentDraft());
    if (path.endsWith("/presentation") && method === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}"));
      editCalls.push(body);
      if (body.command === "applyPresentationEdits") {
        for (const op of body.operations) {
          if (op.op === "setMediaApproval") cropApproval = op.approval;
        }
        draftRevision += 1;
      }
      return Response.json({ revision: draftRevision, presentation: currentDraft().presentation });
    }
    if (path.endsWith("/presentation/guidance")) {
      return Response.json({ suggestions: [], reviews: [], current: [] });
    }
    if (path.endsWith("/presentation/publication")) {
      return Response.json({
        website: publishedWebsite
          ? {
              releaseId: release,
              websiteRevision: 1,
              draftRevision,
              url: `https://portal.example.test/w/${release}`,
            }
          : null,
        tours: publishedTour
          ? [
              {
                planId: tourPlanId,
                releaseId: release,
                itineraryId,
                planRevision: 1,
                draftRevision,
                pdf: packetDigest,
              },
            ]
          : [],
        sharedProperties: publishedWebsite ? [{ propertyId: propertyA, releaseId: propReleaseId }] : [],
      });
    }
    if (path.endsWith("/presentation/review")) {
      const body = JSON.parse(String(init?.body ?? "{}"));
      if (body.kind === "website") {
        return Response.json({
          kind: "website",
          target: { kind: "website", revision: draftRevision, digest: digestHash, websiteBase: null },
          projection: {
            schemaVersion: 1,
            templateVersion: 1,
            brand: {
              name: "Example Practice Advisors",
              disclosure: "Independent brokerage disclosure.",
              primaryColor: "#1b4332",
              accentColor: "#c97a2b",
            },
            assets: [],
            kind: "website",
            candidates: [
              {
                id: suite1Id,
                propertyId: propertyA,
                identity: { address: { street: "100 Medical Park" }, suite: "200" },
                offering: "lease",
                facts: {},
                media: [],
              },
            ],
            compatibility: [{ propertyId: propertyA, candidateId: suite1Id }],
          },
          audience: [{ partyId, name: "Dr. Example" }],
          sharing: [{ propertyId: propertyA, label: "100 Medical Park", alreadyShared: false }],
          url: null,
        });
      }
      return Response.json({
        kind: "tour",
        target: {
          kind: "tour",
          revision: draftRevision,
          digest: digestHash,
          planBase: null,
          tourReleaseBase: null,
          pdf: body.pdf,
        },
        timeZone: "America/Chicago",
        stops: [{ stopId, candidateId: suite1Id, propertyId: propertyA, appointmentLocal: "09:30" }],
        candidates: [
          {
            id: suite1Id,
            propertyId: propertyA,
            identity: { address: { street: "100 Medical Park" }, suite: "200" },
            offering: "lease",
            facts: {},
            media: [],
          },
        ],
        audience: [{ partyId, name: "Dr. Example" }],
      });
    }
    if (path.endsWith("/presentation/publish")) {
      const body = JSON.parse(String(init?.body ?? "{}"));
      publishCalls.push(body);
      if (body.target.kind === "website") {
        publishedWebsite = true;
        return Response.json({
          kind: "website",
          releaseId: release,
          websiteRevision: 1,
          url: `https://portal.example.test/w/${release}`,
          propertyReleaseIds: [propReleaseId],
        });
      }
      publishedTour = true;
      return Response.json({
        kind: "tour",
        releaseId: release,
        itineraryId,
        planId: tourPlanId,
        planRevision: 1,
        pdf: body.target.pdf,
      });
    }
    if (path.includes("/api/engine/doc/")) {
      return Response.json({
        skill: "presentation",
        title: "Presentation",
        conversation_id: null,
        state: "not_started",
      });
    }
    return Response.json({}, { status: 404 });
  };

  const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
  const computedPdfDigest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", pdfBytes)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  const packetClient: TourPacketClient = {
    async generate() {
      return {
        schemaVersion: 1,
        templateVersion: 1,
        draftRevision,
        contentDigest: digestHash,
        pdfSha256: computedPdfDigest,
        byteLength: pdfBytes.byteLength,
        pageCount: 2,
        filename: "tour-2026-12-22.pdf",
        previewPath: "/preview.pdf",
        downloadPath: "/download.pdf",
        routeStatus: "none",
        stopCount: 1,
        missingPhotoStopPositions: [],
        generatedDate: "2026-12-22",
      };
    },
    async fetchPdf() {
      return pdfBytes;
    },
  };

  const prevCreateUrl = window.URL.createObjectURL;
  const prevRevokeUrl = window.URL.revokeObjectURL;
  window.URL.createObjectURL = () => "blob:tour-packet";
  window.URL.revokeObjectURL = () => {};

  async function waitFor(predicate: () => boolean, label: string) {
    for (let step = 0; step < 200; step += 1) {
      if (predicate()) return;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    assert.fail(`Timed out waiting for ${label}`);
  }

  const host = window.document.createElement("div");
  window.document.body.append(host);
  const controller = mountPresentationBuilderShell(host, { deal, fetchImpl, packetClient, title: "Example Deal" });
  try {
    await controller.workspace.load();

    // 1. Partner approves crop via setMediaApproval and Website preview shows approved crop URL and approved brand
    const approvalSelect = host.querySelector<HTMLSelectElement>(`[data-media-approval="${crop1}"]`);
    assert.ok(approvalSelect);
    assert.equal(approvalSelect.value, "held");
    approvalSelect.value = "both";
    approvalSelect.dispatchEvent(new window.Event("change"));
    await waitFor(() => cropApproval === "both", "media approval save");
    assert.equal(cropApproval, "both");
    assert.equal(editCalls.length, 1);

    controller.selectTab("website");
    await waitFor(
      () =>
        host.querySelector('[data-builder-panel="website"] .website-brand')?.textContent ===
        "Example Practice Advisors",
      "approved brand in website preview",
    );
    const websitePanel = host.querySelector('[data-builder-panel="website"]');
    assert.equal(
      websitePanel?.querySelector(".website-card img")?.getAttribute("src"),
      `/api/engine/deals/${deal}/presentation/crops/${crop1}`,
    );
    assert.equal(
      websitePanel?.querySelector<HTMLElement>(".presentation-website")?.style.getPropertyValue("--website-brand"),
      "#1b4332",
    );
    assert.doesNotMatch(websitePanel?.querySelector(".website-brand")?.textContent ?? "", /DoctorCRE/);

    // 2. Website review requires explicit sharing approval before Publish is enabled
    controller.selectTab("publish");
    const reviewWebsiteBtn = host.querySelector<HTMLButtonElement>("[data-review-website]");
    assert.ok(reviewWebsiteBtn);
    reviewWebsiteBtn.click();
    await waitFor(() => Boolean(host.querySelector("[data-publish-website]")), "website review");
    const publishWebsiteBtn = host.querySelector<HTMLButtonElement>("[data-publish-website]");
    const approveSharing = host.querySelector<HTMLInputElement>("[data-approve-sharing]");
    assert.ok(publishWebsiteBtn && approveSharing);
    assert.equal(approveSharing.checked, false);
    assert.equal(publishWebsiteBtn.disabled, true, "publish refused until sharing approval checkbox is checked");

    approveSharing.checked = true;
    approveSharing.dispatchEvent(new window.Event("change"));
    assert.equal(publishWebsiteBtn.disabled, false);
    publishWebsiteBtn.click();
    await waitFor(
      () =>
        publishedWebsite && /Published website/.test(host.querySelector("[data-version-banner]")?.textContent ?? ""),
      "website publish",
    );
    assert.equal(publishedWebsite, true);
    const bannerText = host.querySelector("[data-version-banner]")?.textContent ?? "";
    assert.match(bannerText, /Published website/);
    assert.doesNotMatch(bannerText, /rev \d|\/w\//i);

    // 3. Tour packet preview unlocks Tour review & publish
    const reviewTourBtn = host.querySelector<HTMLButtonElement>("[data-review-tour]");
    assert.ok(reviewTourBtn);
    assert.equal(reviewTourBtn.disabled, true, "tour review waits for verified packet digest");
    host.querySelector<HTMLButtonElement>("[data-packet-preview]")?.click();
    await waitFor(() => !reviewTourBtn.disabled, "tour packet preview digest");
    assert.equal(reviewTourBtn.disabled, false);
    reviewTourBtn.click();
    await waitFor(() => Boolean(host.querySelector("[data-publish-tour]")), "tour review");
    const publishTourBtn = host.querySelector<HTMLButtonElement>("[data-publish-tour]");
    assert.ok(publishTourBtn);
    publishTourBtn.click();
    await waitFor(() => publishedTour && publishCalls.length === 2, "tour publish");
    assert.equal(publishedTour, true);
    assert.equal(publishCalls.length, 2);

    // 4. Shared items reflects live website revision, shared feedback properties, and tour packet PDF
    const sharedState = clientViewState(deal, "", [
      null,
      null,
      {
        tours: [
          {
            planned_on: "2026-12-22",
            revisions: [
              {
                id: itineraryId,
                release_id: release,
                itinerary: {
                  date: "2026-12-22",
                  stops: [{ address: "100 Medical Park", suite: "200", time: "09:30", note: "" }],
                },
              },
            ],
          },
        ],
      },
      null,
      {
        website: {
          releaseId: release,
          websiteRevision: 1,
          draftRevision,
          url: `https://portal.example.test/w/${release}`,
        },
        tours: [
          {
            planId: tourPlanId,
            releaseId: release,
            itineraryId,
            planRevision: 1,
            draftRevision,
            pdf: packetDigest,
          },
        ],
        sharedProperties: [{ propertyId: propertyA, releaseId: propReleaseId }],
      },
    ]);
    const summaryHost = window.document.createElement("div");
    summaryHost.append(...clientViewNodes(sharedState));
    const summaryText = summaryHost.textContent ?? "";
    assert.match(summaryText, /Published/);
    assert.match(summaryText, /1 feedback property/);
    assert.match(summaryText, /Tour packet ready/);
    assert.doesNotMatch(summaryText, /aaaaaaaa|rev \d/i);
  } finally {
    controller.dispose();
    window.URL.createObjectURL = prevCreateUrl;
    window.URL.revokeObjectURL = prevRevokeUrl;
    Object.defineProperty(globalThis, "document", { configurable: true, value: prevDoc });
    Object.defineProperty(globalThis, "window", { configurable: true, value: prevWin });
    Object.defineProperty(globalThis, "Element", { configurable: true, value: prevEl });
    Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: prevHtmlEl });
    Object.defineProperty(globalThis, "CustomEvent", { configurable: true, value: prevEvent });
  }
});

test("Builder tour preview flags overlapping appointment times consistently with tour-editor", async () => {
  const { window } = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://app.example.test/deals" });
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevEl = globalThis.Element;
  const prevHtmlEl = globalThis.HTMLElement;
  const prevEvent = globalThis.CustomEvent;
  Object.defineProperty(globalThis, "document", { configurable: true, value: window.document });
  Object.defineProperty(globalThis, "window", { configurable: true, value: window });
  Object.defineProperty(globalThis, "Element", { configurable: true, value: window.Element });
  Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: window.HTMLElement });
  Object.defineProperty(globalThis, "CustomEvent", { configurable: true, value: window.CustomEvent });

  const stop1 = "00000000-0000-4000-8000-000000000401";
  const stop2 = "00000000-0000-4000-8000-000000000402";
  const fetchImpl = async (path: string): Promise<Response> => {
    if (path.endsWith("/presentation")) {
      return Response.json({
        revision: 1,
        properties: [{ id: propertyA, address: "100 Medical Park", name: "Medical Park" }],
        presentation: {
          brand: { kind: "practice" },
          websiteOrder: [suite1Id, suite2Id],
          candidates: {
            [suite1Id]: {
              id: suite1Id,
              propertyId: propertyA,
              source: { kind: "partner", rowKey: "s1", attestation: "Partner entry" },
              identity: { address: { street: "100 Medical Park" }, suite: "200" },
              offering: "lease",
              facts: {},
              media: [],
            },
            [suite2Id]: {
              id: suite2Id,
              propertyId: propertyA,
              source: { kind: "partner", rowKey: "s2", attestation: "Partner entry" },
              identity: { address: { street: "100 Medical Park" }, suite: "310" },
              offering: "lease",
              facts: {},
              media: [],
            },
          },
          tour: {
            target: { date: "2026-12-22", timeZone: "America/Chicago" },
            stops: [
              {
                id: stop1,
                candidateId: suite1Id,
                appointmentLocal: "09:00",
                visitMinutes: 30,
                destination: { state: "pending" },
              },
              {
                id: stop2,
                candidateId: suite2Id,
                appointmentLocal: "09:15",
                visitMinutes: 30,
                destination: { state: "pending" },
              },
            ],
          },
        },
      });
    }
    if (path.endsWith("/presentation/guidance")) return Response.json({ suggestions: [], reviews: [], current: [] });
    if (path.endsWith("/presentation/publication"))
      return Response.json({ website: null, tours: [], sharedProperties: [] });
    if (path.includes("/api/engine/doc/")) {
      return Response.json({
        skill: "presentation",
        title: "Presentation",
        conversation_id: null,
        state: "not_started",
      });
    }
    return Response.json({}, { status: 404 });
  };

  const host = window.document.createElement("div");
  window.document.body.append(host);
  const controller = mountPresentationBuilderShell(host, { deal, fetchImpl });
  try {
    await controller.workspace.load();
    controller.selectTab("tour");
    const refreshBtn = host.querySelector<HTMLButtonElement>("[data-refresh-route]");
    assert.ok(refreshBtn);
    refreshBtn.click();
    for (let step = 0; step < 100; step += 1) {
      if (host.querySelector(".ptour-alert")) break;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    assert.match(host.querySelector(".ptour-alert")?.textContent ?? "", /Schedule issues/);
    assert.match(host.querySelector(".ptour-alert")?.textContent ?? "", /overlap/i);
  } finally {
    controller.dispose();
    Object.defineProperty(globalThis, "document", { configurable: true, value: prevDoc });
    Object.defineProperty(globalThis, "window", { configurable: true, value: prevWin });
    Object.defineProperty(globalThis, "Element", { configurable: true, value: prevEl });
    Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: prevHtmlEl });
    Object.defineProperty(globalThis, "CustomEvent", { configurable: true, value: prevEvent });
  }
});
