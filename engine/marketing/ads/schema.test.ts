import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import pg from "pg";
import { copyTest, readSchema, useFixturePartners } from "../../test-copy.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const id = (n: number) =>
	`10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const partner = id(1);
const teammate = id(2);
const post = id(4);
const otherPost = id(5);
const january = "2027-01-01";
const february = "2027-02-01";
const approvedAt = "2027-01-08T15:00:00Z";

before(async () => {
	await setup();
	await useFixturePartners(db);
	await db.query(`
		set engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${partner}', 'person', 'Example Partner'), ('${teammate}', 'person', 'Example Teammate');
		insert into app_user (id, slug) values ('${partner}', 'partner_a'), ('${teammate}', 'teammate');
		insert into social_account (id, owner_party_id, platform, handle)
		values ('${id(3)}', '${partner}', 'facebook', 'example-page');
		insert into post (id, social_account_id, platform, format, scheduled_at, status, platform_post_id, published_at)
		values ('${post}', '${id(3)}', 'facebook', 'text', now(), 'published', 'example-post', now()),
			('${otherPost}', '${id(3)}', 'facebook', 'text', now(), 'published', 'another-post', now());
		insert into post_text (post_id, version, body)
		values ('${post}', 1, 'Example listing'), ('${otherPost}', 1, 'Another listing');
	`);
});
after(cleanup);

async function transaction(run: () => Promise<void>) {
	await db.query("begin");
	try {
		await run();
	} finally {
		await db.query("rollback");
	}
}

async function refuses(statement: string, constraint: string) {
	await db.query("savepoint candidate");
	await assert.rejects(db.query(statement), { constraint });
	await db.query("rollback to candidate; release candidate");
}

const draft = (
	ad: string,
	status = "draft",
) => `insert into ad (id, created_by_user_id, post_id, name, status)
	values ('${ad}', '${partner}', '${post}', 'Example ad', '${status}')`;

function version(
	ad: string,
	{
		number = 1,
		start = "2027-01-11T14:00:00Z",
		end = "2027-01-25T14:00:00Z",
		daily = 5000,
		lifetime = 50000,
		category = "default",
	} = {},
) {
	return `insert into ad_version (ad_id, version, created_by_user_id, post_id,
		text_version, headline, call_to_action, audience, placements, starts_at, ends_at,
		daily_cap_cents, lifetime_cap_cents, special_ad_category)
		values ('${ad}', ${number}, '${partner}', '${post}', 1, 'Example', 'LEARN_MORE',
		'{}', ARRAY['facebook'], '${start}', '${end}', ${daily}, ${lifetime},
		${category === "default" ? category : pg.escapeLiteral(category)})`;
}

const approval = (ad: string, number = 1, by = partner, at = approvedAt) =>
	`insert into ad_approval (ad_id, version, approved_by_user_id, approved_at)
	values ('${ad}', ${number}, '${by}', '${at}')`;

function move(ad: string, status: string) {
	const reason = ["stopped", "failed"].includes(status) ? "'example'" : "null";
	const finalAt = ["stopped", "failed", "ended", "discarded"].includes(status)
		? "now()"
		: "null";
	return `update ad set status = '${status}', reason = ${reason}, final_at = ${finalAt}
		where id = '${ad}'`;
}

const approve = (ad: string) => `${approval(ad)}; ${move(ad, "approved")}`;
const ceiling = (month: string, cents = 100000) =>
	`insert into ad_spend_ceiling values ('${month}', ${cents})`;

test("migration and fresh schema have the same paid ads catalog and a repeat rolls back", async () => {
	const fixture = copyTest();
	const migration = await readSchema("add-paid-ads.sql");
	const catalog = async () =>
		(
			await fixture.db.query(`
			with tables as (
				select oid, relname, relacl from pg_class
				where relnamespace = 'next'::regnamespace and relkind = 'r'
					and (relname like 'ad%' or relname = 'tracked_link')
			)
			select
				array(select relname || ':' || relacl::text from tables order by relname) as grants,
				array(select concat_ws(':', relname, attname, format_type(atttypid, atttypmod),
					attnotnull, attgenerated::text, pg_get_expr(adbin, adrelid), attacl::text)
					from tables join pg_attribute on attrelid = oid
					left join pg_attrdef on (adrelid, adnum) = (attrelid, attnum)
					where attnum > 0 and not attisdropped order by relname, attname) as columns,
				array(select conname || ':' || pg_get_constraintdef(pg_constraint.oid)
					from tables join pg_constraint on conrelid = tables.oid order by conname) as constraints,
				array(select pg_get_indexdef(indexrelid) from tables join pg_index on indrelid = oid
					order by pg_get_indexdef(indexrelid)) as indexes,
				array(select pg_get_triggerdef(pg_trigger.oid) from tables join pg_trigger on tgrelid = tables.oid
					where not tgisinternal order by relname, tgname) as triggers,
				array(select pg_get_functiondef(oid) || ':' || coalesce(proacl::text, '')
					from pg_proc where pronamespace = 'next'::regnamespace and proname like 'ad_%'
					order by proname) as functions
		`)
		).rows;
	try {
		await fixture.setup();
		const fresh = await catalog();
		await fixture.db.query(`
			alter table tracked_link drop column ad_id;
			drop table ad, ad_version, ad_approval, ad_handoff, ad_control, ad_spend_reading, ad_spend_ceiling;
			drop function ad_status_moves(), ad_never_changes(), ad_version_while_draft(),
				ad_approval_latest_version(), ad_approval_starts_ahead(), ad_approved_has_approval(),
				ad_approval_within_ceiling(), ad_month_commitment(date);
		`);
		await fixture.db.query(migration);
		assert.deepEqual(await catalog(), fresh);
		await assert.rejects(fixture.db.query(migration), { code: "42P07" });
		await assert.rejects(fixture.db.query("select 1"), { code: "25P02" });
		await fixture.db.query("rollback");
		assert.deepEqual(await catalog(), fresh);
	} finally {
		await fixture.cleanup();
	}
});

test("money columns are whole cents and immutable ad versions enforce the cap and flight rules", () =>
	transaction(async () => {
		const ad = id(10);
		await db.query(draft(ad));
		for (const [fields, constraint] of [
			[{ daily: 999 }, "ad_version_daily_cap_floor"],
			[{ lifetime: 9999 }, "ad_version_lifetime_cap_floor"],
			[{ daily: 60000 }, "ad_version_daily_within_lifetime"],
			[{ end: "2027-04-12T14:00:00Z" }, "ad_version_flight"],
			[{ number: 2 }, "ad_version_ad_id_previous_version_fkey"],
			[{ category: "employment" }, "ad_version_special_ad_category"],
		] as const) {
			await refuses(version(ad, fields), constraint);
		}
		await db.query(
			`${version(ad)}; ${version(ad, { number: 2, category: "housing" })}`,
		);
		const { rows } = await db.query(
			"select special_ad_category from ad_version where ad_id = $1 order by version",
			[ad],
		);
		assert.deepEqual(rows, [
			{ special_ad_category: "none" },
			{ special_ad_category: "housing" },
		]);
		const types = await db.query(`
			select column_name, data_type from information_schema.columns
			where table_schema = 'next' and table_name like 'ad%'
				and (column_name like '%_cents' or data_type in ('numeric', 'real', 'double precision'))
			order by column_name
		`);
		assert.deepEqual(
			types.rows,
			[
				"ceiling_cents",
				"daily_cap_cents",
				"lifetime_cap_cents",
				"spend_cents",
			].map((column_name) => ({ column_name, data_type: "bigint" })),
		);
	}));

test("an approval requires an account partner, the latest version, a future flight and a matching ad status", () =>
	transaction(async () => {
		const ad = id(11);
		await db.query(
			`${ceiling(january)}; ${draft(ad)}; ${version(ad)}; ${version(ad, { number: 2 })}`,
		);
		await refuses(approval(ad, 2, teammate), "ad_approval_by_account_partner");
		await refuses(approval(ad), "ad_approval_latest_version");
		await refuses(
			approval(ad, 2, partner, "2027-01-11T14:00:00Z"),
			"ad_approval_starts_ahead",
		);
		await refuses(
			`${move(ad, "approved")}; set constraints all immediate`,
			"ad_approved_has_approval",
		);
		await refuses(
			`${approval(ad, 2)}; set constraints all immediate`,
			"ad_approved_has_approval",
		);
		await db.query(
			`${approval(ad, 2)}; ${move(ad, "approved")}; set constraints all immediate`,
		);
		await refuses(version(ad, { number: 3 }), "ad_version_while_draft");
		for (const table of ["ad_version", "ad_approval"]) {
			for (const statement of [
				`update ${table} set version = 1`,
				`delete from ${table}`,
			])
				await refuses(
					`${statement} where ad_id = '${ad}'`,
					`${table}_never_changes`,
				);
		}
	}));

test("the monthly ceiling counts active caps and only the latest daily spend of stopped ads", () =>
	transaction(async () => {
		const first = id(20);
		const second = id(21);
		const third = id(22);
		const acrossMonths = id(23);
		await db.query(ceiling(january));
		for (const ad of [first, second, third, acrossMonths]) {
			await db.query(draft(ad));
			await db.query(
				version(ad, ad === acrossMonths ? { end: "2027-02-14T14:00:00Z" } : {}),
			);
		}
		await db.query(`${approve(first)}; ${move(first, "launching")}; ${move(first, "live")};
			${approve(second)}; set constraints all immediate; set constraints all deferred`);
		await refuses(
			`${approve(third)}; set constraints all immediate`,
			"ad_approval_within_ceiling",
		);
		await refuses(
			`${approve(acrossMonths)}; set constraints all immediate`,
			"ad_approval_needs_ceiling",
		);
		await db.query(`${ceiling(february)}; ${move(first, "stopped")}; ${move(second, "stopped")};
			insert into ad_spend_reading (ad_id, day, read_at, spend_cents, impressions, link_clicks)
			values ('${first}', '2027-01-11', '2027-01-11 13:00Z', 30000, 0, 0),
				('${first}', '2027-01-11', '2027-01-11 14:00Z', 40000, 0, 0);
			${approve(third)}; set constraints all immediate`);
		assert.equal(
			(await db.query("select ad_month_commitment($1) as committed", [january]))
				.rows[0].committed,
			"90000",
		);
	}));

test("concurrent approvals serialize on their shared ceiling", async () => {
	const first = id(30);
	const second = id(31);
	const date = "2027-03-01";
	await db.query(ceiling(date, 50000));
	for (const ad of [first, second]) {
		await db.query(
			`${draft(ad)}; ${version(ad, { start: "2027-03-11T14:00:00Z", end: "2027-03-12T14:00:00Z" })}`,
		);
	}
	const secondWriter = new pg.Client({
		connectionString,
		options: "-c search_path=next -c TimeZone=UTC",
	});
	await secondWriter.connect();
	try {
		for (const [writer, ad] of [
			[db, first],
			[secondWriter, second],
		] as const)
			await writer.query(`begin; set local role engine; ${approve(ad)}`);
		const results = await Promise.allSettled([
			db.query("commit"),
			secondWriter.query("commit"),
		]);
		const [failure] = results.filter((result) => result.status === "rejected");
		assert.equal(
			results.filter((result) => result.status === "fulfilled").length,
			1,
		);
		assert.equal(failure?.reason.constraint, "ad_approval_within_ceiling");
		assert.equal(
			(
				await db.query(
					"select count(*) from ad_approval where ad_id = any($1::uuid[])",
					[[first, second]],
				)
			).rows[0].count,
			"1",
		);
	} finally {
		await db.query("rollback");
		await secondWriter.end();
	}
});

test("ad status moves exactly as drawn and final ads cannot change", () =>
	transaction(async () => {
		const allowed: Record<string, string[]> = {
			draft: ["approved", "discarded"],
			approved: ["launching", "discarded", "stopped"],
			launching: ["live", "failed", "stopped"],
			live: ["paused", "stopped", "ended"],
			paused: ["live", "stopped", "ended"],
			stopped: [],
			ended: [],
			failed: [],
			discarded: [],
		};
		const paths = [
			[],
			["approved"],
			["approved", "launching"],
			["approved", "launching", "live"],
			["approved", "launching", "live", "paused"],
			["approved", "stopped"],
			["approved", "launching", "live", "ended"],
			["approved", "launching", "failed"],
			["discarded"],
		];
		for (const [i, path] of paths.entries()) {
			const ad = id(40 + i);
			const from = path.at(-1) ?? "draft";
			const allowedMoves = allowed[from] ?? [];
			await db.query(`${draft(ad)}; ${version(ad)}`);
			if (path[0] === "approved") await db.query(approval(ad));
			for (const status of path) await db.query(move(ad, status));
			for (const to of Object.keys(allowed)) {
				const moveStatus = move(ad, to);
				if (allowedMoves.length === 0) await refuses(moveStatus, "ad_final");
				else if (from === to || allowedMoves.includes(to)) {
					await db.query(
						`savepoint allowed_move; ${moveStatus}; rollback to allowed_move; release allowed_move`,
					);
				} else await refuses(moveStatus, "ad_status_moves");
			}
		}
		await refuses(
			`update ad set status = 'stopped', final_at = now() where id = '${id(41)}'`,
			"ad_stopped_or_failed_says_why",
		);
		await refuses(
			`update ad set status = 'discarded' where id = '${id(40)}'`,
			"ad_final_at",
		);
		await refuses(draft(id(60), "approved"), "ad_status_moves");
	}));

test("ad links match the post, controls have one pending ask, and Engine grants preserve history", () =>
	transaction(async () => {
		const ad = id(70);
		const link = (code: string, postId: string) =>
			`insert into tracked_link (code, post_id, destination, ad_id)
				values ('${code}', '${postId}', 'https://example.test', '${ad}')`;
		const control = `insert into ad_control (ad_id, action, requested_by_user_id)
			values ('${ad}', 'pause', '${partner}')`;
		await db.query(
			`${draft(ad)}; ${version(ad)}; ${version(ad, { number: 2 })}; ${approval(ad, 2)};
			insert into ad_handoff (ad_id, step, external_id) values ('${ad}', 'campaign', 'camp-1');
			set local role engine; ${control}`,
		);
		const checked = await db.query<{
			previous_version: number | null;
			created_at: string;
			by_account_partner: boolean;
			recorded_at: string;
		}>(`
			select v.previous_version, v.created_at, a.by_account_partner, h.recorded_at
			from ad_version v
			join ad_approval a on a.ad_id = v.ad_id and a.version = v.version
			join ad_handoff h on h.ad_id = v.ad_id and h.step = 'campaign'
			where v.ad_id = '${ad}' and v.version = 2
		`);
		assert.equal(checked.rows[0]?.previous_version, 1);
		assert.ok(checked.rows[0]?.created_at);
		assert.equal(checked.rows[0]?.by_account_partner, true);
		assert.ok(checked.rows[0]?.recorded_at);
		await refuses(link("ads0002", otherPost), "tracked_link_ad_promotes_post");
		await db.query(link("ads0001", post));
		await refuses(link("ads0002", post), "tracked_link_one_per_ad");
		await refuses(control, "ad_control_one_pending");
		await db.query(
			`update ad_control set outcome = 'applied', settled_at = now() where ad_id = '${ad}'; ${control}`,
		);
		await db.query("savepoint grants");
		for (const statement of [
			"update ad_spend_ceiling set ceiling_cents = 10000",
			"update ad_version set headline = 'Other'",
			"update ad_approval set version = 2",
			"update tracked_link set ad_id = null",
			...[
				"ad",
				"ad_version",
				"ad_approval",
				"ad_handoff",
				"ad_control",
				"ad_spend_reading",
				"ad_spend_ceiling",
			].map((table) => `delete from ${table}`),
		]) {
			await assert.rejects(db.query(statement), { code: "42501" });
			await db.query("rollback to grants");
		}
	}));
