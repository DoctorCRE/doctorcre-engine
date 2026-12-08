import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import {
  type CommandCenter,
  type CommandCenterInput,
  type ContactView,
  dealCommandCenter,
  type PhaseView,
  type StepTarget,
  type StepView,
  type TrackPhase,
} from "./deal-command-center-model.ts";

/** The Deal Detail handlers the Command Center calls; the page owns every write and dialog. */
export type CommandCenterPorts = {
  editDeal(): void;
  draftEmail(target: StepTarget | null): void;
  logUpdate(target: StepTarget | null): void;
  markDone(target: StepTarget): void;
  askDoc(prompt: string): void;
  addNote(): void;
  parkDeal(): void;
  openProperty(propertyId: string): void;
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
const phaseStyle = (key: string): CSSProperties & { "--dcc-phase": string } => ({ "--dcc-phase": phaseColor(key) });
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

function Vitals({ view, ports }: { view: CommandCenter; ports: CommandCenterPorts }) {
  return (
    <dl className="dcc-vitals" aria-label="Deal vitals">
      {view.vitals.map((vital) => (
        <div className="dcc-vital" key={vital.key}>
          <dt>{vital.label}</dt>
          <dd>
            {vital.phase && <span className="dcc-phase-dot" style={{ background: phaseColor(vital.phase) }} />}
            {vital.value}
          </dd>
        </div>
      ))}
      <button className="dcc-vitals-edit" type="button" onClick={ports.editDeal}>
        <Icon name="edit" />
        Edit
      </button>
    </dl>
  );
}

function Track({
  phases,
  selected,
  choose,
}: {
  phases: PhaseView[];
  selected: TrackPhase;
  choose(key: TrackPhase): void;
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
          style={phaseStyle(phase.key)}
          onClick={() => choose(phase.key)}
        >
          <span className="dcc-phase-bar" />
          <span className="dcc-phase-name">{phase.name}</span>
          <span className="dcc-phase-meta">
            {phase.state === "done" && (
              <span className="dcc-check" aria-hidden="true">
                ✓{" "}
              </span>
            )}
            {phase.meta}
          </span>
        </button>
      ))}
    </div>
  );
}

function Stand({ view }: { view: CommandCenter }) {
  const { summary, ballInCourt, dates } = view.stand;
  return (
    <section className="dcc-panel dcc-stand" aria-labelledby="dcc-stand-heading">
      <div>
        <h2 id="dcc-stand-heading" className="dcc-caption">
          Where we stand
        </h2>
        <p>{summary}</p>
        {ballInCourt && (
          <span className="dcc-court">
            <Icon name="clock" />
            Ball in court · <b>{ballInCourt}</b>
          </span>
        )}
      </div>
      {dates.length > 0 && (
        <section className="dcc-dates" aria-label="Critical dates">
          {dates.map((date) => (
            <div className="dcc-date" key={date.id}>
              <div className="dcc-caption">{date.label}</div>
              <div className="dcc-date-when">
                {date.when} · <span data-soon={date.soon || undefined}>{date.relative}</span>
              </div>
            </div>
          ))}
        </section>
      )}
    </section>
  );
}

function StepMark() {
  return (
    <span className="dcc-mark">
      <Icon name="check" />
    </span>
  );
}

function ActiveStep({ step, ports }: { step: StepView; ports: CommandCenterPorts }) {
  const { target } = step;
  return (
    <li className="dcc-step" data-state="active">
      <span className="dcc-mark" />
      <div>
        <div className="dcc-strong">{step.title}</div>
        {step.nextMove && (
          <dl className="dcc-next">
            <dt>Next move</dt>
            <dd>{step.nextMove}</dd>
          </dl>
        )}
        <div className="dcc-actions">
          <button className="btn btn-primary" type="button" onClick={() => ports.draftEmail(target)}>
            <Icon name="mail" />
            Draft email
          </button>
          <button className="btn" type="button" onClick={() => ports.logUpdate(target)}>
            <Icon name="note" />
            Log update
          </button>
          {target && (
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

function Due({ step }: { step: StepView }) {
  const text = [step.owner, step.due].filter(Boolean).join(" · ");
  return text ? (
    <span className="dcc-due" data-soon={step.dueSoon || undefined}>
      {text}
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
        {plural(steps.length, "template step")} not needed
      </button>
      <ul className="dcc-popover dcc-skipped" id="dcc-skipped" hidden={!open}>
        {steps.map((step) => (
          <li key={step.id}>
            <span>{step.title}</span>
            <span>{step.skipReason}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Playbook({ phase, ports }: { phase: PhaseView; ports: CommandCenterPorts }) {
  const [showDone, setShowDone] = useState(false);
  const back = useRef<HTMLButtonElement>(null);
  const listing = showDone && phase.done.length > 0;
  useEffect(() => {
    if (listing) back.current?.focus();
  }, [listing]);
  const percent = phase.total ? Math.round((phase.done.length / phase.total) * 100) : 0;
  const latest = phase.done.at(-1);
  let body: ReactNode;
  if (listing) {
    body = (
      <ul className="dcc-steps">
        {phase.done.map((step) => (
          <li className="dcc-step" data-state="done" key={step.id}>
            <StepMark />
            <span className="dcc-step-title">{step.title}</span>
            <span className="dcc-proof">{step.proof}</span>
          </li>
        ))}
      </ul>
    );
  } else if (phase.state === "upcoming") {
    const steps = [...(phase.active ? [phase.active] : []), ...phase.upcoming];
    body = (
      <>
        {phase.startsAfter && <p className="dcc-caption dcc-starts">Starts when {phase.startsAfter} is done.</p>}
        <ul className="dcc-steps">
          {steps.map((step) => (
            <li className="dcc-step" key={step.id}>
              <span className="dcc-mark" />
              <span className="dcc-step-title dcc-muted">{step.title}</span>
              <Due step={step} />
            </li>
          ))}
        </ul>
        {phase.more > 0 && <p className="dcc-later">+{plural(phase.more, "more step")} in this phase</p>}
        {!steps.length && <p className="dcc-empty">No steps recorded for this phase yet.</p>}
      </>
    );
  } else {
    body = (
      <>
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
                  {plural(phase.done.length, "completed step")} <Icon name="chevron" />
                </span>
                <span className="dcc-latest">Latest · {latest.proof}</span>
              </button>
            </li>
          )}
          {phase.active && <ActiveStep step={phase.active} ports={ports} />}
          {phase.upcoming.map((step) => (
            <li className="dcc-step" key={step.id}>
              <span className="dcc-mark" />
              <span className="dcc-step-title">{step.title}</span>
              <Due step={step} />
            </li>
          ))}
        </ul>
        {phase.more > 0 && <p className="dcc-later">+{plural(phase.more, "more step")} later</p>}
        {!latest && !phase.active && !phase.upcoming.length && (
          <p className="dcc-empty">No steps recorded for this phase.</p>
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
        <h2 id="dcc-playbook-heading">{phase.name} playbook</h2>
        {phase.total > 0 && (
          <span className="dcc-caption">
            {phase.done.length} of {phase.total} done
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

function Properties({ view, ports }: { view: CommandCenter; ports: CommandCenterPorts }) {
  const { cards, more, summary, canCompare } = view.properties;
  return (
    <section className="dcc-panel" aria-labelledby="dcc-properties-heading">
      <div className="dcc-panel-head">
        <h2 id="dcc-properties-heading">Properties and offers</h2>
        {summary && <span className="dcc-caption">{summary}</span>}
        {canCompare && (
          <button className="dcc-link" type="button" onClick={ports.compareOffers}>
            Compare LOIs
          </button>
        )}
      </div>
      {cards.length ? (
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
                <span className="dcc-strong">{card.name}</span>
                {card.place && <span className="dcc-caption">{card.place}</span>}
              </span>
              <span className="dcc-tag">{card.tag.text}</span>
              {card.rent && (
                <span className="dcc-big">
                  {card.rent} <small>/SF/yr</small>
                </span>
              )}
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
      ) : (
        <p className="dcc-empty">No properties on this deal yet.</p>
      )}
      {more > 0 && <p className="dcc-later">+{plural(more, "more property")}</p>}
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
          <a className="dcc-way" href={`tel:${contact.phone}`}>
            <Icon name="phone" />
            Call
          </a>
        )}
        {contact.email && (
          <a className="dcc-way" href={`mailto:${contact.email}`}>
            <Icon name="mail" />
            Email
          </a>
        )}
      </div>
    </li>
  );
}

function Contacts({ view, ports }: { view: CommandCenter; ports: CommandCenterPorts }) {
  const { shown, rest } = view.contacts;
  const [open, setOpen] = useState(false);
  const wrap = useDismiss(open, setOpen);
  const total = shown.length + rest.length;
  return (
    <section className="dcc-panel" aria-labelledby="dcc-contacts-heading">
      <div className="dcc-panel-head">
        <h2 id="dcc-contacts-heading">Deal contacts</h2>
        {total > 0 && (
          <span className="dcc-caption">
            {total} {total === 1 ? "person" : "people"}
          </span>
        )}
        <button className="dcc-link" type="button" onClick={ports.addContact}>
          Add
        </button>
      </div>
      {shown.length ? (
        <ul className="dcc-contacts">
          {shown.map((contact) => (
            <ContactRow key={`${contact.name}|${contact.role}`} contact={contact} />
          ))}
        </ul>
      ) : (
        <p className="dcc-empty">No contacts recorded on this deal.</p>
      )}
      {rest.length > 0 && (
        <div className="dcc-popover-wrap" ref={wrap}>
          <button
            className="dcc-more"
            type="button"
            aria-expanded={open}
            aria-controls="dcc-more-contacts"
            onClick={() => setOpen(!open)}
          >
            +{rest.length} more
          </button>
          <ul className="dcc-popover dcc-contacts" id="dcc-more-contacts" hidden={!open}>
            {rest.map((contact) => (
              <ContactRow key={`${contact.name}|${contact.role}`} contact={contact} />
            ))}
          </ul>
        </div>
      )}
    </section>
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
        {view.askDoc.map(({ label, prompt }) =>
          chip("spark", label, () => ports.askDoc(prompt), `Ask Doc about ${view.dealName}: ${prompt}`),
        )}
        {chip("mail", "Draft email", () => ports.draftEmail(null))}
        {chip("note", "Add note", ports.addNote)}
        {chip("pause", "Park deal", ports.parkDeal)}
      </section>
      <Contacts view={view} ports={ports} />
      <section className="dcc-panel" aria-labelledby="dcc-touch-heading">
        <div className="dcc-panel-head">
          <h2 id="dcc-touch-heading">Latest touchpoints</h2>
          <button className="dcc-link" type="button" onClick={ports.showActivity}>
            All activity
          </button>
        </div>
        {view.touchpoints.length ? (
          <ul className="dcc-touch">
            {view.touchpoints.map((touch) => (
              <li key={`${touch.source}|${touch.text}`}>
                <Icon name={TOUCH_ICONS[touch.kind]} />
                <div>
                  <div className="dcc-touch-text">{touch.text}</div>
                  <div className="dcc-caption">{touch.source}</div>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="dcc-empty">No emails, calls or notes yet.</p>
        )}
      </section>
    </aside>
  );
}

function CommandCenterView({ input, ports }: { input: CommandCenterInput; ports: CommandCenterPorts }) {
  const view = dealCommandCenter(input);
  const [selected, setSelected] = useState<TrackPhase>(view.currentPhase);
  const phase = view.phases.find((entry) => entry.key === selected) ?? view.phases[0];
  return (
    <div className="dcc">
      <Vitals view={view} ports={ports} />
      <div className="dcc-body">
        <section className="dcc-col" aria-label="Deal plan">
          <Track phases={view.phases} selected={selected} choose={setSelected} />
          <Stand view={view} />
          {phase && <Playbook key={phase.key} phase={phase} ports={ports} />}
          <Properties view={view} ports={ports} />
        </section>
        <Rail view={view} ports={ports} />
      </div>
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
