import assert from "node:assert/strict";
import { test } from "node:test";
import { deliverables } from "../../shared/opportunities.ts";
import { prepareDeliverable } from "./deliverable.ts";

test("prepares all eight private outlines and distinguishes sourced facts from missing facts", () => {
	const source = { label: "Lead record", href: "/leads", on: "2026-12-09" };
	for (const deliverable of deliverables) {
		const preview = prepareDeliverable(deliverable, {});
		assert.equal(preview.name, deliverable);
		assert.ok(preview.rows.length >= 3);
		assert.ok(
			preview.rows.every(({ value }) => value === "Needed from the practice"),
		);
		assert.equal(preview.calculation, null);
	}
	const location = prepareDeliverable("Second-location comparison", {
		"Current location": { value: "Gulf Breeze", source },
		"Additional location": { value: "Navarre", source },
	});
	assert.deepEqual(
		location.rows.slice(0, 2).map(({ value }) => value),
		["Gulf Breeze", "Navarre"],
	);
	assert.equal(
		location.rows.find(
			({ label }) => label === "Additional annual occupancy cost",
		)?.value,
		"Needed from the practice",
	);
	const total = prepareDeliverable(
		"Startup budget",
		Object.fromEntries(
			["Build-out", "Equipment", "Deposits", "Cash reserve"].map((field) => [
				field,
				{ value: 2500, source },
			]),
		),
	);
	assert.equal(total.calculation?.value, 10_000);
});
