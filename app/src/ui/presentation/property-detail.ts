import type { Candidate, Fact, ListingFacts } from "../../../../shared/presentation-wire.ts";
import { type Child, dom } from "../dom.ts";

export type WebsiteCitation = { provider: string; reportDate?: string | undefined; page?: number | undefined };
type WebsiteFacts = ListingFacts<WebsiteCitation>;
export type WebsiteCandidate = {
  id: string;
  propertyId?: string | undefined;
  identity: { address: Candidate["identity"]["address"]; suite?: string | undefined };
  offering: Candidate["offering"];
  facts: WebsiteFacts;
  locator?: { point: [number, number]; precision: "approximate" | "reviewed_destination" } | undefined;
  media: { cropId: string; kind: "photo" | "floor_plan" }[];
  websiteNote?: string | undefined;
};

type Field = { label: string; view(facts: WebsiteFacts, includeMissing?: boolean): FactView | undefined };
export type FactView =
  | { state: "sourced"; value: string; sources: string[] }
  | { state: "conflict"; choices: { value: string; sources: string[] }[] }
  | { state: "unknown"; value: string };
type Rate = Extract<NonNullable<WebsiteFacts["leaseRate"]>, { state: "sourced" }>["value"];

const unknown = { not_reported: "Not reported", unavailable: "Unavailable", unconfirmed: "Unconfirmed" } as const;
const basis = { base: "Base rent", all_in: "All-in", nnn: "NNN", cam: "CAM" } as const;
const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const count = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

const dollars = (amount: number) =>
  amount.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2,
  });
const area = ({ amount, unit }: { amount: number; unit: "sq_ft" | "acre" }) =>
  `${count.format(amount)} ${unit === "sq_ft" ? "SF" : amount === 1 ? "acre" : "acres"}`;
const perArea = ({ amount, unit }: { amount: number; unit: "USD" | "USD_per_sq_ft" }) =>
  `${dollars(amount)}${unit === "USD_per_sq_ft" ? " / SF" : ""}`;
const assessed = ({ amount, taxYear }: { amount: number; taxYear: number }) =>
  `${dollars(amount)} · ${taxYear} tax year`;
function rate({ amount, unit, period }: Rate) {
  const value = typeof amount === "number" ? dollars(amount) : amount.map(dollars).join("–");
  return `${value}${unit === "USD_per_sq_ft" ? " / SF" : ""} / ${period}`;
}

export function citationLabel({ provider, reportDate, page }: WebsiteCitation) {
  const parsed = reportDate ? new Date(`${reportDate}T00:00:00Z`) : null;
  const formattedDate = parsed && Number.isFinite(parsed.getTime()) ? day.format(parsed) : reportDate;
  return [provider, formattedDate, page && `Page ${page}`].filter(Boolean).join(" · ");
}

function field<T>(
  label: string,
  read: (facts: WebsiteFacts) => Fact<T, WebsiteCitation> | undefined,
  format: (value: T) => string,
  required = false,
): Field {
  const sourced = ({ value, evidence }: { value: T; evidence: WebsiteCitation[] }) => ({
    value: format(value),
    sources: evidence.map(citationLabel),
  });
  return {
    label,
    view(facts, includeMissing = true) {
      const fact = read(facts);
      if (!fact) return includeMissing && required ? { state: "unknown", value: unknown.not_reported } : undefined;
      switch (fact.state) {
        case "sourced":
          return { state: "sourced", ...sourced(fact) };
        case "conflict":
          return { state: "conflict", choices: fact.choices.map(sourced) };
        case "unknown":
          return { state: "unknown", value: unknown[fact.reason] };
      }
    },
  };
}

const leaseRate = field(
  "Lease rate",
  (facts) => facts.leaseRate,
  (value) => `${rate(value)} · ${basis[value.basis]}`,
  true,
);
const salePrice = field(
  "Sale price",
  (facts) => facts.salePrice,
  ({ amount }) => dollars(amount),
  true,
);
const buildingArea = field("Building area", (facts) => facts.buildingArea, area);
const offeredArea = field("Offered area", (facts) => facts.offeredArea, area);
const groups: { title: string; offering?: "sale" | "lease"; fields: Field[] }[] = [
  { title: "Purchase", offering: "sale", fields: [salePrice] },
  {
    title: "Lease",
    offering: "lease",
    fields: [
      leaseRate,
      offeredArea,
      field("Leased area", (facts) => facts.leasedArea, area),
      field(
        "Operating expenses",
        (facts) => facts.operatingExpenses,
        (value) => `${rate(value)} · ${basis[value.basis]}`,
      ),
      field("Tenant improvement allowance", (facts) => facts.tenantAllowance, perArea),
    ],
  },
  {
    title: "Property",
    fields: [
      buildingArea,
      field("Land area", (facts) => facts.landArea, area),
      field("Use", (facts) => facts.use, String),
      field("Year built", (facts) => facts.yearBuilt, String),
      field("Parking", (facts) => facts.parking, String),
      field("Availability", (facts) => facts.availability, String),
    ],
  },
  {
    title: "Public record",
    fields: [
      field("Parcel", (facts) => facts.parcelId, String),
      field("Owner of record", (facts) => facts.ownerOfRecord, String),
      field("Land use", (facts) => facts.landUse, String),
      field(
        "Zoning",
        (facts) => facts.zoning,
        (value) => value.join(", "),
      ),
      field("Assessed value", (facts) => facts.assessedValue, assessed),
      field("Market value", (facts) => facts.marketValue, assessed),
      field("Taxable value", (facts) => facts.taxableValue, assessed),
    ],
  },
];
const headline = {
  sale: [salePrice, buildingArea],
  lease: [leaseRate, offeredArea],
  sale_and_lease: [salePrice, leaseRate, buildingArea],
} as const;

const allFields: readonly Field[] = groups.flatMap(({ fields }) => fields);

export function presentationFactRows(facts: WebsiteFacts): { label: string; view: FactView }[] {
  return allFields.flatMap(({ label, view: read }) => {
    const view = read(facts, false);
    return view ? [{ label, view }] : [];
  });
}

export const offers = (offering: Candidate["offering"], kind: "sale" | "lease") =>
  offering === kind || offering === "sale_and_lease";
export const offeringLabel = { sale: "For sale", lease: "For lease", sale_and_lease: "For sale or lease" } as const;

export function candidateTitle({ identity: { address, suite } }: Pick<WebsiteCandidate, "identity">) {
  return suite ? `${address.street}, Suite ${suite}` : address.street;
}

export function candidateLocality({ identity: { address } }: Pick<WebsiteCandidate, "identity">) {
  return [address.city, [address.region, address.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ");
}

function factList(document: Document, facts: WebsiteFacts, fields: readonly Field[], cited: boolean) {
  const { el } = dom(document);
  const source = (sources: string[]) => (cited ? sources.map((label) => el("small", null, label)) : null);
  const rows = fields.flatMap(({ label, view: read }) => {
    const view = read(facts);
    if (!view) return [];
    const value: Child =
      view.state === "conflict"
        ? [
            el("span", null, "Sources differ"),
            view.choices.map((choice) => el("span", { class: "website-choice" }, choice.value, source(choice.sources))),
          ]
        : [el("span", null, view.value), view.state === "sourced" ? source(view.sources) : null];
    return [el("div", null, el("dt", null, label), el("dd", { "data-state": view.state }, value))];
  });
  return rows.length ? el("dl", { class: "website-facts" }, rows) : null;
}

export function headlineFacts(document: Document, candidate: WebsiteCandidate) {
  return factList(document, candidate.facts, headline[candidate.offering], false);
}

export function propertyDetail(document: Document, candidate: WebsiteCandidate, assets: ReadonlyMap<string, string>) {
  const { el } = dom(document);
  const title = candidateTitle(candidate);
  const images = candidate.media.flatMap(({ cropId, kind }) => {
    const src = assets.get(cropId);
    const alt = `${title} ${kind === "photo" ? "photo" : "floor plan"}`;
    return src ? [el("figure", null, el("img", { src, alt }))] : [];
  });
  return [
    el(
      "header",
      null,
      el("p", { class: "website-offering" }, offeringLabel[candidate.offering]),
      el("h2", { id: "website-detail-title" }, title),
      el("p", { class: "website-locality" }, candidateLocality(candidate)),
    ),
    candidate.websiteNote && el("p", { class: "website-note" }, candidate.websiteNote),
    images.length ? el("div", { class: "website-gallery" }, images) : null,
    groups.flatMap(({ title, offering, fields }) => {
      if (offering && !offers(candidate.offering, offering)) return [];
      const list = factList(document, candidate.facts, fields, true);
      return list ? [el("section", null, el("h3", null, title), list)] : [];
    }),
  ];
}
