import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import type { WriterEnv } from "../save.ts";
import { copyTest, useFixturePartners } from "../test-copy.ts";
import app, { partnerApi } from "../worker.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const bindings = { DATABASE_WRITER: { connectionString } };
const id = (n: number) =>
	`20920000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const destination = "https://example.invalid/resources";
const path = "/api/engine/marketing/attributions";
const authenticated = new Hono<WriterEnv>();
authenticated.use("*", async (c, next) => {
	c.set("partner", { slug: "partner_a", display: "Example Partner" });
	await next();
});
authenticated.route("/", partnerApi);

before(async () => {
	await setup();
	await useFixturePartners(db);
	await db.query(`
		begin;
		set local engine.job = 'intake';
		insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
		insert into party (id, kind, name, how_found) values
			('${id(1)}', 'person', 'Example Partner', null),
			('${id(2)}', 'company', 'Example Dental', 'marketing_post'),
			('${id(3)}', 'company', 'Example Referral', 'referral'),
			('${id(4)}', 'company', 'Example Practice', 'marketing_post'),
			('${id(5)}', 'company', 'Example Office', 'marketing_post');
		insert into app_user (id, slug) values ('${id(1)}', 'partner_a');
		insert into social_account (id, platform, owner_party_id, handle)
		values ('${id(6)}', 'facebook', '${id(1)}', 'example-facebook');
		insert into post (id, social_account_id, platform, format, scheduled_at, status, published_at, platform_post_id)
		values ('${id(7)}', '${id(6)}', 'facebook', 'text', '2025-01-01', 'published', '2025-01-01', '7'),
			('${id(8)}', '${id(6)}', 'facebook', 'text', '2025-01-02', 'published', '2025-01-02', '8');
		insert into tracked_link (code, post_id, destination) values ('sample1', '${id(7)}', '${destination}');
		insert into tracked_link (code, post_id, destination, offer)
		values ('aud0001', '${id(7)}', 'https://go.example.test/inquire/aud0001', 'lease_timeline_audit');
		commit;
	`);
});
after(cleanup);

test("public redirects record only the link, time and bot classification", async () => {
	const missing = await app.request("/go/unknown", {}, bindings);
	assert.equal(missing.status, 404);
	assert.match(missing.headers.get("content-type") ?? "", /^text\/plain/);
	for (const userAgent of ["Mozilla/5.0", "facebookexternalhit/1.1"]) {
		const response = await app.request(
			"/go/sample1",
			{ headers: { "User-Agent": userAgent } },
			bindings,
		);
		assert.equal(response.status, 302);
		assert.equal(response.headers.get("location"), destination);
	}
	const { rows } = await db.query(`
		select code, is_bot, clicked_at is not null as has_time
		from link_click order by is_bot, clicked_at
	`);
	assert.deepEqual(rows, [
		{ code: "sample1", is_bot: false, has_time: true },
		{ code: "sample1", is_bot: true, has_time: true },
	]);
	assert.deepEqual(
		(
			await db.query(`select column_name from information_schema.columns
			where table_schema = 'next' and table_name = 'link_click' order by ordinal_position`)
		).rows,
		["code", "clicked_at", "is_bot"].map((column_name) => ({ column_name })),
	);
});

function attribute(key: number, party: number, post: number, method: object) {
	return authenticated.request(
		path,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: id(key),
				party_id: id(party),
				post_id: id(post),
				...method,
			}),
		},
		bindings,
	);
}

test("attribution validates discovery and link ownership, then replays the original result", async () => {
	assert.equal(
		(await app.request(path, { method: "POST" }, bindings)).status,
		401,
	);
	const tracked = { how: "tracked_link", link_code: "sample1" };
	for (const [party, post, error] of [
		[3, 7, "how_found_not_marketing"],
		[2, 8, "link_not_for_post"],
	] as const) {
		const response = await attribute(10, party, post, tracked);
		assert.equal(response.status, 422);
		assert.deepEqual(await response.json(), { error });
	}
	const response = await attribute(10, 2, 7, tracked);
	assert.equal(response.status, 201);
	const saved = { party_id: id(2), post_id: id(7), ...tracked };
	assert.deepEqual(await response.json(), saved);
	const replay = await attribute(10, 2, 7, tracked);
	assert.equal(replay.status, 201);
	assert.deepEqual(await replay.json(), saved);
	const duplicate = await attribute(11, 2, 8, { how: "lead_said" });
	assert.equal(duplicate.status, 409);
	assert.deepEqual(await duplicate.json(), { error: "already_attributed" });
	for (const [party, how] of [
		[4, "lead_said"],
		[5, "partner_judgment"],
	] as const) {
		const direct = await attribute(20 + party, party, 7, { how });
		assert.equal(direct.status, 201);
	}
});

test("merging an attributed lead carries the source and the attribution to the surviving party", async () => {
	await db.query(`
		begin;
		set local engine.job = 'intake';
		insert into party (id, kind, name, how_found) values
			('${id(30)}', 'company', 'Example Duplicate', 'marketing_post'),
			('${id(31)}', 'company', 'Example Survivor', null);
		commit;
	`);
	assert.equal((await attribute(32, 30, 7, { how: "lead_said" })).status, 201);
	await db.query(`
		begin;
		set local engine.user_id = '${id(1)}';
		select merge_party('${id(30)}', '${id(31)}');
		commit;
	`);
	assert.deepEqual(
		(
			await db.query(
				"select a.party_id, p.how_found from marketing_attribution a join party p on p.id = a.party_id where a.party_id = $1",
				[id(31)],
			)
		).rows,
		[{ party_id: id(31), how_found: "marketing_post" }],
	);
});

test("offer redirects carry their tracked code onto the dedicated inquiry host", async () => {
	const response = await app.request("/go/aud0001", {}, bindings);
	assert.equal(response.status, 302);
	assert.equal(
		response.headers.get("location"),
		"https://go.example.test/inquire/aud0001",
	);
	assert.deepEqual(
		(await db.query("select code from link_click where code = 'aud0001'")).rows,
		[{ code: "aud0001" }],
	);
});
