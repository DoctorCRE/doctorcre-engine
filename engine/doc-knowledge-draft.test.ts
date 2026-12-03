import assert from "node:assert/strict";
import { test } from "node:test";
import {
	knowledgeDraftEdits,
	knowledgeDraftProposal,
} from "./doc-knowledge-draft.ts";
import { validateDocAnswer } from "./doc-tools.ts";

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
