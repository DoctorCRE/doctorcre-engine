import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
	type DocPendingDecision,
	type DocVerifiedRef,
	type DocWorkingState,
	fitDocWorkingState,
} from "./doc-continuity.ts";

function id(n: number) {
	return `2a000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

function deal(n: number, last_position: number) {
	return { kind: "deal" as const, id: id(n), last_position };
}

function pin(n: number, position: number, change: number): DocVerifiedRef {
	return {
		...deal(n, position),
		revision: {
			change_sha256: createHash("sha256").update(String(change)).digest("hex"),
		},
	};
}

const pending = {
	kind: "template",
	key: "synthetic_review",
	resolved_choices: [{ key: "dispatch", value: "hold" }],
	slot_keys: ["closing-date"],
} satisfies DocPendingDecision;

function state(verified_refs: DocVerifiedRef[] = []): DocWorkingState {
	return {
		version: 1,
		active_entities: [deal(1, 30)],
		hypotheses: [],
		verified_refs,
		pending_decisions: [],
	};
}

const resolver = {
	revision: async () => null,
	decision: async () => true,
};

test("fitting preserves the active selection and mandatory choices before newest verified pins", async () => {
	const candidates = Array.from({ length: 15 }, (_, i) => {
		const n = i + 10;
		return pin(n, 40 - Math.floor(n / 2), 1000 + n);
	});
	const input = state([
		pin(1, 30, 1001),
		...candidates,
		pin(10, 21, 1010),
		pin(11, 35, 1011),
	]);
	input.active_entities.push({ kind: "party", id: id(32), last_position: 28 });
	input.hypotheses.push({ kind: "party", id: id(31), last_position: 29 });
	input.pending_decisions.push(pending);

	const expected = {
		...state(candidates.slice(0, 9)),
		pending_decisions: [pending],
	};
	assert.deepEqual(await fitDocWorkingState(input, deal(1, 30), resolver), {
		state: expected,
	});
	input.verified_refs.reverse();
	assert.deepEqual(await fitDocWorkingState(input, deal(1, 30), resolver), {
		state: expected,
	});
});

test("the PostgreSQL byte boundary fits exactly and one more byte drops the oldest optional pin", async () => {
	const input = state(
		Array.from({ length: 9 }, (_, i) =>
			pin(i + 10, 40 - Math.floor((i + 10) / 2), i),
		),
	);
	input.pending_decisions.push({
		...pending,
		slot_keys: [`closing-date${"b".repeat(51)}`],
		resolved_choices: [{ key: "dispatch", value: `hold${"a".repeat(21)}` }],
	});
	assert.deepEqual(await fitDocWorkingState(input, deal(1, 30), resolver), {
		state: input,
	});
	const longer = structuredClone(input);
	const choice = longer.pending_decisions[0]?.resolved_choices[0];
	assert.ok(choice);
	choice.value += "a";
	const expected = {
		...longer,
		verified_refs: longer.verified_refs.slice(0, -1),
	};
	assert.deepEqual(await fitDocWorkingState(longer, deal(1, 30), resolver), {
		state: expected,
	});
});

test("oversized mandatory state and invalid choices refuse without fitting", async () => {
	const input = state();
	input.pending_decisions = Array.from({ length: 3 }, (_, index) => ({
		kind: "template",
		key: `fixture_${index}`,
		resolved_choices: Array.from({ length: 8 }, (_, i) => ({
			key: `option-${i}`,
			value: `v${i}${"a".repeat(61)}`,
		})),
		slot_keys: Array.from(
			{ length: 8 },
			(_, i) => `slot-${i}${"b".repeat(57)}`,
		),
	}));
	assert.deepEqual(await fitDocWorkingState(input, undefined, resolver), {
		error: "working_state_too_large",
	});
	const contrasting = {
		...pending,
		resolved_choices: [
			...pending.resolved_choices,
			{ key: "dispatch", value: "send" },
		],
	};
	assert.deepEqual(
		await fitDocWorkingState(
			{ ...state(), pending_decisions: [contrasting] },
			undefined,
			resolver,
		),
		{
			error: "working_state_conflict",
		},
	);
	assert.deepEqual(
		await fitDocWorkingState(
			{ ...state(), pending_decisions: [pending] },
			undefined,
			{
				...resolver,
				decision: async () => false,
			},
		),
		{ error: "working_state_conflict" },
	);
});

test("conflicting markers use a matching authoritative revision or refuse settlement", async () => {
	const first = pin(1, 30, 101);
	const next = pin(1, 30, 102);
	const input = state([first, next]);
	assert.deepEqual(await fitDocWorkingState(input, undefined, resolver), {
		error: "working_state_conflict",
	});
	assert.deepEqual(
		await fitDocWorkingState(input, undefined, {
			...resolver,
			revision: async () => next,
		}),
		{
			state: state([next]),
		},
	);
});
