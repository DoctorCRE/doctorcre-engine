import { recordViews, type View } from "../../../../shared/relationships-core-wire.ts";

const VIEWS: Readonly<Record<string, View>> = { team: "team", intro: "intro", ref: "ref" };
/** Where each view of the earlier page opens now. */
const MOVED: Readonly<Record<string, View>> = { map: "intro", list: "intro", teams: "team", referrals: "ref" };
const RETIRED = ["territory", "vertical", "category", "review"];
const EARLIER = { intro: "map", ref: "referrals" } as const;

const contextIn = (context: string | null) =>
  context === "client" || context === "vendor" || context === "lead" || context === "contact" ? context : null;

function viewOf(params: URLSearchParams): View | null {
  const saved = params.get("view") ?? "";
  if (VIEWS[saved]) return VIEWS[saved];
  const node = params.get("node");
  if (!node) return MOVED[saved] ?? "team";
  if (node.startsWith("deal:")) return "team";
  const context = contextIn(params.get("context"));
  // Only Referrals lists a contact.
  if (context === "contact") return "ref";
  return MOVED[saved] ?? (context && recordViews[context]);
}

/** The view this address opens. A record with neither a view nor a role starts in Referrals, where any role can be. */
export const mapView = (search: string): View => viewOf(new URLSearchParams(search)) ?? "ref";

/** The query that opens a link saved for the earlier page. */
export function currentQuery(search: string): string {
  const params = new URLSearchParams(search);
  const deal = params.get("deal");
  if (deal?.startsWith("deal:")) {
    params.delete("deal");
    // Deal Teams named its deal beside whoever was selected on it.
    if (params.get("view") === "teams") params.set("node", deal);
  }
  for (const name of RETIRED) params.delete(name);
  const view = viewOf(params);
  if (view && (params.has("view") || params.has("node"))) params.set("view", view);
  return params.toString();
}

/** The same place on the earlier page, for an Engine released before this view. */
export function earlierQuery(search: string, view: keyof typeof EARLIER): string {
  const params = new URLSearchParams(search);
  params.set("view", EARLIER[view]);
  for (const name of ["context", "deal", "service"]) params.delete(name);
  params.set("earlier", "1");
  return params.toString();
}
export const isEarlier = (search: string) => new URLSearchParams(search).has("earlier");
