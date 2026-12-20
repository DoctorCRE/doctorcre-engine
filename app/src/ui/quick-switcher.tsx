import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Icon, icons } from "./doc-chat-icons";
import { openDoc } from "./doc-companion.ts";
import { reportAppFailure } from "./failure-report.ts";
import { fixtureInboxRpc } from "./home/fixture";
import { createInboxClient, parseSnapshot } from "./home/inbox";
import { recordRoutes } from "./home/routes";
import type { NavigationItem } from "./js/routes.ts";
import { isTextEntry } from "./keyboard-input";
import { type IconName, icon } from "./primitives/icons";
import { openQuickAddDealForm } from "./quick-add";
import { clearRecents, recentIds, rememberDestination as remember } from "./switcher-history";

type RecordKind = "Deal" | "Contact" | "Task" | "Page";
type RecordDestination = { id: string; label: string; kind: RecordKind; href: string; searchLabel?: string };
type ActionDestination = { id: string; label: string; kind: "Action"; run: () => void };
type Destination = RecordDestination | ActionDestination;
type Sources = { board: unknown; network: unknown; inbox: unknown };
type Source = keyof Sources;
type Filter = RecordKind | "All";
type ReadState = {
  pending: boolean;
  items: RecordDestination[];
  unavailable: Source[];
  inboxTruncated: boolean;
};
const loading: ReadState = { pending: true, items: [], unavailable: [], inboxTruncated: false };
const sourceLabels = { board: "deals", network: "contacts", inbox: "Home tasks" };
const sourceList = new Intl.ListFormat("en");
const relevantSources: Record<Filter, Source[]> = {
  All: ["board", "network", "inbox"],
  Deal: ["board"],
  Contact: ["network"],
  Task: ["board", "inbox"],
  Page: [],
};
type Options = {
  opener: HTMLElement;
  newDeal?: (() => void) | undefined;
  pages: NavigationItem[];
  read: (publish: (sources: Sources) => void) => Promise<Sources>;
};
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const recordPages: Record<string, (id: string) => string> = {
  lead: (id) => `/leads?lead=${encodeURIComponent(id)}`,
  client: (id) => `/clients?record=${encodeURIComponent(id)}`,
  vendor: (id) => `/vendors?record=${encodeURIComponent(id)}`,
};
const resultCount = (count: number) => `${count} ${count === 1 ? "result" : "results"}`;
const nameKey = (name: string) => name.trim().replace(/\s+/g, " ").toLocaleLowerCase();
const internalTask = (what: string) => /^\s*enrich\s*:/i.test(what);

function taskLabel(what: string, record: unknown) {
  if (!text(record)) return what;
  const name = nameKey(record);
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const mention = new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}])${escapedName}(?![\p{L}\p{M}\p{N}])`, "u");
  const parts = what.split(" · ");
  const keys = parts.map(nameKey);
  const firstName = keys.indexOf(name);
  if (firstName === -1) return mention.test(nameKey(what)) ? what : `${what} · ${record}`;

  const nameInTask = keys.some((key) => key !== name && mention.test(key));
  return parts.filter((_, index) => keys[index] !== name || (index === firstName && !nameInTask)).join(" · ");
}

const roleLabels: Record<string, string> = { vendor: "Vendor", client: "Client", lead: "Lead", contact: "Contact" };
const contactKinds = Object.keys(roleLabels);

function boardDestinations(board: unknown): RecordDestination[] {
  if (!record(board) || !Array.isArray(board.deals)) throw Error("Invalid board");
  const result: RecordDestination[] = [];
  const seen = new Set<string>();
  const deals = [...board.deals];
  for (const key of ["closed_deals", "lost_deals"]) {
    if (board[key] === undefined) continue;
    if (!Array.isArray(board[key])) throw Error("Invalid deals");
    deals.push(...board[key]);
  }
  for (const deal of deals) {
    if (!record(deal) || !text(deal.id) || !text(deal.name)) throw Error("Invalid deal");
    if (
      deal.open_actions !== undefined &&
      (!Array.isArray(deal.open_actions) ||
        deal.open_actions.some(
          (action) => !record(action) || !text(action.id) || !text(action.item_id) || !text(action.description),
        ))
    )
      throw Error("Invalid tasks");
    if (seen.has(deal.id)) continue;
    seen.add(deal.id);
    const href = `/deals?deal=${encodeURIComponent(deal.id)}`;
    result.push({ id: `deal:${deal.id}`, label: deal.name, kind: "Deal", href });
    if (Array.isArray(deal.open_actions))
      for (const action of deal.open_actions) {
        if (record(action) && text(action.item_id) && text(action.description) && !internalTask(action.description))
          result.push({
            id: `task:${action.item_id}`,
            label: taskLabel(action.description, deal.name),
            kind: "Task",
            href: recordRoutes.card(action.item_id),
          });
      }
  }
  return result;
}

type ContactRow = {
  name: string;
  kind: string;
  city: string | undefined;
  territory: string | undefined;
  company: string | undefined;
  href: string;
  priority: number;
};

function pageName(href: string) {
  if (href.startsWith("/leads?")) return "Leads";
  if (href.startsWith("/clients?")) return "Clients";
  if (href.startsWith("/vendors?")) return "Vendors";
  return "Relationships";
}

function contactDestinations(network: unknown): RecordDestination[] {
  if (!record(network) || !Array.isArray(network.nodes)) throw Error("Invalid contacts");
  const contacts = new Map<string, { id: string; rows: [ContactRow, ...ContactRow[]] }>();
  for (const node of network.nodes) {
    if (
      !record(node) ||
      !text(node.id) ||
      !text(node.name) ||
      !(node.kind === "deal" || contactKinds.includes(String(node.kind)))
    )
      throw Error("Invalid contact");
    if (node.kind === "deal" || node.contact_state === "retired") continue;
    const kind = String(node.kind);
    const page = recordPages[kind];
    const recordId = text(node.record_id) ? node.record_id : undefined;
    const partyId = text(node.party_id) ? `party:${node.party_id}` : undefined;
    const identity =
      partyId ?? (node.id.startsWith("party:") ? node.id : recordId ? `record:${kind}:${recordId}` : `node:${node.id}`);
    const row: ContactRow = {
      name: node.name,
      kind,
      city: text(node.city) ? node.city : undefined,
      territory: node.city === undefined && text(node.territory) ? node.territory : undefined,
      company: text(node.company_name) ? node.company_name : undefined,
      href: page && recordId ? page(recordId) : `/relationships?node=${encodeURIComponent(node.id)}`,
      priority: contactKinds.indexOf(kind),
    };
    const group = contacts.get(identity);
    if (group) group.rows.push(row);
    else contacts.set(identity, { id: node.id, rows: [row] });
  }

  const results: RecordDestination[] = [];
  const names = new Map<string, { identity: string; detail: string; result: RecordDestination }[]>();
  for (const [identity, { id, rows }] of contacts) {
    rows.sort((a, b) => a.priority - b.priority);
    const [preferred] = rows;
    const city = rows.find((row) => row.city)?.city ?? rows.find((row) => row.territory)?.territory;
    const company = rows.find((row) => row.company)?.company;
    const detail = [company, city, preferred.kind === "contact" ? undefined : roleLabels[preferred.kind]]
      .filter(text)
      .join(", ");
    const result: RecordDestination = { id, label: preferred.name, kind: "Contact", href: preferred.href };
    results.push(result);
    const name = nameKey(preferred.name);
    const entry = { identity, detail: detail || `in ${pageName(preferred.href)}`, result };
    const sameName = names.get(name);
    if (sameName) sameName.push(entry);
    else names.set(name, [entry]);
  }

  for (const sameName of names.values()) {
    if (sameName.length === 1) continue;
    const counts = new Map<string, number>();
    for (const { detail } of sameName) {
      const key = nameKey(detail);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    sameName.sort((a, b) => (a.identity < b.identity ? -1 : 1));
    for (const [index, { detail, result }] of sameName.entries()) {
      if ((counts.get(nameKey(detail)) ?? 0) > 1) {
        result.searchLabel = `${result.label} · ${detail}`;
        result.label += ` · ${index + 1} of ${sameName.length} with this name`;
      } else result.label += ` · ${detail}`;
    }
  }
  return results;
}

function admittedSection(
  source: unknown,
  parse: (source: unknown) => RecordDestination[],
  operation: string,
): RecordDestination[] | null {
  if (source === undefined) return null;
  try {
    return parse(source);
  } catch (error) {
    reportAppFailure(operation, error);
    return null;
  }
}

export function destinations({ board, network, inbox }: Partial<Sources>): Omit<ReadState, "pending"> {
  const deals = admittedSection(board, boardDestinations, "Could not read Quick Switcher deals.");
  const contacts = admittedSection(network, contactDestinations, "Could not read Quick Switcher contacts.");
  let inboxTruncated = false;
  const tasks = admittedSection(
    inbox,
    (value) => {
      const snapshot = parseSnapshot(value);
      inboxTruncated = snapshot.truncated;
      return snapshot.items
        .filter(
          (item) =>
            (item.source_type === "next_action" || item.source_type === "capture_post_call_action") &&
            !internalTask(item.title),
        )
        .map((item) => ({
          id: `task:${item.item_id}`,
          label: taskLabel(item.title, item.context_label),
          kind: "Task" as const,
          href: recordRoutes.card(item.item_id),
        }));
    },
    "Could not read Quick Switcher Home tasks.",
  );
  const unavailable: Source[] = [];
  if (board !== undefined && deals === null) unavailable.push("board");
  if (network !== undefined && contacts === null) unavailable.push("network");
  if (inbox !== undefined && tasks === null) unavailable.push("inbox");
  const items = new Map([...(deals ?? []), ...(contacts ?? []), ...(tasks ?? [])].map((item) => [item.id, item]));
  return { items: [...items.values()], unavailable, inboxTruncated };
}

function readStatus(state: ReadState, kind: Filter, count: number) {
  const relevant = relevantSources[kind];
  const missing = state.unavailable.filter((source) => relevant.includes(source));
  const pending = state.pending && relevant.length > 0;
  const truncated = state.inboxTruncated && relevant.includes("inbox");
  const labels = missing.map((source) => sourceLabels[source]);
  const [first, ...rest] = labels;
  const availability = first
    ? `${sourceList.format([first[0]?.toUpperCase() + first.slice(1), ...rest])} unavailable.`
    : "";
  if (!pending && kind === "All" && missing.length === 1 && missing[0] === "network" && !truncated && count)
    return "Contacts unavailable. Deals, tasks and pages are still available.";
  const notices = [availability, truncated ? "Some Home tasks are not shown." : ""].filter(Boolean);
  if (pending) return ["Loading…", ...notices].join(" ");
  if (notices.length) return notices.join(" ");
  return count ? resultCount(count) : "No matches. Try a deal, contact or page name.";
}

export async function readQuickSwitcherSources(
  readBoard: () => Promise<unknown>,
  readNetwork: () => Promise<unknown>,
  readInbox: () => Promise<unknown>,
  publish?: (sources: Sources) => void,
): Promise<Sources> {
  const sources: Sources = { board: undefined, network: undefined, inbox: undefined };
  await Promise.all(
    (
      [
        ["board", readBoard],
        ["network", readNetwork],
        ["inbox", readInbox],
      ] as const
    ).map(async ([source, read]) => {
      try {
        sources[source] = await Promise.resolve().then(read);
      } catch {
        sources[source] = null;
      }
      publish?.({ ...sources });
    }),
  );
  return sources;
}

export function switcherInboxReader(
  request: (
    name: string,
    args: unknown,
    options: { timeoutMs: number },
  ) => Promise<{ kind: string; isError?: boolean; payload?: unknown }>,
  fixture: boolean,
) {
  return createInboxClient(
    fixture
      ? fixtureInboxRpc()
      : async (name, args) => {
          const result = await request(name, args, { timeoutMs: 10000 });
          if (result.kind !== "payload") throw Error("Inbox transport unavailable");
          if (result.isError) throw Object.assign(Error("Inbox refused"), { payload: result.payload });
          return result.payload;
        },
  ).read;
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

const destinationIcon = { Deal: "board", Task: "check", Page: "pane", Action: "spark" } satisfies Record<
  Exclude<Destination["kind"], "Contact">,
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

export function openQuickSwitcher({ opener, pages, read, newDeal }: Options) {
  if (document.querySelector("[data-quick-switcher]")) return;
  const dialog = document.createElement("dialog");
  dialog.dataset.quickSwitcher = "";
  dialog.className = "quick-switcher";
  dialog.setAttribute("aria-label", "Quick switcher");
  document.body.append(dialog);
  const root = createRoot(dialog);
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
  root.render(<Switcher newDeal={newDeal} pages={pages} read={read} close={close} />);
  dialog.showModal();
}

function Switcher({
  pages,
  read,
  close,
  newDeal = () => openQuickAddDealForm({ kind: "deal" }),
}: Omit<Options, "opener"> & { close: () => void }) {
  const [state, setState] = useState(loading);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<Filter>("All");
  const [active, setActive] = useState<string>();
  const [request, setRequest] = useState({ read });
  const input = useRef<HTMLInputElement>(null);
  const pageItems = useMemo<RecordDestination[]>(
    () => pages.map((page) => ({ ...page, id: `page:${page.href}`, kind: "Page" as const })),
    [pages],
  );
  const all = [...state.items, ...pageItems];
  const normalized = query.trim().toLocaleLowerCase();
  const browsing = !normalized && kind === "All";
  const recents = browsing ? recentIds().flatMap((id) => all.find((item) => item.id === id) || []) : [];
  const matches = browsing
    ? []
    : all.filter(
        (item) =>
          (kind === "All" || item.kind === kind) &&
          (!normalized ||
            `${item.label} ${item.kind}`.toLocaleLowerCase().includes(normalized) ||
            (item.searchLabel && `${item.searchLabel} ${item.kind}`.toLocaleLowerCase().includes(normalized))),
      );
  const actions =
    kind === "All"
      ? switcherActions(newDeal).filter(
          (action) => !normalized || action.label.toLocaleLowerCase().includes(normalized),
        )
      : [];
  const groups: { label: string; items: Destination[] }[] = [
    { label: "Recent", items: recents },
    {
      label: "Pages",
      items: browsing ? pageItems.filter((page) => !recents.includes(page)) : kind === "Page" ? matches : [],
    },
    { label: "", items: kind === "Page" ? [] : matches },
    { label: "Actions", items: actions },
  ];
  const results = groups.flatMap((group) => group.items);
  const activeIndex = Math.max(
    0,
    results.findIndex((item) => item.id === active),
  );
  const selected = results[activeIndex];
  const selectedId = selected?.id;
  useEffect(() => {
    input.current?.focus();
  }, []);
  useEffect(() => {
    let current = true;
    setState(loading);
    setActive(undefined);
    let received: Partial<Sources> = {};
    const publish = (payload: Sources, pending: boolean) => {
      if (!current) return;
      received = payload;
      const admitted = destinations(payload);
      const path = `${location.pathname}${location.search}`;
      const opened = [...admitted.items, ...pageItems].find((item) => item.href === path);
      if (opened) remember(opened.id);
      setState({ ...admitted, pending });
    };
    void request
      .read((payload) => publish(payload, true))
      .then((payload) => publish(payload, false))
      .catch(() =>
        publish(
          {
            board: received.board ?? null,
            network: received.network ?? null,
            inbox: received.inbox ?? null,
          },
          false,
        ),
      );
    return () => {
      current = false;
    };
  }, [request, pageItems]);
  useEffect(() => {
    if (selectedId) document.getElementById(`quick-option-${activeIndex}`)?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, selectedId]);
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
      {item.kind === "Contact" ? <Icon path={icons.person} /> : <SwitcherIcon name={destinationIcon[item.kind]} />}
      <span className="quick-switcher-label">{item.label}</span>
      {isAction(item) ? null : <small>{item.kind}</small>}
    </div>
  );
  const choose = (item: Destination) => {
    if (isAction(item)) {
      close();
      item.run();
      return;
    }
    remember(item.id);
    close();
    if (item.href === "/doc-chats") openDoc(item.href);
    else location.assign(item.href);
  };
  let offset = 0;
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
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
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
        {(["All", "Deal", "Contact", "Task", "Page"] satisfies Filter[]).map((value) => (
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
        <p role="status">{readStatus(state, kind, results.length)}</p>
        {(state.unavailable.length > 0 || state.inboxTruncated) && (
          <button
            type="button"
            onClick={() => {
              setRequest({ read });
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
          return label ? (
            <fieldset key={label} className="quick-switcher-group">
              <legend>{label}</legend>
              {options}
            </fieldset>
          ) : (
            options
          );
        })}
      </div>
      <footer>
        <a href={query.trim() ? `/search?q=${encodeURIComponent(query.trim())}` : "/search"}>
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
