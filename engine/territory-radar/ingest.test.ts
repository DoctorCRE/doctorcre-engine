import assert from "node:assert/strict";
import { test } from "node:test";
import { stageTransition } from "./ingest.ts";
import {
	developmentStage,
	type LiveNeed,
	type MatchSignal,
	projectLiveMatches,
} from "./matches.ts";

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

test("a closed development retires the story while a cancelled hearing leaves the project filed", () => {
	for (const summary of [
		"Application withdrawn",
		"Project cancelled",
		"Permit superseded",
	]) {
		assert.equal(
			developmentStage({ title: "Example site plan", summary, stage: "filed" }),
			"withdrawn",
		);
	}
	assert.equal(
		developmentStage({
			title: "Cancelled hearing for Example site plan",
			summary: "",
			stage: "filed",
		}),
		"filed",
	);
});

test("a source that excludes a use cannot match that use", () => {
	const signal = {
		id: "example-signal",
		story_key: "example",
		market_id: "example-market",
		corridor: "pensacola",
		category: "office",
		stage: "permitted",
		confidence: "official",
		title: "Example office project",
		summary: "Permitted use: Office only, no dental.",
		source_name: "Example County",
		source_url: "https://records.example.test/permit",
		published_at: null,
		detected_at: "2027-01-04T18:00:00Z",
	} satisfies MatchSignal;
	const need = {
		id: "example-deal",
		name: "Example Dental Search",
		market_id: "example-market",
		market_name: "Example Market",
		kind: "space_need",
		due: null,
		places: [],
		segment: null,
		use: "Dental",
	} satisfies LiveNeed;
	assert.equal(projectLiveMatches([signal], [need]), undefined);
	assert.equal(
		projectLiveMatches([signal], [{ ...need, use: "Office" }])?.targets[0]
			?.next_move,
		"visit",
	);
});
