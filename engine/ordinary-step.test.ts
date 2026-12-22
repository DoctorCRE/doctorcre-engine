import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { URL } from "node:url";
import { Kysely, PostgresDialect, sql } from "kysely";
import pg from "pg";
import type { DB } from "./next-database.d.ts";
import { openDealStep } from "./open-step.ts";
import {
	isOpenOrdinaryStep,
	isOpenOrdinaryUnlinkedCallStep,
	isOpenSingleSlotOrdinaryStep,
	isOrdinaryStep,
	isOrdinaryUnlinkedCallStep,
} from "./ordinary-step.ts";
import { copyTest } from "./test-copy.ts";

test("Engine queries use the shared ordinary-step predicates", () => {
	const engine = new URL("./", import.meta.url);
	const violations = globSync("**/*.ts", {
		cwd: engine,
		exclude: [
			"**/*.test.ts",
			"ordinary-step.ts",
			"own-claude/test-decision.ts",
			"test-step-completions.ts",
		],
	}).filter((path) =>
		/\bitem_title\b"?\s+is\s+null\b/i.test(
			readFileSync(new URL(path, engine), "utf8"),
		),
	);
	assert.deepEqual(violations.sort(), []);
});

const { db, setup, cleanup, connectionString } = copyTest();
const owner = "00000000-0000-4000-8000-000000000001";
const deal = "00000000-0000-4000-8000-000000000002";
const property = "00000000-0000-4000-8000-000000000003";
const call = "00000000-0000-4000-8000-000000000004";
const queries = new Kysely<DB>({
	dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString }) }),
});

before(async () => {
	await setup();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${owner}', 'person', 'Example Partner');
		insert into app_user (id, slug) values ('${owner}', 'example');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${owner}');
		insert into property (id, address) values ('${property}', 'Example Property');
		insert into activity (id, kind, happened_at) values ('${call}', 'call', '2026-01-01');
		insert into activity_about (activity_id, deal_id) values ('${call}', '${deal}');
		insert into next_step (what, deal_id, property_id, owner_party_id, resolution, item_title, source_ref, call_activity_id, call_evidence_quote) values
			('Open ordinary', '${deal}', null, '${owner}', null, null, null, null, null),
			('Done ordinary', '${deal}', null, '${owner}', 'done', null, null, null, null),
			('Deal item', '${deal}', null, '${owner}', null, 'Example Deal Item', 'example:item', null, null),
			('Call follow-up', '${deal}', null, '${owner}', null, null, null, '${call}', 'Please send the plan.'),
			('Property step', null, '${property}', '${owner}', null, null, null, null, null);
		commit;`);
});

after(async () => {
	await queries.destroy();
	await cleanup();
});

for (const alias of [undefined, "s", "existing"] as const) {
	test(`ordinary-step predicates match the expected rows with ${alias ?? "no alias"}`, async () => {
		const from = alias
			? sql`next_step as ${sql.ref(alias)}
				cross join (values (null, null, null, null)) as other(status, item_title, call_activity_id, property_id)`
			: sql`next_step`;
		for (const [predicate, expected] of [
			[
				isOrdinaryStep,
				["Call follow-up", "Done ordinary", "Open ordinary", "Property step"],
			],
			[
				isOpenOrdinaryStep,
				["Call follow-up", "Open ordinary", "Property step"],
			],
			[
				isOrdinaryUnlinkedCallStep,
				["Done ordinary", "Open ordinary", "Property step"],
			],
			[isOpenOrdinaryUnlinkedCallStep, ["Open ordinary", "Property step"]],
			[isOpenSingleSlotOrdinaryStep, ["Call follow-up", "Open ordinary"]],
		] as const) {
			const query = sql`select what from ${from}
				where ${predicate(alias)} order by what`.compile(queries);
			const { rows } = await db.query<{ what: string }>(query.sql, [
				...query.parameters,
			]);
			assert.deepEqual(
				rows.map(({ what }) => what),
				expected,
				predicate.name,
			);
		}
	});
}

test("the open deal step lookup can use the single-slot partial index in a generic plan", async () => {
	const lookup = sql`select existing.id ${openDealStep(deal, sql.val(owner), sql.val(false))}`;
	const { sql: statement } = lookup.compile(queries);
	await db.query("begin; set local enable_seqscan = off");
	try {
		const { rows } = await db.query<{ "QUERY PLAN": string }>(
			`explain (generic_plan, costs off) ${statement}`,
		);
		assert.match(
			rows.map((row) => row["QUERY PLAN"]).join("\n"),
			/next_step_one_open_per_owner/,
		);
	} finally {
		await db.query("rollback");
	}
});
