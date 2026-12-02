import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import {
	type AttentionSweepPush,
	assignAttentionRelease,
	attentionSweepCard,
	readReleasedAttention,
} from "./attention-sweeps.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { runMorningDigest } from "./morning-digest.ts";
import { nextPartnerRead } from "./next-connection.ts";
import { doorTest } from "./test-door.ts";

const partner = { user: "joe" };

async function setup(t: TestContext) {
	const fx = doorTest();
	await fx.setup();
	t.after(fx.cleanup);
	const owner = randomUUID();
	const other = randomUUID();
	await fx.db.query(`begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${owner}', 'person', 'Example Partner'),
			('${other}', 'person', 'Other Partner');
		insert into app_user (id, slug) values ('${owner}', 'joe'), ('${other}', 'dell');
		commit;`);
	const addProposal = async (createdAt: string, assign = true) => {
		const id = randomUUID();
		await fx.db.query(
			`
			with stamp as (select set_config('engine.job', 'workflow_suggestions', true)), example as (
				insert into deal (name, owner_user_id) select 'Example Deal ' || left($1::uuid::text, 8), $3 from stamp returning id
			)
			insert into proposal (id, created_at, deal_id, kind, evidence, what, proposed_by_job)
			select $1, $2, id, 'workflow_step', 'Example evidence', 'Review it', 'workflow_suggestions' from example
		`,
			[id, createdAt, owner],
		);
		if (assign) {
			await docLinkOwnerTransaction(fx.writerUrl, owner, (tx) =>
				assignAttentionRelease(
					tx,
					owner,
					{ kind: "proposal", id, tier: 2 },
					new Date(createdAt),
				),
			);
		}
		return id;
	};
	const readAt = (at: string, caller = partner) =>
		nextPartnerRead(fx.readerUrl, caller.user, async (tx, id) => {
			assert.ok(id);
			return readReleasedAttention(tx, id, at, 2);
		});
	const saveSchedule = async (times: string[]) => {
		const [, current] = await fx.save(partner, "preferences", {}, "GET");
		const [status, saved] = await fx.save(partner, "preferences", {
			idempotency_key: randomUUID(),
			base_version: current.base_version,
			time_zone: "America/Chicago",
			quiet_from: null,
			quiet_until: null,
			push_to_device: true,
			sweep_times: times,
		});
		assert.equal(status, 200, JSON.stringify(saved));
	};
	return { ...fx, owner, other, addProposal, readAt, saveSchedule };
}

test("assigned sources retain their original schedule and recheck holder, status and snooze at release", async (t) => {
	const fx = await setup(t);
	const original = await fx.addProposal("2026-12-02T13:45:00Z");
	const preCutover = await fx.addProposal("2026-12-02T13:44:00Z", false);
	await fx.db.query(
		`
		insert into attention_release_assignment (recipient_id, source_kind, source_id, tier)
		values ($1, 'proposal', $2, 2)
	`,
		[fx.owner, preCutover],
	);

	await fx.saveSchedule(["09:00", "13:00", "17:00"]);
	const next = await fx.addProposal("2026-12-02T13:55:00Z");
	const settled = await fx.addProposal("2026-12-02T13:56:00Z");
	const snoozed = await fx.addProposal("2026-12-02T13:57:00Z");
	await fx.db.query(`begin;
		set local engine.user_id = '${fx.owner}';
		update proposal set status = 'dismissed', decided_at = '2026-12-02T14:50:00Z',
			decided_by_user_id = '${fx.owner}', dismiss_reason = 'Already done' where id = '${settled}';
		insert into home_mark (user_id, proposal_id, disposition, snoozed_until)
		values ('${fx.owner}', '${snoozed}', 'snoozed', '2026-12-03T00:00Z');
		commit;`);
	await docLinkOwnerTransaction(fx.writerUrl, fx.owner, (tx) =>
		assignAttentionRelease(
			tx,
			fx.owner,
			{ kind: "proposal", id: original, tier: 2 },
			new Date("2026-12-02T13:45:00Z"),
		),
	);
	const before = await fx.readAt("2026-12-02T13:59:59Z");
	assert.equal(attentionSweepCard(before), null);
	assert.deepEqual(
		before.map(({ source_id, unseen }) => [source_id, unseen]),
		[[preCutover, false]],
	);
	assert.deepEqual(
		attentionSweepCard(await fx.readAt("2026-12-02T14:00:00Z")),
		{
			scheduled_at: "2026-12-02T14:00:00.000Z",
			label: "Sweep",
			item_count: 1,
			item_ids: [`suggestion:${original}`],
		},
	);
	assert.deepEqual(
		(await fx.readAt("2026-12-02T15:00:00Z")).map((row) => row.source_id),
		[next, original, preCutover],
	);
	assert.deepEqual(
		await fx.readAt("2026-12-02T15:00:00Z", { user: "dell" }),
		[],
	);
	assert.deepEqual(
		(
			await fx.db.query(
				"select id from proposal where id = $1 and status = 'pending'",
				[preCutover],
			)
		).rows,
		[{ id: preCutover }],
	);
});

test("normalized Central daylight-saving windows release once at the spring gap and fall repeat", async (t) => {
	const fx = await setup(t);
	const delivered: AttentionSweepPush[] = [];
	const tick = (at: string) =>
		runMorningDigest(
			{
				DATABASE_WRITER: { connectionString: fx.writerUrl },
				ATTENTION_SWEEP_PUSH: {
					deliver: async (payload) => {
						delivered.push(payload);
					},
				},
			},
			new Date(at),
		);
	await fx.saveSchedule(["02:30"]);
	await fx.addProposal("2026-03-08T07:25:00Z");
	await tick("2026-03-08T07:59:59Z");
	assert.deepEqual(delivered, []);
	await Promise.all([
		tick("2026-03-08T08:00:00Z"),
		tick("2026-03-08T08:00:00Z"),
	]);
	assert.deepEqual(
		delivered.map(({ window_at, item_count }) => [window_at, item_count]),
		[["2026-03-08T08:00:00.000Z", 1]],
	);

	await fx.saveSchedule(["01:30"]);
	await fx.addProposal("2026-11-01T06:25:00Z");
	await tick("2026-11-01T06:29:59Z");
	await tick("2026-11-01T06:30:00Z");
	await tick("2026-11-01T07:30:00Z");
	assert.deepEqual(
		delivered.map(({ window_at, item_count }) => [window_at, item_count]),
		[
			["2026-03-08T08:00:00.000Z", 1],
			["2026-11-01T06:30:00.000Z", 1],
		],
	);
});

test("a held reply contributes nothing after its mailbox access is removed", async (t) => {
	const fx = await setup(t);
	const email = randomUUID();
	const deal = randomUUID();
	const draft = randomUUID();
	const at = "2026-12-02T13:50:00Z";
	await fx.db.query(`begin; set local engine.job = 'mail_capture';
		insert into activity (id, kind, happened_at) values ('${email}', 'email', '2026-12-02T13:40:00Z');
		insert into email (activity_id, message_id, sender, subject, body)
		values ('${email}', '<example@example.test>', 'sender@example.test', 'Example subject', 'Ready to review.');
		insert into email_mailbox (activity_id, user_id) values ('${email}', '${fx.owner}'), ('${email}', '${fx.other}');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Mail Deal', '${fx.owner}');
		insert into activity_about (activity_id, deal_id) values ('${email}', '${deal}');
		insert into reply_draft (id, email_activity_id, created_at, owner_user_id, proposed_by_job, subject, body, evidence)
		values ('${draft}', '${email}', '${at}', '${fx.owner}', 'mail_capture', 'Example reply', 'Ready to review.', 'Example evidence');
		commit;`);
	await docLinkOwnerTransaction(fx.writerUrl, fx.owner, (tx) =>
		assignAttentionRelease(
			tx,
			fx.owner,
			{ kind: "reply_draft", id: draft, tier: 2 },
			new Date(at),
		),
	);
	assert.deepEqual(await fx.readAt("2026-12-02T13:59:00Z"), []);
	assert.deepEqual(
		(await fx.readAt("2026-12-02T14:00:00Z")).map((item) => item.source_id),
		[draft],
	);
	await fx.db.query(`begin; set local engine.job = 'mail_capture';
		delete from email_mailbox where activity_id = '${email}' and user_id = '${fx.owner}';
		commit;`);
	assert.deepEqual(await fx.readAt("2026-12-02T14:15:00Z"), []);
});
