import type { Service, Subject, View } from "../../../../shared/relationships-core-wire.ts";

export { sessionReturnPath } from "./boot-mode.ts";

export type RouteEntry = [path: string, asset: string, gate: string];

export const routeEntries: RouteEntry[] = [
  ["/", "workspace.html", "/"],
  ["/a/:ref", "action-link.html", "/"],
  ["/calendar", "calendar.html", "/business"],
  ["/client-portal", "client-website-moved.html", "/business"],
  ["/clients", "business.html", "/clients"],
  ["/deals", "pipeline.html", "/deals"],
  ["/doc-chats", "conversations.html", "/conversations"],
  ["/doc/conversations/:conversation_id/turns/:msg_id", "conversations.html", "/conversations"],
  ["/inbox", "inbox.html", "/"],
  ["/inbox/card/:item_id", "inbox.html", "/"],
  ["/invoices", "invoices.html", "/business"],
  ["/knowledge", "knowledge.html", "/business"],
  ["/leads", "leads.html", "/leads"],
  ["/leads/:id", "lead-profile.html", "/leads"],
  ["/leases", "lease-anniversaries.html", "/business"],
  ["/marketing", "marketing.html", "/business"],
  ["/relationships", "relationships.html", "/business"],
  ["/review-workflows", "review-workflows-moved.html", "/"],
  ["/search", "search.html", "/business"],
  ["/settings", "settings.html", "/notifications"],
  ["/status", "status.html", "/status"],
  ["/territory-radar", "territory-radar.html", "/business"],
  ["/vendors", "business.html", "/vendors"],
];
const redirects: Record<string, string> = {
  "/reports": "/?view=charts",
  "/workspace": "/",
  "/pipeline": "/deals?view=board",
  "/business": "/",
  "/notifications": "/",
  "/notifications.html": "/",
  "/updates": "/",
  "/conversations": "/doc-chats",
  "/deal-workflow": "/knowledge?tab=playbook",
  "/calls": "/deals",
  "/calls.html": "/deals",
};
export const routeContract = {
  schema: "doctorcre-app-routes.v1",
  version: "1.34.0",
  routes: Object.fromEntries(routeEntries.map(([path, asset]) => [path, asset])),
  redirects,
  gatePaths: Object.fromEntries(routeEntries.map(([path, , gate]) => [path, gate])),
};
const retiredPages = new Set([
  "/activity.html",
  "/agent-room",
  "/all-work",
  "/automations.html",
  "/control-room",
  "/control-room.html",
  "/design",
  "/design.html",
  "/design-business.html",
  "/design-operations.html",
  "/design-lab",
  "/doc-activity",
  "/doc-chats/work",
  "/events",
  "/ideas",
  "/ideas-events",
  "/ideas.html",
  "/incidents",
  "/incidents.html",
  "/observatory.html",
  "/progress-board",
  "/progress-board.html",
  "/progress-work.html",
  "/queue.html",
  "/room.html",
  "/system-work.html",
  "/tasks",
  "/tasks.html",
  "/work",
  "/work-inventory",
  "/work-inventory.html",
  "/work-requests",
]);
export const isRetiredPage = (path: string): boolean =>
  retiredPages.has(path) || path.startsWith("/control-room/") || path.startsWith("/design/");

export const recordDestinationIcons: Readonly<Record<string, string>> = {
  "/deals": "M3 5h18v14H3zM9 5v14m6-14v14",
  "/leads": "M15 20H3v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4zM13 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM17 9h5m-2.5-2.5v5",
  "/vendors": "M3 10h18l-2-6H5zM5 10v10h14V10M10 20v-6h4v6",
  "/clients":
    "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75",
};

export type NavigationItem = { label: string; href: string };

export const navigationGroups: { label: string; items: NavigationItem[] }[] = [
  {
    label: "",
    items: [
      { label: "Home", href: "/" },
      { label: "Calendar", href: "/calendar" },
      { label: "Ask Doc", href: "/doc-chats" },
    ],
  },
  {
    label: "Pipeline",
    items: [
      { label: "Deals", href: "/deals" },
      { label: "Leads", href: "/leads" },
      { label: "Invoices", href: "/invoices" },
    ],
  },
  {
    label: "People",
    items: [
      { label: "Clients", href: "/clients" },
      { label: "Vendors", href: "/vendors" },
    ],
  },
  {
    label: "Practice",
    items: [{ label: "Marketing", href: "/marketing" }],
  },
];

export const navigationItems: NavigationItem[] = navigationGroups.flatMap(({ items }) => items);

export const phoneMorePages: readonly NavigationItem[] = [{ label: "Territory Radar", href: "/territory-radar" }];

export const accountMenuPages: readonly NavigationItem[] = [
  { label: "Territory Radar", href: "/territory-radar" },
  { label: "Knowledge", href: "/knowledge" },
  { label: "Reports", href: "/reports" },
  { label: "Settings", href: "/settings" },
  { label: "System", href: "/status" },
];

export const switcherUtilityPages: NavigationItem[] = [
  { label: "Inbox", href: "/inbox" },
  { label: "Closing anniversaries", href: "/leases" },
  { label: "Search", href: "/search" },
  { label: "Relationships", href: "/relationships" },
  ...accountMenuPages,
];

export const sectionForRoute: Readonly<Record<string, string>> = {
  "/review-workflows": "/",
  "/leases": "/clients",
  "/doc/conversations/:conversation_id/turns/:msg_id": "/doc-chats",
  "/inbox": "/",
  "/inbox/card/:item_id": "/",
  "/leads/:id": "/leads",
  "/a/:ref": "/leads",
  "/pipeline": "/deals",
  "/conversations": "/doc-chats",
  "/deal-workflow": "/knowledge?tab=playbook",
  "/workspace": "/",
  "/business": "/",
};

const clientRef = /^C-(?:[A-Z]+-)?[0-9]+$/;
const vendorRef = /^V-(?:[A-Z]+-)?[0-9]+$/;

export function isLegacyDirectoryRef(dataset: string | undefined, value: string): boolean {
  if (dataset === "clients") return clientRef.test(value);
  if (dataset === "vendors") return vendorRef.test(value);
  return false;
}

export function docRequestTarget(pathname: string): { id: string; targetMsgId: string } | null {
  const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
  const match = new RegExp(`^/doc/conversations/(${uuid})/turns/(${uuid})$`, "i").exec(pathname);
  const [, id, targetMsgId] = match ?? [];
  return id && targetMsgId ? { id: id.toLowerCase(), targetMsgId: targetMsgId.toLowerCase() } : null;
}

export function routeKey(pathname: string): string {
  if (docRequestTarget(pathname)) return "/doc/conversations/:conversation_id/turns/:msg_id";
  if (/^\/leads\/[^/]+$/.test(pathname)) return "/leads/:id";
  const card = "/inbox/card/";
  return pathname.startsWith(card) && pathname.length > card.length && !pathname.slice(card.length).includes("/")
    ? "/inbox/card/:item_id"
    : pathname;
}
export const actionLinkRoute = (pathname: string): string => (/^\/a\/[^/]+$/.test(pathname) ? "/a/:ref" : pathname);

export function proposalReviewHref(proposalId: string, dealId?: string | null): string {
  return dealId
    ? `/deals?deal=${encodeURIComponent(dealId)}&proposal=${encodeURIComponent(proposalId)}`
    : `/inbox/card/${encodeURIComponent(`suggestion:${proposalId}`)}?exact=1`;
}

/** The map on someone whose roles this page does not know. The map opens their only role, or asks which. */
export function relationshipMapHref(partyId: string): string {
  return `/relationships?node=party:${encodeURIComponent(partyId)}`;
}

/** The full map on one record. A deal's own service is its seat; from a client, name the deal as well. */
export function relationshipsHref(about: Subject, view: View, seat?: { deal_id: string; service: Service }): string {
  const onDeal = about.kind === "deal" && about.service && { deal_id: about.id, service: about.service };
  const chosen = onDeal || seat;
  const params = new URLSearchParams({
    view,
    context: about.kind === "deal" ? "deal" : about.context,
    ...(chosen && { deal: chosen.deal_id, service: chosen.service }),
  });
  return `/relationships?node=${about.kind}:${about.id}&${params}`;
}

export function dealsPageOrigin(view: string): URL | null {
  if (!document.referrer) return null;
  const referrer = new URL(document.referrer);
  return referrer.origin === location.origin &&
    referrer.pathname === "/deals" &&
    referrer.searchParams.get("view") === view
    ? referrer
    : null;
}

export function returnToDealsPage(origin: URL): void {
  if (history.length > 1) history.back();
  else location.replace(origin);
}
