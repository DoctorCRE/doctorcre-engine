import type { Child, dom } from "./dom.ts";
import {
  type Camp,
  edgeEnd,
  fanAnchors,
  fanPaths,
  LENS_CAP,
  type Lens,
  type LensCard,
  type LensNode,
  type Point,
  pathTag,
  type WarmPath,
  wirePath,
} from "./relationship-lens.ts";

type Dom = Pick<ReturnType<typeof dom>, "el" | "svg">;
type OwnerName = (slug: string) => string;
type Side = "in" | "out";
type CardMeta = (node: LensNode) => string;

export function nodeGlyph(kind: string, svg: Dom["svg"]) {
  const group = (...children: Child[]) =>
    svg("svg", { class: "rel-glyph", viewBox: "0 0 12 12", "aria-hidden": "true" }, ...children);
  if (kind === "vendor") return group(svg("polygon", { points: "6,1.2 10.8,6 6,10.8 1.2,6" }));
  if (kind === "client") return group(svg("circle", { cx: 6, cy: 6, r: 4.3 }));
  if (kind === "deal") return group(svg("rect", { x: 1.8, y: 1.8, width: 8.4, height: 8.4, rx: 1.8 }));
  if (kind === "contact") return group(svg("path", { d: "M6 1.4 10.6 10.2H1.4Z" }));
  return group(
    svg("circle", { cx: 6, cy: 6, r: 4.3 }),
    svg("circle", { class: "rel-glyph-dot", cx: 6, cy: 6, r: 1.7 }),
  );
}

function recordCard({ el, svg }: Dom, node: LensNode, nodeMeta: CardMeta, className: string, ...details: Child[]) {
  return el(
    "button",
    { class: className, type: "button", "data-node": node.id, "data-kind": node.kind },
    nodeGlyph(node.kind, svg),
    el("span", { class: "rel-card-name" }, node.name),
    el("span", { class: "rel-card-meta" }, nodeMeta(node)),
    details,
  );
}

function linkText({ links, offered }: LensCard) {
  const labels = new Map<string, { vias: Set<string>; routes: Set<string> }>();
  for (const { kind, label: name, via, route } of links) {
    const label = offered && kind === "can_introduce" ? "" : name;
    const text = labels.get(label) ?? { vias: new Set<string>(), routes: new Set<string>() };
    if (via) text.vias.add(via.name);
    if (route) text.routes.add(`${route.direction} ${route.node.name}`);
    labels.set(label, text);
  }
  return [...labels]
    .map(([label, { vias, routes }]) =>
      [label, vias.size ? `via ${[...vias].join(", ")}` : "", ...routes].filter(Boolean).join(" · "),
    )
    .filter(Boolean)
    .join(" · ");
}

function lensSide(dom: Dom, side: Side, cards: LensCard[], expanded: boolean, nodeMeta: CardMeta) {
  const { el } = dom;
  if (!cards.length) return null;
  const heading = side === "in" ? "lensIn" : "lensOut";
  return el(
    "section",
    { class: "rel-lens-side", "data-side": side, "aria-labelledby": heading },
    el(
      "h3",
      { id: heading },
      side === "in" ? "Connected from " : "Connects to ",
      el("span", { class: "v2-count" }, cards.length),
    ),
    el(
      "ul",
      { class: "rel-lens-list", role: "list" },
      (expanded ? cards : cards.slice(0, LENS_CAP)).map((card) => {
        const link = linkText(card);
        const button = recordCard(
          dom,
          card.node,
          nodeMeta,
          "rel-node rel-card",
          link ? el("span", { class: "rel-card-link" }, link) : null,
          card.offered ? el("span", { class: "v2-tag rel-card-offer" }, "Introduction on offer") : null,
        );
        button.dataset.wire = card.wire;
        button.dataset.directed = String(card.directed);
        return el("li", null, button);
      }),
    ),
    !expanded && cards.length > LENS_CAP
      ? el(
          "button",
          { type: "button", class: "v2-btn v2-btn--quiet rel-lens-more", "data-more": side },
          `Show ${cards.length - LENS_CAP} more`,
        )
      : null,
  );
}

function railArrow(el: Dom["el"], glyph: string, text: string) {
  return [el("span", { "aria-hidden": "true" }, glyph), el("span", { class: "sr-only" }, ` ${text} `)];
}

const PATH_KIND_LABELS: Record<string, string> = {
  vendor: "Vendor",
  client: "Client",
  lead: "Lead",
  contact: "Contact",
  deal: "Deal",
};

// Each arrow is one hop out from the focused record, so the arrows count the same hops as the tag.
function renderPath(dom: Dom, path: WarmPath, active: boolean) {
  const { el, svg } = dom;
  const button = (node: LensNode) =>
    el(
      "button",
      {
        class: "rel-path-node",
        type: "button",
        "data-node": node.id,
        "aria-label": `${node.name}, ${PATH_KIND_LABELS[node.kind] ?? node.kind}`,
      },
      nodeGlyph(node.kind, svg),
      el("span", null, node.name),
    );
  const track =
    path.shape === "fork"
      ? [
          railArrow(el, "→", "through"),
          el(
            "span",
            { class: "rel-path-fork" },
            path.middles.map((node, index) => [index ? railArrow(el, "+", ", or") : null, button(node)]),
            path.moreMiddles ? el("span", { class: "rel-path-extra" }, `+${path.moreMiddles}`) : null,
          ),
          railArrow(el, "⇒", "to"),
          button(path.target),
        ]
      : path.chain.map((node, index) => [railArrow(el, "→", index ? "to" : "through"), button(node)]);
  return el(
    "li",
    { class: active ? "rel-path is-active" : "rel-path", "data-shape": path.shape },
    el("span", { class: "rel-path-track" }, track),
    el("span", { class: "v2-tag rel-path-tag" }, pathTag(path)),
  );
}

function moveBetweenCards(grid: HTMLElement, event: KeyboardEvent) {
  const target = grid.ownerDocument.activeElement;
  if (!target?.matches(".rel-card")) return;
  const side = target.closest(".rel-lens-side");
  let next: HTMLButtonElement | null | undefined;
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    next = side
      ? grid.querySelector<HTMLButtonElement>(".rel-lens-focus")
      : grid.querySelector<HTMLButtonElement>(`[data-side="${event.key === "ArrowLeft" ? "in" : "out"}"] .rel-node`);
  } else if (side && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
    const cards = [...side.querySelectorAll<HTMLButtonElement>(".rel-node")];
    const index = target instanceof HTMLButtonElement ? cards.indexOf(target) : -1;
    next = cards[index + (event.key === "ArrowDown" ? 1 : -1)];
  }
  if (next && next !== target) {
    next.focus();
    event.preventDefault();
  }
}

export function renderLens(
  dom: Dom,
  {
    lens,
    deals,
    paths,
    trail,
    focus,
    expanded,
    nodeMeta,
    ownerName,
  }: {
    lens: Lens;
    deals: number;
    paths: WarmPath[];
    trail: LensNode[];
    focus: string | null;
    expanded: Record<Side, boolean>;
    nodeMeta: CardMeta;
    ownerName: OwnerName;
  },
) {
  const { el, svg } = dom;
  const { centre, inbound, outbound, offers } = lens;
  const previous = trail.at(-2)?.id;
  const focusCard = recordCard(
    dom,
    centre,
    nodeMeta,
    "rel-card rel-lens-focus",
    deals ? el("span", { class: "rel-card-stat" }, `${deals} open ${deals === 1 ? "deal" : "deals"}`) : null,
    offers
      ? el("span", { class: "rel-card-stat" }, `${offers} ${offers === 1 ? "introduction" : "introductions"} on offer`)
      : null,
    centre.owner ? el("span", { class: "rel-card-owner" }, `Owner · ${ownerName(centre.owner)}`) : null,
  );
  const grid = el(
    "div",
    { class: "rel-lens-grid", "data-previous": previous },
    lensSide(dom, "in", inbound, expanded.in, nodeMeta),
    el(
      "div",
      { class: "rel-lens-centre" },
      el("h3", { class: "sr-only" }, "Focused record"),
      el("div", { class: "rel-lens-anchor" }, focusCard),
    ),
    lensSide(dom, "out", outbound, expanded.out, nodeMeta),
    svg("svg", { class: "rel-lens-wires", "aria-hidden": "true" }),
  );
  grid.onkeydown = (event) => moveBetweenCards(grid, event);
  return el(
    "div",
    { class: "rel-lens", "data-view": "lens" },
    trail.length > 1
      ? el(
          "nav",
          { class: "rel-trail", "aria-label": "Trail" },
          el(
            "ol",
            { role: "list" },
            trail.map(({ id, name }, index) => [
              index ? el("li", { "aria-hidden": "true" }, "→") : null,
              el(
                "li",
                null,
                el(
                  "button",
                  {
                    class: "rel-crumb",
                    type: "button",
                    "data-crumb": id,
                    "aria-current": id === centre.id ? "location" : null,
                  },
                  el("span", { class: "rel-crumb-name" }, name),
                ),
              ),
            ]),
          ),
        )
      : null,
    grid,
    el(
      "section",
      { class: "rel-paths", "aria-labelledby": "lensPaths" },
      el("h3", { id: "lensPaths" }, "Warm paths"),
      paths.length
        ? el(
            "ol",
            { role: "list" },
            paths.map((path) => renderPath(dom, path, focus === centre.id && path.target.id === previous)),
          )
        : el("p", { class: "rel-path-empty" }, "No warm paths beyond direct connections"),
    ),
  );
}

function renderSeat(
  dom: Dom,
  node: LensNode,
  nodeMeta: CardMeta,
  badges: string[],
  ties: Camp["headTies"],
  head: boolean,
  note?: string,
) {
  const { el } = dom;
  return el(
    "li",
    { class: "rel-seat" },
    recordCard(
      dom,
      node,
      nodeMeta,
      head ? "rel-node rel-card rel-card--head" : "rel-node rel-card",
      badges.length
        ? el(
            "span",
            { class: "rel-card-badges" },
            badges.map((badge) => el("span", { class: "v2-tag" }, badge)),
          )
        : null,
      note ? el("span", { class: "rel-card-note" }, note) : null,
    ),
    ties.length
      ? el(
          "ul",
          { class: "rel-ties", role: "list" },
          ties.map(({ other, label, sharedDeals }) =>
            el(
              "li",
              null,
              el(
                "button",
                { class: "rel-tie", type: "button", "data-node": other.id },
                el("span", { "aria-hidden": "true" }, "⇄ "),
                `${label} ${other.name}${sharedDeals ? ` · ${sharedDeals} ${sharedDeals === 1 ? "deal" : "deals"} together` : ""}`,
              ),
            ),
          ),
        )
      : null,
  );
}

export function renderTeams(
  dom: Dom,
  {
    camps,
    deal,
    client,
    referrer,
    nodeMeta,
    ownerName,
  }: {
    camps: Camp[];
    deal: LensNode;
    client: LensNode | null;
    referrer: LensNode | null;
    nodeMeta: CardMeta;
    ownerName: OwnerName;
  },
) {
  const { el, svg } = dom;
  const chip = (node: LensNode) =>
    el("li", null, el("button", { class: "rel-provenance-chip", type: "button", "data-node": node.id }, node.name));
  const arrow = (words: string) => el("li", null, railArrow(el, "→", words));
  return el(
    "div",
    { class: "rel-teams", "data-view": "teams" },
    el(
      "ol",
      { class: "rel-provenance", "aria-label": "How the deal came in", role: "list" },
      referrer ? chip(referrer) : null,
      referrer && client ? arrow("referred") : null,
      client ? chip(client) : null,
      deal.owner
        ? el(
            "li",
            { class: "rel-provenance-owner" },
            referrer || client
              ? [
                  el("span", { class: "rel-provenance-sep", "aria-hidden": "true" }, "· "),
                  el("span", { class: "sr-only" }, "deal owned by "),
                ]
              : null,
            `Owner ${ownerName(deal.owner)}`,
          )
        : null,
      deal.summary ? el("li", { class: "rel-provenance-phase" }, deal.summary) : null,
    ),
    el(
      "div",
      { class: "rel-camps", "data-camps": camps.length },
      camps.map(({ key, title, head, headBadge, headTies, seats }) => {
        const heading = `camp-${key}`;
        return el(
          "section",
          { class: "rel-camp", "data-camp": key, "aria-labelledby": heading },
          el(
            "h3",
            { id: heading },
            `${title} `,
            el("span", { class: "v2-count" }, seats.length + Number(Boolean(head))),
          ),
          el(
            "ul",
            { role: "list" },
            head ? renderSeat(dom, head, nodeMeta, headBadge ? [headBadge] : [], headTies, true) : null,
            seats.map(({ node, badges, note, ties }) => renderSeat(dom, node, nodeMeta, badges, ties, false, note)),
          ),
        );
      }),
      svg("svg", { class: "rel-camp-bridges", "aria-hidden": "true" }),
    ),
  );
}

type Wire = { point: Point; node: HTMLElement };

function visibleAnchor(node: HTMLElement, grid: DOMRect, edge: "left" | "right"): Wire | null {
  const scroller = node.closest("ul")?.getBoundingClientRect();
  const box = node.getBoundingClientRect();
  const y = (box.top + box.bottom) / 2;
  if (!scroller || y <= scroller.top || y >= scroller.bottom) return null;
  return { node, point: { x: box[edge] - grid.left, y: y - grid.top } };
}

/** Wires leave the focused card across its inset height, in the order of their ends, so they never pinch together. */
function spreadAnchors(edge: { x: number; top: number; bottom: number }, count: number): Point[] {
  const inset = 12;
  const span = Math.max(0, edge.bottom - edge.top - 2 * inset);
  if (count < 2 || span < 8 * (count - 1)) return fanAnchors(edge, count);
  return Array.from({ length: count }, (_, i) => ({ x: edge.x, y: edge.top + inset + (i * span) / (count - 1) }));
}

export function drawLensWires(svg: Dom["svg"], grid: HTMLElement) {
  const wires = grid.querySelector(".rel-lens-wires");
  const anchor = grid.querySelector(".rel-lens-anchor");
  const focus = anchor?.querySelector<HTMLElement>(".rel-lens-focus");
  if (!wires || !anchor || !focus) return;
  const frame = grid.getBoundingClientRect();
  const card = anchor.getBoundingClientRect();
  const centreId = focus.dataset.node;
  const previous = grid.dataset.previous;
  wires.replaceChildren(
    ...[true, false].flatMap((inbound) => {
      const side = inbound ? "in" : "out";
      const ends = [...grid.querySelectorAll<HTMLElement>(`[data-side="${side}"] .rel-node`)]
        .map((node) => visibleAnchor(node, frame, inbound ? "right" : "left"))
        .filter((wire) => wire !== null);
      const anchors = spreadAnchors(
        {
          x: (inbound ? card.left : card.right) - frame.left,
          top: card.top - frame.top,
          bottom: card.bottom - frame.top,
        },
        ends.length,
      );
      return ends.flatMap((wire, index) => {
        const anchor = anchors[index];
        if (!anchor) return [];
        const id = wire.node.dataset.node;
        const active = id === previous;
        const directed = wire.node.dataset.directed === "true";
        const end = inbound ? anchor : wire.point;
        const marker = directed ? end : { x: end.x - 2.5, y: end.y };
        return [
          svg("path", {
            d: wirePath(anchor, wire.point),
            class: active ? "rel-edge is-active" : "rel-edge",
            "data-edge": wire.node.dataset.wire ?? "connection",
            "data-edge-from": inbound ? id : centreId,
            "data-edge-to": inbound ? centreId : id,
          }),
          svg("path", {
            d: edgeEnd(marker, directed),
            class: active ? "rel-edge-end is-active" : "rel-edge-end",
            "data-edge-end": directed ? "arrow" : "dot",
          }),
        ];
      });
    }),
  );
}

export function drawCampBridges(svg: Dom["svg"], grid: HTMLElement) {
  const bridges = grid.querySelector(".rel-camp-bridges");
  if (!bridges) return;
  bridges.replaceChildren();
  const selected = grid.querySelector<HTMLElement>(".rel-card.is-selected");
  const camps = [...grid.querySelectorAll(".rel-camp")];
  const source = camps.findIndex((camp) => camp.contains(selected));
  if (!selected || source === -1) return;
  const frame = grid.getBoundingClientRect();
  const from = selected.dataset.node;
  const ties = new Set(
    [...(selected.closest(".rel-seat")?.querySelectorAll<HTMLElement>(".rel-tie") ?? [])].map(
      (tie) => tie.dataset.node,
    ),
  );
  for (const offset of [-1, 1]) {
    const anchor = visibleAnchor(selected, frame, offset < 0 ? "left" : "right");
    if (!anchor) continue;
    const ends = [...(camps[source + offset]?.querySelectorAll<HTMLElement>(".rel-card") ?? [])]
      .filter((node) => ties.has(node.dataset.node))
      .map((node) => visibleAnchor(node, frame, offset < 0 ? "right" : "left"))
      .filter((wire) => wire !== null);
    const paths = fanPaths(
      anchor.point,
      ends.map(({ point }) => point),
    );
    bridges.append(
      ...paths.map((d, index) =>
        svg("path", {
          d,
          class: "rel-edge is-active",
          "data-edge": "connection",
          "data-edge-from": from,
          "data-edge-to": ends[index]?.node.dataset.node,
        }),
      ),
    );
  }
}

export function playPivot(grid: HTMLElement, before: DOMRect) {
  const document = grid.ownerDocument;
  const window = document.defaultView;
  if (
    !window ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
    document.documentElement.dataset.motion === "reduced"
  )
    return;
  const focus = grid.querySelector<HTMLElement>(".rel-lens-focus");
  if (!focus) return;
  const after = focus.getBoundingClientRect();
  if (!before.width || !after.width) return;
  const style = window.getComputedStyle(focus);
  const length = style.getPropertyValue("--duration-panel").trim();
  const duration = parseFloat(length) * (length.endsWith("ms") ? 1 : 1000);
  const timing = { duration, easing: style.getPropertyValue("--ease-move").trim() };
  const limit = 24; // Half the gutter keeps the card clear of each side column.
  const settle = (delta: number) => Math.max(-limit, Math.min(limit, delta));
  focus.animate?.(
    [
      { transform: `translate(${settle(before.left - after.left)}px, ${settle(before.top - after.top)}px)` },
      { transform: "none" },
    ],
    timing,
  );
  for (const side of grid.querySelectorAll(".rel-lens-side"))
    side.animate?.([{ opacity: 0.4 }, { opacity: 1 }], timing);
  grid.querySelector(".rel-lens-wires")?.animate?.(
    [
      { opacity: 0, offset: 0 },
      { opacity: 0, offset: 0.64 },
      { opacity: 1, offset: 1 },
    ],
    timing,
  );
}
