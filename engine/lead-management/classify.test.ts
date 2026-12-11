import assert from "node:assert/strict";
import { test } from "node:test";
import type {
	LeadPlayCategory,
	LeadVertical,
} from "../../shared/lead-management.ts";
import { classifyCandidate } from "./classify.ts";

const today = new Date("2026-12-11T16:00:00Z");
const classify = (
	source_row: unknown,
	estimated_lease_on: string | null = null,
) => classifyCandidate({ source_row, estimated_lease_on }, today);

test("classifies copied reservoir segments and fresh capture plays", () => {
	const examples: [string, LeadPlayCategory][] = [
		["T2 Lease Events", "lease_renewal"],
		["Associate Doctor", "associate"],
		["NEW ENTITY - FORMATION", "startup"],
		["NEW ENTITY — FORMATION", "startup"],
		["Owner-Occupier", "expansion"],
		["Out-of-state mover", "relocating"],
		["Practice Transition and Exit", "transition"],
		["Unconfirmed Solo", "unclassified"],
	];
	for (const [segment, expected] of examples)
		assert.equal(
			classify({ pool: { segment } }).play_category,
			expected,
			segment,
		);
	assert.equal(
		classify({ play_category: "associate", state: "FL", from_state: "GA" })
			.play_category,
		"relocating",
	);
});

test("normalizes vertical labels across copied and fresh rows", () => {
	const examples: [string, LeadVertical][] = [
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
	for (const [vertical, expected] of examples)
		assert.equal(classify({ pool: { vertical } }).vertical, expected, vertical);
});

test("routes lease and occupancy leads to walk-ins when only a phone or street is available", () => {
	const lease = classify(
		{
			pool: {
				segment: "T1",
				phone: "850-555-0101",
				address: "Example suite",
				org_name: "Example Practice",
			},
		},
		"2027-05-01",
	);
	assert.equal(lease.action_channel, "walk_in");
	assert.equal(lease.email, null);
	assert.equal(lease.practice_name, "Example Practice");
	assert.equal(lease.lease_bucket, "0_12m");
	assert.equal(
		classify({ play_category: "expansion", occupancy: "owner_occupier" })
			.action_channel,
		"walk_in",
	);
	assert.equal(
		classify({ segment: "Institutional", email: "not an email" })
			.action_channel,
		"walk_in",
	);
	assert.equal(classify({ segment: "Associate" }).action_channel, "research");
	assert.equal(
		classify({ segment: "T1", email: "  Provider@Example.Test  " }).email,
		"provider@example.test",
	);
	assert.equal(classify({}, "2028-05-01").lease_bucket, "12_24m");
	assert.equal(classify({}, "2029-05-01").lease_bucket, "24_36m");
	assert.equal(classify({}, "2026-05-01").lease_bucket, "past_due");
});
