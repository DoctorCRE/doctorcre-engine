import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type MailDirection,
	readCommitment,
	resolveDue,
} from "./commitments.ts";

const monday = "2026-12-07";
const wednesday = "2026-12-09";
const promise = "I will send the budget Friday";
const request = "Please send the budget Friday";

function read(direction: MailDirection, quote: string, today = wednesday) {
	return readCommitment(
		{ direction, sentOn: monday, today },
		{
			speech: quote === promise ? "promise" : "request",
			what: "Send the budget",
			quote,
			due: "Friday",
		},
	);
}

test("a promise and a request for the same budget put opposite parties on the hook in both directions", () => {
	assert.deepEqual(
		[read("inbound", promise), read("inbound", request)].map((c) => [
			c?.owes,
			c?.move,
		]),
		[
			["counterparty", "chase"],
			["partner", "answer"],
		],
	);
	assert.deepEqual(
		[read("sent", promise), read("sent", request)].map((c) => [
			c?.owes,
			c?.move,
		]),
		[
			["partner", "answer"],
			["counterparty", "chase"],
		],
	);
});

test("a stated speech that contradicts the quote's wording is refused", () => {
	const said = { what: "Send the budget", due: "Friday" };
	const mail = {
		direction: "inbound",
		sentOn: monday,
		today: wednesday,
	} as const;
	assert.equal(
		readCommitment(mail, { ...said, speech: "request", quote: promise }),
		null,
	);
	assert.equal(
		readCommitment(mail, { ...said, speech: "promise", quote: request }),
		null,
	);
	assert.equal(
		readCommitment(mail, {
			...said,
			speech: "promise",
			quote: "I will send the budget soon",
		}),
		null,
		"a date absent from the quote is refused",
	);
});

test("a chase holds until the day after the promised date, and an answer owed never holds", () => {
	assert.equal(read("inbound", promise)?.hold_until, "2026-12-12");
	assert.equal(
		read("inbound", promise, "2026-12-11")?.hold_until,
		"2026-12-12",
	);
	assert.equal(read("inbound", promise, "2026-12-14")?.hold_until, null);
	assert.equal(read("inbound", request)?.hold_until, null);
	assert.equal(read("sent", promise)?.hold_until, null);
});

test("relative dates resolve from the Central day the email was sent", () => {
	const due = (phrase: string, sentOn = monday) => resolveDue(phrase, sentOn);
	assert.deepEqual(due("Friday"), { on: "2026-12-11" });
	assert.deepEqual(due("by this Fri."), { on: "2026-12-11" });
	assert.deepEqual(due("tomorrow"), { on: "2026-12-08" });
	assert.deepEqual(due("today"), { on: monday });
	assert.deepEqual(due("end of the week"), { on: "2026-12-11" });
	assert.deepEqual(due("next week"), { on: "2026-12-18" });
	assert.deepEqual(due("Monday", "2026-12-11"), { on: "2026-12-14" });
	assert.deepEqual(due("Dec 18th"), { on: "2026-12-18" });
	assert.deepEqual(due("1/5"), { on: "2027-01-05" });
	assert.deepEqual(due("2026-12-21"), { on: "2026-12-21" });
});

test("an ambiguous date is kept to ask about instead of guessed", () => {
	for (const phrase of ["Monday", "next Friday", "soon", "Feb 30", "this week"])
		assert.deepEqual(
			resolveDue(phrase, phrase === "this week" ? "2026-12-12" : monday),
			{
				ask: phrase,
			},
		);
});
