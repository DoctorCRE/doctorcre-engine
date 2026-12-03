import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { normalizeDocSavePlan } from "./doc-record-save.ts";
import {
	db,
	docClientRequest,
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
