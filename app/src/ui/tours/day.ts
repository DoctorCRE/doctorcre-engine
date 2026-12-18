import { mountAutoRefresh, readWithDeadline, updatedLabel } from "../../../js/auto-refresh.mjs";
import { onDialogClosed } from "../../../js/dialog-lifecycle.js";
import { offlineTourSession, SESSION_EPOCH_KEY, TOUR_SIGN_IN_EPOCH_KEY } from "../../../js/offline-tour-session.js";
import { createDayClient, type DayClient } from "./day-client.ts";
import { createDayRecorder, type RecordingNote } from "./day-recorder.ts";
import { createDayStore, type DayNote, type DayStore, noteState } from "./day-store.ts";
import {
  acceptedRouteFromDetail,
  buildAcceptedRouteState,
  type ItineraryOptions,
  mountAcceptedItinerary,
  type NavigationReader,
} from "./itinerary-map.ts";
import type { TourDetail, TourStop, TourSummary } from "./planner-client.ts";
import { tourDisplayName } from "./tour-format.ts";

type DayWindow = Window & typeof globalThis;
type PrepareOffline = (window: DayWindow, options: { signal?: AbortSignal }) => Promise<void>;
type Itinerary = ReturnType<typeof mountAcceptedItinerary>;
type ShownNote = DayNote | RecordingNote;
const prop = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
const isHTMLElement = (element: Element | null | undefined): element is HTMLElement =>
  element != null && "dataset" in element;

export async function prepareOfflineShell(window: DayWindow, { signal }: { signal?: AbortSignal } = {}) {
  if (!window.navigator.serviceWorker || !window.isSecureContext) throw new Error("offline_app_unavailable");
  const registration = await window.navigator.serviceWorker.register("/tours/day-sw.js", { scope: "/tours/" });
  const worker = registration.installing || registration.waiting || registration.active;
  if (!worker) throw new Error("offline_app_unavailable");
  if (worker.state !== "activated")
    await new Promise<void>((resolve, reject) => {
      const check = () => {
        if (!["activated", "redundant"].includes(worker.state)) return;
        worker.removeEventListener("statechange", check);
        if (worker.state === "activated") resolve();
        else reject(new Error("offline_app_unavailable"));
      };
      worker.addEventListener("statechange", check);
      check();
    });
  await new Promise<void>((resolve, reject) => {
    const channel = new window.MessageChannel();
    const finish = (ready: boolean) => {
      channel.port1.close();
      signal?.removeEventListener("abort", cancel);
      if (ready) resolve();
      else reject(new Error("offline_app_unavailable"));
    };
    const cancel = () => finish(false);
    channel.port1.onmessage = (event) => finish(prop(event.data, "ready") === true);
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) {
      cancel();
      return;
    }
    worker.postMessage({ type: "doctorcre-prepare-tour-shell" }, [channel.port2]);
  });
}

function captureBinding(tour: TourDetail | null, selected: string | null, scope: string | null) {
  const uuid = (value: unknown): value is string =>
    typeof value === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
  const routes = tour?.routes?.filter((route) => route.accepted === true) || [];
  if (!tour || !scope || !uuid(tour.id) || !boundClientId(tour) || routes.length !== 1 || !uuid(routes[0]?.id))
    return null;
  const route = acceptedRouteFromDetail(tour);
  if (!route?.stops.every((stop) => uuid(stop.route_stop_id) && uuid(stop.property_id))) return null;
  try {
    buildAcceptedRouteState(route, { mode: "tour" });
  } catch (error) {
    if (prop(error, "name") !== "RouteStateError")
      console.warn("Could not check the Tour recording route", { name: prop(error, "name") });
    return null;
  }
  const stop = route.stops.find((stop) => stop.route_stop_id === selected);
  return stop
    ? {
        scope,
        tour_id: tour.id,
        client_id: boundClientId(tour),
        property_id: stop.property_id,
        route_version_id: route.route_version_id,
        route_stop_id: stop.route_stop_id,
        property_name: stop.title,
      }
    : null;
}

export function orderedDayStops(tour: TourDetail | null) {
  const route = tour?.routes?.find((r) => r.accepted === true);
  return (route?.stops || [])
    .filter((stop) => stop.stop_state === "active")
    .sort((a, b) => Number(a.route_sequence) - Number(b.route_sequence));
}
const string = (value: unknown, fallback = "") => (typeof value === "string" && value.trim() ? value : fallback);
const title = (stop: TourStop | undefined) => string(stop?.property_name || stop?.name, "Property");
const address = (stop: TourStop | undefined) => string(stop?.property_address || stop?.address, "Address unavailable");
export function safePhone(value: unknown) {
  if (typeof value !== "string" || !/^\+?[\d ().-]{7,30}$/.test(value)) return null;
  const clean = value.replace(/[^\d+]/g, "");
  return /^\+?\d{7,15}$/.test(clean) ? `tel:${clean}` : null;
}
export function boundClientId(tour: TourSummary | null | undefined) {
  const id = tour?.subject_type === "client" ? tour.subject_id : null;
  return typeof id === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id) ? id : null;
}

export function mountTourDay({
  document,
  window,
  api = createDayClient(),
  store = createDayStore(window.indexedDB),
  mapFactory = mountAcceptedItinerary,
  prepareOffline = prepareOfflineShell,
  navigationFromEvidence = () => null,
}: {
  document: Document;
  window: DayWindow;
  api?: Pick<DayClient, "session" | "tour">;
  store?: DayStore;
  mapFactory?: (root: HTMLElement, options: ItineraryOptions) => Itinerary;
  prepareOffline?: PrepareOffline;
  navigationFromEvidence?: NavigationReader;
}) {
  const $ = <E extends HTMLElement = HTMLElement>(selector: string) => {
    const element = document.querySelector<E>(selector);
    if (!element) throw new TypeError(`Missing Tour day element ${selector}`);
    return element;
  };
  const dialogElement = () => $<HTMLDialogElement>("#day-dialog");
  const button = (selector: string) => $<HTMLButtonElement>(selector);
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string | null, className?: string) => {
    const e = document.createElement(tag);
    if (text != null) e.textContent = text;
    if (className) e.className = className;
    return e;
  };
  const tourId = new URL(window.location.href).searchParams.get("tour");
  const offlineSession = offlineTourSession(window);
  let scope: string | null = null,
    userRef: string | null = null,
    tour: TourDetail | null = null,
    selected: string | null = null,
    map: Itinerary | null = null,
    notes: DayNote[] = [],
    disposed = false,
    epoch = 0,
    opener: string | null | undefined = null,
    urls: string[] = [],
    dialogNoteId: string | null = null,
    dialogSignature: string | null = null;
  let volatileNote: RecordingNote | null = null,
    recordingMessage = "",
    offline = false,
    itineraryError = "",
    shellError = "",
    shellReady = false,
    preparingShell: Promise<void> | null = null;
  let itineraryReady = false,
    shellGeneration = 0;
  const status = (text: string) => {
    $("#day-status").textContent = text;
  };
  // The page shows a tour or says why it cannot: the route, stop panel and
  // capture dock appear only once a tour is in hand.
  const EMPTY_COPY = {
    none: "Tour day runs one tour at a time. Choose a tour with an accepted route on the itinerary, then open Tour day from it.",
    failed: "This tour could not be read and no copy is saved on this phone. Refresh to try again.",
    signedOut: "Sign in, then reopen this tour from the itinerary.",
  };
  const showState = (state: string, copy = "") => {
    $("#tour-day").dataset.state = state;
    $("#day-empty-copy").textContent = copy;
  };
  const renderStatus = () => {
    $("#day-offline").textContent = tour
      ? itineraryError || shellError || (itineraryReady && shellReady ? "Available offline" : "Preparing offline")
      : "";
    if (tour)
      status(
        [recordingMessage, itineraryError, shellError].filter(Boolean).join(" · ") ||
          (offline ? "Offline · Notes saved on phone" : "Voice notes stay on this phone"),
      );
  };
  const rememberFocus = () => {
    const active = document.activeElement;
    return isHTMLElement(active) ? active.dataset.focusKey : undefined;
  };
  const focusControl = (key: string | null | undefined) =>
    [...document.querySelectorAll<HTMLElement>("[data-focus-key]")]
      .find((node) => node.dataset.focusKey === key)
      ?.focus({ preventScroll: true });
  function currentNotes(): ShownNote[] {
    const rows: ShownNote[] = [...notes];
    const volatile = volatileNote;
    if (volatile?.storage_error && volatile.scope === scope && volatile.tour_id === tourId) {
      const index = rows.findIndex((note) => note.id === volatile.id);
      if (index >= 0) rows[index] = volatile;
      else rows.push(volatile);
    }
    return rows;
  }
  const selectedStop = () => orderedDayStops(tour).find((s) => s.id === selected);
  const close = () => {
    dialogElement().close();
    urls.forEach((url) => {
      window.URL.revokeObjectURL(url);
    });
    urls = [];
    focusControl(opener);
  };
  $("#day-dialog-close").onclick = close;
  onDialogClosed(dialogElement(), () => {
    urls.forEach((url) => {
      window.URL.revokeObjectURL(url);
    });
    urls = [];
    focusControl(opener);
  });
  const recorder = createDayRecorder({
    window,
    store,
    onChange(note) {
      if (disposed || (note && note.scope !== scope)) return;
      volatileNote = note;
      renderControls();
      if (note?.status !== "recording") void loadNotes();
    },
    onError(text, note) {
      if (disposed || note?.scope !== scope) return;
      recordingMessage = text;
      volatileNote = note;
      renderStatus();
    },
  });
  function renderControls() {
    const active = recorder.active;
    const record = button("#day-record");
    record.disabled = disposed || !scope || (!active && !captureBinding(tour, selected, scope));
    record.toggleAttribute("data-recording", active?.phase === "recording");
    record.replaceChildren(
      make("span", active ? "■" : "●"),
      document.createTextNode(
        active ? (active.phase === "requesting" ? "Cancel microphone" : "Finish note") : "Record note",
      ),
    );
    record.setAttribute(
      "aria-label",
      active ? `Finish note for ${active.property_name}` : `Record note for ${title(selectedStop())}`,
    );
    const stops = orderedDayStops(tour),
      index = stops.findIndex((s) => s.id === selected);
    button("#day-previous").disabled = index <= 0 || Boolean(active);
    button("#day-next").disabled = index < 0 || index >= stops.length - 1 || Boolean(active);
    renderStatus();
  }
  async function loadNotes() {
    const currentScope = scope;
    const seq = epoch;
    if (!currentScope) return;
    try {
      const rows = await store.list(currentScope, tourId);
      if (currentScope !== scope || disposed || seq !== epoch) return;
      await recorder.recover(rows);
      if (currentScope !== scope || disposed || seq !== epoch) return;
      notes = rows.filter((n) => n.status !== "empty");
      renderNotes();
      if (dialogElement().open)
        openDetails(opener, dialogNoteId ? currentNotes().find((note) => note.id === dialogNoteId) : null, true);
    } catch {
      if (currentScope === scope && !disposed && seq === epoch) {
        recordingMessage = "Phone storage unavailable";
        renderStatus();
      }
    }
  }
  function noteBody(note: ShownNote, expanded = false) {
    const node = make("div");
    node.append(
      make("p", string(note.summary, note.status === "recording" ? "Recording voice note" : "Voice note")),
      make("p", noteState(note), "note-state"),
    );
    if (expanded) {
      const details = make("details"),
        summary = make("summary", "Details");
      details.dataset.noteId = note.id;
      summary.dataset.focusKey = `details:${note.id}`;
      details.append(summary, make("p", string(note.transcript, "Transcript pending")));
      if (note.audio?.size) details.append(...noteAudio(note.id, note.audio));
      node.append(details);
    }
    return node;
  }
  function noteAudio(noteId: string, recording: Blob) {
    const audio = make("audio");
    audio.controls = true;
    audio.preload = "none";
    audio.dataset.focusKey = `audio:${noteId}`;
    const url = window.URL.createObjectURL(recording);
    urls.push(url);
    audio.src = url;
    const download = make("a", "Download audio");
    download.href = url;
    download.download = `tour-note.${recording.type.includes("mp4") ? "m4a" : recording.type.includes("ogg") ? "ogg" : "webm"}`;
    download.dataset.focusKey = `download:${noteId}`;
    return [audio, download];
  }
  function renderNotes() {
    const focus = rememberFocus();
    const root = $("#day-notes");
    root.replaceChildren(make("h3", "Notes"));
    const current = currentNotes().filter((note) => note.property_id === selectedStop()?.property_id);
    if (!current.length) root.append(make("p", "No notes yet", "note-state"));
    for (const note of [...current].sort((a, b) => String(a.captured_at).localeCompare(String(b.captured_at)))) {
      const card = make("button", null, "note-card");
      card.type = "button";
      card.append(
        noteBody(note),
        make(
          "small",
          new Date(String(note.captured_at)).toLocaleTimeString(undefined, {
            hour: "numeric",
            minute: "2-digit",
            hour12: true,
          }),
        ),
      );
      card.dataset.focusKey = `note:${note.id}`;
      card.onclick = () => openDetails(card, note);
      root.append(card);
    }
    focusControl(focus);
  }
  function facts(stop: TourStop) {
    const dl = make("dl", null, "property-facts");
    for (const [label, value] of [
      [
        "Appointment",
        stop.appointment_start
          ? new Date(stop.appointment_start).toLocaleTimeString(undefined, {
              hour: "numeric",
              minute: "2-digit",
              hour12: true,
            })
          : "Flexible",
      ],
      ["Contact", string(stop.contact_name, "Contact unavailable")],
      ["Visit", `${stop.dwell_minutes ?? "—"} min`],
      ["Travel buffer", `${stop.buffer_minutes ?? "—"} min`],
    ]) {
      const row = make("div");
      row.append(make("dt", label), make("dd", value));
      dl.append(row);
    }
    return dl;
  }
  function openDetails(
    trigger: HTMLElement | string | null | undefined,
    note: ShownNote | null | undefined = null,
    refreshing = false,
  ) {
    const stop = selectedStop();
    if (!stop) return;
    const signature = JSON.stringify({
      stop,
      notes: (note ? [note] : currentNotes().filter((n) => n.property_id === stop.property_id)).map((n) => ({
        ...n,
        audio: n.audio?.size,
      })),
    });
    if (refreshing && signature === dialogSignature) return;
    const dialog = dialogElement(),
      scroll = dialog.scrollTop;
    const focus = refreshing && dialog.contains(document.activeElement) ? rememberFocus() : null;
    const expanded = new Set(
      refreshing ? [...dialog.querySelectorAll<HTMLDetailsElement>("details[open]")].map((d) => d.dataset.noteId) : [],
    );
    urls.forEach((url) => {
      window.URL.revokeObjectURL(url);
    });
    urls = [];
    dialogNoteId = note?.id || null;
    dialogSignature = signature;
    opener = typeof trigger === "string" ? trigger : trigger?.dataset.focusKey;
    $("#day-dialog-title").textContent = title(stop);
    const body = $("#day-dialog-body");
    body.replaceChildren();
    const grid = make("div", null, "dialog-grid"),
      property = make("div"),
      feedback = make("div");
    property.append(
      make("p", address(stop), "property-address"),
      facts(stop),
      make("h3", "Access"),
      make("p", string(stop.access_notes, "Access notes unavailable"), "access-note"),
    );
    feedback.append(make("h3", "Notes"));
    for (const item of note ? [note] : currentNotes().filter((n) => n.property_id === stop.property_id))
      feedback.append(noteBody(item, true));
    grid.append(property, feedback);
    body.append(grid);
    [...body.querySelectorAll("details")].forEach((d) => {
      d.open = expanded.has(d.dataset.noteId);
    });
    if (!dialogElement().open) dialogElement().showModal();
    if (refreshing) dialog.scrollTop = scroll;
    focusControl(focus);
  }
  function select(id: string, popup = false, trigger: HTMLElement | null = null) {
    if (recorder.active || !orderedDayStops(tour).some((s) => s.id === id)) return;
    selected = id;
    map?.dispatch({ type: "route_stop_change", route_stop_id: id });
    render();
    if (popup) openDetails(trigger);
  }
  function stopRow(stop: TourStop) {
    const row = make("li"),
      stopButton = make("button", null, "day-stop"),
      text = make("span");
    stopButton.type = "button";
    stopButton.dataset.stopId = stop.id;
    stopButton.dataset.focusKey = `stop:${stop.id}`;
    if (stop.id === selected) stopButton.setAttribute("aria-current", "step");
    text.append(
      make("strong", title(stop)),
      make("small", address(stop)),
      make("small", string(stop.contact_name, "Contact unavailable"), "stop-contact"),
      make("small", string(stop.access_notes, "Access notes unavailable")),
    );
    const location = map?.projection?.list.find((item) => item.route_stop_id === stop.id);
    if (location?.display === "unknown") text.append(make("small", location.precision_label, "note-state"));
    stopButton.append(make("span", stop.route_label || String(stop.route_sequence), "stop-letter"), text);
    stopButton.disabled = Boolean(recorder.active);
    stopButton.onclick = () => select(stop.id, true, stopButton);
    row.append(stopButton);
    return row;
  }
  function render() {
    if (!tour) return;
    const focus = rememberFocus();
    $("#day-title").textContent = tourDisplayName(tour.name, "Tour day");
    $("#day-title").title = tour.name || "Tour day";
    const stops = orderedDayStops(tour),
      root = $("#day-stops");
    root.replaceChildren(...stops.map(stopRow));
    const stop = selectedStop(),
      current = $("#day-current");
    current.replaceChildren();
    if (stop) {
      const open = make("button", null, "property-open");
      open.type = "button";
      open.append(make("h2", title(stop)), make("span", address(stop), "property-address"));
      open.onclick = () => openDetails(open);
      open.dataset.focusKey = `property:${stop.property_id}`;
      current.append(
        make(
          "p",
          `Stop ${stop.route_label || stop.route_sequence} · ${stops.findIndex((s) => s.id === selected) + 1} of ${stops.length}`,
          "stop-eyebrow",
        ),
        open,
      );
      const actions = make("div", null, "property-actions"),
        phone = safePhone(stop.contact_phone);
      // Reuse the exact-coordinate, exact-promotion native handoff, including
      // its current-stop return receipt. No address or centroid fallback.
      for (const link of map?.navigationLinks?.() || []) {
        link.dataset.focusKey = `navigation:${link.href}:${stop.property_id}`;
        actions.append(link);
      }
      if (phone) {
        const call = make("a", "Call contact");
        call.href = phone;
        call.dataset.focusKey = `call:${stop.property_id}`;
        actions.append(call);
      }
      if (!actions.children.length) actions.append(make("p", "Directions unavailable", "note-state"));
      if (map?.projection?.card?.display === "unknown")
        current.append(make("p", `${map.projection.card.precision_label} · Directions unavailable`, "note-state"));
      current.append(
        actions,
        facts(stop),
        make("p", string(stop.access_notes, "Access notes unavailable"), "access-note"),
      );
    } else current.append(make("h2", "No scheduled stops"));
    renderNotes();
    renderControls();
    if (dialogElement().open)
      openDetails(opener, dialogNoteId ? currentNotes().find((note) => note.id === dialogNoteId) : null, true);
    focusControl(focus);
  }
  function reset() {
    ++epoch;
    recorder.invalidate();
    close();
    map?.destroy();
    map = null;
    scope = userRef = tour = selected = null;
    notes = [];
    volatileNote = null;
    recordingMessage = itineraryError = "";
    itineraryReady = shellReady = false;
    shellError = "";
    preparingShell = null;
    ++shellGeneration;
    $("#day-current").replaceChildren();
    $("#day-stops").replaceChildren();
    $("#day-notes").replaceChildren();
    $("#day-title").textContent = "Tour day";
    offlineSession.retireBinding();
    showState("unavailable", EMPTY_COPY.signedOut);
    $("#day-updated").textContent = "Not loaded";
    renderControls();
  }
  async function refresh({ signal }: { signal?: AbortSignal } = {}) {
    const seq = ++epoch;
    if (!tourId) {
      showState("unavailable", EMPTY_COPY.none);
      $("#day-updated").textContent = "No tour chosen";
      status("Tour unavailable");
      renderControls();
      return;
    }
    try {
      const session = await readWithDeadline((signal) => api.session({ signal }), { signal, timeoutMs: 3_000 });
      if (disposed || seq !== epoch) return;
      if (scope && session.scope !== scope) {
        reset();
        status("Session changed");
        return;
      }
      const sessionScope = session.scope;
      scope = sessionScope;
      userRef = session.user_ref;
      offlineSession.save({ scope: sessionScope, userRef: session.user_ref, tourId });
      const detail = await readWithDeadline((signal) => api.tour(tourId, { signal }), { signal, timeoutMs: 3_000 });
      if (disposed || seq !== epoch) return;
      tour = detail;
      offline = false;
      itineraryReady = false;
      try {
        await store.putTour(sessionScope, detail);
        if (disposed || seq !== epoch) return;
        itineraryReady = true;
        itineraryError = "";
      } catch {
        if (disposed || seq !== epoch) return;
        itineraryError = "Offline itinerary unavailable";
      }
      void ensureOfflineShell();
      showState("ready");
      await present();
      $("#day-updated").textContent = updatedLabel(new Date());
      renderStatus();
    } catch (error) {
      await recoverRead(error, seq, tourId);
    }
  }
  async function recoverRead(error: unknown, seq: number, tourId: string) {
    if (disposed || seq !== epoch) return;
    if (prop(error, "authentication")) {
      reset();
      status("Sign in to continue");
      return;
    }
    offline = true;
    if (!scope && (error instanceof TypeError || prop(error, "code") === "read_timeout" || prop(error, "transport"))) {
      const saved = offlineSession.read(tourId);
      if (saved) {
        scope = saved.scope;
        userRef = saved.userRef;
      }
    }
    if (!tour && scope) {
      const saved = await readSavedTour(scope, tourId, seq);
      if (disposed || seq !== epoch) return;
      if (saved) {
        tour = saved.tour;
        itineraryReady = true;
        void ensureOfflineShell();
        showState("ready");
        $("#day-updated").textContent = `Saved ${new Date(saved.updated_at).toLocaleString()}`;
        await present();
      }
    }
    renderControls();
    if (!tour) {
      showState("unavailable", EMPTY_COPY.failed);
      $("#day-updated").textContent = "Not loaded";
      status("Tour unavailable");
    }
  }
  function readSavedTour(savedScope: string, tourId: string, seq: number) {
    return store.getTour(savedScope, tourId).catch((error: unknown) => {
      const name = prop(error, "name");
      if (
        !disposed &&
        seq === epoch &&
        name !== "AbortError" &&
        name !== "SecurityError" &&
        name !== "QuotaExceededError"
      )
        console.warn("Could not read the saved Tour", { name });
      return null;
    });
  }
  async function present() {
    const stops = orderedDayStops(tour);
    if (!stops.some((s) => s.id === selected)) selected = stops[0]?.id || null;
    const route = acceptedRouteFromDetail(tour, navigationFromEvidence);
    if (offline && route) route.navigation = null;
    if (route) {
      const options: ItineraryOptions = {
        route,
        scope,
        user_ref: userRef,
        presentation: "day",
        canSelect: () => !recorder.active,
        promotion_receipt: !offline ? (route.navigation?.promotion_receipt ?? null) : null,
        onSelect: (id) => {
          if (!recorder.active) {
            selected = id;
            render();
          }
        },
      };
      try {
        if (map) map.update(options);
        else {
          $("#day-map").replaceChildren();
          map = mapFactory($("#day-map"), options);
        }
        selected = map.projection?.card?.route_stop_id || selected;
      } catch {
        map?.destroy();
        map = null;
        $("#day-map").replaceChildren(make("p", "Map unavailable", "day-map-state"));
      }
    } else {
      map?.destroy();
      map = null;
      const recovery = make("a", "Review route in Itinerary", "day-empty-link");
      recovery.href = `/tours/route-editor.html?tour=${encodeURIComponent(String(tourId))}`;
      $("#day-map").replaceChildren(
        make("p", "Route unavailable. Review and accept a route before starting Tour day.", "day-map-state"),
        recovery,
      );
    }
    await loadNotes();
    render();
  }
  button("#day-record").onclick = async () => {
    if (recorder.active) {
      recorder.stop();
      return;
    }
    const binding = captureBinding(tour, selected, scope);
    if (!binding) return;
    recordingMessage = "";
    try {
      await recorder.start(binding);
      if (!disposed && scope === binding.scope) render();
    } catch (error) {
      if (!disposed && scope === binding.scope) {
        recordingMessage =
          prop(error, "name") === "NotAllowedError" ? "Microphone access denied" : "Recording unavailable";
        renderControls();
      }
    }
  };
  button("#day-previous").onclick = () => {
    const stops = orderedDayStops(tour),
      i = stops.findIndex((s) => s.id === selected),
      previous = stops[i - 1];
    if (i > 0 && previous) select(previous.id);
  };
  button("#day-next").onclick = () => {
    const stops = orderedDayStops(tour),
      i = stops.findIndex((s) => s.id === selected),
      next = stops[i + 1];
    if (i >= 0 && i < stops.length - 1 && next) select(next.id);
  };
  const updates = mountAutoRefresh({ document, window, refresh });
  function ensureOfflineShell() {
    if (shellReady || preparingShell) return preparingShell;
    const generation = shellGeneration;
    preparingShell = readWithDeadline((signal) => prepareOffline(window, { signal }), {
      timeoutMs: 5_000,
      clock: window,
    })
      .then(
        () => {
          if (!disposed && generation === shellGeneration) {
            shellReady = true;
            shellError = "";
          }
        },
        () => {
          if (!disposed && generation === shellGeneration) shellError = "Offline app unavailable";
        },
      )
      .finally(() => {
        if (generation === shellGeneration) {
          preparingShell = null;
          if (!disposed) renderStatus();
        }
      });
    return preparingShell;
  }
  $("#day-refresh").onclick = () => updates.refresh();
  const hide = () => {
    if (document.visibilityState === "hidden") recorder.stop();
  };
  const leave = () => recorder.stop();
  const revoked = () => {
    reset();
    status("Sign in to continue");
  };
  const storageRevoked = (event: StorageEvent) => {
    if (event.key === SESSION_EPOCH_KEY || event.key === TOUR_SIGN_IN_EPOCH_KEY) revoked();
  };
  window.addEventListener("storage", storageRevoked);
  window.addEventListener("doctorcre-offline-session-revoked", revoked);
  // eslint-disable-next-line no-restricted-syntax -- Hidden/pagehide handlers only close private content and release recording resources; they perform no HTTP reads.
  document.addEventListener("visibilitychange", hide);
  window.addEventListener("pagehide", leave);
  const ready = updates.refresh();
  return {
    ready,
    refresh,
    get notes() {
      return notes;
    },
    get recorder() {
      return recorder;
    },
    dispose() {
      disposed = true;
      ++epoch;
      updates.dispose();
      recorder.dispose();
      map?.destroy();
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("doctorcre-offline-session-revoked", revoked);
      window.removeEventListener("storage", storageRevoked);
      close();
    },
  };
}
if (typeof document !== "undefined" && document.querySelector("#tour-day")) {
  const { navigationFromEvidence } = await import("../tour-navigation.ts");
  mountTourDay({ document, window, navigationFromEvidence });
}
