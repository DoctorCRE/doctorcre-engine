import { useQuery } from "@tanstack/react-query";
import { type CSSProperties, type ReactNode, useEffect, useState } from "react";
import { OpenArrow } from "./board-snapshot.tsx";
import { type stakesInPlay, wholeDollars } from "./briefing.ts";
import type { MeetingRead } from "./meetings";
import {
  ended,
  type MeetingRow,
  meetingRows,
  nextChange,
  nowLine,
  type RibbonBar,
  ribbonBars,
  ribbonScale,
  scheduleTitle,
  startsIn,
} from "./today-lines.ts";

const sibling = (path: string) => import(new URL(path, import.meta.url).href);
const clock = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" });
export type TodayTour = { key: string; label: string; records: { name: string; url: string | null }[] };
type CalendarRead = { status: string; entries: ({ type: string } & TodayTour)[] };
type RibbonPlace = CSSProperties &
  ({ "--at": number } | { "--lanes": number } | Record<`--${"from" | "to" | "lane"}`, number>);

// An hourly tick from 7 AM through 7 PM, labelled every other hour so the labels never crowd.
const hourMarks = Array.from({ length: 13 }, (_, index) => {
  const hour = 7 + index;
  return { at: index / 12, label: index % 2 ? null : `${hour % 12 || 12}${hour < 12 ? "a" : "p"}` };
});
const place = (at: number): RibbonPlace => ({ "--at": at });
const barPlace = ({ from, to, lane }: RibbonBar): RibbonPlace => ({ "--from": from, "--to": to, "--lane": lane });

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

type TimedMeeting = {
  id: string;
  meeting: MeetingRow["meeting"];
  bar: RibbonBar;
  label: string;
  next: true | undefined;
  ended: true | undefined;
};

const lanePlace = (timed: readonly TimedMeeting[]): RibbonPlace => ({
  "--lanes": Math.max(1, ...timed.map(({ bar }) => bar.lane + 1)),
});

function timedMeetings(rows: readonly MeetingRow[], bars: readonly (RibbonBar | null)[], marker: number, now: number) {
  return rows.flatMap(({ id, meeting }, index): TimedMeeting[] => {
    const bar = bars[index];
    if (!bar) return [];
    const label = `${formatMeetingTime(meeting)} ${meeting.title}`;
    return [{ id, meeting, bar, label, next: index === marker || undefined, ended: ended(meeting, now) || undefined }];
  });
}

/** The 7 AM to 7 PM scale with a bar per timed meeting, the current time on today's, and the meetings listed under it. */
function ScheduleTimeline({
  timed,
  calendar,
  now,
}: {
  timed: readonly TimedMeeting[];
  calendar: string;
  now: number | undefined;
}) {
  return (
    <div className="home-schedule-timeline">
      <div className="home-schedule-track" style={lanePlace(timed)}>
        <ol className="home-schedule-hours" aria-hidden="true">
          {hourMarks.map(({ at, label }) => (
            <li key={at} style={place(at)}>
              {label && <span>{label}</span>}
            </li>
          ))}
        </ol>
        {/* Each bar repeats its chip's link for the pointer; the chip below is the one keyboard stop. */}
        <div className="home-schedule-bars">
          {timed.map(({ id, bar, label, next, ended }) => (
            <a
              key={id}
              href={calendar}
              tabIndex={-1}
              title={label}
              style={barPlace(bar)}
              data-mark={next ? "next" : ended && "ended"}
              data-early={bar.early || undefined}
              data-late={bar.late || undefined}
            >
              <span className="sr-only">{label}</span>
            </a>
          ))}
        </div>
        {now !== undefined && <span className="home-schedule-now" style={place(now)} aria-hidden="true" />}
      </div>
      {timed.length > 0 && (
        <ul className="home-schedule-chips" aria-label="Meetings">
          {timed.map(({ id, meeting, label, next, ended }) => (
            <li key={id} className="home-schedule-chip" data-next={next} data-ended={ended}>
              <a className="home-schedule-chip-link" href={calendar} title={label}>
                {next && <span className="home-schedule-next">Next</span>}
                <time dateTime={meeting.start}>{formatMeetingTime(meeting)}</time>
                <span>{meeting.title}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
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
  const bars = ribbonBars(rows, today);
  const empty = !rows.length && !tours.length && !failed && !toursError;
  const notices = [
    ...(failed ? ["Meetings unavailable."] : []),
    ...(toursError ? ["Tours unavailable."] : []),
    ...(empty ? [pending ? "Loading schedule…" : `Nothing scheduled ${tomorrow ? "tomorrow" : "today"}.`] : []),
  ];
  const allDay = rows.filter((_, index) => !bars[index]);
  return (
    <section className="home-day-ribbon" aria-label="Day Ribbon">
      <section className="home-schedule" aria-label={scheduleTitle(tomorrow)}>
        <p className="home-schedule-day">
          <strong>{tomorrow ? "Tomorrow" : "Today"}</strong>
          {upcoming && upcoming.all_day !== true && <span>in {startsIn(upcoming.start, now)}</span>}
        </p>
        {(tours.length > 0 || allDay.length > 0 || notices.length > 0) && (
          <ul className="home-schedule-untimed" aria-label="All day and tours">
            {tours.map((tour) => (
              <li key={tour.key}>
                <a className="home-schedule-chip" href={tour.records[0]?.url ?? calendar}>
                  <span>Tour</span> {tour.records[0]?.name ?? tour.label}
                </a>
              </li>
            ))}
            {allDay.map(({ id, meeting }) => (
              <li key={id} className="home-schedule-chip">
                <a className="home-schedule-chip-link" href={calendar} title={meeting.title}>
                  <time dateTime={meeting.start}>{formatMeetingTime(meeting)}</time>
                  <span>{meeting.title}</span>
                </a>
              </li>
            ))}
            {notices.map((notice) => (
              <li key={notice}>
                <span role="status">{notice}</span>
              </li>
            ))}
          </ul>
        )}
        <ScheduleTimeline
          timed={timedMeetings(rows, bars, marker, now)}
          calendar={calendar}
          now={tomorrow ? undefined : ribbonScale(today)(now)}
        />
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
          {stakes.dealCount > 0 && (
            <>
              <span className="home-stakes-figure">{wholeDollars.format(stakes.estimatedFee)}</span>
              <span className="sr-only"> in </span>
            </>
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
