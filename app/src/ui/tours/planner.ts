import { mountAutoRefresh, updatedLabel } from "../../../js/auto-refresh.mjs";
import { dealsSaveToEngine } from "../../../js/boot-mode.js";
import { onDialogClosed } from "../../../js/dialog-lifecycle.js";
import { pageDocContext, publishDocRead, selectDocRecord, setDocFilters } from "../../../js/doc-context.js";
import { createPlannerClient, type TourSummary, validateTourDetail, validateTourList } from "./planner-client.ts";
import { tourGroups } from "./planner-model.ts";
import { cheatSheetText, tourDisplayName } from "./tour-format.ts";

type PlannerApi = Pick<ReturnType<typeof createPlannerClient>, "library" | "tour"> & {
  readonly scope?: string | null;
  onScopeChange?: (listener: () => void) => () => void;
};
const authenticationRequired = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error && error.code === "authentication_required";

export function mountPlanner({
  document,
  window,
  api = createPlannerClient(),
}: {
  document: Document;
  window: Window;
  api?: PlannerApi;
}) {
  const $ = <E extends Element = HTMLElement>(selector: string) => {
    const element = document.querySelector<E>(selector);
    if (!element) throw new Error(`Missing planner element ${selector}`);
    return element;
  };
  const dialog = () => $<HTMLDialogElement>("#tour-dialog");
  const filter = () => $<HTMLInputElement>("#tour-filter");
  if (dealsSaveToEngine(document)) document.querySelector("#tour-start-hint")?.remove();
  let tours: TourSummary[] = [],
    generation = 0,
    detailGeneration = 0,
    disposed = false,
    scope = api.scope,
    opener: HTMLElement | undefined,
    activeTourId: string | null | undefined;
  const node = (tag: string, text: string) => {
    const value = document.createElement(tag);
    value.textContent = text;
    return value;
  };
  const workspace = (tour: TourSummary) =>
    `/deals?deal=${encodeURIComponent(String(tour.deal_id))}&tab=tours&tour=${encodeURIComponent(tour.id)}`;
  function tourRow(tour: TourSummary) {
    const row = node("li", "");
    const link = document.createElement("a");
    link.textContent = tourDisplayName(tour.name);
    link.className = "tour-button";
    link.dataset.tourId = tour.id;
    link.href = tour.deal_id ? workspace(tour) : `/tours/route-editor.html?tour=${encodeURIComponent(tour.id)}`;
    if (!tour.deal_id)
      link.addEventListener("click", (event) => {
        event.preventDefault();
        void openTour(tour.id, link);
      });
    row.append(link, node("span", tour.deal_name || (tour.deal_id ? "Open deal workspace" : "Legacy tour")));
    return row;
  }
  function emptyLabel(group: "upcoming" | "history") {
    if (filter().value) return "No matching tours";
    return group === "upcoming" ? "No upcoming tours" : "No past tours";
  }
  function render() {
    const groups = tourGroups(tours, filter().value);
    publishDocRead("tourLibrary", { tours: [...groups.upcoming, ...groups.history] });
    for (const group of ["upcoming", "history"] as const) {
      const list = $(`#${group}-tours`);
      list.replaceChildren();
      list.append(...groups[group].map(tourRow));
      if (!groups[group].length) list.append(node("li", emptyLabel(group)));
    }
  }
  function clear() {
    pageDocContext?.clear();
    ++generation;
    ++detailGeneration;
    tours = [];
    render();
    $("#detail-content").replaceChildren();
    $("#detail-title").textContent = "Tour";
    dialog().close();
    $("#tour-library-state").textContent = "Sign in to continue.";
  }
  const unsubscribe = api.onScopeChange?.(() => {
    if (scope != null && api.scope !== scope) clear();
    scope = api.scope;
  });
  window.addEventListener("doctorcre-session-invalidated", clear);
  async function openTour(id: string, trigger?: HTMLElement) {
    activeTourId = id;
    selectDocRecord("tour", id);
    const docTicket = pageDocContext?.begin("tourDetail", [id]);
    opener = trigger;
    const ticket = ++detailGeneration;
    $("#detail-content").replaceChildren();
    $("#detail-title").textContent = "Tour";
    $("#detail-message").textContent = "Opening tour…";
    if (!dialog().open) dialog().showModal();
    try {
      const tour = validateTourDetail(await api.tour(id), id);
      if (disposed || ticket !== detailGeneration) return;
      if (tour.deal_id) {
        window.location.assign(workspace(tour));
        return;
      }
      $("#detail-title").textContent = tourDisplayName(tour.name);
      pageDocContext?.finish(docTicket, tour);
      const list = node("ol", "");
      for (const stop of tour.stops)
        if (stop.stop_state !== "excluded") list.append(node("li", stop.property_name || stop.name || "Property"));
      $("#detail-content").append(list, node("p", cheatSheetText(tour.cheat_sheet?.content)));
      const link = document.createElement("a");
      link.textContent = "Open legacy itinerary";
      link.href = `/tours/route-editor.html?tour=${encodeURIComponent(id)}`;
      $("#detail-content").append(link);
      $("#detail-message").textContent = "";
    } catch (error) {
      if (!disposed && ticket === detailGeneration) {
        pageDocContext?.fail(docTicket, error);
        if (authenticationRequired(error)) pageDocContext?.clear();
        $("#detail-message").textContent = "Tour temporarily unavailable. Close and try again.";
      }
    }
  }
  async function refresh({ signal }: { signal?: AbortSignal } = {}) {
    const ticket = ++generation;
    $("#planner-updated").textContent = "Updating…";
    const docTicket = pageDocContext?.begin("tourLibrary");
    try {
      const rows = validateTourList(await api.library({ signal }));
      if (disposed || signal?.aborted || ticket !== generation) return;
      tours = rows;
      pageDocContext?.finish(docTicket, { tours });
      render();
      $("#tour-library-state").textContent = "";
      $("#planner-updated").textContent = updatedLabel(new Date());
      if (activeTourId && dialog().open) await openTour(activeTourId, opener);
    } catch (error) {
      if (!disposed && ticket === generation) {
        tours = [];
        render();
        pageDocContext?.fail(docTicket, error);
        if (authenticationRequired(error)) pageDocContext?.clear();
        $("#planner-updated").textContent = "Unavailable";
        $("#tour-library-state").textContent = "Tours unavailable. Refresh to try again.";
      }
    }
  }
  const close = () => {
    ++detailGeneration;
    activeTourId = null;
    selectDocRecord(null, null);
    dialog().close();
    opener?.focus();
  };
  $("#detail-close").addEventListener("click", close);
  dialog().addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  const closed = onDialogClosed(dialog(), () => {
    ++detailGeneration;
    selectDocRecord(null, null);
    pageDocContext?.release("tourDetail");
  });
  filter().addEventListener("input", () => {
    setDocFilters({ query: filter().value });
    render();
  });
  const auto = mountAutoRefresh({ document, window, refresh });
  $("#planner-refresh").addEventListener("click", () => void auto.refresh());
  const ready = refresh().then(() => {
    const id = new URLSearchParams(window.location.search).get("tour"),
      tour = tours.find((tour) => tour.id === id);
    if (tour?.deal_id) window.location.replace(workspace(tour));
    else if (id) return openTour(id);
    return undefined;
  });
  return {
    ready,
    refresh,
    dispose() {
      disposed = true;
      ++generation;
      ++detailGeneration;
      unsubscribe?.();
      closed?.();
      auto.dispose();
      window.removeEventListener("doctorcre-session-invalidated", clear);
    },
  };
}

if (typeof document !== "undefined" && document.querySelector("#tour-filter")) mountPlanner({ document, window });
