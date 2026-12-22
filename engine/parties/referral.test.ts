import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup, save } = doorTest();
const joe = { user: "joe" };
const joeId = randomUUID();
const lending = randomUUID();
const title = randomUUID();
const blake = randomUUID();
const drew = randomUUID();
const office = randomUUID();
const deal = randomUUID();

const stamped = (statements: string) =>
	db.query(`begin; set local engine.job = 'old_system'; ${statements} commit;`);

before(async () => {
	await setup();
	await stamped(`
		insert into party (id, kind, name) values
			('${joeId}', 'person', 'Example Partner One'), ('${lending}', 'company', 'Example Lending'),
			('${title}', 'company', 'Example Title'), ('${blake}', 'person', 'Blake Example'),
			('${drew}', 'person', 'Drew Example'), ('${office}', 'company', 'Example Dental Office');
		insert into app_user (id, slug, is_account_partner) values ('${joeId}', 'joe', true);
		insert into role (slug, label) values ('vendor', 'Vendor'), ('client', 'Client'), ('landlord', 'Landlord')
			on conflict do nothing;
		insert into how_found values ('referral', 'Referral'), ('inbound', 'Inbound') on conflict do nothing;
		update party set how_found = 'inbound' where id in ('${joeId}', '${blake}', '${office}');
		insert into party_role (party_id, role) values
			('${lending}', 'vendor'), ('${title}', 'vendor'), ('${blake}', 'client'), ('${joeId}', 'client'),
			('${drew}', 'landlord');
		insert into party_email (party_id, address, label) values
			('${joeId}', 'partner@example.test', 'work'), ('${lending}', 'loans@example.test', 'work'),
			('${title}', 'title@example.test', 'work'), ('${blake}', 'blake@example.test', 'work'),
			('${drew}', 'drew@example.test', 'work');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${joeId}');
	`);
});
after(cleanup);

const suggestion = (id: string) =>
	save(joe, `parties/${id}/referrer-suggestion`, {}, "GET");

async function client(name: string, email: string) {
	const id = randomUUID();
	await stamped(`
		insert into party (id, kind, name, how_found) values ('${id}', 'person', '${name}', 'inbound');
		insert into party_role (party_id, role) values ('${id}', 'client');
		insert into party_email (party_id, address, label) values ('${id}', '${email}', 'work');
	`);
	return id;
}

type Mail = {
	sender: string;
	at: string;
	subject?: string;
	about?: string;
	deal?: string;
	to?: string;
};

async function mail({ sender, at, subject = "Example intro", ...link }: Mail) {
	const id = randomUUID();
	await stamped(`
		insert into activity (id, kind, happened_at) values ('${id}', 'email', '${at}');
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${id}', '${id}@example.test', '${sender}', '${subject}', 'Example body');
		${link.about ? `insert into activity_about (activity_id, party_id) values ('${id}', '${link.about}');` : ""}
		${link.deal ? `insert into activity_about (activity_id, deal_id) values ('${id}', '${link.deal}');` : ""}
		${link.to ? `insert into email_recipient values ('${id}', 0, '${link.to}', 'to');` : ""}
	`);
	return id;
}

const introduce = (vendor: string, party: string, on: string) =>
	stamped(`insert into introduction (vendor_id, made_by, introduced_party_id, introduced_on, changed_at)
		values ('${vendor}', 'vendor', '${party}', '${on}', now());`);

test("the earliest confirmed vendor introduction outranks the email trail and one found in email awaiting review", async () => {
	const avery = await client("Avery Example", "avery@example.test");
	await mail({
		sender: "blake@example.test",
		at: "2025-01-02T15:00:00Z",
		about: avery,
	});
	const pending = await mail({
		sender: "title@example.test",
		at: "2025-01-03T15:00:00Z",
		about: avery,
	});
	await stamped(`
		set local engine.job = 'mail_capture';
		set local engine.user_id = '${joeId}';
		insert into email_mailbox (activity_id, user_id) values ('${pending}', '${joeId}');
		with job as (insert into doc_judgment_job (owner_user_id, activity_id, idempotency_key, kind)
			values ('${joeId}', '${pending}', gen_random_uuid(), 'introduction') returning id)
		insert into introduction (vendor_id, made_by, introduced_party_id, introduced_on, changed_at, confirmed, source_job_id)
			select '${title}', 'vendor', '${avery}', '2024-01-01', now(), false, id from job;
	`);
	await introduce(title, avery, "2025-03-01");
	await introduce(lending, avery, "2025-02-01");
	assert.deepEqual(await suggestion(avery), [
		200,
		{
			suggestion: {
				party_id: lending,
				name: "Example Lending",
				basis: "introduction",
				email_subject: null,
				happened_on: "2025-02-01",
			},
		},
	]);
});

test("the earliest email about the party, its deals or to its address names a vendor or client sender", async () => {
	const avery = await client("Avery Example", "avery.deal@example.test");
	await stamped(
		`insert into deal_party (deal_id, party_id, role) values ('${deal}', '${avery}', 'client');`,
	);
	await mail({
		sender: "title@example.test",
		at: "2025-04-01T15:00:00Z",
		about: avery,
	});
	await mail({
		sender: "avery.deal@example.test",
		at: "2024-01-01T15:00:00Z",
		about: avery,
	});
	await mail({
		sender: "blake@example.test",
		at: "2025-03-01T03:00:00Z",
		subject: "  Meet Avery  ",
		deal,
	});
	assert.deepEqual(await suggestion(avery), [
		200,
		{
			suggestion: {
				party_id: blake,
				name: "Blake Example",
				basis: "email",
				email_subject: "Meet Avery",
				happened_on: "2025-02-28",
			},
		},
	]);
	await mail({
		sender: "loans@example.test",
		at: "2025-01-01T15:00:00Z",
		about: drew,
		to: "avery.deal@example.test",
	});
	assert.partialDeepStrictEqual((await suggestion(avery))[1], {
		suggestion: { party_id: lending, happened_on: "2025-01-01" },
	});
});

test("a recorded referrer, a partner, the party itself, a shared address, a colleague or a sender who is neither vendor nor client is never suggested", async () => {
	const avery = await client("Avery Example", "avery.solo@example.test");
	const casey = await client("Casey Example", "casey@example.test");
	const shared = randomUUID();
	await stamped(`
		insert into party (id, kind, name) values ('${shared}', 'company', 'Example Front Desk');
		insert into party_role (party_id, role) values ('${shared}', 'vendor');
		insert into party_email (party_id, address, label) values
			('${shared}', 'front@example.test', 'work'), ('${lending}', 'front@example.test', 'work');
		insert into party_company (person_id, company_id) values ('${avery}', '${office}'), ('${casey}', '${office}');
	`);
	for (const sender of [
		"partner@example.test",
		"avery.solo@example.test",
		"front@example.test",
		"casey@example.test",
		"drew@example.test",
		"nobody@example.test",
	])
		await mail({ sender, at: "2025-01-01T15:00:00Z", about: avery });
	assert.deepEqual(await suggestion(avery), [200, { suggestion: null }]);

	await mail({
		sender: "title@example.test",
		at: "2025-06-01T15:00:00Z",
		about: avery,
	});
	assert.partialDeepStrictEqual((await suggestion(avery))[1], {
		suggestion: { party_id: title },
	});
	await stamped(
		`update party set how_found = 'referral', referred_by_party_id = '${blake}' where id = '${avery}';`,
	);
	assert.deepEqual(await suggestion(avery), [200, { suggestion: null }]);
});

test("a colleague is any current sender at the party's company, or the company itself", async () => {
	const avery = await client("Avery Example", "avery.office@example.test");
	const owner = await client("Owner Example", "owner@example.test");
	await stamped(`
		insert into party_role (party_id, role) values ('${office}', 'client');
		insert into party_email (party_id, address, label) values ('${office}', 'office@example.test', 'work');
		insert into party_company (person_id, company_id) values ('${avery}', '${office}');
		insert into party_company (person_id, company_id, ended_on) values ('${owner}', '${office}', '2024-12-31');
	`);
	await mail({
		sender: "office@example.test",
		at: "2025-01-01T15:00:00Z",
		about: avery,
	});
	assert.deepEqual(await suggestion(avery), [200, { suggestion: null }]);
	await mail({
		sender: "owner@example.test",
		at: "2025-01-02T15:00:00Z",
		about: avery,
	});
	assert.partialDeepStrictEqual((await suggestion(avery))[1], {
		suggestion: { party_id: owner },
	});
	await mail({
		sender: "avery.office@example.test",
		at: "2025-01-01T15:00:00Z",
		about: office,
	});
	assert.deepEqual(await suggestion(office), [200, { suggestion: null }]);
	await stamped(
		`update party_company set ended_on = '2024-12-31' where person_id = '${avery}';`,
	);
	assert.partialDeepStrictEqual((await suggestion(avery))[1], {
		suggestion: { party_id: office },
	});
});

test("a merged-away or imported id reads as its party, and an unknown one is not found", async () => {
	const duplicate = await client("Avery Duplicate", "avery.dup@example.test");
	const survivor = await client(
		"Avery Survivor",
		"avery.survivor@example.test",
	);
	const imported = "00000000-0000-0000-0000-00000000a001";
	await stamped(`
		insert into party (id, kind, name) values ('${imported}', 'person', 'Imported Example');
		select merge_party('${duplicate}', '${survivor}');
	`);
	await mail({
		sender: "blake@example.test",
		at: "2025-01-01T15:00:00Z",
		about: survivor,
	});
	await mail({
		sender: "title@example.test",
		at: "2025-01-01T15:00:00Z",
		about: imported,
	});
	assert.partialDeepStrictEqual((await suggestion(duplicate))[1], {
		suggestion: { party_id: blake },
	});
	assert.partialDeepStrictEqual((await suggestion(imported))[1], {
		suggestion: { party_id: title },
	});
	assert.equal((await suggestion(randomUUID()))[0], 404);
	assert.equal(
		(
			await save(joe, `parties/${survivor}/referrer-suggestion?x=1`, {}, "GET")
		)[0],
		400,
	);
});
