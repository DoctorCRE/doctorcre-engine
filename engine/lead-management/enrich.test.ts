import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import { pendingContactEnrichmentSchema } from "../../shared/lead-management.ts";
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

test("worked leads use linked website evidence, recheck holds and keep the attempt on the candidate", async (t) => {
	const database = copyTest();
	t.after(database.cleanup);
	await database.setup();
	await database.db.query(`
		set engine.job = 'lead_radar';
		insert into role (slug, label) values ('lead', 'Lead'), ('client', 'Client') on conflict do nothing;
		insert into stage (role, slug, label) values ('lead', 'new', 'New'),
			('lead', 'archived', 'Archived') on conflict do nothing;
		insert into how_found (slug, label) values ('public_records', 'Public records') on conflict do nothing;
		insert into party (name, kind) values ('Example Partner', 'person');
		insert into app_user (id, slug) select id, 'example_partner' from party where name = 'Example Partner';
		select set_config('engine.user_id', id::text, false) from party where name = 'Example Partner';
		insert into party (name, kind, city, how_found)
		select k, 'person', 'Example City', 'public_records' from unnest(array[
			'website', 'alias', 'empty', 'invalid', 'held-late', 'held-address', 'cooled',
			'archived', 'primary', 'client', 'consumer', 'conflicting', 'unlinked'
		]) fixture(k);
		insert into party_role (party_id, role, stage)
		select id, 'lead', 'new'
		from party where name <> 'Example Partner';
		set engine.job = '';
		insert into lead_stage_move (party_id, from_stage, to_stage, strength, reason)
		select id, 'new', 'archived', 'strong', 'Example archive' from party where name = 'archived';
		set engine.job = 'lead_radar';
		insert into party_role (party_id, role) select id, 'client' from party where name = 'client';
		insert into client (party_id) select id from party where name = 'client';
		insert into candidate (source, source_key, source_row, name, qualification, status, promoted_party_id)
		select 'nppes-weekly', name, jsonb_build_object('state', 'FL', 'phone', '850-555-0183',
			'website_url', case when name not in ('alias', 'consumer', 'conflicting') then 'https://practice.example.test/' end),
			name, 'Example', 'promoted', id from party where name not in ('Example Partner', 'unlinked');
		insert into candidate (source, source_key, source_row, name, qualification, status, promoted_party_id)
		select 'nppes-weekly', 'conflicting-capture', '{"email":"two@another.test"}', name, 'Example', 'promoted', id
		from party where name = 'conflicting';
		insert into party_email (party_id, address, label, is_primary)
		select p.id, a.address, 'work', p.name = 'primary'
		from party p join (values
			('alias', 'clinician@practice.example.test'), ('primary', 'existing@practice.example.test'),
			('conflicting', 'one@practice.example.test')
		) a(name, address) using (name);
		insert into party_email (party_id, address, label)
		select id, 'fixture-' || id || '@' || 'gmail.com', 'work' from party where name = 'consumer';
		insert into candidate_signal (candidate_id, source_id, signal_kind, signal_date, summary)
		select id, 'practice-website', 'contact_enriched',
			current_date - case when source_key = 'cooled' then 90 else 91 end, 'Example check'
		from candidate where source_key in ('cooled', 'empty');
	`);
	const { rows } = await database.db.query<{
		name: string;
		party_id: string;
		candidate_id: string | null;
	}>(`
		select p.name, p.id as party_id, c.id as candidate_id
		from party p left join candidate c on c.promoted_party_id = p.id
	`);
	const byName = new Map(rows.map(({ name, ...target }) => [name, target]));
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
	const pending = async (limit = 50) => {
		const response = await app.request(
			`/jobs/lead-radar/enrich/pending?limit=${limit}`,
			{ headers },
			env,
		);
		assert.equal(response.status, 200, await response.clone().text());
		return pendingContactEnrichmentSchema.parse(await response.json())
			.worked_leads;
	};
	const leads = await pending();
	assert.equal((await pending(1)).length, 1);
	assert.deepEqual(leads.map(({ name }) => name).sort(), [
		"alias",
		"empty",
		"held-address",
		"held-late",
		"invalid",
		"website",
	]);
	assert.deepEqual(
		leads.find(({ name }) => name === "alias"),
		{
			...byName.get("alias"),
			name: "alias",
			city: "Example City",
			state: "FL",
			phone: "850-555-0183",
			website_url: null,
			email_domains: ["practice.example.test"],
		},
	);
	await database.db.query(`
		insert into do_not_contact (party_id, reason)
		select id, 'Example opt-out' from party where name in ('held-late', 'Example Partner');
		insert into party_email (party_id, address, label)
		select id, 'held-address@practice.example.test', 'work' from party where name = 'Example Partner';
	`);
	const website_url = "https://practice.example.test/";
	const item = (
		name: string,
		status: "verified" | "mx_ok" | "invalid" | null = "verified",
	) => {
		const target = byName.get(name);
		assert.ok(target);
		const email = status
			? `${name === "alias" ? "clinician" : name}@practice.example.test`
			: null;
		return {
			...target,
			email,
			website_url,
			found_on_url: email && `${website_url}contact`,
			check: email && {
				email,
				status,
				provider: "millionverifier",
				checked_at: "2026-12-11T10:00:00Z",
			},
		};
	};
	const body = JSON.stringify({
		schema_version: LEAD_RADAR_ENRICH_VERSION,
		items: [
			item("website"),
			item("alias", "mx_ok"),
			item("empty", null),
			item("invalid", "invalid"),
			item("held-late"),
			item("held-address"),
			item("archived"),
			item("cooled"),
			item("primary"),
			item("unlinked"),
			{
				...item("conflicting"),
				candidate_id: byName.get("website")?.candidate_id,
			},
		],
	});
	const save = async () => {
		const response = await app.request(
			"/jobs/lead-radar/enrich",
			{ method: "POST", headers, body },
			env,
		);
		assert.equal(response.status, 200, await response.clone().text());
		return response.json();
	};
	assert.deepEqual(await save(), { enriched: 6, updated: 3, skipped: 5 });
	assert.deepEqual(await save(), { enriched: 0, updated: 0, skipped: 11 });
	assert.deepEqual(await pending(), []);
	assert.deepEqual(
		(
			await database.db.query(`
		select p.name, a.address, ch.status from party p join party_email a on a.party_id = p.id
		join candidate_email_check ch on ch.email = a.address where a.is_primary order by p.name
	`)
		).rows,
		[
			{
				name: "alias",
				address: "clinician@practice.example.test",
				status: "mx_ok",
			},
			{
				name: "unlinked",
				address: "unlinked@practice.example.test",
				status: "verified",
			},
			{
				name: "website",
				address: "website@practice.example.test",
				status: "verified",
			},
		],
	);
	assert.deepEqual(
		(
			await database.db.query(`
		select c.source_key, s.source_url from candidate c join candidate_signal s on s.candidate_id = c.id
		where s.signal_date = current_date order by c.source_key
	`)
		).rows,
		[
			{ source_key: "alias", source_url: `${website_url}contact` },
			{ source_key: "empty", source_url: website_url },
			{ source_key: "held-address", source_url: `${website_url}contact` },
			{ source_key: "invalid", source_url: `${website_url}contact` },
			{ source_key: "website", source_url: `${website_url}contact` },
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
