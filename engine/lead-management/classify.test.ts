import assert from "node:assert/strict";
import { test } from "node:test";
import type {
	LeadPlayCategory,
	LeadVertical,
} from "../../shared/lead-management.ts";
import { leadAttention } from "../../shared/lead-priority.ts";
import { copyTest } from "../test-copy.ts";
import { classifyCandidate } from "./classify.ts";

const today = new Date("2026-12-11T16:00:00Z");
const classify = (
	source_row: unknown,
	estimated_lease_on: string | null = null,
) => classifyCandidate({ source_row, estimated_lease_on }, today);

test("a recorded lease estimate remains a possible reason and carries the estimate confidence", () => {
	const attention = leadAttention(
		{
			segment: "T2 Lease Events",
			est_lease_event: "2027-05-01",
			event_confidence: "high",
		},
		{
			quiet: undefined,
			today: "2026-12-11",
			nextActionDay: null,
			emailAcknowledged: false,
		},
	);
	assert.deepEqual(attention.reason, {
		kind: "lease_renewal",
		confidence: "possible",
		label: "Possible renewal",
		evidence: {
			kind: "lease_estimate",
			date: "2027-05-01",
			confidence: "high",
		},
	});
	assert.equal(attention.needsAttention, false);
});

test("stored classification keeps the Batch 1 plays, specialties and channels", async (t) => {
	const database = copyTest();
	t.after(database.cleanup);
	await database.setup();
	const plays: [string, LeadPlayCategory][] = [
		["T2 Lease Events", "lease_renewal"],
		["Associate Doctor", "associate"],
		["NEW ENTITY - FORMATION", "startup"],
		["NEW ENTITY — FORMATION", "startup"],
		["Owner-Occupier", "expansion"],
		["Out-of-state mover", "relocating"],
		["Practice Transition and Exit", "transition"],
		["Unconfirmed Solo", "unclassified"],
	];
	const verticals: [string, LeadVertical][] = [
		["DDS", "dental"],
		["MD / DO", "medical"],
		["Advanced Practice Registered Nurse", "aprn"],
		["Opto", "optometry"],
		["Chiro", "chiropractic"],
		["Occupational Therapist", "therapy"],
		["Clinical Social Worker", "behavioral"],
		["DPM", "podiatry"],
		["Veterinarian", "veterinary"],
		["Other", "other"],
	];
	const cases = [
		...plays.map(([segment, want]) => ({
			facts: { pool: { segment } },
			play: want,
		})),
		...verticals.map(([vertical, want]) => ({
			facts: { pool: { vertical } },
			vertical: want,
		})),
		{
			facts: {
				play_category: "associate",
				state: "Florida",
				from_state: "Georgia",
				county: "Example County",
			},
			play: "relocating",
			state: "FL",
			county: "Example",
		},
		{
			facts: {
				pool: {
					segment: "T1",
					phone: "850-555-0101",
					address: "Example suite",
				},
			},
			channel: "walk_in",
		},
		{
			facts: { play_category: "expansion", occupancy: "owner_occupier" },
			channel: "walk_in",
		},
		{
			facts: { segment: "Institutional", email: "not an email" },
			channel: "walk_in",
		},
		{ facts: { segment: "Associate" }, channel: "research" },
		{
			facts: { segment: "T1", email: " Provider@Example.Test " },
			channel: "email",
		},
	];
	const { rows } = await database.db.query<{ passed: boolean }>(
		`
		select (play is null or play = next.candidate_play(facts, null))
			and (vertical is null or vertical = next.candidate_vertical(facts))
			and (channel is null or channel = next.candidate_action_channel(facts, null))
			and (state is null or state = next.candidate_state(facts))
			and (county is null or county = next.candidate_county(facts)) as passed
		from jsonb_to_recordset($1) as i(facts jsonb, play text, vertical text, channel text, state text, county text)
	`,
		[JSON.stringify(cases)],
	);
	assert.deepEqual(
		rows.map(({ passed }) => passed),
		cases.map(() => true),
	);
});

test("extracts contact facts and UTC lease buckets", () => {
	assert.deepEqual(
		classify(
			{
				pool: {
					phone: "850-555-0101",
					address: "Example suite",
					org_name: "Example Practice",
				},
			},
			"2027-05-01",
		),
		{
			email: null,
			phone: "850-555-0101",
			practice_name: "Example Practice",
			lease_bucket: "0_12m",
		},
	);
	assert.equal(
		classify({ segment: "T1", email: "  Provider@Example.Test  " }).email,
		"provider@example.test",
	);
	assert.equal(classify({}, "2028-05-01").lease_bucket, "12_24m");
	assert.equal(classify({}, "2029-05-01").lease_bucket, "24_36m");
	assert.equal(classify({}, "2026-05-01").lease_bucket, "past_due");
});
