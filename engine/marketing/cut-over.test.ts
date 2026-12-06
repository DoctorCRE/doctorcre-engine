import assert from "node:assert/strict";
import { test } from "node:test";
import { publisherFor } from "./cut-over.ts";

test("the scheduled instant selects exactly one publisher", () => {
	const scheduled_at = "2027-01-04T06:00:00.000001Z";
	for (const [engine_publishes_from, expected] of [
		[null, "blotato"],
		["2027-01-04T06:00:00.000002Z", "blotato"],
		["2027-01-04T00:00:00.000001-06:00", "direct"],
		["2027-01-04T06:00:00Z", "direct"],
		["2027-01-03T06:00:00Z", "direct"],
	] as const)
		assert.equal(
			publisherFor({ engine_publishes_from, scheduled_at }),
			expected,
		);
});
