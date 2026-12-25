import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { isArguments } from "./save-door.ts";
import { workingDocTurn } from "./test-doc-skill-update.ts";
import { doorTest } from "./test-door.ts";

const { db, setup, cleanup, request, save, writerUrl } = doorTest();
const owner = randomUUID();
const other = randomUUID();
const alex = { user: "joe" };
const blair = { user: "dell" };

before(async () => {
	await setup();
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values ('${owner}', 'person', 'Alex Example'), ('${other}', 'person', 'Blair Example');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', '${alex.user}', true), ('${other}', '${blair.user}', true);
		commit;`);
});
after(cleanup);

async function inboxItems(caller: typeof alex, view = "") {
	const response = await request(
		caller,
		`home/inbox${view}`,
		{ method: "GET" },
		{},
	);
	assert.equal(response.status, 200);
	const result: unknown = await response.json();
	assert.ok(isArguments(result));
	assert.equal(Object.hasOwn(result, "auto_settle_enabled"), false);
	const group = view ? result.reminders : result;
	assert.ok(isArguments(group) && Array.isArray(group.items));
	const items = group.items.filter(isArguments);
	for (const item of items) {
		assert.equal(Object.hasOwn(item, "auto_settled"), false);
		assert.equal(Object.hasOwn(item, "explicit_unsettle"), false);
	}
	return items;
}

async function cards(caller: typeof alex, dealId: string) {
	return (await inboxItems(caller)).filter((item) => item.deal_id === dealId);
}

async function checkCompletionReview(callFollowUp: boolean) {
	const deal = randomUUID();
	const dealName = callFollowUp ? "Example Renewal" : "Example Dental";
	const step = randomUUID();
	const note = randomUUID();
	const call = randomUUID();
	const item_id = `${callFollowUp ? "capture_post_call_action" : "next_action"}:${step}`;
	await db.query(`begin;
		select set_config('engine.user_id', '${owner}', true);
		insert into deal (id, name, owner_user_id) values ('${deal}', '${dealName}', '${owner}');
		insert into activity (id, kind, happened_at, summary) values
			('${note}', 'note', '2001-02-03T15:00Z', 'The client asked for the survey.'),
			('${call}', 'call', '2001-02-04T15:00Z', 'The client received the survey.');
		insert into activity_about (activity_id, deal_id) values ('${note}', '${deal}'), ('${call}', '${deal}');
		insert into next_step (id, deal_id, what, due_on, call_activity_id, call_evidence_quote)
		values ('${step}', '${deal}', 'Send the survey', '2001-02-01',
			${callFollowUp ? `'${call}', 'Send the survey.'` : "null, null"});
		commit;`);
	for (const activity_id of [note, call]) {
		const [status] = await save(
			{ job: "agent", for_user: alex.user },
			"proposals",
			{
				idempotency_key: randomUUID(),
				kind: "next_step_done",
				next_step_id: step,
				activity_id,
				deal_id: deal,
				evidence: "I received the survey.",
			},
		);
		assert.equal(status, 201);
	}
	const [card, ...duplicates] = await cards(alex, deal);
	assert.deepEqual(duplicates, []);
	assert.partialDeepStrictEqual(card, {
		item_id,
		title: `Step done? ${dealName}`,
		why: "I received the survey. Call on Feb 4, 2001. Send the survey.",
		primary_action: "Review completion",
		context_label: dealName,
		due_on: "2001-02-01",
		open_url: `/deals?deal=${deal}&focus=next-step&step=${step}`,
		action_id: null,
		source_activity: {
			kind: "call",
			id: call,
			quote: "I received the survey.",
			summary: "The client received the survey.",
			happened_at: "2001-02-04T15:00:00.000Z",
		},
		completion_review: {
			next_step_id: step,
			can_resolve: true,
			routing_revision: "0",
		},
	});
	const today = await request(alex, "home/today", { method: "GET" }, {});
	assert.equal(today.status, 200);
	const { reminders } = (await today.json()) as {
		reminders: { late: { home_item_id: string; title: string }[] };
	};
	assert.equal(
		reminders.late.find((item) => item.home_item_id === item_id)?.title,
		card?.title,
	);

	assert.deepEqual(await cards(blair, deal), []);
	const detailPath = `proposals/${card?.source_id}`;
	const [opened, detail] = await save(alex, detailPath, {}, "GET");
	assert.equal(opened, 200);
	assert.partialDeepStrictEqual(detail, {
		kind: "next_step_done",
		next_step_id: step,
		what: "Send the survey",
		evidence: "I received the survey.",
		source_activity: { id: call, kind: "call" },
	});
	assert.equal((await save(blair, detailPath, {}, "GET"))[0], 404);
	const [snoozed, mark] = await save(alex, "home/marks", {
		idempotency_key: randomUUID(),
		item_id: card?.item_id,
		base_version: card?.base_version,
		action: "snooze",
		until: "2999-01-01T00:00Z",
	});
	assert.equal(snoozed, 200);
	assert.partialDeepStrictEqual(await cards(alex, deal), [
		{
			item_id,
			section: "snoozed",
			base_version: mark.base_version,
			snoozed_until: "2999-01-01T00:00:00.000Z",
		},
	]);
	await db.query(`begin; select set_config('engine.user_id', '${owner}', true);
		update home_mark set snoozed_until = '2001-01-01' where item_id = '${step}';
		commit;`);
	assert.deepEqual(
		(await cards(alex, deal))[0]?.completion_review,
		card?.completion_review,
	);
	await db.query(`begin; select set_config('engine.user_id', '${owner}', true);
		delete from home_mark where item_id = '${step}';
		commit;`);
	const [status] = await save(alex, `proposals/${card?.source_id}/decision`, {
		idempotency_key: randomUUID(),
		decision: "dismiss",
	});
	assert.equal(status, 200);
	const [dismissed, ...remaining] = await cards(alex, deal);
	assert.deepEqual(remaining, []);
	assert.partialDeepStrictEqual(dismissed, { item_id, action_id: step });
	assert.equal(dismissed?.completion_review, undefined);
	if (callFollowUp) {
		assert.partialDeepStrictEqual(dismissed, {
			title: "Send the survey",
			why: "Call on Feb 4, 2001.",
			open_url: `/calls?session=${call}`,
		});
	}
}

test("a completion review can be snoozed and dismissed", () =>
	checkCompletionReview(false));
test("a call follow-up completion review can be snoozed and dismissed", () =>
	checkCompletionReview(true));

test("the flat Home list and dashboard show the same days late", async (t) => {
	const deal = randomUUID();
	const onTimeDeal = randomUUID();
	const vendor = randomUUID();
	const note = randomUUID();
	const reviewed = randomUUID();
	const onTime = randomUUID();
	const followUp = randomUUID();
	await db.query(`begin;
		select set_config('engine.user_id', '${owner}', true);
		insert into role (slug, label) values ('vendor', 'Vendor');
		insert into party (id, kind, name) values ('${vendor}', 'company', 'Example Surveyors');
		insert into party_role (party_id, role) values ('${vendor}', 'vendor');
		insert into deal (id, name, owner_user_id) values
			('${deal}', 'Example Survey Review', '${owner}'),
			('${onTimeDeal}', 'Example Site Plan', '${owner}');
		insert into activity (id, kind, happened_at, summary)
			values ('${note}', 'note', now() - interval '1 day', 'The client received the survey.');
		insert into activity_about (activity_id, deal_id) values ('${note}', '${deal}');
		insert into next_step (id, deal_id, party_id, owner_party_id, what, due_on)
		values
			('${reviewed}', '${deal}', null, '${owner}', 'Send the survey', '2026-01-12'),
			('${followUp}', null, '${vendor}', '${owner}', 'Call the surveyor', '2026-01-12'),
			('${onTime}', '${onTimeDeal}', null, '${owner}', 'Review the site plan', '2026-01-15');
		commit;`);
	const [status] = await save(
		{ job: "agent", for_user: alex.user },
		"proposals",
		{
			idempotency_key: randomUUID(),
			kind: "next_step_done",
			next_step_id: reviewed,
			activity_id: note,
			deal_id: deal,
			evidence: "The client received the survey.",
		},
	);
	assert.equal(status, 201);
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2026-01-16T05:55:00Z"),
	});
	for (const view of ["?view=dashboard", ""]) {
		const items = await inboxItems(alex, view);
		const card = (id: string) =>
			items.find((item) => item.item_id === `next_action:${id}`);
		assert.partialDeepStrictEqual(card(followUp), { days_late: 3 });
		assert.partialDeepStrictEqual(card(reviewed), {
			days_late: 3,
			completion_review: { next_step_id: reviewed },
		});
		assert.partialDeepStrictEqual(card(onTime), { days_late: null });
	}
});

for (const sameOwner of [true, false]) {
	test(
		sameOwner
			? "the flat Home list does not mark a reminder for a visible step late"
			: "the flat Home list does not mark a reminder late after its step moves ahead",
		async (t) => {
			const deal = randomUUID();
			const step = randomUUID();
			const update = randomUUID();
			const dealName = sameOwner ? "Example Checklist" : "Example Reschedule";
			const due = "2001-02-01";
			await db.query(`begin;
				select set_config('engine.user_id', '${owner}', true);
				insert into deal (id, name, owner_user_id) values ('${deal}', '${dealName}', '${owner}');
				insert into next_step (id, deal_id, owner_party_id, what, item_title, source_ref, due_on)
					values ('${step}', '${deal}', '${sameOwner ? owner : other}', 'Review the survey', 'Site survey', 'example-survey', '${due}');
				insert into home_update (id, user_id, deal_id, what, checklist_item_ref, due_on)
					values ('${update}', '${owner}', '${deal}', 'Review the survey', 'deal-item:${step}', '${due}');
				commit;`);
			t.mock.timers.enable({
				apis: ["Date"],
				now: Date.parse("2001-02-04T12:00Z"),
			});
			const reminderId = `notification:${update}`;
			const dashboard = () => inboxItems(alex, "?view=dashboard");
			if (sameOwner) {
				assert.ok(
					(await dashboard()).some(
						(item) => item.item_id === `next_action:${step}`,
					),
				);
			} else {
				for (const items of [await dashboard(), await cards(alex, deal)]) {
					const reminder = items.find((item) => item.item_id === reminderId);
					assert.ok(
						typeof reminder?.days_late === "number" && reminder.days_late > 0,
					);
				}
				await db.query(`begin;
					select set_config('engine.user_id', '${owner}', true);
					update next_step set due_on = '2999-02-05' where id = '${step}';
					commit;`);
			}
			assert.ok(
				!(await dashboard()).some((item) => item.item_id === reminderId),
			);
			assert.partialDeepStrictEqual(
				(await cards(alex, deal)).find((item) => item.item_id === reminderId),
				{ days_late: null },
			);
		},
	);
}

test("updates respect recipient, read time, snoozes and mark revisions", async () => {
	const deal = randomUUID();
	const update = randomUUID();
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Survey', '${other}');
		insert into home_update (id, user_id, deal_id, what, checklist_item_ref, due_on, read_at) values
			('${update}', '${owner}', '${deal}', 'Review the survey', 'survey/item', '2001-02-01', null),
			(gen_random_uuid(), '${owner}', '${deal}', 'Read already', null, null, now());
		commit;`);
	const [card, ...duplicates] = await cards(alex, deal);
	assert.deepEqual(duplicates, []);
	assert.partialDeepStrictEqual(card, {
		item_id: `notification:${update}`,
		kind_label: "Update",
		title: "Checklist — Example Survey",
		why: "Review the survey.",
		primary_action: "Open checklist item",
		context_label: "Example Survey",
		open_url: `/deals?deal=${deal}`,
		checklist_item_ref: "survey/item",
		due_on: "2001-02-01",
	});
	assert.equal(card?.base_version, `${card?.source_version}:0:inbox`);
	assert.deepEqual(await cards(blair, deal), []);
	await db.query(`begin; select set_config('engine.user_id', '${owner}', true);
		insert into home_mark (user_id, home_update_id, disposition, snoozed_until) values
			('${owner}', '${update}', 'snoozed', '2999-01-01T00:00Z');
		commit;`);
	const [snoozed] = await cards(alex, deal);
	assert.partialDeepStrictEqual(snoozed, {
		item_id: `notification:${update}`,
		section: "snoozed",
		disposition: "snoozed",
		snoozed_until: "2999-01-01T00:00:00.000Z",
	});
	assert.match(
		String(snoozed?.base_version),
		new RegExp(`^${card?.source_version}:[1-9][0-9]*:snoozed$`),
	);
	await db.query(`begin; select set_config('engine.user_id', '${owner}', true);
		update home_mark set snoozed_until = '2001-01-01' where home_update_id = '${update}';
		commit;`);
	assert.partialDeepStrictEqual((await cards(alex, deal))[0], {
		item_id: `notification:${update}`,
		section: "inbox",
		snoozed_until: null,
	});
	await db.query(`begin; select set_config('engine.user_id', '${owner}', true);
		update home_update set what = 'Review the revised survey' where id = '${update}';
		update home_mark set waiting_on_party_id = '${other}', waiting_reason = 'For review' where home_update_id = '${update}';
		commit;`);
	const [revised] = await cards(alex, deal);
	assert.partialDeepStrictEqual(revised, {
		title: "Checklist — Example Survey",
		why: "Review the revised survey.",
		section: "inbox",
	});
	await db.query(`begin; select set_config('engine.user_id', '${owner}', true);
		delete from home_mark where home_update_id = '${update}';
		commit;`);
	const [cleared] = await cards(alex, deal);
	assert.match(
		String(cleared?.base_version),
		new RegExp(`^${revised?.source_version}:[1-9][0-9]*:inbox$`),
	);
	assert.notEqual(cleared?.base_version, revised?.base_version);
});

test("a checklist reminder uses the decision title when its item is a status label", async () => {
	const deal = randomUUID();
	const dealName = "Example Survey Checklist";
	const step = randomUUID();
	const update = randomUUID();
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into deal (id, name, owner_user_id) values ('${deal}', '${dealName}', '${owner}');
		insert into next_step (id, deal_id, what, item_title, source_ref)
			values ('${step}', '${deal}', 'Review the survey', 'Follow-up set for Morgan', 'example-survey');
		insert into home_update (id, user_id, deal_id, what, checklist_item_ref, due_on)
			values ('${update}', '${owner}', '${deal}', 'Review the survey', 'deal-item:${step}', '2001-02-01');
		commit;`);
	const card = (await cards(alex, deal)).find(
		(item) => item.source_id === update,
	);
	assert.partialDeepStrictEqual(card, {
		title: `Checklist — ${dealName}`,
		why: "Follow-up set for Morgan.",
	});
});

test("checklist reminders follow the item through completion, drop and reopen", async () => {
	const deal = randomUUID();
	const step = randomUUID();
	const reminder = randomUUID();
	const dropped = randomUUID();
	const noRef = randomUUID();
	const unmatched = randomUUID();
	await db.query(`begin;
		select set_config('engine.user_id', '${owner}', true);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Dental Checklist', '${owner}');
		insert into next_step (id, deal_id, what, item_title, source_ref)
			values ('${step}', '${deal}', 'Review the site survey', 'Site survey', 'example-survey');
		insert into home_update (id, user_id, deal_id, what, checklist_item_ref, due_on, read_at) values
			('${reminder}', '${owner}', '${deal}', 'Review the site survey', 'deal-item:${step}', '2001-02-01', null),
			('${dropped}', '${owner}', '${deal}', 'Earlier reminder', 'deal-item:${step}', '2001-01-01', null),
			(gen_random_uuid(), '${owner}', '${deal}', 'Read already', 'deal-item:${step}', '2001-03-01', now()),
			('${noRef}', '${owner}', '${deal}', 'Deal update', null, null, null),
			('${unmatched}', '${owner}', '${deal}', 'Review the floor plan', 'deal-item:${randomUUID()}', '2001-02-01', null);
		insert into home_mark (user_id, home_update_id, disposition, drop_reason)
			values ('${owner}', '${dropped}', 'dropped', 'Duplicate reminder');
		commit;`);

	async function expectUpdates(ids: string[]) {
		const updates = (await cards(alex, deal)).filter(
			(card) => card.kind === "update",
		);
		assert.deepEqual(
			updates.map((card) => card.item_id).sort(),
			ids.map((id) => `notification:${id}`).sort(),
		);
	}

	const otherUpdates = [noRef, unmatched];
	const openUpdates = [reminder, ...otherUpdates];
	await expectUpdates(openUpdates);
	for (const end of [
		{ resolution: "done" },
		{ resolution: "cancelled", reason: "Survey no longer needed" },
	]) {
		const [ended, result] = await save(alex, `next-steps/${step}/end`, {
			idempotency_key: randomUUID(),
			...end,
		});
		assert.equal(ended, 200);
		await expectUpdates(otherUpdates);

		const [reopened] = await save(alex, `next-steps/${step}/reopen`, {
			idempotency_key: randomUUID(),
			base_version: result.change_id,
		});
		assert.equal(reopened, 200);
		await expectUpdates(openUpdates);
	}
});

test("tour comment and shortlist changes retain their saved property context", async () => {
	const deal = randomUUID();
	const property = randomUUID();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Dental Tour', '${owner}');
		insert into property (id, name, address) values ('${property}', 'Cedar Suite', '100 Example Way');
		insert into home_update (user_id, deal_id, kind, what, property_id, created_at) values
			('${owner}', '${deal}', 'tour_feedback', 'Needs a larger waiting area.\nGood parking.', '${property}', '2026-11-17T12:00Z'),
			('${owner}', '${deal}', 'tour_feedback', 'Example Dental added Cedar Suite to the shortlist', '${property}', '2026-11-18T12:00Z'),
			('${owner}', '${deal}', 'tour_feedback', 'Example Dental removed Cedar Suite from the shortlist', '${property}', '2026-11-19T12:00Z');
		commit;`);
	const examples = await cards(alex, deal);
	assert.partialDeepStrictEqual(examples, [
		{
			title: "Tour feedback — Cedar Suite (Example Dental Tour)",
			why: "Example Dental removed Cedar Suite from the shortlist. Recorded Nov 19, 2026.",
		},
		{
			title: "Tour feedback — Cedar Suite (Example Dental Tour)",
			why: "Example Dental added Cedar Suite to the shortlist. Recorded Nov 18, 2026.",
		},
		{
			title: "Tour feedback — Cedar Suite (Example Dental Tour)",
			why: "Needs a larger waiting area. Good parking. Recorded Nov 17, 2026.",
		},
	]);
	for (const card of examples) {
		assert.partialDeepStrictEqual(card, {
			property_id: property,
			open_url: `/deals?deal=${deal}&property=${property}`,
			primary_action: "Review feedback",
		});
	}
});

async function askDeal() {
	const deal = randomUUID();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Request ${deal}', '${owner}'); commit;`);
	return deal;
}

async function sharedAsk() {
	const deal = await askDeal();
	const target = { kind: "deal", id: deal };
	const [status, result] = await save(alex, "activities", {
		idempotency_key: randomUUID(),
		kind: "note",
		summary: "Please check the plan",
		target,
		addressed_partner_id: other,
	});
	assert.equal(status, 201);
	assert.equal(typeof result.partner_ask_id, "string");
	return {
		id: result.partner_ask_id,
		note: result.activity_id,
		deal,
		target,
		path: `home/partner-asks/${result.partner_ask_id}`,
	};
}

const exactAsk = (caller: typeof alex, id: unknown) =>
	request(caller, `home/cards/partner_ask:${id}`, { method: "GET" }, {});

const askAction = (caller: typeof alex, path: string, args: object = {}) =>
	save(caller, path, { idempotency_key: randomUUID(), ...args });

async function dashboardAsks(caller: typeof alex, cover = false) {
	const response = await request(
		caller,
		`home/inbox?view=dashboard&contract=home-inbox.v6${cover ? "&cover=other" : ""}`,
		{ method: "GET" },
		{},
	);
	assert.equal(response.status, 200);
	const body: unknown = await response.json();
	assert.ok(
		isArguments(body) &&
			isArguments(body.inbox) &&
			Array.isArray(body.inbox.items),
	);
	return body.inbox.items
		.filter(isArguments)
		.filter((card) => card.kind === "partner_ask");
}

test("partner asks show unread assignments on Home and clear them on read", async () => {
	const deal = await askDeal();
	const [assigned, step] = await askAction(alex, "next-steps", {
		deal_id: deal,
		what: "Review the assignment",
		owner_party_id: other,
	});
	assert.equal(assigned, 201);
	assert.equal(typeof step.partner_ask_id, "string");
	const noticeId = step.partner_ask_id;
	const row = (await dashboardAsks(blair)).find(
		(card) => card.source_id === noticeId,
	);
	assert.partialDeepStrictEqual(row, {
		unseen: true,
		section: "inbox",
		partner_ask: {
			id: noticeId,
			target: { kind: "deal", id: deal },
			source: {
				kind: "assignment",
				next_step_id: step.next_step_id,
				change_id: step.change_id,
			},
			destination: { next_step_id: step.next_step_id },
		},
	});
	assert.ok(
		!(await dashboardAsks(alex, true)).some(
			(card) => card.source_id === noticeId,
		),
	);
	const [reply, refusal] = await askAction(
		blair,
		`home/partner-asks/${noticeId}/reply`,
		{
			target: { kind: "deal", id: deal },
			summary: "Reply to an assignment",
		},
	);
	assert.deepEqual([reply, refusal.error], [404, "not_found"]);
	const [read, mark] = await askAction(
		blair,
		`home/partner-asks/${noticeId}/read`,
	);
	assert.equal(read, 200);
	assert.ok(
		!(await dashboardAsks(blair)).some((card) => card.source_id === noticeId),
	);
	const exact = await exactAsk(blair, noticeId);
	assert.equal(exact.status, 200);
	assert.partialDeepStrictEqual(await exact.json(), {
		unseen: false,
		partner_ask: { first_read_at: mark.first_read_at, resolution: null },
	});
});

test("partner asks stay on the recipient's Home after the first read and leave after Reply", async () => {
	const ask = await sharedAsk();
	const itemId = `partner_ask:${ask.id}`;
	const homeCard = async (caller: typeof alex) =>
		(await cards(caller, ask.deal)).find((card) => card.item_id === itemId);
	assert.equal(await homeCard(alex), undefined);
	assert.equal((await exactAsk(alex, ask.id)).status, 404);
	const first = await homeCard(blair);
	assert.partialDeepStrictEqual(first, {
		unseen: true,
		partner_ask: {
			id: ask.id,
			author_id: owner,
			recipient_id: other,
			target: ask.target,
			source: { kind: "note", activity_id: ask.note },
			first_read_at: null,
			resolution: null,
		},
	});
	const [foreignRead] = await askAction(alex, `${ask.path}/read`);
	const [foreignReply] = await askAction(alex, `${ask.path}/reply`, {
		target: ask.target,
		summary: "Refused reply",
	});
	const [foreignStep] = await askAction(alex, `${ask.path}/make-step`, {
		target: ask.target,
		what: "Refused step",
		due_on: "2030-01-01",
	});
	assert.deepEqual([foreignRead, foreignReply, foreignStep], [404, 404, 404]);
	const [wrong, wrongBody] = await askAction(blair, `${ask.path}/reply`, {
		target: { kind: "vendor", id: ask.deal },
		summary: "Refused reply",
	});
	assert.deepEqual([wrong, wrongBody.error], [404, "not_found"]);
	assert.equal(
		(await db.query("select from activity where summary = 'Refused reply'"))
			.rowCount,
		0,
	);
	assert.equal(
		(await db.query("select from next_step where deal_id = $1", [ask.deal]))
			.rowCount,
		0,
	);

	const [read, marked] = await askAction(blair, `${ask.path}/read`);
	assert.equal(read, 200);
	assert.equal(typeof marked.first_read_at, "string");
	assert.deepEqual(await askAction(blair, `${ask.path}/read`), [200, marked]);
	assert.partialDeepStrictEqual(await homeCard(blair), {
		unseen: false,
		partner_ask: { first_read_at: marked.first_read_at, resolution: null },
	});
	assert.ok(
		(await dashboardAsks(blair)).some(
			(card) => card.item_id === itemId && card.unseen === false,
		),
	);
	const input = {
		target: ask.target,
		idempotency_key: randomUUID(),
		summary: "I checked the plan",
	};
	const [replied, receipt] = await save(blair, `${ask.path}/reply`, input);
	assert.equal(replied, 200);
	assert.ok(isArguments(receipt.resolution));
	const activityId = receipt.resolution.activity_id;
	assert.equal(typeof activityId, "string");
	assert.partialDeepStrictEqual(receipt, {
		notice_id: ask.id,
		first_read_at: marked.first_read_at,
		resolution: { kind: "reply", activity_id: activityId },
		destination: { target: ask.target, activity_id: activityId },
	});
	assert.deepEqual(await save(blair, `${ask.path}/reply`, input), [
		200,
		{ replayed: true, ...receipt },
	]);
	assert.equal(await homeCard(blair), undefined);
	const history = await exactAsk(blair, ask.id);
	assert.equal(history.status, 200);
	assert.partialDeepStrictEqual(await history.json(), {
		partner_ask: { resolution: receipt.resolution },
	});
	const { rows } = await db.query(
		`select a.id, a.changed_by_user_id, b.deal_id from activity a
			join activity_about b on b.activity_id = a.id where a.summary = $1`,
		[input.summary],
	);
	assert.deepEqual(rows, [
		{ id: activityId, changed_by_user_id: other, deal_id: ask.deal },
	]);
});

test("partner asks can become a dated ordinary step; an occupied slot leaves the ask open", async () => {
	const ask = await sharedAsk();
	const [created, existing] = await askAction(blair, "next-steps", {
		deal_id: ask.deal,
		what: "Existing example step",
	});
	assert.equal(created, 201);
	const args = {
		target: ask.target,
		what: "Check the example plan",
		due_on: "2030-01-01",
	};
	const [conflict, refusal] = await askAction(
		blair,
		`${ask.path}/make-step`,
		args,
	);
	assert.deepEqual(
		[conflict, refusal.error, refusal.next_step_id],
		[409, "open_step_exists", existing.next_step_id],
	);
	assert.ok(
		(await cards(blair, ask.deal)).some(
			(card) => card.item_id === `partner_ask:${ask.id}`,
		),
	);
	const [ended] = await askAction(
		blair,
		`next-steps/${existing.next_step_id}/end`,
		{ resolution: "done", base_version: existing.change_id },
	);
	assert.equal(ended, 200);
	const [createdStep, receipt] = await askAction(
		blair,
		`${ask.path}/make-step`,
		args,
	);
	assert.equal(createdStep, 200);
	assert.ok(isArguments(receipt.resolution));
	const step = receipt.resolution.next_step_id;
	assert.equal(typeof step, "string");
	assert.partialDeepStrictEqual(receipt, {
		notice_id: ask.id,
		resolution: { kind: "step", next_step_id: step },
		destination: { target: ask.target, next_step_id: step },
	});
	assert.equal(typeof receipt.first_read_at, "string");
	const { rows } = await db.query(
		`select id, owner_party_id, changed_by_user_id, due_on::text, item_title, call_activity_id
			from next_step where deal_id = $1 and status = 'open'`,
		[ask.deal],
	);
	assert.deepEqual(rows, [
		{
			id: step,
			owner_party_id: other,
			changed_by_user_id: other,
			due_on: args.due_on,
			item_title: null,
			call_activity_id: null,
		},
	]);
	assert.ok(
		!(await cards(blair, ask.deal)).some(
			(card) => card.item_id === `partner_ask:${ask.id}`,
		),
	);
});

test("partner asks resolve once when Reply and Make it my step race", async () => {
	const ask = await sharedAsk();
	const [reply, step] = await Promise.all([
		askAction(blair, `${ask.path}/reply`, {
			target: ask.target,
			summary: "Racing example reply",
		}),
		askAction(blair, `${ask.path}/make-step`, {
			target: ask.target,
			what: "Racing example step",
			due_on: "2030-01-01",
		}),
	]);
	assert.deepEqual([reply[0], step[0]].sort(), [200, 409]);
	const [winner, loser] = reply[0] === 200 ? [reply, step] : [step, reply];
	const { error, hint, correlation_id, ...saved } = loser[1];
	assert.equal(error, "already_decided");
	assert.equal(typeof hint, "string");
	assert.equal(typeof correlation_id, "string");
	assert.deepEqual(saved, winner[1]);
	const { rows } = await db.query(
		`select
			(select count(*)::int from activity a join activity_about b on b.activity_id = a.id
				where b.deal_id = $1 and a.summary = 'Racing example reply') as replies,
			(select count(*)::int from next_step where deal_id = $1) as steps`,
		[ask.deal],
	);
	assert.deepEqual(rows, [
		{ replies: Number(reply[0] === 200), steps: Number(step[0] === 200) },
	]);
	const history = await exactAsk(blair, ask.id);
	assert.equal(history.status, 200);
	const exact: unknown = await history.json();
	assert.ok(isArguments(exact) && isArguments(exact.partner_ask));
	const { id, first_read_at, resolution, destination } = exact.partner_ask;
	assert.deepEqual(saved, {
		notice_id: id,
		first_read_at,
		resolution,
		destination,
	});
});

test("partner asks follow their shared record through a party merge", async () => {
	const [duplicate, survivor] = [randomUUID(), randomUUID()];
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into role (slug, label) values ('vendor', 'Vendor') on conflict do nothing;
		insert into party (id, kind, name) values
			('${duplicate}', 'company', 'Example Vendor Duplicate'),
			('${survivor}', 'company', 'Example Vendor');
		insert into party_role (party_id, role) values
			('${duplicate}', 'vendor'), ('${survivor}', 'vendor');
		commit;`);
	const target = { kind: "vendor", id: duplicate };
	const [noted, note] = await askAction(alex, "activities", {
		kind: "note",
		summary: "Check the example vendor",
		target,
		addressed_partner_id: other,
	});
	assert.equal(noted, 201);
	const [assigned, step] = await askAction(alex, "next-steps", {
		party_id: duplicate,
		what: "Review the example vendor",
		owner_party_id: other,
	});
	assert.equal(assigned, 201);
	const [replied, reply] = await askAction(
		blair,
		`home/partner-asks/${note.partner_ask_id}/reply`,
		{
			target,
			summary: "The example vendor is available",
		},
	);
	assert.equal(replied, 200);
	await db.query("begin");
	try {
		await db.query("select set_config('engine.user_id', $1, true)", [owner]);
		await db.query("select merge_party($1, $2)", [duplicate, survivor]);
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
	const movedTarget = { kind: "vendor", id: survivor };
	assert.ok(isArguments(reply.resolution));
	const page = `/relationships?node=party:${survivor}&view=ref&context=vendor`;
	const moved = await exactAsk(blair, note.partner_ask_id);
	assert.equal(moved.status, 200);
	assert.partialDeepStrictEqual(await moved.json(), {
		partner_ask: {
			target: movedTarget,
			source: { kind: "note", activity_id: note.activity_id },
			resolution: reply.resolution,
			destination: {
				target: movedTarget,
				open_url: `${page}&activity=${reply.resolution.activity_id}`,
			},
		},
	});
	const assignment = await exactAsk(blair, step.partner_ask_id);
	assert.equal(assignment.status, 200);
	assert.partialDeepStrictEqual(await assignment.json(), {
		partner_ask: {
			target: movedTarget,
			source: { kind: "assignment", next_step_id: step.next_step_id },
			destination: { open_url: `${page}&step=${step.next_step_id}` },
		},
	});
});

test("Home Inbox opens each exact Doc skill event for its owner until read", async () => {
	const events = [];
	for (const kind of ["deal", "lead", "vendor"] as const) {
		for (const event of ["question", "result"] as const) {
			const turn = await workingDocTurn(db, writerUrl, owner, kind);
			assert.equal(await turn.finish(event), 204);
			events.push({ turn, event });
		}
	}
	const cards = (await inboxItems(alex)).filter(({ kind }) =>
		String(kind).startsWith("doc_skill_"),
	);
	assert.equal(cards.length, 6);
	for (const { turn, event } of events) {
		const open_url = `/doc-chats?chat=${turn.conversation_id}&turn=${turn.turn_id}`;
		const card = cards.find((row) => row.open_url === open_url);
		assert.partialDeepStrictEqual(card, {
			kind: `doc_skill_${event}`,
			tile: "inbox",
			open_url,
			unseen: true,
			doc_skill: {
				target: turn.target,
				conversation_id: turn.conversation_id,
				turn_id: turn.turn_id,
			},
		});
	}
	assert.equal(
		(await inboxItems(blair)).some(({ kind }) =>
			String(kind).startsWith("doc_skill_"),
		),
		false,
	);
	assert.equal(
		(
			await save(alex, "updates/read", {
				idempotency_key: randomUUID(),
				update_ids: cards.map(({ source_id }) => source_id),
			})
		)[0],
		200,
	);
	assert.equal(
		(await inboxItems(alex)).some(({ kind }) =>
			String(kind).startsWith("doc_skill_"),
		),
		false,
	);
});
