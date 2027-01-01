import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import state from "../../docs/deal-capture-plan-linking/replay-starting-state.json" with {
	type: "json",
};
import {
	linkLadder,
	needsFilingReview,
	rankFilingChoices,
} from "./link-ladder.ts";

const {
	conversation_item,
	conversation_rows,
	ambiguity_item,
	ambiguity_deals,
} = state;
const { cedar, birch } = state.deals;
const cohort = z.enum(["open", "closed_won", "lost"]);
const deals = ambiguity_deals.map((deal) => ({
	...deal,
	cohort: cohort.parse(deal.cohort),
	client_addresses: deal.party_addresses,
}));
const conversation = {
	item: conversation_item,
	conversation: conversation_rows.slice(0, 1),
	deals: [],
	decisions: [],
	reviewed_deal_id: null,
};
const compound = {
	...conversation,
	item: ambiguity_item,
	conversation: [],
	deals,
};

test("links.same_mailbox_conversation", () => {
	assert.deepEqual(linkLadder(conversation), {
		outcome: "linked",
		deal_id: cedar.deal_id,
		rule: "conversation",
	});
});

test("conflicting filings across partner mailboxes need review", () => {
	assert.deepEqual(
		linkLadder({ ...conversation, conversation: conversation_rows }),
		{ outcome: "review", reason: "several_deals" },
	);
});

test("a document for another deal conflicts with a conversation", () => {
	const item = { ...conversation.item, corroborators: ["document"] };
	assert.deepEqual(
		linkLadder({
			...conversation,
			item,
			deals: [
				{
					deal_id: birch.deal_id,
					cohort: "open",
					party_addresses: item.external_addresses,
					client_addresses: [],
					corroborators: item.corroborators,
				},
			],
		}),
		{ outcome: "review", reason: "several_deals" },
	);
});

test("links.closed_deal_ambiguity", () => {
	assert.deepEqual(linkLadder(compound), {
		outcome: "review",
		reason: "several_deals",
	});
});

test("links.reviewed_conflict", () => {
	assert.deepEqual(
		linkLadder({
			...conversation,
			item: {
				mailbox: state.partners.joe,
				occurred_on: "2026-12-02",
				conversation_id: null,
				external_addresses: ["dr.patel@example-cedar.test"],
				explicit_deal_id: birch.deal_id,
				corroborators: [],
			},
			conversation: [],
			reviewed_deal_id: cedar.deal_id,
		}),
		{
			outcome: "conflict",
			code: "link_conflict",
			reviewed_deal_id: cedar.deal_id,
		},
	);
});

test("conversation uses either partner's messages within 180 days in either direction", () => {
	const [parent, foreign] = conversation_rows;
	assert.ok(parent && foreign);
	for (const occurred_on of ["2026-06-03", "2026-11-30", "2026-12-01"]) {
		assert.deepEqual(
			linkLadder({
				...conversation,
				conversation: [{ ...parent, mailbox: foreign.mailbox, occurred_on }],
			}),
			{ outcome: "linked", rule: "conversation", deal_id: cedar.deal_id },
		);
	}
	for (const occurred_on of ["2026-06-02", "2027-06-01"]) {
		assert.deepEqual(
			linkLadder({
				...conversation,
				conversation: [{ ...parent, mailbox: foreign.mailbox, occurred_on }],
			}),
			{ outcome: "review", reason: "no_match" },
		);
	}
});

test("a conversation accepts new participants unless they are clients of another deal", () => {
	const lender = "added-lender@example.test";
	const client = "added-client@example.test";
	const expanded = {
		...conversation,
		item: {
			...conversation.item,
			external_addresses: [
				...conversation.item.external_addresses,
				lender,
				client,
			],
		},
	};
	const other = {
		deal_id: birch.deal_id,
		cohort: cohort.enum.closed_won,
		party_addresses: [lender, client],
		client_addresses: conversation.item.external_addresses,
		corroborators: [],
	};
	assert.deepEqual(linkLadder({ ...expanded, deals: [other] }), {
		outcome: "linked",
		rule: "conversation",
		deal_id: cedar.deal_id,
	});
	const addedClient = { ...other, client_addresses: [client] };
	assert.deepEqual(linkLadder({ ...expanded, deals: [addedClient] }), {
		outcome: "review",
		reason: "participants_expanded",
	});
	assert.deepEqual(
		linkLadder({
			...expanded,
			deals: [{ ...addedClient, deal_id: cedar.deal_id }],
		}),
		{ outcome: "linked", rule: "conversation", deal_id: cedar.deal_id },
	);
});

test("client filing needs exactly one open deal and yields to compound evidence", () => {
	const [open, closed] = deals;
	assert.ok(open && closed);
	const client = { ...compound, item: { ...compound.item, corroborators: [] } };
	assert.deepEqual(linkLadder(client), {
		outcome: "linked",
		rule: "client",
		deal_id: open.deal_id,
	});
	assert.deepEqual(linkLadder({ ...client, deals: [closed] }), {
		outcome: "review",
		reason: "no_match",
	});
	const reopened = { ...closed, cohort: cohort.enum.open };
	const bothOpen = [open, reopened];
	assert.deepEqual(linkLadder({ ...client, deals: bothOpen }), {
		outcome: "review",
		reason: "several_deals",
	});
	assert.deepEqual(
		linkLadder({
			...compound,
			deals: [open, { ...reopened, corroborators: [] }],
		}),
		{ outcome: "linked", rule: "compound", deal_id: open.deal_id },
	);
	for (const decision of ["unlinked", "dismissed"] as const) {
		assert.deepEqual(
			linkLadder({
				...client,
				decisions: [{ deal_id: open.deal_id, decision }],
			}),
			{ outcome: "review", reason: "remembered_decision" },
		);
	}
});

test("a lost or closed deal qualifies with both facts and remembered decisions block inference", () => {
	const [open, closed] = deals;
	assert.ok(open && closed);
	for (const ended of [closed, { ...closed, cohort: "lost" as const }]) {
		assert.deepEqual(linkLadder({ ...compound, deals: [ended] }), {
			outcome: "linked",
			rule: "compound",
			deal_id: ended.deal_id,
		});
		assert.deepEqual(linkLadder({ ...compound, deals: [open, ended] }), {
			outcome: "review",
			reason: "several_deals",
		});
	}
	for (const decision of ["unlinked", "dismissed"] as const) {
		for (const facts of [conversation, compound]) {
			assert.deepEqual(
				linkLadder({
					...facts,
					decisions: [{ deal_id: birch.deal_id, decision }],
				}),
				{ outcome: "review", reason: "remembered_decision" },
			);
		}
	}
});

test("a reviewed binding stands and an explicit binding precedes remembered decisions", () => {
	const reviewed = { ...conversation, reviewed_deal_id: cedar.deal_id };
	assert.deepEqual(linkLadder(reviewed), {
		outcome: "linked",
		rule: "reviewed",
		deal_id: cedar.deal_id,
	});
	assert.deepEqual(
		linkLadder({
			...reviewed,
			item: { ...reviewed.item, explicit_deal_id: cedar.deal_id },
			decisions: [{ deal_id: birch.deal_id, decision: "dismissed" }],
		}),
		{ outcome: "linked", rule: "explicit", deal_id: cedar.deal_id },
	);
});

const franchise = {
	deals: [
		{
			deal_id: "00000000-0000-4000-8000-0000000000a1",
			name: "Example Smiles - Elm Street",
			client_name: "Example Smiles LLC",
			properties: [{ address: "12 Elm Street, Springfield, TX", name: null }],
		},
		{
			deal_id: "00000000-0000-4000-8000-0000000000a2",
			name: "Example Smiles - Maple Avenue",
			client_name: "Example Smiles LLC",
			properties: [{ address: "48 Maple Ave, Springfield, TX", name: null }],
		},
	],
	vendors: [],
	leads: [],
};
const request =
	"Thanks for the update on 12 Elm St. We still need answers for 48 Maple Avenue. Example Smiles would also like a third location at 300 Cedar Road next spring.";

test("a brand with two locations and a third proposed site files nothing automatically", () => {
	const choices = rankFilingChoices({ text: request, ...franchise });
	assert.deepEqual(
		choices.map(({ kind, id, passage }) => [kind, id, passage]),
		[
			[
				"deal",
				franchise.deals[0]?.deal_id,
				"Thanks for the update on 12 Elm St.",
			],
			[
				"deal",
				franchise.deals[1]?.deal_id,
				"We still need answers for 48 Maple Avenue.",
			],
			[
				"new_engagement",
				null,
				"Example Smiles would also like a third location at 300 Cedar Road next spring.",
			],
		],
	);
	for (const { passage } of choices) assert.ok(request.includes(passage));
	assert.equal(needsFilingReview(choices), true);
});

test("mail that names no site or brand offers no choice and needs no review", () => {
	for (const text of [
		"Hello. We are opening a clinic and need a broker.",
		"Thanks, sounds good.",
		"Call me at 2 pm CT or 3 PM CT. We have 2 options on the way and 10 years in place.",
	]) {
		const choices = rankFilingChoices({ text, ...franchise });
		assert.deepEqual(choices, [], text);
		assert.equal(needsFilingReview(choices), false, text);
	}
});

test("a capitalized legal suffix on a record is dropped before matching its name", () => {
	const choices = rankFilingChoices({
		text: "Acme Dental wants an update.\nOak Title can close early.\nBright Smiles asked for the lead.",
		deals: [
			{
				deal_id: "00000000-0000-4000-8000-0000000000b1",
				name: "Cedar Project",
				client_name: "Acme Dental LLC",
				properties: [],
			},
		],
		vendors: [{ id: "v1", name: "Oak Title Co" }],
		leads: [{ id: "l1", name: "Bright Smiles Inc" }],
	});
	assert.deepEqual(
		choices.map(({ kind, id }) => [kind, id]),
		[
			["deal", "00000000-0000-4000-8000-0000000000b1"],
			["vendor", "v1"],
			["lead", "l1"],
		],
	);
	assert.equal(needsFilingReview(choices), false);
});

test("a deal address with a suite matches the street the email names", () => {
	for (const address of [
		"100 Oak Blvd Suite 200, Springfield, TX",
		"100 Oak Blvd Ste 5, Springfield, TX",
		"100 Oak Blvd #7",
		"100 Oak Blvd Unit B",
		"100 Oak Blvd Floor 3",
	]) {
		const choices = rankFilingChoices({
			text: "Please confirm 100 Oak Boulevard is on the schedule.",
			deals: [
				{
					deal_id: "00000000-0000-4000-8000-0000000000c1",
					name: "Example Oak Deal",
					client_name: null,
					properties: [{ address, name: null }],
				},
			],
			vendors: [],
			leads: [],
		});
		assert.deepEqual(
			choices.map(({ kind, score }) => [kind, score]),
			[["deal", 3]],
			address,
		);
		assert.equal(needsFilingReview(choices), false, address);
	}
});

test("a single known site is a clear match and needs no review", () => {
	const choices = rankFilingChoices({
		text: "Please confirm 12 Elm Street is still on the schedule.",
		...franchise,
	});
	assert.deepEqual(
		choices.map(({ kind, id }) => [kind, id]),
		[["deal", franchise.deals[0]?.deal_id]],
	);
	assert.equal(needsFilingReview(choices), false);
});

test("vendor and lead names rank beside deals with their exact passage", () => {
	const choices = rankFilingChoices({
		text: "Example Title Co can close early.\nExample Smiles asked for the lead.",
		deals: [],
		vendors: [{ id: "v1", name: "Example Title Co" }],
		leads: [{ id: "l1", name: "Example Smiles" }],
	});
	assert.deepEqual(
		choices.map(({ kind, id, passage }) => [kind, id, passage]),
		[
			["vendor", "v1", "Example Title Co can close early."],
			["lead", "l1", "Example Smiles asked for the lead."],
		],
	);
});

test("two competing locations need review even without a new site", () => {
	const choices = rankFilingChoices({
		text: "Update on 12 Elm Street. Also 48 Maple Avenue.",
		...franchise,
	});
	assert.deepEqual(
		choices.map(({ kind }) => kind),
		["deal", "deal"],
	);
	assert.equal(needsFilingReview(choices), true);
});

const annex = {
	deal_id: "annex",
	name: "Silverwing Annex",
	client_name: null,
	clients: [
		{ kind: "company" as const, name: "Thornapple Smiles LLC" },
		{ kind: "person" as const, name: "Dr. Mira J. Van Fable, D.D.S., MD" },
	],
	properties: [
		{
			name: "Meadowlark Medical Plaza",
			address: "742 North Fable Rd, Suite 400",
		},
	],
};
test("deal evidence preserves the original passage and requires a complete distinctive alias", () => {
	const rank = (text: string) =>
		rankFilingChoices({ ...franchise, deals: [annex], text });
	for (const text of [
		"RE: Fwd: Van Fable meeting",
		"Executed lease for Dr. Mira J. Van Fable",
		"Thornapple Smiles",
		"Silverwing Annex",
		"Meadowlark",
		"742 n. fable road",
	]) {
		const choices = rank(text);
		assert.deepEqual(
			choices.map((c) => [c.id, c.passage]),
			[[annex.deal_id, text]],
			text,
		);
	}
	for (const text of [
		"Fable meeting",
		"Van Fable",
		"Notes\nVan Fable meeting",
		"Smiles meeting",
		"Medical Plaza",
		"Silverwing Annexation",
		"12 years in place",
		"Meet at 2 p.m. CT",
		"Location: 742 N Fable Rd",
		"Update\n> 742 North Fable Rd",
		"Update\nBest,\n742 North Fable Rd",
		"Update\nListing Broker\n742 North Fable Rd\nOffice: 555-0100",
	])
		assert.deepEqual(rank(text), [], text);
	for (const text of [
		"1742 North Fable Rd",
		"Location: tour 12 Novel Street",
		"742 South Fable Rd",
	])
		assert.equal(needsFilingReview(rank(text)), true, text);
	for (const text of [
		"Van Fable meeting",
		"Meadowlark",
		"742 North Fable Rd",
	]) {
		const choices = rankFilingChoices({
			...franchise,
			deals: [annex, { ...annex, deal_id: "other" }],
			text,
		});
		assert.equal(needsFilingReview(choices), true, text);
	}
});

test("domain evidence requires one practice, uses the full set and never overrides exact consumer mail", () => {
	const rank = (domain: string, count = 1) => {
		const sender = `associate@${domain}`;
		return rankFilingChoices({
			...franchise,
			text: "Update",
			sender,
			addresses: [sender],
			deals: Array.from({ length: count }, (_, i) => ({
				...annex,
				deal_id: String(i),
				practices: [{ domain, id: "practice" }],
				client_addresses: domain === "gmail.com" ? [sender] : [],
			})),
		});
	};
	for (const domain of [
		"carr.us",
		"googlemail.com",
		"yahoo.com",
		"outlook.com",
		"hotmail.com",
		"live.com",
		"icloud.com",
		"me.com",
		"aol.com",
		"comcast.net",
		"att.net",
		"bellsouth.net",
		"cox.net",
		"verizon.net",
		"proton.me",
		"protonmail.com",
	])
		assert.deepEqual(rank(domain), [], domain);
	assert.equal(rank("gmail.com")[0]?.id, "0");
	assert.equal(rank("practice.test")[0]?.id, "0");
	const shared = rank("practice.test", 4);
	assert.equal(shared.length, 4);
	assert.equal(needsFilingReview(shared), true);
});

test("a calendar venue or contact block cannot supply or contradict the transaction street", () => {
	const rank = (text: string) =>
		rankFilingChoices({
			...franchise,
			subject: "742 N Fable Rd",
			text,
			deals: [annex],
		});
	for (const body of [
		"Location: Meeting at 17 Novel Ave",
		"Office: 17 Novel Ave | Mobile: 555-0100",
		"Jane Example, Broker\n17 Novel Ave\nexample@broker.test",
		"17 Novel Ave\nexample@broker.test\nMobile: 555-0100",
		"> 17 Novel Ave",
		"On Monday, Example wrote:\n17 Novel Ave",
	])
		assert.equal(needsFilingReview(rank(body)), false, body);
	for (const body of [
		"Location: Tour 17 Novel Ave",
		"Location: Lease at 17 Novel Ave",
		"Location: New site at 17 Novel Ave",
	])
		assert.equal(needsFilingReview(rank(body)), true, body);
});

test("a street direction after the suffix distinguishes sites and accepts abbreviations", () => {
	for (const [short, long] of [
		["N", "North"],
		["S", "South"],
		["E", "East"],
		["W", "West"],
		["NE", "Northeast"],
		["NW", "Northwest"],
		["SE", "Southeast"],
		["SW", "Southwest"],
	] as const) {
		const address = `742 Fable Road ${long}`;
		const rank = (text: string) =>
			rankFilingChoices({
				...franchise,
				deals: [{ ...annex, properties: [{ name: null, address }] }],
				text,
				subject: "Update",
			});
		const text = `Floor plan 742 Fable Rd.  ${short}`;
		assert.deepEqual(
			rank(text).map((c) => [c.id, c.passage]),
			[[annex.deal_id, text]],
		);
		if (short.length === 2) {
			const dotted = `Floor plan 742 Fable Rd. ${short[0]}.${short[1]}.`;
			assert.deepEqual(
				rank(dotted).map((c) => [c.id, c.passage]),
				[[annex.deal_id, dotted]],
			);
		}
		const other = short === "SE" ? "NW" : "SE";
		assert.deepEqual(
			rank(`Floor plan 742 Fable Road ${other}`).map((c) => [c.kind, c.name]),
			[["new_engagement", `742 Fable Road ${other}`]],
		);
	}
});

test("a signature without a sign-off cannot supply a building or practice", () => {
	for (const alias of [
		"Meadowlark Medical Plaza",
		"Thornapple Smiles LLC",
		"Meadowlark Property Center",
		"Meadowlark Center.",
		"Meadowlark Leasing",
		"meadowlark property center, LLC",
		"Meadowlark Property Center\n17 Novel Ave",
	]) {
		assert.deepEqual(
			rankFilingChoices({
				...franchise,
				deals: [annex],
				subject: "Update",
				text: `See you then.\n\nAlex Example\n${alias}\nexample@broker.test`,
			}),
			[],
			alias,
		);
	}
});

test("a job title between a building and an email address keeps the building in the signature", () => {
	const choices = rankFilingChoices({
		...franchise,
		deals: [annex],
		subject: "Update",
		text: "Jane Doe\nMeadowlark Center.\nManaging Director\njane@example.com",
	});
	assert.deepEqual(choices, []);
});

test("a company name beside contact details is not a transaction cue", () => {
	for (const name of [
		"Mayfly Leasing",
		"Mayfly Property",
		"Mayfly Leasing Center",
	]) {
		const choices = rankFilingChoices({
			...franchise,
			deals: [{ ...annex, name }],
			subject: "Update",
			text: `Alex Example\n${name}\n17 Novel Ave\nalex@broker.test`,
		});
		assert.deepEqual(choices, [], name);
	}
});

test("a paragraph above a contact block still supplies deal evidence", () => {
	const choices = rankFilingChoices({
		...franchise,
		deals: [annex],
		subject: "Update",
		text: "Silverwing Annex\n\nAlex Example\nExample Brokerage\nalex@broker.test",
	});
	assert.deepEqual(
		choices.map((c) => c.id),
		[annex.deal_id],
	);
});

test("a transaction in the last paragraph can still name a building", () => {
	for (const text of [
		"One more thing.\n\nPlease send the lease for Meadowlark.\nalex@broker.test",
		"Can we tour Meadowlark Center Tuesday?\ncoordinator@calendar.example.test",
		"Property:\nMeadowlark Center\nManaging Director\njane@example.com",
	]) {
		const choices = rankFilingChoices({
			...franchise,
			deals: [annex],
			subject: "Update",
			text,
		});
		assert.deepEqual(
			choices.map((c) => c.id),
			[annex.deal_id],
			text,
		);
	}
});

test("a wrapped transaction street still conflicts with the subject near contact details", () => {
	for (const cue of [
		"New site:\n",
		"New site:\n\n",
		"Floor plan for\n",
		"Tour:\n",
		"New site:\nLocation: ",
	]) {
		const choices = rankFilingChoices({
			...franchise,
			deals: [annex],
			subject: "Silverwing Annex",
			text: `${cue}17 Novel Ave\ncoordinator@calendar.example.test`,
		});
		assert.equal(needsFilingReview(choices), true, cue);
		assert.equal(
			choices.find((c) => c.kind === "new_engagement")?.name,
			"17 Novel Ave",
		);
	}
});

test("a contact line leaves the preceding message and its competing street intact", () => {
	for (const body of [
		"19 Fable Ave\nPlease confirm",
		"Hi Alex,\n\n19 Fable Ave\nPlease confirm.",
		"Hi Alex,\n\n19 Fable Ave\nPlease confirm.\nAlex Morgan",
		"Please confirm the lease at 19 Fable Ave.",
		"Please confirm.\n\nTour 19 Fable Ave",
		"Please confirm.\n\nNew Site\n19 Fable Ave",
		"Meadowlark - new site at 19 Fable Ave",
	]) {
		const choices = rankFilingChoices({
			...franchise,
			deals: [annex],
			subject: "Silverwing Annex",
			text: `${body}\ncoordinator@calendar.example.test`,
		});
		assert.deepEqual(
			choices.map((c) => c.name),
			["19 Fable Ave", annex.name],
			body,
		);
	}
});

test("a shared work domain keeps competing practices in review", () => {
	const domain = "shared.example.test";
	const choices = rankFilingChoices({
		...franchise,
		subject: "Update",
		text: "Please confirm.",
		sender: `staff@${domain}`,
		deals: ["first", "second"].map((id) => ({
			...annex,
			deal_id: id,
			practices: [{ domain, id }],
		})),
	});
	assert.deepEqual(
		choices.map((c) => c.id),
		["first", "second"],
	);
	assert.deepEqual(linkLadder({ ...conversation, conversation: [], choices }), {
		outcome: "review",
		reason: "several_deals",
	});
});

test("numbers before a street stay out of the filing address", () => {
	const deal = {
		deal_id: "ridge",
		name: "Fable Ortho",
		client_name: null,
		properties: [
			{ address: "999 Oak Ridge Ln", name: null },
			{ address: "4627 Opa Locka Ln", name: null },
		],
	};
	for (const subject of [
		"Amendment 2 - 999 Oak Ridge Ln",
		"2026-11-20 - 999 Oak Ridge Ln LOI",
		"Invoice 4471 - 999 Oak Ridge Ln",
		"Invoice 4471 999 Oak Ridge Ln",
		"Suite 100 - 999 Oak Ridge Ln",
		"995-999 Oak Ridge Ln",
		"2026-11-20_999-Oak-Ridge-Ln_LOI.pdf",
		"4627-Opa-Locka-Ln_Non-Binding-LOI.pdf",
		"PSA Draft 4627-Opa-Locka-Lane",
	]) {
		const choices = rankFilingChoices({
			...franchise,
			deals: [deal],
			text: "",
			subject,
		});
		assert.deepEqual(
			choices.map((c) => c.id),
			["ridge"],
			subject,
		);
	}
	const sites = rankFilingChoices({
		...franchise,
		deals: [],
		text: "",
		subject: "2026-11-20_999-Oak-Ridge-Ln_LOI.pdf",
	});
	assert.deepEqual(
		sites.map((c) => c.name),
		["999 Oak Ridge Ln"],
	);
});

test("a common word or a title before a dash cannot file unrelated mail", () => {
	for (const [name, subject] of [
		["Community Trust", "Your community newsletter"],
		["Community & Trust", "Your community newsletter"],
		["The Community Trust", "The community newsletter"],
		["Community LLC", "Your community newsletter"],
		["Renewal - Fable Ortho", "Renewal of your subscription"],
		["Springfield - Fable Ortho", "Springfield market report"],
		["Springfield Market - Fable Ortho", "Springfield market report"],
	] as const) {
		const deal = { deal_id: "fable", name, client_name: null, properties: [] };
		const rank = (title: string) =>
			rankFilingChoices({
				...franchise,
				deals: [deal],
				text: "",
				subject: title,
			});
		assert.deepEqual(rank(subject), [], name);
		assert.equal(rank(name)[0]?.id, deal.deal_id, name);
	}
});

test("filename streets and shortened trust names identify the same deal", () => {
	const deal = {
		deal_id: "ridge",
		name: "Oakridge Bank Trust",
		client_name: "Fable Bank & Trust",
		properties: [{ address: "999 Oak Ridge Ln", name: null }],
	};
	for (const subject of [
		"Fully Executed LOI - 999-Oak-Ridge-Ln_Non-Binding-LOI.pdf",
		"PSA Draft 999-Oak-Ridge-Lane",
		"LOI_999_Oak_Ridge_Ln.pdf",
		"Oakridge Bank LOI Draft",
		"Fable Bank proposal",
	]) {
		const choices = rankFilingChoices({
			deals: [deal],
			leads: [],
			vendors: [],
			text: "",
			subject,
		});
		assert.deepEqual(
			choices.map((c) => c.id),
			["ridge"],
			subject,
		);
	}
});
