import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { copyTest, useFixturePartners } from "../test-copy.ts";
import { nextAction, runDirectPublisher } from "./direct-publisher.ts";
import { saveToken } from "./social-token.ts";

const minute = 60_000;
const due = "2099-01-02T15:00:00.000Z";
const at = (offset = 0) => new Date(Date.parse(due) + offset * minute);
const partner = "00000000-0000-4000-8000-000000000091";
const text = "Inspect the lease.";
const noPlatform: typeof fetch = async () =>
	assert.fail("Unexpected platform request");

test("the publishing decision follows the twelve Gate 1 replay cases", () => {
	const ready = {
		external_publisher: null,
		status: "scheduled",
		scheduled_at: due,
		now: due,
		has_media: true,
		prepared: true,
		media_ready: true,
		signed_in: true,
	};
	const unprepared = { prepared: false, media_ready: false };
	const cases: [string, Partial<Parameters<typeof nextAction>[0]>, string][] = [
		["skip_blotato", { external_publisher: "blotato" }, "skip"],
		["too_early", { ...unprepared, now: at(-61).toISOString() }, "wait"],
		["prepare", { ...unprepared, now: at(-60).toISOString() }, "prepare"],
		[
			"prepare_waits_for_sign_in",
			{ ...unprepared, now: at(-60).toISOString(), signed_in: false },
			"wait",
		],
		["prepared_waiting", { now: at(-30).toISOString() }, "wait"],
		["claim", {}, "claim"],
		[
			"media_processing",
			{ now: at(5).toISOString(), media_ready: false },
			"wait",
		],
		[
			"media_late",
			{ now: at(15).toISOString(), media_ready: false },
			"fail:media_not_ready",
		],
		[
			"no_sign_in",
			{ ...unprepared, has_media: false, signed_in: false },
			"fail:needs_sign_in",
		],
		["sending", { status: "publishing", now: at(10).toISOString() }, "wait"],
		[
			"stuck",
			{ status: "publishing", now: at(30).toISOString() },
			"fail:delivery_unconfirmed",
		],
		["drafted", { ...unprepared, has_media: false, status: "drafted" }, "skip"],
	];
	for (const [step, inputs, expected] of cases)
		assert.equal(nextAction({ ...ready, ...inputs }), expected, step);
});

async function fixture(t: TestContext) {
	const { db, setup, cleanup, connectionString } = copyTest();
	t.after(cleanup);
	await setup();
	await useFixturePartners(db);
	await db.query("set engine.job = 'intake'");
	await db.query(
		"insert into party (id, kind, name) values ($1, 'person', 'Example Partner')",
		[partner],
	);
	await db.query("insert into app_user (id, slug) values ($1, 'partner_a')", [
		partner,
	]);
	const values = new Map<string, string>();
	const reads: string[] = [];
	const getText = async (key: string) => {
		reads.push(key);
		return values.get(key) ?? null;
	};
	const env = {
		DATABASE_WRITER: { connectionString },
		SOCIAL_TOKENS: {
			get: getText as KVNamespace["get"],
			put: async (key: string, value: string) => {
				values.set(key, value);
			},
			delete: async (key: string) => {
				values.delete(key);
			},
		},
		SOCIAL_TOKEN_KEY: Buffer.alloc(32, 8).toString("base64"),
		R2_ACCOUNT_ID: "example-account",
		R2_ACCESS_KEY_ID: "example-access-id",
		R2_SECRET_ACCESS_KEY: "example-secret",
		POST_MEDIA_BUCKET: "example-post-media",
	};
	async function addPost({
		platform = "x",
		blotato = false,
		token = "current",
		finalText = text,
		long_posts = false,
		photoSet = [],
		format = platform === "instagram"
			? "video"
			: photoSet.length
				? "photo_set"
				: "text",
	}: {
		platform?: "x" | "instagram" | "linkedin";
		blotato?: boolean;
		token?: "current" | "missing" | "expired";
		finalText?: string;
		long_posts?: boolean;
		photoSet?: string[];
		format?: "photo" | "photo_set" | "document" | "video" | "text";
	} = {}) {
		const id = randomUUID();
		const account = randomUUID();
		const document = randomUUID();
		const video = format === "video";
		const contentType =
			format === "video"
				? "video/mp4"
				: format === "document"
					? "application/pdf"
					: "image/jpeg";
		const media =
			format === "text" ? [] : format === "photo_set" ? photoSet : [document];
		await db.query("begin");
		try {
			await db.query("select set_config('engine.job', 'intake', true)");
			await db.query(
				`insert into social_account (id, owner_party_id, platform, handle, engine_publishes_from)
				values ($1, $2, $3, $4, $5)`,
				[
					account,
					partner,
					platform,
					`example-${account}`,
					blotato ? null : due,
				],
			);
			await db.query(
				`insert into post (id, social_account_id, platform, format, scheduled_at, external_publisher, approval_reasons)
				values ($1, $2, $3, $4, $5, $6, $7)`,
				[
					id,
					account,
					platform,
					format,
					due,
					blotato ? "blotato" : null,
					video ? ["video"] : [],
				],
			);
			await db.query(
				"insert into post_text (post_id, version, body) values ($1, 1, $2)",
				[id, text],
			);
			if (finalText !== text) {
				await db.query(
					"select set_config('engine.job', '', true), set_config('engine.user_id', $1, true)",
					[partner],
				);
				await db.query(
					"insert into post_text (post_id, version, body) values ($1, 2, $2)",
					[id, finalText],
				);
				await db.query(
					"select set_config('engine.job', 'intake', true), set_config('engine.user_id', '', true)",
				);
			}
			for (const [position, file] of media.entries()) {
				await db.query(
					"insert into document (id, name, r2_key, content_type) values ($1, 'Example file', $1::uuid::text, $2)",
					[file, contentType],
				);
				await db.query(
					"insert into post_media (post_id, format, position, document_id, content_type) values ($1, $2, $3, $4, $5)",
					[id, format, position + 1, file, contentType],
				);
			}
			if (video) {
				await db.query(
					"select set_config('engine.job', '', true), set_config('engine.user_id', $1, true)",
					[partner],
				);
				await db.query(
					"insert into post_review (post_id, outcome, text_version) values ($1, 'approved', $2)",
					[id, finalText === text ? 1 : 2],
				);
			} else {
				await db.query(
					`insert into post_quality_check (post_id, text_version, check_kind, provider, attempt, result, word_count)
					select $1, 1, kind, 'example', 1,
						case when kind = 'ai_writing_detector' then 'not_scored_short' else 'passed' end,
						case when kind = 'ai_writing_detector' then 3 end
					from unnest(array['writing_lint', 'compliance_firewall', 'ai_writing_detector', 'visual_layout', 'visual_critic']) kind`,
					[id],
				);
			}
			await db.query("commit");
		} catch (error) {
			await db.query("rollback");
			throw error;
		}
		if (token !== "missing")
			await saveToken(env, account, {
				provider: platform === "instagram" ? "meta" : platform,
				platform_account_id:
					platform === "instagram"
						? "17800000000000001"
						: platform === "x"
							? "1700000000000000001"
							: "example-member",
				access_token: "example-access",
				refresh_token: null,
				access_expires_at: token === "expired" ? "2000-01-01T00:00:00Z" : null,
				refresh_expires_at: null,
				scopes: [],
				long_posts,
			});
		return { id, account, document };
	}
	const saved = async (id: string) => {
		const {
			rows: [row],
		} = await db.query(
			"select status, reason, platform_post_id, published_at from post where id = $1",
			[id],
		);
		return row;
	};
	return { db, env, reads, addPost, saved };
}

test("the due direct post is claimed before send and overlapping runs ignore Blotato", async (t) => {
	const { env, reads, addPost, saved } = await fixture(t);
	const direct = await addPost();
	const blotato = await addPost({ blotato: true, token: "missing" });
	const started = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();
	let sends = 0;
	const fetcher: typeof fetch = async (url, init) => {
		sends++;
		assert.equal(String(url), "https://api.x.com/2/tweets");
		assert.equal(init?.body, JSON.stringify({ text }));
		assert.equal((await saved(direct.id)).status, "publishing");
		started.resolve();
		if (sends === 1) await finish.promise;
		return Response.json({ data: { id: "example-first-post" } });
	};
	await runDirectPublisher(env, at(-1), noPlatform);
	assert.equal((await saved(direct.id)).status, "scheduled");
	const first = Promise.all([
		runDirectPublisher(env, at(), fetcher),
		runDirectPublisher(env, at(), fetcher),
	]);
	try {
		await Promise.race([started.promise, first]);
		assert.equal(sends, 1);
		await runDirectPublisher(env, at(), fetcher);
	} finally {
		finish.resolve();
		await first;
	}
	assert.equal(sends, 1);
	assert.equal(reads.includes(`social_token:${blotato.account}`), false);
	assert.equal((await saved(blotato.id)).status, "scheduled");
	assert.deepEqual(await saved(direct.id), {
		status: "published",
		reason: null,
		platform_post_id: "example-first-post",
		published_at: at(),
	});
});

for (const outcome of ["FINISHED", "IN_PROGRESS", "ERROR"] as const) {
	test(`an Instagram Reel with ${outcome} readiness uses one prepare handoff`, async (t) => {
		const { db, env, addPost, saved } = await fixture(t);
		const caption = "One last look at the practice.";
		const post = await addPost({ platform: "instagram", finalText: caption });
		let status = "IN_PROGRESS";
		let prepares = 0;
		let publishes = 0;
		const fetcher: typeof fetch = async (input, init) => {
			const url = new URL(String(input));
			assert.equal(url.hostname, "graph.facebook.com");
			if (url.pathname.endsWith("/media")) {
				prepares++;
				const body = JSON.parse(String(init?.body));
				assert.equal(body.caption, caption);
				assert.equal(body.media_type, "REELS");
				assert.equal(
					new URL(body.video_url).pathname,
					`/example-post-media/${post.document}`,
				);
				return Response.json({ id: "example-container" });
			}
			if (url.pathname.endsWith("/media_publish")) {
				publishes++;
				assert.equal(status, "FINISHED");
				assert.equal(
					init?.body,
					JSON.stringify({ creation_id: "example-container" }),
				);
				return Response.json({ id: "example-reel" });
			}
			assert.equal(url.pathname, "/v25.0/example-container");
			assert.equal(url.searchParams.get("fields"), "status_code");
			return Response.json({ status_code: status });
		};
		await runDirectPublisher(env, at(-61), noPlatform);
		await Promise.all([
			runDirectPublisher(env, at(-60), fetcher),
			runDirectPublisher(env, at(-60), fetcher),
		]);
		const { rows } = await db.query(
			"select action, text_version, external_id::jsonb from post_handoff where post_id = $1",
			[post.id],
		);
		assert.deepEqual(rows, [
			{
				action: "prepare",
				text_version: 2,
				external_id: { ids: ["example-container"] },
			},
		]);
		assert.equal(prepares, 1);
		await runDirectPublisher(env, at(), fetcher);
		await runDirectPublisher(env, at(14), fetcher);
		assert.equal((await saved(post.id)).status, "scheduled");
		assert.equal(publishes, 0);
		status = outcome;
		await runDirectPublisher(env, at(15), fetcher);
		await runDirectPublisher(env, at(30), fetcher);
		const row = await saved(post.id);
		if (outcome === "FINISHED") {
			assert.equal(publishes, 1);
			assert.equal(row.status, "published");
			assert.equal(row.platform_post_id, "example-reel");
		} else {
			assert.equal(publishes, 0);
			assert.equal(row.status, "failed");
			assert.equal(
				row.reason,
				outcome === "ERROR" ? "media_refused" : "media_not_ready",
			);
		}
	});
}

test("photo uploads read R2 in position order and hand off all media IDs once", async (t) => {
	const { env, addPost, saved } = await fixture(t);
	const first = randomUUID();
	const second = randomUUID();
	const { id } = await addPost({ photoSet: [first, second] });
	const operations: string[] = [];
	const getPhoto = async (key: string) => {
		assert.ok(key === first || key === second);
		operations.push(key === first ? "read first" : "read second");
		const content = key === first ? "first" : "second";
		const response = new Response(content);
		assert.ok(response.body);
		return {
			body: response.body,
			size: content.length,
			arrayBuffer: () => response.arrayBuffer(),
		};
	};
	const withMedia = {
		...env,
		POST_MEDIA: {
			get: getPhoto,
			head: async () => assert.fail("Unexpected R2 metadata read"),
		},
	};
	const fetcher: typeof fetch = async (url, init) => {
		const body = JSON.parse(String(init?.body));
		if (String(url).endsWith("/media/upload")) {
			const photo = Buffer.from(body.media, "base64").toString("utf8");
			operations.push(`upload ${photo}`);
			return Response.json({ data: { id: `example-${photo}-media` } });
		}
		assert.deepEqual(body, {
			text,
			media: { media_ids: ["example-first-media", "example-second-media"] },
		});
		operations.push("publish");
		return Response.json({ data: { id: "example-photo-set" } });
	};
	await runDirectPublisher(withMedia, at(-60), fetcher);
	await runDirectPublisher(withMedia, at(), fetcher);
	assert.deepEqual(operations, [
		"read first",
		"upload first",
		"read second",
		"upload second",
		"publish",
	]);
	assert.equal((await saved(id)).platform_post_id, "example-photo-set");
});

for (const format of ["photo", "document", "video"] as const) {
	test(`LinkedIn ${format} preparation streams R2 bytes with an exact length`, async (t) => {
		Object.assign(globalThis, {
			FixedLengthStream: class extends TransformStream {
				constructor(_length: number) {
					super();
				}
			},
		});
		t.after(() => Reflect.deleteProperty(globalThis, "FixedLengthStream"));
		const { db, env, addPost } = await fixture(t);
		const { document, id } = await addPost({ platform: "linkedin", format });
		const video = format === "video";
		const content = "abcde";
		const uploadUrl = "https://www.linkedin.com/dms-uploads";
		const parts = [
			{ offset: 0, length: 2 },
			{ offset: 2, length: 3 },
		];
		const heads: string[] = [];
		const reads: unknown[] = [];
		const uploads: unknown[] = [];
		const buffered: string[] = [];
		const mediaId = "example-linkedin-media";
		const bucket = {
			async head(key: string) {
				heads.push(key);
				return { size: content.length };
			},
			async get(
				key: string,
				options?: { range: { offset: number; length: number } },
			) {
				reads.push([key, options]);
				const range = options?.range;
				const chunk = range
					? content.slice(range.offset, range.offset + range.length)
					: content;
				const { body } = new Response(chunk);
				assert.ok(body);
				return {
					body,
					size: content.length,
					arrayBuffer: async () => {
						buffered.push(key);
						return new Response(chunk).arrayBuffer();
					},
				};
			},
		};
		const fetcher: typeof fetch = async (url, init) => {
			if (String(url).endsWith("initializeUpload")) {
				return Response.json({
					value: video
						? {
								video: mediaId,
								uploadToken: "example-session",
								uploadInstructions: parts.map(({ offset, length }, index) => ({
									firstByte: offset,
									lastByte: offset + length - 1,
									uploadUrl: `${uploadUrl}/${index}`,
								})),
							}
						: {
								[format === "document" ? "document" : "image"]: mediaId,
								uploadUrl,
							},
				});
			}
			if (init?.method === "PUT") {
				uploads.push([
					init.body instanceof ReadableStream,
					new Headers(init.headers).get("content-length"),
					await new Response(init.body).text(),
				]);
			}
			return new Response(null, { headers: { etag: '"example-part"' } });
		};
		await runDirectPublisher({ ...env, POST_MEDIA: bucket }, at(-60), fetcher);
		assert.deepEqual(
			reads,
			video
				? parts.map((range) => [document, { range }])
				: [[document, undefined]],
		);
		assert.deepEqual(buffered, []);
		assert.deepEqual(heads, video ? [document] : []);
		assert.deepEqual(
			uploads,
			video
				? [
						[true, "2", "ab"],
						[true, "3", "cde"],
					]
				: [[true, "5", content]],
		);
		const { rows } = await db.query(
			"select external_id::jsonb from post_handoff where post_id = $1 and action = 'prepare'",
			[id],
		);
		assert.deepEqual(rows, [{ external_id: { ids: [mediaId] } }]);
	});
}

test("a transient prepare failure can be retried, and a definite refusal fails the post", async (t) => {
	const { db, env, addPost, saved } = await fixture(t);
	const { id } = await addPost({ platform: "instagram" });
	const statuses = [503, 403];
	const attempts: string[] = [];
	const fetcher: typeof fetch = async (url) => {
		attempts.push(new URL(String(url)).pathname);
		return new Response(null, { status: statuses.shift() ?? 500 });
	};
	await runDirectPublisher(env, at(-60), fetcher);
	assert.equal((await saved(id)).status, "scheduled");
	await runDirectPublisher(env, at(-59), fetcher);
	assert.deepEqual(await saved(id), {
		status: "failed",
		reason: "media_refused",
		platform_post_id: null,
		published_at: null,
	});
	await runDirectPublisher(env, at(), fetcher);
	assert.deepEqual(attempts, Array(2).fill("/v25.0/17800000000000001/media"));
	const handoffs = await db.query(
		"select action from post_handoff where post_id = $1",
		[id],
	);
	assert.equal(handoffs.rowCount, 0);
});

test("due posts recheck sign-in, brand terms and the token's text limit", async (t) => {
	const { db, env, addPost, saved } = await fixture(t);
	await db.query("insert into brand_term (term) values ('Example Brokerage')");
	const missing = await addPost({ token: "missing" });
	const expired = await addPost({ token: "expired" });
	const branded = await addPost({
		finalText: "Ask Example Brokerage about the lease.",
	});
	const long = await addPost({ finalText: "a".repeat(281) });
	const premium = await addPost({
		finalText: "b".repeat(281),
		long_posts: true,
	});
	let sends = 0;
	await runDirectPublisher(env, at(), async (_, init) => {
		sends++;
		assert.equal(init?.body, JSON.stringify({ text: "b".repeat(281) }));
		return Response.json({ data: { id: "example-long-post" } });
	});
	assert.equal(sends, 1);
	for (const [post, reason] of [
		[missing, "needs_sign_in"],
		[expired, "needs_sign_in"],
		[branded, "brand_firewall"],
		[long, "text_too_long"],
	] as const) {
		const row = await saved(post.id);
		assert.equal(row.status, "failed");
		assert.equal(row.reason, reason);
	}
	assert.equal((await saved(premium.id)).status, "published");
});

for (const outcome of [403, 503, "timeout", "network"] as const) {
	test(`an X send facing ${outcome} is attempted once`, async (t) => {
		const { env, addPost, saved } = await fixture(t);
		const { id } = await addPost();
		let sends = 0;
		const fetcher: typeof fetch = async () => {
			sends++;
			if (outcome === "timeout")
				throw new DOMException("Example deadline", "TimeoutError");
			if (outcome === "network") throw new TypeError("Example network failure");
			return new Response("Example provider response", { status: outcome });
		};
		await runDirectPublisher(env, at(), fetcher);
		assert.equal(sends, 1);
		await runDirectPublisher(env, at(29), fetcher);
		const row = await saved(id);
		assert.equal(row.status, outcome === 403 ? "failed" : "publishing");
		assert.equal(row.reason, outcome === 403 ? "x_refused_403" : null);
		await runDirectPublisher(env, at(30), fetcher);
		assert.equal(sends, 1);
		assert.deepEqual(await saved(id), {
			status: "failed",
			reason: outcome === 403 ? "x_refused_403" : "delivery_unconfirmed",
			platform_post_id: null,
			published_at: null,
		});
	});
}

test("a minute processes multiple pages of posts with the same scheduled time", async (t) => {
	const { db, env, addPost } = await fixture(t);
	const ids: string[] = [];
	for (let i = 0; i < 101; i++) {
		const { id } = await addPost({ token: "missing" });
		ids.push(id);
	}
	await runDirectPublisher(env, at(), noPlatform);
	const { rows } = await db.query<{ id: string }>(
		"select id from post where id = any($1) and status = 'failed' and reason = 'needs_sign_in' order by id",
		[ids],
	);
	assert.deepEqual(
		rows.map(({ id }) => id),
		ids.sort(),
	);
});

test("the publisher has no work without a database writer", async (t) => {
	const fetcher = t.mock.fn(noPlatform);
	await runDirectPublisher({}, at(), fetcher);
	assert.equal(fetcher.mock.callCount(), 0);
});

test("an in-flight X token refresh leaves a due post scheduled for the next run", async (t) => {
	const { env, addPost, saved } = await fixture(t);
	t.mock.timers.enable({ apis: ["Date"], now: at() });
	const { id, account } = await addPost({ token: "missing" });
	const xEnv = {
		...env,
		X_CLIENT_ID: "example-x-client",
		X_CLIENT_SECRET: "example-x-secret",
	};
	await saveToken(xEnv, account, {
		provider: "x",
		access_token: "example-x-access",
		refresh_token: "example-x-refresh",
		access_expires_at: at(4).toISOString(),
		refresh_expires_at: null,
		scopes: ["tweet.read", "tweet.write", "users.read", "offline.access"],
		platform_account_id: "1700000000000000001",
		long_posts: false,
	});
	let fetchStarted: (() => void) | undefined;
	let releaseFetch: (() => void) | undefined;
	const inFlight = new Promise<void>((resolve) => {
		fetchStarted = resolve;
	});
	t.mock.method(globalThis, "fetch", async () => {
		const gate = new Promise<void>((resolve) => {
			releaseFetch = resolve;
		});
		fetchStarted?.();
		await gate;
		return Response.json({
			token_type: "bearer",
			access_token: "example-x-access-rotated",
			refresh_token: "example-x-refresh-rotated",
			expires_in: 7200,
			scope: "tweet.read tweet.write users.read offline.access",
		});
	});
	const send: typeof fetch = async () =>
		Response.json({ data: { id: "1900000000000000009" } }, { status: 201 });

	const first = runDirectPublisher(xEnv, at(), send);
	await inFlight;
	await runDirectPublisher(xEnv, at(), noPlatform);
	assert.equal((await saved(id)).status, "scheduled");
	releaseFetch?.();
	await first;
	assert.equal((await saved(id)).status, "published");
});
