import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Locator, Page } from "playwright";
import type { PlanContractReview } from "../../shared/deals.ts";
import { recordInsightExamples } from "../../shared/record-insight.ts";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import worker from "../src/worker.ts";
import { animationsSettled, chromium } from "./browser-harness.ts";

const shots = "out/test-artifacts/deal-command-center";
await mkdir(shots, { recursive: true });
const today = "2026-12-07";
const session = { actor: { slug: "joe" }, csrf_token: "synthetic-csrf" };
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const siteDeal = id(0xd400);
const diligenceDeal = id(0xd401);
const bareDeal = id(0xd402);
const todoDeal = id(0xd403);
const workflowDeal = id(0xd404);
const negotiatingDeal = id(0xd405);
const longNoteDeal = id(0xd406);
const separateClientDeal = id(0xd407);
const completedUpcomingDeal = id(0xd408);
const resultDeal = id(0xd409);
const closedDeal = id(0xd410);
const lostDeal = id(0xd411);
const closedWonDeal = id(0xd413);
const ownStepDeal = id(0xd414);
const prospectDeal = id(0xd415);
const dateNoteDeal = id(0xd416);
const extensionDeal = id(0xd417);
const parkedDeal = id(0xd418);
const prospectStep = "Review the example counter";
const unrelatedProspectIssue = "Review the example lease was due Dec 3";
const stepId = id(0xa400);
const actionsDeal = id(0xd412);
const unansweredEmail = id(0xe501);
const replyDraft = id(0xe511);
const openProposal = id(0xe512);
const partnerProposal = id(0xe513);
const denseDeal = id(0xd419);
const skippedDeal = id(0xd420);
const soleIssueDeal = id(0xd421);
const shortSkippedDeal = id(0xd422);
const shortLongSkippedDeal = id(0xd423);

const todo = (key: string, phase: string, label: string, state: "finished" | "current" | "expected", n: number) =>
  state === "finished"
    ? {
        kind: "todo",
        id: key,
        phase,
        label,
        typical_days: 3,
        state,
        from_on: `2026-11-0${n + 1}`,
        to_on: `2026-11-1${n}`,
      }
    : state === "current"
      ? {
          kind: "todo",
          id: key,
          phase,
          label,
          typical_days: 3,
          state,
          from_on: "2026-12-01",
          expected_to_on: "2026-12-09",
          day: 7,
        }
      : {
          kind: "todo",
          id: key,
          phase,
          label,
          typical_days: 3,
          state,
          expected_from_on: "2026-12-10",
          expected_to_on: `2026-12-1${n}`,
        };

/** A phase's to-dos: the first `done` finished, the next one current, the rest expected. */
const phaseTodos = (phase: string, labels: string[], done: number) =>
  labels.map((label, n) =>
    todo(`${phase}_${n}`, phase, label, n < done ? "finished" : n === done ? "current" : "expected", n),
  );

const siteLabels = [
  "Example requirements review",
  "Example market survey",
  "Example tour route",
  "Example tour day",
  "Example shortlist",
  "Example floor plan review",
  "Example parking count",
  "Example signage check",
];
const finishedResultTitle = "Example estoppel";
const diligenceLabels = [
  "Example title review",
  "Example survey order",
  "Example zoning letter",
  "Example environmental report",
  "Example inspection",
  finishedResultTitle,
  "Example insurance quote",
  "Example lender package",
  "Example utility check",
  "Example final walk",
];

function detail(dealId: string, phase: "site_selection" | "due_diligence") {
  const dense = phase === "site_selection" ? phaseTodos(phase, siteLabels, 3) : phaseTodos(phase, diligenceLabels, 6);
  return {
    id: dealId,
    deal_id: dealId,
    name: phase === "site_selection" ? "Example Cedar Dental Relocation" : "Example Maple Practice Purchase",
    client_name: "Example Cedar Dental",
    client_id: id(0xc400),
    phase,
    owner: "joe",
    seen: 4,
    kind: "lease",
    market: "Example City",
    client_portal_url: null,
    next_deal_saves: true,
    next_actions: [
      {
        id: stepId,
        owner: "joe",
        description: "Call the example landlord about the counter",
        display_title: "Review the example landlord counter",
        display_instruction: "Hold the example rent and trade a free month for more build-out.",
        due_on: "2026-12-09",
        status: "open",
        change_id: 3,
        set_by: "Joe",
        set_at: "2026-11-20T15:00:00Z",
      },
    ],
    plan: {
      phases: [
        { phase: "research", from_on: "2026-10-01", to_on: "2026-10-20", expected_from_on: null, expected_to_on: null },
        {
          phase: "site_selection",
          from_on: "2026-10-20",
          to_on: phase === "site_selection" ? null : "2026-11-10",
          expected_from_on: null,
          expected_to_on: null,
        },
      ],
      rows: [
        ...phaseTodos("research", ["Example kickoff call", "Example budget"], 2),
        ...dense,
        ...(phase === "due_diligence" ? phaseTodos("negotiation", ["Example LOI", "Example counter"], 2) : []),
        ...phaseTodos("closing", ["Example keys", "Example move-in"], 0).map((row) => ({ ...row, state: "expected" })),
        {
          kind: "step",
          id: `step:${stepId}`,
          phase,
          owner: "joe",
          from_on: "2026-12-01",
          to_on: "2026-12-09",
          state: "open",
          done_on: null,
        },
        {
          kind: "critical_date",
          id: "critical:a",
          phase,
          label: "Example LOI expiry",
          on: "2026-12-10",
          status: "open",
          at_risk: false,
        },
        {
          kind: "critical_date",
          id: "critical:b",
          phase: null,
          label: "Example inspection deadline",
          on: "2026-12-06",
          status: "open",
          at_risk: false,
        },
      ],
      arrows: [],
      expected_signing_on: "2027-02-15",
      stale: null,
    },
    critical_dates: [],
    vendors: [],
    email_follow_ups: [],
    proposal_ball_holders: [{ display_name: "Example Landlord" }],
    participants: [
      {
        role: "client_contact",
        name: "Example Pat Doctor",
        party_id: id(0xe401),
        phone: "+1 (202) 555-0101 ext 205",
        email: "pat@example.com",
      },
      {
        role: "landlord_rep",
        name: "Sample Avery Agent",
        party_id: id(0xe402),
        phone: "555-0102",
        email: "avery@example.com",
      },
      { role: "lender", name: "Sample Community Bank", party_id: id(0xe403), phone: "555-0103" },
      { role: "contractor", name: "Sample Builders", party_id: id(0xe404), email: "build@example.com" },
      { role: "attorney", name: "Sample Counsel", party_id: id(0xe405) },
      { role: "architect", name: "Sample Design Studio", party_id: id(0xe406) },
    ],
    correspondence: [
      {
        kind: "email",
        activity_id: id(0xe501),
        happened_at: "2026-12-05T15:00:00Z",
        sender: "avery@example.com",
        sender_name: "Sample Avery Agent",
        subject: "Example suite counter",
        summary: "The example landlord will hold rent if the build-out allowance comes down.",
      },
      { kind: "meeting", activity_id: id(0xe502), happened_at: "2026-12-02T18:00:00Z", title: "Example tour debrief" },
    ],
    thread: [
      {
        id: id(0xe503),
        kind: "note",
        text: "Example client wants six rooms.",
        actor: "joe",
        created_at: "2026-11-30T17:00:00Z",
      },
    ],
    properties: [
      { id: id(0xf401), name: "Example Plaza", address: "100 Example Way" },
      { id: id(0xf402), name: "Sample Commons", address: "200 Sample Road" },
      { id: id(0xf403), name: null, address: "300 Example Court" },
      { id: id(0xf404), name: "Sample Tower", address: "400 Sample Street" },
    ],
    offers: [
      {
        id: id(0xf501),
        property_id: id(0xf401),
        round: 2,
        status: "open",
        offered_at: "2026-12-01T15:00:00Z",
        rent_per_sf_yr: 34,
        term_months: 120,
        ti_per_sf: 55,
        free_rent_months: 3,
      },
      {
        id: id(0xf502),
        property_id: id(0xf402),
        round: 1,
        status: "countered",
        offered_at: "2026-11-25T15:00:00Z",
        rent_per_sf_yr: 31.75,
        term_months: 84,
        ti_per_sf: 45,
        free_rent_months: 2,
      },
      {
        id: id(0xf503),
        property_id: id(0xf403),
        round: 1,
        status: "rejected",
        offered_at: "2026-11-20T15:00:00Z",
        rent_per_sf_yr: 29.5,
        term_months: 120,
        ti_per_sf: 35,
        free_rent_months: 0,
      },
    ],
    documents: [
      {
        id: id(0xd701),
        name: "Example lease draft.pdf",
        version: 2,
        actor: "joe",
        prepared_at: "2026-12-02T15:00:00Z",
      },
      {
        id: id(0xd702),
        name: "Example rent roll.xlsx",
        version: 1,
        actor: "dell",
        prepared_at: "2026-12-01T15:00:00Z",
      },
      { id: id(0xd703), name: "Example floor plan.png", version: 1, actor: "joe", prepared_at: "2026-11-30T15:00:00Z" },
    ],
  };
}

function negotiating() {
  const read = detail(negotiatingDeal, "site_selection");
  const next_actions = [
    {
      ...read.next_actions[0],
      id: id(0xa401),
      owner: "joe",
      description: "Send the counter on Building A to the landlord's broker",
      display_instruction: "Hold rent at $31.50 and ask for a third free month in place of more build-out.",
      due_on: "2026-12-04",
    },
    {
      ...read.next_actions[0],
      id: id(0xa402),
      owner: "dell",
      description: "Confirm the build-out scope with the general contractor",
      display_instruction: undefined,
      due_on: "2026-12-11",
    },
    {
      ...read.next_actions[0],
      id: id(0xa403),
      owner: "joe",
      description: "Review the attorney's comments on the lease draft",
      display_instruction: undefined,
      due_on: "2026-12-16",
    },
  ].map((action) => ({ ...action, display_title: action.description }));
  return {
    ...read,
    phase: "negotiation",
    name: "Example Pediatric Dentistry Relocation",
    vitals: {
      target_size_min_sf: 3200,
      target_size_max_sf: 3800,
      target_move_in_on: "2027-05-01",
      estimated_fee: 48500,
    },
    deal_summary: {
      waiting_on: { role: "Landlord's broker", name: "Example Elena Agent", reason: "Answer on the free-rent counter" },
      open_issues: ["Counter on Building A is past due", "Build-out scope needs the contractor's sign-off"],
      updated_at: "2026-12-06T15:00:00Z",
    },
    next_actions,
    plan: {
      ...read.plan,
      phases: [
        { phase: "research", from_on: "2026-10-06", to_on: "2026-10-24" },
        { phase: "site_selection", from_on: "2026-10-24", to_on: "2026-11-21" },
        { phase: "negotiation", from_on: "2026-11-21", to_on: null },
        { phase: "legal", expected_from_on: "2026-12-23" },
      ],
      rows: [
        ...phaseTodos(
          "negotiation",
          ["Example letter of intent", "Example counter reviewed", "Example final terms"],
          1,
        ),
        ...next_actions.map((action) => ({
          kind: "step",
          id: `step:${action.id}`,
          phase: "negotiation",
          owner: action.owner,
          from_on: "2026-12-01",
          to_on: action.due_on,
          state: "open",
          done_on: null,
        })),
        ...read.plan.rows.filter((row) => row.kind === "critical_date"),
      ],
    },
  };
}

const longIssue =
  "Example landlord signature on the revised sample letter of intent for the corner suite and both parking bays was due Nov 30";
const denseAsks = Array.from({ length: 15 }, (_, n) => `Send example vendor ${n + 1} the revised sample floor plan`);

/** Every slot full at once: 15 suggestions, 6 of them held, 4 issues, 8 contacts, 6 properties, an unanswered origin and both optional rail sections. */
function dense() {
  const read = negotiating();
  const ask = (n: number) => id(0xe700 + n);
  const [firstOffer] = read.offers;
  return {
    ...read,
    id: denseDeal,
    deal_id: denseDeal,
    name: "Example Dense Practice Relocation",
    deal_summary: {
      waiting_on: { role: "", name: "Joe", reason: "Proposal to review" },
      open_issues: [
        "Email unanswered · 2d",
        longIssue,
        denseAsks[0],
        "Build-out scope needs the contractor's sign-off",
        "Example signage rights are unsettled",
      ],
      updated_at: "2026-12-06T15:00:00Z",
      last_note: "Example landlord will hold the rent if the build-out allowance comes down. ".repeat(2),
      context_line: "Example client wants to open before the spring rush and needs the larger suite",
    },
    unanswered_email: { activity_id: unansweredEmail, happened_at: "2026-12-03T15:00:00Z", draft_id: null },
    proposal_ball_holders: denseAsks.slice(0, 6).map((_, n) => ({
      proposal_id: ask(n),
      user_id: id(1),
      display_name: n === 5 ? "Dell" : "Joe",
      routing_revision: "1",
    })),
    workflow_suggestions: denseAsks.map((what, n) => ({ proposal_id: ask(n), what })),
    participants: Array.from({ length: 8 }, (_, n) => ({
      role: "client_contact",
      name: `Sample Contact ${n + 1}`,
      party_id: id(0xe800 + n),
      phone: "555-0102",
      email: "example@example.test",
    })),
    properties: Array.from({ length: 6 }, (_, n) => ({
      id: id(0xf401 + n),
      name: `Example Building ${n + 1}`,
      address: `${n + 1}00 Example Way`,
    })),
    offers: Array.from({ length: 6 }, (_, n) => ({ ...firstOffer, id: id(0xf501 + n), property_id: id(0xf401 + n) })),
    commission: null,
    before_deal: {
      activities: [
        {
          id: id(0xe901),
          kind: "call",
          summary: "Example client called about a second office",
          body: null,
          occurred_at: "2026-09-14T15:00:00Z",
        },
      ],
      documents: [],
      research: [],
    },
    radar_matches: [
      {
        id: id(0xe902),
        title: "Example dental permit filed",
        stage: "permitted",
        date: "2026-11-30",
        source_name: "Example permit office",
        source_url: "https://example.test/permits/1",
        href: `/territory-radar?view=all&item=${id(0xe902)}`,
      },
    ],
  };
}

/** The dense deal with nothing finished and some template to-dos skipped. */
function skipping(count = 14) {
  const read = dense();
  const rows = read.plan.rows.filter((row) => !("state" in row && row.state === "finished"));
  const skipped = Array.from({ length: count }, (_, n) => ({
    ...todo(`skipped_${n}`, "negotiation", `Example purchase to-do ${n + 1}`, "expected", 1),
    state: "skipped",
    skip_reason: "Example client is leasing",
  }));
  return { ...read, id: skippedDeal, deal_id: skippedDeal, plan: { ...read.plan, rows: [...rows, ...skipped] } };
}

/** Skipped to-dos on a deal with nothing but its playbook, so little sits above the list. */
function shortSkipping(dealId: string, count: number) {
  const read = skipping(count);
  return {
    ...read,
    id: dealId,
    deal_id: dealId,
    deal_summary: null,
    unanswered_email: null,
    proposal_ball_holders: [],
    workflow_suggestions: [],
    next_actions: [],
    plan: { ...read.plan, rows: read.plan.rows.filter((row) => row.kind === "todo") },
  };
}

/** The dense deal with one long issue and nothing else waiting. */
function soleIssue() {
  const read = dense();
  return {
    ...read,
    id: soleIssueDeal,
    deal_id: soleIssueDeal,
    deal_summary: { ...read.deal_summary, waiting_on: null, open_issues: [longIssue] },
    proposal_ball_holders: [],
    workflow_suggestions: [],
  };
}

/** A deal led by a workflow to-do, with no partner step; `workflow` makes that to-do's card openable. */
function todoLed(dealId: string, workflow: boolean) {
  const read = detail(dealId, "due_diligence");
  return {
    ...read,
    next_actions: [],
    plan: { ...read.plan, rows: read.plan.rows.filter((row) => row.kind !== "step") },
    ...(workflow && {
      checklist: {
        schema_version: "deal-checklist.v1",
        template_state: "current",
        workflow: { state: "current" },
        phases: [
          { phase: "due_diligence", items: [{ id: "due_diligence_6", label: diligenceLabels[6], position: 1 }] },
        ],
      },
    }),
  };
}

const callEvidence = {
  source_kind: "call_report",
  source_id: "example-layout-call",
  occurred_on: "2026-11-14",
  detail: "Reviewed the sample layout on the call.",
};
const savedResult = {
  result_summary: "Needs four operatories",
  result_detail: "Keep the existing sink.\nLeave room for a fifth chair.",
  result_by: "joe",
  result_at: "2026-12-05T02:00:00Z",
};
const workflowWritePath = `/api/engine/deals/${resultDeal}/workflow/todos/`;

function resultFixture() {
  const read = todoLed(resultDeal, false);
  const items = diligenceLabels.map((label, position) => ({
    id: `due_diligence_${position}`,
    label,
    position,
    status: position < 6 ? "complete" : "not_recorded",
    completion_mode: "partner_checked",
    finished_on: position < 6 ? "2026-12-04" : null,
    evidence_ref: null,
    evidence_items:
      position === 5
        ? [callEvidence, callEvidence]
        : position === 6
          ? [callEvidence]
          : position === 8
            ? [
                {
                  source_kind: "workflow_email",
                  source_id: id(991),
                  occurred_on: "2026-12-03",
                  detail: "The utilities are accessible.",
                  version: 2,
                  completed: false,
                },
              ]
            : [],
    result_summary:
      position === 5 ? savedResult.result_summary : position === 8 ? "Example utility access confirmed" : null,
    result_detail: position === 5 ? savedResult.result_detail : null,
    result_by: position === 5 ? savedResult.result_by : position === 8 ? "mail_capture" : null,
    result_at: position === 5 ? savedResult.result_at : null,
  }));
  return {
    items,
    read: () => ({
      ...read,
      plan: {
        ...read.plan,
        rows: read.plan.rows.map((row) => {
          const item = items.find(({ id }) => id === row.id);
          return item?.finished_on ? { ...row, state: "finished", to_on: item.finished_on } : row;
        }),
      },
      checklist: {
        schema_version: "deal-checklist.v1",
        template_state: "current",
        workflow: { id: id(0xf607), version: 1, state: "current" },
        phases: [{ id: "due_diligence", phase: "due_diligence", label: "Due Diligence", items }],
      },
    }),
  };
}

/** A read with none of the optional fields: no plan, people, contact details, offers or summaries. */
const bare = () => ({
  id: bareDeal,
  deal_id: bareDeal,
  name: "Example Bare Deal",
  phase: "research",
  owner: "dell",
  seen: 1,
  next_deal_saves: true,
  next_actions: [],
  critical_dates: [],
  vendors: [],
  email_follow_ups: [],
  correspondence: [],
  thread: [],
  documents: [],
});

const docChat = id(0xdc01);
/** Doc answers at once in this fixture, so the panel shows a finished turn. */
const docTurn = (question: string, position: number, idempotencyKey: string) => ({
  id: id(0xdc10 + position),
  position,
  created_at: `${today}T16:59:00Z`,
  question,
  idempotency_key: idempotencyKey,
  context: { kind: "deal", id: siteDeal },
  draft_review: null,
  state: "answered",
  answer: { kind: "answer", text: "Counter at **$33** and ask for one more free month.", sources: [], proposal: null },
  confirmation: null,
  waiting_reason: null,
});

type Fixture = { page: Page; errors: string[]; writes: [string, unknown][] };
type Browser = Awaited<ReturnType<typeof chromium.launch>>;
type Screen = { width: number; height: number; theme?: "light" | "dark"; touch?: boolean };

async function openDeal(
  t: TestContext,
  browser: Browser,
  dealId: string,
  { width, height, theme = "dark", touch = false }: Screen,
  overview?: { payload: () => unknown; readOnly: boolean },
  boardRows?: (deals: unknown[]) => unknown[] | Promise<unknown[]>,
): Promise<Fixture> {
  const writes: [string, unknown][] = [];
  const docTurns: ReturnType<typeof docTurn>[] = [];
  const results = resultFixture();
  const reads = new Map<string, () => unknown>([
    [siteDeal, () => detail(siteDeal, "site_selection")],
    [
      actionsDeal,
      () => {
        const source = detail(actionsDeal, "site_selection");
        return {
          ...source,
          unanswered_email: { activity_id: unansweredEmail, happened_at: "2026-12-03T15:00:00Z", draft_id: replyDraft },
          deal_summary: {
            waiting_on: { name: "Dell", role: "partner", reason: "Proposal to review" },
            updated_at: "2026-12-06T15:00:00Z",
            open_issues: [],
          },
          proposal_ball_holders: [
            { proposal_id: openProposal, user_id: id(1), display_name: "Joe", routing_revision: "1" },
            { proposal_id: partnerProposal, user_id: id(2), display_name: "Dell", routing_revision: "1" },
          ],
          workflow_suggestions: [
            { proposal_id: openProposal, what: "Check the example zoning letter" },
            { proposal_id: partnerProposal, what: "Review the example signage proposal" },
          ],
          participants: Array.from({ length: 11 }, (_, index) => ({
            role: "client_contact",
            name: `Sample Contact ${String(index + 1).padStart(2, "0")}`,
            party_id: id(0xe600 + index),
            phone: "555-0102",
            email: "example@example.test",
          })),
          properties: source.properties.map((property, index) =>
            index
              ? property
              : {
                  ...property,
                  notes: ["Example lobby needs a wider entry."],
                  tour_feedback: ["Example feedback about patient parking."],
                  has_photo: true,
                },
          ),
        };
      },
    ],

    [diligenceDeal, () => detail(diligenceDeal, "due_diligence")],
    [
      ownStepDeal,
      () => {
        const read = detail(ownStepDeal, "site_selection");
        return {
          ...read,
          offers: [],
          deal_summary: {
            waiting_on: { name: "Joe", role: "partner", reason: "Review the example landlord counter" },
            updated_at: "2026-12-06T15:00:00Z",
            open_issues: [],
          },
          plan: {
            ...read.plan,
            rows: [
              ...read.plan.rows,
              {
                kind: "step",
                id: `step:${id(0xa401)}`,
                phase: "site_selection",
                owner: "dell",
                label: "Example landlord call",
                from_on: "2026-11-20",
                to_on: null,
                state: "done",
                done_on: "2026-11-25",
              },
            ],
          },
        };
      },
    ],
    [
      parkedDeal,
      () => ({ ...detail(parkedDeal, "site_selection"), operating_state: "parked", parking_reason: "client_on_hold" }),
    ],
    [bareDeal, bare],
    [todoDeal, () => todoLed(todoDeal, false)],
    [workflowDeal, () => todoLed(workflowDeal, true)],
    [resultDeal, results.read],
    [negotiatingDeal, negotiating],
    [denseDeal, dense],
    [skippedDeal, skipping],
    [shortSkippedDeal, () => shortSkipping(shortSkippedDeal, 6)],
    [shortLongSkippedDeal, () => shortSkipping(shortLongSkippedDeal, 14)],
    [soleIssueDeal, soleIssue],
    [closedDeal, () => ({ ...bare(), id: closedDeal, deal_id: closedDeal, phase: "closed" })],
    [
      closedWonDeal,
      () => {
        const read = detail(closedWonDeal, "site_selection");
        return {
          ...read,
          phase: "closed",
          outcome: "won",
          closed_on: "2026-12-04",
          next_actions: [],
          offers: read.offers.map((offer, index) => (index === 0 ? { ...offer, status: "accepted" } : offer)),
          plan: {
            ...read.plan,
            phases: [
              {
                phase: "research",
                from_on: "2026-10-01",
                to_on: "2026-10-20",
                expected_from_on: null,
                expected_to_on: null,
              },
              {
                phase: "closing",
                from_on: "2026-11-20",
                to_on: "2026-12-04",
                expected_from_on: null,
                expected_to_on: null,
              },
            ],
            rows: [
              ...phaseTodos("research", ["Example kickoff call", "Example budget"], 2),
              ...phaseTodos(
                "closing",
                ["Example keys", "Example move-in", "Example closing gift", "Example final walk"],
                0,
              ).map((row) => ({ ...row, state: "not_recorded" })),
              {
                kind: "critical_date",
                id: "closed:loi",
                phase: "negotiation",
                label: "LOI expiry",
                on: "2026-12-20",
                status: "open",
                at_risk: false,
              },
              {
                kind: "critical_date",
                id: "closed:commence",
                phase: "closing",
                label: "Lease commencement",
                on: "2027-01-01",
                status: "open",
                at_risk: false,
              },
              {
                kind: "critical_date",
                id: "closed:past-end",
                phase: null,
                label: "Lease end",
                on: "2026-12-06",
                status: "open",
                at_risk: false,
              },
              {
                kind: "critical_date",
                id: "closed:option",
                phase: null,
                label: "Option notice",
                on: "2029-12-31",
                status: "open",
                at_risk: false,
              },
              {
                kind: "critical_date",
                id: "closed:lease-end",
                phase: null,
                label: "Lease expiration",
                on: "2030-06-30",
                status: "open",
                at_risk: false,
              },
            ],
            expected_signing_on: null,
          },
        };
      },
    ],
    [
      lostDeal,
      () => {
        const read = detail(lostDeal, "site_selection");
        return {
          ...read,
          outcome: "lost",
          closed_on: "2026-12-04",
          plan: {
            ...read.plan,
            phases: read.plan.phases.map((span) =>
              span.phase === "site_selection" ? { ...span, to_on: "2026-12-04" } : span,
            ),
            rows: read.plan.rows.map((row) =>
              row.kind === "todo" && row.state !== "finished" ? { ...row, state: "not_recorded" } : row,
            ),
            expected_signing_on: null,
          },
        };
      },
    ],
    [
      completedUpcomingDeal,
      () => {
        const read = detail(completedUpcomingDeal, "site_selection");
        return {
          ...read,
          plan: {
            ...read.plan,
            rows: [
              ...read.plan.rows,
              todo("offer_strategy", "negotiation", "Example offer preparation", "expected", 0),
              todo("loi_submission", "negotiation", "Example letter of intent", "finished", 1),
              todo("final_terms", "negotiation", "Example final terms", "finished", 2),
            ],
          },
        };
      },
    ],
    [
      prospectDeal,
      () => {
        const read = detail(prospectDeal, "site_selection");
        return {
          ...read,
          phase: "pending",
          next_actions: read.next_actions.map((step) => ({
            ...step,
            display_title: prospectStep,
            due_on: "2026-12-04",
          })),
          deal_summary: {
            waiting_on: { role: "", name: "Joe", reason: prospectStep },
            open_issues: [`${prospectStep} was due Dec 4`, unrelatedProspectIssue],
          },
          plan: {
            ...read.plan,
            rows: read.plan.rows.map((row) =>
              row.kind === "step"
                ? { ...row, phase: "pending", to_on: "2026-12-04" }
                : row.kind === "critical_date" && row.id === "critical:b"
                  ? { ...row, label: "Other", review_reason: "conflict" }
                  : row,
            ),
          },
        };
      },
    ],
    [
      dateNoteDeal,
      () => {
        const read = detail(dateNoteDeal, "site_selection");
        const notes: Record<string, string> = {
          "critical:a": "  Countersign before the example landlord's board meets  ",
          "critical:b": "Example inspection deadline",
        };
        return {
          ...read,
          plan: {
            ...read.plan,
            rows: read.plan.rows.map((row) =>
              row.kind === "critical_date" && notes[row.id] ? { ...row, note: notes[row.id] } : row,
            ),
          },
        };
      },
    ],
    [
      extensionDeal,
      () => ({
        ...detail(extensionDeal, "site_selection"),
        participants: [
          { role: "contractor", name: "Sample Builders", party_id: id(0xe404), phone: "555-0104 ext 991234" },
          {
            role: "environmental_site_assessment_consultant",
            name: "Sample Site Review",
            party_id: id(0xe407),
            phone: "555-0105 ext 991234",
          },
          { role: "", name: "Sample Unlabeled Contact", party_id: id(0xe408), phone: "555-0106 ext 991234" },
        ],
      }),
    ],
    [
      separateClientDeal,
      () => {
        const read = detail(separateClientDeal, "site_selection");
        return {
          ...read,
          name: "Example Highland Orthodontics Expansion",
          client_name: "Example Maple Grove Dermatology Group",
          phase: "pending",
          reason: "relocation",
          market: "Example North Bay",
          next_actions: read.next_actions.map((step) => ({
            ...step,
            display_title: "Review the revised example counter for the sample medical suite",
            due_on: "2026-12-04",
          })),
          plan: {
            ...read.plan,
            rows: read.plan.rows.map((row) =>
              row.kind === "step" ? { ...row, phase: "research", to_on: "2026-12-04" } : row,
            ),
          },
          correspondence: read.correspondence.map((entry) =>
            entry.kind === "meeting"
              ? {
                  ...entry,
                  title:
                    "Example tour debrief on which sample suites can fit both new exam rooms and the larger reception area",
                }
              : entry,
          ),
          activities: [
            {
              id: id(0xe508),
              summary: "Example layout options discussed",
              occurred_at: "2026-11-28T15:00:00Z",
            },
          ],
          thread: [
            ...read.thread,
            ...[1, 2, 3].map((n) => ({
              id: id(0xe504 + n),
              kind: "note",
              text: `Example imported note ${n}`,
              origin: "ai_import",
              created_at: "2026-11-29T17:00:00Z",
            })),
          ],
        };
      },
    ],
    [
      longNoteDeal,
      () => {
        const read = detail(longNoteDeal, "site_selection");
        return {
          ...read,
          thread: [
            {
              ...read.thread[0],
              text: "Example client prefers the ground floor for stroller access; Suite 210 has an elevator next to the entry.",
            },
          ],
        };
      },
    ],
  ]);
  const env = {
    GIT_SHA: "0".repeat(40),
    APP_ENV: "fixture",
    ENGINE_ROUTING: { get: async () => "on" },
    PARTNER_APP: {
      async fetch(request: Request) {
        const path = new URL(request.url).pathname;
        if (path === "/auth/session")
          return Response.json(overview?.readOnly ? { ...session, read_only: true } : session);
        if (overview && path === "/api/engine/prospects") return Response.json({ count: 0, prospects: [] });
        if ((overview || dealId === denseDeal) && path === "/api/engine/relationships/decision") {
          const version = "a".repeat(64);
          const origin = {
            deal: { id: dealId, name: "Example search" },
            client: null,
            kind: "direct",
            source: null,
            introduction_id: null,
            suggestions: [],
            has_earlier_deal: false,
            version,
          };
          return Response.json({
            subject: { kind: "deal", id: dealId },
            view: "team",
            headline: "Example team",
            reason: "Direct contact",
            limit: null,
            facts: [],
            actions: [],
            version,
            body: { context: "deal", origin, seat: null, seats: [], roster: [] },
          });
        }
        if (overview && request.method === "GET" && path === `/api/engine/deals/${dealId}`)
          return Response.json(overview.payload());
        if (request.method === "POST") {
          const body = await request.json().catch(() => null);
          writes.push([path, body]);
          if (path === `/api/engine/reply-drafts/${replyDraft}/edit`) {
            return Response.json({ draft_id: replyDraft, status: "pending", version: 2 });
          }
          if (path === `/api/engine/reply-drafts/${replyDraft}/submission`) {
            return Response.json({ draft_id: replyDraft, status: "approved", version: 3 });
          }
          if (path === `/api/engine/next-steps/${stepId}/end`)
            return Response.json({ next_step_id: stepId, status: "done", change_id: 4 });
          if (path.startsWith(workflowWritePath)) {
            const [key, action] = path.slice(workflowWritePath.length).split("/");
            const item = results.items.find(({ id }) => id === key);
            assert.ok(item && body && typeof body === "object");
            for (const field of ["result_summary", "result_detail"] as const) {
              if (field in body) {
                assert.ok(body[field] === null || typeof body[field] === "string");
                item[field] = body[field];
                item.result_by = "joe";
                item.result_at = `${today}T17:00:00Z`;
              }
            }
            if (action === "complete") {
              item.status = "complete";
              item.finished_on = today;
            } else {
              assert.equal(action, "result");
            }
            return Response.json({ deal_id: resultDeal, todo_key: key });
          }
          if (path === "/api/engine/doc/turns" && body && typeof body === "object" && "question" in body) {
            assert.ok("idempotency_key" in body);
            const turn = docTurn(String(body.question), docTurns.length + 1, String(body.idempotency_key));
            docTurns.push(turn);
            return Response.json({ conversation_id: docChat, turn }, { status: 202 });
          }
          return Response.json({ error: "unavailable" }, { status: 503 });
        }
        if (path === `/api/engine/deals/${actionsDeal}/client-website/photos/${id(0xf401)}`) {
          return new Response(
            Buffer.from(
              "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZq0AAAAASUVORK5CYII=",
              "base64",
            ),
            { headers: { "Content-Type": "image/png" } },
          );
        }
        if (path === `/api/engine/reply-drafts/${replyDraft}`)
          return Response.json({
            draft_id: replyDraft,
            status: "pending",
            version: 1,
            subject: "Re: Example suite counter",
            body: "Thanks for explaining the example counter.",
            to: "avery@example.test",
            cc: "sample-dell@example.test",
            source_activity: {
              id: unansweredEmail,
              subject: "Example suite counter",
              sender_name: "Sample Avery Agent",
              body: "Here are the actual terms of the example counter.",
            },
            attachments: [],
            managed_sender: { state: "ready" },
          });
        if (path === `/api/engine/deals/${actionsDeal}/emails/${unansweredEmail}`)
          return Response.json({
            thread: [
              {
                activity_id: unansweredEmail,
                sender: "avery@example.test",
                sender_name: "Sample Avery Agent",
                subject: "Example suite counter",
                happened_at: "2026-12-03T15:00:00Z",
                body: "Here are the actual terms of the example counter.",
              },
            ],
          });
        if (path === "/api/engine/doc/link") return Response.json({ status: "ready" });
        if (path === "/api/engine/doc/shares") return Response.json({ shares: [] });
        if (path === "/api/engine/doc/conversations") return Response.json({ conversations: [], next_before: null });
        if (path === `/api/engine/doc/conversations/${docChat}`)
          return Response.json({
            conversation: { id: docChat, title: "Example chat", created_at: `${today}T16:00:00Z` },
            turns: docTurns,
            child_jobs: [],
          });
        if (path === `/api/engine/deals/${siteDeal}/tours` || path === `/api/engine/deals/${separateClientDeal}/tours`)
          return Response.json({
            tours: [],
            past_tours: [
              {
                id: id(0xf601),
                happened_at: "2026-12-03T22:30:00Z",
                properties: [{ name: "Example Plaza", address: "100 Example Way" }],
              },
            ],
          });
        if (path.endsWith("/tours")) return Response.json({ tours: [], past_tours: [] });
        if (path.endsWith("/mail-changes")) return Response.json({ changes: [] });
        if (path.endsWith("/held-invoices")) return Response.json({ invoices: [], payments: [] });
        const visits = /^\/api\/engine\/records\/deal\/([^/]+)\/visits$/.exec(path);
        if (visits)
          return Response.json({
            record_kind: "deal",
            record_id: visits[1],
            baseline: false,
            last_seen_change_id: "1",
            last_seen_at: `${today}T17:00:00Z`,
            baseline_established_at: `${today}T17:00:00Z`,
            snapshot_change_id: "1",
            snapshot_receipt: "synthetic-visit",
            unseen_count: 0,
            has_more: false,
            changed_fields: [],
            changes: [],
          });
        const read = reads.get(path.replace("/api/engine/deals/", ""));
        if (read) return Response.json(read());
        if (path === "/api/engine/markets")
          return Response.json([{ market_id: id(0xf701), name: "Example North Bay" }]);
        if (path === "/api/engine/deals") {
          const deals = [...reads.values()].map((read) => read());
          return Response.json({
            schema_version: "local-deals-board.v2",
            actor: "joe",
            deals: boardRows ? await boardRows(deals) : deals,
          });
        }
        return Response.json({ error: "not_found" }, { status: 404 });
      },
    },
  };
  const server = await startWorkerFixture({ assets: await appAssetSnapshot(), env });
  t.after(() => server.close());
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme: theme,
    ...(touch && { isMobile: true, hasTouch: true }),
  });
  t.after(() => context.close());
  await context.addInitScript((theme) => {
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme }));
  }, theme);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && (overview || !/Failed to load resource/.test(message.text())))
      errors.push(message.text());
  });
  if (overview) {
    page.on("request", (request) => {
      const { origin, pathname } = new URL(request.url());
      if (origin !== server.origin) errors.push(request.url());
      if (request.method() === "POST" && pathname === "/mcp") {
        const tool = request.postDataJSON()?.params?.name;
        if (!["deal-room-board", "get-deal-room"].includes(tool)) errors.push(`Unexpected tool ${tool}`);
        return;
      }
      if (
        request.method() !== "GET" ||
        (["xhr", "fetch"].includes(request.resourceType()) &&
          ![
            "/api/engine/prospects",
            "/api/engine/relationships/decision",
            `/api/engine/deals/${dealId}/mail-changes`,
            `/api/engine/deals/${dealId}/held-invoices`,
          ].includes(pathname))
      )
        errors.push(`${request.method()} ${pathname}`);
    });
    page.on("response", (response) => {
      if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
    });
  }
  await page.clock.setFixedTime(new Date(overview ? "2026-12-28T18:00Z" : `${today}T17:00:00Z`));
  await page.route(/\/(mcp|api\/engine\/.*)$/, async (route) => {
    const request = route.request();
    const body = request.postData();
    const reply = await worker.fetch(
      new Request(request.url(), {
        method: request.method(),
        headers: await request.allHeaders(),
        ...(body === null ? {} : { body }),
      }),
      env,
    );
    await route.fulfill({
      status: reply.status,
      headers: Object.fromEntries(reply.headers),
      body: Buffer.from(await reply.arrayBuffer()),
    });
  });
  await page.goto(`${server.origin}/deals?mode=live&deal=${dealId}`);
  await page.getByRole("region", { name: "Deal plan" }).waitFor();
  if (!boardRows) await page.waitForLoadState("networkidle");
  return { page, errors, writes };
}

/** Scroll the page or Command Center would need: page, main pane and each column, in px.
 *  Deal context scrolls inside itself. A laptop shorter than 1440x900 may scroll any column that way, never the page. */
const overflow = (page: Page, { columns: withColumns = true } = {}) =>
  page.evaluate((withColumns) => {
    const main = document.querySelector(".app-layout-main");
    const root = document.documentElement;
    const columns = withColumns ? [...document.querySelectorAll(".dcc-col")] : [];
    return {
      vertical: Math.max(
        root.scrollHeight - root.clientHeight,
        main ? main.scrollHeight - main.clientHeight : 0,
        ...columns
          .filter((column) => column.getAttribute("aria-label") !== "Deal context")
          .map((column) => column.scrollHeight - column.clientHeight),
      ),
      horizontal: Math.max(
        root.scrollWidth - root.clientWidth,
        main ? main.scrollWidth - main.clientWidth : 0,
        ...columns.map((column) => column.scrollWidth - column.clientWidth),
      ),
    };
  }, withColumns);

async function checkUrgency(page: Page) {
  const passed = page.locator(".dcc-date", { hasText: "Example inspection deadline" });
  const soon = page.locator(".dcc-date", { hasText: "Example LOI expiry" });
  await expect(passed).not.toHaveAttribute("data-urgency");
  await expect(soon).toHaveAttribute("data-urgency", "soon");
  await expect(passed.locator(".dcc-date-rel")).toHaveText(/^\d+ days? ago$/);
  await expect(passed.locator(".sr-only")).toHaveCount(0);
  await expect(soon.locator(".sr-only")).toContainText("Due soon");
  const style = await soon.locator(".dcc-date-rel").evaluate((node) => {
    const expected = document.createElement("span");
    expected.style.color = "var(--warn-ink)";
    node.append(expected);
    const pair = [getComputedStyle(node).color, getComputedStyle(expected).color];
    expected.remove();
    return { pair, shape: getComputedStyle(node, "::before").clipPath };
  });
  assert.equal(style.pair[0], style.pair[1]);
  assert.ok(style.shape.replaceAll("0px", "0%").startsWith("polygon(50% 0%, 100% 100%"), style.shape);
}

test("Prospects is the active Overview phase on desktop and phone", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const theme of ["dark", "light"] as const) {
    for (const width of [1440, 390]) {
      await t.test(`${theme} at ${width}px`, async (t) => {
        const { page } = await openDeal(t, browser, prospectDeal, { width, height: 900, theme, touch: width === 390 });
        const track = page.getByRole("tablist", { name: "Phases" });
        const prospects = track.getByRole("tab", { name: /^Prospects/ });
        await expect(prospects).toHaveAttribute("aria-selected", "true");
        await expect(prospects).toHaveAttribute("data-state", "active");
        await expect(track.getByRole("tab", { name: /^Research/ })).toHaveAttribute("data-state", "upcoming");
        assert.equal((await overflow(page)).horizontal, 0);
      });
    }
  }
});

test("Overview shows the overdue lead once and retains a different overdue issue", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page } = await openDeal(t, browser, prospectDeal, { width: 1440, height: 900 });
  await expect(page.getByText(/Waiting on Joe.*Review the example counter/)).toHaveCount(0);
  await expect(page.locator('.dcc-step[data-state="active"]')).toContainText(prospectStep);
  await expect(page.locator('.dcc-step[data-state="active"]')).toContainText("Overdue");
  await expect(page.getByRole("region", { name: "Needs attention" })).toHaveText(unrelatedProspectIssue);
});

test("Overview uses a friendly label for a key date that needs review", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page } = await openDeal(t, browser, prospectDeal, { width: 1440, height: 900 });
  await expect(page.getByRole("region", { name: "Critical dates" }).getByText("Key date · Review")).toBeVisible();
});

test("Overview shows a critical date's saved note once beside its date", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, height, touch] of [
    [1440, 900, false],
    [390, 844, true],
  ] as const)
    await t.test(`${width}px`, async (t) => {
      const { page, errors } = await openDeal(t, browser, dateNoteDeal, { width, height, touch });
      const dates = page.getByRole("region", { name: "Critical dates" });
      const loi = dates.locator(".dcc-date", { hasText: "Example LOI expiry" });
      await expect(loi.locator(".dcc-date-note")).toHaveText("Countersign before the example landlord's board meets");
      await expect(loi.locator(".dcc-date-note")).toBeVisible();
      await expect(
        dates.locator(".dcc-date", { hasText: "Example inspection deadline" }).locator(".dcc-date-note"),
      ).toHaveCount(0);
      await expect(dates.getByText("Example inspection deadline")).toHaveCount(1);
      const scroll = await overflow(page, { columns: false });
      assert.equal(scroll.horizontal, 0, "nothing scrolls sideways");
      if (!touch) assert.equal(scroll.vertical, 0, "a computer page never scrolls");
      await page.screenshot({ path: `${shots}/date-note-${width}.png` });
      assert.deepEqual(errors, []);
    });
});

test("the Command Center fits a computer screen with no scroll on every phase", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, height] of [
    [1440, 900],
    [1280, 800],
  ] as const)
    for (const theme of ["dark", "light"] as const)
      for (const [dealId, name] of [
        [siteDeal, "site"],
        [diligenceDeal, "diligence"],
        [resultDeal, "results"],
      ] as const)
        await t.test(`${width}x${height} ${theme} ${name}`, async (t) => {
          const { page, errors } = await openDeal(t, browser, dealId, { width, height, theme });
          assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
          if (width === 1440 && dealId === siteDeal) await checkUrgency(page);
          await page.screenshot({ path: `${shots}/${name}-${width}-${theme}.png` });
          const tabs = page.getByRole("tablist", { name: "Phases" }).getByRole("tab");
          assert.equal(await tabs.count(), 6);
          for (let n = 0; n < 6; n += 1) {
            await tabs.nth(n).click();
            // Choosing the phase already shown opens every step in a sheet instead.
            const sheet = page.getByRole("dialog", { name: "Playbook steps" });
            if (await sheet.isVisible()) await page.keyboard.press("Escape");
            await expect(sheet).toBeHidden();
            assert.deepEqual(
              await overflow(page, { columns: height >= 900 }),
              { vertical: 0, horizontal: 0 },
              `phase ${n + 1} fits`,
            );
          }
          assert.deepEqual(errors, []);
        });
});

for (const [width, height] of [
  [1440, 900],
  [1280, 800],
] as const)
  for (const theme of ["dark", "light"] as const)
    test(`a dense deal is one view with nothing to scroll at ${width}x${height} in ${theme}`, async (t) => {
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const { page, errors } = await openDeal(t, browser, denseDeal, { width, height, theme });
      const rail = page.getByRole("complementary", { name: "Deal context" });
      await expect(rail.getByText("Example team")).toBeVisible();
      await page.screenshot({ path: `${shots}/dense-${width}-${theme}.png` });
      const fit = await page.evaluate(() => {
        const screen = document.querySelector(".dcc-body")?.getBoundingClientRect();
        const inside = (node: Element) => {
          const { top, bottom } = node.getBoundingClientRect();
          return !!screen && top >= screen.top - 0.5 && bottom <= screen.bottom + 0.5;
        };
        return {
          page: document.documentElement.scrollHeight - innerHeight,
          columns: [...document.querySelectorAll(".dcc-col")].map(
            (column) => column.scrollHeight - column.clientHeight,
          ),
          outside: [
            ...document.querySelectorAll(
              ".dcc-phase, .dcc-date, .dcc-col > section, .dcc-step, .dcc-actions .btn, .dcc-offer, .dcc-chip, .dcc-col h2",
            ),
          ]
            .filter((node) => node.checkVisibility() && !inside(node))
            .map((node) => node.textContent?.slice(0, 40)),
        };
      });
      assert.ok(fit.page <= 0, `the page needs ${fit.page}px more`);
      assert.deepEqual(fit.columns, [0, 0], "neither column needs to scroll");
      assert.deepEqual(fit.outside, [], "every panel, step, card and action is on screen");

      const attention = page.getByRole("region", { name: "Needs attention" });
      const bar = await attention.boundingBox();
      assert.ok(bar && bar.height <= 36, `the attention bar is one line, not ${bar?.height}px`);
      await expect(attention).toContainText(longIssue);
      await attention.getByRole("button", { name: "18 to review" }).click();
      const sheet = page.getByRole("dialog", { name: "To review" });
      const rows = sheet.getByRole("listitem");
      await expect(rows).toHaveCount(18);
      for (const ask of denseAsks) await expect(rows.filter({ hasText: new RegExp(`${ask}$`) })).toHaveCount(1);
      await expect(rows.nth(1)).toContainText("Ball with Joe");
      assert.ok(await sheet.evaluate((node) => node.getBoundingClientRect().bottom <= innerHeight));
      await page.screenshot({ path: `${shots}/dense-sheet-${width}-${theme}.png` });
      const chosen = "Send example vendor 9 the revised sample floor plan";
      await sheet.getByRole("button", { name: chosen, exact: true }).click();
      await expect(sheet).toBeHidden();
      await expect(page.getByRole("heading", { name: chosen, exact: true })).toBeFocused();
      assert.deepEqual(errors, []);
    });

test("a dense deal reads down a phone with a one-line attention bar and no sideways scroll", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const theme of ["dark", "light"] as const) {
    const { page, errors } = await openDeal(t, browser, denseDeal, { width: 390, height: 844, theme, touch: true });
    await page.screenshot({ path: `${shots}/dense-390-${theme}.png`, fullPage: true });
    const bar = await page.getByRole("region", { name: "Needs attention" }).boundingBox();
    assert.ok(bar && bar.height <= 48, `one touch row, not ${bar?.height}px`);
    assert.equal((await overflow(page)).horizontal, 0);
    await expect(page.getByRole("region", { name: "Touchpoints" }).getByRole("listitem").first()).toBeVisible();
    await expect(page.getByRole("radio", { name: "Unanswered" })).toBeVisible();
    assert.deepEqual(errors, []);
  }
});

test("the context column opens one section at a time beside the plan and never scrolls", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, height] of [
    [1280, 800],
    [1440, 900],
  ] as const)
    await t.test(`${width}x${height}`, async (t) => {
      const { page, errors } = await openDeal(t, browser, denseDeal, { width, height });
      const rail = page.getByRole("complementary", { name: "Deal context" });
      const folds = ["Relationships", "Commission", "Touchpoints", "Lead history", "Territory Radar"].map((name) =>
        rail.getByRole("button", { name, exact: true }),
      );
      const [relationships, commission, touchpoints, history, radar] = folds;
      assert.ok(relationships && commission && touchpoints && history && radar);
      const onlyOpen = async (open: Locator) => {
        for (const fold of folds) {
          await expect(fold).toHaveAttribute("aria-expanded", String(fold === open));
          await expect(fold).toBeInViewport({ ratio: 1 });
        }
        assert.equal(
          await rail.evaluate((column) => column.scrollHeight - column.clientHeight),
          0,
          "an open section scrolls inside itself",
        );
      };
      await onlyOpen(touchpoints);
      await relationships.click();
      await expect(rail.getByRole("radio", { name: "Unanswered" })).toBeVisible();
      await onlyOpen(relationships);
      await rail.getByRole("button", { name: "Edit commission" }).click();
      await expect(rail.getByLabel("Gross commission ($)")).toBeVisible();
      await onlyOpen(commission);
      await history.click();
      await expect(rail.getByText("Example client called about a second office")).toBeVisible();
      await onlyOpen(history);
      await radar.click();
      await expect(rail.getByRole("link", { name: "Example dental permit filed" })).toBeVisible();
      await onlyOpen(radar);
      await page.screenshot({ path: `${shots}/rail-radar-${width}.png` });
      assert.deepEqual(errors, []);
    });
});

test("skipped to-dos open whole inside the plan and read from first to last on a computer and a phone", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [name, deal, count] of [
    ["dense", skippedDeal, 14],
    ["short", shortSkippedDeal, 6],
    ["short", shortLongSkippedDeal, 14],
  ] as const)
    for (const [width, height] of [
      [1440, 900],
      [1280, 800],
      [1440, 1000],
      [390, 844],
    ] as const)
      await t.test(`${count} on a ${name} deal at ${width}x${height}`, async (t) => {
        const { page, errors } = await openDeal(t, browser, deal, { width, height, touch: width === 390 });
        await page.getByRole("button", { name: `${count} skipped` }).press("Enter");
        const list = page.getByRole("list").filter({ hasText: "Example purchase to-do 1" });
        await expect(list).toBeVisible();
        await page.screenshot({ path: `${shots}/skipped-${name}-${count}-${width}x${height}.png` });
        await expect(list).toBeInViewport({ ratio: 1 });
        const plan = await page.getByRole("region", { name: "Deal plan" }).boundingBox();
        const box = await list.boundingBox();
        assert.ok(plan && box);
        assert.ok(box.x >= plan.x && box.x + box.width <= plan.x + plan.width, JSON.stringify({ plan, box }));
        assert.ok(box.y >= plan.y && box.y + box.height <= plan.y + plan.height, JSON.stringify({ plan, box }));
        const rows = list.getByRole("listitem");
        await expect(rows).toHaveCount(count);
        for (const row of [rows.last(), rows.first()]) {
          await row.scrollIntoViewIfNeeded();
          await expect(row).toBeInViewport({ ratio: 1 });
          await expect(row).toContainText("Example client is leasing");
        }
        assert.equal((await overflow(page)).horizontal, 0);
        assert.deepEqual(errors, []);
      });
});

test("one long issue with nothing to open still reads in full from its line on a phone", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page, errors } = await openDeal(t, browser, soleIssueDeal, { width: 390, height: 844, touch: true });
  const bar = page.getByRole("region", { name: "Needs attention" });
  const box = await bar.boundingBox();
  assert.ok(box && box.height <= 48, `one touch row, not ${box?.height}px`);
  await page.screenshot({ path: `${shots}/sole-issue-390.png` });
  const sheet = page.getByRole("dialog", { name: "To review" });
  const opener = bar.getByRole("button", { name: longIssue });
  for (const open of [() => opener.tap(), () => opener.press("Enter")]) {
    await open();
    const row = sheet.getByRole("listitem");
    await expect(row).toHaveText(longIssue);
    await expect(row).toBeInViewport({ ratio: 1 });
    const cut = await row.evaluate((item) =>
      [item, ...item.querySelectorAll("*")].some(
        (node) => node.scrollWidth > node.clientWidth + 1 && node.clientWidth > 0,
      ),
    );
    assert.equal(cut, false, "the whole issue shows");
    await page.screenshot({ path: `${shots}/sole-issue-sheet-390.png` });
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(opener).toBeFocused();
  }
  assert.deepEqual(errors, []);
});

test("the deal header's tabs, facts and signing date never overlap, with all five workspace tabs", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, height] of [
    [1440, 900],
    [1280, 800],
    [1200, 800],
  ] as const)
    for (const [dealId, name] of [
      [siteDeal, "site"],
      [bareDeal, "bare"],
      [separateClientDeal, "separate client"],
    ] as const) {
      if (width === 1200 && dealId !== separateClientDeal) continue;
      await t.test(`${width}x${height} ${name}`, async (t) => {
        const { page } = await openDeal(t, browser, dealId, { width, height });
        const tabs = page.getByRole("tablist", { name: "Deal workspace tabs" }).getByRole("tab");
        await expect(tabs).toHaveText(["Overview", "Plan", "Documents", "Client portal", "Deal Analysis"]);
        const overlap = await page.evaluate(() => {
          const boxes = [
            ...document.querySelectorAll(
              "#workspaceTabs > :not([hidden]), .workspace-facts > div, #workspaceSigning > *",
            ),
          ].map((node) => ({ text: node.textContent?.trim().slice(0, 24), box: node.getBoundingClientRect() }));
          const pairs: string[] = [];
          for (const [index, a] of boxes.entries())
            for (const b of boxes.slice(index + 1)) {
              const across = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
              const down = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
              if (across > 0 && down > 0) pairs.push(`${a.text} × ${b.text}: ${Math.round(Math.min(across, down))}px`);
            }
          return pairs;
        });
        assert.deepEqual(overlap, []);
        assert.deepEqual(
          await page.locator(".workspace-facts").evaluate((facts) => {
            const divider = getComputedStyle(facts, "::before");
            return [divider.inlineSize, divider.blockSize];
          }),
          ["1px", "16px"],
        );
        if (dealId === separateClientDeal) {
          await page.evaluate(() => document.fonts.ready);
          const signing = page.locator("#workspaceSigning .deal-plan-signing-link");
          await expect(signing).toHaveText("Signing expected Feb 15, 2027");
          const clientWidth = await page.locator(".workspace-client dd").evaluate((node) => node.clientWidth);
          assert.ok(clientWidth >= 120, `the separate client has room to read: ${clientWidth}px`);
          await expect(page.locator('[data-fact-tag="phase"] dd')).toHaveText("Prospect", { timeout: 2000 });
          assert.ok(await signing.evaluate((n) => n.scrollWidth <= n.clientWidth), "the signing date reads whole");
          const shortFacts = page.locator(".workspace-facts > div:not(.workspace-client, [data-fact-tag]) > dd");
          await expect(shortFacts).toHaveText(["Lease", "Relocation", "Example North Bay"]);
          assert.deepEqual(
            await shortFacts.evaluateAll((facts) => {
              const edge = document.querySelector("#workspaceFacts")?.getBoundingClientRect().right ?? 0;
              return facts
                .filter(
                  (fact, index) =>
                    fact.clientWidth === 0 ||
                    fact.getBoundingClientRect().right > edge + 0.5 ||
                    (index < facts.length - 1 && fact.scrollWidth > fact.clientWidth) ||
                    (index === facts.length - 1 &&
                      fact.scrollWidth > fact.clientWidth &&
                      getComputedStyle(fact).textOverflow !== "ellipsis"),
                )
                .map((fact) => fact.textContent);
            }),
            [],
            "the short facts read whole and the market stays inside the header",
          );
          if (width === 1440) {
            const market = await shortFacts.last().evaluate((fact) => {
              const label = document.createRange();
              label.selectNodeContents(fact);
              return {
                scrollWidth: fact.scrollWidth,
                clientWidth: fact.clientWidth,
                text: label.getBoundingClientRect().width,
                available: fact.getBoundingClientRect().width,
              };
            });
            assert.ok(
              market.scrollWidth <= market.clientWidth && market.text <= market.available,
              `the market reads whole: ${JSON.stringify(market)}`,
            );
            const edges = await signing.evaluate((link) => {
              const panel = document.querySelector(".dcc-quick");
              if (!panel) throw Error("Missing Overview context panel");
              const text = document.createRange();
              text.selectNodeContents(link);
              return {
                signing: text.getBoundingClientRect().right,
                content: panel.getBoundingClientRect().right - parseFloat(getComputedStyle(panel).paddingInlineEnd),
              };
            });
            assert.ok(Math.abs(edges.signing - edges.content) <= 1.5, JSON.stringify(edges));
          }
          const centers = await page.evaluate(() => {
            const center = (selector: string) => {
              const node = document.querySelector(selector);
              if (!node) throw Error(`Missing workspace header item ${selector}`);
              const box = node.getBoundingClientRect();
              return box.top + box.height / 2;
            };
            return {
              tabs: center("#workspaceTabs"),
              facts: center("#workspaceFacts"),
              status: center("#workspaceStatus"),
            };
          });
          assert.ok(
            [centers.facts, centers.status].every((center) => Math.abs(center - centers.tabs) <= 4),
            `one header row: ${JSON.stringify(centers)}`,
          );
        }
        const header = await page.locator("#workspaceTabs").boundingBox();
        assert.ok(header && header.y + header.height <= 208, "the deal tabs fit in the single-row header");
        if (width >= 1280) {
          assert.deepEqual(await overflow(page, { columns: height >= 900 && dealId !== separateClientDeal }), {
            vertical: 0,
            horizontal: 0,
          });
        } else {
          assert.equal((await overflow(page, { columns: dealId !== separateClientDeal })).horizontal, 0);
        }
      });
    }
});

test("the Ask Doc box spans the three quick-action columns and contains Ask", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page } = await openDeal(t, browser, siteDeal, { width: 1440, height: 900 });
  const controls = page.getByRole("region", { name: "Quick actions" });
  const chips = await controls.locator(".dcc-chip").evaluateAll((buttons) =>
    buttons.map((button) => {
      const { left, right } = button.getBoundingClientRect();
      return { left, right };
    }),
  );
  const [first, second, third] = chips;
  const question = controls.getByRole("textbox", { name: "Ask Doc about this deal" });
  const textarea = await question.boundingBox();
  const ask = await controls.getByRole("button", { name: "Ask", exact: true }).boundingBox();
  assert.ok(first && second && third && textarea && ask);
  assert.ok(first.left < second.left && second.left < third.left);
  const rightInset = textarea.x + textarea.width - ask.x - ask.width;
  const bottomInset = textarea.y + textarea.height - ask.y - ask.height;
  assert.ok(Math.abs(textarea.x - first.left) <= 0.5);
  assert.ok(Math.abs(textarea.x + textarea.width - third.right) <= 0.5, JSON.stringify({ textarea, third }));
  assert.ok(rightInset >= 4 && bottomInset >= 4 && bottomInset <= 6, JSON.stringify({ rightInset, bottomInset }));
  const { right, bottom, lines } = await question.evaluate((node) => {
    const style = getComputedStyle(node);
    const top = parseFloat(style.paddingTop);
    const bottom = parseFloat(style.paddingBottom);
    return {
      right: parseFloat(style.paddingRight),
      bottom,
      lines: (node.scrollHeight - top - bottom) / parseFloat(style.lineHeight),
    };
  });
  assert.ok(right <= 12 && bottom >= ask.height, JSON.stringify({ right, bottom, ask }));
  assert.ok(lines <= 2, `the question fits within two lines: ${lines}`);
});

test("five quick actions fill both desktop and phone rows", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, touch] of [
    [1440, false],
    [320, true],
  ] as const) {
    await t.test(`${width}px`, async (t) => {
      const { page } = await openDeal(t, browser, closedDeal, { width, height: 900, touch });
      const controls = page.getByRole("region", { name: "Quick actions" });
      const chips = controls.locator(".dcc-chip");
      await expect(chips).toHaveCount(5);
      const textarea = await controls.getByRole("textbox").boundingBox();
      const last = await chips.last().boundingBox();
      const previous = await chips.nth(3).boundingBox();
      assert.ok(textarea && last && previous);
      assert.ok(Math.abs(last.x + last.width - textarea.x - textarea.width) <= 1, JSON.stringify({ last, textarea }));
      if (touch) {
        assert.ok(Math.abs(last.x - textarea.x) <= 1 && last.y > previous.y);
      } else {
        assert.ok(last.x > previous.x && Math.abs(last.y - previous.y) <= 1);
        assert.ok(Math.abs(last.width - previous.width) <= 1, JSON.stringify({ last, previous }));
      }
    });
  }
});

test("a deal with three touchpoints and imported notes scrolls inside its context column at 1440×900", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page } = await openDeal(t, browser, separateClientDeal, { width: 1440, height: 900 });
  const context = page.getByRole("complementary", { name: "Deal context" });
  const imported = context.getByRole("button", { name: "3 older notes" });
  await expect(imported).toBeVisible();
  await expect(imported.locator("svg")).toBeVisible();
  await expect(context.locator(".dcc-touch li")).toHaveCount(3);
  await expect(context.getByText("Example client wants six rooms.")).toHaveCount(0);
  await expect(context.getByText("Example layout options discussed")).toBeVisible();
  await expect(context.getByText(/^[4-9] people$/)).toBeVisible();
  await imported.scrollIntoViewIfNeeded();
  await expect(imported).toBeInViewport();
  assert.deepEqual(await overflow(page, { columns: false }), { vertical: 0, horizontal: 0 });
});

test("the desktop right rail has 12px between sections and a hairline between columns", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page } = await openDeal(t, browser, separateClientDeal, { width: 1440, height: 900 });
  const rail = page.getByRole("complementary", { name: "Deal context" });
  const gaps = await rail.locator(":scope > section").evaluateAll((sections) =>
    sections.slice(1).map((section, index) => {
      const previous = sections[index];
      if (!previous) throw Error("Missing previous rail section");
      return section.getBoundingClientRect().top - previous.getBoundingClientRect().bottom;
    }),
  );
  assert.equal(gaps.length, 3);
  assert.ok(
    gaps.every((gap) => Math.abs(gap - 12) <= 1),
    JSON.stringify(gaps),
  );
  const seam = await page.locator(".dcc-body").evaluate((node) => {
    const line = getComputedStyle(node, "::before");
    const token = document.createElement("span");
    token.style.color = "var(--line-1)";
    node.append(token);
    const color = getComputedStyle(token).color;
    token.remove();
    return {
      width: parseFloat(line.inlineSize),
      color: line.backgroundColor,
      expected: color,
      x: node.getBoundingClientRect().right - parseFloat(line.insetInlineEnd),
    };
  });
  const plan = await page.getByRole("region", { name: "Deal plan" }).boundingBox();
  const context = await rail.boundingBox();
  assert.ok(plan && context);
  assert.equal(seam.width, 1);
  assert.equal(seam.color, seam.expected);
  assert.ok(plan.x + plan.width < seam.x && seam.x < context.x, JSON.stringify(seam));
});

test("at 390px all five deal tabs stay on one line with full touch targets", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page } = await openDeal(t, browser, separateClientDeal, { width: 390, height: 844, touch: true });
  const tabs = page.locator("#workspaceTabs");
  await expect(tabs.getByRole("tab")).toHaveText(["Overview", "Plan", "Documents", "Client portal", "Deal Analysis"]);
  const fit = await tabs.getByRole("tab").evaluateAll((items) =>
    items.map((tab) => {
      const { top, height, width } = tab.getBoundingClientRect();
      return { top, height, width };
    }),
  );
  assert.equal(new Set(fit.map(({ top }) => top)).size, 1);
  assert.ok(fit.every(({ width, height }) => width >= 44 && height >= 44));
  const strip = await tabs.boundingBox();
  assert.ok(strip && strip.x + strip.width <= 390);
  assert.equal((await overflow(page)).horizontal, 0);
  const analysis = tabs.getByRole("tab", { name: "Deal Analysis" });
  await analysis.click();
  await expect(analysis).toHaveAttribute("aria-selected", "true");
  const analysisBox = await analysis.boundingBox();
  assert.ok(
    analysisBox && analysisBox.x >= strip.x - 1 && analysisBox.x + analysisBox.width <= strip.x + strip.width + 1,
  );
});

test("the active phase shares the track's baseline on a computer", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, height] of [
    [1280, 640],
    [1280, 720],
    [1440, 900],
  ] as const) {
    await t.test(`${width}x${height}`, async (t) => {
      const { page } = await openDeal(t, browser, negotiatingDeal, { width, height });
      const geometry = await page.locator(".dcc-phase:visible").evaluateAll((tabs) =>
        tabs.map((tab) => {
          const style = getComputedStyle(tab);
          return {
            active: tab.getAttribute("data-state") === "active",
            width: tab.getBoundingClientRect().width,
            bar: tab.querySelector(".dcc-phase-bar")?.getBoundingClientRect().top,
            name: tab.querySelector(".dcc-phase-name")?.getBoundingClientRect().top,
            padding: [style.paddingLeft, style.paddingRight],
          };
        }),
      );
      const [first] = geometry;
      assert.ok(first?.bar !== undefined && first.name !== undefined);
      assert.equal(geometry.length, 6);
      for (const { bar, name, padding } of geometry) {
        assert.ok(bar !== undefined && name !== undefined);
        assert.ok(Math.abs(bar - first.bar) <= 0.5 && Math.abs(name - first.name) <= 0.5, JSON.stringify(geometry));
        assert.deepEqual(padding, first.padding);
        assert.equal(padding[0], padding[1]);
      }
      const widths = geometry.filter((tab) => !tab.active).map((tab) => tab.width);
      const active = geometry.find((tab) => tab.active);
      const widest = Math.max(...widths);
      assert.ok(widths.length > 1 && widest - Math.min(...widths) <= 0.5, JSON.stringify(geometry));
      assert.ok(active && active.width >= widest - 0.5, JSON.stringify(geometry));
    });
  }
});

test("the open step's actions fit above the pane edge on a short laptop", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, height, theme] of [
    [1280, 640, "dark"],
    [1280, 640, "light"],
    [1440, 900, "dark"],
  ] as const)
    await t.test(`${width}x${height} ${theme}`, async (t) => {
      const { page, errors } = await openDeal(t, browser, negotiatingDeal, { width, height, theme });
      const plan = page.locator(".dcc-col.dcc-plan");
      const active = plan.locator('.dcc-step[data-state="active"]');
      const bottom = await plan.evaluate((column) => column.getBoundingClientRect().bottom);
      assert.equal(await plan.evaluate((column) => column.scrollTop), 0);
      for (const name of ["Draft email", "Log update", "Mark done"]) {
        const action = active.getByRole("button", { name, exact: true });
        const actionBottom = await action.evaluate((button) => button.getBoundingClientRect().bottom);
        assert.ok(actionBottom <= bottom, `${name} ends ${actionBottom - bottom}px below the pane`);
      }
      await expect(page.locator(".dcc button.btn-primary:visible")).toHaveText("Draft email");
      const research = page.getByRole("tab", { name: /^Research/ });
      await page.keyboard.press("Tab");
      await research.focus();
      await expect(research).toHaveCSS("outline-offset", "-2px");
      const titleTop = await active.locator(".dcc-strong").evaluate((title) => title.getBoundingClientRect().top);
      const dueTop = await active.locator(".dcc-due").evaluate((due) => due.getBoundingClientRect().top);
      assert.ok(Math.abs(titleTop - dueTop) <= 4, "the owner and due date share the title row");
      if (width === 1440) {
        const nextMove = await active.locator(".dcc-next dd").evaluate((text) => ({
          rects: text.getClientRects().length,
          height: text.scrollHeight,
          line: parseFloat(getComputedStyle(text).lineHeight),
        }));
        assert.equal(nextMove.rects, 1);
        assert.ok(nextMove.height <= nextMove.line * 1.5);
      }
      const phaseMeta = page.locator('.dcc-phase[data-state="active"] > .dcc-phase-meta');
      await expect(phaseMeta).toHaveText(/Day \d+ · \d+ of \d+ done/);
      assert.ok(await phaseMeta.evaluate((text) => text.scrollWidth <= text.clientWidth), "current phase reads whole");

      const innerEdges = await page
        .locator('aside[aria-label="Deal context"] :is(.dcc-ask, .dcc-panel-head)')
        .evaluateAll((nodes) =>
          nodes.map((node) => {
            const { left, right } = node.getBoundingClientRect();
            return { left, right };
          }),
        );
      assert.equal(innerEdges.length, 3);
      const [first, ...others] = innerEdges;
      assert.ok(first);
      for (const { left, right } of others) {
        assert.ok(Math.abs(left - first.left) <= 0.5, "the left edges align");
        assert.ok(Math.abs(right - first.right) <= 0.5, "the right edges align");
      }

      const forecast = page.getByRole("tab", { name: /^Legal/ }).locator(".dcc-phase-meta");
      await expect(forecast).toHaveText("Est. Dec 23");
      assert.ok(await forecast.evaluate((text) => text.scrollWidth <= text.clientWidth));
      assert.deepEqual(await overflow(page, { columns: false }), { vertical: 0, horizontal: 0 });
      assert.deepEqual(errors, []);
    });
});

test("a column cut short by a short laptop shows a hairline at its bottom edge until it is scrolled to the end", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [dealId, width, height, theme] of [
    [denseDeal, 1280, 640, "dark"],
    [denseDeal, 1280, 640, "light"],
    [siteDeal, 1440, 900, "light"],
  ] as const)
    await t.test(`${width}x${height} ${theme}`, async (t) => {
      const { page, errors } = await openDeal(t, browser, dealId, { width, height, theme });
      const fold = (selector: string) =>
        page.locator(selector).evaluate((column) => {
          const style = getComputedStyle(column, "::after");
          const body = column.parentElement?.getBoundingClientRect();
          const box = column.getBoundingClientRect();
          const ink = document.createElement("span");
          ink.style.color = "var(--fg-3)";
          document.body.append(ink);
          const fg3 = getComputedStyle(ink).color;
          ink.remove();
          const near = (a: number, b: number) => Math.abs(a - b) <= 0.5;
          return {
            shown: style.content !== "none" && style.display !== "none",
            scrollable: column.scrollHeight - column.clientHeight > 1,
            height: column.scrollHeight,
            seam: style.borderTopWidth === "1px" && style.borderTopColor === fg3,
            fits:
              !!body &&
              near(body.left + parseFloat(style.left), box.left) &&
              near(body.right - parseFloat(style.right), box.right) &&
              near(body.bottom - parseFloat(style.bottom), box.bottom),
          };
        });
      for (const selector of [".dcc-col.dcc-plan", ".dcc-col:not(.dcc-plan)"]) {
        const rest = await fold(selector);
        if (height === 640 && selector.includes("dcc-plan"))
          assert.ok(rest.scrollable, "each column overflows at 1280x640");
        await expect.poll(async () => (await fold(selector)).shown).toBe(rest.scrollable);
        if (!rest.scrollable) continue;
        const edge = await fold(selector);
        assert.ok(edge.seam && edge.fits, JSON.stringify(edge));
        await page.locator(selector).evaluate((column) => column.scrollTo({ top: column.scrollHeight }));
        await expect.poll(async () => (await fold(selector)).shown).toBe(false);
        assert.equal((await fold(selector)).height, rest.height, "the fold adds no height");
      }
      if (dealId === siteDeal) {
        const soon = page.locator('.dcc-date[data-urgency="soon"]');
        assert.ok(
          await soon.evaluate((tile) => {
            const ink = document.createElement("span");
            ink.style.color = "var(--card-edge)";
            document.body.append(ink);
            const edge = getComputedStyle(ink).color;
            ink.remove();
            return getComputedStyle(tile).boxShadow.includes(edge);
          }),
          "the light date tile has the card edge",
        );
      }
      assert.deepEqual(errors, []);
    });
});

test("on a phone the Command Center stacks in one column with no sideways scroll", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const theme of ["dark", "light"] as const)
    await t.test(theme, async (t) => {
      const { page, errors } = await openDeal(t, browser, diligenceDeal, {
        width: 390,
        height: 844,
        theme,
        touch: true,
      });
      await checkUrgency(page);
      const [plan, rail] = await Promise.all([
        page.getByRole("region", { name: "Deal plan" }).boundingBox(),
        page.getByRole("complementary", { name: "Deal context" }).boundingBox(),
      ]);
      assert.ok(plan && rail);
      assert.ok(rail.y >= plan.y + plan.height - 1, "the context follows the plan");
      const dates = await page.getByRole("region", { name: "Critical dates" }).boundingBox();
      const track = await page.getByRole("tablist", { name: "Phases" }).boundingBox();
      assert.ok(dates && track && dates.y < track.y, "critical dates come before the phase path");
      const heading = await page.getByRole("heading", { name: "Where we stand" }).boundingBox();
      const edit = await page.getByRole("button", { name: "Edit details" }).boundingBox();
      assert.ok(heading && edit && heading.y >= edit.y && heading.y + heading.height <= edit.y + edit.height);
      assert.ok(heading.x + heading.width <= edit.x);
      const nextMove = page.locator(".dcc-step[data-state=active] .dcc-next dd");
      assert.ok(await nextMove.evaluate((text) => text.scrollWidth <= text.clientWidth));
      assert.equal((await overflow(page)).horizontal, 0);
      await page.screenshot({ path: `${shots}/phone-${theme}.png`, fullPage: true });
      const tabs = await page.locator("#workspaceTabs").boundingBox();
      const overview = await page.locator("#workspace-overview .dcc").boundingBox();
      assert.ok(tabs && overview && overview.y >= tabs.y + tabs.height + 8);
      await page.getByRole("button", { name: "All activity" }).click();
      const activity = page.getByRole("dialog", { name: "Activity" });
      await expect(activity.getByRole("group", { name: "Activity filter" })).toBeVisible();
      assert.equal((await overflow(page)).horizontal, 0);
      assert.deepEqual(errors, []);
    });
  await t.test("Negotiating phase path", async (t) => {
    const { page, errors } = await openDeal(t, browser, negotiatingDeal, { width: 390, height: 844, touch: true });
    const phases = page.getByRole("tablist", { name: "Phases" });
    await expect(phases.getByRole("tab").locator(".dcc-phase-name")).toHaveText(
      ["Research", "Site Selection", "Negotiating", "Legal", "Due Diligence", "Closing"],
      { timeout: 2000 },
    );
    await phases.getByRole("tab", { name: /^Negotiating/ }).tap();
    const sheet = page.getByRole("dialog", { name: "Playbook steps" });
    await expect(sheet.getByRole("heading", { name: /^Research/ })).toBeVisible();
    await sheet.getByRole("button", { name: "Close", exact: true }).tap();
    assert.equal((await overflow(page)).horizontal, 0);
    const record = page.locator("#recordPanel");
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      assert.ok(await record.evaluate((panel) => panel.scrollWidth <= panel.clientWidth), `${width}px record panel`);
      const checks = await phases.locator(".dcc-check").evaluateAll((nodes) =>
        nodes.map((node) => {
          const part = node.closest(".dcc-phase-part");
          return {
            top: node.getBoundingClientRect().top - (part?.getBoundingClientRect().top ?? 0),
            lines: part ? part.getBoundingClientRect().height / parseFloat(getComputedStyle(part).lineHeight) : 0,
          };
        }),
      );
      assert.equal(checks.length, 2);
      assert.ok(
        checks.every(({ top, lines }) => Math.abs(top) <= 1 && Math.abs(lines - 1) <= 0.05),
        JSON.stringify(checks),
      );
      if (width === 390) {
        const heading = await page.getByRole("heading", { name: "Where we stand" }).boundingBox();
        const updated = await page.getByText(/^No new notes or events since /).boundingBox();
        assert.ok(heading && updated);
        assert.ok(
          updated.y >= heading.y + heading.height && Math.abs(updated.x - heading.x) <= 1,
          JSON.stringify({ heading, updated }),
        );
        const wrapped = await phases
          .locator(".dcc-phase-name")
          .evaluateAll((nodes) =>
            nodes
              .filter((node) => node.getBoundingClientRect().height > parseFloat(getComputedStyle(node).lineHeight) + 2)
              .map((node) => node.textContent),
          );
        assert.deepEqual(wrapped, [], "390px phase titles stay on one line");
      }
      const parts = phases.locator(".dcc-phase[data-state=active] .dcc-phase-part");
      await expect(parts).toHaveText([/^Day \d+$/, /^\d+ of \d+ done$/]);
      assert.ok(
        await parts.evaluateAll((nodes) =>
          nodes.every((node) => node.getClientRects().length === 1 && node.scrollWidth <= node.clientWidth),
        ),
        `${width}px phase metadata fits one line per part`,
      );
      assert.deepEqual(
        await phases
          .locator(".dcc-phase-name, .dcc-phase-meta")
          .evaluateAll((nodes) =>
            nodes.filter((node) => node.scrollWidth > node.clientWidth).map((node) => node.textContent),
          ),
        [],
        `${width}px phase labels fit`,
      );
    }
    assert.deepEqual(errors, []);
  });
  await t.test("dots sit between short facts and never dangle", async (t) => {
    const { page } = await openDeal(t, browser, separateClientDeal, { width: 390, height: 844, touch: true });
    const facts = page.locator(".workspace-facts > div:not([data-fact-tag], .workspace-client)");
    await expect(facts.locator("dd")).toHaveText(["Lease", "Relocation", "Example North Bay"]);
    assert.deepEqual(
      await facts.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node, "::after").content)),
      ["none", "none", "none"],
    );
    assert.deepEqual(
      await facts.evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node, "::before").content)),
      ["none", '"·" / ""', '"·" / ""'],
    );
    const strip = page.locator("#workspaceFacts");
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(strip).toHaveCSS("overflow-x", "clip");
      const starts = await facts.evaluateAll((nodes) => {
        const strip = document.querySelector("#workspaceFacts");
        if (!strip) throw Error("Missing facts strip");
        const left = strip.getBoundingClientRect().left;
        return nodes
          .filter((node) => Math.abs(node.getBoundingClientRect().left - left) <= 1)
          .map((node) => {
            const dot = getComputedStyle(node, "::before");
            return dot.content === "none" || node.getBoundingClientRect().left - parseFloat(dot.inlineSize) < left;
          });
      });
      if (width === 320) assert.ok(starts.length > 0, "a plain fact wraps to the left edge");
      assert.ok(starts.every(Boolean), `${width}px line-start dots stay outside the strip`);
    }
  });
});

test("a long Last note reads in full with its date on a phone and keeps two lines on a computer", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, height, theme, touch, clamp] of [
    [390, 844, "dark", true, "none"],
    [390, 844, "light", true, "none"],
    [1440, 900, "dark", false, "2"],
  ] as const) {
    await t.test(`${width} ${theme}`, async (t) => {
      const { page, errors } = await openDeal(t, browser, longNoteDeal, { width, height, theme, touch });
      const note = page
        .getByRole("region", { name: "Where we stand" })
        .locator(".dcc-lines > div", { has: page.getByText("Last note", { exact: true }) })
        .locator("dd");
      await expect(note).toHaveText(
        "Example client prefers the ground floor for stroller access; Suite 210 has an elevator next to the entry · Nov 30",
      );
      const shape = await note.evaluate((node) => ({
        clamp: getComputedStyle(node).webkitLineClamp,
        cut: node.scrollHeight > node.clientHeight + 1,
      }));
      assert.equal(shape.clamp, clamp);
      if (touch) {
        assert.equal(shape.cut, false, "the whole note and its date show");
        assert.equal((await overflow(page)).horizontal, 0);
      }
      assert.deepEqual(errors, []);
    });
  }
});

test("a read without plan, people or offers still shows a calm Command Center", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page, errors } = await openDeal(t, browser, bareDeal, { width: 1280, height: 800 });
  const stand = page.getByRole("region", { name: "Where we stand" });
  await expect(stand.getByText("No open step", { exact: true })).toBeVisible();
  const plan = page.getByRole("region", { name: "Deal plan" });
  assert.equal(await page.getByRole("region", { name: "Critical dates" }).count(), 0);
  assert.equal(
    await stand.evaluate((element) => getComputedStyle(element).borderTopRightRadius),
    await stand.evaluate((element) => getComputedStyle(element).borderTopLeftRadius),
  );
  assert.equal((await stand.boundingBox())?.width, (await plan.getByRole("tablist").boundingBox())?.width);
  await expect(page.getByText("No contacts.", { exact: true })).toBeVisible();
  await expect(page.getByText("None linked", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Touchpoints" }).getByText("None yet.", { exact: true })).toBeVisible();
  assert.deepEqual(await overflow(page), { vertical: 0, horizontal: 0 });
  assert.deepEqual(errors, []);
});

test("the Command Center's actions reach the deal's real handlers", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page, writes, errors } = await openDeal(t, browser, siteDeal, { width: 1440, height: 900 });
  const plan = page.getByRole("region", { name: "Deal plan" });

  await t.test("Mark done ends the open step and reads the deal again", async () => {
    await plan.getByRole("button", { name: "Mark done" }).click();
    await expect(page.locator("#detailStepStatus")).toHaveText("Step marked done.");
    assert.deepEqual(writes.at(-1)?.[0], `/api/engine/next-steps/${stepId}/end`);
    assert.partialDeepStrictEqual(writes.at(-1)?.[1], { resolution: "done", base_version: 3 });
  });

  await t.test("Edit opens the deal's details with its critical dates", async () => {
    await page.getByRole("button", { name: "Edit details" }).click();
    const dialog = page.getByRole("dialog", { name: "Deal details" });
    await expect(dialog.getByRole("region", { name: "Critical dates" })).toBeVisible();
    await expect(dialog.getByLabel("Owner")).toHaveValue("joe");
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(dialog).toBeHidden();
  });

  await t.test("Log update and Add note open the note box", async () => {
    for (const name of ["Log update", "Add note"]) {
      await page.getByRole("button", { name, exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Log update" });
      await expect(dialog.getByRole("textbox", { name: "Deal note" })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
    }
  });

  await t.test("Park deal opens the park dialog", async () => {
    await page.getByRole("button", { name: "Park deal" }).click();
    const dialog = page.getByRole("dialog", { name: "Park deal" });
    await expect(dialog.getByLabel("Park reason")).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
  });

  await t.test("Review calls opens the full-screen call review", async () => {
    await page.getByRole("button", { name: "Review calls" }).click();
    await expect(page.locator("#callReviewDialog")).toHaveJSProperty("open", true);
    await page.locator("#callReviewClose").click();
  });

  await t.test("All activity opens a dialog and Compare LOIs opens Deal Analysis", async () => {
    await page.getByRole("button", { name: "All activity" }).click();
    const activity = page.getByRole("dialog", { name: "Activity" });
    await expect(activity).toBeVisible();
    await activity.getByRole("button", { name: "Close", exact: true }).click();
    await plan.getByRole("button", { name: "Compare LOIs" }).click();
    await expect(page.getByRole("tab", { name: "Deal Analysis" })).toHaveAttribute("aria-selected", "true");
    await page.getByRole("tab", { name: "Overview" }).click();
  });

  await t.test("an Ask Doc chip types its request into Doc beside the deal and sends nothing", async () => {
    const posts = writes.length;
    await page.getByRole("button", { name: "Call prep" }).click();
    const panel = page.locator("#docCompanion");
    await expect(panel.getByLabel("Question for Doc")).toHaveValue("Prep me for my next call on this deal.");
    await expect(plan).toBeVisible();
    assert.equal(writes.length, posts, "nothing is sent until Enter");
  });

  await t.test("Open full Ask Doc keeps the typed question", async () => {
    const posts = writes.length;
    await page.locator("#docCompanion").getByRole("link", { name: "Open full Ask Doc" }).click();
    await page.waitForURL(`**/doc-chats?deal=${siteDeal}*`);
    await expect(page.getByLabel("Question for Doc")).toHaveValue("Prep me for my next call on this deal.");
    assert.equal(writes.length, posts);
  });
  assert.deepEqual(errors, []);
});

test("Park deal and Revive appear when the board lands after the deal", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const { width, height, touch } of [
    { width: 1440, height: 900, touch: false },
    { width: 390, height: 844, touch: true },
  ]) {
    for (const { name, deal } of [
      { name: "Park deal", deal: siteDeal },
      { name: "Revive", deal: parkedDeal },
    ]) {
      await t.test(`${name} at ${width}px`, async (t) => {
        const board = Promise.withResolvers<void>();
        t.after(() => board.resolve());
        const { page, errors } = await openDeal(
          t,
          browser,
          deal,
          { width, height, touch },
          undefined,
          async (deals) => {
            await board.promise;
            return deals;
          },
        );
        const overview = page.getByRole("tabpanel", { name: "Overview" });
        const park = overview.getByRole("button", { name: "Park deal", exact: true });
        const revive = overview.getByRole("button", { name: "Revive", exact: true });
        await expect(park).toHaveCount(0);
        await expect(revive).toHaveCount(0);
        board.resolve();
        await expect(park).toBeVisible();
        await park.click();
        if (name === "Revive") await expect(revive).toBeFocused();
        else {
          await expect(revive).toHaveCount(0);
          await expect(page.getByRole("dialog", { name }).getByLabel("Park reason")).toBeVisible();
        }
        assert.deepEqual(errors, []);
      });
    }
  }
});

test("a deal joining the board keeps the park note a partner is writing", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  let joined = false;
  const { page } = await openDeal(t, browser, siteDeal, { width: 1440, height: 900 }, undefined, (deals) =>
    joined ? deals : [],
  );
  await page.getByRole("button", { name: "Park deal", exact: true }).click();
  const note = page.getByRole("dialog", { name: "Park deal" }).getByRole("textbox");
  await note.fill("Example client is traveling");
  joined = true;
  await page.evaluate(() => {
    for (const value of ["hidden", "visible"]) {
      Object.defineProperty(document, "visibilityState", { configurable: true, value });
      document.dispatchEvent(new Event("visibilitychange"));
    }
  });
  await expect(page.locator("#kanban .kanban-card").first()).toBeAttached();
  await expect(note).toBeVisible();
  await expect(note).toHaveValue("Example client is traveling");
});

test("the client requirements Market menu shows its arrow", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const width of [1440, 820, 390]) {
    for (const theme of ["light", "dark"] as const) {
      await t.test(`${width}px ${theme}`, async (t) => {
        const { page } = await openDeal(t, browser, siteDeal, { width, height: 900, theme, touch: width < 1440 });
        await page.getByRole("tab", { name: "Plan" }).click();
        await page.getByText("Add client requirements", { exact: true }).click();
        const market = page.getByRole("combobox", { name: /^Market/ });
        await expect(market).toBeEnabled();
        const arrow = await market.evaluate((select) => {
          const primitive = document.createElement("select");
          primitive.className = "v2-field";
          document.body.append(primitive);
          const read = (node: Element) => {
            const style = getComputedStyle(node);
            const { backgroundImage, backgroundRepeat, backgroundPosition, backgroundSize, paddingInlineEnd } = style;
            return { backgroundImage, backgroundRepeat, backgroundPosition, backgroundSize, paddingInlineEnd };
          };
          const styles = { shown: read(select), primitive: read(primitive) };
          primitive.remove();
          return styles;
        });
        assert.match(arrow.primitive.backgroundImage, /^url\("data:image\/svg/);
        assert.deepEqual(arrow.shown, arrow.primitive);
        await market.scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${shots}/market-menu-${width}-${theme}.png` });
      });
    }
  }
});

test("Mark done on a workflow to-do opens its card, or Plan when the workflow is not current", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  await t.test("workflow to-do", async (t) => {
    const { page, writes } = await openDeal(t, browser, workflowDeal, { width: 1440, height: 900 });
    const posts = writes.length;
    await page.getByRole("region", { name: "Deal plan" }).getByRole("button", { name: "Mark done" }).click();
    await expect(page.locator("dialog.workflow-card")).toHaveJSProperty("open", true);
    assert.equal(writes.length, posts, "the card asks before anything saves");
  });
  await t.test("no current workflow", async (t) => {
    const { page } = await openDeal(t, browser, todoDeal, { width: 1440, height: 900 });
    await page.getByRole("region", { name: "Deal plan" }).getByRole("button", { name: "Mark done" }).click();
    await expect(page.getByRole("tab", { name: "Plan" })).toHaveAttribute("aria-selected", "true");
  });
});

test("a completed to-do opens its result, attribution and evidence and returns focus on Escape", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page, writes, errors } = await openDeal(t, browser, resultDeal, { width: 1440, height: 900 });
  const playbook = page.getByRole("tabpanel", { name: "Due Diligence playbook" });
  await playbook.getByRole("button", { name: /^6 done/ }).click();
  await expect(playbook.locator(".dcc-result")).toHaveText(savedResult.result_summary);
  const opener = playbook.locator('[data-workflow-todo="due_diligence_5"]');
  await opener.click();
  const card = page.getByRole("dialog", { name: finishedResultTitle });
  await expect(card.getByText(/^Complete ·/)).toBeVisible();
  const result = card.getByRole("region", { name: "Result" });
  await expect(result.getByText("Joe · Dec 4, 2026", { exact: true })).toBeVisible();
  await expect(result.getByText(savedResult.result_summary, { exact: true })).toBeVisible();
  await expect(result.locator(".workflow-detail")).toHaveText(/sink\.\nLeave room/, { useInnerText: true });
  await expect(card.locator(".workflow-evidence li")).toHaveText([`Call report · Nov 14 ${callEvidence.detail}`]);
  await page.keyboard.press("Escape");
  await expect(card).toBeHidden();
  await expect(opener).toBeFocused();

  await playbook.getByRole("button", { name: "Back to active" }).click();
  const emailResult = playbook.locator('[data-workflow-todo="due_diligence_8"]');
  await emailResult.click();
  const evidence = page.locator("dialog.workflow-card");
  await expect(evidence.getByText("From email", { exact: true })).toBeVisible();
  await expect(evidence.getByText("Partial progress. Completion still needs proof.")).toBeVisible();
  await expect(evidence.locator(".workflow-evidence li")).toContainText("The utilities are accessible.");
  await expect(evidence.locator(".workflow-evidence li")).toContainText("Playbook v2");
  await page.keyboard.press("Escape");
  assert.deepEqual(
    writes.filter(([path]) => path.startsWith(workflowWritePath)),
    [],
  );
  assert.deepEqual(errors, []);
});

test("adding and editing a workflow result posts only changed fields, including clears", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page, writes, errors } = await openDeal(t, browser, resultDeal, { width: 1440, height: 900 });
  await page.locator('.dcc-playbook [data-workflow-todo="due_diligence_7"]').click();
  const card = page.locator("dialog.workflow-card");
  await card.getByRole("button", { name: "Add result" }).click();
  const form = card.getByRole("form", { name: "Result" });
  const save = form.getByRole("button", { name: "Save result", exact: true });
  await expect(save).toBeDisabled();
  await form.getByLabel("Summary").fill("Example package assembled");
  await save.click();
  await expect(card.getByText("Example package assembled", { exact: true })).toBeVisible();

  await card.getByRole("button", { name: "Edit result" }).click();
  await expect(form.getByRole("button", { name: "Save and complete" })).toHaveCount(0);
  await save.click();
  await expect(form).toBeHidden();
  await card.getByRole("button", { name: "Edit result" }).click();
  await form.getByLabel("Summary").clear();
  await form.getByLabel("Details").fill("Example package sent.\nKeep a copy on file.");
  await save.click();
  await expect(card.locator(".workflow-detail")).toHaveText("Example package sent. Keep a copy on file.");
  const results = writes.filter(([path]) => path === `${workflowWritePath}due_diligence_7/result`);
  assert.equal(results.length, 2);
  assert.partialDeepStrictEqual(results[0]?.[1], { result_summary: "Example package assembled" });
  assert.ok(results[0]?.[1] && !Object.hasOwn(results[0][1], "result_detail"));
  assert.partialDeepStrictEqual(results[1]?.[1], {
    result_summary: null,
    result_detail: "Example package sent.\nKeep a copy on file.",
  });
  assert.deepEqual(errors, []);
});

test("Mark complete posts without a result and Save and complete posts the new result", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page, writes, errors } = await openDeal(t, browser, resultDeal, { width: 1440, height: 900 });
  const card = page.locator("dialog.workflow-card");
  await page.locator('.dcc-playbook [data-workflow-todo="due_diligence_7"]').click();
  await card.getByRole("button", { name: "Mark complete" }).click();
  await expect(card.getByText(/^Complete ·/)).toBeVisible();
  await page.keyboard.press("Escape");
  await page.locator('.dcc-playbook [data-workflow-todo="due_diligence_6"]').click();
  await card.getByRole("button", { name: "Add result" }).click();
  await card.getByLabel("Summary").fill("Example quote accepted");
  await card.getByRole("button", { name: "Save and complete" }).click();
  await expect(card.getByText(/^Complete ·/)).toBeVisible();
  await expect(card.getByText("Example quote accepted", { exact: true })).toBeVisible();
  const complete = writes.filter(([path]) => path.startsWith(workflowWritePath));
  assert.deepEqual(
    complete.map(([path]) => path),
    [`${workflowWritePath}due_diligence_7/complete`, `${workflowWritePath}due_diligence_6/complete`],
  );
  const first = complete[0]?.[1];
  assert.ok(first && !Object.hasOwn(first, "result_summary") && !Object.hasOwn(first, "result_detail"));
  assert.partialDeepStrictEqual(complete[1]?.[1], { result_summary: "Example quote accepted" });
  assert.deepEqual(errors, []);
});

test("workflow results fit the listing, sheet and card on phones and computers", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, height] of [
    [390, 844],
    [1280, 800],
    [1440, 900],
  ] as const)
    for (const theme of ["dark", "light"] as const)
      await t.test(`${width}x${height} ${theme}`, async (t) => {
        const touch = width === 390;
        const { page, errors } = await openDeal(t, browser, resultDeal, { width, height, theme, touch });
        const playbook = page.getByRole("tabpanel", { name: "Due Diligence playbook" });
        await playbook.getByRole("button", { name: /^6 done/ }).click();
        await expect(playbook.locator(".dcc-result")).toBeVisible();
        assert.equal((await overflow(page)).horizontal, 0);
        await playbook.getByRole("button", { name: "Due Diligence playbook" }).click();
        const sheet = page.getByRole("dialog", { name: "Playbook steps" });
        await expect(sheet.locator(".dcc-result").first()).toBeVisible();
        assert.equal((await overflow(page)).horizontal, 0);
        await sheet.getByRole("button", { name: finishedResultTitle }).click();
        const card = page.getByRole("dialog", { name: finishedResultTitle });
        await expect(card).toBeVisible();
        assert.equal((await overflow(page)).horizontal, 0);
        assert.ok(await card.evaluate((node) => node.scrollWidth <= node.clientWidth));
        if (touch) {
          const targets = page.locator(".dcc-open:visible, .workflow-card button:visible");
          assert.deepEqual(
            await targets.evaluateAll((nodes) =>
              nodes.filter((node) => node.getBoundingClientRect().height < 44).map((node) => node.textContent),
            ),
            [],
          );
        }
        assert.deepEqual(errors, []);
      });
});

test("Where we stand lists extra steps and keeps distinct issues in Negotiating", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page } = await openDeal(t, browser, negotiatingDeal, { width: 1440, height: 900 });
  const stand = page.getByRole("region", { name: "Where we stand" });
  await expect(stand.locator(".dcc-lines dt").first()).toHaveText("Next steps");
  assert.ok((await stand.locator(".dcc-lines dd").first().locator("li").count()) > 1);
  const attention = stand.getByRole("region", { name: "Needs attention" });
  await expect(attention).toContainText("Build-out scope needs the contractor's sign-off");
  await attention.getByRole("button", { name: "2 to review" }).click();
  await expect(page.getByRole("dialog", { name: "To review" }).getByRole("listitem")).toHaveText([
    "Build-out scope needs the contractor's sign-off",
    "Waiting on Example Elena Agent · Landlord's broker · Answer on the free-rent counter",
  ]);
  await page.keyboard.press("Escape");
  const who = stand.locator(".dcc-next-who");
  await expect(who.first()).toContainText("Dell · due Dec 11");
  assert.deepEqual(
    await who.evaluateAll((nodes) => nodes.filter((node) => node.scrollWidth > node.clientWidth).length),
    0,
    "who and when are never cut off",
  );
});

test("Where we stand is labelled shorthand with no phase paragraph and no visit banner", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page, errors } = await openDeal(t, browser, siteDeal, { width: 1440, height: 900 });
  const stand = page.getByRole("region", { name: "Where we stand" });
  await expect(stand.locator("dt")).toHaveText(["Last note"], { timeout: 2000 });
  const note = stand.locator(".dcc-lines > div", { has: page.getByText("Last note", { exact: true }) }).locator("dd");
  await expect(note).toHaveText("Example client wants six rooms · Nov 30");
  assert.ok((await note.textContent())?.includes("Nov\u00A030"));
  const active = page.locator(".dcc-phase[data-state=active]");
  const playbook = page.getByRole("tabpanel", { name: "Site Selection playbook" });
  await expect(playbook.getByText("3 of 8 to-dos done · 1 next step", { exact: true })).toBeVisible();
  await expect(playbook.getByRole("button", { name: "Mark done" })).toBeVisible();
  const meta = await active.locator(".dcc-phase-meta").textContent();
  const [, done, total] = meta?.match(/(\d+) of (\d+) done/) ?? [];
  const bar = await active.locator(".dcc-phase-bar").evaluate((node) => ({
    fill: parseFloat(getComputedStyle(node, "::before").width),
    width: node.getBoundingClientRect().width,
  }));
  assert.ok(Math.abs(bar.fill - (bar.width * Number(done)) / Number(total)) <= 1, `bar matches ${meta}`);
  const tint = () => active.evaluate((node) => getComputedStyle(node).backgroundColor);
  const rest = await tint();
  await active.hover();
  await expect.poll(tint).not.toBe(rest);
  const hover = await tint();
  await page.mouse.down();
  await expect.poll(tint).not.toBe(hover);
  await page.mouse.move(0, 0);
  await page.mouse.up();
  await page.getByRole("tab", { name: /^Research/ }).click();
  await expect(stand.locator("dt")).toHaveText(["Next step", "Last note"]);
  await expect(stand.locator(".dcc-lines dd").first()).toHaveText(
    "Review the example landlord counter · Due soon, Joe · due Dec 9",
  );
  await expect(stand).not.toContainText(/phase/i);
  await expect(page.getByText("Since your last visit")).toHaveCount(0);
  await expect(page.locator(".since-last-visit")).toHaveCount(0);
  assert.deepEqual(errors, []);
});

test("an upcoming playbook shows preparation included with its finished milestone", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page } = await openDeal(t, browser, completedUpcomingDeal, { width: 1440, height: 900 });
  await page
    .getByRole("tablist", { name: "Phases" })
    .getByRole("tab", { name: /^Negotiating/ })
    .click();
  const playbook = page.getByRole("tabpanel", { name: "Negotiating playbook" });
  await expect(playbook.getByText("3 of 3 to-dos done", { exact: true })).toBeVisible();
  await expect(playbook.getByText("No steps yet.", { exact: true })).toHaveCount(0);
  await playbook.getByRole("button", { name: /^3 done/ }).click();
  await expect(playbook.getByText("Example final terms", { exact: true })).toBeVisible();
  await expect(playbook.getByText("Included with Example letter of intent", { exact: true })).toBeVisible();
});

test("a lost deal keeps completed work and open actions visible without forecasting unused phases", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page } = await openDeal(t, browser, lostDeal, { width: 1440, height: 900 });
  const track = page.getByRole("tablist", { name: "Phases" });
  await expect(track.getByRole("tab", { name: /^Research/ })).toContainText("Done Oct 20");
  const site = track.getByRole("tab", { name: /^Site Selection/ });
  await expect(site).toContainText("3 of 8 done");
  await expect(track.getByRole("tab", { name: /^Closing/ })).not.toContainText(/\bDone\b|Est\./);
  await site.click();
  const playbook = page.getByRole("tabpanel", { name: "Site Selection playbook" });
  await expect(playbook.getByText("After Research")).toHaveCount(0);
  await playbook.getByRole("button", { name: "Site Selection playbook" }).click();
  const sheet = page.getByRole("dialog", { name: "Playbook steps" });
  await expect(sheet.getByText("Example requirements review", { exact: true })).toBeVisible();
  await expect(sheet.getByText("Review the example landlord counter", { exact: true })).toBeVisible();
});

test("every playbook step opens in a scrolling sheet from the heading, +N more, or the current phase", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const theme of ["dark", "light"] as const)
    await t.test(theme, async (t) => {
      const { page, errors } = await openDeal(t, browser, diligenceDeal, { width: 1440, height: 900, theme });
      const sheet = page.getByRole("dialog", { name: "Playbook steps" });
      const plan = page.getByRole("region", { name: "Deal plan" });
      for (const open of [
        () => plan.getByRole("button", { name: "Due Diligence playbook" }).click(),
        () => plan.getByRole("button", { name: /^\+\d+ more steps$/ }).click(),
        () => plan.getByRole("tab", { name: /Due Diligence/ }).click(),
      ]) {
        await open();
        await expect(sheet).toBeVisible();
        await expect(sheet.getByRole("heading", { level: 3 })).toHaveText([
          /^Research/,
          /^Site Selection/,
          /^Negotiating/,
          /^Legal/,
          /^Due Diligence/,
          /^Closing/,
        ]);
        const diligence = sheet.getByRole("region", { name: /^Due Diligence/ });
        for (const label of diligenceLabels) await expect(diligence.getByText(label, { exact: true })).toBeVisible();
        assert.deepEqual(await overflow(page), { vertical: 0, horizontal: 0 }, "the page itself never scrolls");
        const fit = await sheet.evaluate((node) => ({
          scrolls: getComputedStyle(node.querySelector(".dcc-drawer-body") ?? node).overflowY,
          inside: node.getBoundingClientRect().bottom <= innerHeight,
        }));
        assert.deepEqual(fit, { scrolls: "auto", inside: true }, "the sheet fits the screen and scrolls inside itself");
        await page.keyboard.press("Escape");
        await expect(sheet).toBeHidden();
      }
      await page.screenshot({ path: `${shots}/steps-${theme}.png` });
      assert.deepEqual(errors, []);
    });
});

test("every property shows with live offers first, and contacts display together", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page, errors } = await openDeal(t, browser, siteDeal, { width: 1440, height: 900 });
  const offers = page.getByRole("region", { name: "Properties and offers" });
  await expect(offers.locator(".dcc-offer .dcc-offer-top .dcc-strong")).toHaveText([
    "Example Plaza",
    "Sample Commons",
    "Sample Tower",
    "300 Example Court",
  ]);
  await expect(offers).not.toContainText("not shown");
  await expect(offers.locator(".dcc-offer-place")).toHaveText([
    "100 Example Way",
    "200 Sample Road",
    "400 Sample Street",
  ]);
  for (const card of await offers.locator(".dcc-offer").all()) {
    const name = card.locator(".dcc-strong");
    const place = card.locator(".dcc-offer-place");
    const rent = card.locator(".dcc-big");
    const nameBounds = await name.boundingBox();
    assert.ok(nameBounds);
    if (await place.count()) {
      const placeBounds = await place.boundingBox();
      assert.ok(placeBounds && placeBounds.y >= nameBounds.y + nameBounds.height - 0.5, "the address has its own line");
      assert.ok(await place.evaluate((node) => node.scrollWidth <= node.clientWidth), "the address is fully visible");
    }
    if (await rent.count()) {
      const rentBounds = await rent.boundingBox();
      assert.ok(rentBounds && Math.abs(rentBounds.y - nameBounds.y) < 4, "rent and name share a line");
    }
    if (await card.isEnabled()) {
      assert.notEqual(
        await card.evaluate((node) => getComputedStyle(node).boxShadow),
        "none",
        "a resting card has an edge",
      );
    }
  }
  const offer = offers.locator(".dcc-offer:is([data-tag=active], [data-tag=accepted])").first();
  const outline = () => offer.evaluate((node) => getComputedStyle(node).outlineStyle);
  assert.equal(await outline(), "none", "resting offer");
  await offer.hover();
  assert.equal(await outline(), "none", "hovered offer");
  await page.mouse.down();
  assert.equal(await outline(), "none", "pressed offer");
  await page.mouse.move(0, 0);
  await page.mouse.up();
  await offer.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(offer).toBeFocused();
  await expect(offer).toHaveCSS("outline-style", "solid");
  await expect(offer).toHaveCSS("outline-width", "2px");
  await expect(offer).toHaveCSS("outline-offset", "-2px");

  const contacts = page.getByRole("region", { name: "Contacts" });
  await expect(contacts.locator(".dcc-contact")).toHaveCount(7);
  await expect(contacts.getByRole("button", { name: /more/ })).toHaveCount(0);
  assert.deepEqual(errors, []);
});

test("Call and Email open outside the app and never replace its tab", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page, errors } = await openDeal(t, browser, siteDeal, { width: 1440, height: 900 });
  const contacts = page.getByRole("region", { name: "Contacts" });
  const ways = contacts.locator("a.dcc-way");
  assert.ok((await ways.count()) > 0);
  for (const way of await ways.all()) {
    await expect(way).toHaveAttribute("target", "_blank");
    await expect(way).toHaveAttribute("rel", "noopener noreferrer");
  }
  const url = page.url();
  const popup = page
    .context()
    .waitForEvent("page", { timeout: 2000 })
    .catch(() => null);
  await contacts.getByRole("link", { name: /^Call Example Pat Doctor/ }).click();
  await (await popup)?.close();
  assert.equal(page.url(), url, "the deal stays in its tab");
  await expect(page.getByRole("region", { name: "Deal plan" })).toBeVisible();
  assert.deepEqual(errors, []);
});

test("contact shortcuts are square icon links with accessible names", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, size, touch] of [
    [1440, 32, false],
    [390, 44, true],
  ] as const) {
    await t.test(`${width}px`, async (t) => {
      const { page } = await openDeal(t, browser, siteDeal, { width, height: 900, touch });
      const contacts = page.getByRole("region", { name: "Contacts" });
      for (const [name, scheme] of [
        ["Call Example Pat Doctor at +1 (202) 555-0101 ext 205", "tel:+12025550101;ext=205"],
        ["Email Example Pat Doctor", "mailto:pat@example.com"],
      ] as const) {
        const way = contacts.getByRole("link", { name });
        await expect(way).toHaveAttribute("href", scheme);
        await expect(way).toHaveAttribute("title", name);
        await expect(way).toHaveText("");
        const box = await way.boundingBox();
        assert.ok(box && box.width === box.height && box.width >= size, JSON.stringify(box));
        const icon = await way.locator("svg").boundingBox();
        assert.ok(icon && icon.width === 16 && icon.height === 16, JSON.stringify(icon));
      }
      const pat = contacts.locator(".dcc-contact", { hasText: "Example Pat Doctor" });
      await expect(pat.locator(".dcc-caption")).toHaveText(/ · ext\. 205$/);
      await expect(pat.getByText("ext. 205")).toBeVisible();
      await expect(contacts.locator(".dcc-contact", { hasText: "Sample Avery Agent" })).not.toContainText("ext.");
      assert.equal((await overflow(page, { columns: false })).horizontal, 0, "nothing scrolls sideways");
      await contacts.screenshot({ path: `${shots}/contact-extension-${width}.png` });
    });
  }
});

test("a contact's whole extension shows beside a role that runs out of room", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, touch] of [
    [1440, false],
    [390, true],
  ] as const) {
    await t.test(`${width}px`, async (t) => {
      const { page, errors } = await openDeal(t, browser, extensionDeal, { width, height: 900, touch });
      const contacts = page.getByRole("region", { name: "Contacts" });
      for (const name of ["Sample Builders", "Sample Site Review"]) {
        const ext = contacts.locator(".dcc-contact", { hasText: name }).locator(".dcc-ext");
        await expect(ext).toContainText("ext. 991234");
        const fit = await ext.evaluate((node) => {
          const caption = node.parentElement;
          const text = document.createRange();
          if (caption) text.selectNodeContents(caption);
          return {
            clipped: node.scrollWidth > node.clientWidth,
            lines: new Set([...text.getClientRects()].map((line) => line.top)).size,
            right: node.getBoundingClientRect().right,
            edge: caption?.getBoundingClientRect().right ?? 0,
          };
        });
        assert.equal(fit.clipped, false, `${name}: the extension is not cut off`);
        assert.equal(fit.lines, 1, `${name}: the extension stays on one line beside its role`);
        assert.ok(fit.right <= fit.edge + 1, `${name}: the extension ends inside its row ${JSON.stringify(fit)}`);
      }
      await expect(
        contacts.locator(".dcc-contact", { hasText: "Sample Unlabeled Contact" }).locator(".dcc-ext"),
      ).toHaveText("ext. 991234");
      assert.equal((await overflow(page, { columns: false })).horizontal, 0, "nothing scrolls sideways");
      await contacts.screenshot({ path: `${shots}/contact-long-role-extension-${width}.png` });
      assert.deepEqual(errors, []);
    });
  }
});

test("the Ask Doc box sends its question to Doc beside the deal, and the deal page stays", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, height, theme] of [
    [1440, 900, "dark"],
    [1280, 640, "light"],
  ] as const)
    await t.test(`${width}x${height} ${theme}`, async (t) => {
      const { page, writes, errors } = await openDeal(t, browser, siteDeal, { width, height, theme });
      const box = page.getByRole("textbox", { name: "Ask Doc about this deal" });
      await expect(box).toHaveValue("Which offer is strongest for the client, and what should I counter?");
      const question =
        '"Example step to send the draft offer to the landlord" is overdue. What is the fastest way to get it done?';
      await box.fill(question);
      await box.blur();
      const size = await box.evaluate((node) => ({
        tag: node.tagName,
        horizontal: node.scrollWidth - node.clientWidth,
        vertical: node.scrollHeight - node.clientHeight,
      }));
      assert.ok(size.horizontal <= 0 && size.vertical <= 1, JSON.stringify(size));
      assert.equal(size.tag, "TEXTAREA");
      await box.press("End");
      await box.press("Shift+Enter");
      await expect(box).toHaveValue(`${question}\n`);
      assert.equal(writes.filter(([path]) => path === "/api/engine/doc/turns").length, 0);
      await box.press("Enter");
      const panel = page.locator("#docCompanion");
      await expect(panel.getByText("Counter at $33 and ask for one more free month.")).toBeVisible();
      const sent = writes.filter(([path]) => path === "/api/engine/doc/turns");
      assert.equal(sent.length, 1);
      assert.partialDeepStrictEqual(sent[0]?.[1], {
        question,
        context: { kind: "deal", id: siteDeal },
      });
      const [deal, doc] = await Promise.all([page.locator("#recordPanel").boundingBox(), panel.boundingBox()]);
      assert.ok(deal && doc);
      assert.ok(deal.x + deal.width <= doc.x + 1, "Doc sits beside the deal, not over it");
      assert.equal(page.url().includes("/doc-chats"), false);
      await expect(panel.getByRole("link", { name: "Open full Ask Doc" })).toHaveAttribute(
        "href",
        `/doc-chats?chat=${docChat}&mode=live`,
      );

      await t.test("a second question continues the same chat", async () => {
        const question = panel.getByLabel("Question for Doc");
        await question.fill("What should I counter on parking?");
        await question.press("Enter");
        await expect(panel.locator(".doc-chat__turns > li")).toHaveCount(2);
        assert.partialDeepStrictEqual(writes.filter(([path]) => path === "/api/engine/doc/turns").at(-1)?.[1], {
          conversation_id: docChat,
        });
      });
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        0,
      );
      await page.screenshot({ path: `${shots}/doc-beside-${width}-${theme}.png` });
      await panel.getByRole("button", { name: "Close", exact: true }).click();
      await expect(panel).toBeHidden();
      await expect(box).toBeFocused();
      assert.deepEqual(errors, []);
    });
});

test("Next move types its question into Doc beside the deal on a phone", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page, writes, errors } = await openDeal(t, browser, bareDeal, {
    width: 390,
    height: 844,
    touch: true,
  });
  const posts = writes.length;
  await page.getByRole("button", { name: "Next move" }).click();
  const panel = page.locator("#docCompanion");
  await expect(panel.getByLabel("Question for Doc")).toHaveValue("What should I do next on this deal?");
  assert.equal(writes.length, posts);
  await animationsSettled(page);
  const short = await panel.evaluate((root) =>
    [...root.querySelectorAll<HTMLElement>("button, a")]
      .filter((control) => control.checkVisibility({ visibilityProperty: true }))
      .filter((control) => control.getBoundingClientRect().height < 44)
      .map((control) => control.getAttribute("aria-label") ?? control.textContent),
  );
  assert.deepEqual(short, [], "every shown Doc control is a 44px target");
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    0,
  );
  assert.deepEqual(errors, []);
});

test("Documents shows filed files as picture cards by default, with a List choice", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, height, theme, touch] of [
    [1440, 900, "dark", false],
    [1280, 640, "light", false],
    [390, 844, "light", true],
  ] as const)
    await t.test(`${width} ${theme}`, async (t) => {
      const { page, errors } = await openDeal(t, browser, siteDeal, { width, height, theme, touch });
      await page.getByRole("tab", { name: "Documents" }).click();
      const files = page.locator('[data-document-list="deal-documents"]');
      await expect(files).toHaveAttribute("data-document-view", "grid");
      await expect(files.locator(".deal-doc-thumb")).toHaveCount(3);
      assert.deepEqual(
        await files
          .locator(".deal-doc-thumb")
          .evaluateAll((all) => all.map((thumb) => thumb.getAttribute("data-kind"))),
        ["pdf", "sheet", "image"],
      );
      await expect(files.locator(".deal-doc-type")).toHaveText(["PDF", "XLSX", "PNG"]);
      await expect(files.getByRole("link", { name: "Example lease draft.pdf, Version 2" })).toBeVisible();
      const views = page.getByRole("group", { name: "Show documents as" });
      for (const button of await views.getByRole("button").all()) {
        const box = await button.boundingBox();
        assert.ok(box && box.height >= (touch ? 44 : 24), "each view choice is a full target");
      }
      await page.screenshot({ path: `${shots}/documents-grid-${width}-${theme}.png` });
      await views.getByRole("button", { name: "List" }).click();
      await expect(views.getByRole("button", { name: "List" })).toHaveAttribute("aria-pressed", "true");
      await expect(files).toHaveAttribute("data-document-view", "list");
      await expect(files.locator(".deal-doc-thumb").first()).toBeHidden();
      assert.equal((await overflow(page, { columns: false })).horizontal, 0);
      assert.deepEqual(errors, []);
    });
});

test("mail changes show source and values before recording a revised offer", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page, errors } = await openDeal(t, browser, siteDeal, { width: 390, height: 844, touch: true });
  const change = {
    id: id(321),
    version: "a".repeat(64),
    subject: "Revised rent",
    evidence: "Rent is now $28.",
    received_at: "2026-12-06T22:30:00Z",
    kind: "offer",
    title: "Round 1 · Example Way",
    reported_acceptance: false,
    differences: [{ label: "Rent ($/sf/year)", before: "30", after: "28" }],
    actions: ["round", "dismiss"],
  };
  const requests: unknown[] = [];
  const path = `/api/engine/deals/${siteDeal}/mail-changes`;
  await page.route(`**${path}**`, async (route) => {
    if (route.request().method() === "POST") {
      assert.equal(new URL(route.request().url()).pathname, `${path}/${change.id}/decision`);
      requests.push(route.request().postDataJSON());
      return route.fulfill({ json: { status: "saved" } });
    }
    return route.fulfill({ json: { changes: requests.length ? [] : [change] } });
  });
  await page.reload();
  await page.getByRole("button", { name: "Review email changes (1)" }).click();
  const dialog = page.getByRole("dialog", { name: "Review email changes" });
  await expect(dialog).toContainText(change.evidence);
  await expect(dialog).toContainText("30");
  await expect(dialog).toContainText("28");
  assert.equal(requests.length, 0);
  await dialog.getByRole("button", { name: "Record new round" }).click();
  await expect(dialog).not.toBeVisible();
  assert.equal(requests.length, 1);
  assert.partialDeepStrictEqual(requests[0], { action: "round", version: change.version });
  assert.deepEqual(errors, []);
});

test("market survey refreshes from the selected subject and approved listing file", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page, errors } = await openDeal(t, browser, siteDeal, { width: 1280, height: 800 });
  const requests: unknown[] = [];
  const row = {
    address: "200 Sample Road",
    suite: "B",
    area_sf: 2100,
    rate_sf_yr: 28,
    available_on: today,
    source: "Example.csv",
    checked_on: today,
    brokers: [],
    need: "Example office",
    use_restriction: "allowed",
    preference: null,
    failed: [],
    unresolved: [],
  };
  await page.route(`**/api/engine/deals/${siteDeal}/market-survey`, async (route) => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({
      json: {
        as_of: today,
        shortlist: [row],
        rejected: [],
        verification_queue: [{ ...row, suite: "A", unresolved: ["Stale availability"] }],
      },
    });
  });
  await page.getByRole("button", { name: "Market survey" }).click();
  await page.getByLabel("Property being priced").selectOption(id(0xf401));
  const csv = "Address,Suite\n200 Sample Road,B";
  await page.getByLabel("Approved listing CSV").setInputFiles({
    name: "Example.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(csv),
  });
  await page.getByRole("button", { name: "Build survey" }).click();
  await expect(page.getByText(`Shortlist · ${today}`)).toBeVisible();
  await expect(page.getByText(/Suite B.*28/)).toBeVisible();
  await expect(page.getByText(/Suite A.*Stale availability/)).toBeVisible();
  assert.partialDeepStrictEqual(requests, [
    { subject_property_id: id(0xf401), as_of: today, file: { name: "Example.csv", csv } },
  ]);
  await page.getByLabel("Property being priced").selectOption(id(0xf403));
  await expect(page.getByText(`Shortlist · ${today}`)).toHaveCount(0);
  await page.getByRole("button", { name: "Build survey" }).click();
  await expect(page.getByText(`Shortlist · ${today}`)).toBeVisible();
  assert.partialDeepStrictEqual(requests[1], { subject_property_id: id(0xf403) });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal((await overflow(page)).horizontal, 0);
  await page.getByRole("button", { name: "Refresh survey" }).click();
  await expect.poll(() => requests.length).toBe(3);
  assert.deepEqual(requests[2], requests[1]);
  assert.deepEqual(errors, []);
});

test("Overview opens the exact unanswered email, reply draft and proposals", { timeout: 120_000 }, async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page, writes } = await openDeal(t, browser, actionsDeal, { width: 1440, height: 900 });
  await expect(page.getByText("No new notes or events since Dec 6")).toBeVisible({ timeout: 2000 });
  const reply = page.getByRole("region", { name: /^Needs a reply/ });
  await expect(reply.getByRole("heading")).toHaveText("Needs a reply · 4d");
  await expect(reply).toContainText("Sample Avery Agent · Example suite counter");
  await expect(reply).toContainText("The example landlord will hold rent if the build-out allowance comes down.");
  await expect(page.getByRole("button", { name: /Email unanswered/ })).toHaveCount(0);
  await reply.getByRole("button", { name: "Review draft" }).click();
  const email = page.getByRole("dialog", { name: "Email unanswered" });
  await expect(email.getByText(/actual terms of the example counter/)).toBeVisible();
  await expect(email.getByText("Thanks for explaining the example counter.")).toBeVisible();
  await email.getByRole("button", { name: "Edit" }).click();
  await email.getByLabel("Reply").fill("Here is the revised example reply.");
  await email.getByRole("button", { name: "Save draft" }).click();
  await expect(email.getByRole("status")).toHaveText("Draft saved.");
  assert.equal(writes.filter(([path]) => path.endsWith("/submission")).length, 0);
  await email.getByRole("button", { name: "Send", exact: true }).click();
  await expect(email.getByRole("status")).toContainText("Delivery is pending");
  const sent = writes.find(([path]) => path.endsWith(`/${replyDraft}/submission`));
  assert.ok(sent);
  assert.partialDeepStrictEqual(sent[1], { body: "Here is the revised example reply.", version: 2 });
  await page.keyboard.press("Escape");
  const attention = page.getByRole("region", { name: "Needs attention" });
  await attention.getByRole("button", { name: "Ball with Joe · Check the example zoning letter" }).click();
  await expect(page.getByRole("heading", { name: "Check the example zoning letter" })).toBeFocused();
  await page.keyboard.press("Escape");
  await attention.getByRole("button", { name: "2 to review" }).click();
  await page
    .getByRole("dialog", { name: "To review" })
    .getByRole("button", { name: "Ball with Dell · Review the example signage proposal" })
    .click();
  await expect(page.getByRole("heading", { name: "Review the example signage proposal" })).toBeFocused();
});

test("Overview property dialog keeps the scroll position and Deal tabs retain their URL", {
  timeout: 120_000,
}, async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page } = await openDeal(t, browser, actionsDeal, { width: 1440, height: 800 });
  const tabs = page.getByRole("tablist", { name: "Deal workspace tabs" }).getByRole("tab");
  await expect(tabs).toHaveText(["Overview", "Plan", "Documents", "Client portal", "Deal Analysis"], { timeout: 2000 });
  await expect(page.getByRole("button", { name: /Preview portal/ })).toHaveCount(0);
  const property = page.getByRole("button", { name: /Example Plaza/ });
  await property.scrollIntoViewIfNeeded();
  const top = () => page.locator(".dcc-plan").evaluate((node) => node.scrollTop);
  const before = await top();
  await property.click();
  const dialog = page.getByRole("dialog", { name: "Example Plaza" });
  for (const fact of [
    "100 Example Way",
    "$34",
    "Example lobby needs a wider entry.",
    "Example feedback about patient parking.",
  ])
    await expect(dialog.getByText(fact, { exact: false }).first()).toBeVisible();
  await expect(dialog.locator("img")).toHaveJSProperty("naturalWidth", 1);
  await expect(page).toHaveURL(new RegExp(`tab=overview&property=${id(0xf401)}`));
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(property).toBeFocused();
  await expect(page).toHaveURL((url) => !url.searchParams.has("property"));
  assert.equal(await top(), before);
  await property.click();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL((url) => !url.searchParams.has("property"));
  await page.getByRole("button", { name: "All activity" }).click();
  const activity = page.getByRole("dialog", { name: "Activity" });
  await expect(activity.getByRole("button", { name: "Find in Activity" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("tab", { name: "Documents" }).click();
  await expect(page).toHaveURL(/tab=documents/);
  await expect(page.getByRole("button", { name: "Grid" })).toBeVisible();
  await page.getByRole("tab", { name: "Client portal" }).click();
  await expect(page).toHaveURL(/tab=client-portal$/);
  await expect(
    page.getByRole("region", { name: "Client tours" }).getByRole("button", { name: "Plan tour" }),
  ).toBeVisible();
  const legacy = new URL(page.url());
  legacy.searchParams.set("tab", "tours");
  legacy.searchParams.set("property", id(0xf401));
  legacy.searchParams.set("tour", id(0xf601));
  await page.goto(legacy.href);
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(page).toHaveURL(/tab=overview$/);
});

test("Needs a reply fits its sender, ask and action inside Where we stand", { timeout: 120_000 }, async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, theme] of [
    [1440, "dark"],
    [1440, "light"],
    [390, "dark"],
  ] as const) {
    const { page, errors } = await openDeal(t, browser, actionsDeal, {
      width,
      height: 900,
      theme,
      touch: width === 390,
    });
    const stand = page.getByRole("region", { name: "Where we stand" });
    const reply = stand.getByRole("region", { name: /^Needs a reply/ });
    await expect(reply).toBeVisible();
    const fit = await reply.evaluate((box) => {
      const outer = box.getBoundingClientRect();
      const button = box.querySelector("button")?.getBoundingClientRect();
      const stand = box.closest(".dcc-stand")?.getBoundingClientRect();
      return {
        inside: Boolean(button && stand && button.right <= outer.right + 0.5 && outer.right <= stand.right + 0.5),
        overflow: box.scrollWidth - box.clientWidth,
      };
    });
    assert.ok(fit.inside && fit.overflow <= 0, `${width} ${theme} ${JSON.stringify(fit)}`);
    assert.equal((await overflow(page)).horizontal, 0);
    await stand.screenshot({ path: `${shots}/needs-reply-${width}-${theme}.png` });
    assert.deepEqual(errors, []);
  }
});

test("the viewing partner is never asked to follow up with themself, and each email names its context", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  await t.test("an open step", async (t) => {
    const { page, writes, errors } = await openDeal(t, browser, ownStepDeal, { width: 1440, height: 900 });
    await expect(page.getByRole("textbox", { name: "Ask Doc about this deal" })).toHaveValue(
      "What do I need to finish Review the example landlord counter?",
    );
    const playbook = page.getByRole("tabpanel", { name: "Site Selection playbook" });
    await expect(playbook.getByText("3 of 8 to-dos done · 1 next step", { exact: true })).toBeVisible();
    await expect(playbook.getByRole("button", { name: /^4 done \(3 to-dos, 1 step\)/ })).toBeVisible();
    const actions = page.getByRole("region", { name: "Quick actions" });
    await expect(actions.getByRole("button", { name: "Add note" })).toBeVisible();
    await expect(actions.getByRole("button", { name: "New email" })).toHaveCount(0);
    const posts = writes.length;
    await playbook.getByRole("button", { name: "Draft email", exact: true }).click();
    await expect(page.locator("#docCompanion").getByLabel("Question for Doc")).toHaveValue(
      "Draft an email that moves this step forward: Review the example landlord counter. Next move: Hold the example rent and trade a free month for more build-out.",
    );
    assert.equal(writes.length, posts, "nothing is sent until Enter");
    assert.deepEqual(errors, []);
  });
  await t.test("no open step", async (t) => {
    const { page, errors } = await openDeal(t, browser, closedDeal, { width: 1440, height: 900 });
    await page.getByRole("region", { name: "Quick actions" }).getByRole("button", { name: "New email" }).click();
    await expect(page.locator("#docCompanion").getByLabel("Question for Doc")).toHaveValue(
      "Draft an email for this deal.",
    );
    assert.deepEqual(errors, []);
  });
});

test("Overview contacts read across two columns beside the plan and down one on a phone", {
  timeout: 120_000,
}, async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const width of [1440, 390]) {
    const { page } = await openDeal(t, browser, actionsDeal, { width, height: 900, touch: width === 390 });
    const list = page.getByRole("region", { name: "Contacts" }).locator(".dcc-contacts");
    const people = await list.getByRole("listitem").evaluateAll((items) =>
      items.map((item) => {
        const name = item.querySelector(".dcc-who > :first-child");
        return {
          top: item.getBoundingClientRect().top,
          cut: !name || name.scrollWidth > name.clientWidth,
          full: name?.getAttribute("title") === name?.textContent,
        };
      }),
    );
    assert.equal(people.length, 12);
    assert.equal(people[0]?.top === people[1]?.top, width === 1440);
    assert.ok(people.every(({ cut, full }) => full && !(cut && width === 390)));
    const { scrolls, height } = await list.evaluate((node) => ({
      scrolls: node.scrollHeight > node.clientHeight + 1,
      height: node.clientHeight,
    }));
    assert.equal(scrolls, width === 1440, "only the column beside the plan bounds its list");
    if (width === 1440) assert.ok(height <= 142, `${height}px`);
    const last = list.getByRole("listitem").last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 1 });
  }
});

test("closed won and lost deals show outcome-aware Ask Doc prompts, dates and playbooks", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, height, touch] of [
    [1440, 900, false],
    [390, 844, true],
  ] as const) {
    await t.test(`closed won ${width}x${height}`, async (t) => {
      const { page, errors } = await openDeal(t, browser, closedWonDeal, { width, height, touch });
      const askBox = page.getByRole("textbox", { name: "Ask Doc about this deal" });
      await expect(askBox).toHaveValue("What key lease terms or upcoming renewal dates should I keep on my radar?");
      const quick = page.getByRole("region", { name: "Quick actions" });
      for (const label of ["Lease terms", "Client check-in", "Deal recap"])
        await expect(quick.getByRole("button", { name: label, exact: true })).toBeVisible();
      await expect(quick.getByRole("button", { name: "Compare LOIs" })).toHaveCount(0);
      await expect(quick.getByRole("button", { name: "Update portal" })).toHaveCount(0);
      await expect(
        page.getByRole("region", { name: "Properties and offers" }).getByRole("button", { name: "Compare LOIs" }),
      ).toHaveCount(0);

      const dates = page.getByRole("region", { name: "Critical dates" });
      await expect(dates.locator(".dcc-date .dcc-caption")).toHaveText(["Option notice", "Lease expiration"]);

      const playbook = page.getByRole("tabpanel", { name: "Closing playbook" });
      await expect(playbook.locator(".dcc-meter")).toHaveCount(0);
      await expect(playbook).not.toContainText("to-dos done");
      await expect(playbook).not.toContainText("Example keys");
      await expect(playbook).toContainText("Deal closed");
      await playbook.getByRole("button", { name: "Closing playbook" }).click();
      const sheet = page.getByRole("dialog", { name: "Playbook steps" });
      await expect(sheet.getByText("Example kickoff call", { exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      assert.equal((await overflow(page)).horizontal, 0);
      assert.deepEqual(errors, []);
    });

    await t.test(`lost ${width}x${height}`, async (t) => {
      const { page, errors } = await openDeal(t, browser, lostDeal, { width, height, touch });
      const askBox = page.getByRole("textbox", { name: "Ask Doc about this deal" });
      await expect(askBox).toHaveValue("What happened on this lost deal, and is there a reason to re-engage?");
      const quick = page.getByRole("region", { name: "Quick actions" });
      for (const label of ["Loss recap", "Re-engage check", "Client check-in"])
        await expect(quick.getByRole("button", { name: label, exact: true })).toBeVisible();
      await expect(quick.getByRole("button", { name: "Compare LOIs" })).toHaveCount(0);
      await expect(quick.getByRole("button", { name: "Update portal" })).toHaveCount(0);
      await expect(page.getByRole("region", { name: "Critical dates" })).toHaveCount(0);

      const closingPlaybook = page.getByRole("tabpanel", { name: "Closing playbook" });
      await expect(closingPlaybook.locator(".dcc-meter")).toHaveCount(0);
      await expect(closingPlaybook).not.toContainText("to-dos done");
      await expect(closingPlaybook).not.toContainText("Example keys");

      await page
        .getByRole("tablist", { name: "Phases" })
        .getByRole("tab", { name: /^Site Selection/ })
        .click();
      const sitePlaybook = page.getByRole("tabpanel", { name: "Site Selection playbook" });
      await expect(sitePlaybook.locator(".dcc-meter")).toHaveCount(0);
      await expect(sitePlaybook.getByRole("button", { name: /^3 done/ })).toBeVisible();
      await expect(sitePlaybook.getByText("Review the example landlord counter", { exact: true })).toBeVisible();
      await expect(sitePlaybook).not.toContainText("Example tour day");
      assert.equal((await overflow(page)).horizontal, 0);
      assert.deepEqual(errors, []);
    });
  }
});

const {
  inquiry,
  local_context: local,
  practice_match: practiceMatch,
  public_research: registry,
} = recordInsightExamples;
const { opener_prompt: leadQuestion, ...requestFact } = inquiry;
const { opener_prompt: areaQuestion, ...localFact } = local;
const longLabel = `Example registry ${"longsource".repeat(26)}`;
const researchFact = { ...registry, evidence: { ...registry.evidence, source_label: longLabel } };
const review: PlanContractReview = {
  kind: "lease",
  workflow: null,
  steps: [],
  lenders: [],
  dates: [],
  terms: null,
  offers: [],
};

function overviewPayload(scenario: "full" | "deferred" | "Radar" | "research") {
  const deal = detail(siteDeal, "site_selection");
  if (scenario === "full" || scenario === "deferred") {
    const sections = scenario === "full" ? { contract_review: review } : { sections_on_open: ["contract_review"] };
    return { ...deal, plan: { ...deal.plan, ...sections }, insight: requestFact };
  }
  if (scenario === "Radar") {
    const { source_id, event_date, evidence } = localFact;
    return {
      ...deal,
      insight: localFact,
      radar_matches: [
        {
          id: source_id,
          title: evidence.radar_item_title,
          stage: evidence.radar_stage,
          date: event_date,
          source_name: evidence.source_label,
          source_url: evidence.source_url,
          href: `/territory-radar?view=all&item=${source_id}&q=Example+dental+permit+filed`,
        },
      ],
    };
  }
  return {
    ...deal,
    insight: researchFact,
    before_deal: {
      activities: [],
      documents: [],
      research: [
        {
          id: registry.source_id,
          summary: "Example earlier registry entry",
          date: registry.event_date,
          source_name: longLabel,
          source_url: registry.evidence.source_url,
        },
      ],
    },
  };
}

async function checkTarget(target: Locator, width: number) {
  await target.scrollIntoViewIfNeeded();
  await expect(target).toBeVisible();
  if (width <= 728) {
    const box = await target.boundingBox();
    assert.ok(box && box.height >= 44 && box.width >= 44, JSON.stringify(box));
  }
}

async function inspectEvidence(
  page: Page,
  stand: Locator,
  proof: ReturnType<typeof overviewPayload>["insight"],
  width: number,
) {
  const summary = stand.getByText("Evidence", { exact: true });
  assert.equal(await page.getByText("Evidence", { exact: true }).count(), 1);
  await checkTarget(summary, width);
  const citation = stand.getByText(proof.link_reason, { exact: false });
  await expect(citation).toBeHidden();
  if (width === 1440 && proof.kind !== "inquiry")
    await page
      .getByRole("button", { name: proof.kind === "local_context" ? "Territory Radar" : "Lead history", exact: true })
      .click();
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await summary.focus();
  for (const key of ["Enter", "Space"]) {
    await page.keyboard.press(key);
    await expect(citation).toBeVisible();
    if (proof.kind === "inquiry") {
      await expect(stand).not.toContainText(proof.source_id);
      await expect(stand).toContainText(/Whole post\s*·\s*12 reactions/);
      await expect(stand).not.toContainText(proof.evidence.post.post_id);
      await expect(stand).toContainText(/Published Dec 15/);
    } else {
      await expect(stand).not.toContainText("Source ID");
      const source = page.locator(`a[href="${proof.evidence.source_url}"]`);
      await expect(source).toHaveCount(1);
      await checkTarget(source, width);
      await expect(source).toHaveText(proof.evidence.source_label);
      if (proof.kind === "local_context") {
        const item = page.locator(`a[href*="/territory-radar?"][href*="item=${proof.source_id}"]`);
        await expect(item).toHaveCount(1);
        await checkTarget(item, width);
      } else {
        assert.ok(
          await source.evaluate((node) => {
            const range = document.createRange();
            range.selectNodeContents(node);
            const lines = [...range.getClientRects()];
            return (
              new Set(lines.map((line) => line.top)).size > 1 &&
              lines.every((line) => line.left >= 0 && line.right <= innerWidth + 1) &&
              node.scrollHeight <= node.clientHeight + 1
            );
          }),
        );
      }
    }
    await animationsSettled(page);
    assert.equal((await overflow(page)).horizontal, 0);
    await expect(page.getByText("Draft opener", { exact: true })).toHaveCount(0);
    await page.keyboard.press(key);
    await expect(citation).toBeHidden();
    await expect(summary).toBeFocused();
  }
  await animationsSettled(page);
  assert.deepEqual(requests, []);
  if (proof.kind === "public_research") {
    await summary.press("Enter");
    const url = proof.evidence.source_url;
    const link = page.locator(`a[href="${url}"]`);
    await link.scrollIntoViewIfNeeded();
    await animationsSettled(page);
    const selection = page.url();
    const position = () => link.evaluate((node) => Math.round(node.getBoundingClientRect().top));
    const before = await position();
    await page
      .context()
      .route(url, (route) => route.fulfill({ contentType: "text/html", body: "<title>Example registry</title>" }));
    const [source] = await Promise.all([page.waitForEvent("popup"), link.click()]);
    await expect(source).toHaveTitle("Example registry");
    await source.close();
    await expect(page).toHaveURL(selection);
    await expect.poll(position).toBe(before);
  }
}

for (const width of [1440, 728, 390]) {
  for (const theme of ["light", "dark"] as const) {
    for (const scenario of ["full", "deferred", "Radar", "research"] as const) {
      test(`S07/S10 Overview evidence with ${scenario} at ${width}px in ${theme}`, async (t) => {
        const browser = await chromium.launch();
        t.after(() => browser.close());
        const screen = { width, height: width === 390 ? 844 : 900, theme, touch: width === 390 };
        const winner = overviewPayload(scenario);
        const older = detail(siteDeal, "site_selection");
        const fallback =
          scenario === "full"
            ? older
            : scenario === "deferred"
              ? { ...bare(), id: siteDeal, deal_id: siteDeal }
              : {
                  ...older,
                  insight: {
                    ...researchFact,
                    evidence: { ...researchFact.evidence, source_url: "https://registry.example.test/go/unsafe" },
                  },
                };
        const readOnly = scenario !== "full";
        let payload: typeof fallback | typeof winner = fallback;
        const { page, errors, writes } = await openDeal(t, browser, siteDeal, screen, {
          payload: () => payload,
          readOnly,
        });
        const stand = page.getByRole("region", { name: "Where we stand" });
        await expect(stand).toContainText(scenario === "deferred" ? "No open step" : "Example client wants six rooms");
        await expect(stand).not.toContainText(/Evidence|Client context|Registry updated|Draft opener/);
        await expect(page.locator('a[href*="/go/"]')).toHaveCount(0);
        assert.equal((await overflow(page)).horizontal, 0);
        assert.deepEqual(errors, []);
        payload = winner;
        await page.reload();
        await page.getByRole("region", { name: "Deal plan" }).waitFor();
        await page.waitForLoadState("networkidle");
        assert.deepEqual(errors, []);
        assert.deepEqual(writes, []);
        if (readOnly) await expect(stand.getByRole("button", { name: "Edit details" })).toBeDisabled();
        await expect(stand).toContainText("Example client wants six rooms");
        const { insight } = winner;
        const text = (await stand.textContent()) ?? "";
        assert.equal(text.split(insight.headline).length - 1, 1, `Expected one ${insight.headline} in ${text}`);
        await expect(stand.getByText(insight.headline, { exact: false })).toBeVisible();
        assert.ok(!text.includes(leadQuestion) && !text.includes(areaQuestion));
        if (insight.kind !== "local_context") assert.match(text, /Client context/i);
        if (insight.kind === "inquiry") {
          assert.match(text, /Dec\s+23/);
          assert.match(text, /Paid Facebook/);
          assert.match(text, /Review the request/);
        } else {
          assert.match(text, insight.kind === "local_context" ? /Dec\s+27/ : /Dec\s+25/);
          assert.match(text, /Verify location and timing/);
        }
        await inspectEvidence(page, stand, insight, width);
        assert.deepEqual(writes, []);
        assert.deepEqual(errors, []);
      });
    }
  }
}

for (const { width, theme, withRadarItemId } of [
  { width: 1440, theme: "light" as const, withRadarItemId: true },
  { width: 390, theme: "dark" as const, withRadarItemId: false },
]) {
  test(`S07 pre-opening practice match with distinct research ID jumps once and keeps All Signals (${width}px ${theme}, radar_item_id=${withRadarItemId})`, async (t) => {
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const distinctSignalId = id(0xf901);
    const deal = detail(siteDeal, "site_selection");
    const payload = {
      ...deal,
      insight: practiceMatch,
      before_deal: {
        activities: [],
        documents: [],
        research: [
          {
            id: distinctSignalId,
            summary: "Example earlier practice location filing",
            date: "2026-12-25",
            source_name: practiceMatch.evidence.source_label,
            source_url: practiceMatch.evidence.source_url,
            ...(withRadarItemId && { radar_item_id: practiceMatch.evidence.radar_item_id }),
          },
        ],
      },
    };
    const screen = { width, height: width === 390 ? 844 : 900, theme, touch: width === 390 };
    const { page, errors, writes } = await openDeal(t, browser, siteDeal, screen, {
      payload: () => payload,
      readOnly: true,
    });
    const stand = page.getByRole("region", { name: "Where we stand" });
    await expect(stand).toContainText("Client context");
    await expect(stand).toContainText("Possible practice match");
    const summary = stand.getByText("Evidence", { exact: true });
    await checkTarget(summary, width);
    await summary.focus();
    await page.keyboard.press("Enter");
    await expect(stand.getByText(practiceMatch.link_reason, { exact: false })).toBeVisible();
    await expect(stand).not.toContainText("Source ID");
    await expect(stand).toContainText(/Dec\s+27/);

    const jump = stand.getByRole("link", { name: "View earlier research", exact: true });
    await expect(jump).toHaveCount(1);
    await checkTarget(jump, width);
    await expect(jump).toHaveAttribute("href", `#deal-evidence-research-${distinctSignalId}`);

    const allSignals = stand.getByRole("link", { name: "All Signals", exact: true });
    await expect(allSignals).toHaveCount(1);
    await checkTarget(allSignals, width);
    await expect(allSignals).toHaveAttribute(
      "href",
      /\/territory-radar\?.*view=all.*item=00000000-0000-4000-8000-000000000005/,
    );

    await jump.click();
    const targetRow = page.locator(`#deal-evidence-research-${distinctSignalId}`);
    await expect(targetRow).toBeFocused();
    const externalLinks = page.locator(`a[href="${practiceMatch.evidence.source_url}"]`);
    await expect(externalLinks).toHaveCount(1);
    await checkTarget(externalLinks, width);

    assert.equal((await overflow(page)).horizontal, 0);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
  });
}
