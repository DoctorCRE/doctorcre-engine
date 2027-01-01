import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, type TestContext, test } from "node:test";
import type { NextDealTimeline } from "../../shared/deals.ts";
import type { LeadCallList } from "../../shared/leads.ts";
import { isRecordInsight } from "../../shared/record-insight.ts";
import { recordInquiry } from "../marketing/inquiries/record.ts";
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
			('lead', 'new', 'New'), ('lead', 'opportunity', 'Opportunity'), ('lead', 'archived', 'Archived') on conflict do nothing;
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

const lead = id(60);
const neighbor = id(61);
const staff = id(62);
const audit = id(63);
const benchmark = id(64);
const post = id(65);
const organic = id(66);
const ad = id(67);
const registry = id(68);
const secondDeal = id(69);
const filing = id(70);
const filingUrl = "https://permits.example.test/dental";
const filingDate = "2026-12-27T15:00:00.000Z";
type Database = typeof db;

async function convertedDeal(t: TestContext) {
	t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-28T18:00Z") });
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	const { db, writerUrl } = door;
	await db.query(`
		set engine.job = 'old_system';
		insert into party(id,kind,name) values
			('${a}','person','Example Partner A'),('${b}','person','Example Partner B'),('${staff}','person','Example Staff');
		insert into app_user(id,slug,is_account_partner) values
			('${a}','joe',true),('${b}','dell',true),('${staff}','staff',false);
		insert into how_found values ('referral','Referral');
		insert into phase values ('research','Research'),('closed','Closed');
		insert into deal_kind values ('lease','Lease');
		insert into role(slug,label) values ('lead','Lead'),('client','Client'),('client_contact','Client contact'),('vendor','Vendor');
		insert into stage(role,slug,label) values ('lead','opportunity','Opportunity'),('lead','new','New'),('lead','archived','Archived');
		insert into market(id,name) values ('${market}','Example Inlet');
		insert into party(id,kind,name,how_found) values
			('${lead}','person','Example Lead','referral'),('${neighbor}','person','Example Neighbor','referral');
		insert into party_role(party_id,role,stage,owner_user_id) values
			('${lead}','lead','opportunity','${a}'),('${neighbor}','lead','opportunity','${a}');
		insert into party_email(party_id,address,label,is_primary) values
			('${lead}','lead@example.test','work',true),('${neighbor}','neighbor@example.test','work',true);
		insert into party_phone(party_id,number,label,is_primary) values
			('${lead}','+12025550141','work',true),('${neighbor}','+12025550142','work',true);
		insert into candidate_email_check(email,status,provider,checked_at) values
			('lead@example.test','verified','fixture','2026-12-20');
		set engine.job = '';
		set engine.user_id = '${a}';
		insert into lead_radar_source(id,name,adapter,cadence) values ('fixture','Example registry','fixture','manual');
		insert into candidate(source,source_key,source_row,name,qualification,status,promoted_party_id)
			select 'fixture',id::text,'{"street_address":"1 Example Plaza"}',name,'Matched','promoted',id
			from party where id in ('${lead}','${neighbor}');
		insert into social_account(id,platform,owner_party_id,handle) values ('${a}','facebook','${a}','example');
		insert into post(id,social_account_id,platform,format,scheduled_at,status,published_at,platform_post_id) values
			('${post}','${a}','facebook','text','2026-12-15','published','2026-12-15T15:00Z','101'),
			('${organic}','${a}','facebook','text','2026-12-16','published','2026-12-16T15:00Z','102');
		insert into ad(id,created_by_user_id,post_id,name) values ('${ad}','${a}','${post}','Example audit');
		insert into tracked_link(code,post_id,destination,offer,ad_id) values
			('audit01','${post}','https://go.example.test/inquire/audit01','lease_timeline_audit','${ad}'),
			('sites01','${organic}','https://go.example.test/inquire/sites01','site_benchmark',null);
		insert into measurement(post_id,platform,metric,taken_at,source,value)
			values ('${post}','facebook','reactions','2026-12-22T15:00Z','fixture',12);
		alter table marketing_inquiry alter column received_at set default '2026-12-23T15:00Z'`);
	const input = { name: "Example Lead", email: "lead@example.test" };
	const paid = {
		submission_id: audit,
		code: "audit01",
		input: { ...input, phone: "+12025550141" },
	};
	assert.equal(await recordInquiry(writerUrl, paid, null), "recorded");
	assert.equal(await recordInquiry(writerUrl, paid, null), "replayed");
	await db.query(
		"alter table marketing_inquiry alter column received_at set default '2026-12-24T15:00Z'",
	);
	assert.equal(
		await recordInquiry(
			writerUrl,
			{ submission_id: benchmark, code: "sites01", input },
			null,
		),
		"recorded",
	);
	await db.query(`insert into marketing_inquiry_seen(inquiry_id,seen_by_user_id,seen_at)
		values ('${benchmark}','${a}','2026-12-24T16:00Z')`);
	const [status, result] = await door.save({ user: "joe" }, "deals", {
		idempotency_key: randomUUID(),
		name: "Example Search",
		owner: "joe",
		phase: "research",
		prospect_id: lead,
		client: {
			name: "Example Practice",
			kind: "company",
			how_found: "referral",
		},
	});
	assert.equal(status, 201, JSON.stringify(result));
	const target = result.deal_id;
	assert.ok(typeof target === "string");
	await db.query(`
		update deal set created_at='2026-12-26T15:00Z',kind='lease',market_id='${market}', needs_attention=true where id='${target}';
		insert into deal_origin(deal_id,kind,client_party_id)
			select deal_id,'direct',party_id from deal_party where deal_id='${target}' and role='client';
		insert into critical_date(deal_id,kind,due_on,source) values ('${target}','option_notice','2027-01-02','Example lease');
		insert into activity(id,kind,happened_at,summary) values ('${id(72)}','call','2026-12-26T16:00Z','Example update');
		insert into activity_about(activity_id,deal_id) values ('${id(72)}','${target}');
		insert into space_need(deal_id,name,space_type) values ('${target}','Example suite','Dental')`);
	async function read(user = "joe", targetId = target, deferred = false) {
		const response = await door.request(
			{ user },
			`deals/${targetId}${deferred ? "?defer_sections=true" : ""}`,
			{},
		);
		assert.equal(response.status, 200, await response.clone().text());
		const host: NextDealTimeline & {
			plan: { contract_review?: unknown; sections_on_open?: string[] };
		} = await response.json();
		assert.equal(host.id, targetId);
		if (host.insight !== undefined) {
			assert.ok(isRecordInsight(host.insight));
			assert.ok(!("opener_prompt" in host.insight));
		}
		return host;
	}
	return { ...door, target, read };
}

async function effects(db: Database) {
	return (
		await db.query(`select
		(select jsonb_agg(d order by id) from deal d) deals,
		(select jsonb_agg(a order by id) from activity a) activity,
		(select jsonb_agg(c order by id) from critical_date c) deadlines,
		(select jsonb_agg(o order by deal_id) from deal_origin o) origins,
		(select jsonb_agg(s order by deal_id,party_id,role) from deal_party s) seats,
		(select jsonb_agg(s order by inquiry_id) from marketing_inquiry_seen s) seen,
		(select count(*) from marketing_inquiry_response) responses,
		(select count(*) from change) changes,
		(select count(*) from next_step) tasks,
		(select count(*) from partner_push_event) notices,
		(select count(*) from doc_turn) turns,
		(select count(*) from doc_judgment_job) jobs`)
	).rows;
}

function expectAudit(host: NextDealTimeline) {
	assert.partialDeepStrictEqual(host.insight, {
		kind: "inquiry",
		source_id: audit,
		unseen: true,
		evidence: {
			offer: { slug: "lease_timeline_audit" },
			post: {
				post_id: post,
				platform: "facebook",
				distribution: "paid",
				whole_post_metrics: { reactions: 12 },
			},
		},
	});
	assert.ok(host.insight);
	assert.equal(
		Date.parse(host.insight.event_date),
		Date.parse("2026-12-23T15:00Z"),
	);
	assert.equal(JSON.stringify(host).split(audit).length, 2);
}

async function addResearch(db: Database) {
	await db.query(`insert into candidate_signal(id,candidate_id,source_id,signal_kind,signal_date,summary,source_url)
		select s.id,c.id,'fixture',s.kind,s.day,'Example entry','https://registry.example.test/' || s.id
		from candidate c cross join (values
			('${id(73)}'::uuid,'startup',date '2026-12-25'),
			('${id(74)}','expansion','2026-12-26'),
			('${registry}','pecos_observation','2026-12-27')
		) s(id,kind,day) where c.promoted_party_id='${lead}'`);
}

for (const deferred of [false, true]) {
	test(`S07 the assigned request follows the converted contact once (${deferred ? "deferred" : "full"})`, async (t) => {
		const { db, read, request, target } = await convertedDeal(t);
		await addResearch(db);
		const before = await effects(db);
		const first = await read("joe", target, deferred);
		const other = await read("dell", target, deferred);
		const again = await read("joe", target, deferred);
		const response = await request({ user: "joe" }, "leads/call-list", {});
		assert.equal(response.status, 200);
		const calls: LeadCallList = await response.json();
		assert.ok(!calls.items.some((row) => row.lead_id === lead));
		assert.deepEqual(await effects(db), before);
		assert.deepEqual(again, first);
		assert.equal("contract_review" in first.plan, !deferred);
		if (deferred)
			assert.ok(first.plan.sections_on_open?.includes("contract_review"));
		assert.ok(!JSON.stringify(other).includes(audit));
		assert.ok(
			first.participants.some(
				(row) => row.party_id === lead && row.role === "client_contact",
			),
		);
		expectAudit(first);
	});
}

test("S07 handling both requests reveals later research without moving the opening boundary", async (t) => {
	const { db, read } = await convertedDeal(t);
	await addResearch(db);
	await db.query(`insert into marketing_inquiry_response(inquiry_id,revision,responder_id,action,recorded_at)
		select i.id,r.n,'${a}',r.action,'2026-12-28T16:00Z'::timestamptz + r.n * interval '1 minute'
		from marketing_inquiry i cross join (values(1,'claim'),(2,'email')) r(n,action)`);
	const before = await effects(db);
	const host = await read();
	assert.deepEqual(await effects(db), before);
	assert.deepEqual(
		host.before_deal?.research.map((row) => row.id),
		[id(73)],
	);
	assert.partialDeepStrictEqual(host.insight, {
		kind: "public_research",
		source_id: registry,
		event_date: "2026-12-27",
		evidence: {
			registry_source_id: "fixture",
			source_url: `https://registry.example.test/${registry}`,
		},
	});
});

async function dentalStory(db: Database) {
	await db.query(`with run as (
		insert into territory_radar_run(run_key,collector_version,started_at,finished_at,request_hash,items_received)
		values (gen_random_uuid(),'example','2026-12-27T16:00Z','2026-12-27T17:00Z',repeat('a',64),2) returning id
	)
	insert into territory_radar_item(id,fingerprint,story_key,source_id,first_run_id,last_run_id,
		external_id,corridor,market_id,jurisdiction,category,stage,signal_tier,confidence,relevance,
		title,summary,source_url,source_name,published_at,detected_at,updated_at)
	select s.id,repeat(s.key,64),repeat('a',64),'civicclerk-escambiacofl',run.id,run.id,
		s.key,'pensacola','${market}','Example Inlet',s.category,'filed',2,'official',70,
		s.title,s.summary,s.url,'Example permits',s.at,s.at+interval '1 hour',s.at+interval '1 hour'
	from run cross join (values
		('${id(71)}'::uuid,'b','other','Example commercial site plan filed','Parcel application',
			'https://permits.example.test/parcel','2026-12-19T15:00Z'::timestamptz),
		('${filing}','c','medical','Example dental permit filed','Permitted use: Dental.','${filingUrl}','${filingDate}')
	) s(id,key,category,title,summary,url,at)`);
}

function expectFiling(host: NextDealTimeline) {
	assert.partialDeepStrictEqual(host.insight, {
		kind: "local_context",
		source_id: filing,
		headline: "Local context · Medical project nearby, filed",
		link_reason: "Same market, medical",
		date_basis: "published",
		evidence: {
			radar_item_id: filing,
			radar_stage: "filed",
			source_url: filingUrl,
		},
	});
	assert.ok(host.insight);
	assert.equal(Date.parse(host.insight.event_date), Date.parse(filingDate));
}

test("S07 Radar and local context cite only the dental filing and never its tracking redirect", async (t) => {
	const { db, read } = await convertedDeal(t);
	await dentalStory(db);
	const valid = await read("dell");
	await db.query(
		`update territory_radar_item set source_url='https://permits.example.test/go/dental' where id='${filing}'`,
	);
	const unsafe = await read("dell");
	assert.deepEqual(
		valid.radar_matches?.map(({ id, stage, date, source_url }) => ({
			id,
			stage,
			date,
			source_url,
		})),
		[{ id: filing, stage: "filed", date: filingDate, source_url: filingUrl }],
	);
	assert.ok(valid.radar_matches?.[0]);
	assert.equal(
		new URL(
			valid.radar_matches[0].href,
			"https://example.test",
		).searchParams.get("item"),
		filing,
	);
	expectFiling(valid);
	assert.equal(unsafe.insight, undefined);
	assert.doesNotMatch(JSON.stringify(unsafe.radar_matches ?? []), /\/go\//);
});

async function setDealState(
	db: Database,
	target: string,
	state: "parked" | "closed",
) {
	if (state === "parked") {
		await db.query(
			"update deal set parking_reason='client_paused' where id=$1",
			[target],
		);
	} else {
		await db.query(
			`insert into deal_phase_change(deal_id,happened_at,phase)
			values ($1, greatest(now(), '2026-12-27T18:00Z'), 'closed')`,
			[target],
		);
	}
}

for (const other of ["none", "open", "parked", "vendor", "closed"] as const) {
	test(`S08 two seats count once with ${other === "none" ? "no other deal" : `a second ${other} deal`}`, async (t) => {
		const { db, read, target } = await convertedDeal(t);
		await db.query(
			`insert into party_role(party_id,role) values ('${lead}','client'),('${neighbor}','client');
			update deal_party set party_id='${lead}' where deal_id='${target}' and role='client';
			update deal_origin set client_party_id='${lead}' where deal_id='${target}'`,
		);
		await dentalStory(db);
		if (other !== "none") {
			await db.query(`insert into deal(id,name,owner_user_id,market_id)
				values ('${secondDeal}','Example other search','${b}','${market}');
				insert into deal_party(deal_id,party_id,role) values
					('${secondDeal}','${neighbor}','client'),('${secondDeal}','${lead}','${other === "vendor" ? "vendor" : "client_contact"}');
				insert into space_need(deal_id,name,space_type) values ('${secondDeal}','Example second suite','Dental')`);
			if (other === "parked" || other === "closed")
				await setDealState(db, secondDeal, other);
			const second = await read("joe", secondDeal);
			if (other === "open" || other === "vendor") expectFiling(second);
			else assert.equal(second.insight, undefined);
		}
		const first = await read();
		if (other === "open" || other === "parked") expectFiling(first);
		else expectAudit(first);
	});
}

for (const state of ["parked", "closed"] as const) {
	test(`S08 a ${state} deal loses both personal and local context`, async (t) => {
		const { db, read, target } = await convertedDeal(t);
		await dentalStory(db);
		const personal = await read();
		const local = await read("dell");
		await setDealState(db, target, state);
		for (const user of ["joe", "dell"])
			assert.equal((await read(user)).insight, undefined);
		expectAudit(personal);
		expectFiling(local);
	});
}

test("S08 merging a contact moves its request and deal seat to the surviving party only", async (t) => {
	const { db, read } = await convertedDeal(t);
	const survivor = id(75);
	await db.query(`insert into party(id,kind,name) values ('${survivor}','person','Example Survivor');
		select merge_party('${lead}','${survivor}')`);
	const host = await read();
	assert.ok(!JSON.stringify(host.insight ?? {}).includes(lead));
	assert.deepEqual(
		host.participants
			.filter((p) => p.role === "client_contact")
			.map((p) => p.party_id),
		[survivor],
	);
	assert.deepEqual(
		(await db.query("select distinct party_id from marketing_inquiry")).rows,
		[{ party_id: survivor }],
	);
	expectAudit(host);
});

for (const stop of ["firm hold", "refused phone"] as const) {
	test(`S10 a ${stop} removes personal evidence on refresh`, async (t) => {
		const { db, read, target } = await convertedDeal(t);
		await addResearch(db);
		const before = await read();
		if (stop === "firm hold") {
			await db.query(`insert into party_company(person_id,company_id)
				select '${lead}',party_id from deal_party where deal_id='${target}' and role='client';
				insert into do_not_contact(party_id,reason)
				select party_id,'Example hold' from deal_party where deal_id='${target}' and role='client'`);
		} else {
			await db.query(`insert into marketing_inquiry(id,link_code,post_id,offer,name,phone,outcome,received_at)
				values ('${id(76)}','sites01','${organic}','site_benchmark','Example refusal','+12025550141','needs_review','2026-12-20');
				insert into marketing_inquiry_response(inquiry_id,revision,responder_id,action,recorded_at)
				values ('${id(76)}',1,'${a}','claim','2026-12-21'),('${id(76)}',2,'${a}','opt_out','2026-12-22')`);
		}
		assert.equal((await read()).insight, undefined);
		expectAudit(before);
	});
}

test("S10 signed-out and staff reads disclose no request or evidence", async (t) => {
	const { request, target, read } = await convertedDeal(t);
	for (const user of ["joe", "staff"]) {
		const response = await request(
			{ user },
			`deals/${target}`,
			user === "joe" ? { headers: { Cookie: "" } } : {},
		);
		if (user === "joe") assert.equal(response.status, 401);
		else assert.ok([200, 401, 403, 404].includes(response.status));
		const body = await response.text();
		assert.doesNotMatch(body, /"insight"|Lease timeline audit/);
		assert.ok(!body.includes(audit));
	}
	expectAudit(await read());
});

test("S10 a dismissal hides the entire story only for its viewer", async (t) => {
	const { db, read } = await convertedDeal(t);
	await dentalStory(db);
	await db.query(
		`insert into do_not_contact(party_id,reason) values ('${lead}','Example hold')`,
	);
	const first = await read();
	await db.query(`insert into territory_radar_partner_state(user_id,item_id,state,updated_at)
		values ('${a}','${id(71)}','dismissed','2026-12-28T16:00Z')`);
	const before = await effects(db);
	for (const user of ["joe", "dell", "joe"]) {
		const host = await read(user);
		if (user === "joe") {
			assert.equal(host.insight, undefined);
			assert.equal(host.radar_matches, undefined);
		} else expectFiling(host);
	}
	assert.deepEqual(await effects(db), before);
	expectFiling(first);
});

test("S10 losing the seven-day query omits insight without changing the deal or writing", async (t) => {
	const { db, read } = await convertedDeal(t);
	const snapshot = await effects(db);
	const { insight, ...original } = await read();
	await db.query(
		"revoke execute on function post_day_7(timestamptz) from public,engine_reader",
	);
	assert.deepEqual(await read(), original);
	assert.deepEqual(await effects(db), snapshot);
	assert.equal(insight?.source_id, audit);
});

for (const deferred of [false, true]) {
	test(`S10 revoking marketing_attribution omits insight without failing Overview (${deferred ? "deferred" : "full"})`, async (t) => {
		const { db, read, target } = await convertedDeal(t);
		const snapshot = await effects(db);
		const { insight, ...original } = await read("joe", target, deferred);
		await db.query(
			"revoke select on table marketing_attribution from public,engine_reader",
		);
		const degraded = await read("joe", target, deferred);
		assert.equal(degraded.insight, undefined);
		assert.deepEqual(degraded, original);
		assert.deepEqual(await effects(db), snapshot);
		assert.equal(insight?.source_id, audit);
	});
}

test("S07 pre-opening practice_location_added exposes radar_item_id on earlier research when space use differs", async (t) => {
	const { db, read, target } = await convertedDeal(t);
	const practiceItem = id(77);
	const practiceSignal = id(78);
	const practiceUrl = "https://permits.example.test/practice-location";
	const practiceFingerprint = "9".repeat(64);
	await db.query(`
		insert into marketing_inquiry_response(inquiry_id,revision,responder_id,action,recorded_at)
		select i.id,r.n,'${a}',r.action,'2026-12-28T16:00Z'::timestamptz + r.n * interval '1 minute'
		from marketing_inquiry i cross join (values(1,'claim'),(2,'email')) r(n,action);
		update space_need set space_type = 'Veterinary' where deal_id = '${target}';
		with run as (
			insert into territory_radar_run(run_key,collector_version,started_at,finished_at,request_hash,items_received)
			values (gen_random_uuid(),'example','2026-12-25T16:00Z','2026-12-25T17:00Z',repeat('d',64),1) returning id
		)
		insert into territory_radar_item(id,fingerprint,story_key,source_id,first_run_id,last_run_id,
			external_id,corridor,market_id,jurisdiction,category,stage,signal_tier,confidence,relevance,
			title,summary,source_url,source_name,published_at,detected_at,updated_at)
		select '${practiceItem}','${practiceFingerprint}',repeat('e',64),'civicclerk-escambiacofl',run.id,run.id,
			'practice-1','pensacola','${market}','Example Inlet','medical','filed',1,'official',85,
			'Example Lead dental clinic filed','Permitted use: Dental.','${practiceUrl}','Example permits',
			'2026-12-25T15:00Z','2026-12-25T16:00Z','2026-12-25T16:00Z'
		from run;
		insert into candidate_signal(id,candidate_id,source_id,signal_kind,signal_date,summary,source_url,payload)
		select '${practiceSignal}',c.id,'fixture','practice_location_added',date '2026-12-25',
			'Example Lead dental clinic filed','${practiceUrl}',
			jsonb_build_object('radar_item_id','${practiceItem}','fingerprint','${practiceFingerprint}')
		from candidate c where c.promoted_party_id='${lead}'`);
	const host = await read();
	assert.equal(host.radar_matches, undefined);
	assert.partialDeepStrictEqual(host.insight, {
		kind: "public_research",
		headline: "Possible practice match",
		source_id: practiceItem,
		evidence: {
			radar_item_id: practiceItem,
			source_url: practiceUrl,
		},
	});
	const row = host.before_deal?.research.find(
		(entry) => entry.id === practiceSignal,
	);
	assert.ok(row);
	assert.equal(row.source_url, practiceUrl);
	assert.equal(row.radar_item_id, practiceItem);
});
