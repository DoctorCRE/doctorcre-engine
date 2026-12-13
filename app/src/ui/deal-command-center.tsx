import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { type CSSProperties, type FormEvent, Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import {
  type AskDocSkill,
  type CommandCenter,
  type CommandCenterInput,
  type ContactView,
  dealCommandCenter,
  type EmptyTab,
  type PhaseView,
  type StepTarget,
  type StepView,
  type TrackPhase,
} from "./deal-command-center-model.ts";
import { MailChanges, type MailReviewPort } from "./deal-mail-changes.tsx";
import { deviceTextDraft, docQuestionDraft } from "./device-text.ts";
import { DocMarkdown, sourceLinks } from "./doc-markdown.tsx";
import { DealSurvey } from "./market-survey.tsx";

/** Types a question into Ask Doc's composer under the deal, for the partner to send. */
export function writeDealQuestion(actor: string, dealId: string, question: string) {
  docQuestionDraft(actor, dealId).write(question);
}

/** The Deal Detail handlers the Command Center calls; the page owns every write and dialog. */
export type CommandCenterPorts = {
  mailReview?: MailReviewPort;
  request?: DealDocPorts["request"];
  editDeal(): void;
  draftEmail(step: StepView | null): void;
  logUpdate(step: StepView | null): void;
  markDone(target: StepTarget): void;
  reviewSuggestions(): void;
  /** Present only where call review is available. */
  reviewCalls?: () => void;
  /** A skill opens Ask Doc itself; any other question opens Doc beside the deal, sent at once only when `send` is set. */
  askDoc(prompt: string, options?: { skill?: AskDocSkill; send?: boolean }): void;
  addNote(): void;
  parkDeal(): void;
  openProperty(propertyId: string): void;
  compareOffers(): void;
  addContact(): void;
  showActivity(): void;
  /** Opens a Tours or Documents tab folded out of the strip. */
  openTab(id: EmptyTab): void;
};

const EMPTY_TABS: Record<EmptyTab, [empty: string, action: string]> = {
  documents: ["No files", "Add a document"],
  tours: ["No tours planned", "Plan a tour"],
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

function Stand({ view, ports }: { view: CommandCenter; ports: CommandCenterPorts }) {
  const { nextSteps, lastNote, context, waitingOn, openIssues, updated, vitals, ballInCourt, suggested } = view.stand;
  const waitingText = waitingOn && [waitingOn.role, waitingOn.reason].filter(Boolean).join(" · ");
  return (
    <section className="dcc-panel dcc-stand" aria-labelledby="dcc-stand-heading">
      <div>
        <div className="dcc-stand-head">
          <h2 id="dcc-stand-heading">Where we stand</h2>
          {updated && <span className="dcc-caption dcc-fresh">{updated}</span>}
          <button className="dcc-link" type="button" aria-haspopup="dialog" onClick={ports.editDeal}>
            <Icon name="edit" />
            Edit details
          </button>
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
        <dl className="dcc-lines">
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
                              {step.overdue && <span className="sr-only">Overdue, </span>}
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
        {openIssues.length > 0 && (
          <ul className="dcc-issues" aria-label="Open issues">
            {openIssues.map((issue) => (
              <li key={issue.text} title={issue.text} data-overdue={issue.overdue || undefined}>
                {issue.text}
              </li>
            ))}
          </ul>
        )}
        <div className="dcc-stand-meta">
          {waitingOn && (
            <span className="dcc-court" title={waitingText ? `${waitingOn.name} · ${waitingText}` : waitingOn.name}>
              <Icon name="clock" />
              <span className="dcc-court-copy">
                Waiting on <b>{waitingOn.name}</b>
                {waitingText && <span className="dcc-court-why"> ·&nbsp;{waitingText}</span>}
              </span>
            </span>
          )}
          {ballInCourt && (
            <span className="dcc-court">
              <Icon name="clock" />
              Ball with <b>{ballInCourt}</b>
            </span>
          )}
          {suggested > 0 && (
            <button
              className="dcc-court dcc-suggested"
              type="button"
              aria-haspopup="dialog"
              onClick={ports.reviewSuggestions}
            >
              <Icon name="spark" />
              {plural(suggested, "suggestion")}
            </button>
          )}
        </div>
      </div>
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
          <button className="btn btn-primary" type="button" onClick={() => ports.draftEmail(step)}>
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
          <span className="sr-only">Overdue</span>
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

function Playbook({
  phase,
  ports,
  canSave,
  showAll,
}: {
  phase: PhaseView;
  ports: CommandCenterPorts;
  canSave: boolean;
  showAll(key: TrackPhase): void;
}) {
  const [showDone, setShowDone] = useState(false);
  const back = useRef<HTMLButtonElement>(null);
  const listing = showDone && phase.done.length > 0;
  useEffect(() => {
    if (listing) back.current?.focus();
  }, [listing]);
  const { done, total } = phase.todoProgress;
  const percent = total ? Math.round((done / total) * 100) : 0;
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
          {latest && (
            <li>
              <button
                className="dcc-step dcc-step-summary"
                type="button"
                aria-expanded={false}
                onClick={() => setShowDone(true)}
              >
                <StepMark />
                <span className="dcc-step-title">
                  {phase.done.length} done <Icon name="chevron" />
                </span>
                <span className="dcc-latest">Latest · {latest.proof}</span>
              </button>
            </li>
          )}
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
        {phase.more > 0 && <MoreSteps phase={phase} showAll={showAll} />}
        {!latest && !phase.active && !phase.upcoming.length && (
          <p className="dcc-empty">{phase.state === "upcoming" ? "No steps yet." : "No steps."}</p>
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
        {total > 0 && (
          <span className="dcc-caption">
            {done} of {total} to-dos done
            <span className="dcc-meter">
              <i style={{ width: `${percent}%` }} />
            </span>
          </span>
        )}
        {listing && (
          <button className="dcc-back" type="button" ref={back} onClick={() => setShowDone(false)}>
            <Icon name="chevron" />
            {phase.state === "done" ? "Collapse" : "Back to active"}
          </button>
        )}
      </div>
      {body}
      {!listing && <Skipped steps={phase.skipped} />}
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

function EmptyTabs({ view, ports }: { view: CommandCenter; ports: CommandCenterPorts }) {
  return view.emptyTabs.length > 0 ? (
    <div className="dcc-empty-tabs">
      {view.emptyTabs.map((id) => (
        <p className="deal-empty-tab" key={id}>
          {EMPTY_TABS[id][0]} ·{" "}
          <button className="dcc-link" type="button" onClick={() => ports.openTab(id)}>
            {EMPTY_TABS[id][1]}
          </button>
        </p>
      ))}
    </div>
  ) : null;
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
          <EmptyTabs view={view} ports={ports} />
        </div>
      </section>
    );
  return (
    <section className="dcc-panel" aria-labelledby="dcc-properties-heading">
      <div className="dcc-panel-head dcc-properties-head">
        <h2 id="dcc-properties-heading">Properties and offers</h2>
        {summary && <span className="dcc-caption">{summary}</span>}
        <EmptyTabs view={view} ports={ports} />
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
  return (
    <li className="dcc-contact">
      <div className="dcc-who">
        {contact.href ? <a href={contact.href}>{contact.name}</a> : <span>{contact.name}</span>}
        <div className="dcc-caption">{contact.role}</div>
      </div>
      <div className="dcc-ways">
        {contact.phone && (
          <a
            className="dcc-way"
            href={`tel:${contact.phone}`}
            target="_blank"
            rel="noopener noreferrer"
            title={`Call ${contact.name}`}
            aria-label={`Call ${contact.name} (opens your phone app)`}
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
    </li>
  );
}

function Contacts({ view, ports }: { view: CommandCenter; ports: CommandCenterPorts }) {
  const { shown, rest } = view.contacts;
  const [open, setOpen] = useState(false);
  const total = shown.length + rest.length;
  const people = open ? [...shown, ...rest] : shown;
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
        <ul className="dcc-contacts" id="dcc-contact-list">
          {people.map((contact) => (
            <ContactRow key={`${contact.name}|${contact.role}`} contact={contact} />
          ))}
        </ul>
      )}
      {rest.length > 0 && (
        <button
          className="dcc-more"
          type="button"
          aria-expanded={open}
          aria-controls="dcc-contact-list"
          onClick={() => setOpen(!open)}
        >
          {open ? "Show fewer" : `+${rest.length} more`}
        </button>
      )}
    </section>
  );
}

/** Ask Doc in place: a question that fits the deal waits typed in, and asking opens Doc beside the deal. */
function AskDocBox({ view, ports }: { view: CommandCenter; ports: CommandCenterPorts }) {
  const [draft, setDraft] = useState<string | null>(null);
  const question = draft ?? view.askPrompt;
  const ask = (event: FormEvent) => {
    event.preventDefault();
    const text = question.trim();
    if (!text) return;
    ports.askDoc(text, { send: true });
    setDraft(null);
  };
  return (
    <form className="dcc-ask" onSubmit={ask}>
      <label htmlFor="dcc-ask-question">Ask Doc about this deal</label>
      <div className="dcc-ask-row">
        <textarea
          id="dcc-ask-question"
          rows={2}
          value={question}
          maxLength={2000}
          autoComplete="off"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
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

function Rail({ view, ports }: { view: CommandCenter; ports: CommandCenterPorts }) {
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
          <AskDocBox view={view} ports={ports} />
          {view.askDoc.map(({ label, prompt, skill }) =>
            chip(
              "spark",
              label,
              () => ports.askDoc(prompt, skill ? { skill } : undefined),
              `Ask Doc about ${view.dealName}: ${prompt}`,
            ),
          )}
          {chip("mail", "New email", () => ports.draftEmail(null))}
          {chip("note", "Add note", ports.addNote)}
          {view.canPark && chip("pause", "Park deal", ports.parkDeal)}
        </div>
      </section>
      <Contacts view={view} ports={ports} />
      <section className="dcc-panel" aria-labelledby="dcc-touch-heading">
        <div className="dcc-panel-head">
          <h2 id="dcc-touch-heading">Touchpoints</h2>
          {ports.reviewCalls && (
            <button className="dcc-link dcc-calls" type="button" aria-haspopup="dialog" onClick={ports.reviewCalls}>
              Review calls
            </button>
          )}
          <button className="dcc-link" type="button" onClick={ports.showActivity}>
            All activity
          </button>
        </div>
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
            {plural(view.hiddenNotes, "imported note")}
            <Icon name="chevron" />
          </button>
        )}
      </section>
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
  const phase = view.phases.find((entry) => entry.key === selected) ?? view.phases[0];
  return (
    <div className="dcc">
      <div className="dcc-body">
        <section className="dcc-col dcc-plan" aria-label="Deal plan">
          <CriticalDates dates={view.stand.dates} />
          <Track phases={view.phases} selected={selected} choose={setSelected} showAll={setDrawer} />
          <Stand view={view} ports={ports} />
          {ports.mailReview && <MailChanges deal={input.deal.id} port={ports.mailReview} canSave={view.canSave} />}
          {view.completedStep && <CompletedStep step={view.completedStep} />}
          {phase && <Playbook key={phase.key} phase={phase} ports={ports} canSave={view.canSave} showAll={setDrawer} />}
          <Properties view={view} ports={ports} input={input} />
        </section>
        <Rail view={view} ports={ports} />
      </div>
      <StepsDrawer phases={view.phases} focus={drawer} close={() => setDrawer(null)} />
    </div>
  );
}

export function mountDealCommandCenter(host: HTMLElement, ports: CommandCenterPorts) {
  const root = createRoot(host);
  return {
    update(input: CommandCenterInput) {
      flushSync(() => root.render(<CommandCenterView key={input.deal.id} input={input} ports={ports} />));
    },
    dispose() {
      root.unmount();
    },
  };
}

const docApi = "/api/engine/doc";

/** The page's signed-in fetch, its partner, and whether Ask Doc links keep the live mode. */
export type DealDocPorts = {
  request(path: string, init?: RequestInit): Promise<Response>;
  actor(): string | null;
  live: boolean;
  onClose(): void;
};
export type DealDocAsk = { deal: { id: string; name: string }; question: string; send: boolean; key: number };

const turn = z.object({
  id: z.string(),
  question: z.string(),
  state: z.enum(["queued", "working", "waiting", "failed", "answered", "cancelled"]),
  answer: z
    .object({
      text: z.string().nullable(),
      sources: z.array(z.object({ href: z.string().nullable().catch(null) })).catch([]),
      proposal: z.unknown().optional(),
    })
    .loose()
    .nullable()
    .catch(null),
  confirmation: z.unknown().optional(),
  email_draft: z.unknown().optional(),
  approval: z.unknown().optional(),
  progress: z.object({ text: z.string() }).loose().nullish(),
  failure_reason: z.string().nullish(),
  waiting_reason: z.string().nullish(),
});
type Turn = z.infer<typeof turn>;
const conversation = z.object({ turns: z.array(turn) });
const sent = z.object({ conversation_id: z.string(), turn });

class ChatGone extends Error {}

async function docJson<T>(ports: DealDocPorts, path: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
  const response = await ports.request(docApi + path, init);
  if (response.status === 404) throw new ChatGone();
  if (!response.ok) throw Error(`Doc request failed (${response.status})`);
  return schema.parse(await response.json());
}

const working = (turns: readonly Turn[]) => turns.some(({ state }) => state === "queued" || state === "working");
/** The deal's open Doc chat on this device, so asking again continues it. */
const dealChat = (actor: string, deal: string) => deviceTextDraft(actor, "deal-doc-chat", deal);

function fullHref(deal: string, chat: string | null, live: boolean) {
  const query = new URLSearchParams(chat ? { id: chat } : { deal });
  if (live) query.set("mode", "live");
  return `/doc-chats?${query}`;
}

/** Whether Doc left something only the full Ask Doc screen can finish, such as a proposal or a draft to review. */
const needsFullScreen = (entry: Turn) =>
  Boolean(entry.answer?.proposal || entry.confirmation || entry.email_draft || entry.approval);

function turnStatus(entry: Turn) {
  if (entry.state === "failed") return entry.failure_reason || "Doc couldn’t answer. Ask again.";
  if (entry.state === "cancelled") return "Stopped.";
  if (entry.state === "waiting") return entry.waiting_reason || "Doc is waiting. Open Ask Doc.";
  return entry.progress?.text || "Doc is working…";
}

function TurnView({ entry, href }: { entry: Turn; href: string }) {
  const text = entry.answer?.text?.trim();
  return (
    <li className="ddp-turn" data-state={entry.state}>
      <p className="ddp-question">{entry.question}</p>
      {entry.state === "answered" ? (
        <div className="ddp-answer">
          {text ? (
            <DocMarkdown text={text} allowedExternalUrls={sourceLinks(entry.answer?.sources ?? [])} />
          ) : (
            <p>Doc answered without text.</p>
          )}
          {needsFullScreen(entry) && (
            <a className="ddp-finish" href={href}>
              Review in Ask Doc
            </a>
          )}
        </div>
      ) : (
        <p className="ddp-status" role="status">
          {turnStatus(entry)}
        </p>
      )}
    </li>
  );
}

function DealDocPanel({ ask, ports }: { ask: DealDocAsk; ports: DealDocPorts }) {
  const { deal } = ask;
  const actor = ports.actor() ?? "";
  const [chat, setChat] = useState(() => dealChat(actor, deal.id).read() || null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const queries = useQueryClient();
  const remember = (id: string | null) => {
    dealChat(actor, deal.id).write(id ?? "");
    setChat(id);
  };
  const read = useQuery({
    queryKey: ["deal-doc-chat", chat],
    enabled: chat !== null,
    queryFn: async ({ signal }) => {
      try {
        return (await docJson(ports, `/conversations/${encodeURIComponent(chat ?? "")}`, conversation, { signal }))
          .turns;
      } catch (error) {
        if (error instanceof ChatGone) remember(null);
        throw error;
      }
    },
    // eslint-disable-next-line no-restricted-syntax -- Reads the one open chat every two seconds only while Doc is still answering; Query clears it on close.
    refetchInterval: (query) => (working(query.state.data ?? []) ? 2000 : false),
  });
  const turns = chat ? (read.data ?? []) : [];
  const href = fullHref(deal.id, chat, ports.live);

  async function send(question: string) {
    const text = question.trim();
    if (!text || sending) return;
    setSending(true);
    setProblem("");
    try {
      const body = {
        idempotency_key: crypto.randomUUID(),
        question: text,
        context: { kind: "deal", id: deal.id },
        ...(chat && { conversation_id: chat }),
      };
      const result = await docJson(ports, "/turns", sent, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      setDraft("");
      queries.setQueryData(["deal-doc-chat", result.conversation_id], (rows: Turn[] | undefined) => [
        ...(result.conversation_id === chat ? (rows ?? turns) : []),
        result.turn,
      ]);
      remember(result.conversation_id);
    } catch {
      setDraft(text);
      setProblem("Doc couldn’t take that question. Try again, or open Ask Doc.");
    } finally {
      setSending(false);
    }
  }

  // A new ask from the deal page either sends at once or waits typed in the box; each ask runs once, by its number.
  const handled = useRef(0);
  useEffect(() => {
    if (handled.current === ask.key) return;
    handled.current = ask.key;
    if (ask.send) void send(ask.question);
    else {
      setDraft(ask.question);
      box.current?.focus();
    }
  });

  // A new turn, not a reread of the same ones, brings the newest into view.
  const count = turns.length;
  useEffect(() => {
    if (count) list.current?.lastElementChild?.scrollIntoView({ block: "end" });
  }, [count]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void send(draft);
  };
  // The full screen opens with whatever is typed here still typed in.
  const popOut = () => {
    if (actor && draft.trim()) docQuestionDraft(actor, chat ?? deal.id).write(draft);
  };

  return (
    <>
      <header className="ddp-head">
        <div>
          <h2 id="dealDocPanelTitle">Ask Doc</h2>
          <p className="ddp-deal">About {deal.name}</p>
        </div>
        <div className="ddp-tools">
          {chat && (
            <button className="btn btn-quiet" type="button" onClick={() => remember(null)}>
              New chat
            </button>
          )}
          <a className="btn btn-quiet" href={href} onClick={popOut}>
            Open full Ask Doc
          </a>
          <button className="btn btn-quiet" type="button" onClick={ports.onClose}>
            Close
          </button>
        </div>
      </header>
      <div className="ddp-body">
        {turns.length > 0 ? (
          <ol className="ddp-turns" ref={list} aria-label="This chat">
            {turns.map((entry) => (
              <TurnView key={entry.id} entry={entry} href={href} />
            ))}
          </ol>
        ) : read.isFetching ? (
          <p className="ddp-note" role="status">
            Opening your chat about this deal…
          </p>
        ) : read.isError && chat ? (
          <p className="ddp-note" role="status">
            Couldn’t open the last chat. Ask again or open Ask Doc.
          </p>
        ) : null}
      </div>
      <form className="ddp-composer" onSubmit={submit}>
        <label htmlFor="dealDocQuestion">Question for Doc about this deal</label>
        <textarea
          id="dealDocQuestion"
          ref={box}
          rows={2}
          maxLength={10000}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void send(draft);
            }
          }}
        />
        {problem && (
          <p className="ddp-problem" role="alert">
            {problem}
          </p>
        )}
        <button className="btn btn-primary" type="submit" disabled={sending || !draft.trim()}>
          {sending ? "Asking…" : "Ask"}
        </button>
      </form>
    </>
  );
}

/** Doc beside the deal: the page stays put while the partner asks, and the full Ask Doc screen is one link away. */
export function mountDealDocPanel(host: HTMLElement, ports: DealDocPorts) {
  const root = createRoot(host);
  const queries = new QueryClient({
    defaultOptions: {
      queries: {
        gcTime: 0,
        // eslint-disable-next-line no-restricted-syntax -- The panel's own two-second read while Doc answers is its only automatic read; Query retries are off.
        retry: false,
        refetchOnWindowFocus: false,
      },
    },
  });
  let asked = 0;
  return {
    open(deal: DealDocAsk["deal"], question: string, send: boolean) {
      asked += 1;
      const ask = { deal, question, send, key: asked };
      flushSync(() =>
        root.render(
          <QueryClientProvider client={queries}>
            <DealDocPanel key={deal.id} ask={ask} ports={ports} />
          </QueryClientProvider>,
        ),
      );
    },
    dispose() {
      root.unmount();
      queries.clear();
    },
  };
}
