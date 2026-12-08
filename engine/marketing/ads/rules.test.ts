import assert from "node:assert/strict";
import { test } from "node:test";
import replay from "../../../docs/marketing-paid-ads/replay-fixture.json" with {
	type: "json",
};
import state from "../../../docs/marketing-paid-ads/replay-starting-state.json" with {
	type: "json",
};
import {
	adVersionInput,
	checkAdUrlNeutrality,
	checkAdVersion,
	checkNoTouchWindow,
} from "./rules.ts";

const expected = new Map([
	["ok", []],
	["fractional_cents", ["invalid_ad"]],
	["daily_over_lifetime", ["daily_over_lifetime"]],
	["instagram_text", ["instagram_needs_photo"]],
	["starts_in_past", ["starts_in_past"]],
	["flight_too_long", ["flight_too_long"]],
]);

test("every version rule in the drawing's replay returns the specified refusal", () => {
	const cases = replay.events.filter(({ stage }) => stage === "rules");
	assert.equal(cases.length, expected.size);
	for (const { step, inputs } of cases) {
		if (!("version" in inputs) || !("now" in inputs) || !("format" in inputs))
			assert.fail(`Missing inputs for ${step}`);
		const version =
			inputs.version && "$state" in inputs.version
				? state.version
				: inputs.version;
		const now = typeof inputs.now === "string" ? inputs.now : state.now;
		assert.deepEqual(
			checkAdVersion({ version, now, format: inputs.format ?? "" }),
			expected.get(step),
			step,
		);
	}
});

test("Housing preserves the general refusal order and adds all four targeting refusals", () => {
	const version = {
		...state.version,
		special_ad_category: "housing",
		audience: {
			...state.version.audience,
			places: [
				{ kind: "zip", key: "00001", name: "Example ZIP" },
				{ kind: "city", key: "100", name: "Example City", radius_miles: 14 },
			],
		},
		daily_cap_cents: 60000,
		ends_at: state.now,
	};
	assert.deepEqual(
		checkAdVersion({
			version,
			now: new Date(version.starts_at),
			format: "video",
		}),
		[
			"daily_over_lifetime",
			"ends_before_start",
			"starts_in_past",
			"instagram_needs_photo",
			"format_not_supported",
			"housing_forbids_zip",
			"housing_min_radius_15",
			"housing_requires_full_age_range",
			"housing_forbids_interests",
		],
	);
	assert.deepEqual(
		checkAdVersion({
			version: {
				...state.version,
				special_ad_category: "housing",
				audience: {
					places: [
						{
							kind: "city",
							key: "100",
							name: "Example City",
							radius_miles: 15,
						},
						{ kind: "region", key: "200", name: "Example Region" },
					],
					age_min: 18,
					age_max: 65,
					interests: [],
				},
			},
			now: state.now,
			format: "photo",
		}),
		[],
	);
	assert.equal(adVersionInput.parse(state.version).special_ad_category, "none");
});

test("invalid shape is the sole refusal, even when the flight also fails", () => {
	const { audience } = state.version;
	for (const patch of [
		{ headline: " trailing " },
		{ headline: "a".repeat(41) },
		{ call_to_action: "BUY" },
		{ special_ad_category: "employment" },
		{ placements: ["facebook", "facebook"] },
		{ placements: [] },
		{ starts_at: "2027-01-11T14:00:00" },
		{ daily_cap_cents: "5000" },
		{ daily_cap_cents: "1e3" },
		{ daily_cap_cents: 999 },
		{ lifetime_cap_cents: 9999 },
		{ lifetime_cap_cents: Number.MAX_SAFE_INTEGER + 1 },
		{ audience: { ...audience, age_min: 17 } },
		{ audience: { ...audience, age_max: 29 } },
		{ audience: { ...audience, places: [] } },
		{
			audience: {
				...audience,
				places: [{ kind: "region", key: "bad key", name: "Example" }],
			},
		},
		{
			audience: {
				...audience,
				places: [
					{ kind: "city", key: "100", name: "Example", radius_miles: 9 },
				],
			},
		},
		{
			audience: {
				...audience,
				places: [
					{ kind: "zip", key: "100", name: "Example", radius_miles: 20 },
				],
			},
		},
		{
			audience: { ...audience, interests: [{ id: "12345", name: "Example" }] },
		},
		{ extra: true },
	]) {
		assert.deepEqual(
			checkAdVersion({
				version: { ...state.version, ends_at: state.now, ...patch },
				now: state.now,
				format: "video",
			}),
			["invalid_ad"],
			JSON.stringify(patch),
		);
	}
	assert.deepEqual(
		checkAdVersion({
			version: { ...state.version, ends_at: "2027-04-11T09:00:00-05:00" },
			now: state.now,
			format: "photo",
		}),
		[],
	);
});

test("clinical tokens fail in slugs, query keys and ad tracking values", () => {
	for (const token of [
		"patient",
		"symptom",
		"diagnosis",
		"treatment",
		"implant",
		"root-canal",
		"appointment",
		"prescription",
		"medical-record",
		"therapy-session",
	]) {
		assert.equal(checkAdUrlNeutrality(`lease-${token}`), false, token);
		assert.equal(checkAdUrlNeutrality(`/listing?${token}=lease`), false, token);
		assert.equal(
			checkAdUrlNeutrality(`/listing?utm_campaign=${token}`),
			false,
			token,
		);
		assert.equal(
			checkAdUrlNeutrality("/listing", { utm_campaign: token }),
			false,
			token,
		);
	}
	for (const url of [
		"https://example.test/listing/ROOT%2DCANAL",
		"https://example.test/%70atient-info",
		"https://example.test/%C3%A9paTients",
		"/listing?utm_%73ymptom=lease",
		"/listing?utm_campaign=Therapy+Session",
		"/listing?medicalRecord=lease",
		"/listing?utm_campaign=lease&utm_campaign=patient",
	]) {
		assert.equal(checkAdUrlNeutrality(url), false, url);
	}
	assert.equal(
		checkAdUrlNeutrality(
			"/listing",
			new URLSearchParams({
				Medical_Record: "lease",
			}),
		),
		false,
	);
	assert.equal(
		checkAdUrlNeutrality("/listing", { utm_campaign: "therapy%2Dsession" }),
		false,
	);
});

test("commercial destinations and tracking parameters pass the neutrality check", () => {
	assert.equal(checkAdUrlNeutrality("lease-timeline-audit"), true);
	assert.equal(
		checkAdUrlNeutrality(
			"https://example.test/inquire/aud0001?utm_source=example&utm_campaign=lease_timeline_audit",
			{ utm_content: "suite-floorplan", placement: "feed" },
		),
		true,
	);
	assert.equal(
		checkAdUrlNeutrality("/listing?utm_campaign=impatient-to-move"),
		true,
	);
});

test("significant edits lock the ad until the exact end of the cooldown", () => {
	const lastSignificantEditAt = "2027-01-10T12:00:00Z";
	assert.deepEqual(
		checkNoTouchWindow({ lastSignificantEditAt, now: lastSignificantEditAt }),
		{ locked: true, hoursRemaining: 72 },
	);
	assert.deepEqual(
		checkNoTouchWindow({
			lastSignificantEditAt,
			now: "2027-01-13T06:30:00-05:00",
		}),
		{ locked: true, hoursRemaining: 0.5 },
	);
	for (const now of ["2027-01-13T12:00:00Z", "2027-01-14T12:00:00Z"]) {
		assert.deepEqual(checkNoTouchWindow({ lastSignificantEditAt, now }), {
			locked: false,
			hoursRemaining: 0,
		});
	}
	assert.deepEqual(
		checkNoTouchWindow({
			lastSignificantEditAt,
			now: new Date("2027-01-12T12:00:00Z"),
			minHours: 48,
		}),
		{ locked: false, hoursRemaining: 0 },
	);
});
