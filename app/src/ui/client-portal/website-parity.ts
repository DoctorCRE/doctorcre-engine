import { z } from "zod/mini";
import type { ClientPortalView } from "../deal-client-portal.ts";
import { portalElement as el } from "./requests.ts";
import { defineSection, esc, fields, portalRequest } from "./sharing.ts";

const draftSchema = z.object({
  revision: z.int().check(z.positive()),
  properties: z.array(
    z.object({
      property_id: z.guid(),
      name: z.nullable(z.string()),
      address: z.string(),
      size_sf: z.nullable(z.int()),
      rate: z.nullable(z.string()),
      photo_href: z.nullable(z.string()),
    }),
  ),
  reactions: z.array(
    z.object({
      property_id: z.guid(),
      author: z.nullable(z.string()),
      reaction: z.string(),
      note: z.nullable(z.string()),
      tags: z.array(z.string()),
    }),
  ),
});

function reviewProperty(draft: z.infer<typeof draftSchema>, path: string) {
  return el(
    "ol",
    {},
    ...draft.properties.map((property) => {
      const title = property.name ?? property.address;
      const photo = `${path}/photos/${property.property_id}`;
      const details = [
        property.name ? property.address : null,
        property.size_sf === null ? null : `${property.size_sf.toLocaleString("en-US")} sq ft`,
        property.rate,
      ].filter(Boolean);
      const reactions = draft.reactions
        .filter(({ property_id }) => property_id === property.property_id)
        .map(({ author, reaction, note, tags }) =>
          el("li", {}, [author, reaction, note, ...tags].filter(Boolean).join(" · ")),
        );
      return el(
        "li",
        {},
        el("h4", {}, title),
        "\n      ",
        property.photo_href === photo ? el("img", { src: photo, alt: title, loading: "lazy" }) : "",
        "\n      ",
        details.length ? el("p", {}, details.join(" · ")) : "",
        "\n      ",
        reactions.length ? el("ul", {}, ...reactions) : "",
        "\n    ",
      );
    }),
  );
}

async function mountWebsiteParity(host: HTMLElement, deal: string) {
  try {
    const state = fields(await portalRequest(deal, "sharing/state"));
    const revision = state.website_parity_revision;
    if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 1) return;
    const endpoint = `websites/${revision}`;
    const draft = draftSchema.parse(await portalRequest(deal, endpoint));
    const hasWebsite = host.dataset.hasWebsite === "true";
    const button = el(
      "button",
      {
        class: !hasWebsite && !draft.properties.length ? "btn" : "btn btn-primary",
        type: "button",
        "data-website-matches": "",
      },
      hasWebsite ? "Confirm match and publish" : "Publish imported website",
    );
    const status = el("p", { role: "status" });
    const summary = hasWebsite
      ? `Compare revision ${draft.revision} with the legacy website above, then confirm it matches to publish in the client portal.`
      : draft.properties.length
        ? `No published website yet. Review imported revision ${draft.revision} before publishing it in the client portal.`
        : `Publishing revision ${draft.revision} will show clients an empty property list.`;
    const body = draft.properties.length
      ? reviewProperty(draft, `/api/engine/deals/${encodeURIComponent(deal)}/client-portal/${endpoint}`)
      : hasWebsite
        ? el(
            "p",
            { class: "deal-client-portal-none" },
            `Imported revision ${draft.revision} has no listed properties yet.`,
          )
        : "";
    const summaryLine = el("p", {}, summary);
    if (!hasWebsite && !draft.properties.length) summaryLine.classList.add("deal-client-portal-empty-warning");
    const section = el(
      "section",
      { class: "deal-client-portal", "aria-labelledby": "website-parity-heading" },
      "\n      ",
      el("h3", { id: "website-parity-heading" }, "Review imported website"),
      "\n      ",
      summaryLine,
      "\n      ",
      body,
      "\n    ",
      button,
      "\n      ",
      status,
      "\n    ",
    );
    section.normalize();
    host.replaceChildren(section);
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
    host.replaceChildren(el("p", { role: "status" }, "Couldn’t load the website review."));
  }
}

defineSection("deal-client-portal-website-parity", (host, deal) => void mountWebsiteParity(host, deal));

export function websiteParitySection({ deal, url }: ClientPortalView) {
  const hasWebsite = typeof url === "string" && /^https:\/\/[^/]/i.test(url);
  return `<deal-client-portal-website-parity data-deal="${esc(deal)}" data-has-website="${hasWebsite ? "true" : "false"}"></deal-client-portal-website-parity>`;
}
