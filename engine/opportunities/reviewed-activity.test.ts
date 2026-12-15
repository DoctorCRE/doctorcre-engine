import assert from "node:assert/strict";
import { test } from "node:test";
import { nextTransaction } from "../next-connection.ts";
import { stampNextSave } from "../next-save.ts";
import { SaveRefusal } from "../save.ts";
import {
	weeklyFixture as f,
	opportunityDatabase,
	seedOpportunityOutcomes,
} from "./fixture.ts";
import { recordOpportunityReview } from "./reviewed-activity.ts";

test("records one reviewed qualification, preserves the exact source and refuses private, stale and unverified evidence", async (t) => {
	const database = await opportunityDatabase(t);
	await seedOpportunityOutcomes(database);
	const review = {
		kind: "qualification",
		activity_id: f.call,
		evidence_on: "2026-11-20",
		reason: "Recorded renewal timing",
	} as const;
	const as = (
		actor: "avery" | "blake",
		input: Parameters<typeof recordOpportunityReview>[3],
	) =>
		nextTransaction(database.connectionString, "save", async (tx) => {
			await stampNextSave(tx, { user: actor });
			return recordOpportunityReview(tx, f[actor], f.harbor, input);
		});
	assert.deepEqual(
		await Promise.all([as("avery", review), as("avery", review)]),
		[
			{ activity_id: f.call, kind: "qualification" },
			{ activity_id: f.call, kind: "qualification" },
		],
	);
	await assert.rejects(as("blake", review), SaveRefusal);
	await assert.rejects(
		as("avery", { ...review, evidence_on: "2026-11-21" }),
		SaveRefusal,
	);
	await assert.rejects(
		as("avery", { ...review, reason: "Changed review" }),
		SaveRefusal,
	);
	await assert.rejects(
		as("avery", {
			...review,
			activity_id: "00000000-0000-4000-8000-000000000022",
			evidence_on: "2026-12-03",
		}),
		SaveRefusal,
	);
	await assert.rejects(
		as("avery", {
			kind: "trial",
			activity_id: f.proposal,
			evidence_on: "2026-11-20",
			arm: "Consultation",
			timing: "unknown",
		}),
		SaveRefusal,
	);
	const { rows } = await database.db.query(
		"select review_kind, reason from lead_opportunity_review where activity_id = $1",
		[f.call],
	);
	assert.deepEqual(rows, [
		{ review_kind: "qualification", reason: "Recorded renewal timing" },
	]);
});
