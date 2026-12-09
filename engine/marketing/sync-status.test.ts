import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import { z } from "zod";
import type { DatabaseEnv } from "../reader.ts";
import { copyTest, readSchema } from "../test-copy.ts";
import app, { partnerApi } from "../worker.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const bindings = { DATABASE: { connectionString } };
const path = "/api/engine/marketing/syncs";
const statusShape = z.object({
	syncs: z.array(
		z.looseObject({
			source: z.string(),
			run_on: z.iso.date(),
			owner: z
				.object({ id: z.uuid(), slug: z.string(), name: z.string() })
				.nullable(),
		}),
	),
});
const authenticated = new Hono<DatabaseEnv>();
authenticated.use("*", async (c, next) => {
	c.set("partner", { slug: "partner_a", display: "Example Partner" });
	await next();
});
authenticated.route("/", partnerApi);

before(async () => {
	await setup();
	await db.query("drop table next.metric_sync");
	await db.query(await readSchema("add-metric-sync.sql"));
	await db.query(`
		set engine.job = 'intake';
		insert into party (id, kind, name) values
			('00000000-0000-4000-8000-000000000001', 'person', 'Example Partner');
		insert into app_user (id, slug) values
			('00000000-0000-4000-8000-000000000001', 'partner_a');
		set role engine;
		insert into metric_sync (source, run_on, started_at, finished_at, outcome, posts_read, error)
		values
			('meta_insights', '2027-01-03', '2027-01-03T12:00Z', '2027-01-03T12:01Z', 'partial', 2, null),
			('linkedin_chrome', '2027-01-02', '2027-01-02T12:30Z', '2027-01-02T12:31Z', 'ok', 1, null),
			('meta_insights', '2027-01-01', '2027-01-01T12:00Z', '2027-01-01T12:01Z', 'failed', 0, 'graph_http_503'),
			('linkedin_chrome', '2027-01-03', '2027-01-03T12:30Z', '2027-01-03T12:31Z', 'needs_sign_in', 0, null);
	`);
	await db.query("reset role");
	await db.query(await readSchema("add-metric-sync-owner.sql"));
	await db.query(`
		insert into party (id, kind, name) values
			('00000000-0000-4000-8000-000000000002', 'person', 'Example Second Partner');
		insert into app_user (id, slug) values
			('00000000-0000-4000-8000-000000000002', 'partner_b');
		insert into metric_sync (source, owner_party_id, run_on, started_at, finished_at, outcome, posts_read)
		select 'linkedin_chrome', u.id, d::date, d::date, d::date, 'ok', 1
		from app_user u cross join (values ('2027-01-04'), ('2027-01-05')) dates(d);
	`);
	await db.query("set role engine");
});
after(cleanup);

test("the partner read orders latest syncs by source and includes failed or sign-in status", async () => {
	assert.equal((await app.request(path, {}, bindings)).status, 401);
	const response = await authenticated.request(path, {}, bindings);
	assert.equal(response.status, 200);
	const { syncs } = statusShape.parse(await response.json());
	assert.deepEqual(
		syncs.filter(({ owner }) => owner === null),
		[
			{
				source: "linkedin_chrome",
				run_on: "2027-01-03",
				started_at: "2027-01-03T12:30:00+00:00",
				finished_at: "2027-01-03T12:31:00+00:00",
				outcome: "needs_sign_in",
				posts_read: 0,
				error: null,
				owner: null,
			},
			{
				source: "meta_insights",
				run_on: "2027-01-03",
				started_at: "2027-01-03T12:00:00+00:00",
				finished_at: "2027-01-03T12:01:00+00:00",
				outcome: "partial",
				posts_read: 2,
				error: null,
				owner: null,
			},
		],
	);
});

test("the migration refuses an unknown outcome and duplicate source/date", async () => {
	const insert = (day: string, outcome: string) =>
		db.query(
			`
		insert into metric_sync (source, run_on, started_at, finished_at, outcome, posts_read)
		values ('meta_insights', $1, '2027-01-04T12:00Z', '2027-01-04T12:01Z', $2, 0)
	`,
			[day, outcome],
		);
	await assert.rejects(insert("2027-01-04", "unexpected"), {
		constraint: "metric_sync_outcome_check",
	});
	await assert.rejects(insert("2027-01-03", "ok"), {
		code: "23505",
	});
});

test("sync status returns the latest run and name for each partner", async () => {
	const response = await authenticated.request(path, {}, bindings);
	assert.equal(response.status, 200);
	const { syncs } = statusShape.parse(await response.json());
	assert.deepEqual(
		syncs.map(({ source, owner, run_on }) => [source, owner, run_on]),
		[
			[
				"linkedin_chrome",
				{
					id: "00000000-0000-4000-8000-000000000001",
					slug: "partner_a",
					name: "Example Partner",
				},
				"2027-01-05",
			],
			[
				"linkedin_chrome",
				{
					id: "00000000-0000-4000-8000-000000000002",
					slug: "partner_b",
					name: "Example Second Partner",
				},
				"2027-01-05",
			],
			["linkedin_chrome", null, "2027-01-03"],
			["meta_insights", null, "2027-01-03"],
		],
	);
});
