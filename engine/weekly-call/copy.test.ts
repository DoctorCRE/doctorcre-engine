import assert from "node:assert/strict";
import { test } from "node:test";
import { checkWeeklyCopy, copyUnits, spellDate } from "./copy.ts";
import type { VerifiedPacket } from "./projection.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const source = (kind: "tour_plan" | "next_step" | "email", n: number) => ({
	kind,
	id: id(n),
	revision: "r1",
});
const client: VerifiedPacket = {
	state: "verified",
	audience: "client",
	role: "client",
	party_id: id(1),
	contact_id: id(1),
	basis: "a".repeat(64),
	facts: [
		{
			kind: "tour",
			source: source("tour_plan", 10),
			status: "scheduled",
			on: "2026-12-18",
		},
		{
			kind: "request",
			source: source("next_step", 11),
			role: "client",
			party_id: id(1),
			due_on: "2026-12-21",
		},
	],
};
const lender: VerifiedPacket = {
	state: "verified",
	audience: "vendor",
	role: "lender",
	party_id: id(2),
	contact_id: id(3),
	basis: "b".repeat(64),
	facts: [
		{
			kind: "schedule",
			source: source("email", 12),
			date_kind: "financing_deadline",
			on: "2027-01-08",
		},
		{
			kind: "request",
			source: source("next_step", 13),
			role: "lender",
			party_id: id(2),
			due_on: null,
		},
	],
};
const context = {
	reader_name: "Casey Example",
	sender_name: "Joe",
	week_of: "2026-12-14",
};
const units = copyUnits(client, context);
const safe = {
	subject: "This week's update",
	body: [
		"Hi Casey,",
		"",
		"Here is this week's update. Your tour is scheduled for December 18, 2026.",
		"We need your decision by December 21, 2026.",
		"",
		"Thanks,",
		"Joe",
	].join("\n"),
};
const edit = (from: string, to: string) => ({
	...safe,
	body: safe.body.replace(from, to),
});

test("dates are spelled in words without periods", () => {
	assert.equal(spellDate("2026-12-18"), "December 18, 2026");
	assert.equal(spellDate("2027-01-08"), "January 8, 2027");
});

test("a copy built from approved units in any order and length is current", () => {
	assert.deepEqual(checkWeeklyCopy(units, safe), { state: "current" });
	const reordered = {
		subject: "Update for the week of December 14, 2026",
		body: "Hello,\nPlease let us know your decision by December 21, 2026. We have your tour set for December 18, 2026.\nBest,\nJoe",
	};
	assert.deepEqual(checkWeeklyCopy(units, reordered), { state: "current" });
	const vendor = copyUnits(lender, {
		...context,
		reader_name: "Morgan Example",
	});
	assert.deepEqual(
		checkWeeklyCopy(vendor, {
			subject: "Weekly update",
			body: "Hi Morgan,\nThe financing deadline is January 8, 2027. Please complete the item we requested.\nThank you,\nJoe",
		}),
		{ state: "current" },
	);
});

test("pasted confidential wording, a changed date and a reversed meaning have no unit", () => {
	for (const [changed, sentence] of [
		[
			edit(
				"Here is this week's update.",
				"Here is this week's update. Our commission is MARKER-COMMISSION-7731.",
			),
			"Our commission is MARKER-COMMISSION-7731.",
		],
		[
			edit("December 18, 2026", "December 19, 2026"),
			"Your tour is scheduled for December 19, 2026.",
		],
		[
			edit("Your tour is scheduled", "Your tour is not scheduled"),
			"Your tour is not scheduled for December 18, 2026.",
		],
		[
			edit("We need your decision by", "We no longer need your decision by"),
			"We no longer need your decision by December 21, 2026.",
		],
	] as const)
		assert.deepEqual(checkWeeklyCopy(units, changed), {
			state: "blocked",
			reason: "unsupported_sentence",
			sentence,
		});
});

test("hidden characters, markup and links are refused before any sentence", () => {
	for (const hidden of [
		"\u200b",
		"\u202e",
		"\u00ad",
		"\u2060",
		"\ufeff",
		"\u0007",
	])
		assert.deepEqual(
			checkWeeklyCopy(units, edit("Your tour", `Your${hidden} tour`)),
			{ state: "blocked", reason: "hidden_character" },
			JSON.stringify(hidden),
		);
	assert.deepEqual(
		checkWeeklyCopy(units, { ...safe, subject: "Weekly update\u200b" }),
		{ state: "blocked", reason: "hidden_character" },
	);
	assert.deepEqual(checkWeeklyCopy(units, edit("Thanks,", "<b>Thanks,</b>")), {
		state: "blocked",
		reason: "markup",
	});
	assert.deepEqual(
		checkWeeklyCopy(
			units,
			edit("Thanks,", "See https://example.test/secret\nThanks,"),
		),
		{ state: "blocked", reason: "link" },
	);
});

test("a required ask cannot be dropped and no fact repeats", () => {
	assert.deepEqual(
		checkWeeklyCopy(
			units,
			edit("We need your decision by December 21, 2026.", ""),
		),
		{
			state: "blocked",
			reason: "missing_request",
			sentence: "We need your decision by December 21, 2026.",
		},
	);
	assert.deepEqual(
		checkWeeklyCopy(
			units,
			edit(
				"We need your decision",
				"We have your tour set for December 18, 2026. We need your decision",
			),
		),
		{
			state: "blocked",
			reason: "repeated_sentence",
			sentence: "We have your tour set for December 18, 2026.",
		},
	);
	assert.deepEqual(
		checkWeeklyCopy(units, {
			...safe,
			body: "Hi Casey,\nHere is this week's update.\nThanks,\nJoe",
		}),
		{ state: "blocked", reason: "no_fact" },
	);
});

test("the subject, greeting, closing and signature come only from their lists", () => {
	assert.deepEqual(
		checkWeeklyCopy(units, { ...safe, subject: "Urgent: wire the deposit" }),
		{
			state: "blocked",
			reason: "subject",
			sentence: "Urgent: wire the deposit",
		},
	);
	assert.deepEqual(
		checkWeeklyCopy(units, edit("Hi Casey,", "Hi Morgan,")).state,
		"blocked",
	);
	assert.deepEqual(
		checkWeeklyCopy(units, edit("\nJoe", "\nDell")).state,
		"blocked",
	);
	assert.deepEqual(
		checkWeeklyCopy(units, edit("Thanks,\n", "")).state,
		"blocked",
	);
});

test("two facts that render the same sentence are an ambiguous combination", () => {
	const twin: VerifiedPacket = {
		...lender,
		facts: [
			{
				kind: "request",
				source: source("next_step", 20),
				role: "lender",
				party_id: id(2),
				due_on: null,
			},
			{
				kind: "request",
				source: source("next_step", 21),
				role: "lender",
				party_id: id(2),
				due_on: null,
			},
		],
	};
	assert.deepEqual(
		checkWeeklyCopy(copyUnits(twin, context), {
			subject: "Weekly update",
			body: "Hi,\nPlease complete the item we requested.\nThanks,\nJoe",
		}),
		{
			state: "blocked",
			reason: "ambiguous_sentence",
			sentence: "Please complete the item we requested.",
		},
	);
});

test("no approved unit carries anything but the packet's own facts", () => {
	const all = [
		...units.subjects,
		...units.greetings,
		...units.transitions,
		...units.facts.flatMap(({ sentences }) => sentences),
		...units.closings,
	].join("\n");
	assert.equal(all.includes("2027"), false);
	assert.deepEqual(
		units.facts.map(({ required }) => required),
		[false, true],
	);
});
