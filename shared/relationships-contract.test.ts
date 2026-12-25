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
import {
	askCommand,
	askReceipt,
	askResponseCommand,
	askResponseReceipt,
	introBody,
	introBook,
	introBookQuery,
	namePermissionEndCommand,
} from "./relationships-intro.ts";
import { dealOriginCommand, origin } from "./relationships-origin.ts";
import { recordBody } from "./relationships-record.ts";
import {
	reviewDecisionCommand,
	reviewPage,
	reviewQuery,
} from "./relationships-review.ts";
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
const introduction = { idempotency_key: id(9), version };
const ask = {
	...introduction,
	connector_party_id: provider,
	target_party_id: client,
	assigned_to_user_id: other,
	basis: "offer",
};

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
		[
			askCommand,
			[
				...["offer", "recheck", "acquaintance", "roster"].map((basis) => ({
					...ask,
					basis,
				})),
				{ ...ask, party_link_id: spare },
			],
			[
				{ ...ask, basis: "suggested" },
				{ ...ask, target_party_id: provider },
				{ ...ask, party_link_id: null },
				{ ...ask, assigned_to_user_id: "joe" },
				{ ...ask, requested_by_user_id: other },
				introduction,
			],
		],
		[
			askResponseCommand,
			[
				...["will_introduce", "not_now", "doesnt_know"].map((response) => ({
					...introduction,
					response,
				})),
				...["call", "text", "email", "in_person"].map((channel) => ({
					...introduction,
					response: "use_my_name",
					channel,
				})),
				{
					...introduction,
					response: "use_my_name",
					channel: "call",
					expires_on: "2027-01-31",
				},
			],
			[
				{ ...introduction, response: "use_my_name" },
				{ ...introduction, response: "use_my_name", channel: "fax" },
				{
					...introduction,
					response: "use_my_name",
					channel: "call",
					expires_on: "2027-02-30",
				},
				{ ...introduction, response: "not_now", channel: "call" },
				{ ...introduction, response: "step_closed" },
			],
		],
		[
			namePermissionEndCommand,
			[
				{ ...introduction, as: "used" },
				{ ...introduction, as: "revoked" },
			],
			[
				introduction,
				{ ...introduction, as: "expired" },
				{ ...introduction, as: "used", used_at: "2026-12-24" },
			],
		],
		[
			reviewDecisionCommand,
			[
				{ ...introduction, decision: "confirm" },
				{ ...introduction, decision: "dismiss" },
			],
			[introduction, { ...introduction, decision: "skip" }],
		],
	];
	for (const [schema, accepted, refused] of cases) {
		for (const value of accepted)
			assert.ok(accepts(schema, value), JSON.stringify(value));
		for (const value of refused)
			assert.equal(accepts(schema, value), false, JSON.stringify(value));
	}
});

test("a list or review query takes its own filters only", () => {
	const targets = { view: "intro", mode: "targets" };
	for (const [schema, value, accepted] of [
		[introBookQuery, targets, true],
		[
			introBookQuery,
			{ ...targets, q: "Example", kind: "lead", owner: "dell", cursor: "1" },
			true,
		],
		[introBookQuery, { ...targets, kind: "vendor" }, true],
		[introBookQuery, { ...targets, kind: "deal" }, false],
		[introBookQuery, { ...targets, q: " " }, false],
		[introBookQuery, { ...targets, mode: "seats" }, false],
		[reviewQuery, { mode: "claims" }, true],
		[reviewQuery, { mode: "origins", cursor: "1" }, true],
		[reviewQuery, { mode: "example" }, false],
		[reviewQuery, { mode: "claims", owner: "joe" }, false],
	] as const)
		assert.equal(accepts(schema, value), accepted, JSON.stringify(value));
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
		"permission_ended",
	])
		assert.ok(accepts(refusal, { error }), error);
	assert.ok(
		accepts(refusal, { error: "version_conflict", current_version: version }),
	);
	assert.ok(
		accepts(refusal, { error: "provider_ineligible", party_id: provider }),
	);
	assert.ok(accepts(refusal, { error: "ask_already_open", ask_id: other }));
	assert.ok(
		accepts(refusal, { error: "open_step_exists", next_step_id: other }),
	);
	for (const value of [
		{ error: "ask_already_open" },
		{ error: "open_step_exists" },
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
const openAsk = {
	id: id(10),
	connector: named(provider, "Avery Example"),
	target: named(client, "Example Client"),
	basis: "offer",
	requested_by: "joe",
	assigned_to: "dell",
	asked_on: "2026-12-24",
	next_step_id: id(11),
	can_answer: false,
	version,
};
const permission = {
	id: id(12),
	connector: named(provider, "Avery Example"),
	target: named(client, "Example Client"),
	granted_to: "dell",
	channel: "call",
	granted_on: "2026-12-24",
	expires_on: "2027-02-22",
	can_end: false,
	version,
};
const connector = {
	connector: named(provider, "Avery Example"),
	firms: [named(other, "Example Firm")],
	facts: [{ ...fact, id: `link:${spare}`, trust: "offered" }],
	limit: "The offer was made to Dell.",
	handoff: {
		assigned_to: { user_id: id(13), partner: "dell" },
		basis: "offer",
		party_link_id: spare,
		label: "Ask Dell",
		blocked: null,
		version,
	},
	open_ask: openAsk,
	last_answer: {
		ask_id: id(14),
		response: "not_now",
		on: "2026-10-01",
		partner: "dell",
	},
};
const route = {
	...connector,
	kind: "connector",
	offered_to: "dell",
	permission,
	first_sentence: "Would you still introduce us to Example Client?",
};
const firms = { people: 1, known_firms: 1, uncertain: 0 };
const introTarget = {
	target: { ...named(client, "Example Client"), firms: [], owner: "joe" },
	firms,
	shown: [
		{
			kind: "direct",
			partner: "dell",
			facts: [fact],
			limit: null,
			first_sentence: "Call Example Client.",
		},
		route,
	],
	rest: [],
	someone_to_ask: [connector],
	open_asks: [openAsk],
	permissions: [permission],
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
			introBook,
			{
				view: "intro",
				mode: "targets",
				groups: [
					{
						state: "way_in",
						count: 1,
						rows: [
							{
								target: named(client, "Example Client"),
								kind: "lead",
								owner: null,
								state: "way_in",
								sentence: "Avery Example offered to introduce Dell.",
								firms,
							},
						],
					},
				],
				total: 1,
				next_cursor: "1",
			},
		],
		[
			decisionOf(introBody),
			{
				...decision,
				view: "intro",
				subject: { kind: "party", id: client, context: "lead" },
				actions: [{ command: "ask", label: "Ask Dell", blocked: null }],
				body: introTarget,
			},
		],
		[
			reviewPage,
			{
				mode: "claims",
				item: {
					id: id(15),
					activity_id: activity,
					vendor: named(provider, "Avery Example"),
					introduced_party: named(client, "Example Client"),
					made_by: "vendor",
					deal: null,
					quote: "Introducing you to Example Client.",
					on: "2026-12-01",
					mailbox_partner: "dell",
					facts: [{ ...fact, trust: "suggested" }],
					version,
				},
				remaining: 3,
				next_cursor: "1",
			},
		],
		[
			reviewPage,
			{ mode: "claims", item: null, remaining: 0, next_cursor: null },
		],
		[askReceipt, { version, ask_id: other, next_step_id: spare }],
		[askResponseReceipt, { version }],
		[askResponseReceipt, { version, permission_id: other, replayed: true }],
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
			{ context: "lead", holder: null, route: null, contact },
			{
				context: "lead",
				holder: "joe",
				route: {
					sentence: "Dell can ask Avery Example.",
					limit: null,
					connector: named(provider, "Avery Example"),
					basis: "offer",
					partner: "dell",
					routes: 2,
				},
				contact: null,
			},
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
	const four = Array.from({ length: 4 }, () => route);
	assert.equal(accepts(introBody, { ...introTarget, shown: four }), false);
});

test("a shared deal roster is a question, never a route", () => {
	const lead = (basis: string) => ({
		context: "lead",
		holder: null,
		route: {
			sentence: "Ask Avery Example.",
			limit: null,
			connector: named(provider, "Avery Example"),
			basis,
			partner: "joe",
			routes: 1,
		},
		contact: null,
	});
	assert.ok(accepts(recordBody, lead("acquaintance")));
	assert.equal(accepts(recordBody, lead("roster")), false);
});
