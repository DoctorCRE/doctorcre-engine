import assert from "node:assert/strict";
import { test } from "node:test";
import type { Detail, Evidence, EvidenceState, SourceRef } from "./evidence.ts";
import {
	basisDigest,
	confirmable,
	type Fact,
	project,
	structuredFacts,
	weeklyFact,
} from "./projection.ts";
import type { Membership, Reader } from "./readers.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const CLIENT = id(1);
const LENDER = id(2);
const BUILDER_A = id(3);
const BUILDER_B = id(4);
const BANKER = id(5);

const source = (kind: SourceRef["kind"], n: number, revision = "r1") => ({
	kind,
	id: id(n),
	revision,
});
const item = (
	kind: SourceRef["kind"],
	n: number,
	detail: Detail,
	state: EvidenceState = "added",
): Evidence => ({ source: source(kind, n), state, detail });

const reader = (
	party_id: string,
	contact_id: string,
	role: Reader["role"],
	address: string,
): Reader =>
	role === "client" || role === "client_contact"
		? {
				audience: "client",
				role,
				party_id,
				contact_id,
				name: "Example Reader",
				address,
				cc: "riley@example.test",
			}
		: {
				audience: "vendor",
				role,
				party_id,
				contact_id,
				name: "Example Reader",
				address,
				cc: "riley@example.test",
			};
const casey = reader(CLIENT, CLIENT, "client", "casey@example.test");
const lender = reader(LENDER, BANKER, "lender", "morgan@example.test");
const builderA = reader(
	BUILDER_A,
	BUILDER_A,
	"contractor",
	"avery@example.test",
);
const builderB = reader(
	BUILDER_B,
	BUILDER_B,
	"contractor",
	"blake@example.test",
);

const memberships: Membership[] = [
	{ party_id: CLIENT, role: "client" },
	{ party_id: LENDER, role: "lender" },
	{ party_id: BUILDER_A, role: "contractor" },
	{ party_id: BUILDER_B, role: "contractor" },
];
const basis = (evidence: Evidence[], complete = true) => ({
	call_id: id(90),
	cutoff: "2026-12-14T16:00:00+00:00",
	deal_id: id(91),
	owner: id(92),
	evidence,
	complete,
});

// Distinct synthetic markers and numbers that must never leave their source.
const MARKERS = [
	"MARKER-VENDOR-PRIVATE",
	"MARKER-COMMISSION-7731",
	"MARKER-STRATEGY",
	"MARKER-RUMOR",
	"31.50",
];
const step = (n: number, owner: string, due: string | null) =>
	item("next_step", n, {
		kind: "next_step",
		status: "open",
		owner_party_id: owner,
		due_on: due,
	});
const week: Evidence[] = [
	item("tour_plan", 10, {
		kind: "tour_plan",
		status: "completed",
		on: "2026-12-11",
	}),
	step(11, CLIENT, "2026-12-18"),
	step(12, LENDER, "2026-12-22"),
	step(13, BUILDER_A, "2026-12-21"),
	step(14, BUILDER_B, "2026-12-23"),
	item("offer", 15, { kind: "offer", status: "countered", latest: true }),
	item("activity", 16, { kind: "activity", deals: 1, note: true }),
	item("email", 17, { kind: "email", deals: 1, quoted_history: true }),
];
const confirmed: Fact[] = [
	{
		kind: "schedule",
		source: source("email", 17),
		date_kind: "financing_deadline",
		on: "2027-01-08",
	},
	{
		kind: "schedule",
		source: source("activity", 16),
		date_kind: "site_access",
		on: "2026-12-19",
	},
];
const facts = [...structuredFacts(week, memberships), ...confirmed];
const packetFor = (who: Reader) => project(basis(week), who, facts);
const verified = (who: Reader) => {
	const packet = packetFor(who);
	assert.equal(packet.state, "verified");
	return packet.state === "verified" ? packet : assert.fail();
};

test("a client packet keeps only the tour and the client's decision", () => {
	const privateWords: Evidence[] = [
		item("activity", 60, { kind: "activity", deals: 1, note: true }),
		item("email", 61, { kind: "email", deals: 1, quoted_history: true }),
	];
	const evidence = [...week.slice(0, 3), ...privateWords];
	const commission: Fact = {
		kind: "schedule",
		source: source("activity", 60),
		date_kind: "commission_due",
		on: "2027-01-02",
	};
	assert.equal(confirmable(commission, evidence), false);
	const packet = project(
		basis(evidence),
		casey,
		structuredFacts(evidence, memberships),
	);
	assert.equal(packet.state, "verified");
	assert.deepEqual(packet.state === "verified" ? packet.facts : [], [
		{
			kind: "tour",
			source: source("tour_plan", 10),
			status: "completed",
			on: "2026-12-11",
		},
		{
			kind: "request",
			source: source("next_step", 11),
			role: "client",
			party_id: CLIENT,
			due_on: "2026-12-18",
		},
	]);
	const text = JSON.stringify(packet);
	for (const marker of [...MARKERS, "2026-12-22", "2027-01-02"])
		assert.equal(text.includes(marker), false, marker);
});

test("the lender and two contractors each get only their own request and permitted date", () => {
	const lenderPacket = verified(lender);
	const a = verified(builderA);
	const b = verified(builderB);
	assert.deepEqual(
		lenderPacket.facts.map((fact) => [
			fact.kind,
			"on" in fact ? fact.on : fact.kind === "request" ? fact.due_on : null,
		]),
		[
			["request", "2026-12-22"],
			["schedule", "2027-01-08"],
		],
	);
	assert.deepEqual(
		a.facts.map((fact) => [
			fact.kind,
			"on" in fact ? fact.on : fact.kind === "request" ? fact.due_on : null,
		]),
		[
			["request", "2026-12-21"],
			["schedule", "2026-12-19"],
		],
	);
	assert.deepEqual(
		b.facts.map((fact) => [
			fact.kind,
			"on" in fact ? fact.on : fact.kind === "request" ? fact.due_on : null,
		]),
		[
			["request", "2026-12-23"],
			["schedule", "2026-12-19"],
		],
	);
	assert.equal(JSON.stringify(a).includes("2026-12-23"), false);
	assert.equal(JSON.stringify(b).includes("2026-12-21"), false);
	for (const packet of [lenderPacket, a, b]) {
		const kinds = new Set(packet.facts.map((fact) => fact.kind));
		assert.equal(kinds.has("tour") || kinds.has("offer"), false);
	}
	assert.notEqual(a.basis, b.basis, "two vendors in one role stay independent");
});

test("structured facts project only current, unambiguous statuses", () => {
	const facts = structuredFacts(
		[
			item(
				"tour_plan",
				20,
				{ kind: "tour_plan", status: "unknown", on: "2026-12-12" },
				"contradicted",
			),
			item("tour_plan", 21, {
				kind: "tour_plan",
				status: "scheduled",
				on: "2026-12-18",
			}),
			item("offer", 22, { kind: "offer", status: "accepted", latest: false }),
			item("offer", 23, { kind: "offer", status: "superseded", latest: true }),
			item("deal_phase_change", 24, {
				kind: "deal_phase_change",
				phase: "negotiation",
				latest: false,
			}),
			item("deal_phase_change", 25, {
				kind: "deal_phase_change",
				phase: "dead",
				latest: true,
			}),
			item("document", 26, {
				kind: "document",
				document_kind: "lease",
				version: 1,
				superseded: true,
			}),
			item("document", 27, {
				kind: "document",
				document_kind: "invoice",
				version: 2,
				superseded: false,
			}),
			step(28, BUILDER_A, null),
			{ ...step(29, CLIENT, null), state: "withdrawn" },
			item("next_step", 30, {
				kind: "next_step",
				status: "done",
				owner_party_id: CLIENT,
				due_on: null,
			}),
		],
		[...memberships, { party_id: BUILDER_A, role: "architect" }],
	);
	assert.deepEqual(
		facts.map((fact) =>
			fact.kind === "tour" ? [fact.kind, fact.status] : [fact.kind],
		),
		[["tour", "scheduled"], ["phase"], ["document"]],
		"a future tour stays scheduled; a person in two roles gets no request",
	);
	const packet = project(basis([]), casey, facts);
	assert.equal(packet.state, "verified");
	assert.deepEqual(
		packet.state === "verified" ? packet.facts.map((fact) => fact.kind) : [],
		["tour"],
		"a lost deal and an invoice stay internal",
	);
});

test("a partner's assertion stands only on this week's unstructured words", () => {
	const evidence = [
		item("email", 40, { kind: "email", deals: 1, quoted_history: false }),
		item("email", 41, { kind: "email", deals: 2, quoted_history: false }),
		item("weekly_call_excerpt", 42, { kind: "weekly_call_excerpt" }),
		item("tour_plan", 43, {
			kind: "tour_plan",
			status: "scheduled",
			on: "2026-12-18",
		}),
		{
			source: source("activity", 44),
			state: "withdrawn" as const,
			detail: null,
		},
	];
	const schedule = (
		kind: SourceRef["kind"],
		n: number,
		revision = "r1",
	): Extract<Fact, { kind: "schedule" }> => ({
		kind: "schedule",
		source: source(kind, n, revision),
		date_kind: "plan_due",
		on: "2026-12-30",
	});
	assert.equal(confirmable(schedule("email", 40), evidence), true);
	assert.equal(
		confirmable(schedule("email", 40, "r2"), evidence),
		false,
		"changed revision",
	);
	assert.equal(
		confirmable(schedule("email", 41), evidence),
		false,
		"multi-deal mail",
	);
	assert.equal(
		confirmable(schedule("weekly_call_excerpt", 42), evidence),
		true,
	);
	assert.equal(
		confirmable(schedule("tour_plan", 43), evidence),
		false,
		"structured source",
	);
	assert.equal(
		confirmable(schedule("activity", 44), evidence),
		false,
		"withdrawn",
	);
	assert.equal(
		confirmable(
			{
				kind: "tour",
				source: source("email", 40),
				status: "completed",
				on: "2026-12-11",
			},
			evidence,
		),
		false,
		"a tour is never asserted from prose",
	);
	assert.equal(
		confirmable(
			{ ...schedule("email", 40), date_kind: "commission_due" },
			evidence,
		),
		false,
	);
	assert.equal(
		weeklyFact.safeParse({ ...schedule("email", 40), note: "MARKER-SECRET" })
			.success,
		false,
		"no fact carries free text",
	);
});

test("incomplete evidence or no eligible fact blocks the reader", () => {
	assert.deepEqual(project(basis(week, false), casey, facts), {
		state: "blocked",
		reason: "incomplete_evidence",
	});
	assert.deepEqual(project(basis([]), lender, [facts[0] as Fact]), {
		state: "blocked",
		reason: "no_eligible_fact",
	});
});

test("the basis changes with any reader, source or fact and ignores order", () => {
	const facts = [confirmed[0] as Fact, confirmed[1] as Fact];
	const base = basisDigest(basis(week), lender, facts);
	assert.match(base, /^[0-9a-f]{64}$/);
	assert.equal(
		basisDigest(basis([...week].reverse()), lender, [...facts].reverse()),
		base,
	);
	const swaps: Reader[] = [
		{ ...lender, address: "other@example.test" },
		{ ...lender, party_id: id(70) },
		{ ...lender, contact_id: id(71) },
		{ ...lender, cc: "someone@example.test" },
		{ ...builderA },
	];
	for (const swapped of swaps)
		assert.notEqual(basisDigest(basis(week), swapped, facts), base);
	assert.notEqual(
		basisDigest(
			basis([
				{
					...item("email", 17, {
						kind: "email",
						deals: 1,
						quoted_history: true,
					}),
					source: source("email", 17, "r2"),
				},
				...week.slice(0, 7),
			]),
			lender,
			facts,
		),
		base,
	);
	assert.notEqual(
		basisDigest({ ...basis(week), owner: id(93) }, lender, facts),
		base,
	);
	assert.notEqual(basisDigest(basis(week), lender, facts.slice(1)), base);
});
