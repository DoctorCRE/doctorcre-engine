import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { sql } from "kysely";
import type { PrepareDealEmail } from "../doc-deal-contract.ts";
import { docLinkOwnerTransaction } from "../doc-link.ts";
import { changeDecisionWatch, readWatches } from "../doc-watches.ts";
import { copyTest } from "../test-copy.ts";
import { quietEmail } from "../test-follow-up.ts";
import { readNudges, reconcileNudges, validateNudgeSource } from "./nudge.ts";

const tue = "2026-12-15T06:00:00.000Z";
async function fixture(t: TestContext) {
	const { db, setup, cleanup, connectionString } = copyTest();
	await setup();
	t.after(cleanup);
	const owner = randomUUID(),
		other = randomUUID(),
		deal = randomUUID(),
		broker = randomUUID();
	const write = (text: string) =>
		db.query(`begin;set local engine.user_id='${owner}';${text};commit;`);
	await write(`insert into party(id,kind,name) values ('${owner}','person','Fixture One'),('${other}','person','Fixture Two'),('${broker}','person','Fixture Broker');
 insert into app_user(id,slug,is_account_partner) values ('${owner}','joe',true),('${other}','dell',true);
 insert into role(slug,label) values ('listing_agent','Listing agent') on conflict do nothing;
 insert into deal(id,name,owner_user_id,created_at) values ('${deal}','Sample', '${owner}','2026-12-02T05:59Z');
 insert into party_email(party_id,address,label) values ('${broker}','broker@example.test','work'),('${owner}','first@example.test','work'),('${other}','other@example.test','work');
 insert into deal_party(deal_id,party_id,role) values ('${deal}','${broker}','listing_agent')`);
	const read = (now = tue, user: string = owner) =>
		docLinkOwnerTransaction(connectionString, user, (tx) =>
			readNudges(tx, user, now),
		);
	const date = async (day: string, confirmed = true) => {
		const id = randomUUID();
		await write(`insert into critical_date(id,deal_id,kind,due_on,source) values ('${id}','${deal}','other','${day}','Fixture');
 ${confirmed ? `update critical_date set status='open' where id='${id}'` : ""}`);
		return id;
	};
	const prepare: PrepareDealEmail = async (tx, source, audience, fields) => {
		assert.equal(source.kind, "nudge");
		assert.equal(audience, "broker");
		assert.equal(fields.recipient_party_id, broker);
		const id = randomUUID();
		const proposal = {
			kind: "new_email",
			target: { ref: { kind: "deal", id: deal } },
			recipients: [fields.recipient],
			subject: fields.subject,
			body: fields.body,
		};
		await sql`insert into doc_conversation(id,owner_user_id) values (${id},${owner})`.execute(
			tx,
		);
		await sql`insert into doc_turn(id,owner_user_id,conversation_id,position,idempotency_key,request_hash,question,state,answer,answered_by)
 values (${id},${owner},${id},1,gen_random_uuid(),'test','Update?','answered',${JSON.stringify({ proposal })}::jsonb,null)`.execute(
			tx,
		);
		await sql`insert into doc_email_draft(id,owner_user_id,conversation_id,target_kind,target_id,recipients,subject,body)
 values (${id},${owner},${id},'deal',${deal},${proposal.recipients},${fields.subject},${fields.body})`.execute(
			tx,
		);
		return {
			kind: "prepared",
			conversation_id: id,
			draft: { kind: "doc_email", turn_id: id, version: 1 },
		};
	};
	const reconcile = (now = tue) =>
		reconcileNudges(connectionString, owner, now, prepare);
	return {
		db,
		write,
		owner,
		deal,
		other,
		broker,
		read,
		date,
		connectionString,
		reconcile,
	};
}

test("Central midnight starts day 14 and the inclusive seven-day window, keeping each late and proposed date", async (t) => {
	const f = await fixture(t);
	assert.equal((await f.read("2026-12-15T05:59:59Z")).decisions.length, 0);
	const stalled = (await f.read()).decisions[0];
	assert.equal(stalled?.target, `stalled:${f.deal}`);
	assert.equal(stalled.due_on, "2026-12-15");
	assert.equal(stalled.deal_name, "Sample");
	assert.equal(stalled.summary, "Deal created on Dec 1, 2026 · 14 days quiet");
	assert.deepEqual(
		stalled.evidence.map((entry) => entry.label),
		[stalled.deal_name, stalled.summary],
	);
	assert.equal(
		(await f.read("2026-12-22T06:00:00Z")).decisions[0]?.summary,
		"Deal created on Dec 1, 2026 · 21 days quiet",
	);
	const late = await f.date("2026-12-13"),
		today = await f.date("2026-12-15"),
		verify = await f.date("2026-12-22", false);
	await f.date("2026-12-23");
	assert.equal((await f.read("2026-12-15T05:59:59Z")).decisions.length, 2);
	const { decisions } = await f.read();
	assert.deepEqual(
		decisions.map((d) => d.target),
		[late, today, verify].map((id) => `deadline:${f.deal}:${id}`),
	);
	assert.deepEqual(
		decisions.slice(0, 3).map((d) => d.reason),
		["Late by 2 days", "Today", "Confirm date"],
	);
	assert.ok(decisions[0]?.evidence.some((e) => e.label.includes("2026-12-01")));
	assert.deepEqual((await f.read(tue, f.other)).decisions, []);
	await f.write(
		`update critical_date set due_on='2027-01-10' where id='${late}';delete from deal_party where deal_id='${f.deal}'`,
	);
	await f.reconcile();
	const internal = await f.read();
	assert.equal(internal.decisions.length, 3);
	assert.ok(
		internal.decisions.every((d) => d.questions.length && !d.effects.length),
	);
});

test("Friday broker request appears Tuesday, controls bind to the source and an answer leaves the independent date", async (t) => {
	const f = await fixture(t);
	await f.date("2026-12-17", false);
	const id = await quietEmail(f.db, f.deal, f.owner, "request", {
		sender: "first@example.test",
		to: ["other@example.test", "broker@example.test"],
		body: "Please confirm availability.",
	});
	await f.write(
		`update activity set happened_at='2026-12-12T05:59Z' where id='${id}'`,
	);
	for (const now of ["2026-12-13T18:00Z", "2026-12-15T05:59Z"])
		assert.equal((await f.read(now)).decisions.length, 1);
	const mail = (await f.read()).decisions.find(
		(d) => d.source.kind === "thread",
	);
	assert.ok(mail);
	assert.equal(mail.due_on, "2026-12-15");
	assert.deepEqual(mail.source, {
		kind: "thread",
		activity_id: id,
		request: "Please confirm availability.",
	});
	const control = () =>
		docLinkOwnerTransaction(f.connectionString, f.owner, (tx) =>
			changeDecisionWatch(
				tx,
				{
					action: "snooze",
					basis: mail.digest,
					target: mail.target,
					watch: null,
					idempotency_key: randomUUID(),
				},
				tue,
			),
		);
	assert.equal(await control(), true);
	assert.equal(await control(), false);
	assert.equal((await f.read()).decisions.length, 1);
	assert.equal((await f.read("2026-12-15T07:00Z")).decisions.length, 2);
	const reply = await quietEmail(f.db, f.deal, f.owner, "request", {
		sender: "broker@example.test",
		body: "Confirmed.",
	});
	await f.write(
		`update activity set happened_at='2026-12-15T07:01Z' where id='${reply}'`,
	);
	assert.deepEqual(
		(await f.read("2026-12-15T07:02Z")).decisions.map((d) => d.source.kind),
		["deadline"],
	);
});

test("standing refresh races reuse one private draft, a moved date withdraws it without overwriting edits", async (t) => {
	const f = await fixture(t);
	t.mock.timers.enable({ apis: ["Date"], now: Date.parse(tue) });
	const date = await f.date("2026-12-16");
	await f.date("2026-12-17", false);
	await Promise.all([f.reconcile(), f.reconcile()]);
	const first = await f.read();
	const d = first.decisions[0];
	assert.ok(d);
	const effect = d.effects.find((e) => e.kind === "draft");
	assert.ok(effect?.draft.kind === "doc_email");
	const draft = effect.draft;
	assert.equal((await f.db.query("select from doc_nudge_draft")).rowCount, 1);
	const validate = (version: number) =>
		docLinkOwnerTransaction(f.connectionString, f.owner, (tx) =>
			validateNudgeSource(
				tx,
				{
					kind: "nudge",
					owner_user_id: f.owner,
					deal_id: f.deal,
					target: d.target,
					digest: d.digest,
				},
				{ ...draft, version },
				"approval",
			),
		);
	assert.equal((await validate(1)).kind, "current");
	await f.write(`update doc_email_draft set body='Partner edit',version=version+1 where id='${draft.turn_id}';
 update critical_date set due_on='2026-12-19' where id='${date}'`);
	assert.equal((await validate(2)).kind, "refused");
	await f.reconcile();
	assert.deepEqual((await f.read()).withdrawn, [{ ...draft, version: 2 }]);
	assert.deepEqual(
		(await f.db.query("select body from doc_email_draft")).rows,
		[{ body: "Partner edit" }],
	);
	assert.equal(
		(await f.db.query("select from reply_draft_release")).rowCount,
		0,
	);
});

test("overnight quiet hours defer preparation through the spring clock change", async (t) => {
	const f = await fixture(t);
	await f.date("2026-03-09");
	await f.write(
		`insert into user_preference(user_id,time_zone,quiet_from,quiet_until) values ('${f.owner}','America/Chicago','22:00','07:00')`,
	);
	const before = "2026-03-08T11:59Z",
		after = "2026-03-08T12:00Z";
	await f.reconcile(before);
	assert.deepEqual((await f.read(before)).decisions, []);
	assert.equal((await f.db.query("select from doc_nudge_draft")).rowCount, 0);
	await f.reconcile(after);
	assert.equal((await f.read(after)).decisions[0]?.effects[0]?.kind, "draft");
});

test("an explicit candidate can be checked before insertion, never approved without its binding", async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now: Date.parse(tue) });
	const f = await fixture(t);
	const d = (await f.read()).decisions[0];
	assert.ok(d);
	const check = (phase: "edit" | "approval") =>
		docLinkOwnerTransaction(f.connectionString, f.owner, (tx) =>
			validateNudgeSource(
				tx,
				{
					kind: "nudge",
					owner_user_id: f.owner,
					deal_id: f.deal,
					target: d.target,
					digest: d.digest,
				},
				{ kind: "doc_email", turn_id: randomUUID(), version: 1 },
				phase,
			),
		);
	assert.equal((await check("approval")).kind, "refused");
	assert.equal((await check("edit")).kind, "current");
	await f.reconcile();
	assert.equal((await check("edit")).kind, "refused");
});

test("Doc-only prepares privately, end survives refresh, and only deliberate recreation reopens the target", async (t) => {
	const f = await fixture(t);
	const d = (await f.read()).decisions[0];
	assert.ok(d);
	const act = async (
		action: "delivery" | "end" | "create",
		basis = d.digest,
	) => {
		const {
			rows: [watch],
		} = await f.db.query<{ id: string; version: number }>(
			"select id,version from doc_watch where not ended",
		);
		return docLinkOwnerTransaction(f.connectionString, f.owner, (tx) =>
			changeDecisionWatch(
				tx,
				{
					target: d.target,
					basis,
					action,
					watch: watch ?? null,
					idempotency_key: randomUUID(),
				},
				tue,
			),
		);
	};
	assert.equal(await act("delivery", "0".repeat(64)), false);
	assert.equal(await act("delivery"), true);
	await f.reconcile();
	assert.equal((await f.read()).decisions.length, 0);
	assert.equal((await f.db.query("select from doc_nudge_draft")).rowCount, 1);
	assert.equal(await act("end"), true);
	await f.reconcile();
	assert.equal((await f.read()).decisions.length, 0);
	assert.equal(await act("delivery"), false);
	assert.equal(await act("create"), true);
	assert.equal((await f.read()).decisions.length, 1);
});

test("a newer file keeps a stalled chase internal until review", async (t) => {
	const f = await fixture(t);
	await f.reconcile();
	const before = await f.read();
	const generated = before.decisions[0]?.effects.find(
		(e) => e.kind === "draft",
	);
	assert.ok(generated);
	await f.write(`insert into document_kind(slug,label) values ('offer','Offer') on conflict do nothing;
 insert into document(name,r2_key,deal_id,kind,content_type,sha256,bytes)
 values ('New.pdf','new','${f.deal}','offer','application/pdf',repeat('a',64),20)`);
	await f.reconcile();
	const after = await f.read();
	assert.deepEqual(after.withdrawn, [generated.draft]);
	assert.equal(after.decisions[0]?.effects.length, 0);
	assert.equal((await f.db.query("select from doc_nudge_draft")).rowCount, 1);
});

test("custom thread due time wins and neither client-only nor inbound mail becomes a broker chase", async (t) => {
	const f = await fixture(t);
	const send = async (conversation: string, to: string[]) => {
		const id = await quietEmail(f.db, f.deal, f.owner, conversation, {
			sender: "first@example.test",
			to,
		});
		await f.write(
			`update activity set happened_at='2026-12-11T14:30Z' where id='${id}'`,
		);
		return id;
	};
	const mail = await send("Budget", ["broker@example.test"]);
	await send("Client", ["client@example.test"]);
	const inbound = await quietEmail(f.db, f.deal, f.owner, "Incoming", {
		sender: "broker@example.test",
	});
	await f.write(`update activity set happened_at='2026-12-11T14:00Z' where id='${inbound}';
 insert into doc_watch(owner_user_id,target,settings)
 values ('${f.owner}','thread:${mail}','{"key":"thread:${mail}","due":"2026-12-16T16:00:00Z","detail":"budget"}')`);
	assert.deepEqual((await f.read()).decisions, []);
	const after = await f.read("2026-12-16T16:00Z");
	assert.deepEqual(
		after.decisions.map((d) => d.target),
		[`thread:${mail}`],
	);
});

test("an ended thread watch stays listed while its request is live or it keeps a private note", async (t) => {
	const f = await fixture(t);
	const live = await quietEmail(f.db, f.deal, f.owner, "request", {
		sender: "first@example.test",
		to: ["broker@example.test"],
		body: "Please confirm availability.",
	});
	const noted = await quietEmail(f.db, f.deal, f.owner, "noted");
	await f.write(
		`update activity set happened_at='2026-12-12T05:59Z' where id='${live}'`,
	);
	const watch = (mail: string, note: string | null) =>
		`('${f.owner}','thread:${mail}','${JSON.stringify({ action: "create", key: `thread:${mail}` })}',true,${note === null ? "null,null" : `'${note}','${"0".repeat(64)}'`})`;
	await f.db.query(
		`insert into next.doc_watch(owner_user_id,target,settings,ended,note,note_revision) values ${watch(live, null)},${watch(noted, "Private recap")}`,
	);
	const items = await docLinkOwnerTransaction(
		f.connectionString,
		f.owner,
		(tx) => readWatches(tx, tue, false, true, true),
	);
	assert.deepEqual(
		items
			.map((i) => [i.state, i.choice?.key ?? null, i.note])
			.sort((a, b) => String(a[2]).localeCompare(String(b[2]))),
		[
			["ended", `thread:${live}`, null],
			["ended", null, "Private recap"],
		],
	);
});
