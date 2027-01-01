import assert from "node:assert/strict";
import { test } from "node:test";
import { docWorkDealContact } from "../shared/doc-work.ts";
import {
	type EvidenceDeal,
	type EvidenceMail,
	isSharedInbox,
	nameParts,
	provenContact,
	sameName,
} from "./doc-contact-evidence.ts";

const source = "00000000-0000-4000-8000-0000000000e1";
const reply = "00000000-0000-4000-8000-0000000000e2";
const deal = "00000000-0000-4000-8000-0000000000d1";
const other = "00000000-0000-4000-8000-0000000000d2";
const sender = "jane.roe@brokerage.example";
const option = (deal_id: string, name: string, address: string) => ({
	deal_id,
	name,
	client_name: null,
	properties: [{ address, name: null }],
});
const open_deals = [
	option(deal, "Meadowlark Dental", "100 Example Way"),
	option(other, "Sundew Orthodontics", "742 Fable Road"),
];
const signature =
	"Jane Roe\nSenior Vice President\nExample Realty\n(202) 555-0143";

type Case = {
	role?: string;
	says: string;
	proof?: string;
	name?: string;
	identity?: string;
	signed?: string;
	subject?: string;
	mail?: Partial<EvidenceMail>;
	on?: Partial<EvidenceDeal>;
	fields?: object;
	thread?: EvidenceMail[];
	identityIn?: string;
};
function prove({
	role = "listing_agent",
	says,
	proof = says,
	name = "Jane Roe",
	identity = name,
	signed = signature,
	subject = "Offer",
	mail,
	on,
	fields,
	thread = [],
	identityIn = source,
}: Case) {
	const contact = docWorkDealContact.parse({
		email: sender,
		name,
		role,
		identity: { activity_id: identityIn, quote: identity },
		role_evidence: { activity_id: source, quote: proof },
		...fields,
	});
	const parts = nameParts(name);
	assert.ok(parts);
	return provenContact(
		contact,
		parts,
		[
			{
				activity_id: source,
				sender,
				sender_name: "Jane Roe",
				subject,
				written: `Good morning,\n\n${says}\n\n${signed}`,
				sole_recipient: null,
				...mail,
			},
			...thread,
		],
		{ deal_id: deal, shared_source: false, open_deals, ...on },
	);
}

for (const [role, says] of [
	["listing_agent", "I am the listing agent for the property."],
	["listing_agent", "I'm the exclusive listing broker for 100 Example Way."],
	["listing_agent", "We are marketing the building for the owner."],
	["listing_agent", "Jane Roe is the seller's broker on this transaction."],
	["attorney", "I am the attorney for the seller."],
	["attorney", "I will be counsel for the buyer on this purchase."],
	["lender", "I'm the loan officer for the purchase."],
	["lender", "We are financing the acquisition."],
	["property_owner", "I own the building and can meet Tuesday."],
	["property_owner", "I am the landlord of the property."],
	["landlord_rep", "I am the landlord's broker for the property."],
	["landlord_rep", "I'm the landlord's representative for the building."],
	["developer", "We are developing the site this spring."],
	["developer", "I am the developer of 100 Example Way."],
	["client_contact", "I am the office manager for our practice."],
	["client_contact", "I'm the main contact for Meadowlark Dental."],
] as const)
	test(`"${says}" proves the ${role} on this deal`, () => {
		assert.ok(prove({ role, says }));
	});

for (const [why, role, says] of [
	["a job title alone", "listing_agent", "Jane Roe, Listing Agent"],
	["a role with no deal", "attorney", "I am an attorney."],
	["an owner of nothing named", "property_owner", "I am the owner."],
	["a denial", "listing_agent", "I am not the listing agent for the property."],
	[
		"a former role",
		"listing_agent",
		"I am the former listing agent for the property.",
	],
	[
		"an assistant",
		"listing_agent",
		"I am the assistant to the listing agent for the property.",
	],
	[
		"a helper to the agent",
		"listing_agent",
		"I am the listing agent's assistant for the property.",
	],
	[
		"an owner's attorney",
		"property_owner",
		"I am the owner's attorney for the property.",
	],
	[
		"another deal by name",
		"listing_agent",
		"I am the listing agent for the Sundew Orthodontics space.",
	],
	[
		"another deal's street",
		"listing_agent",
		"I am the listing agent for the property at 742 Fable Road.",
	],
	[
		"an unknown street",
		"listing_agent",
		"I am the listing agent for the property at 12 Nowhere Lane.",
	],
	[
		"someone else's role",
		"listing_agent",
		"Sam Poe is the listing agent for the property.",
	],
	[
		"the other side's contact",
		"client_contact",
		"I am the contact for the landlord of our office.",
	],
	[
		"the landlord of the client by name",
		"client_contact",
		"I am the contact for Meadowlark Dental's landlord.",
	],
	[
		"a contact with no client named",
		"client_contact",
		"I am the contact for the building.",
	],
	[
		"a possessive",
		"listing_agent",
		"Please ask Jane Roe's listing agent about the property.",
	],
	[
		"a first name alone",
		"listing_agent",
		"Jane is the listing agent for the property.",
	],
	[
		"a landlord's representative",
		"property_owner",
		"I am the landlord's representative for the property.",
	],
	[
		"a landlord's broker",
		"listing_agent",
		"I am the landlord's broker for the property.",
	],
	["a practice owner", "property_owner", "I am the owner of the practice."],
	...[
		"If I am the listing agent for this property, I will call you.",
		"I am the listing agent for the property if the owner signs.",
		"I am the listing agent for the property, unless the owner objects.",
		"I am the listing agent for the property, or perhaps its broker.",
		"I am the listing agent for the property, supposedly.",
		"Once approved, I am the listing agent for the property.",
		"Am I right that I am the listing agent for the property?",
		"Sam said I am the listing agent for the property.",
		"Sam Poe wrote: I am the listing agent for the property.",
	].map(
		(says) =>
			["a condition, question or report", "listing_agent", says] as const,
	),
	...[
		"I am the listing agent for the other property, not this one.",
		"I am the listing agent for the other property.",
		"I am the listing agent for the property next door.",
		"I am the listing agent for the building you toured and we love the property.",
		"I am the listing agent for the building beside 100 Example Way.",
		"I am the listing agent for the property, the one across the street.",
		"I am the listing agent for the property that closed last year.",
	].map((says) => ["another site", "listing_agent", says] as const),
	[
		"another purchase",
		"attorney",
		"I am the attorney for the purchase of a second clinic.",
	],
	["a different role", "attorney", "I am the listing agent for the property."],
] as const)
	test(`${why} does not prove a role: "${says}"`, () => {
		assert.equal(prove({ role, says }), undefined);
	});

test("a shortened quote is judged by its whole sentence", () => {
	const says = "It is wrong that I am not the listing agent for the property.";
	assert.equal(
		prove({ says, proof: "the listing agent for the property" }),
		undefined,
	);
	const kept =
		"As discussed, I am the listing agent for the property and can show it.";
	assert.ok(prove({ says: kept, proof: "I am the listing agent" }));
});

test("quotes must be in newly written text, never quoted history or invention", () => {
	const says = "I am the listing agent for the property.";
	assert.equal(prove({ says: "Thanks.", proof: says }), undefined);
	assert.equal(
		prove({
			says: "Thanks.",
			proof: says,
			signed: `${signature}\n\nOn Mon, Jan 4, 2027 at 9:00 AM Sam Poe wrote:\n> ${says}`,
		}),
		undefined,
	);
	assert.equal(
		prove({ says, identityIn: "00000000-0000-4000-8000-0000000000ff" }),
		undefined,
	);
});

test("the role sentence cannot also be the only proof of identity", () => {
	const says = "I am Jane Roe, the listing agent for the property.";
	assert.equal(prove({ says, signed: "Thanks" }), undefined);
	assert.ok(prove({ says }));
});

test("a signature that disagrees with the sender is not an identity", () => {
	const says = "I am the listing agent for the property.";
	const signed = "Sam Poe\nExample Realty";
	assert.equal(prove({ says, signed }), undefined);
	assert.equal(prove({ says, signed, name: "Sam Poe" }), undefined);
	assert.equal(
		prove({
			says,
			identity: "Jane Roe sam.poe@brokerage.example",
			signed: "Jane Roe sam.poe@brokerage.example",
		}),
		undefined,
	);
	const unnamed = { sender_name: null };
	assert.ok(prove({ says, mail: unnamed }));
	assert.equal(
		prove({ says, signed, name: "Sam Poe", mail: unnamed }),
		undefined,
	);
});

test("an email on two deals has to name this one", () => {
	const on = { shared_source: true };
	assert.equal(
		prove({ says: "I am the listing agent for the property.", on }),
		undefined,
	);
	assert.ok(prove({ says: "I am the listing agent for 100 Example Way.", on }));
});

test("words that are not the sender's own do not speak for them", () => {
	const claim = "I am the listing agent for the property.";
	for (const says of [
		`Jane Roe here.\n\nForwarded message:\n\n${claim}`,
		`See this.\nFwd: Offer\n${claim}`,
		`See this.\nFrom: Sam Poe\n${claim}`,
		`See this.\n\nFrom: Sam Poe\n\n${claim}`,
		`“Hello there. ${claim} Call me.”`,
		`Sam wrote, "${claim}"`,
		`Sam wrote: “Hello there. ${claim} Call me.”`,
		`'Hello there. ${claim} Call me.'`,
		`Here is Sam's answer:\n\n${claim}`,
		`Sam told me this on Friday. ${claim}`,
		`This is the note from Sam.\n\n${claim}`,
		`${claim}\n\nSam Poe\nOther Realty\n\nPassing this along,`,
		`${claim}\nSam`,
		`${claim}\n\n- Sam Poe`,
		`${claim}\nRegards, Sam Poe`,
		`Here is the broker's response. ${claim}`,
		`The broker replied this morning.\n\n${claim}`,
		`See his answer below.\n\n${claim}`,
		`The broker had this to say. ${claim}`,
		`I heard back from Sam.\n\n${claim}`,
		`Sam Poe\n${claim}`,
		`Sam, at nine today:\n\n${claim}`,
		`${claim}\n\nThat was the broker's answer.`,
	])
		assert.equal(prove({ says, proof: claim }), undefined, says);
	for (const says of [
		`Hi Alex, ${claim}`,
		`Good morning Alex,\n\n${claim}\n\nBest regards,`,
		`${claim} Here are the next steps. Thanks!`,
		`${claim}\n\nThanks, Jane`,
		`${claim}\n\nThanks Alex,`,
		`As I said on the phone, we are ready. ${claim}`,
		`Thanks for your note. ${claim} I will send you an email with the brochure. Let me know if you have questions.`,
		`Hi Alex\n\n${claim}`,
		`Alex Example,\n\n${claim}`,
		`Jane Roe\n\n${claim}`,
		`Thanks for the note. ${claim}`,
	])
		assert.ok(prove({ says, proof: claim }), says);
});

test("a role that is still tentative is left for review", () => {
	const claim = "I am the listing agent for the property.";
	for (const says of [
		`${claim} This appointment is subject to approval.`,
		`${claim}\n\nThis appointment is subject to approval.`,
		`The listing agreement is awaiting signature.\n\n${claim}`,
		`${claim} Nothing is signed yet.`,
		`${claim} That holds only if the owner approves.`,
		`Suppose the following. ${claim}`,
		`Imagine this. ${claim}`,
		`${claim} Our agreement has not been signed.`,
		`${claim} The listing expired last month.`,
	])
		assert.equal(prove({ says, proof: claim }), undefined, says);
	const later = (written: string) => ({
		activity_id: reply,
		sender,
		sender_name: "Jane Roe",
		subject: "Offer",
		written,
		sole_recipient: null,
	});
	assert.equal(
		prove({
			says: claim,
			thread: [later("My appointment is pending approval.")],
		}),
		undefined,
	);
	assert.ok(
		prove({ says: claim, thread: [later("The price is subject to change.")] }),
	);
});

test("anything else in the thread that disputes the role leaves it for review", () => {
	const says = "I am the listing agent for the property.";
	const from = (written: string, sender_name = "Jane Roe") => ({
		activity_id: reply,
		sender: sender_name === "Jane Roe" ? sender : "sam.poe@brokerage.example",
		sender_name,
		subject: "Offer",
		written,
		sole_recipient: null,
	});
	for (const mail of [
		from("I am no longer the listing agent."),
		from("Jane Roe is not the listing agent for the property.", "Sam Poe"),
		from("I am the attorney for the seller."),
		from("Sam Poe is the listing agent for the property.", "Sam Poe"),
		from("Thanks.\n\nJane Roe\nAssistant to Sam Poe"),
		from("The owner has withdrawn the property."),
		from("The lease on this property closed last year."),
		from("Please disregard my last note."),
		from("The listing agent is Sam Poe.", "Sam Poe"),
		from("The Listing Agent is Sam Poe.", "Sam Poe"),
		from("I am the sole listing agent for the property.", "Sam Poe"),
		from("Hello, we are marketing the property.", "Sam Poe"),
		from("Our firm is the exclusive listing broker.", "Sam Poe"),
		from("I am the landlord's broker for the property.", "Sam Poe"),
		from("See you there.\n\nSam Poe\nListing Agent", "Sam Poe"),
	])
		assert.equal(prove({ says, thread: [mail] }), undefined, mail.written);
	for (const mail of [
		from("I can meet on Tuesday."),
		from("Are you the listing agent for the property?", "Sam Poe"),
		from("Who is the listing agent for the property?", "Sam Poe"),
		from("I am the attorney for the buyer.", "Sam Poe"),
	])
		assert.ok(prove({ says, thread: [mail] }), mail.written);
	// Each side has its own attorney, so a second one is no conflict, but a denial is.
	const legal = { role: "attorney", says: "I am the attorney for the seller." };
	assert.ok(
		prove({
			...legal,
			thread: [from("I am the attorney for the buyer.", "Sam Poe")],
		}),
	);
	assert.equal(
		prove({
			...legal,
			thread: [from("I was the attorney for the seller.")],
		}),
		undefined,
	);
	assert.ok(
		prove({
			says,
			thread: [from("My assistant will call you.\n\nJane Roe\nPrincipal")],
		}),
	);
});

test("general words do not count once the thread is about another place", () => {
	const says = "I am the listing agent for the property.";
	const named = "I am the listing agent for 100 Example Way.";
	const thread = (subject: string, written: string) => [
		{
			activity_id: reply,
			sender: "partner@firm.example",
			sender_name: null,
			subject,
			written,
			sole_recipient: sender,
		},
	];
	for (const about of [
		`Regarding 742 Fable Road. ${says}`,
		`Regarding 742 Fable Road.\n\n${says}`,
		`${says}\n\nThat is 742 Fable Road.`,
		`Regarding 300 Nowhere Lane.\n\n${says}`,
		`This is for Sundew Orthodontics.\n\n${says}`,
		`${says} I mean the building next door.`,
		`${says} Sorry, wrong building.`,
		`You asked about the other building.\n\n${says}`,
	])
		assert.equal(prove({ says: about, proof: says }), undefined, about);
	for (const subject of ["742 Fable Road", "RE: 300 Nowhere Lane"])
		assert.equal(prove({ says, subject }), undefined, subject);
	assert.equal(
		prove({ says, thread: thread("Offer", "Regarding 742 Fable Road.") }),
		undefined,
	);
	assert.equal(
		prove({ says, thread: thread("742 Fable Road", "Hello.") }),
		undefined,
	);
	assert.ok(
		prove({ says: `${named}\n\nI also know 742 Fable Road.`, proof: named }),
	);
	assert.ok(prove({ says, subject: "RE: 100 Example Way" }));
	// An office address in the signature is not the place the mail is about.
	assert.ok(prove({ says, signed: `${signature}\n55 Office Plaza Drive` }));
});

test("the deal is open, and a deal with two sites needs the one still in play", () => {
	const says = "I am the listing agent for the property.";
	assert.equal(prove({ says, on: { open_deals: [] } }), undefined);
	assert.equal(
		prove({
			says,
			on: { open_deals: open_deals.map((d) => ({ ...d, parked: true })) },
		}),
		undefined,
	);
	const on = {
		open_deals: [
			{
				...option(deal, "Meadowlark Dental", "100 Example Way"),
				properties: [
					{ address: "100 Example Way", name: null },
					{ address: "200 Sample Street", name: null },
				],
			},
		],
	};
	assert.equal(prove({ says, on }), undefined);
	assert.equal(
		prove({ says: "I am the listing agent for Meadowlark Dental.", on }),
		undefined,
	);
	const named = "I am the listing agent for 200 Sample Street.";
	assert.ok(prove({ says: named, on }));
	assert.ok(
		prove({ role: "attorney", says: "I am the attorney for the seller.", on }),
	);
	for (const ruledOut of [
		"200 Sample Street is ruled out.",
		"We decided against 200 Sample Street.",
		"You asked about 200 Sample Street. That one is off the table.",
		"That one is off the table.",
		"Thanks for asking.\n\nThat one is off the table.",
		"That one is out.",
		"We are not touring 200 Sample Street.",
		"That site does not work for us.",
	])
		assert.equal(
			prove({ says: `${named}\n\n${ruledOut}`, proof: named, on }),
			undefined,
			ruledOut,
		);
	assert.ok(
		prove({
			says: `${named}\n\n100 Example Way is ruled out.`,
			proof: named,
			on,
		}),
	);
	const sam = (written: string) => [
		{
			activity_id: reply,
			sender: "sam.poe@brokerage.example",
			sender_name: "Sam Poe",
			subject: "Offer",
			written,
			sole_recipient: null,
		},
	];
	assert.ok(
		prove({
			says: named,
			on,
			thread: sam("I am the listing agent for 100 Example Way."),
		}),
	);
	assert.equal(
		prove({
			says: named,
			on,
			thread: sam("I am the listing agent for 200 Sample Street."),
		}),
		undefined,
	);
});

test("a partner's own email proves its one recipient only by full name and address", () => {
	const mail = {
		sender: "partner@firm.example",
		sender_name: "Example Partner",
		sole_recipient: sender,
	};
	const says =
		"You are the listing agent for the property, so I am sending our offer.";
	const signed = "Attention: Jane Roe";
	assert.ok(prove({ says, signed, mail }));
	assert.equal(
		prove({ says, signed, mail: { ...mail, sole_recipient: null } }),
		undefined,
	);
	assert.equal(
		prove({ says, signed: "Referred by Sam Poe", name: "Sam Poe", mail }),
		undefined,
	);
	// The partner's "I" never speaks for the recipient.
	assert.equal(
		prove({ says: "I am the listing agent for the property.", signed, mail }),
		undefined,
	);
	assert.ok(
		prove({
			says: "Please send this to the listing agent, Jane Roe, for the property.",
			signed: "Her signature is in the thread.",
			mail,
			identityIn: reply,
			thread: [
				{
					activity_id: reply,
					sender,
					sender_name: "Roe, Jane",
					subject: "Offer",
					written: signature,
					sole_recipient: null,
				},
			],
		}),
	);
});

test('an assistant\'s "we" does not make them the agent', () => {
	const says = "We are listing the property this week.";
	const signed = "Jane Roe, Sales Assistant";
	assert.ok(prove({ says }));
	assert.equal(prove({ says, signed, identity: signed }), undefined);
	const associate = "Jane Roe, Associate";
	for (const shared of [
		says,
		"I am listing the property this week.",
		"We are the listing agent for the property.",
	])
		assert.equal(prove({ says: shared, signed: associate }), undefined, shared);
	assert.ok(
		prove({
			says: "I am the listing agent for the property.",
			signed: associate,
		}),
	);
});

test("only the person's own signature adds a phone, company or title", () => {
	const says = "I am the listing agent for the property.";
	const field = (value: string, quote = value, activity_id = source) => ({
		value,
		quote,
		activity_id,
	});
	const fields = {
		phone: field("202-555-0143", "(202) 555-0143"),
		company: field("Example Realty"),
		title: field("Senior Vice President"),
	};
	assert.deepEqual(prove({ says, fields }), {
		phone: { number: "+12025550143", extension: null },
		company: "Example Realty",
		title: "Senior Vice President",
	});
	const none = { phone: null, company: null, title: null };
	assert.deepEqual(
		prove({
			says,
			fields: {
				phone: field("202-555-0199", "(202) 555-0143"),
				company: field("Other Realty", "Example Realty"),
				title: field("Invented Title"),
			},
		}),
		none,
	);
	assert.deepEqual(
		prove({
			says,
			signed: `${signature}\nFax 202-555-0144`,
			fields: { phone: field("202-555-0144", "Fax 202-555-0144") },
		}),
		none,
	);
	const sellers = "Call the seller, Other Holdings, at (202) 555-0199.";
	const theirs = {
		phone: field("202-555-0199", sellers),
		company: field("Other Holdings", sellers),
		title: field("seller", sellers),
	};
	for (const mail of [
		`${says}\n\n${sellers}\n\n${signature}`,
		`${says}\n\n${signature}\n\n${sellers}`,
		`${says}\n\n${signature}\n${sellers}`,
		`${says}\n\nJane Roe\nSam Poe\nOther Holdings\n(202) 555-0199\n\n${sellers}`,
		`${says}\n\nJane Roe\n\n(202) 555-0199\n\n${sellers}`,
		`(202) 555-0199\n\nJane Roe here. ${says}\n\n${sellers}`,
		`${says}\n\n${sellers}\n\nJane Roe, listing agent. Reach the seller directly at\n(202) 555-0199`,
		`${says}\n\n${sellers}\n\nJane Roe, call the seller at\n(202) 555-0199`,
		`${says}\n\n${sellers}\n\nJane Roe, for the seller\n(202) 555-0199`,
	])
		assert.deepEqual(
			prove({ says, mail: { written: mail }, fields: theirs }),
			none,
			mail,
		);
	assert.deepEqual(
		prove({
			says,
			signed:
				"Jane Roe, Esq. | Senior Vice President | Example Realty | O: (202) 555-0143",
			fields,
		}),
		{
			phone: { number: "+12025550143", extension: null },
			company: "Example Realty",
			title: "Senior Vice President",
		},
	);
	const line = (value: string, signed: string, quote = "555-0143") =>
		prove({
			says,
			signed: `Jane Roe\n${signed}`,
			fields: { phone: field(value, quote) },
		})?.phone;
	const number = "+12025550143";
	assert.equal(line("202-555-0143 x99", "(202) 555-0143"), null);
	assert.equal(line("202-555-0143 x99", "(202) 555-0143 x12"), null);
	assert.equal(line("202-555-0143", "(202) 555-0143 x12"), null);
	assert.equal(
		line("202-555-0143 x12", "(202) 555-0143 M (202) 555-0199 x12"),
		null,
	);
	for (const shown of ["(202) 555-0143 x12", "Office: 202.555.0143 ext. 12"])
		assert.deepEqual(
			line("202-555-0143 x12", shown, "0143"),
			{ number, extension: "12" },
			shown,
		);
	// A title that is really a sentence does not vouch for the number after it.
	const prose = "Reach the seller directly at";
	assert.deepEqual(
		prove({
			says,
			signed: `Jane Roe\n${prose}\n(202) 555-0199`,
			fields: { title: field(prose), phone: field("(202) 555-0199") },
		}),
		none,
	);
	const colleague = {
		activity_id: reply,
		sender: "partner@firm.example",
		sender_name: null,
		subject: "Offer",
		written: "Example Realty",
		sole_recipient: null,
	};
	assert.deepEqual(
		prove({
			says,
			thread: [colleague],
			fields: { company: field("Example Realty", "Example Realty", reply) },
		}),
		none,
	);
});

test("names compare by first and last name, and office inboxes name nobody", () => {
	const jane = nameParts("Dr. Jane A. Roe, Esq.");
	assert.deepEqual(jane, { first: "jane", last: "roe" });
	for (const same of ["Roe, Jane", "JANE ROE", "Ms. Jane Roe (Example)"])
		assert.ok(jane && sameName(same, jane), same);
	for (const different of ["Jan Roe", "Jane Poe", "Jane"])
		assert.ok(jane && !sameName(different, jane), different);
	assert.equal(nameParts("Front Desk 2"), undefined);
	for (const inbox of [
		"info@x.example",
		"leasing.2@x.example",
		"front-desk@x.example",
	])
		assert.ok(isSharedInbox(inbox), inbox);
	assert.equal(isSharedInbox("agentha.roe@x.example"), false);
});
