import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { openingBatch, opportunityDatabase } from "../opportunities/fixture.ts";
import { stageTransition } from "./ingest.ts";
import { territoryRadarJobs } from "./jobs.ts";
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

test("two locations on one Central day keep their own signals across receipt and item replay", async (t) => {
	const db = await opportunityDatabase(t);
	const batch = openingBatch(
		{},
		{ title: "Harbor Light Pediatric Dentistry opens another clinic" },
	);
	const post = async (run_key: string) => {
		const result = await territoryRadarJobs.request(
			"/territory-radar/ingest",
			{
				method: "POST",
				headers: { "Engine-Job": "territory_radar" },
				body: JSON.stringify({ ...batch, run_key }),
			},
			{ DATABASE_WRITER: { connectionString: db.connectionString } },
		);
		assert.equal(result.status, 200);
		return result.json<{ replayed: boolean }>();
	};
	assert.equal((await post(batch.run_key)).replayed, false);
	assert.equal((await post(batch.run_key)).replayed, true);
	assert.equal((await post(randomUUID())).replayed, false);
	const { rows } = await db.db.query(`
		select s.signal_date::text, s.summary, s.source_url, s.payload, i.id
		from candidate_signal s left join territory_radar_item i on i.id::text = s.payload->>'radar_item_id'
		where s.source_id = 'territory-radar' and s.signal_kind = 'practice_location_added' order by s.source_url`);
	assert.equal(rows.length, 2);
	for (const [n, item] of batch.items.entries()) {
		const row = rows[n];
		assert.ok(row.id);
		assert.equal(row.signal_date, "2026-12-14");
		assert.equal(row.summary, item.title);
		assert.equal(row.source_url, item.source_url);
		assert.deepEqual(row.payload, {
			radar_item_id: row.id,
			fingerprint: item.fingerprint,
			corridor: item.corridor,
			stage: item.stage,
		});
	}
});
