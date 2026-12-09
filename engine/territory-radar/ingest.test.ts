import assert from "node:assert/strict";
import { test } from "node:test";
import { stageTransition } from "./ingest.ts";

test("stage transitions keep earlier movement and expose a new move", () => {
	assert.deepEqual(stageTransition({ stored: null, incoming: "filed" }), {
		stage: "filed",
		previous_stage: null,
		changed: false,
	});
	assert.deepEqual(
		stageTransition({
			stored: { stage: "filed", previous_stage: null },
			incoming: "filed",
		}),
		{
			stage: "filed",
			previous_stage: null,
			changed: false,
		},
	);
	assert.deepEqual(
		stageTransition({
			stored: { stage: "filed", previous_stage: null },
			incoming: "hearing_scheduled",
		}),
		{
			stage: "hearing_scheduled",
			previous_stage: "filed",
			changed: true,
		},
	);
	assert.deepEqual(
		stageTransition({
			stored: { stage: "approved", previous_stage: "filed" },
			incoming: "approved",
		}),
		{
			stage: "approved",
			previous_stage: "filed",
			changed: false,
		},
	);
});
