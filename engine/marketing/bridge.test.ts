import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { copyTest } from "../test-copy.ts";
import { runPublisher } from "./bridge.ts";

const { db, setup, cleanup, connectionString } = copyTest();
before(setup);
after(cleanup);

const bindings = {
	DATABASE_WRITER: { connectionString },
	BLOTATO_API_KEY: "example-key",
	R2_ACCOUNT_ID: "example-tenant",
	R2_ACCESS_KEY_ID: "example-access-key",
	R2_SECRET_ACCESS_KEY: "example-signing-secret",
	POST_MEDIA_BUCKET: "example-media",
};
const mediaId = randomUUID();

async function post(handle: string, format: "text" | "document" = "text") {
	const id = randomUUID();
	const person = randomUUID();
	await db.query(`
		set engine.job = 'intake';
		insert into party (id, kind, name) values ('${person}', 'person', '${handle}');
		insert into app_user (id, slug) values ('${person}', '${handle}');
		insert into social_account (owner_party_id, platform, handle) values ('${person}', 'linkedin', '${handle}');
		insert into post (id, social_account_id, platform, format, scheduled_at, external_publisher)
		select '${id}', id, 'linkedin', '${format}', now() + interval '3 hours', 'blotato'
		from social_account where owner_party_id = '${person}';
		insert into post_text (post_id, version, body) values ('${id}', 1, 'Inspect the lease.');
		${
			format === "document"
				? `
			insert into document (id, name, content_type, r2_key)
			values ('${mediaId}', 'Example document', 'application/pdf', 'example.pdf');
			insert into post_media (post_id, format, position, document_id, content_type)
			values ('${id}', 'document', 1, '${mediaId}', 'application/pdf');
		`
				: ""
		}
		insert into post_quality_check (post_id, text_version, check_kind, provider, attempt, result, word_count)
		select '${id}', 1, kind, 'example', 1,
			case when kind = 'ai_writing_detector' then 'not_scored_short' else 'passed' end,
			case when kind = 'ai_writing_detector' then 3 end
		from unnest(array['writing_lint', 'compliance_firewall', 'ai_writing_detector', 'visual_layout', 'visual_critic']) kind;
	`);
	const {
		rows: [saved],
	} = await db.query("select scheduled_at from post where id = $1", [id]);
	assert.ok(saved.scheduled_at instanceof Date);
	return { id, person, handle, time: saved.scheduled_at.getTime() };
}

test("the bridge schedules ordered media, replaces an edited submission, and confirms delivery after fifteen minutes", async () => {
	const item = await post("partner_a", "document");
	const scheduledTime = new Date(item.time).toISOString();
	const mediaUrl = "https://example.com/approved-document.pdf";
	const routes: string[] = [];
	const fetcher: typeof fetch = async (input, init) => {
		assert.ok(input instanceof URL);
		assert.equal(input.origin, "https://backend.blotato.com");
		assert.equal(
			new Headers(init?.headers).get("blotato-api-key"),
			"example-key",
		);
		routes.push(`${init?.method ?? "GET"} ${input.pathname}`);
		switch (input.pathname) {
			case "/v2/users/me/accounts":
				return Response.json({
					items: [{ id: "account-1", username: "partner_a" }],
				});
			case "/v2/media": {
				const { url } = JSON.parse(String(init?.body));
				const signed = new URL(url);
				assert.match(signed.pathname, new RegExp(mediaId));
				assert.ok(signed.searchParams.has("X-Amz-Signature"));
				return Response.json({ url: mediaUrl });
			}
			case "/v2/posts": {
				assert.equal(init?.method, "POST");
				assert.deepEqual(JSON.parse(String(init?.body)), {
					scheduledTime,
					post: {
						accountId: "account-1",
						content: {
							platform: "linkedin",
							text: "Inspect the lease.",
							mediaUrls: [mediaUrl],
						},
						target: { targetType: "linkedin" },
					},
				});
				return Response.json(
					{ postSubmissionId: "submit-1", scheduledTime },
					{ status: 201 },
				);
			}
			case "/v2/schedules":
				return Response.json({
					items: [
						{
							id: "schedule-1",
							scheduledAt: scheduledTime,
							draft: {
								accountId: "account-1",
								content: {
									platform: "linkedin",
									text: "Inspect the lease.",
									mediaUrls: [mediaUrl],
								},
								target: {},
							},
						},
					],
				});
			case "/v2/schedules/schedule-1":
				assert.equal(init?.method, "PATCH");
				assert.equal(
					JSON.parse(String(init?.body)).patch.draft.content.text,
					"Read the renewal clause.",
				);
				return new Response(null, { status: 204 });
			case "/v2/posts/submit-1":
				return Response.json({
					status: "published",
					publicUrl:
						"https://www.linkedin.com/feed/update/urn:li:activity:123/",
					published_at: new Date(item.time + 2_000).toISOString(),
				});
		}
		throw new Error(`Unexpected Blotato request ${input.pathname}`);
	};

	const before = new Date(item.time - 120 * 60_000);
	await Promise.all([
		runPublisher(bindings, before, fetcher),
		runPublisher(bindings, before, fetcher),
	]);
	assert.equal(routes.filter((route) => route === "POST /v2/posts").length, 1);
	await db.query(`
		reset engine.job;
		set engine.user_id = '${item.person}';
		insert into post_text (post_id, version, body) values ('${item.id}', 2, 'Read the renewal clause.');
	`);
	await runPublisher(bindings, before, fetcher);
	assert.equal(
		routes.filter((route) => route === "PATCH /v2/schedules/schedule-1").length,
		1,
	);
	await runPublisher(bindings, new Date(item.time + 15 * 60_000), fetcher);
	assert.equal(
		routes.filter((route) => route === "GET /v2/posts/submit-1").length,
		0,
	);
	await runPublisher(bindings, new Date(item.time + 16 * 60_000), fetcher);
	const { rows } = await db.query(
		"select status, platform_post_id, published_at, changed_by_job from post where id = $1",
		[item.id],
	);
	assert.deepEqual(rows, [
		{
			status: "published",
			platform_post_id: "urn:li:activity:123",
			published_at: new Date(item.time + 2_000),
			changed_by_job: "publisher",
		},
	]);
	const handoffs = await db.query(
		"select action, text_version from post_handoff where post_id = $1 order by text_version, action",
		[item.id],
	);
	assert.deepEqual(handoffs.rows, [
		{ action: "submit", text_version: 1 },
		{ action: "submit", text_version: 2 },
	]);
});

test("the bridge retries scheduler errors and records cancellation, missing handoffs, and delivery outcomes", async () => {
	const cancelled = await post("example-cancelled");
	const missing = await post("example-missing");
	const stale = await post("example-stale");
	const rejected = await post("example-rejected");
	const pending = await post("example-pending");
	const fallback = await post("example-fallback");
	const initial = [cancelled, stale, rejected, pending, fallback];
	for (const item of initial)
		await db.query(
			"insert into post_handoff (post_id, action, text_version, external_id) values ($1, 'submit', 1, $2)",
			[
				item.id,
				item === cancelled || item === stale
					? JSON.stringify({
							submissionId: `${item.handle}-submit`,
							scheduleId: item.handle,
						})
					: item.handle,
			],
		);
	await db.query(`
		set engine.job = 'intake';
		update post set status = 'cancelled', reason = 'Replace this post' where id = '${cancelled.id}';
		reset engine.job;
		set engine.user_id = '${stale.person}';
		insert into post_text (post_id, version, body) values ('${stale.id}', 2, 'Check the dates.');
	`);
	const requests: string[] = [];
	let firstDelete = true;
	let firstPoll = true;
	const fetcher: typeof fetch = async (input, init) => {
		assert.ok(input instanceof URL);
		requests.push(`${init?.method ?? "GET"} ${input.pathname}`);
		if (input.pathname === "/v2/schedules/example-cancelled" && firstDelete) {
			firstDelete = false;
			return new Response(null, { status: 503 });
		}
		if (init?.method === "DELETE") return new Response(null, { status: 204 });
		switch (input.pathname) {
			case "/v2/posts/example-rejected":
				if (firstPoll) {
					firstPoll = false;
					return new Response(null, { status: 503 });
				}
				return Response.json({
					status: "failed",
					errorMessage: "Example scheduler rejection",
				});
			case "/v2/posts/example-pending":
				return Response.json({ status: "in-progress" });
			case "/v2/posts/example-fallback":
				return Response.json({
					status: "published",
					postSubmissionId: "example-fallback",
				});
		}
		throw new Error(`Unexpected Blotato request ${input.pathname}`);
	};
	const at =
		Math.max(...[missing, ...initial].map(({ time }) => time)) - 60 * 60_000;
	await runPublisher(bindings, new Date(at), fetcher);
	await runPublisher(bindings, new Date(at + 60_000), fetcher);
	const expected = await db.query(`
		select a.handle, p.status, p.reason from post p join social_account a on a.id = p.social_account_id
		where a.handle in ('example-cancelled', 'example-missing', 'example-stale') order by a.handle
	`);
	assert.deepEqual(expected.rows, [
		{
			handle: "example-cancelled",
			status: "cancelled",
			reason: "Replace this post",
		},
		{
			handle: "example-missing",
			status: "cancelled",
			reason: "handoff_missing",
		},
		{ handle: "example-stale", status: "cancelled", reason: "handoff_missing" },
	]);
	assert.equal(
		requests.filter(
			(route) => route === "DELETE /v2/schedules/example-cancelled",
		).length,
		2,
	);
	assert.equal(
		requests.filter((route) => route === "DELETE /v2/schedules/example-stale")
			.length,
		1,
	);
	const late = new Date(at + 180 * 60_000);
	await runPublisher(bindings, late, fetcher);
	const fallbackRow = await db.query(
		"select platform_post_id from post where id = $1",
		[fallback.id],
	);
	assert.deepEqual(fallbackRow.rows, [
		{ platform_post_id: "example-fallback" },
	]);
	assert.equal(
		(await db.query("select status from post where id = $1", [rejected.id]))
			.rows[0].status,
		"scheduled",
	);
	await runPublisher(bindings, late, fetcher);
	const { rows } = await db.query(`
		select a.handle, p.status, p.reason, p.published_at from post p join social_account a on a.id = p.social_account_id
		where a.handle in ('example-rejected', 'example-pending', 'example-fallback') order by a.handle
	`);
	assert.deepEqual(rows, [
		{
			handle: "example-fallback",
			status: "published",
			reason: null,
			published_at: late,
		},
		{
			handle: "example-pending",
			status: "failed",
			reason: "delivery_unconfirmed",
			published_at: null,
		},
		{
			handle: "example-rejected",
			status: "failed",
			reason: "Example scheduler rejection",
			published_at: null,
		},
	]);
});

test("an accepted post survives a failed schedule lookup and can still be cancelled", async () => {
	const item = await post("example-accepted");
	const scheduledAt = new Date(item.time).toISOString();
	const draft = {
		accountId: "example-account",
		content: {
			platform: "linkedin",
			text: "Inspect the lease.",
			mediaUrls: [],
		},
		target: {},
	};
	const mutations: string[] = [];
	let lookups = 0;
	const fetcher: typeof fetch = async (input, init) => {
		assert.ok(input instanceof URL);
		switch (input.pathname) {
			case "/v2/users/me/accounts":
				return Response.json({
					items: [{ id: draft.accountId, username: item.handle }],
				});
			case "/v2/posts":
				assert.equal(init?.method, "POST");
				mutations.push("submit");
				return Response.json({ postSubmissionId: "example-submit" });
			case "/v2/schedules":
				lookups += 1;
				if (lookups === 1) return new Response(null, { status: 503 });
				return Response.json({
					items: [{ id: "example-schedule", scheduledAt, draft }],
				});
			case "/v2/schedules/example-schedule":
				assert.equal(init?.method, "DELETE");
				mutations.push("cancel");
				return new Response(null, { status: 204 });
		}
		throw new Error(`Unexpected Blotato request ${input.pathname}`);
	};

	const at = item.time - 120 * 60_000;
	await runPublisher(bindings, new Date(at), fetcher);
	await db.query(`
		reset engine.job;
		set engine.user_id = '${item.person}';
		insert into post_text (post_id, version, body) values ('${item.id}', 2, 'Check the dates.');
	`);
	await runPublisher(bindings, new Date(at + 60_000), fetcher);
	assert.equal(lookups, 1);
	assert.deepEqual(mutations, ["submit"]);
	const handoffs = () =>
		db.query(
			"select action, text_version, external_id from post_handoff where post_id = $1 order by action desc",
			[item.id],
		);
	assert.deepEqual((await handoffs()).rows, [
		{ action: "submit", text_version: 1, external_id: "example-submit" },
	]);

	await db.query(
		"update post set status = 'cancelled', reason = 'Example cancellation' where id = $1",
		[item.id],
	);
	await runPublisher(bindings, new Date(at + 120_000), fetcher);
	assert.deepEqual(mutations, ["submit", "cancel"]);
	assert.deepEqual(
		(await handoffs()).rows.map(({ action, text_version }) => ({
			action,
			text_version,
		})),
		[
			{ action: "submit", text_version: 1 },
			{ action: "cancel", text_version: 1 },
		],
	);
});

test("the bridge uses each partner's workspace for scheduling and delivery", async (t) => {
	const first = await post("workspace-a");
	const second = await post("workspace-b");
	const fallback = await post("workspace-c");
	const posts = [first, second, fallback];
	const ownersByKey = new Map([
		["fixture-a", first.handle],
		["fixture-b", second.handle],
		["fixture-default", fallback.handle],
	]);
	const requests: string[] = [];
	const fetcher: typeof fetch = async (input, init) => {
		assert.ok(input instanceof URL);
		const key = new Headers(init?.headers).get("blotato-api-key");
		const owner = key && ownersByKey.get(key);
		assert.ok(owner);
		requests.push(`${owner} ${input.pathname}`);
		if (input.pathname.endsWith("/accounts"))
			return Response.json({ items: [{ id: owner, username: owner }] });
		if (input.pathname === "/v2/posts") {
			assert.equal(JSON.parse(String(init?.body)).post.accountId, owner);
			return Response.json({ postSubmissionId: owner });
		}
		assert.equal(input.pathname, `/v2/posts/${owner}`);
		return Response.json({ status: "published", platform_post_id: owner });
	};
	const before = new Date(first.time - 120 * 60_000);
	const warning = t.mock.method(console, "warn", () => {});
	await runPublisher({ ...bindings, BLOTATO_API_KEYS: "{" }, before, fetcher);
	assert.equal(requests.length, 0);
	assert.equal(
		warning.mock.calls.filter(
			({ arguments: [, details] }) =>
				details.error === "blotato_key_unavailable",
		).length,
		posts.length,
	);
	const env = {
		...bindings,
		BLOTATO_API_KEYS: JSON.stringify({
			[first.handle]: "fixture-a",
			[second.handle]: "fixture-b",
			default: "fixture-default",
		}),
	};
	await runPublisher(env, before, fetcher);
	await runPublisher(env, new Date(fallback.time + 16 * 60_000), fetcher);
	for (const { id, handle } of posts) {
		assert.ok(requests.includes(`${handle} /v2/users/me/accounts`));
		assert.ok(requests.includes(`${handle} /v2/posts/${handle}`));
		assert.deepEqual(
			(
				await db.query(
					"select status, platform_post_id from post where id = $1",
					[id],
				)
			).rows,
			[{ status: "published", platform_post_id: handle }],
		);
	}
});

test("the bridge resolves personal LinkedIn destinations by saved account ID or by handle when the ID is null", async (t) => {
	const matched = await post("example-id-match");
	const missing = await post("example-id-missing");
	const duplicate = await post("example-id-duplicate");
	const fallback = await post("example-handle-match");
	for (const [person, accountId] of [
		[matched.person, " account-linkedin-1 "],
		[missing.person, "account-linkedin-missing"],
		[duplicate.person, "account-linkedin-duplicate"],
	])
		await db.query(
			"update social_account set platform_account_id = $1 where owner_party_id = $2",
			[accountId, person],
		);
	const submitted: string[] = [];
	const fetcher: typeof fetch = async (input, init) => {
		assert.ok(input instanceof URL);
		switch (input.pathname) {
			case "/v2/users/me/accounts":
				return Response.json({
					items: [
						{ id: "account-linkedin-1", username: "" },
						{ id: "account-linkedin-other", username: missing.handle },
						{ id: "account-linkedin-duplicate", username: duplicate.handle },
						{ id: "account-linkedin-duplicate", username: "" },
						{
							id: "account-linkedin-fallback",
							username: fallback.handle.toUpperCase(),
						},
					],
				});
			case "/v2/posts": {
				assert.equal(init?.method, "POST");
				const { accountId } = JSON.parse(String(init?.body)).post;
				submitted.push(accountId);
				return Response.json({ postSubmissionId: `submit-${accountId}` });
			}
		}
		throw new Error(`Unexpected Blotato request ${input.pathname}`);
	};
	const warning = t.mock.method(console, "warn", () => {});
	const at = Math.min(
		matched.time,
		missing.time,
		duplicate.time,
		fallback.time,
	);
	await runPublisher(bindings, new Date(at - 120 * 60_000), fetcher);
	assert.deepEqual(submitted.sort(), [
		"account-linkedin-1",
		"account-linkedin-fallback",
	]);
	assert.deepEqual(
		warning.mock.calls
			.map(({ arguments: [, details] }) => details)
			.sort((a, b) => a.post_id.localeCompare(b.post_id)),
		[missing.id, duplicate.id]
			.sort((a, b) => a.localeCompare(b))
			.map((id) => ({ post_id: id, error: "blotato_destination_unresolved" })),
	);
	const { rows } = await db.query(
		"select post_id, external_id from post_handoff where post_id = any($1::uuid[]) and action = 'submit' order by external_id",
		[[matched.id, missing.id, duplicate.id, fallback.id]],
	);
	assert.deepEqual(rows, [
		{ post_id: matched.id, external_id: "submit-account-linkedin-1" },
		{ post_id: fallback.id, external_id: "submit-account-linkedin-fallback" },
	]);
});

test("the bridge submits Instagram posts by handle when the account has a saved Meta ID", async (t) => {
	const fixture = copyTest();
	t.after(fixture.cleanup);
	await fixture.setup();
	const postId = randomUUID();
	const personId = randomUUID();
	const photoId = randomUUID();
	await fixture.db.query(`
		set engine.job = 'intake';
		insert into party (id, kind, name) values ('${personId}', 'person', 'Example Partner');
		insert into app_user (id, slug) values ('${personId}', 'partner_ig');
		insert into social_account (owner_party_id, platform, handle, platform_account_id)
		values ('${personId}', 'instagram', 'Partner_IG', 'meta-ig-200');
		insert into post (id, social_account_id, platform, format, scheduled_at, external_publisher)
		select '${postId}', id, 'instagram', 'photo', '2026-06-02T14:00Z', 'blotato'
		from social_account where owner_party_id = '${personId}';
		insert into post_text (post_id, version, body) values ('${postId}', 1, 'Inspect the lease.');
		insert into document (id, name, content_type, r2_key)
		values ('${photoId}', 'Example photo', 'image/jpeg', 'example.jpg');
		insert into post_media (post_id, format, position, document_id, content_type)
		values ('${postId}', 'photo', 1, '${photoId}', 'image/jpeg');
		insert into post_quality_check (post_id, text_version, check_kind, provider, attempt, result, word_count)
		select '${postId}', 1, kind, 'example', 1,
			case when kind = 'ai_writing_detector' then 'not_scored_short' else 'passed' end,
			case when kind = 'ai_writing_detector' then 3 end
		from unnest(array['writing_lint', 'compliance_firewall', 'ai_writing_detector', 'visual_layout', 'visual_critic']) kind;
	`);
	const fetcher: typeof fetch = async (input, init) => {
		assert.ok(input instanceof URL);
		switch (input.pathname) {
			case "/v2/users/me/accounts":
				assert.equal(input.searchParams.get("platform"), "instagram");
				return Response.json({
					items: [{ id: "blotato-ig-1", username: "partner_ig" }],
				});
			case "/v2/media":
				return Response.json({ url: "https://example.com/example.jpg" });
			case "/v2/posts":
				assert.equal(init?.method, "POST");
				assert.equal(
					JSON.parse(String(init.body)).post.accountId,
					"blotato-ig-1",
				);
				return Response.json({ postSubmissionId: "submit-ig-1" });
		}
		throw new Error(`Unexpected Blotato request ${input.pathname}`);
	};
	await runPublisher(
		{
			...bindings,
			DATABASE_WRITER: { connectionString: fixture.connectionString },
		},
		new Date("2026-06-02T12:00Z"),
		fetcher,
	);
	const { rows } = await fixture.db.query(
		"select external_id from post_handoff where post_id = $1 and action = 'submit'",
		[postId],
	);
	assert.deepEqual(rows, [{ external_id: "submit-ig-1" }]);
});
