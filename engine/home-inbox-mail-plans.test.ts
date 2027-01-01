import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "kysely";
import { readHomeMailPriorities } from "./home-inbox-priorities.ts";
import { readHomeReviewCards } from "./home-inbox-review.ts";
import { stepTargetFields } from "./home-steps.ts";
import { doorTest } from "./test-door.ts";
import { planNodes, readWithPlans } from "./test-read-plan.ts";

const { db, setup, cleanup, readerUrl } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const partnerA = id(1);
const partnerB = id(2);
const deal = id(3);
const vendor = id(10);
const vendorStaff = id(11);
const vendorCompany = id(12);
const formerStaff = id(13);
const prospect = id(14);
const dealLead = id(15);

before(async () => {
	await setup();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${partnerA}', 'person', 'Example Partner A'), ('${partnerB}', 'person', 'Example Partner B');
		insert into app_user (id, slug, is_account_partner) values ('${partnerA}', 'partner_a', true), ('${partnerB}', 'partner_b', true);
		insert into party_email (party_id, address, label) values ('${partnerA}', 'partner@example.test', 'work');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${partnerA}'), ('${id(4)}', 'Other Deal', '${partnerB}');
		create temporary table fixture_mail on commit drop as
		select n, m, (case when n <= 80 then '${deal}' else '${id(4)}' end)::uuid as target, ('00000000-0000-4000-8000-' || lpad((1000 * m + n)::text, 12, '0'))::uuid as id,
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
		insert into activity_about (activity_id, deal_id) select id, target from fixture_mail;
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, evidence, subject, body)
			select id, id, owner, 'old_system', 'Please review the plan.', 'Sketch', 'I will check.'
			from fixture_mail where m = 2 and n % 2 = 1;
		insert into reply_draft (email_activity_id, owner_user_id, proposed_by_job, evidence, subject, body)
			values ('${id(2002)}', '${partnerB}', 'old_system', 'Please review the plan.', 'Sketch', 'I will check.');
		insert into proposal (id, kind, activity_id, activity_kind, deal_id, owner_party_id, proposed_by_job, what, evidence, created_at, due_on)
			select id, 'next_step', id, 'email', target, owner, 'old_system', 'Check the plan', 'Please review the plan.',
				'2026-01-01'::date + n, '2026-01-01'::date + n
			from fixture_mail where m = 1;
		insert into activity_about (activity_id, party_id) values ('${id(1102)}', '${partnerB}');
		insert into proposal (kind, activity_id, activity_kind, party_id, owner_party_id, proposed_by_job, what, evidence, created_at)
			values ('next_step', '${id(1102)}', 'email', '${partnerB}', '${partnerB}', 'old_system', 'Check the plan', 'Please review the plan.', '2025-01-01');
		insert into party (id, kind, name) values
			('${vendor}', 'person', 'Example Vendor'), ('${vendorStaff}', 'person', 'Example Staff'),
			('${vendorCompany}', 'company', 'Example Vendor Co'), ('${formerStaff}', 'person', 'Example Former Staff'),
			('${prospect}', 'person', 'Example Prospect'), ('${dealLead}', 'person', 'Example Deal Lead');
		insert into role (slug, label) values ('lead', 'Lead'), ('vendor', 'Vendor');
		insert into stage (role, slug, label) values ('lead', 'opportunity', 'Opportunity');
		insert into how_found values ('referral', 'Referral');
		update party set how_found = 'referral' where id in ('${prospect}', '${dealLead}');
		insert into party_role (party_id, role, stage) values
			('${vendor}', 'vendor', null), ('${vendorCompany}', 'vendor', null),
			('${prospect}', 'lead', 'opportunity'), ('${dealLead}', 'lead', 'opportunity');
		insert into party_company (person_id, company_id, started_on, ended_on) values
			('${vendorStaff}', '${vendorCompany}', '2020-01-01', null),
			('${formerStaff}', '${vendorCompany}', '2020-01-01', '2021-01-01');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${dealLead}', 'lead');
		insert into next_step (owner_party_id, party_id, deal_id, what)
			select owner, party_id, deal_id, 'Example step ' || n
			from (values (1, '${vendor}'::uuid, null::uuid), (2, '${vendorStaff}', null), (3, '${formerStaff}', null),
				(4, '${prospect}', null), (5, '${dealLead}', null), (6, null, '${deal}')) steps(n, party_id, deal_id)
			cross join (values ('${partnerA}'::uuid), ('${partnerB}')) owners(owner);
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

// A per-row subquery loops once per card; a hashed or joined one does not.
function subplanLoops(plan: Parameters<typeof planNodes>[0], relation: string) {
	return [...planNodes(plan)]
		.filter(
			(node) =>
				"Parent Relationship" in node &&
				node["Parent Relationship"] === "SubPlan" &&
				[...planNodes(node)].some(
					(child) => child["Relation Name"] === relation,
				),
		)
		.map((node) => node["Actual Loops"]);
}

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
				mailboxSubplanLoops: subplanLoops(plan, "email_mailbox"),
				buffers: plan["Shared Hit Blocks"] + plan["Shared Read Blocks"],
			}),
		);
		assert.ok(
			mailboxLoops.reduce((total, loops) => total + loops, 0) <= 130,
			"the mailbox checks run at most once per draft and suggestion",
		);
		assert.ok(
			subplanLoops(plan, "email_mailbox").every((loops) => loops <= 2),
			"mailbox checks join or hash once instead of probing per card",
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

test("Step targets read vendor and prospect sets once, not per step", async () => {
	const { result, plans } = await readWithPlans(
		readerUrl,
		partnerA,
		async (tx) =>
			(
				await sql<{
					what: string;
					has_vendor_role: boolean;
					prospect: boolean;
				}>`select s.what, ${stepTargetFields(tx)}
					from next_step s
					left join deal d on d.id = s.deal_id
					left join party p on p.id = s.party_id
					left join property on property.id = s.property_id
					where s.what like 'Example step %'
					order by s.what`.execute(tx)
			).rows,
		({ sql }) => sql.includes("as prospect"),
	);
	assert.deepEqual(
		[
			...new Set(
				result.map(
					({ what, has_vendor_role, prospect }) =>
						`${what}:${has_vendor_role}:${prospect}`,
				),
			),
		],
		[
			"Example step 1:true:false",
			"Example step 2:true:false",
			"Example step 3:false:false",
			"Example step 4:false:true",
			"Example step 5:false:false",
			"Example step 6:false:false",
		],
	);
	const [plan] = plans;
	assert.ok(plan);
	assert.deepEqual(
		subplanLoops(plan, "party_role").filter((loops) => loops > 1),
		[],
	);
});

test("Review cards materialize draft cards once and scan change history once per table", async () => {
	const { result, plans } = await readWithPlans(
		readerUrl,
		partnerA,
		(tx) =>
			readHomeReviewCards(
				tx,
				partnerA,
				null,
				true,
				undefined,
				"2026-06-01T14:00:00.000Z",
			),
		reviewStatement,
	);
	assert.ok(
		result.length >= 40,
		`expected >= 40 review cards, got ${result.length}`,
	);
	assert.equal(plans.length, 1);
	const [plan] = plans;
	assert.ok(plan);
	const changeLoops = [...planNodes(plan)]
		.filter((node) => node["Relation Name"] === "change")
		.reduce((total, node) => total + node["Actual Loops"], 0);
	assert.ok(
		changeLoops <= 6,
		`expected <= 6 change scans across reply_draft/proposal/home_mark, got ${changeLoops}`,
	);
	const dealPropertyLoops = [...planNodes(plan)]
		.filter((node) => node["Relation Name"] === "deal_property")
		.reduce((total, node) => total + node["Actual Loops"], 0);
	assert.equal(
		dealPropertyLoops,
		0,
		`draft display_deal must not scan deal_property when no property evidence exists, got ${dealPropertyLoops}`,
	);
	assert.deepEqual(
		subplanLoops(plan, "party_email").filter((loops) => loops > 2),
		[],
		"sender labels must resolve set-based instead of probing party_email per card",
	);
	const totalSubplanLoops = [...planNodes(plan)]
		.filter(
			(node) =>
				"Parent Relationship" in node &&
				node["Parent Relationship"] === "SubPlan",
		)
		.reduce((total, node) => total + node["Actual Loops"], 0);
	assert.ok(
		totalSubplanLoops <= 20,
		`expected set-based review card resolution with <= 20 total SubPlan loops, got ${totalSubplanLoops}`,
	);
});
