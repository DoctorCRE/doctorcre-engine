import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { sql, type Transaction } from "kysely";
import type { HomeDocBinding, HomeDocTarget } from "../shared/home-doc-note.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { changeWatch, readWatches } from "./doc-watches.ts";
import { applyHomeDocAction } from "./home-doc-action.ts";
import { lockHomeDocSource, readHomeDocSources } from "./home-doc-source.ts";
import {
	readHomeDealDecisions,
	readHomeReviewCards,
} from "./home-inbox-review.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { SaveRefusal } from "./save.ts";
import { copyTest } from "./test-copy.ts";
import { blockedBy } from "./test-lock.ts";

const now = "2026-12-15T16:00:00.000Z";
const until = "2099-12-18T16:00:00.000Z";
async function fixture(t: TestContext) {
	const { db, setup, cleanup, connectionString } = copyTest();
	await setup();
	t.after(cleanup);
	const owner = randomUUID(),
		other = randomUUID(),
		deal = randomUUID(),
		vendor = randomUUID(),
		step = randomUUID(),
		update = randomUUID(),
		date = randomUUID();
	const write = (body: string) =>
		db.query(`begin; set local engine.user_id='${owner}'; ${body}; commit;`);
	await write(`insert into party(id,kind,name) values ('${owner}','person','Alex Example'),('${other}','person','Lee Example'),('${vendor}','person','Demo Vendor');
 insert into app_user(id,slug,is_account_partner) values ('${owner}','partner_a',true),('${other}','partner_b',true);
 insert into phase(slug,label) values ('dead','Dead') on conflict do nothing;
 insert into role(slug,label) values ('vendor','Vendor') on conflict do nothing;
 insert into party_role(party_id,role,owner_user_id,created_at) values ('${vendor}','vendor','${owner}','2020-01-01 12:00Z');
 insert into deal(id,name,owner_user_id) values ('${deal}','Demo project','${owner}');
 insert into next_step(id,deal_id,what,due_on) values ('${step}','${deal}','Check plans','2026-12-15');
 insert into home_update(id,user_id,deal_id,what,checklist_item_ref,due_on) values ('${update}','${owner}','${deal}','Check progress','demo','2026-12-15');
 insert into critical_date(id,deal_id,kind,due_on,source) values ('${date}','${deal}','other','2026-12-17','Demo schedule');
 update critical_date set status='open' where id='${date}'`);
	const run = <T>(
		fn: (tx: Transaction<DB>) => Promise<T>,
		user: string = owner,
	) => docLinkOwnerTransaction(connectionString, user, fn);
	const target = async (
		kind: "step" | "update",
		id: string = kind === "step" ? step : update,
	) => {
		const {
			rows: [row],
		} = await db.query<{ version: string }>(
			`select coalesce(max(id),0)::text as version from change where table_name=$1 and record=jsonb_build_object('id',$2::uuid)`,
			[kind === "step" ? "next_step" : "home_update", id],
		);
		assert.ok(row);
		return {
			kind,
			item_id: `${kind === "step" ? "next_action" : "notification"}:${id}`,
			base_version: `${row.version}:0:inbox`,
		};
	};
	const bind = (target: HomeDocTarget, user?: string) =>
		run(async (tx) => (await lockHomeDocSource(tx, target, now)).binding, user);
	const act = (binding: HomeDocBinding, question: string, action: unknown) =>
		run((tx) =>
			applyHomeDocAction(tx, binding, {
				turn_id: randomUUID(),
				instructions: [question],
				action,
				now,
			}),
		);
	const decision = async () => {
		const d = await run(async (tx) =>
			(await readHomeDealDecisions(tx, owner, now)).decisions.find(
				(d) => d.key === `deadline:${deal}:${date}`,
			),
		);
		assert.ok(d);
		return { kind: "decision", key: d.key, digest: d.digest } as const;
	};
	const mail = async (
		thread: string = randomUUID(),
		draft = false,
		hour = 10,
	) => {
		const id = randomUUID(),
			proposal = randomUUID(),
			reply = randomUUID();
		await write(`set local engine.job='old_system';
 insert into activity(id,kind,happened_at) values ('${id}','email','2026-12-14T${hour}:00Z');
 insert into email(activity_id,message_id,conversation_id,sender,subject,body,authored,history) values ('${id}','${id}','${thread}','demo@example.test','Plans ${hour}','Check plans ${hour}.','Check plans ${hour}.','');
 insert into email_mailbox(activity_id,user_id) values ('${id}','${owner}');
 insert into activity_about(activity_id,party_id) values ('${id}','${owner}');
 ${draft ? `insert into reply_draft(id,email_activity_id,owner_user_id,proposed_by_job,subject,body,evidence) values ('${reply}','${id}','${owner}','old_system','Re: Plans','Working on it.','Check plans ${hour}.');` : ""}
 insert into proposal(id,kind,activity_id,activity_kind,deal_id,evidence,proposed_by_job) values ('${proposal}','file_to_deal','${id}','email','${deal}','Check plans ${hour}.','old_system')`);
		return { id, proposal, reply, thread };
	};
	const review = async (id: string) => {
		const cards = await run((tx) =>
			readHomeReviewCards(
				tx,
				owner,
				null,
				true,
				undefined,
				now,
				undefined,
				true,
			),
		);
		for (const card of cards) {
			const anchor = { item_id: card.item_id, base_version: card.base_version };
			if ("reply_draft_id" in card && card.reply_draft_id === id)
				return {
					...anchor,
					kind: "reply_draft",
					id,
					version: Number(card.source_version),
				} as const;
			const ref =
				card.filing_members?.find((r) => r.proposal_id === id) ??
				card.suggestions?.find((r) => r.id === id);
			if (ref)
				return {
					...anchor,
					kind: "proposal",
					proposal_id: id,
					activity_id: ref.activity_id,
					routing_revision: ref.routing_revision,
				} as const;
		}
		assert.fail("Missing review member");
	};
	const job = (targets: HomeDocTarget[], at: string) =>
		nextTransaction(connectionString, "job", async (tx) => {
			await sql`select set_config('engine.user_id',${owner},true)`.execute(tx);
			return readHomeDocSources(tx, targets, at);
		});
	return {
		db,
		write,
		run,
		owner,
		other,
		step,
		deal,
		vendor,
		update,
		date,
		target,
		bind,
		act,
		decision,
		mail,
		review,
		job,
	};
}

test("one exact step edit keeps owner and dates, one requested passage reaches the deal timeline", async (t) => {
	const f = await fixture(t);
	const b = await f.bind(await f.target("step"));
	const result = await f.act(
		b,
		"Change the step to Check new plans and hold until Friday.",
		{ kind: "step", what: "Check new plans", hold_until: "2026-12-18" },
	);
	assert.notEqual(result.version, b.version);
	assert.deepEqual(
		(
			await f.db.query(
				"select what,due_on::text,hold_until::text,owner_party_id from next_step where id=$1",
				[f.step],
			)
		).rows,
		[
			{
				what: "Check new plans",
				due_on: "2026-12-15",
				hold_until: "2026-12-18",
				owner_party_id: f.owner,
			},
		],
	);
	const note = await f.act(
		await f.bind(await f.target("update")),
		"Add this deal note: Plans confirmed. Keep my reasoning private.",
		{ kind: "note", text: "Plans confirmed." },
	);
	assert.deepEqual(
		(
			await f.db.query(
				"select a.id,a.summary from activity a join activity_about l on l.activity_id=a.id where l.deal_id=$1 and a.kind='note'",
				[f.deal],
			)
		).rows,
		[{ id: note.result_id, summary: "Plans confirmed." }],
	);
});

test("step dates must match their own due and hold clauses", async (t) => {
	const f = await fixture(t);
	const b = await f.bind(await f.target("step"));
	const question = "Change the due date to Friday and hold until Monday";
	const friday = "2026-12-18";
	const monday = "2026-12-21";
	for (const dates of [
		{ due_on: monday, hold_until: friday },
		{ due_on: monday },
		{ hold_until: friday },
	]) {
		await assert.rejects(
			f.act(b, question, { kind: "step", ...dates }),
			SaveRefusal,
		);
	}
	await assert.rejects(
		f.act(b, "Change the due date to Friday and review Monday.", {
			kind: "step",
			due_on: monday,
		}),
		SaveRefusal,
	);
	await assert.rejects(
		f.act(b, "Hold until Monday and change the due date to Friday.", {
			kind: "step",
			hold_until: friday,
		}),
		SaveRefusal,
	);
	await f.act(b, question, {
		kind: "step",
		due_on: friday,
		hold_until: monday,
	});
	assert.deepEqual(
		(await f.db.query("select due_on::text,hold_until::text from next_step"))
			.rows,
		[{ due_on: friday, hold_until: monday }],
	);
});

test("a weekday in step wording cannot supply a due date or hold", async (t) => {
	const f = await fixture(t);
	const b = await f.bind(await f.target("step"));
	for (const [question, dates] of [
		["Change the step to Call Monday, due Friday", { due_on: "2026-12-21" }],
		["Change the step to Call Monday", { due_on: "2026-12-21" }],
		["Change the step to Call Monday", { hold_until: "2026-12-21" }],
		[
			'Change the step to "Call Monday, due Friday, please"',
			{ due_on: "2026-12-18" },
		],
		["Due Friday, due Monday", { due_on: "2026-12-18" }],
		["Add a deal note: Call Monday, due Friday", { due_on: "2026-12-18" }],
	] as const)
		await assert.rejects(
			f.act(b, question, { kind: "step", ...dates }),
			SaveRefusal,
			question,
		);
});

test("the explicit due clause sets Friday independently of Call Monday", async (t) => {
	const f = await fixture(t);
	const b = await f.bind(await f.target("step"));
	await f.act(b, "Change the step to Call Monday, due Friday", {
		kind: "step",
		what: "Call Monday",
		due_on: "2026-12-18",
	});
	assert.deepEqual(
		(await f.db.query("select what,due_on::text,hold_until from next_step"))
			.rows,
		[{ what: "Call Monday", due_on: "2026-12-18", hold_until: null }],
	);
});

for (const question of [
	"Snooze until Friday; deadline Monday",
	"Park until Friday and by Monday",
])
	test(`step dates follow their markers in “${question}”`, async (t) => {
		const f = await fixture(t);
		const b = await f.bind(await f.target("step"));
		await f.act(b, question, {
			kind: "step",
			hold_until: "2026-12-18",
			due_on: "2026-12-21",
		});
		assert.deepEqual(
			(await f.db.query("select due_on::text,hold_until::text from next_step"))
				.rows,
			[{ due_on: "2026-12-21", hold_until: "2026-12-18" }],
		);
	});

test("a shared deal note refuses private or Doc-only wording", async (t) => {
	const f = await fixture(t);
	const b = await f.bind(await f.target("update"));
	for (const text of [
		"Plans confirmed, but keep this to yourself: pricing was too high.",
		"Keep the initial price between us.",
		"Keep this to yourself.",
		"Only for Doc.",
		"Don't share the initial price.",
		"Do not share the initial price.",
		"Just for Doc.",
		"For Doc only.",
		"Not for the client.",
		"Off the record.",
		"Confidential to Doc.",
		"Internal only.",
		"Internal   only.",
		"Plans confirmed. The following is only for Doc: preliminary pricing was too high.",
		"Plans confirmed, but keep the initial price private.",
		"Plans confirmed (Doc-only: preliminary pricing was too high).",
		"Plans confirmed, for your eyes only: the price was too high.",
	]) {
		for (const passage of [text, `"${text}"`]) {
			await assert.rejects(
				f.act(b, `Add a deal note: ${passage}`, { kind: "note", text }),
				SaveRefusal,
				passage,
			);
		}
	}
	await assert.rejects(
		f.act(b, 'Add a deal note: "Plans confirmed." This is only for Doc.', {
			kind: "note",
			text: "Plans confirmed.",
		}),
		SaveRefusal,
	);
	assert.equal(
		(await f.db.query("select id from activity where kind='note'")).rowCount,
		0,
	);
	const text = "Plans confirmed. Delivery Friday.";
	await f.act(b, `Add a deal note: “${text}”`, { kind: "note", text });
	assert.deepEqual(
		(await f.db.query("select summary from activity where kind='note'")).rows,
		[{ summary: text }],
	);
});

test("only an isolated shared passage reaches the timeline", async (t) => {
	const f = await fixture(t);
	const b = await f.bind(await f.target("update"));
	const text = "Plans confirmed and pricing was too high.";
	await assert.rejects(
		f.act(b, `Add a deal note: ${text}`, { kind: "note", text }),
		SaveRefusal,
	);
	await f.act(b, `Add a deal note: "${text}" Keep my rationale private.`, {
		kind: "note",
		text,
	});
	assert.deepEqual(
		(await f.db.query("select summary from activity where kind='note'")).rows,
		[{ summary: text }],
	);
});

test("private entrance describes a property in a shared note", async (t) => {
	const f = await fixture(t);
	const b = await f.bind(await f.target("update"));
	const text = "Tenant needs a private entrance.";
	await f.act(b, `Add a deal note: ${text}`, { kind: "note", text });
	assert.deepEqual(
		(await f.db.query("select summary from activity where kind='note'")).rows,
		[{ summary: text }],
	);
});

test("quiet vendor and date defer privately, update snoozes, vendor step changes only its due date", async (t) => {
	const f = await fixture(t);
	const quiet = {
		kind: "quiet",
		subject_type: "vendor",
		party_id: f.vendor,
		subject_id: f.vendor,
		due_on: "2020-03-31",
		last_contact_on: null,
	} as const;
	const q = await f.bind(quiet);
	const date = await f.bind({
		kind: "date",
		deal_id: f.deal,
		id: f.date,
		due_on: "2026-12-17",
	});
	const decision = await f.bind(await f.decision());
	for (const binding of [
		q,
		date,
		decision,
		await f.bind(await f.target("update")),
	]) {
		const effect = await f.act(binding, `Defer until ${until}`, {
			kind: "defer",
			until,
		});
		assert.equal(effect.returns_at, until);
	}
	assert.deepEqual(
		(await f.db.query("select item_id,snoozed_until from home_mark")).rows,
		[{ item_id: f.update, snoozed_until: new Date(until) }],
	);
	assert.equal(
		(await f.db.query("select due_on::text from critical_date")).rows[0].due_on,
		"2026-12-17",
	);
	await f.write(
		`update party_role set owner_user_id='${f.other}' where party_id='${f.vendor}'`,
	);
	await assert.rejects(
		f.act(q, "Remember: Prefer mornings", {
			kind: "context",
			text: "Prefer mornings",
		}),
		SaveRefusal,
	);
	const id = randomUUID();
	await f.write(
		`update party_role set owner_user_id='${f.owner}' where party_id='${f.vendor}'; insert into next_step(id,party_id,what) values ('${id}','${f.vendor}','Call vendor')`,
	);
	await f.act(
		await f.bind(await f.target("step", id)),
		"Set the due date to 2026-12-19",
		{ kind: "step", due_on: "2026-12-19" },
	);
	assert.deepEqual(
		(
			await f.db.query(
				"select owner_party_id,what,due_on::text from next_step where id=$1",
				[id],
			)
		).rows,
		[{ owner_party_id: f.owner, what: "Call vendor", due_on: "2026-12-19" }],
	);
});

test("deferring a lone filing leaves a later filing in the same thread in the inbox", async (t) => {
	const f = await fixture(t);
	const first = await f.mail();
	const b = await f.bind(await f.review(first.proposal));
	const effect = await f.act(b, `Defer until ${until}`, {
		kind: "defer",
		until,
	});
	const second = await f.mail(first.thread, false, 11);
	const target = await f.review(second.proposal);
	assert.match(target.base_version, /:inbox$/);
	assert.equal((await f.bind(target)).activity_id, second.id);
	assert.equal((await f.db.query("select * from home_mark")).rowCount, 0);
	assert.deepEqual(effect.target, b.target);
	assert.equal(effect.version, b.version);
	assert.equal(effect.result_id, first.proposal);
	assert.equal(effect.returns_at, until);
});

test("a filing survives regrouping, dismissal leaves sibling routing, draft and evidence intact", async (t) => {
	const f = await fixture(t);
	const first = await f.mail();
	const binding = await f.bind(await f.review(first.proposal));
	const second = await f.mail(first.thread, true, 11);
	const draft = await f.bind(await f.review(second.reply));
	assert.equal(draft.activity_id, second.id);
	assert.equal(binding.activity_id, first.id);
	const before = () =>
		f.db
			.query(
				"select to_jsonb(p) as proposal,to_jsonb(d) as draft,to_jsonb(e) as email from proposal p join email e on p.activity_id=e.activity_id join reply_draft d on d.email_activity_id=e.activity_id where p.id=$1",
				[second.proposal],
			)
			.then((r) => r.rows);
	const prior = await before();
	const source = await f.run((tx) => lockHomeDocSource(tx, binding, now));
	assert.equal(source.mail?.authored, "Check plans 10.");
	assert.equal(
		(
			await f.act(draft, "Remember: Use the revised plan", {
				kind: "context",
				text: "Use the revised plan",
			})
		).result_id,
		second.reply,
	);
	await f.act(binding, `Defer until ${until}`, { kind: "defer", until });
	assert.equal((await f.db.query("select * from home_mark")).rowCount, 0);
	await f.act(binding, "Dismiss this obsolete suggestion.", {
		kind: "dismiss",
	});
	assert.deepEqual(await before(), prior);
	assert.equal(
		(
			await f.db.query("select status from proposal where id=$1", [
				first.proposal,
			])
		).rows[0].status,
		"dismissed",
	);
	await assert.rejects(
		f.bind(await f.review(second.reply), f.other),
		SaveRefusal,
	);
});
test("only a direct instruction can change the partner's exact copy", async (t) => {
	const f = await fixture(t);
	const target = await f.target("step"),
		b = await f.bind(target);
	await assert.rejects(f.bind(target, f.other), SaveRefusal);
	await assert.rejects(
		f.bind({ ...target, item_id: `capture_post_call_action:${f.step}` }),
		SaveRefusal,
	);
	for (const question of [
		"Maybe hold until Friday?",
		"Send the email and hold until Friday.",
		"> Hold until Friday.",
		"Hold until Monday.",
		"Do not hold until Friday.",
		"Hold until Friday or Monday.",
		"Hold until Friday and email Alex.",
		"Hold the deal until Friday.",
	]) {
		await assert.rejects(
			f.act(b, question, { kind: "step", hold_until: "2026-12-18" }),
			SaveRefusal,
			question,
		);
	}
	await assert.rejects(
		f.act(b, "Check plans", { kind: "note", text: "Check plans" }),
		SaveRefusal,
	);
	await assert.rejects(
		f.act(b, "Edit to Confirm plans", { kind: "step", what: "Invented text" }),
		SaveRefusal,
	);
	await assert.rejects(
		f.act(b, "Edit to Confirm plans", {
			kind: "step",
			what: "Confirm plans",
			owner_party_id: f.other,
		}),
		SaveRefusal,
	);
	await f.db.query(
		`begin;set local engine.job='old_system';update app_user set is_account_partner=false where id='${f.owner}';commit`,
	);
	await assert.rejects(
		f.act(b, "Hold until Friday.", { kind: "step", hold_until: "2026-12-18" }),
		SaveRefusal,
	);
	assert.equal(
		(await f.db.query("select hold_until from next_step")).rows[0].hold_until,
		null,
	);
});

async function race(
	f: Awaited<ReturnType<typeof fixture>>,
	winner: string,
	loser: () => Promise<unknown>,
	finish = "",
) {
	await f.db.query(`begin; set local engine.user_id='${f.owner}'; ${winner}`);
	const pending = loser();
	const blocked = await blockedBy(f.db, pending);
	await f.db.query(`${finish}; commit`);
	await assert.rejects(pending, SaveRefusal);
	assert.ok(blocked);
}
for (const event of ["edit", "handoff", "closure", "snooze", "drop"]) {
	test(`a concurrent ${event} wins without a stale effect or a lock cycle`, async (t) => {
		const f = await fixture(t);
		const step = event !== "snooze" && event !== "drop";
		const target = await f.target(step ? "step" : "update"),
			b = await f.bind(target);
		const winner = step
			? `select id from deal where id='${f.deal}' for update`
			: `select id from home_update where id='${f.update}' for update`;
		const finish =
			event === "edit"
				? `update next_step set what='Newer' where id='${f.step}'`
				: event === "handoff"
					? `update deal set owner_user_id='${f.other}' where id='${f.deal}';update next_step set owner_party_id='${f.other}' where id='${f.step}'`
					: event === "closure"
						? `insert into deal_phase_change(deal_id,phase,happened_at,reason) values ('${f.deal}','dead',now(),'Project ended')`
						: `insert into home_mark(user_id,home_update_id,disposition,snoozed_until,drop_reason) values ('${f.owner}','${f.update}',${event === "snooze" ? "'snoozed','2099-01-01',null" : "'dropped',null,'Already handled'"})`;
		await race(
			f,
			winner,
			() =>
				event === "edit"
					? f.bind(target)
					: f.act(b, "Add a deal note: Outdated", {
							kind: "note",
							text: "Outdated",
						}),
			finish,
		);
		await assert.rejects(
			f.act(b, "Add a deal note: Outdated", { kind: "note", text: "Outdated" }),
			SaveRefusal,
		);
		assert.equal(
			(await f.db.query("select id from activity where summary='Outdated'"))
				.rowCount,
			0,
		);
		assert.deepEqual(
			(await f.db.query("select what, owner_party_id from next_step")).rows,
			[
				{
					what: event === "edit" ? "Newer" : "Check plans",
					owner_party_id: event === "handoff" ? f.other : f.owner,
				},
			],
		);
		if (!step)
			assert.equal(
				(await f.db.query("select disposition from home_mark")).rows[0]
					.disposition,
				event === "snooze" ? "snoozed" : "dropped",
			);
	});
}

test("reframing stays private and acceptance beats a stale dismissal", async (t) => {
	const f = await fixture(t);
	const mail = await f.mail(),
		id = randomUUID();
	await f.write(
		`set local engine.job='old_system';insert into activity_about(activity_id,party_id) values ('${mail.id}','${f.vendor}'); insert into proposal(id,kind,activity_kind,activity_id,party_id,what,evidence,owner_party_id,proposed_by_job) values ('${id}','next_step','email','${mail.id}','${f.vendor}','Ask for plans','Check plans 10.','${f.owner}','old_system')`,
	);
	const b = await f.bind(await f.review(id));
	const effect = await f.act(b, "Reframe as Ask for drawings", {
		kind: "reframe",
		what: "Ask for drawings",
	});
	assert.equal(effect.result_id, id);
	assert.deepEqual(
		(await f.db.query("select status,what from proposal where id=$1", [id]))
			.rows,
		[{ status: "pending", what: "Ask for plans" }],
	);
	await race(f, `update proposal set status='accepted' where id='${id}'`, () =>
		f.act(b, "Dismiss this suggestion", { kind: "dismiss" }),
	);
	assert.equal(
		(await f.db.query("select status from proposal where id=$1", [id])).rows[0]
			.status,
		"accepted",
	);
});

test("read-only watch batch sees missing watches and new evidence before refresh, pause wins", async (t) => {
	const f = await fixture(t);
	const first = await f.mail(),
		second = await f.mail();
	const due = "2026-12-16T16:00:00.000Z";
	for (const m of [first, second]) {
		const b = await f.bind(await f.review(m.proposal));
		const effect = await f.act(b, `Watch for plans until ${due}`, {
			kind: "watch",
			detail: "plans",
			due,
		});
		assert.ok(effect.result_id);
	}
	const later = "2026-12-17T16:00:00.000Z";
	const items = await f.run((tx) => readWatches(tx, later));
	const watch = (id: string) => {
		const item = items.find((w) => w.choice?.key === `thread:${id}`);
		assert.ok(item);
		return { kind: "watch", id: item.id, version: item.version } as const;
	};
	const a = watch(first.id),
		b = watch(second.id);
	const decision = await f.decision();
	const targets = [a, b, decision];
	const read = () => f.job(targets, later);
	const rows = () =>
		f.db.query("select * from doc_watch order by id").then((r) => r.rows);
	const before = await rows();
	const initial = await read();
	assert.ok(initial.every(Boolean));
	assert.equal(initial.length, 3);
	await f.mail(first.thread, false, 11);
	const current = await read();
	assert.equal(current[0], null);
	assert.deepEqual(current.slice(1), initial.slice(1));
	assert.deepEqual(await rows(), before);
	const binding = current[1]?.binding;
	assert.ok(binding);
	await race(
		f,
		`update doc_watch set paused=true,version=version+1 where id='${b.id}'`,
		() =>
			f.run((tx) =>
				applyHomeDocAction(tx, binding, {
					turn_id: randomUUID(),
					instructions: ["Pause this watch"],
					action: { kind: "pause" },
					now: later,
				}),
			),
	);
	assert.equal(
		(await f.db.query("select version from doc_watch where id=$1", [b.id]))
			.rows[0].version,
		b.version + 1,
	);
	const fresh = (await f.run((tx) => readWatches(tx, later))).find(
		(r) => r.id === a.id,
	);
	assert.ok(fresh);
	const source = await f.run((tx) =>
		lockHomeDocSource(tx, { ...a, version: fresh.version }, later),
	);
	await f.run((tx) =>
		applyHomeDocAction(tx, source.binding, {
			turn_id: randomUUID(),
			instructions: ["Pause this watch"],
			action: { kind: "pause" },
			now: later,
		}),
	);
	assert.equal(
		(await f.db.query("select paused from doc_watch where id=$1", [a.id]))
			.rows[0].paused,
		true,
	);
	const prior = initial[2]?.binding;
	assert.ok(prior);
	assert.ok(
		await f.run((tx) =>
			changeWatch(tx, { action: "create", key: decision.key }, now),
		),
	);
	await assert.rejects(
		f.act(prior, "Remember: Wait for plans", {
			kind: "context",
			text: "Wait for plans",
		}),
		SaveRefusal,
	);
});
test("a single suggestion snoozes through Home and refuses a stale dismissal", async (t) => {
	const f = await fixture(t);
	const mail = await f.mail();
	const id = randomUUID();
	await f.write(`update proposal set status='dismissed' where id='${mail.proposal}';
 set local engine.job='old_system';insert into activity_about(activity_id,party_id) values ('${mail.id}','${f.vendor}');
 insert into proposal(id,kind,activity_kind,activity_id,party_id,what,evidence,owner_party_id,proposed_by_job) values ('${id}','next_step','email','${mail.id}','${f.vendor}','Ask for plans','Check plans 10.','${f.owner}','old_system')`);
	const b = await f.bind(await f.review(id));
	const effect = await f.act(b, `Defer until ${until}`, {
		kind: "defer",
		until,
	});
	assert.notEqual(effect.version, b.version);
	assert.equal(
		(await f.db.query("select item_id from home_mark")).rows[0].item_id,
		id,
	);
	await assert.rejects(
		f.act(b, "Dismiss this suggestion", { kind: "dismiss" }),
		SaveRefusal,
	);
});

test("only the stated passage and precise Central time can authorize a save", async (t) => {
	const f = await fixture(t);
	const binding = await f.bind(await f.target("step"));
	for (const [question, action] of [
		[
			"Add a deal note: Plans confirmed. Keep my reasoning private.",
			{ kind: "note", text: "Keep my reasoning private." },
		],
		[
			"Add a client note: Plans confirmed.",
			{ kind: "note", text: "Plans confirmed." },
		],
		[
			"They wrote: Make the step due Friday.",
			{ kind: "step", due_on: "2026-12-18" },
		],
		[
			"Hold until Friday and email the client.",
			{ kind: "step", hold_until: "2026-12-18" },
		],
		[
			"Snooze until Friday at 11 am Central.",
			{ kind: "defer", until: "2026-12-18T07:00:00.000Z" },
		],
		["Change the due date to Friday.", { kind: "step", what: "Friday" }],
		[
			"Change the step to Check plans. Keep my reasoning private.",
			{ kind: "step", what: "Keep my reasoning private." },
		],
	] as const)
		await assert.rejects(
			f.act(binding, question, action),
			SaveRefusal,
			question,
		);
	assert.equal(
		(await f.db.query("select id from activity where kind='note'")).rowCount,
		0,
	);
});

test("a call follow-up keeps its own mark and the ordinary copy stays current", async (t) => {
	const f = await fixture(t);
	const call = randomUUID(),
		id = randomUUID();
	await f.write(`set local engine.job='old_system';
 insert into activity(id,kind,happened_at) values ('${call}','call','2026-12-14');
 insert into activity_about(activity_id,deal_id) values ('${call}','${f.deal}');
 insert into next_step(id,deal_id,owner_party_id,what,call_activity_id,call_evidence_quote) values ('${id}','${f.deal}','${f.owner}','Review call','${call}','Review this call')`);
	const ordinary = await f.bind(await f.target("step"));
	const target = {
		...(await f.target("step", id)),
		item_id: `capture_post_call_action:${id}`,
	};
	const b = await f.bind(target);
	assert.equal(b.activity_id, call);
	await f.act(b, `Snooze until ${until}`, { kind: "defer", until });
	assert.equal(
		(await f.db.query("select call_follow_up_id from home_mark")).rows[0]
			.call_follow_up_id,
		id,
	);
	assert.deepEqual(await f.bind(ordinary.target), ordinary);
});
test("a private decision can create only its own exact watch and pause it", async (t) => {
	const f = await fixture(t);
	const b = await f.bind(await f.decision());
	const due = "2026-12-17T06:00:00.000Z";
	await assert.rejects(
		f.act(b, `Watch for revisions until ${due}`, {
			kind: "watch",
			detail: "revisions",
			due,
		}),
		SaveRefusal,
	);
	const effect = await f.act(b, `Watch for other until ${due}`, {
		kind: "watch",
		detail: "other",
		due,
	});
	assert.deepEqual(
		(await f.db.query("select id,target,owner_user_id from doc_watch")).rows,
		[
			{
				id: effect.result_id,
				target: `deadline:${f.deal}:${f.date}`,
				owner_user_id: f.owner,
			},
		],
	);
	const refreshed = await f.bind(await f.decision());
	assert.notEqual(refreshed.version, b.version);
	assert.equal(effect.version, refreshed.version);
	await f.act(refreshed, "Pause this watch", { kind: "pause" });
	assert.equal(
		(await f.db.query("select paused from doc_watch")).rows[0].paused,
		true,
	);
});

test("an ordinary suggestion declines without using the filing activity or settling a sibling", async (t) => {
	const f = await fixture(t);
	const m = await f.mail(),
		id = randomUUID();
	await f.write(`set local engine.job='old_system';
 insert into activity_about(activity_id,party_id) values ('${m.id}','${f.vendor}');
 insert into proposal(id,kind,activity_kind,activity_id,party_id,what,evidence,owner_party_id,proposed_by_job) values ('${id}','next_step','email','${m.id}','${f.vendor}','Review plans','Check plans 10.','${f.owner}','old_system')`);
	const target = await f.review(id);
	const b = await f.bind(target);
	await f.act(b, "Dismiss this suggestion", { kind: "dismiss" });
	assert.deepEqual(
		(await f.db.query("select id,status from proposal order by status")).rows,
		[
			{ id, status: "dismissed" },
			{ id: m.proposal, status: "pending" },
		],
	);
	assert.equal((await f.db.query("select id from next_step")).rowCount, 1);
});
