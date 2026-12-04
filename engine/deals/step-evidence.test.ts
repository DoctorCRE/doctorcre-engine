import assert from "node:assert/strict";
import { test } from "node:test";
import fixture from "../../docs/deal-capture-plan-linking/replay-starting-state.json" with {
	type: "json",
};
import { settleSteps } from "./step-evidence.ts";

test("Cedar replay settles partner choices, proof and conflict in workflow order", () => {
	const {
		today,
		cedar_steps: steps,
		cedar_progress: progress,
		cedar_evidence: evidence,
	} = fixture;
	const input = { today, steps, progress, evidence };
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
