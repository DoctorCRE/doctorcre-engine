import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { readReleasedAttention } from "./attention-sweeps.ts";
import { readHomeReviewCards } from "./home-inbox-review.ts";
import type { NoticeInput } from "./live/core.ts";
import type { LiveChannelBinding } from "./live/session.ts";
import { nextPartnerRead } from "./next-connection.ts";
import { isArguments } from "./save-door.ts";
import { doorTest } from "./test-door.ts";
import { blockedBy } from "./test-lock.ts";

const { db, request, save, setup, cleanup, readerUrl } = doorTest();
const a = "00000000-0000-4000-8000-000000000001";
const b = "00000000-0000-4000-8000-000000000002";
const outsider = "00000000-0000-4000-8000-000000000003";
const aUser = { user: "partner_a" };
const bUser = { user: "partner_b" };
const mailJob = { job: "mail_capture", for_user: aUser.user };
const seenAt = "2026-01-10 15:05:00+00";

before(async () => {
	await setup();
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${a}', 'person', 'Example A'), ('${b}', 'person', 'Example B'),
			('${outsider}', 'person', 'Example Outsider');
		insert into app_user (id, slug, is_account_partner) values
			('${a}', 'partner_a', true), ('${b}', 'partner_b', true), ('${outsider}', 'example', default);
		insert into party_email (party_id, address, label) values
			('${a}', 'a@example.test', 'work'), ('${a}', 'alias-a@example.test', 'work'),
			('${b}', 'b@example.test', 'work');
		insert into todo values ('example_check', 'partner_checked');
		commit;
	`);
});
after(cleanup);

type RoutingRequest = {
	proposal_id: string;
	expected_ball_user_id: string;
	expected_routing_revision: string;
	recipient_id: string;
	idempotency_key: string;
};

function transfer(
	proposal_id: string,
	from = a,
	revision = "0",
): RoutingRequest {
	return {
		proposal_id,
		expected_ball_user_id: from,
		expected_routing_revision: revision,
		recipient_id: from === a ? b : a,
		idempotency_key: randomUUID(),
	};
}

async function handoff(
	user: string | undefined,
	args: Partial<RoutingRequest>,
	proof?: Record<string, string>,
	live?: LiveChannelBinding,
) {
	const response = await request(
		{ user: user ?? aUser.user },
		"home/handoff",
		{
			method: "POST",
			headers: user === undefined ? { Cookie: "" } : (proof ?? {}),
			body: JSON.stringify(args),
		},
		{ LIVE_CHANNEL: live },
	);
	const body: Record<string, unknown> = await response.json();
	return [response.status, body] as const;
}

async function deal(owner = a) {
	const id = randomUUID();
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into deal (id, name, owner_user_id) select $1::uuid, 'Example Deal ' || $1::uuid::text, $2 from stamp`,
		[id, owner],
	);
	return id;
}

async function mail({
	mailboxes = [a, b],
	to = [],
	cc = [],
	thread,
}: {
	mailboxes?: string[];
	to?: string[];
	cc?: string[];
	thread?: string;
} = {}) {
	const id = randomUUID();
	await db.query("begin");
	try {
		await db.query(
			`set local engine.job = 'mail_capture'; set local engine.user_id = '${a}'`,
		);
		await db.query(
			`insert into activity (id, kind, happened_at) values ($1, 'email', '2026-01-10T15:00:00Z')`,
			[id],
		);
		await db.query(
			`insert into email (activity_id, message_id, sender, subject, body, conversation_id)
			values ($1, $2, 'sender@example.test', 'Example plans', 'Please send the plans.', $3)`,
			[id, `${id}@example.test`, thread ?? id],
		);
		await db.query(
			`insert into activity_about (activity_id, party_id) values ($1, $2)`,
			[id, outsider],
		);
		await db.query(
			`insert into email_mailbox (activity_id, user_id)
			select $1, unnest($2::uuid[])`,
			[id, mailboxes],
		);
		await db.query(
			`insert into email_recipient (activity_id, position, address, kind)
			select $1, position - 1, address, case when position <= cardinality($2::text[]) then 'to' else 'cc' end
			from unnest($2::text[] || $3::text[]) with ordinality as recipients(address, position)`,
			[id, to, cc],
		);
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
	return id;
}

async function proposal(activity_id: string, args: object = {}) {
	const [status, body] = await save(mailJob, "proposals", {
		idempotency_key: randomUUID(),
		activity_id,
		kind: "possible_new_deal",
		evidence: "Please send the plans.",
		...args,
	});
	assert.equal(status, 201, JSON.stringify(body));
	const id = body.proposal_id;
	assert.ok(typeof id === "string");
	return id;
}

async function snapshot(id: string) {
	const {
		rows: [proposal],
	} = await db.query<{
		status: string;
		ball_user_id: string | null;
		routing_revision: string;
	}>(
		`select status, ball_user_id, routing_revision::text from proposal where id = $1`,
		[id],
	);
	assert.ok(proposal);
	const { rows: asks } = await db.query<{
		id: string;
		recipient_id: string;
		first_read_at: string | null;
		resolved_at: string | null;
		target_kind: string;
		deal_id: string | null;
		party_id: string | null;
		note_id: string | null;
		step_id: string | null;
	}>(
		`select id, recipient_id, first_read_at::text, resolved_at::text, target_kind,
		deal_id, party_id, note_id, step_id
		from partner_ask where proposal_id = $1 order by created_at, id`,
		[id],
	);
	return { proposal, asks };
}

async function receiptExists(key: string) {
	return (
		(
			await db.query("select 1 from save_receipt where idempotency_key = $1", [
				key,
			])
		).rowCount !== 0
	);
}

const read = (user: string, id: string) =>
	save({ user }, `proposals/${id}`, {}, "GET");
const decide = (
	id: string,
	decision: "accept" | "dismiss",
	user = bUser,
	args = {},
) =>
	save(user, `proposals/${id}/decision`, {
		idempotency_key: randomUUID(),
		decision,
		...args,
	});

async function markAskRead(id: unknown) {
	await db.query(`update partner_ask set first_read_at = $2 where id = $1`, [
		id,
		seenAt,
	]);
}

async function failAskWrite(operation: "insert" | "update", id: string) {
	await db.query(`
		create function fail_test_ask_write() returns trigger language plpgsql as $$
		begin
			if new.proposal_id = '${id}' then
				raise check_violation using constraint = 'example_ask_write_failure';
			end if;
			return new;
		end $$;
		create trigger fail_test_ask_write before ${operation} on partner_ask
			for each row execute function fail_test_ask_write();
	`);
	return () =>
		db.query(
			"drop trigger fail_test_ask_write on partner_ask; drop function fail_test_ask_write()",
		);
}

test("initial routes use the Deal owner, an explicit assignee, and a sole To partner across aliases", async () => {
	const target = await deal(b);
	const source = await mail({
		to: ["a@example.test", "alias-a@example.test"],
		cc: ["b@example.test"],
	});
	const owned = await proposal(source, {
		kind: "file_to_deal",
		deal_id: target,
	});
	const explicit = await proposal(source, {
		kind: "next_step",
		deal_id: target,
		owner_party_id: a,
		what: "Send the plan.",
	});
	const unfiled = await proposal(source);
	for (const [id, holder, name, user] of [
		[owned, b, "Example B", bUser.user],
		[explicit, a, "Example A", aUser.user],
		[unfiled, a, "Example A", aUser.user],
	] as const) {
		assert.deepEqual(await snapshot(id), {
			proposal: {
				status: "pending",
				ball_user_id: holder,
				routing_revision: "0",
			},
			asks: [],
		});
		assert.partialDeepStrictEqual(await read(user, id), [
			200,
			{
				proposal_id: id,
				ball_user_id: holder,
				ball_display_name: name,
				routing_revision: "0",
			},
		]);
		assert.partialDeepStrictEqual(
			await read(user === aUser.user ? bUser.user : aUser.user, id),
			[404, { error: "not_found" }],
		);
	}
});

test("proposal ball handoff releases immediately by default and holds only when the recipient opted into sweeps", async () => {
	const defaultMail = await mail({ to: ["b@example.test", "a@example.test"] });
	const defaultProp = await proposal(defaultMail);
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true),
			set_config('engine.attention_sweep_holds', 'on', true))
		delete from email_mailbox using stamp where activity_id = $1 and user_id = $2`,
		[defaultMail, a],
	);
	const { rows: defaultRows } = await db.query<{
		recipient_id: string;
		release_at: string | null;
	}>(
		`select recipient_id, release_at::text
		from attention_release_assignment where source_kind = 'proposal' and source_id = $1 order by recipient_id`,
		[defaultProp],
	);
	assert.deepEqual(defaultRows, [
		{ recipient_id: a, release_at: null },
		{ recipient_id: b, release_at: null },
	]);
	const bReleased = await nextPartnerRead(readerUrl, bUser.user, (tx, id) => {
		assert.ok(id);
		return readReleasedAttention(tx, id, new Date().toISOString(), 2);
	});
	assert.deepEqual(
		bReleased
			.filter((row) => row.source_id === defaultProp)
			.map(({ release_at, unseen }) => ({ release_at, unseen })),
		[{ release_at: null, unseen: true }],
	);

	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into user_preference (user_id, time_zone, sweep_holds_enabled)
		select $1, 'America/Chicago', true from stamp
		on conflict (user_id) do update set sweep_holds_enabled = true`,
		[b],
	);
	try {
		const heldMail = await mail({ to: ["b@example.test", "a@example.test"] });
		const heldProp = await proposal(heldMail);
		await db.query(
			`with stamp as (select set_config('engine.job', 'old_system', true),
				set_config('engine.attention_sweep_holds', 'on', true))
			delete from email_mailbox using stamp where activity_id = $1 and user_id = $2`,
			[heldMail, a],
		);
		const { rows: heldRows } = await db.query<{
			recipient_id: string;
			scheduled: boolean;
		}>(
			`select recipient_id, release_at is not null as scheduled
			from attention_release_assignment where source_kind = 'proposal' and source_id = $1 order by recipient_id`,
			[heldProp],
		);
		assert.deepEqual(heldRows, [
			{ recipient_id: a, scheduled: false },
			{ recipient_id: b, scheduled: true },
		]);
	} finally {
		await db.query(
			`with stamp as (select set_config('engine.job', 'old_system', true))
			update user_preference set sweep_holds_enabled = false from stamp where user_id = $1`,
			[b],
		);
	}
});

test("fallback uses the smallest authorized UUID and current access even after a mailbox is removed", async () => {
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into user_preference (user_id, time_zone, sweep_holds_enabled)
		select id, 'America/Chicago', true from unnest($1::uuid[]) id cross join stamp
		on conflict (user_id) do update set sweep_holds_enabled = true`,
		[[a, b]],
	);
	try {
		const shared = await mail({ to: ["b@example.test", "a@example.test"] });
		const privateMail = await mail({ to: ["b@example.test"], mailboxes: [a] });
		const hidden = await mail({
			to: ["b@example.test"],
			mailboxes: [outsider],
		});
		const ambiguous = await proposal(shared);
		const privateProposal = await proposal(privateMail, {
			deal_id: await deal(b),
			kind: "file_to_deal",
		});
		const unavailable = await proposal(hidden);
		assert.equal((await snapshot(ambiguous)).proposal.ball_user_id, a);
		assert.equal((await snapshot(privateProposal)).proposal.ball_user_id, a);
		assert.equal((await snapshot(unavailable)).proposal.ball_user_id, null);
		for (const user of [aUser.user, bUser.user, "example"]) {
			assert.equal((await read(user, unavailable))[0], 404);
		}
		await db.query(
			`with stamp as (select set_config('engine.job', 'old_system', true),
				set_config('engine.attention_sweep_holds', 'on', true))
			delete from email_mailbox using stamp where activity_id = $1 and user_id = $2`,
			[shared, a],
		);
		assert.equal((await read(aUser.user, ambiguous))[0], 404);
		assert.partialDeepStrictEqual(await read(bUser.user, ambiguous), [
			200,
			{
				ball_user_id: b,
				routing_revision: "1",
			},
		]);
		await db.query(
			`with stamp as (select set_config('engine.job', 'old_system', true))
			delete from email_mailbox using stamp where activity_id = $1`,
			[shared],
		);
		assert.equal((await read(bUser.user, ambiguous))[0], 404);
		assert.partialDeepStrictEqual((await snapshot(ambiguous)).proposal, {
			ball_user_id: null,
			routing_revision: "2",
		});
		await db.query(
			`with stamp as (select set_config('engine.job', 'mail_capture', true))
			insert into email_mailbox (activity_id, user_id) select $1, $2 from stamp`,
			[shared, a],
		);
		assert.partialDeepStrictEqual((await snapshot(ambiguous)).proposal, {
			ball_user_id: a,
			routing_revision: "3",
		});
		assert.partialDeepStrictEqual(await read(aUser.user, ambiguous), [
			200,
			{ ball_user_id: a, routing_revision: "3" },
		]);
		const { rows } = await db.query(
			`select recipient_id, release_at is not null as scheduled
			from attention_release_assignment where source_kind = 'proposal' and source_id = $1 order by recipient_id`,
			[ambiguous],
		);
		assert.deepEqual(rows, [
			{ recipient_id: a, scheduled: true },
			{ recipient_id: b, scheduled: true },
		]);
	} finally {
		await db.query(
			`with stamp as (select set_config('engine.job', 'old_system', true))
			update user_preference set sweep_holds_enabled = false from stamp where user_id = any($1::uuid[])`,
			[[a, b]],
		);
	}
});

test("handoff preserves Deal ownership, replays exactly, and rejects ABA after a return handoff", async () => {
	const target = await deal();
	const id = await proposal(await mail(), {
		deal_id: target,
		kind: "file_to_deal",
	});
	const pings: NoticeInput[] = [];
	const live = {
		getByName: () => ({
			async fetch(request: Request) {
				const { notices } = await request.json<{ notices: NoticeInput[] }>();
				pings.push(...notices.filter(({ topic }) => topic === "partner_ping"));
				return new Response(null, { status: 204 });
			},
		}),
	};
	const firstRequest = transfer(id);
	const first = await handoff(aUser.user, firstRequest, undefined, live);
	assert.equal(first[0], 200, JSON.stringify(first[1]));
	assert.deepEqual(first[1], {
		ok: true,
		proposal_id: id,
		ball_user_id: b,
		partner_ask_id: first[1].partner_ask_id,
		routing_revision: "1",
	});
	assert.equal(typeof first[1].partner_ask_id, "string");
	assert.deepEqual(
		await handoff(aUser.user, firstRequest, undefined, live),
		first,
	);
	assert.deepEqual(pings, [
		{
			topic: "partner_ping",
			id: first[1].partner_ask_id,
			version: null,
			audience: { kind: "user_mac", userId: b },
		},
	]);
	const notice = await request(
		bUser,
		`home/cards/partner_ask:${first[1].partner_ask_id}`,
		{},
		{
			HOME_INBOX_READ_SCHEMA: "next",
		},
	);
	assert.equal(notice.status, 200);
	assert.partialDeepStrictEqual(await notice.json(), {
		proposal_id: id,
		routing_revision: "1",
		partner_ask: {
			source: { kind: "proposal", proposal_id: id },
			first_read_at: null,
		},
	});
	const home = await request(
		bUser,
		"home/inbox?view=dashboard&contract=home-inbox.v6",
		{},
		{
			HOME_INBOX_READ_SCHEMA: "next",
		},
	);
	assert.equal(home.status, 200);
	const dashboard = await home.json<{
		inbox: {
			items: {
				item_id: string;
				proposal_id?: string;
				partner_ask_id?: string;
			}[];
		};
	}>();
	assert.deepEqual(
		dashboard.inbox.items
			.filter(
				(item) =>
					item.proposal_id === id ||
					item.item_id === `partner_ask:${first[1].partner_ask_id}`,
			)
			.map((item) => [item.proposal_id, item.partner_ask_id]),
		[[id, first[1].partner_ask_id]],
	);
	const updates = await request(bUser, "updates?attention_tier=1", {});
	assert.equal(updates.status, 200);
	const feed = await updates.json<{
		updates: { proposal_id?: string; source_id: string }[];
	}>();
	assert.deepEqual(
		feed.updates
			.filter((item) => item.proposal_id === id)
			.map((item) => item.source_id),
		[first[1].partner_ask_id],
	);
	const assigned = await snapshot(id);
	assert.deepEqual(assigned.asks, [
		{
			id: first[1].partner_ask_id,
			recipient_id: b,
			first_read_at: null,
			resolved_at: null,
			target_kind: "deal",
			deal_id: target,
			party_id: null,
			note_id: null,
			step_id: null,
		},
	]);
	assert.deepEqual(await handoff(aUser.user, firstRequest), first);
	assert.deepEqual(await snapshot(id), assigned);
	assert.equal((await read(aUser.user, id))[0], 404);
	assert.partialDeepStrictEqual(await decide(id, "dismiss", aUser), [
		404,
		{ error: "not_found" },
	]);
	assert.partialDeepStrictEqual(await read(bUser.user, id), [
		200,
		{
			ball_user_id: b,
			routing_revision: "1",
			partner_ask_id: first[1].partner_ask_id,
		},
	]);
	assert.deepEqual(
		(await db.query("select owner_user_id from deal where id = $1", [target]))
			.rows,
		[{ owner_user_id: a }],
	);
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		update deal set owner_user_id = $2 from stamp where id = $1`,
		[target, b],
	);
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		update deal set owner_user_id = $2 from stamp where id = $1`,
		[target, a],
	);
	assert.partialDeepStrictEqual(await read(bUser.user, id), [
		200,
		{ ball_user_id: b },
	]);
	await markAskRead(first[1].partner_ask_id);
	const secondRequest = transfer(id, b, "1");
	const second = await handoff(bUser.user, secondRequest);
	assert.partialDeepStrictEqual(second, [
		200,
		{ ball_user_id: a, routing_revision: "2" },
	]);
	const returned = await snapshot(id);
	assert.equal(returned.asks.length, 2);
	const oldAsk = returned.asks.find(
		(ask) => ask.id === first[1].partner_ask_id,
	);
	assert.ok(oldAsk?.resolved_at);
	assert.equal(oldAsk.first_read_at, seenAt);
	assert.equal(oldAsk.recipient_id, b);
	assert.partialDeepStrictEqual(
		returned.asks.find((ask) => ask.id === second[1].partner_ask_id),
		{
			recipient_id: a,
			first_read_at: null,
			resolved_at: null,
		},
	);
	const stale = transfer(id);
	assert.partialDeepStrictEqual(await handoff(aUser.user, stale), [
		409,
		{ error: "handoff_changed" },
	]);
	assert.equal(await receiptExists(stale.idempotency_key), false);
	assert.deepEqual(await handoff(aUser.user, firstRequest), first);
	assert.deepEqual(await handoff(bUser.user, secondRequest), second);
	assert.deepEqual(await snapshot(id), returned);
});

test("missing or malformed revisions, a private recipient, and an unauthenticated caller leave no writes", async () => {
	const id = await proposal(await mail({ mailboxes: [a] }));
	const prior = await snapshot(id);
	const { expected_routing_revision: _, ...oldClient } = transfer(id);
	assert.partialDeepStrictEqual(await handoff(aUser.user, oldClient), [
		400,
		{ error: "missing_required", fields: ["expected_routing_revision"] },
	]);
	for (const expected_routing_revision of [
		"-1",
		"01",
		"9223372036854775808",
		"0.0",
	]) {
		assert.partialDeepStrictEqual(
			await handoff(aUser.user, { ...oldClient, expected_routing_revision }),
			[
				400,
				{ error: "invalid_field_value", fields: ["expected_routing_revision"] },
			],
		);
	}
	assert.partialDeepStrictEqual(await handoff(aUser.user, transfer(id)), [
		404,
		{ error: "not_found" },
	]);
	assert.partialDeepStrictEqual(
		await handoff(aUser.user, transfer(randomUUID())),
		[404, { error: "not_found" }],
	);
	assert.partialDeepStrictEqual(await handoff(bUser.user, transfer(id, b)), [
		404,
		{ error: "not_found" },
	]);
	assert.deepEqual(await handoff(undefined, transfer(id)), [
		401,
		{ error: "unauthorized", state: "sign_in_required" },
	]);
	assert.deepEqual(
		await handoff(aUser.user, transfer(id), { "x-carr-csrf": "invalid" }),
		[403, { error: "forbidden" }],
	);
	assert.partialDeepStrictEqual(await handoff("example", transfer(id)), [
		403,
		{ error: "AUTHORIZATION_REFUSED" },
	]);
	assert.partialDeepStrictEqual(
		await handoff(aUser.user, { ...transfer(id), recipient_id: a }),
		[400, { error: "invalid_field_value", fields: ["recipient_id"] }],
	);
	assert.equal(await receiptExists(oldClient.idempotency_key), false);
	assert.deepEqual(await snapshot(id), prior);
});

test("a proposal-only handoff stores one ask and a failed replacement rolls back its resolution", async (t) => {
	const id = await proposal(await mail());
	const [status, body] = await handoff(aUser.user, transfer(id));
	assert.equal(status, 200, JSON.stringify(body));
	const reviews = (caller: { user: string }) =>
		nextPartnerRead(readerUrl, caller.user, async (tx, userId) => {
			assert.ok(userId);
			return (await readHomeReviewCards(tx, userId, null, true)).filter(
				(card) => "proposal_id" in card && card.proposal_id === id,
			);
		});
	assert.deepEqual(await reviews(aUser), []);
	assert.partialDeepStrictEqual(await reviews(bUser), [
		{
			proposal_id: id,
			ball_user_id: b,
			ball_display_name: "Example B",
			routing_revision: "1",
			partner_ask_id: body.partner_ask_id,
		},
	]);
	const cover = await request(
		aUser,
		"home/inbox?view=dashboard&contract=home-inbox.v6&cover=other",
		{ method: "GET" },
		{ HOME_INBOX_READ_SCHEMA: "next" },
	);
	assert.equal(cover.status, 200);
	const coverPage: unknown = await cover.json();
	assert.ok(isArguments(coverPage));
	assert.partialDeepStrictEqual(coverPage, {
		inbox: { count: 0, items: [] },
		cover: { user_id: b },
	});
	assert.equal(Object.hasOwn(coverPage, "attention_sweep"), false);
	await markAskRead(body.partner_ask_id);
	const prior = await snapshot(id);
	assert.deepEqual(prior.asks, [
		{
			id: body.partner_ask_id,
			recipient_id: b,
			first_read_at: seenAt,
			resolved_at: null,
			target_kind: "proposal",
			deal_id: null,
			party_id: null,
			note_id: null,
			step_id: null,
		},
	]);
	t.after(await failAskWrite("insert", id));
	const retry = transfer(id, b, "1");
	assert.partialDeepStrictEqual(await handoff(bUser.user, retry), [
		422,
		{ rule: "example_ask_write_failure" },
	]);
	assert.deepEqual(await snapshot(id), prior);
	assert.equal(await receiptExists(retry.idempotency_key), false);
});

test("one of two concurrent handoffs wins and acceptance resolves the unread ask", async () => {
	const target = await deal();
	const source = await mail();
	const id = await proposal(source, {
		deal_id: target,
		kind: "file_to_deal",
	});
	const results = await Promise.all([
		handoff(aUser.user, transfer(id)),
		handoff(aUser.user, transfer(id)),
	]);
	assert.deepEqual(results.map(([status]) => status).sort(), [200, 409]);
	assert.equal(
		results.find(([status]) => status === 409)?.[1].error,
		"handoff_changed",
	);
	assert.equal((await snapshot(id)).asks.length, 1);
	const accept = () =>
		decide(id, "accept", bUser, {
			reason: "Confirmed this example filing.",
		});
	const pending = await snapshot(id);
	const clearFailure = await failAskWrite("update", id);
	try {
		assert.partialDeepStrictEqual(await accept(), [
			422,
			{ rule: "example_ask_write_failure" },
		]);
		assert.deepEqual(await snapshot(id), pending);
	} finally {
		await clearFailure();
	}
	await db.query("begin");
	const actions = async () => {
		try {
			await db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
				`email ${source}@example.test`,
			]);
			const accepting = accept();
			assert.ok(await blockedBy(db, accepting));
			const competing = handoff(bUser.user, transfer(id, b, "1"));
			await db.query("commit");
			return await Promise.all([accepting, competing]);
		} finally {
			await db.query("rollback");
		}
	};
	const [accepted, stale] = await actions();
	assert.partialDeepStrictEqual(accepted, [200, { status: "accepted" }]);
	assert.partialDeepStrictEqual(stale, [409, { error: "handoff_changed" }]);
	const settled = await snapshot(id);
	assert.equal(settled.proposal.status, "accepted");
	assert.equal(settled.asks[0]?.recipient_id, b);
	assert.equal(settled.asks[0]?.first_read_at, null);
	assert.ok(settled.asks[0]?.resolved_at);
	assert.equal((await read(bUser.user, id))[0], 404);
	assert.partialDeepStrictEqual(
		await handoff(bUser.user, transfer(id, b, "1")),
		[409, { error: "handoff_changed" }],
	);
	assert.deepEqual(await snapshot(id), settled);
});

test("settling an unread ask clears the badge and revoking source access hides its history", async () => {
	const source = await mail();
	const id = await proposal(source);
	const [status, ask] = await handoff(aUser.user, transfer(id));
	assert.equal(status, 200);
	const direct = `home/cards/partner_ask:${ask.partner_ask_id}`;
	assert.equal(
		(await request(bUser, direct, {}, { HOME_INBOX_READ_SCHEMA: "next" }))
			.status,
		200,
	);
	assert.equal((await decide(id, "dismiss"))[0], 200);
	const settled = await snapshot(id);
	assert.equal(settled.asks[0]?.first_read_at, null);
	assert.ok(settled.asks[0]?.resolved_at);
	const list = (query = "") => request(bUser, `updates?tab=asks${query}`, {});
	const unread = await list("&unread_only=true");
	assert.partialDeepStrictEqual(await unread.json(), {
		unread_count: 0,
		updates: [],
	});
	const history = await list();
	const body = await history.json<{ updates: { source_id: string }[] }>();
	assert.ok(body.updates.some((item) => item.source_id === ask.partner_ask_id));
	await db.query(
		`with stamp as (select set_config('engine.job', 'mail_capture', true))
		delete from email_mailbox using stamp where activity_id = $1 and user_id = $2`,
		[source, b],
	);
	const revoked = await list();
	const filtered = await revoked.json<{ updates: { source_id: string }[] }>();
	assert.ok(
		!filtered.updates.some((item) => item.source_id === ask.partner_ask_id),
	);
	assert.equal(
		(await request(bUser, direct, {}, { HOME_INBOX_READ_SCHEMA: "next" }))
			.status,
		404,
	);
	assert.deepEqual(await snapshot(id), settled);
});

test("dismissal rolls back with an ask resolution failure and then preserves the read history", async () => {
	const id = await proposal(await mail());
	const [status, body] = await handoff(aUser.user, transfer(id));
	assert.equal(status, 200, JSON.stringify(body));
	await markAskRead(body.partner_ask_id);
	const prior = await snapshot(id);
	const clearFailure = await failAskWrite("update", id);
	try {
		assert.partialDeepStrictEqual(await decide(id, "dismiss"), [
			422,
			{ rule: "example_ask_write_failure" },
		]);
		assert.deepEqual(await snapshot(id), prior);
	} finally {
		await clearFailure();
	}
	assert.partialDeepStrictEqual(await decide(id, "dismiss"), [
		200,
		{ status: "dismissed" },
	]);
	const settled = await snapshot(id);
	assert.equal(settled.asks[0]?.recipient_id, b);
	assert.equal(settled.asks[0]?.first_read_at, seenAt);
	assert.ok(settled.asks[0]?.resolved_at);
});

test("a grouped filing leaves both siblings and their open asks with the other holder", async () => {
	const thread = randomUUID();
	const source = await mail({ thread });
	const target = await deal();
	const clicked = await proposal(source, {
		kind: "file_to_deal",
		deal_id: target,
	});
	const siblings = [
		await proposal(source),
		await proposal(await mail({ thread }), {
			kind: "file_to_deal",
			deal_id: target,
		}),
	];
	for (const id of siblings) {
		const [status, body] = await handoff(aUser.user, transfer(id));
		assert.equal(status, 200, JSON.stringify(body));
		await markAskRead(body.partner_ask_id);
	}
	const before = await Promise.all(siblings.map(snapshot));
	assert.partialDeepStrictEqual(await decide(clicked, "dismiss", aUser), [
		200,
		{ status: "dismissed" },
	]);
	assert.deepEqual(await Promise.all(siblings.map(snapshot)), before);
	for (const id of siblings) assert.equal((await read(bUser.user, id))[0], 200);
});

test("the workflow job resolves a withdrawn proposal's ask and preserves unrelated asks", async () => {
	const control = await proposal(await mail());
	assert.equal((await handoff(aUser.user, transfer(control)))[0], 200);
	const untouched = await snapshot(control);
	const target = await deal();
	const workflow = randomUUID();
	const note = randomUUID();
	const noteAsk = randomUUID();
	const step = randomUUID();
	const stepAsk = randomUUID();
	await db.query(`
		begin; set local engine.job = 'workflow_suggestions';
		insert into proposal (id, kind, proposed_by_job, deal_id, todo_key, what, evidence)
		values ('${workflow}', 'workflow_step', 'workflow_suggestions', '${target}',
			'example_check', 'Check the plan.', 'Example workflow evidence.');
		set local engine.job = ''; set local engine.user_id = '${a}';
		insert into activity (id, kind, happened_at, summary)
		values ('${note}', 'note', '2026-01-10', 'Example note for the other partner.');
		insert into activity_about (activity_id, deal_id) values ('${note}', '${target}');
		insert into partner_ask (id, author_id, recipient_id, target_kind, deal_id, note_id)
		values ('${noteAsk}', '${a}', '${b}', 'deal', '${target}', '${note}');
		insert into next_step (id, deal_id, owner_party_id, what)
		values ('${step}', '${target}', '${b}', 'Check the example schedule.');
		insert into partner_ask (id, author_id, recipient_id, target_kind, deal_id, step_id, assignment_change_id)
		select '${stepAsk}', '${a}', '${b}', 'deal', '${target}', '${step}', id
		from change where table_name = 'next_step' and action = 'insert'
			and record = jsonb_build_object('id', '${step}'::uuid);
		commit;
	`);
	const [status, body] = await handoff(aUser.user, transfer(workflow));
	assert.equal(status, 200, JSON.stringify(body));
	const pending = await snapshot(workflow);
	const withdraw = () =>
		save({ job: "workflow_suggestions" }, "deals/workflow-suggestions", {
			idempotency_key: randomUUID(),
		});
	const clearFailure = await failAskWrite("update", workflow);
	try {
		assert.partialDeepStrictEqual(await withdraw(), [
			422,
			{ rule: "example_ask_write_failure" },
		]);
		assert.deepEqual(await snapshot(workflow), pending);
	} finally {
		await clearFailure();
	}
	assert.equal((await withdraw())[0], 200);
	const withdrawn = await snapshot(workflow);
	assert.equal(withdrawn.proposal.status, "withdrawn");
	assert.ok(withdrawn.asks[0]?.resolved_at);
	assert.equal(withdrawn.asks[0]?.first_read_at, null);
	assert.equal(withdrawn.asks[0]?.recipient_id, b);
	assert.deepEqual(await snapshot(control), untouched);
	assert.deepEqual(
		(
			await db.query(
				"select note_id, proposal_id, step_id, resolved_at from partner_ask where id = $1",
				[noteAsk],
			)
		).rows,
		[{ note_id: note, proposal_id: null, step_id: null, resolved_at: null }],
	);
	assert.deepEqual(
		(
			await db.query(
				"select note_id, proposal_id, step_id, resolved_at from partner_ask where id = $1",
				[stepAsk],
			)
		).rows,
		[{ note_id: null, proposal_id: null, step_id: step, resolved_at: null }],
	);
});

test("tiered Updates hydrates only released decisions on a shared thread and sends the fallback revision", async (t) => {
	const source = await mail();
	const released = await proposal(source);
	const held = await proposal(source, {
		kind: "next_step",
		what: "Review the example plans",
		deal_id: await deal(),
	});
	const {
		rows: [clock],
	} = await db.query<{ later: Date }>(
		`select now() + interval '1 day' as later`,
	);
	assert.ok(clock);
	await db.query(
		`update attention_release_assignment
		set release_at = case when source_id = $1 then now() - interval '1 minute' else $3 end
		where recipient_id = $4 and source_id in ($1, $2)`,
		[released, held, clock.later, a],
	);
	const updates = async () => {
		const response = await request(aUser, "updates?attention_tier=2", {});
		assert.equal(response.status, 200);
		return response.json<{ updates: Record<string, unknown>[] }>();
	};
	const before = await updates();
	const openCard = before.updates.find((card) => card.source_id === released);
	assert.ok(openCard);
	assert.ok(JSON.stringify(openCard).includes(released));
	assert.ok(!JSON.stringify(openCard).includes(held));
	assert.ok(!before.updates.some((card) => card.source_id === held));
	t.mock.timers.enable({ apis: ["Date"], now: clock.later });
	const after = await updates();
	const pair = after.updates.filter(
		(card) => card.source_id === held || card.source_id === released,
	);
	assert.equal(pair.length, 2);
	const fallback = pair.find((card) => card.kind === "proposal");
	assert.partialDeepStrictEqual(fallback, { routing_revision: "0" });
	const grouped = pair.find((card) => card.kind !== "proposal");
	assert.ok(JSON.stringify(grouped).includes(held));
	assert.ok(JSON.stringify(grouped).includes(released));
});

test("a handed-off deal-filing question the email already answers leaves the recipient's Home and tier-one updates", async () => {
	const target = await deal(b);
	const filed = await mail();
	const answered = await proposal(filed);
	const open = await proposal(await mail());
	const asks: unknown[] = [];
	for (const id of [answered, open]) {
		const [status, body] = await handoff(aUser.user, transfer(id));
		assert.equal(status, 200, JSON.stringify(body));
		asks.push(body.partner_ask_id);
	}
	await db.query(`begin;
		select set_config('engine.job', '', true), set_config('engine.user_id', '${b}', true);
		insert into activity_about (activity_id, deal_id) values ('${filed}', '${target}');
		commit;`);
	assert.equal((await read(bUser.user, answered))[0], 404);
	const home = await request(
		bUser,
		"home/inbox?view=dashboard&contract=home-inbox.v6",
		{},
		{ HOME_INBOX_READ_SCHEMA: "next" },
	);
	assert.equal(home.status, 200);
	const dashboard = await home.json<{
		inbox: { items: { partner_ask_id?: string; item_id: string }[] };
	}>();
	const shown = dashboard.inbox.items.flatMap((item) =>
		asks.filter(
			(ask) =>
				item.partner_ask_id === ask || item.item_id === `partner_ask:${ask}`,
		),
	);
	assert.deepEqual(shown, [asks[1]]);
	const updates = await request(bUser, "updates?attention_tier=1", {});
	const feed = await updates.json<{ updates: { source_id: string }[] }>();
	assert.deepEqual(
		feed.updates
			.map((item) => item.source_id)
			.filter((source) => asks.includes(source)),
		[asks[1]],
	);
});
