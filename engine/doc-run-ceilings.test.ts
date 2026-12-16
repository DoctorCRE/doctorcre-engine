import assert from "node:assert/strict";
import { test } from "node:test";
import { docRunCeilings, reachedDocCeiling } from "./doc-run-ceilings.ts";

for (const [kind, seconds] of [
	["date_ahead", 180],
	["deal_quiet", 180],
	["deal_no_next_step", 180],
	["email_unanswered", 300],
	["call_finished", 300],
	["signed_document_filed", 300],
	["development_match", 600],
	["weekly_practice_list", 600],
	["portal_upload", 600],
	["website_inquiry", 600],
	["collector_failed", 600],
	["chat", 600],
	["mail", 180],
] as const) {
	test(`${kind} stops at ${seconds} seconds or 25 cents`, () => {
		assert.deepEqual(docRunCeilings[kind], {
			runCeilingSeconds: seconds,
			spendCeilingCents: 25,
		});
		assert.equal(reachedDocCeiling(kind, seconds - 1, 24), false);
		assert.equal(reachedDocCeiling(kind, seconds, 0), true);
		assert.equal(reachedDocCeiling(kind, 0, 25), true);
		assert.equal(reachedDocCeiling(kind, seconds + 1, 26), true);
	});
}
