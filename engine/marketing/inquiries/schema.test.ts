import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { copyTest, readSchema } from "../../test-copy.ts";

const { db, setup, cleanup } = copyTest();
const id = (n: number) =>
	`23260000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const offer = "lease_timeline_audit";
const post = id(2);
const code = "aud0001";
const prospect = id(3);

async function seed(database: typeof db) {
	await database.query(`
		set engine.job = 'intake';
		insert into role (slug, label) values ('lead', 'Lead');
		insert into stage (role, slug, label) values ('lead', 'new', 'New');
		insert into party (id, kind, name) values
			('${id(1)}', 'person', 'Example Partner'),
			('${id(4)}', 'person', 'Example Survivor');
		insert into app_user (id, slug, is_account_partner) values ('${id(1)}', 'partner_a', true);
		insert into social_account (id, platform, owner_party_id, handle)
		values ('${id(1)}', 'facebook', '${id(1)}', 'example-facebook');
		insert into post (id, social_account_id, platform, format, scheduled_at, status, published_at, platform_post_id)
		values ('${post}', '${id(1)}', 'facebook', 'text', '2025-01-01', 'published', '2025-01-01', '2326');
		insert into tracked_link (code, post_id, destination, offer)
		values ('${code}', '${post}', 'https://go.example.test/inquire/${code}', '${offer}');
	`);
}

before(async () => {
	await setup();
	await seed(db);
});
after(cleanup);

function transaction(run: () => Promise<void>) {
	return async () => {
		await db.query(
			"begin; set local role engine; set local engine.job = 'marketing_inquiry'",
		);
		try {
			await run();
		} finally {
			await db.query("rollback");
		}
	};
}

function addInquiry(
	outcome: string,
	partyId: string | null,
	email = "prospect@example.test",
) {
	return db.query(
		`insert into marketing_inquiry (id, link_code, post_id, offer, name, email, outcome, party_id)
		values ($1, $2, $3, $4, 'Dr. Example Prospect', nullif($5, ''), $6, $7)`,
		[id(5), code, post, offer, email, outcome, partyId],
	);
}

async function addLead() {
	await db.query(`
		insert into party (id, kind, name, how_found)
		values ('${prospect}', 'person', 'Dr. Example Prospect', 'marketing_post');
		insert into party_role (party_id, role, stage) values ('${prospect}', 'lead', 'new');
	`);
}

test(
	"a new lead needs tracked-link attribution when the inquiry commits",
	transaction(async () => {
		await addLead();
		await addInquiry("new_lead", prospect);
		await assert.rejects(db.query("commit"), {
			code: "23514",
			constraint: "marketing_inquiry_new_lead_attributed",
		});
		assert.deepEqual(
			(await db.query("select id from party where id = $1", [prospect])).rows,
			[],
		);
	}),
);

test(
	"an inquiry must carry a contact method",
	transaction(async () => {
		await assert.rejects(addInquiry("needs_review", null, ""), {
			code: "23514",
			constraint: "marketing_inquiry_reachable",
		});
	}),
);

test(
	"inquiry timing accepts the current buckets and legacy values",
	transaction(async () => {
		const timings = [
			"within_12_months",
			"twelve_to_24_months",
			"twenty_four_to_48_months",
			"over_48_months",
			"not_sure",
			"one_to_three_years",
			"over_three_years",
		];
		const insert = (values: string[]) =>
			db.query(
				`insert into marketing_inquiry (id, link_code, post_id, offer, name, email, outcome, timing)
			select gen_random_uuid(), $1, $2, $3, 'Example Prospect', 'prospect@example.test', 'needs_review', timing
			from unnest($4::text[]) as value(timing) returning timing`,
				[code, post, offer, values],
			);
		assert.deepEqual(
			(await insert(timings)).rows.map(({ timing }) => timing).sort(),
			timings.sort(),
		);
		await assert.rejects(insert(["soon"]), {
			code: "23514",
			constraint: "marketing_inquiry_timing_check",
		});
	}),
);

test(
	"SMS consent requires a complete audit record only when opted in",
	transaction(async () => {
		const proof = ["2027-01-12T15:04:00Z", `/inquire/${code}`, "v1"];
		const insert = (optIn: boolean | null, audit: (string | null)[]) =>
			db.query(
				`insert into marketing_inquiry (id, link_code, post_id, offer, name, email, outcome,
					sms_opt_in, sms_opt_in_at, sms_opt_in_route, sms_consent_version)
				values ($1, $2, $3, $4, 'Example Prospect', 'prospect@example.test', 'needs_review', $5, $6, $7, $8)`,
				[id(5), code, post, offer, optIn, ...audit],
			);
		for (const optIn of [false, true]) {
			for (const [index] of proof.entries()) {
				const audit = proof.map((value, field) =>
					(field === index) === optIn ? null : value,
				);
				await db.query("savepoint partial_consent");
				await assert.rejects(insert(optIn, audit), {
					code: "23514",
					constraint: "marketing_inquiry_sms_consent_complete",
				});
				await db.query("rollback to savepoint partial_consent");
			}
		}
		await db.query("savepoint null_opt_in");
		await assert.rejects(insert(null, [null, null, null]), { code: "23502" });
		await db.query("rollback to savepoint null_opt_in");
		await insert(true, proof);
	}),
);

test(
	"an offer link must land on the inquiry page for its own code",
	transaction(async () => {
		await assert.rejects(
			db.query(
				`insert into tracked_link (code, post_id, destination, offer)
		values ('aud0002', $1, 'https://go.example.test/inquire/aud0001', $2)`,
				[post, offer],
			),
			{
				code: "23514",
				constraint: "tracked_link_offer_page",
			},
		);
	}),
);

test(
	"known contacts must predate the inquiry transaction, including inserts in savepoints",
	transaction(async () => {
		await db.query("savepoint prospect");
		await addLead();
		await db.query("release savepoint prospect");
		await addInquiry("known_contact", prospect);
		await assert.rejects(
			db.query(
				"set constraints marketing_inquiry_new_lead_attributed immediate",
			),
			{
				code: "23514",
				constraint: "marketing_inquiry_new_lead_attributed",
			},
		);
	}),
);

test(
	"a new lead can be attributed after the inquiry insert in the same transaction",
	transaction(async () => {
		await addLead();
		await addInquiry("new_lead", prospect);
		await db.query(
			`insert into marketing_attribution (party_id, post_id, how, link_code)
		values ($1, $2, 'tracked_link', $3)`,
			[prospect, post, code],
		);
		await db.query("set constraints all immediate");
		assert.deepEqual(
			(
				await db.query(
					"select party_id, outcome from marketing_inquiry where id = $1",
					[id(5)],
				)
			).rows,
			[{ party_id: prospect, outcome: "new_lead" }],
		);
	}),
);

test(
	"no one can change or delete an inquiry outside a party merge",
	transaction(async () => {
		await addInquiry("known_contact", id(4));
		await db.query("reset role");
		for (const statement of [
			"update marketing_inquiry set party_id = $1",
			"update marketing_inquiry set party_id = $1, name = 'Example Edit'",
			"update marketing_inquiry set heard_about = 'Example Edit' where party_id = $1",
			`update marketing_inquiry set sms_opt_in = true, sms_opt_in_at = now(),
				sms_opt_in_route = '/inquire/aud0001', sms_consent_version = 'v1' where party_id = $1`,
			"delete from marketing_inquiry where party_id = $1",
		]) {
			await db.query("savepoint change_inquiry");
			await assert.rejects(db.query(statement, [id(4)]), {
				code: "23514",
				constraint: "marketing_inquiry_never_changes",
			});
			await db.query("rollback to savepoint change_inquiry");
		}
	}),
);

test(
	"merge_party repoints an inquiry and preserves its seen mark",
	transaction(async () => {
		await addInquiry("known_contact", id(4));
		await db.query(
			"insert into marketing_inquiry_seen (inquiry_id, seen_by_user_id) values ($1, $2)",
			[id(5), id(1)],
		);
		await db.query("set constraints all immediate");
		await db.query("select merge_party($1, $2)", [id(4), id(1)]);
		assert.deepEqual(
			(
				await db.query(
					`
		select i.id, i.party_id, s.seen_by_user_id from marketing_inquiry i
		join marketing_inquiry_seen s on s.inquiry_id = i.id where i.id = $1`,
					[id(5)],
				)
			).rows,
			[{ id: id(5), party_id: id(1), seen_by_user_id: id(1) }],
		);
	}),
);

test("the writer and reader have only the drawn inquiry grants", async () => {
	const { rows } = await db.query<{ grantee: string; privileges: string[] }>(`
		select grantee, array_agg(table_name || ':' || privilege_type order by table_name, privilege_type) as privileges
		from information_schema.table_privileges where table_schema = 'next'
			and table_name in ('inquiry_offer', 'inquiry_page_view', 'marketing_inquiry', 'marketing_inquiry_seen')
			and grantee in ('engine', 'engine_reader', 'PUBLIC')
		group by grantee order by grantee
	`);
	assert.deepEqual(rows, [
		{
			grantee: "engine",
			privileges: [
				"inquiry_offer:SELECT",
				"inquiry_page_view:INSERT",
				"inquiry_page_view:SELECT",
				"marketing_inquiry:INSERT",
				"marketing_inquiry:SELECT",
				"marketing_inquiry_seen:INSERT",
				"marketing_inquiry_seen:SELECT",
			],
		},
		{
			grantee: "engine_reader",
			privileges: [
				"inquiry_offer:SELECT",
				"inquiry_page_view:SELECT",
				"marketing_inquiry:SELECT",
				"marketing_inquiry_seen:SELECT",
			],
		},
	]);
	assert.deepEqual(
		(
			await db.query(`
		select grantee, table_name, column_name from information_schema.column_privileges
		where table_schema = 'next' and table_name in ('inquiry_offer', 'marketing_inquiry', 'marketing_inquiry_seen')
			and grantee in ('engine', 'engine_reader', 'PUBLIC') and privilege_type = 'UPDATE'
	`)
		).rows,
		[
			{
				grantee: "engine",
				table_name: "marketing_inquiry",
				column_name: "party_id",
			},
		],
	);
});

test("the inquiry migrations match the fresh catalog and a repeat changes nothing", async () => {
	const { db: migrated, setup, cleanup } = copyTest();
	const responses = await readSchema("add-marketing-inquiry-response.sql");
	const migration = await readSchema("add-marketing-inquiries.sql");
	const conversion = await readSchema("add-marketing-inquiry-conversion.sql");
	const offers = await readSchema("add-marketing-inquiry-offers.sql");
	const views = await readSchema("add-marketing-inquiry-views.sql");
	const timingBuckets = await readSchema(
		"add-marketing-inquiry-timing-buckets.sql",
	);
	const catalog = async () =>
		(
			await migrated.query(`
			with tables as (
				select * from pg_class where relnamespace = 'next'::regnamespace
					and relname in ('inquiry_offer', 'inquiry_page_view', 'tracked_link', 'marketing_inquiry', 'marketing_inquiry_seen', 'marketing_inquiry_response')
			)
			select
				array(select relname || ':' || coalesce(relacl::text, '') from tables order by relname) as tables,
				array(select relname || ':' || attname || ':' || format_type(atttypid, atttypmod)
					|| ':' || attnotnull || ':' || coalesce(pg_get_expr(adbin, adrelid), '')
					|| ':' || coalesce(attacl::text, '')
					from tables t join pg_attribute a on a.attrelid = t.oid
					left join pg_attrdef d on (d.adrelid, d.adnum) = (t.oid, a.attnum)
					where attnum > 0 and not attisdropped order by relname, attnum) as columns,
				array(select conname || ':' || convalidated || ':' || pg_get_constraintdef(c.oid)
					from pg_constraint c join tables t on t.oid = c.conrelid order by relname, conname) as constraints,
				array(select pg_get_indexdef(indexrelid) from pg_index i join tables t on t.oid = i.indrelid
					order by pg_get_indexdef(indexrelid)) as indexes,
				array(select pg_get_triggerdef(g.oid) from pg_trigger g join tables t on t.oid = g.tgrelid
					where not tgisinternal order by relname, tgname) as triggers,
				array(select pg_get_functiondef(oid) || ':' || coalesce(proacl::text, '')
					from pg_proc where pronamespace = 'next'::regnamespace
						and (proname = 'marketing_week' or proname like 'marketing_inquiry_%')
					order by proname) as functions,
				(select label from job where slug = 'marketing_inquiry') as job,
				(select jsonb_agg(o order by slug) from inquiry_offer o) as offers
		`)
		).rows;
	try {
		await setup();
		const fresh = await catalog();
		await migrated.query(`
			drop table inquiry_page_view, marketing_inquiry_response, marketing_inquiry_seen, marketing_inquiry;
			drop function marketing_inquiry_never_changes(), marketing_inquiry_new_lead_attributed();
			alter table tracked_link drop column offer;
			drop table inquiry_offer;
			delete from job where slug = 'marketing_inquiry';
			create or replace function marketing_week(owner_user_id uuid, week_start date) returns jsonb
				language sql stable security definer as $$ select '{}'::jsonb $$;
		`);
		await migrated.query(migration);
		await seed(migrated);
		await migrated.query(
			`insert into marketing_inquiry (id, link_code, post_id, offer, name, email, outcome, timing)
			values ($1, $3, $4, $5, 'Example Prospect', 'prospect@example.test', 'needs_review', 'one_to_three_years'),
				($2, $3, $4, $5, 'Example Prospect', 'prospect@example.test', 'needs_review', 'over_three_years')`,
			[id(5), id(6), code, post, offer],
		);
		await migrated.query(conversion);
		// A later migration redefines marketing_week.
		await migrated.query(await readSchema("add-performance-lesson-expiry.sql"));
		await migrated.query(offers);
		await migrated.query(offers);
		await migrated.query(views);
		await migrated.query(`
			alter table inquiry_page_view alter column link_code set not null;
			alter table marketing_inquiry drop column brief_opt_in;
		`);
		await migrated.query(views);
		await migrated.query(views);
		await migrated.query(timingBuckets);
		await migrated.query(timingBuckets);
		await migrated.query(responses);
		await migrated.query(responses);
		assert.deepEqual(await catalog(), fresh);
		assert.deepEqual(
			(await migrated.query("select timing from marketing_inquiry order by id"))
				.rows,
			[{ timing: "one_to_three_years" }, { timing: "over_three_years" }],
		);
		assert.deepEqual(
			(
				await migrated.query(
					"select slug from inquiry_offer where active order by slug",
				)
			).rows.map(({ slug }) => slug),
			[
				"fl_rent_tax",
				"lease_checklist",
				"lease_math_review",
				"lease_timeline_audit",
				"own_vs_lease_model",
				"site_benchmark",
			],
		);
		assert.deepEqual(
			(
				await migrated.query(
					`select heard_about, brief_opt_in, sms_opt_in, sms_opt_in_at, sms_opt_in_route,
				sms_consent_version from marketing_inquiry where id = $1`,
					[id(5)],
				)
			).rows,
			[
				{
					heard_about: null,
					brief_opt_in: false,
					sms_opt_in: false,
					sms_opt_in_at: null,
					sms_opt_in_route: null,
					sms_consent_version: null,
				},
			],
		);
		await assert.rejects(migrated.query(conversion), { code: "42701" });
		await migrated.query("rollback");
		await assert.rejects(migrated.query(migration), { code: "23505" });
		await assert.rejects(migrated.query("select 1"), { code: "25P02" });
		await migrated.query("rollback");
		await migrated.query(responses);
		await migrated.query(responses);
		assert.deepEqual(await catalog(), fresh);
	} finally {
		await cleanup();
	}
});
