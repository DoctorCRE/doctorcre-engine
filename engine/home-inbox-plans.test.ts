import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { readCoveredHome, readHomeInbox } from "./home-inbox.ts";
import { doorTest } from "./test-door.ts";
import { planNodes, readWithPlans } from "./test-read-plan.ts";

const { db, setup, cleanup, readerUrl, save } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const joe = id(1);
const dell = id(2);
const third = id(3);
const deal1 = id(10);
const deal2 = id(11);
const deal3 = id(12);
const step1 = id(20);
const step2 = id(21);
const step3 = id(22);
const completionProposal = id(30);
const emailId = id(40);
const draftId = id(41);
const suggestionCount = 30;

before(async () => {
	await setup();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example Joe'),
			('${dell}', 'person', 'Example Dell'),
			('${third}', 'person', 'Example Third');
		insert into app_user (id, slug, is_account_partner) values
			('${joe}', 'joe', true),
			('${dell}', 'dell', true),
			('${third}', 'third', default);
		insert into party_email (party_id, address, label, is_primary) values ('${dell}', 'copy@example.test', 'work', true);
		insert into deal (id, name, owner_user_id) values
			('${deal1}', 'Example Home Deal 1', '${joe}'),
			('${deal2}', 'Example Home Deal 2', '${joe}'),
			('${deal3}', 'Example Home Deal 3', '${joe}');
		-- Joe has 3 open steps: one with a pending completion review, one snoozed via home_mark, one normal
		insert into activity (id, kind, happened_at, summary) values
			('${id(31)}', 'note', '2026-06-01T10:00:00Z', 'Counteroffer was sent by email.');
		insert into activity_about (activity_id, deal_id) values ('${id(31)}', '${deal1}');
		insert into next_step (id, deal_id, owner_party_id, what, due_on) values
			('${step1}', '${deal1}', '${joe}', 'Send counteroffer', '2025-01-01'),
			('${step2}', '${deal2}', '${joe}', 'Confirm buildout budget', '2026-06-01'),
			('${step3}', '${deal3}', '${joe}', 'Review tour notes', '2026-06-01');
		set local engine.job = 'agent';
		set local engine.user_id = '${joe}';
		insert into proposal (id, kind, deal_id, next_step_id, activity_id, activity_kind, step_seen_at, proposed_by_job, evidence)
		select '${completionProposal}', 'next_step_done', '${deal1}', s.id, '${id(31)}', 'note', s.changed_at, 'agent',
			'Counteroffer was sent by email.'
		from next_step s where s.id = '${step1}';
		set local engine.user_id = '';
		set local engine.job = 'old_system';
		-- Joe has an email reply draft with a pending scheduled release
		insert into activity (id, kind, happened_at) values ('${emailId}', 'email', '2026-06-01T12:00:00Z');
		insert into email (activity_id, message_id, conversation_id, sender, subject, body) values
			('${emailId}', '<home-plan@example.test>', 'home-plan-conv', 'client@example.test', 'Lease timing', 'Please confirm timing.');
		insert into email_mailbox (activity_id, user_id) values ('${emailId}', '${joe}');
		insert into activity_about (activity_id, deal_id) values ('${emailId}', '${deal1}');
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
		values ('${draftId}', '${emailId}', '${joe}', 'old_system', 'Re: Lease timing', 'Confirmed.', 'Please confirm timing.');
		-- Seed 150 unrelated steps and marks for Dell to prove step history is scoped
		insert into deal (id, name, owner_user_id)
		select ('00000000-0000-4000-8000-' || lpad((2000 + n)::text, 12, '0'))::uuid,
			'Example Dell Deal ' || n, '${dell}'
		from generate_series(1, 150) n;
		insert into next_step (deal_id, owner_party_id, what)
		select id, '${dell}', 'Example Dell step'
		from deal where name like 'Example Dell Deal %';
		-- Joe has a page of email suggestions, each with its own change history
		insert into activity (id, kind, happened_at)
		select ('00000000-0000-4000-8000-' || lpad((300 + n)::text, 12, '0'))::uuid, 'email', '2026-05-01'::date + n
		from generate_series(1, ${suggestionCount}) n;
		insert into email (activity_id, message_id, conversation_id, sender, subject, body)
		select id, '<home-review-' || id || '@example.test>', 'home-review-' || id, 'client@example.test',
			'Plan review', 'Please review the plan.'
		from activity where id::text like '00000000-0000-4000-8000-0000000003%';
		insert into email_mailbox (activity_id, user_id)
		select activity_id, '${joe}' from email where conversation_id like 'home-review-%';
		insert into activity_about (activity_id, deal_id)
		select activity_id, '${deal1}' from email where conversation_id like 'home-review-%';
		insert into proposal (kind, activity_id, activity_kind, deal_id, owner_party_id, proposed_by_job, what, evidence)
		select 'next_step', activity_id, 'email', '${deal1}', '${joe}', 'old_system', 'Check the plan', 'Please review the plan.'
		from email where conversation_id like 'home-review-%';
		set local engine.job = '';
		set local engine.user_id = '${joe}';
		insert into home_mark (user_id, next_step_id, disposition, snoozed_until)
		values ('${joe}', '${step2}', 'snoozed', '2099-01-01T12:00:00Z');
		commit;`);
	const [approved] = await save(
		{ user: "joe" },
		`reply-drafts/${draftId}/submission`,
		{
			idempotency_key: randomUUID(),
			version: 1,
			delivery_contract: "managed",
			subject: "Re: Lease timing",
			body: "Confirmed.",
			to: "client@example.test",
			cc: "copy@example.test",
			document_ids: [],
		},
	);
	assert.equal(approved, 200);
	await db.query("analyze;");
});
after(async () => {
	await db.query("rollback");
	await cleanup();
});

test("readHomeInbox scopes step history, batches step/review/delivery reads, and keeps exact parity", async () => {
	const now = "2026-06-01T14:00:00.000Z";
	const { result, queries, plans } = await readWithPlans(
		readerUrl,
		joe,
		(tx) => readHomeInbox(tx, joe, "home-inbox.v6", now),
		({ sql }) => sql.includes("step_history"),
	);
	assert.ok(
		queries.length <= 2,
		`expected <= 2 DB queries for home-inbox.v6 (snapshot + reviews batched), got ${queries.length}`,
	);
	assert.equal(plans.length, 1);
	const stepSql =
		queries.find(({ sql }) => sql.includes("step_history"))?.sql ?? "";
	assert.doesNotMatch(
		stepSql,
		/record - 'id' = '\{\}'/,
		"step_history must be scoped to visible steps rather than scanning all next_step change rows globally",
	);
	const [stepPlan] = plans;
	assert.ok(stepPlan);
	const changeLoops = [...planNodes(stepPlan)]
		.filter((node) => node["Relation Name"] === "change")
		.reduce((total, node) => total + node["Actual Loops"], 0);
	assert.ok(
		changeLoops <= 2,
		`expected <= 2 total change scans in stepRows (1 next_step + 1 home_mark), got ${changeLoops}`,
	);
	const dealPartyLoops = [...planNodes(stepPlan)]
		.filter((node) => node["Relation Name"] === "deal_party")
		.reduce((total, node) => total + node["Actual Loops"], 0);
	assert.ok(
		dealPartyLoops <= 2,
		`expected <= 2 deal_party scans when visible steps have no party_id, got ${dealPartyLoops}`,
	);

	assert.equal(result.schema_version, "home-inbox.v6");
	assert.ok("inbox" in result && "reminders" in result && "waiting" in result);
	const reviewCard = result.inbox.items.find(
		(item) => item.item_id === `next_action:${step1}`,
	);
	assert.partialDeepStrictEqual(reviewCard, {
		completion_review: { proposal_id: completionProposal },
	});

	const draftCard = result.waiting.items.find(
		(item) => item.item_id === `reply_draft:${draftId}`,
	);
	assert.partialDeepStrictEqual(draftCard, {
		waiting_reason: "Waiting for Outlook to confirm delivery",
		send_outcome: { outcome: "pending" },
	});

	const snoozedStep = result.waiting.items.find(
		(item) => item.item_id === `next_action:${step2}`,
	);
	assert.ok(snoozedStep);
	assert.equal(snoozedStep.waiting_reason, "Snoozed");

	const reminderStep = result.reminders.items.find(
		(item) => item.item_id === `next_action:${step3}`,
	);
	assert.ok(reminderStep);
});

test("readHomeInbox skips change scans in stepRows when a user has no visible steps", async () => {
	const now = "2026-06-01T14:00:00.000Z";
	const { plans } = await readWithPlans(
		readerUrl,
		third,
		(tx) => readHomeInbox(tx, third, "home-inbox.v6", now),
		({ sql }) => sql.includes("step_history"),
	);
	assert.equal(plans.length, 1);
	const [emptyPlan] = plans;
	assert.ok(emptyPlan);
	const changeLoops = [...planNodes(emptyPlan)]
		.filter((node) => node["Relation Name"] === "change")
		.reduce((total, node) => total + node["Actual Loops"], 0);
	assert.equal(
		changeLoops,
		0,
		`expected 0 change scans when user has no visible steps, got ${changeLoops}`,
	);
});

test("readCoveredHome batches partner check, today, and scoped steps into one query", async () => {
	const now = "2026-06-01T14:00:00.000Z";
	const { result, queries } = await readWithPlans(
		readerUrl,
		dell,
		(tx) => readCoveredHome(tx, dell, now),
		() => false,
	);
	assert.equal(
		queries.length,
		1,
		`expected 1 query for readCoveredHome without old record codes, got ${queries.length}`,
	);
	assert.ok("reminders" in result);
	assert.deepEqual(
		result.reminders.items.map((item) => item.source_id).sort(),
		[step1, step2, step3].sort(),
	);
});

test("readHomeInbox reads review and mark versions in one pass however many suggestions are shown", async () => {
	const { result, plans } = await readWithPlans(
		readerUrl,
		joe,
		(tx) => readHomeInbox(tx, joe, "home-inbox.v6", "2026-06-01T14:00:00.000Z"),
		({ sql }) => sql.includes("draft_groups as ("),
	);
	assert.ok("inbox" in result);
	const suggestions = result.inbox.items.filter((item) =>
		item.item_id.startsWith("suggestion:"),
	);
	assert.equal(suggestions.length, suggestionCount);
	assert.ok(
		suggestions.every((item) => Number(item.base_version.split(":")[0]) > 0),
	);
	const [plan] = plans;
	assert.ok(plan);
	const changeLoops = [...planNodes(plan)]
		.filter((node) => node["Relation Name"] === "change")
		.reduce((total, node) => total + node["Actual Loops"], 0);
	assert.ok(
		changeLoops <= 6,
		`expected change history read once per table, not once per card; got ${changeLoops} change scans`,
	);
});

test("readHomeInbox evaluates party display deals and lead reminders in set-based passes, not per step", async () => {
	const leadCount = 15;
	await db.query(`begin;
		set local engine.job = '';
		set local engine.user_id = '${joe}';
		insert into role (slug, label) values ('lead', 'Lead'), ('client', 'Client') on conflict do nothing;
		insert into stage (role, slug, label) values ('lead', 'new', 'New') on conflict do nothing;
		insert into how_found values ('referral', 'Referral') on conflict do nothing;
		insert into party (id, kind, name, how_found)
		select ('00000000-0000-4000-8000-' || lpad((5000 + n)::text, 12, '0'))::uuid,
			'person', 'Example Lead ' || n, 'referral'
		from generate_series(1, ${leadCount}) n;
		insert into party_role (party_id, role, stage, owner_user_id)
		select ('00000000-0000-4000-8000-' || lpad((5000 + n)::text, 12, '0'))::uuid,
			'lead', 'new', '${joe}'
		from generate_series(1, ${leadCount}) n;
		insert into next_step (id, party_id, owner_party_id, what, due_on)
		select ('00000000-0000-4000-8000-' || lpad((6000 + n)::text, 12, '0'))::uuid,
			('00000000-0000-4000-8000-' || lpad((5000 + n)::text, 12, '0'))::uuid,
			'${joe}', 'Follow up on lease renewal ' || n, '2026-06-01'
		from generate_series(1, ${leadCount}) n;
		commit;
		analyze;`);
	const now = "2026-06-01T14:00:00.000Z";
	const { result, queries, plans } = await readWithPlans(
		readerUrl,
		joe,
		(tx) => readHomeInbox(tx, joe, "home-inbox.v6", now),
		({ sql }) => sql.includes("step_history"),
	);
	assert.ok(
		queries.length <= 2,
		`expected <= 2 DB queries for home-inbox.v6 with lead steps, got ${queries.length}`,
	);
	assert.equal(plans.length, 1);
	const [plan] = plans;
	assert.ok(plan);
	const changeLoops = [...planNodes(plan)]
		.filter((node) => node["Relation Name"] === "change")
		.reduce((total, node) => total + node["Actual Loops"], 0);
	assert.ok(
		changeLoops <= 3,
		`expected <= 3 change scans across step_history + mark_history + quiet lead steps (never per lead step), got ${changeLoops}`,
	);
	const dealPartyLoops = [...planNodes(plan)]
		.filter((node) => node["Relation Name"] === "deal_party")
		.reduce((total, node) => total + node["Actual Loops"], 0);
	assert.ok(
		dealPartyLoops <= leadCount * 2,
		`expected set-based deal_party lookup for party steps instead of per-deal probes, got ${dealPartyLoops}`,
	);
	assert.ok("reminders" in result);
	const leadSteps = result.reminders.items.filter((item) =>
		item.source_id.startsWith("00000000-0000-4000-8000-0000000060"),
	);
	assert.equal(leadSteps.length, leadCount);
	assert.ok(
		leadSteps.every((item) => item.title === "Follow up"),
		"confirmed lead steps keep lead reminder copy",
	);
});
