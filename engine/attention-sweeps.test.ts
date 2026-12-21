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

const partner = { user: "partner_a" };

async function setup(t: TestContext) {
	const fx = doorTest();
	await fx.setup();
	t.after(async () => {
		await fx.db.query("rollback");
		await fx.cleanup();
	});
	const owner = randomUUID();
	const other = randomUUID();
	await fx.db.query(`begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${owner}', 'person', 'Example Partner'),
			('${other}', 'person', 'Other Partner');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'partner_a', true), ('${other}', 'partner_b', true);
		commit;`);
	const addProposal = async (createdAt: string, assign = true) => {
		const id = randomUUID();
		await fx.db.query(
			`
			with stamp as (select set_config('engine.job', 'workflow_suggestions', true)), example as (
				insert into deal (name, owner_user_id) select 'Example Deal ' || left($1::uuid::text, 8), $3 from stamp returning id
			)
			insert into proposal (id, created_at, deal_id, kind, evidence, what, todo_key, proposed_by_job)
			select $1, $2, id, 'workflow_step', 'Example evidence', 'Review it', 'representation', 'workflow_suggestions' from example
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
	const saveSchedule = async (
		times: string[],
		{
			sweepHoldsEnabled = true,
			pushToDevice = true,
		}: { sweepHoldsEnabled?: boolean; pushToDevice?: boolean } = {},
	) => {
		const [, current] = await fx.save(partner, "preferences", {}, "GET");
		const [status, saved] = await fx.save(partner, "preferences", {
			idempotency_key: randomUUID(),
			base_version: current.base_version,
			time_zone: "America/Chicago",
			quiet_from: null,
			quiet_until: null,
			push_to_device: pushToDevice,
			sweep_times: times,
			...(sweepHoldsEnabled ? { sweep_holds_enabled: true } : {}),
		});
		assert.equal(status, 200, JSON.stringify(saved));
	};
	return { ...fx, owner, other, addProposal, readAt, saveSchedule };
}

test("tier-2 proposals and reply drafts release immediately by default and hold only after sweep opt-in", async (t) => {
	const fx = await setup(t);
	const createdAt = "2026-12-02T13:45:00Z";
	const beforeSweep = "2026-12-02T13:59:59Z";
	const atSweep = "2026-12-02T14:00:00.000Z";
	const addReply = async () => {
		const email = randomUUID();
		const deal = randomUUID();
		const draft = randomUUID();
		await fx.db.query(`begin; set local engine.job = 'mail_capture';
			insert into activity (id, kind, happened_at) values ('${email}', 'email', '2026-12-02T13:40:00Z');
			insert into email (activity_id, message_id, sender, subject, body)
			values ('${email}', '<${email}@example.test>', 'sender@example.test', 'Example subject', 'Ready to review.');
			insert into email_mailbox (activity_id, user_id) values ('${email}', '${fx.owner}');
			insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal ${email.slice(0, 8)}', '${fx.owner}');
			insert into activity_about (activity_id, deal_id) values ('${email}', '${deal}');
			insert into reply_draft (id, email_activity_id, created_at, owner_user_id, proposed_by_job, subject, body, evidence)
			values ('${draft}', '${email}', '${createdAt}', '${fx.owner}', 'mail_capture', 'Example reply', 'Ready to review.', 'Example evidence');
			commit;`);
		await docLinkOwnerTransaction(fx.writerUrl, fx.owner, (tx) =>
			assignAttentionRelease(
				tx,
				fx.owner,
				{ kind: "reply_draft", id: draft, tier: 2 },
				new Date(createdAt),
			),
		);
		return draft;
	};
	const releaseAtOf = async (sourceId: string) =>
		(
			await fx.db.query<{ release_at: string | null }>(
				"select release_at::text from attention_release_assignment where recipient_id = $1 and source_id = $2",
				[fx.owner, sourceId],
			)
		).rows[0]?.release_at;

	const defaultProposal = await fx.addProposal(createdAt);
	const defaultReply = await addReply();
	const preCutover = await fx.addProposal(createdAt, false);
	await fx.db.query(
		`insert into attention_release_assignment (recipient_id, source_kind, source_id, tier)
		values ($1, 'proposal', $2, 2)`,
		[fx.owner, preCutover],
	);
	assert.equal(await releaseAtOf(defaultProposal), null);
	assert.equal(await releaseAtOf(defaultReply), null);
	const defaultReleased = await fx.readAt(beforeSweep);
	assert.deepEqual(
		defaultReleased
			.map(({ source_id, release_at, unseen }) => [
				source_id,
				release_at,
				unseen,
			])
			.sort(([left], [right]) => String(left).localeCompare(String(right))),
		[
			[defaultProposal, null, true],
			[defaultReply, null, true],
			[preCutover, null, false],
		].sort(([left], [right]) => String(left).localeCompare(String(right))),
	);
	assert.equal(attentionSweepCard(defaultReleased), null);
	t.mock.timers.enable({ apis: ["Date"], now: Date.parse(beforeSweep) });
	assert.deepEqual(
		await fx.save(partner, "updates/count?attention_tier=2", {}, "GET"),
		[200, { unread_count: 2 }],
	);
	const [unreadStatus, unreadPage] = await fx.save(
		partner,
		"updates?attention_tier=2&unread_only=true",
		{},
		"GET",
	);
	assert.equal(unreadStatus, 200, JSON.stringify(unreadPage));
	assert.equal(unreadPage.unread_count, 2);
	assert.deepEqual(
		(unreadPage.updates as { source_id: string }[])
			.map((card) => card.source_id)
			.sort(),
		[defaultProposal, defaultReply].sort(),
	);

	// Saving preferences without opting in keeps immediate release.
	await fx.saveSchedule(["08:00", "12:30", "16:30"], {
		sweepHoldsEnabled: false,
	});
	const stillDefaultProposal = await fx.addProposal(createdAt);
	assert.equal(await releaseAtOf(stillDefaultProposal), null);

	// Explicitly opting into sweep holds delays tier-2 work until next_attention_sweep.
	await fx.saveSchedule(["08:00", "12:30", "16:30"]);

	const heldProposal = await fx.addProposal(createdAt);
	const heldReply = await addReply();
	assert.equal(
		new Date((await releaseAtOf(heldProposal)) ?? "").toISOString(),
		atSweep,
	);
	assert.equal(
		new Date((await releaseAtOf(heldReply)) ?? "").toISOString(),
		atSweep,
	);
	const beforeIds = (await fx.readAt(beforeSweep)).map((row) => row.source_id);
	assert.ok(!beforeIds.includes(heldProposal));
	assert.ok(!beforeIds.includes(heldReply));
	const atIds = (await fx.readAt(atSweep)).map((row) => row.source_id);
	assert.ok(atIds.includes(heldProposal));
	assert.ok(atIds.includes(heldReply));
});

test("assigned sources retain their original schedule and recheck holder, status and snooze at release", async (t) => {
	const fx = await setup(t);
	await fx.saveSchedule(["08:00", "12:30", "16:30"]);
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
		await fx.readAt("2026-12-02T15:00:00Z", { user: "partner_b" }),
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
	await fx.saveSchedule(["08:00", "12:30", "16:30"]);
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
		delete from email_mailbox where activity_id = '${email}';
		commit;`);
	assert.deepEqual(await fx.readAt("2026-12-02T14:15:00Z"), []);
	const home = async (path: string) =>
		fx.request(partner, path, {}, { HOME_INBOX_READ_SCHEMA: "next" });
	assert.equal((await home(`home/cards/reply_draft:${draft}`)).status, 404);
	const dashboard = await home(
		"home/inbox?view=dashboard&contract=home-inbox.v6",
	);
	assert.equal(dashboard.status, 200);
	assert.ok(!(await dashboard.text()).includes(draft));
	assert.deepEqual(
		await fx.save(partner, "updates/count?attention_tier=2", {}, "GET"),
		[200, { unread_count: 0 }],
	);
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
	const recipient = { user: "partner_b" };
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

test("an already-filed source contributes nothing to the released sweep or push", async (t) => {
	const fx = await setup(t);
	const when = "2026-12-02T13:55:00Z";
	const email = randomUUID();
	const deal = randomUUID();
	const filing = randomUUID();
	await fx.db.query(`begin; set local engine.job = 'mail_capture';
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example filing', '${fx.owner}');
		insert into activity (id, kind, happened_at) values ('${email}', 'email', '${when}');
		insert into email (activity_id, message_id, sender, subject, body)
		values ('${email}', '${email}@example.test', 'sender@example.test', 'Example filing', 'Example body');
		insert into email_mailbox (activity_id, user_id) values ('${email}', '${fx.owner}');
		insert into activity_about (activity_id, party_id) values ('${email}', '${fx.owner}');
		insert into proposal (id, activity_id, activity_kind, created_at, kind, deal_id, evidence, proposed_by_job)
		values ('${filing}', '${email}', 'email', '${when}', 'file_to_deal', '${deal}', 'Example evidence', 'mail_capture');
		commit;`);
	await fx.saveSchedule(["08:00"]);
	await docLinkOwnerTransaction(fx.writerUrl, fx.owner, (tx) =>
		assignAttentionRelease(
			tx,
			fx.owner,
			{ kind: "proposal", id: filing, tier: 2 },
			new Date(when),
		),
	);
	const due = "2026-12-02T14:00:00Z";
	assert.deepEqual(
		(await fx.readAt(due)).map((row) => row.source_id),
		[filing],
	);
	await fx.db.query(`begin; set local engine.job = 'mail_capture';
		insert into activity_about (activity_id, deal_id) values ('${email}', '${deal}');
		commit;`);
	assert.deepEqual(await fx.readAt(due), []);
	const pushes: AttentionSweepPush[] = [];
	await runMorningDigest(
		{
			DATABASE_WRITER: { connectionString: fx.writerUrl },
			ATTENTION_SWEEP_PUSH: {
				deliver: async (push) => {
					pushes.push(push);
				},
			},
		},
		new Date(due),
	);
	assert.deepEqual(pushes, []);
	assert.deepEqual(
		(await fx.db.query("select status from proposal where id = $1", [filing]))
			.rows,
		[{ status: "superseded" }],
	);
});

test("email lead reviews and attention follow the sender's current address owners", async (t) => {
	const fx = await setup(t);
	const created = "2026-12-02T13:55:00Z";
	const due = "2026-12-02T14:00:00Z";
	t.mock.timers.enable({ apis: ["Date"], now: Date.parse(due) });
	const candidates = ["vendor", "contact", "client", "shared", "unknown"].map(
		(key) => ({ key, id: randomUUID() }),
	);
	const ask = randomUUID();
	await fx.db.query(`begin;
		set local engine.job = 'mail_capture';
		set local engine.user_id = '${fx.owner}';
		${candidates
			.map(
				({ id, key }) => `
			with source as (
				insert into candidate (source, source_key, source_row, name, qualification)
				values ('outlook-intake', '${key}', jsonb_build_object('address', ' ${key.toUpperCase()}@Example.TEST '),
					'Example ${key}', 'Example evidence') returning id
			)
			insert into proposal (id, kind, candidate_id, created_at, evidence, proposed_by_job)
			select '${id}', 'email_lead', id, '${created}', 'Example evidence', 'mail_capture' from source;
		`,
			)
			.join("\n")}
		-- Seed an older ask. Current mailbox routing cannot hand email leads to another partner.
		alter table partner_ask disable trigger keep_proposal_ask;
		insert into partner_ask (id, proposal_id, created_at, author_id, recipient_id, target_kind)
		values ('${ask}', '${candidates[1]?.id}', '${created}', '${fx.other}', '${fx.owner}', 'proposal');
		set constraints all immediate;
		alter table partner_ask enable trigger keep_proposal_ask;
		commit;`);
	for (const { id } of candidates) {
		await docLinkOwnerTransaction(fx.writerUrl, fx.owner, (tx) =>
			assignAttentionRelease(
				tx,
				fx.owner,
				{ kind: "proposal", id, tier: 2 },
				new Date(created),
			),
		);
	}
	const itemIds = async (path: string) => {
		const response = await fx.request(
			partner,
			path,
			{},
			{ HOME_INBOX_READ_SCHEMA: "next" },
		);
		assert.equal(response.status, 200, await response.clone().text());
		const page = await response.json<{
			items?: { item_id: string }[];
			inbox?: { items: { item_id: string }[] };
			reminders?: { items: { item_id: string }[] };
			waiting?: { items: { item_id: string }[] };
		}>();
		return (
			page.items ?? [
				...(page.inbox?.items ?? []),
				...(page.reminders?.items ?? []),
				...(page.waiting?.items ?? []),
			]
		).map(({ item_id }) => item_id);
	};
	const snapshot = async () => {
		const [inbox, dashboard, released, [countStatus, count]] =
			await Promise.all([
				itemIds("home/inbox"),
				itemIds("home/inbox?view=dashboard&contract=home-inbox.v6"),
				fx.readAt(due),
				fx.save(partner, "updates/count?attention_tier=1", {}, "GET"),
			]);
		assert.equal(countStatus, 200);
		return {
			reviews: candidates
				.filter(({ id }) => inbox.includes(`suggestion:${id}`))
				.map(({ key }) => key),
			attention: candidates
				.filter(({ id }) => released.some(({ source_id }) => source_id === id))
				.map(({ key }) => key),
			askOnHome: dashboard.includes(`partner_ask:${ask}`),
			tierOneCount: count.unread_count,
		};
	};
	assert.deepEqual(await snapshot(), {
		reviews: ["vendor", "contact", "client", "shared", "unknown"],
		attention: ["vendor", "client", "shared", "unknown"],
		askOnHome: true,
		tierOneCount: 1,
	});
	await fx.db.query(`begin; set local engine.job = 'old_system';
		insert into role (slug, label) values ('vendor', 'Vendor'), ('client', 'Client') on conflict do nothing;
		insert into how_found (slug, label) values ('inbound', 'Inbound') on conflict do nothing;
		insert into party (kind, name, how_found) values
			('company', 'Example Vendor', null), ('person', 'Example Contact', null), ('company', 'Example Client', 'inbound');
		insert into party_role (party_id, role, relationship_level)
		select id, case name when 'Example Vendor' then 'vendor' else 'client' end,
			case when name = 'Example Vendor' then 2 end
		from party where name in ('Example Vendor', 'Example Client');
		insert into party_email (party_id, address, label)
		select id, lower(replace(name, 'Example ', '')) || '@example.test', 'work'
		from party where name in ('Example Vendor', 'Example Contact', 'Example Client')
		union all select id, 'shared@example.test', 'work' from party where name in ('Example Vendor', 'Example Contact');
		commit;`);
	assert.deepEqual(await snapshot(), {
		reviews: ["shared", "unknown"],
		attention: ["shared", "unknown"],
		askOnHome: false,
		tierOneCount: 0,
	});
	assert.equal(
		(await fx.db.query("select from proposal where status = 'pending'"))
			.rowCount,
		candidates.length,
	);
	assert.equal(
		(
			await fx.db.query(
				"select from partner_ask where id = $1 and resolved_at is null",
				[ask],
			)
		).rowCount,
		1,
	);
});

test("an opted-out routine sweep is consumed and stays silent after opt-in", async (t) => {
	const fx = await setup(t);
	await fx.saveSchedule(["08:00", "12:30", "16:30"], { pushToDevice: false });
	await fx.addProposal("2026-12-02T13:55:00Z");
	const tick = new Date("2026-12-02T14:00:00Z");
	const pushes: AttentionSweepPush[] = [];
	const env = {
		DATABASE_WRITER: { connectionString: fx.writerUrl },
		ATTENTION_SWEEP_PUSH: {
			deliver: async (push: AttentionSweepPush) => {
				pushes.push(push);
			},
		},
	};
	await runMorningDigest(env, tick);
	assert.deepEqual(pushes, []);
	assert.deepEqual(
		(
			await fx.db.query(
				"select user_id, window_at from attention_sweep_delivery",
			)
		).rows,
		[{ user_id: fx.owner, window_at: tick }],
	);
	await fx.saveSchedule(["08:00"]);
	await runMorningDigest(env, new Date("2026-12-02T14:01:00Z"));
	assert.deepEqual(pushes, []);
	assert.equal((await fx.readAt("2026-12-02T14:01:00Z")).length, 1);
});

test("structured reply interrupts respect quiet hours, opt-in and resolution and reserve by revision", async (t) => {
	const fx = await setup(t);
	const [blocked, failed, resolved, optedOut] = Array.from({ length: 4 }, () =>
		randomUUID(),
	);
	const quiet = "2026-12-02T05:59:00Z";
	const due = "2026-12-02T06:00:00Z";
	assert.ok(blocked && failed && resolved && optedOut);
	const addReply = async (
		id: string,
		owner: string,
		outcome: "pending" | "failed",
	) => {
		const email = randomUUID();
		await fx.db.query(`begin; set local engine.job = 'mail_capture';
			insert into activity (id, kind, happened_at) values ('${email}', 'email', '${quiet}');
			insert into email (activity_id, message_id, sender, subject, body)
			values ('${email}', '${email}@example.test', 'sender@example.test', 'Example mail', 'Example body');
			insert into email_mailbox (activity_id, user_id) values ('${email}', '${owner}');
			insert into activity_about (activity_id, party_id) values ('${email}', '${owner}');
			insert into reply_draft (id, email_activity_id, owner_user_id, created_at, proposed_by_job, subject, body, evidence)
			values ('${id}', '${email}', '${owner}', '${quiet}', 'mail_capture', 'Example reply', 'Example body', 'Example evidence');
			set local engine.job = ''; set local engine.user_id = '${owner}';
			update reply_draft set status = 'approved', to_address = 'sender@example.test', cc_address = 'copy@example.test' where id = '${id}';
			insert into reply_draft_release (draft_id, approved_revision, mailbox_user_id, manifest, manifest_sha256,
				ready_at, review_required_at, outcome, attempt_id, failure_reason, failed_at)
			values ('${id}', 2, '${owner}', jsonb_build_object('draft_id', '${id}', 'approved_revision', 2,
				'mailbox_user_id', '${owner}', 'source_activity_id', '${email}', 'subject', 'Example reply',
				'body', 'Example body', 'to', 'sender@example.test', 'cc', 'copy@example.test', 'attachments', '[]'::jsonb),
				repeat('a', 64), '${quiet}',
				${outcome === "pending" ? `'${quiet}', 'pending', null, null, null` : `null, 'failed', gen_random_uuid(), 'Example failure', '${quiet}'`});
			commit;`);
	};
	await addReply(blocked, fx.owner, "pending");
	await addReply(failed, fx.owner, "failed");
	await addReply(resolved, fx.owner, "pending");
	await addReply(optedOut, fx.other, "pending");
	await fx.db.query(`begin; set local engine.job = 'old_system';
		insert into user_preference (user_id, time_zone, push_to_device, quiet_from, quiet_until)
		values ('${fx.owner}', 'UTC', true, '22:00', '06:00'), ('${fx.other}', 'UTC', false, null, null);
		commit;`);
	const pushes: string[] = [];
	const env = {
		DATABASE_WRITER: { connectionString: fx.writerUrl },
		ATTENTION_SWEEP_PUSH: {
			deliver: async () => {},
			deliverInterrupt: async ({
				event_key,
				kind,
			}: {
				event_key: string;
				kind: string;
			}) => {
				assert.equal(kind, "reply_draft");
				pushes.push(event_key);
			},
		},
	};
	await runMorningDigest(env, new Date(quiet));
	assert.deepEqual(pushes, []);
	await fx.db.query(`begin; set local engine.user_id = '${fx.owner}';
		update reply_draft set body = 'Example reviewed reply' where id = '${resolved}';
		insert into reply_draft_release (draft_id, approved_revision, mailbox_user_id, manifest, manifest_sha256, ready_at)
		select draft_id, 3, mailbox_user_id, manifest || '{"approved_revision": 3, "body": "Example reviewed reply"}'::jsonb,
			repeat('b', 64), '${due}' from reply_draft_release where draft_id = '${resolved}' and approved_revision = 2;
		commit;`);
	await runMorningDigest(env, new Date(due));
	await runMorningDigest(env, new Date("2026-12-02T06:01:00Z"));
	assert.deepEqual(pushes.sort(), [`${blocked}:2`, `${failed}:2`].sort());
	assert.deepEqual(
		(
			await fx.db.query(
				`select source_id, source_revision from attention_interrupt_delivery
		where source_id = $1`,
				[optedOut],
			)
		).rows,
		[{ source_id: optedOut, source_revision: 2 }],
	);
});
