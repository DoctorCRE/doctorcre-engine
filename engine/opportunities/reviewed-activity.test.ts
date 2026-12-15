import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "kysely";
import { nextPartnerRead, nextTransaction } from "../next-connection.ts";
import { stampNextSave } from "../next-save.ts";
import { SaveRefusal } from "../save.ts";
import {
	weeklyFixture as f,
	opportunityDatabase,
	seedOpportunityOutcomes,
} from "./fixture.ts";
import { readOpportunityOutcomes } from "./outcomes.ts";
import {
	readOpportunityReviewSources,
	recordOpportunityReview,
} from "./reviewed-activity.ts";
import { readOpportunityProfile } from "./week.ts";

const sources = (connection: string) =>
	nextPartnerRead(connection, "avery", (tx) =>
		readOpportunityReviewSources(tx, f.avery, f.harbor),
	);

async function qualification(connection: string, id: string) {
	const source = (await sources(connection)).find((item) => item.id === id);
	assert.ok(source?.kind === "qualification");
	return {
		kind: source.kind,
		activity_id: source.id,
		evidence_on: source.on,
		activity_revision: source.activity_revision,
		reason: "Recorded renewal timing",
	};
}

const submit = (
	connection: string,
	review: Parameters<typeof recordOpportunityReview>[3],
) =>
	nextTransaction(connection, "save", async (tx) => {
		await stampNextSave(tx, { user: "avery" });
		return recordOpportunityReview(tx, f.avery, f.harbor, review);
	});

test("records one reviewed qualification, preserves the exact source and refuses private, stale and unverified evidence", async (t) => {
	const database = await opportunityDatabase(t);
	await seedOpportunityOutcomes(database);
	const review = await qualification(database.connectionString, f.call);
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
	assert.deepEqual(
		reply && {
			id: reply.id,
			kind: reply.kind,
			on: reply.on,
			label: reply.label,
		},
		{
			id: mail,
			kind: "qualification",
			on: "2026-12-03",
			label: "Shared reply",
		},
	);
	const count = () =>
		nextPartnerRead(
			database.connectionString,
			"blake",
			async (tx) =>
				(await readOpportunityOutcomes(tx, "2026-01-01", "2026-12-15")).counts
					.qualified,
		);
	await submit(
		database.connectionString,
		await qualification(database.connectionString, mail),
	);
	assert.equal(await count(), 1);
	await database.db.query(
		"delete from email_mailbox where activity_id = $1 and user_id = $2",
		[mail, f.blake],
	);
	assert.equal(await count(), 0);
});

test("trial review checks unambiguous delivery and the dated source of timing at touch", async (t) => {
	const db = await opportunityDatabase(t);
	const oldSend = "00000000-0000-4000-8000-000000000072";
	const recentSend = "00000000-0000-4000-8000-000000000210";
	await seedOpportunityOutcomes(db);
	await db.db.query(`
		set engine.user_id = '${f.avery}';
		delete from lead_opportunity_review where activity_id = '${oldSend}';
		insert into lead_outreach_send (id, enrollment_id, step_order, owner_user_id, recipient_email,
			subject, body, scheduled_for, status, sent_at, sent_item_id, body_sha256)
		values ('${recentSend}', '00000000-0000-4000-8000-000000000102', 2,
			'${f.avery}', 'example-102@example.test', 'Example offer', 'Example delivery',
			'2026-12-05T15:00Z', 'sent', '2026-12-05T15:00Z', 'delivery-210', repeat('d',64));
		insert into party_email (party_id, address, label)
		values ('${f.emerald}', 'example-102@example.test', 'work');
	`);
	const trial = {
		kind: "trial",
		activity_id: recentSend,
		evidence_on: "2026-12-05",
		arm: "Consultation",
		timing: "unknown",
	} as const;
	await assert.rejects(submit(db.connectionString, trial), SaveRefusal);
	assert.ok(
		!(await sources(db.connectionString)).some(({ id }) => id === recentSend),
	);
	await db.db.query(
		"delete from party_email where party_id = $1 and address = $2",
		[f.emerald, "example-102@example.test"],
	);
	await assert.rejects(
		submit(db.connectionString, {
			...trial,
			activity_id: oldSend,
			evidence_on: "2026-05-22",
			timing: "confirmed",
			timing_source_id: f.call,
		}),
		SaveRefusal,
	);
	await assert.rejects(
		submit(db.connectionString, { ...trial, timing: "confirmed" }),
		SaveRefusal,
	);
	const source = (await sources(db.connectionString)).find(
		({ id }) => id === recentSend,
	);
	assert.ok(source?.kind === "trial");
	assert.ok(
		source.timing_sources.some(
			({ id, band }) => id === f.call && band === "confirmed",
		),
	);
	assert.equal(
		(
			await submit(db.connectionString, {
				...trial,
				timing: "confirmed",
				timing_source_id: f.call,
			})
		).activity_id,
		recentSend,
	);
});

test("direct Engine-role inserts reject queued sends, the wrong party and private-only mail", async (t) => {
	const db = await opportunityDatabase(t);
	await seedOpportunityOutcomes(db);
	const queued = "00000000-0000-4000-8000-000000000211";
	await db.db.query(`
		set engine.user_id = '${f.avery}';
		insert into lead_outreach_send (id, enrollment_id, step_order, owner_user_id, recipient_email,
			subject, body, scheduled_for, body_sha256)
		values ('${queued}', '00000000-0000-4000-8000-000000000101', 2,
			'${f.avery}', 'example-101@example.test', 'Queued offer', 'Example delivery', '2026-05-24T15:00Z', repeat('c',64));
		delete from lead_opportunity_review where activity_id = '${f.send}';
	`);
	const attempt = (activity: string, party: string, trial: boolean) =>
		nextTransaction(db.connectionString, "save", async (tx) => {
			await stampNextSave(tx, { user: "avery" });
			const {
				rows: [role],
			} = await sql<{ role: string }>`select current_user as role`.execute(tx);
			assert.equal(role?.role, "engine");
			await sql`insert into lead_opportunity_review
				(activity_id, review_kind, party_id, reviewer_id, evidence_on, arm, timing, reason)
				values (${activity}, ${trial ? "trial" : "qualification"}, ${party}, ${f.avery},
					${trial ? "2026-05-24" : "2026-12-03"}, ${trial ? "Consultation" : null},
					${trial ? "unknown" : null}, ${trial ? null : "Example reason"})`.execute(
				tx,
			);
		});
	for (const [activity, party, trial] of [
		[queued, f.sound, true],
		[f.send, f.coastal, true],
		["00000000-0000-4000-8000-000000000022", f.harbor, false],
	] as const) {
		await assert.rejects(attempt(activity, party, trial), {
			code: "23514",
			constraint: "opportunity_review_source",
		});
	}
});

test("a filed meeting supplies timing and can earn reviewed qualification", async (t) => {
	const db = await opportunityDatabase(t);
	const meeting = "00000000-0000-4000-8000-000000000212";
	await db.db.query(`
		set engine.user_id = '${f.avery}';
		insert into activity (id, kind, happened_at, summary)
		values ('${meeting}', 'meeting', '2026-12-09T17:00Z', 'Our lease ends on 2027-05-01.');
		insert into activity_about (activity_id, party_id) values ('${meeting}', '${f.harbor}');
	`);
	await nextPartnerRead(db.connectionString, "avery", async (tx) => {
		const profile = await readOpportunityProfile(
			tx,
			f.avery,
			f.harbor,
			f.week,
			f.at,
		);
		assert.equal(profile?.timing.window?.from, "2027-05-01");
	});
	const review = await qualification(db.connectionString, meeting);
	await submit(db.connectionString, review);
	await nextPartnerRead(db.connectionString, "blake", async (tx) => {
		const result = await readOpportunityOutcomes(
			tx,
			"2026-01-01",
			"2026-12-15",
		);
		assert.equal(
			result.items.find(({ id }) => id === meeting)?.kind,
			"qualified",
		);
	});
});

test("same-day correction requires a fresh qualification review", async (t) => {
	const db = await opportunityDatabase(t);
	const old = await qualification(db.connectionString, f.call);
	await db.db.query("select set_config('engine.user_id', $1, false)", [
		f.avery,
	]);
	await db.db.query("update activity set summary = $1 where id = $2", [
		"Correction. No current renewal plans.",
		f.call,
	]);
	await assert.rejects(
		submit(db.connectionString, old),
		(error: unknown) =>
			error instanceof SaveRefusal &&
			error.refusal.error === "version_conflict",
	);
	const fresh = await qualification(db.connectionString, f.call);
	assert.equal(fresh.evidence_on, old.evidence_on);
	await submit(db.connectionString, {
		...fresh,
		reason: "Reviewed the recorded correction",
	});
});
