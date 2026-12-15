import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { type TestContext, test } from "node:test";
import { sql } from "kysely";
import { type PrepareDealEmail, readDealDigest } from "../doc-deal-contract.ts";
import { docLinkOwnerTransaction } from "../doc-link.ts";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import {
	processInboundDecision,
	readInboundDecisions,
	reconcileInbound,
	reviewInboundDecision,
	undoInboundDecisionNote,
	validateInboundSource,
} from "./inbound-decision.ts";

const owner = randomUUID(),
	other = randomUUID(),
	broker = randomUUID(),
	client = randomUUID(),
	deal = randomUUID(),
	alternative = randomUUID(),
	property = randomUUID();
const capture = { job: "mail_capture", for_user: "partner_a" };
const partner = { user: "partner_a" };
const quote = "We propose $32 per square foot per year.";
const offer = {
	evidence: quote,
	property_id: property,
	from_party_id: broker,
	from_role: "listing_agent",
	rent_per_sf_yr: 32,
};

const prepare: PrepareDealEmail = async (
	tx,
	source,
	audience,
	{ recipient, body, subject },
) => {
	assert.equal(source.kind, "inbound");
	assert.equal(audience, "client");
	assert.equal(recipient, "client@example.test");
	assert.doesNotMatch(body, /private strategy/i);
	const turn_id = randomUUID();
	assert.deepEqual(
		await validateInboundSource(
			tx,
			source,
			{ kind: "doc_email", turn_id, version: 1 },
			"edit",
		),
		{ kind: "current", audience: "client", recipient },
	);
	const proposal = {
		kind: "new_email",
		target: { ref: { kind: "deal", id: deal } },
		recipients: [recipient],
		subject,
		body,
	};
	await sql`insert into doc_conversation(id,owner_user_id) values (${turn_id},${owner})`.execute(
		tx,
	);
	await sql`insert into doc_turn(id,owner_user_id,conversation_id,position,idempotency_key,request_hash,question,state,answer,answered_by)
 values (${turn_id},${owner},${turn_id},1,gen_random_uuid(),'test','Update?','answered',${JSON.stringify({ proposal })}::jsonb,null)`.execute(
		tx,
	);
	await sql`insert into doc_email_draft(id,owner_user_id,conversation_id,target_kind,target_id,recipients,subject,body)
 values (${turn_id},${owner},${turn_id},'deal',${deal},array[${recipient}]::email_address[],${subject},${body})`.execute(
		tx,
	);
	return {
		kind: "prepared",
		conversation_id: turn_id,
		draft: { kind: "doc_email", turn_id, version: 1 },
	};
};

async function fixture(t: TestContext, statement = quote) {
	const door = doorTest();
	const { db, save, writerUrl } = door;
	await door.setup();
	t.after(door.cleanup);
	await db.query(`set engine.job='old_system';
 insert into party(id,kind,name) values ('${owner}','person','First'),('${other}','person','Second'),('${broker}','person','Broker'),('${client}','person','Client');
 insert into app_user(id,slug,is_account_partner) values ('${owner}','partner_a',true),('${other}','partner_b',true);
 insert into role(slug,label) values ('listing_agent','Listing agent'),('client_contact','Client contact') on conflict do nothing;
 insert into deal(id,name,owner_user_id) values ('${deal}','Example A','${owner}'),('${alternative}','Example B','${owner}');
 insert into party_email(party_id,address,label) values ('${broker}','broker@example.test','work'),('${client}','client@example.test','work'),('${owner}','first@example.test','work');
 insert into deal_party(deal_id,party_id,role) values ('${deal}','${broker}','listing_agent'),('${deal}','${client}','client_contact'),('${alternative}','${broker}','listing_agent');
 insert into property(id,address) values ('${property}','Fixture property');
 insert into deal_property(deal_id,property_id) values ('${deal}','${property}');
 insert into offer(deal_id,property_id,round,from_party_id,from_role,offered_at,rent_per_sf_yr)
 values ('${deal}','${property}',1,'${broker}','listing_agent',now()-interval '2 days',30);
 insert into document_kind(slug,label) values ('signed_representation_agreement','Signed'),('offer','Offer'),('lease','Lease') on conflict do nothing;
 insert into document(name,r2_key,deal_id,kind,content_type,sha256,bytes)
 values ('Signed.pdf','signed','${deal}','signed_representation_agreement','application/pdf',repeat('a',64),15);`);
	const [code, mail] = await save(capture, "activities", {
		idempotency_key: randomUUID(),
		kind: "email",
		about: [],
		happened_at: new Date(Date.now() - 3600000).toISOString(),
		email: {
			message_id: "loi@example.test",
			conversation_id: "Example LOI",
			sender: "broker@example.test",
			recipients: [{ kind: "to", address: "first@example.test" }],
			subject: "Proposed rent",
			body: `${statement} Private strategy.`,
		},
	});
	assert.equal(code, 201, JSON.stringify(mail));
	const activity_id = mail.activity_id;
	assert.ok(typeof activity_id === "string");
	const key = { activity_id, deal_id: deal };
	const read = () =>
		docLinkOwnerTransaction(writerUrl, owner, (tx) =>
			readInboundDecisions(tx, owner),
		);
	const processKeys = async () => {
		const keys = await docLinkOwnerTransaction(writerUrl, owner, (tx) =>
			reconcileInbound(tx, owner),
		);
		for (const item of keys)
			await docLinkOwnerTransaction(writerUrl, owner, (tx) =>
				processInboundDecision(tx, owner, item, prepare),
			);
	};
	async function file(deal_id = deal) {
		const [status, answer] = await save(
			partner,
			`activities/${activity_id}/about`,
			{ idempotency_key: randomUUID(), about: [{ deal_id }] },
		);
		assert.equal(status, 200, JSON.stringify(answer));
	}
	return { ...door, key, read, processKeys, file };
}

// Connect Studio's normal door to the in-process Engine without a network listener.
async function studio(
	save: ReturnType<typeof doorTest>["save"],
	state: object,
	output: object,
) {
	const child = spawn(
		"python3",
		[
			"-B",
			"-c",
			`
import json
from datetime import datetime, timezone
from types import SimpleNamespace
from studio.mail.router import route
from studio.mail.engine import Reply
state, result = json.loads(input())
config = SimpleNamespace(owner="partner_a", account="first@example.test", account_id=1,
                         timezone=timezone.utc, partner_cc="second@example.test", internal_domain="example.test")
def door(method, path, payload):
    print(json.dumps([method, path, payload]), flush=True)
    return Reply(*json.loads(input()))
assert route(config, state, lambda: None, door, lambda *_: result, datetime.now(timezone.utc))
print(json.dumps(state))
`,
		],
		{ stdio: ["pipe", "pipe", "inherit"] },
	);
	const closed = once(child, "close");
	child.stdin.write(`${JSON.stringify([state, output])}\n`);
	try {
		for await (const line of createInterface({ input: child.stdout })) {
			const row = JSON.parse(line);
			if (!Array.isArray(row)) {
				Object.assign(state, row);
				continue;
			}
			const [method, path, body] = row;
			const result = await save(capture, path, body ?? {}, method);
			assert.ok(result[0] < 300, JSON.stringify(result));
			child.stdin.write(`${JSON.stringify(result)}\n`);
		}
		assert.equal((await closed)[0], 0);
	} finally {
		child.stdin.end();
	}
}

test("one delivery goes from Studio's pending B to manual A, two messages and one reversible note", async (t) => {
	const { key, db, save, writerUrl, read, processKeys, file } =
		await fixture(t);
	const state = {};
	await studio(save, state, {
		proposals: [
			{
				kind: "file_to_deal",
				deal_id: alternative,
				evidence: quote,
				confidence: 0.75,
			},
		],
	});
	assert.deepEqual(
		(
			await db.query(
				"select deal_id,status,ball_user_id,proposed_by_job from proposal where kind='file_to_deal'",
			)
		).rows,
		[
			{
				deal_id: alternative,
				status: "pending",
				ball_user_id: owner,
				proposed_by_job: "mail_capture",
			},
		],
	);
	await processKeys();
	assert.deepEqual((await read()).decisions, []);
	assert.equal((await db.query("select from deal_mail_change")).rowCount, 0);
	await file();
	assert.deepEqual(
		(
			await db.query(
				"select status,decided_by_user_id from proposal where kind='file_to_deal'",
			)
		).rows,
		[{ status: "superseded", decided_by_user_id: owner }],
	);
	for (let i = 0; i < 2; i++) {
		await studio(save, state, { offers: [{ ...offer, confidence: 0.95 }] });
		await processKeys();
	}
	const { decisions, handled } = await read();
	assert.equal(decisions.length, 1);
	const card = decisions[0];
	assert.ok(card?.kind === "inbound");
	assert.equal(card.deal_id, deal);
	assert.equal(card.deal_name, "Example A");
	assert.partialDeepStrictEqual(card.comparisons, [
		{ field: "Rent", previous: "30", proposed: "32", unit: "$/sf/year", quote },
	]);
	assert.deepEqual(card.questions, []);
	assert.deepEqual(
		(
			await db.query(
				"select deal_id,report ? 'link_change_id' as leaked from deal_mail_change",
			)
		).rows,
		[{ deal_id: deal, leaked: false }],
	);
	const drafts = card.effects.filter((e) => e.kind === "draft");
	assert.deepEqual(
		drafts.map((d) => d.audience),
		["broker", "client"],
	);
	assert.equal(handled.length, 1);
	assert.equal(
		(await db.query("select from activity where kind='note'")).rowCount,
		1,
	);
	assert.equal((await db.query("select from reply_draft_release")).rowCount, 0);
	const source = {
		kind: "inbound",
		owner_user_id: owner,
		...key,
		digest: card.digest,
	} as const;
	await docLinkOwnerTransaction(writerUrl, owner, async (tx) => {
		assert.equal(await readDealDigest(tx, source), card.digest);
		for (const { draft } of drafts)
			assert.equal(
				(await validateInboundSource(tx, source, draft, "approval")).kind,
				"current",
			);
	});
	const note = handled[0];
	assert.ok(note);
	await docLinkOwnerTransaction(writerUrl, owner, (tx) =>
		undoInboundDecisionNote(tx, owner, key.activity_id, {
			idempotency_key: randomUUID(),
			deal_id: deal,
			change_id: note.effect.change_id,
		}),
	);
	await processKeys();
	assert.deepEqual((await read()).handled, []);
	assert.equal(
		(await db.query("select from activity where kind='note'")).rowCount,
		0,
	);
});

async function attach(
	f: Awaited<ReturnType<typeof fixture>>,
	kind: string,
	prior?: string,
) {
	const id = randomUUID();
	await f.db.query(
		`insert into document(id,name,r2_key,deal_id,kind,content_type,sha256,bytes,version,supersedes_id)
 values ($1,'Example.pdf',$2,$3,$4,'application/pdf',repeat($5,64),18,$6,$7)`,
		[id, id, deal, kind, prior ? "c" : "b", prior ? 2 : 1, prior ?? null],
	);
	await f.db.query(
		"insert into email_document(email_activity_id,document_id) values($1,$2)",
		[f.key.activity_id, id],
	);
	return id;
}
async function extract(
	f: Awaited<ReturnType<typeof fixture>>,
	id: string,
	title: string,
	rate: number,
) {
	const [status, receipt] = await f.save(
		capture,
		`deals/${deal}/documents/${id}/extractions`,
		{
			idempotency_key: randomUUID(),
			method: "pdf_text",
			model: null,
			extractor_version: "test",
			text_format_version: "v1",
			pages: [
				title,
				`Premises: Fixture property\nBase rent: $${rate} per square foot per year`,
			],
		},
	);
	assert.equal(status, 201, JSON.stringify(receipt));
	return receipt.extraction_id;
}
test("a replacement PDF withdraws both drafts before extraction and compares both readings without another round", async (t) => {
	const f = await fixture(t);
	await f.file();
	const first = await attach(f, "offer");
	await extract(f, first, "LETTER OF INTENT", 32);
	const [status, result] = await f.save(capture, `deals/${deal}/auto-offers`, {
		idempotency_key: randomUUID(),
		activity_id: f.key.activity_id,
		...offer,
	});
	assert.equal(status, 200, JSON.stringify(result));
	await f.processKeys();
	const before = (await f.read()).decisions[0];
	assert.ok(before?.kind === "inbound");
	assert.equal(before.comparisons.length, 1);
	assert.equal(before.comparisons[0]?.page, 2);
	const replacement = await attach(f, "offer", first);
	await docLinkOwnerTransaction(f.writerUrl, owner, async (tx) => {
		for (const { draft } of before.effects.filter((e) => e.kind === "draft"))
			assert.deepEqual(
				await validateInboundSource(
					tx,
					{
						kind: "inbound",
						owner_user_id: owner,
						...f.key,
						digest: before.digest,
					},
					draft,
					"approval",
				),
				{ kind: "refused", reason: "source_changed" },
			);
	});
	assert.equal((await f.read()).withdrawn.length, 2);
	await extract(f, replacement, "LETTER OF INTENT", 33);
	await f.processKeys();
	const after = (await f.read()).decisions[0];
	assert.ok(after?.kind === "inbound");
	assert.equal(after.key, before.key);
	assert.notEqual(after.digest, before.digest);
	assert.equal(after.basis_hash, before.digest);
	assert.deepEqual(
		after.comparisons.map((c) => c.proposed),
		["32", "33"],
	);
	assert.equal(after.comparisons[1]?.page, 2);
	assert.ok(after.questions.length);
	assert.equal((await f.db.query("select from offer")).rowCount, 2);
	assert.equal(
		(await f.db.query("select from activity where kind='note'")).rowCount,
		1,
	);
});
test("an unsigned lease stays a candidate and a replacement invalidates its evidence immediately", async (t) => {
	const f = await fixture(t);
	await f.file();
	const id = await attach(f, "lease");
	const extraction_id = await extract(f, id, "LEASE\nDRAFT", 31);
	await f.processKeys();
	const card = (await f.read()).decisions[0];
	assert.ok(card?.kind === "inbound");
	assert.partialDeepStrictEqual(
		card.effects.filter((e) => e.kind === "lease"),
		[{ extraction_id, base_version: null, base_version_id: null }],
	);
	assert.equal(card.comparisons[0]?.page, 2);
	assert.equal((await f.db.query("select from lease")).rowCount, 0);
	await attach(f, "lease", id);
	assert.notEqual((await f.read()).decisions[0]?.digest, card.digest);
});

async function reviewed(f: Awaited<ReturnType<typeof fixture>>) {
	const [code, queue] = await f.save(capture, "router-queue", {}, "GET");
	assert.equal(code, 200);
	assert.ok(Array.isArray(queue.reviewed));
	return queue.reviewed;
}

for (const conflict of ["pending", "second link", "removed"]) {
	test(`a ${conflict} filing blocks both queue selection and an in-flight reviewed pass`, async (t) => {
		const f = await fixture(t);
		const { activity_id } = f.key;
		await f.file();
		const [selected] = await reviewed(f);
		assert.ok(selected);
		if (conflict === "pending") {
			const [code, result] = await f.save(capture, "proposals", {
				idempotency_key: randomUUID(),
				kind: "file_to_deal",
				activity_id,
				deal_id: alternative,
				evidence: quote,
			});
			assert.equal(code, 201, JSON.stringify(result));
		} else if (conflict === "second link") await f.file(alternative);
		else
			await f.db.query(
				`begin;set local engine.job='';set local engine.user_id='${owner}';delete from activity_about where activity_id='${activity_id}' and deal_id='${deal}';commit;`,
			);
		assert.deepEqual(await reviewed(f), []);
		const [code] = await f.save(capture, `deals/${deal}/auto-offers`, {
			...offer,
			activity_id,
			link_change_id: selected.link_change_id,
			idempotency_key: randomUUID(),
		});
		assert.equal(code, 409);
		await f.processKeys();
		assert.deepEqual((await f.read()).decisions, []);
		assert.equal(
			(await f.db.query("select from deal_mail_change")).rowCount,
			0,
		);
	});
}

test("accepting A after mail ages out runs one pass and concurrent preparation cannot duplicate either draft", async (t) => {
	const f = await fixture(t);
	const { activity_id } = f.key;
	const [code, proposal] = await f.save(capture, "proposals", {
		idempotency_key: randomUUID(),
		kind: "file_to_deal",
		activity_id,
		deal_id: deal,
		evidence: quote,
	});
	assert.equal(code, 201);
	await f.db.query(
		"update activity set happened_at=now()-interval '50 days' where id=$1",
		[activity_id],
	);
	const [status, accepted] = await f.save(
		partner,
		`proposals/${proposal.proposal_id}/decision`,
		{
			idempotency_key: randomUUID(),
			decision: "accept",
			reason: "Confirmed the property.",
			deal_id: deal,
		},
	);
	assert.equal(status, 200, JSON.stringify(accepted));
	assert.equal((await reviewed(f)).length, 1);
	const state = {
		version: 2,
		routing_review: { [activity_id]: "write_refused" },
	};
	await studio(f.save, state, { offers: [{ ...offer, confidence: 0.99 }] });
	assert.deepEqual(await reviewed(f), []);
	await Promise.all([f.processKeys(), f.processKeys()]);
	assert.equal((await f.read()).handled.length, 1);
	assert.equal((await f.db.query("select from doc_email_draft")).rowCount, 1);
	assert.equal((await f.db.query("select from reply_draft")).rowCount, 1);
	const note = (await f.read()).handled[0];
	assert.ok(note);
	await f.db.query(`begin;set local engine.job='';set local engine.user_id='${owner}';
 update activity set summary='Partner correction' where id='${note.effect.activity_id}';commit;`);
	await assert.rejects(
		docLinkOwnerTransaction(f.writerUrl, owner, (tx) =>
			undoInboundDecisionNote(tx, owner, activity_id, {
				deal_id: deal,
				change_id: note.effect.change_id,
				idempotency_key: randomUUID(),
			}),
		),
	);
	assert.deepEqual((await f.read()).handled, []);
});

test("reviewed capture requires the authenticated owner's mailbox and keeps the safe audience without representation", async (t) => {
	const f = await fixture(t);
	await f.file();
	const [selected] = await reviewed(f);
	const request = {
		...offer,
		activity_id: f.key.activity_id,
		link_change_id: selected.link_change_id,
		idempotency_key: randomUUID(),
	};
	const path = `deals/${deal}/auto-offers`;
	assert.equal(
		(await f.save({ ...capture, for_user: "partner_b" }, path, request))[0],
		409,
	);
	assert.equal((await f.db.query("select from deal_mail_change")).rowCount, 0);
	await f.db.query(
		"delete from document where kind='signed_representation_agreement'",
	);
	assert.equal((await f.save(capture, path, request))[0], 200);
	await f.processKeys();
	const card = (await f.read()).decisions[0];
	assert.ok(card);
	assert.deepEqual(
		card.effects.filter((e) => e.kind === "draft").map((e) => e.audience),
		["client"],
	);
	assert.equal(card.questions[0]?.audience, "broker");
});

test("an amount stated per month does not support annual rent per square foot", async (t) => {
	const evidence = "We propose $32 per month.";
	const f = await fixture(t, evidence);
	await f.file();
	await studio(
		f.save,
		{},
		{ offers: [{ ...offer, evidence, confidence: 0.95 }] },
	);
	await f.processKeys();
	const card = (await f.read()).decisions[0];
	assert.ok(card);
	assert.partialDeepStrictEqual(card.comparisons, [
		{ previous: null, proposed: null, unit: null, quote: evidence },
	]);
	assert.ok(card.questions.length);
	assert.deepEqual(
		card.effects.filter((e) => e.kind === "draft"),
		[],
	);
});

test("removing the filing withdraws both messages but leaves the original note reversible", async (t) => {
	const f = await fixture(t);
	await f.file();
	await studio(f.save, {}, { offers: [{ ...offer, confidence: 0.95 }] });
	await f.processKeys();
	const { activity_id } = f.key;
	await f.db.query(
		`begin;set local engine.job='';set local engine.user_id='${owner}';delete from activity_about where activity_id='${activity_id}' and deal_id='${deal}';commit;`,
	);
	const result = await f.read();
	assert.deepEqual(result.decisions, []);
	assert.equal(result.withdrawn.length, 2);
	const note = result.handled[0];
	assert.ok(note);
	await docLinkOwnerTransaction(f.writerUrl, owner, (tx) =>
		undoInboundDecisionNote(tx, owner, activity_id, {
			idempotency_key: randomUUID(),
			deal_id: deal,
			change_id: note.effect.change_id,
		}),
	);
	assert.deepEqual((await f.read()).handled, []);
});

test("review advances only the displayed basis and exact pair of messages", async (t) => {
	const f = await fixture(t);
	await f.file();
	await studio(f.save, {}, { offers: [{ ...offer, confidence: 0.95 }] });
	await f.processKeys();
	const card = (await f.read()).decisions[0];
	assert.ok(card);
	const file = await attach(f, "offer");
	await extract(f, file, "LETTER OF INTENT", 32);
	const fresh = (await f.read()).decisions[0];
	assert.ok(fresh);
	const drafts = card.effects
		.filter((e) => e.kind === "draft")
		.map(({ draft, audience }) => ({
			draft,
			audience,
			subject: "Review",
			body: `For ${audience}`,
		}));
	const input = {
		idempotency_key: randomUUID(),
		deal_id: deal,
		previous_hash: card.digest,
		current_hash: fresh.digest,
		drafts,
	};
	const edits: string[] = [];
	const review = (lines: typeof drafts) =>
		docLinkOwnerTransaction(f.writerUrl, owner, (tx) =>
			reviewInboundDecision(
				tx,
				owner,
				f.key.activity_id,
				{ ...input, drafts: lines },
				async (_, line) => {
					assert.ok(line.body);
					edits.push(line.body);
				},
			),
		);
	await assert.rejects(review(drafts.slice(1)));
	assert.deepEqual(edits, []);
	await review(drafts);
	assert.deepEqual(edits, ["For broker", "For client"]);
	assert.deepEqual((await f.read()).withdrawn, []);
	await assert.rejects(review(drafts));
});

test("a scoped call reuses its applied effects and rejects changed report or transfer on replay", async (t) => {
	const f = await fixture(t);
	for (const migration of [
		"add-call-capture-sessions.sql",
		"add-call-review-step-merge.sql",
		"add-private-call-log.sql",
	])
		await f.db.query(await readSchema(migration));
	await f.db.query("insert into job values ('call_capture','Call capture')");
	const session = randomUUID(),
		claim = randomUUID();
	const post = async (suffix: string, body: object) => {
		const response = await f.request(
			{ job: "call_capture", for_user: "partner_a" },
			`call-captures/${session}${suffix}`,
			{
				method: "POST",
				headers: { "Capture-Claim": claim },
				body: JSON.stringify(body),
			},
		);
		return [response.status, await response.json()] as const;
	};
	const scope = { started_at: "2026-01-07T16:00:00Z", deal_ids: [deal] };
	assert.equal((await post("", scope))[0], 201);
	assert.equal((await post("", { ...scope, deal_ids: [alternative] }))[0], 409);
	const transfer = {
		transfer_hash: "1".repeat(64),
		consent: "all_participants",
	};
	const candidates = [
		{
			kind: "log_call",
			deal_id: deal,
			effect_key: "note",
			automatic: true,
			evidence: "Discussed the proposal.",
			what: "Discussed the proposal.",
		},
	];
	assert.equal(
		(await post("/candidates", { ...transfer, candidates }))[0],
		201,
	);
	const report = {
		...transfer,
		deal_ids: [deal],
		summary: "Reviewed the plan.",
	};
	assert.equal(
		(await post("/report", { ...report, consent: undefined }))[0],
		422,
	);
	const [code, result] = await post("/report", report);
	assert.equal(code, 201, JSON.stringify(result));
	assert.deepEqual(await post("/report", report), [200, result]);
	assert.equal(
		(await post("/report", { ...report, transfer_hash: "2".repeat(64) }))[0],
		409,
	);
	assert.equal(
		(await post("/report", { ...report, summary: "Changed" }))[0],
		409,
	);
	await f.processKeys();
	const { decisions, handled } = await f.read();
	assert.equal(decisions.length, 1);
	assert.deepEqual(decisions[0]?.effects, [
		{ kind: "call_effect", source_session_id: session, effect_key: "note" },
	]);
	assert.deepEqual(handled, []);
	assert.equal(
		(await f.db.query("select from activity where kind='note'")).rowCount,
		1,
	);
	assert.equal((await f.db.query("select from reply_draft")).rowCount, 0);
});
