import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { sql } from "kysely";
import { readCandidates } from "./candidates.ts";
import {
	avery,
	blake,
	casey,
	centralDay,
	deal,
	drew,
	emery,
	exclusions,
	f1,
	f2,
	finley,
	id,
	lender,
	market,
	otherDeal,
	teamScenario,
	tran,
} from "./team.test-support.ts";

test("firm exclusions inspect every current affiliation before counting or taking three", async (t) => {
	const { read } = await teamScenario(t);
	for (const [people, firms, counts, shown, rest] of [
		[[], [], [5, 2, 2], [avery, blake, casey], [drew, emery]],
		[[avery], [], [4, 2, 2], [blake, casey, drew], [emery]],
		[[], [f1], [2, 1, 1], [casey, drew], []],
		[[], [f2], [3, 1, 1], [avery, blake, drew], []],
	] as const) {
		const result = await read((db) =>
			readCandidates(db, lender, { people: [...people], firms: [...firms] }),
		);
		assert.deepEqual(
			[result.people, result.known_firms, result.uncertain],
			counts,
		);
		assert.deepEqual(
			result.shown.map((p) => p.id),
			shown,
		);
		assert.deepEqual(
			result.rest.map((p) => p.id),
			rest,
		);
		assert.deepEqual(result.check_first, []);
	}
});

test("market, current territory, practice fit and dated comparable work determine eligibility and order", async (t) => {
	const { read, seed } = await teamScenario(t);
	const baseline = await read((db) => readCandidates(db, lender, exclusions));
	assert.deepEqual(
		baseline.shown.map((p) => p.id),
		[avery, blake, casey],
	);
	const unknown = await read((db) =>
		readCandidates(db, { ...lender, deal_id: otherDeal }, exclusions),
	);
	assert.equal(unknown.people, 0);
	assert.ok(
		unknown.check_first.some(
			(person) =>
				person.id === avery && person.missing.includes("Market unknown"),
		),
	);
	assert.ok(!unknown.check_first.some((person) => person.id === finley));

	await seed(`
		update party_role set relationship_level=3,refers_business=true where party_id='${drew}' and role='vendor';
		insert into activity (kind,happened_at,from_party_id,summary)
			select 'call', now() - week * interval '7 days', '${drew}', 'Example call' from generate_series(1, 52) week;
		insert into deal (name,market_id,owner_user_id)
			select 'Example Referred ' || n, '${market}', (select id from app_user where slug='joe') from generate_series(1,50) n;
		insert into deal_origin (deal_id,kind,client_party_id,source_party_id)
			select id,'referred','${tran}','${drew}' from deal where name like 'Example Referred %';
	`);
	assert.deepEqual(
		await read((db) => readCandidates(db, lender, exclusions)),
		baseline,
	);

	await seed(`
		delete from party_territory_review where party_territory_id in (select id from party_territory where party_id in ('${blake}','${casey}'));
		insert into deal (id,name,market_id,owner_user_id)
			select '${id(31)}','Example Worked','${market}',id from app_user where slug='joe';
		insert into deal_party (deal_id,party_id,role,created_at) values
			('${id(31)}','${casey}','lender',${centralDay}-30),
			('${id(31)}','${blake}','lender',${centralDay}-800);
		update party_territory set ended_on=${centralDay} where party_id='${emery}';
	`);
	let result = await read((db) => readCandidates(db, lender, exclusions));
	assert.deepEqual(
		result.shown.map((p) => p.id),
		[casey, avery, drew],
	);
	assert.deepEqual(
		result.check_first.map((p) => p.id),
		[blake, emery],
	);

	await seed(`
		insert into client_vertical (party_id,vertical) values ('${tran}','Dental');
		insert into vendor_vertical (party_id,vertical) values ('${drew}','dENTal');
		update deal set market_id=null where id='${id(31)}';
	`);
	result = await read((db) => readCandidates(db, lender, exclusions));
	assert.deepEqual(
		result.shown.map((p) => p.id),
		[drew, avery],
	);
	assert.ok(result.check_first.some((p) => p.id === casey));
});

test("party, shared address, phone and vendor holds remove candidates across roles", async (t) => {
	const { read, seed } = await teamScenario(t);
	await seed(`
		insert into do_not_contact (party_id,reason) values ('${blake}','Example hold');
		update party_role set disposition='parked',disposition_reason='Example pause' where party_id='${avery}' and role='vendor';
		update party_role set disposition='avoid',disposition_reason='Example hold' where party_id='${casey}' and role='vendor';
		insert into party_role (party_id,role) values ('${drew}','client');
		insert into client (party_id,status) values ('${drew}','paused');
	`);
	const empty = await read((db) =>
		readCandidates(db, lender, { people: [emery], firms: [] }),
	);
	assert.deepEqual(empty, {
		people: 0,
		known_firms: 0,
		uncertain: 0,
		shown: [],
		rest: [],
		check_first: [],
	});
	assert.equal(
		(
			await read((db) =>
				readCandidates(db, { deal_id: deal, service: "attorney" }, exclusions),
			)
		).people,
		0,
	);
});

test("reading candidates leaves the transaction in the time zone it had", async (t) => {
	const { read } = await teamScenario(t);
	const [before, after] = await read(async (db) => {
		const zone = async () =>
			(
				await sql<{
					zone: string;
				}>`select current_setting('TimeZone') as zone`.execute(db)
			).rows[0]?.zone;
		await sql`set local time zone 'Asia/Tokyo'`.execute(db);
		const given = await zone();
		await readCandidates(db, lender, exclusions);
		return [given, await zone()];
	});
	assert.equal(before, "Asia/Tokyo");
	assert.equal(after, before);
});

test("a deal that does not exist offers nobody", async (t) => {
	const { read } = await teamScenario(t);
	assert.deepEqual(
		await read((db) =>
			readCandidates(db, { ...lender, deal_id: randomUUID() }, exclusions),
		),
		{
			people: 0,
			known_firms: 0,
			uncertain: 0,
			shown: [],
			rest: [],
			check_first: [],
		},
	);
});

test("a shared opted-out address and an opted-out phone suppress names even without a resolved contact", async (t) => {
	const { read, seed } = await teamScenario(t);
	await seed(`
		insert into party_email (party_id,address,label) values
			('${avery}','refused@example.test','work'), ('${casey}','refused@example.test','work');
		insert into party_phone (party_id,number,label) values ('${emery}','+18505550109','work');
		with account as (
			insert into social_account (platform,owner_party_id,handle)
			select 'facebook',id,'example-account' from app_user where slug='joe' returning id
		), idea as (
			insert into idea (angle,hook,pillar,is_exploration)
			values ('Example angle','Example hook','Example pillar',true) returning id
		), published as (
			insert into post (social_account_id,platform,format,scheduled_at,status,published_at,platform_post_id,idea_id)
			select account.id,'facebook','text',now(),'published',now(),'example-post',idea.id from account,idea returning id
		), tracked as (
			insert into tracked_link (code,post_id,destination,offer)
			select 'exmprsp',id,'https://example.test/inquire/exmprsp','lease_timeline_audit' from published
			returning code,post_id,offer
		), refusal as (
			insert into marketing_inquiry (id,link_code,post_id,offer,name,phone,email,outcome)
			select gen_random_uuid(),code,post_id,offer,'Example refusal',phone,email,'needs_review'
			from tracked,(values ('+18505550109',null),(null,'refused@example.test')) endpoints(phone,email)
			returning id
		)
		insert into marketing_inquiry_response (inquiry_id,revision,responder_id,action)
		select refusal.id,rev,app_user.id,action from refusal cross join app_user
		cross join (values (1,'claim'),(2,'opt_out')) response(rev,action)
		where app_user.slug='joe';
	`);
	const result = await read((db) => readCandidates(db, lender, exclusions));
	assert.deepEqual(
		result.shown.map((p) => p.id),
		[blake, drew],
	);
	assert.deepEqual(result.check_first, []);
});

test("an unedited imported place keeps candidates ineligible and names the outside place in Check first", async (t) => {
	const { read, seed } = await teamScenario(t);
	await seed(
		`insert into imported_deal_board (deal_id, city) values ('${otherDeal}', '  Springfield  ');`,
	);
	const outside = await read((db) =>
		readCandidates(db, { ...lender, deal_id: otherDeal }, exclusions),
	);
	assert.equal(outside.people, 0);
	assert.deepEqual([outside.shown, outside.rest], [[], []]);
	assert.ok(
		outside.check_first.every((person) =>
			person.missing.includes("Outside our markets (Springfield)"),
		),
	);
	assert.ok(
		outside.check_first.every(
			(person) => !person.missing.includes("Market unknown"),
		),
	);

	await seed(
		`update imported_deal_board set city = 'Market unspecified in source' where deal_id = '${otherDeal}';`,
	);
	const placeholder = await read((db) =>
		readCandidates(db, { ...lender, deal_id: otherDeal }, exclusions),
	);
	assert.equal(placeholder.people, 0);
	assert.ok(
		placeholder.check_first.every((person) =>
			person.missing.includes("Market unknown"),
		),
	);

	await seed(`
		update imported_deal_board set city = 'Springfield' where deal_id = '${otherDeal}';
		update deal set market_id = '${market}' where id = '${otherDeal}';
		update deal set market_id = null where id = '${otherDeal}';
	`);
	const edited = await read((db) =>
		readCandidates(db, { ...lender, deal_id: otherDeal }, exclusions),
	);
	assert.equal(edited.people, 0);
	assert.ok(
		edited.check_first.every((person) =>
			person.missing.includes("Market unknown"),
		),
	);
});
