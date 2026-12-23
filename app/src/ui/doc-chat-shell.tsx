import { type ReactNode, type RefObject, useEffect, useEffectEvent, useRef } from "react";
import { createPortal } from "react-dom";
import type { z } from "zod";
import { dealSkillNames } from "./deal-overview-side.ts";
import { linkedRecordName } from "./doc-chat-display.tsx";
import { FindBar } from "./doc-chat-find.tsx";
import { Icon, icons } from "./doc-chat-icons.tsx";
import { shortcutKeys, shortcutLabel } from "./doc-chat-keys.ts";
import {
  chatHref,
  chatTime,
  draftReviewHref,
  questionKey,
  type readDocLaunch,
  shareTime,
  type TextDraft,
} from "./doc-chat-launch.ts";
import { LeadJobs } from "./doc-chat-lead-jobs.tsx";
import {
  ArchivedNotice,
  ArchivedToggle,
  type ChatChange,
  ChatRow,
  ChatSearch,
  type ChatView,
  type Conversation,
  isDefaultView,
  TitleEditor,
  titleParts,
} from "./doc-chat-list.tsx";
import type { ChildJob, docDealSkill, LinkedRecord, ShareSummary, Turn } from "./doc-chat-schemas.ts";
import { collapseDoc, type DocPanel, docReturnDestination, fullDocHref, rememberDocScreen } from "./doc-companion.ts";
import { emailDestination } from "./doc-email-card.tsx";

const docDealSkillNames: Record<z.infer<typeof docDealSkill>, string> = {
  ...dealSkillNames,
  presentation: "Edit presentation",
};

type DocChatPortals = {
  topbar: Element | null;
  topbarStart: Element | null;
  topbarTitle: Element | null;
  band: Element | null;
  windowActions: Element | null;
};

export function readDocChatPortals(root: Document = document): DocChatPortals {
  return {
    topbar: root.getElementById("docTopbar"),
    topbarStart: root.getElementById("docTopbarStart"),
    topbarTitle: root.getElementById("docTitle"),
    band: root.getElementById("docBand"),
    windowActions: root.getElementById("docWindowActions"),
  };
}

function resolveExpandTarget({
  url,
  id,
  start,
  workspace,
  composerId,
  hasEmailQuote,
  hasQuestion,
  inPanel,
}: {
  url: URL;
  id: string | null;
  start: ReturnType<typeof readDocLaunch>;
  workspace: string | null;
  composerId: string | null;
  hasEmailQuote: boolean;
  hasQuestion: boolean;
  inPanel: boolean;
}) {
  const removedQuote = Boolean(start.initialEmailQuote && !hasEmailQuote && !id);
  const expandKey = removedQuote ? questionKey({ ...start, initialEmailQuote: undefined }, workspace) : composerId;
  const draftWorkspace =
    hasQuestion && expandKey?.startsWith("workspace:") ? expandKey.slice("workspace:".length) : undefined;
  const expandHref = fullDocHref(url, id, {
    removedQuote,
    workspace: !inPanel && expandKey === null ? "" : draftWorkspace,
  });
  const fullAppUrl = new URL(expandHref, url);
  if (start.params.has("return_to")) fullAppUrl.searchParams.set("return_to", docReturnDestination(url));
  return { expandKey, expandHref, fullAppUrl };
}

type PrepareViewChangeOptions = {
  hasPendingAsk: boolean;
  hasTransientState: boolean;
  readQuestion: () => string;
  getDraft: () => TextDraft | undefined;
  confirm?: (message: string) => boolean;
};

function prepareViewChange({
  hasPendingAsk,
  hasTransientState,
  readQuestion,
  getDraft,
  confirm = (message) => window.confirm(message),
}: PrepareViewChangeOptions): boolean {
  if (
    hasPendingAsk ||
    (hasTransientState && !confirm("Switch views without your current files, selections or quick action?"))
  )
    return false;
  const currentQuestion = readQuestion();
  if (!currentQuestion) return true;
  const draft = getDraft();
  const previous = draft?.read();
  if (previous && previous !== currentQuestion && !confirm("Replace your saved draft with this question?"))
    return false;
  draft?.write(currentQuestion);
  return true;
}

type OpenPopoutOptions = {
  url: URL;
  fullAppUrl: URL;
  panel: Pick<DocPanel, "close"> | undefined;
  prepareViewChange: () => boolean;
  setWindowNotice: (message: string) => void;
  rememberScreen?: () => void;
  openWindow?: (url: string, target: string, features: string) => { opener: unknown } | null;
};

function openPopout({
  url,
  fullAppUrl,
  panel,
  prepareViewChange: canChangeView,
  setWindowNotice,
  rememberScreen = rememberDocScreen,
  openWindow = (target, name, features) => window.open(target, name, features),
}: OpenPopoutOptions): boolean {
  if (!canChangeView()) return false;
  if (panel) rememberScreen();
  const destination = new URL(fullAppUrl);
  destination.searchParams.set("return_to", docReturnDestination(url));
  destination.searchParams.set("popout", "1");
  const opened = openWindow(destination.href, "doctorcre-ask-doc", "popup=yes,width=560,height=820");
  if (!opened) {
    setWindowNotice("Allow pop-ups to open Ask Doc in a new window.");
    return false;
  }
  // `noopener` also returns null on a successful open. Sever the opener once we have the same-origin window.
  opened.opener = null;
  setWindowNotice("");
  panel?.close();
  return true;
}

function chatRowMark(
  chat: Pick<Conversation, "id" | "state">,
  openChat: {
    id: string | null;
    ready: boolean;
    latest: Turn | undefined;
    pendingTurnId: string | undefined;
    turns: readonly Turn[];
  },
): "working" | "waiting_ok" | null | undefined {
  const { latest } = openChat;
  if (chat.id !== openChat.id || !openChat.ready || !latest) return chat.state;
  if (openChat.pendingTurnId) return "working";
  if (
    latest.answer?.kind === "clarification" ||
    openChat.turns.some((turn) => !turn.second_opinion_of && turn.answer?.proposal && !turn.confirmation)
  )
    return "waiting_ok";
  return null;
}

function TitleText({ title, record }: { title: string; record?: string | undefined }) {
  const parts = titleParts(title, record);
  if (!parts) return <span className="doc-chat__title-text">{title}</span>;
  return (
    <span className="doc-chat__title-text">
      <span className="doc-chat__title-topic">{parts.topic}</span>
      <span className="doc-chat__title-sep"> · </span>
      <span className="doc-chat__title-lead">{parts.lead}</span>
    </span>
  );
}

function NewChatLink({ placement, onNewChat }: { placement: "topbar" | "list"; onNewChat: () => void }) {
  return (
    <a
      className={
        placement === "topbar" ? "doc-chat__icon doc-chat__topbar-new" : "v2-btn v2-btn--secondary doc-chat__list-new"
      }
      href={chatHref(null)}
      aria-label={placement === "topbar" ? "New chat" : undefined}
      title={`New chat (${shortcutLabel("O", true)})`}
      aria-keyshortcuts={shortcutKeys("O", true)}
      onClick={onNewChat}
    >
      <Icon path={icons.newChat} />
      {placement === "list" && <span>New chat</span>}
    </a>
  );
}

function PopoutButton({ pendingAsk, onPopout }: { pendingAsk: boolean; onPopout: () => void }) {
  return (
    <button
      className="doc-chat__icon"
      type="button"
      aria-label="Pop out"
      title="Pop out"
      disabled={pendingAsk}
      onClick={onPopout}
    >
      <Icon path="M13 4h7v7m0-7-9 9M9 5H4v15h15v-5" />
    </button>
  );
}

type DocCompanionHeaderProps = {
  panel: DocPanel;
  chatsToggle: RefObject<HTMLButtonElement | null>;
  chatsOpen: boolean;
  onToggleChats: () => void;
  chatTitle: string;
  hasEmail: boolean;
  hasInvoice: boolean;
  hasPendingAsk: boolean;
  expandHref: string;
  onPrepareViewChange: () => boolean;
  onPopout: () => void;
  rememberScreen?: () => void;
};

function DocCompanionHeader({
  panel,
  chatsToggle,
  chatsOpen,
  onToggleChats,
  chatTitle,
  hasEmail,
  hasInvoice,
  hasPendingAsk,
  expandHref,
  onPrepareViewChange,
  onPopout,
  rememberScreen = rememberDocScreen,
}: DocCompanionHeaderProps) {
  return (
    <header className="doc-companion__head">
      <button
        type="button"
        ref={chatsToggle}
        className="doc-chat__icon"
        title="Recent chats"
        aria-label="Recent chats"
        aria-expanded={chatsOpen}
        aria-controls="docChats"
        onClick={onToggleChats}
      >
        <Icon path={icons.chats} />
      </button>
      <h2 aria-label="Ask Doc">
        Ask Doc
        <span>{chatTitle || panel.launch.label || (hasEmail ? "Email" : hasInvoice ? "Invoice" : "Private chat")}</span>
      </h2>
      <button type="button" className="doc-chat__icon" aria-label="New chat" title="New chat" onClick={panel.start}>
        <Icon path={icons.newChat} />
      </button>
      <a
        data-doc-full=""
        className="doc-chat__icon"
        href={hasPendingAsk ? undefined : expandHref}
        aria-disabled={hasPendingAsk}
        onClick={(event) => {
          if (onPrepareViewChange()) rememberScreen();
          else event.preventDefault();
        }}
        aria-label="Open full Ask Doc"
        title="Open full Ask Doc"
      >
        <Icon path="M14 4h6v6m0-6L13 11M10 20H4v-6m0 6 7-7" />
      </a>
      <PopoutButton pendingAsk={hasPendingAsk} onPopout={onPopout} />
      <button className="doc-chat__icon" type="button" aria-label="Close" title="Close" onClick={panel.close}>
        <Icon path={icons.remove} />
      </button>
      {panel.current.key !== panel.launch.originKey && (
        <button type="button" className="doc-companion__switch v2-btn v2-btn--quiet" onClick={panel.start}>
          Ask about {panel.current.label}
        </button>
      )}
    </header>
  );
}

type DocChatTopbarPortalsProps = {
  portals: Pick<DocChatPortals, "windowActions" | "topbarStart" | "topbar" | "topbarTitle">;
  inPanel: boolean;
  popout: boolean;
  url: URL;
  expandHref: string;
  fullAppUrl: URL;
  hasPendingAsk: boolean;
  onPrepareViewChange: () => boolean;
  onPopout: () => void;
  onWindowNotice: (message: string) => void;
  chatsToggle: RefObject<HTMLButtonElement | null>;
  chatsOpen: boolean;
  onToggleChats: () => void;
  onNewChat: () => void;
  id: string | null;
  chatTitle: string;
  customTitle: string | null | undefined;
  linkedLabel: string | undefined;
  hasOutreachOrigin: boolean;
  renamingTitle: boolean;
  onRenamingTitleChange: (renaming: boolean) => void;
  onRenameChat: (chatId: string, name: string | null) => void;
  collapsePanel?: (url: URL, href: string) => boolean;
};

function DocChatTopbarPortals({
  portals,
  inPanel,
  popout,
  url,
  expandHref,
  fullAppUrl,
  hasPendingAsk,
  onPrepareViewChange,
  onPopout,
  onWindowNotice,
  chatsToggle,
  chatsOpen,
  onToggleChats,
  onNewChat,
  id,
  chatTitle,
  customTitle,
  linkedLabel,
  hasOutreachOrigin,
  renamingTitle,
  onRenamingTitleChange,
  onRenameChat,
  collapsePanel = collapseDoc,
}: DocChatTopbarPortalsProps) {
  return (
    <>
      {!inPanel &&
        portals.windowActions &&
        createPortal(
          popout ? (
            <a
              className="doc-chat__action"
              href={fullAppUrl.href}
              aria-disabled={hasPendingAsk}
              onClick={(event) => {
                if (!onPrepareViewChange()) event.preventDefault();
              }}
            >
              Open in full app
            </a>
          ) : (
            <>
              <button
                type="button"
                className="doc-chat__icon"
                aria-label="Collapse to side panel"
                title="Collapse to side panel"
                disabled={hasPendingAsk}
                onClick={() => {
                  if (onPrepareViewChange() && !collapsePanel(url, expandHref))
                    onWindowNotice("The side panel couldn’t open. Try again.");
                }}
              >
                <Icon path="M4 5h16v14H4zM15 5v14M7 12h5m-2-2 2 2-2 2" />
              </button>
              <PopoutButton pendingAsk={hasPendingAsk} onPopout={onPopout} />
            </>
          ),
          portals.windowActions,
        )}
      {portals.topbarStart &&
        createPortal(
          <button
            ref={chatsToggle}
            className="doc-chat__icon doc-chat__chats-toggle"
            type="button"
            aria-label="Recent chats"
            title={`Recent chats (${shortcutLabel("S", true)})`}
            aria-keyshortcuts={shortcutKeys("S", true)}
            aria-controls="docChats"
            aria-expanded={chatsOpen}
            onClick={onToggleChats}
          >
            <Icon path={icons.chats} />
          </button>,
          portals.topbarStart,
        )}
      {portals.topbar && createPortal(<NewChatLink placement="topbar" onNewChat={onNewChat} />, portals.topbar)}
      {portals.topbarTitle &&
        chatTitle &&
        createPortal(
          <span className="doc-chat__title">
            <span className="doc-chat__separator" aria-hidden="true">
              {" / "}
            </span>
            {renamingTitle && id ? (
              <TitleEditor
                title={customTitle ?? chatTitle}
                onSave={(name) => onRenameChat(id, name)}
                onClose={() => onRenamingTitleChange(false)}
              />
            ) : id && !hasOutreachOrigin ? (
              <button
                className="doc-chat__title-edit"
                type="button"
                title="Rename chat"
                aria-label={chatTitle}
                onClick={() => onRenamingTitleChange(true)}
              >
                <TitleText title={chatTitle} record={linkedLabel} />
              </button>
            ) : (
              <TitleText title={chatTitle} record={linkedLabel} />
            )}
          </span>,
          portals.topbarTitle,
        )}
    </>
  );
}

type DocConversationToolbarProps = {
  band: Element | null;
  ready: boolean;
  id: string | null;
  findRequest: number;
  conversationPane: RefObject<HTMLDivElement | null>;
  turns: Turn[];
  onCloseFind: () => void;
  onOpenFind: () => void;
  draftId: string | undefined;
  hasReviewReason: boolean;
  initialInvoiceKey: string | undefined;
  forkedFromId: string | undefined;
  outreach:
    | {
        kind: "deal" | "lead" | "vendor";
        id: string;
        label?: string | undefined;
        dealSkill?: z.infer<typeof docDealSkill> | undefined;
      }
    | undefined;
  contextShown: boolean;
  contextOpen: boolean;
  onToggleContext: () => void;
  childParent: string | undefined;
  addingJobsFor: string | undefined;
  onToggleAddingJobs: () => void;
  onOpenShare: () => void;
};

export function DocConversationToolbar({
  band,
  ready,
  id,
  findRequest,
  conversationPane,
  turns,
  onCloseFind,
  onOpenFind,
  draftId,
  hasReviewReason,
  initialInvoiceKey,
  forkedFromId,
  outreach,
  contextShown,
  contextOpen,
  onToggleContext,
  childParent,
  addingJobsFor,
  onToggleAddingJobs,
  onOpenShare,
}: DocConversationToolbarProps) {
  // The shell's toolbar slot holds the conversation tools while the chat loads.
  const toolbar = (
    <>
      {!ready && <div className="doc-chat__actions doc-chat__toolbar" />}
      {ready && (
        <div className="doc-chat__actions doc-chat__toolbar" data-finding={findRequest > 0 || undefined}>
          {findRequest > 0 && (
            <FindBar pane={conversationPane} revision={turns} focusRequest={findRequest} onClose={onCloseFind} />
          )}
          {draftId && (
            <a className="doc-chat__action" href={draftReviewHref(draftId)}>
              {hasReviewReason ? "Open fresh review" : "Open reply review"}
            </a>
          )}
          {initialInvoiceKey && (
            <a className="doc-chat__action" href={`/invoices?invoice=${encodeURIComponent(initialInvoiceKey)}`}>
              Open invoice
            </a>
          )}
          {forkedFromId && (
            <a className="doc-chat__action doc-chat__previous" href={chatHref(forkedFromId)}>
              Open previous version
            </a>
          )}
          {outreach && (
            <span className="doc-chat__origin">
              <a className="doc-chat__action" href={emailDestination[outreach.kind] + outreach.id}>
                Started from {outreach.label ?? `this ${outreach.kind}`}
              </a>
              {outreach.dealSkill && ` · ${docDealSkillNames[outreach.dealSkill]}`}
            </span>
          )}
          {id && (
            <button
              className="v2-btn v2-btn--quiet doc-chat__band-action"
              type="button"
              aria-label="Find in chat"
              title={`Find in chat (${shortcutLabel("F")})`}
              aria-keyshortcuts={shortcutKeys("F")}
              onClick={onOpenFind}
            >
              <Icon path={icons.findInChat} />
              <span className="doc-chat__tool-label">Find</span>
            </button>
          )}
          {contextShown && (
            <button
              className="v2-btn v2-btn--quiet doc-chat__band-action doc-chat__context-toggle"
              type="button"
              aria-label="Context"
              title="Context"
              aria-controls="docContext"
              aria-expanded={contextOpen}
              onClick={onToggleContext}
            >
              <Icon path={icons.context} />
              <span>Context</span>
            </button>
          )}
          {id && (
            <>
              {childParent && (
                <button
                  className="v2-btn v2-btn--quiet doc-chat__band-action"
                  type="button"
                  title={addingJobsFor ? "Close lead job form" : "Add lead jobs"}
                  aria-expanded={!!addingJobsFor}
                  onClick={onToggleAddingJobs}
                >
                  <Icon path={addingJobsFor ? icons.remove : icons.addJobs} />
                  <span>{addingJobsFor ? "Close lead job form" : "Add lead jobs"}</span>
                </button>
              )}
              <button
                className="v2-btn v2-btn--quiet doc-chat__band-action"
                type="button"
                title="Share read-only copy"
                aria-label="Share read-only copy"
                aria-haspopup="dialog"
                onClick={onOpenShare}
              >
                <Icon path={icons.share} />
                <span>Share</span>
              </button>
            </>
          )}
        </div>
      )}
    </>
  );
  return band ? createPortal(toolbar, band) : toolbar;
}

type DocCompanionSuggestionsProps = {
  panel: DocPanel;
  lastChat: Conversation | undefined;
  needsAttention: Conversation | undefined;
  onWriteQuestion: (question: string) => void;
};

export function DocCompanionSuggestions({
  panel,
  lastChat,
  needsAttention,
  onWriteQuestion,
}: DocCompanionSuggestionsProps) {
  return (
    <div className="doc-companion__suggestions">
      {needsAttention && (
        <a href={chatHref(needsAttention.id)}>
          <Icon path={icons.chats} />
          <span>
            {needsAttention.state === "waiting_ok" ? "Needs review" : "Answer ready"} · {needsAttention.title}
          </span>
        </a>
      )}
      {lastChat && (
        <a href={chatHref(lastChat.id)}>
          <Icon path={icons.chats} />
          <span>Continue {lastChat.title}</span>
        </a>
      )}
      {panel.launch.suggestions.map(({ label, question }) => (
        <button key={label} type="button" onClick={() => onWriteQuestion(question)}>
          <span>{label}</span>
          <Icon path="M5 19 19 5M6 5h13v13" />
        </button>
      ))}
    </div>
  );
}

type ShellDocFetch = <T>(
  path: string,
  schema: z.ZodType<T>,
  options?: { body?: object; signal?: AbortSignal; boundRead?: boolean },
) => Promise<T>;

type DocContextSidebarProps = {
  open: boolean;
  onClose: () => void;
  linked: LinkedRecord | undefined;
  linkedLabel: string | undefined;
  ready: boolean;
  id: string | null;
  initialJob: string | undefined;
  initialQuestion: string | undefined;
  addingJobsFor: string | undefined;
  jobs: ChildJob[];
  onCloseAddJobs: () => void;
  childKeyStorage: (jobId: string) => TextDraft | undefined;
  docFetch: ShellDocFetch;
  onJobs: (updated: ChildJob[]) => void;
};

export function DocContextSidebar({
  open,
  onClose,
  linked,
  linkedLabel,
  ready,
  id,
  initialJob,
  initialQuestion,
  addingJobsFor,
  jobs,
  onCloseAddJobs,
  childKeyStorage,
  docFetch,
  onJobs,
}: DocContextSidebarProps) {
  return (
    <aside id="docContext" className="v2-pane doc-chat__context" aria-label="Context" hidden={!open}>
      <header className="v2-pane-band">
        <h2 className="doc-chat__context-title">Context</h2>
        <button
          className="v2-btn v2-btn--quiet v2-btn--icon doc-chat__context-close"
          type="button"
          aria-label="Close context"
          onClick={onClose}
        >
          <Icon path={icons.remove} />
        </button>
      </header>
      <div className="v2-pane-body">
        {linked && (
          <section className="doc-chat__context-record" aria-label="Linked record">
            <p className="v2-pane-title">{linkedLabel ?? linkedRecordName[linked.kind]}</p>
            <a className="v2-btn v2-btn--secondary" href={emailDestination[linked.kind] + linked.id}>
              Open {linkedRecordName[linked.kind].toLowerCase()}
            </a>
          </section>
        )}
        {ready && id && (
          <LeadJobs
            key={id}
            chatId={id}
            initialJob={initialJob}
            initialQuestion={initialQuestion}
            parent={addingJobsFor}
            jobs={jobs}
            onCloseAdd={onCloseAddJobs}
            childKeyStorage={childKeyStorage}
            docFetch={docFetch}
            onJobs={onJobs}
          />
        )}
      </div>
    </aside>
  );
}

type DocChatsSidebarProps = {
  chatsPanel: RefObject<HTMLElement | null>;
  chatsOpen: boolean;
  visible?: boolean;
  inPanel?: boolean;
  view: ChatView;
  onView: (view: ChatView) => void;
  onNewChat: () => void;
  archivedChat: string | null;
  viewFailed: boolean;
  changeFailed: boolean;
  listedChats: readonly Conversation[];
  sharedChats: readonly ShareSummary[];
  initialShare: string | null;
  sharedBy: string;
  hasPartner: boolean;
  nextBefore: string | null;
  busy: boolean;
  id: string | null;
  ready: boolean;
  latest: Turn | undefined;
  pendingTurnId: string | undefined;
  turns: readonly Turn[];
  linkedLabel: string | undefined;
  onChangeChat: (chatId: string, change: ChatChange) => void;
  onLoadOlder: () => void;
  onCloseChats: () => void;
  now?: Date;
};

function DocChatsSidebar({
  chatsPanel,
  chatsOpen,
  visible = true,
  inPanel = false,
  view,
  onView,
  onNewChat,
  archivedChat,
  viewFailed,
  changeFailed,
  listedChats,
  sharedChats,
  initialShare,
  sharedBy,
  hasPartner,
  nextBefore,
  busy,
  id,
  ready,
  latest,
  pendingTurnId,
  turns,
  linkedLabel,
  onChangeChat,
  onLoadOlder,
  onCloseChats,
  now,
}: DocChatsSidebarProps) {
  // While the phone drawer is open, keys anywhere act on it: Escape closes it and Tab stays inside it.
  const onDrawerKey = useEffectEvent((event: KeyboardEvent) => {
    const panel = chatsPanel.current;
    if (inPanel && !panel?.closest("dialog")?.contains(document.activeElement)) return;
    if (event.key === "Escape") return onCloseChats();
    if (event.key !== "Tab" || !panel) return;
    const targets = [...panel.querySelectorAll<HTMLElement>("a[href], button:not(:disabled), input")];
    const [first, last] = event.shiftKey ? [targets.at(-1), targets[0]] : [targets[0], targets.at(-1)];
    if (panel.contains(document.activeElement) && document.activeElement !== last) return;
    event.preventDefault();
    first?.focus();
  });

  useEffect(() => {
    if (!visible || !chatsOpen) return;
    document.addEventListener("keydown", onDrawerKey);
    return () => document.removeEventListener("keydown", onDrawerKey);
  }, [chatsOpen, visible]);

  // On a slow phone the drawer can open before the list arrives; focus moves to the current chat once it shows,
  // unless the partner has moved focus since the drawer placed it.
  const currentListed =
    listedChats.some((chat) => chat.id === id) || sharedChats.some(({ share_id }) => share_id === initialShare);
  const drawerFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!visible || !chatsOpen) {
      drawerFocus.current = null;
      return;
    }
    if (drawerFocus.current && drawerFocus.current !== document.activeElement) return;
    drawerFocus.current =
      chatsPanel.current?.querySelector<HTMLElement>(currentListed ? "[aria-current]" : "a") ?? null;
    drawerFocus.current?.focus();
  }, [chatsOpen, chatsPanel, currentListed, visible]);

  const allChats = isDefaultView(view);
  // A shared copy never makes the private chat ready, but its sidebar list is loaded once the partner is known.
  const noChats = hasPartner && listedChats.length === 0 && (!allChats || sharedChats.length === 0);
  const emptyText = view.q.trim() ? "No chats match" : view.archived ? "No archived chats" : "No conversations yet";
  const today = now ?? new Date();
  const openChat = { id, ready, latest, pendingTurnId, turns };
  const needsInputLabel = "Needs your input";

  return (
    <>
      <aside
        id="docChats"
        ref={chatsPanel}
        className="doc-chat__chats"
        data-open={chatsOpen || undefined}
        aria-label="Chats"
      >
        <div className="doc-chat__chats-head">
          <ChatSearch view={view} onView={onView} />
          <ArchivedToggle view={view} onView={onView} />
          <NewChatLink placement="list" onNewChat={onNewChat} />
        </div>
        <p className="doc-chat__warning-key" aria-hidden="true">
          {needsInputLabel}
        </p>
        {archivedChat && (
          <ArchivedNotice onUndo={() => onChangeChat(archivedChat, { kind: "archive", archived: false })} />
        )}
        {viewFailed && <p role="status">Chats could not be loaded</p>}
        {changeFailed && <p role="status">Chat could not be changed</p>}
        <ul>
          {listedChats.map((chat) => {
            const timestamp = chat.last_message_at ?? chat.created_at;
            const time = chatTime(timestamp, today);
            const mark = chatRowMark(chat, openChat);
            const markLabel = mark === "waiting_ok" ? needsInputLabel : undefined;
            return (
              <ChatRow
                key={chat.id}
                chat={chat}
                record={chat.id === id ? linkedLabel : undefined}
                href={chatHref(chat.id)}
                current={chat.id === id}
                onChange={(change) => onChangeChat(chat.id, change)}
              >
                <time dateTime={timestamp} title={time.full}>
                  {time.short === time.full ? (
                    time.full
                  ) : (
                    <>
                      <span className="doc-chat__time-full">{time.full}</span>
                      <span className="doc-chat__time-short">{time.short}</span>
                    </>
                  )}
                </time>
                <span className="doc-chat__chat-mark" data-mark={mark ?? undefined} title={markLabel}>
                  {mark === "working" && <Icon path={icons.spinner} />}
                  {mark && <span className="sr-only">{markLabel ?? "Doc is working"}</span>}
                </span>
              </ChatRow>
            );
          })}
        </ul>
        {allChats && sharedChats.length > 0 && (
          <>
            <p id="docSharedChats">Shared with me</p>
            <ul aria-labelledby="docSharedChats">
              {sharedChats.map(({ share_id, created_at }) => (
                <li key={share_id}>
                  <a href={chatHref(null, share_id)} aria-current={share_id === initialShare ? "page" : undefined}>
                    <span>Read-only copy from {sharedBy}</span>
                    <time dateTime={created_at}>{shareTime.format(new Date(created_at))}</time>
                  </a>
                </li>
              ))}
            </ul>
          </>
        )}
        {noChats && <p>{emptyText}</p>}
        {nextBefore && (
          <button className="doc-chat__older" type="button" aria-disabled={busy || undefined} onClick={onLoadOlder}>
            Older chats
          </button>
        )}
      </aside>
      {chatsOpen && (
        <button className="doc-chat__scrim" type="button" aria-label="Close chats" onClick={onCloseChats} />
      )}
    </>
  );
}

type DocChatShellProps = {
  portals: Pick<DocChatPortals, "windowActions" | "topbarStart" | "topbar" | "topbarTitle">;
  panel: DocPanel | undefined;
  popout: boolean;
  url: URL;
  start: ReturnType<typeof readDocLaunch>;
  workspace: string | null;
  composerId: string | null;
  hasEmail: boolean;
  hasEmailQuote: boolean;
  hasInvoice: boolean;
  hasQuestion: boolean;
  hasPendingAsk: boolean;
  hasTransientState: boolean;
  readQuestion: () => string;
  getDraft: (draftKey: string | null) => TextDraft | undefined;
  onWindowNotice: (message: string) => void;
  chatsToggle: RefObject<HTMLButtonElement | null>;
  chatsPanel: RefObject<HTMLElement | null>;
  chatsOpen: boolean;
  visible: boolean;
  onToggleChats: () => void;
  onCloseChats: () => void;
  onNewChat: () => void;
  id: string | null;
  chatTitle: string;
  customTitle: string | null | undefined;
  linkedLabel: string | undefined;
  hasOutreachOrigin: boolean;
  renamingTitle: boolean;
  onRenamingTitleChange: (renaming: boolean) => void;
  view: ChatView;
  onView: (view: ChatView) => void;
  archivedChat: string | null;
  viewFailed: boolean;
  changeFailed: boolean;
  listedChats: readonly Conversation[];
  sharedChats: readonly ShareSummary[];
  initialShare: string | null;
  sharedBy: string;
  hasPartner: boolean;
  nextBefore: string | null;
  busy: boolean;
  ready: boolean;
  latest: Turn | undefined;
  pendingTurnId: string | undefined;
  turns: readonly Turn[];
  onChangeChat: (chatId: string, change: ChatChange) => void;
  onLoadOlder: () => void;
  confirm?: (message: string) => boolean;
  openWindow?: (url: string, target: string, features: string) => { opener: unknown } | null;
  collapsePanel?: (url: URL, href: string) => boolean;
  rememberScreen?: () => void;
  now?: Date;
  children: ReactNode;
};

export function DocChatShell({
  portals,
  panel,
  popout,
  url,
  start,
  workspace,
  composerId,
  hasEmail,
  hasEmailQuote,
  hasInvoice,
  hasQuestion,
  hasPendingAsk,
  hasTransientState,
  readQuestion,
  getDraft,
  onWindowNotice,
  chatsToggle,
  chatsPanel,
  chatsOpen,
  visible,
  onToggleChats,
  onCloseChats,
  onNewChat,
  id,
  chatTitle,
  customTitle,
  linkedLabel,
  hasOutreachOrigin,
  renamingTitle,
  onRenamingTitleChange,
  view,
  onView,
  archivedChat,
  viewFailed,
  changeFailed,
  listedChats,
  sharedChats,
  initialShare,
  sharedBy,
  hasPartner,
  nextBefore,
  busy,
  ready,
  latest,
  pendingTurnId,
  turns,
  onChangeChat,
  onLoadOlder,
  confirm,
  openWindow,
  collapsePanel,
  rememberScreen,
  now,
  children,
}: DocChatShellProps) {
  const { expandKey, expandHref, fullAppUrl } = resolveExpandTarget({
    url,
    id,
    start,
    workspace,
    composerId,
    hasEmailQuote,
    hasQuestion,
    inPanel: Boolean(panel),
  });
  const canChangeView = () =>
    prepareViewChange({
      hasPendingAsk,
      hasTransientState,
      readQuestion,
      getDraft: () => getDraft(id ?? expandKey),
      ...(confirm && { confirm }),
    });
  const handlePopout = () =>
    void openPopout({
      url,
      fullAppUrl,
      panel,
      prepareViewChange: canChangeView,
      setWindowNotice: onWindowNotice,
      ...(rememberScreen && { rememberScreen }),
      ...(openWindow && { openWindow }),
    });
  return (
    <>
      {panel && (
        <DocCompanionHeader
          panel={panel}
          chatsToggle={chatsToggle}
          chatsOpen={chatsOpen}
          onToggleChats={onToggleChats}
          chatTitle={chatTitle}
          hasEmail={hasEmail}
          hasInvoice={hasInvoice}
          hasPendingAsk={hasPendingAsk}
          expandHref={expandHref}
          onPrepareViewChange={canChangeView}
          onPopout={handlePopout}
          {...(rememberScreen && { rememberScreen })}
        />
      )}
      <DocChatTopbarPortals
        portals={portals}
        inPanel={Boolean(panel)}
        popout={popout}
        url={url}
        expandHref={expandHref}
        fullAppUrl={fullAppUrl}
        hasPendingAsk={hasPendingAsk}
        onPrepareViewChange={canChangeView}
        onPopout={handlePopout}
        onWindowNotice={onWindowNotice}
        chatsToggle={chatsToggle}
        chatsOpen={chatsOpen}
        onToggleChats={onToggleChats}
        onNewChat={onNewChat}
        id={id}
        chatTitle={chatTitle}
        customTitle={customTitle}
        linkedLabel={linkedLabel}
        hasOutreachOrigin={hasOutreachOrigin}
        renamingTitle={renamingTitle}
        onRenamingTitleChange={onRenamingTitleChange}
        onRenameChat={(chatId, name) => onChangeChat(chatId, { kind: "title", title: name })}
        {...(collapsePanel && { collapsePanel })}
      />
      <div className="doc-chat__layout">
        <DocChatsSidebar
          chatsPanel={chatsPanel}
          chatsOpen={chatsOpen}
          visible={visible}
          inPanel={Boolean(panel?.launch)}
          view={view}
          onView={onView}
          onNewChat={onNewChat}
          archivedChat={archivedChat}
          viewFailed={viewFailed}
          changeFailed={changeFailed}
          listedChats={listedChats}
          sharedChats={sharedChats}
          initialShare={initialShare}
          sharedBy={sharedBy}
          hasPartner={hasPartner}
          nextBefore={nextBefore}
          busy={busy}
          id={id}
          ready={ready}
          latest={latest}
          pendingTurnId={pendingTurnId}
          turns={turns}
          linkedLabel={linkedLabel}
          onChangeChat={onChangeChat}
          onLoadOlder={onLoadOlder}
          onCloseChats={onCloseChats}
          {...(now && { now })}
        />
        {children}
      </div>
    </>
  );
}
