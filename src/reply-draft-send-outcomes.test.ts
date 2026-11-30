import assert from "node:assert/strict";
import { test } from "node:test";
import fixture from "./fixtures/home-mail-send-outcomes.json" with {
	type: "json",
};
import {
	reconcileSendOutcomes,
	recordSendFailure,
	retrySendCopy,
	type SendAttempt,
} from "./reply-drafts.ts";

const { attempts, capture, confirmed_at, failure, retry_attempt_id } = fixture;
const pending = (identity: (typeof attempts)["pending"]): SendAttempt => ({
	...identity,
	outcome: { status: "pending" },
});
const binding = { ...attempts.confirmed, binding_id: capture.binding_id };
const unfiledCapture = { ...capture, email_activity_id: null };
const lookalike = {
	...capture,
	binding_id: null,
	sent_item_id: "sample-lookalike",
};
const confirm = {
	bindings: [binding],
	captures: [capture, lookalike],
	confirmed_at,
};
const refusal = {
	...attempts.failed,
	...failure,
	kind: "not_submitted",
} as const;

for (const first of ["bound send record", "Sent capture"] as const)
	test(`managed send outcomes reconcile when the ${first} arrives first`, () => {
		const card = [
			pending(attempts.confirmed),
			pending(attempts.pending),
			pending(attempts.failed),
		];
		const partial = reconcileSendOutcomes(card, {
			bindings: first === "bound send record" ? [binding] : [],
			captures: first === "Sent capture" ? [capture] : [],
			confirmed_at,
		});
		assert.deepEqual(partial, card);
		const [sent, waiting, failed] = reconcileSendOutcomes(
			recordSendFailure(partial, refusal),
			confirm,
		);
		assert.deepEqual(sent, {
			...attempts.confirmed,
			outcome: {
				status: "confirmed_sent",
				sent_item_id: capture.sent_item_id,
				sent_at: null,
				confirmed_at,
				email_activity_id: capture.email_activity_id,
			},
		});
		assert.deepEqual(waiting, pending(attempts.pending));
		assert.deepEqual(failed, {
			...attempts.failed,
			outcome: { status: "failed", ...failure },
		});
	});

test("managed send outcomes recover from the stored Sent capture and link filing once", () => {
	const sent = reconcileSendOutcomes([pending(attempts.confirmed)], {
		...confirm,
		captures: [unfiledCapture],
	});
	assert.deepEqual(sent[0]?.outcome, {
		status: "confirmed_sent",
		sent_item_id: capture.sent_item_id,
		sent_at: null,
		confirmed_at,
		email_activity_id: null,
	});
	const filed = reconcileSendOutcomes(sent, {
		...confirm,
		confirmed_at: "2026-01-03T12:00:00.000Z",
	});
	assert.deepEqual(filed[0]?.outcome, {
		...sent[0]?.outcome,
		email_activity_id: capture.email_activity_id,
	});
	assert.deepEqual(reconcileSendOutcomes(filed, confirm), filed);
	assert.deepEqual(
		reconcileSendOutcomes(filed, { ...confirm, captures: [unfiledCapture] }),
		filed,
	);
});

test("managed send outcomes require a unique, same-mailbox binding of the approved attempt", () => {
	const card = [pending(attempts.confirmed), pending(attempts.pending)];
	for (const evidence of [
		{ bindings: [] },
		{ captures: [] },
		{ captures: [lookalike] },
		{ captures: [{ ...capture, mailbox_user_id: attempts.failed.draft_id }] },
		{
			captures: [capture, { ...capture, sent_item_id: "sample-second-match" }],
		},
		{ captures: [capture, { ...capture, binding_id: "sample-other-binding" }] },
		{ bindings: [binding, { ...binding, binding_id: "sample-other-binding" }] },
		{ bindings: [{ ...binding, approved_revision: 1 }] },
		{ bindings: [{ ...binding, draft_id: attempts.pending.draft_id }] },
		{ bindings: [{ ...binding, attempt_id: attempts.pending.attempt_id }] },
		{ bindings: [{ ...binding, mailbox_user_id: attempts.failed.draft_id }] },
		{
			bindings: [
				binding,
				{ ...attempts.pending, binding_id: binding.binding_id },
			],
		},
	]) {
		assert.deepEqual(
			reconcileSendOutcomes(card, { ...confirm, ...evidence }),
			card,
			JSON.stringify(evidence),
		);
	}
	const recorded = reconcileSendOutcomes(card, confirm);
	assert.deepEqual(
		reconcileSendOutcomes(recorded, {
			...confirm,
			bindings: [{ ...attempts.pending, binding_id: binding.binding_id }],
		}),
		recorded,
	);
});

test("managed send outcomes retry only the proven non-submission once and ignore stale outcomes", () => {
	const card = reconcileSendOutcomes(
		recordSendFailure(Object.values(attempts).map(pending), refusal),
		confirm,
	);
	const retry = {
		actor_user_id: attempts.failed.mailbox_user_id,
		previous_attempt_id: attempts.failed.attempt_id,
		attempt_id: retry_attempt_id,
	};
	const laterDelivery = {
		...attempts.pending,
		...failure,
		kind: "delivery_report",
	} as const;
	assert.deepEqual(recordSendFailure(card, laterDelivery), card);
	assert.deepEqual(
		recordSendFailure(card, { ...laterDelivery, ...attempts.confirmed }),
		card,
	);
	assert.deepEqual(
		recordSendFailure(card, { ...laterDelivery, ...attempts.failed }),
		card,
	);
	assert.deepEqual(
		recordSendFailure(card, { ...refusal, ...attempts.confirmed }),
		card,
	);
	assert.deepEqual(
		recordSendFailure(card, { ...refusal, approved_revision: 1 }),
		card,
	);
	assert.deepEqual(
		recordSendFailure(card, {
			...refusal,
			mailbox_user_id: attempts.pending.draft_id,
		}),
		card,
	);
	assert.deepEqual(
		retrySendCopy(card, { ...retry, actor_user_id: attempts.pending.draft_id }),
		card,
	);
	assert.deepEqual(
		retrySendCopy(card, {
			...retry,
			previous_attempt_id: attempts.pending.attempt_id,
		}),
		card,
	);
	assert.deepEqual(
		retrySendCopy(card, {
			...retry,
			previous_attempt_id: attempts.confirmed.attempt_id,
		}),
		card,
	);
	assert.deepEqual(
		retrySendCopy(card, {
			...retry,
			attempt_id: attempts.confirmed.attempt_id,
		}),
		card,
	);

	const retried = retrySendCopy(card, retry);
	assert.deepEqual(retried, [
		card[0],
		card[1],
		pending({
			...attempts.failed,
			attempt_id: retry_attempt_id,
			approved_revision: attempts.failed.approved_revision + 1,
		}),
	]);
	assert.deepEqual(retrySendCopy(retried, retry), retried);
	assert.deepEqual(
		retrySendCopy(retried, { ...retry, attempt_id: "sample-other-retry" }),
		retried,
	);
	assert.deepEqual(recordSendFailure(retried, refusal), retried);
	assert.deepEqual(
		reconcileSendOutcomes(retried, {
			...confirm,
			bindings: [{ ...attempts.failed, binding_id: capture.binding_id }],
			captures: [{ ...capture, sent_item_id: "sample-old-attempt-sent-item" }],
		}),
		retried,
	);
});
