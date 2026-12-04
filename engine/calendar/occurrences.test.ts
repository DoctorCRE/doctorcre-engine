import assert from "node:assert/strict";
import { test } from "node:test";
import fixture from "../../docs/deal-capture-plan-linking/replay-fixture.json" with {
	type: "json",
};
import state from "../../docs/deal-capture-plan-linking/replay-starting-state.json" with {
	type: "json",
};
import { occurrenceChange } from "./occurrences.ts";

test("calendar.moved and calendar.stale replay independently from the same occurrence", () => {
	const moved = fixture.events.find(
		({ stage, step }) => stage === "calendar" && step === "moved",
	)?.inputs?.observed;
	const stale = fixture.events.find(
		({ stage, step }) => stage === "calendar" && step === "stale",
	)?.inputs?.observed;
	const stored = { ...state.occurrence_stored, status: "scheduled" } as const;
	assert.ok(moved && stale);
	assert.deepEqual(
		occurrenceChange({ stored, observed: { ...moved, status: "scheduled" } }),
		{
			action: "moved",
			row: { ...moved, status: "moved", revision: 2 },
		},
	);
	assert.deepEqual(
		occurrenceChange({ stored, observed: { ...stale, status: "cancelled" } }),
		{
			action: "stale",
			row: state.occurrence_stored,
		},
	);
});

test("occurrences preserve live times on cancellation, then restore by the observed times", () => {
	const live = {
		status: "scheduled",
		starts_at: "2026-12-08T21:00:00Z",
		ends_at: "2026-12-08T22:00:00Z",
		observed_at: "2026-12-03T14:00:00Z",
	} as const;
	const inserted = occurrenceChange({ stored: null, observed: live });
	assert.deepEqual(inserted, {
		action: "insert",
		row: { ...live, revision: 1 },
	});
	const cancellation = {
		...live,
		status: "cancelled",
		starts_at: "2026-12-09T21:00:00Z",
		ends_at: "2026-12-09T22:00:00Z",
		observed_at: "2026-12-04T14:00:00Z",
	} as const;
	const cancelled = occurrenceChange({
		stored: inserted.row,
		observed: cancellation,
	});
	assert.deepEqual(cancelled, {
		action: "cancelled",
		row: {
			...live,
			status: "cancelled",
			revision: 2,
			observed_at: cancellation.observed_at,
		},
	});
	const repeat = { ...cancellation, observed_at: "2026-12-05T14:00:00Z" };
	assert.deepEqual(
		occurrenceChange({ stored: cancelled.row, observed: repeat }),
		{
			action: "unchanged",
			row: { ...cancelled.row, observed_at: repeat.observed_at },
		},
	);
	assert.deepEqual(
		occurrenceChange({
			stored: cancelled.row,
			observed: { ...live, observed_at: repeat.observed_at },
		}),
		{
			action: "restored",
			row: { ...live, revision: 3, observed_at: repeat.observed_at },
		},
	);
	assert.deepEqual(
		occurrenceChange({
			stored: cancelled.row,
			observed: { ...repeat, status: "scheduled" },
		}),
		{
			action: "restored",
			row: { ...repeat, status: "moved", revision: 3 },
		},
	);
});
