import { createPageBudget } from "../js/read-budget.ts";
import type { Tour } from "./composer.ts";

type Data = Record<string, unknown>;
type Candidate = {
  property_id: string;
  name?: unknown;
  address?: unknown;
  county?: unknown;
  property_type?: unknown;
  size?: { value?: unknown; unit?: unknown } | null;
  availability?: unknown;
  source_label?: unknown;
  fact_as_of?: unknown;
  rights_status?: unknown;
  coordinate_precision?: unknown;
  entrance_verified?: unknown;
  caveat?: unknown;
};
type Search = { items?: unknown; cursor?: unknown; has_more?: unknown };
type Cart = {
  tour_id: string;
  property_ids: string[];
  selection_version?: number;
  selection_version_id?: string | null;
};
type PendingSelection = {
  idempotency_key: string;
  tour_id: string;
  base_selection_version_id: string | null;
  expected_selection_version: number;
  property_ids: string[];
  selection_digest: string | null;
};

type SearchCartState = {
  searchItems: Candidate[];
  knownProperties: Map<string, Candidate>;
  searchCursor: string | null;
  searchKey: string | null;
  searchCompleted: boolean;
  searchSeq: number;
  hydrationSeq: number;
  cart: Cart | null;
  selectedIds: string[];
  selectionDirty: boolean;
  pendingSelection: PendingSelection | null;
  selectionSave: Promise<void> | null;
  undoSelectionIds: string[] | null;
};

export function createSearchCartState(): SearchCartState {
  return {
    searchItems: [],
    knownProperties: new Map(),
    searchCursor: null,
    searchKey: null,
    searchCompleted: false,
    searchSeq: 0,
    hydrationSeq: 0,
    cart: null,
    selectedIds: [],
    selectionDirty: false,
    pendingSelection: null,
    selectionSave: null,
    undoSelectionIds: null,
  };
}

type SearchCartPorts = {
  readonly document: Document;
  readonly state: SearchCartState & { readonly tour: Pick<Tour, "id" | "name"> | null };
  readonly request: <T>(path: string) => Promise<T>;
  readonly post: <T>(path: string, body: unknown) => Promise<T>;
  readonly sha256: (value: string) => Promise<string>;
  readonly uuid: () => string;
  readonly reportTourReadFailure: (operation: string, error: unknown) => void;
  readonly renderComposerSummary: () => void;
};

const prop = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
const text = (value: unknown, fallback = "") => (typeof value === "string" && value ? value : fallback);
const id = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

export function createTourSearchCart({
  document,
  state,
  request,
  post,
  sha256,
  uuid,
  reportTourReadFailure,
  renderComposerSummary,
}: SearchCartPorts) {
  const $ = <E extends HTMLElement = HTMLElement>(selector: string) => {
    const element = document.querySelector<E>(selector);
    if (!element) throw new TypeError(`Missing Tour element ${selector}`);
    return element;
  };
  const countyNames = ["Escambia", "Santa Rosa", "Okaloosa", "Walton", "Bay"];
  function displayDate(value: unknown) {
    const time = Date.parse(String(value));
    return Number.isFinite(time)
      ? new Date(time).toLocaleDateString(undefined, {
          year: "numeric",
          month: "short",
          day: "numeric",
          timeZone: "UTC",
        })
      : "unknown";
  }
  function searchFilters(cursor: string | null = null) {
    const size = (selector: string) => {
      const raw = $<HTMLInputElement>(selector).value.trim();
      return raw ? Number(raw) : null;
    };
    const bool = $<HTMLSelectElement>("#property-entrance").value;
    const kind = $<HTMLInputElement>("#property-type").value.trim().toLowerCase().replace(/\s+/g, "_");
    return {
      query: $<HTMLInputElement>("#property-query").value.trim() || null,
      counties: $<HTMLSelectElement>("#property-county").value ? [$<HTMLSelectElement>("#property-county").value] : [],
      property_types: kind ? [kind] : [],
      min_square_feet: size("#property-min-size"),
      max_square_feet: size("#property-max-size"),
      availability: $<HTMLSelectElement>("#property-availability").value
        ? [$<HTMLSelectElement>("#property-availability").value]
        : [],
      entrance_verified: bool === "" ? null : bool === "true",
      public_projection_ready: null,
      photos_available: null,
      sort: $<HTMLSelectElement>("#property-sort").value,
      cursor,
      limit: 25,
    };
  }
  function updateTerritory() {
    for (const county of countyNames) {
      const node = [...document.querySelectorAll<HTMLElement>("#territory-visual .county")].find(
        (item) => item.dataset.county === county,
      );
      if (!node) continue;
      const count = state.searchItems.filter((item) => item.county === county).length;
      const label = node.querySelector(".county-count");
      if (label) label.textContent = `${count} ${count === 1 ? "result" : "results"}`;
      node.classList.toggle("has-results", count > 0);
      node.classList.toggle("is-filtered", $<HTMLSelectElement>("#property-county").value === county);
    }
  }
  function knownProperty(propertyId: string) {
    const item = state.knownProperties.get(propertyId);
    return item && (text(item.name) || text(item.address)) ? item : null;
  }
  function renderSavedSelection() {
    const unresolved = state.selectedIds.filter((propertyId) => !knownProperty(propertyId)).length;
    $("#selection-state").textContent = state.tour
      ? state.cart?.selection_version
        ? `${state.selectedIds.length} selected · saved${unresolved ? `. Details unavailable for ${unresolved}; remove any that no longer belong.` : ""}`
        : "No selection saved for this Tour."
      : "No Tour selected.";
  }
  function renderSelection() {
    const list = $("#selection-list");
    list.replaceChildren();
    state.selectedIds.forEach((propertyId) => {
      const row = document.createElement("li");
      row.className = "selection-item";
      const known = knownProperty(propertyId);
      const label = document.createElement("span");
      label.textContent = known
        ? `${text(known.name, text(known.address, "Unnamed property"))} · ${text(known.address, "Address unknown")}`
        : "Saved property · details unavailable";
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "Remove";
      remove.addEventListener("click", () => toggleProperty(propertyId));
      row.append(label, remove);
      list.append(row);
    });
    if (!state.selectedIds.length) {
      const empty = document.createElement("li");
      empty.textContent = "No properties selected.";
      list.append(empty);
    }
    $("#selection-tour").textContent = state.tour
      ? `For ${text(state.tour.name, "this Tour")}`
      : "Select a Tour from the library to save a selection.";
    $("#selection-version").textContent = state.cart?.selection_version
      ? `Saved version ${state.cart.selection_version}`
      : "No saved version";
    $<HTMLButtonElement>("#save-selection").disabled =
      !state.tour || !state.selectionDirty || Boolean(state.selectionSave);
    $<HTMLButtonElement>("#undo-selection").hidden = !state.undoSelectionIds;
    if (!state.selectionDirty) {
      renderSavedSelection();
    }
    renderComposerSummary();
  }
  function toggleProperty(propertyId: string) {
    if (!state.tour || !id(propertyId)) {
      $("#selection-state").textContent = "Select a Tour before adding properties.";
      return;
    }
    state.undoSelectionIds = [...state.selectedIds];
    const selected = new Set(state.selectedIds);
    if (selected.has(propertyId)) selected.delete(propertyId);
    else if (selected.size < 100) selected.add(propertyId);
    state.selectedIds = [...selected];
    state.selectionDirty = true;
    state.pendingSelection = null;
    renderSelection();
    renderSearchResults();
    $("#selection-state").textContent =
      `${state.selectedIds.length} selected · unsaved changes. Save selection to keep them with this Tour.`;
  }
  function renderSearchResults() {
    const list = $("#property-results");
    list.replaceChildren();
    for (const item of state.searchItems) {
      if (!id(item.property_id)) continue;
      const row = document.createElement("li");
      row.className = "property-result";
      row.dataset.county = text(item.county);
      const header = document.createElement("div");
      header.className = "property-result-head";
      const title = document.createElement("strong");
      title.textContent = text(item.name, "Unnamed property");
      const action = document.createElement("button");
      action.type = "button";
      action.dataset.propertyId = item.property_id;
      const identifiable = Boolean(text(item.name) || text(item.address));
      action.textContent = identifiable
        ? state.selectedIds.includes(item.property_id)
          ? "Remove from selection"
          : "Add to selection"
        : "Details unavailable";
      action.disabled = !identifiable;
      action.setAttribute("aria-pressed", String(state.selectedIds.includes(item.property_id)));
      action.addEventListener("click", () => toggleProperty(item.property_id));
      header.append(title, action);
      const address = document.createElement("p");
      address.className = "property-address";
      address.textContent = `${text(item.address, "Address unknown")} · ${text(item.county, "County unknown")}`;
      const facts = document.createElement("p");
      facts.className = "property-facts";
      const sizeValue = item.size?.value;
      const size =
        typeof sizeValue === "number" ? `${sizeValue.toLocaleString()} ${text(item.size?.unit, "SF")}` : "Size unknown";
      facts.textContent = `${text(item.property_type, "Type unknown").replaceAll("_", " ")} · ${size} · ${text(item.availability, "unknown").replaceAll("_", " ")}`;
      const provenance = document.createElement("p");
      provenance.className = "property-provenance";
      provenance.textContent = `${text(item.source_label, "Source unknown")} · Latest fact date ${displayDate(item.fact_as_of)} · Rights ${text(item.rights_status, "unknown")} · Precision ${text(item.coordinate_precision, "unknown").replaceAll("_", " ")} · ${item.entrance_verified === true ? "Entrance verified" : "Entrance status unknown"}`;
      const caution = document.createElement("p");
      caution.className = "property-caution";
      caution.textContent = `Candidate facts need review before a route or client use. ${text(item.caveat)}`.trim();
      row.append(header, address, facts, provenance, caution);
      list.append(row);
    }
    if (!list.children.length) {
      const empty = document.createElement("li");
      empty.textContent = state.searchCompleted
        ? "No properties match these filters."
        : "Find properties to see candidates.";
      list.append(empty);
    }
    $("#search-count").textContent = `${state.searchItems.length} loaded`;
    $<HTMLButtonElement>("#more-properties").hidden = !state.searchCursor;
    updateTerritory();
    renderSelection();
  }
  function candidates(search: Search | undefined): Candidate[] {
    const items = search?.items;
    // Search rows carry a checked property_id; their facts render through text() as unknowns.
    return Array.isArray(items)
      ? items.filter((item: unknown): item is Candidate => id(prop(item, "property_id")))
      : [];
  }
  function applySearchResults(data: { search?: Search }, more: boolean) {
    const items = candidates(data.search);
    for (const item of items)
      if (text(item.name) || text(item.address)) state.knownProperties.set(item.property_id, item);
    state.searchItems = more
      ? [
          ...state.searchItems,
          ...items.filter((item) => !state.searchItems.some((old) => old.property_id === item.property_id)),
        ]
      : items;
    const cursor = data.search?.cursor;
    state.searchCursor = typeof cursor === "string" && data.search?.has_more ? cursor : null;
    state.searchCompleted = true;
    renderSearchResults();
    $("#search-state").textContent =
      `${state.searchItems.length} loaded candidate${state.searchItems.length === 1 ? "" : "s"}. Unknown facts stay visible.`;
  }
  async function searchProperties(more = false) {
    const currentFilters = searchFilters();
    const key = JSON.stringify(currentFilters);
    if (more && !state.searchCursor) return;
    if (more && key !== state.searchKey) more = false;
    const filters = { ...currentFilters, cursor: more ? state.searchCursor : null };
    if (filters.property_types.length && !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(String(filters.property_types[0]))) {
      $("#search-state").textContent = "Use words, numbers, spaces, or hyphens for property type.";
      return;
    }
    if (
      filters.min_square_feet !== null &&
      filters.max_square_feet !== null &&
      filters.min_square_feet > filters.max_square_feet
    ) {
      $("#search-state").textContent = "Minimum size must be no greater than maximum size.";
      return;
    }
    const seq = ++state.searchSeq;
    if (!more) {
      state.searchItems = [];
      state.searchCursor = null;
      state.searchKey = key;
      state.searchCompleted = false;
      renderSearchResults();
    }
    $("#search-state").textContent = "Searching reviewed properties…";
    try {
      const data = await post<{ search?: Search }>("/api/tours/properties/search", filters);
      if (seq !== state.searchSeq) return;
      applySearchResults(data, more);
    } catch {
      if (seq === state.searchSeq)
        $("#search-state").textContent = "Property search is unavailable. Your Tour selection is still here.";
    }
  }
  async function loadSelectionCart(tourId: string) {
    if (!id(tourId)) return;
    try {
      const data = await request<{ cart?: Cart }>(`/api/tours/selection-cart?tour_id=${encodeURIComponent(tourId)}`);
      if (state.tour?.id !== tourId) return;
      const cart = data.cart;
      if (cart?.tour_id !== tourId || !Array.isArray(cart.property_ids)) throw new Error("cart_invalid");
      state.cart = cart;
      if (!state.selectionDirty) state.selectedIds = cart.property_ids.filter(id).slice(0, 100);
      renderSearchResults();
      void hydrateSelectedProperties(tourId);
      return true;
    } catch (error) {
      if (state.tour?.id !== tourId) return;
      if (prop(error, "message") === "not_found") {
        state.cart = null;
        if (!state.selectionDirty) state.selectedIds = [];
        renderSearchResults();
      } else
        $("#selection-state").textContent = "Saved selection could not be loaded. Current selection stays visible.";
      return false;
    }
  }
  function rememberSelectedProperties(search: Search | undefined, missing: Set<string>) {
    for (const item of candidates(search)) {
      if (missing.has(item.property_id) && (text(item.name) || text(item.address))) {
        state.knownProperties.set(item.property_id, item);
        missing.delete(item.property_id);
      }
    }
  }
  async function hydrateSelectedProperties(tourId: string, propertyIds = state.selectedIds) {
    const seq = ++state.hydrationSeq;
    const missing = new Set(propertyIds.filter((propertyId) => !knownProperty(propertyId)));
    if (!missing.size) return;
    let cursor: string | null = null;
    const takePage = createPageBudget({ document });
    // eslint-disable-next-line no-restricted-syntax -- Missing tour candidates consume a max of 20 pages, with takePage before every read.
    for (let page = 0; page < 20 && missing.size; page += 1) {
      takePage();
      const filters: Data = {
        ...searchFilters(cursor),
        query: null,
        counties: [],
        property_types: [],
        min_square_feet: null,
        max_square_feet: null,
        availability: [],
        entrance_verified: null,
        public_projection_ready: null,
        photos_available: null,
        sort: "updated_desc",
        cursor,
        limit: 100,
      };
      const result: { search?: Search } | null = await post<{ search?: Search }>(
        "/api/tours/properties/search",
        filters,
      ).catch((error: unknown) => {
        if (seq === state.hydrationSeq && state.tour?.id === tourId)
          reportTourReadFailure("read selected property details", error);
        return null;
      });
      if (!result || seq !== state.hydrationSeq || state.tour?.id !== tourId) return;
      const { search } = result;
      rememberSelectedProperties(search, missing);
      renderSelection();
      const searchCursor = search?.cursor;
      const next = search?.has_more && typeof searchCursor === "string" ? searchCursor : null;
      if (!next || next === cursor) return;
      cursor = next;
    }
  }
  // One save at a time: the pending request and its idempotency key are fixed before any await, so a double click reuses them.
  function saveSelection() {
    if (state.selectionSave) return state.selectionSave;
    if (!state.tour || !state.selectionDirty) return Promise.resolve();
    if (!state.pendingSelection)
      state.pendingSelection = {
        idempotency_key: uuid(),
        tour_id: state.tour.id,
        base_selection_version_id: state.cart?.selection_version_id || null,
        expected_selection_version: state.cart?.selection_version || 0,
        property_ids: [...state.selectedIds],
        selection_digest: null,
      };
    const expected = state.pendingSelection;
    $<HTMLButtonElement>("#save-selection").disabled = true;
    state.selectionSave = writeSelection(expected).finally(() => {
      state.selectionSave = null;
      $<HTMLButtonElement>("#save-selection").disabled = !state.tour || !state.selectionDirty;
    });
    return state.selectionSave;
  }
  async function writeSelection(expected: PendingSelection) {
    $("#selection-state").textContent = "Saving selection…";
    try {
      if (!expected.selection_digest) expected.selection_digest = await sha256(JSON.stringify(expected.property_ids));
      await post("/api/tours/selection-cart", expected);
      if (state.tour?.id !== expected.tour_id) return;
      const readBack = await loadSelectionCart(expected.tour_id);
      if (
        !readBack ||
        state.cart?.selection_version !== expected.expected_selection_version + 1 ||
        JSON.stringify(state.cart?.property_ids) !== JSON.stringify(expected.property_ids)
      )
        throw new Error("readback_unconfirmed");
      if (JSON.stringify(state.selectedIds) !== JSON.stringify(expected.property_ids)) {
        state.pendingSelection = null;
        renderSelection();
        $("#selection-state").textContent =
          "Earlier selection saved. Your newer changes are unsaved; save again to keep them.";
        return;
      }
      state.selectionDirty = false;
      state.pendingSelection = null;
      state.undoSelectionIds = null;
      renderSelection();
      $("#selection-state").textContent = `${state.selectedIds.length} selected · saved with this Tour.`;
    } catch (error) {
      if (prop(error, "message") === "conflict") {
        const refreshed = await loadSelectionCart(String(state.tour?.id));
        if (refreshed) state.pendingSelection = null;
        $("#selection-state").textContent = refreshed
          ? `Saved version changed to ${state.cart?.selection_version}. Your draft remains; save again to replace that selection.`
          : "Saved version changed, but could not be loaded. Your draft remains; retry uses the same save request.";
      } else
        $("#selection-state").textContent =
          prop(error, "message") === "readback_unconfirmed"
            ? "Save result could not be confirmed. Your choices remain here; retry uses the same save request."
            : "Selection could not be saved. Your choices remain here; retry uses the same save request.";
      renderSelection();
    }
  }

  return { knownProperty, loadSelectionCart, renderSearchResults, renderSelection, saveSelection, searchProperties };
}
