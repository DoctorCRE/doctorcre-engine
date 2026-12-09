import { domChildren, domElements } from "../js/navigation.js";

const FIELD_LABELS = Object.freeze([
  ["county", "County"], ["municipality", "Municipality"], ["special_authority", "Special authority"],
  ["parcel", "Parcel"], ["site_address", "Site address"], ["building", "Building"],
]);
const COVERAGE_REASONS = Object.freeze({
  no_authorized_evidence: "No authorized evidence",
  authoritative_coverage_missing: "Authoritative coverage missing",
  evidence_conflict: "Evidence conflicts require review",
});
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const panelStates = new WeakMap();

function shortDate(value) {
  const date = Date.parse(value);
  return Number.isFinite(date) ? new Date(date).toISOString().slice(0, 10) : "Unknown";
}
function timestamp(value) {
  const date = Date.parse(value);
  return Number.isFinite(date) ? new Date(date).toISOString() : "Unknown";
}
function localDate(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
function sourceLink(el, locator) {
  if (typeof locator !== "string") return "Unknown";
  try {
    const url = new URL(locator);
    if (url.protocol !== "https:") return String(locator ?? "");
    return el("a", { href: url.href ?? "", target: "_blank", rel: "noopener noreferrer" }, "Details");
  } catch {
    return String(locator ?? "");
  }
}
function stateLabel(status) {
  if (status === "reviewed") return "Reviewed";
  if (status === "conflicted") return "Conflicting evidence";
  if (status === "unavailable") return "Coverage unavailable";
  return "Unknown";
}
function coverageReason(reason) {
  return typeof reason === "string" && Object.hasOwn(COVERAGE_REASONS, reason) ? COVERAGE_REASONS[reason] : "Reason not recorded";
}
function diagramValue(value) {
  return value.length > 25 ? `${value.slice(0, 24)}…` : value;
}
function humanToken(value) {
  return typeof value === "string" ? value.replaceAll("_", " ") : "Unknown";
}
export function propertyPanelView(evidence) {
  const facts = evidence?.schema === "tour-property-evidence.v1" && evidence.facts && typeof evidence.facts === "object" ? evidence.facts : {};
  return FIELD_LABELS.map(([field, label]) => {
    const raw = facts[field] && typeof facts[field] === "object" ? facts[field] : {};
    const status = ["reviewed", "conflicted", "unavailable", "unknown"].includes(raw.status) ? raw.status : "unknown";
    return { field, label, status, state_label: stateLabel(status), reason: typeof raw.reason === "string" ? raw.reason : null,
      value: status === "reviewed" && typeof raw.value === "string" && raw.value.trim() ? raw.value : "Unknown",
      as_of: raw.as_of || null, effective_from: raw.effective_from || null, effective_to: raw.effective_to || null,
      geometry_precision: raw.geometry_precision || "unknown", geometry_method: raw.geometry_method || null,
      source_crs: raw.source_crs || null, review_state: raw.review_state || "unknown",
      source: raw.source || null, determination_status: "context_only",
      conflicts: Array.isArray(raw.conflicts) ? raw.conflicts : [] };
  });
}
function provenance(el, item) {
  return el("dl", { class: "property-provenance" },
    "\n    ", el("div", null, el("dt", null, "Reference"), el("dd", null, sourceLink(el, item.source?.locator))),
    "\n    ", el("div", null,
      el("dt", null, "Evidence class"),
      el("dd", null, String(humanToken(item.source?.evidence_class) ?? "")),
    ),
    "\n    ", el("div", null,
      el("dt", null, "Retrieved"),
      el("dd", null, String(timestamp(item.source?.retrieved_at) ?? "")),
    ),
    "\n    ", el("div", null, el("dt", null, "As of"), el("dd", null, String(timestamp(item.as_of) ?? ""))),
    "\n    ", el("div", null,
      el("dt", null, "Effective"),
      el("dd", null,
        String(timestamp(item.effective_from) ?? ""),
        item.effective_to ? ` to ${timestamp(item.effective_to) ?? ""}` : " onward",
      ),
    ),
    "\n    ", el("div", null,
      el("dt", null, "Geometry precision"),
      el("dd", null, String(humanToken(item.geometry_precision) ?? "")),
    ),
    "\n    ", el("div", null,
      el("dt", null, "Geometry method"),
      el("dd", null, String(humanToken(item.geometry_method) ?? "")),
    ),
    "\n    ", el("div", null,
      el("dt", null, "Coordinate system"),
      el("dd", null, String((item.source_crs || "Unknown") ?? "")),
    ),
    "\n    ", el("div", null, el("dt", null, "Review"), el("dd", null, String(item.review_state ?? ""))),
    "\n    ", el("div", null, el("dt", null, "Determination"), el("dd", null, "Context only")),
    "\n  ",
  );
}
export function propertyFactDetail(document, item) {
  const { el } = domElements(document);
  const conflict = item.conflicts.length
    ? el("div", { class: "property-conflicts" },
        el("b", null, "Conflicting details"),
        item.conflicts.map((candidate) =>
          el("section", null,
            el("h4", null, String((candidate.value || "Unknown") ?? "")),
            provenance(el, candidate),
          ),
        ),
      )
    : "";
  return [
    item.status !== "reviewed" ? el("p", null, String(coverageReason(item.reason) ?? "")) : "",
    provenance(el, item),
    conflict,
  ];
}
function diagram(svg, items) {
  const x = [20, 275, 530, 20, 275, 530];
  const y = [20, 20, 20, 126, 126, 126];
  const lines = [
    [0, 1],
    [1, 2],
    [0, 3],
    [1, 4],
    [2, 5],
    [3, 4],
    [4, 5],
  ];
  return svg("svg", {
      class: "property-layer-diagram",
      viewBox: "0 0 790 235",
      role: "img",
      "aria-label": "Jurisdiction and site evidence layers",
    },
    "\n    ", svg("title", null, "Jurisdiction and site evidence layers"),
    "\n    ",
    lines.map(([a, b]) =>
      svg("path", { class: "property-flow", d: `M ${x[a] + 220} ${y[a] + 36} L ${x[b] + 20} ${y[b] + 36}` }),
    ),
    "\n    ",
    items.map((item, index) =>
      svg("g", {
          class: `property-layer-node ${item.status ?? ""}`,
          "data-layer": item.field ?? "",
          transform: `translate(${x[index]} ${y[index]})`,
        },
        "\n      ", svg("rect", { width: "230", height: "74", rx: "14" }),
        svg("circle", { cx: "22", cy: "22", r: "6" }),
        "\n      ", svg("text", { x: "37", y: "27", class: "node-label" }, item.label),
        "\n      ", svg("text", { x: "18", y: "56", class: "node-value" }, diagramValue(item.value)),
        "\n    ",
      ),
    ),
    "\n  ",
  );
}
export function renderPropertyPanel(document, evidence) {
  const { el, svg } = domElements(document);
  const items = propertyPanelView(evidence);
  if (!items.some((item) => item.status === "reviewed" || item.status === "conflicted"))
    return [
      el("p", { class: "hint" },
        "Property evidence is unavailable. No reviewed jurisdiction or site facts are recorded for this property and date.",
      ),
      "\n    ", el("details", null,
        el("summary", null, "Field coverage"),
        el("ul", null,
          items.map((item) =>
            el("li", null,
              String(item.label ?? ""),
              " · ",
              String(item.state_label ?? ""),
              " · ",
              String(coverageReason(item.reason) ?? ""),
            ),
          ),
        ),
      ),
    ];
  return el("div", { class: "property-panel-body" },
    "\n    ",
    diagram(svg, items),
    "\n    ", el("div", { class: "property-fact-grid" },
      items.map((item) =>
        el("button", {
            type: "button",
            class: `property-fact ${item.status ?? ""}`,
            "data-evidence-field": item.field ?? "",
            "aria-haspopup": "dialog",
          },
          "\n      ", el("span", { class: "property-fact-title" },
            String(item.label ?? ""),
            " ",
            el("span", null, String(item.state_label ?? "")),
          ),
          "\n      ", el("strong", null, String(item.value ?? "")),
          "\n      ", el("small", null,
            String(shortDate(item.as_of) ?? ""),
            " · ",
            String(humanToken(item.geometry_precision) ?? ""),
          ),
          "\n      ",
          item.source?.locator ? el("small", null, String(item.source.locator ?? "")) : "",
          "\n      ",
          item.conflicts.length
            ? el("small", null,
                item.conflicts.map((candidate) => String((candidate.value || "Unknown") ?? "")).join(" · "),
              )
            : "",
          "\n    ",
        ),
      ),
    ),
    "\n    ", el("p", { class: "property-context-note" },
      el("b", null, "Context only."),
      " Jurisdiction and parcel evidence is analytical context. Verify the governing authority before a legal or regulatory decision.",
    ),
    "\n  ",
  );
}

export function mountPropertyPanel({ tour, request, document = globalThis.document }) {
  const root = document.getElementById("property-evidence");
  if (!root) return;
  const { el } = domElements(document);
  const Date = document.defaultView.Date;
  const state = panelStates.get(root) || { key: null, current: null, loading: false };
  panelStates.set(root, state);
  const tourStops = Array.isArray(tour?.stops) ? tour.stops : [];
  const properties = [...new Map(tourStops.filter(stop => ID.test(stop?.property_id || ""))
    .map(stop => [stop.property_id, stop])).values()];
  const prior = root.querySelector("#property-evidence-select")?.value;
  const priorDate = root.querySelector("#property-evidence-date")?.value;
  const priorTime = root.querySelector("#property-evidence-time")?.value;
  const selected = properties.find(stop => stop.property_id === prior) || properties[0];
  root.replaceChildren(
    ...domChildren([
      el("div", { class: "property-panel-head" },
        el("div", null, el("p", { class: "eyebrow" }, "Site intelligence"), el("h3", null, "Property evidence")),
        "\n    ", el("label", { for: "property-evidence-select" },
          "Property ",
          el("select", { id: "property-evidence-select" },
            properties.map((stop) =>
              el("option", { value: stop.property_id ?? "" },
                String((stop.name || stop.address || stop.property_id) ?? ""),
              ),
            ),
          ),
        ),
        "\n    ", el("label", { for: "property-evidence-date" },
          "As of ",
          el("input", {
            id: "property-evidence-date",
            type: "date",
            "aria-describedby": "property-evidence-time-help",
            value: priorDate ?? localDate(new Date()) ?? "",
          }),
        ),
        "\n    ", el("label", { for: "property-evidence-time" },
          "Time (UTC, optional) ",
          el("input", {
            id: "property-evidence-time",
            type: "time",
            step: "1",
            "aria-describedby": "property-evidence-time-help",
            value: priorTime ?? "" ?? "",
          }),
        ),
      ),
      "\n    ", el("p", { id: "property-evidence-time-help", class: "hint" },
        "A time uses the selected date in UTC. Leave time blank for now on today's date or the end of another date in UTC.",
      ),
      "\n    ", el("div", { id: "property-evidence-content", "aria-live": "polite" },
        properties.length ? "Loading evidence…" : "No property is selected.",
      ),
      "\n    ", el("dialog", { id: "property-evidence-dialog", class: "property-evidence-dialog" },
        el("button", { type: "button", class: "property-dialog-close", "aria-label": "Close" }, "×"),
        el("div", { class: "property-dialog-content" }),
      ),
    ]),
  );
  if (!selected) { state.key = null; state.current = null; state.loading = false; return; }
  const select = root.querySelector("#property-evidence-select");
  select.value = selected.property_id;
  function renderCurrent() {
    const content = root.querySelector("#property-evidence-content");
    if (state.current) content.replaceChildren(...domChildren(renderPropertyPanel(root.ownerDocument, state.current)));
    else if (state.loading) content.textContent = "Loading evidence…";
    else {
      const message = root.ownerDocument.createElement("p"); message.textContent = "Property evidence is temporarily unavailable.";
      const retry = root.ownerDocument.createElement("button"); retry.type = "button"; retry.dataset.propertyRetry = ""; retry.textContent = "Retry";
      content.replaceChildren(message, retry);
    }
  }
  async function load() {
    const propertyId = select.value;
    const selectedDate = root.querySelector("#property-evidence-date").value;
    const selectedTime = root.querySelector("#property-evidence-time").value;
    if (!selectedDate) {
      state.token = null;
      state.key = null;
      state.current = null;
      state.loading = false;
      root.querySelector("#property-evidence-content").textContent = "Choose an as-of date to view property evidence.";
      return;
    }
    const key = `${propertyId}:${selectedDate}:${selectedTime}`;
    if (state.key === key && (state.current || state.loading)) { renderCurrent(); return; }
    const token = {};
    state.token = token;
    state.key = key;
    state.current = null;
    state.loading = true;
    const now = new Date();
    const asOf = selectedTime ? new Date(`${selectedDate}T${selectedTime}Z`).toISOString()
      : selectedDate === localDate(now) ? now.toISOString() : new Date(`${selectedDate}T23:59:59.999Z`).toISOString();
    renderCurrent();
    try {
      const data = await request(`/api/tours/property-evidence/v1?property_id=${encodeURIComponent(propertyId)}&as_of=${encodeURIComponent(asOf)}`);
      if (state.token !== token || state.key !== key) return;
      state.current = data;
      state.loading = false;
      renderCurrent();
    } catch {
      if (state.token === token && state.key === key) { state.current = null; state.loading = false; renderCurrent(); }
    }
  }
  select.addEventListener("change", () => void load());
  root.querySelector("#property-evidence-date").addEventListener("change", () => void load());
  root.querySelector("#property-evidence-time").addEventListener("change", () => void load());
  root.onclick = event => {
    if (event.target.closest("[data-property-retry]")) { void load(); return; }
    if (event.target.closest(".property-dialog-close")) { root.querySelector("dialog").close(); return; }
    const button = event.target.closest("[data-evidence-field]");
    if (!button || !state.current) return;
    const item = propertyPanelView(state.current).find(fact => fact.field === button.dataset.evidenceField);
    if (!item) return;
    const dialog = root.querySelector("dialog");
    dialog
      .querySelector(".property-dialog-content")
      .replaceChildren(
        ...domChildren([
          el("p", { class: "eyebrow" }, String(item.state_label ?? "")),
          el("h3", null, String(item.label ?? "")),
          el("strong", null, String(item.value ?? "")),
          propertyFactDetail(root.ownerDocument, item),
        ]),
      );
    dialog.showModal();
  };
  void load();
}
