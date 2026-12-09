import type { VendorRelationships } from "../../src/ui/vendor-relationships.tsx";
import { directoryFixture, type VendorRoster, vendorRoster } from "../../test/fixtures/vendor-directory.synthetic.mjs";

/**
 * Synthetic vendors shaped like the real directory's extremes (issue #2161): a heavy category of 50 lenders with
 * long names and territories, a populated one of 10 attorneys and a sparse one of 2 architects, each across the
 * partners' markets. The first lender's card is rich: three contacts with separate Phone and Mobile, fourteen
 * conversations and every kind of relationship.
 */
const NOW = Date.parse("2026-12-03T17:00:00.000Z");
const heavy = { slug: "banker", label: "Banker / Lender" };
const populated = { slug: "attorney", label: "Attorney" };
const sparse = { slug: "architect", label: "Architecture" };

const roster: VendorRoster = (() => {
  const base = vendorRoster({ markets: true });
  const rows = base.rows.map((row, n) => {
    const category = n < 50 ? heavy : n < 60 ? populated : sparse;
    return {
      ...row,
      name: n % 7 === 3 ? `${row.name} Gulf Coast Practice Finance and Equipment Lending Group` : row.name,
      territory:
        n % 5 === 1 ? "Gulf Coast (statewide; incl Escambia/Okaloosa/Walton) and South Alabama" : row.territory,
      recorded_category: category.slug,
      recorded_category_label: category.label,
      categories: [category],
    };
  });
  return { rows, categories: [heavy, populated, sparse], markets: base.markets };
})();

export const richVendorId = roster.rows[0]?.id ?? "";
export const vendorCategoryPath = (state: "heavy" | "populated" | "sparse", card = false) =>
  `/vendors?category=${{ heavy, populated, sparse }[state].slug}${card && state === "heavy" ? `&record=${richVendorId}` : ""}`;
/** The rich lender as the engine's party read answers it, so its relationship menu and Edit form open. */
export const richVendorParty = {
  party_id: richVendorId,
  kind: "company",
  name: roster.rows[0]?.name ?? "",
  city: null,
  email: null,
  phone: null,
  company: null,
  client: null,
  vendor: {
    party_id: richVendorId,
    relationship_level: 2,
    disposition: null,
    disposition_reason: null,
    is_target: false,
    stage: "warm",
    offers: null,
    categories: [heavy.slug],
  },
};

type Contact = { contact: Record<string, unknown> };
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The Vendors reads for one request: the summary, a list or a card. */
export function vendorCategoryRead(url: string): string {
  const payload = directoryFixture(url, { roster, now: NOW });
  const record = payload.record;
  if (isObject(record) && record.id === richVendorId) {
    // The synthetic card answer always lists each person with a contact object.
    const people = Array.isArray(record.people) ? (record.people as Contact[]) : [];
    for (const [n, person] of people.entries())
      Object.assign(person.contact, {
        email: `demo.contact${n + 1}@example.com`,
        phone: `850555010${n}`,
        cell: n === 1 ? null : `850555020${n}`,
      });
    if (isObject(record.relationship))
      record.relationship.recent_entries = Array.from({ length: 14 }, (_, n) => ({
        id: `demo-entry-${n + 1}`,
        kind: n % 2 ? "email_out" : "email_in",
        when: new Date(NOW - n * 86_400_000).toISOString(),
        summary: `Email ${n % 2 ? "to" : "from"} Demo Contact Alpha: Re: Demo Practice ${n + 1} relocation financing and the equipment lease schedule`,
        detail: "Original synthetic email: the equipment package, the term sheet and the timing of the build-out draw.",
      }));
  }
  return JSON.stringify(payload);
}

const client = (n: number) => ({ party_id: `demo-client-${n}`, name: `Demo Client ${n}` });
/** The rich lender's relationships: sent us, we sent them, worked with, knows and can introduce. */
export const richRelationships: VendorRelationships = {
  relationship_partner: "joe",
  sent_us: [1, 2].map((n) => ({
    introduction_id: `demo-sent-${n}`,
    client: client(n),
    deal: n === 1 ? { id: "demo-deal-1", name: "Demo first office", open: false } : null,
    introduced_on: n === 1 ? "2026-03-02" : null,
  })),
  we_sent_them: [3, 4].map((n) => ({
    introduction_id: `demo-we-${n}`,
    client: client(n),
    deal: { id: `demo-deal-${n}`, name: `Demo office ${n}`, open: true },
    introduced_on: "2026-10-02",
    introduced_by: n === 3 ? "joe" : null,
    chosen: n === 3,
  })),
  worked_with: [{ id: "demo-deal-5", name: "Demo renewal", open: true, client: client(5) }],
  knows: [{ party_id: "demo-known-1", name: "Demo Pelican Bank" }],
  can_introduce: [{ party_id: "demo-intro-1", name: "Demo Oral Surgeon" }],
  counts: { sent_us: 2, we_sent_them: 2, chosen: 1, knows: 1 },
};
