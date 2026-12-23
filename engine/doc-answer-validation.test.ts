import assert from "node:assert/strict";
import { test } from "node:test";
import {
	DocAnswerRefusal,
	type DocClaimState,
} from "./doc-answer-validation.ts";
import { parseHomeDocResult, validateDocAnswer } from "./doc-tools.ts";

const dealId = "00000000-0000-4000-8000-000000000001";
const otherDealId = "00000000-0000-4000-8000-000000000002";
const dealKey = `deal:${dealId}`;
const otherDealKey = `deal:${otherDealId}`;
const deal = {
	ref: { kind: "deal", id: dealId },
	label: "Example deal",
	href: `/deals/${dealId}`,
} as const;
const answer = { kind: "answer", text: "Example answer.", sources: [dealKey] };
const dealState: DocClaimState = { reads: 1, sources: { [dealKey]: deal } };

function refusal(body: DocAnswerRefusal["body"]) {
	return (error: unknown) => {
		assert.ok(error instanceof DocAnswerRefusal);
		assert.deepEqual(error.body, body);
		return true;
	};
}

test("an answer refusal preserves its code and details and uses a string hint as its message", () => {
	const details = {
		hint: "Read the selected record.",
		fields: ["sources"],
		status: 500,
		error: "example_override",
	};
	const error = new DocAnswerRefusal("example_refusal", details);
	assert.equal(error.message, "Read the selected record.");
	assert.deepEqual(error.body, {
		hint: details.hint,
		fields: details.fields,
		status: 422,
		error: "example_refusal",
	});
	assert.equal(
		new DocAnswerRefusal("example_refusal", {}).message,
		"example_refusal",
	);
	assert.equal(
		new DocAnswerRefusal("example_refusal", { hint: false }).message,
		"example_refusal",
	);
});

test("Home Doc parses each result kind", () => {
	for (const result of [
		{ kind: "answer", action: { kind: "note", text: "Example note." } },
		{ kind: "clarification", text: "Which record?" },
		{ kind: "refusal", text: "Example refusal." },
	]) {
		assert.deepEqual(parseHomeDocResult(result), result);
	}
});

test("Home Doc rejects invalid result kinds, actions, questions, and extra fields", () => {
	for (const result of [
		null,
		{ kind: "unknown" },
		{ kind: "answer", action: { kind: "note" } },
		{ kind: "clarification", text: "Which record? Which version?" },
		{ kind: "refusal", text: "Example refusal.", action: { kind: "dismiss" } },
	]) {
		assert.throws(
			() => parseHomeDocResult(result),
			refusal({ status: 422, error: "invalid_answer_shape" }),
		);
	}
});

test("Doc accepts an app path and a link from a returned source", () => {
	const href = "https://example.com/record";
	const source = { ...deal, href };
	const text = `[Deal](${deal.href}) and [Source](${href})`;
	assert.deepEqual(
		validateDocAnswer(
			{ ...answer, text },
			{ reads: 1, sources: { [dealKey]: source } },
		),
		{ kind: "answer", text, sources: [source], proposal: null },
	);
});

test("Doc rejects an external link absent from the returned sources", () => {
	assert.throws(
		() =>
			validateDocAnswer(
				{ ...answer, text: "[Record](https://example.com/unverified)" },
				dealState,
			),
		refusal({
			status: 422,
			error: "unverified_answer_link",
			hint: "Link only to app pages or this turn's source pages",
		}),
	);
});

for (const kind of [
	"dated_lender_snapshot",
	"stale_approved_knowledge",
] as const) {
	const snapshotDate = "2025-02-03";
	const key = `knowledge:${dealId}:1`;
	const label = "Example knowledge";
	const state: DocClaimState = {
		reads: 1,
		sources: {
			[key]: {
				ref: { kind: "knowledge", id: dealId },
				label,
				href: `/knowledge/${dealId}`,
				version: 1,
				snapshot_date: snapshotDate,
				evidence_label: kind,
			},
		},
	};
	const item = {
		item_id: dealId,
		version: 1,
		title: label,
		snapshot_date: snapshotDate,
	};

	test(`Doc requires the date and live-verification wording for ${kind}`, () => {
		for (const text of [
			"Verify current terms.",
			`${snapshotDate}. These are the terms.`,
		]) {
			assert.throws(
				() => validateDocAnswer({ ...answer, text, sources: [key] }, state),
				refusal({
					status: 422,
					error: "dated_snapshot_requires_caveat",
					items: [{ ...item, evidence_label: kind }],
				}),
			);
		}
	});

	test(`Doc accepts ISO and calendar dates with live-verification wording for ${kind}`, () => {
		for (const date of [snapshotDate, "February 3, 2025", "Feb 3, 2025"]) {
			const text = `As of ${date}. Verify current terms.`;
			const result = validateDocAnswer(
				{ ...answer, text, sources: [key] },
				state,
			);
			assert.ok("caveats" in result);
			assert.deepEqual(result.caveats, [
				{
					...item,
					kind,
					text:
						kind === "dated_lender_snapshot"
							? `Snapshot from ${snapshotDate} — verify live terms with lender`
							: `Last checked ${snapshotDate} — verify current source before relying`,
				},
			]);
		}
	});
}

test("Doc refuses proposals with conflicting source and target references", () => {
	assert.throws(
		() =>
			validateDocAnswer(
				{
					...answer,
					proposal: {
						kind: "note",
						text: "Example note.",
						source: dealKey,
						target: { ref: { kind: "deal", id: otherDealId } },
					},
				},
				dealState,
			),
		refusal({
			status: 422,
			error: "ambiguous_proposal_target",
			fields: ["proposal.source", "proposal.target"],
		}),
	);
});

test("Doc requires a citation to the exact proposal target", () => {
	const other = {
		ref: { kind: "deal", id: otherDealId },
		label: "Another example deal",
		href: `/deals/${otherDealId}`,
	} as const;
	const state: DocClaimState = {
		reads: 2,
		sources: { [dealKey]: deal, [otherDealKey]: other },
	};
	const proposal = {
		kind: "note",
		text: "Example note.",
		source: otherDealKey,
	};
	assert.throws(
		() => validateDocAnswer({ ...answer, proposal }, state),
		refusal({
			status: 422,
			error: "proposal_target_not_cited",
			missing_keys: [otherDealKey],
		}),
	);
	assert.deepEqual(
		validateDocAnswer({ ...answer, sources: [otherDealKey], proposal }, state)
			.proposal,
		{ kind: "note", text: "Example note.", target: other },
	);
});

test("Doc gives at most five field names for invalid proposals without exposing values", () => {
	const value = { example: "Example private draft excerpt" };
	assert.throws(
		() =>
			validateDocAnswer(
				{
					...answer,
					proposal: {
						kind: "unexpected",
						recipients: value,
						basis: value,
						subject: value,
						body: value,
						lines: value,
						source: value,
						text: value,
					},
				},
				dealState,
			),
		refusal({
			status: 422,
			error: "invalid_answer_shape",
			fields: [
				"proposal.kind",
				"proposal.recipients",
				"proposal.basis.reason",
				"proposal.basis.evidence",
				"proposal.basis",
			],
		}),
	);
});
