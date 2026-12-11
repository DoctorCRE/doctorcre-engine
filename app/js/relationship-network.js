import { dom } from "./ui-dom.generated.js";
import { BUSINESS_TIME_ZONE } from "./business-date.js";
import { partnerName } from "./visual-system.js";
import { introducerRoute, layoutRelationshipGraph, mountIntroductionRequest, mountRelationshipKindFilter, mountRelationshipPane, relationshipKind, roundedOrthogonalPath } from "./ui-relationship-kind-filter.generated.js";
import { mountLiveRefresh as subscribeLive } from "./ui-live-channel.generated.js";
import { icon, popover } from "./ui-primitives.generated.js";
import { mountLocalTicker } from './visibility-poll.mjs';
import { TOUCH_LAYOUT } from "./touch-layout.js";
import { resolveDealroomBoot } from "./boot-mode.js";
import {
  mountAutoRefresh,
  mountLiveRefresh,
  readWithDeadline,
  updatedLabel,
} from "./auto-refresh.mjs";
import {
  EDGE_LABELS,
  NODE_LABELS,
  nodeMeta,
  nodeKindLabel,
  arrowheadEnds,
  validNetwork,
  filterNetwork,
  introductionSuggestions,
  introductionRouteLabel,
  indexConnections,
  directoryNodes,
  focusedNetwork,
  readableNetwork,
  shortSummary,
  closestFocus,
  dealTeam,
  peopleNetwork,
  teamDeals,
} from "./relationship-network-model.js";
import { stepOriginLabel } from "./email-source-line.js";

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const VIEWS = ["map", "teams", "list", "referrals"];
const DRAWN_VIEWS = new Set(["map", "teams"]);
const KIND_ORDER = ["vendor", "client", "lead", "deal", "contact"];
const GROUP_LABELS = { vendor: "Vendors", client: "Clients", lead: "Leads", deal: "Deals", contact: "Contacts" };
const CENTRE_CHOICES = 50;
const NODE_WIDTH = 200;
const FIT_FLOOR = 0.85;
/** The smallest zoom the controls allow. */
const MIN_ZOOM = 0.6;
/** Selection framing never draws a record smaller than this, so names stay readable beside the pane. */
const FRAME_FLOOR = 0.9;
/** Clear space kept around a selected record's neighbourhood. */
const FRAME_INSET = 12;
const NODE_HEIGHT = 56;
/** A card and a 72px gap: the grid the map shows before its layout lands keeps links long enough to read. */
const COL_STEP = 272;
const ROW_STEP = 104;
const HALF_X = NODE_WIDTH / 2 + 5;
/** The arrowhead's tip reaches this far past its link's end: (9.5 - 5) of its 10-unit box, drawn 12px wide. */
const ARROW_REACH = 5.4;
const NAME_WIDTH = NODE_WIDTH - 40;
const relationshipDate = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
const RECORD_PAGES = { deal: ["deals", "deal", "Open deal"], client: ["clients", "record", "Open client"], vendor: ["vendors", "record", "Open vendor"] };

const focusKey = node => node.dataset.node ?? node.dataset.cardKey;

function cardBounds(cards) {
  const rects = cards.map((card) => card.getBoundingClientRect());
  return {
    left: Math.min(...rects.map((rect) => rect.left)),
    right: Math.max(...rects.map((rect) => rect.right)),
    top: Math.min(...rects.map((rect) => rect.top)),
    bottom: Math.max(...rects.map((rect) => rect.bottom)),
  };
}

/** Returns a function that puts focus back on the same item, or its nearest neighbour, after a repaint. */
function preserveRelationshipFocus(element, surface = element?.closest("[data-relationship-surface]")) {
  const items = () => [...surface?.querySelectorAll("[data-node],[data-card-key]") ?? []];
  const anchor = { key: element && focusKey(element), index: items().indexOf(element) };
  return () => {
    if (!surface || element?.isConnected) return;
    const remaining = items(), target = remaining[closestFocus(anchor, remaining.map(focusKey))];
    (target ?? surface.querySelector("h2"))?.focus({ preventScroll: true });
  };
}

function dated(iso, time) {
  return Number.isFinite(time) ? { iso: iso ?? "", text: relationshipDate.format(time) } : undefined;
}

function connectionView({ other, links }) {
  const introducersByLabel = new Map();
  for (const { label, introducer } of links) {
    if (!introducersByLabel.has(label)) introducersByLabel.set(label, new Set());
    if (introducer) introducersByLabel.get(label).add(introducer.name);
  }
  const labels = [...introducersByLabel]
    .map(([label, names]) => (names.size ? `${label} · via ${[...names].join(", ")}` : label))
    .join(" · ");
  const latest = links[0];
  const date = dated(latest.when, latest.time);
  return {
    id: other.id,
    name: other.name,
    meta: `${nodeKindLabel(other) ?? ""} · ${labels}`,
    date,
    evidence: links.map(({ id, summary, detail }) => {
      const excerpt = shortSummary(summary);
      const full = detail && detail.trim().replace(/\s+/g, " ") !== excerpt ? detail : undefined;
      return { id: id ?? "", excerpt, ...(full ? { detail: full } : {}) };
    }),
  };
}

/** The focused next step or note, when the record is the party it belongs to. */
function linkedView(snapshot, node) {
  const step = snapshot.focused_step;
  const activity = snapshot.focused_activity;
  if (step && node.id === `party:${step.party_id}` && typeof step.what === "string") {
    return { kind: "step", lead: step.status === "done" ? "Done" : "Next step", text: step.what, ...(stepOriginLabel(step) ? { origin: stepOriginLabel(step) } : {}) };
  }
  if (activity?.kind === "note" && node.id === `party:${activity.party_id}`) {
    return { kind: "note", text: String(activity.summary ?? ""), ...(activity.author_name ? { author: activity.author_name } : {}), date: dated(activity.occurred_at, Date.parse(activity.occurred_at)) };
  }
  return undefined;
}

/** What the pane shows for one record, read from the snapshot. */
function recordView(snapshot, node) {
  const refs = snapshot.referrals.find((r) => r.node_id === node.id);
  const page = Object.hasOwn(RECORD_PAGES, node.kind) && typeof node.record_id === "string" && node.record_id ? RECORD_PAGES[node.kind] : null;
  const names = (id) => snapshot.nodes.find((n) => n.id === id)?.name;
  const linked = linkedView(snapshot, node);
  const short = node.summary ? shortSummary(node.summary) : "";
  return {
    kind: nodeKindLabel(node) ?? "",
    name: node.name,
    ...(page ? { open: { href: `/${page[0]}?${page[1]}=${encodeURIComponent(node.record_id)}`, label: page[2] } } : {}),
    facts: [
      ["Territory", node.territory],
      ["Owner", node.owner && partnerName(node.owner)],
      ["Deals sent", refs && String(refs.deals)],
      ["Win rate", refs && refs.win_rate !== null && `${Math.round(refs.win_rate * 100)}% · ${refs.won} won of ${refs.won + refs.lost}`],
    ].filter(([, value]) => value).map(([label, value]) => ({ label, value })),
    ...(linked ? { linked } : {}),
    hold: Boolean(node.contact_state && node.contact_state !== "active"),
    ...(short ? { summary: { short, ...(node.summary.trim().replace(/\s+/g, " ") !== short ? { full: node.summary } : {}) } } : {}),
    offers: snapshot.can_request_introductions === false
      ? []
      : snapshot.suggestions.filter((s) => [s.from, s.to, s.via].includes(node.id))
          .map((s) => ({ id: s.id, route: [s.from, s.via, s.to].filter(Boolean).map(names).join(" → ") })),
    connections: (snapshot.connectionsByNode.get(node.id) ?? []).map(connectionView),
  };
}

/** A card's content height: 8px padding, the name in one or two body lines, then one small meta line. */
function nodeHeight(node, type) {
  const scale = type.body / 14;
  const charWidth = (ch) => scale * (/[ilIjt1.,' ]/.test(ch) ? 4.2 : /[mwMWGDOQ@]/.test(ch) ? 11 : 8.2);
  const wordWidth = (word) => [...word].reduce((sum, ch) => sum + charWidth(ch), 0);
  let lines = 1, lineWidth = 0;
  for (const word of String(node?.name || "").trim().split(/\s+/).filter(Boolean)) {
    const w = wordWidth(word);
    const next = lineWidth ? lineWidth + 4 * scale + w : w;
    if (lineWidth && next > NAME_WIDTH) {
      lines = 2;
      break;
    }
    lineWidth = next;
  }
  return 16 + lines * type.bodyLine + type.smallLine;
}

/** Every card on one drawing takes the tallest card's height, so a row of cards lines up top and bottom. */
function cardHeights(nodes, type) {
  const height = Math.max(NODE_HEIGHT, ...nodes.map((node) => nodeHeight(node, type)));
  return new Map(nodes.map((node) => [node.id, height]));
}

function typeScale(document) {
  const style = document.defaultView.getComputedStyle(document.documentElement);
  const body = parseFloat(style.getPropertyValue("--font-size-body")) || 14;
  return { body, bodyLine: body >= 16 ? 24 : 20, smallLine: body >= 16 ? 18 : 16 };
}

function canvasSummary({ connected, edges, nodes }) {
  if (!connected) return nodes.length ? "No relationships among these records" : "";
  return `${connected} connected records · ${edges.length} ${edges.length === 1 ? "relationship" : "relationships"}`;
}

function layoutTopologyKey(paneWidth, paneHeight, graph, type) {
  const nodeIds = graph.nodes.map((n) => n.id).join(",");
  const edgeIds = graph.edges.map((e) => `${e.from}>${e.to}:${e.kind}`).join(",");
  return `${Math.round(paneWidth / 40)}|${Math.round(paneHeight / 40)}|${type.body}|${nodeIds}|${edgeIds}`;
}

function gridPositions({ nodes, cols, width, positions }) {
  const left = (width - cols * COL_STEP + (COL_STEP - NODE_WIDTH)) / 2;
  return new Map(nodes.map((node, index) => {
    const row = Math.floor(index / cols);
    // Turn at the end of each row so neighbors on either side of the turn still sit together.
    const column = row % 2 === 0 ? index % cols : cols - 1 - index % cols;
    return [node.id, positions.get(`${cols}:${node.id}`) || { x: left + column * COL_STEP, y: 16 + row * ROW_STEP }];
  }));
}

/** A deal team on the map: the client in the middle of the top row with the partner beside them, everyone else below. */
function teamLayout(team, width, heights) {
  const cols = Math.max(1, Math.floor((width - 20) / COL_STEP));
  const top = 16;
  const centre = (width - NODE_WIDTH) / 2;
  const lead = [team.partner, team.client].filter(Boolean);
  const leftmost = lead.length === 2 && centre - COL_STEP < 8 ? (width - COL_STEP - NODE_WIDTH) / 2 : centre - (lead.length - 1) * COL_STEP;
  const rows = [];
  if (lead.length) rows.push(lead.map((node, index) => ({ node, x: leftmost + index * COL_STEP })));
  const memberRows = Array.from({ length: Math.ceil(team.members.length / cols) }, (_, index) =>
    team.members.slice(index * cols, (index + 1) * cols));
  for (const row of memberRows) {
    const left = (width - row.length * COL_STEP + (COL_STEP - NODE_WIDTH)) / 2;
    rows.push(row.map((node, index) => ({ node, x: left + index * COL_STEP })));
  }
  const positions = new Map();
  let y = top;
  for (const row of rows) {
    for (const { node, x } of row) positions.set(node.id, { x, y });
    // The gap under the top row leaves the partner's arrows room to turn.
    y += Math.max(...row.map(({ node }) => heights.get(node.id))) + (row === rows[0] && lead.length ? 64 : 48);
  }
  return { positions, width, height: y - 32 };
}

function mergeVisiblePositions({ nodes, cols, width, positions, elk }) {
  const fallback = gridPositions({ nodes, cols, width, positions });
  const draggedIds = new Set();
  const visiblePositions = new Map(nodes.map((node) => {
    const dragged = positions.get(`${cols}:${node.id}`);
    if (dragged) {
      draggedIds.add(node.id);
      return [node.id, dragged];
    }
    return [node.id, elk?.positions.get(node.id) || fallback.get(node.id)];
  }));
  return { visiblePositions, draggedIds };
}

/** A dragged card loses its computed route, so its links fall back to one orthogonal elbow between the two cards. */
function elbowRoute(a, b, height) {
  const halfY = height / 2 + 5;
  const start = { x: a.x + NODE_WIDTH / 2, y: a.y + height / 2 };
  const end = { x: b.x + NODE_WIDTH / 2, y: b.y + height / 2 };
  const horizontal = Math.abs(end.x - start.x) >= Math.abs(end.y - start.y);
  const from = horizontal
    ? { x: start.x + Math.sign(end.x - start.x) * HALF_X, y: start.y }
    : { x: start.x, y: start.y + Math.sign(end.y - start.y) * halfY };
  const to = horizontal
    ? { x: end.x - Math.sign(end.x - start.x) * (HALF_X + 2), y: end.y }
    : { x: end.x, y: end.y - Math.sign(end.y - start.y) * (halfY + 2) };
  const points = horizontal
    ? [from, { x: (from.x + to.x) / 2, y: from.y }, { x: (from.x + to.x) / 2, y: to.y }, to]
    : [from, { x: from.x, y: (from.y + to.y) / 2 }, { x: to.x, y: (from.y + to.y) / 2 }, to];
  return { points, mid: { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 } };
}

/** A link with an arrowhead stops where the head's body begins, so its stroke never shows through the head's notch. */
function stopShort(points, by) {
  const end = points.at(-1);
  const before = points.at(-2);
  const length = Math.hypot(end.x - before.x, end.y - before.y);
  if (length <= by) return points;
  const kept = (length - by) / length;
  return [...points.slice(0, -1), { x: before.x + (end.x - before.x) * kept, y: before.y + (end.y - before.y) * kept }];
}

function edgeKind(kind) {
  if (kind === "referred" || kind === "referral") return "referred";
  return kind === "can_introduce" ? "can_introduce" : "connection";
}

/** Every halo goes down before any link, so no link's halo can paint over another link's arrowhead. */
function buildGraphLines({ edges, visiblePositions, elkRoutes, draggedIds, viewNodes, cardHeight, svg }) {
  const routes = edges.map((e, index) => {
    const route = !draggedIds.has(e.from) && !draggedIds.has(e.to) ? elkRoutes?.get(`e${index}`) : null;
    return route ?? elbowRoute(visiblePositions.get(e.from), visiblePositions.get(e.to), cardHeight);
  });
  const boxes = new Map([...visiblePositions].map(([id, p]) => [id, { ...p, w: NODE_WIDTH, h: cardHeight }]));
  const obstacles = [...boxes.values()];
  const routeLegs = routes.map(({ points }) => points.slice(1).map((point, index) => [points[index], point]));
  const legs = routeLegs.flat();
  const tipped = arrowheadEnds(routes.map(({ points }, index) => ({ to: edges[index].to, ...points.at(-1) })));
  const heads = routes.flatMap(({ points }, index) => (tipped[index] ? [points.at(-1)] : []));
  const drawn = edges.map((e, index) => {
    const { points, mid } = routes[index];
    const d = roundedOrthogonalPath(tipped[index] ? stopShort(points, ARROW_REACH) : points, 12);
    const label = EDGE_LABELS[e.kind];
    const introducer = e.via && viewNodes.find((node) => node.id === e.via)?.name;
    const ends = { "data-edge-from": e.from, "data-edge-to": e.to, "data-edge-via": e.via || "" };
    const arrow = tipped[index] ? "url(#relationshipArrow)" : null;
    const lines = [
      svg("path", { class: "rel-edge", "data-kind": e.kind, "data-edge": edgeKind(e.kind), ...ends, d, "marker-end": arrow },
        svg("title", null, e.via ? `${label} · via ${introducer || ""}` : label)),
    ];
    const via = e.via && boxes.get(e.via);
    if (via) {
      const d = roundedOrthogonalPath(introducerRoute(via, mid, obstacles, heads, legs, routeLegs[index]), 8);
      lines.push(svg("path", { class: "rel-edge", "data-edge": "introducer", ...ends, d },
        svg("title", null, "Introducer")));
      lines.push(svg("circle", { class: "rel-edge-junction", ...ends, cx: mid.x, cy: mid.y, r: 2.5 }));
    }
    return { halo: svg("path", { class: "rel-edge-halo", "aria-hidden": "true", d }), lines };
  });
  return [...drawn.map(({ halo }) => halo), ...drawn.flatMap(({ lines }) => lines)];
}

function nodeGlyph(kind, svg) {
  const group = (...children) => svg("svg", { class: "rel-glyph", viewBox: "0 0 12 12", "aria-hidden": "true" }, ...children);
  if (kind === "vendor") return group(svg("polygon", { points: "6,1.2 10.8,6 6,10.8 1.2,6" }));
  if (kind === "client") return group(svg("circle", { cx: 6, cy: 6, r: 4.3 }));
  if (kind === "deal") return group(svg("rect", { x: 1.8, y: 1.8, width: 8.4, height: 8.4, rx: 1.8 }));
  if (kind === "contact") return group(svg("path", { d: "M6 1.4 10.6 10.2H1.4Z" }));
  return group(svg("circle", { cx: 6, cy: 6, r: 4.3 }), svg("circle", { class: "rel-glyph-dot", cx: 6, cy: 6, r: 1.7 }));
}

/** A card's name and meta sit centred in the shared card height, with the glyph on the name's first line. */
function buildGraphNodes({ nodes, visiblePositions, heights, svg, el }) {
  return nodes.map((n) => {
    const p = visiblePositions.get(n.id);
    const height = heights.get(n.id);
    const meta = nodeMeta(n);
    return svg("g", {
      class: "rel-node",
      "data-node": n.id,
      "data-kind": n.kind,
      role: "button",
      tabindex: 0,
      "aria-label": `${n.name}, ${meta}`,
      transform: `translate(${p.x} ${p.y})`,
    },
      svg("rect", { class: "rel-node-card", x: 0.5, y: 0.5, width: NODE_WIDTH - 1, height: height - 1, rx: 6 }),
      svg("foreignObject", { x: 10, y: 0, width: NAME_WIDTH + 20, height },
        el("div", { xmlns: "http://www.w3.org/1999/xhtml", class: "rel-node-text" },
          nodeGlyph(n.kind, svg),
          el("div", { class: "rel-node-name", title: n.name }, `${n.name} `),
          el("div", { class: "rel-node-meta", title: meta }, meta),
        ),
      ),
    );
  });
}

function buildGraphDrawing({ width, height, canvasWidth, canvasHeight, layout, zoom, lines, nodes, svg }) {
  const drawing = svg("svg", {
    viewBox: `0 0 ${width} ${height}`,
    preserveAspectRatio: "xMidYMid meet",
    "data-layout": layout,
    ...(zoom === 1 ? { "data-fitted": "true" } : {}),
    role: "group",
    "aria-labelledby": "networkHeading",
    "aria-describedby": "networkSummary",
  },
    svg("defs", null,
      svg("marker", { id: "relationshipArrow", markerUnits: "userSpaceOnUse", viewBox: "0 0 10 10", refX: 5, refY: 5, markerWidth: 12, markerHeight: 12, orient: "auto-start-reverse" },
        svg("path", { class: "rel-arrow", d: "M1 1.2L9.5 5L1 8.8L3.4 5Z" })),
      svg("marker", { id: "relationshipArrowActive", markerUnits: "userSpaceOnUse", viewBox: "0 0 10 10", refX: 5, refY: 5, markerWidth: 12, markerHeight: 12, orient: "auto-start-reverse" },
        svg("path", { class: "rel-arrow rel-arrow-active", d: "M1 1.2L9.5 5L1 8.8L3.4 5Z" })),
    ),
    svg("g", { id: "networkScene", transform: `translate(${width * (1 - zoom) / 2} ${height * (1 - zoom) / 2}) scale(${zoom})` },
      svg("g", { id: "networkEdges" }, lines), nodes),
  );
  if (zoom === 1 && Math.min(canvasWidth / width, canvasHeight / height) < FIT_FLOOR) {
    drawing.style.minInlineSize = `${Math.ceil(width * FIT_FLOOR)}px`;
    drawing.style.minBlockSize = `${Math.ceil(height * FIT_FLOOR)}px`;
  }
  return drawing;
}

function bindCanvasNodeHandlers({ canvas, visiblePositions, width, height, cardHeight, cols, positions, select, render }) {
  for (const g of canvas.querySelectorAll("[data-node]")) {
    g.onclick = () => {
      if (!g.dataset.dragged) select(g.dataset.node, g);
      delete g.dataset.dragged;
    };
    g.onkeydown = (e) => {
      if (["Enter", " "].includes(e.key)) {
        e.preventDefault();
        select(g.dataset.node, g);
      }
    };
    g.onpointerdown = (e) => {
      if (e.button !== 0) return;
      g.setPointerCapture(e.pointerId);
      const start = { x: e.clientX, y: e.clientY };
      const p = visiblePositions.get(g.dataset.node);
      const matrix = g.getScreenCTM();
      g.onpointermove = (event) => {
        const dx = (event.clientX - start.x) / matrix.a;
        const dy = (event.clientY - start.y) / matrix.d;
        if (Math.abs(dx) + Math.abs(dy) > 5) g.dataset.dragged = "true";
        const next = {
          x: Math.max(0, Math.min(width - NODE_WIDTH, p.x + dx)),
          y: Math.max(0, Math.min(height - cardHeight, p.y + dy)),
        };
        positions.set(`${cols}:${g.dataset.node}`, next);
        g.setAttribute("transform", `translate(${next.x} ${next.y})`);
      };
      g.onpointerup = () => {
        g.onpointermove = null;
        if (g.dataset.dragged) render();
      };
    };
  }
}

/** The step or note the address asks to open with a party; anything else in it is ignored. */
function linkedEntryFromAddress(focus, step, activity) {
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
}) {
  const { el, svg, fragment } = dom(document);
  const $ = (id) => document.getElementById(id);
  const phone = window.matchMedia(TOUCH_LAYOUT);
  const wide = window.matchMedia("(min-width: 1280px)");
  const filterMenu = $("networkFilterMenu").content.firstElementChild.cloneNode(true);
  const field = (id) => filterMenu.querySelector(`#${id}`);
  const paneHost = $("networkPaneHost");
  const empty = message => el("p", { class: "rel-empty" }, message);
  const intro = mountIntroductionRequest({ document, client, validNetwork, onConfirmed: () => auto.refresh(), recoveryHost: $("networkNotice").parentElement });
  const detail = mountRelationshipPane({
    host: paneHost,
    onSelect: (id) => select(id),
    onClose: () => {
      paneOpen = false;
      paintChrome();
      highlight();
      // Focus left with the pane goes back to what opened it; focus a partner moved elsewhere stays put.
      if (document.activeElement === document.body || !document.activeElement) openerElement()?.focus({ preventScroll: true });
    },
    onReviewIntroduction: (id) => intro.open(snapshot, id),
    onReadAgain: () => auto.refresh(),
  });
  let snapshot = null,
    epoch = 0,
    disposed = false,
    focus = null,
    opener = null,
    limit = 12,
    zoom = 1,
    drawnWidth = 0,
    drawnHeight = 0,
    positions = new Map(),
    elkCache = new Map(),
    elkInFlight = "",
    pendingBefore = null,
    openPopover = null;
  const params = new URLSearchParams(window.location.search);
  const currentFilters = {
    q: params.get("q") || "",
    territory: params.get("territory") || "",
    vertical: params.get("vertical") || "",
    kind: relationshipKind(params.get("kind")),
    owner: params.get("owner") || "",
  };
  let view = VIEWS.includes(params.get("view")) ? params.get("view") : phone.matches ? "list" : "map";
  let paneOpen = wide.matches && !phone.matches;
  field("networkSearch").value = currentFilters.q;
  focus = params.get("node");
  let teamDealId = params.get("deal");
  let linkedEntry = linkedEntryFromAddress(focus, params.get("step"), params.get("activity"));
  let openLinkedRecord = Boolean(focus);
  $("networkPaneToggle").append(icon("pane"));
  $("networkFilter").prepend(icon("filter"));
  $("networkRefresh").append(icon("refresh"));

  const address = () => {
    const url = new URL(window.location.href);
    for (const [key, value] of Object.entries({
      ...currentFilters,
      view: view === (phone.matches ? "list" : "map") ? "" : view,
      node: focus || "",
      deal: view === "teams" ? teamDealId : "",
      step: linkedEntry?.step,
      activity: linkedEntry?.activity,
    })) {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    }
    window.history.replaceState(null, "", url);
  };
  /** A redraw replaces the map card or row that opened the pane, so the opener is found again by its record. */
  const openerElement = () => {
    if (!opener || opener.element.isConnected) return opener?.element;
    return [...(document.getElementById(opener.surface)?.querySelectorAll("[data-node]") ?? [])].find((node) => node.dataset.node === opener.node);
  };
  const focusedRecord = () => {
    const node = snapshot?.nodes.find((n) => n.id === focus);
    return node ? recordView(snapshot, node) : null;
  };
  const showDetail = () => {
    const record = focusedRecord();
    if (record) detail.show(record, focus, { touch: phone.matches });
  };
  /** Selects a record: it takes the ring on the map and the row's selection, and shows in the pane or sheet. */
  const select = (id, trigger) => {
    if (focus !== id) {
      linkedEntry = null;
      pendingBefore = null;
    }
    focus = id;
    if (trigger) opener = { element: trigger, surface: trigger.closest("[data-relationship-surface]")?.id, node: trigger.dataset.node };
    address();
    if (phone.matches || trigger) paneOpen = true;
    const drawn = [...$("networkCanvas").querySelectorAll("[data-node]")].find((node) => node.dataset.node === id);
    const before = drawn?.querySelector(".rel-node-card").getBoundingClientRect();
    if (paneOpen) showDetail();
    if (view === "map" && mapNetwork().nodes.some((node) => node.id === id)) {
      if (!drawn) positions.clear();
      zoom = 1;
      render(before);
    } else {
      highlight();
      paintChrome();
    }
  };
  const neighbours = (id) => {
    const near = new Set([id]);
    for (const edge of $("networkCanvas").querySelectorAll("[data-edge-from]")) {
      const ends = [edge.dataset.edgeFrom, edge.dataset.edgeTo, edge.dataset.edgeVia].filter(Boolean);
      if (ends.includes(id)) for (const end of ends) near.add(end);
    }
    return near;
  };
  const highlight = () => {
    const canvas = $("networkCanvas");
    const drawn = [...canvas.querySelectorAll("[data-node]")].some((n) => n.dataset.node === focus);
    const near = drawn ? neighbours(focus) : new Set();
    canvas.querySelector("svg")?.toggleAttribute("data-focused", drawn);
    for (const node of canvas.querySelectorAll("[data-node]")) {
      node.classList.toggle("is-selected", node.dataset.node === focus);
      node.classList.toggle("is-near", near.has(node.dataset.node));
      if (node.dataset.node === focus) node.setAttribute("aria-current", "true");
      else node.removeAttribute("aria-current");
    }
    for (const edge of canvas.querySelectorAll("[data-edge-from]"))
      edge.classList.toggle("is-active", drawn && [edge.dataset.edgeFrom, edge.dataset.edgeTo, edge.dataset.edgeVia].includes(focus));
    for (const row of document.querySelectorAll(".rel-table [data-node]")) {
      const current = row.dataset.node === focus;
      row.classList.toggle("is-selected", current);
      if (current) row.setAttribute("aria-current", "true");
      else row.removeAttribute("aria-current");
    }
  };
  const networkColumns = (width) => Math.max(2, Math.floor((width - 20) / COL_STEP));
  /** The records the Network map draws from: the filtered network without its deals. */
  const mapNetwork = () => peopleNetwork(filterNetwork(snapshot, currentFilters));
  /** The deal Deal Teams shows: the one the address names while it still has people, else the deal with the most. */
  const chosenDeal = (deals) => deals.find((deal) => deal.id === teamDealId) ?? deals[0] ?? null;
  const networkGraph = () => {
    const filtered = mapNetwork();
    const graph = focusedNetwork(filtered, focus, phone.matches ? Math.max(6, limit - 6) : limit);
    return { graph, viewNodes: filtered.nodes, layout: null, name: "layered", summary: canvasSummary(graph), empty: "No matching relationships" };
  };
  const teamGraph = (type, paneWidth) => {
    const filtered = filterNetwork(snapshot, currentFilters);
    const deal = chosenDeal(teamDeals(filtered));
    const team = deal && dealTeam(filtered, deal.id);
    const nodes = team ? [team.partner, team.client, ...team.members].filter(Boolean) : [];
    const graph = { nodes, edges: team?.edges ?? [], total: nodes.length };
    const heights = cardHeights(nodes, type);
    const people = `${nodes.length} ${nodes.length === 1 ? "person" : "people"}`;
    return {
      graph,
      viewNodes: filtered.nodes,
      layout: nodes.length ? teamLayout(team, paneWidth, heights) : null,
      name: "team",
      summary: deal ? `${people} on ${deal.name}` : "",
      empty: "No deals with people on them",
    };
  };
  const centerSelection = (canvas, drawing, canvasWidth, canvasHeight, before) => {
    const selected = drawing.querySelector(".is-selected > .rel-node-card");
    if (!selected) return;
    // The record, its direct connections and the links between them come into view together.
    const near = [...drawing.querySelectorAll(".is-near > .rel-node-card, .rel-edge.is-active")];
    const hood = cardBounds(near);
    const currentScale = drawing.getScreenCTM().a;
    const scale = Math.max(FRAME_FLOOR, Math.min(
      Math.max(1, currentScale),
      currentScale * (canvasWidth - 2 * FRAME_INSET) / Math.max(1, hood.right - hood.left),
      currentScale * (canvasHeight - 2 * FRAME_INSET) / Math.max(1, hood.bottom - hood.top),
    ));
    const { width, height } = drawing.viewBox.baseVal;
    drawing.style.removeProperty("min-inline-size");
    drawing.style.removeProperty("min-block-size");
    drawing.style.inlineSize = `${width * scale}px`;
    drawing.style.blockSize = `${height * scale}px`;
    const panSpace = el("div", { class: "rel-pan-space" });
    panSpace.style.padding = `${canvas.clientHeight / 2}px ${canvas.clientWidth / 2}px`;
    drawing.replaceWith(panSpace);
    panSpace.append(drawing);
    const { left, right, top, bottom } = cardBounds(near);
    const card = selected.getBoundingClientRect();
    const frame = canvas.getBoundingClientRect();
    // A neighbourhood too big even at the floor keeps the record itself in the middle.
    const x = right - left <= canvasWidth ? (left + right) / 2 : (card.left + card.right) / 2;
    const y = bottom - top <= canvasHeight ? (top + bottom) / 2 : (card.top + card.bottom) / 2;
    canvas.scrollLeft += x - (frame.left + canvas.clientWidth / 2);
    canvas.scrollTop += y - (frame.top + canvas.clientHeight / 2);
    if (!before || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const after = selected.getBoundingClientRect();
    if (!(before.width > 0 && after.width > 0)) return;
    const box = panSpace.getBoundingClientRect();
    const origin = `${after.left - box.left}px ${after.top - box.top}px`;
    const flipScale = Math.max(1, before.width / after.width);
    const startLeft = Math.max(frame.left, Math.min(before.left, frame.right - before.width));
    const style = getComputedStyle(canvas);
    panSpace.animate([
      { transformOrigin: origin, transform: `translate(${startLeft - after.left}px, ${before.top - after.top}px) scale(${flipScale})` },
      { transformOrigin: origin, transform: "none" },
    ], { duration: parseFloat(style.getPropertyValue("--duration-panel")), easing: style.getPropertyValue("--ease-out").trim() });
  };
  const keepDrawing = (canvas, layoutKey, before) => {
    const start = before ?? pendingBefore;
    if (!start || view !== "map" || elkInFlight !== layoutKey) return false;
    highlight();
    const frame = canvas.getBoundingClientRect();
    const left = Math.max(frame.left, Math.min(start.left, frame.right - start.width));
    canvas.scrollLeft += start.left - left;
    pendingBefore = new DOMRect(left, start.top, start.width, start.height);
    return true;
  };
  const drawGraph = ({ key, computed, before } = {}) => {
    const canvas = $("networkCanvas");
    if (disposed || !snapshot || !canvas?.isConnected) return;
    const type = typeScale(document);
    // The docked pane never changes the layout; framing fits the record beside it, so opening the pane redraws at once.
    const layoutWidth = canvas.clientWidth + $("networkPaneHost").offsetWidth;
    const cols = networkColumns(layoutWidth);
    const paneWidth = Math.max(cols * COL_STEP + 20, layoutWidth);
    const canvasStyle = window.getComputedStyle(canvas);
    const canvasWidth = canvas.clientWidth - parseFloat(canvasStyle.paddingLeft) - parseFloat(canvasStyle.paddingRight);
    const canvasHeight = canvas.clientHeight - parseFloat(canvasStyle.paddingTop) - parseFloat(canvasStyle.paddingBottom);
    const paneHeight = Math.max(240, canvasHeight);
    const drawn = view === "teams" ? teamGraph(type, paneWidth) : networkGraph();
    const { graph } = drawn;
    const layoutKey = layoutTopologyKey(paneWidth, paneHeight, graph, type);
    if (key && (view !== "map" || layoutKey !== key)) return;
    drawnWidth = canvas.clientWidth;
    drawnHeight = canvas.clientHeight;
    const elk = computed ?? (view === "map" ? requestElkLayout(layoutKey, paneWidth, paneHeight, graph, type) : drawn.layout);
    if (!elk && keepDrawing(canvas, layoutKey, before)) return;
    const heights = cardHeights(graph.nodes, type);
    const cardHeight = Math.max(NODE_HEIGHT, ...heights.values());
    const height = elk
      ? Math.max(NODE_HEIGHT + 48, elk.height)
      : Math.max(NODE_HEIGHT + 48, Math.ceil(graph.nodes.length / cols) * ROW_STEP + 24);
    const width = elk ? Math.max(paneWidth, elk.width) : paneWidth;
    const { visiblePositions, draggedIds } = mergeVisiblePositions({ nodes: graph.nodes, cols, width, positions, elk });
    const lines = buildGraphLines({ edges: graph.edges, visiblePositions, elkRoutes: elk?.routes, draggedIds, viewNodes: drawn.viewNodes, cardHeight, svg });
    const nodes = buildGraphNodes({ nodes: graph.nodes, visiblePositions, heights, svg, el });
    const drawing = nodes.length
      ? buildGraphDrawing({ width, height, canvasWidth, canvasHeight, layout: elk ? drawn.name : "grid", zoom, lines, nodes, svg })
      : null;
    before ??= pendingBefore ?? canvas.querySelector(".is-selected > .rel-node-card")?.getBoundingClientRect();
    pendingBefore = null;
    canvas.replaceChildren(drawing || empty(drawn.empty));
    $("networkSummary").textContent = drawn.summary;
    $("networkMore").hidden = !(view === "map" && graph.edges.length > 0 && graph.nodes.length < graph.total);
    bindCanvasNodeHandlers({ canvas, visiblePositions, width, height, cardHeight, cols, positions, select, render });
    highlight();
    if (drawing && view === "map" && zoom === 1 && detail.open && !phone.matches) centerSelection(canvas, drawing, canvasWidth, canvasHeight, before);
  };
  const requestElkLayout = (key, paneWidth, paneHeight, graph, type) => {
    if (!graph.nodes.length) return null;
    if (elkCache.has(key) || elkInFlight === key) return elkCache.get(key) || null;
    elkInFlight = key;
    void layoutRelationshipGraph({
      nodes: [...cardHeights(graph.nodes, type)].map(([id, height]) => ({ id, height })),
      edges: graph.edges,
      nodeWidth: NODE_WIDTH,
      nodeHeight: NODE_HEIGHT,
      maxWidth: paneWidth,
      maxHeight: paneHeight,
    }).then((computed) => {
      if (disposed) return;
      elkCache.set(key, computed);
      if (elkInFlight === key) {
        elkInFlight = "";
        if (view === "map") {
          const restore = preserveRelationshipFocus(document.activeElement);
          drawGraph({ key, computed });
          restore();
        }
      }
    }, () => {
      elkCache.set(key, null);
      if (elkInFlight === key) { elkInFlight = ""; if (view === "map") drawGraph(); }
    });
    return null;
  };
  const row = (node, ...cells) => el("button", { type: "button", class: "v2-row rel-row", "data-node": node.id },
    el("span", { class: "v2-row-title" }, nodeGlyph(node.kind, svg), el("span", { class: "rel-row-name" }, node.name)),
    cells.map((cell) => el("span", { class: "rel-row-cell" }, cell)),
  );
  const paintList = (filtered) => {
    const groups = KIND_ORDER.map((kind) => [kind, filtered.nodes.filter((n) => n.kind === kind)]).filter(([, nodes]) => nodes.length);
    $("networkNodes").replaceChildren(...(groups.length
      ? groups.map(([kind, nodes]) => el("section", { class: "rel-group", "aria-labelledby": `group-${kind}` },
          el("h3", { class: "rel-group-heading", id: `group-${kind}` }, `${GROUP_LABELS[kind]} `, el("span", { class: "v2-count" }, String(nodes.length))),
          el("ul", { role: "list" }, nodes.map((n) => {
            const count = snapshot.connectionsByNode.get(n.id)?.length ?? 0;
            return el("li", null, row(n, n.territory || "", n.owner ? partnerName(n.owner) : "", `${count} ${count === 1 ? "connection" : "connections"}`));
          })),
        ))
      : [empty("No matching relationships")]));
  };
  const paintReferrals = (filtered) => {
    const referrals = [...filtered.referrals].sort((a, b) => b.deals - a.deals || a.node_id.localeCompare(b.node_id));
    $("networkReferralCount").textContent = String(referrals.length);
    $("networkReferrals").replaceChildren(referrals.length
      ? el("ul", { role: "list" }, referrals.map((r) => {
          const n = filtered.nodes.find((node) => node.id === r.node_id);
          const open = r.deals - r.won - r.lost;
          return el("li", null, row(n,
            `${r.deals} ${r.deals === 1 ? "deal" : "deals"} sent`,
            `${r.won} won · ${r.lost} lost · ${open} open`,
            r.win_rate === null ? "" : `${Math.round(r.win_rate * 100)}% win rate`,
          ));
        }))
      : empty("No deal referrals recorded"));
    const intros = introductionSuggestions(filtered, { limit: 6 });
    $("networkIntroductionCount").textContent = String(intros.length);
    $("networkIntroductions").replaceChildren(intros.length
      ? el("ul", { role: "list" }, intros.map((s) => el("li", null,
          el("button", { type: "button", class: "v2-row rel-row rel-intro", "data-node": s.to },
            el("span", { class: "v2-row-title" }, introductionRouteLabel(s.path)),
            el("span", { class: "rel-row-cell" }, s.reason),
            el("span", { class: "rel-row-cell" }, "Introducer willingness unconfirmed"),
          ))))
      : empty("No offered introductions"));
  };
  const paintChrome = () => {
    const tabs = [...$("networkViews").querySelectorAll("[data-view]")];
    for (const tab of tabs) {
      const active = tab.dataset.view === view;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
    }
    // Network and Deal Teams share the map, so a surface shows while any of its tabs is chosen.
    for (const tab of tabs) $(tab.getAttribute("aria-controls")).hidden = !tabs.some((one) => one.dataset.view === view && one.getAttribute("aria-controls") === tab.getAttribute("aria-controls"));
    const chosenTab = tabs.find((tab) => tab.dataset.view === view);
    if (DRAWN_VIEWS.has(view)) $("mapView").setAttribute("aria-labelledby", chosenTab.id);
    $("networkHeading").textContent = view === "teams" ? "Deal team" : "Relationship map";
    const teams = view === "teams";
    const deal = teams && snapshot ? chosenDeal(teamDeals(filterNetwork(snapshot, currentFilters))) : null;
    const centre = snapshot?.nodes.find((n) => n.id === focus);
    $("networkCentre").querySelector(".rel-centre-label").textContent = teams ? "Deal" : "Centered on";
    $("networkCentreName").textContent = teams ? deal?.name ?? "None yet" : centre?.name ?? "Most connected";
    $("networkCentre").disabled = !snapshot || (teams && !deal);
    for (const id of ["networkZoomIn", "networkZoomOut", "networkFit"]) $(id).disabled = !snapshot || !DRAWN_VIEWS.has(view);
    $("networkZoom").hidden = !DRAWN_VIEWS.has(view);
    const chips = [
      ["q", currentFilters.q && `“${currentFilters.q}”`],
      ["kind", currentFilters.kind && GROUP_LABELS[currentFilters.kind]],
      ["territory", currentFilters.territory],
      ["vertical", currentFilters.vertical],
    ].filter(([, label]) => label);
    $("networkFilterCount").textContent = chips.length ? String(chips.length) : "";
    $("networkChips").replaceChildren(...chips.map(([key, label]) => el("span", { class: "v2-chip" }, label,
      el("button", { type: "button", "data-clear": key, "aria-label": `Remove ${label}` }, icon("close")))));
    const toggle = $("networkPaneToggle");
    toggle.setAttribute("aria-expanded", String(detail.open));
    toggle.disabled = !snapshot || !focus;
  };
  const paintNetwork = (before) => {
    paintChrome();
    if (!snapshot) {
      $("networkSummary").textContent = "";
      $("networkMore").hidden = true;
      for (const id of ["networkCanvas", "networkNodes", "networkIntroductions", "networkReferrals"]) $(id).replaceChildren();
      $("networkReferralCount").textContent = $("networkIntroductionCount").textContent = "";
      return;
    }
    // A record hidden by the filters stays selected; only its removal from the network drops it.
    if (focus && !snapshot.nodes.some((n) => n.id === focus)) {
      focus = null;
      linkedEntry = null;
      address();
      detail.close();
      paintChrome();
    }
    const filtered = filterNetwork(snapshot, currentFilters);
    paintList(filtered);
    paintReferrals(filtered);
    if (DRAWN_VIEWS.has(view)) drawGraph({ before });
    else {
      $("networkCanvas").replaceChildren();
      $("networkSummary").textContent = `${filtered.nodes.length} ${filtered.nodes.length === 1 ? "record" : "records"}`;
      highlight();
    }
  };
  const render = (before) => {
    const restoreFocus = preserveRelationshipFocus(document.activeElement);
    paintNetwork(before);
    restoreFocus();
  };
  const paintOwners = () => {
    const host = $("networkOwner");
    const partnerRank = { joe: 0, dell: 1 };
    const owners = [...new Set((snapshot?.nodes || []).map((n) => n.owner).filter(Boolean))]
      .sort((a, b) => (partnerRank[a] ?? 9) - (partnerRank[b] ?? 9) || a.localeCompare(b));
    if (currentFilters.owner && !owners.includes(currentFilters.owner)) owners.push(currentFilters.owner);
    // Rebuilding only when the owners change keeps focus on a chosen owner across refreshes.
    if (host.dataset.owners !== owners.join(",")) {
      host.dataset.owners = owners.join(",");
      host.replaceChildren(fragment(owners.length ? ["", ...owners]
        .map((v) => el("button", { type: "button", class: "v2-segment", "data-owner": v }, v ? partnerName(v) : "All")) : ""));
    }
    host.hidden = !owners.length;
    for (const option of host.querySelectorAll("[data-owner]"))
      option.setAttribute("aria-pressed", String(option.dataset.owner === currentFilters.owner));
  };
  const facets = () => {
    paintOwners();
    for (const [id, key, label] of [
      ["networkTerritory", "territory", "All territories"],
      ["networkVertical", "vertical", "All verticals"],
    ]) {
      const control = field(id), value = currentFilters[key];
      const values = [...new Set((snapshot?.nodes || [])
        .flatMap((n) => (key === "vertical" ? n.verticals : [n.territory]))
        .filter(Boolean))].sort();
      control.replaceChildren(fragment([el("option", { value: "" }, label), values.map((v) => el("option", { value: v }, v))]));
      if (snapshot && value && !values.includes(value)) control.add(new window.Option(value, value));
      control.value = value;
    }
  };
  const invalidate = () => {
    snapshot = null;
    if (!openLinkedRecord) {
      focus = null;
      linkedEntry = null;
    }
    positions.clear();
    openPopover?.close();
    detail.close();
    facets();
    render();
    $("networkUpdated").textContent = "Updating…";
  };
  const showReadFailure = (error) => {
    const expired = [401, 403].includes(error.status);
    if (expired) intro.retire();
    if (expired || !snapshot || Date.parse(snapshot.valid_until) <= Date.now()) invalidate();
    $("networkNotice").hidden = false;
    $("networkNotice").replaceChildren(fragment(expired
      ? el("a", { href: "/auth/login?return_to=%2Frelationships" }, "Sign in")
      : ["Connections temporarily unavailable. ", el("button", { type: "button", class: "v2-btn v2-btn--secondary" }, "Retry")]));
    if (!expired) {
      $("networkNotice").querySelector("button").onclick = auto.refresh;
      detail.showReadError();
    }
    $("networkUpdated").textContent = "Updating…";
  };
  const refresh = async ({ signal } = {}) => {
    const seq = ++epoch;
    $("networkRefresh").setAttribute("aria-busy", "true");
    try {
      const next = await readWithDeadline(
        (s) => client.getRelationshipNetwork({ signal: s, ...linkedEntry }),
        { signal },
      );
      if (disposed || seq !== epoch) return;
      if (!validNetwork(next) || Date.parse(next.valid_until) <= Date.now())
        throw Error("invalid_network");
      const network = readableNetwork(next);
      const indexed = { ...network, connectionsByNode: indexConnections(network) };
      snapshot = { ...indexed, nodes: directoryNodes(indexed) };
      facets();
      $("networkNotice").hidden = true;
      $("networkUpdated").textContent = updatedLabel(next.observed_at, BUSINESS_TIME_ZONE);
      render();
      detail.update(focusedRecord());
      const linked = openLinkedRecord && snapshot.nodes.some((node) => node.id === focus);
      openLinkedRecord = false;
      if (linked) {
        paneOpen = true;
        showDetail();
        paintChrome();
        highlight();
        detail.focusEntry();
      } else if (paneOpen && !detail.open) showDetail();
      paintChrome();
    } catch (error) {
      if (disposed || seq !== epoch) return;
      showReadFailure(error);
    } finally {
      if (seq === epoch) $("networkRefresh").setAttribute("aria-busy", "false");
    }
  };
  const liveRefresh = mountLiveRefresh({ document, subscribe: subscribeLive, keys: ["relationships"], refresh });
  const auto = mountAutoRefresh({ document, window, refresh: liveRefresh.refresh, intervalMs, periodic: false });
  const selectView = (next) => {
    view = next;
    positions.clear();
    address();
    render();
  };
  $("networkViews").onclick = (event) => {
    const tab = event.target.closest("[data-view]");
    if (tab && tab.dataset.view !== view) selectView(tab.dataset.view);
  };
  $("networkViews").onkeydown = (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const index = VIEWS.indexOf(view);
    const next = event.key === "Home" ? 0 : event.key === "End" ? VIEWS.length - 1
      : (index + (event.key === "ArrowRight" ? 1 : -1) + VIEWS.length) % VIEWS.length;
    selectView(VIEWS[next]);
    $("networkViews").querySelector(`[data-view="${VIEWS[next]}"]`).focus();
  };
  const localEvents = new window.AbortController();
  window.addEventListener('doctorcre-session-invalidated', () => intro.retire(), { signal: localEvents.signal });
  // Escape closes the docked pane from anywhere except a field or an open menu, which close themselves first.
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || phone.matches || !detail.open || document.querySelector(".v2-popover:popover-open")) return;
    if (event.target.closest?.(".v2-popover, dialog[open], input, select, textarea")) return;
    event.preventDefault();
    detail.close();
  }, { signal: localEvents.signal });
  /** A phone header has no room beside the shell's search and account, so the views take the band's first line, above Owner and Filter. */
  const placeViews = () => (phone.matches && $("appTabsSlot") || $("networkPaneToggle").parentElement).prepend($("networkViews"));
  const placeZoom = () =>
    phone.matches ? $("networkCanvas").before($("networkZoom")) : $("networkChips").after($("networkZoom"));
  phone.addEventListener("change", () => {
    detail.close();
    placeViews();
    placeZoom();
    render();
  }, { signal: localEvents.signal });
  placeViews();
  placeZoom();
  const applyFilters = () => {
    if (disposed) return;
    if (snapshot && focus && !filterNetwork(snapshot, currentFilters).nodes.some((n) => n.id === focus)) {
      focus = null;
      linkedEntry = null;
      detail.close();
    }
    limit = 12;
    positions.clear();
    render();
    address();
  };
  const kindControl = mountRelationshipKindFilter(field("networkKindFilter"), {
    value: currentFilters.kind,
    onChange(kind) {
      filterMenu.querySelector("#networkKind")?.focus();
      currentFilters.kind = kind;
      applyFilters();
    },
  });
  for (const id of ["networkSearch", "networkTerritory", "networkVertical"])
    // eslint-disable-next-line no-restricted-syntax -- Registers input/change callbacks for only 3 network filters; 0 lifecycle reads.
    field(id).addEventListener(id === "networkSearch" ? "input" : "change", () => {
      currentFilters.q = field("networkSearch").value;
      currentFilters.territory = field("networkTerritory").value;
      currentFilters.vertical = field("networkVertical").value;
      applyFilters();
    }, { signal: localEvents.signal });
  const clearFilters = (keys) => {
    for (const key of keys) currentFilters[key] = "";
    field("networkSearch").value = currentFilters.q;
    field("networkTerritory").value = currentFilters.territory;
    field("networkVertical").value = currentFilters.vertical;
    kindControl.setValue(currentFilters.kind);
    paintOwners();
    applyFilters();
  };
  field("networkReset").onclick = () => clearFilters(["q", "territory", "vertical", "kind", "owner"]);
  $("networkChips").onclick = (event) => {
    const chip = event.target.closest("[data-clear]");
    if (!chip) return;
    clearFilters([chip.dataset.clear]);
    ($("networkChips").querySelector("[data-clear]") ?? $("networkFilter")).focus();
  };
  $("networkFilter").onclick = () => {
    openPopover?.close();
    openPopover = popover($("networkFilter"), filterMenu, { align: "start" });
    field("networkSearch").focus();
  };
  const centreMenu = el("div", { class: "rel-centre-menu", role: "group", "aria-label": "Centre the map on" },
    el("label", { for: "networkCentreSearch", class: "sr-only" }, "Find a record"),
    el("input", { id: "networkCentreSearch", class: "v2-field", type: "search", placeholder: "Find a record", autocomplete: "off", maxlength: "160" }),
    el("div", { id: "networkCentreChoices", class: "rel-centre-choices" }),
  );
  const centreSearch = centreMenu.querySelector("input");
  /** Network centres on any person; Deal Teams chooses among the deals with people on them. */
  const paintCentreChoices = () => {
    const q = centreSearch.value.trim().toLocaleLowerCase();
    const teams = view === "teams";
    const choices = !snapshot ? [] : teams ? teamDeals(filterNetwork(snapshot, currentFilters)) : snapshot.nodes.filter((n) => n.kind !== "deal");
    const matches = choices.filter((n) => !q || n.name.toLocaleLowerCase().includes(q)).slice(0, CENTRE_CHOICES);
    centreMenu.setAttribute("aria-label", teams ? "Choose a deal" : "Centre the map on");
    centreSearch.placeholder = teams ? "Find a deal" : "Find a record";
    centreMenu.querySelector("label").textContent = centreSearch.placeholder;
    centreMenu.querySelector("#networkCentreChoices").replaceChildren(
      ...(q || teams ? [] : [el("button", { type: "button", class: "v2-menu-item", "data-centre": "" }, "Most connected")]),
      ...matches.map((n) => el("button", { type: "button", class: "v2-menu-item", "data-centre": n.id },
        nodeGlyph(n.kind, svg), el("span", null, n.name), el("span", { class: "sr-only" }, `, ${NODE_LABELS[n.kind]}`))),
      ...(matches.length || !q ? [] : [empty("No matching records")]),
    );
  };
  centreSearch.oninput = paintCentreChoices;
  centreSearch.onkeydown = (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    centreMenu.querySelector("[data-centre]")?.click();
  };
  centreMenu.onclick = (event) => {
    const choice = event.target.closest("[data-centre]");
    if (!choice) return;
    openPopover?.close();
    positions.clear();
    limit = 12;
    if (view === "teams") {
      teamDealId = choice.dataset.centre;
      address();
      render();
    } else if (choice.dataset.centre) select(choice.dataset.centre, $("networkCentre"));
    else {
      focus = null;
      linkedEntry = null;
      detail.close();
      address();
      render();
    }
    $("networkCentre").focus();
  };
  $("networkCentre").onclick = () => {
    openPopover?.close();
    centreSearch.value = "";
    paintCentreChoices();
    openPopover = popover($("networkCentre"), centreMenu, { align: "start" });
    centreSearch.focus();
  };
  $("networkOwner").onclick = (event) => {
    const option = event.target.closest("[data-owner]");
    if (!option || option.dataset.owner === currentFilters.owner) return;
    currentFilters.owner = option.dataset.owner;
    paintOwners();
    applyFilters();
  };
  $("networkPaneToggle").onclick = () => {
    if (detail.open) detail.close();
    else {
      paneOpen = true;
      opener = { element: $("networkPaneToggle") };
      showDetail();
      paintChrome();
      highlight();
    }
  };
  for (const id of ["networkNodes", "networkReferrals", "networkIntroductions"])
    $(id).onclick = (event) => {
      const target = event.target.closest("[data-node]");
      if (target) select(target.dataset.node, target);
    };
  $("networkRefresh").onclick = auto.refresh;
  $("networkMore").onclick = () => {
    const canvas = $("networkCanvas");
    const visible = new Set([...canvas.querySelectorAll("[data-node]")].map((node) => node.dataset.node));
    limit += 12;
    render();
    [...canvas.querySelectorAll("[data-node]")].find((node) => !visible.has(node.dataset.node))?.focus();
  };
  $("networkZoomIn").onclick = () => {
    zoom = Math.min(2, zoom + 0.2);
    render();
  };
  $("networkZoomOut").onclick = () => {
    zoom = Math.max(MIN_ZOOM, zoom - 0.2);
    render();
  };
  $("networkFit").onclick = () => {
    zoom = 1;
    positions.clear();
    render();
  };
  // The pane can resize the map without resizing the window.
  const canvasResize = window.ResizeObserver
    ? new window.ResizeObserver(([entry]) => {
        // A signed-out page removes the canvas, which reports one last size.
        const canvas = entry?.target;
        if (snapshot && DRAWN_VIEWS.has(view) && canvas?.isConnected
          && (canvas.clientWidth !== drawnWidth || canvas.clientHeight !== drawnHeight)) render();
      })
    : null;
  canvasResize?.observe($("networkCanvas"));
  let expiryReadPending = false;
  const expiry = mountLocalTicker({ document, window, intervalMs: 1000, tick: () => {
    const expired = snapshot;
    if (!expired || expiryReadPending || Date.parse(expired.valid_until) > Date.now()) return;
    expiryReadPending = true;
    void auto.poll().then(() => {
      expiryReadPending = false;
      // The poll can return without reading when the tab is idle.
      if (!disposed && snapshot === expired) invalidate();
    });
  } });
  address();
  render();
  auto.refresh();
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
    },
  };
}
if (
  typeof document !== "undefined" &&
  document.getElementById("networkCanvas")
) {
  const boot = resolveDealroomBoot(location);
  const client =
    boot.mode === "live"
      ? (await import("./live-client.js")).createLiveClient()
      : await (await import("./fixture-client.js")).createFixtureClient(boot.options);
  mountRelationshipNetwork({ document, window, client });
}
