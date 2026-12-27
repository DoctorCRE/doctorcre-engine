import assert from "node:assert/strict";
import { test } from "node:test";
import type { PlaybookRepresentation } from "../../shared/deal-playbook.ts";
import {
	type IntakeFacts,
	type IntakeSubject,
	intakePrepOf,
} from "./intake-prep.ts";

const file = {
	document_id: "rep",
	name: "Example representation agreement",
	version: 1,
};
const representation = (
	agreement: PlaybookRepresentation["agreement"],
	skip_reason: string | null = null,
): PlaybookRepresentation => ({
	agreement,
	skip_reason,
	outreach:
		agreement.status === "executed" || skip_reason ? "clear" : "unconfirmed",
});

const playbookSource = {
	id: "s0",
	locator: "Example playbook p.2",
	observed_on: null,
	document_id: null,
	activity_id: null,
	deal_id: null,
};

const subject: IntakeSubject = {
	id: "deal",
	name: "Example Dental Relocation",
	owner: "joe",
	kind: "lease",
	reason: "relocation",
	client_name: "Example Dental PLLC",
	client_email: "office@example.test",
	participants: [
		{
			role: "attorney",
			name: "Example Counsel",
			email: "counsel@example.test",
			phone: "555-0100",
		},
		{
			role: "listing_agent",
			name: "Example Listing Co",
			email: "listing@example.test",
			phone: null,
		},
	],
	market: "Example City",
	market_agent: null,
	account_name: null,
	account_owner: null,
	target_move_in_on: "2027-06-01",
	renews_lease: { address: "1 Example Plaza", expiration_on: "2027-05-31" },
	properties: [{ id: "p1" }],
	checklist: {
		phases: [
			{
				items: [
					{
						id: "requirements",
						label: "Requirements",
						status: "complete",
						guidance: [
							{
								title: "Confirm operatory count",
								notes: "Ask how many operatories the practice needs.",
								sources: [playbookSource],
								freshness: { due_on: "2027-01-01", stale: false },
							},
						],
					},
					{
						id: "market_survey",
						label: "Market survey",
						status: "not_recorded",
					},
					{
						id: "tour_notes",
						label: "Tour notes",
						status: "not_recorded",
						guidance: [
							{
								title: "Not intake",
								notes: null,
								sources: [],
								freshness: { due_on: "2027-01-01", stale: false },
							},
						],
					},
				],
			},
		],
	},
};

const facts: IntakeFacts = {
	representation: representation({ status: "executed", signed: file }),
	need: {
		name: "Example clinic need",
		min_sf: 2400,
		max_sf: 3000,
		space_type: "Medical office",
		max_rate_sf_yr: 28.5,
		market: "Example North",
		must_haves: "Ground floor",
	},
};

test("representation reads as signed, awaiting signature, skipped with its reason, or missing", () => {
	const states = [
		[representation({ status: "executed", signed: file }), "signed"],
		[representation({ status: "sent", sent: file }), "awaiting_signature"],
		[
			representation({ status: "replacement_sent", signed: file, sent: file }),
			"awaiting_signature",
		],
		[
			representation({ status: "none" }, "Client declined an agreement"),
			"skipped",
		],
		[representation({ status: "none" }), "missing"],
	] as const;
	for (const [read, state] of states)
		assert.equal(
			intakePrepOf(subject, { ...facts, representation: read }).representation
				.state,
			state,
		);
	const skipped = intakePrepOf(subject, {
		...facts,
		representation: representation(
			{ status: "none" },
			"Client declined an agreement",
		),
	});
	assert.match(skipped.representation.detail, /Client declined an agreement/);
	const awaiting = intakePrepOf(subject, {
		...facts,
		representation: representation({ status: "sent", sent: file }),
	});
	assert.match(
		awaiting.representation.detail,
		/Example representation agreement/,
	);
	assert.deepEqual(intakePrepOf(subject, facts).holds, []);
	assert.match(
		awaiting.holds.join(" "),
		/Wait to send the welcome or call listing agents/,
	);
	assert.match(
		intakePrepOf(subject, {
			...facts,
			representation: representation({ status: "none" }),
		}).holds.join(" "),
		/^No ETL yet\. Wait to send the welcome or call listing agents\.$/,
	);
});

test("intake prep calls the signed representation agreement an ETL", () => {
	const detail = (read: ReturnType<typeof representation>) =>
		intakePrepOf(subject, { ...facts, representation: read });
	const signed = detail(representation({ status: "executed", signed: file }));
	assert.equal(
		signed.representation.detail,
		"Signed ETL on file: Example representation agreement.",
	);
	assert.equal(
		detail(representation({ status: "none" })).representation.detail,
		"No ETL on file.",
	);
	const held = detail(representation({ status: "sent", sent: file }));
	assert.deepEqual(held.holds, [
		"ETL not signed. Wait to send the welcome or call listing agents.",
	]);
});

test("the welcome note goes only to the reviewed client address and is copy only without one", () => {
	const prep = intakePrepOf(subject, facts);
	assert.deepEqual(prep.welcome.emails, ["office@example.test"]);
	assert.equal(prep.welcome.to, "Example Dental PLLC");
	assert.doesNotMatch(JSON.stringify(prep.welcome), /counsel@|listing@/);
	const contacts = intakePrepOf(
		{
			...subject,
			participants: [
				...subject.participants,
				{
					role: "client_contact",
					name: "Example Office Manager",
					email: "manager@example.test",
					phone: null,
				},
			],
		},
		facts,
	);
	assert.deepEqual(contacts.welcome.emails, [
		"office@example.test",
		"manager@example.test",
	]);
	assert.equal(
		contacts.welcome.to,
		"Example Dental PLLC, Example Office Manager",
	);
	const missing = intakePrepOf({ ...subject, client_email: null }, facts);
	assert.deepEqual(missing.welcome.emails, []);
	assert.match(
		missing.holds.join(" "),
		/No client email on file\. Copy the note and send it yourself\./,
	);
	assert.match(
		intakePrepOf(
			{ ...subject, client_name: null, client_email: null },
			facts,
		).holds.join(" "),
		/No client on this deal/,
	);
});

test("feasibility cites each verified fact and asks about every missing one", () => {
	const prep = intakePrepOf(subject, facts);
	assert.deepEqual(prep.feasibility.verified, [
		{ label: "Deal type", value: "Lease · Relocation", source: "Deal record" },
		{
			label: "Size",
			value: "2,400–3,000 SF",
			source: "Space need “Example clinic need”",
		},
		{
			label: "Space type",
			value: "Medical office",
			source: "Space need “Example clinic need”",
		},
		{
			label: "Rent budget",
			value: "Up to $28.50/SF/yr",
			source: "Space need “Example clinic need”",
		},
		{
			label: "Must-haves",
			value: "Ground floor",
			source: "Space need “Example clinic need”",
		},
		{ label: "Target move-in", value: "2027-06-01", source: "Plan date" },
		{
			label: "Current lease ends",
			value: "2027-05-31",
			source: "Lease at 1 Example Plaza",
		},
	]);
	assert.deepEqual(prep.feasibility.unverified, []);
	const bare = intakePrepOf(
		{ ...subject, reason: null, target_move_in_on: null, renews_lease: null },
		{ ...facts, need: null },
	);
	assert.deepEqual(
		bare.feasibility.unverified.map(({ label }) => label),
		["Renew or relocate", "Size", "Rent budget", "Target move-in"],
	);
	const purchase = intakePrepOf(
		{ ...subject, kind: "purchase", reason: null, renews_lease: null },
		facts,
	);
	assert.deepEqual(
		purchase.feasibility.unverified.map(({ label }) => label),
		["Purchase budget", "Financing"],
	);
	assert.equal(
		purchase.feasibility.verified.some(({ label }) => label === "Rent budget"),
		false,
	);
});

test("professional roles fit the deal type, and each introduction goes to one side only", () => {
	const roles = (s: Partial<IntakeSubject>) =>
		intakePrepOf({ ...subject, ...s }, facts).team.map(({ role }) => role);
	assert.deepEqual(roles({}), [
		"attorney",
		"contractor",
		"architect",
		"equipment_it",
	]);
	assert.deepEqual(roles({ reason: "renewal" }), ["attorney"]);
	assert.deepEqual(roles({ kind: "purchase", reason: null }), [
		"attorney",
		"lender",
		"title",
		"cpa",
	]);
	assert.deepEqual(roles({ kind: "other", reason: null }), ["attorney"]);
	assert.deepEqual(
		roles({
			reason: "renewal",
			participants: [
				{ role: "cpa", name: "Example CPA", email: null, phone: null },
			],
		}),
		["attorney", "cpa"],
		"a professional already on the deal stays listed",
	);
	const team = intakePrepOf(subject, facts).team;
	const [attorney, contractor] = team;
	assert.ok(attorney && contractor);
	assert.deepEqual(attorney.on_deal, [
		{
			name: "Example Counsel",
			email: "counsel@example.test",
			phone: "555-0100",
		},
	]);
	assert.deepEqual(attorney.introduction.emails, ["counsel@example.test"]);
	assert.equal(attorney.introduction.to, "Example Counsel");
	assert.doesNotMatch(
		attorney.introduction.body,
		/28\.50|office@example/,
		"a professional sees no budget or client address",
	);
	assert.deepEqual(contractor.on_deal, []);
	assert.deepEqual(contractor.introduction.emails, ["office@example.test"]);
	assert.equal(contractor.introduction.to, "Example Dental PLLC");
	assert.match(contractor.introduction.body, /contractor/i);
	const noEmail = intakePrepOf(
		{
			...subject,
			participants: [
				{ role: "attorney", name: "Example Counsel", email: null, phone: null },
			],
		},
		facts,
	).team[0];
	assert.deepEqual(noEmail?.introduction.emails, []);
});

test("national, market and survey gaps are named from the deal's own records", () => {
	const checks = (s: Partial<IntakeSubject>, f: Partial<IntakeFacts> = {}) =>
		intakePrepOf({ ...subject, ...s }, { ...facts, ...f }).market.map(
			({ label, state }) => `${label}:${state}`,
		);
	assert.deepEqual(checks({}), [
		"Target market:ready",
		"Location criteria:ready",
		"Listing side:ready",
		"Market survey:verify",
	]);
	assert.deepEqual(
		checks(
			{
				account_name: "Example Brand",
				account_owner: "dell",
				market: null,
				participants: [],
				checklist: { phases: [] },
			},
			{ need: null },
		),
		[
			"National account:verify",
			"Market agent:missing",
			"Target market:missing",
			"Location criteria:missing",
			"Listing side:verify",
			"Market survey:missing",
		],
	);
	const national = intakePrepOf(
		{
			...subject,
			account_name: "Example Brand",
			account_owner: "dell",
			market_agent: "Example Agent",
		},
		facts,
	);
	assert.match(national.market[0]?.detail ?? "", /Example Brand.*Dell/);
	assert.equal(national.market[1]?.state, "ready");
	const surveyed = intakePrepOf(
		{
			...subject,
			checklist: {
				phases: [
					{
						items: [
							{
								id: "market_survey",
								label: "Market survey",
								status: "complete",
							},
						],
					},
				],
			},
		},
		facts,
	);
	assert.equal(surveyed.market.at(-1)?.state, "ready");
	assert.match(
		intakePrepOf(subject, { ...facts, need: null }).market.at(-1)?.detail ?? "",
		/size, rent budget/,
	);
});

test("only intake-step guidance from the current playbook is surfaced with its sources", () => {
	assert.deepEqual(intakePrepOf(subject, facts).guidance, [
		{
			step: "Requirements",
			title: "Confirm operatory count",
			notes: "Ask how many operatories the practice needs.",
			sources: [playbookSource],
			freshness: { due_on: "2027-01-01", stale: false },
		},
	]);
});

test("a professional introduction asks about fit without naming the client or deal or claiming representation", () => {
	const unsigned = intakePrepOf(subject, {
		...facts,
		representation: representation({ status: "sent", sent: file }),
	});
	const attorney = unsigned.team.find(({ role }) => role === "attorney");
	assert.ok(attorney);
	const { subject: line, body } = attorney.introduction;
	const mail = new URL(
		`mailto:counsel@example.test?${new URLSearchParams({ subject: line, body })}`,
	);
	const shown = [
		line,
		body,
		mail.searchParams.get("subject"),
		mail.searchParams.get("body"),
	].join("\n");
	assert.doesNotMatch(
		shown,
		/Example Dental|Relocation|represent/i,
		"the professional sees no client, deal or representation claim",
	);
	assert.match(body, /available/);
	assert.match(body, /attorney/);
});

test("a lender on file is not financing, so pre-qualification stays open in the plan and the welcome note", () => {
	const prep = intakePrepOf(
		{
			...subject,
			kind: "purchase",
			reason: null,
			participants: [
				{ role: "lender", name: "Example Bank", email: null, phone: null },
			],
		},
		facts,
	);
	assert.partialDeepStrictEqual(prep.feasibility.verified.at(-1), {
		label: "Lender on file",
		value: "Example Bank",
		source: "Deal participants",
	});
	assert.equal(
		prep.feasibility.verified.some(({ label }) => label === "Financing"),
		false,
	);
	assert.ok(
		prep.feasibility.unverified.some(({ label }) => label === "Financing"),
	);
	assert.match(prep.welcome.body, /Has a lender pre-qualified the client\?/);
});

test("one-sided size bounds keep their direction", () => {
	const size = (min_sf: number | null, max_sf: number | null) =>
		intakePrepOf(subject, {
			...facts,
			need: facts.need && { ...facts.need, min_sf, max_sf },
		}).feasibility.verified.find(({ label }) => label === "Size")?.value;
	assert.equal(size(2000, null), "at least 2,000 SF");
	assert.equal(size(null, 2000), "up to 2,000 SF");
	assert.equal(size(2000, 2000), "2,000 SF");
	assert.equal(size(2000, 2500), "2,000–2,500 SF");
});

test("the market survey names the missing property being priced", () => {
	const survey = (properties: IntakeSubject["properties"]) =>
		intakePrepOf({ ...subject, properties }, facts).market.at(-1);
	assert.deepEqual(survey([]), {
		label: "Market survey",
		state: "missing",
		detail: "Missing survey inputs: property being priced.",
	});
	assert.deepEqual(survey([{ id: "p1" }]), {
		label: "Market survey",
		state: "verify",
		detail: "Inputs are on file. No survey recorded yet.",
	});
});

test("a zero rent budget is a recorded survey input", () => {
	assert.ok(facts.need);
	const prep = intakePrepOf(
		{ ...subject, properties: [{ id: "example-property" }] },
		{ ...facts, need: { ...facts.need, max_rate_sf_yr: 0 } },
	);
	assert.partialDeepStrictEqual(prep.feasibility.verified, [
		{ label: "Rent budget", value: "Up to $0.00/SF/yr" },
	]);
	assert.equal(
		prep.market.find(({ label }) => label === "Market survey")?.state,
		"verify",
	);
});

test("guidance keeps locator-free filed sources and flags an overdue review", () => {
	const document = {
		id: "s1",
		locator: null,
		observed_on: "2026-01-05",
		document_id: "doc1",
		activity_id: null,
		deal_id: null,
	};
	const freshness = { due_on: "2026-02-01", stale: true };
	const prep = intakePrepOf(
		{
			...subject,
			checklist: {
				phases: [
					{
						items: [
							{
								id: "requirements",
								label: "Requirements",
								status: "complete",
								guidance: [
									{
										title: "Confirm operatory count",
										notes: null,
										sources: [document],
										freshness,
									},
								],
							},
						],
					},
				],
			},
		},
		facts,
	);
	assert.deepEqual(prep.guidance, [
		{
			step: "Requirements",
			title: "Confirm operatory count",
			notes: null,
			sources: [document],
			freshness,
		},
	]);
});
