import assert from "node:assert/strict";
import test from "node:test";
import type { TourRouteResult } from "../../shared/tours.ts";
import {
	clearChangedLegOverrides,
	evaluateTourPlan,
	planTour,
	roadSecondsToMinutes,
	routeBindingKey,
	stopFingerprint,
} from "./tour-plan.ts";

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

test("uses bound road legs, prioritizes entered minutes, rejects stale bindings, and keeps repeat stop IDs distinct", () => {
	const stopA = {
		...alpha,
		stop_id: "stop-a",
		latitude: 30.2672,
		longitude: -97.7431,
		planned_start_time: "09:00",
	};
	const stopB = {
		...beta,
		stop_id: "stop-b",
		latitude: 30.2895,
		longitude: -97.7429,
		planned_start_time: "09:45",
	};
	const stopC = {
		...alpha,
		stop_id: "stop-c",
		position: 3,
		property_id: alpha.property_id,
		planned_start_time: "10:40",
		latitude: 30.2672,
		longitude: -97.7431,
	};
	assert.equal(roadSecondsToMinutes(0), 0);
	assert.equal(roadSecondsToMinutes(61), 2);
	assert.equal(roadSecondsToMinutes(480), 8);

	const binding_key = routeBindingKey(
		[
			{ stop_id: "stop-a", point: [-97.7431, 30.2672] },
			{ stop_id: "stop-b", point: [-97.7429, 30.2895] },
			{ stop_id: "stop-c", point: [-97.7431, 30.2672] },
		],
		"osrm",
		"driving",
	);
	const route: TourRouteResult = {
		binding_key,
		provider: "osrm",
		profile: "driving",
		retrieved_at: "2030-01-01T14:00:00.000Z",
		geometry: [
			[-97.7431, 30.2672],
			[-97.743, 30.278],
			[-97.7429, 30.2895],
			[-97.7431, 30.2672],
		],
		legs: [
			{
				from_stop_id: "stop-a",
				to_stop_id: "stop-b",
				from_point: [-97.7431, 30.2672],
				to_point: [-97.7429, 30.2895],
				duration_seconds: 601,
				distance_meters: 4200,
				drive_minutes: 11,
				geometry: [
					[-97.7431, 30.2672],
					[-97.7429, 30.2895],
				],
			},
			{
				from_stop_id: "stop-b",
				to_stop_id: "stop-c",
				from_point: [-97.7429, 30.2895],
				to_point: [-97.7431, 30.2672],
				duration_seconds: 540,
				distance_meters: 4100,
				drive_minutes: 9,
				geometry: [
					[-97.7429, 30.2895],
					[-97.7431, 30.2672],
				],
			},
		],
	};

	const withRoad = planTour({
		...draft,
		stops: [stopA, stopB, stopC],
		route,
	});
	assert.equal(withRoad.can_finalize, false);
	assert.deepEqual(
		withRoad.issues.map(({ kind, from, to }) => [kind, from, to]),
		[["travel", 1, 2]],
	);
	assert.match(withRoad.map_sheet, /11 min driving \(osrm\)/);
	assert.match(withRoad.map_sheet, /9 min driving \(osrm\)/);
	assert.notEqual(
		withRoad.stops[0]?.fingerprint,
		withRoad.stops[2]?.fingerprint,
	);
	assert.deepEqual(
		withRoad.stops.map(({ stop_id }) => stop_id),
		["stop-a", "stop-b", "stop-c"],
	);

	// Entered minutes win over bound road leg
	const withManual = planTour({
		...draft,
		stops: [stopA, { ...stopB, travel_minutes: 4 }, stopC],
		route,
	});
	assert.equal(withManual.can_finalize, true);
	assert.match(withManual.map_sheet, /4 min travel \+ 10 min buffer/);
	assert.match(withManual.map_sheet, /9 min driving \(osrm\)/);

	// Reordered or modified stops reject stale road binding (even for unchanged prefix legs)
	const reordered = planTour({
		...draft,
		stops: [
			{ ...stopB, position: 1, planned_start_time: "09:00" },
			{ ...stopA, position: 2, planned_start_time: "09:45" },
			stopC,
		],
		route,
	});
	assert.doesNotMatch(reordered.map_sheet, /driving/);
	assert.match(reordered.map_sheet, /straight-line estimate/);

	const modifiedTail = planTour({
		...draft,
		stops: [stopA, stopB, { ...stopC, stop_id: "stop-d" }],
		route,
	});
	assert.doesNotMatch(modifiedTail.map_sheet, /driving/);

	// Reordering clears positional travel_minutes only on changed adjacencies
	const cleared = clearChangedLegOverrides(
		["stop-a", "stop-b", "stop-c"],
		["stop-b", "stop-c", "stop-a"],
		{
			buffer_minutes: 12,
			stops: {
				"1": { duration_minutes: 35, opens_at: "08:30" },
				"2": { travel_minutes: 14, duration_minutes: 40 },
				"3": { travel_minutes: 9, closes_at: "12:00" },
			},
		},
	);
	assert.equal(cleared.buffer_minutes, 12);
	assert.deepEqual(cleared.stops, {
		"1": { duration_minutes: 40 },
		"2": { travel_minutes: 9, closes_at: "12:00" },
		"3": { duration_minutes: 35, opens_at: "08:30" },
	});
});

test("emits null scheduled times for unanchored visits instead of fabricating 00:00", () => {
	const unanchored = evaluateTourPlan({
		...draft,
		planned_start_time: null,
		stops: [
			{ ...alpha, planned_start_time: null },
			{ ...beta, planned_start_time: null, travel_minutes: 12 },
		],
	});
	assert.deepEqual(
		unanchored.visits.map((visit) => [
			visit.scheduledStartLocal,
			visit.scheduledEndLocal,
		]),
		[
			[null, null],
			[null, null],
		],
	);
	assert.match(unanchored.planning.client_itinerary, /Time to arrange/);

	const unanchoredWithWindow = evaluateTourPlan({
		...draft,
		planned_start_time: null,
		stops: [
			{ ...alpha, planned_start_time: null, opens_at: "09:00" },
			{ ...beta, planned_start_time: null, travel_minutes: 12 },
		],
	});
	assert.deepEqual(
		unanchoredWithWindow.visits.map((visit) => [
			visit.scheduledStartLocal,
			visit.scheduledEndLocal,
		]),
		[
			[null, null],
			[null, null],
		],
	);

	const anchoredByLaterStop = evaluateTourPlan({
		...draft,
		planned_start_time: null,
		stops: [
			{ ...alpha, planned_start_time: null },
			{ ...beta, position: 2, planned_start_time: "10:00" },
			{
				...alpha,
				position: 3,
				property_id: "gamma",
				planned_start_time: null,
				travel_minutes: 8,
			},
		],
	});
	assert.deepEqual(
		anchoredByLaterStop.visits.map((visit) => [
			visit.scheduledStartLocal,
			visit.scheduledEndLocal,
		]),
		[
			[null, null],
			["10:00", "10:30"],
			["10:48", "11:18"],
		],
	);

	const anchoredByPlan = evaluateTourPlan({
		...draft,
		planned_start_time: "09:00",
		stops: [
			{ ...alpha, planned_start_time: null },
			{ ...beta, planned_start_time: null, travel_minutes: 12 },
		],
	});
	assert.deepEqual(
		anchoredByPlan.visits.map((visit) => [
			visit.scheduledStartLocal,
			visit.scheduledEndLocal,
		]),
		[
			["09:00", "09:30"],
			["09:52", "10:22"],
		],
	);
});
