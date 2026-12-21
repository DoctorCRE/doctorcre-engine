import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { readDocAttention } from "./doc-attention.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { readRankedHome } from "./doc-rank.ts";
import { readCoveredHome } from "./home-inbox.ts";
import { nextPartnerRead } from "./next-connection.ts";
import { readSchema } from "./test-copy.ts";
import {
	cleanup,
	client,
	connectionString,
	db,
	deal,
	dealWithoutRoles,
	lead,
	listingAgent,
	other,
	owner,
	setup,
} from "./test-doc-mcp.ts";
import { doorTest } from "./test-door.ts";

// Still Jan 3 in Chicago.
const at = "2026-01-04T01:00:00Z";
const rank = () =>
	nextPartnerRead(connectionString, "joe", (tx) =>
		docLinkOwnerTransaction(connectionString, owner, (ownerDb) =>
			readRankedHome(tx, owner, "joe", at, undefined, ownerDb),
		),
	);

async function work(record: string, created: string, state = "ready") {
	const id = randomUUID();
	await db.query(
		`
		with event as (
			insert into doc_event (occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
			values ($1, 'deal_quiet', $2, 'deal', $3, '1') returning id
		)
		insert into doc_work (id, event_id, owner_user_id, state, title, why_now, finished_at, created_at, run_ceiling_seconds, spend_ceiling_cents)
		select $1::text::uuid, id, $2, $4, 'Private review', 'Ready for review', $5, $5, 120, 10 from event`,
		[id, owner, record, state, created],
	);
	return id;
}

test("a Doc draft joins Home and reply review only after Approve", async (t) => {
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	const partner = { user: "partner_a" };
	const person = randomUUID(),
		workId = randomUUID(),
		mail = randomUUID(),
		draft = randomUUID();
	await door.db.query(await readSchema("add-doc-preferences.sql"));
	await door.db.query(`
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${person}', 'person', 'Example Partner');
		insert into app_user (id, slug, is_account_partner) values ('${person}', '${partner.user}', true);
		insert into activity (id, kind, happened_at) values ('${mail}', 'email', now());
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${mail}', 'doc-draft@example.test', 'sender@example.test', 'Review plans', 'Example email');
		insert into email_mailbox (activity_id, user_id) values ('${mail}', '${person}');
		insert into activity_about (activity_id, party_id) values ('${mail}', '${person}');
		with event as (
			insert into doc_event (occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
			values (
				'example-email', 'email_unanswered', '${person}', 'activity', '${mail}',
				(select id::text from change where table_name = 'email' and record = jsonb_build_object('activity_id', '${mail}'::uuid) order by id desc limit 1)
			) returning id
		)
		insert into doc_work (id, event_id, owner_user_id, state, title, why_now, finished_at, run_ceiling_seconds, spend_ceiling_cents)
			select '${workId}', id, '${person}', 'ready', 'Review plans', 'Plan received', now(), 1200, 25 from event;
		set local engine.job = 'doc_work';
		insert into reply_draft (id, doc_work_id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
			values ('${draft}', '${workId}', '${mail}', '${person}', 'doc_work', 'Re: Review plans', 'Draft only', 'Example email');
	`);
	const read = (path: string) =>
		door.request(
			partner,
			path,
			{ method: "GET" },
			{ HOME_INBOX_READ_SCHEMA: "next" },
		);
	const body = async (path: string) => {
		const response = await read(path);
		assert.equal(response.status, 200, await response.clone().text());
		return response.text();
	};
	const ranked = async () =>
		JSON.parse(await body("doc/work/ranked")) as Awaited<
			ReturnType<typeof readRankedHome>
		>;
	const home = () => body("home/inbox?view=dashboard&contract=home-inbox.v6");
	const reply = `reply-drafts/${draft}`;
	const card = `home/cards/reply_draft:${draft}`;
	const before = await ranked();
	assert.deepEqual(before.unavailable_sources, []);
	assert.ok(
		before.items.some(
			(item) => item.kind === "doc_work" && item.record.ref.id === workId,
		),
	);
	assert.ok(!JSON.stringify(before).includes(draft));
	assert.ok(!(await home()).includes(draft));
	assert.equal((await read(card)).status, 404);
	assert.equal((await read(reply)).status, 404);

	const ready = await read("doc/work/ready");
	assert.equal(ready.status, 200);
	const {
		items: [item],
	} = await ready.json<{
		items: { version: string; drafts: { id: string }[] }[];
	}>();
	assert.equal(item?.drafts[0]?.id, draft);
	assert.ok(item);
	const [status, result] = await door.save(
		partner,
		`doc/work/${workId}/approve`,
		{ idempotency_key: randomUUID(), version: item.version },
	);
	assert.equal(status, 200, JSON.stringify(result));
	assert.equal(result.state, "approved");
	const after = await ranked();
	assert.deepEqual(after.unavailable_sources, []);
	assert.ok(
		after.items.some(
			(entry) => entry.kind === "email" && entry.record.href.includes(draft),
		),
	);
	assert.ok(
		!after.items.some(
			(entry) => entry.kind === "doc_work" && entry.record.ref.id === workId,
		),
	);
	assert.ok((await home()).includes(draft));
	assert.ok((await body(card)).includes(draft));
	assert.partialDeepStrictEqual(JSON.parse(await body(reply)), {
		draft_id: draft,
		status: "pending",
	});
	assert.equal(
		(await door.db.query("select from reply_draft_release")).rowCount,
		0,
	);
});

test("Central dates, timed preps, fees and waiting time rank together", async (t) => {
	await setup();
	t.after(cleanup);
	const near = randomUUID(),
		proposed = randomUUID(),
		later = randomUUID();
	const late = randomUUID(),
		recent = randomUUID(),
		today = randomUUID(),
		move = randomUUID();
	const high = await work(dealWithoutRoles, "2026-01-02");
	const old = await work(randomUUID(), "2025-12-20");
	const newer = await work(randomUUID(), "2025-12-25");
	const tied = await work(randomUUID(), "2025-12-25");
	const queued = await work(deal, "2025-11-01", "queued");
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into deal_party (deal_id, party_id, role) values ('${dealWithoutRoles}', '${client}', 'client');
		insert into commission (deal_id, expected) values ('${deal}', 5000), ('${dealWithoutRoles}', 25000);
		insert into party_email (party_id, address, label) values ('${listingAgent}', 'guest@example.test', 'work');
		insert into next_step (id, deal_id, what, owner_party_id, due_on, item_title, source_ref) values
			('${late}', '${deal}', 'Check plans', '${owner}', '2025-12-29', 'Check plans', 'synthetic_fixture'),
			('${recent}', '${deal}', 'Verify terms', '${owner}', '2026-01-02', 'Verify terms', 'synthetic_fixture'),
			('${today}', '${deal}', 'Check space', '${owner}', '2026-01-03', 'Check space', 'synthetic_fixture'),
			('${move}', '${deal}', 'Call back', '${owner}', null, 'Call back', 'synthetic_fixture');
		set local engine.job = '';
		set local engine.user_id = '${owner}';
		insert into critical_date (id, deal_id, kind, due_on, source, created_at) values
			('${near}', '${deal}', 'lease_end', '2026-01-06', 'Test', '2025-12-29'),
			('${later}', '${deal}', 'rent_start', '2026-01-07', 'Test', '2025-12-30'),
			('${proposed}', '${deal}', 'other', '2026-01-03', 'Test', '2025-12-01');
		update critical_date set status = 'open' where id in ('${near}', '${later}');
		commit;
	`);
	const first = "a000000000000001",
		last = "a000000000000002";
	const meeting = (key: string, hour: number) => ({
		key,
		title: "Test meeting",
		start: `2026-01-04T0${hour}:00:00Z`,
		end: `2026-01-04T0${hour}:30:00Z`,
		location: "Online",
		organizer: { name: "Guest", email: "guest@example.test" },
		attendees: [],
	});
	await db.query("begin; set local engine.job = 'mail_capture'");
	await db.query(
		"insert into calendar_agenda (user_id, observed_at, snapshot) values ($1, $2, $3)",
		[
			owner,
			at,
			{
				schema: "carr-calendar-agenda.v1",
				observed_at: at,
				warnings: [],
				follow_up_reviews: [],
				items: [meeting(last, 4), meeting(first, 2)],
			},
		],
	);
	await db.query("commit");

	const { items, unavailable_sources } = await rank();
	assert.deepEqual(unavailable_sources, []);
	assert.ok(items.every((item) => item.rank_reason.trim()));
	const order = [
		near,
		late,
		recent,
		first,
		last,
		today,
		high,
		move,
		old,
		...[newer, tied].sort(),
		later,
	];
	const ids = items.map((item) => item.record.ref.id);
	assert.deepEqual(
		ids.filter((id) => order.includes(id)),
		order,
	);
	assert.ok(!ids.includes(proposed) && !ids.includes(queued));
	const why = (id: string) =>
		items.find((item) => item.record.ref.id === id)?.rank_reason;
	assert.equal(why(near), "Confirmed date in 3 days");
	assert.equal(why(late), "5 days overdue");
	assert.equal(why(recent), "1 day overdue");
	assert.equal(why(first), "Due today");
	assert.match(why(high) ?? "", /estimated fee/i);
	assert.match(why(old) ?? "", /waiting/i);
	assert.ok(!ids.includes(dealWithoutRoles));
});

test("Cover keeps the acting partner's private ranking and signals separate", async (t) => {
	await setup();
	t.after(cleanup);
	const ready = await work(deal, "2026-01-01");
	const step = randomUUID(),
		signal = randomUUID();
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into next_step (id, deal_id, owner_party_id, what, item_title, source_ref)
		values ('${step}', '${deal}', '${owner}', 'Private reminder', 'Private reminder', 'synthetic_fixture');
		insert into doc_preference_signal (user_id, signal, job_kind, source_action_id)
		values ('${owner}', 'rejected_work', 'deal_quiet', 'rejected_work/${signal}');
		commit;
	`);
	const mine = await rank();
	for (const id of [ready, step])
		assert.ok(mine.items.some((item) => item.record.ref.id === id));
	await nextPartnerRead(connectionString, "dell", async (tx) => {
		const cover = await readCoveredHome(tx, other, at);
		assert.partialDeepStrictEqual(cover, { cover: { user_id: owner } });
		const ranked = await docLinkOwnerTransaction(
			connectionString,
			other,
			async (ownerDb) => {
				const args = [tx, other, "dell", at, undefined, ownerDb] as const;
				const home = await readRankedHome(...args);
				const doc = await readDocAttention(...args);
				assert.deepEqual(doc.items, home.items.slice(0, 20));
				return home;
			},
		);
		assert.deepEqual(ranked.unavailable_sources, []);
		for (const id of [ready, step, signal])
			assert.ok(!JSON.stringify([cover, ranked]).includes(id));
	});
});

async function overdueStep() {
	const {
		rows: [step],
	} = await db.query<{ id: string }>(
		`
		with stamp as (select set_config('engine.job', 'old_system', true))
		update next_step set due_on = '2025-12-29' from stamp
		where deal_id = $1 and owner_party_id = $2 returning id`,
		[deal, owner],
	);
	assert.ok(step);
	return step.id;
}

test("a proposed date can change the board label without demoting a blocked deal", async (t) => {
	await setup();
	t.after(cleanup);
	const overdue = await overdueStep();
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into deal_party (deal_id, party_id, role) values ('${dealWithoutRoles}', '${client}', 'client');
		insert into critical_date (deal_id, kind, due_on, source)
		values ('${dealWithoutRoles}', 'other', (now() at time zone 'America/Chicago')::date + 1, 'Test');
		commit;
	`);
	const { items, unavailable_sources } = await rank();
	assert.deepEqual(unavailable_sources, []);
	const blocked = items.find((item) => item.record.ref.id === dealWithoutRoles);
	assert.equal(blocked?.attention?.reason, "Date due within 7d");
	assert.equal(blocked.tier, 1);
	assert.equal(blocked.rank_reason, "Blocked deal");
	assert.ok(
		items.indexOf(blocked) <
			items.findIndex((item) => item.record.ref.id === overdue),
	);
});

test("an unavailable agenda leaves overdue Home moves ranked", async (t) => {
	await setup();
	t.after(cleanup);
	const overdue = await overdueStep();
	const before = await rank();
	assert.deepEqual(before.unavailable_sources, []);
	await db.query("revoke select on calendar_agenda from engine_reader");
	const { items, unavailable_sources } = await rank();
	assert.deepEqual(unavailable_sources, ["meeting_preps"]);
	assert.equal(
		items.find((item) => item.record.ref.id === overdue)?.rank_reason,
		"5 days overdue",
	);
	assert.deepEqual(items, before.items);
});

test("an agenda outage keeps confirmed lead follow-ups ahead of less overdue moves", async (t) => {
	await setup();
	t.after(cleanup);
	const overdue = await overdueStep();
	const followUp = randomUUID();
	await db.query(`
		begin;
		set local engine.user_id = '${owner}';
		insert into next_step (id, party_id, owner_party_id, what, due_on)
		values ('${followUp}', '${lead}', '${owner}', 'Review space plans', '2025-12-28');
		commit;
	`);
	const before = await rank();
	assert.deepEqual(before.unavailable_sources, []);
	assert.equal(before.items[0]?.record.ref.id, followUp);
	assert.equal(before.items[1]?.record.ref.id, overdue);
	await db.query("revoke select on calendar_agenda from engine_reader");
	const { items, unavailable_sources } = await rank();
	assert.deepEqual(unavailable_sources, ["meeting_preps"]);
	assert.equal(items[0]?.record.ref.id, followUp);
	assert.equal(items[0]?.rank_reason, "6 days overdue");
	assert.deepEqual(items, before.items);
});

test("only undecided suggestions move off Home and Ask Doc at 21 days", async (t) => {
	await setup();
	t.after(cleanup);
	const older = randomUUID(),
		boundary = randomUUID(),
		current = randomUUID();
	const property = randomUUID(),
		feedback = randomUUID();
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into property (id, address) values ('${property}', 'Example Suite');
		insert into home_update (id, user_id, deal_id, kind, what, property_id, created_at)
			values ('${feedback}', '${owner}', '${deal}', 'tour_feedback', 'Check parking', '${property}', '2025-11-01');
		insert into deal (id, name, owner_user_id) values ('${older}', 'Old plans', '${owner}'), ('${current}', 'Current plans', '${owner}');
		set local engine.job = 'workflow_suggestions';
		insert into proposal (id, kind, deal_id, what, todo_key, evidence, proposed_by_job, created_at)
			select id::uuid, 'workflow_step', case when age = 21 then '${deal}'::uuid else id::uuid end, title, 'representation', 'Example', 'workflow_suggestions',
				'${at}'::timestamptz - age * interval '1 day'
			from (values ('${older}', 'Old plans', 22), ('${boundary}', 'Boundary plans', 21), ('${current}', 'Current plans', 20)) as p(id,title,age);
		insert into attention_release_assignment (recipient_id, source_kind, source_id, tier, release_at)
			select '${owner}', 'proposal', id, 2, created_at from proposal where kind = 'workflow_step';
		commit;
	`);
	const home = await rank();
	assert.deepEqual(home.unavailable_sources, []);
	const ids = home.items.map((item) => item.record.ref.id);
	assert.ok(ids.includes(current));
	assert.ok(ids.includes(feedback));
	assert.ok(!ids.includes(older) && !ids.includes(boundary));
	assert.deepEqual(
		home.older_suggestions.map((item) => item.id).sort(),
		[older, boundary].sort(),
	);
	const doc = await nextPartnerRead(connectionString, "joe", (tx) =>
		docLinkOwnerTransaction(connectionString, owner, (ownerDb) =>
			readDocAttention(tx, owner, "joe", at, undefined, ownerDb),
		),
	);
	assert.deepEqual(doc.items, home.items.slice(0, 20));
	assert.equal(doc.total, home.items.length);
	assert.equal(
		(
			await db.query(
				"select id from proposal where kind = 'workflow_step' and status = 'pending'",
			)
		).rowCount,
		3,
	);
});

test("confirmed critical dates on Home include overdue and 30-day deadlines and exclude dates 31+ days out", async (t) => {
	await setup();
	t.after(cleanup);
	const overdueDate = randomUUID(),
		day30Date = randomUUID(),
		day31Date = randomUUID(),
		farOffDate = randomUUID();
	await db.query(`
		begin;
		set local engine.user_id = '${owner}';
		insert into critical_date (id, deal_id, kind, due_on, source, created_at) values
			('${overdueDate}', '${deal}', 'loi_expiry', '2026-01-01', 'Test', '2025-12-20'),
			('${day30Date}', '${deal}', 'option_notice', '2026-02-02', 'Test', '2025-12-21'),
			('${day31Date}', '${deal}', 'rent_start', '2026-02-03', 'Test', '2025-12-22'),
			('${farOffDate}', '${deal}', 'lease_end', '2033-07-01', 'Test', '2025-12-23');
		update critical_date set status = 'open'
			where id in ('${overdueDate}', '${day30Date}', '${day31Date}', '${farOffDate}');
		commit;
	`);
	const { items, unavailable_sources } = await rank();
	assert.deepEqual(unavailable_sources, []);
	const ids = items.map((item) => item.record.ref.id);
	assert.ok(ids.includes(overdueDate), "overdue critical date stays on Home");
	assert.ok(
		ids.includes(day30Date),
		"30-day boundary critical date stays on Home",
	);
	assert.ok(!ids.includes(day31Date), "31-day critical date stays off Home");
	assert.ok(!ids.includes(farOffDate), "2033 lease expiration stays off Home");
});

test("doc_work carries an unambiguous deal_id from deal, critical_date, or single-deal activity, and omits it otherwise", async (t) => {
	await setup();
	t.after(cleanup);
	const dateId = randomUUID(),
		singleAct = randomUUID(),
		multiAct = randomUUID(),
		partyAct = randomUUID();
	const dealWorkId = randomUUID(),
		dateWorkId = randomUUID(),
		singleActWorkId = randomUUID(),
		multiActWorkId = randomUUID(),
		partyActWorkId = randomUUID(),
		partyWorkId = randomUUID();
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into activity (id, kind, happened_at) values
			('${singleAct}', 'email', now()),
			('${multiAct}', 'call', now()),
			('${partyAct}', 'email', now());
		insert into activity_about (activity_id, deal_id, party_id) values
			('${singleAct}', '${deal}', null),
			('${singleAct}', null, '${client}'),
			('${multiAct}', '${deal}', null),
			('${multiAct}', '${dealWithoutRoles}', null),
			('${partyAct}', null, '${client}');
		set local engine.job = '';
		set local engine.user_id = '${owner}';
		insert into critical_date (id, deal_id, kind, due_on, source)
		values ('${dateId}', '${deal}', 'loi_expiry', '2026-01-15', 'Test');
		with events as (
			insert into doc_event (occurrence_key, kind, owner_user_id, record_kind, record_id, source_version) values
				('${dealWorkId}', 'deal_quiet', '${owner}', 'deal', '${deal}', '1'),
				('${dateWorkId}', 'date_ahead', '${owner}', 'critical_date', '${dateId}', '1'),
				('${singleActWorkId}', 'email_unanswered', '${owner}', 'activity', '${singleAct}', '1'),
				('${multiActWorkId}', 'call_finished', '${owner}', 'activity', '${multiAct}', '1'),
				('${partyActWorkId}', 'email_unanswered', '${owner}', 'activity', '${partyAct}', '1'),
				('${partyWorkId}', 'development_match', '${owner}', 'party', '${lead}', '1')
			returning id, occurrence_key
		)
		insert into doc_work (id, event_id, owner_user_id, state, title, why_now, finished_at, created_at, run_ceiling_seconds, spend_ceiling_cents)
		select occurrence_key::uuid, id, '${owner}', 'ready', 'Review item', 'Ready for review', now(), now(), 120, 10 from events;
		commit;
	`);
	const {
		rows: [dealRow],
	} = await db.query<{ name: string }>("select name from deal where id = $1", [
		deal,
	]);
	assert.ok(dealRow);

	const { items, unavailable_sources } = await rank();
	assert.deepEqual(unavailable_sources, []);
	const byWorkId = (id: string) =>
		items.find((item) => item.kind === "doc_work" && item.record.ref.id === id);

	for (const id of [dealWorkId, dateWorkId, singleActWorkId]) {
		const item = byWorkId(id);
		assert.ok(item, `expected doc_work ${id}`);
		assert.equal(item.record.href, "/");
		assert.equal(item.deal_id, deal);
		assert.equal(item.record_name, dealRow.name);
	}
	for (const id of [multiActWorkId, partyActWorkId, partyWorkId]) {
		const item = byWorkId(id);
		assert.ok(item, `expected doc_work ${id}`);
		assert.equal(item.record.href, "/");
		assert.equal(item.deal_id, undefined);
		assert.equal(item.record_name, undefined);
	}
});
