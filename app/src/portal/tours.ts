import { z } from "zod";
import { closedNotice, esc, icon } from "./home.ts";
import {
  type PortalPresentationCandidate,
  portalPresentationBrandSchema,
  portalPresentationCandidateSchema,
  renderPresentationFacts,
  verifiedMediaHref,
} from "./website.ts";

const text = z.string().nullable();
const rsvp = z.enum(["confirmed", "needs_reschedule"]);
const status = { confirmed: "Confirmed", needs_reschedule: "Needs to reschedule" };

const tourPresentationSchema = z.object({
  release_id: z.guid(),
  template_version: z.number().int().positive(),
  brand: portalPresentationBrandSchema,
  candidates: z.array(portalPresentationCandidateSchema),
  packet_href: z.string(),
});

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
      presentation: tourPresentationSchema.nullish(),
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

function verifiedPacketHref(prefix: string, deal: string, itineraryId: string, href: string): string | null {
  const expectedPrefix = `${prefix}/deals/${deal}/tours/${itineraryId}/packet?pdf=`;
  if (!href.startsWith(expectedPrefix)) return null;
  const digest = href.slice(expectedPrefix.length);
  return /^[0-9a-f]{64}$/.test(digest) ? href : null;
}

function matchStopCandidate(
  candidates: readonly PortalPresentationCandidate[],
  stop: { property_id: string | null; address: string | null; suite: string | null },
  index: number,
): PortalPresentationCandidate | undefined {
  const positioned = candidates[index];
  if (stop.property_id) {
    if (
      positioned?.propertyId === stop.property_id &&
      (!stop.suite || positioned.identity.suite?.toLowerCase() === stop.suite.toLowerCase())
    ) {
      return positioned;
    }
    if (stop.suite) {
      const exact = candidates.find(
        (candidate) =>
          candidate.propertyId === stop.property_id &&
          candidate.identity.suite?.toLowerCase() === stop.suite?.toLowerCase(),
      );
      if (exact) return exact;
    }
    const byProperty = candidates.find((candidate) => candidate.propertyId === stop.property_id);
    if (byProperty) return byProperty;
  }
  return positioned;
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
            .map(({ id, tour_plan_id, itinerary, responses, presentation }) => {
              const { date, time_zone, stops } = itinerary;
              const mine = responses.find((item) => item.mine);
              const zone = time_zone && time_zone !== "America/Chicago" ? time_zone.replaceAll("_", " ") : "";
              const packetHref = presentation ? verifiedPacketHref(prefix, deal, id, presentation.packet_href) : null;
              return `<article>
        ${presentation ? `<p class="portal-presentation-brand">${esc(presentation.brand.name)}</p>` : ""}
        <div class="request-title"><h2>${icon("date")}${esc(displayDay(date))}</h2>
        ${mine ? `<span class="portal-badge">${status[mine.response]}</span>` : ""}</div>
        <p class="muted">${stops.length} ${stops.length === 1 ? "stop" : "stops"}${zone ? ` · ${esc(zone)}` : ""}</p>
        ${
          packetHref
            ? `<p class="portal-packet-bar"><a class="portal-primary portal-packet-download" href="${esc(packetHref)}" download>${icon("download")}Download tour packet (PDF)</a></p>`
            : ""
        }
        <ol>${stops
          .map((stop, index) => {
            const { time, address, suite, note } = stop;
            const destination = encodeURIComponent(address ?? "");
            const matched = presentation ? matchStopCandidate(presentation.candidates, stop, index) : undefined;
            const mediaHtml =
              presentation && matched
                ? matched.media
                    .flatMap(({ cropId, kind, href }) => {
                      const safeSrc = verifiedMediaHref(prefix, deal, presentation.release_id, cropId, href);
                      if (!safeSrc) return [];
                      const alt = `${address ?? `Stop ${index + 1}`} ${kind === "photo" ? "photo" : "floor plan"}`;
                      return [
                        `<figure class="portal-media"><img src="${esc(safeSrc)}" alt="${esc(alt)}" loading="lazy"></figure>`,
                      ];
                    })
                    .join("")
                : "";
            const factsHtml = matched ? renderPresentationFacts(matched.facts, true) : "";
            return `<li>
            <p><strong>${displayTime(time)}</strong> ${esc(address ?? "")}${suite ? ` · ${esc(suite)}` : ""}</p>
            ${note ? `<p>${esc(note)}</p>` : ""}
            ${mediaHtml}
            ${factsHtml}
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
        ${presentation?.brand.disclosure ? `<p class="muted portal-presentation-disclosure">${esc(presentation.brand.disclosure)}</p>` : ""}
      </article>`;
            })
            .join("")
        : '<p class="empty-state">No tours shared yet.</p>'
    }
  </section>`;
}
