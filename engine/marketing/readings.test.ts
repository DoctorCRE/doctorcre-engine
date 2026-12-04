import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import type { WriterEnv } from "../save.ts";
import { copyTest } from "../test-copy.ts";
import app, { partnerApi } from "../worker.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const id = (n: number) =>
	`20920000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const bindings = { DATABASE_WRITER: { connectionString } };
const authenticated = new Hono<WriterEnv>();
authenticated.use("*", async (c, next) => {
	c.set("partner", { slug: "partner_a", display: "Example Partner" });
	await next();
});
authenticated.route("/", partnerApi);

before(async () => {
	await setup();
	await db.query(`
		begin;
		set local engine.job = 'intake';
		alter table app_user alter column is_account_partner
			set expression as (slug in ('partner_a', 'partner_b', 'partner_c'));
		insert into party (id, kind, name) values
			('${id(1)}', 'person', 'Example Partner A'),
			('${id(4)}', 'person', 'Example Partner B'),
			('${id(5)}', 'person', 'Example Partner C'),
			('${id(6)}', 'company', 'Example Company');
		insert into app_user (id, slug) values
			('${id(1)}', 'partner_a'), ('${id(4)}', 'partner_b'), ('${id(5)}', 'partner_c');
		insert into social_account (id, platform, owner_party_id, handle, engine_publishes_from) values
			('${id(2)}', 'linkedin', '${id(1)}', 'example-linkedin', '-infinity'),
			('${id(3)}', 'facebook', '${id(1)}', 'example-facebook', '-infinity'),
			('${id(7)}', 'linkedin', '${id(4)}', 'example-partner-b', '-infinity'),
			('${id(8)}', 'linkedin', '${id(5)}', 'example-partner-c', '-infinity'),
			('${id(9)}', 'linkedin', '${id(6)}', 'example-company', '-infinity');
		insert into post (id, social_account_id, platform, format, scheduled_at, status, published_at, platform_post_id, reason)
		values
			('${id(10)}', '${id(2)}', 'linkedin', 'text', '2025-03-07', 'published', '2025-03-07 18:00:00.123456+00', '10', null),
			('${id(11)}', '${id(2)}', 'linkedin', 'text', '2025-03-17', 'scheduled', null, null, null),
			('${id(12)}', '${id(3)}', 'facebook', 'text', '2025-03-07', 'published', '2025-03-07', '12', null),
			('${id(13)}', '${id(2)}', 'linkedin', 'text', now(), 'published', now(), '13', null),
			('${id(14)}', '${id(2)}', 'linkedin', 'text', '2025-04-07', 'published', '2025-04-07', '14', null),
			('${id(15)}', '${id(7)}', 'linkedin', 'text', '2025-04-07', 'published', '2025-04-07', '15', null),
			('${id(16)}', '${id(8)}', 'linkedin', 'text', '2025-04-07', 'published', '2025-04-07', '16', null),
			('${id(17)}', '${id(9)}', 'linkedin', 'text', '2025-04-07', 'published', '2025-04-07', '17', null);
		update post set status = 'cancelled', reason = 'Example cancellation' where id = '${id(11)}';
		insert into measurement (post_id, platform, metric, taken_at, source, value)
		select p.id, p.platform, 'views', p.published_at + reading.age, 'linkedin_chrome', reading.value
		from post p cross join (values (interval '150 hours', 100), (interval '169 hours', 200)) reading(age, value)
		where p.id = '${id(10)}';
		commit;
	`);
});
after(cleanup);

const readings = {
	views: 120,
	reactions: 0,
	comments: 3,
	shares: 4,
	clicks: 5,
	follows: { not_measured_reason: "not_shown" },
};
function submit(post: number, key: number, values: object = readings) {
	return authenticated.request(
		`/api/engine/marketing/posts/${id(post)}/day-7-readings`,
		{
			method: "POST",
			body: JSON.stringify({ idempotency_key: id(key), readings: values }),
		},
		bindings,
	);
}

test("day-7 entry refuses non-LinkedIn, unpublished, young and incomplete readings", async () => {
	const { follows: _, ...incomplete } = readings;
	for (const [post, values, error] of [
		[12, readings, "not_linkedin"],
		[11, readings, "not_published"],
		[13, readings, "before_day_7"],
		[10, incomplete, "metrics_incomplete"],
		[
			10,
			{ ...readings, follows: { not_measured_reason: " " } },
			"metrics_incomplete",
		],
	] as const) {
		const response = await submit(post, 20, values);
		assert.equal(response.status, 422);
		assert.deepEqual(await response.json(), { error });
	}
	const path = `/api/engine/marketing/posts/${id(10)}/day-7-readings`;
	assert.equal(
		(await app.request(path, { method: "POST" }, bindings)).status,
		401,
	);
});

test("partners can enter company readings and are refused for either of two other personal accounts", async () => {
	for (const post of [15, 16]) {
		const response = await submit(post, post + 10);
		assert.equal(response.status, 403);
		assert.deepEqual(await response.json(), { error: "not_your_account" });
	}
	assert.deepEqual(
		(
			await db.query(
				"select post_id from measurement where post_id in ($1, $2)",
				[id(15), id(16)],
			)
		).rows,
		[],
	);
	assert.equal((await submit(17, 27)).status, 201);
});

test("a hand entry beats an earlier Chrome reading and survives later catch-up", async () => {
	const response = await submit(10, 21);
	assert.equal(response.status, 201);
	const first = await response.json();
	const replay = await submit(10, 21);
	assert.equal(replay.status, 201);
	assert.deepEqual(await replay.json(), first);
	const duplicate = await submit(10, 22);
	assert.equal(duplicate.status, 409);
	assert.deepEqual(await duplicate.json(), { error: "already_entered" });

	const { rows } = await db.query(
		`
		select metric, value, not_measured_reason, source,
			taken_at = '2025-03-14 18:00:00.123456+00'::timestamptz as at_day_7
		from post_day_7('2025-03-15') where id = $1 order by metric
	`,
		[id(10)],
	);
	assert.deepEqual(
		rows,
		[
			{ metric: "clicks", value: "5", not_measured_reason: null },
			{ metric: "comments", value: "3", not_measured_reason: null },
			{ metric: "follows", value: null, not_measured_reason: "not_shown" },
			{ metric: "reactions", value: "0", not_measured_reason: null },
			{ metric: "shares", value: "4", not_measured_reason: null },
			{ metric: "views", value: "120", not_measured_reason: null },
		].map((row) => ({ ...row, source: "entered_by_hand", at_day_7: true })),
	);
});

test("different save keys cannot create two sets of hand readings", async () => {
	const responses = await Promise.all([submit(14, 23), submit(14, 24)]);
	assert.deepEqual(responses.map(({ status }) => status).sort(), [201, 409]);
	assert.deepEqual(
		(
			await db.query(
				"select count(*)::int as readings from measurement where post_id = $1",
				[id(14)],
			)
		).rows,
		[{ readings: 6 }],
	);
});
