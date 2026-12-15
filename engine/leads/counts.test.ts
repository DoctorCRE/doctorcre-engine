import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql, type Transaction } from "kysely";
import type { DB } from "../next-database.d.ts";
import { connect } from "../reader.ts";
import { copyTest } from "../test-copy.ts";
import { readNextLeadBoard } from "./board.ts";
import { readLeadCounts } from "./counts.ts";

const uuid = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

type Reader = Transaction<DB>;
const copy = copyTest();
const db = connect<DB>(copy.connectionString);

async function groupIds(
	tx: Reader,
	group: "hot-leads" | "engaged" | "etl-sent",
) {
	const board = await readNextLeadBoard(tx, group);
	assert.ok("leads" in board);
	return board.leads.map(({ party_id }) => party_id).sort();
}

before(copy.setup);
after(async () => {
	await db.destroy();
	await copy.cleanup();
});

async function withRollback(run: (tx: Reader) => Promise<void>) {
	const tx = await db.startTransaction().execute();
	try {
		await sql`set local search_path = next`.execute(tx);
		await run(tx as Reader);
	} finally {
		await tx.rollback().execute();
	}
}

async function seed(tx: Reader) {
	await sql`select set_config('engine.job', 'old_system', true)`.execute(tx);
	await sql`with partner as (insert into party (id, kind, name)
			values (${uuid(1)}, 'person', 'Example Partner') returning id)
		insert into app_user (id, slug, is_account_partner) select id, 'example-partner', true from partner`.execute(
		tx,
	);
	await sql`insert into how_found (slug, label) values ('referral', 'Referral'), ('inbound', 'Inbound');
		insert into role (slug, label) values ('lead', 'Lead'), ('vendor', 'Vendor'),
			('client', 'Client'), ('client_contact', 'Client contact');
		insert into stage (role, slug, label) values ('lead', 'new', 'New'),
			('lead', 'nurture', 'Nurture'), ('lead', 'outreach_active', 'Outreach Active'),
			('lead', 'engaged', 'Engaged'), ('lead', 'opportunity', 'Opportunity'), ('lead', 'archived', 'Archived');
		-- These rows stand in for mail intake and an evidenced archive.
		alter table lead_email_attention disable trigger lead_email_attention_change;
		alter table party_role disable trigger lead_stage_needs_evidence`.execute(
		tx,
	);
	await sql`select set_config('engine.job', '', true), set_config('engine.user_id', ${uuid(1)}, true)`.execute(
		tx,
	);
}

type Lead = {
	stage?: string;
	quiet?: boolean;
	captureDaysAgo?: number;
	attention?: "pending" | "acknowledged";
	restricted?: boolean;
	client?: "itself" | "linked" | "deal";
};

const party = (tx: Reader, n: number, howFound = "referral") =>
	sql`insert into party (id, kind, name, how_found)
		values (${uuid(n)}, 'person', ${`Example Person ${n}`}, ${howFound})`.execute(
		tx,
	);

async function client(tx: Reader, n: number) {
	await sql`with role as (insert into party_role (party_id, role) values (${uuid(n)}, 'client'))
		insert into client (party_id, status) values (${uuid(n)}, 'engaged')`.execute(
		tx,
	);
}

async function lead(tx: Reader, n: number, l: Lead = {}) {
	await party(tx, n, l.captureDaysAgo === undefined ? "referral" : "inbound");
	await sql`insert into party_role (party_id, role, stage, created_at)
		values (${uuid(n)}, 'lead', ${l.stage ?? "new"},
			${l.quiet ? sql`'2020-01-01'::timestamptz` : sql`now() - make_interval(hours => ${(l.captureDaysAgo ?? 0) * 24})`})`.execute(
		tx,
	);
	if (l.attention)
		await sql`insert into lead_email_attention (party_id, activity_id, acknowledged_by_user_id, acknowledged_at)
			values (${uuid(n)}, ${uuid(n + 1000)},
				${l.attention === "acknowledged" ? uuid(1) : null}::uuid,
				${l.attention === "acknowledged" ? sql`now()` : sql`null`})`.execute(
			tx,
		);
	if (l.restricted)
		await sql`insert into do_not_contact (party_id, reason) values (${uuid(n)}, 'Example request')`.execute(
			tx,
		);
	if (l.client === "itself") await client(tx, n);
	if (l.client === "linked") {
		await party(tx, n + 500);
		await client(tx, n + 500);
		await sql`update party set name = ${`Example Person ${n + 500}`} where id = ${uuid(n)}`.execute(
			tx,
		);
		await sql`update party_role set lead_client_id = ${uuid(n + 500)}
			where party_id = ${uuid(n)} and role = 'lead'`.execute(tx);
	}
	if (l.client === "deal")
		await sql`with added as (insert into deal (name, owner_user_id) values ('Example Deal', ${uuid(1)}) returning id)
			insert into deal_party (deal_id, party_id, role) select id, ${uuid(n)}, 'client_contact' from added`.execute(
			tx,
		);
}

async function activity(
	tx: Reader,
	n: number,
	kind: "email" | "call" | "meeting",
	from: number | null = null,
	reached: boolean | null = null,
	daysAgo = 0,
) {
	const id = uuid(n + 2000);
	await sql`with recorded as (
		insert into activity (id, kind, happened_at, from_party_id, reached)
		values (${id}, ${kind}, now() - make_interval(hours => ${daysAgo * 24}),
			${from === null ? null : uuid(from)}, ${reached}) returning id
	)
	insert into activity_about (activity_id, party_id) select id, ${uuid(n)} from recorded`.execute(
		tx,
	);
	return id;
}

async function emailCapture(tx: Reader, n: number) {
	const id = await activity(tx, n, "email", n);
	const sender = `prospect-${n}@example.test`;
	await sql`with filed as (
		insert into email (activity_id, imported, sender, subject, body)
		values (${id}, true, ${sender}, 'Example inquiry', 'Example message') returning activity_id
	), mailbox_copy as (
		insert into email_mailbox (activity_id, user_id)
		select activity_id, ${uuid(1)} from filed returning activity_id, user_id
	)
	insert into lead_email_source (activity_id, party_id, mailbox_user_id, prospect, evidence)
	select activity_id, ${uuid(n)}, user_id, jsonb_build_object('name', 'Example Prospect', 'email', ${sender}::text), 'Example evidence'
	from mailbox_copy`.execute(tx);
}

test("counts only leads the board shows unfiltered: pending email attention, a lead's quiet follow-up past its due day, and active outreach", () =>
	withRollback(async (tx) => {
		await seed(tx);
		await lead(tx, 10, { attention: "pending" });
		await lead(tx, 11, { attention: "pending", stage: "nurture" });
		await lead(tx, 12, { attention: "acknowledged" });
		await lead(tx, 13, { attention: "pending", stage: "archived" });
		await lead(tx, 14, { attention: "pending", restricted: true });
		await lead(tx, 15, { attention: "pending", client: "itself" });
		await lead(tx, 16, { attention: "pending", client: "linked" });
		await lead(tx, 17, { attention: "pending", client: "deal" });
		await lead(tx, 20, { quiet: true });
		await lead(tx, 21, { quiet: true, stage: "nurture" });
		await lead(tx, 22, { quiet: true, client: "linked" });
		await lead(tx, 23, { quiet: true, client: "deal" });
		await lead(tx, 24);
		await lead(tx, 25, { stage: "outreach_active" });
		await lead(tx, 26, { stage: "outreach_active", restricted: true });
		await lead(tx, 27, { stage: "outreach_active", client: "linked" });
		await party(tx, 30);
		await sql`insert into party_role (party_id, role, created_at)
			values (${uuid(30)}, 'vendor', '2020-01-01')`.execute(tx);
		assert.deepEqual(await readLeadCounts(tx), {
			schema_version: "lead-counts.v1",
			new_from_email: 2,
			follow_ups_late: 2,
			outreach_active: 1,
			hot_leads: 0,
			engaged: 0,
			etl_sent: 0,
		});
	}));

test("recent inbound email and web captures count once per open lead and decay from capture", () =>
	withRollback(async (tx) => {
		await seed(tx);
		await lead(tx, 10, {
			captureDaysAgo: 60,
			attention: "acknowledged",
			stage: "nurture",
		});
		await lead(tx, 11, { captureDaysAgo: 61 });
		await lead(tx, 12, { captureDaysAgo: 1, stage: "archived" });
		await lead(tx, 13, { captureDaysAgo: 1, restricted: true });
		await lead(tx, 14, { captureDaysAgo: 1, client: "linked" });
		await lead(tx, 15, { quiet: true });
		await lead(tx, 16, { quiet: true });
		await lead(tx, 17);
		await lead(tx, 18, { captureDaysAgo: -1 });
		await lead(tx, 19, { captureDaysAgo: 1, client: "itself" });
		await lead(tx, 20, { captureDaysAgo: 1, client: "deal" });
		await emailCapture(tx, 15);
		await sql`with account as (
			insert into social_account (id, platform, owner_party_id, handle)
			values (${uuid(90)}, 'facebook', ${uuid(1)}, 'example-account') returning id
		), concept as (
			insert into idea (id, angle, hook, pillar, is_exploration)
			values (${uuid(91)}, 'Example angle', 'Example hook', 'Example pillar', true) returning id
		), published as (
			insert into post (id, social_account_id, platform, format, scheduled_at, status, published_at, platform_post_id, idea_id)
			select ${uuid(92)}, account.id, 'facebook', 'text', now(), 'published', now(), 'example-post', concept.id
			from account, concept returning id
		)
			insert into tracked_link (code, post_id, destination, offer)
			select 'sample1', id, 'https://example.test/inquire/sample1', 'lease_timeline_audit' from published`.execute(
			tx,
		);
		await sql`insert into marketing_inquiry (id, received_at, link_code, post_id, offer, name, email, outcome, party_id)
			values (${uuid(93)}, now(), 'sample1', ${uuid(92)}, 'lease_timeline_audit', 'Example Prospect', 'web@example.test', 'known_contact', ${uuid(16)}),
				(${uuid(94)}, now(), 'sample1', ${uuid(92)}, 'lease_timeline_audit', 'Example Prospect', 'web@example.test', 'known_contact', ${uuid(15)}),
				(${uuid(95)}, now() - interval '61 days', 'sample1', ${uuid(92)}, 'lease_timeline_audit', 'Example Prospect', 'web@example.test', 'known_contact', ${uuid(17)})`.execute(
			tx,
		);
		assert.equal((await readLeadCounts(tx)).hot_leads, 3);
		assert.equal((await readLeadCounts(tx, { hotLeadDays: 30 })).hot_leads, 2);
		assert.deepEqual(await groupIds(tx, "hot-leads"), [10, 15, 16].map(uuid));
	}));

test("Engaged counts recorded conversations, inbound responses and meetings for open leads", () =>
	withRollback(async (tx) => {
		await seed(tx);
		for (const n of [10, 12, 13, 14, 15, 16, 17, 20, 21]) await lead(tx, n);
		await lead(tx, 11, { stage: "nurture" });
		await lead(tx, 18, { stage: "engaged" });
		await lead(tx, 19, { stage: "archived" });
		await lead(tx, 22, { stage: "opportunity" });
		await activity(tx, 10, "call", null, true);
		await activity(tx, 11, "meeting");
		await activity(tx, 12, "email", 12);
		await activity(tx, 13, "email", 1);
		await activity(tx, 14, "call", null, false);
		await activity(tx, 15, "call");
		await emailCapture(tx, 16);
		await activity(tx, 17, "email");
		await activity(tx, 19, "call", null, true);
		await activity(tx, 20, "meeting", null, null, 1);
		await activity(tx, 21, "call", null, true, -1);
		await activity(tx, 22, "meeting");
		const counts = await readLeadCounts(tx);
		assert.equal(counts.engaged, 4);
		assert.equal(counts.etl_sent, 1);
		assert.deepEqual(await groupIds(tx, "engaged"), [10, 11, 12, 22].map(uuid));
		assert.deepEqual(await groupIds(tx, "etl-sent"), [22].map(uuid));
		assert.deepEqual(await groupIds(tx, "hot-leads"), [16].map(uuid));
	}));

test("a lead whose address was stopped is left out of every count", () =>
	withRollback(async (tx) => {
		await seed(tx);
		await lead(tx, 10, { stage: "opportunity" });
		await lead(tx, 11, { stage: "opportunity" });
		await sql`insert into party_email (party_id, address, label)
			values (${uuid(11)}, 'stopped@example.test', 'work')`.execute(tx);
		await sql`insert into candidate (source, source_key, source_row, name, qualification, status, reason)
			values ('example', 'stopped', '{"email":"stopped@example.test"}', 'Example', 'Example', 'suppressed', 'do_not_contact')`.execute(
			tx,
		);
		assert.equal((await readLeadCounts(tx)).etl_sent, 1);
	}));

test("ETL Sent uses the Opportunity stage among open leads", () =>
	withRollback(async (tx) => {
		await seed(tx);
		await lead(tx, 10, { stage: "opportunity" });
		await lead(tx, 11, { stage: "opportunity", client: "itself" });
		await lead(tx, 12, { stage: "opportunity", restricted: true });
		await lead(tx, 13, { stage: "engaged" });
		assert.equal((await readLeadCounts(tx)).etl_sent, 1);
		assert.deepEqual(await groupIds(tx, "etl-sent"), [uuid(10)]);
		assert.deepEqual(await groupIds(tx, "engaged"), []);
	}));

test("an empty board returns zeros for every count", () =>
	withRollback(async (tx) => {
		assert.deepEqual(await readLeadCounts(tx), {
			schema_version: "lead-counts.v1",
			new_from_email: 0,
			follow_ups_late: 0,
			outreach_active: 0,
			hot_leads: 0,
			engaged: 0,
			etl_sent: 0,
		});
	}));

test("a quiet lead due today is not late yet", () =>
	withRollback(async (tx) => {
		await seed(tx);
		await lead(tx, 10);
		// Noon on a Chicago day, so no hour of the real clock or daylight saving moves it.
		await sql`with contact as (insert into activity (kind, happened_at, summary)
				values ('call', ((now() at time zone 'America/Chicago')::date - 45 + time '12:00')
					at time zone 'America/Chicago', 'Example touch') returning id)
			insert into activity_about (activity_id, party_id) select id, ${uuid(10)} from contact`.execute(
			tx,
		);
		assert.equal((await readLeadCounts(tx)).follow_ups_late, 0);
		await sql`update activity set happened_at = happened_at - interval '1 day'`.execute(
			tx,
		);
		assert.equal((await readLeadCounts(tx)).follow_ups_late, 1);
	}));
