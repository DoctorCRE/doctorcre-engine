import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { URL } from "node:url";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import pg from "pg";
import { z } from "zod";
import {
	asAdmin,
	dropTestDatabase,
	testDatabaseName,
} from "../scripts/test-database.ts";
import { intake } from "./post-intake.ts";
import app from "./worker.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const USER = id(1);
const LINKEDIN = id(2);
const INSTAGRAM = id(3);
const FACEBOOK = id(4);
// An email attachment, which intake never checked.
const UNTYPED = id(5);
// Monday 12/21 at midnight in Central time.
const ENGINE_FROM = "2026-12-21T06:00:00+00:00";
const WEEK = "2026-12-28";

// The Workers runtime's stream that holds a body to its length.
Object.assign(globalThis, {
	FixedLengthStream: class extends TransformStream {
		constructor(_length: number) {
			super();
		}
	},
});

const url = process.env.TEST_DATABASE_URL;
if (!url)
	throw new Error("Run npm run check to restore the test database first");
const name = testDatabaseName();
const target = new URL(url);
target.pathname = `/${name}`;

before(async () => {
	const template = process.env.TEST_COPY_SNAPSHOT;
	await asAdmin(
		`create database "${name}" template "${template ?? "template0"}"${template ? " strategy file_copy" : ""}`,
		`alter database "${name}" set jit = off;
		alter database "${name}" set synchronous_commit = off`,
	);
	const owner = new pg.Client({ connectionString: target.href });
	await owner.connect();
	const schema = template
		? ""
		: `create schema next; ${await readFile(new URL("../schema/next.sql", import.meta.url), "utf8")}`;
	await owner.query(`${schema}
		set search_path = next;
		select set_config('engine.user_id', '${USER}', false);
		insert into party (id, kind, name) values ('${USER}', 'person', 'Jordan Example');
		insert into app_user (id, slug) values ('${USER}', 'user-${USER}');
		insert into social_account (id, platform, owner_party_id, handle, engine_publishes_from) values
			('${LINKEDIN}', 'linkedin', '${USER}', 'jordan-example', '${ENGINE_FROM}'),
			('${INSTAGRAM}', 'instagram', '${USER}', 'jordan.example', '${ENGINE_FROM}'),
			('${FACEBOOK}', 'facebook', '${USER}', 'jordan-example-page', null);
		insert into document (id, name, r2_key) values ('${UNTYPED}', 'Example attachment.pdf', 'example/attachment.pdf');`);
	await owner.end();
	target.searchParams.set("options", "-c search_path=next -c role=engine");
});

after(async () => {
	await dropTestDatabase(name);
});

const stored = new Map<
	string,
	{
		size: number;
		httpMetadata: { contentType: string };
		customMetadata?: Record<string, string>;
	}
>();
const env = () => ({
	NEXT_DATABASE: { connectionString: target.href },
	POST_MEDIA: {
		async put(
			key: string,
			file: ReadableStream<Uint8Array>,
			options: {
				httpMetadata: { contentType: string };
				customMetadata?: Record<string, string>;
			},
		) {
			const bytes = await new Response(file).arrayBuffer();
			if (stored.has(key)) return null;
			stored.set(key, { size: bytes.byteLength, ...options });
			return {};
		},
		async head(key: string) {
			return stored.get(key) ?? null;
		},
		async delete(key: string) {
			stored.delete(key);
		},
	},
});

const jpeg = new Uint8Array(1000);
jpeg.set([0xff, 0xd8, 0xff, 0xe0, 0, 16]);
jpeg.set([0xff, 0xc0, 0, 17, 8, 0x05, 0x46, 0x04, 0x38, 3], 20);

const upload = (
	file: Uint8Array,
	length = file.length,
	query = "?name=x",
	bindings: object = env(),
	key?: string,
) =>
	intake.request(
		`/media${query}`,
		{
			method: "POST",
			body: file,
			headers: {
				"content-length": String(length),
				...(key === undefined ? {} : { "idempotency-key": key }),
			},
		},
		bindings,
	);
const uploaded = async () =>
	((await (await upload(jpeg)).json()) as { document_id: string }).document_id;

const create = (post: Record<string, unknown>) =>
	intake.request(
		"/posts",
		{ method: "POST", body: JSON.stringify(post) },
		env(),
	);
const checks = (media: string[]) => [
	{
		check_kind: "writing_lint",
		provider: "example",
		attempt: 1,
		result: "passed",
	},
	{
		check_kind: "compliance_firewall",
		provider: "example",
		attempt: 1,
		result: "passed",
	},
	{
		check_kind: "ai_writing_detector",
		provider: "example",
		attempt: 1,
		result: "not_scored_short",
		word_count: 5,
	},
	...(media.length
		? [
				{
					check_kind: "visual_layout",
					provider: "example",
					attempt: 1,
					result: "passed",
				},
				{
					check_kind: "visual_critic",
					provider: "example",
					attempt: 1,
					result: "passed",
				},
			]
		: []),
];
const photoPost = (n: number, media: string[], fields = {}) => ({
	id: id(n),
	social_account_id: LINKEDIN,
	format: "photo",
	scheduled_at: "2026-12-29T15:00:00Z",
	text: "Five example lease questions",
	media,
	quality_checks: checks(media),
	...fields,
});
const read = (path: string) => intake.request(path, {}, env());
const refusal = async (answer: Response) => [
	answer.status,
	((await answer.json()) as { error: string }).error,
];

const documents = async () => {
	const db = new pg.Client({ connectionString: target.href });
	await db.connect();
	const { rows } = await db.query(
		"select id, name, r2_key, content_type from document order by name, id",
	);
	await db.end();
	return rows;
};

test("a file is stored under a new document id and recorded with its type", async () => {
	const answer = await upload(jpeg, jpeg.length, "?name=Example%20card.jpg");
	assert.equal(answer.status, 201);
	const { document_id, content_type } = (await answer.json()) as {
		document_id: string;
		content_type: string;
	};
	assert.equal(content_type, "image/jpeg");
	assert.equal(stored.get(document_id)?.httpMetadata.contentType, "image/jpeg");
	const rows = await documents();
	assert.deepEqual(
		rows.filter((row) => row.id === document_id),
		[
			{
				id: document_id,
				name: "Example card.jpg",
				r2_key: document_id,
				content_type: "image/jpeg",
			},
		],
	);
});

test("media replay returns one document, including concurrent delivery", async () => {
	const name = "?name=Replay.jpg";
	const key = id(600);
	const files = stored.size;
	const uploadOnce = () => upload(jpeg, jpeg.length, name, env(), key);
	const replies = await Promise.all([uploadOnce(), uploadOnce()]);
	const expected = { document_id: key, content_type: "image/jpeg" };
	for (const reply of [...replies, await uploadOnce()]) {
		assert.equal(reply.status, 201);
		assert.deepEqual(await reply.json(), expected);
	}
	assert.equal(stored.size, files + 1);
	assert.equal((await documents()).filter((row) => row.id === key).length, 1);
	assert.equal(
		(await upload(jpeg, jpeg.length, "?name=Different.jpg", env(), key)).status,
		409,
	);
});

test("a media replay finishes recording an already stored file after a database failure", async (t) => {
	t.mock.method(console, "error", () => {});
	const key = id(601);
	const name = "?name=Recover.jpg";
	const readOnly = new URL(target.href);
	readOnly.searchParams.set(
		"options",
		`${readOnly.searchParams.get("options")} -c default_transaction_read_only=on`,
	);
	const failed = await upload(
		jpeg,
		jpeg.length,
		name,
		{
			...env(),
			NEXT_DATABASE: { connectionString: readOnly.href },
		},
		key,
	);
	assert.equal(failed.status, 500);
	assert.equal(stored.get(key)?.httpMetadata.contentType, "image/jpeg");
	const replay = await upload(jpeg, jpeg.length, name, env(), key);
	assert.equal(replay.status, 201);
	assert.deepEqual(await replay.json(), {
		document_id: key,
		content_type: "image/jpeg",
	});
	assert.equal((await documents()).filter((row) => row.id === key).length, 1);
});

test("media rejects repeated names and malformed replay keys", async () => {
	assert.equal((await upload(jpeg, jpeg.length, "?name=x&name=y")).status, 400);
	assert.equal(
		(await upload(jpeg, jpeg.length, "?name=x", env(), "not-a-key")).status,
		400,
	);
});

test("intake returns a 400 for malformed JSON", async () => {
	const response = await intake.request(
		"/posts",
		{ method: "POST", body: "[" },
		env(),
	);
	assert.deepEqual(await refusal(response), [400, "invalid_post"]);
});

test("a post goes in with its text and picture, and reads back alone and in its week", async () => {
	const upload1 = await upload(jpeg);
	assert.equal(upload1.status, 201);
	const { document_id, content_type } = (await upload1.json()) as {
		document_id: string;
		content_type: string;
	};
	assert.equal(content_type, "image/jpeg");
	assert.equal(stored.get(document_id)?.httpMetadata.contentType, "image/jpeg");
	const expected = {
		id: id(10),
		social_account_id: LINKEDIN,
		platform: "linkedin",
		format: "photo",
		scheduled_at: "2026-12-29T15:00:00+00:00",
		status: "scheduled",
		reason: null,
		platform_post_id: null,
		approval_mode: "auto_window",
		approval_reasons: [],
		external_publisher: null,
		idea_id: null,
		published_at: null,
		text: { version: 1, body: "Five example lease questions" },
		media: [{ position: 1, document_id, content_type: "image/jpeg" }],
	};
	const created = await create(photoPost(10, [document_id]));
	assert.equal(created.status, 201);
	assert.deepEqual(await created.json(), expected);
	assert.deepEqual(await (await read(`/posts/${id(10)}`)).json(), expected);
	const user = new pg.Client({ connectionString: target.href });
	await user.connect();
	const { rows: authors } = await user.query(
		`select changed_by_job, changed_by_user_id, changed_for_user_id from post where id = $1
		union select changed_by_job, changed_by_user_id, changed_for_user_id from post_text where post_id = $1
		union select changed_by_job, changed_by_user_id, changed_for_user_id from post_media where post_id = $1
		union select changed_by_job, changed_by_user_id, changed_for_user_id from document where id = $2
		order by changed_by_job, changed_by_user_id, changed_for_user_id`,
		[id(10), document_id],
	);
	assert.deepEqual(authors, [
		{
			changed_by_job: "intake",
			changed_by_user_id: null,
			changed_for_user_id: null,
		},
	]);
	await user.query("select set_config('engine.user_id', $1, false)", [USER]);
	await user.query(
		"insert into post_text (post_id, version, body) values ($1, 2, 'Six example lease questions')",
		[id(10)],
	);
	await user.end();
	assert.deepEqual(await (await read(`/posts/${id(10)}`)).json(), {
		...expected,
		text: { version: 2, body: "Six example lease questions" },
	});

	// Central time's Sunday night and the next Monday fall outside the week.
	for (const [n, scheduled_at] of [
		[11, "2026-12-28T05:59:00Z"],
		[12, "2026-12-28T06:00:00Z"],
		[13, "2027-01-04T05:59:00Z"],
		[14, "2027-01-04T06:00:00Z"],
	] as const)
		await create({ ...photoPost(n, []), format: "text", scheduled_at });
	const week = (await (await read(`/posts?week=${WEEK}`)).json()) as {
		posts: { id: string }[];
	};
	assert.deepEqual(
		week.posts.map((post) => post.id),
		[id(12), id(10), id(13)],
	);
	assert.deepEqual(await refusal(await read(`/posts/${id(99)}`)), [
		404,
		"not_found",
	]);
	// 2027-02-29 does not exist; JavaScript alone would read it as Monday 3/1.
	for (const day of ["2026-12-29", "2027-02-29"])
		assert.deepEqual(await refusal(await read(`/posts?week=${day}`)), [
			400,
			"invalid_week",
		]);
});

test("a week across a clock change runs from midnight to midnight in Central time", async () => {
	// Clocks go forward on Sunday 3/14, so the week ends at 05:00 UTC, not 06:00.
	for (const [n, scheduled_at] of [
		[50, "2027-03-08T05:59:00Z"],
		[51, "2027-03-08T06:00:00Z"],
		[52, "2027-03-15T04:59:00Z"],
		[53, "2027-03-15T05:00:00Z"],
	] as const) {
		const post = { ...photoPost(n, []), format: "text", scheduled_at };
		assert.equal((await create(post)).status, 201);
	}
	const week = (await (await read("/posts?week=2027-03-08")).json()) as {
		posts: { id: string }[];
	};
	assert.deepEqual(
		week.posts.map((post) => post.id),
		[id(51), id(52)],
	);
});

test("a post timed before its account's engine_publishes_from is refused, and nothing is kept", async () => {
	for (const [n, fields] of [
		[20, { scheduled_at: "2026-12-21T05:59:00Z" }],
		[21, { social_account_id: FACEBOOK }],
	] as const) {
		const post = photoPost(n, [await uploaded()], fields);
		assert.deepEqual(await refusal(await create(post)), [
			422,
			"before_engine_publishes_from",
		]);
		assert.equal((await read(`/posts/${id(n)}`)).status, 404);
	}
	const ready = await create(
		photoPost(22, [await uploaded()], { scheduled_at: ENGINE_FROM }),
	);
	assert.equal(ready.status, 201);
});

test("a post whose format or files do not fit is refused, and nothing is kept", async () => {
	const photo = await uploaded();
	for (const [n, fields, refused] of [
		[30, { format: "video" }, [422, "media_type_does_not_fit_format"]],
		[31, { media: [photo, photo] }, [422, "media_do_not_fit_format"]],
		[
			32,
			{ social_account_id: INSTAGRAM, format: "text", media: [] },
			[422, "format_not_offered"],
		],
		[33, { media: [id(99)] }, [422, "unknown_document"]],
		[34, { social_account_id: id(99) }, [422, "unknown_account"]],
		[35, { text: " " }, [422, "blank_text"]],
		[36, { media: [] }, [400, "invalid_post"]],
		[37, { format: "text" }, [400, "invalid_post"]],
		[38, { scheduled_at: "2026-12-29T15:00:00" }, [400, "invalid_post"]],
		[39, { alt_text: "Example" }, [400, "invalid_post"]],
		[41, { scheduled_at: "2027-02-30T15:00:00Z" }, [400, "invalid_post"]],
		[42, { media: [UNTYPED] }, [422, "unknown_document"]],
	] as const) {
		const post = photoPost(n, [photo], fields);
		assert.deepEqual(await refusal(await create(post)), refused);
		assert.equal((await read(`/posts/${id(n)}`)).status, 404);
	}
	const fittingPhoto = photoPost(40, [photo], {
		scheduled_at: "2027-01-11T15:00:00Z",
	});
	assert.equal((await create(fittingPhoto)).status, 201);
	assert.deepEqual(await refusal(await create(fittingPhoto)), [
		409,
		"post_exists",
	]);
});

test("a file of the wrong type or size, or one the database cannot record, is refused, and nothing is stored", async () => {
	const [files, rows] = [stored.size, (await documents()).length];
	for (const [answer, refused] of [
		[
			upload(new TextEncoder().encode("an example caption")),
			[422, "unsupported_file"],
		],
		[upload(jpeg, 8_000_001), [422, "too_large"]],
		[upload(jpeg, 0), [411, "length_required"]],
		[upload(jpeg, jpeg.length, ""), [400, "name_required"]],
		[
			upload(jpeg, jpeg.length, "?name=x", { POST_MEDIA: env().POST_MEDIA }),
			[503, "database_unavailable"],
		],
	] as const)
		assert.deepEqual(await refusal(await answer), refused);
	assert.equal(stored.size, files);
	assert.equal((await documents()).length, rows);
});

test("a file whose row cannot be written is removed again", async () => {
	const files = stored.size;
	const readOnly = new URL(target.href);
	readOnly.searchParams.set(
		"options",
		`${readOnly.searchParams.get("options")} -c default_transaction_read_only=on`,
	);
	const answer = await upload(jpeg, jpeg.length, "?name=x", {
		...env(),
		NEXT_DATABASE: { connectionString: readOnly.href },
	});
	assert.equal(answer.status, 500);
	assert.equal(stored.size, files);
});

test("intake reports a cleanup failure without logging storage details", async (t) => {
	const warnings = t.mock.method(console, "warn", () => {});
	t.mock.method(console, "error", () => {});
	const readOnly = new URL(target.href);
	readOnly.searchParams.set(
		"options",
		`${readOnly.searchParams.get("options")} -c default_transaction_read_only=on`,
	);
	const bucket = env().POST_MEDIA;
	let orphan: string | undefined;
	const answer = await upload(jpeg, jpeg.length, "?name=Example.jpg", {
		NEXT_DATABASE: { connectionString: readOnly.href },
		POST_MEDIA: {
			...bucket,
			async delete(key: string) {
				orphan = key;
				throw new Error("storage details");
			},
		},
	});
	assert.equal(answer.status, 500);
	assert.ok(orphan);
	assert.deepEqual(warnings.mock.calls.at(-1)?.arguments, [
		"Post media cleanup failed",
		{ document_id: orphan, failure: "Error" },
	]);
	await bucket.delete(orphan);
});

test("intake answers only through its own Access application", async () => {
	const ask = (bindings: object) =>
		app.request(
			"/intake/media?name=x",
			{ method: "POST", body: jpeg },
			{ ...env(), ...bindings },
		);
	assert.deepEqual(await refusal(await ask({})), [503, "intake_unconfigured"]);
	const team = "https://example.cloudflareaccess.com";
	assert.deepEqual(
		await refusal(
			await ask({ ACCESS_TEAM_DOMAIN: team, ACCESS_AUD: "made-up-compare" }),
		),
		[503, "intake_unconfigured"],
	);
	assert.deepEqual(
		await refusal(
			await ask({ ACCESS_TEAM_DOMAIN: team, INTAKE_ACCESS_AUD: "made-up" }),
		),
		[401, "unauthorized"],
	);
});

test("Friday intake publishes committed media and post changes once and skips a rollback", async (t) => {
	const team = "https://intake.example.cloudflareaccess.com";
	const audience = "made-up-intake-audience";
	const { publicKey, privateKey } = await generateKeyPair("RS256", {
		extractable: true,
	});
	const kid = "made-up-intake-key";
	const jwk = { ...(await exportJWK(publicKey)), kid };
	t.mock.method(globalThis, "fetch", async () =>
		Response.json({ keys: [jwk] }),
	);
	const token = await new SignJWT({})
		.setProtectedHeader({ alg: "RS256", kid })
		.setIssuer(team)
		.setAudience(audience)
		.setExpirationTime("5 minutes")
		.sign(privateKey);
	const observer = new pg.Client({ connectionString: target.href });
	await observer.connect();
	t.after(() => observer.end());
	const batches: { payload: unknown; visibleVersion: number }[] = [];
	const bindings = {
		...env(),
		ACCESS_TEAM_DOMAIN: team,
		INTAKE_ACCESS_AUD: audience,
		LIVE_CHANNEL: {
			getByName: () => ({
				async fetch(request: Request) {
					const {
						rows: [change],
					} = await observer.query<{ id: string }>(
						"select id from change order by id desc limit 1",
					);
					batches.push({
						payload: await request.json(),
						visibleVersion: Number(change?.id),
					});
					return new Response(null, { status: 204 });
				},
			}),
		},
	};
	const send = (path: string, init: RequestInit = {}) => {
		const headers = new Headers(init.headers);
		headers.set("Cf-Access-Jwt-Assertion", token);
		return app.request(`/intake${path}`, { ...init, headers }, bindings);
	};
	const media = await send("/media?name=Example.jpg", {
		method: "POST",
		body: jpeg,
		headers: { "content-length": String(jpeg.length) },
	});
	assert.equal(media.status, 201);
	const { document_id } = z
		.object({ document_id: z.uuid() })
		.parse(await media.json());
	assert.equal(batches.length, 1);
	const [mediaBatch] = batches;
	assert.ok(mediaBatch);
	assert.deepEqual(mediaBatch.payload, {
		notices: [
			{
				topic: "document",
				id: document_id,
				version: mediaBatch.visibleVersion,
				audience: { kind: "tabs" },
			},
		],
	});

	const post = photoPost(60, [document_id], {
		scheduled_at: "2027-01-18T15:00:00Z",
	});
	const save = (body: typeof post) =>
		send("/posts", { method: "POST", body: JSON.stringify(body) });
	const deliveries = await Promise.all([save(post), save(post)]);
	assert.deepEqual(
		deliveries.map((delivery) => delivery.status).sort(),
		[201, 409],
	);
	assert.equal(batches.length, 2);
	const [, postBatch] = batches;
	assert.ok(postBatch);
	assert.partialDeepStrictEqual(postBatch.payload, {
		notices: [
			{ topic: "post", id: post.id, audience: { kind: "tabs" } },
			{ topic: "post_text", audience: { kind: "tabs" } },
			{
				topic: "post_media",
				version: postBatch.visibleVersion,
				audience: { kind: "tabs" },
			},
		],
	});
	assert.deepEqual(await refusal(await save(post)), [409, "post_exists"]);
	const rejected = { ...post, id: id(61), media: [id(99)] };
	assert.deepEqual(await refusal(await save(rejected)), [
		422,
		"unknown_document",
	]);
	assert.equal((await send(`/posts/${rejected.id}`)).status, 404);
	assert.deepEqual(
		await refusal(await save({ ...post, social_account_id: id(99) })),
		[409, "post_exists"],
	);
	assert.equal(batches.length, 2);
});

test("intake refuses stored identifiers and unknown nested fields", async (t) => {
	const db = new pg.Client({ connectionString: target.href });
	await db.connect();
	t.after(() => db.end());
	await db.query("set engine.job = 'intake'");
	await db.query(
		"insert into party (kind, name) values ('company', 'Example Dental')",
	);
	const post = {
		...photoPost(70, []),
		format: "text",
		scheduled_at: "2027-02-02T15:00:00Z",
	};
	const identified = await create({ ...post, text: "Call Example Dental." });
	assert.equal(identified.status, 422);
	assert.deepEqual(await identified.json(), {
		error: "identifier_found",
		matches: [{ kind: "name" }],
	});
	assert.deepEqual(
		await refusal(
			await create({
				...post,
				quality_checks: [{ ...checks([])[0], misspelled: true }],
			}),
		),
		[400, "invalid_post"],
	);
	assert.equal((await read(`/posts/${post.id}`)).status, 404);
});

test("drawn intake refusals roll back the post, idea, text and receipts", async (t) => {
	const db = new pg.Client({ connectionString: target.href });
	await db.connect();
	t.after(() => db.end());
	await db.query("set engine.job = 'intake'");
	await db.query(`
		insert into design_template (id, name, format, introduced_on, retired_on) values
			('${id(71)}', 'Example retired', 'text', '2000-01-01', '2000-01-02'),
			('${id(72)}', 'Example new', 'text', '2000-01-01', null);
		insert into document (id, name, r2_key, content_type) values
			('${id(73)}', 'Example clip', 'example/video.mp4', 'video/mp4'),
			('${id(74)}', 'Example PNG', 'example/visual.png', 'image/png');
	`);
	const post = {
		...photoPost(75, []),
		format: "text",
		scheduled_at: "2027-02-02T15:00:00Z",
		idea: {
			id: id(76),
			angle: "Example angle",
			hook: "Example hook",
			pillar: "Education",
			is_exploration: true,
		},
	};
	for (const [changes, error] of [
		[{ design_template_id: id(71) }, "template_retired"],
		[{ design_template_id: id(72) }, "approval_reason_missing"],
		[{ format: "video", media: [id(73)] }, "approval_reason_missing"],
		[{ quality_checks: [] }, "checks_missing"],
		[{ idea: { ...post.idea, is_exploration: false } }, "idea_lineage"],
		[
			{ social_account_id: INSTAGRAM, format: "photo", media: [id(74)] },
			"media_type_does_not_fit_format",
		],
	] as const) {
		assert.deepEqual(await refusal(await create({ ...post, ...changes })), [
			422,
			error,
		]);
		assert.equal((await read(`/posts/${post.id}`)).status, 404);
		const { rows } = await db.query("select id from idea where id = $1", [
			post.idea.id,
		]);
		assert.deepEqual(rows, []);
	}
	const approved = await create({
		...post,
		social_account_id: FACEBOOK,
		external_publisher: "blotato",
		approval_reasons: ["new_template"],
		design_template_id: id(72),
		idea: {
			...post.idea,
			scope: [{ practice_type: "dental" }],
			sources: [{ spike_key: "example-spike" }],
		},
	});
	assert.equal(approved.status, 201);
	assert.partialDeepStrictEqual(await approved.json(), {
		status: "drafted",
		approval_mode: "explicit_required",
		approval_reasons: ["new_template"],
		external_publisher: "blotato",
		idea_id: post.idea.id,
	});
	assert.deepEqual(
		(
			await db.query(
				"select practice_type from idea_scope where idea_id = $1 order by practice_type",
				[post.idea.id],
			)
		).rows,
		[{ practice_type: "dental" }],
	);
	assert.deepEqual(
		(
			await db.query(
				"select spike_key from idea_source where idea_id = $1 order by spike_key",
				[post.idea.id],
			)
		).rows,
		[{ spike_key: "example-spike" }],
	);
});

test("concurrent intakes can't both take the final format slot on an account", async () => {
	const textPost = (n: number) => ({
		...photoPost(n, []),
		format: "text",
		scheduled_at: "2027-02-15T15:00:00Z",
	});
	assert.equal((await create(textPost(80))).status, 201);
	const candidates = [textPost(81), textPost(82)];
	const results = await Promise.all(candidates.map(create));
	assert.deepEqual(results.map((result) => result.status).sort(), [201, 422]);
	const rejected = results.findIndex((result) => result.status === 422);
	const result = results[rejected];
	const body = candidates[rejected];
	assert.ok(result && body);
	assert.deepEqual(await result.json(), {
		error: "rotation_conflict",
		rules: [2],
	});
	const withoutNote = await create({
		...body,
		approval_reasons: ["rotation_override"],
	});
	assert.equal(withoutNote.status, 422);
	assert.deepEqual(await withoutNote.json(), {
		error: "rotation_conflict",
		rules: [],
	});
	const overridden = await create({
		...body,
		approval_reasons: ["rotation_override"],
		rotation_override_note: "Example exception",
	});
	assert.equal(overridden.status, 201);
	assert.partialDeepStrictEqual(await overridden.json(), {
		status: "drafted",
		approval_mode: "explicit_required",
	});
});

test("the external publisher can schedule through the review window on an account the Engine does not publish for", async () => {
	const ready = await create({
		...photoPost(90, []),
		social_account_id: FACEBOOK,
		format: "text",
		external_publisher: "blotato",
		scheduled_at: "2027-03-01T15:00:00Z",
	});
	assert.equal(ready.status, 201);
	assert.partialDeepStrictEqual(await ready.json(), {
		status: "scheduled",
		approval_mode: "auto_window",
		external_publisher: "blotato",
	});
});

test("intake mints HTTPS links with the deployed writer binding and replaces each placeholder", async () => {
	const payload = {
		...photoPost(91, []),
		format: "text",
		scheduled_at: "2027-04-20T15:00:00Z",
		text: "Read {{resource}} and {{guide}}. Save {{resource}}.",
		links: [
			{
				placeholder: "{{resource}}",
				destination: "https://example.invalid/resources",
			},
			{
				placeholder: "{{guide}}",
				destination: "https://example.invalid/guide",
			},
		],
	};
	assert.deepEqual(
		await refusal(
			await create({
				...payload,
				links: [
					{
						placeholder: "{{resource}}",
						destination: "http://example.invalid/resources",
					},
				],
			}),
		),
		[400, "invalid_post"],
	);
	const { NEXT_DATABASE: DATABASE_WRITER, POST_MEDIA } = env();
	const bindings = { DATABASE_WRITER, POST_MEDIA };
	assert.equal(
		(
			await upload(
				jpeg,
				jpeg.length,
				"?name=Example%20writer%20card.jpg",
				bindings,
			)
		).status,
		201,
	);
	const response = await intake.request(
		"https://engine.example.invalid/posts",
		{ method: "POST", body: JSON.stringify(payload) },
		bindings,
	);
	assert.equal(response.status, 201);
	const saved = z
		.looseObject({ text: z.looseObject({ body: z.string() }) })
		.parse(await response.json());
	const client = new pg.Client({ connectionString: target.href });
	await client.connect();
	try {
		const { rows } = await client.query<{ code: string; destination: string }>(
			"select code, destination from tracked_link where post_id = $1 order by destination, code",
			[payload.id],
		);
		assert.deepEqual(
			rows.map(({ destination }) => destination),
			["https://example.invalid/guide", "https://example.invalid/resources"],
		);
		const [guide, resource] = rows;
		assert(guide && resource);
		assert.match(guide.code, /^[a-z0-9]{7}$/);
		assert.match(resource.code, /^[a-z0-9]{7}$/);
		const guideUrl = `https://engine.example.invalid/go/${guide.code}`;
		const resourceUrl = `https://engine.example.invalid/go/${resource.code}`;
		assert.equal(
			saved.text.body,
			`Read ${resourceUrl} and ${guideUrl}. Save ${resourceUrl}.`,
		);
		assert.deepEqual(await (await read(`/posts/${payload.id}`)).json(), saved);
	} finally {
		await client.end();
	}
});
