import assert from "node:assert/strict";
import { test } from "node:test";
import type { z } from "zod";
import {
	decisionOf,
	evidence,
	evidenceId,
	parseEvidenceId,
	refusal,
	services,
	subject,
} from "./relationships-core.ts";
import { dealOriginCommand, origin } from "./relationships-origin.ts";
import { recordBody } from "./relationships-record.ts";
import {
	seatAnswerCommand,
	seatChoiceCommand,
	seatOfferCommand,
	teamBody,
	teamBook,
} from "./relationships-team.ts";

const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [deal, client, provider, other, spare, activity] = [
	id(1),
	id(2),
	id(3),
	id(4),
	id(5),
	id(6),
] as const;
const version = "a".repeat(64);
const base = { idempotency_key: id(9), version, deal_id: deal };
const seat = { ...base, service: "lender" };

const accepts = (schema: z.ZodType, value: unknown) =>
	schema.safeParse(value).success;

test("evidence ids name one row, or one service on one deal", () => {
	const seatIds = services.map((service) => `seat:${deal}:${service}`);
	for (const value of [
		`origin:${deal}`,
		`offer:${other}`,
		`contact:${activity}`,
		`introduction:${other}`,
		...seatIds,
	])
		assert.ok(accepts(evidenceId, value), value);
	assert.deepEqual(parseEvidenceId(`contact:${activity}`), {
		kind: "contact",
		id: activity,
	});
	assert.deepEqual(parseEvidenceId(`seat:${deal}:title`), {
		kind: "seat",
		deal_id: deal,
		service: "title",
	});
	for (const value of [
		"",
		deal,
		`seat:${deal}`,
		`seat:${deal}:`,
		`seat:${deal}:architect`,
		`seat:${deal}:lender:lender`,
		`origin:${deal}:lender`,
		"origin:example",
		`example:${deal}`,
	]) {
		assert.equal(accepts(evidenceId, value), false, value);
		assert.equal(parseEvidenceId(value), null, value);
	}
});

test("a subject is a party in one role or a deal with an optional service", () => {
	for (const value of [
		{ kind: "party", id: client, context: "client" },
		{ kind: "party", id: client, context: "vendor" },
		{ kind: "deal", id: deal },
		{ kind: "deal", id: deal, service: "attorney" },
	])
		assert.ok(accepts(subject, value));
	for (const value of [
		{ kind: "party", id: client },
		{ kind: "party", id: client, context: "deal" },
		{ kind: "party", id: client, context: "client", service: "lender" },
		{ kind: "deal", id: deal, context: "deal" },
		{ kind: "deal", id: deal, service: "architect" },
	])
		assert.equal(accepts(subject, value), false, JSON.stringify(value));
});

test("commands accept only their own subject and change", () => {
	const cases: [z.ZodType, object[], object[]][] = [
		[
			seatAnswerCommand,
			[
				{ ...seat, answer: "has_own" },
				{ ...seat, answer: "has_own", provider_party_id: provider },
				{ ...seat, answer: "wants_names" },
				{ ...seat, answer: "declined" },
				{ ...seat, answer: "open" },
			],
			[
				{ ...seat, answer: "chosen" },
				{ ...seat, answer: "declined", provider_party_id: provider },
				{ ...seat, answer: "wants_names", provider_party_id: provider },
				{ ...seat, service: "architect", answer: "open" },
				{ ...seat, answer: "open", client_party_id: client },
				{ ...seat, answer: "open", version: "1" },
				{ ...seat, answer: "open", idempotency_key: "example" },
			],
		],
		[
			seatOfferCommand,
			[
				{ ...seat, provider_party_ids: [provider] },
				{ ...seat, provider_party_ids: [provider, other, spare] },
			],
			[
				{ ...seat, provider_party_ids: [] },
				{ ...seat, provider_party_ids: [provider, provider] },
				{ ...seat, provider_party_ids: [provider, other, spare, client] },
			],
		],
		[
			seatChoiceCommand,
			[{ ...seat, provider_party_id: provider }],
			[seat, { ...seat, provider_party_id: null }],
		],
		[
			dealOriginCommand,
			[
				{ ...base, kind: "referred", source_party_id: other },
				{
					...base,
					kind: "referred",
					source_party_id: other,
					introduction_id: id(7),
				},
				...["returning", "direct", "unknown", "disputed", "unanswered"].map(
					(kind) => ({ ...base, kind }),
				),
			],
			[
				{ ...base, kind: "referred" },
				{ ...base, kind: "direct", source_party_id: other },
				{ ...base, kind: "returning", introduction_id: id(7) },
				{ ...base, kind: "example" },
			],
		],
	];
	for (const [schema, accepted, refused] of cases) {
		for (const value of accepted)
			assert.ok(accepts(schema, value), JSON.stringify(value));
		for (const value of refused)
			assert.equal(accepts(schema, value), false, JSON.stringify(value));
	}
});

test("refusals carry the fact their screen needs", () => {
	for (const error of [
		"invalid_field_value",
		"context_mismatch",
		"not_found",
		"view_unavailable",
		"read_only_session",
		"names_already_offered",
		"returning_needs_earlier_deal",
		"invalid_introduction_citation",
	])
		assert.ok(accepts(refusal, { error }), error);
	assert.ok(
		accepts(refusal, { error: "version_conflict", current_version: version }),
	);
	assert.ok(
		accepts(refusal, { error: "provider_ineligible", party_id: provider }),
	);
	for (const value of [
		{ error: "version_conflict" },
		{ error: "provider_ineligible" },
		{ error: "example" },
	])
		assert.equal(accepts(refusal, value), false, JSON.stringify(value));
});

const named = (value: string, name: string) => ({ id: value, name });
const seatRow = {
	deal: named(deal, "Example Deal"),
	service: "lender",
	owner: "joe",
	client: named(client, "Example Client"),
	market: null,
	state: "open",
	due_on: "2026-12-30",
	steps: 2,
	provider: null,
};
const fact = {
	id: `contact:${activity}`,
	text: "Dell emailed them",
	on: "2026-12-01",
	precision: "day",
	trust: "observed",
	partner: "dell",
};
const decision = {
	view: "team",
	subject: { kind: "deal", id: deal, service: "lender" },
	headline: "Ask about a lender",
	reason: "Financing starts Dec 30",
	limit: null,
	facts: [fact],
	actions: [{ command: "seat-answer", label: "Record answer", blocked: null }],
	version,
};
const originValue = {
	deal: named(deal, "Example Deal"),
	client: named(client, "Example Client"),
	kind: "unanswered",
	source: null,
	introduction_id: null,
	suggestions: [
		{
			source: named(other, "Example Source"),
			introduction_id: null,
			fact: { ...fact, id: `origin:${deal}`, trust: "suggested" },
		},
	],
	has_earlier_deal: false,
	version,
};
const contact = {
	id: `contact:${activity}`,
	kind: "email",
	on: "2026-12-01",
	direction: "from_us",
	partner: "dell",
	count: 3,
};

test("reads keep what they name and drop what an older App does not know", () => {
	const candidate = {
		id: provider,
		name: "Avery Example",
		firms: [],
		facts: [],
		missing: [],
	};
	const team = {
		seat: seatRow,
		seats: [seatRow],
		roster: [],
		offers: [],
		candidates: {
			people: 1,
			known_firms: 0,
			uncertain: 1,
			shown: [candidate],
			rest: [],
			check_first: [],
		},
	};
	const samples: [z.ZodType, object][] = [
		[
			teamBook,
			{
				view: "team",
				mode: "seats",
				groups: [{ state: "open", count: 1, rows: [seatRow] }],
				total: 1,
				next_cursor: null,
			},
		],
		[decisionOf(teamBody), { ...decision, body: team }],
		[origin, originValue],
		[
			evidence,
			{
				id: `seat:${deal}:lender`,
				sentence: "The client wants names.",
				on: "2026-12-24",
				precision: "day",
				trust: "recorded",
				partner: "joe",
				provenance: "Saved by Joe",
				disagreement: null,
				corrections: [],
			},
		],
		...[
			{
				context: "client",
				how_found: "Referral",
				referred_by: named(other, "Example Source"),
				origin: originValue,
				seat: seatRow,
				earlier_choices: [],
				contact,
			},
			{
				context: "vendor",
				level: 2,
				owner: "dell",
				credit: { credited: 0, to_confirm: 3 },
				contact: null,
			},
			{ context: "lead", holder: null, contact },
			{
				context: "deal",
				origin: originValue,
				seat: null,
				seats: [seatRow],
				roster: [],
			},
		].map((body): [z.ZodType, object] => [
			decisionOf(recordBody),
			{ ...decision, body },
		]),
	];
	for (const [schema, value] of samples)
		assert.deepEqual(schema.parse({ ...value, example_later: true }), value);
});

test("no read shows more than three names at once", () => {
	const shown = Array.from({ length: 4 }, () => ({
		id: provider,
		name: "Avery Example",
		firms: [],
		facts: [],
		missing: [],
	}));
	assert.equal(
		accepts(teamBody.shape.candidates, {
			people: 4,
			known_firms: 0,
			uncertain: 4,
			shown,
			rest: [],
			check_first: [],
		}),
		false,
	);
});
