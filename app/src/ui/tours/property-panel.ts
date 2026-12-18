import { type DomChild, domChildren, domElements } from "../../../js/navigation.js";

type Elements = ReturnType<typeof domElements>;
type Make = Elements["el"];
export type FactView = ReturnType<typeof propertyPanelView>[number];
type PanelStop = { property_id: string; name?: unknown; address?: unknown };
type PanelState = { key: string | null; current: unknown; loading: boolean; token?: object | null };
const field = (value: unknown, key: string): unknown =>
  value !== null && typeof value === "object" ? Reflect.get(value, key) : undefined;
const isElement = (value: EventTarget | null): value is Element => value !== null && "closest" in value;

const FIELD_LABELS: ReadonlyArray<readonly [string, string]> = Object.freeze([
  ["county", "County"],
  ["municipality", "Municipality"],
  ["special_authority", "Special authority"],
  ["parcel", "Parcel"],
  ["site_address", "Site address"],
  ["building", "Building"],
]);
const COVERAGE_REASONS: Readonly<Record<string, string>> = Object.freeze({
  no_authorized_evidence: "No authorized evidence",
  authoritative_coverage_missing: "Authoritative coverage missing",
  evidence_conflict: "Evidence conflicts require review",
});
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const panelStates = new WeakMap<HTMLElement, PanelState>();

function shortDate(value: unknown) {
  const date = Date.parse(String(value));
  return Number.isFinite(date) ? new Date(date).toISOString().slice(0, 10) : "Unknown";
}
function timestamp(value: unknown) {
  const date = Date.parse(String(value));
  return Number.isFinite(date) ? new Date(date).toISOString() : "Unknown";
}
function localDate(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
function sourceLink(el: Make, locator: unknown) {
  if (typeof locator !== "string") return "Unknown";
  try {
    const url = new URL(locator);
    if (url.protocol !== "https:") return String(locator ?? "");
    return el("a", { href: url.href ?? "", target: "_blank", rel: "noopener noreferrer" }, "Details");
  } catch {
    return String(locator ?? "");
  }
}
function stateLabel(status: string) {
  if (status === "reviewed") return "Reviewed";
  if (status === "conflicted") return "Conflicting evidence";
  if (status === "unavailable") return "Coverage unavailable";
  return "Unknown";
}
function coverageReason(reason: unknown) {
  return (
    (typeof reason === "string" && Object.hasOwn(COVERAGE_REASONS, reason) && COVERAGE_REASONS[reason]) ||
    "Reason not recorded"
  );
}
function diagramValue(value: string) {
  return value.length > 25 ? `${value.slice(0, 24)}…` : value;
}
function humanToken(value: unknown) {
  return typeof value === "string" ? value.replaceAll("_", " ") : "Unknown";
}
export function propertyPanelView(evidence: unknown) {
  const evidenceFacts = field(evidence, "facts");
  const facts =
    field(evidence, "schema") === "tour-property-evidence.v1" && evidenceFacts && typeof evidenceFacts === "object"
      ? evidenceFacts
      : {};
  return FIELD_LABELS.map(([name, label]) => {
    const fact = field(facts, name);
    const raw = fact && typeof fact === "object" ? fact : {};
    const get = (key: string) => field(raw, key);
    const rawStatus = get("status");
    const status =
      rawStatus === "reviewed" || rawStatus === "conflicted" || rawStatus === "unavailable" || rawStatus === "unknown"
        ? rawStatus
        : "unknown";
    const reason = get("reason"),
      value = get("value"),
      conflicts = get("conflicts");
    const conflictList: unknown[] = Array.isArray(conflicts) ? conflicts : [];
    return {
      field: name,
      label,
      status,
      state_label: stateLabel(status),
      reason: typeof reason === "string" ? reason : null,
      value: status === "reviewed" && typeof value === "string" && value.trim() ? value : "Unknown",
      as_of: get("as_of") || null,
      effective_from: get("effective_from") || null,
      effective_to: get("effective_to") || null,
      geometry_precision: get("geometry_precision") || "unknown",
      geometry_method: get("geometry_method") || null,
      source_crs: get("source_crs") || null,
      review_state: get("review_state") || "unknown",
      source: get("source") || null,
      determination_status: "context_only",
      conflicts: conflictList,
    };
  });
}
function provenance(el: Make, item: unknown) {
  const source = field(item, "source");
  return el(
    "dl",
    { class: "property-provenance" },
    "\n    ",
    el("div", null, el("dt", null, "Reference"), el("dd", null, sourceLink(el, field(source, "locator")))),
    "\n    ",
    el(
      "div",
      null,
      el("dt", null, "Evidence class"),
      el("dd", null, String(humanToken(field(source, "evidence_class")))),
    ),
    "\n    ",
    el("div", null, el("dt", null, "Retrieved"), el("dd", null, String(timestamp(field(source, "retrieved_at"))))),
    "\n    ",
    el("div", null, el("dt", null, "As of"), el("dd", null, String(timestamp(field(item, "as_of"))))),
    "\n    ",
    el(
      "div",
      null,
      el("dt", null, "Effective"),
      el(
        "dd",
        null,
        String(timestamp(field(item, "effective_from"))),
        field(item, "effective_to") ? ` to ${timestamp(field(item, "effective_to"))}` : " onward",
      ),
    ),
    "\n    ",
    el(
      "div",
      null,
      el("dt", null, "Geometry precision"),
      el("dd", null, String(humanToken(field(item, "geometry_precision")))),
    ),
    "\n    ",
    el(
      "div",
      null,
      el("dt", null, "Geometry method"),
      el("dd", null, String(humanToken(field(item, "geometry_method")))),
    ),
    "\n    ",
    el(
      "div",
      null,
      el("dt", null, "Coordinate system"),
      el("dd", null, String(field(item, "source_crs") || "Unknown")),
    ),
    "\n    ",
    el("div", null, el("dt", null, "Review"), el("dd", null, String(field(item, "review_state") ?? ""))),
    "\n    ",
    el("div", null, el("dt", null, "Determination"), el("dd", null, "Context only")),
    "\n  ",
  );
}
export function propertyFactDetail(document: Document, item: FactView): DomChild[] {
  const { el } = domElements(document);
  const conflict = item.conflicts.length
    ? el(
        "div",
        { class: "property-conflicts" },
        el("b", null, "Conflicting details"),
        item.conflicts.map((candidate) =>
          el(
            "section",
            null,
            el("h4", null, String(field(candidate, "value") || "Unknown")),
            provenance(el, candidate),
          ),
        ),
      )
    : "";
  return [item.status !== "reviewed" ? el("p", null, coverageReason(item.reason)) : "", provenance(el, item), conflict];
}
function diagram(svg: Elements["svg"], items: FactView[]) {
  const x = [20, 275, 530, 20, 275, 530];
  const y = [20, 20, 20, 126, 126, 126];
  const lines: [number, number][] = [
    [0, 1],
    [1, 2],
    [0, 3],
    [1, 4],
    [2, 5],
    [3, 4],
    [4, 5],
  ];
  return svg(
    "svg",
    {
      class: "property-layer-diagram",
      viewBox: "0 0 790 235",
      role: "img",
      "aria-label": "Jurisdiction and site evidence layers",
    },
    "\n    ",
    svg("title", null, "Jurisdiction and site evidence layers"),
    "\n    ",
    lines.map(([a, b]) =>
      svg("path", {
        class: "property-flow",
        d: `M ${(x[a] ?? 0) + 220} ${(y[a] ?? 0) + 36} L ${(x[b] ?? 0) + 20} ${(y[b] ?? 0) + 36}`,
      }),
    ),
    "\n    ",
    items.map((item, index) =>
      svg(
        "g",
        {
          class: `property-layer-node ${item.status}`,
          "data-layer": item.field,
          transform: `translate(${x[index]} ${y[index]})`,
        },
        "\n      ",
        svg("rect", { width: "230", height: "74", rx: "14" }),
        svg("circle", { cx: "22", cy: "22", r: "6" }),
        "\n      ",
        svg("text", { x: "37", y: "27", class: "node-label" }, item.label),
        "\n      ",
        svg("text", { x: "18", y: "56", class: "node-value" }, diagramValue(item.value)),
        "\n    ",
      ),
    ),
    "\n  ",
  );
}
export function renderPropertyPanel(document: Document, evidence: unknown): DomChild {
  const { el, svg } = domElements(document);
  const items = propertyPanelView(evidence);
  if (!items.some((item) => item.status === "reviewed" || item.status === "conflicted"))
    return [
      el(
        "p",
        { class: "hint" },
        "Property evidence is unavailable. No reviewed jurisdiction or site facts are recorded for this property and date.",
      ),
      "\n    ",
      el(
        "details",
        null,
        el("summary", null, "Field coverage"),
        el(
          "ul",
          null,
          items.map((item) => el("li", null, item.label, " · ", item.state_label, " · ", coverageReason(item.reason))),
        ),
      ),
    ];
  return el(
    "div",
    { class: "property-panel-body" },
    "\n    ",
    diagram(svg, items),
    "\n    ",
    el(
      "div",
      { class: "property-fact-grid" },
      items.map((item) =>
        el(
          "button",
          {
            type: "button",
            class: `property-fact ${item.status}`,
            "data-evidence-field": item.field,
            "aria-haspopup": "dialog",
          },
          "\n      ",
          el("span", { class: "property-fact-title" }, item.label, " ", el("span", null, item.state_label)),
          "\n      ",
          el("strong", null, item.value),
          "\n      ",
          el("small", null, shortDate(item.as_of), " · ", humanToken(item.geometry_precision)),
          "\n      ",
          field(item.source, "locator") ? el("small", null, String(field(item.source, "locator") ?? "")) : "",
          "\n      ",
          item.conflicts.length
            ? el(
                "small",
                null,
                item.conflicts.map((candidate) => String(field(candidate, "value") || "Unknown")).join(" · "),
              )
            : "",
          "\n    ",
        ),
      ),
    ),
    "\n    ",
    el(
      "p",
      { class: "property-context-note" },
      el("b", null, "Context only."),
      " Jurisdiction and parcel evidence is analytical context. Verify the governing authority before a legal or regulatory decision.",
    ),
    "\n  ",
  );
}

export function mountPropertyPanel({
  tour,
  request,
  document = globalThis.document,
}: {
  tour: { stops?: readonly PanelStop[] } | null | undefined;
  request: (path: string) => Promise<unknown>;
  document?: Document;
}) {
  const found = document.getElementById("property-evidence");
  if (!found) return;
  const root = found;
  const { el } = domElements(document);
  const view = document.defaultView;
  if (!view) throw new TypeError("Property evidence needs a window");
  const ViewDate = view.Date;
  const state = panelStates.get(root) || { key: null, current: null, loading: false };
  panelStates.set(root, state);
  const tourStops = Array.isArray(tour?.stops) ? tour.stops : [];
  const properties = [
    ...new Map(
      tourStops.filter((stop) => ID.test(stop?.property_id || "")).map((stop) => [stop.property_id, stop]),
    ).values(),
  ];
  const control = <E extends HTMLElement = HTMLInputElement>(selector: string) => {
    const element = root.querySelector<E>(selector);
    if (!element) throw new TypeError(`Missing property evidence control ${selector}`);
    return element;
  };
  const prior = root.querySelector<HTMLSelectElement>("#property-evidence-select")?.value;
  const priorDate = root.querySelector<HTMLInputElement>("#property-evidence-date")?.value;
  const priorTime = root.querySelector<HTMLInputElement>("#property-evidence-time")?.value;
  const selected = properties.find((stop) => stop.property_id === prior) || properties[0];
  root.replaceChildren(
    ...domChildren([
      el(
        "div",
        { class: "property-panel-head" },
        el("div", null, el("p", { class: "eyebrow" }, "Site intelligence"), el("h3", null, "Property evidence")),
        "\n    ",
        el(
          "label",
          { for: "property-evidence-select" },
          "Property ",
          el(
            "select",
            { id: "property-evidence-select" },
            properties.map((stop) =>
              el(
                "option",
                { value: stop.property_id ?? "" },
                String((stop.name || stop.address || stop.property_id) ?? ""),
              ),
            ),
          ),
        ),
        "\n    ",
        el(
          "label",
          { for: "property-evidence-date" },
          "As of ",
          el("input", {
            id: "property-evidence-date",
            type: "date",
            "aria-describedby": "property-evidence-time-help",
            value: priorDate ?? localDate(new ViewDate()),
          }),
        ),
        "\n    ",
        el(
          "label",
          { for: "property-evidence-time" },
          "Time (UTC, optional) ",
          el("input", {
            id: "property-evidence-time",
            type: "time",
            step: "1",
            "aria-describedby": "property-evidence-time-help",
            value: priorTime ?? "",
          }),
        ),
      ),
      "\n    ",
      el(
        "p",
        { id: "property-evidence-time-help", class: "hint" },
        "A time uses the selected date in UTC. Leave time blank for now on today's date or the end of another date in UTC.",
      ),
      "\n    ",
      el(
        "div",
        { id: "property-evidence-content", "aria-live": "polite" },
        properties.length ? "Loading evidence…" : "No property is selected.",
      ),
      "\n    ",
      el(
        "dialog",
        { id: "property-evidence-dialog", class: "property-evidence-dialog" },
        el("button", { type: "button", class: "property-dialog-close", "aria-label": "Close" }, "×"),
        el("div", { class: "property-dialog-content" }),
      ),
    ]),
  );
  if (!selected) {
    state.key = null;
    state.current = null;
    state.loading = false;
    return;
  }
  const select = control<HTMLSelectElement>("#property-evidence-select");
  select.value = selected.property_id;
  function renderCurrent() {
    const content = control<HTMLElement>("#property-evidence-content");
    if (state.current) content.replaceChildren(...domChildren(renderPropertyPanel(root.ownerDocument, state.current)));
    else if (state.loading) content.textContent = "Loading evidence…";
    else {
      const message = root.ownerDocument.createElement("p");
      message.textContent = "Property evidence is temporarily unavailable.";
      const retry = root.ownerDocument.createElement("button");
      retry.type = "button";
      retry.dataset.propertyRetry = "";
      retry.textContent = "Retry";
      content.replaceChildren(message, retry);
    }
  }
  async function load() {
    const propertyId = select.value;
    const selectedDate = control("#property-evidence-date").value;
    const selectedTime = control("#property-evidence-time").value;
    if (!selectedDate) {
      state.token = null;
      state.key = null;
      state.current = null;
      state.loading = false;
      control<HTMLElement>("#property-evidence-content").textContent =
        "Choose an as-of date to view property evidence.";
      return;
    }
    const key = `${propertyId}:${selectedDate}:${selectedTime}`;
    if (state.key === key && (state.current || state.loading)) {
      renderCurrent();
      return;
    }
    const token = {};
    state.token = token;
    state.key = key;
    state.current = null;
    state.loading = true;
    const now = new ViewDate();
    const asOf = selectedTime
      ? new ViewDate(`${selectedDate}T${selectedTime}Z`).toISOString()
      : selectedDate === localDate(now)
        ? now.toISOString()
        : new ViewDate(`${selectedDate}T23:59:59.999Z`).toISOString();
    renderCurrent();
    try {
      const data = await request(
        `/api/tours/property-evidence/v1?property_id=${encodeURIComponent(propertyId)}&as_of=${encodeURIComponent(asOf)}`,
      );
      if (state.token !== token || state.key !== key) return;
      state.current = data;
      state.loading = false;
      renderCurrent();
    } catch {
      if (state.token === token && state.key === key) {
        state.current = null;
        state.loading = false;
        renderCurrent();
      }
    }
  }
  select.addEventListener("change", () => void load());
  control("#property-evidence-date").addEventListener("change", () => void load());
  control("#property-evidence-time").addEventListener("change", () => void load());
  root.onclick = (event) => {
    const target = event.target;
    if (!isElement(target)) return;
    const dialog = root.querySelector("dialog");
    if (target.closest("[data-property-retry]")) {
      void load();
      return;
    }
    if (target.closest(".property-dialog-close")) {
      dialog?.close();
      return;
    }
    const button = target.closest<HTMLElement>("[data-evidence-field]");
    if (!button || !state.current || !dialog) return;
    const item = propertyPanelView(state.current).find((fact) => fact.field === button.dataset.evidenceField);
    if (!item) return;
    dialog
      .querySelector(".property-dialog-content")
      ?.replaceChildren(
        ...domChildren([
          el("p", { class: "eyebrow" }, item.state_label),
          el("h3", null, item.label),
          el("strong", null, item.value),
          propertyFactDetail(root.ownerDocument, item),
        ]),
      );
    dialog.showModal();
  };
  void load();
}
