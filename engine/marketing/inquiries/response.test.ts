import assert from "node:assert/strict";
import { test } from "node:test";
import { nextContact } from "./response.ts";

const input = {
	received: "2026-03-06T19:00:00Z",
	attempted: null,
	replied: false,
	zone: "America/New_York",
	phone: true,
	email: false,
	text: false,
	timing: null,
};

test("callback hours use the prospect's verified time zone across DST", () => {
	const after = new Date("2026-03-08T00:01:00Z");
	const later = new Date("2026-03-08T01:01:00Z");
	assert.ok(nextContact(input, after).actions.includes("call"));
	assert.deepEqual(nextContact(input, later).actions, []);
	assert.match(nextContact(input, later).next, /2026-03-08.*8/);
	assert.deepEqual(nextContact({ ...input, email: true }, later).actions, [
		"email",
	]);
	assert.deepEqual(nextContact({ ...input, zone: null }, after).actions, []);
	assert.deepEqual(
		nextContact(input, new Date("2026-03-08T12:00:00Z")).actions,
		["call"],
	);
});

test("a missed reminder produces one current decision and a reply ends the cadence", () => {
	const after = new Date("2026-03-12T15:00:00Z");
	const attempted = "2026-03-06T20:10:00Z";
	assert.match(nextContact({ ...input, attempted }, after).next, /Day 3/);
	assert.match(
		nextContact({ ...input, attempted: after.toISOString() }, after).next,
		/2026-03-13/,
	);
	assert.deepEqual(
		nextContact({ ...input, attempted, replied: true }, after).actions,
		[],
	);
	assert.match(
		nextContact(
			{ ...input, attempted: "2026-03-20T15:00:00Z" },
			new Date("2026-03-22T16:00:00Z"),
		).next,
		/close/i,
	);
});
