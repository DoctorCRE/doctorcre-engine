import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { sql } from "kysely";
import type { DealDecisions } from "../shared/doc-deal-decisions.ts";
import { A1, type DebriefResult } from "../shared/doc-debrief.ts";
import type { DecisionWatchChoice as Choice } from "../shared/doc-watches.ts";
import { dispatchStandingJobs } from "./doc.ts";
import { prepareDealEmail, withDealMailValidation } from "./doc-deal-mail.ts";
import { groundDebrief } from "./doc-debrief.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { claimDocWork } from "./doc-queue.ts";
import { claimGuidance } from "./doc-task-guidance.ts";
import { nextTransaction } from "./next-connection.ts";
import { stampNextSave } from "./next-save.ts";
import { withPartnerAuth } from "./partner-auth.ts";
import { storeReplyDraft } from "./reply-drafts.ts";
import { sortedHash } from "./save.ts";
import { readSchema } from "./test-copy.ts";
import { doorTest } from "./test-door.ts";
import { quietEmail } from "./test-follow-up.ts";
import { exampleReplySender } from "./test-worker.ts";
import worker, { partnerApp } from "./worker.ts";

const owner = randomUUID(),
	other = randomUUID(),
	broker = randomUUID(),
	client = randomUUID(),
	company = randomUUID(),
	deal = randomUUID(),
	property = randomUUID(),
	alternative = randomUUID();
const partner = { user: "first" },
	foreign = { user: "second" };
const job = { job: "mail_capture", for_user: partner.user };
const cc = "second@example.test",
	brokerAddress = "broker@example.test",
	clientAddress = "client@example.test";
const decisions = "doc/deal-decisions";
const intent = () => ({ idempotency_key: randomUUID() });
const empty = { decisions: [], withdrawn: [], handled: [] };

async function fixture(t: TestContext) {
	const door = doorTest();
	// Use the deployed fetch boundary for the job requests made by doorTest.
	t.mock.method(
		worker,
		"request",
		(url: string, init: RequestInit, env: object) =>
			worker.fetch(new Request(url, init), env),
	);
	await door.setup();
	t.after(door.cleanup);
	const { db, writerUrl, request, save } = door;
	await db.query(`set engine.job='old_system';
 insert into party(id,kind,name) values ('${owner}','person','First'),('${other}','person','Second'),('${broker}','person','Broker'),('${client}','person','Client'),('${company}','company','Firm');
 insert into app_user(id,slug,is_account_partner) values ('${owner}','first',true),('${other}','second',true);
 insert into role(slug,label) values ('listing_agent','Listing agent'),('client_contact','Client contact') on conflict do nothing;
 insert into deal(id,name,owner_user_id) values ('${deal}','Example A','${owner}'),('${alternative}','Example B','${owner}');
 insert into party_email(party_id,address,label,is_primary) values ('${broker}','${brokerAddress}','work',true),('${client}','${clientAddress}','work',true),('${owner}','first@example.test','work',true),('${other}','${cc}','work',true);
 insert into party_company(person_id,company_id) values ('${client}','${company}');
 insert into deal_party(deal_id,party_id,role) values ('${deal}','${broker}','listing_agent'),('${deal}','${client}','client_contact'),('${alternative}','${broker}','listing_agent');
 insert into property(id,address) values ('${property}','Fixture property');
 insert into deal_property(deal_id,property_id) values ('${deal}','${property}');
 insert into document_kind(slug,label) values ('signed_representation_agreement','Signed'),('offer','Offer') on conflict do nothing;
 insert into document(name,r2_key,deal_id,kind,content_type,sha256,bytes)
 values ('Signed.pdf','signed','${deal}','signed_representation_agreement','application/pdf',repeat('a',64),15);`);
	const read = async (actor = partner) => {
		const response = await request(actor, decisions, {});
		assert.equal(response.status, 200, await response.clone().text());
		assert.equal(response.headers.get("Cache-Control"), "private, no-store");
		return response.json<DealDecisions>();
	};
	const post = async (
		actor: Parameters<typeof save>[0],
		path: string,
		body: object = {},
		expected = 200,
	) => {
		const [code, result] = await save(actor, path, { ...intent(), ...body });
		assert.equal(code, expected, path + JSON.stringify(result));
		return result;
	};
	const refresh = () => dispatchStandingJobs(writerUrl, Date.now());
	return { ...door, post, read, refresh };
}
type Rig = Awaited<ReturnType<typeof fixture>>;

async function extractedOffer(
	f: Rig,
	activity_id: string,
	rent = 32,
	prior?: string,
) {
	const file = await attach(f, activity_id, prior);
	await f.post(
		job,
		`deals/${deal}/documents/${file}/extractions`,
		{
			method: "pdf_text",
			model: null,
			extractor_version: "test",
			text_format_version: "v1",
			pages: [
				"LETTER OF INTENT",
				`Premises: Fixture property\nBase rent: $${rent} per square foot per year`,
			],
		},
		201,
	);
	return file;
}

async function inbound(f: Rig, includeFile = false) {
	const { db, post, refresh, read, save } = f;
	const quote = "We propose $32 per square foot per year.";
	await db.query(`insert into offer(deal_id,property_id,round,from_party_id,from_role,offered_at,rent_per_sf_yr)
 values ('${deal}','${property}',1,'${broker}','listing_agent',now()-interval '2 days',30)`);
	const { activity_id } = await post(
		job,
		"activities",
		{
			kind: "email",
			about: [],
			happened_at: new Date(Date.now() - 3600000).toISOString(),
			email: {
				message_id: "loi@example.test",
				conversation_id: "Example LOI",
				sender: brokerAddress,
				recipients: [{ kind: "to", address: "first@example.test" }],
				subject: "Proposed rent",
				body: quote,
			},
		},
		201,
	);
	assert.ok(typeof activity_id === "string");
	await post(
		job,
		"proposals",
		{
			kind: "file_to_deal",
			activity_id,
			deal_id: alternative,
			evidence: quote,
		},
		201,
	);
	await refresh();
	assert.deepEqual(await read(), empty);
	await post(partner, `activities/${activity_id}/about`, {
		about: [{ deal_id: deal }],
	});
	assert.deepEqual(
		(await db.query("select status from proposal where kind='file_to_deal'"))
			.rows,
		[{ status: "superseded" }],
	);
	const [status, queue] = await save(job, "router-queue", {}, "GET");
	assert.equal(status, 200);
	assert.ok(Array.isArray(queue.reviewed));
	const [selected] = queue.reviewed;
	assert.equal(selected.activity_id, activity_id);
	assert.equal(selected.deal_id, deal);
	await post(job, `deals/${deal}/auto-offers`, {
		activity_id,
		link_change_id: selected.link_change_id,
		evidence: quote,
		property_id: property,
		from_party_id: broker,
		from_role: "listing_agent",
		rent_per_sf_yr: 32,
	});
	const original = includeFile
		? await extractedOffer(f, activity_id)
		: undefined;
	await refresh();
	const { decisions: cards, handled } = await read();
	assert.equal(cards.length, 1);
	const [card] = cards;
	assert.ok(card?.kind === "inbound");
	assert.equal(card.deal_name, "Example A");
	assert.partialDeepStrictEqual(card.comparisons, [
		{
			previous: "30",
			proposed: "32",
			unit: "$/sf/year",
			...(original
				? {
						page: 2,
						document_id: original,
						quote: "$32 per square foot per year",
					}
				: { quote }),
		},
	]);
	const drafts = card.effects.filter((e) => e.kind === "draft");
	assert.deepEqual(
		drafts.map((d) => d.audience),
		["broker", "client"],
		JSON.stringify(card.questions),
	);
	const copy = drafts.find((e) => e.draft.kind === "doc_email")?.draft;
	assert.ok(copy?.kind === "doc_email");
	const [note] = handled;
	assert.ok(note);
	return { card, activity_id, drafts, copy, note, original };
}
async function attach(f: Rig, activity: string, prior?: string) {
	const id = randomUUID();
	await f.db.query(
		`insert into document(id,name,r2_key,deal_id,kind,content_type,sha256,bytes,version,supersedes_id)
 values ($1,'Example.pdf',$2,$3,'offer','application/pdf',$4,18,coalesce((select version+1 from document where id=$5),1),$5)`,
		[id, id, deal, randomBytes(32).toString("hex"), prior ?? null],
	);
	await f.db.query(
		"insert into email_document(email_activity_id,document_id) values($1,$2)",
		[activity, id],
	);
	return id;
}

test("a manually filed offer yields one private decision, separate reviewed drafts and one reversible note", async (t) => {
	const f = await fixture(t);
	const { card, activity_id, drafts, note } = await inbound(f);
	await f.refresh();
	assert.deepEqual((await f.read()).decisions, [card]);
	assert.deepEqual(await f.read(foreign), empty);
	const home = "home/inbox?view=dashboard&contract=home-inbox.v6";
	for (const path of [home, `${home}&cover=other`]) {
		const response = await f.request(
			partner,
			path,
			{},
			{ HOME_INBOX_READ_SCHEMA: "next" },
		);
		assert.equal(response.status, 200, await response.clone().text());
		assert.ok(!("decisions" in (await response.json<object>())));
	}
	assert.equal(
		(await f.request(partner, `${decisions}?cover=other`, {})).status,
		400,
	);
	const file = await extractedOffer(f, activity_id);
	const [fresh] = (await f.read()).decisions;
	assert.ok(fresh && fresh.digest !== card.digest);
	const review = {
		...intent(),
		deal_id: deal,
		previous_hash: card.digest,
		current_hash: fresh.digest,
		drafts: drafts.map(({ audience, draft }) => ({
			audience,
			draft,
			subject: "Terms",
			body: `Reviewed for ${audience}`,
		})),
	};
	const path = `${decisions}/${activity_id}/review`;
	await f.post(partner, path, { ...review, extra: true }, 400);
	await f.post(foreign, path, review, 404);
	await f.post(partner, path, { ...review, current_hash: card.digest }, 409);
	await f.post(
		partner,
		path.replace(activity_id, activity_id.toUpperCase()),
		review,
	);
	assert.equal((await f.post(partner, path, review)).replayed, true);
	assert.equal(
		(await f.post(partner, path, { ...review, drafts: [] }, 409)).error,
		"key_reuse",
	);
	assert.deepEqual((await f.read()).withdrawn, []);
	const undo = `${decisions}/${activity_id}/undo-note`;
	const body = { ...intent(), deal_id: deal, change_id: note.effect.change_id };
	await f.post(
		partner,
		undo,
		{ ...body, change_id: "9223372036854775808" },
		400,
	);
	await f.post(partner, undo, body);
	assert.equal((await f.post(partner, undo, body)).replayed, true);
	await attach(f, activity_id, file);
	await f.refresh();
	const changed = await f.read();
	assert.equal(changed.decisions[0]?.key, card.key);
	assert.equal(changed.withdrawn.length, 2);
	assert.deepEqual(changed.handled, []);
	assert.equal(
		(await f.db.query("select from reply_draft_release")).rowCount,
		0,
	);
	await f.db.query("delete from email_mailbox where activity_id=$1", [
		activity_id,
	]);
	assert.deepEqual(await f.read(), empty);
	await f.post(partner, path, review, 404);
	await f.post(partner, undo, body, 404);
});

async function signIn(f: Rig) {
	const { db, connectionString } = f;
	const secret = randomBytes(32).toString("hex"),
		appOrigin = "https://app.example.test";
	await db.query(await readSchema("partner-auth.sql"));
	await db.query(
		`insert into doctorcre_auth."user"(id,partner_user_id,name,email,"emailVerified","createdAt","updatedAt")
 values ('test',$1,'Example','user@example.test',true,now(),now())`,
		[owner],
	);
	await db.query(
		`insert into doctorcre_auth.account(id,"userId","providerId","accountId","createdAt","updatedAt") values ('test','test','google','test',now(),now())`,
	);
	const session = await withPartnerAuth(
		{ secret, appOrigin, connectionString },
		async ({ auth }) =>
			(await auth.$context).internalAdapter.createSession("test"),
	);
	const {
		rows: [row],
	} = await db.query(
		'select "csrfToken" from doctorcre_auth.session where id=$1',
		[session.id],
	);
	const signature = createHmac("sha256", secret)
		.update(session.token)
		.digest("base64");
	return async <T = object>(path: string, body?: object, status = 200) => {
		const res = await partnerApp.request(
			`${appOrigin}/api/engine/${path.startsWith("reply-drafts/") ? path : `doc/${path}`}`,
			{
				method: body ? "POST" : "GET",
				headers: {
					Cookie:
						"__Host-doctorcre_session=" +
						encodeURIComponent(`${session.token}.${signature}`),
					Origin: appOrigin,
					"x-carr-csrf": row.csrfToken,
					"Sec-Fetch-Site": "same-origin",
					"Content-Type": "application/json",
				},
				...(body && { body: JSON.stringify(body) }),
			},
			{
				DATABASE: { connectionString: f.readerUrl },
				DATABASE_WRITER: { connectionString: f.writerUrl },
				PARTNER_AUTH_DATABASE: { connectionString },
				PARTNER_APP_ORIGIN: appOrigin,
				PARTNER_AUTH_SECRET: secret,
				OUTLOOK_REPLY_SENDER: exampleReplySender,
			},
		);
		assert.equal(res.status, status, path + (await res.clone().text()));
		return res.json<T>();
	};
}

for (const materialize of [false, true])
	test(`only opted-in debrief turns expose private lines and replay after ${materialize ? "draft preparation" : "Undo"}`, async (t) => {
		const f = await fixture(t),
			doc = await signIn(f);
		const second = randomUUID(),
			stop = randomUUID();
		await f.db.query(`insert into party(id,kind,name) values ('${second}','person','Second broker');
 insert into deal_party(deal_id,party_id,role) values ('${deal}','${second}','listing_agent');
 insert into party_email(party_id,address,label) values ('${second}','late@example.test','work');
 insert into property(id,address) values ('${stop}','Second fixture');
 insert into deal_property(deal_id,property_id) values ('${deal}','${stop}');
 insert into building_ownership(property_id,party_id,kind,source) values ('${property}','${broker}','listing_agent','Example'),('${stop}','${second}','listing_agent','Example');`);
		const context = { kind: "deal" as const, id: deal };
		const ask = { ...intent(), question: "Review these visits.", context };
		const {
			turn: { id },
			conversation_id,
		} = await doc<{ turn: { id: string }; conversation_id: string }>(
			"turns?debrief=1",
			ask,
			202,
		);
		const stored = (
			await f.db.query("select context from doc_turn where id=$1", [id])
		).rows[0].context;
		assert.deepEqual(stored, { ...context, debrief: true });
		const proposal = await docLinkOwnerTransaction(
			f.writerUrl,
			owner,
			async (tx) => {
				assert.ok(A1.lines.ask && A1.lines.tour);
				const guidance = await claimGuidance(tx, stored);
				return groundDebrief(
					tx,
					owner,
					{ ref: context, label: "Example A" },
					{
						...A1.lines,
						ask: { ...A1.lines.ask, recipient_id: other },
						tour: {
							...A1.lines.tour,
							day: new Date(Date.now() + 7 * 86400000)
								.toISOString()
								.slice(0, 10),
							stops: A1.lines.tour.stops.map((s, i) => ({
								...s,
								property_id: i ? stop : property,
							})),
						},
						brokers: A1.lines.brokers.map((line, i) => ({
							...line,
							recipient_party_id: i ? second : broker,
							recipient: i ? "late@example.test" : brokerAddress,
						})),
					},
					guidance.digest,
				);
			},
		);
		const text = "Please review the debrief.";
		await f.db.query(
			"update doc_turn set state='answered',share_sources='[]',continuity_sources_complete=true,answer=$2 where id=$1",
			[
				id,
				{
					kind: "answer",
					text,
					sources: [proposal.target],
					proposal,
					guidance_digest: proposal.sources.guidance_digest,
				},
			],
		);
		const chat = `conversations/${conversation_id}`;
		type Chat = {
			turns: {
				answer: { text: string; proposal: unknown };
				confirmation: DebriefResult | null;
				lines?: {
					line_id: string;
					line_hash: string;
					draft_turn_id: string | null;
				}[];
			}[];
		};
		const open = async (suffix = "?debrief=1") => {
			const [turn] = (await doc<Chat>(chat + suffix)).turns;
			assert.ok(turn);
			return turn;
		};
		assert.deepEqual((await open()).answer.proposal, proposal);
		assert.equal((await open("?knowledge_draft=1")).answer.proposal, null);
		const shared = await doc<Chat>(`${chat}/shares/preview`, {
			recipient_user_id: other,
		});
		assert.equal(shared.turns[0]?.answer.text, text);
		assert.equal(shared.turns[0]?.answer.proposal, null);
		assert.doesNotMatch(JSON.stringify(shared), /Can we visit/);
		const path = `turns/${id}`,
			confirm = `${path}/confirmation`;
		const command = {
			...intent(),
			edits: {
				kind: "debrief",
				proposal_hash: sortedHash(proposal),
				sources: proposal.sources,
				lines: proposal.lines,
			},
		};
		const receipt = await doc<{ result: DebriefResult }>(confirm, command);
		const { result } = receipt;
		assert.equal(result.confirmation_id, command.idempotency_key);
		assert.ok(!("undo" in receipt));
		assert.deepEqual(await doc(confirm, command), { replayed: true, result });
		const legacy = await open("");
		assert.equal(legacy.answer.text, text);
		assert.equal(legacy.answer.proposal, null);
		assert.equal(legacy.confirmation, null);
		assert.ok(!legacy.lines);
		const saved = await open();
		const followUp = await doc<{ turn: { id: string } }>(
			"turns",
			{ ...intent(), question: "What is next?", conversation_id, context },
			202,
		);
		const claim = await docLinkOwnerTransaction(f.writerUrl, owner, (tx) =>
			claimDocWork(tx, owner, "mac"),
		);
		assert.ok(claim?.kind === "turn" && claim.turn.id === followUp.turn.id);
		assert.deepEqual(claim.turn.context, context);
		assert.match(JSON.stringify(claim), /Please review the debrief/);
		assert.doesNotMatch(JSON.stringify(claim), /Can we visit/);

		assert.deepEqual(saved.confirmation, result);
		assert.equal(saved.lines?.length, 2);
		const line = saved.lines?.[0];
		assert.ok(line);
		const undo = {
			...intent(),
			confirmation_id: result.confirmation_id,
			result,
		};
		if (materialize) {
			const draft = `${path}/debrief/${line.line_id}/draft`;
			const body = {
				...intent(),
				confirmation_id: result.confirmation_id,
				line_hash: line.line_hash,
			};
			const prepared = await doc<{ result: { draft: { turn_id: string } } }>(
				draft,
				body,
			);
			assert.deepEqual(await doc(draft, body), { ...prepared, replayed: true });
			assert.equal(
				(await open()).lines?.[0]?.draft_turn_id,
				prepared.result.draft.turn_id,
			);
			await doc(`${path}/debrief/undo`, undo, 409);
		} else {
			await doc(`${path}/debrief/undo`, undo);
			assert.partialDeepStrictEqual(await doc(`${path}/debrief/undo`, undo), {
				replayed: true,
			});
			const reversed = await open();
			assert.deepEqual(reversed.lines, []);
			assert.equal(reversed.answer.proposal, null);
			assert.deepEqual(reversed.confirmation, {
				...result,
				undone: true,
				draft_line_ids: [],
			});
			assert.deepEqual(await doc(confirm, command), {
				replayed: true,
				result: reversed.confirmation,
			});
			assert.doesNotMatch(
				JSON.stringify(await doc("turns?debrief=1", ask)),
				/Can we visit/,
			);
		}
		assert.equal(
			(await f.db.query("select from reply_draft_release")).rowCount,
			0,
		);
	});

async function deadline(f: Rig) {
	const id = randomUUID();
	await f.db.query(`set engine.job=''; set engine.user_id='${owner}';insert into critical_date(id,deal_id,kind,due_on,source) values ('${id}','${deal}','other',current_date+2,'Example');
 update critical_date set status='open' where id='${id}'`);
	return id;
}
async function outbound(f: Rig) {
	await f.db.query(
		"update document set created_at=now()-interval '15 days' where deal_id=$1",
		[deal],
	);
	return quietEmail(f.db, deal, owner, "request", {
		sender: "first@example.test",
		to: [brokerAddress],
		age: 6,
	});
}
type Watches = {
	items: {
		id: string;
		version: number;
		state: string;
		choice: Choice | null;
	}[];
	choices: Choice[];
};

test("a stalled decision names the deal and carries the version needed to park it", async (t) => {
	const f = await fixture(t);
	await f.db.query(
		"insert into deal(name,owner_user_id,created_at) values ('Example C',$1,'2020-01-02T01:00Z')",
		[owner],
	);
	const [card] = (await f.read()).decisions;
	assert.ok(card?.kind === "nudge" && card.source.kind === "stalled");
	assert.equal(card.deal_name, "Example C");
	assert.match(
		card.summary ?? "",
		/^Deal created on Jan 1, 2020 · \d+ days quiet$/,
	);
	const detail = await f.request(
		partner,
		`deals/${card.deal_id}`,
		{},
		{ DEALS_READ_SCHEMA: "next" },
	);
	assert.partialDeepStrictEqual(await detail.json(), {
		deal_id: card.deal_id,
		operating_state: "active",
		seen: card.source.seen_change_id,
	});
	await f.post(partner, `deals/${card.deal_id}/changes`, {
		seen_change_id: card.source.seen_change_id,
		fields: { parking_reason: "client_paused", parking_note: null },
	});
	assert.deepEqual((await f.read()).decisions, []);
});

test("only the decision view supplies the broker thread basis for keyed controls", async (t) => {
	const f = await fixture(t);
	const doc = await signIn(f);
	const mail = await outbound(f);
	const [thread] = (await f.read()).decisions;
	assert.ok(thread?.kind === "nudge" && thread.target === `thread:${mail}`);
	const legacy = await doc<Watches>("watches?choose=1");
	const expanded = await doc<Watches>("watches?view=decisions&choose=1");
	const choice = expanded.choices.find((c) => c.key === thread.target);
	assert.ok(legacy.choices[0] && !("basis" in legacy.choices[0]));
	assert.deepEqual(choice, { ...legacy.choices[0], basis: thread.digest });
	const command = { target: choice.key, basis: choice.basis, watch: null };
	await f.post(partner, `${decisions}/watch`, { ...command, action: "pause" });
	const [paused] = (await doc<Watches>("watches?view=decisions")).items;
	assert.equal(paused?.state, "paused");
	assert.deepEqual(paused.choice, choice);
	const [old] = (await doc<Watches>("watches")).items;
	assert.equal(old?.choice, null);
	assert.equal(old.version, paused.version);
	await f.post(partner, `${decisions}/watch`, {
		...command,
		action: "resume",
		watch: { id: paused.id, version: paused.version },
	});
	const [active] = (await doc<Watches>("watches")).items;
	assert.deepEqual(active?.choice, legacy.choices[0]);
	assert.deepEqual(
		(await doc<Watches>("watches?view=decisions")).items[0]?.choice,
		choice,
	);
});

test("only the latest ended decision without a note accompanies the recreate choice", async (t) => {
	const f = await fixture(t);
	const doc = await signIn(f);
	await deadline(f);
	const [date] = (await f.read()).decisions;
	assert.ok(date?.kind === "nudge");
	const path = `${decisions}/watch`;
	const target = { target: date.target, basis: date.digest };
	for (let round = 0; round < 2; round++) {
		await f.post(partner, path, { ...target, watch: null, action: "create" });
		const [item] = (await doc<Watches>("watches?view=decisions")).items;
		assert.ok(item);
		await f.post(partner, path, {
			...target,
			watch: { id: item.id, version: item.version },
			action: "end",
		});
		const { items, choices } = await doc<Watches>(
			"watches?view=decisions&choose=1",
		);
		assert.deepEqual(
			items.map((i) => i.id),
			[item.id],
		);
		assert.equal(items[0]?.state, "ended");
		assert.equal(items[0]?.choice?.basis, date.digest);
		assert.deepEqual(
			items[0]?.choice,
			choices.find((c) => c.key === date.target),
		);
	}
});

test("sweeps preserve independent deadlines and expanded watches stay out of the legacy view even when unavailable", async (t) => {
	const f = await fixture(t),
		doc = await signIn(f);
	const mail = await outbound(f),
		id = await deadline(f);
	for (let i = 0; i < 2; i++) {
		await f.post({ job: "attention_alerts" }, "deals/attention-alerts");
		await f.refresh();
	}
	const cards = (await f.read()).decisions;
	assert.deepEqual(
		cards.map((d) => d.source.kind),
		["deadline", "thread"],
	);
	const [date] = cards;
	assert.ok(date?.kind === "nudge");
	const watch = {
		...intent(),
		target: date.target,
		basis: date.digest,
		watch: null,
		action: "create",
	};
	const path = `${decisions}/watch`;
	await f.post(foreign, path, watch, 404);
	await f.post(partner, path, { ...watch, action: "invalid" }, 400);
	await f.post(partner, path, watch);
	assert.equal((await f.post(partner, path, watch)).replayed, true);
	assert.equal(
		(await f.post(partner, path, { ...watch, action: "pause" }, 409)).error,
		"key_reuse",
	);
	const watches = (expanded: boolean) =>
		doc<Watches>(`watches?choose=1${expanded ? "&view=decisions" : ""}`);
	const current = await watches(true);
	const [item] = current.items;
	assert.ok(item);
	assert.equal(item.choice?.key, date.target);
	assert.equal(item.choice.basis, date.digest);
	assert.deepEqual(
		current.choices.find((c) => c.key === date.target),
		item.choice,
	);
	await f.post(
		partner,
		path,
		{
			...watch,
			...intent(),
			action: "pause",
			watch: { id: item.id, version: item.version + 1 },
		},
		409,
	);
	await f.post(
		partner,
		path,
		{
			...watch,
			...intent(),
			action: "pause",
			watch: { id: randomUUID(), version: item.version },
		},
		404,
	);
	assert.ok(!(await watches(false)).choices.some((c) => c.key === date.target));
	assert.deepEqual((await watches(false)).items, []);
	await quietEmail(f.db, deal, owner, "request", {
		sender: brokerAddress,
		age: 0,
	});
	assert.ok(
		!(await f.read()).decisions.some((d) => d.key === `thread:${mail}`),
	);
	assert.equal((await f.read()).decisions[0]?.key, date.key);
	await f.db.query(
		"update critical_date set due_on=current_date+20 where id=$1",
		[id],
	);
	assert.equal((await watches(true)).items[0]?.choice, null);
	assert.deepEqual((await watches(false)).items, []);
	await f.post(partner, path, watch, 404);
});
async function scheduledCopy(
	f: Rig,
	turnId: string,
	recipient = clientAddress,
) {
	return docLinkOwnerTransaction(f.writerUrl, owner, async (tx) => {
		const approval = randomUUID();
		await tx
			.insertInto("save_receipt")
			.values({
				idempotency_key: approval,
				verb: "doc-email-approval",
				request_hash: "fixture",
				answer: {},
				knowledge_user_id: owner,
			})
			.execute();
		const draft = await tx
			.updateTable("doc_email_draft")
			.set({ approval_id: approval, version: 2 })
			.where("id", "=", turnId)
			.returningAll()
			.executeTakeFirstOrThrow();
		const draft_id = randomUUID();
		const manifest = {
			kind: "doc_new_email",
			draft_id,
			approved_revision: 2,
			doc_email_draft_id: turnId,
			mailbox_user_id: owner,
			approval_id: approval,
			target_kind: "deal",
			target_id: draft.target_id,
			subject: draft.subject,
			body: draft.body,
			to: recipient,
			cc,
			attachments: [],
		};
		const manifest_sha256 = sortedHash(manifest);
		const scheduled = sql<string>`statement_timestamp() + interval '1 day'`;
		await tx
			.insertInto("reply_draft_release")
			.values({
				draft_id,
				approved_revision: 2,
				doc_email_draft_id: turnId,
				mailbox_user_id: owner,
				manifest,
				manifest_sha256,
				scheduled_for: scheduled,
				ready_at: scheduled,
			})
			.execute();
		await tx
			.updateTable("reply_draft_release")
			.set({ ready_at: sql<string>`statement_timestamp()` })
			.where("draft_id", "=", draft_id)
			.execute();
		return { draft_id, version: 2, manifest_sha256 };
	});
}

async function dispatchAfter(
	f: Rig,
	route: string,
	args: object,
	mutate: () => Promise<void>,
) {
	const reached = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<void>();
	const dispatch = f.request(
		job,
		`${route}/dispatch`,
		{
			method: "POST",
			body: JSON.stringify({
				idempotency_key: randomUUID(),
				...args,
			}),
		},
		{
			OUTLOOK_REPLY_SENDER: {
				async profiles(mailbox: string) {
					reached.resolve();
					await resume.promise;
					return exampleReplySender.profiles(mailbox);
				},
			},
		},
	);
	try {
		await Promise.race([
			reached.promise,
			dispatch.then(async (response) => {
				assert.fail(
					`dispatch stopped before the fence: ${response.status} ${await response.clone().text()}`,
				);
			}),
		]);
		await mutate();
	} finally {
		resume.resolve();
	}
	return dispatch;
}

async function mailRelease(f: Rig) {
	const activity_id = await outbound(f);
	const [source] = (await f.read()).decisions;
	assert.ok(source?.kind === "nudge" && source.source.kind === "thread");
	const words = {
		subject: "Re: Site tour",
		body: "Could you confirm availability?",
	};
	const reply = await nextTransaction(f.writerUrl, "save", async (tx) => {
		await stampNextSave(tx, { job: "follow_up_draft" });
		return storeReplyDraft(
			tx,
			{ activity_id, owner_user_id: owner },
			{
				...words,
				proposed_by_job: "follow_up_draft",
				evidence: "Can we tour the site?",
			},
		);
	});
	await f.db.query(
		`insert into doc_judgment_job(owner_user_id,activity_id,follow_up_deal_id,idempotency_key,kind,state,result)
 values ($1,$2,$3,$4,'follow_up_draft','answered',$5)`,
		[
			owner,
			activity_id,
			deal,
			randomUUID(),
			{ draft_id: reply.id, digest: source.digest, recipient: brokerAddress },
		],
	);
	const probe = await docLinkOwnerTransaction(f.writerUrl, owner, (tx) =>
		sql<{
			matches: boolean;
		}>`select matches from doc_nudge_controls(${deal},${source.target},now(),${reply.id},null,null)`.execute(
			tx,
		),
	);
	assert.equal(probe.rows[0]?.matches, true);
	const doc = await signIn(f);
	const approved = await doc<{ version: number }>(
		`reply-drafts/${reply.id}/submission`,
		{
			...intent(),
			version: 1,
			...words,
			to: brokerAddress,
			cc,
			document_ids: [],
			delivery_contract: "managed",
		},
	);
	return {
		draft_id: reply.id,
		version: approved.version,
		mutate: async () => {
			await f.db.query(
				"update email_recipient set address=$2 where activity_id=$1",
				[activity_id, clientAddress],
			);
		},
	};
}
async function deadlineRelease(f: Rig, change: string) {
	const id = await deadline(f);
	await f.refresh();
	const [date] = (await f.read()).decisions;
	const draft = date?.effects.find((e) => e.kind === "draft")?.draft;
	assert.ok(
		date?.kind === "nudge" && draft?.kind === "doc_email",
		JSON.stringify(date),
	);
	return {
		...(await scheduledCopy(f, draft.turn_id, brokerAddress)),
		mutate: async () => {
			if (change === "deadline unchanged") return;
			if (change === "deadline quiet hours") {
				await f.db.query(
					`insert into user_preference(user_id,time_zone,quiet_from,quiet_until)
                select $1, 'America/New_York', (local_now - interval '2 hours')::time, (local_now + interval '2 hours')::time
                from (select now() at time zone 'America/New_York' local_now) clock`,
					[owner],
				);
				return;
			}
			if (change === "deadline competing draft") {
				const competing = await withDealMailValidation(
					async () => ({
						kind: "current",
						audience: "broker",
						recipient: brokerAddress,
					}),
					() =>
						docLinkOwnerTransaction(f.writerUrl, owner, (tx) =>
							prepareDealEmail(
								tx,
								{
									kind: "nudge",
									owner_user_id: owner,
									deal_id: deal,
									target: date.target,
									digest: date.digest,
								},
								"broker",
								{
									recipient_party_id: broker,
									recipient: brokerAddress,
									subject: "Tour details",
									body: "Please confirm the time.",
								},
							),
						),
				);
				assert.equal(competing.kind, "prepared");
				return;
			}
			await f.db.query(
				"update critical_date set due_on=current_date+30 where id=$1",
				[id],
			);
		},
	};
}
async function clientRelease(f: Rig, change: string) {
	const { copy, activity_id, original } = await inbound(f, change === "PDF");
	return {
		...(await scheduledCopy(f, copy.turn_id)),
		mutate: async () => {
			if (change === "PDF") {
				assert.ok(original);
				await attach(f, activity_id, original);
			}
			if (change === "hold" || change === "company")
				await f.db.query(
					"insert into do_not_contact(party_id,reason) values ($1,'Synthetic hold')",
					[change === "hold" ? client : company],
				);
			if (change === "recipient")
				await f.db.query("delete from party_email where party_id=$1", [client]);
		},
	};
}
for (const change of [
	"PDF",
	"hold",
	"company",
	"recipient",
	"unchanged",
	"mail nudge",
	"deadline",
	"deadline quiet hours",
	"deadline competing draft",
	"deadline unchanged",
])
	test(`mailbox dispatch compares live facts after owner review: ${change}`, async (t) => {
		const f = await fixture(t);
		const release =
			change === "mail nudge"
				? await mailRelease(f)
				: change.startsWith("deadline")
					? await deadlineRelease(f, change)
					: await clientRelease(f, change);
		const route = `reply-drafts/${release.draft_id}`;
		const claim = await f.post(job, `${route}/claim`, {
			version: release.version,
		});
		const args = {
			version: release.version,
			claim_token: claim.claim_token,
			manifest_sha256: claim.manifest_sha256,
			attempt_id: randomUUID(),
		};
		const [code, body] = await f.save(
			{ ...job, for_user: foreign.user },
			`${route}/dispatch`,
			{ ...intent(), ...args },
		);
		assert.ok(code === 403 || code === 404);
		assert.ok(!("manifest" in body));
		const res = await dispatchAfter(f, route, args, release.mutate);
		const expected = change.endsWith("unchanged");
		const answer = await res.json<{ granted?: boolean }>();
		assert.equal(res.status, expected ? 200 : 409, JSON.stringify(answer));
		assert.equal(answer.granted === true, expected);
		const {
			rows: [row],
		} = await f.db.query(
			"select dispatched_at,review_required_at,manifest,outcome from reply_draft_release where draft_id=$1",
			[release.draft_id],
		);
		assert.equal(Boolean(row.dispatched_at), expected);
		assert.equal(Boolean(row.review_required_at), !expected);
		assert.deepEqual(row.manifest, claim.manifest);
		assert.equal(row.outcome, "pending");
		if (expected)
			assert.equal(
				(await f.post(job, `${route}/dispatch`, args)).granted,
				false,
			);
	});

for (const [latest, use, dismissPrevious] of [
	[33, "file", false],
	[33, "email", false],
	[34, "file", false],
	[34, "email", true],
] as const)
	test(`replacement offer at ${latest} lets both drafts be reviewed using the ${use}${dismissPrevious ? " after dismissing 33" : ""}`, async (t) => {
		const f = await fixture(t);
		const { activity_id, card, original, drafts } = await inbound(f, true);
		assert.ok(original);
		const rent = use === "file" ? String(latest) : "32";
		const first = await extractedOffer(f, activity_id, 33, original);
		const mail = `deals/${deal}/mail-changes`;
		let file = first;
		if (latest === 34) {
			await f.refresh();
			const [before] = (await f.read()).decisions;
			assert.ok(before?.kind === "inbound");
			const previous = before.effects.find((e) => e.kind === "mail_change");
			assert.ok(previous);
			file = await extractedOffer(f, activity_id, 34, first);
			if (dismissPrevious)
				await f.post(partner, `${mail}/${previous.id}/decision`, {
					version: previous.version,
					action: "dismiss",
				});
		}
		await f.refresh();
		const [conflict] = (await f.read()).decisions;
		assert.ok(conflict?.kind === "inbound" && conflict.questions.length);
		assert.deepEqual(
			conflict.comparisons.map((c) => c.proposed),
			["32", String(latest)],
		);
		const pending = conflict.effects.find((e) => e.kind === "mail_change");
		assert.ok(pending);
		const diagnostics = await f.request(
			partner,
			"job-runs/practice-diagnostics",
			{},
		);
		assert.partialDeepStrictEqual(await diagnostics.json(), {
			counts: { pending_reviews: 1 },
			oldest_pending: { href: `/deals?deal=${deal}` },
		});
		const input = {
			deal_id: deal,
			previous_hash: card.digest,
			drafts: drafts.map(({ audience, draft }) => ({
				audience,
				draft,
				subject: "Terms",
				body: `Reviewed ${rent} for ${audience}`,
			})),
		};
		const path = `${decisions}/${activity_id}/review`;
		await f.post(
			partner,
			path,
			{ ...input, current_hash: conflict.digest },
			409,
		);
		await f.post(partner, `${mail}/${pending.id}/decision`, {
			version: pending.version,
			action: "round",
			use: { rent_per_sf_yr: use },
		});
		await f.refresh();
		const [resolved] = (await f.read()).decisions;
		assert.ok(resolved?.kind === "inbound");
		assert.deepEqual(resolved.questions, []);
		assert.deepEqual(await (await f.request(partner, mail, {})).json(), {
			changes: [],
		});
		assert.deepEqual(
			resolved.comparisons.map((c) => c.proposed),
			[rent],
		);
		assert.equal(
			resolved.comparisons[0]?.document_id,
			use === "file" ? file : null,
		);
		await f.post(partner, path, { ...input, current_hash: resolved.digest });
		assert.deepEqual((await f.read()).withdrawn, []);
		assert.deepEqual(
			(
				await f.db.query(
					"select body from reply_draft union all select body from doc_email_draft order by body",
				)
			).rows,
			[
				{ body: `Reviewed ${rent} for broker` },
				{ body: `Reviewed ${rent} for client` },
			],
		);
	});

test("review refuses changes to frozen wording and holds the copy while saving the editable reply", async (t) => {
	const f = await fixture(t);
	const { activity_id, card, copy } = await inbound(f);
	const release = await scheduledCopy(f, copy.turn_id);
	const frozen = async () =>
		(
			await f.db.query(
				"select subject,body,version,manifest,review_required_at,dispatched_at from doc_email_draft d join reply_draft_release r on r.doc_email_draft_id=d.id where r.draft_id=$1",
				[release.draft_id],
			)
		).rows[0];
	const before = await frozen();
	await extractedOffer(f, activity_id);
	const [fresh] = (await f.read()).decisions;
	assert.ok(fresh?.kind === "inbound");
	const drafts = fresh.effects
		.filter((e) => e.kind === "draft")
		.map(({ audience, draft }) => ({
			audience,
			draft,
			subject: "Updated terms",
			body: `New wording for ${audience}`,
		}));
	const path = `${decisions}/${activity_id}/review`;
	const input = {
		deal_id: deal,
		previous_hash: card.digest,
		current_hash: fresh.digest,
	};
	await f.post(partner, path, { ...input, drafts }, 409);
	assert.deepEqual(await frozen(), before);
	assert.deepEqual((await f.read()).decisions, [fresh]);
	assert.ok(
		fresh.effects.some(
			(e) =>
				e.kind === "draft" && e.audience === "client" && e.state === "approved",
		),
	);
	await f.post(partner, path, {
		...input,
		drafts: drafts.filter((d) => d.audience === "broker"),
	});
	const after = await frozen();
	assert.ok(after.review_required_at);
	assert.deepEqual(after, {
		...before,
		review_required_at: after.review_required_at,
	});
	assert.deepEqual(
		(await f.db.query("select subject,body from reply_draft")).rows,
		[{ subject: "Updated terms", body: "New wording for broker" }],
	);
	assert.deepEqual((await f.read()).withdrawn, []);
});

for (const edited of [false, true])
	test(`direct Doc reads withdraw stale generated text and preserve owner edits: edited=${edited}`, async (t) => {
		const f = await fixture(t);
		const { activity_id, original, copy } = await inbound(f, true);
		const doc = await signIn(f);
		const path = `email-drafts/${copy.turn_id}`;
		type Card = {
			conversation_id: string;
			subject: string;
			body: string;
			unavailable?: boolean;
		};
		const before = await doc<Card>(path);
		const chat = `conversations/${before.conversation_id}`;
		assert.ok(JSON.stringify(await doc(chat)).includes(before.subject));
		const wording = { subject: "Owner subject", body: "Owner wording" };
		if (edited)
			await doc(`${path}/edit`, { ...intent(), version: 1, ...wording });
		await attach(f, activity_id, original);
		const direct = await doc<Card>(path);
		const conversation = await doc<{ turns: { email_draft: Card }[] }>(chat);
		for (const result of [direct, conversation]) {
			assert.ok(!JSON.stringify(result).includes(before.subject));
			assert.ok(!JSON.stringify(result).includes(before.body));
		}
		for (const draft of [direct, conversation.turns[0]?.email_draft]) {
			assert.equal(draft?.unavailable, true);
			if (edited) assert.partialDeepStrictEqual(draft, wording);
		}
	});
