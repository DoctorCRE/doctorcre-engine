import { z } from "zod";
import { shortlistFacts, shortlistFeedbackPath, shortlistQuestions } from "../../../shared/client-shortlist.ts";
import type { Fact, ListingFacts } from "../../../shared/presentation-wire.ts";
import {
  candidateLocality,
  candidateTitle,
  citationLabel,
  offeringLabel,
  presentationFactRows,
  type WebsiteCitation,
} from "../ui/presentation/property-detail.ts";
import { esc, portalPath, viewerOf } from "./home.ts";

const id = z.guid();
const citationSchema = z.object({
  provider: z.string(),
  reportDate: z.string().optional(),
  page: z.number().int().positive().optional(),
}) satisfies z.ZodType<WebsiteCitation>;

function fact<T>(value: z.ZodType<T>) {
  const sourced = z.object({ state: z.literal("sourced"), value, evidence: z.tuple([citationSchema], citationSchema) });
  return z
    .discriminatedUnion("state", [
      sourced,
      z.object({ state: z.literal("conflict"), choices: z.tuple([sourced, sourced], sourced) }),
      z.object({ state: z.literal("unknown"), reason: z.enum(["not_reported", "unavailable", "unconfirmed"]) }),
    ])
    .optional() satisfies z.ZodType<Fact<T, WebsiteCitation> | undefined>;
}

const area = fact(z.object({ amount: z.number(), unit: z.enum(["sq_ft", "acre"]) }));
const rate = fact(
  z.object({
    amount: z.union([z.number(), z.tuple([z.number(), z.number()])]),
    unit: z.enum(["USD_per_sq_ft", "USD"]),
    period: z.enum(["month", "year"]),
    basis: z.enum(["base", "all_in", "nnn", "cam"]),
  }),
);
const assessed = fact(z.object({ amount: z.number(), unit: z.literal("USD"), taxYear: z.number().int() }));
const textFact = fact(z.string());
const portalFactsSchema = z.object({
  buildingArea: area,
  offeredArea: area,
  leasedArea: area,
  landArea: area,
  salePrice: fact(z.object({ amount: z.number(), unit: z.literal("USD") })),
  leaseRate: rate,
  operatingExpenses: rate,
  tenantAllowance: fact(z.object({ amount: z.number(), unit: z.enum(["USD", "USD_per_sq_ft"]) })),
  yearBuilt: fact(z.number().int()),
  use: textFact,
  parking: textFact,
  availability: textFact,
  parcelId: textFact,
  ownerOfRecord: textFact,
  assessedValue: assessed,
  marketValue: assessed,
  taxableValue: assessed,
  landUse: textFact,
  zoning: fact(z.array(z.string())),
}) satisfies z.ZodType<ListingFacts<WebsiteCitation>>;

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
  facts: portalFactsSchema,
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

export function renderPresentationFacts(facts: PortalPresentationCandidate["facts"], compact = false): string {
  const rows = presentationFactRows(facts).map(({ label, view }) => {
    if (view.state === "unknown") {
      return `<div><dt>${esc(label)}</dt><dd>${esc(view.value)}</dd></div>`;
    }
    if (view.state === "conflict") {
      const choices = view.choices
        .map((choice) => {
          const cited = choice.sources.join("; ");
          return `<span class="portal-fact-choice">${esc(choice.value)}${cited ? ` <small>(${esc(cited)})</small>` : ""}</span>`;
        })
        .join("");
      return `<div><dt>${esc(label)}</dt><dd>Sources differ: ${choices}</dd></div>`;
    }
    const cited = view.sources.join("; ");
    return `<div><dt>${esc(label)}</dt><dd>${esc(view.value)}${!compact && cited ? ` <small>${esc(cited)}</small>` : ""}</dd></div>`;
  });
  return rows.length ? `<dl class="portal-presentation-facts">${rows.join("")}</dl>` : "";
}

export function verifiedMediaHref(prefix: string, dealId: string, releaseId: string, cropId: string, href: string) {
  const expected = `${prefix}/deals/${dealId}/media/${cropId}?release=${releaseId}`;
  return href === expected ? expected : null;
}

function candidateCitations(candidate: PortalPresentationCandidate): string[] {
  return Object.values(candidate.facts).flatMap((fact) => {
    if (!fact || fact.state === "unknown") return [];
    const entries = fact.state === "sourced" ? [fact] : fact.choices;
    return entries.flatMap(({ evidence }) =>
      evidence.map(({ provider, reportDate }) => citationLabel({ provider, reportDate })),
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
          <span class="portal-badge">${index + 1} · ${esc(offeringLabel[candidate.offering])}</span>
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
