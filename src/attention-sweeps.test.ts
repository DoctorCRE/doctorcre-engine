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

test("V2 commits proposal and reply holds, opens exact cards, and releases only pending work", async (t) => {
	const fx = await setup(t);
	const deal = randomUUID();
	const [liveMail, settledMail, replyMail] = Array.from({ length: 3 }, () =>
		randomUUID(),
	);
	await fx.db.query(
		`begin;
			set local engine.job = 'old_system';
			insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Sweep Deal', '${fx.owner}');
			insert into activity (id, kind, happened_at)
			select id, 'email', '2026-11-30T15:00:00Z' from unnest(array['${liveMail}', '${settledMail}', '${replyMail}']::uuid[]) id;
			insert into email (activity_id, message_id, sender, subject, body)
			select id, id || '@example.test', 'sender@example.test', 'Example mail', 'Please send the plans.' from activity;
			insert into email_mailbox (activity_id, user_id) select id, '${fx.owner}' from activity;
			insert into activity_about (activity_id, deal_id) select id, '${deal}' from activity;
			commit;`,
	);
	await fx.saveSchedule(["09:00"]);
	const producer = { job: "mail_capture", for_user: partner.user };
	const propose = async (activity_id: string | undefined) => {
		const [status, saved] = await fx.save(producer, "proposals", {
			idempotency_key: randomUUID(),
			activity_id,
			kind: "next_step",
			evidence: "Please send the plans.",
			deal_id: deal,
			what: "Review the example plans",
		});
		assert.equal(status, 201, JSON.stringify(saved));
		assert.equal(typeof saved.proposal_id, "string");
		return String(saved.proposal_id);
	};
	const live = await propose(liveMail);
	const settled = await propose(settledMail);
	const [draftStatus, draft] = await fx.save(producer, "reply-drafts", {
		idempotency_key: randomUUID(),
		activity_id: replyMail,
		subject: "Example reply",
		body: "Example reply body.",
		evidence: "Please send the plans.",
	});
	assert.equal(draftStatus, 201, JSON.stringify(draft));
	const { rows: assignments } = await fx.db.query<{
		source_id: string;
		tier: number;
		release_at: string;
	}>(
		`select source_id, tier, release_at::text
		from attention_release_assignment where recipient_id = $1 order by source_id`,
		[fx.owner],
	);
	const release = assignments[0]?.release_at;
	assert.ok(release);
	assert.deepEqual(
		assignments.map((row) => row.source_id).sort(),
		[live, settled, draft.draft_id].sort(),
	);
	assert.ok(
		assignments.every((row) => row.tier === 2 && row.release_at === release),
	);
	const openAt = new Date(release);
	const fmt = new Intl.DateTimeFormat("en-US", {
		timeZone: "America/Chicago",
		hourCycle: "h23",
		hour: "2-digit",
		minute: "2-digit",
	});
	assert.equal(fmt.format(openAt), "09:00");

	const [dismissed, decision] = await fx.save(
		partner,
		`proposals/${settled}/decision`,
		{
			idempotency_key: randomUUID(),
			decision: "dismiss",
		},
	);
	assert.equal(dismissed, 200, JSON.stringify(decision));
	const home = async (at: Date) => {
		t.mock.timers.setTime(at.getTime());
		const response = await fx.request(
			partner,
			"home/inbox?view=dashboard&contract=home-inbox.v6",
			{},
			{ HOME_INBOX_READ_SCHEMA: "next" },
		);
		assert.equal(response.status, 200);
		return response.json<{
			attention_sweep: { item_ids: string[] } | null;
			inbox: { items: { item_id: string }[] };
		}>();
	};
	const tickEnv = {
		DATABASE_WRITER: { connectionString: fx.writerUrl },
		ATTENTION_SWEEP_PUSH: {
			deliver: async (payload: AttentionSweepPush) => {
				pushes.push(payload);
			},
		},
	};
	const pushes: AttentionSweepPush[] = [];
	const before = new Date(openAt.getTime() - 1);
	t.mock.timers.enable({ apis: ["Date"], now: before });
	const held = await home(before);
	assert.equal(held.attention_sweep, null);
	assert.deepEqual(held.inbox.items, []);
	assert.equal(
		(
			await fx.request(
				partner,
				`home/cards/suggestion:${live}`,
				{},
				{ HOME_INBOX_READ_SCHEMA: "next" },
			)
		).status,
		200,
	);
	assert.deepEqual(
		await fx.save(partner, "updates/count?attention_tier=2", {}, "GET"),
		[200, { unread_count: 0 }],
	);
	await runMorningDigest(tickEnv, before);
	assert.equal(pushes.length, 0);

	const released = await home(openAt);
	const itemIds = [
		`suggestion:${live}`,
		`reply_draft:${draft.draft_id}`,
	].sort();
	assert.partialDeepStrictEqual(released.attention_sweep, {
		scheduled_at: openAt.toISOString(),
		label: "Sweep",
		item_count: 2,
	});
	assert.deepEqual(released.attention_sweep?.item_ids.slice().sort(), itemIds);
	assert.deepEqual(
		released.inbox.items.map(({ item_id }) => item_id).sort(),
		itemIds,
	);
	assert.deepEqual(
		await fx.save(partner, "updates/count?attention_tier=2", {}, "GET"),
		[200, { unread_count: 2 }],
	);
	await Promise.all([
		runMorningDigest(tickEnv, openAt),
		runMorningDigest(tickEnv, openAt),
	]);
	assert.deepEqual(
		pushes.map(({ user_id, window_at, item_count }) => [
			user_id,
			window_at,
			item_count,
		]),
		[[fx.owner, openAt.toISOString(), 2]],
	);
});

test("a direct ask enters Decide now and reserves one phone attempt after quiet hours", async (t) => {
	const fx = await setup(t);
	const deal = randomUUID();
	await fx.db.query(`begin; set local engine.job = 'old_system';
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Ask Deal', '${fx.owner}');
		commit;`);
	const [status, ask] = await fx.save(partner, "activities", {
		idempotency_key: randomUUID(),
		kind: "note",
		summary: "Review the example plans",
		target: { kind: "deal", id: deal },
		addressed_partner_id: fx.other,
	});
	assert.equal(status, 201, JSON.stringify(ask));
	const recipient = { user: "dell" };
	assert.deepEqual(
		await fx.save(partner, "updates/count?attention_tier=1", {}, "GET"),
		[200, { unread_count: 0 }],
	);
	assert.deepEqual(
		await fx.save(recipient, "updates/count?attention_tier=1", {}, "GET"),
		[200, { unread_count: 1 }],
	);

	const [, preferences] = await fx.save(recipient, "preferences", {}, "GET");
	assert.equal(
		(
			await fx.save(recipient, "preferences", {
				idempotency_key: randomUUID(),
				base_version: preferences.base_version,
				time_zone: "America/Chicago",
				quiet_from: "22:00",
				quiet_until: "06:00",
				push_to_device: true,
			})
		)[0],
		200,
	);
	const { rows } = await fx.db.query<{ quiet: string; end: string }>(
		`select (tomorrow + time '05:59') at time zone 'America/Chicago' as quiet,
			(tomorrow + time '06:00') at time zone 'America/Chicago' as "end"
		from (select (now() at time zone 'America/Chicago')::date + 1 as tomorrow) d`,
	);
	assert.ok(rows[0]);
	const push: unknown[] = [];
	const env = {
		DATABASE_WRITER: { connectionString: fx.writerUrl },
		ATTENTION_SWEEP_PUSH: {
			deliver: async () => {},
			deliverInterrupt: async (payload: unknown) => {
				assert.equal(
					(
						await fx.db.query(
							"select from attention_interrupt_delivery where user_id = $1 and source_id = $2",
							[fx.other, ask.partner_ask_id],
						)
					).rowCount,
					1,
				);
				push.push(payload);
			},
		},
	};
	await runMorningDigest(env, new Date(rows[0].quiet));
	assert.deepEqual(push, []);
	const due = new Date(rows[0].end);
	await Promise.all([runMorningDigest(env, due), runMorningDigest(env, due)]);
	assert.deepEqual(push, [
		{
			user_id: fx.other,
			kind: "partner_ask",
			event_key: ask.partner_ask_id,
			title: "Partner ask",
			open_url: "/",
		},
	]);
});
