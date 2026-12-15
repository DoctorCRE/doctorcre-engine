import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { HomeFilingOptions } from "../shared/home-triage.ts";
import { doorTest } from "./test-door.ts";

const { db, setup, cleanup, request, save } = doorTest();
const partner = randomUUID();
const other = randomUUID();
const client = randomUUID();
const lead = randomUUID();
const dealClient = randomUUID();
const vendor = randomUUID();
const company = randomUUID();
const active = randomUUID();
const parked = randomUUID();
const ended = randomUUID();
const caller = { user: "partner_a" };

before(async () => {
	await setup();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name, city) values
			('${partner}', 'person', 'Alex Example', null), ('${other}', 'person', 'Blair Example', null),
			('${client}', 'company', 'Willow Example', 'North Town'),
			('${dealClient}', 'company', 'Juniper Example', null),
			('${lead}', 'person', 'Willow Example', 'South Town'),
			('${vendor}', 'person', 'Zinnia Design', null),
			('${company}', 'company', 'Example Engineering', null);
		insert into app_user (id, slug, is_account_partner) values
			('${partner}', 'partner_a', true), ('${other}', 'partner_b', true);
		insert into role (slug, label) values ('lead', 'Lead'), ('vendor', 'Vendor'), ('client', 'Client') on conflict do nothing;
		insert into stage (role, slug, label) values ('lead', 'opportunity', 'Opportunity') on conflict do nothing;
		insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
		update party set how_found = 'referral' where id in ('${lead}', '${client}', '${dealClient}');
		insert into party_role (party_id, role, stage) values ('${lead}', 'lead', 'opportunity'), ('${vendor}', 'vendor', null), ('${client}', 'client', null), ('${dealClient}', 'client', null);
		insert into client (party_id) values ('${client}'), ('${dealClient}');
		insert into party_company (person_id, company_id) values ('${vendor}', '${company}');
		insert into party_email (party_id, address, label) values ('${vendor}', 'sender@example.test', 'work');
		set local engine.user_id = '${other}';
		insert into deal (id, name, owner_user_id, parking_reason) values
			('${active}', 'Willow Example Clinic', '${partner}', null),
			('${parked}', 'Parked Example Clinic', '${other}', 'client_paused'),
			('${ended}', 'Ended Example Clinic', '${partner}', null);
		insert into deal_party (deal_id, party_id, role)
			select id, '${dealClient}', 'client' from deal where id in ('${active}', '${parked}', '${ended}');
		insert into phase (slug, label) values ('dead', 'Dead') on conflict do nothing;
		insert into deal_phase_change (deal_id, happened_at, phase, reason) values ('${ended}', '2026-01-02', 'dead', 'Example project ended');
		with people as (
			insert into party (kind, name) select 'company', 'A Sample Vendor ' || n from generate_series(1, 51) n returning id
		) insert into party_role (party_id, role) select id, 'vendor' from people;
		commit;`);
});
after(cleanup);

async function filing(
	scope: "deal" | "vendor" | "both" | null = null,
	filed = false,
	conversation?: string,
) {
	const activity_id = randomUUID();
	const proposal_id = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system'; set local engine.user_id = '${partner}';
		insert into activity (id, kind, happened_at) values ('${activity_id}', 'email', '2026-01-03T12:00:00Z');
		insert into email (activity_id, message_id, sender, subject, body, conversation_id)
			values ('${activity_id}', '<${activity_id}@example.test>', 'sender@example.test', 'Willow Example Clinic', 'Review the Willow Example Clinic plans.', ${conversation ? `'${conversation}'` : "null"});
		insert into email_mailbox (activity_id, user_id) values ('${activity_id}', '${partner}');
		insert into activity_about (activity_id, party_id) values ('${activity_id}', '${vendor}');
		${filed ? `insert into activity_about (activity_id, deal_id) values ('${activity_id}', '${ended}');` : ""}
		set local engine.job = '${scope ? "mail_capture" : "old_system"}';
		insert into proposal (id, kind, activity_id, activity_kind, filing_scope, evidence, proposed_by_job)
			values ('${proposal_id}', 'possible_new_deal', '${activity_id}', 'email', ${scope ? `'${scope}'` : "null"},
				'Review the Willow Example Clinic plans.', ${scope ? "'mail_capture'" : "'old_system'"});
		commit;`);
	return { activity_id, proposal_id };
}

function options(
	pair: { activity_id: string; proposal_id: string },
	extra = {},
	user = caller,
) {
	return request(
		user,
		`home/filing-options?${new URLSearchParams({ ...pair, ...extra })}`,
		{ method: "GET" },
	);
}

async function read(pair: Awaited<ReturnType<typeof filing>>, extra = {}) {
	const response = await options(pair, extra);
	assert.equal(response.status, 200, await response.clone().text());
	return response.json() as Promise<HomeFilingOptions>;
}

async function homeCard(itemId: string) {
	const response = await request(
		caller,
		`home/cards/${encodeURIComponent(itemId)}`,
		{ method: "GET" },
		{ HOME_INBOX_READ_SCHEMA: "next" },
	);
	assert.equal(response.status, 200);
	return (await response.json()) as { item_id: string; base_version: string };
}

async function snooze(card: Awaited<ReturnType<typeof homeCard>>) {
	const [status, result] = await save(caller, "home/marks", {
		idempotency_key: randomUUID(),
		item_id: card.item_id,
		base_version: card.base_version,
		action: "snooze",
		until: "2999-01-01T00:00:00Z",
	});
	assert.equal(status, 200, JSON.stringify(result));
	return { item_id: card.item_id, base_version: result.base_version };
}

test("returns the exact filing's visible directory, existing links and supported ranked destinations", async () => {
	const pair = await filing("both", true);
	const result = await read(pair);
	assert.equal(result.proposal_id, pair.proposal_id);
	assert.equal(result.activity_id, pair.activity_id);
	assert.equal(result.routing_revision, "0");
	assert.deepEqual(result.allowed, ["deal", "vendor"]);
	assert.deepEqual(result.filed_deals, [
		{ id: ended, name: "Ended Example Clinic" },
	]);
	assert.deepEqual(
		result.directory.map(
			(entry: { id: string; parked: boolean; fileable: boolean }) => [
				entry.id,
				entry.parked,
				entry.fileable,
			],
		),
		[
			[ended, false, false],
			[parked, true, true],
			[active, false, true],
		],
	);
	assert.deepEqual(
		new Set(result.suggested.map(({ id }: { id: string }) => id)),
		new Set([active, vendor]),
	);
	assert.ok(
		result.suggested.every(
			({ why }: { why: string }) => why.length > 0 && why.length <= 100,
		),
	);
	assert.ok(
		!JSON.stringify(result).includes("Review the Willow Example Clinic plans."),
	);
});

test("filters before paging and returns canonical party IDs including clients and leads without deals", async () => {
	const pair = await filing("both");
	const first = await read(pair, { kind: "vendor" });
	assert.equal(first.matches.length, 50);
	assert.ok(first.next);
	const second = await read(pair, { kind: "vendor", after: first.next });
	assert.equal(second.matches.length, 2);
	assert.equal(second.next, null);
	assert.ok(second.matches.some(({ id }: { id: string }) => id === vendor));
	const byDomain = await read(pair, { q: "example.test" });
	assert.deepEqual(byDomain.matches, [
		{
			kind: "vendor",
			id: vendor,
			name: "Zinnia Design",
			context: "Example Engineering",
		},
	]);
	assert.deepEqual(
		(await read(pair, { q: "Engineering" })).matches,
		byDomain.matches,
	);
	const names = await read(pair, { q: "willow" });
	assert.deepEqual(names.matches, [
		{
			kind: "client",
			id: client,
			name: "Willow Example",
			context: "North Town",
		},
		{ kind: "lead", id: lead, name: "Willow Example", context: "South Town" },
	]);
	assert.deepEqual(
		[names.directory, names.filed_deals, names.suggested],
		[[], [], []],
	);
	assert.deepEqual((await read(pair, { q: "Absent Example" })).matches, []);
	assert.equal(
		(await options(pair, { kind: "lead", after: first.next })).status,
		400,
	);
});

test("rechecks exact source, holder, scope and Cover on every read", async () => {
	const legacy = await filing();
	const vendors = await filing("vendor");
	assert.deepEqual((await read(legacy)).allowed, ["deal"]);
	assert.deepEqual((await read(vendors)).allowed, ["vendor"]);
	assert.deepEqual((await read(vendors)).directory, []);
	assert.deepEqual((await read(vendors, { kind: "lead" })).matches, []);
	assert.equal(
		(await options({ ...legacy, activity_id: vendors.activity_id })).status,
		404,
	);
	assert.equal((await options(legacy, {}, { user: "partner_b" })).status, 404);
	assert.equal((await options(legacy, { cover: "other" })).status, 403);
	assert.equal((await options(legacy, { q: " " })).status, 400);
	await db.query(`begin; set local engine.job = 'old_system';
		insert into home_mark (user_id, proposal_id, disposition, snoozed_until)
		values ('${partner}', '${legacy.proposal_id}', 'snoozed', now() + interval '1 day'); commit;`);
	assert.equal((await options(legacy, { kind: "lead" })).status, 404);
});

test("snoozing the group anchor closes the filing picker for its sibling", async () => {
	const conversation = randomUUID();
	const first = await filing("both", false, conversation);
	const second = await filing("both", false, conversation);
	const card = await homeCard(`suggestion:${first.proposal_id}`);
	const sibling =
		card.item_id === `suggestion:${first.proposal_id}` ? second : first;
	const reads = [{}, { kind: "vendor" }, { q: "sample" }];
	for (const query of reads) await read(sibling, query);

	const snoozed = await snooze(card);
	assert.deepEqual(
		await Promise.all(
			reads.map(async (query) => (await options(sibling, query)).status),
		),
		[404, 404, 404],
	);

	const [status] = await save(caller, "home/marks", {
		...snoozed,
		idempotency_key: randomUUID(),
		action: "unsnooze",
	});
	assert.equal(status, 200);
	await read(sibling);
});

test("snoozing a bundled draft closes the filing picker's saved search cursor", async () => {
	const pair = await filing("both");
	const draft = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
		values ('${draft}', '${pair.activity_id}', '${partner}', 'old_system',
			'Re: Willow Example Clinic', 'I will review the plans.', 'Review the Willow Example Clinic plans.');
		commit;`);
	const first = await read(pair, { kind: "vendor", q: "sample" });
	assert.equal(first.matches.length, 50);
	assert.ok(first.next);
	const cursor = { kind: "vendor", q: "sample", after: first.next };
	assert.equal((await read(pair, cursor)).matches.length, 1);
	await snooze(await homeCard(`reply_draft:${draft}`));
	assert.equal((await options(pair, cursor)).status, 404);
});
