import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { sql, type Transaction } from "kysely";
import type {
	HomeDocBinding,
	HomeDocNoteTarget,
} from "../shared/home-doc-note.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { changeWatch, readWatches } from "./doc-watches.ts";
import { applyHomeDocAction } from "./home-doc-action.ts";
import { lockHomeDocSource, readHomeDocSources } from "./home-doc-source.ts";
import { readHomeDealDecisions } from "./home-inbox-priorities.ts";
import { readHomeReviewCards } from "./home-inbox-review.ts";
import { nextTransaction } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { SaveRefusal } from "./save.ts";
import { copyTest } from "./test-copy.ts";
import { blockedBy } from "./test-lock.ts";
import { readFocusIntroductions } from "./vendors/focus-introductions.ts";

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
	const bind = (target: HomeDocNoteTarget, user?: string) =>
		run(async (tx) => (await lockHomeDocSource(tx, target, now)).binding, user);
	const act = (
		binding: HomeDocBinding,
		question: string | string[],
		action: unknown,
	) =>
		run((tx) =>
			applyHomeDocAction(tx, binding, {
				turn_id: randomUUID(),
				instructions: typeof question === "string" ? [question] : question,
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
	const job = (targets: HomeDocNoteTarget[], at: string) =>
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

test("a step edit keeps the owner and the unspecified due date", async (t) => {
	const f = await fixture(t);
	const b = await f.bind(await f.target("step"));
	const result = await f.act(
		b,
		"Check new plans. Bring this back on December 18.",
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
	assert.equal(
		Date.parse(result.returns_at ?? ""),
		Date.parse("2026-12-18T06:00:00Z"),
	);
});

test("only the requested multi-sentence excerpt reaches the deal timeline", async (t) => {
	const f = await fixture(t);
	const note = await f.act(
		await f.bind(await f.target("update")),
		"Add this deal note: Plans confirmed. Drawings are ready. I will follow up.",
		{ kind: "note", text: "Plans confirmed. Drawings are ready." },
	);
	assert.deepEqual(
		(
			await f.db.query(
				"select a.id,a.summary from activity a join activity_about l on l.activity_id=a.id where l.deal_id=$1 and a.kind='note'",
				[f.deal],
			)
		).rows,
		[{ id: note.result_id, summary: "Plans confirmed. Drawings are ready." }],
	);
});

test("the step saves both ISO dates and leaves its wording intact", async (t) => {
	const f = await fixture(t);
	const b = await f.bind(await f.target("step"));
	await f.act(b, "Bring this back on the 18th for the 21st deadline.", {
		kind: "step",
		hold_until: "2026-12-18",
		due_on: "2026-12-21",
	});
	assert.deepEqual(
		(
			await f.db.query(
				"select what,due_on::text,hold_until::text from next_step",
			)
		).rows,
		[{ what: "Check plans", due_on: "2026-12-21", hold_until: "2026-12-18" }],
	);
});

test("shared wording must be a single verbatim excerpt of a partner instruction", async (t) => {
	const f = await fixture(t);
	const b = await f.bind(await f.target("step"));
	for (const text of [
		"",
		" Plans confirmed.",
		"Plans CONFIRMED.",
		"Plans revised.",
		"Plans confirmed.\nReady.",
	]) {
		await assert.rejects(
			f.act(b, ["Save this note: Plans confirmed.", "Ready."], {
				kind: "note",
				text,
			}),
			SaveRefusal,
			text,
		);
	}
	await assert.rejects(
		f.act(b, "Add a note:\n> Plans confirmed.", {
			kind: "note",
			text: "Plans confirmed.",
		}),
		SaveRefusal,
	);
	await assert.rejects(
		f.act(b, "Edit to Confirm plans", { kind: "step", what: "Invented text" }),
		SaveRefusal,
	);
	assert.equal(
		(await f.db.query("select id from activity where kind='note'")).rowCount,
		0,
	);
});

test("missing fields, incompatible actions and invalid dates cannot change a step", async (t) => {
	const f = await fixture(t);
	const b = await f.bind(await f.target("step"));
	for (const action of [
		{ kind: "step" },
		{ kind: "step", what: " " },
		{ kind: "step", what: "Review", owner_party_id: f.other },
		{ kind: "step", due_on: "2026-02-29" },
		{ kind: "step", due_on: "12/18/2026" },
		{ kind: "step", hold_until: "2026-12-14" },
		{ kind: "step", hold_until: "2026-12-15" },
		{ kind: "defer" },
		{ kind: "defer", until: "2099-12-18" },
		{ kind: "note" },
		{ kind: "dismiss" },
		{ kind: "pause" },
		{ kind: "reframe", what: "Review" },
	]) {
		await assert.rejects(
			f.act(b, "Review", action),
			SaveRefusal,
			JSON.stringify(action),
		);
	}
	assert.deepEqual(await f.bind(b.target), b);
	assert.equal((await f.db.query("select * from home_mark")).rowCount, 0);
});

test("a vendor introduction accepts only private context and a future defer", async (t) => {
	const f = await fixture(t);
	const contractor = randomUUID();
	const territory = randomUUID();
	await f.write(`insert into role(slug,label,category_of) values
 ('architect','Architect','vendor'),('contractor','Contractor','vendor') on conflict do nothing;
 insert into party(id,kind,name) values ('${contractor}','person','Example Contractor');
 insert into party_email(party_id,address,label,is_primary) values
 ('${f.vendor}','architect@example.test','work',true),('${contractor}','contractor@example.test','work',true);
 update party_role set relationship_level=2 where party_id='${f.vendor}' and role='vendor';
 insert into party_role(party_id,role,owner_user_id,created_at,relationship_level) values
 ('${contractor}','vendor','${f.owner}','2020-01-01 12:00Z',2);
 insert into party_role(party_id,role) values ('${f.vendor}','architect'),('${contractor}','contractor');
 insert into territory(id,name) values ('${territory}','Example Territory');
 insert into party_territory(party_id,territory_id) values ('${f.vendor}','${territory}'),('${contractor}','${territory}')`);
	const read = () =>
		f.run((tx) => readFocusIntroductions(tx, f.owner, new Date(now)));
	const page = await read();
	assert("items" in page && page.items[0]);
	const binding = await f.bind(page.items[0].target);
	const instruction = "Prefer a short introduction.";
	const direction = { kind: "context", text: instruction };
	assert.deepEqual(
		(await f.act(binding, instruction, direction)).action,
		direction,
	);
	const deferQuestion = "Hold this introduction until next Tuesday.";
	const returnsAt = "2026-12-22T16:00:00.000Z";
	assert.equal(
		(await f.act(binding, deferQuestion, { kind: "defer", until: returnsAt }))
			.returns_at,
		returnsAt,
	);

	for (const [question, action] of [
		[
			instruction,
			{ kind: "context", text: "Prefer an informal introduction." },
		],
		[instruction, { kind: "step", what: instruction }],
		[instruction, { kind: "reframe", what: instruction }],
		[instruction, { kind: "dismiss" }],
		[instruction, { kind: "watch", detail: instruction, due: until }],
		[instruction, { kind: "pause" }],
		[instruction, { kind: "note", text: instruction }],
		[deferQuestion, { kind: "defer", until: now }],
		[deferQuestion, { kind: "defer", until: "2026-12-22T16:00:00" }],
		...[
			"Send an email introducing them.",
			"Approve the draft.",
			"Mark it Not a fit.",
			"Permanently hide this pair.",
			"Dismiss this introduction.",
		].map((text) => [text, { kind: "context", text }] as const),
	] as const) {
		await assert.rejects(
			f.act(binding, question, action),
			(error: unknown) =>
				error instanceof SaveRefusal &&
				error.refusal.error === "invalid_field_value",
			JSON.stringify({ question, action }),
		);
	}
	assert.deepEqual(await f.bind(binding.target), binding);

	await f.write(
		`update party_role set relationship_level=3 where party_id='${f.vendor}' and role='vendor'`,
	);
	const conflict = (error: unknown) =>
		error instanceof SaveRefusal && error.refusal.error === "version_conflict";
	await assert.rejects(f.act(binding, instruction, direction), conflict);

	const revised = await read();
	assert("items" in revised && revised.items[0]);
	const current = await f.bind(revised.items[0].target);
	await f.write(
		`insert into do_not_contact(party_id,reason) values ('${f.vendor}','Example hold')`,
	);
	await assert.rejects(f.act(current, instruction, direction), conflict);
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

test("Home Doc date sources come only from active open deals", async (t) => {
	const f = await fixture(t);
	const closed = randomUUID(),
		lost = randomUUID(),
		parked = randomUUID();
	const dates = {
		open: [f.deal, "lease_commencement", "2026-12-20"],
		wonCommencement: [closed, "lease_commencement", "2026-12-20"],
		wonRentStart: [closed, "rent_start", "2026-12-20"],
		wonOption: [closed, "option_notice", "2026-12-20"],
		wonLeaseEnd: [closed, "lease_end", "2026-12-15"],
		lost: [lost, "lease_end", "2026-12-20"],
		parked: [parked, "lease_end", "2026-12-20"],
	} as const;
	const ids = Object.fromEntries(
		Object.keys(dates).map((key) => [key, randomUUID()]),
	);
	await f.write(`insert into phase(slug,label) values ('closed','Closed') on conflict do nothing;
 insert into deal(id,name,owner_user_id) values ('${closed}','Example won','${f.owner}'),('${lost}','Example lost','${f.owner}'),('${parked}','Example paused','${f.owner}');
 insert into deal_phase_change(deal_id,phase,happened_at) values ('${closed}','closed','2026-12-01T12:00Z');
 insert into deal_phase_change(deal_id,phase,happened_at,reason) values ('${lost}','dead','2026-12-01T12:00Z','Example withdrawal');
 update deal set parking_reason='client_paused' where id='${parked}';
 insert into critical_date(id,deal_id,kind,due_on,source) values ${Object.entries(
		dates,
 )
		.map(
			([key, [deal, kind, due]]) =>
				`('${ids[key]}','${deal}','${kind}','${due}','Demo schedule')`,
		)
		.join(",")};
 update critical_date set status='open'`);
	const sources = await f.run((tx) =>
		readHomeDocSources(
			tx,
			Object.entries(dates).map(([key, [deal_id, , due_on]]) => ({
				kind: "date",
				id: String(ids[key]),
				deal_id,
				due_on,
			})),
			now,
		),
	);
	assert.deepEqual(
		Object.keys(dates).filter((_, i) => sources[i]),
		["open"],
	);
});

test("deferring a lone filing leaves a later filing in the same thread in the inbox", async (t) => {
	const f = await fixture(t);
	const first = await f.mail();
	const b = await f.bind(await f.review(first.proposal));
	for (const at of [now, "2026-12-14T12:00:00Z"]) {
		await assert.rejects(
			f.act(b, `Defer until ${at}`, { kind: "defer", until: at }),
			SaveRefusal,
		);
	}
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
	const context = await f.act(draft, "Remember: Use the revised plan", {
		kind: "context",
		text: "Use the revised plan",
	});
	assert.equal(context.result_id, second.reply);
	assert.deepEqual(context.action, {
		kind: "context",
		text: "Use the revised plan",
	});
	assert.equal(context.version, draft.version);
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
test("a closed deal refuses a note even with the original step binding", async (t) => {
	const f = await fixture(t);
	const b = await f.bind(await f.target("step"));
	await f.write(`insert into phase(slug,label) values ('closed','Closed') on conflict do nothing;
 insert into deal_phase_change(deal_id,phase,happened_at) values ('${f.deal}','closed',now())`);
	await assert.rejects(
		f.act(b, "Save a note: Plans confirmed.", {
			kind: "note",
			text: "Plans confirmed.",
		}),
		SaveRefusal,
	);
	assert.equal(
		(await f.db.query("select id from activity where kind='note'")).rowCount,
		0,
	);
});

test("extra spaces in a close request still block the step hold", async (t) => {
	const f = await fixture(t);
	const target = await f.target("step");
	await assert.rejects(
		f.act(
			await f.bind(target),
			"Close  the deal and hold the step until Friday.",
			{ kind: "step", hold_until: "2026-12-18" },
		),
		(e: unknown) => e instanceof SaveRefusal && e.refusal.status === 422,
	);
	assert.deepEqual(await f.target("step"), target);
});

test("a deal note can describe the construction schedule", async (t) => {
	const f = await fixture(t);
	const text = "The construction schedule is confirmed.";
	const note = await f.act(
		await f.bind(await f.target("update")),
		`Add a deal note: ${text}`,
		{ kind: "note", text },
	);
	const { rows } = await f.db.query(
		"select a.id,a.summary from activity a join activity_about l on l.activity_id=a.id where l.deal_id=$1 and a.kind='note'",
		[f.deal],
	);
	assert.deepEqual(rows, [{ id: note.result_id, summary: text }]);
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
	for (const request of [
		"Send the draft",
		"Email Alex",
		"File to the deal",
		"Text Alex",
		"Schedule a call",
		"Schedule the reply for tomorrow",
		"Publish the listing",
		"Delete the step",
		"Reassign the owner",
		"Close the deal",
		"Park the deal",
		"Approve the draft",
		"Accept the proposal",
	]) {
		await assert.rejects(
			f.act(b, `${request} and hold until Friday.`, {
				kind: "step",
				hold_until: "2026-12-18",
			}),
			SaveRefusal,
			request,
		);
	}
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
	await assert.rejects(
		f.act(b, "Reframe as Ask for drawings", {
			kind: "reframe",
			what: "Invented",
		}),
		SaveRefusal,
	);
	const effect = await f.act(b, "Reframe as Ask for drawings", {
		kind: "reframe",
		what: "Ask for drawings",
	});
	assert.equal(effect.result_id, id);
	assert.deepEqual(effect.action, {
		kind: "reframe",
		what: "Ask for drawings",
	});
	assert.equal(effect.version, b.version);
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
	const bindingBefore = await f.bind(await f.review(first.proposal));
	for (const action of [
		{ kind: "watch", detail: "plans" },
		{ kind: "watch", due },
		{ kind: "watch", detail: "plans", due: now },
		{ kind: "watch", detail: "drawings", due },
	]) {
		await assert.rejects(
			f.act(bindingBefore, "Watch for plans", action),
			SaveRefusal,
		);
	}
	for (const m of [first, second]) {
		const b = await f.bind(await f.review(m.proposal));
		const effect = await f.act(b, `Watch for plans until ${due}`, {
			kind: "watch",
			detail: "plans",
			due,
		});
		assert.deepEqual(
			(
				await f.db.query(
					"select owner_user_id,target,settings->>'detail' as detail,settings->>'due' as due from doc_watch where id=$1",
					[effect.result_id],
				)
			).rows,
			[
				{
					owner_user_id: f.owner,
					target: `thread:${m.id}`,
					detail: "plans",
					due,
				},
			],
		);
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

test("missing instructions and quoted mail cannot dismiss a filing or save a note", async (t) => {
	const f = await fixture(t);
	const m = await f.mail();
	const b = await f.bind(await f.review(m.proposal));
	for (const words of [
		[],
		["  ", "\t"],
		["> Dismiss this suggestion"],
		["From: Alex\nDismiss this suggestion"],
		["Alex wrote: Dismiss this suggestion"],
	]) {
		await assert.rejects(f.act(b, words, { kind: "dismiss" }), SaveRefusal);
	}
	await assert.rejects(
		f.act(b, [], { kind: "note", text: "Check plans 10." }),
		SaveRefusal,
	);
	assert.deepEqual(await f.bind(b.target), b);
	assert.equal(
		(await f.db.query("select id from activity where kind='note'")).rowCount,
		0,
	);
});

test("a filing cannot be dismissed after the partner loses mailbox access", async (t) => {
	const f = await fixture(t);
	const m = await f.mail();
	const b = await f.bind(await f.review(m.proposal));
	await f.write(
		`delete from email_mailbox where activity_id='${m.id}' and user_id='${f.owner}'`,
	);
	await assert.rejects(
		f.act(b, "Dismiss this suggestion", { kind: "dismiss" }),
		SaveRefusal,
	);
	assert.deepEqual((await f.db.query("select status from proposal")).rows, [
		{ status: "pending" },
	]);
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
