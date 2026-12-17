import { z } from "zod";
import { shortlistFacts, shortlistFeedbackPath, shortlistQuestions } from "../../../shared/client-shortlist.ts";
import { esc, portalPath, viewerOf } from "./home.ts";

const id = z.guid();
const citationSchema = z.object({
  provider: z.string(),
  reportDate: z.string().optional(),
  page: z.number().int().positive().optional(),
});
const sourcedFactSchema = z.object({
  state: z.literal("sourced"),
  value: z.unknown(),
  evidence: z.array(citationSchema).min(1),
});
const factSchema = z.discriminatedUnion("state", [
  sourcedFactSchema,
  z.object({ state: z.literal("conflict"), choices: z.array(sourcedFactSchema).min(2) }),
  z.object({ state: z.literal("unknown"), reason: z.enum(["not_reported", "unavailable", "unconfirmed"]) }),
]);
export const portalPresentationCandidateSchema = z.object({
  id,
  propertyId: id.optional(),
  identity: z.object({
    address: z.object({
      street: z.string(),
      city: z.string().optional(),
      region: z.string().optional(),
      postalCode: z.string().optional(),
    }),
    suite: z.string().optional(),
  }),
  offering: z.enum(["sale", "lease", "sale_and_lease"]),
  facts: z.record(z.string(), factSchema.optional()),
  media: z.array(z.object({ cropId: id, kind: z.enum(["photo", "floor_plan"]), href: z.string() })),
  websiteNote: z.string().optional(),
});
export const portalPresentationBrandSchema = z.object({
  name: z.string(),
  disclosure: z.string().optional(),
  primaryColor: z.string(),
  accentColor: z.string(),
  logoAssetId: id.optional(),
});
const presentationSchema = z.object({
  release_id: id,
  template_version: z.number().int().positive(),
  brand: portalPresentationBrandSchema,
  candidates: z.array(portalPresentationCandidateSchema),
});

const property = z.object({
  property_id: id,
  name: z.string().nullable(),
  address: z.string(),
  size_sf: z.number().int().positive().nullable(),
  rate: z.string().nullable(),
  photo_href: z.string().nullable(),
});
const page = z.object({
  deal_id: id,
  release_id: id,
  properties: z.array(property),
  presentation: presentationSchema.nullish(),
});

export type PortalPresentationCandidate = z.infer<typeof portalPresentationCandidateSchema>;
type Citation = z.infer<typeof citationSchema>;

const offeringLabels: Record<PortalPresentationCandidate["offering"], string> = {
  sale: "For sale",
  lease: "For lease",
  sale_and_lease: "For sale or lease",
};
const unknownLabels = {
  not_reported: "Not reported",
  unavailable: "Unavailable",
  unconfirmed: "Unconfirmed",
} as const;
const basisLabels: Record<string, string> = {
  base: "Base rent",
  all_in: "All-in",
  nnn: "NNN",
  cam: "CAM",
};
const factOrder: [string, string][] = [
  ["salePrice", "Sale price"],
  ["leaseRate", "Lease rate"],
  ["offeredArea", "Offered area"],
  ["buildingArea", "Building area"],
  ["leasedArea", "Leased area"],
  ["landArea", "Land area"],
  ["operatingExpenses", "Operating expenses"],
  ["tenantAllowance", "Tenant improvement allowance"],
  ["yearBuilt", "Year built"],
  ["use", "Use"],
  ["parking", "Parking"],
  ["availability", "Availability"],
  ["parcelId", "Parcel"],
  ["ownerOfRecord", "Owner of record"],
  ["assessedValue", "Assessed value"],
  ["marketValue", "Market value"],
  ["taxableValue", "Taxable value"],
  ["landUse", "Land use"],
  ["zoning", "Zoning"],
];

const numberFmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const dateFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

function formatUsd(amount: number): string {
  return amount.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

function formatRateRecord(record: Record<string, unknown>): string {
  const raw = record.amount;
  const amountText = Array.isArray(raw)
    ? `${formatUsd(Number(raw[0]))}–${formatUsd(Number(raw[1]))}`
    : formatUsd(Number(raw));
  const unitText = record.unit === "USD_per_sq_ft" ? " / SF" : "";
  const basis = basisLabels[String(record.basis)] ?? String(record.basis);
  return `${amountText}${unitText} / ${String(record.period)} · ${basis}`;
}

function formatMeasureRecord(record: Record<string, unknown>): string {
  const amount = Number(record.amount);
  switch (record.unit) {
    case "sq_ft":
      return `${numberFmt.format(amount)} SF`;
    case "acre":
      return `${numberFmt.format(amount)} ${amount === 1 ? "acre" : "acres"}`;
    case "USD_per_sq_ft":
      return `${formatUsd(amount)} / SF`;
    case "USD":
      return formatUsd(amount);
    default:
      return "";
  }
}

function formatObjectFact(value: object): string {
  const record = Object.fromEntries(Object.entries(value));
  if ("period" in record && "basis" in record && "unit" in record) return formatRateRecord(record);
  if ("taxYear" in record && "amount" in record)
    return `${formatUsd(Number(record.amount))} · ${String(record.taxYear)} tax year`;
  if ("amount" in record && "unit" in record) return formatMeasureRecord(record);
  return "";
}

function formatFactValue(field: string, value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return field === "yearBuilt" ? String(value) : numberFmt.format(value);
  if (Array.isArray(value)) return value.map(String).join(", ");
  return value && typeof value === "object" ? formatObjectFact(value) : String(value ?? "");
}

function formatCitation({ provider, reportDate, page }: Citation): string {
  const parsedDate = reportDate ? new Date(`${reportDate}T00:00:00Z`) : null;
  const formattedDate = parsedDate && Number.isFinite(parsedDate.getTime()) ? dateFmt.format(parsedDate) : reportDate;
  return [provider, formattedDate, page ? `Page ${page}` : ""].filter(Boolean).join(" · ");
}

export function renderPresentationFacts(facts: PortalPresentationCandidate["facts"], compact = false): string {
  const rows = factOrder.flatMap(([key, label]) => {
    const fact = facts[key];
    if (!fact) return [];
    if (fact.state === "unknown") {
      return [`<div><dt>${esc(label)}</dt><dd>${esc(unknownLabels[fact.reason])}</dd></div>`];
    }
    if (fact.state === "conflict") {
      const choices = fact.choices
        .map((choice) => {
          const cited = choice.evidence.map(formatCitation).join("; ");
          return `<span class="portal-fact-choice">${esc(formatFactValue(key, choice.value))}${cited ? ` <small>(${esc(cited)})</small>` : ""}</span>`;
        })
        .join("");
      return [`<div><dt>${esc(label)}</dt><dd>Sources differ: ${choices}</dd></div>`];
    }
    const cited = fact.evidence.map(formatCitation).join("; ");
    return [
      `<div><dt>${esc(label)}</dt><dd>${esc(formatFactValue(key, fact.value))}${!compact && cited ? ` <small>${esc(cited)}</small>` : ""}</dd></div>`,
    ];
  });
  return rows.length ? `<dl class="portal-presentation-facts">${rows.join("")}</dl>` : "";
}

export function verifiedMediaHref(prefix: string, dealId: string, releaseId: string, cropId: string, href: string) {
  const expected = `${prefix}/deals/${dealId}/media/${cropId}?release=${releaseId}`;
  return href === expected ? expected : null;
}

function candidateTitle({ identity: { address, suite } }: PortalPresentationCandidate): string {
  return suite ? `${address.street}, Suite ${suite}` : address.street;
}

function candidateLocality({ identity: { address } }: PortalPresentationCandidate): string {
  return [address.city, [address.region, address.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ");
}

function candidateCitations(candidate: PortalPresentationCandidate): string[] {
  return Object.values(candidate.facts).flatMap((fact) => {
    if (!fact || fact.state === "unknown") return [];
    const entries = fact.state === "sourced" ? [fact] : fact.choices;
    return entries.flatMap(({ evidence }) =>
      evidence.map(({ provider, reportDate }) => formatCitation({ provider, reportDate })),
    );
  });
}

function collectSources(candidates: readonly PortalPresentationCandidate[]): string[] {
  return [...new Set(candidates.flatMap(candidateCitations))];
}

function renderPresentationWebsite(
  dealId: string,
  title: string,
  prefix: string,
  preview: boolean,
  presentation: z.infer<typeof presentationSchema>,
): string {
  const { brand, candidates, release_id } = presentation;
  const feedback = `${prefix}/deals/${dealId}/properties`;
  const messages = shortlistFeedbackPath(dealId, preview);
  const cards = candidates
    .map((candidate, index) => {
      const heading = candidateTitle(candidate);
      const locality = candidateLocality(candidate);
      const mediaHtml = candidate.media
        .flatMap(({ cropId, kind, href }) => {
          const safeSrc = verifiedMediaHref(prefix, dealId, release_id, cropId, href);
          if (!safeSrc) return [];
          const alt = `${heading} ${kind === "photo" ? "photo" : "floor plan"}`;
          return [`<figure class="portal-media"><img src="${esc(safeSrc)}" alt="${esc(alt)}" loading="lazy"></figure>`];
        })
        .join("");
      return `<li data-presentation-candidate="${esc(candidate.id)}"><article class="portal-presentation-card">
        <div class="portal-presentation-head">
          <span class="portal-badge">${index + 1} · ${esc(offeringLabels[candidate.offering])}</span>
          <h3>${esc(heading)}</h3>
          ${locality ? `<p class="muted">${esc(locality)}</p>` : ""}
        </div>
        ${mediaHtml || '<p class="muted">No approved photo</p>'}
        ${candidate.websiteNote ? `<p class="portal-presentation-note">${esc(candidate.websiteNote)}</p>` : ""}
        ${renderPresentationFacts(candidate.facts)}
      </article></li>`;
    })
    .join("");
  const sources = collectSources(candidates);
  return `<p class="portal-presentation-brand">${esc(brand.name)}</p>
    <h1>${esc(title)}</h1>
    ${
      cards
        ? `<h2>Properties</h2><ul class="site-properties portal-presentation-grid" aria-label="Properties">${cards}</ul>`
        : "<p>No properties included.</p>"
    }
    ${
      sources.length
        ? `<section class="portal-presentation-sources" aria-label="Sources"><h2>Sources</h2><ul>${sources.map((label) => `<li>${esc(label)}</li>`).join("")}</ul></section>`
        : ""
    }
    <section class="portal-presentation-feedback">${shortlistQuestions()}<div class="portal-presentation-actions"><a class="portal-primary" href="${esc(feedback)}">Share feedback</a> <a href="${esc(messages)}">Message your broker</a></div></section>
    ${brand.disclosure ? `<footer class="portal-presentation-disclosure"><p class="muted">${esc(brand.disclosure)}</p></footer>` : ""}`;
}

export function websiteSection(data: unknown): string {
  const website = page.safeParse(data).data;
  if (!website) return "<h1>This website isn’t available</h1>";
  const { deal_id, release_id, properties, presentation } = website;
  const viewer = viewerOf(data);
  const prefix = portalPath(viewer, "");
  const title = viewer.deals.find((deal) => deal.id === deal_id)?.name ?? "Deal website";
  if (presentation) {
    return renderPresentationWebsite(deal_id, title, prefix, Boolean(viewer.preview), presentation);
  }
  const cards = properties
    .map((property) => {
      const { property_id, name, address, photo_href } = property;
      const approved = `${prefix}/deals/${deal_id}/website/photos/${property_id}?release=${release_id}`;
      return `<li><article>
      <h3>${esc(name ?? address)}</h3>
      ${photo_href === approved ? `<figure class="portal-media"><img src="${approved}" alt="${esc(name ?? address)}" loading="lazy"></figure>` : ""}
      ${name ? `<p>${esc(address)}</p>` : ""}
      ${shortlistFacts(property)}
    </article></li>`;
    })
    .join("");
  if (!cards) return `<h1>${esc(title)}</h1><p>No shortlisted properties.</p>`;
  const feedback = shortlistFeedbackPath(deal_id, viewer.preview);
  return `<h1>${esc(title)}</h1>
    <h2>Comparison highlights</h2><ul class="site-properties" aria-label="Properties">${cards}</ul>
    <section>${shortlistQuestions()}<a class="portal-primary" href="${feedback}">Share feedback</a></section>`;
}
