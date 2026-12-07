import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { validateDocAnswer } from "./doc-tools.ts";
import {
	askDoc,
	chatPath,
	claim,
	client,
	complete,
	db,
	issue,
	opinionTool,
	owner,
} from "./test-doc.ts";

const answer = {
	kind: "answer",
	text: "## Lease review\n\n- Check the **renewal option**.",
	sources: [],
	proposal: null,
};
const suggestions = [
	"When does the option expire?",
	"What notice does the lease require?",
	"Can you draft a notice?",
];
const state = { reads: 0, sources: {} };

function assertInvalidFollowUps(payload: unknown) {
	assert.throws(
		() => validateDocAnswer(payload, state),
		(error) =>
			error instanceof z.ZodError &&
			error.issues.some(({ path }) => path[0] === "follow_ups"),
	);
}

test("Doc accepts one to three trimmed follow-up questions", () => {
	for (const count of [1, 2, 3]) {
		const follow_ups = suggestions.slice(0, count);
		assert.deepEqual(
			validateDocAnswer(
				{ ...answer, follow_ups: follow_ups.map((text) => ` ${text} `) },
				state,
			),
			{ ...answer, follow_ups },
		);
	}
});

test("Doc keeps the first spelling and order of distinct follow-ups", () => {
	assert.deepEqual(
		validateDocAnswer(
			{
				...answer,
				follow_ups: [
					suggestions[0],
					suggestions[1],
					" when does the option expire? ",
				],
			},
			state,
		),
		{ ...answer, follow_ups: suggestions.slice(0, 2) },
	);
});

test("Doc leaves the answer shape unchanged when follow-ups are omitted or empty", () => {
	assert.deepEqual(validateDocAnswer(answer, state), answer);
	assert.deepEqual(
		validateDocAnswer({ ...answer, follow_ups: [] }, state),
		answer,
	);
});

const longest = `${"a".repeat(119)}?`;

test("Doc accepts a follow-up of exactly 120 characters after trimming", () => {
	assert.deepEqual(
		validateDocAnswer({ ...answer, follow_ups: [` ${longest} `] }, state),
		{ ...answer, follow_ups: [longest] },
	);
});

for (const [description, follow_ups] of [
	["more than three suggestions", [...suggestions, "What else?"]],
	["a suggestion over 120 characters", [`a${longest}`]],
	["an empty suggestion", [""]],
	["a whitespace-only suggestion", ["   "]],
	["a line feed", ["When\ndoes it expire?"]],
	["a trailing carriage return", ["When does it expire?\r"]],
	["a null character", ["When\0 does it expire?"]],
	["a tab", ["When\tdoes it expire?"]],
	["a Unicode line separator", ["When\u2028does it expire?"]],
] as const) {
	test(`Doc rejects ${description} in follow-ups`, () => {
		assertInvalidFollowUps({ ...answer, follow_ups });
	});
}

for (const kind of ["clarification", "refusal"]) {
	test(`Doc rejects follow-ups on a ${kind}`, () => {
		for (const follow_ups of [suggestions, []]) {
			assertInvalidFollowUps({ ...answer, kind, follow_ups });
		}
	});
}

test("Doc validates, saves and returns follow-ups in the conversation answer", async () => {
	const { conversation_id, turn } = await askDoc();
	const credential = await issue(owner);
	const { claim_id } = await claim(credential);
	const candidate = {
		...answer,
		follow_ups: suggestions.map((text) => ` ${text} `),
	};
	const result = await opinionTool(
		credential,
		claim_id,
		"validate_answer",
		candidate,
	);
	assert.ok(!result.isError, JSON.stringify(result));
	const validated: unknown = JSON.parse(result.content[0]?.text ?? "null");
	assert.deepEqual(validated, { ...answer, follow_ups: suggestions });

	const response = await complete(credential, {
		claim_id,
		kind: "answered",
		answer: candidate,
	});
	assert.equal(response.status, 204, await response.text());
	const { rows } = await db.query<{ answer: unknown }>(
		"select answer from doc_turn where id = $1",
		[turn.id],
	);
	assert.deepEqual(rows[0]?.answer, validated);
	const chat = await client()(chatPath(conversation_id), 200);
	assert.deepEqual(chat.turns[0]?.answer, validated);
});
