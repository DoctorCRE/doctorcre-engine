import { isRelationshipClient } from "../../../../shared/relationships.ts";
import { dom } from "../dom.ts";
import { mountLiveRefresh as subscribeLive } from "../live-channel.ts";
import { icon, popover } from "../primitives/index.ts";
import {
  dealCamps,
  drawCampBridges,
  drawLensWires,
  egoLens,
  LENS_CAP,
  mountIntroductionRequest,
  mountRelationshipKindFilter,
  mountRelationshipPane,
  nextTrail,
  nodeGlyph,
  playPivot,
  relationshipKind,
  renderLens,
  renderTeams,
  warmPaths,
} from "../relationship-kind-filter.tsx";
import { participants } from "../relationship-shapes.ts";
import { mountAutoRefresh, mountLiveRefresh, readWithDeadline, updatedLabel } from "./auto-refresh.ts";
import { resolveDealroomBoot } from "./boot-mode.ts";
import { BUSINESS_TIME_ZONE } from "./business-date.ts";
import { stepOriginLabel } from "./email-source-line.ts";
import {
  closestFocus,
  dealTeam,
  directoryNodes,
  filterNetwork,
  type IndexedConnection,
  indexConnections,
  introductionRouteLabel,
  introductionSuggestions,
  NODE_LABELS,
  nodeKindLabel,
  nodeMeta,
  peopleNetwork,
  readableNetwork,
  shortSummary,
  teamDeals,
  validNetwork,
} from "./relationship-network-model.ts";
import { TOUCH_LAYOUT } from "./touch-layout.ts";
import { mountLocalTicker } from "./visibility-poll.ts";
import { partnerName } from "./visual-system.ts";

type RelationshipView = "map" | "teams" | "list" | "referrals";
type RelationshipKind = ReturnType<typeof relationshipKind>;
type PopoverHandle = ReturnType<typeof popover>;

type FocusedStep = {
  party_id: string;
  what?: string;
  status?: string;
  origin?: string;
  [key: string]: unknown;
};

type FocusedActivity = {
  kind?: string;
  party_id: string;
  summary?: string;
  author_name?: string;
  occurred_at?: string;
  [key: string]: unknown;
};

type RelationshipNode = {
  id: string;
  name: string;
  kind: string;
  ref?: string | null;
  territory?: string | null;
  city?: string | null;
  vendor_type?: string | null;
  also_client?: boolean;
  verticals?: readonly string[];
  owner?: string | null;
  summary?: string | null;
  unnamed?: boolean;
  record_id?: string | null;
  contact_state?: string;
  contact_state_until?: string | null;
  restricted?: boolean;
  outcome?: string | null;
};

type RelationshipEdge = {
  id: string;
  from: string;
  to: string;
  via: string | null;
  kind: string;
  summary?: string | null;
  detail?: string | null;
  when: string | null;
};

type RelationshipSuggestion = {
  id: string;
  from: string;
  to: string;
  via: string | null;
  reason: string;
  detail?: string | null;
  when?: string | null;
};

type RelationshipReferral = {
  node_id: string;
  deals: number;
  won: number;
  lost: number;
  win_rate: number | null;
};

type IndexedNetwork = {
  schema: "carr-relationship-network.v1";
  observed_at: string;
  valid_until: string;
  nodes: RelationshipNode[];
  edges: RelationshipEdge[];
  referrals: RelationshipReferral[];
  suggestions: RelationshipSuggestion[];
  connectionsByNode: Map<string, IndexedConnection<RelationshipNode, RelationshipEdge>[]>;
  focused_step?: FocusedStep | null;
  focused_activity?: FocusedActivity | null;
  can_request_introductions?: boolean;
  relationship_outcomes?: unknown;
};

type OpenerState = {
  element: HTMLElement;
  surface?: string | undefined;
  node?: string | undefined;
  suggestion?: string | undefined;
};

type LinkedEntry = { step: string } | { activity: string } | null;

type RelationshipClient = {
  getRelationshipNetwork(args?: { signal?: AbortSignal; step?: string; activity?: string }): Promise<unknown>;
  linkParties?: Parameters<typeof mountIntroductionRequest>[0]["client"]["linkParties"];
  savePartnerRecordOnce?: (path: string, receipt: string, body: Record<string, unknown>) => Promise<{ ok: boolean }>;
};

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const VIEWS: readonly RelationshipView[] = ["map", "teams", "list", "referrals"];
const DRAWN_VIEWS = new Set<RelationshipView>(["map", "teams"]);
const KIND_ORDER = ["vendor", "client", "lead", "deal", "contact"] as const;
const GROUP_LABELS: Readonly<Record<string, string>> = {
  vendor: "Vendors",
  client: "Clients",
  lead: "Leads",
  deal: "Deals",
  contact: "Contacts",
};
const VENDOR_GROUP_LABELS = new Map<string, string>([
  ["Architect", "Architects"],
  ["Attorney", "Attorneys"],
  ["Broker", "Brokers"],
  ["Contractor", "Contractors"],
  ["CPA", "CPAs"],
  ["General Contractor", "General Contractors"],
  ["Inspector", "Inspectors"],
  ["Landlord rep", "Landlord reps"],
  ["Lender", "Lenders"],
]);
const CENTRE_CHOICES = 50;
const relationshipDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  month: "short",
  day: "numeric",
  year: "numeric",
});
const RECORD_PAGES: Readonly<Record<string, readonly [string, string, string]>> = {
  deal: ["deals", "deal", "Open deal"],
  client: ["clients", "record", "Open client"],
  vendor: ["vendors", "record", "Open vendor"],
};

const isRelationshipView = (value: string | null): value is RelationshipView =>
  value === "map" || value === "teams" || value === "list" || value === "referrals";

const errorStatus = (error: unknown): number | undefined =>
  typeof error === "object" && error !== null && "status" in error && typeof error.status === "number"
    ? error.status
    : undefined;

const viewItem = (node: HTMLElement): string | undefined =>
  node.dataset.node ?? node.dataset.cardKey ?? node.dataset.category;

const focusKey = (node: HTMLElement, list: HTMLElement[] | null): string | undefined => {
  if (node.dataset.suggestion) return `suggestion:${node.dataset.suggestion}`;
  const base = viewItem(node);
  if (!base || !list) return base;
  const seen = list.slice(0, list.indexOf(node)).filter((other) => viewItem(other) === base).length;
  return seen ? `${base}#${seen}` : base;
};

/** Returns a function that puts focus back on the same item, or its nearest neighbour, after a repaint. */
function preserveRelationshipFocus(
  element: Element | null,
  surface: Element | null = element?.closest("[data-relationship-surface]") ?? null,
): () => void {
  const items = () => [
    ...(surface?.querySelectorAll<HTMLElement>("[data-node],[data-card-key],[data-category]") ?? []),
  ];
  const before = items();
  const elNode = element instanceof HTMLElement ? element : null;
  const anchor = {
    key: (elNode ? focusKey(elNode, before) : "") ?? "",
    index: elNode ? before.indexOf(elNode) : -1,
  };
  return () => {
    if (!surface || element?.isConnected) return;
    const remaining = items();
    const target =
      remaining[
        closestFocus(
          anchor,
          remaining.map((node) => focusKey(node, remaining) ?? ""),
        )
      ];
    (target ?? surface.querySelector<HTMLElement>("h2"))?.focus({ preventScroll: true });
  };
}

function dated(iso: string | null | undefined, time: number): { iso: string; text: string } | undefined {
  return Number.isFinite(time) ? { iso: iso ?? "", text: relationshipDate.format(time) } : undefined;
}

function connectionView({ other, links }: IndexedConnection<RelationshipNode, RelationshipEdge>) {
  const introducersByLabel = new Map<string, Set<string>>();
  for (const { label, introducer } of links) {
    const key = label ?? "";
    let names = introducersByLabel.get(key);
    if (!names) {
      names = new Set<string>();
      introducersByLabel.set(key, names);
    }
    if (introducer) names.add(introducer.name);
  }
  const labels = [...introducersByLabel]
    .map(([label, names]) => (names.size ? `${label} · via ${[...names].join(", ")}` : label))
    .join(" · ");
  const latest = links[0];
  const date = latest ? dated(latest.when, latest.time) : undefined;
  return {
    id: other?.id ?? "",
    name: other?.name ?? "",
    meta: `${other ? (nodeKindLabel(other) ?? "") : ""} · ${labels}`,
    ...(date ? { date } : {}),
    evidence: links.map(({ id, summary, detail }) => {
      const excerpt = shortSummary(summary);
      const full = detail && detail.trim().replace(/\s+/g, " ") !== excerpt ? detail : undefined;
      return { id: id ?? "", excerpt, ...(full ? { detail: full } : {}) };
    }),
  };
}

/** The focused next step or note, when the record is the party it belongs to. */
function linkedView(snapshot: IndexedNetwork, node: RelationshipNode) {
  const step = snapshot.focused_step;
  const activity = snapshot.focused_activity;
  if (step && node.id === `party:${step.party_id}` && typeof step.what === "string") {
    // FocusedStep carries the optional source metadata fields inspected by stepOriginLabel.
    const origin = stepOriginLabel(step as Parameters<typeof stepOriginLabel>[0]);
    return {
      kind: "step" as const,
      lead: step.status === "done" ? "Done" : "Next step",
      text: step.what,
      ...(origin ? { origin } : {}),
    };
  }
  if (activity?.kind === "note" && node.id === `party:${activity.party_id}`) {
    const date = dated(activity.occurred_at, activity.occurred_at ? Date.parse(activity.occurred_at) : Number.NaN);
    return {
      kind: "note" as const,
      text: String(activity.summary ?? ""),
      ...(activity.author_name ? { author: activity.author_name } : {}),
      ...(date ? { date } : {}),
    };
  }
  return undefined;
}

function recordFacts(node: RelationshipNode, refs: RelationshipReferral | undefined) {
  const closed = refs ? refs.won + refs.lost : 0;
  const winRate =
    refs && refs.win_rate !== null
      ? `${Math.round(refs.win_rate * 100)}% · Won ${refs.won} of ${closed} closed ${closed === 1 ? "deal" : "deals"}`
      : null;
  const rawFacts: [string, string | false | null | undefined][] = [
    ["Territory", node.territory],
    ["Owner", node.owner ? partnerName(node.owner) : null],
    ["Deals sent", refs ? String(refs.deals) : null],
    ["Win rate", winRate],
  ];
  return rawFacts
    .filter((pair): pair is [string, string] => Boolean(pair[1]))
    .map(([label, value]) => ({ label, value }));
}

function recordSummary(summaryText: string | null | undefined) {
  const short = summaryText ? shortSummary(summaryText) : "";
  if (!short || !summaryText) return undefined;
  return {
    short,
    ...(summaryText.trim().replace(/\s+/g, " ") !== short ? { full: summaryText } : {}),
  };
}

/** What the pane shows for one record, read from the snapshot. */
function recordView(snapshot: IndexedNetwork, node: RelationshipNode) {
  const refs = snapshot.referrals.find((r) => r.node_id === node.id);
  const page =
    Object.hasOwn(RECORD_PAGES, node.kind) && typeof node.record_id === "string" && node.record_id
      ? RECORD_PAGES[node.kind]
      : null;
  const names = (id: string) => snapshot.nodes.find((n) => n.id === id)?.name;
  const linked = linkedView(snapshot, node);
  const summary = recordSummary(node.summary);
  const offers =
    snapshot.can_request_introductions === false
      ? []
      : snapshot.suggestions
          .filter((s) => [s.from, s.to, s.via].includes(node.id))
          .map((s) => ({
            id: s.id,
            route: [s.from, s.via, s.to]
              .filter((id): id is string => Boolean(id))
              .map(names)
              .filter(Boolean)
              .join(" → "),
          }));
  return {
    kind: nodeKindLabel(node) ?? "",
    name: node.name,
    ...(page && node.record_id
      ? { open: { href: `/${page[0]}?${page[1]}=${encodeURIComponent(node.record_id)}`, label: page[2] } }
      : {}),
    facts: recordFacts(node, refs),
    ...(linked ? { linked } : {}),
    hold: Boolean(node.contact_state && node.contact_state !== "active"),
    ...(summary ? { summary } : {}),
    filedIntroductions: snapshot.can_request_introductions === false,
    offers,
    connections: (snapshot.connectionsByNode.get(node.id) ?? []).map(connectionView),
  };
}

function linkedEntryFromAddress(focus: string | null, step: string | null, activity: string | null): LinkedEntry {
  if (!focus?.startsWith("party:")) return null;
  if (step && UUID.test(step)) return { step: step.toLowerCase() };
  if (activity && UUID.test(activity)) return { activity: activity.toLowerCase() };
  return null;
}

export function mountRelationshipNetwork({
  document,
  window,
  client,
  intervalMs,
}: {
  document: Document;
  window: Window & typeof globalThis;
  client: RelationshipClient;
  intervalMs?: number;
}) {
  const builders = dom(document);
  const { el, svg, fragment } = builders;
  const requireEl = (id: string): HTMLElement => {
    const node = document.getElementById(id);
    if (!node) throw new Error(`Missing network element #${id}`);
    return node;
  };
  const requireBtn = (id: string): HTMLButtonElement => {
    const node = document.getElementById(id);
    if (!(node instanceof HTMLButtonElement)) throw new Error(`Missing network button #${id}`);
    return node;
  };

  const phone = window.matchMedia(TOUCH_LAYOUT);
  const wide = window.matchMedia("(min-width: 1280px)");
  const filterTemplate = document.getElementById("networkFilterMenu");
  if (
    !(filterTemplate instanceof HTMLTemplateElement) ||
    !(filterTemplate.content.firstElementChild instanceof HTMLElement)
  ) {
    throw new Error("Missing #networkFilterMenu template");
  }
  const clonedFilter = filterTemplate.content.firstElementChild.cloneNode(true);
  if (!(clonedFilter instanceof HTMLElement)) throw new Error("Expected HTMLElement in #networkFilterMenu");
  const filterMenu = clonedFilter;
  const field = (id: string): HTMLElement => {
    const node = filterMenu.querySelector<HTMLElement>(`#${id}`);
    if (!node) throw new Error(`Missing network filter field #${id}`);
    return node;
  };
  const fieldInput = (id: string): HTMLInputElement => {
    const node = field(id);
    if (!(node instanceof HTMLInputElement)) throw new Error(`Expected input #${id}`);
    return node;
  };
  const fieldSelect = (id: string): HTMLSelectElement => {
    const node = field(id);
    if (!(node instanceof HTMLSelectElement)) throw new Error(`Expected select #${id}`);
    return node;
  };

  const paneHost = requireEl("networkPaneHost");
  const canvas = requireEl("networkCanvas");
  const localEvents = new window.AbortController();
  const empty = (message: string) => el("p", { class: "rel-empty" }, message);
  // An introduction runs one way, so its legend line ends in the same filled arrowhead its wires draw.
  const introLegend = document.querySelector('.rel-legend .rel-line[data-edge="can_introduce"]');
  introLegend?.querySelector("path")?.setAttribute("d", "M1 6H17");
  introLegend?.append(svg("path", { class: "rel-line-head", d: "M23 6L16 2.5L16 9.5Z" }));
  const introClient: Parameters<typeof mountIntroductionRequest>[0]["client"] = {
    getRelationshipNetwork: () => client.getRelationshipNetwork(),
    linkParties: (args) => {
      if (!client.linkParties) return Promise.reject(new Error("linkParties unavailable"));
      return client.linkParties(args);
    },
  };
  const intro = mountIntroductionRequest({
    document,
    client: introClient,
    validNetwork,
    onConfirmed: () => {
      void auto.refresh();
    },
    recoveryHost: requireEl("networkNotice").parentElement ?? document.body,
  });
  const detail = mountRelationshipPane({
    host: paneHost,
    onSelect: (id) => select(id),
    onClose: () => {
      paneOpen = false;
      paintChrome();
      highlight();
      // Focus left with the pane goes back to what opened it; focus a partner moved elsewhere stays put.
      if (document.activeElement === document.body || !document.activeElement) {
        openerElement()?.focus({ preventScroll: true });
      }
    },
    onReviewIntroduction: (id) => {
      if (snapshot) intro.open(snapshot, id);
    },
    onConfirmFiledIntroduction: async (id, version) => {
      if (!client.savePartnerRecordOnce) return false;
      const result = await client.savePartnerRecordOnce(
        `/api/engine/relationships/mail-introductions/${encodeURIComponent(id)}/confirm`,
        "introduction_id",
        { version },
      );
      if (result.ok) void auto.refresh();
      return result.ok;
    },
    onReadAgain: () => {
      void auto.refresh();
    },
  });

  let snapshot: IndexedNetwork | null = null;
  let epoch = 0;
  let disposed = false;
  let focus: string | null = null;
  let category: string | null = null;
  let opener: OpenerState | null = null;
  let trail: string[] = [];
  let expanded: { in: boolean; out: boolean } = { in: false, out: false };
  let openPopover: PopoverHandle | null = null;

  const params = new URLSearchParams(window.location.search);
  const currentFilters: {
    q: string;
    territory: string;
    vertical: string;
    kind: RelationshipKind;
    owner: string;
  } = {
    q: params.get("q") || "",
    territory: params.get("territory") || "",
    vertical: params.get("vertical") || "",
    kind: relationshipKind(params.get("kind")),
    owner: params.get("owner") || "",
  };
  const paramView = params.get("view");
  let view: RelationshipView = isRelationshipView(paramView) ? paramView : "map";
  let paneOpen = wide.matches && !phone.matches;
  fieldInput("networkSearch").value = currentFilters.q;
  focus = params.get("node");
  category = view === "map" && !focus ? params.get("category") || null : null;
  let teamDealId = params.get("deal");
  let linkedEntry = linkedEntryFromAddress(focus, params.get("step"), params.get("activity"));
  let openLinkedRecord = Boolean(focus);
  let linkedReview = params.get("review");

  requireEl("networkPaneToggle").append(icon("pane"));
  requireEl("networkFilter").prepend(icon("filter"));
  requireEl("networkRefresh").append(icon("refresh"));
  const centreChevron = icon("chevron", 14);
  centreChevron.classList.add("rel-centre-chevron");
  requireEl("networkCentre").append(centreChevron);

  const address = ({ push = false }: { push?: boolean } = {}): void => {
    const url = new URL(window.location.href);
    const activeCategory = view === "map" && !focus ? category || "" : "";
    const entries: Record<string, string | null | undefined> = {
      ...currentFilters,
      view: view === "map" ? "" : view,
      node: focus || "",
      category: activeCategory,
      deal: view === "teams" ? teamDealId : "",
      step: linkedEntry && "step" in linkedEntry ? linkedEntry.step : undefined,
      activity: linkedEntry && "activity" in linkedEntry ? linkedEntry.activity : undefined,
    };
    for (const [key, value] of Object.entries(entries)) {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    }
    const historyState = {
      view,
      category: activeCategory || null,
      focus,
      teamDealId: view === "teams" ? teamDealId : null,
    };
    if (push && url.href !== window.location.href) window.history.pushState(historyState, "", url);
    else window.history.replaceState(historyState, "", url);
  };

  /** A redraw replaces the map card or row that opened the pane, so the opener is found again by its record. */
  const openerElement = (): HTMLElement | undefined => {
    if (!opener || opener.element.isConnected) return opener?.element;
    const nodes = [
      ...((opener.surface ? document.getElementById(opener.surface) : null)?.querySelectorAll<HTMLElement>(
        "[data-node]",
      ) ?? []),
    ];
    if (opener.suggestion) {
      const offer = nodes.find((node) => node.dataset.suggestion === opener?.suggestion);
      if (offer) return offer;
    }
    return nodes.find((node) => node.dataset.node === opener?.node);
  };

  const filteredNetwork = (source: IndexedNetwork): IndexedNetwork => {
    // filterNetwork preserves all IndexedNetwork fields while filtering nodes/edges/referrals/suggestions.
    return filterNetwork(source, currentFilters) as IndexedNetwork;
  };
  const mapNetwork = (source: IndexedNetwork) => peopleNetwork(filteredNetwork(source));
  const mapCentre = ({ nodes }: { nodes: readonly RelationshipNode[] }) =>
    nodes.find((n) => n.id === focus) ?? nodes.find((n) => n.id === trail.at(-1));
  const focusedRecord = () => {
    const node = focus ? snapshot?.nodes.find((n) => n.id === focus) : null;
    return node && snapshot ? recordView(snapshot, node) : null;
  };
  const showDetail = (): void => {
    const record = focusedRecord();
    if (record && focus) detail.show(record, focus, { touch: phone.matches });
    else detail.close();
  };
  const collapseSides = (): void => {
    expanded = { in: false, out: false };
  };
  const chosenDeal = (deals: readonly RelationshipNode[]) =>
    deals.find((deal) => deal.id === teamDealId) ?? deals[0] ?? null;

  const redrawWires = (): void => {
    const grid = canvas.querySelector<HTMLElement>(".rel-lens-grid, .rel-camps");
    if (!grid) return;
    if (grid.classList.contains("rel-lens-grid")) drawLensWires(svg, grid);
    else drawCampBridges(svg, grid);
  };
  const canvasResize = window.ResizeObserver ? new window.ResizeObserver(redrawWires) : null;
  let wireFrame = 0;
  canvas.addEventListener(
    "scroll",
    () => {
      if (wireFrame) return;
      // eslint-disable-next-line no-restricted-syntax -- Scroll redraws wires only once per animation frame without network reads.
      wireFrame = window.requestAnimationFrame(() => {
        wireFrame = 0;
        redrawWires();
      });
    },
    { capture: true, passive: true, signal: localEvents.signal },
  );

  const selectedTableRow = (table: Element, active: string | null): HTMLElement | null => {
    if (!active) return null;
    const rows = [...table.querySelectorAll<HTMLElement>("[data-node]")];
    if (opener?.element.isConnected && table.contains(opener.element) && opener.element.dataset.node === active) {
      return opener.element;
    }
    if (opener?.suggestion && opener.node === active) {
      const offer = rows.find((row) => row.dataset.suggestion === opener?.suggestion);
      if (offer) return offer;
    }
    return (
      rows.find((row) => row.dataset.node === active && !row.classList.contains("rel-intro")) ??
      rows.find((row) => row.dataset.node === active) ??
      null
    );
  };

  const highlight = (): void => {
    const active = focus;
    const selectedSeat = [...canvas.querySelectorAll<HTMLElement>(".rel-seat > .rel-node")].find(
      (node) => node.dataset.node === focus,
    );
    const ties = new Set(
      [...(selectedSeat?.parentElement?.querySelectorAll<HTMLElement>(".rel-tie") ?? [])].map(
        (tie) => tie.dataset.node,
      ),
    );
    for (const node of document.querySelectorAll<HTMLElement>("#networkCanvas :is(.rel-node, .rel-lens-focus)")) {
      const current = Boolean(active) && node.dataset.node === active;
      node.classList.toggle("is-selected", current);
      if (node.matches(".rel-node")) node.classList.toggle("is-near", ties.has(node.dataset.node));
      if (current) node.setAttribute("aria-current", "true");
      else node.removeAttribute("aria-current");
    }
    for (const table of document.querySelectorAll(".rel-table")) {
      const chosen = selectedTableRow(table, active);
      for (const row of table.querySelectorAll<HTMLElement>("[data-node]")) {
        const current = row === chosen;
        row.classList.toggle("is-selected", current);
        if (current) row.setAttribute("aria-current", "true");
        else row.removeAttribute("aria-current");
      }
    }
    redrawWires();
  };

  const select = (id: string, trigger?: HTMLElement | null, { sheet = true }: { sheet?: boolean } = {}): void => {
    const hadCategory = Boolean(category);
    if (focus !== id) linkedEntry = null;
    focus = id;
    category = null;
    if (trigger) {
      opener = {
        element: trigger,
        surface: trigger.closest<HTMLElement>("[data-relationship-surface]")?.id,
        node: id,
        suggestion: trigger.dataset.suggestion,
      };
    }
    address({ push: hadCategory });
    if ((phone.matches && sheet) || (!phone.matches && trigger)) paneOpen = true;
    if (paneOpen && (!phone.matches || sheet)) showDetail();
    const centre = canvas.querySelector<HTMLElement>(".rel-lens-focus");
    if (
      view === "map" &&
      snapshot &&
      centre?.dataset.node !== id &&
      filteredNetwork(snapshot).nodes.some((node) => node.id === id)
    ) {
      render();
    } else {
      highlight();
      paintChrome();
    }
  };

  const renderTeamCanvas = (filtered: IndexedNetwork): [Node, string] => {
    const deal = chosenDeal(teamDeals(filtered));
    const team = deal && dealTeam(filtered, deal.id);
    if (!team) return [empty("No deals with people on them"), ""];
    const camps = dealCamps(team, filtered, partnerName);
    const count = camps.reduce((total, camp) => total + camp.seats.length + Number(Boolean(camp.head)), 0);
    const summary = `${count} ${count === 1 ? "person" : "people"} on ${deal.name}`;
    return [renderTeams(builders, { ...team, camps, nodeMeta, ownerName: partnerName }), summary];
  };

  const renderPeopleCanvas = (filtered: IndexedNetwork): [Node, string] => {
    const explicit = mapCentre(filtered);
    const network = peopleNetwork(filtered, explicit?.id);
    const lens = explicit ? egoLens(network, explicit.id) : null;
    if (!lens) return [empty("No matching relationships"), ""];
    const { centre } = lens;
    if (trail.at(-1) !== centre.id) {
      trail = [centre.id];
      collapseSides();
    }
    const nodes = new Map(filtered.nodes.map((node) => [node.id, node]));
    const rendered = renderLens(builders, {
      deals: (network.connectionsByNode.get(centre.id) ?? []).filter(
        ({ other }) => other?.kind === "deal" && !other.outcome,
      ).length,
      lens,
      paths: warmPaths(network, centre.id),
      trail: trail.map((id) => nodes.get(id)).filter((node): node is RelationshipNode => Boolean(node)),
      focus,
      expanded,
      nodeMeta,
      ownerName: partnerName,
      // relationship_outcomes is validated inside renderLens when rendering the outcomes panel.
      outcomes: network.relationship_outcomes as Parameters<typeof renderLens>[1]["outcomes"],
      outcomesOpen: Boolean(canvas.querySelector(".relationship-outcomes[open]")),
    });
    const connected = new Set(network.edges.flatMap(participants)).size;
    const summary = connected
      ? `${connected} connected records · ${network.edges.length} ${network.edges.length === 1 ? "relationship" : "relationships"}`
      : "No relationships among these records";
    return [rendered, summary];
  };

  const paintCanvas = (filtered: IndexedNetwork): void => {
    const browsing = view === "map" && !focus;
    const [rendered, summary] = browsing
      ? renderCategories(filtered)
      : view === "teams"
        ? renderTeamCanvas(filtered)
        : renderPeopleCanvas(filtered);
    canvas.classList.toggle("rel-browse", browsing);
    canvasResize?.disconnect();
    canvas.replaceChildren(rendered);
    requireEl("networkSummary").textContent = summary;
    highlight();
    const grid = canvas.querySelector(".rel-lens-grid, .rel-camps");
    if (grid) canvasResize?.observe(grid);
  };

  const pivot = (id: string, trigger: HTMLElement): void => {
    const before = trigger.getBoundingClientRect();
    if (trail.at(-1) !== id) collapseSides();
    trail = nextTrail(trail, id);
    select(id, trigger, { sheet: false });
    const grid = canvas.querySelector<HTMLElement>(".rel-lens-grid");
    if (!grid) return;
    const centre = grid.querySelector<HTMLElement>(".rel-lens-focus");
    centre?.focus({ preventScroll: true });
    if (phone.matches) centre?.scrollIntoView({ block: "nearest" });
    playPivot(grid, before);
  };

  canvas.onclick = (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest<HTMLButtonElement>("button");
    if (!button) return;
    if (button.dataset.category) {
      category = button.dataset.category;
      address({ push: true });
      render();
      canvas.scrollTop = 0;
      canvas.querySelector<HTMLElement>("h3")?.focus();
    } else if (button.dataset.more === "in" || button.dataset.more === "out") {
      const side = button.dataset.more;
      expanded[side] = true;
      if (snapshot) paintCanvas(filteredNetwork(snapshot));
      canvas.querySelectorAll<HTMLElement>(`[data-side="${side}"] .rel-node`)[LENS_CAP]?.focus();
    } else if (button.dataset.crumb || button.matches(".rel-lens-side .rel-node, .rel-path-node")) {
      const nextId = button.dataset.crumb ?? button.dataset.node;
      if (nextId) pivot(nextId, button);
    } else if (button.dataset.node) {
      const browsing = canvas.classList.contains("rel-browse");
      select(button.dataset.node, button, { sheet: !browsing });
      if (browsing) {
        canvas.scrollTop = 0;
        requireEl("networkCategoriesBack").scrollIntoView({ block: "start", behavior: "instant" });
        canvas.querySelector<HTMLElement>(".rel-lens-focus")?.focus({ preventScroll: true });
      }
    }
  };

  const row = (node: RelationshipNode, cells: string[], { includeKind = false }: { includeKind?: boolean } = {}) => {
    const kind = includeKind ? (NODE_LABELS[node.kind] ?? node.kind) : "";
    return el(
      "button",
      { type: "button", class: "v2-row rel-row", "data-node": node.id },
      el(
        "span",
        { class: "v2-row-title" },
        nodeGlyph(node.kind, svg),
        kind ? el("span", { class: "sr-only" }, `${kind}, `) : "",
        el("span", { class: "rel-row-name" }, node.name),
      ),
      cells.map((cell) => el("span", { class: "rel-row-cell" }, cell)),
    );
  };
  const categoryKey = (node: RelationshipNode): string =>
    node.kind === "vendor" && nodeKindLabel(node) !== NODE_LABELS.vendor ? `vendor:${nodeKindLabel(node)}` : node.kind;
  const categoryLabel = (key: string): string => {
    if (key === "vendor") return "Other vendors";
    const type = key.slice("vendor:".length);
    return GROUP_LABELS[key] ?? VENDOR_GROUP_LABELS.get(type) ?? type;
  };
  const recordCount = (count: number): string => `${count} ${count === 1 ? "record" : "records"}`;
  const connectionCount = (node: RelationshipNode): string => {
    const count = snapshot?.connectionsByNode.get(node.id)?.length ?? 0;
    return `${count} ${count === 1 ? "connection" : "connections"}`;
  };

  const renderCategories = ({ nodes }: { nodes: readonly RelationshipNode[] }): [Node, string] => {
    const groups = new Map<string, RelationshipNode[]>();
    for (const node of nodes) {
      const key = categoryKey(node);
      const group = groups.get(key);
      if (group) group.push(node);
      else groups.set(key, [node]);
    }
    const clients = nodes.filter(isRelationshipClient);
    if (clients.length) groups.set("client", clients);
    if (category) {
      const records = groups.get(category) ?? [];
      return [
        fragment(
          el("h3", { class: "vendor-scope-title", tabindex: "-1" }, categoryLabel(category)),
          records.length
            ? el(
                "ul",
                { class: "rel-browse-list", role: "list" },
                records.map((node) => el("li", null, row(node, [nodeMeta(node), connectionCount(node)]))),
              )
            : empty("No matching relationships"),
        ),
        recordCount(records.length),
      ];
    }
    const keys = [...groups.keys()].sort((a, b) => {
      const rank = (key: string) => {
        if (key === "client") return 0;
        if (key.startsWith("vendor:")) return 1;
        if (key === "vendor") return 2;
        return 3;
      };
      return rank(a) - rank(b) || categoryLabel(a).localeCompare(categoryLabel(b));
    });
    return [
      keys.length
        ? el(
            "ul",
            { class: "vendor-tile-grid", role: "list", "aria-label": "Categories" },
            keys.map((key) =>
              el(
                "li",
                null,
                el(
                  "button",
                  { type: "button", class: "vendor-tile", "data-category": key },
                  el(
                    "span",
                    { class: "vendor-tile-head" },
                    el("span", { class: "vendor-tile-name" }, categoryLabel(key)),
                    " ",
                    el("span", { class: "vendor-tile-count" }, groups.get(key)?.length ?? 0),
                  ),
                ),
              ),
            ),
          )
        : empty("No matching relationships"),
      recordCount(nodes.length),
    ];
  };

  const paintList = (filtered: IndexedNetwork): void => {
    const groups = KIND_ORDER.map(
      (kind) =>
        [
          kind,
          filtered.nodes.filter((node) => {
            const listKind = currentFilters.kind !== "vendor" && isRelationshipClient(node) ? "client" : node.kind;
            return listKind === kind;
          }),
        ] as const,
    ).filter(([, nodes]) => nodes.length);
    requireEl("networkNodes").replaceChildren(
      ...(groups.length
        ? groups.map(([kind, nodes]) =>
            el(
              "section",
              { class: "rel-group", "aria-labelledby": `group-${kind}` },
              el(
                "h3",
                { class: "rel-group-heading", id: `group-${kind}` },
                `${GROUP_LABELS[kind]} `,
                el("span", { class: "v2-count" }, String(nodes.length)),
              ),
              el(
                "ul",
                { role: "list" },
                nodes.map((n) =>
                  el("li", null, row(n, [n.territory || "", n.owner ? partnerName(n.owner) : "", connectionCount(n)])),
                ),
              ),
            ),
          )
        : [empty("No matching relationships")]),
    );
  };

  const paintReferrals = (filtered: IndexedNetwork): { referrers: number; offers: number } => {
    const referrals = [...filtered.referrals].sort((a, b) => b.deals - a.deals || a.node_id.localeCompare(b.node_id));
    requireEl("networkReferralCount").textContent = String(referrals.length);
    requireEl("networkReferrals").replaceChildren(
      referrals.length
        ? el(
            "ul",
            { role: "list" },
            referrals
              .map((r) => {
                const n = filtered.nodes.find((node) => node.id === r.node_id);
                if (!n) return null;
                const open = r.deals - r.won - r.lost;
                return el(
                  "li",
                  null,
                  row(
                    n,
                    [
                      `${r.deals} ${r.deals === 1 ? "deal" : "deals"} sent`,
                      `${r.won} won · ${r.lost} lost · ${open} open`,
                      r.win_rate === null ? "" : `${Math.round(r.win_rate * 100)}% win rate`,
                    ],
                    { includeKind: true },
                  ),
                );
              })
              .filter((item): item is HTMLLIElement => item !== null),
          )
        : empty("No deal referrals recorded"),
    );
    const routeHops = (path: readonly { name: string }[]) => {
      const parts = introductionRouteLabel(path).split(" → ");
      return parts.flatMap((part, index) => [
        index ? " " : "",
        el("span", { class: "rel-route-hop" }, index < parts.length - 1 ? `${part} →` : part),
      ]);
    };
    const allIntros = introductionSuggestions(filtered, { limit: filtered.suggestions.length });
    const intros = allIntros.slice(0, 6);
    requireEl("networkIntroductionCount").textContent =
      allIntros.length > intros.length ? `${intros.length} of ${allIntros.length}` : String(allIntros.length);
    requireEl("networkIntroductions").replaceChildren(
      intros.length
        ? el(
            "ul",
            { role: "list" },
            intros.map((s) =>
              el(
                "li",
                null,
                el(
                  "button",
                  { type: "button", class: "v2-row rel-row rel-intro", "data-node": s.to, "data-suggestion": s.id },
                  el("span", { class: "v2-row-title" }, ...routeHops(s.path)),
                  el("span", { class: "rel-row-cell rel-intro-reason" }, s.reason),
                  el("span", { class: "rel-row-cell rel-intro-status" }, "Introducer willingness unconfirmed"),
                ),
              ),
            ),
          )
        : empty("No offered introductions"),
    );
    return { referrers: referrals.length, offers: allIntros.length };
  };

  const paintCentreControl = (teams: boolean): void => {
    const filtered = snapshot && (teams || focus) ? filteredNetwork(snapshot) : null;
    const deal = teams && filtered ? chosenDeal(teamDeals(filtered)) : null;
    const centre = !teams && filtered ? mapCentre(filtered) : null;
    const centreBtn = requireBtn("networkCentre");
    const labelEl = centreBtn.querySelector(".rel-centre-label");
    if (labelEl) labelEl.textContent = teams ? "Deal" : "Centered on";
    requireEl("networkCentreName").textContent = teams
      ? (deal?.name ?? "None yet")
      : (centre?.name ?? "Choose a record");
    centreBtn.disabled = !snapshot || (teams && !deal);
  };

  const paintChrome = (): void => {
    const tabs = [...requireEl("networkViews").querySelectorAll<HTMLElement>("[data-view]")];
    for (const tab of tabs) {
      const active = tab.dataset.view === view;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
    }
    // Network and Deal Teams share the map, so a surface shows while any of its tabs is chosen.
    for (const tab of tabs) {
      const controls = tab.getAttribute("aria-controls");
      if (!controls) continue;
      requireEl(controls).hidden = !tabs.some(
        (one) => one.dataset.view === view && one.getAttribute("aria-controls") === controls,
      );
    }
    const chosenTab = tabs.find((tab) => tab.dataset.view === view);
    if (DRAWN_VIEWS.has(view) && chosenTab) requireEl("mapView").setAttribute("aria-labelledby", chosenTab.id);
    requireEl("networkHeading").textContent =
      view === "teams" ? "Deal team" : focus ? "Relationship map" : "Relationship categories";
    requireEl("networkCategoriesBack").hidden = view !== "map" || !snapshot || !(category || focus);
    requireEl("networkLegend").hidden = view === "map" && !focus;
    paintCentreControl(view === "teams");
    const chipCandidates: readonly [string, string][] = [
      ["q", currentFilters.q ? `“${currentFilters.q}”` : ""],
      ["kind", currentFilters.kind ? (GROUP_LABELS[currentFilters.kind] ?? "") : ""],
      ["territory", currentFilters.territory],
      ["vertical", currentFilters.vertical],
    ];
    const chips = chipCandidates.filter(([, label]) => Boolean(label));
    requireEl("networkFilterCount").textContent = chips.length ? String(chips.length) : "";
    requireEl("networkChips").replaceChildren(
      ...chips.map(([key, label]) =>
        el(
          "span",
          { class: "v2-chip" },
          label,
          el("button", { type: "button", "data-clear": key, "aria-label": `Remove ${label}` }, icon("close")),
        ),
      ),
    );
    const toggle = requireBtn("networkPaneToggle");
    toggle.setAttribute("aria-expanded", String(detail.open));
    toggle.disabled = !snapshot || !focusedRecord();
  };

  const paintNetwork = (): void => {
    paintChrome();
    if (!snapshot) {
      trail = [];
      collapseSides();
      canvasResize?.disconnect();
      requireEl("networkSummary").textContent = "";
      for (const id of ["networkCanvas", "networkNodes", "networkIntroductions", "networkReferrals"]) {
        requireEl(id).replaceChildren();
      }
      requireEl("networkReferralCount").textContent = requireEl("networkIntroductionCount").textContent = "";
      return;
    }
    if (focus && !snapshot.nodes.some((n) => n.id === focus)) {
      focus = null;
      linkedEntry = null;
      address();
      detail.close();
      paintChrome();
    }
    const filtered = filteredNetwork(snapshot);
    paintList(filtered);
    const referralCounts = paintReferrals(filtered);
    if (DRAWN_VIEWS.has(view)) {
      paintCanvas(filtered);
    } else {
      canvasResize?.disconnect();
      canvas.replaceChildren();
      if (view === "referrals") {
        requireEl("networkSummary").textContent =
          `${referralCounts.referrers} ${referralCounts.referrers === 1 ? "referrer" : "referrers"} · ${referralCounts.offers} ${referralCounts.offers === 1 ? "offer" : "offers"}`;
      } else {
        requireEl("networkSummary").textContent = recordCount(filtered.nodes.length);
      }
      highlight();
    }
  };

  const render = (): void => {
    const restoreFocus = preserveRelationshipFocus(document.activeElement);
    paintNetwork();
    if (!focus && detail.open) {
      showDetail();
      highlight();
    }
    restoreFocus();
  };

  const paintOwners = (): void => {
    const host = requireEl("networkOwner");
    const partnerRank: Readonly<Record<string, number>> = { joe: 0, dell: 1 };
    const owners = [
      ...new Set((snapshot?.nodes || []).map((n) => n.owner).filter((owner): owner is string => Boolean(owner))),
    ].sort((a, b) => (partnerRank[a] ?? 9) - (partnerRank[b] ?? 9) || a.localeCompare(b));
    if (currentFilters.owner && !owners.includes(currentFilters.owner)) owners.push(currentFilters.owner);
    // Rebuilding only when the owners change keeps focus on a chosen owner across refreshes.
    if (host.dataset.owners !== owners.join(",")) {
      host.dataset.owners = owners.join(",");
      host.replaceChildren(
        fragment(
          owners.length
            ? ["", ...owners].map((v) =>
                el("button", { type: "button", class: "v2-segment", "data-owner": v }, v ? partnerName(v) : "All"),
              )
            : "",
        ),
      );
    }
    host.hidden = !owners.length;
    for (const option of host.querySelectorAll<HTMLElement>("[data-owner]")) {
      option.setAttribute("aria-pressed", String(option.dataset.owner === currentFilters.owner));
    }
  };

  const facets = (): void => {
    paintOwners();
    for (const [id, key, label] of [
      ["networkTerritory", "territory", "All territories"],
      ["networkVertical", "vertical", "All verticals"],
    ] as const) {
      const control = fieldSelect(id);
      const value = currentFilters[key];
      const values = [
        ...new Set(
          (snapshot?.nodes || [])
            .flatMap((n): readonly (string | null | undefined)[] =>
              key === "vertical" ? (n.verticals ?? []) : [n.territory],
            )
            .filter((entry): entry is string => Boolean(entry)),
        ),
      ].sort();
      control.replaceChildren(
        fragment([el("option", { value: "" }, label), values.map((v) => el("option", { value: v }, v))]),
      );
      if (snapshot && value && !values.includes(value)) control.add(new window.Option(value, value));
      control.value = value;
    }
  };

  const invalidate = (): void => {
    snapshot = null;
    if (!openLinkedRecord) {
      focus = null;
      linkedEntry = null;
    }
    openPopover?.close();
    detail.close();
    facets();
    render();
    requireEl("networkUpdated").textContent = "Updating…";
  };

  const showReadFailure = (error: unknown): void => {
    const status = errorStatus(error);
    const expired = status === 401 || status === 403;
    if (expired) intro.retire();
    if (expired || !snapshot || Date.parse(snapshot.valid_until) <= Date.now()) invalidate();
    const noticeEl = requireEl("networkNotice");
    noticeEl.hidden = false;
    noticeEl.replaceChildren(
      fragment(
        expired
          ? el("a", { href: "/auth/login?return_to=%2Frelationships" }, "Sign in")
          : [
              "Connections temporarily unavailable. ",
              el("button", { type: "button", class: "v2-btn v2-btn--secondary" }, "Retry"),
            ],
      ),
    );
    if (!expired) {
      const retryBtn = noticeEl.querySelector<HTMLButtonElement>("button");
      if (retryBtn) retryBtn.onclick = () => void auto.refresh();
      detail.showReadError();
    }
    requireEl("networkUpdated").textContent = "Updating…";
  };

  const refresh = async ({ signal }: { signal?: AbortSignal } = {}): Promise<void> => {
    const seq = ++epoch;
    requireEl("networkRefresh").setAttribute("aria-busy", "true");
    try {
      const next = await readWithDeadline(
        (s) => client.getRelationshipNetwork({ signal: s, ...linkedEntry }),
        signal ? { signal } : {},
      );
      if (disposed || seq !== epoch) return;
      if (!validNetwork(next) || Date.parse(next.valid_until) <= Date.now()) throw Error("invalid_network");
      // validNetwork and readableNetwork produce the node/edge/suggestion shapes of IndexedNetwork.
      const network = readableNetwork(next) as Omit<IndexedNetwork, "connectionsByNode">;
      const indexed: IndexedNetwork = {
        ...network,
        connectionsByNode: indexConnections(network),
      };
      const built: IndexedNetwork = { ...indexed, nodes: directoryNodes(indexed) };
      snapshot = built;
      const ids = new Set(built.nodes.map(({ id }) => id));
      trail = trail.filter((id) => ids.has(id));
      facets();
      requireEl("networkNotice").hidden = true;
      requireEl("networkUpdated").textContent = updatedLabel(next.observed_at, BUSINESS_TIME_ZONE);
      render();
      detail.update(focusedRecord());
      const linked = openLinkedRecord && built.nodes.some((node) => node.id === focus);
      openLinkedRecord = false;
      if (linked) {
        paneOpen = true;
        showDetail();
        paintChrome();
        highlight();
        detail.focusEntry();
      } else if (paneOpen && !detail.open) {
        showDetail();
        highlight();
      }
      if (linkedReview) {
        const review = linkedReview;
        linkedReview = null;
        const url = new URL(window.location.href);
        url.searchParams.delete("review");
        window.history.replaceState(window.history.state, "", url);
        if (
          built.can_request_introductions !== false &&
          built.suggestions.some(({ id, to }) => id === review && to === focus)
        ) {
          intro.open(built, review);
        }
      }
      paintChrome();
    } catch (error) {
      if (disposed || seq !== epoch) return;
      showReadFailure(error);
    } finally {
      if (seq === epoch) requireEl("networkRefresh").setAttribute("aria-busy", "false");
    }
  };

  const liveRefresh = mountLiveRefresh({ document, subscribe: subscribeLive, keys: ["relationships"], refresh });
  const auto = mountAutoRefresh({
    document,
    window,
    refresh: liveRefresh.refresh,
    ...(intervalMs !== undefined ? { intervalMs } : {}),
    periodic: false,
  });

  const selectView = (next: RelationshipView): void => {
    view = next;
    category = null;
    address();
    render();
  };

  requireEl("networkCategoriesBack").onclick = () => {
    const previous = category;
    category = null;
    focus = null;
    trail = [];
    linkedEntry = null;
    opener = null;
    collapseSides();
    detail.close();
    address({ push: true });
    render();
    canvas.scrollTop = 0;
    window.scrollTo({ top: 0, behavior: "instant" });
    const tile = [...canvas.querySelectorAll<HTMLElement>("[data-category]")].find(
      (button) => button.dataset.category === previous,
    );
    (tile ?? requireEl("networkHeading")).focus({ preventScroll: true });
  };
  requireEl("networkViews").onclick = (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const tab = target.closest<HTMLElement>("[data-view]");
    const next = tab?.dataset.view ?? null;
    if (isRelationshipView(next) && next !== view) selectView(next);
  };
  requireEl("networkViews").onkeydown = (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const index = VIEWS.indexOf(view);
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? VIEWS.length - 1
          : (index + (event.key === "ArrowRight" ? 1 : -1) + VIEWS.length) % VIEWS.length;
    const nextView = VIEWS[next];
    if (!nextView) return;
    selectView(nextView);
    requireEl("networkViews").querySelector<HTMLElement>(`[data-view="${nextView}"]`)?.focus();
  };
  window.addEventListener(
    "popstate",
    () => {
      const nextParams = new URLSearchParams(window.location.search);
      const nextView = nextParams.get("view");
      view = isRelationshipView(nextView) ? nextView : "map";
      currentFilters.q = nextParams.get("q") || "";
      currentFilters.territory = nextParams.get("territory") || "";
      currentFilters.vertical = nextParams.get("vertical") || "";
      currentFilters.kind = relationshipKind(nextParams.get("kind"));
      currentFilters.owner = nextParams.get("owner") || "";
      fieldInput("networkSearch").value = currentFilters.q;
      fieldSelect("networkTerritory").value = currentFilters.territory;
      fieldSelect("networkVertical").value = currentFilters.vertical;
      kindControl.setValue(currentFilters.kind);
      paintOwners();
      focus = nextParams.get("node");
      category = view === "map" && !focus ? nextParams.get("category") || null : null;
      teamDealId = nextParams.get("deal");
      linkedEntry = linkedEntryFromAddress(focus, nextParams.get("step"), nextParams.get("activity"));
      trail = focus ? [focus] : [];
      collapseSides();
      openPopover?.close();
      if (!focus) detail.close();
      else if (paneOpen) showDetail();
      render();
    },
    { signal: localEvents.signal },
  );
  window.addEventListener(
    "doctorcre-session-invalidated",
    () => {
      intro.retire();
      epoch++;
      invalidate();
    },
    { signal: localEvents.signal },
  );
  // Escape closes the docked pane from anywhere except a field or an open menu, which close themselves first.
  document.addEventListener(
    "keydown",
    (event) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        phone.matches ||
        !detail.open ||
        document.querySelector(".v2-popover:popover-open")
      ) {
        return;
      }
      const target = event.target;
      if (target instanceof Element && target.closest(".v2-popover, dialog[open], input, select, textarea")) return;
      event.preventDefault();
      detail.close();
    },
    { signal: localEvents.signal },
  );
  /** A phone header has no room beside the shell's search and account, so the views take the band's first line, above Owner and Filter. */
  const placeViews = () => {
    const target =
      (phone.matches && document.getElementById("appTabsSlot")) || requireEl("networkPaneToggle").parentElement;
    target?.prepend(requireEl("networkViews"));
  };
  phone.addEventListener(
    "change",
    () => {
      detail.close();
      placeViews();
      render();
    },
    { signal: localEvents.signal },
  );
  placeViews();

  const applyFilters = (): void => {
    if (disposed) return;
    collapseSides();
    if (snapshot && focus && !filteredNetwork(snapshot).nodes.some((n) => n.id === focus)) {
      trail = [];
      focus = null;
      linkedEntry = null;
      detail.close();
    }
    render();
    address();
  };

  const kindControl = mountRelationshipKindFilter(field("networkKindFilter"), {
    value: currentFilters.kind,
    onChange(kind) {
      filterMenu.querySelector<HTMLElement>("#networkKind")?.focus();
      currentFilters.kind = kind;
      applyFilters();
    },
  });
  for (const id of ["networkSearch", "networkTerritory", "networkVertical"] as const) {
    // eslint-disable-next-line no-restricted-syntax -- Registers input/change callbacks for only 3 network filters; 0 lifecycle reads.
    field(id).addEventListener(
      id === "networkSearch" ? "input" : "change",
      () => {
        currentFilters.q = fieldInput("networkSearch").value;
        currentFilters.territory = fieldSelect("networkTerritory").value;
        currentFilters.vertical = fieldSelect("networkVertical").value;
        applyFilters();
      },
      { signal: localEvents.signal },
    );
  }
  const clearFilters = (keys: readonly ("q" | "territory" | "vertical" | "kind" | "owner")[]): void => {
    for (const key of keys) currentFilters[key] = "";
    fieldInput("networkSearch").value = currentFilters.q;
    fieldSelect("networkTerritory").value = currentFilters.territory;
    fieldSelect("networkVertical").value = currentFilters.vertical;
    kindControl.setValue(currentFilters.kind);
    paintOwners();
    applyFilters();
  };
  field("networkReset").onclick = () => clearFilters(["q", "territory", "vertical", "kind", "owner"]);
  requireEl("networkChips").onclick = (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const chip = target.closest<HTMLElement>("[data-clear]");
    const clearKey = chip?.dataset.clear;
    if (
      clearKey !== "q" &&
      clearKey !== "territory" &&
      clearKey !== "vertical" &&
      clearKey !== "kind" &&
      clearKey !== "owner"
    ) {
      return;
    }
    clearFilters([clearKey]);
    (requireEl("networkChips").querySelector<HTMLElement>("[data-clear]") ?? requireEl("networkFilter")).focus();
  };
  requireEl("networkFilter").onclick = () => {
    openPopover?.close();
    openPopover = popover(requireBtn("networkFilter"), filterMenu, { align: "start" });
    field("networkSearch").focus();
  };

  const centreMenu = el(
    "div",
    { class: "rel-centre-menu", role: "group", "aria-label": "Center the map on" },
    el("label", { for: "networkCentreSearch", class: "sr-only" }, "Find a record"),
    el("input", {
      id: "networkCentreSearch",
      class: "v2-field",
      type: "search",
      placeholder: "Find a record",
      autocomplete: "off",
      maxlength: "160",
    }),
    el("div", { id: "networkCentreChoices", class: "rel-centre-choices" }),
  );
  const centreSearch = centreMenu.querySelector<HTMLInputElement>("input");
  if (!centreSearch) throw new Error("Missing #networkCentreSearch");

  /** Network centres on any person; Deal Teams chooses among the deals with people on them. */
  const paintCentreChoices = (): void => {
    const q = centreSearch.value.trim().toLocaleLowerCase();
    const teams = view === "teams";
    const choices = !snapshot ? [] : teams ? teamDeals(filteredNetwork(snapshot)) : mapNetwork(snapshot).nodes;
    const matches = choices.filter((n) => !q || n.name.toLocaleLowerCase().includes(q)).slice(0, CENTRE_CHOICES);
    centreMenu.setAttribute("aria-label", teams ? "Choose a deal" : "Center the map on");
    centreSearch.placeholder = teams ? "Find a deal" : "Find a record";
    const labelEl = centreMenu.querySelector("label");
    if (labelEl) labelEl.textContent = centreSearch.placeholder;
    centreMenu
      .querySelector("#networkCentreChoices")
      ?.replaceChildren(
        ...matches.map((n) =>
          el(
            "button",
            { type: "button", class: "v2-menu-item", "data-centre": n.id },
            nodeGlyph(n.kind, svg),
            el("span", null, n.name),
            el("span", { class: "sr-only" }, `, ${NODE_LABELS[n.kind]}`),
          ),
        ),
        ...(matches.length ? [] : [empty("No matching records")]),
      );
  };
  centreSearch.oninput = paintCentreChoices;
  centreSearch.onkeydown = (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    centreMenu.querySelector<HTMLElement>("[data-centre]")?.click();
  };
  centreMenu.onclick = (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const choice = target.closest<HTMLElement>("[data-centre]");
    const centreId = choice?.dataset.centre;
    if (!centreId) return;
    openPopover?.close();
    if (view === "teams") {
      teamDealId = centreId;
      address();
      render();
    } else {
      trail = [centreId];
      collapseSides();
      if (snapshot && canvas.querySelector<HTMLElement>(".rel-lens-focus")?.dataset.node === centreId) {
        paintCanvas(filteredNetwork(snapshot));
      }
      select(centreId, requireEl("networkCentre"));
    }
    requireEl("networkCentre").focus();
  };
  requireEl("networkCentre").onclick = () => {
    openPopover?.close();
    centreSearch.value = "";
    paintCentreChoices();
    openPopover = popover(requireBtn("networkCentre"), centreMenu, { align: "start" });
    centreSearch.focus();
  };
  requireEl("networkOwner").onclick = (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const option = target.closest<HTMLElement>("[data-owner]");
    if (!option || option.dataset.owner === undefined || option.dataset.owner === currentFilters.owner) return;
    currentFilters.owner = option.dataset.owner;
    paintOwners();
    applyFilters();
  };
  requireEl("networkPaneToggle").onclick = () => {
    if (detail.open) {
      detail.close();
    } else {
      paneOpen = true;
      opener = { element: requireEl("networkPaneToggle") };
      showDetail();
      paintChrome();
      highlight();
    }
  };
  for (const id of ["networkNodes", "networkReferrals", "networkIntroductions"] as const) {
    requireEl(id).onclick = (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const nodeEl = target.closest<HTMLElement>("[data-node]");
      if (nodeEl?.dataset.node) select(nodeEl.dataset.node, nodeEl);
    };
  }
  requireEl("networkRefresh").onclick = () => {
    void auto.refresh();
  };
  let expiryReadPending = false;
  const expiry = mountLocalTicker({
    document,
    window,
    intervalMs: 1000,
    tick: () => {
      const expired = snapshot;
      if (!expired || expiryReadPending || Date.parse(expired.valid_until) > Date.now()) return;
      expiryReadPending = true;
      void Promise.resolve(auto.poll()).then(() => {
        expiryReadPending = false;
        // The poll can return without reading when the tab is idle.
        if (!disposed && snapshot === expired) invalidate();
      });
    },
  });
  address();
  render();
  void auto.refresh();
  return {
    refresh: auto.refresh,
    dispose() {
      if (disposed) return;
      disposed = true;
      localEvents.abort();
      kindControl.dispose();
      epoch++;
      liveRefresh.dispose();
      auto.dispose();
      openPopover?.close();
      detail.close();
      intro.dispose();
      expiry.dispose();
      canvasResize?.disconnect();
      window.cancelAnimationFrame(wireFrame);
      canvas.onclick = null;
    },
  };
}

if (typeof document !== "undefined" && document.getElementById("networkCanvas")) {
  const boot = resolveDealroomBoot(location);
  const client: RelationshipClient =
    boot.mode === "live"
      ? (await import("./live-client.ts")).createLiveClient()
      : await (await import("./fixture-client.ts")).createFixtureClient(boot.options);
  mountRelationshipNetwork({ document, window, client });
}
