import type { View } from "../../../../shared/relationships-core-wire.ts";

const EARLIER_VIEW: Readonly<Record<string, string>> = { intro: "map", ref: "referrals" };

/** The view this address opens on the new page, or null when it opens the earlier one. */
export function mapView(search: string): View | null {
  const params = new URLSearchParams(search);
  if (params.size === 0) return "team";
  if (params.has("step") || params.has("activity")) return null;
  const view = params.get("view");
  return view === "team" || view === "intro" || view === "ref" ? view : null;
}

/** The query the earlier page reads for this address, or null when only Deal team can answer it. */
export function earlierQuery(search: string): string | null {
  if (mapView(search) === "team") return null;
  const params = new URLSearchParams(search);
  const view = params.get("view");
  const earlier = EARLIER_VIEW[view ?? ""];
  if (earlier) {
    params.set("view", earlier);
    for (const name of ["context", "deal", "service"]) params.delete(name);
  } else if (view === "team") params.delete("view");
  return params.toString();
}
