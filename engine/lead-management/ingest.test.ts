import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { Hono } from "hono";
import { sql } from "kysely";
import {
	LEAD_RADAR_INGEST_VERSION,
	type LeadRadarIngest,
	leadRadarIngestSchema,
} from "../../shared/lead-management.ts";
import type { SourceHealth } from "../../shared/source-health.ts";
import { nextTransaction } from "../next-connection.ts";
import { jobStamp, type NextSaveEnv } from "../next-door.ts";
import { copyTest } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { ingestLeadRadar } from "./ingest.ts";
import { leadManagementJobs } from "./jobs.ts";

const payload = {
	schema_version: LEAD_RADAR_INGEST_VERSION,
	run_key: "00000000-0000-4000-8000-000000002705",
	source_id: "nppes-weekly",
	started_at: "2026-12-11T10:00:00Z",
	finished_at: "2026-12-11T10:10:00Z",
	items: ["new", "dnc", "existing"].map((key) => ({
		source_key: key,
		source_row: { email: `${key}@example.test`, play_category: "associate" },
		name: `Example ${key}`,
		qualification: "Example provider",
		estimated_lease_on: null,
		lease_estimate_source: null,
		signals: [
			{
				signal_kind: "provider_created",
				signal_date: null,
				summary: "Example capture",
				source_url: null,
				payload: {},
			},
		],
	})),
};

test("lead radar jobs require their own job stamp", async () => {
	const app = new Hono<NextSaveEnv>()
		.use("*", jobStamp)
		.route("/jobs", leadManagementJobs);
	assert.equal(
		(
			await app.request(
				"/jobs/lead-radar/sources",
				{ headers: { "Engine-Job": "mail_capture" } },
				{},
			)
		).status,
		403,
	);
	assert.equal(
		(
			await app.request(
				"/jobs/lead-outreach/due",
				{ headers: { "Engine-Job": "lead_outreach" } },
				{},
			)
		).status,
		403,
	);
});

test("ingest serializes replay, preserves decisions and provenance, and suppresses known contacts", async (t) => {
	const database = copyTest();
	t.after(database.cleanup);
	await database.setup();
	await database.db.query(`
		set engine.job = 'lead_radar';
		with contacts as (
			insert into party (name, kind) values ('Example DNC', 'person'), ('Example Existing', 'person')
			returning name, id
		)
		insert into party_email (party_id, address, label)
		select id, case when name = 'Example DNC' then 'dnc@example.test' else 'existing@example.test' end, 'work' from contacts;
		insert into do_not_contact (party_id, reason) select id, 'Example opt-out' from party where name = 'Example DNC';
	`);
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
	const post = (path: string, value: unknown) =>
		app.request(
			`/jobs/lead-radar/${path}`,
			{ method: "POST", headers, body: JSON.stringify(value) },
			env,
		);
	const get = (path: string) =>
		app.request(`/jobs/lead-radar/${path}`, { headers }, env);

	const done = await Promise.all([
		post("ingest", payload),
		post("ingest", payload),
	]);
	for (const result of done)
		assert.equal(result.status, 200, await result.clone().text());
	const receipts = await Promise.all(
		done.map((result) =>
			result.json<{
				run_id: string;
				replayed: boolean;
				signals_added: number;
			}>(),
		),
	);
	assert.equal(receipts[0]?.run_id, receipts[1]?.run_id);
	assert.deepEqual(receipts.map(({ replayed }) => replayed).sort(), [
		false,
		true,
	]);
	assert.equal(receipts[0]?.signals_added, 3);
	assert.equal((await post("ingest", { ...payload, items: [] })).status, 409);
	assert.deepEqual(
		(
			await database.db.query(
				"select source_key, status, reason from candidate order by source_key",
			)
		).rows,
		[
			{ source_key: "dnc", status: "suppressed", reason: "do_not_contact" },
			{
				source_key: "existing",
				status: "suppressed",
				reason: "existing_party",
			},
			{ source_key: "new", status: "unreviewed", reason: null },
		],
	);

	const candidates = await get("email-checks/pending?limit=50");
	assert.deepEqual(await candidates.json(), { emails: ["new@example.test"] });
	const checks = await post("email-checks", {
		checks: [
			{
				email: "new@example.test",
				status: "verified",
				provider: "example",
				checked_at: "2026-12-11T10:15:00Z",
				mx_host: null,
				reason: null,
			},
		],
	});
	assert.equal(checks.status, 200, await checks.clone().text());
	assert.deepEqual(await (await get("email-checks/pending?limit=50")).json(), {
		emails: [],
	});

	const refreshed = await post("ingest", {
		...payload,
		run_key: "00000000-0000-4000-8000-000000002706",
		items: payload.items.map((item) => ({
			...item,
			name: "Example Refreshed",
		})),
	});
	assert.equal(refreshed.status, 200, await refreshed.clone().text());
	const { items_new, items_updated, signals_added } = await refreshed.json<{
		items_new: number;
		items_updated: number;
		signals_added: number;
	}>();
	assert.deepEqual(
		{ items_new, items_updated, signals_added },
		{
			items_new: 0,
			items_updated: 1,
			signals_added: 0,
		},
	);
	const sources = await (await get("sources")).json<{
		sources: { id: string; items_last_run: number }[];
	}>();
	assert.equal(
		sources.sources.find(({ id }) => id === "nppes-weekly")?.items_last_run,
		3,
	);

	await database.db.query(`
		insert into candidate (source, source_key, source_row, name, qualification, estimated_lease_on, lease_estimate_source)
		values
			('fixture-pool', 'fx-lease', '{"address":"100 Example Way","phone":"850-555-0199","county":"Escambia"}'::jsonb,
				'Example Family Clinic', 'Lease renewal', '2027-03-01', 'Fixture'),
			('fixture-pool', 'fx-typo', '{"email":"kim..typo@example.test","segment":"ASSOCIATE — DENTAL"}'::jsonb,
				'Example Typo DDS', 'Associate', null, null);
	`);
	const deduped = await post("ingest", {
		schema_version: LEAD_RADAR_INGEST_VERSION,
		run_key: "00000000-0000-4000-8000-000000002707",
		source_id: "costar-lease-csv",
		started_at: "2026-12-11T11:00:00Z",
		finished_at: "2026-12-11T11:01:00Z",
		items: [
			{
				source_key: "costar:example-family-clinic|100-example-way",
				source_row: {
					address: "100 Example Way",
					phone: "850-555-0199",
					county: null,
				},
				name: "Example Family Clinic",
				qualification: "T1 lease event",
				estimated_lease_on: "2027-03-01",
				lease_estimate_source: "CoStar lease-event estimate, month precision",
				signals: [
					{
						signal_kind: "lease_event",
						signal_date: "2027-03-01",
						summary: "Lease expires about 2027-03",
						source_url: null,
						payload: {},
					},
				],
			},
		],
	});
	assert.equal(deduped.status, 200, await deduped.clone().text());
	assert.deepEqual(
		await deduped.json<{
			items_new: number;
			items_updated: number;
			signals_added: number;
		}>(),
		{
			run_id: (
				await database.db.query<{ id: string }>(
					"select id from lead_radar_run where run_key = '00000000-0000-4000-8000-000000002707'",
				)
			).rows[0]?.id,
			items_new: 0,
			items_updated: 1,
			items_unmatched: 0,
			signals_added: 1,
			replayed: false,
		},
	);
	assert.equal(
		(
			await database.db.query<{ count: number }>(
				"select count(*)::int as count from candidate where name = 'Example Family Clinic'",
			)
		).rows[0]?.count,
		1,
	);
	const { rows: crossSource } = await database.db.query(`
		select c.source, c.source_row->>'county' as county, s.source_id,
			s.payload->>'source_key' as source_key, s.payload->'source_row' as source_row
		from candidate c join candidate_signal s on s.candidate_id = c.id
		where c.source_key = 'fx-lease' and s.signal_kind like 'source_capture:%'
	`);
	assert.deepEqual(crossSource, [
		{
			source: "fixture-pool",
			county: "Escambia",
			source_id: "costar-lease-csv",
			source_key: "costar:example-family-clinic|100-example-way",
			source_row: {
				address: "100 Example Way",
				phone: "850-555-0199",
				county: null,
			},
		},
	]);
	const sameSourceSuites = await post("ingest", {
		schema_version: LEAD_RADAR_INGEST_VERSION,
		run_key: "00000000-0000-4000-8000-000000002708",
		source_id: "costar-lease-csv",
		started_at: "2026-12-11T11:04:00Z",
		finished_at: "2026-12-11T11:05:00Z",
		items: ["100", "200"].map((suite) => ({
			source_key: `costar:example-multi-suite|200-example-way|${suite}|32501`,
			source_row: { address: "200 Example Way", suite },
			name: "Example Multi Suite",
			qualification: `Suite ${suite}`,
			estimated_lease_on: "2027-06-01",
			lease_estimate_source: "CoStar lease-event estimate, month precision",
			signals: [
				{
					signal_kind: "lease_event",
					signal_date: "2027-06-01",
					summary: `Suite ${suite} lease`,
					source_url: null,
					payload: { suite },
				},
			],
		})),
	});
	assert.equal(sameSourceSuites.status, 200);
	assert.deepEqual(
		(
			await database.db.query<{ source_key: string; signals: number }>(
				`select c.source_key, count(s.id)::int as signals
				from candidate c left join candidate_signal s on s.candidate_id = c.id
				where c.name = 'Example Multi Suite' group by c.source_key order by c.source_key`,
			)
		).rows,
		[
			{
				source_key: "costar:example-multi-suite|200-example-way|100|32501",
				signals: 1,
			},
			{
				source_key: "costar:example-multi-suite|200-example-way|200|32501",
				signals: 1,
			},
		],
	);
	assert.deepEqual(await (await get("email-checks/pending?limit=50")).json(), {
		emails: ["kim..typo@example.test"],
	});
	const invalidSaved = await post("email-checks", {
		checks: [
			{
				email: "kim..typo@example.test",
				status: "invalid",
				provider: "local-mx",
				checked_at: "2026-12-11T11:02:00+00:00",
				mx_host: null,
				reason: "syntax",
			},
		],
	});
	assert.equal(invalidSaved.status, 200, await invalidSaved.clone().text());
	assert.equal(
		(
			await post("email-checks", {
				checks: [
					{
						email: "kim..typo@example.test",
						status: "verified",
						provider: "example",
						checked_at: "2026-12-11T11:03:00Z",
						mx_host: null,
						reason: null,
					},
				],
			})
		).status,
		400,
	);
});

test("same-source and cross-source refreshes retain discovered contact facts", async (t) => {
	const database = copyTest();
	t.after(database.cleanup);
	await database.setup();
	const [item] = payload.items;
	assert.ok(item);
	const contact = {
		website_url: "https://practice.example.test/",
		email: "clinician@practice.example.test",
		phone: "850-555-0199",
		email_source: "practice_website",
		email_found_on: "https://practice.example.test/contact",
	};
	const ingest = (
		source_id: string,
		source_key: string,
		source_row: LeadRadarIngest["items"][number]["source_row"],
	) =>
		nextTransaction(database.connectionString, "save", async (tx) => {
			await sql`set local engine.job = 'lead_radar'`.execute(tx);
			return ingestLeadRadar(
				tx,
				leadRadarIngestSchema.parse({
					...payload,
					source_id,
					run_key: crypto.randomUUID(),
					items: [{ ...item, source_key, source_row, signals: [] }],
				}),
				"a".repeat(64),
			);
		});
	const read = async (key = "known-practice") =>
		(
			await database.db.query(
				"select source_row from candidate where source_key = $1",
				[key],
			)
		).rows[0]?.source_row;
	const npi = "1234567893";
	await ingest("nppes-weekly", "known-practice", {
		npi,
		...contact,
		former_county: "Example County",
	});
	await ingest("nppes-weekly", "known-practice", {
		npi,
		city: "Example City",
		website_url: "\t ",
		email: null,
		phone: "",
	});
	assert.deepEqual(await read(), { npi, city: "Example City", ...contact });
	await ingest("costar-lease-csv", "other-practice-key", {
		npi,
		city: "Different City",
		phone: null,
	});
	assert.deepEqual(await read(), { npi, city: "Example City", ...contact });

	await ingest("nppes-weekly", "known-practice", {
		npi,
		...contact,
		phone: "850-555-0198",
	});
	assert.equal((await read()).phone, "850-555-0198");

	await t.test(
		"a same-source refresh retains the effective contacts from a migrated row",
		async () => {
			const key = "nested-practice";
			await ingest("nppes-weekly", key, {
				email: "\t ",
				pool: { email: contact.email, phone: contact.phone, website_url: "" },
				row: { email: "older@example.test", website_url: contact.website_url },
			});
			await ingest("nppes-weekly", key, { city: "Example City" });
			assert.deepEqual(await read(key), {
				city: "Example City",
				email: contact.email,
				phone: contact.phone,
				website_url: contact.website_url,
			});
			await ingest("nppes-weekly", key, { row: { email: "new@example.test" } });
			assert.deepEqual(await read(key), {
				row: { email: "new@example.test" },
				phone: contact.phone,
				website_url: contact.website_url,
			});
		},
	);
});

test("match-only evidence joins by NPI without replacing saved facts or inserting strangers", async (t) => {
	const database = copyTest();
	t.after(database.cleanup);
	await database.setup();
	await database.db.query(`
		set engine.job = 'lead_radar';
		insert into candidate (source, source_key, source_row, name, qualification)
		values ('nppes-weekly', 'known-npi', '{"pool":{"npi":"1234567893"},"city":"Example City"}', 'Example Existing', 'Example');
	`);
	const app = new Hono<NextSaveEnv>()
		.use("*", jobStamp)
		.route("/jobs", leadManagementJobs);
	const {
		items: [item],
	} = payload;
	assert.ok(item);
	const response = await app.request(
		"/jobs/lead-radar/ingest",
		{
			method: "POST",
			headers: {
				"Engine-Job": "lead_radar",
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				...payload,
				source_id: "pecos-quarterly",
				items: [
					{
						...item,
						source_key: "known",
						match_only: true,
						source_row: { npi: "1234567893", city: "Different City" },
					},
					{
						...item,
						source_key: "unknown",
						match_only: true,
						source_row: { npi: "0000000000" },
					},
				],
			}),
		},
		{ DATABASE_WRITER: { connectionString: database.connectionString } },
	);
	assert.equal(response.status, 200, await response.clone().text());
	assert.partialDeepStrictEqual(await response.json(), {
		items_new: 0,
		items_updated: 0,
		signals_added: 1,
		items_unmatched: 1,
	});
	assert.deepEqual(
		(
			await database.db.query(`
		select c.source_key, c.city, s.source_id, s.payload->'source_row' as source_row from candidate c
		left join candidate_signal s on s.candidate_id = c.id and s.signal_kind like 'source_capture:%'
	`)
		).rows,
		[
			{
				source_key: "known-npi",
				city: "Example City",
				source_id: "pecos-quarterly",
				source_row: { npi: "1234567893", city: "Different City" },
			},
		],
	);
});

test("candidate matches honor priority, ambiguity and replay counts", async (t) => {
	const database = copyTest();
	t.after(database.cleanup);
	await database.setup();
	await database.db.query(`
		set engine.job = 'lead_radar';
		insert into candidate (source, source_key, source_row, name, qualification) values
			('nppes-weekly', 'exact', '{}', 'Old Exact', 'Example'),
			('fixture-pool', 'npi', '{"row":{"npi":" 1234567893 "}}', 'NPI Target', 'Example'),
			('fixture-pool', 'npi-address', '{"address":"1 Example Way"}', 'Shared Name', 'Example'),
			('fixture-pool', 'npi-duplicate-1', '{"npi":"1234567894"}', 'Other Name', 'Example'),
			('nppes-weekly', 'npi-duplicate-2', '{"npi":"1234567894"}', 'Other Name', 'Example'),
			('fixture-pool', 'address-duplicate-1', '{"address":"2 Example Way"}', 'Shared Name', 'Example'),
			('pecos-quarterly', 'address-duplicate-2', '{"address":"2 Example Way"}', 'Shared Name', 'Example'),
			('nppes-weekly', 'same-source-address', '{"address":"3 Example Way"}', 'Shared Name', 'Example'),
			('nppes-weekly', 'same-source-unmatched', '{"address":"4 Example Way"}', 'Shared Name', 'Example'),
			('fixture-pool', 'address', '{"pool":{"practice_address":" 3 Example Way "}}', ' Shared Name ', 'Example'),
			('fixture-pool', 'email-address', '{"address":"clinic@example.test"}', 'Shared Name', 'Example');
	`);
	const app = new Hono<NextSaveEnv>()
		.use("*", jobStamp)
		.route("/jobs", leadManagementJobs);
	const [item] = payload.items;
	assert.ok(item);
	const capture = (source_key: string, source_row: Record<string, string>) => ({
		...item,
		source_key,
		source_row,
		name: "SHARED NAME",
		match_only: source_key !== "exact",
		signals: item.signals.map((signal) => ({
			...signal,
			signal_kind: source_key,
		})),
	});
	const post = async () => {
		const response = await app.request(
			"/jobs/lead-radar/ingest",
			{
				method: "POST",
				headers: {
					"Engine-Job": "lead_radar",
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					...payload,
					items: [
						capture("exact", { npi: "1234567893", address: "1 Example Way" }),
						capture("npi-priority", {
							npi: "1234567893",
							address: "1 Example Way",
						}),
						capture("ambiguous-npi", { npi: "1234567894" }),
						capture("ambiguous-address", { address: "2 Example Way" }),
						capture("address-fallback", {
							npi: "1234567894",
							address: "3 example way",
						}),
						capture("unique-address", { address: "3 Example Way" }),
						capture("email-as-address", { address: "CLINIC@example.test" }),
						capture("same-source-only", {
							address: "1 Example Way",
							street_address: "4 Example Way",
						}),
					],
				}),
			},
			{ DATABASE_WRITER: { connectionString: database.connectionString } },
		);
		assert.equal(response.status, 200, await response.clone().text());
		return response.json<Record<string, unknown>>();
	};

	const receipt = await post();
	assert.partialDeepStrictEqual(receipt, {
		items_new: 0,
		items_updated: 1,
		signals_added: 4,
		items_unmatched: 4,
		replayed: false,
	});
	assert.deepEqual(await post(), { ...receipt, replayed: true });
	assert.deepEqual(
		(
			await database.db.query(`
				select s.signal_kind, c.source_key, c.name from candidate_signal s
				join candidate c on c.id = s.candidate_id
				where s.signal_kind not like 'source_capture:%'
				order by s.signal_kind
			`)
		).rows,
		[
			{
				signal_kind: "address-fallback",
				source_key: "address",
				name: " Shared Name ",
			},
			{ signal_kind: "exact", source_key: "exact", name: "SHARED NAME" },
			{ signal_kind: "npi-priority", source_key: "npi", name: "NPI Target" },
			{
				signal_kind: "unique-address",
				source_key: "address",
				name: " Shared Name ",
			},
		],
	);
});

test("large batches match candidates without reading the reservoir per capture", async (t) => {
	const database = copyTest();
	t.after(database.cleanup);
	await database.setup();
	await database.db.query(`
		set engine.job = 'lead_radar';
		insert into candidate (source, source_key, source_row, name, qualification)
		select 'fixture-pool', 'stored-' || n,
			jsonb_build_object('npi', (1000000000 + n)::text, 'address', n || ' Example Way'),
			'Example Clinic ' || n, 'Example'
		from generate_series(1, 10000) n;
		analyze candidate;
	`);
	const batch = leadRadarIngestSchema.parse({
		...payload,
		items: Array.from({ length: 2000 }, (_, index) => ({
			source_key: `incoming-${index}`,
			name: `Example Incoming ${index}`,
			source_row: {
				npi: String(2000000000 + index),
				address: `${index} Sample Way`,
			},
			qualification: "Example",
			estimated_lease_on: null,
			lease_estimate_source: null,
			signals: [],
		})),
	});
	await nextTransaction(database.connectionString, "save", async (tx) => {
		await sql`set local engine.job = 'lead_radar'`.execute(tx);
		const ingest = await ingestLeadRadar(tx, batch, "a".repeat(64));
		assert.partialDeepStrictEqual(ingest, {
			items_new: 2000,
			items_updated: 0,
			items_unmatched: 0,
		});
		const {
			rows: [work],
		} = await sql<{ candidate_reads: number }>`
			select (seq_tup_read + idx_tup_fetch)::int as candidate_reads
			from pg_stat_xact_user_tables where relid = 'candidate'::regclass
		`.execute(tx);
		assert.ok(work);
		assert.ok(
			work.candidate_reads < 100_000,
			`Read ${work.candidate_reads} candidate rows`,
		);
	});
});

async function radarScenario(t: TestContext) {
	const fixture = doorTest();
	await fixture.setup();
	t.after(fixture.cleanup);
	const partner = randomUUID();
	await fixture.db.query(`begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${partner}', 'person', 'Example Partner');
		insert into app_user (id, slug, is_account_partner) values ('${partner}', 'joe', true);
		update lead_radar_source set last_status = 'ok', last_ok_at = now() - interval '1 hour' where enabled;
		commit;`);
	const item = {
		source_key: "example-row",
		source_row: {},
		name: "Example Clinic",
		qualification: "Example capture",
		estimated_lease_on: null,
		lease_estimate_source: null,
		signals: [],
	};
	// PostgreSQL omits the trailing zero in .090Z when it reports the run time.
	const now = Math.floor(Date.now() / 1_000) * 1_000 + 90;
	const minutesBefore = (minutes: number) =>
		new Date(now - minutes * 60_000).toISOString();
	const batch = (source_id: string, minutesAgo: number, items = [item]) => ({
		schema_version: LEAD_RADAR_INGEST_VERSION,
		run_key: randomUUID(),
		source_id,
		started_at: minutesBefore(minutesAgo + 1),
		finished_at: minutesBefore(minutesAgo),
		items,
	});
	const post = (report: object, job = "lead_radar") =>
		fixture.save({ job }, "lead-radar/ingest", report);
	const read = async <T>(endpoint: string) => {
		const response = await fixture.request({ user: "joe" }, endpoint, {
			method: "GET",
		});
		assert.equal(response.status, 200, await response.clone().text());
		return response.json<T>();
	};
	return {
		batch,
		post,
		leadStatus: async (id: string) => {
			const { sources } = await read<{
				sources: { id: string; last_status: string; last_ok_at: string }[];
			}>("lead-management/sources");
			const source = sources.find((source) => source.id === id);
			assert.ok(source);
			return source;
		},
		health: async (contract = "?contract=source-health.v2") =>
			(await read<SourceHealth>(`job-runs/sources${contract}`)).sources
				.lead_radar,
	};
}

test("a reported Lead Radar failure is visible until a newer successful run", async (t) => {
	const { batch, post, leadStatus, health } = await radarScenario(t);
	const source = "nppes-weekly";
	const earlier = batch(source, 12);
	assert.equal((await post(earlier))[0], 200);
	const failed = { ...batch(source, 8, []), status: "failed" };
	assert.equal((await post(failed, "mail_capture"))[0], 403);
	assert.equal(
		(await post({ ...failed, reason: "Synthetic error detail" }))[0],
		400,
	);
	assert.equal((await post({ ...failed, items: earlier.items }))[0], 400);
	const [status, receipt] = await post(failed);
	assert.equal(status, 200, JSON.stringify(receipt));
	const { last_status, last_ok_at } = await leadStatus(source);
	assert.equal(last_status, "failed");
	assert.equal(Date.parse(last_ok_at), Date.parse(earlier.finished_at));
	assert.deepEqual((await health()).outcomes, ["failed"]);
	assert.equal((await post(batch(source, 10)))[0], 200);
	assert.equal((await leadStatus(source)).last_status, "failed");
	assert.equal((await post(batch(source, 5)))[0], 200);
	assert.equal((await post(failed))[1].replayed, true);
	assert.equal((await leadStatus(source)).last_status, "ok");
	assert.equal((await health()).status, "current");
});

test("an empty Lead Radar check shows returned nothing after prior writes from that source", async (t) => {
	const { batch, post, leadStatus, health } = await radarScenario(t);
	const source = "sunbiz-fl-daily";
	assert.equal((await post(batch("nppes-weekly", 13)))[0], 200);
	assert.equal((await post(batch(source, 12, [])))[0], 200);
	assert.equal((await leadStatus(source)).last_status, "ok");
	assert.equal((await post(batch(source, 10)))[0], 200);
	assert.equal((await post(batch(source, 8, [])))[0], 200);
	assert.equal((await leadStatus(source)).last_status, "returned_nothing");
	assert.partialDeepStrictEqual(await health(), {
		status: "behind",
		outcomes: ["returned_nothing"],
	});
	assert.equal(
		(await post({ ...batch("nppes-weekly", 7, []), status: "failed" }))[0],
		200,
	);
	assert.deepEqual((await health()).outcomes, ["failed", "returned_nothing"]);
	assert.deepEqual(Object.keys(await health("")).sort(), [
		"last_success_at",
		"oldest_unresolved_at",
		"status",
	]);
	assert.equal((await post(batch(source, 5)))[0], 200);
	assert.equal((await leadStatus(source)).last_status, "ok");
	assert.deepEqual((await health()).outcomes, ["failed"]);
	assert.equal((await post(batch("nppes-weekly", 4)))[0], 200);
	assert.equal((await health()).status, "current");
});
