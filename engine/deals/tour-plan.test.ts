import assert from "node:assert/strict";
import test from "node:test";
import { planTour, stopFingerprint } from "./tour-plan.ts";

const alpha = {
	position: 1,
	property_id: "alpha",
	name: "Example Center",
	address: "10 Example Way",
	planned_start_time: "09:00",
	duration_minutes: 30,
	brokers: [
		{
			party_id: "alpha-broker",
			name: "Alex Example",
			email: "alpha@example.test",
		},
	],
};
const beta = {
	...alpha,
	position: 2,
	property_id: "beta",
	name: "Sample Center",
	address: "20 Sample Lane",
	planned_start_time: "09:45",
	brokers: [
		{
			party_id: "beta-broker",
			name: "Blair Example",
			email: "beta@example.test",
		},
	],
};
const draft = {
	planned_on: "2030-01-01",
	planned_start_time: null,
	notes: "Private offer ceiling",
	revision: 12,
	stops: [alpha, beta],
};

test("flags each short leg and access window and blocks finalization", () => {
	const plan = planTour({
		...draft,
		stops: [alpha, { ...beta, travel_minutes: 10, opens_at: "10:00" }],
	});
	assert.equal(plan.can_finalize, false);
	assert.deepEqual(
		plan.issues.map(({ kind, from, to }) => [kind, from, to]),
		[
			["travel", 1, 2],
			["access", null, 2],
		],
	);
	const overlap = planTour({
		...draft,
		stops: [alpha, { ...beta, planned_start_time: "09:20" }],
	});
	assert.ok(
		overlap.issues.some(
			({ kind, from, to }) => kind === "overlap" && from === 1 && to === 2,
		),
	);
	assert.equal(overlap.can_finalize, false);
});

test("suggests the chronological route and leaves its application to the partner", () => {
	const plan = planTour({
		...draft,
		stops: [
			{ ...beta, position: 1 },
			{ ...alpha, position: 2 },
		],
	});
	assert.deepEqual(plan.suggested_order, [2, 1]);
	assert.equal(plan.can_finalize, false);
	assert.equal(planTour(draft).can_finalize, true);
});

test("uses property coordinates when no drive estimate was supplied", () => {
	const plan = planTour({
		...draft,
		stops: [
			{ ...alpha, latitude: 0, longitude: 0 },
			{ ...beta, latitude: 0, longitude: 0.1 },
		],
	});
	assert.equal(plan.can_finalize, false);
	assert.ok(
		plan.issues.some(
			({ kind, from, to }) => kind === "travel" && from === 1 && to === 2,
		),
	);
	assert.match(plan.map_sheet, /straight-line estimate/);
});

test("groups drafts by broker without cross-broker stops or private tour notes", () => {
	const third = {
		...alpha,
		position: 3,
		property_id: "third",
		address: "30 Example Row",
		planned_start_time: "10:45",
	};
	const plan = planTour({
		...draft,
		stops: [{ ...alpha, access_note: "Private lockbox code" }, beta, third],
	});
	assert.equal(plan.broker_drafts.length, 2);
	assert.match(
		plan.broker_drafts[0]?.text ?? "",
		/10 Example Way[\s\S]*30 Example Row/,
	);
	assert.doesNotMatch(
		plan.broker_drafts[0]?.text ?? "",
		/20 Sample Lane|ceiling|lockbox/,
	);
	assert.doesNotMatch(
		plan.broker_drafts[1]?.text ?? "",
		/10 Example Way|30 Example Row|ceiling|lockbox/,
	);
	assert.doesNotMatch(plan.client_itinerary, /@|ceiling|lockbox/);
	assert.match(plan.map_sheet, /10 Example Way[\s\S]*20 Sample Lane/);
});

test("editing one stop changes only its fingerprint", () => {
	const expected = stopFingerprint(draft, beta);
	for (const edit of [
		{ planned_start_time: "10:00" },
		{ duration_minutes: 40 },
		{ position: 3 },
		{ address: "99 Sample Lane" },
		{ property_id: "replaced" },
	]) {
		const changed = {
			...draft,
			revision: 13,
			stops: [alpha, { ...beta, ...edit }],
		};
		assert.notEqual(
			stopFingerprint(changed, changed.stops[1] ?? beta),
			expected,
		);
		assert.equal(
			stopFingerprint(changed, alpha),
			stopFingerprint(draft, alpha),
		);
	}
});
