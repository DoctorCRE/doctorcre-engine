import assert from "node:assert/strict";
import { test } from "node:test";
import replay from "../../../docs/marketing-paid-ads/replay-fixture.json" with {
	type: "json",
};
import state from "../../../docs/marketing-paid-ads/replay-starting-state.json" with {
	type: "json",
};
import { adVersionInput, checkAdVersion } from "./rules.ts";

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
