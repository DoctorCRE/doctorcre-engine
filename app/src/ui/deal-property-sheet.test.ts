/// <reference types="node" />
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

async function loadSheetModule() {
  const compiled = await build({
    entryPoints: [new URL("./deal-property-sheet.tsx", import.meta.url).pathname],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    packages: "external",
    jsx: "automatic",
    logLevel: "silent",
  });
  const output = compiled.outputFiles[0];
  assert.ok(output);
  const moduleBag: { exports: unknown } = { exports: {} };
  new Function("require", "module", "exports", output.text)(
    createRequire(import.meta.url),
    moduleBag,
    moduleBag.exports,
  );
  // The CommonJS exports come from the esbuild entry point above.
  return moduleBag.exports as typeof import("./deal-property-sheet.tsx");
}

test("property sheet renders tour-packet sections, contacts, suites, lockbox notes, debrief, lease, and offers", async () => {
  const { DealPropertySheet } = await loadSheetModule();
  const markup = renderToStaticMarkup(
    createElement(DealPropertySheet, {
      titleId: "dealPropertyDialogTitle",
      photoUrl: "/api/engine/deals/deal-1/client-website/photos/prop-1",
      onClose: () => {},
      property: {
        id: "prop-1",
        name: "Example Medical Plaza",
        address: "100 Example Parkway, Austin, TX",
        building_type: "Medical Office",
        building_class: "A",
        year_built: 2018,
        stories: 3,
        latitude: 30.267153,
        longitude: -97.743057,
        has_photo: true,
        toured: true,
        toured_at: "2026-11-20T16:30:00.000Z",
        suites: [
          { label: "Suite 105", floor: 1, area_sf: 1800, area_basis: "usable", condition: "Shell" },
          { label: "Suite 210", floor: 2, area_sf: 2450.5, area_basis: "rentable", condition: "2nd gen dental" },
        ],
        contacts: [
          {
            party_id: "p-1",
            name: "Example Listing Agent",
            kind: "listing_agent",
            source: "CoStar",
            email: "agent@example.test",
            phone: "+12025550110 x205",
          },
          {
            party_id: "p-2",
            name: "Example Property Owner",
            kind: "owner",
            source: "LoopNet",
            email: null,
            phone: null,
          },
        ],
        website_facts: { size_sf: 2450, rate: "$34/SF NNN" },
        tour_plan_notes: {
          tour_id: "tour-1",
          planned_on: "2026-11-20",
          planned_start_time: "10:30",
          notes: "Lockbox 4421 on east entry\nCheck plumbing risers",
        },
        tour_feedback: ["Parking lot felt easy to access."],
        notes: ["Lobby needs wider entry doors."],
        lease_terms: {
          version: 1,
          executed_on: "2026-11-18",
          commencement_on: "2027-01-01",
          expiration_on: "2037-01-01",
          rent_per_sf_yr: 32,
          nnn_per_sf_yr: 11.5,
          term_months: 120,
          ti_per_sf: 50,
          free_rent_months: 3,
          escalation_pct: 3,
          rent_starts_on: "2027-04-01",
          rent_days_after_delivery: 90,
          expense_structure: "NNN",
          other_terms: "Two 5-year renewal options.",
        },
      },
      offers: [
        {
          id: "off-2",
          round: 2,
          status: "countered",
          from_party_name: "Example Listing Agent",
          from_role_label: "Listing agent",
          offered_at: "2026-11-22T15:00:00.000Z",
          expires_on: "2026-11-29",
          rent_per_sf_yr: 34,
          nnn_per_sf_yr: 12,
          term_months: 120,
          ti_per_sf: 55,
          free_rent_months: 4,
          escalation_pct: 2.5,
          commencement_on: "2027-02-01",
          commencement_days_after_delivery: null,
          submarket_condition: "Tight medical inventory",
          other_terms: "Exclusivity for general dentistry.",
          claims: [
            {
              claim_type_label: "Floor rent",
              quote: "Landlord holds $33 floor",
              note: "Confirmed by phone",
            },
          ],
        },
      ],
      initialDebrief: {
        status: "ready",
        notes: ["Strong corner visibility.", "Lobby needs wider entry doors."],
        reactions: [
          {
            respondent: "Dr. Example",
            reaction: "love",
            note: "Great patient drop-off",
            tags: ["Parking", "Natural light"],
          },
        ],
      },
    }),
  );
  const { document } = new JSDOM(markup).window;

  assert.equal(document.getElementById("dealPropertyDialogTitle")?.textContent, "Example Medical Plaza");
  assert.ok(document.querySelector('button[aria-label="Close"]'));
  assert.equal(
    document.querySelector('a[aria-label="Open in Maps"]')?.getAttribute("href"),
    "https://www.google.com/maps/search/?api=1&query=30.267153,-97.743057",
  );
  assert.equal(
    document.querySelector("img.dps-photo")?.getAttribute("src"),
    "/api/engine/deals/deal-1/client-website/photos/prop-1",
  );

  const text = document.body.textContent ?? "";
  for (const expected of [
    "100 Example Parkway, Austin, TX",
    "Toured Nov 20, 2026",
    "Round 2 · Countered",
    "Medical Office",
    "2018",
    "2,450 SF",
    "$34/SF NNN",
    "2 suites · 4,250.5 SF",
    "Listing agent",
    "Example Listing Agent",
    "CoStar",
    "LoopNet",
    "Suite 105",
    "Suite 210",
    "2nd gen dental",
    "10:30 AM",
    "Lockbox 4421 on east entry",
    "Parking lot felt easy to access.",
    "Strong corner visibility.",
    "Dr. Example",
    "Love",
    "Great patient drop-off",
    "Natural light",
    "Current lease",
    "Two 5-year renewal options.",
    "$34.00",
    "Exclusivity for general dentistry.",
    "Landlord holds $33 floor",
    "Lobby needs wider entry doors.",
  ]) {
    assert.ok(text.includes(expected), `expected property sheet to include "${expected}"`);
  }

  assert.equal(
    document.querySelector('a[href="mailto:agent@example.test"]')?.textContent?.trim(),
    "agent@example.test",
  );
  assert.equal(
    document.querySelector('a[href="tel:+12025550110;ext=205"]')?.textContent?.trim(),
    "(202) 555-0110 x205",
  );

  const debriefSection = document.querySelector('section[aria-label="Tour logistics and debrief"]');
  assert.ok(debriefSection);
  assert.equal(
    debriefSection.textContent?.includes("Lobby needs wider entry doors."),
    false,
    "debrief notes already in property.notes are deduplicated",
  );

  // Header status pills are the single home for toured date and latest offer; specs grid does not repeat them.
  const specLabels = [...document.querySelectorAll(".dps-specs dt")].map((node) => node.textContent?.trim());
  assert.equal(specLabels.includes("Last toured"), false, "Last toured is not duplicated in key specifications");
  assert.equal(specLabels.includes("Latest offer"), false, "Latest offer is not duplicated in key specifications");
  assert.equal(text.match(/Round 2 · Countered/g)?.length, 1, "latest offer summary is not repeated");
  assert.equal(text.match(/100 Example Parkway, Austin, TX/g)?.length, 1, "address appears once");
});

test("property sheet renders honest empty states without broken img or fabricated facts", async () => {
  const { DealPropertySheet } = await loadSheetModule();
  const markup = renderToStaticMarkup(
    createElement(DealPropertySheet, {
      titleId: "dealPropertyDialogTitle",
      photoUrl: null,
      onClose: () => {},
      property: {
        id: "prop-2",
        name: null,
        address: "200 Example Lane, Austin, TX",
        has_photo: false,
        toured: false,
        toured_at: null,
        suites: [],
        contacts: [],
        website_facts: null,
        tour_plan_notes: null,
        tour_feedback: [],
        notes: [],
        lease_terms: null,
      },
      offers: [],
    }),
  );
  const { document } = new JSDOM(markup).window;

  assert.equal(document.getElementById("dealPropertyDialogTitle")?.textContent, "200 Example Lane, Austin, TX");
  assert.equal(document.querySelector("img"), null, "no img element when photoUrl is absent");
  assert.equal(
    document.querySelector('a[aria-label="Open in Maps"]')?.getAttribute("href"),
    "https://www.google.com/maps/search/?api=1&query=200%20Example%20Lane%2C%20Austin%2C%20TX",
  );
  assert.equal(document.querySelector('section[aria-label="Suites"]'), null, "empty suites section omitted");
  assert.equal(document.querySelector('section[aria-label="Property notes"]'), null, "empty notes section omitted");

  const text = document.body.textContent ?? "";
  for (const expected of [
    "Not toured yet",
    "No offer yet",
    "No published photo",
    "No building specifications recorded.",
    "No listing contacts recorded.",
    "No tour notes or debrief recorded.",
    "No lease terms or offers recorded.",
  ]) {
    assert.ok(text.includes(expected), `expected honest empty state "${expected}"`);
  }

  assert.equal(
    text.match(/200 Example Lane, Austin, TX/g)?.length,
    1,
    "unnamed no-photo property shows its address only once",
  );
  assert.equal(text.match(/Not toured yet/g)?.length, 1, "Not toured yet appears only once");
  assert.equal(text.match(/No offer yet/g)?.length, 1, "No offer yet appears only once");
  assert.equal(document.querySelector(".dps-hero-placeholder"), null, "no redundant placeholder box when photo absent");
});

test("named property without a photo does not repeat its address or architectural specs", async () => {
  const { DealPropertySheet } = await loadSheetModule();
  const markup = renderToStaticMarkup(
    createElement(DealPropertySheet, {
      titleId: "dealPropertyDialogTitle",
      photoUrl: null,
      onClose: () => {},
      property: {
        id: "prop-3",
        name: "Example Clinic",
        address: "10 Example Way",
        building_type: "Medical Office",
        building_class: "A",
        year_built: 2019,
        stories: 2,
        has_photo: false,
        toured: false,
        toured_at: null,
        suites: [],
        contacts: [],
        website_facts: null,
        tour_plan_notes: null,
        tour_feedback: [],
        notes: [],
        lease_terms: null,
      },
      offers: [],
    }),
  );
  const { document } = new JSDOM(markup).window;
  const text = document.body.textContent ?? "";
  assert.equal(text.match(/10 Example Way/g)?.length, 1, "named no-photo property shows its address only once");
  assert.equal(text.match(/Medical Office/g)?.length, 1, "building type is shown only once in specifications");
  assert.equal(
    document.querySelector(".dps-hero")?.getAttribute("data-no-photo"),
    "true",
    "no-photo hero collapses cleanly to full-width specs",
  );
});

test("formatters handle 24-hour clock times, suite totals, and safe map links", async () => {
  const { formatClockTime, propertyMapUrl, summarizeSuites } = await loadSheetModule();
  assert.equal(formatClockTime("00:05"), "12:05 AM");
  assert.equal(formatClockTime("09:30"), "9:30 AM");
  assert.equal(formatClockTime("12:00"), "12:00 PM");
  assert.equal(formatClockTime("15:45"), "3:45 PM");
  assert.equal(formatClockTime("bad"), null);
  assert.equal(formatClockTime(null), null);

  assert.deepEqual(
    summarizeSuites([
      { label: "100", floor: 1, area_sf: 1200, area_basis: "rentable", condition: null },
      { label: "200", floor: 2, area_sf: null, area_basis: null, condition: null },
    ]),
    { count: 2, totalSf: 1200 },
  );
  assert.equal(propertyMapUrl({ address: "", latitude: null, longitude: null }), null);
  assert.equal(
    propertyMapUrl({ address: "100 Main St", latitude: 30.1, longitude: -97.2 }),
    "https://www.google.com/maps/search/?api=1&query=30.1,-97.2",
  );
});
