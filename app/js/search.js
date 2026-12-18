import { domElements, domChildren as childNodes } from "./ui-navigation.generated.js";
import { recordDestinationIcons } from "./ui-routes.generated.js";
import { icon } from "./ui-primitives.generated.js";
import { withoutRecordCodes } from "./ui-visual-system.generated.js";
import { privateSession, sessionFetch } from './ui-private-session.generated.js';
import { selectDocRecord, setDocFilters } from './ui-doc-context.generated.js';
import { docRecordHref, searchDocRole } from './ui-doc-context-model.generated.js';
import { TOUCH_LAYOUT } from './ui-touch-layout.generated.js';
import { createCurrentRead, readWithDeadline } from "./ui-current-read.generated.js";
import { mountAutoRefresh, mountLiveRefresh } from "./ui-auto-refresh.generated.js";
import { mountLiveRefresh as subscribeLive } from "./ui-live-channel.generated.js";
import { columnBySlug, columnByValue, dealName } from "./ui-pipeline-model.generated.js";
import { partnerName } from "./ui-visual-system.generated.js";
import {
  SAVED_VIEW_SENTENCE, SEARCH_RELATIONS_VERSION, SEARCH_STATE_COPY, applyScope, buildFindArguments,
  classifySearchFailure, displaySearchGroups, parseSearchAddress, queryIsSendable,
  highlightParts, readRecentSearches, readSavedViews, recordRecentSearch, renameView, saveView,
  scopeChips, toggleSearchScope, searchAddress, usesLegacyRelationScope, validSearchPayload,
  validSearchRecords, visibleCount, writeSavedViews,
} from "./ui-search-model.generated.js";

const { el, svg } = domElements();
const resultIcons = {
  people: "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0z",
  leads: recordDestinationIcons["/leads"],
  clients: recordDestinationIcons["/clients"],
  vendors: recordDestinationIcons["/vendors"],
  organizations: "M6 21V3h12v18M3 21h18M10 7h4m-4 4h4m-4 4h4m-3 6v-3h2v3",
  deals: recordDestinationIcons["/deals"],
  deals_via_link: recordDestinationIcons["/deals"],
};
const IDLE_REREAD_MS = 300;

const $ = (id) => document.getElementById(id);

/** One place holds what the Search tab believes; nothing else keeps a copy. */
const view = {
  status: "idle", query: "", kinds: [], payload: null, views: [], recents: [], selected: null, questions: new Map(),
};

let client = null;
let savedViewActor = null;
let storage = null;
let idleTimer = null;
let lastPaneKey = null;
const searchReads = createCurrentRead();

/* -------------------------------------------------------------------- painting */

const DEAL_GROUPS = ["deals", "deals_via_link"];
const KIND_LABELS = { clients: "Client", leads: "Lead", vendors: "Vendor", organizations: "Company", people: "Person", deals: "Deal", deals_via_link: "Deal" };
const sentenceCase = (text) => text && text.charAt(0) + text.slice(1).toLowerCase();

function resultKey(row, group) {
  const rowKey = row.id ? [DEAL_GROUPS.includes(group.id) ? "deal" : "party", row.id] : [group.id, row.refs?.[0] ?? row.link];
  return { rowKey, key: JSON.stringify(rowKey) ?? "" };
}

function resultName(row, group) {
  return DEAL_GROUPS.includes(group.id) ? dealName(row.name) : withoutRecordCodes(row.name);
}

function dealPhase(row) {
  const phase = row.phase ?? row.facts?.find((fact) => fact.label === "Phase")?.value;
  return phase === "dead" ? { slug: "dead", label: "Lost" } : columnBySlug(phase) || columnByValue(phase);
}

function dealFacts(row) {
  const owner = row.owner ?? row.facts?.find((fact) => fact.label === "Owner")?.value;
  return [
    ["Reference", row.ref],
    ["Phase", sentenceCase(dealPhase(row)?.label)],
    ["Owner", ["joe", "dell"].includes(String(owner).toLowerCase()) && partnerName(owner)],
  ].filter(([, value]) => value);
}

/** The pane's labelled facts: everything the answer carried about this record. */
function paneFacts(row, group) {
  if (DEAL_GROUPS.includes(group.id)) return dealFacts(row);
  if (row.roles) return [["Roles", row.roles.join(", ")], ["City", row.city]].filter(([, value]) => value);
  if (row.meta) return row.meta.map((value) => ["Linked from", value]);
  return (row.facts || []).filter((fact) => fact?.label && fact.value != null).map((fact) => [fact.label, fact.value]);
}

/** The row's second line tells it from its neighbours; the group heading already names the kind. */
function resultMeta(row, group) {
  if (!row.roles) return paneFacts(row, group).flatMap(([label, value], index) => [
    index ? " · " : "",
    label === "Phase" ? el("span", { "data-phase": dealPhase(row)?.slug }, value) : value,
  ]);
  const others = row.roles.filter((role) => role !== KIND_LABELS[group.id]).map((role) => `a ${role.toLowerCase()}`);
  return [others.length && `Also ${others.join(" and ")}`, row.city].filter(Boolean).join(" · ");
}

function resultRow(row, group) {
  const characters = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };
  const title = highlightParts(resultName(row, group), view.query).map(
    ({ match, text }) => {
      // highlightParts also serves the HTML renderer and returns escaped text.
      const literal = text.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => characters[entity]);
      return match ? el("mark", null, literal) : literal;
    },
  );
  const { rowKey, key } = resultKey(row, group);
  const meta = resultMeta(row, group);
  const link = (href, text, key = rowKey) =>
    el("a", { href: href ?? "", "data-result-key": JSON.stringify(key) ?? "" }, text);
  return el("li", { class: "search-row", "data-row-key": key, "data-selected": view.selected === key ? "true" : null },
    resultIcons[group.id] && svg("svg", { class: "app-shell-icon search-row-icon", viewBox: "0 0 24 24", "aria-hidden": "true" },
      svg("path", { d: resultIcons[group.id] })),
    "\n    ", el("h3", null, row.link ? link(row.link, title) : title),
    "\n    ", meta.length ? el("p", { class: "search-meta" }, meta) : "",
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

/* ------------------------------------------------------------- the reading pane */

const phoneLayout = () => globalThis.matchMedia?.(TOUCH_LAYOUT).matches ?? false;

function selectedResult(groups) {
  for (const group of groups) {
    for (const row of group.rows) if (resultKey(row, group).key === view.selected) return { row, group };
  }
  return null;
}

function askAboutResult({ row, group }, name) {
  const key = view.selected;
  const kind = DEAL_GROUPS.includes(group.id) ? "deal" : searchDocRole(view.payload.parties.find(party => party.id === row.id));
  const href = docRecordHref(kind, row.id);
  const kindPrompt = KIND_LABELS[group.id]?.toLowerCase() ?? "result";
  const field = el("input", { class: "v2-field", autocomplete: "off", maxlength: "2000",
    placeholder: `Ask about this ${kindPrompt}`, "aria-label": `Question for Doc about ${name}` });
  field.value = view.questions.get(key) ?? "";
  const link = el("a", { class: "v2-btn v2-btn--secondary" }, icon("spark"), "Ask Doc");
  function update() {
    const typed = field.value.trim();
    // Names can be ambiguous. Show them in the editable question when there is no exact Doc link.
    const question = href ? typed : `About ${JSON.stringify(name)} — ${typed || "what do we know? Ask me if several records match."}`;
    link.href = (href ?? "/doc-chats") + (question ? `#${new URLSearchParams({ question })}` : "");
    if (field.value) view.questions.set(key, field.value);
    else view.questions.delete(key);
  }
  update();
  field.addEventListener("input", update);
  const form = el("form", { class: "v2-pane-actions", "aria-label": "Ask Doc" }, field, link);
  form.addEventListener("submit", event => { event.preventDefault(); link.click(); });
  return form;
}

function paneParts(found, entering = false) {
  const { row, group } = found;
  const name = resultName(row, group);
  const facts = paneFacts(row, group);
  const isDeal = DEAL_GROUPS.includes(group.id);
  const body = [
    el("h2", { class: "v2-pane-title", id: "searchPaneTitle", tabindex: "-1" }, name),
    facts.length
      ? el("dl", { class: "v2-pane-facts" },
          facts.map(([label, value]) => [
            el("dt", null, String(label)),
            el("dd", null, label === "Phase" && isDeal
              ? el("span", { "data-phase": dealPhase(row)?.slug }, String(value))
              : String(value)),
          ]),
        )
      : "",
    row.deals?.length
      ? [el("h3", { class: "search-pane-heading" }, "Linked deals"),
          el("ul", { class: "search-pane-deals" },
            row.deals.map((deal) =>
              el("li", null,
                el("a", { href: deal.link ?? "" },
                  el("span", null, [dealName(deal.name), deal.ref].filter(Boolean).join(" · ")),
                  icon("arrow-up-right"),
                ),
              ),
            )),
        ]
      : "",
  ];
  return [
    el("header", { class: "v2-pane-band" },
      el("p", { class: "v2-pane-eyebrow" }, KIND_LABELS[group.id] ?? ""),
      row.link ? el("a", { class: "v2-btn v2-btn--primary", href: row.link, "aria-keyshortcuts": "Enter" }, "Open", icon("arrow-up-right")) : "",
      el("button", { class: "v2-btn v2-btn--quiet", type: "button", "data-pane-close": "" }, "Close"),
    ),
    el("div", { class: "v2-pane-body", "data-entering": entering ? "" : null }, body),
    askAboutResult(found, name),
  ];
}

function replacePane(host, found, entering) {
  const field = host.querySelector("input");
  const caret = field && field === document.activeElement ? [field.selectionStart, field.selectionEnd] : null;
  host.replaceChildren(...childNodes(paneParts(found, entering)));
  if (!caret) return;
  const input = host.querySelector("input");
  input.focus({ preventScroll: true });
  input.setSelectionRange(...caret);
}

function renderPane(groups) {
  const pane = $("searchPane");
  const sheet = $("searchSheet");
  if (!pane || !sheet) return;
  const found = view.selected ? selectedResult(groups) : null;
  if (!found && view.selected) {
    view.selected = null;
    selectDocRecord(null, null);
  }
  const phone = phoneLayout();
  const host = phone ? sheet : pane;
  if (!phone && sheet.open) sheet.close();
  (phone ? pane : sheet).replaceChildren();
  pane.hidden = !found || phone;
  $("searchBody")?.toggleAttribute("data-pane", Boolean(found) && !phone);
  if (!found) {
    lastPaneKey = null;
    pane.replaceChildren();
    sheet.replaceChildren();
    if (sheet.open) sheet.close();
    return;
  }
  const entering = !phone && view.selected !== lastPaneKey;
  lastPaneKey = view.selected;
  // A refresh can retain the visible pane after the filters changed.
  selectDocRecord(DEAL_GROUPS.includes(found.group.id) ? "deal" : "party", found.row.id);
  replacePane(host, found, entering);
  if (phone && !sheet.open) sheet.showModal();
}

function selectResult(key) {
  view.selected = key;
  render();
}

function closePane() {
  const key = view.selected;
  view.selected = null;
  selectDocRecord(null, null);
  render();
  [...($("searchResults")?.querySelectorAll("[data-row-key]") ?? [])]
    .find((row) => row.dataset.rowKey === key)?.querySelector("h3 a")?.focus();
}

function renderChips(groups) {
  const bar = $("searchChips");
  if (!bar) return;
  const active = bar.contains(document.activeElement) ? document.activeElement : null;
  const focusKey = active?.dataset.chip ?? null;
  const chips = scopeChips(groups, view.kinds);
  const total = visibleCount(groups);
  bar.replaceChildren(
    ...childNodes(
      chips.length ? el("button", {
        class: "chip", type: "button", "data-chip-all": "", "data-count": total,
        "aria-pressed": view.kinds.length === 0, "aria-label": `All ${total}`,
      }, "All") : "",
      chips.map((chip) =>
        el("button", {
            class: "chip",
            type: "button",
            "data-chip": chip.id ?? "",
            "data-count": chip.count,
            "aria-pressed": chip.selected,
            "aria-label": `${chip.label} ${chip.count}`,
          },
          String(chip.label ?? ""),
        ),
      ),
    ),
  );
  const focused = focusKey ? [...bar.querySelectorAll("[data-chip]")].find(node => node.dataset.chip === focusKey)
    : active?.hasAttribute("data-chip-all") ? bar.querySelector("[data-chip-all]") : null;
  focused?.focus({ preventScroll: true });
  const pressed = focused?.matches('[aria-pressed="true"]') ? focused : bar.querySelector('[aria-pressed="true"]');
  revealScopeChip(bar, pressed);
  syncScopeChipClip();
}

let recentSearchesObserver = null;

function scopeChipCapWidth(bar) {
  return Number.parseFloat(bar.ownerDocument.defaultView?.getComputedStyle(bar, "::after").width) || 24;
}

function revealScopeChip(bar, chip) {
  if (!bar || !chip || bar.scrollWidth <= bar.clientWidth) return;
  const maxScroll = bar.scrollWidth - bar.clientWidth;
  const frame = bar.getBoundingClientRect();
  const box = chip.getBoundingClientRect();
  const cap = scopeChipCapWidth(bar);
  const overflowEnd = maxScroll - bar.scrollLeft > 1;
  const limit = overflowEnd ? frame.right - cap : frame.right;
  const padStart = Number.parseFloat(bar.ownerDocument.defaultView?.getComputedStyle(bar).scrollPaddingInlineStart) || 0;
  const startOf = (node) => Math.max(0, Math.min(maxScroll, Math.round(bar.scrollLeft + (node.getBoundingClientRect().left - frame.left) - padStart)));
  if (box.left < frame.left + padStart - 0.5) {
    bar.scrollLeft = startOf(chip);
  } else if (box.right > limit - 0.5) {
    const chipStart = startOf(chip);
    const minNeeded = bar.scrollLeft + (box.right - (frame.right - cap)) + 2;
    const snaps = [...bar.querySelectorAll(".chip")].map(startOf).filter((pos) => pos <= chipStart);
    bar.scrollLeft = snaps.find((pos) => pos >= maxScroll - 1 || pos >= minNeeded) ?? chipStart;
  }
}

function syncScopeChipClip() {
  const bar = $("searchChips");
  if (!bar) return;
  const chips = [...bar.querySelectorAll(".chip")];
  const overflowEnd = bar.scrollWidth - bar.clientWidth - bar.scrollLeft > 1;
  if (!overflowEnd) {
    for (const chip of chips) chip.removeAttribute("data-chip-clipped");
    return;
  }
  const row = bar.getBoundingClientRect();
  const limit = row.right - scopeChipCapWidth(bar);
  for (const [i, chip] of chips.entries()) {
    const box = chip.getBoundingClientRect();
    const clipped = i > 0 && box.width > 0 && box.right > limit + 0.5;
    chip.toggleAttribute("data-chip-clipped", clipped);
  }
}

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
  renderPane(shown);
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

  // A click on a result selects it into the pane; Enter, a double-click or a modified click opens the record.
  $("searchResults")?.addEventListener("click", (event) => {
    const title = event.target.closest(".search-row h3 a");
    if (!title || event.detail === 0 || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (event.detail > 1) { globalThis.location.assign(title.href); return; }
    const key = title.closest("[data-row-key]")?.dataset.rowKey;
    if (key && key !== view.selected) selectResult(key);
  });
  for (const id of ["searchPane", "searchSheet"]) {
    $(id)?.addEventListener("click", (event) => {
      if (event.target.closest("[data-pane-close]")) closePane();
    });
  }
  $("searchBody")?.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && view.selected) { event.preventDefault(); closePane(); }
  });
  $("searchSheet")?.addEventListener("cancel", (event) => { event.preventDefault(); closePane(); });
  globalThis.matchMedia?.(TOUCH_LAYOUT).addEventListener?.("change", () => render());

  $("recentSearches")?.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-recent]");
    if (!chip) return;
    view.query = chip.dataset.recent ?? "";
    clearTimeout(idleTimer);
    rememberQuery(view.query);
    read({ push: true });
    $("searchQuery")?.focus();
  });

  globalThis.addEventListener?.("resize", syncScopeChipClip);
  $("searchChips")?.addEventListener("scroll", syncScopeChipClip, { passive: true });
  $("searchChips")?.addEventListener("focusin", (event) => {
    const chip = event.target.closest(".chip");
    const bar = $("searchChips");
    if (!chip || !bar) return;
    revealScopeChip(bar, chip);
    syncScopeChipClip();
  });
  $("searchChips")?.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-chip], [data-chip-all]");
    if (!chip) return;
    // A chip hides rows from the answer already in hand. Nothing is re-read and
    // the outgoing argument object is untouched.
    const available = [...$("searchChips").querySelectorAll("[data-chip]")].map(node => node.dataset.chip);
    view.kinds = chip.dataset.chip ? toggleSearchScope(view.kinds, chip.dataset.chip, available) : [];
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
  globalThis.removeEventListener?.("resize", syncScopeChipClip);
  recentSearchesObserver?.disconnect();
  recentSearchesObserver = null;
  client = searchClient;
  storage = storageImpl === undefined ? browserStorage() : storageImpl;
  view.views = [];
  view.recents = [];
  view.questions.clear();
  lastPaneKey = null;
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
    view.questions.clear();
    lastPaneKey = null;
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
