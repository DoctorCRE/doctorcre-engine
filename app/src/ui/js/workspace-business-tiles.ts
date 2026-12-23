import { type Child, type dom, revealHorizontalChild, sameChildren } from "../dom.ts";
import { updatedLabel } from "./auto-refresh.ts";
import { BUSINESS_TIME_ZONE } from "./business-date.ts";
import {
  CLIENT_STAGE_WORDS,
  CLIENT_TILE_LABEL,
  type ClientTileCard,
  chosenRelationships,
  clientTile,
  clientTiles,
  DATASET_LABEL,
  DATASET_SINGULAR,
  defaultQuery,
  holdsWholeList,
  RELATIONSHIP_WORDS,
  relationshipCounts,
  showsTiles,
  splitClientTiles,
  type ViewQuery,
  vendorRelationship,
  vendorsInSeveralCategories,
  vendorTileMix,
  vendorTiles,
  viewHref,
} from "./workspace-business-model.ts";
import { inVendorMarket, relationshipShape } from "./workspace-business-table.ts";

type RenderDom = Pick<ReturnType<typeof dom>, "el" | "fragment"> & { document: Document };
type TileDom = RenderDom & Pick<ReturnType<typeof dom>, "svg">;
type VendorTile = ReturnType<typeof vendorTiles>[number];
type TileCounts = Parameters<typeof vendorTiles>[0] | Parameters<typeof clientTiles>[0];
type RecentClient = Parameters<typeof clientTile>[0] & {
  id: string;
  name: string;
  city?: string | null;
  state?: string | null;
  recorded_status_label?: string | null;
};
type TilesContext = TileDom & {
  dom: {
    vendorTiles: HTMLElement;
    vendorScope: HTMLElement;
    listRegion: HTMLElement;
    summary: HTMLElement;
    observedAt: HTMLElement;
  };
  view: { tiles: { status: string; at?: string; base?: { rows: readonly RecentClient[] } | null } };
};
type TileActions = {
  readCounts: () => TileCounts | null;
  prepareList: () => void;
  reloadButton: () => HTMLButtonElement;
  focusWithoutScrolling: (element: Element | null) => void;
};
type VendorRow = Record<string, unknown> & Parameters<typeof inVendorMarket>[0];
type ScopeContext = RenderDom & {
  icon: (name: "left") => SVGElement;
  dom: { vendorScope: HTMLElement };
  view: {
    signedOut: boolean;
    list: { status: string; payload: { page_count: number; total: number; rows: readonly VendorRow[] } | null };
  };
};
type ScopeActions = {
  readCategories: () => readonly { slug: string; label: string }[];
  focusWithoutScrolling: (element: Element | null) => void;
};

export function tilesPlace(query: ViewQuery) {
  return {
    ...defaultQuery(query.dataset),
    scope: query.scope,
    owner: query.owner,
    group: query.group,
  };
}
const stageOrder = Object.keys(RELATIONSHIP_WORDS);
const clientStages = Object.keys(CLIENT_STAGE_WORDS);
const clientStagePlurals: Record<string, string> = {
  open_deal: "Open deals",
  past_client: "Past clients",
  no_deal_yet: "No deal yet",
};

// A client stage's mark, drawn like a vendor's relationship mark so each word matches its strip segment by shape too.
const CLIENT_STAGE_MARKS: Record<string, (svg: TileDom["svg"]) => SVGElement> = {
  open_deal: (svg) => svg("circle", { cx: 6, cy: 6, r: 5.4, fill: "currentColor" }),
  past_client: (svg) => svg("rect", { x: 1.2, y: 1.2, width: 9.6, height: 9.6, rx: 1.6, fill: "currentColor" }),
  no_deal_yet: (svg) =>
    svg("circle", {
      cx: 6,
      cy: 6,
      r: 4.7,
      fill: "currentColor",
      "fill-opacity": 0.18,
      stroke: "currentColor",
      "stroke-width": 1.6,
      "stroke-dasharray": "2.2 2.2",
    }),
};
function clientStageShape({ svg }: TileDom, key: string) {
  const mark = CLIENT_STAGE_MARKS[key];
  if (!mark) throw new TypeError(`Missing client stage ${key}`);
  return svg("svg", { class: "rel-shape", viewBox: "0 0 12 12", "aria-hidden": "true" }, mark(svg));
}

/** A tile's mix: a proportional strip for the eye, then each part's shape and count in words. */
function tileMixHtml(workspace: TileDom, tile: VendorTile | ClientTileCard) {
  const { el } = workspace;
  const vendors = "relationship" in tile;
  const counts = "relationship" in tile ? tile.relationship : tile.mix;
  const parts = (vendors ? stageOrder : clientStages).filter((key) => Number(counts[key]) > 0);
  const kind = vendors ? "data-relationship" : "data-client-stage";
  const strip = el(
    "span",
    { class: "vendor-tile-strip", "aria-hidden": "true" },
    parts.map((key) => el("span", { [kind]: key, "data-share": counts[key] })),
  );
  if ("relationship" in tile) {
    const { pipeline, held } = vendorTileMix(tile.relationship);
    const entry = ({ key, n }: { key: string; n: number }) =>
      el(
        "li",
        { "data-relationship": key, "data-empty": n === 0 ? "" : null },
        relationshipShape(workspace, key),
        el("span", { class: "vendor-tile-n" }, n),
        " ",
        RELATIONSHIP_WORDS[key],
      );
    return [
      strip,
      el("ul", { class: "vendor-tile-mix", "aria-label": "By stage" }, tile.count > 0 ? pipeline.map(entry) : []),
      held.length
        ? el("ul", { class: "vendor-tile-held", "aria-label": "Not rated, parked or avoided" }, held.map(entry))
        : null,
    ];
  }
  const stageWords: Record<string, string> = CLIENT_STAGE_WORDS;
  return [
    strip,
    el(
      "ul",
      { class: "vendor-tile-mix", "aria-label": "By stage" },
      parts.map((key) =>
        el(
          "li",
          { [kind]: key },
          clientStageShape(workspace, key),
          el("span", { class: "vendor-tile-n" }, counts[key]),
          " ",
          (counts[key] === 1 ? stageWords : clientStagePlurals)[key],
        ),
      ),
    ),
  ];
}

function recentClients({ el }: TileDom, query: ViewQuery, rows: readonly RecentClient[]) {
  return el(
    "section",
    { class: "recent-clients", "aria-labelledby": "recentClientsTitle" },
    el("h2", { id: "recentClientsTitle" }, "Recently updated clients"),
    rows.slice(0, 8).map((row) => {
      const category = CLIENT_TILE_LABEL[String(clientTile(row))] ?? row.vertical;
      const location = [row.city, row.state].filter(Boolean).join(", ");
      return el(
        "a",
        { href: viewHref(query, row.id) },
        el("span", { class: "row-name" }, row.name),
        el("span", null, [category, location, row.recorded_status_label].filter(Boolean).join(" · ")),
      );
    }),
  );
}

function renderUnreadTiles({ dom, el, fragment, view }: TilesContext, reloadButton: TileActions["reloadButton"]) {
  const failed = view.tiles.status === "error";
  dom.summary.textContent = failed ? "Nothing loaded" : "Checking…";
  dom.observedAt.textContent = "";
  const content = failed
    ? el(
        "div",
        { class: "record-empty", role: "alert" },
        el("p", { class: "empty-title" }, "This did not load"),
        reloadButton(),
      )
    : el(
        "ul",
        { class: "vendor-tile-grid", "aria-busy": "true" },
        Array.from({ length: 6 }, () =>
          el(
            "li",
            { class: "vendor-tile vendor-tile-skeleton" },
            el("span", { class: "skeleton-line" }),
            el("span", { class: "skeleton-line short" }),
          ),
        ),
      );
  dom.vendorTiles.replaceChildren(fragment(content));
}

export function renderTiles(
  workspace: TilesContext,
  query: ViewQuery,
  { readCounts, prepareList, reloadButton, focusWithoutScrolling }: TileActions,
) {
  const { document, dom, el, fragment, view } = workspace;
  const { dataset } = query;
  const vendors = dataset === "vendors";
  const summary = readCounts();
  dom.vendorTiles.setAttribute("aria-label", vendors ? "Vendor categories" : "Client categories");
  dom.vendorScope.hidden = true;
  dom.listRegion.setAttribute("aria-busy", "false");
  prepareList();
  if (!summary) return renderUnreadTiles(workspace, reloadButton);
  const tiles: (VendorTile | ClientTileCard)[] = "categories" in summary ? vendorTiles(summary) : clientTiles(summary);
  const first = tiles[0];
  if (!first) throw new TypeError("Missing first tile");
  const all = first.count;
  dom.summary.textContent = `${all} ${(all === 1 ? DATASET_SINGULAR : DATASET_LABEL)[dataset].toLowerCase()}`;
  dom.observedAt.textContent = view.tiles.at ? updatedLabel(view.tiles.at, BUSINESS_TIME_ZONE) : "";
  const focused = document.activeElement?.closest<HTMLElement>("#vendorTiles [data-tile]")?.dataset.tile;
  const tileItem = (tile: VendorTile | ClientTileCard) =>
    el(
      "li",
      null,
      el(
        "a",
        { class: "vendor-tile", href: viewHref({ ...tilesPlace(query), ...tile.place }), "data-tile": tile.key },
        el(
          "span",
          { class: "vendor-tile-head" },
          el("h2", { class: "vendor-tile-name" }, tile.label),
          el("span", { class: "vendor-tile-count" }, tile.count),
        ),
        tileMixHtml(workspace, tile),
      ),
    );
  const { populated, empty } = vendors ? { populated: tiles, empty: [] } : splitClientTiles(tiles);
  const content = fragment(el("ul", { class: "vendor-tile-grid" }, populated.map(tileItem)));
  if (empty.length) {
    content.append(el("ul", { class: "client-tiles-empty", "aria-label": "Empty categories" }, empty.map(tileItem)));
  }
  if (!vendors) {
    const { base } = view.tiles;
    if (!base) throw new TypeError("Missing tile base");
    if (base.rows.length) content.append(recentClients(workspace, query, base.rows));
  }
  if (vendors && "categories" in summary && vendorsInSeveralCategories(summary)) {
    content.append(el("p", { class: "vendor-tiles-note" }, "Some vendors are in more than one category."));
  }
  if (sameChildren(dom.vendorTiles, content)) return;
  dom.vendorTiles.replaceChildren(content);
  for (const share of dom.vendorTiles.querySelectorAll<HTMLElement>("[data-share]"))
    share.style.setProperty("--share", share.dataset.share ?? null);
  if (focused) focusWithoutScrolling(dom.vendorTiles.querySelector(`[data-tile="${CSS.escape(focused)}"]`));
}

/** The open list's name: its category or tile, No category, or the whole directory. */
function scopeTitle(
  { dataset, category, no_category, tile }: ViewQuery,
  readCategories: ScopeActions["readCategories"],
) {
  if (dataset === "clients") return CLIENT_TILE_LABEL[String(tile)] ?? "All clients";
  if (no_category) return "No category";
  if (!category) return "All vendors";
  return readCategories().find(({ slug }) => slug === category)?.label ?? "Category";
}

/** The tile the open list came from, for focus on the way back. */
export const scopeTile = ({ dataset, category, no_category, tile }: ViewQuery) =>
  (dataset === "clients" ? tile : category || (no_category && "no_category")) || "all";

/** The open list's vendors before any stage is chosen, once every vendor in it is read. */
function scopeRows({ list }: ScopeContext["view"], market: string | undefined) {
  const payload = ["ready", "refreshing"].includes(list.status) ? list.payload : null;
  return payload && holdsWholeList(payload) ? payload.rows.filter((row) => inVendorMarket(row, market)) : null;
}

function stageChip(
  workspace: RenderDom,
  key: string,
  label: Child,
  on: boolean,
  count: number | null | undefined = null,
) {
  const { el } = workspace;
  return el(
    "button",
    {
      type: "button",
      class: "stage-chip",
      "data-stage": key,
      "aria-pressed": String(on),
      ...(key && { "data-relationship": key }),
    },
    key ? relationshipShape(workspace, key) : "",
    label,
    count === null ? "" : el("span", { class: "v2-count" }, count),
  );
}

function stageChipsHtml(workspace: RenderDom, rows: readonly VendorRow[], chosen: string[]) {
  const { el } = workspace;
  const counts = relationshipCounts(rows);
  return el(
    "div",
    { class: "stage-chips", role: "group", "aria-label": "Stages" },
    stageChip(workspace, "", "All stages", !chosen.length),
    stageOrder
      .filter((key) => Number(counts[key]) > 0 || chosen.includes(key))
      .map((key) => stageChip(workspace, key, RELATIONSHIP_WORDS[key], chosen.includes(key), counts[key])),
  );
}

/** Where focus was in the scope bar, so a redraw can put it back. */
function scopeFocus(workspace: ScopeContext) {
  const { document, dom } = workspace;
  const active = dom.vendorScope.contains(document.activeElement) ? document.activeElement : null;
  if (!active) return null;
  const stage = active.getAttribute("data-stage");
  if (stage !== null) return `[data-stage="${CSS.escape(stage)}"]`;
  return active.matches("[data-tiles-back]") ? "[data-tiles-back]" : "#vendorScopeTitle";
}

/** A client list's count, once its answer is on screen. */
function clientScopeCount(workspace: ScopeContext) {
  const { el, view } = workspace;
  const payload = ["ready", "refreshing"].includes(view.list.status) ? view.list.payload : null;
  return payload ? el("span", { class: "v2-count" }, payload.total) : "";
}

/** Keep the stage chip bar's scroll position across DOM replacement and reveal the active chip when selection changes. */
function syncStageChipScroll(
  scope: HTMLElement,
  bar: HTMLElement | null,
  unchanged: boolean,
  prevScroll: number,
  focus: string | null,
) {
  if (!bar || unchanged) return;
  bar.scrollLeft = prevScroll;
  const focusTarget = focus ? scope.querySelector<HTMLElement>(focus) : null;
  const activeChip =
    focusTarget?.closest(".stage-chips") === bar
      ? focusTarget
      : bar.querySelector<HTMLElement>('.stage-chip[aria-pressed="true"]');
  if (activeChip) revealHorizontalChild(bar, activeChip, 8);
}

/** The open list's scope: back to the tiles, its name and count, and a vendor list's stage chips once every vendor in it is read. */
export function renderScope(
  workspace: ScopeContext,
  query: ViewQuery,
  { readCategories, focusWithoutScrolling }: ScopeActions,
) {
  const { dom, el, fragment, icon, view } = workspace;
  const vendors = query.dataset === "vendors";
  const show = !showsTiles(query) && !view.signedOut && (vendors || !query.tab);
  dom.vendorScope.hidden = !show;
  if (!show) return;
  const rows = vendors ? scopeRows(view, query.market) : null;
  const chosen = chosenRelationships(query);
  const shown = rows?.filter((row) => !chosen.length || chosen.includes(vendorRelationship(row).key)).length;
  const focus = scopeFocus(workspace);
  const count = vendors ? (rows ? el("span", { class: "v2-count" }, shown) : "") : clientScopeCount(workspace);
  const content = fragment([
    el(
      "div",
      { class: "vendor-scope-head" },
      el(
        "a",
        {
          class: "v2-btn v2-btn--quiet vendor-scope-back",
          href: viewHref(tilesPlace(query)),
          "data-tiles-back": "",
        },
        icon("left"),
        "Categories",
      ),
      el(
        "h2",
        { class: "vendor-scope-title", id: "vendorScopeTitle", tabindex: "-1" },
        scopeTitle(query, readCategories),
        count,
      ),
    ),
    rows ? stageChipsHtml(workspace, rows, chosen) : "",
  ]);
  const prevScroll = dom.vendorScope.querySelector(".stage-chips")?.scrollLeft ?? 0;
  const unchanged = sameChildren(dom.vendorScope, content);
  if (!unchanged) dom.vendorScope.replaceChildren(content);
  syncStageChipScroll(
    dom.vendorScope,
    dom.vendorScope.querySelector<HTMLElement>(".stage-chips"),
    unchanged,
    prevScroll,
    focus,
  );
  if (!unchanged && focus)
    focusWithoutScrolling(dom.vendorScope.querySelector(focus) ?? dom.vendorScope.querySelector("#vendorScopeTitle"));
}
