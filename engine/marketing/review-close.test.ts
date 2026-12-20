import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import type { WriterEnv } from "../save.ts";
import type { SessionEnv } from "../session.ts";
import { copyTest } from "../test-copy.ts";
import { blockedBy } from "../test-lock.ts";
import { partnerApi } from "../worker.ts";
import { runDirectPublisher } from "./direct-publisher.ts";
import { runReviewClose } from "./review-close.ts";
import { saveToken } from "./social-token.ts";

const { db, setup, cleanup, connectionString } = copyTest();
before(setup);
after(cleanup);

function publisherEnv() {
	const values = new Map<string, string>();
	return {
		DATABASE_WRITER: { connectionString },
		SOCIAL_TOKENS: {
			get: (async (key: string) =>
				values.get(key) ?? null) as KVNamespace["get"],
			put: async (key: string, value: string) => {
				values.set(key, value);
			},
			delete: async (key: string) => {
				values.delete(key);
			},
		},
		SOCIAL_TOKEN_KEY: Buffer.alloc(32, 7).toString("base64"),
	};
}

function reviewApp(slug: string, display: string) {
	const app = new Hono<WriterEnv & SessionEnv>();
	app.use("*", async (c, next) => {
		c.set("partner", { slug, display });
		await next();
	});
	app.route("/", partnerApi);
	return app;
}

test("the close sweep promotes an unapproved unheld draft to scheduled and records one no-response", async () => {
	await db.query(`
		set engine.job = 'intake';
		insert into party (kind, name) values ('company', 'Example Brokerage');
		insert into social_account (owner_party_id, platform, handle)
			select id, 'facebook', handle from party cross join unnest(array['example-one', 'example-two', 'example-three', 'example-four']) handle
			where name = 'Example Brokerage';
		insert into post (social_account_id, platform, format, scheduled_at, status, approval_reasons, rotation_override_note, external_publisher)
			select id, 'facebook', 'text', now() + mins * interval '1 minute', state, reasons, note, 'blotato'
			from social_account cross join (values
				(25, 'drafted', array['quality_warning'], null, 'example-four'),
				(30, 'drafted', array['rotation_override'], 'Example fixture', 'example-one'),
				(45, 'scheduled', '{}'::text[], null, 'example-two'),
				(120, 'scheduled', '{}'::text[], null, 'example-three')
			) as cases(mins, state, reasons, note, target) where handle = target;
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
		changed_at: string;
		post_changed_by_job: string | null;
		outcome: string | null;
		changed_by_job: string | null;
	}>(`
		select p.id, p.status, p.reason, p.paused_at is not null as paused,
			to_jsonb(p.changed_at)#>>'{}' as changed_at,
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
				paused: false,
				post_changed_by_job: "intake",
				outcome: null,
				changed_by_job: null,
			},
			{
				status: "scheduled",
				reason: null,
				paused: false,
				post_changed_by_job: "review_close",
				outcome: "no_response",
				changed_by_job: "review_close",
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
	const promotedPost = rows[1];
	assert.ok(promotedPost);

	await runReviewClose(env, at);
	const {
		rows: [afterSecondSweep],
	} = await db.query<{
		status: string;
		paused_at: string | null;
		changed_at: string;
		updates: string;
	}>(
		`select p.status, to_jsonb(p.paused_at)#>>'{}' as paused_at, to_jsonb(p.changed_at)#>>'{}' as changed_at,
			(select count(*)::text from change c where c.table_name = 'post' and c.action = 'update' and c.record = jsonb_build_object('id', p.id)) as updates
		from post p where p.id = $1`,
		[promotedPost.id],
	);
	assert.deepEqual(afterSecondSweep, {
		status: "scheduled",
		paused_at: null,
		changed_at: promotedPost.changed_at,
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
		`insert into post (id, social_account_id, platform, format, scheduled_at, status, approval_reasons, rotation_override_note, external_publisher)
		values ($1, $2, 'instagram', 'photo', now() + interval '20 minutes', 'drafted', array['rotation_override'], 'Example fixture', 'blotato')`,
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

test("an unapproved unobjected post publishes at its scheduled time while objected, paused, and guarded posts do not", async () => {
	const userId = randomUUID();
	const accountId = randomUUID();
	const xAccountId = randomUUID();
	const docId = randomUUID();
	await db.query("set engine.job = 'intake'");
	await db.query(
		"insert into party (id, kind, name) values ($1, 'person', 'Example Publish Partner')",
		[userId],
	);
	await db.query(
		"insert into app_user (id, slug, is_account_partner) values ($1, 'example_publish', true)",
		[userId],
	);
	await db.query(
		`insert into social_account (id, owner_party_id, platform, handle, engine_publishes_from) values
			($1, $3, 'linkedin', 'example-publish-li', now() - interval '1 day'),
			($2, $3, 'x', 'example-publish-x', now() - interval '1 day')`,
		[accountId, xAccountId, userId],
	);
	await db.query(
		"insert into document (id, name, content_type, r2_key) values ($1, 'slide.jpg', 'image/jpeg', $2)",
		[docId, docId],
	);
	await db.query(
		"insert into brand_term (term) values ('Example Forbidden Brand')",
	);

	const env = publisherEnv();
	await saveToken(env, accountId, {
		provider: "linkedin",
		platform_account_id: "example-member-publish",
		access_token: "example-access",
		refresh_token: null,
		access_expires_at: null,
		refresh_expires_at: null,
		scopes: [],
		long_posts: false,
	});
	await saveToken(env, xAccountId, {
		provider: "x",
		platform_account_id: "1700000000000000099",
		access_token: "example-access",
		refresh_token: null,
		access_expires_at: null,
		refresh_expires_at: null,
		scopes: [],
		long_posts: false,
	});

	const app = reviewApp("example_publish", "Example Publish Partner");
	const review = (
		postId: string,
		action: "pause" | "approval" | "cancellation" | "text" | "visual-revision",
		fields: Record<string, unknown>,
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

	const insertDraft = async ({
		account = accountId,
		platform = "linkedin",
		format = "text",
		minutes = 120,
		body = "Check the renewal deadline.",
		reasons = ["rotation_override"],
	}: {
		account?: string;
		platform?: "linkedin" | "x";
		format?: "text" | "photo";
		minutes?: number;
		body?: string;
		reasons?: string[];
	} = {}) => {
		const postId = randomUUID();
		const note = reasons.includes("rotation_override")
			? "Example fixture"
			: null;
		await db.query("set engine.job = 'intake'");
		await db.query(
			`insert into post (id, social_account_id, platform, format, scheduled_at, status, approval_reasons, rotation_override_note)
			values ($1, $2, $3, $4, now() + $5 * interval '1 minute', 'drafted', $6, $7)`,
			[postId, account, platform, format, minutes, reasons, note],
		);
		await db.query(
			"insert into post_text (post_id, version, body) values ($1, 1, $2)",
			[postId, body],
		);
		if (format === "photo") {
			await db.query(
				"insert into post_media (post_id, format, position, document_id, content_type) values ($1, 'photo', 1, $2, 'image/jpeg')",
				[postId, docId],
			);
		}
		return postId;
	};

	const unapprovedId = await insertDraft({
		minutes: 25,
		body: "Unapproved post goes out.",
	});
	const qualityFlaggedId = await insertDraft({
		minutes: 25,
		body: "Quality flagged post stays drafted.",
		reasons: ["quality_warning", "rotation_override"],
	});
	const aiFlaggedId = await insertDraft({
		minutes: 25,
		body: "AI flagged post stays drafted.",
		reasons: ["ai_detector_warning", "rotation_override"],
	});
	const editedUnapprovedId = await insertDraft({
		minutes: 120,
		body: "Before edit.",
	});
	assert.equal(
		(
			await review(editedUnapprovedId, "text", {
				base_version: 1,
				body: "Edited unapproved post goes out.",
			})
		).status,
		201,
	);
	const approvedId = await insertDraft({
		minutes: 120,
		body: "Approved post behaves as before.",
	});
	assert.equal(
		(await review(approvedId, "approval", { text_version: 1 })).status,
		200,
	);
	const pausedId = await insertDraft({
		minutes: 120,
		body: "Paused post stays held.",
	});
	assert.equal((await review(pausedId, "pause", { paused: true })).status, 200);
	const visualRevisionId = await insertDraft({
		format: "photo",
		minutes: 120,
		body: "Image revision post stays held.",
	});
	assert.equal(
		(
			await review(visualRevisionId, "visual-revision", {
				position: 1,
				note: "Fix the chart title",
			})
		).status,
		200,
	);
	const cancelledId = await insertDraft({
		minutes: 120,
		body: "Cancelled post stays cancelled.",
	});
	assert.equal(
		(
			await review(cancelledId, "cancellation", {
				reason: "Wrong timing",
			})
		).status,
		200,
	);
	const brandViolationId = await insertDraft({
		account: xAccountId,
		platform: "x",
		minutes: 25,
		body: "Example Forbidden Brand should fail at publish.",
	});
	const platformViolationId = await insertDraft({
		account: xAccountId,
		platform: "x",
		minutes: 25,
		body: "Check the lease deadline before touring. ".repeat(10),
	});

	await db.query("set engine.job = 'intake'");
	await db.query(
		"update post set scheduled_at = now() + interval '25 minutes' where id = any($1)",
		[[editedUnapprovedId, approvedId, pausedId, visualRevisionId]],
	);

	const sentTexts: string[] = [];
	let sentCount = 0;
	const fetcher: typeof fetch = async (url, init) => {
		const target = String(url);
		if (target === "https://api.linkedin.com/rest/posts") {
			const payload = JSON.parse(String(init?.body)) as { commentary: string };
			sentTexts.push(payload.commentary);
			sentCount += 1;
			return new Response(null, {
				status: 201,
				headers: { "x-restli-id": `urn:li:share:example-${sentCount}` },
			});
		}
		assert.fail(`Unexpected platform request: ${target}`);
	};

	await runReviewClose(env, new Date("2027-01-17T12:00Z"));
	const atPublish = new Date(Date.now() + 30 * 60_000);
	await runDirectPublisher(env, atPublish, fetcher);

	const allIds = [
		unapprovedId,
		qualityFlaggedId,
		aiFlaggedId,
		editedUnapprovedId,
		approvedId,
		pausedId,
		visualRevisionId,
		cancelledId,
		brandViolationId,
		platformViolationId,
	];
	const { rows } = await db.query<{
		id: string;
		status: string;
		reason: string | null;
		paused: boolean;
		outcomes: string[];
	}>(
		`select p.id, p.status, p.reason, p.paused_at is not null as paused,
			coalesce(array_agg(r.outcome order by r.outcome) filter (where r.outcome is not null), '{}') as outcomes
		from post p
		left join post_review r on r.post_id = p.id
		where p.id = any($1)
		group by p.id`,
		[allIds],
	);
	const byId = new Map(rows.map((row) => [row.id, row]));

	assert.deepEqual(byId.get(unapprovedId), {
		id: unapprovedId,
		status: "published",
		reason: null,
		paused: false,
		outcomes: ["no_response"],
	});
	assert.deepEqual(byId.get(qualityFlaggedId), {
		id: qualityFlaggedId,
		status: "drafted",
		reason: null,
		paused: false,
		outcomes: [],
	});
	assert.deepEqual(byId.get(aiFlaggedId), {
		id: aiFlaggedId,
		status: "drafted",
		reason: null,
		paused: false,
		outcomes: [],
	});
	assert.deepEqual(byId.get(editedUnapprovedId), {
		id: editedUnapprovedId,
		status: "published",
		reason: null,
		paused: false,
		outcomes: ["edited"],
	});
	assert.deepEqual(byId.get(approvedId), {
		id: approvedId,
		status: "published",
		reason: null,
		paused: false,
		outcomes: ["approved", "no_response"],
	});
	assert.deepEqual(byId.get(pausedId), {
		id: pausedId,
		status: "drafted",
		reason: null,
		paused: true,
		outcomes: [],
	});
	assert.deepEqual(byId.get(visualRevisionId), {
		id: visualRevisionId,
		status: "drafted",
		reason: null,
		paused: false,
		outcomes: [],
	});
	assert.deepEqual(byId.get(cancelledId), {
		id: cancelledId,
		status: "cancelled",
		reason: "Wrong timing",
		paused: false,
		outcomes: ["cancelled"],
	});
	assert.deepEqual(byId.get(brandViolationId), {
		id: brandViolationId,
		status: "failed",
		reason: "brand_firewall",
		paused: false,
		outcomes: ["no_response"],
	});
	assert.deepEqual(byId.get(platformViolationId), {
		id: platformViolationId,
		status: "failed",
		reason: "text_too_long",
		paused: false,
		outcomes: ["no_response"],
	});
	assert.deepEqual(sentTexts.sort(), [
		"Approved post behaves as before.",
		"Edited unapproved post goes out.",
		"Unapproved post goes out.",
	]);
});
