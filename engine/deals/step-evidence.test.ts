import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import fixture from "../../docs/deal-capture-plan-linking/replay-starting-state.json" with {
	type: "json",
};
import { copyTest } from "../test-copy.ts";
import { type EvidenceRow, settleSteps } from "./step-evidence.ts";

test("Cedar replay settles partner choices, proof and conflict in workflow order", () => {
	const input = {
		today: "2026-12-04",
		steps: [
			{
				todo_key: "intro_call",
				phase: "pending",
				track: "main",
				completion_mode: "evidence",
			},
			{
				todo_key: "plan_tour_route",
				phase: "site_selection",
				track: "main",
				completion_mode: "evidence",
			},
			{
				todo_key: "loi_submission",
				phase: "negotiation",
				track: "main",
				completion_mode: "evidence",
			},
			{
				todo_key: "executed_lease",
				phase: "legal",
				track: "main",
				completion_mode: "evidence",
			},
			{
				todo_key: "send_benefit_summary",
				phase: "closing",
				track: "alongside",
				completion_mode: "partner_checked",
			},
			{
				todo_key: "invoice_recorded",
				phase: "closed",
				track: "main",
				completion_mode: "evidence",
			},
		],
		progress: [
			{
				todo_key: "plan_tour_route",
				completed_on: null,
				skip_reason: "Client toured on their own",
				by: "dell",
			},
			{
				todo_key: "send_benefit_summary",
				completed_on: "2026-11-20",
				skip_reason: null,
				by: "joe",
			},
		],
		evidence: [
			{
				todo_key: "intro_call",
				source_kind: "calendar_invitation",
				source_id: "synthetic-invite-1",
				occurred_on: "2026-08-03",
				detail: "Invitation not confirmed as held",
			},
			{
				todo_key: "plan_tour_route",
				source_kind: "tour_plan",
				source_id: "00000000-0000-4000-8000-0000000000t1",
				occurred_on: "2026-09-10",
				detail: "Three ordered stops",
			},
			{
				todo_key: "loi_submission",
				source_kind: "offer_round",
				source_id: "00000000-0000-4000-8000-0000000000o1",
				occurred_on: null,
				detail: "Offer status unknown",
			},
			{
				todo_key: "executed_lease",
				source_kind: "current_lease",
				source_id: "00000000-0000-4000-8000-0000000000l1",
				occurred_on: "2026-10-15",
				detail: "Example Executed Lease.pdf",
			},
			{
				todo_key: "invoice_recorded",
				source_kind: "deal_invoice",
				source_id: "imported:00000000-0000-4000-8000-0000000000c1",
				occurred_on: "2026-11-02",
				detail: "Imported invoice date",
			},
			{
				todo_key: "invoice_recorded",
				source_kind: "deal_invoice",
				source_id: "00000000-0000-4000-8000-0000000000p1",
				occurred_on: "2026-11-09",
				detail: "Installment invoice",
			},
		],
	};
	const snapshot = structuredClone(input);
	assert.deepEqual(settleSteps(input), [
		{ todo_key: "intro_call", state: "open" },
		{
			todo_key: "plan_tour_route",
			state: "partner_skipped",
			by: "dell",
			skip_reason: "Client toured on their own",
		},
		{ todo_key: "loi_submission", state: "open" },
		{
			todo_key: "executed_lease",
			state: "proved_on_day",
			source: {
				source_kind: "current_lease",
				source_id: "00000000-0000-4000-8000-0000000000l1",
				occurred_on: "2026-10-15",
			},
			corroborating: [],
		},
		{ todo_key: "send_benefit_summary", state: "partner_checked", by: "joe" },
		{
			todo_key: "invoice_recorded",
			state: "conflict",
			sources: [
				{
					source_kind: "deal_invoice",
					source_id: "imported:00000000-0000-4000-8000-0000000000c1",
					occurred_on: "2026-11-02",
				},
				{
					source_kind: "deal_invoice",
					source_id: "00000000-0000-4000-8000-0000000000p1",
					occurred_on: "2026-11-09",
				},
			],
		},
	]);
	assert.deepEqual(input, snapshot);
});

test("a skip outranks a check, and reopening reveals corroborated proof", () => {
	const todo_key = "executed_lease";
	const steps = [
		{ todo_key, phase: "legal", track: "main", completion_mode: "evidence" },
	];
	const source = {
		source_kind: "current_lease",
		source_id: "first",
		occurred_on: "2026-10-15",
	};
	const corroborating = { ...source, source_id: "second" };
	const evidence = [
		{ todo_key, ...corroborating, detail: "Example corroboration" },
		{ todo_key, ...source, detail: "Example lease" },
	];
	const check: {
		todo_key: string;
		completed_on: string | null;
		by: string;
		skip_reason: string | null;
	} = { todo_key, completed_on: "2026-10-16", by: "joe", skip_reason: null };
	const settle = (progress: (typeof check)[] = []) =>
		settleSteps({ today: fixture.today, steps, evidence, progress });
	assert.deepEqual(settle([{ ...check, skip_reason: "Example waiver" }]), [
		{
			todo_key,
			state: "partner_skipped",
			by: "joe",
			skip_reason: "Example waiver",
		},
	]);
	assert.deepEqual(settle([check]), [
		{ todo_key, state: "partner_checked", by: "joe" },
	]);
	assert.deepEqual(settle([{ ...check, completed_on: null }]), [
		{
			todo_key,
			state: "proved_on_day",
			source,
			corroborating: [corroborating],
		},
	]);
});

test("undated confirmed proof is distinct from unrelated evidence and open work", () => {
	const source = {
		source_kind: "introduction",
		source_id: "example-introduction",
		occurred_on: null,
	};
	assert.deepEqual(
		settleSteps({
			today: fixture.today,
			steps: ["introduce_lenders", "business_terms", "intro_call"].map(
				(todo_key) => ({
					todo_key,
					phase: "research",
					track: "main",
					completion_mode: "evidence",
				}),
			),
			evidence: [
				{
					todo_key: "introduce_lenders",
					...source,
					detail: "Confirmed introduction",
				},
				{
					todo_key: "business_terms",
					source_kind: "note",
					source_id: "example-note",
					occurred_on: fixture.today,
					detail: "Example note",
				},
				{
					todo_key: "intro_call",
					source_kind: "portal",
					source_id: "example-portal",
					occurred_on: fixture.today,
					detail: "Inactive portal",
				},
			],
			progress: [],
		}),
		[
			{
				todo_key: "introduce_lenders",
				state: "proved_day_unknown",
				source,
				corroborating: [],
			},
			{ todo_key: "business_terms", state: "open" },
			{ todo_key: "intro_call", state: "open" },
		],
	);
});

for (const { todo_key, source_kind } of [
	{ todo_key: "plan_tour_route", source_kind: "tour_plan" },
	{ todo_key: "tour_notes", source_kind: "tour_activity" },
]) {
	test(`${todo_key} is proved on the latest of two tour dates`, () => {
		const earlier = {
			source_kind,
			source_id: "earlier-tour",
			occurred_on: "2026-11-02",
		};
		const latest = {
			source_kind,
			source_id: "later-tour",
			occurred_on: "2026-11-09",
		};
		for (const sources of [
			[earlier, latest],
			[latest, earlier],
		]) {
			assert.deepEqual(
				settleSteps({
					today: "2026-12-04",
					steps: [
						{
							todo_key,
							phase: "site_selection",
							track: "main",
							completion_mode: "evidence",
						},
					],
					evidence: sources.map((source) => ({
						...source,
						todo_key,
						detail: "Example tour",
					})),
					progress: [],
				}),
				[
					{
						todo_key,
						state: "proved_on_day",
						source: latest,
						corroborating: [earlier],
					},
				],
			);
		}
	});
}

test("different execution dates for a lease remain in conflict", () => {
	const todo_key = "executed_lease";
	const sources = [
		{
			source_kind: "current_lease",
			source_id: "first",
			occurred_on: "2026-11-02",
		},
		{
			source_kind: "current_lease",
			source_id: "second",
			occurred_on: "2026-11-09",
		},
	];
	assert.deepEqual(
		settleSteps({
			today: "2026-12-04",
			steps: [
				{
					todo_key,
					phase: "legal",
					track: "main",
					completion_mode: "evidence",
				},
			],
			evidence: sources.map((source) => ({
				...source,
				todo_key,
				detail: "Example lease",
			})),
			progress: [],
		}),
		[{ todo_key, state: "conflict", sources }],
	);
});

test("separate installment dates prove invoicing at the first date", () => {
	const todo_key = "invoice_recorded";
	const first = {
		source_kind: "deal_invoice",
		source_id: "installment-1",
		occurred_on: "2026-11-02",
	};
	const second = {
		source_kind: "deal_invoice",
		source_id: "installment-2",
		occurred_on: "2026-11-09",
	};
	assert.deepEqual(
		settleSteps({
			today: fixture.today,
			steps: [
				{
					todo_key,
					phase: "closed",
					track: "main",
					completion_mode: "evidence",
				},
			],
			evidence: [second, first].map((row) => ({
				...row,
				todo_key,
				detail: "Installment invoice",
			})),
			progress: [],
		}),
		[
			{
				todo_key,
				state: "proved_on_day",
				source: first,
				corroborating: [second],
			},
		],
	);
});

test("an imported invoice conflicts with later installments only while unlinked", async (t) => {
	const { db, setup, cleanup } = copyTest();
	await setup();
	t.after(cleanup);
	const owner = randomUUID();
	const linkedDeal = randomUUID();
	const unlinkedDeal = randomUUID();
	const firstPayment = randomUUID();
	const laterPayment = randomUUID();
	const unmatchedPayment = randomUUID();
	const firstDay = "2026-11-02";
	const laterDay = "2026-11-09";
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${owner}', 'person', 'Example Broker');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'joe', true);
		insert into deal (id, name, owner_user_id) values
			('${linkedDeal}', 'Example linked invoice', '${owner}'),
			('${unlinkedDeal}', 'Example unlinked invoice', '${owner}');
		insert into commission (deal_id) values ('${linkedDeal}'), ('${unlinkedDeal}');
		insert into imported_deal_invoiced (deal_id, invoiced_on) values
			('${linkedDeal}', '${firstDay}'), ('${unlinkedDeal}', '${firstDay}');
		insert into commission_payment (id, deal_id, amount, invoiced_on) values
			('${firstPayment}', '${linkedDeal}', 500, '${firstDay}');
		insert into commission_payment (id, deal_id, amount, invoiced_on) values
			('${laterPayment}', '${linkedDeal}', 500, '${laterDay}'),
			('${unmatchedPayment}', '${unlinkedDeal}', 500, '${laterDay}');
		commit;`);

	const todo_key = "invoice_recorded";
	const settle = async (deal: string) => {
		const { rows: evidence } = await db.query<EvidenceRow>(
			`select todo_key, source_kind, source_id, occurred_on::text, detail
			from deal_step_evidence($1) where todo_key = 'invoice_recorded'`,
			[deal],
		);
		return settleSteps({
			today: fixture.today,
			steps: [
				{
					todo_key,
					phase: "closed",
					track: "main",
					completion_mode: "evidence",
				},
			],
			evidence,
			progress: [],
		});
	};
	const source = (source_id: string, occurred_on: string) => ({
		source_kind: "deal_invoice",
		source_id,
		occurred_on,
	});
	assert.deepEqual(await settle(unlinkedDeal), [
		{
			todo_key,
			state: "conflict",
			sources: [
				source(`imported:${unlinkedDeal}`, firstDay),
				source(unmatchedPayment, laterDay),
			],
		},
	]);
	assert.deepEqual(await settle(linkedDeal), [
		{
			todo_key,
			state: "proved_on_day",
			source: source(firstPayment, firstDay),
			corroborating: [source(laterPayment, laterDay)],
		},
	]);
});

test("the Wave 2 Cedar call proves requirements and Birch has no proof", () => {
	const { today, call_steps: steps, cedar_call_evidence: evidence } = fixture;
	const progress = [] as const;
	assert.deepEqual(settleSteps({ today, steps, evidence, progress }), [
		{
			todo_key: "requirements",
			state: "proved_on_day",
			source: {
				source_kind: "call_report",
				source_id: "00000000-0000-4000-8000-0000000000a9",
				occurred_on: "2026-11-18",
			},
			corroborating: [],
		},
		{ todo_key: "market_survey", state: "open" },
	]);
	for (const unproved of [
		[],
		evidence.map((row) => ({ ...row, todo_key: "market_survey" })),
	]) {
		assert.deepEqual(
			settleSteps({ today, steps, evidence: unproved, progress }),
			[
				{ todo_key: "requirements", state: "open" },
				{ todo_key: "market_survey", state: "open" },
			],
		);
	}
});

test("doc_work completions settle as mail_reported and keep structured conflicts visible", () => {
	const steps = [
		{
			todo_key: "market_survey",
			phase: "site_selection",
			track: "main",
			completion_mode: "evidence",
		},
		{
			todo_key: "executed_lease",
			phase: "legal",
			track: "main",
			completion_mode: "evidence",
		},
	];
	const conflictSources = [
		{
			source_kind: "current_lease",
			source_id: "first",
			occurred_on: "2026-11-02",
		},
		{
			source_kind: "current_lease",
			source_id: "second",
			occurred_on: "2026-11-09",
		},
	];
	assert.deepEqual(
		settleSteps({
			today: "2026-12-04",
			steps,
			evidence: conflictSources.map((source) => ({
				...source,
				todo_key: "executed_lease",
				detail: "Example lease",
			})),
			progress: [
				{
					todo_key: "market_survey",
					completed_on: "2026-11-12",
					skip_reason: null,
					by: "doc_work",
				},
				{
					todo_key: "executed_lease",
					completed_on: "2026-11-12",
					skip_reason: null,
					by: "doc_work",
				},
			],
		}),
		[
			{ todo_key: "market_survey", state: "mail_reported" },
			{
				todo_key: "executed_lease",
				state: "conflict",
				sources: conflictSources,
			},
		],
	);
});
