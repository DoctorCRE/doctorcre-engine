import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { nextPartnerRead } from "../next-connection.ts";
import { centralEvening, freezeAtCentralEvening } from "../test-clock.ts";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { checklistOf } from "./checklist.ts";
import { readNextBoard } from "./next-board.ts";
import { readNextDealDetail } from "./next-detail.ts";
import { forecastAttention, forecastChain, planOf } from "./plan.ts";
import { planForRead } from "./plan-read.ts";

type Facts = Parameters<typeof planOf>[0];

// The lease defaults the owner approved on 2026-11-25.
const LENGTHS = {
	before_research: 7,
	representation: 7,
	requirements: 7,
	market_survey: 7,
	tour_notes: 12,
	loi_submission: 14,
	loi_grid: 21,
	business_terms: 20,
	contract_draft: 10,
	attorney_comments: 21,
	legal_review: 10,
	ti_scope: 14,
	executed_lease: 14,
	commencement_letter: 10,
	executed_comp: 7,
	expiration_recorded: 6,
	check_in_90_day: 90,
	invoice_recorded: 3,
	commission_received: 30,
};

const checklist = (finished: Record<string, string> = {}) => {
	const list = checklistOf({
		deal: {
			id: "example-deal",
			owner: "joe",
			type: "startup",
			invoiced_on: null,
		},
		lease: null,
		criticalDates: [],
		templateCurrent: true,
		commissions: [],
		requests: [],
		today: "2030-06-15",
	});
	return {
		phases: list.phases.map((phase) => ({
			...phase,
			items: phase.items.map((item) => {
				const day = finished[item.id];
				return day ? { ...item, status: "complete", finished_on: day } : item;
			}),
		})),
	};
};

// A lease in Negotiation since Jun 1 that sent its LOIs on Jun 5.
const facts = (changes: Partial<Facts> = {}): Facts => ({
	kind: "lease",
	phase: "negotiation",
	outcome: null,
	checklist: checklist({
		market_survey: "2030-05-10",
		loi_submission: "2030-06-05",
	}),
	phase_spans: [
		{ phase: "research", from_on: "2030-04-01", to_on: "2030-05-01" },
		{ phase: "site_selection", from_on: "2030-05-01", to_on: "2030-06-01" },
		{ phase: "negotiation", from_on: "2030-06-01", to_on: null },
	],
	steps: [],
	critical_dates: [],
	lengths: LENGTHS,
	today: "2030-06-15",
	...changes,
});
type Plan = ReturnType<typeof planOf>;
const row = (plan: Pick<Plan, "rows">, id: string) =>
	plan.rows.find(
		(r): r is Extract<Plan["rows"][number], { kind: "todo" }> =>
			r.kind === "todo" && r.id === id,
	);
const expectedTo = (plan: Pick<Plan, "rows">, id: string) => {
	const item = row(plan, id);
	return item?.state === "current" || item?.state === "expected"
		? item.expected_to_on
		: null;
};
const date = (kind: string, due_on: string, status = "open") => ({
	id: `example-${kind}`,
	kind,
	label: `Example ${kind}`,
	due_on,
	status,
});

test("the replay forecasts Cedar signing and leaves Birch signing and age unknown", () => {
	type Input = Parameters<typeof forecastChain>[0];
	type Fixture = Omit<Input, "today">;
	const today = "2026-12-04";
	const cedarForecast: Fixture = {
		cohort: "open",
		parked: false,
		phase: "negotiation",
		phase_entered_on: "2026-11-20",
		phase_entry_basis: "recorded_move",
		steps: [
			{
				todo_key: "offer_strategy",
				phase: "negotiation",
				track: "main",
				completion_mode: "partner_checked",
				state: "open",
				finished_on: null,
				typical_days: null,
				target_on: null,
			},
			{
				todo_key: "loi_submission",
				phase: "negotiation",
				track: "main",
				completion_mode: "evidence",
				state: "open",
				finished_on: null,
				typical_days: 10,
				target_on: null,
			},
			{
				todo_key: "loi_grid",
				phase: "negotiation",
				track: "main",
				completion_mode: "evidence",
				state: "open",
				finished_on: null,
				typical_days: 5,
				target_on: null,
			},
			{
				todo_key: "business_terms",
				phase: "negotiation",
				track: "main",
				completion_mode: "evidence",
				state: "open",
				finished_on: null,
				typical_days: null,
				target_on: "2027-01-08",
			},
			{
				todo_key: "contract_draft",
				phase: "legal",
				track: "main",
				completion_mode: "evidence",
				state: "open",
				finished_on: null,
				typical_days: 5,
				target_on: null,
			},
			{
				todo_key: "legal_readiness",
				phase: "legal",
				track: "main",
				completion_mode: "partner_checked",
				state: "open",
				finished_on: null,
				typical_days: null,
				target_on: null,
			},
			{
				todo_key: "executed_lease",
				phase: "legal",
				track: "main",
				completion_mode: "evidence",
				state: "open",
				finished_on: null,
				typical_days: 14,
				target_on: null,
			},
			{
				todo_key: "send_benefit_summary",
				phase: "closing",
				track: "alongside",
				completion_mode: "partner_checked",
				state: "open",
				finished_on: null,
				typical_days: null,
				target_on: null,
			},
		],
	};
	const birchForecast: Fixture = {
		cohort: "open",
		parked: true,
		phase: "research",
		phase_entered_on: null,
		phase_entry_basis: "seeded_unknown",
		steps: [
			{
				todo_key: "requirements",
				phase: "research",
				track: "main",
				completion_mode: "evidence",
				state: "open",
				finished_on: null,
				typical_days: 7,
				target_on: null,
			},
			{
				todo_key: "market_survey",
				phase: "research",
				track: "main",
				completion_mode: "evidence",
				state: "open",
				finished_on: null,
				typical_days: 10,
				target_on: null,
			},
		],
	};
	const cedar = forecastChain({ ...cedarForecast, today });
	assert.deepEqual(cedar, {
		expected_signing_on: "2027-01-27",
		gap: null,
		stale: null,
		rows: [
			{ todo_key: "offer_strategy", on: "2026-12-04", basis: "estimated" },
			{ todo_key: "loi_submission", on: "2026-12-14", basis: "estimated" },
			{ todo_key: "loi_grid", on: "2026-12-19", basis: "estimated" },
			{ todo_key: "business_terms", on: "2027-01-08", basis: "confirmed" },
			{ todo_key: "contract_draft", on: "2027-01-13", basis: "estimated" },
			{ todo_key: "legal_readiness", on: "2027-01-13", basis: "estimated" },
			{ todo_key: "executed_lease", on: "2027-01-27", basis: "estimated" },
			{
				todo_key: "send_benefit_summary",
				on: "2027-01-27",
				basis: "estimated",
			},
		],
	});
	assert.deepEqual(forecastChain({ ...birchForecast, today }), {
		expected_signing_on: null,
		gap: null,
		stale: null,
		rows: [
			{ todo_key: "requirements", on: "2026-12-11", basis: "estimated" },
			{ todo_key: "market_survey", on: "2026-12-21", basis: "estimated" },
		],
	});
});

test("alongside work and partner checks leave main dates and arrows intact", () => {
	const original = facts();
	const list = original.checklist;
	const alongside = {
		id: "send_benefit_summary",
		label: "Send benefit summary",
		status: "not_recorded",
		finished_on: null,
		track: "alongside",
	} as const;
	const independent = {
		id: "offer_strategy",
		label: "Offer strategy",
		status: "complete",
		finished_on: "2030-06-13",
		completion_mode: "partner_checked",
	} as const;
	const plan = planOf({
		...original,
		checklist: {
			phases: list.phases.map((phase) =>
				phase.id === "negotiation"
					? {
							...phase,
							items: [alongside, independent, ...phase.items],
						}
					: phase,
			),
		},
	});
	const base = planOf(original);
	assert.deepEqual(row(plan, "loi_grid"), row(base, "loi_grid"));
	assert.equal(plan.expected_signing_on, base.expected_signing_on);
	assert.deepEqual(plan.arrows, base.arrows);
});

test("a confirmed untimed step anchors later estimates and survives an earlier gap", () => {
	const { business_terms: _, ...lengths } = LENGTHS;
	const { loi_grid: __, ...withGap } = lengths;
	const own_dates = { business_terms: "2030-07-20" };
	for (const earlierGap of [false, true]) {
		const plan = planOf(
			facts({
				lengths: earlierGap ? withGap : lengths,
				own_dates,
			}),
		);
		assert.equal(expectedTo(plan, "business_terms"), "2030-07-20");
		assert.equal(expectedTo(plan, "contract_draft"), "2030-07-30");
		assert.equal(
			plan.forecast_gap?.reason,
			earlierGap ? "missing_todo_length" : undefined,
		);
	}
});

test("seed-only phases forecast without aging the current work or raising forecast attention", () => {
	const input = facts({
		phase_entry_basis: "seeded_unknown",
		phase_entered_on: null,
		checklist: checklist(),
		critical_dates: [date("loi_expiry", "2030-06-16")],
	});
	const plan = planOf(input);
	assert.partialDeepStrictEqual(row(plan, "loi_submission"), {
		state: "current",
		from_on: null,
		day: null,
		expected_to_on: "2030-06-29",
	});
	assert.equal(plan.stale, null);
	assert.equal(forecastAttention(null, input, plan), null);
	const withFinish = planOf({
		...input,
		checklist: checklist({ loi_submission: "2030-04-01" }),
	});
	assert.partialDeepStrictEqual(row(withFinish, "loi_grid"), {
		state: "current",
		day: null,
	});
	assert.equal(withFinish.stale, null);
});

test("only an active deal's current main target can become stale", () => {
	const active = facts({ own_dates: { loi_grid: "2030-06-14" } });
	assert.deepEqual(planOf(active).stale, { phase: "negotiation", days: 10 });
	for (const input of [
		facts({ ...active, cohort: "closed_won" }),
		facts({ ...active, cohort: "lost" }),
		facts({ ...active, parked: true }),
	]) {
		assert.equal(planOf(input).stale, null);
		const critical = {
			...input,
			critical_dates: [date("loi_expiry", "2030-06-13")],
		};
		assert.equal(forecastAttention(null, critical, planOf(critical)), null);
	}
});

test("a finished to-do runs from the later of the last finish and its phase's start to its own finish", () => {
	const plan = planOf(facts());
	assert.partialDeepStrictEqual(row(plan, "market_survey"), {
		state: "finished",
		from_on: "2030-05-01",
		to_on: "2030-05-10",
	});
	assert.partialDeepStrictEqual(row(plan, "loi_submission"), {
		from_on: "2030-06-01",
		to_on: "2030-06-05",
	});
});

test("a to-do in a finished phase that never ticked is not recorded and has no days", () => {
	const missed = row(planOf(facts()), "tour_notes");
	assert.equal(missed?.state, "not_recorded");
	assert.equal(missed && "from_on" in missed, false);
	assert.equal(missed && "to_on" in missed, false);
	assert.equal(missed && "expected_to_on" in missed, false);
});

test("the to-do the deal is on counts its day from the last finish and is expected to end after its typical length", () => {
	const plan = planOf(facts());
	assert.partialDeepStrictEqual(row(plan, "loi_grid"), {
		state: "current",
		from_on: "2030-06-05",
		day: 11,
		typical_days: 21,
		expected_to_on: "2030-06-26",
	});
	const late = planOf(facts({ today: "2030-07-10" }));
	assert.equal(expectedTo(late, "loi_grid"), "2030-07-10");
});

test("to-dos ahead are expected one after another, and phases ahead follow them", () => {
	const plan = planOf(facts());
	assert.partialDeepStrictEqual(row(plan, "business_terms"), {
		state: "expected",
		expected_from_on: "2030-06-26",
		expected_to_on: "2030-07-16",
	});
	assert.partialDeepStrictEqual(row(plan, "contract_draft"), {
		expected_from_on: "2030-07-16",
		expected_to_on: "2030-07-26",
	});
	assert.deepEqual(plan.phases.slice(2, 6), [
		{
			phase: "site_selection",
			from_on: "2030-05-01",
			to_on: "2030-06-01",
			expected_from_on: null,
			expected_to_on: null,
		},
		{
			phase: "negotiation",
			from_on: "2030-06-01",
			to_on: null,
			expected_from_on: null,
			expected_to_on: "2030-07-16",
		},
		{
			phase: "legal",
			from_on: null,
			to_on: null,
			expected_from_on: "2030-07-16",
			expected_to_on: "2030-09-09",
		},
		{
			phase: "due_diligence",
			from_on: null,
			to_on: null,
			expected_from_on: "2030-09-09",
			expected_to_on: "2030-09-09",
		},
	]);
	assert.equal(plan.expected_signing_on, "2030-09-23");
	assert.equal(expectedTo(plan, "commission_received"), "2030-11-18");
});

test("arrows follow the workflow order between to-dos that have days", () => {
	const plan = planOf(facts());
	assert.deepEqual(
		plan.arrows.slice(0, 3).map(({ from, to }) => [from, to]),
		[
			["market_survey", "loi_submission"],
			["loi_submission", "loi_grid"],
			["loi_grid", "business_terms"],
		],
	);
	assert.ok(
		plan.arrows.some(
			(a) => a.from === "expiration_recorded" && a.to === "invoice_recorded",
		),
	);
	assert.ok(
		!plan.arrows.some((a) => a.from === "move_in" || a.to === "move_in"),
	);
});

test("a step runs from the day it was set to its due day under the phase it was set in, and a late one says so", () => {
	const step = (
		id: string,
		status: string,
		set_on: string,
		due_on: string,
	) => ({
		id,
		owner: "dell",
		status,
		set_on,
		due_on,
		done_on: status === "done" ? "2030-05-20" : null,
	});
	const plan = planOf(
		facts({
			steps: [
				step("late", "open", "2030-05-12", "2030-06-10"),
				step("ahead", "open", "2030-06-12", "2030-06-20"),
				step("done", "done", "2030-05-15", "2030-05-25"),
				step("cancelled", "cancelled", "2030-06-12", "2030-06-20"),
			],
		}),
	);
	assert.deepEqual(
		plan.rows.filter((r) => r.kind === "step"),
		[
			{
				kind: "step",
				id: "step:late",
				phase: "site_selection",
				owner: "dell",
				state: "late",
				from_on: "2030-05-12",
				to_on: "2030-06-10",
				done_on: null,
			},
			{
				kind: "step",
				id: "step:ahead",
				phase: "negotiation",
				owner: "dell",
				state: "open",
				from_on: "2030-06-12",
				to_on: "2030-06-20",
				done_on: null,
			},
			{
				kind: "step",
				id: "step:done",
				phase: "site_selection",
				owner: "dell",
				state: "done",
				from_on: "2030-05-15",
				to_on: "2030-05-25",
				done_on: "2030-05-20",
			},
		],
	);
});

test("only LOI expiry and lease commencement wait on a to-do, and one expected to finish too late is at risk", () => {
	const plan = planOf(
		facts({
			critical_dates: [
				date("loi_expiry", "2030-06-20", "proposed"),
				date("lease_commencement", "2030-12-01"),
				date("rent_start", "2030-07-01"),
				date("lease_end", "2035-01-01", "dropped"),
			],
		}),
	);
	assert.deepEqual(
		plan.rows.filter((r) => r.kind === "critical_date"),
		[
			{
				kind: "critical_date",
				id: "critical-date:example-loi_expiry",
				phase: "negotiation",
				label: "Example loi_expiry",
				on: "2030-06-20",
				status: "proposed",
				at_risk: true,
			},
			{
				kind: "critical_date",
				id: "critical-date:example-lease_commencement",
				phase: "closing",
				label: "Example lease_commencement",
				on: "2030-12-01",
				status: "open",
				at_risk: false,
			},
			{
				kind: "critical_date",
				id: "critical-date:example-rent_start",
				phase: null,
				label: "Example rent_start",
				on: "2030-07-01",
				status: "open",
				at_risk: false,
			},
		],
	);
	assert.deepEqual(plan.arrows.slice(-2), [
		{ from: "loi_grid", to: "critical-date:example-loi_expiry", at_risk: true },
		{
			from: "commencement_letter",
			to: "critical-date:example-lease_commencement",
			at_risk: false,
		},
	]);
	const cleared = planOf(
		facts({ critical_dates: [date("loi_expiry", "2030-06-20", "cleared")] }),
	);
	assert.equal(cleared.arrows.at(-1)?.at_risk, false);
});

test("a critical date carries its saved note, trimmed, and a blank note adds nothing", () => {
	const plan = planOf(
		facts({
			critical_dates: [
				{
					...date("other", "2030-06-20"),
					note: "  Notice goes to the landlord by certified mail  ",
				},
				{ ...date("rent_start", "2030-07-01"), note: "   " },
				{ ...date("lease_end", "2035-01-01"), note: null },
			],
		}),
	);
	assert.deepEqual(
		plan.rows.flatMap((row) =>
			row.kind === "critical_date" ? [[row.id, row.note]] : [],
		),
		[
			[
				"critical-date:example-other",
				"Notice goes to the landlord by certified mail",
			],
			["critical-date:example-rent_start", undefined],
			["critical-date:example-lease_end", undefined],
		],
	);
});

test("a recorded move-in sits on its own day and does not push the invoice", () => {
	const closed = {
		phase: "closed",
		phase_spans: [
			{ phase: "closing", from_on: "2030-05-01", to_on: "2030-05-28" },
			{ phase: "closed", from_on: "2030-05-28", to_on: null },
		],
	};
	const without = planOf(
		facts({
			...closed,
			checklist: checklist({
				expiration_recorded: "2030-05-20",
				invoice_recorded: "2030-06-10",
			}),
		}),
	);
	const recorded = planOf(
		facts({
			...closed,
			checklist: checklist({
				expiration_recorded: "2030-05-20",
				move_in: "2030-06-01",
				invoice_recorded: "2030-06-10",
			}),
		}),
	);
	const invoice = row(recorded, "invoice_recorded");
	const sameInvoice = row(without, "invoice_recorded");
	const move = row(recorded, "move_in");
	assert.equal(
		invoice?.state === "finished" ? invoice.from_on : null,
		"2030-05-28",
	);
	assert.equal(
		invoice?.state === "finished" ? invoice.from_on : null,
		sameInvoice?.state === "finished" ? sameInvoice.from_on : null,
	);
	assert.equal(move?.state, "finished");
	assert.equal(move?.state === "finished" ? move.from_on : null, "2030-06-01");
	assert.equal(move?.state === "finished" ? move.to_on : null, "2030-06-01");
	assert.ok(
		!recorded.arrows.some(
			(arrow) => arrow.from === "move_in" || arrow.to === "move_in",
		),
	);
});

test("a current to-do with no typical length, and every to-do after it, is expected with no days", () => {
	const plan = planOf(
		facts({
			lengths: {},
			checklist: checklist(),
			phase_spans: [
				{ phase: "negotiation", from_on: "2030-06-01", to_on: null },
			],
			today: "2030-06-15",
		}),
	);
	const submission = row(plan, "loi_submission");
	const grid = row(plan, "loi_grid");
	assert.equal(submission?.state, "expected");
	assert.equal(
		submission?.state === "expected"
			? submission.expected_from_on
			: "still-current",
		null,
	);
	assert.equal(
		submission?.state === "expected"
			? submission.expected_to_on
			: "still-current",
		null,
	);
	assert.equal(
		submission && "from_on" in submission ? submission.from_on : null,
		null,
	);
	assert.equal(submission && "day" in submission ? submission.day : null, null);
	assert.equal(grid?.state, "expected");
	assert.equal(
		grid?.state === "expected" ? grid.expected_from_on : "dated",
		null,
	);
	assert.equal(
		grid?.state === "expected" ? grid.expected_to_on : "dated",
		null,
	);
});

type Todo = NonNullable<ReturnType<typeof row>>;
type FinishedTodo = Extract<Todo, { state: "finished" }>;
type CurrentTodo = Extract<Todo, { state: "current" }>;
type ExpectedTodo = Extract<Todo, { state: "expected" }>;
type DaylessTodo = Extract<Todo, { state: "not_recorded" | "undated" }>;
type Assert<T extends true> = T;
type No<T, K extends string> = K extends keyof T ? false : true;
type Yes<T, K extends string> = K extends keyof T ? true : false;
type FinishedKeepsRecordedDays = [
	Assert<No<FinishedTodo, "expected_from_on">>,
	Assert<No<FinishedTodo, "expected_to_on">>,
	Assert<Yes<FinishedTodo, "from_on">>,
	Assert<Yes<FinishedTodo, "to_on">>,
];
type CurrentHoldsTheMix = [
	Assert<Yes<CurrentTodo, "from_on">>,
	Assert<Yes<CurrentTodo, "expected_to_on">>,
	Assert<Yes<CurrentTodo, "day">>,
	Assert<No<CurrentTodo, "to_on">>,
	Assert<No<CurrentTodo, "expected_from_on">>,
];
type ExpectedKeepsExpectedDays = [
	Assert<Yes<ExpectedTodo, "expected_from_on">>,
	Assert<Yes<ExpectedTodo, "expected_to_on">>,
	Assert<No<ExpectedTodo, "from_on">>,
	Assert<No<ExpectedTodo, "to_on">>,
];
type DaylessKeepsNoDays = [
	Assert<No<DaylessTodo, "from_on">>,
	Assert<No<DaylessTodo, "to_on">>,
	Assert<No<DaylessTodo, "expected_from_on">>,
	Assert<No<DaylessTodo, "expected_to_on">>,
	Assert<No<DaylessTodo, "day">>,
];

test("only the current to-do can hold a recorded start and an expected end", () => {
	const plan = planOf(facts());
	const finished = row(plan, "loi_submission");
	const current = row(plan, "loi_grid");
	const ahead = row(plan, "business_terms");
	const missing = row(plan, "tour_notes");
	const shape: [
		FinishedKeepsRecordedDays,
		CurrentHoldsTheMix,
		ExpectedKeepsExpectedDays,
		DaylessKeepsNoDays,
	] = [
		[true, true, true, true],
		[true, true, true, true, true],
		[true, true, true, true],
		[true, true, true, true, true],
	];
	assert.equal(shape.length, 4);
	assert.equal(finished?.state, "finished");
	assert.equal(finished && "expected_from_on" in finished, false);
	assert.equal(finished && "expected_to_on" in finished, false);
	assert.equal(current?.state, "current");
	assert.equal(current && "from_on" in current, true);
	assert.equal(current && "expected_to_on" in current, true);
	assert.equal(current && "to_on" in current, false);
	assert.equal(current && "expected_from_on" in current, false);
	assert.equal(ahead && "from_on" in ahead, false);
	assert.equal(ahead && "to_on" in ahead, false);
	assert.equal(missing?.state, "not_recorded");
	assert.equal(missing && "from_on" in missing, false);
	assert.equal(missing && "expected_to_on" in missing, false);
});

test("move-in has no day until one is recorded, and the 90-day check-in follows a recorded move-in", () => {
	const plan = planOf(facts());
	const move = row(plan, "move_in");
	const check = row(plan, "check_in_90_day");
	assert.equal(move?.state, "undated");
	assert.equal(move && "to_on" in move, false);
	assert.equal(move && "expected_to_on" in move, false);
	assert.equal(check?.state, "undated");
	assert.equal(check && "expected_to_on" in check, false);
	const movedIn = planOf(
		facts({ checklist: checklist({ move_in: "2030-06-01" }) }),
	);
	assert.partialDeepStrictEqual(row(movedIn, "check_in_90_day"), {
		state: "expected",
		expected_to_on: "2030-08-30",
	});
});

test("a March 1 closing with an April 1 recorded move-in expects the check-in June 30, and a target move-in sets no check-in", () => {
	const closed = {
		phase: "closed",
		outcome: "won",
		phase_spans: [{ phase: "closed", from_on: "2025-03-01", to_on: null }],
	};
	const recorded = planOf(
		facts({ ...closed, checklist: checklist({ move_in: "2025-04-01" }) }),
	);
	assert.partialDeepStrictEqual(row(recorded, "check_in_90_day"), {
		state: "expected",
		expected_to_on: "2025-06-30",
	});
	const forecast = planOf(
		facts({ ...closed, own_dates: { move_in: "2025-04-01" } }),
	);
	assert.equal(row(forecast, "check_in_90_day")?.state, "undated");
	const governed = planOf(
		facts({
			...closed,
			checklist: checklist({ move_in: "2025-04-01" }),
			own_dates: { check_in_90_day: "2025-07-20" },
		}),
	);
	assert.partialDeepStrictEqual(row(governed, "check_in_90_day"), {
		state: "expected",
		expected_to_on: "2025-07-20",
	});
});

test("a finished 90-day check-in shows finished on its day", () => {
	const plan = planOf(
		facts({
			checklist: checklist({
				move_in: "2030-06-01",
				check_in_90_day: "2030-08-15",
			}),
		}),
	);
	const check = row(plan, "check_in_90_day");
	assert.equal(check?.state, "finished");
	assert.equal(
		check?.state === "finished" ? check.from_on : null,
		"2030-08-15",
	);
	assert.equal(check?.state === "finished" ? check.to_on : null, "2030-08-15");
});

test("an unfinished move-in with a finished_on value is not finished", () => {
	const list = checklist();
	const plan = planOf(
		facts({
			checklist: {
				phases: list.phases.map((phase) => ({
					...phase,
					items: phase.items.map((item) =>
						item.id === "move_in"
							? { ...item, finished_on: "2030-06-01" }
							: item,
					),
				})),
			},
		}),
	);
	const move = row(plan, "move_in");
	assert.equal(move?.state, "undated");
	assert.equal(move && "to_on" in move, false);
});

test("a deal sitting more than twice the typical length on its to-do is stale and expects nothing", () => {
	assert.equal(planOf(facts({ today: "2030-07-17" })).stale, null);
	const plan = planOf(facts({ today: "2030-07-20" }));
	assert.deepEqual(plan.stale, { phase: "negotiation", days: 45 });
	assert.partialDeepStrictEqual(row(plan, "loi_grid"), {
		state: "current",
		day: 46,
		expected_to_on: null,
	});
	assert.partialDeepStrictEqual(row(plan, "business_terms"), {
		state: "expected",
		expected_from_on: null,
		expected_to_on: null,
	});
	assert.equal(plan.expected_signing_on, null);
	assert.equal(plan.phases.at(-1)?.expected_to_on, null);
});

test("a deal in Prospective Client expects Research after its typical stay, or is stale after twice that", () => {
	const pending = (from_on: string | null) =>
		facts({
			phase: "pending",
			checklist: checklist(),
			phase_spans: [{ phase: "pending", from_on, to_on: null }],
		});
	const plan = planOf(pending("2030-06-12"));
	assert.equal(row(plan, "before_research"), undefined);
	assert.partialDeepStrictEqual(plan.phases[0], {
		phase: "pending",
		from_on: "2030-06-12",
		expected_to_on: "2030-06-19",
	});
	assert.partialDeepStrictEqual(row(plan, "representation"), {
		state: "expected",
		expected_from_on: "2030-06-19",
	});
	assert.deepEqual(planOf(pending("2030-05-01")).stale, {
		phase: "pending",
		days: 45,
	});
	assert.partialDeepStrictEqual(row(planOf(pending(null)), "representation"), {
		expected_from_on: "2030-06-22",
	});
});

test("a lost deal expects nothing, and a to-do without a typical length ends what can be expected", () => {
	const lost = planOf(facts({ outcome: "lost" }));
	const lostGrid = row(lost, "loi_grid");
	assert.equal(lostGrid?.state, "not_recorded");
	assert.equal(lostGrid && "expected_to_on" in lostGrid, false);
	assert.equal(lost.expected_signing_on, null);
	const { business_terms: _, ...gap } = LENGTHS;
	const broken = planOf(facts({ lengths: gap }));
	assert.equal(expectedTo(broken, "business_terms"), null);
	assert.equal(expectedTo(broken, "contract_draft"), null);
	assert.equal(broken.expected_signing_on, null);
});

test("a recorded signing day is the expected signing day", () => {
	const plan = planOf(
		facts({ checklist: checklist({ executed_lease: "2030-06-10" }) }),
	);
	assert.equal(plan.expected_signing_on, "2030-06-10");
});

test("a partner’s own end day moves the to-dos that follow", () => {
	const original = planOf(facts());
	assert.equal(expectedTo(original, "business_terms"), "2030-07-16");
	const custom = planOf(facts({ own_dates: { business_terms: "2030-07-20" } }));
	assert.equal(expectedTo(custom, "business_terms"), "2030-07-20");
	assert.equal(expectedTo(custom, "contract_draft"), "2030-07-30");
	assert.notEqual(custom.expected_signing_on, original.expected_signing_on);
});

test("a forecast that runs past four-digit years gives later to-dos no expected days", () => {
	const plan = planOf(
		facts({
			lengths: { ...LENGTHS, contract_draft: 2_147_483_647 },
			own_dates: { business_terms: "9998-12-31" },
		}),
	);
	assert.equal(expectedTo(plan, "business_terms"), "9998-12-31");
	assert.equal(expectedTo(plan, "contract_draft"), null);
	assert.equal(expectedTo(plan, "attorney_comments"), null);
	assert.equal(plan.expected_signing_on, null);
});

test("forecast attention starts when the forecast first misses a date still ahead", () => {
	const risk = date("loi_expiry", "2030-06-20");
	const initial = facts({ critical_dates: [risk] });
	const hit = forecastAttention(null, initial, planOf(initial));
	assert.deepEqual(hit, {
		reason: "On pace to miss Example loi_expiry (Jun 20, 2030).",
		since: "2030-06-01",
	});
	const next = { ...initial, today: "2030-06-16" };
	assert.deepEqual(forecastAttention(null, next, planOf(next)), hit);
	const moved = {
		...next,
		phase_spans: [
			...next.phase_spans,
			{ phase: "negotiation", from_on: "2030-06-16", to_on: null },
		],
	};
	assert.equal(
		forecastAttention(null, moved, planOf(moved))?.since,
		"2030-06-16",
	);
	const dueToday = { ...initial, today: "2030-06-20" };
	assert.deepEqual(forecastAttention(null, dueToday, planOf(dueToday)), hit);
	for (const reason of [
		"Late step",
		"Date due within 7d",
		"No next step",
		"Email unanswered · 2d",
		"Suggestion waiting 2d",
		"Quiet 14d",
	]) {
		const concrete = { reason, since: "2030-06-19" };
		assert.equal(
			forecastAttention(concrete, initial, planOf(initial)),
			concrete,
		);
	}
});

test("a date that has passed is never at risk and raises no forecast attention", () => {
	for (const today of ["2030-06-21", "2030-06-28"]) {
		const passed = facts({
			today,
			critical_dates: [date("loi_expiry", "2030-06-20")],
		});
		const plan = planOf(passed);
		assert.equal(
			plan.rows.find((r) => r.kind === "critical_date")?.at_risk,
			false,
		);
		assert.equal(forecastAttention(null, passed, plan), null);
	}
});

// A purchase in Site Selection whose Research follows the approved v2 intake order.
const intake = (
	items: Record<
		string,
		Partial<Facts["checklist"]["phases"][number]["items"][number]>
	> = {},
): Facts => {
	const research = [
		["prepare_intake", "Prepare for the introduction"],
		["intro_call", "Lead the introduction call"],
		["record_intro", "Record the call with consent"],
		["requirements", "Confirm client requirements"],
		["representation", "Secure signed representation"],
		["bank_approval", "Verify funding approval"],
		["purchase_lease_analysis", "Compare purchase and lease"],
		["financing_prework", "Prepare purchase financing"],
	].map(([id = "", label = ""]) => ({
		id,
		label,
		status: "not_recorded",
		finished_on: null,
		...items[id],
	}));
	return facts({
		kind: "purchase",
		phase: "site_selection",
		checklist: {
			phases: [
				{ id: "research", items: research },
				{
					id: "site_selection",
					items: [
						{
							id: "market_survey",
							label: "Survey available properties",
							status: "not_recorded",
							finished_on: null,
						},
					],
				},
			],
		},
		phase_spans: [
			{ phase: "research", from_on: "2030-04-01", to_on: "2030-05-01" },
			{ phase: "site_selection", from_on: "2030-05-01", to_on: null },
		],
		lengths: { market_survey: 30 },
	});
};
const todoIds = (plan: Plan) =>
	plan.rows.flatMap((r) => (r.kind === "todo" ? [r.id] : []));

test("intake topics fold into one Onboarding call dated by the call, with each topic on its checklist", () => {
	const plan = planOf(
		intake({
			intro_call: { status: "complete", finished_on: "2030-04-03" },
			requirements: { status: "complete", finished_on: "2030-04-05" },
			record_intro: { status: "skipped", skip_reason: "Client declined" },
		}),
	);
	assert.deepEqual(todoIds(plan), [
		"intro_call",
		"representation",
		"bank_approval",
		"market_survey",
	]);
	assert.deepEqual(row(plan, "intro_call"), {
		kind: "todo",
		id: "intro_call",
		phase: "research",
		label: "Onboarding call",
		typical_days: null,
		state: "finished",
		from_on: "2030-04-01",
		to_on: "2030-04-03",
		parts: [
			{
				id: "prepare_intake",
				label: "Prepare for the introduction",
				state: "covered",
				on: null,
			},
			{
				id: "record_intro",
				label: "Record the call with consent",
				state: "skipped",
				on: null,
			},
			{
				id: "requirements",
				label: "Confirm client requirements",
				state: "recorded",
				on: "2030-04-05",
			},
			{
				id: "purchase_lease_analysis",
				label: "Compare purchase and lease",
				state: "covered",
				on: null,
			},
		],
	});
});

// The v2 purchase intake read the way the Deal page reads it: approved steps, recorded progress and evidence.
const INTAKE_STEPS = [
	["prepare_intake", "Prepare for the introduction"],
	["intro_call", "Lead the introduction call"],
	["record_intro", "Record the call with consent"],
	["requirements", "Confirm client requirements"],
	["representation", "Secure signed representation"],
	["bank_approval", "Verify funding approval"],
	["purchase_lease_analysis", "Compare purchase and lease"],
	["financing_prework", "Prepare purchase financing"],
] as const;
type ReadFacts = Parameters<typeof planForRead>[0];
type Progress = { finished_on?: string; skip_reason?: string };
const intakeRead = ({
	progress = {},
	evidence = [],
	own_dates = {},
	today = "2030-05-20",
}: {
	progress?: Record<string, Progress>;
	evidence?: [todo_key: string, occurred_on: string, source_kind?: string][];
	own_dates?: Record<string, string>;
	today?: string;
}) => {
	const steps = INTAKE_STEPS.map(([todo_key, label], position) => {
		const { finished_on = null, skip_reason = null } = progress[todo_key] ?? {};
		return {
			todo_key,
			label,
			phase: "research",
			position,
			completion_mode: "evidence" as const,
			track: "main" as const,
			notes: null,
			skipped: skip_reason !== null,
			skip_reason,
			finished_on,
			settled: finished_on !== null,
			skip_by: skip_reason === null ? null : "joe",
			checked_by: finished_on === null ? null : "joe",
			legacy_attestation: false,
		};
	});
	const facts: ReadFacts = {
		id: "example-deal",
		owner: "joe",
		reason: null,
		type: null,
		kind: "purchase",
		renewal_lease_unrecorded: false,
		invoiced_on: null,
		workflow: {
			id: "example-workflow",
			selector: "standard",
			deal_kind: "purchase",
			forecast_kind: "purchase",
			healthcare: true,
			state: "current",
			version: 1,
			steps,
		},
		step_evidence: evidence.map(
			([todo_key, occurred_on, source_kind = "call_report"], n) => ({
				todo_key,
				source_kind,
				source_id: `example-call-${n}`,
				occurred_on,
				detail: "Call with consent and a named purpose",
			}),
		),
		phase: "research",
		outcome: null,
		phase_spans: [{ phase: "research", from_on: "2030-05-01", to_on: null }],
		lengths: Object.fromEntries(INTAKE_STEPS.map(([key]) => [key, 5])),
		own_dates,
		steps: [],
		critical_dates: [],
		today,
		attention: null,
	};
	return planForRead(facts).plan;
};

test("the earliest call report on any intake topic dates an unrecorded Onboarding call", () => {
	const reported = intakeRead({
		evidence: [
			["requirements", "2030-05-14"],
			["record_intro", "2030-05-12"],
		],
	});
	assert.partialDeepStrictEqual(row(reported, "intro_call"), {
		state: "finished",
		to_on: "2030-05-12",
	});
	assert.deepEqual(
		row(reported, "intro_call")?.parts?.map(({ id, state, on }) => [
			id,
			state,
			on,
		]),
		[
			["prepare_intake", "covered", null],
			["record_intro", "covered", null],
			["requirements", "recorded", "2030-05-14"],
			["purchase_lease_analysis", "covered", null],
		],
	);
	assert.partialDeepStrictEqual(
		row(
			intakeRead({ evidence: [["record_intro", "2030-05-12"]] }),
			"intro_call",
		),
		{ state: "finished", to_on: "2030-05-12" },
		"a report on a topic without its own proof still dates the call",
	);
	assert.partialDeepStrictEqual(
		row(
			intakeRead({
				progress: { intro_call: { finished_on: "2030-05-15" } },
				evidence: [["record_intro", "2030-05-12"]],
			}),
			"intro_call",
		),
		{ state: "finished", to_on: "2030-05-15" },
		"a partner's own record of the call outranks a report",
	);
	assert.partialDeepStrictEqual(
		row(
			intakeRead({
				progress: { intro_call: { skip_reason: "Example: met by email" } },
				evidence: [["record_intro", "2030-05-12"]],
			}),
			"intro_call",
		),
		{
			state: "skipped",
			parts: [
				"prepare_intake",
				"record_intro",
				"requirements",
				"purchase_lease_analysis",
			].map((id) => ({ id, state: "open" })),
		},
		"a partner's skip outranks a call report and covers no topic",
	);
	const uncalled = intakeRead({
		evidence: [
			["record_intro", "2030-05-12", "workflow_email"],
			["financing_prework", "2030-05-12"],
		],
	});
	assert.equal(row(uncalled, "intro_call")?.state, "current");
	assert.deepEqual(
		row(uncalled, "intro_call")?.parts?.map(({ state }) => state),
		["open", "open", "open", "open"],
	);
	assert.notEqual(
		row(uncalled, "bank_approval")?.state,
		"finished",
		"a call report dates only the Onboarding call",
	);
});

test("a target saved on a topic the Onboarding call covers neither stalls nor moves the forecast", () => {
	const checked = { intro_call: { finished_on: "2030-05-10" } };
	const plain = intakeRead({ progress: checked, today: "2030-05-12" });
	assert.equal(plain.stale, null);
	assert.equal(
		row(plain, "intro_call")?.parts?.find(({ id }) => id === "requirements")
			?.state,
		"covered",
	);
	assert.partialDeepStrictEqual(row(plain, "representation"), {
		state: "current",
		expected_to_on: "2030-05-15",
	});
	for (const target_on of ["2030-05-11", "2030-06-15"])
		assert.deepEqual(
			intakeRead({
				progress: checked,
				own_dates: { requirements: target_on },
				today: "2030-05-12",
			}),
			plain,
			`a hidden ${target_on} target`,
		);
	const working = intakeRead({ today: "2030-05-02" });
	assert.deepEqual(
		intakeRead({
			own_dates: { record_intro: "2030-06-15" },
			today: "2030-05-02",
		}),
		working,
		"a hidden topic's target cannot move an open call either",
	);
});

test("purchase financing prep folds into one funding approval milestone", () => {
	const plan = planOf(
		intake({
			financing_prework: { status: "complete", finished_on: "2030-04-20" },
		}),
	);
	assert.equal(todoIds(plan).includes("financing_prework"), false);
	assert.partialDeepStrictEqual(row(plan, "bank_approval"), {
		label: "Secure funding approval",
		state: "not_recorded",
		parts: [
			{
				id: "financing_prework",
				label: "Prepare purchase financing",
				state: "recorded",
				on: "2030-04-20",
			},
		],
	});
	const lease = planOf({
		...facts(),
		checklist: {
			phases: [
				{
					id: "research",
					items: [
						{
							id: "bank_approval",
							label: "Verify funding approval",
							status: "not_recorded",
							finished_on: null,
						},
					],
				},
			],
		},
	});
	assert.equal(row(lease, "bank_approval")?.label, "Secure funding approval");
	const elsewhere = intake();
	const [research, siteSelection] = elsewhere.checklist.phases;
	const moved = research?.items.find(({ id }) => id === "financing_prework");
	assert.ok(research && siteSelection && moved);
	const split = planOf({
		...elsewhere,
		checklist: {
			phases: [
				{ ...research, items: research.items.filter((item) => item !== moved) },
				{ ...siteSelection, items: [...siteSelection.items, moved] },
			],
		},
	});
	assert.equal(
		row(split, "financing_prework")?.label,
		"Prepare purchase financing",
	);
	assert.equal(row(split, "bank_approval")?.parts, undefined);
	assert.equal(row(lease, "bank_approval")?.parts, undefined);
});

test("a folded row takes the timing of the topic the deal is working on", () => {
	const plan = planOf({
		...intake({
			prepare_intake: { status: "complete", finished_on: "2030-06-01" },
			intro_call: { completion_mode: "partner_checked" },
		}),
		phase: "research",
		today: "2030-06-02",
		phase_spans: [{ phase: "research", from_on: "2030-06-01", to_on: null }],
		lengths: { intro_call: 3, record_intro: 2, requirements: 5 },
	});
	assert.partialDeepStrictEqual(row(plan, "intro_call"), {
		label: "Onboarding call",
		state: "current",
		from_on: "2030-06-01",
		expected_to_on: "2030-06-03",
	});
	assert.equal(
		plan.rows.some((r) => r.kind === "todo" && r.id === "prepare_intake"),
		false,
	);
	assert.ok(
		plan.arrows.every(
			({ from, to }) =>
				!["record_intro", "requirements"].includes(from) &&
				!["record_intro", "requirements"].includes(to),
		),
	);
});

test("approved workflow and stable progress drive Overview, Plan, Timeline and suggestions", async (t) => {
	const { db, setup, cleanup, readerUrl, save, request } = doorTest();
	await setup();
	t.after(cleanup);
	await freezeAtCentralEvening(db);
	const joe = randomUUID();
	const client = randomUUID();
	const deal = randomUUID();
	const comparison = randomUUID();
	const unknown = randomUUID();
	const stagedPurchase = randomUUID();
	const stagedReset = randomUUID();
	const property = randomUUID();
	const oldLease = randomUUID();
	const newLease = randomUUID();
	const document = randomUUID();
	const guidance = randomUUID();
	const partner = { user: "joe" };

	await db.query(`
		set engine.job = 'old_system';
		alter table proposal drop constraint workflow_proposal_requires_key;
		insert into role values ('client', 'Client');
		insert into how_found values ('referral', 'Referral');
		insert into phase (slug, label)
			select phase, phase from unnest(array['pending', 'research', 'site_selection', 'negotiation',
				'legal', 'due_diligence', 'closing', 'closed']) phase;
		insert into deal_kind values ('lease', 'Lease'), ('purchase', 'Purchase'),
			('other', 'Other'), ('build_to_suit', 'Build to suit');
		insert into deal_reason values ('renewal', 'Renewal');
		select seed_knowledge_workflows();
		insert into todo (key, completion_mode) values ('example_readiness', 'partner_checked');
		insert into typical_length (deal_kind, todo, days)
			select kind.slug, todo.key, 2 from deal_kind kind cross join todo;
		insert into party (id, kind, name, how_found) values
			('${joe}', 'person', 'Example Joe', null), ('${client}', 'company', 'Example Practice', 'referral');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true);
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into property (id, address) values ('${property}', 'Example Suite');
		insert into deal (id, name, kind, owner_user_id) values
			('${deal}', 'Example Lease', 'lease', '${joe}'),
			('${comparison}', 'Example Comparison', 'lease', '${joe}'),
			('${unknown}', 'Example Unknown', 'build_to_suit', '${joe}'),
			('${stagedPurchase}', 'Example Staged Purchase', 'purchase', '${joe}'),
			('${stagedReset}', 'Example Staged Reset', 'lease', '${joe}');
		insert into deal_party (deal_id, party_id, role)
			select id, '${client}', 'client' from deal;
		insert into deal_phase_change (deal_id, phase, happened_at) values
			('${deal}', 'research', now()), ('${comparison}', 'pending', now()),
			('${unknown}', 'pending', now()), ('${stagedPurchase}', 'research', now()),
			('${stagedReset}', 'research', now());
		insert into deal_property values ('${deal}', '${property}');
		insert into lease (id, party_id, property_id, deal_id) values
			('${oldLease}', '${client}', '${property}', null), ('${newLease}', '${client}', '${property}', '${deal}');
		insert into document (id, name, r2_key) values ('${document}', 'Example signed lease', 'example-signed-lease');
		insert into lease_version (lease_id, version, document_id, executed_on, expiration_on)
			values ('${newLease}', 1, '${document}', date '2000-01-15', date '2099-01-01');
		set engine.job = '';
		set engine.user_id = '${joe}';
	`);
	const detail = async (id: string = deal) => {
		const page = await nextPartnerRead(readerUrl, "joe", (tx) =>
			readNextDealDetail(tx, id),
		);
		assert.ok(!("error" in page));
		return page;
	};
	const initial = await detail();
	assert.equal(initial.checklist.template_state, "approval_pending");
	assert.ok(initial.plan.rows.some((row) => row.id === "move_in"));
	assert.equal(
		(await detail(unknown)).checklist.workflow?.state,
		"approval_pending",
	);

	const { rows: workflows } = await db.query<{
		id: string;
		selector: string;
		deal_kind: string;
	}>("select id, selector, deal_kind from workflow");
	const lease = workflows.find(
		(w) => w.selector === "standard" && w.deal_kind === "lease",
	);
	assert.ok(lease);
	const approve = async (id: string, version: number) => {
		await db.query(
			"select decide_knowledge_revision($1, $2, 'draft', 'proposed', null, null)",
			[id, version],
		);
		await db.query(
			"select decide_knowledge_revision($1, $2, 'proposed', 'approved', '2000-01-01', '2000-01-01')",
			[id, version],
		);
	};
	const suggest = async (dealId = deal) => {
		const [status, body] = await save(
			{ job: "workflow_suggestions" },
			"deals/workflow-suggestions",
			{ idempotency_key: randomUUID() },
		);
		assert.equal(status, 200, JSON.stringify(body));
		const { rows } = await db.query<{ id: string; todo_key: string }>(
			"select id, todo_key from proposal where deal_id = $1 and kind = 'workflow_step' and status = 'pending'",
			[dealId],
		);
		return rows[0];
	};
	assert.equal((await suggest())?.todo_key, "representation");
	await approve(lease.id, 1);
	assert.equal((await detail()).checklist.workflow?.state, "approval_pending");
	assert.equal((await suggest(stagedPurchase))?.todo_key, "representation");
	const purchaseBeforeCutover = await detail(stagedPurchase);
	assert.equal(
		purchaseBeforeCutover.checklist.workflow?.state,
		"approval_pending",
	);
	await db.query(await readSchema("enforce-workflow-proposal-key.sql"));
	assert.equal((await detail()).checklist.workflow?.state, "current");
	await t.test(
		"Reset keeps a lease date hidden by the pending purchase workflow",
		async () => {
			const switchKind = (kind: "lease" | "purchase") =>
				db.query("update deal set kind = $2 where id = $1", [
					stagedReset,
					kind,
				]);
			const saveDate = async (fields: Record<string, string>) => {
				const [status, body] = await save(
					partner,
					`deals/${stagedReset}/plan-dates`,
					{
						...fields,
						base_version: (await detail(stagedReset)).plan.base_version,
						idempotency_key: randomUUID(),
					},
				);
				assert.equal(status, 200, JSON.stringify(body));
			};
			assert.equal(
				(await detail(stagedReset)).checklist.workflow?.state,
				"current",
			);
			await saveDate({ todo: "move_in", target_on: "2090-02-01" });
			await switchKind("purchase");
			assert.equal(
				(await detail(stagedReset)).checklist.workflow?.state,
				"approval_pending",
			);
			await saveDate({
				todo: "purchase_lease_analysis",
				target_on: "2090-03-01",
			});
			assert.deepEqual((await detail(stagedReset)).plan.own_dates, {
				purchase_lease_analysis: "2090-03-01",
			});
			await saveDate({});
			assert.deepEqual((await detail(stagedReset)).plan.own_dates, {});
			await switchKind("lease");
			assert.deepEqual((await detail(stagedReset)).plan.own_dates, {
				move_in: "2090-02-01",
			});
			const { rows: history } = await db.query(
				`select new_value->>'target_on' as target from change where table_name = 'deal_plan_date'
			and record = jsonb_build_object('deal_id', $1::uuid, 'todo', 'move_in')`,
				[stagedReset],
			);
			assert.deepEqual(history, [{ target: "2090-02-01" }]);
		},
	);
	const unapprovedPurchase = await detail(stagedPurchase);
	assert.equal(
		unapprovedPurchase.checklist.workflow?.state,
		"approval_pending",
	);
	assert.ok(
		unapprovedPurchase.plan.rows.some(
			({ id }) => id === "purchase_lease_analysis",
		),
	);
	assert.equal((await suggest(stagedPurchase))?.todo_key, "representation");
	const [dateStatus, dateBody] = await save(
		partner,
		`deals/${stagedPurchase}/plan-dates`,
		{
			todo: "purchase_lease_analysis",
			target_on: "2090-01-01",
			base_version: unapprovedPurchase.plan.base_version,
			idempotency_key: randomUUID(),
		},
	);
	assert.equal(dateStatus, 200, JSON.stringify(dateBody));
	for (const workflow of workflows)
		if (workflow.id !== lease.id) await approve(workflow.id, 1);
	const purchaseAfterCutover = await detail(stagedPurchase);
	assert.equal(purchaseAfterCutover.checklist.workflow?.state, "current");
	assert.equal(
		purchaseAfterCutover.plan.own_dates.purchase_lease_analysis,
		"2090-01-01",
	);
	assert.equal(
		(await detail(unknown)).checklist.template_state,
		"deal_type_unknown",
	);
	const draftVersion = async (version: number) => {
		await db.query(
			"insert into knowledge_revision (item_id, title) values ($1, 'Example revised workflow')",
			[lease.id],
		);
		await db.query(
			"insert into knowledge_revision_topic (item_id, version, topic) values ($1, $2, 'deal_workflow')",
			[lease.id, version],
		);
		await db.query(
			"insert into knowledge_source (item_id, version, locator) values ($1, $2, 'Example workflow source')",
			[lease.id, version],
		);
		await db.query(
			`insert into playbook_step (workflow_id, version, todo_key, phase, position, label, common)
			select workflow_id, $2, todo_key, phase, position, label, common from playbook_step
			where workflow_id = $1 and version = 1`,
			[lease.id, version],
		);
	};
	await draftVersion(2);
	await db.query(
		`insert into playbook_step (workflow_id, version, todo_key, phase, position, label, common, notes)
		values ($1, 2, 'example_readiness', 'research', 99, 'Example readiness', false, 'Example condition')`,
		[lease.id],
	);
	await db.query(
		`insert into knowledge_scope (item_id, version, todo_key, deal_id)
		values ($1, 2, 'example_readiness', $2)`,
		[lease.id, deal],
	);
	await approve(lease.id, 2);
	await db.query(
		"select write_deal_todo_skip($1, 'requirements', 'Example waiver')",
		[deal],
	);

	await db.query(
		"insert into knowledge_item (id, kind) values ($1, 'rule_of_thumb')",
		[guidance],
	);
	await db.query(
		`insert into knowledge_revision (item_id, title, measure, unit, amount)
		values ($1, 'Example guidance', 'space_per_operatory', 'square_feet_per_operatory', 100)`,
		[guidance],
	);
	await db.query(
		"insert into knowledge_revision_topic (item_id, version, topic) values ($1, 1, 'deal_workflow')",
		[guidance],
	);
	await db.query(
		"insert into knowledge_scope (item_id, version, todo_key) values ($1, 1, 'representation')",
		[guidance],
	);
	await db.query(
		"insert into knowledge_source (item_id, version, locator) values ($1, 1, 'Example dimension source')",
		[guidance],
	);
	await approve(guidance, 1);
	await db.query(
		`insert into playbook_override (todo_key, client_party_id, deal_id, item_id, version, amount, reason) values
		('representation', $1, null, $2, 1, 105, 'Example client reason'),
		('representation', null, $3, $2, 1, 110, 'Example deal reason')`,
		[client, guidance, deal],
	);

	const first = await detail();
	const research = first.checklist.phases.find(
		(phase) => phase.id === "research",
	);
	assert.deepEqual(
		research?.items.map(({ id, status, skip_reason }) => [
			id,
			status,
			skip_reason,
		]),
		[
			["representation", "not_recorded", null],
			["requirements", "skipped", "Example waiver"],
			["example_readiness", "not_recorded", null],
		],
	);
	const signing = first.checklist.phases
		.flatMap(({ items }) => items)
		.find(({ id }) => id === "executed_lease");
	assert.equal(signing?.finished_on, "2000-01-15");
	assert.equal(signing?.status, "complete");
	assert.partialDeepStrictEqual(
		first.plan.rows.find(({ id }) => id === "requirements"),
		{
			state: "skipped",
			skip_reason: "Example waiver",
		},
	);
	assert.ok(
		first.plan.arrows.every(
			({ from, to }) => from !== "requirements" && to !== "requirements",
		),
	);
	assert.equal(first.plan.workflow?.version, 2);
	assert.partialDeepStrictEqual(research?.items[0], {
		guidance: [
			{
				item_id: guidance,
				version: 1,
				amount: "100",
				override: {
					amount: "110",
					upper_amount: null,
					reason: "Example deal reason",
					target: "deal",
				},
			},
		],
	});
	assert.partialDeepStrictEqual(
		(await detail(comparison)).checklist.phases.find(
			({ id }) => id === "research",
		)?.items[0],
		{
			guidance: [{ override: { amount: "105", target: "client" } }],
		},
	);
	const timeline = await nextPartnerRead(
		readerUrl,
		"joe",
		async (tx) =>
			(
				await readNextBoard(tx, {
					partner: "joe",
					workspace: "all",
					account_client_id: null,
				})
			).deals.find(({ id }) => id === deal)?.timeline,
	);
	assert.equal(timeline?.workflow?.version, 2);
	assert.deepEqual(
		timeline?.rows.filter((row) => row.kind === "todo").map(({ id }) => id),
		["representation", "requirements", "example_readiness"],
	);

	const date = async (days: number) => {
		const {
			rows: [row],
		} = await db.query<{ target: string }>(
			"select (knowledge_business_day() + $1::int)::text as target",
			[days],
		);
		assert.ok(row);
		return row.target;
	};
	const put = async (id: string, fields: object) =>
		save(partner, `deals/${id}/plan-dates`, {
			...fields,
			base_version: (await detail(id)).plan.base_version,
			idempotency_key: randomUUID(),
		});
	const additionTarget = await date(45);
	const moveTarget = await date(120);
	assert.equal(
		(
			await put(deal, { todo: "example_readiness", target_on: additionTarget })
		)[0],
		200,
	);
	assert.equal(
		(
			await put(comparison, {
				todo: "example_readiness",
				target_on: additionTarget,
			})
		)[0],
		400,
	);
	assert.equal(
		(await put(deal, { todo: "move_in", target_on: moveTarget }))[0],
		200,
	);
	assert.deepEqual((await detail()).plan.own_dates, {
		example_readiness: additionTarget,
		move_in: moveTarget,
	});
	assert.deepEqual((await detail(comparison)).plan.own_dates, {});

	const dismiss = async (id: string) => {
		const [status, body] = await save(partner, `proposals/${id}/decision`, {
			idempotency_key: randomUUID(),
			decision: "dismiss",
		});
		assert.equal(status, 200, JSON.stringify(body));
	};
	const proposal = await suggest();
	assert.equal(proposal?.todo_key, "representation");
	assert.ok(proposal);
	await dismiss(proposal.id);

	await db.query(
		"update deal set reason = 'renewal', renews_lease_id = $2 where id = $1",
		[deal, oldLease],
	);
	assert.equal((await detail()).checklist.workflow?.selector, "renewal");
	assert.deepEqual((await detail()).plan.own_dates, {});
	const renewal = await suggest();
	assert.equal(renewal?.todo_key, "current_lease_abstraction");
	assert.ok(renewal);
	await dismiss(renewal.id);
	await db.query(
		"update deal set reason = null, renews_lease_id = null where id = $1",
		[deal],
	);
	assert.equal((await detail()).plan.own_dates.move_in, moveTarget);

	await db.query("update deal set kind = 'purchase' where id = $1", [deal]);
	assert.deepEqual((await detail()).plan.own_dates, {});
	assert.equal((await put(deal, {}))[0], 200);
	const purchase = await suggest();
	assert.equal(purchase?.todo_key, "purchase_lease_analysis");
	assert.ok(purchase);
	await dismiss(purchase.id);
	await db.query("update deal set kind = 'lease' where id = $1", [deal]);
	assert.deepEqual((await detail()).plan.own_dates, {
		example_readiness: additionTarget,
		move_in: moveTarget,
	});

	await draftVersion(3);
	await db.query(
		"update playbook_step set label = 'Example renamed representation' where workflow_id = $1 and version = 3 and todo_key = 'representation'",
		[lease.id],
	);
	await approve(lease.id, 3);
	assert.partialDeepStrictEqual(
		(await detail()).checklist.phases.find(({ id }) => id === "research")
			?.items[0],
		{
			id: "representation",
			label: "Example renamed representation",
			settled: true,
		},
	);
	assert.equal(await suggest(), undefined);
	const { rows: history } = await db.query(
		`select new_value->>'target_on' as target from change where table_name = 'deal_plan_date'
		and record = jsonb_build_object('deal_id', $1::uuid, 'todo', 'move_in')`,
		[deal],
	);
	assert.deepEqual(history, [{ target: moveTarget }]);
	await db.query(
		"select write_deal_todo_skip($1, 'move_in', 'Example temporary waiver')",
		[deal],
	);
	await db.query("select complete_deal_todo($1, $2, 3, 'move_in')", [
		deal,
		lease.id,
	]);
	const moveIn = async () =>
		(await detail()).checklist.phases
			.flatMap(({ items }) => items)
			.find(({ id }) => id === "move_in");
	assert.partialDeepStrictEqual(await moveIn(), {
		status: "skipped",
		skip_reason: "Example temporary waiver",
	});
	await db.query("update deal set kind = 'purchase' where id = $1", [deal]);
	assert.equal(await moveIn(), undefined);
	await db.query("update deal set kind = 'lease' where id = $1", [deal]);
	assert.partialDeepStrictEqual(await moveIn(), {
		status: "skipped",
		skip_reason: "Example temporary waiver",
	});
	await db.query(
		"revoke execute on function workflow_plan_for_deal(uuid) from engine_reader",
	);
	const failed = await request(partner, `deals/${deal}`, { method: "GET" }, {});
	assert.equal(failed.status, 500);
});

test("signed-in Plan and Deals Timeline share the forecast without implicit saves", async (t) => {
	const { db, setup, cleanup, request, save } = doorTest();
	await setup();
	t.after(cleanup);
	await freezeAtCentralEvening(db);

	const joe = randomUUID();
	const client = randomUUID();
	const property = randomUUID();
	const oldLease = randomUUID();
	await db.query(`
		set engine.job = 'old_system';
		insert into role values ('client', 'Client');
		insert into how_found values ('referral', 'Referral');
		insert into phase (slug, label)
			select phase, phase from unnest(array['pending', 'research', 'site_selection',
				'negotiation', 'legal', 'due_diligence', 'closing', 'closed', 'dead']) phase;
		insert into deal_kind values ('lease', 'Lease'), ('purchase', 'Purchase'),
			('land', 'Land'), ('other', 'Other');
		insert into deal_reason values ('start_up', 'Startup'), ('renewal', 'Renewal');
		select seed_knowledge_workflows();
		insert into party (id, kind, name, how_found) values
			('${joe}', 'person', 'Example Joe', null), ('${client}', 'company', 'Example Practice', 'referral');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true);
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into property (id, address) values ('${property}', 'Example Suite');
		insert into lease (id, party_id, property_id) values ('${oldLease}', '${client}', '${property}');
		set engine.job = '';
		set engine.user_id = '${joe}';
		select decide_knowledge_revision(id, 1, 'draft', 'proposed', null, null) from workflow;
		select decide_knowledge_revision(id, 1, 'proposed', 'approved', '2000-01-01', '2000-01-01') from workflow;
	`);
	await db.query(await readSchema("enforce-workflow-proposal-key.sql"));
	await db.query(await readSchema("seed-typical-lengths.sql"));
	const {
		rows: [clock],
	} = await db.query<{ today: string }>(
		"select knowledge_business_day()::text as today",
	);
	assert.ok(clock);
	assert.equal(clock.today, centralEvening.day);
	const day = (offset: number) =>
		new Date(Date.parse(clock.today) + offset * 86_400_000)
			.toISOString()
			.slice(0, 10);
	const target = day(198); // June 15 in the rehearsal fixture with November 29 as today.

	const addDeal = async (
		name: string,
		options: {
			phase?: string;
			kind?: string | null;
			reason?: string | null;
			renewal?: boolean;
			stale?: boolean;
			seedTarget?: boolean;
		} = {},
	) => {
		const {
			phase = "negotiation",
			kind = "lease",
			renewal = false,
			reason = renewal ? "renewal" : "start_up",
			stale = false,
			seedTarget = !renewal,
		} = options;
		const deal = randomUUID();
		await db.query(
			"insert into deal (id, name, kind, reason, owner_user_id, renews_lease_id) values ($1, $2, 'lease', $3, $4, $5)",
			[deal, name, reason, joe, renewal ? oldLease : null],
		);
		await db.query(
			"insert into deal_party (deal_id, party_id, role) values ($1, $2, 'client')",
			[deal, client],
		);
		await db.query(
			`
			insert into deal_phase_change (deal_id, phase, happened_at, reason)
			values ($1, $2, $3::date + time '18:00', case when $2 = 'dead' then 'Example ended' end)
		`,
			[deal, phase, day(stale ? -51 : phase === "pending" ? 0 : -17)],
		);
		await db.query(
			`
			insert into deal_todo_progress (deal_id, todo_key, completed_at)
			select $1, key, day::date + time '18:00'
			from unnest($2::text[], $3::text[]) as facts(key, day)
		`,
			[
				deal,
				["representation", "requirements", "market_survey", "loi_submission"],
				(stale ? [-49, -47, -45, -43] : [-15, -11, -9, -9]).map(day),
			],
		);
		const {
			rows: [milestone],
		} = await db.query<{ id: string; on: string }>(
			`
			insert into critical_date (deal_id, kind, due_on, source)
			values ($1, 'loi_expiry', $2, 'Example date')
			returning id, due_on::text as "on"
		`,
			[deal, day(stale ? -33 : 1)],
		);
		assert.ok(milestone);
		await db.query("update critical_date set status = 'open' where id = $1", [
			milestone.id,
		]);
		if (seedTarget)
			await db.query("select write_deal_plan_date($1, 'move_in', $2)", [
				deal,
				target,
			]);
		if (kind !== "lease")
			await db.query("update deal set kind = $2 where id = $1", [deal, kind]);
		return {
			deal,
			milestone: { ...milestone, id: `critical-date:${milestone.id}` },
		};
	};

	const get = async <T>(path: string): Promise<T> => {
		const response = await request(
			{ user: "joe" },
			path,
			{ method: "GET" },
			{},
		);
		assert.equal(response.status, 200);
		return response.json();
	};
	const savedState = async (deal: string) =>
		(
			await db.query<{
				changes: string;
				revision: number | null;
				target: string | null;
			}>(
				`
			select (select count(*) from change) as changes,
				(select max(id) from change where table_name = 'deal_plan_date'
					and record @> jsonb_build_object('deal_id', $1::uuid))::float8 as revision,
				(select target_on::text from deal_plan_date where deal_id = $1 and todo = 'move_in') as target
		`,
				[deal],
			)
		).rows[0];
	type DetailPlan = Extract<
		Awaited<ReturnType<typeof readNextDealDetail>>,
		{ plan: object }
	>["plan"];
	type Board = Awaited<ReturnType<typeof readNextBoard>>;
	const read = async (
		fixture: Awaited<ReturnType<typeof addDeal>>,
		signing?: string | null,
	) => {
		const { deal, milestone } = fixture;
		const saved = await savedState(deal);
		const { plan }: { plan: DetailPlan } = await get(`deals/${deal}`);
		assert.deepEqual(await savedState(deal), saved);
		const board: Board = await get("deals?workspace=all");
		assert.deepEqual(await savedState(deal), saved);
		const timeline = board.deals.find(({ id }) => id === deal)?.timeline;
		assert.ok(timeline);
		assert.equal(Object.hasOwn(timeline, "forecast_gap"), false);
		assert.equal(timeline.expected_signing_on, plan.expected_signing_on);
		if (signing !== undefined) assert.equal(plan.expected_signing_on, signing);
		assert.deepEqual(timeline.stale, plan.stale);
		assert.deepEqual(timeline.phase_spans, plan.phases);
		assert.partialDeepStrictEqual(
			plan.rows.find(({ id }) => id === milestone.id),
			milestone,
		);
		assert.partialDeepStrictEqual(
			timeline.dates.find(({ id }) => id === milestone.id),
			milestone,
		);
		return { plan, timeline };
	};
	const datedTodos = (data: Pick<Plan, "rows">) =>
		data.rows.filter(
			(item) =>
				item.kind === "todo" &&
				((item.state === "expected" && item.expected_from_on) ||
					("expected_to_on" in item && item.expected_to_on)),
		);

	await t.test(
		"the covered lease has signing, a recorded at-risk expiry and the saved target",
		async () => {
			const { plan, timeline } = await read(
				await addDeal("Example covered lease"),
				day(101),
			);
			assert.equal(plan.forecast_gap, null);
			assert.equal(expectedTo(plan, "loi_grid"), day(12));
			assert.equal(expectedTo(plan, "move_in"), target);
			assert.deepEqual(plan.own_dates, { move_in: target });
			assert.equal(timeline.dates[0]?.at_risk, true);
			assert.deepEqual(
				timeline.arrows.find(({ at_risk }) => at_risk),
				{
					from: "loi_grid",
					to: timeline.dates[0]?.id,
					at_risk: true,
				},
			);
		},
	);

	await t.test(
		"a Lease selected by start-up reason forecasts with no recorded kind",
		async () => {
			const fixture = await addDeal("Example reason-selected lease", {
				kind: null,
				reason: "start_up",
			});
			const { plan } = await read(fixture, day(101));
			assert.equal(plan.forecast_gap, null);
			assert.equal(expectedTo(plan, "loi_grid"), day(12));
			const detail = await get<{ kind: string | null }>(
				`deals/${fixture.deal}`,
			);
			assert.equal(detail.kind, null);
		},
	);

	for (const kind of [null, "purchase", "land", "other"]) {
		await t.test(
			`an untimed deal kind (${kind}) shows its record and keeps its target`,
			async () => {
				const fixture = await addDeal(`Example untimed ${kind}`, {
					kind,
					reason: kind === null ? null : "start_up",
				});
				const { plan, timeline } = await read(fixture, null);
				assert.deepEqual(datedTodos(plan), []);
				assert.deepEqual(datedTodos(timeline), []);
				assert.ok(
					plan.phases.every(
						({ expected_from_on, expected_to_on }) =>
							!expected_from_on && !expected_to_on,
					),
				);
				const saved = await savedState(fixture.deal);
				assert.equal(saved?.target, target);
				assert.ok(saved.revision && saved.revision > 0);
				assert.deepEqual(plan.forecast_gap, {
					reason: kind === null ? "kind_not_recorded" : "no_typical_lengths",
				});
			},
		);
	}

	for (const [phase, todo_key, label] of [
		["research", "current_lease_abstraction", "Current lease abstraction"],
		[
			"site_selection",
			"renewal_analysis",
			"Renewal versus relocation analysis",
		],
	] as const) {
		await t.test(`renewal stops at ${todo_key} from ${phase}`, async () => {
			const { plan, timeline } = await read(
				await addDeal(`Example renewal in ${phase}`, { phase, renewal: true }),
				null,
			);
			assert.deepEqual(datedTodos(plan), []);
			assert.deepEqual(datedTodos(timeline), []);
			assert.deepEqual(plan.forecast_gap, {
				reason: "missing_todo_length",
				todo_key,
				label,
			});
		});
	}

	await t.test("a renewal in Negotiating can forecast signing", async () => {
		const { plan } = await read(
			await addDeal("Example negotiating renewal", { renewal: true }),
			day(101),
		);
		assert.equal(plan.forecast_gap, null);
	});

	await t.test(
		"signed-in partners can save, edit and undo a Move-in target",
		async () => {
			const fixture = await addDeal("Example lease in Closing", {
				phase: "closing",
				seedTarget: false,
			});
			const { plan: initial } = await read(fixture);
			const signing = initial.expected_signing_on;
			assert.ok(signing);
			assert.equal(initial.base_version, 0);
			const checkTarget = async (on: string | null, version: number) => {
				const { plan, timeline } = await read(fixture, signing);
				assert.equal(plan.forecast_gap, null);
				assert.equal(plan.base_version, version);
				assert.deepEqual(plan.own_dates, on ? { move_in: on } : {});
				for (const view of [plan, timeline]) {
					const moveIn = row(view, "move_in");
					if (on) {
						assert.partialDeepStrictEqual(moveIn, {
							state: "expected",
							expected_from_on: null,
							expected_to_on: on,
						});
					} else {
						assert.equal(moveIn?.state, "undated");
						assert.equal(expectedTo(view, "move_in"), null);
					}
				}
				assert.partialDeepStrictEqual(await savedState(fixture.deal), {
					revision: version || null,
					target: on,
				});
			};
			const setTarget = async (
				base_version: number,
				target_on: string | null,
				previous_on: string | null,
			) => {
				const [status, receipt] = await save(
					{ user: "joe" },
					`deals/${fixture.deal}/plan-dates`,
					{
						idempotency_key: randomUUID(),
						base_version,
						todo: "move_in",
						target_on,
					},
				);
				assert.equal(status, 200, JSON.stringify(receipt));
				assert.equal(receipt.previous_on, previous_on);
				const version = receipt.base_version;
				assert.ok(typeof version === "number" && version > base_version);
				await checkTarget(target_on, version);
				return version;
			};
			await checkTarget(null, initial.base_version);
			const first = await setTarget(initial.base_version, target, null);
			const undone = await setTarget(first, null, target);
			const saved = await setTarget(undone, target, null);
			const editedTarget = day(205);
			const edited = await setTarget(saved, editedTarget, target);
			const restored = await setTarget(edited, target, editedTarget);
			await setTarget(restored, null, target);
		},
	);

	await t.test(
		"a stale lease keeps its recorded milestone and confirmed Move-in without chain estimates",
		async () => {
			const fixture = await addDeal("Example stale lease", { stale: true });
			const saved = await savedState(fixture.deal);
			const { plan, timeline } = await read(fixture, null);
			assert.deepEqual(plan.stale, { phase: "negotiation", days: 43 });
			assert.deepEqual(
				datedTodos(plan).map(({ id }) => id),
				["move_in"],
			);
			assert.equal(expectedTo(plan, "move_in"), target);
			assert.deepEqual(datedTodos(timeline), []);
			assert.deepEqual(plan.own_dates, { move_in: target });
			assert.ok(plan.base_version > 0);
			assert.equal(plan.base_version, saved?.revision);
			assert.equal(saved?.target, target);
			assert.equal(plan.forecast_gap, null);
		},
	);

	await t.test(
		"Central midnight advances stale age on Plan and Deals Timeline while UTC midnight does not",
		async () => {
			const fixture = await addDeal("Example midnight stale lease", {
				stale: true,
			});
			const setClock = (at: string) =>
				db.query(
					`create or replace function pg_catalog.now() returns timestamptz
						language sql stable as $$ select timestamptz '${at}' $$`,
				);
			try {
				await setClock("2026-01-16T05:59:59Z");
				const beforeMidnight = await read(fixture, null);
				assert.deepEqual(beforeMidnight.plan.stale, {
					phase: "negotiation",
					days: 43,
				});
				await setClock("2026-01-16T06:00:00Z");
				const afterMidnight = await read(fixture, null);
				assert.deepEqual(afterMidnight.plan.stale, {
					phase: "negotiation",
					days: 44,
				});
			} finally {
				await freezeAtCentralEvening(db);
			}
		},
	);

	for (const [state, phase] of [
		["closed", "closed"],
		["lost", "dead"],
		["parked", "negotiation"],
	] as const) {
		await t.test(`a ${state} deal has no forecast prompt`, async () => {
			const { deal, milestone } = await addDeal(`Example ${state} deal`, {
				phase,
				kind: "purchase",
			});
			if (state === "parked")
				await db.query(
					"update deal set parking_reason = 'client_paused' where id = $1",
					[deal],
				);
			const saved = await savedState(deal);
			const { plan } = await get<{ plan: DetailPlan }>(`deals/${deal}`);
			assert.deepEqual(await savedState(deal), saved);
			assert.partialDeepStrictEqual(
				plan.rows.find(({ id }) => id === milestone.id),
				milestone,
			);
			assert.equal(plan.forecast_gap, null);
			const board = await get<Board>("deals?workspace=all&include=all");
			assert.deepEqual(await savedState(deal), saved);
			if (state === "parked")
				assert.equal(board.deals.find(({ id }) => id === deal)?.timeline, null);
			else
				assert.ok(
					(state === "closed" ? board.closed_deals : board.lost_deals)?.some(
						({ id }) => id === deal,
					),
				);
		});
	}

	await t.test(
		"partial timing stops at TI scope and preserves the earlier forecast",
		async () => {
			await db.query(
				"delete from typical_length where deal_kind = 'lease' and todo = 'ti_scope'",
			);
			const { plan, timeline } = await read(
				await addDeal("Example partially timed lease"),
				null,
			);
			assert.equal(expectedTo(plan, "legal_review"), day(73));
			assert.equal(expectedTo(plan, "ti_scope"), null);
			assert.equal(expectedTo(plan, "executed_lease"), null);
			assert.equal(expectedTo(plan, "move_in"), target);
			assert.deepEqual(plan.own_dates, { move_in: target });
			assert.equal(expectedTo(timeline, "loi_grid"), day(12));
			assert.deepEqual(plan.forecast_gap, {
				reason: "missing_todo_length",
				todo_key: "ti_scope",
				label: "TI scope and bids versus allowance",
			});
		},
	);

	await t.test(
		"a fifth eligible example offers a median and saving it changes the forecast",
		async () => {
			const addExample = async (
				days: number,
				kind: "lease" | "purchase",
				copied = false,
			) => {
				const deal = randomUUID();
				await db.query(`
				begin;
				${copied ? "set local engine.user_id = ''; set local engine.job = 'old_system';" : ""}
				insert into deal (id, name, kind, owner_user_id)
				values ('${deal}', 'Example evidence ${deal.slice(0, 8)}', '${kind}', '${joe}');
				insert into deal_phase_change (deal_id, phase, happened_at) values
					('${deal}', 'pending', ${copied ? "now()" : `'${day(-30)} 18:00+00'`}),
					('${deal}', 'research', ${copied ? "now() + interval '1 day'" : `'${day(-30 + days)} 19:00+00'`});
				commit;
			`);
			};
			const duration = async () => {
				const { items } = await get<{
					items: {
						todo: string;
						days: number;
						base_version: number;
						measured_count: number;
						measured_days: number | null;
					}[];
				}>("typical-lengths");
				const item = items.find(({ todo }) => todo === "before_research");
				assert.ok(item);
				return item;
			};
			const fixture = await addDeal("Example pending lease", {
				phase: "pending",
			});
			const pendingEnd = async () => {
				const { plan } = await read(fixture);
				return plan.phases[0]?.expected_to_on;
			};
			const original = await duration();
			assert.equal(await pendingEnd(), day(7));
			for (const days of [4, 6, 8, 10, 0]) await addExample(days, "lease");
			await addExample(12, "purchase");
			await addExample(1, "lease", true);
			assert.deepEqual(await duration(), { ...original, measured_count: 4 });
			await addExample(12, "lease");
			const measured = await duration();
			assert.deepEqual(measured, {
				...original,
				measured_count: 5,
				measured_days: 8,
			});
			assert.equal(await pendingEnd(), day(7));
			const [status, saved] = await save({ user: "joe" }, "typical-lengths", {
				idempotency_key: randomUUID(),
				deal_kind: "lease",
				todo: measured.todo,
				days: measured.measured_days,
				base_version: measured.base_version,
			});
			assert.equal(status, 200);
			assert.equal(saved.todo, measured.todo);
			assert.ok(Number(saved.base_version) > measured.base_version);
			assert.equal((await duration()).days, 8);
			assert.equal(await pendingEnd(), day(8));
		},
	);
});

test("new workflows let a partner date and check off both Closed follow-ups", async (t) => {
	const { db, setup, cleanup, save, readerUrl } = doorTest();
	await setup();
	t.after(cleanup);
	await freezeAtCentralEvening(db);
	const partner = randomUUID();
	const deal = randomUUID();
	await db.query(`
		set engine.job = 'old_system';
		insert into deal_kind values ('lease', 'Lease');
		insert into phase (slug, label)
		select phase, phase from (select distinct phase from workflow_baseline()) phases;
		select seed_knowledge_workflows();
		insert into party (id, kind, name) values ('${partner}', 'person', 'Example Partner');
		insert into app_user (id, slug, is_account_partner) values ('${partner}', 'joe', true);
		insert into deal (id, kind, name, owner_user_id) values ('${deal}', 'lease', 'Example Closed Deal', '${partner}');
		insert into deal_phase_change (deal_id, phase, happened_at)
		values ('${deal}', 'closed', '2000-01-01T12:00:00Z');
		set engine.job = '';
		set engine.user_id = '${partner}';
	`);
	const expected = [
		{ todo_key: "testimonial_request", label: "Ask client for testimonial" },
		{ todo_key: "referral_thank_you", label: "Thank referral source" },
	];
	const keys = expected.map(({ todo_key }) => todo_key);
	const { rows } = await db.query(
		`select todo_key, label, phase, templates, completion_mode, placement
		from workflow_baseline() where todo_key = any($1) order by placement`,
		[keys],
	);
	assert.deepEqual(
		rows,
		expected.map((step, index) => ({
			...step,
			phase: "closed",
			templates: ["lease", "purchase", "renewal", "fallback"],
			completion_mode: "partner_checked",
			placement: index + 3,
		})),
	);
	const workflow = (
		await db.query<{ id: string }>(
			"select id from workflow where (deal_kind, selector) = ('lease', 'standard')",
		)
	).rows[0]?.id;
	assert.ok(workflow);
	await db.query(
		"select decide_knowledge_revision($1, 1, 'draft', 'proposed')",
		[workflow],
	);
	await db.query(
		"select decide_knowledge_revision($1, 1, 'proposed', 'approved', knowledge_business_day(), knowledge_business_day())",
		[workflow],
	);
	const caller = { user: "joe" };
	for (const todo of keys) {
		await db.query("select write_deal_plan_date($1, $2, date '2099-01-01')", [
			deal,
			todo,
		]);
	}
	await db.query(await readSchema("enforce-workflow-proposal-key.sql"));
	for (const todo of keys) {
		const [status, body] = await save(
			caller,
			`deals/${deal}/workflow/todos/${todo}/complete`,
			{
				idempotency_key: randomUUID(),
				workflow_id: workflow,
				version: 1,
			},
		);
		assert.equal(status, 200, JSON.stringify(body));
	}
	const detail = await nextPartnerRead(readerUrl, "joe", (tx) =>
		readNextDealDetail(tx, deal),
	);
	assert.ok(!("error" in detail));
	assert.deepEqual(detail.plan.own_dates, {
		testimonial_request: "2099-01-01",
		referral_thank_you: "2099-01-01",
	});
	assert.deepEqual(
		detail.checklist.phases
			.find(({ id }) => id === "closed")
			?.items.filter(({ id }) => keys.includes(id))
			.map(({ id, label, completion_mode, status, settlement }) => ({
				todo_key: id,
				label,
				completion_mode,
				status,
				settlement,
			})),
		expected.map((step) => ({
			...step,
			completion_mode: "partner_checked",
			status: "complete",
			settlement: {
				todo_key: step.todo_key,
				state: "partner_checked",
				by: "joe",
			},
		})),
	);
});
