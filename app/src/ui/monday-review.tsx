import { type FormEvent, type ReactNode, useCallback, useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { dom } from "./dom.ts";
import { createBoundedRoot } from "./error-boundary.tsx";
import { reportAppFailure } from "./failure-report.ts";
import { FormDate } from "./form-date.tsx";
import type { DealStep, ReviewData, ReviewEdits, ReviewNote } from "./js/live-client.ts";
import { pageScroller } from "./js/touch-layout.ts";
import { mountLiveRefresh } from "./live-channel.ts";
import { parseReviewFacts, type ReviewFacts, reviewFactLines } from "./monday-review-facts.ts";
import { mondayStepDraft } from "./monday-step-draft";
import { privateEditorDraft } from "./private-editor-draft";
import { NoteField, ProspectFollowUp, ProspectNote } from "./prospect-saves";
import { RecordInsightBlock } from "./record-insight.tsx";
import { renderRelationshipOutcomes } from "./relationship-views-outcomes.ts";
import { refreshWhileVisible } from "./visible-refresh";
import { type MountedWeeklyMonday, mountWeeklyCallMonday, type WeeklyMondayOptions } from "./weekly-call/monday.tsx";
import { PartnerSnapshotDisclosure } from "./weekly-call/partner-snapshot.tsx";
import type { WeeklyMondayReviewMark } from "./weekly-call/workspace.tsx";

const MAX_LOOKBACK_WEEKS = 52;

export type ReviewWeek = {
  readonly weekOf: string;
  readonly currentWeek: string;
  readonly previousWeek: string;
  readonly canGoPrevious: boolean;
  readonly isCurrent: boolean;
};

function shiftCalendarDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function mondayOfDay(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  return shiftCalendarDays(day, -((date.getUTCDay() + 6) % 7));
}

function isValidCalendarMonday(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000-")) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value && date.getUTCDay() === 1;
}

export function resolveReviewWeek(requested: string | null, todayDay: string): ReviewWeek {
  const currentWeek = mondayOfDay(todayDay);
  const earliestWeek = shiftCalendarDays(currentWeek, -7 * MAX_LOOKBACK_WEEKS);
  const weekOf =
    requested && isValidCalendarMonday(requested) && requested >= earliestWeek && requested <= currentWeek
      ? requested
      : currentWeek;
  const previousWeek = shiftCalendarDays(weekOf, -7);
  return {
    weekOf,
    currentWeek,
    previousWeek,
    canGoPrevious: previousWeek >= earliestWeek,
    isCurrent: weekOf === currentWeek,
  };
}

export function reviewWeekUrl(href: string, targetWeek: string | null): string {
  const url = new URL(href);
  if (targetWeek) url.searchParams.set("week", targetWeek);
  else url.searchParams.delete("week");
  url.searchParams.delete("item");
  return `${url.pathname}${url.search}${url.hash}`;
}

type Stamp = Pick<ReviewNote, "by" | "at">;
type ReviewItem = {
  kind: "deal" | "prospect";
  id: string;
  name: string;
  owner: string | null;
  phase: string | null;
  status: keyof typeof statusLabels | null;
  attention: boolean;
  step: string | null;
  due: string | null;
  note: ReviewNote | null;
  reviewed: (Stamp & { id: string | null }) | null;
  seen: number | null;
  reviewVersion: number | null;
  followUps: { owner: string | null; next_step_id: string; change_id: number }[];
  facts: ReviewFacts;
};
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : null);
const version = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
const stamp = (value: Record<string, unknown>) => ({ by: text(value.by), at: text(value.at) });
const itemKey = (item: ReviewItem) => `${item.kind}-${item.id}`;
const stepDueDraft = (id: string) => privateEditorDraft("monday-review-step-due", id);

const statusLabels = {
  closed: "Closed",
  lost: "Lost",
  dropped: "Dropped",
  parked: "Parked",
};

const reviewStages = [
  "research",
  "site_selection",
  "negotiation",
  "legal",
  "due_diligence",
  "closing",
  "other",
  "parked",
  "pending",
];
const stageOrder = new Map(reviewStages.map((value, index) => [value, index]));
const reviewStageLabels = new Map([
  ["other", "Other deals"],
  ["parked", "Parked"],
  ["pending", "Prospects"],
]);

function reviewStage(row: ReviewItem) {
  if (row.kind === "prospect") return "pending";
  if (row.status === "parked") return "parked";
  return row.phase && stageOrder.has(row.phase) ? row.phase : "other";
}

export function parseReview(result: unknown) {
  if (!record(result) || !Array.isArray(result.items)) throw new Error("Invalid review");
  const items = result.items.map((row: unknown): ReviewItem => {
    if (!record(row)) throw new Error("Invalid review item");
    const deal = text(row.deal_id);
    const id = deal ?? text(row.party_id);
    const name = text(row.name);
    if (!id || !name) throw new Error("Invalid review item");
    const steps = Array.isArray(row.follow_ups) ? row.follow_ups.filter(record) : [];
    const step = steps[0];
    const note = record(row.latest_note) ? row.latest_note : null;
    const summary = text(note?.summary);
    return {
      kind: deal ? "deal" : "prospect",
      id,
      name,
      owner: text(row.owner),
      phase: text(row.phase),
      status:
        row.state === "closed" || row.state === "lost" || (!deal && row.state === "dropped")
          ? row.state
          : row.operating_state === "parked"
            ? "parked"
            : null,
      // A deal's attention is the engine's reason; a prospect keeps its partner-set flag.
      attention: deal
        ? Boolean(record(row.attention) && text(row.attention.reason)?.trim())
        : row.needs_attention === true,
      step: deal ? text(row.next_step) : (text(step?.display_title) ?? text(step?.what)),
      due: text(deal ? row.next_date : step?.due_on),
      note: note && summary ? { ...stamp(note), id, summary } : null,
      reviewed: record(row.reviewed) ? { ...stamp(row.reviewed), id: text(row.reviewed.review_id) } : null,
      facts: parseReviewFacts(row),
      seen: version(row.seen),
      reviewVersion: version(row.seen_change_id),
      followUps: steps.flatMap((value) => {
        const next_step_id = text(value.next_step_id),
          change_id = version(value.change_id);
        return next_step_id && change_id !== null ? [{ next_step_id, change_id, owner: text(value.owner) }] : [];
      }),
    };
  });
  return { items, outcomes: result.relationship_outcomes };
}

function Notes({ notes, data }: { notes: ReviewNote[]; data: ReviewData }) {
  return notes.length ? (
    notes.map((note) => {
      const author = data.authorLabel(note.by);
      return (
        <div key={note.id}>
          <p>
            {author ? (
              <>
                <strong>{author}</strong> · {data.timeLabel(note.at)}
              </>
            ) : (
              data.timeLabel(note.at)
            )}
          </p>
          <p className="note-original">{note.summary}</p>
        </div>
      );
    })
  ) : (
    <p>No notes yet.</p>
  );
}

function DealNotes({ id, data, list, revision }: { id: string; data: ReviewData; list: boolean; revision: number }) {
  const [open, setOpen] = useState(!list);
  const [notes, setNotes] = useState<ReviewNote[] | null>(null);
  const [failedRead, setFailedRead] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const readVersion = `${revision}:${attempt}`;
  useEffect(() => {
    if (!open) return;
    return refreshWhileVisible(async (signal) => {
      try {
        const fresh = await data.dealNotes(id, signal);
        if (!signal.aborted) setNotes(fresh);
      } catch {
        if (!signal.aborted) setFailedRead(readVersion);
      }
    });
  }, [open, data.dealNotes, id, readVersion]);
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Latest notes</summary>
      {notes ? (
        <Notes notes={notes} data={data} />
      ) : failedRead === readVersion ? (
        <p>
          Could not load notes.{" "}
          <button className="btn" type="button" onClick={() => setAttempt((value) => value + 1)}>
            Retry
          </button>
        </p>
      ) : (
        <p>Loading notes…</p>
      )}
    </details>
  );
}

function DealEditor({
  row,
  edits,
  saved,
  kind,
}: {
  row: ReviewItem;
  edits: ReviewEdits;
  saved: () => void;
  kind: "note" | "step";
}) {
  const note = kind === "note";
  const [draft] = useState(() => privateEditorDraft(note ? "monday-review-note" : "monday-review-step", row.id));
  const [initialNote] = useState(() => (note ? draft.read() : ""));
  const [dueDraft] = useState(() => (note ? null : stepDueDraft(row.id)));
  const [current, setCurrent] = useState<{ step: DealStep | null; text: string; due: string } | "unavailable">();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const hint = useId();
  const loaded = typeof current === "object" ? current : null;
  const step = loaded?.step ?? null;
  useEffect(() => {
    if (!dueDraft || current !== undefined) return;
    let active = true;
    void edits.step(row.id).then(
      (step) => {
        if (!active) return;
        const savedDue = step?.due_on && step.due_on >= edits.today ? step.due_on : "";
        setCurrent({
          step,
          text: mondayStepDraft(draft, step).read() ?? step?.description ?? "",
          due: mondayStepDraft(dueDraft, step).read() ?? savedDue,
        });
      },
      () => {
        if (active) setCurrent("unavailable");
      },
    );
    return () => {
      active = false;
    };
  }, [current, draft, dueDraft, edits, row.id]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget,
      values = new FormData(form);
    const text = String(values.get("text") ?? "").trim(),
      due = String(values.get("due") ?? "") || null;
    if (!text || busy || (!note && !loaded)) return;
    if (due && due < edits.today) {
      setMessage("Next date must be today or later.");
      return;
    }
    const submittedDraft = draft.read();
    const submittedDue = dueDraft?.read();
    setBusy(true);
    let result: Awaited<ReturnType<ReviewEdits["deal"]>>;
    try {
      result = await edits.deal(row, note ? { kind, text } : { kind, text, due, current: step });
    } catch {
      setMessage("Could not confirm the save. Try again with the same text.");
      setBusy(false);
      return;
    }
    if (result?.status === "ok" || result?.status === "conflict") {
      if (dueDraft) {
        if (draft.read() === submittedDraft) draft.write("");
        if (dueDraft.read() === submittedDue) dueDraft.write("");
        setCurrent(undefined);
      } else if (result.status === "ok") {
        if (draft.read() === submittedDraft) draft.write("");
        const field = form.elements.namedItem("text");
        if (field instanceof HTMLTextAreaElement) field.value = "";
      }
      saved();
    }
    setMessage(
      result?.status === "ok"
        ? note
          ? "Note added."
          : "Next step saved."
        : result?.status === "conflict"
          ? (result.hint ?? result.message ?? "The deal changed. Review it before saving again.")
          : (result?.hint ?? "Could not confirm the save. Try again with the same text."),
    );
    setBusy(false);
  }

  const pastDue = Boolean(step?.due_on && step.due_on < edits.today);
  const overdue = pastDue && row.status !== "closed" && row.status !== "lost";
  return (
    <>
      {!note &&
        (current === undefined ? (
          <p>Loading your next step…</p>
        ) : (
          current === "unavailable" && (
            <p>
              Could not load your next step.{" "}
              <button className="btn" type="button" onClick={() => setCurrent(undefined)}>
                Retry
              </button>
            </p>
          )
        ))}
      {(note || loaded) && (
        <form className="field" onSubmit={(event) => void submit(event)}>
          {note ? (
            <NoteField
              name="text"
              defaultValue={initialNote}
              disabled={busy}
              onChange={(event) => draft.write(event.currentTarget.value)}
            />
          ) : (
            <>
              <label>
                Next step
                <input
                  name="text"
                  required
                  disabled={busy}
                  defaultValue={loaded?.text}
                  onChange={(event) => mondayStepDraft(draft, step).write(event.currentTarget.value)}
                />
              </label>
              <FormDate
                name="due"
                label="Due date"
                min={edits.today}
                disabled={busy}
                value={loaded?.due}
                description={overdue ? hint : undefined}
                onEdit={(value) => {
                  if (dueDraft) mondayStepDraft(dueDraft, step).write(value);
                }}
              />
              {overdue && <small id={hint}>Current next date is overdue.</small>}
              <button className="btn" type="submit" disabled={busy}>
                Save next step
              </button>
            </>
          )}
        </form>
      )}
      {message && <p role="status">{message}</p>}
    </>
  );
}

function ReviewActions({
  row,
  edits,
  list,
  saved,
  marked,
}: {
  row: ReviewItem;
  edits: ReviewEdits;
  list: boolean;
  saved: () => void;
  marked: (row: ReviewItem, changedByOtherPartner: boolean) => void;
}) {
  const [pendingRow, setPendingRow] = useState<ReviewItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [stepOpened, setStepOpened] = useState(false);
  const stepSummary = useRef<HTMLElement>(null);
  useEffect(() => {
    const summary = stepSummary.current;
    if (!summary || row.kind !== "deal") return;
    const discardOnClose = () => {
      if (!summary.closest("details")?.open) return;
      privateEditorDraft("monday-review-step", row.id).write("");
      stepDueDraft(row.id).write("");
    };
    summary.addEventListener("click", discardOnClose);
    return () => summary.removeEventListener("click", discardOnClose);
  }, [row.id, row.kind]);
  async function mark() {
    if (busy) return;
    setBusy(true);
    try {
      const request = pendingRow ?? row;
      const result = await edits.mark(request, pendingRow !== null);
      if (result.ok || result.problem.error === "version_conflict" || result.problem.error === "not_found") {
        setPendingRow(null);
        setFailure("");
        marked(request, !result.ok);
      } else {
        setPendingRow(result.pending ? request : null);
        const error = text(result.problem.error)?.toLowerCase();
        setFailure(
          result.pending
            ? "Could not confirm the review mark."
            : error === "authorization_refused" || error === "actor_not_provisioned"
              ? "This account cannot change the review mark."
              : error === "authentication_required" || error === "session_changed"
                ? "Sign in again to change the review mark."
                : "The review mark could not be saved. Reload the review and try again.",
        );
      }
    } finally {
      setBusy(false);
    }
  }
  const reviewMark = (
    <>
      {row.reviewVersion !== null && (!row.reviewed || row.reviewed.id) && (
        <button className="btn" type="button" disabled={busy} onClick={() => void mark()}>
          {pendingRow ? "Check outcome" : row.reviewed ? "Undo" : "Reviewed"}
        </button>
      )}
      {failure && <p role="alert">{failure}</p>}
    </>
  );
  if (row.status === "dropped") return reviewMark;
  const note =
    row.kind === "deal" ? (
      <DealEditor row={row} edits={edits} saved={saved} kind="note" />
    ) : (
      <ProspectNote id={row.id} client={edits.prospect} saved={saved} />
    );
  return (
    <>
      {reviewMark}
      {list ? (
        <details>
          <summary>Add note</summary>
          {note}
        </details>
      ) : (
        note
      )}
      <details
        onToggle={(event) => {
          if (row.kind === "deal") setStepOpened(event.currentTarget.open);
        }}
      >
        <summary ref={stepSummary}>{row.kind === "deal" ? "Change next step" : "Follow-up"}</summary>
        {row.kind === "deal" ? (
          stepOpened && <DealEditor row={row} edits={edits} saved={saved} kind="step" />
        ) : (
          <ProspectFollowUp
            id={row.id}
            client={edits.prospect}
            saved={saved}
            reload={saved}
            current={row.followUps.find((step) => step.owner === edits.actor)}
          />
        )}
      </details>
    </>
  );
}

function ReviewFactsBlock({
  item,
  data,
  callRow = false,
}: {
  item: Pick<ReviewItem, "kind" | "step" | "due" | "facts">;
  data: Pick<ReviewData, "authorLabel" | "dateLabel">;
  callRow?: boolean;
}) {
  const due = item.due ? data.dateLabel(item.due) : null;
  const lineClass = callRow ? "wc-deal-step" : undefined;
  const { insight } = item.facts;
  return (
    <>
      <p className={lineClass} data-call-anchor={callRow ? "next_step" : undefined}>
        {item.step ? (
          <>
            {item.step}
            {due && ` · Due ${due}`}
          </>
        ) : item.kind === "deal" ? (
          "No next step"
        ) : (
          "No follow-up set."
        )}
      </p>
      {reviewFactLines(item.facts, { person: data.authorLabel, date: data.dateLabel }).map((line) => (
        <p key={line} className={lineClass}>
          {line}
        </p>
      ))}
      {insight && (
        <div
          role="none"
          onKeyDown={callRow ? (event) => event.stopPropagation() : undefined}
          onClick={callRow ? (event) => event.stopPropagation() : undefined}
        >
          {item.kind === "deal" && insight.kind !== "local_context" && <p className={lineClass}>Client context</p>}
          <RecordInsightBlock insight={insight} />
        </div>
      )}
    </>
  );
}

function Item({
  item,
  data,
  list,
  mode,
  revision,
}: {
  item: ReviewItem;
  data: ReviewData;
  list: boolean;
  mode: string | null;
  revision: number;
}) {
  const deal = item.kind === "deal";
  const params = new URLSearchParams({ [deal ? "deal" : "prospect"]: item.id });
  if (item.status === "dropped") params.set("view", "dropped-prospect");
  if (mode) params.set("mode", mode);
  const phase = deal ? data.phaseLabel(item.phase ?? "") : "Prospect";
  const status = item.status && statusLabels[item.status];
  const owner = item.owner ? data.authorLabel(item.owner) : deal ? "Unassigned" : "Unclaimed";
  const key = itemKey(item);
  const prospectNotes = <Notes data={data} notes={item.note ? [item.note] : []} />;
  return (
    <>
      <h2>
        <a
          id={key}
          href={`/deals?${params}`}
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            const reviewUrl = new URL(location.href);
            reviewUrl.searchParams.set("item", key);
            history.replaceState(
              { ...history.state, reviewScroll: pageScroller().scrollTop, reviewLink: key },
              "",
              reviewUrl,
            );
          }}
        >
          {item.name}
        </a>
      </h2>
      <p>
        {[phase, owner, status !== phase && status, item.attention && "Needs attention"].filter(Boolean).join(" · ")}
      </p>
      <ReviewFactsBlock item={item} data={data} />
      {item.reviewed && (
        <p>
          Reviewed by {data.authorLabel(item.reviewed.by)} · {data.timeLabel(item.reviewed.at)}
        </p>
      )}
      {deal ? (
        <DealNotes id={item.id} data={data} list={list} revision={revision} />
      ) : list ? (
        <details>
          <summary>Latest notes</summary>
          {prospectNotes}
        </details>
      ) : (
        prospectNotes
      )}
    </>
  );
}

function ReviewRelationshipOutcomes({ report }: { report: unknown }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = host.current;
    if (!container) return;
    const details = renderRelationshipOutcomes(
      dom(container.ownerDocument),
      report,
      Boolean(container.querySelector("details[open]")),
    );
    container.replaceChildren(...(details ? [details] : []));
  }, [report]);
  return report == null ? null : <div ref={host} />;
}

export function reviewSections(
  rows: readonly ReviewItem[],
  filters: {
    stage: string | null;
    unreviewed: boolean;
    callDealIds: ReadonlySet<string>;
    query: string;
    selected: string | null;
  },
) {
  const { stage, unreviewed, callDealIds, query, selected } = filters;
  const matching = rows
    .filter((row) => (!stage || reviewStage(row) === stage) && (!unreviewed || !row.reviewed))
    // Exclude only deals shown in the active weekly call so parked/ended deals and prospects stay here.
    .filter((row) => row.kind !== "deal" || !callDealIds.has(row.id))
    .filter((row) => row.name.toLowerCase().includes(query))
    .sort((a, b) => (stageOrder.get(reviewStage(a)) ?? 0) - (stageOrder.get(reviewStage(b)) ?? 0));
  const changed: ReviewItem[] = [];
  const other: ReviewItem[] = [];
  const quiet: ReviewItem[] = [];
  for (const row of matching) {
    const comparison = row.kind === "deal" ? row.facts.since?.status : null;
    if (comparison === "changed") changed.push(row);
    else if (comparison === "quiet" && itemKey(row) !== selected) quiet.push(row);
    else other.push(row);
  }
  return { primary: [...changed, ...other], quiet };
}

function ReviewList({
  primary,
  quiet,
  revealQuiet,
  renderRow,
}: {
  primary: ReviewItem[];
  quiet: ReviewItem[];
  revealQuiet: boolean;
  renderRow: (row: ReviewItem) => ReactNode;
}) {
  return (
    <>
      {primary.length > 0 && (
        <ol className="monday-review-items" data-layout="list">
          {primary.map(renderRow)}
        </ol>
      )}
      {quiet.length > 0 && (
        <details open={revealQuiet || undefined}>
          <summary>Quiet deals ({quiet.length})</summary>
          <ol className="monday-review-items" data-layout="list">
            {quiet.map(renderRow)}
          </ol>
        </details>
      )}
    </>
  );
}

function ReviewItems({
  list,
  primary,
  quiet,
  current,
  previous,
  next,
  searching,
  stageFiltered,
  unreviewed,
  rowCount,
  select,
  renderRow,
}: ReturnType<typeof reviewSections> & {
  list: boolean;
  current: ReviewItem | undefined;
  previous: ReviewItem | undefined;
  next: ReviewItem | undefined;
  searching: boolean;
  stageFiltered: boolean;
  unreviewed: boolean;
  rowCount: number;
  select: (item: ReviewItem | undefined) => void;
  renderRow: (row: ReviewItem) => ReactNode;
}) {
  const emptyMessage = searching
    ? "No review items match your search and filters."
    : stageFiltered
      ? "No review items match this stage and filter."
      : rowCount
        ? "Everything is reviewed this week."
        : "No deals or prospects to review this week.";
  if (!current) return <p>{emptyMessage}</p>;
  if (list) {
    return (
      <ReviewList
        primary={searching ? [...primary, ...quiet] : primary}
        quiet={searching ? [] : quiet}
        revealQuiet={stageFiltered || unreviewed}
        renderRow={renderRow}
      />
    );
  }
  return (
    <>
      <ol className="monday-review-items" data-layout="single">
        {renderRow(current)}
      </ol>
      <div className="deal-heading-actions">
        <button className="btn" type="button" disabled={!previous} onClick={() => select(previous)}>
          Back
        </button>
        <button className="btn" type="button" disabled={!next} onClick={() => select(next)}>
          Next
        </button>
      </div>
    </>
  );
}

function Review({
  data,
  weekly,
  week,
}: {
  data: ReviewData;
  weekly: WeeklyMondayOptions | null;
  week: ReviewWeek | null;
}) {
  const [url] = useState(() => new URL(location.href));
  const [list, setList] = useState(url.searchParams.get("layout") !== "single");
  const [stage, setStage] = useState(() => {
    const value = url.searchParams.get("stage");
    return value && stageOrder.has(value) ? value : null;
  });
  const [unreviewed, setUnreviewed] = useState(url.searchParams.has("unreviewed"));
  const [selected, setSelected] = useState(url.searchParams.get("item"));
  const [search, setSearch] = useState("");
  const [rows, setRows] = useState<ReviewItem[] | "unavailable" | null>(null);
  const [outcomes, setOutcomes] = useState<unknown>();
  const mode = url.searchParams.get("mode");
  const [edits, setEdits] = useState<ReviewEdits | null>(null);
  const partnerEdits = useRef<Promise<ReviewEdits | null> | null>(null);
  const [message, setMessage] = useState("");
  const [revision, setRevision] = useState(0);
  const sequence = useRef(0);
  const restored = useRef(false);
  const callHost = useRef<HTMLDivElement>(null);
  const call = useRef<MountedWeeklyMonday | null>(null);
  const [callDealIds, setCallDealIds] = useState<ReadonlySet<string>>(() => new Set());
  const [captureActive, setCaptureActive] = useState(false);
  const updateCallDealIds = useCallback((next: ReadonlySet<string>) => {
    setCallDealIds((previous) =>
      previous.size === next.size && [...next].every((id) => previous.has(id)) ? previous : next,
    );
  }, []);
  const reload = useCallback(
    async (initial = false) => {
      const request = ++sequence.current;
      try {
        const { review, canEdit } = await data.read();
        const fresh = parseReview(review);
        if (canEdit) {
          partnerEdits.current ??= data.edits().catch((error: unknown) => {
            partnerEdits.current = null;
            reportAppFailure("Could not open Monday review editing.", error);
            return null;
          });
        }
        const editing = canEdit ? await partnerEdits.current : null;
        if (request === sequence.current) {
          setEdits(editing ?? null);
          setRows(fresh.items);
          setOutcomes(fresh.outcomes);
          setRevision(request);
        }
        return fresh.items;
      } catch {
        if (request === sequence.current) {
          if (initial) setRows("unavailable");
          else setMessage("Could not reload Monday review. Refresh to see the latest changes.");
        }
        return null;
      }
    },
    [data],
  );
  function load() {
    setRows(null);
    void reload(true);
  }
  useEffect(() => {
    void reload(true);
  }, [reload]);
  useEffect(() => {
    if (!Array.isArray(rows) || restored.current) return;
    restored.current = true;
    pageScroller().scrollTo(0, history.state?.reviewScroll ?? 0);
    document.getElementById(history.state?.reviewLink)?.focus({ preventScroll: true });
  }, [rows]);

  const query = search.trim().toLowerCase();
  const { primary, quiet } = reviewSections(Array.isArray(rows) ? rows : [], {
    stage,
    unreviewed,
    callDealIds,
    query,
    selected: list ? selected : null,
  });
  const visible = [...primary, ...quiet];
  const index = Math.max(
    0,
    visible.findIndex((row) => itemKey(row) === selected),
  );
  const item = visible[index];
  const activeKey = list ? selected : item && itemKey(item);
  const applyRows = useEffectEvent((review: unknown) => {
    const fresh = parseReview(review);
    setSelected((previous) => previous ?? activeKey ?? null);
    setRows(fresh.items);
    setOutcomes(fresh.outcomes);
  });
  useEffect(() => {
    if (!revision) return;
    let liveRead: AbortController | undefined;
    const refresh = async (signal: AbortSignal) => {
      const request = ++sequence.current;
      try {
        const { review } = await data.read(signal);
        if (!signal.aborted && request === sequence.current) applyRows(review);
      } catch (error) {
        if (!signal.aborted && request === sequence.current) {
          reportAppFailure("Could not refresh Monday review.", error);
        }
      }
    };
    const stopPolling = refreshWhileVisible(refresh, { immediate: false, resumeImmediately: true });
    const stopLive = mountLiveRefresh(document, ["deal"], () => {
      liveRead?.abort();
      liveRead = new AbortController();
      return refresh(liveRead.signal);
    });
    return () => {
      stopLive();
      liveRead?.abort();
      stopPolling();
    };
  }, [data, revision]);
  useEffect(() => {
    if (!activeKey) return;
    function rememberPlace(event: PageTransitionEvent) {
      if (event.type === "pageshow" && !event.persisted) return;
      const current = new URL(location.href);
      if (!current.searchParams.has("item") && activeKey) current.searchParams.set("item", activeKey);
      history.replaceState({ ...history.state, reviewScroll: pageScroller().scrollTop }, "", current);
    }
    window.addEventListener("pagehide", rememberPlace);
    // eslint-disable-next-line no-restricted-syntax -- Save once before the private session reloads cached Back visits.
    window.addEventListener("pageshow", rememberPlace, true);
    return () => {
      window.removeEventListener("pagehide", rememberPlace);
      window.removeEventListener("pageshow", rememberPlace, true);
    };
  }, [activeKey]);
  const dealHref = (id: string) => `/deals?${new URLSearchParams({ deal: id, ...(mode && { mode }) })}`;
  useEffect(() => {
    if (!weekly || !callHost.current) return;
    const mounted = mountWeeklyCallMonday(callHost.current, weekly, updateCallDealIds, setCaptureActive);
    call.current = mounted;
    return () => {
      call.current = null;
      mounted.unmount();
    };
  }, [weekly, updateCallDealIds]);
  const bridgeCall = useEffectEvent((rows: ReviewItem[] | "unavailable" | null, edits: ReviewEdits | null) => {
    const deals = new Map(
      Array.isArray(rows) ? rows.filter((row) => row.kind === "deal").map((row) => [row.id, row]) : [],
    );
    call.current?.bridge({
      reviewedMarks: new Map(
        [...deals].flatMap(([id, { reviewed }]): [string, WeeklyMondayReviewMark][] =>
          reviewed?.at && (reviewed.by === "joe" || reviewed.by === "dell")
            ? [[id, { by: reviewed.by, at: reviewed.at }]]
            : [],
        ),
      ),
      dealHref,
      renderRowFacts: (deal) => {
        const row = deals.get(deal.id);
        return row ? <ReviewFactsBlock item={row} data={data} callRow /> : null;
      },
      renderRowActions: (deal) => {
        const row = deals.get(deal.id);
        return (
          row &&
          edits && (
            <ReviewActions
              row={row}
              edits={edits}
              list
              saved={() => void reload()}
              marked={(item, stale) => void marked(item, stale)}
            />
          )
        );
      },
    });
  });
  useEffect(() => bridgeCall(rows, edits), [rows, edits]);
  function show(nextList: boolean, nextFilter: boolean, nextItem = item) {
    setMessage("");
    setList(nextList);
    setUnreviewed(nextFilter);
    setSelected(nextItem ? itemKey(nextItem) : null);
    const url = new URL(location.href);
    if (nextList) url.searchParams.delete("layout");
    else url.searchParams.set("layout", "single");
    if (nextFilter) url.searchParams.set("unreviewed", "1");
    else url.searchParams.delete("unreviewed");
    if (nextItem) url.searchParams.set("item", itemKey(nextItem));
    else url.searchParams.delete("item");
    history.replaceState(history.state, "", url);
  }

  function filterStage(value: string | null) {
    setStage(value);
    setMessage("");
    const next = new URL(location.href);
    if (value) next.searchParams.set("stage", value);
    else next.searchParams.delete("stage");
    history.replaceState(history.state, "", next);
  }

  async function marked(row: ReviewItem, changedByOtherPartner: boolean) {
    const fresh = await reload();
    if (!fresh) return;
    if (changedByOtherPartner) {
      setMessage("Changed by the other partner. Review reloaded.");
      return;
    }
    const stamp = fresh.find((candidate) => itemKey(candidate) === itemKey(row))?.reviewed;
    const current = new URLSearchParams(location.search);
    if (
      list ||
      row.reviewed ||
      !stamp ||
      current.get("layout") !== "single" ||
      current.get("stage") !== stage ||
      (current.has("item") && current.get("item") !== itemKey(row))
    ) {
      setMessage("");
      return;
    }
    const next = visible[visible.findIndex((candidate) => itemKey(candidate) === itemKey(row)) + 1];
    if (next) {
      show(false, unreviewed, next);
      setMessage(`${row.name} reviewed by ${data.authorLabel(stamp.by)} · ${data.timeLabel(stamp.at)}`);
    }
  }

  function renderRow(row: ReviewItem) {
    return (
      <li className="card glass monday-review-item" key={itemKey(row)}>
        <div className="monday-review-summary">
          <Item key={list ? "list" : "single"} item={row} data={data} list={list} mode={mode} revision={revision} />
        </div>
        {edits && (
          <div className="monday-review-actions">
            <ReviewActions
              row={row}
              edits={edits}
              list={list}
              saved={() => void reload()}
              marked={(item, stale) => void marked(item, stale)}
            />
          </div>
        )}
      </li>
    );
  }

  return (
    <>
      <header>
        <a href={mode === "live" ? "/deals?mode=live" : "/deals"}>← Back to deals</a>
        <h1 id="mondayReviewTitle">Monday review</h1>
        {week && (
          <div className="deal-heading-actions">
            {week.canGoPrevious && (
              <button
                className="btn"
                type="button"
                disabled={captureActive}
                title={captureActive ? "Stop recording before switching weeks" : undefined}
                onClick={() => {
                  if (captureActive) return;
                  location.assign(reviewWeekUrl(location.href, week.previousWeek));
                }}
              >
                Previous week
              </button>
            )}
            {!week.isCurrent && (
              <button
                className="btn"
                type="button"
                disabled={captureActive}
                title={captureActive ? "Stop recording before switching weeks" : undefined}
                onClick={() => {
                  if (captureActive) return;
                  location.assign(reviewWeekUrl(location.href, null));
                }}
              >
                This week
              </button>
            )}
          </div>
        )}
        <p role="status">
          {rows === "unavailable"
            ? "Could not load Monday review."
            : rows
              ? `${rows.filter((row) => row.reviewed).length} of ${rows.length} reviewed this week`
              : "Loading this week’s review…"}
        </p>
        {message && <p role="status">{message}</p>}
      </header>
      <div className="wc-section">
        {weekly && week?.isCurrent && (
          <PartnerSnapshotDisclosure labels={data} request={weekly.session.fetch} dealHref={dealHref} />
        )}
        <div ref={callHost} className="monday-review-call" />
      </div>
      {rows === "unavailable" && (
        <button className="btn" type="button" onClick={load}>
          Retry
        </button>
      )}
      {Array.isArray(rows) && (
        <>
          <fieldset className="deal-heading-actions monday-review-controls" aria-label="Review view">
            <button className="chip" type="button" aria-pressed={!list} onClick={() => show(false, unreviewed)}>
              One at a time
            </button>
            <button className="chip" type="button" aria-pressed={list} onClick={() => show(true, unreviewed)}>
              As a list
            </button>
            <label>
              <input type="checkbox" checked={unreviewed} onChange={(event) => show(list, event.target.checked)} /> Not
              reviewed
            </label>
          </fieldset>
          <fieldset className="monday-review-controls monday-review-stages" aria-label="Filter by stage">
            <button className="chip" type="button" aria-pressed={stage === null} onClick={() => filterStage(null)}>
              All stages
            </button>
            {reviewStages.map((value) => (
              <button
                className="chip"
                type="button"
                key={value}
                aria-pressed={stage === value}
                onClick={() => filterStage(value)}
              >
                {reviewStageLabels.get(value) ?? data.phaseLabel(value)}
              </button>
            ))}
          </fieldset>
          <label className="field">
            Search review items
            <input type="search" value={search} onChange={(event) => setSearch(event.currentTarget.value)} />
          </label>
          <div data-review-items>
            <ReviewItems
              list={list}
              primary={primary}
              quiet={quiet}
              current={item}
              previous={visible[index - 1]}
              next={visible[index + 1]}
              searching={Boolean(query)}
              stageFiltered={Boolean(stage)}
              unreviewed={unreviewed}
              rowCount={rows.length}
              select={(row) => show(false, unreviewed, row)}
              renderRow={renderRow}
            />
          </div>
          <ReviewRelationshipOutcomes report={outcomes} />
        </>
      )}
    </>
  );
}

export function mountMondayReview(
  root: HTMLElement,
  data: ReviewData,
  weekly: WeeklyMondayOptions | null = null,
  week: ReviewWeek | null = null,
) {
  createBoundedRoot(root, "monday-review").render(<Review data={data} weekly={weekly} week={week} />);
}
