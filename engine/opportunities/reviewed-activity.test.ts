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

test("qualification choices include a reply only while both partners can open it", async (t) => {
	const { nextPartnerRead } = await import("../next-connection.ts");
	const { readOpportunityReviewSources } = await import(
		"./reviewed-activity.ts"
	);
	const database = await opportunityDatabase(t);
	const mail = "00000000-0000-4000-8000-000000000022";
	const choices = () =>
		nextPartnerRead(database.connectionString, "avery", (tx) =>
			readOpportunityReviewSources(tx, f.avery, f.harbor),
		);
	assert.ok(!(await choices()).some(({ id }) => id === mail));
	await database.db.query(`
		set engine.job = 'old_system';
		insert into email_mailbox (activity_id, user_id) values ('${mail}', '${f.blake}')
	`);
	const reply = (await choices()).find(({ id }) => id === mail);
	assert.deepEqual(reply, {
		id: mail,
		kind: "qualification",
		on: "2026-12-03",
		label: "Shared reply",
	});
	const { readOpportunityOutcomes } = await import("./outcomes.ts");
	const count = () =>
		nextPartnerRead(
			database.connectionString,
			"blake",
			async (tx) =>
				(await readOpportunityOutcomes(tx, "2026-01-01", "2026-12-15")).counts
					.qualified,
		);
	await nextTransaction(database.connectionString, "save", async (tx) => {
		await stampNextSave(tx, { user: "avery" });
		await recordOpportunityReview(tx, f.avery, f.harbor, {
			kind: "qualification",
			activity_id: mail,
			evidence_on: "2026-12-03",
			reason: "Recorded space plans",
		});
	});
	assert.equal(await count(), 1);
	await database.db.query(
		"delete from email_mailbox where activity_id = $1 and user_id = $2",
		[mail, f.blake],
	);
	assert.equal(await count(), 0);
});
