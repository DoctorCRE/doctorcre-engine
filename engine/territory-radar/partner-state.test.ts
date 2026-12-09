import assert from "node:assert/strict";
import { test } from "node:test";
import { partnerStateChange } from "./partner-state.ts";

test("partners can set, change or clear state", () => {
	assert.equal(
		partnerStateChange({ current: null, requested: "watching" }),
		"insert",
	);
	assert.equal(
		partnerStateChange({ current: "watching", requested: "pinned" }),
		"update",
	);
	assert.equal(
		partnerStateChange({ current: "pinned", requested: null }),
		"delete",
	);
	assert.equal(
		partnerStateChange({ current: "dismissed", requested: "dismissed" }),
		"unchanged",
	);
	assert.equal(
		partnerStateChange({ current: null, requested: "starred" }),
		"invalid_state",
	);
	assert.equal(
		partnerStateChange({ current: null, requested: null }),
		"unchanged",
	);
});
