import { z } from "zod/mini";
import type { ClientPortalView } from "../deal-client-portal.ts";
import { portalEscape as esc, portalPartnerPath, savePortalPartner } from "./requests.ts";

const text = z.nullable(z.string());
const rsvp = z.enum(["confirmed", "needs_reschedule"]);
const response = z.object({
  party_id: z.uuid(),
  name: z.string(),
  response: rsvp,
  note: text,
  stop_notes: z.record(z.string(), z.string()),
});
const revision = z.object({
  id: z.uuid(),
  plan_revision: z.number(),
  release_id: z.nullable(z.uuid()),
  itinerary: z.object({
    time_zone: z.string(),
    stops: z.array(z.object({ property_id: z.uuid(), address: text, suite: text, note: text })),
  }),
  responses: z.array(response),
});
const tours = z.object({
  contacts: z.array(z.object({ party_id: z.uuid(), name: z.string() })),
  reactions: z.array(
    z.object({
      address: z.string(),
      property: text,
      contact: text,
      reaction: z.enum(["love", "maybe", "pass"]),
      note: text,
      tags: z.array(z.string()),
    }),
  ),
  tours: z.array(
    z.object({
      id: z.uuid(),
      planned_on: z.string(),
      stops: z.array(
        z.object({
          property_id: z.uuid(),
          position: z.number(),
          address: z.string(),
          planned_start_time: text,
          suite_label: text,
        }),
      ),
      revisions: z.array(revision),
    }),
  ),
});

const responseLabels = { confirmed: "Confirmed", needs_reschedule: "Needs to reschedule" };
const reactionLabels = { love: "Love", maybe: "Maybe", pass: "Pass" };

function responses(rows: z.infer<typeof response>[], stops: { address: string | null }[]) {
  return rows
    .map(
      ({ name, response, note, stop_notes }) =>
        `<li>${esc(name)} · ${responseLabels[response]}${note ? `<p>${esc(note)}</p>` : ""}
      ${Object.entries(stop_notes)
        .map(
          ([position, value]) =>
            `<p>${esc(stops[Number(position) - 1]?.address ?? `Stop ${position}`)} · ${esc(value)}</p>`,
        )
        .join("")}</li>`,
    )
    .join("");
}

export const toursSection = ({ deal }: ClientPortalView) =>
  `<section aria-label="Client tours"><h2>Client tours</h2><partner-portal-tours data-deal="${esc(deal)}"></partner-portal-tours></section>`;

if (typeof customElements !== "undefined" && !customElements.get("partner-portal-tours")) {
  customElements.define(
    "partner-portal-tours",
    class extends HTMLElement {
      connectedCallback() {
        void this.load();
      }

      async load() {
        const deal = this.dataset.deal;
        if (!deal) return;
        const base = `${portalPartnerPath(deal)}/tours`;
        try {
          const result = await fetch(`${base}/list`, {
            headers: { Accept: "application/json" },
            signal: AbortSignal.timeout(10_000),
          });
          if (!result.ok) throw new Error("Tours unavailable");
          const data = tours.parse(await result.json());
          if (!this.isConnected) return;
          this.innerHTML = `<p role="status"></p>
          ${
            data.tours.length
              ? data.tours
                  .map(({ id, planned_on, stops, revisions }) => {
                    const latest = revisions[0];
                    const timeZone = latest?.itinerary.time_zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
                    const current = revisions.find((item) => item.release_id);
                    const waiting = data.contacts.filter(
                      (contact) => !current?.responses.some((answer) => answer.party_id === contact.party_id),
                    );
                    return `<article><h3>${esc(planned_on)}</h3>
              <form data-plan="${id}">
                <p><label>Tour time zone <input name="zone" required value="${esc(timeZone)}"></label></p>
                <ol>${stops
                  .map((stop, index) => {
                    const prior = latest?.itinerary.stops[index];
                    const same = prior?.property_id === stop.property_id ? prior : undefined;
                    return `<li><fieldset data-stop="${stop.position}">
                    <legend>${esc(stop.address)}${stop.planned_start_time ? ` · ${esc(stop.planned_start_time)}` : ""}</legend>
                    <label>Suite <input name="suite" value="${esc(same?.suite ?? stop.suite_label ?? "")}"></label>
                    <label>Meeting note for clients <input name="note" value="${esc(same?.note ?? "")}"></label>
                  </fieldset></li>`;
                  })
                  .join("")}</ol>
                <button class="btn btn-primary" type="submit">Publish tour</button>
              </form>
              ${
                current
                  ? `<h4>Published revision ${current.plan_revision}</h4><ul>
                ${responses(current.responses, current.itinerary.stops)}
                ${waiting.map(({ name }) => `<li>${esc(name)} · No response yet</li>`).join("")}
              </ul>`
                  : "<p>No tour shared yet.</p>"
              }
              ${revisions
                .filter((item) => item.id !== current?.id)
                .map(
                  (item) =>
                    `<details><summary>Earlier revision ${item.plan_revision}</summary>
                  ${item.responses.length ? `<ul>${responses(item.responses, item.itinerary.stops)}</ul>` : "<p>No response yet</p>"}
                </details>`,
                )
                .join("")}
            </article>`;
                  })
                  .join("")
              : "<p>No planned tours.</p>"
          }
          ${
            data.reactions.length
              ? `<h3>Shortlist reactions</h3><ul>
            ${data.reactions
              .map(
                ({ address, property, contact, reaction, note, tags }) =>
                  `<li>${esc(property ?? address)} · ${esc(contact ?? "Earlier website response")} · ${reactionLabels[reaction]}
                ${note ? `<p>${esc(note)}</p>` : ""}${tags.length ? `<p>${esc(tags.join(", "))}</p>` : ""}</li>`,
              )
              .join("")}
          </ul>`
              : ""
          }`;
          for (const form of this.querySelectorAll("form")) {
            form.addEventListener("submit", (event) => {
              event.preventDefault();
              const plan = form.dataset.plan;
              const button = form.querySelector("button");
              if (!plan || !button) return;
              const value = new FormData(form);
              const stops = Object.fromEntries(
                [...form.querySelectorAll<HTMLFieldSetElement>("[data-stop]")].map((stop) => [
                  stop.dataset.stop,
                  {
                    suite: stop.querySelector<HTMLInputElement>('input[name="suite"]')?.value ?? "",
                    note: stop.querySelector<HTMLInputElement>('input[name="note"]')?.value ?? "",
                  },
                ]),
              );
              button.disabled = true;
              void savePortalPartner(`${base}/${plan}/publish`, { time_zone: value.get("zone"), stops })
                .then(() => this.load())
                .catch(() => {
                  const status = this.querySelector('[role="status"]');
                  if (status) status.textContent = "Couldn’t publish the tour. Check the time zone and try again.";
                })
                .finally(() => {
                  button.disabled = false;
                });
            });
          }
        } catch {
          this.textContent = "Client tours unavailable.";
        }
      }
    },
  );
}
