import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { z } from "zod";
import { validateDocEmail } from "./doc-email.ts";
import { saveKnowledgeDraftConfirmation } from "./doc-knowledge-draft.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { normalizeDocSavePlan } from "./doc-record-save.ts";
import { readSchema } from "./test-copy.ts";
import {
	approveContinuityKnowledge,
	claim,
	client,
	complete,
	connectionString,
	db,
	docClientRequest,
	docEmailCard,
	docEmailJob,
	docEmailJobResponse,
	docPartnerCc,
	exampleLead,
	fixtureReplyReview,
	issue,
	opinionMailRead,
	opinionTool,
	owner,
	replyEmail,
	setDocPartnerCc,
	setHistoricalDocCopy,
	sharedDeal,
} from "./test-doc.ts";
import { exampleReplySender } from "./test-worker.ts";

const fields = {
	recipients: ["review@example.test"],
	subject: "Offer [[FILL:  Allowance ]]",
	body: "Term: [[CHOOSE: 5 years | 10 years]]",
};
const request = docClientRequest();
async function post(
	path: string,
	body: object,
): Promise<[number, Record<string, unknown>]> {
	const response = await request(`/${path}`, {
		idempotency_key: randomUUID(),
		...body,
	});
	return [response.status, await response.json()];
}

async function answeredTurn(proposal: object, context: object | null = null) {
	const turn = randomUUID();
	const conversation = randomUUID();
	await db.query(
		`with chat as (insert into doc_conversation (id, owner_user_id) values ($1, $2) returning id)
		insert into doc_turn (id, conversation_id, owner_user_id, position, idempotency_key,
			request_hash, question, context, state, answer)
		select $3, id, $2, 1, $3, 'example', 'Draft an email', $4, 'answered', $5 from chat`,
		[
			conversation,
			owner,
			turn,
			context,
			{ kind: "answer", text: "Review the draft.", proposal },
		],
	);
	return { turn, conversation };
}

function docState(turn: string) {
	return db
		.query(
			"select subject, body, version, approval_id from doc_email_draft where id = $1",
			[turn],
		)
		.then(({ rows: [row] }) => row);
}

function copies(turn: string) {
	return db.query(
		"select manifest from reply_draft_release where doc_email_draft_id = $1",
		[turn],
	);
}

test("a plan saves and edits markers verbatim and approval freezes a copy only after both fields are filled", async () => {
	const label = "Example Lease";
	const target = { ...(await sharedDeal(label)), label };
	const proposal = normalizeDocSavePlan(
		{
			kind: "save_plan",
			lines: [
				{
					line_id: "email",
					kind: "requirement_email",
					target: `deal:${target.ref.id}`,
					fields,
				},
			],
		},
		() => target,
	);
	const { turn } = await answeredTurn(proposal);
	const [confirmation, result] = await post(`turns/${turn}/confirmation`, {
		edits: { lines: [{ line_id: "email" }] },
	});
	assert.equal(confirmation, 200, JSON.stringify(result));
	assert.deepEqual(await docState(turn), {
		subject: fields.subject,
		body: fields.body,
		version: 1,
		approval_id: null,
	});
	const body = `${fields.body}\nplease remove these six extra tokens too Escrow: [[FILL:`;
	const path = `email-drafts/${turn}`;
	const [edited, card] = await post(`${path}/edit`, {
		version: 1,
		body,
		rewrite_id: null,
	});
	assert.equal(edited, 200, JSON.stringify(card));
	const state = {
		subject: fields.subject,
		body,
		version: 2,
		approval_id: null,
	};
	assert.deepEqual(await docState(turn), state);
	const key = randomUUID();
	const [blocked, refusal] = await post(`${path}/approval`, {
		cc: docPartnerCc,
		...fields,
		body,
		version: 2,
		idempotency_key: key,
	});
	assert.equal(blocked, 409);
	assert.partialDeepStrictEqual(refusal, {
		error: "unfilled_template_slots",
		version: 2,
	});
	assert.deepEqual(refusal.slots, [
		{ field: "subject", marker: "[[FILL:  Allowance ]]" },
		{ field: "body", marker: "[[CHOOSE: 5 years | 10 years]]" },
		{ field: "body", marker: "[[FILL:" },
	]);
	assert.deepEqual(await docState(turn), state);
	assert.equal((await copies(turn)).rowCount, 0);
	assert.equal(
		(
			await db.query("select 1 from save_receipt where idempotency_key = $1", [
				key,
			])
		).rowCount,
		0,
	);
	const filled = {
		subject: "Offer allowance",
		body: "Term: 5 years\nEscrow: Example Escrow",
	};
	const [previousApp] = await post(`${path}/approval`, {
		recipients: fields.recipients,
		...filled,
		version: 2,
	});
	assert.equal(previousApp, 400);
	assert.deepEqual(await docState(turn), state);
	assert.equal((await copies(turn)).rowCount, 0);
	const attempt = {
		rewrite_id: null,
		...filled,
		recipients: fields.recipients,
		version: 2,
		cc: docPartnerCc,
	};
	const preview = await request(`/${path}`);
	assert.partialDeepStrictEqual(await preview.json(), { cc: docPartnerCc });
	try {
		for (const [address, primary] of [
			[docPartnerCc, false],
			["changed-copy@example.test", true],
		] as const) {
			await setDocPartnerCc(address, primary);
			assert.partialDeepStrictEqual(await post(`${path}/approval`, attempt), [
				409,
				{ error: "draft_changed", reason: "partner_cc_changed" },
			]);
			assert.deepEqual(await docState(turn), state);
			assert.equal((await copies(turn)).rowCount, 0);
		}
	} finally {
		await setDocPartnerCc(docPartnerCc, true);
	}
	const signals = async () =>
		(
			await db.query(
				"select signal,source_action_id from doc_preference_signal where source_action_id like $1 order by source_action_id",
				[`doc_email/${turn}/%`],
			)
		).rows;
	const longer = {
		signal: "shorter_drafts_against",
		source_action_id: `doc_email/${turn}/2`,
	};
	assert.deepEqual(await signals(), [longer]);
	const [approved, reply] = await post(`${path}/approval`, {
		rewrite_id: null,
		cc: docPartnerCc,
		recipients: fields.recipients,
		...filled,
		version: 2,
	});
	assert.equal(approved, 200, JSON.stringify(reply));
	assert.deepEqual(await signals(), [
		longer,
		{
			signal: "shorter_drafts_for",
			source_action_id: `doc_email/${turn}/3`,
		},
	]);
	const { rows } = await copies(turn);
	assert.equal(rows.length, 1);
	assert.partialDeepStrictEqual(rows[0]?.manifest, {
		...filled,
		cc: docPartnerCc,
	});
});

test("replacing guidance after a proposal blocks approval without freezing any email copies", async () => {
	const target = await dealWithContact(
		"review@example.test",
		"Example Revision",
	);
	const { turn, conversation } = await answeredTurn({
		kind: "new_email",
		target,
		...fields,
	});
	const item = randomUUID();
	await db.query(
		"begin; set local engine.job = 'old_system'; insert into knowledge_topic values ('negotiation','Negotiation') on conflict do nothing; commit",
	);
	await approveContinuityKnowledge(item, 1);
	await db.query(
		"insert into doc_knowledge_revision (turn_id,item_id,version) values ($1,$2,1)",
		[turn, item],
	);
	await db.query(
		`insert into doc_email_draft (id, owner_user_id, conversation_id, target_kind, target_id, recipients, subject, body)
		values ($1,$2,$3,'deal',$4,$5,$6,$7)`,
		[
			turn,
			owner,
			conversation,
			target.ref.id,
			fields.recipients,
			fields.subject,
			fields.body,
		],
	);
	await db.query(
		`insert into doc_turn (id, conversation_id, owner_user_id, position, idempotency_key, request_hash, question, context, state, answer)
		values (gen_random_uuid(),$1,$2,2,gen_random_uuid(),'example','Revise only the subject',$3,'answered',$4)`,
		[
			conversation,
			owner,
			{
				kind: "deal",
				id: target.ref.id,
				skill: "requirement_email",
				email_revision: { draft_id: turn, version: 1, fields: ["subject"] },
			},
			{
				kind: "answer",
				text: "Revised subject",
				proposal: { kind: "new_email_revision", subject: "Revised terms" },
			},
		],
	);
	await approveContinuityKnowledge(item, 2);
	const [status, result] = await post(`email-drafts/${turn}/approval`, {
		cc: docPartnerCc,
		...fields,
		subject: "Revised terms",
		body: "Review the terms.",
		version: 1,
	});
	assert.equal(status, 409);
	assert.equal(result.error, "guidance_changed");
	assert.equal((await docState(turn)).approval_id, null);
	assert.equal((await copies(turn)).rowCount, 0);
});

test("unavailable clause comments still block both deal draft edits and approvals", async () => {
	const label = "Example Clause Review";
	const target = { ...(await sharedDeal(label)), label };
	const deal = target.ref.id;
	const { turn, conversation } = await answeredTurn(
		{ kind: "new_email", target, ...fields },
		{
			kind: "deal",
			id: deal,
			skill: "clause_comments",
			comments: [
				{
					id: randomUUID(),
					revision: 1,
					document_id: randomUUID(),
					extraction_id: randomUUID(),
					content_hash: "0".repeat(64),
					page: 1,
					start: 0,
					end: 5,
					quote: "Offer",
				},
			],
		},
	);
	await db.query(
		`insert into doc_email_draft (id, owner_user_id, conversation_id, target_kind, target_id, recipients, subject, body)
		values ($1, $2, $3, 'deal', $4, $5, $6, $7)`,
		[
			turn,
			owner,
			conversation,
			deal,
			fields.recipients,
			fields.subject,
			fields.body,
		],
	);
	for (const action of ["edit", "approval"]) {
		const [status, refusal] = await post(`email-drafts/${turn}/${action}`, {
			version: 1,
			...fields,
			...(action === "approval" && { cc: docPartnerCc }),
		});
		assert.equal(status, 409);
		assert.partialDeepStrictEqual(refusal, {
			error: "draft_changed",
			reason: "destination_unavailable",
			version: 1,
		});
	}
	assert.equal((await copies(turn)).rowCount, 0);
	assert.deepEqual(await docState(turn), {
		subject: fields.subject,
		body: fields.body,
		version: 1,
		approval_id: null,
	});
});

async function filedEmail(deals: string[]) {
	const id = await replyEmail();
	await fixtureReplyReview(id);
	await db.query(`begin; set local engine.job = 'old_system';
		insert into knowledge_topic values ('email_reply','Email reply') on conflict do nothing;
		commit;`);
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into activity_about (activity_id, deal_id) select $1, unnest($2::uuid[]) from stamp`,
		[id, deals],
	);
	return { kind: "email", id, workflow: "email_reply" };
}

function replyPlaybook(deals: string[], title: string) {
	return docLinkOwnerTransaction(connectionString, owner, (tx) =>
		saveKnowledgeDraftConfirmation(
			tx,
			{
				kind: "knowledge_draft",
				knowledge_kind: "playbook",
				revision: { title, notes: "Confirm the date." },
				topics: ["email_reply"],
				scopes: deals.map((deal_id) => ({ deal_id })),
				sources: [{ locator: "Example handbook", observed_on: "2025-09-14" }],
			},
			"approve_live",
			undefined,
		),
	);
}

async function proposeReply(
	mac: string,
	claim_id: string,
	mail: Awaited<ReturnType<typeof opinionMailRead>>,
) {
	assert.ok(mail);
	const response = await complete(mac, {
		claim_id,
		kind: "answered",
		answer: {
			kind: "answer",
			text: "Review the reply.",
			sources: [mail.source],
			proposal: {
				kind: "reply_draft",
				source: mail.source,
				subject: "Re: Plan",
				body: "Thursday works.",
				basis: { reason: "The email asks for a time.", evidence: [mail.ref] },
			},
		},
	});
	assert.equal(response.status, 204, await response.text());
}

test("a reply filed to two deals confirms until guidance on either deal changes", async () => {
	const deals = [
		(await sharedDeal()).ref.id,
		(await sharedDeal()).ref.id,
	].sort();
	const second = deals[1];
	assert.ok(second);
	const context = await filedEmail(deals);
	const mac = await issue(owner);
	const send = client();
	const draft = async () => {
		const { turn } = await send("/turns", 202, {
			idempotency_key: randomUUID(),
			question: "Draft a reply.",
			context,
		});
		const { claim_id } = await claim(mac);
		await proposeReply(
			mac,
			claim_id,
			await opinionMailRead(mac, claim_id, context.id),
		);
		return `/turns/${turn.id}/confirmation` as const;
	};
	const stale = await draft();
	await replyPlaybook([second], "Example second deal");
	const refused = await send(stale, 409, {
		idempotency_key: randomUUID(),
		edits: {},
	});
	assert.equal(refused.error, "guidance_changed");
	await send(await draft(), 200, {
		idempotency_key: randomUUID(),
		edits: {},
	});
});

test("a partner can resolve a tied reply playbook in chat and confirm the draft", async () => {
	const deal_id = (await sharedDeal()).ref.id;
	const deals = [deal_id, (await sharedDeal()).ref.id];
	const context = await filedEmail(deals);
	const first = await replyPlaybook(deals, "Example intake");
	const second = await replyPlaybook(deals, "Example tours");
	const send = client();
	const mac = await issue(owner);
	const read = async (claim_id: string) => {
		const { content } = await opinionTool(mac, claim_id, "read_playbook", {
			topic: "email_reply",
			deal_id,
			playbook_id: second.item_id,
		});
		return content[0]?.text ?? "";
	};
	const ask = () =>
		send("/turns", 202, {
			idempotency_key: randomUUID(),
			question: "Draft a reply.",
			context,
		});
	const unresolved = await ask();
	const { claim_id } = await claim(mac);
	const source = await opinionMailRead(mac, claim_id, context.id);
	assert.match(await read(claim_id), /Example tours/);
	await proposeReply(mac, claim_id, source);
	const refused = await send(`/turns/${unresolved.turn.id}/confirmation`, 409, {
		idempotency_key: randomUUID(),
		edits: {},
	});
	assert.equal(refused.error, "guidance_changed");

	const { conversation_id } = await ask();
	const clarification = await complete(mac, {
		claim_id: (await claim(mac)).claim_id,
		kind: "answered",
		answer: {
			kind: "clarification",
			text: "Which playbook should I use?",
			sources: [],
			proposal: null,
		},
	});
	assert.equal(clarification.status, 204, await clarification.text());
	const chat = await send(`/conversations/${conversation_id}`, 200);
	const playbook_choice = { item_id: second.item_id, version: second.version };
	assert.partialDeepStrictEqual(chat.turns[0], {
		playbook_choices: [
			{
				item_id: first.item_id,
				version: first.version,
				title: "Example intake",
			},
			{ ...playbook_choice, title: "Example tours" },
		],
	});
	const { turn } = await send("/turns", 202, {
		idempotency_key: randomUUID(),
		question: "Confirm the tour time.",
		conversation_id,
		context: { ...context, playbook_choice },
	});
	const next = await claim(mac);
	assert.deepEqual(next.turn.context, { ...context, playbook_choice });
	assert.match(await read(next.claim_id), /unavailable/);
	const mail = await opinionMailRead(mac, next.claim_id, context.id);
	assert.match(await read(next.claim_id), /Example tours/);
	await proposeReply(mac, next.claim_id, mail);
	const { result: draft } = await send(`/turns/${turn.id}/confirmation`, 200, {
		idempotency_key: randomUUID(),
		edits: {},
	});
	assert.ok(draft && typeof draft === "object" && "id" in draft);
	await send("/turns", 202, {
		idempotency_key: randomUUID(),
		question: "Revise the reply.",
		context: { kind: "reply_draft", id: draft.id, version: 1, playbook_choice },
	});
	const revision = await claim(mac);
	assert.partialDeepStrictEqual(revision.turn.context, { playbook_choice });
	await opinionTool(mac, revision.claim_id, "read", {
		source: `reply_draft:${draft.id}`,
	});
	assert.match(await read(revision.claim_id), /Example tours/);
});

test("confirming a reply and a revision preserves the exact template markers", async () => {
	const activity = await replyEmail();
	await fixtureReplyReview(activity);
	const initial = { subject: fields.subject, body: fields.body };
	const { turn } = await answeredTurn({
		kind: "reply_draft",
		target: { ref: { kind: "email", id: activity } },
		...initial,
	});
	const [confirmed, result] = await post(`turns/${turn}/confirmation`, {
		edits: {},
	});
	assert.equal(confirmed, 200, JSON.stringify(result));
	const read = () =>
		db
			.query(
				"select id, revision, subject, body from reply_draft where confirmed_doc_turn_id = $1",
				[turn],
			)
			.then(({ rows: [row] }) => row);
	const draft = await read();
	assert.partialDeepStrictEqual(draft, { ...initial, revision: 1 });
	const ref = { kind: "reply_draft", id: draft.id };
	const version = 1;
	const body = "Term: [[CHOOSE:  5 years | 10 years ]]\n[[FILL: New note]]";
	const { turn: revision } = await answeredTurn(
		{
			kind: "reply_revision",
			target: { ref, version },
			body,
		},
		{ ...ref, version, activity_id: activity, mailbox_user_id: owner },
	);
	const [revised, response] = await post(`turns/${revision}/confirmation`, {
		edits: {},
	});
	assert.equal(revised, 200, JSON.stringify(response));
	assert.deepEqual(await read(), { ...draft, body, revision: 2 });
});

const file = "Example floor plan bytes";
const fileHash = createHash("sha256").update(file).digest("hex");
const files = {
	DEAL_DOCUMENTS: {
		get: async (key: string) =>
			key === `sha256/${fileHash}` ? { body: new Blob([file]).stream() } : null,
	},
};
const filesRequest = docClientRequest("joe", connectionString, files);
async function approve(turn: string, body: object) {
	const response = await filesRequest(`/email-drafts/${turn}/approval`, {
		idempotency_key: randomUUID(),
		version: 1,
		cc: docPartnerCc,
		...body,
	});
	return [response.status, await response.json()] as const;
}

async function dealWithContact(address: string, label: string) {
	const deal = await sharedDeal(label);
	const contact = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into role (slug, label) values ('client_contact', 'Client contact') on conflict do nothing;
		insert into party (id, kind, name) values ('${contact}', 'person', 'Example Buyer');
		insert into party_email (party_id, address, label) values ('${contact}', '${address}', 'work');
		insert into deal_party (deal_id, party_id, role) values ('${deal.ref.id}', '${contact}', 'client_contact');
		insert into document_kind (slug, label) values ('example_plan', 'Example plan') on conflict do nothing;
		commit;`);
	return { ...deal, label };
}

async function dealFile(deal: string, name = "Example plan.pdf") {
	const id = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into document (id, name, r2_bucket, r2_key, content_type, sha256, bytes, deal_id, kind)
		values ('${id}', '${name}', 'deal_documents', 'sha256/${fileHash}', 'application/pdf', '${fileHash}', ${file.length}, '${deal}', 'example_plan');
		commit;`);
	return id;
}

async function chatDraft(
	proposal: {
		target: { ref: { kind: string; id: string }; label: string; href: string };
		recipients: string[];
		subject: string;
		body: string;
		document_ids?: string[];
	},
	context: object | null,
	stored = proposal.document_ids ?? [],
) {
	const { turn, conversation } = await answeredTurn(
		{ kind: "new_email", ...proposal },
		context,
	);
	await db.query(
		`insert into doc_email_draft (id, owner_user_id, conversation_id, target_kind, target_id, recipients, subject, body, document_ids)
		values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
		[
			turn,
			owner,
			conversation,
			proposal.target.ref.kind,
			proposal.target.ref.id,
			proposal.recipients,
			proposal.subject,
			proposal.body,
			stored,
		],
	);
	return turn;
}

test("Doc proposes a one-off email without a skill only to a record and documents read this turn", () => {
	const deal = {
		ref: { kind: "deal", id: randomUUID() },
		label: "Example",
		href: "/deals",
	};
	const document = randomUUID();
	const read = new Map<unknown, { ref: { kind: string } }>([
		["deal:x", deal],
		[`document:${document}`, { ref: { kind: "document" } }],
	]);
	const source = (key: unknown) => read.get(key);
	const payload = {
		kind: "new_email",
		source: "deal:x",
		recipients: ["buyer@example.test"],
		subject: "Example plan",
		body: "Attached is the plan.",
		document_ids: [document.toUpperCase()],
	};
	const { source: _key, ...content } = payload;
	for (const context of [null, undefined, { kind: "deal", id: deal.ref.id }])
		assert.deepEqual(validateDocEmail(payload, context, source), {
			...content,
			document_ids: [document],
			target: deal,
		});
	const refused = [
		[{ ...payload, document_ids: [randomUUID()] }, null],
		[{ ...payload, document_ids: [document, document] }, null],
		[{ ...payload, source: "deal:unread" }, null],
		[payload, { kind: "deal", id: deal.ref.id, skill: "compare_lois" }],
		[
			payload,
			{
				kind: "deal",
				id: deal.ref.id,
				email_revision: {
					draft_id: randomUUID(),
					version: 1,
					fields: ["body"],
				},
			},
		],
		[payload, { kind: "deal", id: randomUUID(), skill: "requirement_email" }],
	] as const;
	for (const [proposal, context] of refused)
		assert.throws(() => validateDocEmail(proposal, context, source));
	assert.deepEqual(
		validateDocEmail(
			payload,
			{ kind: "deal", id: deal.ref.id, skill: "requirement_email" },
			source,
		),
		{ ...content, document_ids: [document], target: deal },
	);
});

test("a one-off deal email freezes its verified attachments into each copy and serves them to the claimed release", async () => {
	const address = "buyer@example.test";
	const deal = await dealWithContact(address, "Example Attachment Deal");
	const document = await dealFile(deal.ref.id);
	const proposal = {
		target: deal,
		recipients: [address],
		subject: "Example plan",
		body: "Attached is the plan.",
		document_ids: [document],
	};
	const context = { kind: "deal", id: deal.ref.id };
	await assert.rejects(chatDraft(proposal, context, []), {
		constraint: "doc_email_draft_origin",
	});
	const turn = await chatDraft(proposal, context);
	const card = await (await filesRequest(`/email-drafts/${turn}`)).json<{
		attachments: unknown;
	}>();
	assert.deepEqual(card.attachments, [
		{ document_id: document, name: "Example plan.pdf", bytes: file.length },
	]);

	const { recipients, subject, body } = proposal;
	const [approved, reply] = await approve(turn, { recipients, subject, body });
	assert.equal(approved, 200, JSON.stringify(reply));
	const attachment = {
		document_id: document,
		name: "Example plan.pdf",
		content_type: "application/pdf",
		bytes: file.length,
		sha256: fileHash,
	};
	const {
		rows: [copy],
	} = await db.query(
		"select draft_id, approved_revision, manifest from reply_draft_release where doc_email_draft_id = $1",
		[turn],
	);
	assert.deepEqual(copy?.manifest.attachments, [attachment]);

	const release = `/reply-drafts/${copy.draft_id}`;
	const lease = await (
		await docEmailJobResponse(
			`${release}/claim`,
			{ version: copy.approved_revision },
			files,
		)
	).json<{ claim_token: string; manifest_sha256: string }>();
	assert.ok(lease.claim_token);
	const fetch = (claim: string) =>
		docEmailJobResponse(
			`${release}/documents/${document}?version=${copy.approved_revision}&claim_token=${claim}`,
			undefined,
			files,
		);
	const download = await fetch(lease.claim_token);
	assert.equal(download.status, 200);
	assert.equal(await download.text(), file);
	assert.equal((await fetch(randomUUID())).status, 409);
	const dispatch = (staged_attachments?: object[]) =>
		docEmailJobResponse(
			`${release}/dispatch`,
			{
				version: copy.approved_revision,
				attempt_id: randomUUID(),
				claim_token: lease.claim_token,
				manifest_sha256: lease.manifest_sha256,
				...(staged_attachments && { staged_attachments }),
			},
			files,
		);
	const unstaged = await dispatch();
	assert.equal(unstaged.status, 409);
	assert.partialDeepStrictEqual(await unstaged.json(), {
		reason: "attachments_not_staged",
	});
	const granted = await dispatch([attachment]);
	assert.equal(granted.status, 200);
	assert.equal((await granted.json<{ granted: boolean }>()).granted, true);
});

test("a one-off email refuses unknown recipients, unavailable documents and held vendor contacts", async () => {
	const lead = await exampleLead("Example Lead Practice");
	const leadDraft = await chatDraft(
		{
			target: { ...lead, label: "Example Lead Practice" },
			recipients: ["stranger@example.test"],
			subject: "Example intro",
			body: "Hello.",
		},
		null,
	);
	const fields = {
		recipients: ["stranger@example.test"],
		subject: "Example intro",
		body: "Hello.",
	};
	assert.partialDeepStrictEqual((await approve(leadDraft, fields))[1], {
		error: "draft_changed",
		reason: "recipient_blocked",
		hold_reason: null,
	});

	const address = "owner@example.test";
	const deal = await dealWithContact(address, "Example Hidden File Deal");
	const hidden = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into document (id, name, r2_bucket, r2_key, content_type, sha256, bytes)
		values ('${hidden}', 'Private.pdf', 'deal_documents', 'private/${hidden}', 'application/pdf', '${fileHash}', ${file.length});
		commit;`);
	const content = {
		recipients: [address],
		subject: "Example plan",
		body: "Attached.",
	};
	const hiddenDraft = await chatDraft(
		{ target: deal, ...content, document_ids: [hidden] },
		{ kind: "deal", id: deal.ref.id },
	);
	const [status, refusal] = await approve(hiddenDraft, content);
	assert.equal(status, 422);
	assert.partialDeepStrictEqual(refusal, {
		error: "reply_attachment_unavailable",
		document_id: hidden,
	});
	assert.equal((await copies(hiddenDraft)).rowCount, 0);

	const vendor = randomUUID();
	const person = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into role (slug, label) values ('vendor', 'Vendor') on conflict do nothing;
		insert into party (id, kind, name) values ('${vendor}', 'company', 'Example Vendor'), ('${person}', 'person', 'Example Rep');
		insert into party_role (party_id, role) values ('${vendor}', 'vendor');
		insert into party_company (person_id, company_id) values ('${person}', '${vendor}');
		insert into party_email (party_id, address, label) values ('${person}', 'rep@example.test', 'work');
		insert into do_not_contact (party_id, reason) values ('${person}', 'Example rep hold');
		commit;`);
	const vendorFields = {
		recipients: ["rep@example.test"],
		subject: "Example quote",
		body: "Please quote.",
	};
	const vendorDraft = await chatDraft(
		{
			target: {
				ref: { kind: "vendor", id: vendor },
				label: "Example Vendor",
				href: `/vendors?record=${vendor}`,
			},
			...vendorFields,
		},
		{ kind: "vendor", id: vendor },
	);
	assert.partialDeepStrictEqual((await approve(vendorDraft, vendorFields))[1], {
		error: "draft_changed",
		reason: "recipient_blocked",
		hold_reason: "Example rep hold",
	});
	assert.equal((await copies(vendorDraft)).rowCount, 0);
});

test("a later prospect opt-out stops the exact Doc email approval without exposing the restriction", async () => {
	const address = "review-before-send@example.test";
	const target = await dealWithContact(address, "Example review");
	const fields = {
		recipients: [address],
		subject: "Example",
		body: "Example message",
	};
	const draft = await chatDraft(
		{ target, ...fields },
		{ kind: "deal", id: target.ref.id },
	);
	await db.query(`begin; set local engine.job = 'old_system';
		insert into candidate(source,source_key,source_row,name,qualification,status,reason)
		values ('example', 'late', '{"email":"${address}"}', 'Example', 'Example','suppressed','do_not_contact');
		commit;`);
	assert.partialDeepStrictEqual((await approve(draft, fields))[1], {
		error: "draft_changed",
		reason: "recipient_blocked",
		hold_reason: null,
	});
	assert.equal((await copies(draft)).rowCount, 0);
});

test("Doc copy cutover revokes blank leases and checks CC throughout release", async () => {
	const address = "recipient@example.test";
	const target = await dealWithContact(address, "Example Release");
	const fields = {
		recipients: [address],
		subject: "Review exact copy",
		body: "Example message",
	};
	const send = client();
	async function approvedCopy() {
		const draft = await chatDraft(
			{ target, ...fields },
			{ kind: "deal", id: target.ref.id },
		);
		const path = `/email-drafts/${draft}` as const;
		const {
			copies: [copy],
		} = docEmailCard.parse(
			await send(`${path}/approval`, 200, {
				...fields,
				idempotency_key: randomUUID(),
				version: 1,
				cc: docPartnerCc,
			}),
		);
		assert.ok(copy);
		return { ...copy, path, release: `/reply-drafts/${copy.draft_id}` };
	}
	async function claimed(copy: Awaited<ReturnType<typeof approvedCopy>>) {
		const { version, release } = copy;
		const lease = await docEmailJob(`${release}/claim`, 200, { version });
		return {
			version,
			claim_token: lease.claim_token,
			manifest_sha256: lease.manifest_sha256,
			attempt_id: randomUUID(),
		};
	}
	const read = (id: string) =>
		db
			.query(
				"select dispatched_at, claim_token, claim_expires_at, outcome, review_required_at, manifest, manifest_sha256 from reply_draft_release where draft_id = $1",
				[id],
			)
			.then(({ rows }) => rows[0]);
	async function assertHeld(copy: Awaited<ReturnType<typeof approvedCopy>>) {
		const row = await read(copy.draft_id);
		assert.partialDeepStrictEqual(row, {
			dispatched_at: null,
			claim_token: null,
			claim_expires_at: null,
			outcome: "pending",
		});
		assert.ok(row.review_required_at);
		assert.ok(
			docEmailCard.parse(await send(copy.path, 200)).copies[0]
				?.review_required_at,
		);
		return row;
	}

	const unclaimed = await approvedCopy();
	const live = await approvedCopy();
	const oldToken = await claimed(live);
	for (const copy of [unclaimed, live])
		await setHistoricalDocCopy(copy.draft_id);
	const old = await read(live.draft_id);
	for (const _ of [1, 2])
		await db.query(await readSchema("add-doc-email-partner-cc.sql"));
	await assertHeld(unclaimed);
	assert.partialDeepStrictEqual(await assertHeld(live), {
		manifest: old.manifest,
		manifest_sha256: old.manifest_sha256,
	});
	await docEmailJob(`${unclaimed.release}/claim`, 409, {
		version: unclaimed.version,
	});
	await docEmailJob(`${live.release}/dispatch`, 409, {
		...oldToken,
		manifest_sha256: old.manifest_sha256,
	});

	const waiting = await approvedCopy();
	const fenced = await approvedCopy();
	const failed = await approvedCopy();
	const fence = await claimed(fenced);
	const failure = await claimed(failed);
	await docEmailJob(`${failed.release}/failure`, 200, {
		version: failure.version,
		attempt_id: failure.attempt_id,
		claim_token: failure.claim_token,
		kind: "not_submitted",
		reason: "Synthetic preparation failure",
		failed_at: "2026-01-02T12:00:00Z",
	});
	await setDocPartnerCc("new-copy@example.test");
	try {
		for (const [copy, action, args] of [
			[waiting, "claim", { version: waiting.version }],
			[fenced, "dispatch", fence],
		] as const) {
			assert.partialDeepStrictEqual(
				await docEmailJob(`${copy.release}/${action}`, 409, args),
				{
					reason: "partner_cc_changed",
				},
			);
			await assertHeld(copy);
		}
		const retry = await send(`${failed.release}/retry`, 409, {
			idempotency_key: randomUUID(),
			version: failed.version,
			attempt_id: randomUUID(),
			previous_attempt_id: failure.attempt_id,
		});
		assert.partialDeepStrictEqual(retry, { reason: "partner_cc_changed" });
		assert.equal(
			(await copies(docEmailCard.parse(await send(failed.path, 200)).id))
				.rowCount,
			1,
		);
	} finally {
		await setDocPartnerCc(docPartnerCc);
	}
	const duringSenderCheck = await approvedCopy();
	const args = await claimed(duringSenderCheck);
	try {
		const dispatch = await docEmailJobResponse(
			`${duringSenderCheck.release}/dispatch`,
			args,
			{
				OUTLOOK_REPLY_SENDER: {
					async profiles(mailbox: string) {
						await setDocPartnerCc("new-copy@example.test");
						return exampleReplySender.profiles(mailbox);
					},
				},
			},
		);
		assert.equal(dispatch.status, 409);
		assert.partialDeepStrictEqual(await dispatch.json(), {
			reason: "partner_cc_changed",
		});
		await assertHeld(duringSenderCheck);
	} finally {
		await setDocPartnerCc(docPartnerCc);
	}
});

test("Doc email rewrites go stale when the reviewed draft changes", async () => {
	const email = "rewrite@example.test";
	const target = await dealWithContact(email, "Example Rewrite");
	const fields = {
		recipients: [email],
		subject: "Original wording",
		body: "Original message",
	};
	const draft_id = await chatDraft(
		{ ...fields, target },
		{ kind: "deal", id: target.ref.id },
	);
	const input = {
		target: { kind: "doc_email", draft_id, version: 1 },
		subject: "Local subject",
		body: "Local edits",
		instruction: "Make it shorter",
	};
	const [status, { id }] = await post("draft-rewrites", input);
	assert.equal(status, 202);
	const get = `/draft-rewrites/${z.uuid().parse(id)}`;
	assert.equal((await request(get)).status, 200);
	assert.equal((await docClientRequest("dell")(get)).status, 404);
	assert.equal(
		(
			await post(`email-drafts/${draft_id}/edit`, {
				version: 1,
				subject: "Saved edit",
			})
		)[0],
		200,
	);
	assert.equal((await request(get)).status, 409);
	assert.equal((await post("draft-rewrites", input))[0], 409);
});
