import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { sql } from "kysely";
import { docLinkOwnerTransaction } from "../doc-link.ts";
import { claimDocWork, finishDocJudgment } from "../doc-queue.ts";
import { nextTransaction } from "../next-connection.ts";
import { stampNextSave } from "../next-save.ts";
import { isArguments } from "../save-door.ts";
import { doorTest } from "../test-door.ts";
import { saveFilingJudgment } from "./filing-judgment.ts";
import { recordEmail } from "./next-record.ts";

const { db, setup, cleanup, request, save, writerUrl } = doorTest();
const partnerA = "00000000-0000-4000-8000-000000000001";
const partnerB = "00000000-0000-4000-8000-000000000002";
const contact = randomUUID();
const vendorContact = randomUUID();
const ambiguousContact = randomUUID();
const movingContact = randomUUID();
const formerContact = randomUUID();
const vendor = randomUUID();
const otherVendor = randomUUID();
const singleClient = randomUUID();
const multiClient = randomUUID();
const deal = randomUUID();
const otherDeal = randomUUID();
const clientDeal = randomUUID();
const capture = { job: "mail_capture", for_user: "partner_a" };
const secondMailbox = { ...capture, for_user: "partner_b" };
const partner = { user: "partner_a" };

before(async () => {
	await setup();
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${partnerA}', 'person', 'Example Partner'), ('${partnerB}', 'person', 'Second Partner'),
			('${contact}', 'person', 'Example Contact'),
			('${vendorContact}', 'person', 'Example Vendor Contact'),
			('${ambiguousContact}', 'person', 'Second Vendor Contact'),
			('${movingContact}', 'person', 'Moving Contact'),
			('${formerContact}', 'person', 'Former Vendor Contact'),
			('${vendor}', 'company', 'Example Vendor'), ('${otherVendor}', 'company', 'Second Vendor');
		insert into app_user (id, slug, is_account_partner) values ('${partnerA}', 'partner_a', true), ('${partnerB}', 'partner_b', true);
		insert into role (slug, label) values ('vendor', 'Vendor');
		insert into party_role (party_id, role) values ('${vendor}', 'vendor'), ('${otherVendor}', 'vendor');
		insert into party_company (person_id, company_id) values
			('${vendorContact}', '${vendor}'), ('${movingContact}', '${vendor}'),
			('${formerContact}', '${vendor}'),
			('${ambiguousContact}', '${vendor}'), ('${ambiguousContact}', '${otherVendor}');
		insert into party_email (party_id, address, label) values
			('${contact}', 'contact@example.test', 'work'),
			('${vendorContact}', 'vendor-contact@example.test', 'work'),
			('${movingContact}', 'moving-contact@example.test', 'work'),
			('${formerContact}', 'former-contact@example.test', 'work'),
			('${ambiguousContact}', 'ambiguous-contact@example.test', 'work');
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values
			('${singleClient}', 'company', 'Example Single-Deal Client', 'referral'),
			('${multiClient}', 'company', 'Example Multi-Deal Client', 'referral');
		insert into role (slug, label) values ('client', 'Client');
		insert into party_role (party_id, role) values
			('${singleClient}', 'client'), ('${multiClient}', 'client');
		insert into party_email (party_id, address, label) values
			('${singleClient}', 'client@single.example.test', 'work'),
			('${multiClient}', 'client@multi.example.test', 'work');
		insert into deal (id, name, owner_user_id) values
			('${deal}', 'Example Deal', '${partnerA}'), ('${otherDeal}', 'Other Deal', '${partnerA}'),
			('${clientDeal}', 'Example Client Deal', '${partnerA}');
		insert into deal_party (deal_id, party_id, role) values
			('${clientDeal}', '${singleClient}', 'client'),
			('${otherDeal}', '${singleClient}', 'vendor'),
			('${deal}', '${multiClient}', 'client'), ('${otherDeal}', '${multiClient}', 'client'),
			('${otherDeal}', '${vendor}', 'vendor');
		commit;`);
});
after(cleanup);

const evidence = "Please send the floor plan.";
function mail(
	name: string,
	conversation_id: string,
	about: object[] = [],
	earlier = false,
) {
	return {
		idempotency_key: randomUUID(),
		kind: "email",
		happened_at: earlier ? "2026-11-02T12:00:00Z" : "2026-11-03T12:00:00Z",
		about,
		email: {
			message_id: `${name}@example.test`,
			conversation_id,
			sender: "contact@example.test",
			recipients: [] as { address: string; kind: "to" }[],
			subject: "Floor plan",
			body: evidence,
		},
	};
}

function clientMail(name: string, conversation: string, earlier = false) {
	const message = mail(name, conversation, [], earlier);
	message.email.sender = "client@single.example.test";
	message.email.body = "Confirmed, see you then.";
	return message;
}

async function store(message: ReturnType<typeof mail>, caller = capture) {
	const [status, email] = await save(caller, "activities", message);
	assert.equal(status, 201);
	const { activity_id, about, replayed, link } = email;
	assert.ok(typeof activity_id === "string");
	return { activity_id, about, replayed, link };
}

async function propose(activity_id: string, deal_id = deal, caller = capture) {
	const [status, proposal] = await save(caller, "proposals", {
		idempotency_key: randomUUID(),
		kind: "file_to_deal",
		activity_id,
		deal_id,
		evidence,
	});
	assert.equal(status, 201);
	assert.ok(typeof proposal.proposal_id === "string");
	return proposal.proposal_id;
}

async function cards(...ids: string[]) {
	return mailboxCards(partner, ...ids);
}

async function mailboxCards(caller: { user: string }, ...ids: string[]) {
	const response = await request(caller, "home/inbox", { method: "GET" }, {});
	assert.equal(response.status, 200);
	const payload: unknown = await response.json();
	assert.ok(isArguments(payload) && Array.isArray(payload.items));
	return payload.items
		.filter(isArguments)
		.filter((card) =>
			ids.some((id) => id === card.proposal_id || id === card.reply_draft_id),
		);
}

for (const [winner, loser, owner] of [
	[capture, secondMailbox, partnerA],
	[secondMailbox, capture, partnerB],
] as const) {
	test(`a single-deal thread files once for ${winner.for_user} across retries and mailboxes, leaving its reply`, () =>
		checkCopies(winner, loser, owner));
}

async function checkCopies(
	winner: typeof capture,
	loser: typeof capture,
	owner: string,
) {
	const thread = `Outlook-reply-${winner.for_user}`;
	const message = mail(thread, thread);
	await store(
		mail(`earlier-${thread}`, thread, [{ deal_id: deal }], true),
		winner,
	);
	const first = await store(message, winner);
	const filing = await propose(first.activity_id, deal, winner);
	assert.deepEqual(first.link, {
		outcome: "linked",
		rule: "conversation",
		deal_id: deal,
	});
	const [draftStatus, draft] = await save(winner, "reply-drafts", {
		idempotency_key: randomUUID(),
		activity_id: first.activity_id,
		evidence,
		body: "I’ll send it shortly.",
		subject: "Re: Floor plan",
	});
	assert.equal(draftStatus, 201);
	assert.ok(typeof draft.draft_id === "string");
	await store(
		mail(`other-${thread}`, "Outlook-other", [{ deal_id: otherDeal }], true),
		loser,
	);
	const retry = { ...message, idempotency_key: randomUUID() };
	const copies = await Promise.all([
		store(retry, winner),
		store(
			{
				...message,
				idempotency_key: randomUUID(),
				email: { ...message.email, conversation_id: "Outlook-other" },
			},
			loser,
		),
	]);
	for (const copy of copies) {
		assert.equal(copy.activity_id, first.activity_id);
		assert.deepEqual(copy.about, [{ deal_id: deal }, { party_id: contact }]);
	}
	assert.equal((await store(retry, winner)).replayed, true);
	assert.deepEqual(
		(
			await db.query(
				`select
		(select count(*)::int from activity_about where activity_id = $1 and deal_id = $2) as links,
		(select count(*)::int from email_mailbox where activity_id = $1) as mailboxes`,
				[first.activity_id, deal],
			)
		).rows,
		[{ links: 1, mailboxes: 2 }],
	);
	assert.deepEqual(
		(
			await db.query(
				"select owner_user_id,reason from doc_handled_mail where activity_id=$1",
				[first.activity_id],
			)
		).rows,
		[{ owner_user_id: owner, reason: "conversation" }],
	);
	const [reply, extra] = await mailboxCards(
		{ user: winner.for_user },
		filing,
		draft.draft_id,
	);
	assert.ok(reply);
	assert.equal(extra, undefined);
	assert.equal(reply.reply_draft_id, draft.draft_id);
	assert.equal(reply.suggestions, undefined);
	const { rows } = await db.query("select status from proposal where id = $1", [
		filing,
	]);
	assert.deepEqual(rows, [{ status: "superseded" }]);
}

test("conversation filing needs the exact conversation ID and accepts a new outside participant", async () => {
	const parent = mail(
		"exact-parent",
		"Outlook-Exact",
		[{ deal_id: deal }],
		true,
	);
	parent.email.sender = "unknown@example.test";
	await store(parent);
	const message = mail("exact-child", "Outlook-Exact");
	message.email.sender = "unknown@example.test";
	const filed = await store(message);
	assert.deepEqual(filed.about, [{ deal_id: deal }]);
	const redundant = await propose(filed.activity_id);
	assert.deepEqual(await cards(redundant), []);
	const different = mail("different", "Outlook-exact");
	assert.deepEqual((await store(different)).about, [{ party_id: contact }]);
	const expanded = await store(mail("expanded", "Outlook-Exact"));
	assert.deepEqual(expanded.link, {
		outcome: "linked",
		rule: "conversation",
		deal_id: deal,
	});
	assert.deepEqual(expanded.about, [{ deal_id: deal }, { party_id: contact }]);
	assert.deepEqual(await cards(await propose(expanded.activity_id)), []);
});

test("a mail gateway quarantine notice in a filed conversation stays off the deal", async () => {
	await store(
		mail("gateway-parent", "Outlook-Gateway", [{ deal_id: deal }], true),
	);
	const notice = mail("gateway-notice", "Outlook-Gateway");
	notice.email.sender = "notice@example.mimecast.com";
	const [status, body] = await save(capture, "activities", notice);
	assert.equal(status, 422);
	assert.equal(body.error, "about_nothing");
});

test("a reply files to the only client deal from party-only conversation history", async () => {
	const conversation = "Outlook-single-client";
	const earlier = await store(
		mail(
			"single-client-parent",
			conversation,
			[{ party_id: singleClient }],
			true,
		),
	);
	assert.deepEqual(earlier.link, { outcome: "review", reason: "no_match" });

	const reply = await store(clientMail("single-client-reply", conversation));
	assert.deepEqual(reply.link, {
		outcome: "linked",
		rule: "conversation",
		deal_id: clientDeal,
	});
	assert.deepEqual(reply.about, [
		{ deal_id: clientDeal },
		{ party_id: singleClient },
	]);
	assert.deepEqual(
		await cards(await propose(reply.activity_id, clientDeal)),
		[],
	);
});

test("party-only conversation history for a client with two deals leaves the reply in review", async () => {
	const conversation = "Outlook-multi-client";
	const earlier = clientMail("multi-client-parent", conversation, true);
	earlier.email.sender = "client@multi.example.test";
	assert.deepEqual((await store(earlier)).about, [{ party_id: multiClient }]);

	const message = clientMail("multi-client-reply", conversation);
	message.email.sender = earlier.email.sender;
	const reply = await store(message);
	assert.deepEqual(reply.link, { outcome: "review", reason: "several_deals" });
	assert.deepEqual(reply.about, [{ party_id: multiClient }]);
	assert.equal((await cards(await propose(reply.activity_id))).length, 1);
});

test("a vendor deal does not provide conversation evidence from a party link", async () => {
	const conversation = "Outlook-vendor-deal";
	await store(
		mail("vendor-deal-parent", conversation, [{ party_id: vendor }], true),
	);

	const reply = await store(mail("vendor-deal-reply", conversation));
	assert.deepEqual(reply.link, { outcome: "review", reason: "no_match" });
});

test("a prior email filed to another deal does not provide evidence for the client's deal", async () => {
	const conversation = "Outlook-client-other-deal";
	await store(
		mail(
			"client-other-deal-parent",
			conversation,
			[{ deal_id: otherDeal }, { party_id: singleClient }],
			true,
		),
	);

	const reply = await store(
		clientMail("client-other-deal-reply", conversation),
	);
	assert.deepEqual(reply.link, {
		outcome: "review",
		reason: "participants_expanded",
	});
	assert.deepEqual(reply.about, [{ party_id: singleClient }]);
});

test("a partner unlink on a prior email prevents the party link from filing the reply", async () => {
	const conversation = "Outlook-client-unlinked-history";
	const earlier = await store(
		mail(
			"client-unlinked-parent",
			conversation,
			[{ deal_id: clientDeal }, { party_id: singleClient }],
			true,
		),
	);
	await db.query(`begin; select set_config('engine.user_id', '${partnerA}', true);
		delete from activity_about where activity_id = '${earlier.activity_id}' and deal_id = '${clientDeal}';
		commit;`);

	const reply = await store(mail("client-unlinked-reply", conversation));
	assert.deepEqual(reply.link, { outcome: "review", reason: "no_match" });
	assert.deepEqual(reply.about, [{ party_id: contact }]);
	assert.equal(
		(await cards(await propose(reply.activity_id, clientDeal))).length,
		1,
	);
});

test("an added lender stays on the conversation deal and a competing client needs review", async () => {
	const conversation = "Outlook-client-new-participant";
	await store(clientMail("client-participant-parent", conversation, true));
	const message = clientMail("client-participant-reply", conversation);
	message.email.recipients.push({
		address: "new-lender@example.test",
		kind: "to",
	});

	const filed = await store(message);
	assert.deepEqual(filed.link, {
		outcome: "linked",
		rule: "conversation",
		deal_id: clientDeal,
	});
	const competing = clientMail("client-competitor-reply", conversation);
	competing.email.recipients.push({
		address: "client@multi.example.test",
		kind: "to",
	});
	const reply = await store(competing);
	assert.deepEqual(reply.link, {
		outcome: "review",
		reason: "participants_expanded",
	});
	assert.deepEqual(
		reply.about,
		[singleClient, multiClient].sort().map((party_id) => ({ party_id })),
	);
	assert.equal(
		(await cards(await propose(reply.activity_id, clientDeal))).length,
		1,
	);
});

test("a partner dismissal still prevents a reply from inheriting the client's only deal", async () => {
	const conversation = "Outlook-client-dismissed-reply";
	const message = clientMail("client-dismissed-reply", conversation);
	const [saved, reply] = await save(partner, "activities", {
		...message,
		idempotency_key: randomUUID(),
	});
	assert.equal(saved, 201);
	assert.ok(typeof reply.activity_id === "string");
	const filing = await propose(reply.activity_id, clientDeal);
	const [status] = await save(partner, `proposals/${filing}/decision`, {
		idempotency_key: randomUUID(),
		decision: "dismiss",
		reason: "This belongs elsewhere.",
	});
	assert.equal(status, 200);
	await store(clientMail("client-dismissed-parent", conversation, true));

	const retried = await store({ ...message, idempotency_key: randomUUID() });
	assert.deepEqual(retried.link, {
		outcome: "review",
		reason: "remembered_decision",
	});
	assert.deepEqual(retried.about, [{ party_id: singleClient }]);
	assert.deepEqual(await cards(filing), []);
});

test("direct client addresses and current company contacts file without a property", async () => {
	const direct = randomUUID();
	const current = randomUUID();
	const former = randomUUID();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${direct}', 'person', 'Example Direct Contact'),
			('${current}', 'person', 'Example Current Contact'),
			('${former}', 'person', 'Example Former Contact');
		insert into party_email (party_id, address, label) values
			('${direct}', 'direct-client@example.test', 'work'),
			('${current}', 'current-client@example.test', 'work'),
			('${former}', 'former-client@example.test', 'work');
		insert into role (slug, label) values ('client_contact', 'Client Contact') on conflict do nothing;
		insert into deal_party (deal_id, party_id, role) values ('${clientDeal}', '${direct}', 'client_contact');
		insert into party_company (person_id, company_id, ended_on) values
			('${current}', '${singleClient}', null), ('${former}', '${singleClient}', '2026-10-01');
		commit;`);
	for (const [sender, party_id] of [
		["client@single.example.test", singleClient],
		["direct-client@example.test", direct],
		["current-client@example.test", current],
	] as const) {
		const message = clientMail(`client-only-${sender}`, `Only ${sender}`);
		message.email.sender = sender;
		const filed = await store(message);
		assert.deepEqual(filed.link, {
			outcome: "linked",
			rule: "client",
			deal_id: clientDeal,
		});
		assert.deepEqual(filed.about, [{ deal_id: clientDeal }, { party_id }]);
	}
	const message = clientMail("former-client-only", "Former client contact");
	message.email.sender = "former-client@example.test";
	assert.deepEqual((await store(message)).link, {
		outcome: "review",
		reason: "no_match",
	});
});

test("one current vendor contact files there while two vendor matches leave the filing question", async () => {
	const single = mail("single-vendor", "Vendor");
	single.email.sender = "vendor-contact@example.test";
	const known = await store(single);
	assert.deepEqual(
		known.about,
		[vendorContact, vendor].sort().map((party_id) => ({ party_id })),
	);
	const differentDeal = await propose(known.activity_id);
	assert.equal((await cards(differentDeal)).length, 1);

	const multiple = mail("two-vendors", "Vendors");
	multiple.email.sender = "ambiguous-contact@example.test";
	const ambiguous = await store(multiple);
	const filing = await propose(ambiguous.activity_id);
	assert.deepEqual(ambiguous.about, [{ party_id: ambiguousContact }]);
	assert.equal((await cards(filing)).length, 1);
});

test("another mailbox copy keeps the vendor filed before the sender moved", async () => {
	const message = mail("vendor-move", "Outlook-vendor-move");
	message.email.sender = "moving-contact@example.test";
	const first = await store(message);
	const about = [vendor, movingContact]
		.sort()
		.map((party_id) => ({ party_id }));
	assert.deepEqual(first.about, about);
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		update party_company set ended_on = '2026-11-04'
			where person_id = '${movingContact}' and company_id = '${vendor}';
		insert into party_company (person_id, company_id) values
			('${movingContact}', '${otherVendor}');
		commit;`);
	const copy = { ...message, idempotency_key: randomUUID() };
	const second = await store(copy, secondMailbox);
	assert.equal(second.activity_id, first.activity_id);
	assert.deepEqual(second.about, about);
	const parent = mail(
		"vendor-move-deal",
		"Outlook-vendor-move",
		[{ deal_id: deal }],
		true,
	);
	parent.email.sender = message.email.sender;
	await store(parent);
	const filed = await store({ ...message, idempotency_key: randomUUID() });
	assert.deepEqual(filed.link, {
		outcome: "linked",
		rule: "conversation",
		deal_id: deal,
	});
	assert.deepEqual(filed.about, about);
});

test("a backfill uses the earlier conversation deal when a later message links elsewhere", async () => {
	const conversation = "Outlook-backfill";
	await store(mail("oldest", conversation, [{ deal_id: deal }], true));
	await store({
		...mail("newest", conversation, [{ deal_id: otherDeal }]),
		happened_at: "2026-11-04T12:00:00Z",
	});
	const backfill = mail("backfill", conversation);
	backfill.email.sender = "vendor-contact@example.test";
	assert.deepEqual((await store(backfill)).about, [
		{ deal_id: deal },
		{ party_id: vendorContact },
	]);
});

test("a conflicting explicit deal on another mailbox copy keeps the original filing", async () => {
	const message = mail("duplicate-conflict", "Outlook-duplicate-conflict", [
		{ deal_id: deal },
	]);
	const first = await store(message);
	const copy = await store(
		{
			...message,
			idempotency_key: randomUUID(),
			about: [{ deal_id: otherDeal.toUpperCase() }],
		},
		secondMailbox,
	);
	assert.equal(copy.activity_id, first.activity_id);
	assert.deepEqual(copy.about, [{ deal_id: deal }, { party_id: contact }]);
});

for (const conflict of ["two thread deals", "a different existing deal"]) {
	test(`${conflict} leaves the filing question open`, async () => {
		const conversation = `Outlook-${conflict}`;
		await store(
			mail(
				`first-${conversation.replaceAll(" ", "-")}`,
				conversation,
				[{ deal_id: deal }],
				true,
			),
		);
		const ambiguous = conflict === "two thread deals";
		if (ambiguous)
			await store(
				mail(
					"second-thread-deal",
					conversation,
					[{ deal_id: otherDeal }],
					true,
				),
			);
		const current = await store(
			mail(
				ambiguous ? "ambiguous-thread" : "conflicting-thread",
				conversation,
				ambiguous ? [] : [{ deal_id: otherDeal }],
			),
		);
		assert.deepEqual(
			current.about,
			ambiguous
				? [{ party_id: contact }]
				: [{ deal_id: otherDeal }, { party_id: contact }],
		);
		const filing = await propose(current.activity_id);
		assert.equal((await cards(filing)).length, 1);
		if (!ambiguous) {
			const [status, legacy] = await save(
				capture,
				`activities/${current.activity_id}/about`,
				{ about: [{ deal_id: deal }], idempotency_key: randomUUID() },
			);
			assert.equal(status, 200);
			assert.deepEqual(legacy.about, current.about);
		}
	});
}

test("a partner's unlink prevents filing again and hides the same filing question", async () => {
	const conversation = "Outlook-unlinked";
	await store(mail("unlink-parent", conversation, [{ deal_id: deal }], true));
	const message = mail("unlink-reply", conversation, [{ deal_id: deal }]);
	const saved = await store(message);
	const filing = await propose(saved.activity_id);
	const otherFiling = await propose(saved.activity_id, otherDeal);
	await db.query(`begin; select set_config('engine.user_id', '${partnerA}', true);
		delete from activity_about where activity_id = '${saved.activity_id}' and deal_id = '${deal}';
		commit;`);
	const again = await store({
		...message,
		idempotency_key: randomUUID(),
		about: [],
	});
	assert.deepEqual(again.link, {
		outcome: "review",
		reason: "remembered_decision",
	});
	assert.deepEqual(again.about, [{ party_id: contact }]);
	const [status, legacy] = await save(
		capture,
		`activities/${saved.activity_id.toUpperCase()}/about`,
		{ about: [{ deal_id: deal.toUpperCase() }], idempotency_key: randomUUID() },
	);
	assert.equal(status, 200);
	assert.deepEqual(legacy.about, [{ party_id: contact }]);
	assert.partialDeepStrictEqual(await cards(filing, otherFiling), [
		{ proposal_id: otherFiling, suggestions: [{ id: otherFiling }] },
	]);
});

test("compound filing compares ended and parked deals with the same party and corroborator", async () => {
	const property = randomUUID();
	const open = randomUUID();
	const closed = randomUUID();
	await db
		.query(`begin; set local engine.job = 'old_system';
		select set_config('engine.user_id', '${partnerA}', true);
		insert into property (id, address) values ('${property}', '100 Example Way');
		insert into deal (id, name, owner_user_id, parking_reason) values
			('${open}', 'Example compound open', '${partnerA}', 'client_paused'),
			('${closed}', 'Example compound closed', '${partnerA}', null);
		insert into deal_party (deal_id, party_id, role) values
			('${open}', '${contact}', 'vendor'), ('${closed}', '${contact}', 'vendor');
		insert into deal_property (deal_id, property_id) values
			('${open}', '${property}'), ('${closed}', '${property}');
		insert into phase (slug, label) values ('closed', 'Closed') on conflict do nothing;
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${closed}', '2026-11-01', 'closed');
		insert into outside_id (source, value, deal_id) values ('test', 'EX-75', '${closed}');
		commit;`)
		.catch(async (error: unknown) => {
			await db.query("rollback");
			throw error;
		});
	const captureSubject = (name: string, subject: string) => {
		const message = mail(name, `Outlook-${name}`);
		return store({ ...message, email: { ...message.email, subject } });
	};
	const ambiguous = await captureSubject(
		"compound-ambiguous",
		"Re: 100  EXAMPLE way",
	);
	assert.deepEqual(ambiguous.link, {
		outcome: "review",
		reason: "several_deals",
	});
	assert.deepEqual(ambiguous.about, [{ party_id: contact }]);
	assert.equal(
		(await cards(await propose(ambiguous.activity_id, closed))).length,
		1,
	);
	const unique = await captureSubject("compound-unique", "Re: (EX-75)");
	assert.deepEqual(unique.link, {
		outcome: "linked",
		rule: "compound",
		deal_id: closed,
	});
	const unmatched = await captureSubject("compound-unmatched", "Re: EX-750");
	assert.deepEqual(unmatched.link, { outcome: "review", reason: "no_match" });
});

test("dismissing filing prevents an inherited link on a fresh delivery", async () => {
	const message = mail("dismissed-reply", "Outlook-dismissed");
	const saved = await store(message);
	const filing = await propose(saved.activity_id);
	assert.equal(
		(
			await save(partner, `proposals/${filing}/decision`, {
				idempotency_key: randomUUID(),
				decision: "dismiss",
				reason: "This belongs elsewhere.",
			})
		)[0],
		200,
	);
	await store(
		mail("dismissed-parent", "Outlook-dismissed", [{ deal_id: deal }], true),
	);
	const again = await store({ ...message, idempotency_key: randomUUID() });
	assert.deepEqual(again.link, {
		outcome: "review",
		reason: "remembered_decision",
	});
	assert.deepEqual(again.about, [{ party_id: contact }]);
	const [status, routed] = await save(
		capture,
		`activities/${saved.activity_id}/about`,
		{ about: [{ deal_id: deal }], idempotency_key: randomUUID() },
	);
	assert.equal(status, 200);
	assert.deepEqual(routed.about, again.about);
	assert.deepEqual(await cards(filing), []);
});

test("judgment proposes the deal and files verified vendor facts once across mailboxes", async () => {
	const thread = "Judged";
	await store(mail("judged-first", thread, [{ deal_id: deal }]));
	await store(mail("judged-second", thread, [{ deal_id: otherDeal }]));
	const message = mail("judged", thread);
	message.email.sender = "vendor-contact@example.test";
	const activity = await captureForJudgment(message);
	assert.equal(await captureForJudgment(message, secondMailbox), activity);
	const [, draft] = await save(capture, "reply-drafts", {
		idempotency_key: randomUUID(),
		activity_id: activity,
		evidence,
		body: "I’ll send it shortly.",
		subject: "Re: Floor plan",
	});
	assert.ok(typeof draft.draft_id === "string");
	const first = await claimFiling(partnerA, activity);
	const second = await claimFiling(partnerB, activity);
	assert.deepEqual(second.destinations, first.destinations);
	const facts = [
		fact("deal", deal, "Floor plan requested"),
		fact("vendor", vendor, "Vendor needs the floor plan"),
	];
	assert.equal(await first.answer(facts), 204);
	assert.equal(await first.answer(facts), 404);
	assert.equal(await second.answer(facts), 204);
	const { rows } = await db.query(
		`select summary, a.changed_by_job, a.changed_for_user_id, b.deal_id, b.party_id
		from activity a join activity_about b on b.activity_id = a.id
		where summary in ($1, $2) order by summary`,
		facts.map(({ text }) => text),
	);
	assert.deepEqual(rows, [
		{
			summary: "Vendor needs the floor plan",
			changed_by_job: "mail_capture",
			changed_for_user_id: partnerA,
			deal_id: null,
			party_id: vendor,
		},
	]);
	assert.equal(
		(
			await db.query(
				`select from save_receipt where verb = 'file-email-facts'
		and answer->>'source_activity_id' = $1 and jsonb_array_length(answer->'facts') = 1`,
				[activity],
			)
		).rowCount,
		1,
	);
	assert.deepEqual(
		(
			await db.query(
				"select kind, deal_id, status from proposal where activity_id = $1",
				[activity],
			)
		).rows,
		[{ kind: "file_to_deal", deal_id: deal, status: "pending" }],
	);
	assert.equal(
		(
			await db.query(
				"select from activity_about where activity_id = $1 and deal_id is not null",
				[activity],
			)
		).rowCount,
		0,
	);
	assert.equal(
		(await cards(draft.draft_id))[0]?.reply_draft_id,
		draft.draft_id,
	);
});

test("Undo keeps the settled proposal and blocks delivery, Studio and late judgment", async () => {
	const thread = "Undo while judging";
	await store(mail("undo-parent", thread, [{ deal_id: deal }], true));
	const reply = mail("judge-undo", thread);
	const activity = await captureForJudgment(reply);
	const claim = await claimFiling(partnerA, activity);
	const filing = await propose(activity);
	const {
		rows: [effect],
	} = await db.query(
		"select 'mail_link' as kind, change_id from doc_handled_mail where activity_id = $1",
		[activity],
	);
	const [status] = await save(partner, "doc/handled/undo", {
		idempotency_key: randomUUID(),
		effect,
	});
	assert.equal(status, 200);
	const copy = await store(reply);
	assert.deepEqual(copy.link, {
		outcome: "review",
		reason: "remembered_decision",
	});
	assert.deepEqual(copy.about, [{ party_id: contact }]);
	const [, studio] = await save(capture, `activities/${activity}/about`, {
		idempotency_key: randomUUID(),
		about: [{ deal_id: deal }],
	});
	assert.deepEqual(studio.about, [{ party_id: contact }]);
	assert.equal(
		await claim.answer([fact("deal", deal, "Floor plan requested")]),
		204,
	);
	assert.deepEqual(
		(
			await db.query("select id, status from proposal where activity_id = $1", [
				activity,
			])
		).rows,
		[{ id: filing, status: "superseded" }],
	);
	assert.equal(
		(
			await db.query(
				"select from activity_about where activity_id = $1 and deal_id = $2",
				[activity, deal],
			)
		).rowCount,
		0,
	);
});

for (const reason of ["unlink", "dismissal", "conflict", "unverified"]) {
	test(`judgment saves no facts after ${reason}`, async () => {
		const conflict = reason === "conflict";
		const unresolved = conflict || reason === "unverified";
		const thread = `Judgment ${reason}`;
		if (conflict) {
			await store(mail("judge-first", thread, [{ deal_id: deal }]));
			await store(mail("judge-conflicting", thread, [{ deal_id: otherDeal }]));
		}
		const activity = await captureForJudgment(
			mail(`judge-${reason}`, thread, conflict ? [] : [{ deal_id: deal }]),
		);
		const claim = await claimFiling(partnerA, activity);
		if (reason === "unlink")
			await db.query(`begin; select set_config('engine.user_id', '${partnerA}', true);
				delete from activity_about where activity_id = '${activity}' and deal_id = '${deal}'; commit`);
		if (reason === "dismissal") {
			// A request for the deal the email is already on is saved settled.
			const proposal = await propose(activity, otherDeal);
			const [status] = await save(partner, `proposals/${proposal}/decision`, {
				idempotency_key: randomUUID(),
				decision: "dismiss",
				reason: "It belongs elsewhere.",
			});
			assert.equal(status, 200);
		}
		const text = `Fact for ${reason}`;
		const facts = [
			fact("deal", reason === "unverified" ? otherDeal : deal, text),
		];
		if (conflict) facts.push(fact("deal", otherDeal, text));
		assert.equal(await claim.answer(facts), unresolved ? 422 : 204);
		assert.equal(
			await claim.finish({ kind: "failed" }),
			unresolved ? 204 : 404,
		);
		assert.equal(
			(await db.query("select from activity where summary = $1", [text]))
				.rowCount,
			0,
		);
		const { rows } = await db.query<{ id: string }>(
			"select id from proposal where activity_id = $1 and status = 'pending'",
			[activity],
		);
		const reviews = await cards(...rows.map(({ id }) => id));
		assert.equal(reviews.length, unresolved ? 1 : 0);
		if (unresolved)
			assert.equal(
				reviews[0]?.title,
				"Where to file Example Contact's email — Floor plan",
			);
	});
}

const fact = (kind: string, id: string, text: string) => ({
	destination: { kind, id },
	text,
	quote: evidence,
});

async function filingProposals(activity: string) {
	const { rows } = await db.query<{ id: string }>(
		"select id from proposal where activity_id = $1 and status = 'pending'",
		[activity],
	);
	return rows.map(({ id }) => id);
}

test("a new legacy correction can move an email after a partner filed it", async () => {
	const { activity_id } = await store(mail("correction", "Filing correction"));
	const filing = await propose(activity_id);
	const accept = (proposalId: string, destination: string) =>
		save(partner, `proposals/${proposalId}/decision`, {
			idempotency_key: randomUUID(),
			decision: "accept",
			deal_id: destination,
			reason: "Partner selected this deal.",
		});
	assert.equal((await accept(filing, deal))[0], 200);

	const [created, { proposal_id: correction }] = await save(
		capture,
		"proposals",
		{
			idempotency_key: randomUUID(),
			kind: "possible_new_deal",
			activity_id,
			evidence,
		},
	);
	assert.equal(created, 201);
	assert.ok(typeof correction === "string");
	const review = await cards(correction);
	const [corrected, outcome] = await accept(correction, otherDeal);
	assert.equal(corrected, 200, JSON.stringify(outcome));
	assert.equal(review.length, 1);
	assert.deepEqual(
		(
			await db.query(
				"select deal_id from activity_about where activity_id = $1 and deal_id is not null",
				[activity_id],
			)
		).rows,
		[{ deal_id: otherDeal }],
	);
});

for (const decision of ["dismiss", "accept"]) {
	test(`a partner's ${decision} settles filing for an already claimed second copy`, async () => {
		const message = mail(`shared-${decision}`, `Shared filing ${decision}`);
		message.email.sender = "ambiguous-contact@example.test";
		if (decision === "accept") {
			await store(
				mail(
					"shared-parent",
					message.email.conversation_id,
					[{ deal_id: deal }],
					true,
				),
			);
		}
		const activity = await captureForJudgment(message);
		assert.equal(await captureForJudgment(message, secondMailbox), activity);
		const pendingDeal = await propose(activity, otherDeal);
		const first = await claimFiling(partnerA, activity);
		const second = await claimFiling(partnerB, activity);
		assert.equal(await first.answer([]), 204);
		const proposal = (await filingProposals(activity)).find(
			(id) => id !== pendingDeal,
		);
		assert.ok(proposal);
		assert.equal(
			(
				await save(partner, `proposals/${proposal}/decision`, {
					idempotency_key: randomUUID(),
					decision,
					reason: "Reviewed by the mailbox partner.",
					...(decision === "accept" && { deal_id: deal }),
				})
			)[0],
			200,
		);
		const remaining = await mailboxCards({ user: "partner_b" }, pendingDeal);
		const [status, refusal] = await save(
			{ user: "partner_b" },
			`proposals/${pendingDeal}/decision`,
			{
				idempotency_key: randomUUID(),
				decision: "accept",
				reason: "File on the other deal.",
			},
		);
		const text = `Second copy after ${decision}`;
		assert.equal(await second.answer([fact("vendor", vendor, text)]), 204);
		assert.deepEqual(
			{ cards: remaining.length, status, error: refusal.error },
			{ cards: 0, status: 409, error: "already_decided" },
		);
		assert.deepEqual(
			(
				await db.query(
					"select status, decided_by_user_id from proposal where id = $1",
					[pendingDeal],
				)
			).rows,
			[{ status: "superseded", decided_by_user_id: partnerA }],
		);
		assert.equal(
			(await db.query("select from activity where summary = $1", [text]))
				.rowCount,
			0,
		);
		assert.equal(
			(
				await db.query(
					"select from activity_about where activity_id = $1 and party_id = $2",
					[activity, vendor],
				)
			).rowCount,
			0,
		);
		assert.deepEqual(await filingProposals(activity), []);
		assert.deepEqual(await mailboxCards({ user: "partner_b" }, proposal), []);
	});
}

test("an affiliation ending before the email was sent leaves filing for review", async () => {
	const message = mail("former-contact", "Former vendor");
	message.email.sender = "former-contact@example.test";
	const activity = await captureForJudgment(message);
	const claim = await claimFiling(partnerA, activity);
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		update party_company set ended_on = '2026-11-02'
		where person_id = '${formerContact}' and company_id = '${vendor}'; commit`);
	const text = "Fact for a former affiliation";
	assert.equal(await claim.answer([fact("vendor", vendor, text)]), 204);
	assert.equal(
		(await db.query("select from activity where summary = $1", [text]))
			.rowCount,
		0,
	);
	assert.partialDeepStrictEqual(
		await cards(...(await filingProposals(activity))),
		[
			{
				title: "Where to file Former Vendor Contact's email — Floor plan",
				primary_action: "Choose vendor",
			},
		],
	);
});

test("dismissing one deal suggestion keeps the same email's vendor question pending", async () => {
	const message = mail("dismiss-deal", "Independent vendor question");
	message.email.sender = "ambiguous-contact@example.test";
	const activity_id = await captureForJudgment(message);
	const filing = await propose(activity_id);
	assert.equal(
		await (await claimFiling(partnerA, activity_id)).answer([]),
		204,
	);
	const [status, result] = await save(partner, `proposals/${filing}/decision`, {
		idempotency_key: randomUUID(),
		decision: "dismiss",
		activity_id,
	});
	assert.equal(status, 200);
	assert.equal(result.status, "dismissed");
	const { rows } = await db.query(
		"select status from proposal where activity_id = $1 and filing_scope = 'vendor'",
		[activity_id],
	);
	assert.deepEqual(rows, [{ status: "pending" }]);
});

test("a vendor-only fallback offers and accepts a vendor choice", async () => {
	const message = mail("vendor-review", "Vendor filing review");
	message.email.sender = "ambiguous-contact@example.test";
	const activity = await captureForJudgment(message);
	assert.equal(await (await claimFiling(partnerA, activity)).answer([]), 204);
	const [proposal] = await filingProposals(activity);
	assert.ok(proposal);
	assert.partialDeepStrictEqual(await cards(proposal), [
		{
			title: "Where to file Second Vendor Contact's email — Floor plan",
			primary_action: "Choose vendor",
		},
	]);
	const [status, detail] = await save(
		partner,
		`proposals/${proposal}`,
		{},
		"GET",
	);
	assert.equal(status, 200);
	assert.deepEqual(detail.filing_choices, [
		{ kind: "vendor", label: "Choose vendor" },
	]);
	const selectedVendor = randomUUID();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values ('${selectedVendor}', 'company', 'Selected Vendor');
		insert into party_role (party_id, role) values ('${selectedVendor}', 'vendor');
		commit`);
	const decide = (target: object) =>
		save(partner, `proposals/${proposal}/decision`, {
			idempotency_key: randomUUID(),
			decision: "accept",
			...target,
		});
	assert.equal(
		(await decide({ deal_id: deal, reason: "Review the target." }))[0],
		422,
	);
	assert.equal((await decide({ vendor_id: selectedVendor }))[0], 200);
	assert.equal(
		(
			await db.query(
				"select from activity_about where activity_id = $1 and party_id = $2",
				[activity, selectedVendor],
			)
		).rowCount,
		1,
	);
	assert.deepEqual(await cards(proposal), []);
	const survivor = randomUUID();
	await db.query("begin");
	try {
		await db.query(`select set_config('engine.user_id', '${partnerA}', true);
			insert into party (id, kind, name) values ('${survivor}', 'company', 'Surviving Vendor');
			select merge_party('${selectedVendor}', '${survivor}');`);
		const { rows } = await db.query(
			`select p.filed_vendor_id from proposal p join activity_about a
				on a.activity_id = p.activity_id and a.party_id = p.filed_vendor_id
				where p.id = $1 and p.status = 'accepted' and p.decided_by_user_id = $2`,
			[proposal, partnerA],
		);
		assert.deepEqual(rows, [{ filed_vendor_id: survivor }]);
	} finally {
		await db.query("rollback");
	}
});

test("Home offers only the remaining vendor choice when the thread answered the deal", async () => {
	const thread = "Mixed filing review";
	await store(mail("mixed-parent", thread, [{ deal_id: deal }], true));
	const message = mail("mixed-review", thread);
	message.email.sender = "vendor-contact@example.test";
	const activity = await captureForJudgment(message);
	assert.equal(await (await claimFiling(partnerA, activity)).answer([]), 204);
	assert.partialDeepStrictEqual(
		await cards(...(await filingProposals(activity))),
		[
			{
				title: "Where to file Example Vendor Contact's email — Floor plan",
				primary_action: "Choose vendor",
				filing_choices: [{ kind: "vendor", label: "Choose vendor" }],
			},
		],
	);
});

test("judgment can file to a vendor the sender worked for on the sent date", async () => {
	const sender = randomUUID();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values ('${sender}', 'person', 'Previous Contact');
		insert into party_email (party_id, address, label) values ('${sender}', 'previous@example.test', 'work');
		insert into party_company (person_id, company_id, started_on, ended_on)
			values ('${sender}', '${vendor}', '2026-11-01', '2026-11-03');
		commit`);
	const message = mail("historic-vendor", "Historical vendor");
	message.email.sender = "previous@example.test";
	const activity = await captureForJudgment(message);
	const text = "Fact for the vendor on the sent date";
	assert.equal(
		await (await claimFiling(partnerA, activity)).answer([
			fact("vendor", vendor, text),
		]),
		204,
	);
	assert.equal(
		(await db.query("select from activity where summary = $1", [text]))
			.rowCount,
		1,
	);
});

test("handled vendor facts undo together and keep the intake association and receipt", async () => {
	for (const [intakeLink, edited] of [
		[true, false],
		[false, false],
		[true, true],
	]) {
		const message = mail(
			`fact-undo-${intakeLink}-${edited}`,
			"Example vendor facts",
			[{ party_id: vendor }],
		);
		message.email.sender = "vendor-contact@example.test";
		const activity = await captureForJudgment(message);
		assert.equal(await captureForJudgment(message, secondMailbox), activity);
		if (!intakeLink)
			await db.query(`begin; set local engine.job = 'mail_capture';
				delete from activity_about where activity_id = '${activity}' and party_id = '${vendor}'; commit`);
		const facts = [
			fact("vendor", vendor, "Send the floor plan"),
			fact("vendor", vendor, "Include the suite dimensions"),
		];
		assert.equal(
			await (await claimFiling(partnerA, activity)).answer(facts),
			204,
		);
		const {
			rows: [receipt],
		} = await db.query<{ notes: string[] }>(
			`select array(select f->>'activity_id' from jsonb_array_elements(answer->'facts') f) as notes
			 from save_receipt where verb = 'file-email-facts' and answer->>'source_activity_id' = $1`,
			[activity],
		);
		assert.equal(receipt?.notes.length, 2);
		const vendorLink = () =>
			db.query(
				"select from activity_about where activity_id = $1 and party_id = $2",
				[activity, vendor],
			);
		assert.equal((await vendorLink()).rowCount, 1);
		const effect = { kind: "vendor_facts", source_activity_id: activity };
		const lookup = async (caller = partner, day = "") => {
			const [status, feed] = await save(
				caller,
				`doc/handled?view=updates${day}`,
				{},
				"GET",
			);
			assert.equal(status, 200);
			assert.ok(Array.isArray(feed.items));
			return feed.items.filter(
				(item) =>
					isArguments(item) &&
					isArguments(item.effect) &&
					item.effect.source_activity_id === activity,
			);
		};
		const undo = (caller = partner) =>
			save(caller, "doc/handled/undo", {
				idempotency_key: randomUUID(),
				effect,
			});
		assert.equal((await lookup()).length, 1);
		assert.deepEqual(await lookup(partner, "&day=2001-01-01"), []);
		const [, legacy] = await save(partner, "doc/handled", {}, "GET");
		assert.ok(Array.isArray(legacy.items));
		assert.ok(
			legacy.items.every(
				(item) =>
					isArguments(item) &&
					isArguments(item.effect) &&
					item.effect.kind === "mail_link",
			),
		);
		assert.deepEqual(await lookup({ user: "partner_b" }), []);
		assert.equal((await undo({ user: "partner_b" }))[0], 404);
		if (edited) {
			await db.query(`begin; set local engine.user_id = '${partnerB}';
				update activity set summary = 'Corrected dimensions' where id = '${receipt.notes[1]}'; commit`);
		}
		assert.equal((await undo())[0], edited ? 409 : 200);
		assert.partialDeepStrictEqual(await lookup(), [
			{ effect, state: edited ? "changed" : "undone" },
		]);
		assert.equal(
			(
				await db.query("select from activity where id = any($1::uuid[])", [
					receipt.notes,
				])
			).rowCount,
			edited ? 2 : 0,
		);
		assert.equal((await vendorLink()).rowCount, intakeLink ? 1 : 0);
		assert.equal(
			(
				await db.query(
					"select from save_receipt where verb = 'file-email-facts' and answer->>'source_activity_id' = $1",
					[activity],
				)
			).rowCount,
			1,
		);
	}
});

test("a completed judgment's vendor destination follows a vendor merge", async () => {
	const message = mail("merge-judgment", "Merge filing vendor");
	message.email.sender = "vendor-contact@example.test";
	const activity = await captureForJudgment(message);
	const claim = await claimFiling(partnerA, activity);
	assert.deepEqual(claim.destinations, [{ kind: "vendor", id: vendor }]);
	assert.equal(
		await claim.answer([
			fact("vendor", vendor, "Send the merged vendor a plan"),
		]),
		204,
	);
	await db.query("begin");
	try {
		await db.query(`select set_config('engine.user_id', '${partnerA}', true);
			select merge_party('${vendor}', '${otherVendor}');
			set constraints all immediate;`);
		const { rows } = await db.query(
			`select j.state, d.vendor_id from doc_judgment_job j
			join doc_judgment_destination d on d.job_id = j.id
			where j.activity_id = $1`,
			[activity],
		);
		assert.deepEqual(rows, [{ state: "answered", vendor_id: otherVendor }]);
	} finally {
		await db.query("rollback");
	}
});

async function captureForJudgment(
	message: ReturnType<typeof mail>,
	caller = capture,
) {
	const response = await request(
		caller,
		"activities",
		{
			method: "POST",
			body: JSON.stringify({ ...message, idempotency_key: randomUUID() }),
		},
		{ EMAIL_FILING_JUDGMENT: "true" },
	);
	assert.equal(response.status, 201);
	const body: unknown = await response.json();
	assert.ok(isArguments(body) && typeof body.activity_id === "string");
	return body.activity_id;
}

test("a captured broker email with an ambiguous thread queues its filing choices", async () => {
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into party_email (party_id, address, label) values
			('${partnerA}', 'partner@broker-office.example.test', 'work');
		commit;`);
	const thread = "Broker filing choices";
	await store(mail("broker-choice-first", thread, [{ deal_id: deal }], true));
	await store(
		mail("broker-choice-second", thread, [{ deal_id: otherDeal }], true),
	);
	const message = mail("broker-choice-reply", thread);
	message.email.sender = "broker-alias@broker-office.example.test";
	const activity = await captureForJudgment(message);
	const { rows } = await db.query(
		`select d.deal_id from doc_judgment_job j join doc_judgment_destination d on d.job_id = j.id
		where j.activity_id = $1 and j.kind = 'email_filing' order by d.deal_id`,
		[activity],
	);
	assert.deepEqual(
		rows,
		[deal, otherDeal].sort().map((deal_id) => ({ deal_id })),
	);
});

async function claimFiling(owner: string, activity: string) {
	await db.query(
		"update doc_judgment_job set state = 'failed' where kind = 'email_summary' and state = 'queued'",
	);
	const work = await docLinkOwnerTransaction(writerUrl, owner, (tx) =>
		claimDocWork(tx, owner, "mac_with_judgment"),
	);
	assert.ok(work?.kind === "email_filing", "expected a queued filing claim");
	assert.equal(work.activity_id, activity);
	const finish = (outcome: object) =>
		docLinkOwnerTransaction(writerUrl, owner, (tx) =>
			finishDocJudgment(tx, owner, work.claim_id, outcome),
		);
	return {
		destinations: work.destinations,
		finish,
		answer: (facts: object[]) =>
			finish({ kind: "answered", result: { facts } }),
	};
}

test("unfiled mail sent by either partner shows its filing question to the assigned partner", async () => {
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into party_email (party_id, address, label) values
			('${partnerA}', 'first-partner@example.test', 'work'), ('${partnerB}', 'second-partner@example.test', 'work');
		commit;`);
	const senders = [
		"first-partner@example.test",
		"second-partner@example.test",
		"contact@example.test",
	];
	const shown = [];
	for (const [index, sender] of senders.entries()) {
		const thread = `Sent mail ${index}`;
		await store(mail(`sent-${index}-first`, thread, [{ deal_id: deal }], true));
		await store(
			mail(`sent-${index}-second`, thread, [{ deal_id: otherDeal }], true),
		);
		const message = mail(`sent-${index}`, thread);
		message.email.sender = sender;
		message.email.recipients = [
			{ address: "vendor-contact@example.test", kind: "to" },
		];
		const activity = await captureForJudgment(message);
		assert.equal(await captureForJudgment(message, secondMailbox), activity);
		const { rows } = await db.query<{ owner_user_id: string }>(
			"select owner_user_id from doc_judgment_job where kind = 'email_filing' and activity_id = $1 order by owner_user_id",
			[activity],
		);
		assert.deepEqual(
			rows.map((row) => row.owner_user_id),
			[partnerA, partnerB].sort(),
		);
		const filing = await propose(activity);
		shown.push([
			(await cards(filing)).length,
			(await mailboxCards({ user: "partner_b" }, filing)).length,
		]);
	}
	assert.deepEqual(shown, [
		[1, 0],
		[1, 0],
		[1, 0],
	]);
});

test("a failed capture rolls back the link and its effect", async () => {
	const message = clientMail("rollback", "Rollback");
	let activity = "";
	await assert.rejects(
		nextTransaction(writerUrl, "save", async (tx) => {
			await stampNextSave(tx, capture);
			const result = await recordEmail(
				tx,
				{
					kind: "email",
					summary: null,
					from_party_id: null,
					reached: null,
					happened_at: message.happened_at,
				},
				[],
				{ ...message.email, sender_name: null },
				true,
			);
			activity = result.activity_id;
			await sql`set local engine.job = ''`.execute(tx);
			const effect = await tx
				.selectFrom("doc_handled_mail")
				.select("reason")
				.where("activity_id", "=", activity)
				.executeTakeFirstOrThrow();
			assert.equal(effect.reason, "client");
			throw new Error("abort capture");
		}),
		/abort capture/,
	);
	const { rows } = await db.query(
		`select from doc_handled_mail where activity_id = $1
		union all select from activity_about where activity_id = $1`,
		[activity],
	);
	assert.deepEqual(rows, []);
});

test("Undo can leave a captured email with just its mailbox", async () => {
	const thread = "Only record";
	const parent = mail("only-parent", thread, [{ deal_id: deal }], true);
	parent.email.sender = "unknown@example.test";
	await store(parent);
	const reply = mail("only-child", thread);
	reply.email.sender = parent.email.sender;
	const { activity_id, about } = await store(reply);
	assert.deepEqual(about, [{ deal_id: deal }]);
	const {
		rows: [effect],
	} = await db.query(
		"select 'mail_link' as kind, change_id from doc_handled_mail where activity_id = $1",
		[activity_id],
	);
	const [status] = await save(partner, "doc/handled/undo", {
		idempotency_key: randomUUID(),
		effect,
	});
	assert.equal(status, 200);
	const { rows } = await db.query(
		`select e.subject from email e join email_mailbox m using(activity_id)
		where e.activity_id = $1 and m.user_id = $2 and not exists (select from activity_about where activity_id = e.activity_id)`,
		[activity_id, partnerA],
	);
	assert.deepEqual(rows, [{ subject: reply.email.subject }]);
});

test("a Sent observation does not earn an automatic filing", async () => {
	const message = clientMail("sent-observation", "Sent observation");
	const email = {
		...message.email,
		sent_capture: {
			sent_item_id: "sent-example",
			binding_id: null,
			sent_at: null,
		},
	};
	const { activity_id, about } = await store({ ...message, email });
	assert.deepEqual(about, [
		{ deal_id: clientDeal },
		{ party_id: singleClient },
	]);
	assert.equal(
		(
			await db.query("select from doc_handled_mail where activity_id=$1", [
				activity_id,
			])
		).rowCount,
		0,
	);
});

for (const route of [
	"judgment",
	"studio",
	"history",
	"new site",
	"ask after claim",
	"changed",
]) {
	test(`late thread evidence via ${route} keeps the exact source and independent reply`, async () => {
		const thread = `Late ${route}`;
		const message = mail(thread.replaceAll(" ", "-"), thread);
		const authored =
			route === "new site"
				? "Please check 100 Example Road."
				: "Please review.";
		const email = {
			...message.email,
			body: authored + "\n" + evidence,
			authored,
			history: evidence,
		};
		const { activity_id } = await store({ ...message, email });
		const pending = await propose(activity_id);
		const [, draft] = await save(capture, "reply-drafts", {
			idempotency_key: randomUUID(),
			activity_id,
			evidence,
			body: "I’ll check.",
			subject: "Re: Floor plan",
		});
		assert.ok(typeof draft.draft_id === "string");
		await store(
			mail(
				"parent-" + message.email.message_id.split("@")[0],
				thread,
				[{ deal_id: deal }],
				true,
			),
		);
		if (route === "studio") {
			await save(capture, "proposals", {
				idempotency_key: randomUUID(),
				kind: "file_to_deal",
				activity_id,
				deal_id: deal,
				evidence,
			});
		} else {
			await db.query(`begin; set local engine.job='mail_capture'; set local engine.user_id='${partnerA}';
 update doc_judgment_job set state='failed' where state='queued' and owner_user_id='${partnerA}';
 select queue_email_filing('${activity_id}'); commit`);
			const claim = await claimFiling(partnerA, activity_id);
			if (route === "changed")
				await db.query(
					`begin; set local engine.job='old_system'; update email set subject='Revised' where activity_id='${activity_id}'; commit`,
				);
			if (route === "ask after claim")
				await db.query(
					`insert into doc_action_preference(owner_user_id,action_kind,choice) values ('${partnerA}','filing','always_ask')`,
				);
			try {
				assert.equal(
					await claim.answer([
						{
							...fact("deal", deal, "Check the plan"),
							quote: route === "history" ? evidence : message.email.subject,
						},
					]),
					route === "changed" ? 404 : 204,
				);
			} finally {
				if (route === "ask after claim")
					await db.query(
						`delete from doc_action_preference where owner_user_id='${partnerA}'`,
					);
			}
		}
		const filed = route === "judgment" || route === "studio";
		const { rows } = await db.query(
			`select a.deal_id, h.reason from activity_about a left join doc_handled_mail h using(activity_id) where a.activity_id=$1 and a.deal_id is not null`,
			[activity_id],
		);
		assert.deepEqual(rows, filed ? [{ deal_id: deal, reason: route }] : []);
		const [reply] = await cards(draft.draft_id);
		assert.equal(reply?.reply_draft_id, draft.draft_id);
		assert.equal(
			(await filingProposals(activity_id)).includes(pending),
			!filed,
		);
		if (filed)
			assert.equal(
				(
					await save(partner, `proposals/${pending}/decision`, {
						idempotency_key: randomUUID(),
						decision: "accept",
						activity_id,
						deal_id: otherDeal,
						reason: "Move it.",
					})
				)[0],
				409,
			);
	});
}

test("the morning keeps a reply and the new site while two filings enter the feed", async () => {
	const thread = "Morning plans";
	const first = await store(clientMail("morning-first", thread, true));
	const second = await store(clientMail("morning-second", thread));
	const third = clientMail("morning-third", thread);
	third.email.body = "Compare 321 Example Road and 62 Sample Lane.";
	const review = await store(third);
	const [status, draft] = await save(capture, "reply-drafts", {
		idempotency_key: randomUUID(),
		activity_id: first.activity_id,
		evidence: "Confirmed, see you then.",
		body: "I’ll bring the plans.",
		subject: "Re: Floor plan",
	});
	assert.equal(status, 201);
	assert.ok(typeof draft.draft_id === "string");
	const [reply] = await cards(draft.draft_id);
	assert.ok(reply && Array.isArray(reply.filing_members));
	assert.deepEqual(
		reply.filing_members.filter(isArguments).map((row) => row.activity_id),
		[review.activity_id],
	);
	assert.deepEqual(
		await handledSources([
			first.activity_id,
			second.activity_id,
			review.activity_id,
		]),
		new Set([first.activity_id, second.activity_id]),
	);
});

async function handledSources(ids: string[]) {
	const [status, feed] = await save(partner, "doc/handled", {}, "GET");
	assert.equal(status, 200);
	assert.ok(Array.isArray(feed.items));
	return new Set(
		feed.items
			.filter(isArguments)
			.flatMap(({ source }) =>
				isArguments(source) &&
				typeof source.activity_id === "string" &&
				ids.includes(source.activity_id)
					? [source.activity_id]
					: [],
			),
	);
}

for (const conflict of [false, true])
	test(`49 messages leave ${conflict ? 8 : 7} decisions without losing a source`, async () => {
		const ids: string[] = [];
		for (let i = 0; i < 49; i++) {
			const name = `day-${conflict}-${i}`;
			const message = i < 42 ? clientMail(name, name) : mail(name, name);
			if (conflict && i === 41)
				message.email.body = "Please also check 500 Example Road.";
			const { activity_id } = await store(message);
			ids.push(activity_id);
			if (i >= 42) await propose(activity_id);
		}
		const handled = await handledSources(ids);
		const response = await request(
			partner,
			"home/inbox",
			{ method: "GET" },
			{},
		);
		const payload: unknown = await response.json();
		assert.ok(isArguments(payload) && Array.isArray(payload.items));
		const pending = payload.items
			.filter(isArguments)
			.flatMap(({ filing_members }) =>
				Array.isArray(filing_members)
					? filing_members
							.filter(isArguments)
							.filter(
								(m) =>
									typeof m.activity_id === "string" &&
									ids.includes(m.activity_id),
							)
					: [],
			);
		assert.equal(handled.size, conflict ? 41 : 42);
		assert.equal(
			new Set(pending.map((m) => m.proposal_id)).size,
			conflict ? 8 : 7,
		);
		assert.deepEqual(
			new Set([...handled, ...pending.map((m) => m.activity_id)]),
			new Set(ids),
		);
	});

test("represented people, practice senders and a site alone select one active deal", async (t) => {
	const deal = randomUUID();
	const person = randomUUID(),
		practice = randomUUID(),
		property = randomUUID();
	await db.query(`begin; set local engine.job='old_system';
		insert into party(id,kind,name,how_found) values ('${person}','person','Dr. Mira J. Van Fable, D.D.S., MD','referral'),
			('${practice}','company','Fable Practice','referral');
		insert into party_role(party_id,role) values ('${person}','client');
		insert into deal(id,name,owner_user_id) values ('${deal}','Amberwing Suite','${partnerA}');
		insert into deal_party(deal_id,party_id,role) values ('${deal}','${person}','client');
		insert into party_company(person_id,company_id) values ('${person}','${practice}');
		insert into party_email(party_id,address,label) values ('${practice}','desk@fable.example.test','work'),
			('${person}','home@private.example.test','personal'), ('${person}','home@personal.example.test','personal');
		insert into property(id,address,name) values ('${property}','742 North Fable Road','Meadowlark Medical Plaza');
		insert into deal_property(deal_id,property_id) values ('${deal}','${property}');
		commit`);
	const send = (subject: string, sender = "staff@internal.example.test") => {
		const message = mail(randomUUID(), randomUUID());
		return save(capture, "activities", {
			...message,
			email: { ...message.email, subject, sender },
		});
	};
	for (const [subject, sender] of [
		["Executed lease Mira J. Van Fable"],
		["Van Fable meeting"],
		["Meadowlark"],
		["Floor plan 742 N. Fable Rd"],
		["Update", "billing@fable.example.test"],
		["Update", "home@personal.example.test"],
	] as const) {
		const [status, result] = await send(subject, sender);
		assert.equal(status, 201, JSON.stringify(result));
		assert.partialDeepStrictEqual(result.about, [{ deal_id: deal }]);
	}
	for (const sender of [
		"billing@sub.fable.example.test",
		"office@private.example.test",
		"other@personal.example.test",
		"new@fakefable.example.test",
	])
		assert.equal((await send("Update", sender))[0], 422, sender);
	for (const subject of [
		"Meadowlark and Example Client Deal",
		"Meadowlark and new site 17 Novel Ave",
	]) {
		const [status, result] = await send(subject);
		assert.equal(status, 201);
		assert.deepEqual(result.about, []);
	}
	for (const signature of [
		"Alex Example\nMeadowlark Property Center\nexample@broker.test",
		"Alex Example\nMeadowlark Center.\nexample@broker.test",
		"Alex Example\nMeadowlark Leasing\nexample@broker.test",
		"Jane Doe\nMeadowlark Center.\nManaging Director\njane@example.com",
	]) {
		await t.test(
			`capture ignores unsigned signature ${signature.replaceAll("\n", " / ")}`,
			async () => {
				const message = mail(randomUUID(), randomUUID());
				message.email.subject = "Update";
				message.email.body = `See you then.\n\n${signature}`;
				const result = await store(message);
				assert.deepEqual(result.about, [{ party_id: contact }]);
				assert.deepEqual(result.link, {
					outcome: "review",
					reason: "no_match",
				});
			},
		);
	}
});

test("capture leaves competing streets and distinct directions unfiled", async (t) => {
	const site = randomUUID();
	await db.query(`begin; set local engine.job='old_system';
		insert into property(id,address) values ('${site}','742 Fable Road North');
		insert into deal_property(deal_id,property_id) values ('${clientDeal}','${site}'); commit`);
	for (const [subject, body] of [
		[
			"Example Client Deal",
			"New site:\n\n19 Fable Ave\ncoordinator@calendar.example.test",
		],
		[
			"Example Client Deal",
			"19 Fable Ave\nPlease confirm\ncoordinator@calendar.example.test",
		],
		[
			"Example Client Deal",
			"Hi Alex,\n\n19 Fable Ave\nPlease confirm.\ncoordinator@calendar.example.test",
		],
		[
			"Example Client Deal",
			"Hi Alex,\n\n19 Fable Ave\nPlease confirm.\nAlex Morgan\ncoordinator@calendar.example.test",
		],
		["Floor plan 742 Fable Road N.W.", "Please confirm"],
	] as const) {
		await t.test(`${subject} / ${body.replaceAll("\n", " ")}`, async () => {
			const message = mail(randomUUID(), randomUUID());
			message.email.subject = subject;
			message.email.body = body;
			const result = await store(message);
			assert.deepEqual(result.about, [{ party_id: contact }]);
			assert.deepEqual(result.link, {
				outcome: "review",
				reason: "several_deals",
			});
		});
	}
});

test("empty deal judgment uses fresh evidence and leaves the vendor choice", async () => {
	const message = mail(randomUUID(), randomUUID());
	message.email.subject = "Lease at Moonlark Annex";
	const { activity_id } = await store(message);
	await db.query(
		`begin; set local engine.job='old_system'; update deal set name='Moonlark Annex' where id='${deal}'; commit`,
	);
	await nextTransaction(writerUrl, "save", async (tx) => {
		await stampNextSave(tx, partner);
		await saveFilingJudgment(
			tx,
			{
				...message.email,
				id: randomUUID(),
				activity_id,
				authored: null,
				history: null,
				destinations: [
					{ kind: "deal", id: deal },
					{ kind: "vendor", id: vendor },
				],
			},
			[],
		);
	});
	assert.deepEqual(
		(
			await db.query(
				"select reason from doc_handled_mail where activity_id=$1",
				[activity_id],
			)
		).rows,
		[{ reason: "judgment" }],
	);
	assert.deepEqual(
		(
			await db.query("select filing_scope from proposal where activity_id=$1", [
				activity_id,
			])
		).rows,
		[{ filing_scope: "vendor" }],
	);
});

test("Studio and proposals use the stored envelope when active evidence changes", async () => {
	const target = randomUUID(),
		site = randomUUID(),
		counterparty = randomUUID();
	await db.query(`begin; set local engine.job='old_system';
		insert into party (id,kind,name) values ('${counterparty}','person','Example Broker');
		insert into party_email(party_id,address,label) values ('${counterparty}','listing@broker.test','work');
		insert into deal(id,name,owner_user_id) values ('${target}','Frostwing Renewal','${partnerA}');
		insert into deal_party(deal_id,party_id,role) values ('${target}','${counterparty}','vendor'), ('${otherDeal}','${counterparty}','vendor');
		commit`);
	const captureFloor = async () => {
		const message = mail(randomUUID(), randomUUID());
		message.email.subject = "Floor plan 728 West Flutter Lane";
		message.email.sender = "listing@broker.test";
		message.email.body = evidence + "\nLocation: 172 Unrelated Way";
		return (await store(message)).activity_id;
	};
	const direct = await captureFloor(),
		proposed = await captureFloor(),
		wrong = await captureFloor();
	await db.query(`begin; set local engine.job='old_system';
		insert into property(id,address) values ('${site}','728 W Flutter Ln');
		insert into deal_property(deal_id,property_id) values ('${target}','${site}'); commit`);
	const file = (source: string, deal_id: string) =>
		save(capture, `activities/${source}/about`, {
			idempotency_key: randomUUID(),
			about: [{ deal_id }],
		});
	assert.equal((await file(direct, target))[0], 200);
	await propose(proposed, target);
	assert.equal((await file(wrong, otherDeal))[0], 200);
	const { rows } = await db.query(
		"select activity_id,deal_id from activity_about where activity_id=any($1::uuid[]) and deal_id is not null order by activity_id",
		[[direct, proposed, wrong]],
	);
	assert.deepEqual(
		rows,
		[direct, proposed]
			.sort()
			.map((activity_id) => ({ activity_id, deal_id: target })),
	);
	assert.equal((await filingProposals(wrong)).length, 1);
});

test("a locked Always ask overrides a partner's current rules on a unique target", async () => {
	const message = mail(randomUUID(), randomUUID());
	message.email.subject = "Executed lease for Example Client Deal";
	await db.query(
		"update doc_action_policy set locked_choice='always_ask' where action_kind='filing'",
	);
	try {
		const result = await store(message);
		assert.deepEqual(result.link, { outcome: "review", reason: "always_ask" });
		assert.deepEqual(result.about, [{ party_id: contact }]);
		assert.equal((await filingProposals(result.activity_id)).length, 1);
	} finally {
		await db.query(
			"update doc_action_policy set locked_choice=null where action_kind='filing'",
		);
	}
});

test("a shared practice domain keeps Studio direct and proposed filings pending", async () => {
	await db.query(`begin; set local engine.job='old_system';
		insert into party_email(party_id,address,label) values
			('${singleClient}','first@shared.example.test','work'),
			('${multiClient}','second@shared.example.test','work'); commit`);
	const receive = async () => {
		const message = mail(randomUUID(), randomUUID());
		message.email.sender = "staff@shared.example.test";
		message.email.recipients.push({
			address: "contact@example.test",
			kind: "to",
		});
		return (await store(message)).activity_id;
	};
	const direct = await receive(),
		proposed = await receive();
	const [status] = await save(capture, `activities/${direct}/about`, {
		idempotency_key: randomUUID(),
		about: [{ deal_id: clientDeal }],
	});
	assert.equal(status, 200);
	await propose(proposed, clientDeal);
	const { rows } = await db.query(
		"select deal_id from activity_about where activity_id=any($1::uuid[]) and deal_id is not null",
		[[direct, proposed]],
	);
	assert.deepEqual(rows, []);
	for (const activity of [direct, proposed])
		assert.equal((await filingProposals(activity)).length, 1);
});

test("the first committed self-note envelope owns filing even when Sent has an outside Cc", async () => {
	const address = "field-notes@partner.example.test";
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party_email(party_id,address,label) values ('${partnerA}','${address}','work'); commit`);
	for (const inboxFirst of [true, false]) {
		const message = mail(randomUUID(), randomUUID());
		const transcript = "Call the designer tomorrow.\nThe side entrance works.";
		const inbox = {
			...message,
			email: {
				...message.email,
				sender: address,
				recipients: [{ address, kind: "to" as const }],
				subject: "Field notes",
				body: transcript,
				authored: transcript,
				history: "",
			},
		};
		const sent = {
			...inbox,
			idempotency_key: randomUUID(),
			email: {
				...inbox.email,
				recipients: [
					...inbox.email.recipients,
					{ address: "contact@example.test", kind: "cc" },
				],
				body: "Sent copy",
				authored: "Sent copy",
				subject: "Changed subject",
				conversation_id: randomUUID(),
				sent_capture: {
					sent_item_id: randomUUID(),
					binding_id: null,
					sent_at: null,
				},
			},
		};
		const [first, second] = inboxFirst ? [inbox, sent] : [sent, inbox];
		const [status, receipt] = await save(capture, "activities", first);
		assert.equal(status, 201, JSON.stringify(receipt));
		assert.deepEqual(await save(capture, "activities", first), [
			201,
			{ ...receipt, replayed: true },
		]);
		const [laterStatus, later] = await save(capture, "activities", second);
		assert.equal(laterStatus, 201);
		assert.equal(later.activity_id, receipt.activity_id);
		const {
			rows: [stored],
		} = await db.query(
			`
			select e.sender, e.subject, e.body, e.authored, e.conversation_id,
				array(select kind from email_recipient where activity_id=e.activity_id order by position) recipients,
				array(select filing_scope from proposal where activity_id=e.activity_id) scopes,
				array(select kind from doc_judgment_job where activity_id=e.activity_id order by kind) jobs
			from email e where activity_id=$1`,
			[receipt.activity_id],
		);
		assert.deepEqual(stored, {
			sender: address,
			subject: first.email.subject,
			body: first.email.body,
			authored: first.email.authored,
			conversation_id: first.email.conversation_id,
			recipients: inboxFirst ? ["to"] : ["to", "cc"],
			scopes: inboxFirst ? ["both"] : [],
			jobs: ["email_summary"],
		});
		if (inboxFirst) {
			const [question] = await filingProposals(String(receipt.activity_id));
			assert.ok(question);
			assert.equal((await cards(question)).length, 1);
			assert.deepEqual(await mailboxCards({ user: "partner_b" }, question), []);
			const [draftStatus] = await save(capture, "reply-drafts", {
				idempotency_key: randomUUID(),
				activity_id: receipt.activity_id,
				evidence: transcript,
				subject: "Re: Field notes",
				body: "An invented reply.",
			});
			assert.equal(draftStatus, 422);
		}
	}
});

test("field notes need their own unambiguous active deal evidence and respect Always ask", async () => {
	const address = "reminders@broker.example.test";
	const active = randomUUID(),
		closed = randomUUID(),
		parked = randomUUID(),
		property = randomUUID(),
		client = randomUUID();
	await db
		.query(`begin; set local engine.job='old_system'; set local engine.user_id='${partnerA}';
		insert into party_email(party_id,address,label) values ('${partnerA}','${address}','work');
		insert into party(id,kind,name,how_found) values ('${client}','company','Silverleaf Dental','referral');
		insert into party_role(party_id,role) values ('${client}','client');
		insert into deal(id,name,owner_user_id,parking_reason) values
			('${active}','Glasswing Plaza Tour','${partnerA}',null),
			('${parked}','Brindle Project','${partnerA}','client_paused'),
			('${closed}','Seabrook Project','${partnerA}',null);
		insert into deal_party(deal_id,party_id,role) values ('${active}','${client}','client');
		insert into property(id,address,name) values ('${property}','742 North Example Road','Sundew Medical Plaza');
		insert into deal_property(deal_id,property_id) values ('${active}','${property}');
		insert into phase(slug,label) values ('dead','Dead') on conflict do nothing;
		insert into deal_phase_change(deal_id,happened_at,phase,reason)
			values ('${closed}','2026-01-03','dead','Example ended');
		commit`)
		.catch(async (error: unknown) => {
			await db.query("rollback");
			throw error;
		});
	const thread = randomUUID();
	const remind = (text: string, subject = "Remember") => {
		const message = mail(randomUUID(), thread);
		return {
			...message,
			email: {
				...message.email,
				sender: address,
				recipients: [{ address, kind: "to" as const }],
				subject,
				body: text,
			},
		};
	};
	for (const [text, subject] of [
		["Call the designer.", "Glasswing Plaza Tour"],
		["Visit Silverleaf Dental."],
		["Tour Sundew Medical Plaza."],
		["Tour 742 N. Example Rd."],
	] as const) {
		assert.deepEqual((await store(remind(text, subject))).about, [
			{ deal_id: active },
		]);
	}
	for (const text of [
		"Call the designer.",
		"Tour Brindle Project.",
		"Tour Seabrook Project.",
		"Tour Glasswing Plaza Tour and Example Client Deal.",
		"Tour Glasswing Plaza Tour and new site 17 Novel Ave.",
	]) {
		const result = await store(remind(text));
		assert.deepEqual(result.about, [], text);
		assert.equal((await filingProposals(result.activity_id)).length, 1, text);
	}
	await db.query(
		"update doc_action_policy set locked_choice='always_ask' where action_kind='filing'",
	);
	try {
		const message = remind("Tour Sundew Medical Plaza.");
		const [first, copy] = await Promise.all([
			store(message),
			store({ ...message, idempotency_key: randomUUID() }),
		]);
		assert.deepEqual(first.about, []);
		assert.deepEqual(copy.about, []);
		assert.equal(first.activity_id, copy.activity_id);
		const { rows } = await db.query(
			"select filing_scope from proposal where activity_id=$1",
			[first.activity_id],
		);
		assert.deepEqual(rows, [{ filing_scope: "both" }]);
	} finally {
		await db.query(
			"update doc_action_policy set locked_choice=null where action_kind='filing'",
		);
	}
});

test("a new site starts a filing review and the other mailbox retains the entire external reply", async () => {
	const thread = randomUUID();
	const address = "originator@team.example.test";
	await db.query(`begin; set local engine.job='old_system';
		insert into party_email(party_id,address,label) values ('${partnerA}','${address}','work'), ('${partnerB}','recipient@team.example.test','work'); commit`);
	const outbound = mail(randomUUID(), thread);
	outbound.email.sender = address;
	outbound.email.recipients = [{ address: "unknown@outside.test", kind: "to" }];
	outbound.email.subject = "Offer on 777 Fable Ridge Lane";
	const sent = await captureForJudgment(outbound);
	const reply = mail(randomUUID(), thread);
	reply.email.sender = "unknown@outside.test";
	reply.email.body = "The full reply. ".repeat(50);
	reply.email.recipients = [
		{ address: "recipient@team.example.test", kind: "to" },
	];
	const received = await store(reply, secondMailbox);
	assert.deepEqual(
		(
			await db.query(
				"select body,conversation_id from email where activity_id=$1",
				[received.activity_id],
			)
		).rows,
		[{ body: reply.email.body, conversation_id: thread }],
	);
	assert.equal(
		(
			await db.query(
				"select from first_time_sender_email where message_id=$1",
				[reply.email.message_id],
			)
		).rowCount,
		0,
	);
	assert.equal((await cards(...(await filingProposals(sent)))).length, 1);
	const copy = await store(
		{ ...outbound, idempotency_key: randomUUID(), about: [{ deal_id: deal }] },
		secondMailbox,
	);
	assert.deepEqual(copy.about, [{ deal_id: deal }]);
	assert.deepEqual(await filingProposals(sent), []);
});

test("a ranked deal and a new street reach judgment without any previous deal filing", async () => {
	const message = mail(randomUUID(), randomUUID());
	message.email.subject = "Example Client Deal at 123 Novel Ridge Road";
	const activity = await captureForJudgment(message);
	assert.deepEqual(
		(
			await db.query(
				`select d.deal_id from doc_judgment_job j join doc_judgment_destination d on d.job_id=j.id
		where j.activity_id=$1 and j.kind='email_filing'`,
				[activity],
			)
		).rows,
		[{ deal_id: clientDeal }],
	);
});

test("a second mailbox copy can inherit a later sibling's filing without changing the original email", async () => {
	const thread = randomUUID();
	const message = mail(randomUUID(), thread, [], true);
	const first = await store(message);
	await store(mail(randomUUID(), thread, [{ deal_id: deal }]));
	const copy = await store(
		{ ...message, idempotency_key: randomUUID() },
		secondMailbox,
	);
	assert.equal(copy.activity_id, first.activity_id);
	assert.deepEqual(copy.about, [{ party_id: contact }, { deal_id: deal }]);
});

test("automated senders and bulk headers cannot file on a matching thread", async () => {
	const thread = randomUUID();
	await store(mail(randomUUID(), thread, [{ deal_id: deal }]));
	for (const sender of [
		"salesforceadmin@example.test",
		"emails@pro.example.test",
		"quarantine@ess.example.test",
		"listing@hello.example.test",
		"sender@notifications.example.test",
	]) {
		const message = mail(randomUUID(), thread);
		message.email.sender = sender;
		const [status] = await save(capture, "activities", message);
		assert.equal(status, 422, sender);
	}
	for (const headers of [
		{ "List-Unsubscribe": "<https://example.test/off>" },
		{ precedence: "bulk" },
	]) {
		const message = mail(randomUUID(), thread);
		const [status, receipt] = await save(capture, "activities", {
			...message,
			email: { ...message.email, headers },
		});
		assert.equal(status, 201);
		assert.deepEqual(receipt.about, [{ party_id: contact }]);
	}
});
