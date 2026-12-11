import { type KeyboardEvent, type ReactNode, useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { z } from "zod";
import { Icon, icons } from "./doc-chat-icons";

export const conversation = z.object({
  id: z.guid(),
  title: z.string(),
  created_at: z.iso.datetime({ offset: true }),
  last_message_at: z.iso.datetime({ offset: true }).optional(),
  state: z.enum(["working", "waiting_ok"]).nullish(),
  custom_title: z.string().nullish(),
  pinned_at: z.string().nullish(),
  archived_at: z.string().nullish(),
  unseen: z.boolean().optional(),
});
export type Conversation = z.infer<typeof conversation>;

export type ChatChange =
  | { kind: "title"; title: string | null }
  | { kind: "pin"; pinned: boolean }
  | { kind: "archive"; archived: boolean }
  | { kind: "seen"; unseen: boolean };

export type ChatView = { q: string; archived: boolean };
type ChatPage<T> = { conversations: T[]; next_before: string | null };

const titleLimit = 120;
const searchLimit = 200;
const defaultView: ChatView = { q: "", archived: false };
const viewKey = ({ q, archived }: ChatView) => `${archived ? 1 : 0}${q.trim()}`;
export const isDefaultView = (view: ChatView) => viewKey(view) === viewKey(defaultView);

export function chatListPath({ q, archived }: ChatView, before?: string) {
  const query = new URLSearchParams();
  if (q.trim()) query.set("q", q.trim());
  if (archived) query.set("archived", "1");
  if (before) query.set("before", before);
  return `/conversations${query.size ? `?${query}` : ""}`;
}

/** One chat's row, limited to the search when one is active. */
export function chatReadPath(id: string, q = "") {
  const query = new URLSearchParams({ ids: id });
  if (q.trim()) query.set("q", q.trim());
  return `/conversations?${query}`;
}

export function changeRequest(id: string, { kind, ...body }: ChatChange) {
  return { path: `/conversations/${encodeURIComponent(id)}/${kind}`, body };
}

export function applyChange(chat: Conversation, change: ChatChange): Conversation {
  const now = new Date().toISOString();
  switch (change.kind) {
    case "title":
      return { ...chat, custom_title: change.title, title: change.title ?? chat.title };
    case "pin":
      return { ...chat, pinned_at: change.pinned ? (chat.pinned_at ?? now) : null };
    case "archive":
      return { ...chat, archived_at: change.archived ? (chat.archived_at ?? now) : null };
    case "seen":
      return { ...chat, unseen: change.unseen };
  }
}

const latestAt = (chat: Conversation) => chat.last_message_at ?? chat.created_at;
const newestFirst = (a = "", b = "") => (a === b ? 0 : a < b ? 1 : -1);

/** The chats in this view: pinned chats first, then the latest message; a tie keeps the list order. */
export function viewedChats(chats: readonly Conversation[], view: ChatView) {
  return chats
    .filter((chat) => Boolean(chat.archived_at) === view.archived)
    .slice()
    .sort(
      (a, b) =>
        Number(Boolean(b.pinned_at)) - Number(Boolean(a.pinned_at)) ||
        newestFirst(a.pinned_at ?? "", b.pinned_at ?? "") ||
        newestFirst(latestAt(a), latestAt(b)),
    );
}

/** The chats view: a search waits for a pause in typing, and a newer view aborts the older read. */
export function useChatView<T>(
  enabled: boolean,
  read: (path: string, signal: AbortSignal) => Promise<ChatPage<T>>,
  show: (page: ChatPage<T>) => void,
) {
  // A new object starts the read again, even for the same view.
  const [request, setRequest] = useState({ view: defaultView });
  const { view } = request;
  const [failed, setFailed] = useState(false);
  const shown = useRef(viewKey(defaultView));
  const reading = useRef<AbortController>(null);
  const latest = useRef({ view: defaultView, generation: 0 });
  const readPage = useEffectEvent(read);
  const showPage = useEffectEvent(show);
  useEffect(() => {
    const key = viewKey(request.view);
    if (!enabled || key === shown.current) return;
    const controller = new AbortController();
    reading.current = controller;
    const settle = () => {
      if (reading.current === controller) reading.current = null;
    };
    // eslint-disable-next-line no-restricted-syntax -- One search debounce, cleared and aborted on the next view or unmount.
    const timer = window.setTimeout(
      () => {
        readPage(chatListPath(request.view), controller.signal).then(
          (page) => {
            if (controller.signal.aborted) return;
            settle();
            shown.current = key;
            latest.current.generation += 1;
            setFailed(false);
            showPage(page);
          },
          () => {
            if (controller.signal.aborted) return;
            settle();
            setFailed(true);
          },
        );
      },
      request.view.q.trim() ? 250 : 0,
    );
    return () => {
      settle();
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [enabled, request]);
  function changeView(next: ChatView) {
    latest.current = { view: next, generation: latest.current.generation + 1 };
    setRequest({ view: next });
  }
  /** A chat change makes a list read still on its way stale, so that read starts again for the same view. */
  function supersede() {
    if (reading.current) setRequest((current) => ({ ...current }));
  }
  /** The view the partner last asked for, and a check that stays true until the list moves to another view or page. */
  function hold() {
    const { view, generation } = latest.current;
    return { view, current: () => latest.current.generation === generation };
  }
  return { view, setView: changeView, failed, hold, supersede };
}

export function ChatSearch({ view, onView }: { view: ChatView; onView: (view: ChatView) => void }) {
  const input = useRef<HTMLInputElement>(null);
  function clear() {
    onView({ ...view, q: "" });
    input.current?.focus();
  }
  return (
    <div className="doc-chat__search">
      <Icon path={icons.find} />
      <input
        ref={input}
        className="v2-field"
        type="search"
        aria-label="Search chats"
        placeholder="Search chats"
        maxLength={searchLimit}
        value={view.q}
        onChange={(event) => onView({ ...view, q: event.target.value })}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !view.q) return;
          event.preventDefault();
          event.stopPropagation();
          clear();
        }}
      />
      {view.q && (
        <button className="doc-chat__icon" type="button" aria-label="Clear search" title="Clear search" onClick={clear}>
          <Icon path={icons.remove} />
        </button>
      )}
    </div>
  );
}

export function ArchivedToggle({ view, onView }: { view: ChatView; onView: (view: ChatView) => void }) {
  return (
    <button
      className="v2-btn v2-btn--quiet doc-chat__view"
      type="button"
      aria-pressed={view.archived}
      onClick={() => onView({ ...view, archived: !view.archived })}
    >
      <Icon path={icons.archive} />
      Archived
    </button>
  );
}

export function TitleEditor({
  title,
  onSave,
  onClose,
}: {
  title: string;
  onSave: (title: string | null) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(title);
  const done = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  // The partner asked to rename, so typing goes straight into the name.
  useEffect(() => input.current?.focus(), []);
  function finish(save: boolean) {
    if (done.current) return;
    done.current = true;
    const next = value.trim();
    if (save && next !== title.trim()) onSave(next || null);
    onClose();
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter" && event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    finish(event.key === "Enter");
  }
  return (
    <input
      ref={input}
      className="doc-chat__rename"
      aria-label="Chat name"
      maxLength={titleLimit}
      value={value}
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setValue(event.target.value)}
      onKeyDown={onKeyDown}
      onBlur={() => finish(true)}
    />
  );
}

function rowActions(chat: Conversation) {
  const read: ChatChange = { kind: "seen", unseen: !chat.unseen };
  const readLabel = chat.unseen ? "Mark read" : "Mark unread";
  if (chat.archived_at)
    return [
      { label: "Restore chat", change: { kind: "archive", archived: false } },
      { label: readLabel, change: read },
    ] satisfies { label: string; change: ChatChange }[];
  return [
    { label: chat.pinned_at ? "Unpin chat" : "Pin chat", change: { kind: "pin", pinned: !chat.pinned_at } },
    { label: readLabel, change: read },
    { label: "Archive chat", change: { kind: "archive", archived: true } },
  ] satisfies { label: string; change: ChatChange }[];
}

function ChatActions({
  chat,
  onRename,
  onChange,
}: {
  chat: Conversation;
  onRename: () => void;
  onChange: (change: ChatChange) => void;
}) {
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLFieldSetElement>(null);
  const menuId = useId();
  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector("button")?.focus();
    function outside(event: PointerEvent) {
      if (!(event.target instanceof Node) || !menu.current?.parentElement?.contains(event.target)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  function act(run: () => void) {
    setOpen(false);
    run();
  }
  return (
    <>
      <button
        ref={toggle}
        className="doc-chat__icon doc-chat__row-menu"
        type="button"
        aria-label="Chat actions"
        title="Chat actions"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen(!open)}
      >
        <Icon path={icons.more} />
      </button>
      {open && (
        <fieldset
          ref={menu}
          id={menuId}
          className="doc-chat__row-actions"
          aria-label="Chat actions"
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            setOpen(false);
            toggle.current?.focus();
          }}
        >
          <button type="button" onClick={() => act(onRename)}>
            Rename chat
          </button>
          {rowActions(chat).map(({ label, change }) => (
            <button key={label} type="button" onClick={() => act(() => onChange(change))}>
              {label}
            </button>
          ))}
        </fieldset>
      )}
    </>
  );
}

export function titleParts(title: string, record?: string) {
  const cut = title.lastIndexOf(" · ");
  if (cut < 1 || cut + 3 >= title.length) return null;
  const lead = title.slice(0, cut);
  return {
    lead: record && lead.localeCompare(record, "en", { sensitivity: "base" }) === 0 ? record : lead,
    topic: title.slice(cut + 3),
  };
}

export function ChatRow({
  chat,
  record,
  href,
  current,
  children,
  onChange,
}: {
  chat: Conversation;
  record?: string | undefined;
  href: string;
  current: boolean;
  children: ReactNode;
  onChange: (change: ChatChange) => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const parts = titleParts(chat.title, record);
  return (
    <li className="doc-chat__chat-row" data-unseen={chat.unseen || undefined}>
      {renaming ? (
        <TitleEditor
          title={chat.custom_title ?? chat.title}
          onSave={(title) => onChange({ kind: "title", title })}
          onClose={() => setRenaming(false)}
        />
      ) : (
        <a
          className={current ? "v2-row is-selected" : "v2-row"}
          href={href}
          aria-current={current ? "page" : undefined}
        >
          {chat.pinned_at && (
            <span className="doc-chat__pin">
              <Icon path={icons.pin} />
              <span className="sr-only">Pinned</span>
            </span>
          )}
          <span className="doc-chat__chat-name">
            {parts ? (
              <>
                <span className="doc-chat__chat-record">{parts.lead}</span>
                <span className="doc-chat__chat-sep"> · </span>
                <span className="doc-chat__chat-topic">{parts.topic}</span>
              </>
            ) : (
              chat.title
            )}
          </span>
          {children}
          {chat.unseen && (
            <span className="doc-chat__unread">
              <span className="sr-only">Unread</span>
            </span>
          )}
        </a>
      )}
      <ChatActions chat={chat} onRename={() => setRenaming(true)} onChange={onChange} />
    </li>
  );
}

export function ArchivedNotice({ onUndo }: { onUndo: () => void }) {
  return (
    <p className="doc-chat__undo" role="status">
      Archived
      <button type="button" onClick={onUndo}>
        Undo
      </button>
    </p>
  );
}
