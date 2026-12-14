import { z } from "zod";
import type {
  CancelTourPlan,
  CompleteTourPlan,
  CreateTourPlan,
  DealTours,
  EditTourPlan,
  TourCancellationReceipt,
  TourCompletionReceipt,
  TourDebrief,
  TourPlanDetail,
  TourPropertySearch,
  TourStop,
  TourStopList,
} from "../../../shared/tours.ts";
import { centralToday } from "./central-time.ts";
import { renderTourPlanning, tourPlanning } from "./deal-tours-planning.ts";
import { bindNoteBullets } from "./note-bullets.ts";

type TourProperty = TourPropertySearch["properties"][number];
type TourPlace = Pick<TourProperty, "address" | "name">;
const place = z.object({ address: z.string(), name: z.string().nullable() }) satisfies z.ZodType<TourPlace>;
const respondent = z.string().nullable();
const debrief = z.object({
  packet_notes: z.string().nullable(),
  stops: z.array(
    place.extend({
      property_id: z.uuid(),
      notes: z.array(z.object({ respondent, note: z.string() })),
      reactions: z.array(
        z.object({
          respondent,
          reaction: z.enum(["love", "maybe", "pass"]),
          note: z.string().nullable(),
          tags: z.array(z.string()),
        }),
      ),
      fit: z.enum(["Mixed feedback", "Favorite", "Maybe", "Pass", "Unrated"]),
      follow_up: z.string(),
      broker_question: z.string(),
      next_round: z.enum(["shortlist", "rfp", "drop"]),
    }),
  ),
}) satisfies z.ZodType<TourDebrief>;
const plans = z.object({
  tours: z.array(
    z.object({ id: z.uuid(), planned_on: z.iso.date(), planned_start_time: z.string().nullable().default(null) }),
  ),
  past_tours: z.array(
    z.object({ id: z.uuid(), happened_at: z.iso.datetime({ offset: true }), properties: z.array(place) }),
  ),
}) satisfies z.ZodType<{
  tours: Pick<DealTours["tours"][number], "id" | "planned_on" | "planned_start_time">[];
  past_tours: (Pick<DealTours["past_tours"][number], "id" | "happened_at"> & { properties: TourPlace[] })[];
}>;
const planReceipt = z.object({ id: z.uuid(), revision: z.int().positive() }) satisfies z.ZodType<
  Pick<TourPlanDetail, "id" | "revision">
>;
const tour = planReceipt.extend({
  planned_on: z.iso.date(),
  planned_start_time: z.string().nullable().default(null),
  notes: z.string().nullable(),
  stops: z.array(place.extend({ property_id: z.uuid(), planned_start_time: z.string().nullable().default(null) })),
  planning: tourPlanning.optional(),
  completed_activity_id: z.uuid().nullable(),
  cancelled_at: z.string().nullable(),
}) satisfies z.ZodType<
  Omit<TourPlanDetail, "deal_id" | "stops"> & {
    stops: Pick<TourPlanDetail["stops"][number], "property_id" | "name" | "address">[];
  }
>;
const propertyList = z.array(place.extend({ id: z.uuid() })) satisfies z.ZodType<TourProperty[]>;
const matches = z.object({ properties: propertyList }) satisfies z.ZodType<TourPropertySearch>;
const websiteProperty = place.extend({
  property_id: z.uuid(),
  size_sf: z.int().positive().nullable(),
  rate: z.string().nullable(),
  photo_url: z
    .string()
    .regex(/^\/[a-zA-Z0-9_~%.-][a-zA-Z0-9_~%./-]*$/)
    .nullable(),
  position: z.int().positive(),
});
const websiteContents = z.object({
  website: z
    .object({
      slug: z.string(),
      revision: z.int().positive().nullable(),
      published_at: z.iso.datetime({ offset: true }).nullable(),
    })
    .nullable(),
  properties: z.array(websiteProperty),
});
const meetingReceipt = z.object({ id: z.uuid(), activity_id: z.uuid() }) satisfies z.ZodType<TourCompletionReceipt>;
const cancellationReceipt = planReceipt.extend({
  cancelled_at: z.string(),
}) satisfies z.ZodType<TourCancellationReceipt>;
const stopList = z.object({ text: z.string() }) satisfies z.ZodType<TourStopList>;
const refusal = z.object({
  error: z.string().optional(),
  rule: z.string().nullable().optional(),
  fields: z.array(z.string()).optional(),
});
const date = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" });
const clock = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
const tourWhen = (day: string, start: string | null) => {
  const scheduled = `${date.format(new Date(day))}${start ? ` at ${clock.format(new Date(`1970-01-01T${start}Z`))}` : ""}`;
  return day < centralToday(new Date()) ? `${scheduled} · Past scheduled date. Mark done or cancel` : scheduled;
};
const happened = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "America/Chicago" });

type Tour = z.infer<typeof tour>;
type WebsiteProperty = z.infer<typeof websiteProperty>;
type Editor = { mode: "plan" } | { mode: "edit"; saved: Tour; order?: number[] } | { mode: "complete"; saved: Tour };
type DraftStop = { property: TourPlace; stop: TourStop; time?: HTMLInputElement };
type Read = <T>(schema: z.ZodType<T>, path: string, init?: RequestInit) => Promise<T>;
const label = ({ name, address }: TourPlace) => (name ? `${name}, ${address}` : address);
const area = new Intl.NumberFormat("en-US");

function element<K extends keyof HTMLElementTagNameMap>(tag: K, ...children: (Node | string)[]) {
  const node = document.createElement(tag);
  node.append(...children);
  return node;
}
function action(text: string, run: () => void, data?: "up" | "down") {
  const button = element("button", text);
  button.type = "button";
  button.className = "btn";
  button.onclick = run;
  if (data) button.dataset[data] = "";
  return button;
}
function control<T extends HTMLElement>(host: ParentNode, selector: string) {
  const node = host.querySelector<T>(selector);
  if (!node) throw Error(`Missing tour control ${selector}`);
  return node;
}

function findProperties(read: Read, query: string, init?: RequestInit) {
  const params = new URLSearchParams({ query });
  return read(matches, `/api/engine/properties/search?${params}`, init);
}

async function unavailableStopMessage(read: Read, draft: DraftStop[]) {
  const selected = draft.flatMap(({ property, stop }) =>
    "property_id" in stop ? [{ ...property, id: stop.property_id }] : [],
  );
  const checked =
    selected.length < 2
      ? selected
      : await Promise.all(
          selected.map(async (property) => {
            try {
              const query = [...property.address.trim()].slice(0, 100).join("");
              const { properties } = await findProperties(read, query, { cache: "no-store" });
              return properties.some(({ id }) => id === property.id) ? null : property;
            } catch {
              return property;
            }
          }),
        );
  const unconfirmed = checked.filter((property) => property !== null);
  const [only] = unconfirmed;
  if (only && unconfirmed.length === 1) return `${label(only)} is no longer available. Remove or reselect this stop.`;

  const candidates = unconfirmed.length ? unconfirmed : selected;
  const names = candidates.map(label).join(" · ");
  return `A selected property is no longer available. Remove or reselect the unavailable stop.${names ? ` Check these stops. ${names}` : ""}`;
}

function searchProperties(
  form: HTMLFormElement,
  read: Read,
  add: (property: TourPlace, stop: TourStop) => boolean,
  propertyChoice: (property: TourProperty, pick: () => void) => HTMLButtonElement,
) {
  const query = control<HTMLInputElement>(form, "[data-query]");
  const search = control<HTMLButtonElement>(form, "[data-search]");
  const results = control(form, "[data-results]");
  const noMatch = control(form, "[data-new-property]");
  const status = control(form, "[data-search-status]");
  const address = control<HTMLInputElement>(noMatch, "[data-address]");
  const name = control<HTMLInputElement>(noMatch, "[data-name]");
  function clear() {
    results.replaceChildren();
    noMatch.hidden = true;
    status.textContent = "";
  }
  function pick(property: TourPlace, stop: TourStop) {
    if (!add(property, stop)) return;
    clear();
    query.value = address.value = name.value = "";
    query.focus();
  }
  async function lookup() {
    const term = query.value.trim();
    if (!term || query.readOnly) return;
    query.readOnly = true;
    clear();
    try {
      const { properties } = await findProperties(read, term);
      for (const property of properties)
        results.append(propertyChoice(property, () => pick(property, { property_id: property.id })));
      results.firstElementChild?.scrollIntoView({ block: "center" });
      noMatch.hidden = properties.length > 0;
      if (!noMatch.hidden) {
        status.textContent = "No properties match your search.";
        noMatch.scrollIntoView({ block: "start" });
        address.focus({ preventScroll: true });
      }
    } catch {
      status.textContent = "Could not search properties. Try again.";
    } finally {
      query.readOnly = false;
    }
  }
  function addProperty() {
    const value = address.value.trim();
    if (!value) {
      status.textContent = "Enter the new property address.";
      address.focus();
      return;
    }
    const property = { address: value, name: name.value.trim() || null };
    pick(property, property);
  }
  search.onclick = () => void lookup();
  control(noMatch, "button").onclick = addProperty;
  query.oninput = clear;
  form.onkeydown = (event) => {
    if (event.key !== "Enter") return;
    if (event.target === query) {
      event.preventDefault();
      void lookup();
    } else if (event.target === address || event.target === name) {
      event.preventDefault();
      addProperty();
    }
  };
}

type TourCommand = CreateTourPlan | EditTourPlan | CompleteTourPlan | CancelTourPlan;
function send<T>(read: Read, schema: z.ZodType<T>, path: string, body: TourCommand) {
  return read(schema, path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function planForm(
  read: Read,
  path: string,
  editor: Editor,
  source: { dealId: string; linked: TourProperty[] },
  finish: (id?: string) => void,
  dirty: () => void,
) {
  const saved = editor.mode === "plan" ? undefined : editor.saved;
  const complete = editor.mode === "complete";
  const visitTime = '<label>Local time<input type="time" name="time" required></label>';
  const notesField = '<label>Tour notes (optional)<textarea name="notes" rows="2"></textarea></label>';
  const form = element("form");
  form.innerHTML = `<fieldset class="tour-editor">
    <div class="tour-editor-panes" data-tour-layout>
      <div class="tour-editor-pane" data-tour-destination>
        <div class="tour-fields">
          <label>${complete ? "Visit date" : "Tour date"}<input type="date" name="date" required></label>
          ${complete ? visitTime : `<label>Start time (optional)<input type="time" name="start"></label>${notesField}`}
        </div>
        <ol class="tour-stops" aria-label="${complete ? "Visited properties" : "Tour stops"}"></ol>
      </div>
      <div class="tour-editor-pane tour-editor-add">
        <p role="status" data-search-status></p>
        <div data-results class="deal-tour-actions"></div>
        <div data-new-property hidden><div class="tour-fields">
          <label>New property address<input data-address></label>
          <label>Property name (optional)<input data-name></label>
          <button type="button" class="btn">Add property</button>
        </div></div>
        <div data-linked-properties></div>
      </div>
    </div>
    <div class="tour-editor-dock">
      <fieldset class="tour-fields" aria-label="${complete ? "Add a visited property" : "Add a stop"}">
        <div class="tour-search-row">
          <label>Property name or address<input data-query maxlength="100" placeholder="Name or street address"></label>
          <button type="button" class="btn" data-search>Search properties</button>
        </div>
      </fieldset>
      <p role="alert"></p>
      <div class="deal-tour-actions"><button class="btn btn-primary" type="submit">${complete ? "Save meeting" : "Save tour"}</button>
        <button class="btn btn-quiet" type="button" data-back>Back to tours</button></div>
    </div>
  </fieldset>`;
  const fields = control<HTMLFieldSetElement>(form, "fieldset");
  const list = control(form, "ol");
  const error = control(form, "[role=alert]");
  const stops = new Map<Element, DraftStop>();
  const attempts = new Map<string, string>();
  const submit = control<HTMLButtonElement>(form, "[type=submit]");
  const dateInput = control<HTMLInputElement>(form, "[name=date]");
  dateInput.value = saved?.planned_on ?? "";
  if (!complete) {
    control<HTMLInputElement>(form, "[name=start]").value = saved?.planned_start_time ?? "";
    const note = control<HTMLTextAreaElement>(form, "[name=notes]");
    note.value = saved?.notes ?? "";
    bindNoteBullets(note);
  }
  function isSelected(id: string) {
    return Array.from(stops.values()).some(({ stop }) => "property_id" in stop && stop.property_id === id);
  }
  function updatePropertyChoices() {
    const positions = new Map<string, number>();
    Array.from(list.children).forEach((row, index) => {
      const stop = stops.get(row)?.stop;
      if (stop && "property_id" in stop) positions.set(stop.property_id, index + 1);
    });
    for (const button of form.querySelectorAll<HTMLButtonElement>("[data-tour-property]")) {
      const position = positions.get(button.dataset.tourProperty ?? "");
      button.disabled = position !== undefined;
      const number = button.querySelector("[data-stop-number]");
      if (number) {
        number.textContent = position === undefined ? "+ " : `Stop ${position} · `;
        button.draggable = position === undefined;
      }
    }
  }
  function propertyChoice(property: TourProperty, pick: () => void, prefix = "") {
    const button = action("", pick);
    button.dataset.tourProperty = property.id;
    const caption = element("span");
    if (prefix) caption.append(Object.assign(element("span", prefix), { className: "tour-choice-add" }));
    caption.append(label(property), Object.assign(element("span", " (added)"), { className: "tour-choice-added" }));
    button.append(caption);
    button.disabled = isSelected(property.id);
    return button;
  }
  function addStop(property: TourPlace, stop: TourStop, plannedTime?: string | null) {
    const id = "property_id" in stop ? stop.property_id : undefined;
    if (id && isSelected(id)) return false;
    const row = element("li", label(property));
    const up = action("Move up", () => move("up"), "up");
    const down = action("Move down", () => move("down"), "down");
    function move(direction: "up" | "down") {
      const other = direction === "up" ? row.previousElementSibling : row.nextElementSibling;
      if (!other) return;
      if (direction === "up") row.after(other);
      else row.before(other);
      if (!row.previousElementSibling) down.focus();
      if (!row.nextElementSibling) up.focus();
      updatePropertyChoices();
      dirty();
    }
    const remove = action("Remove", () => {
      stops.delete(row);
      row.remove();
      updatePropertyChoices();
      dirty();
    });
    row.append(
      Object.assign(element("div", ...(complete ? [remove] : [up, down, remove])), { className: "deal-tour-actions" }),
    );
    if (complete) stops.set(row, { property, stop });
    else {
      const time = Object.assign(element("input"), { type: "time", name: "stop-time", value: plannedTime ?? "" });
      row.append(element("label", "Stop time", time));
      stops.set(row, { property, stop, time });
    }
    list.append(row);
    updatePropertyChoices();
    return true;
  }
  const initialStops = saved?.stops ?? [];
  const order = editor.mode === "edit" ? editor.order : undefined;
  for (const stop of order?.map((position) => initialStops[position - 1]) ?? initialStops) {
    if (stop) addStop(stop, { property_id: stop.property_id }, stop.planned_start_time);
  }
  function addDraftStop(property: TourPlace, stop: TourStop) {
    if (!addStop(property, stop)) return false;
    dirty();
    return true;
  }
  searchProperties(form, read, addDraftStop, propertyChoice);

  const propertySource = control(form, "[data-linked-properties]");
  function showLinkedProperties() {
    if (saved || !source.linked.length) return;
    const heading = "Deal properties";
    const linked = element("ul");
    linked.className = "tour-linked-properties";
    linked.setAttribute("aria-label", heading);
    for (const property of source.linked) {
      const button = propertyChoice(property, () => addDraftStop(property, { property_id: property.id }), "Add ");
      button.classList.add("btn-quiet");
      linked.append(element("li", button));
    }
    propertySource.append(element("h3", heading), linked);
    // The deal's own properties come before the date, so the first one shows above the footer on a phone.
    control(form, "[data-tour-destination]").before(control(form, ".tour-editor-add"));
  }

  function showWebsiteProperties(properties: WebsiteProperty[]) {
    const heading = "On the client's website";
    const cards = element("ul");
    cards.className = "tour-linked-properties";
    cards.setAttribute("aria-label", heading);
    let dragging: WebsiteProperty | undefined;
    const add = (property: WebsiteProperty) => addDraftStop(property, { property_id: property.property_id });
    const target = control(form, "[data-tour-destination]");
    target.ondragover = (event) => {
      if (dragging && !fields.disabled) event.preventDefault();
    };
    target.ondrop = (event) => {
      if (!dragging || fields.disabled) return;
      event.preventDefault();
      add(dragging);
      dragging = undefined;
    };
    for (const property of properties) {
      const number = element("span");
      number.dataset.stopNumber = "";
      const button = action("", () => add(property));
      button.classList.add("btn-quiet");
      button.dataset.tourProperty = property.property_id;
      button.ondragstart = (event) => {
        if (fields.disabled || button.disabled || !event.dataTransfer) return;
        dragging = property;
        event.dataTransfer.effectAllowed = "copy";
        event.dataTransfer.setData("text/plain", label(property));
      };
      button.ondragend = () => {
        dragging = undefined;
      };
      if (property.photo_url) {
        const image = element("img");
        image.src = property.photo_url;
        image.alt = "";
        image.width = 64;
        image.loading = "lazy";
        image.draggable = false;
        button.append(image, " ");
      }
      const size = property.size_sf ? ` · ${area.format(property.size_sf)} sq ft` : "";
      const rate = property.rate ? ` · ${property.rate}` : "";
      button.append(number, element("span", `${label(property)}${size}${rate}`));
      cards.append(element("li", button));
    }
    propertySource.append(element("h3", heading), properties.length ? cards : element("p", "No published properties."));
    updatePropertyChoices();
  }

  async function loadWebsiteProperties() {
    const path = `/api/engine/deals/${encodeURIComponent(source.dealId)}/client-website`;
    try {
      const { website, properties } = await read(websiteContents, path);
      if (!form.isConnected) return;
      if (website) {
        showWebsiteProperties(properties);
      } else {
        showLinkedProperties();
        const link = element("a", "Build client website");
        link.href = `/deals?${new URLSearchParams({ deal: source.dealId, tab: "client-portal" })}`;
        propertySource.append(element("p", link));
      }
    } catch {
      if (form.isConnected) showLinkedProperties();
    }
  }

  async function save() {
    if (fields.disabled || submit.disabled) return;
    if (!stops.size) {
      error.textContent = "Add at least one property.";
      return;
    }
    const values = new FormData(form);
    const notes = String(values.get("notes") ?? "");
    const ordered = Array.from(list.children, (row) => stops.get(row)).filter((stop) => stop !== undefined);
    const planned_on = dateInput.value;
    const selected = ordered.map(({ stop }) => stop);
    let body:
      | Omit<CompleteTourPlan, "idempotency_key">
      | Omit<CreateTourPlan, "idempotency_key">
      | Omit<EditTourPlan, "idempotency_key">;
    if (editor.mode === "complete") {
      const [hours, minutes] = String(values.get("time")).split(":").map(Number);
      const visit = new Date(`${planned_on}T${values.get("time")}`);
      if (visit.getHours() !== hours || visit.getMinutes() !== minutes) {
        error.textContent = "Check the local visit date and time.";
        return;
      }
      body = { revision: editor.saved.revision, happened_at: visit.toISOString(), visited_stops: selected };
    } else {
      const start = String(values.get("start") ?? "");
      const plan = {
        planned_on,
        planned_start_time: start || null,
        notes: notes.trim() ? notes : null,
        stops: ordered.map(({ stop, time }) => (time?.value ? { ...stop, planned_start_time: time.value } : stop)),
      };
      body =
        editor.mode === "edit"
          ? ({ revision: editor.saved.revision, ...plan } satisfies Omit<EditTourPlan, "idempotency_key">)
          : plan;
    }
    const key = JSON.stringify(body);
    const idempotency_key = attempts.get(key) ?? crypto.randomUUID();
    attempts.set(key, idempotency_key);
    fields.disabled = true;
    error.textContent = "";
    try {
      const { id } =
        "visited_stops" in body
          ? await send(read, meetingReceipt, `${path}/complete`, { ...body, idempotency_key })
          : await send(read, planReceipt, path, { ...body, idempotency_key });
      finish(id);
    } catch (reason) {
      const failure = refusal.safeParse(reason).data;
      const invalid = failure?.fields;
      if (saved && failure?.error === "version_conflict") {
        submit.disabled = true;
        error.replaceChildren(
          "This tour has changed. Reload it before editing again. ",
          action("Reload tour", () => finish()),
        );
      } else if (failure?.rule === (complete ? "activity_about_property_id_fkey" : "tour_stop_property_id_fkey"))
        error.textContent = await unavailableStopMessage(read, ordered);
      else if (invalid?.includes("visited_stops")) error.textContent = "Check the visited properties.";
      else if (invalid?.includes("happened_at")) error.textContent = "Check the local visit date and time.";
      else if (invalid?.includes("stops")) error.textContent = "Check the properties in the stop list.";
      else if (invalid?.includes("planned_on")) error.textContent = "Check the tour date.";
      else if (invalid?.includes("notes")) error.textContent = "Check the tour notes.";
      else error.textContent = "Could not confirm the save. Try saving again.";
    } finally {
      fields.disabled = false;
    }
  }
  form.oninput = (event) => {
    if (event.target instanceof HTMLElement && event.target.matches("[name]")) dirty();
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    void save();
  };
  control(form, "[data-back]").onclick = () => finish();
  void loadWebsiteProperties();
  return form;
}

function previewButton(content: HTMLElement, read: Read, path: string) {
  const status = element("p");
  status.setAttribute("role", "status");
  const button = action("Preview stop list", () => void preview());
  async function preview() {
    button.disabled = true;
    try {
      const { text } = await read(stopList, `${path}/stop-list`);
      const box = Object.assign(element("textarea"), {
        readOnly: true,
        rows: Math.min(12, text.split("\n").length + 1),
        value: text,
      });
      const copy = action("Copy stop list", () => void write());
      async function write() {
        try {
          await navigator.clipboard.writeText(text);
          status.textContent = "Stop list copied.";
        } catch {
          box.select();
          status.textContent = "Copy unavailable. Copy the selected stop list.";
        }
      }
      button.replaceWith(
        Object.assign(element("div", element("label", "Client stop list", box), copy), { className: "tour-fields" }),
      );
    } catch {
      status.textContent = "Could not load the stop list. Try again.";
    } finally {
      button.disabled = false;
    }
  }
  content.append(button, status);
}

function tourRow(
  read: Read,
  path: string,
  dealId: string,
  heading: string,
  open: (editor: Editor) => void,
  reconcile: (reopen?: string) => void,
) {
  const body = element("div", "Loading tour…");
  const title = element("summary", heading);
  const row = element("details", title, body);
  row.className = "tour-plan";
  row.ontoggle = () => {
    if (row.open) void load();
  };
  const reload = () => void load();
  let busy = false;
  const cancellationKeys = new Map<number, string>();
  async function load() {
    if (busy) return;
    busy = true;
    body.textContent = "Loading tour…";
    try {
      const saved = await read(tour, path);
      if (!row.isConnected) return;
      title.textContent = tourWhen(saved.planned_on, saved.planned_start_time);
      if (saved.completed_activity_id || saved.cancelled_at) return reconcile();
      const { stops, notes } = saved;
      const list = element("ol", ...stops.map((stop) => element("li", label(stop))));
      list.setAttribute("aria-label", "Tour stops");
      body.replaceChildren(list);
      if (notes) body.append(Object.assign(element("p", notes), { className: "note-original" }));
      if (saved.planning) {
        body.append(
          renderTourPlanning({ ...saved, planning: saved.planning }, read, path, dealId, (order) =>
            open({ mode: "edit", saved, order }),
          ),
        );
      } else previewButton(body, read, path);
      const controls = [
        action("Edit tour", () => open({ mode: "edit", saved })),
        action("Mark done", () => open({ mode: "complete", saved })),
        action("Cancel tour", () => void cancel()),
      ];
      const status = element("p");
      status.setAttribute("role", "alert");
      async function cancel() {
        if (!window.confirm("Cancel this tour?")) return;
        const key = cancellationKeys.get(saved.revision) ?? crypto.randomUUID();
        cancellationKeys.set(saved.revision, key);
        busy = true;
        for (const button of controls) button.disabled = true;
        status.textContent = "";
        try {
          await send(read, cancellationReceipt, `${path}/cancel`, { revision: saved.revision, idempotency_key: key });
          reconcile();
        } catch (reason) {
          if (refusal.safeParse(reason).data?.error === "version_conflict") {
            status.replaceChildren(
              "This tour has changed. ",
              action("Reload tour", () => reconcile(saved.id)),
            );
            return;
          }
          status.textContent = "Could not confirm the cancellation. Try again.";
          for (const button of controls) button.disabled = false;
        } finally {
          busy = false;
        }
      }
      body.append(Object.assign(element("div", ...controls), { className: "deal-tour-actions" }), status);
    } catch {
      body.replaceChildren("Could not load the tour. ", action("Reload tour", reload));
    } finally {
      busy = false;
    }
  }
  return row;
}

const reactionLabel = { love: "Love", maybe: "Maybe", pass: "Pass" };

function recapStop(stop: TourDebrief["stops"][number], change: () => void) {
  const item = element("li", element("strong", label(stop)), ` · ${stop.fit}`);
  for (const { respondent, note } of stop.notes) item.append(element("p", `${respondent ?? "Note"}: ${note}`));
  for (const { respondent, reaction, note, tags } of stop.reactions)
    item.append(
      element(
        "p",
        [respondent ?? "Shared response", reactionLabel[reaction], note, ...tags].filter(Boolean).join(" · "),
      ),
    );
  const dropped = stop.next_round === "drop";
  if (!dropped) item.append(element("p", element("strong", "Ask the broker "), stop.broker_question));
  item.append(element("p", stop.follow_up), action(dropped ? "Restore to draft" : "Drop from draft", change));
  return item;
}

function debriefPanel(read: Read, endpoint: string, summary: HTMLElement) {
  const panel = element("div");
  panel.className = "tour-debrief";
  const status = element("p");
  status.role = "status";
  const content = element("div");
  panel.append(content, status);
  function close() {
    summary.hidden = false;
    content.replaceChildren(action("Tour debrief", () => void load([])));
    status.replaceChildren();
  }
  async function load(drops: string[]) {
    const reload = () => void load(drops);
    const params = new URLSearchParams();
    for (const id of drops) params.append("drop", id);
    const buttons = content.querySelectorAll("button");
    for (const button of buttons) button.disabled = true;
    status.replaceChildren("Loading debrief…");
    try {
      const { stops, packet_notes } = await read(debrief, params.size ? `${endpoint}?${params}` : endpoint);
      const shortlist = stops.filter((stop) => stop.next_round !== "drop").map(label);
      const candidates = stops.filter((stop) => stop.next_round === "rfp").map(label);
      const recap = element("ol");
      for (const stop of stops) {
        const id = stop.property_id;
        recap.append(
          recapStop(stop, () => void load(drops.includes(id) ? drops.filter((key) => key !== id) : [...drops, id])),
        );
      }
      summary.hidden = true;
      content.replaceChildren(
        action("Close debrief", close),
        element("p", element("strong", "Proposed shortlist "), shortlist.join(" · ") || "None"),
        element("p", element("strong", "RFP candidates "), candidates.join(" · ") || "None"),
        element("p", "Draft only. Changes clear when you leave this debrief."),
        element("strong", "Tour recap"),
        ...(packet_notes ? [element("p", `Packet notes: ${packet_notes}`)] : []),
        recap,
      );
      status.replaceChildren();
    } catch {
      for (const button of buttons) button.disabled = false;
      status.replaceChildren("Could not load the debrief. ", action("Reload debrief", reload));
    }
  }
  close();
  return panel;
}

function pastTours(read: Read, path: string, tours: z.infer<typeof plans>["past_tours"]) {
  const list = tours.length
    ? element("ul")
    : Object.assign(element("p", "No past tours."), { className: "tour-empty" });
  for (const { id, happened_at, properties } of tours) {
    const stops = properties.length
      ? element("ol", ...properties.map((property) => element("li", label(property))))
      : element("p", "No visited properties recorded.");
    const row = element("li", element("h4", happened.format(new Date(happened_at))), stops);
    if (properties.length) row.append(debriefPanel(read, `${path}/${id}/debrief`, stops));
    list.append(row);
  }
  return Object.assign(element("section", element("h3", "Past tours"), list), {
    className: "deal-past-tours",
    ariaLabel: "Past tours",
  });
}

type Request = (path: string, init?: RequestInit) => Promise<Response>;

function waitForTourRead(delay: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    function abort() {
      window.clearTimeout(timer);
      reject(signal.reason);
    }
    // eslint-disable-next-line no-restricted-syntax -- Two waits max per Tour read, cleared when the panel closes.
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, delay);
    signal.addEventListener("abort", abort, { once: true });
  });
}

function tourReadDelay({ status, headers }: Response): number | null {
  if (status !== 408 && status !== 429 && status < 500) return null;
  const header = headers.get("retry-after") ?? "";
  const delay = /^\d+$/.test(header) ? Number(header) * 1000 : Math.max(0, Date.parse(header) - Date.now()) || 0;
  return delay <= 5_000 ? delay : null;
}

async function requestTourRead(request: Request, path: string, lifetime: AbortSignal) {
  const get = () => {
    lifetime.throwIfAborted();
    return request(path, { signal: AbortSignal.any([lifetime, AbortSignal.timeout(15_000)]) });
  };
  // eslint-disable-next-line no-restricted-syntax -- Two retries max per Tour list or detail read, until disposal.
  for (let attempt = 0; attempt < 2; attempt++) {
    let response: Response | undefined;
    try {
      response = await get();
    } catch (error) {
      lifetime.throwIfAborted();
      if (!(error instanceof TypeError || (error instanceof Error && error.name === "TimeoutError"))) throw error;
    }
    let retryAfter = 0;
    if (response) {
      const delay = tourReadDelay(response);
      if (delay === null) return response;
      retryAfter = delay;
      await response.body?.cancel();
    }
    await waitForTourRead(Math.max(retryAfter, 200 * 2 ** attempt * (0.5 + Math.random() * 0.5)), lifetime);
  }
  return get();
}

/** How many planned and past tours a deal has, so an empty Tours tab can fold into Overview. */
export async function dealTourCount(dealId: string, request: Request) {
  const response = await request(`/api/engine/deals/${encodeURIComponent(dealId)}/tours`, {
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw Error("Tours unavailable");
  const { tours, past_tours } = plans.parse(await response.json());
  return tours.length + past_tours.length;
}
export function mountDealTourPlans(
  host: Element,
  options: {
    dealId: string;
    properties?: unknown;
    request: Request;
    initialTourId?: string | null;
    tourSaved: () => void;
    /** Each landed list read reports how many planned and past tours the deal has. */
    counted: (count: number) => void;
  },
) {
  const lifetime = new AbortController();
  const path = `/api/engine/deals/${encodeURIComponent(options.dealId)}/tours`;
  const heading = element("h2", "Planned tours");
  heading.tabIndex = -1;
  const actions = element("div");
  actions.className = "deal-tours-bar";
  const body = element("div");
  body.className = "deal-tours-body";
  const panel = Object.assign(element("section", actions, body), { className: "deal-tours deal-tour-plans" });
  host.replaceChildren(panel);
  /** The bar holds the heading and, on the list, Plan tour; the body below it shows one view. */
  function show(view: "loading" | "list" | "editor" | "unavailable", ...controls: HTMLElement[]) {
    panel.dataset.view = view;
    actions.replaceChildren(heading, ...controls);
  }
  let dirty = false;
  let editorForm: HTMLFormElement | undefined;
  function confirmLeave() {
    if (dirty && !host.ownerDocument.defaultView?.confirm("Leave this tour and discard the unsaved edits?"))
      return false;
    dirty = false;
    return true;
  }
  const read: Read = async (schema, endpoint, init) => {
    lifetime.signal.throwIfAborted();
    const tourDetail = endpoint.startsWith(`${path}/`) && !endpoint.slice(path.length + 1).includes("/");
    const response =
      !init && (endpoint === path || tourDetail)
        ? await requestTourRead(options.request, endpoint, lifetime.signal)
        : await options.request(endpoint, {
            ...init,
            signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(15_000)]),
          });
    const payload: unknown = await response.json();
    if (!response.ok) throw payload;
    return schema.parse(payload);
  };
  function open(editor: Editor) {
    const saved = editor.mode === "plan" ? undefined : editor.saved;
    heading.textContent = editor.mode === "complete" ? "Mark tour done" : saved ? "Edit tour" : "Plan tour";
    const endpoint = saved ? `${path}/${saved.id}` : path;
    function finish(id?: string) {
      if (editorForm === form) {
        if (!id && !confirmLeave()) return;
        dirty = false;
        editorForm = undefined;
        if (!id) return void load(saved?.id);
      }
      if (id) reconcile(editor.mode === "complete" ? undefined : id);
    }
    function markDirty() {
      dirty = true;
    }
    const linked = propertyList.safeParse(options.properties).data ?? [];
    const form = planForm(read, endpoint, editor, { dealId: options.dealId, linked }, finish, markDirty);
    editorForm = form;
    show("editor");
    body.replaceChildren(form);
    if (editor.mode === "plan") {
      heading.focus({ preventScroll: true });
      heading.scrollIntoView({ block: "center", behavior: "instant" });
    } else control(form, "input").focus();
  }
  function reconcile(reopen?: string) {
    if (lifetime.signal.aborted) return;
    // Leaving the editor reloads the list without interrupting a draft.
    if (!editorForm) void load(reopen, true);
    options.tourSaved();
  }
  async function load(saved?: string, changed = false) {
    heading.textContent = "Planned tours";
    const loading = element("p", "Loading tours…");
    const reload = () => void load(saved, changed);
    show("loading");
    body.replaceChildren(loading);
    try {
      const { tours, past_tours } = await read(plans, path);
      if (!loading.isConnected) return;
      options.counted(tours.length + past_tours.length);
      show(
        "list",
        action("Plan tour", () => open({ mode: "plan" })),
      );
      const planned = Object.assign(element("div"), { className: "tour-plan-list" });
      for (const { id, planned_on, planned_start_time } of tours) {
        const title = tourWhen(planned_on, planned_start_time);
        const row = tourRow(read, `${path}/${id}`, options.dealId, title, open, reconcile);
        planned.append(row);
        row.open = id === saved;
      }
      if (!tours.length) planned.append(Object.assign(element("p", "No planned tours."), { className: "tour-empty" }));
      body.replaceChildren(planned, pastTours(read, path, past_tours));
    } catch {
      if (!loading.isConnected) return;
      const message = changed ? "Tour updated. Reload tours to see the change." : "Could not load tours.";
      show("unavailable");
      body.replaceChildren(element("p", message), action("Reload tours", reload));
    }
  }
  void load(options.initialTourId ?? undefined);
  return {
    confirmLeave,
    hasUnsavedChanges: () => dirty,
    dispose() {
      lifetime.abort();
      panel.remove();
    },
  };
}
