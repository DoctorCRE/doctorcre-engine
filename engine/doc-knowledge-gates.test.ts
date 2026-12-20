import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test as nodeTest } from "node:test";
import { agreementOf, representationOf } from "./deals/representation.ts";
import { docLinkPromptBoundary } from "./doc-prompt.ts";
import {
	cleanup,
	client,
	db,
	deal,
	env,
	issue,
	listingAgent,
	owner,
	saveAnswer,
	send,
	setup,
	tool,
	validateAnswer,
} from "./test-doc-mcp.ts";
import worker from "./worker.ts";

function test(name: string, run: () => Promise<void>) {
	nodeTest(name, async (t) => {
		t.after(cleanup);
		await setup();
		await run();
	});
}

async function openClaim(question: string, context: object | null = null) {
	const { credential } = await issue(owner);
	const id = randomUUID();
	await db.query(
		`
		with chat as (insert into doc_conversation (owner_user_id) values ($1) returning id)
		insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key, request_hash,
			question, context, state, claim_id, claim_until, claim_state)
		select id, $1, 1, gen_random_uuid(), 'example', $3, $4, 'working', $2,
			clock_timestamp() + interval '60 seconds', '{"reads":0,"sources":{}}' from chat
	`,
		[owner, id, question, context],
	);
	const request = send(credential, id);
	return {
		credential,
		id,
		request,
		finish: (answer: object) =>
			worker.request(
				"/api/engine/doc/link/result",
				{
					method: "POST",
					headers: {
						Authorization: `Bearer ${credential}`,
						"Content-Type": "application/json",
						"Doc-Link-Prompt-Boundary": docLinkPromptBoundary,
					},
					body: JSON.stringify({ claim_id: id, kind: "answered", answer }),
				},
				env(),
			),
		state: async () => {
			const { rows } = await db.query(
				"select claim_state from doc_turn where claim_id = $1",
				[id],
			);
			return rows[0]?.claim_state;
		},
	};
}

async function companyRule({
	gateOn,
	concept,
	link,
	phase,
	title,
}: {
	gateOn: string[];
	concept?: string;
	link?: [concept: string, enforcement: "advisory" | "mandatory_read"];
	phase?: string;
	title: string;
}) {
	const id = randomUUID();
	await db.query("begin");
	try {
		await db.query("select set_config('engine.user_id', $1, true)", [owner]);
		await db.query(
			"insert into knowledge_item (id, kind) values ($1, 'company_rule')",
			[id],
		);
		await db.query(
			"insert into knowledge_revision (item_id, version, title, notes, gate_on) values ($1, 1, $2, 'Example full rule text.', $3)",
			[id, title, gateOn],
		);
		const { rows } = await db.query<{ id: string }>(
			"insert into knowledge_source (item_id, version, locator) values ($1, 1, 'Example rules') returning id",
			[id],
		);
		await db.query(
			"insert into knowledge_scope (item_id, version, concept, phase) values ($1, 1, $2, $3)",
			[id, concept ?? null, phase ?? (concept ? null : "pending")],
		);
		await db.query(
			"insert into knowledge_topic (slug, label) values ('example_gate', 'Example gate') on conflict do nothing",
		);
		await db.query(
			"insert into knowledge_revision_topic (item_id, version, topic) values ($1, 1, 'example_gate')",
			[id],
		);
		if (link)
			await db.query(
				"insert into knowledge_concept_link (knowledge_item_id, concept, enforcement) values ($1, $2, $3)",
				[id, ...link],
			);
		await db.query(
			"select decide_knowledge_revision($1, 1, 'draft', 'proposed')",
			[id],
		);
		await db.query(
			"select decide_knowledge_revision($1, 1, 'proposed', 'approved', knowledge_business_day(), knowledge_business_day())",
			[id],
		);
		await db.query("commit");
		const source = rows[0];
		assert.ok(source);
		return {
			item_id: id,
			version: 1,
			title,
			source: source.id,
			key: `knowledge:${id}:1`,
		};
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
}

async function competingDeal() {
	await db.query(`
		begin; set local engine.job = 'old_system';
		with properties as (
			insert into property (address) values ('100 Example Way'), ('200 Example Way') returning id
		)
		insert into deal_property (deal_id, property_id) select '${deal}', id from properties;
		insert into knowledge_concept (slug, label, definition, kind)
		values ('construction_review', 'Construction review', 'Example construction concept', 'term');
		insert into knowledge_concept_synonym (alias, concept)
		values ('construction allowance', 'construction_review');
		commit;
	`);
}

const plainAnswer = {
	kind: "answer",
	text: "The example record is pending.",
	sources: [],
	proposal: null,
};
const dealKey = `deal:${deal}`;
async function readDeal(request: ReturnType<typeof send>) {
	await tool(request, "find", { query: deal, kind: "deal" });
	return tool(request, "read", { source: dealKey });
}

async function httpRefusal(response: Response, body: object) {
	assert.equal(response.status, 422);
	assert.equal(response.headers.get("cache-control"), "no-store");
	assert.deepEqual(await response.json(), { status: 422, ...body });
}

test("search cards and unread item and source references cannot support Doc text or visuals", async () => {
	const rule = await companyRule({
		gateOn: [],
		title: "Example construction review",
	});
	const { request, finish, state } = await openClaim("Find the example rule.", {
		kind: "deal",
		id: deal,
	});
	const search = await tool(request, "search_knowledge", {
		query: rule.title,
		deal_id: deal,
	});
	assert.partialDeepStrictEqual(search.cards[0], {
		item_id: rule.item_id,
		version: 1,
	});
	assert.deepEqual((await state()).sources, {});
	const knowledgeSource = `knowledge_source:${rule.source}`;
	const unreadItem = `knowledge:${randomUUID()}`;
	const diagram = {
		kind: "diagram",
		title: "Example rule",
		mermaid: "flowchart TD\nA[Read the rule] --> B[Apply it]",
		sources: [{ ref: { kind: "knowledge_source", id: rule.source } }, rule.key],
	};
	const answer = {
		...plainAnswer,
		sources: [
			rule.key,
			{ ref: { kind: "knowledge", id: unreadItem.slice(10) } },
		],
		visuals: [diagram],
	};
	const refusal = {
		error: "unread_knowledge_citation",
		missing_keys: [rule.key, unreadItem, knowledgeSource],
	};
	assert.deepEqual(
		JSON.parse(String(await validateAnswer(request, answer, true))),
		{
			status: 422,
			...refusal,
		},
	);
	await httpRefusal(await finish(answer), refusal);
	assert.match(
		String(
			await validateAnswer(
				request,
				{ ...plainAnswer, sources: [dealKey] },
				true,
			),
		),
		/Doc cited an unread record/,
	);
	await tool(request, "read_knowledge_items", { item_ids: [rule.item_id] });
	const valid = await validateAnswer(request, {
		...answer,
		sources: [rule.key],
	});
	assert.equal((await finish(valid)).status, 204);
});

test("deal saves check only applicable action rules at proposal and completion without spending slots", async () => {
	await competingDeal();
	const scoped = await companyRule({
		gateOn: ["email_draft", "deal_save"],
		concept: "competing_leverage",
		title: "Example deal save rule",
	});
	const linked = await companyRule({
		gateOn: [],
		link: ["competing_leverage", "mandatory_read"],
		title: "Example active posture rule",
	});
	const otherAction = await companyRule({
		gateOn: ["document_draft"],
		concept: "competing_leverage",
		title: "Example document rule",
	});
	const otherPhase = await companyRule({
		gateOn: ["deal_save"],
		phase: "closed",
		title: "Example closed deal rule",
	});
	const { request, finish, state } = await openClaim("Save this note.");
	const { brokerage_context } = await readDeal(request);
	assert.partialDeepStrictEqual(brokerage_context.active_concepts, [
		{ concept: "competing_leverage", matched_by: "structural" },
	]);
	assert.deepEqual(brokerage_context.mandatory_templates, []);
	assert.deepEqual(
		brokerage_context.mandatory_rules
			.map(({ item_id }: { item_id: string }) => item_id)
			.sort(),
		[scoped.item_id, linked.item_id, otherAction.item_id].sort(),
	);
	assert.ok(
		!JSON.stringify(brokerage_context).includes("Example full rule text."),
	);
	assert.ok(!JSON.stringify(brokerage_context).includes(otherPhase.item_id));
	const before = await state();
	assert.deepEqual(Object.keys(before.sources), [dealKey]);
	const proposal = { kind: "note", source: dealKey, text: "Example note." };
	const answer = { ...plainAnswer, sources: [dealKey], proposal };
	const refusal = {
		error: "mandatory_rules_unread",
		missing_rules: [scoped, linked]
			.map(({ item_id, version, title }) => ({
				item_id,
				version,
				title,
				concept: "competing_leverage",
			}))
			.sort((a, b) => a.item_id.localeCompare(b.item_id)),
	};
	assert.deepEqual(
		JSON.parse(await tool(request, "propose_save", proposal, true)),
		{ status: 422, ...refusal },
	);
	assert.deepEqual(
		JSON.parse(String(await validateAnswer(request, answer, true))),
		{ status: 422, ...refusal },
	);
	await httpRefusal(await finish(answer), refusal);
	assert.deepEqual(await state(), before);
	await tool(request, "read_knowledge_items", {
		item_ids: [scoped.item_id, linked.item_id],
	});
	const proposed = await tool(request, "propose_save", proposal);
	assert.equal(proposed.kind, "note");
	assert.equal(
		(await finish(await validateAnswer(request, answer))).status,
		204,
	);
});

test("counterparty outreach waits for a signed representation agreement or a recorded waiver", async () => {
	const kinds = ["representation_agreement", "signed_representation_agreement"];
	const file = (kind: string, key: string, created: string) => `
		insert into document (deal_id, name, r2_bucket, r2_key, content_type, sha256, bytes, kind, created_at)
		values ('${deal}', 'Example ${kind}.pdf', 'deal_documents', 'example/${key}', 'application/pdf',
			repeat('a', 64), 10, '${kind}', '${created}');`;
	await db.query(`
		begin; set local engine.job = 'old_system';
		insert into document_kind (slug, label) values ('${kinds[0]}', 'Representation agreement'),
			('${kinds[1]}', 'Signed representation agreement');
		insert into party_email (party_id, address, label, is_primary) values
			('${listingAgent}', 'broker@example.test', 'work', true),
			('${client}', 'practice@example.test', 'work', true);
		${file(kinds[0] ?? "", "sent", "2026-12-01")}
		commit;
	`);
	const { request } = await openClaim("Email the listing broker.");
	const { brokerage_context } = await readDeal(request);
	assert.partialDeepStrictEqual(brokerage_context.representation, {
		agreement: { status: "sent", sent: { version: 1 } },
		skip_reason: null,
		outreach: "unconfirmed",
	});
	const email = (recipients: string[]) => ({
		kind: "new_email",
		source: dealKey,
		recipients,
		subject: "Example introduction",
		body: "Hello from the example client's broker.",
	});
	const refusal = {
		status: 422,
		error: "representation_unconfirmed",
		agreement: "sent",
	};
	assert.deepEqual(
		JSON.parse(
			await tool(request, "propose_save", email(["broker@example.test"]), true),
		),
		refusal,
	);
	assert.equal(
		(await tool(request, "propose_save", email(["practice@example.test"])))
			.kind,
		"new_email",
	);
	await db.query(
		`begin; set local engine.job = 'old_system'; ${file(kinds[1] ?? "", "signed", "2026-12-02")} commit;`,
	);
	assert.partialDeepStrictEqual(
		(await readDeal(request)).brokerage_context.representation,
		{
			agreement: { status: "executed" },
			outreach: "clear",
		},
	);
	assert.equal(
		(await tool(request, "propose_save", email(["broker@example.test"]))).kind,
		"new_email",
	);
	await db.query(
		`begin; set local engine.job = 'old_system'; ${file(kinds[0] ?? "", "replacement", "2026-12-03")} commit;`,
	);
	assert.deepEqual(
		JSON.parse(
			await tool(request, "propose_save", email(["broker@example.test"]), true),
		),
		{ ...refusal, agreement: "replacement_sent" },
	);
});

test("outreach to a migrated landlord or a landlord's broker waits for a representation agreement", async () => {
	await db.query(`
		begin; set local engine.job = 'old_system';
		insert into role (slug, label) values ('property_owner', 'Property owner'), ('landlord_rep', 'Landlord rep');
		insert into party_email (party_id, address, label, is_primary)
		values ('${listingAgent}', 'broker@example.test', 'work', true);
		insert into document_kind (slug, label) values ('representation_agreement', 'Representation agreement');
		insert into document (deal_id, name, r2_bucket, r2_key, content_type, sha256, bytes, kind, created_at)
		values ('${deal}', 'Example sent.pdf', 'deal_documents', 'example/sent', 'application/pdf',
			repeat('a', 64), 10, 'representation_agreement', '2026-12-01');
		delete from deal_party where deal_id = '${deal}' and party_id = '${listingAgent}';
		commit;
	`);
	const { request } = await openClaim("Email the landlord side.");
	await readDeal(request);
	for (const role of ["property_owner", "landlord_rep"]) {
		await db.query(`
			begin; set local engine.job = 'old_system';
			delete from deal_party where deal_id = '${deal}' and party_id = '${listingAgent}';
			insert into deal_party (deal_id, party_id, role) values ('${deal}', '${listingAgent}', '${role}');
			commit;
		`);
		assert.deepEqual(
			JSON.parse(
				await tool(
					request,
					"propose_save",
					{
						kind: "new_email",
						source: dealKey,
						recipients: ["broker@example.test"],
						subject: "Example introduction",
						body: "Hello from the example client's broker.",
					},
					true,
				),
			),
			{ status: 422, error: "representation_unconfirmed", agreement: "sent" },
			role,
		);
	}
});

nodeTest(
	"only a signed agreement or a recorded waiver clears outreach, and a newer unsigned file reopens it",
	() => {
		const file = (kind: string, name: string) => ({
			document_id: randomUUID(),
			name,
			version: 1,
			kind,
		});
		const sent = file("representation_agreement", "Example sent.pdf");
		const signed = file(
			"signed_representation_agreement",
			"Example signed.pdf",
		);
		const replacement = file(
			"representation_agreement",
			"Example replacement.pdf",
		);
		const outreach = (
			files: Parameters<typeof agreementOf>[0],
			waiver: string | null = null,
		) => representationOf(agreementOf(files), waiver).outreach;
		assert.equal(outreach([]), "unconfirmed");
		assert.equal(outreach([sent]), "unconfirmed");
		assert.equal(outreach([signed, sent]), "clear");
		assert.equal(outreach([replacement, signed, sent]), "unconfirmed");
		assert.equal(outreach([sent], "Example waiver"), "clear");
		assert.equal(outreach([], "Example waiver"), "clear");
	},
);

test("factual deal lookups skip advisory rules even with an active posture", async () => {
	await competingDeal();
	const questionRule = await companyRule({
		gateOn: ["advisory"],
		concept: "construction_review",
		title: "Example construction advisory",
	});
	const postureRule = await companyRule({
		gateOn: ["advisory"],
		link: ["competing_leverage", "advisory"],
		title: "Example posture advisory",
	});
	const factual = await openClaim(
		"Who owns this deal and what phase is it in?",
	);
	await readDeal(factual.request);
	const answer = { ...plainAnswer, sources: [dealKey] };
	const before = await factual.state();
	assert.ok(!before.knowledge_reads);
	assert.deepEqual(await validateAnswer(factual.request, answer), {
		...answer,
		sources: [
			{
				ref: { kind: "deal", id: deal },
				label: "Example Cedar Lease",
				href: `/deals?deal=${deal}`,
			},
		],
	});
	assert.deepEqual(await factual.state(), before);
	assert.equal((await factual.finish(answer)).status, 204);

	const advisory = await openClaim(
		"How should we handle the construction allowance?",
		{ kind: "deal", id: deal },
	);
	await readDeal(advisory.request);
	const refusal = {
		error: "mandatory_advisory_rules_unread",
		missing_rules: [
			{
				item_id: questionRule.item_id,
				version: 1,
				title: questionRule.title,
				concept: "construction_review",
			},
			{
				item_id: postureRule.item_id,
				version: 1,
				title: postureRule.title,
				concept: "competing_leverage",
			},
		].sort((a, b) => a.item_id.localeCompare(b.item_id)),
	};
	assert.deepEqual(
		JSON.parse(String(await validateAnswer(advisory.request, answer, true))),
		{ status: 422, ...refusal },
	);
	await httpRefusal(await advisory.finish(answer), refusal);
	const clarify = { ...answer, kind: "clarification" };
	assert.equal(
		(await validateAnswer(advisory.request, clarify)).kind,
		"clarification",
	);
	await tool(advisory.request, "read_knowledge_items", {
		item_ids: [questionRule.item_id, postureRule.item_id],
	});
	assert.equal((await advisory.finish(answer)).status, 204);
});

test("dated and stale sources require each calendar date and an explicit verification caveat", async () => {
	const lender = randomUUID();
	const stale = randomUUID();
	const source = randomUUID();
	const lenderKey = `knowledge:${lender}:1`;
	const staleKey = `knowledge:${stale}:2`;
	const sourceKey = `knowledge_source:${source}`;
	const { credential, id, request, finish } = await openClaim(
		"What are the sample terms?",
	);
	await db.query("begin");
	try {
		await db.query("select set_config('engine.job', 'old_system', true)");
		await db.query(
			"insert into role (slug, label) values ('vendor', 'Vendor') on conflict do nothing",
		);
		await db.query(
			"insert into party (id, kind, name, how_found) values ($1, 'company', 'Example Lender', 'referral')",
			[lender],
		);
		await db.query(
			"insert into party_role (party_id, role) values ($1, 'vendor')",
			[lender],
		);
		await db.query(
			"insert into vendor_loan_program (party_id, loan_program) values ($1, 'Example Program')",
			[lender],
		);
		await db.query(
			"select set_config('engine.job', '', true), set_config('engine.user_id', $1, true)",
			[owner],
		);
		await db.query(
			"insert into knowledge_item (id, kind) values ($1, 'lender_term'), ($2, 'doctrine')",
			[lender, stale],
		);
		await db.query(
			`
			insert into knowledge_revision (item_id, version, title, notes, vendor_party_id, loan_program, measure, amount, unit)
			values ($1, 1, 'Example snapshot', 'Example snapshot text.', $1, 'Example Program', 'loan_amount', 100000, 'usd'),
				($2, 1, 'Earlier sample', 'Example draft.', null, null, null, null, null),
				($2, 2, 'Example stale rule', 'Example stale text.', null, null, null, null, null)
		`,
			[lender, stale],
		);
		await db.query(
			`
			insert into knowledge_source (id, item_id, version, locator, observed_on)
			values ($1, $2, 1, 'Example lender source', '2026-10-15'),
				(gen_random_uuid(), $3, 2, 'Example stale source', '2025-02-01')
		`,
			[source, lender, stale],
		);
		await db.query(
			"insert into knowledge_topic (slug, label) values ('example_gate', 'Example gate')",
		);
		await db.query(
			"insert into knowledge_revision_topic (item_id, version, topic) values ($1, 1, 'example_gate'), ($2, 2, 'example_gate')",
			[lender, stale],
		);
		for (const [item, version, date] of [
			[lender, 1, "2026-10-15"],
			[stale, 2, "2025-02-03"],
		]) {
			await db.query(
				"select decide_knowledge_revision($1, $2, 'draft', 'proposed')",
				[item, version],
			);
			await db.query(
				"select decide_knowledge_revision($1, $2, 'proposed', 'approved', $3, $3)",
				[item, version, date],
			);
		}
		await db.query("commit");
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
	await tool(request, "read_knowledge_items", { item_ids: [lender, stale] });
	const answer = {
		...plainAnswer,
		sources: [staleKey],
		visuals: [
			{
				kind: "table",
				title: "Example snapshots",
				columns: ["Source", "Again"],
				rows: [
					[
						{ text: "Lender", source: sourceKey },
						{ text: "Lender", source: lenderKey },
					],
				],
			},
		],
	};
	const items = [
		{
			item_id: stale,
			version: 2,
			title: "Example stale rule",
			evidence_label: "stale_approved_knowledge",
			snapshot_date: "2025-02-03",
		},
		{
			item_id: lender,
			version: 1,
			title: "Example snapshot",
			evidence_label: "dated_lender_snapshot",
			snapshot_date: "2026-10-15",
		},
	];
	const error = "dated_snapshot_requires_caveat";
	await httpRefusal(
		await finish({ ...answer, text: "Confirm current terms." }),
		{ error, items },
	);
	await httpRefusal(
		await finish({
			...answer,
			text: "2025-02-03 and 2026-10-15. Confirm. Those are the terms.",
		}),
		{ error, items },
	);
	await httpRefusal(
		await finish({
			...answer,
			text: "February 3, 2025. Confirm current terms.",
		}),
		{ error, items: [items[1]] },
	);
	const caveats = [
		{
			item_id: stale,
			version: 2,
			title: "Example stale rule",
			kind: "stale_approved_knowledge",
			snapshot_date: "2025-02-03",
			text: "Last checked 2025-02-03 — verify current source before relying",
		},
		{
			item_id: lender,
			version: 1,
			title: "Example snapshot",
			kind: "dated_lender_snapshot",
			snapshot_date: "2026-10-15",
			text: "Snapshot from 2026-10-15 — verify live terms with lender",
		},
	];
	for (const text of [
		"February 3, 2025 and 2026-10-15. Re-check the latest terms.",
		"Feb 3, 2025 and October 15, 2026. These terms are subject to change.",
		"2025-02-03 and Oct 15, 2026. Confirm live terms with the lender.",
	]) {
		const checked = await validateAnswer(request, { ...answer, text });
		assert.ok("caveats" in checked);
		assert.deepEqual(checked.caveats, caveats);
	}
	const validated = await validateAnswer(request, {
		...answer,
		text: "Feb 3, 2025 and Oct 15, 2026. Verify live terms.",
	});
	const turn = await saveAnswer(credential, id, validated);
	assert.deepEqual(
		(
			await db.query(
				"select answer->'caveats' as caveats from doc_turn where id = $1",
				[turn],
			)
		).rows,
		[{ caveats }],
	);
});

test("Mac chat marks boundary 3 for update and accepts the current boundary", async () => {
	const { credential } = await issue(owner);
	await db.query(
		`
		with chat as (insert into doc_conversation (owner_user_id) values ($1) returning id)
		insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key,
			request_hash, question, state)
		select id, $1, 1, gen_random_uuid(), 'example', 'Read the example rule.', 'queued' from chat
	`,
		[owner],
	);
	const poll = (boundary: string) =>
		worker.request(
			"/api/engine/doc/link/claim",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${credential}`,
					"Content-Type": "application/json",
					"Doc-Link-Prompt-Boundary": boundary,
					"Doc-Link-Backend": "claude",
				},
				body: JSON.stringify({
					providers: [
						{
							provider: "claude",
							readiness: "ready",
							resets_at: null,
							models: [],
						},
					],
				}),
			},
			env(),
		);
	const old = await poll("3");
	assert.equal(old.status, 204);
	assert.deepEqual(
		(
			await db.query(
				"select readiness, readiness_by_kind->>'chat' as chat from doc_link where owner_user_id = $1",
				[owner],
			)
		).rows,
		[{ readiness: null, chat: "signed_out" }],
	);
	const current = await poll(docLinkPromptBoundary);
	assert.equal(current.status, 200);
	assert.partialDeepStrictEqual(await current.json(), {
		kind: "turn",
		turn: { question: "Read the example rule." },
	});
});
