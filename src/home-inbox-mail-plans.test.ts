import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
	readHomeMailPriorities,
	readHomeReviewCards,
} from "./home-inbox-review.ts";
import { useFixturePartners } from "./test-copy.ts";
import { doorTest } from "./test-door.ts";
import { planNodes, readWithPlans } from "./test-read-plan.ts";

const { db, setup, cleanup, readerUrl } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const partnerA = id(1);
const partnerB = id(2);
const deal = id(3);

before(async () => {
	await setup();
	await useFixturePartners(db);
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${partnerA}', 'person', 'Example Partner A'), ('${partnerB}', 'person', 'Example Partner B');
		insert into app_user (id, slug) values ('${partnerA}', 'partner_a'), ('${partnerB}', 'partner_b');
		insert into party_email (party_id, address, label) values ('${partnerA}', 'partner@example.test', 'work');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${partnerA}');
		create temporary table fixture_mail on commit drop as
		select n, m, ('00000000-0000-4000-8000-' || lpad((1000 * m + n)::text, 12, '0'))::uuid as id,
			(case when n <= 80 then '${partnerA}' else '${partnerB}' end)::uuid as owner
		from (select generate_series(1, 80) as n union all select generate_series(101, 104)) threads
		cross join generate_series(1, 2) m;
		insert into activity (id, kind, happened_at)
			select id, 'email', '2026-01-01'::date + n + m from fixture_mail;
		insert into email (activity_id, message_id, conversation_id, sender, sender_name, subject, body)
			select id, '<fixture-' || id || '@example.test>', 'Thread ' || (n % 100),
				case when n between 31 and 80 or (n = 1 and m = 2) then 'partner@example.test'
					else 'sender@example.test' end,
				case when n <= 80 then 'Example Sender' else 'Other Sender' end,
				'Plan ' || n || '/' || m, 'Please review the plan.'
			from fixture_mail;
		insert into email_mailbox (activity_id, user_id) select id, owner from fixture_mail;
		insert into activity_about (activity_id, deal_id) select id, '${deal}' from fixture_mail;
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, evidence, subject, body)
			select id, id, owner, 'old_system', 'Please review the plan.', 'Sketch', 'I will check.'
			from fixture_mail where m = 2 and n % 2 = 1;
		insert into reply_draft (email_activity_id, owner_user_id, proposed_by_job, evidence, subject, body)
			values ('${id(2002)}', '${partnerB}', 'old_system', 'Please review the plan.', 'Sketch', 'I will check.');
		insert into proposal (id, kind, activity_id, activity_kind, deal_id, owner_party_id, proposed_by_job, what, evidence, created_at, due_on)
			select id, 'next_step', id, 'email', '${deal}', owner, 'old_system', 'Check the plan', 'Please review the plan.',
				'2026-01-01'::date + n, '2026-01-01'::date + n
			from fixture_mail where m = 1;
		insert into proposal (kind, activity_id, activity_kind, deal_id, owner_party_id, proposed_by_job, what, evidence, created_at)
			values ('next_step', '${id(1102)}', 'email', '${deal}', '${partnerB}', 'old_system', 'Check the plan', 'Please review the plan.', '2025-01-01');
		set local engine.job = '';
		set local engine.user_id = '${partnerA}';
		insert into home_mark (user_id, proposal_id, disposition, snoozed_until)
			values ('${partnerA}', '${id(1004)}', 'snoozed', now() + interval '1 day');
		commit;
		analyze; `);
});
after(async () => {
	await db.query("rollback");
	await cleanup();
});

const reviewStatement = ({ sql }: { sql: string }) =>
	sql.includes("draft_groups as (");

test("Home keeps each family's order and limit while grouping reviews once", async (t) => {
	const { result, plans } = await readWithPlans(
		readerUrl,
		partnerA,
		(tx) => readHomeReviewCards(tx, partnerA, 3, false),
		reviewStatement,
	);
	assert.deepEqual(
		result.map(({ item_id }) => item_id),
		[
			...[1, 3, 5].map((n) => `reply_draft:${id(2000 + n)}`),
			...[80, 78, 76].map((n) => `suggestion:${id(1000 + n)}`),
		],
	);
	assert.partialDeepStrictEqual(result[0], {
		merged_source_ids: [id(2001), id(1001)],
		source_activity: { id: id(2001), kind: "email" },
	});
	const { result: other } = await readWithPlans(
		readerUrl,
		partnerB,
		(tx) => readHomeReviewCards(tx, partnerB, null, false),
		reviewStatement,
	);
	assert.deepEqual(
		other.map(({ item_id }) => item_id),
		[
			`reply_draft:${id(2101)}`,
			`reply_draft:${id(2103)}`,
			`suggestion:${id(1104)}`,
			`suggestion:${id(1102)}`,
		],
	);
	for (const plan of plans) {
		const mailboxLoops = [...planNodes(plan)]
			.filter((node) => node["Relation Name"] === "email_mailbox")
			.map((node) => node["Actual Loops"]);
		t.diagnostic(
			JSON.stringify({
				mailboxLoops,
				buffers: plan["Shared Hit Blocks"] + plan["Shared Read Blocks"],
			}),
		);
		assert.ok(
			mailboxLoops.reduce((total, loops) => total + loops, 0) <= 130,
			"the mailbox checks run at most once per draft and suggestion",
		);
	}
	assert.equal(plans.length, 1, "both review families use the same statement");
});

test("Mail priorities rank and cap inbound threads and skip marks on outbound work", async (t) => {
	const { result, plans } = await readWithPlans(
		readerUrl,
		partnerA,
		(tx) => readHomeMailPriorities(tx, partnerA),
		reviewStatement,
	);
	assert.equal(result.more, true);
	assert.deepEqual(
		result.items.map(
			({ item_id, conversation_id, subject, source_activity }) => [
				item_id,
				conversation_id,
				subject,
				source_activity.id,
			],
		),
		Array.from({ length: 25 }, (_, i) => {
			const n = i < 3 ? i + 1 : i + 2;
			return n % 2
				? [
						`reply_draft:${id(2000 + n)}`,
						`Thread ${n}`,
						`Plan ${n}/2`,
						id(2000 + n),
					]
				: [
						`suggestion:${id(1000 + n)}`,
						`Thread ${n}`,
						`Plan ${n}/1`,
						id(1000 + n),
					];
		}),
	);
	const { result: other } = await readWithPlans(
		readerUrl,
		partnerB,
		(tx) => readHomeMailPriorities(tx, partnerB),
		reviewStatement,
	);
	assert.equal(other.more, false);
	assert.deepEqual(
		other.items.map(({ title }) => title),
		[
			"Other Sender · Plan 101/2",
			"Other Sender · Plan 102/1",
			"Other Sender · Plan 103/2",
			"Other Sender · Plan 104/1",
		],
	);
	const [plan] = plans;
	assert.ok(plan);
	const markLimits = [...planNodes(plan)].filter(
		(node) =>
			node["Node Type"] === "Limit" &&
			node.Plans?.some((child) => child["Node Type"] === "Sort") &&
			[...planNodes(node)].some((child) => child["Relation Name"] === "change"),
	);
	const markLimitLoops = markLimits.map((node) => node["Actual Loops"]);
	t.diagnostic(
		JSON.stringify({
			markLimitLoops,
			buffers: plan["Shared Hit Blocks"] + plan["Shared Read Blocks"],
		}),
	);
	assert.ok(
		markLimitLoops.reduce((total, loops) => total + loops, 0) <= 30,
		"outbound cards skip per-card mark lookups",
	);
});
