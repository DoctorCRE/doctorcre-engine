import { z } from "zod";
import type { ClientPortalView } from "../deal-client-portal.ts";
import { defineSection, esc, fields, portalRequest } from "./sharing.ts";

const draftSchema = z.object({
  revision: z.number().int().positive(),
  properties: z.array(
    z.object({
      property_id: z.guid(),
      name: z.string().nullable(),
      address: z.string(),
      size_sf: z.number().int().nullable(),
      rate: z.string().nullable(),
      photo_href: z.string().nullable(),
    }),
  ),
  reactions: z.array(
    z.object({
      property_id: z.guid(),
      author: z.string().nullable(),
      reaction: z.string(),
      note: z.string().nullable(),
      tags: z.array(z.string()),
    }),
  ),
});

function reviewHtml(draft: z.infer<typeof draftSchema>, path: string) {
  const properties = draft.properties
    .map((property) => {
      const title = property.name ?? property.address;
      const photo = `${path}/photos/${property.property_id}`;
      const details = [
        property.name ? property.address : null,
        property.size_sf === null ? null : `${property.size_sf.toLocaleString("en-US")} sq ft`,
        property.rate,
      ].filter(Boolean);
      const reactions = draft.reactions
        .filter(({ property_id }) => property_id === property.property_id)
        .map(
          ({ author, reaction, note, tags }) =>
            `<li>${[author, reaction, note, ...tags].filter(Boolean).map(esc).join(" · ")}</li>`,
        )
        .join("");
      return `<li><h4>${esc(title)}</h4>
      ${property.photo_href === photo ? `<img src="${esc(photo)}" alt="${esc(title)}" loading="lazy">` : ""}
      ${details.length ? `<p>${details.map(esc).join(" · ")}</p>` : ""}
      ${reactions ? `<ul>${reactions}</ul>` : ""}
    </li>`;
    })
    .join("");
  return `<ol>${properties}</ol>
    <button class="btn btn-primary" type="button" data-website-matches>Matches</button>`;
}

async function mountWebsiteParity(host: HTMLElement, deal: string) {
  try {
    const state = fields(await portalRequest(deal, "sharing/state"));
    const revision = state.website_parity_revision;
    if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 1) return;
    const endpoint = `websites/${revision}`;
    const draft = draftSchema.parse(await portalRequest(deal, endpoint));
    host.innerHTML = `<section class="deal-client-portal" aria-labelledby="website-parity-heading">
      <h3 id="website-parity-heading">Review imported website</h3>
      <p>Compare this revision with the legacy website above. Choose Matches to publish it in the client portal.</p>
      ${reviewHtml(draft, `/api/engine/deals/${encodeURIComponent(deal)}/client-portal/${endpoint}`)}
      <p role="status"></p>
    </section>`;
    const button = host.querySelector<HTMLButtonElement>("[data-website-matches]");
    const status = host.querySelector<HTMLElement>('[role="status"]');
    if (!button || !status) return;
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await portalRequest(deal, endpoint, { decision: "matches" });
        button.hidden = true;
        status.textContent = "Website published in the client portal.";
      } catch {
        button.disabled = false;
        status.textContent = "Couldn’t publish this revision. Refresh the deal to review the current website.";
      }
    });
  } catch {
    host.innerHTML = '<p role="status">Couldn’t load the website review.</p>';
  }
}

defineSection("deal-client-portal-website-parity", (host, deal) => void mountWebsiteParity(host, deal));

export function websiteParitySection({ deal }: ClientPortalView) {
  return `<deal-client-portal-website-parity data-deal="${esc(deal)}"></deal-client-portal-website-parity>`;
}
