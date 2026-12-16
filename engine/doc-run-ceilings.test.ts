import assert from "node:assert/strict";
import { test } from "node:test";
import { docRunCeilings, reachedDocCeiling } from "./doc-run-ceilings.ts";

for (const [kind, seconds] of [
	["date_ahead", 1200],
	["deal_quiet", 1200],
	["deal_no_next_step", 1200],
	["email_unanswered", 1200],
	["call_finished", 1200],
	["signed_document_filed", 1200],
	["development_match", 1200],
	["weekly_practice_list", 1200],
	["portal_upload", 1200],
	["website_inquiry", 1200],
	["collector_failed", 1200],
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
