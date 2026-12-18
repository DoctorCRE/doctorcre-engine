import { useQuery } from "@tanstack/react-query";
import { createContext, useContext, useRef, useState } from "react";
import type { DealChangeRequest } from "../../../../shared/deals.ts";
import type {
  DealDecisions,
  DecisionReview,
  InboundDecision,
  NudgeDecision,
  UndoDecisionNote,
} from "../../../../shared/doc-deal-decisions.ts";
import type { DecisionWatchCommand } from "../../../../shared/doc-watches.ts";
import type { DocLinkRequest } from "../doc-link.ts";
import { postDealDecision, readDecisionEmail } from "./dashboard-read.ts";
import type { DraftEdit, DraftEdits } from "./draft-edits.ts";
import { decisionDraftId, decisionDraftVersion, decisionReply } from "./engine-review.ts";
import { type InboxItem, object, type ReviewClient } from "./inbox.tsx";
import type { DecisionWork } from "./move-queue.ts";
import { ReviewCard } from "./review-card.tsx";

type Command =
  | { path: string; status: "park"; input: Omit<DealChangeRequest, "idempotency_key"> }
  | { path: string; status: "reviewed"; input: Omit<DecisionReview, "idempotency_key"> }
  | { path: string; status: "undone"; input: Omit<UndoDecisionNote, "idempotency_key"> }
  | { path: "watch"; status: "watch"; input: Omit<DecisionWatchCommand, "idempotency_key"> };

type Refresh = (keyboard?: boolean) => Promise<unknown>;

export const DecisionSave = createContext<{
  disabled: boolean;
  saving: (busy: boolean) => void;
  canSave?: () => boolean;
} | null>(null);

async function dealRequest(path: string, init: RequestInit): Promise<Response> {
  const { sessionFetch } = await import(new URL("./ui-private-session.generated.js", import.meta.url).href);
  return sessionFetch(`/api/engine/deals/${path}`, {
    ...init,
    signal: AbortSignal.any([AbortSignal.timeout(10_000), ...(init.signal ? [init.signal] : [])]),
  });
}

async function parkDeal(id: string, body: string) {
  const response = await dealRequest(`${id}/changes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });
  if (response.status >= 400 && response.status < 500) return "refused";
  const result: unknown = await response.json();
  return response.ok && object(result) && result.deal_id === id ? "saved" : "unknown";
}

function DecisionCommand({
  command,
  label,
  disabled,
  onPendingChange,
  refresh,
  saved,
}: {
  command: Command;
  label: string;
  disabled?: boolean;
  onPendingChange?: (pending: boolean) => void;
  refresh: Refresh;
  saved?: () => void;
}) {
  const queue = useContext(DecisionSave);
  const intent = JSON.stringify([command.path, command.input]);
  const request = useRef<{ intent: string; body: string }>(null);
  const lock = useRef(false);
  const [result, setResult] = useState<{ intent: string; state: "saving" | "refused" | "unknown" | "saved" }>();
  const state = result?.intent === intent ? result.state : undefined;

  async function submit(keyboard: boolean) {
    if (lock.current || disabled || queue?.disabled || queue?.canSave?.() === false) return;
    lock.current = true;
    queue?.saving(true);
    try {
      await saveCommand(keyboard);
    } finally {
      lock.current = false;
      queue?.saving(false);
    }
  }

  async function saveCommand(keyboard: boolean) {
    const frozen =
      request.current?.intent === intent
        ? request.current
        : { intent, body: JSON.stringify({ ...command.input, idempotency_key: crypto.randomUUID() }) };
    request.current = frozen;
    setResult({ intent, state: "saving" });
    onPendingChange?.(true);
    const save =
      command.status === "park"
        ? parkDeal(command.path, frozen.body)
        : postDealDecision(command.path, frozen.body, command.status);
    const outcome = await save.catch(() => "unknown" as const);
    if (outcome !== "unknown") {
      request.current = null;
      onPendingChange?.(false);
    }
    setResult({ intent, state: outcome });
    if (outcome !== "saved") return;
    saved?.();
    await refresh(keyboard);
  }

  if (state === "saved")
    return <span role="status">{command.status === "undone" ? "Timeline note undone" : "Saved"}</span>;
  if (state === "refused")
    return (
      <span role="status">
        The decision could not be saved.{" "}
        <button className="v2-btn v2-btn--quiet" type="button" onClick={() => void refresh()}>
          Refresh deal decisions
        </button>
      </span>
    );
  return (
    <>
      <button
        className="v2-btn v2-btn--secondary"
        type="button"
        disabled={disabled || queue?.disabled || result?.state === "saving"}
        onClick={(event) => {
          event.stopPropagation();
          void submit(event.detail === 0);
        }}
      >
        {state === "unknown" ? `Retry ${label}` : state === "saving" ? "Saving…" : label}
      </button>
      {state === "unknown" && <p role="status">Save outcome unconfirmed.</p>}
    </>
  );
}

const activityPath = (activity: string) => encodeURIComponent(activity.toLowerCase());

export function DecisionNoteUndo({
  note,
  refresh,
  disabled,
}: {
  note: DealDecisions["handled"][number];
  refresh: Refresh;
  disabled: boolean;
}) {
  return (
    <DecisionCommand
      command={{
        path: `${activityPath(note.activity_id)}/undo-note`,
        status: "undone",
        input: { deal_id: note.deal_id, change_id: note.effect.change_id },
      }}
      label="Undo timeline note"
      refresh={refresh}
      disabled={disabled}
    />
  );
}

function ParkDeal({ id, seen, refresh }: { id: string; seen: number | undefined; refresh: Refresh }) {
  const [reason, setReason] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const version = useQuery({
    queryKey: ["home-park-deal", id],
    enabled: reason !== null && seen === undefined,
    queryFn: async ({ signal }) => {
      const response = await dealRequest(id, { signal });
      const deal: unknown = await response.json();
      if (
        !response.ok ||
        !object(deal) ||
        deal.deal_id !== id ||
        deal.operating_state !== "active" ||
        typeof deal.seen !== "number" ||
        !Number.isSafeInteger(deal.seen)
      )
        throw Error("Deal unavailable");
      return deal.seen;
    },
  });
  const seen_change_id = seen ?? version.data;
  if (reason === null)
    return (
      <button type="button" className="v2-btn v2-btn--secondary" onClick={() => setReason("")}>
        Park deal
      </button>
    );
  return (
    <>
      <label>
        Parking reason{" "}
        <select
          className="v2-field"
          value={reason}
          disabled={pending}
          onChange={(event) => setReason(event.target.value)}
        >
          <option value="">Choose a reason</option>
          <option value="client_paused">Client paused</option>
          <option value="prospect_never_active">Prospect never active</option>
          <option value="other">Other</option>
        </select>
      </label>
      {version.isError ? (
        <button className="v2-btn v2-btn--quiet" type="button" onClick={() => void version.refetch()}>
          Retry opening deal
        </button>
      ) : seen_change_id !== undefined ? (
        <DecisionCommand
          command={{
            status: "park",
            path: id,
            input: { seen_change_id, fields: { parking_reason: reason, parking_note: null } },
          }}
          disabled={!reason}
          onPendingChange={setPending}
          label="Confirm parking"
          refresh={refresh}
        />
      ) : (
        <span role="status">Checking deal…</span>
      )}
      <button type="button" className="v2-btn v2-btn--quiet" disabled={pending} onClick={() => setReason(null)}>
        Cancel
      </button>
    </>
  );
}

export function WatchActions({
  decision,
  refresh,
  quick = false,
}: {
  decision: NudgeDecision;
  refresh: Refresh;
  quick?: boolean;
}) {
  const active = decision.effects.find((effect) => effect.kind === "watch");
  const watch = active ? { id: active.id, version: active.version } : null;
  const controls: readonly [DecisionWatchCommand["action"], string][] =
    quick || decision.source.kind === "stalled"
      ? [
          ["snooze", quick ? "Snooze" : "Snooze 1 hour"],
          ["end", "Drop"],
        ]
      : watch
        ? [
            ["pause", "Pause watch"],
            ["snooze", "Snooze 1 hour"],
            ["delivery", "Keep watch in Doc"],
            ["end", "End watch"],
          ]
        : [["create", "Watch this"]];
  return controls.map(([action, label]) => (
    <DecisionCommand
      key={`${action}:${watch?.version ?? ""}:${decision.digest}`}
      command={{
        path: "watch",
        status: "watch",
        input: { target: decision.target, basis: decision.digest, watch, action },
      }}
      label={label}
      refresh={refresh}
    />
  ));
}

function NudgeDetails({
  decision,
  readOnly,
  refresh,
}: {
  decision: NudgeDecision;
  readOnly: boolean;
  refresh: Refresh;
}) {
  const stalled = decision.source.kind === "stalled" ? decision.source : null;
  return (
    <>
      {stalled ? (
        <>
          <h3>{decision.deal_name?.trim() || decision.evidence[0]?.label || "Deal follow-up"}</h3>
          <p>{decision.summary ?? decision.evidence[1]?.label ?? `${stalled.event} on ${stalled.last_day}`}</p>
        </>
      ) : (
        <p>
          {decision.reason} ·{" "}
          <time dateTime={decision.due_on}>
            {new Date(`${decision.due_on}T12:00:00Z`).toLocaleDateString("en-US", {
              weekday: "short",
              month: "short",
              day: "numeric",
              timeZone: "America/Chicago",
            })}
          </time>
        </p>
      )}
      {decision.source.kind === "thread" && <blockquote>{decision.source.request}</blockquote>}
      {(stalled || !readOnly) && (
        <div className={stalled ? "work-card-actions" : "inbox-actions"}>
          {stalled && (
            <a className="v2-btn v2-btn--primary" href={`/deals?deal=${decision.deal_id}`}>
              Get back on track
            </a>
          )}
          {stalled && !readOnly && <ParkDeal id={decision.deal_id} seen={stalled.seen_change_id} refresh={refresh} />}
          {!readOnly && <WatchActions decision={decision} refresh={refresh} />}
        </div>
      )}
    </>
  );
}

type DraftEffect = Extract<DealDecisions["decisions"][number]["effects"][number], { kind: "draft" }>;

const audienceAction = { broker: "Reply to broker", client: "Update client" };

function DecisionEmailLink({
  effect,
  dealId,
  refresh,
}: {
  effect: DraftEffect & { draft: Extract<DraftEffect["draft"], { kind: "doc_email" }> };
  dealId: string;
  refresh: Refresh;
}) {
  const { draft, audience } = effect;
  const email = useQuery({
    queryKey: ["home-decision-email", draft.turn_id, draft.version],
    queryFn: ({ signal }) => readDecisionEmail(draft.turn_id, signal),
  });
  if (!email.data)
    return email.isError ? (
      <button className="v2-btn v2-btn--secondary" type="button" onClick={() => void email.refetch()}>
        Retry opening email draft
      </button>
    ) : (
      <span role="status">Opening {audience} draft…</span>
    );
  if (email.data.target_id !== dealId || email.data.version !== draft.version)
    return (
      <p role="status">
        The {audience} draft changed.{" "}
        <button className="v2-btn v2-btn--quiet" type="button" onClick={() => void refresh()}>
          Refresh deal decisions
        </button>
      </p>
    );
  const params = new URLSearchParams({ chat: email.data.conversation_id, turn: draft.turn_id });
  return (
    <a className="v2-btn v2-btn--secondary" href={`/doc-chats?${params}`}>
      {audienceAction[audience]}
    </a>
  );
}

type WorkbenchProps = {
  work: DecisionWork;
  drafts: DraftEdits;
  client: ReviewClient<InboxItem>;
  readOnly: boolean;
  docLinkRequest: DocLinkRequest | undefined;
  refresh: Refresh;
  noteSave: { disabled: boolean; canSave: () => boolean };
};

function reviewDrafts(decision: InboundDecision): DraftEffect[] {
  return decision.effects.filter(
    (effect): effect is DraftEffect =>
      effect.kind === "draft" && (effect.state === "review" || effect.state === "changed"),
  );
}

function draftStore(drafts: DraftEdits, effect: DraftEffect) {
  return effect.draft.kind === "reply" ? drafts.engine : drafts.decisionEmails;
}

function ChangedMessages({
  decision,
  drafts,
  refresh,
  readOnly,
}: Pick<WorkbenchProps, "drafts" | "refresh" | "readOnly"> & { decision: InboundDecision }) {
  const [opened, open] = useState(false);
  const [edits, setEdits] = useState<Record<string, DraftEdit>>({});
  const effects = reviewDrafts(decision);
  const lines = effects.flatMap((effect) => {
    const id = decisionDraftId(effect.draft);
    const edit = edits[id];
    return edit?.subject.trim() && edit.body.trim()
      ? [{ audience: effect.audience, draft: effect.draft, subject: edit.subject, body: edit.body }]
      : [];
  });
  if (decision.questions.length || !decision.basis_hash || readOnly)
    return (
      <>
        {decision.questions.length > 0 && (
          <p role="status">
            Resolve the open questions before reviewing changed messages.{" "}
            <button className="v2-btn v2-btn--quiet" type="button" onClick={() => void refresh()}>
              Refresh evidence
            </button>
          </p>
        )}
        {effects.map((effect) => {
          const id = decisionDraftId(effect.draft);
          const local = draftStore(drafts, effect).read(id);
          return (
            local && (
              <RecoveredDraft
                key={id}
                edit={local}
                label={effect.audience === "broker" ? "Your broker reply" : "Your client update"}
              />
            )
          );
        })}
      </>
    );
  if (!opened)
    return (
      <button className="v2-btn v2-btn--secondary" type="button" onClick={() => open(true)}>
        Review revised messages
      </button>
    );
  return (
    <section aria-label="Re-review messages">
      {effects.map((effect) => {
        const id = decisionDraftId(effect.draft);
        const store = draftStore(drafts, effect);
        const recovered = store.read(id);
        const edit = edits[id] ??
          recovered ?? { subject: "", body: "", baseVersion: String(decisionDraftVersion(effect.draft)) };
        function update(next: DraftEdit) {
          store.write(id, next);
          setEdits((current) => ({ ...current, [id]: next }));
        }
        return (
          <fieldset key={id} className="inbox-actions" style={{ minInlineSize: 0, display: "block" }}>
            <legend>{effect.audience === "broker" ? "Broker reply" : "Client update"}</legend>
            {recovered && !edits[id] && (
              <p role="status">Your unsaved wording is available. Check it against the revised evidence.</p>
            )}
            <label>
              Subject
              <input
                className="v2-field"
                value={edit.subject}
                onChange={(event) => update({ ...edit, subject: event.target.value })}
              />
            </label>
            <label>
              Message
              <textarea
                className="v2-field"
                value={edit.body}
                onChange={(event) => update({ ...edit, body: event.target.value })}
              />
            </label>
            {recovered && !edits[id] && (
              <button type="button" className="v2-btn v2-btn--quiet" onClick={() => update(edit)}>
                Use this wording
              </button>
            )}
          </fieldset>
        );
      })}
      <DecisionCommand
        label="Save reviewed messages"
        disabled={lines.length !== effects.length}
        command={{
          path: `${activityPath(decision.source.activity_id)}/review`,
          status: "reviewed",
          input: {
            deal_id: decision.deal_id,
            previous_hash: decision.basis_hash,
            current_hash: decision.digest,
            drafts: lines,
          },
        }}
        saved={() => {
          for (const effect of effects) {
            const id = decisionDraftId(effect.draft);
            const store = draftStore(drafts, effect);
            if (store.read(id) === edits[id]) store.write(id, null);
          }
        }}
        refresh={refresh}
      />
    </section>
  );
}

export function DealDecisionWorkbench({
  work,
  drafts,
  client,
  readOnly,
  docLinkRequest,
  refresh,
  noteSave,
}: WorkbenchProps) {
  const { decision, nudges } = work;
  const queue = useContext(DecisionSave);
  const [editing, setEditing] = useState(false);
  const changed =
    decision.kind === "inbound" && decision.basis_hash !== null && decision.basis_hash !== decision.digest;
  const ready = decision.effects.filter(
    (effect): effect is DraftEffect => effect.kind === "draft" && effect.state === "review",
  );
  const broker = ready.find((effect) => effect.audience === "broker")?.draft;
  const note = decision.effects.find((effect) => effect.kind === "note");
  return (
    <section
      aria-label={decision.kind === "inbound" ? "Deal decision" : "Deal follow-up"}
      style={{ overflowWrap: "anywhere" }}
    >
      {decision.kind === "nudge" && <NudgeDetails decision={decision} readOnly={readOnly} refresh={refresh} />}
      {nudges.map((nudge) => (
        <NudgeDetails key={nudge.key} decision={nudge} readOnly={readOnly} refresh={refresh} />
      ))}
      {changed && <p role="status">The evidence changed. Review the revised terms and messages.</p>}
      {decision.kind === "inbound" &&
        decision.comparisons.map((comparison) => (
          <div
            key={JSON.stringify([comparison.property_id, comparison.field, comparison.unit, comparison.proposed])}
            className="detail-section"
          >
            <h3>{comparison.field}</h3>
            <p>
              {comparison.previous ? `${comparison.previous} → ` : ""}
              {comparison.proposed ?? "Reading unavailable"} {comparison.unit}
            </p>
            {comparison.page !== null && <p>Page {comparison.page}</p>}
            {comparison.quote && <blockquote>{comparison.quote}</blockquote>}
          </div>
        ))}
      {decision.source.kind !== "stalled" && !!decision.evidence.length && (
        <ul aria-label="Evidence">
          {decision.evidence.map(({ label, href }) => (
            <li key={`${href}:${label}`}>
              <a href={href}>{label}</a>
            </li>
          ))}
        </ul>
      )}
      {!!decision.questions.length && (
        <ul aria-label="Open questions">
          {decision.questions.map(({ text, href, audience }) => (
            <li key={`${href}:${text}:${audience ?? ""}`}>
              <a href={href}>{text}</a>
            </li>
          ))}
        </ul>
      )}
      {decision.kind === "inbound" && note && (
        <div className="inbox-actions">
          <a href={`/deals?deal=${decision.deal_id}&tab=activity&activity=${note.activity_id}`}>Timeline note</a>
          {!readOnly && (
            <DecisionNoteUndo
              key={note.change_id}
              note={{ activity_id: decision.source.activity_id, deal_id: decision.deal_id, effect: note }}
              refresh={refresh}
              disabled={false}
            />
          )}
        </div>
      )}
      {decision.effects.map((effect) =>
        effect.kind === "draft" && (effect.state === "approved" || effect.state === "failed") ? (
          <p key={decisionDraftId(effect.draft)}>
            {effect.audience === "broker" ? "Broker reply" : "Client update"} was approved. The original wording is
            read-only.
            {changed && " Pending copies will be held for review."}
          </p>
        ) : null,
      )}
      {changed ? (
        <ChangedMessages
          key={decision.digest}
          decision={decision}
          drafts={drafts}
          refresh={refresh}
          readOnly={readOnly}
        />
      ) : (
        <div className="inbox-actions">
          {broker?.kind === "reply" && (
            <button
              className="v2-btn v2-btn--secondary"
              type="button"
              aria-expanded={editing}
              onClick={() => setEditing(!editing)}
            >
              Reply to broker
            </button>
          )}
          {ready.map(
            (effect) =>
              effect.draft.kind === "doc_email" && (
                <DecisionEmailLink
                  key={effect.draft.turn_id}
                  effect={{ ...effect, draft: effect.draft }}
                  dealId={decision.deal_id}
                  refresh={refresh}
                />
              ),
          )}
        </div>
      )}
      {!changed && editing && broker?.kind === "reply" && (
        <ReviewCard
          key={`${broker.id}:${broker.revision}:${decision.digest}`}
          item={decisionReply(broker)}
          liveVersion={String(broker.revision)}
          decisionBasis={decision.digest}
          client={client}
          drafts={drafts}
          docLinkRequest={docLinkRequest}
          readOnly={readOnly}
          saveLock={noteSave}
          close={() => setEditing(false)}
          busy={(value) => queue?.saving(value)}
          confirmed={() => void refresh()}
          embedded
        />
      )}
    </section>
  );
}

function RecoveredDraft({ edit, label }: { edit: DraftEdit; label: string }) {
  return (
    <details>
      <summary>{label}</summary>
      <label>
        Subject
        <input type="text" className="v2-field" readOnly value={edit.subject} />
      </label>
      <label>
        Message
        <textarea className="v2-field" readOnly value={edit.body} />
      </label>
    </details>
  );
}

export function RecoveredDecisionDrafts({
  drafts,
  decisions,
  withdrawn,
}: {
  drafts: DraftEdits;
  decisions: readonly DecisionWork[];
  withdrawn: DealDecisions["withdrawn"] | undefined;
}) {
  const active = new Set(
    decisions.flatMap(({ decision }) =>
      decision.effects.flatMap((effect) =>
        effect.kind === "draft" && (effect.state === "review" || effect.state === "changed")
          ? [decisionDraftId(effect.draft)]
          : [],
      ),
    ),
  );
  const replyIds = new Set(drafts.decisionReplies);
  for (const draft of withdrawn ?? []) {
    if (draft.kind === "reply") replyIds.add(draft.id);
  }
  const replies = [...replyIds].flatMap((id) => {
    const edit = drafts.engine.read(id);
    return !active.has(id) && edit ? [{ id, edit }] : [];
  });
  const emails = [...drafts.decisionEmails.entries()].filter(([id]) => !active.has(id));
  if (!replies.length && !emails.length) return null;
  return (
    <section className="home-handled" aria-label="Unsaved deal messages">
      {replies.map(({ id, edit }) => (
        <RecoveredDraft key={id} label="Recover unsaved broker reply" edit={edit} />
      ))}
      {emails.map(([id, edit]) => (
        <RecoveredDraft key={id} label="Recover unsaved email update" edit={edit} />
      ))}
    </section>
  );
}
