import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { centralDate } from "../../studio/marketing/intake.ts";
import { territorySignalsResponse } from "../../studio/marketing/signals.ts";
import { doorTest } from "../test-door.ts";
import app from "../worker.ts";
import { marketingTerritorySignals } from "./territory-signals.ts";

const { db, setup, cleanup, readerUrl } = doorTest();
const id = (n: number) =>
	`24750000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const today = centralDate.format(new Date());
const daysAgo = (days: number) =>
	new Date(Date.parse(today) - days * 86_400_000).toISOString().slice(0, 10);
const readerOnly = { DATABASE: { connectionString: readerUrl } };

before(async () => {
	await setup();
	await db.query(`
		begin;
		set local engine.job = 'territory_radar';
		insert into party (id, kind, name) values
			('${id(1)}', 'person', 'Example A'), ('${id(2)}', 'person', 'Example B'),
			('${id(3)}', 'person', 'Example Reviewer');
		insert into app_user (id, slug, is_account_partner) values
			('${id(1)}', 'partner_a', true), ('${id(2)}', 'partner_b', true),
			('${id(3)}', 'reviewer', default);
		insert into territory_radar_run (id, run_key, collector_version, started_at, finished_at, request_hash, items_received)
		values ('${id(4)}', gen_random_uuid(), 'example', now(), now(), repeat('b', 64), 6);
		insert into territory_radar_item (id, fingerprint, story_key, source_id, first_run_id, last_run_id,
			external_id, corridor, jurisdiction, category, stage, signal_tier, confidence, relevance, title,
			summary, location_text, source_url, source_name, detected_at, updated_at)
		select entry.id, repeat(entry.letter, 64), repeat(entry.story, 64), 'civicclerk-escambiacofl',
			'${id(4)}', '${id(4)}', entry.letter, entry.corridor, 'Example County', entry.category,
			entry.stage, 1, 'official', entry.relevance, entry.title, entry.summary, entry.location,
			entry.url, 'Example County meetings', entry.detected_at::timestamptz, now()
		from (values
			('${id(10)}'::uuid, 'a', 'a', 'pensacola', 'medical', 'filed', 90, 'Example Clinic site plan',
				'', 'Example Road corridor', 'http://records.example.test/clinic', '${daysAgo(2)}T18:00:00Z'),
			('${id(11)}'::uuid, 'b', 'b', 'mobile', 'office', 'approved', 50, 'Example Tower',
				'  ', null, 'https://records.example.test/tower', '${daysAgo(1)}T18:00:00Z'),
			('${id(12)}'::uuid, 'c', 'c', 'bay', 'retail', 'withdrawn', 99, 'Withdrawn Example Plaza',
				'Withdrawn', null, 'https://records.example.test/plaza', '${daysAgo(1)}T18:00:00Z'),
			('${id(13)}'::uuid, 'd', 'd', 'okaloosa', 'retail', 'filed', 70, 'Older Example Shops',
				'Older filing', null, 'https://records.example.test/shops', '${daysAgo(20)}T18:00:00Z'),
			('${id(14)}'::uuid, 'e', 'a', 'pensacola', 'medical', 'filed', 80, 'Dismissed Example Clinic',
				'Dismissed by one partner', null, 'https://records.example.test/dismissed', '${daysAgo(3)}T18:00:00Z'),
			('${id(15)}'::uuid, 'f', 'f', 'dothan', 'medical', 'filed', 95, 'Future Example Clinic',
				'Not detected yet', null, 'https://records.example.test/future', (now() + interval '1 day')::text)
		) entry(id, letter, story, corridor, category, stage, relevance, title, summary, location, url, detected_at);
		insert into territory_radar_partner_state (item_id, user_id, state, updated_at)
		values ('${id(14)}', '${id(1)}', 'dismissed', now()), ('${id(11)}', '${id(2)}', 'watching', now());
		commit;
	`);
});
after(cleanup);

const signal = (
	corridor: string,
	corridor_label: string,
	fields: Record<string, unknown>,
) => ({
	corridor,
	corridor_label,
	jurisdiction: "Example County",
	source_name: "Example County meetings",
	signal_tier: 1,
	confidence: "official",
	...fields,
});
const clinic = signal("pensacola", "Pensacola · Escambia", {
	story_key: "a".repeat(64),
	category: "medical",
	stage: "filed",
	relevance: 90,
	title: "Example Clinic site plan",
	summary: "Example Road corridor",
	source_url: "http://records.example.test/clinic",
	detected_at: `${daysAgo(2)}T18:00:00Z`,
});
const dismissed = signal("pensacola", "Pensacola · Escambia", {
	story_key: "a".repeat(64),
	category: "medical",
	stage: "filed",
	relevance: 80,
	title: "Dismissed Example Clinic",
	summary: "Dismissed by one partner",
	source_url: "https://records.example.test/dismissed",
	detected_at: `${daysAgo(3)}T18:00:00Z`,
});
const shops = signal(
	"okaloosa",
	"Fort Walton Beach · Destin · Niceville · Crestview",
	{
		story_key: "d".repeat(64),
		category: "retail",
		stage: "filed",
		relevance: 70,
		title: "Older Example Shops",
		summary: "Older filing",
		source_url: "https://records.example.test/shops",
		detected_at: `${daysAgo(20)}T18:00:00Z`,
	},
);
const tower = signal("mobile", "Mobile", {
	story_key: "b".repeat(64),
	category: "office",
	stage: "approved",
	relevance: 50,
	title: "Example Tower",
	summary: "Example County",
	source_url: "https://records.example.test/tower",
	detected_at: `${daysAgo(1)}T18:00:00Z`,
});

async function read(query: string) {
	const response = await marketingTerritorySignals.request(
		`/territory-signals?${query}`,
		{},
		readerOnly,
	);
	assert.equal(response.headers.get("Cache-Control"), "private, no-store");
	return { status: response.status, body: await response.json() };
}

test("territory signal reads refuse bad dates and owners", async () => {
	for (const date of [
		"",
		"2026-02-30",
		"2026-2-03",
		daysAgo(-1),
		daysAgo(32),
	]) {
		const response = await marketingTerritorySignals.request(
			`/territory-signals?since=${date}`,
		);
		assert.equal(response.status, 400);
		assert.equal(response.headers.get("Cache-Control"), "private, no-store");
		assert.deepEqual(await response.json(), { error: "invalid_since" });
	}
	for (const owner of [
		"owner=",
		"owner=%20",
		"owner=partner_a&owner=partner_b",
		"owner=nobody",
		"owner=reviewer",
	])
		assert.deepEqual(await read(`since=${daysAgo(14)}&${owner}`), {
			status: 400,
			body: { error: "unknown_owner" },
		});
	assert.equal(
		(
			await app.request(
				`/intake/territory-signals?since=${daysAgo(14)}`,
				{},
				{
					...readerOnly,
					ACCESS_TEAM_DOMAIN: "https://2475-access.example.invalid",
					INTAKE_ACCESS_AUD: "example-intake-2475",
				},
			)
		).status,
		401,
	);
});

test("the engine reader returns live, undismissed signals in the lookback window", async () => {
	const two = await read(`since=${daysAgo(14)}&owner=partner_a`);
	assert.equal(two.status, 200);
	assert.deepEqual(territorySignalsResponse.parse(two.body), two.body);
	assert.deepEqual(two.body, { signals: [clinic, tower] });
	assert.deepEqual(await read(`since=${daysAgo(14)}&owner=partner_b`), {
		status: 200,
		body: { signals: [clinic, dismissed, tower] },
	});
	assert.deepEqual(await read(`since=${daysAgo(25)}`), {
		status: 200,
		body: { signals: [clinic, dismissed, shops, tower] },
	});
});
