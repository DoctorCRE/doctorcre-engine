import { z } from "zod";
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
    .map(({ property_id, name, address, size_sf, rate, photo_href }) => {
      const approved = `${prefix}/deals/${deal_id}/website/photos/${property_id}?release=${release_id}`;
      return `<li><article>
      <h2>${esc(name ?? address)}</h2>
      ${photo_href === approved ? `<figure class="portal-media"><img src="${approved}" alt="${esc(name ?? address)}" loading="lazy"></figure>` : ""}
      ${name ? `<p>${esc(address)}</p>` : ""}
      <dl>
        ${size_sf === null ? "" : `<dt>Size</dt><dd>${size_sf.toLocaleString("en-US")} sq ft</dd>`}
        ${rate ? `<dt>Rate</dt><dd>${esc(rate)}</dd>` : ""}
      </dl>
    </article></li>`;
    })
    .join("");
  const title = viewer.deals.find((deal) => deal.id === deal_id)?.name ?? "Deal website";
  return `<h1>${esc(title)}</h1><ol class="site-properties" aria-label="Properties">${cards}</ol>`;
}
