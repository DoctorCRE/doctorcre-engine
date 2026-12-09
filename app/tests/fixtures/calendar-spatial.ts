// A made-up December for both partners, busy enough that a month cell overflows and a day's pane or sheet scrolls.
import type { JsonValue } from "e2e";

type Json = { [key: string]: JsonValue };
const uuid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const day = (date: number) => `2026-12-${String(date).padStart(2, "0")}`;
const places = [
  "Demo Harbor Dental",
  "Example Family Practice",
  "Sample Ortho Group",
  "Demo Pediatric Plaza",
  "Example Vision Center",
  "Sample Surgery Suites",
];
const kinds = ["Option notice", "Rent start", "Lease expiration", "Lease signed", "LOI expiry"];
const perDay = [2, 3, 6, 1, 0, 2, 3, 1, 2, 0, 1, 3, 2, 1, 4, 2, 1, 0, 2, 3, 1, 2, 2, 1, 0, 1, 2, 3, 1, 2, 1];
const deadlines = perDay.flatMap((count, offset) =>
  Array.from({ length: count }, (_, index) => {
    const date = offset + 1;
    const place = places[(date + index) % places.length] ?? "Demo Harbor Dental";
    return {
      id: uuid(100 * date + index),
      kind: kinds[(date + index) % kinds.length] ?? "Option notice",
      owner: (date + index) % 2 ? "dell" : "joe",
      deal_id: uuid(9000 + ((date + index) % places.length)),
      deal_name: place,
      due_on: day(date),
      done: false,
    };
  }),
);

export const calendarDates: Json = {
  schema_version: "calendar-critical-dates.v1",
  critical_dates: [
    ...deadlines,
    ...(
      [
        [9, "LOI expiry", "joe", "confirmed"],
        [15, "Lease commencement", "dell", "proposed"],
        [15, "Contingency deadline", "joe", "confirmed"],
        [22, "Option notice", "dell", "proposed"],
      ] satisfies [number, string, string, string][]
    ).map(([date, kind, owner, status], index) => ({
      id: uuid(8000 + index),
      deal_id: uuid(9000 + index),
      deal_name: places[index] ?? "Demo Harbor Dental",
      kind,
      owner,
      due_on: day(date),
      done: false,
      status,
    })),
  ],
};

const meeting = (key: string, date: number, start: string, end: string, title: string): Json => ({
  key,
  title,
  start: `${day(date)}T${start}:00-06:00`,
  end: `${day(date)}T${end}:00-06:00`,
  location: null,
  organizer: { name: "Example Organizer", email: null },
  attendees: [],
  attendee_count: 0,
  all_day: false,
  recurring: false,
  time_changed: false,
  times: [],
  conflict: false,
  schedule_conflict: false,
  schedule_conflicts: [],
  schedule_conflicts_omitted: 0,
  context_label: null,
  open_url: null,
  possible_deals: [],
});
export const calendarMeetings: Json = {
  ok: true,
  schema_version: "calendar-meetings.v1",
  from: "2026-11-29",
  to: "2027-01-09",
  meetings: (
    [
      [
        "joe",
        "Fixture Owner One",
        [
          meeting("cal-1", 3, "09:00", "10:00", "Example pipeline review"),
          meeting("cal-2", 3, "09:30", "10:30", "Example lender call about the harbor refinance"),
          meeting("cal-3", 3, "15:00", "16:30", "Example partner sync"),
          meeting("cal-4", 10, "08:00", "08:30", "Example breakfast meeting"),
        ],
      ],
      [
        "dell",
        "Fixture Owner Two",
        [
          meeting("cal-5", 3, "11:00", "11:45", "Example architect review"),
          meeting("cal-6", 4, "10:00", "11:00", "Example tenant walkthrough"),
          meeting("cal-7", 22, "13:00", "14:00", "Example vendor call"),
        ],
      ],
    ] satisfies [string, string, Json[]][]
  ).map(([partner, name, items]) => ({
    partner,
    name,
    state: "ready",
    reason: null,
    observed_at: "2026-12-03T18:00:00Z",
    meetings_may_be_missing: false,
    notes: [],
    items,
  })),
  tours: { state: "empty", reason: null, items: [] },
};
