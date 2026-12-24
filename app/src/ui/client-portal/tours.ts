import { z } from "zod/mini";
import type { ClientPortalView } from "../deal-client-portal.ts";
import { plannedTourDateCue } from "../deal-client-portal-tour-date.ts";
import { directionsLinks } from "./links.ts";
import { portalElement as el, portalEscape as esc, portalPartnerPath, savePortalPartner } from "./requests.ts";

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
  return rows.map(({ name, response, note, stop_notes }) =>
    el(
      "li",
      {},
      `${name} · ${responseLabels[response]}`,
      note ? el("p", {}, note) : "",
      "\n      ",
      ...Object.entries(stop_notes).map(([position, value]) =>
        el("p", {}, `${stops[Number(position) - 1]?.address ?? `Stop ${position}`} · ${value}`),
      ),
    ),
  );
}

type Tours = z.infer<typeof tours>;

const TOUR_TIME_ZONES: readonly (readonly [string, string])[] = [
  ["America/New_York", "Eastern Time (ET)"],
  ["America/Chicago", "Central Time (CT)"],
  ["America/Denver", "Mountain Time (MT)"],
  ["America/Los_Angeles", "Pacific Time (PT)"],
  ["America/Phoenix", "Arizona Time (MST)"],
  ["America/Anchorage", "Alaska Time (AKT)"],
  ["Pacific/Honolulu", "Hawaii Time (HST)"],
];

function planForm(tour: Tours["tours"][number], latest: z.infer<typeof revision> | undefined) {
  const timeZone = latest?.itinerary.time_zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const zoneOptions = TOUR_TIME_ZONES.some(([id]) => id === timeZone)
    ? TOUR_TIME_ZONES
    : [...TOUR_TIME_ZONES, [timeZone, timeZone] as const];
  const zoneSelect = el(
    "select",
    { name: "zone", required: "" },
    ...zoneOptions.map(([id, label]) =>
      el("option", id === timeZone ? { value: id, selected: "" } : { value: id }, label),
    ),
  );
  const stops = tour.stops.map((stop, index) => {
    const prior = latest?.itinerary.stops[index];
    const same = prior?.property_id === stop.property_id ? prior : undefined;
    return el(
      "li",
      {},
      el(
        "fieldset",
        { "data-stop": String(stop.position) },
        "\n                    ",
        el("legend", {}, `${stop.address}${stop.planned_start_time ? ` · ${stop.planned_start_time}` : ""}`),
        "\n                    ",
        el("label", {}, "Suite ", el("input", { name: "suite", value: same?.suite ?? stop.suite_label ?? "" })),
        "\n                    ",
        el("label", {}, "Meeting note for clients ", el("input", { name: "note", value: same?.note ?? "" })),
        "\n                  ",
      ),
    );
  });
  return el(
    "form",
    { "data-plan": tour.id },
    "\n                ",
    el("p", {}, el("label", {}, "Tour time zone ", zoneSelect)),
    "\n                ",
    el("ol", {}, ...stops),
    "\n                ",
    el("button", { class: "btn", type: "submit" }, "Publish tour"),
    "\n              ",
  );
}

function tourRow(tour: Tours["tours"][number], contacts: Tours["contacts"], now: Date) {
  const dateCue = plannedTourDateCue(tour.planned_on, now);
  const current = tour.revisions.find((item) => item.release_id);
  const waiting = contacts.filter(
    (contact) => !current?.responses.some((answer) => answer.party_id === contact.party_id),
  );
  const published = current
    ? [
        el("h4", {}, `Published tour · revision ${current.plan_revision}`),
        el(
          "ol",
          { class: "deal-client-portal-stops" },
          ...current.itinerary.stops.map(({ address, suite }) =>
            el(
              "li",
              {},
              [address, suite].filter(Boolean).join(" · "),
              ...(address ? [" · ", directionsLinks(address)] : []),
            ),
          ),
        ),
        el(
          "ul",
          {},
          "\n                ",
          ...responses(current.responses, current.itinerary.stops),
          "\n                ",
          ...waiting.map(({ name }) => el("li", {}, `${name} · No response yet`)),
          "\n              ",
        ),
      ]
    : [el("p", {}, "No tour shared yet.")];
  const earlier = tour.revisions
    .filter((item) => item.id !== current?.id)
    .map((item) =>
      el(
        "details",
        {},
        el("summary", {}, `Earlier revision ${item.plan_revision}`),
        "\n                  ",
        item.responses.length
          ? el("ul", {}, ...responses(item.responses, item.itinerary.stops))
          : el("p", {}, "No response yet"),
        "\n                ",
      ),
    );
  return el(
    "article",
    {},
    el("h3", {}, formatTourHeadingDate(tour.planned_on)),
    dateCue ? el("p", { class: "deal-client-portal-empty-warning" }, dateCue) : "",
    "\n              ",
    planForm(tour, tour.revisions[0]),
    "\n              ",
    ...published,
    "\n              ",
    ...earlier,
    "\n            ",
  );
}

function formatTourHeadingDate(day: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day.trim());
  if (!match) return day;
  const parsed = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12));
  if (Number.isNaN(parsed.getTime())) return day;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(parsed);
}

function reactionList(reactions: Tours["reactions"]) {
  if (!reactions.length) return [];
  const rows = reactions.map(({ address, property, contact, reaction, note, tags }) =>
    el(
      "li",
      {},
      `${property ?? address} · ${contact ?? "Earlier website response"} · ${reactionLabels[reaction]}`,
      "\n                ",
      note ? el("p", {}, note) : "",
      tags.length ? el("p", {}, tags.join(", ")) : "",
    ),
  );
  return [el("h3", {}, "Shortlist reactions"), el("ul", {}, "\n            ", ...rows, "\n          ")];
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
          // On the Client portal tab an active tour planner sits beside this list and already says when there is none.
          const planner = this.parentElement?.querySelector('#workspace-tours:not([data-tours-planner="unavailable"])');
          const now = new Date();
          const rows = data.tours.length
            ? data.tours.map((tour) => tourRow(tour, data.contacts, now))
            : planner
              ? []
              : [el("p", {}, "No planned tours.")];
          this.replaceChildren(
            el("p", { role: "status" }),
            "\n          ",
            ...rows,
            "\n          ",
            ...reactionList(data.reactions),
          );
          this.normalize();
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
