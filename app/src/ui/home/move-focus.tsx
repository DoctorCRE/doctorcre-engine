import { type ReactNode, useContext, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { NewRecord } from "../../../../shared/doc-writing.ts";
import type { HomeDocNotice } from "../../../../shared/home.ts";
import type { HomeDocNoteTarget } from "../../../../shared/home-doc-note.ts";
import { openMountedDoc, setDocFocus } from "../doc-companion.ts";
import {
  type DocLinkRequest,
  type DocQuestionScope,
  type DocRecordScope,
  submitScopedDocQuestion,
} from "../doc-link.ts";
import { DocWatches } from "../doc-watches.tsx";
import { icon } from "../primitives/icons.ts";
import { pane, paneFacts, type RecordDetail, sheet } from "../primitives/pane.ts";
import { tag } from "../primitives/tag.ts";
import {
  askDocQuestion,
  askDocSuggestion,
  askDocSuggestionLabel,
  moveDocContext,
  objectiveDocScope,
} from "./ask-doc.ts";
import { wholeDollars } from "./briefing.ts";
import type { CardObjective } from "./card-triage.ts";
import { DocSpark } from "./doc-spark.tsx";
import { ComposerModes, NewEmail, NewEmailAction, useComposer } from "./email-composer.tsx";
import { type HomeNoteIntent, homeDocChatHref } from "./home-doc-note.ts";
import { object } from "./inbox.tsx";
import { type HomeMove, type MoveTone, moveTone, paneHeader, type QueueMove } from "./move-queue.ts";
import { EditContext } from "./outreach-draft.tsx";
import { WeeklyReview } from "./weekly-review.tsx";

let previousDesktopMoveId: string | null = null;

function moveKindTag(move: QueueMove, filing = false): HTMLElement {
  const node = filing ? tag("File email") : tag(move.category, move.status);
  node.classList.add("home-move-tag");
  node.dataset.tone = moveTone(move);
  return node;
}

export function scopeFrom(href: string | undefined): DocRecordScope | undefined {
  if (!href) return undefined;
  const { pathname, searchParams: params } = new URL(href, location.origin);
  if (pathname.startsWith("/leads/")) return { kind: "lead", id: pathname.slice("/leads/".length) };
  if (pathname === "/clients") {
    const client = params.get("record");
    if (client) return { kind: "client", id: client };
  }
  for (const kind of ["deal", "lead", "client", "email"] as const) {
    const id = params.get(kind);
    if (id) return { kind, id };
  }
  return undefined;
}

export function emailRecord(move: QueueMove): NewRecord | undefined {
  if (move.kind === "vendor") {
    const { target } = move.suggestion;
    if (target.kind === "vendor_meeting") return { kind: "vendor", id: target.vendor_id };
    return;
  }
  if (move.kind === "quiet") return { kind: move.quiet.subject_type, id: move.quiet.party_id };
  if (move.kind === "decision") return { kind: "deal", id: move.work.decision.deal_id };
  if (move.kind === "prep") return { kind: "deal", id: move.prep.deal_id };
  if (move.kind === "date") return { kind: "deal", id: move.date.dealId };
  return linkedRecord(move);
}

function linkedRecord(move: QueueMove): NewRecord | undefined {
  const item = move.kind === "item" ? move.item : null;
  const records = new Map<string, NewRecord>();
  function include(kind: NewRecord["kind"], id?: string | null) {
    if (id && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) records.set(kind + id, { kind, id });
  }
  include("deal", item?.deal_id);
  include("vendor", item?.vendor_party_id);
  const target = item?.partnerAsk?.target;
  if (target && (target.kind === "deal" || target.kind === "lead" || target.kind === "vendor"))
    include(target.kind, target.id);
  const href = move.kind === "warm_reply" ? move.openHref : item?.open_url;
  if (href?.startsWith("/") && !href.startsWith("//")) {
    const { pathname, searchParams } = new URL(href, location.origin);
    if (pathname === "/vendors") include("vendor", searchParams.get("record"));
    if (pathname === "/leads") include("lead", searchParams.get("lead"));
    if (pathname.startsWith("/leads/")) include("lead", pathname.slice(7));
    if (pathname === "/deals") {
      searchParams.getAll("deal").forEach((id) => {
        include("deal", id);
      });
      searchParams.getAll("prospect").forEach((id) => {
        include("lead", id);
      });
    }
  }
  if (records.size === 1) return records.values().next().value;
}

export function watchScope(move: QueueMove | undefined): string | undefined {
  if (move?.kind === "prep") return move.prep.meeting_id;
  if (move?.kind === "date") return move.date.dealId;
  if (move?.kind !== "item") return undefined;
  const source = "source_activity" in move.item ? move.item.source_activity : null;
  if (object(source) && source.kind === "email" && typeof source.id === "string") return source.id;
  return move.item.deal_id ?? undefined;
}

const conversationHref = (id: string) => `/doc-chats?chat=${encodeURIComponent(id)}`;

function moveDocLabel(move: HomeMove) {
  if (move.kind === "vendor") return "Ask about this suggestion";
  if (move.kind === "prep") return "Prepare for this meeting";
  if (move.kind === "date") return "Check this deadline";
  if (move.kind === "item" && move.item.research_only) return "Research this practice";
  return move.filter === "email" ? "Draft a reply" : "Draft a follow-up";
}

export type MoveNote = {
  target?: HomeDocNoteTarget | undefined;
  notice?: HomeDocNotice | undefined;
  authority?: string | undefined;
  draft?: string | undefined;
  unresolved: boolean;
  disabled: boolean;
  saving: boolean;
  submit(intent: HomeNoteIntent): void;
};

function useConversationOpener(label: string) {
  const live = useRef(false);
  const [error, setError] = useState("");
  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  async function openConversation(href: string, opener: HTMLElement | null, draft?: string) {
    const opened = await openMountedDoc(
      href,
      { label, ...(draft && { question: draft, send: false }) },
      () => live.current,
      opener,
    );
    if (live.current && !opened) setError("Doc couldn’t open here. Resume the conversation to try again.");
  }
  return { live, error, setError, openConversation };
}

function NoticeDoc({ note, notice, label }: { note: MoveNote; notice: HomeDocNotice; label: string }) {
  const { conversation_id, turn_id, state } = notice;
  const edits = useContext(EditContext);
  const [edited, setQuestion] = useState(() =>
    edits?.question?.key === turn_id ? edits.question.question : undefined,
  );
  const question = edited ?? note.draft ?? "";
  const field = useRef<HTMLInputElement>(null);
  const { openConversation, error } = useConversationOpener(label);
  const questionNotice = state === "question";
  const text = question.trim();
  const canReply = questionNotice && !note.disabled && text;
  return (
    <form
      className="home-ask-doc"
      aria-label={questionNotice ? "Reply to Doc" : "Ask Doc"}
      data-home-note=""
      onSubmit={(event) => {
        event.preventDefault();
        if (canReply) note.submit({ action: "reply", conversation_id, turn_id, question: text });
      }}
    >
      <div className="v2-field home-ask-doc-box">
        {questionNotice && (
          <>
            <input
              ref={field}
              aria-label="Reply to Doc"
              placeholder="Reply to Doc…"
              value={question}
              readOnly={note.saving || note.unresolved}
              maxLength={4000}
              data-dirty={!!text || undefined}
              onChange={(event) => {
                const value = event.currentTarget.value;
                if (edits) edits.question = { key: turn_id, question: value, typed: true };
                setQuestion(value);
              }}
            />
            <button className="v2-btn v2-btn--primary" type="submit" disabled={!canReply}>
              Reply &amp; clear
            </button>
          </>
        )}
        {state === "failed" && (
          <button
            className="v2-btn v2-btn--secondary"
            type="button"
            disabled={note.disabled}
            onClick={() => note.submit({ action: "retry", conversation_id, turn_id })}
          >
            Retry
          </button>
        )}
        <button
          className="v2-btn v2-btn--quiet"
          type="button"
          disabled={note.saving}
          onClick={(event) =>
            void openConversation(homeDocChatHref(notice), field.current ?? event.currentTarget, question)
          }
        >
          Open in Ask Doc
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

function AskSuggestion({ suggestion, label, choose }: { suggestion: string; label: string; choose: () => void }) {
  return (
    <button className="v2-btn v2-btn--quiet home-ask-doc-suggestion" type="button" title={suggestion} onClick={choose}>
      <svg
        className="v2-icon home-ask-doc-prompt-icon"
        viewBox="0 0 24 24"
        width="15"
        height="15"
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        <path d="M12 7v6" />
        <path d="M9 10h6" />
      </svg>
      {label}
    </button>
  );
}

type MoveDocProps = {
  move?: HomeMove;
  title?: string;
  sourceContext?: string;
  scope: DocQuestionScope | undefined;
  label: string;
  request: DocLinkRequest | undefined;
  prompt: string | null;
  readOnly: boolean;
  note?: MoveNote | undefined;
  askKey?: string;
  focus?: boolean;
};

function useAskQuestion(
  { request, scope, askKey, label, move, sourceContext }: MoveDocProps,
  title: string,
  text: string,
) {
  const { live, error, setError, openConversation } = useConversationOpener(label);
  const [waiting, setWaiting] = useState(false);
  const [conversations, setConversations] = useState(() => new Map<string, string>());
  const pending = useRef(false);
  const keys = useRef(new Map<string, string>());
  const keyForText = JSON.stringify([askKey, text]);
  const conversation = conversations.get(keyForText);

  async function ask(opener: HTMLElement | null) {
    if (!text || pending.current) return;
    if (!request) {
      setError("Doc is unavailable. Try again when connected.");
      return;
    }
    pending.current = true;
    setWaiting(true);
    setError("");
    try {
      if (conversation) {
        await openConversation(conversationHref(conversation), opener);
        return;
      }
      const body = askDocQuestion(title, text, scope, sourceContext);
      const key = keys.current.get(keyForText) ?? crypto.randomUUID();
      keys.current.set(keyForText, key);
      const id = await submitScopedDocQuestion(request, scope, body, key);
      if (!live.current) return;
      setConversations((saved) => new Map(saved).set(keyForText, id));
      await openConversation(conversationHref(id), opener);
    } catch {
      if (live.current) setError("Could not confirm the question. Try again.");
    } finally {
      pending.current = false;
      if (live.current) setWaiting(false);
    }
  }

  const prepLink = move?.kind === "prep" && !waiting ? conversation : undefined;
  return { ask, conversation, waiting, error, setError, prepLink };
}

function askLabel(conversation: string | undefined, waiting: boolean, canLeave: boolean) {
  if (conversation) return "Resume conversation";
  if (waiting) return "Asking…";
  return canLeave ? "Ask Doc" : "Ask";
}

function useQuestionEdit(
  { askKey, note, move, prompt }: MoveDocProps,
  title: string,
  suggestion: string,
  leave: boolean,
) {
  const host = useComposer();
  const edits = useContext(EditContext);
  const key = askKey ?? title;
  const [edit, setEdit] = useState<{ question: string; typed: boolean } | undefined>(() =>
    edits?.question?.key === key ? edits.question : undefined,
  );

  const [noteText, setNoteText] = useState(host?.memory.note ?? note?.draft ?? "");
  const question = leave ? noteText : (edit?.question ?? note?.draft ?? (move?.kind === "quiet" ? suggestion : ""));
  const typed = leave || (edit?.typed ?? Boolean(note?.draft));
  function change(question: string) {
    if (leave && host) {
      host.memory.note = question;
      setNoteText(question);
      return;
    }
    const value = { key, question, typed: true };
    if (edits) edits.question = value;
    setEdit(value);
  }
  const inputLabel = leave ? "Leave note" : "Ask Doc";
  const placeholder = leave ? "Leave a note for Doc…" : (prompt ?? `Ask Doc about ${move?.record ?? "this move"}`);
  return { question, typed, text: question.trim(), setEdit, change, inputLabel, placeholder };
}

export function MoveDoc(props: MoveDocProps) {
  const host = useComposer();
  const leave = host?.available && host.mode === "Leave note" && !!props.note?.target;
  return (
    <ComposerModes canLeave={!!props.note?.target} label={props.label}>
      <AskForm {...props} key={leave ? "note" : "ask"} leave={!!leave} />
    </ComposerModes>
  );
}

function AskForm({ leave, ...props }: MoveDocProps & { leave: boolean }) {
  const { move, label, scope, prompt, readOnly, focus, title = move?.title ?? label } = props;
  const note = useComposer()?.available && !leave ? undefined : props.note;
  const suggestion = move ? askDocSuggestion(move) : "";
  const field = useRef<HTMLInputElement>(null);
  const { question, typed, text, setEdit, change, inputLabel, placeholder } = useQuestionEdit(
    { ...props, note },
    title,
    suggestion,
    leave,
  );
  const { ask, conversation, waiting, error, setError, prepLink } = useAskQuestion(props, title, text);
  const disabled = waiting || readOnly || note?.disabled;
  const leaveTarget = note?.target;
  const showSuggestion = !leave && move && !readOnly && !question && !prompt;
  useLayoutEffect(() => {
    if (focus) field.current?.focus();
  }, [focus]);

  return (
    <form
      className="home-ask-doc"
      aria-label="Ask Doc"
      data-home-note={leaveTarget ? "" : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled && !leave) void ask(field.current);
      }}
    >
      <div className="home-ask-doc-source" title={label}>
        Linked source · {label}
      </div>
      {showSuggestion && (
        <AskSuggestion
          suggestion={suggestion}
          label={askDocSuggestionLabel(move)}
          choose={() => {
            setEdit({ question: suggestion, typed: false });
            field.current?.focus();
          }}
        />
      )}
      {note?.authority && <div className="home-note-authority">{note.authority}</div>}
      <div className="v2-field home-ask-doc-box">
        <input
          ref={field}
          aria-label={inputLabel}
          placeholder={placeholder}
          value={question}
          data-dirty={(typed && !!text) || undefined}
          disabled={readOnly}
          readOnly={waiting || note?.saving || note?.unresolved}
          maxLength={scope ? 4000 : Math.max(1, 4000 - title.length - 2)}
          onChange={(event) => {
            change(event.currentTarget.value);
            setError("");
          }}
        />
        {leaveTarget && (
          <button
            className="v2-btn v2-btn--quiet"
            type="button"
            disabled={!typed || !text || disabled}
            onClick={() => note?.submit({ action: "leave", target: leaveTarget, question: text })}
          >
            Leave note &amp; clear
          </button>
        )}
        {leave ? null : prepLink ? (
          <a className="v2-btn v2-btn--secondary" href={conversationHref(prepLink)}>
            Open conversation
          </a>
        ) : (
          <button className="v2-btn v2-btn--secondary" type="submit" disabled={!text || disabled}>
            {askLabel(conversation, waiting, Boolean(props.note?.target))}
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

type MoveRecord = Pick<RecordDetail, "facts" | "openHref"> & { docScope?: DocRecordScope };

function recordDocScope(move: HomeMove, record: MoveRecord): DocRecordScope | undefined {
  const item = move.kind === "item" ? move.item : null;
  const target = item?.partnerAsk?.target;
  if (target) {
    if (target.kind === "vendor") return undefined;
    return { kind: target.kind, id: target.id };
  }
  const source = item && "source_activity" in item ? item.source_activity : null;
  if (item?.action_id === null && object(source) && source.kind === "email" && typeof source.id === "string")
    return { kind: "email", id: source.id };
  const linked = scopeFrom(record.openHref);
  if (linked || !item) return linked ?? record.docScope;
  return item.deal_id ? { kind: "deal", id: item.deal_id } : undefined;
}

function useMoveDocFocus(move: HomeMove, record: MoveRecord, objective: CardObjective | undefined) {
  const linked = objectiveDocScope(objective) ?? recordDocScope(move, record);
  const scope = linked && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(linked.id) ? linked : undefined;
  const launchScope = scope?.kind === "reply_draft" ? (record.docScope ?? scopeFrom(record.openHref)) : scope;
  const href = launchScope
    ? `/doc-chats?${new URLSearchParams({
        [launchScope.kind]: launchScope.id,
        ...("proposal_id" in launchScope &&
          typeof launchScope.proposal_id === "string" && {
            workflow: "email_filing",
            proposal: launchScope.proposal_id,
          }),
      })}`
    : "/doc-chats";
  const sourceLabel =
    objective?.label ??
    (scope?.kind === "email" || scope?.kind === "reply_draft" ? move.title : (move.record ?? move.title));
  const sourceVersion = objective?.kind === "draft" ? objective.version : objective?.revision;
  const docKey = JSON.stringify([
    move.id,
    objective?.id,
    sourceVersion,
    scope,
    move.kind === "item" && !objective ? move.item.base_version : null,
  ]);
  const suggestion = askDocSuggestion(move);
  const label = moveDocLabel(move);
  const sourceContext = moveDocContext(move, objective);
  const question = askDocQuestion(move.title, suggestion, scope, sourceContext);
  useLayoutEffect(() => {
    return setDocFocus({
      key: docKey,
      label: sourceLabel,
      href,
      suggestions: [{ label, question }],
    });
  }, [href, docKey, sourceLabel, label, question]);
  return { scope, sourceLabel, docKey, sourceContext };
}

function ScopedMoveDoc({
  move,
  record,
  objective,
  ...props
}: Pick<MoveDocProps, "request" | "prompt" | "readOnly" | "note"> & {
  move: HomeMove;
  record: MoveRecord;
  objective: CardObjective | undefined;
}) {
  const { scope, sourceLabel, docKey, sourceContext } = useMoveDocFocus(move, record, objective);
  const objectiveId = objective?.id ?? (move.kind === "item" ? move.item.item_id : move.id);
  return (
    <MoveDoc
      {...props}
      move={move}
      scope={scope}
      label={sourceLabel}
      sourceContext={sourceContext}
      key={props.note ? objectiveId : docKey}
      askKey={docKey}
    />
  );
}

function movePrompt(move: HomeMove, filing: boolean, reply: boolean) {
  if (move.kind === "vendor")
    return move.suggestion.target.kind === "vendor_intro"
      ? "Tell Doc about this pair…"
      : "Tell Doc about this invitation…";
  if (filing) return "Tell Doc where this belongs…";
  return reply ? "Tell Doc about this reply…" : null;
}

export type GroupSwitcherItem = {
  id: string;
  title: string;
  category: string;
  due: string | null;
  tone: MoveTone | undefined;
  overdue: boolean;
};

export function MoveGroupSwitcher({
  kind,
  label,
  items,
  activeId,
  locked,
  onSelect,
}: {
  kind: "deal" | "thread" | "single";
  label: string | null;
  items: readonly GroupSwitcherItem[];
  activeId: string | undefined;
  locked: boolean;
  onSelect: (id: string, opener: HTMLElement, keyboard: boolean) => void;
}) {
  if (items.length < 2) return null;
  const heading =
    kind === "deal" && label
      ? `${items.length} waiting on ${label}`
      : kind === "thread" && label
        ? `${items.length} waiting in ${label}`
        : kind === "single"
          ? `${items.length} stops` // Only Field Notes group without a deal or thread.
          : `${items.length} waiting`;
  return (
    <section className="home-group-switcher" aria-label={heading}>
      <header className="home-group-switcher-head">
        <h3 className="home-group-switcher-title">{heading}</h3>
      </header>
      <ul className="home-group-switcher-list">
        {items.map((item) => {
          const current = item.id === activeId;
          return (
            <li key={item.id}>
              <button
                type="button"
                className="home-group-switcher-item"
                aria-current={current ? "true" : undefined}
                aria-disabled={locked || undefined}
                onClick={(event) => {
                  if (!locked) onSelect(item.id, event.currentTarget, event.detail === 0);
                }}
              >
                <span className="home-group-switcher-dot" data-tone={item.tone} aria-hidden="true" />
                <span className="home-group-switcher-label">{item.title}</span>
                <span className="home-group-switcher-meta">
                  <span>{item.category}</span>
                  {item.due && (
                    <>
                      {" · "}
                      <span className={item.overdue ? "urgent" : undefined}>{item.due}</span>
                    </>
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function MoveFocus({
  move,
  phone,
  close,
  locked,
  record,
  take,
  fee,
  filing = false,
  reply = false,
  actions,
  request,
  objective,
  readOnly = false,
  weeklyReview,
  note,
  groupSwitcher,
  children,
}: {
  move: HomeMove;
  phone: boolean;
  close: () => void;
  locked: boolean;
  record: MoveRecord;
  take?: string | null | undefined;
  fee?: number | undefined;
  filing?: boolean;
  reply?: boolean;
  actions?: ReactNode;
  request?: DocLinkRequest | undefined;
  objective?: CardObjective | undefined;
  readOnly?: boolean;
  weeklyReview?: Pick<Parameters<typeof WeeklyReview>[0], "selectFollowUp" | "rememberSelection">;
  note?: MoveNote | undefined;
  groupSwitcher?: ReactNode;
  children: ReactNode;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  const handlers = useRef({ close, locked });
  handlers.current = { close, locked };
  const [details] = useState(() => document.createElement("div"));
  const [groupHost] = useState(() => {
    const host = document.createElement("div");
    host.className = "home-group-switcher-host";
    return host;
  });
  const [doc] = useState(() => {
    const host = document.createElement("div");
    host.className = "home-ask-doc-host";
    return host;
  });
  const [footer] = useState(() => document.createElement("div"));
  const [lead] = useState(() => {
    const host = document.createElement("div");
    host.className = "home-focus-lead";
    return host;
  });
  const composer = useComposer();
  const { metadata, facts } = moveFacts(record, phone, !!composer?.writing);
  const writing =
    objective && objective.kind !== "draft" && objective.emailId && composer?.available && composer.mode === "Email";
  const titleText = writing ? "Reply by email" : filing ? "Where should I file this email?" : move.title;
  const initial = useRef({ record, facts, move, titleText, filing });
  const surfaceRef = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const first = initial.current;
    const config = {
      record: {
        facts: first.facts,
        ...(first.record.openHref && { openHref: first.record.openHref }),
        title: first.titleText,
        eyebrow: "",
        renderDetails: (body: HTMLElement) => body.append(details),
      },
      // Details stay in view with Ask Doc under them.
      docTab: false,
      onClose: () => handlers.current.close(),
    };
    const surface = phone ? sheet(config) : pane(config);
    const bodyEl = surface.querySelector(".v2-pane-body");
    bodyEl?.prepend(groupHost);
    bodyEl?.after(doc);
    const eyebrow = surface.querySelector(".v2-pane-eyebrow");
    eyebrow?.prepend(moveKindTag(first.move, first.filing));
    // One header strip: the move's kind and its record lead, the record link trails.
    if (eyebrow) surface.querySelector(".v2-pane-band")?.prepend(eyebrow);
    surface.querySelector(".v2-pane-title")?.after(lead);
    const closeButton = surface.querySelector('[aria-label="Close"]');
    surface.querySelector(".v2-pane-actions")?.append(footer);
    if (surface instanceof HTMLDialogElement) {
      const mayClose = (event: Event) => {
        if (handlers.current.locked) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      };
      surface.addEventListener("cancel", mayClose);
      surface.addEventListener(
        "click",
        (event) => {
          if (event.target === surface || (event.target instanceof Node && closeButton?.contains(event.target)))
            mayClose(event);
        },
        { capture: true },
      );
    } else closeButton?.remove();

    anchor.current?.append(surface);
    surfaceRef.current = surface;
    if (surface instanceof HTMLDialogElement) surface.showModal();
    else if (previousDesktopMoveId !== null && previousDesktopMoveId !== first.move.id) {
      const body = surface.querySelector<HTMLElement>(".v2-pane-body");
      const band = surface.querySelector<HTMLElement>(".v2-pane-band");
      if (body) body.dataset.entering = "";
      if (band) band.dataset.entering = "";
    }
    if (!phone) previousDesktopMoveId = first.move.id;
    return () => surface.remove();
  }, [details, doc, footer, groupHost, lead, phone]);

  // A refresh can change the open move, such as a reply that didn't send; its title, status and facts follow.
  const shown = useRef("");
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    const title = surface?.querySelector(".v2-pane-title");
    const band = surface?.querySelector(".v2-pane-band--controls");
    const context = band?.querySelector(".home-focus-context");
    const header = paneHeader(move);
    if (band && header) {
      const label = context ?? document.createElement("span");
      label.className = "home-focus-context";
      label.textContent = header;
      const eyebrow = band.querySelector(".v2-pane-eyebrow");
      if (!context && eyebrow) eyebrow.after(label);
      else if (!context) band.prepend(label);
    } else context?.remove();
    const key = JSON.stringify([phone, titleText, move.category, move.status, filing, facts]);
    if (!surface || !title || key === shown.current) return;
    const switched = shown.current !== "";
    shown.current = key;
    surface.setAttribute("aria-label", titleText);
    title.textContent = titleText;
    surface.querySelector(".v2-pane-eyebrow > .v2-tag")?.replaceWith(moveKindTag(move, filing));
    const next = paneFacts(facts);
    const current = surface.querySelector(".v2-pane-facts");
    if (current && next.childElementCount) current.replaceWith(next);
    else if (current) current.remove();
    else if (next.childElementCount) lead.after(next);
    if (switched && !phone) {
      const body = surface.querySelector<HTMLElement>(".v2-pane-body");
      const band = surface.querySelector<HTMLElement>(".v2-pane-band");
      if (body) {
        delete body.dataset.entering;
        void body.offsetWidth;
        body.dataset.entering = "";
      }
      if (band) {
        delete band.dataset.entering;
        void band.offsetWidth;
        band.dataset.entering = "";
      }
    }
  }, [move, facts, phone, lead, filing, titleText]);

  useLayoutEffect(() => {
    const band = surfaceRef.current?.querySelector(".v2-pane-band");
    if (!band) return;
    const current = band.querySelector("a");
    if (!record.openHref) {
      current?.remove();
      return;
    }
    const open = current ?? document.createElement("a");
    open.className = "v2-btn v2-btn--quiet";
    open.href = record.openHref;
    const label = filing ? "Open source" : scopeFrom(record.openHref)?.kind === "deal" ? "Open deal" : "Open record";
    open.replaceChildren(label, icon("arrow-up-right"));
    if (!current) band.append(open);
  }, [filing, record.openHref]);
  const objectiveId = objective?.id ?? move.id;
  useLayoutEffect(() => {
    if (objectiveId) surfaceRef.current?.querySelector(".v2-pane-body")?.scrollTo({ top: 0 });
  }, [objectiveId]);
  const watch =
    !filing && request && (move.kind === "prep" || move.filter === "email" || move.kind === "date") ? (
      <DocWatches request={request} move home scope={watchScope(move)} />
    ) : null;
  const prompt = movePrompt(move, filing, reply);
  return (
    <div className="home-focus-host" data-filing={filing || undefined} ref={anchor}>
      {groupSwitcher ? createPortal(groupSwitcher, groupHost) : null}
      {createPortal(
        composer?.writing ? (
          <NewEmail />
        ) : weeklyReview ? (
          <WeeklyReview {...weeklyReview} />
        ) : (
          <>
            {children}
            {reply && watch}
          </>
        ),
        details,
      )}
      {!composer?.writing &&
        !weeklyReview &&
        createPortal(
          <>
            {!reply && watch}
            {note?.notice ? (
              <NoticeDoc note={note} notice={note.notice} label={move.title} />
            ) : (
              <ScopedMoveDoc {...{ move, record, objective, request, prompt, readOnly, note }} />
            )}
          </>,
          doc,
        )}
      {createPortal(
        <>
          <NewEmailAction />
          {!composer?.writing && <MoveSummary metadata={metadata} fee={fee} take={take} />}
        </>,
        lead,
      )}
      {createPortal(<MoveActions>{actions}</MoveActions>, footer)}
    </div>
  );
}

function MoveActions({ children }: { children: ReactNode }) {
  const host = useComposer();
  return host?.writing || (host?.available && host.mode === "Email") ? null : children;
}

function MoveSummary({
  metadata,
  fee,
  take,
}: {
  metadata: MoveRecord["facts"];
  fee: number | undefined;
  take: string | null | undefined;
}) {
  return (
    <>
      {(fee !== undefined || metadata.length > 0) && (
        <dl className="home-focus-meta">
          {fee !== undefined && (
            <div>
              <dt>Est. fee</dt>
              <dd>{wholeDollars.format(fee)}</dd>
            </div>
          )}
          {metadata.map(({ label, value, tone }) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd data-tone={tone}>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {take && (
        <p className="home-doc-take">
          <DocSpark />
          <span>
            <strong>Doc's take:</strong> {take}
          </span>
        </p>
      )}
    </>
  );
}

function moveFacts(record: MoveRecord, phone: boolean, writing: boolean) {
  const metadata = phone ? [] : record.facts.filter(({ label }) => label === "Due" || label === "Stage");
  const facts = writing ? [] : phone ? record.facts : record.facts.filter((fact) => !metadata.includes(fact));
  return { metadata, facts };
}
