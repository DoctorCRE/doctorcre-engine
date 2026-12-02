import assert from "node:assert/strict";
import { test } from "node:test";
import { groupSweep } from "./attention-sweeps.ts";
import { DEFAULT_SWEEP_SLOTS, isSweepSlots } from "./doc-preferences.ts";

test("Sweep schedules are unique Central clock minutes", () => {
	assert.equal(isSweepSlots(DEFAULT_SWEEP_SLOTS), true);
	assert.equal(isSweepSlots(["00:00", "23:59"]), true);
	for (const slots of [[], "08:00", ["08:00", "08:00"], ["08:60"], ["24:00"]])
		assert.equal(isSweepSlots(slots), false);
});

test("A 25-event sweep keeps low-priority items for their digest, and 26 collapses the backlog", () => {
	const regular = Array.from({ length: 24 }, (_, index) => ({
		source_id: String(index),
		tier: 2 as const,
		digest_due: false,
		quiet: false,
	}));
	const lowPriority = {
		source_id: "digest-item",
		tier: 3 as const,
		digest_due: false,
		quiet: false,
	};
	assert.deepEqual(groupSweep([...regular, lowPriority]), {
		kind: "deal_sweep",
		events: regular,
	});
	assert.deepEqual(groupSweep([{ ...lowPriority, digest_due: true }]).events, [
		{ ...lowPriority, digest_due: true },
	]);
	const overflow = [
		...regular,
		lowPriority,
		{ ...lowPriority, source_id: "extra-item" },
	];
	assert.deepEqual(groupSweep(overflow), {
		kind: "morning_sweep",
		events: overflow,
	});
	const overnight = { ...lowPriority, quiet: true };
	assert.deepEqual(groupSweep([overnight]), {
		kind: "morning_sweep",
		events: [overnight],
	});
});
