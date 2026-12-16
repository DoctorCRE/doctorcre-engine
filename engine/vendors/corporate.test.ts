import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { z } from "zod";
import { copyTest, readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";

const uuid = (n: number) =>
	`18010000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const JOE = uuid(1);
const DELL = uuid(2);
const LOCAL = uuid(3);
const SECOND_LOCAL = uuid(4);
const ASSISTANT = uuid(5);

const copy = await readSchema("copy-corporate-vendors.sql");
type Door = ReturnType<typeof doorTest>;
type Database = Door["db"];

type Entry = Record<string, unknown> & { slug: string; name: string };
const entry = (slug: string, fields: Partial<Entry> = {}): Entry => ({
	slug,
	name: `Example ${slug}`,
	mvp: false,
	tier: "Example tier",
	source: "example-directory",
	categories: [],
	raw_industries: ["Example industry"],
	verticals: ["dental"],
	geography: ["TX"],
	carr_relationship_manager: "Example Liaison",
	company_contacts: null,
	website: null,
	documents: null,
	profile: "Example profile",
	existing_local_vendor: null,
	...fields,
});

const DIRECTORY = [
	entry("alpha-lending", {
		name: "Example Alpha Lending",
		mvp: true,
		categories: ["lender"],
		raw_industries: ["Practice finance"],
		verticals: ["dental", "veterinary"],
		geography: ["Nationwide"],
	}),
	entry("birch-law", {
		name: "Example Birch Law",
		categories: ["attorney"],
		verticals: ["medical"],
		geography: ["TX", "OK"],
		profile: "Example lease review counsel",
	}),
	entry("cedar-cpa", {
		name: "  Example Cedar CPA  ",
		categories: ["cpa", "cpa"],
		verticals: ["dental", " ", "dental"],
		geography: ["FL"],
		tier: " ",
	}),
];

async function load(db: Database, entries: unknown) {
	await db.query(
		"create temp table if not exists corporate_vendor_input (document jsonb not null)",
	);
	await db.query("truncate corporate_vendor_input");
	await db.query("insert into corporate_vendor_input values ($1)", [
		JSON.stringify(entries),
	]);
	const results = z
		.array(
			z.object({
				command: z.string(),
				rows: z.array(z.record(z.string(), z.string())),
			}),
		)
		.parse(await db.query(copy));
	const summary = results.find(
		(result) => result.command === "SELECT" && result.rows[0]?.entries,
	);
	assert.ok(summary);
	return Object.fromEntries(
		Object.entries(summary.rows[0] ?? {}).map(([k, v]) => [k, Number(v)]),
	);
}

const vendorRoles = async (db: Database) =>
	(
		await db.query(
			"select party_id, role from party_role where role = 'vendor' or role in ('lender', 'attorney', 'cpa') order by party_id, role",
		)
	).rows;

const corporateId = async (db: Database, slug: string) =>
	(await db.query("select id from corporate_vendor where slug = $1", [slug]))
		.rows[0]?.id as string;

async function directory(t: TestContext) {
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	const { db } = door;
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${JOE}', 'person', 'Example Partner'), ('${DELL}', 'person', 'Example Other Partner'),
			('${LOCAL}', 'company', 'Example Local Lending'), ('${SECOND_LOCAL}', 'company', 'Example Local Counsel');
		insert into app_user (id, slug, is_account_partner) values ('${JOE}', 'joe', true), ('${DELL}', 'dell', true);
		insert into role (slug, label, category_of) values ('vendor', 'Vendor', null),
			('lender', 'Lender', 'vendor'), ('attorney', 'Attorney', 'vendor'), ('cpa', 'CPA', 'vendor'),
			('client', 'Client', null);
		insert into party_role (party_id, role, relationship_level, owner_user_id, created_at) values
			('${LOCAL}', 'vendor', 3, '${JOE}', now() - interval '400 days'),
			('${SECOND_LOCAL}', 'vendor', null, '${DELL}', now() - interval '400 days');
		insert into party_role (party_id, role) values ('${LOCAL}', 'lender'), ('${SECOND_LOCAL}', 'attorney');
		insert into vendor_vertical (party_id, vertical) values ('${LOCAL}', 'dental');
		commit;`);
	await load(db, DIRECTORY);
	return { door, db };
}

test("the directory import stores each firm once, refuses bad input and never touches local vendors", async (t) => {
	const { db } = await directory(t);
	const { rows } = await db.query(
		`select slug, name, mvp, tier, verticals, geography, promoted_party_id, changed_by_job,
			array(select category from corporate_vendor_category c where c.corporate_vendor_id = v.id order by 1) as categories
		from corporate_vendor v order by slug`,
	);
	assert.deepEqual(rows, [
		{
			slug: "alpha-lending",
			name: "Example Alpha Lending",
			mvp: true,
			tier: "Example tier",
			verticals: ["dental", "veterinary"],
			geography: ["Nationwide"],
			promoted_party_id: null,
			changed_by_job: "corporate_directory",
			categories: ["lender"],
		},
		{
			slug: "birch-law",
			name: "Example Birch Law",
			mvp: false,
			tier: "Example tier",
			verticals: ["medical"],
			geography: ["OK", "TX"],
			promoted_party_id: null,
			changed_by_job: "corporate_directory",
			categories: ["attorney"],
		},
		{
			slug: "cedar-cpa",
			name: "Example Cedar CPA",
			mvp: false,
			tier: null,
			verticals: ["dental"],
			geography: ["FL"],
			promoted_party_id: null,
			changed_by_job: "corporate_directory",
			categories: ["cpa"],
		},
	]);
	assert.deepEqual(await vendorRoles(db), [
		{ party_id: LOCAL, role: "lender" },
		{ party_id: LOCAL, role: "vendor" },
		{ party_id: SECOND_LOCAL, role: "attorney" },
		{ party_id: SECOND_LOCAL, role: "vendor" },
	]);
	for (const [bad, message] of [
		[[entry("blank", { name: " " })], /Corporate vendor 1 has no slug or name/],
		[[entry("twice"), entry("twice")], /slug twice is listed twice/],
		[
			[entry("unknown", { categories: ["client"] })],
			/unknown names unknown vendor category client/,
		],
		[{ slug: "not-a-list" }, /Load one JSON array/],
	] as const) {
		await assert.rejects(load(db, bad), { message });
		await db.query("rollback");
	}
});

test("a directory rerun changes only what the file changed and keeps a partner's promotion", async (t) => {
	const { door, db } = await directory(t);
	const id = await corporateId(db, "cedar-cpa");
	const [status] = await door.save(
		{ user: "joe" },
		`vendors/corporate/${id}/promote`,
		{ idempotency_key: randomUUID() },
	);
	assert.equal(status, 201);
	const promoted = (
		await db.query(
			"select promoted_party_id from corporate_vendor where id = $1",
			[id],
		)
	).rows[0].promoted_party_id;
	const roles = await vendorRoles(db);
	assert.deepEqual(await load(db, DIRECTORY), {
		entries: 3,
		added: 0,
		updated: 0,
		categories_added: 0,
		categories_removed: 0,
		not_in_file: 0,
	});
	const changed = DIRECTORY.map((e) =>
		e.slug === "cedar-cpa"
			? { ...e, name: "Example Cedar Accounting", categories: ["lender"] }
			: e,
	).filter((e) => e.slug !== "birch-law");
	assert.deepEqual(await load(db, changed), {
		entries: 2,
		added: 0,
		updated: 1,
		categories_added: 1,
		categories_removed: 1,
		not_in_file: 1,
	});
	const { rows } = await db.query(
		`select name, promoted_party_id, array(select category from corporate_vendor_category c
			where c.corporate_vendor_id = v.id) as categories from corporate_vendor v where id = $1`,
		[id],
	);
	assert.deepEqual(rows, [
		{
			name: "Example Cedar Accounting",
			promoted_party_id: promoted,
			categories: ["lender"],
		},
	]);
	assert.deepEqual(await vendorRoles(db), roles);
	await load(db, DIRECTORY);
});

test("the database lets only a partner link a directory firm, to a real vendor, and keeps the link", async (t) => {
	const { db } = await directory(t);
	const id = await corporateId(db, "birch-law");
	const attempt = async (setup: string, party = SECOND_LOCAL) => {
		await db.query("begin");
		try {
			await db.query(setup);
			await db.query(
				"update corporate_vendor set promoted_party_id = $1 where id = $2",
				[party, id],
			);
			await db.query("set constraints all immediate");
		} finally {
			await db.query("rollback");
		}
	};
	await assert.rejects(
		attempt("select set_config('engine.job', 'corporate_directory', true)"),
		{ constraint: "corporate_vendor_partner_promotes" },
	);
	// A session's own temp tables cannot stand in for the partner list. Dropping cached plans lets the trigger see them.
	await assert.rejects(
		attempt(`select set_config('engine.job', 'old_system', true);
			insert into party (id, kind, name) values ('${ASSISTANT}', 'person', 'Example Assistant');
			insert into app_user (id, slug) values ('${ASSISTANT}', 'assistant');
			select set_config('engine.job', '', true);
			select set_config('engine.user_id', '${ASSISTANT}', true);
			create temp table app_user (id uuid, is_account_partner boolean) on commit drop;
			insert into pg_temp.app_user values ('${ASSISTANT}', true);
			discard plans;`),
		{ constraint: "corporate_vendor_partner_promotes" },
	);
	await assert.rejects(
		attempt(`select set_config('engine.user_id', '${JOE}', true)`, JOE),
		{
			constraint: "corporate_vendor_promoted_party_id_promoted_role_fkey",
		},
	);
	await assert.rejects(
		attempt(`select set_config('engine.user_id', '${JOE}', true);
			update corporate_vendor set promoted_party_id = '${LOCAL}' where id = '${id}'`),
		{ constraint: "corporate_vendor_promotion_stays" },
	);
});

test("directory firms never appear in the Vendors list, tiles or quiet follow-ups", async (t) => {
	const { door } = await directory(t);
	const read = async (path: string) => {
		const response = await door.request(
			{ user: "joe" },
			path,
			{ method: "GET" },
			{ DIRECTORY_READ_SCHEMA: "next" },
		);
		assert.equal(response.status, 200, path);
		return (await response.json()) as Record<string, unknown>;
	};
	const unpromoted = ["Example Alpha Lending", "Example Birch Law"];
	const list = (await read("vendors?scope=team&owner=all")) as {
		rows: { name: string }[];
	};
	const listed = list.rows.map(({ name }) => name);
	assert.ok(listed.includes("Example Local Lending"));
	for (const name of unpromoted) assert.ok(!listed.includes(name), name);
	const summary = (await read("vendors/summary")) as {
		categories: { slug: string; count: number }[];
	};
	assert.equal(summary.categories.find((c) => c.slug === "lender")?.count, 1);
	assert.equal(summary.categories.find((c) => c.slug === "attorney")?.count, 1);
	const quiet = (await read("quiet-follow-ups")) as {
		proposals: { name: string }[];
	};
	const alerted = quiet.proposals.map(({ name }) => name);
	assert.ok(alerted.includes("Example Local Lending"));
	for (const name of unpromoted) assert.ok(!alerted.includes(name), name);
});

test("partners search the directory by text, category, vertical, place and MVP", async (t) => {
	const { door, db } = await directory(t);
	const search = async (query: string) => {
		const response = await door.request(
			{ user: "dell" },
			`vendors/corporate${query}`,
			{ method: "GET" },
		);
		assert.equal(response.status, 200, query);
		const body = (await response.json()) as {
			rows: { slug: string }[];
			total: number;
		};
		assert.equal(body.total, body.rows.length);
		return body.rows.map(({ slug }) => slug);
	};
	assert.deepEqual(await search(""), [
		"alpha-lending",
		"birch-law",
		"cedar-cpa",
	]);
	assert.deepEqual(await search("?q=lease%20review"), ["birch-law"]);
	assert.deepEqual(await search("?q=practice%20FINANCE"), ["alpha-lending"]);
	assert.deepEqual(await search("?q=100%25"), []);
	assert.deepEqual(await search("?category=attorney"), ["birch-law"]);
	assert.deepEqual(await search("?vertical=Dental"), [
		"alpha-lending",
		"cedar-cpa",
	]);
	assert.deepEqual(await search("?geography=ok"), [
		"alpha-lending",
		"birch-law",
	]);
	assert.deepEqual(await search("?mvp=true&vertical=dental"), [
		"alpha-lending",
	]);
	const refused = await door.request(
		{ user: "dell" },
		"vendors/corporate?mvp=yes",
		{ method: "GET" },
	);
	assert.equal(refused.status, 400);
	await door.save(
		{ user: "dell" },
		`vendors/corporate/${await corporateId(db, "cedar-cpa")}/promote`,
		{ idempotency_key: randomUUID() },
	);
	const response = await door.request(
		{ user: "dell" },
		"vendors/corporate?category=cpa",
		{ method: "GET" },
	);
	const { rows } = (await response.json()) as {
		rows: {
			categories: unknown;
			promoted_vendor: { party_id: string; name: string } | null;
		}[];
	};
	assert.deepEqual(rows[0]?.categories, [{ slug: "cpa", label: "CPA" }]);
	assert.equal(rows[0]?.promoted_vendor?.name, "Example Cedar CPA");
});

test("a partner promotes a directory firm into the local network once, or links an existing vendor", async (t) => {
	const { door, db } = await directory(t);
	const alpha = await corporateId(db, "alpha-lending");
	const key = randomUUID();
	const promote = (id: string, body: object) =>
		door.save({ user: "dell" }, `vendors/corporate/${id}/promote`, body);
	const [created, first] = await promote(alpha, { idempotency_key: key });
	assert.equal(created, 201);
	assert.equal(first.existing, false);
	const party = first.party_id as string;
	const { rows } = await db.query(
		`select p.kind, p.name, pr.relationship_level, u.slug as owner,
			array(select role from party_role where party_id = p.id order by role) as roles
		from party p join party_role pr on pr.party_id = p.id and pr.role = 'vendor'
		join app_user u on u.id = pr.owner_user_id where p.id = $1`,
		[party],
	);
	assert.deepEqual(rows, [
		{
			kind: "company",
			name: "Example Alpha Lending",
			relationship_level: 0,
			owner: "dell",
			roles: ["lender", "vendor"],
		},
	]);
	assert.deepEqual(await promote(alpha, { idempotency_key: key }), [
		201,
		{ ...first, replayed: true },
	]);
	assert.deepEqual(
		await promote(alpha, { idempotency_key: randomUUID(), party_id: party }),
		[200, { id: alpha, party_id: party, existing: true }],
	);
	assert.deepEqual(
		await promote(alpha.toUpperCase(), {
			idempotency_key: randomUUID(),
			party_id: party.toUpperCase(),
		}),
		[200, { id: alpha, party_id: party, existing: true }],
	);
	const [conflict, refusal] = await promote(alpha, {
		idempotency_key: randomUUID(),
		party_id: LOCAL,
	});
	assert.equal(conflict, 409);
	assert.equal(refusal.error, "already_promoted");

	const birch = await corporateId(db, "birch-law");
	const [linked, link] = await promote(birch, {
		idempotency_key: randomUUID(),
		party_id: SECOND_LOCAL,
	});
	assert.equal(linked, 201);
	assert.equal(link.party_id, SECOND_LOCAL);
	assert.deepEqual(
		(
			await db.query(
				"select role, relationship_level from party_role where party_id = $1 order by role",
				[SECOND_LOCAL],
			)
		).rows,
		[
			{ role: "attorney", relationship_level: null },
			{ role: "vendor", relationship_level: null },
		],
	);
	const [missing] = await promote(randomUUID(), {
		idempotency_key: randomUUID(),
	});
	assert.equal(missing, 404);
});

test("merging two promoted vendors moves both directory firms to the survivor", async (t) => {
	const { door, db } = await directory(t);
	for (const [slug, party_id] of [
		["alpha-lending", LOCAL],
		["birch-law", SECOND_LOCAL],
	] as const) {
		const [status] = await door.save(
			{ user: "joe" },
			`vendors/corporate/${await corporateId(db, slug)}/promote`,
			{ idempotency_key: randomUUID(), party_id },
		);
		assert.equal(status, 201, slug);
	}
	await db.query(`begin;
		select set_config('engine.user_id', '${JOE}', true);
		set local role engine;
		select merge_party('${SECOND_LOCAL}', '${LOCAL}');
		set constraints all immediate;
		commit;`);
	const { rows } = await db.query(
		"select slug, promoted_party_id from corporate_vendor where promoted_party_id is not null order by slug",
	);
	assert.deepEqual(rows, [
		{ slug: "alpha-lending", promoted_party_id: LOCAL },
		{ slug: "birch-law", promoted_party_id: LOCAL },
	]);
});

test("the corporate vendor migration runs twice on a prior database and matches fresh storage", async () => {
	const prior = copyTest();
	await prior.setup();
	try {
		await prior.db.query(`
			drop table corporate_vendor_category, corporate_vendor;
			drop function corporate_vendor_promotion(), trimmed_texts(text[]);
			alter table role drop constraint role_category;
			delete from job where slug = 'corporate_directory';`);
		const migration = await readSchema("add-corporate-vendors.sql");
		await prior.db.query(migration);
		await prior.db.query(migration);
		const catalog = (database: Database) =>
			database.query(`
				with relations as (
					select oid, relname, relacl from pg_class
					where oid in ('next.corporate_vendor'::regclass, 'next.corporate_vendor_category'::regclass, 'next.role'::regclass)
				)
				select relname, 'table' as name, relacl::text as definition from relations
				union all
				select r.relname, a.attname, concat_ws(':', format_type(a.atttypid, a.atttypmod), a.attnotnull,
					a.attgenerated, pg_get_expr(d.adbin, d.adrelid), a.attacl)
				from relations r join pg_attribute a on a.attrelid = r.oid
				left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
				where a.attnum > 0 and not a.attisdropped
				union all
				select r.relname, c.conname, pg_get_constraintdef(c.oid)
				from relations r join pg_constraint c on c.conrelid = r.oid
				union all
				select r.relname, t.tgname, pg_get_triggerdef(t.oid)
				from relations r join pg_trigger t on t.tgrelid = r.oid where not t.tgisinternal
				union all
				select r.relname, c.relname, pg_get_indexdef(i.indexrelid)
				from relations r join pg_index i on i.indrelid = r.oid join pg_class c on c.oid = i.indexrelid
				union all
				select 'job', slug, label from job where slug = 'corporate_directory'
				union all
				select 'function', p.proname, concat_ws(':', p.proconfig::text, p.proacl::text, pg_get_functiondef(p.oid))
				from pg_proc p
				where p.oid in ('next.corporate_vendor_promotion()'::regprocedure, 'next.trimmed_texts(text[])'::regprocedure)
				order by 1, 2, 3`);
		const fresh = copyTest();
		await fresh.setup();
		try {
			assert.deepEqual(
				(await catalog(prior.db)).rows,
				(await catalog(fresh.db)).rows,
			);
		} finally {
			await fresh.cleanup();
		}
	} finally {
		await prior.cleanup();
	}
});
