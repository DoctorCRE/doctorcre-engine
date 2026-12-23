import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { sql, type Transaction } from "kysely";
import { parseSync } from "oxc-parser";
import type {
	DocumentClauseContext,
	ProjectedClauseDraftComment,
} from "./deals/document-comments.ts";
import type { EmailQuoteContext } from "./doc-mail.ts";
import {
	createDocTurnProjector,
	opinionContext,
	projectClauseEmailCard,
	projectKnowledgeDraft,
	publicTurn,
	withholdClauseProposal,
	withoutCapabilities,
} from "./doc-turn-projection.ts";
import type { DB } from "./next-database.d.ts";

const id = "11111111-1111-4111-8111-111111111111";
const dummyTx = {} as Transaction<DB>;
const actingUser = sql<string>`null::uuid`;
const quote: EmailQuoteContext = { kind: "email", id, quote: "Sample quote" };
const clause: DocumentClauseContext = {
	kind: "deal",
	id,
	clause: {
		document_id: id,
		extraction_id: id,
		content_hash: "a".repeat(64),
		page: 1,
		start: 0,
		end: 12,
		quote: "Sample quote",
	},
};

function projector(
	overrides: Partial<Parameters<typeof createDocTurnProjector>[0]> = {},
) {
	return createDocTurnProjector({
		actingUser,
		reject: (status, error, fields) => {
			throw Object.assign(new Error(error), { status, error, fields });
		},
		readDebriefReview: async () => {
			throw new Error("Unexpected debrief read");
		},
		validateEmailQuoteContext: async () => {
			throw new Error("Unexpected quote validation");
		},
		validateDocumentClauseContext: async () => {
			throw new Error("Unexpected clause validation");
		},
		...overrides,
	});
}

test("withoutCapabilities strips debrief and email workbench context", () => {
	const visible = { kind: "deal", id };
	for (const hidden of [
		{ debrief: {} },
		{ email_workbench: {} },
		{ debrief: {}, email_workbench: {}, knowledge_draft: {} },
	]) {
		assert.deepEqual(withoutCapabilities({ ...visible, ...hidden }), visible);
	}
	assert.equal(withoutCapabilities(visible), visible);
});

test("projectKnowledgeDraft hides only incompatible knowledge draft proposals and confirmations", () => {
	const draft = {
		answer: { text: "Sample answer", proposal: { kind: "knowledge_draft" } },
		confirmation: { kind: "knowledge_draft" },
	};
	const regular = {
		answer: { text: "Sample answer", proposal: { kind: "debrief" } },
		confirmation: { kind: "debrief" },
	};
	assert.equal(projectKnowledgeDraft(draft, true), draft);
	assert.deepEqual(projectKnowledgeDraft(draft, false), {
		answer: { text: "Sample answer", proposal: null },
		confirmation: null,
	});
	assert.deepEqual(projectKnowledgeDraft(regular, false), regular);
	assert.deepEqual(
		projectKnowledgeDraft(
			{ ...draft, confirmation: regular.confirmation },
			false,
		),
		{
			answer: { text: "Sample answer", proposal: null },
			confirmation: regular.confirmation,
		},
	);
	assert.deepEqual(
		projectKnowledgeDraft({ ...draft, answer: regular.answer }, false),
		{ answer: regular.answer, confirmation: null },
	);
});

test("opinionContext strips execution context from second opinions", () => {
	const visible = { kind: "deal", id };
	assert.deepEqual(
		opinionContext({
			...visible,
			home_note: {},
			tour_evidence: {},
			knowledge_draft: {},
			debrief: {},
		}),
		visible,
	);
	assert.equal(opinionContext(null), null);
});

const card = { id, subject: "Sample subject", body: "Sample body" };

test("withholdClauseProposal removes subject and body and marks the proposal unavailable", () => {
	const answer = { text: "Sample answer", proposal: card };
	assert.deepEqual(withholdClauseProposal(answer), {
		text: answer.text,
		proposal: { id, unavailable: true },
	});
	for (const withoutProposal of [
		null,
		{ text: "Sample answer" },
		{ proposal: null },
		{ proposal: [] },
	]) {
		assert.equal(withholdClauseProposal(withoutProposal), withoutProposal);
	}
});

test("projectClauseEmailCard attaches comments and withholds text when comments are unavailable", () => {
	const anchor = { id, revision: 1, document_id: id, extraction_id: id };
	const available: ProjectedClauseDraftComment = {
		...clause.clause,
		...anchor,
		available: true,
		open_text_href: "/sample",
	};
	const unavailable: ProjectedClauseDraftComment = {
		...anchor,
		available: false,
		unavailable: true,
	};
	assert.equal(projectClauseEmailCard(card, undefined), card);
	assert.deepEqual(projectClauseEmailCard(card, [available]), {
		...card,
		comments: [available],
	});
	for (const comments of [[], [available, unavailable]]) {
		assert.deepEqual(projectClauseEmailCard(card, comments), {
			id,
			unavailable: true,
			comments,
		});
	}
});

test("publicTurn strips email workbench context and preserves other fields", () => {
	const visible = { kind: "deal", id, debrief: {} };
	const turn = { id, context: visible, answer: { text: "Sample answer" } };
	assert.equal(publicTurn(turn), turn);
	assert.deepEqual(
		publicTurn({ ...turn, context: { ...visible, email_workbench: {} } }),
		turn,
	);
});

const debriefTurn = {
	id,
	context: null,
	answer: { text: "Sample answer", proposal: { kind: "debrief" } },
	confirmation: { kind: "debrief" },
};

test("projectDebrief hides the proposal and confirmation by default", async () => {
	assert.deepEqual(await projector().projectDebrief(dummyTx, debriefTurn), {
		...debriefTurn,
		answer: { text: "Sample answer", proposal: null },
		confirmation: null,
	});
});

test("projectDebrief reads confirmed debriefs and hides an undone proposal", async () => {
	const confirmation = {
		kind: "debrief" as const,
		deal_id: id,
		confirmation_id: id,
		note_id: null,
		note_change_id: null,
		link_change_id: null,
		tour_id: null,
		tour_revision: null,
		ask_id: null,
		recipient_id: null,
		draft_line_ids: [],
	};
	const { projectDebrief } = projector({
		readDebriefReview: async (tx, turnId) => {
			assert.equal(tx, dummyTx);
			assert.equal(turnId, id);
			return {
				confirmation: { ...confirmation, undone: true },
				lines: [],
			};
		},
	});
	assert.deepEqual(await projectDebrief(dummyTx, debriefTurn, true), {
		...debriefTurn,
		answer: { text: "Sample answer", proposal: null },
		confirmation: { ...confirmation, undone: true },
		lines: [],
	});
	const pending = { ...debriefTurn, confirmation: null };
	assert.equal(
		await projector().projectDebrief(dummyTx, pending, true),
		pending,
	);
});

test("requireEmailQuote maps missing quotes to 404 and span mismatches to context.quote", async () => {
	for (const [result, expected] of [
		["not_found", { status: 404, error: "not_found", fields: undefined }],
		[
			"span_mismatch",
			{ status: 422, error: "invalid_field_value", fields: ["context.quote"] },
		],
	] as const) {
		const { requireEmailQuote } = projector({
			validateEmailQuoteContext: async (tx, user, input) => {
				assert.equal(tx, dummyTx);
				assert.equal(user, actingUser);
				assert.equal(input, quote);
				return result;
			},
		});
		await assert.rejects(() => requireEmailQuote(dummyTx, quote), {
			name: "Error",
			...expected,
		});
	}
	await projector({
		validateEmailQuoteContext: async () => "ok",
	}).requireEmailQuote(dummyTx, quote);
});

test("requireDocumentClause maps missing documents to 404 and mismatches to exact clause fields", async () => {
	const { requireDocumentClause } = projector({
		validateDocumentClauseContext: async (tx, input) => {
			assert.equal(tx, dummyTx);
			assert.equal(input, clause);
			return "not_found";
		},
	});
	await assert.rejects(() => requireDocumentClause(dummyTx, clause), {
		status: 404,
		error: "not_found",
	});
	for (const [result, field] of [
		["hash_mismatch", "content_hash"],
		["page_mismatch", "page"],
		["range_mismatch", "range"],
		["quote_mismatch", "quote"],
	] as const) {
		const { requireDocumentClause } = projector({
			validateDocumentClauseContext: async () => result,
		});
		await assert.rejects(() => requireDocumentClause(dummyTx, clause), {
			status: 422,
			error: "invalid_field_value",
			fields: [`context.clause.${field}`],
		});
	}
	await projector({
		validateDocumentClauseContext: async () => "ok",
	}).requireDocumentClause(dummyTx, clause);
});

test("doc-turn-projection has no transitive runtime import back to doc", () => {
	const entry = fileURLToPath(
		new URL("./doc-turn-projection.ts", import.meta.url),
	);
	const doc = fileURLToPath(new URL("./doc.ts", import.meta.url));
	const visited = new Set<string>();
	const queue = [entry];

	while (queue.length) {
		const current = queue.pop();
		if (!current || visited.has(current)) continue;
		assert.notEqual(current, doc);
		visited.add(current);
		const source = readFileSync(current, "utf8");
		const { module } = parseSync(current, source);
		const specifiers = [
			...module.staticImports
				.filter(
					({ entries }) =>
						entries.length === 0 || entries.some((item) => !item.isType),
				)
				.map(({ moduleRequest }) => moduleRequest.value),
			...module.staticExports
				.flatMap(({ entries }) => entries)
				.flatMap(({ isType, moduleRequest }) =>
					!isType && moduleRequest ? [moduleRequest.value] : [],
				),
			...module.dynamicImports.flatMap(({ moduleRequest }) => {
				const raw = source.slice(moduleRequest.start, moduleRequest.end);
				const match = /^["'](\.[^"']+)["']$/.exec(raw);
				return match?.[1] ? [match[1]] : [];
			}),
		];
		for (const specifier of specifiers) {
			if (specifier.startsWith("."))
				queue.push(fileURLToPath(new URL(specifier, pathToFileURL(current))));
		}
	}
});
