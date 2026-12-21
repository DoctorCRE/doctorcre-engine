import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { sql, type Transaction } from "kysely";
import { nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { doorTest } from "../test-door.ts";
import type { NoticeInput } from "./core.ts";
import { livePublishContext } from "./publish.ts";
import { eventAudiences, recordTopics } from "./topics.ts";

const { db, setup, cleanup, request, writerUrl } = doorTest();
const partner = "00000000-0000-4000-8000-000000000001";
const firstDeal = "00000000-0000-4000-8000-000000000002";
const secondDeal = "00000000-0000-4000-8000-000000000003";

before(async () => {
	await setup();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values ('${partner}', 'person', 'Example Partner');
		insert into app_user (id, slug) values ('${partner}', 'example-partner');
		insert into role (slug, label) values ('example-contact', 'Example contact');
		insert into document_kind (slug, label) values ('example-file', 'Example file');
		insert into deal (id, name, owner_user_id) values
			('${firstDeal}', 'Example Deal One', '${partner}'),
			('${secondDeal}', 'Example Deal Two', '${partner}');
		commit;`);
});
after(cleanup);

async function dealVersion(deal: string) {
	const {
		rows: [change],
	} = await db.query<{ id: string }>(
		"select max(id) as id from change where table_name = 'deal' and record ->> 'id' = $1",
		[deal],
	);
	assert.ok(change);
	return Number(change.id);
}

test("every table that records a change has a live topic and audience", async () => {
	const { rows } = await db.query<{ name: string }>(`
		select c.relname as name from pg_trigger t
		join pg_class c on c.oid = t.tgrelid
		where t.tgfoid = 'next.record_change()'::regprocedure
			and c.relnamespace = 'next'::regnamespace
	`);
	assert.deepEqual(
		rows.map(({ name }) => name).sort(),
		[...recordTopics.keys()].sort(),
	);
});

function liveCapture() {
	const batches: { notices: NoticeInput[]; phonePushDueAt?: number }[] = [];
	const env = {
		LIVE_CHANNEL: {
			getByName: () => ({
				async fetch(req: Request) {
					batches.push(await req.json<{ notices: NoticeInput[] }>());
					return new Response(null, { status: 204 });
				},
			}),
		},
	};
	return {
		batches,
		save: <T>(run: (tx: Transaction<DB>) => Promise<T>) =>
			livePublishContext.run(env, () =>
				nextTransaction(writerUrl, "save", run),
			),
	};
}

async function insertDeal(tx: Transaction<DB>, id: string) {
	await sql`select set_config('engine.user_id', ${partner}, true)`.execute(tx);
	await sql`insert into deal (id, name, owner_user_id)
		values (${id}, ${`Example ${id}`}, ${partner})`.execute(tx);
}

test("committed changes publish the deal scope available in their audit rows", async () => {
	const live = liveCapture();
	const [step, date, activity, file] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	await live.save(async (tx) => {
		await sql`select set_config('engine.job', 'old_system', true)`.execute(tx);
		await sql`update deal set name = 'Example Scoped Deal' where id = ${firstDeal}`.execute(
			tx,
		);
		await sql`insert into next_step (id, what, deal_id) values (${step}, 'Example next step', ${firstDeal})`.execute(
			tx,
		);
		await sql`insert into critical_date (id, deal_id, kind, due_on, source)
			values (${date}, ${firstDeal}, 'other', '2030-01-01', 'Example source')`.execute(
			tx,
		);
		await sql`insert into deal_party (deal_id, party_id, role)
			values (${secondDeal}, ${partner}, 'example-contact')`.execute(tx);
		await sql`insert into activity (id, kind, happened_at) values (${activity}, 'note', now())`.execute(
			tx,
		);
		await sql`insert into activity_about (activity_id, deal_id) values (${activity}, ${secondDeal})`.execute(
			tx,
		);
		await sql`insert into document (id, name, r2_key) values (${file}, 'Example file', ${file})`.execute(
			tx,
		);
		await sql`insert into commission (deal_id, expected) values (${secondDeal}, 100)`.execute(
			tx,
		);
	});
	await live.save(async (tx) => {
		await sql`select set_config('engine.job', 'old_system', true)`.execute(tx);
		await sql`update next_step set what = 'Example step edit' where id = ${step}`.execute(
			tx,
		);
		await sql`delete from next_step where id = ${step}`.execute(tx);
		await sql`update document set deal_id = ${secondDeal}, kind = 'example-file',
			content_type = 'application/pdf', sha256 = repeat('a', 64), bytes = 1 where id = ${file}`.execute(
			tx,
		);
		await sql`update commission set expected = 200 where deal_id = ${secondDeal}`.execute(
			tx,
		);
	});
	assert.deepEqual(
		live.batches.map(({ notices }) =>
			notices.map(({ topic, id, deal_id }) => [topic, id, deal_id ?? null]),
		),
		[
			[
				["deal", firstDeal, firstDeal],
				["next_step", step, firstDeal],
				["critical_date", date, firstDeal],
				["deal", secondDeal, secondDeal],
				["activity", activity, null],
				["activity", activity, secondDeal],
				["document", file, null],
				["commission", secondDeal, secondDeal],
			],
			[
				["next_step", step, null],
				["next_step", step, firstDeal],
				["document", file, null],
				["commission", secondDeal, secondDeal],
			],
		],
	);
});

test("a released savepoint publishes, while a rolled-back savepoint and a concurrent commit stay out", async () => {
	const [released, rolledBack, concurrent] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	const live = liveCapture();
	await live.save(async (tx) => {
		await sql`savepoint retained`.execute(tx);
		await insertDeal(tx, released);
		await sql`release savepoint retained`.execute(tx);
		await sql`savepoint discarded`.execute(tx);
		await insertDeal(tx, rolledBack);
		await sql`rollback to savepoint discarded`.execute(tx);
		await livePublishContext.run({}, () =>
			nextTransaction(writerUrl, "save", (other) =>
				insertDeal(other, concurrent),
			),
		);
		assert.deepEqual(live.batches, []);
	});
	const notice = {
		topic: "deal",
		id: released,
		version: await dealVersion(released),
		audience: { kind: "tabs" },
	};
	assert.partialDeepStrictEqual(live.batches, [{ notices: [notice] }]);
	assert.ok(typeof live.batches[0]?.phonePushDueAt === "number");
	assert.ok(await dealVersion(concurrent));
	assert.equal(await dealVersion(rolledBack), 0);
});

test("rolling back the outer transaction publishes nothing", async () => {
	const discarded = randomUUID();
	const live = liveCapture();
	await assert.rejects(
		live.save(async (tx) => {
			await insertDeal(tx, discarded);
			throw new Error("Example refusal");
		}),
		/Example refusal/,
	);
	assert.deepEqual(live.batches, []);
	assert.equal(await dealVersion(discarded), 0);
});

test("a deferred constraint that rejects commit publishes nothing", async () => {
	const live = liveCapture();
	await assert.rejects(
		live.save(async (tx) => {
			await sql`select set_config('engine.user_id', ${partner}, true)`.execute(
				tx,
			);
			await sql`insert into tour_plan (deal_id, planned_on) values (${firstDeal}, current_date)`.execute(
				tx,
			);
		}),
		{ constraint: "tour_plan_requires_stop" },
	);
	assert.deepEqual(live.batches, []);
});

test("a preference save names only its partner's tabs", async () => {
	const live = liveCapture();
	await live.save(async (tx) => {
		await sql`select set_config('engine.user_id', ${partner}, true)`.execute(
			tx,
		);
		await sql`insert into user_preference (user_id, time_zone) values (${partner}, 'UTC')`.execute(
			tx,
		);
	});
	assert.partialDeepStrictEqual(live.batches, [
		{
			notices: [
				{
					topic: "user_preference",
					id: partner,
					audience: { kind: "user_tabs", userId: partner },
				},
			],
		},
	]);
});

test("the Doc, partner ping and day topics name their documented audiences", () => {
	assert.deepEqual(eventAudiences.doc_turn(partner), {
		kind: "user_tabs",
		userId: partner,
	});
	assert.deepEqual(eventAudiences.doc_work(partner), {
		kind: "user_mac",
		userId: partner,
	});
	assert.deepEqual(eventAudiences.partner_ping(partner), {
		kind: "user_mac",
		userId: partner,
	});
	assert.deepEqual(eventAudiences.day, { kind: "tabs" });
});

test("a capture meeting without a recording publishes only tab notices", async () => {
	const live = liveCapture();
	const meeting = randomUUID();
	await db.query(
		"insert into job values ('call_capture', 'Example capture') on conflict do nothing",
	);
	await live.save(async (tx) => {
		await sql`select set_config('engine.job', 'call_capture', true)`.execute(
			tx,
		);
		await sql`insert into activity (id, kind, happened_at) values (${meeting}, 'meeting', now())`.execute(
			tx,
		);
	});
	assert.equal(live.batches[0]?.notices.length, 2);
	assert.partialDeepStrictEqual(live.batches, [
		{
			notices: [
				{ topic: "activity", id: meeting, audience: { kind: "tabs" } },
				{ topic: "meeting", id: meeting, audience: { kind: "tabs" } },
			],
		},
	]);
});

test("a pending reply edit stays on tabs and a committed approval also notifies the outbox", async () => {
	const live = liveCapture();
	const email = randomUUID();
	const draft = randomUUID();
	await live.save(async (tx) => {
		await sql`select set_config('engine.job', 'old_system', true)`.execute(tx);
		await sql`insert into activity (id, kind, happened_at) values (${email}, 'email', now())`.execute(
			tx,
		);
		await sql`insert into activity_about (activity_id, deal_id) values (${email}, ${firstDeal})`.execute(
			tx,
		);
		await sql`insert into email (activity_id, message_id, sender, subject, body)
			values (${email}, ${email}, 'sender@example.test', 'Example message', 'Example body')`.execute(
			tx,
		);
		await sql`insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, evidence, subject, body)
			values (${draft}, ${email}, ${partner}, 'old_system', 'Example evidence', 'Example reply', 'Example reply body')`.execute(
			tx,
		);
	});
	assert.partialDeepStrictEqual(live.batches, [
		{
			notices: [
				{ topic: "activity", id: email },
				{ topic: "activity", id: email },
				{ topic: "email", id: email },
				{ topic: "reply_draft", id: draft, audience: { kind: "tabs" } },
			],
		},
	]);
	await live.save(async (tx) => {
		await sql`select set_config('engine.user_id', ${partner}, true)`.execute(
			tx,
		);
		await sql`update reply_draft set subject = 'Example revised reply' where id = ${draft}`.execute(
			tx,
		);
	});
	assert.equal(live.batches[1]?.notices.length, 1);
	assert.partialDeepStrictEqual(live.batches[1], {
		notices: [{ topic: "reply_draft", id: draft, audience: { kind: "tabs" } }],
	});
	await live.save(async (tx) => {
		await sql`select set_config('engine.user_id', ${partner}, true)`.execute(
			tx,
		);
		await sql`update reply_draft set status = 'approved', to_address = 'sender@example.test',
			cc_address = 'copy@example.test' where id = ${draft}`.execute(tx);
	});
	const {
		rows: [approval],
	} = await db.query<{ id: string }>(
		"select max(id) as id from change where table_name = 'reply_draft' and record ->> 'id' = $1",
		[draft],
	);
	assert.ok(approval);
	assert.equal(live.batches[2]?.notices.length, 2);
	assert.partialDeepStrictEqual(live.batches[2], {
		notices: [
			{ topic: "reply_draft", id: draft, audience: { kind: "tabs" } },
			{
				topic: "reply_delivery",
				id: draft,
				version: Number(approval.id),
				audience: { kind: "job", slug: "outlook-outbox" },
			},
		],
	});
});

for (const succeeds of [true, false]) {
	test(
		succeeds
			? "a saved deal reaches the channel on the second retry"
			: "exhausted publish retries log once and preserve the HTTP save",
		async (t) => {
			const deal = succeeds ? firstDeal : secondDeal;
			const prior = await dealVersion(deal);
			const attempts: {
				name: string;
				path: string;
				method: string;
				body: unknown;
				committed: number;
			}[] = [];
			const error = t.mock.method(console, "error", () => {});
			const response = await request(
				{ user: "example-partner" },
				`deals/${deal}/changes`,
				{
					method: "POST",
					body: JSON.stringify({
						idempotency_key: randomUUID(),
						seen_change_id: prior,
						fields: { needs_attention: true },
					}),
				},
				{
					LIVE_CHANNEL: {
						getByName(name: string) {
							return {
								async fetch(req: Request) {
									attempts.push({
										name,
										path: new URL(req.url).pathname,
										method: req.method,
										body: await req.json(),
										committed: await dealVersion(deal),
									});
									if (attempts.length === 1)
										throw new TypeError("test connection lost");
									return new Response(null, {
										status: attempts.length === 3 && succeeds ? 204 : 503,
									});
								},
							};
						},
					},
				},
			);
			assert.equal(response.status, 200, await response.clone().text());
			const version = await dealVersion(deal);
			assert.ok(version > prior);
			assert.partialDeepStrictEqual(
				attempts,
				Array.from({ length: 3 }, () => ({
					name: "partners",
					path: "/publish",
					method: "POST",
					body: {
						notices: [
							{ topic: "deal", id: deal, version, audience: { kind: "tabs" } },
						],
					},
					committed: version,
				})),
			);
			assert.deepEqual(
				error.mock.calls.map((call) => call.arguments),
				succeeds
					? []
					: [
							[
								{
									event: "live_publish_failed",
									attempts: 3,
									notice_count: 1,
									status: 503,
								},
							],
						],
			);
		},
	);
}
