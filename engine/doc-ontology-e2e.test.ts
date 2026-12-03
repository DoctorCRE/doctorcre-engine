import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { z } from "zod";
import { definitionIdentity } from "./ontology/connections.ts";
import { readSchema } from "./test-copy.ts";
import {
	claim,
	client,
	complete,
	db,
	docClientRequest,
	exampleClient,
	fixtureReplyReview,
	issue,
	opinionTool,
	other,
	owner,
	replyEmail,
	sharedDeal,
} from "./test-doc.ts";

const answerShape = z.object({
	kind: z.literal("answer"),
	text: z.string().nullable(),
	sources: z.array(z.object({ href: z.string(), label: z.string() })),
	proposal: z.unknown(),
});
const turnProjection = z.object({
	answer: answerShape,
	why_doc_acted: z.object({
		reason: z.string().nullable(),
		confirmed_at: z.string().nullable(),
		actor_user_id: z.string().nullable(),
		outcome: z.object({ kind: z.string(), version: z.number().optional() }),
	}),
});

async function call(
	credential: string,
	claimId: string,
	name: string,
	args: object,
) {
	const result = await opinionTool(credential, claimId, name, args);
	assert.ok(!result.isError, JSON.stringify(result));
	return JSON.parse(result.content[0]?.text ?? "null") as unknown;
}

const countResult = z.object({
	key: z.literal("open_deals"),
	revision: z.number(),
	count: z.number(),
	parked_count: z.number(),
	business_day: z.string(),
	surface: z.literal("home"),
	unit: z.literal("deals"),
	scope: z.object({}),
	definition_pin: definitionIdentity,
});

async function installDocPublication() {
	const {
		rows: [release],
	} = await db.query(
		"select key from ontology_release where key = 'doc-reasoning-1'",
	);
	if (release) return;
	await db.query(await readSchema("add-doc-ontology-revisions.sql"));
	await db.query(await readSchema("propose-doc-ontology.sql"));
	await db.query("select set_config('engine.user_id', $1, false)", [owner]);
	try {
		await db.query(await readSchema("approve-doc-ontology.sql"));
	} finally {
		await db.query("reset engine.user_id");
	}
}

test("a working Doc claim keeps its publication and a saved pin keeps exact historical membership", async () => {
	await installDocPublication();
	const send = client();
	const credential = await issue(owner);
	const ask = {
		question: "How many deals are open on Home?",
		idempotency_key: randomUUID(),
	};
	const queued = await send("/turns", 202, ask);
	const { claim_id } = await claim(credential);
	const {
		rows: [state],
	} = await db.query("select claim_state from doc_turn where id = $1", [
		queued.turn.id,
	]);
	assert.equal(
		state?.claim_state.ontology_publication.release_key,
		"doc-reasoning-1",
	);
	assert.equal(state?.claim_state.reads, 0);

	const { release_key, kind, version, key, label } =
		state.claim_state.ontology_publication.metric;
	const definitionOnly = {
		kind: "answer",
		text: `${label} is the published headline definition.`,
		sources: [{ release_key, kind, key, version }],
		proposal: null,
	};
	const admitted = await opinionTool(
		credential,
		claim_id,
		"validate_answer",
		definitionOnly,
	);
	assert.ok(!admitted.isError, JSON.stringify(admitted));
	assert.equal(
		(
			await db.query(
				"select claim_state -> 'reads' as reads from doc_turn where id = $1",
				[queued.turn.id],
			)
		).rows[0]?.reads,
		0,
	);

	const options = { key: "open_deals", scope: { surface: "home" } };
	assert.equal(
		(
			await opinionTool(credential, claim_id, "read_metric", {
				...options,
				version: 2,
			})
		).isError,
		true,
	);
	assert.deepEqual(
		await call(credential, claim_id, "read_metric", {
			...options,
			key: "unknown",
		}),
		{ status: "unavailable" },
	);
	const baseline = countResult.parse(
		await call(credential, claim_id, "read_metric", options),
	);
	await db.query(await readSchema("propose-open-deals-ontology.sql"));
	await db.query("select set_config('engine.user_id', $1, false)", [owner]);
	try {
		await db.query(await readSchema("approve-open-deals-ontology.sql"));
	} finally {
		await db.query("reset engine.user_id");
	}
	assert.deepEqual(
		await call(credential, claim_id, "read_metric", options),
		baseline,
	);
	const candidate = {
		kind: "answer",
		text: `Home has ${baseline.count} open ${baseline.count === 1 ? "deal" : "deals"} and ${baseline.parked_count} parked ${baseline.parked_count === 1 ? "deal" : "deals"} on ${baseline.business_day}.`,
		sources: [baseline.definition_pin],
		visuals: [
			{
				kind: "chart",
				title: "Home open deals",
				chart: "bar",
				unit: "deals",
				points: [
					{
						label: "Home",
						value: baseline.count,
						sources: [baseline.definition_pin],
					},
				],
			},
		],
	};
	const finish = (answer: object) =>
		complete(credential, { claim_id, kind: "answered", answer });
	assert.equal(
		(
			await finish({
				...candidate,
				text: candidate.text.replace("Home", "Local Deals"),
			})
		).status,
		422,
	);
	assert.equal((await finish(candidate)).status, 204);
	const turn = (await send("/turns", 200, ask)).turn;
	const [chip] = answerShape.parse(turn.answer).sources;
	assert.ok(chip);
	const historyRoute = chip.href.replace("/api/engine/doc", "");
	const before = await docClientRequest()(historyRoute);
	assert.equal(before.status, 200);
	const historical = z
		.object({ definition: z.object(definitionIdentity.shape) })
		.parse(await before.json());
	assert.deepEqual(historical.definition, baseline.definition_pin);
	assert.equal((await docClientRequest("dell")(historyRoute)).status, 404);
	assert.equal(
		(await docClientRequest()(historyRoute.replace(/\/1$/, "/2"))).status,
		404,
	);
	const next = await send("/turns", 202, {
		...ask,
		idempotency_key: randomUUID(),
	});
	const nextClaim = await claim(credential);
	const result = countResult.parse(
		await call(credential, nextClaim.claim_id, "read_metric", options),
	);
	assert.equal(result.revision, 2);
	assert.notEqual(
		result.definition_pin.release_key,
		baseline.definition_pin.release_key,
	);
	assert.equal(
		(
			await complete(credential, {
				claim_id: nextClaim.claim_id,
				kind: "failed",
			})
		).status,
		204,
	);
	assert.notEqual(next.turn.id, queued.turn.id);

	// The wrong tuple is invalid even when each item separately exists.
	await db.query("begin");
	try {
		await db.query("set local role engine");
		await db.query("select set_config('engine.user_id', $1, true)", [owner]);
		await db.query("savepoint wrong_revision");
		await assert.rejects(
			db.query(
				`insert into doc_ontology_revision (turn_id, release_key, kind, key, version, access_binding)
			values ($1, 'doc-reasoning-1', 'metric', 'open_deals', 2, '[]')`,
				[turn.id],
			),
			{ code: "23503", constraint: "doc_ontology_exact_member" },
		);
		await db.query("rollback to wrong_revision");
		assert.equal(
			(
				await db.query("select from doc_ontology_revision where turn_id = $1", [
					turn.id,
				])
			).rowCount,
			1,
		);
		await db.query("select set_config('engine.user_id', $1, true)", [other]);
		assert.equal(
			(
				await db.query("select from doc_ontology_revision where turn_id = $1", [
					turn.id,
				])
			).rowCount,
			0,
		);
		await assert.rejects(
			db.query(
				`insert into doc_ontology_revision (turn_id, release_key, kind, key, version, access_binding)
			values ($1, 'doc-reasoning-1', 'relationship', 'deal_client', 1, '[]')`,
				[turn.id],
			),
			{ code: "42501" },
		);
	} finally {
		await db.query("rollback");
	}
});

test("the prepared reply, exact role citation and receipt recheck current access", async () => {
	await installDocPublication();
	const send = client();
	const credential = await issue(owner);
	const email = await replyEmail();
	await fixtureReplyReview(email);
	const { ref: deal } = await sharedDeal("Example path deal");
	const one = await exampleClient("Example first client");
	const two = await exampleClient("Example second client");
	const bind = (clientId: string) =>
		db.query(
			`with stamp as (select set_config('engine.user_id', $1, true))
			insert into deal_party (deal_id, party_id, role) select $2, $3, 'client' from stamp`,
			[owner, deal.id, clientId],
		);
	const unbind = () =>
		db.query(
			`with stamp as (select set_config('engine.user_id', $1, true))
		delete from deal_party using stamp where deal_id = $2 and role = 'client'`,
			[owner, deal.id],
		);
	await bind(one);
	const ask = {
		question: "Draft a reply to this email.",
		idempotency_key: randomUUID(),
		context: { kind: "email", workflow: "email_reply", id: email },
	};
	const queued = await send("/turns", 202, ask);
	const { claim_id } = await claim(credential);
	const read = (name: string, args: object) =>
		call(credential, claim_id, name, args);
	const emailSource = `email:${email}`;
	const dealSource = `deal:${deal.id}`;
	await read("find", { kind: "deal", query: deal.id });
	const roles = z
		.object({
			client: z.object({ id: z.string(), label: z.string() }),
			path_evidence: z.array(definitionIdentity),
		})
		.parse(await read("read", { source: dealSource, paths: ["deal_client"] }));
	assert.equal(roles.client.id, one);
	const pin = roles.path_evidence.find(({ key }) => key === "deal_client");
	assert.ok(pin);
	await read("read_mail", { activity_id: email });
	const answer = {
		kind: "answer",
		text: "Example mail response marker.",
		sources: [emailSource, dealSource, pin],
		proposal: {
			kind: "reply_draft",
			source: emailSource,
			subject: "Example proposed subject",
			body: "Example reply body.",
			basis: {
				reason: "The message asks which time is available.",
				evidence: [
					{ kind: "email", id: email },
					{ kind: "ontology", definition: pin },
				],
			},
		},
	};
	const finish = (candidate: object) =>
		complete(credential, { claim_id, kind: "answered", answer: candidate });
	assert.equal(
		(
			await finish({
				...answer,
				proposal: { ...answer.proposal, basis: undefined },
			})
		).status,
		422,
	);
	const validation = await opinionTool(
		credential,
		claim_id,
		"validate_answer",
		answer,
	);
	assert.ok(!validation.isError, JSON.stringify(validation));
	const completed = await finish(answer);
	assert.equal(completed.status, 204, await completed.text());
	const proposed = turnProjection.parse((await send("/turns", 200, ask)).turn);
	assert.equal(proposed.why_doc_acted.outcome.kind, "proposed");
	assert.equal(proposed.why_doc_acted.reason, answer.proposal.basis.reason);
	assert.ok(!JSON.stringify(proposed).includes("basis"));
	const path = `/turns/${queued.turn.id}/confirmation` as const;
	const edits = {
		idempotency_key: randomUUID(),
		edits: { subject: "Example edited subject" },
	};
	const saved = await send(path, 200, edits);
	const draft = z
		.object({ id: z.guid(), existing: z.literal(false) })
		.parse(saved.result);
	const receipt = turnProjection.parse(
		(await send("/turns", 200, ask)).turn,
	).why_doc_acted;
	assert.equal(receipt.actor_user_id, owner);
	assert.ok(receipt.confirmed_at);
	assert.equal(receipt.outcome.version, 1);
	assert.equal(receipt.reason, answer.proposal.basis.reason);

	await unbind();
	await bind(two);
	const suppressed = (await send("/turns", 200, ask)).turn;
	const serialized = JSON.stringify(suppressed);
	for (const marker of [
		answer.text,
		answer.proposal.body,
		answer.proposal.subject,
		answer.proposal.basis.reason,
		"deal_client",
	])
		assert.ok(!serialized.includes(marker), marker);
	assert.equal(turnProjection.parse(suppressed).answer.text, null);
	assert.deepEqual(await send(path, 200, edits), { replayed: true, ...saved });
	const revision = proposed.answer.sources.find(({ href }) =>
		href.includes("/ontology/"),
	);
	assert.ok(revision);
	assert.equal(
		(await docClientRequest()(revision.href.replace("/api/engine/doc", "")))
			.status,
		404,
	);

	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		delete from email_mailbox using stamp where activity_id = $1 and user_id = $2`,
		[email, owner],
	);
	await send(path, 404, edits);
	const withheld = JSON.stringify((await send("/turns", 200, ask)).turn);
	assert.ok(!withheld.includes(email));
	assert.ok(!withheld.includes(draft.id));
	assert.match(withheld, /"confirmation":null/);
	const later = await send("/turns", 202, {
		idempotency_key: randomUUID(),
		conversation_id: queued.conversation_id,
		question: "What changed on the deal?",
	});
	const laterClaim = await claim(credential);
	assert.equal(laterClaim.turn.id, later.turn.id);
	assert.deepEqual(laterClaim.history, []);
	assert.ok(!JSON.stringify(laterClaim).includes(email));
	assert.ok(!JSON.stringify(laterClaim).includes(draft.id));
	assert.equal(
		(
			await complete(credential, {
				claim_id: laterClaim.claim_id,
				kind: "failed",
			})
		).status,
		204,
	);
	assert.equal(
		(
			await db.query("select from save_receipt where idempotency_key = $1", [
				edits.idempotency_key,
			])
		).rowCount,
		1,
	);
});
