import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql, type Transaction } from "kysely";
import type { DB } from "../next-database.d.ts";
import { connect } from "../reader.ts";
import { copyTest } from "../test-copy.ts";
import {
	partnerQuietFollowUps,
	readQuietFollowUps,
} from "./quiet-follow-ups.ts";

const uuid = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const DEFAULT = { lead_days: 45, vendor_days: 90 };

type Reader = Transaction<DB>;
const copy = copyTest();
const db = connect<DB>(copy.connectionString);
const today = sql`(now() at time zone 'America/Chicago')::date`;

before(copy.setup);
after(async () => {
	await db.destroy();
	await copy.cleanup();
});

async function withRollback(run: (tx: Reader) => Promise<void>) {
	const tx = await db.startTransaction().execute();
	try {
		await sql`set local search_path = next; set local time zone 'UTC'`.execute(
			tx,
		);
		await run(tx as Reader);
	} finally {
		await tx.rollback().execute();
	}
}

async function seed(tx: Reader) {
	await sql`select set_config('engine.job', 'old_system', true)`.execute(tx);
	await sql`with partners as (
			insert into party (id, kind, name) values
				(${uuid(1)}, 'person', 'Example Partner'),
				(${uuid(2)}, 'person', 'Example Other Partner') returning id
		)
		insert into app_user (id, slug, is_account_partner)
			select id, case when id = ${uuid(1)} then 'joe' else 'dell' end, true from partners`.execute(
		tx,
	);
	await sql`insert into how_found (slug, label) values ('referral', 'Referral');
		insert into role (slug, label) values ('lead', 'Lead'), ('vendor', 'Vendor'), ('client', 'Client');
		insert into stage (role, slug, label) values ('lead', 'new', 'New'),
			('lead', 'qualified', 'Qualified'), ('lead', 'outreach_active', 'Outreach'),
			('lead', 'engaged', 'Engaged'), ('lead', 'nurture', 'Nurture'),
			('lead', 'opportunity', 'Opportunity');`.execute(tx);
	await sql`select set_config('engine.job', '', true), set_config('engine.user_id', ${uuid(1)}, true)`.execute(
		tx,
	);
}

const party = (tx: Reader, n: number) =>
	sql`insert into party (id, kind, name, how_found)
		values (${uuid(n)}, 'person', ${`Example Person ${n}`}, 'referral')`.execute(
		tx,
	);

type Subject = { owner?: number; created_at?: string };
type Lead = Subject & { stage?: string; restricted?: boolean; client?: number };

async function lead(tx: Reader, n: number, l: Lead = {}) {
	await party(tx, n);
	await sql`insert into party_role (party_id, role, stage, owner_user_id, created_at)
		values (${uuid(n)}, 'lead', ${l.stage ?? "new"}, ${l.owner ? uuid(l.owner) : null}::uuid,
			${l.created_at ?? "2020-01-01 12:00:00+00"})`.execute(tx);
	await sql`insert into outside_id (source, value, party_id)
		values ('old_system_ref', ${`L-${n}`}, ${uuid(n)})`.execute(tx);
	if (l.restricted)
		await sql`insert into do_not_contact (party_id, reason) values (${uuid(n)}, 'Example request')`.execute(
			tx,
		);
	if (l.client) {
		await sql`update party set name = (select name from party where id = ${uuid(l.client)}) where id = ${uuid(n)}`.execute(
			tx,
		);
		await sql`update party_role set lead_client_id = ${uuid(l.client)} where party_id = ${uuid(n)}`.execute(
			tx,
		);
	}
}

type Vendor = Subject & { disposition?: "parked" | "avoid" };
async function vendor(tx: Reader, n: number, v: Vendor = {}) {
	await party(tx, n);
	await sql`insert into party_role (party_id, role, disposition, disposition_reason, owner_user_id, created_at)
		values (${uuid(n)}, 'vendor', ${v.disposition ?? null}, ${v.disposition ? "Example ruling" : null},
			${v.owner ? uuid(v.owner) : null}::uuid, ${v.created_at ?? "2020-01-01 12:00:00+00"})`.execute(
		tx,
	);
	await sql`insert into outside_id (source, value, party_id)
		values ('old_system_ref', ${`V-${n}`}, ${uuid(n)})`.execute(tx);
}

async function client(tx: Reader, n: number, status: string) {
	await party(tx, n);
	await sql`with role as (insert into party_role (party_id, role) values (${uuid(n)}, 'client'))
		insert into client (party_id, status) values (${uuid(n)}, ${status})`.execute(
		tx,
	);
}

async function closedDeal(tx: Reader, n: number) {
	await sql`insert into phase (slug, label) values ('closed', 'Closed') on conflict do nothing`.execute(
		tx,
	);
	const deal = uuid(100 + n);
	await sql`insert into deal (id, name, owner_user_id) values (${deal}, 'Example closing', ${uuid(1)})`.execute(
		tx,
	);
	await sql`insert into deal_party (deal_id, party_id, role) values (${deal}, ${uuid(n)}, 'client')`.execute(
		tx,
	);
	await sql`insert into deal_phase_change (deal_id, phase, happened_at, reason)
		values (${deal}, 'closed', '2019-10-01', 'Example closing')`.execute(tx);
	return deal;
}

const nextAction = (
	tx: Reader,
	subject: number,
	resolution?: "done" | "expired",
) =>
	sql`insert into next_step (party_id, what, resolution)
		values (${uuid(subject)}, 'Example step', ${resolution ?? null})`.execute(
		tx,
	);

const touch = (
	tx: Reader,
	n: number,
	at: string,
	kind = "call",
	summary: string | null = "Example touch",
) =>
	sql`with contact as (insert into activity (kind, happened_at, summary) values
		(${kind}, ${at}, ${summary}) returning id)
		insert into activity_about (activity_id, party_id) select id, ${uuid(n)} from contact`.execute(
		tx,
	);

const email = (
	tx: Reader,
	n: number,
	at: string,
	summary: string | null,
	subject: string,
) =>
	sql`with contact as (insert into activity (kind, happened_at, summary) values
		('email', ${at}, ${summary}) returning id),
		mail as (insert into email (activity_id, message_id, sender, subject, body)
			select id, '<' || id || '@example.test>', 'client@example.test', ${subject}, 'Example body'
			from contact)
		insert into activity_about (activity_id, party_id) select id, ${uuid(n)} from contact`.execute(
		tx,
	);

async function read(
	tx: Reader,
	cadence = DEFAULT,
	owner: string | null = null,
) {
	const quiet = await readQuietFollowUps(tx, cadence, owner);
	assert.ok(!("error" in quiet), JSON.stringify(quiet));
	return quiet;
}
const ids = async (
	tx: Reader,
	cadence = DEFAULT,
	owner: string | null = null,
) => (await read(tx, cadence, owner)).proposals.map((p) => p.subject_id);
const daysSince = async (tx: Reader, date: string) =>
	(
		await sql<{
			n: number;
		}>`select ${today} - ${date}::date as n`.execute(tx)
	).rows[0]?.n;

test("an answer has the old keys, key order, nulls and formats", () =>
	withRollback(async (tx) => {
		await seed(tx);
		await lead(tx, 10, {
			owner: 1,
			created_at: "2019-05-05 12:00:00+00",
		});
		await touch(tx, 10, "2026-01-02T12:00:00Z");
		await vendor(tx, 20);
		const quiet = await read(tx);
		const expected = {
			schema_version: "quiet-follow-ups.v1",
			cadence: { lead_days: 45, vendor_days: 90 },
			proposals: [
				{
					subject_type: "vendor",
					subject_id: uuid(20),
					party_id: uuid(20),
					ref: "V-20",
					name: "Example Person 20",
					owner_id: null,
					anchor_on: "2020-01-01",
					basis: "created_at",
					last_contact_on: null,
					next_action_date: null,
					client_id: null,
					interval_days: 90,
					due_on: "2020-03-31",
					owner: null,
					days_overdue: await daysSince(tx, "2020-03-31"),
					last_contact_kind: null,
					last_contact_summary: null,
				},
				{
					subject_type: "lead",
					subject_id: uuid(10),
					party_id: uuid(10),
					ref: "L-10",
					name: "Example Person 10",
					owner_id: uuid(1),
					anchor_on: "2026-01-02",
					basis: "last_contact",
					last_contact_on: "2026-01-02",
					next_action_date: null,
					client_id: null,
					interval_days: 45,
					due_on: "2026-02-16",
					owner: "joe",
					days_overdue: await daysSince(tx, "2026-02-16"),
					last_contact_kind: "call",
					last_contact_summary: "Example touch",
				},
			],
			sent: false,
			tasks_created: false,
		};
		assert.equal(JSON.stringify(quiet), JSON.stringify(expected));
	}));

test("each row names its latest email, call or meeting and what it said", () =>
	withRollback(async (tx) => {
		await seed(tx);
		await lead(tx, 10);
		await touch(tx, 10, "2026-01-01T12:00:00Z", "call", "An older call");
		await touch(
			tx,
			10,
			"2026-01-02T12:00:00Z",
			"meeting",
			"Toured  the\n\tsuite. ",
		);
		await lead(tx, 11);
		await touch(
			tx,
			11,
			"2026-01-02T12:00:00Z",
			"call",
			"Asked for the floor plan.",
		);
		await touch(tx, 11, "2026-01-03T12:00:00Z", "note", "A later note");
		await lead(tx, 12);
		await email(
			tx,
			12,
			"2026-01-02T12:00:00Z",
			"Sent the lease draft.",
			"Lease draft",
		);
		await lead(tx, 13);
		await email(
			tx,
			13,
			"2026-01-02T12:00:00Z",
			" \n ",
			"Fwd: Re: Lease  timing\nquestion",
		);
		await lead(tx, 14);
		await touch(tx, 14, "2026-01-02T12:00:00Z", "call", null);
		await lead(tx, 15);
		await touch(tx, 15, "2026-01-02T12:00:00Z", "call", "x".repeat(200));
		await vendor(tx, 16);
		await lead(tx, 17);
		await touch(
			tx,
			17,
			"2026-01-02T12:00:00Z",
			"call",
			`${"a".repeat(150)} parking garage, level two`,
		);
		const quiet = await read(tx);
		const contacts = new Map(
			quiet.proposals.map((p) => [
				p.subject_id,
				[p.last_contact_kind, p.last_contact_summary],
			]),
		);
		assert.deepEqual(Object.fromEntries(contacts), {
			[uuid(10)]: ["meeting", "Toured the suite."],
			[uuid(11)]: ["call", "Asked for the floor plan."],
			[uuid(12)]: ["email", "Sent the lease draft."],
			[uuid(13)]: ["email", "Lease timing question"],
			[uuid(14)]: ["call", null],
			[uuid(15)]: ["call", `${"x".repeat(159)}…`],
			[uuid(16)]: [null, null],
			[uuid(17)]: ["call", `${"a".repeat(150)} parking…`],
		});
	}));

test("leads count only in open stages when contact is allowed", () =>
	withRollback(async (tx) => {
		await seed(tx);
		const open = ["new", "qualified", "outreach_active", "engaged", "nurture"];
		for (const [i, stage] of open.entries()) await lead(tx, 10 + i, { stage });
		await lead(tx, 30, { stage: "opportunity" });
		await lead(tx, 31, { restricted: true });
		await lead(tx, 32);
		await sql`insert into party_email (party_id, address, label)
			values (${uuid(32)}, 'stopped@example.test', 'work')`.execute(tx);
		await sql`insert into candidate (source, source_key, source_row, name, qualification, status, reason)
			values ('example', 'stopped', '{"email":"stopped@example.test"}', 'Example', 'Example', 'suppressed', 'do_not_contact')`.execute(
			tx,
		);
		assert.deepEqual(await ids(tx), [10, 11, 12, 13, 14].map(uuid));
	}));

test("vendors count only when live and active, on their own cadence", () =>
	withRollback(async (tx) => {
		await seed(tx);
		await vendor(tx, 10, { created_at: "2026-01-01 12:00:00+00" });
		await vendor(tx, 11, { disposition: "parked" });
		await vendor(tx, 12, { disposition: "avoid" });
		const quiet = await read(tx, { lead_days: 45, vendor_days: 7 });
		assert.deepEqual(
			quiet.proposals.map((p) => [p.subject_id, p.interval_days, p.due_on]),
			[[uuid(10), 7, "2026-01-08"]],
		);
	}));

test("a client, linked client or deal client never takes a prospect's slot", () =>
	withRollback(async (tx) => {
		await seed(tx);
		await client(tx, 1000, "engaged");
		await client(tx, 1001, "cold");
		for (const n of [0, 1])
			await lead(tx, 10 + n, { client: 1000 + n, owner: 1 });
		await lead(tx, 12, { owner: 1 });
		await sql`with role as (insert into party_role (party_id, role) values (${uuid(12)}, 'client'))
			insert into client (party_id, status) values (${uuid(12)}, 'engaged')`.execute(
			tx,
		);
		await lead(tx, 13, { owner: 1 });
		await sql`with added as (insert into deal (name, owner_user_id) values ('Example Deal', ${uuid(1)}) returning id)
			insert into deal_party (deal_id, party_id, role) select id, ${uuid(13)}, 'client' from added`.execute(
			tx,
		);
		await lead(tx, 14, { owner: 1, created_at: "2025-01-01 12:00:00+00" });
		await lead(tx, 15, { owner: 1, created_at: "2025-02-01 12:00:00+00" });
		assert.deepEqual(await ids(tx), [14, 15].map(uuid));
		const { rows } = await sql<{ items: { subject_id: string }[] }>`
			select (${partnerQuietFollowUps(uuid(1), 2)}) as items`.execute(tx);
		assert.deepEqual(
			rows[0]?.items.map((item) => item.subject_id),
			[14, 15].map(uuid),
		);
	}));

test("a vendor under any contact hold is left out", () =>
	withRollback(async (tx) => {
		await seed(tx);
		await vendor(tx, 10);
		await vendor(tx, 11);
		await sql`with company as (insert into party (id, kind, name)
				values (${uuid(900)}, 'company', 'Example Held Company') returning id),
			hold as (insert into do_not_contact (party_id, reason) select id, 'Example request' from company)
			insert into party_company (person_id, company_id) select ${uuid(11)}, id from company`.execute(
			tx,
		);
		await vendor(tx, 12);
		await sql`insert into party_email (party_id, address, label)
			values (${uuid(12)}, 'refused@example.test', 'work')`.execute(tx);
		await sql`insert into candidate (source, source_key, source_row, name, qualification, status, reason)
			values ('example', 'refused', '{"email":"refused@example.test"}', 'Example', 'Example', 'suppressed', 'do_not_contact')`.execute(
			tx,
		);
		assert.deepEqual(await ids(tx), [uuid(10)]);
	}));

test("a quiet lead never offers an address a held party shares", () =>
	withRollback(async (tx) => {
		await seed(tx);
		await lead(tx, 14, { owner: 1 });
		await lead(tx, 15, { owner: 1 });
		await sql`with company as (insert into party (id, kind, name)
				values (${uuid(900)}, 'company', 'Example Held Company') returning id),
			hold as (insert into do_not_contact (party_id, reason) select id, 'Example request' from company)
			insert into party_email (party_id, address, label, is_primary)
			select party_id::uuid, address, 'work', true from (values
				((select id from company)::text, 'shared@example.test'),
				(${uuid(14)}, 'shared@example.test'),
				(${uuid(15)}, 'own@example.test')) v(party_id, address)`.execute(tx);
		const { rows } = await sql<{
			items: { subject_id: string; contact: { email: string | null } }[];
		}>`select (${partnerQuietFollowUps(uuid(1), 5)}) as items`.execute(tx);
		assert.deepEqual(
			rows[0]?.items.map((item) => [item.subject_id, item.contact.email]),
			[
				[uuid(14), null],
				[uuid(15), "own@example.test"],
			],
		);
	}));

test("a booked visit replaces a vendor's quiet follow-up in both reads", () =>
	withRollback(async (tx) => {
		await seed(tx);
		await vendor(tx, 10, { owner: 1 });
		await vendor(tx, 11, { owner: 1 });
		await lead(tx, 12, { owner: 1 });
		await vendor(tx, 13, { owner: 1 });
		await vendor(tx, 14, { owner: 1 });
		await party(tx, 20);
		await sql`update party set kind = 'company' where id = ${uuid(10)}`.execute(
			tx,
		);
		await sql`insert into party_company (person_id, company_id) values (${uuid(20)}, ${uuid(10)})`.execute(
			tx,
		);
		await sql`insert into party_email (party_id, address, label)
			values (${uuid(20)}, 'visit@example.test', 'work'),
				(${uuid(11)}, 'cancelled@example.test', 'work'),
				(${uuid(12)}, 'lead@example.test', 'work'),
				(${uuid(13)}, 'past@example.test', 'work'),
				(${uuid(14)}, 'private@example.test', 'work')`.execute(tx);
		const starts = new Date(Date.now() + 86_400_000).toISOString();
		const ends = new Date(Date.now() + 90_000_000).toISOString();
		const visit = { title: "Example visit", start: starts, end: ends };
		const own = [
			{
				...visit,
				attendees: [
					{ email: "Visit@Example.Test" },
					{ email: "lead@example.test" },
				],
			},
			{
				...visit,
				key: "abcd1234abcd1234",
				organizer: { email: "cancelled@example.test" },
			},
			{
				...visit,
				start: "2020-01-01T10:00:00Z",
				end: "2020-01-01T11:00:00Z",
				organizer: { email: "past@example.test" },
			},
		];
		const other = [{ ...visit, organizer: { email: "private@example.test" } }];
		for (const [partner, items] of [
			[1, own],
			[2, other],
		] as const) {
			const snapshot = { schema: "carr-calendar-agenda.v1", items };
			await sql`insert into calendar_agenda (user_id, observed_at, snapshot)
				values (${uuid(partner)}, now(), ${JSON.stringify(snapshot)}::json)`.execute(
				tx,
			);
		}
		await sql`insert into calendar_occurrence (user_id, key, revision, status, starts_at, ends_at, observed_at)
			values (${uuid(1)}, 'abcd1234abcd1234', 2, 'cancelled', ${starts}, ${ends}, now())`.execute(
			tx,
		);
		const expected = [uuid(12), uuid(11), uuid(13), uuid(14)];
		assert.deepEqual(await ids(tx, DEFAULT, "joe"), expected);
		const { rows } = await sql<{ items: { subject_id: string }[] }>`
			select (${partnerQuietFollowUps(uuid(1), 10)}) as items`.execute(tx);
		assert.deepEqual(
			rows[0]?.items.map((item) => item.subject_id),
			expected,
		);
	}));

test("an open next action on the record leaves it out of Leads Quiet", () =>
	withRollback(async (tx) => {
		await seed(tx);
		await lead(tx, 10);
		await lead(tx, 11, { owner: 1 });
		await vendor(tx, 13);
		await vendor(tx, 14);
		await sql`insert into next_step (party_id, owner_party_id, what, due_on)
			values (${uuid(11)}, ${uuid(1)}, 'Example step', ${today})`.execute(tx);
		await nextAction(tx, 14);
		await nextAction(tx, 10, "done");
		await nextAction(tx, 13, "expired");
		assert.deepEqual(await ids(tx), [10, 13].map(uuid));
	}));

test("contact and creation dates use America/Chicago days", () =>
	withRollback(async (tx) => {
		await seed(tx);
		// 03:00 UTC is still the day before in Chicago.
		await lead(tx, 10, { created_at: "2026-01-10 03:00:00+00" });
		await lead(tx, 11);
		await touch(tx, 11, "2026-01-05 03:00:00+00");
		await touch(tx, 11, "2026-01-07 03:00:00+00", "note");
		await lead(tx, 12);
		await touch(tx, 12, "2026-01-05 03:00:00+00");
		await touch(tx, 12, "2026-01-20 12:00:00+00");
		await vendor(tx, 13);
		await touch(tx, 13, "2026-02-01 05:59:00+00");
		const quiet = await read(tx, { lead_days: 1, vendor_days: 1 });
		assert.deepEqual(
			quiet.proposals.map((p) => [
				p.subject_id,
				p.basis,
				p.anchor_on,
				p.due_on,
			]),
			[
				[uuid(11), "last_contact", "2026-01-04", "2026-01-05"],
				[uuid(10), "created_at", "2026-01-09", "2026-01-10"],
				[uuid(12), "last_contact", "2026-01-20", "2026-01-21"],
				[uuid(13), "last_contact", "2026-01-31", "2026-02-01"],
			],
		);
	}));

test("rows sort by due day, then kind, then id, and filter by owner", () =>
	withRollback(async (tx) => {
		await seed(tx);
		await vendor(tx, 10, { owner: 2 });
		await lead(tx, 12, { owner: 1 });
		await lead(tx, 11);
		await lead(tx, 13, { owner: 2, created_at: "2019-01-01 12:00:00+00" });
		// The vendor falls due the same day as leads 11 and 12 and sorts after them.
		const even = { lead_days: 45, vendor_days: 45 };
		assert.deepEqual(await ids(tx, even), [13, 11, 12, 10].map(uuid));
		assert.deepEqual(await ids(tx, even, "dell"), [13, 10].map(uuid));
		assert.deepEqual(await ids(tx, even, "nobody"), []);
	}));

test("more than 1000 due rows refuse the whole list", () =>
	withRollback(async (tx) => {
		await seed(tx);
		const many = (from: number, to: number) => [
			sql`insert into party (id, kind, name, how_found)
				select ('00000000-0000-4000-9000-' || lpad(g::text, 12, '0'))::uuid, 'person',
				'Example', 'referral' from generate_series(${from}::int, ${to}::int) g`,
			sql`insert into party_role (party_id, role, stage, created_at)
				select ('00000000-0000-4000-9000-' || lpad(g::text, 12, '0'))::uuid, 'lead',
				'new', '2020-01-01' from generate_series(${from}::int, ${to}::int) g`,
		];
		for (const statement of many(1, 1000)) await statement.execute(tx);
		assert.equal((await read(tx)).proposals.length, 1000);
		for (const statement of many(1001, 1001)) await statement.execute(tx);
		assert.deepEqual(await readQuietFollowUps(tx, DEFAULT, null), {
			error: "limit_exceeded",
		});
	}));

test("a confirmed lead follow-up suppresses only that practice’s Home quiet nudge", () =>
	withRollback(async (tx) => {
		await seed(tx);
		await lead(tx, 10, { owner: 1 });
		await lead(tx, 11, { owner: 1 });
		await sql`insert into next_step (party_id, owner_party_id, what, due_on)
			values (${uuid(11)}, ${uuid(2)}, 'Review space plans', ${today} + 60)`.execute(
			tx,
		);
		const quiet = async () => {
			const {
				rows: [result],
			} = await sql<{ items: { party_id: string }[] }>`
				select (${partnerQuietFollowUps(uuid(1), 10)}) as items
			`.execute(tx);
			return result?.items.map(({ party_id }) => party_id);
		};
		assert.deepEqual(await quiet(), [uuid(10), uuid(11)]);
		await sql`insert into next_step (party_id, owner_party_id, what, due_on)
			values (${uuid(10)}, ${uuid(1)}, 'Review space plans', ${today})`.execute(
			tx,
		);
		assert.deepEqual(await quiet(), [uuid(11)]);
	}));

test("quiet check-ins replace referral vendor rows and keep Home limited to leads and vendors", () =>
	withRollback(async (tx) => {
		await seed(tx);
		await client(tx, 10, "roster");
		await client(tx, 11, "cold");
		await closedDeal(tx, 10);
		await closedDeal(tx, 11);
		await vendor(tx, 20, { owner: 1 });
		await vendor(tx, 21, { owner: 2 });
		await sql`update party_role set refers_business = true where role = 'vendor'`.execute(
			tx,
		);
		await sql`update client set owner_user_id = case party_id when ${uuid(10)} then ${uuid(1)}::uuid else ${uuid(2)}::uuid end`.execute(
			tx,
		);
		const {
			rows: [dates],
		} = await sql<{
			call: string;
			mail: string;
		}>`select (${today} - 104)::text as call, (${today} - 95)::text as mail`.execute(
			tx,
		);
		assert.ok(dates);
		await touch(tx, 10, `${dates.call}T12:00Z`);
		await touch(tx, 11, `${dates.call}T12:00Z`);
		await email(tx, 20, `${dates.mail}T12:00Z`, null, "Example plans");
		await email(tx, 10, "now", "Other mailbox", "Private example");
		await sql`insert into email_mailbox (activity_id, user_id)
			select activity_id, ${uuid(2)} from email where subject = 'Private example'`.execute(
			tx,
		);
		const quiet = await read(tx);
		assert.deepEqual(
			quiet.proposals.map((p) => [
				p.subject_type,
				p.party_id,
				p.reason,
				p.last_contact_on,
				p.last_contact_kind,
				p.last_contact_summary,
				p.days_overdue,
			]),
			[
				[
					"past_client",
					uuid(10),
					"Past client — no contact in 104 days",
					dates.call,
					"call",
					"Example touch",
					14,
				],
				[
					"referral_source",
					uuid(20),
					"Referral source — no contact in 95 days",
					dates.mail,
					"email",
					"Example plans",
					5,
				],
			],
		);
		assert.deepEqual(await ids(tx, DEFAULT, "dell"), []);
		await lead(tx, 30, { owner: 1 });
		const { rows } = await sql<{
			items: { subject_type: string }[];
		}>`select (${partnerQuietFollowUps(uuid(1), 10)}) as items`.execute(tx);
		assert.deepEqual(
			rows[0]?.items.map((p) => p.subject_type),
			["lead", "vendor"],
		);
		await touch(tx, 10, "now", "meeting");
		await sql`with reached as (insert into activity (kind, happened_at, reached, summary) values ('note', now(), true, 'Example text') returning id)
			insert into activity_about (activity_id, party_id) select id, ${uuid(20)} from reached`.execute(
			tx,
		);
		assert.deepEqual(await ids(tx), [uuid(30)]);
	}));

test("a roster client needs a win for a past-client check-in but can qualify as a referral source", () =>
	withRollback(async (tx) => {
		await seed(tx);
		await client(tx, 10, "roster");
		await touch(tx, 10, "2020-01-01T12:00Z");
		assert.deepEqual(await ids(tx), []);
		await sql`insert into party_role (party_id, role) values (${uuid(10)}, 'vendor')`.execute(
			tx,
		);
		assert.deepEqual(await ids(tx), []);
		await sql`update party_role set refers_business = true where party_id = ${uuid(10)} and role = 'vendor'`.execute(
			tx,
		);
		assert.deepEqual(
			(await read(tx)).proposals.map((p) => p.subject_type),
			["referral_source"],
		);
		await closedDeal(tx, 10);
		assert.deepEqual(
			(await read(tx)).proposals.map((p) => p.subject_type),
			["past_client"],
		);
	}));

test("a deal call resets quiet check-ins and private deal mail counts only in its mailbox", () =>
	withRollback(async (tx) => {
		await seed(tx);
		await client(tx, 10, "roster");
		const deal = await closedDeal(tx, 10);
		await touch(tx, 10, "2020-01-01T12:00Z");
		await sql`with message as (
			insert into activity (kind, happened_at, summary) values ('email', now(), 'Private example') returning id
		), mail as (
			insert into email (activity_id, message_id, sender, subject, body)
			select id, '<deal@example.test>', 'client@example.test', 'Private subject', 'Example body' from message returning activity_id
		), mailbox as (
			insert into email_mailbox (activity_id, user_id) select activity_id, ${uuid(2)} from mail
		)
		insert into activity_about (activity_id, deal_id) select id, ${deal} from message`.execute(
			tx,
		);
		assert.deepEqual(
			(await read(tx)).proposals.map((p) => p.last_contact_summary),
			["Example touch"],
		);
		await sql`select set_config('engine.user_id', ${uuid(2)}, true)`.execute(
			tx,
		);
		assert.deepEqual(await ids(tx), []);
		await sql`select set_config('engine.user_id', ${uuid(1)}, true)`.execute(
			tx,
		);
		await sql`with call as (
			insert into activity (kind, happened_at) values ('call', now()) returning id
		) insert into activity_about (activity_id, deal_id) select id, ${deal} from call`.execute(
			tx,
		);
		assert.deepEqual(await ids(tx), []);
	}));

test("clients with open deals and held referral sources cannot fall back to vendor reminders", () =>
	withRollback(async (tx) => {
		await seed(tx);
		await client(tx, 10, "engaged");
		await closedDeal(tx, 10);
		await touch(tx, 10, "2020-01-01T12:00Z");
		await sql`insert into party_role (party_id, role, refers_business, created_at)
			values (${uuid(10)}, 'vendor', true, '2020-01-01')`.execute(tx);
		assert.deepEqual(await ids(tx), [uuid(10)]);
		await sql`with added as (insert into deal (name, owner_user_id) values ('Example Deal', ${uuid(1)}) returning id)
			insert into deal_party (deal_id, party_id, role) select id, ${uuid(10)}, 'client' from added`.execute(
			tx,
		);
		await vendor(tx, 20);
		await sql`update party_role set refers_business = true where role = 'vendor'`.execute(
			tx,
		);
		await sql`insert into do_not_contact (party_id, reason) values (${uuid(20)}, 'Example hold')`.execute(
			tx,
		);
		assert.deepEqual(await ids(tx), []);
	}));
