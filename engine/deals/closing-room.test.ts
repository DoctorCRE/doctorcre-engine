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
	checklist: { phases: [] },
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
			'PURCHASE AGREEMENT between Example Dental PLLC ("Buyer") and Example Seller LLC ("Seller")',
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
			detail:
				"Example Dental PLLC appears in the final agreement text as the signing party.",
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
	assert.deepEqual(byKey.get("executed_comparable"), {
		key: "executed_comparable",
		label: "Executed comparable",
		state: "verify",
		detail:
			"Executed lease recorded, signed 2027-01-02. A partner has not checked the executed comp yet.",
	});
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
					"Routing number 999990002, account number 123456789.",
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
		assert.doesNotMatch(packet.body, /999990002|123456789/);
		assert.doesNotMatch(packet.body, /Wire instructions/);
	}
	assert.doesNotMatch(JSON.stringify(room), /999990002|123456789/);
});

test("changed or conflicting payment instructions raise an alert for a callback", () => {
	const room = closingRoomOf(
		subject(),
		facts({
			emails: [
				email(
					"m2",
					"Updated wire instructions",
					"Please disregard the previous instructions. New routing 999990003, account number 987654321.",
				),
				email(
					"m1",
					"Wire instructions",
					"Routing number 999990002, account number 123456789.",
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
		/routing numbers \(ending 0003, ending 0002\)/,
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
			files: [text("wire", ["Escrow wire instructions\nABA 999990002"])],
			emails: [email("m1", "Funding", "Wire to ABA 999990003 tomorrow.")],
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
				email("m1", "Wire instructions", "Routing number 999990002."),
				email(
					"m2",
					"Re: Wire instructions",
					"Confirming routing number 999990002.",
				),
			],
		}),
	);
	assert.deepEqual(consistent.payment.alerts, []);
	assert.equal(consistent.payment.mentions, 2);
});

test("instructions, a bare envelope ID or a pending signer never count as a signed closing statement", () => {
	for (const page of [
		"Closing statement\nThis must be signed by both parties.",
		"Closing statement\nDocuSign Envelope ID: 1A2B3C4D-0000",
		"Closing statement\nBuyer: /s/ Example Buyer\nSeller: [pending]",
		"Closing statement\nTo be electronically signed by Example Seller",
		"Closing statement\nThis must be signed by Buyer and Seller.",
		"Closing statement\nBuyer: /s/ Example Buyer\nSeller:",
		"Closing statement\nBuyer: /s/ Example Buyer\nSeller:\nDate:",
		"Closing statement\r\nBuyer: /s/ Example Buyer\r\nSeller:\r\nDate:",
		"Closing statement\rBuyer: /s/ Example Buyer\rSeller:\rDate:",
	]) {
		const room = closingRoomOf(
			subject(),
			facts({ files: [text("statement", [page])] }),
		);
		assert.notEqual(room.closing_statement.state, "signed", page);
		assert.equal(room.closing_statement.blocks_won, true, page);
	}
	assert.deepEqual(
		signatureOf(text("a", ["Buyer: /s/ Example Buyer\nSeller: [pending]"])),
		{ signature: "unverified", reason: "a signature is still pending" },
	);
	assert.deepEqual(
		signatureOf(text("a", ["Buyer: /s/ Example Buyer\r\nSeller:\r\nDate:"])),
		{ signature: "unverified", reason: "a signature line is empty" },
	);
});

test("a newer signed survey or many newer agreements never hide the settlement statement", () => {
	const survey = closingRoomOf(
		subject({
			documents: [
				file("survey", "Example ALTA survey (signed).pdf", "other"),
				file("statement", "Example settlement statement.pdf", "other"),
			],
		}),
		facts({
			files: [
				text("survey", ["ALTA/NSPS Land Title Survey\n/s/ Example Surveyor"]),
				text("statement", ["Settlement statement\nBuyer: ________"]),
			],
		}),
	);
	assert.equal(survey.closing_statement.document?.id, "statement");
	assert.equal(survey.closing_statement.state, "unsigned");
	assert.equal(survey.closing_statement.blocks_won, true);

	const amendments = Array.from({ length: 12 }, (_, index) =>
		file(
			`amendment-${index + 1}`,
			`Example amendment ${index + 1}.pdf`,
			"amendment",
		),
	);
	const crowded = closingRoomOf(
		subject({
			documents: [
				...amendments,
				file("statement", "Example closing statement.pdf", "other"),
				file("wire", "Example wire instructions.pdf", "other"),
			],
		}),
		facts({
			files: [
				text("statement", ["Closing statement\nSeller: ________"]),
				...amendments
					.slice(0, 11)
					.map(({ id }) => text(id, ["/s/ Example Buyer"])),
			],
		}),
	);
	assert.equal(crowded.closing_statement.state, "unsigned");
	assert.equal(crowded.closing_statement.blocks_won, true);
	assert.deepEqual(
		crowded.payment.unreadable.map(({ id, reason }) => ({ id, reason })),
		[
			{ id: "wire", reason: "no page text has been read yet" },
			...["amendment-11", "amendment-12"].map((id) => ({
				id,
				reason: "not read here; open it and check it by hand",
			})),
		],
	);
	assert.equal(
		crowded.final_agreements.find(({ id }) => id === "amendment-12")?.signature,
		"unreadable",
	);
});

test("updated payment instructions, changed wire instructions and bare account values are read from emails and filed documents", () => {
	const phrasings = [
		["Updated payment instructions", "Please use these for funding."],
		["Funding", "Our wire instructions changed this week."],
		["Funding", "Our wire instructions have been updated."],
		["Deposit", "Our bank account has changed."],
		["Deposit", "The wire instructions were updated."],
	] as const;
	for (const [title, body] of phrasings) {
		const fromEmail = closingRoomOf(
			subject(),
			facts({ files: [], emails: [email("m1", title, body)] }),
		);
		assert.deepEqual(
			fromEmail.payment.alerts.map(({ kind }) => kind),
			["changed"],
			title,
		);
		const fromFile = closingRoomOf(
			subject({
				documents: [file("wire", "Example payment letter.pdf", "other")],
			}),
			facts({ files: [text("wire", [`${title}\n${body}`])] }),
		);
		assert.deepEqual(
			fromFile.payment.alerts.map(({ kind }) => kind),
			["changed"],
			title,
		);
	}
	const bare = closingRoomOf(
		subject({
			documents: [file("wire", "Example payment letter.pdf", "other")],
		}),
		facts({
			files: [text("wire", ["Account: 11112222"])],
			emails: [email("m1", "Funding", "Account: 33334444")],
		}),
	);
	assert.equal(bare.payment.mentions, 2);
	assert.deepEqual(
		bare.payment.alerts.map(({ kind, summary }) => ({ kind, summary })),
		[
			{
				kind: "conflicting",
				summary:
					"Different account numbers (ending 4444, ending 2222) appear across these sources. Verify by phone at a number already on file; treat none as approved.",
			},
		],
	);
});

test("account numbers grouped with spaced separators still conflict", () => {
	const room = closingRoomOf(
		subject(),
		facts({
			emails: [
				email(
					"m1",
					"Wire instructions",
					"Routing 999 - 990 - 002\nAccount number 1111 - 2222",
				),
				email(
					"m2",
					"Wire instructions",
					"Routing 999 - 990 - 003\nAccount number 1111 - 3333",
				),
			],
		}),
	);
	assert.deepEqual(
		room.payment.alerts.map(({ kind, summary }) => ({ kind, summary })),
		[
			{
				kind: "conflicting",
				summary:
					"Different routing numbers (ending 0002, ending 0003) appear across these sources. Verify by phone at a number already on file; treat none as approved.",
			},
			{
				kind: "conflicting",
				summary:
					"Different account numbers (ending 2222, ending 3333) appear across these sources. Verify by phone at a number already on file; treat none as approved.",
			},
		],
	);
});

test("full account and routing numbers never reach the room or either packet", () => {
	const room = closingRoomOf(
		subject({
			documents: [
				file("statement", "Closing statement acct_123456789012.pdf", "other"),
				file("psa", "Example purchase agreement.pdf", "other", 2),
				file(
					"payoff",
					"Example payoff letter account 1111-2222 routing 999-990-002.pdf",
					"other",
				),
			],
			next_actions: [
				{
					status: "open",
					display_title:
						"Confirm wire to routing 999990002 account 55556666777",
					due_on: null,
				},
				{
					status: "open",
					display_title: "Confirm deposit to account 1111-2222",
					due_on: null,
				},
			],
		}),
		facts({
			files: [
				text("statement", ["Settlement statement\nBuyer: ________"]),
				text("psa", ['Example Dental PLLC ("Buyer")\n/s/ Example Buyer']),
			],
			emails: [
				email(
					"m1",
					"Updated wire instructions acct 44445555666 routing 999990003",
					"New routing number 999990003, account number 44445555666.",
				),
				email(
					"m2",
					"Revised wire for account 1111-2222, routing 999-990-002",
					"Use routing 999-990-002 and account 1111-2222.",
				),
			],
		}),
	);
	const serialized = JSON.stringify(room);
	for (const number of [
		"123456789012",
		"999990002",
		"55556666777",
		"44445555666",
		"999990003",
		"1111-2222",
		"999-990-002",
	])
		assert.doesNotMatch(serialized, new RegExp(number), number);
	assert.match(room.packets.closing.body, /account ending 2222/);
	assert.match(serialized, /ending 9012/);
	assert.match(
		room.packets.closing.body,
		/Confirm wire to routing ending 0002/,
	);
	assert.match(
		room.packets.documents.body,
		/Closing statement acct_ending 9012/,
	);
});

test("compact account labels and file-name suffixes never leave part of a grouped number", () => {
	const masked = [
		[
			"Closing statement AccountNo: 1111-2222.pdf",
			"Closing statement AccountNo: ending 2222.pdf",
		],
		[
			"Closing statement AcctNo 1111 2222.pdf",
			"Closing statement AcctNo ending 2222.pdf",
		],
		[
			"Closing statement Acct#1111-2222.pdf",
			"Closing statement Acct#ending 2222.pdf",
		],
		[
			"Closing statement account 1111-2222_final.pdf",
			"Closing statement account ending 2222_final.pdf",
		],
		[
			"Closing statement account 1111 2222.pdf",
			"Closing statement account ending 2222.pdf",
		],
		[
			"Closing statement wire 1111-2222.pdf",
			"Closing statement wire ending 2222.pdf",
		],
		[
			"Closing statement account 1111 - 2222.pdf",
			"Closing statement account ending 2222.pdf",
		],
		[
			"Closing statement account 1111  2222.pdf",
			"Closing statement account ending 2222.pdf",
		],
		[
			"Closing statement wire 1111 2222.pdf",
			"Closing statement wire ending 2222.pdf",
		],
		[
			"Closing statement 999-990-002_final.pdf",
			"Closing statement ending 0002_final.pdf",
		],
		["Closing statement 2027-01-15.pdf", "Closing statement 2027-01-15.pdf"],
		["Closing statement 2026-10-15.pdf", "Closing statement 2026-10-15.pdf"],
		["Closing statement 2026 10 15.pdf", "Closing statement 2026 10 15.pdf"],
		["Closing statement 01-15-2027.pdf", "Closing statement 01-15-2027.pdf"],
	] as const;
	for (const [name, shown] of masked) {
		const room = closingRoomOf(
			subject({ documents: [file("statement", name, "other")] }),
			facts({
				files: [text("statement", ["Settlement statement\nBuyer: ________"])],
			}),
		);
		assert.equal(room.closing_statement.document?.name, shown, name);
		assert.ok(room.packets.closing.body.includes(shown), name);
		assert.ok(room.packets.documents.body.includes(shown), name);
		if (shown !== name)
			assert.doesNotMatch(JSON.stringify(room), /1111|999-?990/, name);
	}
});

test("the client named only for notices stays to verify, and executed terms wait for the partner check", () => {
	const notices = closingRoomOf(
		subject({ closed_value: 1250000 }),
		facts({
			files: [
				text("psa", [
					"PURCHASE AGREEMENT\nBuyer: Example Holdings LLC\nSeller: Example Seller LLC",
					"Notices to: Example Dental PLLC, 1 Example Way\n/s/ Example Buyer",
				]),
			],
		}),
	);
	const byKey = new Map(notices.readiness.map((item) => [item.key, item]));
	assert.equal(byKey.get("entity")?.state, "verify");
	const noticedBuyer = closingRoomOf(
		subject(),
		facts({
			files: [
				text("psa", [
					"PURCHASE AGREEMENT\nBuyer: Example Holdings LLC\nNotices to Buyer: Example Dental PLLC\n/s/ Example Buyer",
				]),
			],
		}),
	);
	assert.equal(
		noticedBuyer.readiness.find(({ key }) => key === "entity")?.state,
		"verify",
	);
	const carriageReturns = closingRoomOf(
		subject(),
		facts({
			files: [
				text("psa", [
					"PURCHASE AGREEMENT\rNotices to: Example Holdings LLC\rBuyer: Example Dental PLLC\r/s/ Example Buyer",
				]),
			],
		}),
	);
	assert.equal(
		carriageReturns.readiness.find(({ key }) => key === "entity")?.state,
		"ready",
		"a notices line ends at a bare carriage return",
	);
	assert.deepEqual(byKey.get("executed_comparable"), {
		key: "executed_comparable",
		label: "Executed comparable",
		state: "verify",
		detail:
			"Final sale value recorded. A partner has not checked the executed comp yet.",
	});
	const checked = closingRoomOf(
		subject({
			closed_value: 1250000,
			checklist: {
				phases: [{ items: [{ id: "executed_comp", status: "complete" }] }],
			},
		}),
		facts(),
	);
	assert.equal(
		checked.readiness.find(({ key }) => key === "executed_comparable")?.state,
		"ready",
	);
	const tenant = closingRoomOf(
		subject({ kind: "lease" }),
		facts({
			files: [
				text("psa", ["Example Dental PLLC, as Tenant\n/s/ Example Tenant"]),
			],
		}),
	);
	assert.equal(
		tenant.readiness.find(({ key }) => key === "entity")?.state,
		"ready",
	);
});
