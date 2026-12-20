import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import type { WriterEnv } from "../save.ts";
import type { SessionEnv } from "../session.ts";
import { copyTest } from "../test-copy.ts";
import { blockedBy } from "../test-lock.ts";
import { partnerApi } from "../worker.ts";
import { runReviewClose } from "./review-close.ts";

const { db, setup, cleanup, connectionString } = copyTest();
before(setup);
after(cleanup);

test("the close sweep records one no-response and pauses a draft still missing its approval", async () => {
	await db.query(`
		set engine.job = 'intake';
		insert into party (kind, name) values ('company', 'Example Brokerage');
		insert into social_account (owner_party_id, platform, handle)
			select id, 'facebook', handle from party cross join unnest(array['example-one', 'example-two', 'example-three']) handle
			where name = 'Example Brokerage';
		insert into post (social_account_id, platform, format, scheduled_at, status, approval_reasons, external_publisher)
			select id, 'facebook', 'text', now() + mins * interval '1 minute', state, reasons, 'blotato'
			from social_account cross join (values
				(30, 'drafted', array['quality_warning'], 'example-one'),
				(45, 'scheduled', '{}'::text[], 'example-two'),
				(120, 'scheduled', '{}'::text[], 'example-three')
			) as cases(mins, state, reasons, target) where handle = target;
		insert into post_text (post_id, version, body) select id, 1, 'Check the lease.' from post;
		insert into post_quality_check (post_id, text_version, check_kind, provider, attempt, result, word_count)
			select p.id, 1, kind, 'example', 1,
				case when kind = 'ai_writing_detector' then 'not_scored_short' else 'passed' end,
				case when kind = 'ai_writing_detector' then 3 end
			from post p cross join unnest(array['writing_lint', 'compliance_firewall', 'ai_writing_detector']) kind;
	`);
	const env = { DATABASE_WRITER: { connectionString } };
	const at = new Date("2027-01-17T12:00Z");
	await Promise.all([runReviewClose(env, at), runReviewClose(env, at)]);
	const { rows } = await db.query<{
		id: string;
		status: string;
		reason: string | null;
		paused: boolean;
		paused_at: string | null;
		changed_at: string;
		post_changed_by_job: string | null;
		outcome: string | null;
		changed_by_job: string | null;
	}>(`
		select p.id, p.status, p.reason, p.paused_at is not null as paused,
			to_jsonb(p.paused_at)#>>'{}' as paused_at, to_jsonb(p.changed_at)#>>'{}' as changed_at,
			p.changed_by_job as post_changed_by_job, r.outcome, r.changed_by_job
		from post p
		left join post_review r on r.post_id = p.id order by p.scheduled_at, p.id
	`);
	assert.deepEqual(
		rows.map(
			({
				status,
				reason,
				paused,
				post_changed_by_job,
				outcome,
				changed_by_job,
			}) => ({
				status,
				reason,
				paused,
				post_changed_by_job,
				outcome,
				changed_by_job,
			}),
		),
		[
			{
				status: "drafted",
				reason: null,
				paused: true,
				post_changed_by_job: "review_close",
				outcome: null,
				changed_by_job: null,
			},
			{
				status: "scheduled",
				reason: null,
				paused: false,
				post_changed_by_job: "intake",
				outcome: "no_response",
				changed_by_job: "review_close",
			},
			{
				status: "scheduled",
				reason: null,
				paused: false,
				post_changed_by_job: "intake",
				outcome: null,
				changed_by_job: null,
			},
		],
	);
	const pausedPost = rows[0];
	assert.ok(pausedPost?.paused_at);

	await runReviewClose(env, at);
	const {
		rows: [afterSecondSweep],
	} = await db.query<{
		paused_at: string | null;
		changed_at: string;
		updates: string;
	}>(
		`select to_jsonb(p.paused_at)#>>'{}' as paused_at, to_jsonb(p.changed_at)#>>'{}' as changed_at,
			(select count(*)::text from change c where c.table_name = 'post' and c.action = 'update' and c.record = jsonb_build_object('id', p.id)) as updates
		from post p where p.id = $1`,
		[pausedPost.id],
	);
	assert.deepEqual(afterSecondSweep, {
		paused_at: pausedPost.paused_at,
		changed_at: pausedPost.changed_at,
		updates: "1",
	});
});

test("the close sweep spares a draft whose redraw request commits while the sweep waits on its lock", async () => {
	const userId = randomUUID();
	const docId = randomUUID();
	const postId = randomUUID();
	await db.query("set engine.job = 'intake'");
	await db.query(
		"insert into party (id, kind, name) values ($1, 'person', 'Example Partner')",
		[userId],
	);
	await db.query(
		"insert into app_user (id, slug, is_account_partner) values ($1, 'example_race', true)",
		[userId],
	);
	const {
		rows: [account],
	} = await db.query<{ id: string }>(
		"insert into social_account (owner_party_id, platform, handle) values ($1, 'instagram', 'example-race-handle') returning id",
		[userId],
	);
	assert.ok(account);
	await db.query(
		"insert into document (id, name, content_type, r2_key) values ($1, 'slide.jpg', 'image/jpeg', $2)",
		[docId, docId],
	);
	await db.query(
		`insert into post (id, social_account_id, platform, format, scheduled_at, status, approval_reasons, external_publisher)
		values ($1, $2, 'instagram', 'photo', now() + interval '20 minutes', 'drafted', array['quality_warning'], 'blotato')`,
		[postId, account.id],
	);
	await db.query(
		"insert into post_text (post_id, version, body) values ($1, 1, 'Check the lease.')",
		[postId],
	);
	await db.query(
		"insert into post_media (post_id, format, position, document_id, content_type) values ($1, 'photo', 1, $2, 'image/jpeg')",
		[postId, docId],
	);

	const env = { DATABASE_WRITER: { connectionString } };
	const at = new Date("2027-01-17T12:00Z");
	await db.query("begin");
	try {
		await db.query(
			"select set_config('engine.job', '', true), set_config('engine.user_id', $1, true)",
			[userId],
		);
		await db.query("select from post where id = $1 for update", [postId]);
		const sweep = runReviewClose(env, at);
		const waiter = await blockedBy(db, sweep);
		assert.ok(waiter, "review-close should wait on the locked draft");
		await db.query(
			`insert into post_visual_revision (post_id, position, document_id, note, requested_by_user_id)
			values ($1, 1, $2, 'Swap the chart', $3)`,
			[postId, docId, userId],
		);
		await db.query("commit");
		await sweep;
	} catch (error) {
		await db.query("rollback").catch(() => undefined);
		throw error;
	}

	const {
		rows: [row],
	} = await db.query<{
		status: string;
		reason: string | null;
		paused_at: string | null;
	}>("select status, reason, paused_at from post where id = $1", [postId]);
	assert.deepEqual(row, { status: "drafted", reason: null, paused_at: null });
});

test("a partner can reschedule, unpause, and approve a draft paused by the close sweep", async () => {
	const userId = randomUUID();
	const postId = randomUUID();
	await db.query("set engine.job = 'intake'");
	await db.query(
		"insert into party (id, kind, name) values ($1, 'person', 'Example Recover Partner')",
		[userId],
	);
	await db.query(
		"insert into app_user (id, slug, is_account_partner) values ($1, 'example_recover', true)",
		[userId],
	);
	const {
		rows: [account],
	} = await db.query<{ id: string }>(
		"insert into social_account (owner_party_id, platform, handle) values ($1, 'linkedin', 'example-recover-handle') returning id",
		[userId],
	);
	assert.ok(account);
	await db.query(
		`insert into post (id, social_account_id, platform, format, scheduled_at, status, approval_reasons, external_publisher)
		values ($1, $2, 'linkedin', 'text', now() + interval '25 minutes', 'drafted', array['quality_warning'], 'blotato')`,
		[postId, account.id],
	);
	await db.query(
		"insert into post_text (post_id, version, body) values ($1, 1, 'Check the lease.')",
		[postId],
	);

	const env = { DATABASE_WRITER: { connectionString } };
	await runReviewClose(env, new Date("2027-01-17T12:00Z"));
	const {
		rows: [paused],
	} = await db.query<{
		status: string;
		reason: string | null;
		paused: boolean;
	}>(
		"select status, reason, paused_at is not null as paused from post where id = $1",
		[postId],
	);
	assert.deepEqual(paused, { status: "drafted", reason: null, paused: true });

	const app = new Hono<WriterEnv & SessionEnv>();
	app.use("*", async (c, next) => {
		c.set("partner", {
			slug: "example_recover",
			display: "Example Recover Partner",
		});
		await next();
	});
	app.route("/", partnerApi);

	const review = async (
		action: "schedule" | "pause" | "approval",
		fields: Record<string, string | number | boolean>,
	) =>
		app.request(
			`/api/engine/marketing/posts/${postId}/${action}`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ idempotency_key: randomUUID(), ...fields }),
			},
			env,
		);

	const later = new Date(Date.now() + 2 * 86_400_000).toISOString();
	const rescheduled = await review("schedule", { scheduled_at: later });
	assert.equal(rescheduled.status, 200, await rescheduled.clone().text());
	const resumed = await review("pause", { paused: false });
	assert.equal(resumed.status, 200, await resumed.clone().text());
	const approved = await review("approval", { text_version: 1 });
	assert.equal(approved.status, 200, await approved.clone().text());

	const {
		rows: [recovered],
	} = await db.query<{
		status: string;
		reason: string | null;
		paused_at: string | null;
	}>("select status, reason, paused_at from post where id = $1", [postId]);
	assert.deepEqual(recovered, {
		status: "scheduled",
		reason: null,
		paused_at: null,
	});
});
