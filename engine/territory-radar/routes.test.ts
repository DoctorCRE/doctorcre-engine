import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import type {
	RadarFeed,
	RadarSnapshot,
	RadarStateResponse,
} from "../../shared/territory-radar.ts";
import type { NextSaveEnv } from "../next-door.ts";
import { copyTest } from "../test-copy.ts";
import { partnerApi } from "../worker.ts";
import { runTerritoryRadar } from "./delivery.ts";
import { territoryRadar } from "./routes.ts";

const a = "00000000-0000-4000-8000-000000000101";
const b = "00000000-0000-4000-8000-000000000102";
const item = "00000000-0000-4000-8000-000000000201";
const second = "00000000-0000-4000-8000-000000000202";
const feed = "/territory-radar";

const stateRequest = (state: unknown, partner = "example_a") => ({
	method: "POST",
	headers: { "X-Test-Partner": partner, "content-type": "application/json" },
	body: JSON.stringify({ state }),
});

test("each partner route has the pinned unauthenticated response", async () => {
	for (const response of [
		await territoryRadar.request(feed, {}, {}),
		await territoryRadar.request(`${feed}/snapshot`, {}, {}),
		await territoryRadar.request(
			`${feed}/items/${item}/state`,
			stateRequest("watching"),
			{},
		),
	]) {
		assert.equal(response.status, 422);
		assert.deepEqual(await response.json(), { error: "unauthenticated" });
	}
});

test("partner feed, state and snapshot share the week and keep partner choices private", async (t) => {
	const fresh = copyTest();
	t.after(fresh.cleanup);
	await fresh.setup();
	const { db } = fresh;
	await db.query(`
		set engine.job = 'territory_radar';
		insert into party (id, kind, name) values
			('${a}', 'person', 'Example A'), ('${b}', 'person', 'Example B');
		insert into app_user (id, slug, is_account_partner) values
			('${a}', 'example_a', true), ('${b}', 'example_b', true);
		with posted as (
			insert into territory_radar_run (run_key, collector_version, started_at, finished_at, request_hash, items_received)
			values (gen_random_uuid(), 'example', '2027-01-04T02:00Z', '2027-01-04T02:40Z', repeat('b', 64), 2)
			returning id
		)
		insert into territory_radar_item (id, fingerprint, story_key, source_id, first_run_id, last_run_id,
			external_id, corridor, jurisdiction, category, stage, signal_tier, confidence, relevance, title,
			summary, source_url, source_name, detected_at, updated_at)
		select entry.id, repeat(entry.letter, 64), repeat(entry.letter, 64), 'civicclerk-escambiacofl',
			posted.id, posted.id, entry.letter, entry.corridor, 'Example County', entry.category,
			'filed', 1, entry.confidence, entry.relevance, entry.title, 'Sample development',
			'https://records.example.test/example', 'Example County', '2027-01-04T02:10:00.123456Z', now()
		from posted cross join (values
			('${item}'::uuid, 'a', 'pensacola', 'medical', 'official', 80, 'Clinic on First Road'),
			('${second}'::uuid, 'b', 'mobile', 'office', 'reported', 30, 'Example Tower')
		) entry(id, letter, corridor, category, confidence, relevance, title)`);
	const binding = { connectionString: fresh.connectionString };
	const env = { DATABASE: binding, DATABASE_WRITER: binding };
	const app = new Hono<NextSaveEnv>();
	app.use("*", async (c, next) => {
		const slug = c.req.header("X-Test-Partner") ?? "example_a";
		c.set("partner", { slug, display: slug });
		await next();
	});
	app.route("/", partnerApi);
	const get = (path: string, partner = "example_a") =>
		app.request(
			`/api/engine${path}`,
			{ headers: { "X-Test-Partner": partner } },
			env,
		);
	const state = (value: unknown, id = item) =>
		app.request(
			`/api/engine${feed}/items/${id}/state`,
			stateRequest(value),
			env,
		);

	const first = await (await get(`${feed}?limit=1`)).json<RadarFeed>();
	assert.equal(first.items[0]?.id, second);
	assert.ok(first.next_before);
	const page = await (
		await get(`${feed}?limit=1&before=${encodeURIComponent(first.next_before)}`)
	).json<RadarFeed>();
	assert.equal(page.items[0]?.id, item);
	assert.equal(page.next_before, null);
	for (const filter of [
		"corridor=pensacola",
		"category=medical",
		"confidence=official",
		"q=clinic+rd",
	]) {
		const { items } = await (await get(`${feed}?${filter}`)).json<RadarFeed>();
		assert.deepEqual(
			items.map(({ id }) => id),
			[item],
			filter,
		);
	}
	for (const [path, error] of [
		[`${feed}?limit=101`, "invalid_query"],
		[`${feed}?before=invalid`, "invalid_query"],
		[`${feed}/snapshot?week_of=2027-01-05`, "invalid_query"],
		[`${feed}/snapshot?week_of=2027-02-30`, "invalid_query"],
		[`${feed}/snapshot`, "not_found"],
	] as const) {
		const response = await get(path);
		assert.equal(response.status, error === "not_found" ? 404 : 400);
		assert.deepEqual(await response.json(), { error });
	}
	const invalid = await state("starred");
	assert.equal(invalid.status, 400);
	assert.deepEqual(await invalid.json(), { error: "invalid_state" });
	for (const id of ["bad-id", "00000000-0000-4000-8000-000000000999"]) {
		const response = await state("watching", id);
		assert.equal(response.status, 404);
		assert.deepEqual(await response.json(), { error: "not_found" });
	}
	assert.deepEqual(await (await state(null)).json(), {
		item_id: item,
		state: null,
		updated_at: null,
	});
	const watch = await (await state("watching")).json<RadarStateResponse>();
	assert.equal(watch.state, "watching");
	assert.deepEqual(
		await (await state("watching")).json<RadarStateResponse>(),
		watch,
	);
	assert.equal(
		(await (await state("pinned")).json<RadarStateResponse>()).state,
		"pinned",
	);

	await runTerritoryRadar(
		{
			...env,
			PARTNER_APP_ORIGIN: "https://app.example.test",
			PORTAL_MAIL: {
				async send() {
					return { messageId: "example" };
				},
			},
		},
		new Date("2027-01-04T12:30:00Z"),
	);
	await db.query(
		"update territory_radar_item set title = 'New name' where id = $1",
		[item],
	);
	assert.equal(
		(await (await state("dismissed")).json<RadarStateResponse>()).state,
		"dismissed",
	);
	const active = await (await get(feed)).json<RadarFeed>();
	assert.deepEqual(
		active.items.map(({ id }) => id),
		[second],
	);
	assert.equal(
		(await (await get(`${feed}?state=dismissed`)).json<RadarFeed>()).items[0]
			?.my_state,
		"dismissed",
	);
	assert.equal(
		(await (await get(feed, "example_b")).json<RadarFeed>()).items[1]?.my_state,
		null,
	);
	assert.deepEqual(
		(await (await get(`${feed}/snapshot`)).json<RadarSnapshot>()).top.map(
			({ item_id }: { item_id: string }) => item_id,
		),
		[second],
	);
	const other = await (
		await get(`${feed}/snapshot?week_of=2027-01-04`, "example_b")
	).json<RadarSnapshot>();
	assert.equal(other.top[0]?.title, "Clinic on First Road");
	assert.equal(other.top[0]?.my_state, null);
	assert.deepEqual(await (await state(null)).json(), {
		item_id: item,
		state: null,
		updated_at: null,
	});
});
