import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { MeetingQuery } from "../../../shared/directory.ts";
import type { MeetingPlanning, PlanningPerson } from "../../../shared/vendor-meetings.ts";
import { createBoundedRoot } from "./error-boundary.tsx";
import { parseMeetingPage, researchReason } from "./vendor-meetings-client.ts";

type Options = {
  load: (query: MeetingQuery, signal: AbortSignal) => Promise<unknown>;
  href: (id: string) => string;
  nameLabel: (text: string) => string;
  phoneLabel: (phone: string) => string;
  timeLabel: (instant: string) => string;
  open: (href: string, returnFocusId: string) => void;
};
type State = { kind: "loading" } | { kind: "failed" } | { kind: "ready"; page: ReturnType<typeof parseMeetingPage> };
const cadenceLabels: Record<Extract<MeetingPlanning["cadence"], { repeat: string }>["repeat"], string> = {
  every_week: "Weekly",
  every_2_weeks: "Every two weeks",
  every_month: "Monthly",
  every_quarter: "Quarterly",
  every_year: "Yearly",
};

function RequestDraft({ draft }: { draft: Extract<MeetingPlanning, { status: "ready" }>["draft"] }) {
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(`Subject: ${draft.subject}\n\n${draft.body}`);
      setNotice("Copied");
    } catch {
      setNotice("Couldn’t copy. Select the text to copy it.");
    }
  }
  return (
    <>
      <button type="button" className="v2-btn v2-btn--secondary" aria-expanded={open} onClick={() => setOpen(!open)}>
        Ask to meet
      </button>
      {open && (
        <section aria-label="Meeting request draft">
          <p>
            <strong>{draft.subject}</strong>
          </p>
          <textarea className="v2-field" aria-label="Request text" cols={18} rows={7} readOnly value={draft.body} />{" "}
          <button type="button" className="v2-btn v2-btn--secondary" onClick={() => void copy()}>
            Copy request
          </button>
          {notice && <p role="status">{notice}</p>}
        </section>
      )}
    </>
  );
}

const meetingDay = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
function shortDay(value: string) {
  const instant = Date.parse(value);
  return Number.isFinite(instant) ? meetingDay.format(instant) : value;
}
const territoryLabel = ({ name }: { name: string }) => name.replace(/\?+\s*$/, "").trim();

function PlanningDetails({ row, options }: { row: PlanningPerson; options: Options }) {
  const plan = row.plan;
  if (!plan) return null;
  const offices = plan.territories
    .filter(({ has_office }) => has_office)
    .map(territoryLabel)
    .filter(Boolean);
  const remote = plan.territories
    .filter(({ has_office }) => has_office === false)
    .map(territoryLabel)
    .filter(Boolean);
  const unknown = plan.territories
    .filter(({ has_office }) => has_office === null)
    .map(territoryLabel)
    .filter(Boolean);
  const paused = plan.status === "hold" || plan.status === "avoid" || plan.status === "parked";
  const cadence = plan.cadence;
  return (
    <>
      {offices.length > 0 && <p>Office in {offices.join(", ")}</p>}
      {remote.length > 0 && <p>Remote — serves {remote.join(", ")}</p>}
      {unknown.length > 0 && <p>{unknown.join(", ")}, office not confirmed</p>}
      {plan.status === "avoid" && <p>Avoid</p>}
      {plan.status === "hold" && <p>Contact on hold</p>}
      {plan.status === "parked" && <p>Parked</p>}
      {!paused && (
        <p>
          {row.contact?.email ? "Email on file" : "No email"} ·{" "}
          {row.contact?.phone || row.contact?.cell ? "Phone on file" : "No phone"}
        </p>
      )}
      {plan.last_contact ? (
        <p>
          Last {plan.last_contact.kind} <time dateTime={plan.last_contact.on}>{shortDay(plan.last_contact.on)}</time>
          {plan.last_contact.summary ? ` · ${plan.last_contact.summary}` : ""}
        </p>
      ) : (
        <p>No contact yet</p>
      )}
      {plan.open_steps.map((step) => (
        <p key={step.id}>
          Open step · {step.what}
          {step.due_on ? ` · Due ${shortDay(step.due_on)}` : ""}
        </p>
      ))}
      {"repeat" in cadence && <p>Check-in · {cadenceLabels[cadence.repeat]}</p>}
      {!paused && plan.status !== "booked" && plan.quiet_follow_up && <p>Check-in overdue</p>}
      {plan.suggested_time && <p>Suggested opening · {options.timeLabel(plan.suggested_time)}</p>}
      {plan.status === "ready" && <RequestDraft draft={plan.draft} />}
    </>
  );
}
function compactEndTime(startText: string, endText: string): { end: string; sameDay: boolean } {
  const splitDate = (text: string) => {
    const idx = text.lastIndexOf(", ");
    return idx > 0 ? { date: text.slice(0, idx), time: text.slice(idx + 2) } : null;
  };
  const s = splitDate(startText);
  const e = splitDate(endText);
  if (s && e && s.date === e.date) return { end: e.time, sameDay: true };
  return { end: endText, sameDay: false };
}

function VendorMeetings({ options }: { options: Options }) {
  const [query, setQuery] = useState<MeetingQuery>({ q: "", limit: 5 });
  const [state, setState] = useState<State>({ kind: "loading" });
  const generation = useRef(0);
  const active = useRef<AbortController | null>(null);
  function change(next: MeetingQuery) {
    generation.current++;
    active.current?.abort();
    setState({ kind: "loading" });
    setQuery(next);
  }
  useEffect(() => {
    const ticket = ++generation.current;
    const controller = new AbortController();
    active.current = controller;
    // eslint-disable-next-line no-restricted-syntax -- One 350 ms search debounce per panel, cancelled on query change or unmount.
    const timer = setTimeout(
      () => {
        void options
          .load(query, controller.signal)
          .then((value) => {
            if (ticket !== generation.current || controller.signal.aborted) return;
            const page = parseMeetingPage(value, query.limit);
            setState({ kind: "ready", page });
          })
          .catch(() => {
            if (ticket === generation.current && !controller.signal.aborted) setState({ kind: "failed" });
          });
      },
      query.q ? 350 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
      generation.current++;
    };
  }, [options, query]);
  const calendarUnavailable = state.kind === "ready" && state.page.calendar.state === "unavailable";
  return (
    <section aria-label="People worth meeting">
      <h2>Research</h2>
      <label className="field">
        <span className="visually-hidden">Search people and offices</span>
        <svg
          className="v2-icon vendor-meetings-search-icon"
          viewBox="0 0 24 24"
          width="16"
          height="16"
          aria-hidden="true"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.25"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="11" cy="11" r="8" />
          <path d="m21 21-4.3-4.3" />
        </svg>
        <input
          type="search"
          className="v2-field"
          maxLength={80}
          placeholder="Search people and offices"
          value={query.q}
          onChange={(event) => change({ q: event.currentTarget.value, limit: 5 })}
        />
      </label>
      <div id="vendor-meetings-results" aria-busy={state.kind === "loading"}>
        {state.kind === "loading" && <p role="status">Loading people…</p>}
        {(state.kind === "failed" || calendarUnavailable) && (
          <>
            <p role="alert">
              {calendarUnavailable ? "Calendar unavailable." : "People could not be loaded. Try again."}
            </p>
            <button type="button" className="v2-btn v2-btn--secondary action" onClick={() => change({ ...query })}>
              {calendarUnavailable ? "Retry calendar" : "Retry people"}
            </button>
          </>
        )}
        {state.kind === "ready" && (
          <>
            {(state.page.calendar.state === "partial" || state.page.calendar.disconnected_partners.length > 0) && (
              <p role="status" data-calendar-status="partial">
                <svg
                  className="v2-icon"
                  viewBox="0 0 24 24"
                  width="14"
                  height="14"
                  aria-hidden="true"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.25"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="12" cy="12" r="10" />
                  <path d="M12 8v4" />
                  <path d="M12 16h.01" />
                </svg>
                {state.page.calendar.disconnected_partners.length > 0
                  ? state.page.calendar.disconnected_partners
                      .map((partner) => `${partner === "joe" ? "Joe" : "Dell"}'s calendar isn't connected`)
                      .join(" · ")
                  : "Some calendar events couldn’t be loaded"}
              </p>
            )}
            {state.page.items.length === 0 && <p>No people need research</p>}
            <ul className="vendor-meetings-list">
              {state.page.items.map((row, index) => (
                <li
                  key={`${row.vendor_id}-${row.contact?.id ?? "company"}`}
                  data-meeting-person={row.contact?.id ?? ""}
                >
                  <a
                    id={`vendor-meeting-person-${index}`}
                    href={options.href(row.vendor_id)}
                    onClick={(event) => {
                      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)
                        return;
                      event.preventDefault();
                      options.open(event.currentTarget.href, event.currentTarget.id);
                    }}
                  >
                    {options.nameLabel(row.contact?.name || row.company?.name || "Open vendor")}
                  </a>
                  {row.contact && row.company && <p>{options.nameLabel(row.company.name)}</p>}
                  {row.missing.length > 0 && (
                    <ul aria-label="Research needed">
                      {row.missing.map((reason) => (
                        <li key={reason}>{researchReason(reason)}</li>
                      ))}
                    </ul>
                  )}
                  {(row.plan ||
                    row.office ||
                    row.reason ||
                    row.contact?.email ||
                    row.contact?.phone ||
                    row.contact?.cell ||
                    row.possible_meetings.length > 0) && (
                    <div className="vendor-meeting-details">
                      {row.office && (
                        <p data-meeting-office>
                          {row.office.street_address}, {row.office.city}, {row.office.state}
                        </p>
                      )}
                      {row.plan && <PlanningDetails row={row} options={options} />}
                      {row.reason && (!row.plan || row.plan.status === "ready") && (
                        <p data-meeting-reason>{options.nameLabel(row.reason)}</p>
                      )}
                      {!row.plan && row.contact?.email && <p>{row.contact.email}</p>}
                      {!row.plan && (row.contact?.phone || row.contact?.cell) && (
                        <p data-meeting-phone>{options.phoneLabel(row.contact.phone || row.contact.cell || "")}</p>
                      )}
                      {row.possible_meetings.length > 0 && (
                        <>
                          <h3>{row.plan ? "Booked visits" : "Possible meetings"}</h3>
                          <ul>
                            {Array.from(
                              new Map(
                                row.possible_meetings.map((meeting) => [
                                  JSON.stringify([meeting.title, meeting.start, meeting.end, meeting.location]),
                                  meeting,
                                ]),
                              ),
                            ).map(([key, meeting]) => {
                              const startLabel = options.timeLabel(meeting.start);
                              const endLabel = options.timeLabel(meeting.end);
                              const { end, sameDay } = compactEndTime(startLabel, endLabel);
                              return (
                                <li key={key}>
                                  {meeting.title} · <time dateTime={meeting.start}>{startLabel}</time>
                                  {sameDay ? "–" : " to "}
                                  <time dateTime={meeting.end}>{end}</time>
                                  {meeting.location ? ` · ${meeting.location}` : ""}
                                </li>
                              );
                            })}
                          </ul>
                        </>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
            {(state.page.has_more || query.cursor) && (
              <div className="vendor-meetings-actions">
                {state.page.has_more && (
                  <button
                    type="button"
                    className="v2-btn v2-btn--secondary action"
                    onClick={() => {
                      if (state.page.next_cursor) change({ ...query, cursor: state.page.next_cursor });
                    }}
                  >
                    Next page
                  </button>
                )}
                {query.cursor && (
                  <button
                    type="button"
                    className="v2-btn v2-btn--secondary action"
                    onClick={() => change({ q: query.q, limit: 5 })}
                  >
                    First page
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
export function mountVendorMeetings(host: HTMLElement, options: Options) {
  const root = createBoundedRoot(host, "vendor-meetings");
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    window.removeEventListener("doctorcre-session-invalidated", dispose);
    flushSync(() => root.unmount());
  };
  window.addEventListener("doctorcre-session-invalidated", dispose);
  flushSync(() =>
    root.render(
      <div className="vendor-meetings">
        <VendorMeetings options={options} />
      </div>,
    ),
  );
  return { dispose };
}
