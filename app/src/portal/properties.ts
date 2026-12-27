import { z } from "zod";
import type { PortalViewer } from "../../../shared/portal-viewer.ts";
import { closedNotice, dayLabel, esc, messageLabel } from "./home.ts";

const text = z.string().nullable();
const reactions = z.enum(["love", "maybe", "pass"]);
const labels = {
  love: { icon: "♡", label: "Love" },
  maybe: { icon: "◐", label: "Maybe" },
  pass: { icon: "×", label: "Pass" },
};
const dataSchema = z.object({
  deal: z.guid(),
  preview: z.boolean(),
  writable: z.boolean(),
  csrf: text,
  properties: z.array(
    z.object({
      release_id: z.guid(),
      property_id: z.guid(),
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

export function propertiesSection(data: unknown, viewer: PortalViewer) {
  const result = dataSchema.safeParse(data);
  if (!result.success) return "";
  const { deal, preview, writable, csrf, properties } = result.data;
  const prefix = preview ? "/preview" : "";
  const partner = viewer.deals.find(({ id }) => id === deal)?.partner_first_name;
  return `<h1>Shortlist</h1>${closedNotice(writable, preview)}<section class="shortlist">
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
        <div class="space-cost"><h3>Estimated monthly space cost</h3>
        ${
          property.estimated_monthly_cost === null
            ? `<p><a href="${prefix}/deals/${deal}/messages">${esc(partner ? `Ask ${partner}` : messageLabel())}</a></p>`
            : `<p><strong>${dollars.format(BigInt(property.estimated_monthly_cost))}</strong> per month</p>
          <p class="muted">Includes base rent and estimated operating expenses${date ? ` · As of <time datetime="${esc(date)}">${dayLabel(date)}</time>` : ""}</p>`
        }
        </div>
        ${property.build_out_contribution ? `<p>Build-out contribution · ${esc(property.build_out_contribution)}</p>` : ""}
        ${property.parking_summary ? `<p>Parking · ${esc(property.parking_summary)}</p>` : ""}
        ${property.space_notes ? `<p>${esc(property.space_notes)}</p>` : ""}
        <form method="post" action="${prefix}/deals/${deal}/properties/${property.property_id}/reaction">
          <input type="hidden" name="csrf" value="${esc(csrf ?? "")}">
          <fieldset${writable && !preview ? "" : " disabled"}><legend>Your reaction</legend>
            <div class="reactions">${Object.entries(labels)
              .map(
                ([key, { icon, label }]) =>
                  `<button type="submit" name="reaction" value="${key}" aria-pressed="${mine?.reaction === key}"><span aria-hidden="true">${icon}</span> ${label}</button>`,
              )
              .join(" ")}</div>
            <details><summary>Add a note or tags</summary>
              <p><label>Note <textarea name="note">${esc(mine?.note ?? "")}</textarea></label></p>
              <p><label>Tags, separated by commas <input name="tags" value="${esc(mine?.tags?.join(", ") ?? "")}"></label></p>
            </details>
          </fieldset>
        </form>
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
        : '<p class="empty-state">No properties shared yet.</p>'
    }
  </section>`;
}
