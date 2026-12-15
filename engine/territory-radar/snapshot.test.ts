import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { URL } from "node:url";
import { composeSnapshot } from "./snapshot.ts";

const fixture = (name: string) =>
	JSON.parse(
		readFileSync(
			new URL(`../../docs/territory-radar/${name}.json`, import.meta.url),
			"utf8",
		),
	);
const { items, states_a } = fixture("replay-starting-state");
const expected = fixture("expected-results");
const latest_run_finished_at = "2027-01-04T02:40:00Z";

test("the shared ranking and the partner's states produce the pinned weekly snapshot", () => {
	assert.equal(
		JSON.stringify(
			composeSnapshot({
				week_of: "2027-01-04",
				items,
				states: states_a,
				latest_run_finished_at,
			}),
		),
		expected["snapshot.partner_a"],
	);
});

test("the snapshot counts only this week's detections and stage changes", () => {
	assert.equal(
		JSON.stringify(
			composeSnapshot({
				week_of: "2027-01-11",
				items,
				states: {},
				latest_run_finished_at,
			}),
		),
		expected["snapshot.quiet_week"],
	);
});

test("each endpoint of the snapshot window follows its own Chicago offset", () => {
	const snapshot = composeSnapshot({
		week_of: "2027-03-15",
		items: [],
		states: {},
		latest_run_finished_at: null,
	});
	assert.deepEqual(snapshot.window, {
		from: "2027-03-08T12:30:00Z",
		to: "2027-03-15T11:30:00Z",
	});
});

test("ineligible signals cannot displace or corroborate a snapshot pick", () => {
	const [project] = items;
	const snapshot = composeSnapshot({
		week_of: "2027-01-04",
		states: {},
		latest_run_finished_at,
		items: [
			project,
			{ ...project, id: "zero", relevance: 0 },
			{
				...project,
				id: "noise",
				title: "Hospital football standouts",
				relevance: 100,
			},
			{ ...project, id: "withdrawn", stage: "withdrawn" },
		],
	});
	assert.equal(snapshot.counts.items, 1);
	assert.equal(snapshot.top[0]?.corroborations, 0);
});
