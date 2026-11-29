import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { nextPartnerRead } from "../next-connection.ts";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { checklistOf } from "./checklist.ts";
import { readNextBoard } from "./next-board.ts";
import { readNextDealDetail } from "./next-detail.ts";
import { forecastAttention, planOf } from "./plan.ts";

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
const row = (plan: Plan, id: string) =>
	plan.rows.find(
		(r): r is Extract<Plan["rows"][number], { kind: "todo" }> =>
			r.kind === "todo" && r.id === id,
	);
const expectedTo = (plan: Plan, id: string) => {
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

test("forecast attention starts the first day the current phase overruns enough to miss a date", () => {
	const risk = date("loi_expiry", "2030-06-27");
	const initial = facts({ today: "2030-06-28", critical_dates: [risk] });
	const hit = forecastAttention(null, initial, planOf(initial));
	assert.deepEqual(hit, {
		reason: "On pace to miss Example loi_expiry (Jun 27, 2030).",
		since: "2030-06-28",
	});
	const next = { ...initial, today: "2030-06-29" };
	assert.deepEqual(forecastAttention(null, next, planOf(next)), hit);
	const moved = {
		...next,
		phase_spans: [
			...next.phase_spans,
			{ phase: "negotiation", from_on: "2030-06-29", to_on: null },
		],
	};
	assert.equal(
		forecastAttention(null, moved, planOf(moved))?.since,
		"2030-06-29",
	);
	for (const reason of [
		"A next step is late.",
		"A critical date is within 7 days or past and not done.",
		"This deal has no next step and no suggestion.",
		"A client or broker email has had no answer for 2 working days.",
		"A suggestion has waited 2 days.",
		"Nothing has happened for 14 days.",
	]) {
		const concrete = { reason, since: "2030-06-19" };
		assert.equal(
			forecastAttention(concrete, initial, planOf(initial)),
			concrete,
		);
	}
});

test("approved workflow and stable progress drive Overview, Plan, Timeline and suggestions", async (t) => {
	const { db, setup, cleanup, readerUrl, save, request } = doorTest();
	await setup();
	t.after(cleanup);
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
		insert into app_user (id, slug) values ('${joe}', 'joe');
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
		status: "complete",
		skip_reason: "Example temporary waiver",
	});
	await db.query("update deal set kind = 'purchase' where id = $1", [deal]);
	assert.equal(await moveIn(), undefined);
	await db.query("update deal set kind = 'lease' where id = $1", [deal]);
	assert.partialDeepStrictEqual(await moveIn(), {
		status: "complete",
		skip_reason: "Example temporary waiver",
	});
	await db.query(
		"revoke execute on function workflow_plan_for_deal(uuid) from engine_reader",
	);
	const failed = await request(
		partner,
		`deals/${deal}`,
		{ method: "GET" },
		{ DEALS_READ_SCHEMA: "next" },
	);
	assert.equal(failed.status, 500);
});
