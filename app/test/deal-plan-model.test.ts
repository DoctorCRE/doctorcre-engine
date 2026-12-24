import assert from "node:assert/strict";
import test from "node:test";
import {
  chartRow,
  criticalDateNote,
  forwardLinks,
  partStatus,
  phaseBar,
  proofRecordLabel,
  range,
  rowDay,
  workSpan,
} from "../src/ui/deal-plan-model.ts";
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

test("phase bars use recorded starts and hide projected phases in recorded history", () => {
  const projected = {
    phase: "closing",
    from_on: null,
    to_on: null,
    expected_from_on: "2026-12-05",
    expected_to_on: "2026-12-15",
  } as const;
  const recorded = { ...projected, from_on: "2026-12-01", expected_from_on: null };
  assert.equal(phaseBar(projected, today, true), undefined);
  assert.deepEqual(phaseBar(projected, today, false), { phase: "closing", start: "2026-12-05", end: "2026-12-15" });
  assert.deepEqual(phaseBar(recorded, today, true), { phase: "closing", start: "2026-12-01", end: today });
});

test("an undated completed step uses its old due date when the completion date is absent", () => {
  const step = {
    kind: "step",
    id: "step:demo",
    phase: "closing",
    owner: "joe",
    from_on: "2026-12-01",
    to_on: "2026-12-02",
    done_on: null,
  } as const;
  const done = chartRow({ ...step, state: "done" }, "closing", today, new Map(), new Set());
  assert.partialDeepStrictEqual(done, { state: "done", end: "2026-12-02" });
  const open = chartRow({ ...step, state: "late" }, "closing", today, new Map(), new Set());
  assert.partialDeepStrictEqual(open, { state: "open", due: "2026-12-02" });
});

test("a conflict is flagged independently of the forecast date", () => {
  const conflict = chartRow(
    {
      kind: "todo",
      id: "invoice_recorded",
      label: "Invoice recorded",
      phase: "closed",
      typical_days: null,
      state: "not_recorded",
      settlement: {
        todo_key: "invoice_recorded",
        state: "conflict",
        sources: [
          { source_kind: "deal_invoice", source_id: "imported:example", occurred_on: "2026-11-01" },
          { source_kind: "deal_invoice", source_id: "example-payment", occurred_on: "2026-11-02" },
        ],
      },
    },
    "closed",
    today,
    new Map(),
    new Set(),
  );
  assert.equal(conflict?.when, "Proof conflict");
  assert.ok(conflict);
  assert.equal(rowDay(conflict), null);
});

test("a folded row's checklist says what each part's status is, and a signed agreement names itself as proof", () => {
  assert.deepEqual(
    (
      [
        { id: "requirements", label: "Confirm client requirements", state: "recorded", on: "2026-11-05" },
        { id: "purchase_lease_analysis", label: "Compare purchase and lease", state: "covered", on: null },
        { id: "record_intro", label: "Record the call with consent", state: "skipped", on: null },
        { id: "route_intake", label: "Route the client requirement", state: "open", on: null },
        { id: "choose_requirement", label: "Classify the deal requirement", state: "recorded", on: null },
      ] as const
    ).map((part) => partStatus(part, today)),
    ["Done · Nov 5", "Covered", "Skipped", "Open", "Done"],
  );
  assert.equal(
    proofRecordLabel({ source_kind: "signed_agreement", source_id: "example", occurred_on: "2026-11-04" }, today),
    "Signed ETL · Nov 4",
  );
});

test("a key-date note that repeats the date's name in other spacing or case is not shown again", () => {
  const note = (label: string, saved: string) =>
    criticalDateNote({
      kind: "critical_date",
      id: "date",
      phase: null,
      label,
      on: "2026-12-20",
      status: "open",
      at_risk: false,
      note: saved,
    });
  assert.equal(note("Option notice", " oPTION\t  notice "), null);
  assert.equal(note("Other", "\nkey   DATE "), null);
  assert.equal(note("Option notice", "  Send the  example notice by mail "), "Send the  example notice by mail");
});
