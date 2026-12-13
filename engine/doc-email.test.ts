import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { validateDocEmail } from "./doc-email.ts";
import { normalizeDocSavePlan } from "./doc-record-save.ts";
import {
	approveContinuityKnowledge,
	connectionString,
	db,
	docClientRequest,
	docEmailJobResponse,
	exampleLead,
	fixtureReplyReview,
	owner,
	replyEmail,
	sharedDeal,
} from "./test-doc.ts";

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
	const body = `${fields.body}\nEscrow: [[FILL:`;
	const path = `email-drafts/${turn}`;
	const [edited, card] = await post(`${path}/edit`, { version: 1, body });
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
	const [approved, reply] = await post(`${path}/approval`, {
		recipients: fields.recipients,
		...filled,
		version: 2,
	});
	assert.equal(approved, 200, JSON.stringify(reply));
	const { rows } = await copies(turn);
	assert.equal(rows.length, 1);
	assert.partialDeepStrictEqual(rows[0]?.manifest, filled);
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
