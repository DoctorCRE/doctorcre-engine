import { z } from "zod";
import { shortlistFacts, shortlistFeedbackPath, shortlistQuestions } from "../../../shared/client-shortlist.ts";
import { esc, portalPath, viewerOf } from "./home.ts";

const id = z.guid();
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
});

export function websiteSection(data: unknown): string {
  const website = page.safeParse(data).data;
  if (!website) return "<h1>This website isn’t available</h1>";
  const { deal_id, release_id, properties } = website;
  const viewer = viewerOf(data);
  const prefix = portalPath(viewer, "");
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
  const title = viewer.deals.find((deal) => deal.id === deal_id)?.name ?? "Deal website";
  if (!cards) return `<h1>${esc(title)}</h1><p>No shortlisted properties.</p>`;
  const feedback = shortlistFeedbackPath(deal_id, viewer.preview);
  return `<h1>${esc(title)}</h1>
    <h2>Comparison highlights</h2><ul class="site-properties" aria-label="Properties">${cards}</ul>
    <section>${shortlistQuestions()}<a class="portal-primary" href="${feedback}">Share feedback</a></section>`;
}
