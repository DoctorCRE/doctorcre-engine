import { mountLiveRefresh as subscribeLive } from "../live-channel.ts";
import { icon } from "../primitives/index.ts";
import { mountAutoRefresh, mountLiveRefresh } from "./auto-refresh.ts";
import { createCurrentRead, readWithDeadline } from "./current-read.ts";
import { selectDocRecord, setDocFilters } from "./doc-context.ts";
import { docRecordHref, searchDocRole } from "./doc-context-model.ts";
import { domChildren as childNodes, domElements } from "./navigation.ts";
import { columnBySlug, columnByValue, dealName } from "./pipeline-model.ts";
import { privateSession, sessionFetch } from "./private-session.ts";
import { recordDestinationIcons } from "./routes.ts";
import {
  applyScope,
  buildFindArguments,
  classifySearchFailure,
  type DisplayRow,
  displaySearchGroups,
  highlightParts,
  parseSearchAddress,
  queryIsSendable,
  readRecentSearches,
  readSavedViews,
  recordRecentSearch,
  renameView,
  SAVED_VIEW_SENTENCE,
  type SavedView,
  SEARCH_RELATIONS_VERSION,
  SEARCH_STATE_COPY,
  type SearchGroup,
  saveView,
  scopeChips,
  searchAddress,
  toggleSearchScope,
  usesLegacyRelationScope,
  validSearchPayload,
  validSearchRecords,
  visibleCount,
  writeSavedViews,
} from "./search-model.ts";
import { TOUCH_LAYOUT } from "./touch-layout.ts";
import { partnerName, withoutRecordCodes } from "./visual-system.ts";

type SearchStateKey = keyof typeof SEARCH_STATE_COPY | "idle";
type SearchClient = {
  mode?: string;
  selfActor?: string | null;
  find(args: Record<string, unknown>, options?: { signal?: AbortSignal; searchRecords?: boolean }): Promise<unknown>;
};

type SearchStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

type SearchView = {
  status: SearchStateKey;
  query: string;
  kinds: string[];
  payload: unknown;
  views: readonly SavedView[];
  recents: readonly string[];
  selected: string | null;
  questions: Map<string, string>;
};

type SearchRowWithFields = {
  name: string | null;
  id?: string;
  deal_id?: string | null;
  refs?: readonly string[];
  link?: string | null;
  phase?: string;
  owner?: string;
  ref?: string;
  roles?: readonly string[];
  city?: string | null;
  companies?: readonly { name?: string }[];
  meta?: readonly string[];
  facts?: readonly { label?: string; value?: string | null }[];
  deals?: readonly { name?: string; ref?: string | null; link?: string | null }[];
};

const { el, svg } = domElements();
const resultIcons: Readonly<Record<string, string | undefined>> = {
  people: "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0z",
  leads: recordDestinationIcons["/leads"],
  clients: recordDestinationIcons["/clients"],
  vendors: recordDestinationIcons["/vendors"],
  organizations: "M6 21V3h12v18M3 21h18M10 7h4m-4 4h4m-4 4h4m-3 6v-3h2v3",
  deals: recordDestinationIcons["/deals"],
  emails: "M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2zM22 6l-10 7L2 6",
  deals_via_link: recordDestinationIcons["/deals"],
};
const IDLE_REREAD_MS = 300;

const domView = (): typeof globalThis => document.defaultView ?? globalThis;

function getEl(id: string): HTMLElement | null {
  return document.getElementById(id);
}

function getInput(id: string): HTMLInputElement | null {
  const node = document.getElementById(id);
  const Ctor = domView().HTMLInputElement;
  return typeof Ctor === "function" && node instanceof Ctor ? node : null;
}

const errorName = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "name" in error && typeof error.name === "string"
    ? error.name
    : undefined;

const errorStatus = (error: unknown): number | undefined =>
  typeof error === "object" && error !== null && "status" in error && typeof error.status === "number"
    ? error.status
    : undefined;

/** One place holds what the Search tab believes; nothing else keeps a copy. */
const view: SearchView = {
  status: "idle",
  query: "",
  kinds: [],
  payload: null,
  views: [],
  recents: [],
  selected: null,
  questions: new Map(),
};

let client: SearchClient | null = null;
let savedViewActor: string | null = null;
let storage: SearchStorage | null = null;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
let lastPaneKey: string | null = null;
const searchReads = createCurrentRead();

/* -------------------------------------------------------------------- painting */

const DEAL_GROUPS = ["deals", "deals_via_link"];
const KIND_LABELS: Readonly<Record<string, string>> = {
  clients: "Client",
  leads: "Lead",
  vendors: "Vendor",
  organizations: "Company",
  people: "Person",
  deals: "Deal",
  emails: "Email",
  deals_via_link: "Deal",
};
const sentenceCase = (text: string | undefined): string => (text ? text.charAt(0) + text.slice(1).toLowerCase() : "");

function resultKey(
  row: SearchRowWithFields,
  group: SearchGroup<DisplayRow>,
): { rowKey: (string | null | undefined)[]; key: string } {
  const rowKey = row.id
    ? [DEAL_GROUPS.includes(group.id) ? "deal" : group.id === "emails" ? "email" : "party", row.id]
    : [group.id, row.refs?.[0] ?? row.link];
  return { rowKey, key: JSON.stringify(rowKey) ?? "" };
}

function resultName(row: SearchRowWithFields, group: SearchGroup<DisplayRow>): string {
  if (DEAL_GROUPS.includes(group.id)) return dealName(row.name);
  return group.id === "emails" ? (row.name ?? "") : withoutRecordCodes(row.name ?? "");
}

function dealPhase(row: SearchRowWithFields) {
  const phase = row.phase ?? row.facts?.find((fact) => fact.label === "Phase")?.value ?? undefined;
  return phase === "dead" ? { slug: "dead", label: "Lost" } : columnBySlug(phase) || columnByValue(phase);
}

function dealFacts(row: SearchRowWithFields): [string, string][] {
  const owner = row.owner ?? row.facts?.find((fact) => fact.label === "Owner")?.value;
  const ownerSlug = String(owner ?? "").toLowerCase();
  const pairs: [string, string | false | undefined][] = [
    ["Reference", row.ref],
    ["Phase", sentenceCase(dealPhase(row)?.label)],
    ["Owner", (ownerSlug === "joe" || ownerSlug === "dell") && partnerName(owner)],
  ];
  return pairs.filter((entry): entry is [string, string] => Boolean(entry[1]));
}

const companyNames = (row: SearchRowWithFields) => (row.companies ?? []).flatMap(({ name }) => (name ? [name] : []));

/** The pane's labelled facts: everything the answer carried about this record. */
function paneFacts(row: SearchRowWithFields, group: SearchGroup<DisplayRow>): [string, string][] {
  if (DEAL_GROUPS.includes(group.id)) return dealFacts(row);
  if (row.roles) {
    const pairs: [string, string | null | undefined][] = [
      ["Roles", row.roles.join(", ")],
      [row.companies?.length === 1 ? "Company" : "Companies", companyNames(row).join(", ")],
      ["City", row.city],
    ];
    return pairs.filter((entry): entry is [string, string] => Boolean(entry[1]));
  }
  if (row.meta) return row.meta.map((value) => ["Linked from", value]);
  return (row.facts || [])
    .filter((fact): fact is { label: string; value: string } => Boolean(fact?.label && fact.value != null))
    .map((fact) => [fact.label, fact.value]);
}

/** The row's second line tells it from its neighbours; the group heading already names the kind. */
function resultMeta(row: SearchRowWithFields, group: SearchGroup<DisplayRow>) {
  if (!row.roles) {
    return paneFacts(row, group).flatMap(([label, value], index) => [
      index ? " · " : "",
      label === "Phase" ? el("span", { "data-phase": dealPhase(row)?.slug ?? null }, value) : value,
    ]);
  }
  const others = row.roles.filter((role) => role !== KIND_LABELS[group.id]).map((role) => `a ${role.toLowerCase()}`);
  return [others.length ? `Also ${others.join(" and ")}` : "", ...companyNames(row), row.city]
    .filter(Boolean)
    .join(" · ");
}

function rowField(row: DisplayRow, key: string): unknown {
  return Reflect.get(row, key);
}

function asSearchRow(raw: DisplayRow): SearchRowWithFields {
  const id = rowField(raw, "id");
  const dealId = rowField(raw, "deal_id");
  const refs = rowField(raw, "refs");
  const link = rowField(raw, "link");
  const phase = rowField(raw, "phase");
  const owner = rowField(raw, "owner");
  const ref = rowField(raw, "ref");
  const roles = rowField(raw, "roles");
  const city = rowField(raw, "city");
  const companies = rowField(raw, "companies");
  const meta = rowField(raw, "meta");
  const facts = rowField(raw, "facts");
  const deals = rowField(raw, "deals");
  const result: SearchRowWithFields = { name: raw.name };
  if (typeof id === "string") result.id = id;
  if (typeof dealId === "string" || dealId === null) result.deal_id = dealId;
  if (Array.isArray(refs)) result.refs = refs.filter((v): v is string => typeof v === "string");
  if (typeof link === "string" || link === null) result.link = link;
  if (typeof phase === "string") result.phase = phase;
  if (typeof owner === "string") result.owner = owner;
  if (typeof ref === "string") result.ref = ref;
  if (Array.isArray(roles)) result.roles = roles.filter((v): v is string => typeof v === "string");
  if (typeof city === "string" || city === null) result.city = city;
  if (Array.isArray(companies)) result.companies = companies;
  if (Array.isArray(meta)) result.meta = meta.filter((v): v is string => typeof v === "string");
  if (Array.isArray(facts)) result.facts = facts;
  if (Array.isArray(deals)) result.deals = deals;
  return result;
}

function resultRow(rawRow: DisplayRow, group: SearchGroup<DisplayRow>) {
  const row = asSearchRow(rawRow);
  const characters: Readonly<Record<string, string>> = {
    "&amp;": "&",
    "&lt;": "<",
    "&gt;": ">",
    "&quot;": '"',
    "&#39;": "'",
  };
  const title = highlightParts(resultName(row, group), view.query).map(({ match, text }) => {
    // highlightParts also serves the HTML renderer and returns escaped text.
    const literal = text.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => characters[entity] ?? entity);
    return match ? el("mark", null, literal) : literal;
  });
  const { rowKey, key } = resultKey(row, group);
  const meta = resultMeta(row, group);
  const link = (href: string | null | undefined, text: unknown, linkKey = rowKey) =>
    el(
      "a",
      { href: href ?? "", "data-result-key": JSON.stringify(linkKey) ?? "" },
      ...(Array.isArray(text) ? text : [String(text ?? "")]),
    );
  const iconPath = resultIcons[group.id];
  return el(
    "li",
    { class: "search-row", "data-row-key": key, "data-selected": view.selected === key ? "true" : null },
    iconPath
      ? svg(
          "svg",
          { class: "app-shell-icon search-row-icon", viewBox: "0 0 24 24", "aria-hidden": "true" },
          svg("path", { d: iconPath }),
        )
      : "",
    "\n    ",
    el("h3", null, row.link ? link(row.link, title) : title),
    "\n    ",
    meta.length ? el("p", { class: "search-meta" }, meta) : "",
    "\n    ",
    row.deals?.length
      ? el(
          "ul",
          { class: "search-deal-links" },
          row.deals.map((deal) =>
            el(
              "li",
              null,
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

const phoneLayout = (): boolean => globalThis.matchMedia?.(TOUCH_LAYOUT).matches ?? false;

function selectedResult(groups: readonly SearchGroup<DisplayRow>[]) {
  for (const group of groups) {
    for (const rawRow of group.rows) {
      const row = asSearchRow(rawRow);
      if (resultKey(row, group).key === view.selected) {
        return { row, group };
      }
    }
  }
  return null;
}

function payloadParty(id: string | undefined): { id?: string; roles?: readonly string[] } | undefined {
  if (!id || typeof view.payload !== "object" || view.payload === null || !("parties" in view.payload)) {
    return undefined;
  }
  const parties = view.payload.parties;
  if (!Array.isArray(parties)) return undefined;
  return parties.find((party): party is { id?: string; roles?: readonly string[] } => {
    return typeof party === "object" && party !== null && Reflect.get(party, "id") === id;
  });
}

function docRecordForResult(
  row: SearchRowWithFields,
  group: SearchGroup<DisplayRow>,
): { kind: "deal" | "party" | null; id: string | null } {
  if (DEAL_GROUPS.includes(group.id)) return { kind: "deal", id: row.id ?? null };
  if (group.id === "emails") return { kind: row.deal_id ? "deal" : null, id: row.deal_id ?? null };
  return { kind: "party", id: row.id ?? null };
}

function askAboutResult({ row, group }: { row: SearchRowWithFields; group: SearchGroup<DisplayRow> }, name: string) {
  const key = view.selected ?? "";
  const target = docRecordForResult(row, group);
  const docKind = target.kind === "party" ? searchDocRole(payloadParty(row.id)) : target.kind;
  const href = docRecordHref(docKind, target.id ?? undefined);
  const kindPrompt = KIND_LABELS[group.id]?.toLowerCase() ?? "result";
  const field = el("input", {
    class: "v2-field",
    autocomplete: "off",
    maxlength: "2000",
    placeholder: `Ask about this ${kindPrompt}`,
    "aria-label": `Question for Doc about ${name}`,
  });
  const InputCtor = domView().HTMLInputElement;
  const AnchorCtor = domView().HTMLAnchorElement;
  const HtmlElCtor = domView().HTMLElement;
  if (typeof InputCtor === "function" && field instanceof InputCtor) field.value = view.questions.get(key) ?? "";
  const link = el("a", { class: "v2-btn v2-btn--secondary" }, icon("spark"), "Ask Doc");
  function update(): void {
    const raw = typeof InputCtor === "function" && field instanceof InputCtor ? field.value : "";
    const typed = raw.trim();
    // Names can be ambiguous. Show them in the editable question when there is no exact Doc link.
    const question = href
      ? typed
      : `About ${JSON.stringify(name)} — ${typed || "what do we know? Ask me if several records match."}`;
    if (typeof AnchorCtor === "function" && link instanceof AnchorCtor) {
      link.href = (href ?? "/doc-chats") + (question ? `#${new URLSearchParams({ question })}` : "");
    }
    if (raw) view.questions.set(key, raw);
    else view.questions.delete(key);
  }
  update();
  field.addEventListener("input", update);
  const form = el("form", { class: "v2-pane-actions", "aria-label": "Ask Doc" }, field, link);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (typeof HtmlElCtor === "function" && link instanceof HtmlElCtor) link.click();
  });
  return form;
}

function paneParts(found: { row: SearchRowWithFields; group: SearchGroup<DisplayRow> }, entering = false) {
  const { row, group } = found;
  const name = resultName(row, group);
  const facts = paneFacts(row, group);
  const isDeal = DEAL_GROUPS.includes(group.id);
  const body = [
    el("h2", { class: "v2-pane-title", id: "searchPaneTitle", tabindex: "-1" }, name),
    facts.length
      ? el(
          "dl",
          { class: "v2-pane-facts" },
          facts.map(([label, value]) => [
            el("dt", null, String(label)),
            el(
              "dd",
              null,
              label === "Phase" && isDeal
                ? el("span", { "data-phase": dealPhase(row)?.slug ?? null }, String(value))
                : String(value),
            ),
          ]),
        )
      : "",
    row.deals?.length
      ? [
          el("h3", { class: "search-pane-heading" }, "Linked deals"),
          el(
            "ul",
            { class: "search-pane-deals" },
            row.deals.map((deal) =>
              el(
                "li",
                null,
                el(
                  "a",
                  { href: deal.link ?? "" },
                  el("span", null, [dealName(deal.name), deal.ref].filter(Boolean).join(" · ")),
                  icon("arrow-up-right"),
                ),
              ),
            ),
          ),
        ]
      : "",
  ];
  return [
    el(
      "header",
      { class: "v2-pane-band" },
      el("p", { class: "v2-pane-eyebrow" }, KIND_LABELS[group.id] ?? ""),
      row.link
        ? el(
            "a",
            { class: "v2-btn v2-btn--primary", href: row.link, "aria-keyshortcuts": "Enter" },
            "Open",
            icon("arrow-up-right"),
          )
        : "",
      el("button", { class: "v2-btn v2-btn--quiet", type: "button", "data-pane-close": "" }, "Close"),
    ),
    el("div", { class: "v2-pane-body", "data-entering": entering ? "" : null }, body),
    askAboutResult(found, name),
  ];
}

function replacePane(
  host: HTMLElement,
  found: { row: SearchRowWithFields; group: SearchGroup<DisplayRow> },
  entering: boolean,
): void {
  const field = host.querySelector("input");
  const caret =
    field && field === document.activeElement ? ([field.selectionStart, field.selectionEnd] as const) : null;
  host.replaceChildren(...childNodes(paneParts(found, entering)));
  if (!caret) return;
  const input = host.querySelector("input");
  if (!input) return;
  input.focus({ preventScroll: true });
  input.setSelectionRange(caret[0], caret[1]);
}

function renderPane(groups: readonly SearchGroup<DisplayRow>[]): void {
  const pane = getEl("searchPane");
  const sheet = getEl("searchSheet");
  const DialogCtor = domView().HTMLDialogElement;
  if (!pane || typeof DialogCtor !== "function" || !(sheet instanceof DialogCtor)) return;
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
  getEl("searchBody")?.toggleAttribute("data-pane", Boolean(found) && !phone);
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
  const target = docRecordForResult(found.row, found.group);
  selectDocRecord(target.kind, target.id);
  replacePane(host, found, entering);
  if (phone && !sheet.open) sheet.showModal();
}

function selectResult(key: string): void {
  view.selected = key;
  render();
}

function closePane(): void {
  const key = view.selected;
  view.selected = null;
  selectDocRecord(null, null);
  render();
  [...(getEl("searchResults")?.querySelectorAll<HTMLElement>("[data-row-key]") ?? [])]
    .find((row) => row.dataset.rowKey === key)
    ?.querySelector<HTMLElement>("h3 a")
    ?.focus();
}

function renderChips(groups: readonly SearchGroup<DisplayRow>[], total: number): void {
  const bar = getEl("searchChips");
  if (!bar) return;
  const HtmlElCtor = domView().HTMLElement;
  const active =
    typeof HtmlElCtor === "function" &&
    document.activeElement instanceof HtmlElCtor &&
    bar.contains(document.activeElement)
      ? document.activeElement
      : null;
  const focusKey = active?.dataset.chip ?? null;
  const chips = scopeChips(groups, view.kinds);
  bar.replaceChildren(
    ...childNodes(
      chips.length
        ? el(
            "button",
            {
              class: "chip",
              type: "button",
              "data-chip-all": "",
              "data-count": total,
              "aria-pressed": view.kinds.length === 0,
              "aria-label": `All ${total}`,
            },
            "All",
          )
        : "",
      chips.map((chip) =>
        el(
          "button",
          {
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
  const focused = focusKey
    ? ([...bar.querySelectorAll<HTMLElement>("[data-chip]")].find((node) => node.dataset.chip === focusKey) ?? null)
    : active?.hasAttribute("data-chip-all")
      ? bar.querySelector<HTMLElement>("[data-chip-all]")
      : null;
  focused?.focus({ preventScroll: true });
  const pressed = focused?.matches('[aria-pressed="true"]')
    ? focused
    : bar.querySelector<HTMLElement>('[aria-pressed="true"]');
  revealScopeChip(bar, pressed);
  syncScopeChipClip();
}

let recentSearchesObserver: ResizeObserver | null = null;

function scopeChipCapWidth(bar: HTMLElement): number {
  return Number.parseFloat(bar.ownerDocument.defaultView?.getComputedStyle(bar, "::after").width ?? "") || 24;
}

function revealScopeChip(bar: HTMLElement | null, chip: HTMLElement | null): void {
  if (!bar || !chip || bar.scrollWidth <= bar.clientWidth) return;
  const maxScroll = bar.scrollWidth - bar.clientWidth;
  const frame = bar.getBoundingClientRect();
  const box = chip.getBoundingClientRect();
  const cap = scopeChipCapWidth(bar);
  const overflowEnd = maxScroll - bar.scrollLeft > 1;
  const limit = overflowEnd ? frame.right - cap : frame.right;
  const padStart =
    Number.parseFloat(bar.ownerDocument.defaultView?.getComputedStyle(bar).scrollPaddingInlineStart ?? "") || 0;
  const startOf = (node: Element) =>
    Math.max(
      0,
      Math.min(maxScroll, Math.round(bar.scrollLeft + (node.getBoundingClientRect().left - frame.left) - padStart)),
    );
  if (box.left < frame.left + padStart - 0.5) {
    bar.scrollLeft = startOf(chip);
  } else if (box.right > limit - 0.5) {
    const chipStart = startOf(chip);
    const minNeeded = bar.scrollLeft + (box.right - (frame.right - cap)) + 2;
    const snaps = [...bar.querySelectorAll(".chip")].map(startOf).filter((pos) => pos <= chipStart);
    bar.scrollLeft = snaps.find((pos) => pos >= maxScroll - 1 || pos >= minNeeded) ?? chipStart;
  }
}

function syncScopeChipClip(): void {
  const bar = getEl("searchChips");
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

function syncRecentSearchChipReach(): void {
  const bar = getEl("recentSearches");
  if (!bar) return;
  // A row that slides sideways brings every chip into view, so none is held back.
  const slides = bar.ownerDocument.defaultView?.getComputedStyle(bar).overflowX !== "hidden";
  const row = bar.getBoundingClientRect();
  for (const chip of bar.querySelectorAll("[data-recent]")) {
    const box = chip.getBoundingClientRect();
    const fits =
      slides ||
      (box.left >= row.left - 0.5 &&
        box.right <= row.right + 0.5 &&
        box.top >= row.top - 0.5 &&
        box.bottom <= row.bottom + 0.5);
    chip.toggleAttribute("inert", !fits);
  }
}

function watchRecentSearchChips(bar: HTMLElement): void {
  if (recentSearchesObserver || typeof ResizeObserver !== "function") return;
  recentSearchesObserver = new ResizeObserver(syncRecentSearchChipReach);
  recentSearchesObserver.observe(bar);
}

function renderRecentSearches(): void {
  const bar = getEl("recentSearches");
  if (!bar) return;
  const recents = view.recents;
  bar.hidden = recents.length === 0;
  bar.replaceChildren(
    ...childNodes(
      recents.map((query) =>
        el(
          "button",
          { class: "chip", type: "button", "data-recent": query ?? "", title: query ?? "" },
          el("span", null, String(query ?? "")),
        ),
      ),
    ),
  );
  syncRecentSearchChipReach();
  watchRecentSearchChips(bar);
}

/** Saved views open from an empty search too; saving one needs a search to save. */
function showSavedViews(): void {
  const typed = Boolean(view.query.trim());
  const viewsSection = document.querySelector<HTMLElement>('[data-search="views"]');
  if (viewsSection) viewsSection.hidden = !typed && !view.views.length;
  for (const id of ["saveViewName", "saveViewButton"]) {
    const node = getEl(id);
    if (node) node.hidden = !typed;
  }
  const reset = getEl("resetViewsButton");
  if (reset) reset.hidden = !view.views.length;
}

function renderSavedViews(): void {
  const list = getEl("savedViewList");
  if (!list) return;
  showSavedViews();
  list.replaceChildren(
    ...childNodes(
      view.views.map((saved) =>
        el(
          "span",
          { class: "saved-view" },
          el(
            "a",
            { class: "chip", href: searchAddress(saved) ?? "", "data-view": saved.name ?? "" },
            String(saved.name ?? ""),
          ),
          el("button", { class: "chip", type: "button", "data-rename": saved.name ?? "" }, "Rename"),
        ),
      ),
    ),
  );
}

function renderState(phase: SearchStateKey): void {
  const block = getEl("searchState");
  if (!block) return;
  const copy = phase === "idle" ? { title: "" } : SEARCH_STATE_COPY[phase];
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
  const live = getEl("searchLive");
  if (live) live.textContent = block.hidden ? (getEl("searchCount")?.textContent ?? "") : copy.title;
}

/** All counts the unscoped view, which folds differently from a chosen scope. */
function allViewCount(groups: readonly SearchGroup<DisplayRow>[]) {
  return visibleCount(view.kinds.length && view.payload ? displaySearchGroups(view.payload) : groups);
}

function render(): void {
  const groups = view.payload ? displaySearchGroups(view.payload, view.kinds) : [];
  const shown = applyScope(groups, view.kinds);
  const phase: SearchStateKey = view.status === "ready" && !groups.length ? "no_match" : view.status;
  const scopeSection = document.querySelector<HTMLElement>('[data-search="scope"]');
  if (scopeSection) scopeSection.hidden = !groups.length;
  showSavedViews();

  const input = getInput("searchQuery");
  if (input && input.value !== view.query) input.value = view.query;

  const results = getEl("searchResults");
  if (results) {
    const active = document.activeElement;
    const HtmlElCtor = domView().HTMLElement;
    const focusKey =
      typeof HtmlElCtor === "function" && active instanceof HtmlElCtor && results.contains(active)
        ? (active.dataset.resultKey ?? null)
        : null;
    results.setAttribute("aria-busy", String(phase === "loading"));
    results.replaceChildren(
      ...childNodes(
        shown.map((group) =>
          el(
            "section",
            { "data-group": group.id ?? "", "aria-label": group.label ?? "" },
            "\n      ",
            el("h2", { class: "search-group-title" }, String(group.label ?? ""), " ", el("span", null, group.count)),
            "\n      ",
            el(
              "ul",
              null,
              group.rows.map((row) => resultRow(row, group)),
            ),
            "\n    ",
          ),
        ),
      ),
    );
    if (focusKey) {
      [...results.querySelectorAll<HTMLElement>("[data-result-key]")]
        .find((node) => node.dataset.resultKey === focusKey)
        ?.focus({ preventScroll: true });
    }
  }

  const total = getEl("searchCount");
  const count = visibleCount(shown);
  if (total) total.textContent = view.payload ? `${count} ${count === 1 ? "result" : "results"}` : "";
  renderPane(shown);
  renderChips(groups, allViewCount(groups));
  renderRecentSearches();
  renderState(phase);
}

function findRelations(query: string, signal?: AbortSignal): Promise<unknown> {
  const args = buildFindArguments(query);
  const params = new URLSearchParams({ query: args.query, contract: SEARCH_RELATIONS_VERSION });
  return readWithDeadline(
    async (innerSignal) => {
      const response = await sessionFetch(`/api/engine/find?${params}`, { signal: innerSignal });
      const payload: unknown = await response.json().catch((error: unknown) => {
        if (!(error instanceof SyntaxError) && errorName(error) !== "AbortError") {
          console.warn("Could not read the Search response", { status: response.status });
        }
        return null;
      });
      if (!response.ok) {
        throw Object.assign(new Error(`Search response ${response.status}`), { status: response.status, payload });
      }
      return payload;
    },
    signal ? { signal } : {},
  );
}

async function read({ push = true, signal }: { push?: boolean; signal?: AbortSignal } = {}): Promise<unknown> {
  const query = view.query;
  setDocFilters({ query, kinds: view.kinds });
  if (!queryIsSendable(query)) {
    searchReads.invalidate();
    if (push) pushAddress();
    view.status = "idle";
    view.payload = null;
    render();
    return;
  }
  view.status = "loading";
  if (push) view.payload = null;
  render();
  if (push) pushAddress();
  const activeClient = client;
  if (!activeClient) return;
  const searchRecords = !usesLegacyRelationScope(view.kinds);
  return searchReads.run(
    async ({ signal: innerSignal, read: step }) => {
      const payload = await step(
        activeClient.mode === "live" && !searchRecords
          ? findRelations(query, innerSignal)
          : activeClient.find(buildFindArguments(query), { signal: innerSignal, searchRecords }),
      );
      return validSearchRecords(payload) || validSearchPayload(payload)
        ? { status: "ready" as const, payload }
        : { status: "unknown" as const, payload: null };
    },
    {
      ...(signal ? { signal } : {}),
      success(result) {
        Object.assign(view, result);
        render();
      },
      failure(error) {
        view.status = classifySearchFailure(error);
        view.payload = null;
        render();
      },
    },
  );
}

/* ------------------------------------------------------------------ the address */

function pushAddress(): void {
  const address = searchAddress({ query: view.query, kinds: view.kinds });
  if (globalThis.history?.pushState) {
    globalThis.history.pushState({ q: view.query, kinds: [...view.kinds] }, "", address);
  }
}

function replaceAddress(): void {
  const address = searchAddress({ query: view.query, kinds: view.kinds });
  if (globalThis.history?.replaceState) {
    globalThis.history.replaceState({ q: view.query, kinds: [...view.kinds] }, "", address);
  }
}

/**
 * Back. The query and the chips are restored from the URL and the page
 * reads results for that query rather than reusing another query’s payload.
 */
function restoreFromAddress({ reread = true, query }: { reread?: boolean; query?: string | undefined } = {}) {
  clearTimeout(idleTimer);
  const address = parseSearchAddress(globalThis.location?.search || "");
  if (view.query !== (query ?? address.query)) view.payload = null;
  view.query = query ?? address.query;
  view.kinds = [...address.kinds];
  if (query !== undefined) replaceAddress();
  if (reread) void read({ push: false });
  else render();
  return address;
}

/* ------------------------------------------------------------------ the wiring */

function rememberQuery(query: string): void {
  if (savedViewActor && queryIsSendable(query)) {
    view.recents = recordRecentSearch(storage, query, savedViewActor, view.recents);
  }
}

function wireSavedViews(): void {
  getEl("saveViewButton")?.addEventListener("click", () => {
    const name = getInput("saveViewName")?.value ?? "";
    // No verb is sent. There is none to send.
    view.views = writeSavedViews(
      storage,
      saveView(view.views, { name, query: view.query, kinds: view.kinds }),
      savedViewActor,
    );
    const field = getInput("saveViewName");
    if (field) field.value = "";
    renderSavedViews();
  });

  getEl("savedViewList")?.addEventListener("click", (event) => {
    const target = event.target;
    const ElCtor = domView().Element;
    if (typeof ElCtor !== "function" || !(target instanceof ElCtor)) return;
    const rename = target.closest<HTMLElement>("[data-rename]");
    if (rename) {
      event.preventDefault();
      const currentName = rename.dataset.rename ?? "";
      const next = globalThis.prompt?.("New name for this saved view", currentName);
      if (typeof next === "string") {
        view.views = writeSavedViews(storage, renameView(view.views, currentName, next), savedViewActor);
      }
      const list = getEl("savedViewList");
      if (list) {
        [...list.children].forEach((row, index) => {
          const saved = view.views[index];
          const link = row.querySelector<HTMLAnchorElement>("[data-view]");
          const renameBtn = row.querySelector<HTMLElement>("[data-rename]");
          if (!saved || !link || !renameBtn) return;
          link.textContent = saved.name;
          link.dataset.view = saved.name;
          link.href = searchAddress(saved);
          renameBtn.dataset.rename = saved.name;
        });
      }
      return;
    }
    const open = target.closest<HTMLElement>("[data-view]");
    if (!open) return;
    event.preventDefault();
    const saved = view.views.find((entry) => entry.name === open.dataset.view);
    if (!saved) return;
    view.query = saved.query;
    view.kinds = [...saved.kinds];
    rememberQuery(view.query);
    void read({ push: true });
  });

  getEl("resetViewsButton")?.addEventListener("click", () => {
    view.views = writeSavedViews(storage, Object.freeze([]), savedViewActor);
    renderSavedViews();
    // Reset leaves with the last view, so focus moves to where the next one is named.
    const nameInput = getInput("saveViewName");
    (nameInput?.hidden ? getInput("searchQuery") : nameInput)?.focus();
  });
}

function wire(): void {
  getEl("searchForm")?.addEventListener("submit", (event) => {
    event.preventDefault();
    view.query = getInput("searchQuery")?.value ?? "";
    clearTimeout(idleTimer);
    rememberQuery(view.query);
    void read({ push: true });
  });

  // Typing invalidates the current answer immediately, then reads once idle.
  getEl("searchQuery")?.addEventListener("input", () => {
    view.query = getInput("searchQuery")?.value ?? "";
    replaceAddress();
    searchReads.invalidate();
    setDocFilters({ query: view.query });
    if (idleTimer) clearTimeout(idleTimer);
    view.payload = null;
    view.status = "idle";
    if (!view.query.trim()) {
      void read({ push: false });
      return;
    }
    render();
    // eslint-disable-next-line no-restricted-syntax -- Search keeps one 300ms debounce and cancels its predecessor.
    idleTimer = setTimeout(() => {
      void read({ push: false });
    }, IDLE_REREAD_MS);
  });

  // A click on a result selects it into the pane; Enter, a double-click or a modified click opens the record.
  getEl("searchResults")?.addEventListener("click", (event) => {
    const target = event.target;
    const ElCtor = domView().Element;
    if (typeof ElCtor !== "function" || !(target instanceof ElCtor)) return;
    const title = target.closest<HTMLAnchorElement>(".search-row h3 a");
    if (
      !title ||
      event.detail === 0 ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    if (event.detail > 1) {
      globalThis.location.assign(title.href);
      return;
    }
    const key = title.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey;
    if (key && key !== view.selected) selectResult(key);
  });
  for (const id of ["searchPane", "searchSheet"]) {
    getEl(id)?.addEventListener("click", (event) => {
      const target = event.target;
      const ElCtor = domView().Element;
      if (typeof ElCtor === "function" && target instanceof ElCtor && target.closest("[data-pane-close]")) closePane();
    });
  }
  getEl("searchBody")?.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && view.selected) {
      event.preventDefault();
      closePane();
    }
  });
  getEl("searchSheet")?.addEventListener("cancel", (event) => {
    event.preventDefault();
    closePane();
  });
  globalThis.matchMedia?.(TOUCH_LAYOUT).addEventListener?.("change", () => render());

  getEl("recentSearches")?.addEventListener("click", (event) => {
    const target = event.target;
    const ElCtor = domView().Element;
    if (typeof ElCtor !== "function" || !(target instanceof ElCtor)) return;
    const chip = target.closest<HTMLElement>("[data-recent]");
    if (!chip) return;
    view.query = chip.dataset.recent ?? "";
    clearTimeout(idleTimer);
    rememberQuery(view.query);
    void read({ push: true });
    getInput("searchQuery")?.focus();
  });

  globalThis.addEventListener?.("resize", syncScopeChipClip);
  getEl("searchChips")?.addEventListener("scroll", syncScopeChipClip, { passive: true });
  getEl("searchChips")?.addEventListener("focusin", (event) => {
    const target = event.target;
    const ElCtor = domView().Element;
    if (typeof ElCtor !== "function" || !(target instanceof ElCtor)) return;
    const chip = target.closest<HTMLElement>(".chip");
    const bar = getEl("searchChips");
    if (!chip || !bar) return;
    revealScopeChip(bar, chip);
    syncScopeChipClip();
  });
  getEl("searchChips")?.addEventListener("click", (event) => {
    const target = event.target;
    const ElCtor = domView().Element;
    if (typeof ElCtor !== "function" || !(target instanceof ElCtor)) return;
    const chip = target.closest<HTMLElement>("[data-chip], [data-chip-all]");
    const bar = getEl("searchChips");
    if (!chip || !bar) return;
    // A chip hides rows from the answer already in hand. Nothing is re-read and
    // the outgoing argument object is untouched.
    const available = [...bar.querySelectorAll<HTMLElement>("[data-chip]")].map((node) => node.dataset.chip ?? "");
    view.kinds = chip.dataset.chip ? toggleSearchScope(view.kinds, chip.dataset.chip, available) : [];
    replaceAddress();
    render();
  });

  wireSavedViews();
  globalThis.addEventListener?.("popstate", () => restoreFromAddress({ reread: true }));
}

/** Reading `localStorage` itself throws when the browser blocks storage. */
function browserStorage(): Storage | null {
  try {
    return globalThis.localStorage || null;
  } catch (error) {
    const name = errorName(error);
    if (name !== "SecurityError" && name !== "QuotaExceededError") {
      console.warn("Could not access Search storage", { name });
    }
    return null;
  }
}

/**
 * Mount the Search tab. `storageImpl` is injectable so a test can watch every
 * key this surface writes and assert that the workspace preference key is never
 * one of them.
 */
export function mountSearch({
  client: searchClient,
  storage: storageImpl,
}: {
  client: SearchClient;
  storage?: SearchStorage | null;
}) {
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
  const identity: Promise<{ actor?: { slug?: string | null } | null }> = boundary
    ? boundary.verify()
    : Promise.resolve({ actor: { slug: searchClient.selfActor ?? null } });
  void identity
    .then((session) => {
      if (boundary?.revoked) return;
      savedViewActor = session.actor?.slug ?? null;
      view.views = readSavedViews(storage, savedViewActor);
      view.recents = readRecentSearches(storage, savedViewActor);
      renderSavedViews();
      renderRecentSearches();
    })
    .catch((error: unknown) => {
      const status = errorStatus(error);
      if (!boundary?.revoked && errorName(error) !== "AbortError" && status !== 401 && status !== 403) {
        console.warn("Could not load saved Search preferences", { name: errorName(error) });
      }
    });
  globalThis.addEventListener?.(
    "doctorcre-session-invalidated",
    () => {
      savedViewActor = null;
      view.views = [];
      view.recents = [];
      view.query = "";
      view.payload = null;
      view.status = "idle";
      view.questions.clear();
      lastPaneKey = null;
      searchReads.invalidate();
      clearTimeout(idleTimer);
      renderSavedViews();
      renderRecentSearches();
      render();
    },
    { once: true },
  );
  renderSavedViews();
  renderRecentSearches();
  const note = getEl("savedViewNote");
  if (note) note.textContent = SAVED_VIEW_SENTENCE;
  const typedQuery = getInput("searchQuery")?.value ?? "";
  wire();
  const liveRefresh = mountLiveRefresh({
    document,
    subscribe: subscribeLive,
    keys: ["search"],
    refresh: ({ signal }) => read(signal ? { push: false, signal } : { push: false }),
    shouldRefresh: () => queryIsSendable(view.query),
  });
  mountAutoRefresh({
    document,
    window: globalThis.window,
    refresh: liveRefresh.refresh,
    shouldRefresh: () => Boolean(view.query),
    periodic: false,
  });
  const address = restoreFromAddress({ reread: false, query: typedQuery || undefined });
  void liveRefresh.refresh();
  return { view, address };
}
