import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type {
	HomeDashboard,
	HomeDashboardCard,
	HomeInbox,
} from "../shared/home.ts";
import { readHomeReviewCards } from "./home-inbox-review.ts";
import { nextPartnerRead } from "./next-connection.ts";
import { doorTest } from "./test-door.ts";
import { blockedBy } from "./test-lock.ts";

const { db, setup, cleanup, save, request, readerUrl } = doorTest();
const [partner, other, deal, contact] = Array.from({ length: 4 }, () =>
	randomUUID(),
);
const caller = { user: "partner_a" };
const endpoint = "home/cards/drop";
type MarkCard = { item_id: string; base_version?: string };
type DashboardCard = HomeDashboardCard & MarkCard;

before(async () => {
	await setup();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${partner}', 'person', 'Alex Example'), ('${other}', 'person', 'Blair Example'),
			('${contact}', 'person', 'Casey Example');
		insert into app_user (id, slug, is_account_partner) values
			('${partner}', 'partner_a', true), ('${other}', 'partner_b', true);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${partner}');
		commit;`);
});
after(cleanup);

async function mail(
	thread: string = randomUUID(),
	draft: string = randomUUID(),
	time = "10:00",
) {
	const id = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into activity (id, kind, happened_at) values ('${id}', 'email', '2026-01-02T${time}:00Z');
		insert into email (activity_id, message_id, sender, subject, body, conversation_id)
			values ('${id}', '<${id}@example.test>', 'casey@example.test', 'Plans', 'Please review the plans.', '${thread}');
		insert into email_mailbox (activity_id, user_id) values ('${id}', '${partner}');
		insert into activity_about (activity_id, party_id) values ('${id}', '${contact}');
		${
			draft
				? `insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence)
			values ('${draft}', '${id}', '${partner}', 'old_system', 'Re: Plans', 'I will check.', 'Please review the plans.');`
				: ""
		}
		commit;`);
	return { id, draft, thread };
}

async function proposal(
	activity: string,
	kind: "file_to_deal" | "next_step",
	activityKind = "email",
	what = "Check the plans",
) {
	const id = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system'; set local engine.user_id = '${partner}';
		insert into proposal (id, kind, activity_id, activity_kind, deal_id, party_id, owner_party_id, what, evidence, proposed_by_job)
		values ('${id}', '${kind}', '${activity}', '${activityKind}', ${kind === "file_to_deal" ? `'${deal}'` : "null"},
			${kind === "next_step" ? `'${contact}', '${partner}', '${what}'` : "null, null, null"},
			'Please review the plans.', 'old_system');
		commit;`);
	return id;
}

async function intent(anchor: string) {
	const cards = await nextPartnerRead(readerUrl, caller.user, (tx, owner) => {
		assert.ok(owner);
		return readHomeReviewCards(
			tx,
			owner,
			null,
			true,
			undefined,
			new Date().toISOString(),
			undefined,
			true,
		);
	});
	const card = cards.find(
		(item) =>
			item.merged_source_ids.includes(anchor) ||
			item.filing_members?.some((row) => row.proposal_id === anchor),
	);
	assert.ok(card?.card_id);
	const proposals = new Map(
		card.suggestions?.map(({ id, activity_id, routing_revision }) => [
			id,
			{ id, activity_id, routing_revision },
		]),
	);
	for (const {
		proposal_id: id,
		activity_id,
		routing_revision,
	} of card.filing_members ?? [])
		proposals.set(id, { id, activity_id, routing_revision });
	return {
		idempotency_key: randomUUID(),
		card_id: card.card_id,
		item_id: card.item_id,
		base_version: card.base_version,
		draft:
			"reply_draft_id" in card && card.reply_draft_status === "pending"
				? { id: card.reply_draft_id, version: Number(card.source_version) }
				: null,
		proposals: [...proposals.values()].sort((a, b) => a.id.localeCompare(b.id)),
	};
}

async function statuses(ids: string[]) {
	const { rows } = await db.query<{
		id: string;
		status: string;
		dismiss_reason: string | null;
	}>(
		`select id, status, dismiss_reason from proposal where id = any($1)
		union all select id, status, dismiss_reason from reply_draft where id = any($1) order by id`,
		[ids],
	);
	return rows;
}

async function dashboardCards() {
	const response = await request(
		caller,
		"home/inbox?view=dashboard&contract=home-inbox.v6",
		{ method: "GET" },
		{},
	);
	assert.equal(response.status, 200);
	const dashboard = (await response.json()) as HomeDashboard<DashboardCard>;
	assert.equal(dashboard.schema_version, "home-inbox.v6");
	return [
		...dashboard.reminders.items,
		...dashboard.inbox.items,
		...dashboard.waiting.items,
	];
}

async function inboxCards() {
	const response = await request(caller, "home/inbox", { method: "GET" }, {});
	assert.equal(response.status, 200);
	return ((await response.json()) as HomeInbox<MarkCard>).items;
}

async function linkedCard(itemId: string) {
	const response = await request(
		caller,
		`home/cards/${encodeURIComponent(itemId)}`,
		{ method: "GET" },
		{},
	);
	assert.equal(response.status, 200);
	return (await response.json()) as MarkCard;
}

function snooze({ item_id, base_version }: MarkCard) {
	assert.ok(base_version);
	return save(caller, "home/marks", {
		idempotency_key: randomUUID(),
		item_id,
		base_version,
		action: "snooze",
		until: "2999-01-01T00:00:00Z",
	});
}

async function snoozeInBothViews(itemId: string, hiddenItemId: string) {
	const dashboard = await dashboardCards();
	assert.ok(!dashboard.some(({ item_id }) => item_id === hiddenItemId));
	const card = dashboard.find(({ item_id }) => item_id === itemId);
	assert.ok(card);
	const [status, result] = await snooze(card);
	assert.equal(status, 200, JSON.stringify(result));
	assert.equal(
		(
			await save(caller, "home/marks", {
				idempotency_key: randomUUID(),
				item_id: card.item_id,
				base_version: result.base_version,
				action: "unsnooze",
			})
		)[0],
		200,
	);

	const inbox = await inboxCards();
	assert.ok(!inbox.some(({ item_id }) => item_id === hiddenItemId));
	const flatCard = inbox.find(({ item_id }) => item_id === itemId);
	assert.ok(flatCard);
	const [flatStatus, flatResult] = await snooze(flatCard);
	assert.equal(flatStatus, 200, JSON.stringify(flatResult));
}

test("drops a reply and both exact filing members atomically, replays, and preserves source links", async () => {
	const first = await mail();
	const second = await mail(first.thread, "", "11:00");
	const filingIds = [
		await proposal(first.id, "file_to_deal"),
		await proposal(second.id, "file_to_deal"),
	].sort();
	const body = await intent(first.draft);
	assert.deepEqual(
		body.proposals.map(({ id }) => id),
		filingIds,
	);
	const [status, result] = await save(caller, endpoint, body);
	assert.equal(status, 200, JSON.stringify(result));
	assert.deepEqual(result, {
		ok: true,
		card_id: body.card_id,
		item_id: body.item_id,
		dropped: { draft_id: first.draft, proposal_ids: filingIds },
	});
	assert.deepEqual(await save(caller, endpoint, body), [
		200,
		{ ...result, replayed: true },
	]);
	const [changed, refusal] = await save(caller, endpoint, {
		...body,
		reason: "Already handled",
	});
	assert.equal(changed, 409);
	assert.equal(refusal.error, "key_reuse");
	for (const row of await statuses([first.draft, ...filingIds])) {
		assert.equal(row.status, "dismissed");
		assert.equal(
			row.dismiss_reason,
			row.id === first.draft ? "Dropped without a reason" : null,
		);
	}
	const dashboard = await request(
		caller,
		"home/inbox?view=dashboard&contract=home-inbox.v6",
		{ method: "GET" },
		{},
	);
	assert.equal(dashboard.status, 200);
	assert.ok(!(await dashboard.text()).includes(body.card_id));
	const links = await db.query(
		"select activity_id from activity_about where activity_id = any($1) and party_id = $2",
		[[first.id, second.id], contact],
	);
	assert.equal(links.rowCount, 2);
});

test("rejects an incomplete, injected, stale, or inaccessible target without changing any member", async () => {
	const email = await mail();
	const step = await proposal(email.id, "next_step");
	const filing = await proposal(email.id, "file_to_deal");
	const body = await intent(email.draft);
	const before = await statuses([email.draft, step, filing]);
	const last = body.proposals.at(-1);
	assert.ok(last);
	for (const proposals of [
		body.proposals.slice(0, -1),
		[...body.proposals.slice(0, -1), { ...last, routing_revision: "99" }],
		[...body.proposals.slice(0, -1), { ...last, id: randomUUID() }].sort(
			(a, b) => a.id.localeCompare(b.id),
		),
	]) {
		const [status, result] = await save(caller, endpoint, {
			...body,
			proposals,
		});
		assert.equal(status, 409, JSON.stringify(result));
		assert.equal(result.error, "version_conflict");
		assert.deepEqual(await statuses([email.draft, step, filing]), before);
	}
	assert.equal((await save({ user: "partner_b" }, endpoint, body))[0], 404);
	assert.equal((await save(caller, `${endpoint}?cover=other`, body))[0], 403);
	assert.equal(
		(await save(caller, endpoint, { ...body, proposals: [last, last] }))[0],
		400,
	);
	assert.equal(
		(await save(caller, endpoint, { ...body, extra: true }))[0],
		400,
	);
	const [status, result] = await save(caller, endpoint, {
		...body,
		reason: " Already handled ",
	});
	assert.equal(status, 200, JSON.stringify(result));
	assert.ok(
		(await statuses([email.draft, step, filing])).every(
			(row) => row.dismiss_reason === "Already handled",
		),
	);
});

test("dropping the conversation's draft does not revive an older draft or its dismissal", async () => {
	const first = await mail();
	const old = await intent(first.draft);
	const hidden = await statuses([first.draft]);
	const second = await mail(first.thread, randomUUID(), "11:00");
	assert.equal((await save(caller, endpoint, old))[0], 409);
	const fresh = await intent(second.draft);
	assert.equal((await save(caller, endpoint, fresh))[0], 200);
	const visible = (await dashboardCards()).filter(
		({ card_id }) => card_id === old.card_id,
	);
	const [stale, refusal] = await save(caller, endpoint, {
		...old,
		idempotency_key: randomUUID(),
	});
	assert.deepEqual(
		{ items: visible.map(({ item_id }) => item_id), stale },
		{ items: [], stale: 409 },
	);
	assert.equal(refusal.error, "version_conflict");
	assert.deepEqual(await statuses([first.draft]), hidden);
	assert.equal((await statuses([second.draft]))[0]?.status, "dismissed");

	const unrelated = await mail();
	assert.equal((await linkedCard(old.item_id)).item_id, old.item_id);
	await snoozeInBothViews(`reply_draft:${unrelated.draft}`, old.item_id);

	const later = await mail(first.thread, randomUUID(), "10:30");
	assert.ok(
		(await dashboardCards()).some(
			({ item_id }) => item_id === `reply_draft:${later.draft}`,
		),
	);
	assert.equal(
		(await save(caller, endpoint, await intent(later.draft)))[0],
		200,
	);
	assert.deepEqual(await statuses([first.draft]), hidden);
});

for (const timing of ["delayed", "new"]) {
	test(`opens and snoozes a ${timing} filing after dropping the conversation's draft`, async () => {
		const older = await mail();
		const newer = await mail(older.thread, randomUUID(), "11:00");
		const held =
			timing === "delayed" ? await proposal(newer.id, "file_to_deal") : null;
		if (held) {
			await db.query(
				`insert into attention_release_assignment (recipient_id, source_kind, source_id, tier, release_at)
				values ($1, 'proposal', $2, 2, '2999-01-01')`,
				[partner, held],
			);
		}
		assert.equal(
			(await save(caller, endpoint, await intent(newer.draft)))[0],
			200,
		);
		if (held) {
			await db.query(
				`update attention_release_assignment set release_at = '2026-01-01'
				where recipient_id = $1 and source_kind = 'proposal' and source_id = $2`,
				[partner, held],
			);
		}
		const filing = held ?? (await proposal(newer.id, "file_to_deal"));
		const itemId = `suggestion:${filing}`;
		assert.equal((await linkedCard(itemId)).item_id, itemId);
		await snoozeInBothViews(itemId, `reply_draft:${older.draft}`);
	});
}

test("snoozes a fresh draft created on earlier mail after dropping the conversation's draft", async () => {
	const older = await mail();
	const newer = await mail(older.thread, randomUUID(), "11:00");
	assert.equal(
		(await save(caller, endpoint, await intent(newer.draft)))[0],
		200,
	);
	const fresh = await mail(older.thread, randomUUID(), "09:00");
	await snoozeInBothViews(
		`reply_draft:${fresh.draft}`,
		`reply_draft:${older.draft}`,
	);
});

test("drops one call decision and all its eligible same-person step copies", async () => {
	const call = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system'; set local engine.user_id = '${partner}';
		insert into activity (id, kind, happened_at) values ('${call}', 'call', '2026-01-02T10:00:00Z');
		insert into activity_about (activity_id, deal_id) values ('${call}', '${deal}');
		insert into activity_about (activity_id, party_id) values ('${call}', '${contact}'); commit;`);
	const ids = [
		await proposal(call, "next_step", "call"),
		await proposal(call, "next_step", "call", "Review the plans"),
	].sort();
	const [first, second] = ids;
	assert.ok(first && second);
	const body = await intent(first).catch(() => intent(second));
	assert.equal(body.proposals.length, 1);
	const [status, result] = await save(caller, endpoint, {
		...body,
		reason: "Duplicate",
	});
	assert.equal(status, 200, JSON.stringify(result));
	assert.deepEqual(result.dropped, { draft_id: null, proposal_ids: ids });
	assert.ok((await statuses(ids)).every((row) => row.status === "dismissed"));
});

async function docStep(email: string, when: string, what: string) {
	const id = randomUUID();
	await db.query(`begin; set local engine.job = 'doc_work';
		insert into proposal (id, kind, activity_id, activity_kind, deal_id, owner_party_id, what, evidence, proposed_by_job, created_at)
		values ('${id}', 'next_step', '${email}', 'email', '${deal}', '${partner}', '${what.replaceAll("'", "''")}', 'Please review the plans.', 'doc_work', '${when}');
		commit;`);
	return id;
}

test("replacing a suggestion leaves the same deal's other threads pending", async () => {
	const { id: email } = await mail(randomUUID(), "");
	const older = await docStep(
		email,
		"2026-01-03T10:00Z",
		"About the plans: check in",
	);
	const followUp = await docStep(
		email,
		"2026-01-04T10:00Z",
		"Follow up on the plans",
	);
	const others = [
		await docStep(
			(await mail(randomUUID(), "")).id,
			"2026-01-03T10:00Z",
			"Send the signed LOI",
		),
		await docStep(
			(await mail(randomUUID(), "")).id,
			"2026-01-03T10:00Z",
			"Do not send the signed LOI",
		),
	];
	const shown = (await intent(followUp)).proposals.map(({ id }) => id);
	assert.deepEqual(shown, [followUp]);
	const [status, result] = await save(
		caller,
		`proposals/${followUp}/decision`,
		{ idempotency_key: randomUUID(), decision: "dismiss" },
	);
	assert.equal(status, 200, JSON.stringify(result));
	const pending = (await statuses([older, followUp, ...others]))
		.filter((row) => row.status === "pending")
		.map(({ id }) => id);
	assert.deepEqual(pending.sort(), others.sort());
});

test("a fresh suggestion replaces even differently worded requests on one deal thread", async () => {
	const { id: email } = await mail(randomUUID(), "");
	const step = (what: string, when = "2026-01-03T10:00Z") =>
		docStep(email, when, what);
	const reworded = [
		await step("Check in with Casey regarding the plans"),
		await step("Circle back with Casey about the plans"),
		await step("Touch base with Casey on our plan"),
	];
	const plans = await step(
		"Follow up with Casey on the plans",
		"2026-01-05T10:00Z",
	);
	const others = [
		await step("Respond to Casey about the tour"),
		await step("Follow up with Casey for the signed LOI"),
		await step("Reply to Casey on the tour", "2026-01-04T10:00Z"),
		await step("Follow up with Dana on the plans"),
	];
	const last = others.at(-1);
	assert.ok(last);
	assert.deepEqual(
		(await intent(last)).proposals.map(({ id }) => id),
		[last],
	);
	const [status, result] = await save(caller, `proposals/${last}/decision`, {
		idempotency_key: randomUUID(),
		decision: "dismiss",
	});
	assert.equal(status, 200, JSON.stringify(result));
	for (const row of await statuses([...reworded, plans, ...others]))
		assert.equal(row.status, row.id === last ? "dismissed" : "withdrawn");
});

test("drops Doc's repeated deal follow-ups on one email thread as one decision", async () => {
	const { id: email } = await mail(randomUUID(), "");
	const older = await docStep(
		email,
		"2026-01-03T10:00Z",
		"Following up on the plan",
	);
	const newer = await docStep(
		email,
		"2026-01-04T10:00Z",
		"Example Deal: follow up on the plans",
	);
	const body = await intent(newer);
	assert.deepEqual(
		body.proposals.map(({ id }) => id),
		[newer],
	);
	const [status, result] = await save(caller, endpoint, {
		...body,
		reason: "Duplicate",
	});
	assert.equal(status, 200, JSON.stringify(result));
	assert.deepEqual(result.dropped, {
		draft_id: null,
		proposal_ids: [newer],
	});
	assert.equal((await statuses([older]))[0]?.status, "withdrawn");
	assert.equal((await statuses([newer]))[0]?.status, "dismissed");
});

test("drops the projected filing remainder and leaves an exact private draft withdrawal intact", async () => {
	const email = await mail();
	const filing = await proposal(email.id, "file_to_deal");
	const body = await intent(email.draft);
	const coveredDeal = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal (id, name, owner_user_id) values ('${coveredDeal}', 'Example Covered Deal', '${partner}');
		insert into activity_about (activity_id, deal_id) values ('${email.id}', '${coveredDeal}');
		set local engine.job = 'mail_capture'; set local engine.user_id = '${partner}';
		insert into doc_deal_decision (owner_user_id, activity_id, deal_id, reply_id, basis_hash)
			values ('${partner}', '${email.id}', '${coveredDeal}', '${email.draft}', repeat('a', 64));
		commit;`);
	assert.equal((await save(caller, endpoint, body))[0], 409);
	const [status, result] = await save(caller, endpoint, {
		...body,
		item_id: `suggestion:${filing}`,
		draft: null,
	});
	assert.equal(status, 200, JSON.stringify(result));
	assert.deepEqual(result.dropped, { draft_id: null, proposal_ids: [filing] });
	assert.equal((await statuses([email.draft]))[0]?.status, "pending");
});

test("a filing drop preserves a later release, including a second question on the same email", async () => {
	const email = await mail();
	const filing = await proposal(email.id, "file_to_deal");
	const held = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system'; set local engine.user_id = '${partner}';
		insert into proposal (id, kind, activity_id, activity_kind, proposed_by_job, evidence)
			values ('${held}', 'possible_new_deal', '${email.id}', 'email', 'old_system', 'Another question');
		commit;`);
	const stale = await intent(email.draft);
	await db.query(
		`insert into attention_release_assignment (recipient_id, source_kind, source_id, tier, release_at)
		values ($1, 'proposal', $2, 2, now() + interval '1 day')`,
		[partner, held],
	);
	assert.equal((await save(caller, endpoint, stale))[0], 409);
	const fresh = await intent(email.draft);
	assert.deepEqual(
		fresh.proposals.map(({ id }) => id),
		[filing],
	);
	const [status, result] = await save(caller, endpoint, fresh);
	assert.equal(status, 200, JSON.stringify(result));
	assert.equal((await statuses([held]))[0]?.status, "pending");
});

test("a concurrent send approval wins before the locked card recheck and leaves its suggestions pending", async () => {
	const email = await mail();
	const filing = await proposal(email.id, "file_to_deal");
	const body = await intent(email.draft);
	await db.query(`begin; set local engine.user_id = '${partner}';
		select from reply_draft where id = '${email.draft}' for update;`);
	const dropping = save(caller, endpoint, body);
	try {
		assert.ok(await blockedBy(db, dropping));
		await db.query(`update reply_draft set status = 'approved', to_address = 'casey@example.test', cc_address = 'copy@example.test'
			where id = '${email.draft}'; commit;`);
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
	const [status, result] = await dropping;
	assert.equal(status, 409, JSON.stringify(result));
	assert.equal((await statuses([filing]))[0]?.status, "pending");
	assert.equal((await statuses([email.draft]))[0]?.status, "approved");
});

test("a handoff conflicts with the original holder's intent and leaves the recipient's filing pending", async () => {
	const email = await mail();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into email_mailbox (activity_id, user_id) values ('${email.id}', '${other}');
		commit;`);
	const filing = await proposal(email.id, "file_to_deal");
	const body = await intent(email.draft);
	const [handed, handoff] = await save(caller, "home/handoff", {
		idempotency_key: randomUUID(),
		proposal_id: filing,
		expected_ball_user_id: partner,
		expected_routing_revision: "0",
		recipient_id: other,
	});
	assert.equal(handed, 200, JSON.stringify(handoff));
	const [status, result] = await save(caller, endpoint, body);
	assert.equal(status, 409, JSON.stringify(result));
	assert.ok(
		(await statuses([email.draft, filing])).every(
			(row) => row.status === "pending",
		),
	);
});

test("Not mine saves the exclusion rule in the same idempotent drop, and a refused rule drops nothing", async () => {
	const email = await mail();
	const step = await proposal(email.id, "next_step");
	const body = await intent(email.draft);
	const before = await statuses([email.draft, step]);
	const [refused, refusal] = await save(caller, endpoint, {
		...body,
		remember: { scope: "deal", match_value: randomUUID() },
	});
	assert.equal(refused, 400, JSON.stringify(refusal));
	assert.deepEqual(refusal.fields, ["remember"]);
	assert.deepEqual(await statuses([email.draft, step]), before);

	const remembered = {
		...body,
		idempotency_key: randomUUID(),
		reason: "Handled by Blair",
		remember: { scope: "sender_email", match_value: "casey@example.test" },
	};
	const [status, result] = await save(caller, endpoint, remembered);
	assert.equal(status, 200, JSON.stringify(result));
	assert.ok(
		(await statuses([email.draft, step])).every(
			(row) => row.status === "dismissed",
		),
	);
	const { rows } = await db.query(
		"select id, owner_user_id, scope, match_value, reason, source_card_id from doc_exclusion_rule where revoked_at is null",
	);
	assert.deepEqual(rows, [
		{
			id: result.exclusion_rule_id,
			owner_user_id: partner,
			scope: "sender_email",
			match_value: "casey@example.test",
			reason: "Handled by Blair",
			source_card_id: body.card_id,
		},
	]);
	assert.deepEqual(await save(caller, endpoint, remembered), [
		200,
		{ ...result, replayed: true },
	]);
	const plain = await save(caller, endpoint, {
		...remembered,
		remember: null,
	});
	assert.equal(plain[1].error, "key_reuse");
});
