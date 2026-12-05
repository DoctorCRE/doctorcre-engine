import type { MeetingPage, VendorSummary } from "../../../shared/directory.ts";

// Made-up Vendors landing data shaped like a full directory: twenty tiles, names up to 36 characters, every
// relationship on the busiest tiles and a quiet count on each; five people worth meeting with uneven details, one
// with a two-letter name.
type Relationship = VendorSummary["all"]["relationship"];
type Mix = Partial<Relationship>;

function counts(mix: Mix, quiet: number) {
  const relationship: Relationship = {
    core: mix.core ?? 0,
    established: mix.established ?? 0,
    building: mix.building ?? 0,
    prospective: mix.prospective ?? 0,
    not_rated: mix.not_rated ?? 0,
    parked: mix.parked ?? 0,
    avoid: mix.avoid ?? 0,
  };
  const count = Object.values(relationship).reduce((sum, n) => sum + n, 0);
  return { count, quiet, relationship, markets: [], elsewhere: 0, no_territory: 0 };
}

const categories: [string, Mix][] = [
  ["Demo Architecture / Design", { established: 2, prospective: 3, not_rated: 5 }],
  ["Demo Counsel", { established: 2, building: 2, prospective: 11, avoid: 2 }],
  ["Demo Lending / Banking", { core: 2, established: 11, building: 7, prospective: 17, not_rated: 30, parked: 1 }],
  ["Demo Accounting / Tax", { core: 3, established: 2, building: 3, prospective: 33, not_rated: 6 }],
  ["Demo Developer / Investor", { established: 2, prospective: 3, not_rated: 4 }],
  ["Demo Networking Contacts", { prospective: 2 }],
  ["Demo Wealth Advisory Partners", { established: 1, prospective: 3, not_rated: 1 }],
  ["Demo Franchise Growth", { core: 1, prospective: 10 }],
  ["Demo General Contracting", { established: 3, prospective: 5, not_rated: 8, avoid: 3 }],
  ["Demo Industry Executive Network", { prospective: 5 }],
  ["Demo Technology Services", { established: 1, prospective: 2, not_rated: 5 }],
  ["Demo Insurance", { prospective: 6, not_rated: 3 }],
  ["Demo Marketing / Demographics", { established: 1, building: 1, prospective: 2, not_rated: 3 }],
  ["Demo Practice Administrator / Coordinator", { prospective: 3 }],
  ["Demo Practice Broker / Consultant", { core: 1, established: 3, prospective: 16, not_rated: 5, avoid: 1 }],
  ["Demo Practice Management Consultant", { prospective: 4, not_rated: 2 }],
  ["Demo Small Business Advising", { established: 1, prospective: 3, not_rated: 1 }],
  ["Demo Supply / Equipment Representative", { established: 4, building: 2, prospective: 40, not_rated: 7 }],
  ["Demo Signage", { prospective: 7 }],
];

export const overviewSummary: VendorSummary = {
  all: counts({ core: 10, established: 36, building: 17, prospective: 156, not_rated: 89, parked: 2, avoid: 7 }, 269),
  no_category: counts({}, 0),
  categories: categories.map(([label, mix], n) => ({
    slug: `demo-${n}`,
    label,
    ...counts(mix, Math.max(1, Math.round(Object.values(mix).reduce((sum, v) => sum + v, 0) * 0.8))),
  })),
};

const person = (n: number, details: Partial<MeetingPage["items"][number]>): MeetingPage["items"][number] => ({
  vendor_id: `00000000-0000-4000-8000-${String(n + 1).padStart(12, "0")}`,
  ref: `V-DEMO-${n + 1}`,
  contact: {
    id: `20000000-0000-4000-8000-${String(n + 1).padStart(12, "0")}`,
    name: `Demo Contact ${n + 1}`,
    email: null,
    phone: null,
    cell: null,
  },
  company: { id: `10000000-0000-4000-8000-${String(n + 1).padStart(12, "0")}`, name: `Demo Partner Firm ${n + 1}` },
  office: null,
  reason: null,
  missing: ["meeting_reason", "verified_office"],
  possible_meetings: [],
  ...details,
});

export const overviewMeetings: MeetingPage = {
  schema: "vendor-meetings.v1",
  view: "research",
  total: 12,
  has_more: true,
  next_cursor: "demo-cursor",
  calendar: { state: "partial" },
  items: [
    // Only a short name and a company: nothing yet to reach them by, and a name narrower than a fingertip.
    person(0, {
      contact: { id: "20000000-0000-4000-8000-000000000001", name: "Li", email: null, phone: null, cell: null },
    }),
    person(1, {
      reason: "Healthcare real estate counsel for lease review, entity setup and closings",
      missing: ["verified_office"],
    }),
    person(2, {
      office: {
        street_address: "1 Demo Plaza, Suite 400",
        city: "Demo City",
        state: "FL",
        finding_id: "30000000-0000-4000-8000-000000000001",
        source: "https://example.test/office",
        observed_at: "2026-10-01T12:00:00Z",
        expires_on: null,
      },
      reason: "Practice acquisition financing",
      missing: ["contact_permission"],
      possible_meetings: [
        {
          start: "2026-12-08T15:00:00Z",
          end: "2026-12-08T16:00:00Z",
          title: "Demo office visit",
          location: "Demo office",
        },
      ],
    }),
    person(3, {
      contact: {
        id: "20000000-0000-4000-8000-000000000004",
        name: "Demo Contact 4",
        email: "contact4@example.test",
        phone: null,
        cell: "8505550104",
      },
      reason: "Buildout pricing",
      missing: ["verified_office"],
    }),
    person(4, {
      company: null,
      reason: "Shared dental focus and two recent practice moves in the region",
      missing: ["named_contact", "company"],
    }),
  ],
};
