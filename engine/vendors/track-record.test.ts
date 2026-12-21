import assert from "node:assert/strict";
import { test } from "node:test";
import { rateNextTrackRecord, type TrackRecordFacts } from "./track-record.ts";

type Spec = { won?: number; lost?: number; open?: number; contact?: string };
const DAY = 86_400_000;
const NOW = "2026-06-01T12:00:00.000Z";
const PROVEN = {
	won: 7,
	lost: 3,
	contact: new Date(Date.parse(NOW) - 180 * DAY).toISOString(),
};
const ESTABLISHED = {
	won: 1,
	lost: 1,
	open: 1,
	contact: "2025-06-01T06:00:00Z",
};

function facts(
	{ won = 0, lost = 0, open = 0, contact }: Spec,
	first: string,
): TrackRecordFacts {
	const worked = won + lost + open;
	return {
		coverage_verified_at: null,
		deals_referred: 0,
		deals_worked: worked,
		won,
		lost,
		first_worked_at: worked ? first : null,
		last_contacted_at: contact ?? null,
		last_contact_note: null,
		override: null,
		recent_entries: [],
		introductions: [],
	};
}

test("each tier holds exactly at its thresholds and drops just past them", () => {
	const proven: [string, Spec, number, string][] = [
		["proven at every threshold", PROVEN, 0, "Proven"],
		["a millisecond short of two years", PROVEN, -1, "Established"],
		["contact a millisecond past 180 days", PROVEN, 1, "Established"],
		[
			"midnight UTC, the day before in Chicago",
			PROVEN,
			-DAY / 2,
			"Established",
		],
		["contact a millisecond ahead", PROVEN, -180 * DAY - 1, "Trial"],
		["win rate under 0.7", { ...PROVEN, lost: 4 }, 0, "Established"],
		["seven deals worked", { ...PROVEN, won: 5, lost: 2 }, 0, "Established"],
		["no contact", { won: 7, lost: 3 }, 0, "Trial"],
		[
			"no won or lost deal",
			{ ...PROVEN, won: 0, lost: 0, open: 10 },
			0,
			"Trial",
		],
		["no deals", { contact: PROVEN.contact }, 0, "Trial"],
	];
	for (const [name, spec, offset, tier] of proven) {
		const record = rateNextTrackRecord(
			facts(spec, "2024-06-01T00:00:00Z"),
			Date.parse(NOW) + offset,
		);
		assert.equal(record.computed_tier, tier, name);
	}
	const established: [string, Spec, number, string][] = [
		["established at every threshold", ESTABLISHED, 0, "Established"],
		["a millisecond short of a year", ESTABLISHED, -1, "Trial"],
		["contact a millisecond past 365 days", ESTABLISHED, 1, "Trial"],
		["win rate under 0.5", { ...ESTABLISHED, lost: 2, open: 0 }, 0, "Trial"],
		["two deals worked", { ...ESTABLISHED, open: 0 }, 0, "Trial"],
	];
	for (const [name, spec, offset, tier] of established) {
		const at = Date.parse("2026-06-01T06:00:00Z") + offset;
		assert.equal(
			rateNextTrackRecord(facts(spec, "2025-06-01T00:00:00Z"), at)
				.computed_tier,
			tier,
			name,
		);
	}
});
