import type { TourSummary } from "./planner-client.ts";

const CLOSED: ReadonlyArray<string | null | undefined> = ["completed", "finished", "cancelled", "canceled", "archived"];
export function tourGroups(tours: TourSummary[], query = ""): { upcoming: TourSummary[]; history: TourSummary[] } {
  const term = query.trim().toLocaleLowerCase();
  const matching = tours.filter((tour) => `${tour.name || ""} ${tour.status || ""}`.toLocaleLowerCase().includes(term));
  return {
    upcoming: matching.filter((tour) => !CLOSED.includes(tour.status)),
    history: matching.filter((tour) => CLOSED.includes(tour.status)),
  };
}
