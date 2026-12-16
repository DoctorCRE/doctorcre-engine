import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Hono } from "hono";
import { z } from "zod";
import type { HomeDocNoteTarget } from "../shared/home-doc-note.ts";
import { vendorFocusTarget } from "../shared/vendor-focus.ts";
import { docRoutes } from "./doc.ts";
import { docHandledRoutes } from "./doc-handled.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { docLinkPromptBoundary } from "./doc-prompt.ts";
import { changeWatch, readWatches } from "./doc-watches.ts";
import { homeInbox, readHomeInbox } from "./home-inbox.ts";
import { homeVendorFocus } from "./home-vendor-focus.ts";
import { nextPartnerRead } from "./next-connection.ts";
import type { NextSaveEnv } from "./next-door.ts";
import type { PartnerSessionEnv } from "./partner-session.ts";
import {
	backupEnv,
	claim,
	claimOpinion,
	client,
	complete,
	connectionString,
	db,
	exampleLead,
	expire,
	firstOpinion,
	issue,
	mac,
	opinionTool,
	other,
	owner,
	pollOpinionMac,
	secondOpinion,
} from "./test-doc.ts";
import { updates } from "./updates.ts";

const app = new Hono<NextSaveEnv & PartnerSessionEnv>()
	.use("*", async (c, next) => {
		const actor = { slug: c.req.header("actor") ?? "joe", display: "Example" };
		c.set("partner", actor);
		c.set(
			"stamp",
			actor.slug === "job"
				? { job: "old_system", for_user: "joe" }
				: { user: actor.slug },
		);
		if (actor.slug === "viewer") {
			c.set("partner", { ...actor, slug: "joe" });
			c.set("stamp", { user: "joe" });
			c.set("partnerSession", {
				actor,
				id: "sample",
				appUserId: owner,
				csrfToken: "",
				googleAuthenticatedAt: new Date(),
				expiresAt: new Date(),
				lastSeenAt: null,
				readOnly: true,
			});
		}
		await next();
	})
	.route("/", docRoutes())
	.route("/", docHandledRoutes)
	.route("/", homeInbox)
	.route("/", homeVendorFocus)
	.route("/", updates);
const request = async (path: string, body?: object, actor = "joe") =>
	app.request(
		path,
		{
			headers: { actor, "Content-Type": "application/json" },
			...(body && { method: "POST", body: JSON.stringify(body) }),
		},
		{ ...backupEnv, HOME_INBOX_READ_SCHEMA: "next" },
	);
const dashboard = "/home/inbox?view=dashboard&contract=home-inbox.v6";
const handled = "/handled?view=updates";
const question = "Keep the revised plans private.";
const clarification = { kind: "clarification", text: "Which day works?" };
const leave = <T extends HomeDocNoteTarget>(target: T) => ({
	action: "leave",
	target,
	idempotency_key: randomUUID(),
	question,
});
const live = (conversation_id: string) =>
	request("/turns", {
		conversation_id,
		idempotency_key: randomUUID(),
		question: "Explain the options.",
	});
const post = (body: object, actor?: string) =>
	request("/home-notes", body, actor);
const ids = z.strictObject({ conversation_id: z.uuid(), turn_id: z.uuid() });
async function accepted(body: object) {
	const response = await post(body);
	assert.equal(response.status, 202, await response.clone().text());
	return ids.parse(await response.json());
}
async function read(path: string, actor?: string) {
	const response = await request(path, undefined, actor);
	assert.equal(response.status, 200, await response.clone().text());
	return response.json<unknown>();
}
const card = z.object({
	item_id: z.string(),
	card_id: z.string(),
	source_id: z.string(),
	open_url: z.string().nullable(),
	kind: z.string().optional(),
	doc_note: z
		.object({
			...ids.shape,
			state: z.string(),
			note: z.string().nullable(),
			text: z.string(),
			source_href: z.string().nullable(),
		})
		.optional(),
});
const group = z.object({ items: z.array(card) });
async function home(actor?: string) {
	const data = z
		.object({
			doc_notes: z.object({
				cleared: z.array(z.unknown()),
				directions: z.array(z.unknown()),
			}),
			inbox: group,
			reminders: group,
		})
		.parse(await read(dashboard, actor));
	const cards = [...data.inbox.items, ...data.reminders.items];
	return {
		...data.doc_notes,
		cards,
		notices: cards.filter((c) => c.kind === "doc_note"),
	};
}
async function step() {
	const deal = randomUUID(),
		id = randomUUID();
	await db.query(`begin; set local engine.user_id='${owner}';
 insert into deal(id,name,owner_user_id) values ('${deal}','Example ${deal}','${owner}');
 insert into next_step(id,deal_id,what,due_on) values ('${id}','${deal}','Inspect the site','2001-01-01');
 commit`);
	const target = async () => {
		const {
			rows: [row],
		} = await db.query<{ version: string }>(
			`select max(id)::text version from change where table_name='next_step' and record=jsonb_build_object('id',$1::uuid)`,
			[id],
		);
		assert.ok(row);
		return {
			kind: "step",
			item_id: `next_action:${id}`,
			base_version: `${row.version}:0:inbox`,
		} as const;
	};
	const edit = () =>
		db.query(
			`begin; set local engine.user_id='${owner}'; update next_step set what='New revision' where id='${id}'; commit`,
		);
	return { id, deal, edit, target, command: leave(await target()) };
}
async function start() {
	const credential = await issue(owner);
	const response = await mac.request(
		"/claim",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${credential}`,
				"Doc-Link-Prompt-Boundary": docLinkPromptBoundary,
				"Doc-Link-Work": "home_notes, continuity",
			},
			body: JSON.stringify({
				providers: [
					{
						provider: "claude",
						readiness: "ready",
						mail_readiness: "ready",
						resets_at: null,
						models: [],
					},
				],
			}),
		},
		backupEnv,
	);
	assert.equal(response.status, 200, await response.clone().text());
	const { claim_id, turn } = await response.json<{
		claim_id: string;
		turn: { id: string; context: unknown };
	}>();
	assert.equal(
		(await complete(credential, { claim_id, kind: "started" })).status,
		204,
	);
	return {
		turn,
		finish: (answer: object) =>
			complete(credential, {
				claim_id,
				kind: "answered",
				provider: "claude",
				answer,
			}),
	};
}
async function answer(result: object) {
	const response = await (await start()).finish(result);
	assert.equal(response.status, 204, await response.text());
}
async function race(a: Promise<Response>, b: Promise<Response>) {
	const results = await Promise.all([a, b]);
	assert.deepEqual(results.map((r) => r.status).sort(), [202, 409]);
	const winner = results.find((r) => r.status === 202);
	assert.ok(winner);
	return winner.json<unknown>();
}

test("a lost acceptance replays after failure and only one explicit retry appends", async () => {
	const { command } = await step();
	const lost = await post(command);
	assert.equal(lost.status, 202);
	const note = ids.parse(await lost.json());
	const pending = await home();
	assert.deepEqual(pending.cleared, [command.target]);
	assert.ok(!pending.cards.some((c) => c.item_id === command.target.item_id));
	const blocked = await live(note.conversation_id);
	assert.equal(blocked.status, 409);
	assert.equal(
		(await blocked.json<{ error: string }>()).error,
		"turn_in_progress",
	);
	await db.query("update doc_turn set state='failed' where id=$1", [
		note.turn_id,
	]);
	assert.deepEqual(
		await (await post({ ...command, question: ` ${question} ` })).json(),
		{ ...note, replayed: true },
	);
	const retry = () => ({
		...note,
		action: "retry",
		idempotency_key: randomUUID(),
	});
	const [card] = (await home()).notices;
	assert.deepEqual(card?.doc_note, {
		...note,
		state: "failed",
		note: question,
		text: card?.doc_note?.text,
		source_href: card?.doc_note?.source_href,
	});
	assert.equal(card?.card_id, `doc_note:${note.turn_id}`);
	assert.equal(card?.item_id, card?.card_id);
	assert.equal(card?.source_id, note.turn_id);
	assert.equal(
		card?.open_url,
		`/doc-chats?chat=${note.conversation_id}&turn=${note.turn_id}`,
	);
	assert.equal((await post({ ...retry(), question })).status, 400);
	const next = ids.parse(await race(post(retry()), post(retry())));
	assert.equal(next.conversation_id, note.conversation_id);
	assert.notEqual(next.turn_id, note.turn_id);
	const turns = await db.query(
		"select question,state,context #>> '{home_note,previous_turn_id}' as previous from doc_turn order by position",
	);
	assert.deepEqual(turns.rows, [
		{ question, state: "failed", previous: null },
		{ question, state: "queued", previous: note.turn_id },
	]);
	assert.deepEqual((await home()).notices, []);
	const receipts = await db.query(
		"select answer from save_receipt where verb='home-doc-note' and knowledge_user_id=$1 and answer->>'conversation_id'=$2 order by (answer->>'turn_id'=$3) desc",
		[owner, note.conversation_id, note.turn_id],
	);
	assert.deepEqual(receipts.rows, [{ answer: note }, { answer: next }]);
});

test("only the account partner can submit a strict command and keys cannot cross modes or owners", async () => {
	const { command } = await step();
	for (const fields of [
		{ owner },
		{ action: "approve" },
		{ context: {} },
		{ answer: {} },
		{ mail: "body" },
		{ question: " " },
		{ target: { ...command.target, owner } },
		{ target: { ...command.target, item_id: `notification:${randomUUID()}` } },
		{ target: { ...command.target, base_version: "current" } },
	])
		assert.equal((await post({ ...command, ...fields })).status, 400);
	for (const actor of ["viewer", "job", "former_partner"])
		assert.equal((await post(command, actor)).status, 403);
	assert.equal((await request("/home-notes?cover=other", command)).status, 403);
	assert.equal((await post(command, "dell")).status, 404);
	const send = client();
	const ask = { question, idempotency_key: randomUUID() };
	await send("/turns", 202, ask);
	assert.equal((await post({ ...command, ...ask })).status, 409);
	const note = await accepted(command);
	await send("/turns", 409, {
		question,
		idempotency_key: command.idempotency_key,
	});
	for (const r of [
		await post({ ...command, question: "Different" }),
		await post(command, "dell"),
	]) {
		assert.equal(r.status, 409);
		assert.equal((await r.json<{ error: string }>()).error, "key_reuse");
	}
	await client("dell")(`/conversations/${note.conversation_id}`, 404);
	assert.equal(
		(
			await post(
				{ ...note, action: "retry", idempotency_key: randomUUID() },
				"dell",
			)
		).status,
		404,
	);
	assert.deepEqual((await home("dell")).cleared, []);
	for (const response of [
		await read(`${dashboard}&cover=other`),
		await read("/home/inbox?view=dashboard"),
		await read(dashboard, "viewer"),
	])
		assert.ok(!JSON.stringify(response).includes("doc_notes"));
});

test("only one leave, reply or competing live continuation reserves the next position", async () => {
	const { command } = await step();
	const note = ids.parse(
		await race(post(command), post(leave(command.target))),
	);
	await answer(clarification);
	const reply = {
		action: "reply",
		question: "Friday",
		...note,
		idempotency_key: randomUUID(),
	};
	const next = ids.parse(
		await race(post(reply), post({ ...reply, idempotency_key: randomUUID() })),
	);
	await answer(clarification);
	assert.equal(
		(await post({ ...reply, idempotency_key: randomUUID() })).status,
		409,
	);
	await race(
		post({ ...reply, ...next, idempotency_key: randomUUID() }),
		live(note.conversation_id),
	);
	assert.deepEqual(
		(await db.query("select position from doc_turn order by position")).rows,
		[{ position: 1 }, { position: 2 }, { position: 3 }],
	);
});

const focus = z.object({
	intros: z.object({ items: z.array(z.object({ target: vendorFocusTarget })) }),
});

for (const [scenario, reply, workerTime, outcome] of [
	[
		"refuses the old date after a correction",
		"corrected",
		"original",
		"refusal",
	],
	["saves the date in the correction", "corrected", "updated", "answer"],
	[
		"refuses the old date after a withdrawal",
		"withdrawn",
		"original",
		"refusal",
	],
	[
		"refuses the old date after a reply without a date",
		"omitted",
		"original",
		"refusal",
	],
	["refuses an explicitly negated date", "negated", "updated", "refusal"],
	["saves the clarified date for a reminder", "reminder", "updated", "answer"],
] as const) {
	test(`an introduction note ${scenario}`, async (t) => {
		const architect = randomUUID();
		const contractor = randomUUID();
		const territory = randomUUID();
		await db.query(`begin; set local engine.user_id='${owner}';
 insert into role(slug,label) values ('vendor','Vendor') on conflict do nothing;
 insert into role(slug,label,category_of) values
 ('architect','Architect','vendor'),('contractor','Contractor','vendor') on conflict do nothing;
 insert into party(id,kind,name) values
 ('${architect}','person','Example Architect'),('${contractor}','person','Example Contractor');
 insert into party_email(party_id,address,label,is_primary) values
 ('${architect}','${architect}@example.test','work',true),('${contractor}','${contractor}@example.test','work',true);
 insert into party_role(party_id,role,owner_user_id,created_at,relationship_level) values
 ('${architect}','vendor','${owner}',now()-interval '180 days',2),('${contractor}','vendor','${owner}',now()-interval '180 days',2),
 ('${architect}','architect',null,now()-interval '180 days',null),('${contractor}','contractor',null,now()-interval '180 days',null);
 insert into territory(id,name) values ('${territory}','Example Territory ${territory}');
 insert into party_territory(party_id,territory_id) values ('${architect}','${territory}'),('${contractor}','${territory}');
 commit`);
		t.after(() =>
			db.query(`begin; set local engine.user_id='${owner}';
 delete from party_territory where territory_id='${territory}'; commit`),
		);
		const at = Date.now();
		t.mock.timers.enable({ apis: ["Date"], now: at });
		const original = new Date(at + 365 * 86_400_000).toISOString();
		const updated = new Date(at + 300_000).toISOString();
		const replies = {
			corrected: `Actually, defer this introduction until ${updated}.`,
			withdrawn: "No, do not defer this introduction.",
			omitted: "I still need to check the date.",
			negated: `Defer this introduction until ${updated}. No, do not defer until ${updated}.`,
			reminder: `Until ${updated}.`,
		};
		const intros = async () =>
			focus.parse(await read("/home/vendor-focus?entry=manual")).intros.items;
		const [item] = await intros();
		assert.equal(item?.target.kind, "vendor_intro");
		const note = await accepted({
			...leave(item.target),
			question:
				reply === "reminder"
					? "Remind me in five minutes."
					: `Defer this introduction until ${original}.`,
		});
		await answer({ kind: "clarification", text: "When should it come back?" });
		const followup = await accepted({
			...note,
			action: "reply",
			idempotency_key: randomUUID(),
			question: replies[reply],
		});
		await answer({
			kind: "answer",
			action: {
				kind: "defer",
				until: workerTime === "original" ? original : updated,
			},
		});
		const {
			rows: [saved],
		} = await db.query(
			"select answer->>'kind' as kind, answer#>>'{home_effect,returns_at}' as returns_at from doc_turn where id=$1",
			[followup.turn_id],
		);
		assert.deepEqual(saved, {
			kind: outcome,
			returns_at: outcome === "answer" ? updated : null,
		});
	});
}

async function chatsWithHomeHistory() {
	const note = await accepted((await step()).command);
	await answer(clarification);
	const send = client();
	const follow = await send("/turns", 202, {
		question: "Show the options.",
		idempotency_key: randomUUID(),
		conversation_id: note.conversation_id,
	});
	await answer({ kind: "answer", text: "Try Friday.", sources: [] });
	const fork = await send(
		`/conversations/${note.conversation_id}/turns/${follow.turn.id}/edit`,
		202,
		{ question: "What about Monday?", idempotency_key: randomUUID() },
	);
	const ordinary = await send("/turns", 202, {
		question: "List open deals.",
		idempotency_key: randomUUID(),
	});
	return { note, fork, ordinary };
}

test("read-only chat lists omit Home notes and forks retaining their history", async () => {
	const { note, ordinary } = await chatsWithHomeHistory();
	const list = z.object({ conversations: z.array(z.object({ id: z.uuid() })) });
	const { conversations } = list.parse(await read("/conversations", "viewer"));
	assert.deepEqual(conversations, [{ id: ordinary.conversation_id }]);
	const cursor = `/conversations?before=${note.conversation_id}`;
	assert.equal((await request(cursor, undefined, "viewer")).status, 404);
});

test("read-only chat detail hides Home history and still opens ordinary chats", async () => {
	const { note, fork, ordinary } = await chatsWithHomeHistory();
	for (const { conversation_id } of [note, fork]) {
		const path = `/conversations/${conversation_id}`;
		assert.match(JSON.stringify(await read(path)), /Which day works/);
		assert.equal((await request(path, undefined, "viewer")).status, 404);
	}
	assert.match(
		JSON.stringify(
			await read(`/conversations/${ordinary.conversation_id}`, "viewer"),
		),
		/List open deals/,
	);
});

test("a reply to a live clarification keeps the Ask Doc exchange without Home authority", async () => {
	const { conversation_id } = await accepted((await step()).command);
	await answer(clarification);
	assert.equal((await live(conversation_id)).status, 202);
	const when = {
		kind: "clarification",
		text: "What time?",
		sources: [],
		proposal: null,
	};
	await answer(when);
	await client()("/turns", 202, {
		conversation_id,
		idempotency_key: randomUUID(),
		question: "At three.",
	});
	const next = await claim(await issue(owner));
	assert.equal(next.conversation_id, conversation_id);
	assert.equal(next.turn.question, "At three.");
	assert.deepEqual(next.history, [
		{ question: "Explain the options.", answer: when },
	]);
	assert.equal(next.turn.context, null);
});

test("archive preserves a question and a failed live continuation restores it without sharing its history", async () => {
	const { command } = await step();
	const note = await accepted(command);
	await answer(clarification);
	const chat = `/conversations/${note.conversation_id}` as const;
	const send = client();
	await send(`${chat}/archive`, 200, { archived: true });
	const [notice] = (await home()).notices;
	assert.equal(notice?.doc_note?.state, "question");
	assert.equal(notice?.doc_note?.text, clarification.text);
	assert.equal(notice?.doc_note?.note, question);
	assert.ok(!JSON.stringify(await read(dashboard, "dell")).includes(question));
	const pending = await live(note.conversation_id);
	assert.equal(pending.status, 202);
	assert.deepEqual((await home()).notices, []);
	const credential = await issue(owner);
	const active = await claim(credential);
	assert.match(JSON.stringify(active.turn.context), /Inspect the site/);
	const summary = await opinionTool(
		credential,
		active.claim_id,
		"attention_summary",
		{},
	);
	assert.ok(!summary.isError, JSON.stringify(summary));
	assert.ok(
		!JSON.stringify(summary).includes(
			command.target.item_id.split(":")[1] ?? "",
		),
	);
	assert.match(JSON.stringify(active.turn.context), /Which day works/);
	assert.doesNotMatch(
		JSON.stringify(active.turn.context),
		/home_note|allowed_actions/,
	);
	await db.query(
		"update doc_turn set state='failed',claim_id=null,claim_state=null,claim_until=null where id=$1",
		[active.turn.id],
	);
	assert.equal((await home()).notices[0]?.doc_note?.state, "question");
	assert.equal((await live(note.conversation_id)).status, 202);
	const again = await claim(credential);
	assert.equal(
		(
			await complete(credential, {
				claim_id: again.claim_id,
				kind: "answered",
				answer: {
					kind: "answer",
					text: "Private follow-up",
					sources: [],
					proposal: null,
				},
			})
		).status,
		204,
	);
	const restored = await home();
	assert.deepEqual(restored.cleared, []);
	assert.deepEqual(restored.notices, []);
	assert.ok(restored.cards.some((c) => c.item_id === command.target.item_id));
	const share = await send(`${chat}/shares/preview`, 200, {
		recipient_user_id: other,
	});
	assert.deepEqual(share.turns, []);
	assert.equal(share.withheld_turn_count, 2);
	assert.equal(
		(
			await post({
				...note,
				action: "reply",
				question,
				idempotency_key: randomUUID(),
			})
		).status,
		409,
	);
});

test("a disconnected Link and expired work show one waiting notice until settlement", async () => {
	const note = await accepted((await step()).command);
	await db.query(
		"update doc_turn set created_at=now()-interval '10 minutes' where id=$1",
		[note.turn_id],
	);
	await issue(owner);
	const wait = (await home()).notices[0]?.doc_note;
	assert.equal(wait?.state, "waiting");
	assert.match(wait?.text ?? "", /Doc answers when your Mac is on/);
	const active = await start();
	assert.deepEqual((await home()).notices, []);
	await expire(note.turn_id);
	assert.equal((await home()).notices[0]?.doc_note?.state, "waiting");
	assert.notEqual((await active.finish(clarification)).status, 204);
	await client()(`/conversations/${note.conversation_id}`, 200);
	assert.equal((await home()).notices[0]?.doc_note?.state, "failed");
});

test("a newer version releases the card, invalidates retry and retires the old notice on leave", async () => {
	const { command, deal, edit, target } = await step();
	const note = await accepted(command);
	await db.query("update doc_turn set state='failed' where id=$1", [
		note.turn_id,
	]);
	await edit();
	const changed = await home();
	assert.deepEqual(changed.cleared, []);
	assert.equal(changed.notices[0]?.doc_note?.state, "changed");
	assert.ok(changed.notices[0]?.doc_note?.source_href?.includes(deal));
	assert.equal(
		(await post({ action: "retry", ...note, idempotency_key: randomUUID() }))
			.status,
		409,
	);
	assert.equal((await post(leave(command.target))).status, 409);
	await accepted(leave(await target()));
	assert.deepEqual((await home()).notices, []);
});

test("second opinions and edited forks on answered Home notes are claimable ordinary turns", async () => {
	const note = await accepted((await step()).command);
	await answer({ kind: "answer", action: { kind: "context", text: question } });
	const send = client();
	const path = `/conversations/${note.conversation_id}` as const;
	const first = (await send(path, 200)).turns[0];
	assert.ok(first && "home_note" in first && first.home_note === true);
	assert.equal(first.context, null);
	assert.doesNotMatch(JSON.stringify(first.answer), /home_effect|base_version/);
	const credential = await issue(owner);
	assert.equal((await pollOpinionMac(credential)).status, 204);
	const opinion = await send(`/turns/${note.turn_id}/second-opinion`, 202, {
		idempotency_key: randomUUID(),
		model: secondOpinion,
	});
	const second = await claimOpinion(credential);
	assert.equal(second.turn.id, opinion.turn.id);
	assert.doesNotMatch(JSON.stringify(second.turn.context), /home_note/);
	assert.equal(
		(
			await complete(credential, {
				claim_id: second.claim_id,
				kind: "failed",
				provider: secondOpinion.provider,
			})
		).status,
		204,
	);
	const fork = await send(`${path}/turns/${note.turn_id}/edit`, 202, {
		idempotency_key: randomUUID(),
		question: "Try a different plan",
	});
	const revised = await claimOpinion(credential);
	assert.equal(revised.turn.id, fork.turn.id);
	assert.doesNotMatch(
		JSON.stringify(revised.turn.context),
		/home_note|home_effect/,
	);
	assert.equal(revised.run_with.provider, firstOpinion.provider);
	assert.equal((await home()).directions.length, 1);
});

test("only the notice counts in attention, no chat text leaks and a child retry still opens", async () => {
	const { deal } = await step();
	const id = randomUUID();
	await db.query(`begin; set local engine.job='old_system';
 insert into home_update(id,user_id,deal_id,what,checklist_item_ref,due_on) values ('${id}','${owner}','${deal}','Check progress','demo',current_date);
 insert into attention_release_assignment(recipient_id,source_kind,source_id,tier) values ('${owner}','home_update','${id}',1) on conflict do nothing;commit`);
	const {
		rows: [r],
	} = await db.query<{ version: string }>(
		"select max(id)::text version from change where table_name='home_update' and record->>'id'=$1",
		[id],
	);
	assert.ok(r);
	const target = {
		kind: "update",
		item_id: `notification:${id}`,
		base_version: `${r.version}:0:inbox`,
	} as const;
	const count = "/updates/count?attention_tier=1";
	assert.deepEqual(await read(count), { unread_count: 1 });
	const note = await accepted(leave(target));
	assert.deepEqual(await read(count), { unread_count: 0 });
	await answer(clarification);
	const attention = await read("/updates?attention_tier=1");
	assert.deepEqual(await read(count), { unread_count: 1 });
	assert.match(
		JSON.stringify(attention),
		new RegExp(`doc_note:${note.turn_id}`),
	);
	assert.doesNotMatch(
		JSON.stringify(attention),
		/revised plans|Which day works|Check progress/,
	);
	assert.deepEqual(await read(count, "dell"), { unread_count: 0 });
	for (const view of [
		await read("/updates?attention_tier=1&cover=other"),
		await read("/updates?attention_tier=1", "viewer"),
	])
		assert.ok(!JSON.stringify(view).includes(note.turn_id));
	const lead = await exampleLead("Example lead");
	await db.query(
		`insert into doc_child_job(owner_user_id,conversation_id,parent_turn_id,lead_id,queue_position,idempotency_key,prompt,state,claim_id,created_at) values ($1,$2,$3,$4,1,gen_random_uuid(),'Review','failed',gen_random_uuid(),now()-interval '1 day')`,
		[owner, note.conversation_id, note.turn_id, lead.ref.id],
	);
	assert.equal(
		(await home()).cards.filter((c) => c.kind === "doc_child_job").length,
		1,
	);
	assert.deepEqual(await read(count), { unread_count: 2 });
});

test("refusal leaves the review open and does not count as handled", async () => {
	const { command } = await step();
	await accepted(command);
	await answer({ kind: "refusal", text: "Review required." });
	const view = await home();
	assert.equal(view.notices[0]?.doc_note?.state, "refused");
	assert.deepEqual(view.cleared, []);
	assert.ok(view.cards.some((c) => c.item_id === command.target.item_id));
	assert.deepEqual(
		z.object({ home_notes: z.array(z.unknown()) }).parse(await read(handled))
			.home_notes,
		[],
	);
});

test("private direction clears through Central midnight and accompanies a new claim until the record changes", async () => {
	const { command, edit } = await step();
	const note = await accepted(command);
	await answer({ kind: "answer", action: { kind: "context", text: question } });
	assert.equal((await post(leave(command.target))).status, 409);
	const direction = {
		target: command.target,
		text: question,
		conversation_id: note.conversation_id,
	};
	assert.deepEqual((await home()).directions, [direction]);
	await db.query(
		"update doc_turn set answered_at='2026-12-15T05:59:59Z' where id=$1",
		[note.turn_id],
	);
	const at = (time: string) =>
		nextPartnerRead(connectionString, "joe", (tx) =>
			readHomeInbox(tx, owner, "home-inbox.v6", time, connectionString),
		);
	const before = await at("2026-12-15T05:59:59.900Z");
	const after = await at("2026-12-15T06:00:00Z");
	assert.deepEqual(
		z.object({ doc_notes: z.unknown() }).parse(before).doc_notes,
		{ cleared: [command.target], directions: [direction] },
	);
	assert.deepEqual(
		z.object({ doc_notes: z.unknown() }).parse(after).doc_notes,
		{ cleared: [], directions: [direction] },
	);
	await accepted({
		...leave(command.target),
		question: "How should I proceed?",
	});
	const active = await start();
	assert.match(JSON.stringify(active.turn.context), /revised plans private/);
	await edit();
	assert.deepEqual((await home()).directions, []);
});

test("a shared timeline receives only the requested passage and handled stays private and additive", async () => {
	const { command, deal } = await step();
	const text = "The visit is Friday.";
	const note = await accepted({
		...command,
		question: `Save this note: ${text} Private reason.`,
	});
	await answer({ kind: "answer", action: { kind: "note", text } });
	const timeline = await nextPartnerRead(connectionString, "dell", (tx) =>
		tx
			.selectFrom("activity")
			.innerJoin("activity_about", "activity.id", "activity_about.activity_id")
			.select("activity.summary")
			.where("deal_id", "=", deal)
			.execute(),
	);
	assert.deepEqual(timeline, [{ summary: text }]);
	const updates = z.object({
		count: z.number(),
		items: z.array(z.unknown()),
		home_notes: z.array(
			z.object({
				...ids.shape,
				time: z.string(),
				text: z.string(),
				source_href: z.string().nullable(),
			}),
		),
	});
	const result = updates.parse(await read(handled));
	assert.equal(result.count, 0);
	assert.deepEqual(result.items, []);
	assert.equal(result.home_notes.length, 1);
	assert.equal(result.home_notes[0]?.turn_id, note.turn_id);
	assert.ok(result.home_notes[0]?.source_href?.includes(deal));
	assert.doesNotMatch(JSON.stringify(result), /Private reason/);
	assert.deepEqual(updates.parse(await read(handled, "dell")).home_notes, []);
	assert.deepEqual(
		updates.parse(await read(`${handled}&day=2001-01-01`)).home_notes,
		[],
	);
	for (const view of [
		await read("/handled"),
		await read(handled, "viewer"),
		await read(handled, "job"),
		await read(`${handled}&cover=other`),
	])
		assert.ok(!JSON.stringify(view).includes("home_notes"));
});

test("a changed eligible watch stops clearing before refresh without a write and mailbox loss redacts the notice", async () => {
	const thread = randomUUID();
	async function deliver(minutes: number) {
		const id = randomUUID();
		await db.query(`begin;set local engine.job='old_system';
 insert into activity(id,kind,happened_at) values ('${id}','email',now()-interval '${minutes} minutes');
 insert into email(activity_id,message_id,conversation_id,sender,subject,body) values ('${id}','${id}','${thread}','sender@example.test','Site plans','Sample mail');
 insert into email_mailbox(activity_id,user_id) values ('${id}','${owner}');
 insert into activity_about(activity_id,party_id) values ('${id}','${owner}');commit`);
		return id;
	}
	const id = await deliver(5);
	const now = new Date().toISOString();
	const watch = await docLinkOwnerTransaction(
		connectionString,
		owner,
		async (tx) => {
			const key = `thread:${id}`;
			assert.ok(
				await changeWatch(
					tx,
					{
						action: "create",
						key,
						detail: "Plans",
						due: "2001-01-01T00:00:00Z",
					},
					now,
				),
			);
			return (await readWatches(tx, now)).find((w) => w.choice?.key === key);
		},
	);
	assert.ok(watch);
	const target = {
		kind: "watch",
		id: watch.id,
		version: watch.version,
	} as const;
	assert.equal((await post(leave(target), "dell")).status, 404);
	await accepted(leave(target));
	const rows = async () =>
		(await db.query("select * from doc_watch where id=$1", [watch.id])).rows;
	const before = await rows();
	assert.deepEqual((await home()).cleared, [target]);
	await deliver(1);
	assert.deepEqual((await home()).cleared, []);
	assert.deepEqual(await rows(), before);
	await db.query(
		"with stamp as (select set_config('engine.job','old_system',true)) delete from email_mailbox using stamp where activity_id=$1",
		[id],
	);
	const notice = (await home()).notices[0]?.doc_note;
	assert.equal(notice?.state, "changed");
	assert.equal(notice.note, null);
	assert.equal(notice.source_href, null);
});

test("only the post-edit step revision clears and another edit immediately restores it", async () => {
	const { command, target, edit, id } = await step();
	const what = "Confirm inspection";
	await accepted({ ...command, question: what });
	await answer({ kind: "answer", action: { kind: "step", what } });
	const saved = await target();
	assert.notEqual(saved.base_version, command.target.base_version);
	assert.deepEqual((await home()).cleared, [saved]);
	await edit();
	const restored = await home();
	assert.deepEqual(restored.cleared, []);
	assert.ok(restored.cards.some((c) => c.source_id === id));
});

test("one private note in a grouped filing leaves its independent sibling visible", async () => {
	const { deal } = await step();
	const thread = randomUUID();
	for (const hour of [10, 11]) {
		const id = randomUUID();
		await db.query(`begin; set local engine.job='old_system';
insert into activity(id,kind,happened_at) values ('${id}','email','2026-12-14T${hour}:00Z');
insert into email(activity_id,message_id,conversation_id,sender,subject,body,authored,history) values ('${id}','${id}','${thread}','demo@example.test','Plans ${hour}','Check plans.','Check plans.','');
insert into email_mailbox(activity_id,user_id) values ('${id}','${owner}');
insert into activity_about(activity_id,party_id) values ('${id}','${owner}');
insert into proposal(id,kind,activity_id,activity_kind,deal_id,evidence,proposed_by_job) values ('${randomUUID()}','file_to_deal','${id}','email','${deal}','Check plans.','old_system');commit`);
	}
	const filing = async () =>
		z
			.object({
				inbox: z.object({
					items: z.array(
						z.object({
							item_id: z.string(),
							base_version: z.string(),
							filing_members: z
								.array(
									z.object({
										proposal_id: z.uuid(),
										activity_id: z.uuid(),
										routing_revision: z.string(),
									}),
								)
								.nullish(),
						}),
					),
				}),
			})
			.parse(await read(dashboard))
			.inbox.items.find((c) => c.filing_members?.length);
	const first = await filing();
	const selected = first?.filing_members?.find((m) =>
		first.item_id.endsWith(m.proposal_id),
	);
	assert.ok(first && selected);
	assert.equal(first.filing_members?.length, 2);
	const target = {
		kind: "proposal",
		item_id: first.item_id,
		base_version: first.base_version,
		...selected,
	} as const;
	await accepted(leave(target));
	assert.deepEqual((await home()).cleared, [target]);
	assert.ok(
		(await filing())?.filing_members?.some(
			(m) => m.proposal_id !== selected.proposal_id,
		),
	);
});
