import type { ClientDeal } from "../../src/ui/deal-diagram.tsx";
import { directoryFixture } from "../../test/fixtures/vendor-directory.synthetic.mjs";

/**
 * Made-up Clients reads shaped like the real directory's extremes (issue #2206). Heavy is 28 practice types and
 * National Accounts as tiles and all 62 synthetic clients, some with long names; sparse is one tile and two clients;
 * empty is no clients at all. The first client's card is rich: three deals with vendors, introductions and a choice.
 */
export type ClientsState = "heavy" | "typical" | "sparse" | "empty";

const mix = (total: number) => {
  const open_deal = Math.ceil(total / 3);
  const past_client = Math.floor(total / 3);
  return { total, open_deal, past_client, no_deal_yet: total - open_deal - past_client };
};
const PRACTICE_TYPES = [
  "Demo Dental",
  "Demo Orthodontics",
  "Demo Pediatric Dentistry",
  "Demo Oral and Maxillofacial Surgery",
  "Demo Periodontics",
  "Demo Endodontics",
  "Demo Primary Care",
  "Demo Physical Therapy and Sports Rehabilitation",
  "Demo Optometry",
  "Demo Veterinary",
  "Demo Dermatology",
  "Demo Chiropractic",
  "Demo Urgent Care",
  "Demo Behavioral Health",
  "Demo Med Spa",
  "Demo Audiology",
  ...Array.from({ length: 12 }, (_, n) => `Demo Specialty ${n + 1}`),
];
const TILES: Record<Exclude<ClientsState, "typical">, object> = {
  heavy: {
    all: mix(62),
    national_accounts: { accounts: 4, ...mix(18) },
    practice_types: PRACTICE_TYPES.map((practice_type, n) => ({ practice_type, ...mix(2 + ((n * 7) % 19)) })),
    not_set: mix(5),
  },
  sparse: { all: mix(2), national_accounts: { accounts: 0, ...mix(0) }, practice_types: [], not_set: mix(0) },
  empty: { all: mix(0), national_accounts: { accounts: 0, ...mix(0) }, practice_types: [], not_set: mix(0) },
};

type Listing = { tiles?: object; rows?: { name: string }[]; total: number; page_count: number };

/** The Clients list or tiles read for one request, in the given state. */
export function clientsRead(url: string, state: ClientsState): string {
  // The synthetic directory answers a list or tiles read with rows, totals and tiles; a card read has no rows.
  const payload = directoryFixture(url) as unknown as Listing;
  // A card read and the typical directory answer as the synthetic directory does.
  if (state === "typical" || !payload.rows) return JSON.stringify(payload);
  // The second tiles read counts national account locations alone; here none share a practice type.
  if (payload.tiles)
    payload.tiles = new URL(url).searchParams.has("national_account")
      ? { ...TILES[state], practice_types: [] }
      : TILES[state];
  if (state === "heavy")
    for (const [n, row] of payload.rows.entries())
      if (n % 7 === 3) row.name = `${row.name} Family and Cosmetic Dentistry of the Emerald Coast`;
  if (state !== "heavy") {
    payload.rows = payload.rows.slice(0, state === "sparse" ? 2 : 0);
    payload.total = payload.rows.length;
    payload.page_count = 1;
  }
  return JSON.stringify(payload);
}

export const richClientId = "00000000-0000-4000-8000-000000000001";
const role = (label: string) => [{ role: label.toLowerCase(), label }];
const introduction = (n: number, vendor: string, chosen: boolean) => ({
  id: `demo-intro-${n}`,
  version: "1",
  vendor_id: `demo-vendor-${n}`,
  vendor_name: vendor,
  made_by: "team" as const,
  introduced_by: n % 2 ? ("dell" as const) : ("joe" as const),
  introduced_party_id: richClientId,
  introduced_party_name: "Demo Practice 01",
  introduced_on: "2026-10-14",
  note: null,
  removable: true,
  chosen,
});
const deal = (n: number, name: string, parts: Partial<ClientDeal>): ClientDeal => ({
  id: `demo-deal-${n}`,
  name,
  client_id: richClientId,
  client_name: "Demo Practice 01",
  phase: "negotiation",
  phase_label: "Negotiation",
  open: true,
  closed_on: null,
  owner: "dell",
  vendors: [],
  introductions: [],
  ...parts,
});

/** The rich client's deals: a negotiation with a chosen lender, a tour with introductions and a closed first office. */
export const richDeals: ClientDeal[] = [
  deal(1, "Demo second office relocation and build-out", {
    vendors: [
      { party_id: "demo-vendor-1", name: "Demo Pelican Bank", roles: role("Lender"), introduction_id: "demo-intro-1" },
      { party_id: "demo-vendor-5", name: "Demo Gulf Contractors", roles: role("Contractor"), introduction_id: null },
    ],
    introductions: [
      introduction(1, "Demo Pelican Bank", true),
      introduction(2, "Demo Salt Lending", false),
      introduction(3, "Demo Harbor Credit", false),
    ],
  }),
  deal(2, "Demo third office", {
    owner: "joe",
    phase_label: "Touring",
    introductions: [introduction(4, "Demo Dune Architecture", false)],
  }),
  deal(3, "Demo first office", {
    open: false,
    closed_on: "2024-03-01",
    phase_label: "Closed",
    vendors: [{ party_id: "demo-vendor-6", name: "Demo Halloran Title", roles: role("Title"), introduction_id: null }],
  }),
];
