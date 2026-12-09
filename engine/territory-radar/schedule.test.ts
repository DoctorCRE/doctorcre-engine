import assert from "node:assert/strict";
import { test } from "node:test";
import { radarDeliveryDue, radarWeekOf } from "./schedule.ts";

test("Monday delivery uses Chicago wall time throughout the year", () => {
	for (const [at, expected] of [
		["2027-01-04T12:30:00Z", "due"],
		["2027-01-04T12:15:00Z", "too_early"],
		["2027-01-04T18:00:00Z", "too_late"],
		["2027-01-03T12:30:00Z", "not_monday"],
		["2027-06-07T11:30:00Z", "due"],
	] as const) {
		assert.equal(radarDeliveryDue({ at }), expected, at);
	}
	assert.equal(radarWeekOf({ at: "2027-01-06T15:00:00Z" }), "2027-01-04");
	assert.equal(radarWeekOf({ at: "2027-01-04T00:00:00Z" }), "2026-12-28");
});
