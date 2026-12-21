import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { sql } from "kysely";
import pg from "pg";
import { stagePartnerPing } from "./live/partner-ping.ts";
import { type LivePublishEnv, livePublishContext } from "./live/publish.ts";
import type { LiveChannelBinding } from "./live/session.ts";
import { nextPartnerRead, nextTransaction } from "./next-connection.ts";
import { copyTest } from "./test-copy.ts";
import worker from "./test-worker.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const reader = `next_read_${randomUUID().replaceAll("-", "")}`;
const writer = `next_save_${randomUUID().replaceAll("-", "")}`;
const directReader = `next_direct_${randomUUID().replaceAll("-", "")}`;
const person = "00000000-0000-4000-8000-000000000586";
const login = (name: string) => {
	const url = new URL(connectionString);
	url.username = name;
	return url.href;
};

before(async () => {
	await setup();
	await db.query(`create role ${reader} login; grant engine_reader to ${reader};
		create role ${writer} login; grant engine to ${writer};
		create role ${directReader} login;
		grant usage on schema next to ${directReader};
		grant select on next.deal to ${directReader};
		begin; select set_config('engine.user_id', '${person}', true);
		insert into party (id, kind, name) values ('${person}', 'person', 'Example User');
		insert into app_user (id, slug) values ('${person}', 'user-${person}'); commit;`);
});
after(async () => {
	await db.query(
		`drop owned by ${reader}, ${writer}, ${directReader}; drop role ${reader}, ${writer}, ${directReader}`,
	);
	await cleanup();
});

test("new-section reads are typed, read-only UTC snapshots without old-table fallback", async () => {
	await nextTransaction(login(reader), "read", async (tx) => {
		assert.deepEqual(await tx.selectFrom("party").select("name").execute(), [
			{ name: "Example User" },
		]);
		// @ts-expect-error A misspelled column must not compile.
		tx.selectFrom("party").select("misspelled_column");
		// @ts-expect-error Old tables are not part of this database type.
		tx.selectFrom("actor");
		const result =
			await sql`select current_schema() as schema, current_user as role,
			current_setting('TimeZone') as zone,
			current_setting('jit') as jit,
			current_setting('transaction_isolation') as isolation,
			current_setting('transaction_read_only') as read_only`.execute(tx);
		assert.deepEqual(result.rows, [
			{
				schema: "next_partner",
				role: "engine_reader",
				zone: "UTC",
				jit: "off",
				isolation: "repeatable read",
				read_only: "on",
			},
		]);
	});
	await assert.rejects(
		nextTransaction(login(reader), "read", (tx) =>
			sql`set transaction read write`.execute(tx),
		),
		{ code: "25001" },
	);
});

test("partner reads set up the viewer and transaction in five driver calls", async (t) => {
	const connectionString = login(reader);
	const client = new pg.Client({ connectionString });
	await client.connect();
	t.after(() => client.end());
	await client.query(`set jit = on; set TimeZone = 'America/Chicago';
		select set_config('engine.user_id', '00000000-0000-4000-8000-000000000587', false)`);
	const settings = `current_schema() as schema, current_user as role,
		current_setting('TimeZone') as zone, current_setting('jit') as jit,
		current_setting('engine.user_id') as viewer,
		current_setting('transaction_isolation') as isolation,
		current_setting('transaction_read_only') as read_only`;
	const originalSettings = (await client.query(`select ${settings}`)).rows;

	// Retain the same backend and inspect it before the test pool can reset it.
	t.mock.property(process, "env", {
		...process.env,
		TEST_CONNECTION_POOL: "0",
	});
	t.mock.method(pg.Pool.prototype, "connect", async () =>
		Object.assign(client, { release() {} }),
	);
	const query = t.mock.method(client, "query");
	const rollback = new Error("rollback");

	for (const [slug, id, rollsBack] of [
		[`user-${person}`, person, false],
		["unknown-user", undefined, false],
		[`user-${person}`, person, true],
	] as const) {
		query.mock.resetCalls();
		const read = nextPartnerRead(connectionString, slug, async (tx, userId) => {
			assert.equal(userId, id);
			const {
				rows: [concurrent],
			} = await db.query<{ xid: string }>(
				"select pg_current_xact_id()::text as xid",
			);
			assert.ok(concurrent);
			const { rows } = await sql`
				select ${sql.raw(settings)},
					pg_visible_in_snapshot(${concurrent.xid}::xid8, pg_current_snapshot()) as visible
			`.execute(tx);
			assert.deepEqual(rows, [
				{
					schema: "next_partner",
					role: "engine_reader",
					zone: "UTC",
					jit: "off",
					viewer: id ?? "",
					isolation: "repeatable read",
					read_only: "on",
					visible: false,
				},
			]);
			if (rollsBack) throw rollback;
		});
		if (rollsBack) await assert.rejects(read, (error) => error === rollback);
		else await read;
		assert.equal(query.mock.callCount(), 5);
		assert.deepEqual(
			(await client.query(`select ${settings}`)).rows,
			originalSettings,
		);
	}
});

test("new-section saves commit and roll back as one transaction", async () => {
	const rename = (name: string) =>
		nextTransaction(login(writer), "save", async (tx) => {
			assert.deepEqual(
				(await sql`select current_user as role`.execute(tx)).rows,
				[{ role: "engine" }],
			);
			await sql`select set_config('engine.user_id', ${person}, true)`.execute(
				tx,
			);
			await tx
				.updateTable("party")
				.set({ name })
				.where("id", "=", person)
				.execute();
			if (name === "Rollback Example") throw new Error("rollback");
		});
	await rename("Saved Example");
	await assert.rejects(rename("Rollback Example"), /rollback/);
	assert.equal(
		(await db.query("select name from party where id = $1", [person])).rows[0]
			.name,
		"Saved Example",
	);
	await rename("Example User");
});

const channel = (
	fetch: ReturnType<LiveChannelBinding["getByName"]>["fetch"],
) => ({ getByName: () => ({ fetch }) });

function saveParty(id: string, env: LivePublishEnv) {
	return livePublishContext.run(env, () =>
		nextTransaction(login(writer), "save", async (tx) => {
			await sql`select set_config('engine.user_id', ${person}, true)`.execute(
				tx,
			);
			await sql`insert into party (id, kind, name)
				values (${id}, 'person', 'Example Contact')`.execute(tx);
			return id;
		}),
	);
}

for (const background of [true, false]) {
	test(
		background
			? "a save returns while waitUntil publishes the committed notice"
			: "a save without waitUntil waits until its notice is sent",
		async () => {
			const id = randomUUID();
			const started = Promise.withResolvers<Request>();
			const reply = Promise.withResolvers<Response>();
			const tasks: Promise<unknown>[] = [];
			const env = {
				LIVE_CHANNEL: channel((request) => {
					started.resolve(request);
					return reply.promise;
				}),
				...(background && {
					waitUntil: (task: Promise<unknown>) => tasks.push(task),
				}),
			};
			const saved = saveParty(id, env);

			try {
				const request = await Promise.race([started.promise, saved]);
				assert.ok(
					request instanceof Request,
					"The saved party starts a publish",
				);
				assert.equal(
					await Promise.race([saved, setImmediate("pending")]),
					background ? id : "pending",
				);
				assert.equal(tasks.length, background ? 1 : 0);
				const { rows } = await db.query<{ name: string; version: string }>(
					`select p.name, c.id as version from party p
					join change c on c.record ->> 'id' = p.id::text
					where p.id = $1 and c.table_name = 'party'`,
					[id],
				);
				assert.equal(rows[0]?.name, "Example Contact");
				assert.deepEqual(await request.json(), {
					notices: [
						{
							topic: "party",
							id,
							version: Number(rows[0]?.version),
							audience: { kind: "tabs" },
						},
					],
				});
				if (background)
					assert.equal(
						await Promise.race([Promise.all(tasks), setImmediate("pending")]),
						"pending",
					);
			} finally {
				reply.resolve(new Response(null, { status: 204 }));
				await saved;
				await Promise.all(tasks);
			}
			assert.equal(await saved, id);
		},
	);
}

for (const synchronous of [true, false]) {
	test(
		synchronous
			? "a synchronous publish failure is logged after a successful save"
			: "a rejected publish is logged after a successful save",
		async (t) => {
			t.mock.timers.enable({ apis: ["setTimeout"] });
			const log = t.mock.method(console, "error", () => {});
			const started = Promise.withResolvers<void>();
			const tasks: Promise<unknown>[] = [];
			const fetch = t.mock.fn(() => {
				started.resolve();
				const error = new TypeError("Example binding failure");
				if (synchronous) throw error;
				return Promise.reject(error);
			});
			const id = randomUUID();
			const saved = saveParty(id, {
				LIVE_CHANNEL: channel(fetch),
				waitUntil: (task) => tasks.push(task),
			});

			await Promise.race([started.promise, saved]);
			const beforeRetries = await Promise.race([
				saved,
				setImmediate("pending"),
			]);
			for (let retry = 0; retry < 2; retry++) {
				t.mock.timers.tick(1_000);
				await setImmediate();
			}
			assert.equal(await saved, id);
			assert.equal(beforeRetries, id);
			assert.equal(tasks.length, 1);
			await Promise.all(tasks);
			assert.equal(fetch.mock.callCount(), 3);
			assert.equal(log.mock.callCount(), 1);
			assert.deepEqual(log.mock.calls[0]?.arguments, [
				{
					event: "live_publish_failed",
					attempts: 3,
					notice_count: 1,
					error: "TypeError",
				},
			]);
		},
	);
}

test("an unexpected publish error settles the waitUntil task and preserves the save", async (t) => {
	const log = t.mock.method(console, "error", () => {});
	t.mock.method(Math, "random", () => {
		throw new RangeError("Example retry policy failure");
	});
	const tasks: Promise<unknown>[] = [];
	const id = randomUUID();
	const saved = await saveParty(id, {
		LIVE_CHANNEL: channel(async () => new Response(null, { status: 503 })),
		waitUntil: (task) => tasks.push(task),
	});

	assert.equal(saved, id);
	assert.equal(tasks.length, 1);
	await Promise.all(tasks);
	assert.deepEqual(
		log.mock.calls.map(({ arguments: args }) => args),
		[[{ event: "live_publish_failed", error: "RangeError" }]],
	);
});

test("only a committed save with a notice schedules a publish", async (t) => {
	const tasks: Promise<unknown>[] = [];
	const fetch = t.mock.fn(
		async (_request: Request) => new Response(null, { status: 204 }),
	);
	const env = {
		LIVE_CHANNEL: channel(fetch),
		waitUntil: (task: Promise<unknown>) => tasks.push(task),
	};
	const save = (run: Parameters<typeof nextTransaction>[2]) =>
		livePublishContext.run(env, () =>
			nextTransaction(login(writer), "save", run),
		);
	const ping = { id: randomUUID(), recipient: person };

	assert.equal(await save(async () => "no changes"), "no changes");
	await assert.rejects(
		save(async (tx) => {
			await stagePartnerPing(tx, ping);
			throw new Error("Example rollback");
		}),
		/Example rollback/,
	);
	assert.equal(tasks.length, 0);
	assert.equal(fetch.mock.callCount(), 0);

	await save((tx) => stagePartnerPing(tx, ping));
	assert.equal(tasks.length, 1);
	await Promise.all(tasks);
	assert.equal(fetch.mock.callCount(), 1);
	assert.deepEqual(await fetch.mock.calls[0]?.arguments[0].json(), {
		notices: [
			{
				topic: "partner_ping",
				id: ping.id,
				version: null,
				audience: { kind: "user_mac", userId: person },
			},
		],
	});
});

for (const [name, role] of [
	[reader, "reader"],
	[writer, "writer"],
] as const) {
	test(`the ${role} login cannot escape its schema or change its structure`, async () => {
		const client = new pg.Client({ connectionString: login(name) });
		await client.connect();
		try {
			await client.query("select * from next.deal");
			const denied = [
				"select * from public.deal",
				"insert into public.deal default values",
				"create table next.forbidden (id int)",
				"alter table next.party add column forbidden text",
				"drop table next.party cascade",
				"truncate next.party cascade",
				"insert into next.app_user default values",
				"insert into next.job default values",
				"insert into next.imported_change default values",
				"update next.party set id = gen_random_uuid()",
			];
			if (role === "reader")
				denied.push(
					"insert into next.party default values",
					"update next.party set name = 'Forbidden'",
					"delete from next.party",
					"select next.merge_party(null, null)",
					"set role engine",
				);
			for (const query of denied)
				await assert.rejects(client.query(query), { code: "42501" }, query);
		} finally {
			await client.end();
		}
	});
}

for (const { name, readable, setup, cleanup } of [
	{
		name: "a reader login",
		readable: true,
		setup: async () => login(reader),
	},
	{
		name: "a reader login without table access",
		readable: false,
		setup: async () => {
			await db.query("revoke select on next.deal from engine_reader");
			return login(reader);
		},
		cleanup: async () => {
			await db.query("grant select on next.deal to engine_reader");
		},
	},
	{
		name: "a directly granted login without the reader role",
		readable: false,
		setup: async () => {
			const client = new pg.Client({ connectionString: login(directReader) });
			await client.connect();
			try {
				await client.query("select 1 from next.deal limit 1");
			} finally {
				await client.end();
			}
			return login(directReader);
		},
	},
]) {
	test(`the probe preserves the old fields and reports new-section reachability for ${name}`, async () => {
		try {
			const connectionString = await setup();
			const response = await worker.request(
				"https://app.example.test/api/engine/database",
				{ headers: { Cookie: "__Host-example_session=made-up-session" } },
				{
					DATABASE: { connectionString },
					TEST_SESSION: {
						fetch: async () =>
							Response.json({
								actor: { slug: "example", display: "Example" },
								csrf_token: "made-up-csrf",
							}),
					},
				},
			);
			assert.equal(response.status, 200);
			assert.equal(
				await response.text(),
				JSON.stringify({
					read_only: true,
					isolation: "repeatable read",
					time_zone: "UTC",
					board_view_readable: false,
					next_section_readable: readable,
				}),
			);
		} finally {
			await cleanup?.();
		}
	});
}

test("a partner read refuses a pre-migration schema even when raw activity is readable", async () => {
	await db.query(`alter schema next_partner rename to before_partner_views;
		grant select on next.activity to engine_reader`);
	try {
		const read = () => assert.fail("the read ran without the protected schema");
		await assert.rejects(
			nextTransaction(login(reader), "read", read),
			/Protected reader schema is unavailable/,
		);
		await assert.rejects(
			nextPartnerRead(login(reader), `user-${person}`, read),
			/Protected reader schema is unavailable/,
		);
	} finally {
		await db.query(`revoke select on next.activity from engine_reader;
			alter schema before_partner_views rename to next_partner`);
	}
});
