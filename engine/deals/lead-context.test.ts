import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { nextPartnerRead } from "../next-connection.ts";
import { copyTest } from "../test-copy.ts";
import { readNextDealPage } from "./next-detail.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const { db, setup, cleanup, connectionString } = copyTest();
const a = id(1);
const b = id(2);
const client = id(3);
const linkedLead = id(4);
const deal = id(5);
const empty = id(6);
const market = id(7);
const renewal = id(8);
const earlier = "2025-01-01";
const opened = "2025-02-01";

before(async () => {
	await setup();
	await db.query(`
		begin;
		set local engine.user_id = '${a}';
		insert into party (id, kind, name) values
			('${a}', 'person', 'Example Partner A'), ('${b}', 'person', 'Example Partner B');
		insert into app_user (id, slug, is_account_partner)
		values ('${a}', 'example_a', true), ('${b}', 'example_b', true);
		insert into role (slug, label) values ('lead', 'Lead'), ('client', 'Client') on conflict do nothing;
		insert into stage (role, slug, label) values ('lead', 'new', 'New') on conflict do nothing;
		insert into how_found values ('referral', 'Referral') on conflict do nothing;
		insert into party (id, kind, name, how_found) values
			('${client}', 'person', 'Example Client', 'referral'),
			('${linkedLead}', 'person', 'Example Client', 'referral');
		insert into party_role (party_id, role, stage) values
			('${client}', 'client', null), ('${client}', 'lead', 'new'), ('${linkedLead}', 'lead', 'new');
		insert into client (party_id) values ('${client}') on conflict do nothing;
		update party_role set lead_client_id = '${client}' where party_id = '${linkedLead}' and role = 'lead';
		insert into market (id, name) values ('${market}', 'Example Market');
		insert into deal (id, name, owner_user_id, market_id, created_at) values
			('${deal}', 'Example Dental Search', '${a}', '${market}', '${opened}'),
			('${empty}', 'Example Empty Deal', '${a}', null, '${opened}');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${client}', 'client');
		insert into space_need (deal_id, name, space_type) values ('${deal}', 'Example Suite', 'Dental');

		insert into activity (id, kind, happened_at, summary) values
			('${id(10)}', 'email', '${earlier}', 'Example email capture'),
			('${id(11)}', 'email', '${earlier}', 'Example private email capture'),
			('${id(12)}', 'call', '${earlier}', 'Example introductory call'),
			('${id(13)}', 'call', '${earlier}', 'Example call filed directly'),
			('${id(14)}', 'note', '${earlier}', 'Example shared lead note'),
			('${id(15)}', 'call', '${opened}', 'Example later client call'),
			('${id(17)}', 'meeting', '${earlier}', 'Example first meeting'),
			('${id(18)}', 'email', '${earlier}', 'Example email filed directly');
		insert into email (activity_id, message_id, sender, subject, body) values
			('${id(10)}', '<first@example.test>', 'sender@example.test', 'Example introduction', 'Example email text'),
			('${id(11)}', '<second@example.test>', 'sender@example.test', 'Example private subject', 'Example private email text'),
			('${id(18)}', '<filed@example.test>', 'sender@example.test', 'Example deal subject', 'Example deal body');
		insert into email_mailbox (activity_id, user_id) values
			('${id(10)}', '${a}'), ('${id(11)}', '${b}'), ('${id(18)}', '${a}');
		insert into activity_about (activity_id, party_id)
		select id, '${client}' from activity where id in ('${id(10)}', '${id(13)}', '${id(15)}', '${id(18)}');
		insert into activity_about (activity_id, party_id)
		select id, '${linkedLead}' from activity where id in ('${id(10)}', '${id(11)}', '${id(12)}', '${id(14)}', '${id(17)}');
		insert into activity_about (activity_id, deal_id) values ('${id(13)}', '${deal}'), ('${id(18)}', '${deal}');

		insert into document_kind values ('other', 'Other') on conflict do nothing;
		insert into document (id, name, r2_key, r2_bucket, content_type, bytes, sha256, created_at)
		select f.id, f.name, 'example/' || f.id, 'deal_documents', 'application/pdf', 100, repeat(f.digit, 64), '${earlier}'
		from (values
			('${id(20)}'::uuid, 'Example party file.pdf', 'a'),
			('${id(21)}'::uuid, 'Example email file.pdf', 'b'),
			('${id(22)}'::uuid, 'Example private file.pdf', 'c'),
			('${id(23)}'::uuid, 'Example duplicate party file.pdf', 'd')
		) f(id, name, digit);
		insert into document (id, deal_id, kind, name, r2_key, r2_bucket, content_type, bytes, sha256)
		values ('${id(24)}', '${deal}', 'other', 'Example deal file.pdf', 'example/deal', 'deal_documents',
			'application/pdf', 100, repeat('d', 64));
		insert into party_document (party_id, document_id) values
			('${linkedLead}', '${id(20)}'), ('${client}', '${id(20)}'),
			('${client}', '${id(23)}'), ('${linkedLead}', '${id(24)}');
		insert into email_document (email_activity_id, document_id) values
			('${id(10)}', '${id(21)}'), ('${id(11)}', '${id(22)}');

		insert into lead_radar_source (id, name, adapter, cadence)
		values ('example', 'Example registry', 'example', 'weekly');
		insert into candidate (id, source, source_key, source_row, name, qualification, status, promoted_party_id)
		values ('${id(30)}', 'example', 'same', '{}', 'Example Candidate', 'Example qualification', 'promoted', '${client}'),
			('${id(31)}', 'example', 'linked', '{}', 'Example Linked Candidate', 'Example qualification', 'promoted', '${linkedLead}');
		insert into candidate_signal (id, candidate_id, source_id, signal_kind, signal_date, summary, source_url) values
			('${id(32)}', '${id(30)}', 'example', 'startup', '${earlier}', 'Example license issued', 'https://registry.example.test/license'),
			('${id(33)}', '${id(31)}', 'example', 'expansion', null, 'Example expansion research', 'javascript:alert(1)'),
			('${id(34)}', '${id(31)}', 'example', 'expansion', '${opened}', 'Example later research', null);
		insert into client_research (id, party_id, kind, source, found, observed_at)
		values ('${id(35)}', '${client}', 'practice_profile', 'Example intake call', true, '${earlier}T18:00Z');
		insert into deal_kind values ('lease', 'Lease') on conflict do nothing;
		insert into deal_reason values ('renewal', 'Renewal') on conflict do nothing;
		insert into property (id, address, building_type) values ('${id(49)}', '10 Example Way', 'Dental');
		insert into lease (id, party_id, property_id) values ('${id(50)}', '${client}', '${id(49)}');
		insert into lease_version (lease_id, version, document_id, expiration_on)
		values ('${id(50)}', 1, '${id(24)}', current_date + 120);
		insert into deal (id, name, owner_user_id, market_id, kind, reason, renews_lease_id)
		values ('${renewal}', 'Example Dental Renewal', '${a}', '${market}', 'lease', 'renewal', '${id(50)}');

		set local engine.user_id = '${b}';
		set local engine.job = 'mail_capture';
		insert into activity (id, kind, happened_at, summary)
		values ('${id(16)}', 'note', '${earlier}', 'Example private lead note'),
			('${id(19)}', 'email', '${earlier}', 'Example shared email capture');
		insert into activity_about (activity_id, party_id) values
			('${id(16)}', '${linkedLead}'), ('${id(19)}', '${linkedLead}');
		insert into email (activity_id, message_id, sender, subject, body) values
			('${id(19)}', '<shared@example.test>', 'sender@example.test', 'Example shared email', 'Example shared email text');
		insert into email_mailbox (activity_id, user_id) values ('${id(19)}', '${a}'), ('${id(19)}', '${b}');

		set local engine.user_id = '';
		set local engine.job = 'territory_radar';
		with run as (
			insert into territory_radar_run (run_key, collector_version, started_at, finished_at, request_hash, items_received)
			values (gen_random_uuid(), 'example', '${earlier}', '${earlier}', repeat('a', 64), 8) returning id
		)
		insert into territory_radar_item (id, fingerprint, story_key, source_id, first_run_id, last_run_id,
			external_id, corridor, market_id, jurisdiction, category, stage, signal_tier, confidence, relevance,
			title, summary, source_url, source_name, published_at, detected_at, updated_at)
		select signal.id, repeat(signal.fingerprint, 64), repeat(signal.story, 64), 'civicclerk-escambiacofl',
			run.id, run.id, signal.fingerprint, 'pensacola', '${market}', 'Example County', 'medical',
			signal.stage, 1, 'official', 80, signal.title, 'Dental clinic site plan',
			'https://records.example.test/' || signal.fingerprint, 'Example County',
			signal.detected_at, signal.detected_at, signal.detected_at
		from run cross join (values
			('${id(40)}'::uuid, 'a', 'a', 'permitted', 'Example clinic permitted', '2025-01-03'::timestamptz),
			('${id(41)}'::uuid, 'b', 'a', 'under_construction', 'Example clinic construction', '2025-01-04'::timestamptz),
			('${id(42)}'::uuid, 'c', 'c', 'permitted', 'Example hospital football standouts', '2025-01-04'::timestamptz),
			('${id(43)}'::uuid, 'd', 'd', 'permitted', 'Example second clinic permitted', '2025-01-04'::timestamptz),
			('${id(44)}'::uuid, 'e', 'd', 'withdrawn', 'Example second clinic application withdrawn', '2025-01-05'::timestamptz),
			('${id(45)}'::uuid, 'f', 'f', 'permitted', 'Example clinic project cancelled', '2025-01-05'::timestamptz),
			('${id(46)}'::uuid, '8', 'f', 'approved', 'Example clinic previously filed', '2025-01-03'::timestamptz),
			('${id(47)}'::uuid, '9', 'b', 'approved', 'Example dismissed clinic approved', '2025-01-03'::timestamptz)
		) signal(id, fingerprint, story, stage, title, detected_at);
		set local engine.job = '';
		set local engine.user_id = '${a}';
		insert into territory_radar_partner_state (user_id, item_id, state, updated_at)
		values ('${a}', '${id(47)}', 'dismissed', '${earlier}');
		commit;
	`);
});
after(async () => {
	await db.query("rollback");
	await cleanup();
});

async function page(partner: string, target = deal) {
	const result = await nextPartnerRead(
		connectionString,
		partner,
		(tx, userId) => {
			assert.ok(userId);
			return readNextDealPage(tx, target, userId);
		},
	);
	assert.ok(!("error" in result));
	return result;
}

test("the deal carries pre-deal history from both conversion paths without duplicating deal filings", async () => {
	const { before_deal, activities, documents } = await page("example_a");
	assert.ok(before_deal);
	assert.deepEqual(
		before_deal.activities.map(({ id, kind, summary }) => [id, kind, summary]),
		[
			[id(19), "email", "Example shared email"],
			[id(17), "meeting", "Example first meeting"],
			[id(14), "note", "Example shared lead note"],
			[id(12), "call", "Example introductory call"],
			[id(10), "email", "Example introduction"],
		],
	);
	assert.equal(before_deal.activities.at(-1)?.body, "Example email text");
	assert.ok(
		activities.some(({ summary }) => summary === "Example call filed directly"),
	);
	assert.deepEqual(before_deal.documents, [
		{
			id: id(21),
			name: "Example email file.pdf",
			href: `/api/engine/documents/${id(21)}`,
		},
		{
			id: id(20),
			name: "Example party file.pdf",
			href: `/api/engine/documents/${id(20)}`,
		},
	]);
	assert.deepEqual(
		documents.map(({ id }) => id),
		[id(24)],
	);
	assert.deepEqual(
		before_deal.research.map(({ id, source_url }) => [id, source_url]),
		[
			[id(35), null],
			[id(32), "https://registry.example.test/license"],
			[id(33), null],
		],
	);
});

test("private mail, attached files and partner-scoped notes stay with their viewer", async () => {
	const first = JSON.stringify((await page("example_a")).before_deal);
	const second = JSON.stringify((await page("example_b")).before_deal);
	assert.doesNotMatch(first, /private (?:email|subject|file|lead note)/i);
	assert.match(second, /Example private subject/);
	assert.match(second, /Example private file/);
	assert.match(second, /Example private lead note/);
	assert.doesNotMatch(
		second,
		/Example email text|Example introduction|Example email file/,
	);
	assert.match(second, /Example shared lead note/);
	assert.match(second, /Example shared email text/);
});

test("the deal lists an active Radar story once, with a source link and its Radar link", async () => {
	const { radar_matches } = await page("example_a");
	assert.deepEqual(radar_matches, [
		{
			id: id(40),
			title: "Example clinic permitted",
			source_name: "Example County",
			source_url: "https://records.example.test/a",
			stage: "permitted",
			date: "2025-01-03T00:00:00.000Z",
			href: `/territory-radar?view=all&item=${id(40)}&q=Example+clinic+permitted`,
		},
	]);
	assert.deepEqual(
		(await page("example_b")).radar_matches?.map(({ id }) => id).sort(),
		[id(40), id(47)],
	);
	assert.deepEqual(
		(await page("example_a", renewal)).radar_matches,
		radar_matches,
	);
});

test("a deal with no earlier history or Radar matches returns empty collections", async () => {
	const { before_deal, radar_matches } = await page("example_a", empty);
	assert.deepEqual(before_deal, {
		activities: [],
		documents: [],
		research: [],
	});
	assert.deepEqual(radar_matches, []);
});
