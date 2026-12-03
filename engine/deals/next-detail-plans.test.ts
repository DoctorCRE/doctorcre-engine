import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Kysely, PostgresDialect, sql } from "kysely";
import pg from "pg";
import { setNextReadViewer } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { planNodes, readWithPlans } from "../test-read-plan.ts";
import { readNextDealDetail } from "./next-detail.ts";

const { db, setup, cleanup, connectionString, readerUrl, save } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const joe = id(1);
const dell = id(2);
const client = id(3);
const property = id(4);
const listingAgent = id(5);
const batchedDeal = id(10);
const cancelledTourDeal = id(11);
const busyMailDeal = id(12);
const outgoingEmail = id(20);
const newestBusyEmail = id(21);
const draftId = id(30);
const attemptId = id(31);
const cancelledTourId = id(40);
const otherCancelledTourId = id(41);
const guidanceItemId = id(50);
const multiRuleIds = Array.from({ length: 6 }, (_, i) => id(51 + i));
const offerOne = id(70);
const offerTwo = id(71);

const decide = (
	item: string,
	version: number,
	expected: string,
	result: string,
) =>
	db.query(
		`select from decide_knowledge_revision($1, $2, $3, $4,
			case when $4 = 'approved' then date '2026-01-01' end,
			case when $4 = 'approved' then date '2026-01-01' end)`,
		[item, version, expected, result],
	);

async function approve(item: string, version: number) {
	await decide(item, version, "draft", "proposed");
	await decide(item, version, "proposed", "approved");
}

before(async () => {
	await setup();
	await db.query(`
		set engine.job = 'old_system';
		insert into role (slug, label) values ('client', 'Client'), ('listing_agent', 'Listing agent') on conflict do nothing;
		insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
		insert into phase (slug, label)
		select phase, phase from unnest(array['pending', 'research', 'site_selection', 'negotiation',
			'legal', 'due_diligence', 'closing', 'closed']) phase
		on conflict do nothing;
		insert into deal_kind (slug, label) values ('lease', 'Lease') on conflict do nothing;
		select seed_knowledge_workflows();
		insert into party (id, kind, name, how_found) values
			('${joe}', 'person', 'Example Joe', null),
			('${dell}', 'person', 'Example Dell', null),
			('${client}', 'company', 'Example Client', 'referral'),
			('${listingAgent}', 'company', 'Example Owner Co', null);
		insert into app_user (id, slug) values ('${joe}', 'joe'), ('${dell}', 'dell');
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into property (id, address) values ('${property}', '100 Example Ave');
		insert into deal (id, name, kind, owner_user_id) values
			('${batchedDeal}', 'Example Batched Deal', 'lease', '${joe}'),
			('${cancelledTourDeal}', 'Example Cancelled Tour Deal', 'lease', '${joe}'),
			('${busyMailDeal}', 'Example Busy Mail Deal', 'lease', '${joe}');
		insert into deal_property (deal_id, property_id) values
			('${batchedDeal}', '${property}');
		insert into deal_party (deal_id, party_id, role) values
			('${batchedDeal}', '${client}', 'client'),
			('${batchedDeal}', '${listingAgent}', 'listing_agent'),
			('${cancelledTourDeal}', '${client}', 'client'),
			('${busyMailDeal}', '${client}', 'client');
		insert into claim_type (slug, label) values ('finality', 'Best and final') on conflict do nothing;
		insert into offer (id, deal_id, property_id, round, answers_round, from_party_id, from_role,
			offered_at, status, rent_per_sf_yr) values
			('${offerOne}', '${batchedDeal}', '${property}', 1, null, '${listingAgent}', 'listing_agent',
				'2026-01-05T15:00Z', 'countered', 30.00),
			('${offerTwo}', '${batchedDeal}', '${property}', 2, 1, '${client}', 'client',
				'2026-01-08T15:00Z', 'open', 27.50);
		insert into offer_claim (offer_id, claim_type, quote) values
			('${offerOne}', 'finality', 'Best and final rent.');
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${batchedDeal}', '2026-01-01T12:00:00Z', 'research'),
			('${cancelledTourDeal}', '2026-01-01T12:00:00Z', 'site_selection'),
			('${busyMailDeal}', '2026-01-01T12:00:00Z', 'negotiation');
		-- Workflow suggestion on batchedDeal
		set engine.job = 'workflow_suggestions';
		insert into proposal (id, kind, deal_id, proposed_by_job, what, evidence, todo_key)
		values ('${id(60)}', 'workflow_step', '${batchedDeal}', 'workflow_suggestions',
			'Send representation agreement', 'Workflow checklist step', 'representation');
		set engine.job = 'old_system';
		-- Filed outgoing email on batchedDeal with confirmed send_outcome for Joe
		insert into activity (id, kind, happened_at) values
			('${outgoingEmail}', 'email', '2026-01-10T15:00:00Z'),
			('${newestBusyEmail}', 'email', '2026-03-01T15:00:00Z');
		insert into email (activity_id, message_id, sender, subject, body, conversation_id) values
			('${outgoingEmail}', '<outgoing@example.test>', 'joe@example.test', 'Deal update', 'Sent update.', 'conv-batched'),
			('${newestBusyEmail}', '<newest-busy@example.test>', 'joe@example.test', 'Latest update', 'Latest body.', 'conv-busy');
		insert into email_mailbox (activity_id, user_id) values
			('${outgoingEmail}', '${joe}'),
			('${newestBusyEmail}', '${joe}');
		insert into activity_about (activity_id, deal_id) values
			('${outgoingEmail}', '${batchedDeal}'),
			('${newestBusyEmail}', '${busyMailDeal}');
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
		values ('${draftId}', '${outgoingEmail}', '${joe}', 'old_system', 'Deal update', 'Sent update.', 'Example evidence');
		-- Cancelled tours on cancelledTourDeal and busyMailDeal (none on batchedDeal)
		insert into tour_plan (id, deal_id, planned_on) values
			('${cancelledTourId}', '${cancelledTourDeal}', '2026-02-01'),
			('${otherCancelledTourId}', '${busyMailDeal}', '2026-02-02');
		insert into tour_stop (tour_plan_id, property_id, position) values
			('${cancelledTourId}', '${property}', 1),
			('${otherCancelledTourId}', '${property}', 1);
		update tour_plan set cancelled_at = '2026-01-20T12:00:00Z' where id in ('${cancelledTourId}', '${otherCancelledTourId}');
		set engine.job = '';
		set engine.user_id = '${joe}';
	`);
	await db.query(`begin;
		set local engine.job = 'old_system';
		alter table activity disable trigger record_change;
		alter table email disable trigger record_change;
		alter table activity_about disable trigger record_change;
		with older_mail as (
			insert into activity (id, kind, happened_at)
			select ('00000000-0000-4000-8000-' || lpad((5000 + n)::text, 12, '0'))::uuid,
				'email', '2026-01-01T00:00:00Z'::timestamptz + make_interval(hours => n)
			from generate_series(1, 505) n
			returning id
		)
		insert into email (activity_id, message_id, sender, subject, body)
		select id, '<busy-' || id || '@example.test>', 'client@example.test', 'Thread update', 'Body'
		from older_mail;
		insert into activity_about (activity_id, deal_id)
		select activity_id, '${busyMailDeal}' from email where message_id like '<busy-%@example.test>';
		set constraints all immediate;
		alter table activity enable trigger record_change;
		alter table email enable trigger record_change;
		alter table activity_about enable trigger record_change;
		commit;`);
	const workflows = await db.query<{ id: string }>("select id from workflow");
	for (const workflow of workflows.rows) await approve(workflow.id, 1);
	await db.query(await readSchema("enforce-workflow-proposal-key.sql"));
	await db.query(`
		insert into knowledge_item (id, kind) values ('${guidanceItemId}', 'company_rule');
		insert into knowledge_revision (item_id, title, notes)
		values ('${guidanceItemId}', 'Example deal guidance', 'Confirm tenant improvement budget early.');
		insert into knowledge_revision_topic (item_id, version, topic)
		values ('${guidanceItemId}', 1, 'deal_workflow');
		insert into knowledge_source (item_id, version, locator)
		values ('${guidanceItemId}', 1, 'Example playbook note');
		insert into knowledge_scope (item_id, version, todo_key, deal_id)
		values ('${guidanceItemId}', 1, 'representation', '${batchedDeal}');
	`);
	await approve(guidanceItemId, 1);
	for (const [index, ruleId] of multiRuleIds.entries()) {
		await db.query(`
			insert into knowledge_item (id, kind) values ('${ruleId}', 'company_rule');
			insert into knowledge_revision (item_id, title, notes)
			values ('${ruleId}', 'Example rule ${index + 1}', 'Confirm lease clause ${index + 1}.');
			insert into knowledge_revision_topic (item_id, version, topic)
			values ('${ruleId}', 1, 'deal_workflow');
			insert into knowledge_source (item_id, version, locator)
			values ('${ruleId}', 1, 'Example rule note ${index + 1}');
			insert into knowledge_scope (item_id, version, todo_key, deal_id)
			values ('${ruleId}', 1, 'representation', '${cancelledTourDeal}');
		`);
		await approve(ruleId, 1);
	}
	const [approved] = await save(
		{ user: "joe" },
		`reply-drafts/${draftId}/submission`,
		{
			idempotency_key: randomUUID(),
			version: 1,
			delivery_contract: "managed",
			subject: "Deal update",
			body: "Sent update.",
			to: "client@example.test",
			cc: "copy@example.test",
			document_ids: [],
		},
	);
	assert.equal(approved, 200);
	await db.query(`begin;
		set local engine.job = 'mail_capture';
		set local engine.user_id = '${joe}';
		update reply_draft_release set attempt_id = '${attemptId}', claim_token = '${id(32)}',
			claim_expires_at = now(), dispatched_at = now(), binding_id = 'binding-1'
		where draft_id = '${draftId}';
		select record_reply_sent_capture('${joe}', 'sent-item-1', 'binding-1', now(), '${outgoingEmail}');
		commit;`);
	await db.query("analyze;");
});
after(async () => {
	await db.query("rollback");
	await cleanup();
});

test("readNextDealDetail batches workflow guidance, workflow suggestion, and send_outcome into one query", async () => {
	const joeRead = await readWithPlans(
		readerUrl,
		joe,
		(tx) => readNextDealDetail(tx, batchedDeal, joe),
		() => true,
	);
	assert.equal(
		joeRead.queries.length,
		1,
		`expected 1 DB query for Deal page without email follow-ups or old record codes, got ${joeRead.queries.length}`,
	);
	assert.ok(!("error" in joeRead.result));
	assert.equal(joeRead.result.checklist.workflow?.state, "current");
	const repItem = joeRead.result.checklist.phases
		.flatMap((phase) => phase.items)
		.find((item) => item.id === "representation");
	assert.ok(
		repItem && "guidance" in repItem && Array.isArray(repItem.guidance),
	);
	assert.equal(repItem.guidance.length, 1);
	assert.partialDeepStrictEqual(repItem.guidance[0], {
		title: "Example deal guidance",
	});
	assert.equal(joeRead.result.workflow_suggestions.length, 1);
	assert.equal(
		joeRead.result.workflow_suggestions[0]?.what,
		"Send representation agreement",
	);
	const outgoing = joeRead.result.correspondence.find(
		(entry) => entry.activity_id === outgoingEmail,
	);
	assert.ok(outgoing && "send_outcome" in outgoing);
	assert.deepEqual(outgoing.send_outcome, {
		outcome: "confirmed_sent",
		draft_id: draftId,
		version: 2,
		attempt_id: attemptId,
		email_activity_id: outgoingEmail,
		failure_reason: null,
		retry_eligible: false,
	});
	// Partner visibility boundary: Dell must not see Joe's send_outcome
	const dellRead = await readWithPlans(
		readerUrl,
		dell,
		(tx) => readNextDealDetail(tx, batchedDeal, dell),
		() => true,
	);
	assert.equal(dellRead.queries.length, 1);
	assert.ok(!("error" in dellRead.result));
	const dellOutgoing = dellRead.result.correspondence.find(
		(entry) => entry.activity_id === outgoingEmail,
	);
	assert.ok(dellOutgoing);
	assert.equal("send_outcome" in dellOutgoing, false);
});

test("readNextDealDetail streamlines cancel-tour events without self-joining change", async () => {
	const withoutTour = await readWithPlans(
		readerUrl,
		joe,
		(tx) => readNextDealDetail(tx, batchedDeal, joe),
		() => true,
	);
	assert.doesNotMatch(
		withoutTour.queries[0]?.sql ?? "",
		/from change created join change c/,
		"cancel-tour must join tour_plan instead of self-joining change",
	);

	const withTour = await readWithPlans(
		readerUrl,
		joe,
		(tx) => readNextDealDetail(tx, cancelledTourDeal, joe),
		() => true,
	);
	assert.ok(!("error" in withTour.result));
	const cancelEvents = withTour.result.events.filter(
		(event) => event.verb === "cancel-tour",
	);
	assert.equal(cancelEvents.length, 1);
	assert.equal(cancelEvents[0]?.field, "cancelled_at");
	assert.equal(cancelEvents[0]?.old_value, null);
	assert.ok(typeof cancelEvents[0]?.new_value === "string");
	const [tourPlan] = withTour.plans;
	assert.ok(tourPlan);
	const tourPlanScans = [...planNodes(tourPlan)]
		.filter((node) => node["Relation Name"] === "tour_plan")
		.reduce((total, node) => total + node["Actual Loops"], 0);
	assert.ok(tourPlanScans >= 1, "cancel-tour should drive from tour_plan");
});

test("readNextDealDetail caps correspondence at 500 newest entries", async () => {
	const { result } = await readWithPlans(
		readerUrl,
		joe,
		(tx) => readNextDealDetail(tx, busyMailDeal, joe),
		() => false,
	);
	assert.ok(!("error" in result));
	assert.equal(result.correspondence.length, 500);
	assert.equal(result.correspondence[0]?.activity_id, newestBusyEmail);
});

async function countWorkflowCalls(deal: string) {
	const pool = new pg.Pool({ connectionString, max: 1 });
	const kysely = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
	try {
		await sql`set track_functions = 'all'`.execute(kysely);
		const readCounts = async () => {
			await sql`select pg_stat_force_next_flush()`.execute(kysely);
			await sql`select pg_stat_clear_snapshot()`.execute(kysely);
			const { rows } = await sql<{ funcname: string; calls: string }>`
				select funcname, calls::text
				from pg_stat_user_functions
				where schemaname = 'next'
					and funcname in ('workflow_plan_for_deal', 'workflow_steps_for_deal')
			`.execute(kysely);
			return new Map(
				rows.map(({ funcname, calls }) => [funcname, Number(calls)]),
			);
		};
		const before = await readCounts();
		const result = await kysely
			.transaction()
			.setIsolationLevel("repeatable read")
			.setAccessMode("read only")
			.execute(async (tx) => {
				await sql`set local role engine_reader`.execute(tx);
				await sql`set local search_path = next_partner, next, pg_temp`.execute(
					tx,
				);
				await sql`set local TimeZone = 'UTC'`.execute(tx);
				await setNextReadViewer(tx, joe);
				return readNextDealDetail(tx, deal, joe);
			});
		const after = await readCounts();
		return {
			result,
			planCalls:
				(after.get("workflow_plan_for_deal") ?? 0) -
				(before.get("workflow_plan_for_deal") ?? 0),
			stepsCalls:
				(after.get("workflow_steps_for_deal") ?? 0) -
				(before.get("workflow_steps_for_deal") ?? 0),
		};
	} finally {
		await kysely.destroy();
	}
}

test("readNextDealDetail materializes detail so workflow functions run once across approved rules", async () => {
	const { result, planCalls, stepsCalls } =
		await countWorkflowCalls(cancelledTourDeal);
	assert.ok(!("error" in result));
	assert.equal(result.checklist.workflow?.state, "current");
	const repItem = result.checklist.phases
		.flatMap((phase) => phase.items)
		.find((item) => item.id === "representation");
	assert.ok(
		repItem && "guidance" in repItem && Array.isArray(repItem.guidance),
	);
	assert.equal(repItem.guidance.length, multiRuleIds.length);
	assert.equal(
		planCalls,
		1,
		"workflow_plan_for_deal must run once instead of once per rule",
	);
	assert.equal(
		stepsCalls,
		1,
		"workflow_steps_for_deal must run once instead of once per rule",
	);

	const explained = await readWithPlans(
		readerUrl,
		joe,
		(tx) => readNextDealDetail(tx, cancelledTourDeal, joe),
		() => true,
	);
	const [plan] = explained.plans;
	assert.ok(plan);
	const detailScans = [...planNodes(plan)].filter(
		(node) => node["Node Type"] === "CTE Scan" && node["CTE Name"] === "detail",
	);
	assert.equal(
		detailScans.length,
		1,
		"detail CTE must be materialized and scanned once",
	);
	assert.equal(detailScans[0]?.["Actual Loops"], 1);
});

test("readNextDealDetail batches offers, claims, and sender labels inside the single materialized detail CTE", async () => {
	const explained = await readWithPlans(
		readerUrl,
		joe,
		(tx) => readNextDealDetail(tx, batchedDeal, joe),
		() => true,
	);
	assert.equal(
		explained.queries.length,
		1,
		`expected 1 DB query for Deal page with offers and claims, got ${explained.queries.length}`,
	);
	assert.ok(!("error" in explained.result));
	assert.equal(explained.result.offers.length, 2);
	assert.partialDeepStrictEqual(explained.result.offers[0], {
		id: offerOne,
		round: 1,
		from_party_id: listingAgent,
		from_party_name: "Example Owner Co",
		from_role: "listing_agent",
		from_role_label: "Listing agent",
		claims: [
			{
				claim_type: "finality",
				claim_type_label: "Best and final",
				quote: "Best and final rent.",
			},
		],
	});
	assert.partialDeepStrictEqual(explained.result.offers[1], {
		id: offerTwo,
		round: 2,
		answers_round: 1,
		from_party_id: client,
		from_party_name: "Example Client",
		from_role: "client",
		from_role_label: "Client",
		claims: [],
	});
	const [plan] = explained.plans;
	assert.ok(plan);
	const detailScans = [...planNodes(plan)].filter(
		(node) => node["Node Type"] === "CTE Scan" && node["CTE Name"] === "detail",
	);
	assert.equal(
		detailScans.length,
		1,
		"detail CTE must stay materialized and scanned once with offers and claims",
	);
	assert.equal(detailScans[0]?.["Actual Loops"], 1);
});
