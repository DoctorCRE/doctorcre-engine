import assert from "node:assert/strict";
import { test } from "node:test";
import replay from "../../../docs/marketing-paid-ads/replay-fixture.json" with {
	type: "json",
};
import { costPerLead, metaDailyBudget } from "./money.ts";

test("cost per lead follows the replay, rounds half up and preserves safe-integer limits", () => {
	const expected = new Map([
		["cpl_even", 3750],
		["cpl_half_up", 7501],
		["cpl_no_leads", null],
	]);
	const cases = replay.events.filter(({ stage }) => stage === "money");
	assert.equal(cases.length, expected.size);
	for (const { inputs, step } of cases) {
		if (
			typeof inputs.spend_cents !== "number" ||
			typeof inputs.leads !== "number"
		)
			assert.fail(`Missing money inputs for ${step}`);
		assert.equal(
			costPerLead({ spend_cents: inputs.spend_cents, leads: inputs.leads }),
			expected.get(step),
			step,
		);
	}
	assert.equal(costPerLead({ spend_cents: 2, leads: 5 }), 0);
	assert.equal(costPerLead({ spend_cents: 3, leads: 5 }), 1);
	assert.equal(
		costPerLead({ spend_cents: Number.MAX_SAFE_INTEGER, leads: 1 }),
		Number.MAX_SAFE_INTEGER,
	);
});

test("the four-sevenths Meta budget cannot pace above the approved daily cap", () => {
	assert.equal(metaDailyBudget({ daily_cap_cents: 5000 }), 2857);
	assert.equal(metaDailyBudget({ daily_cap_cents: 1000 }), 571);
	for (let cap = 1000; cap <= 200000; cap++) {
		const budget = metaDailyBudget({ daily_cap_cents: cap });
		assert.ok(budget * 7 <= cap * 4 && (budget + 1) * 7 > cap * 4);
	}
	const cap = BigInt(Number.MAX_SAFE_INTEGER);
	const budget = BigInt(
		metaDailyBudget({ daily_cap_cents: Number.MAX_SAFE_INTEGER }),
	);
	assert.ok(budget * 7n <= cap * 4n && (budget + 1n) * 7n > cap * 4n);
});
