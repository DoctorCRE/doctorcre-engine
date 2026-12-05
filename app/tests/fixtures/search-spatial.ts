// Made-up Search answers in the search.v1 shape, sized to the engine's own caps:
// at most 15 people and companies, each with up to 20 linked deals, and 5 deals.
type Role = "client" | "lead" | "vendor";
type DealLink = { id: string; name: string; ref?: string };
type Party = {
  id: string;
  kind: "person" | "company";
  name: string;
  city: string | null;
  lead_id: string | null;
  roles: Role[];
  deals: DealLink[];
};
type Deal = DealLink & { phase: string | null; owner: string };
export type SearchRecords = { schema_version: "search.v1"; parties: Party[]; deals: Deal[] };

const uuid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const link = (index: number): DealLink => ({
  id: uuid(9000 + index),
  name: `Example Sample Clinic Relocation ${index}`,
  ref: `D-${4100 + index}`,
});
const party = (index: number, fields: Omit<Party, "id" | "lead_id" | "deals">, deals = 0): Party => ({
  id: uuid(8000 + index),
  lead_id: fields.roles.includes("lead") ? `L-${700 + index}` : null,
  deals: Array.from({ length: deals }, (_, offset) => link(index * 20 + offset)),
  ...fields,
});

/** Every group at once, the engine's caps, two people who share a name, and long practice names. */
export const heavySearch: SearchRecords = {
  schema_version: "search.v1",
  parties: [
    party(1, { kind: "person", name: "Avery Example", city: "Sampleton", roles: ["client"] }, 20),
    party(2, { kind: "person", name: "Avery Example", city: "Demoville", roles: ["lead"] }, 2),
    party(
      3,
      {
        kind: "company",
        name: "Example Family Dentistry of the Greater Sample Valley",
        city: "Sampleton",
        roles: ["client"],
      },
      6,
    ),
    party(4, { kind: "company", name: "Example Pediatric Partners", city: null, roles: ["client", "lead"] }, 3),
    party(5, { kind: "company", name: "Example Orthodontics", city: "Testburg", roles: ["lead"] }),
    party(6, { kind: "company", name: "Example Dental Lab Supply", city: "Demoville", roles: ["vendor"] }),
    party(7, { kind: "person", name: "Jordan Example-Sampleworth", city: null, roles: ["vendor"] }, 1),
    party(8, { kind: "company", name: "Example Veterinary Hospital", city: "Mocktown", roles: ["lead"] }),
    party(9, { kind: "person", name: "Riley Example", city: "Sampleton", roles: [] }),
    party(10, { kind: "company", name: "Example Holdings Group", city: null, roles: [] }, 4),
    party(
      11,
      {
        kind: "company",
        name: "Example Endodontics and Oral Surgery Specialists",
        city: "Testburg",
        roles: ["client"],
      },
      1,
    ),
    party(12, { kind: "person", name: "Casey Example", city: "Mocktown", roles: ["lead"] }),
    party(13, { kind: "company", name: "Example Imaging Center", city: "Demoville", roles: ["client"] }, 2),
    party(14, { kind: "company", name: "Example Property Management", city: null, roles: ["vendor"] }),
    party(15, { kind: "person", name: "Morgan Example", city: "Fixture Falls", roles: ["client"] }, 1),
  ],
  deals: [
    { id: uuid(9901), name: "Example Family Dentistry Expansion", ref: "D-5001", phase: "negotiation", owner: "joe" },
    { id: uuid(9902), name: "Example Pediatric Second Office", ref: "D-5002", phase: "research", owner: "dell" },
    { id: uuid(9903), name: "Example Imaging Center Renewal", phase: "dead", owner: "joe" },
    {
      id: uuid(9904),
      name: "Example Orthodontics Purchase of a Freestanding Building",
      ref: "D-5004",
      phase: "due_diligence",
      owner: "dell",
    },
    { id: uuid(9905), name: "Example Holdings Ground Lease", ref: "D-5005", phase: null, owner: "joe" },
  ],
};

/** A typical answer: a few people and practices and one deal. */
export const populatedSearch: SearchRecords = {
  schema_version: "search.v1",
  parties: heavySearch.parties
    .filter((_, index) => [0, 1, 3, 5, 11].includes(index))
    .map((row) => ({
      ...row,
      deals: row.deals.slice(0, 2),
    })),
  deals: heavySearch.deals.slice(1, 2),
};

// One-letter labels draw the narrowest chips a finger has to hit.
export const recentQueries = ["Example", "Sampleton dentist", "Avery", "example-lab.test", "Q"];
export const savedViews = [
  { name: "Example clients", query: "Example", kinds: ["clients"] },
  { name: "Sample leads in Testburg", query: "Testburg", kinds: ["leads"] },
  { name: "Vendors", query: "Example", kinds: ["vendors"] },
  { name: "Every Example deal", query: "Example", kinds: ["deals"] },
  { name: "Avery", query: "Avery", kinds: [] },
  { name: "A", query: "A", kinds: [] },
];
