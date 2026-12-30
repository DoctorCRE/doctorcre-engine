import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
const X = id(6);
// An email attachment, which intake never checked.
const UNTYPED = id(5);
// March 8 always falls in the week that ends on the second Sunday in March.
const year = Temporal.Now.plainDateISO("UTC").year + 1;
const march8 = Temporal.PlainDate.from({ year, month: 3, day: 8 });
const springWeek = march8.subtract({ days: march8.dayOfWeek - 1 });
const cutover = springWeek.subtract({ weeks: 8 });
const ENGINE_FROM = `${cutover}T06:00:00.000001+00:00`;
const WEEK = cutover.add({ weeks: 1 });
const slot = (weeks: number, days = 1) =>
	`${WEEK.add({ weeks, days })}T15:00:00Z`;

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
	await owner.query(`${schema} set search_path = next;`);
	await owner.query(`
		select set_config('engine.user_id', '${USER}', false);
		insert into party (id, kind, name) values
			('${USER}', 'person', 'Jordan Example'),
			('${id(7)}', 'company', 'Example Studio');
		insert into app_user (id, slug, is_account_partner) values ('${USER}', 'partner_a', true);
		insert into social_account (id, platform, owner_party_id, handle, engine_publishes_from) values
			('${LINKEDIN}', 'linkedin', '${USER}', 'jordan-example', '${ENGINE_FROM}'),
			('${INSTAGRAM}', 'instagram', '${USER}', 'jordan.example', '${ENGINE_FROM}'),
			('${FACEBOOK}', 'facebook', '${id(7)}', 'example-company-feed', null),
			('${X}', 'x', '${USER}', 'example_field_notes', '${ENGINE_FROM}');
		insert into brand_term (term) values ('Example Studio Mark');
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
		bytes: Uint8Array;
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
			const bytes = new Uint8Array(await new Response(file).arrayBuffer());
			if (stored.has(key)) return null;
			stored.set(key, { size: bytes.byteLength, bytes, ...options });
			return {};
		},
		async get(key: string) {
			const file = stored.get(key);
			return file ? { ...file, body: new Response(file.bytes).body } : null;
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
const checks = (media: readonly string[]) => [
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
const photoPost = (n: number, media: readonly string[], fields = {}) => ({
	id: id(n),
	social_account_id: LINKEDIN,
	format: "photo",
	scheduled_at: slot(0),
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

test("media replay refuses a storage key recorded for another document", async (t) => {
	const key = id(602);
	const db = new pg.Client({ connectionString: target.href });
	await db.connect();
	t.after(() => db.end());
	await db.query("set engine.job = 'intake'");
	await db.query(
		"insert into document (name, r2_key, content_type) values ('Replay.jpg', $1, 'image/jpeg')",
		[key],
	);
	const response = await upload(
		jpeg,
		jpeg.length,
		"?name=Replay.jpg",
		env(),
		key,
	);
	assert.deepEqual(await refusal(response), [409, "media_key_conflict"]);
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
		scheduled_at: `${WEEK.add({ days: 1 })}T15:00:00+00:00`,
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
		paused_at: null,
		visual_revisions: [],
	};
	const created = await create(photoPost(10, [document_id]));
	assert.equal(created.status, 201);
	assert.deepEqual(await created.json(), expected);
	assert.deepEqual(await (await read(`/posts/${id(10)}`)).json(), {
		...expected,
		idea: null,
	});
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
		idea: null,
		text: { version: 2, body: "Six example lease questions" },
	});

	// Central time's Sunday night and the next Monday fall outside the week.
	for (const [n, scheduled_at] of [
		[11, `${WEEK}T05:59:00Z`],
		[12, `${WEEK}T06:00:00Z`],
		[13, `${WEEK.add({ weeks: 1 })}T05:59:00Z`],
		[14, `${WEEK.add({ weeks: 1 })}T06:00:00Z`],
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
	for (const day of [WEEK.add({ days: 1 }).toString(), "2027-02-29"])
		assert.deepEqual(await refusal(await read(`/posts?week=${day}`)), [
			400,
			"invalid_week",
		]);
});

test("a week across a clock change runs from midnight to midnight in Central time", async () => {
	const nextWeek = springWeek.add({ weeks: 1 });
	for (const [n, scheduled_at] of [
		[50, `${springWeek}T05:59:00Z`],
		[51, `${springWeek}T06:00:00Z`],
		[52, `${nextWeek}T04:59:00Z`],
		[53, `${nextWeek}T05:00:00Z`],
	] as const) {
		const post = { ...photoPost(n, []), format: "text", scheduled_at };
		assert.equal((await create(post)).status, 201);
	}
	const week = (await (await read(`/posts?week=${springWeek}`)).json()) as {
		posts: { id: string }[];
	};
	assert.deepEqual(
		week.posts.map((post) => post.id),
		[id(51), id(52)],
	);
});

test("intake assigns the publisher at the account's cut-over instant", async () => {
	for (const [n, scheduled_at, external_publisher] of [
		[20, `${cutover}T06:00:00Z`, "blotato"],
		[21, `${cutover}T00:00:00.0000006-06:00`, null],
		[22, slot(18, 0), null],
	] as const) {
		const ready = await create(
			photoPost(n, [await uploaded()], { scheduled_at }),
		);
		assert.equal(ready.status, 201, await ready.clone().text());
		assert.partialDeepStrictEqual(await ready.json(), { external_publisher });
	}
});

test("intake rejects a caller-supplied publisher", async () => {
	for (const external_publisher of ["blotato", null]) {
		const post = photoPost(23, [], {
			format: "text",
			social_account_id: FACEBOOK,
			external_publisher,
		});
		assert.deepEqual(await refusal(await create(post)), [400, "invalid_post"]);
		assert.equal((await read(`/posts/${post.id}`)).status, 404);
	}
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
		[38, { scheduled_at: `${WEEK}T15:00:00` }, [400, "invalid_post"]],
		[39, { alt_text: "Example" }, [400, "invalid_post"]],
		[41, { scheduled_at: `${year}-02-30T15:00:00Z` }, [400, "invalid_post"]],
		[42, { media: [UNTYPED] }, [422, "unknown_document"]],
	] as const) {
		const post = photoPost(n, [photo], fields);
		assert.deepEqual(await refusal(await create(post)), refused);
		assert.equal((await read(`/posts/${id(n)}`)).status, 404);
	}
	const fittingPhoto = photoPost(40, [photo], {
		scheduled_at: slot(2, 0),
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
		scheduled_at: slot(3, 0),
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

const flaggedPost = (index: number, findings: unknown) => ({
	...photoPost(810 + index, []),
	format: "text",
	scheduled_at: slot(14 + index),
	approval_reasons: ["quality_warning"],
	quality_checks: [
		{ ...checks([])[0], result: "flagged", findings },
		...checks([]).slice(1),
	],
});

for (const [index, findings] of [
	{ pattern: "Long setup" },
	["Long setup", { pattern: 1 }],
	null,
].entries()) {
	test(`intake refuses ${JSON.stringify(findings)} without saving the post`, async () => {
		const post = flaggedPost(index, findings);
		assert.deepEqual(await refusal(await create(post)), [400, "invalid_post"]);
		assert.equal((await read(`/posts/${post.id}`)).status, 404);
	});
}

test("intake keeps finding metadata and defaults omitted findings to an empty list", async (t) => {
	const findings = [
		"Long setup",
		{ pattern: "Generic opener", span: "An example." },
	];
	const post = flaggedPost(3, findings);
	assert.equal((await create(post)).status, 201);
	const db = new pg.Client({ connectionString: target.href });
	await db.connect();
	t.after(() => db.end());
	const { rows } = await db.query(
		"select findings from post_quality_check where post_id = $1 order by check_kind",
		[post.id],
	);
	assert.deepEqual(rows, [{ findings: [] }, { findings: [] }, { findings }]);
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
		scheduled_at: slot(5),
	};
	const identified = await create({
		...post,
		social_account_id: X,
		text: "Call Example Dental about Example Studio Mark.",
	});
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
		scheduled_at: slot(5),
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
		scheduled_at: slot(10, 0),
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
		scheduled_at: slot(9, 0),
	});
	assert.equal(ready.status, 201);
	assert.partialDeepStrictEqual(await ready.json(), {
		status: "scheduled",
		approval_mode: "auto_window",
		external_publisher: "blotato",
	});
});

test("intake refuses text that crosses the brand firewall in either direction", async (t) => {
	const db = new pg.Client({ connectionString: target.href });
	await db.connect();
	t.after(() => db.end());
	const idea = {
		id: id(100),
		angle: "Example angle",
		hook: "Example hook",
		pillar: "Education",
		is_exploration: true,
	};
	for (const [social_account_id, text, findings] of [
		[
			X,
			"An Example Studio Mark from example-company-feed.",
			["company_term:Example Studio Mark", "company_term:example-company-feed"],
		],
		[LINKEDIN, "Find @Example_Field_Notes.", ["x_handle:example_field_notes"]],
	] as const) {
		const post = photoPost(101, [], {
			format: "text",
			social_account_id,
			text,
			idea,
		});
		const answer = await create(post);
		assert.equal(answer.status, 422);
		assert.deepEqual(await answer.json(), {
			error: "brand_firewall",
			findings,
		});
		assert.equal((await read(`/posts/${post.id}`)).status, 404);
		assert.deepEqual(
			(await db.query("select id from idea where id = $1", [idea.id])).rows,
			[],
		);
	}
});

test("intake refuses five X photos, a one-photo set, and 31 Instagram hashtags", async () => {
	const photo = await uploaded();
	for (const [fields, media, code] of [
		[
			{ social_account_id: X, format: "photo_set" },
			Array<string>(5).fill(photo),
			"too_many_images",
		],
		[{ format: "photo_set" }, [photo], "too_few_images"],
		[
			{ social_account_id: INSTAGRAM, text: "#Example ".repeat(31) },
			[photo],
			"too_many_hashtags",
		],
	] as const) {
		const post = photoPost(102, media, fields);
		const answer = await create(post);
		assert.equal(answer.status, 422);
		assert.deepEqual(await answer.json(), {
			error: "platform_rules",
			refusals: [code],
		});
		assert.equal((await read(`/posts/${post.id}`)).status, 404);
	}
});

test("intake saves a long X reply and refuses invalid reply ids or platforms", async (t) => {
	const reply = "1234567890123456789";
	const post = photoPost(103, [], {
		format: "text",
		social_account_id: X,
		text: "x".repeat(281),
		x_reply_to: reply,
	});
	const rejected = id(104);
	for (const fields of [
		{ x_reply_to: "example" },
		{ social_account_id: LINKEDIN },
	]) {
		assert.deepEqual(
			await refusal(await create({ ...post, id: rejected, ...fields })),
			[400, "invalid_post"],
		);
		assert.equal((await read(`/posts/${rejected}`)).status, 404);
	}
	assert.equal((await create(post)).status, 201);
	const db = new pg.Client({ connectionString: target.href });
	await db.connect();
	t.after(() => db.end());
	assert.deepEqual(
		(await db.query("select x_reply_to from post where id = $1", [post.id]))
			.rows,
		[{ x_reply_to: reply }],
	);
});

test("intake translates a database refusal for Blotato after cut-over", async (t) => {
	const post = photoPost(105, [], { format: "text" });
	const ownerUrl = new URL(target);
	ownerUrl.searchParams.set("options", "-c search_path=next");
	const owner = new pg.Client({ connectionString: ownerUrl.href });
	await owner.connect();
	t.after(() => owner.end());
	await owner.query(`
		create function fixture_blotato() returns trigger language plpgsql as $$
		begin
			new.external_publisher := 'blotato';
			return new;
		end $$;
		create trigger fixture_blotato before insert on post
			for each row when (new.id = '${post.id}') execute function fixture_blotato();
	`);
	assert.deepEqual(await refusal(await create(post)), [
		422,
		"after_engine_publishes_from",
	]);
	assert.equal((await read(`/posts/${post.id}`)).status, 404);
});

test("intake mints HTTPS links with the deployed writer binding and replaces each placeholder", async () => {
	const payload = {
		...photoPost(91, []),
		format: "text",
		scheduled_at: slot(16),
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
		assert.deepEqual(await (await read(`/posts/${payload.id}`)).json(), {
			...saved,
			idea: null,
		});
	} finally {
		await client.end();
	}
});

test("intake validates offers and mints a link to its inquiry page", async () => {
	const offer = "lease_timeline_audit";
	const origin = "https://go.example.test";
	const payload = {
		...photoPost(92, []),
		format: "text",
		scheduled_at: slot(17),
		text: "Request {{audit}} or read {{guide}}.",
	};
	const request = (link: object, inquiryOrigin?: string) =>
		intake.request(
			"/posts",
			{
				method: "POST",
				body: JSON.stringify({
					...payload,
					links: [
						{ placeholder: "{{audit}}", ...link },
						{
							placeholder: "{{guide}}",
							destination: "https://www.example.test/guide",
						},
					],
				}),
			},
			{ ...env(), MARKETING_INQUIRY_ORIGIN: inquiryOrigin },
		);
	const ownerUrl = new URL(target);
	ownerUrl.searchParams.set("options", "-c search_path=next");
	const owner = new pg.Client({ connectionString: ownerUrl.href });
	await owner.connect();
	try {
		await owner.query(
			"update inquiry_offer set active = false where slug = 'lease_math_review'",
		);
	} finally {
		await owner.end();
	}
	for (const [link, inquiryOrigin, expected] of [
		[{ offer: "missing_offer" }, origin, [422, "unknown_offer"]],
		[{ offer: "lease_math_review" }, origin, [422, "unknown_offer"]],
		[{ offer }, undefined, [503, "inquiry_origin_unavailable"]],
		[{ offer }, "http://go.example.test", [503, "inquiry_origin_unavailable"]],
		[
			{ offer },
			"https://go.example.test/another-page",
			[503, "inquiry_origin_unavailable"],
		],
		[{ offer, destination: origin }, origin, [400, "invalid_post"]],
		[{}, origin, [400, "invalid_post"]],
	] as const) {
		assert.deepEqual(
			await refusal(await request(link, inquiryOrigin)),
			expected,
		);
		assert.equal((await read(`/posts/${payload.id}`)).status, 404);
	}
	const response = await request({ offer }, origin);
	assert.equal(response.status, 201);
	const saved = z
		.looseObject({ text: z.object({ body: z.string() }) })
		.parse(await response.json());
	const client = new pg.Client({ connectionString: target.href });
	await client.connect();
	try {
		const { rows } = await client.query<{
			code: string;
			destination: string;
			offer: string | null;
		}>(
			"select code, destination, offer from tracked_link where post_id = $1 order by offer nulls last",
			[payload.id],
		);
		const [audit, guide] = rows;
		assert.equal(rows.length, 2);
		assert.ok(audit && guide);
		assert.deepEqual(audit, {
			code: audit.code,
			offer,
			destination: `${origin}/inquire/${audit.code}`,
		});
		assert.deepEqual(guide, {
			code: guide.code,
			offer: null,
			destination: "https://www.example.test/guide",
		});
		assert.match(audit.code, /^[a-z0-9]{7}$/);
		assert.ok(saved.text.body.includes(`/go/${audit.code}`));
		assert.ok(saved.text.body.includes(`/go/${guide.code}`));
	} finally {
		await client.end();
	}
});

test("a new file for a slide resolves its redraw request and leaves the post drafted", async () => {
	const [first, second] = [await uploaded(), await uploaded()];
	const post = photoPost(120, [first], {
		scheduled_at: slot(23),
		approval_reasons: ["quality_warning"],
	});
	const drafted = await create(post);
	assert.equal(drafted.status, 201, await drafted.clone().text());
	const scheduled = photoPost(121, [await uploaded()], {
		scheduled_at: slot(24),
	});
	const live = await create(scheduled);
	assert.equal(live.status, 201, await live.clone().text());
	const partner = new pg.Client({ connectionString: target.href });
	await partner.connect();
	try {
		await partner.query("select set_config('engine.user_id', $1, false)", [
			USER,
		]);
		const {
			rows: [revision],
		} = await partner.query(
			`insert into post_visual_revision (post_id, position, document_id, note, requested_by_user_id)
			values ($1, 1, $2, 'Use a brighter photo', $3) returning id`,
			[id(120), first, USER],
		);
		await partner.query(
			`insert into post_handoff (post_id, action, text_version, external_id)
			values ($1, 'prepare', 1, '{"ids":["stale-media"]}')`,
			[id(120)],
		);
		const replace = (path: string, body: unknown) =>
			intake.request(
				path,
				{ method: "POST", body: JSON.stringify(body) },
				env(),
			);
		const replaced = await replace(`/posts/${id(120)}/media`, {
			position: 1,
			document_id: second,
		});
		assert.equal(replaced.status, 200, await replaced.clone().text());
		const saved = (await replaced.json()) as Record<string, unknown>;
		assert.equal(saved.status, "drafted");
		assert.deepEqual(saved.media, [
			{ position: 1, document_id: second, content_type: "image/jpeg" },
		]);
		assert.deepEqual(saved.visual_revisions, []);
		const { rows: handoffs } = await partner.query(
			"select from post_handoff where post_id = $1 and action = 'prepare'",
			[id(120)],
		);
		assert.equal(handoffs.length, 0);
		const { rows } = await partner.query(
			`select status, document_id, replaced_document_id, resolved_at is not null as resolved,
				changed_by_job from post_visual_revision where id = $1`,
			[revision.id],
		);
		assert.deepEqual(rows, [
			{
				status: "resolved",
				document_id: first,
				replaced_document_id: second,
				resolved: true,
				changed_by_job: "intake",
			},
		]);
		const {
			rows: [reopened],
		} = await partner.query(
			`insert into post_visual_revision (post_id, position, document_id, note, requested_by_user_id)
			values ($1, 1, $2, 'Crop tighter', $3) returning id`,
			[id(120), second, USER],
		);
		assert.deepEqual(
			await refusal(
				await replace(`/posts/${id(120)}/media`, {
					position: 1,
					document_id: second,
				}),
			),
			[422, "same_media"],
		);
		const {
			rows: [stillOpen],
		} = await partner.query(
			"select status from post_visual_revision where id = $1",
			[reopened.id],
		);
		assert.equal(stillOpen?.status, "open");
		for (const [path, body, answer] of [
			[
				`/posts/${id(120)}/media`,
				{ position: 2, document_id: first },
				[404, "media_not_found"],
			],
			[
				`/posts/${id(120)}/media`,
				{ position: 1, document_id: UNTYPED },
				[422, "unknown_document"],
			],
			[`/posts/${id(120)}/media`, { position: 1 }, [400, "invalid_media"]],
			[
				`/posts/${id(99)}/media`,
				{ position: 1, document_id: first },
				[404, "not_found"],
			],
			[
				`/posts/${id(121)}/media`,
				{ position: 1, document_id: first },
				[409, "not_drafted"],
			],
		] as const)
			assert.deepEqual(await refusal(await replace(path, body)), answer, path);
	} finally {
		await partner.end();
	}
});

test("intake returns a file only while a post uses it", async () => {
	const [attached, missing, loose] = [
		await uploaded(),
		await uploaded(),
		await uploaded(),
	];
	const saved = await create(
		photoPost(130, [attached], { scheduled_at: slot(27) }),
	);
	assert.equal(saved.status, 201, await saved.clone().text());
	const other = await create(
		photoPost(131, [missing], {
			scheduled_at: `${WEEK.add({ weeks: 27, days: 1 })}T16:00:00Z`,
		}),
	);
	assert.equal(other.status, 201, await other.clone().text());

	const answer = await read(`/media/${attached.toUpperCase()}`);
	assert.equal(answer.status, 200);
	assert.equal(answer.headers.get("content-type"), "image/jpeg");
	assert.equal(answer.headers.get("cache-control"), "private, no-store");
	assert.equal(answer.headers.get("x-content-type-options"), "nosniff");
	assert.deepEqual(new Uint8Array(await answer.arrayBuffer()), jpeg);

	const deal = id(132);
	const partner = new pg.Client({ connectionString: target.href });
	await partner.connect();
	try {
		await partner.query("select set_config('engine.user_id', $1, false)", [
			USER,
		]);
		await partner.query(
			`insert into document (id, name, r2_key, r2_bucket, content_type)
			values ($1, 'Example lease.pdf', $2, 'deal_documents', 'image/jpeg')`,
			[deal, deal],
		);
	} finally {
		await partner.end();
	}
	stored.set(deal, {
		size: jpeg.length,
		bytes: jpeg,
		httpMetadata: { contentType: "image/jpeg" },
	});
	stored.delete(missing);
	for (const path of [
		`/media/${loose}`,
		`/media/${deal}`,
		`/media/${UNTYPED}`,
		`/media/${missing}`,
		`/media/${id(999)}`,
		"/media/not-a-document",
	])
		assert.deepEqual(await refusal(await read(path)), [404, "not_found"], path);
});

const flaggedDraft = (n: number, scheduled_at: string, fields = {}) => ({
	id: id(n),
	social_account_id: X,
	format: "text",
	scheduled_at,
	text: "Example notice dates to check before a renewal",
	media: [],
	approval_reasons: ["quality_warning"],
	idea: {
		id: id(n + 50),
		angle: "Renewal notice dates",
		hook: `When is notice due? (${n})`,
		pillar: "Leases",
		is_exploration: true,
	},
	...fields,
});
const replace = (post: string, request: object) =>
	intake.request(
		`/posts/${post}/replace`,
		{ method: "POST", body: JSON.stringify(request) },
		env(),
	);
const readPost = async (post: string) =>
	(await (await read(`/posts/${post}`)).json()) as Record<string, unknown>;

test("a checked post replaces a flagged draft in its slot once and keeps its idea", async () => {
	const slotTime = slot(2);
	assert.equal((await create(flaggedDraft(900, slotTime))).status, 201);
	const checked = {
		id: id(902),
		social_account_id: X,
		format: "text",
		scheduled_at: slotTime,
		text: "Find the renewal notice date in your lease today",
		media: [],
		quality_checks: checks([]),
	};
	const request = { idempotency_key: id(901), post: checked };
	const answer = await replace(id(900), request);
	assert.equal(answer.status, 201);
	assert.deepEqual(await answer.json(), {
		post_id: id(900),
		status: "cancelled",
		reason: "Replaced after quality checks",
		replacement_id: id(902),
	});
	assert.partialDeepStrictEqual(await readPost(id(900)), {
		status: "cancelled",
		reason: "Replaced after quality checks",
	});
	assert.partialDeepStrictEqual(await readPost(id(902)), {
		status: "scheduled",
		approval_mode: "auto_window",
		approval_reasons: [],
		idea_id: id(950),
		idea: { id: id(950), angle: "Renewal notice dates", sources: [] },
	});
	const replay = await replace(id(900), request);
	assert.equal(replay.status, 200);
	assert.equal(((await replay.json()) as { replayed: boolean }).replayed, true);
	assert.deepEqual(
		await refusal(
			await replace(id(900), { idempotency_key: id(903), post: checked }),
		),
		[409, "not_flagged_draft"],
	);
});

test("a flagged draft that cannot pass is cancelled with its findings, and bad replacements change nothing", async () => {
	const slotTime = slot(3);
	const draft = await create(flaggedDraft(910, slotTime));
	assert.equal(draft.status, 201, await draft.text());
	const replacementPost = (fields: object) => ({
		idempotency_key: randomUUID(),
		post: {
			id: randomUUID(),
			social_account_id: X,
			format: "text",
			scheduled_at: slotTime,
			text: "Find the renewal notice date in your lease today",
			media: [],
			quality_checks: checks([]),
			...fields,
		},
	});
	for (const [fields, expected] of [
		[{ approval_reasons: ["ai_detector_warning"] }, "replacement_flagged"],
		[{ scheduled_at: slot(3, 2) }, "different_slot"],
		[{ social_account_id: LINKEDIN }, "different_slot"],
		[{ quality_checks: [] }, "checks_missing"],
		[{ approval_reasons: ["video"], quality_checks: [] }, "checks_missing"],
		[
			{
				approval_reasons: ["new_template"],
				quality_checks: checks([]).slice(1),
			},
			"checks_missing",
		],
		[
			{
				approval_reasons: ["rotation_override"],
				rotation_override_note: "Example override",
				quality_checks: [
					...checks([]),
					{
						check_kind: "writing_lint",
						provider: "example",
						attempt: 2,
						result: "flagged",
					},
				],
			},
			"checks_missing",
		],
	] as const)
		assert.deepEqual(
			await refusal(await replace(id(910), replacementPost(fields))),
			[422, expected],
		);
	assert.partialDeepStrictEqual(await readPost(id(910)), { status: "drafted" });
	const answer = await replace(id(910), {
		idempotency_key: randomUUID(),
		findings: ["Combined text tokens 1–70", "Slide 1: overflow or clipping"],
	});
	assert.equal(answer.status, 201);
	const reason =
		"Quality checks failed: Combined text tokens 1–70; Slide 1: overflow or clipping";
	assert.partialDeepStrictEqual(await readPost(id(910)), {
		status: "cancelled",
		reason,
	});

	const unflagged = await create({
		...flaggedDraft(920, slot(4)),
		approval_reasons: [],
		quality_checks: checks([]),
	});
	assert.equal(unflagged.status, 201, await unflagged.text());
	assert.deepEqual(
		await refusal(
			await replace(id(920), {
				idempotency_key: randomUUID(),
				findings: ["Example"],
			}),
		),
		[409, "not_flagged_draft"],
	);
	assert.deepEqual(
		await refusal(
			await replace(id(921), {
				idempotency_key: randomUUID(),
				findings: ["Example"],
			}),
		),
		[404, "not_found"],
	);
	assert.deepEqual(await refusal(await replace(id(910), { findings: [] })), [
		400,
		"invalid_replacement",
	]);
});

test("a replacement with media needs passing visual checks even when a partner must approve it", async () => {
	const uploaded = await upload(jpeg);
	const { document_id } = (await uploaded.json()) as { document_id: string };
	const scheduled_at = slot(6);
	const draft = await create(
		photoPost(930, [document_id], {
			scheduled_at,
			approval_reasons: ["quality_warning"],
		}),
	);
	assert.equal(draft.status, 201, await draft.text());
	const post = photoPost(931, [document_id], {
		scheduled_at,
		approval_reasons: ["new_template"],
		quality_checks: checks([]),
	});
	assert.deepEqual(
		await refusal(
			await replace(id(930), { idempotency_key: randomUUID(), post }),
		),
		[422, "checks_missing"],
	);
});

test("intake and replacement check the caption even when their receipts pass", async () => {
	const slotTime = slot(4);
	const post = {
		id: id(982),
		social_account_id: X,
		format: "text",
		scheduled_at: slotTime,
		text: "Unlock new opportunities.",
		media: [],
		quality_checks: checks([]),
	};
	const refused = await create(post);
	assert.equal(refused.status, 422);
	assert.partialDeepStrictEqual(await refused.json(), {
		error: "writing_flagged",
		findings: [{ field: "Caption", excerpt: "Unlock new opportunities" }],
	});
	assert.equal((await read(`/posts/${post.id}`)).status, 404);
	const flagged = flaggedDraft(980, slotTime, { text: post.text });
	assert.equal((await create(flagged)).status, 201);
	const replacement = await replace(flagged.id, {
		idempotency_key: id(981),
		post,
	});
	assert.deepEqual(await refusal(replacement), [422, "writing_flagged"]);
	assert.partialDeepStrictEqual(await readPost(flagged.id), {
		status: "drafted",
	});
	assert.equal((await read(`/posts/${post.id}`)).status, 404);
});
