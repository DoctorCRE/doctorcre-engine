import { useMutation } from "@tanstack/react-query";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { openDoc, setDocFocus } from "../doc-companion.ts";
import { type DocLinkRequest, type DocRecordScope, submitScopedDocQuestion } from "../doc-link.ts";
import { DocWatches } from "../doc-watches.tsx";
import { icon } from "../primitives/icons.ts";
import { pane, paneFacts, type RecordDetail, sheet } from "../primitives/pane.ts";
import { tag } from "../primitives/tag.ts";
import { askDocHref, askDocSuggestion, askDocSuggestionLabel } from "./ask-doc.ts";
import { wholeDollars } from "./briefing.ts";
import { DocSpark } from "./doc-spark.tsx";
import { object } from "./inbox.tsx";
import { type HomeMove, moveTone, paneHeader, type QueueMove } from "./move-queue.ts";
import { WeeklyReview } from "./weekly-review.tsx";

let previousDesktopMoveId: string | null = null;

function moveKindTag(move: QueueMove, filing = false): HTMLElement {
  const node = filing ? tag("File email") : tag(move.category, move.status);
  node.classList.add("home-move-tag");
  node.dataset.tone = moveTone(move);
  return node;
}

function scopeFrom(href: string | undefined): DocRecordScope | undefined {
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
  if (move.kind === "prep") return "Prepare for this meeting";
  if (move.kind === "date") return "Check this deadline";
  if (move.kind === "item" && move.item.research_only) return "Research this practice";
  return move.filter === "email" ? "Draft a reply" : "Draft a follow-up";
}

function MoveDoc({
  move,
  scope,
  request,
  prompt,
}: {
  move: HomeMove;
  scope: DocRecordScope | undefined;
  request: DocLinkRequest | undefined;
  prompt: string | null;
}) {
  const suggestion = askDocSuggestion(move);
  const suggestionLabel = askDocSuggestionLabel(move);
  // A quiet contact's one obvious next move is a check-in, so its question starts written.
  const [question, setQuestion] = useState(move.kind === "quiet" ? suggestion : "");
  const field = useRef<HTMLInputElement>(null);
  const attempt = useRef<{ question: string; key: string } | null>(null);
  const answer = useMutation({
    mutationFn: ({
      request,
      scope,
      question,
      key,
    }: {
      request: DocLinkRequest;
      scope: DocRecordScope;
      question: string;
      key: string;
    }) => submitScopedDocQuestion(request, scope, question, key),
  });

  function ask() {
    const text = question.trim();
    if (!text || answer.isPending || answer.data) return;
    if (!scope || !request) {
      openDoc(askDocHref(move.title, text), { label: move.record ?? move.title });
      return;
    }
    if (attempt.current?.question !== text) attempt.current = { question: text, key: crypto.randomUUID() };
    answer.mutate(
      { request, scope, ...attempt.current },
      { onSuccess: (id) => openDoc(conversationHref(id), { label: move.record ?? move.title }) },
    );
  }

  if (answer.data)
    return (
      <div className="home-ask-doc">
        <a className="v2-btn v2-btn--secondary" href={conversationHref(answer.data)}>
          Open conversation
        </a>
      </div>
    );
  return (
    <form
      className="home-ask-doc"
      aria-label="Ask Doc"
      onSubmit={(event) => {
        event.preventDefault();
        ask();
      }}
    >
      {!question && !prompt && (
        <button
          className="v2-btn v2-btn--quiet home-ask-doc-suggestion"
          type="button"
          title={suggestion}
          onClick={() => {
            setQuestion(suggestion);
            field.current?.focus();
          }}
        >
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
          {suggestionLabel}
        </button>
      )}
      <div className="v2-field home-ask-doc-box">
        <input
          ref={field}
          aria-label="Ask Doc"
          placeholder={prompt ?? `Ask Doc about ${move.record ?? "this move"}`}
          value={question}
          disabled={answer.isPending}
          maxLength={4000}
          onChange={(event) => setQuestion(event.currentTarget.value)}
        />
        <button className="v2-btn v2-btn--secondary" type="submit" disabled={!question.trim() || answer.isPending}>
          {answer.isPending ? "Asking…" : "Ask"}
        </button>
      </div>
      {answer.isError && <p role="alert">Could not confirm the question. Try again.</p>}
    </form>
  );
}

export function MoveFocus({
  move,
  selected,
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
  weeklyReview,
  children,
}: {
  move: HomeMove;
  selected: boolean;
  phone: boolean;
  close: () => void;
  locked: boolean;
  record: Pick<RecordDetail, "facts" | "openHref"> & { docScope?: DocRecordScope };
  take?: string | null | undefined;
  fee?: number | undefined;
  filing?: boolean;
  reply?: boolean;
  actions?: ReactNode;
  request?: DocLinkRequest | undefined;
  weeklyReview?: Pick<Parameters<typeof WeeklyReview>[0], "selectFollowUp" | "rememberSelection">;
  children: ReactNode;
}) {
  const anchor = useRef<HTMLDivElement>(null);
  const handlers = useRef({ close, locked });
  handlers.current = { close, locked };
  const [details] = useState(() => document.createElement("div"));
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
  const metadata = phone ? [] : record.facts.filter(({ label }) => label === "Due" || label === "Stage");
  const facts = phone ? record.facts : record.facts.filter((fact) => !metadata.includes(fact));
  const titleText = filing ? "Where should I file this email?" : move.title;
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
    surface.querySelector(".v2-pane-body")?.after(doc);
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
  }, [details, doc, footer, lead, phone]);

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
  const scope = record.docScope ?? scopeFrom(record.openHref);
  const href = scope ? `/doc-chats?${new URLSearchParams({ [scope.kind]: scope.id })}` : "/doc-chats";
  const suggestion = askDocSuggestion(move);
  const label = moveDocLabel(move);
  useLayoutEffect(() => {
    if (!selected || weeklyReview) return;
    return setDocFocus({
      key: `move:${move.id}`,
      label: move.title,
      href,
      suggestions: [{ label, question: `${move.title}\n\n${suggestion}` }],
    });
  }, [selected, href, move.id, move.title, label, suggestion, weeklyReview]);
  const watch =
    !filing && request && (move.kind === "prep" || move.filter === "email" || move.kind === "date") ? (
      <DocWatches request={request} move home scope={watchScope(move)} />
    ) : null;
  const prompt = filing ? "Tell Doc where this belongs…" : reply ? "Tell Doc about this reply…" : null;
  return (
    <div className="home-focus-host" ref={anchor}>
      {createPortal(
        weeklyReview ? (
          <WeeklyReview {...weeklyReview} />
        ) : (
          <>
            {children}
            {reply && watch}
          </>
        ),
        details,
      )}
      {!weeklyReview &&
        createPortal(
          <>
            {!reply && watch}
            <MoveDoc
              move={move}
              scope={scope}
              key={scope ? `${scope.kind}:${scope.id}` : undefined}
              request={request}
              prompt={prompt}
            />
          </>,
          doc,
        )}
      {createPortal(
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
        </>,
        lead,
      )}
      {createPortal(actions, footer)}
    </div>
  );
}
