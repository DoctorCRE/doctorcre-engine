import assert from "node:assert/strict";
import test from "node:test";
import { forwardLinks, range, workSpan } from "../src/ui/deal-plan-model.ts";
import type { TimelineGroup, TimelineLink, TimelineRow } from "../src/ui/timeline.tsx";

const today = "2026-12-03";
const closed: TimelineGroup[] = [
  {
    id: "legal",
    name: "Legal",
    startsFolded: true,
    bar: { phase: "legal", start: "2026-07-01", end: "2026-09-17" },
    rows: [
      {
        kind: "todo",
        id: "draft",
        name: "Demo draft",
        phase: "legal",
        state: "done",
        start: "2026-08-01",
        end: "2026-09-14",
      },
      { kind: "date", id: "start", name: "Demo rent start", phase: "legal", day: "2027-01-01", state: "confirmed" },
      { kind: "date", id: "end", name: "Demo lease end", phase: "legal", day: "2033-12-31", state: "confirmed" },
    ],
  },
  {
    id: "closed",
    name: "Closed",
    startsFolded: false,
    bar: { phase: "closed", start: "2026-10-01", end: "2027-01-03" },
    rows: [
      {
        kind: "step",
        id: "step:demo",
        name: "Demo follow-up",
        phase: "closed",
        owner: "Joe",
        start: "2026-12-03",
        state: "open",
        due: "2026-12-08",
      },
    ],
  },
];

test("a deal's chart keeps a lease end years past the work off its scale", () => {
  assert.deepEqual(range(closed, today, 180), { from: "2026-07-01", to: "2027-04-27" });
});

test("Deals Timeline still spans every date it is given", () => {
  assert.deepEqual(range(closed, today), { from: "2026-07-01", to: "2034-01-15" });
});

test("the chart opens on the phases and work, not on the critical dates", () => {
  assert.deepEqual(workSpan(closed), { from: "2026-07-01", to: "2027-01-03" });
  assert.equal(workSpan([{ id: "legal", name: "Legal", startsFolded: true, rows: [] }]), undefined);
});

test("the horizon counts from the last work, not from the room kept after today", () => {
  const work = (day: string): TimelineGroup[] => [
    {
      id: "legal",
      name: "Legal",
      startsFolded: false,
      bar: { phase: "legal", start: "2026-11-02", end: "2026-12-04" },
      rows: [{ kind: "date", id: "date", name: "Demo option", phase: "legal", day, state: "confirmed" }],
    },
  ];
  assert.deepEqual(range(work("2027-07-02"), today, 180), { from: "2026-11-02", to: "2027-04-27" });
  assert.deepEqual(range(work("2027-06-02"), today, 180), { from: "2026-11-02", to: "2027-07-17" });
});

const done = (id: string, start: string, end: string): TimelineRow => ({
  kind: "todo",
  id,
  name: id,
  phase: "legal",
  state: "done",
  start,
  end,
});

test("a Plan link back from a recorded item to one recorded before it is dropped, whatever the zoom", () => {
  const rows = new Map(
    [done("early", "2026-10-03", "2026-10-03"), done("late", "2026-10-04", "2026-10-04")].map((row) => [row.id, row]),
  );
  const links: TimelineLink[] = [
    { kind: "workflow", from: "late", to: "early" },
    { kind: "workflow", from: "early", to: "late" },
    { kind: "workflow", from: "late", to: "late-missing" },
  ];
  assert.deepEqual(forwardLinks(links, rows), links.slice(1));
});
