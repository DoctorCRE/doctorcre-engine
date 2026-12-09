import { z } from "zod";
import { escapePortalHtml as esc } from "./documents.ts";

const text = z.string().nullable();
const reactions = z.enum(["love", "maybe", "pass"]);
const labels = {
  love: { icon: "♡", label: "Love" },
  maybe: { icon: "◐", label: "Maybe" },
  pass: { icon: "×", label: "Pass" },
};
const dataSchema = z.object({
  deal: z.uuid(),
  preview: z.boolean(),
  writable: z.boolean(),
  csrf: text,
  properties: z.array(
    z.object({
      release_id: z.uuid(),
      property_id: z.uuid(),
      name: text,
      address: text,
      suite_label: text,
      cost_as_of_on: text,
      estimated_monthly_cost: z.string().regex(/^\d+$/).nullable(),
      build_out_contribution: text,
      parking_summary: text,
      space_notes: text,
      has_photo: z.boolean(),
      reactions: z.array(
        z.object({
          author: text,
          mine: z.boolean().nullable(),
          reaction: reactions,
          note: text,
          tags: z.array(z.string()).nullable(),
        }),
      ),
    }),
  ),
});
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

export function propertiesSection(data: unknown) {
  const result = dataSchema.safeParse(data);
  if (!result.success) return "";
  const { deal, preview, writable, csrf, properties } = result.data;
  const prefix = preview ? "/preview" : "";
  return `<section><h1>Shortlist</h1>${preview ? "<p>Preview is read only</p>" : ""}
    ${
      properties.length
        ? properties
            .map((property) => {
              const mine = property.reactions.find((item) => item.mine);
              const title = property.name ?? property.address ?? "Property";
              const date = property.cost_as_of_on;
              return `<article>
        <h2>${esc(title)}</h2>
        ${property.name && property.address ? `<p>${esc(property.address)}</p>` : ""}
        ${property.suite_label ? `<p>${esc(property.suite_label)}</p>` : ""}
        ${property.has_photo ? `<figure class="portal-media"><img width="320" loading="lazy" alt="${esc(title)}" src="${prefix}/files/${property.release_id}?photo=1"></figure>` : ""}
        <h3>Estimated monthly space cost</h3>
        ${
          property.estimated_monthly_cost === null
            ? "<p>Ask your broker</p>"
            : `<p>${dollars.format(BigInt(property.estimated_monthly_cost))} per month</p>
          <p>Includes base rent and estimated operating expenses${date ? ` · As of <time datetime="${esc(date)}">${esc(date)}</time>` : ""}</p>`
        }
        ${property.build_out_contribution ? `<p>Build-out contribution · ${esc(property.build_out_contribution)}</p>` : ""}
        ${property.parking_summary ? `<p>Parking · ${esc(property.parking_summary)}</p>` : ""}
        ${property.space_notes ? `<p>${esc(property.space_notes)}</p>` : ""}
        ${
          writable || preview
            ? `<form method="post" action="/deals/${deal}/properties/${property.property_id}/reaction">
          <input type="hidden" name="csrf" value="${esc(csrf ?? "")}">
          <fieldset${writable ? "" : " disabled"}><legend>Your reaction</legend>
            ${Object.entries(labels)
              .map(
                ([key, { icon, label }]) =>
                  `<button type="submit" name="reaction" value="${key}" aria-pressed="${mine?.reaction === key}"><span aria-hidden="true">${icon}</span> ${label}</button>`,
              )
              .join(" ")}
            <details><summary>Add a note or tags</summary>
              <p><label>Note <textarea name="note">${esc(mine?.note ?? "")}</textarea></label></p>
              <p><label>Tags, separated by commas <input name="tags" value="${esc(mine?.tags?.join(", ") ?? "")}"></label></p>
            </details>
          </fieldset>
        </form>`
            : ""
        }
        ${
          property.reactions.length
            ? `<ul>${property.reactions
                .map(
                  ({ author, reaction, note, tags }) =>
                    `<li>${esc(author ?? "Earlier website response")} · ${labels[reaction].label}${note ? `<p>${esc(note)}</p>` : ""}
            ${tags?.length ? `<p>${esc(tags.join(", "))}</p>` : ""}</li>`,
                )
                .join("")}</ul>`
            : ""
        }
      </article>`;
            })
            .join("")
        : "<p>No properties shared yet.</p>"
    }
  </section>`;
}
