import { useQuery } from "@tanstack/react-query";
import { Fragment, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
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
import type { InboxItem, ReviewClient } from "./inbox.tsx";
import type { DecisionWork } from "./move-queue.ts";
import { ReviewCard } from "./review-card.tsx";

type Assessment = {
  review_required: boolean;
  reason?: string;
  action: { id: string; description: string };
  update: string;
  quote?: string | null;
};
type Proposal = {
  assessment_id: string;
  deal_id: string;
  deal_name: string;
  confirm_verb: string;
  assessment: Assessment;
  automatic?: false;
};
type Automatic = {
  assessment_id: string;
  deal_id: string;
  deal_name: string;
  action_title: string;
  quote: string;
  resolved_at: string;
  undo_possible: boolean;
  automatic: true;
};
type Row = Proposal | Automatic;
type Response = {
  schema_version: string;
  proposals: Proposal[];
  automatic_resolutions?: Omit<Automatic, "automatic">[];
};
type Request = { assessment_id: string; decision: string; reason: string; idempotency_key: string };
type Decision = {
  state: "submitting" | "unknown" | "done" | "refused" | "not-owner";
  request?: Request;
  message?: string;
};
type RpcError = { status?: number; code?: string; payload?: { error?: string } };
type Options = {
  container: HTMLElement;
  client: {
    readDealUpdateReviews(): Promise<Response>;
    reviewDealUpdate(request: Request): Promise<{ ok: boolean; decision: string; action_id: string }>;
  };
  initialResult?: Response;
  onChange?: () => void;
  sourceTime(value: string, now: undefined, fallback: string): string;
  readWithDeadline<T>(read: () => Promise<T>, options: { timeoutMs: number }): Promise<T>;
  uuidv4(): string;
};

export function mountDealUpdateReviews({
  container,
  client,
  initialResult,
  onChange = () => {},
  sourceTime,
  readWithDeadline,
  uuidv4,
}: Options) {
  let rows: Row[] = [],
    state: "loading" | "ready" | "error" | "denied" = "loading",
    epoch = 0,
    disposed = false;
  let incomplete = false;
  const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
  const decisions = new Map<string, Decision>();
  const win = container.ownerDocument.defaultView;
  let count = win?.matchMedia?.("(max-width: 700px)").matches ? 1 : 2;
  const refusals: Record<string, string> = {
    overdue_action_changed: "The task changed. Refresh overdue reviews before deciding again.",
    assessment_already_reviewed: "This was already reviewed by the other partner.",
    partner_required: "A partner is required to review this task.",
    newer_change_exists: "A newer change was made to this task, so this can't be undone here.",
    assessment_not_found: "This update is no longer waiting for review.",
    not_action_owner: "Only the task owner can review this task.",
  };
  const root = createRoot(container);
  const button = (action: string, label: string, disabled = false) => (
    <button type="button" className="btn home-outline" data-update-action={action} disabled={disabled}>
      {label}
    </button>
  );
  function render() {
    const active = container.ownerDocument.activeElement;
    const focused = active instanceof (win?.HTMLElement || HTMLElement) && container.contains(active) ? active : null;
    const focusId = focused?.closest<HTMLElement>("[data-update-id]")?.dataset.updateId,
      focusAction = focused?.dataset.updateAction;
    container.setAttribute("aria-busy", String(state === "loading"));
    flushSync(() =>
      root.render(
        <>
          <header className="home-panel-head">
            <h2>Overdue tasks to review</h2>
            {rows.length > count && (
              <span className="home-list-count">
                Showing {Math.min(count, rows.length)} of {rows.length}
              </span>
            )}
          </header>
          {state === "denied" ? (
            <p role="status">Sign in to review overdue tasks.</p>
          ) : state === "error" ? (
            <>
              <p role="status">Could not load overdue reviews.</p>
              {button("refresh", "Retry overdue reviews")}
            </>
          ) : state === "loading" ? (
            <p role="status">Loading overdue reviews…</p>
          ) : incomplete ? (
            <>
              <p role="status">Some overdue reviews are unavailable. Showing usable reviews only.</p>
              {button("refresh", "Retry overdue reviews")}
            </>
          ) : !rows.some((row) => !row.automatic) ? (
            <p className="home-empty">No overdue reviews.</p>
          ) : null}
          {rows.slice(0, count).map((row, index) => {
            const decision = decisions.get(row.assessment_id),
              pending = decision?.state === "submitting",
              unknown = decision?.state === "unknown";
            const disabled = state !== "ready" || pending;
            const automatic = row.automatic;
            const assessing =
              !automatic &&
              ["awaiting_assessment", "assessment_in_progress", "interrupted"].includes(row.assessment.reason || "");
            return (
              <Fragment key={row.assessment_id}>
                {automatic && (index === 0 || !rows[index - 1]?.automatic) && (
                  <div className="detail-section">
                    <h3>Closed automatically</h3>
                  </div>
                )}
                <article className="work-card work-card--stack email-proposal" data-update-id={row.assessment_id}>
                  <h3 className="work-card-title">
                    <a href={`/deals?deal=${encodeURIComponent(row.deal_id)}`}>{row.deal_name}</a>
                  </h3>
                  <div className="work-card-meta">
                    {automatic ? (
                      <>
                        <p>Task · {row.action_title}</p>
                        <p>Closed · {sourceTime(row.resolved_at, undefined, "Date unavailable")}</p>
                      </>
                    ) : (
                      <p>Overdue task · {row.assessment.action.description}</p>
                    )}
                  </div>
                  <div className="work-card-body">
                    <q>{automatic ? row.quote : row.assessment.quote || row.assessment.update}</q>
                    {!automatic && (
                      <p className="email-change">
                        {assessing ? "Still assessing this update." : "Mark this overdue task as done."}
                      </p>
                    )}
                    {decision?.message && <p role="status">{decision.message}</p>}
                  </div>
                  <div className="work-card-actions">
                    <div className="email-controls">
                      {assessing ||
                      decision?.state === "done" ||
                      decision?.state === "not-owner" ? null : decision?.state === "refused" ? (
                        button("refresh", "Refresh overdue reviews")
                      ) : unknown ? (
                        button("replay", "Check outcome", disabled)
                      ) : automatic ? (
                        row.undo_possible ? (
                          button("undo", pending ? "Saving…" : "Undo", disabled)
                        ) : null
                      ) : (
                        <>
                          {button("resolve", pending ? "Saving…" : "Confirm", disabled)}
                          {button("dismiss", "Dismiss", disabled)}
                        </>
                      )}
                    </div>
                  </div>
                </article>
              </Fragment>
            );
          })}
          {rows.length > count && button("show", `Show ${rows.length - count} more`)}
        </>,
      ),
    );
    if (focused) {
      const article = [...container.querySelectorAll<HTMLElement>("[data-update-id]")].find(
        (node) => node.dataset.updateId === focusId,
      );
      const target =
        [...(article || container).querySelectorAll<HTMLButtonElement>("button:not(:disabled)")].find(
          (node) => node.dataset.updateAction === focusAction,
        ) ||
        article?.querySelector<HTMLElement>("button:not(:disabled), a") ||
        container.querySelector<HTMLElement>("button:not(:disabled)");
      target?.focus();
    }
  }
  const retired = () => disposed || state === "denied";
  function retire() {
    epoch++;
    rows = [];
    decisions.clear();
    state = "denied";
    render();
  }
  async function refresh() {
    if (disposed || state === "denied") return;
    const ticket = ++epoch;
    state = "loading";
    render();
    try {
      const result =
        initialResult ?? (await readWithDeadline(() => client.readDealUpdateReviews(), { timeoutMs: 10_000 }));
      initialResult = undefined;
      if (disposed || ticket !== epoch) return;
      const ids = new Set<string>();
      if (
        result?.schema_version !== "deal-update-reviews.v1" ||
        !Array.isArray(result.proposals) ||
        result.proposals.length > 200
      )
        throw Error("Invalid overdue reviews");
      const next: Row[] = result.proposals.filter((row) => {
        const valid =
          text(row?.assessment_id) &&
          !ids.has(row.assessment_id) &&
          text(row.deal_id) &&
          text(row.deal_name) &&
          (row.automatic == null || row.automatic === false) &&
          row.confirm_verb === "review-deal-update" &&
          row.assessment?.review_required === true &&
          text(row.assessment.action?.id) &&
          (row.assessment.reason == null || typeof row.assessment.reason === "string") &&
          typeof row.assessment.action.description === "string" &&
          typeof row.assessment.update === "string" &&
          (row.assessment.quote == null || typeof row.assessment.quote === "string");
        if (valid) ids.add(row.assessment_id);
        return valid;
      });
      if (
        result.automatic_resolutions != null &&
        (!Array.isArray(result.automatic_resolutions) || result.automatic_resolutions.length > 200)
      )
        throw Error("Invalid automatic resolutions");
      for (const row of result.automatic_resolutions || []) {
        if (
          text(row?.assessment_id) &&
          !ids.has(row.assessment_id) &&
          text(row.deal_id) &&
          text(row.deal_name) &&
          (["action_title", "quote", "resolved_at"] as const).every((key) => typeof row[key] === "string") &&
          typeof row.undo_possible === "boolean"
        ) {
          ids.add(row.assessment_id);
          next.push({ ...row, automatic: true });
        }
      }
      incomplete = next.length !== result.proposals.length + (result.automatic_resolutions?.length || 0);
      for (const row of rows)
        if (
          !ids.has(row.assessment_id) &&
          ["unknown", "submitting"].includes(decisions.get(row.assessment_id)?.state || "")
        )
          next.push(row);
      next.sort((a, b) => (a.automatic ? 1 : 0) - (b.automatic ? 1 : 0));
      for (const [id, decision] of decisions) if (decision.state === "refused") decisions.delete(id);
      rows = next;
      state = "ready";
    } catch (caught) {
      // The legacy read rejects with session details outside the standard Error type.
      const error = caught as RpcError;
      if (disposed || ticket !== epoch) return;
      if ([401, 403].includes(error.status || 0) || error.code === "session_changed") return retire();
      state = "error";
    }
    render();
  }
  async function click(event: { target: EventTarget | null }) {
    const target = event.target;
    const control =
      target instanceof (win?.Element || Element) ? target.closest<HTMLButtonElement>("[data-update-action]") : null;
    if (!control || control.disabled || disposed || state === "denied") return;
    if (control.dataset.updateAction === "refresh") return refresh();
    if (control.dataset.updateAction === "show") {
      count = rows.length;
      render();
      return;
    }
    if (state !== "ready") return;
    const row = rows.find(
      (item) => item.assessment_id === control.closest<HTMLElement>("[data-update-id]")?.dataset.updateId,
    );
    if (!row) return;
    const prior = decisions.get(row.assessment_id),
      action = control.dataset.updateAction;
    if (prior?.state === "submitting" || prior?.state === "done" || (prior?.state === "unknown" && action !== "replay"))
      return;
    const request: Request = prior?.request || {
      assessment_id: row.assessment_id,
      decision: action || "",
      reason:
        action === "undo"
          ? "This task should remain open."
          : action === "resolve"
            ? "The quoted update shows this task was handled."
            : "This update does not establish that the task was handled.",
      idempotency_key: uuidv4(),
    };
    decisions.set(row.assessment_id, { state: "submitting", request });
    render();
    try {
      const result = await client.reviewDealUpdate(request);
      if (retired()) return;
      if (
        result?.ok !== true ||
        result.decision !== request.decision ||
        (row.automatic ? !result.action_id : result.action_id !== row.assessment.action.id)
      )
        throw Error("Unverified review outcome");
      decisions.set(row.assessment_id, {
        state: "done",
        message:
          request.decision === "undo"
            ? "Task reopened."
            : request.decision === "resolve"
              ? "Task marked done."
              : "Dismissed. Task remains open.",
      });
      render();
      onChange();
    } catch (caught) {
      // The legacy save attaches the refusal payload to the rejected error.
      const error = caught as RpcError;
      if (retired()) return;
      if (
        error.code === "session_changed" ||
        error.status === 401 ||
        (error.status === 403 && !["partner_required", "not_action_owner"].includes(error.payload?.error || ""))
      )
        return retire();
      if (error.payload?.error && error.payload.error !== "offline") {
        const code = error.payload.error;
        decisions.set(row.assessment_id, {
          state: code === "not_action_owner" ? "not-owner" : "refused",
          message: refusals[code] || "Review was refused. Refresh overdue reviews before deciding again.",
        });
        render();
        return;
      }
      decisions.set(row.assessment_id, {
        state: "unknown",
        request,
        message: "Review outcome unconfirmed. Check outcome to retry the original decision.",
      });
      render();
    }
  }
  container.addEventListener("click", click);
  win?.addEventListener("doctorcre-session-invalidated", retire);
  render();
  return {
    refresh,
    click,
    dispose() {
      disposed = true;
      epoch++;
      rows = [];
      decisions.clear();
      flushSync(() => root.unmount());
      container.removeEventListener("click", click);
      win?.removeEventListener("doctorcre-session-invalidated", retire);
    },
  };
}

type Command =
  | { path: string; status: "reviewed"; input: Omit<DecisionReview, "idempotency_key"> }
  | { path: string; status: "undone"; input: Omit<UndoDecisionNote, "idempotency_key"> }
  | { path: "watch"; status: "watch"; input: Omit<DecisionWatchCommand, "idempotency_key"> };

type Refresh = () => Promise<unknown>;

function DecisionCommand({
  command,
  label,
  disabled,
  refresh,
  saved,
}: {
  command: Command;
  label: string;
  disabled?: boolean;
  refresh: Refresh;
  saved?: () => void;
}) {
  const intent = JSON.stringify([command.path, command.input]);
  const request = useRef<{ intent: string; body: string }>(null);
  const lock = useRef(false);
  const [result, setResult] = useState<{ intent: string; state: "saving" | "refused" | "unknown" | "saved" }>();
  const state = result?.intent === intent ? result.state : undefined;

  async function submit() {
    if (lock.current) return;
    lock.current = true;
    const frozen =
      request.current?.intent === intent
        ? request.current
        : { intent, body: JSON.stringify({ ...command.input, idempotency_key: crypto.randomUUID() }) };
    request.current = frozen;
    setResult({ intent, state: "saving" });
    const outcome = await postDealDecision(command.path, frozen.body, command.status).catch(() => "unknown" as const);
    if (outcome !== "unknown") request.current = null;
    setResult({ intent, state: outcome });
    lock.current = false;
    if (outcome !== "saved") return;
    saved?.();
    await refresh();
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
        disabled={disabled || result?.state === "saving"}
        onClick={() => void submit()}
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

function NudgeDetails({
  decision,
  readOnly,
  refresh,
}: {
  decision: NudgeDecision;
  readOnly: boolean;
  refresh: Refresh;
}) {
  const active = decision.effects.find((effect) => effect.kind === "watch");
  const watch = active ? { id: active.id, version: active.version } : null;
  const controls: readonly [DecisionWatchCommand["action"], string][] = watch
    ? [
        ["pause", "Pause watch"],
        ["snooze", "Snooze until tomorrow"],
        ["delivery", "Keep watch in Doc"],
        ["end", "End watch"],
      ]
    : [["create", "Watch this"]];
  return (
    <>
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
      {decision.source.kind === "thread" && <blockquote>{decision.source.request}</blockquote>}
      {decision.source.kind === "stalled" && <p>{decision.source.event}</p>}
      {!readOnly && (
        <div className="inbox-actions">
          {controls.map(([action, label]) => (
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
          ))}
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
};

function reviewDrafts(decision: InboundDecision): DraftEffect[] {
  return decision.effects.filter(
    (effect): effect is DraftEffect =>
      effect.kind === "draft" && effect.state !== "sent" && effect.state !== "uncertain",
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

export function DealDecisionWorkbench({ work, drafts, client, readOnly, docLinkRequest, refresh }: WorkbenchProps) {
  const { decision, nudges } = work;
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
      {!!decision.evidence.length && (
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
          close={() => setEditing(false)}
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
      decision.effects.flatMap((effect) => (effect.kind === "draft" ? [decisionDraftId(effect.draft)] : [])),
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
