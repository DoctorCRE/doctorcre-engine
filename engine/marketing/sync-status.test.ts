import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import type { DatabaseEnv } from "../reader.ts";
import { copyTest, readSchema } from "../test-copy.ts";
import app, { partnerApi } from "../worker.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const bindings = { DATABASE: { connectionString } };
const path = "/api/engine/marketing/syncs";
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
});
after(cleanup);

test("the partner read orders latest syncs by source and includes failed or sign-in status", async () => {
	assert.equal((await app.request(path, {}, bindings)).status, 401);
	const response = await authenticated.request(path, {}, bindings);
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), {
		syncs: [
			{
				source: "linkedin_chrome",
				run_on: "2027-01-03",
				started_at: "2027-01-03T12:30:00+00:00",
				finished_at: "2027-01-03T12:31:00+00:00",
				outcome: "needs_sign_in",
				posts_read: 0,
				error: null,
			},
			{
				source: "meta_insights",
				run_on: "2027-01-03",
				started_at: "2027-01-03T12:00:00+00:00",
				finished_at: "2027-01-03T12:01:00+00:00",
				outcome: "partial",
				posts_read: 2,
				error: null,
			},
		],
	});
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
		constraint: "metric_sync_pkey",
	});
});
