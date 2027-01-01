import {
  type CSSProperties,
  type FormEvent,
  Fragment,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { recordInsightRadarHref } from "../../../shared/record-insight.ts";
import type { AttentionItem } from "./deal-attention-model.ts";
import {
  type AskDocSkill,
  type CommandCenter,
  type CommandCenterInput,
  type ContactView,
  type DealInsightEvidence,
  dealCommandCenter,
  draftEmailPrompt,
  type PhaseView,
  type StepTarget,
  type StepView,
  type TrackPhase,
} from "./deal-command-center-model.ts";
import { DealCommission, type SaveCommission } from "./deal-commission-card.tsx";
import { DealLeadContext } from "./deal-lead-context.tsx";
import { MailChanges, type MailReviewPort } from "./deal-mail-changes.tsx";
import { FoldButton, type RailSection, useRailFolds } from "./deal-rail-fold.tsx";
import { DraftSteering } from "./draft-steering.tsx";
import { createBoundedRoot } from "./error-boundary.tsx";
import { privateSession, READ_ONLY_REASON } from "./js/private-session.ts";
import { phoneLabel } from "./js/visual-system.ts";
import { contactPhoneLinks } from "./js/workspace-business-model.ts";
import { DealSurvey } from "./market-survey.tsx";
import { RecordInsightBlock } from "./record-insight.tsx";
import { RelationshipsRecord } from "./relationships/record.tsx";
import { formatCentralDate } from "./territory-radar/model.ts";

export type DealDocPorts = {
  request(path: string, init?: RequestInit): Promise<Response>;
};

/** The Deal Detail handlers the Command Center calls; the page owns every write and dialog. */
export type CommandCenterPorts = {
  mailReview?: MailReviewPort;
  request?: DealDocPorts["request"];
  saveCommission?: SaveCommission;
  editDeal(): void;
  draftEmail(prompt: string): void;
  logUpdate(step: StepView | null): void;
  markDone(target: StepTarget): void;
  reviewSuggestions(): void;
  /** Present only where call review is available. */
  reviewCalls?: () => void;
  /** Only the Ask form submits directly. Shortcuts leave their prompt in the composer. */
  askDoc(prompt: string, options?: { skill?: AskDocSkill; send?: boolean }): void;
  addNote(): void;
  parkDeal(): void;
  openProperty(propertyId: string): void;
  openUnanswered(activityId: string, draftId: string | null): void;
  openProposal(id: string): void;
  openStep(id: string): void;
  compareOffers(): void;
  addContact(): void;
  showActivity(): void;
};

const ICONS = {
  check: <path d="M3 8.5l3 3 7-7" strokeWidth="2.2" />,
  mail: (
    <path d="M2.5 4.5L8 9l5.5-4.5M3.5 3.5h9a1.5 1.5 0 011.5 1.5v6a1.5 1.5 0 01-1.5 1.5h-9A1.5 1.5 0 012 11V5a1.5 1.5 0 011.5-1.5z" />
  ),
  phone: (
    <path d="M5 2.5l1.6 3-1.3 1.2a8 8 0 004 4l1.2-1.3 3 1.6-.6 2.2c-.2.6-.8 1-1.4.9A11 11 0 012.3 4.4c-.1-.6.3-1.2.9-1.4z" />
  ),
  note: <path d="M3 2.5h10v8l-3 3H3zM10 13.5v-3h3M5.5 6h5M5.5 8.5h3" />,
  spark: <path d="M8 1.5l1.6 4.4 4.4 1.6-4.4 1.6L8 13.5 6.4 9.1 2 7.5l4.4-1.6z" />,
  pause: <path d="M6 3.5v9M10 3.5v9" strokeWidth="1.8" />,
  chevron: <path d="M6 3.5L10.5 8 6 12.5" strokeWidth="1.8" />,
  clock: <path d="M8 2.5a5.5 5.5 0 110 11 5.5 5.5 0 010-11zM8 5v3l2 1.5" />,
  edit: <path d="M10.5 2.8l2.7 2.7-7.7 7.7H2.8v-2.7z" />,
  meeting: <path d="M8 14s4.5-4.2 4.5-7.5a4.5 4.5 0 10-9 0C3.5 9.8 8 14 8 14z" />,
};
type IconName = keyof typeof ICONS;
const TOUCH_LABEL = { email: "Email", meeting: "Meeting", note: "Note", activity: "Activity" } as const;
const TOUCH_ICONS = { email: "mail", meeting: "meeting", note: "note", activity: "phone" } as const;

function Icon({ name }: { name: IconName }) {
  return (
    <svg
      className="dcc-icon"
      viewBox="0 0 16 16"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {ICONS[name]}
    </svg>
  );
}

const phaseColor = (key: string) => `var(--phase-${key.replaceAll("_", "-")})`;
const phaseStyle = (key: string): CSSProperties & { "--dcc-phase": string; "--dcc-progress"?: string } => ({
  "--dcc-phase": phaseColor(key),
});
const keepDatesWhole = (text: string) =>
  text.replace(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2})\b/g, "$1\u00A0$2");
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** A small popover that closes on Escape or a click outside its wrapper, without changing the page's height. */
function useDismiss(open: boolean, setOpen: (open: boolean) => void) {
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => {
      if (!(event.target instanceof Node) || !wrap.current?.contains(event.target)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("click", outside);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", outside);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, setOpen]);
  return wrap;
}

function Track({
  phases,
  selected,
  choose,
  showAll,
}: {
  phases: PhaseView[];
  selected: TrackPhase;
  choose(key: TrackPhase): void;
  showAll(key: TrackPhase): void;
}) {
  return (
    <div className="dcc-track" role="tablist" aria-label="Phases">
      {phases.map((phase) => (
        <button
          key={phase.key}
          className="dcc-phase"
          data-state={phase.state}
          type="button"
          role="tab"
          aria-selected={phase.key === selected}
          aria-controls="dcc-playbook"
          style={{
            ...phaseStyle(phase.key),
            ...(phase.todoProgress.total
              ? { "--dcc-progress": String(phase.todoProgress.done / phase.todoProgress.total) }
              : {}),
          }}
          data-progress={phase.state === "active" && !phase.todoProgress.total ? "none" : undefined}
          title={phase.key === selected ? `Show every ${phase.name} step` : undefined}
          onClick={() => (phase.key === selected ? showAll(phase.key) : choose(phase.key))}
        >
          <span className="dcc-phase-bar" />
          <span className="dcc-phase-name">{phase.name}</span>
          {phase.meta && (
            <span className="dcc-phase-meta">
              {phase.meta.split(" · ").map((part, index) => (
                <Fragment key={part}>
                  {index > 0 && <span className="dcc-phase-sep"> · </span>}
                  <span className="dcc-phase-part">
                    {index === 0 && phase.state === "done" && (
                      <span className="dcc-check" aria-hidden="true">
                        ✓{" "}
                      </span>
                    )}
                    {part}
                  </span>
                </Fragment>
              ))}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

function EditDealDetailsButton({ editDeal }: { editDeal(): void }) {
  const editReadOnlyId = useId();
  const readOnly = privateSession()?.readOnly === true;
  if (!readOnly) {
    return (
      <button className="dcc-link" type="button" aria-haspopup="dialog" onClick={editDeal}>
        <Icon name="edit" />
        Edit details
      </button>
    );
  }
  return (
    <>
      <button
        className="dcc-link"
        type="button"
        aria-haspopup="dialog"
        disabled
        title={READ_ONLY_REASON}
        aria-describedby={editReadOnlyId}
      >
        <Icon name="edit" />
        Edit details
      </button>
      <span id={editReadOnlyId} className="dcc-caption">
        {READ_ONLY_REASON}
      </span>
    </>
  );
}

const dealInsightChecks = {
  inquiry: "Review the request",
  warm_reply: "Review the reply",
  public_research: "Verify location and timing",
  post_origin: "Review the source",
  local_context: "Verify location and timing",
};

function DealInsight({
  insight,
  target,
  reveal,
}: {
  insight: NonNullable<CommandCenter["stand"]["insight"]>;
  target: DealInsightEvidence | undefined;
  reveal(section: RailSection): void;
}) {
  const { opener_prompt: _opener, ...internalInsight } = insight;
  const date = formatCentralDate(
    insight.event_date.length === 10 ? `${insight.event_date}T12:00:00Z` : insight.event_date,
  );
  return (
    <div style={{ marginBlockStart: "var(--space-2)", overflowWrap: "anywhere" }}>
      {insight.kind !== "local_context" && <p className="dcc-caption">Client context</p>}
      {target ? (
        <>
          <p>
            {insight.headline} · {insight.date_basis === "detected" && "Detected "}
            {date}
          </p>
          <p>{dealInsightChecks[insight.kind]}</p>
          <details>
            <summary style={{ minBlockSize: 44, alignContent: "center", cursor: "pointer" }}>Evidence</summary>
            <p>{insight.link_reason}</p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-2)" }}>
              <a
                className="v2-btn v2-btn--quiet"
                style={{ minBlockSize: 44, minInlineSize: 44 }}
                href={`#${encodeURIComponent(target.anchor)}`}
                onClick={(event) => {
                  // A fragment navigation makes the Deals router reopen the workspace.
                  event.preventDefault();
                  flushSync(() => reveal(target.section === "radar" ? "radar" : "history"));
                  const row = event.currentTarget.ownerDocument.getElementById(target.anchor);
                  row?.focus({ preventScroll: true });
                  row?.scrollIntoView({ block: "center" });
                }}
              >
                {target.section === "radar" ? "View Territory Radar match" : "View earlier research"}
              </a>
              {target.section === "research" &&
                insight.kind === "public_research" &&
                "radar_item_id" in insight.evidence && (
                  <a
                    className="v2-btn v2-btn--quiet"
                    style={{ minBlockSize: 44, minInlineSize: 44 }}
                    href={recordInsightRadarHref(insight.evidence)}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    All Signals
                  </a>
                )}
            </div>
          </details>
        </>
      ) : (
        <RecordInsightBlock insight={internalInsight} />
      )}
    </div>
  );
}

/** Whose move an item is, then the item; a shape and its color mark how pressing it is. */
function AttentionText({ item: { tone, who, text } }: { item: AttentionItem }) {
  return (
    <>
      <span className="dcc-attention-mark" data-tone={tone} aria-hidden="true" />
      <span className="dcc-attention-text">
        {who && (
          <span className="dcc-attention-who">
            {who.relation} <b>{who.name}</b>
            {who.role && ` · ${who.role}`}
            {text && " · "}
          </span>
        )}
        {text}
      </span>
    </>
  );
}

/** One line however much waits on the deal: the most pressing item, then a count that opens the whole list. */
function Attention({
  items,
  hasSuggestions,
  ports,
}: {
  items: AttentionItem[];
  hasSuggestions: boolean;
  ports: CommandCenterPorts;
}) {
  const sheet = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const lead = items.find(({ tone }) => tone !== "reply");
  if (!items.length) return null;
  const open = (action: NonNullable<AttentionItem["action"]>) => {
    sheet.current?.close();
    if (action.kind === "reply") ports.openUnanswered(action.activityId, action.draftId);
    else if (action.kind === "proposal") ports.openProposal(action.id);
    else ports.openStep(action.id);
  };
  const row = (item: AttentionItem) => {
    const { action, text } = item;
    return action ? (
      <button
        className="dcc-attention-item"
        type="button"
        aria-haspopup="dialog"
        title={text}
        onClick={() => open(action)}
      >
        <AttentionText item={item} />
      </button>
    ) : (
      <span className="dcc-attention-item" title={text}>
        <AttentionText item={item} />
      </span>
    );
  };
  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset is for form fields, and these are links into the deal. */}
      <div className="dcc-attention" role="group" aria-label="Needs attention">
        {lead && row(lead)}
        {items.length > (lead ? 1 : 0) && (
          <button
            className="dcc-attention-count"
            type="button"
            aria-haspopup="dialog"
            onClick={() => sheet.current?.showModal()}
          >
            {items.length} to review
            <Icon name="chevron" />
          </button>
        )}
      </div>
      <dialog ref={sheet} className="dcc-drawer dcc-attention-sheet" aria-labelledby={heading}>
        <header className="dcc-drawer-head">
          <h2 id={heading}>To review</h2>
          {hasSuggestions && (
            <button
              className="btn"
              type="button"
              aria-haspopup="dialog"
              onClick={() => {
                sheet.current?.close();
                ports.reviewSuggestions();
              }}
            >
              Suggested steps
            </button>
          )}
          <button className="btn btn-quiet" type="button" onClick={() => sheet.current?.close()}>
            Close
          </button>
        </header>
        <ul className="dcc-drawer-body dcc-attention-list">
          {items.map((item) => (
            <li key={`${item.who?.name}|${item.text}`}>{row(item)}</li>
          ))}
        </ul>
      </dialog>
    </>
  );
}

function Stand({
  view,
  ports,
  phaseKey,
  reveal,
}: {
  view: CommandCenter;
  ports: CommandCenterPorts;
  phaseKey: TrackPhase;
  reveal(section: RailSection): void;
}) {
  const {
    nextSteps,
    lastNote,
    context,
    attention,
    hasSuggestions,
    updated,
    vitals,
    unanswered,
    insight,
    insightEvidence,
  } = view.stand;
  return (
    <section className="dcc-panel dcc-stand" aria-labelledby="dcc-stand-heading">
      <div>
        <div className="dcc-stand-head">
          <h2 id="dcc-stand-heading">Where we stand</h2>
          {updated && <span className="dcc-caption dcc-fresh">{updated}</span>}
          <EditDealDetailsButton editDeal={ports.editDeal} />
          {vitals.length > 0 && (
            <dl className="dcc-vitals">
              {vitals.map((vital) => (
                <div key={vital.label}>
                  <dt>{vital.label}</dt>
                  <dd>{vital.value}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
        <dl className="dcc-lines" key={phaseKey}>
          {nextSteps !== null && (
            <div>
              <dt>{nextSteps.length === 1 ? "Next step" : "Next steps"}</dt>
              <dd>
                {nextSteps.length ? (
                  <ul>
                    {nextSteps.map((step) => (
                      <li key={step.title}>
                        <span className="dcc-next-title" title={step.title}>
                          {step.title}
                        </span>
                        {step.who && (
                          <>
                            <span className="sr-only"> · </span>
                            <span
                              className="dcc-next-who"
                              data-soon={(step.soon && !step.overdue) || undefined}
                              data-overdue={step.overdue || undefined}
                            >
                              {step.soon && !step.overdue && <span className="sr-only">Due soon, </span>}
                              {step.overdue && "Overdue · "}
                              {step.who}
                            </span>
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <span className="dcc-quiet">No open step</span>
                )}
              </dd>
            </div>
          )}
          <div>
            <dt>Last note</dt>
            <dd title={lastNote ?? undefined}>
              {lastNote === null ? <span className="dcc-quiet">None yet</span> : keepDatesWhole(lastNote)}
            </dd>
          </div>
          {context && (
            <div>
              <dt>Context</dt>
              <dd title={context}>{keepDatesWhole(context)}</dd>
            </div>
          )}
        </dl>
        {unanswered && <NeedsReply email={unanswered} open={ports.openUnanswered} />}
        <Attention items={attention} hasSuggestions={hasSuggestions} ports={ports} />
        {insight && <DealInsight key={insight.source_id} insight={insight} target={insightEvidence} reveal={reveal} />}
      </div>
    </section>
  );
}

function NeedsReply({
  email,
  open,
}: {
  email: NonNullable<CommandCenter["stand"]["unanswered"]>;
  open: CommandCenterPorts["openUnanswered"];
}) {
  const heading = useId();
  return (
    <section className="dcc-reply" aria-labelledby={heading}>
      <Icon name="mail" />
      <div className="dcc-reply-copy">
        <h3 id={heading}>
          Needs a reply <span className="dcc-reply-age">· {email.days}d</span>
        </h3>
        {(email.from || email.subject) && (
          <p className="dcc-reply-from">
            {email.from && <b>{email.from}</b>}
            {email.from && email.subject && " · "}
            {email.subject}
          </p>
        )}
        {email.summary && (
          <p className="dcc-reply-ask" title={email.summary}>
            {email.summary}
          </p>
        )}
      </div>
      <button
        className="btn"
        type="button"
        aria-haspopup="dialog"
        onClick={() => open(email.activityId, email.draftId)}
      >
        {email.draftId ? "Review draft" : "Draft reply"}
      </button>
    </section>
  );
}

function CriticalDates({ dates }: { dates: CommandCenter["stand"]["dates"] }) {
  return (
    dates.length > 0 && (
      <section className="dcc-dates" aria-label="Critical dates">
        {dates.map((date) => (
          <div className="dcc-date" key={date.id} data-urgency={date.urgency ?? undefined}>
            <div className="dcc-caption">{date.label}</div>
            <div className="dcc-date-when">{date.when}</div>
            <div className="dcc-date-rel">
              {date.urgency === "soon" && <span className="sr-only">Due soon, </span>}
              {date.relative}
            </div>
            {date.note && (
              <div className="dcc-date-note" title={date.note}>
                {date.note}
              </div>
            )}
          </div>
        ))}
      </section>
    )
  );
}

function StepMark() {
  return (
    <span className="dcc-mark">
      <Icon name="check" />
    </span>
  );
}

function StepName({ step, className = "", children }: { step: StepView; className?: string; children?: ReactNode }) {
  const buttonClass = className ? `dcc-open ${className}` : "dcc-open";
  return step.card ? (
    <button
      className={buttonClass}
      type="button"
      aria-haspopup="dialog"
      data-workflow-todo={step.card}
      title={step.title}
    >
      {step.title}
      {children}
    </button>
  ) : (
    <span className={className} title={step.title}>
      {step.title}
      {children}
    </span>
  );
}

function StepResult({ step }: { step: StepView }) {
  return step.result ? (
    <span className="dcc-result" title={step.result}>
      {step.result}
    </span>
  ) : null;
}

function ActiveStep({ step, ports, canSave }: { step: StepView; ports: CommandCenterPorts; canSave: boolean }) {
  const { target } = step;
  const next = step.nextMove || step.result;
  return (
    <li className="dcc-step" data-state="active" {...focusTarget(step)}>
      <span className="dcc-mark" />
      <div>
        <StepName step={step} className="dcc-strong" />
        {next && (
          <dl className="dcc-next">
            <dt>{step.nextMove ? "Next move" : "Result"}</dt>
            <dd title={next}>{step.nextMove ? keepDatesWhole(next) : next}</dd>
          </dl>
        )}
        <div className="dcc-actions">
          <button className="btn btn-primary" type="button" onClick={() => ports.draftEmail(draftEmailPrompt(step))}>
            <Icon name="mail" />
            Draft email
          </button>
          <button className="btn" type="button" onClick={() => ports.logUpdate(step)}>
            <Icon name="note" />
            Log update
          </button>
          {target && canSave && (
            <button className="btn" type="button" onClick={() => ports.markDone(target)}>
              <Icon name="check" />
              Mark done
            </button>
          )}
        </div>
      </div>
      <Due step={step} />
    </li>
  );
}

// A Home link to a step focuses its row.
function focusTarget({ target }: StepView) {
  return target ? { tabIndex: -1, "data-detail-focus": `next-step-${target.id}` } : {};
}

function Due({ step }: { step: StepView }) {
  const text = [step.owner, step.due].filter(Boolean).join(" · ");
  return text || step.repeat ? (
    <span
      className="dcc-due"
      data-soon={(step.dueSoon && !step.overdue) || undefined}
      data-overdue={step.overdue || undefined}
    >
      {step.dueSoon && !step.overdue && <span className="sr-only">Due soon, </span>}
      {text}
      {text && step.repeat && " · "}
      {step.repeat && <span>{step.repeat}</span>}
      {step.overdue && (
        <>
          {" "}
          <span>Overdue</span>
        </>
      )}
    </span>
  ) : (
    <span />
  );
}

function Skipped({ steps }: { steps: StepView[] }) {
  const [open, setOpen] = useState(false);
  const wrap = useDismiss(open, setOpen);
  if (!steps.length) return null;
  return (
    <div className="dcc-popover-wrap" ref={wrap}>
      <button
        className="dcc-disclose"
        type="button"
        aria-expanded={open}
        aria-controls="dcc-skipped"
        onClick={() => setOpen(!open)}
      >
        <Icon name="chevron" />
        {steps.length} skipped
      </button>
      <ul className="dcc-popover dcc-skipped" id="dcc-skipped" hidden={!open}>
        {steps.map((step) => (
          <li key={step.id}>
            <StepName step={step} />
            <span>{step.skipReason}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function PlaybookProgress({
  dealState,
  todoProgress,
  openSteps,
}: {
  dealState: CommandCenter["dealState"];
  todoProgress: PhaseView["todoProgress"];
  openSteps: number;
}) {
  if (dealState !== "active") {
    return <span className="dcc-caption">{dealState === "closed" ? "Deal closed" : "Deal lost"}</span>;
  }
  const { done, total } = todoProgress;
  if (!total) return null;
  const percent = Math.round((done / total) * 100);
  return (
    <span className="dcc-caption">
      {done} of {total} to-dos done
      {openSteps > 0 && ` · ${plural(openSteps, "next step")}`}
      <span className="dcc-meter">
        <i style={{ width: `${percent}%` }} />
      </span>
    </span>
  );
}

function playbookEmptyText(dealState: CommandCenter["dealState"], phaseState: PhaseView["state"]) {
  if (dealState !== "active") return "No recorded steps.";
  return phaseState === "upcoming" ? "No steps yet." : "No steps.";
}

function Playbook({
  phase,
  dealState,
  ports,
  canSave,
  showAll,
}: {
  phase: PhaseView;
  dealState: CommandCenter["dealState"];
  ports: CommandCenterPorts;
  canSave: boolean;
  showAll(key: TrackPhase): void;
}) {
  const [showDone, setShowDone] = useState(false);
  const back = useRef<HTMLButtonElement>(null);
  const ended = dealState !== "active";
  const listing = showDone && phase.done.length > 0;
  useEffect(() => {
    if (listing) back.current?.focus();
  }, [listing]);
  const latest = phase.done.at(-1);
  let body: ReactNode;
  if (listing) {
    body = (
      <ul className="dcc-steps">
        {phase.done.map((step) => (
          <li className="dcc-step" data-state="done" key={step.id}>
            <StepMark />
            <StepName step={step} className="dcc-step-title" />
            <span className="dcc-proof">{step.proof}</span>
            <StepResult step={step} />
          </li>
        ))}
      </ul>
    );
  } else {
    body = (
      <>
        {phase.startsAfter && <p className="dcc-caption dcc-starts">After {phase.startsAfter}</p>}
        <ul className="dcc-steps">
          {phase.active && <ActiveStep step={phase.active} ports={ports} canSave={canSave} />}
          {phase.upcoming.map((step) => (
            <li className="dcc-step" key={step.id} {...focusTarget(step)}>
              <span className="dcc-mark" />
              <StepName
                step={step}
                className={phase.state === "upcoming" ? "dcc-step-title dcc-muted" : "dcc-step-title"}
              />
              <Due step={step} />
              <StepResult step={step} />
            </li>
          ))}
        </ul>
        {!latest && !phase.active && !phase.upcoming.length && (
          <p className="dcc-empty">{playbookEmptyText(dealState, phase.state)}</p>
        )}
      </>
    );
  }
  return (
    <section
      className="dcc-panel dcc-playbook"
      id="dcc-playbook"
      role="tabpanel"
      aria-labelledby="dcc-playbook-heading"
      style={phaseStyle(phase.key)}
    >
      <div className="dcc-panel-head">
        <h2 id="dcc-playbook-heading">
          <button className="dcc-head-button" type="button" aria-haspopup="dialog" onClick={() => showAll(phase.key)}>
            {phase.name} playbook
            <Icon name="chevron" />
          </button>
        </h2>
        <PlaybookProgress dealState={dealState} todoProgress={phase.todoProgress} openSteps={phase.openSteps} />
        {listing && (
          <button className="dcc-back" type="button" ref={back} onClick={() => setShowDone(false)}>
            <Icon name="chevron" />
            {phase.state === "done" || ended ? "Collapse" : "Back to active"}
          </button>
        )}
      </div>
      {body}
      {!listing && (latest || phase.more > 0 || phase.skipped.length > 0) && (
        <div className="dcc-playbook-foot">
          {latest && (
            <button className="dcc-done" type="button" aria-expanded={false} onClick={() => setShowDone(true)}>
              <StepMark />
              {phase.doneLabel}
              <Icon name="chevron" />
              <span className="dcc-latest">Latest · {latest.proof}</span>
            </button>
          )}
          {phase.more > 0 && <MoreSteps phase={phase} showAll={showAll} />}
          <Skipped steps={phase.skipped} />
        </div>
      )}
    </section>
  );
}

function MoreSteps({ phase, showAll }: { phase: PhaseView; showAll(key: TrackPhase): void }) {
  return (
    <button className="dcc-later" type="button" aria-haspopup="dialog" onClick={() => showAll(phase.key)}>
      +{plural(phase.more, "more step")}
    </button>
  );
}

function DrawerStep({ step, state }: { step: StepView; state: "done" | "active" | "open" | "skipped" }) {
  const note =
    state === "done"
      ? step.proof
      : state === "skipped"
        ? step.skipReason
        : [step.owner, step.due].filter(Boolean).join(" · ");
  return (
    <li
      className="dcc-step"
      data-state={state === "active" || state === "done" ? state : undefined}
      data-skipped={state === "skipped" || undefined}
    >
      {state === "done" ? <StepMark /> : <span className="dcc-mark" />}
      <StepName step={step} className="dcc-step-title">
        {state === "skipped" && <span className="sr-only"> (not needed)</span>}
      </StepName>
      <span className="dcc-due" data-overdue={(state !== "done" && step.overdue) || undefined}>
        {note}
      </span>
      <StepResult step={step} />
    </li>
  );
}

/** Every phase's steps in one scrolling sheet, so the Overview itself never has to scroll to show them. */
function StepsDrawer({ phases, focus, close }: { phases: PhaseView[]; focus: TrackPhase | null; close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const sheet = dialog.current;
    if (!sheet || focus === null) return;
    if (!sheet.open) sheet.showModal();
    sheet.querySelector(`[data-phase="${focus}"]`)?.scrollIntoView({ block: "start" });
  }, [focus]);
  return (
    <dialog ref={dialog} className="dcc-drawer" aria-labelledby="dcc-drawer-heading" onClose={close}>
      <header className="dcc-drawer-head">
        <h2 id="dcc-drawer-heading">Playbook steps</h2>
        <button className="btn btn-quiet" type="button" onClick={() => dialog.current?.close()}>
          Close
        </button>
      </header>
      <div className="dcc-drawer-body">
        {focus !== null &&
          phases.map((phase) => (
            <section
              key={phase.key}
              className="dcc-drawer-phase"
              data-phase={phase.key}
              aria-labelledby={`dcc-drawer-${phase.key}`}
              style={phaseStyle(phase.key)}
            >
              <h3 id={`dcc-drawer-${phase.key}`}>
                {phase.name}
                {phase.meta && <span className="dcc-caption">{phase.meta}</span>}
              </h3>
              {phase.active || phase.open.length || phase.done.length || phase.skipped.length ? (
                <ul className="dcc-steps">
                  {phase.done.map((step) => (
                    <DrawerStep key={step.id} step={step} state="done" />
                  ))}
                  {phase.active && <DrawerStep step={phase.active} state="active" />}
                  {phase.open.map((step) => (
                    <DrawerStep key={step.id} step={step} state="open" />
                  ))}
                  {phase.skipped.map((step) => (
                    <DrawerStep key={step.id} step={step} state="skipped" />
                  ))}
                </ul>
              ) : (
                <p className="dcc-empty">No steps.</p>
              )}
            </section>
          ))}
      </div>
    </dialog>
  );
}

function CompletedStep({ step }: { step: StepView }) {
  return (
    <section className="dcc-panel dcc-completed" aria-label="Completed step" {...focusTarget(step)}>
      <span className="dcc-step" data-state="done">
        <StepMark />
        <span className="dcc-step-title">{step.title}</span>
        <Due step={step} />
      </span>
    </section>
  );
}

function Properties({
  view,
  ports,
  input,
}: {
  view: CommandCenter;
  ports: CommandCenterPorts;
  input: CommandCenterInput;
}) {
  const [surveyOpen, setSurveyOpen] = useState(false);
  const { cards, summary, canCompare } = view.properties;
  // With nothing linked, the panel is one line so the plan keeps the room.
  if (!cards.length)
    return (
      <section className="dcc-panel dcc-compact" aria-labelledby="dcc-properties-heading">
        <div className="dcc-panel-head">
          <h2 id="dcc-properties-heading">Properties and offers</h2>
          <span className="dcc-empty">None linked</span>
        </div>
      </section>
    );
  return (
    <section className="dcc-panel" aria-labelledby="dcc-properties-heading">
      <div className="dcc-panel-head dcc-properties-head">
        <h2 id="dcc-properties-heading">Properties and offers</h2>
        {summary && <span className="dcc-caption">{summary}</span>}
        {ports.request && !!input.properties?.length && (
          <button
            className="dcc-link"
            type="button"
            aria-expanded={surveyOpen}
            onClick={() => setSurveyOpen(!surveyOpen)}
          >
            Market survey
          </button>
        )}
        {canCompare && (
          <button className="dcc-link" type="button" onClick={ports.compareOffers}>
            Compare LOIs
          </button>
        )}
      </div>
      {surveyOpen && ports.request && <DealSurvey input={input} request={ports.request} />}
      <div className="dcc-offers">
        {cards.map((card) => (
          <button
            key={card.id}
            className="dcc-offer"
            aria-haspopup="dialog"
            data-tag={card.tag.kind}
            type="button"
            disabled={!card.propertyId}
            onClick={() => card.propertyId && ports.openProperty(card.propertyId)}
          >
            <span className="dcc-offer-top">
              <span className="dcc-strong" title={card.name}>
                {card.name}
              </span>
              {card.rent && (
                <span className="dcc-big">
                  {card.rent} <small>/SF/yr</small>
                </span>
              )}
              {card.place && (
                <span className="dcc-offer-place" title={card.place}>
                  {card.place}
                </span>
              )}
            </span>
            <span className="dcc-tag">
              {card.tag.text}
              {card.toured && <span className="dcc-toured"> · {card.toured}</span>}
            </span>
            {card.terms.length > 0 && (
              <span className="dcc-terms">
                {card.terms.map(([label, value]) => (
                  <span key={label}>
                    <span className="dcc-quiet">{label}</span> {value}
                  </span>
                ))}
              </span>
            )}
          </button>
        ))}
      </div>
    </section>
  );
}

function ContactRow({ contact }: { contact: ContactView }) {
  const tel = contactPhoneLinks(contact.phone)?.tel;
  const call = tel && contact.phone && `Call ${contact.name} at ${phoneLabel(contact.phone)}`;
  // Many phone apps drop a dialed extension, so the row shows it to key in by hand.
  const ext = tel && /;ext=(\d+)$/.exec(tel)?.[1];
  return (
    <li className="dcc-contact">
      <div className="dcc-who">
        {contact.href ? (
          <a href={contact.href} title={contact.name}>
            {contact.name}
          </a>
        ) : (
          <span title={contact.name}>{contact.name}</span>
        )}
        <div className="dcc-caption">
          <span className="dcc-role">{contact.role}</span>
          {ext && (
            <span className="dcc-ext">
              {contact.role && " · "}ext. {ext}
            </span>
          )}
        </div>
      </div>
      {(tel || contact.email) && (
        <div className="dcc-ways">
          {call && (
            <a
              className="dcc-way"
              href={tel}
              target="_blank"
              rel="noopener noreferrer"
              title={call}
              aria-label={`${call} (opens your phone app)`}
            >
              <Icon name="phone" />
            </a>
          )}
          {contact.email && (
            <a
              className="dcc-way"
              href={`mailto:${contact.email}`}
              target="_blank"
              rel="noopener noreferrer"
              title={`Email ${contact.name}`}
              aria-label={`Email ${contact.name} (opens your mail app)`}
            >
              <Icon name="mail" />
            </a>
          )}
        </div>
      )}
    </li>
  );
}

function Contacts({ view, ports }: { view: CommandCenter; ports: CommandCenterPorts }) {
  const people = view.contacts;
  const total = people.length;
  return (
    <section className={total ? "dcc-panel" : "dcc-panel dcc-compact"} aria-labelledby="dcc-contacts-heading">
      <div className="dcc-panel-head">
        <h2 id="dcc-contacts-heading">Contacts</h2>
        {total > 0 ? (
          <span className="dcc-caption">
            {total} {total === 1 ? "person" : "people"}
          </span>
        ) : (
          <span className="dcc-empty">No contacts.</span>
        )}
        <button className="dcc-link" type="button" onClick={ports.addContact}>
          Add
        </button>
      </div>
      {people.length > 0 && (
        <ul className="dcc-contacts" aria-label="Deal contacts">
          {people.map((contact) => (
            <ContactRow key={`${contact.href || contact.name}|${contact.role}`} contact={contact} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** Ask Doc in place: a question that fits the deal waits typed in, and asking opens Doc beside the deal. */
function AskDocBox({ prompt, askDoc }: { prompt: string; askDoc: CommandCenterPorts["askDoc"] }) {
  const field = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const question = draft ?? prompt;
  const ask = (event: FormEvent) => {
    event.preventDefault();
    const text = question.trim();
    if (!text) return;
    askDoc(text, { send: true });
    setDraft(null);
  };
  return (
    <form className="dcc-ask" onSubmit={ask}>
      <label htmlFor={field} className="dcc-ask-heading">
        <span className="dcc-ask-title">Ask Doc</span> <span className="dcc-caption">about this deal</span>
      </label>
      <div className="dcc-ask-row">
        <textarea
          id={field}
          rows={2}
          value={question}
          maxLength={2000}
          autoComplete="off"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (!event.repeat) event.currentTarget.form?.requestSubmit();
          }}
        />
        <button className="btn" type="submit" disabled={!question.trim()}>
          <Icon name="spark" />
          Ask
        </button>
      </div>
    </form>
  );
}

/** Keep a draft through board refreshes and reset it when the selected deal changes. */
export function mountDealPaneAsk() {
  const host = document.createElement("div");
  const root = createBoundedRoot(host, "deal-command-center");
  return {
    host,
    update(key: string, prompt: string, askDoc: CommandCenterPorts["askDoc"]) {
      flushSync(() => root.render(<AskDocBox key={key} prompt={prompt} askDoc={askDoc} />));
    },
    dispose: () => root.unmount(),
  };
}

export function mountDealReplySteering(host: HTMLElement) {
  const root = createBoundedRoot(host, "deal-command-center");
  return {
    update(props: Parameters<typeof DraftSteering>[0]) {
      flushSync(() => root.render(<DraftSteering key={props.liveVersion} {...props} />));
    },
    dispose: () => root.unmount(),
  };
}

function Rail({
  view,
  ports,
  input,
  stepEmail,
  folds,
}: {
  view: CommandCenter;
  ports: CommandCenterPorts;
  input: CommandCenterInput;
  /** The open step's Draft email is on screen, so a deal-wide New email would repeat it. */
  stepEmail: boolean;
  folds: ReturnType<typeof useRailFolds>;
}) {
  const touches = folds.fold("touchpoints");
  const chip = (icon: IconName, label: string, run: () => void, title?: string) => (
    <button key={label} className="dcc-chip" type="button" title={title} onClick={run}>
      <Icon name={icon} />
      {label}
    </button>
  );
  return (
    <aside className="dcc-col" aria-label="Deal context">
      <section className="dcc-panel dcc-quick" aria-label="Quick actions">
        <div className="dcc-quick-grid">
          <AskDocBox prompt={view.askPrompt} askDoc={ports.askDoc} />
          {view.askDoc.map(({ label, prompt, skill }) =>
            chip(
              "spark",
              label,
              () => ports.askDoc(prompt, skill ? { skill } : undefined),
              `Ask Doc about ${view.dealName}: ${prompt}`,
            ),
          )}
          {!stepEmail && chip("mail", "New email", () => ports.draftEmail(draftEmailPrompt(null)))}
          {chip("note", "Add note", ports.addNote)}
          {view.canPark && chip("pause", "Park deal", ports.parkDeal)}
        </div>
      </section>
      <Contacts view={view} ports={ports} />
      <RelationshipsRecord
        className="dcc-panel dcc-fold"
        heading="h2"
        subject={{ kind: "deal", id: input.deal.id }}
        fold={folds.fold("relationships")}
      />
      {input.commission !== undefined && (
        <DealCommission
          deal={input.deal.id}
          saved={input.commission}
          parts={input.commission_split ?? []}
          parties={input.participants ?? []}
          save={view.canSave ? ports.saveCommission : undefined}
          fold={folds.fold("commission")}
        />
      )}
      <section className="dcc-panel dcc-fold" aria-labelledby="dcc-touch-heading">
        <div className="dcc-panel-head">
          <h2 id="dcc-touch-heading">
            <FoldButton fold={touches}>Touchpoints</FoldButton>
          </h2>
          {ports.reviewCalls && (
            <button className="dcc-link dcc-calls" type="button" aria-haspopup="dialog" onClick={ports.reviewCalls}>
              Review calls
            </button>
          )}
          <button className="dcc-link" type="button" aria-haspopup="dialog" onClick={ports.showActivity}>
            All activity
          </button>
        </div>
        <div className="dcc-fold-body" hidden={!touches.open}>
          {view.touchpoints.length ? (
            <ul className="dcc-touch">
              {view.touchpoints.map((touch) => (
                <li key={`${touch.kind}|${touch.source}|${touch.text}`}>
                  <Icon name={TOUCH_ICONS[touch.kind]} />
                  <div>
                    <div className="dcc-touch-text">{touch.text}</div>
                    <div className="dcc-caption">
                      <span className="sr-only">{TOUCH_LABEL[touch.kind]} · </span>
                      {touch.source}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="dcc-empty">None yet.</p>
          )}
          {view.hiddenNotes > 0 && (
            <button className="dcc-more dcc-imported-notes" type="button" onClick={ports.showActivity}>
              {plural(view.hiddenNotes, "older note")}
              <Icon name="chevron" />
            </button>
          )}
        </div>
      </section>
      <DealLeadContext
        before_deal={input.deal.before_deal ?? input.before_deal}
        radar_matches={input.deal.radar_matches ?? input.radar_matches}
        insightEvidence={view.stand.insightEvidence}
        fold={folds.fold}
      />
    </aside>
  );
}

function CommandCenterView({ input, ports }: { input: CommandCenterInput; ports: CommandCenterPorts }) {
  const [selectedPhase, setSelected] = useState<TrackPhase>();
  const view = dealCommandCenter(input, selectedPhase);
  const selected = selectedPhase ?? view.openPhase;
  const [shownFor, setShownFor] = useState(view.currentPhase);
  // A live phase move opens the deal's new phase.
  if (shownFor !== view.currentPhase) {
    setShownFor(view.currentPhase);
    setSelected(view.currentPhase);
  }
  const [drawer, setDrawer] = useState<TrackPhase | null>(null);
  const folds = useRailFolds();
  const phase = view.phases.find((entry) => entry.key === selected) ?? view.phases[0];
  return (
    <div className="dcc">
      <div className="dcc-body">
        <section className="dcc-col dcc-plan" aria-label="Deal plan">
          <CriticalDates dates={view.stand.dates} />
          <Track phases={view.phases} selected={selected} choose={setSelected} showAll={setDrawer} />
          <Stand view={view} ports={ports} phaseKey={selected} reveal={folds.show} />
          {ports.mailReview && <MailChanges deal={input.deal.id} port={ports.mailReview} canSave={view.canSave} />}
          {view.completedStep && <CompletedStep step={view.completedStep} />}
          {phase && (
            <Playbook
              key={phase.key}
              phase={phase}
              dealState={view.dealState}
              ports={ports}
              canSave={view.canSave}
              showAll={setDrawer}
            />
          )}
          <Properties view={view} ports={ports} input={input} />
        </section>
        <Rail view={view} ports={ports} input={input} stepEmail={Boolean(phase?.active)} folds={folds} />
      </div>
      <StepsDrawer phases={view.phases} focus={drawer} close={() => setDrawer(null)} />
    </div>
  );
}

export { mountDealPropertySheet } from "./deal-property-sheet.tsx";

export function mountDealCommandCenter(host: HTMLElement, ports: CommandCenterPorts) {
  const root = createBoundedRoot(host, "deal-command-center");
  return {
    update(input: CommandCenterInput) {
      flushSync(() => root.render(<CommandCenterView key={input.deal.id} input={input} ports={ports} />));
    },
    dispose() {
      root.unmount();
    },
  };
}
