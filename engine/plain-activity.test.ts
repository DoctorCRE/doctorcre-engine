import assert from "node:assert/strict";
import { test } from "node:test";
import {
	activitySender,
	activityWhen,
	emailActivity,
	emailTopic,
} from "./plain-activity.ts";

test("recent days follow Central midnight in winter and summer", () => {
	for (const [at, today, when] of [
		["2026-01-01", "2026-01-01", "today"],
		["2026-01-01T05:59:59Z", "2026-01-01", "yesterday"],
		["2026-01-01T06:00:00Z", "2026-01-01", "today"],
		["2026-07-01T04:59:59Z", "2026-07-01", "yesterday"],
		["2026-07-01T05:00:00Z", "2026-07-01", "today"],
		["2026-12-11T03:30:00Z", "2026-12-12", "on Thursday"],
		["2025-12-31T18:00:00Z", "2026-01-06", "on Wednesday"],
		["2025-12-30T18:00:00Z", "2026-01-06", "on Dec 30, 2025"],
		["2026-12-10T18:00:00Z", "2026-12-17", "on Dec 10"],
		["2026-12-10T18:00:00Z", "2026-12-09", "on Dec 10"],
	] as const) {
		assert.equal(activityWhen(at, today), when, at);
	}
});

const properties = [
	{ name: "Example Plaza", address: "100 Example Avenue, Sample City" },
];

test("subject cleanup removes only a known property and preserves names and acronyms", () => {
	for (const [subject, topic] of [
		[
			"  RE: fw: Fwd: 100 Example Ave. - NNN CAM RFP LOI TI  ",
			"NNN CAM RFP LOI TI",
		],
		["Example Plaza — Alex Taylor Example", "Alex Taylor Example"],
		["100 Example Avenue, Sample City: McExample LLC", "McExample LLC"],
		["Re: 100 Other Ave - LOI", "100 Other Ave - LOI"],
		["100 Example Ave, Other City - TI", "100 Example Ave, Other City - TI"],
		["Re: Example Plaza", "Example Plaza"],
		["Fwd: We will tour Dec 10", "We will tour Dec 10"],
		["Re: Fw: ", ""],
	] as const) {
		assert.equal(emailTopic(subject, properties), topic, subject);
	}
});

const contacts = [
	{
		name: "Alex Example",
		email: "build@example.test",
		role: "general_contractor",
	},
	{ name: "ALEX  EXAMPLE", email: "legal@example.test", role: "attorney" },
	{ name: "Sample Firm", email: null, role: "title" },
];

test("a unique address takes precedence over names and only a unique full name identifies a role", () => {
	for (const [sender, sender_name, label] of [
		[" BUILD@example.test ", "Sample Firm", "General Contractor"],
		["legal@example.test", null, "Attorney"],
		[null, " sample   firm ", "Title"],
		["other@example.test", " Alex Example ", "Alex Example"],
		["other@example.test", "Alex", "Alex"],
		["other@example.test", "  ", "other@example.test"],
	] as const) {
		assert.equal(activitySender({ sender, sender_name }, contacts), label);
	}
});

test("a shared address leaves the recorded label even when one name matches", () => {
	const sender = "shared@example.test";
	const parties = [
		{ name: "Example Owner", email: sender, role: "landlord" },
		{ name: "Example Bank", email: sender, role: "lender" },
	];
	assert.equal(
		activitySender({ sender, sender_name: "Example Bank" }, parties),
		"Example Bank",
	);
});

test("a recorded partner keeps their name and a missing role leaves the sender label", () => {
	const sender = "partner@example.test";
	const email = { sender, sender_name: "Example Partner" };
	const contact = { name: null, email: sender, role: null };
	assert.equal(activitySender(email, [contact]), "Example Partner");
	assert.equal(activitySender(email, [{ ...contact, actor: "joe" }]), "Joe");
});

test("missing activity facts supply no words", () => {
	for (const blank of [null, ""]) {
		assert.equal(activityWhen(blank, "2026-12-12"), "");
		assert.equal(emailTopic(blank, properties), "");
		assert.equal(
			activitySender({ sender: blank, sender_name: blank }, contacts),
			"",
		);
	}
});

test("email lines keep the direction and use only an unambiguous role", () => {
	for (const [summary, expected] of [
		["Email from Alex Example: Re: LOI", "LOI from Alex Example"],
		[
			"Email from Alex Example <build@example.test>: Fwd: Example Plaza - HVAC",
			"HVAC from General Contractor",
		],
		["Email to Sample Firm: Re: Lease", "Lease to Sample Firm"],
		["Email from demo@example.test: (no subject)", "Email without a subject"],
		["Confirmed availability for Monday", "Confirmed availability for Monday"],
	] as const) {
		assert.equal(emailActivity({ summary, contacts, properties }), expected);
	}
});
