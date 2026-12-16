import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type {
	Candidate,
	EvidenceRef,
	Presentation,
	Stop,
} from "../../../../shared/presentation.ts";
import { laneCFixture } from "../../../client-portal/uploads.test-support.ts";
import { nextTransaction } from "../../../next-connection.ts";
import { editableTourPlan } from "../../tour-plan-query.ts";
import { applyPresentationEdits, stageCandidates } from "../commands.ts";
import { fetchOsrmDrivingRoute } from "./osrm.ts";
import {
	buildTourFromExistingPlan,
	preparePresentationTour,
	projectPresentationTour,
} from "./projection.ts";

const evidence = (rowKey: string): EvidenceRef => ({
	kind: "partner",
	rowKey,
	attestation: "Verified entrance coordinate",
});

function makeCandidate(
	id: string,
	street: string,
	options: {
		suite?: string;
		propertyId?: string;
		point?: [number, number];
		precision?: "approximate" | "reviewed_destination";
	} = {},
): Candidate {
	return {
		id,
		source: evidence(`cand-${id}`),
		identity: {
			address: {
				street,
				city: "Example City",
				region: "TX",
				postalCode: "78701",
			},
			...(options.suite ? { suite: options.suite } : {}),
		},
		...(options.propertyId ? { propertyId: options.propertyId } : {}),
		offering: "lease",
		facts: {},
		...(options.point
			? {
					locator: {
						point: options.point,
						precision: options.precision ?? "reviewed_destination",
						source: evidence(`loc-${id}`),
					},
				}
			: {}),
		media: [],
	};
}

function makeStop(
	id: string,
	candidateId: string,
	address: string,
	options: {
		point?: [number, number];
		appointmentLocal?: string;
		visitMinutes?: number;
	} = {},
): Stop {
	return {
		id,
		candidateId,
		...(options.appointmentLocal
			? { appointmentLocal: options.appointmentLocal }
			: {}),
		...(options.visitMinutes !== undefined
			? { visitMinutes: options.visitMinutes }
			: {}),
		destination: options.point
			? {
					state: "reviewed",
					point: options.point,
					address,
					source: evidence(`dest-${id}`),
				}
			: { state: "pending" },
	};
}

function osrmThreeStopFixture() {
	return {
		code: "Ok",
		waypoints: [
			{ location: [-97.7431, 30.2672], distance: 12 },
			{ location: [-97.7429, 30.2895], distance: 18 },
			{ location: [-97.7215, 30.3052], distance: 9 },
		],
		routes: [
			{
				distance: 7850,
				duration: 940,
				geometry: {
					type: "LineString",
					coordinates: [
						[-97.7431, 30.2672],
						[-97.743, 30.279],
						[-97.7429, 30.2895],
						[-97.731, 30.298],
						[-97.7215, 30.3052],
					],
				},
				legs: [
					{
						distance: 3600,
						duration: 430,
						steps: [
							{
								geometry: {
									type: "LineString",
									coordinates: [
										[-97.7431, 30.2672],
										[-97.743, 30.279],
										[-97.7429, 30.2895],
									],
								},
							},
						],
					},
					{
						distance: 4250,
						duration: 510,
						steps: [
							{
								geometry: {
									type: "LineString",
									coordinates: [
										[-97.7429, 30.2895],
										[-97.731, 30.298],
										[-97.7215, 30.3052],
									],
								},
							},
						],
					},
				],
			},
		],
	};
}

test("OSRM adapter fetches bounded road legs, sends only coordinates, and rejects invalid or distant-snap responses", async () => {
	const requestedUrls: string[] = [];
	const stops = [
		{ stopId: "stop-1", point: [-97.7431, 30.2672] as const },
		{ stopId: "stop-2", point: [-97.7429, 30.2895] as const },
		{ stopId: "stop-3", point: [-97.7215, 30.3052] as const },
	];
	const ok = await fetchOsrmDrivingRoute({
		baseUrl: "https://routing.example.test",
		stops,
		now: () => "2030-05-01T14:00:00.000Z",
		fetchImpl: async (input) => {
			requestedUrls.push(String(input));
			return new Response(JSON.stringify(osrmThreeStopFixture()), {
				status: 200,
				headers: {
					"content-type": "application/json",
					"x-osrm-data-version": "osm-2030-04",
				},
			});
		},
	});
	assert.equal(ok.status, "ok");
	assert.equal(requestedUrls.length, 1);
	assert.match(
		requestedUrls[0] ?? "",
		/^https:\/\/routing\.example\.test\/route\/v1\/driving\/-97\.7431,30\.2672;-97\.7429,30\.2895;-97\.7215,30\.3052\?/,
	);
	assert.equal(ok.route.legs.length, 2);
	assert.equal(ok.route.legs[0]?.drive_minutes, 8); // ceil(430 / 60)
	assert.equal(ok.route.legs[1]?.drive_minutes, 9); // ceil(510 / 60)
	assert.equal(ok.route.map_data_version, "osm-2030-04");
	assert.equal(ok.route.geometry.length, 5);

	// Excessive waypoint snap distance is rejected even if provider reports a small distance field
	const badSnap = await fetchOsrmDrivingRoute({
		baseUrl: "https://routing.example.test",
		stops,
		maxSnapMeters: 100,
		fetchImpl: async () => {
			const body = osrmThreeStopFixture();
			body.waypoints[1] = { location: [-97.76, 30.2895], distance: 5 };
			return Response.json(body);
		},
	});
	assert.equal(badSnap.status, "provider_unavailable");

	// Wrong leg count is rejected
	const badLegs = await fetchOsrmDrivingRoute({
		baseUrl: "https://routing.example.test",
		stops,
		fetchImpl: async () => {
			const body = osrmThreeStopFixture();
			body.routes[0]?.legs.pop();
			return Response.json(body);
		},
	});
	assert.equal(badLegs.status, "provider_unavailable");

	// HTTP 503 is reported as provider_unavailable
	const unavailable = await fetchOsrmDrivingRoute({
		baseUrl: "https://routing.example.test",
		stops,
		fetchImpl: async () => new Response("down", { status: 503 }),
	});
	assert.equal(unavailable.status, "provider_unavailable");
});

test("three synthetic stops produce portal/print projection with road legs, repeat property stop IDs, manual override, stale rejection, and no-pin fallback", async () => {
	const propA = randomUUID();
	const propB = randomUUID();
	const candA = randomUUID();
	const candB = randomUUID();
	const candC = randomUUID();
	const stop1 = randomUUID();
	const stop2 = randomUUID();
	const stop3 = randomUUID();

	const presentation: Presentation = {
		candidates: {
			[candA]: makeCandidate(candA, "100 Example Plaza", {
				suite: "100",
				propertyId: propA,
				point: [-97.7431, 30.2672],
			}),
			[candB]: makeCandidate(candB, "200 Sample Park", {
				propertyId: propB,
				point: [-97.7429, 30.2895],
			}),
			[candC]: makeCandidate(candC, "100 Example Plaza", {
				suite: "250",
				propertyId: propA,
				point: [-97.7215, 30.3052],
			}),
		},
		websiteOrder: [candA, candB, candC],
		tour: {
			target: { date: "2030-05-01", timeZone: "America/Chicago" },
			stops: [
				makeStop(stop1, candA, "100 Example Plaza", {
					point: [-97.7431, 30.2672],
					appointmentLocal: "09:00",
					visitMinutes: 30,
				}),
				makeStop(stop2, candB, "200 Sample Park", {
					point: [-97.7429, 30.2895],
					appointmentLocal: "09:50",
					visitMinutes: 30,
				}),
				makeStop(stop3, candC, "100 Example Plaza", {
					point: [-97.7215, 30.3052],
					appointmentLocal: "10:40",
					visitMinutes: 25,
				}),
			],
		},
		brand: { kind: "practice" },
	};

	const prepared = await preparePresentationTour({
		presentation,
		resolvedTarget: {
			date: "2030-05-01",
			timeZone: "America/Chicago",
			sourcePlan: null,
		},
		planningOptions: {
			buffer_minutes: 10,
			stops: {
				"2": { opens_at: "09:45", closes_at: "10:30" },
			},
		},
		routing: {
			baseUrl: "https://routing.example.test",
			fetchImpl: async () => Response.json(osrmThreeStopFixture()),
			now: () => "2030-05-01T14:00:00.000Z",
		},
	});

	assert.equal(prepared.projection.can_finalize, true);
	assert.equal(prepared.projection.route_status, "road");
	assert.equal(prepared.projection.stops.length, 3);
	assert.equal(prepared.projection.stops[0]?.stop_id, stop1);
	assert.equal(prepared.projection.stops[2]?.stop_id, stop3);
	assert.equal(prepared.projection.stops[0]?.property_id, propA);
	assert.equal(prepared.projection.stops[2]?.property_id, propA);
	assert.notEqual(
		prepared.projection.stops[0]?.fingerprint,
		prepared.projection.stops[2]?.fingerprint,
	);
	assert.deepEqual(
		prepared.projection.legs.map((leg) => [
			leg.status,
			leg.source,
			leg.minutes,
		]),
		[
			["road", "road", 8],
			["road", "road", 9],
		],
	);
	assert.equal(prepared.projection.map.mode, "mapped");
	assert.equal(prepared.projection.map.route_geometry?.length, 5);
	assert.equal(prepared.projection.map.pins.length, 3);
	assert.equal(prepared.projection.stops[0]?.scheduled_start_local, "09:00");
	assert.equal(prepared.projection.stops[0]?.scheduled_end_local, "09:30");

	// Explicit manual minutes override wins on leg 1 while leg 2 keeps road route
	const manual = projectPresentationTour({
		presentation,
		resolvedTarget: {
			date: "2030-05-01",
			timeZone: "America/Chicago",
			sourcePlan: null,
		},
		planningOptions: {
			buffer_minutes: 10,
			stops: { "2": { travel_minutes: 15 } },
		},
		routeOutcome: prepared.routeOutcome,
	});
	assert.equal(manual.can_finalize, false); // 09:30 -> 09:50 has 20 min, needs 15 + 10 = 25 min
	assert.equal(manual.legs[0]?.status, "manual");
	assert.equal(manual.legs[0]?.minutes, 15);
	assert.equal(manual.legs[1]?.status, "road");
	assert.equal(manual.legs[1]?.minutes, 9);

	// Reordered itinerary refuses to attach stale route from prior order
	const [s1, s2, s3] = presentation.tour?.stops ?? [];
	assert.ok(s1 && s2 && s3);
	const reorderedPresentation: Presentation = {
		...presentation,
		tour: {
			target: { date: "2030-05-01", timeZone: "America/Chicago" },
			stops: [s2, s1, s3],
		},
	};
	const reordered = projectPresentationTour({
		presentation: reorderedPresentation,
		resolvedTarget: {
			date: "2030-05-01",
			timeZone: "America/Chicago",
			sourcePlan: null,
		},
		routeOutcome: prepared.routeOutcome,
	});
	assert.equal(reordered.route_status, "reordered");
	assert.equal(reordered.map.route_geometry, null);
	assert.equal(reordered.legs[0]?.status, "reordered");
	assert.doesNotMatch(reordered.legs[0]?.label ?? "", /driving/i);

	// Unavailable provider uses labeled straight-line fallback (never driving) and no map route geometry
	const outage = await preparePresentationTour({
		presentation,
		resolvedTarget: {
			date: "2030-05-01",
			timeZone: "America/Chicago",
			sourcePlan: null,
		},
		routing: {
			baseUrl: "https://routing.example.test",
			fetchImpl: async () => new Response("error", { status: 503 }),
		},
	});
	assert.equal(outage.projection.route_status, "provider_unavailable");
	assert.equal(outage.projection.map.route_geometry, null);
	assert.equal(outage.projection.legs[0]?.status, "provider_unavailable");
	assert.equal(outage.projection.legs[0]?.source, "straight_line_fallback");
	assert.doesNotMatch(outage.projection.legs[0]?.label ?? "", /driving/i);
	assert.match(outage.projection.legs[0]?.label ?? "", /straight-line/i);

	// Missing coordinates (pending destination, even with approximate locator) -> missing_coordinates + no_pin_fallback
	const pendingPresentation: Presentation = {
		...presentation,
		candidates: {
			[candA]: makeCandidate(candA, "100 Example Plaza", {
				point: [-97.7431, 30.2672],
				precision: "approximate",
			}),
			[candB]: makeCandidate(candB, "200 Sample Park"),
		},
		websiteOrder: [candA, candB],
		tour: {
			target: { date: "2030-05-01", timeZone: "America/Chicago" },
			stops: [
				makeStop(stop1, candA, "100 Example Plaza", {
					appointmentLocal: "09:00",
				}),
				makeStop(stop2, candB, "200 Sample Park", {
					appointmentLocal: "10:00",
				}),
			],
		},
	};
	const missingCoords = await preparePresentationTour({
		presentation: pendingPresentation,
		resolvedTarget: {
			date: "2030-05-01",
			timeZone: "America/Chicago",
			sourcePlan: null,
		},
		routing: {
			baseUrl: "https://routing.example.test",
			fetchImpl: async () => {
				assert.fail(
					"Routing service must not be called when coordinates are unverified",
				);
			},
		},
	});
	assert.equal(missingCoords.projection.route_status, "missing_coordinates");
	assert.equal(missingCoords.projection.legs[0]?.status, "missing_coordinates");
	assert.equal(missingCoords.projection.legs[0]?.minutes, null);
	assert.equal(missingCoords.projection.map.mode, "no_pin_fallback");
	assert.equal(missingCoords.projection.map.bounds, null);
	assert.equal(missingCoords.projection.map.route_geometry, null);

	const unanchoredPresentation: Presentation = {
		...presentation,
		tour: {
			target: { date: "2030-05-01", timeZone: "America/Chicago" },
			stops: [
				makeStop(stop1, candA, "100 Example Plaza", {
					point: [-97.7431, 30.2672],
					visitMinutes: 30,
				}),
				makeStop(stop2, candB, "200 Sample Park", {
					point: [-97.7429, 30.2895],
					visitMinutes: 30,
				}),
			],
		},
	};
	const unanchored = projectPresentationTour({
		presentation: unanchoredPresentation,
		resolvedTarget: {
			date: "2030-05-01",
			timeZone: "America/Chicago",
			sourcePlan: null,
		},
	});
	assert.deepEqual(
		unanchored.stops.map((stop) => [
			stop.scheduled_start_local,
			stop.scheduled_end_local,
		]),
		[
			[null, null],
			[null, null],
		],
	);
	assert.match(unanchored.client_itinerary, /Time to arrange/);
});

test("starting from an existing editable tour plan and staging leaves live plans, invitations, visit history, and RSVP untouched", async (t) => {
	const f = await laneCFixture(t);
	const prop2 = randomUUID();
	const planId = randomUUID();
	const tourRevisionId = randomUUID();
	const completedPlanId = randomUUID();
	const visitActivityId = randomUUID();

	await f.db.query(`begin; set local engine.job = 'old_system';
		insert into property (id, address, name, latitude, longitude) values
			('${prop2}', '200 Sample Park', 'Sample Building', 30.2895, -97.7429);
		update property set latitude = 30.2672, longitude = -97.7431 where id = '${f.property}';
		insert into deal_property (deal_id, property_id) values ('${f.deal}', '${prop2}');
		insert into tour_plan (id, deal_id, planned_on, planned_start_time, notes) values
			('${planId}', '${f.deal}', '2030-06-15', '09:00', 'Internal broker note');
		insert into tour_stop (tour_plan_id, property_id, position, planned_start_time) values
			('${planId}', '${f.property}', 1, '09:00'),
			('${planId}', '${prop2}', 2, '09:50');
		insert into portal_tour_revision (id, tour_plan_id, plan_revision, itinerary) values
			('${tourRevisionId}', '${planId}', 1, '{"date":"2030-06-15","time_zone":"America/Chicago","stops":[]}'::jsonb);
		insert into portal_tour_response (tour_revision_id, party_id, response, note) values
			('${tourRevisionId}', '${f.member}', 'confirmed', 'Works for us');
		insert into activity (id, kind, happened_at, summary) values
			('${visitActivityId}', 'meeting', '2030-05-01T15:00:00Z', 'Prior tour visit');
		insert into activity_about (activity_id, deal_id, property_id) values
			('${visitActivityId}', '${f.deal}', null),
			('${visitActivityId}', null, '${f.property}');
		insert into tour_plan (id, deal_id, planned_on) values
			('${completedPlanId}', '${f.deal}', '2030-05-01');
		insert into tour_stop (tour_plan_id, property_id, position) values
			('${completedPlanId}', '${f.property}', 1);
		update tour_plan set completed_activity_id = '${visitActivityId}' where id = '${completedPlanId}';
		commit;`);

	const snapshotBefore = async () => ({
		plans: (
			await f.db.query(
				"select id, revision, planned_on, planned_start_time, notes, completed_activity_id, cancelled_at from tour_plan order by id",
			)
		).rows,
		stops: (
			await f.db.query(
				"select tour_plan_id, property_id, position, planned_start_time from tour_stop order by tour_plan_id, position",
			)
		).rows,
		revisions: (
			await f.db.query(
				"select id, tour_plan_id, plan_revision, itinerary from portal_tour_revision order by id",
			)
		).rows,
		responses: (
			await f.db.query(
				"select tour_revision_id, party_id, response, note from portal_tour_response order by tour_revision_id",
			)
		).rows,
		activities: (
			await f.db.query("select id, kind, summary from activity where id = $1", [
				visitActivityId,
			])
		).rows,
	});
	const before = await snapshotBefore();

	const loaded = await nextTransaction(f.connectionString, "job", (tx) =>
		editableTourPlan(tx, f.deal, planId),
	);
	assert.ok(loaded);
	assert.equal(loaded.id, planId);
	assert.equal(loaded.stops.length, 2);

	const completedLookup = await nextTransaction(
		f.connectionString,
		"job",
		(tx) => editableTourPlan(tx, f.deal, completedPlanId),
	);
	assert.equal(completedLookup, null);

	const staged = await stageCandidates(
		{ database: f.connectionString, user: "partner_a", deal: f.deal },
		0,
		randomUUID(),
		{
			schemaVersion: 1,
			candidates: [
				{
					source: evidence("staged-1"),
					identity: { address: { street: "Example Property" } },
					propertyId: f.property,
					offering: "lease",
					facts: {},
					locator: {
						point: [-97.7431, 30.2672],
						precision: "reviewed_destination",
						source: evidence("loc-staged-1"),
					},
					media: [],
				},
				{
					source: evidence("staged-2"),
					identity: { address: { street: "200 Sample Park" } },
					propertyId: prop2,
					offering: "lease",
					facts: {},
					locator: {
						point: [-97.7429, 30.2895],
						precision: "reviewed_destination",
						source: evidence("loc-staged-2"),
					},
					media: [],
				},
			],
		},
	);
	const builtTour = buildTourFromExistingPlan(staged.presentation, loaded);
	assert.deepEqual(builtTour.target, {
		planId,
		baseRevision: loaded.revision,
	});
	assert.equal(builtTour.stops.length, 2);

	// Persist staged tour strictly inside presentation draft
	await applyPresentationEdits(
		{ database: f.connectionString, user: "partner_a", deal: f.deal },
		staged.revision,
		randomUUID(),
		[{ op: "setTour", tour: builtTour }],
	);

	const after = await snapshotBefore();
	assert.deepEqual(after, before);
});
