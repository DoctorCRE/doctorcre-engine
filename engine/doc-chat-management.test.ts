import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { promisify } from "node:util";
import type { LiveChannelBinding } from "./live/session.ts";
import { copyTest, readSchema } from "./test-copy.ts";
import {
	askDoc,
	claimOpinion,
	client,
	complete,
	db,
	issue,
	owner,
	refusal,
} from "./test-doc.ts";

const chatPath = (id: string) => `/conversations/${id}` as const;
const send = client();
const sendOther = client("dell");

test("chat management migration converges on the fresh catalog and preserves chats", async (t) => {
	const prior = copyTest();
	await prior.setup();
	t.after(prior.cleanup);
	const catalog = () =>
		prior.db.query(`
			select attname as name, concat_ws(':', format_type(atttypid, atttypmod),
				attnotnull, attacl, pg_get_expr(adbin, adrelid)) as definition
			from pg_attribute left join pg_attrdef on adrelid = attrelid and adnum = attnum
			where attrelid in ('doc_conversation'::regclass, 'doc_turn'::regclass)
				and attnum > 0 and not attisdropped
			union all
			select conname, pg_get_constraintdef(oid) from pg_constraint
			where conrelid in ('doc_conversation'::regclass, 'doc_turn'::regclass)
			union all
			select indexname, concat_ws(':', indexdef, indisvalid)
			from pg_indexes join pg_index on indexrelid = to_regclass('next.' || indexname)
			where schemaname = 'next' and tablename in ('doc_conversation', 'doc_turn')
			union all
			select tgname, pg_get_triggerdef(oid) from pg_trigger
			where tgrelid = 'doc_turn'::regclass and not tgisinternal
			union all
			select proname, concat_ws(':', pg_get_functiondef(oid), proacl) from pg_proc
			where pronamespace = 'next'::regnamespace and proname = 'stamp_doc_turn_answer'
			order by name, definition
		`);
	const fresh = (await catalog()).rows;
	await prior.db.query(`
		drop index if exists doc_turn_question_trgm, doc_turn_answer_text_trgm;
		drop trigger if exists stamp_doc_turn_answer on doc_turn;
		drop function if exists stamp_doc_turn_answer();
		alter table doc_turn drop column if exists answered_at;
		alter table doc_conversation drop column if exists title, drop column if exists pinned_at,
			drop column if exists archived_at, drop column if exists seen_at;
		begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${owner}', 'person', 'Example Partner');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'joe', true);
		with chat as (insert into doc_conversation (owner_user_id) values ('${owner}') returning id)
		insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key,
			request_hash, question, state, answer)
		select id, '${owner}', 1, gen_random_uuid(), 'fixture', 'Example question',
			'answered', '{"kind":"answer","text":"Example answer"}' from chat;
		commit;
	`);
	const chats = () =>
		prior.db.query(`select to_jsonb(c) - '{title,pinned_at,archived_at,seen_at}'::text[] as chat,
			to_jsonb(t) - 'answered_at' as turn
			from doc_conversation c join doc_turn t on t.conversation_id = c.id`);
	const original = (await chats()).rows;
	const migration = await readSchema("add-doc-chat-management.sql");
	const apply = async () => {
		await prior.db.query(migration);
		await promisify(execFile)("psql", [
			"-X",
			"-f",
			fileURLToPath(
				new URL(
					"../schema/add-doc-chat-management-search-indexes.sql",
					import.meta.url,
				),
			),
			prior.connectionString,
		]);
		assert.deepEqual((await catalog()).rows, fresh);
		assert.deepEqual((await chats()).rows, original);
	};
	await apply();
	await apply();
	await prior.db.query(
		"update pg_index set indisvalid = false where indexrelid = 'doc_turn_answer_text_trgm'::regclass",
	);
	await apply();
	const { rows } = await prior.db.query("select answered_at from doc_turn");
	assert.deepEqual(rows, [{ answered_at: null }]);
});

test("an owner can set, trim and clear the title", async () => {
	const { conversation_id, turn } = await askDoc();
	const path = chatPath(conversation_id);
	const notices: unknown[] = [];
	const live = {
		getByName: () => ({
			async fetch(request) {
				notices.push(await request.json());
				return new Response(null, { status: 204 });
			},
		}),
	} satisfies LiveChannelBinding;
	await client("joe", undefined, { LIVE_CHANNEL: live })(`${path}/title`, 200, {
		title: "  Example LOI  ",
	});
	assert.deepEqual(notices, [
		{
			notices: [
				{
					id: turn.id,
					topic: "doc_turn",
					version: null,
					audience: { kind: "user_tabs", userId: owner },
				},
			],
		},
	]);
	assert.partialDeepStrictEqual((await send(path, 200)).conversation, {
		title: "Example LOI",
		custom_title: "Example LOI",
	});
	assert.partialDeepStrictEqual(
		(await send("/conversations", 200)).conversations,
		[{ title: "Example LOI", custom_title: "Example LOI" }],
	);
	await send(`${path}/title`, 400, { title: "x".repeat(121) });
	await send(`${path}/title`, 200, { title: "x".repeat(120) });
	for (const title of ["\t ", null]) {
		await send(`${path}/title`, 200, { title });
		assert.partialDeepStrictEqual((await send(path, 200)).conversation, {
			title: turn.question,
			custom_title: null,
		});
	}
});

test("chat management writes and direct reads require ownership", async () => {
	const { conversation_id } = await askDoc();
	for (const path of [chatPath(conversation_id), chatPath(randomUUID())]) {
		await sendOther(path, 404);
		await sendOther(`${path}/title`, 404, { title: "Example LOI" });
		await sendOther(`${path}/pin`, 404, { pinned: true });
		await sendOther(`${path}/archive`, 404, { archived: true });
		await sendOther(`${path}/seen`, 404, {});
	}
	assert.deepEqual(
		(await sendOther(`/conversations?ids=${conversation_id}`, 200))
			.conversations,
		[],
	);
});

test("pinned chats page before unpinned chats with stable ties", async () => {
	const { rows } = await db.query<{ id: string }>(
		`
		with chats as (
			insert into doc_conversation (owner_user_id)
			select $1 from generate_series(1, 63) returning id
		), turns as (
			insert into doc_turn (conversation_id, owner_user_id, position, created_at,
				idempotency_key, request_hash, question, state)
			select id, $1, 1, '2000-01-01', gen_random_uuid(), 'fixture', 'Example question', 'failed' from chats
		)
		select id from chats order by id desc
	`,
		[owner],
	);
	const ids = rows.map(({ id }) => id);
	const pinned = ids.slice(31);
	const newestPin = pinned.at(-1);
	assert.ok(newestPin);
	await send(`${chatPath(newestPin)}/pin`, 200, { pinned: true });
	const pin = await send(chatPath(newestPin), 200);
	await send(`${chatPath(newestPin)}/pin`, 200, { pinned: true });
	assert.deepEqual(
		(await send(chatPath(newestPin), 200)).conversation,
		pin.conversation,
	);
	await db.query(
		"update doc_conversation set pinned_at = '2000-01-01' where id = any($1::uuid[])",
		[pinned.slice(0, -1)],
	);

	const first = await send("/conversations?q=example", 200);
	assert.equal(first.next_before, pinned[28]);
	const second = await send(
		`/conversations?q=example&before=${first.next_before}`,
		200,
	);
	assert.equal(second.next_before, ids[27]);
	const third = await send(
		`/conversations?q=example&before=${second.next_before}`,
		200,
	);
	assert.equal(third.next_before, null);
	assert.deepEqual(
		[
			...first.conversations,
			...second.conversations,
			...third.conversations,
		].map(({ id }) => id),
		[newestPin, ...pinned.slice(0, -1), ...ids.slice(0, 31)],
	);
	await send(`${chatPath(newestPin)}/pin`, 200, { pinned: false });
	assert.partialDeepStrictEqual(
		(await send(chatPath(newestPin), 200)).conversation,
		{ pinned_at: null },
	);
});

test("archive hides a chat, direct reads keep working, and undo restores its pin", async () => {
	const { conversation_id } = await askDoc();
	const path = chatPath(conversation_id);
	await send(`${path}/pin`, 200, { pinned: true });
	const pinned = (await send(path, 200)).conversation;
	await send(`${path}/archive`, 200, { archived: true });
	const archived = (await send(path, 200)).conversation;
	assert.notDeepEqual(archived, pinned);
	await send(`${path}/archive`, 200, { archived: true });
	assert.deepEqual((await send(path, 200)).conversation, archived);

	for (const query of ["", "?archived=0", "?archived=false", "?q=review"]) {
		assert.deepEqual(
			(await send(`/conversations${query}`, 200)).conversations,
			[],
		);
	}
	for (const query of [
		"archived=1&q=review",
		"archived=true",
		`ids=${conversation_id}`,
	]) {
		const { conversations } = await send(`/conversations?${query}`, 200);
		assert.deepEqual(
			conversations.map(({ id }) => id),
			[conversation_id],
		);
	}
	await send(`${path}/archive`, 200, { archived: false });
	assert.deepEqual((await send(path, 200)).conversation, pinned);
	assert.deepEqual(
		(await send("/conversations?archived=1", 200)).conversations,
		[],
	);
	assert.equal(
		(await send("/conversations", 200)).conversations[0]?.id,
		conversation_id,
	);
});

test("search covers visible branch turns and treats wildcards as literal text", async () => {
	const { conversation_id, turn } = await askDoc();
	const { conversation_id: foreign, turn: foreignTurn } = await askDoc("dell");
	const fork = randomUUID();
	const replaced = randomUUID();
	await db.query(
		`
		update doc_turn set state = 'answered', answer = '{"kind":"answer","text":"Parking Ratio: 15%_reserved"}'
		where id = any($1::uuid[]);
	`,
		[[turn.id, foreignTurn.id]],
	);
	await db.query(
		`
		insert into doc_turn (id, conversation_id, owner_user_id, position, idempotency_key, request_hash, question, state)
		values ($1, $2, $3, 2, $1, 'fixture', 'Only the original branch', 'failed')
	`,
		[replaced, conversation_id, owner],
	);
	await db.query(
		`
		insert into doc_conversation (id, owner_user_id, forked_from_turn_id, forked_from_conversation_id)
		values ($1, $2, $3, $4)
	`,
		[fork, owner, replaced, conversation_id],
	);
	await db.query(
		`
		insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key, request_hash, question, state, cancelled_while_waiting)
		values ($1, $2, 2, gen_random_uuid(), 'fixture', 'Alternate branch question', 'failed', false),
			($1, $2, 3, gen_random_uuid(), 'fixture', 'Discarded waiting question', 'cancelled', true)
	`,
		[fork, owner],
	);
	await send(`${chatPath(conversation_id)}/title`, 200, {
		title: "Example Lease",
	});
	await sendOther(`${chatPath(foreign)}/title`, 200, {
		title: "Other Partner Only",
	});

	const find = async (query: string) =>
		(
			await send(`/conversations?q=${encodeURIComponent(query)}`, 200)
		).conversations.map(({ id }) => id);
	assert.deepEqual(await find("  EXAMPLE lease  "), [conversation_id]);
	assert.deepEqual(await find(turn.question), [fork, conversation_id]);
	assert.deepEqual(await find("parking RATio"), [fork, conversation_id]);
	assert.deepEqual(await find("15%_reserved"), [fork, conversation_id]);
	assert.deepEqual(await find("alternate branch"), [fork]);
	assert.deepEqual(await find("only the original"), [conversation_id]);
	assert.deepEqual(await find("discarded waiting"), []);
	assert.deepEqual(await find("other partner only"), []);
	assert.deepEqual(await find("15__reserved"), []);
	assert.deepEqual(await find("  "), [fork, conversation_id]);
	await send(`/conversations?q=${"q".repeat(201)}`, 400);
});

test("an answer arriving after a pending chat was seen becomes unread", async () => {
	const { conversation_id, turn } = await askDoc();
	const path = chatPath(conversation_id);
	const credential = await issue(owner);
	const claim = await claimOpinion(credential);
	assert.equal(claim.turn.id, turn.id);
	const listing = async (unseen: boolean) =>
		assert.partialDeepStrictEqual(
			(await send("/conversations", 200)).conversations,
			[{ id: conversation_id, unseen }],
		);
	await listing(false);
	await send(`${path}/seen`, 200, {});
	const seen = (await send(path, 200)).conversation;
	assert.ok("seen_at" in seen && typeof seen.seen_at === "string");
	assert.equal(
		(
			await complete(credential, {
				kind: "answered",
				claim_id: claim.claim_id,
				provider: claim.run_with.provider,
				answer: refusal,
			})
		).status,
		204,
	);
	await listing(true);
	assert.partialDeepStrictEqual((await send(path, 200)).conversation, {
		seen_at: seen.seen_at,
	});
	await listing(true);
	await send(`${path}/seen`, 200, { unseen: false });
	await listing(false);
	await send(`${path}/seen`, 200, { unseen: true });
	await listing(true);
	assert.partialDeepStrictEqual((await send(path, 200)).conversation, {
		seen_at: null,
	});
	await listing(true);
});
