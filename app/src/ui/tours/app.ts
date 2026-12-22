import { appendSheetSections, generatedSheet, sheetHistory } from "../broker-cheat-sheet.ts";
import { mountAutoRefresh } from "../js/auto-refresh.ts";
import { dealsSaveToEngine } from "../js/boot-mode.ts";
import { observeDocRead, selectDocRecord } from "../js/doc-context.ts";
import { createMcpRequests } from "../js/mcp-requests.ts";
import { TOUR_DRAFT_KEYS } from "../js/offline-tour-session.ts";
import { fetchPartnerIdentity, sessionFetch } from "../js/private-session.ts";
import { createPageBudget } from "../js/read-budget.ts";
import { navigationFromEvidence } from "../tour-navigation.ts";
import { mountStopDrag, reorderFlexibleStops } from "../tour-stop-drag.ts";
import type { ItineraryOptions } from "./itinerary-map.ts";
import { acceptedRouteFromDetail, mountAcceptedItinerary } from "./itinerary-map.ts";
import type { CheatSheet, TourDetail, TourRoute, TourStop, TourSummary } from "./planner-client.ts";
import { mountPropertyPanel } from "./property-panel.ts";
import { cheatSheetText, itinerarySheetText, tourDisplayName, tourMetaLine } from "./tour-format.ts";

type Data = Record<string, unknown>;
type Tour = TourDetail & {
  route_version?: number | null;
  route_version_label?: string | null;
  route_acceptance_digest?: string | null;
  cheat_sheet?: (CheatSheet & { restore_revision_id?: string | null }) | undefined;
};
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
type Point = {
  latitude: number;
  longitude: number;
  position_role: string;
  precision_class: string;
  source_ref: string;
};
type Endpoints = Record<string, Record<string, string>>;
type RouteRow = {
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
type Plan = {
  kind: "save" | "accept";
  tourId: string;
  routeId: string | null | undefined;
  steps: Step[];
  index: number;
};
type Composer = {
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
type TourAction = {
  path: string;
  body: unknown;
  label: string;
  tourId: string;
  binding: string;
  busy: boolean;
  uncertain?: boolean;
};
type SheetBody = { tour_id: string; content: Data; expected_revision_number: number; idempotency_key: string };
type SheetPending = { tourId: string; binding: string; draft: string; body: SheetBody; uncertain?: boolean };
type CreateRequest = {
  idempotency_key: string;
  tour_name: string;
  subject_type: string;
  subject_id: string;
  canonical_dataset_version: string;
  start_point: Point;
  end_point: Point;
};
type PendingSelection = {
  idempotency_key: string;
  tour_id: string;
  base_selection_version_id: string | null;
  expected_selection_version: number;
  property_ids: string[];
  selection_digest: string | null;
};
type StopDrag = ReturnType<typeof mountStopDrag>;
type CoordinatePanel = ReturnType<typeof import("../tour-coordinate-review.ts").mountCoordinateReview>;
const prop = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
const accessDenied = (status: unknown) => status === 401 || status === 403;

(() => {
  if (window.parent === window) void import("../js/app-shell.ts");
  const $ = <E extends HTMLElement = HTMLElement>(selector: string) => {
    const element = document.querySelector<E>(selector);
    if (!element) throw new TypeError(`Missing Tour element ${selector}`);
    return element;
  };
  const readOnly = dealsSaveToEngine();
  const state: {
    csrf: string;
    sessionGeneration: number;
    sessionInvalidated: boolean;
    tours: TourSummary[];
    tour: Tour | null;
    userRef?: unknown;
    cheatDirty: boolean;
    cheatDraftTourId: string;
    cheatDraftRevision: number | null;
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
    selectionTourId: string;
    pendingSelection: PendingSelection | null;
    selectionSave: Promise<void> | null;
    undoSelectionIds: string[] | null;
  } = {
    csrf: "",
    sessionGeneration: 0,
    sessionInvalidated: false,
    tours: [],
    tour: null,
    cheatDirty: false,
    cheatDraftTourId: "",
    cheatDraftRevision: null,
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
    selectionTourId: "",
    pendingSelection: null,
    selectionSave: null,
    undoSelectionIds: null,
  };
  let sheetGenerated = "",
    sheetRegenerating = false;
  let coordinatePanel: CoordinatePanel | null = null,
    coordinatePanelSeq = 0,
    coordinatePanelBinding = "";
  const uuid = () => crypto.randomUUID();
  let statusRevision = 0;
  function status(message: string, expectedRevision = statusRevision) {
    if (expectedRevision !== statusRevision) return;
    $("#status").textContent = message;
    return ++statusRevision;
  }
  function reportTourReadFailure(operation: string, error: unknown) {
    if (state.sessionInvalidated || prop(error, "name") === "AbortError" || accessDenied(prop(error, "status"))) return;
    console.warn("Tour read failed", { operation, name: prop(error, "name") });
  }
  function readTabJson(key: string): unknown {
    try {
      return JSON.parse(sessionStorage.getItem(key) || "null");
    } catch (error) {
      if (!(error instanceof SyntaxError) && prop(error, "name") !== "SecurityError")
        reportTourReadFailure("read saved tab state", error);
      return null;
    }
  }
  const text = (value: unknown, fallback = "") => (typeof value === "string" && value ? value : fallback);
  const digest = (value: unknown) => /^sha256:[0-9a-f]{64}$/i.test(String(value));
  const id = (value: unknown): value is string =>
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
  const requestedDeal = new URLSearchParams(window.location.search).get("deal");
  const dealContext = id(requestedDeal) ? requestedDeal : null;
  const workspaceUrl = (deal: string, tour: string | null) =>
    `/deals?deal=${encodeURIComponent(deal)}&tab=tours${tour ? `&tour=${encodeURIComponent(tour)}` : ""}`;
  const embedded =
    window.parent !== window &&
    window.parent.location.origin === window.location.origin &&
    window.parent.location.pathname === "/deals" &&
    new URLSearchParams(window.parent.location.search).get("deal") === dealContext;
  const notify = (data: Data) => {
    if (embedded)
      window.parent.postMessage(
        { ...data, generation: Number(new URLSearchParams(window.location.search).get("generation")) },
        window.location.origin,
      );
  };
  if (dealContext && !embedded) {
    window.location.replace(
      workspaceUrl(dealContext, new URLSearchParams(window.location.search).get("tour") || (readOnly ? null : "new")),
    );
    return;
  }
  function presentPageMode() {
    $<HTMLDetailsElement>("#create-tour-panel").hidden = readOnly || !embedded;
    if (readOnly) {
      for (const selector of [
        "#route-editing",
        "#coordinate-review",
        "#regenerate-sheet",
        "#restore-sheet",
        "#save-sheet",
        "#retry-tour-action",
      ])
        $(selector).hidden = true;
      $<HTMLTextAreaElement>("#cheat-content").readOnly = true;
      $("#internal-cheat-sheet > p").hidden = true;
      $<HTMLDetailsElement>("#route-editing").before($("#route-stops"));
    }
    if (embedded) {
      document.body.classList.add("tour-embedded");
      $(".discovery").hidden = readOnly;
      $(".library").hidden = true;
      const heading = $(".tours-heading").querySelector("h1");
      if (heading) heading.textContent = readOnly ? "Tour" : "Tour planner";
      const observer = new ResizeObserver(() => notify({ type: "deal-tour-size", height: document.body.scrollHeight }));
      observer.observe(document.body);
      window.addEventListener("pagehide", () => observer.disconnect(), { once: true });
    }
    if (dealContext) {
      $<HTMLSelectElement>("#create-subject-type").value = "deal";
      $<HTMLInputElement>("#create-subject-id").value = dealContext;
      $<HTMLDetailsElement>("#create-tour-panel").open = !new URLSearchParams(window.location.search).has("tour");
    }
  }
  presentPageMode();
  async function sha256(value: string) {
    const bytes = new TextEncoder().encode(value);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return `sha256:${[...hash].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  }
  async function request<T = Data>(path: string, options: RequestInit = {}): Promise<T> {
    if (state.sessionInvalidated) throw new Error("session_changed");
    const generation = state.sessionGeneration;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined, result: { response: Response; payload: unknown };
    try {
      result = await Promise.race([
        (async () => {
          const init: RequestInit = {
            credentials: "same-origin",
            cache: "no-store",
            ...options,
            signal: controller.signal,
          };
          const response = await (path === "/auth/session" ? fetchPartnerIdentity(init) : sessionFetch(path, init));
          let payload: unknown = null;
          try {
            payload = await response.json();
          } catch {
            if (response.ok) throw new Error("read_invalid");
          }
          return { response, payload };
        })(),
        new Promise<never>((_, reject) => {
          // eslint-disable-next-line no-restricted-syntax -- One 15-second tour-request deadline aborts its controller; the timer is cleared in finally.
          timer = setTimeout(() => {
            reject(new Error("request_timeout"));
            controller.abort();
          }, 15000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    const { response, payload } = result;
    if (state.sessionInvalidated || generation !== state.sessionGeneration) throw new Error("session_changed");
    if (!response.ok) {
      const error: Error & { status: number; payload: unknown; retryAfter?: string | null | undefined } = Object.assign(
        new Error(String(prop(payload, "error") || "request_failed")),
        { status: response.status, payload },
      );
      if (accessDenied(response.status)) invalidateTourSession();
      error.retryAfter = response.headers?.get("retry-after");
      throw error;
    }
    const csrf = prop(payload, "csrf_token");
    if (typeof csrf === "string") {
      const binding = await sha256(csrf);
      if (state.sessionInvalidated || generation !== state.sessionGeneration) throw new Error("session_changed");
      if (sessionBinding && sessionBinding !== binding) {
        invalidateTourSession();
        throw new Error("session_changed");
      }
      state.csrf = csrf;
      sessionBinding = binding;
      const slug = prop(prop(payload, "actor"), "slug");
      if (slug) state.userRef = slug;
    }
    // Engine Tour routes own these response shapes; each caller checks the fields it acts on.
    return (prop(payload, "data") || {}) as T;
  }
  function post<T = Data>(path: string, body: unknown, binding = sessionBinding): Promise<T> {
    if (readOnly) return Promise.reject(new Error("tour_read_only"));
    if (!binding || binding !== sessionBinding) return Promise.reject(new Error("session_changed"));
    return request<T>(path, {
      method: "POST",
      headers: { "content-type": "application/json", "x-carr-csrf": state.csrf },
      body: JSON.stringify(body),
    })
      .then((data) => {
        if (binding !== sessionBinding) throw new Error("session_changed");
        return data;
      })
      .catch((error: Error & { status?: number; writeRefusal?: boolean }) => {
        error.writeRefusal = Number(error.status) >= 400 && Number(error.status) < 500;
        throw error;
      });
  }
  function validateDetail(detail: Tour, tourId: string) {
    const stopArtifact = (stops: TourStop[]) =>
      stops.map((stop) =>
        Object.fromEntries(
          (
            [
              "id",
              "property_id",
              "route_sequence",
              "route_label",
              "stop_state",
              "locked_appointment",
              "appointment_start",
              "appointment_end",
              "dwell_minutes",
              "buffer_minutes",
            ] as const
          ).map((field) => [field, stop[field]]),
        ),
      );
    const validStop = (stop: TourStop) =>
      id(stop?.id) &&
      id(stop.property_id) &&
      (stop.stop_state === "active" || stop.stop_state === "held" || stop.stop_state === "excluded") &&
      typeof stop.locked_appointment === "boolean" &&
      Number.isInteger(stop.dwell_minutes) &&
      Number.isInteger(stop.buffer_minutes) &&
      (stop.stop_state === "active"
        ? Number.isInteger(stop.route_sequence) &&
          Number(stop.route_sequence) > 0 &&
          typeof stop.route_label === "string"
        : stop.route_sequence === null && stop.route_label === null);
    if (
      detail?.id !== tourId ||
      !id(detail.route_version_id) ||
      (detail.route_version_state !== "draft" && detail.route_version_state !== "accepted") ||
      !Number.isInteger(detail.accepted_route_version) ||
      !Array.isArray(detail.stops) ||
      !detail.stops.every(validStop) ||
      !Array.isArray(detail.routes) ||
      !detail.routes.length ||
      !detail.routes.every(
        (route) =>
          id(route?.id) &&
          Number.isInteger(route.route_version) &&
          route.route_version > 0 &&
          typeof route.accepted === "boolean" &&
          Array.isArray(route.stops) &&
          route.stops.every(validStop),
      ) ||
      new Set(detail.routes.map((route) => route.id)).size !== detail.routes.length ||
      detail.routes[0]?.id !== detail.route_version_id ||
      detail.routes[0]?.accepted !== (detail.route_version_state === "accepted") ||
      JSON.stringify(stopArtifact(detail.stops)) !== JSON.stringify(stopArtifact(detail.routes[0]?.stops ?? []))
    )
      throw new Error("read_invalid");
    return detail;
  }
  async function composerDetail(tourId: string) {
    return validateDetail(await request<Tour>(`/api/tours/detail?tour_id=${encodeURIComponent(tourId)}`), tourId);
  }
  let createPending: CreateRequest | null = null,
    createBusy = false,
    createPhase = "ready",
    sessionBinding = "",
    navigationBusy = false,
    restoredTourId = "",
    libraryReady = false;
  let sheetPending: SheetPending | null = null,
    sheetConflict: { tourId: string; current: Tour | null } | null = null,
    sheetBusy = false,
    sheetMessage = "",
    tourAction: TourAction | null = null,
    tourActionPreparing = false;
  let sheetAutosaveTimer: ReturnType<typeof setTimeout> | null = null,
    sheetComposing = false,
    sheetReadback: Promise<unknown> | null = null;
  function cancelSheetAutosave() {
    clearTimeout(sheetAutosaveTimer ?? undefined);
    sheetAutosaveTimer = null;
  }
  const otherWritesKey = TOUR_DRAFT_KEYS.other;
  function persistOtherWrites() {
    try {
      if (sheetPending || tourAction)
        sessionStorage.setItem(
          otherWritesKey,
          JSON.stringify({ sessionBinding, sheet: sheetPending, action: tourAction && { ...tourAction, busy: false } }),
        );
      else sessionStorage.removeItem(otherWritesKey);
    } catch {
      status("Pending request stays in this tab's memory. Keep this tab open until its outcome is confirmed.");
    }
  }
  function restoreOtherWrites() {
    if (sheetPending || tourAction) return;
    const saved = readTabJson(otherWritesKey);
    if (prop(saved, "sessionBinding") !== sessionBinding) return;
    const sheet = prop(saved, "sheet"),
      action = prop(saved, "action");
    // This tab wrote both retained requests with persistOtherWrites under this session.
    sheetPending = sheet && typeof sheet === "object" ? (sheet as SheetPending) : null;
    // The receipt path proves this is the retained Tour action persistOtherWrites wrote.
    if (tourActionReceipts.has(String(prop(action, "path")))) tourAction = action as TourAction;
    if (sheetPending) sheetPending.uncertain = true;
    if (tourAction) tourAction.uncertain = true;
    if (sheetPending) sheetMessage = "Save outcome unknown after reload. Check outcome replays the retained request.";
  }
  function canRegenerateSheet() {
    return Boolean(
      state.tour &&
        state.cheatDraftTourId === state.tour.id &&
        sessionBinding &&
        !sheetRegenerating &&
        !sheetBusy &&
        !sheetPending &&
        !sheetConflict &&
        !sheetComposing &&
        !tourAction &&
        !tourActionPreparing &&
        itinerarySheetText(state.tour),
    );
  }
  function renderSheetRecovery() {
    $("#sheet-conflict").hidden = !sheetConflict;
    $("#sheet-current").textContent = sheetConflict?.current
      ? `Current revision ${Number(sheetConflict.current.cheat_sheet?.revision_number || 0)}\n${cheatSheetText(sheetConflict.current.cheat_sheet?.content) || "(empty sheet)"}`
      : "The current sheet could not be read. Read it again before reviewing.";
    $<HTMLButtonElement>("#review-sheet").disabled = sheetBusy || !sheetConflict?.current;
    $<HTMLButtonElement>("#refresh-sheet-conflict").disabled = sheetBusy;
    $<HTMLTextAreaElement>("#cheat-content").disabled = Boolean(sheetPending?.uncertain);
    $<HTMLButtonElement>("#save-sheet").disabled = sheetBusy || Boolean(sheetConflict);
    $<HTMLButtonElement>("#save-sheet").textContent = sheetPending ? "Check save outcome" : "Save now";
    $<HTMLButtonElement>("#regenerate-sheet").disabled = !canRegenerateSheet();
    $<HTMLButtonElement>("#restore-sheet").disabled = sheetBusy || Boolean(sheetPending) || Boolean(sheetConflict);
    $("#sheet-state").textContent =
      sheetMessage ||
      (state.cheatDirty
        ? "Unsaved changes. Saves after a pause."
        : text(
            state.tour?.cheat_sheet?.revision_label,
            state.tour?.cheat_sheet?.revision_number
              ? `Saved revision ${state.tour.cheat_sheet.revision_number}`
              : "Not saved",
          ));
  }
  async function currentSheetConflict(tourId: string) {
    sheetConflict = { tourId, current: null };
    sheetMessage = "The sheet changed. Your draft is kept; read and review the current revision.";
    renderSheetRecovery();
    try {
      const current = await request<Tour>(`/api/tours/detail?tour_id=${encodeURIComponent(tourId)}`);
      if (current.id !== tourId) throw new Error("read_invalid");
      sheetRevision(current);
      if (sheetConflict?.tourId === tourId && state.tour?.id === tourId) sheetConflict.current = current;
    } catch (error) {
      if (prop(error, "message") === "session_changed") return;
      sheetMessage = "The current sheet is unavailable. Your draft is kept; read it again before reviewing.";
    }
    renderSheetRecovery();
  }
  function sheetRevision(detail: Tour | null | undefined): number {
    const sheet = detail?.cheat_sheet;
    if (!sheet || typeof sheet !== "object" || Array.isArray(sheet)) throw new Error("read_invalid");
    // The producer returns exactly {} when this Tour has no sheet revision.
    if (Object.keys(sheet).length === 0) return 0;
    const revision = sheet.revision_number;
    if (
      revision === undefined ||
      !Number.isSafeInteger(revision) ||
      revision <= 0 ||
      revision > 2147483647 ||
      !sheet.content ||
      typeof sheet.content !== "object" ||
      Array.isArray(sheet.content)
    )
      throw new Error("read_invalid");
    return revision;
  }
  function renderTourAction() {
    $<HTMLButtonElement>("#retry-tour-action").hidden = !tourAction || tourAction.busy;
    $("#tour-action-state").textContent = tourAction
      ? `${tourAction.label}: ${tourAction.busy ? "sending…" : "outcome unknown. Check outcome replays the retained request."}`
      : "";
    $<HTMLButtonElement>("#regenerate-sheet").disabled = !canRegenerateSheet();
    for (const selector of ["#save-route", "#reorder-route"])
      $<HTMLButtonElement>(selector).disabled = Boolean(tourAction) || tourActionPreparing;
  }
  const tourActionReceipts = new Map(
    Object.entries({
      "/api/tours/route-version": "route_version_id",
      "/api/tours/route-reorder": "route_version_id",
      "/api/tours/route-accept": "route_version_acceptance_id",
      "/api/tours/cheat-sheet/autosave": "cheat_sheet_revision_id",
      "/api/tours/cheat-sheet/restore": "cheat_sheet_revision_id",
    }),
  );
  function confirmedTourWrite(path: string, data: Data) {
    const receipt = tourActionReceipts.get(path);
    if (data?.ok === false || !receipt || !id(data?.[receipt])) throw new Error("write_receipt_unavailable");
    return data;
  }
  // One reviewed auxiliary Tour action at a time. The retained serialized body
  // includes timestamps and digests; a receipt check never reconstructs it.
  async function startTourAction(
    path: string,
    body: Data,
    label: string,
    unchanged: (latest: Tour) => boolean = () => true,
  ) {
    if (tourAction) {
      status("Check the retained Tour action before making another change.");
      return;
    }
    if (tourActionPreparing || navigationBusy || sheetBusy) return;
    const tourId = state.tour?.id,
      binding = sessionBinding;
    if (!id(tourId)) return;
    tourActionPreparing = true;
    renderTourAction();
    try {
      const latest = await request<Tour>(`/api/tours/detail?tour_id=${encodeURIComponent(tourId)}`);
      if (latest.id !== tourId || binding !== sessionBinding) throw new Error("session_changed");
      if (!unchanged(latest)) {
        status("The Tour changed. Reopen it and review the current record before saving.");
        return;
      }
      tourAction = { path, body: JSON.parse(JSON.stringify(body)), label, tourId, binding, busy: false };
      persistOtherWrites();
      await sendTourAction(false);
    } finally {
      tourActionPreparing = false;
      renderTourAction();
    }
  }
  async function sendTourAction(verifySession = true) {
    const pending = tourAction;
    if (!pending || pending.busy) return;
    pending.busy = true;
    renderTourAction();
    let confirmed = false;
    try {
      // A current authenticated read verifies the session, while the write's
      // original expected versions and material stay untouched.
      if (verifySession) await request(`/api/tours/detail?tour_id=${encodeURIComponent(pending.tourId)}`);
      if (tourAction !== pending || pending.binding !== sessionBinding) throw new Error("session_changed");
      confirmedTourWrite(pending.path, await post(pending.path, pending.body, pending.binding));
      confirmed = true;
      tourAction = null;
      persistOtherWrites();
      renderTourAction();
      if (pending.path === "/api/tours/cheat-sheet/restore") {
        state.cheatDirty = false;
        sheetMessage = "Restored sheet confirmed.";
      }
      await loadTour(pending.tourId, { throwOnFailure: true });
      status(`${pending.label} confirmed.`);
    } catch (error) {
      if (confirmed) {
        status("The change was confirmed. The current Tour could not be refreshed; retry Refresh.");
        return;
      }
      if (tourAction !== pending) return;
      const errorStatus = prop(error, "status");
      const earlierUnknownDenied = pending.uncertain && accessDenied(errorStatus);
      if (prop(error, "writeRefusal") && errorStatus !== 408 && errorStatus !== 429 && !earlierUnknownDenied) {
        tourAction = null;
        persistOtherWrites();
        renderTourAction();
        status(
          errorStatus === 409
            ? "The Tour changed. Reopen it and review before a new request."
            : "The Tour action was refused. Review the current record before saving.",
        );
      } else {
        pending.busy = false;
        pending.uncertain = true;
        persistOtherWrites();
        renderTourAction();
      }
    } finally {
      if (tourAction === pending) pending.busy = false;
      renderTourAction();
    }
  }
  const routeEndpoints = new Map<string, { start: Point; end: Point }>();
  const pendingKey = TOUR_DRAFT_KEYS.route;
  function invalidateTourSession() {
    if (state.sessionInvalidated) return;
    state.sessionInvalidated = true;
    state.sessionGeneration++;
    sessionBinding = "";
    state.csrf = "";
    coordinatePanel?.retire();
    ++coordinatePanelSeq;
    notify({ type: "deal-tour-invalidated" });
    ++tourLoadSeq;
    ++state.hydrationSeq;
    ++state.searchSeq;
    cancelSheetAutosave();
    sheetComposing = false;
    createPending = null;
    createPhase = "ready";
    restoredTourId = "";
    stopDrag?.destroy();
    stopDrag = null;
    composer = null;
    sheetPending = null;
    sheetConflict = null;
    tourAction = null;
    tourActionPreparing = false;
    state.tours = [];
    state.tour = null;
    state.cheatDirty = false;
    state.cheatDraftTourId = "";
    state.cheatDraftRevision = null;
    state.searchItems = [];
    state.knownProperties.clear();
    state.searchCursor = null;
    state.searchKey = null;
    state.searchCompleted = false;
    state.cart = null;
    state.selectedIds = [];
    state.selectionDirty = false;
    state.selectionTourId = "";
    state.pendingSelection = null;
    state.selectionSave = null;
    state.undoSelectionIds = null;
    routeEndpoints.clear();
    itineraryView?.destroy();
    itineraryView = null;
    $("#tour-list").replaceChildren();
    $("#empty-tours").replaceChildren();
    const workspace = $("#tour-detail");
    for (const selector of [
      "#accepted-itinerary",
      "#route-stops",
      "#route-changes",
      "#property-evidence",
      "#selection-list",
      "#property-results",
      "#sheet-current",
    ])
      $(selector).replaceChildren();
    for (const selector of [
      "#tour-state",
      "#tour-name",
      "#tour-meta",
      "#route-version",
      "#composer-badge",
      "#composer-state",
      "#selection-tour",
      "#selection-version",
      "#selection-state",
      "#search-count",
      "#search-state",
      "#sheet-state",
      "#tour-action-state",
      "#create-tour-state",
    ])
      $(selector).textContent = "";
    $("#sheet-conflict").hidden = true;
    for (const form of workspace.querySelectorAll("form")) form.reset();
    workspace
      .querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input, textarea, select")
      .forEach((control) => {
        if ((control.type === "checkbox" || control.type === "radio") && "checked" in control) control.checked = false;
        else control.value = "";
        control.disabled = true;
      });
    workspace.querySelectorAll("button").forEach((control) => {
      control.disabled = true;
    });
    $<HTMLButtonElement>("#refresh").disabled = true;
    $<HTMLAnchorElement>("#tour-day-link").hidden = true;
    $<HTMLAnchorElement>("#tour-day-link").removeAttribute("href");
    $(".discovery").hidden = true;
    $("#empty-state").hidden = false;
    $("#empty-copy").textContent = "Your session ended. Sign in to reopen Tours.";
    $<HTMLButtonElement>("#retry-library").hidden = true;
    $("#tour-name").textContent = "";
    $("#tour-meta").textContent = "";
    sheetGenerated = "";
    $("#sheet-generated").textContent = "";
    $("#sheet-history").replaceChildren();
    $("#sheet-history-status").textContent = "";
    $<HTMLTextAreaElement>("#cheat-content").value = "";
    $<HTMLFormElement>("#create-tour-form").reset();
    $<HTMLDetailsElement>("#create-tour-panel").open = false;
    const recovery = $("#tour-recovery"),
      signIn = document.createElement("a");
    signIn.href = "/auth/login";
    signIn.dataset.tourSignin = "";
    signIn.textContent = "Sign in to continue";
    recovery.replaceChildren(signIn);
    recovery.hidden = false;
    status("Sign in to reopen this Tour.");
    $("#tour-list").setAttribute("aria-busy", "false");
  }
  function readPending(): { create?: CreateRequest; composer?: Composer } | null {
    if (readOnly) return null;
    const saved = readTabJson(pendingKey);
    if (prop(saved, "sessionBinding") !== sessionBinding) return null;
    // persistPending wrote this tab record for the same session binding.
    return saved as { create?: CreateRequest; composer?: Composer };
  }
  function persistPending() {
    if (readOnly) return;
    if (restoredTourId && !composer) return;
    const pending = createPending
      ? { create: createPending }
      : composer?.plan
        ? { composer: { ...composer, busy: false, undo: null } }
        : null;
    try {
      if (pending) sessionStorage.setItem(pendingKey, JSON.stringify({ sessionBinding, ...pending }));
      else sessionStorage.removeItem(pendingKey);
    } catch {
      status(
        "Pending request stays in this tab's memory. Tab storage is unavailable; keep this tab open until reconciliation finishes.",
      );
    }
  }
  function renderCreate() {
    $<HTMLButtonElement>("#create-tour").disabled =
      !libraryReady || Boolean(restoredTourId) || navigationBusy || createBusy || createPhase === "unknown";
    $<HTMLButtonElement>("#create-tour").textContent = createPending ? "Retry same creation request" : "Create Tour";
    $<HTMLButtonElement>("#reconcile-create").hidden = createPhase !== "unknown";
    for (const control of document.querySelectorAll<HTMLInputElement | HTMLSelectElement>(
      "#create-tour-form input, #create-tour-form select",
    ))
      control.disabled = Boolean(createPending) || createBusy;
    if (dealContext) {
      $<HTMLSelectElement>("#create-subject-type").disabled = true;
      $<HTMLInputElement>("#create-subject-id").readOnly = true;
    }
  }
  function endpoint(role: string, prefix = ""): Point {
    const latitude = $<HTMLInputElement>(`#${prefix}${role}-latitude`).value.trim(),
      longitude = $<HTMLInputElement>(`#${prefix}${role}-longitude`).value.trim(),
      source_ref = $<HTMLInputElement>(`#${prefix}${role}-source`).value.trim();
    if (
      !latitude ||
      !longitude ||
      !source_ref ||
      /(contact|phone|email|internal|client|@)/i.test(source_ref) ||
      source_ref.length > 240 ||
      !Number.isFinite(Number(latitude)) ||
      Math.abs(Number(latitude)) > 90 ||
      !Number.isFinite(Number(longitude)) ||
      Math.abs(Number(longitude)) > 180
    )
      throw new Error("point_invalid");
    return {
      latitude: Number(latitude),
      longitude: Number(longitude),
      position_role: role,
      precision_class: "approximate",
      source_ref,
    };
  }
  async function createTour() {
    if (!embedded || !dealContext) {
      status("Open a deal workspace to create a tour.");
      return;
    }
    if (
      dealContext &&
      createPending &&
      (createPending.subject_type !== "deal" || createPending.subject_id !== dealContext)
    ) {
      $("#create-tour-state").textContent =
        "A pending creation belongs to another workspace. Reconcile it in its original workspace.";
      return;
    }
    if (!libraryReady || restoredTourId || createBusy || navigationBusy || createPhase === "unknown") return;
    if (composer?.dirty || composer?.plan || composer?.busy) {
      $("#create-tour-state").textContent = "Save or reconcile the current route before starting another Tour.";
      return;
    }
    createBusy = true;
    renderCreate();
    try {
      if (!createPending)
        createPending = {
          idempotency_key: uuid(),
          tour_name: $<HTMLInputElement>("#create-tour-name").value.trim(),
          subject_type: "deal",
          subject_id: dealContext,
          canonical_dataset_version: $<HTMLInputElement>("#create-dataset").value.trim(),
          start_point: endpoint("start"),
          end_point: endpoint("end"),
        };
      persistPending();
      renderCreate();
      $("#create-tour-state").textContent = "Creating Tour…";
      const data = await post("/api/tours/create", createPending);
      const pending = createPending;
      if (!id(data.tour_id)) throw new Error("outcome_unknown");
      routeEndpoints.set(data.tour_id, { start: pending.start_point, end: pending.end_point });
      await loadLibrary();
      if (state.sessionInvalidated) throw new Error("session_changed");
      await loadTour(data.tour_id, { throwOnFailure: true });
      if (state.sessionInvalidated) throw new Error("session_changed");
      createPending = null;
      createPhase = "ready";
      persistPending();
      $("#create-tour-state").textContent = "Tour created. Add properties from the selection cart.";
      $<HTMLDetailsElement>("#create-tour-panel").open = false;
    } catch (error) {
      if (state.sessionInvalidated) return;
      if (prop(error, "message") === "session_changed")
        $("#create-tour-state").textContent = "Session changed. The previous creation request cannot be retried here.";
      else if (prop(error, "message") === "point_invalid")
        $("#create-tour-state").textContent = "Enter valid start and end coordinates and location source references.";
      else if (prop(error, "writeRefusal")) {
        createPending = null;
        createPhase = "ready";
        persistPending();
        $("#create-tour-state").textContent = "Tour creation refused. Review the subject and route details.";
      } else {
        createPhase = "unknown";
        $("#create-tour-state").textContent =
          "Creation outcome unknown. Reconcile before retrying; your request and key are retained.";
      }
    } finally {
      createBusy = false;
      renderCreate();
      renderComposerSummary();
    }
  }
  function renderLibrary() {
    const list = $("#tour-list");
    list.replaceChildren();
    for (const tour of state.tours) {
      const item = document.createElement("li");
      const button = tourButton(tour);
      button.className = "tour-button";
      item.append(button);
      list.append(item);
    }
    if (!state.tours.length) list.textContent = "No tours are available.";
    list.setAttribute("aria-busy", "false");
    renderEmptyTours();
  }
  function tourButton(tour: TourSummary) {
    const button = document.createElement("button");
    button.type = "button";
    button.title = text(tour.name, "Untitled tour");
    const name = document.createElement("strong");
    name.textContent = tourDisplayName(tour.name);
    const status = document.createElement("span");
    status.textContent = text(tour.status, "draft").replaceAll("_", " ");
    button.append(name, status);
    button.addEventListener("click", () => void loadTour(tour.id));
    return button;
  }
  // With no tour open, the workspace offers the most recent tours (the library
  // is off-screen on a phone) and the Start a tour action above it.
  function renderEmptyTours() {
    const list = $("#empty-tours");
    list.replaceChildren();
    for (const tour of state.tours.slice(0, 6)) {
      const item = document.createElement("li");
      const button = tourButton(tour);
      button.className = "empty-tour";
      item.append(button);
      list.append(item);
    }
    $("#empty-copy").textContent = readOnly
      ? state.tours.length
        ? "Choose a saved tour."
        : "No tours yet."
      : state.tours.length
        ? "Open a tour to edit its route and cheat sheet, or start a new one."
        : "No tours yet. Start a tour to plan its route.";
  }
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
    return Array.isArray(items) ? (items.filter((item) => id(prop(item, "property_id"))) as Candidate[]) : [];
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
    const takePage = createPageBudget();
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
  function stops() {
    return Array.isArray(state.tour?.stops) ? state.tour.stops : [];
  }
  let composer: Composer | null = null,
    itineraryView: ReturnType<typeof mountAcceptedItinerary> | null = null,
    stopDrag: StopDrag | null = null;
  const coordinateReviewRequest = createMcpRequests();
  async function renderCoordinateReview() {
    const tour = state.tour,
      binding = sessionBinding;
    const stamp = JSON.stringify([binding, tour?.id, tour?.route_version_id, stops().map((stop) => stop.property_id)]);
    if (coordinatePanel && stamp === coordinatePanelBinding && !state.sessionInvalidated) return;
    coordinatePanelBinding = stamp;
    const seq = ++coordinatePanelSeq;
    coordinatePanel?.retire();
    coordinatePanel = null;
    const root = $("#coordinate-review");
    root.replaceChildren();
    if (!tour || !binding || state.sessionInvalidated) return;
    const { mountCoordinateReview, entranceReceiptResult } = await import("../tour-coordinate-review.ts");
    if (seq !== coordinatePanelSeq || binding !== sessionBinding || state.tour?.id !== tour.id) return;
    const routeId = tour.route_version_id;
    coordinatePanel = mountCoordinateReview(root, {
      binding: { session: binding, tour: tour.id, route: routeId },
      stops: stops(),
      read: async (propertyId: string) => {
        const latest = await request<Tour>(`/api/tours/detail?tour_id=${encodeURIComponent(tour.id)}`);
        if (
          binding !== sessionBinding ||
          state.tour?.id !== tour.id ||
          latest.id !== tour.id ||
          latest.route_version_id !== routeId
        )
          throw new Error("session_changed");
        return latest.stops?.find((stop) => stop.property_id === propertyId)?.coordinate_review;
      },
      write: async (args: Data) => {
        if (
          binding !== sessionBinding ||
          state.tour?.id !== tour.id ||
          state.tour?.route_version_id !== routeId ||
          state.sessionInvalidated
        )
          return "refused";
        const result = await coordinateReviewRequest("append-tour-entrance-verification-receipt", args, {
          timeoutMs: 15000,
          headers: { "x-carr-csrf": state.csrf },
        });
        if (binding !== sessionBinding || state.tour?.id !== tour.id || state.tour?.route_version_id !== routeId)
          return "unknown";
        if (result.kind === "authorization") return "refused";
        if (result.kind !== "payload") return "unknown";
        return entranceReceiptResult(result.payload, result.isError);
      },
    });
  }
  window.addEventListener("pagehide", () => {
    ++coordinatePanelSeq;
    coordinatePanel?.retire();
  });
  function renderAcceptedItinerary() {
    const root = $("#accepted-itinerary");
    const route = acceptedRouteFromDetail(state.tour, navigationFromEvidence);
    const options: ItineraryOptions = {
      route,
      scope: sessionBinding,
      user_ref: state.userRef,
      promotion_receipt: route?.navigation?.promotion_receipt ?? null,
    };
    $<HTMLAnchorElement>("#tour-day-link").hidden = !route;
    $<HTMLAnchorElement>("#tour-day-link").href = `/tours/day.html?tour=${encodeURIComponent(String(state.tour?.id))}`;
    if (!route) {
      itineraryView?.destroy();
      itineraryView = null;
      root.hidden = true;
      return;
    }
    try {
      if (itineraryView) itineraryView.update(options);
      else itineraryView = mountAcceptedItinerary(root, options);
    } catch {
      itineraryView?.destroy();
      itineraryView = null;
      root.hidden = false;
      root.textContent = "Accepted itinerary could not be read. Reload the saved Tour to retry.";
    }
  }
  const node = <K extends keyof HTMLElementTagNameMap>(tag: K, content?: string, className?: string) => {
    const el = document.createElement(tag);
    if (content) el.textContent = content;
    if (className) el.className = className;
    return el;
  };
  function routeRows(tour: { stops?: readonly (TourStop | RouteRow)[] } | null | undefined): RouteRow[] {
    return (Array.isArray(tour?.stops) ? tour.stops : [])
      .filter((stop) => id(stop.property_id))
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
  function initComposer(tour: Tour) {
    const rows = routeRows(tour),
      accepted = (tour.routes || []).find((route) => route.accepted);
    const sheetOpen = composer?.tourId === tour.id ? $<HTMLDetailsElement>("#internal-cheat-sheet").open : !accepted;
    const base = accepted ? { ...accepted, stops: routeRows({ stops: accepted.stops }) } : null;
    composer = {
      sessionBinding,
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
    const retained = readPending()?.composer;
    if (retained?.tourId === tour.id && retained.plan)
      composer = {
        ...retained,
        busy: false,
        phase: "unknown",
        message: "Outcome unknown after reload. Reconcile the saved route before retrying the retained request.",
      };
    const current = composer;
    if (current.phase !== "ready") $<HTMLDetailsElement>("#route-editing").open = true;
    for (const role of ["start", "end"] as const) {
      const point = routeEndpoints.get(tour.id)?.[role];
      const retainedPoint = current.endpointDraft?.[role];
      $<HTMLInputElement>(`#edit-${role}-latitude`).value = String(retainedPoint?.latitude ?? point?.latitude ?? "");
      $<HTMLInputElement>(`#edit-${role}-longitude`).value = String(retainedPoint?.longitude ?? point?.longitude ?? "");
      $<HTMLInputElement>(`#edit-${role}-source`).value = retainedPoint?.source ?? point?.source_ref ?? "";
    }
    current.endpointBaseline ??= endpointValues();
    $<HTMLInputElement>("#route-reviewed").checked = false;
  }
  function routeSnapshot(tour: Tour) {
    return JSON.stringify({
      routeId: tour.route_version_id,
      prior: tour.accepted_route_version,
      routes: tour.routes,
      stops: tour.stops,
    });
  }
  function describeRouteStopChanges(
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
  function describeRouteRemovals(changes: string[], prior: RouteRow[], rows: RouteRow[]) {
    for (const old of prior)
      if (!rows.some((row) => row.property_id === old.property_id))
        changes.push(`${text(old.name, "Saved property")}: removed`);
  }
  function routeChanges() {
    if (!composer) return [];
    const prior = composer.base?.stops || [],
      changes: string[] = [];
    let order = 0;
    for (const row of composer.rows) {
      const seq = row.stop_state === "active" ? ++order : null;
      const old = prior.find((stop) => stop.property_id === row.property_id);
      const name = text(row.name, text(knownProperty(row.property_id)?.name, "Saved property"));
      describeRouteStopChanges(changes, row, old, name, seq);
    }
    describeRouteRemovals(changes, prior, composer.rows);
    for (const role of ["start", "end"])
      if (JSON.stringify(composer.endpointBaseline?.[role]) !== JSON.stringify(endpointValues()[role]))
        changes.push(`${role === "start" ? "Start" : "End"} endpoint changed`);
    return changes;
  }
  function editableComposer() {
    return (
      composer &&
      !navigationBusy &&
      !createPending &&
      !createBusy &&
      !composer.busy &&
      !composer.saved &&
      composer.phase === "ready" &&
      !composer.plan
    );
  }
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
  function rememberEdit() {
    if (!composer) return;
    composer.undo = {
      rows: composer.rows.map((row) => ({ ...row })),
      endpoints: composer.endpointDraft || endpointValues(),
    };
    composer.dirty = true;
    composer.message = "Unsaved route changes.";
    $<HTMLInputElement>("#route-reviewed").checked = false;
  }
  function localTime(value: unknown) {
    const date = new Date(String(value));
    if (!value || !Number.isFinite(date.getTime())) return "";
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }
  function moveComposerStop(source: string, target: string) {
    if (!editableComposer() || !composer) return;
    const rows = reorderFlexibleStops(composer.rows, source, target);
    if (rows === composer.rows) return;
    rememberEdit();
    composer.rows = rows;
    renderComposer();
  }
  function composerControlValue(type: string, control: HTMLInputElement | HTMLSelectElement) {
    if (type === "checkbox" && "checked" in control) return control.checked;
    if (type === "number") return control.value === "" ? NaN : Number(control.value);
    if (type === "datetime-local") return control.value ? new Date(control.value).toISOString() : null;
    return control.value;
  }
  function composerStopField(
    composer: Composer,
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
    const locked = composer.base?.stops.find((old) => old.property_id === row.property_id)?.locked_appointment;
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
        const focused = document.activeElement === button;
        if (target) moveComposerStop(row.property_id, target.property_id);
        if (focused) {
          const moved = [...list.querySelectorAll<HTMLElement>(":scope > *")].find(
            (item) => item.dataset.propertyId === row.property_id,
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
  function renderComposer() {
    stopDrag?.destroy();
    stopDrag = null;
    const current = composer;
    if (!current || !state.tour?.routes?.length) return;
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
        node("strong", text(row.name, text(knownProperty(row.property_id)?.name, "Saved property"))),
      );
      item.append(
        head,
        node("p", text(row.address, text(knownProperty(row.property_id)?.address, "Address unavailable")), "hint"),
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
    stopDrag = mountStopDrag(list, { editable: () => Boolean(editableComposer()), move: moveComposerStop });
    renderComposerSummary();
    mountPropertyPanel({ tour: { ...state.tour, stops: current.rows }, request });
  }
  function renderComposerChanges() {
    if (!editableComposer()) {
      stopDrag?.destroy();
      stopDrag = null;
    }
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
    else badge.textContent = state.tour?.route_version_state === "accepted" ? "Accepted" : "Draft";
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
    if (!composer) return;
    renderComposerChanges();
    renderComposerStatus(composer);
    $<HTMLButtonElement>("#add-cart-stops").disabled = !editableComposer() || !state.selectedIds.length;
    $<HTMLDetailsElement>("#route-endpoint-editor").hidden = !composer.base;
    for (const control of document.querySelectorAll<HTMLInputElement>("#route-endpoint-editor input"))
      control.disabled = !editableComposer();
    $<HTMLButtonElement>("#undo-route").hidden = !composer.undo || !editableComposer();
    $<HTMLButtonElement>("#save-composer").disabled =
      !editableComposer() || !composer.dirty || !composer.rows.some((row) => row.stop_state === "active");
    $<HTMLButtonElement>("#reconcile-composer").hidden = composer.phase !== "unknown";
    $<HTMLButtonElement>("#retry-composer").hidden = composer.phase !== "reconciled";
    $<HTMLButtonElement>("#reload-composer").hidden =
      state.tour?.route_version_state === "draft" &&
      !["stale", "refused", "session-changed"].includes(composer.phase) &&
      !(composer.saved && !digest(composer.reviewDigest));
    $<HTMLButtonElement>("#reload-composer").disabled =
      navigationBusy || composer.busy || composer.phase === "unknown" || composer.phase === "reconciled";
    $<HTMLInputElement>("#route-reviewed").disabled =
      navigationBusy ||
      Boolean(createPending) ||
      composer.busy ||
      composer.dirty ||
      composer.phase !== "ready" ||
      !composer.saved ||
      !digest(composer.reviewDigest);
    $<HTMLButtonElement>("#accept-route").hidden = state.tour?.route_version_state !== "draft";
    $<HTMLButtonElement>("#accept-route").disabled =
      navigationBusy ||
      Boolean(createPending) ||
      !composer.saved ||
      composer.dirty ||
      composer.busy ||
      composer.phase !== "ready" ||
      !$<HTMLInputElement>("#route-reviewed").checked ||
      !digest(composer.reviewDigest);
  }
  function addCartStops() {
    const current = composer;
    if (!editableComposer() || !current) return;
    const added = state.selectedIds.filter((propertyId) => !current.rows.some((row) => row.property_id === propertyId));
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
      const property = knownProperty(property_id);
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
  function validatedRouteRows(current: Composer) {
    let sequence = 0;
    const labels = new Set<string | null>();
    const rows = current.rows.map((row) => {
      const active = row.stop_state === "active",
        label = active ? String(row.route_label).trim() : null;
      if (active && (!/^[A-Za-z0-9]{1,3}$/.test(String(label)) || labels.has(label)))
        throw new Error("Use a unique route label of 1–3 letters or numbers for each active stop.");
      labels.add(label);
      if (
        ![row.dwell_minutes, row.buffer_minutes].every(
          (value) => Number.isInteger(value) && value >= 0 && value <= 1440,
        )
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
  function appendRouteStopSteps(plan: Plan, base: Composer["base"], row: RouteRow, assertion: string) {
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

  async function saveComposer() {
    if (!editableComposer() || !composer?.dirty) return;
    const current = composer;
    current.busy = true;
    renderComposerSummary();
    try {
      const rows = validatedRouteRows(current);
      const base = current.base,
        latest = state.tour?.routes?.[0];
      const plan: Plan = {
        kind: "save",
        tourId: current.tourId,
        routeId: base ? null : state.tour?.route_version_id,
        steps: [],
        index: 0,
      };
      if (base)
        plan.steps.push({
          path: "/api/tours/route-draft",
          body: {
            idempotency_key: uuid(),
            tour_id: current.tourId,
            route_version: Number(latest?.route_version || state.tour?.route_version || 1) + 1,
            base_route_version_id: base.id,
            expected_route_version: base.route_version,
            start_point: endpoint("start", "edit-"),
            end_point: endpoint("end", "edit-"),
          },
          resultField: "route_version_id",
        });
      // eslint-disable-next-line no-restricted-syntax -- Route preparation visits the finite rows array 1 time and hashes each visible stop at most 1 time.
      for (const row of rows) {
        // Bind the candidate facts visible to the operator; unknown access remains unknown.
        const assertion =
          row.assertion_set_digest ||
          (await sha256(
            JSON.stringify({
              property_id: row.property_id,
              candidate: knownProperty(row.property_id) || { name: row.name, address: row.address },
            }),
          ));
        appendRouteStopSteps(plan, base, row, assertion);
      }
      current.rows = rows;
      current.plan = plan;
      persistPending();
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
      if (composer === current) renderComposer();
    }
  }
  function verifyComposerResult(plan: Plan, detail: Tour) {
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
  function showComposerResult(current: Composer, plan: Plan, detail: Tour) {
    if (composer === current) {
      state.tour = detail;
      if (plan.kind === "accept") {
        initComposer(detail);
        composer.message = "Route accepted. Later edits create a new version.";
      } else {
        current.routeId = detail.route_version_id;
        current.prior = Number(detail.accepted_route_version || 0);
        current.snapshot = routeSnapshot(detail);
        current.reviewDigest = detail.routes?.[0]?.acceptance_digest || "";
        current.rows = routeRows(detail);
      }
      $<HTMLInputElement>("#route-reviewed").checked = false;
      renderTour();
    }
  }

  function bindComposerStep(plan: Plan, step: Step) {
    if (step.path === "/api/tours/route-stop") step.body.route_version_id = plan.routeId;
    if (step.path === "/api/tours/route-stop-transition") {
      step.body.new_route_version_id = plan.routeId;
      step.body.new_route_stop_id = plan.steps[Number(step.stopIndex)]?.result;
    }
  }

  function recordComposerStep(plan: Plan, step: Step, data: Data) {
    const result = data[step.resultField];
    if (!id(result)) throw new Error("outcome_unknown");
    step.result = result;
    if (step.path === "/api/tours/route-draft") {
      plan.routeId = step.result;
      // The route-draft step body holds the endpoint() points this editor built.
      routeEndpoints.set(plan.tourId, { start: step.body.start_point as Point, end: step.body.end_point as Point });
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
        if (composer === current) renderComposerSummary();
        persistPending();
        const data = await post(step.path, step.body, current.sessionBinding);
        recordComposerStep(plan, step, data);
      }
      const detail = await composerDetail(plan.tourId);
      verifyComposerResult(plan, detail);
      current.plan = null;
      current.phase = "ready";
      current.dirty = false;
      current.saved = plan.kind !== "accept";
      current.undo = null;
      persistPending();
      current.message =
        plan.kind === "accept"
          ? "Route accepted. Later edits create a new version."
          : "Draft saved. Review every changed order and exclusion, then accept the route.";
      showComposerResult(current, plan, detail);
    } catch (error) {
      if (current.sessionBinding !== sessionBinding) {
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
      persistPending();
    }
  }
  async function acceptComposer() {
    if (
      !composer ||
      navigationBusy ||
      createPending ||
      !composer.saved ||
      composer.dirty ||
      composer.busy ||
      composer.phase !== "ready" ||
      !$<HTMLInputElement>("#route-reviewed").checked ||
      !digest(composer.reviewDigest)
    )
      return;
    const current = composer;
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
            idempotency_key: uuid(),
          },
        },
      ],
    };
    persistPending();
    await runComposerPlan(current);
    current.busy = false;
    if (composer === current) renderComposer();
  }
  function renderTour() {
    const tour = state.tour;
    if (!tour) return;
    $("#empty-state").hidden = true;
    $("#tour-panel").hidden = false;
    $("#tour-name").textContent = tourDisplayName(tour.name);
    $("#tour-name").title = text(tour.name, "Untitled tour");
    $("#tour-state").textContent = text(tour.status, "Draft");
    $("#tour-meta").textContent = tourMetaLine(tour);
    $("#route-version").textContent = text(
      tour.route_version_label,
      tour.route_version_id ? "Current version" : "No route version",
    );
    $<HTMLButtonElement>("#save-route").hidden = tour.route_version_state !== "accepted";
    $<HTMLButtonElement>("#reorder-route").hidden = tour.route_version_state !== "draft";
    $<HTMLButtonElement>("#accept-route").hidden = tour.route_version_state !== "draft";
    if (!state.cheatDirty || state.cheatDraftTourId !== tour.id) {
      $<HTMLTextAreaElement>("#cheat-content").value = cheatSheetText(tour.cheat_sheet?.content);
      sheetGenerated = generatedSheet(tour.cheat_sheet?.content);
      $("#sheet-generated").textContent = sheetGenerated;
      $("#sheet-history").replaceChildren();
      $("#sheet-history-status").textContent = "";
      state.cheatDirty = false;
      state.cheatDraftTourId = tour.id;
      state.cheatDraftRevision = null;
    }
    if (sheetPending?.tourId === tour.id && (!state.cheatDirty || state.cheatDraftTourId !== tour.id)) {
      $<HTMLTextAreaElement>("#cheat-content").value = sheetPending.draft;
      state.cheatDirty = true;
      state.cheatDraftTourId = tour.id;
      state.cheatDraftRevision = sheetPending.body.expected_revision_number;
    }
    renderSheetRecovery();
    renderTourAction();
    const list = $("#route-stops");
    list.replaceChildren();
    for (const stop of stops()) {
      const row = document.createElement("li");
      row.className = "stop";
      row.dataset.stopId = text(stop.id);
      const label = document.createElement("span");
      label.textContent = text(
        stop.label,
        text(stop.name, readOnly ? text(stop.property_name, "Tour stop") : "Tour stop"),
      );
      const controls = document.createElement("span");
      for (const [word, delta] of readOnly
        ? []
        : ([
            ["Up", -1],
            ["Down", 1],
          ] as const)) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = word;
        button.addEventListener("click", () => moveStop(stop.id, delta));
        controls.append(button);
      }
      row.append(label, controls);
      list.append(row);
    }
    if (!stops().length) list.textContent = "No stops in this route cart.";
    mountPropertyPanel({ tour, request });
    if (composer && tour.routes?.length) renderComposer();
    renderAcceptedItinerary();
    if (readOnly) list.hidden = !$("#accepted-itinerary").hidden || !stops().length;
    else void renderCoordinateReview();
  }
  type Retained = Composer | undefined;
  function canRestoreLibraryTour(retained: Retained) {
    return !state.tour && !retained?.plan && !createPending;
  }
  function isSavedLibraryTour(requestedTour: string | null, saved: unknown) {
    return (
      !requestedTour &&
      !dealContext &&
      !state.tour &&
      prop(saved, "scope") === sessionBinding &&
      state.tours.some((tour) => tour.id === prop(saved, "tour_id"))
    );
  }
  function renderLoadedLibrary(data: { tours?: unknown }, loadingRevision: number | undefined) {
    libraryReady = true;
    if (!readOnly) {
      restoreOtherWrites();
      renderTourAction();
    }
    $<HTMLButtonElement>("#retry-library").hidden = true;
    if (!createPending && readPending()?.create) {
      createPending = readPending()?.create ?? null;
      createPhase = "unknown";
      $<HTMLDetailsElement>("#create-tour-panel").open = true;
      $("#create-tour-state").textContent =
        "Creation outcome unknown after reload. Reconcile before retrying the retained request.";
      renderCreate();
    }
    const rows: unknown[] = Array.isArray(data.tours) ? data.tours : [];
    const visible = rows.filter(
      (tour) => id(prop(tour, "id")) && (!dealContext || prop(tour, "deal_id") === dealContext),
    );
    // The library read checked every row's id; rows follow the Engine tour summary contract.
    state.tours = visible as TourSummary[];
    renderLibrary();
    if ($("#tour-recovery").hidden) status("Tour library ready.", loadingRevision);
  }

  function showLibraryFailure(loadingRevision: number | undefined) {
    const message = "The tour library did not load. Try again.";
    if (!libraryReady) $("#empty-copy").textContent = message;
    $<HTMLButtonElement>("#retry-library").hidden = false;
    status(message, loadingRevision);
  }
  function canRestorePendingLibraryTour(retained: Retained) {
    return canRestoreLibraryTour(retained) && (sheetPending || tourAction);
  }
  function canRestoreComposer(retained: Retained): retained is Composer {
    return Boolean(!composer && retained?.plan && id(retained.tourId));
  }
  async function loadLibrary() {
    if (state.sessionInvalidated) return;
    const loadingRevision = status("Loading tours…");
    try {
      await request("/auth/session");
    } catch {
      state.userRef = null;
    }
    if (state.sessionInvalidated) return;
    let data: { tours?: unknown };
    try {
      data = await observeDocRead("tourLibrary", [], () => request<{ tours?: unknown }>("/api/tours/library"));
      if (!Array.isArray(data.tours) || !data.tours.every((tour) => id(tour?.id))) throw new Error("read_invalid");
    } catch (error) {
      if (state.sessionInvalidated) throw error;
      showLibraryFailure(loadingRevision);
      throw error;
    }
    renderLoadedLibrary(data, loadingRevision);
    const retained = readPending()?.composer;
    if (canRestoreComposer(retained)) {
      restoredTourId = retained.tourId;
      renderCreate();
      status("An unresolved route request must be reconciled before another Tour can be edited.");
      await loadTour(restoredTourId);
    }
    if (canRestorePendingLibraryTour(retained)) await loadTour(String(sheetPending?.tourId || tourAction?.tourId));
    if (canRestoreLibraryTour(retained)) {
      const requestedTour = new URLSearchParams(window.location.search).get("tour");
      if (id(requestedTour)) await loadTour(requestedTour, { requireComposerDetail: true });
      const saved = readTabJson("doctorcre-itinerary-tour-v1");
      if (isSavedLibraryTour(requestedTour, saved)) {
        try {
          await loadTour(String(prop(saved, "tour_id")), { requireComposerDetail: true });
        } catch {
          status("Saved Tour temporarily unavailable.");
        }
      }
    }
    renderCreate();
  }
  let tourLoadSeq = 0;
  async function readTourDetail(tourId: string) {
    const path = `/api/tours/detail?tour_id=${encodeURIComponent(tourId)}`;
    // eslint-disable-next-line no-restricted-syntax -- Two retries max per Tour detail read while its session is current.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await request<Tour>(path);
      } catch (error) {
        const status = prop(error, "status");
        const header = prop(error, "retryAfter");
        // A local request deadline has already used the Tour loading window.
        if (
          state.sessionInvalidated ||
          !(status === 408 || status === 429 || Number(status) >= 500 || error instanceof TypeError)
        )
          throw error;
        const retryAfter = /^\d+$/.test(String(header ?? ""))
          ? Number(header) * 1000
          : Math.max(0, Date.parse(String(header)) - Date.now()) || 0;
        if (retryAfter > 5_000) throw error;
        const delay = Math.max(retryAfter, 200 * 2 ** attempt * (0.5 + Math.random() * 0.5));
        await new Promise((resolve) => {
          // eslint-disable-next-line no-restricted-syntax -- Two waits max per Tour detail request, each at most five seconds.
          window.setTimeout(resolve, delay);
        });
      }
    }
    return request<Tour>(path);
  }
  function canLoadTour(tourId: string, keepEditorVisible: boolean) {
    if (state.cheatDirty && state.cheatDraftTourId !== tourId) {
      status("Save the current sheet before switching Tours.");
      return false;
    }
    if (
      (sheetPending || sheetConflict || tourAction) &&
      state.tour?.id !== tourId &&
      (sheetPending?.tourId || sheetConflict?.tourId || tourAction?.tourId) !== tourId
    ) {
      status("Reconcile the current Tour request before switching Tours.");
      return false;
    }
    if ((sheetBusy && !keepEditorVisible) || tourAction?.busy) return false;
    if (restoredTourId && restoredTourId !== tourId) {
      status("Reconcile the retained Tour before switching Tours.");
      return false;
    }
    if (navigationBusy || composer?.busy) return false;
    if (composer?.tourId !== tourId && (composer?.dirty || composer?.plan || composer?.busy)) {
      status("Save or reconcile the current route before switching Tours.");
      return false;
    }
    return true;
  }
  function renderTourLoadFailure(error: unknown, reload: () => void) {
    const denied = accessDenied(prop(error, "status")) || prop(error, "message") === "session_changed";
    state.tour = null;
    selectDocRecord(null, null);
    $("#tour-panel").hidden = true;
    $("#empty-state").hidden = true;
    itineraryView?.destroy();
    itineraryView = null;
    $("#accepted-itinerary").hidden = true;
    if (denied) {
      ++state.hydrationSeq;
      state.cart = null;
      state.selectedIds = [];
      $<HTMLTextAreaElement>("#cheat-content").value = "";
      state.cheatDirty = false;
      // Unanswered writes stay bound to the original session for reconciliation.
      if (!composer?.plan) composer = null;
      persistPending();
    }
    status(denied ? "Sign in to reload this Tour." : "Tour detail unavailable. Reload this Tour to try again.");
    const recovery = $("#tour-recovery");
    recovery.replaceChildren();
    recovery.hidden = false;
    if (denied) {
      const control = document.createElement("a");
      control.href = "/auth/login";
      control.dataset.tourSignin = "";
      control.textContent = "Sign in";
      recovery.append(control);
    } else {
      const control = document.createElement("button");
      control.type = "button";
      control.dataset.tourRetry = "";
      control.textContent = "Retry Tour detail";
      control.onclick = reload;
      recovery.append(control);
    }
  }
  function resetTourSelection(tour: Tour, tourId: string) {
    ++state.hydrationSeq;
    if (state.cheatDraftTourId !== tourId) state.cheatDirty = false;
    state.cheatDraftTourId = tourId;
    state.selectedIds = [];
    state.cart = null;
    state.selectionDirty = false;
    state.pendingSelection = null;
    state.undoSelectionIds = null;
    state.selectionTourId = tourId;
    if (readOnly) {
      const accepted = tour.routes?.some((route) => route.accepted);
      $<HTMLDetailsElement>("#internal-cheat-sheet").open = !accepted;
      $<HTMLDetailsElement>("#property-evidence-panel").open = !accepted;
    }
  }
  function showLoadedTour(tour: Tour, tourId: string) {
    const changed = composer && composer.snapshot !== routeSnapshot(tour);
    if (changed && composer && (composer.dirty || composer.plan || composer.busy)) {
      $("#tour-panel").hidden = false;
      status("Saved route changed. Save or reconcile the displayed draft before reloading.");
      return false;
    }
    if (state.tour?.id !== tourId) resetTourSelection(tour, tourId);
    state.tour = tour;
    notify({ type: "deal-tour-opened", id: tour.id });
    selectDocRecord("tour", tour.id);
    if (!readOnly && (!composer || composer.tourId !== tourId || changed)) initComposer(tour);
    restoredTourId = "";
    renderTour();
    renderSelection();
    return true;
  }
  function validateLoadedTour(tour: Tour, tourId: string, requireComposerDetail: boolean) {
    if (tour?.id !== tourId || !Array.isArray(tour.stops)) throw new Error("read_invalid");
    if (!embedded && id(tour.deal_id)) {
      window.location.replace(workspaceUrl(tour.deal_id, tour.id));
      return false;
    }
    if (dealContext && tour.deal_id !== dealContext) throw new Error("tour_not_available");
    if (requireComposerDetail || tour.routes?.length || createPending || restoredTourId) validateDetail(tour, tourId);
    return true;
  }

  function finishTourNavigation(tourId: string) {
    navigationBusy = false;
    if (composer) renderComposer();
    renderCreate();
    if (!sheetBusy && state.cheatDirty && state.tour?.id === tourId)
      $<HTMLTextAreaElement>("#cheat-content").dispatchEvent(new Event("input"));
  }

  async function loadTour(
    tourId: string,
    { requireComposerDetail = false, throwOnFailure = false, keepEditorVisible = false } = {},
  ) {
    if (state.sessionInvalidated) return false;
    if (!canLoadTour(tourId, keepEditorVisible)) return;
    navigationBusy = true;
    if (composer) renderComposer();
    renderCreate();
    const reload = () => void loadTour(tourId, { requireComposerDetail });
    try {
      const seq = ++tourLoadSeq;
      status("Loading tour…");
      $("#tour-recovery").hidden = true;
      if (!keepEditorVisible) $("#tour-panel").hidden = true;
      $("#empty-state").hidden = true;
      const tour = await observeDocRead("tourDetail", [tourId], () => readTourDetail(tourId));
      if (!validateLoadedTour(tour, tourId, requireComposerDetail)) return;
      if (seq !== tourLoadSeq) return;
      if (!showLoadedTour(tour, tourId)) return;
    } catch (error) {
      if (state.sessionInvalidated) return false;
      renderTourLoadFailure(error, reload);
      if (throwOnFailure) throw error;
      return false;
    } finally {
      finishTourNavigation(tourId);
    }
    if (!readOnly) await loadSelectionCart(tourId);
    if (state.tour?.id === tourId) status("Tour ready.");
  }
  function moveStop(stopId: string, delta: number) {
    const list = stops();
    const index = list.findIndex((stop) => stop.id === stopId);
    const destination = index + delta;
    if (index < 0 || destination < 0 || destination >= list.length) return;
    const moving = list[index],
      other = list[destination];
    if (!moving || !other) return;
    [list[index], list[destination]] = [other, moving];
    renderTour();
  }
  async function saveRoute(reorder = false) {
    if (!state.tour) return;
    const tour = state.tour,
      stopIds = stops()
        .filter((stop) => stop.stop_state === "active")
        .map((stop) => stop.id)
        .filter(id);
    await startTourAction(
      reorder ? "/api/tours/route-reorder" : "/api/tours/route-version",
      {
        tour_id: tour.id,
        ...(reorder ? { route_version_id: tour.route_version_id } : {}),
        expected_route_version: Number(tour.route_version || 0),
        stop_ids: stopIds,
        idempotency_key: uuid(),
      },
      "Route version",
      (latest) => latest.route_version === tour.route_version && latest.route_version_id === tour.route_version_id,
    );
  }
  async function saveSheet() {
    cancelSheetAutosave();
    if (!state.tour || sheetRegenerating || sheetBusy || sheetConflict) return;
    const tourId = state.tour.id,
      binding = sessionBinding;
    let confirmed = false;
    sheetBusy = true;
    renderSheetRecovery();
    try {
      if (!sheetPending) {
        const draft = $<HTMLTextAreaElement>("#cheat-content").value,
          baseRevision = state.cheatDirty ? state.cheatDraftRevision : sheetRevision(state.tour);
        const content = { notes: draft, ...(sheetGenerated ? { generated_itinerary: sheetGenerated } : {}) };
        const latest = await request<Tour>(`/api/tours/detail?tour_id=${encodeURIComponent(tourId)}`);
        if (!prepareSheetSave(tourId, binding, draft, content, baseRevision, latest)) return;
      } else {
        await request(`/api/tours/detail?tour_id=${encodeURIComponent(tourId)}`);
        if (sheetPending?.binding !== sessionBinding || binding !== sessionBinding) throw new Error("session_changed");
      }
      const pending = sheetPending;
      if (!pending) return;
      sheetMessage = "Saving…";
      renderSheetRecovery();
      confirmedTourWrite(
        "/api/tours/cheat-sheet/autosave",
        await post("/api/tours/cheat-sheet/autosave", pending.body, pending.binding),
      );
      confirmed = true;
      if (state.tour?.id !== tourId || sheetPending !== pending) return;
      applySheetReceipt(pending);
      sheetMessage = "Internal cheat sheet save confirmed.";
      sheetReadback = loadTour(tourId, { throwOnFailure: true, keepEditorVisible: true });
      await sheetReadback;
      sheetMessage = "Internal cheat sheet save confirmed.";
      status(sheetMessage);
    } catch (error) {
      const recovery = recoverSheetSave(error, confirmed, tourId);
      if (recovery) await recovery;
    } finally {
      finishSheetSave(confirmed, tourId, binding);
    }
  }
  function prepareSheetSave(
    tourId: string,
    binding: string,
    draft: string,
    content: Data,
    baseRevision: number | null,
    latest: Tour,
  ) {
    if (latest.id !== tourId || binding !== sessionBinding) throw new Error("session_changed");
    const revision = sheetRevision(latest);
    if (revision !== baseRevision) {
      sheetConflict = { tourId, current: latest };
      sheetMessage = "The sheet changed. Review the current revision; your draft is kept.";
      return false;
    }
    sheetPending = {
      tourId,
      binding,
      draft,
      body: { tour_id: tourId, content, expected_revision_number: revision, idempotency_key: uuid() },
    };
    persistOtherWrites();
    return true;
  }
  function recoverSheetSave(error: unknown, confirmed: boolean, tourId: string) {
    if (state.sessionInvalidated || prop(error, "message") === "session_changed") return;
    if (confirmed) {
      sheetMessage = "The save was confirmed. The current sheet could not be refreshed; retry Refresh.";
      status(sheetMessage);
      return;
    }
    if (prop(error, "status") === 409) {
      sheetPending = null;
      persistOtherWrites();
      return currentSheetConflict(tourId);
    }
    recordSheetSaveFailure(error);
  }
  function recordSheetSaveFailure(error: unknown) {
    const status = prop(error, "status");
    if (
      prop(error, "writeRefusal") &&
      status !== 408 &&
      status !== 429 &&
      !(sheetPending?.uncertain && accessDenied(status))
    ) {
      sheetPending = null;
      persistOtherWrites();
      sheetMessage = "The save was refused. Your draft is kept; review the record before saving.";
    } else {
      if (sheetPending) {
        sheetPending.uncertain = true;
        persistOtherWrites();
      }
      sheetMessage = sheetPending
        ? accessDenied(status)
          ? "The earlier save outcome is still unknown. This retry was denied; restore access before checking the retained request."
          : "Save outcome unknown. Check save outcome replays the retained draft, version and key."
        : "The current sheet could not be read. Your draft is kept; try saving again.";
    }
  }
  function applySheetReceipt(pending: SheetPending) {
    sheetPending = null;
    persistOtherWrites();
    const revision = pending.body.expected_revision_number + 1;
    if (state.tour)
      state.tour = { ...state.tour, cheat_sheet: { content: pending.body.content, revision_number: revision } };
    state.cheatDirty = $<HTMLTextAreaElement>("#cheat-content").value !== pending.draft;
    state.cheatDraftRevision = state.cheatDirty ? revision : null;
  }
  function finishSheetSave(confirmed: boolean, tourId: string, binding: string) {
    sheetReadback = null;
    sheetBusy = false;
    if (!state.sessionInvalidated) renderSheetRecovery();
    if (confirmed && state.cheatDirty && state.tour?.id === tourId && binding === sessionBinding) {
      $<HTMLTextAreaElement>("#cheat-content").dispatchEvent(new Event("input"));
    }
  }
  async function action(work: () => Promise<unknown>) {
    try {
      await work();
    } catch {
      if (!state.sessionInvalidated) status("The request could not be completed.");
    }
  }
  // Versioned route and cheat-sheet writes ignore a second click while a write to the same record is in flight.
  const writesInFlight = new Set<string>();
  const exclusive = (record: string, work: () => Promise<unknown>) => () => {
    if (writesInFlight.has(record)) return;
    writesInFlight.add(record);
    return action(work).finally(() => writesInFlight.delete(record));
  };
  $<HTMLFormElement>("#create-tour-form").addEventListener("submit", (event) => {
    event.preventDefault();
    void createTour();
  });
  $<HTMLButtonElement>("#reconcile-create").addEventListener(
    "click",
    () =>
      void action(async () => {
        if (!createPending || createBusy || createPhase !== "unknown") return;
        createBusy = true;
        renderCreate();
        try {
          await loadLibrary();
          createPhase = "reconciled";
          $("#create-tour-state").textContent =
            "Tour library checked. Retry the same creation request to confirm its Tour without creating a duplicate.";
        } catch {
          $("#create-tour-state").textContent =
            "Creation reconciliation failed. Retry reconciliation; no creation was resent.";
        } finally {
          createBusy = false;
          renderCreate();
        }
      }),
  );
  $<HTMLButtonElement>("#add-cart-stops").addEventListener("click", addCartStops);
  $<HTMLButtonElement>("#save-composer").addEventListener("click", () => void saveComposer());
  for (const control of document.querySelectorAll("#route-endpoint-editor input"))
    control.addEventListener("input", () => {
      if (!editableComposer() || !composer) return;
      composer.endpointDraft ??= composer.endpointBaseline;
      rememberEdit();
      composer.endpointDraft = endpointValues();
      renderComposerSummary();
    });
  $<HTMLButtonElement>("#undo-route").addEventListener("click", () => {
    const undo = composer?.undo;
    if (!editableComposer() || !composer || !undo) return;
    composer.rows = undo.rows;
    for (const role of ["start", "end"])
      for (const field of ["latitude", "longitude", "source"])
        $<HTMLInputElement>(`#edit-${role}-${field}`).value = String(undo.endpoints[role]?.[field]);
    composer.endpointDraft = endpointValues();
    composer.undo = null;
    composer.dirty = true;
    composer.message = "Last route edit undone. Save to keep this draft.";
    renderComposer();
  });
  $<HTMLInputElement>("#route-reviewed").addEventListener("change", renderComposerSummary);
  $<HTMLButtonElement>("#retry-library").addEventListener("click", async () => {
    $<HTMLButtonElement>("#retry-library").disabled = true;
    try {
      await loadLibrary();
    } catch (error) {
      reportTourReadFailure("retry library", error);
    } finally {
      $<HTMLButtonElement>("#retry-library").disabled = false;
    }
  });
  $<HTMLButtonElement>("#reload-composer").addEventListener(
    "click",
    () =>
      void action(async () => {
        if (!composer || navigationBusy || composer.busy || ["unknown", "reconciled"].includes(composer.phase)) return;
        const current = composer,
          plan = current.plan;
        current.busy = true;
        renderComposer();
        try {
          const detail = await composerDetail(current.tourId);
          if (composer !== current || current.plan !== plan) return;
          if (
            plan?.kind === "save" &&
            plan.routeId &&
            plan.index < plan.steps.length &&
            detail.routes?.some((route) => route.id === plan.routeId)
          ) {
            current.phase = "reconciled";
            current.saved = false;
            current.message =
              "Partial route assembly checked. Resume the retained request to finish stops and transitions before review.";
            return;
          }
          current.plan = null;
          persistPending();
          state.tour = detail;
          initComposer(detail);
          composer.message = "Saved route reloaded. Local edits were discarded.";
          renderTour();
        } finally {
          current.busy = false;
          renderComposer();
        }
      }),
  );
  $<HTMLButtonElement>("#reconcile-composer").addEventListener(
    "click",
    () =>
      void action(async () => {
        if (!composer || composer.busy || composer.phase !== "unknown") return;
        const current = composer;
        current.busy = true;
        renderComposerSummary();
        try {
          const detail = await composerDetail(current.tourId);
          const plan = current.plan;
          if (plan?.kind === "accept" && detail.routes?.some((route) => route.id === plan.routeId && route.accepted)) {
            current.plan = null;
            persistPending();
            state.tour = detail;
            initComposer(detail);
            composer.message = "Reconciled: this route was accepted. No duplicate acceptance was sent.";
            renderTour();
          } else {
            current.phase = "reconciled";
            current.message =
              "Saved route checked. The write outcome still needs confirmation. Retry the retained request with the same keys.";
          }
        } catch {
          current.message = "Reconciliation read failed. Retry reconciliation; no write has been resent.";
        } finally {
          current.busy = false;
          renderComposerSummary();
        }
      }),
  );
  $<HTMLButtonElement>("#retry-composer").addEventListener(
    "click",
    () =>
      void action(async () => {
        if (!composer || composer.busy || composer.phase !== "reconciled" || !composer.plan) return;
        const current = composer;
        current.busy = true;
        renderComposerSummary();
        await runComposerPlan(current);
        current.busy = false;
        renderComposer();
      }),
  );
  $<HTMLFormElement>("#property-search-form").addEventListener("submit", (event) => {
    event.preventDefault();
    void searchProperties();
  });
  const invalidateSearch = () => {
    ++state.searchSeq;
    state.searchItems = [];
    state.searchCursor = null;
    state.searchKey = null;
    state.searchCompleted = false;
    renderSearchResults();
    $("#search-state").textContent = "Filters changed. Find properties to see matching candidates.";
  };
  $<HTMLFormElement>("#property-search-form").addEventListener("input", invalidateSearch);
  $<HTMLFormElement>("#property-search-form").addEventListener("change", invalidateSearch);
  $<HTMLButtonElement>("#clear-search").addEventListener("click", () => {
    $<HTMLFormElement>("#property-search-form").reset();
    void searchProperties();
  });
  $<HTMLButtonElement>("#more-properties").addEventListener("click", () => void searchProperties(true));
  $<HTMLButtonElement>("#save-selection").addEventListener("click", () => void saveSelection());
  $<HTMLButtonElement>("#undo-selection").addEventListener("click", () => {
    if (!state.undoSelectionIds) return;
    state.selectedIds = state.undoSelectionIds;
    state.undoSelectionIds = null;
    state.selectionDirty = true;
    state.pendingSelection = null;
    renderSearchResults();
    $("#selection-state").textContent = "Selection change undone. Save to keep this version.";
  });
  for (const node of document.querySelectorAll<HTMLElement>("#territory-visual .county")) {
    node.setAttribute("tabindex", "0");
    node.setAttribute("role", "button");
    const activate = () => {
      $<HTMLSelectElement>("#property-county").value = String(node.dataset.county);
      void searchProperties();
    };
    node.addEventListener("click", activate);
    node.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        activate();
      }
    });
    node.addEventListener("mouseenter", () => {
      for (const item of document.querySelectorAll<HTMLElement>("#property-results .property-result"))
        item.classList.toggle("county-highlight", item.dataset.county === node.dataset.county);
    });
    node.addEventListener("mouseleave", () => {
      for (const item of document.querySelectorAll("#property-results .property-result"))
        item.classList.remove("county-highlight");
    });
  }
  $<HTMLButtonElement>("#refresh").addEventListener("click", () => void action(loadLibrary));
  $<HTMLButtonElement>("#save-route").addEventListener(
    "click",
    exclusive("route", () => saveRoute(false)),
  );
  $<HTMLButtonElement>("#reorder-route").addEventListener(
    "click",
    exclusive("route", () => saveRoute(true)),
  );
  $<HTMLButtonElement>("#accept-route").addEventListener(
    "click",
    exclusive("route", async () => {
      if (state.tour?.routes?.length) return acceptComposer();
      const tour = state.tour;
      if (!tour?.route_version_id || !digest(tour.route_acceptance_digest)) return;
      await startTourAction(
        "/api/tours/route-accept",
        {
          route_version_id: tour.route_version_id,
          expected_prior_route_version: Number(tour.accepted_route_version || 0),
          acceptance_digest: tour.route_acceptance_digest,
          idempotency_key: uuid(),
        },
        "Route acceptance",
        (latest) =>
          latest.route_version_id === tour.route_version_id &&
          latest.accepted_route_version === tour.accepted_route_version,
      );
    }),
  );
  $<HTMLButtonElement>("#regenerate-sheet").addEventListener(
    "click",
    () =>
      void action(async () => {
        if (!canRegenerateSheet() || !state.tour) return;
        const tourId = state.tour.id,
          binding = sessionBinding;
        sheetRegenerating = true;
        cancelSheetAutosave();
        renderSheetRecovery();
        try {
          const latest = await request<Tour>(`/api/tours/detail?tour_id=${encodeURIComponent(tourId)}`);
          if (state.tour?.id !== tourId || binding !== sessionBinding || state.sessionInvalidated) return;
          const generated = itinerarySheetText(latest);
          if (!generated) throw new Error("No accepted itinerary is available. Your notes are kept.");
          if (
            new TextEncoder().encode(
              JSON.stringify({ notes: $<HTMLTextAreaElement>("#cheat-content").value, generated_itinerary: generated }),
            ).length > 32768
          )
            throw new Error("The itinerary is too long for one sheet. Your notes are kept.");
          sheetGenerated = generated;
          $("#sheet-generated").textContent = generated;
          $<HTMLTextAreaElement>("#cheat-content").dispatchEvent(new Event("input"));
        } catch {
          if (state.tour?.id === tourId && binding === sessionBinding && !state.sessionInvalidated) {
            if (state.cheatDirty && state.cheatDraftTourId === tourId)
              $<HTMLTextAreaElement>("#cheat-content").dispatchEvent(new Event("input"));
            sheetMessage = "The current itinerary could not be read. Your notes are kept.";
            status(sheetMessage);
          }
        } finally {
          sheetRegenerating = false;
          renderSheetRecovery();
        }
      }),
  );
  $<HTMLButtonElement>("#read-sheet-history").addEventListener(
    "click",
    () =>
      void action(async () => {
        const tourId = state.tour?.id,
          binding = sessionBinding;
        if (!tourId || state.sessionInvalidated) return;
        $("#sheet-history-status").textContent = "Reading saved revisions…";
        try {
          const revisions = sheetHistory(
            await request(`/api/tours/cheat-sheet/history/v1?tour_id=${encodeURIComponent(tourId)}`),
          );
          if (state.tour?.id !== tourId || binding !== sessionBinding || state.sessionInvalidated) return;
          const container = $("#sheet-history");
          container.replaceChildren();
          for (const revision of revisions) {
            const row = document.createElement("details"),
              heading = document.createElement("summary"),
              content = document.createElement("pre");
            heading.textContent = `Revision ${revision.revision_number}`;
            content.textContent = [generatedSheet(revision.content), cheatSheetText(revision.content)]
              .filter(Boolean)
              .join("\n\n");
            row.append(heading, content);
            container.append(row);
          }
          $("#sheet-history-status").textContent = revisions.length
            ? "Latest 100 revisions. Opening a revision does not change your draft."
            : "No saved revisions.";
        } catch {
          if (binding === sessionBinding && !state.sessionInvalidated)
            $("#sheet-history-status").textContent = "Saved revisions are unavailable. Try reading them again.";
        }
      }),
  );
  const saveSheetExclusively = exclusive("sheet", saveSheet);
  $<HTMLTextAreaElement>("#cheat-content").addEventListener("compositionstart", () => {
    sheetComposing = true;
    cancelSheetAutosave();
    renderSheetRecovery();
  });
  $<HTMLTextAreaElement>("#cheat-content").addEventListener("compositionend", () => {
    sheetComposing = false;
    $<HTMLTextAreaElement>("#cheat-content").dispatchEvent(new Event("input"));
  });
  $<HTMLTextAreaElement>("#cheat-content").addEventListener("input", (event) => {
    if (sheetPending?.uncertain) return;
    cancelSheetAutosave();
    if (!state.cheatDirty) {
      try {
        state.cheatDraftRevision = sheetRevision(state.tour);
      } catch {
        state.cheatDraftRevision = null;
      }
    }
    state.cheatDirty = true;
    state.cheatDraftTourId = state.tour?.id || "";
    sheetMessage = "";
    renderSheetRecovery();
    const tourId = state.tour?.id,
      binding = sessionBinding;
    if (!id(tourId) || !binding || sheetConflict || sheetComposing || prop(event, "isComposing")) return;
    const autosave = async () => {
      sheetAutosaveTimer = null;
      if (
        state.cheatDraftTourId !== tourId ||
        sessionBinding !== binding ||
        !state.cheatDirty ||
        sheetPending ||
        sheetConflict ||
        sheetBusy
      )
        return;
      if (navigationBusy || !state.tour) return;
      if (state.tour.id !== tourId) return;
      const editor = $<HTMLTextAreaElement>("#cheat-content"),
        selection =
          document.activeElement === editor
            ? {
                start: editor.selectionStart,
                end: editor.selectionEnd,
                direction: editor.selectionDirection,
                scroll: editor.scrollTop,
              }
            : null;
      let focused: EventTarget | null = document.activeElement === document.body ? null : document.activeElement;
      const rememberFocus = (event: FocusEvent) => {
        focused = event.target === document.body ? null : event.target;
      };
      document.addEventListener("focusin", rememberFocus);
      try {
        await saveSheetExclusively();
      } finally {
        document.removeEventListener("focusin", rememberFocus);
      }
      if (
        sessionBinding === binding &&
        state.cheatDraftTourId === tourId &&
        document.activeElement === document.body &&
        focused instanceof HTMLElement &&
        focused.isConnected &&
        !focused.matches(":disabled") &&
        focused.getClientRects().length
      ) {
        focused.focus({ preventScroll: true });
        if (focused === editor && selection) {
          editor.setSelectionRange(selection.start, selection.end, selection.direction);
          editor.scrollTop = selection.scroll;
        }
      }
    };
    // eslint-disable-next-line no-restricted-syntax -- Cheat-sheet autosave keeps one 1-second callback after input; cancelSheetAutosave replaces it and failure requires another edit or explicit retry.
    sheetAutosaveTimer = setTimeout(autosave, 1000);
  });
  function prepareSheetPrint() {
    const output = document.querySelector<HTMLElement>("#cheat-print");
    if (!output) return false;
    output.replaceChildren();
    document.body.append(output);
    const tour = state.tour;
    const panel = document.querySelector<HTMLElement>("#tour-panel");
    if (!tour || !panel || panel.hidden || state.cheatDraftTourId !== tour.id) return false;
    const draft = state.cheatDirty || sheetPending || sheetConflict;
    const revision = tour.cheat_sheet?.revision_number;
    for (const [tag, value] of [
      ["p", "Internal only. Not for client distribution."],
      ["h1", tourDisplayName(tour.name)],
      ["p", tourMetaLine(tour)],
      [
        "p",
        draft
          ? "Unsaved draft"
          : typeof revision === "number" && Number.isSafeInteger(revision) && revision > 0
            ? `Saved revision ${revision}`
            : "Not saved",
      ],
      ["pre", $<HTMLTextAreaElement>("#cheat-content").value || "No internal notes recorded."],
    ] as const) {
      const node = document.createElement(tag);
      node.textContent = value;
      output.append(node);
    }
    appendSheetSections(output, sheetGenerated || itinerarySheetText(tour));
    return true;
  }
  $<HTMLButtonElement>("#print-sheet").addEventListener("click", () => {
    if (prepareSheetPrint()) window.print();
  });
  window.addEventListener("beforeprint", prepareSheetPrint);
  window.addEventListener("afterprint", () => document.querySelector("#cheat-print")?.replaceChildren());
  window.addEventListener("doctorcre-session-invalidated", invalidateTourSession);
  $<HTMLButtonElement>("#save-sheet").addEventListener("click", saveSheetExclusively);
  $<HTMLButtonElement>("#review-sheet").addEventListener("click", () => {
    if (!sheetConflict?.current || sheetBusy || state.tour?.id !== sheetConflict.tourId) return;
    state.cheatDraftRevision = sheetRevision(sheetConflict.current);
    if (state.tour) state.tour = { ...state.tour, cheat_sheet: sheetConflict.current.cheat_sheet };
    sheetConflict = null;
    sheetMessage = "Current sheet reviewed. Your draft is ready to save as a new revision.";
    renderSheetRecovery();
  });
  $<HTMLButtonElement>("#refresh-sheet-conflict").addEventListener(
    "click",
    () => void action(() => currentSheetConflict(String(state.tour?.id))),
  );
  $<HTMLButtonElement>("#retry-tour-action").addEventListener("click", () => void sendTourAction());
  $<HTMLButtonElement>("#restore-sheet").addEventListener(
    "click",
    exclusive("sheet", async () => {
      const tour = state.tour,
        revision = tour?.cheat_sheet?.restore_revision_id;
      if (!tour || !id(revision) || sheetPending || sheetConflict) return;
      await startTourAction(
        "/api/tours/cheat-sheet/restore",
        {
          tour_id: tour.id,
          restore_revision_id: revision,
          expected_revision_number: sheetRevision(tour),
          idempotency_key: uuid(),
        },
        "Sheet restoration",
        (latest) => sheetRevision(latest) === sheetRevision(tour),
      );
    }),
  );
  window.addEventListener("beforeunload", (event) => {
    const detail = prop(event, "detail");
    if (sheetReadback && !state.cheatDirty && detail && typeof detail === "object") {
      Reflect.set(detail, "readback", sheetReadback);
    }
    if (
      state.selectionDirty ||
      state.cheatDirty ||
      sheetBusy ||
      sheetPending ||
      sheetConflict ||
      tourAction ||
      composer?.dirty ||
      composer?.plan ||
      composer?.busy ||
      createBusy ||
      createPending ||
      (embedded &&
        !state.tour &&
        [...$<HTMLFormElement>("#create-tour-form").querySelectorAll("input")].some(
          (input) => input.value && !["create-subject-id", "create-subject-type"].includes(input.id),
        ))
    ) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
  renderCreate();
  void loadLibrary().catch((error) => reportTourReadFailure("open library", error));
  mountAutoRefresh({
    document,
    window,
    refresh: async () => {
      await loadLibrary();
      const draftOpen =
        stopDrag?.active() ||
        state.selectionDirty ||
        state.pendingSelection ||
        state.selectionSave ||
        state.cheatDirty ||
        sheetPending ||
        sheetConflict ||
        sheetBusy ||
        tourAction ||
        composer?.dirty ||
        composer?.plan ||
        composer?.busy ||
        navigationBusy;
      if (id(state.tour?.id) && !draftOpen) await loadTour(state.tour.id, { keepEditorVisible: true });
    },
  });
})();
