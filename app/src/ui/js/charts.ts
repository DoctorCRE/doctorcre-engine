import { BIVARIATE_GRID } from "../bivariate-palette.ts";
import { mountAutoRefresh, updatedLabel } from "./auto-refresh.ts";
// V5-UX-B06 — Commercial charts and linked drilldown: DOM wiring only.
//
// Every decision this file paints is made in ./charts-model.ts. Nothing here
// sorts, ranks, counts, or invents a field:
//
//   1. One board read supplies the page; refresh takes a new snapshot.
//   2. The drilldown filters the rows already in hand. Choosing a slice issues
//      no read at all, so a filtered total is a subset of the total it came
//      out of, always.
//   3. Every bar is `aria-hidden` paint drawn beside a real <table> whose rows
//      are the focusable, tappable targets. The table IS the surface.
//   4. A response only paints if no newer read has been started since it left.
//   5. Reduced motion is honoured by drawing the bars at their final width with
//      no transition at all, not by shortening one.
import {
  accountRows,
  type BucketRow,
  barShare,
  bucketRows,
  CHARTS_STATE_COPY,
  type ChartBoardPayload,
  type ChartDealRow,
  type ChartsState,
  type ChartsViewStorage,
  chartsAddress,
  chartsPhase,
  classifyBoardFailure,
  dealsDestination,
  dimensionById,
  filterDeals,
  marketAttentionMatrix,
  NEVER_REVIEWED,
  NO_FORECAST_SENTENCE,
  NO_VALUE_KEY,
  nextDateCoverage,
  ONE_READ_SENTENCE,
  ownerRows,
  parseChartsAddress,
  phaseRows,
  readChartsView,
  rowTotal,
  SNAPSHOT_SENTENCE,
  selectionLabel,
  touchCoverage,
  validBoardPayload,
  waitingSummary,
  writeChartsView,
} from "./charts-model.ts";
import { createCurrentRead } from "./current-read.ts";
import { domChildren as childNodes, type DomChild, domElements } from "./navigation.ts";
import { formatClock, formatDueStamp } from "./visual-system.ts";

const { el, svg } = domElements();
const $ = (id: string) => document.getElementById(id);
// A node's own window classes, so a test document narrows its nodes too.
const htmlElement = (node: Element | null | undefined) => {
  const win = node?.ownerDocument.defaultView;
  return win && node instanceof win.HTMLElement ? node : null;
};
const openDetails = (node: Element | null) => {
  const win = node?.ownerDocument.defaultView;
  return Boolean(win && node instanceof win.HTMLDetailsElement && node.open);
};

export type ChartsClient = { getBoard(args: { workspace: "all"; signal: AbortSignal }): Promise<unknown> };
type ChartsView = {
  status: string;
  payload: unknown;
  readAt: string | null;
  group: string | null;
  pick: string | null;
  ownerOpen: boolean;
  openAccounts: Set<string>;
};

/** One place holds what the Charts tab believes; nothing else keeps a copy. */
const view: ChartsView = {
  status: "loading",
  payload: null,
  readAt: null,
  group: null,
  pick: null,
  ownerOpen: false,
  openAccounts: new Set(),
};

let client: ChartsClient | null = null;
let storage: ChartsViewStorage | null = null;
const boardReads = createCurrentRead();

/* -------------------------------------------------------------------- painting */

/**
 * A chart: one <table> of real rows, one decorative bar per row. The row is
 * the control — a button inside the first cell, so it is reachable by Tab, by
 * Enter and by a 44 px tap, in that one place.
 */
type ChartCardOptions = {
  id: string;
  title: string;
  rows: readonly BucketRow[];
  note?: string;
  group?: string | null;
  after?: DomChild;
};
function chartCard({ id, title, rows, note = "", group = null, after = "" }: ChartCardOptions) {
  const total = rowTotal(rows);
  const body = rows.map((row) => {
    const share = barShare(row, rows);
    const selected = group && view.group === group && view.pick === row.key;
    const pick = group
      ? el(
          "button",
          {
            class: "chart-pick",
            type: "button",
            "data-group": group ?? "",
            "data-pick": row.key ?? "",
            "data-focus-key": pickFocusKey(group, row.key),
            "aria-pressed": selected,
          },
          String(row.label ?? ""),
        )
      : el("span", null, String(row.label ?? ""));
    return el(
      "tr",
      { "data-missing": row.missing ? "true" : null, "data-selected": selected ? "true" : null },
      "\n      ",
      el("th", { scope: "row" }, pick),
      "\n      ",
      el("td", { class: "chart-count" }, String(row.count)),
      "\n      ",
      el(
        "td",
        { class: "chart-bar-cell" },
        el("span", { class: "chart-bar", "aria-hidden": "true", "data-share": share }),
      ),
      "\n    ",
    );
  });
  return el(
    "section",
    { class: "chart-card", id: id ?? "", "aria-labelledby": `${id ?? ""}Title` },
    "\n    ",
    tileHead(id, title, `${total} records`),
    "\n    ",
    el(
      "table",
      { class: "chart-table" },
      "\n      ",
      el("caption", { class: "sr-only" }, String(title ?? ""), " — ", String(total), " records"),
      "\n      ",
      el(
        "thead",
        null,
        el(
          "tr",
          null,
          el("th", { scope: "col" }, String((dimensionById(group)?.label || "Row") ?? "")),
          el("th", { scope: "col" }, "Records"),
          el("th", { scope: "col", class: "chart-bar-head" }, el("span", { class: "sr-only" }, "Share")),
        ),
      ),
      "\n      ",
      el("tbody", null, body),
      "\n    ",
    ),
    "\n    ",
    note ? el("p", { class: "caption" }, String(note ?? "")) : "",
    after,
    "\n  ",
  );
}

function marketAttentionCard(deals: readonly Record<string, unknown>[]) {
  const { rows, cells } = marketAttentionMatrix(deals);
  return el(
    "section",
    { class: "chart-card", id: "chartMarket", "aria-labelledby": "chartMarketTitle" },
    "\n    ",
    tileHead("chartMarket", "Market × Attention", `${rows.length} markets`),
    "\n    ",
    el(
      "div",
      { class: "market-attention" },
      "\n      ",
      el(
        "div",
        { class: "market-attention-legend" },
        "\n        ",
        el("span", { class: "market-attention-y" }, "↑ Attention"),
        "\n        ",
        el(
          "ul",
          {
            class: "market-attention-grid",
            role: "list",
            "aria-label": "Deals per cell by market volume and attention share",
          },
          "\n          ",
          BIVARIATE_GRID.map((code) => {
            const count = cells[code]?.count;
            return el(
              "li",
              { "data-biv": code },
              el("span", { class: "market-attention-code" }, code.toUpperCase()),
              count || "",
            );
          }),
          "\n        ",
        ),
        "\n        ",
        el("span", { class: "market-attention-x" }, "More deals →"),
        "\n      ",
      ),
      "\n      ",
      el(
        "div",
        { class: "market-attention-markets" },
        "\n        ",
        rows.map(({ key, label, count, attentionCount, cell }) =>
          el(
            "button",
            {
              class: "market-attention-pick",
              type: "button",
              "data-biv": cell.code,
              "data-group": "market",
              "data-pick": key ?? "",
              "data-focus-key": pickFocusKey("market", key),
              "aria-pressed": view.group === "market" && view.pick === key,
            },
            "\n          ",
            el("span", { class: "market-attention-code" }, cell.label),
            "\n          ",
            el("span", null, String(label ?? "")),
            "\n          ",
            el("strong", { "aria-hidden": "true" }, count),
            el("span", { class: "sr-only" }, count, " deals, ", attentionCount, " need attention"),
            "\n        ",
          ),
        ),
        "\n      ",
      ),
      "\n    ",
    ),
    "\n  ",
  );
}

function accountsCard(accounts: ReturnType<typeof accountRows>) {
  if (accounts.length === 0) {
    return el(
      "section",
      { class: "chart-card", id: "chartAccounts", "aria-labelledby": "chartAccountsTitle" },
      "\n      ",
      tileHead("chartAccounts", "Accounts"),
      "\n      ",
      el("div", { class: "state-block", "data-state": "empty" }, el("h3", null, "No national accounts on this board")),
      "\n    ",
    );
  }
  const rows = accounts.map((account) =>
    el(
      "tr",
      null,
      "\n    ",
      el("th", { scope: "row" }, String(account.name ?? "")),
      "\n    ",
      account.counts.map((count) =>
        el("td", { class: "chart-count", "data-unknown": count.known ? null : "true" }, String(count.text ?? "")),
      ),
      "\n    ",
      el("td", null, String((formatDueStamp(account.review, formatClock(account.review)) || account.review) ?? "")),
      "\n    ",
      el(
        "td",
        null,
        account.ref
          ? el(
              "details",
              {
                class: "chart-details",
                "data-account": account.ref ?? "",
                open: view.openAccounts.has(account.ref) ? "" : null,
              },
              el(
                "summary",
                { "data-focus-key": `account:${account.ref}` },
                "Details",
                el("span", { class: "sr-only" }, " for ", String(account.name ?? "")),
              ),
              el("dl", null, el("dt", null, "Account reference"), el("dd", null, String(account.ref ?? ""))),
            )
          : "—",
      ),
      "\n  ",
    ),
  );
  return el(
    "section",
    { class: "chart-card", id: "chartAccounts", "aria-labelledby": "chartAccountsTitle" },
    "\n    ",
    tileHead("chartAccounts", "Accounts", `${accounts.length} ${accounts.length === 1 ? "account" : "accounts"}`),
    "\n    ",
    el(
      "div",
      { class: "chart-scroll" },
      el(
        "table",
        { class: "chart-table" },
        "\n      ",
        el(
          "thead",
          null,
          el(
            "tr",
            null,
            el("th", { scope: "col" }, "Account"),
            el("th", { scope: "col" }, "Open"),
            el("th", { scope: "col" }, "Flagged"),
            el("th", { scope: "col" }, "Overdue"),
            el("th", { scope: "col" }, "Stale"),
            el("th", { scope: "col" }, "Parked"),
            el("th", { scope: "col" }, "Last review"),
            el("th", { scope: "col" }, "Details"),
          ),
        ),
        "\n      ",
        el("tbody", null, rows),
        "\n    ",
      ),
    ),
    "\n  ",
  );
}

function ownerCard(deals: readonly Record<string, unknown>[]) {
  const rows = ownerRows(deals);
  return el(
    "section",
    { class: "chart-card", id: "chartOwners", "aria-labelledby": "chartOwnersTitle" },
    "\n    ",
    tileHead("chartOwners", "Owner split"),
    "\n    ",
    el(
      "details",
      { id: "ownerDisclosure", open: view.ownerOpen ? "" : null },
      "\n      ",
      el("summary", { "data-focus-key": "owner-disclosure" }, "Show the owner split"),
      "\n      ",
      el(
        "table",
        { class: "chart-table" },
        "\n        ",
        el("thead", null, el("tr", null, el("th", { scope: "col" }, "Owner"), el("th", { scope: "col" }, "Records"))),
        "\n        ",
        el(
          "tbody",
          null,
          rows.map((row) =>
            el(
              "tr",
              { "data-missing": row.missing ? "true" : null },
              el(
                "th",
                { scope: "row" },
                el(
                  "button",
                  {
                    class: "chart-pick",
                    type: "button",
                    "data-group": "owner",
                    "data-pick": row.key ?? "",
                    "data-focus-key": pickFocusKey("owner", row.key),
                    "aria-pressed": view.group === "owner" && view.pick === row.key,
                  },
                  String(row.label ?? ""),
                ),
              ),
              el("td", { class: "chart-count" }, String(row.count)),
            ),
          ),
        ),
        "\n      ",
      ),
      "\n    ",
    ),
    "\n  ",
  );
}

/** Each parked record on its own line, with the reason it is parked, rather than one run-on sentence. */
function parkedRows(parked: ReturnType<typeof waitingSummary>["parked"]) {
  if (parked.length === 0) return "";
  return [
    el(
      "h3",
      { class: "chart-subhead", id: "chartParkedTitle" },
      "Parked ",
      el("span", { class: "chart-total" }, String(parked.length)),
    ),
    "\n    ",
    el(
      "ul",
      { class: "chart-parked", "aria-labelledby": "chartParkedTitle" },
      parked.map((row) =>
        el(
          "li",
          null,
          el("span", null, String(row.name ?? "")),
          el("span", { class: "caption" }, String(row.reason ?? "")),
        ),
      ),
    ),
  ];
}

function selectionCard(deals: readonly unknown[], all: readonly unknown[]) {
  const label = selectionLabel(view.group, view.pick);
  if (!label) {
    return el(
      "p",
      { class: "caption", id: "chartsSelection" },
      "No slice chosen. All ",
      String(all.length),
      " records on the board are counted below.",
    );
  }
  const destination = dealsDestination(view.group, view.pick);
  return el(
    "div",
    { class: "chip-bar", id: "chartsSelection" },
    "\n    ",
    el("span", { class: "chip-label" }, String(label ?? "")),
    "\n    ",
    el(
      "span",
      { class: "chip-list" },
      el("span", { class: "chip" }, String(deals.length), " of ", String(all.length), " records"),
      "\n    ",
      el("button", { class: "chip", type: "button", id: "chartsClear", "data-focus-key": "clear" }, "Clear this slice"),
      "\n    ",
      el(
        "a",
        { class: "chip", href: destination.href ?? "", "data-focus-key": "deals" },
        String(destination.label ?? ""),
      ),
    ),
    "\n  ",
  );
}

function renderState(phase: ChartsState) {
  const block = $("chartsState");
  if (!block) return;
  const copy = CHARTS_STATE_COPY[phase] || CHARTS_STATE_COPY.loading;
  const shows = phase !== "ready";
  block.hidden = !shows;
  block.setAttribute("data-state", phase);
  block.replaceChildren(
    ...childNodes(
      shows
        ? [
            el("h3", null, String(copy.title ?? "")),
            el("p", { class: "small" }, String(copy.copy ?? "")),
            copy.retry
              ? el(
                  "button",
                  { class: "btn", type: "button", id: "chartsRetry", "aria-label": "Refresh", title: "Refresh" },
                  svg(
                    "svg",
                    { class: "app-shell-icon app-refresh-icon", viewBox: "0 0 24 24", "aria-hidden": "true" },
                    svg("path", { d: "M21 12a9 9 0 1 1-2.64-6.36L21 8" }),
                    svg("path", { d: "M21 3v5h-5" }),
                  ),
                )
              : "",
          ]
        : "",
    ),
  );
  const live = $("chartsLive");
  if (live && live.textContent !== copy.title) live.textContent = copy.title;
}

/** The focus key of a slice's row control, shared by every chart and the owner split. */
const pickFocusKey = (group: string, pick: string | null) => `pick:${group}:${pick}`;

/** A tile's heading row: the title, and the count it holds on the right. */
const tileHead = (id: string, title: string, total = "") =>
  el(
    "div",
    { class: "chart-head" },
    el("h2", { id: `${id ?? ""}Title` }, String(title ?? "")),
    total ? el("span", { class: "chart-total" }, String(total ?? "")) : "",
  );

/**
 * Every paint replaces the canvas, so what a person was doing in it is carried
 * across: the account Details they opened and the control that held focus. A
 * control that is gone (the cleared slice's chip) hands focus to `fallback`.
 */
function canvasMemory(canvas: HTMLElement | null): string | null {
  const accounts = [...(canvas?.querySelectorAll("details[data-account]") ?? [])];
  if (accounts.length)
    view.openAccounts = new Set(
      accounts.flatMap((node) => {
        const ref = openDetails(node) ? node.getAttribute("data-account") : null;
        return ref === null ? [] : [ref];
      }),
    );
  const active = document.activeElement;
  return canvas?.contains(active)
    ? (active?.closest("[data-focus-key]")?.getAttribute("data-focus-key") ?? null)
    : null;
}

function restoreFocus(canvas: HTMLElement, keys: readonly (string | null)[]) {
  const targets = [...canvas.querySelectorAll("[data-focus-key]")];
  const target = keys
    .filter(Boolean)
    .map((key) => targets.find((node) => node.getAttribute("data-focus-key") === key))
    .find(Boolean);
  htmlElement(target)?.focus({ preventScroll: true });
}

function render({ focusFallback = null }: { focusFallback?: string | null } = {}) {
  const phase = chartsPhase({ status: view.status, payload: view.payload, group: view.group, pick: view.pick });
  const board = validBoardPayload(view.payload) ? view.payload : null;
  const all = board ? board.deals : [];
  const deals = filterDeals<ChartDealRow>(all, view.group, view.pick);
  const canvas = $("chartsCanvas");
  const focused = canvasMemory(canvas);

  const readAt = $("chartsReadAt");
  if (readAt)
    readAt.textContent =
      view.status === "loading" ? "Updating…" : view.readAt ? updatedLabel(view.readAt) : "Unavailable";

  if (canvas) {
    canvas.setAttribute("aria-busy", String(phase === "loading"));
    if (phase === "loading") {
      canvas.replaceChildren(
        ...childNodes(
          el(
            "section",
            { class: "chart-card", "data-skeleton": "true", "aria-hidden": "true" },
            el("p", { class: "caption" }, "Updating…"),
          ),
        ),
      );
    } else if (phase === "empty" || phase === "refused" || phase === "unavailable" || phase === "unreadable") {
      // No chart is drawn at all. A chart of zeros here would be a claim.
      canvas.replaceChildren();
    } else if (phase === "no_match") {
      // The board answered and holds records; this SLICE holds none. The way
      // back out is offered, and not one chart is painted from the empty set.
      canvas.replaceChildren(selectionCard(deals, all));
    } else {
      paintCharts(canvas, deals, all, board);
    }
    if (focused) restoreFocus(canvas, [focused, focusFallback]);
  }

  renderState(phase);
  $("chartsRetry")?.addEventListener("click", () => read({ push: false }));
  $("chartsClear")?.addEventListener("click", () => choose(null, null));
  const disclosure = $("ownerDisclosure");
  disclosure?.addEventListener("toggle", () => {
    view.ownerOpen = openDetails(disclosure);
    writeChartsView(storage, { ownerOpen: view.ownerOpen });
  });
}

function coverageCard(deals: readonly ChartDealRow[]) {
  const coverage = nextDateCoverage(deals);
  const touch = touchCoverage(deals);
  return el(
    "section",
    { class: "chart-card", id: "chartCoverage", tabindex: "0", "aria-labelledby": "chartCoverageTitle" },
    "\n          ",
    tileHead("chartCoverage", "Coverage"),
    "\n          ",
    el("p", { class: "count-line" }, String(coverage.sentence ?? "")),
    "\n          ",
    el(
      "p",
      { class: "caption" },
      String(touch.sentence ?? ""),
      '. A record with no last review recorded is "',
      String(NEVER_REVIEWED ?? ""),
      '"; this board carried no review time on any record, so no review clock is drawn.',
    ),
    "\n        ",
  );
}

function paintCharts(
  canvas: Element,
  deals: readonly ChartDealRow[],
  all: readonly ChartDealRow[],
  board: ChartBoardPayload | null,
) {
  const waiting = waitingSummary(deals);
  canvas.replaceChildren(
    ...childNodes([
      selectionCard(deals, all),
      chartCard({ id: "chartPhase", title: "By phase", rows: phaseRows(deals), group: "phase" }),
      chartCard({ id: "chartType", title: "By deal type", rows: bucketRows(deals, "type"), group: "type" }),
      chartCard({
        id: "chartSegment",
        title: "By segment",
        rows: bucketRows(deals, "segment"),
        group: "segment",
        note: "A record with no segment is counted in its own row, never dropped.",
      }),
      marketAttentionCard(deals),
      chartCard({
        id: "chartWaiting",
        title: "By operating state",
        rows: waiting.states,
        group: "operating_state",
        note: `${waiting.attentionLine}.`,
        after: parkedRows(waiting.parked),
      }),
      coverageCard(deals),
      accountsCard(accountRows(board?.accounts)),
      ownerCard(deals),
    ]),
  );
  // `--share` is set through CSSOM: the Worker's CSP (src/worker.ts)
  // refuses a `style` attribute written into markup, so the bar cell
  // above only emits `data-share`, and this reads it back.
  for (const node of canvas.querySelectorAll(".chart-bar[data-share]"))
    htmlElement(node)?.style.setProperty("--share", `${node.getAttribute("data-share")}%`);
}

/* --------------------------------------------------------------------- reading */

// The poller's reads and a person's Retry share one lifetime: only the
// current answer paints.
export async function read({ push = false, signal }: { push?: boolean; signal?: AbortSignal | undefined } = {}) {
  // A refresh with a board in hand keeps that board, its time and any open
  // Details on screen until the answer arrives; only a page with nothing to
  // show waits on the skeleton.
  if (view.status === "ready") $("chartsCanvas")?.setAttribute("aria-busy", "true");
  else {
    view.status = "loading";
    render();
  }
  if (push) pushAddress();
  return boardReads.run(
    ({ signal }) => {
      if (!client) throw new Error("Charts client unavailable");
      return client.getBoard({ workspace: "all", signal });
    },
    {
      signal,
      success(payload: unknown) {
        if (!validBoardPayload(payload)) {
          // §4's own wording: a NON-OBJECT payload is the unanswered path. An object
          // that is merely the wrong shape is the one this page cannot read.
          view.status = payload === null || typeof payload !== "object" ? "unavailable" : "unreadable";
          view.payload = null;
          view.readAt = null;
        } else {
          // The producer returns no timestamp; record when this read resolved.
          view.status = "ready";
          view.payload = payload;
          view.readAt = new Date().toISOString();
        }
        render();
      },
      failure(error: unknown) {
        view.status = classifyBoardFailure(error);
        view.payload = null;
        view.readAt = null;
        render();
      },
    },
  );
}

/* ------------------------------------------------------------------ the address */

function pushAddress() {
  const address = chartsAddress({ group: view.group, pick: view.pick });
  if (globalThis.history?.pushState)
    globalThis.history.pushState({ charts: 1, group: view.group, pick: view.pick }, "", address);
}

/**
 * Choosing a slice. No read: the rows are already in hand, so the filtered
 * totals cannot disagree with the ones they were taken from.
 */
function choose(group: string | null, pick: string | null) {
  const same = view.group === group && view.pick === pick;
  const cleared = view.group ? pickFocusKey(view.group, view.pick) : null;
  view.group = same ? null : group;
  view.pick = same ? null : pick;
  pushAddress();
  render({ focusFallback: cleared });
}

/**
 * Back. The selection AND the tab are restored from the URL, and the page
 * repaints from the payload in hand — no read. Restoring the selection without
 * the tab would land a partner on Home holding a filter they cannot see.
 */
function restoreFromAddress() {
  const address = parseChartsAddress(globalThis.location?.search || "");
  view.group = address.group;
  view.pick = address.pick;
  render();
  return address;
}

/* ------------------------------------------------------------------ the wiring */

function wire() {
  $("chartsCanvas")?.addEventListener("click", (event) => {
    const target = event.target;
    const elementType = document.defaultView?.Element;
    if (!elementType || !(target instanceof elementType)) return;
    const pick = target.closest("[data-pick]");
    if (!pick) return;
    choose(pick.getAttribute("data-group"), pick.getAttribute("data-pick"));
  });
  globalThis.addEventListener?.("popstate", () => restoreFromAddress());
}

/**
 * Mount the Charts tab. `storageImpl` is injectable so a test can watch every
 * key this surface writes and assert that neither the workspace preference key
 * nor the saved-views key is ever one of them.
 */
export function mountCharts({
  client: boardClient,
  storage: storageImpl,
}: {
  client?: ChartsClient | undefined;
  storage?: ChartsViewStorage | null | undefined;
} = {}) {
  client = boardClient ?? null;
  storage = storageImpl === undefined ? globalThis.localStorage || null : storageImpl;
  view.ownerOpen = readChartsView(storage).ownerOpen;
  const sentences: readonly (readonly [string, string])[] = [
    ["chartsOneRead", ONE_READ_SENTENCE],
    ["chartsSnapshot", SNAPSHOT_SENTENCE],
    ["chartsForecast", NO_FORECAST_SENTENCE],
  ];
  for (const [id, text] of sentences) {
    const node = $(id);
    if (node) node.textContent = text;
  }
  wire();
  const address = restoreFromAddress();
  // The poller takes the first read too; with no window to poll in, the page
  // still reads once.
  const poller = mountAutoRefresh({
    document,
    window: globalThis.window,
    refresh: async ({ signal }) => {
      await read({ push: false, signal });
      if (view.status === "unavailable") throw new Error("Charts board unavailable");
    },
  });
  if (globalThis.window) void poller.refresh();
  else void read({ push: false });
  return { view, address };
}

export { NO_VALUE_KEY, view };
