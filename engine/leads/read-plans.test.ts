import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import {
	CompiledQuery,
	Kysely,
	PostgresDialect,
	sql,
	type Transaction,
} from "kysely";
import pg from "pg";
import type { DB } from "../next-database.d.ts";
import { doorTest } from "../test-door.ts";
import { readNextLeadBoard } from "./board.ts";
import { readLeadCounts } from "./counts.ts";
import { readNextLeadDetail } from "./detail.ts";
import { DEFAULT_CADENCE, readQuietFollowUps } from "./quiet-follow-ups.ts";

const { db, setup, cleanup, readerUrl } = doorTest();
const partner = randomUUID();
const otherPartner = randomUUID();
const selected = randomUUID();
const archived = randomUUID();
const converted = randomUUID();
const quietLead = randomUUID();
const market = { id: randomUUID(), name: "Example Inlet" };
const OTHER_LEADS = 160;

before(async () => {
	await setup();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${partner}', 'person', 'Example Partner'),
			('${otherPartner}', 'person', 'Example Other Partner');
		insert into app_user (id, slug, is_account_partner) values ('${partner}', 'dell', true), ('${otherPartner}', 'joe', true);
		set local engine.job = '';
		set local engine.user_id = '${partner}';
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values
			('${quietLead}', 'person', 'Example Quiet', 'referral'),
			('${selected}', 'person', 'Example Selected', 'referral'),
			('${archived}', 'person', 'Example Archived', 'referral'),
			('${converted}', 'person', 'Example Converted', 'referral');
		insert into role (slug, label) values ('lead', 'Lead'), ('client_contact', 'Client contact');
		insert into stage (role, slug, label) values
			('lead', 'new', 'New'), ('lead', 'archived', 'Archived'), ('lead', 'opportunity', 'Opportunity');
		insert into market (id, name) values ('${market.id}', '${market.name}');
		update party set city = '${market.name}' where id in ('${selected}', '${archived}');
		alter table party_role disable trigger lead_stage_needs_evidence;
		insert into party_role (party_id, role, stage, created_at) values
			('${selected}', 'lead', 'new', now() - interval '80 days'),
			('${quietLead}', 'lead', 'new', now() - interval '80 days'),
			('${archived}', 'lead', 'archived', now() - interval '80 days'),
			('${converted}', 'lead', 'opportunity', now() - interval '80 days');
		with d as (insert into deal (name, owner_user_id)
			values ('Example Deal', '${partner}') returning id)
		insert into deal_party (deal_id, party_id, role)
			select id, '${converted}', 'client_contact' from d;
		with people as (
			insert into party (kind, name, how_found)
			select 'person', 'Example Other ' || i, 'referral' from generate_series(1, ${OTHER_LEADS}) i returning id
		)
		insert into party_role (party_id, role, stage, created_at)
			select id, 'lead', 'new', now() - interval '80 days' from people;
		insert into next_step (party_id, what, due_on, owner_party_id)
			select party_id, 'Example step', '2099-01-20', '${partner}'
			from party_role where stage = 'new' and party_id not in ('${selected}', '${quietLead}');
		with contacts as (
			insert into activity (kind, happened_at, summary, reached)
			select 'call', now() - make_interval(days => i), 'Example call', true
			from generate_series(0, 100) i returning id
		)
		insert into activity_about (activity_id, party_id) select id, '${selected}' from contacts;
		insert into next_step (party_id, what, due_on, owner_party_id)
			values ('${selected}', 'First example step', '2099-01-10', '${partner}'),
				('${selected}', 'Second example step', '2099-01-15', '${otherPartner}');
		set constraints all immediate;
		alter table party_role enable trigger lead_stage_needs_evidence;
		commit;
		analyze;`);
});
after(async () => {
	await db.query("rollback");
	await cleanup();
});

type Plan = {
	"Relation Name"?: string;
	"Parent Relationship"?: string;
	"Subplan Name"?: string;
	"Actual Loops": number;
	"Actual Rows": number;
	"Shared Hit Blocks": number;
	"Shared Read Blocks": number;
	Plans?: Plan[];
};

function nodes(plan: Plan): Plan[] {
	return [plan, ...(plan.Plans ?? []).flatMap(nodes)];
}

test("lead reads preserve results and batch the expensive scans under the reader role", async (t) => {
	const queries: CompiledQuery[] = [];
	const reader = new Kysely<DB>({
		dialect: new PostgresDialect({
			pool: new pg.Pool({ connectionString: readerUrl }),
		}),
		log: (event) => {
			if (event.level === "query") queries.push(event.query);
		},
	});
	const controlled = await reader
		.startTransaction()
		.setAccessMode("read only")
		.execute();
	const tx = controlled as Transaction<DB>;
	try {
		await sql`set local role engine_reader`.execute(tx);
		await sql`set local search_path = next_partner, next, pg_temp`.execute(tx);
		await sql`select set_config('engine.user_id', ${partner}, true), set_config('TimeZone', 'UTC', true)`.execute(
			tx,
		);

		async function explain(query: CompiledQuery) {
			const { rows } = await tx.executeQuery<{
				"QUERY PLAN": { Plan: Plan }[];
			}>(
				CompiledQuery.raw(
					`explain (analyze, buffers, timing off, format json) ${query.sql}`,
					[...query.parameters],
				),
			);
			const plan = rows[0]?.["QUERY PLAN"][0]?.Plan;
			assert.ok(plan);
			return plan;
		}

		const start = queries.length;
		const board = await readNextLeadBoard(tx);
		const boardQuery = queries[start];
		assert.ok(boardQuery);
		assert.ok(!board.error);
		assert.equal(board.leads.length, OTHER_LEADS + 4);
		assert.deepEqual(board.market_counts, [{ ...market, count: 2 }]);
		assert.deepEqual(
			board.leads.slice(-2).map(({ id, is_deal }) => [id, is_deal]),
			[
				[converted, true],
				[archived, false],
			],
		);
		const row = board.leads.find(({ party_id }) => party_id === selected);
		assert.ok(row);
		assert.equal(row.next_action_date, "2099-01-10");
		assert.equal(
			row.last_touch,
			row.reachability.successful_contact?.occurred_at,
		);

		await t.test(
			"the board shapes every lead without a per-lead subquery",
			async () => {
				const plan = await explain(boardQuery);
				assert.deepEqual(
					nodes(plan)
						.filter(
							(node) =>
								node["Parent Relationship"] === "SubPlan" &&
								node["Actual Loops"] > 1,
						)
						.map((node) => [node["Subplan Name"], node["Actual Loops"]]),
					[],
				);
			},
		);

		await t.test(
			"the drawer and both cursor paths each shape one lead",
			async () => {
				const start = queries.length;
				const first = await readNextLeadDetail(tx, selected, {
					correspondence: null,
					stageHistory: null,
				});
				assert.ok("detail" in first && first.detail);
				assert.deepEqual(Object.keys(first), [...Object.keys(board), "detail"]);
				const { correspondence, correspondence_page: page } = first.detail;
				assert.equal(correspondence.length, 100);
				assert.equal(page.total, 101);
				assert.equal(page.has_more, true);
				assert.ok(page.next_cursor);
				const next = await readNextLeadDetail(tx, selected, {
					correspondence: page.next_cursor,
					stageHistory: null,
				});
				assert.ok("detail" in next && next.detail);
				assert.deepEqual(next.detail.correspondence_page, {
					total: 101,
					has_more: false,
					next_cursor: null,
				});
				assert.equal(next.detail.correspondence.length, 1);
				assert.equal(
					correspondence.some(
						({ id }) => id === next.detail.correspondence[0]?.id,
					),
					false,
				);
				const stage = await readNextLeadDetail(tx, selected, {
					correspondence: null,
					stageHistory: "0",
				});
				assert.ok("detail" in stage && stage.detail);
				assert.deepEqual(stage.detail.stage_history, []);
				const projections = queries
					.slice(start)
					.filter(({ sql }) => sql.includes("as findings"));
				assert.equal(projections.length, 3);
				for (const query of projections) {
					const plan = await explain(query);
					t.diagnostic(
						JSON.stringify({
							drawerRows: plan["Actual Rows"],
							buffers: plan["Shared Hit Blocks"] + plan["Shared Read Blocks"],
						}),
					);
					assert.equal(plan["Actual Rows"], 1);
					const roles = nodes(plan).filter(
						(node) => node["Relation Name"] === "party_role",
					);
					assert.deepEqual(
						roles.map((node) => node["Actual Rows"] * node["Actual Loops"]),
						[1],
					);
				}
				for (const answer of [first, next, stage]) {
					assert.deepEqual(answer.market_counts, [{ ...market, count: 1 }]);
					assert.deepEqual(answer.leads, [
						{
							...row,
							reachability: {
								...row.reachability,
								evaluated_at: answer.generated_at,
							},
						},
					]);
				}
			},
		);

		await t.test(
			"board, Quiet and badges scan open steps once each",
			async () => {
				const start = queries.length;
				const quiet = await readQuietFollowUps(tx, DEFAULT_CADENCE, null);
				const countsStart = queries.length;
				const counts = await readLeadCounts(tx);
				assert.ok(!quiet.error);
				assert.deepEqual(
					quiet.proposals.map(({ party_id, basis }) => [party_id, basis]),
					[[quietLead, "created_at"]],
				);
				assert.deepEqual(counts, {
					schema_version: "lead-counts.v1",
					new_from_email: 0,
					follow_ups_late: 1,
					outreach_active: 0,
					hot_leads: 0,
					engaged: 1,
					etl_sent: 0,
				});
				const metrics = await Promise.all(
					[boardQuery, queries[start], queries[countsStart]].map(
						async (query) => {
							assert.ok(query);
							const plan = await explain(query);
							const scans = nodes(plan).filter(
								(node) =>
									node["Relation Name"] === "next_step" &&
									node["Actual Loops"] > 0,
							);
							return {
								loops: scans.map((node) => node["Actual Loops"]),
								buffers: plan["Shared Hit Blocks"] + plan["Shared Read Blocks"],
							};
						},
					),
				);
				t.diagnostic(JSON.stringify(metrics));
				assert.deepEqual(
					metrics.map(({ loops }) => loops),
					[[1], [1], [1]],
				);
			},
		);
	} finally {
		await controlled.rollback().execute();
		await reader.destroy();
	}
});
