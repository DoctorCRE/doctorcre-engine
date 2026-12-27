import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import { Kysely, PostgresDialect, sql, type Transaction } from "kysely";
import pg from "pg";
import { describeDocMatches } from "../doc-reads.ts";
import { setNextReadViewer } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { planNodes, readWithPlans } from "../test-read-plan.ts";
import { groundLeaseReadings, leaseReadingsOf } from "./lease-candidate.ts";
import { storedEvidence } from "./lease-projection.ts";
import { readFlaggedBoardDeals, readNextBoard } from "./next-board.ts";
import {
	nextDealDetailQuery,
	readNextDealClosingRoom,
	readNextDealContractReview,
	readNextDealDetail,
	readNextDealPage,
} from "./next-detail.ts";
import { readWorkflowGuidance } from "./plan-read.ts";
import { deals as dealRoutes } from "./routes.ts";
import { readWorkflowSuggestionStep } from "./workflow-suggestion-read.ts";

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

const evidenceDeal = id(73);
const evidenceTour = id(74);
const evidenceMeeting = id(75);
const unrelatedTour = id(76);
const unrelatedMeeting = id(77);
const evidenceLease = id(78);
const evidenceFile = id(79);
const acceptedOffer = id(80);
const unknownOffer = id(81);
const lender = id(82);
const introduction = id(83);
const evidenceVersion = id(84);
const evidenceInvoice = id(85);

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
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into party_email (party_id, address, label, is_primary) values ('${dell}', 'copy@example.test', 'work', true);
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

test("one settled workflow drives Plan, the board, Doc and suggestions without saving state", async () => {
	await db.query(`begin;
		set local engine.user_id = '${joe}';
		set local engine.job = 'old_system';
		insert into deal_reason (slug, label) values ('relocation', 'Relocation') on conflict do nothing;
		insert into typical_length (deal_kind, todo, days) values ('lease', 'market_survey', 13)
			on conflict (deal_kind, todo) do update set days = excluded.days;
		insert into role (slug, label, category_of) values ('lender', 'Lender', 'vendor') on conflict do nothing;
		insert into role (slug, label) values ('vendor', 'Vendor') on conflict do nothing;
		insert into party (id, kind, name) values ('${lender}', 'company', 'Example Lender');
		insert into party_role (party_id, role) values ('${lender}', 'vendor');
		insert into deal (id, name, reason, owner_user_id) values
			('${evidenceDeal}', 'Example deal with linked evidence', 'relocation', '${joe}'),
			('${evidenceInvoice}', 'Example deal with imported invoice', 'relocation', '${joe}');
		insert into deal_party (deal_id, party_id, role) values
			('${evidenceDeal}', '${client}', 'client'),
			('${evidenceDeal}', '${lender}', 'lender'),
			('${evidenceInvoice}', '${client}', 'client');
		insert into deal_property (deal_id, property_id) values ('${evidenceDeal}', '${property}');
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${evidenceDeal}', '2026-02-01T15:00:00Z', 'site_selection');
		insert into document (id, name, r2_key) values ('${evidenceFile}', 'Example executed lease', 'example-wave1-lease');
		insert into lease (id, party_id, property_id, deal_id) values
			('${evidenceLease}', '${client}', '${property}', '${evidenceDeal}');
		insert into lease_version (id, lease_id, version, document_id, executed_on, expiration_on) values
			('${evidenceVersion}', '${evidenceLease}', 1, '${evidenceFile}', '2026-02-15', '2036-02-15');
		insert into activity (id, kind, happened_at) values
			('${evidenceMeeting}', 'meeting', '2026-02-03T16:00:00Z'),
			('${unrelatedMeeting}', 'meeting', '2026-02-04T16:00:00Z');
		insert into activity_about (activity_id, deal_id) values
			('${evidenceMeeting}', '${evidenceDeal}'), ('${unrelatedMeeting}', '${evidenceInvoice}');
		insert into tour_plan (id, deal_id, planned_on) values
			('${evidenceTour}', '${evidenceDeal}', '2026-02-02'),
			('${unrelatedTour}', '${evidenceInvoice}', '2026-02-04');
		insert into tour_stop (tour_plan_id, property_id, position) values
			('${evidenceTour}', '${property}', 1),
			('${unrelatedTour}', '${property}', 1);
		update tour_plan set completed_activity_id = '${evidenceMeeting}' where id = '${evidenceTour}';
		update tour_plan set completed_activity_id = '${unrelatedMeeting}' where id = '${unrelatedTour}';
		insert into introduction (id, vendor_id, made_by, introduced_party_id, deal_id, introduced_on) values
			('${introduction}', '${lender}', 'vendor', '${client}', '${evidenceDeal}', '2026-02-06');
		insert into offer (id, deal_id, property_id, round, from_party_id, from_role, offered_at, status,
			import_source, import_id, import_record) values
			('${unknownOffer}', '${evidenceDeal}', '${property}', 1, '${client}', 'client',
				'2026-02-06T16:00:00Z', 'unknown', 'example', 'unknown-example', '{}'),
			('${acceptedOffer}', '${evidenceDeal}', '${property}', 2, '${client}', 'client',
				'2026-02-07T16:00:00Z', 'accepted', null, null, null);
		insert into imported_deal_invoiced (deal_id, invoiced_on) values ('${evidenceInvoice}', '2026-02-18');
		set local engine.job = '';
		select write_deal_todo_skip('${evidenceDeal}', 'market_survey', 'Example research already supplied');
		commit;`);

	const reads = () =>
		readWithPlans(
			readerUrl,
			joe,
			async (tx) => {
				const detail = await readNextDealDetail(tx, evidenceDeal, joe);
				assert.ok(!("error" in detail));
				const board = await readNextBoard(tx, { partner: "joe" });
				const picked = await nextDealDetailQuery(
					tx,
					evidenceDeal,
				).executeTakeFirstOrThrow();
				const suggestions = await readWorkflowSuggestionStep(tx, evidenceDeal);
				await readFlaggedBoardDeals(tx, { workspace: "all", account: null });
				const hints = await describeDocMatches(
					tx,
					[
						{
							ref: { kind: "deal", id: evidenceDeal },
							label: "Example deal with linked evidence",
							href: "/deals",
							city: null,
						},
					],
					true,
				);
				return { detail, board, picked, suggestions, hints };
			},
			() => false,
		);
	const observedTables =
		"'deal_todo_progress', 'playbook_completion', 'deal_plan_date', 'critical_date', 'deal_phase_change'";
	const changeSnapshot = () =>
		db.query(
			`select id from change where table_name in (${observedTables}) order by id`,
		);
	const before = await changeSnapshot();
	const {
		result: { detail, board, picked, suggestions, hints },
	} = await reads();
	const after = await changeSnapshot();
	assert.deepEqual(after.rows, before.rows);
	assert.equal(picked.kind, null);
	assert.equal(picked.workflow?.forecast_kind, "lease");
	assert.equal(picked.typical_lengths.market_survey, 13);
	assert.ok(picked.workflow?.steps.length);
	assert.ok(
		picked.workflow.steps.every(
			({ track }) => track === "main" || track === "alongside",
		),
	);
	assert.partialDeepStrictEqual(hints, [{ phase: "site_selection" }]);
	assert.equal(suggestions, null);
	const items = detail.checklist.phases.flatMap(({ items }) => items);
	const skipped = items.find(({ id }) => id === "market_survey")?.settlement;
	const proved = items.find(({ id }) => id === "tour_notes")?.settlement;
	assert.deepEqual(skipped, {
		todo_key: "market_survey",
		state: "partner_skipped",
		by: "joe",
		skip_reason: "Example research already supplied",
	});
	assert.deepEqual(proved, {
		todo_key: "tour_notes",
		state: "proved_on_day",
		corroborating: [],
		source: {
			source_kind: "tour_activity",
			source_id: evidenceMeeting,
			occurred_on: "2026-02-03",
		},
	});
	for (const rows of [
		detail.plan.rows,
		board.deals.find(({ id }) => id === evidenceDeal)?.timeline?.rows,
	]) {
		assert.partialDeepStrictEqual(rows, [
			{ id: "market_survey", settlement: skipped },
			{ id: "tour_notes", settlement: proved },
		]);
	}
	assert.deepEqual(
		picked.step_evidence.map(({ todo_key, source_id }) => [
			todo_key,
			source_id,
		]),
		[
			["business_terms", acceptedOffer],
			["executed_lease", evidenceVersion],
			["expiration_recorded", evidenceVersion],
			["introduce_lenders", introduction],
			["loi_grid", acceptedOffer],
			["loi_submission", unknownOffer],
			["loi_submission", acceptedOffer],
			["plan_tour_route", evidenceTour],
			["tour_notes", evidenceMeeting],
		],
	);
	const { rows } = await db.query(
		"select source_id, occurred_on::text from deal_step_evidence($1) where todo_key = 'invoice_recorded'",
		[evidenceInvoice],
	);
	assert.deepEqual(rows, [
		{ source_id: `imported:${evidenceInvoice}`, occurred_on: "2026-02-18" },
	]);
	const [jobStatus] = await save(
		{ job: "workflow_suggestions" },
		"deals/workflow-suggestions",
		{
			idempotency_key: randomUUID(),
		},
	);
	assert.equal(jobStatus, 200);
	const { rows: proposals } = await db.query(
		"select todo_key from workflow_suggestion where deal_id = $1",
		[evidenceDeal],
	);
	assert.deepEqual(proposals, []);
	assert.deepEqual((await changeSnapshot()).rows, before.rows);

	await db.query(
		"insert into deal_todo_progress (deal_id, todo_key, completed_at) values ($1, 'tour_notes', '2026-02-05T12:00Z')",
		[evidenceDeal],
	);
	const checked = (await reads()).result.detail.checklist.phases
		.flatMap(({ items }) => items)
		.find(({ id }) => id === "tour_notes");
	assert.partialDeepStrictEqual(checked, {
		finished_on: "2026-02-05",
		evidence_ref: "Legacy attestation",
		settlement: { todo_key: "tour_notes", state: "partner_checked", by: "joe" },
	});
	await db.query("select reopen_deal_todo($1, 'tour_notes')", [evidenceDeal]);
	const reopened = (await reads()).result.detail.checklist.phases
		.flatMap(({ items }) => items)
		.find(({ id }) => id === "tour_notes");
	assert.deepEqual(reopened?.settlement, proved);
});

test("readNextDealDetail filters correspondence by the deal's links without deduplicating them first", async () => {
	const { result, plans } = await readWithPlans(
		readerUrl,
		joe,
		(tx) => readNextDealDetail(tx, batchedDeal, joe),
		() => true,
	);
	assert.ok(!("error" in result));
	assert.deepEqual(
		result.correspondence.map(({ activity_id }) => activity_id),
		[outgoingEmail],
	);
	const [plan] = plans;
	assert.ok(plan);
	const dedupedLinks = [...planNodes(plan)].filter(
		(node) =>
			["Aggregate", "Unique", "SetOp"].includes(node["Node Type"]) &&
			node.Plans?.some(
				(child) =>
					["Append", "Merge Append"].includes(child["Node Type"]) &&
					[...planNodes(child)].some(
						(scan) => scan["Relation Name"] === "activity_about",
					),
			),
	);
	assert.deepEqual(
		dedupedLinks.map((node) => node["Node Type"]),
		[],
		"a union of activity links sorts or hashes every link before activity is read",
	);
});

test("the signed-in plan separates diligence decisions, stale proof and conditional placements", async () => {
	const purchase = randomUUID();
	const land = randomUUID();
	const oldFile = randomUUID();
	const lateFile = randomUUID();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into deal_kind (slug, label) values ('purchase','Purchase'), ('land','Land'), ('other','Other') on conflict do nothing;
		select seed_knowledge_workflows();
		insert into deal (id, kind, name, owner_user_id) values
			('${purchase}', 'purchase', 'Example purchase', '${joe}'), ('${land}', 'land', 'Example site', '${joe}');
		insert into deal_party (deal_id, party_id, role) values ('${purchase}', '${client}', 'client'), ('${land}', '${client}', 'client');
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${purchase}', '2026-01-02', 'due_diligence'), ('${land}', '2026-01-03', 'legal');
		insert into document_kind (slug, label) values ('other', 'Other') on conflict do nothing;
		insert into document (id, name, r2_key, deal_id, kind,content_type,sha256,bytes) values
			('${oldFile}', 'Example agreement', 'example/contract', '${purchase}', 'other','application/pdf',repeat('a',64),12);
		insert into critical_date (deal_id, kind, due_on, source, document_id) values
			('${purchase}', 'due_diligence', '2026-04-02', 'Example agreement', '${oldFile}');
		commit;`);
	const review = async (deal: string) => {
		const { result } = await readWithPlans(
			readerUrl,
			joe,
			(tx) => readNextDealPage(tx, deal, joe),
			() => false,
		);
		assert.ok(!("error" in result));
		assert.ok(result.plan.contract_review);
		return result.plan.contract_review;
	};
	assert.deepEqual((await review(purchase)).steps, []);
	const workflows = await db.query<{ id: string }>(
		"select id from workflow where deal_kind in ('purchase','other')",
	);
	await db.query(`
		update playbook_step set owner_role = 'counsel', track = 'alongside', subtasks = array['Example objection review']
			where todo_key = 'inspections' and workflow_id in (select id from workflow where deal_kind = 'purchase');
		insert into playbook_step (workflow_id,version,todo_key,phase,position,label,common,track)
			select id,1,'feasibility','legal',35,'Example conditional site review',true,'conditional' from workflow where deal_kind='other';`);
	for (const workflow of workflows.rows) await approve(workflow.id, 1);
	const first = await review(purchase);
	assert.deepEqual(first.lenders, []);
	assert.partialDeepStrictEqual(
		first.steps.find((step) => step.key === "inspections"),
		{
			owner_role: "counsel",
			subtasks: ["Example objection review"],
			track: "alongside",
		},
	);
	assert.ok(first.steps.some((step) => step.key === "financing_commitment"));
	assert.equal(
		first.steps.some((step) => step.key === "feasibility"),
		false,
	);
	assert.partialDeepStrictEqual(first.dates, [
		{
			status: "proposed",
			source: "Example agreement",
			conflict: false,
			outdated: false,
		},
	]);
	const site = await review(land);
	assert.equal(site.kind, "land");
	assert.ok(
		site.steps.some(
			(step) => step.key === "feasibility" && step.track === "conditional",
		),
	);
	assert.equal(
		site.steps.some((step) => step.key === "entitlements"),
		false,
	);
	await db.query(`begin; set local engine.job = 'old_system';
		insert into role (slug,label) values ('lender','Lender') on conflict do nothing;
		insert into deal_party (deal_id, party_id, role) values ('${purchase}', '${listingAgent}', 'lender');
		insert into document (id,name,r2_key,deal_id,kind,version,supersedes_id,content_type,sha256,bytes) values
			('${lateFile}','Example amendment','example/amendment','${purchase}','other',2,'${oldFile}','application/pdf',repeat('b',64),12);
		insert into critical_date (deal_id,kind,due_on,source,document_id) values
			('${purchase}','due_diligence','2026-04-06','Example revised date','${lateFile}');
		commit;`);
	const revised = await review(purchase);
	assert.deepEqual(revised.lenders, ["Example Owner Co"]);
	assert.partialDeepStrictEqual(revised.dates, [
		{ on: "2026-04-02", outdated: true, conflict: true },
		{ on: "2026-04-06", outdated: false, conflict: true },
	]);
	assert.deepEqual(
		(
			await db.query("select status from critical_date where deal_id=$1", [
				purchase,
			])
		).rows,
		[{ status: "proposed" }, { status: "proposed" }],
	);
	assert.deepEqual(
		(
			await db.query(
				"select todo_key from deal_todo_progress where deal_id=$1",
				[purchase],
			)
		).rows,
		[],
	);
});

test("lease improvements and relative rent follow the current lease version without inferring possession", async () => {
	const leaseId = randomUUID();
	const leaseDeal = randomUUID();
	const doc = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal (id,kind,name,owner_user_id) values ('${leaseDeal}','lease','Example build-out','${joe}');
		insert into deal_party (deal_id,party_id,role) values ('${leaseDeal}','${client}','client');
		insert into deal_property (deal_id,property_id) values ('${leaseDeal}','${property}');
		insert into document(id,name,r2_key) values ('${doc}','Example signed lease','example/review-lease');
		insert into lease (id, party_id, property_id, deal_id) values ('${leaseId}', '${client}', '${property}', '${leaseDeal}');
		insert into lease_version(lease_id,version,document_id,executed_on,expiration_on,ti_per_sf,rent_days_after_delivery)
			values ('${leaseId}',1,'${doc}','2026-03-01','2031-03-01',36.75,45);
		commit;`);
	const { result } = await readWithPlans(
		readerUrl,
		joe,
		(tx) => readNextDealPage(tx, leaseDeal, joe),
		() => false,
	);
	assert.ok(!("error" in result));
	const review = result.plan.contract_review;
	assert.ok(review);
	assert.equal(review.kind, "lease");
	assert.partialDeepStrictEqual(review.terms, {
		version: 1,
		ti_per_sf: 36.75,
		rent_days_after_delivery: 45,
		rent_starts_on: null,
		commencement_on: null,
	});
	assert.equal(
		review.steps.some((step) => step.key === "feasibility"),
		false,
	);
});

test("a filed redline is compared with the accepted round and the prior lease version without saving anything", async () => {
	const dealId = randomUUID();
	const leaseId = randomUUID();
	const signed = randomUUID();
	const redline = randomUUID();
	const attorney = randomUUID();
	const accepted = randomUUID();
	const purchase = randomUUID();
	const contract = randomUUID();
	const otherProperty = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into role (slug,label) values ('attorney','Attorney') on conflict do nothing;
		insert into deal_kind (slug, label) values ('purchase','Purchase') on conflict do nothing;
		insert into document_kind (slug, label) values ('lease','Lease'), ('other','Other') on conflict do nothing;
		insert into party (id, kind, name) values ('${attorney}', 'person', 'Example Counsel');
		insert into party_email (party_id, address, label) values ('${attorney}', 'counsel@example.test', 'work');
		insert into deal (id,kind,name,owner_user_id) values
			('${dealId}','lease','Example Dental Suite','${joe}'), ('${purchase}','purchase','Example Lot','${joe}');
		insert into deal_party (deal_id,party_id,role) values
			('${dealId}','${client}','client'), ('${dealId}','${attorney}','attorney'), ('${purchase}','${client}','client');
		insert into deal_property (deal_id,property_id) values ('${dealId}','${property}'), ('${purchase}','${property}');
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${dealId}', '2026-01-02', 'legal'), ('${purchase}', '2026-01-02', 'due_diligence');
		insert into offer (id, deal_id, property_id, round, from_party_id, from_role, offered_at, status,
			rent_per_sf_yr, ti_per_sf, other_terms) values
			('${accepted}', '${dealId}', '${property}', 1, '${client}', 'client', '2026-01-05T15:00Z', 'accepted',
				30.00, 40.00, 'Personal guaranty capped at 12 months of base rent.'),
			('${randomUUID()}', '${purchase}', '${property}', 1, '${client}', 'client', '2026-01-05T15:00Z', 'accepted',
				null, null, 'Buyer may assign to an affiliate before closing.');
		insert into document (id,name,r2_key,deal_id,kind,version,supersedes_id,content_type,sha256,bytes) values
			('${signed}','Example lease','example/lease-1','${dealId}','lease',1,null,'application/pdf',repeat('c',64),12),
			('${redline}','Example lease redline','example/lease-2','${dealId}','lease',2,'${signed}','application/pdf',repeat('d',64),12),
			('${contract}','Example purchase agreement','example/purchase','${purchase}','other',1,null,'application/pdf',repeat('e',64),12);
		insert into lease (id, party_id, property_id, deal_id) values ('${leaseId}', '${client}', '${property}', '${dealId}');
		with v as (insert into lease_version (lease_id,version,offer_id,document_id,expiration_on,rent_per_sf_yr,ti_per_sf,other_terms)
			values ('${leaseId}',1,'${accepted}','${signed}','2032-01-31',30.00,40.00,'Personal guaranty capped at 12 months of base rent.')
			returning id)
		insert into lease_option (lease_version_id,number,kind,notice_on,terms)
			select id, 1, 'renewal', '2031-06-30', 'Five years at market' from v;
		commit;`);
	// The stored reading is the real reader's, grounded on the page text it cites.
	const extract = async (
		deal: string,
		document: string,
		coverage: string,
		pages: string[],
		at: string,
	) => {
		await db.query("begin; set local engine.job = 'old_system'");
		await db.query(
			`with e as (insert into document_extraction (deal_id, document_id, extracted_at, method, extractor_version,
					text_format_version, status, pages)
				values ($1, $2, $3, 'pdf_text', $8, 'pages-v1', $4, $5) returning id)
			insert into document_extraction_projection (extraction_id, coverage, grounded) select id, $6, $7 from e`,
			[
				deal,
				document,
				at,
				pages.some((page) => page.trim()) ? "produced" : coverage,
				pages,
				coverage,
				coverage === "complete" || coverage === "partial"
					? JSON.stringify(
							storedEvidence(
								groundLeaseReadings(pages, leaseReadingsOf(pages)),
							),
						)
					: null,
				`pdf-${at}`,
			],
		);
		await db.query("commit");
	};
	const review = async (deal: string) => {
		const { result } = await readWithPlans(
			readerUrl,
			joe,
			(tx) => readNextDealPage(tx, deal, joe),
			() => false,
		);
		assert.ok(!("error" in result));
		return result.plan.contract_review?.comparison;
	};
	const blank = "Intentionally left blank.";
	await extract(
		dealId,
		redline,
		"complete",
		[
			"LEASE AGREEMENT\nGuaranty: Unlimited",
			blank,
			"Base rent: $32.00 per square foot per year",
			blank,
			"Option 1 kind: renewal\nOption 1 notice date: 2031-03-31",
		],
		"2026-02-01T12:00Z",
	);
	const readable = await review(dealId);
	assert.ok(readable);
	assert.equal(readable.draft, "Example lease redline version 2");
	assert.deepEqual(readable.against, [
		"Accepted offer round 1",
		"Lease version 1",
	]);
	assert.deepEqual(readable.unreadable_documents, []);
	assert.partialDeepStrictEqual(
		readable.findings.filter(({ clause }) => clause === "rent"),
		[
			{
				kind: "change",
				page: 3,
				agreed_citation: "Accepted offer round 1: $30.00 per sq ft per year",
				draft_citation:
					"Example lease redline version 2, page 3: $32.00 per sq ft per year",
			},
			{
				kind: "change",
				page: 3,
				agreed_citation: "Lease version 1: $30.00 per sq ft per year",
			},
		],
	);
	assert.partialDeepStrictEqual(
		readable.findings.find(({ clause }) => clause === "options"),
		{
			kind: "change",
			page: 5,
			agreed_citation:
				"Lease version 1, option 1: renewal, notice by 2031-06-30, Five years at market",
			draft_citation:
				"Example lease redline version 2, page 5: notice by 2031-03-31",
		},
	);
	assert.partialDeepStrictEqual(
		readable.findings.find(({ clause }) => clause === "expiration"),
		{
			kind: "omission",
			draft_citation:
				"Example lease redline version 2: Not found in readable pages",
		},
	);
	assert.equal(readable.transmittal.to, "Example Counsel");
	assert.deepEqual(readable.transmittal.emails, ["counsel@example.test"]);
	assert.match(
		readable.transmittal.subject,
		/^Example Dental Suite: review of Example lease redline version 2$/,
	);
	assert.partialDeepStrictEqual(
		readable.findings.find(({ clause }) => clause === "guaranty"),
		{
			kind: "change",
			page: 1,
			agreed_citation:
				'Accepted offer round 1: "Personal guaranty capped at 12 months of base rent."',
			draft_citation:
				'Example lease redline version 2, page 1: "LEASE AGREEMENT Guaranty: Unlimited"',
		},
	);

	await db.query(`begin; set local engine.job = 'old_system';
		insert into property (id, address) values ('${otherProperty}', '200 Example Ave');
		insert into deal_property (deal_id, property_id) values ('${dealId}', '${otherProperty}');
		update offer set status = 'superseded' where id = '${accepted}';
		insert into offer (id, deal_id, property_id, round, from_party_id, from_role, offered_at, status, rent_per_sf_yr)
		values ('${randomUUID()}', '${dealId}', '${otherProperty}', 2, '${client}', 'client', '2026-02-01T15:00Z', 'accepted', 50.00);
		commit;`);
	const linked = await review(dealId);
	assert.deepEqual(
		linked?.against,
		["Accepted offer round 1", "Lease version 1"],
		"the lease's own round stands over a later round for another property",
	);
	assert.equal(
		linked?.findings.find(({ clause }) => clause === "rent")?.agreed_citation,
		"Accepted offer round 1: $30.00 per sq ft per year",
	);

	await extract(dealId, redline, "no_text", [], "2026-02-02T12:00Z");
	const scanned = await review(dealId);
	assert.ok(scanned);
	assert.deepEqual(scanned.unreadable_documents, [
		{
			id: redline,
			name: "Example lease redline",
			version: 2,
			coverage: "no_text",
			reason: "no page has readable text",
		},
	]);
	assert.equal(
		scanned.findings.some(({ kind }) => kind === "omission"),
		false,
	);
	assert.partialDeepStrictEqual(
		scanned.findings.find(({ clause }) => clause === "expiration"),
		{
			kind: "unreadable",
			draft_citation:
				"Example lease redline version 2: Unreadable scan (no page has readable text)",
		},
	);

	await extract(
		purchase,
		contract,
		"partial",
		["PURCHASE AGREEMENT", ""],
		"2026-02-01T12:00Z",
	);
	const agreement = await review(purchase);
	assert.ok(agreement);
	assert.equal(agreement.draft, "Example purchase agreement version 1");
	assert.deepEqual(agreement.against, ["Accepted offer round 1"]);
	assert.partialDeepStrictEqual(agreement.findings, [
		{
			clause: "assignment",
			kind: "unreadable",
			agreed_citation:
				'Accepted offer round 1: "Buyer may assign to an affiliate before closing."',
		},
	]);
	assert.equal(agreement.transmittal.to, "Counsel");

	const { rows } = await db.query(
		`select (select count(*) from lease_version where lease_id = $1)::int as versions,
			(select count(*) from offer where deal_id = $2 and status = 'accepted')::int as accepted,
			(select count(*) from deal_todo_progress where deal_id = $2)::int as progress`,
		[leaseId, dealId],
	);
	assert.deepEqual(rows, [{ versions: 1, accepted: 1, progress: 0 }]);
});

test("the closing room reads filed signatures and payment changes without sending, sharing or closing", async () => {
	const dealId = randomUUID();
	const counsel = randomUUID();
	const title = randomUUID();
	const statement = randomUUID();
	const agreement = randomUUID();
	const letter = randomUUID();
	const firstWire = randomUUID();
	const changedWire = randomUUID();
	const tourNote = randomUUID();
	const dellOnly = randomUUID();
	const unowned = randomUUID();
	const revoked = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into role (slug,label) values ('attorney','Attorney'), ('title','Title') on conflict do nothing;
		insert into deal_kind (slug, label) values ('purchase','Purchase') on conflict do nothing;
		insert into document_kind (slug, label) values ('other','Other') on conflict do nothing;
		insert into party (id, kind, name) values
			('${counsel}', 'person', 'Example Closing Counsel'), ('${title}', 'company', 'Example Title Co');
		insert into party_email (party_id, address, label) values
			('${counsel}', 'closing-counsel@example.test', 'work'), ('${title}', 'title@example.test', 'work');
		insert into deal (id,kind,name,owner_user_id) values ('${dealId}','purchase','Example Clinic Building','${joe}');
		insert into deal_party (deal_id,party_id,role) values
			('${dealId}','${client}','client'), ('${dealId}','${counsel}','attorney'), ('${dealId}','${title}','title');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${dealId}', '2026-01-02', 'closing');
		insert into document (id,name,r2_key,deal_id,kind,version,content_type,sha256,bytes) values
			('${statement}','Example settlement statement','example/settlement','${dealId}','other',1,'application/pdf',repeat('f',64),12),
			('${agreement}','Example purchase agreement','example/psa','${dealId}','other',1,'application/pdf',repeat('0',64),12),
			('${letter}','Example payment letter.pdf','example/payment-letter','${dealId}','other',1,'application/pdf',repeat('c',64),12);
		insert into activity (id, kind, happened_at) values
			('${firstWire}', 'email', '2026-01-10T15:00:00Z'),
			('${changedWire}', 'email', '2026-01-12T15:00:00Z'),
			('${tourNote}', 'email', '2026-01-11T15:00:00Z'),
			('${dellOnly}', 'email', '2026-01-12T16:00:00Z'),
			('${unowned}', 'email', '2026-01-12T17:00:00Z'),
			('${revoked}', 'email', '2026-01-12T18:00:00Z');
		insert into email (activity_id, message_id, sender, subject, body) values
			('${firstWire}', '<wire-1@example.test>', 'escrow@example.test', 'Wire instructions',
				'Routing number 999990002, account number 123456789.'),
			('${changedWire}', '<wire-2@example.test>', 'escrow@example.test', 'Updated wire instructions',
				'Please disregard the previous instructions. New routing 999990003, account number 987654321.'),
			('${tourNote}', '<tour@example.test>', 'joe@example.test', 'Tour follow-up', 'Thanks for walking the building.'),
			('${dellOnly}', '<wire-dell@example.test>', 'escrow@example.test', 'Changed wire instructions',
				'New routing 999990004, account number 111122223333.'),
			('${unowned}', '<wire-unowned@example.test>', 'escrow@example.test', 'Revised wire instructions',
				'New routing 999990005, account number 444455556666.'),
			('${revoked}', '<wire-revoked@example.test>', 'escrow@example.test', 'Replacement wire instructions',
				'New routing 999990006, account number 777788889999.');
		insert into activity_about (activity_id, deal_id) values
			('${firstWire}', '${dealId}'), ('${changedWire}', '${dealId}'), ('${tourNote}', '${dealId}'),
			('${dellOnly}', '${dealId}'), ('${unowned}', '${dealId}'), ('${revoked}', '${dealId}');
		insert into email_mailbox (activity_id, user_id) values
			('${firstWire}', '${joe}'), ('${changedWire}', '${joe}'), ('${tourNote}', '${joe}'),
			('${dellOnly}', '${dell}'), ('${revoked}', '${joe}');
		delete from email_mailbox where activity_id = '${revoked}';
		commit;`);
	const extract = async (document: string, pages: string[]) => {
		await db.query("begin; set local engine.job = 'old_system'");
		await db.query(
			`with e as (insert into document_extraction (deal_id, document_id, extracted_at, method, extractor_version,
					text_format_version, status, pages)
				values ($1, $2, '2026-01-13T12:00Z', 'pdf_text', 'pdf-closing', 'pages-v1', 'produced', $3) returning id)
			insert into document_extraction_projection (extraction_id, coverage, grounded) select id, 'complete', $4 from e`,
			[
				dealId,
				document,
				pages,
				JSON.stringify(
					storedEvidence(groundLeaseReadings(pages, leaseReadingsOf(pages))),
				),
			],
		);
		await db.query("commit");
	};
	await extract(statement, [
		"SETTLEMENT STATEMENT\nBuyer: ____________\nSeller: ____________",
	]);
	await extract(agreement, [
		"PURCHASE AGREEMENT\nBuyer: Example Client",
		"DocuSign Envelope ID: 0000\nSigned by: Example Client",
	]);
	await extract(letter, [
		"Updated payment instructions\nPlease use these for the deposit.",
	]);
	const page = async (deal: string) => {
		const { result } = await readWithPlans(
			readerUrl,
			joe,
			(tx) => readNextDealPage(tx, deal, joe),
			() => false,
		);
		assert.ok(!("error" in result));
		return result.plan;
	};
	const room = (await page(dealId)).closing_room;
	assert.ok(room);
	assert.partialDeepStrictEqual(room.closing_statement, {
		state: "unsigned",
		blocks_won: true,
		message: "Unsigned closing statement — cannot mark deal won",
		document: { id: statement, name: "Example settlement statement" },
	});
	assert.partialDeepStrictEqual(room.final_agreements, [
		{ id: agreement, signature: "signed", version: 1 },
	]);
	const states = new Map(room.readiness.map(({ key, state }) => [key, state]));
	assert.equal(states.get("entity"), "ready");
	assert.equal(states.get("attorney"), "ready");
	assert.equal(states.get("title"), "ready");
	assert.equal(states.get("signatures"), "missing");
	assert.deepEqual(
		room.payment.alerts.map(({ kind }) => kind),
		["changed", "changed", "conflicting", "conflicting"],
	);
	assert.deepEqual(room.payment.alerts[1]?.sources, [
		"Example payment letter.pdf",
	]);
	assert.equal(
		room.payment.mentions,
		3,
		"only Joe's own mailbox and the filed letter are read",
	);
	assert.doesNotMatch(
		JSON.stringify(room),
		/999990002|999990003|123456789|987654321|ending (?:0004|0005|0006|3333|6666|9999)|Changed wire|Revised wire|Replacement wire/,
	);
	assert.equal(
		room.packets.closing.to,
		"Example Closing Counsel, Example Title Co, Example Client",
	);
	assert.deepEqual(room.packets.closing.emails, [
		"closing-counsel@example.test",
		"title@example.test",
	]);
	assert.match(
		room.packets.documents.body,
		/Example purchase agreement · Other · version 1 · Signed/,
	);

	const { result: unsigned } = await readWithPlans(
		readerUrl,
		joe,
		(tx) => readNextDealDetail(tx, dealId),
		() => false,
	);
	assert.ok(!("error" in unsigned));
	assert.equal(
		"closing_room" in unsigned.plan,
		false,
		"only the signed-in page reads the closing room",
	);
	assert.equal(
		(await page(batchedDeal)).closing_room,
		undefined,
		"an early deal has no closing room",
	);

	const { rows } = await db.query(
		`select d.closed_value,
			(select count(*) from deal_phase_change p where p.deal_id = d.id)::int as phase_moves,
			(select count(*) from reply_draft r where r.email_activity_id in ($2, $3))::int as drafts,
			(select count(*) from portal_release r where r.deal_id = d.id)::int as releases
		from deal d where d.id = $1`,
		[dealId, firstWire, changedWire],
	);
	assert.deepEqual(rows, [
		{ closed_value: null, phase_moves: 1, drafts: 0, releases: 0 },
	]);
});

test("a fully executed lease opens the closing room before Legal, and reworded payment changes in mail are caught", async () => {
	const dealId = randomUUID();
	const lease = randomUUID();
	const updated = randomUUID();
	const changed = randomUUID();
	const bare = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal_kind (slug, label) values ('lease','Lease') on conflict do nothing;
		insert into document_kind (slug, label) values ('lease','Lease') on conflict do nothing;
		insert into deal (id,kind,name,owner_user_id) values ('${dealId}','lease','Example Suite Lease','${joe}');
		insert into deal_party (deal_id,party_id,role) values ('${dealId}','${client}','client');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${dealId}', '2026-01-02', 'negotiation');
		insert into document (id,name,r2_key,deal_id,kind,version,content_type,sha256,bytes) values
			('${lease}','Example suite lease - fully executed','example/lease-executed','${dealId}','lease',1,'application/pdf',repeat('e',64),12);
		insert into activity (id, kind, happened_at) values
			('${updated}', 'email', '2026-01-10T15:00:00Z'),
			('${changed}', 'email', '2026-01-11T15:00:00Z'),
			('${bare}', 'email', '2026-01-12T15:00:00Z');
		insert into email (activity_id, message_id, sender, subject, body) values
			('${updated}', '<pay-1@example.test>', 'landlord@example.test', 'Updated payment instructions', 'Please use these going forward.'),
			('${changed}', '<pay-2@example.test>', 'landlord@example.test', 'Funding', 'Our wire instructions changed this week.'),
			('${bare}', '<pay-3@example.test>', 'landlord@example.test', 'Deposit', 'Account: 33334444');
		insert into activity_about (activity_id, deal_id) values
			('${updated}', '${dealId}'), ('${changed}', '${dealId}'), ('${bare}', '${dealId}');
		insert into email_mailbox (activity_id, user_id) values
			('${updated}', '${joe}'), ('${changed}', '${joe}'), ('${bare}', '${joe}');
		commit;`);
	const { result } = await readWithPlans(
		readerUrl,
		joe,
		(tx) => readNextDealPage(tx, dealId, joe),
		() => false,
	);
	assert.ok(!("error" in result));
	const room = result.plan.closing_room;
	assert.ok(room, "a fully executed lease opens the closing room");
	assert.partialDeepStrictEqual(room.final_agreements, [
		{ id: lease, name: "Example suite lease - fully executed" },
	]);
	assert.deepEqual(
		room.payment.alerts.map(({ kind, sources }) => ({ kind, sources })),
		[
			{
				kind: "changed",
				sources: [
					'the email "Funding" from landlord@example.test on 2026-01-11',
				],
			},
			{
				kind: "changed",
				sources: [
					'the email "Updated payment instructions" from landlord@example.test on 2026-01-10',
				],
			},
		],
	);
	assert.equal(room.payment.mentions, 3);
});

test("an underscored executed lease opens the closing room, and a changed bank account in mail is caught", async () => {
	const dealId = randomUUID();
	const lease = randomUUID();
	const changed = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal_kind (slug, label) values ('lease','Lease') on conflict do nothing;
		insert into document_kind (slug, label) values ('lease','Lease') on conflict do nothing;
		insert into deal (id,kind,name,owner_user_id) values ('${dealId}','lease','Example Annex Lease','${joe}');
		insert into deal_party (deal_id,party_id,role) values ('${dealId}','${client}','client');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${dealId}', '2026-01-02', 'negotiation');
		insert into document (id,name,r2_key,deal_id,kind,version,content_type,sha256,bytes) values
			('${lease}','Lease_Fully_Executed.pdf','example/lease-underscored','${dealId}','lease',1,'application/pdf',repeat('d',64),12);
		insert into activity (id, kind, happened_at) values ('${changed}', 'email', '2026-01-11T15:00:00Z');
		insert into email (activity_id, message_id, sender, subject, body) values
			('${changed}', '<bank@example.test>', 'landlord@example.test', 'Deposit', 'Our bank account has changed.');
		insert into activity_about (activity_id, deal_id) values ('${changed}', '${dealId}');
		insert into email_mailbox (activity_id, user_id) values ('${changed}', '${joe}');
		commit;`);
	const { result } = await readWithPlans(
		readerUrl,
		joe,
		(tx) => readNextDealPage(tx, dealId, joe),
		() => false,
	);
	assert.ok(!("error" in result));
	const room = result.plan.closing_room;
	assert.ok(room, "an underscored executed lease opens the closing room");
	assert.partialDeepStrictEqual(room.final_agreements, [{ id: lease }]);
	assert.deepEqual(
		room.payment.alerts.map(({ kind, sources }) => ({ kind, sources })),
		[
			{
				kind: "changed",
				sources: [
					'the email "Deposit" from landlord@example.test on 2026-01-11',
				],
			},
		],
	);
});

test("account numbers in filed closing names reach neither the room nor either packet", async () => {
	const dealId = randomUUID();
	const statement = randomUUID();
	const agreement = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal_kind (slug, label) values ('purchase','Purchase') on conflict do nothing;
		insert into document_kind (slug, label) values ('other','Other') on conflict do nothing;
		insert into deal (id,kind,name,owner_user_id) values ('${dealId}','purchase','Example Account Building','${joe}');
		insert into deal_party (deal_id,party_id,role) values ('${dealId}','${client}','client');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${dealId}', '2026-01-02', 'closing');
		insert into document (id,name,r2_key,deal_id,kind,version,content_type,sha256,bytes) values
			('${statement}','Closing statement AccountNo: 1111-2222.pdf','example/account-statement','${dealId}','other',1,'application/pdf',repeat('a',64),12),
			('${agreement}','Purchase agreement account 1111-2222_final.pdf','example/account-psa','${dealId}','other',1,'application/pdf',repeat('b',64),12);
		commit;`);
	const { result } = await readWithPlans(
		readerUrl,
		joe,
		(tx) => readNextDealPage(tx, dealId, joe),
		() => false,
	);
	assert.ok(!("error" in result));
	const room = result.plan.closing_room;
	assert.ok(room);
	assert.equal(
		room.closing_statement.document?.name,
		"Closing statement AccountNo: ending 2222.pdf",
	);
	assert.partialDeepStrictEqual(room.final_agreements, [
		{ id: agreement, name: "Purchase agreement account ending 2222_final.pdf" },
	]);
	for (const body of [room.packets.closing.body, room.packets.documents.body]) {
		assert.match(body, /Closing statement AccountNo: ending 2222\.pdf/);
		assert.match(body, /Purchase agreement account ending 2222_final\.pdf/);
	}
	assert.doesNotMatch(JSON.stringify(room), /1111/);
});

test("account numbers grouped with spaced separators in mail still raise a conflict", async () => {
	const dealId = randomUUID();
	const first = randomUUID();
	const second = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal_kind (slug, label) values ('purchase','Purchase') on conflict do nothing;
		insert into deal (id,kind,name,owner_user_id) values ('${dealId}','purchase','Example Spaced Account Building','${joe}');
		insert into deal_party (deal_id,party_id,role) values ('${dealId}','${client}','client');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${dealId}', '2026-01-02', 'closing');
		insert into activity (id, kind, happened_at) values
			('${first}', 'email', '2026-01-10T15:00:00Z'),
			('${second}', 'email', '2026-01-11T15:00:00Z');
		insert into email (activity_id, message_id, sender, subject, body) values
			('${first}', '<spaced-1@example.test>', 'escrow@example.test', 'Wire instructions', 'Account number 1111 - 2222'),
			('${second}', '<spaced-2@example.test>', 'escrow@example.test', 'Wire instructions', 'Account number 1111 - 3333');
		insert into activity_about (activity_id, deal_id) values ('${first}', '${dealId}'), ('${second}', '${dealId}');
		insert into email_mailbox (activity_id, user_id) values ('${first}', '${joe}'), ('${second}', '${joe}');
		commit;`);
	const { result } = await readWithPlans(
		readerUrl,
		joe,
		(tx) => readNextDealPage(tx, dealId, joe),
		() => false,
	);
	assert.ok(!("error" in result));
	const room = result.plan.closing_room;
	assert.ok(room);
	assert.deepEqual(
		room.payment.alerts.map(({ kind }) => kind),
		["conflicting"],
	);
	assert.match(
		room.payment.alerts[0]?.summary ?? "",
		/ending 2222, ending 3333|ending 3333, ending 2222/,
	);
	assert.doesNotMatch(JSON.stringify(room), /1111/);
});

test("intake prep reads representation, recipients, feasibility, team and market gaps without writing anything", async () => {
	const dealId = randomUUID();
	const laterDeal = randomUUID();
	const owner = randomUUID();
	const counsel = randomUUID();
	const market = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into role (slug,label) values ('attorney','Attorney'), ('contractor','Contractor') on conflict do nothing;
		insert into deal_reason (slug, label) values ('relocation','Relocation') on conflict do nothing;
		insert into document_kind (slug, label) values ('representation_agreement','Representation agreement') on conflict do nothing;
		insert into market (id, name) values ('${market}', 'Example Intake City');
		insert into market_county (market_id, county_fips) values ('${market}', '01001');
		insert into party (id, kind, name, how_found) values
			('${owner}', 'company', 'Example Intake Dental', 'referral'),
			('${counsel}', 'person', 'Example Intake Counsel', null);
		insert into party_role (party_id, role) values ('${owner}', 'client');
		insert into party_email (party_id, address, label) values
			('${owner}', 'intake-client@example.test', 'work'), ('${counsel}', 'intake-counsel@example.test', 'work');
		insert into deal (id,kind,reason,name,owner_user_id,market_id) values
			('${dealId}','lease','relocation','Example Intake Relocation','${joe}','${market}'),
			('${laterDeal}','lease','relocation','Example Intake In Legal','${joe}','${market}');
		insert into deal_party (deal_id,party_id,role) values
			('${dealId}','${owner}','client'), ('${dealId}','${counsel}','attorney'), ('${laterDeal}','${owner}','client');
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${dealId}', '2026-01-02', 'research'), ('${laterDeal}', '2026-01-02', 'legal');
		insert into space_need (deal_id, name, min_sf, max_sf, space_type, max_rate_sf_yr) values
			('${dealId}', 'Example intake need', 2200, 2800, 'Medical office', 27.25);
		insert into document (id,name,r2_key,deal_id,kind,version,content_type,sha256,bytes) values
			('${randomUUID()}','Example representation agreement','example/rep','${dealId}','representation_agreement',1,'application/pdf',repeat('a',64),12);
		commit;`);
	const writes = () =>
		db.query(
			`select (select count(*) from deal_party where deal_id = $1)::int as parties,
				(select count(*) from deal_phase_change where deal_id = $1)::int as phases,
				(select count(*) from reply_draft)::int as drafts,
				(select count(*) from change)::int as changes`,
			[dealId],
		);
	const before = (await writes()).rows;
	const read = async (deal: string) => {
		const { result } = await readWithPlans(
			readerUrl,
			joe,
			(tx) => readNextDealPage(tx, deal, joe),
			() => false,
		);
		assert.ok(!("error" in result));
		return result.plan;
	};
	const prep = (await read(dealId)).intake_prep;
	assert.ok(prep);
	assert.partialDeepStrictEqual(prep.representation, {
		state: "awaiting_signature",
	});
	assert.match(prep.holds.join(" "), /^ETL not signed\./);
	assert.deepEqual(prep.welcome.emails, ["intake-client@example.test"]);
	assert.partialDeepStrictEqual(prep.feasibility.verified, [
		{ label: "Deal type", value: "Lease · Relocation" },
		{
			label: "Size",
			value: "2,200–2,800 SF",
			source: "Space need “Example intake need”",
		},
	]);
	assert.deepEqual(
		prep.feasibility.unverified.map(({ label }) => label),
		["Target move-in"],
	);
	const [attorney, contractor] = prep.team;
	assert.deepEqual(attorney?.introduction.emails, [
		"intake-counsel@example.test",
	]);
	assert.equal(contractor?.role, "contractor");
	assert.deepEqual(contractor?.introduction.emails, [
		"intake-client@example.test",
	]);
	assert.deepEqual(
		prep.market.map(({ label, state }) => `${label}:${state}`),
		["Target market:ready", "Location criteria:ready", "Market survey:missing"],
	);
	assert.equal(
		prep.market.at(-1)?.detail,
		"Missing survey inputs: property being priced.",
		"a survey needs a linked property to price",
	);
	assert.deepEqual(
		(await writes()).rows,
		before,
		"reading intake prep saves nothing",
	);
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal_todo_progress (deal_id, todo_key, skip_reason)
		values ('${dealId}', 'representation', 'Example client declined an agreement');
		commit;`);
	assert.deepEqual((await read(dealId)).intake_prep?.representation, {
		state: "skipped",
		detail: "Skipped: Example client declined an agreement",
	});

	assert.equal(
		(await read(laterDeal)).intake_prep,
		undefined,
		"a deal in Legal belongs to the closing room",
	);
	const { result: anonymous } = await readWithPlans(
		readerUrl,
		joe,
		(tx) => readNextDealDetail(tx, dealId),
		() => false,
	);
	assert.ok(!("error" in anonymous));
	assert.equal(
		"intake_prep" in anonymous.plan,
		false,
		"only the signed-in page reads intake prep",
	);
});

test("deal detail omits unscoped reference_guidance, flags has_reference_guidance, and serves references on its own route", async () => {
	const sharedRefId = randomUUID();
	const privateRefId = randomUUID();
	const globalRefId = randomUUID();
	const noWorkflowDeal = randomUUID();
	const unknownDeal = randomUUID();
	await db.query(`begin;
		set local engine.user_id = '${joe}';
		insert into deal_kind (slug, label) values ('build_to_suit', 'Build to suit') on conflict do nothing;
		insert into deal (id, name, kind, owner_user_id) values
			('${noWorkflowDeal}', 'Example Unapproved Workflow Deal', 'build_to_suit', '${joe}');
		insert into deal_party (deal_id, party_id, role) values ('${noWorkflowDeal}', '${client}', 'client');
		insert into knowledge_item (id, kind) values ('${sharedRefId}', 'company_rule');
		insert into knowledge_revision (item_id, title, notes)
		values ('${sharedRefId}', 'Example deal reference', 'Reference note for the deal.');
		insert into knowledge_revision_topic (item_id, version, topic)
		values ('${sharedRefId}', 1, 'deal_workflow');
		insert into knowledge_source (item_id, version, locator)
		values ('${sharedRefId}', 1, 'Example shared reference source');
		insert into knowledge_scope (item_id, version, todo_key, deal_id)
		values ('${sharedRefId}', 1, null, '${batchedDeal}');
		insert into knowledge_item (id, kind, private_to_user_id) values ('${privateRefId}', 'company_rule', '${joe}');
		insert into knowledge_revision (item_id, title, notes)
		values ('${privateRefId}', 'Example private reference', 'Private reference for Joe.');
		insert into knowledge_revision_topic (item_id, version, topic)
		values ('${privateRefId}', 1, 'deal_workflow');
		insert into knowledge_source (item_id, version, locator)
		values ('${privateRefId}', 1, 'Example private source');
		insert into knowledge_scope (item_id, version, todo_key, deal_id)
		values ('${privateRefId}', 1, null, '${cancelledTourDeal}');
		commit;`);
	await approve(sharedRefId, 1);
	await approve(privateRefId, 1);

	const router = new Hono<{
		Variables: { partner: { slug: string } };
		Bindings: {
			DATABASE: { connectionString: string };
		};
	}>();
	router.use("*", async (c, next) => {
		c.set("partner", { slug: c.req.header("x-test-partner") ?? "joe" });
		await next();
	});
	router.route("/", dealRoutes);
	const request = (path: string, partner = "joe") =>
		router.request(
			path,
			{ headers: { "x-test-partner": partner } },
			{ DATABASE: { connectionString: readerUrl } },
		);

	const detailResponse = await request(`/deals/${batchedDeal}`);
	assert.equal(detailResponse.status, 200);
	const detail = (await detailResponse.json()) as {
		checklist: {
			workflow?: { id: string; notes?: string | null; sources?: unknown[] };
			has_reference_guidance?: boolean;
			reference_guidance?: unknown;
			phases: { items: { id: string; guidance?: { title: string }[] }[] }[];
		};
	};
	assert.equal(
		"reference_guidance" in detail.checklist,
		false,
		"GET /deals/:id must omit unscoped reference_guidance",
	);
	assert.equal(detail.checklist.has_reference_guidance, true);
	assert.ok(Array.isArray(detail.checklist.workflow?.sources));
	const repItem = detail.checklist.phases
		.flatMap((phase) => phase.items)
		.find((item) => item.id === "representation");
	assert.deepEqual(
		repItem?.guidance?.map((g) => g.title),
		["Example deal guidance"],
	);
	// Prove the SQL query itself excludes unscoped reference articles from workflow_guidance.
	const tracedDetail = await readWithPlans(
		readerUrl,
		joe,
		(tx) => readNextDealDetail(tx, batchedDeal, joe),
		() => true,
	);
	const detailSql = tracedDetail.queries[0]?.sql ?? "";
	assert.match(detailSql, /s\.todo_key is not null and s\.todo_key = any/);
	assert.doesNotMatch(detailSql, /s\.todo_key is null or s\.todo_key = any/);

	// Dell sees privateRefId as absent on cancelledTourDeal while Joe sees it.
	const dellNoRefDetail = await request(`/deals/${cancelledTourDeal}`, "dell");
	assert.equal(dellNoRefDetail.status, 200);
	const dellChecklist = (
		(await dellNoRefDetail.json()) as {
			checklist: {
				has_reference_guidance?: boolean;
				reference_guidance?: unknown;
			};
		}
	).checklist;
	assert.equal("reference_guidance" in dellChecklist, false);
	assert.equal(dellChecklist.has_reference_guidance, false);

	const joePrivateDetail = await request(`/deals/${cancelledTourDeal}`, "joe");
	assert.equal(joePrivateDetail.status, 200);
	assert.equal(
		(
			(await joePrivateDetail.json()) as {
				checklist: { has_reference_guidance?: boolean };
			}
		).checklist.has_reference_guidance,
		true,
	);

	// Route /deals/:id/workflow-references returns only unscoped reference articles.
	const refsResponse = await request(
		`/deals/${batchedDeal}/workflow-references`,
	);
	assert.equal(refsResponse.status, 200);
	const refsBody = (await refsResponse.json()) as {
		reference_guidance: {
			item_id: string;
			kind: string;
			title: string;
			todo_key: string | null;
		}[];
	};
	assert.deepEqual(
		refsBody.reference_guidance.map(({ item_id, kind, title, todo_key }) => ({
			item_id,
			kind,
			title,
			todo_key,
		})),
		[
			{
				item_id: sharedRefId,
				kind: "company_rule",
				title: "Example deal reference",
				todo_key: null,
			},
		],
	);

	// RLS visibility boundary on /workflow-references.
	const dellRefs = await request(
		`/deals/${cancelledTourDeal}/workflow-references`,
		"dell",
	);
	assert.equal(dellRefs.status, 200);
	assert.deepEqual(await dellRefs.json(), { reference_guidance: [] });

	const joeRefs = await request(
		`/deals/${cancelledTourDeal}/workflow-references`,
		"joe",
	);
	assert.equal(joeRefs.status, 200);
	assert.deepEqual(
		(
			(await joeRefs.json()) as { reference_guidance: { item_id: string }[] }
		).reference_guidance.map(({ item_id }) => item_id),
		[privateRefId],
	);

	// Unknown deal and non-UUID return 404.
	assert.equal(
		(await request(`/deals/${unknownDeal}/workflow-references`)).status,
		404,
	);
	assert.equal(
		(await request("/deals/not-a-uuid/workflow-references")).status,
		404,
	);

	// Deal without a current workflow returns empty reference_guidance.
	const noWorkflowRefs = await request(
		`/deals/${noWorkflowDeal}/workflow-references`,
	);
	assert.equal(noWorkflowRefs.status, 200);
	assert.deepEqual(await noWorkflowRefs.json(), { reference_guidance: [] });

	// Snapshots still receive full guidance (workflow + step + unscoped reference).
	const { result: fullGuidance } = await readWithPlans(
		readerUrl,
		joe,
		async (tx) => {
			const picked = await nextDealDetailQuery(
				tx,
				batchedDeal,
			).executeTakeFirstOrThrow();
			assert.equal(picked.workflow?.state, "current");
			return readWorkflowGuidance(tx, batchedDeal, picked.workflow);
		},
		() => false,
	);
	assert.ok(fullGuidance.some((entry) => entry.kind === "workflow"));
	assert.ok(
		fullGuidance.some(
			(entry) =>
				entry.item_id === guidanceItemId && entry.todo_key === "representation",
		),
	);
	assert.ok(
		fullGuidance.some(
			(entry) => entry.item_id === sharedRefId && entry.todo_key === null,
		),
	);

	// Completely unscoped global doctrine (zero knowledge_scope rows) also triggers has_reference_guidance and /workflow-references.
	await db.query(`begin;
		set local engine.user_id = '${joe}';
		insert into knowledge_item (id, kind) values ('${globalRefId}', 'doctrine');
		insert into knowledge_revision (item_id, title, notes)
		values ('${globalRefId}', 'Example global reference', 'Applies to every deal.');
		insert into knowledge_revision_topic (item_id, version, topic)
		values ('${globalRefId}', 1, 'deal_workflow');
		insert into knowledge_source (item_id, version, locator)
		values ('${globalRefId}', 1, 'Example global source');
		commit;`);
	await approve(globalRefId, 1);
	const dellGlobalDetail = await request(`/deals/${cancelledTourDeal}`, "dell");
	assert.equal(
		(
			(await dellGlobalDetail.json()) as {
				checklist: { has_reference_guidance?: boolean };
			}
		).checklist.has_reference_guidance,
		true,
	);
	const dellGlobalRefs = await request(
		`/deals/${cancelledTourDeal}/workflow-references`,
		"dell",
	);
	assert.equal(dellGlobalRefs.status, 200);
	assert.deepEqual(
		(
			(await dellGlobalRefs.json()) as {
				reference_guidance: { item_id: string }[];
			}
		).reference_guidance.map(({ item_id }) => item_id),
		[globalRefId],
	);
});

test("the App's Deal page leaves the contract review and closing room to their own reads", async () => {
	const closingDeal = randomUUID();
	const earlyDeal = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal_kind (slug, label) values ('purchase','Purchase'), ('other','Other') on conflict do nothing;
		insert into document_kind (slug, label) values ('other','Other') on conflict do nothing;
		insert into deal (id,kind,name,owner_user_id) values
			('${closingDeal}','purchase','Example Closing Clinic','${joe}'),
			('${earlyDeal}','other','Example Early Search','${joe}');
		insert into deal_party (deal_id,party_id,role) values
			('${closingDeal}','${client}','client'), ('${earlyDeal}','${client}','client');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${closingDeal}', '2026-01-02', 'closing');
		insert into document (id,name,r2_key,deal_id,kind,version,content_type,sha256,bytes) values
			('${randomUUID()}','Example purchase agreement','example/sections-psa','${closingDeal}','other',1,'application/pdf',repeat('e',64),12);
		commit;`);
	const pageOf = async (deal: string, deferSections?: boolean) => {
		const read = await readWithPlans(
			readerUrl,
			joe,
			(tx) => readNextDealPage(tx, deal, joe, null, deferSections),
			() => false,
		);
		assert.ok(!("error" in read.result));
		return { plan: read.result.plan, queries: read.queries.length };
	};
	const full = await pageOf(closingDeal);
	const light = await pageOf(closingDeal, true);
	const { contract_review, closing_room, ...fullPlan } = full.plan;
	assert.ok(contract_review && closing_room);
	assert.equal("sections_on_open" in full.plan, false);
	const { sections_on_open, ...lightPlan } = light.plan;
	assert.deepEqual(sections_on_open, ["contract_review", "closing_room"]);
	assert.deepEqual(lightPlan, fullPlan, "only the two sections leave the page");
	assert.equal(
		light.queries,
		full.queries - 2,
		"the page runs neither section's query",
	);

	const sectionReads: ((tx: Transaction<DB>) => Promise<unknown>)[] = [
		(tx) => readNextDealContractReview(tx, closingDeal, joe),
		(tx) => readNextDealClosingRoom(tx, closingDeal, joe),
	];
	for (const readSection of sectionReads) {
		const { queries } = await readWithPlans(
			readerUrl,
			joe,
			readSection,
			() => false,
		);
		assert.equal(
			queries.length,
			light.queries + 1,
			"a section read adds only its own query to the deal read",
		);
	}

	const router = new Hono<{
		Variables: { partner: { slug: string } };
		Bindings: { DATABASE: { connectionString: string } };
	}>();
	router.use("*", async (c, next) => {
		c.set("partner", { slug: "joe" });
		await next();
	});
	router.route("/", dealRoutes);
	const request = (path: string) =>
		router.request(path, {}, { DATABASE: { connectionString: readerUrl } });
	const body = async (path: string, status = 200) => {
		const response = await request(path);
		assert.equal(response.status, status, path);
		return (await response.json()) as Record<string, unknown>;
	};
	const json = (value: unknown) => JSON.parse(JSON.stringify(value));
	assert.deepEqual(await body(`/deals/${closingDeal}/contract-review`), {
		contract_review: json(contract_review),
	});
	assert.deepEqual(await body(`/deals/${closingDeal}/closing-room`), {
		closing_room: json(closing_room),
	});
	assert.deepEqual(
		(await body(`/deals/${closingDeal}?defer_sections=true`)).plan,
		json(light.plan),
	);
	assert.deepEqual(
		(await body(`/deals/${closingDeal}`)).plan,
		json(full.plan),
		"an App without the flag still gets both sections on the page",
	);

	const early = await pageOf(earlyDeal, true);
	assert.equal("sections_on_open" in early.plan, false);
	assert.deepEqual(await body(`/deals/${earlyDeal}/contract-review`), {
		contract_review: null,
	});
	assert.deepEqual(await body(`/deals/${earlyDeal}/closing-room`), {
		closing_room: null,
	});

	for (const section of ["contract-review", "closing-room"]) {
		for (const missing of [randomUUID(), "not-a-deal"])
			assert.partialDeepStrictEqual(
				await body(`/deals/${missing}/${section}`, 404),
				{ error: "not_found" },
			);
		assert.partialDeepStrictEqual(
			await body(`/deals/${closingDeal}/${section}?defer_sections=true`, 400),
			{ error: "unregistered_operation_fields" },
		);
	}
	assert.partialDeepStrictEqual(
		await body(`/deals/${closingDeal}?defer_sections=yes`, 400),
		{ error: "value_not_in_declared_vocabulary" },
	);
});
