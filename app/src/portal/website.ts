import { z } from "zod";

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
  deals: z.array(z.object({ deal_id: id, name: z.string() })),
  release_id: id,
  properties: z.array(property),
  preview: z.object({ contact: z.string(), app_origin: z.string() }).nullable(),
});

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function websiteSection(data: unknown): string {
  const website = page.safeParse(data).data;
  if (!website) return "<h1>This website isn’t available</h1>";
  const { deal_id, deals, release_id, properties, preview } = website;
  const prefix = preview ? "/preview" : "";
  const app = preview ? URL.parse(preview.app_origin) : null;
  const back =
    app?.protocol === "https:" && app.href === `${app.origin}/`
      ? `<a href="${app.origin}/deals?deal=${deal_id}">Back to the App</a>`
      : "";
  const banner = preview
    ? `<aside class="portal-preview" aria-label="Broker Preview">Broker Preview — Viewing as ${escapeHtml(preview.contact)}. Preview is read only. ${back}</aside>`
    : "";
  const switcher = `<nav aria-label="Switch deals"><ul>${deals
    .map(
      (deal) => `
    <li><a href="${prefix}/deals/${deal.deal_id}"${deal.deal_id === deal_id ? ' aria-current="true"' : ""}>${escapeHtml(deal.name)}</a></li>
  `,
    )
    .join("")}</ul></nav>`;
  const cards = properties
    .map(({ property_id, name, address, size_sf, rate, photo_href }) => {
      const approved = `${prefix}/deals/${deal_id}/website/photos/${property_id}?release=${release_id}`;
      return `<li><article>
      <h2>${escapeHtml(name ?? address)}</h2>
      ${photo_href === approved ? `<img src="${approved}" alt="${escapeHtml(name ?? address)}" loading="lazy">` : ""}
      ${name ? `<p>${escapeHtml(address)}</p>` : ""}
      <dl>
        ${size_sf === null ? "" : `<dt>Size</dt><dd>${size_sf.toLocaleString("en-US")} sq ft</dd>`}
        ${rate ? `<dt>Rate</dt><dd>${escapeHtml(rate)}</dd>` : ""}
      </dl>
    </article></li>`;
    })
    .join("");
  const title = deals.find((deal) => deal.deal_id === deal_id)?.name ?? "Deal website";
  return `${banner}${switcher}<h1>${escapeHtml(title)}</h1><ol aria-label="Properties">${cards}</ol>`;
}
