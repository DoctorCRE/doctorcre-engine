import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql } from "kysely";
import type { RelationshipOutcomes } from "../../shared/relationship-outcomes.ts";
import { nextTransaction } from "../next-connection.ts";
import { doorTest } from "../test-door.ts";
import { readRelationshipOutcomes } from "./next-network-outcomes.ts";

const { db, connectionString, setup, cleanup, request } = doorTest();
const partner = { user: "joe" };
const rowId = (key: string) => `md5('${key}')::uuid`;
const joe = rowId("review-partner");
const firm = rowId("example-firm");
const market = (name: string) => rowId(`market-${name}`);

before(async () => {
	await setup();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into role (slug, label, category_of) values
			('client', 'Client', null), ('vendor', 'Vendor', null),
			('lender', 'Lender', 'vendor'), ('attorney', 'Attorney', 'vendor'),
			('contractor', 'Contractor', 'vendor');
		insert into phase (slug, label) values ('closed', 'Closed');
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values
			(${joe}, 'person', 'Example Partner', null), (${firm}, 'company', 'Example Firm', 'referral'),
			(${rowId("other-partner")}, 'person', 'Example Second Partner', null);
		insert into app_user (id, slug, is_account_partner) values
			(${joe}, 'joe', true), (${rowId("other-partner")}, 'dell', true);
		insert into commission_tier (user_id, from_deal, partner_user_id, closing_share)
			values (${joe}, 1, ${rowId("other-partner")}, 0.5);
		insert into party (id, kind, name, how_found)
			select md5(prefix || n)::uuid, 'company', 'Example ' || prefix || ' ' || n,
				case when prefix = 'client' then 'referral' end
			from generate_series(1, 9) n cross join (values ('client'), ('vendor')) t(prefix);
		insert into party_role (party_id, role)
			select id, case when name like 'Example vendor%' then 'vendor' else 'client' end
			from party where kind = 'company';
		insert into client (party_id) select party_id from party_role where role = 'client';
		insert into client_brand (brand_id, location_id, started_on)
			select ${firm}, md5('client' || n)::uuid, '2020-01-01' from (values (1), (7), (8)) t(n);
		insert into client_vertical (party_id, vertical)
			select md5('client' || n)::uuid, case when n between 4 and 6 then 'Optometry' else 'Dental' end
			from generate_series(1, 9) n;
		insert into market (id, name) values
			(${market("East")}, 'Example East'), (${market("West")}, 'Example West');
		insert into territory (id, name) select id, name from market;
		insert into territory_piece (territory_id, market_id) select id, id from market;
		insert into party_territory (party_id, territory_id) values
			(${rowId("vendor1")}, ${market("East")}), (${rowId("vendor4")}, ${market("West")}),
			(${rowId("vendor5")}, ${market("West")});
		insert into party_territory (party_id, territory_id, started_on) values
			(${rowId("vendor3")}, ${market("East")}, current_date + 1);
		insert into vendor_vertical (party_id, vertical) values
			(${rowId("vendor1")}, 'Dental'), (${rowId("vendor3")}, 'Dental'),
			(${rowId("vendor4")}, 'Optometry'), (${rowId("vendor5")}, 'Optometry');
		insert into party_role (party_id, role) values
			(${rowId("vendor1")}, 'lender'), (${rowId("vendor3")}, 'attorney'),
			(${rowId("vendor4")}, 'attorney'), (${rowId("vendor5")}, 'contractor');
		insert into do_not_contact (party_id, reason, until_date) values
			(${rowId("vendor2")}, 'Example active hold', current_date + 1),
			(${rowId("vendor5")}, 'Example expired hold', current_date - 1);
		insert into party_role (party_id, role, disposition, disposition_reason)
			values (${rowId("vendor9")}, 'contractor', null, null);
		update party_role set disposition = 'parked', disposition_reason = 'Example partner hold'
			where party_id = ${rowId("vendor9")} and role = 'vendor';
		insert into party_link (party_id, other_party_id, kind) values
			(${rowId("vendor1")}, ${rowId("vendor2")}, 'can_introduce'),
			(${rowId("vendor4")}, ${rowId("vendor5")}, 'can_introduce'),
			(${rowId("vendor4")}, ${rowId("vendor9")}, 'can_introduce');
		insert into deal (id, name, owner_user_id, market_id, created_at)
			select md5('deal' || n)::uuid, 'Example Open Deal ' || n, ${joe},
				case when n <= 3 then ${market("East")} else ${market("West")} end, '2020-02-01'
			from generate_series(1, 9) n
			union all
			select md5('closed' || n)::uuid, 'Example Closed Deal ' || n,
				${joe}, ${market("East")}, '2020-02-01'::timestamptz
			from generate_series(1, 3) n;
		insert into deal_party (deal_id, party_id, role, created_at)
			select md5(prefix || n)::uuid, md5('client' || n)::uuid, 'client', '2020-02-01'
			from generate_series(1, 9) n cross join (values ('deal'), ('closed')) t(prefix)
			where prefix = 'deal' or n <= 3;
		insert into deal_phase_change (deal_id, happened_at, phase)
			select md5('closed' || n)::uuid, '2020-06-01', 'closed' from generate_series(1, 3) n;
		insert into introduction (vendor_id, made_by, introduced_party_id, deal_id, introduced_on)
			select md5('vendor' || n)::uuid, 'vendor',
				case when n = 1 then ${firm} else md5('client' || n)::uuid end,
				md5('closed' || n)::uuid, '2020-02-01' from generate_series(1, 3) n;
		insert into introduction (vendor_id, made_by, introduced_by_user_id, introduced_party_id, deal_id, introduced_on)
			select md5('vendor' || n)::uuid, 'team', ${joe}, md5('client' || n)::uuid,
				md5('deal' || n)::uuid, '2020-02-01' from generate_series(4, 6) n;
		insert into commission (deal_id, gross)
			select md5('closed' || n)::uuid, 500 from generate_series(1, 3) n;
		insert into commission_payment (deal_id, amount, invoiced_on, received_on)
			select deal_id, 100, '2020-06-01', received_on::date
			from commission cross join (values ('2020-07-01'), (null)) d(received_on);
		insert into deal_todo_progress (deal_id, todo_key, completed_at, settled)
			select deal_id, 'representation', '2020-03-01', true from commission;
		insert into activity (id, kind, happened_at)
			select md5('meeting' || n)::uuid, 'meeting', '2020-02-02' from generate_series(1, 3) n;
		insert into activity_about (activity_id, deal_id)
			select md5('meeting' || n)::uuid, md5('closed' || n)::uuid from generate_series(1, 3) n;
		insert into activity_about (activity_id, party_id)
			select md5('meeting' || n)::uuid,
				case when n = 1 then ${firm} else md5('client' || n)::uuid end
			from generate_series(1, 3) n;
		commit`);
});
after(cleanup);

async function readReport(response: Response) {
	assert.equal(response.status, 200, await response.clone().text());
	const body = (await response.json()) as {
		relationship_outcomes?: RelationshipOutcomes;
	};
	return body.relationship_outcomes;
}

async function network() {
	return readReport(
		await request(
			partner,
			"relationships?contract=relationship-network.v1",
			{},
			{},
		),
	);
}

async function mondayReview() {
	const {
		rows: [week],
	} = await db.query<{ monday: string }>(
		"select date_trunc('week', now() at time zone 'America/Chicago')::date::text as monday",
	);
	assert.ok(week);
	return readReport(
		await request(partner, `weekly-reviews?week_of=${week.monday}`, {}),
	);
}

test("a confirmed introduction to a firm with several locations counts once and follows the linked outcomes", async () => {
	const report = await network();
	assert.deepEqual(report?.referrals[0], {
		direction: "inbound",
		introductions: 3,
		meetings: 3,
		engagements: 3,
		wins: 3,
		collected_receipts: 300,
	});
});

test("unknown outbound outcomes stay explicit even when inbound deals have wins and receipts", async () => {
	const report = await network();
	assert.deepEqual(report?.referrals[1], {
		direction: "outbound",
		introductions: 3,
		meetings: "unknown",
		engagements: "unknown",
		wins: "unknown",
		collected_receipts: "unknown",
	});
});

test("coverage uses the vertical and market, counts a lone client group, and omits held conversations", async () => {
	const report = await network();
	assert.deepEqual(report?.gaps, [
		{
			vertical: "Dental",
			market: "Example East",
			missing: ["counsel", "contractor"],
		},
		{
			vertical: "Dental",
			market: "Example West",
			missing: ["lender", "counsel", "contractor"],
		},
		{ vertical: "Optometry", market: "Example West", missing: ["lender"] },
	]);
	assert.deepEqual(report?.conversations, [
		{ with: "Example vendor 4", about: "Example vendor 5" },
	]);
	assert.doesNotMatch(JSON.stringify(report), /Example (client|vendor [29])/);
});

test("one contributor reads as its exact number in both the network and Monday review", async () => {
	await db.query(`begin;
		set local engine.job = 'old_system';
		create temp table spare_introductions as select * from introduction
			where vendor_id in (${rowId("vendor5")}, ${rowId("vendor6")});
		delete from introduction where id in (select id from spare_introductions);
		insert into deal_party (deal_id, party_id, role) values (${rowId("deal4")}, ${rowId("vendor4")}, 'attorney');
		commit`);
	try {
		const report = await network();
		assert.deepEqual(report?.referrals[1], {
			direction: "outbound",
			introductions: 1,
			meetings: "unknown",
			engagements: 1,
			wins: "unknown",
			collected_receipts: "unknown",
		});
		assert.doesNotMatch(JSON.stringify(report), /private/);
		assert.deepEqual(await mondayReview(), report);
	} finally {
		await db.query(`begin;
			set local engine.job = 'old_system';
			delete from deal_party where role = 'attorney';
			insert into introduction (id, created_at, vendor_id, made_by, introduced_by_user_id, introduced_party_id, introduced_on, deal_id)
				select id, created_at, vendor_id, made_by, introduced_by_user_id, introduced_party_id, introduced_on, deal_id
				from spare_introductions;
			commit`);
	}
});

test("current Monday review carries the same relationship report as Network", async () => {
	const report = await network();
	assert.ok(report);
	assert.deepEqual(await mondayReview(), report);
});

test("unconfirmed records, duplicate messages and offers earn zero additional credit", async () => {
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into activity (id, kind, happened_at)
			select md5('message' || n)::uuid, 'email', '2020-02-01' from generate_series(1, 2) n;
		insert into activity_about (activity_id, deal_id)
			select id, ${rowId("closed1")} from activity where kind = 'email';
		insert into email (activity_id, message_id, conversation_id, sender, subject, body)
			select id, id::text, 'example-introduction-thread', 'example@example.test',
				'Example introduction', 'Connecting you with Example Firm.' from activity where kind = 'email';
		insert into email_mailbox (activity_id, user_id)
			select activity_id, ${joe} from email;
		insert into doc_judgment_job (id, owner_user_id, activity_id, idempotency_key, kind)
			select id, ${joe}, id, id, 'introduction' from activity where kind = 'email'
			on conflict do nothing;
		insert into introduction (vendor_id, made_by, introduced_party_id, deal_id, introduced_on, source_job_id, confirmed)
			values
				(${rowId("vendor1")}, 'vendor', ${firm}, ${rowId("closed1")}, '2020-02-01', ${rowId("message1")}, true),
				(${rowId("vendor6")}, 'vendor', ${rowId("client6")}, ${rowId("deal6")}, '2020-02-01', ${rowId("message2")}, false);
		commit`);
	const report = await network();
	assert.equal(report?.referrals[0]?.introductions, 3);
	assert.equal(report?.referrals[0]?.collected_receipts, 300);
	const ownerRead = await nextTransaction(
		connectionString,
		"read",
		async (tx) => {
			await sql`reset role; set local search_path = next, pg_temp`.execute(tx);
			return readRelationshipOutcomes(tx);
		},
	);
	assert.equal(ownerRead.referrals[0]?.introductions, 3);
});
