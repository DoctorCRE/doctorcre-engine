import { z } from "zod";
import { shortlistFacts, shortlistFeedbackPath, shortlistQuestions } from "../../../shared/client-shortlist.ts";
import type { Fact, ListingFacts } from "../../../shared/presentation-wire.ts";
import {
  candidateLocality,
  candidateTitle,
  offeringLabel,
  presentationFactRows,
  type WebsiteCandidate,
  type WebsiteCitation,
} from "../ui/presentation/property-detail.ts";
import { citations, renderWebsite } from "../ui/presentation/website.ts";
import { esc, messageLabel, portalPath, viewerOf } from "./home.ts";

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

const mediaSchema = z.object({ cropId: id, kind: z.enum(["photo", "floor_plan"]) });
const websiteCandidateSchema = z.object({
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
  locator: z
    .object({
      point: z.tuple([z.number(), z.number()]),
      precision: z.enum(["approximate", "reviewed_destination"]),
    })
    .optional(),
  media: z.array(mediaSchema),
  websiteNote: z.string().optional(),
}) satisfies z.ZodType<WebsiteCandidate>;
export const portalPresentationCandidateSchema = websiteCandidateSchema.extend({
  media: z.array(mediaSchema.extend({ href: z.string() })),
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
const portalWebsiteSchema = z.object({
  title: z.string(),
  brand: portalPresentationBrandSchema,
  candidates: z.array(websiteCandidateSchema),
  assets: z.array(z.tuple([id, z.string()])),
});
type PortalWebsite = z.infer<typeof portalWebsiteSchema>;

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

function portalWebsite(
  dealId: string,
  prefix: string,
  title: string,
  { release_id, brand, candidates }: z.infer<typeof presentationSchema>,
): PortalWebsite {
  const assets: [string, string][] = [];
  const verified = candidates.map(({ media, ...candidate }) => ({
    ...candidate,
    media: media.flatMap(({ cropId, kind, href }) => {
      const src = verifiedMediaHref(prefix, dealId, release_id, cropId, href);
      if (!src) return [];
      assets.push([cropId, src]);
      return [{ cropId, kind }];
    }),
  }));
  return { title, brand, candidates: verified, assets };
}

function fallbackCard(candidate: PortalWebsite["candidates"][number], number: number, assets: Map<string, string>) {
  const title = candidateTitle(candidate);
  const photo = candidate.media.find(({ kind }) => kind === "photo");
  const src = photo && assets.get(photo.cropId);
  return `<li class="website-card" data-candidate="${esc(candidate.id)}">
    <figure class="website-photo">${src ? `<img src="${esc(src)}" alt="${esc(title)}" loading="lazy">` : "<span>No approved photo</span>"}</figure>
    <div class="website-card-body">
      <p class="website-card-meta"><span class="website-number">${number}</span>${esc(offeringLabel[candidate.offering])}</p>
      <h3>${esc(title)}</h3>
      <p class="website-locality">${esc(candidateLocality(candidate))}</p>
      ${candidate.websiteNote ? `<p>${esc(candidate.websiteNote)}</p>` : ""}
      ${renderPresentationFacts(candidate.facts)}
    </div>
  </li>`;
}

/** The no-script page; the portal bundle replaces it with the shared presentation website. */
function websiteFallback({ title, brand, candidates, assets }: PortalWebsite) {
  const media = new Map(assets);
  const sources = citations(candidates);
  return `<div class="presentation-website">
    <header class="website-masthead"><div class="website-brand"><span>${esc(brand.name)}</span></div><h1>${esc(title)}</h1></header>
    <main>
      <section aria-label="Properties">${
        candidates.length
          ? `<ol class="website-cards">${candidates.map((candidate, index) => fallbackCard(candidate, index + 1, media)).join("")}</ol>`
          : "<p>No properties staged.</p>"
      }</section>
      ${sources.length ? `<section aria-label="Sources"><h2>Sources</h2><ul class="website-sources">${sources.map((label) => `<li>${esc(label)}</li>`).join("")}</ul></section>` : ""}
    </main>
    <footer class="website-footer">${brand.disclosure ? `<p>${esc(brand.disclosure)}</p>` : ""}<p>Hosted on DoctorCRE</p></footer>
  </div>`;
}

function presentationWebsite(website: PortalWebsite, feedback: string, messages: string, message: string) {
  return `<div data-portal-website="${esc(JSON.stringify(website))}">${websiteFallback(website)}</div>
    <section class="portal-presentation-feedback">${shortlistQuestions()}<div class="portal-presentation-actions"><a class="portal-primary" href="${esc(feedback)}">Share feedback</a> <a href="${esc(messages)}">${esc(message)}</a></div></section>`;
}

export function mountPortalWebsite() {
  const host = document.querySelector<HTMLElement>("[data-portal-website]");
  const website = host && portalWebsiteSchema.safeParse(JSON.parse(host.dataset.portalWebsite ?? "null")).data;
  if (!host || !website) return;
  host.replaceChildren();
  renderWebsite(host, { ...website, assets: new Map(website.assets) });
}

export function websiteSection(data: unknown): string {
  const website = page.safeParse(data).data;
  if (!website) return "<h1>This website isn’t available</h1>";
  const { deal_id, release_id, properties, presentation } = website;
  const viewer = viewerOf(data);
  const prefix = portalPath(viewer, "");
  const deal = viewer.deals.find(({ id }) => id === deal_id);
  const title = deal?.name ?? "Deal website";
  if (presentation)
    return presentationWebsite(
      portalWebsite(deal_id, prefix, title, presentation),
      `${prefix}/deals/${deal_id}/properties`,
      shortlistFeedbackPath(deal_id, viewer.preview),
      messageLabel(deal?.partner_first_name),
    );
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
