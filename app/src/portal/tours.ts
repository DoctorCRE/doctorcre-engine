import { z } from "zod";
import { closedNotice, esc, icon } from "./home.ts";

const text = z.string().nullable();
const rsvp = z.enum(["confirmed", "needs_reschedule"]);
const status = { confirmed: "Confirmed", needs_reschedule: "Needs to reschedule" };

const dataSchema = z.object({
  deal: z.guid(),
  preview: z.boolean(),
  writable: z.boolean(),
  csrf: text,
  tours: z.array(
    z.object({
      id: z.guid(),
      tour_plan_id: z.guid(),
      itinerary: z.object({
        date: text,
        time_zone: text,
        stops: z.array(z.object({ property_id: text, address: text, suite: text, time: text, note: text })),
      }),
      responses: z.array(
        z.object({
          author: text,
          mine: z.boolean().nullable(),
          response: rsvp,
          note: text,
          stop_notes: z.record(z.string(), z.string()).nullable(),
        }),
      ),
    }),
  ),
});

function displayDay(day: string | null) {
  if (!day) return "Date to be arranged";
  const date = new Date(`${day}T12:00:00Z`);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" }).format(date)
    : day;
}

function displayTime(time: string | null) {
  const match = /^(\d{2}):(\d{2})$/.exec(time ?? "");
  if (!match) return "Time to be arranged";
  const hour = Number(match[1]);
  return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? "AM" : "PM"}`;
}

export function toursSection(data: unknown) {
  const result = dataSchema.safeParse(data);
  if (!result.success) return "";
  const { deal, preview, writable, csrf, tours } = result.data;
  const prefix = preview ? "/preview" : "";
  return `<h1>Tours</h1>${closedNotice(writable, preview)}<section class="portal-tours">
    ${
      tours.length
        ? tours
            .map(({ id, tour_plan_id, itinerary, responses }) => {
              const { date, time_zone, stops } = itinerary;
              const mine = responses.find((item) => item.mine);
              const zone = time_zone && time_zone !== "America/Chicago" ? time_zone.replaceAll("_", " ") : "";
              return `<article>
        <div class="request-title"><h2>${icon("date")}${esc(displayDay(date))}</h2>
        ${mine ? `<span class="portal-badge">${status[mine.response]}</span>` : ""}</div>
        <p class="muted">${stops.length} ${stops.length === 1 ? "stop" : "stops"}${zone ? ` · ${esc(zone)}` : ""}</p>
        <ol>${stops
          .map(({ time, address, suite, note }) => {
            const destination = encodeURIComponent(address ?? "");
            return `<li>
            <p><strong>${displayTime(time)}</strong> ${esc(address ?? "")}${suite ? ` · ${esc(suite)}` : ""}</p>
            ${note ? `<p>${esc(note)}</p>` : ""}
            ${
              address
                ? `<p><a href="https://www.google.com/maps/dir/?api=1&amp;destination=${destination}" rel="noreferrer">Directions</a>
            · <a href="https://maps.apple.com/?daddr=${destination}" rel="noreferrer">Apple Maps</a></p>`
                : ""
            }
          </li>`;
          })
          .join("")}</ol>
        <form method="post" action="${prefix}/deals/${deal}/tours/${tour_plan_id}/response">
          <input type="hidden" name="tour_revision_id" value="${id}">
          <input type="hidden" name="csrf" value="${esc(csrf ?? "")}">
          <fieldset${writable && !preview ? "" : " disabled"}><legend>Your response</legend>
            <details><summary>Add a note</summary>
              <p><label>Tour note <textarea name="note">${esc(mine?.note ?? "")}</textarea></label></p>
              ${stops
                .map(
                  (stop, index) => `<p><label>Note for ${esc(stop.address ?? `stop ${index + 1}`)}
                <textarea name="stop.${index + 1}">${esc(mine?.stop_notes?.[String(index + 1)] ?? "")}</textarea></label></p>`,
                )
                .join("")}
            </details>
            <button class="portal-primary" type="submit" name="response" value="confirmed" aria-pressed="${mine?.response === "confirmed"}">Confirm this tour</button>
            <button type="submit" name="response" value="needs_reschedule" aria-pressed="${mine?.response === "needs_reschedule"}">Need to reschedule</button>
          </fieldset>
        </form>
        ${
          responses.length
            ? `<h3>Responses</h3><ul>${responses
                .map(
                  ({ author, response, note, stop_notes }) =>
                    `<li>${esc(author ?? "Contact")} · ${status[response]}${note ? `<p>${esc(note)}</p>` : ""}
            ${Object.entries(stop_notes ?? {})
              .map(
                ([position, value]) =>
                  `<p>${esc(stops[Number(position) - 1]?.address ?? `Stop ${position}`)} · ${esc(value)}</p>`,
              )
              .join("")}</li>`,
                )
                .join("")}</ul>`
            : ""
        }
      </article>`;
            })
            .join("")
        : '<p class="empty-state">No tours shared yet.</p>'
    }
  </section>`;
}
