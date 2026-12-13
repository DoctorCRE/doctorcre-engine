import { useQuery } from "@tanstack/react-query";
import { Fragment, type ReactNode, useEffect, useState } from "react";
import { formatClock } from "../primitives/formatters.ts";
import { DisclosureChevron, OpenArrow } from "./board-snapshot.tsx";
import { object } from "./inbox";
import type { MeetingRead } from "./meetings";
import { ended, type MeetingRow, meetingRows, nextChange, nowLine, scheduleTitle } from "./today-lines.ts";

const sibling = (path: string) => import(new URL(path, import.meta.url).href);
const clock = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" });
const text = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const href = (value: unknown) =>
  typeof value === "string" &&
  /^\/[a-z]/.test(value) &&
  URL.parse(value, "https://doctorcre.invalid")?.origin === "https://doctorcre.invalid"
    ? value
    : undefined;

export type TodayTour = { key: string; label: string; records: { name: string; url: string | null }[] };
type CalendarRead = { status: string; entries: ({ type: string } & TodayTour)[] };

/** Today's planned tours from the same read Calendar uses, so both show the same tours. */
async function readTours(today: string) {
  const [{ createClient }, { readMeetings }] = await Promise.all([
    sibling("./client.js"),
    sibling("./calendar-model.js"),
  ]);
  const read: CalendarRead = await readMeetings(await createClient("live", { docContext: false }), {
    from: today,
    to: today,
  });
  if (read.status === "unavailable") throw Error("Tours unavailable");
  return read.entries.filter((entry) => entry.type === "tour");
}

export function homeToursQueryKey(today: string) {
  return ["home-tours", today] as const;
}

export function useTodayTours(enabled: boolean, today: string) {
  return useQuery({
    queryKey: homeToursQueryKey(today),
    queryFn: ({ queryKey: [, date] }) => readTours(date),
    enabled,
  });
}

function upcomingLabel(startIso: string, now: number): string | null {
  const deltaMin = Math.round((Date.parse(startIso) - now) / 60_000);
  if (deltaMin < 0) return null;
  if (deltaMin === 0) return "Now";
  if (deltaMin < 60) return `In ${deltaMin}m`;
  const hours = Math.floor(deltaMin / 60);
  const mins = deltaMin % 60;
  return mins ? `In ${hours}h ${mins}m` : `In ${hours}h`;
}

function formatMeetingTime(meeting: MeetingRow["meeting"]): string {
  return meeting.all_day === true ? "All day" : clock.format(new Date(meeting.start));
}

function meetingAttendees(meeting: MeetingRow["meeting"]): string[] {
  const attendees = Array.isArray(meeting.attendees) ? meeting.attendees.filter(object) : [];
  return attendees.map((person) => (text(person.name) ? person.name : person.email)).filter(text);
}

function meetingDealHref(meeting: MeetingRow["meeting"]): string | undefined {
  return href(meeting.open_url);
}

function meetingMatches(meeting: MeetingRow["meeting"]): { name: string; url: string }[] {
  const matches = Array.isArray(meeting.possible_deals) ? meeting.possible_deals.filter(object) : [];
  return matches.flatMap((match) => {
    const url = href(match.open_url);
    return url && text(match.name) ? [{ name: match.name, url }] : [];
  });
}

function MeetingLine({ row: { meeting }, now, isNext }: { row: MeetingRow; now: number; isNext: boolean }) {
  const names = meetingAttendees(meeting);
  const deal = meetingDealHref(meeting);
  const matches = meetingMatches(meeting);
  const repeats =
    text(meeting.context_label) &&
    meeting.title.trimStart().toLowerCase().startsWith(meeting.context_label.trim().toLowerCase());
  const past = ended(meeting, now);
  const current = !past && meeting.all_day !== true && Date.parse(meeting.start) <= now;
  const status = past ? null : current ? "Now" : isNext ? upcomingLabel(meeting.start, now) : null;
  return (
    <details className="home-today-row" data-ended={past || undefined} data-next={isNext || undefined}>
      <summary className="v2-row">
        <time className="home-today-time" dateTime={meeting.start}>
          {formatMeetingTime(meeting)}
        </time>
        <span className="home-event-copy">
          <span className="v2-row-title">{meeting.title}</span>
          {!repeats && text(meeting.context_label) && (
            <span className="v2-row-meta">
              <span className="home-event-record">{meeting.context_label}</span>
            </span>
          )}
        </span>
        {past && <span className="sr-only">Ended</span>}
        {status && (
          <span className="v2-tag home-today-status" data-status={current ? "ok" : undefined}>
            {status}
          </span>
        )}
        <DisclosureChevron className="home-today-chevron" />
      </summary>
      <p>
        {meeting.title}
        {text(meeting.context_label) && <> · {meeting.context_label}</>}
      </p>
      {names.length > 0 && <p>{names.join(", ")}</p>}
      {text(meeting.location) && <p>{meeting.location}</p>}
      {deal ? (
        <a href={deal}>Open deal</a>
      ) : (
        matches.map((match) => (
          <a href={match.url} key={match.url}>
            {match.name}
          </a>
        ))
      )}
    </details>
  );
}

/** Preserves answered ended meetings across refreshes for the same actor so tile and Focus Modal agree. */
export function useMeetingRows(data: MeetingRead | undefined, today: string): MeetingRow[] {
  const [view, setView] = useState<{
    data: MeetingRead | undefined;
    today: string;
    revision: number;
    rows: MeetingRow[];
  }>(() => ({ data, today, revision: 0, rows: data ? meetingRows(data, today, 0, []) : [] }));
  if (view.data !== data || view.today !== today) {
    const revision = view.revision + 1;
    const previous = data && view.data?.actor === data.actor ? view.rows : [];
    const rows = data ? meetingRows(data, today, revision, previous) : [];
    setView({ data, today, revision, rows });
    return rows;
  }
  return view.rows;
}

function useScheduleClock(rows: readonly MeetingRow[]) {
  const [, redrawClock] = useState(0);
  const now = Date.now();
  const redraw = Math.min(nextChange(rows, now), now + 60_000 - (now % 60_000));
  useEffect(() => {
    // eslint-disable-next-line no-restricted-syntax -- One timer for the next meeting or minute, cleared when its owner unmounts.
    const timer = window.setTimeout(() => redrawClock((tick) => tick + 1), Math.max(0, redraw - Date.now()));
    return () => window.clearTimeout(timer);
  }, [redraw]);
  return now;
}

export function NextMeeting({
  rows,
  today,
  tomorrow = false,
  className = "home-next",
  unavailable = false,
  pending = false,
}: {
  rows: readonly MeetingRow[];
  today: string;
  tomorrow?: boolean;
  className?: string;
  unavailable?: boolean;
  pending?: boolean;
}) {
  const now = useScheduleClock(rows);
  const meeting = rows[nowLine(rows, now)]?.meeting;
  return (
    <a className={`v2-btn v2-btn--quiet ${className}`} href={`/calendar?view=day&d=${today}`}>
      <strong>Next</strong>
      {meeting && (
        <time dateTime={meeting.start}>
          {tomorrow ? `Tomorrow · ${formatMeetingTime(meeting)}` : formatMeetingTime(meeting)}
        </time>
      )}
      <span>
        {meeting?.title ??
          (unavailable
            ? "Meetings unavailable"
            : pending
              ? "Loading…"
              : tomorrow
                ? "No meetings tomorrow"
                : "No more meetings today")}
      </span>
      <DisclosureChevron className="home-next-chevron" />
    </a>
  );
}

export function DayRail({
  rows,
  today,
  tomorrow,
  tours,
  pending,
  failed,
  toursError,
  expanded,
  children,
}: {
  rows: readonly MeetingRow[];
  today: string;
  tomorrow: boolean;
  tours: readonly TodayTour[];
  pending: boolean;
  failed: boolean;
  toursError: boolean;
  expanded: boolean;
  children: ReactNode;
}) {
  const now = useScheduleClock(rows);
  // Tomorrow's rail has no now line: every meeting on it is still ahead.
  const marker = tomorrow ? -1 : nowLine(rows, now);
  const calendar = `/calendar?view=day&d=${today}`;
  const timeLine = (
    <div className="home-now-line">
      <span className="home-now-dot" aria-hidden="true" />
      <span>Now {formatClock(new Date(now))}</span>
    </div>
  );
  return (
    <aside className="home-day-rail" data-expanded={expanded || undefined}>
      <section className="home-schedule" aria-label={scheduleTitle(tomorrow)} id="home-schedule">
        <header className="home-band">
          <h2>
            {scheduleTitle(tomorrow)}
            <span className="v2-count">{rows.length + tours.length}</span>
          </h2>
          <a className="v2-btn v2-btn--quiet v2-btn--icon" href={calendar} aria-label="Open Calendar">
            <OpenArrow />
          </a>
        </header>
        <div className="home-event-list">
          {tours.map((tour) => (
            <a key={tour.key} className="v2-row home-tour" href={tour.records[0]?.url ?? calendar}>
              <span className="home-today-time">Tour</span>
              <span>
                <span className="v2-row-title">{tour.records[0]?.name ?? tour.label}</span>
                <span className="v2-row-meta">{tour.records[0] ? tour.label : ""}</span>
              </span>
            </a>
          ))}
          {rows.map((row, index) => (
            <Fragment key={row.id}>
              {index === marker && timeLine}
              <MeetingLine row={row} now={now} isNext={index === marker} />
            </Fragment>
          ))}
          {rows.length > 0 && marker === rows.length && timeLine}
          {failed && (
            <p className="home-read-message" role="status">
              Meetings unavailable.
            </p>
          )}
          {toursError && (
            <p className="home-read-message" role="status">
              Tours unavailable.
            </p>
          )}
          {!rows.length && !tours.length && !failed && !toursError && (
            <p className="home-read-message" role="status">
              {pending ? "Loading schedule…" : `Nothing scheduled ${tomorrow ? "tomorrow" : "today"}.`}
            </p>
          )}
        </div>
      </section>
      <div className="home-board-figures">{children}</div>
    </aside>
  );
}
