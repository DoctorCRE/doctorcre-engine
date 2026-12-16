import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test as nodeTest, type TestContext } from "node:test";
import {
	type DocWorkingState,
	projectDocWorkingState,
} from "./doc-continuity.ts";
import { withDocLink } from "./doc-link.ts";
import { docLinkPromptBoundary } from "./doc-prompt.ts";
import {
	claim,
	cleanup,
	client,
	db,
	deal,
	env,
	foreignMail,
	issue,
	mail,
	other,
	owner,
	sameNameDeal,
	send,
	setup,
	tool,
} from "./test-doc-mcp.ts";
import worker from "./worker.ts";

function test(name: string, run: (t: TestContext) => Promise<void>) {
	nodeTest(name, async (t) => {
		t.after(cleanup);
		await setup();
		await run(t);
	});
}

const dealKey = `deal:${deal}`;
const missingRead = { status: 422, error: "follow_up_requires_read" };
const answer = (sources: string[]) => ({
	kind: "answer",
	text: "Here are the synthetic facts.",
	sources,
});

function result(
	credential: string,
	claimId: string,
	body: object,
	boundary = docLinkPromptBoundary,
) {
	return worker.request(
		"/api/engine/doc/link/result",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${credential}`,
				"Content-Type": "application/json",
				"Doc-Link-Prompt-Boundary": boundary,
			},
			body: JSON.stringify({ claim_id: claimId, ...body }),
		},
		env(),
	);
}

async function continuityClaim({
	context = null,
	required = [],
	stale = [],
	credential,
}: {
	context?: object | null;
	required?: string[];
	stale?: string[];
	credential?: string;
} = {}) {
	const id = await claim(owner, context);
	await db.query(
		"update doc_turn set share_sources = '[]', claim_state = claim_state || $2::jsonb where claim_id = $1",
		[
			id,
			JSON.stringify({
				knowledge_reads: 0,
				...(credential && { provider: "codex", prompt_released: false }),
				continuity: {
					working_state: null,
					required_refs: required,
					stale_refs: stale,
					inherited: [],
					evidence: { observed: [], verified: [], covered_reads: 0 },
					...(credential && {
						native: {
							provider: "codex",
							link_hash: createHash("sha256").update(credential).digest("hex"),
							prompt_boundary: docLinkPromptBoundary,
							fallback_sources: [],
						},
					}),
				},
			}),
		],
	);
	return id;
}

test("Gate 0 shares its refusal across MCP and Link and accepts a relevant in-claim correction", async () => {
	const { credential } = await issue(owner);
	const id = await continuityClaim({
		context: { kind: "deal", id: deal },
		required: [dealKey],
	});
	const request = send(credential, id);
	const completion = (sources: string[]) =>
		result(credential, id, { kind: "answered", answer: answer(sources) });

	assert.deepEqual(
		JSON.parse(await tool(request, "validate_answer", answer([]), true)),
		missingRead,
	);
	const first = await completion([]);
	assert.equal(first.status, 422);
	assert.deepEqual(await first.json(), missingRead);

	const pending = await db.query(
		"select state, answer, working_state from doc_turn where claim_id = $1",
		[id],
	);
	assert.deepEqual(pending.rows, [
		{ state: "working", answer: null, working_state: null },
	]);

	await tool(request, "find", { query: deal, kind: "deal" });
	await tool(request, "read", { source: dealKey });
	assert.partialDeepStrictEqual(
		await tool(request, "validate_answer", answer([dealKey])),
		{
			kind: "answer",
			sources: [{ ref: { kind: "deal", id: deal } }],
		},
	);
	assert.equal((await completion([dealKey])).status, 204);
	assert.equal((await completion([dealKey])).status, 404);
});

test("Gate 0 requires the explicit deal even after a stale knowledge correction", async () => {
	const { credential } = await issue(owner);
	const item = randomUUID();
	await db.query("begin");
	await db.query("select set_config('engine.user_id', $1, true)", [owner]);
	await db.query(
		"insert into knowledge_item (id, kind) values ($1, 'doctrine')",
		[item],
	);
	await db.query(
		"insert into knowledge_revision (item_id, version, title, notes) values ($1, 1, 'Synthetic rule', 'Synthetic wording')",
		[item],
	);
	await db.query(
		"insert into knowledge_source (item_id, version, locator) values ($1, 1, 'Synthetic source')",
		[item],
	);
	await db.query(
		"insert into knowledge_revision_topic (item_id, version, topic) values ($1, 1, 'negotiation')",
		[item],
	);
	await db.query(
		"select decide_knowledge_revision($1, 1, 'draft', 'proposed')",
		[item],
	);
	await db.query(
		"select decide_knowledge_revision($1, 1, 'proposed', 'approved', knowledge_business_day(), knowledge_business_day())",
		[item],
	);
	await db.query("commit");

	const id = await continuityClaim({
		context: { kind: "deal", id: deal },
		required: [dealKey],
		stale: [`knowledge:${item}`],
	});
	const request = send(credential, id);
	assert.partialDeepStrictEqual(
		await tool(request, "read_knowledge_items", { item_ids: [item] }),
		{
			items: [{ item_id: item, version: 1 }],
		},
	);
	const candidate = answer([`knowledge:${item}:1`]);
	assert.deepEqual(
		JSON.parse(await tool(request, "validate_answer", candidate, true)),
		missingRead,
	);
	const refused = await result(credential, id, {
		kind: "answered",
		answer: candidate,
	});
	assert.equal(refused.status, 422);
	assert.deepEqual(await refused.json(), missingRead);
	await tool(request, "find", { query: deal, kind: "deal" });
	await tool(request, "read", { source: dealKey });
	assert.partialDeepStrictEqual(
		await tool(request, "validate_answer", answer([dealKey])),
		{ kind: "answer" },
	);
	assert.equal(
		(
			await result(credential, id, {
				kind: "answered",
				answer: answer([dealKey]),
			})
		).status,
		204,
	);
});

test("Gate 0 covers stale refs, permits general answers, and exposes no inaccessible keys", async () => {
	const { credential } = await issue(owner);
	const id = await continuityClaim({ stale: [`email:${foreignMail}`] });
	const request = send(credential, id);
	assert.equal(
		await tool(request, "read_mail", { activity_id: foreignMail }),
		null,
	);
	assert.deepEqual(
		JSON.parse(await tool(request, "validate_answer", answer([]), true)),
		missingRead,
	);
	const refused = await result(credential, id, {
		kind: "answered",
		answer: answer([]),
	});
	assert.equal(refused.status, 422);
	assert.deepEqual(await refused.json(), missingRead);
	const {
		rows: [turn],
	} = await db.query(
		"select claim_state->'continuity'->'evidence' as evidence from doc_turn where claim_id = $1",
		[id],
	);
	assert.deepEqual(turn?.evidence, {
		covered_reads: 1,
		observed: [],
		verified: [],
	});
	await tool(request, "find", { query: sameNameDeal, kind: "deal" });
	const unrelated = [`deal:${sameNameDeal}`];
	assert.deepEqual(
		JSON.parse(await tool(request, "validate_answer", answer(unrelated), true)),
		missingRead,
	);
	const second = await result(credential, id, {
		kind: "answered",
		answer: answer(unrelated),
	});
	assert.equal(second.status, 422);
	assert.deepEqual(await second.json(), missingRead);
	assert.equal((await result(credential, id, { kind: "failed" })).status, 204);
	assert.equal(
		(await result(credential, id, { kind: "answered", answer: answer([]) }))
			.status,
		404,
	);

	const general = await continuityClaim();
	const generalRequest = send(credential, general);
	assert.partialDeepStrictEqual(
		await tool(generalRequest, "validate_answer", answer([])),
		{ kind: "answer", sources: [] },
	);
	assert.equal(
		(
			await result(credential, general, {
				kind: "answered",
				answer: answer([]),
			})
		).status,
		204,
	);
});

test("a native result freezes read-time markers and remembers exact returned mail thread members", async () => {
	const { credential } = await issue(owner);
	const {
		rows: [reader],
	} = await db.query(
		"select has_table_privilege('engine_reader', 'next.doc_email_draft', 'select') as can_read_drafts",
	);
	assert.equal(reader?.can_read_drafts, false);
	await db.query("begin; set local engine.job = 'old_system'");
	await db.query(
		"insert into email_mailbox (activity_id, user_id) values ($1, $2)",
		[foreignMail, owner],
	);
	await db.query("commit");
	const id = await continuityClaim({ credential });
	const request = send(credential, id);
	assert.equal((await result(credential, id, { kind: "started" })).status, 204);
	await tool(request, "find", { query: deal, kind: "deal" });
	await tool(request, "read", { source: dealKey });
	const email = await tool(request, "read_mail", { activity_id: mail });
	assert.ok(
		email.other_messages.some(
			({ activity_id }: { activity_id: string }) => activity_id === foreignMail,
		),
	);

	const {
		rows: [before],
	} = await db.query(
		"select id, claim_state from doc_turn where claim_id = $1",
		[id],
	);
	const { evidence } = before.claim_state.continuity;
	assert.equal(evidence.covered_reads, 3);
	assert.equal(evidence.incomplete, undefined);
	assert.equal(before.claim_state.sources[`email:${foreignMail}`], undefined);
	assert.ok(
		evidence.observed.some(
			(ref: { kind: string; id: string }) =>
				ref.kind === "email" && ref.id === foreignMail,
		),
	);
	const key = (ref: { kind: string; id: string }) => `${ref.kind}:${ref.id}`;
	const markers = new Map(
		evidence.verified.map(
			(pin: { kind: string; id: string; revision: object }) => [
				key(pin),
				pin.revision,
			],
		),
	);
	assert.match(JSON.stringify(markers.get(dealKey)), /change_sha256/);
	assert.match(
		JSON.stringify(markers.get(`email:${foreignMail}`)),
		/change_sha256/,
	);
	assert.ok(
		evidence.verified.some(
			({ kind }: { kind: string }) => kind === "activity_link",
		),
	);

	await db.query("begin; set local engine.job = 'old_system'");
	await db.query(
		"update deal set name = 'Synthetic Changed Deal' where id = $1",
		[deal],
	);
	await db.query("commit");
	assert.equal(
		(
			await result(credential, id, {
				kind: "answered",
				provider: "codex",
				native_session_id: "synthetic-thread-1",
				answer: answer([dealKey]),
			})
		).status,
		204,
	);

	const {
		rows: [saved],
	} = await db.query(
		"select working_state, native_session_id, observed_sources from doc_turn join doc_provider_thread on last_synced_turn_id = doc_turn.id where doc_turn.id = $1",
		[before.id],
	);
	assert.equal(saved?.native_session_id, "synthetic-thread-1");
	assert.ok(
		saved.observed_sources.some(
			(ref: { kind: string; id: string }) =>
				ref.kind === "email" && ref.id === foreignMail,
		),
	);
	assert.deepEqual(
		saved.working_state.verified_refs.find(
			(pin: { kind: string; id: string }) => key(pin) === dealKey,
		).revision,
		markers.get(dealKey),
	);
});

test("Link authorizes one same-claim cold retry only before prompt or MCP tool use", async () => {
	const { credential } = await issue(owner);
	const otherLink = await issue(other);
	const session = "synthetic-native-resume";
	const retry = {
		kind: "retry_fresh",
		native_session_id: session,
	};
	async function resumeClaim() {
		const id = await continuityClaim({ credential });
		await db.query(
			"update doc_turn set claim_state = jsonb_set(claim_state, '{continuity,native,reuse}', jsonb_build_object('mode', 'resume', 'conversation_id', conversation_id, 'native_session_id', $2::text)) where claim_id = $1",
			[id, session],
		);
		return id;
	}

	const id = await resumeClaim();
	const load = () =>
		db.query(
			"select claim_until, claim_state->'reads' as reads from doc_turn where claim_id = $1",
			[id],
		);
	const before = await load();
	assert.equal((await result(otherLink.credential, id, retry)).status, 404);
	assert.equal((await result(credential, id, retry, "6")).status, 404);
	assert.equal(
		(await result(credential, id, { ...retry, native_session_id: "wrong" }))
			.status,
		404,
	);
	assert.equal((await result(credential, id, retry)).status, 204);
	assert.deepEqual((await load()).rows, before.rows);
	assert.equal((await result(credential, id, retry)).status, 404);

	const released = await resumeClaim();
	assert.equal(
		(await result(credential, released, { kind: "started" })).status,
		204,
	);
	assert.equal((await result(credential, released, retry)).status, 404);

	const consulted = await resumeClaim();
	await tool(send(credential, consulted), "validate_answer", answer([]));
	assert.equal((await result(credential, consulted, retry)).status, 404);
});

test("a native turn claimed before the prompt update can finish only on its original boundary", async () => {
	const { credential } = await issue(owner);
	const id = await continuityClaim({ credential });
	await db.query(
		`update doc_turn set claim_state = jsonb_set(claim_state, '{continuity,native,prompt_boundary}', '"6"') where claim_id = $1`,
		[id],
	);
	assert.equal(
		(await result(credential, id, { kind: "started" }, "6")).status,
		204,
	);
	const completion = {
		kind: "answered",
		provider: "codex",
		native_session_id: randomUUID(),
		answer: answer([]),
	};
	assert.equal((await result(credential, id, completion)).status, 422);
	assert.equal((await result(credential, id, completion, "6")).status, 204);
});

test("a Link without continuity capability receives the legacy claim shape at the current boundary", async () => {
	const { credential } = await issue(owner);
	await db.query(
		`with chat as (insert into doc_conversation (owner_user_id) values ($1) returning id)
		insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key,
			request_hash, question, state)
		select id, $1, 1, gen_random_uuid(), 'sample', 'Synthetic question', 'queued' from chat`,
		[owner],
	);
	const response = await worker.request(
		"/api/engine/doc/link/claim",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${credential}`,
				"Doc-Link-Readiness": "ready",
				"Doc-Link-Prompt-Boundary": docLinkPromptBoundary,
			},
		},
		env(),
	);
	assert.equal(response.status, 200);
	const work = await response.json<Record<string, unknown>>();
	assert.equal(work.kind, "turn");
	assert.deepEqual(work.history, []);
	for (const field of [
		"mode",
		"working_state",
		"stale_refs",
		"native_session_id",
		"delta_turns",
		"fallback_history",
	])
		assert.equal(Object.hasOwn(work, field), false, field);
});

test("an older Link gets fresh authorized history and the current boundary can resume natively", async () => {
	const { credential } = await issue(owner);
	const chat = randomUUID();
	const earlier = { ...answer([]), kind: "refusal", proposal: null };
	await db.query(
		"insert into doc_conversation (id, owner_user_id) values ($1, $2)",
		[chat, owner],
	);
	await db.query(
		`
		insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key, request_hash,
			question, state, answer, share_sources, continuity_sources_complete)
		values ($1, $2, 1, gen_random_uuid(), 'sample', 'Earlier question', 'answered', $3, '[]', true)
	`,
		[chat, owner, earlier],
	);
	const queue = async (position: number) =>
		db.query(
			`insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key,
			request_hash, question, state)
			values ($1, $2, $3, gen_random_uuid(), 'sample', 'Synthetic question', 'queued')`,
			[chat, owner, position],
		);
	const poll = async (boundary: string, work: string) => {
		const response = await worker.request(
			"/api/engine/doc/link/claim",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${credential}`,
					"Content-Type": "application/json",
					"Doc-Link-Prompt-Boundary": boundary,
					"Doc-Link-Backend": "claude",
					"Doc-Link-Readiness": "ready",
					"Doc-Link-Work-Readiness": '{"chat":"ready","mail":"ready"}',
					"Doc-Link-Work": work,
				},
				body: JSON.stringify({
					providers: [
						{
							provider: "claude",
							readiness: "ready",
							mail_readiness: "ready",
							resets_at: null,
							models: [],
						},
					],
				}),
			},
			env(),
		);
		assert.equal(
			response.status,
			200,
			response.ok
				? undefined
				: `Boundary ${boundary}: ${await response.text()}`,
		);
		return response.json<{
			claim_id: string;
			mode?: string;
			ephemeral?: boolean;
			history?: unknown;
			native_session_id?: string;
		}>();
	};
	const legacyWork =
		"judgment, email_split, introduction, lead_children, question_files";
	await queue(2);
	const legacy = await poll("4", legacyWork);
	assert.deepEqual(legacy.history, [
		{ question: "Earlier question", answer: earlier },
	]);
	for (const field of [
		"mode",
		"working_state",
		"stale_refs",
		"native_session_id",
		"delta_turns",
		"fallback_history",
	])
		assert.equal(Object.hasOwn(legacy, field), false, field);
	const settle = { kind: "answered", provider: "claude", answer: earlier };
	assert.equal(
		(await result(credential, legacy.claim_id, { kind: "started" }, "4"))
			.status,
		204,
	);
	assert.equal(
		(await result(credential, legacy.claim_id, settle, "4")).status,
		204,
	);

	const currentWork = `${legacyWork}, continuity`;
	let position = 3;
	for (const boundary of ["6", "7", "8", "9"]) {
		await queue(position++);
		const previous = await poll(boundary, currentWork);
		assert.equal(previous.mode, "fresh");
		assert.equal(previous.ephemeral, true);
		assert.equal(previous.native_session_id, undefined);
		const { claim_id } = previous;
		assert.equal(
			(await result(credential, claim_id, { kind: "started" }, boundary))
				.status,
			204,
		);
		assert.equal(
			(await result(credential, claim_id, settle, boundary)).status,
			204,
		);
	}
	await queue(position++);
	const current = await poll(docLinkPromptBoundary, currentWork);
	assert.equal(current.mode, "fresh");
	const latest = { question: "Synthetic question", answer: earlier };
	const history = [
		{ question: "Earlier question", answer: earlier },
		latest,
		latest,
		latest,
		latest,
		latest,
	];
	assert.deepEqual(current.history, history);
	const native_session_id = randomUUID();
	async function answerNatively(claim_id: string) {
		assert.equal(
			(await result(credential, claim_id, { kind: "started" })).status,
			204,
		);
		assert.equal(
			(await result(credential, claim_id, { ...settle, native_session_id }))
				.status,
			204,
		);
	}
	await answerNatively(current.claim_id);
	await queue(position++);
	const resumed = await poll(docLinkPromptBoundary, currentWork);
	assert.equal(resumed.mode, "resume");
	assert.equal(resumed.native_session_id, native_session_id);
	await answerNatively(resumed.claim_id);
	const stale = await db.query(
		"update doc_provider_thread set prompt_boundary = '8' where conversation_id = $1",
		[chat],
	);
	assert.equal(stale.rowCount, 1);
	await queue(position);
	const refreshed = await poll(docLinkPromptBoundary, currentWork);
	assert.equal(refreshed.mode, "fresh");
	assert.equal(refreshed.native_session_id, undefined);
	assert.deepEqual(refreshed.history, [...history, latest, latest]);
});

test("a deal tour captures its offer and disables reuse when auxiliary activity is unaccounted for", async () => {
	const { credential } = await issue(owner);
	const property = randomUUID();
	const offer = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into property (id, address) values ('${property}', '1 Synthetic Way');
		insert into deal_property (deal_id, property_id) values ('${deal}', '${property}');
		insert into offer (id, deal_id, property_id, round, from_party_id, from_role, offered_at, rent_per_sf_yr)
		values ('${offer}', '${deal}', '${property}', 1, '${client}', 'client', '2026-01-01', 24);
		commit;`);
	const id = await continuityClaim({
		context: { kind: "deal", id: deal, skill: "catch_me_up" },
		stale: [`offer:${offer}`],
	});
	const request = send(credential, id);
	assert.partialDeepStrictEqual(
		await tool(request, "read", { source: dealKey }),
		{
			last_offer: { id: offer },
		},
	);
	const {
		rows: [row],
	} = await db.query(
		"select claim_state->'continuity'->'evidence' as evidence from doc_turn where claim_id = $1",
		[id],
	);
	assert.equal(row.evidence.incomplete, true);
	assert.ok(
		row.evidence.observed.some(({ id }: { id: string }) => id === offer),
	);
	assert.match(
		row.evidence.verified.find(({ id }: { id: string }) => id === offer)
			.revision.change_sha256,
		/^[a-f0-9]{64}$/,
	);
	const stops = ["status", "last_offer", "late_work", "look_closely"].map(
		(kind) => ({
			kind,
			text: "Synthetic tour stop.",
			sources: [dealKey],
		}),
	);
	assert.partialDeepStrictEqual(
		await tool(request, "validate_answer", { ...answer([dealKey]), stops }),
		{ kind: "answer" },
	);
});

test("Link refuses an oversized mandatory checkpoint without changing the answer, lease or cursor", async () => {
	const { credential } = await issue(owner);
	const native_session_id = randomUUID();
	const id = await continuityClaim({ credential });
	assert.equal((await result(credential, id, { kind: "started" })).status, 204);
	await db.query(
		`with current as (
		select conversation_id, owner_user_id from doc_turn where claim_id = $1
	), prior as (
		insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key, request_hash, question, state, answer)
		select conversation_id, owner_user_id, 2, gen_random_uuid(), 'example', 'Synthetic cursor', 'answered',
			'{"kind":"answer","text":"Synthetic answer","sources":[]}' from current
		returning id, conversation_id, owner_user_id
	)
	insert into doc_provider_thread (conversation_id, owner_user_id, provider, native_session_id, last_synced_turn_id,
		link_credential_hash, prompt_boundary, observed_sources, expires_at)
	select conversation_id, owner_user_id, 'codex', $2, id, repeat('a', 64), '5', '[]', '2100-01-01T00:00:00Z'
	from prior`,
		[id, native_session_id],
	);
	const pending_decisions = [];
	const fills = Array.from(
		{ length: 8 },
		(_, index) => `date.fixture_${"x".repeat(49)}${index}`,
	);
	for (let index = 0; index < 8; index++) {
		const key = `fixture_${"x".repeat(53)}${index}`;
		await db.query(
			`with template as (
			insert into email_template (key, name) values ($1, 'Synthetic template') returning key
		), variant as (
			insert into email_template_variant (template_key, source_file)
				select key, 'synthetic.emltpl' from template returning id
		)
		insert into email_template_part (variant_id, field, position, kind, label, fills_from)
			select id, 'body', n, 'fill', 'Synthetic slot', source
				from variant cross join unnest($2::text[]) with ordinality as slots(source, n)`,
			[key, fills],
		);
		pending_decisions.push({
			kind: "template",
			key,
			resolved_choices: [],
			slot_keys: fills.map((source) => source.replace(".", "-")),
		});
	}
	const core = {
		version: 1,
		active_entities: [],
		hypotheses: [],
		verified_refs: [],
		pending_decisions,
	};
	const {
		rows: [size],
	} = await db.query(
		`
		select valid_doc_working_state($1::jsonb) as valid,
			octet_length(convert_to(($1::jsonb)::text, 'UTF8')) as bytes`,
		[core],
	);
	assert.equal(size?.valid, true);
	assert.ok(size?.bytes > 2048);
	await db.query(
		"update doc_turn set claim_state = jsonb_set(claim_state, '{continuity,evidence,pending_decisions}', $2::jsonb) where claim_id = $1",
		[id, JSON.stringify(pending_decisions)],
	);
	const snapshot = async () =>
		(
			await db.query(
				`
		select t.state, t.answer, t.working_state, t.claim_until::text, t.share_sources, to_jsonb(p) as cursor
		from doc_turn t join doc_provider_thread p using (conversation_id, owner_user_id)
		where t.claim_id = $1`,
				[id],
			)
		).rows;
	const before = await snapshot();
	assert.partialDeepStrictEqual(before, [
		{ state: "working", answer: null, working_state: null },
	]);
	const response = await result(credential, id, {
		kind: "answered",
		provider: "codex",
		native_session_id,
		answer: answer([]),
	});
	assert.equal(response.status, 422);
	assert.deepEqual(await response.json(), { error: "working_state_too_large" });
	assert.deepEqual(await snapshot(), before);
});

test("current evidence invalidates only the pin whose authoritative record changed", async () => {
	const { credential } = await issue(owner);
	const property = randomUUID();
	const offer = randomUUID();
	const activity = randomUUID();
	const phaseDeal = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into deal (id, name, owner_user_id) values ('${phaseDeal}', 'Synthetic phase control', '${owner}');
		insert into property (id, address) values ('${property}', '1 Synthetic Way');
		insert into deal_property (deal_id, property_id) values ('${deal}', '${property}');
		insert into offer (id, deal_id, property_id, round, from_party_id, from_role, offered_at)
		values ('${offer}', '${deal}', '${property}', 1, '${client}', 'client', '2026-01-01');
		insert into activity (id, kind, happened_at, summary)
		values ('${activity}', 'note', '2026-01-01', 'Synthetic control note');
		insert into activity_about (activity_id, deal_id)
		values ('${activity}', '${deal}'), ('${activity}', '${phaseDeal}');
		commit;`);

	const cases = [
		{
			kind: "party",
			id: client,
			tables: ["party", "party_role"],
			keys: ["id", "party_id"],
			change:
				"update party set name = 'Synthetic renamed company' where id = $1",
		},
		{
			kind: "deal",
			id: phaseDeal,
			tables: ["deal", "deal_phase_change", "deal_party"],
			keys: ["id", "deal_id"],
			change:
				"insert into deal_phase_change (deal_id, happened_at, phase) values ($1, '2026-01-02', 'pending')",
		},
		{
			kind: "offer",
			id: offer,
			tables: ["offer"],
			keys: ["id"],
			change: "update offer set status = 'rejected' where id = $1",
		},
		{
			kind: "activity_link",
			id: activity,
			tables: ["activity", "activity_about"],
			keys: ["id", "activity_id"],
			change: `delete from activity_about where activity_id = $1 and deal_id = '${phaseDeal}'`,
		},
		{
			kind: "email",
			id: mail,
			tables: ["activity", "email", "email_mailbox", "email_recipient"],
			keys: ["id", "activity_id"],
			change:
				"update email set body = 'Synthetic updated mail evidence' where activity_id = $1",
		},
	] as const;
	for (const { kind, id, tables, keys, change } of cases) {
		const { rows } = await db.query<{ id: string }>(
			`
			select id from change
			where table_name = any($1::text[]) and exists (
				select from unnest($2::text[]) key where record ->> key = $3
			) order by id`,
			[tables, keys, id],
		);
		assert.ok(rows.length, kind);
		const checkpoint: DocWorkingState = {
			version: 1,
			active_entities: [],
			hypotheses: [],
			verified_refs: [
				{
					kind,
					id,
					last_position: 4,
					revision: {
						change_sha256: createHash("sha256")
							.update(rows.map((row) => row.id).join(","))
							.digest("hex"),
					},
				},
			],
			pending_decisions: [],
		};
		const original = structuredClone(checkpoint);
		const project = () =>
			withDocLink(
				env().DATABASE_WRITER.connectionString,
				credential,
				(tx, partner) => projectDocWorkingState(tx, partner, checkpoint, []),
			);
		const current = {
			working_state: checkpoint,
			stale_refs: [],
			required_refs: [],
		};
		assert.deepEqual(await project(), current, kind);
		await db.query("begin; set local engine.job = 'old_system'");
		try {
			if (kind === "email") {
				await db.query(
					"insert into email_mailbox (activity_id, user_id) values ($1, $2)",
					[id, other],
				);
				await db.query("commit");
				assert.deepEqual(await project(), current);
				await db.query("begin; set local engine.job = 'old_system'");
			}
			await db.query(change, [id]);
			await db.query("commit");
		} catch (error) {
			await db.query("rollback");
			throw error;
		}
		assert.deepEqual(await project(), {
			working_state: { ...checkpoint, verified_refs: [] },
			stale_refs: [`${kind}:${id}`],
			required_refs: [],
		});
		assert.deepEqual(checkpoint, original);
	}
});
