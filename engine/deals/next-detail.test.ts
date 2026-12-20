import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { nextPartnerRead, nextTransaction } from "../next-connection.ts";
import { readSnapshot } from "../reader.ts";
import { copyTest, readSchema } from "../test-copy.ts";
import worker from "../test-worker.ts";
import { readDealDetail } from "./detail.ts";
import {
	rankDealProperties,
	readNextDealDetail,
	readNextDealPage,
} from "./next-detail.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const by = `'${id(1)}', '${id(1)}'`;
const auditNote =
	"unverified import — 2026-10-01 records audit; revive if active";

// A doctor's deal with a broker, a partner helping, an open and a newer done step, a call, a note and an email,
// and a clinic's deal whose client the copy holds back because its source is not mapped yet.
const OLD = `
create table public.email (id uuid primary key, mailbox_account text not null, message_id text);
alter table public.activity add column email_id uuid references public.email;
insert into public.email values ('${id(90)}', 'partner-one@example.test', '<tour@example.test>');
insert into public.actor (id, slug, kind, display_name) values
 ('${id(1)}', 'partner_one', 'human', 'Example Partner One'),
 ('${id(2)}', 'partner_two', 'human', 'Example Partner Two'),
 ('${id(3)}', 'example-automation', 'automation', 'Example Automation');
insert into public.contact_state (slug, label, contactable, sort) values ('active', 'Example active', true, 1);
insert into public.party (id, kind, name, created_by, updated_by) values
 ('${id(11)}', 'person', 'Dr. Jo Example', ${by}),
 ('${id(12)}', 'org', 'Example Unmapped Clinic', ${by}),
 ('${id(13)}', 'person', 'Example Listing Broker', ${by}),
 ('${id(14)}', 'org', 'Example Inactive Account', ${by}),
 ('${id(15)}', 'org', 'Example Engaged Account', ${by});
insert into public.client_status (slug, label) values ('engaged', 'Example engaged'), ('prospect', 'Example prospect');
insert into public.client_type (slug, label) values ('national_account', 'Example account');
insert into public.client (id, party_id, status, acquisition_source, created_by, updated_by) values
 ('${id(20)}', '${id(11)}', 'engaged', 'Example referral', ${by}),
 ('${id(21)}', '${id(12)}', 'engaged', 'Example unmapped source', ${by});
insert into public.client (id, party_id, status, acquisition_source, client_type, prospect_engagement_status, created_by, updated_by) values
 ('${id(22)}', '${id(14)}', 'prospect', 'Example referral', 'national_account', 'inactive', ${by}),
 ('${id(23)}', '${id(15)}', 'engaged', 'Example referral', 'national_account', 'active', ${by});
update public.client set roster_ref = 'C-EX-23' where id = '${id(23)}';
update public.party set ref = 'P-EX-15' where id = '${id(15)}';
insert into public.deal_type_ref (slug, label, sort) values ('lease', 'Example lease', 1), ('startup', 'Example startup', 2), ('renewal', 'Example renewal', 3);
insert into public.deal_phase (slug, label) values ('touring', 'Example touring'), ('negotiation', 'Example negotiation');
insert into public.participant_role (slug, label) values ('lead', 'Example lead'), ('support', 'Example support'),
 ('listing_side', 'Example listing side');
insert into public.deal (id, client_id, name, deal_type, phase, owner, attention, next_date, created_by, updated_by, created_at) values
 ('${id(30)}', '${id(20)}', 'Example startup office', 'startup', 'touring', 'partner_one', true, '2030-01-15', ${by}, '2025-01-01'),
 ('${id(31)}', '${id(21)}', 'Example clinic lease', 'lease', 'negotiation', 'partner_two', false, null, ${by}, '2025-01-02'),
 ('${id(32)}', '${id(20)}', 'Z Example earlier lease', 'lease', 'negotiation', 'partner_one', true, '2029-12-01', ${by}, '2025-01-03'),
 ('${id(35)}', '${id(20)}', 'Example copied renewal', 'renewal', 'negotiation', 'partner_one', false, null, ${by}, '2025-01-04'),
 ('${id(36)}', '${id(20)}', 'Example deal with a copied automatic move', 'renewal', 'negotiation', 'partner_one', false, null, ${by}, '2025-01-04'),
 ('${id(37)}', '${id(20)}', 'Example deal without a prior phase', 'lease', 'negotiation', 'partner_one', false, null, ${by}, '2025-01-03');
update public.deal set city = 'Example West' where id = '${id(32)}';
insert into public.deal_participant (deal_id, actor_id, party_id, role, from_at, set_by) values
 ('${id(30)}', '${id(1)}', null, 'lead', '2025-01-01', '${id(1)}'),
 ('${id(30)}', '${id(2)}', null, 'support', '2025-01-01', '${id(1)}'),
 ('${id(30)}', null, '${id(13)}', 'listing_side', '2025-01-01', '${id(1)}');
insert into public.event (id, subject_type, subject_id, field, old_value, new_value, occurred_at, actor_id, verb, cause) values
 ('${id(40)}', 'deal', '${id(30)}', 'phase', null, '{"phase":"touring"}', '2025-01-02', '${id(1)}', 'update-deal', 'human_stated'),
 ('${id(41)}', 'deal', '${id(31)}', 'phase', null, '{"phase":"negotiation"}', '2025-01-03', '${id(1)}', 'update-deal', 'human_stated'),
 ('${id(42)}', 'deal', '${id(30)}', 'attention', '{"attention":false}', '{"attention":true}', '2025-01-03', '${id(1)}', 'update-deal', 'human_stated'),
 ('${id(46)}', 'deal', '${id(36)}', 'phase', '{"phase":"touring"}', '{"phase":"negotiation"}', '2025-03-02T02:00Z', '${id(1)}', 'update-deal', 'automation_job'),
 ('${id(47)}', 'deal', '${id(37)}', 'phase', null, '{"phase":"negotiation"}', '2025-01-04', '${id(1)}', 'update-deal', 'automation_job');
insert into public.event (id, subject_type, subject_id, field, old_value, new_value, occurred_at, actor_id, verb, cause) values
 ('${id(48)}', 'deal', '${id(37)}', 'operating_state',
  '{"operating_state":{"state":"active","reason":null,"note":null}}',
  '{"operating_state":{"state":"parked","reason":"other","note":null}}',
  '2025-01-06', '${id(1)}', 'update-deal', 'human_stated'),
 ('${id(49)}', 'deal', '${id(37)}', 'operating_state',
  '{"operating_state":{"state":"parked","reason":"prospect_never_active","note":null}}',
  '{"operating_state":{"state":"active","reason":null,"note":null}}',
  '2025-01-07', '${id(1)}', 'update-deal', 'human_stated'),
 ('${id(53)}', 'deal', '${id(37)}', 'operating_state',
  '{"operating_state":{"state":"active","reason":null,"note":null}}',
  '{"operating_state":{"state":"parked","reason":"other","note":"${auditNote}"}}',
  '2025-01-08', '${id(1)}', 'update-deal', 'human_stated');
update public.deal set operating_state = 'parked', parking_reason = 'other',
 parking_note = '${auditNote}', parked_at = '2025-01-08', parked_by = '${id(1)}' where id = '${id(37)}';
insert into public.next_action (id, subject_type, subject_id, owner_id, description, due_on, status, created_at, created_by, updated_by) values
 ('${id(50)}', 'deal', '${id(30)}', '${id(1)}', 'Example send the survey', '2030-01-15', 'open', '2025-01-04', ${by}),
 ('${id(51)}', 'deal', '${id(30)}', '${id(2)}', 'Example book the tour', '2025-01-20', 'done', '2025-01-05', ${by}),
 ('${id(52)}', 'deal', '${id(32)}', '${id(1)}', 'Example prepare the lease', '2029-12-01', 'open', '2025-01-05', ${by});
insert into public.activity_kind (slug, label, is_contact) select s, s, true from unnest(array['call', 'email_in']) s;
insert into public.activity (id, kind, occurred_at, actor_id, summary, deal_id, email_context, email_id) values
 ('${id(60)}', 'call', '2025-02-01T15:00:00Z', '${id(1)}', 'Example call about tours', '${id(30)}', null, null),
 ('${id(61)}', 'email_in', '2025-02-02T16:00:00Z', '${id(1)}', 'Email from Dr. Jo Example: Example tour times', '${id(30)}',
  '{"sender": {"email": "doctor@example.test"}, "subject": "Example tour times", "conversation_id": "example-thread"}', '${id(90)}');
insert into public.deal_note (id, deal_id, kind, text, actor_id, created_at) values
 ('${id(70)}', '${id(30)}', 'note', 'Example note about parking', '${id(2)}', '2025-02-03T17:00:00Z');
update public.event set recorded_at = '2025-01-02T18:00:00Z' where id = '${id(40)}';
update public.event set recorded_at = '2025-01-03' where id = '${id(42)}';
insert into public.event (id, subject_type, subject_id, field, new_value, occurred_at, recorded_at, actor_id, verb, cause) values
 ('${id(43)}', 'deal', '${id(30)}', 'note', '{"note":"Example note about parking"}',
  '2025-02-03T17:00:00Z', '2025-02-03T17:00:01Z', '${id(2)}', 'add-deal-note', 'human_stated');
insert into public.event (id, subject_type, subject_id, field, old_value, new_value, occurred_at, recorded_at, actor_id, verb, cause) values
 ('${id(44)}', 'deal', '${id(35)}', 'phase', null, '{"phase":"touring"}',
  '2025-01-04T18:00:00Z', '2025-01-04T18:00:00Z', '${id(1)}', 'update-deal', 'human_stated'),
 ('${id(45)}', 'deal', '${id(35)}', 'phase', '{"phase":"touring"}', '{"phase":"negotiation"}',
  '2025-01-05T18:00:00Z', '2025-01-05T18:00:00Z', '${id(3)}', 'update-deal', 'automation_job');
`;

const COPIES: [file: string, input?: string][] = [
	["copy-parties.sql"],
	[
		"copy-leads-clients.sql",
		`create temp table copy_how_found (old_type text, source text, how_found text, primary key (old_type, source)) on commit drop;
 insert into copy_how_found values ('client', 'Example referral', 'referral');`,
	],
	["copy-deals.sql"],
	["copy-client-websites.sql"],
	["copy-activity.sql"],
	["copy-emails.sql"],
	["copy-deal-next-steps.sql"],
	["copy-change-history.sql"],
];

const { db, setup, cleanup, connectionString } = copyTest();
let dealCopyCorrections: unknown;

before(async () => {
	await setup();
	await db.query(`begin; ${OLD} commit;`);
	await db.query(`insert into ops.client_portal (slug, deal_id, client_id, password_hash, disabled_at)
		values ('example-startup', '${id(30)}', '${id(20)}', '$2a$12$${"A".repeat(53)}', null),
		       ('example-earlier-lease', '${id(32)}', '${id(20)}', '$2a$12$${"B".repeat(53)}', now())`);
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into market (id, name) values ('${id(91)}', 'Example West'), ('${id(92)}', 'Example East');
		insert into market_county (market_id, county_fips) values ('${id(91)}', '01001'), ('${id(92)}', '01001');
		commit;`);
	for (const [file, input = ""] of COPIES) {
		await db.query(
			`begin; select set_config('engine.job', 'old_system', true); ${input}`,
		);
		const results = await db.query(await readSchema(file));
		if (file === "copy-deals.sql") {
			assert.ok(Array.isArray(results));
			dealCopyCorrections = results.at(-1)?.rows;
		}
		await db.query("commit");
	}
	await db.query(`begin;
		select set_config('engine.user_id', '${id(1)}', true);
		insert into activity_about (activity_id, deal_id) values ('${id(70)}', '${id(32)}');
		insert into deal_client_website (slug, deal_id, client_party_id, password_hash)
		values ('example-former-client', '${id(32)}', '${id(14)}', '$2a$12$${"C".repeat(53)}');
		insert into next_step (id, deal_id, what, item_title, source_ref, due_on)
		values ('${id(80)}', '${id(30)}', 'Example call about the sign', 'Confirm signage', 'example-call', '2030-01-16');
		insert into critical_date (id, deal_id, kind, due_on, source)
		values ('${id(81)}', '${id(30)}', 'phase_effective_date', '2030-02-01', 'Example phase record');
		insert into property (id, name, address) values
		 ('${id(83)}', null, '100 Example Road'), ('${id(82)}', 'Example Plaza', '200 Example Road');
		insert into deal_property (deal_id, property_id) values ('${id(30)}', '${id(82)}'), ('${id(30)}', '${id(83)}');
		insert into document (id, name, r2_key, r2_bucket, content_type) values
			('${id(84)}', 'Example lease.pdf', 'example-lease', 'deal_documents', 'application/pdf');
		insert into lease (id, deal_id, party_id, property_id)
		values ('${id(85)}', '${id(30)}', '${id(11)}', '${id(83)}');
		insert into lease_version (lease_id, version, document_id, executed_on, expiration_on, created_at)
		values ('${id(85)}', 1, '${id(84)}', '2025-01-01', '2030-01-01', '2025-01-03T03:00:00Z'),
			('${id(85)}', 2, '${id(84)}', '2025-01-01', '2030-01-01', '2025-02-10T18:00:00Z');
		insert into deal_reason (slug, label) values ('renewal', 'Renewal') on conflict do nothing;
		insert into deal (id, name, kind, reason, renews_lease_id, owner_user_id)
		values ('${id(33)}', 'Example renewal', 'lease', 'renewal', '${id(85)}', '${id(2)}'),
			('${id(34)}', 'Example unpaid deal', 'lease', null, null, '${id(2)}');
		insert into critical_date (id, deal_id, kind, due_on, source)
		values ('${id(82)}', '${id(33)}', 'option_notice', '2000-01-03', 'Example option'),
			('${id(86)}', '${id(33)}', 'phase_effective_date', '2999-01-01', 'Example phase record');
		update critical_date set status = 'open' where id in ('${id(82)}', '${id(86)}');
		insert into commission_tier (user_id, from_deal, partner_user_id, closing_share)
		values ('${id(2)}', 1, '${id(1)}', 0.8);
		insert into commission (deal_id, expected, gross, fee_rate)
		values ('${id(31)}', null, 200, null), ('${id(33)}', 20, 100, 0.04), ('${id(34)}', null, 300, null);
		insert into commission_share (id, deal_id, party_id, kind, share)
		values ('${id(97)}', '${id(33)}', '${id(13)}', 'referral', 0.1);
		insert into commission_payment (id, deal_id, amount, invoiced_on, received_on)
		values ('${id(87)}', '${id(31)}', 100, '2025-02-01', '2025-02-03'),
			('${id(88)}', '${id(31)}', 100, '2025-02-02', '2025-02-03'),
			('${id(89)}', '${id(33)}', 100, '2025-02-01', '2025-02-03'),
			('${id(93)}', '${id(34)}', 100, '2025-02-01', '2025-02-03'),
			('${id(94)}', '${id(34)}', 100, '2025-02-02', null);
		insert into commission_payment (id, deal_id, amount, created_at)
		values ('${id(96)}', '${id(34)}', 100, '2020-01-01');
		insert into document_kind (slug, label) values ('other', 'Other') on conflict do nothing;
		insert into document (id, deal_id, kind, name, r2_key, r2_bucket, content_type, sha256, bytes, created_at)
		select id, '${id(34)}', 'other', name, 'example/' || id, 'deal_documents', mime, repeat('a', 64), 10, '2020-01-01'::date + n
		from (values
			('${id(2601)}'::uuid, 'Example suite.jpg', 'IMAGE/JPEG', 0),
			('${id(2602)}'::uuid, 'Example plan.png', 'image/png ; charset=binary', 1),
			('${id(2603)}'::uuid, 'Example lobby.webp', 'image/webp', 2),
			('${id(2604)}'::uuid, 'Example hall.avif', 'image/avif', 3),
			('${id(2605)}'::uuid, 'Example map.gif', 'image/gif', 4),
			('${id(2606)}'::uuid, 'Example logo.svg', 'image/svg+xml', 5),
			('${id(2607)}'::uuid, 'Example terms.pdf', 'application/pdf', 6),
			('${id(2608)}'::uuid, 'Example notes.txt', 'text/plain', 7)
		) as file(id, name, mime, n);
		insert into next_step (deal_id, what, resolution, created_at, done_at)
		values ('${id(32)}', 'Example confirm terms', 'done', '2025-02-01T03:00:00Z', '2025-02-04T18:00:00Z');
		update deal set closed_value = 1250, parking_reason = 'other', parking_note = 'Example waiting for plans'
		where id = '${id(31)}';
		update deal set owner_user_id = '${id(2)}', market_id = '${id(92)}' where id = '${id(32)}';
		update deal set parking_reason = 'client_paused' where id = '${id(32)}';
		update deal set parking_note = 'Example pause' where id = '${id(32)}';
		update deal set parking_reason = null, parking_note = null where id = '${id(32)}';
		insert into typical_length (deal_kind, todo, days) values ('lease', 'loi_submission', 14);
		insert into phase values ('closed', 'Closed') on conflict do nothing;
		insert into deal (id, name, kind, owner_user_id) values ('${id(38)}', 'Example closed purchase', 'purchase', '${id(2)}');
		insert into deal_phase_change (deal_id, phase, happened_at) values ('${id(38)}', 'closed', '2025-03-05T03:00:00Z');
		insert into commission (deal_id, expected, gross) values ('${id(38)}', null, 300);
		insert into commission_payment (id, deal_id, amount) values ('${id(95)}', '${id(38)}', 300);
		commit;`);
});
after(cleanup);

const byId = <T extends { id: string | null }>(rows: T[]) =>
	rows.toSorted((a, b) => String(a.id).localeCompare(String(b.id)));
const ROLES: Record<string, string> = { listing_side: "listing_agent" };

// What both versions of the page show in the header and timeline.
async function oldPage(deal: string) {
	const page = await readSnapshot(connectionString, (tx) =>
		readDealDetail(tx, deal),
	);
	assert.ok(!("error" in page) && "next_step" in page, "an open deal");
	return {
		header: [page.name, page.type, page.phase, page.owner],
		client: page.client_name,
		next_step: [page.next_step, page.next_date],
		steps: page.next_actions.map((s) => [
			s.description,
			s.owner,
			s.due_on,
			s.status,
		]),
		// Today's page lists the deal owner among its parties; the new page shows the owner once, in the header.
		parties: page.participants
			.filter((p) => p.role !== "lead")
			.map((p) => [ROLES[String(p.role)] ?? p.role, p.name]),
		timeline: byId([
			...page.activities.map((a) => ({ ...a, text: a.summary })),
			...page.thread.map((n) => ({ ...n, occurred_at: n.created_at })),
		]).map((a) => [a.id, a.occurred_at, a.actor, a.text]),
	};
}

async function newPage(deal: string) {
	const page = await nextPartnerRead(connectionString, "partner_one", (tx) =>
		readNextDealDetail(tx, deal),
	);
	assert.ok(!("error" in page));
	return {
		header: [page.name, page.type, page.phase, page.owner],
		client: page.client_name,
		next_step: [page.next_step, page.next_date],
		steps: page.next_actions
			.filter((s) => s.title === null)
			.map((s) => [s.description, s.owner, s.due_on, s.status]),
		parties: page.participants.map((p) => [p.role, p.name]),
		timeline: byId([
			...page.activities,
			...page.thread.map((n) => ({
				...n,
				occurred_at: n.created_at,
				summary: n.text,
			})),
		]).map((a) => [a.id, a.occurred_at, a.actor, a.summary]),
	};
}

test("the new section answers a deal page as today's tables do", async () => {
	assert.deepEqual(await newPage(id(30)), await oldPage(id(30)));
});

test("the page shows the steps, parties and timeline the copy brought", async () => {
	const page = await newPage(id(30));
	assert.deepEqual(page.client, "Dr. Jo Example");
	assert.deepEqual(page.next_step, ["Example send the survey", "2030-01-15"]);
	assert.deepEqual(page.parties, [
		["listing_agent", "Example Listing Broker"],
		["support", "Example Partner Two"],
	]);
	assert.deepEqual(
		page.timeline.map(([, , actor, text]) => [actor, text]),
		[
			["partner_one", "Example call about tours"],
			["partner_one", "Email from Dr. Jo Example: Example tour times"],
			["partner_two", "Example note about parking"],
		],
	);
});

test("a deal whose client is not copied shows no client and the rest of its page", async () => {
	const { client, ...rest } = await oldPage(id(31));
	const page = await newPage(id(31));
	assert.equal(client, "Example Unmapped Clinic");
	assert.deepEqual(page, { ...rest, client: null });
});

test("an unknown deal is not found", async () => {
	const page = await nextTransaction(connectionString, "read", (tx) =>
		readNextDealDetail(tx, id(99)),
	);
	assert.deepEqual(page, { error: "not_found" });
});

test("deal events include the copied note and phase move, with their saved time and author", async () => {
	const page = await nextTransaction(connectionString, "read", (tx) =>
		readNextDealDetail(tx, id(30)),
	);
	assert.ok(!("error" in page));
	assert.partialDeepStrictEqual(page.thread, [{ id: id(70) }]);
	assert.partialDeepStrictEqual(page.events, [
		{
			id: id(43),
			activity_id: id(70),
			recorded_at: "2025-02-03T17:00:01+00:00",
			actor: "partner_two",
			verb: "add-deal-note",
			field: "note",
			new_value: { note: "Example note about parking" },
		},
		{ id: id(42), activity_id: null, field: "attention" },
		{
			recorded_at: "2025-01-02T18:00:00+00:00",
			actor: "partner_one",
			field: "phase",
			new_value: "touring",
		},
	]);
});

test("a shared note's event appears only on its source deal", async () => {
	const other = await nextTransaction(connectionString, "read", (tx) =>
		readNextDealDetail(tx, id(32)),
	);
	assert.ok(!("error" in other));
	assert.ok(other.thread.some(({ id: noteId }) => noteId === id(70)));
	assert.deepEqual(
		other.events.filter(({ field }) => field === "note"),
		[],
	);
});

test("an equal-time automatic move shows in history and a copied phase without a move stays hidden", async () => {
	const moved = await nextTransaction(connectionString, "read", (tx) =>
		readNextDealDetail(tx, id(35)),
	);
	assert.ok(!("error" in moved));
	assert.partialDeepStrictEqual(
		moved.events.filter(({ field }) => field === "phase"),
		[
			{
				recorded_at: "2025-01-05T18:00:00+00:00",
				actor: "old_system",
				verb: "move-phase",
				new_value: "negotiation",
			},
			{ actor: "partner_one", new_value: "touring" },
		],
	);
	const seeded = await nextTransaction(connectionString, "read", (tx) =>
		readNextDealDetail(tx, id(32)),
	);
	assert.ok(!("error" in seeded));
	assert.equal(seeded.phase, "negotiation");
	assert.deepEqual(
		seeded.events.filter(({ field }) => field === "phase"),
		[],
	);
});

test("the deal read gives each phase's days and each step's set and done days in Central time", async () => {
	const read = async (deal: string) => {
		const page = await nextTransaction(connectionString, "read", (tx) =>
			readNextDealDetail(tx, deal),
		);
		assert.ok(!("error" in page));
		return page;
	};
	const moved = await read(id(35));
	assert.deepEqual(moved.phase_spans, [
		{ phase: "touring", from_on: "2025-01-04", to_on: "2025-01-05" },
		{ phase: "negotiation", from_on: "2025-01-05", to_on: null },
	]);
	const seeded = await read(id(32));
	assert.deepEqual(seeded.phase_spans, [
		{ phase: "negotiation", from_on: null, to_on: null },
	]);
	assert.partialDeepStrictEqual(seeded.next_actions, [
		{ description: "Example prepare the lease", done_on: null },
		{
			description: "Example confirm terms",
			set_on: "2025-01-31",
			done_on: "2025-02-04",
		},
	]);
});

test("the deal read lays out its plan from the typical lengths of its kind", async () => {
	const page = await nextTransaction(connectionString, "read", (tx) =>
		readNextDealDetail(tx, id(32)),
	);
	assert.ok(!("error" in page));
	assert.partialDeepStrictEqual(page.plan.rows.slice(4, 6), [
		{
			id: "loi_submission",
			state: "current",
			typical_days: 14,
			from_on: null,
			day: null,
		},
		{
			id: "loi_grid",
			state: "expected",
			typical_days: null,
			expected_to_on: null,
		},
	]);
	assert.equal(page.plan.expected_signing_on, null);
});

const get = (path: string, schema?: string, partner = "partner_one") =>
	worker.request(
		`https://app.example.test/api/engine${path}`,
		{ headers: { Cookie: "__Host-example_session=example" } },
		{
			DEALS_READ_SCHEMA: schema,
			DATABASE: { connectionString },
			TEST_SESSION: {
				fetch: async () =>
					Response.json({
						actor: { slug: partner, display: "Example Partner" },
						csrf_token: "example",
					}),
			},
		},
	);

test("the copy lists an automatic move with an unknown prior phase and keeps no receipt", async () => {
	assert.partialDeepStrictEqual(dealCopyCorrections, [
		{
			old_id: id(47),
			field: "phase",
			value: null,
			reason: "automatic_move_prior_phase_unknown",
		},
	]);
	const { rows } = await db.query(
		"select source_event_id from imported_automatic_phase_move where deal_id = $1",
		[id(37)],
	);
	assert.deepEqual(rows, []);
});

test("the board and detail carry the same imported automatic phase move", async () => {
	const board = await get("/deals?workspace=all", "next");
	const detail = await get(`/deals/${id(36)}`, "next");
	assert.equal(board.status, 200);
	assert.equal(detail.status, 200);
	const page = await detail.json();
	const boardData = await board.json();
	assert.ok(
		page &&
			typeof page === "object" &&
			"phase_change" in page &&
			"seen" in page,
	);
	assert.partialDeepStrictEqual(page, {
		phase_change: {
			event_id: id(46),
			prior_phase: "touring",
			phase: "negotiation",
			automatic: true,
			source: "copied",
			undoable: true,
			evidence_date: "2025-03-01",
		},
	});
	assert.equal(typeof page.seen, "number");
	assert.partialDeepStrictEqual(boardData, {
		deals: [{ id: id(36), phase_change: page.phase_change, seen: page.seen }],
	});
	assert.partialDeepStrictEqual(boardData, {
		deals: [{ id: id(30), phase_change: null }],
	});
});

for (const schema of [undefined, "next"]) {
	test(`signed-in board uses ${schema ?? "the old schema"}`, async () => {
		const response = await get("/deals?workspace=all", schema);
		assert.equal(response.status, 200);
		const board = await response.json();
		assert.partialDeepStrictEqual(board, {
			schema_version: "local-deals-board.v2",
			actor: "partner_one",
			deals: [
				{
					id: id(30),
					next_step: "Example send the survey",
					next_date: "2030-01-15",
					items: schema ? [{ title: "Confirm signage", status: "open" }] : [],
					open_actions: [
						{
							id: id(50),
							owner: "partner_one",
							due_on: "2030-01-15",
							item_id: `next_action:${id(50)}`,
							description: "Example send the survey",
						},
					],
					last_step: {
						summary: "Email from Dr. Jo Example: Example tour times",
						occurred_at: "2025-02-02T16:00:00+00:00",
					},
				},
			],
			...(schema
				? { closed_counts: { all: 0, by_owner: {} } }
				: { closed_deals: [], lost_deals: [] }),
			accounts: [
				{
					account_name: "Example Engaged Account",
					account_client_ref: "C-EX-23",
				},
			],
		});
		assert.ok(
			board &&
				typeof board === "object" &&
				"deals" in board &&
				Array.isArray(board.deals) &&
				"accounts" in board &&
				Array.isArray(board.accounts),
		);
		assert.equal(board.accounts.length, 1);
		assert.equal(board.deals.length, schema ? 5 : 6);
		if (schema) {
			// A reason sorts ahead of a dated step. The two step-less deals share
			// that reason; the parked deal has none.
			assert.deepEqual(
				board.deals.map((deal) => deal.id),
				[id(35), id(36), id(32), id(30), id(37)],
			);
			assert.deepEqual(
				board.deals.find((deal) => deal.id === id(32))?.last_step,
				{
					kind: "completed_action",
					summary: "Example confirm terms",
					occurred_at: "2025-02-04T18:00:00+00:00",
				},
			);
			assert.equal(
				board.deals.find((deal) => deal.id === id(30))?.open_actions.length,
				1,
			);
		}
	});

	test(`signed-in detail uses ${schema ?? "the old schema"}`, async () => {
		const response = await get(`/deals/${id(30)}`, schema);
		assert.equal(response.status, 200);
		const detail = await response.json();
		assert.partialDeepStrictEqual(detail, {
			schema_version: "deal-timeline.v1",
			deal_id: id(30),
			next_step: "Example send the survey",
			events: [{ id: id(42), verb: "update-deal", field: "attention" }],
			thread: [
				{
					id: id(70),
					kind: "note",
					text: "Example note about parking",
					actor: "partner_two",
					created_at: "2025-02-03T17:00:00+00:00",
				},
			],
			...(schema
				? {
						renews_lease_id: null,
						properties: [
							{ id: id(83), name: null, address: "100 Example Road" },
							{
								id: id(82),
								name: "Example Plaza",
								address: "200 Example Road",
							},
						],
						correspondence: [{ kind: "email", subject: "Example tour times" }],
						critical_dates: [
							{
								kind: "phase_effective_date",
								label: "Phase effective date",
								due_on: "2030-02-01",
							},
						],
						activities: [{ id: id(61) }, { id: id(60) }],
					}
				: {
						email_threads: [{ conversation_id: "example-thread" }],
						critical_dates: [],
					}),
		});
		assert.ok(
			detail &&
				typeof detail === "object" &&
				"activities" in detail &&
				Array.isArray(detail.activities),
		);
		if (schema) assert.equal("email_threads" in detail, false);
		assert.equal(detail.activities.length, 2);
		assert.equal((await get(`/deals/${id(99)}`, schema)).status, 404);
	});
}

test("a deal without linked properties returns an empty list", async () => {
	const response = await get(`/deals/${id(32)}`, "next");
	assert.equal(response.status, 200);
	assert.partialDeepStrictEqual(await response.json(), { properties: [] });
});

test("Deal Detail leaves unrecorded channels and vitals empty and states a closed deal", async () => {
	const response = await get(`/deals/${id(34)}`, "next");
	assert.equal(response.status, 200);
	assert.partialDeepStrictEqual(await response.json(), {
		client_phone: null,
		client_email: null,
		participants: [],
		vitals: {
			target_size_min_sf: null,
			target_size_max_sf: null,
			target_move_in_on: null,
			estimated_fee: null,
		},
		stand_summary: "No recent activity.",
		deal_summary: {
			headline: "Closed",
			narrative: "No recent activity.",
			waiting_on: null,
			open_issues: [],
			source: "fallback",
		},
	});
});

test("Deal Detail reads saved contacts, actual visits, targets, and current status", async (t) => {
	const fixture = copyTest();
	await fixture.setup();
	t.after(fixture.cleanup);
	const owner = id(900);
	const client = id(901);
	const contact = id(902);
	const noChannels = id(903);
	const deal = id(904);
	const otherDeal = id(905);
	const visited = id(906);
	const skipped = id(907);
	const cancelled = id(908);
	await fixture.db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into role (slug, label) values ('client', 'Client'), ('listing_agent', 'Listing agent') on conflict do nothing;
		insert into deal_kind (slug, label) values ('lease', 'Lease') on conflict do nothing;
		insert into phase (slug, label) values ('negotiation', 'Negotiating') on conflict do nothing;
		insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
		insert into party (id, kind, name, how_found) values
			('${owner}', 'person', 'Example Partner', null), ('${client}', 'person', 'Example Client', 'referral'),
			('${contact}', 'person', 'Example Contact', null), ('${noChannels}', 'person', 'Example Other Contact', null);
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'partner_one', true);
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into deal (id, name, kind, owner_user_id) values
			('${deal}', 'Example Search', 'lease', '${owner}'), ('${otherDeal}', 'Example Other Search', 'lease', '${owner}');
		insert into deal_party (deal_id, party_id, role) values
			('${deal}', '${client}', 'client'), ('${deal}', '${contact}', 'listing_agent'), ('${deal}', '${noChannels}', 'listing_agent');
		insert into party_phone (party_id, number, label, is_primary, created_at) values
			('${contact}', '+12025550101', 'work', true, '2025-01-01'), ('${contact}', '+12025550102', 'mobile', false, '2025-01-02');
		insert into party_email (id, party_id, address, label, created_at) values
			('${id(910)}', '${contact}', 'older@example.test', 'work', '2025-01-01'),
			('${id(911)}', '${contact}', 'alternate@example.test', 'personal', '2025-01-02'),
			('${id(912)}', '${contact}', 'current@example.test', 'work', '2025-01-02'),
			('${id(913)}', '${client}', 'client@example.test', 'work', '2025-01-02');
		insert into property (id, address) values
			('${visited}', '100 Example Way'), ('${skipped}', '200 Example Way'), ('${cancelled}', '300 Example Way');
		insert into deal_property (deal_id, property_id) values ('${deal}', '${visited}'), ('${deal}', '${skipped}'), ('${deal}', '${cancelled}');
		insert into activity (id, kind, happened_at) values
			('${id(914)}', 'meeting', '2025-01-15T16:00Z'), ('${id(915)}', 'meeting', '2025-01-17T17:00Z'),
			('${id(916)}', 'meeting', '2025-01-18T17:00Z'), ('${id(917)}', 'email', '2025-01-16T17:00Z');
		insert into activity_about (activity_id, deal_id, property_id) values
			('${id(914)}', '${deal}', null), ('${id(914)}', null, '${visited}'),
			('${id(915)}', '${deal}', null), ('${id(915)}', null, '${visited}'),
			('${id(916)}', '${otherDeal}', null), ('${id(916)}', null, '${skipped}'), ('${id(917)}', '${deal}', null);
		insert into tour_plan (id, deal_id, planned_on) values
			('${id(918)}', '${deal}', '2025-01-14'), ('${id(919)}', '${deal}', '2025-01-16'),
			('${id(920)}', '${deal}', '2025-01-18'), ('${id(921)}', '${otherDeal}', '2025-01-18'),
			('${id(922)}', '${deal}', '2025-01-19');
		insert into tour_stop (tour_plan_id, property_id, position) values
			('${id(918)}', '${skipped}', 1), ('${id(919)}', '${visited}', 1), ('${id(920)}', '${cancelled}', 1),
			('${id(921)}', '${skipped}', 1), ('${id(922)}', '${skipped}', 1);
		update tour_plan set completed_activity_id = '${id(914)}' where id = '${id(918)}';
		update tour_plan set completed_activity_id = '${id(915)}' where id = '${id(919)}';
		update tour_plan set completed_activity_id = '${id(916)}' where id = '${id(921)}';
		update tour_plan set cancelled_at = '2025-01-16' where id = '${id(920)}';
		insert into email (activity_id, message_id, sender, subject, body, conversation_id)
		values ('${id(917)}', '<status@example.test>', 'sender@example.test', 'Example update', 'Example message', 'example-status');
		insert into email_mailbox (activity_id, user_id) values ('${id(917)}', '${owner}');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${deal}', '2025-01-16T18:00Z', 'negotiation');
		insert into offer (deal_id, property_id, round, from_party_id, from_role, offered_at)
		values ('${deal}', '${visited}', 1, '${contact}', 'listing_agent', '2025-01-16T17:00Z');
		insert into space_need (deal_id, name, min_sf, max_sf, created_at) values
			('${deal}', 'Example prior search', 800, 900, '2025-01-01'), ('${deal}', 'Example revised search', 1200.5, 1600, '2025-01-02'),
			('${deal}', 'Example parking requirement', null, null, '2025-01-03');
		insert into commission (deal_id, expected) values ('${deal}', 1234.56);
		insert into next_step (deal_id, what) values ('${deal}', 'Review proposal ${id(923)}');
		set local engine.job = '';
		set local engine.user_id = '${owner}';
		insert into deal_plan_date (deal_id, todo, target_on) values ('${deal}', 'move_in', '2025-06-01');
		insert into critical_date (id, deal_id, kind, due_on, source) values ('${id(924)}', '${deal}', 'due_diligence', '2025-02-01', 'Example offer');
		update critical_date set status = 'open' where id = '${id(924)}';
		commit;
	`);
	const page = await nextPartnerRead(
		fixture.connectionString,
		"partner_one",
		(tx, viewer) => readNextDealDetail(tx, deal, viewer),
	);
	assert.partialDeepStrictEqual(page, {
		client_phone: null,
		client_email: "client@example.test",
		participants: [
			{
				role: "listing_agent",
				party_id: contact,
				actor: null,
				name: "Example Contact",
				phone: "+12025550101",
				email: "current@example.test",
			},
			{
				role: "listing_agent",
				party_id: noChannels,
				actor: null,
				name: "Example Other Contact",
				phone: null,
				email: null,
			},
		],
		properties: [
			{ id: visited, toured: true, toured_at: "2025-01-17T17:00:00.000Z" },
			{ id: skipped, toured: false, toured_at: null },
			{ id: cancelled, toured: false, toured_at: null },
		],
		vitals: {
			target_size_min_sf: 1200.5,
			target_size_max_sf: 1600,
			target_move_in_on: "2025-06-01",
			estimated_fee: 1234.56,
		},
		stand_summary: `Next: Review proposal ${id(923)}.`,
		deal_summary: {
			headline: "Open offer from Example Contact",
			narrative: `Next: Review proposal ${id(923)}.`,
			last_note: "Meeting planned for Jan 17, 2025",
			context_line: `Next: Review proposal ${id(923)}`,
			waiting_on: null,
			open_issues: [],
			source: "synthesized",
		},
	});
});

test("Deal Detail summarizes the deal and tags who wrote each note", async (t) => {
	const fixture = copyTest();
	await fixture.setup();
	t.after(fixture.cleanup);
	const owner = id(930);
	const deal = id(931);
	const [partnerNote, agentNote, importedNote, systemNote, attributedImport] = [
		id(932),
		id(933),
		id(934),
		id(935),
		id(938),
	];
	const note = (activity: string, at: string, text: string) =>
		`insert into activity (id, kind, happened_at, summary) values ('${activity}', 'note', ${at}, '${text}');
		insert into activity_about (activity_id, deal_id) values ('${activity}', '${deal}');`;
	await fixture.db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into deal_kind (slug, label) values ('lease', 'Lease') on conflict do nothing;
		insert into phase (slug, label) values ('touring', 'Touring') on conflict do nothing;
		insert into party (id, kind, name) values ('${owner}', 'person', 'Example Partner');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'dell', true);
		insert into deal (id, name, kind, owner_user_id) values ('${deal}', 'Example Summary Search', 'lease', '${owner}');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${deal}', '2025-03-01T18:00Z', 'touring');
		insert into next_step (deal_id, what, owner_party_id, due_on) values ('${deal}', 'Example send the tour list', '${owner}', '2999-01-01');
		${note(importedNote, "'2025-03-02T18:00Z'", "Example imported note")}
		${note(id(936), "'2025-03-02T19:00Z'", "Links from matched email\nlisting: https://example.test/one")}
		${note(id(937), "'2025-03-02T20:00Z'", "Links from matched email\nlisting: https://example.test/two")}
		alter table activity disable trigger stamp_change;
		insert into activity (id, kind, happened_at, summary, changed_by_user_id, changed_at)
		values ('${attributedImport}', 'note', now() - interval '1 day', 'Example attributed import', '${owner}', now());
		alter table activity enable trigger stamp_change;
		insert into activity_about (activity_id, deal_id) values ('${attributedImport}', '${deal}');
		set local engine.job = 'agent';
		${note(agentNote, "'2025-03-03T18:00Z'", "Example agent note")}
		set local engine.job = 'mail_capture';
		${note(systemNote, "'2025-03-04T18:00Z'", "Example filing note")}
		set local engine.job = '';
		set local engine.user_id = '${owner}';
		${note(partnerNote, "now() - interval '2 days'", "Example partner note")}
		commit;
	`);
	const page = await nextPartnerRead(
		fixture.connectionString,
		"dell",
		(tx, viewer) => readNextDealDetail(tx, deal, viewer),
	);
	assert.ok(!("error" in page));
	assert.deepEqual(
		page.thread.map(({ id, origin }) => ({ id, origin })),
		[
			{ id: attributedImport, origin: "ai_import" },
			{ id: partnerNote, origin: "partner" },
			{ id: systemNote, origin: "system" },
			{ id: agentNote, origin: "ai_import" },
			{ id: id(937), origin: "ai_import" },
			{ id: id(936), origin: "ai_import" },
			{ id: importedNote, origin: "ai_import" },
		],
	);
	assert.deepEqual(
		page.note_digests.map(({ text, count, source_note_ids }) => ({
			text,
			count,
			source_note_ids,
		})),
		[
			{
				text: "Example attributed import",
				count: 1,
				source_note_ids: [attributedImport],
			},
			{
				text: "Example partner note",
				count: 1,
				source_note_ids: [partnerNote],
			},
			{ text: "Example filing note", count: 1, source_note_ids: [systemNote] },
			{ text: "Example agent note", count: 1, source_note_ids: [agentNote] },
			{
				text: "Links from matched email (2 notes)",
				count: 2,
				source_note_ids: [id(937), id(936)],
			},
			{
				text: "Example imported note",
				count: 1,
				source_note_ids: [importedNote],
			},
		],
	);
	assert.match(
		page.stand_summary ?? "",
		/^Dell noted .+: Example partner note\.$/,
	);
	assert.match(
		page.deal_summary?.last_note ?? "",
		/^Example partner note \(.+\)$/,
	);
	assert.partialDeepStrictEqual(page, {
		deal_summary: {
			headline: "Next: Example send the tour list",
			context_line: null,
			waiting_on: {
				role: "",
				name: "Dell",
				reason: "Example send the tour list",
			},
			open_issues: [],
			source: "synthesized",
		},
	});
});

test("the deal summary shows each partner only their own mailbox follow-ups", async (t) => {
	const fixture = copyTest();
	await fixture.setup();
	t.after(fixture.cleanup);
	const joe = id(940);
	const dell = id(941);
	const deal = id(942);
	const privateStep = id(943);
	const unfiled = id(944);
	await fixture.db.query(`
		begin;
		set local engine.job = 'mail_capture';
		insert into deal_kind (slug, label) values ('lease', 'Lease') on conflict do nothing;
		insert into phase (slug, label) values ('touring', 'Touring') on conflict do nothing;
		insert into party (id, kind, name) values ('${joe}', 'person', 'Example Joe'), ('${dell}', 'person', 'Example Dell');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into deal (id, name, kind, owner_user_id) values ('${deal}', 'Example Shared Search', 'lease', '${dell}');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${deal}', '2025-03-01T18:00Z', 'touring');
		insert into activity (id, kind, happened_at) values
			('${privateStep}', 'email', now() - interval '2 days'), ('${unfiled}', 'email', now() - interval '1 day');
		insert into email (activity_id, message_id, sender, sender_name, subject, body) values
			('${privateStep}', 'private-step@example.test', 'private-step@example.test', 'Example Private Broker', 'Example private terms', 'Example private body'),
			('${unfiled}', 'unfiled@example.test', 'unfiled-sender@example.test', 'Example Unfiled Sender', 'Example unfiled note', 'Example unfiled body');
		insert into email_summary (activity_id, source_activity_id, source_hash, generator_version, status, text, provenance, recorded_at)
			values ('${privateStep}', '${privateStep}', 'sha256:' || repeat('a', 64), 'example.v1', 'available',
				'Example private summary.', '{"action_title":"Example private counter for the broker"}', now());
		insert into email_mailbox (activity_id, user_id) values ('${privateStep}', '${joe}'), ('${unfiled}', '${joe}');
		insert into party (id, kind, name) values ('${id(947)}', 'person', 'Example Unfiled Sender');
		insert into activity_about (activity_id, deal_id) values ('${privateStep}', '${deal}');
		insert into activity_about (activity_id, party_id) values ('${unfiled}', '${id(947)}');
		insert into proposal (id, kind, activity_id, activity_kind, deal_id, proposed_by_job, evidence, what) values
			('${id(945)}', 'next_step', '${privateStep}', 'email', '${deal}', 'mail_capture', 'Example private evidence', 'Example private step'),
			('${id(946)}', 'file_to_deal', '${unfiled}', 'email', '${deal}', 'mail_capture', 'Example unfiled evidence', null);
		commit;
	`);
	const summaryOf = async (partner: string, userId: string) => {
		const page = await nextPartnerRead(
			fixture.connectionString,
			partner,
			(tx) => readNextDealPage(tx, deal, userId),
		);
		assert.ok(!("error" in page));
		return JSON.stringify([
			page.deal_summary,
			page.stand_summary,
			page.note_digests,
		]);
	};
	const leaks =
		/Example private counter for the broker|Example Unfiled Sender|Example private summary/;
	const own = await summaryOf("joe", joe);
	assert.match(own, /Example private counter for the broker/);
	assert.match(
		own,
		/Example private summary \(email from Example Private Broker on \w+\)/,
	);
	assert.match(own, /Example Unfiled Sender/);
	assert.doesNotMatch(await summaryOf("dell", dell), leaks);
	const detail = await nextPartnerRead(
		fixture.connectionString,
		"joe",
		(tx, viewer) => readNextDealDetail(tx, deal, viewer),
	);
	assert.ok(!("error" in detail));
	assert.doesNotMatch(
		JSON.stringify([detail.deal_summary, detail.stand_summary]),
		/Example private counter for the broker|Example Unfiled Sender/,
	);
});

test("both partners see a deal's active client website", async () => {
	for (const partner of ["partner_one", "partner_two"]) {
		const response = await get(`/deals/${id(30)}`, "next", partner);
		assert.equal(response.status, 200);
		const body = await response.text();
		assert.partialDeepStrictEqual(JSON.parse(body), {
			client_portal_url: "https://share.doctorcre.com/example-startup",
		});
		assert.doesNotMatch(body, /password_hash|\$2a\$12\$/);
	}
});

test("both partners see the current client's website on the deal card", async () => {
	for (const partner of ["partner_one", "partner_two"]) {
		const response = await get("/deals", "next", partner);
		assert.equal(response.status, 200);
		const body = await response.text();
		const {
			deals,
		}: { deals: { id: string; client_portal_url: string | null }[] } =
			JSON.parse(body);
		assert.equal(
			deals.find((deal) => deal.id === id(30))?.client_portal_url,
			"https://share.doctorcre.com/example-startup",
		);
		for (const dealId of [id(32), id(35)]) {
			assert.equal(
				deals.find((deal) => deal.id === dealId)?.client_portal_url,
				null,
			);
		}
		assert.doesNotMatch(body, /password_hash|\$2a\$12\$/);
	}
});

test("a missing, disabled or client-mismatched website stays off the deal page", async () => {
	for (const deal of [id(31), id(32)]) {
		const response = await get(`/deals/${deal}`, "next");
		assert.equal(response.status, 200);
		assert.partialDeepStrictEqual(await response.json(), {
			client_portal_url: null,
		});
	}
});

test("website copy reports each unavailable registration and skips it", async () => {
	await db.query("begin");
	try {
		await db.query(`select set_config('engine.job', 'old_system', true);
			delete from outside_id where source = 'old_system' and deal_id = '${id(31)}';
			update ops.client_portal set disabled_at = now() where deal_id = '${id(30)}';
			insert into ops.client_portal (slug, deal_id, client_id, password_hash, disabled_at, updated_at)
			select slug, deal_id::uuid, client_id::uuid, '$2a$12$${"A".repeat(53)}',
				case when disabled then now() end, case when has_update then now() end
			from (values
				('example-conflict', '${id(30)}', '${id(20)}', false, true),
				('example-no-time', '${id(30)}', '${id(20)}', true, false),
				('example-no-deal', '${id(31)}', '${id(21)}', false, true),
				('example-wrong-client', '${id(32)}', '${id(22)}', false, true)
			) example(slug, deal_id, client_id, disabled, has_update)`);
		const results = await db.query(
			await readSchema("copy-client-websites.sql"),
		);
		assert.ok(Array.isArray(results));
		assert.deepEqual(
			results.at(-1)?.rows,
			[
				[id(30), "registration_conflict"],
				[id(30), "registration_update_time_missing"],
				[id(31), "deal_not_copied"],
				[id(32), "client_link_not_copied"],
			].map(([old_id, reason]) => ({
				old_id,
				field: "client_website",
				value: null,
				reason,
			})),
		);
		assert.deepEqual(
			(await db.query(`select slug from deal_client_website order by slug`))
				.rows,
			["example-earlier-lease", "example-former-client", "example-startup"].map(
				(slug) => ({ slug }),
			),
		);
	} finally {
		await db.query("rollback");
	}
});

test("signed-in detail shows saved items and checklist progress from lease facts", async () => {
	const response = await get(`/deals/${id(30)}`, "next");
	assert.equal(response.status, 200);
	assert.partialDeepStrictEqual(await response.json(), {
		items: [{ id: id(80), title: "Confirm signage", due_on: "2030-01-16" }],
		next_actions: [
			{
				id: id(80),
				display_title: "Confirm signage",
				display_instruction: "Example call about the sign",
			},
		],
		checklist: {
			schema_version: "deal-checklist.v1",
			template_state: "current",
			deal_type: "lease",
			phases: [
				{
					id: "research",
					items: [{ id: "representation", status: "not_recorded" }],
				},
				{
					id: "legal",
					items: [
						{ id: "contract_draft" },
						{ id: "attorney_comments" },
						{ id: "legal_review" },
						{ id: "ti_scope" },
					],
				},
				{
					id: "closing",
					items: [
						{
							id: "executed_lease",
							status: "complete",
							evidence_ref: "Example lease.pdf",
							finished_on: "2025-01-01",
						},
						{
							id: "expiration_recorded",
							status: "complete",
							evidence_ref: "Example lease.pdf",
							finished_on: "2025-01-02",
						},
					],
				},
			],
			due_items: [],
		},
	});
});

test("a proposed critical date stays off the deal checklist", async () => {
	const page = await nextTransaction(connectionString, "read", (tx) =>
		readNextDealDetail(tx, id(30)),
	);
	assert.ok(!("error" in page));
	const legal = page.checklist.phases.find((phase) => phase.id === "legal");
	assert.ok(legal);
	assert.equal(
		legal.items.some((item) => item.id === `critical-date:${id(81)}`),
		false,
	);
});

test("the deal summary skips a passed option notice for the next upcoming date", async () => {
	const response = await get(`/deals/${id(33)}`, "next");
	assert.equal(response.status, 200);
	assert.partialDeepStrictEqual(await response.json(), {
		deal_summary: { headline: "Closed · Phase effective date due Jan 1, 2999" },
	});
});

test("deal detail returns named editable outside shares and the recorded fee rate", async () => {
	const response = await get(`/deals/${id(33)}`, "next");
	assert.equal(response.status, 200);
	assert.partialDeepStrictEqual(await response.json(), {
		commission: {
			fee_rate: "0.04000",
			shares: [
				{
					id: id(97),
					party_id: id(13),
					name: "Example Listing Broker",
					kind: "referral",
					share: "0.10000",
				},
			],
		},
		commission_split: [{ party_id: id(13), amount: "10.00" }],
	});
});

test("the renewal checklist tracks confirmed deadlines and a saved receipt", async () => {
	const response = await get(`/deals/${id(33)}`, "next");
	assert.equal(response.status, 200);
	assert.partialDeepStrictEqual(await response.json(), {
		renews_lease_id: id(85),
		critical_dates: [
			{ id: id(82), kind: "option_notice", label: "Option notice" },
			{
				id: id(86),
				kind: "phase_effective_date",
				label: "Phase effective date",
			},
		],
		checklist: {
			deal_type: "renewal",
			phases: [
				{ id: "research", items: [{ id: "current_lease_abstraction" }] },
				{
					id: "legal",
					items: [
						{
							id: `critical-date:${id(82)}`,
							status: "complete",
							finished_on: "2000-01-03",
							label: "Option notice",
						},
						{
							id: `critical-date:${id(86)}`,
							status: "upcoming",
							label: "Phase effective date",
						},
					],
				},
				{
					id: "closing",
					items: [{ id: "executed_lease", status: "not_recorded" }],
				},
				{
					id: "closed",
					items: [{ id: "commission_received", status: "complete" }],
				},
			],
			due_items: [],
		},
	});
});

test("a copied renewal without a source lease shows only the common checklist", async () => {
	const response = await get(`/deals/${id(35)}`, "next");
	assert.equal(response.status, 200);
	const detail = await response.json();
	assert.partialDeepStrictEqual(detail, {
		renews_lease_id: null,
		checklist: { template_state: "deal_type_unknown", deal_type: null },
	});
	assert.ok(detail && typeof detail === "object" && "checklist" in detail);
	const { checklist } = detail;
	assert.ok(
		checklist &&
			typeof checklist === "object" &&
			"phases" in checklist &&
			Array.isArray(checklist.phases),
	);
	const items = checklist.phases.flatMap((phase) => {
		const items: unknown = phase.items;
		assert.ok(Array.isArray(items));
		return items.map((item) => item.id);
	});
	assert.deepEqual(items.toSorted(), [
		"attorney_comments",
		"business_terms",
		"commission_received",
		"contract_draft",
		"executed_comp",
		"invoice_recorded",
		"loi_grid",
		"loi_submission",
		"market_survey",
		"referral_thank_you",
		"representation",
		"requirements",
		"testimonial_request",
	]);
});

test("the checklist records an invoice and completes receipt only when all payments arrived", async () => {
	for (const [deal, status] of [
		[id(31), "complete"],
		[id(34), "not_recorded"],
	]) {
		const response = await get(`/deals/${deal}`, "next");
		assert.equal(response.status, 200);
		assert.partialDeepStrictEqual(await response.json(), {
			checklist: {
				phases: [
					{
						id: "closed",
						items: [
							{
								id: "invoice_recorded",
								status: "complete",
								evidence_ref: "Invoiced Feb 1, 2025",
							},
							{
								id: "commission_received",
								status,
								evidence_ref:
									status === "complete"
										? "2 commission payments received"
										: null,
							},
						],
					},
				],
			},
		});
	}
});

test("the deal read dates each invoice from the signed lease or the purchase close", async () => {
	for (const [deal, invoice] of [
		[
			id(30),
			{ trigger: "lease_signed", triggered_on: "2025-01-01", payments: [] },
		],
		[
			id(34),
			{
				trigger: "lease_signed",
				triggered_on: null,
				payments: [
					{ id: id(93), sent_on: "2025-02-01", paid_on: "2025-02-03" },
					{ id: id(94), sent_on: "2025-02-02", paid_on: null },
					{ id: id(96), sent_on: null, paid_on: null },
				],
			},
		],
		[
			id(38),
			{
				trigger: "purchase_closed",
				triggered_on: "2025-03-04",
				payments: [{ id: id(95), sent_on: null, paid_on: null }],
			},
		],
	] as const) {
		const page = await nextPartnerRead(connectionString, "partner_one", (tx) =>
			readNextDealDetail(tx, deal),
		);
		assert.ok(!("error" in page));
		assert.deepEqual(page.invoice, invoice);
	}
});

test("the deal's documents offer a thumbnail only for raster images", async () => {
	const page = await nextPartnerRead(connectionString, "partner_one", (tx) =>
		readNextDealDetail(tx, id(34)),
	);
	assert.ok(!("error" in page));
	const image = (n: number) => `/api/engine/documents/${id(n)}`;
	assert.deepEqual(
		page.documents.map(({ id, thumbnail_url }) => [id, thumbnail_url]),
		[
			[id(2608), null],
			[id(2607), null],
			[id(2606), null],
			[id(2605), image(2605)],
			[id(2604), image(2604)],
			[id(2603), image(2603)],
			[id(2602), image(2602)],
			[id(2601), image(2601)],
		],
	);
});

test("signed-in detail names every field changed by one new-schema save", async () => {
	const response = await get(`/deals/${id(31)}`, "next");
	assert.equal(response.status, 200);
	const detail = await response.json();
	assert.ok(
		detail &&
			typeof detail === "object" &&
			"events" in detail &&
			Array.isArray(detail.events),
	);
	const events = detail.events.filter(({ verb }) => verb === "update-deal");
	assert.equal(events.length, 2);
	assert.notEqual(events[0].id, events[1].id);
	assert.partialDeepStrictEqual(events, [
		{
			verb: "update-deal",
			field: "operating_state",
			old_value: { state: "active" },
			new_value: {
				state: "parked",
				reason: "other",
				note: "Example waiting for plans",
			},
		},
		{
			verb: "update-deal",
			field: "won_value",
			old_value: null,
			new_value: 1250,
		},
	]);
});

test("signed-in detail names both owners in a deal handoff", async () => {
	const response = await get(`/deals/${id(32)}`, "next");
	assert.equal(response.status, 200);
	assert.partialDeepStrictEqual(await response.json(), {
		events: [
			{ field: "owner", old_value: "partner_one", new_value: "partner_two" },
		],
	});
});

test("signed-in detail names both markets when a deal moves", async () => {
	const response = await get(`/deals/${id(32)}`, "next");
	assert.equal(response.status, 200);
	assert.partialDeepStrictEqual(await response.json(), {
		events: [
			{ field: "market", old_value: "Example West", new_value: "Example East" },
		],
	});
});

test("signed-in detail shows a revived deal as active", async () => {
	const response = await get(`/deals/${id(32)}`, "next");
	assert.equal(response.status, 200);
	assert.partialDeepStrictEqual(await response.json(), {
		events: [
			{
				field: "operating_state",
				old_value: {
					state: "parked",
					reason: "client_paused",
					note: "Example pause",
				},
				new_value: { state: "active" },
			},
			{
				field: "operating_state",
				new_value: { state: "parked", note: "Example pause" },
			},
		],
	});
});

test("copied Timeline parking uses the card note and leaves absent notes out", async () => {
	const response = await get(`/deals/${id(37)}`, "next");
	assert.equal(response.status, 200);
	const detail = await response.json();
	assert.ok(
		detail &&
			typeof detail === "object" &&
			"events" in detail &&
			Array.isArray(detail.events),
	);
	const note = "Imported Oct 1, not yet confirmed. Revive if still active.";
	const board = await (await get("/deals", "next")).json();
	assert.partialDeepStrictEqual(board, {
		deals: [{ id: id(37), parking_note: note }],
	});
	assert.partialDeepStrictEqual(detail, { parking_note: note });
	assert.deepEqual(
		detail.events
			.filter(({ field }) => field === "operating_state")
			.map(({ id, old_value, new_value }) => ({ id, old_value, new_value })),
		[
			{
				id: id(53),
				old_value: { state: "active" },
				new_value: { state: "parked", reason: "other", note },
			},
			{
				id: id(49),
				old_value: { state: "parked", reason: "prospect_never_active" },
				new_value: { state: "active" },
			},
			{
				id: id(48),
				old_value: { state: "active" },
				new_value: { state: "parked", reason: "other" },
			},
		],
	);
});

test("the deal page reads typed old events with no other history, once and in recorded order", async () => {
	await db.query(`
		insert into public.actor (id, slug, kind, display_name)
		values ('${id(806)}', 'codex', 'automation', 'Example Agent');
		insert into public.event (id, subject_type, subject_id, field, old_value, new_value,
			occurred_at, recorded_at, actor_id, verb, cause)
		values
		 ('${id(802)}', 'deal', '${id(30)}', 'next_date', '{"next_date":"2025-01-06"}',
		  '{"next_date":null}', '2025-01-04', '2025-01-05', '${id(1)}', 'set-next-action', 'human_stated'),
		 ('${id(801)}', 'deal', '${id(30)}', 'address', null, '{"found":false,"expires_on":"2025-02-03","proposes_correction":null,"source":"https://example.test/finding"}',
		  '2025-01-03', '2025-01-06', '${id(806)}', 'record-finding', 'automation_job'),
		 ('${id(807)}', 'deal', '${id(30)}', 'next_date', '{"next_date":null}',
		  '{"next_date":"2025-01-08"}', '2025-01-03', '2025-01-06', '${id(1)}', 'set-next-action', 'human_stated'),
		 ('${id(808)}', 'deal', '${id(30)}', null, '{"owner":"None"}',
		  '{"owner":"partner_one","next_action":"Send the survey","summary":"queue → partner_one: Send the survey"}',
		  '2025-01-03', '2025-01-06', '${id(1)}', 'set-next-action', 'human_stated'),
		 ('${id(803)}', 'deal', '${id(30)}', 'address', null, '{"found":"false","expires_on":"bad-date"}',
		  '2025-01-07', '2025-01-08', '${id(3)}', 'record-finding', 'automation_job'),
		 ('${id(804)}', 'deal', '${id(32)}', 'client_portal', null, '{"client_portal_url":"https://example.test"}',
		  '2025-01-03', '2025-01-05', '${id(1)}', 'register-client-portal', 'human_stated'),
		 ('${id(805)}', 'deal', '${id(30)}', 'client_portal', null, '{"password":"example-secret"}',
		  '2025-01-07', '2025-01-08', '${id(3)}', 'register-client-portal', 'automation_job');
	`);
	const copy = await readSchema("copy-change-history.sql");
	const expected = [
		{
			id: id(802),
			recorded_at: "2025-01-05T00:00:00+00:00",
			occurred_at: "2025-01-04T00:00:00+00:00",
			actor: "partner_one",
			verb: "set-next-action",
			field: "next_date",
			old_value: { next_date: "2025-01-06" },
			new_value: { next_date: null },
			imported: true,
		},
		{
			id: id(801),
			recorded_at: "2025-01-06T00:00:00+00:00",
			occurred_at: "2025-01-03T00:00:00+00:00",
			actor: "agent",
			verb: "record-finding",
			field: "address",
			old_value: null,
			new_value: { found: false, expires_on: "2025-02-03" },
			imported: true,
		},
		{
			id: id(807),
			recorded_at: "2025-01-06T00:00:00+00:00",
			occurred_at: "2025-01-03T00:00:00+00:00",
			actor: "partner_one",
			verb: "set-next-action",
			field: "next_date",
			old_value: null,
			new_value: { next_date: "2025-01-08" },
			imported: true,
		},
		{
			id: id(808),
			recorded_at: "2025-01-06T00:00:00+00:00",
			occurred_at: "2025-01-03T00:00:00+00:00",
			actor: "partner_one",
			verb: "set-next-action",
			field: null,
			old_value: null,
			new_value: { owner: "partner_one", next_action: "Send the survey" },
			imported: true,
		},
	];

	const history = async (deal: string) => {
		const response = await get(`/deals/${deal}`, "next");
		assert.equal(response.status, 200);
		const page: unknown = await response.json();
		assert.ok(
			page && typeof page === "object" && "imported_deal_history" in page,
		);
		return page.imported_deal_history;
	};
	const reasons = [
		"relocation",
		"startup",
		"additional_office",
		"expansion",
		"renewal",
	];
	const types = [...reasons, "lease"];
	for (const [index, type] of types.entries()) {
		await db.query(
			`insert into public.event (id, subject_type, subject_id, new_value, occurred_at,
				recorded_at, actor_id, verb, cause)
			values ($1, 'deal', $2, jsonb_build_object('deal_type', $3::text), '2025-01-01',
				'2025-01-01', $4, 'new-deal', 'human_stated')`,
			[id(810 + index), id(37), type, id(1)],
		);
	}
	for (const _ of [1, 2]) {
		await db.query("begin");
		const result = await db.query(copy);
		assert.ok(Array.isArray(result));
		assert.deepEqual(
			result
				.at(-1)
				?.rows.filter(
					(row: { reason: string }) =>
						row.reason === "deal_history_payload_invalid",
				),
			[
				{
					old_id: id(803),
					field: "address",
					reason: "deal_history_payload_invalid",
				},
				{
					old_id: id(805),
					field: "client_portal",
					reason: "deal_history_payload_invalid",
				},
			],
		);
		await db.query("commit");
		assert.deepEqual(await history(id(30)), expected);
	}
	assert.partialDeepStrictEqual(await history(id(32)), [
		{ id: id(804), new_value: null },
	]);
	assert.deepEqual(await history(id(33)), []);
	assert.deepEqual(await history(id(36)), []);
	assert.partialDeepStrictEqual(
		await history(id(37)),
		types.map((type, index) => ({
			id: id(810 + index),
			new_value:
				index < reasons.length ? { reason: type } : { deal_type: type },
		})),
	);
});

test("imported history excludes events backed by copied deal records", async (t) => {
	const deal = id(30);
	const at = "2025-10-01T18:00:00Z";
	const later = "2025-10-02T18:00:00Z";
	await db.query("begin");
	try {
		await db.query(`
			select set_config('engine.user_id', '${id(1)}', true);
			insert into phase values ('closed', 'Closed'), ('dead', 'Dead') on conflict do nothing;
			insert into deal_phase_change (deal_id, happened_at, phase, reason) values
			 ('${deal}', '${at}', 'closed', 'Example close'),
			 ('${deal}', '${later}', 'dead', 'Example loss');
			insert into public.critical_date (id, deal_id, kind, due_on, source, created_by, created_at)
			values ('${id(820)}', '${deal}', 'lease_expiration', '2030-02-01', 'Example source', '${id(1)}', '${at}');
			insert into critical_date (id, deal_id, kind, due_on, source, created_at)
			values ('${id(820)}', '${deal}', 'lease_end', '2030-02-01', 'Example source', '${at}');
			insert into public.next_action (id, subject_type, subject_id, owner_id, description, created_by, created_at, status)
			values ('${id(821)}', 'deal', '${deal}', '${id(1)}', 'Send example terms', '${id(1)}', '${at}', 'done');
			insert into next_step (id, deal_id, what, created_at, resolution, done_at) values
			 ('${id(821)}', '${deal}', 'Send example terms', '${at}', 'done', '${later}'),
			 ('${id(822)}', '${deal}', 'Confirm example dates', '${later}', 'done', '${later}');
			insert into document_kind (slug, label) values ('other', 'Other') on conflict do nothing;
			insert into document (id, deal_id, kind, name, r2_bucket, r2_key, content_type, sha256, bytes, created_at)
			values ('${id(823)}', '${deal}', 'other', 'Example terms.pdf', 'deal_documents', 'example.pdf',
			 'application/pdf', repeat('a', 64), 10, '${later}');
		`);
		const cases = [
			["phase move", "update-deal", "phase", { phase: "closed" }, at],
			["won outcome", "update-deal", "outcome", { outcome: "won" }, at],
			["lost outcome", "update-deal", "outcome", { outcome: "lost" }, later],
			[
				"critical date",
				"add-critical-date",
				null,
				{ kind: "lease_expiration", due_on: "2030-02-01" },
				at,
			],
			[
				"activity",
				"log-activity",
				null,
				{ activity: id(70), kind: "note" },
				at,
				{ activity: id(899), kind: "note" },
			],
			[
				"next action",
				"set-next-action",
				null,
				{ next_action: "Send example terms" },
				at,
			],
			[
				"post-call action",
				"resolve-post-call-candidate",
				"next_action",
				{ next_action_id: id(822) },
				at,
				{ next_action_id: id(899) },
			],
			[
				"completed action",
				"complete-action",
				"status",
				{ next_action_id: id(821), status: "done" },
				later,
			],
			[
				"completed single action",
				"complete-one-action",
				"status",
				{ next_action_id: id(822), status: "done" },
				later,
			],
			[
				"document attachments",
				"backfill-document-attachments",
				"document.attachments",
				{ document_id: id(824), attachments: { pdf: id(823), working: null } },
				at,
				{
					document_id: id(824),
					attachments: { pdf: id(823), working: id(899) },
				},
			],
		] as const;
		for (const [
			index,
			[, verb, field, value, time, missing],
		] of cases.entries()) {
			await db.query(
				`insert into public.event (id, subject_type, subject_id, field, new_value, occurred_at, recorded_at, actor_id, verb, cause)
				values ($1, 'deal', $3, $4, $5, $6,
				 coalesce((select changed_at from deal_phase_change where deal_id = $3 and happened_at = $6), $6),
				 $7, $8, 'human_stated'),
				($2, 'deal', $3, $4, $9, $10, $10, $7, $8, 'human_stated')`,
				[
					id(830 + index),
					id(850 + index),
					deal,
					field,
					value,
					time,
					id(1),
					verb,
					missing ?? value,
					verb === "backfill-document-attachments" ? time : "2025-10-03",
				],
			);
		}
		await db.query(await readSchema("copy-change-history.sql"));
		const result = await db.query<{ id: string }>(
			"select item ->> 'id' as id from jsonb_array_elements(everything_about_deal($1)->'imported_deal_history') item",
			[deal],
		);
		const seen = new Set(result.rows.map((row) => row.id));
		for (const [index, [name]] of cases.entries()) {
			await t.test(name, () => {
				assert.equal(seen.has(id(830 + index)), false, "copied record");
				assert.equal(
					seen.has(id(850 + index)),
					true,
					"event without a copied record",
				);
			});
		}
	} finally {
		await db.query("rollback");
	}
});

const rankProperty = (n: number, name: string | null, address: string) => ({
	id: id(n),
	name,
	address,
	toured: false,
	toured_at: null as string | null,
});

const noEvidence = {
	offers: [],
	correspondence: [],
	thread: [],
	activities: [],
};

test("properties still in play rank above ruled-out ones without dropping any", () => {
	const passed = rankProperty(1, "Example Annex", "100 Example Way");
	const rejected = rankProperty(2, null, "200 Example Way");
	const leased = rankProperty(3, "Example Court", "300 Example Way");
	const secondVisit = rankProperty(4, "Example Plaza", "400 Example Way");
	const offered = rankProperty(5, null, "500 Example Way");
	const quiet = rankProperty(6, "Example Zeta", "600 Example Way");
	const ranked = rankDealProperties(
		[passed, rejected, leased, secondVisit, offered, quiet],
		{
			offers: [
				{
					property_id: id(2),
					status: "rejected",
					offered_at: "2026-11-02T15:00:00Z",
				},
				{
					property_id: id(5),
					status: "countered",
					offered_at: "2026-11-01T15:00:00Z",
				},
			],
			correspondence: [
				{
					activity_id: "e1",
					kind: "email",
					happened_at: "2026-11-20T15:00:00Z",
					sender: "broker@example.test",
					sender_name: null,
					subject: "Example update",
					summary:
						"The client passed on Example Annex. Example Plaza second visit is set.",
				},
			],
			thread: [
				{
					text: "300 Example Way was leased to another tenant",
					created_at: "2026-11-10T15:00:00Z",
				},
			],
			activities: [],
		},
	);
	assert.deepEqual(
		ranked.map(({ id }) => id),
		[secondVisit, offered, quiet, passed, leased, rejected].map(({ id }) => id),
	);
});

test("a newer interest signal revives a property passed on earlier", () => {
	const revived = rankProperty(1, "Example Annex", "100 Example Way");
	const other = rankProperty(2, null, "200 Example Way");
	const ranked = rankDealProperties([other, revived], {
		...noEvidence,
		thread: [
			{
				text: "Client wants a floor plan for Example Annex",
				created_at: "2026-11-05T15:00:00Z",
			},
			{
				text: "Passed on Example Annex",
				created_at: "2026-11-01T15:00:00Z",
			},
		],
	});
	assert.deepEqual(
		ranked.map(({ id }) => id),
		[revived.id, other.id],
	);
});

test("a tour or a tour meeting puts a property in play, newest first", () => {
	const older = {
		...rankProperty(1, null, "100 Example Way"),
		toured: true,
		toured_at: "2026-10-01T15:00:00.000Z",
	};
	const newer = rankProperty(2, null, "200 Example Way");
	const none = rankProperty(3, null, "050 Example Way");
	const ranked = rankDealProperties([none, older, newer], {
		...noEvidence,
		correspondence: [
			{
				activity_id: "m1",
				kind: "meeting",
				happened_at: "2026-12-12T15:00:00Z",
				title: "Example tour",
				properties: [{ id: id(2), name: null, address: "200 Example Way" }],
			},
		],
	});
	assert.deepEqual(
		ranked.map(({ id }) => id),
		[newer.id, older.id, none.id],
	);
});

test("properties without signals keep name-then-address order", () => {
	const b = rankProperty(1, "Example B", "900 Example Way");
	const a = rankProperty(2, null, "Example A Street");
	const c = rankProperty(3, "Example C", "100 Example Way");
	assert.deepEqual(
		rankDealProperties([c, b, a], noEvidence).map(({ id }) => id),
		[a.id, b.id, c.id],
	);
});

test("Deal Detail lists live properties before ruled-out ones", async (t) => {
	const fixture = copyTest();
	await fixture.setup();
	t.after(fixture.cleanup);
	const deal = id(960);
	const [dead, live, contact] = [id(961), id(962), id(963)];
	await fixture.db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into role (slug, label) values ('listing_agent', 'Listing agent') on conflict do nothing;
		insert into deal_kind (slug, label) values ('lease', 'Lease') on conflict do nothing;
		insert into party (id, kind, name) values
			('${contact}', 'person', 'Example Contact'), ('${id(964)}', 'person', 'Example Partner');
		insert into app_user (id, slug, is_account_partner) values ('${id(964)}', 'partner_one', true);
		insert into deal (id, name, kind, owner_user_id) values ('${deal}', 'Example Ranked Search', 'lease', '${id(964)}');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${contact}', 'listing_agent');
		insert into property (id, address) values ('${dead}', '100 Example Way'), ('${live}', '200 Example Way');
		insert into deal_property (deal_id, property_id) values ('${deal}', '${dead}'), ('${deal}', '${live}');
		insert into offer (deal_id, property_id, round, from_party_id, from_role, offered_at, status) values
			('${deal}', '${dead}', 1, '${contact}', 'listing_agent', '2025-01-10T17:00Z', 'rejected'),
			('${deal}', '${live}', 2, '${contact}', 'listing_agent', '2025-01-05T17:00Z', 'open');
		commit;
	`);
	const page = await nextPartnerRead(
		fixture.connectionString,
		"partner_one",
		(tx) => readNextDealDetail(tx, deal),
	);
	assert.ok(!("error" in page));
	assert.deepEqual(
		page.properties.map(({ id }) => id),
		[live, dead],
	);
});

test("a property passed on and toured in the same note counts as passed", () => {
	const annex = rankProperty(1, "Example Annex", "100 Example Way");
	const other = rankProperty(2, "Example Zeta", "200 Example Way");
	const ranked = rankDealProperties([annex, other], {
		...noEvidence,
		thread: [
			{
				text: "Toured Example Annex. The client passed on Example Annex",
				created_at: "2026-11-05T15:00:00Z",
			},
		],
	});
	assert.deepEqual(
		ranked.map(({ id }) => id),
		[other.id, annex.id],
	);
});

test("passing on one property does not rule out the one chosen in the same sentence", () => {
	const annex = rankProperty(1, "Example Annex", "100 Example Way");
	const plaza = rankProperty(2, "Example Plaza", "200 Example Way");
	const quietOne = rankProperty(3, "Example Quiet", "300 Example Way");
	const ranked = rankDealProperties([annex, plaza, quietOne], {
		...noEvidence,
		thread: [
			{
				text: "Client passed on Example Annex, moving forward with LOI on Example Plaza.",
				created_at: "2026-11-05T15:00:00Z",
			},
		],
	});
	assert.deepEqual(
		ranked.map(({ name }) => name),
		["Example Plaza", "Example Quiet", "Example Annex"],
	);
	const reversed = rankDealProperties([annex, plaza, quietOne], {
		...noEvidence,
		thread: [
			{
				text: "Client toured Example Plaza but passed on Example Annex.",
				created_at: "2026-11-05T15:00:00Z",
			},
		],
	});
	assert.deepEqual(
		reversed.map(({ name }) => name),
		["Example Plaza", "Example Quiet", "Example Annex"],
	);
});

test("a property name matches only as whole words", () => {
	const short = rankProperty(1, null, "100 Main St, Austin, TX");
	const long = rankProperty(2, null, "1100 Main St, Austin, TX");
	const oak = rankProperty(3, null, "500 Oak Ave, Austin, TX");
	const park = rankProperty(4, "Park", "700 Example Way");
	const ranked = rankDealProperties([long, short, oak, park], {
		...noEvidence,
		thread: [
			{ text: "Passed on 1100 Main St", created_at: "2026-11-06T15:00:00Z" },
			{
				text: "Client declined the parking garage",
				created_at: "2026-11-05T15:00:00Z",
			},
		],
	});
	assert.deepEqual(
		ranked.map(({ address }) => address),
		[
			"100 Main St, Austin, TX",
			"500 Oak Ave, Austin, TX",
			"700 Example Way",
			"1100 Main St, Austin, TX",
		],
	);
});

test("a full address with its city and state still reads as ruled out", () => {
	const leased = rankProperty(1, null, "100 Example Way, Austin, TX");
	const other = rankProperty(2, null, "200 Example Way, Austin, TX");
	const ranked = rankDealProperties([leased, other], {
		...noEvidence,
		thread: [
			{
				text: "100 Example Way, Austin, TX was leased elsewhere",
				created_at: "2026-11-05T15:00:00Z",
			},
		],
	});
	assert.deepEqual(
		ranked.map(({ id }) => id),
		[other.id, leased.id],
	);
});

test("Deal Overview properties include suites, active contacts with platform source, website facts, and latest tour plan notes", async (t) => {
	const fixture = copyTest();
	await fixture.setup();
	t.after(fixture.cleanup);
	const owner = id(970);
	const client = id(971);
	const agent = id(972);
	const landlordRep = id(973);
	const formerOwner = id(974);
	const deal = id(975);
	const plaza = id(976);
	const bare = id(977);
	const slug = "example-tour-packet-site";
	const pastPlan = id(978);
	const latestPlan = id(979);
	const cancelledPlan = id(980);
	await fixture.db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into role (slug, label) values ('client', 'Client') on conflict do nothing;
		insert into deal_kind (slug, label) values ('lease', 'Lease') on conflict do nothing;
		insert into phase (slug, label) values ('touring', 'Touring') on conflict do nothing;
		insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
		insert into party (id, kind, name, how_found) values
			('${owner}', 'person', 'Example Partner', null),
			('${client}', 'person', 'Example Client', 'referral'),
			('${agent}', 'person', 'Example Listing Agent', null),
			('${landlordRep}', 'person', 'Example Landlord Rep', null),
			('${formerOwner}', 'company', 'Example Former Owner', null);
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'partner_one', true);
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into party_email (party_id, address, label, is_primary, created_at) values
			('${agent}', 'personal@example.test', 'personal', false, '2025-01-02'),
			('${agent}', 'agent@example.test', 'work', false, '2025-01-01'),
			('${landlordRep}', 'primary@example.test', 'personal', true, '2025-01-01'),
			('${landlordRep}', 'other@example.test', 'work', false, '2025-01-03');
		insert into party_phone (party_id, number, label, is_primary, created_at) values
			('${agent}', '+12025550111', 'mobile', false, '2025-01-02'),
			('${agent}', '+12025550110', 'work', true, '2025-01-01');
		insert into deal (id, name, kind, owner_user_id) values ('${deal}', 'Example Tour Packet Deal', 'lease', '${owner}');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${client}', 'client');
		insert into property (id, name, address, building_class, building_type, year_built, stories, latitude, longitude) values
			('${plaza}', 'Example Medical Plaza', '100 Example Parkway, Austin, TX', 'A', 'Medical Office', 2018, 3, 30.267153, -97.743057),
			('${bare}', null, '200 Example Lane, Austin, TX', null, null, null, null, null, null);
		insert into deal_property (deal_id, property_id) values ('${deal}', '${plaza}'), ('${deal}', '${bare}');
		insert into suite (id, property_id, label, floor, area_sf, area_basis, condition) values
			('${id(981)}', '${plaza}', 'Suite 210', 2, 2450.5, 'rentable', '2nd gen dental'),
			('${id(982)}', '${plaza}', 'Suite 105', 1, 1800, 'usable', 'Shell');
		insert into building_ownership (property_id, party_id, kind, started_on, ended_on, source) values
			('${plaza}', '${landlordRep}', 'landlord_rep', '2025-01-01', current_date + 30, 'LoopNet'),
			('${plaza}', '${agent}', 'listing_agent', '2025-01-01', null, 'CoStar'),
			('${plaza}', '${formerOwner}', 'owner', '2020-01-01', '2021-12-31', 'County roll');
		insert into deal_client_website (slug, deal_id, client_party_id, password_hash)
			values ('${slug}', '${deal}', '${client}', '$2a$12$${"D".repeat(53)}');
		insert into deal_client_website_revision (slug, revision) values ('${slug}', 1);
		insert into deal_client_website_property (slug, revision, property_id, position, name, address, size_sf, rate)
			values ('${slug}', 1, '${plaza}', 1, 'Example Medical Plaza', '100 Example Parkway, Austin, TX', 2450, '$34/SF NNN');
		update deal_client_website_revision set published_at = '2025-02-01T12:00:00Z' where slug = '${slug}' and revision = 1;
		insert into tour_plan (id, deal_id, planned_on, planned_start_time, notes) values
			('${pastPlan}', '${deal}', '2025-02-10', '09:00', 'Old gate code 1111'),
			('${latestPlan}', '${deal}', '2025-02-20', '10:00', 'Lockbox 4421 on east entry; check Suite 210 plumbing'),
			('${cancelledPlan}', '${deal}', '2025-02-25', '11:00', 'Cancelled tour note');
		insert into tour_stop (tour_plan_id, property_id, position, planned_start_time) values
			('${pastPlan}', '${plaza}', 1, '09:15'),
			('${latestPlan}', '${plaza}', 1, '10:30'),
			('${cancelledPlan}', '${plaza}', 1, '11:15');
		update tour_plan set cancelled_at = '2025-02-21T15:00:00Z' where id = '${cancelledPlan}';
		commit;
	`);

	const overview = await nextPartnerRead(
		fixture.connectionString,
		"partner_one",
		(tx, viewer) => {
			assert.ok(viewer);
			return readNextDealPage(tx, deal, viewer);
		},
	);
	assert.ok(!("error" in overview));
	const plazaRead = overview.properties.find(
		({ id: propId }) => propId === plaza,
	);
	const bareRead = overview.properties.find(
		({ id: propId }) => propId === bare,
	);
	assert.ok(plazaRead && bareRead);
	assert.partialDeepStrictEqual(plazaRead, {
		id: plaza,
		latitude: 30.267153,
		longitude: -97.743057,
		suites: [
			{
				label: "Suite 105",
				floor: 1,
				area_sf: 1800,
				area_basis: "usable",
				condition: "Shell",
			},
			{
				label: "Suite 210",
				floor: 2,
				area_sf: 2450.5,
				area_basis: "rentable",
				condition: "2nd gen dental",
			},
		],
		contacts: [
			{
				party_id: agent,
				name: "Example Listing Agent",
				kind: "listing_agent",
				source: "CoStar",
				email: "agent@example.test",
				phone: "+12025550110",
			},
			{
				party_id: landlordRep,
				name: "Example Landlord Rep",
				kind: "landlord_rep",
				source: "LoopNet",
				email: "primary@example.test",
				phone: null,
			},
		],
		website_facts: { size_sf: 2450, rate: "$34/SF NNN" },
		tour_plan_notes: {
			tour_id: latestPlan,
			planned_on: "2025-02-20",
			planned_start_time: "10:30",
			notes: "Lockbox 4421 on east entry; check Suite 210 plumbing",
		},
	});
	assert.equal(
		"contacts" in plazaRead && Array.isArray(plazaRead.contacts)
			? plazaRead.contacts.length
			: -1,
		2,
		"ended building_ownership rows are excluded",
	);
	assert.partialDeepStrictEqual(bareRead, {
		id: bare,
		latitude: null,
		longitude: null,
		suites: [],
		contacts: [],
		website_facts: null,
		tour_plan_notes: null,
	});

	const lean = await nextPartnerRead(
		fixture.connectionString,
		"partner_one",
		(tx, viewer) => readNextDealDetail(tx, deal, viewer),
	);
	assert.ok(!("error" in lean));
	const leanPlaza = lean.properties.find(({ id: propId }) => propId === plaza);
	assert.ok(leanPlaza);
	for (const key of [
		"suites",
		"contacts",
		"website_facts",
		"tour_plan_notes",
	]) {
		assert.equal(key in leanPlaza, false, `non-overview detail omits ${key}`);
	}
});

test("Deal board and detail compute client_portal_url from active portal website releases with legacy fallback", async (t) => {
	const fixture = copyTest();
	await fixture.setup();
	t.after(fixture.cleanup);
	const portalOrigin = "https://portal.example.test";
	const owner = id(985);
	const client = id(986);
	const dealWithRedirect = id(987);
	const dealWithoutRedirect = id(988);
	const dealWithdrawn = id(989);
	const dealLegacyOnly = id(990);
	const dealBothActive = id(991);
	const releaseWithRedirect = id(992);
	const redirectId = id(993);
	const releaseWithoutRedirect = id(994);
	const releaseWithdrawn = id(995);
	const releaseBothActive = id(996);
	const redirectBothActive = id(997);
	const hash = `$2b$12$${"E".repeat(53)}`;

	await fixture.db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into role (slug, label) values ('client', 'Client') on conflict do nothing;
		insert into deal_kind (slug, label) values ('lease', 'Lease') on conflict do nothing;
		insert into phase (slug, label) values ('negotiation', 'Negotiation') on conflict do nothing;
		insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
		insert into party (id, kind, name, how_found) values
			('${owner}', 'person', 'Example Portal Partner', null),
			('${client}', 'person', 'Example Portal Client', 'referral');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'partner_one', true);
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into deal (id, name, kind, owner_user_id) values
			('${dealWithRedirect}', 'Example Portal Redirect', 'lease', '${owner}'),
			('${dealWithoutRedirect}', 'Example Portal Direct', 'lease', '${owner}'),
			('${dealWithdrawn}', 'Example Portal Withdrawn', 'lease', '${owner}'),
			('${dealLegacyOnly}', 'Example Legacy Only', 'lease', '${owner}'),
			('${dealBothActive}', 'Example Portal Over Legacy', 'lease', '${owner}');
		insert into deal_party (deal_id, party_id, role) values
			('${dealWithRedirect}', '${client}', 'client'),
			('${dealWithoutRedirect}', '${client}', 'client'),
			('${dealWithdrawn}', '${client}', 'client'),
			('${dealLegacyOnly}', '${client}', 'client'),
			('${dealBothActive}', '${client}', 'client');
		insert into deal_phase_change (deal_id, phase, happened_at) values
			('${dealWithRedirect}', 'negotiation', '2025-02-01T12:00:00Z'),
			('${dealWithoutRedirect}', 'negotiation', '2025-02-01T12:00:00Z'),
			('${dealWithdrawn}', 'negotiation', '2025-02-01T12:00:00Z'),
			('${dealLegacyOnly}', 'negotiation', '2025-02-01T12:00:00Z'),
			('${dealBothActive}', 'negotiation', '2025-02-01T12:00:00Z');
		insert into deal_client_website (slug, deal_id, client_party_id, password_hash, disabled_at) values
			('example-detail-redirect', '${dealWithRedirect}', '${client}', '${hash}', now()),
			('example-detail-direct', '${dealWithoutRedirect}', '${client}', '${hash}', now()),
			('example-detail-withdrawn', '${dealWithdrawn}', '${client}', '${hash}', now()),
			('example-detail-legacy', '${dealLegacyOnly}', '${client}', '${hash}', null),
			('example-detail-both', '${dealBothActive}', '${client}', '${hash}', null);
		insert into deal_client_website_revision (slug, revision) values
			('example-detail-redirect', 1),
			('example-detail-direct', 1),
			('example-detail-withdrawn', 1),
			('example-detail-both', 1);
		update deal_client_website_revision set published_at = now()
			where slug in ('example-detail-redirect', 'example-detail-direct', 'example-detail-withdrawn', 'example-detail-both');
		insert into portal_release (id, deal_id, kind, website_slug, website_revision, released_by, withdrawn_at) values
			('${releaseWithRedirect}', '${dealWithRedirect}', 'website_revision', 'example-detail-redirect', 1, '${owner}', null),
			('${releaseWithoutRedirect}', '${dealWithoutRedirect}', 'website_revision', 'example-detail-direct', 1, '${owner}', null),
			('${releaseWithdrawn}', '${dealWithdrawn}', 'website_revision', 'example-detail-withdrawn', 1, '${owner}', now()),
			('${releaseBothActive}', '${dealBothActive}', 'website_revision', 'example-detail-both', 1, '${owner}', null);
		insert into portal_website_redirect (id, deal_id, disabled_at) values
			('${redirectId}', '${dealWithRedirect}', null),
			('${id(998)}', '${dealWithoutRedirect}', now()),
			('${redirectBothActive}', '${dealBothActive}', null);
		commit;
	`);

	const request = (path: string, origin?: string) =>
		worker.request(
			`https://app.example.test/api/engine${path}`,
			{ headers: { Cookie: "__Host-example_session=example" } },
			{
				DEALS_READ_SCHEMA: "next",
				DATABASE: { connectionString: fixture.connectionString },
				...(origin !== undefined ? { CLIENT_PORTAL_ORIGIN: origin } : {}),
				TEST_SESSION: {
					fetch: async () =>
						Response.json({
							actor: { slug: "partner_one", display: "Example Partner" },
							csrf_token: "example",
						}),
				},
			},
		);

	const expected = new Map<string, string | null>([
		[dealWithRedirect, `${portalOrigin}/w/${redirectId}`],
		[dealWithoutRedirect, `${portalOrigin}/w/${releaseWithoutRedirect}`],
		[dealWithdrawn, null],
		[dealLegacyOnly, "https://share.doctorcre.com/example-detail-legacy"],
		[dealBothActive, `${portalOrigin}/w/${redirectBothActive}`],
	]);

	const boardResponse = await request("/deals", `${portalOrigin}/`);
	assert.equal(boardResponse.status, 200);
	const boardBody: {
		deals: { id: string; client_portal_url: string | null }[];
	} = await boardResponse.json();
	for (const [dealId, expectedUrl] of expected) {
		assert.equal(
			boardBody.deals.find((deal) => deal.id === dealId)?.client_portal_url,
			expectedUrl,
			`board URL for ${dealId}`,
		);
		const detailResponse = await request(`/deals/${dealId}`, portalOrigin);
		assert.equal(detailResponse.status, 200);
		const detailBody: { client_portal_url: string | null } =
			await detailResponse.json();
		assert.equal(
			detailBody.client_portal_url,
			expectedUrl,
			`detail route URL for ${dealId}`,
		);
		const direct = await nextPartnerRead(
			fixture.connectionString,
			"partner_one",
			(tx, viewer) => readNextDealDetail(tx, dealId, viewer, portalOrigin),
		);
		assert.ok(!("error" in direct));
		assert.equal(
			direct.client_portal_url,
			expectedUrl,
			`readNextDealDetail URL for ${dealId}`,
		);
	}

	// Without a valid https bare origin, active portal releases return null
	// without falling back to legacy; legacy-only deals still return their legacy URL.
	for (const badOrigin of [
		undefined,
		"http://portal.example.test",
		"https://portal.example.test/extra",
	]) {
		const noOriginDetail = await request(`/deals/${dealBothActive}`, badOrigin);
		assert.equal(noOriginDetail.status, 200);
		assert.equal(
			((await noOriginDetail.json()) as { client_portal_url: string | null })
				.client_portal_url,
			null,
			`detail returns null for origin ${String(badOrigin)}`,
		);
	}
	const noOriginLegacy = await request(`/deals/${dealLegacyOnly}`);
	assert.equal(noOriginLegacy.status, 200);
	assert.equal(
		((await noOriginLegacy.json()) as { client_portal_url: string | null })
			.client_portal_url,
		"https://share.doctorcre.com/example-detail-legacy",
	);
});
