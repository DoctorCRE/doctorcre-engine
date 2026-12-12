import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { sql } from "kysely";
import { readDocStandingGuidance } from "./doc-knowledge.ts";
import {
	knowledgeDraftEdits,
	knowledgeDraftProposal,
	saveKnowledgeDraftConfirmation,
} from "./doc-knowledge-draft.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import { claimDocWork, finishDocTurn } from "./doc-queue.ts";
import { claimGuidance, currentProposalGuidance } from "./doc-task-guidance.ts";
import { validateDocAnswer } from "./doc-tools.ts";
import { copyTest } from "./test-copy.ts";

const id = "9E5E3CA6-DF36-48B0-8812-81A8E4B68CF9";
const rule = {
	kind: "knowledge_draft",
	knowledge_kind: "company_rule",
	revision: { title: "Example rule", notes: "Example training note." },
	scopes: [{ concept: "lease_renewal" }],
	topics: ["renewal_review"],
	sources: [{ locator: "Example training note", observed_on: "2024-02-29" }],
	gate_on: ["advisory", "deal_save"],
	supersedes_item_ids: [id],
};

test("the Knowledge card normalizes IDs and preserves explicit arrays and nullable edits", () => {
	assert.deepEqual(knowledgeDraftProposal.parse(rule), {
		...rule,
		supersedes_item_ids: [id.toLowerCase()],
	});
	const edits = { revision: { notes: null }, gate_on: [], concept_links: [] };
	assert.deepEqual(knowledgeDraftEdits.parse(edits), edits);
	assert.deepEqual(knowledgeDraftEdits.parse({}), {});
});

test("the Knowledge card rejects authority fields, invalid revision values and ambiguous sources", () => {
	for (const invalid of [
		{ ...rule, target: { id } },
		{ ...rule, knowledge_kind: "lesson" },
		{ ...rule, gate_on: ["advisory", "advisory"] },
		{ ...rule, supersedes_item_ids: [id, id.toLowerCase()] },
		{ ...rule, revision: { title: " " } },
		{ ...rule, revision: { title: "Example", amount: "Infinity" } },
		{ ...rule, revision: { ...rule.revision, gate_on: [] } },
		{ ...rule, sources: [{ locator: "Training", document_id: id }] },
		{ ...rule, sources: [{ locator: "Training", observed_on: "2026-02-29" }] },
		{ ...rule, sources: [] },
		{ ...rule, scopes: [{ phase: "renewal" }] },
	]) {
		assert.equal(knowledgeDraftProposal.safeParse(invalid).success, false);
	}
	for (const invalid of [
		{ knowledge_kind: "lesson" },
		{ revision: { approved_by_user_id: id } },
		{ revision: { title: null } },
		{ scopes: null },
	]) {
		assert.equal(knowledgeDraftEdits.safeParse(invalid).success, false);
	}
});

test("answer completion requires capability, read-write mode and empty concept links", () => {
	const state = { reads: 0, sources: {} };
	const payload = {
		kind: "answer",
		text: "Review the shared proposal.",
		sources: [],
		proposal: rule,
	};
	const context = { knowledge_draft: true };
	assert.deepEqual(
		validateDocAnswer(payload, state, undefined, false, context).proposal,
		knowledgeDraftProposal.parse(rule),
	);
	assert.throws(
		() => validateDocAnswer(payload, state),
		/Knowledge draft unavailable/,
	);
	assert.throws(
		() => validateDocAnswer(payload, state, undefined, true, context),
		/read-only/,
	);
	assert.throws(
		() =>
			validateDocAnswer(
				{
					...payload,
					proposal: {
						...rule,
						concept_links: [
							{ concept: "lease_renewal", enforcement: "mandatory_read" },
						],
					},
				},
				state,
				undefined,
				false,
				context,
			),
		/knowledge_concept_links_unavailable/,
	);
});

test("Ask Doc claims only current approved standing guidance, including coaching approved live", async (t) => {
	const { db, setup, cleanup, connectionString } = copyTest();
	t.after(cleanup);
	await setup();
	const owner = randomUUID();
	await db.query("begin");
	await db.query("select set_config('engine.user_id', $1, true)", [owner]);
	await db.query(
		"insert into party (id, kind, name) values ($1, 'person', 'Example Partner')",
		[owner],
	);
	await db.query(
		"insert into app_user (id, slug, is_account_partner) values ($1, 'joe', true)",
		[owner],
	);
	await db.query("insert into phase values ('negotiation','Negotiation')");
	await db.query(`insert into knowledge_topic (slug, label) values
		('prospecting', 'Prospecting'),
		('doc_behavior', 'Doc behavior'), ('example_practice', 'Example Practice')
		on conflict (slug) do nothing`);
	await db.query("commit");

	const claim = async () => {
		await db.query(
			`with chat as (insert into doc_conversation (owner_user_id) values ($1) returning id)
			insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key,
				request_hash, question, state)
			select id, $1, 1, gen_random_uuid(), 'example', 'Prepare the summary.', 'queued' from chat`,
			[owner],
		);
		const work = await docLinkOwnerTransaction(connectionString, owner, (tx) =>
			claimDocWork(tx, owner, "mac"),
		);
		assert.ok(work?.kind === "turn");
		await docLinkOwnerTransaction(connectionString, owner, (tx) =>
			finishDocTurn(tx, owner, { kind: "failed", claim_id: work.claim_id }),
		);
		return work;
	};
	assert.equal(Object.hasOwn(await claim(), "standing_guidance"), false);

	const coaching = knowledgeDraftProposal.parse({
		kind: "knowledge_draft",
		knowledge_kind: "procedure",
		revision: {
			title: "Lead with the outcome",
			notes: "Start with the requested outcome.",
		},
		scopes: [],
		topics: ["doc_behavior"],
		sources: [
			{ locator: "Partner coaching in Ask Doc", observed_on: "2025-09-14" },
		],
	});
	const expected = await docLinkOwnerTransaction(
		connectionString,
		owner,
		async (tx) => {
			const save = (
				edits: Partial<typeof coaching> = {},
				action: "approve_live" | "save_draft" = "approve_live",
			) =>
				saveKnowledgeDraftConfirmation(
					tx,
					{ ...coaching, ...edits },
					action,
					undefined,
				);
			const predecessor = await save();
			const outdated = await save();
			const archived = await save();
			await save({}, "save_draft");
			const declined = await save({}, "save_draft");
			await sql`select decide_knowledge_revision(${declined.item_id}::uuid, 1, 'draft', 'proposed')`.execute(
				tx,
			);
			await sql`select decide_knowledge_revision(${declined.item_id}::uuid, 1, 'proposed', 'declined')`.execute(
				tx,
			);
			await save({ knowledge_kind: "lesson" });
			await save({ knowledge_kind: "doctrine" });
			await save({ topics: ["example_practice"] });
			await save({ scopes: [{ phase: "negotiation" }] });
			for (const [item, topic, status] of [
				[outdated, "example_practice", "approved"],
				[archived, "doc_behavior", "retired"],
			] as const) {
				await sql`insert into knowledge_revision (item_id, title, notes)
				values (${item.item_id}::uuid, 'Updated procedure', 'Updated notes.')`.execute(
					tx,
				);
				await sql`insert into knowledge_source (item_id, version, locator)
				values (${item.item_id}::uuid, 2, 'Example handbook')`.execute(tx);
				await sql`insert into knowledge_revision_topic (item_id, version, topic)
				values (${item.item_id}::uuid, 2, ${topic})`.execute(tx);
				await sql`select decide_knowledge_revision(${item.item_id}::uuid, 2, 'draft', 'proposed')`.execute(
					tx,
				);
				await sql`select decide_knowledge_revision(${item.item_id}::uuid, 2, 'proposed', ${status},
				knowledge_business_day(), knowledge_business_day())`.execute(tx);
			}
			const { item_id, version, status } = await save({
				supersedes_item_ids: [predecessor.item_id],
			});
			assert.equal(status, "approved");
			return [
				{
					item_id,
					version,
					kind: coaching.knowledge_kind,
					...coaching.revision,
				},
			];
		},
	);
	assert.deepEqual((await claim()).standing_guidance, expected);

	const read = () =>
		docLinkOwnerTransaction(connectionString, owner, readDocStandingGuidance);
	assert.deepEqual(await read(), expected);
	await docLinkOwnerTransaction(connectionString, owner, async (tx) => {
		const context = { kind: "lead", id: randomUUID(), skill: "lead_outreach" };
		const read = () => claimGuidance(tx, context);
		assert.equal(
			(await claimGuidance(tx, { kind: "lead", id: context.id })).packet
				.task_guidance,
			undefined,
		);
		assert.equal((await read()).packet.task_guidance?.status, "missing");
		const addBook = () =>
			saveKnowledgeDraftConfirmation(
				tx,
				{ ...coaching, knowledge_kind: "playbook", topics: ["prospecting"] },
				"approve_live",
				undefined,
			);
		const first = await addBook();
		const { packet, digest } = await read();
		assert.equal(packet.task_guidance?.status, "current");
		assert.equal(packet.task_guidance?.guidance[0]?.item_id, first.item_id);
		assert.equal(packet.task_guidance?.guidance[0]?.source_ids.length, 1);
		const turn = randomUUID();
		await sql`with chat as (insert into doc_conversation (owner_user_id) values (${owner}) returning id)
			insert into doc_turn (id, conversation_id, owner_user_id, position, idempotency_key,
				request_hash, question, state, answer)
			select ${turn}, id, ${owner}, 1, gen_random_uuid(), 'example', 'Prepare a note.',
				'answered', '{"kind":"answer","text":"Review this note."}' from chat`.execute(
			tx,
		);
		const check = (pin = digest) =>
			currentProposalGuidance(tx, turn, context, { kind: "note" }, pin);
		assert.ok(await check());
		await addBook();
		assert.equal(await check(), false);
		const tied = (await read()).packet.task_guidance;
		assert.equal(tied?.status, "ambiguous");
		assert.equal(tied?.choices.length, 2);
		assert.deepEqual(tied?.guidance, []);
		const tiePin = (await read()).digest;
		assert.equal(await check(tiePin), false);
		assert.ok(tied);
		for (const [index, choice] of tied.choices.entries()) {
			await tx
				.insertInto("doc_knowledge_revision")
				.values({
					turn_id: turn,
					item_id: choice.item_id,
					version: choice.version,
				})
				.execute();
			assert.equal(await check(tiePin), index === 0);
		}
	});
	const measured = await docLinkOwnerTransaction(
		connectionString,
		owner,
		(tx) =>
			saveKnowledgeDraftConfirmation(
				tx,
				{
					...coaching,
					knowledge_kind: "rule_of_thumb",
					revision: {
						title: "Example space allowance",
						measure: "space_per_operatory",
						unit: "square_feet_per_operatory",
						amount: "120",
					},
				},
				"approve_live",
				undefined,
			),
	);
	assert.deepEqual(
		(await read()).find(({ item_id }) => item_id === measured.item_id),
		{
			item_id: measured.item_id,
			version: measured.version,
			kind: "rule_of_thumb",
			title: "Example space allowance",
			notes: "",
		},
	);
	await db.query(`create or replace function pg_catalog.statement_timestamp()
		returns timestamptz language sql stable
		as $$ select timestamptz '2100-01-01 00:00:00+00' $$`);
	const newer = await docLinkOwnerTransaction(
		connectionString,
		owner,
		async (tx) => {
			const rows = [];
			for (let index = 0; index < 21; index++) {
				const { item_id, version } = await saveKnowledgeDraftConfirmation(
					tx,
					coaching,
					"approve_live",
					undefined,
				);
				rows.push({
					item_id,
					version,
					kind: coaching.knowledge_kind,
					...coaching.revision,
				});
			}
			return rows;
		},
	);
	assert.deepEqual(
		await read(),
		newer
			.sort((first, second) => first.item_id.localeCompare(second.item_id))
			.slice(0, 20),
	);
	await db.query(
		"alter table knowledge_item rename to stripped_knowledge_item",
	);
	assert.deepEqual(await read(), []);
});
