import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { decisionOf, type Subject } from "../../shared/relationships-core.ts";
import type { Origin } from "../../shared/relationships-origin.ts";
import { recordBody } from "../../shared/relationships-record.ts";
import type { SeatRow } from "../../shared/relationships-team.ts";
import { nextPartnerRead } from "../next-connection.ts";
import { doorTest } from "../test-door.ts";
import { readRecordDecision } from "./record.ts";

const { db, setup, cleanup, readerUrl, request } = doorTest();
const joe = randomUUID();
const dell = randomUUID();
const dual = randomUUID();
const provider = randomUUID();
const firm = randomUUID();
const lead = randomUUID();
const deal = randomUUID();
const priorDeal = randomUUID();
const vendorDeal = randomUUID();
const missingClientDeal = randomUUID();

before(async () => {
	await setup();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into role (slug, label, category_of) values
			('client', 'Client', null), ('vendor', 'Vendor', null), ('lead', 'Lead', null),
			('lender', 'Lender', 'vendor');
		insert into stage values ('lead', 'new', 'New');
		insert into how_found values ('referral', 'Referral');
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example Joe'), ('${dell}', 'person', 'Example Dell'),
			('${provider}', 'person', 'Example Provider'), ('${firm}', 'company', 'Example Firm'),
			('${lead}', 'person', 'Example Lead');
		insert into party (id, kind, name, how_found, referred_by_party_id)
			values ('${dual}', 'person', 'Example Two Roles', 'referral', '${provider}');
		insert into app_user (id, slug, is_account_partner) values
			('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into party_role (party_id, role, owner_user_id, relationship_level, stage) values
			('${dual}', 'client', null, null, null), ('${dual}', 'vendor', '${dell}', 2, null),
			('${dual}', 'lender', null, null, null), ('${lead}', 'lead', '${dell}', null, 'new'),
			('${provider}', 'vendor', '${joe}', null, null), ('${provider}', 'lender', null, null, null);
		update party set how_found = 'referral' where id = '${lead}';
		insert into deal (id, name, owner_user_id, created_at) values
			('${deal}', 'Example Current Deal', '${joe}', '2026-12-01'),
			('${priorDeal}', 'Example Earlier Deal', '${dell}', '2026-11-01'),
			('${vendorDeal}', 'Example Vendor Deal', '${dell}', '2026-10-01'),
			('${missingClientDeal}', 'Example Unassigned Deal', '${dell}', '2026-10-02');
		insert into deal_party (deal_id, party_id, role) values
			('${deal}', '${dual}', 'client'), ('${priorDeal}', '${dual}', 'client'),
			('${deal}', '${provider}', 'lender'), ('${vendorDeal}', '${dual}', 'lender');
		insert into party_company (person_id, company_id, started_on) values ('${provider}', '${firm}', '2020-01-01');
		insert into deal_origin (deal_id, kind, client_party_id)
			values ('${priorDeal}', 'returning', '${dual}');
		set local engine.job = '';
		set local engine.user_id = '${dell}';
		insert into next_step (party_id, owner_party_id, what, due_on, resolution) values
			('${lead}', '${dell}', 'Example closed step', '2026-11-01', 'done'),
			('${lead}', '${dell}', 'Ask about timing', '2026-12-28', null),
			('${dual}', '${dell}', 'Review the relationship', '2026-12-29', null);
		commit;`);
});
after(async () => {
	await db.query("rollback");
	await cleanup();
});

const decisionSchema = decisionOf(recordBody);
const providerName = { id: provider, name: "Example Provider" };
const currentDeal = { id: deal, name: "Example Current Deal" };
const client = { id: dual, name: "Example Two Roles" };
const origin: Origin = {
	deal: currentDeal,
	client,
	kind: "unanswered",
	source: null,
	introduction_id: null,
	suggestions: [
		{
			source: providerName,
			introduction_id: null,
			fact: {
				id: `origin:${deal}`,
				text: "Example acquisition suggestion",
				on: null,
				precision: "unknown",
				trust: "suggested",
				partner: null,
			},
		},
	],
	has_earlier_deal: true,
	version: "a".repeat(64),
};
const open: SeatRow = {
	deal: currentDeal,
	service: "attorney",
	owner: "joe",
	client,
	market: null,
	state: "open",
	due_on: "2026-12-30",
	steps: 1,
	provider: null,
};
const chosen: SeatRow = {
	...open,
	deal: { id: priorDeal, name: "Example Earlier Deal" },
	service: "lender",
	state: "chosen",
	provider: providerName,
};

const read = async (context: "client" | "vendor" | "lead", id = dual) => {
	const response = await request(
		{ user: "joe" },
		`relationships/decision?node=party:${id}&context=${context}&form=record&view=team`,
		{ method: "GET" },
	);
	assert.equal(response.status, 200);
	return decisionSchema.parse(await response.json());
};

test("a dual-role party gets distinct client and vendor answers and full-map views", async () => {
	const clientDecision = await read("client");
	const vendorDecision = await read("vendor");
	assert.deepEqual(clientDecision.subject, {
		kind: "party",
		id: dual,
		context: "client",
	});
	assert.deepEqual(vendorDecision.subject, {
		kind: "party",
		id: dual,
		context: "vendor",
	});
	assert.equal(clientDecision.view, "team");
	assert.equal(vendorDecision.view, "ref");
	assert.equal(clientDecision.body.context, "client");
	assert.equal(vendorDecision.body.context, "vendor");
	assert.equal(clientDecision.body.how_found, "Referral");
	assert.deepEqual(clientDecision.body.referred_by, providerName);
	assert.equal(vendorDecision.body.level, 2);
	assert.equal(vendorDecision.body.owner, "dell");
	assert.equal(vendorDecision.headline, "No referrals yet");
	assert.equal(
		vendorDecision.reason,
		"On 1 active deal. Review the relationship",
	);
	assert.notEqual(clientDecision.version, vendorDecision.version);
});

test("a lead decision shows the holder and the one open move", async () => {
	const decision = await read("lead", lead);
	assert.deepEqual(decision.body, {
		context: "lead",
		route: null,
		holder: "dell",
		contact: null,
	});
	assert.equal(decision.view, "intro");
	assert.match(decision.headline, /Dell/);
	assert.equal(decision.reason, "Ask about timing");
	assert.deepEqual(decision.actions, []);
});

test("a lead shows its best way in, the same for both partners, and offers no ask", async () => {
	const target = randomUUID();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name, how_found) values ('${target}', 'person', 'Example Routed Lead', 'referral');
		insert into party_role (party_id, role, owner_user_id, stage) values ('${target}', 'lead', '${joe}', 'new');
		commit`);
	const alone = await read("lead", target);
	assert.equal(alone.body.context, "lead");
	assert.equal(alone.body.route, null);
	assert.equal(alone.reason, "Who advises this practice?");

	await db.query(`begin; set local engine.user_id = '${joe}';
		insert into party_link (kind, party_id, other_party_id, started_on, recipient_user_id)
			values ('can_introduce', '${provider}', '${target}', (now() at time zone 'America/Chicago')::date - 120, '${dell}');
		commit`);
	const decision = await read("lead", target);
	assert.equal(decision.body.context, "lead");
	assert.deepEqual(decision.body.route, {
		sentence: "Example Provider offered to introduce Dell.",
		limit: "The offer is 120 days old. Check it still stands.",
		connector: providerName,
		basis: "recheck",
		partner: "dell",
		routes: 1,
	});
	assert.equal(decision.reason, "Review the next follow-up.");
	assert.deepEqual(decision.actions, []);

	await db.query(`begin; set local engine.user_id = '${dell}';
		with met as (insert into activity (kind, happened_at) values ('meeting', now() - interval '1 day') returning id)
		insert into activity_about (activity_id, party_id) select id, '${target}' from met;
		commit`);
	const spoken = await read("lead", target);
	assert.equal(spoken.body.context, "lead");
	assert.deepEqual(spoken.body.route, {
		sentence: "Dell already talks with them.",
		limit: null,
		connector: null,
		basis: null,
		partner: "dell",
		routes: 2,
	});
});

test("a vendor’s unanswered referrals are counted across deals", async () => {
	for (const [to_confirm, question] of [
		[1, "Did they refer 1 deal?"],
		[2, "Did they refer 2 deals?"],
	] as const) {
		const result = await nextPartnerRead(readerUrl, "joe", (tx) =>
			readRecordDecision(
				tx,
				{ kind: "party", id: dual, context: "vendor" },
				{
					readSeats: async () => [],
					readOrigins: async () => [],
					readOriginCounts: async () => ({
						total: 4,
						resolved: 0,
						answered: 1,
						credited: 0,
						to_confirm,
					}),
				},
			),
		);
		const answer = decisionSchema.parse(result);
		assert.equal(
			answer.reason,
			`On 1 active deal. ${question} Review the relationship`,
		);
	}
});

test("record decisions consume origin and seat readers and keep the origin command version", async () => {
	const readers = {
		readSeats: async (_tx: unknown, deals: readonly string[]) =>
			[open, chosen].filter((seat) => deals.includes(seat.deal.id)),
		readOrigins: async (_tx: unknown, deals: readonly string[]) =>
			[origin].filter((answer) => deals.includes(answer.deal.id)),
		readOriginCounts: async (_tx: unknown, source: string) => {
			assert.equal(source, dual);
			return { total: 4, resolved: 0, answered: 1, credited: 0, to_confirm: 3 };
		},
	};
	const decision = async (subject: Subject) =>
		decisionSchema.parse(
			await nextPartnerRead(readerUrl, "joe", (tx) =>
				readRecordDecision(tx, subject, readers),
			),
		);
	const clientAnswer = await decision({
		kind: "party",
		id: dual,
		context: "client",
	});
	assert.equal(clientAnswer.body.context, "client");
	assert.deepEqual(clientAnswer.body.origin, origin);
	assert.deepEqual(clientAnswer.body.seat, open);
	assert.equal(clientAnswer.version, origin.version);
	assert.deepEqual(clientAnswer.actions, [
		{ command: "deal-origin", label: "Answer deal origin", blocked: null },
	]);
	assert.deepEqual(clientAnswer.body.earlier_choices, [
		{
			service: "lender",
			provider: providerName,
			deal: chosen.deal,
		},
	]);

	const vendorAnswer = await decision({
		kind: "party",
		id: dual,
		context: "vendor",
	});
	assert.equal(vendorAnswer.body.context, "vendor");
	assert.deepEqual(vendorAnswer.body.credit, { credited: 0, to_confirm: 3 });
	assert.match(vendorAnswer.reason, /Did they refer 3 deals\?/);

	const dealAnswer = await decision({
		kind: "deal",
		id: deal,
		service: "attorney",
	});
	assert.equal(dealAnswer.body.context, "deal");
	assert.deepEqual(dealAnswer.body.origin, origin);
	assert.equal(dealAnswer.version, origin.version);
	assert.deepEqual(dealAnswer.body.seat, open);
	assert.deepEqual(dealAnswer.body.seats, [open]);
	assert.deepEqual(
		dealAnswer.body.roster.find(({ id }) => id === provider),
		{
			id: provider,
			name: providerName.name,
			role: "lender",
			role_label: "Lender",
			firms: [{ id: firm, name: "Example Firm" }],
		},
	);
	assert.deepEqual(dealAnswer.actions, [
		{ command: "deal-origin", label: "Answer deal origin", blocked: null },
	]);
	assert.doesNotMatch(
		JSON.stringify([
			dealAnswer.headline,
			dealAnswer.reason,
			dealAnswer.actions,
		]),
		/acquisition suggestion|Example Provider/,
	);

	const answered: Origin = {
		...origin,
		deal: chosen.deal,
		kind: "returning",
		suggestions: [],
		version: "b".repeat(64),
	};
	const noClient: Origin = {
		...origin,
		deal: { id: missingClientDeal, name: "Example Unassigned Deal" },
		client: null,
		suggestions: [],
	};
	const readDeal = async (id: string) =>
		decisionSchema.parse(
			await nextPartnerRead(readerUrl, "joe", (tx) =>
				readRecordDecision(
					tx,
					{ kind: "deal", id },
					{
						...readers,
						readOrigins: async () => [id === priorDeal ? answered : noClient],
					},
				),
			),
		);
	const earlier = await readDeal(priorDeal);
	assert.equal(earlier.body.context, "deal");
	assert.deepEqual(earlier.body.seats, [chosen]);
	assert.equal(earlier.body.seat, null);
	assert.equal(earlier.headline, "Returning client");
	assert.equal(earlier.version, answered.version);
	assert.equal(earlier.actions[0]?.label, "Correct deal origin");

	const unassigned = await readDeal(missingClientDeal);
	assert.equal(unassigned.body.context, "deal");
	assert.deepEqual(unassigned.body.seats, []);
	assert.deepEqual(unassigned.body.roster, []);
	assert.equal(
		unassigned.actions[0]?.blocked,
		"Add a client to answer deal origin.",
	);
});
