import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { readSearchRecords } from "../src/ui/directory-readers.ts";

const bundle = await build({
  stdin: {
    contents: [
      "export { searchResultDestinations } from './src/ui/quick-switcher';",
      "export { clearRecents, recentDestinations, relationshipDestination, rememberAddress, rememberDestination } from './src/ui/switcher-history';",
    ].join("\n"),
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
});
assert.ok(bundle.outputFiles[0]);

type Destination = { id: string; label: string; meta?: string; kind: string; href: string };
type SwitcherApi = {
  searchResultDestinations(payload: unknown): Destination[] | null;
  recentDestinations(pages: readonly { label: string; href: string }[]): Destination[];
  relationshipDestination(address: string, label: string | null | undefined): Destination | null;
  rememberDestination(destination: Destination | string): void;
  rememberAddress(address: string, pages?: readonly { label: string; href: string }[]): void;
  clearRecents(): void;
};

const api: SwitcherApi = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString("base64")}`
);

function installSessionStorage() {
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => store.clear(),
  };
  Object.defineProperty(globalThis, "sessionStorage", { value: storage, configurable: true });
  return storage;
}

test("readSearchRecords validates optional files array and rejects malformed files", () => {
  const valid = readSearchRecords({
    schema_version: "search.v1",
    deals: [],
    parties: [],
    files: [{ id: "file-1", name: "Example LOI.pdf", deal_id: "deal-1", deal_name: "Example Clinic" }],
    emails: [],
  });
  assert.ok(valid);
  assert.deepEqual(valid.files, [
    { id: "file-1", name: "Example LOI.pdf", deal_id: "deal-1", deal_name: "Example Clinic" },
  ]);

  assert.equal(
    readSearchRecords({
      schema_version: "search.v1",
      deals: [],
      parties: [],
      files: [{ id: "file-1", name: "Missing Deal.pdf", deal_id: "", deal_name: "Example Clinic" }],
    }),
    null,
  );
  assert.ok(readSearchRecords({ schema_version: "search.v1", deals: [], parties: [] }));
});

test("searchResultDestinations preserves exact server ranking order and maps all four record kinds", () => {
  const payload = {
    schema_version: "search.v1",
    deals: [
      { id: "d-z", name: "Zeta Open Deal", phase: "negotiation", owner: "joe" },
      { id: "d-a", name: "Alpha Closed Deal", phase: "closed", owner: "dell" },
      { id: "d-m", name: "Mid Lost Deal", phase: "dead", owner: "joe" },
    ],
    parties: [
      {
        id: "p-client",
        kind: "company",
        name: "Zeta Dental",
        city: "Springfield",
        lead_id: null,
        roles: ["client"],
        deals: [],
      },
      {
        id: "p-vendor",
        kind: "company",
        name: "Alpha Lending",
        city: "Shelbyville",
        lead_id: null,
        roles: ["vendor"],
        deals: [],
      },
      {
        id: "p-lead",
        kind: "person",
        name: "Dr. Lead Example",
        city: null,
        lead_id: "lead-9",
        roles: ["lead"],
        deals: [],
      },
      { id: "p-rel", kind: "person", name: "Alex Contact", city: "Capital City", lead_id: null, roles: [], deals: [] },
    ],
    files: [{ id: "f-1", name: "Signed LOI.pdf", deal_id: "d-z", deal_name: "Zeta Open Deal" }],
    emails: [
      {
        id: "e-1",
        subject: "Counteroffer terms on Zeta",
        received_at: "2026-11-18T14:30:00.000Z",
        deal_id: "d-z",
        deal_name: "Zeta Open Deal",
      },
    ],
  };

  const results = api.searchResultDestinations(payload);
  assert.ok(results);
  assert.deepEqual(
    results.map(({ id, label, kind, href }) => ({ id, label, kind, href })),
    [
      { id: "deal:d-z", label: "Zeta Open Deal", kind: "Deal", href: "/deals?deal=d-z" },
      { id: "deal:d-a", label: "Alpha Closed Deal", kind: "Deal", href: "/deals?deal=d-a" },
      { id: "deal:d-m", label: "Mid Lost Deal", kind: "Deal", href: "/deals?deal=d-m" },
      { id: "party:p-client", label: "Zeta Dental", kind: "Contact", href: "/clients?record=p-client" },
      { id: "party:p-vendor", label: "Alpha Lending", kind: "Contact", href: "/vendors?record=p-vendor" },
      { id: "party:p-lead", label: "Dr. Lead Example", kind: "Contact", href: "/leads?lead=lead-9" },
      {
        id: "party:p-rel",
        label: "Alex Contact",
        kind: "Contact",
        href: "/relationships?node=party:p-rel&view=ref&context=contact",
      },
      { id: "file:f-1", label: "Signed LOI.pdf", kind: "File", href: "/deals?deal=d-z&document=f-1" },
      {
        id: "email:e-1",
        label: "Counteroffer terms on Zeta",
        kind: "Email",
        href: "/deals?deal=d-z&tab=activity&email=e-1",
      },
    ],
  );
  assert.equal(results[0]?.meta, "Negotiating · Joe");
  assert.equal(results[2]?.meta, "Lost · Joe");
  assert.equal(results[3]?.meta, "Client · Springfield");
  assert.equal(results[7]?.meta, "Zeta Open Deal");
  assert.equal(results[8]?.meta, "Zeta Open Deal · Nov 18, 2026");
});

test("searchResultDestinations disambiguates same-name parties without reordering and rejects malformed payloads", () => {
  const results = api.searchResultDestinations({
    schema_version: "search.v1",
    deals: [],
    parties: [
      { id: "p-b", kind: "person", name: "Sam Example", city: "Springfield", lead_id: null, roles: [], deals: [] },
      { id: "p-a", kind: "person", name: "Sam Example", city: "Springfield", lead_id: null, roles: [], deals: [] },
      {
        id: "p-c",
        kind: "person",
        name: "Sam Example",
        city: "Capital City",
        lead_id: null,
        roles: ["client"],
        deals: [],
      },
    ],
    files: [],
    emails: [],
  });
  assert.ok(results);
  assert.deepEqual(
    results.map((item) => item.id),
    ["party:p-b", "party:p-a", "party:p-c"],
  );
  assert.equal(results[0]?.meta, "Springfield · 1 of 2");
  assert.equal(results[1]?.meta, "Springfield · 2 of 2");
  assert.equal(results[2]?.meta, "Client · Capital City");

  assert.equal(api.searchResultDestinations(null), null);
  assert.equal(api.searchResultDestinations({ schema_version: "wrong" }), null);
});

test("switcher-history stores compact metadata, resolves legacy page IDs, and filters retired pages", () => {
  const storage = installSessionStorage();
  const pages = [
    { label: "Home", href: "/" },
    { label: "Calendar", href: "/calendar" },
    { label: "Deals", href: "/deals" },
  ];

  storage.setItem(
    "doctorcre.quick-switcher.recents.v1",
    JSON.stringify(["page:/status", "deal:legacy-unknown", "page:/calendar", "page:/"]),
  );
  assert.deepEqual(api.recentDestinations(pages), [
    { id: "page:/calendar", label: "Calendar", kind: "Page", href: "/calendar" },
    { id: "page:/", label: "Home", kind: "Page", href: "/" },
  ]);

  api.rememberDestination({
    id: "deal:d-1",
    label: "Example Clinic",
    kind: "Deal",
    href: "/deals?deal=d-1",
  });
  api.rememberDestination({
    id: "email:e-1",
    label: "Lease comments",
    kind: "Email",
    href: "/deals?deal=d-1&tab=activity&email=e-1",
  });
  api.rememberAddress("https://example.test/deals", pages);
  assert.deepEqual(
    api.recentDestinations(pages).map((item) => item.id),
    ["page:/deals", "email:e-1", "deal:d-1", "page:/calendar", "page:/"],
  );

  api.rememberAddress("https://example.test/relationships?node=party%3Aunknown", pages);
  api.rememberAddress("https://example.test/deals?deal=unlabelled", pages);
  assert.deepEqual(
    JSON.parse(storage.getItem("doctorcre.quick-switcher.recents.v1") || "[]").filter(
      (entry: unknown) => typeof entry === "string" && (entry.startsWith("party:") || entry.startsWith("deal:")),
    ),
    ["deal:legacy-unknown"],
  );

  const relContact = api.relationshipDestination(
    "https://example.test/relationships?node=party%3Ap-lender",
    "  Demo Lending  ",
  );
  assert.deepEqual(relContact, {
    id: "party:p-lender",
    label: "Demo Lending",
    kind: "Contact",
    href: "/relationships?node=party%3Ap-lender",
  });
  assert.equal(
    api.relationshipDestination(
      "https://example.test/relationships?node=party:p-lender&view=ref&context=vendor&step=s-1&q=Demo",
      "Demo Lending",
    )?.href,
    "/relationships?node=party%3Ap-lender&view=ref&context=vendor",
  );
  assert.deepEqual(
    api.relationshipDestination("https://example.test/relationships?node=deal%3Ad-1", "Example Clinic"),
    { id: "deal:d-1", label: "Example Clinic", kind: "Deal", href: "/deals?deal=d-1" },
  );
  assert.equal(api.relationshipDestination("https://example.test/relationships?node=party%3Ap-lender", "   "), null);
  assert.equal(api.relationshipDestination("https://example.test/deals?node=party%3Ap-lender", "Demo"), null);

  if (relContact) api.rememberDestination(relContact);
  assert.equal(api.recentDestinations(pages)[0]?.id, "party:p-lender");

  api.clearRecents();
  assert.deepEqual(api.recentDestinations(pages), []);
});
