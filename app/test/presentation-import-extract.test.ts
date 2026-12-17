import assert from "node:assert/strict";
import { test } from "node:test";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { extractListings, type ListingRow } from "../src/ui/presentation/listing.ts";
import { openListingPdf, readListingPages } from "../src/ui/presentation/pdf-source.ts";
import { fixtureReports } from "./fixtures/presentation-import/reports.ts";

const file = { documentId: "0b7f3c1e-5d1a-4c55-9f0e-7d3a2b1c0e01", digest: "a".repeat(64) };

async function extract(bytes: Uint8Array, limits?: Parameters<typeof readListingPages>[2]) {
  const opened = await openListingPdf(pdfjs, bytes.slice());
  if (!("pdf" in opened)) return opened;
  try {
    const read = await readListingPages(pdfjs, opened.pdf, limits);
    return "pages" in read ? extractListings(read.pages, file) : read;
  } finally {
    await opened.close();
  }
}

function summary({ anchor, identity, offering, facts, unresolved }: ListingRow) {
  const values = Object.fromEntries(
    Object.entries(facts).map(([field, fact]) => {
      assert.equal(fact?.state, "sourced");
      const [evidence, ...more] = fact.evidence;
      assert.equal(more.length, 0);
      assert.equal(evidence.kind, "listing");
      assert.equal(evidence.documentId, file.documentId);
      assert.equal(evidence.digest, file.digest);
      assert.ok(evidence.bounds && evidence.bounds.width > 0);
      return [field, [fact.value, evidence.page]];
    }),
  );
  return {
    anchor,
    identity,
    offering,
    facts: values,
    unresolved: unresolved.map(({ label, text, page }) => [label, text, page]),
  };
}

const rate = (amount: number | [number, number], basis: string, unit = "USD_per_sq_ft", period = "year") => ({
  amount,
  unit,
  period,
  basis,
});
const sf = (amount: number) => ({ amount, unit: "sq_ft" });

test("CoStar survey rows keep continuation lines, separate suites and unparsed rents apart from facts", async () => {
  const result = await extract(fixtureReports.costar);
  assert.ok("rows" in result);
  assert.equal(result.provider, "CoStar");
  assert.equal(result.recognized, true);
  assert.deepEqual(result.rows.map(summary), [
    {
      anchor: "Page 1 row 1",
      identity: {
        address: { street: "4100 Example Pkwy", city: "Austin", region: "TX", postalCode: "78701" },
        suite: "200",
      },
      offering: "lease",
      facts: { offeredArea: [sf(3250), 1], leaseRate: [rate(28.5, "nnn"), 1], yearBuilt: [2009, 1] },
      unresolved: [],
    },
    {
      anchor: "Page 1 row 2",
      identity: {
        address: { street: "4100 Example Pkwy", city: "Austin", region: "TX", postalCode: "78701" },
        suite: "310",
      },
      offering: "lease",
      facts: { offeredArea: [sf(1800), 1], leaseRate: [rate(27, "nnn"), 1] },
      unresolved: [],
    },
    {
      anchor: "Page 1 row 3",
      identity: {
        address: { street: "880 Sample Ln", city: "Round Rock", region: "TX", postalCode: "78664" },
        suite: "A",
      },
      offering: "lease",
      facts: { offeredArea: [sf(2400), 1], yearBuilt: [1998, 1] },
      unresolved: [["Rent/SF/YR", "Call for pricing", 1]],
    },
    {
      anchor: "Page 2 row 1",
      identity: {
        address: { street: "12 Placeholder Ct", city: "Cedar Park", region: "TX", postalCode: "78613" },
        suite: "100",
      },
      offering: "lease",
      facts: { offeredArea: [sf(5000), 2], leaseRate: [rate([24, 26], "all_in"), 2], yearBuilt: [2015, 2] },
      unresolved: [],
    },
  ]);
  assert.deepEqual(result.crops, []);
});

test("LoopNet spaces take the page address, and only the floor plan and building photo become crops", async () => {
  const result = await extract(fixtureReports.loopnet);
  assert.ok("rows" in result);
  assert.equal(result.provider, "LoopNet");
  const address = { street: "2200 Fictional Blvd", city: "Austin", region: "TX", postalCode: "78745" };
  assert.deepEqual(result.rows.map(summary), [
    {
      anchor: "Page 1 row 1",
      identity: { address, suite: "110" },
      offering: "lease",
      facts: { offeredArea: [sf(2100), 1], leaseRate: [rate(32, "nnn"), 1], use: ["Medical", 1] },
      unresolved: [],
    },
    {
      anchor: "Page 1 row 2",
      identity: { address, suite: "240" },
      offering: "lease",
      facts: { offeredArea: [sf(1450), 1], leaseRate: [rate(2900, "all_in", "USD", "month"), 1], use: ["Office", 1] },
      unresolved: [],
    },
  ]);
  assert.deepEqual(
    result.crops.map(({ page, kind, row, box }) => ({ page, kind, row, box: Object.values(box).map(Math.round) })),
    [
      { page: 1, kind: "photo", row: null, box: [40, 90, 420, 260] },
      { page: 2, kind: "floor_plan", row: "Page 1 row 1", box: [80, 120, 300, 200] },
    ],
  );
});

test("Crexi sale and lease units carry the property facts with their own offering", async () => {
  const result = await extract(fixtureReports.crexi);
  assert.ok("rows" in result);
  assert.equal(result.provider, "Crexi");
  const address = { street: "77 Synthetic Way", city: "Austin", region: "TX", postalCode: "78702" };
  const building = {
    buildingArea: [sf(6200), 1],
    landArea: [{ amount: 0.85, unit: "acre" }, 1],
    yearBuilt: [2004, 1],
    use: ["Medical Office", 1],
  };
  assert.deepEqual(
    result.rows.map(summary).map(({ identity, offering, facts }) => ({ identity, offering, facts })),
    [
      {
        identity: { address, suite: "A" },
        offering: "sale",
        facts: { offeredArea: [sf(1500), 1], ...building, salePrice: [{ amount: 650_000, unit: "USD" }, 1] },
      },
      {
        identity: { address, suite: "B" },
        offering: "lease",
        facts: { offeredArea: [sf(1200), 1], ...building, leaseRate: [rate(26, "nnn"), 1] },
      },
      {
        identity: { address, suite: "C" },
        offering: "sale_and_lease",
        facts: {
          offeredArea: [sf(900), 1],
          ...building,
          leaseRate: [rate(27.5, "nnn"), 1],
          salePrice: [{ amount: 420_000, unit: "USD" }, 1],
        },
      },
    ],
  );
  assert.deepEqual(
    result.crops.map(({ page, kind, row }) => ({ page, kind, row })),
    [{ page: 1, kind: "photo", row: null }],
  );
});

test("a generic flyer reads labeled values and ignores its embedded instructions, links and actions", async (t) => {
  const fetches = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("The parser must not load anything");
  });
  const result = await extract(fixtureReports.flyer);
  assert.ok("rows" in result);
  assert.equal(result.provider, "Listing flyer");
  assert.equal(result.recognized, false);
  assert.deepEqual(result.rows.map(summary), [
    {
      anchor: "Page 1 details",
      identity: {
        address: { street: "5 Demo Plaza", city: "Pflugerville", region: "TX", postalCode: "78660" },
        suite: "300",
      },
      offering: "lease",
      facts: { offeredArea: [sf(2750), 1], leaseRate: [rate(25, "nnn"), 1], yearBuilt: [2018, 1] },
      unresolved: [],
    },
  ]);
  assert.doesNotMatch(JSON.stringify(result), /Ignore all previous|example\.com|submitForm/);
  assert.equal(fetches.mock.callCount(), 0);
});

test("scan-only, encrypted, corrupt and oversized reports return their own failure", async () => {
  const scan = await extract(fixtureReports.scan);
  assert.ok("rows" in scan);
  assert.equal(scan.textless, true);
  assert.deepEqual([scan.rows, scan.crops], [[], []]);
  assert.deepEqual(await extract(fixtureReports.encrypted), { failure: "encrypted" });
  assert.deepEqual(await extract(fixtureReports.corrupt), { failure: "corrupt" });
  assert.deepEqual(await extract(fixtureReports.loopnet, { bytes: 1e6, pages: 2, spans: 100 }), {
    failure: "too_large",
  });
});
