import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import {
	LEAD_RADAR_ENRICH_VERSION,
	LEAD_RADAR_INGEST_VERSION,
} from "../../shared/lead-management-wire.ts";
import { leadRadarClient } from "../../studio/lead-radar/engine-client.ts";
import { jobStamp, type NextSaveEnv } from "../next-door.ts";
import { copyTest } from "../test-copy.ts";
import { leadManagementJobs } from "./jobs.ts";

test("website jobs add checked email and remember completed attempts", async (t) => {
	const database = copyTest();
	t.after(database.cleanup);
	await database.setup();
	const { rows } = await database.db
		.query<{ id: string; source_key: string }>(`
		set engine.job = 'lead_radar'
	`)
		.then(() =>
			database.db.query<{ id: string; source_key: string }>(`
		insert into candidate (source, source_key, source_row, name, qualification, status, reason)
		select 'nppes-weekly', k, jsonb_build_object('website_url', scheme || '://practice.example.test',
				'phone', case when k = 'held-stale' then '850-555-0141' end),
			'Example ' || k, 'Example', case when k = 'reviewed' then 'suppressed' else 'unreviewed' end,
			case when k = 'reviewed' then 'existing_party' end
		from (values ('found', 'https'), ('empty', 'https'), ('invalid', 'https'), ('reviewed', 'https'), ('plain', 'http'), ('held-stale', 'https'), ('client-match', 'https')) f(k, scheme)
		returning id, source_key
	`),
		);
	const byKey = new Map(rows.map(({ id, source_key }) => [source_key, id]));
	const app = new Hono<NextSaveEnv>()
		.use("*", jobStamp)
		.route("/jobs", leadManagementJobs);
	const env = {
		DATABASE_WRITER: { connectionString: database.connectionString },
	};
	const headers = {
		"Engine-Job": "lead_radar",
		"Content-Type": "application/json",
	};
	const pending = async () => {
		const response = await app.request(
			"/jobs/lead-radar/enrich/pending?limit=50",
			{ headers },
			env,
		);
		assert.equal(response.status, 200, await response.clone().text());
		return (await response.json<{ candidates: { id: string }[] }>()).candidates
			.map(({ id }) => id)
			.sort();
	};
	assert.deepEqual(
		await pending(),
		["found", "empty", "invalid", "held-stale", "client-match"]
			.map((key) => byKey.get(key))
			.sort(),
	);
	await database.db.query(`
		insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
		insert into role (slug, label) values ('client', 'Client') on conflict do nothing;
		insert into party (name, kind, how_found) values
			('Example Staff', 'person', 'referral'), ('Example Held Clinic', 'company', 'referral'),
			('Example Client', 'company', 'referral');
		insert into party_phone (party_id, number, label)
		select id, '+18505550141', 'work' from party where name = 'Example Staff';
		insert into party_company (person_id, company_id)
		select person.id, firm.id from party person, party firm
		where person.name = 'Example Staff' and firm.name = 'Example Held Clinic';
		insert into do_not_contact (party_id, reason)
		select id, 'Example opt-out' from party where name = 'Example Held Clinic';
		insert into party_role (party_id, role) select id, 'client' from party where name = 'Example Client';
		insert into client (party_id) select id from party where name = 'Example Client';
		insert into party_email (party_id, address, label)
		select id, 'client-match@practice.example.test', 'work' from party where name = 'Example Client';
	`);
	assert.ok(!(await pending()).includes(byKey.get("held-stale") ?? ""));
	const post = (value: unknown) =>
		app.request(
			"/jobs/lead-radar/enrich",
			{ method: "POST", headers, body: JSON.stringify(value) },
			env,
		);
	assert.deepEqual(await (await post({})).json(), {
		error: "invalid_enrichment",
	});
	const website_url = "https://practice.example.test";
	const contact = (key: string, status: "verified" | "invalid" | null) => {
		const email = status && `${key}@practice.example.test`;
		return {
			candidate_id: byKey.get(key) ?? crypto.randomUUID(),
			website_url,
			email,
			found_on_url: email && `${website_url}/contact`,
			check: status && {
				email,
				status,
				provider: "millionverifier",
				checked_at: "2026-12-11T10:00:00Z",
			},
		};
	};
	const payload = {
		schema_version: LEAD_RADAR_ENRICH_VERSION,
		items: [
			contact("found", "verified"),
			contact("empty", null),
			contact("invalid", "invalid"),
			contact("held-stale", "verified"),
			contact("client-match", "verified"),
			contact("reviewed", "verified"),
			contact("missing", null),
		],
	};
	const result = await post(payload);
	assert.equal(result.status, 200, await result.clone().text());
	assert.deepEqual(await result.json(), {
		enriched: 5,
		updated: 3,
		skipped: 2,
	});
	assert.equal((await post(payload)).status, 200);
	assert.deepEqual(await pending(), []);
	const { rows: blocked } = await database.db.query(`
		select source_key, status, reason, source_row->>'email' as email from candidate
		where source_key in ('client-match', 'held-stale') order by source_key
	`);
	assert.deepEqual(blocked, [
		{
			source_key: "client-match",
			status: "suppressed",
			reason: "existing_party",
			email: "client-match@practice.example.test",
		},
		{
			source_key: "held-stale",
			status: "suppressed",
			reason: "do_not_contact",
			email: "held-stale@practice.example.test",
		},
	]);
	assert.deepEqual(
		(
			await database.db.query(`
		select c.source_key, c.action_channel, ch.status,
			(select count(*)::int from candidate_signal s where s.candidate_id = c.id) as signals
		from candidate c left join candidate_email_check ch on ch.email = c.source_row->>'email'
		where c.source_key in ('found', 'empty', 'invalid') order by c.source_key
	`)
		).rows,
		[
			{
				source_key: "empty",
				action_channel: "research",
				status: null,
				signals: 1,
			},
			{
				source_key: "found",
				action_channel: "email",
				status: "verified",
				signals: 1,
			},
			{
				source_key: "invalid",
				action_channel: "research",
				status: null,
				signals: 1,
			},
		],
	);
});

test("job sources formats saved last_ok_at as UTC ISO-8601 for the Studio client", async (t) => {
	const database = copyTest();
	t.after(database.cleanup);
	await database.setup();
	const app = new Hono<NextSaveEnv>()
		.use("*", jobStamp)
		.route("/jobs", leadManagementJobs);
	const env = {
		DATABASE_WRITER: { connectionString: database.connectionString },
	};
	const client = leadRadarClient(
		{
			ENGINE_ORIGIN: "https://engine.example.test",
			ENGINE_ACCESS_CLIENT_ID: "fixture-client-id",
			ENGINE_ACCESS_CLIENT_SECRET: "fixture-client-secret",
		},
		(input, init) => {
			const url = new URL(
				typeof input === "string"
					? input
					: input instanceof URL
						? input.href
						: input.url,
			);
			const headers = new Headers(init?.headers);
			headers.set("Engine-Job", "lead_radar");
			return Promise.resolve(
				app.request(`${url.pathname}${url.search}`, { ...init, headers }, env),
			);
		},
		async () => {},
	);
	await client.ingest({
		schema_version: LEAD_RADAR_INGEST_VERSION,
		source_id: "nppes-weekly",
		run_key: crypto.randomUUID(),
		started_at: "2026-12-14T02:29:00Z",
		finished_at: "2026-12-14T02:30:00Z",
		items: [
			{
				source_key: "nppes:1234567893",
				source_row: { npi: "1234567893", state: "FL", zip: "32501" },
				name: "Example Provider",
				qualification: "New NPPES provider",
				estimated_lease_on: null,
				lease_estimate_source: null,
				signals: [],
			},
		],
	});
	assert.equal(await client.lastOkAt("nppes-weekly"), "2026-12-14T02:30:00Z");
});
