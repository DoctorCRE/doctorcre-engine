import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { NextDealTimeline } from "../../shared/deals.ts";
import { doorTest } from "../test-door.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const { db, setup, cleanup, request, save } = doorTest();
const a = id(1);
const b = id(2);
const client = id(3);
const linkedLead = id(4);
const deal = id(5);
const empty = id(6);
const market = id(7);
const renewal = id(8);
const prospectContact = id(9);
const marketSearch = id(51);
const townSearch = id(52);
const townClient = id(53);
const marketClient = id(54);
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
		insert into role (slug, label) values
			('lead', 'Lead'), ('client', 'Client'), ('client_contact', 'Client contact') on conflict do nothing;
		insert into stage (role, slug, label) values
			('lead', 'new', 'New'), ('lead', 'opportunity', 'Opportunity') on conflict do nothing;
		insert into phase values ('research', 'Research') on conflict do nothing;
		insert into how_found values ('referral', 'Referral') on conflict do nothing;
		insert into party (id, kind, name, how_found) values
			('${client}', 'person', 'Example Client', 'referral'),
			('${linkedLead}', 'person', 'Example Client', 'referral'),
			('${prospectContact}', 'person', 'Example Prospect Contact', 'referral'),
			('${townClient}', 'person', 'Example Town Client', 'referral'),
			('${marketClient}', 'person', 'Example Market Client', 'referral');
		update party set city = 'Mobile' where id = '${townClient}';
		insert into party_role (party_id, role, stage) values
			('${client}', 'client', null), ('${client}', 'lead', 'new'), ('${linkedLead}', 'lead', 'new'),
			('${prospectContact}', 'lead', 'opportunity'), ('${townClient}', 'client', null),
			('${marketClient}', 'client', null);
		insert into client_vertical (party_id, vertical) values
			('${marketClient}', 'Dental'), ('${townClient}', 'Primary care');
		insert into client (party_id) values ('${client}') on conflict do nothing;
		update party_role set lead_client_id = '${client}' where party_id = '${linkedLead}' and role = 'lead';
		insert into market (id, name) values ('${market}', 'Example Market');
		insert into deal (id, name, owner_user_id, market_id, created_at) values
			('${deal}', 'Example Dental Search', '${a}', '${market}', '${opened}'),
			('${empty}', 'Example Empty Deal', '${a}', null, '${opened}'),
			('${marketSearch}', 'Example Market Search', '${a}', '${market}', '${opened}'),
			('${townSearch}', 'Example Town Search', '${a}', null, '${opened}');
		insert into deal_party (deal_id, party_id, role) values
			('${deal}', '${client}', 'client'), ('${marketSearch}', '${marketClient}', 'client'),
			('${townSearch}', '${townClient}', 'client');
		insert into space_need (deal_id, name, space_type) values ('${deal}', 'Example Suite', 'Dental');

		insert into activity (id, kind, happened_at, summary) values
			('${id(10)}', 'email', '${earlier}', 'Example email capture'),
			('${id(11)}', 'email', '${earlier}', 'Example private email capture'),
			('${id(12)}', 'call', '${earlier}', 'Example introductory call'),
			('${id(13)}', 'call', '${earlier}', 'Example call filed directly'),
			('${id(14)}', 'note', '${earlier}', 'Example shared lead note'),
			('${id(15)}', 'call', '${opened}', 'Example later client call'),
			('${id(17)}', 'meeting', '${earlier}', 'Example first meeting'),
			('${id(18)}', 'email', '${earlier}', 'Example email filed directly'),
			('${id(27)}', 'call', '${earlier}', 'Example prospect call');
		insert into email (activity_id, message_id, sender, subject, body) values
			('${id(10)}', '<first@example.test>', 'private-intro@example.test', 'Example introduction', 'Example email text'),
			('${id(11)}', '<second@example.test>', 'sender@example.test', 'Example private subject', 'Example private email text'),
			('${id(18)}', '<filed@example.test>', 'sender@example.test', 'Example deal subject', 'Example deal body');
		insert into email_mailbox (activity_id, user_id) values
			('${id(10)}', '${a}'), ('${id(11)}', '${b}'), ('${id(18)}', '${a}');
		insert into activity_about (activity_id, party_id)
		select id, '${client}' from activity where id in ('${id(10)}', '${id(13)}', '${id(15)}', '${id(18)}');
		insert into activity_about (activity_id, party_id)
		select id, '${linkedLead}' from activity where id in ('${id(10)}', '${id(11)}', '${id(12)}', '${id(14)}', '${id(17)}');
		insert into activity_about (activity_id, deal_id) values ('${id(13)}', '${deal}'), ('${id(18)}', '${deal}');
		insert into activity_about (activity_id, party_id) values ('${id(27)}', '${prospectContact}');

		insert into document_kind values ('other', 'Other') on conflict do nothing;
		insert into document (id, name, r2_key, r2_bucket, content_type, bytes, sha256, created_at)
		select f.id, f.name, 'example/' || f.id, 'deal_documents', 'application/pdf', 100, repeat(f.digit, 64), '${earlier}'
		from (values
			('${id(20)}'::uuid, 'Example party file.pdf', 'a'),
			('${id(21)}'::uuid, 'Example email file.pdf', 'b'),
			('${id(22)}'::uuid, 'Example private file.pdf', 'c'),
			('${id(23)}'::uuid, 'Example duplicate party file.pdf', 'd'),
			('${id(25)}'::uuid, 'Example directly filed lead file.pdf', 'e'),
			('${id(26)}'::uuid, 'Example duplicate lead file.pdf', 'd')
		) f(id, name, digit);
		insert into document (id, deal_id, kind, name, r2_key, r2_bucket, content_type, bytes, sha256)
		values ('${id(24)}', '${deal}', 'other', 'Example deal file.pdf', 'example/deal', 'deal_documents',
			'application/pdf', 100, repeat('d', 64));
		insert into party_document (party_id, document_id) values
			('${linkedLead}', '${id(20)}'), ('${client}', '${id(20)}'),
			('${client}', '${id(23)}'), ('${linkedLead}', '${id(24)}');
		insert into email_document (email_activity_id, document_id) values
			('${id(10)}', '${id(21)}'), ('${id(11)}', '${id(22)}');
		insert into lead_document (document_id, lead_id, kind) values
			('${id(25)}', '${linkedLead}', 'other'), ('${id(26)}', '${client}', 'other');

		insert into lead_radar_source (id, name, adapter, cadence)
		values ('example', 'Example registry', 'example', 'weekly');
		insert into candidate (id, source, source_key, source_row, name, qualification, status, promoted_party_id)
		values ('${id(30)}', 'example', 'same', '{}', 'Example Candidate', 'Example qualification', 'promoted', '${client}'),
			('${id(31)}', 'example', 'linked', '{}', 'Example Linked Candidate', 'Example qualification', 'promoted', '${linkedLead}'),
			('${id(36)}', 'example', 'contact', '{}', 'Example Prospect Contact', 'Example qualification', 'promoted', '${prospectContact}');
		insert into candidate_signal (id, candidate_id, source_id, signal_kind, signal_date, summary, source_url) values
			('${id(32)}', '${id(30)}', 'example', 'startup', '${earlier}', 'Example license issued', 'https://registry.example.test/license'),
			('${id(33)}', '${id(31)}', 'example', 'expansion', null, 'Example expansion research', 'javascript:alert(1)'),
			('${id(34)}', '${id(31)}', 'example', 'expansion', '${opened}', 'Example later research', null),
			('${id(37)}', '${id(36)}', 'example', 'expansion', '${earlier}', 'Example prospect research', null);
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
			values (gen_random_uuid(), 'example', '${earlier}', '${earlier}', repeat('a', 64), 9) returning id
		)
		insert into territory_radar_item (id, fingerprint, story_key, source_id, first_run_id, last_run_id,
			external_id, corridor, market_id, jurisdiction, category, stage, signal_tier, confidence, relevance,
			title, summary, source_url, source_name, published_at, detected_at, updated_at)
		select signal.id, repeat(signal.fingerprint, 64), repeat(signal.story, 64), 'civicclerk-escambiacofl',
			run.id, run.id, signal.fingerprint,
			case when signal.id = '${id(48)}' then 'mobile' else 'pensacola' end,
			case when signal.id <> '${id(48)}' then '${market}'::uuid end, 'Example County', 'medical',
			signal.stage, 1, 'official', 80, signal.title,
			case when signal.id = '${id(48)}' then 'Medical clinic site plan' else 'Dental clinic site plan' end,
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
			('${id(47)}'::uuid, '9', 'b', 'approved', 'Example dismissed clinic approved', '2025-01-03'::timestamptz),
			('${id(48)}'::uuid, '7', '7', 'permitted', 'Example town clinic permitted', '2025-01-04'::timestamptz)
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

async function page(partner: string, target = deal): Promise<NextDealTimeline> {
	const response = await request({ user: partner }, `deals/${target}`, {}, {});
	assert.equal(response.status, 200);
	return response.json();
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
			id: id(25),
			name: "Example directly filed lead file.pdf",
			href: `/api/engine/documents/${id(25)}`,
		},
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
	const [owner, other] = await Promise.all([
		page("example_a"),
		page("example_b"),
	]);
	const first = JSON.stringify(owner);
	const second = JSON.stringify(other);
	assert.doesNotMatch(first, /private (?:email|subject|file|lead note)/i);
	assert.match(second, /Example private subject/);
	assert.match(second, /Example private file/);
	assert.match(second, /Example private lead note/);
	assert.doesNotMatch(
		second,
		/Example email text|Example introduction|Example email file\.pdf|private-intro@example\.test/,
	);
	assert.ok(
		owner.correspondence.some(({ activity_id }) => activity_id === id(10)),
	);
	assert.ok(
		owner.before_deal?.activities.some(
			({ id: activity }) => activity === id(10),
		),
	);
	assert.match(second, /Example shared lead note/);
	assert.match(second, /Example shared email text/);
	assert.equal(
		(await request({ user: "example_b" }, `deals/${deal}/emails/${id(10)}`, {}))
			.status,
		404,
	);
});

test("converting a prospect to a company's client contact retains the person's history", async () => {
	const [status, result] = await save({ user: "example_a" }, "deals", {
		idempotency_key: randomUUID(),
		name: "Example Prospect Deal",
		owner: "example_a",
		phase: "research",
		prospect_id: prospectContact,
		client: {
			name: "Example Clinic Company",
			kind: "company",
			how_found: "referral",
		},
	});
	assert.equal(status, 201, JSON.stringify(result));
	assert.ok(typeof result.deal_id === "string");
	const converted = await page("example_b", result.deal_id);
	assert.deepEqual(
		converted.before_deal?.activities.map(({ summary }) => summary),
		["Example prospect call"],
	);
	assert.deepEqual(
		converted.before_deal?.research.map(({ summary }) => summary),
		["Example prospect research"],
	);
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

test("a deal with no earlier history or Radar matches omits both fields", async () => {
	const response = await page("example_a", empty);
	assert.deepEqual(response.correspondence, []);
	assert.equal(Object.hasOwn(response, "before_deal"), false);
	assert.equal(Object.hasOwn(response, "radar_matches"), false);
});

test("deal detail shows Radar stories using a client vertical and the deal market or client city", async () => {
	assert.deepEqual(
		(await page("example_a", marketSearch)).radar_matches?.map(({ id }) => id),
		[id(40)],
	);
	assert.deepEqual(
		(await page("example_a", townSearch)).radar_matches?.map(({ id }) => id),
		[id(48)],
	);
});
