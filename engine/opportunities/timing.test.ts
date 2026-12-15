import assert from "node:assert/strict";
import { test } from "node:test";
import {
	centralWeek,
	evidenceTiming,
	practiceEvidence,
	rankPractices,
} from "./timing.ts";

test("uses the Central week and distinguishes a stated window from an unsupported exact day", () => {
	assert.equal(centralWeek("2026-12-14T05:59:00Z"), "2026-12-07");
	assert.equal(centralWeek("2026-12-14T06:00:00Z"), "2026-12-14");
	const today = "2026-12-15";
	const record = {
		id: "one",
		label: "Filed call",
		href: "/leads",
		on: "2026-11-20",
		observed_at: "2026-11-20T15:00Z",
	};
	const conversation = practiceEvidence({
		...record,
		kind: "conversation",
		text: "Talk again in March. Our lease ends next fall.",
	});
	const confirmed = evidenceTiming([conversation], today);
	assert.equal(confirmed.band, "confirmed");
	assert.deepEqual(confirmed.window, {
		from: "2027-09-01",
		through: "2027-11-30",
		label: "fall 2027",
	});
	const permit = {
		...record,
		kind: "nearby",
		text: "A permit was issued.",
	} as const;
	const unknown = evidenceTiming([permit], today);
	assert.equal(unknown.band, "unknown");
	const rows = [
		{ id: "available", timing: unknown, changes: [], contact: "reachable" },
		{ id: "held", timing: confirmed, changes: [], contact: "do_not_contact" },
	];
	assert.deepEqual(
		rankPractices(rows, today).map(({ id }) => id),
		["held", "available"],
	);
});
