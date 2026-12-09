import { domElements, domChildren as childNodes } from "./navigation.js";
import { withoutRecordCodes } from "./visual-system.js";
import { privateSession, sessionFetch } from './private-session.js';
import { setDocFilters } from './doc-context.js';
import { createCurrentRead, readWithDeadline } from "./current-read.mjs";
import { mountAutoRefresh, mountLiveRefresh } from "./auto-refresh.mjs";
import { mountLiveRefresh as subscribeLive } from "./ui-live-channel.generated.js";
import { columnBySlug, columnByValue, dealName } from "./pipeline-model.js";
import { partnerName } from "./visual-system.js";
import {
  SAVED_VIEW_SENTENCE, SEARCH_RELATIONS_VERSION, SEARCH_STATE_COPY, applyScope, buildFindArguments,
  classifySearchFailure, displaySearchGroups, parseSearchAddress, queryIsSendable,
  highlightParts, readRecentSearches, readSavedViews, recordRecentSearch, renameView, saveView,
  scopeChips, toggleSearchScope, searchAddress, usesLegacyRelationScope, validSearchPayload,
  validSearchRecords, visibleCount, writeSavedViews,
} from "./search-model.js";

const { el } = domElements();
const IDLE_REREAD_MS = 300;

const $ = (id) => document.getElementById(id);

/** One place holds what the Search tab believes; nothing else keeps a copy. */
const view = {
  status: "idle", query: "", kinds: [], payload: null, views: [], recents: [],
};

let client = null;
let savedViewActor = null;
let storage = null;
let idleTimer = null;
const searchReads = createCurrentRead();

/* -------------------------------------------------------------------- painting */

function resultRow(row, group) {
  const isDeal = ["deals", "deals_via_link"].includes(group.id);
  const characters = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };
  const title = highlightParts(isDeal ? dealName(row.name) : withoutRecordCodes(row.name), view.query).map(
    ({ match, text }) => {
      // highlightParts also serves the HTML renderer and returns escaped text.
      const literal = text.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => characters[entity]);
      return match ? el("mark", null, literal) : literal;
    },
  );
  const phase = row.phase ?? row.facts?.find((fact) => fact.label === "Phase")?.value;
  const owner = row.owner ?? row.facts?.find((fact) => fact.label === "Owner")?.value;
  const meta = isDeal
    ? [
        "Deal",
        row.ref,
        phase === "dead" ? "Lost" : (columnBySlug(phase) || columnByValue(phase))?.label,
        ["joe", "dell"].includes(String(owner).toLowerCase()) && partnerName(owner),
      ]
    : row.meta || [
        { clients: "Client", leads: "Lead", vendors: "Vendor", organizations: "Company", people: "Person" }[
          group.id
        ],
        ...(row.facts || []).map((fact) => fact.value),
      ];
  const rowKey = row.id ? [isDeal ? "deal" : "party", row.id] : [group.id, row.refs?.[0] ?? row.link];
  const link = (href, text, key = rowKey) =>
    el("a", { href: href ?? "", "data-result-key": JSON.stringify(key) ?? "" }, text);
  return el("li", { class: "search-row" },
    "\n    ", el("h3", null, row.link ? link(row.link, title) : title),
    "\n    ", el("p", { class: "search-meta" }, meta.filter(Boolean).join(" · ")),
    "\n    ",
    row.deals?.length
      ? el("ul", { class: "search-deal-links" },
          row.deals.map((deal) =>
            el("li", null,
              link(deal.link, String([dealName(deal.name), deal.ref].filter(Boolean).join(" · ") ?? ""), [
                ...rowKey,
                deal.link,
              ]),
            ),
          ),
        )
      : "",
    "\n  ",
  );
}

function renderChips(groups) {
  const bar = $("searchChips");
  if (!bar) return;
  const focusKey = bar.contains(document.activeElement) ? document.activeElement.dataset.chip : null;
  const chips = scopeChips(groups, view.kinds);
  bar.replaceChildren(
    ...childNodes(
      chips.map((chip) =>
        el("button", {
            class: "chip",
            type: "button",
            "data-chip": chip.id ?? "",
            "data-count": chip.count,
            "aria-pressed": chip.selected,
          },
          String(chip.label ?? ""),
        ),
      ),
    ),
  );
  if (focusKey) [...bar.querySelectorAll("[data-chip]")].find(node => node.dataset.chip === focusKey)?.focus();
}

let recentSearchesObserver = null;

function syncRecentSearchChipReach() {
  const bar = $("recentSearches");
  if (!bar) return;
  // A row that slides sideways brings every chip into view, so none is held back.
  const slides = bar.ownerDocument.defaultView?.getComputedStyle(bar).overflowX !== "hidden";
  const row = bar.getBoundingClientRect();
  for (const chip of bar.querySelectorAll("[data-recent]")) {
    const box = chip.getBoundingClientRect();
    const fits = slides || box.left >= row.left - 0.5
      && box.right <= row.right + 0.5
      && box.top >= row.top - 0.5
      && box.bottom <= row.bottom + 0.5;
    chip.toggleAttribute("inert", !fits);
  }
}

function watchRecentSearchChips(bar) {
  if (recentSearchesObserver || typeof ResizeObserver !== "function") return;
  recentSearchesObserver = new ResizeObserver(syncRecentSearchChipReach);
  recentSearchesObserver.observe(bar);
}

function renderRecentSearches() {
  const bar = $("recentSearches");
  if (!bar) return;
  const recents = view.recents;
  bar.hidden = recents.length === 0;
  bar.replaceChildren(
    ...childNodes(
      recents.map((query) =>
        el("button", { class: "chip", type: "button", "data-recent": query ?? "", title: query ?? "" },
          el("span", null, String(query ?? "")),
        ),
      ),
    ),
  );
  syncRecentSearchChipReach();
  watchRecentSearchChips(bar);
}

/** Saved views open from an empty search too; saving one needs a search to save. */
function showSavedViews() {
  const typed = Boolean(view.query.trim());
  document.querySelector('[data-search="views"]').hidden = !typed && !view.views.length;
  for (const id of ["saveViewName", "saveViewButton"]) $(id).hidden = !typed;
  $("resetViewsButton").hidden = !view.views.length;
}

function renderSavedViews() {
  const list = $("savedViewList");
  if (!list) return;
  showSavedViews();
  list.replaceChildren(
    ...childNodes(
      view.views.map((saved) =>
        el("span", { class: "saved-view" },
          el("a", { class: "chip", href: searchAddress(saved) ?? "", "data-view": saved.name ?? "" },
            String(saved.name ?? ""),
          ),
          el("button", { class: "chip", type: "button", "data-rename": saved.name ?? "" }, "Rename"),
        ),
      ),
    ),
  );
}

function renderState(phase) {
  const block = $("searchState");
  const copy = SEARCH_STATE_COPY[phase];
  block.hidden = phase === "idle" || phase === "ready";
  block.setAttribute("data-state", phase);
  block.replaceChildren(
    ...childNodes(
      block.hidden
        ? ""
        : [
            el("p", null, String(copy.title ?? "")),
            phase === "refused" ? el("a", { href: "/auth/login" }, "Sign in") : "",
          ],
    ),
  );
  $("searchLive").textContent = block.hidden ? $("searchCount").textContent : copy.title;
}

function render() {
  const groups = view.payload ? displaySearchGroups(view.payload, view.kinds) : [];
  const shown = applyScope(groups, view.kinds);
  const phase = view.status === "ready" && !groups.length ? "no_match" : view.status;
  document.querySelector('[data-search="scope"]').hidden = !groups.length;
  showSavedViews();

  const input = $("searchQuery");
  if (input && input.value !== view.query) input.value = view.query;

  const results = $("searchResults");
  if (results) {
    const active = document.activeElement;
    const focusKey = results.contains(active) ? active.dataset.resultKey : null;
    results.setAttribute("aria-busy", String(phase === "loading"));
    results.replaceChildren(
      ...childNodes(
        shown.map((group) =>
          el("section", { "data-group": group.id ?? "", "aria-label": group.label ?? "" },
            "\n      ", el("h2", { class: "search-group-title" },
              String(group.label ?? ""),
              " ",
              el("span", null, group.count),
            ),
            "\n      ", el("ul", null,
              group.rows.map((row) => resultRow(row, group)),
            ),
            "\n    ",
          ),
        ),
      ),
    );
    if (focusKey) {
      [...results.querySelectorAll("[data-result-key]")].find(node => node.dataset.resultKey === focusKey)
        ?.focus({ preventScroll: true });
    }
  }

  const total = $("searchCount");
  const count = visibleCount(shown);
  total.textContent = view.payload ? `${count} ${count === 1 ? "result" : "results"}` : "";
  renderChips(groups);
  renderRecentSearches();
  renderState(phase);
}

function findRelations(query, signal) {
  const params = new URLSearchParams({ ...buildFindArguments(query), contract: SEARCH_RELATIONS_VERSION });
  return readWithDeadline(async (signal) => {
    const response = await sessionFetch(`/api/engine/find?${params}`, { signal });
    const payload = await response.json().catch(error => {
      if (!(error instanceof SyntaxError) && error?.name !== "AbortError")
        console.warn("Could not read the Search response", { status: response.status });
      return null;
    });
    if (!response.ok) throw Object.assign(new Error(`Search response ${response.status}`), { status: response.status, payload });
    return payload;
  }, { signal });
}

async function read({ push = true, signal } = {}) {
  const query = view.query;
  setDocFilters({query, kinds:view.kinds});
  if (!queryIsSendable(query)) {
    searchReads.invalidate();
    if (push) pushAddress();
    view.status = "idle"; view.payload = null;
    render();
    return;
  }
  view.status = "loading";
  if (push) view.payload = null;
  render();
  if (push) pushAddress();
  const searchRecords = !usesLegacyRelationScope(view.kinds);
  return searchReads.run(async ({ signal, read: step }) => {
    const payload = await step(client.mode === "live" && !searchRecords
      ? findRelations(query, signal)
      : client.find(buildFindArguments(query), { signal, searchRecords }));
    return validSearchRecords(payload) || validSearchPayload(payload)
      ? { status: "ready", payload }
      : { status: "unknown", payload: null };
  }, {
    signal,
    success(result) { Object.assign(view, result); render(); },
    failure(error) {
      view.status = classifySearchFailure(error);
      view.payload = null;
      render();
    },
  });
}

/* ------------------------------------------------------------------ the address */

function pushAddress() {
  const address = searchAddress({ query: view.query, kinds: view.kinds });
  if (globalThis.history?.pushState) globalThis.history.pushState({ q: view.query, kinds: [...view.kinds] }, "", address);
}

function replaceAddress() {
  const address = searchAddress({ query: view.query, kinds: view.kinds });
  if (globalThis.history?.replaceState) globalThis.history.replaceState({ q: view.query, kinds: [...view.kinds] }, "", address);
}

/**
 * Back. The query and the chips are restored from the URL and the page
 * reads results for that query rather than reusing another query’s payload.
 */
function restoreFromAddress({ reread = true, query } = {}) {
  clearTimeout(idleTimer);
  const address = parseSearchAddress(globalThis.location?.search || "");
  if (view.query !== (query ?? address.query)) view.payload = null;
  view.query = query ?? address.query;
  view.kinds = [...address.kinds];
  if (query !== undefined) replaceAddress();
  if (reread) read({ push: false });
  else render();
  return address;
}

/* ------------------------------------------------------------------ the wiring */

function rememberQuery(query) {
  if (savedViewActor && queryIsSendable(query)) view.recents = recordRecentSearch(storage, query, savedViewActor, view.recents);
}

function wire() {
  $("searchForm")?.addEventListener("submit", (event) => {
    event.preventDefault();
    view.query = $("searchQuery")?.value ?? "";
    clearTimeout(idleTimer);
    rememberQuery(view.query);
    read({ push: true });
  });

  // Typing invalidates the current answer immediately, then reads once idle.
  $("searchQuery")?.addEventListener("input", () => {
    view.query = $("searchQuery")?.value ?? "";
    replaceAddress();
    searchReads.invalidate();
    setDocFilters({ query: view.query });
    if (idleTimer) clearTimeout(idleTimer);
    view.payload = null;
    view.status = "idle";
    if (!view.query.trim()) { read({ push: false }); return; }
    render();
    // eslint-disable-next-line no-restricted-syntax -- Search keeps one 300ms debounce and cancels its predecessor.
    idleTimer = setTimeout(() => read({ push: false }), IDLE_REREAD_MS);
  });

  $("recentSearches")?.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-recent]");
    if (!chip) return;
    view.query = chip.dataset.recent ?? "";
    clearTimeout(idleTimer);
    rememberQuery(view.query);
    read({ push: true });
    $("searchQuery")?.focus();
  });

  $("searchChips")?.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-chip]");
    if (!chip) return;
    const id = chip.dataset.chip;
    // A chip hides rows from the answer already in hand. Nothing is re-read and
    // the outgoing argument object is untouched.
    const available = [...$("searchChips").querySelectorAll("[data-chip]")].map(node => node.dataset.chip);
    view.kinds = toggleSearchScope(view.kinds, id, available);
    replaceAddress();
    render();
  });

  $("saveViewButton")?.addEventListener("click", () => {
    const name = $("saveViewName")?.value ?? "";
    // No verb is sent. There is none to send.
    view.views = writeSavedViews(storage, saveView(view.views, { name, query: view.query, kinds: view.kinds }), savedViewActor);
    const field = $("saveViewName");
    if (field) field.value = "";
    renderSavedViews();
  });

  $("savedViewList")?.addEventListener("click", (event) => {
    const rename = event.target.closest("[data-rename]");
    if (rename) {
      event.preventDefault();
      const next = globalThis.prompt?.("New name for this saved view", rename.dataset.rename);
      if (typeof next === "string") view.views = writeSavedViews(storage, renameView(view.views, rename.dataset.rename, next), savedViewActor);
      [...$("savedViewList").children].forEach((row, index) => {
        const saved = view.views[index], link = row.querySelector("[data-view]");
        link.textContent = saved.name;
        link.dataset.view = saved.name;
        link.href = searchAddress(saved);
        row.querySelector("[data-rename]").dataset.rename = saved.name;
      });
      return;
    }
    const open = event.target.closest("[data-view]");
    if (!open) return;
    event.preventDefault();
    const saved = view.views.find((entry) => entry.name === open.dataset.view);
    if (!saved) return;
    view.query = saved.query;
    view.kinds = [...saved.kinds];
    rememberQuery(view.query);
    read({ push: true });
  });

  $("resetViewsButton")?.addEventListener("click", () => {
    view.views = writeSavedViews(storage, Object.freeze([]), savedViewActor);
    renderSavedViews();
    // Reset leaves with the last view, so focus moves to where the next one is named.
    ($("saveViewName")?.hidden ? $("searchQuery") : $("saveViewName"))?.focus();
  });

  globalThis.addEventListener?.("popstate", () => restoreFromAddress({ reread: true }));
}

/** Reading `localStorage` itself throws when the browser blocks storage. */
function browserStorage() {
  try { return globalThis.localStorage || null; }
  catch (error) {
    if (error?.name !== "SecurityError" && error?.name !== "QuotaExceededError")
      console.warn("Could not access Search storage", { name: error?.name });
    return null;
  }
}

/**
 * Mount the Search tab. `storageImpl` is injectable so a test can watch every
 * key this surface writes and assert that the workspace preference key is never
 * one of them.
 */
export function mountSearch({ client: searchClient, storage: storageImpl } = {}) {
  recentSearchesObserver?.disconnect();
  recentSearchesObserver = null;
  client = searchClient;
  storage = storageImpl === undefined ? browserStorage() : storageImpl;
  view.views = [];
  view.recents = [];
  const boundary = privateSession();
  const identity = boundary ? boundary.verify() : Promise.resolve({actor:{slug:client.selfActor}});
  void identity.then(session => {
    if (boundary?.revoked) return;
    savedViewActor = session.actor.slug;
    view.views = readSavedViews(storage, savedViewActor);
    view.recents = readRecentSearches(storage, savedViewActor);
    renderSavedViews();
    renderRecentSearches();
  }).catch(error => {
    if (!boundary?.revoked && error?.name !== "AbortError" && ![401, 403].includes(error?.status))
      console.warn("Could not load saved Search preferences", { name: error?.name });
  });
  globalThis.addEventListener?.('doctorcre-session-invalidated', () => {
    savedViewActor = null; view.views = []; view.recents = []; view.query = ''; view.payload = null; view.status = 'idle';
    searchReads.invalidate(); clearTimeout(idleTimer);
    renderSavedViews();
    renderRecentSearches();
    render();
  }, {once:true});
  renderSavedViews();
  renderRecentSearches();
  $("savedViewNote").textContent = SAVED_VIEW_SENTENCE;
  const typedQuery = $("searchQuery")?.value ?? "";
  wire();
  const liveRefresh = mountLiveRefresh({
    document, subscribe: subscribeLive, keys: ["search"],
    refresh: ({ signal }) => read({ push: false, signal }),
    shouldRefresh: () => queryIsSendable(view.query),
  });
  mountAutoRefresh({ document, window: globalThis.window, refresh: liveRefresh.refresh, shouldRefresh: () => Boolean(view.query), periodic: false });
  const address = restoreFromAddress({ reread: false, query: typedQuery || undefined });
  liveRefresh.refresh();
  return { view, address };
}
