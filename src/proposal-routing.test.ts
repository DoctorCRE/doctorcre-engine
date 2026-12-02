import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { doorTest } from "./test-door.ts";

const { db, setup, cleanup, save, request } = doorTest();
const lower = "00000000-0000-4000-8000-000000000001";
const higher = "00000000-0000-4000-8000-000000000002";
const outsider = "00000000-0000-4000-8000-000000000003";
const first = { user: "example-first" };
const second = { user: "example-second" };
const firstAddress = "first@example.test";
const secondAddress = "second@example.test";

before(async () => {
	await setup();
	await db.query(`begin;
		alter table app_user alter column is_account_partner
			set expression as (slug in ('example-first', 'example-second'));
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${higher}', 'person', 'Example Second'),
			('${lower}', 'person', 'Example First'),
			('${outsider}', 'person', 'Example Nonpartner');
		insert into app_user (id, slug) values
			('${higher}', '${second.user}'), ('${lower}', '${first.user}'), ('${outsider}', 'example-nonpartner');
		insert into party_email (party_id, address, label) values
			('${lower}', '${firstAddress}', 'work'), ('${higher}', '${secondAddress}', 'work');
		commit;`);
});
after(async () => {
	await db.query("rollback");
	await cleanup();
});

async function fixture(owner = higher, to?: string, shared = true) {
	const deal = randomUUID();
	const activity = randomUUID();
	const proposal = randomUUID();
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal ${deal}', '${owner}');
		insert into activity (id, kind, happened_at) values ('${activity}', 'email', '2001-02-03T15:00:00Z');
		insert into activity_about (activity_id, deal_id) values ('${activity}', '${deal}');
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${activity}', '${activity}@example.test', 'sender@example.test', 'Example message', 'Please check the plan.');
		insert into email_mailbox (activity_id, user_id) values ('${activity}', '${higher}')${shared ? `, ('${activity}', '${lower}')` : ""};
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what)
			values ('${proposal}', 'next_step', '${activity}', 'email', 'Example evidence', 'old_system', '${deal}', 'Check the plan');
		commit;`);
	if (to) {
		await db.query(
			`with stamp as (select set_config('engine.job', 'old_system', true))
			insert into email_recipient (activity_id, position, address, kind)
			select $1::uuid, 0, $2::email_address, 'to' from stamp
			union all select $1, 1, $3::email_address, 'cc' from stamp`,
			[activity, to, to === firstAddress ? secondAddress : firstAddress],
		);
	}
	return { deal, activity, proposal };
}

const routingPath = (deal: string, proposal: string) =>
	`deals/${deal}/proposals/${proposal}`;
const decide = (
	proposal: string,
	decision: "accept" | "dismiss",
	caller = second,
) =>
	save(caller, `proposals/${proposal}/decision`, {
		idempotency_key: randomUUID(),
		decision,
	});
const homeCard = (caller: typeof first, item: string) =>
	request(
		caller,
		`home/cards/${item}`,
		{ method: "GET" },
		{ HOME_INBOX_READ_SCHEMA: "next" },
	);
const askItem = (ask: unknown) => `partner_ask:${ask}`;
async function homeHasAsk(ask: string) {
	const result = await request(
		second,
		"home/inbox",
		{ method: "GET" },
		{ HOME_INBOX_READ_SCHEMA: "next" },
	);
	assert.equal(result.status, 200);
	const { items } = await result.json<{ items: { item_id: string }[] }>();
	return items.some(({ item_id }) => item_id === `partner_ask:${ask}`);
}

test("routing policy uses the explicit holder, owner, sole To partner, then lowest user ID", async () => {
	for (const { owner, to, override, expected } of [
		{ owner: higher, to: firstAddress, override: lower, expected: lower },
		{ owner: higher, to: firstAddress, override: null, expected: higher },
		{ owner: outsider, to: secondAddress, override: null, expected: higher },
		{ owner: outsider, to: undefined, override: null, expected: lower },
	]) {
		const { deal, activity } = await fixture(owner, to);
		const { rows } = await db.query(
			"select proposal_ball_holder('next_step', $1, $2, $3) as holder",
			[deal, activity, override],
		);
		assert.equal(rows[0].holder, expected);
	}
});

test("a concurrent deal handoff moves the Home proposal and creates one ask", async () => {
	const { deal, proposal } = await fixture();
	const path = routingPath(deal, proposal);
	const [status, routing] = await save(second, `${path}/routing`, {}, "GET");
	assert.equal(status, 200);
	assert.deepEqual(routing, {
		proposal_id: proposal,
		status: "pending",
		ball_user_id: higher,
		routing_revision: 0,
	});
	assert.equal((await save(first, `proposals/${proposal}`, {}, "GET"))[0], 404);
	assert.equal((await decide(proposal, "dismiss", first))[0], 404);
	const body = {
		ball_user_id: lower,
		routing_revision: routing.routing_revision,
	};
	const keys = [randomUUID(), randomUUID()];
	const send = (idempotency_key: string) =>
		save(second, `${path}/handoff`, { ...body, idempotency_key });
	const requests = await Promise.all(
		keys.map(async (key) => ({ key, response: await send(key) })),
	);
	assert.deepEqual(
		requests.map(({ response: [code] }) => code).sort(),
		[200, 409],
	);
	const winner = requests.find(({ response: [code] }) => code === 200);
	const loser = requests.find(({ response: [code] }) => code === 409);
	assert.ok(winner && loser);
	const [, receipt] = winner.response;
	assert.partialDeepStrictEqual(receipt, {
		proposal_id: proposal,
		ball_user_id: lower,
		routing_revision: 1,
	});
	assert.deepEqual(await send(winner.key), [
		200,
		{ ...receipt, replayed: true },
	]);
	assert.partialDeepStrictEqual(loser.response[1], {
		error: "version_conflict",
		current_version: 1,
		ball_user_id: lower,
	});
	const { rows } = await db.query(
		"select id, recipient_id from partner_ask where proposal_id = $1",
		[proposal],
	);
	assert.deepEqual(rows, [{ id: receipt.partner_ask_id, recipient_id: lower }]);
	assert.equal((await homeCard(second, `suggestion:${proposal}`)).status, 404);
	assert.equal((await homeCard(first, `suggestion:${proposal}`)).status, 200);
	const [opened, detail] = await save(
		first,
		`proposals/${proposal}`,
		{},
		"GET",
	);
	assert.equal(opened, 200);
	assert.partialDeepStrictEqual(detail, {
		ball_user_id: lower,
		routing_revision: 1,
	});
	const card = await homeCard(first, askItem(receipt.partner_ask_id));
	assert.equal(card.status, 200);
	assert.partialDeepStrictEqual(await card.json(), {
		partner_ask: { source: { kind: "proposal", proposal_id: proposal } },
	});

	const [returned, next] = await save(first, `${path}/handoff`, {
		idempotency_key: randomUUID(),
		ball_user_id: higher,
		routing_revision: 1,
	});
	assert.equal(returned, 200);
	assert.equal(
		(await homeCard(first, askItem(receipt.partner_ask_id))).status,
		404,
	);
	assert.equal(await homeHasAsk(String(next.partner_ask_id)), true);
	assert.equal((await decide(proposal, "dismiss"))[0], 200);
	assert.equal(await homeHasAsk(String(next.partner_ask_id)), false);
	assert.equal(
		(await homeCard(second, askItem(next.partner_ask_id))).status,
		404,
	);
	assert.equal(
		(
			await db.query(
				"select count(*)::int as count from partner_ask where proposal_id = $1 and cleared_at is not null",
				[proposal],
			)
		).rows[0].count,
		2,
	);

	await assert.rejects(
		db.query(
			"insert into partner_ask (id, author_id, recipient_id, target_kind, deal_id, proposal_id) values (gen_random_uuid(), $1, $2, 'deal', $3, $4)",
			[lower, higher, deal, proposal],
		),
		{ constraint: "partner_ask_pending_proposal" },
	);

	// A handoff cannot give another partner access to a private mailbox source.
	const privateSource = await fixture(higher, undefined, false);
	assert.equal(
		(
			await save(
				second,
				`${routingPath(privateSource.deal, privateSource.proposal)}/handoff`,
				{
					idempotency_key: randomUUID(),
					ball_user_id: lower,
					routing_revision: 0,
				},
			)
		)[0],
		400,
	);
});

test("every proposal exit clears linked asks inside the transaction and leaves unrelated asks open", async () => {
	const { deal, proposal: accepted, activity } = await fixture();
	const dismissed = randomUUID();
	const superseded = randomUUID();
	const withdrawn = randomUUID();
	const completion = randomUUID();
	const step = randomUUID();
	const note = randomUUID();
	const unrelated = randomUUID();
	await db
		.query(`begin;
		select set_config('engine.job', 'old_system', true), set_config('engine.user_id', '${higher}', true);
		insert into activity (id, kind, happened_at, summary) values ('${note}', 'note', '2001-02-03T15:00:00Z', 'Example note');
		insert into activity_about (activity_id, deal_id) values ('${note}', '${deal}');
		insert into next_step (id, deal_id, owner_party_id, what, due_on, call_activity_id) values
			('${step}', '${deal}', '${higher}', 'Example earlier step', '2001-02-01', null);
		insert into proposal (id, kind, activity_id, activity_kind, proposed_by_job, deal_id, what, evidence) values
			('${dismissed}', 'next_step', '${activity}', 'email', 'old_system', '${deal}', 'Read the plan', 'Example evidence'),
			('${superseded}', 'file_to_deal', '${activity}', 'email', 'old_system', '${deal}', null, 'Example evidence');
		insert into proposal (id, kind, activity_id, activity_kind, proposed_by_job, deal_id, next_step_id, evidence)
			values ('${completion}', 'next_step_done', '${note}', 'note', 'old_system', '${deal}', '${step}', 'Example evidence');
		commit;`)
		.catch(async (error: unknown) => {
			await db.query("rollback");
			throw error;
		});
	await db.query(`begin;
		select set_config('engine.job', 'workflow_suggestions', true), set_config('engine.user_id', '', true);
		insert into proposal (id, kind, proposed_by_job, deal_id, what, evidence, todo_key)
			values ('${withdrawn}', 'workflow_step', 'workflow_suggestions', '${deal}', 'Check the plan', 'Example evidence', 'loi_submission');
		commit;`);
	for (const proposal of [
		accepted,
		dismissed,
		superseded,
		withdrawn,
		completion,
	]) {
		await db.query(
			"insert into partner_ask (id, author_id, recipient_id, target_kind, deal_id, proposal_id) values (gen_random_uuid(), $1, $2, 'deal', $3, $4)",
			[lower, higher, deal, proposal],
		);
	}
	await db.query(
		"insert into partner_ask (id, author_id, recipient_id, target_kind, deal_id, note_id) values ($1, $2, $3, 'deal', $4, $5)",
		[unrelated, lower, higher, deal, note],
	);

	const cases = [
		{ proposal: completion, status: "accepted", prepare: "" },
		{ proposal: accepted, status: "accepted", prepare: "" },
		{ proposal: dismissed, status: "dismissed", prepare: "" },
		{
			proposal: superseded,
			status: "superseded",
			prepare: `
			insert into proposal (kind, activity_id, activity_kind, proposed_by_job, evidence)
				values ('possible_new_deal', '${activity}', 'email', 'old_system', 'Example evidence');
			select set_config('engine.job', '', true);
			update proposal set status = 'dismissed' where activity_id = '${activity}' and kind = 'possible_new_deal';
		`,
		},
		{
			proposal: withdrawn,
			status: "withdrawn",
			prepare:
				"select set_config('engine.job', 'workflow_suggestions', true), set_config('engine.user_id', '', true);",
		},
	];
	const state = async (proposal: string) => {
		const { rows } = await db.query(
			"select p.status, a.cleared_at is not null as cleared from proposal p join partner_ask a on a.proposal_id = p.id where p.id = $1",
			[proposal],
		);
		return rows[0];
	};
	for (const { proposal, status, prepare } of cases) {
		await db.query("begin");
		try {
			await db.query(
				"select set_config('engine.job', $1, true), set_config('engine.user_id', $2, true)",
				[status === "superseded" ? "old_system" : "", higher],
			);
			if (prepare) await db.query(prepare);
			if (proposal === accepted)
				await db.query(
					"update proposal set status = 'accepted' where id = $1",
					[completion],
				);
			if (status !== "superseded")
				await db.query("update proposal set status = $2 where id = $1", [
					proposal,
					status,
				]);
			assert.deepEqual(await state(proposal), { status, cleared: true });
			assert.equal(
				(
					await db.query("select cleared_at from partner_ask where id = $1", [
						unrelated,
					])
				).rows[0].cleared_at,
				null,
			);
		} finally {
			await db.query("rollback");
		}
		assert.deepEqual(await state(proposal), {
			status: "pending",
			cleared: false,
		});
	}
});
