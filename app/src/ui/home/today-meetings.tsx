import { useQuery } from "@tanstack/react-query";
import { Fragment, type ReactNode, useEffect, useState } from "react";
import { OpenArrow } from "./board-snapshot.tsx";
import { type stakesInPlay, wholeDollars } from "./briefing.ts";
import type { MeetingRead } from "./meetings";
import { ended, type MeetingRow, meetingRows, nextChange, nowLine, scheduleTitle, startsIn } from "./today-lines.ts";

const sibling = (path: string) => import(new URL(path, import.meta.url).href);
const clock = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" });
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

function formatMeetingTime(meeting: MeetingRow["meeting"]): string {
  return meeting.all_day === true ? "All day" : clock.format(new Date(meeting.start));
}

function stakesMeta(stakes: NonNullable<ReturnType<typeof stakesInPlay>>): string {
  const deals = stakes.dealCount
    ? `${stakes.dealCount} ${stakes.dealCount === 1 ? "deal" : "deals"}`
    : "No fees listed";
  const overdue = stakes.overdueCount
    ? stakes.dealCount
      ? `${stakes.overdueCount} overdue`
      : `${stakes.overdueCount} ${stakes.overdueCount === 1 ? "move" : "moves"} overdue`
    : "none overdue";
  return `${deals}, ${overdue}`;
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

export function useScheduleClock(rows: readonly MeetingRow[]) {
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

function NextMeeting({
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
            ? "Meetings unavailable."
            : pending
              ? "Loading…"
              : tomorrow
                ? "Nothing scheduled tomorrow"
                : "Nothing scheduled today")}
      </span>
      {meeting && !tomorrow && meeting.all_day !== true && (
        <small className="home-next-cue" aria-hidden="true">
          in {startsIn(meeting.start, now)}
        </small>
      )}
      <OpenArrow className="home-next-chevron" />
    </a>
  );
}

export function DayRibbon({
  rows,
  today,
  tomorrow,
  tours,
  pending,
  failed,
  toursError,
  stakes,
  stakesPending,
  children,
}: {
  rows: readonly MeetingRow[];
  today: string;
  tomorrow: boolean;
  tours: readonly TodayTour[];
  pending: boolean;
  failed: boolean;
  toursError: boolean;
  stakes: ReturnType<typeof stakesInPlay>;
  stakesPending: boolean;
  children: ReactNode;
}) {
  const now = useScheduleClock(rows);
  const marker = nowLine(rows, now);
  const calendar = `/calendar?view=day&d=${today}`;
  const upcoming = tomorrow ? undefined : rows[marker]?.meeting;
  // The live Now mark sits between the meetings already started and the next one, on today's rail only.
  const nowMark = (index: number) =>
    !tomorrow && index === marker && <li className="home-schedule-now" aria-hidden="true" />;
  return (
    <section className="home-day-ribbon" aria-label="Day Ribbon">
      <section className="home-schedule" aria-label={scheduleTitle(tomorrow)}>
        <p className="home-schedule-day">
          <strong>{tomorrow ? "Tomorrow" : "Today"}</strong>
          {upcoming && upcoming.all_day !== true && <span>next in {startsIn(upcoming.start, now)}</span>}
        </p>
        <ul className="home-schedule-chips" aria-label="Meetings and tours">
          {tours.map((tour) => (
            <li key={tour.key}>
              <a className="home-schedule-chip" href={tour.records[0]?.url ?? calendar}>
                <span>Tour</span> {tour.records[0]?.name ?? tour.label}
              </a>
            </li>
          ))}
          {rows.map(({ id, meeting }, index) => (
            <Fragment key={id}>
              {nowMark(index)}
              <li
                className="home-schedule-chip"
                data-ended={ended(meeting, now) || undefined}
                data-next={index === marker || undefined}
              >
                <a className="home-schedule-chip-link" href={calendar}>
                  {index === marker && <span className="home-schedule-next">Next</span>}
                  <time dateTime={meeting.start}>{formatMeetingTime(meeting)}</time>
                  <span>{meeting.title}</span>
                </a>
              </li>
            </Fragment>
          ))}
          {rows.length > 0 && nowMark(rows.length)}
          {failed && (
            <li>
              <span role="status">Meetings unavailable.</span>
            </li>
          )}
          {toursError && (
            <li>
              <span role="status">Tours unavailable.</span>
            </li>
          )}
          {!rows.length && !tours.length && !failed && !toursError && (
            <li>
              <span role="status">
                {pending ? "Loading schedule…" : `Nothing scheduled ${tomorrow ? "tomorrow" : "today"}.`}
              </span>
            </li>
          )}
        </ul>
        <a
          className="v2-btn v2-btn--quiet home-ribbon-calendar"
          href={calendar}
          aria-label={tomorrow ? "Open Calendar for tomorrow" : "Open Calendar for today's schedule"}
        >
          Calendar
          <OpenArrow />
        </a>
      </section>
      <NextMeeting
        rows={rows}
        today={today}
        tomorrow={tomorrow}
        className="home-next home-next-meeting"
        unavailable={failed}
        pending={pending}
      />
      {stakes ? (
        <div className="home-stakes" data-empty={!stakes.dealCount || undefined}>
          <strong>Stakes in play</strong>
          {stakes.dealCount ? (
            <>
              <span className="home-stakes-figure">{wholeDollars.format(stakes.estimatedFee)}</span>
              <span className="sr-only"> in </span>
            </>
          ) : (
            <span className="home-stakes-figure" aria-hidden="true">
              —
            </span>
          )}
          <span className="home-stakes-meta">{stakesMeta(stakes)}</span>
        </div>
      ) : (
        // Holds the cell's place until the queue answers, so the rail never slides over.
        stakesPending && <div className="home-stakes" aria-hidden="true" data-pending="" />
      )}
      {children}
    </section>
  );
}
