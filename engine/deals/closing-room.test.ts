import assert from "node:assert/strict";
import { test } from "node:test";
import {
	type ClosingFacts,
	closingRoomOf,
	type FiledText,
	type PaymentEmail,
	signatureOf,
} from "./closing-room.ts";

type Subject = Parameters<typeof closingRoomOf>[0];

const file = (id: string, name: string, kind: string | null, version = 1) => ({
	id,
	name,
	kind,
	version,
	supersedes_id: null,
});

const subject = (overrides: Partial<Subject> = {}): Subject => ({
	id: "deal-1",
	name: "Example Clinic Purchase",
	kind: "purchase",
	phase: "closing",
	cohort: "open",
	parked: false,
	client_name: "Example Dental PLLC",
	client_email: "client@example.test",
	closed_value: null,
	participants: [
		{
			role: "attorney",
			name: "Example Counsel",
			email: "counsel@example.test",
			phone: "555-0100",
		},
	],
	critical_dates: [
		{ id: "d1", label: "Closing", due_on: "2027-01-15", status: "open" },
		{
			id: "d2",
			label: "Due diligence ends",
			due_on: "2027-01-05",
			status: "proposed",
		},
		{ id: "d3", label: "Old date", due_on: "2026-11-01", status: "done" },
	],
	next_actions: [
		{
			status: "open",
			display_title: "Order the survey",
			due_on: "2027-01-03",
		},
		{ status: "done", display_title: "Send the LOI", due_on: null },
	],
	documents: [
		file("statement", "Example closing statement.pdf", "other"),
		file("psa", "Example purchase agreement.pdf", "other", 2),
	],
	lease: null,
	offers: [],
	thread: [],
	correspondence: [],
	...overrides,
});

const text = (
	id: string,
	pages: string[],
	coverage = "complete",
): FiledText => ({
	id,
	status: pages.some((page) => page.trim()) ? "produced" : coverage,
	coverage,
	pages,
});

const email = (
	activity_id: string,
	subject: string,
	body: string,
): PaymentEmail => ({
	activity_id,
	happened_at: "2027-01-10 15:00:00+00",
	sender: "escrow@example.test",
	subject,
	body,
});

const facts = (overrides: Partial<ClosingFacts> = {}): ClosingFacts => ({
	files: [
		text("statement", [
			"Settlement statement\nBuyer: ________\nSeller: ________",
		]),
		text("psa", [
			"PURCHASE AGREEMENT between Example Dental PLLC and Example Seller LLC",
			"DocuSign Envelope ID: 0000\nSigned by: Example Buyer",
		]),
	],
	emails: [],
	...overrides,
});

test("signatures read from page text: blank lines are unsigned, e-sign marks signed, scans unreadable", () => {
	assert.equal(
		signatureOf(text("a", ["By: __________"])).signature,
		"unsigned",
	);
	assert.equal(
		signatureOf(text("a", ["Electronically signed by Example Buyer"]))
			.signature,
		"signed",
	);
	assert.equal(
		signatureOf(text("a", ["CLOSING STATEMENT"])).signature,
		"unverified",
	);
	assert.deepEqual(signatureOf(text("a", [], "no_text")), {
		signature: "unreadable",
		reason: "no page has readable text",
	});
	assert.deepEqual(signatureOf(text("a", ["Statement", ""], "partial")), {
		signature: "unreadable",
		reason: "some pages have no readable text",
	});
	assert.equal(signatureOf(undefined).signature, "unreadable");
});

test("an unsigned closing statement blocks marking the deal won", () => {
	const room = closingRoomOf(subject(), facts());
	assert.deepEqual(room.closing_statement, {
		state: "unsigned",
		document: {
			id: "statement",
			name: "Example closing statement.pdf",
			kind: "other",
			version: 1,
			signature: "unsigned",
			reason: "a signature line is blank",
		},
		blocks_won: true,
		message: "Unsigned closing statement — cannot mark deal won",
	});
	assert.ok(
		room.questions.includes("When will the signed closing statement be filed?"),
	);
});

test("an unreadable scanned closing statement also blocks marking the deal won", () => {
	const room = closingRoomOf(
		subject(),
		facts({ files: [text("statement", [], "no_text")] }),
	);
	assert.equal(room.closing_statement.state, "unreadable");
	assert.equal(room.closing_statement.blocks_won, true);
	assert.equal(
		room.closing_statement.message,
		"Unreadable closing statement — verify signatures before closing",
	);
	assert.deepEqual(room.payment.unreadable, [
		{
			id: "statement",
			name: "Example closing statement.pdf",
			reason: "no page has readable text",
		},
	]);
	const unread = closingRoomOf(subject(), facts({ files: [] }));
	assert.equal(unread.closing_statement.state, "unreadable");
	assert.equal(unread.closing_statement.blocks_won, true);
});

test("only a signed closing statement clears the won blocker", () => {
	const room = closingRoomOf(
		subject(),
		facts({
			files: [
				text("statement", [
					"Closing statement\n/s/ Example Buyer\n/s/ Example Seller",
				]),
			],
		}),
	);
	assert.equal(room.closing_statement.state, "signed");
	assert.equal(room.closing_statement.blocks_won, false);
	const none = closingRoomOf(subject({ documents: [] }), facts({ files: [] }));
	assert.equal(none.closing_statement.state, "missing");
	assert.equal(none.closing_statement.document, null);
});

test("readiness reconciles each closing fact and names what is missing", () => {
	const room = closingRoomOf(subject(), facts());
	const states = Object.fromEntries(
		room.readiness.map(({ key, state, detail }) => [key, { state, detail }]),
	);
	assert.deepEqual(states, {
		entity: {
			state: "ready",
			detail: "Example Dental PLLC appears in the final agreement text.",
		},
		attorney: {
			state: "ready",
			detail: "Example Counsel · counsel@example.test · 555-0100",
		},
		title: { state: "missing", detail: "No title contact on file." },
		conditions: { state: "verify", detail: "1 open step." },
		signatures: {
			state: "missing",
			detail:
				"Example purchase agreement.pdf: Signed; Example closing statement.pdf: Not signed",
		},
		estoppel: {
			state: "verify",
			detail: "No estoppel filed. Confirm whether one is required.",
		},
		critical_dates: { state: "verify", detail: "2 open, 1 still proposed." },
		final_agreements: {
			state: "ready",
			detail: "Example purchase agreement.pdf version 2",
		},
		executed_comparable: {
			state: "missing",
			detail: "No final sale terms recorded.",
		},
		cpa_lease_back: { state: "verify", detail: "No CPA on file." },
	});
	assert.deepEqual(room.conditions, ["Order the survey · due 2027-01-03"]);
	assert.deepEqual(room.dates, [
		{ id: "d1", label: "Closing", on: "2027-01-15", status: "confirmed" },
		{
			id: "d2",
			label: "Due diligence ends",
			on: "2027-01-05",
			status: "proposed",
		},
	]);
	assert.deepEqual(room.questions, [
		"Has the client's CPA reviewed the purchase structure and the buying entity?",
		"Is an estoppel certificate required before closing, and who is collecting it?",
		"When will the signed closing statement be filed?",
	]);
});

test("a lease with title, estoppel, lease-back and executed terms on file reads ready", () => {
	const room = closingRoomOf(
		subject({
			kind: "lease",
			client_name: null,
			participants: [
				{ role: "title", name: "Example Title Co", email: null, phone: null },
				{ role: "cpa", name: "Example CPA", email: null, phone: null },
			],
			documents: [
				file("lease", "Example lease.pdf", "lease"),
				file("estoppel", "Example estoppel certificate.pdf", "other"),
			],
			lease: { executed_on: "2027-01-02" },
			thread: [{ text: "Seller wants a lease-back for 12 months." }],
		}),
		facts({
			files: [
				text("lease", ["/s/ Example Tenant"]),
				text("estoppel", ["Digitally signed by Example Tenant"]),
			],
		}),
	);
	const byKey = new Map(room.readiness.map((item) => [item.key, item]));
	assert.equal(byKey.get("entity")?.state, "missing");
	assert.equal(byKey.get("attorney")?.detail, "No attorney on file.");
	assert.equal(byKey.get("title")?.state, "ready");
	assert.equal(byKey.get("estoppel")?.state, "ready");
	assert.equal(byKey.get("signatures")?.state, "ready");
	assert.equal(
		byKey.get("executed_comparable")?.detail,
		"Executed lease recorded, signed 2027-01-02.",
	);
	assert.equal(
		byKey.get("cpa_lease_back")?.detail,
		"CPA on file: Example CPA. A lease-back is part of this deal.",
	);
	assert.ok(
		room.questions.includes(
			"Do the final agreements state the lease-back rent, term and start date?",
		),
	);
	assert.equal(room.closing_statement.blocks_won, false);
});

test("the closing and document packets stay separate drafts with no routing numbers", () => {
	const room = closingRoomOf(
		subject({
			participants: [
				{
					role: "attorney",
					name: "Example Counsel",
					email: "counsel@example.test",
					phone: null,
				},
				{
					role: "title",
					name: "Example Title Co",
					email: "title@example.test",
					phone: null,
				},
			],
		}),
		facts({
			emails: [
				email(
					"m1",
					"Wire instructions",
					"Routing number 111000025, account number 123456789.",
				),
			],
		}),
	);
	const { closing, documents } = room.packets;
	assert.equal(
		closing.to,
		"Example Counsel, Example Title Co, Example Dental PLLC",
	);
	assert.deepEqual(closing.emails, [
		"counsel@example.test",
		"title@example.test",
		"client@example.test",
	]);
	assert.equal(
		closing.subject,
		"Example Clinic Purchase: closing coordination",
	);
	assert.match(
		closing.body,
		/Closing statement: Unsigned closing statement — cannot mark deal won/,
	);
	assert.match(closing.body, /Order the survey · due 2027-01-03/);
	assert.match(
		closing.body,
		/confirm any wire or payment instruction by phone/,
	);
	assert.equal(documents.to, "Example Dental PLLC");
	assert.deepEqual(documents.emails, ["client@example.test"]);
	assert.equal(documents.subject, "Example Clinic Purchase: final documents");
	assert.match(
		documents.body,
		/- Example purchase agreement\.pdf · Other · version 2 · Signed/,
	);
	assert.match(
		documents.body,
		/- Example closing statement\.pdf · Other · version 1 · Not signed/,
	);
	assert.match(
		documents.body,
		/Nothing has been posted to the client portal\./,
	);
	for (const packet of [closing, documents]) {
		assert.doesNotMatch(packet.body, /111000025|123456789/);
		assert.doesNotMatch(packet.body, /Wire instructions/);
	}
	assert.doesNotMatch(JSON.stringify(room), /111000025|123456789/);
});

test("changed or conflicting payment instructions raise an alert for a callback", () => {
	const room = closingRoomOf(
		subject(),
		facts({
			emails: [
				email(
					"m2",
					"Updated wire instructions",
					"Please disregard the previous instructions. New routing 026009593, account number 987654321.",
				),
				email(
					"m1",
					"Wire instructions",
					"Routing number 111000025, account number 123456789.",
				),
			],
		}),
	);
	const kinds = room.payment.alerts.map(({ kind }) => kind);
	assert.deepEqual(kinds, ["changed", "conflicting", "conflicting"]);
	assert.match(
		room.payment.alerts[0]?.summary ?? "",
		/^Changed payment instructions in the email "Updated wire instructions"/,
	);
	assert.match(room.payment.alerts[0]?.summary ?? "", /number already on file/);
	assert.match(
		room.payment.alerts[1]?.summary ?? "",
		/routing numbers \(ending 9593, ending 0025\)/,
	);
	assert.match(
		room.payment.alerts[2]?.summary ?? "",
		/account numbers \(ending 4321, ending 6789\)/,
	);
	assert.equal(room.payment.alerts[1]?.sources.length, 2);
	assert.equal(room.payment.mentions, 2);
});

test("payment instructions that differ between an email and a filed document conflict", () => {
	const room = closingRoomOf(
		subject({
			documents: [
				file("wire", "Example escrow wire instructions.pdf", "other"),
			],
		}),
		facts({
			files: [text("wire", ["Escrow wire instructions\nABA 111000025"])],
			emails: [email("m1", "Funding", "Wire to ABA 026009593 tomorrow.")],
		}),
	);
	assert.deepEqual(
		room.payment.alerts.map(({ kind, sources }) => ({ kind, sources })),
		[
			{
				kind: "conflicting",
				sources: [
					'the email "Funding" from escrow@example.test on 2027-01-10',
					"Example escrow wire instructions.pdf",
				],
			},
		],
	);
});

test("ordinary emails and one consistent instruction raise no payment alert", () => {
	const quiet = closingRoomOf(
		subject(),
		facts({
			emails: [
				email(
					"m1",
					"Tour follow-up",
					"Thanks for the tour. New account manager starts Monday.",
				),
				email("m2", "Closing", "See you at closing on the 15th."),
			],
		}),
	);
	assert.deepEqual(quiet.payment.alerts, []);
	assert.equal(quiet.payment.mentions, 0);
	const consistent = closingRoomOf(
		subject(),
		facts({
			emails: [
				email("m1", "Wire instructions", "Routing number 111000025."),
				email(
					"m2",
					"Re: Wire instructions",
					"Confirming routing number 111000025.",
				),
			],
		}),
	);
	assert.deepEqual(consistent.payment.alerts, []);
	assert.equal(consistent.payment.mentions, 2);
});
