import assert from "node:assert/strict";
import test from "node:test";
import type { NextDealTimeline } from "../../shared/deals.ts";
import {
  type CommandCenterInput,
  dealCommandCenter,
  draftEmailPrompt,
  relativeDays,
} from "../src/ui/deal-command-center-model.ts";
import { chartRow, type Plan, plainText } from "../src/ui/deal-plan-model.ts";

const today = "2026-12-07";
const proposal = "Proposal 3f2b9c1e-0d4a-4b7e-9a51-2c6d8e7f0a12";

const plan: Plan = {
  phases: [
    { phase: "research", from_on: "2026-10-20", to_on: "2026-11-06", expected_from_on: null, expected_to_on: null },
    {
      phase: "site_selection",
      from_on: "2026-11-06",
      to_on: "2026-11-24",
      expected_from_on: null,
      expected_to_on: null,
    },
    { phase: "negotiation", from_on: "2026-11-24", to_on: null, expected_from_on: null, expected_to_on: "2026-12-20" },
    { phase: "legal", from_on: null, to_on: null, expected_from_on: "2026-12-21", expected_to_on: "2027-01-30" },
  ],
  rows: [
    {
      kind: "todo",
      id: "requirements",
      phase: "research",
      label: "Demo requirements call",
      typical_days: 3,
      state: "finished",
      from_on: "2026-10-20",
      to_on: "2026-10-28",
    },
    {
      kind: "todo",
      id: "plan_tour_route",
      phase: "site_selection",
      label: "Demo tour route",
      typical_days: 2,
      state: "not_recorded",
      settlement: {
        todo_key: "plan_tour_route",
        state: "proved_on_day",
        source: { source_kind: "tour_plan", source_id: "tour-demo", occurred_on: "2026-11-14" },
        corroborating: [],
      },
    },
    {
      kind: "todo",
      id: "sale_leaseback",
      phase: "site_selection",
      label: "Demo sale-leaseback check",
      typical_days: 2,
      state: "skipped",
      skip_reason: "Lease, not purchase",
    },
    {
      kind: "todo",
      id: "rfp",
      phase: "negotiation",
      label: "Demo request for proposal",
      typical_days: 4,
      state: "finished",
      from_on: "2026-11-24",
      to_on: "2026-11-27",
    },
    {
      kind: "todo",
      id: "loi_submission",
      phase: "negotiation",
      label: "Demo LOI submission",
      typical_days: 5,
      state: "current",
      from_on: "2026-11-28",
      expected_to_on: "2026-12-09",
      day: 10,
    },
    {
      kind: "todo",
      id: "client_signoff",
      phase: "negotiation",
      label: "Demo client sign-off",
      typical_days: 3,
      state: "expected",
      expected_from_on: "2026-12-09",
      expected_to_on: "2026-12-15",
    },
    {
      kind: "todo",
      id: "lender_letter",
      phase: "negotiation",
      label: "Demo lender letter",
      typical_days: 3,
      state: "expected",
      expected_from_on: "2026-12-15",
      expected_to_on: "2026-12-18",
    },
    {
      kind: "todo",
      id: "business_terms",
      phase: "negotiation",
      label: "Demo business terms",
      typical_days: 3,
      state: "undated",
    },
    {
      kind: "todo",
      id: "sublease",
      phase: "negotiation",
      label: "Demo sublease review",
      typical_days: 2,
      state: "not_recorded",
      settlement: { todo_key: "sublease", state: "partner_skipped", by: "joe", skip_reason: null },
    },
    {
      kind: "step",
      id: "step:step-demo",
      phase: "negotiation",
      owner: "joe",
      from_on: "2026-12-01",
      to_on: "2026-12-09",
      state: "open",
      done_on: null,
    },
    {
      kind: "todo",
      id: "lease_draft",
      phase: "legal",
      label: "Demo lease draft",
      typical_days: 10,
      state: "expected",
      expected_from_on: "2026-12-21",
      expected_to_on: "2027-01-02",
    },
    {
      kind: "critical_date",
      id: "date-far",
      phase: null,
      label: "Demo lease expiration",
      on: "2030-06-30",
      status: "open",
      at_risk: false,
    },
    {
      kind: "critical_date",
      id: "date-near",
      phase: "negotiation",
      label: "Demo counter due",
      on: "2026-12-10",
      status: "open",
      at_risk: false,
    },
    {
      kind: "critical_date",
      id: "date-done",
      phase: "research",
      label: "Demo cleared date",
      on: "2026-11-01",
      status: "cleared",
      at_risk: false,
    },
  ],
  arrows: [],
  expected_signing_on: "2027-01-30",
  stale: null,
};

const input = (over: Partial<CommandCenterInput> = {}): CommandCenterInput => ({
  today,
  deal: {
    id: "deal-demo",
    name: "Demo Dental Relocation",
    client_name: "Demo Dental Group",
    client_id: "client-demo",
    phase: "negotiation",
  },
  plan,
  next_actions: [
    {
      id: "step-demo",
      display_title: `Review the landlord counter on ${proposal}`,
      display_instruction: "Call the landlord's broker and hold the rate.",
    },
  ],
  ...over,
});

test("phase track marks done, active and upcoming phases from the deal's phase", () => {
  const view = dealCommandCenter(input());
  assert.deepEqual(
    view.phases.map(({ key, state }) => `${key}:${state}`),
    [
      "research:done",
      "site_selection:done",
      "negotiation:active",
      "legal:upcoming",
      "due_diligence:upcoming",
      "closing:upcoming",
    ],
  );
  assert.equal(view.currentPhase, "negotiation");
  assert.equal(view.phases[0]?.meta, "Done Nov 6");
  assert.equal(view.phases[2]?.meta, "Day 14 · 1 of 5 done");
  assert.equal(view.phases[3]?.meta, "Est. Dec 21");
  assert.equal(view.phases[4]?.meta, "");
  assert.equal(view.phases[3]?.startsAfter, "Negotiating");
});

test("won deals and closes without a recorded outcome retain the completed track", () => {
  for (const outcome of [{ outcome: "won" }, { outcome: null }, {}] as const) {
    const view = dealCommandCenter(input({ deal: { ...input().deal, phase: "closed", ...outcome } }));
    assert.ok(view.phases.every((phase) => phase.state === "done"));
    assert.equal(view.openPhase, "closing");
  }
});

test("a lost deal's track keeps recorded progress without completing unfinished phases", () => {
  const lostPlan: Plan = {
    ...plan,
    phases: [
      ...plan.phases.filter(({ phase }) => phase !== "negotiation"),
      { phase: "negotiation", from_on: "2026-11-24", to_on: today, expected_from_on: null, expected_to_on: null },
      { phase: "closed", from_on: today, to_on: null, expected_from_on: null, expected_to_on: null },
    ],
  };
  const view = dealCommandCenter(
    input({ deal: { ...input().deal, phase: "closed", outcome: "lost" }, plan: lostPlan }),
  );
  const [research, , negotiation, legal, diligence, closing] = view.phases;
  assert.equal(research?.meta, "Done Nov 6");
  assert.equal(negotiation?.meta, "1 of 5 done");
  assert.deepEqual(
    negotiation?.done.map((step) => step.proof),
    ["Done Nov 27"],
  );
  assert.ok(negotiation?.open.some((step) => step.target?.id === "step-demo" && !step.dueSoon));
  assert.ok([negotiation, legal, diligence, closing].every((phase) => phase?.state === "ended"));
  assert.ok(view.phases.every((phase) => !phase.active && !phase.startsAfter));
});

test("a pending deal opens on the active Prospects phase before Research", () => {
  const pending = dealCommandCenter(input({ deal: { ...input().deal, phase: "pending" } }));
  assert.equal(pending.currentPhase, "pending");
  assert.equal(pending.openPhase, "pending");
  assert.equal(pending.phases[0]?.name, "Prospects");
  assert.equal(pending.phases[0]?.state, "active");
  assert.ok(pending.phases.slice(1).every((phase) => phase.state === "upcoming" && phase.active === null));
});

test("the active phase leads with the open next step and its real owner, due date and next move", () => {
  const negotiation = dealCommandCenter(input()).phases[2];
  assert.ok(negotiation);
  assert.deepEqual(negotiation.active, {
    id: "step-demo",
    title: "Review the landlord counter on",
    target: { kind: "step", id: "step-demo" },
    owner: "Joe",
    due: "due Dec 9",
    dueSoon: true,
    overdue: false,
    repeat: null,
    proof: null,
    nextMove: "Call the landlord's broker and hold the rate.",
    skipReason: null,
  });
  assert.deepEqual(
    negotiation.upcoming.map((step) => `${step.title} | ${step.due}`),
    ["Demo LOI submission | est. Dec 9", "Demo client sign-off | est. Dec 15"],
  );
  assert.equal(negotiation.more, 2);
  assert.deepEqual(
    negotiation.done.map((step) => `${step.title} | ${step.proof}`),
    ["Demo request for proposal | Done Nov 27"],
  );
  // The Engine's `step:<id>` plan row and its `<id>` next action are one step, shown once.
  const titles = [negotiation.active, ...negotiation.upcoming].map((step) => step?.title);
  assert.equal(titles.filter((title) => title === "Review the landlord counter on").length, 1);
});

test("a Home link to a step past the first rows keeps that step on screen and opens its phase", () => {
  const view = dealCommandCenter(
    input({ deal: { ...input().deal, phase: "site_selection" }, focus_step: "business_terms" }),
  );
  assert.equal(view.openPhase, "negotiation");
  const negotiation = view.phases[2];
  assert.deepEqual(
    negotiation?.upcoming.map((step) => step.id),
    ["loi_submission", "business_terms"],
  );
  assert.equal(negotiation?.more, 3);
  assert.equal(dealCommandCenter(input()).openPhase, "negotiation");
});

test("without a next step the current workflow step leads, with no invented next move", () => {
  const negotiation = dealCommandCenter(
    input({ plan: { ...plan, rows: plan.rows.filter((row) => row.kind !== "step") }, next_actions: [] }),
  ).phases[2];
  assert.equal(negotiation?.active?.title, "Demo LOI submission");
  assert.deepEqual(negotiation?.active?.target, { kind: "todo", id: "loi_submission" });
  assert.equal(negotiation?.active?.nextMove, null);
  assert.equal(negotiation?.active?.owner, null);
});

test("a checked or proved milestone includes open preparation but leaves a skip and a conflict visible", () => {
  const preparation = {
    kind: "todo",
    id: "offer_strategy",
    phase: "negotiation",
    label: "Demo offer strategy",
    typical_days: 1,
    state: "current",
    from_on: "2026-12-05",
    expected_to_on: today,
    day: 3,
    settlement: { state: "open", todo_key: "offer_strategy" },
  } as const;
  const milestone = {
    kind: "todo",
    id: "loi_submission",
    phase: "negotiation",
    label: "Demo LOI submission",
    typical_days: 5,
    state: "finished",
    from_on: null,
    to_on: null,
  } as const;
  type Settlement = NonNullable<Extract<Plan["rows"][number], { kind: "todo" }>["settlement"]>;
  const settlements: Settlement[] = [
    { state: "partner_checked", todo_key: milestone.id, by: "joe" },
    {
      state: "proved_day_unknown",
      todo_key: milestone.id,
      source: { source_kind: "offer_round", source_id: "example-offer", occurred_on: null },
      corroborating: [],
    },
  ];
  const todoOutsideNegotiation = plan.rows[0];
  assert.ok(todoOutsideNegotiation);
  for (const settlement of settlements) {
    const view = dealCommandCenter(
      input({
        next_actions: [],
        plan: {
          ...plan,
          rows: [
            preparation,
            todoOutsideNegotiation,
            {
              ...preparation,
              id: "site_prep",
              label: "Demo site preparation",
              state: "skipped",
              skip_reason: "Example site already selected",
              settlement: { state: "partner_skipped", todo_key: "site_prep", by: "joe", skip_reason: null },
            },
            {
              ...preparation,
              id: "terms_prep",
              label: "Demo terms preparation",
              state: "expected",
              expected_from_on: null,
              settlement: { state: "conflict", todo_key: "terms_prep", sources: [] },
            },
            { ...milestone, settlement },
          ],
        },
      }),
    );
    const negotiation = view.phases[2];
    assert.equal(negotiation?.active?.id, "terms_prep");
    const included = negotiation?.done.find((step) => step.id === preparation.id);
    assert.equal(included?.proof, "Included with Demo LOI submission");
    assert.deepEqual(
      negotiation?.skipped.map((step) => step.skipReason),
      ["Example site already selected"],
    );
    assert.equal(negotiation?.meta, "Day 14 · 2 of 3 done");
    assert.doesNotMatch(view.askPrompt, /offer strategy/);
  }
});

test("a completed next action stays visible without counting toward to-do progress", () => {
  const view = dealCommandCenter(
    input({
      plan: {
        ...plan,
        rows: [
          ...plan.rows,
          {
            kind: "step",
            id: "step:action-done",
            phase: "negotiation",
            label: "Demo partner call",
            owner: "joe",
            state: "done",
            from_on: "2026-12-01",
            to_on: null,
            done_on: "2026-12-06",
          },
        ],
      },
    }),
  );
  const negotiation = view.phases[2];
  assert.equal(negotiation?.meta, "Day 14 · 1 of 5 done");
  assert.ok(negotiation?.done.some((step) => step.id === "action-done"));
  assert.equal(negotiation?.doneLabel, "2 done (1 to-do, 1 step)");
  assert.equal(view.phases[0]?.doneLabel, "1 done");
  assert.deepEqual(negotiation?.active?.target, { kind: "step", id: "step-demo" });
});

test("an open step the plan does not chart still leads the current phase", () => {
  const view = dealCommandCenter(
    input({
      plan: null,
      next_actions: [
        { id: "step-open", description: "Demo call the landlord", owner: "dell", due_on: "2026-12-08", status: "open" },
        { id: "step-done", description: "Demo old step", status: "done" },
      ],
    }),
  );
  const negotiation = view.phases[2];
  assert.equal(negotiation?.active?.title, "Demo call the landlord");
  assert.deepEqual(negotiation?.active?.target, { kind: "step", id: "step-open" });
  assert.equal(negotiation?.active?.owner, "Dell");
  assert.equal(negotiation?.active?.due, "due Dec 8");
  assert.equal(negotiation?.meta, "In progress");
  assert.deepEqual(
    view.phases.flatMap((phase) => [phase.active, ...phase.upcoming, ...phase.done]).filter(Boolean).length,
    1,
  );
});

test("a prospect's open step leads Prospects and appears in Where we stand from another phase", () => {
  const base = input();
  const scenario = {
    ...base,
    deal: { ...base.deal, phase: "pending" },
    plan: null,
    next_actions: [{ id: "step-open", description: "Demo intro call", owner: "dell", status: "open" }],
  } satisfies CommandCenterInput;
  const view = dealCommandCenter(scenario);
  assert.equal(view.currentPhase, "pending");
  assert.equal(view.phases[0]?.state, "active");
  assert.deepEqual(view.phases[0]?.active?.target, { kind: "step", id: "step-open" });
  assert.equal(view.phases[0]?.active?.title, "Demo intro call");
  assert.deepEqual(view.phases[0]?.upcoming, []);
  assert.equal(view.stand.nextSteps, null);
  assert.deepEqual(dealCommandCenter(scenario, "site_selection").stand.nextSteps, [
    { title: "Demo intro call", who: "Dell", overdue: false, soon: false },
  ]);
});

test("a prospect's step appears in Prospects and Research retains its own to-do count", () => {
  const base = input();
  const todo = (id: string) => ({
    kind: "todo" as const,
    id,
    phase: "research" as const,
    label: `Demo ${id}`,
    typical_days: 3,
    state: "not_recorded" as const,
  });
  const view = dealCommandCenter({
    ...base,
    deal: { ...base.deal, phase: "pending" },
    plan: { ...plan, phases: [], rows: ["one", "two", "three", "four", "five", "six"].map(todo) },
    next_actions: [{ id: "step-open", description: "Demo intro call", owner: "dell", status: "open" }],
  });
  const [prospects, research] = view.phases;
  assert.equal(prospects?.openSteps, 1);
  assert.equal(prospects?.active?.title, "Demo intro call");
  assert.deepEqual(research?.todoProgress, { done: 0, total: 6 });
  assert.equal(research?.open.length, 6);
  assert.ok(view.phases.slice(1).every((phase) => phase.openSteps === 0));
});

test("a role recorded before its party was named leaves the contacts as they are", () => {
  const named = dealCommandCenter(input());
  const view = dealCommandCenter(
    input({ participants: [...(input().participants ?? []), { role: "market_agent", party_id: "party-unnamed" }] }),
  );
  assert.deepEqual(view.contacts, named.contacts);
});

test("a repeating step says how often it repeats", () => {
  const step = { id: "step-open", description: "Demo weekly check-in", status: "open" };
  const active = (cadence: string | null) =>
    dealCommandCenter(input({ plan: null, next_actions: [{ ...step, repeat_cadence: cadence }] })).phases[2]?.active;
  assert.equal(active("every_week")?.repeat, "Repeats · Every week");
  assert.equal(active(null)?.repeat, null);
});

test("a Home link to a finished step shows that step as completed", () => {
  const done = { id: "step-done", description: "Demo signed lease sent", owner: "joe", status: "done" };
  const view = dealCommandCenter(input({ next_actions: [done], focus_step: "step-done" }));
  assert.equal(view.completedStep?.title, "Demo signed lease sent");
  assert.equal(view.completedStep?.owner, "Joe");
  assert.equal(dealCommandCenter(input({ next_actions: [done] })).completedStep, null);
});

test("Park deal shows only where the deal can still be parked or revived", () => {
  assert.equal(dealCommandCenter(input()).canPark, true);
  assert.equal(dealCommandCenter(input({ can_park: false })).canPark, false);
});

test("Mark done shows only where the partner can save", () => {
  assert.equal(dealCommandCenter(input()).canSave, true);
  assert.equal(dealCommandCenter(input({ can_save: false })).canSave, false);
});

/** Each attention row as its tone, whose move it is and its words. */
const attention = ({ stand }: ReturnType<typeof dealCommandCenter>) =>
  stand.attention.map(({ tone, who, text }) => [tone, who && `${who.relation} ${who.name}`, text]);

test("skipped template steps fold out with their reason and proved steps show their proof", () => {
  const view = dealCommandCenter(input());
  assert.deepEqual(
    view.phases[1]?.skipped.map((step) => `${step.title} | ${step.skipReason}`),
    ["Demo sale-leaseback check | Lease, not purchase"],
  );
  assert.deepEqual(
    view.phases[2]?.skipped.map((step) => step.skipReason),
    ["Not needed on this deal"],
  );
  assert.deepEqual(
    view.phases[1]?.done.map((step) => step.proof),
    ["Tour route · Nov 14"],
  );
  assert.deepEqual(view.phases[1]?.todoProgress, { done: 1, total: 1 });
});

test("placed workflow to-dos keep their cards and show a clean summary or the newest evidence", () => {
  const evidence = (detail: string, occurred_on: string | null) => ({
    source_kind: "call_report",
    source_id: detail,
    occurred_on,
    detail,
  });
  const items = [
    { id: "requirements", position: 0, result_summary: "  Needs four\n  operatories " },
    {
      id: "loi_submission",
      position: 1,
      result_summary: " ",
      evidence_items: [
        evidence("Undated layout", null),
        evidence("Earlier layout", "2026-11-12"),
        evidence("Reviewed the revised layout", "2026-11-14"),
      ],
    },
    { id: "client_signoff", position: 2, result_summary: `Approve ${proposal} today` },
    { id: "plan_tour_route", result_summary: "Only for a placed to-do" },
    { id: "sale_leaseback", position: 3, evidence_ref: "Legacy attestation" },
  ];
  const checklist = { workflow: { state: "current" }, phases: [{ items }] };
  const view = dealCommandCenter(
    input({
      checklist,
      next_actions: [],
      plan: { ...plan, rows: plan.rows.filter((row) => row.kind !== "step") },
    }),
  );
  const finished = view.phases[0]?.done[0];
  assert.equal(finished?.card, "requirements");
  assert.equal(finished?.target, null);
  assert.equal(finished?.result, "Needs four operatories");
  const active = view.phases[2]?.active;
  assert.equal(active?.card, "loi_submission");
  assert.deepEqual(active?.target, { kind: "todo", id: "loi_submission" });
  assert.equal(active?.result, "Reviewed the revised layout");
  assert.equal(view.phases[2]?.upcoming[0]?.result, "Approve today");
  assert.equal(view.phases[1]?.done[0]?.card, undefined);
  assert.equal(view.phases[1]?.skipped[0]?.card, "sale_leaseback");
  assert.equal(view.phases[1]?.skipped[0]?.result, undefined);

  const pending = dealCommandCenter(input({ checklist: { ...checklist, workflow: { state: "approval_pending" } } }));
  assert.equal(pending.phases[0]?.done[0]?.card, undefined);
  assert.equal(pending.phases[0]?.done[0]?.result, undefined);
});

test("where we stand lists the partners' open steps in short lines, never internal ids or the phase", () => {
  const view = dealCommandCenter(input());
  assert.equal(view.stand.nextSteps, null);
  const fromResearch = dealCommandCenter(input(), "research").stand.nextSteps;
  assert.deepEqual(fromResearch, [
    { title: "Review the landlord counter on", who: "Joe · due Dec 9", overdue: false, soon: true },
  ]);
  assert.doesNotMatch(JSON.stringify(fromResearch), /Proposal|[0-9a-f]{8}-|phase|Negotiating/i);
  assert.equal(view.stand.lastNote, null);
  assert.equal(view.stand.context, null);
  assert.deepEqual(view.stand.attention, []);
  const quiet = dealCommandCenter(input({ plan: null, next_actions: [] }));
  assert.deepEqual(quiet.stand.nextSteps, []);
  const workflow = input({ next_actions: [], plan: { ...plan, rows: plan.rows.filter((row) => row.kind !== "step") } });
  assert.equal(dealCommandCenter(workflow).stand.nextSteps, null);
  assert.deepEqual(dealCommandCenter(workflow, "research").stand.nextSteps, [
    { title: "Demo LOI submission", who: "est. Dec 9", overdue: false, soon: true },
  ]);
});

test("Where we stand lists open partner steps outside the selected Playbook", () => {
  const scenario = input({
    plan: null,
    next_actions: Array.from({ length: 4 }, (_, index) => ({
      id: `step-${index}`,
      description: `Example follow-up ${index + 1}`,
      due_on: index === 3 ? "2026-12-02" : "2026-12-08",
      status: "open",
    })),
  });
  const view = dealCommandCenter(scenario);
  assert.deepEqual(view.stand.nextSteps, [
    { title: "Example follow-up 4", who: "due Dec 2", overdue: true, soon: false },
  ]);
  assert.equal(dealCommandCenter(scenario, "research").stand.nextSteps?.[0]?.title, "Example follow-up 1");
});

test("Last note follows the Engine brief and falls back to the thread on older reads", () => {
  const briefed = (fields: object) =>
    dealCommandCenter(
      input({
        deal_summary: { waiting_on: null, open_issues: [], updated_at: "2026-12-06T15:00:00Z", ...fields },
        thread: [{ text: "Client wants street signage.", created_at: "2026-12-04T16:00:00Z" }],
      }),
    ).stand;
  assert.equal(
    briefed({ last_note: "The deal is in the Negotiating phase with 2 open next steps. Lunch planned for Dec 12." })
      .lastNote,
    "Lunch planned for Dec 12",
  );
  assert.equal(briefed({ last_note: null }).lastNote, null);
  assert.equal(briefed({ last_note: " " }).lastNote, null);
  assert.equal(briefed({}).lastNote, "Client wants street signage · Dec 4");
  assert.equal(briefed({ context_line: "  " }).context, null);
  assert.equal(briefed({ context_line: "Client wants to open by March." }).context, "Client wants to open by March");
  const long = briefed({
    last_note: `Landlord agreed to hold the rent. ${"They also asked for a longer term and more build-out money. ".repeat(3)}`,
  }).lastNote;
  assert.equal(long, "Landlord agreed to hold the rent", "a long note keeps its first sentence");
});

test("ball in court names the routed item and preserves its exact target", () => {
  const view = dealCommandCenter(
    input({
      deal_summary: {
        ...brief,
        waiting_on: { name: "Dell", role: "partner", reason: "Proposal to review" },
        open_issues: [],
      },
      proposal_ball_holders: [
        { display_name: "Dell", proposal_id: "proposal-dell" },
        { display_name: "Joe", proposal_id: "proposal-joe" },
        { display_name: "Dell" },
      ],
      proposal_titles: { "proposal-dell": "Check the signage", "proposal-joe": "Read the counter" },
      unanswered_email: { activity_id: "source-email", happened_at: "2026-12-03T15:00:00Z", draft_id: "draft" },
    }),
  );
  assert.deepEqual(attention(view), [
    ["court", "Ball with Dell", "Check the signage"],
    ["court", "Ball with Joe", "Read the counter"],
  ]);
  assert.deepEqual(
    view.stand.attention.map((item) => item.action),
    [
      { kind: "proposal", id: "proposal-dell" },
      { kind: "proposal", id: "proposal-joe" },
    ],
  );
  assert.deepEqual(view.stand.unanswered, {
    days: 4,
    activityId: "source-email",
    draftId: "draft",
    from: null,
    subject: null,
    summary: null,
  });
});

test("ball in court shows one row for the same person and item routed more than once", () => {
  const { stand } = dealCommandCenter(
    input({
      proposal_ball_holders: ["a", "b", "c", "d"].map((key) => ({
        display_name: key === "d" ? "Dell" : key === "c" ? "joe" : "Joe",
        proposal_id: `proposal-${key}`,
      })),
      proposal_titles: Object.fromEntries(
        ["a", "b", "c", "d"].map((key) => [`proposal-${key}`, "Follow-up — Demo clinic"]),
      ),
    }),
  );
  assert.deepEqual(
    stand.attention.map(({ who, action }) => [who?.name, action]),
    [
      ["Joe", { kind: "proposal", id: "proposal-a" }],
      ["Dell", { kind: "proposal", id: "proposal-d" }],
    ],
  );
});

test("one proposal named by an issue, its holder and its suggestion is one attention row", () => {
  const view = dealCommandCenter(
    input({
      deal_summary: {
        ...brief,
        waiting_on: { name: "Joe", role: "", reason: "Proposal to review" },
        open_issues: ["Email unanswered · 2d", "Check the signage", "Parking ratio", "Site plan was due Dec 1"],
      },
      suggestions: [
        { id: "proposal-a", title: "Read the counter" },
        { id: "proposal-b", title: "Check the signage" },
        { id: "proposal-c", title: "Order the survey" },
      ],
      proposal_ball_holders: [
        { display_name: "Joe", proposal_id: "proposal-a" },
        { display_name: "Joe", proposal_id: "proposal-b" },
      ],
      proposal_titles: { "proposal-a": "Read the landlord's counter in full", "proposal-b": "Check every sign" },
    }),
  );
  assert.deepEqual(attention(view), [
    ["overdue", null, "Site plan was due Dec 1"],
    ["issue", "Ball with Joe", "Check the signage"],
    ["issue", null, "Parking ratio"],
    ["court", "Ball with Joe", "Read the counter"],
    ["suggested", null, "Order the survey"],
  ]);
});

test("suggestions headed alike, or only with the deal's name, show what each one asks", () => {
  const followUp = `Follow-up — ${input().deal.name}`;
  const view = (headings: string[]) =>
    attention(
      dealCommandCenter(
        input({
          suggestions: headings.map((title, n) => ({ id: `proposal-${n}`, title })),
          proposal_titles: { "proposal-0": "Ask about the sample tour", "proposal-1": "Ask about the sample rent" },
        }),
      ),
    ).map(([, , text]) => text);
  assert.deepEqual(view([followUp]), ["Ask about the sample tour"]);
  assert.deepEqual(view(["Email the broker", "Email the broker"]), [
    "Ask about the sample tour",
    "Ask about the sample rent",
  ]);
  assert.deepEqual(view(["Email the broker", "Call the broker"]), ["Email the broker", "Call the broker"]);
});

test("an unanswered email leaves its callout for the end of the attention list after 30 days", () => {
  const view = (happened_at: string) =>
    dealCommandCenter(
      input({
        unanswered_email: { activity_id: "old-email", happened_at, draft_id: null },
        suggestions: [{ id: "proposal-a", title: "Read the counter" }],
      }),
    );
  const recent = view("2026-11-07T18:00:00Z");
  assert.equal(recent.stand.unanswered?.days, 30);
  assert.equal(recent.stand.attention.length, 1);
  const old = view("2026-11-06T18:00:00Z");
  assert.equal(old.stand.unanswered, null);
  assert.deepEqual(old.stand.attention.at(-1), {
    tone: "reply",
    who: null,
    text: "Needs a reply · 31d",
    action: { kind: "reply", activityId: "old-email", draftId: null },
  });
});

test("Needs a reply names who wrote the unanswered email and what they asked", () => {
  const mail = (sender_name: string | null) => ({
    kind: "email" as const,
    activity_id: "ask-email",
    happened_at: "2026-11-11T15:00:00Z",
    sender: "broker@example.test",
    sender_name,
    subject: "Re: Example suite TI question",
    summary: `Example Broker asks whether the TI allowance covers the second exam room. ${proposal}`,
  });
  const unanswered = (sender_name: string | null) =>
    dealCommandCenter(
      input({
        unanswered_email: { activity_id: "ask-email", happened_at: "2026-11-11T15:00:00Z", draft_id: null },
        correspondence: [
          { ...mail("Someone Else"), activity_id: "other-email", subject: "Example other thread" },
          mail(sender_name),
        ],
      }),
    ).stand.unanswered;
  assert.deepEqual(unanswered("Example Broker"), {
    days: 26,
    activityId: "ask-email",
    draftId: null,
    from: "Example Broker",
    subject: "Re: Example suite TI question",
    summary: "Example Broker asks whether the TI allowance covers the second exam room.",
  });
  assert.equal(unanswered(null)?.from, "broker@example.test");
});

test("critical dates mark due-soon, and a passed date reads as passed with no alarm", () => {
  assert.deepEqual(dealCommandCenter(input()).stand.dates, [
    { id: "date-near", label: "Demo counter due", when: "Dec 10", relative: "In 3 days", urgency: "soon", note: null },
    {
      id: "date-far",
      label: "Demo lease expiration",
      when: "Jun 30, 2030",
      relative: "In 43 months",
      urgency: null,
      note: null,
    },
  ]);
  for (const [today, relative, urgency] of [
    ["2026-12-11", "1 day ago", null],
    ["2026-12-10", "Today", "soon"],
    ["2026-12-03", "In 7 days", "soon"],
    ["2026-12-02", "In 8 days", null],
  ] as const) {
    const date = dealCommandCenter(input({ today })).stand.dates[0];
    assert.deepEqual({ relative: date?.relative, urgency: date?.urgency }, { relative, urgency });
  }
});

test("Overview and Plan call an Other critical date Key date and keep its review status", () => {
  const rows = [
    {
      kind: "critical_date",
      id: "key",
      phase: null,
      label: "Other",
      on: today,
      status: "open",
      review_reason: "conflict",
      at_risk: false,
    },
  ] satisfies Plan["rows"];
  assert.equal(dealCommandCenter(input({ plan: { ...plan, rows } })).stand.dates[0]?.label, "Key date · Review");
  const [date] = rows;
  assert.ok(date);
  assert.partialDeepStrictEqual(chartRow(date, "negotiation", today, new Map(), new Set()), {
    name: "Key date",
    detail: "Review",
  });
});

test("Overview shows a critical date's saved note trimmed, never one that repeats the date's name", () => {
  const noteShown = (label: string, note?: string) => {
    const row = {
      kind: "critical_date",
      id: "date",
      phase: null,
      label,
      on: "2026-12-20",
      status: "open",
      at_risk: false,
      ...(note !== undefined && { note }),
    } satisfies Plan["rows"][number];
    const [date] = dealCommandCenter(input({ plan: { ...plan, rows: [row] } })).stand.dates;
    return date && [date.label, date.note];
  };
  assert.deepEqual(noteShown("Other", "  Send the example notice by certified mail  "), [
    "Key date",
    "Send the example notice by certified mail",
  ]);
  assert.deepEqual(noteShown("Other", " key date "), ["Key date", null]);
  assert.deepEqual(noteShown("Demo option notice", "Demo option notice"), ["Demo option notice", null]);
  assert.deepEqual(noteShown("Demo rent start", "   "), ["Demo rent start", null]);
  assert.deepEqual(noteShown("Demo lease end"), ["Demo lease end", null]);
});

test("relative days read naturally", () => {
  assert.deepEqual([0, 1, -1, -4, 12, 200].map(relativeDays), [
    "Today",
    "Tomorrow",
    "1 day ago",
    "4 days ago",
    "In 12 days",
    "In 7 months",
  ]);
});

test("property cards rank accepted and active offers first and show every property", () => {
  const view = dealCommandCenter(
    input({
      properties: [
        { id: "p1", name: "Suite 200", address: "100 Example Way" },
        { id: "p2", name: null, address: "200 Sample Ave" },
        { id: "p3", name: "Suite 310", address: "300 Demo Blvd" },
        { id: "p4", name: "Suite 400", address: "400 Demo Blvd" },
      ],
      offers: [
        {
          id: "o1",
          property_id: "p3",
          round: 1,
          status: "rejected",
          offered_at: null,
          rent_per_sf_yr: 29.5,
          term_months: 120,
          ti_per_sf: 35,
          free_rent_months: 0,
        },
        {
          id: "o2",
          property_id: "p1",
          round: 1,
          status: "superseded",
          offered_at: null,
          rent_per_sf_yr: 35,
          term_months: 120,
          ti_per_sf: 50,
          free_rent_months: 2,
        },
        {
          id: "o3",
          property_id: "p1",
          round: 2,
          status: "open",
          offered_at: null,
          rent_per_sf_yr: 34,
          term_months: 18,
          ti_per_sf: null,
          free_rent_months: null,
        },
      ],
    }),
  );
  assert.deepEqual(
    view.properties.cards.map((card) => `${card.name} | ${card.tag.kind} | ${card.tag.text} | ${card.rent}`),
    [
      "Suite 200 | active | Round 2 · open | $34.00",
      "200 Sample Ave | listed | No offer yet | null",
      "Suite 400 | listed | No offer yet | null",
      "Suite 310 | passed | Round 1 · rejected | $29.50",
    ],
  );
  assert.deepEqual(view.properties.cards[0]?.terms, [["Term", "18 mo"]]);
  assert.equal(view.properties.cards[0]?.place, "100 Example Way");
  assert.equal(view.properties.cards[1]?.place, null);
  assert.equal(view.properties.summary, "4 properties · 1 active offer");
  assert.equal(view.properties.canCompare, true);
  assert.equal(view.askDoc[0]?.label, "Compare LOIs");
});

test("within an offer state the Engine's property order stands", () => {
  const view = dealCommandCenter(
    input({
      properties: [
        { id: "p4", name: "Suite 400", address: "400 Demo Blvd" },
        { id: "p2", name: null, address: "200 Sample Ave" },
        { id: "p1", name: "Suite 200", address: "100 Example Way" },
      ],
    }),
  );
  assert.deepEqual(
    view.properties.cards.map((card) => card.name),
    ["Suite 400", "200 Sample Ave", "Suite 200"],
  );
});

test("two offer rounds on one property can be compared", () => {
  const offer = {
    property_id: "p1",
    status: "countered" as const,
    offered_at: null,
    rent_per_sf_yr: 30,
    term_months: 120,
    ti_per_sf: null,
    free_rent_months: null,
  };
  const view = dealCommandCenter(
    input({
      properties: [{ id: "p1", name: "Suite 140", address: "140 Example Way" }],
      offers: [
        { ...offer, id: "o1", round: 1 },
        { ...offer, id: "o2", round: 2, status: "open" },
      ],
    }),
  );
  assert.equal(view.properties.cards.length, 1);
  assert.equal(view.properties.canCompare, true);
  assert.equal(view.askDoc[0]?.label, "Compare LOIs");
});

test("a toured property says when it was toured", () => {
  const view = dealCommandCenter(
    input({
      properties: [
        {
          id: "p1",
          name: "Suite 140",
          address: "140 Example Way",
          toured: true,
          toured_at: "2026-12-03T22:30:00.000Z",
        },
        { id: "p2", name: "Suite 220", address: "220 Example Way", toured: false, toured_at: null },
        { id: "p3", name: "Suite 330", address: "330 Example Way" },
      ],
    }),
  );
  assert.deepEqual(
    view.properties.cards.map((card) => card.toured),
    ["Toured Dec 3", null, null],
  );
});

test("Where we stand shows the deal's size, move-in and fee when the read has them", () => {
  const view = dealCommandCenter(
    input({
      vitals: {
        target_size_min_sf: 2400,
        target_size_max_sf: 3200,
        target_move_in_on: "2027-03-01",
        estimated_fee: 18250.4,
      },
    }),
  );
  assert.deepEqual(view.stand.vitals, [
    { label: "Target", value: "2,400–3,200 SF" },
    { label: "Move-in", value: "Mar 1, 2027" },
    { label: "Est. fee", value: "$18,250" },
  ]);
  const older = dealCommandCenter(input());
  assert.deepEqual(older.stand.vitals, []);
  const partial = dealCommandCenter(
    input({
      vitals: { target_size_min_sf: null, target_size_max_sf: 1800, target_move_in_on: null, estimated_fee: null },
    }),
  );
  assert.deepEqual(partial.stand.vitals, [{ label: "Target", value: "1,800 SF" }]);
});

test("offer terms format TI, whole-year terms and no free rent", () => {
  const [card] = dealCommandCenter(
    input({
      properties: [{ id: "p1", name: "Suite 140", address: "140 Example Way" }],
      offers: [
        {
          id: "o1",
          property_id: "p1",
          round: 1,
          status: "accepted",
          offered_at: null,
          rent_per_sf_yr: 31.75,
          term_months: 84,
          ti_per_sf: 45,
          free_rent_months: 0,
        },
      ],
    }),
  ).properties.cards;
  assert.deepEqual(card?.terms, [
    ["TI", "$45/SF"],
    ["Term", "7 yrs"],
    ["Free", "None"],
  ]);
  assert.equal(card?.tag.kind, "accepted");
});

test("no properties gives an empty list and a next-move Ask Doc chip", () => {
  const view = dealCommandCenter(input());
  assert.deepEqual(view.properties, { cards: [], summary: "", canCompare: false });
  assert.deepEqual(
    view.askDoc.map((chip) => chip.label),
    ["Next move", "Call prep", "Update portal"],
  );
});

test("contacts list the client first, skip partners and carry call and email when recorded", () => {
  const view = dealCommandCenter(
    input({
      participants: [
        {
          role: "landlord_rep",
          name: "Avery Example",
          party_id: "a1",
          phone: "+15555550178",
          email: "avery@example.com",
        },
        { role: "partner", name: "Joe", actor: "joe" },
        { role: "lender", name: "Sample Community Bank", party_id: "a2" },
        { role: "contractor", name: "Sample Builders", party_id: "a3" },
        { role: "architect", name: "Sample Architects", party_id: "a4" },
      ],
    }),
  );
  assert.deepEqual(
    view.contacts.map((contact) => `${contact.name} | ${contact.role} | ${contact.phone} | ${contact.email}`),
    [
      "Demo Dental Group | Client | null | null",
      "Avery Example | Landlord's broker | +15555550178 | avery@example.com",
      "Sample Community Bank | Lender | null | null",
      "Sample Builders | General contractor | null | null",
      "Sample Architects | Architect | null | null",
    ],
  );
});

test("each contact calls and emails its own party, and the client its own recorded channels", () => {
  const view = dealCommandCenter(
    input({
      client_phone: "+15555550100",
      client_email: "office@example.com",
      participants: [
        { role: "client_contact", name: "Sample Contact", party_id: "c1", phone: null, email: "first@example.com" },
        { role: "client_contact", name: "Sample Contact", party_id: "c2", phone: "+15555550111", email: null },
      ],
    }),
  );
  assert.deepEqual(
    view.contacts.map((contact) => `${contact.name} | ${contact.phone} | ${contact.email}`),
    [
      "Demo Dental Group | +15555550100 | office@example.com",
      "Sample Contact | null | first@example.com",
      "Sample Contact | +15555550111 | null",
    ],
  );
});

test("touchpoints backfill from older records when Where we stand shows a note", () => {
  const view = dealCommandCenter(
    input({
      correspondence: [
        {
          kind: "email",
          activity_id: "e1",
          happened_at: "2026-12-01T15:00:00Z",
          sender: "avery@example.com",
          sender_name: null,
          subject: "LOI round two",
          summary: null,
        },
        { kind: "meeting", activity_id: "m1", happened_at: "2026-11-20T15:00:00Z", title: null },
      ],
      thread: [{ text: "Client needs six operatories.", created_at: "2026-11-30T15:00:00Z" }],
      activities: [
        { summary: `Call with the landlord's broker about ${proposal}`, occurred_at: "2026-12-07T15:00:00Z" },
      ],
    }),
  );
  assert.deepEqual(view.touchpoints, [
    { kind: "activity", text: "Call with the landlord's broker about", source: "today" },
    { kind: "email", text: "LOI round two", source: "avery@example.com on Tuesday" },
    { kind: "meeting", text: "Meeting", source: "on Nov 20" },
  ]);
  assert.equal(view.stand.lastNote, "Client needs six operatories · Nov 30", "a newer activity or email is not a note");
});

test("email touchpoints lead with the topic and show known roles and Central days", () => {
  const view = dealCommandCenter(
    input({
      today: "2026-12-13",
      properties: [{ id: "example-site", name: null, address: "100 Example Avenue, Example City" }],
      participants: [{ name: "Avery Example", role: "contractor", email: "avery@example.test" }],
      activities: [
        {
          kind: "email",
          occurred_at: "2026-12-12T15:00:00Z",
          summary: "Email from Avery Example: Fwd: 100 Example Ave - Estimate filed",
        },
      ],
      correspondence: [
        {
          kind: "email",
          activity_id: "estimate",
          happened_at: "2026-12-11T03:30:00Z",
          subject: "Re: Fwd: 100 Example Ave - Revised TI estimate",
          sender: "AVERY@example.test",
          sender_name: "Avery Example",
        },
        {
          kind: "email",
          activity_id: "terms",
          happened_at: "2025-12-10T15:00:00Z",
          subject: "Earlier terms",
          sender_name: "Robin Example",
          summary: "The landlord accepted the terms",
        },
      ],
    }),
  );
  assert.deepEqual(view.touchpoints, [
    { kind: "email", text: "Estimate filed from General Contractor", source: "yesterday" },
    { kind: "email", text: "Revised TI estimate", source: "General Contractor on Thursday" },
    { kind: "email", text: "The landlord accepted the terms", source: "Robin Example on Dec 10, 2025" },
  ]);
  assert.equal(view.contacts.find(({ name }) => name === "Avery Example")?.name, "Avery Example");
});

test("Communication fills its three places after skipping the top note shown in Where we stand", () => {
  const note = { text: "Example revised terms arrived.", created_at: "2026-12-07T15:00:00Z" };
  const scenario = input({
    thread: [note],
    activities: Array.from({ length: 3 }, (_, index) => ({
      summary: `Example activity ${index + 1}`,
      occurred_at: `2026-12-0${6 - index}T15:00:00Z`,
    })),
  });
  const view = dealCommandCenter(scenario);
  assert.equal(view.stand.lastNote, "Example revised terms arrived · Dec 7");
  assert.deepEqual(
    view.touchpoints.map(({ text }) => text),
    ["Example activity 1", "Example activity 2", "Example activity 3"],
  );
  const recorded = dealCommandCenter({
    ...scenario,
    deal_summary: {
      waiting_on: null,
      open_issues: [],
      last_note: "Example recorded summary",
      updated_at: note.created_at,
    },
  });
  assert.equal(recorded.touchpoints[0]?.text, note.text);
  const suppressed = dealCommandCenter({
    ...scenario,
    deal_summary: { waiting_on: null, open_issues: [], last_note: null, updated_at: note.created_at },
  });
  assert.equal(suppressed.touchpoints[0]?.text, note.text);
});

test("Last note stays empty when a deal only has other kinds of touchpoints", () => {
  const view = dealCommandCenter(
    input({
      correspondence: [
        { kind: "meeting", activity_id: "m2", happened_at: "2026-12-06T15:00:00Z", title: "Example walk" },
      ],
      activities: [{ summary: "Call with the client", occurred_at: "2026-12-07T15:00:00Z" }],
    }),
  );
  assert.equal(view.stand.lastNote, null);
});

test("an email in both correspondence and activity shows once, as the correspondence tells it", () => {
  const view = dealCommandCenter(
    input({
      correspondence: [
        {
          kind: "email",
          activity_id: "e1",
          happened_at: "2026-12-05T15:00:00Z",
          sender: null,
          sender_name: "Avery Example",
          subject: "Counter terms",
          summary: null,
        },
      ],
      thread: [{ text: "Client prefers Suite 140.", created_at: "2026-11-30T15:00:00Z" }],
      activities: [
        { id: "e1", summary: "Full email text the viewer may not see", occurred_at: "2026-12-05T15:00:00Z" },
        { id: "a2", summary: "Call with the client", occurred_at: "2026-12-02T15:00:00Z" },
        { id: "a2", summary: "Call with the client", occurred_at: "2026-12-02T15:00:00Z" },
      ],
    }),
  );
  assert.deepEqual(
    view.touchpoints.map((touch) => touch.text),
    ["Counter terms", "Call with the client"],
  );
});

test("plain text strips ids, tidies spacing and shortens long text", () => {
  assert.equal(plainText(`Approve ${proposal} today .`), "Approve today.");
  assert.equal(plainText("a".repeat(200), 10), `${"a".repeat(9)}…`);
  assert.equal(plainText(null), "");
});

test("the live client's Deal Detail keeps the client channels, vitals and tours in the Command Center", async () => {
  const { createLiveClient } = await import("../src/ui/js/" + "live-client.ts");
  const wire = {
    schema_version: "deal-timeline.v1",
    deal_id: "deal-demo",
    name: "Demo Dental Relocation",
    phase: "negotiation",
    client_phone: "+15555550100",
    client_email: "office@example.com",
    properties: [
      { id: "p1", name: "Suite 140", address: "140 Example Way", toured: true, toured_at: "2026-12-03T22:30:00.000Z" },
    ],
    vitals: {
      target_size_min_sf: 2400,
      target_size_max_sf: 3200,
      target_move_in_on: "2027-03-01",
      estimated_fee: 18250.4,
    },
    stand_summary: "The deal is in the Negotiating phase. The record shows 1 open offer.",
    email_follow_ups: [],
  } satisfies Partial<NextDealTimeline>;
  // The Engine's deal reads also carry the board's client name.
  const read = { ...wire, client_name: "Demo Dental Group" };
  const client = createLiveClient({
    fetchImpl: async (_path: string, init: { body: string }) => {
      const { id } = JSON.parse(init.body);
      return Response.json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(read) }] } });
    },
  });
  const detail = await client.getDeal("deal-demo");
  const view = dealCommandCenter({ ...detail, today, deal: { ...detail.deal, phase: "negotiation" } });
  assert.deepEqual(
    view.contacts.map((contact) => `${contact.name} | ${contact.phone} | ${contact.email}`),
    ["Demo Dental Group | +15555550100 | office@example.com"],
  );
  assert.deepEqual(view.stand.vitals, [
    { label: "Target", value: "2,400–3,200 SF" },
    { label: "Move-in", value: "Mar 1, 2027" },
    { label: "Est. fee", value: "$18,250" },
  ]);
  assert.deepEqual(
    view.properties.cards.map((card) => card.toured),
    ["Toured Dec 3"],
  );
});

const brief = {
  waiting_on: { role: "Landlord rep", name: "Sample Avery Agent", reason: "Revised build-out counter" },
  open_issues: ["Second free month", " ", "Parking ratio", "Signage rights", "Fourth issue"],
  updated_at: "2026-12-06T15:00:00Z",
  last_note: `Landlord holds the rate if the build-out drops. ${proposal}`,
  context_line: "Client wants to open by March.",
};

test("Where we stand takes the Engine brief's waiting party, every issue, its day and its short lines", () => {
  const view = dealCommandCenter(
    input({
      deal_summary: brief,
      proposal_ball_holders: [{ display_name: "sample avery agent" }, { display_name: "Example Landlord" }],
    }),
  );
  assert.equal(view.stand.lastNote, "Landlord holds the rate if the build-out drops");
  assert.equal(view.stand.context, "Client wants to open by March");
  assert.deepEqual(attention(view), [
    ["issue", null, "Second free month"],
    ["issue", null, "Parking ratio"],
    ["issue", null, "Signage rights"],
    ["issue", null, "Fourth issue"],
    ["court", "Waiting on Sample Avery Agent", "Revised build-out counter"],
  ]);
  assert.equal(view.stand.attention.at(-1)?.who?.role, "Landlord rep");
  assert.equal(view.stand.updated, "No new notes or events since Dec 6");
});

test("attention skips a step the page already lists and keeps distinct waiting reasons", () => {
  const title = "Demo review the counter";
  const waiting = (reason: string) => ({ ...brief, waiting_on: { name: "Joe", role: "", reason }, open_issues: [] });
  const scenario = input({
    plan: null,
    next_actions: [{ id: "next", display_title: title, owner: "joe", status: "open", due_on: "2026-12-09" }],
    deal_summary: waiting(title),
  });
  assert.deepEqual(attention(dealCommandCenter(scenario)), []);
  assert.deepEqual(attention(dealCommandCenter({ ...scenario, deal_summary: waiting("Demo review the lease") })), [
    ["court", "Waiting on Joe", "Demo review the lease"],
  ]);
  const warning = `${title} was due Dec 1`;
  const missed = { ...waiting(title), open_issues: [warning] };
  assert.deepEqual(attention(dealCommandCenter({ ...scenario, next_actions: [], deal_summary: missed })), [
    ["overdue", "Waiting on Joe", warning],
  ]);
});

test("a held proposal stays actionable when an overdue step has the same wording", () => {
  const title = "Proposal to review";
  const view = dealCommandCenter(
    input({
      plan: null,
      next_actions: [{ id: "next", display_title: title, owner: "joe", status: "open", due_on: "2026-12-01" }],
      proposal_ball_holders: [{ display_name: "Joe", proposal_id: "proposal-demo" }],
      deal_summary: { ...brief, open_issues: [], waiting_on: { name: "Joe", role: "", reason: title } },
    }),
  );
  assert.deepEqual(
    view.stand.attention.map((item) => item.action),
    [{ kind: "proposal", id: "proposal-demo" }],
  );
});

test("a waiting partner shows by first name alone and opens the step they hold", () => {
  for (const [name, role, reason, firstName] of [
    ["joe", "partner", "Review the counter", "Joe"],
    ["Dell Sample", "Partner", null, "Dell"],
  ] as const) {
    const { stand } = dealCommandCenter(
      input({
        deal_summary: { ...brief, open_issues: [], waiting_on: { name, role, reason } },
        proposal_ball_holders: [{ display_name: firstName }],
        next_actions: [
          ...Array.from({ length: 6 }, (_, n) => ({
            id: `step-${n}`,
            display_title: `Demo step ${n}`,
            status: "open",
          })),
          { id: "held", display_title: "Review the counter", status: "open" },
        ],
      }),
    );
    assert.deepEqual(stand.attention, [
      {
        tone: "court",
        who: { relation: "Waiting on", name: firstName, role: "" },
        text: reason ?? "",
        action: reason && { kind: "step", id: "held" },
      },
    ]);
  }
});

test("Where we stand drops a leading Next segment from context_line when Next steps already shows open steps", () => {
  const withOtherContext = dealCommandCenter(
    input({
      deal_summary: {
        ...brief,
        context_line: "Next: Review counter, due Dec 9 · 2 active offers",
      },
    }),
  );
  assert.equal(withOtherContext.stand.context, "2 active offers");

  const nextOnly = dealCommandCenter(
    input({
      deal_summary: {
        ...brief,
        context_line: "Next: Review counter, due Dec 9",
      },
    }),
  );
  assert.equal(nextOnly.stand.context, null);

  const noSteps = dealCommandCenter(
    input({
      plan: null,
      next_actions: [],
      deal_summary: {
        ...brief,
        context_line: "Next: Review counter, due Dec 9",
      },
    }),
  );
  assert.equal(noSteps.stand.context, "Next: Review counter, due Dec 9");
});

test("the brief may sit on the deal, and a bare holder has no item to open", () => {
  const nested = dealCommandCenter(
    input({ deal: { ...input().deal, deal_summary: { ...brief, waiting_on: null, open_issues: [] } } }),
  );
  assert.equal(nested.stand.lastNote, "Landlord holds the rate if the build-out drops");
  assert.deepEqual(nested.stand.attention, []);
  const none = dealCommandCenter(input({ proposal_ball_holders: [{ display_name: "Sample Avery Agent" }] }));
  assert.deepEqual(
    [none.stand.lastNote, none.stand.context, none.stand.attention, none.stand.updated],
    [null, null, [], null],
  );
});

test("the Ask Doc box suggests a question from where the deal stands", () => {
  const late = input({
    next_actions: [{ id: "step-demo", display_title: "Send the counter", status: "open" }],
    plan: { ...plan, rows: plan.rows.map((row) => (row.kind === "step" ? { ...row, to_on: "2026-12-01" } : row)) },
  });
  assert.equal(
    dealCommandCenter(late).askPrompt,
    '"Send the counter" is overdue. What is the fastest way to get it done?',
  );
  assert.equal(
    dealCommandCenter(input({ deal_summary: brief })).askPrompt,
    "How should I follow up with Sample Avery Agent?",
  );
  assert.equal(dealCommandCenter(input()).askPrompt, "What do I need to finish Review the landlord counter on?");
  assert.equal(
    dealCommandCenter(input({ plan: null, next_actions: [] })).askPrompt,
    "What should I do next on this deal?",
  );
});

test("Ask Doc never suggests following up with the partner viewing the deal", () => {
  const closed = { deal: { ...input().deal, phase: "closed", outcome: "won" as const }, plan: null, next_actions: [] };
  for (const [name, role] of [
    ["joe", "partner"],
    ["Joe Sample", "Partner"],
    ["Joe", ""],
  ] as const) {
    const deal_summary = { ...brief, waiting_on: { name, role, reason: "Send the counter" } };
    assert.equal(
      dealCommandCenter(input({ viewer: "joe", deal_summary })).askPrompt,
      "What do I need to finish Review the landlord counter on?",
    );
    assert.equal(
      dealCommandCenter(input({ ...closed, viewer: "Joe", deal_summary })).askPrompt,
      "What key lease terms or upcoming renewal dates should I keep on my radar?",
    );
  }
  const joeWaits = { ...brief, waiting_on: { name: "Joe", role: "", reason: "Send the counter" } };
  assert.equal(
    dealCommandCenter(input({ viewer: "dell", deal_summary: joeWaits })).askPrompt,
    "How should I follow up with Joe?",
  );
  const namesake = { ...brief, waiting_on: { name: "Joe Example", role: "Landlord rep", reason: null } };
  assert.equal(
    dealCommandCenter(input({ viewer: "joe", deal_summary: namesake })).askPrompt,
    "How should I follow up with Joe Example?",
  );
});

test("Draft email asks Doc about the step and its next move, and the rail email about the deal", () => {
  const view = dealCommandCenter(input());
  const step = view.phases[2]?.active;
  assert.ok(step);
  assert.equal(
    draftEmailPrompt(step),
    "Draft an email that moves this step forward: Review the landlord counter on. Next move: Call the landlord's broker and hold the rate.",
  );
  assert.equal(
    draftEmailPrompt({ ...step, title: "Send the counter?", nextMove: null }),
    "Draft an email that moves this step forward: Send the counter?",
  );
  assert.equal(draftEmailPrompt(null), "Draft an email for this deal.");
});

test("a step past its due day is overdue on an open deal, not today or on a closed deal", () => {
  const due = (due_on: string, phase: string | null = "negotiation") =>
    dealCommandCenter(
      input({
        deal: { ...input().deal, phase },
        plan: null,
        next_actions: [{ id: "late", description: "Send the demo LOI", status: "open", due_on }],
      }),
    ).phases[phase === "closed" ? 5 : 2];
  assert.partialDeepStrictEqual(due("2026-12-01")?.active, { due: "due Dec 1", overdue: true, dueSoon: true });
  assert.partialDeepStrictEqual(due(today)?.active, { overdue: false, dueSoon: true });
  assert.partialDeepStrictEqual(due("2026-12-01", "closed")?.upcoming[0], { overdue: false, dueSoon: false });
});

test("touchpoints count imported and system notes and leave the latest partner note to Where we stand", () => {
  const view = dealCommandCenter(
    input({
      correspondence: [
        {
          kind: "email",
          activity_id: "e1",
          happened_at: "2026-12-01T15:00:00Z",
          sender: null,
          sender_name: "Sample Avery Agent",
          subject: "LOI round two",
          summary: null,
        },
        { kind: "meeting", activity_id: "m1", happened_at: "2026-11-20T15:00:00Z", title: "Demo tour debrief" },
      ],
      thread: [
        { text: "Imported fragment from the old system.", created_at: "2026-12-06T15:00:00Z", origin: "ai_import" },
        { text: "Reminder generated.", created_at: "2026-12-05T15:00:00Z", origin: "system" },
        { text: "Client needs six operatories.", created_at: "2026-11-30T15:00:00Z", origin: "partner" },
      ],
    }),
  );
  assert.deepEqual(
    view.touchpoints.map((touch) => `${touch.kind}: ${touch.text}`),
    ["email: LOI round two", "meeting: Demo tour debrief"],
  );
  assert.equal(
    view.stand.lastNote,
    "Client needs six operatories · Nov 30",
    "imported and system notes never stand in",
  );
  assert.equal(view.hiddenNotes, 2);
  assert.equal(dealCommandCenter(input()).hiddenNotes, 0);
});

test("an open issue that names a missed date reads as overdue, like the step's Overdue tag", () => {
  const view = dealCommandCenter(
    input({
      deal_summary: {
        updated_at: "2026-12-06T15:00:00Z",
        last_note: null,
        context_line: null,
        waiting_on: null,
        open_issues: ["Counter on Building A is past due", "Rent proposal overdue", "Parking ratio"],
      },
    }),
  );
  assert.deepEqual(
    view.stand.attention.map((item) => item.tone),
    ["overdue", "overdue", "issue"],
  );
});

test("an overdue issue stays visible until the Playbook shows the matching overdue lead", () => {
  const openIssues = [
    "Counter on Building A is past due",
    "Rent proposal overdue",
    "Counter on Building B needs review",
  ];
  const scenario = input({
    plan: null,
    next_actions: [
      {
        id: "step-demo",
        display_title: "Send the COUNTER for building A",
        status: "open",
        due_on: "2026-12-04",
      },
    ],
    deal_summary: { ...brief, waiting_on: null, open_issues: openIssues },
  });
  assert.deepEqual(
    dealCommandCenter(scenario).stand.attention.map((item) => item.text),
    openIssues.slice(1),
  );
  assert.deepEqual(
    dealCommandCenter(scenario, "research").stand.attention.map((item) => item.text),
    openIssues,
  );
});

test("the Engine's missed-date issue is hidden wherever the page lists the step it names", () => {
  const title = "Review the example counter";
  const leadIssue = `${title} was due Dec 4`;
  const otherIssue = "Review the example lease was due Dec 3";
  const scenario = input({
    plan: null,
    next_actions: [{ id: "step-demo", display_title: title, status: "open", due_on: "2026-12-04" }],
    deal_summary: { ...brief, waiting_on: null, open_issues: [leadIssue, otherIssue] },
  });

  for (const phase of [undefined, "research"] as const)
    assert.deepEqual(attention(dealCommandCenter(scenario, phase)), [["overdue", null, otherIssue]]);
});

test("a general date or late-step alert gives way to the issue that names the date or step", () => {
  const title = "Review the example counter";
  const lateStep = `${title} was due Dec 4`;
  const shown = (open_issues: string[], next_actions: CommandCenterInput["next_actions"] = []) =>
    attention(
      dealCommandCenter(input({ plan: null, next_actions, deal_summary: { ...brief, waiting_on: null, open_issues } })),
    ).map(([, , text]) => text);

  assert.deepEqual(shown(["Date due within 7d", "Due diligence due Dec 9"]), ["Due diligence due Dec 9"]);
  assert.deepEqual(shown(["Date due within 7d", "Due diligence due Dec 14"]), ["Due diligence due Dec 14"]);
  assert.deepEqual(shown(["Late step", lateStep]), [lateStep]);
  const listed = [{ id: "step-demo", display_title: title, status: "open", due_on: "2026-12-04" }];
  assert.deepEqual(shown(["Late step", lateStep, "Parking ratio"], listed), ["Parking ratio"]);
});

test("a general alert stays when no issue names its date or step", () => {
  const shown = (...open_issues: string[]) =>
    attention(
      dealCommandCenter(
        input({ plan: null, next_actions: [], deal_summary: { ...brief, waiting_on: null, open_issues } }),
      ),
    ).map(([, , text]) => text);
  for (const issues of [
    ["Date due within 7d"],
    ["Date due within 7d", "Due diligence due Dec 15"],
    ["Date due within 7d", "Due diligence due Dec 6"],
    ["Late step", "Due diligence due Dec 9"],
    ["Invoice overdue", "Due diligence due Dec 9"],
  ])
    assert.deepEqual(shown(...issues).toSorted(), issues.toSorted());
  assert.deepEqual(shown("Site plan was due Dec 4", "Date due within 7d"), [
    "Site plan was due Dec 4",
    "Date due within 7d",
  ]);
});

test("closed won deals hide Compare LOIs and use post-close Ask Doc prompts and chips", () => {
  const twoOffers = [
    {
      id: "o1",
      property_id: "p1",
      round: 1,
      status: "countered" as const,
      offered_at: null,
      rent_per_sf_yr: 32,
      term_months: 120,
      ti_per_sf: 40,
      free_rent_months: 2,
    },
    {
      id: "o2",
      property_id: "p1",
      round: 2,
      status: "accepted" as const,
      offered_at: null,
      rent_per_sf_yr: 30,
      term_months: 120,
      ti_per_sf: 45,
      free_rent_months: 3,
    },
  ];
  const closedWon = dealCommandCenter(
    input({
      deal: { ...input().deal, phase: "closed", outcome: "won" },
      plan: null,
      next_actions: [],
      properties: [{ id: "p1", name: "Suite 140", address: "140 Example Way" }],
      offers: twoOffers,
    }),
  );
  assert.equal(closedWon.properties.canCompare, false);
  assert.equal(closedWon.askPrompt, "What key lease terms or upcoming renewal dates should I keep on my radar?");
  assert.deepEqual(
    closedWon.askDoc.map((chip) => chip.label),
    ["Lease terms", "Client check-in", "Deal recap"],
  );
  assert.ok(closedWon.askDoc.every((chip) => chip.skill === undefined));

  const closedNoOutcome = dealCommandCenter(
    input({
      deal: { ...input().deal, phase: "closed", outcome: null },
      plan: null,
      next_actions: [],
      offers: twoOffers,
    }),
  );
  assert.equal(closedNoOutcome.properties.canCompare, false);
  assert.equal(closedNoOutcome.askPrompt, "What key lease terms or upcoming renewal dates should I keep on my radar?");
  assert.deepEqual(
    closedNoOutcome.askDoc.map((chip) => chip.label),
    ["Lease terms", "Client check-in", "Deal recap"],
  );

  const closedWithWaiting = dealCommandCenter(
    input({
      deal: { ...input().deal, phase: "closed", outcome: "won" },
      plan: null,
      next_actions: [],
      offers: twoOffers,
      deal_summary: {
        ...brief,
        waiting_on: { name: "Sample Avery Agent", role: "Landlord rep", reason: "Signed copy" },
      },
    }),
  );
  assert.equal(closedWithWaiting.askPrompt, "How should I follow up with Sample Avery Agent?");

  const closedWithOpenStep = dealCommandCenter(
    input({
      deal: { ...input().deal, phase: "closed", outcome: "won" },
      plan: null,
      next_actions: [{ id: "post-1", display_title: "Send the signing document", status: "open" }],
      offers: twoOffers,
    }),
  );
  assert.equal(
    closedWithOpenStep.askPrompt,
    "What key lease terms or upcoming renewal dates should I keep on my radar?",
  );
});

test("lost deals hide Compare LOIs and use lost-deal Ask Doc prompts and chips", () => {
  const twoOffers = [
    {
      id: "o1",
      property_id: "p1",
      round: 1,
      status: "open" as const,
      offered_at: null,
      rent_per_sf_yr: 32,
      term_months: 120,
      ti_per_sf: 40,
      free_rent_months: 2,
    },
    {
      id: "o2",
      property_id: "p1",
      round: 2,
      status: "rejected" as const,
      offered_at: null,
      rent_per_sf_yr: 30,
      term_months: 120,
      ti_per_sf: 45,
      free_rent_months: 3,
    },
  ];
  const lost = dealCommandCenter(
    input({
      deal: { ...input().deal, phase: "closed", outcome: "lost" },
      offers: twoOffers,
      deal_summary: brief,
    }),
  );
  assert.equal(lost.properties.canCompare, false);
  assert.equal(lost.askPrompt, "What happened on this lost deal, and is there a reason to re-engage?");
  assert.deepEqual(
    lost.askDoc.map((chip) => chip.label),
    ["Loss recap", "Re-engage check", "Client check-in"],
  );
  assert.ok(lost.askDoc.every((chip) => chip.skill === undefined));
});

test("active deals past negotiation or with an accepted offer do not prompt to counter LOIs", () => {
  const openOffers = [
    {
      id: "o1",
      property_id: "p1",
      round: 1,
      status: "countered" as const,
      offered_at: null,
      rent_per_sf_yr: 32,
      term_months: 120,
      ti_per_sf: null,
      free_rent_months: null,
    },
    {
      id: "o2",
      property_id: "p1",
      round: 2,
      status: "open" as const,
      offered_at: null,
      rent_per_sf_yr: 30,
      term_months: 120,
      ti_per_sf: null,
      free_rent_months: null,
    },
  ] as const;
  const [firstOffer, secondOffer] = openOffers;
  const acceptedOffers = [firstOffer, { ...secondOffer, status: "accepted" as const }];

  const negotiationAccepted = dealCommandCenter(
    input({
      deal: { ...input().deal, phase: "negotiation" },
      plan: null,
      next_actions: [],
      offers: acceptedOffers,
    }),
  );
  assert.equal(negotiationAccepted.properties.canCompare, true);
  assert.equal(negotiationAccepted.askPrompt, "What should I do next on this deal?");

  for (const phase of ["legal", "due_diligence"] as const) {
    const view = dealCommandCenter(
      input({
        deal: { ...input().deal, phase },
        plan: null,
        next_actions: [],
        offers: openOffers,
      }),
    );
    assert.equal(view.properties.canCompare, true);
    assert.equal(view.askPrompt, "What should I do next on this deal?");
  }

  const closing = dealCommandCenter(
    input({
      deal: { ...input().deal, phase: "closing" },
      plan: null,
      next_actions: [],
      offers: openOffers,
    }),
  );
  assert.equal(closing.properties.canCompare, false);
  assert.equal(closing.askDoc[0]?.label, "Next move");
  assert.equal(closing.askPrompt, "What should I do next on this deal?");
});

test("lost deals show no critical dates and closed won deals keep only upcoming post-close lease dates", () => {
  const mixedDates: Plan = {
    ...plan,
    rows: [
      {
        kind: "critical_date",
        id: "d-loi",
        phase: "negotiation",
        label: "LOI expiry",
        on: "2026-12-20",
        status: "open",
        at_risk: false,
      },
      {
        kind: "critical_date",
        id: "d-commence",
        phase: "closing",
        label: "Lease commencement",
        on: "2027-01-01",
        status: "open",
        at_risk: false,
      },
      {
        kind: "critical_date",
        id: "d-rent",
        phase: "closing",
        label: "Rent start",
        on: "2027-02-01",
        status: "open",
        at_risk: false,
      },
      {
        kind: "critical_date",
        id: "d-past-end",
        phase: null,
        label: "Lease end",
        on: "2026-12-06",
        status: "open",
        at_risk: false,
      },
      {
        kind: "critical_date",
        id: "d-option-today",
        phase: null,
        label: "Option notice",
        on: today,
        status: "open",
        at_risk: false,
      },
      {
        kind: "critical_date",
        id: "d-lease-end",
        phase: null,
        label: "Lease expiration",
        on: "2031-06-30",
        status: "open",
        at_risk: false,
      },
      {
        kind: "critical_date",
        id: "d-option-window",
        phase: null,
        label: "Option window",
        on: "2031-12-31",
        status: "open",
        at_risk: false,
      },
    ],
  };

  const lost = dealCommandCenter(
    input({
      deal: { ...input().deal, phase: "closed", outcome: "lost" },
      plan: mixedDates,
    }),
  );
  assert.deepEqual(lost.stand.dates, []);

  const closedWon = dealCommandCenter(
    input({
      deal: { ...input().deal, phase: "closed", outcome: "won" },
      plan: mixedDates,
    }),
  );
  assert.deepEqual(
    closedWon.stand.dates.map((date) => `${date.id} | ${date.label}`),
    ["d-option-today | Option notice", "d-lease-end | Lease expiration"],
  );
});

test("closed and lost deals omit unfinished template to-dos from open steps while keeping completed work and partner steps", () => {
  const closingPlan: Plan = {
    ...plan,
    rows: [
      ...plan.rows,
      {
        kind: "todo",
        id: "closing_keys",
        phase: "closing",
        label: "Demo keys",
        typical_days: 2,
        state: "not_recorded",
      },
      {
        kind: "todo",
        id: "closing_gift",
        phase: "closing",
        label: "Demo closing gift",
        typical_days: 2,
        state: "expected",
        expected_from_on: "2026-12-10",
        expected_to_on: "2026-12-12",
      },
      {
        kind: "todo",
        id: "closing_walk",
        phase: "closing",
        label: "Demo final walk",
        typical_days: 2,
        state: "undated",
      },
    ],
  };

  const closedWon = dealCommandCenter(
    input({
      deal: { ...input().deal, phase: "closed", outcome: "won" },
      plan: closingPlan,
      next_actions: [],
    }),
  );
  assert.equal(closedWon.dealState, "closed");
  const closedClosing = closedWon.phases[5];
  assert.deepEqual(closedClosing?.upcoming, []);
  assert.deepEqual(closedClosing?.open, []);
  assert.equal(closedClosing?.more, 0);
  assert.equal(closedWon.phases[0]?.done.length, 1);

  const closedWithPartnerStep = dealCommandCenter(
    input({
      deal: { ...input().deal, phase: "closed", outcome: "won" },
      plan: closingPlan,
      next_actions: [{ id: "post-step", description: "Send invoice follow-up", status: "open", due_on: "2026-12-01" }],
    }),
  );
  assert.deepEqual(
    closedWithPartnerStep.phases[5]?.upcoming.map((step) => step.id),
    ["post-step"],
  );
  assert.equal(closedWithPartnerStep.phases[5]?.more, 0);

  const lost = dealCommandCenter(
    input({
      deal: { ...input().deal, phase: "closed", outcome: "lost" },
      plan: closingPlan,
    }),
  );
  assert.equal(lost.dealState, "lost");
  const [, , negotiation, legal, , lostClosing] = lost.phases;
  assert.equal(negotiation?.meta, "1 of 5 done");
  assert.deepEqual(
    negotiation?.open.map((step) => step.id),
    ["step-demo"],
  );
  assert.equal(legal?.meta, "");
  assert.deepEqual(legal?.upcoming, []);
  assert.equal(lostClosing?.meta, "");
  assert.deepEqual(lostClosing?.upcoming, []);
});
