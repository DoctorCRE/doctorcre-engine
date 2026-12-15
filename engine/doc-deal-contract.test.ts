import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, beforeEach, test } from "node:test";
import {
	B1,
	D2,
	type DealDecisions,
	type DecisionReview,
	dealRefusals,
	type UndoDecisionNote,
} from "../shared/doc-deal-decisions.ts";
import {
	A1,
	type ConfirmDebrief,
	type DebriefResult,
	type MaterializeDebrief,
	type UndoDebrief,
} from "../shared/doc-debrief.ts";
import {
	type DecisionWatchCommand,
	decisionWatchKinds,
} from "../shared/doc-watches.ts";
import {
	dealDigest,
	dealEvidence,
	type PrepareDealEmail,
	readDealDigest,
	type ValidateDealSource,
} from "./doc-deal-contract.ts";
import { nextTransaction } from "./next-connection.ts";
import { stampNextSave } from "./next-save.ts";
import { sortedHash } from "./save.ts";
import { copyTest, readSchema } from "./test-copy.ts";

const { db, setup, cleanup, connectionString } = copyTest();
const owner = randomUUID(),
	other = randomUUID(),
	broker = randomUUID(),
	deal = randomUUID(),
	mail = randomUUID(),
	reply = randomUUID(),
	claim = randomUUID();
const property = randomUUID(),
	offer = randomUUID();
const hash = "a".repeat(64);
const partner = `set local role engine; set local engine.job=''; set local engine.user_id='${owner}';`;
const capture = `set local role engine; set local engine.job='mail_capture'; set local engine.user_id='${owner}';`;
const seed = `insert into doc_deal_decision(owner_user_id,activity_id,deal_id,source_session_id) values ('${owner}','${mail}','${deal}',null) on conflict do nothing`;
const evidence = `next.doc_deal_evidence('${deal}','${mail}',null,null)`;
const matches = `doc_release_matches('${reply}',2,'${hash}','${claim}')`;
async function scalar(expression: string): Promise<unknown> {
	const { rows } = await db.query<{ value: unknown }>(
		`select ${expression} as value`,
	);
	return rows[0]?.value;
}
async function digestOf(expression: string) {
	return dealDigest(dealEvidence.parse(await scalar(expression)));
}
async function denied(statement: string, code = "23514") {
	await db.query("savepoint rejected");
	await assert.rejects(db.query(statement), { code });
	await db.query("rollback to rejected");
}
before(async () => {
	await setup();
	await db.query(`begin; set local engine.job='old_system';
	insert into party(id,kind,name) values ('${owner}','person','First'),('${other}','person','Second'),('${broker}','person','Broker');
	insert into app_user(id,slug,is_account_partner) values ('${owner}','partner_a',true),('${other}','partner_b',true);
	insert into role(slug,label) values ('listing_agent','Listing agent') on conflict do nothing;
	insert into deal(id,name,owner_user_id) values ('${deal}','Example','${owner}');
	insert into party_email(party_id,address,label) values ('${broker}','broker@example.test','work'),('${owner}','first@example.test','work');
	insert into party_email(party_id,address,label,is_primary) values ('${other}','other@example.test','work',true);
	insert into deal_party(deal_id,party_id,role) values ('${deal}','${broker}','listing_agent');
	insert into property(id,address) values ('${property}','Fixture property');
	insert into deal_property(deal_id,property_id) values ('${deal}','${property}');
	insert into offer(id,deal_id,property_id,round,from_party_id,from_role,offered_at) values ('${offer}','${deal}','${property}',1,'${broker}','listing_agent',now());
	insert into activity(id,kind,happened_at) values ('${mail}','email',now()-interval '20 days');
	insert into email(activity_id,message_id,sender,subject,body) values ('${mail}','example','broker@example.test','Proposal','Proposé “32”');
	insert into email_mailbox(activity_id,user_id) values ('${mail}','${owner}');
	insert into activity_about(activity_id,deal_id) values ('${mail}','${deal}');
	set local engine.job='mail_capture';
	insert into deal_mail_change(deal_id,activity_id,kind,evidence,report,report_hash,decision,offer_id)
	values ('${deal}','${mail}','offer','Proposed rent','{}','${hash}','filed','${offer}');
	insert into reply_draft(id,email_activity_id,owner_user_id,proposed_by_job,evidence,subject,body)
	values ('${reply}','${mail}','${owner}','mail_capture','Proposed rent','Re','Thanks');
	commit;`);
});
after(cleanup);
beforeEach(async () => {
	await db.query("begin");
});
afterEach(async () => {
	await db.query("rollback");
});

test("capture can only seed its source, without private reads or change history", async () => {
	await db.query(capture);
	await denied(seed.replace(owner, other));
	await denied(seed.replace("null)", "gen_random_uuid())"));
	await db.query(seed);
	assert.equal(
		await scalar("(select count(*)::int from doc_deal_decision)"),
		0,
	);
	await db.query(partner);
	assert.equal(
		await scalar("(select count(*)::int from doc_deal_decision)"),
		1,
	);
	await db.query(`set local engine.user_id='${other}'`);
	await denied(seed);
	await db.query("set local engine.job='attention_alerts'");
	await denied(seed);
	assert.equal(
		await scalar("(select count(*)::int from doc_deal_decision)"),
		0,
	);
	await db.query("set local role engine_reader");
	for (const table of [
		"doc_deal_decision",
		"doc_debrief_draft",
		"doc_nudge_draft",
	])
		await denied(`select * from ${table}`, "42501");
	await db.query("reset role");
	assert.equal(
		await scalar(
			"exists(select from change where table_name in ('doc_deal_decision','doc_debrief_draft','doc_nudge_draft'))",
		),
		false,
	);
});

test("owner locks require every requested relationship and a current mailbox", async () => {
	await db.query(partner);
	const lock = `select lock_doc_deal_sources('${deal}','${mail}','{}','{${broker}}')`;
	await db.query(lock);
	await denied(lock.replace(broker, other));
	await db.query(`set local engine.user_id='${other}'`);
	await denied(lock);
});

test("watch controls combine thread due time and disposition only for authorized actors", async () => {
	await db.query(partner);
	const controls = `select * from doc_nudge_controls('${deal}','thread:${mail}',now(),null,null,null)`;
	assert.deepEqual((await db.query(controls)).rows, [
		{
			paused: false,
			ended: false,
			snoozed: false,
			doc_only: false,
			disposition: "absent",
			matches: false,
		},
	]);
	await db.query(`insert into doc_watch(owner_user_id,target,settings,doc_only) values ('${owner}','thread:${mail}',jsonb_build_object('key','thread:${mail}','due',now()+interval '1 day'),true);
	set local engine.job='attention_alerts';`);
	assert.deepEqual((await db.query(controls)).rows, [
		{
			paused: false,
			ended: false,
			snoozed: true,
			doc_only: true,
			disposition: "absent",
			matches: false,
		},
	]);
	await db.query(
		`set local engine.job='mail_capture';set local engine.user_id='${other}'`,
	);
	assert.equal((await db.query(controls)).rowCount, 0);
});

async function approveReply() {
	await db.query(`update reply_draft set status='approved',to_address='broker@example.test',cc_address='second@example.test' where id='${reply}';
	insert into reply_draft_release(draft_id,approved_revision,mailbox_user_id,manifest,manifest_sha256)
	select id,revision,owner_user_id,jsonb_build_object('draft_id',id,'approved_revision',revision,'mailbox_user_id',owner_user_id,'attachments','[]'::jsonb,
	'source_activity_id',email_activity_id,'subject',subject,'body',body,'to',to_address,'cc',cc_address),'${hash}' from reply_draft;
	update reply_draft_release set claim_token='${claim}',claim_expires_at=now()+interval '1 minute';`);
}

test("the dispatch snapshot compares the producer's exact UTF-8 evidence and refuses changed terms", async () => {
	await db.query(partner + seed);
	const expected = await digestOf(evidence);
	const basis = await nextTransaction(connectionString, "job", async (tx) => {
		await stampNextSave(tx, { user: "partner_a" });
		return readDealDigest(tx, {
			kind: "inbound",
			deal_id: deal,
			activity_id: mail,
		});
	});
	assert.equal(basis, expected);
	assert.equal(
		await scalar(
			`encode(sha256(convert_to('{"facts":'||${evidence}::text||'}','UTF8')),'hex')`,
		),
		basis,
	);
	await denied(`update doc_deal_decision set reply_id='${reply}'`);
	await denied(
		`update doc_deal_decision set basis_hash='${basis}',reply_id=gen_random_uuid()`,
	);
	await db.query(
		`update doc_deal_decision set basis_hash='${basis}',reply_id='${reply}'`,
	);
	await denied("update doc_deal_decision set reply_id=null");
	await approveReply();
	assert.equal(await scalar(matches), false);
	await db.query(capture);
	assert.equal(await scalar(matches), true);
	assert.equal(await scalar(matches.replace(claim, randomUUID())), false);
	await db.query(`set local engine.user_id='${other}'`);
	assert.equal(await scalar(matches), false);
	await db.query(
		`reset role; set local engine.user_id='${owner}'; update email set authored='33', history='' where activity_id='${mail}'`,
	);
	assert.equal(await scalar(matches), false);
});

test("SQL and TypeScript agree on empty lists, nulls, delimiters and Unicode", async () => {
	for (const facts of [[], [["term", null, "a, b", "résumé", "☀", "a\\b"]]]) {
		const { rows } = await db.query(
			"select encode(sha256(convert_to('{\"facts\":'||array_to_json($1::text[])::text||'}','UTF8')),'hex') as digest",
			[facts],
		);
		assert.equal(rows[0].digest, dealDigest(facts));
	}
});
test("typed lane callbacks share the caller's transaction and preserve refusals", async () => {
	await nextTransaction(connectionString, "job", async (tx) => {
		const prepare: PrepareDealEmail = async (
			current,
			source,
			audience,
			fields,
		) => {
			assert.equal(current, tx);
			assert.equal(fields.recipient, "first@example.test");
			assert.equal(source.kind, "debrief");
			assert.equal(audience, "broker");
			return {
				kind: "prepared",
				conversation_id: randomUUID(),
				draft: { kind: "doc_email", turn_id: randomUUID(), version: 1 },
			};
		};
		const validate: ValidateDealSource = async (current) => {
			assert.equal(current, tx);
			return dealRefusals[0];
		};
		const line = A1.lines.brokers[0];
		assert.ok(line);
		const source = {
			kind: "debrief",
			owner_user_id: owner,
			deal_id: deal,
			debrief_id: randomUUID(),
			line_id: line.line_id,
			confirmation_id: randomUUID(),
			line_hash: hash,
		} as const;
		const result = await prepare(tx, source, "broker", line);
		assert.equal(result.kind, "prepared");
		assert.deepEqual(
			await validate(tx, source, result.draft, "dispatch"),
			dealRefusals[0],
		);
	});
});

test("a filed call needs the stamped owner and the exact scoped session", async () => {
	const activity = randomUUID(),
		session = randomUUID();
	await db.query(`set local engine.job='old_system'; insert into job values ('call_capture','Example call capture');
	set local engine.job='call_capture'; set local engine.user_id='${owner}';
	insert into activity(id,kind,happened_at) values ('${activity}','call',now());
	insert into activity_about(activity_id,deal_id) values ('${activity}','${deal}');`);
	const call = seed.replace(mail, activity).replace("null)", `'${session}')`);
	await denied(call);
	await db.query(
		(await readSchema("add-call-capture-sessions.sql"))
			.replace(/^begin;/, "")
			.replace(/commit;\s*$/, ""),
	);
	await db.query(`insert into call_capture_session values
	('${session}','${owner}','${hash}','${hash}',now(),'${hash}','${hash}','${hash}','${activity}','{${deal}}');
	insert into call_capture_deal values ('${session}','${deal}');
	set local role engine; set local engine.user_id='${other}'`);
	await denied(call);
	await db.query(`set local engine.user_id='${owner}'`);
	await denied(call.replace(session, randomUUID()));
	await db.query(call);
	await db.query(partner);
	assert.equal(
		await scalar("(select source_session_id from doc_deal_decision)"),
		session,
	);
	assert.match(
		JSON.stringify(await scalar(evidence.replace(mail, activity))),
		new RegExp(session),
	);
	await denied(
		`update doc_deal_decision set basis_hash='${hash}',reply_id='${reply}'`,
	);
});

test("a note needs both same-save job inserts and another partner's ask blocks Undo", async () => {
	const note = randomUUID();
	await db.query(partner + seed);
	await db.query(
		capture +
			`insert into activity(kind,id,happened_at,summary) values ('note','${note}',now(),'Review');
	insert into activity_about(activity_id,deal_id) values ('${note}','${deal}');`,
	);
	await db.query(partner);
	const bind = `update doc_deal_decision set note_change_id=(select id from change where table_name='activity' and record->>'id'='${note}' and action='insert')`;
	await denied(bind.replace(note, mail));
	await db.query(bind);
	await denied("update doc_deal_decision set note_change_id=null");
	const question = `doc_note_has_other_ask('${note}',null)`;
	assert.equal(await scalar(question), false);
	await db.query(`insert into partner_ask(id,author_id,recipient_id,target_kind,note_id,deal_id)
	values (gen_random_uuid(),'${owner}','${other}','deal','${note}','${deal}')`);
	assert.equal(await scalar("exists(select from partner_ask)"), false);
	assert.equal(await scalar(question), true);
});

async function emailTurn(turn: string, user = owner) {
	await db.query(`reset role;set local engine.job='';set local engine.user_id='${user}';
	insert into doc_conversation(id,owner_user_id) values ('${turn}','${user}');
	insert into doc_turn(id,owner_user_id,conversation_id,position,idempotency_key,request_hash,question,state,answer,answered_by)
	values ('${turn}','${user}','${turn}',1,gen_random_uuid(),'test','Visit?','answered',
	'{"proposal":{"kind":"new_email","target":{"ref":{"kind":"deal","id":"${deal}"}},"recipients":["broker@example.test"],"subject":"Tour","body":"Visit?"}}',null);
	insert into doc_email_draft(id,owner_user_id,conversation_id,target_kind,target_id,recipients,subject,body)
	values ('${turn}','${user}','${turn}','deal','${deal}','{broker@example.test}','Tour','Visit?');${partner}`);
}

async function approveDocCopy(draft: string) {
	const approval = randomUUID();
	await db.query(`${partner}
	insert into save_receipt(idempotency_key,verb,request_hash,answer,knowledge_user_id)
	values ('${approval}','doc-email-approval','test','{}','${owner}');
	update doc_email_draft set approval_id='${approval}',version=version+1 where id='${draft}';
	insert into reply_draft_release(draft_id,doc_email_draft_id,approved_revision,mailbox_user_id,manifest,manifest_sha256)
	select '${reply}',id,version,owner_user_id,jsonb_build_object('draft_id','${reply}','approved_revision',version,
		'mailbox_user_id',owner_user_id,'attachments','[]'::jsonb,'approval_id',approval_id,'doc_email_draft_id',id,
		'kind','doc_new_email','target_kind',target_kind,'target_id',target_id,'subject',subject,'body',body,
		'to',recipients[1],'cc','other@example.test'),'${hash}' from doc_email_draft where id='${draft}';
	${capture}update reply_draft_release set claim_token='${claim}',claim_expires_at=now()+interval '1 minute';`);
	assert.equal(await scalar(matches), true);
}

test("only an exact confirmed broker line and untouched ask can be reused", async () => {
	const turn = randomUUID(),
		ask = randomUUID(),
		note = randomUUID(),
		confirmation = randomUUID(),
		draft = randomUUID();
	const result: DebriefResult = {
		kind: "debrief",
		deal_id: deal,
		confirmation_id: confirmation,
		note_id: note,
		note_change_id: "15",
		link_change_id: "16",
		tour_id: randomUUID(),
		tour_revision: 2,
		ask_id: ask,
		recipient_id: other,
		draft_line_ids: ["first"],
	};
	const undo: UndoDebrief = {
		idempotency_key: randomUUID(),
		confirmation_id: confirmation,
		result,
	};
	assert.equal(undo.confirmation_id, result.confirmation_id);
	await db.query(`set local engine.user_id='${owner}';
	insert into tour_plan(id,deal_id,planned_on,planned_start_time) values ('${result.tour_id}','${deal}',current_date,'09:00');
	insert into tour_stop(tour_plan_id,property_id,position) values ('${result.tour_id}','${property}',1);
	insert into building_ownership(property_id,party_id,kind,source) values ('${property}','${broker}','listing_agent','Example');`);
	const post_hash = await digestOf(
		`doc_deal_evidence('${deal}',null,'debrief:${result.tour_id}',null)`,
	);
	await db.query(`set local engine.user_id='${owner}';
	insert into activity(kind,id,happened_at,summary) values ('note','${note}',now(),'Review');
	insert into activity_about(activity_id,deal_id) values ('${note}','${deal}');
	insert into partner_ask(id,author_id,recipient_id,target_kind,note_id,deal_id)
	values ('${ask}','${owner}','${other}','deal','${note}','${deal}');
	insert into save_receipt(idempotency_key,verb,request_hash,answer,knowledge_user_id)
	values ('${confirmation}','doc-confirmation','test','${JSON.stringify({ result, undo: { post_hash } })}','${owner}');
	insert into doc_conversation(id,owner_user_id) values ('${turn}','${owner}');
	insert into doc_turn(id,owner_user_id,conversation_id,position,idempotency_key,request_hash,question,state,answer,confirmation_key)
	values ('${turn}','${owner}','${turn}',1,gen_random_uuid(),'test','Visit?','answered','{"proposal":{"kind":"debrief"}}','${confirmation}');
	${partner}insert into doc_debrief_draft(owner_user_id,debrief_id,line_id,stop_ids,recipient_party_id,recipient,subject,body)
	values ('${owner}','${turn}','first','{one}','${broker}','broker@example.test','Tour','Visit?')`);
	const locked = `lock_debrief_ask('${turn}')`;
	assert.equal(await scalar(locked), true);
	assert.equal(
		await scalar(`doc_note_has_other_ask('${note}','${ask}')`),
		false,
	);
	await db.query(`set local engine.user_id='${other}'`);
	assert.equal(await scalar(locked), false);
	assert.equal(await scalar("exists(select from doc_debrief_draft)"), false);
	await db.query(
		`update partner_ask set first_read_at=now() where id='${ask}';${partner}`,
	);
	assert.equal(await scalar(locked), true);
	const foreign = randomUUID();
	await emailTurn(foreign, other);
	await denied(`update doc_debrief_draft set draft_turn_id='${foreign}'`);
	await emailTurn(draft);
	await db.query(`update doc_debrief_draft set draft_turn_id='${draft}'`);
	await denied("update doc_debrief_draft set draft_turn_id=null");
	await approveDocCopy(draft);
	await db.query(
		`reset role;set local engine.job='';update tour_plan set notes='Changed' where id='${result.tour_id}';${capture}`,
	);
	assert.equal(await scalar(matches), false);
	await db.query(capture);
	assert.equal(await scalar("exists(select from doc_debrief_draft)"), false);
});

test("non-mail nudges bind one owner's exact draft once per basis", async () => {
	const draft = randomUUID(),
		foreign = randomUUID();
	await emailTurn(foreign, other);
	await emailTurn(draft);
	const target = `stalled:${deal}`;
	const basis = await digestOf(
		`doc_deal_evidence('${deal}',null,'${target}','broker@example.test')`,
	);
	const insert = `insert into doc_nudge_draft values ('${owner}','${deal}','${target}','${basis}','${draft}')`;
	await denied(insert.replace(draft, foreign));
	await denied(insert.replace(target, `thread:${mail}`));
	await db.query(insert);
	await denied(insert, "23505");
	await denied("delete from doc_nudge_draft", "42501");
	await approveDocCopy(draft);
	await db.query(`${partner} insert into doc_watch(owner_user_id,target,settings,paused) values
	('${owner}','${target}','{"key":"${target}"}',true);${capture}`);
	assert.equal(await scalar(matches), false);
	await db.query(partner);
	await db.query(`set local engine.user_id='${other}'`);
	assert.equal(await scalar("exists(select from doc_nudge_draft)"), false);
});

test("the wire examples retain separate audiences, exact change IDs and reviewed intent", () => {
	const read: DealDecisions = {
		decisions: [D2, B1],
		withdrawn: [],
		handled: [],
	};
	const review: DecisionReview = {
		idempotency_key: randomUUID(),
		deal_id: D2.deal_id,
		previous_hash: D2.digest,
		current_hash: "d".repeat(64),
		drafts: D2.effects.flatMap((effect) =>
			effect.kind === "draft"
				? [
						{
							draft: effect.draft,
							audience: effect.audience,
							subject: "Question",
							body: "Please review.",
						},
					]
				: [],
		),
	};
	assert.deepEqual(
		review.drafts.map((d) => [d.audience, d.draft.kind]),
		[
			["broker", "reply"],
			["client", "doc_email"],
		],
	);
	const note = read.decisions[0]?.effects.find(
		(effect) => effect.kind === "note",
	);
	assert.ok(note);
	const undo: UndoDecisionNote = {
		idempotency_key: randomUUID(),
		deal_id: D2.deal_id,
		change_id: note.change_id,
	};
	assert.equal(JSON.parse(JSON.stringify(undo)).change_id, "9007199254740997");
	const watch: DecisionWatchCommand = {
		idempotency_key: randomUUID(),
		target: B1.target,
		basis: B1.digest,
		watch: null,
		action: "pause",
	};
	assert.equal(watch.target.split(":")[0], B1.source.kind);
	assert.ok(
		decisionWatchKinds.includes("deadline") &&
			decisionWatchKinds.includes("stalled"),
	);
	const { kind, sources, lines } = A1;
	const confirm: ConfirmDebrief = {
		idempotency_key: randomUUID(),
		edits: { kind, sources, lines, proposal_hash: sortedHash(A1) },
	};
	const drafts: MaterializeDebrief[] = confirm.edits.lines.brokers.map(
		(line) => ({
			idempotency_key: randomUUID(),
			confirmation_id: confirm.idempotency_key,
			line_hash: sortedHash(line),
		}),
	);
	assert.equal(new Set(drafts.map((d) => d.line_hash)).size, 2);
	assert.deepEqual(
		lines.brokers.flatMap((line) => line.stop_ids),
		lines.tour?.stops.map((stop) => stop.line_id),
	);
});

test("only the owner's exact bound follow-up survives a lost link or reassignment", async () => {
	await db.query(`set local engine.job='follow_up_draft';
	insert into doc_judgment_job(owner_user_id,activity_id,follow_up_deal_id,idempotency_key,kind,state,result)
	values ('${owner}','${mail}','${deal}',gen_random_uuid(),'follow_up_draft','answered','{"draft_id":"${reply}"}');
	${partner}`);
	const probe = `(select matches from doc_nudge_controls('${deal}','thread:${mail}',now(),'${reply}',null,null))`;
	assert.equal(await scalar(probe), false);
	await db.query(`reset role; update doc_judgment_job set result=result || '{"digest":"${hash}"}'
		where kind='follow_up_draft'; ${partner}`);
	assert.equal(await scalar(probe), true);
	assert.equal(await scalar(probe.replace(reply, randomUUID())), false);
	await db.query(`reset role; update doc_judgment_job set result=result - 'digest' || '{"recipient":"broker@example.test"}'
		where kind='follow_up_draft'; ${partner}`);
	assert.equal(await scalar(probe), true);
	await db.query(`reset role; update doc_judgment_job set result=result || '{"digest":"${hash}"}'
		where kind='follow_up_draft'; ${partner}`);
	const exact = probe.replace("null,null", `'${hash}','broker@example.test'`);
	assert.equal(await scalar(exact), true);
	assert.equal(await scalar(probe), true);
	await db.query(`reset role; set local engine.job='old_system'; savepoint linked;
		delete from activity_about where activity_id='${mail}' and deal_id='${deal}'; ${partner}`);
	assert.equal(await scalar(probe), true);
	assert.equal(await scalar(exact), null);
	await db.query(
		`rollback to linked; update deal set owner_user_id='${other}' where id='${deal}'; ${partner}`,
	);
	assert.equal(await scalar(probe), true);
	assert.equal(await scalar(exact), null);
	await db.query(`set local engine.user_id='${other}'`);
	assert.equal(await scalar(probe), null);
});

test("a follow-up release needs its exact job answer and unchanged thread head", async () => {
	await db.query(`set local engine.job='old_system';
	update email set sender='first@example.test',conversation_id='outbound' where activity_id='${mail}';
	insert into email_recipient(activity_id,position,address,kind) values ('${mail}',0,'broker@example.test','to');
	${partner}`);
	const target = `thread:${mail}`;
	const digest = await digestOf(
		`doc_deal_evidence('${deal}','${mail}','${target}','broker@example.test')`,
	);
	await approveReply();
	await db.query(capture);
	assert.equal(await scalar(matches), true);
	await db.query(`reset role; set local engine.job='follow_up_draft';
	insert into doc_judgment_job(owner_user_id,activity_id,follow_up_deal_id,idempotency_key,kind,state,result)
	values ('${owner}','${mail}','${deal}',gen_random_uuid(),'follow_up_draft','answered',
	'{"draft_id":"${reply}","digest":"${digest}","recipient":"broker@example.test"}');${capture}`);
	assert.equal(await scalar(matches), true);
	const controls = `(select matches from doc_nudge_controls('${deal}','${target}',now(),'${reply}','${digest}','broker@example.test'))`;
	assert.equal(await scalar(controls), true);
	assert.equal(await scalar(controls.replace(digest, hash)), false);
	assert.equal(await scalar(controls.replace("broker@", "other@")), false);
	const answer = randomUUID();
	await db.query(`reset role; insert into activity(id,kind,happened_at) values ('${answer}','email',now());
	insert into email(activity_id,message_id,conversation_id,sender,subject,body)
	values ('${answer}','new','outbound','broker@example.test','Re','Confirmed');
	insert into email_mailbox(activity_id,user_id) values ('${answer}','${owner}');
	${capture}`);
	assert.equal(await scalar(matches), false);
});

test("a replacement without extraction invalidates the broker approval before dispatch", async () => {
	const file = randomUUID();
	await db.query(`set local engine.job='mail_capture';set local engine.user_id='${owner}';
	insert into document_kind(slug,label) values ('offer','Offer') on conflict do nothing;
	insert into document(id,name,r2_key,deal_id,kind,content_type,sha256,bytes)
	values ('${file}','Offer.pdf','first','${deal}','offer','application/pdf','${hash}',15);
	insert into email_document(email_activity_id,document_id) values ('${mail}','${file}');
	${partner}${seed}`);
	const basis = await digestOf(evidence);
	await db.query(
		`update doc_deal_decision set basis_hash='${basis}',reply_id='${reply}'`,
	);
	await approveReply();
	await db.query(capture);
	assert.equal(await scalar(matches), true);
	await db.query(`reset role;
	insert into document(name,r2_key,deal_id,kind,content_type,sha256,bytes,version,supersedes_id)
	values ('Offer.pdf','replacement','${deal}','offer','application/pdf',repeat('b',64),18,2,'${file}');
	${capture}`);
	assert.equal(await scalar(matches), false);
});

test("reapplying the upgrade keeps the owner's existing decision and pointers", async (t) => {
	const previous = copyTest();
	await previous.setup();
	t.after(previous.cleanup);
	await previous.db.query(`begin;set local engine.job='old_system';
	insert into party(id,kind,name) values ('${owner}','person','Owner');
	insert into app_user(id,slug,is_account_partner) values ('${owner}','partner_a',true);
	insert into deal(id,name,owner_user_id) values ('${deal}','Example','${owner}');
	insert into activity(id,kind,happened_at) values ('${mail}','email',now());
	insert into email(activity_id,message_id,sender,subject,body) values ('${mail}','one','broker@example.test','Offer','Terms');
	insert into email_mailbox(activity_id,user_id) values ('${mail}','${owner}');
	insert into activity_about(activity_id,deal_id) values ('${mail}','${deal}');
	${capture}${seed};
	insert into reply_draft(email_activity_id,owner_user_id,proposed_by_job,evidence,subject,body)
	values ('${mail}','${owner}','mail_capture','Terms','Offer','Review');
	${partner}update doc_deal_decision set basis_hash='${hash}',reply_id=(select id from reply_draft);
	commit`);
	const read = async () =>
		(await previous.db.query("select * from doc_deal_decision")).rows;
	const original = await read();
	assert.equal(original.length, 1);
	const migration = await readSchema("add-doc-deal-decisions.sql");
	for (const pass of [1, 2]) {
		await previous.db.query(migration);
		assert.deepEqual(await read(), original, `migration ${pass}`);
	}
});
