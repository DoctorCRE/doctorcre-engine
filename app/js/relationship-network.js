import { dom } from "./ui-dom.generated.js";
import { BUSINESS_TIME_ZONE } from "./business-date.js";
import { partnerName } from "./visual-system.js";
import { layoutRelationshipGraph, mountIntroductionRequest, mountRelationshipKindFilter, relationshipKind, roundedOrthogonalPath } from "./ui-relationship-kind-filter.generated.js";
import { mountLiveRefresh as subscribeLive } from "./ui-live-channel.generated.js";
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
  validNetwork,
  filterNetwork,
  introductionSuggestions,
  introductionRouteLabel,
  indexConnections,
  directoryNodes,
  focusedNetwork,
  readableNetwork,
} from "./relationship-network-model.js";
import { mountRelationshipDialog, preserveRelationshipFocus } from "./relationship-dialog.js";

const DIRECTORY_PAGE = 50;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const NODE_WIDTH = 168;
const NODE_HEIGHT = 92;
const COL_STEP = 204;
const ROW_STEP = 140;
const HALF_X = NODE_WIDTH / 2 + 5;
const HALF_Y = NODE_HEIGHT / 2 + 5;

function estimateNodeHeight(node) {
  const charWidth = (ch) => (/[ilIjt1.,' ]/.test(ch) ? 4.5 : /[mwMWGDOQ@]/.test(ch) ? 9.8 : 7.8);
  const wordWidth = (word) => [...word].reduce((sum, ch) => sum + charWidth(ch), 0);
  const words = String(node?.name || "").trim().split(/\s+/).filter(Boolean);
  let lines = 1;
  let lineWidth = 0;
  for (const word of words) {
    const w = wordWidth(word);
    const next = lineWidth ? lineWidth + 4.5 + w : w;
    if (lineWidth && next > 138) {
      lines = 2;
      break;
    }
    lineWidth = next;
  }
  const hasTerritory = Boolean(node?.territory);
  return 28 + lines * 18 + (hasTerritory ? 18 : 0) + 10;
}

function canvasSummary({ connected, edges, nodes }) {
  if (!connected) return nodes.length ? "No relationships among these records" : "";
  return `Showing ${connected} connected records · ${edges.length} ${edges.length === 1 ? "relationship" : "relationships"}`;
}

function hasMoreCanvasRecords(view, graph) {
  return view.edges.length > 0 && graph.nodes.length < graph.total;
}

function layoutTopologyKey(paneWidth, graph) {
  const nodeIds = graph.nodes.map((n) => n.id).join(",");
  const edgeIds = graph.edges.map((e) => `${e.from}>${e.to}:${e.kind}`).join(",");
  return `${Math.round(paneWidth / 40)}|${nodeIds}|${edgeIds}`;
}

function mergeVisiblePositions({ nodes, cols, width, positions, elk }) {
  const fallback = canvasPositions({ nodes, cols, width, positions });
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

function canvasPositions({ nodes, cols, width, positions }) {
  const left = (width - cols * COL_STEP + (COL_STEP - NODE_WIDTH)) / 2;
  return new Map(nodes.map((node, index) => {
    const row = Math.floor(index / cols);
    // Turn at the end of each row so neighbors on either side of the turn still sit together.
    const column = row % 2 === 0 ? index % cols : cols - 1 - index % cols;
    const x = left + column * COL_STEP, y = 34 + row * ROW_STEP;
    return [node.id, positions.get(`${cols}:${node.id}`) || { x, y }];
  }));
}

function cubicMidpoint(p0, p1, p2, p3) {
  return {
    x: (p0.x + 3 * p1.x + 3 * p2.x + p3.x) / 8,
    y: (p0.y + 3 * p1.y + 3 * p2.y + p3.y) / 8,
  };
}

function computeEdgePath(a, b, width) {
  const cx = NODE_WIDTH / 2;
  const cy = NODE_HEIGHT / 2;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const isSameRowSkip = Math.abs(dx) > COL_STEP * 1.1 && Math.abs(dy) <= ROW_STEP * 0.5;
  if (isSameRowSkip) {
    const sxDir = Math.sign(dx);
    const start = { x: a.x + cx + sxDir * (HALF_X - 24), y: a.y };
    const end = { x: b.x + cx - sxDir * (HALF_X - 24), y: b.y - 2 };
    const archY = Math.max(6, Math.min(a.y, b.y) - 28);
    const c1 = { x: start.x + sxDir * 32, y: archY };
    const c2 = { x: end.x - sxDir * 32, y: archY };
    return { d: `M${start.x},${start.y} C${c1.x},${c1.y} ${c2.x},${c2.y} ${end.x},${end.y}`, curved: true, mid: cubicMidpoint(start, c1, c2, end) };
  }
  const isSameColSkip = Math.abs(dy) > ROW_STEP * 1.1 && Math.abs(dx) <= COL_STEP * 0.5;
  if (isSameColSkip) {
    const syDir = Math.sign(dy);
    const side = a.x + cx > width / 2 ? 1 : -1;
    const start = { x: a.x + cx + side * HALF_X, y: a.y + cy + syDir * (HALF_Y - 14) };
    const end = { x: b.x + cx + side * (HALF_X + 2), y: b.y + cy - syDir * (HALF_Y - 14) };
    const archX = Math.max(8, Math.min(width - 8, start.x + side * 26));
    const c1 = { x: archX, y: start.y + syDir * 24 };
    const c2 = { x: archX, y: end.y - syDir * 24 };
    return { d: `M${start.x},${start.y} C${c1.x},${c1.y} ${c2.x},${c2.y} ${end.x},${end.y}`, curved: true, mid: cubicMidpoint(start, c1, c2, end) };
  }
  const isLongDiag = Math.abs(dx) > COL_STEP * 1.1 && Math.abs(dy) > ROW_STEP * 0.5;
  if (isLongDiag) {
    const sxDir = Math.sign(dx);
    const syDir = Math.sign(dy);
    const start = { x: a.x + cx + sxDir * HALF_X, y: a.y + cy + syDir * (HALF_Y - 10) };
    const end = { x: b.x + cx - sxDir * (HALF_X + 2), y: b.y + cy - syDir * (HALF_Y - 10) };
    const corrY = (a.y + b.y) / 2 + cy + (syDir > 0 ? -7 : 7);
    const c1 = { x: start.x + sxDir * 26, y: corrY };
    const c2 = { x: end.x - sxDir * 26, y: corrY };
    return { d: `M${start.x},${start.y} C${c1.x},${c1.y} ${c2.x},${c2.y} ${end.x},${end.y}`, curved: true, mid: cubicMidpoint(start, c1, c2, end) };
  }
  const tStart = 1 / Math.max(Math.abs(dx) / HALF_X, Math.abs(dy) / HALF_Y, 1);
  const tEnd = 1 / Math.max(Math.abs(dx) / (HALF_X + 2), Math.abs(dy) / (HALF_Y + 2), 1);
  const start = { x: a.x + cx + dx * tStart, y: a.y + cy + dy * tStart };
  const end = { x: b.x + cx - dx * tEnd, y: b.y + cy - dy * tEnd };
  return { d: `M${start.x},${start.y} L${end.x},${end.y}`, curved: false, mid: { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 } };
}

function edgeMarkerEnd(kind) {
  if (kind === "referred" || kind === "referral") return "url(#relationshipArrowReferred)";
  if (kind === "can_introduce") return "url(#relationshipArrowIntro)";
  return "url(#relationshipArrow)";
}

function buildGraphLines({ edges, visiblePositions, elkRoutes, draggedIds, viewNodes, width, svg }) {
  const cx = NODE_WIDTH / 2;
  const cy = NODE_HEIGHT / 2;
  const buckets = {
    neutralStraight: [],
    neutralCurved: [],
    semanticCurved: [],
    semanticStraight: [],
  };
  edges.forEach((e, index) => {
    const a = visiblePositions.get(e.from);
    const b = visiblePositions.get(e.to);
    const elkRoute = !draggedIds.has(e.from) && !draggedIds.has(e.to) ? elkRoutes?.get(`e${index}`) : null;
    const { d, curved, mid } = elkRoute
      ? { d: roundedOrthogonalPath(elkRoute.points, 12), curved: elkRoute.points.length > 2, mid: elkRoute.mid }
      : computeEdgePath(a, b, width);
    const label = EDGE_LABELS[e.kind];
    const introducer = e.via && viewNodes.find((node) => node.id === e.via)?.name;
    const isSemantic = e.kind === "referred" || e.kind === "referral" || e.kind === "can_introduce";
    const edge = svg("path", {
      class: "relationship-edge",
      "data-kind": e.kind,
      "data-edge-from": e.from,
      "data-edge-to": e.to,
      "data-edge-via": e.via || "",
      d,
      "marker-end": edgeMarkerEnd(e.kind),
    }, svg("title", null, e.via ? `${label} · via ${introducer || ""}` : label));
    const key = `${isSemantic ? "semantic" : "neutral"}${curved ? "Curved" : "Straight"}`;
    if (curved || isSemantic) buckets[key].push(svg("path", { class: "relationship-edge-halo", "aria-hidden": "true", d }));
    buckets[key].push(edge);
    if (e.via) {
      const v = visiblePositions.get(e.via);
      if (v) {
        buckets.neutralStraight.push(svg("path", {
          class: "relationship-edge",
          d: `M${v.x + cx},${v.y + cy}L${mid.x},${mid.y}`,
          "stroke-dasharray": "3 5",
        }, svg("title", null, "Introducer")));
      }
    }
  });
  return [
    ...buckets.neutralStraight,
    ...buckets.neutralCurved,
    ...buckets.semanticCurved,
    ...buckets.semanticStraight,
  ];
}

function buildGraphDefs(svg) {
  const arrowMarker = (id, path) =>
    svg("marker", { id, markerUnits: "userSpaceOnUse", viewBox: "0 0 10 10", refX: 9.5, refY: 5, markerWidth: 10.5, markerHeight: 10.5, orient: "auto-start-reverse" }, path);
  return svg("defs", null,
    arrowMarker("relationshipArrow", svg("path", { class: "relationship-arrow", d: "M1 1.2L9.5 5L1 8.8L3.4 5Z" })),
    arrowMarker("relationshipArrowReferred", svg("path", { class: "relationship-arrow relationship-arrow-referred", d: "M1 1.2L9.5 5L1 8.8L3.4 5Z" })),
    arrowMarker("relationshipArrowIntro", svg("path", { class: "relationship-arrow relationship-arrow-intro", d: "M1 1.2L9.5 5L1 8.8L3.4 5Z" })),
    arrowMarker("relationshipArrowActive", svg("path", { class: "relationship-arrow relationship-arrow-active", d: "M1 1.2L9.5 5L1 8.8L3.4 5Z" })),
  );
}

function buildNodeKindIcon(kind, svg) {
  const iconGroup = (children) =>
    svg("g", { class: "node-icon-shape", "aria-hidden": "true", transform: "translate(12 12)" }, ...children);
  if (kind === "vendor") return iconGroup([svg("polygon", { points: "6,1.2 10.8,6 6,10.8 1.2,6" })]);
  if (kind === "client") return iconGroup([svg("circle", { cx: 6, cy: 6, r: 4.3 })]);
  if (kind === "deal") return iconGroup([svg("rect", { x: 1.8, y: 1.8, width: 8.4, height: 8.4, rx: 1.8 }), svg("rect", { class: "node-icon-dot", x: 4.4, y: 4.4, width: 3.2, height: 3.2, rx: 0.6 })]);
  return iconGroup([svg("circle", { cx: 6, cy: 6, r: 4.3 }), svg("circle", { class: "node-icon-dot", cx: 6, cy: 6, r: 1.7 })]);
}

function buildGraphNodes({ nodes, visiblePositions, svg, el }) {
  return nodes.map((n) => {
    const p = visiblePositions.get(n.id);
    const territory = n.territory || "";
    const height = estimateNodeHeight(n);
    return svg("g", {
      class: "relationship-node",
      "data-node": n.id,
      "data-kind": n.kind,
      role: "button",
      tabindex: 0,
      "aria-label": `Open ${[NODE_LABELS[n.kind], n.name, territory].filter(Boolean).join(", ")}`,
      transform: `translate(${p.x} ${p.y})`,
    },
      svg("rect", { width: NODE_WIDTH, height, rx: 12 }),
      buildNodeKindIcon(n.kind, svg),
      svg("text", { class: "node-kind", x: 30, y: 22 }, `${NODE_LABELS[n.kind]} `),
      svg("foreignObject", { x: 12, y: 28, width: NODE_WIDTH - 24, height: height - 32 },
        el("div", { xmlns: "http://www.w3.org/1999/xhtml" },
          el("div", { class: "node-name", title: n.name }, `${n.name} `),
          el("div", { class: "node-territory", title: territory }, territory),
        ),
      ),
    );
  });
}

function buildReferralCards({ referrals, viewNodes, el, svg }) {
  const max = Math.max(1, ...referrals.map((r) => r.deals));
  return [...referrals]
    .sort((a, b) => b.deals - a.deals || a.node_id.localeCompare(b.node_id))
    .map((r) => {
      const n = viewNodes.find((node) => node.id === r.node_id);
      const unresolved = r.deals - r.won - r.lost;
      return el("button", { type: "button", class: "relationship-card relationship-referral", "data-node": n.id },
        el("strong", null, n.name),
        el("b", null, r.deals),
        el("span", null, NODE_LABELS[n.kind]),
        r.win_rate === null ? null : el("span", { class: "referral-rate" }, `${Math.round(r.win_rate * 100)}% win rate`),
        svg("svg", { viewBox: "0 0 300 16", role: "img", "aria-label": `${r.deals} recorded deals sent; ${r.won} won, ${r.lost} lost, ${unresolved} unresolved` },
          svg("rect", { class: "referral-track", width: 300, height: 10, rx: 5 }),
          svg("rect", { width: (r.deals / max) * 300, height: 10, rx: 5, class: "referral-fill" }),
        ),
        el("small", null, `${r.won} won · ${r.lost} lost · ${unresolved} open`),
      );
    });
}

function bindCanvasNodeHandlers({ canvas, visiblePositions, width, height, zoom, cols, positions, open, highlight, getFocus, render }) {
  for (const g of canvas.querySelectorAll("[data-node]")) {
    g.onclick = () => {
      if (!g.dataset.dragged) open(g.dataset.node, g);
      delete g.dataset.dragged;
    };
    g.onkeydown = (e) => {
      if (["Enter", " "].includes(e.key)) {
        e.preventDefault();
        open(g.dataset.node, g);
      }
    };
    g.onpointerdown = (e) => {
      if (e.button !== 0) return;
      g.setPointerCapture(e.pointerId);
      const start = { x: e.clientX, y: e.clientY };
      const p = visiblePositions.get(g.dataset.node);
      const rect = g.ownerSVGElement.getBoundingClientRect();
      g.onpointermove = (event) => {
        const dx = ((event.clientX - start.x) * width) / rect.width / zoom;
        const dy = ((event.clientY - start.y) * height) / rect.height / zoom;
        if (Math.abs(dx) + Math.abs(dy) > 5) g.dataset.dragged = "true";
        const next = {
          x: Math.max(0, Math.min(width - NODE_WIDTH, p.x + dx)),
          y: Math.max(0, Math.min(height - NODE_HEIGHT, p.y + dy)),
        };
        positions.set(`${cols}:${g.dataset.node}`, next);
        g.setAttribute("transform", `translate(${next.x} ${next.y})`);
      };
      g.onpointerup = () => {
        g.onpointermove = null;
        if (g.dataset.dragged) render();
      };
    };
    g.onmouseenter = () => highlight(g.dataset.node);
    g.onmouseleave = () => highlight(getFocus());
    g.onfocus = () => highlight(g.dataset.node);
  }
}

export function mountRelationshipNetwork({
  document,
  window,
  client,
  intervalMs,
}) {
  const { el, svg, fragment } = dom(document);
  const empty = message => el("p", { class: "relationship-empty" }, message);
  const $ = (id) => document.getElementById(id),
    intro = mountIntroductionRequest({ document, client, validNetwork, onConfirmed: () => auto.refresh(), recoveryHost: $('networkIntroductions').parentElement }),
    dialog = mountRelationshipDialog({
      document,
      onReviewIntroduction: id => intro.open(snapshot, id),
      onRefresh: () => auto.refresh(),
      onSelect: id => select(id),
    });
  let snapshot = null,
    epoch = 0,
    disposed = false,
    focus = null,
    limit = 12,
    listed = DIRECTORY_PAGE,
    zoom = 1,
    drawnWidth = 0,
    positions = new Map(),
    elkCache = new Map(),
    elkInFlight = "";
  const networkColumns = () => Math.max(2, Math.floor(($("networkCanvas").clientWidth - 20) / COL_STEP));
  const params = new URLSearchParams(window.location.search);
  const currentFilters = {
    q: params.get("q") || "",
    territory: params.get("territory") || "",
    vertical: params.get("vertical") || "",
    kind: relationshipKind(params.get("kind")),
    owner: params.get("owner") || "",
  };
  $("networkSearch").value = currentFilters.q;
  focus = params.get("node");
  const step = params.get("step"), activity = params.get("activity");
  let linkedEntry = focus?.startsWith("party:")
    ? step && UUID.test(step) ? { step: step.toLowerCase() }
      : activity && UUID.test(activity) ? { activity: activity.toLowerCase() } : null
    : null;
  let openLinkedRecord = Boolean(focus);
  const address = () => {
    const url = new URL(window.location.href);
    for (const [key, value] of Object.entries({
      ...currentFilters,
      view:
        $("referralsTab").getAttribute("aria-selected") === "true"
          ? "referrals"
          : "",
      node: focus || "",
      step: linkedEntry?.step,
      activity: linkedEntry?.activity,
    })) {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    }
    window.history.replaceState(null, "", url);
  };
  const select = (id) => {
    if (focus !== id) linkedEntry = null;
    focus = id;
    address();
    const drawn = [...$("networkCanvas").querySelectorAll("[data-node]")].some((node) => node.dataset.node === id);
    if (!drawn && filterNetwork(snapshot, currentFilters).nodes.some((node) => node.id === id)) {
      positions.clear();
      render();
    } else {
      highlight(id);
    }
  };
  const open = (id, trigger) => {
    const active = document.activeElement;
    const heading = $("referralsView").hidden ? $("networkHeading") : $("referralsView").querySelector("h2");
    dialog.open(snapshot, id, trigger ?? (active === document.body ? heading : active));
    select(id);
  };
  const highlight = (id) => {
    $("networkCanvas")
      .querySelectorAll("[data-node]")
      .forEach((n) => n.classList.toggle("selected", n.dataset.node === id));
    // The directory marks the opened record, not a node the pointer passes over.
    for (const row of $("networkNodes").querySelectorAll("[data-node]")) {
      if (row.dataset.node === focus) row.setAttribute("aria-current", "true");
      else row.removeAttribute("aria-current");
    }
    $("networkCanvas")
      .querySelectorAll("[data-edge-from]")
      .forEach((n) =>
        n.classList.toggle(
          "active",
          [n.dataset.edgeFrom, n.dataset.edgeTo, n.dataset.edgeVia].includes(
            id,
          ),
        ),
      );
  };
  const wireCards = (target) =>
    target
      .querySelectorAll("[data-node]")
      .forEach((b) => (b.onclick = () => open(b.dataset.node, b)));
  const applyElkLayoutInPlace = (key, computed) => {
    if (disposed || !snapshot) return;
    const phone = window.matchMedia(TOUCH_LAYOUT).matches;
    if (phone) return;
    const view = filterNetwork(snapshot, currentFilters);
    const graph = focusedNetwork(view, focus, limit);
    const cols = networkColumns();
    const paneWidth = Math.max(cols * COL_STEP + 20, $("networkCanvas").clientWidth);
    if (layoutTopologyKey(paneWidth, graph) !== key) return;
    const canvas = $("networkCanvas");
    const svgEl = canvas.querySelector("svg");
    const sceneEl = canvas.querySelector("#networkScene");
    const edgesEl = canvas.querySelector("#networkEdges");
    if (!svgEl || !sceneEl || !edgesEl) return;
    const width = Math.max(paneWidth, computed.width);
    const height = Math.max(NODE_HEIGHT + 72, computed.height);
    const { visiblePositions, draggedIds } = mergeVisiblePositions({
      nodes: graph.nodes,
      cols,
      width,
      positions,
      elk: computed,
    });
    svgEl.setAttribute("viewBox", `0 0 ${width} ${height}`);
    sceneEl.setAttribute("transform", `translate(${width * (1 - zoom) / 2} ${height * (1 - zoom) / 2}) scale(${zoom})`);
    for (const g of canvas.querySelectorAll("[data-node]")) {
      const p = visiblePositions.get(g.dataset.node);
      if (p) g.setAttribute("transform", `translate(${p.x} ${p.y})`);
    }
    const lines = buildGraphLines({
      edges: graph.edges,
      visiblePositions,
      elkRoutes: computed.routes,
      draggedIds,
      viewNodes: view.nodes,
      width,
      svg,
    });
    edgesEl.replaceChildren(...lines);
    bindCanvasNodeHandlers({
      canvas,
      visiblePositions,
      width,
      height,
      zoom,
      cols,
      positions,
      open,
      highlight,
      getFocus: () => focus,
      render,
    });
    highlight(focus);
  };
  const requestElkLayout = (paneWidth, graph, phone) => {
    if (phone || !graph.nodes.length) return null;
    const key = layoutTopologyKey(paneWidth, graph);
    const cached = elkCache.get(key);
    if (cached || elkInFlight === key) return cached || null;
    elkInFlight = key;
    void layoutRelationshipGraph({
      nodes: graph.nodes.map((n) => ({ id: n.id, height: estimateNodeHeight(n) })),
      edges: graph.edges,
      nodeWidth: NODE_WIDTH,
      nodeHeight: NODE_HEIGHT,
      maxWidth: paneWidth,
    }).then((computed) => {
      if (disposed) return;
      elkCache.set(key, computed);
      if (elkInFlight === key) {
        elkInFlight = "";
        applyElkLayoutInPlace(key, computed);
      }
    }, () => {
      if (elkInFlight === key) elkInFlight = "";
    });
    return null;
  };
  const paintNetwork = () => {
    for (const id of ["networkZoomIn", "networkZoomOut", "networkFit"])
      $(id).disabled = !snapshot;
    if (!snapshot) {
      $("networkCount").textContent = "";
      $("networkSummary").textContent = "";
      $("networkMore").hidden = true;
      $("networkMoreNodes").hidden = true;
      for (const id of [
        "networkCanvas",
        "networkNodes",
        "networkIntroductions",
        "networkReferrals",
      ])
        $(id).replaceChildren();
      return;
    }
    const view = filterNetwork(snapshot, currentFilters),
      phone = window.matchMedia(TOUCH_LAYOUT).matches;
    const directory = $("networkNodes").parentElement, graphView = $("graphView");
    if (phone && graphView.firstElementChild !== directory) graphView.prepend(directory);
    else if (!phone && graphView.lastElementChild !== directory) graphView.append(directory);
    // A record hidden by the filters stays selected; only a filter change or its removal drops it.
    if (focus && !snapshot.nodes.some(n => n.id === focus)) {
      focus = null;
      linkedEntry = null;
      address();
    }
    const graph = focusedNetwork(
      view,
      focus,
      phone ? Math.max(6, limit - 6) : limit,
    );
    // As many columns as the pane fits at full size, so the network never slides sideways.
    // The drawing is as wide as the pane, so a node keeps its size; the columns sit in its middle.
    const cols = networkColumns(),
      paneWidth = Math.max(cols * COL_STEP + 20, $("networkCanvas").clientWidth);
    drawnWidth = $("networkCanvas").clientWidth;
    const elk = requestElkLayout(paneWidth, graph, phone);
    const height = elk
      ? Math.max(NODE_HEIGHT + 72, elk.height)
      : Math.max(NODE_HEIGHT + 72, Math.ceil(graph.nodes.length / cols) * ROW_STEP + 52);
    const width = elk ? Math.max(paneWidth, elk.width) : paneWidth;
    const { visiblePositions, draggedIds } = mergeVisiblePositions({
      nodes: graph.nodes,
      cols,
      width,
      positions,
      elk,
    });
    const lines = buildGraphLines({
      edges: graph.edges,
      visiblePositions,
      elkRoutes: elk?.routes,
      draggedIds,
      viewNodes: view.nodes,
      width,
      svg,
    });
    const nodes = buildGraphNodes({ nodes: graph.nodes, visiblePositions, svg, el });
    $("networkCanvas").replaceChildren(nodes.length
      ? svg("svg", {
          viewBox: `0 0 ${width} ${height}`,
          preserveAspectRatio: "xMidYMid meet",
          ...(zoom === 1 ? { "data-fitted": "true" } : {}),
          role: "group",
          "aria-labelledby": "networkHeading",
          "aria-describedby": "networkSummary",
        },
          buildGraphDefs(svg),
          svg("g", { id: "networkScene", transform: `translate(${width * (1 - zoom) / 2} ${height * (1 - zoom) / 2}) scale(${zoom})` }, svg("g", { id: "networkEdges" }, lines), nodes),
        )
      : empty("No matching relationships"));
    $("networkSummary").textContent = canvasSummary(graph);
    $("networkCount").textContent = `${view.nodes.length}`;
    $("networkMore").hidden = !hasMoreCanvasRecords(view, graph);
    $("networkMoreNodes").hidden = view.nodes.length <= listed;
    const cards = view.nodes.slice(0, listed).map((n) => {
      const count = snapshot.connectionsByNode.get(n.id)?.length ?? 0;
      const territory = n.territory ? ` · ${n.territory}` : "";
      return el("button", { type: "button", class: "relationship-card", "data-node": n.id },
        el("strong", null, n.name),
        el("span", null, `${NODE_LABELS[n.kind]}${territory} · ${count} ${count === 1 ? "connection" : "connections"}`),
      );
    });
    $("networkNodes").replaceChildren(...(cards.length ? cards : [empty("No matching relationships")]));
    const intros = introductionSuggestions(view, { limit: 6 });
    $("networkIntroductions").replaceChildren(...(intros.length
      ? intros.map((s) => el("button", { type: "button", class: "relationship-card", "data-node": s.to },
          el("span", { class: "intro-route" }, introductionRouteLabel(s.path)),
          el("strong", null, s.reason),
          el("small", null, "Introducer willingness unconfirmed"),
        ))
      : [empty("No offered introductions")]));
    const referrals = buildReferralCards({ referrals: view.referrals, viewNodes: view.nodes, el, svg });
    $("networkReferrals").replaceChildren(...(referrals.length ? referrals : [empty("No deal referrals recorded")]));
    for (const id of [
      "networkNodes",
      "networkIntroductions",
      "networkReferrals",
    ])
      wireCards($(id));
    bindCanvasNodeHandlers({
      canvas: $("networkCanvas"),
      visiblePositions,
      width,
      height,
      zoom,
      cols,
      positions,
      open,
      highlight,
      getFocus: () => focus,
      render,
    });
    highlight(focus);
  };
  const render = () => {
    const restoreFocus = preserveRelationshipFocus(document.activeElement);
    paintNetwork();
    restoreFocus();
  };
  const paintOwners = () => {
    const host = $("networkOwner");
    const partnerRank = { joe: 0, dell: 1 };
    const owners = [...new Set((snapshot?.nodes || []).map((n) => n.owner).filter(Boolean))]
      .sort((a, b) => (partnerRank[a] ?? 9) - (partnerRank[b] ?? 9) || a.localeCompare(b));
    if (currentFilters.owner && !owners.includes(currentFilters.owner)) owners.push(currentFilters.owner);
    // Rebuilding only when the owners change keeps focus on a chosen chip across refreshes.
    if (host.dataset.owners !== owners.join(",")) {
      host.dataset.owners = owners.join(",");
      host.replaceChildren(fragment(owners.length ? ["", ...owners]
            .map((v) => el("button", { "type": "button", "class": "chip", "data-owner": v }, v ? partnerName(v) : "All")) : ""));
    }
    host.hidden = !owners.length;
    for (const chip of host.querySelectorAll("[data-owner]"))
      chip.setAttribute("aria-pressed", String(chip.dataset.owner === currentFilters.owner));
  };
  const facets = () => {
    paintOwners();
    for (const [id, field, label] of [
      ["networkTerritory", "territory", "All territories"],
      ["networkVertical", "verticals", "All verticals"],
    ]) {
      const select = $(id),
        value = currentFilters[field === "verticals" ? "vertical" : field];
      const values = [
        ...new Set(
          (snapshot?.nodes || [])
            .flatMap((n) => (field === "verticals" ? n.verticals : [n[field]]))
            .filter(Boolean),
        ),
      ].sort();
      select.replaceChildren(fragment([el("option", { "value": "" }, label), values.map((v) => el("option", { "value": v }, v))]));
      if (snapshot && value && !values.includes(value))
        select.add(new window.Option(value, value));
      select.value = value;
    }
  };
  const invalidate = () => {
    snapshot = null;
    if (!openLinkedRecord) {
      focus = null;
      linkedEntry = null;
    }
    positions.clear();
    facets();
    render();
    dialog.clear({ restoreFocus: true });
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
      dialog.update(snapshot);
      if (openLinkedRecord && snapshot.nodes.some(node => node.id === focus)) open(focus);
      openLinkedRecord = false;
    } catch (error) {
      if (disposed || seq !== epoch) return;
      const expired = [401, 403].includes(error.status);
      if (expired) intro.retire();
      if (
        expired ||
        !snapshot ||
        Date.parse(snapshot.valid_until) <= Date.now()
      ) {
        invalidate();
      }
      $("networkNotice").hidden = false;
      $("networkNotice").replaceChildren(fragment(expired ? el("a", { "href": "/auth/login?return_to=%2Frelationships" }, "Sign in") : ["Connections temporarily unavailable. ", el("button", { "type": "button" }, "Retry")]));
      if (!expired) {
        $("networkNotice").querySelector("button").onclick = auto.refresh;
        dialog.showReadError();
      }
      $("networkUpdated").textContent = "Updating…";
    } finally {
      if (seq === epoch) $("networkRefresh").setAttribute("aria-busy", "false");
    }
  };
  const liveRefresh = mountLiveRefresh({ document, subscribe: subscribeLive, keys: ["relationships"], refresh });
  const auto = mountAutoRefresh({ document, window, refresh: liveRefresh.refresh, intervalMs, periodic: false });
  const selectTab = (value) => {
    const refs = value === "referrals";
    for (const id of ["graphTab", "referralsTab"]) {
      const active = (id === "referralsTab") === refs;
      $(id).setAttribute("aria-selected", String(active));
      $(id).tabIndex = active ? 0 : -1;
    }
    $("graphView").hidden = refs;
    $("referralsView").hidden = !refs;
    address();
  };
  ["graphTab", "referralsTab"].forEach((id) => {
    $(id).onclick = () => selectTab(id === "referralsTab" ? "referrals" : "");
    $(id).onkeydown = (e) => {
      if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
        e.preventDefault();
        const next =
          e.key === "Home"
            ? "graphTab"
            : e.key === "End"
              ? "referralsTab"
              : id === "graphTab"
                ? "referralsTab"
                : "graphTab";
        $(next).click();
        $(next).focus();
      }
    };
  });
  const localEvents = new window.AbortController();
  const phoneFilters = window.matchMedia(TOUCH_LAYOUT);
  const foldFilters = () => { $("networkFilters").open = !phoneFilters.matches; };
  foldFilters();
  phoneFilters.addEventListener("change", foldFilters, { signal: localEvents.signal });
  window.addEventListener('doctorcre-session-invalidated', () => intro.retire(), { signal: localEvents.signal });
  const applyFilters = () => {
    if (disposed) return;
    const filteredOut = Boolean(snapshot && focus)
      && !filterNetwork(snapshot, currentFilters).nodes.some(n => n.id === focus);
    if (filteredOut) {
      focus = null;
      linkedEntry = null;
    }
    limit = 12;
    listed = DIRECTORY_PAGE;
    positions.clear();
    render();
    address();
    if (filteredOut) dialog.clear({ restoreFocus: true });
  };
  const kindControl = mountRelationshipKindFilter($("networkKindFilter"), {
    value: currentFilters.kind,
    onChange(kind) {
      $("networkKind").focus();
      currentFilters.kind = kind;
      applyFilters();
    },
  });
  for (const id of ["networkSearch", "networkTerritory", "networkVertical"])
    // eslint-disable-next-line no-restricted-syntax -- Registers input/change callbacks for only 3 network filters; 0 lifecycle reads.
    $(id).addEventListener(id === "networkSearch" ? "input" : "change", () => {
      currentFilters.q = $("networkSearch").value;
      currentFilters.territory = $("networkTerritory").value;
      currentFilters.vertical = $("networkVertical").value;
      applyFilters();
    }, { signal: localEvents.signal });
  $("networkReset").onclick = () => {
    for (const id of ["networkSearch", "networkTerritory", "networkVertical"])
      $(id).value = "";
    Object.assign(currentFilters, { q: "", territory: "", vertical: "", kind: "", owner: "" });
    kindControl.setValue("");
    paintOwners();
    applyFilters();
  };
  $("networkOwner").onclick = (event) => {
    const chip = event.target.closest("[data-owner]");
    if (!chip || chip.dataset.owner === currentFilters.owner) return;
    currentFilters.owner = chip.dataset.owner;
    paintOwners();
    applyFilters();
  };
  $("networkRefresh").onclick = auto.refresh;
  $("networkMoreNodes").onclick = () => {
    const firstNew = listed;
    listed += DIRECTORY_PAGE;
    render();
    $("networkNodes").children[firstNew]?.focus();
  };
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
    zoom = Math.max(0.6, zoom - 0.2);
    render();
  };
  $("networkFit").onclick = () => {
    zoom = 1;
    positions.clear();
    render();
  };
  const resize = () => render();
  window.addEventListener("resize", resize);
  // The network pane also narrows when a side panel opens, with no window resize.
  const paneWidth = window.ResizeObserver
    ? new window.ResizeObserver(([entry]) => {
        // A signed-out page removes the canvas, which reports one last size.
        if (snapshot && entry?.target.isConnected && entry.target.clientWidth !== drawnWidth) render();
      })
    : null;
  paneWidth?.observe($("networkCanvas"));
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
  selectTab(params.get("view"));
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
      dialog.dispose();
      intro.dispose();
      expiry.dispose();
      window.removeEventListener("resize", resize);
      paneWidth?.disconnect();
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
