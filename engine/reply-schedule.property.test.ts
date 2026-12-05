import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { Refusal } from "./answer.ts";
import { resolveReplySchedule } from "./reply-schedule.ts";

const options = { seed: 20261205, numRuns: 100 };
const minute = 60_000;
const pickedMinute = fc
	.integer({ min: 0, max: 10_000_000 })
	.map((minutes) => Date.UTC(2020, 0, 1) + minutes * minute);

test("a picked local minute must resolve to a strictly future instant", () => {
	fc.assert(
		fc.property(
			pickedMinute,
			fc.constantFrom(
				["UTC", 0],
				["Asia/Kathmandu", 345],
				["Pacific/Honolulu", -600],
			),
			fc.integer({ min: 1, max: 1_000 }),
			(instant, [zone, offset], gap) => {
				const local_time = new Date(instant + offset * minute)
					.toISOString()
					.slice(0, 16);
				const choice = { choice: "pick", local_time };
				assert.deepEqual(resolveReplySchedule(choice, zone, instant - gap), {
					scheduled_for: new Date(instant).toISOString(),
					time_zone: zone,
				});
				for (const now of [instant, instant + gap]) {
					const refused = resolveReplySchedule(choice, zone, now);
					assert.ok(refused instanceof Refusal);
					assert.equal(refused.error, "pick_another_send_time");
				}
			},
		),
		options,
	);
});

test("Monday at eight local time rolls to the following week at the cutoff", () => {
	const day = 86_400_000;
	fc.assert(
		fc.property(fc.integer({ min: 0, max: 520 }), (weeks) => {
			const monday = Date.UTC(2020, 0, 6, 2, 15) + weeks * 7 * day;
			const zone = "Asia/Kathmandu";
			const choice = { choice: "monday" };
			assert.deepEqual(resolveReplySchedule(choice, zone, monday - 1), {
				scheduled_for: new Date(monday).toISOString(),
				time_zone: zone,
			});
			assert.deepEqual(resolveReplySchedule(choice, zone, monday), {
				scheduled_for: new Date(monday + 7 * day).toISOString(),
				time_zone: zone,
			});
		}),
		options,
	);
});
