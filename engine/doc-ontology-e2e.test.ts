import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import pg from "pg";
import { z } from "zod";
import { canReadOntologyBinding } from "./doc-ontology.ts";
import { nextPartnerRead } from "./next-connection.ts";
import { definitionIdentity } from "./ontology/connections.ts";
import { approveOnSharedMail, readSchema } from "./test-copy.ts";
import {
	claim,
	client,
	complete,
	connectionString,
	continuityClaim,
	db,
	docClientRequest,
	exampleClient,
	fixtureReplyReview,
	issue,
	mac,
	opinionTool,
	other,
	owner,
	replyEmail,
	sharedDeal,
	sharePreview,
	validateClaimAnswer,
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
	statement: z.string(),
	surface: z.literal("home"),
	unit: z.literal("deals"),
	scope: z.object({}),
	definition_pin: definitionIdentity,
});
const mappedResult = z.object({
	path_evidence: z.array(definitionIdentity).min(1),
});
const sourcedAnswer = answerShape.extend({
	sources: z.array(
		answerShape.shape.sources.element.extend({
			definition: definitionIdentity.optional(),
		}),
	),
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

test("a picked client grants path reads for that client alone without a search", async () => {
	await installDocPublication();
	const id = await exampleClient("Example chosen client");
	const another = await exampleClient("Example other client");
	const credential = await issue(owner);
	const context = { kind: "client", id };
	await client()("/turns", 202, {
		question: "Which deals are linked to this client?",
		idempotency_key: randomUUID(),
		context,
	});
	const { claim_id } = await claim(credential);
	const paths = ["client_linked_deals"];
	assert.deepEqual(
		await call(credential, claim_id, "read", {
			source: `client:${another}`,
			paths,
		}),
		{ status: "unavailable" },
	);
	const source = `client:${id}`;
	const result = await call(credential, claim_id, "read", { source, paths });
	assert.partialDeepStrictEqual(result, { ref: context, source, deals: [] });
	mappedResult.parse(result);
});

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
	const admitted = await validateClaimAnswer(claim_id, definitionOnly);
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
	for (const text of [
		candidate.text,
		candidate.text.replace(/has \d+/, "has 999"),
		"There are 999 open deals.",
	]) {
		const refused = await validateClaimAnswer(claim_id, {
			kind: "answer",
			text,
			sources: [],
		});
		assert.match(JSON.stringify(refused), /unmatched_metric_result/);
	}
	assert.equal(
		(
			await finish({
				...candidate,
				text: candidate.text.replace("Home", "Local Deals"),
			})
		).status,
		422,
	);
	const validatedResult = await validateClaimAnswer(claim_id, candidate);
	assert.ok(!validatedResult.isError, JSON.stringify(validatedResult));
	const validated = z
		.object({ visuals: z.array(z.unknown()) })
		.loose()
		.parse(validatedResult.value);
	assert.equal((await finish(validated)).status, 204);
	assert.deepEqual(
		(
			await db.query(
				"select release_key, kind, key, version from doc_ontology_revision where turn_id = $1",
				[queued.turn.id],
			)
		).rows,
		[baseline.definition_pin],
	);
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

test("a failed ontology read spends a slot and rolls back its evidence before a retry", async (t) => {
	await installDocPublication();
	const { ref: deal } = await sharedDeal("Example retry deal");
	const credential = await issue(owner);
	const queued = await client()("/turns", 202, {
		question:
			"How many deals are open on Home? Check this deal's recent activity too.",
		context: deal,
		idempotency_key: randomUUID(),
	});
	const { claim_id } = await continuityClaim(credential);
	const metric = { key: "open_deals", scope: { surface: "home" } };
	const mapped = { source: `deal:${deal.id}`, paths: ["deal_recent_activity"] };
	const home = countResult.parse(
		await call(credential, claim_id, "read_metric", metric),
	);
	const state = async () => {
		const {
			rows: [row],
		} = await db.query<{
			claim_state: {
				reads: number;
				continuity: { evidence: { covered_reads: number } };
			};
		}>("select claim_state from doc_turn where id = $1", [queued.turn.id]);
		assert.ok(row);
		return row.claim_state;
	};
	const before = await state();
	assert.equal(before.continuity.evidence.covered_reads, 1);

	const query = pg.Client.prototype.query;
	for (const [name, args] of [
		["read", mapped],
		["read_metric", metric],
	] as const) {
		let reader: pg.Client | undefined;
		let injected = false;
		const fault = t.mock.method(
			pg.Client.prototype,
			"query",
			function (this: pg.Client, ...args: unknown[]) {
				const [sql] = args;
				if (typeof sql === "string" && sql.endsWith(" read only"))
					reader = this;
				if (this === reader && sql === "commit" && !injected) {
					// Fail after the tool has captured its evidence.
					injected = true;
					args[0] = "do $$ begin raise sqlstate '40001'; end $$";
				}
				return Reflect.apply(query, this, args);
			},
		);
		try {
			assert.deepEqual(await call(credential, claim_id, name, args), {
				status: "unavailable",
			});
			assert.ok(injected);
		} finally {
			fault.mock.restore();
		}
	}
	assert.deepEqual(await state(), {
		...before,
		reads: 3,
		continuity: {
			...before.continuity,
			evidence: { ...before.continuity.evidence, incomplete: true },
		},
	});
	const retried = mappedResult.parse(
		await call(credential, claim_id, "read", mapped),
	);
	const validatedResult = await validateClaimAnswer(claim_id, {
		kind: "answer",
		text: `Home has ${home.count} open ${home.count === 1 ? "deal" : "deals"} and ${home.parked_count} parked ${home.parked_count === 1 ? "deal" : "deals"} on ${home.business_day}.`,
		sources: [mapped.source, home.definition_pin, ...retried.path_evidence],
	});
	assert.ok(!validatedResult.isError, JSON.stringify(validatedResult));
	const validated = sourcedAnswer.parse(validatedResult.value);
	assert.deepEqual(
		validated.sources.map(({ definition }) => definition),
		[undefined, home.definition_pin, ...retried.path_evidence],
	);
	assert.equal((await state()).reads, 4);
});

test("repeated unavailable metric reads remain uncapped and still permit a plain answer with a verified ontology citation", async () => {
	await installDocPublication();
	const { ref: deal } = await sharedDeal("Example budget deal");
	const credential = await issue(owner);
	await client()("/turns", 202, {
		question: "Can you tell me the deal's original asking rent?",
		context: deal,
		idempotency_key: randomUUID(),
	});
	const { claim_id } = await claim(credential);
	const source = `deal:${deal.id}`;
	const { path_evidence } = mappedResult.parse(
		await call(credential, claim_id, "read", {
			source,
			paths: ["deal_recent_activity"],
		}),
	);
	const missing = { key: "asking_rent", scope: { surface: "home" } };
	for (let attempt = 0; attempt < 17; attempt++) {
		assert.deepEqual(await call(credential, claim_id, "read_metric", missing), {
			status: "unavailable",
		});
	}
	const text = "I can't answer that from our records";
	const validatedResult = await validateClaimAnswer(claim_id, {
		kind: "answer",
		text,
		sources: [source, ...path_evidence],
	});
	assert.ok(!validatedResult.isError, JSON.stringify(validatedResult));
	const validated = sourcedAnswer.parse(validatedResult.value);
	assert.equal(validated.text, text);
	assert.deepEqual(
		validated.sources.map(({ definition }) => definition),
		[undefined, ...path_evidence],
	);
});

test("revoked mail access stops a draft instead of requesting a rewrite", async () => {
	const credential = await issue(owner);
	const email = await replyEmail();
	await fixtureReplyReview(email);
	await client()("/turns", 202, {
		question: "Draft a reply to this message.",
		context: { kind: "email", workflow: "email_reply", id: email },
		idempotency_key: randomUUID(),
	});
	const { claim_id } = await claim(credential);
	await call(credential, claim_id, "read_mail", { activity_id: email });
	const source = `email:${email}`;
	const answer = {
		kind: "answer",
		text: "Review the reply.",
		sources: [source],
		proposal: {
			kind: "reply_draft",
			source,
			subject: "Re: Plan",
			body: "Would Thursday work?",
			basis: {
				reason: "They asked when we can meet.",
				evidence: [{ kind: "email", id: email }],
			},
		},
	};
	assert.ok(!(await validateClaimAnswer(claim_id, answer)).isError);
	await db.query(`begin; set local engine.job='old_system';
		delete from email_mailbox where activity_id='${email}' and user_id='${owner}';
		commit;`);
	const result = await validateClaimAnswer(claim_id, answer);
	assert.ok(result.isError);
	assert.deepEqual(JSON.parse(result.content[0]?.text ?? "null"), {
		status: 422,
		error: "reply_evidence_unavailable",
	});
});

test("the prepared reply, exact role citation and receipt recheck current access", async () => {
	await installDocPublication();
	const send = client();
	const credential = await issue(owner);
	const thread = randomUUID();
	const email = await replyEmail(thread);
	const threadEntry = await replyEmail(thread);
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
	const validation = await validateClaimAnswer(claim_id, answer);
	assert.ok(!validation.isError, JSON.stringify(validation));
	const completed = await finish(answer);
	assert.equal(completed.status, 204, await completed.text());
	const proposed = turnProjection.parse((await send("/turns", 200, ask)).turn);
	assert.equal(proposed.why_doc_acted.outcome.kind, "proposed");
	assert.equal(proposed.why_doc_acted.reason, answer.proposal.basis.reason);
	assert.ok(!JSON.stringify(proposed).includes("basis"));
	const original = (
		await db.query("select answer from doc_turn where id = $1", [
			queued.turn.id,
		])
	).rows[0]?.answer;
	const replaceAnswer = (answer: unknown) =>
		db.query("update doc_turn set answer = $2 where id = $1", [
			queued.turn.id,
			answer,
		]);
	try {
		for (const ontology_observed of [
			[
				{
					definition: pin,
					binding: {
						kind: "path",
						path: "deal_properties",
						start: deal.id,
						targets: [],
					},
				},
			],
			undefined,
			[],
			[{}],
			original.ontology_observed.filter(
				({ definition }: { definition: { kind: string } }) =>
					definition.kind !== "relationship",
			),
		]) {
			await replaceAnswer({ ...original, ontology_observed });
			const hidden = turnProjection.parse(
				(await send("/turns", 200, ask)).turn,
			);
			assert.equal(hidden.answer.text, null);
			assert.equal(hidden.why_doc_acted.reason, null);
			assert.ok(!JSON.stringify(hidden).includes("deal_client"));
		}
		await replaceAnswer({
			...original,
			sources: original.sources.filter(
				({ definition }: { definition?: unknown }) => !definition,
			),
			ontology_observed: undefined,
		});
		assert.equal(
			turnProjection.parse((await send("/turns", 200, ask)).turn).why_doc_acted
				.reason,
			null,
		);
	} finally {
		await replaceAnswer(original);
	}
	const path = `/turns/${queued.turn.id}/confirmation` as const;
	const edits = {
		idempotency_key: randomUUID(),
		edits: { subject: "Example edited subject" },
	};
	const {
		rows: [observations],
	} = await db.query("select share_sources from doc_turn where id = $1", [
		queued.turn.id,
	]);
	assert.ok(
		observations?.share_sources.some(
			({ id }: { id: string }) => id === threadEntry,
		),
	);
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		delete from email_mailbox using stamp where activity_id = $1 and user_id = $2`,
		[threadEntry, owner],
	);
	assert.equal(
		turnProjection.parse((await send("/turns", 200, ask)).turn).answer.text,
		null,
	);
	await send(path, 404, edits);
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into email_mailbox select $1, $2 from stamp`,
		[threadEntry, owner],
	);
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

test("a searched email cited beside a mapped role reads back only for its mailbox owner", async () => {
	await installDocPublication();
	const send = client();
	const credential = await issue(owner);
	const email = randomUUID();
	const subject = `Example searched mail ${email}`;
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true)),
		a as (insert into activity (id, kind, happened_at) select $1::uuid, 'email', now() from stamp returning id),
		mail as (insert into email (activity_id, message_id, sender, subject, body)
			select id, id || '@example.test', 'sender@example.test', $2, 'The site visit moved to Friday.'
			from a returning activity_id),
		mailbox as (insert into email_mailbox select activity_id, $3::uuid from mail)
		insert into activity_about (activity_id, party_id) select activity_id, $3 from mail`,
		[email, subject, owner],
	);
	const { ref: deal } = await sharedDeal("Example searched mail deal");
	const party = await exampleClient("Example searched mail client");
	await db.query(
		`with stamp as (select set_config('engine.user_id', $1, true))
		insert into deal_party (deal_id, party_id, role) select $2, $3, 'client' from stamp`,
		[owner, deal.id, party],
	);
	const ask = {
		question: "When is the site visit?",
		idempotency_key: randomUUID(),
	};
	const queued = await send("/turns", 202, ask);
	const { claim_id } = await claim(credential);
	const read = (name: string, args: object) =>
		call(credential, claim_id, name, args);
	const emailSource = `email:${email}`;
	const dealSource = `deal:${deal.id}`;
	assert.partialDeepStrictEqual(await read("search_mail", { query: subject }), [
		{ source: emailSource },
	]);
	await read("read_mail", { activity_id: email });
	await read("find", { kind: "deal", query: deal.id });
	const pin = z
		.object({ path_evidence: z.array(definitionIdentity) })
		.parse(await read("read", { source: dealSource, paths: ["deal_client"] }))
		.path_evidence.find(({ key }) => key === "deal_client");
	assert.ok(pin);
	const reply = await opinionTool(credential, claim_id, "propose_save", {
		kind: "reply_draft",
		source: emailSource,
		subject: "Example reply subject",
		body: "Example reply body.",
		basis: {
			reason: "The message moves the site visit.",
			evidence: [{ kind: "email", id: email }],
		},
	});
	assert.ok(reply.isError, JSON.stringify(reply));
	const answer = {
		kind: "answer",
		text: "Example searched mail answer marker.",
		sources: [emailSource, dealSource, pin],
		proposal: null,
	};
	const completed = await complete(credential, {
		claim_id,
		kind: "answered",
		answer,
	});
	assert.equal(completed.status, 204, await completed.text());
	assert.equal(
		answerShape.parse((await send("/turns", 200, ask)).turn.answer).text,
		answer.text,
	);
	const review = await send(sharePreview(queued.conversation_id), 200, {
		recipient_user_id: other,
	});
	assert.deepEqual(review.turns, []);
	assert.equal(review.withheld_turn_count, 1);
	assert.ok(!JSON.stringify(review).includes(answer.text));
});

test("one mapped read keeps ordinary deal facts and each asserted role matches its own relationship", async () => {
	await installDocPublication();
	const send = client();
	const credential = await issue(owner);
	const dealName = "Example tour site";
	const { ref: deal } = await sharedDeal(dealName);
	const clientId = await exampleClient("Dr. Example tenant");
	const agentId = randomUUID();
	const activity = randomUUID();
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into role (slug, label) values ('listing_agent', 'Listing agent') on conflict do nothing;
		insert into party (id, kind, name) values ('${agentId}', 'person', 'Example broker');
		insert into deal_party (deal_id, party_id, role) values
			('${deal.id}', '${clientId}', 'client'), ('${deal.id}', '${agentId}', 'listing_agent');
		insert into activity (id, kind, happened_at, summary)
		values ('${activity}', 'note', now(), 'Example tour recap');
		insert into activity_about (activity_id, deal_id) values ('${activity}', '${deal.id}');
		commit;
	`);
	const queued = await send("/turns", 202, {
		question: "Who is the client and who is the listing agent?",
		idempotency_key: randomUUID(),
	});
	const { claim_id } = await claim(credential);
	const source = `deal:${deal.id}`;
	await call(credential, claim_id, "find", { kind: "deal", query: deal.id });
	const selected = z
		.object({
			client: z.object({ id: z.guid() }),
			listing_agents: z.array(z.object({ id: z.guid() })),
			path_evidence: z.array(definitionIdentity),
			name: z.string(),
			brokerage_context: z.object({}),
			activity: z.array(z.object({ summary: z.string() })),
		})
		.parse(
			await call(credential, claim_id, "read", {
				source,
				paths: ["deal_client", "deal_listing_agents"],
			}),
		);
	assert.equal(selected.name, dealName);
	assert.equal(selected.client.id, clientId);
	assert.deepEqual(selected.listing_agents, [{ id: agentId }]);
	assert.deepEqual(selected.activity, [{ summary: "Example tour recap" }]);
	assert.equal(
		(
			await db.query(
				"select claim_state ->> 'reads' as reads from doc_turn where id = $1",
				[queued.turn.id],
			)
		).rows[0]?.reads,
		"2",
	);

	const answer = (text: string) => ({
		kind: "answer",
		text,
		sources: [source, ...selected.path_evidence],
		proposal: null,
	});
	const validate = (candidate: object) =>
		validateClaimAnswer(claim_id, candidate);
	const finish = (candidate: object) =>
		complete(credential, { claim_id, kind: "answered", answer: candidate });
	const ordinary = answer(
		`The client for ${dealName} is Dr. Example tenant. ${dealName}'s listing agent is Example broker.`,
	);
	for (const wrong of [
		{
			...answer(`Example broker is the client for ${dealName}.`),
			sources: [source],
		},
		{
			...ordinary,
			sources: [
				source,
				...selected.path_evidence.filter(({ key }) => key !== "deal_client"),
			],
		},
		{ ...ordinary, sources: selected.path_evidence },
		answer(
			`Example broker is the recorded client on ${dealName}. Dr. Example tenant is the listing agent on ${dealName}.`,
		),
		answer(`Example broker is the client for ${dealName}.`),
		answer(`Example broker is the **client** for ${dealName}.`),
		answer("Dr. Example tenant is the client on a different deal."),
	]) {
		assert.match(
			JSON.stringify(await validate(wrong)),
			/unmatched_path_result/,
		);
		const result = await finish(wrong);
		assert.equal(result.status, 422, await result.text());
	}
	const pair = answer(
		`- **Dr. Example tenant** is the recorded client on ${dealName}. Example broker is the listing agent on ${dealName}.`,
	);
	assert.ok(!(await validate(pair)).isError);
	assert.ok(!(await validate(ordinary)).isError);
	assert.equal((await finish(ordinary)).status, 204);
});

test("an empty listing agent path supports clarification without inventing a role holder", async () => {
	await installDocPublication();
	const dealName = "Example tour site without agent";
	const { ref: deal } = await sharedDeal(dealName);
	const clientId = await exampleClient("Example tour client");
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into deal_party (deal_id, party_id, role) select $1, $2, 'client' from stamp`,
		[deal.id, clientId],
	);
	const credential = await issue(owner);
	await client()("/turns", 202, {
		question: "Who is the listing agent?",
		idempotency_key: randomUUID(),
	});
	const { claim_id } = await claim(credential);
	const source = `deal:${deal.id}`;
	await call(credential, claim_id, "find", { kind: "deal", query: deal.id });
	const selected = z
		.object({
			listing_agents: z.array(z.unknown()),
			path_evidence: z.array(definitionIdentity),
		})
		.parse(
			await call(credential, claim_id, "read", {
				source,
				paths: ["deal_listing_agents"],
			}),
		);
	assert.deepEqual(selected.listing_agents, []);
	const clarification = (holder: string) => ({
		kind: "clarification",
		text: `The listing agent for ${dealName} is ${holder}. Who should I contact?`,
		sources: [source, ...selected.path_evidence],
		proposal: null,
	});
	const finish = (holder: string) =>
		complete(credential, {
			claim_id,
			kind: "answered",
			answer: clarification(holder),
		});
	const invented = await finish("Example broker");
	assert.equal(invented.status, 422, await invented.text());
	for (const absent of [
		"not listed",
		"unrecorded",
		"unassigned",
		"blank",
		"none",
	]) {
		const ok = await validateClaimAnswer(claim_id, clarification(absent));
		assert.ok(!ok.isError, JSON.stringify(ok));
	}
	const newAgent = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into role (slug, label) values ('listing_agent', 'Listing agent') on conflict do nothing;
		insert into party (id, kind, name) values ('${newAgent}', 'person', 'Example late agent');
		insert into deal_party (deal_id, party_id, role) values ('${deal.id}', '${newAgent}', 'listing_agent');
		commit;`);
	assert.equal((await finish("unknown")).status, 422);
	await db.query(`begin; set local engine.job = 'old_system';
		delete from deal_party where deal_id = '${deal.id}' and party_id = '${newAgent}'; commit;`);
	const unknown = await finish("unknown");
	assert.equal(unknown.status, 204, await unknown.text());
});

test("a saved proposal cannot use a client relationship removed before confirmation", async () => {
	await installDocPublication();
	const send = client();
	const credential = await issue(owner);
	const { ref: deal } = await sharedDeal("Example note deal");
	const clientId = await exampleClient("Example note client");
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal_party (deal_id, party_id, role) values ('${deal.id}', '${clientId}', 'client');
		commit;`);
	const queued = await send("/turns", 202, {
		question: "Note the current client.",
		idempotency_key: randomUUID(),
	});
	const { claim_id } = await claim(credential);
	const source = `deal:${deal.id}`;
	await call(credential, claim_id, "find", { kind: "deal", query: deal.id });
	const { path_evidence } = mappedResult.parse(
		await call(credential, claim_id, "read", {
			source,
			paths: ["deal_client"],
		}),
	);
	const result = await complete(credential, {
		claim_id,
		kind: "answered",
		answer: {
			kind: "answer",
			text: "Proposed a note about the recorded client.",
			sources: [source, ...path_evidence],
			proposal: {
				kind: "note",
				source,
				text: "Example note client requested a tour.",
			},
		},
	});
	assert.equal(result.status, 204, await result.text());
	await db.query(`begin; set local engine.job = 'old_system';
		delete from deal_party where deal_id = '${deal.id}' and role = 'client'; commit;`);
	const edits = { idempotency_key: randomUUID(), edits: {} };
	await send(`/turns/${queued.turn.id}/confirmation`, 404, edits);
	assert.equal(
		(
			await db.query("select from save_receipt where idempotency_key = $1", [
				edits.idempotency_key,
			])
		).rowCount,
		0,
	);
});

test("metric text and chart points keep both Local Deals scopes under a single pin", async () => {
	await installDocPublication();
	const { ref: deal } = await sharedDeal("Example scoped deal");
	const clientId = await exampleClient("Example scoped client");
	await db.query(`begin; set local engine.job = 'old_system';
		insert into phase (slug, label) values ('Research', 'Research') on conflict do nothing;
		insert into deal_phase_change (deal_id, phase, happened_at) values ('${deal.id}', 'Research', now());
		insert into deal_party (deal_id, party_id, role) values ('${deal.id}', '${clientId}', 'client');
		commit;`);
	const credential = await issue(owner);
	await client()("/turns", 202, {
		question: "Compare two Local Deals scopes.",
		idempotency_key: randomUUID(),
	});
	const { claim_id } = await claim(credential);
	const localResult = countResult.extend({ surface: z.literal("local_deals") });
	const read = async (owner: string, shortcut: string) =>
		localResult.parse(
			await call(credential, claim_id, "read_metric", {
				key: "open_deals",
				scope: { surface: "local_deals", owner, shortcut },
			}),
		);
	const first = await read("dell", "all");
	const second = await read("joe", "no-next-step");
	assert.deepEqual([first.count, first.parked_count], [1, 0]);
	assert.notEqual(first.count, second.count);
	assert.deepEqual(first.definition_pin, second.definition_pin);
	const firstScope = "Local Deals (owner dell, shortcut all)";
	const secondScope = "Local Deals (owner joe, shortcut no-next-step)";
	const statement = (label: string, result: typeof first) =>
		`${label} has ${result.count} open ${result.count === 1 ? "deal" : "deals"} and ${result.parked_count} parked ${result.parked_count === 1 ? "deal" : "deals"} on ${result.business_day}.`;
	assert.equal(`${first.statement}.`, statement(firstScope, first));
	const candidate = {
		kind: "answer",
		text: `${statement(firstScope, first)} ${statement(secondScope, second)}`,
		sources: [first.definition_pin],
		visuals: [
			{
				kind: "chart",
				title: "Open and parked deals",
				chart: "bar",
				unit: "deals",
				points: [
					{
						label: firstScope,
						value: first.count,
						sources: [first.definition_pin],
					},
					{
						label: `${firstScope} parked`,
						value: first.parked_count,
						sources: [first.definition_pin],
					},
					{
						label: secondScope,
						value: second.count,
						sources: [second.definition_pin],
					},
				],
			},
		],
	};
	for (const text of [
		candidate.text.replace("owner dell", "owner joe"),
		candidate.text.replace("shortcut all", "shortcut flagged"),
		candidate.text.replace(first.business_day, "2001-01-01"),
		`${candidate.text} Home has **999** open deals.`,
		`${candidate.text} Another 999 parked deals.`,
	]) {
		const refused = await validateClaimAnswer(claim_id, {
			...candidate,
			text,
			visuals: undefined,
		});
		assert.match(JSON.stringify(refused), /unmatched_metric_result/);
	}
	const misplaced = structuredClone(candidate);
	const point = misplaced.visuals[0]?.points[0];
	assert.ok(point);
	point.value = first.parked_count;
	const validated = await validateClaimAnswer(claim_id, candidate);
	const wrongChart = await complete(credential, {
		claim_id,
		kind: "answered",
		answer: misplaced,
	});
	assert.deepEqual(
		[Boolean(validated.isError), wrongChart.status],
		[false, 422],
		JSON.stringify(validated),
	);
	const explicit = structuredClone(candidate);
	const openBar = explicit.visuals[0]?.points[0];
	assert.ok(openBar);
	openBar.label = `${firstScope} open`;
	const canonicalResult = await validateClaimAnswer(claim_id, explicit);
	assert.ok(!canonicalResult.isError, JSON.stringify(canonicalResult));
	const canonical = z
		.object({ visuals: z.array(z.unknown()) })
		.loose()
		.parse(canonicalResult.value);
	const result = await complete(credential, {
		claim_id,
		kind: "answered",
		answer: canonical,
	});
	assert.equal(result.status, 204, await result.text());
});

test("email-backed guidance fails closed when one supporting email is revoked", async () => {
	await installDocPublication();
	const { ref: deal } = await sharedDeal("Example guidance deal");
	const email = await replyEmail();
	const retainedEmail = await replyEmail();
	const guidance = randomUUID();
	const approve = () =>
		db.query(`
		begin;
		set local engine.user_id = '${owner}';
		insert into knowledge_item (id, kind) values ('${guidance}', 'doctrine');
		insert into knowledge_revision (item_id, version, title, notes)
		values ('${guidance}', 1, 'Example tour guidance', 'Offer a second tour window.');
		insert into knowledge_revision_topic (item_id, version, topic) values ('${guidance}', 1, 'deal_follow_up');
		insert into knowledge_source (item_id, version, activity_id) values
			('${guidance}', 1, '${email}'), ('${guidance}', 1, '${retainedEmail}');
		update knowledge_revision set status = 'proposed' where item_id = '${guidance}';
		update knowledge_revision set status = 'approved', effective_on = knowledge_business_day(),
			last_checked_on = knowledge_business_day(), approved_by_user_id = '${owner}', approved_at = now()
		where item_id = '${guidance}';
		commit;
	`);
	await approveOnSharedMail(db, email, () =>
		approveOnSharedMail(db, retainedEmail, approve),
	);
	const send = client();
	const credential = await issue(owner);
	const openClaim = async () => {
		const queued = await send("/turns", 202, {
			question: "What guidance applies to this deal?",
			context: { kind: "deal", id: deal.id, workflow: "deal_follow_up" },
			idempotency_key: randomUUID(),
		});
		const { claim_id } = await claim(credential);
		const source = `deal:${deal.id}`;
		await call(credential, claim_id, "read", { source });
		const result = z
			.object({
				path_evidence: z.array(definitionIdentity),
				guidance: z.array(z.object({ item_id: z.guid(), version: z.number() })),
			})
			.parse(
				await call(credential, claim_id, "read_guidance", {
					topic: "deal_follow_up",
					deal_id: deal.id,
				}),
			);
		assert.ok(result.guidance.some(({ item_id }) => item_id === guidance));
		const pin = result.path_evidence.find(
			({ key }) => key === "deal_follow_up_guidance",
		);
		assert.ok(pin);
		return {
			queued,
			claim_id,
			pin,
			answer: {
				kind: "answer",
				text: "The guidance suggests offering a second tour window.",
				sources: [
					source,
					{ ref: { kind: "knowledge", id: guidance }, version: 1 },
					pin,
				],
				proposal: null,
			},
		};
	};
	const allowed = await openClaim();
	assert.ok(
		!(await validateClaimAnswer(allowed.claim_id, allowed.answer)).isError,
	);
	assert.equal(
		(
			await complete(credential, {
				claim_id: allowed.claim_id,
				kind: "answered",
				answer: allowed.answer,
			})
		).status,
		204,
	);
	const { id } = allowed.queued.turn;
	const { release_key, kind, key, version } = allowed.pin;
	const endpoint = `/turns/${id}/ontology/${release_key}/${kind}/${key}/${version}`;
	assert.equal((await docClientRequest()(endpoint)).status, 200);
	const denied = await openClaim();
	await db.query(`begin; set local engine.job = 'old_system';
		delete from email_mailbox where activity_id = '${email}' and user_id = '${owner}';
		commit;`);
	const result = await validateClaimAnswer(denied.claim_id, denied.answer);
	const historyStatus = (await docClientRequest()(endpoint)).status;
	assert.deepEqual([Boolean(result.isError), historyStatus], [true, 404]);
	await db.query("begin; set local role engine_reader");
	try {
		await assert.rejects(db.query("select id from next.activity limit 1"), {
			code: "42501",
		});
	} finally {
		await db.query("rollback");
	}
});

test("a restricted record skill claim advertises only its registered reads", async () => {
	await installDocPublication();
	const { ref: deal } = await sharedDeal("Example skill deal");
	const send = client();
	const credential = await issue(owner);
	const session = await send(
		`/skill-sessions/deal/${deal.id}/requirement_email`,
		200,
		{
			idempotency_key: randomUUID(),
		},
	);
	assert.ok(session.conversation_id);
	const claimed = await claim(credential);
	assert.equal(claimed.conversation_id, session.conversation_id);
	assert.equal(Object.hasOwn(claimed, "ontology_publication"), false);
	const response = await mac.request(
		"/mcp",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${credential}`,
				"Doc-Claim-Id": claimed.claim_id,
				"Content-Type": "application/json",
				Accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		},
		{ DATABASE_WRITER: { connectionString }, DATABASE: { connectionString } },
	);
	assert.equal(response.status, 200);
	const {
		result: { tools },
	} = z
		.object({
			result: z.object({
				tools: z.array(
					z.object({
						name: z.string(),
						inputSchema: z.object({
							properties: z.record(z.string(), z.unknown()).optional(),
						}),
					}),
				),
			}),
		})
		.parse(await response.json());
	assert.ok(
		!tools.some(
			({ name }) => name === "read_metric" || name === "read_guidance",
		),
	);
	const read = tools.find(({ name }) => name === "read");
	assert.ok(read?.inputSchema.properties?.source);
	assert.equal(read.inputSchema.properties.paths, undefined);
	const {
		rows: [saved],
	} = await db.query(
		"select claim_state -> 'ontology_publication' as publication from doc_turn where id = $1",
		[claimed.turn.id],
	);
	assert.equal(saved?.publication, null);
});

test("an existing shared prefix rechecks cited mail for exact review and canonical copy access", async () => {
	const sender = client();
	const recipient = client("dell");
	const credential = await issue(owner);
	const thread = randomUUID();
	const email = await replyEmail(thread);
	const observed = await replyEmail(thread);
	await db.query(
		`with stamp as (select set_config('engine.job', 'old_system', true))
		insert into email_mailbox select activity_id, $1 from email cross join stamp where activity_id in ($2, $3)`,
		[other, email, observed],
	);
	await fixtureReplyReview(email);
	const ask = async (question: string, conversation_id?: string) => {
		const queued = await sender("/turns", 202, {
			question,
			conversation_id,
			idempotency_key: randomUUID(),
		});
		const { claim_id } = await claim(credential);
		return { ...queued, claim_id };
	};
	const finish = async (
		claim_id: string,
		text: string,
		sources: string[] = [],
	) => {
		const result = await complete(credential, {
			claim_id,
			kind: "answered",
			answer: { kind: "answer", text, sources, proposal: null },
		});
		assert.equal(result.status, 204, await result.text());
	};
	const prefix = await ask("How can I plan a meeting?");
	await finish(prefix.claim_id, "Choose two available times.");
	const cited = await ask("What does the email ask?", prefix.conversation_id);
	const seen = await call(credential, cited.claim_id, "read_mail", {
		activity_id: email,
	});
	assert.match(JSON.stringify(seen), new RegExp(observed));
	await finish(cited.claim_id, "The example email asks about meeting times.", [
		`email:${email}`,
	]);
	const later = await ask("What else can I do?", prefix.conversation_id);
	await finish(later.claim_id, "Keep a calendar note.");
	const previewPath = sharePreview(prefix.conversation_id);
	const review = await sender(previewPath, 200, { recipient_user_id: other });
	assert.equal(review.turns.length, 3);
	const { share_id } = await sender(
		`/conversations/${prefix.conversation_id}/shares`,
		201,
		{
			recipient_user_id: other,
			review_token: review.review_token,
		},
	);
	const read = () => recipient(`/shares/${share_id}`, 200);
	const assertShortened = async () => {
		const view = await read();
		assert.deepEqual(
			view.turns.map(({ id }) => id),
			[prefix.turn.id],
		);
		assert.equal(view.withheld_turn_count, 2);
		assert.ok(!JSON.stringify(view).includes(email));
	};
	const original = await read();
	assert.equal(original.turns.length, 3);
	// Thread entries with access to the mailbox need no review of their own.
	assert.equal(
		(await db.query("select from proposal where activity_id = $1", [observed]))
			.rowCount,
		0,
	);
	await db.query("begin; set local engine.job = 'old_system';");
	try {
		await db.query("delete from proposal where activity_id = $1", [email]);
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
	await assertShortened();
	await fixtureReplyReview(email);
	assert.equal((await read()).turns.length, 3);

	const copy = randomUUID();
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into activity (id, kind, happened_at)
		select '${copy}', kind, happened_at from activity where id = '${email}';
		insert into email (activity_id, conversation_id, sender, subject, body, imported, authored, history)
		select '${copy}', conversation_id, sender, subject, body, true, body, ''
		from email where activity_id = '${email}';
		insert into email_mailbox values ('${copy}', '${other}');
		insert into activity_about (activity_id, party_id) values ('${copy}', '${other}');
		commit;
	`);
	assert.equal(
		(
			await db.query(
				"select from email_mailbox where activity_id = $1 and user_id = $2",
				[email, other],
			)
		).rowCount,
		1,
	);
	await assertShortened();
	await recipient(`/shares/${share_id}/continue`, 409, {
		review_token: original.review_token,
	});
});

test("a deal path checks all recorded activity in one target query", async (t) => {
	const { ref: deal } = await sharedDeal("Example activity path");
	const first = randomUUID();
	const second = randomUUID();
	const email = await replyEmail();
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into activity (id, kind, happened_at) values
			('${first}', 'note', now()), ('${second}', 'note', now());
		insert into activity_about (activity_id, deal_id) values
			('${first}', '${deal.id}'), ('${second}', '${deal.id}'), ('${email}', '${deal.id}');
		commit;`);

	await nextPartnerRead(connectionString, "joe", async (tx) => {
		const query = t.mock.method(pg.Client.prototype, "query");
		const check = async (...ids: string[]) => {
			query.mock.resetCalls();
			const allowed = await canReadOntologyBinding(tx, {
				kind: "path",
				path: "deal_recent_activity",
				start: deal.id,
				targets: ids.map((id) => ({ id })),
			});
			return { allowed, queries: query.mock.callCount() };
		};
		assert.deepEqual(await check(), { allowed: true, queries: 1 });
		assert.deepEqual(await check(first), { allowed: true, queries: 2 });
		assert.deepEqual(await check(first, second), { allowed: true, queries: 2 });
		assert.deepEqual(await check(first, randomUUID()), {
			allowed: false,
			queries: 2,
		});
		assert.deepEqual(await check(email, second), {
			allowed: false,
			queries: 2,
		});
	});
});
