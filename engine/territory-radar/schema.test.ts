import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import type pg from "pg";
import { readOntologyCatalog } from "../../scripts/ontology-catalog.ts";
import { loadNextSection } from "../../scripts/test-database.ts";
import {
	RADAR_SOURCES_VERSION,
	radarSourcesSchema,
} from "../../shared/territory-radar.ts";
import { copyTest, readSchema } from "../test-copy.ts";

const tables = [
	"territory_radar_delivery",
	"territory_radar_item",
	"territory_radar_partner_state",
	"territory_radar_run",
	"territory_radar_snapshot",
	"territory_radar_source",
];
const jobs = [
	{ slug: "territory_radar", label: "Territory Radar collector" },
	{ slug: "territory_radar_mail", label: "Territory Radar Monday email" },
];
const fresh = copyTest();
before(fresh.setup);
after(fresh.cleanup);

const base = "9c03bfc5fdc8c98225f65f02e825168b6518c0a1";

function pinnedSchema() {
	const cwd = fileURLToPath(new URL("../../", import.meta.url));
	const git = (...args: string[]) =>
		execFileSync("git", args, {
			cwd,
			encoding: "utf8",
			env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
			stdio: ["ignore", "pipe", "pipe"],
		});
	try {
		return git("show", `${base}:schema/next.sql`);
	} catch (error) {
		// The Engine CI shard checks out only its own commit.
		if (git("rev-parse", "--is-shallow-repository").trim() !== "true")
			throw error;
		return undefined;
	}
}

async function jobRows(db: pg.Client) {
	return (
		await db.query(
			"select slug, label from next.job where slug = any($1::text[]) order by slug",
			[jobs.map(({ slug }) => slug)],
		)
	).rows;
}

async function radarSchema(db: pg.Client) {
	const catalog = (await readOntologyCatalog(db)).filter(({ object }) =>
		object.startsWith("next.territory_radar_"),
	);
	const { rows: columns } = await db.query(
		`
		select c.relname as table_name, a.attname as column_name,
			has_column_privilege('engine', c.oid, a.attnum, 'UPDATE') as engine_updates,
			pg_get_expr(d.adbin, d.adrelid) as expression
		from pg_class c join pg_attribute a on a.attrelid = c.oid
		left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
		where c.relnamespace = 'next'::regnamespace and c.relkind in ('r', 'p')
			and starts_with(c.relname, 'territory_radar_') and a.attnum > 0 and not a.attisdropped
		order by c.relname, a.attnum`,
	);
	const { rows: indexes } = await db.query(
		`
		select t.relname as table_name, i.relname as index_name, pg_get_indexdef(i.oid) as definition
		from pg_index x join pg_class t on t.oid = x.indrelid
		join pg_class i on i.oid = x.indexrelid
		where t.relnamespace = 'next'::regnamespace and t.relname = any($1::text[])
		order by t.relname, i.relname`,
		[tables],
	);
	return {
		tables: catalog
			.filter(({ kind }) => kind === "table")
			.map(({ object }) => object)
			.sort(),
		catalog,
		columns,
		indexes,
		jobs: await jobRows(db),
	};
}

test("Territory Radar migration commits once, rolls back on repeat, and with later migrations matches the fresh schema", async () => {
	const migration = await readSchema("add-territory-radar.sql");
	const wave2 = await readSchema("seed-territory-radar-wave2.sql");
	const triumph = await readSchema(
		"update-territory-radar-triumph-proposals.sql",
	);
	const editionGrant = await readSchema(
		"grant-territory-radar-snapshot-edition.sql",
	);
	const schema = pinnedSchema();
	const template = process.env.TEST_SNAPSHOT;
	assert.ok(template, "Run npm run check");
	const prior = schema === undefined ? copyTest() : copyTest({ template });
	try {
		await prior.setup();
		if (schema === undefined) {
			// Rewind only the additive Radar slice on the full installed database.
			await prior.db.query(`
				drop table next.territory_radar_delivery, next.territory_radar_item,
					next.territory_radar_partner_state, next.territory_radar_run,
					next.territory_radar_snapshot, next.territory_radar_source;
				delete from next.job where slug in ('territory_radar', 'territory_radar_mail');
			`);
		} else {
			await loadNextSection(prior.connectionString, schema, {
				includePortal: false,
			});
		}
		assert.deepEqual((await radarSchema(prior.db)).tables, []);
		assert.deepEqual(await jobRows(prior.db), []);
		await prior.db.query(migration);
		await prior.db.query("set search_path = next");
		const migrated = await radarSchema(prior.db);
		assert.deepEqual(
			migrated.tables,
			tables.map((name) => `next.${name}`),
		);
		assert.deepEqual(migrated.jobs, jobs);
		const sourceRows = async (db: pg.Client) =>
			(await db.query("select * from next.territory_radar_source order by id"))
				.rows;
		const sources = await sourceRows(prior.db);

		const { rows } = await prior.db.query(
			`
			select distinct transaction_id from (
				select r.xmin::text as transaction_id from pg_class r
				where r.relnamespace = 'next'::regnamespace and r.relname = any($1::text[])
				union all select i.xmin::text from pg_index i
				join pg_class r on r.oid = i.indrelid
				where r.relnamespace = 'next'::regnamespace and r.relname = any($1::text[])
				union all select c.xmin::text from pg_constraint c
				join pg_class r on r.oid = c.conrelid
				where r.relnamespace = 'next'::regnamespace and r.relname = any($1::text[])
				union all select xmin::text from next.territory_radar_source
				union all select xmin::text from next.job where slug = any($2::text[])
			) writes`,
			[tables, jobs.map(({ slug }) => slug)],
		);
		assert.equal(
			rows.length,
			1,
			"tables, indexes, constraints, source seed and jobs commit together",
		);

		const beforeRetry = await readOntologyCatalog(prior.db);
		try {
			await assert.rejects(prior.db.query(migration));
			await assert.rejects(prior.db.query("select 1"), { code: "25P02" });
		} finally {
			await prior.db.query("rollback");
		}
		assert.deepEqual(await radarSchema(prior.db), migrated);
		assert.deepEqual(await readOntologyCatalog(prior.db), beforeRetry);
		assert.deepEqual(await sourceRows(prior.db), sources);

		await prior.db.query(wave2);
		const wave2Rows = await sourceRows(prior.db);
		await prior.db.query(wave2);
		assert.deepEqual(await sourceRows(prior.db), wave2Rows);

		const apply = (file: string) =>
			execFileSync("psql", [
				"-X",
				"-f",
				fileURLToPath(new URL(`../../schema/${file}`, import.meta.url)),
				prior.connectionString,
			]);
		// The pinned pre-Radar schema predates the lead tables used by the registry repair.
		if (schema !== undefined) apply("add-lead-management.sql");
		else
			await prior.db.query(`alter table candidate_signal add unique nulls not distinct
			(candidate_id, source_id, signal_kind, signal_date)`);
		const legacy = await prior.db.query(`
			select format('alter table next.candidate_signal rename constraint %I to "old daily key"', conname) as rename
			from pg_constraint where conrelid = 'next.candidate_signal'::regclass and contype = 'u'`);
		await prior.db.query(legacy.rows[0].rename);
		const repair = "fix-territory-radar-registry-and-practice-signals.sql";
		apply(repair);
		const seeded = await sourceRows(prior.db);
		const unchanged = ({ id }: { id: string }) =>
			id !== "html-triumph-gulf-coast";
		assert.deepEqual(
			seeded.filter(unchanged),
			(await sourceRows(fresh.db)).filter(unchanged),
		);
		apply(repair);
		assert.deepEqual(await sourceRows(prior.db), seeded);
		await prior.db.query(`set engine.job = 'territory_radar';
			insert into candidate (source, source_key, source_row, name, qualification)
			values ('example', 'two-sites', '{}', 'Example Finch Dental', 'Example')`);
		const sites = await prior.db.query(`
			insert into candidate_signal (candidate_id, source_id, signal_kind, signal_date, summary, payload)
			select id, 'territory-radar', 'practice_location_added', '2026-12-15', 'Example clinic',
				jsonb_build_object('radar_item_id', site)
			from candidate cross join unnest(array['first','second','second']) site
			where source_key = 'two-sites' on conflict do nothing`);
		assert.equal(sites.rowCount, 2);

		await prior.db.query(triumph);
		const updated = await sourceRows(prior.db);
		assert.deepEqual(updated, await sourceRows(fresh.db));
		await prior.db.query(triumph);
		assert.deepEqual(await sourceRows(prior.db), updated);

		await prior.db.query(editionGrant);
		await prior.db.query(editionGrant);
		const locationMigration = await readSchema(
			"add-territory-radar-location.sql",
		);
		await prior.db.query(locationMigration);
		assert.deepEqual(await radarSchema(prior.db), await radarSchema(fresh.db));
		await prior.db.query(locationMigration);
		assert.deepEqual(await radarSchema(prior.db), await radarSchema(fresh.db));
	} finally {
		await prior.cleanup();
	}
});

const db = fresh.db;
async function rolledBack(run: () => Promise<void>) {
	await db.query("begin");
	try {
		await run();
	} finally {
		await db.query("rollback");
	}
}

async function refuses(
	run: () => Promise<unknown>,
	reason: { code: string | RegExp; constraint?: string; detail?: RegExp },
) {
	await db.query("savepoint radar_refusal");
	try {
		await assert.rejects(async () => {
			await run();
			await db.query("set constraints all immediate");
		}, reason);
	} finally {
		await db.query(
			"rollback to savepoint radar_refusal; release savepoint radar_refusal",
		);
	}
}

test("the source seed enables 61 sources by adapter and every gated source stays disabled", () =>
	rolledBack(async () => {
		const { rows } = await db.query(`
			select adapter, count(*)::int as total from next.territory_radar_source
			where enabled group by adapter order by adapter`);
		assert.deepEqual(rows, [
			{ adapter: "arcgis-rest", total: 2 },
			{ adapter: "civicclerk", total: 11 },
			{ adapter: "html-index", total: 18 },
			{ adapter: "nwfwmd-json", total: 1 },
			{ adapter: "rss", total: 28 },
			{ adapter: "shpda-http", total: 1 },
		]);
		const enabled = await db.query(`
			select id, name, jurisdiction, adapter, url, params, corridors, signal_tier, default_confidence
			from next.territory_radar_source where enabled`);
		const { sources } = radarSourcesSchema.parse({
			schema_version: RADAR_SOURCES_VERSION,
			sources: enabled.rows,
			markets: [],
		});
		const links = new Map<string, RegExp>();
		for (const source of sources) {
			if (source.adapter === "civicclerk")
				assert.ok(source.params.category_ids.length, source.id);
			if (source.adapter === "html-index")
				links.set(source.id, new RegExp(source.params.link_pattern, "i"));
		}
		const matches = (id: string, href: string) => {
			const pattern = links.get(id);
			assert.ok(pattern, id);
			return pattern.test(href);
		};
		assert.ok(matches("html-pensacola-dib", "/news/some-story"));
		assert.ok(!matches("html-pensacola-dib", "/news/p2"));
		assert.ok(matches("html-triumph-gulf-coast", "/proposal-details/4102/"));
		assert.ok(
			!matches("html-triumph-gulf-coast", "/proposals/board-approved-grants/"),
		);
		assert.ok(
			!matches("html-triumph-gulf-coast", "/wp-content/favicon-32x32.png"),
		);
		const gated = await db.query<{ id: string; enabled: boolean }>(
			"select id, enabled from next.territory_radar_source where access = 'gated' order by id collate \"C\"",
		);
		assert.deepEqual(
			gated.rows,
			[
				"gated-gannett-articles",
				"gated-health-system-news",
				"gated-legistar-pensacola",
				"gated-leon-county-drc",
				"gated-mid-bay-business-feeds",
				"gated-oev-growdothan",
				"gated-okaloosa-walton-bay-appraisers",
				"gated-pcb-agendas",
				"gated-permit-portals",
				"gated-reddit",
				"gated-sunbiz-search",
				"gated-waltonsun-news",
			].map((id) => ({ id, enabled: false })),
		);
		for (const { id } of gated.rows) {
			await refuses(
				() =>
					db.query(
						"update next.territory_radar_source set enabled = true where id = $1",
						[id],
					),
				{ code: "23514", constraint: "territory_radar_source_gated_stays_off" },
			);
		}
	}));

const partner = "00000000-0000-4000-8000-000000000091";
const otherPartner = "00000000-0000-4000-8000-000000000092";
const nonPartner = "00000000-0000-4000-8000-000000000093";
const missingMarket = "00000000-0000-4000-8000-000000000099";
const source = "civicclerk-pensacolafl";
const finishedAt = "2027-01-04T02:40:00Z";
const week = "2027-01-04";

async function seedUsers() {
	await db.query("set local engine.job = 'old_system'");
	await db.query(
		"insert into next.party (id, kind, name) values ($1, 'person', 'Example Partner A'), ($2, 'person', 'Example Partner B'), ($3, 'person', 'Example Staff Member')",
		[partner, otherPartner, nonPartner],
	);
	await db.query(
		"insert into next.app_user (id, slug, is_account_partner) values ($1, 'partner_a', true), ($2, 'partner_b', true), ($3, 'example_staff', false)",
		[partner, otherPartner, nonPartner],
	);
}

async function seedRun() {
	const { rows } = await db.query<{ id: string }>(
		`
		insert into next.territory_radar_run
			(run_key, collector_version, started_at, finished_at, received_at, request_hash, items_received)
		values ('00000000-0000-4000-8000-000000000301', 'territory-radar-collector.v1',
			'2027-01-04T02:00:00Z', $1, $1, $2, 1) returning id`,
		[finishedAt, "a".repeat(64)],
	);
	const row = rows[0];
	assert.ok(row);
	return row.id;
}

type ItemFields = {
	fingerprint: string;
	externalId: string;
	corridor: string;
	relevance: number;
	previousStage: string | null;
	marketId: string | null;
};

function saveItem(runId: string, fields: Partial<ItemFields> = {}) {
	const {
		fingerprint = "2".repeat(64),
		externalId = "agenda-1001",
		corridor = "pensacola",
		relevance = 75,
		previousStage = null,
		marketId = null,
	} = fields;
	return db.query<{ id: string; market_id: string | null }>(
		`
		insert into next.territory_radar_item
			(fingerprint, story_key, source_id, first_run_id, last_run_id, external_id, corridor, market_id,
			 jurisdiction, category, stage, previous_stage, stage_changed_at, confidence, signal_tier,
			 relevance, title, summary, source_name, source_url, published_at, detected_at, updated_at)
		values ($1, $2, $3, $4, $4, $10, $5, $6, 'Example County', 'medical', 'filed', $7,
			null, 'official', 1, $8, 'Site plan: Harbor City Medical Office, Nine Mile Rd',
			'Development review agenda item for a two-story medical office on 3.2 acres.',
			'Example County development review', 'https://records.example.test/agenda/1001.pdf',
			'2027-01-06T19:00:00Z', '2027-01-04T02:10:00Z', $9)
		returning id, market_id`,
		[
			fingerprint,
			"1".repeat(64),
			source,
			runId,
			corridor,
			marketId,
			previousStage,
			relevance,
			finishedAt,
			externalId,
		],
	);
}

test("Radar item location columns accept null or valid values and enforce their formats", () =>
	rolledBack(async () => {
		const run = await seedRun();
		const {
			rows: [item],
		} = await saveItem(run);
		assert.ok(item);
		const location = async () =>
			(
				await db.query(
					"select county_fips, zip, parcel_id from territory_radar_item where id = $1",
					[item.id],
				)
			).rows[0];
		assert.deepEqual(await location(), {
			county_fips: null,
			zip: null,
			parcel_id: null,
		});
		const updates = {
			county_fips: "01003",
			zip: "01234",
			parcel_id: "P".repeat(80),
		};
		const setLocation = (column: keyof typeof updates, value: string | null) =>
			db.query(`update territory_radar_item set ${column} = $1 where id = $2`, [
				value,
				item.id,
			]);
		await db.query("set local role engine");
		await setLocation("county_fips", updates.county_fips);
		await setLocation("zip", updates.zip);
		await setLocation("parcel_id", updates.parcel_id);
		assert.deepEqual(await location(), updates);
		const invalid = {
			county_fips: ["1003", "01X03"],
			zip: ["1234", "01234-5678"],
			parcel_id: [" EXAMPLE-PARCEL-A", "EXAMPLE-PARCEL-A ", "", "P".repeat(81)],
		};
		for (const column of ["county_fips", "zip", "parcel_id"] as const) {
			for (const value of invalid[column]) {
				await refuses(() => setLocation(column, value), {
					code: "23514",
					constraint: `territory_radar_item_${column}`,
				});
			}
			await setLocation(column, null);
		}
		assert.deepEqual(await location(), {
			county_fips: null,
			zip: null,
			parcel_id: null,
		});
	}));

test("radar items enforce fingerprint uniqueness, corridor, relevance, stage timestamp and market", () =>
	rolledBack(async () => {
		await db.query("select fingerprint from next.territory_radar_item limit 0");
		const runId = await seedRun();
		const { rows } = await saveItem(runId);
		assert.equal(rows.length, 1);
		assert.equal(rows[0]?.market_id, null);
		await refuses(() => saveItem(runId, { externalId: "agenda-1002" }), {
			code: "23505",
			detail: /^Key \(fingerprint\)=/,
		});

		const newFingerprint = {
			fingerprint: "3".repeat(64),
			externalId: "agenda-1002",
		};
		await refuses(
			() =>
				saveItem(runId, { ...newFingerprint, corridor: "example-corridor" }),
			{ code: /^(23514|22P02)$/ },
		);
		for (const fields of [
			{ relevance: -1 },
			{ relevance: 101 },
			{ previousStage: "pre_application" },
		]) {
			await refuses(() => saveItem(runId, { ...newFingerprint, ...fields }), {
				code: "23514",
			});
		}
		await refuses(
			() => saveItem(runId, { ...newFingerprint, marketId: missingMarket }),
			{ code: "23503", detail: /^Key \(market_id\)=/ },
		);
		assert.equal((await saveItem(runId, newFingerprint)).rowCount, 1);
	}));

async function saveSnapshot(weekOf = week, latestRun: string | null = null) {
	const composedAt = `${weekOf}T12:30:00Z`;
	const payload = {
		schema_version: "territory-radar-snapshot.v1",
		week_of: weekOf,
		window: {
			from: new Date(Date.parse(composedAt) - 7 * 86_400_000).toISOString(),
			to: composedAt,
		},
		collector: {
			last_run_finished_at: latestRun === null ? null : finishedAt,
			missing: latestRun === null,
		},
		top: [],
		corridors: [],
		rumor_watch: [],
		counts: { stories: 0, items: 0, stage_changes: 0 },
	};
	const { rows } = await db.query<{ id: string }>(
		`
		insert into next.territory_radar_snapshot (week_of, composed_at, latest_run_id, payload, item_count)
		values ($1, $2, $3, $4, 0) returning id`,
		[weekOf, composedAt, latestRun, payload],
	);
	const row = rows[0];
	assert.ok(row);
	return row.id;
}

test("a radar snapshot is unique to its Monday", () =>
	rolledBack(async () => {
		await saveSnapshot();
		await refuses(() => saveSnapshot("2027-01-05"), { code: "23514" });
		const latestRun = await seedRun();
		await refuses(() => saveSnapshot(week, latestRun), {
			code: "23505",
			detail: /^Key \(week_of\)=/,
		});
		await saveSnapshot("2027-01-11");
	}));

function saveDelivery(
	snapshot: string,
	{
		user = partner,
		status = "sending",
		attempts = 1,
		claimedAt = "2027-01-04T12:30:00Z",
		sentAt = null,
		failureKind = null,
	}: {
		user?: string;
		status?: string;
		attempts?: number;
		claimedAt?: string;
		sentAt?: string | null;
		failureKind?: string | null;
	} = {},
) {
	return db.query(
		`
		insert into next.territory_radar_delivery
			(snapshot_id, user_id, status, attempts, claimed_at, sent_at, failure_kind)
		values ($1, $2, $3, $4, $5, $6, $7)`,
		[snapshot, user, status, attempts, claimedAt, sentAt, failureKind],
	);
}

test("radar deliveries require a partner, valid status evidence, one to three attempts and a unique pair", () =>
	rolledBack(async () => {
		await db.query(
			"select snapshot_id, user_id from next.territory_radar_delivery limit 0",
		);
		await seedUsers();
		const snapshot = await saveSnapshot();
		await refuses(() => saveDelivery(snapshot, { user: nonPartner }), {
			code: /^(23503|23514)$/,
		});
		for (const fields of [
			{ status: "sent" },
			{ status: "failed" },
			{ attempts: 0 },
			{ attempts: 4 },
		]) {
			await refuses(() => saveDelivery(snapshot, fields), { code: "23514" });
		}
		await saveDelivery(snapshot, { attempts: 3 });
		const {
			rows: [primaryKey],
		} = await db.query<{ conname: string }>(
			"select conname from pg_constraint where conrelid = 'next.territory_radar_delivery'::regclass and contype = 'p'",
		);
		assert.ok(primaryKey, "A delivery has a primary key");
		await refuses(() => saveDelivery(snapshot), {
			code: "23505",
			constraint: primaryKey.conname,
		});
		await saveDelivery(snapshot, {
			user: otherPartner,
			status: "sent",
			sentAt: "2027-01-04T12:31:00Z",
		});
		await saveDelivery(await saveSnapshot("2027-01-11"), {
			status: "failed",
			claimedAt: "2027-01-11T12:30:00Z",
			failureKind: "send_failed",
			attempts: 2,
		});
	}));

test("radar states belong to partners and deleting an item deletes its states", () =>
	rolledBack(async () => {
		await db.query(
			"select item_id, user_id from next.territory_radar_partner_state limit 0",
		);
		await seedUsers();
		const {
			rows: [item],
		} = await saveItem(await seedRun());
		assert.ok(item);
		const saveState = (state: string, user = partner) =>
			db.query(
				`
			insert into next.territory_radar_partner_state (item_id, user_id, state, updated_at)
			values ($1, $2, $3, $4)`,
				[item.id, user, state, finishedAt],
			);
		await refuses(() => saveState("archived"), { code: /^(23514|22P02)$/ });
		await refuses(() => saveState("watching", nonPartner), {
			code: /^(23503|23514)$/,
		});
		await saveState("watching");
		const states = () =>
			db.query(
				"select user_id, state from next.territory_radar_partner_state where item_id = $1",
				[item.id],
			);
		assert.deepEqual((await states()).rows, [
			{ user_id: partner, state: "watching" },
		]);
		for (const state of ["pinned", "dismissed"]) {
			await db.query(
				`update next.territory_radar_partner_state
					set state = $1, updated_at = updated_at + interval '1 minute'
					where item_id = $2 and user_id = $3`,
				[state, item.id, partner],
			);
			assert.deepEqual((await states()).rows, [{ user_id: partner, state }]);
		}
		await saveState("watching", otherPartner);
		assert.equal((await states()).rowCount, 2);
		assert.equal(
			(
				await db.query("delete from next.territory_radar_item where id = $1", [
					item.id,
				])
			).rowCount,
			1,
		);
		assert.deepEqual((await states()).rows, []);
	}));

test("Territory Radar has one database viewpoint covering all six installed tables", async () => {
	const config = await readFile(
		new URL("../../docs/database/.tbls.yml", import.meta.url),
		"utf8",
	);
	const sections = config.split(/^ {2}- id: /m);
	const radar = sections.filter((section) =>
		section.startsWith("territory-radar\n"),
	);
	assert.equal(radar.length, 1, "Expected one Territory Radar viewpoint");
	const [block] = radar;
	assert.ok(block);
	assert.match(block, /^ {4}name: Territory Radar$/m);
	const assigned = [...block.matchAll(/^ {6}- next\.(\S+)$/gm)]
		.map((match) => match[1])
		.sort();
	const { rows } = await db.query<{ name: string }>(`
		select relname as name from pg_class
		where relnamespace = 'next'::regnamespace and relkind = 'r'
			and starts_with(relname, 'territory_radar_')
		order by relname`);
	assert.deepEqual(
		rows.map(({ name }) => name),
		tables,
	);
	assert.deepEqual(assigned, tables);
	for (const table of tables)
		assert.equal(
			config.split("\n").filter((line) => line === `      - next.${table}`)
				.length,
			1,
			`${table} belongs to the Territory Radar viewpoint only`,
		);
	const page = await readFile(
		new URL(
			"../../docs/database/tables/viewpoint-territory-radar.md",
			import.meta.url,
		),
		"utf8",
	);
	assert.match(page, /^# Territory Radar$/m);
	for (const table of tables)
		assert.ok(
			page.includes(`](next.${table}.md)`),
			`Missing ${table} in the Territory Radar drawing`,
		);
});
