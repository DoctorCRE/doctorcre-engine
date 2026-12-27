import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { z } from "zod";
import { SharedTurns } from "./doc-chat-display.tsx";
import { chatHref, conversationPath, sharePath, shareTime } from "./doc-chat-launch.ts";
import {
  type ApprovalDecision,
  approvalReceipt,
  type OutgoingShares,
  outgoingShares,
  type SharedCopy,
  type ShareRecipient,
  shareContinued,
  shareCreated,
  sharedCopy,
  shareRevoked,
} from "./doc-chat-schemas.ts";
import { openDoc } from "./doc-companion.ts";
import { DocRequestFailed } from "./doc-email-card.tsx";
import { ApprovalDetails, type ApprovalScope } from "./doc-link-settings.tsx";

type DocFetch = <T>(
  path: string,
  schema: z.ZodType<T>,
  options?: { body?: object; signal?: AbortSignal; boundRead?: boolean },
) => Promise<T>;

export function ShareChatDialog({
  chatId,
  onClose,
  docFetch,
}: {
  chatId: string;
  onClose(): void;
  docFetch: DocFetch;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const lifetime = useRef<AbortController>(null);
  const [list, setList] = useState<OutgoingShares>();
  const [preview, setPreview] = useState<{ recipient: ShareRecipient; copy: SharedCopy }>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(true);
  const path = `${conversationPath(chatId)}/shares`;

  async function loadShares(signal: AbortSignal) {
    const next = await docFetch(path, outgoingShares, { signal });
    if (signal.aborted) return;
    const recipients = next.recipients.map(({ id, name }) => ({ id, name: name.trim().split(/\s+/, 1)[0] ?? "" }));
    setList({ ...next, recipients });
  }

  const loadFirst = useEffectEvent(loadShares);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    dialog.current?.showModal();
    void loadFirst(controller.signal)
      .catch(() => {
        if (!controller.signal.aborted) setNotice("Shares couldn’t be loaded.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (preview) previewHeading.current?.focus();
  }, [preview]);

  async function run(failure: string, work: (signal: AbortSignal) => Promise<void>) {
    const signal = lifetime.current?.signal;
    if (busy || !signal || signal.aborted) return;
    setNotice("");
    setBusy(true);
    try {
      await work(signal);
    } catch {
      if (!signal.aborted) setNotice(failure);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  async function review(recipient: ShareRecipient, signal: AbortSignal) {
    setPreview(undefined);
    const copy = await docFetch(`${path}/preview`, sharedCopy, { body: { recipient_user_id: recipient.id }, signal });
    if (!signal.aborted) setPreview({ recipient, copy });
  }

  function confirm() {
    if (!preview?.copy.turns.length) return;
    const { recipient, copy } = preview;
    void run("The copy couldn’t be shared. Preview it again.", async (signal) => {
      setPreview(undefined);
      try {
        await docFetch(path, shareCreated, {
          body: { recipient_user_id: recipient.id, review_token: copy.review_token },
          signal,
        });
      } catch (error) {
        if (!(error instanceof DocRequestFailed) || error.status !== 409) throw error;
        await review(recipient, signal);
        if (!signal.aborted) setNotice("The preview changed. Review it again before sharing.");
        return;
      }
      if (signal.aborted) return;
      setNotice("Copy shared.");
      setList(undefined);
      try {
        await loadShares(signal);
      } catch {
        if (!signal.aborted) setNotice("Copy shared. Active shares couldn’t be loaded.");
      }
    });
  }

  function revoke(id: string) {
    void run("The copy couldn’t be revoked. Try again.", async (signal) => {
      await docFetch(`${sharePath(id)}/revoke`, shareRevoked, { body: {}, signal });
      if (signal.aborted) return;
      setList((current) => current && { ...current, shares: current.shares.filter(({ share_id }) => share_id !== id) });
      setNotice("Copy revoked.");
    });
  }

  return (
    <dialog
      ref={dialog}
      className="dialog doc-chat__share-dialog"
      aria-labelledby={heading}
      onClose={onClose}
      onCancel={(event) => {
        if (busy && list) event.preventDefault();
      }}
    >
      <header>
        <h2 id={heading}>Share read-only copy</h2>
        <button
          type="button"
          className="v2-btn v2-btn--secondary"
          disabled={busy && !!list}
          onClick={() => dialog.current?.close()}
        >
          Close
        </button>
      </header>
      <div className="dialog-body">
        <p role="status">{notice || (busy && !list ? "Loading shares…" : "")}</p>
        {list ? (
          <>
            {list.recipients.length === 0 && <p>No partner is available for sharing.</p>}
            {list.recipients.map((recipient) => (
              <button
                className="v2-btn v2-btn--secondary"
                disabled={busy}
                type="button"
                key={recipient.id}
                onClick={() =>
                  void run("The preview couldn’t be loaded. Try again.", (signal) => review(recipient, signal))
                }
              >
                Preview for {recipient.name}
              </button>
            ))}
            {preview && (
              <div className="doc-chat__share-preview">
                <h3 tabIndex={-1} ref={previewHeading}>
                  Preview for {preview.recipient.name}
                </h3>
                <p>Check each question and answer, including pasted text.</p>
                <SharedTurns copy={preview.copy} preview docFetch={docFetch} />
                <button
                  className="v2-btn v2-btn--secondary"
                  type="button"
                  disabled={busy || !preview.copy.turns.length}
                  onClick={confirm}
                >
                  Confirm share
                </button>
              </div>
            )}
            {list.shares.length > 0 && (
              <ul aria-label="Active shares">
                {list.shares.map(({ share_id, recipient_user_id, created_at }) => {
                  const recipient = list.recipients.find(({ id }) => id === recipient_user_id)?.name ?? "your partner";
                  return (
                    <li className="doc-chat__share-entry" key={share_id}>
                      <div>
                        <strong>Shared with {recipient}</strong>
                        <div className="doc-chat__note">
                          <time dateTime={created_at}>{shareTime.format(new Date(created_at))}</time>
                        </div>
                      </div>
                      <button
                        className="v2-btn v2-btn--secondary"
                        type="button"
                        disabled={busy}
                        onClick={() => revoke(share_id)}
                      >
                        Revoke
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        ) : (
          !busy && (
            <button
              className="v2-btn v2-btn--secondary"
              type="button"
              onClick={() => void run("Shares couldn’t be loaded.", loadShares)}
            >
              Retry loading shares
            </button>
          )
        )}
      </div>
    </dialog>
  );
}

type SharedView = { kind: "loading" | "unavailable" | "failed" } | { kind: "ready"; copy: SharedCopy };

export function SharedChat({
  id,
  onUnavailable,
  windowNotice,
  docFetch,
}: {
  id: string;
  onUnavailable(): void;
  windowNotice: string;
  docFetch: DocFetch;
}) {
  const [view, setView] = useState<SharedView>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const lifetime = useRef<AbortController>(null);
  const path = sharePath(id);

  function unavailable() {
    setView({ kind: "unavailable" });
    setNotice("");
    onUnavailable();
  }

  async function read(signal: AbortSignal, changed = false) {
    if (!z.guid().safeParse(id).success) return unavailable();
    setView({ kind: "loading" });
    setNotice("");
    try {
      const copy = await docFetch(path, sharedCopy, { signal });
      if (signal.aborted) return;
      setView({ kind: "ready", copy });
      if (changed) setNotice("The copy changed. Review it again before continuing.");
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof DocRequestFailed && error.status === 404) unavailable();
      else setView({ kind: "failed" });
    }
  }

  const readFirst = useEffectEvent(read);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void readFirst(controller.signal);
    return () => controller.abort();
  }, []);

  async function continueChat(copy: SharedCopy) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || busy || !copy.turns.length) return;
    setBusy(true);
    setNotice("");
    try {
      const { conversation_id } = await docFetch(`${path}/continue`, shareContinued, {
        body: { review_token: copy.review_token },
        signal,
      });
      if (!signal.aborted) openDoc(chatHref(conversation_id));
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof DocRequestFailed && error.status === 409) await read(signal, true);
      else if (error instanceof DocRequestFailed && error.status === 404) unavailable();
      else setNotice("Couldn’t continue this chat. Try again.");
      if (!signal.aborted) setBusy(false);
    }
  }

  const message = {
    loading: "Loading shared conversation…",
    failed: "The shared conversation couldn’t be loaded.",
    unavailable: "Shared conversation unavailable.",
    ready: notice,
  }[view.kind];

  return (
    <section aria-label="Shared conversation" className="doc-chat__shared">
      <h2>Read-only copy</h2>
      {windowNotice && <p role="status">{windowNotice}</p>}
      <p role="status">{message}</p>
      {view.kind === "ready" && (
        <>
          <div className="doc-chat__scroll">
            <div>
              <SharedTurns copy={view.copy} docFetch={docFetch} />
            </div>
          </div>
          <div className="doc-chat__actions">
            <button
              className="v2-btn v2-btn--secondary"
              type="button"
              disabled={busy || !view.copy.turns.length}
              onClick={() => void continueChat(view.copy)}
            >
              Continue in my own chat
            </button>
          </div>
        </>
      )}
      {view.kind === "failed" && (
        <button
          className="v2-btn v2-btn--secondary"
          type="button"
          onClick={() => lifetime.current && void read(lifetime.current.signal)}
        >
          Retry loading
        </button>
      )}
    </section>
  );
}

export function DocApprovalCard({
  scope,
  onDecided,
  docFetch,
  primaryClass,
}: {
  scope: ApprovalScope;
  onDecided: () => void;
  docFetch: DocFetch;
  primaryClass: string;
}) {
  const request = useRef<AbortController | null>(null);
  const [pending, setPending] = useState<{ decision: ApprovalDecision; idempotency_key: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState("");
  useEffect(() => () => request.current?.abort(), []);

  async function submit(decision: ApprovalDecision) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const body = pending ?? { decision, idempotency_key: crypto.randomUUID() };
    setPending(body);
    setBusy(true);
    try {
      const { result } = await docFetch(`/approvals/${encodeURIComponent(scope.id)}/decision`, approvalReceipt, {
        body,
        signal: controller.signal,
      });
      if (result.id !== scope.id || result.decision !== body.decision) throw Error("Invalid Doc approval receipt");
      if (!controller.signal.aborted) onDecided();
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof DocRequestFailed && error.status >= 400 && error.status < 500 && error.status !== 429) {
        const code = z.object({ error: z.string() }).safeParse(error.payload).data?.error;
        setRefusal(
          code === "doc_approval_expired" ? "Doc lost this turn; ask again" : "Doc couldn’t apply this decision.",
        );
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  if (refusal) return <p role="status">{refusal}</p>;
  const previewUnavailable = scope.capability === "file_write" && !scope.file_write && !scope.file;
  return (
    <section
      className="v2-decision-card doc-chat__proposal doc-chat__approval"
      aria-labelledby={`approval-${scope.id}`}
    >
      <h2 id={`approval-${scope.id}`}>Approve Doc action</h2>
      <ApprovalDetails scope={scope} />
      {previewUnavailable && <p role="status">The exact file preview is unavailable.</p>}
      <div className="doc-chat__approval-actions">
        {pending ? (
          <button className={primaryClass} type="button" disabled={busy} onClick={() => void submit(pending.decision)}>
            {busy ? "Saving decision…" : "Retry approval"}
          </button>
        ) : (
          <>
            <button className="v2-btn v2-btn--secondary" type="button" onClick={() => void submit("deny")}>
              Deny
            </button>
            <button
              className={primaryClass}
              type="button"
              disabled={previewUnavailable}
              onClick={() => void submit("approve")}
            >
              Approve
            </button>
          </>
        )}
      </div>
    </section>
  );
}
