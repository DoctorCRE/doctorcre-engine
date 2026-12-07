import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type pg from "pg";
import { copyTest, readSchema } from "./test-copy.ts";
import { chatPath, client, db, other, owner } from "./test-doc.ts";

async function savedTurn(
	database: pg.Client,
	partner: string,
	state: "queued" | "answered" = "answered",
) {
	const id = randomUUID();
	const conversation = randomUUID();
	await database.query(
		"insert into doc_conversation (id, owner_user_id) values ($1, $2)",
		[conversation, partner],
	);
	await database.query(
		`insert into doc_turn (id, conversation_id, owner_user_id, position, idempotency_key, request_hash, question, state, answer)
		values ($1, $2, $3, 1, gen_random_uuid(), 'example', 'What is on file?', $4,
			case when $4 = 'answered' then '{"kind":"answer","text":"Example answer","sources":[]}'::jsonb end)`,
		[id, conversation, partner, state],
	);
	return { id, conversation, partner };
}

const active = { kind: "deal", id: randomUUID(), last_position: 1 };
const workingState = {
	version: 1,
	active_entities: [active],
	hypotheses: [{ kind: "offer", id: randomUUID(), last_position: 1 }],
	verified_refs: [
		{ ...active, revision: { change_sha256: "a".repeat(64) } },
		{
			kind: "knowledge",
			id: randomUUID(),
			last_position: 1,
			revision: { version: 1 },
		},
	],
	pending_decisions: [
		{
			kind: "template",
			key: "example_template",
			resolved_choices: [{ key: "tone", value: "warm" }],
			slot_keys: ["closing-date"],
		},
		{ kind: "draft", key: randomUUID(), resolved_choices: [], slot_keys: [] },
	],
};

function storeState(database: pg.Client, turn: string, snapshot: unknown) {
	return database.query(
		`update doc_turn set state = 'answered', working_state = $2,
			answer = '{"kind":"answer","text":"Example answer","sources":[]}' where id = $1 returning working_state`,
		[turn, JSON.stringify(snapshot)],
	);
}

test("Doc checkpoints accept legacy SQL null and a closed version 1 snapshot", async () => {
	const turn = await savedTurn(db, owner);
	assert.deepEqual(
		(
			await db.query("select working_state from doc_turn where id = $1", [
				turn.id,
			])
		).rows,
		[{ working_state: null }],
	);
	assert.deepEqual(
		(
			await storeState(
				db,
				(
					await savedTurn(db, owner, "queued")
				).id,
				workingState,
			)
		).rows,
		[{ working_state: workingState }],
	);
	const pending = await savedTurn(db, owner, "queued");
	const decision = { ...workingState.pending_decisions[0], kind: "template" };
	for (const [label, snapshot] of Object.entries({
		"JSON null": null,
		"unknown version": { ...workingState, version: 2 },
		"missing array": { ...workingState, hypotheses: undefined },
		"unexpected group": { ...workingState, extra: [] },
		"non-array group": { ...workingState, hypotheses: {} },
		"unexpected nested field": {
			...workingState,
			active_entities: [{ ...active, text: "Example free text" }],
		},
		"invalid entity kind": {
			...workingState,
			active_entities: [{ ...active, kind: "offer" }],
		},
		"fractional position": {
			...workingState,
			active_entities: [{ ...active, last_position: 1.5 }],
		},
		"over-count active entities": {
			...workingState,
			active_entities: Array.from({ length: 9 }, () => ({
				...active,
				id: randomUUID(),
			})),
		},
		"wrong revision arm": {
			...workingState,
			verified_refs: [{ ...active, revision: { version: 1 } }],
		},
		"missing revision marker": {
			...workingState,
			verified_refs: [{ ...active, revision: {} }],
		},
		"resolved and unfilled choice": {
			...workingState,
			pending_decisions: [{ ...decision, slot_keys: ["tone"] }],
		},
		"null slot": {
			...workingState,
			pending_decisions: [{ ...decision, slot_keys: [null] }],
		},
	})) {
		await assert.rejects(
			storeState(db, pending.id, snapshot),
			{ code: "23514", constraint: "doc_turn_working_state_shape" },
			label,
		);
	}
	await assert.rejects(
		db.query("update doc_turn set working_state = $2 where id = $1", [
			pending.id,
			workingState,
		]),
		{
			code: "23514",
			constraint: "doc_turn_working_state_shape",
		},
	);
});

test("Doc checkpoints cap PostgreSQL JSONB text at 2,048 UTF-8 bytes", async () => {
	const turn = await savedTurn(db, owner, "queued");
	const checkpoint = (extra: number) => ({
		version: 1,
		active_entities: [{ ...active, last_position: 30 }],
		hypotheses: [],
		verified_refs: Array.from({ length: 9 }, () => ({
			...active,
			id: randomUUID(),
			last_position: 29,
			revision: { change_sha256: "a".repeat(64) },
		})),
		pending_decisions: [
			{
				kind: "template",
				key: "fixture",
				resolved_choices: [
					{ key: "tone", value: `hold${"a".repeat(34 + extra)}` },
				],
				slot_keys: [`closing-date${"b".repeat(51)}`],
			},
		],
	});
	const lengths = async (snapshot: unknown) =>
		(
			await db.query<{ chars: number; bytes: number }>(
				`select char_length($1::jsonb::text) as chars,
				octet_length(convert_to($1::jsonb::text, 'UTF8')) as bytes`,
				[JSON.stringify(snapshot)],
			)
		).rows[0];
	const atLimit = checkpoint(0);
	assert.deepEqual(await lengths(atLimit), { chars: 2048, bytes: 2048 });
	assert.deepEqual((await storeState(db, turn.id, atLimit)).rows, [
		{ working_state: atLimit },
	]);
	const overLimit = checkpoint(1);
	const multibyte = { x: "é".repeat(1020) };
	assert.deepEqual(await lengths(overLimit), { chars: 2049, bytes: 2049 });
	assert.deepEqual(await lengths(multibyte), { chars: 1029, bytes: 2049 });
	const pending = await savedTurn(db, owner, "queued");
	for (const snapshot of [overLimit, multibyte]) {
		await assert.rejects(storeState(db, pending.id, snapshot), {
			code: "23514",
			constraint: "doc_turn_working_state_bytes",
		});
	}
});

function storePointer(
	database: pg.Client,
	turn: Awaited<ReturnType<typeof savedTurn>>,
	overrides: {
		provider?: string;
		cursor?: string;
		sources?: unknown;
		staleReason?: string;
	} = {},
) {
	return database.query(
		`insert into doc_provider_thread (conversation_id, owner_user_id, provider, native_session_id,
			last_synced_turn_id, link_credential_hash, prompt_boundary, observed_sources, expires_at, stale_reason)
		values ($1, $2, $3, 'example-session', $4, repeat('a', 64), 'example-boundary', $5, '2100-01-01T00:00:00Z', $6)`,
		[
			turn.conversation,
			turn.partner,
			overrides.provider ?? "claude",
			overrides.cursor ?? turn.id,
			JSON.stringify(overrides.sources ?? [{ kind: "deal", id: active.id }]),
			overrides.staleReason ?? null,
		],
	);
}

async function asRole(
	role: "engine" | "engine_reader",
	partner: string,
	run: () => Promise<void>,
	job = "",
) {
	await db.query("begin");
	try {
		await db.query(`set local role ${role}`);
		await db.query(
			"select set_config('engine.user_id', $1, true), set_config('engine.job', $2, true)",
			[partner, job],
		);
		await run();
	} finally {
		await db.query("rollback");
	}
}

test("native pointers require a unique provider and a cursor in the exact owned conversation", async () => {
	const turn = await savedTurn(db, owner);
	const otherBranch = await savedTurn(db, owner);
	const otherOwner = await savedTurn(db, other);
	for (const cursor of [otherBranch.id, otherOwner.id]) {
		await assert.rejects(storePointer(db, turn, { cursor }), {
			code: "23503",
			constraint: "doc_provider_thread_cursor",
		});
	}
	await assert.rejects(storePointer(db, { ...turn, partner: other }), {
		code: "23503",
		constraint: "doc_provider_thread_conversation",
	});
	await assert.rejects(storePointer(db, turn, { provider: "backup" }), {
		code: "22P02",
	});
	await storePointer(db, turn);
	await storePointer(db, turn, { provider: "codex" });
	await assert.rejects(storePointer(db, turn), { code: "23505" });
	const ref = { kind: "deal", id: active.id };
	for (const sources of [
		{ ids: [] },
		[ref, ref],
		[{ ...ref, text: "Example free text" }],
	]) {
		await assert.rejects(storePointer(db, otherBranch, { sources }), {
			code: "23514",
			constraint: "doc_provider_thread_observed_sources_check",
		});
	}
	await assert.rejects(
		storePointer(db, otherBranch, { staleReason: "expired" }),
		{
			code: "23514",
			constraint: "doc_provider_thread_stale_reason_check",
		},
	);
});

test("only a stamped owner on the writer can access the private continuity fields", async () => {
	const turn = await savedTurn(db, owner, "queued");
	await asRole("engine", owner, async () => {
		await storePointer(db, turn);
		assert.deepEqual((await storeState(db, turn.id, workingState)).rows, [
			{ working_state: workingState },
		]);
		assert.deepEqual(
			(
				await db.query(
					"select last_synced_turn_id, stale_reason from doc_provider_thread",
				)
			).rows,
			[{ last_synced_turn_id: turn.id, stale_reason: null }],
		);
		assert.equal(
			(await db.query("delete from doc_provider_thread")).rowCount,
			1,
		);
	});
	await storePointer(db, turn);
	await storeState(db, turn.id, workingState);
	for (const snapshot of [null, { ...workingState, hypotheses: [] }]) {
		await asRole("engine", owner, async () => {
			await assert.rejects(
				db.query("update doc_turn set working_state = $2 where id = $1", [
					turn.id,
					snapshot,
				]),
				{ code: "23514", constraint: "doc_turn_working_state_immutable" },
			);
		});
	}
	for (const [partner, job] of [
		[other, ""],
		["", ""],
		[owner, "agent"],
	] as const) {
		await asRole(
			"engine",
			partner,
			async () => {
				assert.deepEqual(
					(await db.query("select * from doc_provider_thread")).rows,
					[],
				);
				assert.deepEqual(
					(await db.query("select working_state from doc_turn")).rows,
					[],
				);
				assert.equal(
					(await db.query("delete from doc_provider_thread")).rowCount,
					0,
				);
				await assert.rejects(storePointer(db, turn, { provider: "codex" }), {
					code: "42501",
				});
			},
			job,
		);
	}
	for (const query of [
		"select * from doc_provider_thread",
		"select working_state from doc_turn",
	]) {
		await asRole("engine_reader", owner, async () => {
			await assert.rejects(db.query(query), { code: "42501" });
		});
	}
	const publicChat = await client()(chatPath(turn.conversation), 200);
	assert.equal(publicChat.turns[0]?.id, turn.id);
	assert.equal(
		Object.hasOwn(publicChat.turns[0] ?? {}, "working_state"),
		false,
	);
	assert.doesNotMatch(
		JSON.stringify(publicChat),
		/example-session|example-boundary|observed_sources|link_credential_hash/,
	);
});

test("the repeatable continuity upgrade matches clean catalog definitions and keeps legacy answers", async (t) => {
	const prior = copyTest();
	await prior.setup();
	t.after(prior.cleanup);
	const catalog = async (database: pg.Client) =>
		(
			await database.query(`
		with doc as (select unnest(array['doc_turn', 'doc_provider_thread']) as name)
		select table_name, column_name as name,
			jsonb_build_array(data_type, udt_schema, udt_name, is_nullable, column_default, is_generated, generation_expression) as definition
		from information_schema.columns c where table_schema = 'next' and table_name in (select name from doc)
		union all
		select cl.relname, c.conname, to_jsonb(pg_get_constraintdef(c.oid))
		from pg_constraint c join pg_class cl on c.conrelid = cl.oid
		where cl.relnamespace = 'next'::regnamespace and cl.relname in (select name from doc)
		union all
		select tablename, policyname, to_jsonb(p) from pg_policies p
		where schemaname = 'next' and tablename in (select name from doc)
		union all
		select table_name, privilege_type, to_jsonb(g) - 'table_catalog' from information_schema.role_table_grants g
		where table_schema = 'next' and table_name in (select name from doc)
		union all
		select table_name, column_name, to_jsonb(g) - 'table_catalog' from information_schema.role_column_grants g
		where table_schema = 'next' and table_name in (select name from doc)
		union all
		select typname, enumlabel, to_jsonb(enumsortorder)
		from pg_type join pg_enum on enumtypid = pg_type.oid where typname = 'doc_native_provider'
		union all
		select proname, 'definition', jsonb_build_array(pg_get_functiondef(oid), proacl)
		from pg_proc where oid in ('valid_doc_working_state(jsonb)'::regprocedure, 'valid_doc_observed_sources(jsonb)'::regprocedure,
			'keep_doc_working_state()'::regprocedure, 'doc_share_visible_turns(jsonb, uuid)'::regprocedure,
			'doc_share_visible_turns_v2(jsonb, uuid)'::regprocedure, 'read_doc_chat_share_v2(uuid)'::regprocedure)
		union all
		select 'doc_turn', tgname, to_jsonb(pg_get_triggerdef(oid))
		from pg_trigger where tgrelid = 'doc_turn'::regclass and not tgisinternal
		order by 1, 2, 3
	`)
		).rows;
	const fresh = await catalog(db);
	await prior.db.query(`drop table doc_provider_thread;
		drop type doc_native_provider;
		drop function read_doc_chat_share_v2(uuid), doc_share_visible_turns_v2(jsonb, uuid);
		drop trigger keep_doc_working_state on doc_turn;
		drop function keep_doc_working_state();
		alter table doc_turn drop column working_state, drop column continuity_sources_complete;
		drop function valid_doc_working_state(jsonb), valid_doc_observed_sources(jsonb);`);
	await prior.db.query("begin; set local engine.job = 'old_system'");
	await prior.db.query(
		"insert into party (id, kind, name) values ($1, 'person', 'Example Partner')",
		[owner],
	);
	const {
		rows: [partner],
	} = await db.query<{ slug: string; is_account_partner: boolean }>(
		"select slug, is_account_partner from app_user where id = $1",
		[owner],
	);
	assert.ok(partner);
	await prior.db.query(
		"insert into app_user (id, slug, is_account_partner) values ($1, $2, $3)",
		[owner, partner.slug, partner.is_account_partner],
	);
	const vendor = randomUUID();
	await prior.db.query(
		"insert into party (id, kind, name) values ($1, 'company', 'Synthetic Share Vendor')",
		[vendor],
	);
	await prior.db.query(
		"insert into role (slug, label) values ('vendor', 'Vendor') on conflict do nothing",
	);
	await prior.db.query(
		"insert into party_role (party_id, role) values ($1, 'vendor')",
		[vendor],
	);
	await prior.db.query("commit");
	const vendorTurn = {
		evidence: [{ kind: "vendor", id: vendor }],
		view: { question: "What is on file for the synthetic vendor?" },
	};
	const legacyPreview = () =>
		prior.db.query(
			"select doc_share_visible_turns($1::jsonb, $2::uuid) as turns",
			[JSON.stringify([vendorTurn]), owner],
		);
	const beforePreview = (await legacyPreview()).rows;
	assert.deepEqual(beforePreview, [{ turns: [] }]);
	await savedTurn(prior.db, owner);
	const saved = () =>
		prior.db.query(
			"select to_jsonb(doc_turn) - 'working_state' - 'continuity_sources_complete' as turn from doc_turn",
		);
	const before = (await saved()).rows;
	const migration = await readSchema("add-doc-continuity.sql");
	await prior.db.query(migration);
	assert.deepEqual((await legacyPreview()).rows, beforePreview);
	assert.deepEqual(
		(
			await prior.db.query(
				"select doc_share_visible_turns_v2($1::jsonb, $2::uuid) as turns",
				[JSON.stringify([vendorTurn]), owner],
			)
		).rows,
		[{ turns: [vendorTurn] }],
	);
	assert.deepEqual(await catalog(prior.db), fresh);
	assert.deepEqual((await saved()).rows, before);
	assert.deepEqual(
		(await prior.db.query("select working_state from doc_turn")).rows,
		[{ working_state: null }],
	);
	assert.deepEqual(
		(await prior.db.query("select * from doc_provider_thread")).rows,
		[],
	);
	const turn = await savedTurn(prior.db, owner, "queued");
	await storeState(prior.db, turn.id, workingState);
	await storePointer(prior.db, turn);
	await prior.db.query(migration);
	assert.deepEqual((await legacyPreview()).rows, beforePreview);
	assert.deepEqual(await catalog(prior.db), fresh);
	assert.deepEqual(
		(
			await prior.db.query("select working_state from doc_turn where id = $1", [
				turn.id,
			])
		).rows,
		[{ working_state: workingState }],
	);
	assert.deepEqual(
		(
			await prior.db.query(
				"select last_synced_turn_id from doc_provider_thread",
			)
		).rows,
		[{ last_synced_turn_id: turn.id }],
	);
});
