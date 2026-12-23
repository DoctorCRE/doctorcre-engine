import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { sql } from "kysely";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { saveDocNote } from "./doc-record-save.ts";
import {
	readDocPriorityReviews,
	readHomeDealDecisions,
	readHomeMailPriorities,
} from "./home-inbox-priorities.ts";
import { nextPartnerRead } from "./next-connection.ts";
import { copyTest } from "./test-copy.ts";
import { doorTest } from "./test-door.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

test("readDocPriorityReviews filters snoozed, waiting, approved, unconfirmed, partner mail, and caps at 10", async (t: TestContext) => {
	const { db, setup, cleanup, readerUrl } = doorTest();
	await setup();
	t.after(async () => {
		await db.query("rollback").catch(() => {});
		await cleanup();
	});

	const owner = id(1);
	const other = id(2);
	const deal = id(3);
	const unapprovedWork = id(4);
	const draftWinsEmail = id(101);
	const draftWinsDraft = id(201);
	const draftWinsProposal = id(301);
	const fallbackEmail = id(102);
	const fallbackProposal = id(302);
	const snoozedEmail = id(120);
	const snoozedProposal = id(320);
	const waitingEmail = id(121);
	const waitingProposal = id(321);
	const approvedDraftEmail = id(122);
	const approvedDraftOlderEmail = id(127);
	const approvedDraftOlder = id(227);
	const approvedDraft = id(222);
	const unconfirmedDraftEmail = id(123);
	const unconfirmedDraftProposal = id(323);
	const unconfirmedDraft = id(223);
	const unapprovedWorkEmail = id(124);
	const unapprovedWorkDraft = id(224);
	const partnerSentEmail = id(125);
	const partnerSentProposal = id(325);
	const emailLeadEmail = id(126);
	const emailLeadProposal = id(326);

	const extraEmails = Array.from({ length: 10 }, (_, idx) => ({
		email: id(130 + idx),
		proposal: id(330 + idx),
		day: `2026-02-${String(10 + idx).padStart(2, "0")}`,
		subject: `Extra inquiry ${idx + 1}`,
		sender: `extra${idx + 1}@example.test`,
	}));

	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Alex Example'),
			('${other}', 'person', 'Lee Example'),
			('${id(399)}', 'person', 'Lead Prospect');
		insert into how_found (slug, label) values ('referral', 'Referral') on conflict do nothing;
		insert into role (slug, label) values ('lead', 'Lead') on conflict do nothing;
		insert into stage (role, slug, label) values ('lead', 'new', 'New') on conflict do nothing;
		insert into app_user (id, slug, is_account_partner) values
			('${owner}', 'partner_a', true),
			('${other}', 'partner_b', true);
		insert into party_email (party_id, address, label) values
			('${owner}', 'partner@example.test', 'work');
		insert into deal (id, name, owner_user_id) values
			('${deal}', 'Demo Plaza', '${owner}');

		insert into activity (id, kind, happened_at) values
			('${draftWinsEmail}', 'email', '2026-02-01T10:00:00Z'),
			('${fallbackEmail}', 'email', '2026-02-02T11:30:00Z'),
			('${snoozedEmail}', 'email', '2026-02-01T08:00:00Z'),
			('${waitingEmail}', 'email', '2026-02-01T08:30:00Z'),
			('${approvedDraftEmail}', 'email', '2026-02-01T09:05:00Z'),
			('${approvedDraftOlderEmail}', 'email', '2026-02-01T09:00:00Z'),
			('${unconfirmedDraftEmail}', 'email', '2026-02-01T09:15:00Z'),
			('${unapprovedWorkEmail}', 'email', '2026-02-01T09:20:00Z'),
			('${partnerSentEmail}', 'email', '2026-02-01T09:30:00Z'),
			('${emailLeadEmail}', 'email', '2026-02-01T09:45:00Z')
			${extraEmails.map((e) => `, ('${e.email}', 'email', '${e.day}T12:00:00Z')`).join("")};

		insert into email (activity_id, message_id, conversation_id, sender, sender_name, subject, body) values
			('${draftWinsEmail}', '<m-101@example.test>', 'conv-101', 'broker1@example.test', 'Jordan Broker', 'Lease terms', 'Please reply.'),
			('${fallbackEmail}', '<m-102@example.test>', 'conv-102', 'nosubject@example.test', '   ', '   ', 'Checking in.'),
			('${snoozedEmail}', '<m-120@example.test>', 'conv-120', 'snoozed@example.test', 'Snoozed Sender', 'Snoozed item', 'Wait.'),
			('${waitingEmail}', '<m-121@example.test>', 'conv-121', 'waiting@example.test', 'Waiting Sender', 'Waiting item', 'Hold.'),
			('${approvedDraftEmail}', '<m-122@example.test>', 'conv-122', 'approved@example.test', 'Approved Sender', 'Approved item', 'Sending.'),
			('${approvedDraftOlderEmail}', '<m-127@example.test>', 'conv-122', 'approved@example.test', 'Approved Sender', 'Approved item', 'Earlier message.'),
			('${unconfirmedDraftEmail}', '<m-123@example.test>', 'conv-123', 'unconfirmed@example.test', 'Unconfirmed Sender', 'Unconfirmed item', 'Retry.'),
			('${unapprovedWorkEmail}', '<m-124@example.test>', 'conv-124', 'work@example.test', 'Work Sender', 'Unapproved work item', 'Draft.'),
			('${partnerSentEmail}', '<m-125@example.test>', 'conv-125', 'partner@example.test', 'Alex Example', 'Partner outbound', 'Sent by me.'),
			('${emailLeadEmail}', '<m-126@example.test>', 'conv-126', 'lead@example.test', 'Lead Sender', 'Lead inquiry', 'Interested.')
			${extraEmails.map((e, idx) => `, ('${e.email}', '<m-${130 + idx}@example.test>', 'conv-${130 + idx}', '${e.sender}', 'Sender ${idx + 1}', '${e.subject}', 'Body')`).join("")};

		insert into email_mailbox (activity_id, user_id)
			select id, '${owner}' from activity where kind = 'email';
		insert into activity_about (activity_id, deal_id)
			select id, '${deal}' from activity where kind = 'email';
		insert into activity_about (activity_id, party_id) values
			('${emailLeadEmail}', '${id(399)}');

		insert into proposal (id, kind, activity_id, activity_kind, deal_id, owner_party_id, proposed_by_job, what, evidence, due_on) values
			('${draftWinsProposal}', 'next_step', '${draftWinsEmail}', 'email', '${deal}', '${owner}', 'old_system', 'Send lease counter', 'Please reply.', '2026-02-05'),
			('${fallbackProposal}', 'next_step', '${fallbackEmail}', 'email', '${deal}', '${owner}', 'old_system', 'Confirm square footage', 'Checking in.', '2026-02-06'),
			('${snoozedProposal}', 'next_step', '${snoozedEmail}', 'email', '${deal}', '${owner}', 'old_system', 'Snoozed task', 'Wait.', '2026-02-01'),
			('${waitingProposal}', 'next_step', '${waitingEmail}', 'email', '${deal}', '${owner}', 'old_system', 'Waiting task', 'Hold.', '2026-02-01'),
			('${unconfirmedDraftProposal}', 'next_step', '${unconfirmedDraftEmail}', 'email', '${deal}', '${owner}', 'old_system', 'Unconfirmed sibling task', 'Retry.', '2026-02-01'),
			('${partnerSentProposal}', 'next_step', '${partnerSentEmail}', 'email', '${deal}', '${owner}', 'old_system', 'Partner task', 'Sent.', '2026-02-01')
			${extraEmails.map((e) => `, ('${e.proposal}', 'next_step', '${e.email}', 'email', '${deal}', '${owner}', 'old_system', 'Follow up on ${e.subject}', 'Body', '${e.day}')`).join("")};
		insert into proposal (id, kind, activity_id, activity_kind, party_id, to_stage, how_found, proposed_by_job, evidence) values
			('${emailLeadProposal}', 'new_lead', '${emailLeadEmail}', 'email', '${id(399)}', 'new', 'referral', 'old_system', 'Interested.');

		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, evidence, subject, body) values
			('${draftWinsDraft}', '${draftWinsEmail}', '${owner}', 'old_system', 'Please reply.', 'Re: Lease terms', 'Thanks.'),
			('${approvedDraftOlder}', '${approvedDraftOlderEmail}', '${owner}', 'old_system', 'Earlier message.', 'Re: Approved item', 'Older reply.'),
			('${approvedDraft}', '${approvedDraftEmail}', '${owner}', 'old_system', 'Sending.', 'Re: Approved item', 'On it.'),
			('${unconfirmedDraft}', '${unconfirmedDraftEmail}', '${owner}', 'old_system', 'Retry.', 'Re: Unconfirmed item', 'Checking.');

		with event as (
			insert into doc_event (occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
			values ('doc-prio-unapproved', 'email_unanswered', '${owner}', 'activity', '${unapprovedWorkEmail}', '1') returning id
		)
		insert into doc_work (id, event_id, owner_user_id, state, title, why_now, finished_at, run_ceiling_seconds, spend_ceiling_cents)
			select '${unapprovedWork}', id, '${owner}', 'ready', 'Draft reply work', 'Request received', now(), 1200, 25 from event;
		set local engine.job = 'doc_work';
		insert into reply_draft (id, doc_work_id, email_activity_id, owner_user_id, proposed_by_job, evidence, subject, body) values
			('${unapprovedWorkDraft}', '${unapprovedWork}', '${unapprovedWorkEmail}', '${owner}', 'doc_work', 'Draft.', 'Re: Unapproved work', 'Draft body.');

		set local engine.job = '';
		set local engine.user_id = '${owner}';
		update reply_draft set status = 'approved', to_address = 'approved@example.test', cc_address = 'copy@example.test' where id = '${approvedDraft}';
		update reply_draft set status = 'approved', to_address = 'unconfirmed@example.test', cc_address = 'copy@example.test' where id = '${unconfirmedDraft}';
		insert into home_mark (user_id, proposal_id, disposition, snoozed_until) values
			('${owner}', '${snoozedProposal}', 'snoozed', now() + interval '2 days');
		insert into home_mark (user_id, proposal_id, waiting_on_party_id, waiting_reason) values
			('${owner}', '${waitingProposal}', '${other}', 'Waiting on landlord counter');
		set local engine.job = 'old_system';
		update reply_draft set status = 'failed', failure_reason = 'unconfirmed_after_2' where id = '${unconfirmedDraft}';
		commit;`);

	const rows = await nextPartnerRead(readerUrl, "partner_a", (tx) =>
		readDocPriorityReviews(tx, owner),
	);

	assert.equal(rows.length, 10);
	assert.deepEqual(
		rows.map((r) => r.item_id),
		[
			`reply_draft:${draftWinsDraft}`,
			`suggestion:${fallbackProposal}`,
			...extraEmails.slice(0, 8).map((e) => `suggestion:${e.proposal}`),
		],
	);
	assert.equal(rows[0]?.suggestion, "Review reply draft");
	assert.equal(rows[0]?.due_on, "2026-02-05");
	assert.equal(rows[0]?.sender, "Jordan Broker");
	assert.equal(rows[0]?.subject, "Lease terms");
	assert.equal(rows[0]?.review_activity_id, draftWinsEmail);

	assert.equal(rows[1]?.sender, "nosubject@example.test");
	assert.equal(rows[1]?.subject, "No subject");
	assert.equal(rows[1]?.due_on, "2026-02-06");
	assert.equal(rows[1]?.review_activity_id, fallbackEmail);
	assert.equal(
		new Date(rows[1]?.review_happened_at ?? "").toISOString(),
		"2026-02-02T11:30:00.000Z",
	);
});

test("readHomeMailPriorities paginates at 25, formats sender/subject and ISO timestamps, filters snoozed and unapproved work", async (t: TestContext) => {
	const { db, setup, cleanup, readerUrl } = doorTest();
	await setup();
	t.after(async () => {
		await db.query("rollback").catch(() => {});
		await cleanup();
	});

	const owner = id(11);
	const other = id(12);
	const deal = id(13);
	const approvedWorkId = id(14);
	const fallbackEmail = id(401);
	const fallbackProposal = id(501);
	const draftEmail = id(402);
	const draftId = id(602);
	const snoozedEmail = id(403);
	const snoozedProposal = id(503);
	const partnerEmail = id(404);
	const partnerProposal = id(504);
	const workEmail = id(405);
	const workDraftId = id(605);
	const nullConv1 = id(450);
	const nullConvProp1 = id(550);
	const nullConv2 = id(451);
	const nullConvProp2 = id(551);
	const overflowEmail1 = id(460);
	const overflowProp1 = id(560);
	const overflowEmail2 = id(461);
	const overflowProp2 = id(561);

	const moreThreads = Array.from({ length: 22 }, (_, idx) => ({
		email: id(410 + idx),
		proposal: id(510 + idx),
		day: `2026-03-${String(5 + idx).padStart(2, "0")}`,
		subject: `Thread subject ${idx + 1}`,
		sender: `client${idx + 1}@example.test`,
	}));

	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Alex Example'),
			('${other}', 'person', 'Lee Example');
		insert into app_user (id, slug, is_account_partner) values
			('${owner}', 'partner_a', true),
			('${other}', 'partner_b', true);
		insert into party_email (party_id, address, label) values
			('${owner}', 'partner@example.test', 'work');
		insert into deal (id, name, owner_user_id) values
			('${deal}', 'Sample Building', '${owner}');

		insert into activity (id, kind, happened_at) values
			('${fallbackEmail}', 'email', '2026-03-01T14:15:00Z'),
			('${draftEmail}', 'email', '2026-03-02T15:30:00Z'),
			('${snoozedEmail}', 'email', '2026-03-01T08:00:00Z'),
			('${partnerEmail}', 'email', '2026-03-01T08:30:00Z'),
			('${workEmail}', 'email', '2026-03-01T09:00:00Z'),
			('${nullConv1}', 'email', '2026-03-01T10:00:00Z'),
			('${nullConv2}', 'email', '2026-03-01T11:00:00Z'),
			('${overflowEmail1}', 'email', '2026-03-03T10:00:00Z'),
			('${overflowEmail2}', 'email', '2026-03-04T10:00:00Z')
			${moreThreads.map((m) => `, ('${m.email}', 'email', '${m.day}T12:00:00Z')`).join("")};

		insert into email (activity_id, message_id, conversation_id, sender, sender_name, subject, body) values
			('${fallbackEmail}', '<p-401@example.test>', 'prio-401', 'blank@example.test', '', '  ', 'Need info.'),
			('${draftEmail}', '<p-402@example.test>', 'prio-402', 'reply@example.test', 'Morgan Client', 'Tour availability', 'Can we tour Friday?'),
			('${snoozedEmail}', '<p-403@example.test>', 'prio-403', 'snoozed@example.test', 'Snoozed Contact', 'Later thread', 'Hold off.'),
			('${partnerEmail}', '<p-404@example.test>', 'prio-404', 'partner@example.test', 'Alex Example', 'My own note', 'Outbound.'),
			('${workEmail}', '<p-405@example.test>', 'prio-405', 'work@example.test', 'Work Contact', 'Doc work reply', 'Please respond.'),
			('${nullConv1}', '<p-450@example.test>', null, 'null1@example.test', 'Null One', 'Standalone A', 'First.'),
			('${nullConv2}', '<p-451@example.test>', null, 'null2@example.test', 'Null Two', 'Standalone B', 'Second.'),
			('${overflowEmail1}', '<p-460@example.test>', 'prio-460', 'extra1@example.test', 'Extra One', 'Overflow A', 'More.'),
			('${overflowEmail2}', '<p-461@example.test>', 'prio-461', 'extra2@example.test', 'Extra Two', 'Overflow B', 'More.')
			${moreThreads.map((m, idx) => `, ('${m.email}', '<p-${410 + idx}@example.test>', 'prio-${410 + idx}', '${m.sender}', 'Contact ${idx + 1}', '${m.subject}', 'Details.')`).join("")};

		insert into email_mailbox (activity_id, user_id) values
			('${fallbackEmail}', '${owner}'),
			('${draftEmail}', '${owner}'),
			('${snoozedEmail}', '${owner}'),
			('${partnerEmail}', '${owner}'),
			('${workEmail}', '${owner}'),
			('${nullConv1}', '${other}'),
			('${nullConv2}', '${other}'),
			('${overflowEmail1}', '${owner}'),
			('${overflowEmail2}', '${owner}')
			${moreThreads.map((m) => `, ('${m.email}', '${owner}')`).join("")};
		insert into activity_about (activity_id, deal_id)
			select id, '${deal}' from activity where kind = 'email';

		insert into proposal (id, kind, activity_id, activity_kind, deal_id, owner_party_id, proposed_by_job, what, evidence, due_on) values
			('${fallbackProposal}', 'next_step', '${fallbackEmail}', 'email', '${deal}', '${owner}', 'old_system', 'Send floor plan', 'Need info.', '2026-03-01'),
			('${snoozedProposal}', 'next_step', '${snoozedEmail}', 'email', '${deal}', '${owner}', 'old_system', 'Snoozed step', 'Hold off.', '2026-03-01'),
			('${partnerProposal}', 'next_step', '${partnerEmail}', 'email', '${deal}', '${owner}', 'old_system', 'Own step', 'Outbound.', '2026-03-01'),
			('${nullConvProp1}', 'next_step', '${nullConv1}', 'email', '${deal}', '${other}', 'old_system', 'Step A', 'First.', '2026-03-02'),
			('${nullConvProp2}', 'next_step', '${nullConv2}', 'email', '${deal}', '${other}', 'old_system', 'Step B', 'Second.', '2026-03-03'),
			('${overflowProp1}', 'next_step', '${overflowEmail1}', 'email', '${deal}', '${owner}', 'old_system', 'Overflow step A', 'More.', null),
			('${overflowProp2}', 'next_step', '${overflowEmail2}', 'email', '${deal}', '${owner}', 'old_system', 'Overflow step B', 'More.', null)
			${moreThreads.map((m) => `, ('${m.proposal}', 'next_step', '${m.email}', 'email', '${deal}', '${owner}', 'old_system', 'Action ${m.subject}', 'Details.', '${m.day}')`).join("")};

		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, evidence, subject, body) values
			('${draftId}', '${draftEmail}', '${owner}', 'old_system', 'Can we tour Friday?', 'Re: Tour availability', 'Friday works.');

		with event as (
			insert into doc_event (occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
			values ('home-prio-approved', 'email_unanswered', '${owner}', 'activity', '${workEmail}', '1') returning id
		)
		insert into doc_work (id, event_id, owner_user_id, state, title, why_now, finished_at, decided_at, decided_by_user_id, run_ceiling_seconds, spend_ceiling_cents)
			select '${approvedWorkId}', id, '${owner}', 'approved', 'Approved work draft', 'Request received', now(), now(), '${owner}', 1200, 25 from event;
		set local engine.job = 'doc_work';
		insert into reply_draft (id, doc_work_id, email_activity_id, owner_user_id, proposed_by_job, evidence, subject, body) values
			('${workDraftId}', '${approvedWorkId}', '${workEmail}', '${owner}', 'doc_work', 'Please respond.', 'Re: Doc work reply', 'Following up.');

		set local engine.job = '';
		set local engine.user_id = '${owner}';
		insert into home_mark (user_id, proposal_id, disposition, snoozed_until) values
			('${owner}', '${snoozedProposal}', 'snoozed', now() + interval '1 day');
		commit;`);

	const firstPage = await nextPartnerRead(readerUrl, "partner_a", (tx) =>
		readHomeMailPriorities(tx, owner),
	);
	assert.equal(firstPage.ok, true);
	assert.equal(firstPage.schema_version, "home-mail-priorities.v1");
	assert.equal(firstPage.items.length, 25);
	assert.equal(firstPage.more, true);

	const fallbackItem = firstPage.items[0];
	assert.ok(fallbackItem);
	assert.equal(fallbackItem.item_id, `suggestion:${fallbackProposal}`);
	assert.equal(fallbackItem.kind, "next_step");
	assert.equal(fallbackItem.proposal_id, fallbackProposal);
	assert.equal(fallbackItem.reply_draft_id, null);
	assert.equal(fallbackItem.sender, "blank@example.test");
	assert.equal(fallbackItem.subject, "No subject");
	assert.equal(fallbackItem.title, "blank@example.test · No subject");
	assert.equal(fallbackItem.ball_user_id, owner);
	assert.equal(fallbackItem.ball_display_name, "Alex Example");
	assert.match(fallbackItem.base_version, /^\d+:0:inbox$/);
	assert.deepEqual(fallbackItem.source_activity, {
		kind: "email",
		id: fallbackEmail,
		happened_at: "2026-03-01T14:15:00.000Z",
	});

	assert.ok(
		!firstPage.items.some(
			(item) =>
				item.item_id === `suggestion:${snoozedProposal}` ||
				item.item_id === `suggestion:${partnerProposal}` ||
				item.item_id === `reply_draft:${workDraftId}`,
		),
	);

	const draftItem = firstPage.items.find(
		(item) => item.item_id === `reply_draft:${draftId}`,
	);
	assert.ok(draftItem);
	assert.equal(draftItem.kind, "reply_draft");
	assert.equal(draftItem.proposal_id, null);
	assert.equal(draftItem.reply_draft_id, draftId);
	assert.equal(draftItem.suggestion, "Review reply draft");
	assert.equal(draftItem.title, "Morgan Client · Tour availability");
	assert.deepEqual(draftItem.source_activity, {
		kind: "email",
		id: draftEmail,
		happened_at: "2026-03-02T15:30:00.000Z",
	});

	const withApproved = await nextPartnerRead(readerUrl, "partner_a", (tx) =>
		readHomeMailPriorities(tx, owner, [approvedWorkId]),
	);
	assert.ok(
		withApproved.items.some(
			(item) => item.item_id === `reply_draft:${workDraftId}`,
		),
	);

	const otherPage = await nextPartnerRead(readerUrl, "partner_b", (tx) =>
		readHomeMailPriorities(tx, other),
	);
	assert.equal(otherPage.more, false);
	assert.deepEqual(
		otherPage.items.map((item) => item.item_id),
		[`suggestion:${nullConvProp1}`, `suggestion:${nullConvProp2}`],
	);
	assert.deepEqual(
		otherPage.items.map((item) => item.title),
		["Null One · Standalone A", "Null Two · Standalone B"],
	);
});

test("readHomeDealDecisions combines inbound decisions, nudges, withdrawn drafts, and handled notes", async (t: TestContext) => {
	const { db, setup, cleanup, connectionString } = copyTest();
	await setup();
	t.after(async () => {
		await db.query("rollback").catch(() => {});
		await cleanup();
	});

	const now = "2026-12-15T16:00:00.000Z";
	const owner = randomUUID();
	const broker = randomUUID();
	const client = randomUUID();
	const inboundDeal = randomUUID();
	const nudgeDeal = randomUUID();
	const property = randomUUID();
	const inboundEmail = randomUUID();
	const inboundReplyId = randomUUID();
	const nudgeTurnId = randomUUID();
	const deadDateId = randomUUID();
	const staleInboundHash = "a".repeat(64);
	const staleNudgeHash = "b".repeat(64);
	const reportHash = "c".repeat(64);

	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Alex Example'),
			('${broker}', 'person', 'Jordan Broker'),
			('${client}', 'person', 'Taylor Client');
		insert into app_user (id, slug, is_account_partner) values
			('${owner}', 'partner_a', true);
		insert into role (slug, label) values
			('listing_agent', 'Listing agent'),
			('client_contact', 'Client contact')
			on conflict do nothing;
		insert into party_email (party_id, address, label) values
			('${owner}', 'partner@example.test', 'work'),
			('${broker}', 'broker@example.test', 'work'),
			('${client}', 'client@example.test', 'work');
		insert into deal (id, name, owner_user_id, created_at) values
			('${inboundDeal}', 'Inbound Plaza', '${owner}', '2026-12-14T12:00:00Z'),
			('${nudgeDeal}', 'Quiet Suite', '${owner}', '2026-11-20T12:00:00Z');
		insert into deal_party (deal_id, party_id, role) values
			('${inboundDeal}', '${broker}', 'listing_agent'),
			('${inboundDeal}', '${client}', 'client_contact'),
			('${nudgeDeal}', '${broker}', 'listing_agent');
		insert into property (id, address) values
			('${property}', '100 Example Way');
		insert into deal_property (deal_id, property_id) values
			('${inboundDeal}', '${property}');
		insert into activity (id, kind, happened_at) values
			('${inboundEmail}', 'email', '2026-12-15T10:00:00Z');
		insert into email (activity_id, message_id, conversation_id, sender, sender_name, subject, body) values
			('${inboundEmail}', '<inbound-1@example.test>', 'conv-inbound', 'broker@example.test', 'Jordan Broker', 'Updated LOI', 'We propose $32 per sf.');
		insert into email_mailbox (activity_id, user_id) values
			('${inboundEmail}', '${owner}');
		insert into activity_about (activity_id, deal_id) values
			('${inboundEmail}', '${inboundDeal}');
		set local engine.job = 'mail_capture';
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, evidence, subject, body) values
			('${inboundReplyId}', '${inboundEmail}', '${owner}', 'mail_capture', 'We propose $32 per sf.', 'Re: Updated LOI', 'Thanks, reviewing.');
		set local engine.job = 'old_system';
		insert into critical_date (id, deal_id, kind, due_on, source) values
			('${deadDateId}', '${nudgeDeal}', 'other', '2027-02-01', 'Moved date');
		set local engine.job = '';
		set local engine.user_id = '${owner}';
		update critical_date set status = 'open' where id = '${deadDateId}';
		set local engine.user_id = '';
		set local engine.job = 'old_system';
		insert into offer (deal_id, property_id, round, from_party_id, from_role, offered_at, rent_per_sf_yr) values
			('${inboundDeal}', '${property}', 1, '${broker}', 'listing_agent', '2026-12-13T10:00:00Z', 30);
		insert into deal_mail_change (deal_id, activity_id, kind, evidence, report, report_hash, decision) values
			('${inboundDeal}', '${inboundEmail}', 'offer', 'We propose $32 per sf.', '${JSON.stringify(
				{
					evidence: "We propose $32 per sf.",
					property_id: property,
					from_party_id: broker,
					from_role: "listing_agent",
					rent_per_sf_yr: 32,
				},
			)}'::jsonb, '${reportHash}', 'pending');
		commit;`);

	const noteChangeId = await docLinkOwnerTransaction(
		connectionString,
		owner,
		async (tx) => {
			await sql`select set_config('engine.job', 'mail_capture', true)`.execute(
				tx,
			);
			await saveDocNote(
				tx,
				{ kind: "deal", id: inboundDeal },
				"Received updated LOI terms.",
				randomUUID(),
			);
			const { rows } = await sql<{ id: string }>`
				select max(id)::text as id from change
				where table_name = 'activity' and action = 'insert'
			`.execute(tx);
			const changeId = rows[0]?.id;
			assert.ok(changeId);
			return changeId;
		},
	);

	const nudgeAnswer = JSON.stringify({
		proposal: {
			kind: "new_email",
			target: { ref: { kind: "deal", id: nudgeDeal } },
			recipients: ["broker@example.test"],
			subject: "Checking in",
			body: "Any update?",
		},
	});
	await db.query(`begin;
		set local engine.user_id = '${owner}';
		insert into doc_deal_decision (owner_user_id, activity_id, deal_id, basis_hash, reply_id, note_change_id)
		values ('${owner}', '${inboundEmail}', '${inboundDeal}', '${staleInboundHash}', '${inboundReplyId}', ${noteChangeId});
		insert into doc_conversation (id, owner_user_id) values ('${nudgeTurnId}', '${owner}');
		insert into doc_turn (id, owner_user_id, conversation_id, position, idempotency_key, request_hash, question, state, answer, answered_by)
		values ('${nudgeTurnId}', '${owner}', '${nudgeTurnId}', 1, gen_random_uuid(), 'test-nudge', 'Follow up?', 'answered', '${nudgeAnswer}'::jsonb, null);
		insert into doc_email_draft (id, owner_user_id, conversation_id, target_kind, target_id, recipients, subject, body)
		values ('${nudgeTurnId}', '${owner}', '${nudgeTurnId}', 'deal', '${nudgeDeal}', array['broker@example.test']::email_address[], 'Checking in', 'Any update?');
		insert into doc_nudge_draft (owner_user_id, deal_id, target, basis_hash, draft_turn_id)
		values ('${owner}', '${nudgeDeal}', 'deadline:${nudgeDeal}:${deadDateId}', '${staleNudgeHash}', '${nudgeTurnId}');
		commit;`);

	const result = await docLinkOwnerTransaction(connectionString, owner, (tx) =>
		readHomeDealDecisions(tx, owner, now),
	);

	assert.equal(result.decisions.length, 2);
	assert.equal(result.decisions[0]?.kind, "inbound");
	assert.equal(result.decisions[0]?.deal_id, inboundDeal);
	assert.equal(result.decisions[1]?.kind, "nudge");
	assert.equal(result.decisions[1]?.deal_id, nudgeDeal);
	assert.equal(result.decisions[1]?.target, `stalled:${nudgeDeal}`);

	assert.deepEqual(result.withdrawn, [
		{ kind: "reply", id: inboundReplyId, revision: 1 },
		{ kind: "doc_email", turn_id: nudgeTurnId, version: 1 },
	]);

	assert.equal(result.handled.length, 1);
	assert.equal(result.handled[0]?.activity_id, inboundEmail);
	assert.equal(result.handled[0]?.deal_id, inboundDeal);
	assert.equal(result.handled[0]?.effect.kind, "note");
	assert.equal(result.handled[0]?.effect.change_id, noteChangeId);
});
