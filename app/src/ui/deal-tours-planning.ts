import { z } from "zod";
import type { TourPlanning, TourPlanningOptions } from "../../../shared/tours.ts";

export const tourPlanning = z.object({
  buffer_minutes: z.number(),
  can_finalize: z.boolean(),
  suggested_order: z.array(z.number()),
  issues: z.array(
    z.object({
      kind: z.enum(["overlap", "travel", "access"]),
      from: z.number().nullable(),
      to: z.number(),
      message: z.string(),
    }),
  ),
  stops: z.array(z.object({ position: z.number(), fingerprint: z.string(), stop_id: z.string().optional() })),
  broker_drafts: z.array(
    z.object({
      party_id: z.guid(),
      name: z.string(),
      email: z.string().nullable(),
      positions: z.array(z.number()),
      text: z.string(),
    }),
  ),
  map_sheet: z.string(),
  client_itinerary: z.string(),
}) satisfies z.ZodType<TourPlanning>;

const responderStatuses = {
  confirmed: "Confirmed",
  needs_reschedule: "Needs to reschedule",
  needs_reconfirmation: "Needs reconfirmation",
  awaiting_response: "Awaiting response",
  not_invited: "Not yet invited",
};
const reply = z.enum(["confirmed", "needs_reschedule"]);
const responseStatus = z.enum([
  "confirmed",
  "needs_reschedule",
  "needs_reconfirmation",
  "awaiting_response",
  "not_invited",
]);
const portalPlanning = z.object({
  tours: z.array(
    z.object({
      id: z.uuid(),
      time_zone: z.string().optional(),
      client_responses: z
        .array(
          z.object({
            name: z.string(),
            response: reply.nullable(),
            note: z.string().nullable(),
            stops: z.array(z.object({ position: z.number(), status: responseStatus })),
          }),
        )
        .default([]),
      broker_responses: z
        .array(
          z.object({
            party_id: z.guid(),
            position: z.number(),
            status: z.enum(["confirmed", "needs_reconfirmation"]),
          }),
        )
        .default([]),
      planning_options: z
        .object({
          buffer_minutes: z.number().optional(),
          stops: z
            .record(
              z.string(),
              z.object({
                duration_minutes: z.number().optional(),
                travel_minutes: z.number().optional(),
                opens_at: z.string().optional(),
                closes_at: z.string().optional(),
              }),
            )
            .optional(),
        })
        .default({}),
    }),
  ),
});
type PortalTour = z.infer<typeof portalPlanning>["tours"][number];
type Review = {
  id: string;
  revision: number;
  stops: { address: string; name: string | null }[];
  planning: TourPlanning;
};
type Read = <T>(schema: z.ZodType<T>, path: string, init?: RequestInit) => Promise<T>;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, ...children: (Node | string)[]) {
  const node = document.createElement(tag);
  node.append(...children);
  return node;
}
function button(label: string, handle: () => void) {
  return Object.assign(el("button", label), { type: "button", className: "btn", onclick: handle });
}
function drawer(label: string) {
  return el("details", el("summary", label));
}
function copyable(label: string, text: string) {
  const box = Object.assign(el("textarea"), {
    readOnly: true,
    rows: Math.min(8, text.split("\n").length + 1),
    value: text,
  });
  const status = Object.assign(el("p"), { role: "status" });
  const copy = button("Copy", () => {
    const clipboard = navigator.clipboard?.writeText(text) ?? Promise.reject();
    void clipboard.then(
      () => {
        status.textContent = "Copied.";
      },
      () => {
        box.select();
        status.textContent = "Copy the selected text.";
      },
    );
  });
  return el("div", el("label", label, box), copy, status);
}

const adjustmentFields = [
  ["duration_minutes", "Visit minutes", "number"],
  ["travel_minutes", "Travel minutes from previous stop", "number"],
  ["opens_at", "Earliest access", "time"],
  ["closes_at", "Latest access", "time"],
] as const;

function adjustmentForm(
  stops: Review["stops"],
  options: TourPlanningOptions,
  buffer: number,
  recalculate: (next: TourPlanningOptions) => Promise<void>,
) {
  const form = el("form");
  const field = (name: string, label: string, type: string, defaultValue: string | number | undefined) => {
    const input = Object.assign(el("input"), { type, name, value: String(defaultValue ?? "") });
    if (type === "number") {
      input.min = name.endsWith("duration_minutes") ? "1" : "0";
      input.max = "1440";
    }
    return el("label", label, input);
  };
  form.append(field("buffer", "Buffer between stops (min)", "number", options.buffer_minutes ?? buffer));
  for (const [index, stop] of stops.entries()) {
    const position = String(index + 1);
    const fields = el("fieldset", el("legend", stop.name ?? stop.address));
    for (const [key, label, type] of adjustmentFields) {
      if (index === 0 && key === "travel_minutes") continue;
      fields.append(field(`${position}.${key}`, label, type, options.stops?.[position]?.[key]));
    }
    form.append(fields);
  }
  const submit = Object.assign(el("button", "Check route"), { type: "submit", className: "btn" });
  form.append(submit);
  form.onsubmit = (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const number = (value: string) => (value === "" ? undefined : Number(value));
    const rules = Object.fromEntries(
      stops
        .map((_, index) => {
          const position = String(index + 1);
          const entries = adjustmentFields.flatMap(([key, , type]) => {
            const value = String(data.get(`${position}.${key}`) ?? "").trim();
            return value ? [[key, type === "number" ? Number(value) : value]] : [];
          });
          return [position, Object.fromEntries(entries)];
        })
        .filter(([, rules]) => Object.keys(rules).length),
    );
    submit.disabled = true;
    void recalculate({ buffer_minutes: number(String(data.get("buffer") ?? "")), stops: rules }).finally(() => {
      submit.disabled = false;
    });
  };
  return form;
}

export function renderTourPlanning(
  saved: Review,
  read: Read,
  path: string,
  dealId: string,
  move: (order: number[]) => void,
) {
  const section = el("section");
  const feasibility = el("div");
  const setup = drawer("Route assumptions");
  const brokerDrafts = drawer("Broker confirmation drafts");
  const map = drawer("Route and map sheet");
  const client = drawer("Client itinerary");
  const replies = drawer("Client responses");
  const status = Object.assign(el("p"), { role: "status" });
  const portalPath = `/api/engine/deals/${encodeURIComponent(dealId)}/client-portal/tours`;
  const pending = new Map<string, { party_id: string; fingerprint: string; position: number }>();
  let planning = saved.planning;
  let options: TourPlanningOptions = {};
  let portal: PortalTour | undefined;
  let loading: Promise<void> | undefined;
  let publishing = false;
  let readyToPublish = false;
  let baseline = planning.stops;

  function draftChanged(position: number) {
    return (
      planning.stops.find((stop) => stop.position === position)?.fingerprint !==
      baseline.find((stop) => stop.position === position)?.fingerprint
    );
  }

  const stopLabel = (position: number) => {
    const stop = saved.stops[position - 1];
    return stop?.name ?? stop?.address ?? `Stop ${position}`;
  };

  async function recalculate(next: TourPlanningOptions, published = false) {
    status.textContent = "";
    readyToPublish = false;
    publishButton.disabled = true;
    try {
      const params = new URLSearchParams({ planning: JSON.stringify(next) });
      const latest = await read(z.object({ revision: z.number(), planning: tourPlanning }), `${path}?${params}`);
      if (latest.revision !== saved.revision) throw Error("Tour changed");
      planning = latest.planning;
      options = next;
      if (published) baseline = planning.stops;
      readyToPublish = true;
    } catch {
      status.textContent = "Could not check this route. Reopen the tour and try again.";
    }
    paint();
  }

  async function loadResponses() {
    try {
      const { tours } = await read(portalPlanning, `${portalPath}/list`);
      portal = tours.find(({ id }) => id === saved.id);
      if (portal?.planning_options.buffer_minutes !== undefined || portal?.planning_options.stops)
        await recalculate(portal.planning_options, true);
      else readyToPublish = true;
    } catch {
      status.textContent = "Could not load client or broker responses.";
    }
    paint();
  }

  function openReview() {
    if (!loading && (client.open || replies.open || brokerDrafts.open || setup.open)) loading = loadResponses();
  }
  for (const panel of [client, replies, brokerDrafts, setup]) panel.ontoggle = openReview;

  function renderReplies() {
    const entries = portal?.client_responses ?? [];
    return entries.length
      ? el(
          "ul",
          ...entries.map(({ name, response, note, stops }) =>
            el(
              "li",
              el(
                "strong",
                response
                  ? `${name} · ${stops.some((stop) => stop.status === "needs_reconfirmation" || draftChanged(stop.position)) ? "Last reply: " : ""}${responderStatuses[response]}`
                  : name,
              ),
              ...(note ? [el("p", note)] : []),
              el(
                "ul",
                ...stops.map(({ position, status }) =>
                  el(
                    "li",
                    `${stopLabel(position)} · ${responderStatuses[draftChanged(position) && response ? "needs_reconfirmation" : status]}`,
                  ),
                ),
              ),
            ),
          ),
        )
      : el("p", portal ? "No client responses yet." : "Client responses appear here when available.");
  }

  function renderBroker(draft: TourPlanning["broker_drafts"][number]) {
    const { party_id, name, email, text, positions } = draft;
    const mail = el("a", "Open in Mail");
    if (email)
      mail.href = `mailto:${encodeURIComponent(email).replaceAll("%40", "@")}?subject=${encodeURIComponent("Tour confirmation")}&body=${encodeURIComponent(text)}`;
    return el(
      "section",
      el("h4", name),
      copyable(email ? `Draft to ${email}` : `Draft to ${name}`, text),
      ...(email ? [mail] : []),
      ...positions.map((position) => {
        const savedReply = portal?.broker_responses.find(
          (row) => row.party_id === party_id && row.position === position,
        );
        const fingerprint = planning.stops.find((stop) => stop.position === position)?.fingerprint;
        const key = `${party_id}:${position}`;
        const confirmed = savedReply?.status === "confirmed" && !draftChanged(position);
        const reconfirm = savedReply && !confirmed;
        const check = Object.assign(el("input"), {
          type: "checkbox",
          checked: Boolean(fingerprint && pending.get(key)?.fingerprint === fingerprint) || confirmed,
          disabled: !fingerprint || confirmed,
        });
        check.onchange = () => {
          if (check.checked && fingerprint) pending.set(key, { party_id, fingerprint, position });
          else pending.delete(key);
        };
        return el(
          "p",
          el("label", check, ` ${stopLabel(position)} confirmed by broker`),
          ...(reconfirm ? [el("span", "Broker needs to reconfirm")] : []),
        );
      }),
    );
  }

  async function publish() {
    if (!readyToPublish || !planning.can_finalize || publishing) return;
    publishing = true;
    status.textContent = "";
    paint();
    const broker_confirmations: Record<number, { party_id: string; fingerprint: string }[]> = {};
    for (const { party_id, position, fingerprint } of pending.values()) {
      if (!planning.stops.some((stop) => stop.position === position && stop.fingerprint === fingerprint)) continue;
      broker_confirmations[position] ??= [];
      broker_confirmations[position].push({ party_id, fingerprint });
    }
    try {
      await read(z.object({ tour_revision_id: z.uuid() }), `${portalPath}/${saved.id}/publish`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          time_zone: portal?.time_zone ?? "America/Chicago",
          revision: saved.revision,
          planning: options,
          review_fingerprints: planning.stops.map(({ fingerprint }) => fingerprint),
          broker_confirmations,
        }),
      });
      pending.clear();
      await loadResponses();
      status.textContent = "Itinerary published.";
    } catch {
      status.textContent = "Could not publish. Reopen the tour to check for changes or conflicts.";
    } finally {
      publishing = false;
      paint();
    }
  }

  const publishButton = button("Publish client itinerary", () => void publish());
  function paint() {
    feasibility.replaceChildren();
    if (!planning.can_finalize)
      feasibility.append(
        el("strong", "Publishing blocked"),
        el("ul", ...planning.issues.map(({ message }) => el("li", message))),
      );
    const order = planning.suggested_order;
    if (order.some((position, index) => position !== index + 1))
      feasibility.append(
        el("p", `Suggested order · ${order.map(stopLabel).join(" → ")}`),
        button("Use suggested order", () => move(order)),
      );
    setup.replaceChildren(
      el("summary", "Route assumptions"),
      adjustmentForm(saved.stops, options, planning.buffer_minutes, recalculate),
    );
    brokerDrafts.replaceChildren(
      el("summary", "Broker confirmation drafts"),
      ...(planning.broker_drafts.length
        ? planning.broker_drafts.map(renderBroker)
        : [el("p", "No listing brokers on file.")]),
    );
    const mapLinks = el(
      "ol",
      ...saved.stops.map(({ address }) => {
        const link = el("a", address);
        link.href = `https://www.google.com/maps/search/?${new URLSearchParams({ api: "1", query: address })}`;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        return el("li", link);
      }),
    );
    map.replaceChildren(el("summary", "Route and map sheet"), copyable("Map sheet", planning.map_sheet), mapLinks);
    publishButton.disabled = !readyToPublish || !planning.can_finalize || publishing;
    client.replaceChildren(
      el("summary", "Client itinerary"),
      copyable("Client itinerary preview", planning.client_itinerary),
      publishButton,
      el("p", "Publish records checked broker confirmations and shares the itinerary in the client portal."),
    );
    replies.replaceChildren(el("summary", "Client responses"), renderReplies());
  }

  section.append(feasibility, setup, brokerDrafts, map, client, replies, status);
  paint();
  return section;
}
