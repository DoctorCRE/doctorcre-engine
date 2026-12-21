import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { sql } from "kysely";
import { doorTest } from "../test-door.ts";
import { planNodes, readWithPlans } from "../test-read-plan.ts";
import { readReview, reviewVersion } from "./read.ts";

const { db, setup, cleanup, readerUrl, save } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const joe = id(1);
const dell = id(2);
const client = id(3);
const markedDeal = id(10);
const undoneDeal = id(11);
const otherWeekDeal = id(12);
const unreviewedDeal = id(13);
const markedProspect = id(20);
const undoneProspect = id(21);
const week = "2026-11-16";
const priorWeek = "2026-11-09";
const key = () => ({ idempotency_key: randomUUID() });

before(async () => {
	await setup();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into role values ('lead', 'Lead'), ('client', 'Client'), ('client_contact', 'Client contact');
		insert into stage (role, slug, label) values ('lead', 'opportunity', 'Opportunity'), ('lead', 'archived', 'Archived');
		insert into how_found values ('referral', 'Referral');
		insert into phase values ('pending', 'Prospective Client'), ('research', 'Research'), ('closed', 'Closed');
		insert into party (id, kind, name, how_found) values
			('${joe}', 'person', 'Example Partner One', null),
			('${dell}', 'person', 'Example Partner Two', null),
			('${client}', 'company', 'Example Client Co', 'referral'),
			('${markedProspect}', 'person', 'Example Marked Prospect', 'referral'),
			('${undoneProspect}', 'person', 'Example Undone Prospect', 'referral');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into party_role (party_id, role, stage, created_at) values
			('${client}', 'client', null, '2026-11-01'),
			('${markedProspect}', 'lead', 'opportunity', '2026-11-01'),
			('${undoneProspect}', 'lead', 'opportunity', '2026-11-02');
		insert into client (party_id) values ('${client}');
		insert into deal (id, name, owner_user_id, created_at) values
			('${markedDeal}', 'Example Marked Deal', '${joe}', '2026-11-01'),
			('${undoneDeal}', 'Example Undone Deal', '${dell}', '2026-11-01'),
			('${otherWeekDeal}', 'Example Other Week Deal', '${joe}', '2026-11-01'),
			('${unreviewedDeal}', 'Example Unreviewed Deal', '${dell}', '2026-11-01');
		insert into deal (id, name, owner_user_id, created_at)
			select md5('example-review-deal-' || n)::uuid, 'Example Extra Deal ' || n,
				case when n % 2 = 0 then '${joe}'::uuid else '${dell}'::uuid end, '2026-11-01'
			from generate_series(1, 20) n;
		insert into deal_party (deal_id, party_id, role)
			select id, '${client}', 'client' from deal;
		insert into deal_phase_change (deal_id, happened_at, phase)
			select id, '2026-11-01', 'research' from deal;
		set local engine.job = '';
		set local engine.user_id = '${joe}';
		insert into weekly_review (week_of, deal_id) values
			('${week}', '${markedDeal}'),
			('${week}', '${undoneDeal}'),
			('${priorWeek}', '${otherWeekDeal}'),
			('${priorWeek}', '${markedDeal}');
		insert into weekly_review (week_of, party_id) values
			('${week}', '${markedProspect}'),
			('${week}', '${undoneProspect}');
		delete from weekly_review where week_of = '${week}' and deal_id = '${undoneDeal}';
		delete from weekly_review where week_of = '${week}' and party_id = '${undoneProspect}';
		-- Extra weekly_review history across other weeks to ensure scanning stays batched.
		insert into weekly_review (week_of, deal_id)
			select date '2026-10-05' + ((n % 4) * 7), md5('example-review-deal-' || ((n % 20) + 1))::uuid
			from generate_series(1, 60) n
			on conflict do nothing;
		commit;
		analyze;`);
});

after(async () => {
	await db.query("rollback");
	await cleanup();
});

function nodeCondText(node: object) {
	return ["Index Cond", "Recheck Cond", "Filter"]
		.map((key) => Reflect.get(node, key))
		.filter((value): value is string => typeof value === "string")
		.join(" ");
}

test("Monday review batches weekly_review change max(id) lookups into a single pass with exact seen_change_id parity", async () => {
	const joeRun = await readWithPlans(
		readerUrl,
		joe,
		(tx) => readReview(tx, week),
		(statement) => /^\s*(with|select)\b/i.test(statement.sql),
	);
	assert.equal(joeRun.result.items.length, 26);
	assert.equal(
		joeRun.plans.length,
		1,
		"every item's highlights and marks come from one read",
	);

	const weeklyReviewChangeScans = joeRun.plans.flatMap((plan) =>
		[...planNodes(plan)].filter(
			(node) =>
				node["Relation Name"] === "change" &&
				nodeCondText(node).includes("weekly_review"),
		),
	);
	const totalLoops = weeklyReviewChangeScans.reduce(
		(sum, node) => sum + node["Actual Loops"],
		0,
	);
	assert.ok(
		weeklyReviewChangeScans.length > 0 && totalLoops <= 1,
		`expected 1 batched weekly_review change scan across 26 review items, got ${totalLoops} loops (${JSON.stringify(weeklyReviewChangeScans.map((n) => ({ type: n["Node Type"], loops: n["Actual Loops"], hit: n["Shared Hit Blocks"] })))})`,
	);

	// Verify exact seen_change_id parity against reviewVersion() for every single row.
	const expected = await readWithPlans(
		readerUrl,
		joe,
		async (tx) => {
			const versions = new Map<string, number>();
			for (const item of joeRun.result.items) {
				const dealId = "deal_id" in item ? item.deal_id : null;
				const partyId = "party_id" in item ? item.party_id : null;
				const row = await tx
					.selectNoFrom(
						reviewVersion(sql.val(week), sql.val(dealId), sql.val(partyId)).as(
							"seen_change_id",
						),
					)
					.executeTakeFirstOrThrow();
				versions.set(dealId ?? partyId ?? "", row.seen_change_id);
			}
			return versions;
		},
		() => false,
	);

	for (const item of joeRun.result.items) {
		const recordId = "deal_id" in item ? item.deal_id : item.party_id;
		const seen = "seen_change_id" in item ? item.seen_change_id : undefined;
		assert.equal(
			seen,
			expected.result.get(recordId),
			`seen_change_id mismatch for ${recordId}`,
		);
	}
	const byId = new Map(
		joeRun.result.items.map((item) => [
			"deal_id" in item ? item.deal_id : item.party_id,
			item as Record<string, unknown>,
		]),
	);
	assert.equal(byId.get(unreviewedDeal)?.seen_change_id, 0);
	assert.equal(byId.get(otherWeekDeal)?.seen_change_id, 0);
	assert.ok(Number(byId.get(markedDeal)?.seen_change_id) > 0);
	assert.ok(Number(byId.get(undoneDeal)?.seen_change_id) > 0);
	assert.equal(byId.get(undoneDeal)?.reviewed, null);
	assert.ok(Number(byId.get(markedProspect)?.seen_change_id) > 0);
	assert.ok(Number(byId.get(undoneProspect)?.seen_change_id) > 0);
	assert.equal(byId.get(undoneProspect)?.reviewed, null);

	// Partner visibility parity.
	const dellRun = await readWithPlans(
		readerUrl,
		dell,
		(tx) => readReview(tx, week),
		() => false,
	);
	assert.deepEqual(dellRun.result, joeRun.result);
});

test("Monday review batched seen_change_id tracks carried marks from prospect conversion", async () => {
	const [added, prospect] = await save({ user: "joe" }, "prospects", {
		...key(),
		name: "Example Carried Prospect",
		kind: "person",
		how_found: "referral",
	});
	assert.equal(added, 201, JSON.stringify(prospect));
	const {
		rows: [cal],
	} = await db.query<{ monday: string }>(
		"select date_trunc('week', now() at time zone 'America/Chicago')::date::text as monday",
	);
	assert.ok(cal);
	const [marked] = await save({ user: "joe" }, "weekly-reviews", {
		...key(),
		week_of: cal.monday,
		party_id: prospect.party_id,
		seen_change_id: 0,
	});
	assert.equal(marked, 201);
	const [converted, deal] = await save({ user: "dell" }, "deals", {
		...key(),
		prospect_id: prospect.party_id,
		client_id: client,
		name: "Example Carried Deal",
		phase: "pending",
		owner: "dell",
	});
	assert.equal(converted, 201, JSON.stringify(deal));

	const run = await readWithPlans(
		readerUrl,
		dell,
		(tx) => readReview(tx, cal.monday),
		(statement) => /^\s*(with|select)\b/i.test(statement.sql),
	);
	const dealRow = run.result.items.find(
		(item) => "deal_id" in item && item.deal_id === deal.deal_id,
	) as Record<string, unknown> | undefined;
	assert.ok(dealRow);
	const { result: directVersion } = await readWithPlans(
		readerUrl,
		dell,
		async (tx) =>
			tx
				.selectNoFrom(
					reviewVersion(
						sql.val(cal.monday),
						sql.val(deal.deal_id),
						sql.val(null),
					).as("v"),
				)
				.executeTakeFirstOrThrow(),
		() => false,
	);
	assert.equal(dealRow.seen_change_id, directVersion.v);
	assert.ok(Number(dealRow.seen_change_id) > 0);
});
