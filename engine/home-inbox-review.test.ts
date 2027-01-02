import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, beforeEach, type TestContext, test } from "node:test";
import type { DealDecisions } from "../shared/doc-deal-decisions.ts";
import { senderLabel } from "./home-email-thread.ts";
import { emailSuggestionTitle } from "./home-email-title.ts";
import { readHomeReviewCards } from "./home-inbox-review.ts";
import { nextPartnerRead } from "./next-connection.ts";
import { answeredDraftReason, replacedDraftReason } from "./reply-dismissal.ts";
import { isArguments } from "./save-door.ts";
import { doorTest } from "./test-door.ts";
import { blockedBy } from "./test-lock.ts";
import { readWithPlans } from "./test-read-plan.ts";

const { db, setup, cleanup, readerUrl, request, save } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const partner = id(1);
const other = id(2);
const deal = id(3);
const suggestedDeal = id(69);
const otherSuggestedDeal = id(79);
const otherFiling = id(80);
const call = id(4);
const meeting = id(5);
const unstampedCall = id(6);
const evidenceReviewer = id(66);
const filingWithPhone = id(67);
const tourReply = id(68);
const knownContact = randomUUID();
const quotedRequest = `Hello,
Could you please also let me know whether the west suite is still available for a tour later this month?
Please send the plan.
November 8 works for the tour.

Thanks,
Known Contact
555-010-1234
From: Example Partner
Sent: 2026-01-02T19:00:00Z
Could you call?`;

// Door requests commit through separate connections.
const clearFixtures =
	"truncate party, activity, change, save_receipt restart identity cascade";

before(async () => {
	await setup();
});

beforeEach(async () => {
	await db.query(`rollback;
		begin;
		${clearFixtures};
		select set_config('engine.job', 'old_system', true);
		insert into how_found (slug, label) values ('inbound', 'Inbound');
		insert into phase (slug, label) values ('negotiation', 'Negotiating');
		insert into role (slug, label) values ('lead', 'Lead');
		insert into stage (role, slug, label) values ('lead', 'new', 'New'), ('lead', 'qualified', 'Qualified');
		insert into party (id, kind, name) values
			('${partner}', 'person', 'Example Partner'), ('${other}', 'person', 'Other Partner');
		insert into app_user (id, slug, is_account_partner) values ('${partner}', 'partner_a', true), ('${other}', 'partner_b', true);
		insert into party (id, kind, name) values ('${knownContact}', 'person', 'Known Contact');
		insert into party_email (party_id, address, label) values ('${knownContact}', 'known-cc@example.test', 'work'),
			('${knownContact}', 'pat@example.test', 'work'),
			('${knownContact}', 'shared@example.test', 'work'), ('${other}', 'shared@example.test', 'work');
		insert into deal (id, name, owner_user_id) values
			('${deal}', 'Example Dental', '${partner}'), ('${suggestedDeal}', 'Example Orthodontics', '${partner}'),
			('${otherSuggestedDeal}', 'Example Second Orthodontics', '${other}');
		insert into activity (id, kind, happened_at)
			select id, 'email', '2026-01-01'::date + offset_days::int
			from unnest(array[${[10, 11, 12, 13, 14, 15, 16, 19].map((n) => `'${id(n)}'`).join(",")}]::uuid[])
			with ordinality t(id, offset_days);
		insert into email (activity_id, message_id, conversation_id, sender, sender_name, subject, body)
			select id, '<'||id||'@example.test>', case when id in ('${id(10)}', '${id(11)}', '${id(14)}') then 'Thread' end,
				case when id = '${id(16)}' then 'shared@example.test' else 'pat@example.test' end,
				case when id = '${id(10)}' then 'Sam Example' when id not in ('${id(12)}', '${id(16)}') then 'Pat Example' end,
				case when id = '${id(10)}' then 'Earlier floor plan' else 'Floor plan' end,
				case when id = '${id(12)}' then '${quotedRequest}' else 'Please send the plan.' end
			from activity;
		insert into email_summary (activity_id, source_activity_id, source_hash, generator_version, status, text, provenance, recorded_at)
			select id, id, 'sha256:' || repeat('a', 64), 'example.v1', 'available', summary, '{}', '2026-01-06'
			from (values ('${id(10)}'::uuid, 'Sam Example requested the **floor plan** (C-123) before the tour.'),
				('${id(11)}'::uuid, 'Pat Example asked for tour times at Cedar Suite.')) summaries(id, summary);
		insert into email_summary (activity_id, source_activity_id, source_hash, generator_version, status, provenance, recorded_at)
			values ('${id(12)}', '${id(12)}', 'sha256:' || repeat('a', 64), 'example.v1', 'unavailable', '{}', '2026-01-06');
		insert into email_mailbox (activity_id, user_id) values
			('${id(10)}', '${partner}'), ('${id(11)}', '${partner}'), ('${id(11)}', '${other}'),
			('${id(12)}', '${partner}'), ('${id(12)}', '${other}'), ('${id(14)}', '${other}');
		insert into activity_about (activity_id, deal_id) values ('${id(11)}', '${deal}');
		insert into activity_about (activity_id, party_id)
			select id, '${partner}' from activity where id <> '${id(11)}';
		insert into activity_about (activity_id, party_id) values ('${id(16)}', '${knownContact}');
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
			values ${[10, 11, 12, 13, 14, 15, 16]
				.map(
					(n) =>
						`('${id(n + 10)}', '${id(n === 14 ? 19 : n)}', '${n === 12 ? other : partner}', 'old_system', 'Re: Email from Pat Example: Re: Floor plan', 'Here it is.', '${n === 12 ? quotedRequest : "Please send the plan."}')`,
				)
				.join(",")};
		select set_config('engine.job', '', true), set_config('engine.user_id', '${partner}', true);
		insert into activity (id, kind, happened_at, from_party_id) values
			('${call}', 'call', '2026-01-03T02:00Z', '${knownContact}'), ('${meeting}', 'meeting', '2026-01-03T12:00Z', null);
		insert into activity_about (activity_id, deal_id) values ('${call}', '${deal}');
		update reply_draft set status = 'dismissed', dismiss_reason = 'I already replied' where id = '${id(23)}';
		update reply_draft set status = 'dismissed', dismiss_reason = '${replacedDraftReason}' where id = '${id(20)}';
		update reply_draft set status = 'approved', to_address = 'pat@example.test', cc_address = 'copy@example.test'
			where id in ('${id(24)}', '${id(25)}', '${id(26)}');
		select set_config('engine.job', 'old_system', true);
		update reply_draft set status = 'sent', sent_at = now(), sent_item_id = 'example-sent' where id = '${id(24)}';
		update reply_draft set status = 'failed', failure_reason = 'attachment_missing' where id = '${id(26)}';
		select set_config('engine.user_id', '', true);
		insert into activity (id, kind, happened_at) values ('${unstampedCall}', 'call', '2026-01-02T12:00Z');
		insert into activity_about (activity_id, deal_id) values ('${unstampedCall}', '${deal}');
		insert into activity_about (activity_id, party_id) values ('${id(11)}', '${partner}');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, party_id, what, owner_party_id, created_at)
			values ('${id(31)}', 'next_step', '${id(11)}', 'email', 'Please send the plan.', 'old_system', '${partner}', 'Check the plan', '${partner}', '2026-01-03');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what, owner_party_id, created_at, due_on)
			values ('${id(30)}', 'next_step', '${id(10)}', 'email', 'Please send the plan.', 'old_system', '${deal}', 'Send the plan', '${partner}', '2026-01-05', '2026-01-09'),
				('${id(32)}', 'next_step', '${id(12)}', 'email', 'Review is needed.', 'old_system', '${deal}', 'Check the drawing', null, '2026-01-04', null),
				('${id(33)}', 'next_step', '${call}', 'call', 'Ask about the lease.', 'old_system', '${deal}', 'Check the lease', null, '2026-01-02', null),
				('${id(34)}', 'next_step', '${call}', 'call', 'Send a budget.', 'old_system', '${deal}', 'Send a budget', '${partner}', '2026-01-03', null),
				('${id(35)}', 'next_step', '${id(12)}', 'email', 'Please send details.', 'old_system', '${suggestedDeal}', 'Send details', '${partner}', '2026-01-04', null),
				('${id(36)}', 'next_step', '${meeting}', 'meeting', 'Please check the date.', 'old_system', '${deal}', 'Check the date', '${partner}', '2026-01-04', null),
				('${id(37)}', 'next_step', '${unstampedCall}', 'call', 'Please check the floor plan.', 'old_system', '${deal}', 'Check the floor plan', null, '2026-01-04', null);
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, created_at)
			values ('${id(38)}', 'file_to_deal', '${id(11)}', 'email', 'Please file this.', 'old_system', '${suggestedDeal}', '2026-01-02'),
			('${otherFiling}', 'file_to_deal', '${id(11)}', 'email', 'Please file this.', 'old_system', '${otherSuggestedDeal}', '2026-01-02');
		select set_config('engine.job', '', true), set_config('engine.user_id', '${partner}', true);
		update proposal set status = 'dismissed' where id = '${id(35)}';
		update proposal set status = 'accepted' where id = '${id(36)}';
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values ('${evidenceReviewer}', 'person', 'Example Reviewer');
		insert into app_user (id, slug) values ('${evidenceReviewer}', 'evidence-reviewer');
		insert into email_mailbox (activity_id, user_id) values ('${id(12)}', '${evidenceReviewer}');
		select set_config('engine.user_id', '${other}', true);
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id)
			values ('${filingWithPhone}', 'file_to_deal', '${id(13)}', 'email', 'Please call (202) 555-0142.', 'old_system', '${deal}');
		select set_config('engine.user_id', '${evidenceReviewer}', true);
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
			values ('${tourReply}', '${id(12)}', '${evidenceReviewer}', 'old_system', 'Tour', 'See you then.', 'November 8 works for the tour.');
		commit;`);
});
after(async () => {
	await db.query("rollback");
	await cleanup();
});

function reviewDay(t: TestContext) {
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2026-01-08T18:00:00Z"),
	});
}

async function inbox(user = "partner_a") {
	const response = await request({ user }, "home/inbox", { method: "GET" }, {});
	assert.equal(response.status, 200);
	const result: unknown = await response.json();
	assert.ok(isArguments(result) && Array.isArray(result.items));
	assert.equal(Object.hasOwn(result, "auto_settle_enabled"), false);
	const items = result.items.filter(isArguments);
	for (const item of items) {
		assert.ok(typeof item.title === "string" && item.title.length <= 90);
		assert.doesNotMatch(
			item.title,
			/…|\.\.\.|^email from|\breview(?: follow-up| call note)?:/i,
		);
		assert.equal(Object.hasOwn(item, "auto_settled"), false);
		assert.equal(Object.hasOwn(item, "explicit_unsettle"), false);
	}
	return items;
}

async function dashboard(user = "partner_a", contract = "") {
	const response = await request(
		{ user },
		`home/inbox?view=dashboard${contract && `&contract=${contract}`}`,
		{ method: "GET" },
		{},
	);
	assert.equal(response.status, 200);
	const result: unknown = await response.json();
	assert.ok(
		isArguments(result) &&
			isArguments(result.reminders) &&
			isArguments(result.waiting),
	);
	const items = (group: Record<string, unknown>) => {
		assert.ok(Array.isArray(group.items));
		assert.equal(group.count, group.items.length);
		return group.items.filter(isArguments);
	};
	return {
		reminders: items(result.reminders),
		waiting: items(result.waiting),
		...(isArguments(result.inbox) && { inbox: items(result.inbox) }),
	};
}

function linkedCard(itemId: string, user = "partner_a") {
	return request(
		{ user },
		`home/cards/${encodeURIComponent(itemId)}`,
		{ method: "GET" },
		{},
	);
}

test("a linked draft is the same grouped card as Home", async () => {
	const { reminders, waiting } = await dashboard();
	for (const [itemId, cardId] of [
		[`reply_draft:${id(21)}`, `reply_draft:${id(21)}`],
		[`suggestion:${id(38)}`, `reply_draft:${id(21)}`],
		[`suggestion:${id(32)}`, `suggestion:${id(32)}`],
	] as const) {
		const card = [...reminders, ...waiting].find(
			(row) => row.item_id === cardId,
		);
		assert.ok(Array.isArray(card?.suggestions) && card.suggestions.length > 0);
		if (itemId.startsWith("reply_draft"))
			assert.ok(card.suggestions.length > 1);
		const response = await linkedCard(itemId);
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), {
			...card,
			...(itemId !== cardId && { requested_item_id: itemId }),
		});
	}
});

test("Home Drop dismisses a prepared reply only after Doc work is approved", async () => {
	const work = randomUUID();
	const mail = randomUUID();
	const draft = randomUUID();
	const caller = { user: "partner_a" };
	const itemId = `reply_draft:${draft}`;
	await db.query(`
		set local engine.job = 'old_system';
		insert into activity (id, kind, happened_at) values ('${mail}', 'email', now());
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${mail}', 'prepared-reply@example.test', 'sender@example.test', 'Example request', 'Please review.');
		insert into email_mailbox (activity_id, user_id) values ('${mail}', '${partner}');
		insert into activity_about (activity_id, party_id) values ('${mail}', '${knownContact}');
		with event as (
			insert into doc_event (occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
			values (
				'example-review', 'email_unanswered', '${partner}', 'activity', '${mail}',
				(select id::text from change where table_name = 'email' and record = jsonb_build_object('activity_id', '${mail}'::uuid) order by id desc limit 1)
			) returning id
		)
		insert into doc_work (id, event_id, owner_user_id, state, title, why_now, finished_at, run_ceiling_seconds, spend_ceiling_cents)
			select '${work}', id, '${partner}', 'ready', 'Review the reply', 'Request received', now(), 1200, 25 from event;
		set local engine.job = 'doc_work';
		insert into reply_draft (id, doc_work_id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
			values ('${draft}', '${work}', '${mail}', '${partner}', 'doc_work', 'Re: Example request', 'Example reply', 'Please review.');
	`);
	const drop = (cardId: unknown, baseVersion: unknown, revision: number) =>
		save(caller, "home/cards/drop", {
			idempotency_key: randomUUID(),
			item_id: itemId,
			card_id: cardId,
			base_version: baseVersion,
			draft: { id: draft, version: revision },
			proposals: [],
		});
	assert.equal((await linkedCard(itemId)).status, 404);
	assert.equal((await drop(itemId, "0:0:inbox", 1))[0], 409);
	const [readyStatus, ready] = await save(caller, "doc/work/ready", {}, "GET");
	assert.equal(readyStatus, 200);
	assert.ok(Array.isArray(ready.items));
	const item = ready.items.filter(isArguments).find(({ id }) => id === work);
	assert.ok(item);
	const [approved, receipt] = await save(caller, `doc/work/${work}/approve`, {
		idempotency_key: randomUUID(),
		version: item.version,
	});
	assert.equal(approved, 200, JSON.stringify(receipt));

	const home = await dashboard(caller.user, "home-inbox.v6");
	const card = home.inbox?.find(({ item_id }) => item_id === itemId);
	assert.ok(card);
	const [status, result] = await drop(
		card.card_id,
		card.base_version,
		Number(card.source_version),
	);
	assert.equal(status, 200, JSON.stringify(result));
	assert.partialDeepStrictEqual(result, { dropped: { draft_id: draft } });
	assert.deepEqual(
		(await db.query("select status from reply_draft where id = $1", [draft]))
			.rows,
		[{ status: "dismissed" }],
	);
});

test("the v6 dashboard answers every reply draft, suggestion and call review in the Inbox", async () => {
	const [v5, { reminders, inbox = [], waiting }] = await Promise.all([
		dashboard(),
		dashboard("partner_a", "home-inbox.v6"),
	]);
	assert.deepEqual(
		new Set(reminders.map((card) => [card.kind_label, card.tile].join())),
		new Set(["Task,reminders"]),
	);
	assert.deepEqual(
		new Set(inbox.map((card) => [card.kind_label, card.tile].join())),
		new Set(["Reply draft,inbox", "Suggestion,inbox", "Call,inbox"]),
	);
	assert.deepEqual(
		v5.reminders.filter((card) => card.tile === "inbox"),
		inbox,
	);
	assert.equal(v5.reminders.length, reminders.length + inbox.length);
	assert.deepEqual(waiting, v5.waiting);
});

test("linked reviews show only the recorded disposition once finished", async () => {
	for (const [item_id, state, reason] of [
		[`reply_draft:${id(20)}`, "replaced", replacedDraftReason],
		[`reply_draft:${id(23)}`, "dropped", "I already replied"],
		[`suggestion:${id(35)}`, "dropped"],
		[`suggestion:${id(36)}`, "done"],
	] as const) {
		const response = await linkedCard(item_id);
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), {
			item_id,
			state,
			...(reason && { reason }),
		});
	}
});

test("a draft closed by the partner's own reply reads as replaced and teaches no drop reason", async () => {
	const draft = id(90);
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
			values ('${draft}', '${id(12)}', '${partner}', 'old_system', 'Floor plan', 'Here it is.', 'Please send the plan.');
		select set_config('engine.user_id', '${partner}', true);
		update reply_draft set status = 'dismissed', dismiss_reason = '${answeredDraftReason}'
			where id in ('${id(21)}', '${draft}');
		commit;`);
	const card = await linkedCard(`reply_draft:${draft}`);
	assert.deepEqual(await card.json(), {
		item_id: `reply_draft:${draft}`,
		state: "replaced",
		reason: answeredDraftReason,
	});
	const reasons = await request(
		{ user: "partner_a" },
		"home/drop-reasons?category=reply_draft",
		{ method: "GET" },
	);
	assert.deepEqual(await reasons.json(), {
		category: "reply_draft",
		reasons: ["Already replied", "No reply needed", "Replying myself"],
	});
});

test("another partner's linked reviews look the same as an unknown item", async () => {
	const unknown = await linkedCard(`reply_draft:${id(999)}`, "partner_b");
	assert.equal(unknown.status, 404);
	const body = await unknown.json();
	assert.ok(isArguments(body));
	const { correlation_id: _, ...missing } = body;
	assert.deepEqual(missing, {
		error: "not_found",
		hint: "The requested record was not found.",
	});
	for (const itemId of [
		`reply_draft:${id(21)}`,
		`reply_draft:${id(23)}`,
		`suggestion:${id(36)}`,
	]) {
		const response = await linkedCard(itemId, "partner_b");
		assert.equal(response.status, 404);
		const body = await response.json();
		assert.ok(isArguments(body));
		const { correlation_id: _, ...refusal } = body;
		assert.deepEqual(refusal, missing);
	}
});

test("dashboard sends approved and heuristic sends to waiting and failed deliveries to reminders", async () => {
	const { reminders, waiting } = await dashboard();
	assert.partialDeepStrictEqual(
		waiting.find((card) => card.reply_draft_id === id(25)),
		{
			waiting_reason: "Waiting for Outlook to confirm delivery",
			primary_action: null,
		},
	);
	assert.equal(
		reminders.find((card) => card.reply_draft_id === id(26))?.primary_action,
		"Review delivery",
	);
	assert.ok([...reminders, ...waiting].every((card) => !("thread" in card)));
	assert.equal(
		waiting.find((card) => card.reply_draft_id === id(24))?.section,
		"working",
	);
});

test("both Home views count days late when a reply draft leads an overdue decision", async (t) => {
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2026-01-16T05:55:00Z"),
	});
	const { reminders } = await dashboard();
	const card = reminders.find((card) => card.reply_draft_id === id(21));
	assert.equal(card?.due_on, "2026-01-09");
	assert.ok(typeof card.days_late === "number" && card.days_late >= 1);
	assert.equal(
		(await inbox()).find((item) => item.reply_draft_id === id(21))?.days_late,
		card.days_late,
	);
	assert.equal(
		card.late_label,
		`${card.days_late} ${card.days_late === 1 ? "day" : "days"} late`,
	);
});

test("dashboard keeps one conversation card while delivery is unconfirmed", async () => {
	const proposer = other;
	const user = "partner_b";
	const draft = id(70);
	const suggestion = id(71);
	const source = id(78);
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into activity (id, kind, happened_at) values ('${source}', 'email', '2026-01-03');
		insert into email (activity_id, message_id, conversation_id, sender, subject, body)
		values ('${source}', 'waiting-example@example.test', 'Waiting thread', 'pat@example.test', 'Floor plan', 'Please send the plan.');
		insert into activity_about (activity_id, deal_id) values ('${source}', '${deal}');
		insert into email_mailbox (activity_id, user_id) values ('${source}', '${proposer}');
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
			values ('${draft}', '${source}', '${proposer}', 'old_system', 'Floor plan', 'Here it is.', 'Please send the plan.');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what, owner_party_id)
			values ('${suggestion}', 'next_step', '${source}', 'email', 'Please send the plan.', 'old_system',
				'${deal}', 'Send the plan', '${proposer}');
		commit;`);
	const before = await dashboard(user);
	const pending = before.reminders.find(
		(card) => card.reply_draft_id === draft,
	);
	assert.ok(typeof pending?.card_id === "string");
	await db.query(`begin;
		select set_config('engine.user_id', '${proposer}', true);
		update reply_draft set status = 'approved', to_address = 'pat@example.test',
			cc_address = 'copy@example.test' where id = '${draft}';
		select set_config('engine.job', 'old_system', true);
		update reply_draft set status = 'failed', failure_reason = 'unconfirmed_after_3' where id = '${draft}';
		commit;`);
	const { reminders, waiting } = await dashboard(user);
	assert.ok(reminders.every((card) => card.card_id !== pending.card_id));
	const matches = waiting.filter((card) => card.card_id === pending.card_id);
	assert.equal(matches.length, 1);
	assert.partialDeepStrictEqual(matches[0], {
		card_id: pending.card_id,
		proposal_id: suggestion,
		suggestions: [{ id: suggestion }],
		waiting_reason: "Waiting for Outlook to confirm delivery",
		primary_action: null,
		fallback_reply_draft: { id: draft, failure_reason: "unconfirmed_after_3" },
	});
	const linked = await linkedCard(`reply_draft:${draft}`, user);
	assert.equal(linked.status, 200);
	assert.deepEqual(await linked.json(), matches[0]);
});

test("a failed reply leaves Home once its owner replies from Outlook, while an unconfirmed one keeps waiting", async () => {
	const owner = id(91);
	const user = "outlook-replier";
	const [failed, unconfirmed] = [id(92), id(93)];
	const [failedEmail, unconfirmedEmail] = [id(94), id(95)];
	const replies = [id(96), id(97)];
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values ('${owner}', 'person', 'Example Replier');
		insert into app_user (id, slug) values ('${owner}', '${user}');
		insert into party_email (party_id, address, label) values ('${owner}', 'replier@example.test', 'work');
		insert into activity (id, kind, happened_at) values
			('${failedEmail}', 'email', '2026-01-02'), ('${unconfirmedEmail}', 'email', '2026-01-02');
		insert into email (activity_id, message_id, conversation_id, sender, subject, body) values
			('${failedEmail}', '<${failedEmail}@example.test>', 'Failed thread', 'pat@example.test', 'Plan', 'Please send the plan.'),
			('${unconfirmedEmail}', '<${unconfirmedEmail}@example.test>', 'Unconfirmed thread', 'pat@example.test', 'Plan', 'Please send the plan.');
		insert into email_mailbox (activity_id, user_id) values ('${failedEmail}', '${owner}'), ('${unconfirmedEmail}', '${owner}');
		insert into activity_about (activity_id, party_id) values ('${failedEmail}', '${owner}'), ('${unconfirmedEmail}', '${owner}');
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence) values
			('${failed}', '${failedEmail}', '${owner}', 'old_system', 'Plan', 'Here it is.', 'Please send the plan.'),
			('${unconfirmed}', '${unconfirmedEmail}', '${owner}', 'old_system', 'Plan', 'Here it is.', 'Please send the plan.');
		select set_config('engine.job', '', true), set_config('engine.user_id', '${owner}', true);
		update reply_draft set status = 'approved', to_address = 'pat@example.test', cc_address = 'copy@example.test'
			where id in ('${failed}', '${unconfirmed}');
		select set_config('engine.job', 'old_system', true);
		update reply_draft set status = 'failed', failure_reason = 'attachment_missing' where id = '${failed}';
		update reply_draft set status = 'failed', failure_reason = 'unconfirmed_after_3' where id = '${unconfirmed}';
		commit;`);
	const before = await dashboard(user);
	assert.equal(
		before.reminders.find((card) => card.reply_draft_id === failed)
			?.primary_action,
		"Review delivery",
	);
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into activity (id, kind, happened_at) values
			('${replies[0]}', 'email', clock_timestamp()), ('${replies[1]}', 'email', clock_timestamp());
		insert into email (activity_id, message_id, conversation_id, sender, subject, body) values
			('${replies[0]}', '<${replies[0]}@example.test>', 'Failed thread', 'replier@example.test', 'RE: Plan', 'Attached.'),
			('${replies[1]}', '<${replies[1]}@example.test>', 'Unconfirmed thread', 'replier@example.test', 'RE: Plan', 'Here it is.');
		insert into email_mailbox (activity_id, user_id) values ('${replies[0]}', '${owner}'), ('${replies[1]}', '${owner}');
		insert into email_recipient (activity_id, position, address, kind) values
			('${replies[0]}', 0, 'pat@example.test', 'to'), ('${replies[1]}', 0, 'pat@example.test', 'to');
		insert into activity_about (activity_id, party_id) values ('${replies[0]}', '${owner}'), ('${replies[1]}', '${owner}');
		commit;`);
	const { reminders, waiting } = await dashboard(user);
	assert.deepEqual(reminders, []);
	assert.deepEqual(
		waiting.map((card) => card.reply_draft_id),
		[unconfirmed],
	);
	const linked = await linkedCard(`reply_draft:${failed}`, user);
	assert.equal(linked.status, 200);
	assert.deepEqual(await linked.json(), {
		item_id: `reply_draft:${failed}`,
		state: "replaced",
	});
});

test("only a reply to the draft's recipient replaces it, and hides the conversation's older draft and fallback", async () => {
	const owner = other;
	const user = "partner_b";
	const [older, failed, suggestion] = [id(111), id(112), id(113)];
	const [olderEmail, newerEmail, forward, reply] = [
		id(114),
		id(115),
		id(116),
		id(117),
	];
	const sent = (activity: string, subject: string, to: string) =>
		db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into activity (id, kind, happened_at) values ('${activity}', 'email', clock_timestamp());
		insert into email (activity_id, message_id, conversation_id, sender, subject, body) values
			('${activity}', '<${activity}@example.test>', 'Answered thread', 'forwarder@example.test', '${subject}', 'See below.');
		insert into email_mailbox (activity_id, user_id) values ('${activity}', '${owner}');
		insert into activity_about (activity_id, party_id) values ('${activity}', '${owner}');
		insert into email_recipient (activity_id, position, address, kind) values ('${activity}', 0, '${to}', 'to');
		commit;`);
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party_email (party_id, address, label) values ('${owner}', 'forwarder@example.test', 'work');
		insert into activity (id, kind, happened_at) values
			('${olderEmail}', 'email', '2026-01-01'), ('${newerEmail}', 'email', '2026-01-02');
		insert into email (activity_id, message_id, conversation_id, sender, subject, body) values
			('${olderEmail}', '<${olderEmail}@example.test>', 'Answered thread', 'pat@example.test', 'Plan', 'Please send the plan.'),
			('${newerEmail}', '<${newerEmail}@example.test>', 'Answered thread', 'pat@example.test', 'RE: Plan', 'Still need the plan.');
		insert into email_mailbox (activity_id, user_id) values ('${olderEmail}', '${owner}'), ('${newerEmail}', '${owner}');
		insert into activity_about (activity_id, party_id) values ('${olderEmail}', '${owner}'), ('${newerEmail}', '${owner}');
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence) values
			('${older}', '${olderEmail}', '${owner}', 'old_system', 'Plan', 'Here it is.', 'Please send the plan.'),
			('${failed}', '${newerEmail}', '${owner}', 'old_system', 'Plan', 'Here it is.', 'Still need the plan.');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what, owner_party_id)
			values ('${suggestion}', 'next_step', '${newerEmail}', 'email', 'Still need the plan.', 'old_system',
				'${deal}', 'Send the plan', '${owner}');
		select set_config('engine.job', '', true), set_config('engine.user_id', '${owner}', true);
		update reply_draft set status = 'approved', to_address = 'pat@example.test', cc_address = 'copy@example.test'
			where id = '${failed}';
		select set_config('engine.job', 'old_system', true);
		update reply_draft set status = 'failed', failure_reason = 'attachment_missing' where id = '${failed}';
		commit;`);
	const withFallback = {
		proposal_id: suggestion,
		fallback_reply_draft: { id: failed, status: "failed" },
	};
	const cards = async () =>
		(await dashboard(user)).reminders.filter(
			(card) =>
				card.proposal_id === suggestion ||
				card.reply_draft_id === older ||
				card.reply_draft_id === failed,
		);
	assert.equal((await cards()).length, 1);
	assert.partialDeepStrictEqual((await cards())[0], withFallback);
	await sent(forward, "FW: Plan", "colleague@example.test");
	assert.equal((await cards()).length, 1);
	assert.partialDeepStrictEqual((await cards())[0], withFallback);
	await sent(reply, "RE: Plan", "pat@example.test");
	const answered = await cards();
	assert.deepEqual(
		answered.map((card) => [card.proposal_id, card.reply_draft_id ?? null]),
		[[suggestion, null]],
	);
	assert.ok(answered[0] && !("fallback_reply_draft" in answered[0]));
});

test("Home shows only its partner's active drafts and one per known conversation", async (t) => {
	reviewDay(t);
	const drafts = (await inbox()).filter(
		(card) => card.kind_label === "Reply draft" && card.source_state !== "done",
	);
	assert.deepEqual(drafts.map((card) => card.reply_draft_id).sort(), [
		id(21),
		id(24),
		id(25),
		id(26),
	]);
	assert.partialDeepStrictEqual(
		drafts.find((card) => card.reply_draft_id === id(21)),
		{
			item_id: `reply_draft:${id(21)}`,
			source_version: "1",
			title: "Reply to Pat Example about Example Dental",
			why: "Pat Example asked for tour times at Cedar Suite. Email on Friday.",
			primary_action: "Review reply",
			open_url: `/deals?deal=${deal}`,
			section: "inbox",
			source_activity: {
				kind: "email",
				id: id(11),
				deal_id: deal,
				happened_at: "2026-01-03T00:00:00.000Z",
			},
		},
	);
	assert.partialDeepStrictEqual(
		drafts.find((card) => card.reply_draft_id === id(25)),
		{
			section: "working",
			primary_action: null,
		},
	);
	assert.deepEqual(
		(await inbox("partner_b"))
			.filter((card) => card.kind_label === "Reply draft")
			.map((card) => card.reply_draft_id),
		[id(22)],
	);
});

test("Home explains a failed reply without changing its recorded delivery code", async () => {
	assert.partialDeepStrictEqual(
		(await inbox()).find((card) => card.reply_draft_id === id(26)),
		{
			source_state: "failed",
			title: "Reply failed — shared@example.test",
			why: "An attachment could not be found.",
			primary_action: "Review delivery",
			failure_reason: "attachment_missing",
		},
	);
});

test("Home can snooze a failed reply on the dashboard and its lead in the Inbox", async () => {
	const user = { user: "partner_a" };
	const address = "new-sender@example.test";
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		update email set sender = '${address}', message_id = 'Example-New-Sender' where activity_id = '${id(16)}';
		insert into email_mailbox (activity_id, user_id) values ('${id(16)}', '${partner}');
		commit;`);
	const [created, lead] = await save(
		{ job: "mail_capture", for_user: user.user },
		"proposals/email-lead",
		{
			idempotency_key: randomUUID(),
			address,
			display_name: "New Sender",
			summary: "Asked about leasing a suite.",
			first_seen_at: "2026-01-08T12:00:00Z",
			message_ref: "example-new-sender",
			message_id: "Example-New-Sender",
			applies_to: "new_matter",
			confidence: 0.9,
		},
	);
	assert.equal(created, 201, JSON.stringify(lead));
	await db.query(
		`update attention_release_assignment set release_at = '2026-01-01'
		 where recipient_id = $1 and source_kind = 'proposal' and source_id = $2`,
		[partner, lead.proposal_id],
	);

	const { reminders, inbox: decisions = [] } = await dashboard(
		user.user,
		"home-inbox.v6",
	);
	const draft = [...reminders, ...decisions].find(
		({ item_id }) => item_id === `reply_draft:${id(26)}`,
	);
	const leadCard = (await inbox()).find(
		({ item_id }) => item_id === `suggestion:${lead.proposal_id}`,
	);
	assert.partialDeepStrictEqual(leadCard, {
		fallback_reply_draft: { id: id(26), status: "failed" },
	});
	for (const card of [draft, leadCard]) {
		assert.ok(card);
		const [status, result] = await save(user, "home/marks", {
			idempotency_key: randomUUID(),
			item_id: card.item_id,
			base_version: card.base_version,
			action: "snooze",
			until: "2999-01-01T00:00:00Z",
		});
		assert.equal(
			status,
			200,
			JSON.stringify({ item_id: card.item_id, result }),
		);
	}
});

test("Home list and exact card keep a legacy heuristic send pending", async (t) => {
	const draft = id(24);
	const item_id = `reply_draft:${draft}`;
	const expected = {
		item_id,
		source_state: "working",
		section: "working",
		completed_at: null,
		primary_action: null,
		send_outcome: {
			outcome: "pending",
			draft_id: draft,
			version: 2,
			attempt_id: null,
			email_activity_id: null,
			failure_reason: null,
			retry_eligible: false,
		},
	};
	await t.test("list", async () => {
		const cards = (await inbox()).filter((card) => card.item_id === item_id);
		assert.equal(cards.length, 1);
		assert.partialDeepStrictEqual(cards[0], expected);
	});
	await t.test("exact card", async () => {
		const response = await linkedCard(item_id);
		assert.equal(response.status, 200);
		assert.partialDeepStrictEqual(await response.json(), expected);
	});
});

for (const item_id of [`suggestion:${id(32)}`, `reply_draft:${id(21)}`]) {
	test(`Home snoozes and undoes ${item_id.split(":")[0]} through its card version`, async () => {
		const user = { user: "partner_a" };
		const card = async () =>
			(await inbox()).find((item) => item.item_id === item_id);
		const original = await card();
		assert.ok(original);
		const until = new Date(Date.now() + 86_400_000).toISOString();
		const snooze = {
			idempotency_key: randomUUID(),
			item_id,
			base_version: original.base_version,
			action: "snooze",
			until,
		};
		const [foreign] = await save({ user: "partner_b" }, "home/marks", snooze);
		assert.equal(foreign, 404);
		const [status, answer] = await save(user, "home/marks", snooze);
		assert.equal(status, 200);
		assert.partialDeepStrictEqual(answer, {
			item_id,
			previous: { disposition: null, snoozed_until: null },
		});
		assert.partialDeepStrictEqual(await card(), {
			section: "snoozed",
			snoozed_until: until,
			base_version: answer.base_version,
		});
		const { waiting } = await dashboard();
		assert.partialDeepStrictEqual(
			waiting.find((entry) => entry.item_id === item_id),
			{
				waiting_reason: "Snoozed",
				returns_at: until,
				base_version: answer.base_version,
				primary_action: null,
			},
		);
		const [stale] = await save(user, "home/marks", {
			...snooze,
			idempotency_key: randomUUID(),
		});
		assert.equal(stale, 409);
		if (item_id === `reply_draft:${id(21)}`) {
			assert.partialDeepStrictEqual(await card(), {
				section: "snoozed",
				suggestions: [{ id: id(30) }, { id: id(31) }, { id: id(38) }],
			});
			assert.ok(
				!(await inbox()).some(
					(item) => item.item_id === `suggestion:${id(30)}`,
				),
			);
			const priorities = await request(
				user,
				"home/mail-priorities",
				{ method: "GET" },
				{},
			);
			assert.equal(priorities.status, 200);
			const page: unknown = await priorities.json();
			assert.ok(isArguments(page) && Array.isArray(page.items));
			assert.ok(
				!page.items
					.filter(isArguments)
					.some((row) => row.conversation_id === "Thread"),
			);
		}
		const [undone, receipt] = await save(user, "home/marks", {
			idempotency_key: randomUUID(),
			item_id,
			base_version: answer.base_version,
			action: "unsnooze",
		});
		assert.equal(undone, 200);
		assert.partialDeepStrictEqual(await card(), {
			section: "inbox",
			snoozed_until: null,
			base_version: receipt.base_version,
		});
		assert.notEqual(receipt.base_version, original.base_version);
	});
}

test("A new suggestion keeps the conversation snoozed and unsnooze returns it to the inbox", async () => {
	const user = { user: "partner_b" };
	const reviewer = other;
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);

		select set_config('engine.user_id', '${reviewer}', true);
		insert into activity (id, kind, happened_at) values
			('${id(17)}', 'email', '2026-01-10'), ('${id(18)}', 'email', '2026-01-11');
		insert into email (activity_id, message_id, conversation_id, sender, subject, body) values
			('${id(17)}', '<first@example.test>', 'Reviewer thread', 'pat@example.test', 'Example suite', 'Here is the first plan.'),
			('${id(18)}', '<second@example.test>', 'Reviewer thread', 'pat@example.test', 'Example suite', 'Here is the newer plan.');
		insert into activity_about (activity_id, deal_id) values ('${id(17)}', '${deal}');
		insert into activity_about (activity_id, party_id) values ('${id(18)}', '${knownContact}');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id)
			values ('${id(50)}', 'file_to_deal', '${id(17)}', 'email', 'Please file the plan.', 'old_system', '${suggestedDeal}'),
				('${id(51)}', 'possible_new_deal', '${id(17)}', 'email', 'Another example suite.', 'old_system', null);
		commit;`);
	const card = async () => {
		const item = (await inbox(user.user)).find(({ proposal_id }) =>
			[50, 51, 52].map(id).includes(String(proposal_id)),
		);
		assert.ok(item);
		return item;
	};
	const mark = async (
		action: string,
		saved?: Record<string, unknown>,
		until?: string,
	) => {
		const item = saved ?? (await card());
		return save(user, "home/marks", {
			idempotency_key: randomUUID(),
			item_id: item.item_id,
			base_version: item.base_version,
			action,
			...(until && { until }),
		});
	};
	const until = new Date(Date.now() + 86_400_000).toISOString();
	assert.equal((await mark("snooze", await card(), until))[0], 200);
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true), set_config('engine.user_id', '${reviewer}', true);
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job)
			values ('${id(52)}', 'possible_new_deal', '${id(18)}', 'email', 'Review the newer suite.', 'old_system');
		commit;`);
	assert.partialDeepStrictEqual(await card(), {
		item_id: `suggestion:${id(52)}`,
		section: "snoozed",
		snoozed_until: until,
	});
	const [unsnoozed, receipt] = await mark("unsnooze");
	assert.equal(unsnoozed, 200);
	assert.equal((await card()).section, "inbox");
	const [decided] = await save(user, `proposals/${id(50)}/decision`, {
		idempotency_key: randomUUID(),
		decision: "dismiss",
	});
	assert.equal(decided, 200);
	assert.partialDeepStrictEqual(await card(), {
		section: "inbox",
		merged_source_ids: [id(52)],
	});
	const [stale] = await mark("snooze", receipt, until);
	assert.equal(stale, 409);
});

test("Home groups pending suggestions from each email conversation or call and keeps their targets", async (t) => {
	reviewDay(t);
	const suggestions = (await inbox()).filter((card) =>
		Array.isArray(card.suggestions),
	);
	assert.deepEqual(
		suggestions.flatMap((card) => card.merged_source_ids).sort(),
		[21, 30, 31, 32, 33, 34, 37, 38].map(id),
	);
	assert.partialDeepStrictEqual(
		suggestions.find((card) => card.reply_draft_id === id(21)),
		{
			source_type: "email_proposal",
			open_url: `/deals?deal=${deal}`,
			merged_source_ids: [id(21), id(30), id(31), id(38)],
			suggestions: [{ id: id(30) }, { id: id(31) }, { id: id(38) }],
			source_activity: { kind: "email", id: id(11) },
		},
	);
	assert.partialDeepStrictEqual(
		suggestions.find((card) => card.proposal_id === id(34)),
		{
			source_type: "capture_session",
			kind_label: "Call",
			title: "Follow-up — Example Dental",
			why: "Send a budget. Call with Known Contact on Friday. 2 decisions to review.",
			primary_action: "Review suggestions",
			merged_source_ids: [id(34), id(33)],
			open_url: `/calls?session=${call}`,
			source_activity: { kind: "call", id: call },
		},
	);
	const otherCards = await inbox("partner_b");
	assert.partialDeepStrictEqual(
		otherCards.find((card) => card.proposal_id === otherFiling),
		{
			merged_source_ids: [otherFiling],
			ball_user_id: other,
			ball_display_name: "Other Partner",
			routing_revision: "0",
		},
	);
	assert.deepEqual(
		otherCards.find((card) => card.reply_draft_id === id(22))
			?.merged_source_ids,
		[id(22)],
	);
	assert.ok(
		otherCards.every(
			({ merged_source_ids }) =>
				!Array.isArray(merged_source_ids) ||
				!merged_source_ids.includes(id(38)),
		),
	);
});

test("Home names the deal and proposed phase even when the meeting proposal has no action text", async (t) => {
	reviewDay(t);
	const proposal = randomUUID();
	await db.query(`begin; select set_config('engine.job', 'old_system', true), set_config('engine.user_id', '${other}', true);
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, to_phase)
			values ('${proposal}', 'phase_move', '${meeting}', 'meeting', 'We received the LOI in site_selection.', 'old_system', '${deal}', 'negotiation');
		commit;`);
	assert.partialDeepStrictEqual(
		(await inbox("partner_a")).find((card) => card.proposal_id === proposal),
		{
			title: "Move Example Dental to Negotiating",
			why: "We received the LOI in site selection. Meeting on Saturday. Proposed: Move Example Dental to Negotiating.",
			primary_action: "Review suggestions",
			open_url: `/deals?deal=${deal}`,
			source_activity: {
				kind: "meeting",
				id: meeting,
				happened_at: "2026-01-03T12:00:00.000Z",
			},
		},
	);
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		delete from proposal where id = '${proposal}'; commit;`);
});

for (const decision of ["accept", "dismiss"]) {
	test(`The mailbox partner can ${decision} a new sender's suggestion from Home`, async () => {
		const user = { user: "partner_a" };
		const job = { job: "mail_capture", for_user: user.user };
		const address = `new-${decision}@example.test`;
		const quote =
			decision === "accept" ? "I am looking to lease a suite." : null;
		const [stored, proposal] = await save(job, "proposals/email-lead", {
			idempotency_key: randomUUID(),
			address,
			display_name: "New Example",
			summary: "Asked about leasing a suite.",
			first_seen_at: "2026-01-08T12:00:00Z",
			message_ref: `example-mail-${decision}`,
			applies_to: "new_matter",
			confidence: 0.9,
			...(quote && { evidence_quote: quote }),
		});
		assert.equal(stored, 201);
		const proposalId = proposal.proposal_id;
		assert.equal(typeof proposalId, "string");
		const path = `proposals/${proposalId}`;
		const findCards = async (viewer = user.user) =>
			(await inbox(viewer)).filter((card) => card.proposal_id === proposalId);
		assert.partialDeepStrictEqual(await findCards(), [
			{
				item_id: `suggestion:${proposalId}`,
				title: "Add lead — New Example",
				source_type: "email_proposal",
				section: "inbox",
				source_activity: null,
				open_url: null,
				suggestions: [
					{ id: proposalId, kind: "email_lead", activity_id: null },
				],
			},
		]);
		assert.deepEqual(await findCards("partner_b"), []);
		const detail = await request(user, path, { method: "GET" });
		assert.equal(detail.status, 200);
		assert.partialDeepStrictEqual(await detail.json(), {
			proposal_id: proposalId,
			kind: "email_lead",
			target_name: "New Example",
			evidence: "Asked about leasing a suite.",
			evidence_quote: quote,
			applies_to: "new_matter",
			source_activity: {
				kind: "email",
				id: null,
				happened_at: "2026-01-08T12:00:00Z",
				sender: address,
				sender_name: "New Example",
				subject: null,
				body: null,
			},
		});
		assert.equal(
			(await request({ user: "partner_b" }, path, { method: "GET" })).status,
			404,
		);
		const decide = (caller: typeof user | typeof job) =>
			save(caller, `${path}/decision`, {
				idempotency_key: randomUUID(),
				decision,
				...(decision === "dismiss" && { reason: "Outside our market" }),
			});
		assert.equal((await decide(job))[0], 403);
		assert.equal((await decide({ user: "partner_b" }))[0], 404);
		const [decided, receipt] = await decide(user);
		assert.equal(decided, 200);
		assert.equal(
			receipt.status,
			decision === "accept" ? "accepted" : "dismissed",
		);
		if (decision === "accept") {
			const role = await db.query(
				`select role.stage, role.owner_user_id from party_role role
				join party_email email on email.party_id = role.party_id
				where role.role = 'lead' and email.address = $1`,
				[address],
			);
			assert.deepEqual(role.rows, [{ stage: "new", owner_user_id: partner }]);
		}
		assert.deepEqual(await findCards(), []);
		assert.equal((await request(user, path, { method: "GET" })).status, 404);
	});
}

test("Home stops offering a lead when its sender is verified as a partner", async () => {
	const address = "example-partner-address@example.test";
	const [status, proposal] = await save(
		{ job: "mail_capture", for_user: "partner_a" },
		"proposals/email-lead",
		{
			idempotency_key: randomUUID(),
			address,
			display_name: "Example Sender",
			summary: "Asked about leasing a suite.",
			first_seen_at: "2026-01-08T12:00:00Z",
			message_ref: "example-mail-partner",
			applies_to: "new_matter",
			confidence: 0.9,
		},
	);
	assert.equal(status, 201);
	const card = async () =>
		(await inbox()).find((row) => row.proposal_id === proposal.proposal_id);
	assert.ok(await card());

	const account = other;
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party_email (party_id, address, label) values ('${account}', '${address}', 'personal');
		commit;`);
	assert.equal(await card(), undefined);
});

test("Home keeps a possible lead when a partner shares the sender address with an outside party", async () => {
	const address = "shared-address@example.test";
	const [status, proposal] = await save(
		{ job: "mail_capture", for_user: "partner_a" },
		"proposals/email-lead",
		{
			idempotency_key: randomUUID(),
			address,
			display_name: "Example Sender",
			summary: "Asked about leasing a suite.",
			first_seen_at: "2026-01-08T12:00:00Z",
			message_ref: "example-mail-shared-address",
			applies_to: "new_matter",
			confidence: 0.9,
		},
	);
	assert.equal(status, 201);

	const account = other;
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party_email (party_id, address, label) values
			('${account}', '${address}', 'personal'), ('${knownContact}', '${address}', 'work');
		commit;`);
	assert.ok(
		(await inbox()).some((row) => row.proposal_id === proposal.proposal_id),
	);
});

for (const match of [
	"message_id",
	"conversation_id",
	"other_mailbox",
	"mismatch",
]) {
	test(`Home groups a new sender's filing and lead suggestions by verified mail identity (${match})`, async (t) => {
		reviewDay(t);
		const user = { user: "partner_a" };
		const job = { job: "mail_capture", for_user: user.user };
		const otherMailbox = { ...job, for_user: "partner_b" };
		const sender = `${match}@example.test`.replaceAll("_", "-");
		const messageId = `Exact-${sender}`;
		const conversationId = `Outlook-${match}`;
		const happenedAt = "2026-01-08T12:00:00Z";
		const [proposed, lead] = await save(job, "proposals/email-lead", {
			idempotency_key: randomUUID(),
			address: sender,
			display_name: "New Sender",
			summary: "Asked about leasing a suite.",
			first_seen_at: happenedAt,
			message_ref: `local-${match}`,
			applies_to: "new_matter",
			confidence: 0.9,
			...(match === "conversation_id"
				? { conversation_id: conversationId }
				: {
						message_id:
							match === "mismatch" ? messageId.toLowerCase() : messageId,
					}),
		});
		assert.equal(proposed, 201);
		const byConversation = match === "conversation_id";
		const mail = {
			kind: "email",
			happened_at: byConversation ? "2026-01-10T12:00:00Z" : happenedAt,
			email: {
				message_id: messageId,
				...(match === "conversation_id" && { conversation_id: conversationId }),
				sender: byConversation ? "newer-reply@example.test" : sender,
				sender_name: byConversation ? "Newer Reply" : "New Sender",
				recipients: [{ address: "known-cc@example.test", kind: "cc" }],
				subject: "Floor plan",
				body: "Text from the filed email.",
			},
		};
		const [stored, email] = await save(otherMailbox, "activities", {
			...mail,
			idempotency_key: randomUUID(),
		});
		assert.equal(stored, 201);
		if (match !== "other_mailbox")
			assert.equal(
				(
					await save(job, "activities", {
						...mail,
						idempotency_key: randomUUID(),
					})
				)[0],
				201,
			);
		if (byConversation)
			await db.query(`begin; select set_config('engine.job', 'old_system', true);
				insert into email_summary (activity_id, source_activity_id, source_hash, generator_version, status, text, provenance, recorded_at)
					values ('${email.activity_id}', '${email.activity_id}', 'sha256:' || repeat('b', 64), 'example.v1', 'available',
						'Newer Reply confirmed the floor plan.', '{}', '2026-01-10');
				commit;`);
		const [suggested, filing] = await save(otherMailbox, "proposals", {
			idempotency_key: randomUUID(),
			kind: "file_to_deal",
			activity_id: email.activity_id,
			evidence: "The floor plan belongs to this deal.",
			deal_id: deal,
		});
		assert.equal(suggested, 201);
		const relevantCards = async (viewer = user.user) =>
			(await inbox(viewer)).filter(
				(card) =>
					Array.isArray(card.merged_source_ids) &&
					card.merged_source_ids.some(
						(id) => id === lead.proposal_id || id === filing.proposal_id,
					),
			);
		const [otherCards, cards, dashboardCards] = await Promise.all([
			relevantCards("partner_b"),
			relevantCards(),
			dashboard(),
		]);
		if (match === "other_mailbox") {
			assert.partialDeepStrictEqual(otherCards, [
				{ suggestions: [{ id: filing.proposal_id, kind: "file_to_deal" }] },
			]);
		} else assert.deepEqual(otherCards, []);
		assert.ok(
			[...dashboardCards.reminders, ...dashboardCards.waiting].every(
				(card) =>
					Array.isArray(card.merged_source_ids) &&
					card.merged_source_ids.every((member) => member !== lead.proposal_id),
			),
		);
		if (match === "other_mailbox") {
			assert.deepEqual(cards, []);
			assert.equal(
				(await linkedCard(`suggestion:${lead.proposal_id}`, user.user)).status,
				404,
			);
			assert.equal(
				(
					await save(
						{ user: "partner_b" },
						`proposals/${filing.proposal_id}/decision`,
						{
							idempotency_key: randomUUID(),
							decision: "dismiss",
						},
					)
				)[0],
				200,
			);
			return;
		}
		if (match === "mismatch") {
			const standalone = cards.find(
				(card) => card.proposal_id === lead.proposal_id,
			);
			assert.equal(cards.length, 2);
			assert.partialDeepStrictEqual(standalone, {
				title: "Add lead — New Sender",
				source_activity: null,
				suggestions: [
					{ id: lead.proposal_id, kind: "email_lead", activity_id: null },
				],
			});
			for (const [caller, proposal] of [
				[user, lead],
				[user, filing],
			] as const) {
				assert.equal(
					(
						await save(caller, `proposals/${proposal.proposal_id}/decision`, {
							idempotency_key: randomUUID(),
							decision: "dismiss",
							reason: "Outside our market.",
						})
					)[0],
					200,
				);
			}
			return;
		}

		assert.equal(
			cards.length,
			1,
			"the filing and possible lead share one Home card",
		);
		assert.partialDeepStrictEqual(cards[0], {
			proposal_id: filing.proposal_id,
			primary_action: "Choose deal",
			source_activity: { id: email.activity_id, kind: "email" },
			suggestions: [
				{
					id: filing.proposal_id,
					kind: "file_to_deal",
					activity_id: email.activity_id,
				},
				{ id: lead.proposal_id, kind: "email_lead", activity_id: null },
			],
		});
		const details = await request(user, `proposals/${lead.proposal_id}`, {
			method: "GET",
		});
		assert.equal(details.status, 200);
		assert.partialDeepStrictEqual(await details.json(), {
			evidence: "Asked about leasing a suite.",
			source_activity: { id: null, subject: null, body: null, summary: null },
		});
		for (const proposal of [filing, lead]) {
			if (byConversation && proposal === lead)
				assert.partialDeepStrictEqual(await relevantCards(), [
					{
						proposal_id: lead.proposal_id,
						title: "Add lead — New Sender",
						why: "Asked about leasing a suite. Email from New Sender today. Review the possible lead.",
						source_activity: null,
					},
				]);
			const [status] = await save(
				user,
				`proposals/${proposal.proposal_id}/decision`,
				{
					idempotency_key: randomUUID(),
					decision: "accept",
					...(proposal === filing && { reason: "File the floor plan." }),
				},
			);
			assert.equal(status, 200);
		}
		assert.deepEqual(await relevantCards(), []);
	});
}

// A job suggests the same decision on every message of a conversation.
async function suggestOnEachMessage(
	conversation: string,
	kind: string,
	days = [11, 12, 13],
) {
	const job = { job: "mail_capture", for_user: "partner_a" };
	const ids: string[] = [];
	for (const day of days) {
		const [stored, email] = await save(job, "activities", {
			idempotency_key: randomUUID(),
			kind: "email",
			happened_at: `2026-01-${day}T12:00:00Z`,
			email: {
				message_id: `<${conversation}-${day}@example.test>`,
				conversation_id: conversation,
				sender: "pat@example.test",
				recipients: [],
				subject: `Suite question ${day}`,
				body: `Message ${day} about the suite.`,
			},
		});
		assert.equal(stored, 201);
		const [suggested, proposal] = await save(job, "proposals", {
			idempotency_key: randomUUID(),
			kind,
			activity_id: email.activity_id,
			evidence: "This thread is about the suite.",
			...(kind === "file_to_deal" && { deal_id: deal }),
		});
		assert.equal(suggested, 201);
		ids.push(String(proposal.proposal_id));
	}
	return ids;
}

test("Home shows a filing suggested on every message of a conversation once and settles it for the thread", async () => {
	const user = { user: "partner_a" };
	const conversation = "Outlook-repeat-filing";
	const filings = await suggestOnEachMessage(
		conversation,
		"file_to_deal",
		[11],
	);
	const requested_item_id = `suggestion:${filings[0]}`;
	assert.equal((await linkedCard(requested_item_id)).status, 200);
	filings.push(
		...(await suggestOnEachMessage(conversation, "file_to_deal", [12, 13])),
	);
	const currentItemId = `suggestion:${filings[2]}`;
	const [{ reminders }, earlierLink, foreignLink] = await Promise.all([
		dashboard(),
		linkedCard(requested_item_id),
		linkedCard(requested_item_id, "partner_b"),
	]);
	const currentCard = reminders.find(
		({ item_id }) => item_id === currentItemId,
	);
	assert.ok(currentCard);
	assert.ok(Array.isArray(currentCard.filing_members));
	assert.match(String(currentCard.why), /3 decisions to review/);
	const members = currentCard.filing_members.filter(isArguments);
	assert.deepEqual(
		members.map((m) => m.proposal_id),
		[...filings].reverse(),
	);
	assert.deepEqual(
		members.map((m) => m.subject),
		["Suite question 13", "Suite question 12", "Suite question 11"],
	);
	assert.ok(members[0]?.display_group);
	assert.equal(new Set(members.map((m) => m.display_group)).size, 1);
	assert.equal(new Set(members.map((m) => m.activity_id)).size, 3);
	assert.equal(earlierLink.status, 200);
	assert.deepEqual(await earlierLink.json(), {
		...currentCard,
		requested_item_id,
	});
	assert.equal(foreignLink.status, 404);
	const choices = await suggestOnEachMessage(
		"Outlook-repeat-choice",
		"possible_new_deal",
	);
	const decisions = (cards: Awaited<ReturnType<typeof inbox>>, ids: string[]) =>
		cards.flatMap(({ suggestions }) => {
			const shown = Array.isArray(suggestions)
				? suggestions.filter(isArguments).map(({ id }) => String(id))
				: [];
			return shown.some((id) => ids.includes(id)) ? [shown] : [];
		});
	const pending = await inbox();
	for (const ids of [filings, choices])
		assert.deepEqual(decisions(pending, ids), [[ids[2]]]);
	for (const [ids, decision] of [
		[filings, { decision: "accept", reason: "The thread is about this deal." }],
		[choices, { decision: "dismiss", reason: "Not a deal." }],
	] as const) {
		const [status] = await save(user, `proposals/${ids[2]}/decision`, {
			idempotency_key: randomUUID(),
			...decision,
		});
		assert.equal(status, 200);
		const item_id = `suggestion:${ids[2]}`;
		const [cards, linked] = await Promise.all([inbox(), linkedCard(item_id)]);
		assert.deepEqual(decisions(cards, ids), []);
		assert.equal(linked.status, 200);
		assert.deepEqual(await linked.json(), {
			item_id,
			state: decision.decision === "accept" ? "done" : "dropped",
			reason: decision.reason,
		});
	}
	const settled = await db.query(
		`select p.kind, p.status, about.deal_id from proposal p
		left join activity_about about on about.activity_id = p.activity_id and about.deal_id is not null
		where p.id = any($1::uuid[]) order by p.kind, p.created_at`,
		[[...filings, ...choices]],
	);
	assert.deepEqual(settled.rows, [
		...filings.map(() => ({
			kind: "file_to_deal",
			status: "accepted",
			deal_id: deal,
		})),
		...choices.map(() => ({
			kind: "possible_new_deal",
			status: "dismissed",
			deal_id: null,
		})),
	]);
});

test("Two accepts of different suggestions in one filing settle it once", async () => {
	// Locks are taken in id order, so the race clicks the lowest and highest ids.
	const [lowest, middle, highest] = (
		await suggestOnEachMessage("Outlook-racing-filing", "file_to_deal")
	).sort();
	const accept = (proposal: string | undefined) =>
		save({ user: "partner_a" }, `proposals/${proposal}/decision`, {
			idempotency_key: randomUUID(),
			decision: "accept",
			reason: "The thread is about this deal.",
		});
	// Holding the middle suggestion parks the first accept inside its decision.
	await db.query("begin");
	const pending: ReturnType<typeof accept>[] = [];
	try {
		await db.query("select from proposal where id = $1 for update", [middle]);
		const first = accept(lowest);
		pending.push(first);
		const firstPid = await blockedBy(db, first);
		assert.ok(
			firstPid,
			"The first accept did not wait for the held suggestion",
		);
		const second = accept(highest);
		pending.push(second);
		assert.ok(
			await blockedBy(db, second, firstPid),
			"The second accept did not wait for the first",
		);
	} finally {
		await db.query("rollback");
		await Promise.allSettled(pending);
	}
	const answers = await Promise.all(pending);
	assert.deepEqual(
		answers.map(([status, body]) => [status, body.error ?? body.status]),
		[
			[200, "accepted"],
			[409, "already_decided"],
		],
	);
	const { rows } = await db.query(
		"select status from proposal where id = any($1::uuid[])",
		[[lowest, middle, highest]],
	);
	assert.deepEqual(
		rows.map(({ status }) => status),
		["accepted", "accepted", "accepted"],
	);
});

test("Home shows the newest next step per person on a thread, and a partner's decision settles the older ones", async () => {
	const [samFirst, samSecond, lee] = [randomUUID(), randomUUID(), randomUUID()];
	const [first, second, otherThread] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	const step = (
		target: string,
		email: string,
		created: string,
		what: string,
	) => {
		const proposal = randomUUID();
		const about = target === deal ? "deal_id" : "party_id";
		return {
			proposal,
			sql: `insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, ${about}, what, owner_party_id, created_at)
				values ('${proposal}', 'next_step', '${email}', 'email', 'Please follow up.', 'old_system', '${target}', '${what}', '${partner}', '2026-02-${created}');`,
		};
	};
	const olderSam = step(samFirst, first, "01", "Call Sam about the tour");
	const newerSam = step(
		samFirst,
		second,
		"02",
		"Call Sam about the new tour date",
	);
	const olderNamesake = step(samSecond, first, "01", "Send Sam the floor plan");
	const newerNamesake = step(
		samSecond,
		second,
		"02",
		"Send Sam the revised plan",
	);
	const leeStep = step(lee, second, "02", "Ask Lee for the lease");
	const loi = step(deal, first, "01", "Send the LOI");
	const tour = step(deal, second, "02", "Book the tour");
	const laterSam = step(
		samFirst,
		otherThread,
		"03",
		"Confirm parking with Sam",
	);
	const all = [
		olderSam,
		newerSam,
		olderNamesake,
		newerNamesake,
		leeStep,
		loi,
		tour,
		laterSam,
	];
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values ('${samFirst}', 'person', 'Sam Sample'),
			('${samSecond}', 'person', 'Sam Sample'), ('${lee}', 'person', 'Lee Sample');
		insert into activity (id, kind, happened_at) values ('${first}', 'email', '2026-02-01'),
			('${second}', 'email', '2026-02-02'), ('${otherThread}', 'email', '2026-02-03');
		insert into email (activity_id, message_id, conversation_id, sender, subject, body) values
			('${first}', '<${first}@example.test>', 'Outlook-step-siblings', 'sam@example.test', 'Tour', 'Can we tour?'),
			('${second}', '<${second}@example.test>', 'Outlook-step-siblings', 'sam@example.test', 'Tour', 'New date?'),
			('${otherThread}', '<${otherThread}@example.test>', 'Outlook-step-other', 'sam@example.test', 'Parking', 'Parking?');
		insert into email_mailbox (activity_id, user_id)
			select id, '${partner}' from activity where id in ('${first}', '${second}', '${otherThread}');
		insert into activity_about (activity_id, deal_id) values ('${first}', '${deal}'), ('${second}', '${deal}');
		insert into activity_about (activity_id, party_id) values ('${first}', '${samFirst}'), ('${first}', '${samSecond}'),
			('${second}', '${samFirst}'), ('${second}', '${samSecond}'), ('${second}', '${lee}'), ('${otherThread}', '${samFirst}');
		${all.map(({ sql }) => sql).join("\n")}
		commit;`);
	const shown = async () =>
		(await inbox())
			.map(({ suggestions }) =>
				(Array.isArray(suggestions) ? suggestions.filter(isArguments) : [])
					.map(({ id }) => String(id))
					.filter((id) => all.some(({ proposal }) => proposal === id))
					.sort(),
			)
			.filter((ids) => ids.length > 0)
			.sort();
	const sorted = (...steps: typeof all) =>
		steps.map(({ proposal }) => proposal).sort();
	assert.deepEqual(
		await shown(),
		[sorted(newerSam, newerNamesake, leeStep, tour), sorted(laterSam)].sort(),
	);
	for (const [clicked, decision] of [
		[newerSam, { decision: "accept" }],
		[newerNamesake, { decision: "dismiss", reason: "Sam already has it." }],
	] as const) {
		const [status] = await save(
			{ user: "partner_a" },
			`proposals/${clicked.proposal}/decision`,
			{
				idempotency_key: randomUUID(),
				...decision,
			},
		);
		assert.equal(status, 200);
	}
	const { rows } = await db.query(
		`select id, status, dismiss_reason, decided_by_user_id from proposal where id = any($1::uuid[])`,
		[all.map(({ proposal }) => proposal)],
	);
	const settled = (
		{ proposal }: (typeof all)[number],
		status: string,
		reason: string | null,
		by: string | null,
	) => ({
		id: proposal,
		status,
		dismiss_reason: reason,
		decided_by_user_id: by,
	});
	const replaced = "Replaced by the accepted next step for this person";
	assert.deepEqual(
		rows.sort((a, b) => a.id.localeCompare(b.id)),
		[
			settled(olderSam, "dismissed", replaced, partner),
			settled(newerSam, "accepted", null, partner),
			settled(olderNamesake, "dismissed", "Sam already has it.", partner),
			settled(newerNamesake, "dismissed", "Sam already has it.", partner),
			settled(loi, "withdrawn", null, null),
			...[leeStep, tour, laterSam].map((pending) =>
				settled(pending, "pending", null, null),
			),
		].sort((a, b) => a.id.localeCompare(b.id)),
	);
	assert.deepEqual(
		await shown(),
		[sorted(leeStep, tour), sorted(laterSam)].sort(),
	);
	const linked = await linkedCard(`suggestion:${olderSam.proposal}`);
	assert.equal(linked.status, 200);
	assert.deepEqual(await linked.json(), {
		item_id: `suggestion:${olderSam.proposal}`,
		state: "replaced",
		reason: replaced,
	});
});

test("On a meeting or a call, accepting the newest next step for a person settles the older one", async () => {
	const sources = ["meeting", "call"].map((kind) => {
		const [activity, person] = [randomUUID(), randomUUID()];
		const step = (created: string, what: string) => ({
			id: randomUUID(),
			created,
			what,
		});
		return {
			kind,
			activity,
			person,
			older: step("2026-03-01", `Older ${kind} step`),
			newer: step("2026-03-02", `Newer ${kind} step`),
		};
	});
	await db.query(`begin; select set_config('engine.job', 'old_system', true), set_config('engine.user_id', '${partner}', true);
		${sources
			.map(
				({ kind, activity, person, older, newer }) => `
		insert into party (id, kind, name) values ('${person}', 'person', 'Example ${kind} guest');
		insert into activity (id, kind, happened_at) values ('${activity}', '${kind}', '2026-03-01');
		insert into activity_about (activity_id, party_id) values ('${activity}', '${person}');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, party_id, what, owner_party_id, created_at)
			values ${[older, newer].map((s) => `('${s.id}', 'next_step', '${activity}', '${kind}', 'Follow up.', 'old_system', '${person}', '${s.what}', '${partner}', '${s.created}')`).join(", ")};`,
			)
			.join("\n")}
		commit;`);
	const ours: string[] = sources.flatMap(({ older, newer }) => [
		older.id,
		newer.id,
	]);
	const shown = async () =>
		(await inbox())
			.flatMap(({ suggestions }) =>
				Array.isArray(suggestions) ? suggestions.filter(isArguments) : [],
			)
			.map(({ id }) => String(id))
			.filter((id) => ours.includes(id))
			.sort();
	assert.deepEqual(await shown(), sources.map(({ newer }) => newer.id).sort());
	for (const { newer } of sources) {
		const [status] = await save(
			{ user: "partner_a" },
			`proposals/${newer.id}/decision`,
			{ idempotency_key: randomUUID(), decision: "accept" },
		);
		assert.equal(status, 200);
	}
	const { rows } = await db.query(
		`select id, status, dismiss_reason from proposal where id = any($1::uuid[])`,
		[ours],
	);
	assert.deepEqual(
		rows.sort((a, b) => a.id.localeCompare(b.id)),
		sources
			.flatMap(({ older, newer }) => [
				{
					id: older.id,
					status: "dismissed",
					dismiss_reason: "Replaced by the accepted next step for this person",
				},
				{ id: newer.id, status: "accepted", dismiss_reason: null },
			])
			.sort((a, b) => a.id.localeCompare(b.id)),
	);
	assert.deepEqual(await shown(), []);
});

test("A copied email lead suggestion keeps its mailbox and intake reading on Home", async () => {
	const candidateId = id(40);
	const proposalId = id(41);
	await db.query(`begin;
		select set_config('engine.job', 'mail_capture', true), set_config('engine.user_id', '${other}', true);
		insert into candidate (id, source, source_key, source_row, name, qualification)
			values ('${candidateId}', 'outlook-intake', 'example-copy', '{"address":"copied@example.test","reading":{"applies_to":"existing_deal"}}',
				'Copied Example', 'Asked about the floor plan.');
		insert into proposal (id, kind, candidate_id, proposed_by_job, evidence)
			values ('${proposalId}', 'email_lead', '${candidateId}', 'mail_capture', 'Asked about the floor plan.');
		commit;`);
	assert.ok(!(await inbox()).some((card) => card.proposal_id === proposalId));
	assert.partialDeepStrictEqual(
		(await inbox("partner_b")).find((card) => card.proposal_id === proposalId),
		{ suggestions: [{ id: proposalId, candidate_id: candidateId }] },
	);
	const detail = await request(
		{ user: "partner_b" },
		`proposals/${proposalId}`,
		{
			method: "GET",
		},
	);
	assert.equal(detail.status, 200);
	assert.partialDeepStrictEqual(await detail.json(), {
		applies_to: "existing_deal",
		evidence_quote: null,
		source_activity: { happened_at: null },
	});
});

test("Home shows one pending call log with the proposal to decide", async (t) => {
	reviewDay(t);
	const user = { user: "partner_b" };
	const reviewer = other;
	const callId = id(8);
	await db.query(`begin; select set_config('engine.job', 'old_system', true);

		select set_config('engine.job', '', true), set_config('engine.user_id', '${reviewer}', true);
		insert into activity (id, kind, happened_at) values ('${callId}', 'call', '2026-01-06T12:00Z');
		insert into activity_about (activity_id, deal_id) values ('${callId}', '${deal}');
		commit;`);
	const [stored, proposal] = await save(
		{ job: "mail_capture", for_user: user.user },
		"proposals",
		{
			idempotency_key: randomUUID(),
			kind: "log_call",
			activity_id: callId,
			deal_id: deal,
			what: "Agreed to review the example plan.",
			evidence: "Let's review the example plan.",
		},
	);
	assert.equal(stored, 201);
	const cards = await inbox(user.user);
	assert.partialDeepStrictEqual(cards, [
		{
			item_id: `suggestion:${proposal.proposal_id}`,
			title: "Call note — Example Dental",
			why: "Let's review the example plan. Call on Tuesday. Proposed: Agreed to review the example plan.",
			primary_action: "Review suggestions",
			proposal_id: proposal.proposal_id,
			suggestions: [
				{ id: proposal.proposal_id, kind: "log_call", deal_id: deal },
			],
		},
	]);
	const [dismissed] = await save(
		user,
		`proposals/${cards[0]?.proposal_id}/decision`,
		{
			idempotency_key: randomUUID(),
			decision: "dismiss",
		},
	);
	assert.equal(dismissed, 200);
});

test("Home uses the copied call log's reviewer when the call has no partner stamp", async () => {
	const copied = id(42);
	const unassigned = id(43);
	const copiedForOther = id(44);
	const newLog = id(45);
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true), set_config('engine.user_id', '${partner}', true);
		insert into proposal (id, kind, activity_id, activity_kind, proposed_by_job, deal_id, what, evidence)
			values ('${copied}', 'log_call', '${unstampedCall}', 'call', 'old_system', '${deal}', 'Review the plan.', 'Review the plan.');
		select set_config('engine.user_id', '', true);
		insert into proposal (id, kind, activity_id, activity_kind, proposed_by_job, deal_id, what, evidence)
			values ('${unassigned}', 'log_call', '${unstampedCall}', 'call', 'old_system', '${deal}', 'Review the lease.', 'Review the lease.');
		select set_config('engine.user_id', '${other}', true);
		insert into proposal (id, kind, activity_id, activity_kind, proposed_by_job, deal_id, what, evidence)
			values ('${copiedForOther}', 'log_call', '${call}', 'call', 'old_system', '${deal}', 'Review the timing.', 'Review the timing.');
		select set_config('engine.job', 'mail_capture', true);
		insert into proposal (id, kind, activity_id, activity_kind, proposed_by_job, deal_id, what, evidence)
			values ('${newLog}', 'log_call', '${unstampedCall}', 'call', 'mail_capture', '${deal}', 'Review the budget.', 'Review the budget.');
		commit;`);
	try {
		const calls = (
			cards: Awaited<ReturnType<typeof inbox>>,
			callId = unstampedCall,
		) => cards.filter((card) => card.open_url === `/calls?session=${callId}`);
		const [ownCards, otherCards] = await Promise.all([
			inbox("partner_a"),
			inbox("partner_b"),
		]);
		assert.deepEqual(
			new Set(calls(ownCards).flatMap((card) => card.merged_source_ids)),
			new Set([copied, unassigned, newLog, id(37)]),
		);
		assert.deepEqual(
			calls(otherCards),
			[],
			"A new suggestion needs its call's partner stamp",
		);
		assert.deepEqual(
			calls(otherCards, call),
			[],
			"A copied proposal cannot override its call's partner stamp",
		);
		for (const [user, proposal, status] of [
			["partner_a", copied, 200],
			["partner_b", copied, 404],
			["partner_a", unassigned, 200],
			["partner_b", newLog, 404],
			["partner_b", copiedForOther, 404],
		] as const) {
			const detail = await request({ user }, `proposals/${proposal}`, {
				method: "GET",
			});
			assert.equal(detail.status, status);
		}
		const [status] = await save(
			{ user: "partner_a" },
			`proposals/${copied}/decision`,
			{
				idempotency_key: randomUUID(),
				decision: "dismiss",
			},
		);
		assert.equal(status, 200);
		assert.ok(
			calls(await inbox("partner_a")).every(
				({ merged_source_ids }) =>
					!Array.isArray(merged_source_ids) ||
					!merged_source_ids.includes(copied),
			),
		);
	} finally {
		await db.query(`begin; select set_config('engine.job', 'old_system', true);
			delete from proposal where id in ('${copied}', '${unassigned}', '${copiedForOther}', '${newLog}'); commit;`);
	}
});

test("Home uses recorded sender names and matches an unambiguous address", async (t) => {
	reviewDay(t);
	const filing = (await inbox("partner_b")).find(
		(card) => card.proposal_id === otherFiling,
	);
	assert.partialDeepStrictEqual(filing, {
		title: "File Pat Example's email — Floor plan",
		why: "Pat Example asked for tour times at Cedar Suite. Email on Friday. Please file this. Suggested deal is Example Second Orthodontics.",
		primary_action: "Choose deal",
	});
});

test("Home proposal routing uses a partner's first name when it matches their saved name", async () => {
	await db.query(`begin;
		set local engine.job = 'old_system';
		update app_user set slug = 'dell' where id = '${other}';
		commit;`);
	const filing = async () =>
		(await inbox("dell")).find((card) => card.proposal_id === otherFiling);
	assert.equal((await filing())?.ball_display_name, "Other Partner");
	await db.query(`begin;
		set local engine.job = 'old_system';
		update party set name = 'Dell Example' where id = '${other}';
		commit;`);
	assert.equal((await filing())?.ball_display_name, "Dell");
});

test("email filing titles use the verified partner sender's first name", async () => {
	await db.query(`begin;
		set local engine.job = 'old_system';
		update app_user set slug = 'joe' where id = '${partner}';
		update app_user set slug = 'dell' where id = '${other}';
		update party set name = 'Dell Example' where id = '${other}';
		insert into party_email (party_id, address, label) values
			('${partner}', 'joe@example.test', 'work'),
			('${other}', 'dell@example.test', 'work');
		commit;`);
	for (const [sender, name, title] of [
		["joe@example.test", "Joe Example", "File Joe's email"],
		["dell@example.test", null, "File Dell's email"],
		["joe@example.test", "Example Alias", "File Example Alias's email"],
		["pat@example.test", "Joe Example", "File Joe Example's email"],
		["shared@example.test", "Dell Example", "File Dell Example's email"],
	]) {
		await db.query("begin; set local engine.job = 'old_system';");
		await db.query(
			"update email set sender = $1, sender_name = $2 where activity_id = $3",
			[sender, name, id(11)],
		);
		await db.query("commit");
		const { email_sender } = await nextPartnerRead(readerUrl, "dell", (tx) =>
			tx
				.selectFrom("email as e")
				.select(senderLabel("e").as("email_sender"))
				.where("e.activity_id", "=", id(11))
				.executeTakeFirstOrThrow(),
		);
		assert.equal(
			emailSuggestionTitle({
				kind: "file_to_deal",
				email_sender,
				email_action_title: null,
				context_label: null,
				decision_label: null,
			}),
			title,
		);
	}
});

test("Home reads the action title and summary from the exact leading message", async (t) => {
	reviewDay(t);
	const leading = id(11);
	await db.query(`insert into email_summary
		(activity_id, source_activity_id, source_hash, generator_version, status, text, provenance, recorded_at)
		values ('${leading}', '${leading}', 'sha256:' || repeat('c', 64), 'doc-link.email-summary.v1', 'available',
			'Pat asked for a Friday tour.', '{"action_title":"Confirm the Friday tour with Pat"}', '2026-01-07'),
		('${id(14)}', '${id(14)}', 'sha256:' || repeat('d', 64), 'doc-link.email-summary.v1', 'available',
			'The tour moved to Monday.', '{"action_title":"Confirm the Monday tour"}', '2026-01-08')`);
	try {
		assert.partialDeepStrictEqual(
			(await dashboard()).reminders.find(
				(card) => card.reply_draft_id === id(21),
			),
			{
				title: "Confirm the Friday tour with Pat",
				why: "Pat asked for a Friday tour. Email from Pat Example on Friday. 4 decisions to review.",
				primary_action: "Review reply",
			},
		);
		assert.partialDeepStrictEqual(
			(await inbox("partner_b")).find(
				(card) => card.proposal_id === otherFiling,
			),
			{
				title: "Confirm the Friday tour with Pat",
				why: "Pat asked for a Friday tour. Email from Pat Example on Friday. Please file this. Suggested deal is Example Second Orthodontics.",
				primary_action: "Choose deal",
			},
		);
	} finally {
		await db.query(
			"delete from email_summary where generator_version = 'doc-link.email-summary.v1'",
		);
	}
});

test("Home uses the shortest saved request before signatures and quoted headers", async (t) => {
	reviewDay(t);
	const draft = (await inbox("partner_b")).find(
		(card) => card.reply_draft_id === id(22),
	);
	assert.partialDeepStrictEqual(draft, {
		title: "Reply to Known Contact",
		why: "Please send the plan. Email from Known Contact on Saturday.",
		primary_action: "Review reply",
	});
});

test("Home omits callback numbers from titles built from saved proposal evidence", async () => {
	const card = (await inbox("partner_b")).find(
		(card) => card.proposal_id === filingWithPhone,
	);
	assert.equal(card?.title, "File Pat Example's email — Floor plan");
});

test("Home uses a unique relationship role on review captions and keeps the original sender in evidence", async (t) => {
	reviewDay(t);
	await db.query(`begin; set local engine.job = 'old_system';
		insert into role (slug, label) values ('vendor', 'Vendor');
		insert into party_role (party_id, role) values ('${knownContact}', 'vendor');
		insert into next_step (party_id, owner_party_id, what) values
			('${knownContact}', '${partner}', 'Check availability'),
			('${knownContact}', '${other}', 'Confirm the timeline');
		commit;`);
	const { inbox: cards } = await dashboard("partner_a", "home-inbox.v6");
	assert.equal(
		cards?.find((c) => c.proposal_id === id(34))?.why,
		"Send a budget. Call with Vendor on Friday. 2 decisions to review.",
	);
	assert.equal(
		cards?.find((c) => c.proposal_id === id(32))?.why,
		"Floor plan. Email from Vendor on Saturday. Proposed follow-up: Check the drawing.",
	);
	const { inbox: drafts } = await dashboard("partner_b", "home-inbox.v6");
	assert.equal(
		drafts?.find((c) => c.reply_draft_id === id(22))?.why,
		"Please send the plan. Email from Vendor on Saturday.",
	);
	const opened = await request({ user: "partner_a" }, `proposals/${id(32)}`, {
		method: "GET",
	});
	assert.partialDeepStrictEqual(await opened.json(), {
		source_activity: { sender_name: "Known Contact", body: quotedRequest },
	});
});

test("a suggestion shortens a reply subject but opens the original message", async (t) => {
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2026-01-04T06:00Z"),
	});
	const subject = "Re: Fwd: LOI timing";
	await db.query(`begin; set local engine.job = 'old_system';
		update email set subject = '${subject}' where activity_id = '${id(12)}'; commit;`);
	const step = (await inbox()).find((card) => card.proposal_id === id(32));
	assert.equal(
		step?.why,
		"LOI timing. Email from Known Contact yesterday. Proposed follow-up: Check the drawing.",
	);
	const opened = await request({ user: "partner_a" }, `proposals/${id(32)}`, {
		method: "GET",
	});
	assert.partialDeepStrictEqual(await opened.json(), {
		source_activity: {
			subject,
			body: quotedRequest,
			sender_name: "Known Contact",
			happened_at: "2026-01-04T00:00:00.000Z",
		},
	});
});

test("Home supplies the exact sender and subject for unfiled deal choices", async () => {
	const { inbox: cards } = await dashboard("partner_b", "home-inbox.v6");
	assert.ok(cards);
	const unfiled = cards.find((card) => card.proposal_id === filingWithPhone);
	assert.partialDeepStrictEqual(unfiled?.source_activity, {
		kind: "email",
		id: id(13),
		sender: "pat@example.test",
		sender_name: "Pat Example",
		subject: "Floor plan",
	});
	const filed = cards.find((card) => card.proposal_id === otherFiling);
	assert.deepEqual(filed?.source_activity, {
		kind: "email",
		id: id(11),
		happened_at: "2026-01-03T00:00:00.000Z",
	});
});

test("Home keeps a confirmed tour date from the saved excerpt without a summary", async (t) => {
	reviewDay(t);
	const card = (await inbox("evidence-reviewer")).find(
		(card) => card.reply_draft_id === tourReply,
	);
	assert.partialDeepStrictEqual(card, {
		title: "Reply to Known Contact",
		why: "November 8 works for the tour. Email from Known Contact on Saturday.",
	});
});

test("Home explains a proposed follow-up when the email summary is unavailable", async (t) => {
	reviewDay(t);
	const step = (await inbox()).find((card) => card.proposal_id === id(32));
	assert.partialDeepStrictEqual(step, {
		title: "Follow-up — Example Dental",
		why: "Floor plan. Email from Known Contact on Saturday. Proposed follow-up: Check the drawing.",
		primary_action: "Review follow-up",
	});
});

test("a proposed follow-up keeps copied sender wording in the evidence", async (t) => {
	reviewDay(t);
	const proposal = id(32);
	async function setWording(what: string) {
		await db.query(
			`begin; select set_config('engine.job', 'old_system', true);`,
		);
		await db.query("update proposal set what = $1 where id = $2", [
			what,
			proposal,
		]);
		await db.query("commit");
	}
	try {
		for (const wording of ["Morgan Example", "Email from Morgan Example"]) {
			await setWording(wording);
			const step = (await inbox()).find(
				(card) => card.proposal_id === proposal,
			);
			assert.partialDeepStrictEqual(step, {
				title: "Follow-up — Example Dental",
				why: `Floor plan. Email from Known Contact on Saturday. Proposed follow-up: ${wording}.`,
			});
		}
	} finally {
		await setWording("Check the drawing");
	}
});

test("Home names the proposed phase, lead and lead stage for email decisions", async (t) => {
	reviewDay(t);
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true), set_config('engine.user_id', '${other}', true);
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, to_phase)
			values ('${id(63)}', 'phase_move', '${id(13)}', 'email', 'The LOI arrived in site_selection.', 'old_system', '${deal}', 'negotiation');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, party_id, to_stage, how_found, from_stage, strength)
			values ('${id(64)}', 'new_lead', '${id(16)}', 'email', 'Asked about representation.', 'old_system', '${knownContact}', 'new', 'inbound', null, null),
				('${id(65)}', 'lead_stage_move', '${id(15)}', 'email', 'Confirmed their plans.', 'old_system', '${partner}', 'qualified', null, 'new', 'weak');
		commit;`);
	try {
		const cards = await inbox("partner_b");
		assert.partialDeepStrictEqual(
			cards.find((card) => card.proposal_id === id(63)),
			{
				title: "Move Example Dental to Negotiating",
				why: "The LOI arrived in site selection. Email from Pat Example on Sunday. Proposed phase is Negotiating. 2 decisions to review.",
				primary_action: "Review phase change",
			},
		);
		assert.partialDeepStrictEqual(
			cards.find((card) => card.proposal_id === id(64)),
			{
				title: "Add lead — Known Contact",
				primary_action: "Review lead",
			},
		);
		assert.partialDeepStrictEqual(
			cards.find((card) => card.proposal_id === id(65)),
			{
				title: "Move Example Partner to Qualified",
				why: "Confirmed their plans. Email from Pat Example on Tuesday. Proposed lead stage is Qualified.",
				primary_action: "Review lead stage",
			},
		);
	} finally {
		await db.query(`begin;
			select set_config('engine.job', 'old_system', true);
			delete from proposal where id in ('${id(63)}', '${id(64)}', '${id(65)}'); commit;`);
	}
});

test("Home opens each visible suggestion with its original evidence and proposed fields", async () => {
	const read = (n: number, user = "partner_a") =>
		request({ user }, `proposals/${id(n)}`, { method: "GET" });
	const email = await read(30);
	assert.equal(email.status, 200);
	assert.partialDeepStrictEqual(await email.json(), {
		proposal_id: id(30),
		kind: "next_step",
		what: "Send the plan",
		deal_id: deal,
		target_name: "Example Dental",
		owner_party_id: partner,
		evidence: "Please send the plan.",
		source_activity: {
			id: id(10),
			kind: "email",
			subject: "Earlier floor plan",
			sender: "pat@example.test",
			sender_name: "Sam Example",
			body: "Please send the plan.",
		},
	});
	const citedCall = await read(33);
	assert.equal(citedCall.status, 200);
	assert.partialDeepStrictEqual(await citedCall.json(), {
		kind: "next_step",
		what: "Check the lease",
		evidence: "Ask about the lease.",
		source_activity: {
			id: call,
			kind: "call",
			happened_at: "2026-01-03T02:00:00.000Z",
		},
	});
	assert.equal((await read(38)).status, 200);
	assert.equal((await read(38, "partner_b")).status, 404);
	assert.equal((await read(30, "partner_b")).status, 404);
	assert.equal((await read(33, "partner_b")).status, 404);
	assert.equal((await read(35)).status, 404);
	assert.equal((await read(41)).status, 404);
});

test("a review card and a reply draft name the one contact who owns a nameless sender's address", async () => {
	const noMailbox = id(120);
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into activity (id, kind, happened_at) values ('${noMailbox}', 'email', '2026-01-09');
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${noMailbox}', '<no-mailbox@example.test>', 'pat@example.test', 'Floor plan', 'Please send the plan.');
		insert into activity_about (activity_id, deal_id) values ('${noMailbox}', '${deal}');
		select set_config('engine.user_id', '${partner}', true);
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what, owner_party_id)
			values ('${id(121)}', 'next_step', '${noMailbox}', 'email', 'Please send the plan.', 'old_system', '${deal}', 'Send the plan', '${partner}');
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
			values ('${id(122)}', '${noMailbox}', '${partner}', 'old_system', 'Re: Floor plan', 'Here it is.', 'Please send the plan.');
		commit;`);
	const source = async (path: string, user: string) => {
		const response = await request({ user }, path, { method: "GET" });
		assert.equal(response.status, 200);
		const detail: unknown = await response.json();
		assert.ok(isArguments(detail));
		return detail.source_activity;
	};
	const pat = { sender: "pat@example.test", sender_name: "Known Contact" };
	try {
		const reads: [string, string][] = [
			[`proposals/${id(32)}`, "partner_a"],
			[`reply-drafts/${id(22)}`, "partner_b"],
			[`proposals/${id(121)}`, "partner_a"],
			[`reply-drafts/${id(122)}`, "partner_a"],
		];
		for (const [path, user] of reads) {
			assert.partialDeepStrictEqual(await source(path, user), pat, path);
		}
		assert.partialDeepStrictEqual(
			await source(`reply-drafts/${id(26)}`, "partner_a"),
			{ sender: "shared@example.test", sender_name: null },
		);
	} finally {
		await db.query(`begin;
			select set_config('engine.job', 'old_system', true);
			delete from reply_draft where id = '${id(122)}';
			delete from proposal where id = '${id(121)}'; commit;`);
	}
});

test("draft and proposal details return only the viewer's distinct messages in the exact Outlook thread", async () => {
	const get = async (path: string, user = "partner_a") => {
		const response = await request({ user }, path, { method: "GET" });
		assert.equal(response.status, 200);
		const detail: unknown = await response.json();
		assert.ok(isArguments(detail));
		return detail.thread;
	};
	const thread = [
		{
			activity_id: id(10),
			sender_name: "Sam Example",
			happened_at: "2026-01-02T00:00:00.000Z",
			body: "Please send the plan.",
			folded: null,
		},
		{
			activity_id: id(11),
			sender_name: "Pat Example",
			happened_at: "2026-01-03T00:00:00.000Z",
			body: "Please send the plan.",
			folded: null,
		},
	];
	assert.deepEqual(await get(`proposals/${id(30)}`), thread);
	assert.deepEqual(await get(`reply-drafts/${id(21)}`), thread);
	assert.deepEqual(await get(`proposals/${otherFiling}`, "partner_b"), [
		thread[1],
		{
			activity_id: id(14),
			sender_name: "Pat Example",
			happened_at: "2026-01-06T00:00:00.000Z",
			body: "Please send the plan.",
			folded: null,
		},
	]);
	assert.deepEqual(await get(`proposals/${id(32)}`), [
		{
			activity_id: id(12),
			sender_name: "Known Contact",
			happened_at: "2026-01-04T00:00:00.000Z",
			body: quotedRequest,
			folded: null,
		},
	]);
});

test("dashboard hides proposals and drafts when their source is in another mailbox", async () => {
	const user = { user: "private-source-reviewer" };
	const reviewer = id(72);
	const proposal = id(73);
	const draft = id(74);
	const privateMail = id(82);
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values ('${reviewer}', 'person', 'Example Private Source Reviewer');
		insert into app_user (id, slug) values ('${reviewer}', '${user.user}');
		insert into activity (id, kind, happened_at) values ('${privateMail}', 'email', '2026-01-09');
		insert into email (activity_id, message_id, sender, subject, body)
		values ('${privateMail}', 'private-example@example.test', 'pat@example.test', 'Private example', 'Please send the plan.');
		insert into activity_about (activity_id, deal_id) values ('${privateMail}', '${deal}');
		insert into email_mailbox (activity_id, user_id) values ('${privateMail}', '${partner}');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what, owner_party_id)
			values ('${proposal}', 'next_step', '${privateMail}', 'email', 'Please send the plan.', 'old_system',
				'${deal}', 'Send the plan', '${reviewer}');
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
			values ('${draft}', '${id(12)}', '${reviewer}', 'old_system', 'Floor plan', 'Here it is.', 'Please send the plan.');
		commit;`);
	for (const path of [`proposals/${proposal}`, `reply-drafts/${draft}`]) {
		assert.equal((await request(user, path, { method: "GET" })).status, 404);
	}
	assert.deepEqual(await dashboard(user.user), { reminders: [], waiting: [] });
});

test("Home email reviews return each message with its visible and folded text", async () => {
	const reviewer = other;
	const user = { user: "partner_b" };
	const [ask, answer, confirm, later] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	const followUp = randomUUID();
	const chooseDeal = randomUUID();
	const draft = randomUUID();
	const requestText = "Could you send the suite 200 plan?";
	const answerText = "Here is the plan.";
	const confirmText = "Tuesday at 10 works.";
	const foldedHistory = "> The previous walkthrough was in March.";
	const signature =
		"Maya Example | leasing director | Direct: 555-010-2000 | License 12345";
	const messages = [
		{
			id: ask,
			address: "maya@example.test",
			sender: "Maya Example",
			body: `${requestText}\r\n\r\n${signature}`,
			kept: requestText,
			folded: signature,
		},
		{
			id: answer,
			address: "partner@example.test",
			sender: "Example Thread Partner",
			body: `${answerText}\r\n\r\n*From:* Maya Example <maya@example.test>\r\n\r\n*Sent:* Monday, January 5, 2026 9:00 AM\r\n*To:* Example Thread Partner\r\n*Subject:* Suite 200\r\n\r\n> ${requestText}\r\n${foldedHistory}`,
			kept: answerText,
			folded: foldedHistory,
		},
		{
			id: confirm,
			address: "maya@example.test",
			sender: "Maya Example",
			body: `${confirmText}\r\n${signature}\r\n> ${answerText}\r\n> ${requestText}`,
			kept: confirmText,
			folded: signature,
		},
		{
			id: later,
			address: "maya@example.test",
			sender: "Maya Example",
			body: `Bring the keys.\n${signature}`,
			kept: "Bring the keys.",
			folded: signature,
		},
	];
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
`);
	for (const [index, message] of messages.entries()) {
		await db.query(
			"insert into activity (id, kind, happened_at) values ($1, 'email', '2026-01-05'::date + $2::int)",
			[message.id, index],
		);
		await db.query(
			`insert into email (activity_id, message_id, conversation_id, sender, sender_name, subject, body, authored, history)
			values ($1::uuid, $1::uuid::text || '@example.test', 'Clean thread', $2, $3, 'Suite 200', $4, $5, $6)`,
			[
				message.id,
				message.address,
				message.sender,
				message.body,
				message.kept,
				message.folded,
			],
		);
		await db.query(
			"insert into email_mailbox (activity_id, user_id) values ($1, $2)",
			[message.id, reviewer],
		);
		await db.query(
			"insert into activity_about (activity_id, party_id) values ($1, $2)",
			[message.id, reviewer],
		);
	}
	await db.query(
		`insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what, owner_party_id)
		values ($1, 'next_step', $3, 'email', 'Tuesday at 10 works.', 'old_system', $4, 'Book the tour', $5),
			($2, 'file_to_deal', $3, 'email', 'Tuesday at 10 works.', 'old_system', $4, null, null)`,
		[followUp, chooseDeal, confirm, deal, reviewer],
	);
	await db.query(
		`insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
		values ($1, $2, $3, 'old_system', 'Re: Suite 200', 'See you Tuesday.', 'Tuesday at 10 works.')`,
		[draft, confirm, reviewer],
	);
	await db.query("commit");
	for (const path of [
		`proposals/${followUp}`,
		`proposals/${chooseDeal}`,
		`reply-drafts/${draft}`,
	]) {
		const response = await request(user, path, { method: "GET" });
		assert.equal(response.status, 200, path);
		const detail: unknown = await response.json();
		assert.ok(isArguments(detail) && Array.isArray(detail.thread), path);
		assert.deepEqual(
			detail.thread
				.filter(isArguments)
				.map(({ activity_id, body, folded }) => ({
					activity_id,
					body,
					folded,
				})),
			messages.map(({ id, kept, folded }) => ({
				activity_id: id,
				body: kept,
				folded,
			})),
			path,
		);
	}
});

test("Mail priorities ranks inbound work once per Outlook conversation and opens the same Home card", async () => {
	const user = { user: "partner_a" };
	const url = "home/mail-priorities";
	const get = (viewer = user) => request(viewer, url, { method: "GET" });

	const response = await get();
	assert.equal(response.status, 200);
	const page: unknown = await response.json();
	assert.ok(isArguments(page) && Array.isArray(page.items));
	const priorities = page.items.filter(isArguments);
	const thread = priorities.filter((row) => row.conversation_id === "Thread");
	const cards = await inbox();
	const matchingCard = cards.find(
		(card) => card.item_id === `reply_draft:${id(21)}`,
	);
	assert.ok(matchingCard);
	assert.equal(matchingCard.due_on, "2026-01-09");
	assert.equal(thread.length, 1);
	assert.partialDeepStrictEqual(thread, [
		{
			item_id: matchingCard.item_id,
			base_version: matchingCard.base_version,
			title: "Pat Example · Floor plan",
			sender: "Pat Example",
			subject: "Floor plan",
			kind: "reply_draft",
			suggestion: "Review reply draft",
			proposal_id: null,
			reply_draft_id: id(21),
			due_on: "2026-01-09",
			source_activity: {
				kind: "email",
				id: id(11),
				happened_at: "2026-01-03T00:00:00.000Z",
			},
		},
	]);
	assert.equal(priorities[0]?.item_id, matchingCard.item_id);
	assert.equal(
		priorities.find((row) => row.proposal_id === id(32))?.title,
		"Known Contact · Floor plan",
	);
	const otherPage: unknown = await (await get({ user: "partner_b" })).json();
	assert.ok(isArguments(otherPage) && Array.isArray(otherPage.items));
	assert.partialDeepStrictEqual(
		otherPage.items
			.filter(isArguments)
			.filter((row) => row.conversation_id === "Thread"),
		[
			{
				item_id: `suggestion:${otherFiling}`,
				proposal_id: otherFiling,
				ball_user_id: other,
				routing_revision: "0",
			},
		],
	);
});

test("Home falls back to suggestions and keeps delivery feedback on their card", async (t) => {
	reviewDay(t);
	const user = { user: "partner_b" };
	const reviewer = other;
	const draft = id(58);
	const declinedDraft = id(59);
	const standalone = id(81);
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);

		select set_config('engine.user_id', '${reviewer}', true);
		insert into activity (id, kind, happened_at) values ('${standalone}', 'email', '2026-01-05');
		insert into email (activity_id, message_id, sender, sender_name, subject, body)
		values ('${standalone}', 'fall-back-unkeyed@example.test', 'pat@example.test', 'Pat Example', 'Floor plan', 'Please send the plan.');
		insert into activity_about (activity_id, party_id) values ('${standalone}', '${knownContact}');
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
			values ('${draft}', '${id(11)}', '${reviewer}', 'old_system', 'Floor plan', 'Here it is.', 'Please send the plan.'),
				('${declinedDraft}', '${standalone}', '${reviewer}', 'old_system', 'Floor plan', 'Here it is.', 'Reply suggested.');
		insert into email_mailbox (activity_id, user_id) values ('${id(10)}', '${reviewer}');
		insert into party_email (party_id, address, label) values ('${reviewer}', 'fall-back@example.test', 'work');
		insert into email_recipient (activity_id, position, address, kind)
		values ('${id(11)}', 0, 'fall-back@example.test', 'to');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, created_at, deal_id, what, owner_party_id, due_on)
			values ('${id(60)}', 'next_step', '${id(10)}', 'email', 'Please send the plan.', 'old_system', '2026-01-07',
				'${deal}', '**Send the plan** (loop #7)', '${reviewer}', '2026-01-09');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, created_at)
			values ('${id(61)}', 'possible_new_deal', '${id(11)}', 'email', 'Review the suite.', 'old_system', '2026-01-06'),
				('${id(62)}', 'possible_new_deal', '${standalone}', 'email', 'Review the other suite.', 'old_system', '2026-01-06');
		commit;`);
	const cards = () => inbox(user.user);
	const activeCard = async (emailIds: string[]) => {
		const active = (await cards()).filter(
			(card) =>
				card.source_state !== "done" &&
				isArguments(card.source_activity) &&
				typeof card.source_activity.id === "string" &&
				emailIds.includes(card.source_activity.id),
		);
		assert.equal(active.length, 1, "The conversation has one active card");
		return active[0];
	};
	const thread = () => activeCard([10, 11, 14].map(id));
	const unkeyed = () => activeCard([standalone]);
	const dashboardBefore = await dashboard(user.user);
	const beforeCard = dashboardBefore.reminders.find(
		(card) => card.item_id === `reply_draft:${draft}`,
	);
	assert.ok(typeof beforeCard?.card_id === "string");
	assert.partialDeepStrictEqual(await unkeyed(), {
		item_id: `reply_draft:${declinedDraft}`,
		why: "Email from Pat Example on Sunday. Review the drafted reply.",
		suggestions: [{ id: id(62) }],
	});
	assert.partialDeepStrictEqual(await thread(), {
		item_id: `reply_draft:${draft}`,
		title: "Reply to Pat Example about Example Dental",
		why: "Pat Example asked for tour times at Cedar Suite. Email on Friday.",
		primary_action: "Review reply",
		due_on: "2026-01-09",
		suggestions: [{ id: id(60) }, { id: otherFiling }],
	});
	const [declined] = await save(
		user,
		`reply-drafts/${declinedDraft}/dismissal`,
		{
			idempotency_key: randomUUID(),
			reason: "The example reply is no longer needed.",
			version: 1,
		},
	);
	assert.equal(declined, 200);
	assert.partialDeepStrictEqual(await unkeyed(), {
		item_id: `suggestion:${id(62)}`,
		kind_label: "Suggestion",
		title: "File Pat Example's email — Floor plan",
		primary_action: "Choose deal",
	});
	const setDraft = (job: string, change: string) =>
		db.query(`begin;
		select set_config('engine.job', '${job}', true), set_config('engine.user_id', '${reviewer}', true);
		update reply_draft set ${change} where id = '${draft}'; commit;`);
	const approve =
		"status = 'approved', failure_reason = null, to_address = 'pat@example.test', cc_address = 'copy@example.test'";
	await setDraft("", approve);
	const dashboardAfter = await dashboard(user.user);
	const afterCard = dashboardAfter.reminders.find(
		(card) => card.item_id === `suggestion:${id(60)}`,
	);
	assert.equal(afterCard?.card_id, beforeCard.card_id);
	assert.partialDeepStrictEqual(await thread(), {
		item_id: `suggestion:${id(60)}`,
		title: "Follow-up — Example Dental",
		why: "Sam Example requested the floor plan before the tour. Email on Jan 1. Proposed follow-up: Send the plan. 2 decisions to review.",
		primary_action: "Review follow-up",
		due_on: "2026-01-09",
		source_activity: {
			kind: "email",
			id: id(10),
			happened_at: "2026-01-02T00:00:00.000Z",
		},
		fallback_reply_draft: {
			id: draft,
			version: "2",
			status: "approved",
			failure_reason: null,
		},
		suggestions: [{ id: id(60) }, { id: otherFiling }],
	});
	await setDraft(
		"old_system",
		"status = 'failed', failure_reason = 'aborted_before_dispatch'",
	);
	assert.partialDeepStrictEqual(await thread(), {
		item_id: `suggestion:${id(60)}`,
		fallback_reply_draft: {
			id: draft,
			version: "2",
			status: "failed",
			failure_reason: "aborted_before_dispatch",
		},
	});
	await setDraft("", approve);
	await setDraft(
		"old_system",
		"status = 'sent', sent_at = now(), sent_item_id = 'example-draft-sent'",
	);
	const suggestion = await thread();
	assert.partialDeepStrictEqual(suggestion, {
		item_id: `suggestion:${id(60)}`,
		fallback_reply_draft: { id: draft, send_outcome: { outcome: "pending" } },
	});
	assert.ok(
		!(await cards()).some((card) => card.item_id === `reply_draft:${draft}`),
	);

	const [dismissed] = await save(user, `proposals/${id(60)}/decision`, {
		idempotency_key: randomUUID(),
		decision: "dismiss",
	});
	assert.equal(dismissed, 200);
	const filing = (await dashboard(user.user)).reminders.find(
		(card) => card.card_id === beforeCard.card_id,
	);
	// The possible new deal on this email is already filed, so the other deal's filing leads alone.
	assert.partialDeepStrictEqual(filing, {
		title: "File Pat Example's email — Floor plan",
		why: "Pat Example asked for tour times at Cedar Suite. Email on Friday. Please file this. Suggested deal is Example Second Orthodontics.",
		primary_action: "Choose deal",
	});
});

test("Mail priorities keeps two emails without conversation IDs in separate groups", async () => {
	const user = { user: "partner_b" };
	const reviewer = other;
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);


		select set_config('engine.user_id', '${reviewer}', true);
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job)
			values ('${id(54)}', 'possible_new_deal', '${id(12)}', 'email', 'Review the first suite.', 'old_system'),
				('${id(55)}', 'possible_new_deal', '${id(15)}', 'email', 'Review the other suite.', 'old_system');
		commit;`);
	const response = await request(
		user,
		"home/mail-priorities",
		{ method: "GET" },
		{},
	);
	assert.equal(response.status, 200);
	assert.partialDeepStrictEqual(await response.json(), {
		items: [
			{ conversation_id: null, source_activity: { id: id(12) } },
			{ conversation_id: null, source_activity: { id: id(15) } },
		],
	});
});

test("Mail priorities caps inbound groups at 25 and skips snoozed cards and partner-sent mail", async () => {
	const user = { user: "partner_b" };
	const reviewer = other;
	await db.query(`begin;
		${clearFixtures};
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values ('${reviewer}', 'person', 'Example Priority Reviewer'),
			('${knownContact}', 'person', 'Example Priority Sender');
		insert into app_user (id, slug, is_account_partner) values ('${reviewer}', 'partner_b', true);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Priorities Deal', '${reviewer}');

		insert into party_email (party_id, address, label) values ('${reviewer}', 'reviewer@example.test', 'work');
		select set_config('engine.user_id', '${reviewer}', true);
		insert into activity (id, kind, happened_at)
			select md5('priority-email' || n)::uuid, 'email', '2026-03-01'::date + n
			from generate_series(0, 26) n;
		insert into email (activity_id, message_id, conversation_id, sender, subject, body)
			select md5('priority-email' || n)::uuid, '<priority-' || n || '@example.test>', 'Group ' || n,
				case when n = 0 then 'reviewer@example.test' else 'pat@example.test' end,
				'Example plan', 'Please check the plan.'
			from generate_series(0, 26) n;
		insert into activity_about (activity_id, party_id)
			select md5('priority-email' || n)::uuid, '${knownContact}' from generate_series(0, 26) n;
		insert into proposal (kind, activity_id, activity_kind, evidence, proposed_by_job)
			select 'possible_new_deal', md5('priority-email' || n)::uuid, 'email', 'Please check the plan.', 'old_system'
			from generate_series(0, 26) n;
		commit;`);
	const priorities = async (start: number, more: boolean) => {
		const response = await request(
			user,
			"home/mail-priorities",
			{ method: "GET" },
			{},
		);
		assert.equal(response.status, 200);
		const page: unknown = await response.json();
		assert.ok(isArguments(page) && Array.isArray(page.items));
		const rows = page.items.filter(isArguments);
		assert.equal(page.more, more);
		assert.deepEqual(
			rows.map((row) => row.conversation_id),
			Array.from({ length: 25 }, (_, i) => `Group ${start + i}`),
		);
		return rows;
	};
	const [first] = await priorities(1, true);
	assert.ok(first);
	const [status] = await save(user, "home/marks", {
		idempotency_key: randomUUID(),
		item_id: first.item_id,
		base_version: first.base_version,
		action: "snooze",
		until: new Date(Date.now() + 86_400_000).toISOString(),
	});
	assert.equal(status, 200);
	await priorities(2, false);
});

test("Home shows the fixed time for a waiting reply and returns it to review after Cancel", async () => {
	const user = { user: "scheduled-example" };
	const owner = id(73);
	const activity = id(74);
	const draft = id(75);
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${owner}', 'person', 'Example Scheduler');
		insert into app_user (id, slug) values ('${owner}', '${user.user}');
		insert into party_email (party_id, address, label, is_primary) values ('${other}', 'copy@example.test', 'work', true);
		insert into activity (id, kind, happened_at) values ('${activity}', 'email', now());
		insert into email (activity_id, message_id, conversation_id, sender, subject, body)
			values ('${activity}', '<schedule@example.test>', 'Schedule fixture', 'sender@example.test', 'Plan', 'Please send the plan.');
		insert into email_mailbox values ('${activity}', '${owner}');
		insert into activity_about (activity_id, deal_id) values ('${activity}', '${deal}');
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
			values ('${draft}', '${activity}', '${owner}', 'old_system', 'Plan', 'Here it is.', 'Please send the plan.');
		commit;`);
	const scheduled_for = "2099-07-06T13:00:00.000Z";
	const path = `reply-drafts/${draft}`;
	const send = await save(user, `${path}/submission`, {
		idempotency_key: randomUUID(),
		version: 1,
		delivery_contract: "managed",
		document_ids: [],
		subject: "Plan",
		body: "Here it is.",
		to: "sender@example.test",
		cc: "copy@example.test",
		scheduled_for,
	});
	assert.equal(send[0], 200);
	const waiting = (await dashboard(user.user)).waiting.find(
		(card) => card.reply_draft_id === draft,
	);
	assert.partialDeepStrictEqual(waiting, {
		scheduled_for,
		primary_action: "Review reply",
		title: "Scheduled: reply to sender@example.test about Example Dental",
		waiting_reason: "Scheduled to send",
		send_outcome: { outcome: "pending" },
	});
	const cancel = await save(user, `${path}/cancel`, {
		idempotency_key: randomUUID(),
		version: 2,
	});
	assert.equal(cancel[0], 200);
	const cards = await dashboard(user.user);
	assert.ok(!cards.waiting.some((card) => card.reply_draft_id === draft));
	const pending = cards.reminders.find((card) => card.reply_draft_id === draft);
	assert.partialDeepStrictEqual(pending, {
		source_version: "3",
		primary_action: "Review reply",
	});
	assert.ok(!Object.hasOwn(pending ?? {}, "scheduled_for"));
});

test("A vendor's reply draft on a filed email shows the deal without changing what it saves", async () => {
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into role (slug, label) values ('vendor', 'Vendor');
		insert into party_role (party_id, role) values ('${knownContact}', 'vendor');
		commit;`);
	const draft = (await inbox()).find((card) => card.reply_draft_id === id(21));
	assert.partialDeepStrictEqual(draft, {
		item_id: `reply_draft:${id(21)}`,
		source_type: "email_proposal",
		deal_id: null,
		display_deal: { id: deal, name: "Example Dental" },
	});
});

test("Party suggestions take deal context only from the strongest unambiguous evidence", async () => {
	const email = id(91);
	const client = id(92);
	const activeDeal = id(93);
	const secondDeal = id(94);
	const closedDeal = id(95);
	const proposal = id(96);
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into role (slug, label) values ('client', 'Client');
		insert into phase (slug, label) values ('closed', 'Closed');
		insert into party (id, kind, name, how_found) values ('${client}', 'company', 'Example Client Practice', 'inbound');
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into deal (id, name, owner_user_id) values
			('${activeDeal}', 'Example Active Lease', '${partner}'), ('${closedDeal}', 'Example Closed Lease', '${partner}');
		insert into deal_party (deal_id, party_id, role) values
			('${activeDeal}', '${client}', 'client'), ('${closedDeal}', '${client}', 'client');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${closedDeal}', '2025-12-01', 'closed');
		insert into activity (id, kind, happened_at) values ('${email}', 'email', '2026-01-07');
		insert into email (activity_id, message_id, sender, sender_name, subject, body)
			values ('${email}', '<context@example.test>', 'client@example.test', 'Example Client', 'Parking', 'Can we add parking?');
		insert into email_mailbox (activity_id, user_id) values ('${email}', '${partner}');
		insert into activity_about (activity_id, party_id) values ('${email}', '${client}');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, party_id, what, owner_party_id)
			values ('${proposal}', 'next_step', '${email}', 'email', 'Can we add parking?', 'old_system', '${client}',
				'Ask the landlord about parking', '${partner}');
		commit;`);
	const card = async () =>
		(await inbox()).find((item) => item.proposal_id === proposal);
	assert.partialDeepStrictEqual(await card(), {
		deal_id: null,
		display_deal: { id: activeDeal, name: "Example Active Lease" },
	});

	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into deal (id, name, owner_user_id) values ('${secondDeal}', 'Example Paused Lease', '${partner}');
		insert into deal_party (deal_id, party_id, role) values ('${secondDeal}', '${client}', 'client');
		select set_config('engine.job', '', true), set_config('engine.user_id', '${partner}', true);
		update deal set parking_reason = 'client_paused', parked_at = now() where id = '${secondDeal}';
		commit;`);
	const doubtful = await card();
	assert.equal(doubtful?.deal_id, null);
	assert.equal(Object.hasOwn(doubtful ?? {}, "display_deal"), false);

	await db.query(`begin;
		set local engine.job = 'old_system';
		delete from deal_party where deal_id = '${secondDeal}';
		insert into activity_about (activity_id, deal_id) values ('${email}', '${closedDeal}');
		commit;`);
	const historical = await card();
	assert.equal(historical?.deal_id, null);
	assert.equal(
		Object.hasOwn(historical ?? {}, "display_deal"),
		false,
		"a source filed to closed work stays historical",
	);

	await db.query(`begin;
		select set_config('engine.job', '', true), set_config('engine.user_id', '${partner}', true);
		delete from activity_about where activity_id = '${email}' and deal_id = '${closedDeal}';
		commit;`);
	const removed = await card();
	assert.equal(
		Object.hasOwn(removed ?? {}, "display_deal"),
		false,
		"a partner's removed filing does not fall back to the client's other deal",
	);
});

test("Home drops deal-filing requests the email already answers and keeps vendor questions and failed replies", async () => {
	const [filedDefault, filedVendor] = [id(97), id(98)];
	const [defaultRequest, vendorRequest] = [id(99), id(100)];
	const failedDraft = id(101);
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into activity (id, kind, happened_at) values
			('${filedDefault}', 'email', '2026-01-07'), ('${filedVendor}', 'email', '2026-01-08');
		insert into email (activity_id, message_id, sender, sender_name, subject, body) values
			('${filedDefault}', '<filed-default@example.test>', 'pat@example.test', 'Pat Example', 'Lease draft', 'Here is the lease.'),
			('${filedVendor}', '<filed-vendor@example.test>', 'pat@example.test', 'Pat Example', 'Survey quote', 'Here is the quote.');
		insert into email_mailbox (activity_id, user_id) values
			('${filedDefault}', '${partner}'), ('${filedVendor}', '${partner}');
		set local engine.job = 'mail_capture';
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, filing_scope) values
			('${defaultRequest}', 'possible_new_deal', '${filedDefault}', 'email', 'Needs filing review.', 'mail_capture', null),
			('${vendorRequest}', 'possible_new_deal', '${filedVendor}', 'email', 'Needs filing review.', 'mail_capture', 'vendor');
		set local engine.job = 'old_system';
		-- The emails are filed after the requests were asked.
		insert into activity_about (activity_id, deal_id, created_at) values
			('${filedDefault}', '${deal}', now() + interval '1 minute'), ('${filedVendor}', '${deal}', now() + interval '1 minute');
		set local engine.job = 'old_system';
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
			values ('${failedDraft}', '${filedDefault}', '${partner}', 'old_system', 'Lease draft', 'Thanks.', 'Here is the lease.');
		select set_config('engine.job', '', true), set_config('engine.user_id', '${partner}', true);
		update reply_draft set status = 'approved', to_address = 'pat@example.test', cc_address = 'copy@example.test' where id = '${failedDraft}';
		select set_config('engine.job', 'old_system', true);
		update reply_draft set status = 'failed', failure_reason = 'attachment_missing' where id = '${failedDraft}';
		commit;`);
	const cards = await inbox();
	assert.equal(
		cards.some((card) => card.proposal_id === defaultRequest),
		false,
		"a filed email's deal question is gone",
	);
	assert.partialDeepStrictEqual(
		cards.find((card) => card.proposal_id === vendorRequest),
		{ primary_action: "Choose vendor" },
	);
	assert.partialDeepStrictEqual(
		cards.find((card) => card.reply_draft_id === failedDraft),
		{ source_state: "failed", primary_action: "Review delivery" },
	);
	const { reminders, inbox: decisions = [] } = await dashboard(
		"partner_a",
		"home-inbox.v6",
	);
	assert.equal(
		[...reminders, ...decisions].some((card) =>
			(card.merged_source_ids as unknown[]).includes(defaultRequest),
		),
		false,
		"nor does it count on the dashboard",
	);
	const [stale] = await save(
		{ user: "partner_a" },
		`proposals/${defaultRequest}/decision`,
		{
			idempotency_key: randomUUID(),
			decision: "accept",
			deal_id: deal,
			reason: "Partner selected this deal.",
		},
	);
	assert.equal(
		stale,
		409,
		"a card opened before filing cannot create a second deal",
	);
	const { rows } = await db.query(
		`select status from proposal where id = '${defaultRequest}'`,
	);
	assert.deepEqual(rows, [{ status: "superseded" }]);
});

test("A snoozed card stays snoozed after its filing question is answered and returns once", async () => {
	const [email, step, filing] = [id(130), id(131), id(132)];
	await db.query(`begin;
		select set_config('engine.job', 'mail_capture', true), set_config('engine.user_id', '${partner}', true);
		insert into activity (id, kind, happened_at) values ('${email}', 'email', '2026-01-09');
		insert into email (activity_id, message_id, sender, sender_name, subject, body) values
			('${email}', '<snoozed-filing@example.test>', 'pat@example.test', 'Pat Example', 'Suite plan', 'Please send the suite plan.');
		insert into email_mailbox (activity_id, user_id) values ('${email}', '${partner}');
		insert into activity_about (activity_id, party_id) values ('${email}', '${knownContact}');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, party_id, what, owner_party_id)
			values ('${step}', 'next_step', '${email}', 'email', 'Please send the suite plan.', 'mail_capture',
				'${knownContact}', 'Send the suite plan', '${partner}');
		commit;`);
	await db.query(`begin;
		select set_config('engine.job', 'mail_capture', true), set_config('engine.user_id', '${partner}', true);
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job)
			values ('${filing}', 'possible_new_deal', '${email}', 'email', 'Needs filing review.', 'mail_capture');
		commit;`);
	const user = { user: "partner_a" };
	const cards = async () =>
		(await inbox()).filter((item) =>
			(item.merged_source_ids as unknown[]).includes(step),
		);
	const mark = async (
		item: Record<string, unknown>,
		action: string,
		until?: string,
	) => {
		const [status, answer] = await save(user, "home/marks", {
			idempotency_key: randomUUID(),
			item_id: item.item_id,
			base_version: item.base_version,
			action,
			...(until && { until }),
		});
		assert.equal(status, 200, JSON.stringify(answer));
	};
	const [led] = await cards();
	assert.ok(led);
	assert.equal(led.item_id, `suggestion:${filing}`);
	const until = new Date(Date.now() + 86_400_000).toISOString();
	await mark(led, "snooze", until);
	await db.query(`begin;
		select set_config('engine.job', '', true), set_config('engine.user_id', '${partner}', true);
		insert into activity_about (activity_id, deal_id) values ('${email}', '${deal}');
		commit;`);
	const [snoozed, ...extra] = await cards();
	assert.deepEqual(extra, []);
	assert.ok(snoozed);
	assert.partialDeepStrictEqual(snoozed, {
		section: "snoozed",
		snoozed_until: until,
	});
	assert.equal(
		(snoozed.merged_source_ids as unknown[]).includes(filing),
		false,
		"the answered filing question is gone",
	);
	await mark(snoozed, "unsnooze");
	const [woken] = await cards();
	assert.ok(woken);
	assert.partialDeepStrictEqual(woken, {
		section: "inbox",
		snoozed_until: null,
	});
	await mark(woken, "snooze", until);
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		update home_mark set snoozed_until = now() - interval '1 minute' where user_id = '${partner}' and snoozed_until = '${until}';
		commit;`);
	const returned = await cards();
	assert.equal(returned.length, 1);
	assert.partialDeepStrictEqual(returned[0], {
		section: "inbox",
		snoozed_until: null,
	});
});

test("A reply draft beside a next step on an active deal reads as that deal's work and keeps its own IDs", async () => {
	const [email, step, draft] = [id(140), id(141), id(142)];
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into activity (id, kind, happened_at) values ('${email}', 'email', '2026-01-09');
		insert into email (activity_id, message_id, sender, sender_name, subject, body) values
			('${email}', '<draft-step@example.test>', 'pat@example.test', 'Pat Example', 'Loading dock', 'Can we see the loading dock?');
		insert into email_mailbox (activity_id, user_id) values ('${email}', '${partner}');
		insert into activity_about (activity_id, party_id) values ('${email}', '${knownContact}');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what, owner_party_id)
			values ('${step}', 'next_step', '${email}', 'email', 'Can we see the loading dock?', 'old_system', '${deal}',
				'Schedule the loading dock visit', '${partner}');
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
			values ('${draft}', '${email}', '${partner}', 'old_system', 'Re: Loading dock', 'Yes, Tuesday works.',
				'Can we see the loading dock?');
		commit;`);
	const card = (await inbox()).find((item) => item.reply_draft_id === draft);
	assert.partialDeepStrictEqual(card, {
		item_id: `reply_draft:${draft}`,
		deal_id: null,
		display_deal: { id: deal, name: "Example Dental" },
		suggestions: [{ id: step }],
	});
});

test("A review about a known vendor with no deal leads with the vendor's domain", async () => {
	const [email, known, step] = [id(150), id(151), id(153)];
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into role (slug, label) values ('vendor', 'Vendor') on conflict do nothing;
		insert into party (id, kind, name) values ('${known}', 'company', 'Example Known Vendor');
		insert into party_role (party_id, role, relationship_level) values ('${known}', 'vendor', 2);
		insert into activity (id, kind, happened_at) values ('${email}', 'email', '2026-01-09');
		insert into email (activity_id, message_id, sender, sender_name, subject, body) values
			('${email}', '<vendor-review@example.test>', 'vendor@example.test', 'Example Vendor', 'Signage quote', 'Here is the signage quote.');
		insert into email_mailbox (activity_id, user_id) values ('${email}', '${partner}');
		insert into activity_about (activity_id, party_id) values ('${email}', '${known}');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, party_id, what, owner_party_id) values
			('${step}', 'next_step', '${email}', 'email', 'Here is the signage quote.', 'old_system', '${known}', 'Compare the signage quote', '${partner}');
		commit;`);
	const card = (await inbox()).find((item) => item.proposal_id === step);
	assert.ok(card);
	assert.equal(card.deal_id, null);
	assert.equal(Object.hasOwn(card, "display_deal"), false);
	assert.equal(card.task_category, "Vendor Nurture");
	assert.equal(Object.hasOwn(card, "vendor_party_id"), false);
	const v6 = await dashboard("partner_a", "home-inbox.v6");
	const focusCard = [...(v6.inbox ?? []), ...v6.reminders].find(
		(item) => item.proposal_id === step,
	);
	assert.equal(focusCard?.vendor_party_id, known);
});

test("A reply draft takes deal context only from its own email, and doubt there stops the search", async () => {
	const [older, newer, mixed, clientMail, vendorMail] = [
		id(160),
		id(161),
		id(162),
		id(163),
		id(164),
	];
	const [second, third, clientDeal] = [id(165), id(166), id(167)];
	const [client, vendor] = [id(168), id(169)];
	const drafts = [id(170), id(171), id(172), id(173)];
	const mail = (activity: string, message: string, thread: string | null) =>
		`('${activity}', '<${message}@example.test>', ${thread ? `'${thread}'` : "null"}, 'pat@example.test', 'Pat Example', 'Suite ${message}', 'About the suite.')`;
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into role (slug, label) values ('client', 'Client'), ('vendor', 'Vendor') on conflict do nothing;
		insert into party (id, kind, name, how_found) values
			('${client}', 'company', 'Example Draft Client', 'inbound'), ('${vendor}', 'company', 'Example Draft Vendor', null);
		insert into party_role (party_id, role, relationship_level) values ('${client}', 'client', null), ('${vendor}', 'vendor', 2);
		insert into deal (id, name, owner_user_id) values
			('${second}', 'Example Second Lease', '${partner}'), ('${third}', 'Example Third Lease', '${partner}'),
			('${clientDeal}', 'Example Client Lease', '${partner}');
		insert into deal_party (deal_id, party_id, role) values ('${clientDeal}', '${client}', 'client');
		insert into activity (id, kind, happened_at) values
			('${older}', 'email', '2026-01-08'), ('${newer}', 'email', '2026-01-09'), ('${mixed}', 'email', '2026-01-09'),
			('${clientMail}', 'email', '2026-01-09'), ('${vendorMail}', 'email', '2026-01-09');
		insert into email (activity_id, message_id, conversation_id, sender, sender_name, subject, body) values
			${mail(older, "draft-older", "Draft thread")}, ${mail(newer, "draft-newer", "Draft thread")},
			${mail(mixed, "draft-mixed", null)}, ${mail(clientMail, "draft-client", null)}, ${mail(vendorMail, "draft-vendor", null)};
		insert into email_mailbox (activity_id, user_id)
			select unnest(array['${older}', '${newer}', '${mixed}', '${clientMail}', '${vendorMail}']::uuid[]), '${partner}';
		insert into activity_about (activity_id, party_id) values
			('${older}', '${knownContact}'), ('${newer}', '${knownContact}'), ('${mixed}', '${knownContact}'),
			('${clientMail}', '${client}'), ('${vendorMail}', '${vendor}');
		insert into activity_about (activity_id, deal_id) values ('${newer}', '${second}'), ('${mixed}', '${clientDeal}');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, party_id, what, owner_party_id) values
			('${id(174)}', 'next_step', '${older}', 'email', 'About the suite.', 'old_system', '${deal}', null, 'Tour the older suite', '${partner}'),
			('${id(175)}', 'next_step', '${mixed}', 'email', 'About the suite.', 'old_system', '${deal}', null, 'Tour the first suite', '${partner}'),
			('${id(176)}', 'next_step', '${mixed}', 'email', 'About the suite.', 'old_system', '${third}', null, 'Tour the second suite', '${partner}'),
			('${id(177)}', 'next_step', '${clientMail}', 'email', 'About the suite.', 'old_system', null, '${client}', 'Send the client the plan', '${partner}'),
			('${id(178)}', 'next_step', '${vendorMail}', 'email', 'About the suite.', 'old_system', null, '${vendor}', 'Compare the vendor quote', '${partner}');
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence) values
			('${drafts[0]}', '${newer}', '${partner}', 'old_system', 'Re: Suite', 'Thanks.', 'About the suite.'),
			('${drafts[1]}', '${mixed}', '${partner}', 'old_system', 'Re: Suite', 'Thanks.', 'About the suite.'),
			('${drafts[2]}', '${clientMail}', '${partner}', 'old_system', 'Re: Suite', 'Thanks.', 'About the suite.'),
			('${drafts[3]}', '${vendorMail}', '${partner}', 'old_system', 'Re: Suite', 'Thanks.', 'About the suite.');
		commit;`);
	const cards = await inbox();
	const draft = (draftId: string | undefined) => {
		const card = cards.find((item) => item.reply_draft_id === draftId);
		assert.ok(card);
		assert.equal(card.item_id, `reply_draft:${draftId}`);
		assert.equal(card.deal_id, null);
		return card;
	};
	assert.deepEqual(
		draft(drafts[0]).display_deal,
		{ id: second, name: "Example Second Lease" },
		"an older email's suggestion does not override the newer email's own filing",
	);
	const doubtful = draft(drafts[1]);
	assert.equal(
		Object.hasOwn(doubtful, "display_deal"),
		false,
		"two named deals stop the search instead of falling through to the filing",
	);
	assert.deepEqual(draft(drafts[2]).display_deal, {
		id: clientDeal,
		name: "Example Client Lease",
	});
	const vendorDraft = draft(drafts[3]);
	assert.equal(Object.hasOwn(vendorDraft, "display_deal"), false);
	assert.equal(vendorDraft.task_category, "Vendor Nurture");
});

test("v6 urgency uses the mail member's filing or displayed deal instead of filing candidates", async () => {
	const unfiled = id(1520);
	const filed = id(1521);
	const displayed = id(1522);
	const flaggedCandidate = id(1530);
	const routineCandidate = id(1531);
	const correction = id(1532);
	const displayedStep = id(1533);
	const drafts = [id(1540), id(1541), id(1542)];
	await db.query(`begin;
		set local engine.user_id = '${partner}';
		update deal set needs_attention = true where id = '${suggestedDeal}';
		set local engine.job = 'old_system';
		insert into activity (id, kind, happened_at)
			select id, 'email', '2026-01-14' from unnest(array['${unfiled}', '${filed}', '${displayed}']::uuid[]) id;
		insert into email (activity_id, message_id, sender, subject, body)
			select id, '<' || id || '@example.test>', 'pat@example.test', 'Example filing', 'Review the example.'
			from activity where id between '${unfiled}' and '${displayed}';
		insert into email_mailbox (activity_id, user_id)
			select activity_id, '${partner}' from email where activity_id between '${unfiled}' and '${displayed}';
		insert into activity_about (activity_id, deal_id) values ('${filed}', '${deal}');
		insert into activity_about (activity_id, party_id) values ('${unfiled}', '${knownContact}'), ('${displayed}', '${knownContact}');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, created_at) values
			('${flaggedCandidate}', 'file_to_deal', '${unfiled}', 'email', 'Review the example.', 'old_system', '${suggestedDeal}', '2026-01-14T14:00Z'),
			('${routineCandidate}', 'file_to_deal', '${unfiled}', 'email', 'Review the example.', 'old_system', '${deal}', '2026-01-14T14:00Z'),
			('${correction}', 'file_to_deal', '${filed}', 'email', 'Review the example.', 'old_system', '${suggestedDeal}', '2026-01-14T14:00Z');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what, owner_party_id) values
			('${id(1534)}', 'next_step', '${filed}', 'email', 'Review the example.', 'old_system', '${deal}', 'Check the plan', '${partner}'),
			('${displayedStep}', 'next_step', '${displayed}', 'email', 'Review the example.', 'old_system', '${suggestedDeal}', 'Check the terms', '${partner}');
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
			select draft, activity, '${partner}', 'old_system', 'Example reply', 'Example reply.', 'Review the example.'
			from unnest(array['${drafts.join("','")}']::uuid[], array['${unfiled}', '${filed}', '${displayed}']::uuid[]) as refs(draft, activity);
		commit;`);
	const cards = (await dashboard("partner_a", "home-inbox.v6")).inbox ?? [];
	const [ambiguous, routine, clear] = drafts.map((id) => {
		const card = cards.find((item) => item.reply_draft_id === id);
		assert(card, `Missing mail member ${id}`);
		return card;
	});
	assert(ambiguous && routine && clear);
	assert.equal(ambiguous.display_deal, undefined);
	assert.partialDeepStrictEqual(routine.display_deal, { id: deal });
	assert.partialDeepStrictEqual(clear.display_deal, { id: suggestedDeal });
	assert.deepEqual(
		[ambiguous.urgent_mail_ids, routine.urgent_mail_ids],
		[undefined, undefined],
	);
	assert(
		Array.isArray(clear.urgent_mail_ids) &&
			clear.urgent_mail_ids.includes(displayedStep),
	);
});

test("v6 urgency follows the exact active deal mail member and keeps decision coverage IDs", async () => {
	const urgent = id(1510),
		flagged = id(1511),
		routine = id(1512),
		draft = id(1513);
	const thirdDeal = id(1500);
	const coveredMail = id(1505),
		coveredDraft = id(1514);
	const blockedMail = id(1506),
		blockedDraft = id(1515);
	await db.query(`begin;
		set local engine.user_id = '${partner}';
		update deal set needs_attention = true where id = '${suggestedDeal}';
		insert into deal (id, name, owner_user_id) values ('${thirdDeal}', 'Example Routine Deal', '${partner}');
		set local engine.job = 'old_system';
		insert into activity (id, kind, happened_at)
			select id, 'email', '2026-01-10'::date + (position::int - 1)
			from unnest(array['${id(1501)}','${id(1502)}','${id(1503)}','${id(1504)}']::uuid[]) with ordinality a(id, position);
		insert into email (activity_id, message_id, conversation_id, sender, subject, body)
			select id, '<' || id || '@example.test>', 'Example urgent thread', 'pat@example.test', 'Example evidence', 'Review the example.'
			from activity where id between '${id(1501)}' and '${id(1504)}';
		insert into email_mailbox (activity_id, user_id)
			select activity_id, '${partner}' from email where conversation_id = 'Example urgent thread';
		insert into activity_about (activity_id, deal_id) values
			('${id(1501)}', '${deal}'), ('${id(1502)}', '${suggestedDeal}'), ('${id(1503)}', '${thirdDeal}');
		insert into activity_about (activity_id, party_id) values ('${id(1504)}', '${knownContact}');
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what, owner_party_id, created_at) values
			('${urgent}', 'next_step', '${id(1501)}', 'email', 'Review the example.', 'old_system', '${deal}', 'Check urgent evidence', '${partner}', '2026-01-14T14:00Z'),
			('${flagged}', 'next_step', '${id(1502)}', 'email', 'Review the example.', 'old_system', '${suggestedDeal}', 'Check flagged evidence', '${partner}', '2026-01-14T14:00Z'),
			('${routine}', 'next_step', '${id(1503)}', 'email', 'Review the example.', 'old_system', '${thirdDeal}', 'Check routine evidence', '${partner}', '2026-01-14T14:00Z');
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
			values ('${draft}', '${id(1504)}', '${partner}', 'old_system', 'Reply to the unrelated sibling', 'Example reply.', 'Review the example.');
		insert into attention_release_assignment (recipient_id, source_kind, source_id, tier)
			values ('${partner}', 'proposal', '${urgent}', 1)
			on conflict (recipient_id, source_kind, source_id) do update set tier = 1, release_at = null;
		insert into activity (id, kind, happened_at) values ('${coveredMail}', 'email', '2026-01-14');
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${coveredMail}', '<coverage@example.test>', 'pat@example.test', 'Example terms', 'Proposed rent.');
		insert into email_mailbox (activity_id, user_id) values ('${coveredMail}', '${partner}');
		insert into activity_about (activity_id, deal_id) values ('${coveredMail}', '${suggestedDeal}');
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
			values ('${coveredDraft}', '${coveredMail}', '${partner}', 'old_system', 'Reply on terms', 'Example reply.', 'Proposed rent.');
		insert into activity (id, kind, happened_at) values ('${blockedMail}', 'email', '2026-01-14');
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${blockedMail}', '<blocked@example.test>', 'pat@example.test', 'Example blocked reply', 'Example evidence.');
		insert into email_mailbox (activity_id, user_id) values ('${blockedMail}', '${partner}');
		insert into activity_about (activity_id, deal_id) values ('${blockedMail}', '${thirdDeal}');
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence, created_at)
			values ('${blockedDraft}', '${blockedMail}', '${partner}', 'old_system', 'Reply', 'Example reply.', 'Example evidence.', '2026-01-14T16:00Z');
		set local engine.job = '';
		update reply_draft set status = 'approved', to_address = 'pat@example.test', cc_address = 'copy@example.test'
			where id = '${blockedDraft}';
		insert into reply_draft_release (draft_id, approved_revision, mailbox_user_id, manifest, manifest_sha256, review_required_at)
			select id, revision, owner_user_id, jsonb_build_object('draft_id', id, 'approved_revision', revision,
				'mailbox_user_id', owner_user_id, 'source_activity_id', email_activity_id, 'subject', subject, 'body', body,
				'to', to_address, 'cc', cc_address, 'attachments', '[]'::jsonb), repeat('a', 64), '2026-01-14T17:00Z'
			from reply_draft where id = '${blockedDraft}';
		set local engine.job = 'mail_capture';
		insert into doc_deal_decision (owner_user_id, activity_id, deal_id, basis_hash, reply_id)
			values ('${partner}', '${coveredMail}', '${suggestedDeal}', repeat('a',64), '${coveredDraft}');
		commit;`);
	const v6 = await dashboard("partner_a", "home-inbox.v6");
	const card = v6.inbox?.find((item) => item.reply_draft_id === draft);
	assert(card);
	assert.deepEqual(
		new Set(card.urgent_mail_ids as string[]),
		new Set([urgent, flagged]),
	);
	assert.equal(Object.hasOwn(card, "deal_mail_members"), false);
	const blocked = v6.inbox?.find(
		(item) => item.reply_draft_id === blockedDraft,
	);
	assert.deepEqual(blocked?.urgent_mail_ids, [blockedDraft]);
	const covered = v6.inbox?.find(
		(item) => item.reply_draft_id === coveredDraft,
	);
	assert.deepEqual(covered?.urgent_mail_ids, [coveredDraft]);
	const decisions = await request(
		{ user: "partner_a" },
		"doc/deal-decisions",
		{},
	);
	assert.equal(decisions.status, 200);
	const coverage = (await decisions.json<DealDecisions>()).decisions.find(
		(decision) =>
			decision.kind === "inbound" &&
			decision.source.activity_id === coveredMail,
	);
	assert.partialDeepStrictEqual(coverage, {
		covered: [{ kind: "reply", id: coveredDraft, version: 1 }],
	});
	for (const cards of [await inbox(), (await dashboard()).reminders]) {
		const legacy = cards.find((item) => item.reply_draft_id === draft);
		assert(legacy);
		assert.equal(Object.hasOwn(legacy, "urgent_mail_ids"), false);
	}
});

test("a full Home review page keeps deal evidence and release scope within its buffer budget", async () => {
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into phase (slug, label) values ('review_history', 'Review history'), ('closed', 'Closed');
		insert into role (slug, label) values ('client', 'Client');
		create temporary table review_fixture on commit drop as
		select n, m, md5('review-mail-' || n || ':' || m)::uuid as mail_id,
			md5('review-deal-' || n)::uuid as deal_id, md5('review-party-' || n)::uuid as party_id,
			md5('review-property-' || n)::uuid as property_id,
			(case when n % 5 = 0 then '${other}' else '${partner}' end)::uuid as owner
		from generate_series(1, 240) n cross join generate_series(1, 6) m;
		insert into party (id, kind, name, how_found)
			select md5('review-party-' || n)::uuid, 'company', 'Example Company ' || n, 'inbound'
			from generate_series(1, 520) n;
		insert into party_role (party_id, role)
			select party_id, 'client' from review_fixture where m = 1;
		insert into party_email (party_id, address, label)
			select party_id, 'contact-' || n || '@example.test', 'work' from review_fixture where m = 1;
		insert into deal (id, name, owner_user_id)
			select deal_id, 'Example Lease ' || n, owner from review_fixture where m = 1;
		insert into deal_phase_change (deal_id, happened_at, phase)
			select deal_id, '2025-01-01'::date + event,
				case when event = 12 and n % 13 = 0 then 'closed' else 'review_history' end
			from review_fixture cross join generate_series(1, 12) event where m = 1;
		insert into deal_party (deal_id, party_id, role)
			select deal_id, party_id, 'client' from review_fixture where m = 1;
		insert into property (id, address)
			select property_id, 'Example Suite ' || n from review_fixture where m = 1;
		insert into deal_property (deal_id, property_id)
			select deal_id, property_id from review_fixture where m = 1;
		insert into activity (id, kind, happened_at)
			select mail_id, 'email', '2026-03-01'::timestamptz + (n * 6 + m) * interval '1 minute'
			from review_fixture;
		insert into email (activity_id, message_id, conversation_id, sender, subject, body)
			select mail_id, '<' || mail_id || '@example.test>',
				case when n % 17 <> 0 then 'Review thread ' || n end,
				'contact-' || n || '@example.test', 'Example plan ' || n, 'Please review the plan.'
			from review_fixture;
		insert into email_mailbox (activity_id, user_id)
			select mail_id, owner from review_fixture;
		insert into activity_about (activity_id, party_id)
			select mail_id, party_id from review_fixture;
		insert into activity_about (activity_id, deal_id)
			select mail_id, deal_id from review_fixture where m <= 3 or n % 4 = 0 or n % 19 = 0;
		insert into activity_about (activity_id, deal_id)
			select mail_id, '${deal}' from review_fixture where n % 23 = 0 and m >= 4;
		insert into proposal (id, kind, activity_id, activity_kind, deal_id, property_id, party_id,
			owner_party_id, proposed_by_job, what, evidence, created_at, due_on)
			select mail_id, 'next_step', mail_id, 'email', case when m = 4 then deal_id end,
				case when m = 5 then property_id end, case when m = 6 then party_id end,
				owner, 'old_system', 'Check plan ' || m, 'Please review the plan.',
				'2026-03-01'::timestamptz + (n * 6 + m) * interval '1 minute', '2026-03-03'
			from review_fixture where m = 5 or (m = 4 and n % 2 = 1) or (m = 6 and n % 3 = 0);
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence, created_at)
			select mail_id, mail_id, owner, 'old_system', 'Re: Example plan', 'Thanks.', 'Please review the plan.',
				'2026-03-01'::timestamptz + (n * 6 + m) * interval '1 minute'
			from review_fixture where m = 6 or (m = 3 and n % 3 = 0);
		insert into attention_release_assignment (recipient_id, source_kind, source_id, tier, release_at)
			select owner, 'reply_draft', mail_id, 2,
				case when n % 2 = 0 then '2026-03-03'::timestamptz else '2026-03-01'::timestamptz end
			from review_fixture where m = 6 and n % 11 = 0
			on conflict (recipient_id, source_kind, source_id) do update set tier = excluded.tier, release_at = excluded.release_at;
		set local engine.job = '';
		set local engine.user_id = '${partner}';
		update deal d set needs_attention = true from review_fixture f
			where f.m = 1 and f.n % 2 = 1 and f.owner = '${partner}' and d.id = f.deal_id;
		delete from activity_about about using review_fixture f
			where about.activity_id = f.mail_id and about.deal_id = f.deal_id
				and f.owner = '${partner}' and f.n % 19 = 0 and f.m = 6;
		commit;
		analyze;`);

	const { result, plans } = await readWithPlans(
		readerUrl,
		partner,
		(tx) =>
			readHomeReviewCards(
				tx,
				partner,
				null,
				true,
				undefined,
				"2026-03-02T14:00:00Z",
			),
		({ sql }) => sql.includes("draft_groups as ("),
	);
	const fixtureId = (key: string) =>
		createHash("md5")
			.update(key)
			.digest("hex")
			.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
	const mail = (thread: number, message: number) =>
		fixtureId(`review-mail-${thread}:${message}`);
	const draftCard = (thread: number) =>
		result.find(({ item_id }) => item_id === `reply_draft:${mail(thread, 6)}`);
	assert.ok(result.length >= 200);
	assert.equal(
		draftCard(5),
		undefined,
		"the other mailbox's draft stays private",
	);
	assert.equal(draftCard(22), undefined, "the held draft stays hidden");
	assert.ok(draftCard(11), "a draft past its release time is visible");
	assert.deepEqual(draftCard(2)?.deal_mail_members, [
		{ id: mail(2, 5), flagged: false },
	]);
	assert.deepEqual(draftCard(3)?.display_deal, {
		id: fixtureId("review-deal-3"),
		name: "Example Lease 3",
	});
	assert.equal(
		draftCard(13)?.display_deal,
		undefined,
		"closed deals stay historical",
	);
	assert.deepEqual(
		draftCard(57)
			?.deal_mail_members?.map(({ id, flagged }) => [id, flagged])
			.sort(),
		[
			[mail(57, 4), true],
			[mail(57, 5), true],
		].sort(),
		"an earlier mail's filing stays urgent while the user's unlink blocks the draft's party fallback",
	);
	assert.equal(
		draftCard(92)?.deal_mail_members,
		null,
		"ambiguous filings have no flag",
	);
	assert.equal(plans.length, 1);
	const [plan] = plans;
	assert.ok(plan);
	const buffers = plan["Shared Hit Blocks"] + plan["Shared Read Blocks"];
	assert.ok(
		buffers <= 140_000,
		`expected at most 140,000 shared buffers, got ${buffers}`,
	);
});
