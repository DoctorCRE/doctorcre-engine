import { useQuery } from "@tanstack/react-query";
import { type FormEvent, Fragment, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { openDoc } from "../doc-companion.ts";
import type { DocLinkRequest } from "../doc-link.ts";
import { docSourceContext } from "./ask-doc.ts";
import { docActivity, docsRead } from "./briefing.ts";
import { type AskAction, readPartnerAskCard, savePartnerAsk } from "./dashboard-read.ts";
import { DocSpark } from "./doc-spark.tsx";
import { NewEmail, NewEmailAction, useComposer } from "./email-composer.tsx";
import { askRecordUrl, askResultUrl, askStepUrl } from "./inbox.tsx";
import { MoveDoc, scopeFrom } from "./move-focus.tsx";
import { paneHeader, type QueueMove, type WarmReplyMove } from "./move-queue.ts";
import { OutreachDraft } from "./outreach-draft.tsx";
import type { MeetingRow } from "./today-lines.ts";
import { useScheduleClock } from "./today-meetings.tsx";

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : "Result uncertain. Retry the same request.";

function resolutionStatusText(kind: "reply" | "step", alreadyDecided: boolean | undefined) {
  if (alreadyDecided) return kind === "reply" ? "A reply was already saved." : "A step was already saved.";
  return kind === "reply" ? "Reply saved." : "Step saved.";
}

function PartnerAskEditForm({
  editing,
  saving,
  onSubmit,
  onCancel,
}: {
  editing: "reply" | "make-step";
  saving: boolean;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}) {
  return (
    <form onSubmit={onSubmit}>
      <fieldset disabled={saving}>
        <label>
          {editing === "reply" ? "Reply" : "Step"}
          <textarea name="text" required maxLength={10_000} rows={3} />
        </label>
        {editing === "make-step" && (
          <label>
            Due date <input type="date" name="due_on" required />
          </label>
        )}
        <div className="inbox-actions">
          <button type="submit" className="inbox-primary">
            {editing === "reply" ? "Save reply" : "Save step"}
          </button>
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </fieldset>
    </form>
  );
}

export function PartnerAskCard({
  itemId,
  save,
  updated,
  openRecord,
}: {
  itemId: string;
  save: (busy: boolean) => void;
  updated: (remove: boolean) => void;
  openRecord?: ((opener: HTMLButtonElement) => void) | undefined;
}) {
  const exact = useQuery({
    queryKey: ["partner-ask", itemId],
    queryFn: ({ signal }) => readPartnerAskCard(itemId, signal),
  });
  const [editing, edit] = useState<"reply" | "make-step" | null>(null);
  const [error, setError] = useState("");
  const [existingStep, setExistingStep] = useState<string | null>(null);
  const [answer, setAnswer] = useState<Awaited<ReturnType<typeof savePartnerAsk>> | null>(null);
  const [saving, setSaving] = useState(false);
  const attempt = useRef<{ fingerprint: string; key: string } | null>(null);
  const writing = useRef(false);
  if (exact.isPending) return <p role="status">Loading ask…</p>;
  if (exact.isError)
    return (
      <div className="inbox-actions">
        <p role="alert">{errorMessage(exact.error)}</p>
        <button type="button" onClick={() => void exact.refetch()}>
          Retry
        </button>
      </div>
    );
  const { item, ask, author } = exact.data;
  if ("proposalHref" in ask)
    return (
      <div className="home-partner-ask">
        <p>Proposal from {author}</p>
        <a className="inbox-source" href={ask.proposalHref}>
          Open proposal
        </a>
      </div>
    );
  const note = ask.source.kind === "note";
  const resolved = answer?.kind === "resolved" ? answer : null;
  const resolution = resolved?.receipt.resolution ?? ask.resolution;
  const hasRead = answer?.kind === "read" || ask.first_read_at !== null || resolution !== null;
  const record = askRecordUrl(ask.target);

  async function submit(action: AskAction) {
    if (writing.current || resolution || !navigator.onLine) return;
    writing.current = true;
    setSaving(true);
    save(true);
    setError("");
    setExistingStep(null);
    const fingerprint = JSON.stringify(action);
    if (attempt.current?.fingerprint !== fingerprint) attempt.current = { fingerprint, key: crypto.randomUUID() };
    try {
      const result = await savePartnerAsk(ask, action, attempt.current.key);
      attempt.current = null;
      if (result.kind === "open-step") {
        setError("You already have an open step on this record.");
        setExistingStep(result.nextStepId);
        return;
      }
      setAnswer(result);
      if (result.kind === "resolved") edit(null);
      updated(result.kind === "read" && !note);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      writing.current = false;
      setSaving(false);
      save(false);
    }
  }

  function submitEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const text = String(fields.get("text") ?? "").trim();
    if (!editing || !text) {
      setError("Enter the words you want to save.");
      return;
    }
    void submit(
      editing === "reply"
        ? { kind: "reply", summary: text }
        : { kind: "make-step", what: text, due_on: String(fields.get("due_on") ?? "") },
    );
  }

  return (
    <div className="home-partner-ask">
      <p>{note ? `Note from ${author}` : `Step assigned by ${author}`}</p>
      {openRecord && (
        <button
          id={`home-evidence-${itemId}`}
          type="button"
          aria-haspopup="dialog"
          disabled={saving}
          onClick={(event) => openRecord(event.currentTarget)}
        >
          Open record
        </button>
      )}
      <p>
        <a className="inbox-source" href={record}>
          {item.context_label ?? "Open record"}
        </a>
        {" · "}
        <a className="inbox-source" href={askResultUrl(ask.target, ask.source)}>
          {note ? "Open source note" : "Open assigned step"}
        </a>
      </p>
      {resolution ? (
        <p role="status">
          {resolutionStatusText(resolution.kind, resolved?.alreadyDecided)}{" "}
          <a className="inbox-source" href={askResultUrl(ask.target, resolution)}>
            {resolution.kind === "reply" ? "Open reply" : "Open step"}
          </a>
        </p>
      ) : (
        <div className="inbox-actions">
          {!hasRead && (
            <button type="button" disabled={saving} onClick={() => void submit({ kind: "read" })}>
              Mark read
            </button>
          )}
          {note && !editing && (
            <>
              <button type="button" disabled={saving} onClick={() => edit("reply")}>
                Reply
              </button>
              <button type="button" disabled={saving} onClick={() => edit("make-step")}>
                Make it my step
              </button>
            </>
          )}
        </div>
      )}
      {editing && (
        <PartnerAskEditForm
          editing={editing}
          saving={saving}
          onSubmit={submitEdit}
          onCancel={() => {
            edit(null);
            setError("");
            setExistingStep(null);
          }}
        />
      )}
      {saving && <p role="status">Saving…</p>}
      {error && (
        <p role="alert">
          {error}{" "}
          {existingStep && (
            <a className="inbox-source" href={askStepUrl(ask.target, existingStep)}>
              Open existing step
            </a>
          )}
        </p>
      )}
    </div>
  );
}

export function renderMoveTitle(title: string) {
  if (!title.includes(" · ")) return title;
  const parts = title.split(" · ");
  let cursor = 0;
  return parts.map((part, index) => {
    const start = cursor;
    cursor += part.length + 3;
    if (index === parts.length - 1) return <Fragment key={`${start}:${part}`}>{part}</Fragment>;
    const split = part.lastIndexOf(" ");
    const head = split >= 0 ? part.slice(0, split + 1) : "";
    const tail = split >= 0 ? part.slice(split + 1) : part;
    return (
      <Fragment key={`${start}:${part}`}>
        {head}
        <span className="home-middot">{tail} ·</span>{" "}
      </Fragment>
    );
  });
}

export function WarmReplyFocus({
  move,
  actor,
  phone,
  close,
  notice,
  request,
  groupSwitcher,
}: {
  request: DocLinkRequest | undefined;
  move: WarmReplyMove;
  actor: "joe" | "dell" | null | undefined;
  phone: boolean;
  close: () => void;
  notice: ReactNode;
  groupSwitcher?: ReactNode;
}) {
  return (
    <ReviewMovePane
      move={move}
      header={paneHeader(move)}
      phone={phone}
      close={close}
      openHref={move.openHref}
      groupSwitcher={groupSwitcher}
      footer={
        move.contact && actor ? (
          <MoveDoc
            title={move.title}
            label={move.title}
            scope={scopeFrom(move.openHref)}
            sourceContext={docSourceContext(
              move.title,
              ...move.facts.map(({ label, value }) => `${label}: ${value}`),
              `Home move: ${move.id}`,
            )}
            request={request}
            readOnly={false}
            prompt={null}
          />
        ) : undefined
      }
      openLabel="Open"
    >
      {notice}
      <dl className="v2-pane-facts">
        {move.facts.map(({ label, value }) => (
          <div className="home-warm-reply-fact" key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <OutreachDraft move={move} actor={actor} />
    </ReviewMovePane>
  );
}

export function ReviewMovePane({
  move,
  phone,
  close,
  openHref,
  openLabel,
  footer,
  title = move.title,
  header,
  locked = false,
  focusComposer = false,
  groupSwitcher,
  children,
}: {
  move: Pick<QueueMove, "title" | "category" | "status">;
  phone: boolean;
  close: () => void;
  openHref?: string;
  openLabel: string;
  footer?: ReactNode;
  title?: string;
  header?: string | null;
  locked?: boolean;
  focusComposer?: boolean;
  groupSwitcher?: ReactNode;
  children: ReactNode;
}) {
  const writing = useComposer()?.writing;
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    if (!phone) return;
    dialog.current?.showModal();
    if (focusComposer) dialog.current?.querySelector<HTMLInputElement>(".home-ask-doc input")?.focus();
  }, [phone, focusComposer]);
  const content = (
    <>
      <header className="v2-pane-band v2-pane-band--controls">
        <div className="v2-pane-eyebrow">
          <span className="v2-tag" data-status={move.status}>
            {move.status && <span className="v2-status-glyph" aria-hidden="true" />}
            {move.category}
          </span>
        </div>
        {header && <span className="home-focus-context">{header}</span>}
        {phone && (
          <button className="v2-btn v2-btn--quiet" type="button" disabled={locked} onClick={close} aria-label="Close">
            Close
          </button>
        )}
      </header>
      <div className="v2-pane-body">
        {groupSwitcher}
        <h2 className="v2-pane-title">{title}</h2>
        <NewEmailAction />
        {writing ? <NewEmail /> : children}
      </div>
      {!writing && footer && <div className="home-ask-doc-host">{footer}</div>}
      {openHref && (
        <footer className="v2-pane-actions">
          <a className="v2-btn v2-btn--primary" href={openHref}>
            {openLabel}
          </a>
        </footer>
      )}
    </>
  );
  return (
    <div className="home-focus-host">
      {phone ? (
        <dialog
          ref={dialog}
          className="v2-sheet"
          onClose={close}
          onCancel={(event) => {
            if (locked) event.preventDefault();
          }}
          aria-label={move.title}
        >
          {content}
        </dialog>
      ) : (
        <aside className="v2-pane" aria-label={move.title}>
          {content}
        </aside>
      )}
    </div>
  );
}

export function DocsRead({
  moves,
  today,
  meetings,
  lead,
  count,
  strip,
  children,
}: {
  moves: readonly QueueMove[] | undefined;
  lead: { label: string; rank_reason: string } | undefined;
  count: number;
  strip: ReactNode;
  today: string;
  meetings: readonly MeetingRow[];
  children: ReactNode;
}) {
  const now = useScheduleClock(meetings);
  const read = lead
    ? [
        `${count} move${count === 1 ? "" : "s"}.`,
        `Start with ${lead.label}. ${lead.rank_reason}.`,
        docsRead([], today, now, meetings),
      ]
        .filter(Boolean)
        .join(" ")
    : docsRead(moves, today, now, meetings, count);
  const activity = docActivity(moves);
  if (!read && !strip) return children;
  return (
    <div className="home-docs-read">
      <header>
        <strong>
          <DocSpark />
          Doc's read
        </strong>
        {children}
      </header>
      {read && <p>{read}</p>}
      {strip}
      {activity && <div className="home-docs-activity">{activity}</div>}
    </div>
  );
}

export function AskDocLaunch() {
  const [slot, setSlot] = useState<Element | null>(null);
  useLayoutEffect(() => {
    setSlot(document.querySelector("#appTopbar .home-topbar-slot"));
  }, []);
  if (!slot) return null;
  return createPortal(
    <button
      type="button"
      className="v2-btn v2-btn--secondary home-ask-doc-launch"
      aria-keyshortcuts="Alt+J"
      title="Ask Doc (Alt+J)"
      onClick={() => openDoc("/doc-chats")}
    >
      <DocSpark />
      <span className="home-ask-doc-label">Ask Doc</span>
      <span className="home-ask-doc-key" aria-hidden="true">
        ⌥J
      </span>
    </button>,
    slot,
  );
}
