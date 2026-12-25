import { useEffect, useMemo, useRef, useState } from "react";
import { recordViews } from "../../../shared/relationships-core-wire.ts";
import { SEARCH_RECORDS_VERSION, type SearchRecordsResponse } from "../../../shared/search.ts";
import { readSearchRecords } from "./directory-readers.ts";
import { Icon, icons } from "./doc-chat-icons.tsx";
import { openDoc } from "./doc-companion.ts";
import { createBoundedRoot } from "./error-boundary.tsx";
import { reportAppFailure } from "./failure-report.ts";
import { ACTOR_LABEL, PHASE_BY_SLUG, phaseLabel } from "./js/client.ts";
import { createCurrentRead, fetchRead } from "./js/current-read.ts";
import { sessionFetch } from "./js/private-session.ts";
import { relationshipNetworkFixture } from "./js/relationship-network-fixture.ts";
import { relationshipsHref } from "./js/routes.ts";
import { isTextEntry } from "./keyboard-input.ts";
import { type IconName, icon } from "./primitives/icons.ts";
import { openQuickAddDealForm } from "./quick-add.ts";
import {
  clearRecents,
  type RecentKind,
  recentDestinations,
  rememberDestination as remember,
} from "./switcher-history.ts";

type RecordKind = RecentKind;
type RecordDestination = {
  id: string;
  label: string;
  meta?: string | undefined;
  kind: RecordKind;
  href: string;
};
type ActionDestination = { id: string; label: string; kind: "Action"; run: () => void };
type Destination = RecordDestination | ActionDestination;
type Filter = RecordKind | "All";
type SearchStatus = "idle" | "loading" | "ready" | "error";
type SearchState = {
  status: SearchStatus;
  query: string;
  items: RecordDestination[];
};

export type QuickSwitcherSearch = (query: string, options?: { signal?: AbortSignal }) => Promise<unknown>;

type Options = {
  opener: HTMLElement;
  newDeal?: (() => void) | undefined;
  pages: { label: string; href: string }[];
  search: QuickSwitcherSearch;
};

const MIN_QUERY_LENGTH = 2;
const MAX_QUERY_LENGTH = 200;
const SEARCH_DEBOUNCE_MS = 180;
const EMAIL_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const FILTER_OPTIONS: readonly Filter[] = ["All", "Deal", "Contact", "File", "Email", "Page"];
const ROLE_LABELS: Readonly<Record<"client" | "lead" | "vendor", string>> = {
  client: "Client",
  lead: "Lead",
  vendor: "Vendor",
};
const IDLE_SEARCH: SearchState = { status: "idle", query: "", items: [] };

const resultCount = (count: number) => `${count} ${count === 1 ? "result" : "results"}`;
const nameKey = (name: string) => name.trim().replace(/\s+/g, " ").toLocaleLowerCase();

function formatEmailDate(value: string | null): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value ?? "");
  if (!match) return null;
  const month = EMAIL_MONTHS[Number(match[2]) - 1];
  const day = Number(match[3]);
  return month && day >= 1 && day <= 31 ? `${month} ${day}, ${match[1]}` : null;
}

function dealMeta(phase: string | null, owner: string): string | undefined {
  const phaseText = phase === "dead" ? "Lost" : phase ? phaseLabel(PHASE_BY_SLUG[phase] ?? phase) : "";
  const ownerText = ACTOR_LABEL[owner] ?? "";
  const joined = [phaseText, ownerText].filter(Boolean).join(" · ");
  return joined || undefined;
}

function partyHref(row: { id: string; roles: readonly ("client" | "lead" | "vendor")[]; lead_id: string | null }) {
  if (row.roles.includes("client")) return `/clients?record=${encodeURIComponent(row.id)}`;
  if (row.roles.includes("vendor")) return `/vendors?record=${encodeURIComponent(row.id)}`;
  if (row.lead_id) return `/leads?lead=${encodeURIComponent(row.lead_id)}`;
  const context = row.roles.includes("lead") ? "lead" : "contact";
  return relationshipsHref({ kind: "party", id: row.id, context }, recordViews[context]);
}

function pageName(href: string) {
  if (href.startsWith("/leads?")) return "Leads";
  if (href.startsWith("/clients?")) return "Clients";
  if (href.startsWith("/vendors?")) return "Vendors";
  return "Relationships";
}

function disambiguateSameNameGroup(sameName: RecordDestination[]): void {
  const byMeta = new Map<string, RecordDestination[]>();
  for (const item of sameName) {
    const detail = item.meta || `in ${pageName(item.href)}`;
    if (!item.meta) item.meta = detail;
    const key = nameKey(detail);
    const list = byMeta.get(key);
    if (list) list.push(item);
    else byMeta.set(key, [item]);
  }
  for (const duplicates of byMeta.values()) {
    if (duplicates.length < 2) continue;
    for (const [index, item] of duplicates.entries()) {
      item.meta = `${item.meta} · ${index + 1} of ${duplicates.length}`;
    }
  }
}

function disambiguateParties(items: RecordDestination[]): void {
  const byName = new Map<string, RecordDestination[]>();
  for (const item of items) {
    const key = nameKey(item.label);
    const list = byName.get(key);
    if (list) list.push(item);
    else byName.set(key, [item]);
  }
  for (const sameName of byName.values()) {
    if (sameName.length > 1) disambiguateSameNameGroup(sameName);
  }
}

export function searchResultDestinations(payload: unknown): RecordDestination[] | null {
  const records = readSearchRecords(payload);
  if (!records) return null;

  const deals: RecordDestination[] = records.deals.map((deal) => ({
    id: `deal:${deal.id}`,
    label: deal.name,
    meta: dealMeta(deal.phase, deal.owner),
    kind: "Deal",
    href: `/deals?deal=${encodeURIComponent(deal.id)}`,
  }));

  const parties: RecordDestination[] = records.parties.map((party) => {
    const roles = party.roles.map((role) => ROLE_LABELS[role]).join(", ");
    const meta = [roles, party.city].filter(Boolean).join(" · ") || undefined;
    return {
      id: `party:${party.id}`,
      label: party.name,
      meta,
      kind: "Contact",
      href: partyHref(party),
    };
  });
  disambiguateParties(parties);

  const files: RecordDestination[] = (records.files ?? []).map((file) => ({
    id: `file:${file.id}`,
    label: file.name,
    meta: file.deal_name,
    kind: "File",
    href: `/deals?${new URLSearchParams({ deal: file.deal_id, document: file.id })}`,
  }));

  const emails: RecordDestination[] = (records.emails ?? []).map((email) => {
    const date = formatEmailDate(email.received_at);
    return {
      id: `email:${email.id}`,
      label: email.subject,
      meta: [email.deal_name, date].filter(Boolean).join(" · "),
      kind: "Email",
      href: `/deals?${new URLSearchParams({ deal: email.deal_id, tab: "activity", email: email.id })}`,
    };
  });

  return [...deals, ...parties, ...files, ...emails];
}

export async function searchQuickSwitcherLive(
  query: string,
  { signal }: { signal?: AbortSignal } = {},
): Promise<unknown> {
  const params = new URLSearchParams({ query });
  const response = await fetchRead(
    `/api/engine/find?${params}`,
    { headers: { "x-doctorcre-search": SEARCH_RECORDS_VERSION }, ...(signal ? { signal } : {}) },
    { fetchImpl: sessionFetch, timeoutMs: 10_000 },
  );
  if (!response.ok) throw Object.assign(Error(`Search response ${response.status}`), { status: response.status });
  return response.json();
}

type FixtureSeedDeal = {
  id: string;
  name: string;
  phase?: string | null;
  owner?: string | null;
  market?: string | null;
};
let fixtureBoardCache: FixtureSeedDeal[] | null = null;

const FIXTURE_DEAL_ADDRESSES: Readonly<Record<string, string>> = {
  d01: "100 Demo Plaza, Demo City",
  d02: "200 Example Bay Blvd, Example Bay",
  d03: "300 Sample Point Pkwy, Sample Point",
};
const FIXTURE_PARTY_PHONES: Readonly<Record<string, string>> = {
  "demo-client": "555-0101",
  "demo-lender": "555-0102",
  "demo-lead": "555-0103",
};
const FIXTURE_FILES: readonly SearchRecordsResponse["files"][number][] = [
  { id: "demo-file-loi", name: "Demo Lease LOI.pdf", deal_id: "d01", deal_name: "Demo Dental North" },
  { id: "demo-file-plan", name: "Demo Site Plan.pdf", deal_id: "d03", deal_name: "Demo Therapy Group" },
];
const FIXTURE_EMAILS: readonly NonNullable<SearchRecordsResponse["emails"]>[number][] = [
  {
    id: "demo-email-terms",
    subject: "Demo counteroffer terms",
    received_at: "2026-01-14T15:30:00.000Z",
    deal_id: "d01",
    deal_name: "Demo Dental North",
  },
  {
    id: "demo-email-tour",
    subject: "Demo site tour schedule",
    received_at: "2026-01-13T11:05:00.000Z",
    deal_id: "d03",
    deal_name: "Demo Therapy Group",
  },
];

function parseFixtureBoardDeals(payload: unknown): FixtureSeedDeal[] {
  if (typeof payload !== "object" || payload === null || !("deals" in payload) || !Array.isArray(payload.deals)) {
    return [];
  }
  const rows: FixtureSeedDeal[] = [];
  for (const deal of payload.deals) {
    if (typeof deal !== "object" || deal === null) continue;
    const id: unknown = Reflect.get(deal, "id");
    const name: unknown = Reflect.get(deal, "name");
    if (typeof id !== "string" || typeof name !== "string") continue;
    const phase: unknown = Reflect.get(deal, "phase");
    const owner: unknown = Reflect.get(deal, "owner");
    const market: unknown = Reflect.get(deal, "market");
    rows.push({
      id,
      name,
      phase: typeof phase === "string" ? phase : null,
      owner: typeof owner === "string" ? owner : null,
      market: typeof market === "string" ? market : null,
    });
  }
  return rows;
}

function matchFixtureDeals(deals: readonly FixtureSeedDeal[], needle: string): SearchRecordsResponse["deals"] {
  return deals
    .filter((deal) => {
      const address = (FIXTURE_DEAL_ADDRESSES[deal.id] ?? "").toLocaleLowerCase();
      return (
        deal.name.toLocaleLowerCase().includes(needle) ||
        (deal.market ?? "").toLocaleLowerCase().includes(needle) ||
        address.includes(needle)
      );
    })
    .slice(0, 15)
    .map((deal) => ({
      id: deal.id,
      name: deal.name,
      phase: deal.phase ?? null,
      owner: deal.owner ?? "joe",
    }));
}

function matchFixtureParties(needle: string, digits: string, phoneLookup: boolean): SearchRecordsResponse["parties"] {
  const parties: SearchRecordsResponse["parties"] = [];
  const seen = new Set<string>();
  for (const node of relationshipNetworkFixture().nodes) {
    if (node.kind === "deal" || node.contact_state === "retired") continue;
    const id = node.record_id || node.id;
    if (seen.has(id)) continue;
    const phoneDigits = (FIXTURE_PARTY_PHONES[id] ?? "").replace(/[^0-9]/g, "");
    const matches =
      node.name.toLocaleLowerCase().includes(needle) ||
      node.territory.toLocaleLowerCase().includes(needle) ||
      (phoneLookup && phoneDigits.includes(digits));
    if (!matches) continue;
    seen.add(id);
    const roles: ("client" | "lead" | "vendor")[] =
      node.kind === "client" || node.kind === "lead" || node.kind === "vendor" ? [node.kind] : [];
    parties.push({
      id,
      kind: "company",
      name: node.name,
      city: node.territory || null,
      lead_id: node.kind === "lead" ? id : null,
      roles,
      deals: [],
    });
    if (parties.length >= 15) break;
  }
  return parties;
}

export async function searchQuickSwitcherFixture(
  query: string,
  { signal }: { signal?: AbortSignal } = {},
): Promise<SearchRecordsResponse> {
  if (signal?.aborted) throw Object.assign(Error("Aborted"), { name: "AbortError" });
  if (!fixtureBoardCache) {
    const response = await fetch("/data/board-seed.json", signal ? { signal } : undefined);
    if (!response.ok) throw Error(`Fixture seed unavailable (${response.status})`);
    fixtureBoardCache = parseFixtureBoardDeals(await response.json());
  }
  const needle = query.trim().toLocaleLowerCase();
  const digits = needle.replace(/[^0-9]/g, "");
  const phoneLookup = /^[0-9+\-().\s]+$/.test(needle) && digits.length >= 4 && digits.length <= 15;
  const deals = matchFixtureDeals(fixtureBoardCache, needle);
  const parties = matchFixtureParties(needle, digits, phoneLookup);
  const files = FIXTURE_FILES.filter((file) => file.name.toLocaleLowerCase().includes(needle));
  const emails = FIXTURE_EMAILS.filter((email) => email.subject.toLocaleLowerCase().includes(needle));
  return { schema_version: SEARCH_RECORDS_VERSION, deals, parties, files, emails };
}

function themeActionLabel() {
  return document.documentElement.getAttribute("data-theme") === "dark" ? "Light mode" : "Dark mode";
}

function flipTheme() {
  document.querySelector<HTMLButtonElement>('[data-pref="theme"]')?.click();
}

function switcherActions(newDeal: () => void): ActionDestination[] {
  return [
    { id: "action:new-deal", label: "New deal", kind: "Action", run: newDeal },
    { id: "action:ask-doc", label: "Ask Doc", kind: "Action", run: () => openDoc("/doc-chats") },
    { id: "action:theme", label: themeActionLabel(), kind: "Action", run: flipTheme },
  ];
}

const isAction = (item: Destination): item is ActionDestination => item.kind === "Action";

const destinationIcon = { Deal: "board", Email: "mail", Page: "pane", Action: "spark" } satisfies Record<
  Exclude<Destination["kind"], "Contact" | "File">,
  IconName
>;

function SwitcherIcon({ name }: { name: IconName }) {
  return (
    <i
      className="quick-switcher-icon"
      aria-hidden="true"
      ref={(node) => {
        node?.replaceChildren(icon(name));
      }}
    />
  );
}

function DestinationIcon({ kind }: { kind: Destination["kind"] }) {
  if (kind === "Contact") return <Icon path={icons.person} />;
  if (kind === "File") return <Icon path={icons.file} />;
  return <SwitcherIcon name={destinationIcon[kind]} />;
}

function switcherStatus({
  trimmed,
  kind,
  searchState,
  count,
}: {
  trimmed: string;
  kind: Filter;
  searchState: SearchState;
  count: number;
}): string {
  if (!trimmed) {
    return "Type to search deals, contacts, addresses, phones, files, or emails.";
  }
  if (kind === "Page") {
    return count ? resultCount(count) : "No matches. Try a page name.";
  }
  if (trimmed.length < MIN_QUERY_LENGTH) {
    return "Type at least 2 characters to search records.";
  }
  if (searchState.status === "loading" || searchState.query !== trimmed) {
    return "Loading…";
  }
  if (searchState.status === "error") {
    return "Search unavailable.";
  }
  return count ? resultCount(count) : "No matches. Try a deal, contact, address, phone, file, or email.";
}

export function openQuickSwitcher({ opener, pages, search, newDeal }: Options) {
  if (document.querySelector("[data-quick-switcher]")) return;
  const dialog = document.createElement("dialog");
  dialog.dataset.quickSwitcher = "";
  dialog.className = "quick-switcher";
  dialog.setAttribute("aria-label", "Quick switcher");
  document.body.append(dialog);
  const root = createBoundedRoot(dialog, "quick-switcher");
  let retired = false;
  const close = () => {
    if (retired) return;
    retired = true;
    dialog.close();
    root.unmount();
    dialog.remove();
    window.removeEventListener("doctorcre-session-invalidated", revoke);
    opener.focus();
  };
  const revoke = () => {
    clearRecents();
    close();
  };
  window.addEventListener("doctorcre-session-invalidated", revoke, { once: true });
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) {
      const bounds = dialog.getBoundingClientRect();
      if (
        event.clientX < bounds.left ||
        event.clientX > bounds.right ||
        event.clientY < bounds.top ||
        event.clientY > bounds.bottom
      )
        close();
    }
  });
  root.render(<Switcher newDeal={newDeal} pages={pages} search={search} close={close} />);
  dialog.showModal();
}

const RECORD_GROUPS: readonly { kind: Exclude<RecordKind, "Page">; label: string }[] = [
  { kind: "Deal", label: "Deals" },
  { kind: "Contact", label: "Contacts" },
  { kind: "File", label: "Files" },
  { kind: "Email", label: "Emails" },
];

function buildSwitcherGroups({
  normalized,
  kind,
  recents,
  pageItems,
  matchingPages,
  matchingActions,
  serverItems,
}: {
  normalized: string;
  kind: Filter;
  recents: readonly RecordDestination[];
  pageItems: readonly RecordDestination[];
  matchingPages: readonly RecordDestination[];
  matchingActions: readonly ActionDestination[];
  serverItems: readonly RecordDestination[];
}): { label: string; items: readonly Destination[] }[] {
  if (!normalized) {
    if (kind === "All") {
      return [
        { label: "Recent", items: recents },
        { label: "Pages", items: pageItems.filter((page) => !recents.some((recent) => recent.id === page.id)) },
        { label: "Actions", items: matchingActions },
      ];
    }
    if (kind === "Page") return [{ label: "Pages", items: pageItems }];
    return [{ label: "Recent", items: recents.filter((item) => item.kind === kind) }];
  }
  const recordGroups = RECORD_GROUPS.filter((group) => kind === "All" || kind === group.kind).map((group) => ({
    label: group.label,
    items: serverItems.filter((item) => item.kind === group.kind),
  }));
  return [
    ...recordGroups,
    ...(kind === "All" || kind === "Page" ? [{ label: "Pages", items: matchingPages }] : []),
    { label: "Actions", items: matchingActions },
  ];
}

function Switcher({
  pages,
  search,
  close,
  newDeal = () => openQuickAddDealForm({ kind: "deal" }),
}: Omit<Options, "opener"> & { close: () => void }) {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<Filter>("All");
  const [active, setActive] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [searchState, setSearchState] = useState<SearchState>(IDLE_SEARCH);
  const input = useRef<HTMLInputElement>(null);
  const reads = useRef<ReturnType<typeof createCurrentRead> | null>(null);
  reads.current ??= createCurrentRead({ timeoutMs: 10_000 });
  const loaded = useRef<{ query: string; attempt: number } | null>(null);
  const lastAttempt = useRef(0);

  const pageItems = useMemo<RecordDestination[]>(
    () => pages.map((page) => ({ ...page, id: `page:${page.href}`, kind: "Page" as const })),
    [pages],
  );
  const recents = useMemo<RecordDestination[]>(() => recentDestinations(pages), [pages]);

  const trimmed = query.trim();
  const normalized = trimmed.toLocaleLowerCase();
  const needsServer = trimmed.length >= MIN_QUERY_LENGTH && kind !== "Page";

  useEffect(() => {
    input.current?.focus();
    const currentReads = reads.current;
    return () => {
      currentReads?.dispose();
    };
  }, []);

  useEffect(() => {
    const currentReads = reads.current;
    if (!currentReads) return;
    if (trimmed.length < MIN_QUERY_LENGTH) {
      currentReads.invalidate();
      loaded.current = null;
      setSearchState(IDLE_SEARCH);
      return;
    }
    if (!needsServer) return;
    if (loaded.current?.query === trimmed && loaded.current.attempt === attempt) return;

    const immediate = attempt !== lastAttempt.current;
    lastAttempt.current = attempt;
    loaded.current = null;
    setSearchState({ status: "loading", query: trimmed, items: [] });
    const run = () => {
      void currentReads.run(({ signal }) => search(trimmed, { signal }), {
        success(payload) {
          const items = searchResultDestinations(payload);
          if (items === null) {
            reportAppFailure("Could not read Quick Switcher search results.", Error("Invalid search payload"));
            setSearchState({ status: "error", query: trimmed, items: [] });
            return;
          }
          loaded.current = { query: trimmed, attempt };
          setSearchState({ status: "ready", query: trimmed, items });
        },
        failure() {
          setSearchState({ status: "error", query: trimmed, items: [] });
        },
      });
    };

    const delay = immediate ? 0 : SEARCH_DEBOUNCE_MS;
    // eslint-disable-next-line no-restricted-syntax -- Debounce quick switcher search queries; cleared on input change or unmount.
    const timer = globalThis.setTimeout(run, delay);
    return () => {
      globalThis.clearTimeout(timer);
      currentReads.invalidate();
    };
  }, [trimmed, needsServer, attempt, search]);

  const matchingPages = useMemo(
    () =>
      !normalized
        ? pageItems
        : pageItems.filter((item) => `${item.label} page`.toLocaleLowerCase().includes(normalized)),
    [pageItems, normalized],
  );
  const matchingActions = useMemo(
    () =>
      kind === "All"
        ? switcherActions(newDeal).filter(
            (action) => !normalized || action.label.toLocaleLowerCase().includes(normalized),
          )
        : [],
    [kind, normalized, newDeal],
  );

  const serverItems =
    trimmed.length >= MIN_QUERY_LENGTH && searchState.status === "ready" && searchState.query === trimmed
      ? searchState.items
      : [];

  const groups = buildSwitcherGroups({
    normalized,
    kind,
    recents,
    pageItems,
    matchingPages,
    matchingActions,
    serverItems,
  });

  const results = groups.flatMap((group) => group.items);
  const activeIndex = Math.max(
    0,
    results.findIndex((item) => item.id === active),
  );
  const selected = results[activeIndex];
  const selectedId = selected?.id;

  useEffect(() => {
    if (selectedId) document.getElementById(`quick-option-${activeIndex}`)?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, selectedId]);

  const choose = (item: Destination) => {
    if (isAction(item)) {
      close();
      item.run();
      return;
    }
    remember({ id: item.id, label: item.label, kind: item.kind, href: item.href });
    close();
    if (item.href === "/doc-chats") openDoc(item.href);
    else location.assign(item.href);
  };

  const option = (item: Destination, index: number) => (
    <div
      key={item.id}
      id={`quick-option-${index}`}
      role="option"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !isTextEntry(event.nativeEvent)) choose(item);
      }}
      aria-selected={index === activeIndex}
      onPointerMove={() => setActive(item.id)}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => choose(item)}
    >
      <DestinationIcon kind={item.kind} />
      <span className="quick-switcher-text">
        <span className="quick-switcher-label">{item.label}</span>
        {"meta" in item && item.meta ? (
          <>
            {" "}
            <span className="quick-switcher-meta">{item.meta}</span>
          </>
        ) : null}
      </span>
      {isAction(item) ? null : (
        <>
          {" "}
          <small>{item.kind}</small>
        </>
      )}
    </div>
  );

  let offset = 0;
  const canTryAgain = needsServer && searchState.status === "error" && searchState.query === trimmed;

  return (
    <div className="quick-switcher-content">
      <header>
        <label className="quick-switcher-field">
          <SwitcherIcon name="search" />
          <input
            ref={input}
            id="quick-input"
            role="combobox"
            aria-label="Jump to"
            autoComplete="off"
            maxLength={MAX_QUERY_LENGTH}
            placeholder="Jump to…"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls="quick-results"
            aria-activedescendant={selected ? `quick-option-${activeIndex}` : undefined}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(undefined);
            }}
            onKeyDown={(event) => {
              if (isTextEntry(event.nativeEvent)) return;
              if ((event.key === "ArrowDown" || event.key === "ArrowUp") && results.length > 0) {
                event.preventDefault();
                const next = (activeIndex + (event.key === "ArrowDown" ? 1 : -1) + results.length) % results.length;
                setActive(results[next]?.id);
              } else if (event.key === "Enter" && selected) {
                event.preventDefault();
                choose(selected);
              }
            }}
          />
        </label>
        <button type="button" aria-label="Close quick switcher" onClick={close}>
          <SwitcherIcon name="close" />
        </button>
      </header>
      <fieldset className="quick-switcher-filters" aria-label="Destination kind">
        {FILTER_OPTIONS.map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={kind === value}
            onClick={() => {
              setKind(value);
              setActive(undefined);
              input.current?.focus();
            }}
          >
            {value === "All" ? "All" : `${value}s`}
          </button>
        ))}
      </fieldset>
      <div className="quick-switcher-status">
        <p role="status">{switcherStatus({ trimmed, kind, searchState, count: results.length })}</p>
        {canTryAgain && (
          <button
            type="button"
            onClick={() => {
              setAttempt((value) => value + 1);
              input.current?.focus();
            }}
          >
            Retry
          </button>
        )}
      </div>
      <div id="quick-results" role="listbox" aria-label="Destinations">
        {groups.map(({ label, items }) => {
          if (!items.length) return null;
          const options = items.map((item, index) => option(item, offset + index));
          offset += items.length;
          return (
            <fieldset key={label} className="quick-switcher-group">
              <legend>{label}</legend>
              {options}
            </fieldset>
          );
        })}
      </div>
      <footer>
        <a href={trimmed ? `/search?q=${encodeURIComponent(trimmed)}` : "/search"}>
          Search all records <SwitcherIcon name="right" />
        </a>
        <div className="quick-switcher-keys">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> Move
          </span>
          <span>
            <kbd>↵</kbd> Open
          </span>
          <span>
            <kbd>Esc</kbd> Close
          </span>
        </div>
      </footer>
    </div>
  );
}
