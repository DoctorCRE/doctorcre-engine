import assert from "node:assert/strict";
import test from "node:test";
import { range, workSpan } from "../src/ui/deal-plan-model.ts";
import type { TimelineGroup } from "../src/ui/timeline.tsx";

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
