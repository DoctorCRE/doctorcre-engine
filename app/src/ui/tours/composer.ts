import { mountStopDrag, reorderFlexibleStops } from "../tour-stop-drag.ts";
import type { CheatSheet, TourDetail, TourRoute, TourStop } from "./planner-client.ts";
import { mountPropertyPanel } from "./property-panel.ts";

type Data = Record<string, unknown>;
export type Tour = TourDetail & {
  route_version?: number | null;
  route_version_label?: string | null;
  route_acceptance_digest?: string | null;
  cheat_sheet?: (CheatSheet & { restore_revision_id?: string | null }) | undefined;
};
export type Point = {
  latitude: number;
  longitude: number;
  position_role: string;
  precision_class: string;
  source_ref: string;
};
export type Endpoints = Record<string, Record<string, string>>;
export type RouteRow = {
  id?: string;
  property_id: string;
  name?: unknown;
  address?: unknown;
  route_label: string | null;
  route_sequence?: number | null;
  stop_state: string;
  dwell_minutes: number;
  buffer_minutes: number;
  locked_appointment: boolean;
  appointment_start: string | null;
  appointment_end: string | null;
  access_coordinate_status?: unknown;
  assertion_set_digest?: string;
  [field: string]: unknown;
};
type Step = { path: string; body: Data; resultField: string; stopIndex?: number; result?: string };
export type Plan = {
  kind: "save" | "accept";
  tourId: string;
  routeId: string | null | undefined;
  steps: Step[];
  index: number;
};
export type Composer = {
  sessionBinding: string;
  tourId: string;
  routeId: string | undefined;
  prior: number;
  snapshot: string;
  reviewDigest: string;
  rows: RouteRow[];
  base: (Omit<TourRoute, "stops"> & { stops: RouteRow[] }) | null;
  dirty: boolean;
  saved: boolean;
  phase: string;
  message: string;
  busy: boolean;
  plan: Plan | null;
  undo: { rows: RouteRow[]; endpoints: Endpoints } | null;
  endpointDraft?: Endpoints | undefined;
  endpointBaseline?: Endpoints | undefined;
};

type ComposerPropertySummary = { name?: unknown; address?: unknown };
type StopDrag = ReturnType<typeof mountStopDrag>;

type TourComposerPorts = {
  readonly document: Document;
  readonly getComposer?: () => Composer | null;
  readonly setComposer?: (next: Composer | null) => void;
  readonly getTour: () => Tour | null;
  readonly setTour: (tour: Tour) => void;
  readonly getSessionBinding: () => string;
  readonly isNavigationBusy: () => boolean;
  readonly hasPendingCreate: () => boolean;
  readonly isCreateBusy: () => boolean;
  readonly getSelectedIds: () => readonly string[];
  readonly knownProperty: (propertyId: string) => ComposerPropertySummary | null;
  readonly routeEndpoints: Map<string, { start: Point; end: Point }>;
  readonly readPendingComposer: () => Composer | undefined;
  readonly persistPending: () => void;
  readonly endpoint: (role: string, prefix?: string) => Point;
  readonly uuid: () => string;
  readonly sha256: (value: string) => Promise<string>;
  readonly post: (path: string, body: unknown, binding?: string) => Promise<Data>;
  readonly composerDetail: (tourId: string) => Promise<Tour>;
  readonly request: (path: string, options?: RequestInit) => Promise<Data>;
  readonly renderTour: () => void;
  readonly mountPropertyPanel?: typeof mountPropertyPanel;
  readonly mountStopDrag?: typeof mountStopDrag;
};

const prop = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
const text = (value: unknown, fallback = "") => (typeof value === "string" && value ? value : fallback);
const digest = (value: unknown) => /^sha256:[0-9a-f]{64}$/i.test(String(value));
const isUuid = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

export function routeRows(tour: { stops?: readonly (TourStop | RouteRow)[] } | null | undefined): RouteRow[] {
  return (Array.isArray(tour?.stops) ? tour.stops : [])
    .filter((stop) => isUuid(stop.property_id))
    .map((stop) => ({
      ...stop,
      route_label: text(stop.route_label, String(stop.route_sequence || 1)),
      stop_state: stop.stop_state || "active",
      dwell_minutes: Number(stop.dwell_minutes || 0),
      buffer_minutes: Number(stop.buffer_minutes || 0),
      locked_appointment: stop.locked_appointment === true,
      appointment_start: stop.appointment_start || null,
      appointment_end: stop.appointment_end || null,
    }));
}

export function routeSnapshot(tour: Tour) {
  return JSON.stringify({
    routeId: tour.route_version_id,
    prior: tour.accepted_route_version,
    routes: tour.routes,
    stops: tour.stops,
  });
}

export function describeRouteStopChanges(
  changes: string[],
  row: RouteRow,
  old: RouteRow | undefined,
  name: string,
  seq: number | null,
) {
  if (!old) {
    changes.push(`${name}: added${row.stop_state !== "active" ? ` · ${row.stop_state}` : ` at ${seq}`}`);
    return;
  }
  if (old.stop_state !== row.stop_state) changes.push(`${name}: ${old.stop_state} → ${row.stop_state}`);
  if (old.route_sequence !== seq)
    changes.push(`${name}: order ${old.route_sequence ?? "off route"} → ${seq ?? "off route"}`);
  if (old.route_label !== (row.stop_state === "active" ? row.route_label : null))
    changes.push(`${name}: route label changed`);
  if (
    (["dwell_minutes", "buffer_minutes", "appointment_start", "appointment_end", "locked_appointment"] as const).some(
      (field) => old[field] !== row[field],
    )
  )
    changes.push(`${name}: timing changed`);
}

export function describeRouteRemovals(changes: string[], prior: RouteRow[], rows: RouteRow[]) {
  for (const old of prior)
    if (!rows.some((row) => row.property_id === old.property_id))
      changes.push(`${text(old.name, "Saved property")}: removed`);
}

export function localTime(value: unknown) {
  const date = new Date(String(value));
  if (!value || !Number.isFinite(date.getTime())) return "";
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function composerControlValue(type: string, control: HTMLInputElement | HTMLSelectElement) {
  if (type === "checkbox" && "checked" in control) return control.checked;
  if (type === "number") return control.value === "" ? NaN : Number(control.value);
  if (type === "datetime-local") return control.value ? new Date(control.value).toISOString() : null;
  return control.value;
}

export function validatedRouteRows(current: Pick<Composer, "rows">) {
  let sequence = 0;
  const labels = new Set<string | null>();
  const rows = current.rows.map((row) => {
    const active = row.stop_state === "active",
      label = active ? String(row.route_label).trim() : null;
    if (active && (!/^[A-Za-z0-9]{1,3}$/.test(String(label)) || labels.has(label)))
      throw new Error("Use a unique route label of 1–3 letters or numbers for each active stop.");
    labels.add(label);
    if (
      ![row.dwell_minutes, row.buffer_minutes].every((value) => Number.isInteger(value) && value >= 0 && value <= 1440)
    )
      throw new Error("Dwell and buffer must be whole minutes from 0 to 1440.");
    if (
      Boolean(row.appointment_start) !== Boolean(row.appointment_end) ||
      (row.appointment_start && Date.parse(String(row.appointment_end)) < Date.parse(row.appointment_start)) ||
      (row.locked_appointment && !row.appointment_start)
    )
      throw new Error("Each appointment needs a start and end; a fixed appointment needs a time window.");
    if (row.locked_appointment && !active)
      throw new Error(
        "A fixed appointment must stay active. Reactivate the stop or clear its fixed appointment before saving.",
      );
    return { ...row, route_sequence: active ? ++sequence : null, route_label: label };
  });
  if (!sequence) throw new Error("Keep at least one active stop before saving.");
  const locked = rows.filter((row) => row.locked_appointment && row.stop_state === "active");
  if (
    locked.some(
      (row, index) =>
        index > 0 &&
        Date.parse(String(row.appointment_start)) < Date.parse(String(locked[index - 1]?.appointment_start)),
    )
  )
    throw new Error("Stop order must preserve the order of fixed appointments.");
  return rows;
}

export function appendRouteStopSteps(
  plan: Plan,
  base: Composer["base"],
  row: RouteRow,
  assertion: string,
  uuid: () => string,
) {
  const stopIndex = plan.steps.length;
  plan.steps.push({
    path: "/api/tours/route-stop",
    body: {
      idempotency_key: uuid(),
      route_version_id: plan.routeId,
      property_id: row.property_id,
      route_sequence: row.route_sequence,
      route_label: row.route_label,
      stop_state: row.stop_state,
      appointment_start: row.appointment_start,
      appointment_end: row.appointment_end,
      locked_appointment: row.locked_appointment,
      dwell_minutes: row.dwell_minutes,
      buffer_minutes: row.buffer_minutes,
      access_coordinate_status: row.access_coordinate_status || "unknown",
      assertion_set_digest: assertion,
    },
    resultField: "route_stop_id",
  });
  const old = base?.stops.find((stop) => stop.property_id === row.property_id);
  const disposition = !old
    ? "added"
    : row.stop_state !== "active"
      ? row.stop_state
      : old.route_sequence !== row.route_sequence
        ? "reordered"
        : "unchanged";
  plan.steps.push({
    path: "/api/tours/route-stop-transition",
    stopIndex,
    body: {
      idempotency_key: uuid(),
      old_route_version_id: old ? base?.id : null,
      new_route_version_id: plan.routeId,
      old_route_stop_id: old?.id || null,
      new_route_stop_id: null,
      disposition,
    },
    resultField: "route_stop_transition_id",
  });
}

export function verifyComposerResult(plan: Plan, detail: Tour) {
  if (plan.kind !== "accept" && detail.route_version_id !== plan.routeId) throw new Error("outcome_unknown");
  if (
    plan.kind === "accept"
      ? !detail.routes?.some((route) => route.id === plan.routeId && route.accepted)
      : !plan.steps
          .filter((step) => step.path === "/api/tours/route-stop")
          .every((step) => detail.stops?.some((stop) => stop.id === step.result))
  )
    throw new Error("outcome_unknown");
}

export function bindComposerStep(plan: Plan, step: Step) {
  if (step.path === "/api/tours/route-stop") step.body.route_version_id = plan.routeId;
  if (step.path === "/api/tours/route-stop-transition") {
    step.body.new_route_version_id = plan.routeId;
    step.body.new_route_stop_id = plan.steps[Number(step.stopIndex)]?.result;
  }
}

export function recordComposerStep(
  plan: Plan,
  step: Step,
  data: Data,
  routeEndpoints: Map<string, { start: Point; end: Point }>,
) {
  const result = data[step.resultField];
  if (!isUuid(result)) throw new Error("outcome_unknown");
  step.result = result;
  if (step.path === "/api/tours/route-draft") {
    plan.routeId = step.result;
    // The route-draft step body holds the endpoint() points this editor built.
    routeEndpoints.set(plan.tourId, { start: step.body.start_point as Point, end: step.body.end_point as Point });
  }
}

export function createTourComposer(ports: TourComposerPorts) {
  const doc = ports.document;
  const mountPanel = ports.mountPropertyPanel ?? mountPropertyPanel;
  const mountDrag = ports.mountStopDrag ?? mountStopDrag;
  let ownedComposer: Composer | null = null;
  let stopDrag: StopDrag | null = null;
  const getComposer = () => (ports.getComposer ? ports.getComposer() : ownedComposer);
  const setComposer = (next: Composer | null) => {
    if (ports.setComposer) ports.setComposer(next);
    else ownedComposer = next;
  };
  const $ = <E extends HTMLElement = HTMLElement>(selector: string) => {
    const element = doc.querySelector<E>(selector);
    if (!element) throw new TypeError(`Missing Tour element ${selector}`);
    return element;
  };
  const node = <K extends keyof HTMLElementTagNameMap>(tag: K, content?: string, className?: string) => {
    const el = doc.createElement(tag);
    if (content) el.textContent = content;
    if (className) el.className = className;
    return el;
  };

  function endpointValues(): Endpoints {
    return Object.fromEntries(
      ["start", "end"].map((role) => [
        role,
        Object.fromEntries(
          ["latitude", "longitude", "source"].map((field) => [
            field,
            $<HTMLInputElement>(`#edit-${role}-${field}`).value,
          ]),
        ),
      ]),
    );
  }

  function initComposer(tour: Tour) {
    const rows = routeRows(tour),
      accepted = (tour.routes || []).find((route) => route.accepted);
    const previous = getComposer();
    const sheetOpen = previous?.tourId === tour.id ? $<HTMLDetailsElement>("#internal-cheat-sheet").open : !accepted;
    const base = accepted ? { ...accepted, stops: routeRows({ stops: accepted.stops }) } : null;
    let next: Composer = {
      sessionBinding: ports.getSessionBinding(),
      tourId: tour.id,
      routeId: tour.route_version_id,
      prior: Number(tour.accepted_route_version || 0),
      snapshot: routeSnapshot(tour),
      reviewDigest: tour.routes?.[0]?.acceptance_digest || "",
      rows,
      base,
      dirty: false,
      saved: tour.route_version_state === "draft" && rows.length > 0,
      phase: "ready",
      message: "",
      busy: false,
      plan: null,
      undo: null,
    };
    $<HTMLDetailsElement>("#route-editing").open = !accepted;
    $<HTMLDetailsElement>("#internal-cheat-sheet").open = sheetOpen;
    $<HTMLDetailsElement>("#property-evidence-panel").open = !accepted;
    const retained = ports.readPendingComposer();
    if (retained?.tourId === tour.id && retained.plan)
      next = {
        ...retained,
        busy: false,
        phase: "unknown",
        message: "Outcome unknown after reload. Reconcile the saved route before retrying the retained request.",
      };
    setComposer(next);
    if (next.phase !== "ready") $<HTMLDetailsElement>("#route-editing").open = true;
    for (const role of ["start", "end"] as const) {
      const point = ports.routeEndpoints.get(tour.id)?.[role];
      const retainedPoint = next.endpointDraft?.[role];
      $<HTMLInputElement>(`#edit-${role}-latitude`).value = String(retainedPoint?.latitude ?? point?.latitude ?? "");
      $<HTMLInputElement>(`#edit-${role}-longitude`).value = String(retainedPoint?.longitude ?? point?.longitude ?? "");
      $<HTMLInputElement>(`#edit-${role}-source`).value = retainedPoint?.source ?? point?.source_ref ?? "";
    }
    next.endpointBaseline ??= endpointValues();
    $<HTMLInputElement>("#route-reviewed").checked = false;
  }

  function routeChanges() {
    const current = getComposer();
    if (!current) return [];
    const prior = current.base?.stops || [],
      changes: string[] = [];
    let order = 0;
    for (const row of current.rows) {
      const seq = row.stop_state === "active" ? ++order : null;
      const old = prior.find((stop) => stop.property_id === row.property_id);
      const name = text(row.name, text(ports.knownProperty(row.property_id)?.name, "Saved property"));
      describeRouteStopChanges(changes, row, old, name, seq);
    }
    describeRouteRemovals(changes, prior, current.rows);
    for (const role of ["start", "end"])
      if (JSON.stringify(current.endpointBaseline?.[role]) !== JSON.stringify(endpointValues()[role]))
        changes.push(`${role === "start" ? "Start" : "End"} endpoint changed`);
    return changes;
  }

  function editableComposer() {
    const current = getComposer();
    return (
      current &&
      !ports.isNavigationBusy() &&
      !ports.hasPendingCreate() &&
      !ports.isCreateBusy() &&
      !current.busy &&
      !current.saved &&
      current.phase === "ready" &&
      !current.plan
    );
  }

  function rememberEdit() {
    const current = getComposer();
    if (!current) return;
    current.undo = {
      rows: current.rows.map((row) => ({ ...row })),
      endpoints: current.endpointDraft || endpointValues(),
    };
    current.dirty = true;
    current.message = "Unsaved route changes.";
    $<HTMLInputElement>("#route-reviewed").checked = false;
  }

  function moveComposerStop(source: string, target: string) {
    const current = getComposer();
    if (!editableComposer() || !current) return;
    const rows = reorderFlexibleStops(current.rows, source, target);
    if (rows === current.rows) return;
    rememberEdit();
    current.rows = rows;
    renderComposer();
  }

  function composerStopField(
    current: Composer,
    row: RouteRow,
    editable: boolean,
    field: string,
    title: string,
    type: string,
  ) {
    const label = node("label", title),
      select = node("select"),
      input = node("input"),
      control = type === "select" ? select : input;
    control.dataset.field = field;
    control.setAttribute("aria-label", `${title} for ${text(row.name, "saved property")}`);
    if (type === "select")
      for (const value of ["active", "held", "excluded"]) {
        const option = node("option", value.charAt(0).toUpperCase() + value.slice(1));
        option.value = value;
        select.append(option);
      }
    else input.type = type;
    if (type === "checkbox") input.checked = Boolean(row[field]);
    else control.value = String(type === "datetime-local" ? localTime(row[field]) : (row[field] ?? ""));
    if (type === "number") {
      input.min = "0";
      input.max = "1440";
      input.step = "1";
    }
    if (field === "route_label") input.maxLength = 3;
    const locked = current.base?.stops.find((old) => old.property_id === row.property_id)?.locked_appointment;
    control.disabled =
      !editable ||
      Boolean(locked && field !== "route_label") ||
      (row.stop_state !== "active" && field === "route_label");
    // eslint-disable-next-line no-restricted-syntax -- Composer handlers only edit local draft state on input/change; they perform no automatic reads.
    control.addEventListener(type === "checkbox" || type === "select" ? "change" : "input", () => {
      if (!editableComposer()) return;
      rememberEdit();
      row[field] = composerControlValue(type, control);
      if (type === "select") renderComposer();
      else renderComposerSummary();
    });
    label.append(control);
    return label;
  }

  function composerStopControls(
    item: HTMLElement,
    row: RouteRow,
    editable: boolean,
    flexible: RouteRow[],
    list: HTMLElement,
  ) {
    const controls = node("div", "", "stop-controls");
    if (item.hasAttribute("data-flexible-stop")) {
      const handle = node("button", "Drag", "stop-drag-handle");
      handle.type = "button";
      handle.dataset.stopDrag = "";
      handle.setAttribute("aria-label", `Drag ${text(row.name, "saved property")} to reorder. Or use Up and Down.`);
      handle.disabled = !editable || flexible.length < 2;
      controls.append(handle);
    }
    const index = flexible.indexOf(row);
    for (const [word, delta] of [
      ["Up", -1],
      ["Down", 1],
    ] as const) {
      const target = flexible[index + delta];
      const button = node("button", word);
      button.type = "button";
      button.disabled = !editable || index < 0 || !target;
      button.addEventListener("click", () => {
        if (!editableComposer()) return;
        const focused = doc.activeElement === button;
        if (target) moveComposerStop(row.property_id, target.property_id);
        if (focused) {
          const moved = [...list.querySelectorAll<HTMLElement>(":scope > *")].find(
            (candidate) => candidate.dataset.propertyId === row.property_id,
          );
          const actions = [
            ...(moved?.querySelectorAll<HTMLButtonElement>(".stop-controls button:not([data-stop-drag])") ?? []),
          ];
          (
            actions.find((action) => action.textContent === word && !action.disabled) ||
            actions.find((action) => !action.disabled)
          )?.focus();
        }
      });
      controls.insertBefore(button, controls.querySelector("[data-stop-drag]"));
    }
    return controls;
  }

  function destroyDrag() {
    stopDrag?.destroy();
    stopDrag = null;
  }

  function renderComposer() {
    destroyDrag();
    const current = getComposer();
    const tour = ports.getTour();
    if (!current || !tour?.routes?.length) return;
    const editable = Boolean(editableComposer()),
      list = $("#route-stops");
    list.replaceChildren();
    let order = 0;
    const flexible = current.rows.filter((row) => row.stop_state === "active" && !row.locked_appointment);
    current.rows.forEach((row) => {
      const sequence = row.stop_state === "active" ? ++order : null;
      const item = node("li", "", `stop composer-stop ${row.stop_state}`);
      item.dataset.propertyId = row.property_id;
      if (row.stop_state === "active" && !row.locked_appointment) item.dataset.flexibleStop = "";
      const head = node("div", "", "stop-head");
      head.append(
        node("span", sequence ? String(sequence).padStart(2, "0") : "—", "stop-number"),
        node("strong", text(row.name, text(ports.knownProperty(row.property_id)?.name, "Saved property"))),
      );
      item.append(
        head,
        node(
          "p",
          text(row.address, text(ports.knownProperty(row.property_id)?.address, "Address unavailable")),
          "hint",
        ),
      );
      const identity = node("details", "", "stop-identity");
      identity.append(node("summary", "Property identity"), node("code", row.property_id));
      item.append(identity);
      const fields = node("div", "", "stop-fields");
      const extra = node("details", "", "stop-edit-details"),
        extraFields = node("div", "", "stop-fields");
      extra.append(node("summary", "Timing and details"), extraFields);
      const folded = row.stop_state !== "active";
      for (const [field, title, type] of [
        ["route_label", "Route label", "text"],
        ["stop_state", "Stop state", "select"],
        ["dwell_minutes", "Dwell minutes", "number"],
        ["buffer_minutes", "Buffer minutes", "number"],
        ["appointment_start", "Appointment start", "datetime-local"],
        ["appointment_end", "Appointment end", "datetime-local"],
        ["locked_appointment", "Fixed appointment", "checkbox"],
      ] as const) {
        const label = composerStopField(current, row, editable, field, title, type);
        (folded && field !== "stop_state" ? extraFields : fields).append(label);
      }
      item.append(fields);
      if (folded) {
        extra.append(identity);
        item.append(extra);
      }
      const controls = composerStopControls(item, row, editable, flexible, list);
      item.append(controls);
      list.append(item);
    });
    if (!current.rows.length) list.append(node("li", "Add properties from the selection cart."));
    stopDrag = mountDrag(list, { editable: () => Boolean(editableComposer()), move: moveComposerStop });
    renderComposerSummary();
    mountPanel({ tour: { ...tour, stops: current.rows }, request: ports.request });
  }

  function renderComposerChanges() {
    if (!editableComposer()) destroyDrag();
    const changes = $("#route-changes");
    changes.replaceChildren();
    for (const change of routeChanges()) changes.append(node("li", change));
    if (!changes.children.length) changes.append(node("li", "No changes from the accepted route."));
  }

  function renderComposerStatus(current: Composer) {
    const badge = $("#composer-badge");
    if (current.phase !== "ready") badge.textContent = current.phase;
    else if (current.dirty) badge.textContent = "Unsaved";
    else if (current.saved) badge.textContent = "Review draft";
    else badge.textContent = ports.getTour()?.route_version_state === "accepted" ? "Accepted" : "Draft";
    $("#composer-badge").dataset.phase = current.phase;
    $("#composer-state").textContent =
      current.saved && current.phase === "ready" && !digest(current.reviewDigest)
        ? "Route review digest unavailable. Reload after the Tour service is updated before accepting."
        : current.message ||
          (current.saved
            ? "Draft saved. Review all changes before accepting this route."
            : "Add cart properties, then set stop order and timing.");
  }

  function renderComposerSummary() {
    const current = getComposer();
    if (!current) return;
    const tour = ports.getTour();
    const navigationBusy = ports.isNavigationBusy();
    const hasPendingCreate = ports.hasPendingCreate();
    renderComposerChanges();
    renderComposerStatus(current);
    $<HTMLButtonElement>("#add-cart-stops").disabled = !editableComposer() || !ports.getSelectedIds().length;
    $<HTMLDetailsElement>("#route-endpoint-editor").hidden = !current.base;
    for (const control of doc.querySelectorAll<HTMLInputElement>("#route-endpoint-editor input"))
      control.disabled = !editableComposer();
    $<HTMLButtonElement>("#undo-route").hidden = !current.undo || !editableComposer();
    $<HTMLButtonElement>("#save-composer").disabled =
      !editableComposer() || !current.dirty || !current.rows.some((row) => row.stop_state === "active");
    $<HTMLButtonElement>("#reconcile-composer").hidden = current.phase !== "unknown";
    $<HTMLButtonElement>("#retry-composer").hidden = current.phase !== "reconciled";
    $<HTMLButtonElement>("#reload-composer").hidden =
      tour?.route_version_state === "draft" &&
      !["stale", "refused", "session-changed"].includes(current.phase) &&
      !(current.saved && !digest(current.reviewDigest));
    $<HTMLButtonElement>("#reload-composer").disabled =
      navigationBusy || current.busy || current.phase === "unknown" || current.phase === "reconciled";
    $<HTMLInputElement>("#route-reviewed").disabled =
      navigationBusy ||
      hasPendingCreate ||
      current.busy ||
      current.dirty ||
      current.phase !== "ready" ||
      !current.saved ||
      !digest(current.reviewDigest);
    $<HTMLButtonElement>("#accept-route").hidden = tour?.route_version_state !== "draft";
    $<HTMLButtonElement>("#accept-route").disabled =
      navigationBusy ||
      hasPendingCreate ||
      !current.saved ||
      current.dirty ||
      current.busy ||
      current.phase !== "ready" ||
      !$<HTMLInputElement>("#route-reviewed").checked ||
      !digest(current.reviewDigest);
  }

  function addCartStops() {
    const current = getComposer();
    if (!editableComposer() || !current) return;
    const added = ports
      .getSelectedIds()
      .filter((propertyId) => !current.rows.some((row) => row.property_id === propertyId));
    if (!added.length) {
      current.message = "All cart properties are already in this route.";
      renderComposerSummary();
      return;
    }
    if (current.rows.length + added.length > 100) {
      current.message = "A route supports up to 100 properties.";
      renderComposerSummary();
      return;
    }
    rememberEdit();
    for (const property_id of added) {
      const property = ports.knownProperty(property_id);
      current.rows.push({
        property_id,
        name: property?.name || null,
        address: property?.address || null,
        route_label: String(current.rows.length + 1),
        stop_state: "active",
        dwell_minutes: 30,
        buffer_minutes: 10,
        locked_appointment: false,
        appointment_start: null,
        appointment_end: null,
        access_coordinate_status: "unknown",
      });
    }
    renderComposer();
  }

  async function saveComposer() {
    const current = getComposer();
    if (!editableComposer() || !current?.dirty) return;
    current.busy = true;
    renderComposerSummary();
    try {
      const rows = validatedRouteRows(current);
      const tour = ports.getTour();
      const base = current.base,
        latest = tour?.routes?.[0];
      const plan: Plan = {
        kind: "save",
        tourId: current.tourId,
        routeId: base ? null : tour?.route_version_id,
        steps: [],
        index: 0,
      };
      if (base)
        plan.steps.push({
          path: "/api/tours/route-draft",
          body: {
            idempotency_key: ports.uuid(),
            tour_id: current.tourId,
            route_version: Number(latest?.route_version || tour?.route_version || 1) + 1,
            base_route_version_id: base.id,
            expected_route_version: base.route_version,
            start_point: ports.endpoint("start", "edit-"),
            end_point: ports.endpoint("end", "edit-"),
          },
          resultField: "route_version_id",
        });
      // eslint-disable-next-line no-restricted-syntax -- Route preparation visits the finite rows array 1 time and hashes each visible stop at most 1 time.
      for (const row of rows) {
        // Bind the candidate facts visible to the operator; unknown access remains unknown.
        const assertion =
          row.assertion_set_digest ||
          (await ports.sha256(
            JSON.stringify({
              property_id: row.property_id,
              candidate: ports.knownProperty(row.property_id) || { name: row.name, address: row.address },
            }),
          ));
        appendRouteStopSteps(plan, base, row, assertion, ports.uuid);
      }
      current.rows = rows;
      current.plan = plan;
      ports.persistPending();
      await runComposerPlan(current);
    } catch (error) {
      const message = prop(error, "message");
      if (message === "point_invalid") $<HTMLDetailsElement>("#route-endpoint-editor").open = true;
      current.message =
        message === "point_invalid"
          ? "Enter route endpoints with valid coordinates and location sources for this new version."
          : String(message);
    } finally {
      current.busy = false;
      if (getComposer() === current) renderComposer();
    }
  }

  function showComposerResult(current: Composer, plan: Plan, detail: Tour) {
    if (getComposer() === current) {
      ports.setTour(detail);
      if (plan.kind === "accept") {
        initComposer(detail);
        const reinitialized = getComposer();
        if (reinitialized) reinitialized.message = "Route accepted. Later edits create a new version.";
      } else {
        current.routeId = detail.route_version_id;
        current.prior = Number(detail.accepted_route_version || 0);
        current.snapshot = routeSnapshot(detail);
        current.reviewDigest = detail.routes?.[0]?.acceptance_digest || "";
        current.rows = routeRows(detail);
      }
      $<HTMLInputElement>("#route-reviewed").checked = false;
      ports.renderTour();
    }
  }

  async function runComposerPlan(current: Composer) {
    const plan = current.plan;
    if (!plan) return;
    try {
      // eslint-disable-next-line no-restricted-syntax -- Save advances plan.index once per successful step and will stop at plan.steps.length; failures return to explicit retry.
      for (; plan.index < plan.steps.length; plan.index++) {
        const step = plan.steps[plan.index];
        if (!step) break;
        bindComposerStep(plan, step);
        current.message = `Saving draft · ${plan.index + 1} of ${plan.steps.length}`;
        if (getComposer() === current) renderComposerSummary();
        ports.persistPending();
        const data = await ports.post(step.path, step.body, current.sessionBinding);
        recordComposerStep(plan, step, data, ports.routeEndpoints);
      }
      const detail = await ports.composerDetail(plan.tourId);
      verifyComposerResult(plan, detail);
      current.plan = null;
      current.phase = "ready";
      current.dirty = false;
      current.saved = plan.kind !== "accept";
      current.undo = null;
      ports.persistPending();
      current.message =
        plan.kind === "accept"
          ? "Route accepted. Later edits create a new version."
          : "Draft saved. Review every changed order and exclusion, then accept the route.";
      showComposerResult(current, plan, detail);
    } catch (error) {
      if (current.sessionBinding !== ports.getSessionBinding()) {
        current.plan = null;
        current.phase = "session-changed";
        return;
      }
      current.phase = prop(error, "writeRefusal") ? (prop(error, "status") === 409 ? "stale" : "refused") : "unknown";
      current.message =
        current.phase === "stale"
          ? "Saved route changed. This write was refused; your draft remains. Reload the saved route before editing again."
          : current.phase === "refused"
            ? "Write refused. Your draft remains. Reload the saved route to review the current version."
            : "Outcome unknown. Some writes may have landed. Reconcile before retrying; the same request keys are retained.";
      ports.persistPending();
    }
  }

  async function acceptComposer() {
    const current = getComposer();
    if (
      !current ||
      ports.isNavigationBusy() ||
      ports.hasPendingCreate() ||
      !current.saved ||
      current.dirty ||
      current.busy ||
      current.phase !== "ready" ||
      !$<HTMLInputElement>("#route-reviewed").checked ||
      !digest(current.reviewDigest)
    )
      return;
    current.busy = true;
    renderComposerSummary();
    const prior = current.prior,
      routeId = current.routeId;
    // Bind the displayed stop set; a fresh read at Accept could include unreviewed changes.
    current.plan = {
      kind: "accept",
      tourId: current.tourId,
      routeId,
      index: 0,
      steps: [
        {
          path: "/api/tours/route-accept",
          resultField: "route_version_acceptance_id",
          body: {
            route_version_id: routeId,
            expected_prior_route_version: prior,
            acceptance_digest: current.reviewDigest,
            idempotency_key: ports.uuid(),
          },
        },
      ],
    };
    ports.persistPending();
    await runComposerPlan(current);
    current.busy = false;
    if (getComposer() === current) renderComposer();
  }

  return {
    initComposer,
    routeChanges,
    editableComposer,
    endpointValues,
    rememberEdit,
    moveComposerStop,
    renderComposer,
    renderComposerSummary,
    addCartStops,
    saveComposer,
    runComposerPlan,
    acceptComposer,
    destroyDrag,
    isDragActive: () => Boolean(stopDrag?.active()),
  };
}
