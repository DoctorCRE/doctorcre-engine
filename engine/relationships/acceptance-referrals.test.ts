import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import {
	commandReceipt,
	decisionOf,
	evidence,
	type PartySubject,
} from "../../shared/relationships-core.ts";
import {
	coverageBook,
	type OriginReviewPage,
	originReviewPage,
} from "../../shared/relationships-coverage.ts";
import type { OriginKind } from "../../shared/relationships-origin.ts";
import { recordBody } from "../../shared/relationships-record.ts";
import {
	type LineageNode,
	type OutcomeAnswer,
	type RefBody,
	refBody,
	refBook,
	type SourceRow,
	stripLength,
} from "../../shared/relationships-ref.ts";
import {
	type SeatAnswerCommand,
	teamBody,
} from "../../shared/relationships-team.ts";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { partnerApp } from "../worker.ts";

// The traces pre-registered in the Relationships drawing, §4.1 and §4.4, by number.
// Their fixture day is December 24, 2026 Central. PostgreSQL's current_date cannot be
// pinned, so each date keeps its distance from that day and is counted from today.
const centralDay = new Intl.DateTimeFormat("en-CA", {
	timeZone: "America/Chicago",
}).format(Date.now());
const day = (offset: number) =>
	new Date(Date.parse(centralDay) + offset * 86_400_000)
		.toISOString()
		.slice(0, 10);
const monthFrom = (month: string, offset: number) => {
	const first = new Date(`${month}-01`);
	first.setUTCMonth(first.getUTCMonth() + offset);
	return first.toISOString().slice(0, 7);
};
const thisMonth = centralDay.slice(0, 7);
const monthsAgo = (count: number) => monthFrom(thisMonth, -count);
/** The strip that ends in this month, oldest first. */
const stripTo = (month: string) =>
	Array.from({ length: stripLength }, (_, n) =>
		monthFrom(month, n + 1 - stripLength),
	);

const id = (n: number) =>
	`60000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [JOE, DELL, MARKET, FAR_MARKET, TERRITORY] = [
	id(1),
	id(2),
	id(3),
	id(4),
	id(5),
] as const;
const [F1, F2] = [id(11), id(12)] as const;
const [AVERY, BLAKE, CASEY] = [id(21), id(22), id(23)] as const;
const SOURCE = id(31);
const [LEAD, OTHER_LEAD] = [id(32), id(33)] as const;
const [C1, C2, C3, C4, C5] = [id(41), id(42), id(43), id(44), id(45)] as const;
const [D1, D2, D3, D4, D5] = [id(51), id(52), id(53), id(54), id(55)] as const;
const CALL = id(61);

const person = (party: string, name: string) =>
	`insert into party (id, kind, name, how_found) values ('${party}', 'person', '${name} Example', 'referral');`;
const asClient = (party: string) => `
	insert into party_role (party_id, role) values ('${party}', 'client');
	insert into client (party_id, owner_user_id) values ('${party}', '${JOE}');`;
const client = (party: string, name: string) =>
	person(party, name) + asClient(party);
const lead = (party: string, name: string) => `
	${person(party, name)}
	insert into party_role (party_id, role, stage, owner_user_id) values ('${party}', 'lead', 'new', '${JOE}');`;
const vendor = (party: string, name: string) => `
	${person(party, name)}
	insert into party_role (party_id, role, owner_user_id) values ('${party}', 'vendor', '${JOE}');`;
// A lender a partner has verified in the fixture market.
const lender = (party: string, name: string, firm: string) => `
	${vendor(party, name)}
	insert into party_role (party_id, role) values ('${party}', 'lender');
	insert into party_company (person_id, company_id) values ('${party}', '${firm}');
	insert into party_territory (id, party_id, territory_id) values ('${party}', '${party}', '${TERRITORY}');
	insert into party_territory_review (party_territory_id, has_office, source, reviewed_by_user_id, reviewed_at)
		values ('${party}', true, 'Example partner review', '${JOE}', now());`;
const deal = (
	record: string,
	name: string,
	clientParty: string,
	{ opened = day(-30), market = MARKET } = {},
) => `
	insert into deal (id, name, kind, owner_user_id, market_id, created_at) values
		('${record}', 'Example ${name}', 'purchase', '${JOE}', '${market}', '${opened}');
	insert into deal_party (deal_id, party_id, role) values ('${record}', '${clientParty}', 'client');
	insert into deal_phase_change (deal_id, phase, happened_at) values ('${record}', 'research', '${opened}');`;
const lenderStep = (record: string) => `
	insert into deal_plan_date (deal_id, todo, target_on) values ('${record}', 'financing_prework', '${day(6)}');`;
const closed = (record: string) => `
	insert into deal_phase_change (deal_id, phase, happened_at) values ('${record}', 'closed', '${day(-5)}');`;
/** `at` is SQL. Joe recorded it. */
const call = (about: string, at: string, activity: string = randomUUID()) => `
	insert into activity (id, kind, happened_at, summary) values ('${activity}', 'call', ${at}, 'Example call');
	insert into activity_about (activity_id, party_id) values ('${activity}', '${about}');`;
const noon = (on: string) => `'${on}T18:00:00Z'`;

const FIXTURE = `
	set engine.user_id = '${JOE}';
	insert into party (id, kind, name) values
		('${JOE}', 'person', 'Joe Example'), ('${DELL}', 'person', 'Dell Example'),
		('${F1}', 'company', 'F1 Example'), ('${F2}', 'company', 'F2 Example');
	insert into app_user (id, slug, is_account_partner) values ('${JOE}', 'joe', true), ('${DELL}', 'dell', true);
	insert into how_found (slug, label) values ('referral', 'Referral');
	insert into role (slug, label) values ('client', 'Client'), ('lead', 'Lead'), ('vendor', 'Vendor');
	insert into role (slug, label, category_of) select service, initcap(service), 'vendor'
		from unnest(array['lender', 'attorney', 'contractor', 'title', 'inspector']) service;
	insert into stage (role, slug, label) values ('lead', 'new', 'New');
	insert into phase (slug, label) select phase, initcap(phase)
		from unnest(array['research', 'site_selection', 'negotiation', 'legal', 'closing', 'closed']) phase;
	insert into deal_kind (slug, label) values ('purchase', 'Purchase'), ('lease', 'Lease'), ('other', 'Other');
	insert into market (id, name) values ('${MARKET}', 'Example Market'), ('${FAR_MARKET}', 'Example Far Market');
	insert into market_county (market_id, county_fips) values ('${MARKET}', '01001'), ('${FAR_MARKET}', '13001');
	insert into territory (id, name) values ('${TERRITORY}', 'Example Territory');
	insert into territory_piece (territory_id, market_id) values ('${TERRITORY}', '${MARKET}');

	select seed_knowledge_workflows();
	select decide_knowledge_revision(id, 1, 'draft', 'proposed', null, null) from workflow;
	select decide_knowledge_revision(id, 1, 'proposed', 'approved', '2000-01-01', '2000-01-01') from workflow;

	${vendor(SOURCE, "Source")}
	${client(C1, "Client One")} ${client(C2, "Client Two")}`;
const D1_FIXTURE = deal(D1, "Deal One", C1);
/** Every lender a partner can offer in the fixture market works at F1. */
const F1_LENDERS = `
	${lender(AVERY, "Avery", F1)} ${lender(BLAKE, "Blake", F1)}
	insert into party_company (person_id, company_id, started_on, ended_on)
		values ('${BLAKE}', '${F2}', '${day(-700)}', '${day(0)}');`;

type User = "joe" | "dell";
const refDecisions = decisionOf(refBody);
const recordDecisions = decisionOf(recordBody);
const teamDecisions = decisionOf(teamBody);

async function world(t: TestContext, extra = "") {
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	const seed = (statements: string) => door.db.query(statements);
	await seed(FIXTURE + extra);

	const get = async (path: string, user: User = "joe"): Promise<unknown> => {
		const response = await door.request({ user }, path, { method: "GET" });
		const text = await response.text();
		assert.equal(response.status, 200, `${path}: ${text}`);
		return JSON.parse(text);
	};
	const rows = async (table: string, where = "true") =>
		(
			await door.db.query<{ row: Record<string, unknown> }>(
				`select to_jsonb(t) as row from ${table} t where ${where}`,
			)
		).rows.map(({ row }) => row);
	const count = async (table: string, where?: string) =>
		(await rows(table, where)).length;

	const decide = async (
		source: string = SOURCE,
		context: PartySubject["context"] = "vendor",
		user: User = "joe",
	) => {
		const decision = refDecisions.parse(
			await get(
				`relationships/decision?view=ref&node=party:${source}&context=${context}`,
				user,
			),
		);
		assert.deepEqual(decision.subject, { kind: "party", id: source, context });
		assert.equal(decision.body.source.id, source);
		return decision;
	};
	/** Every source in the ledger, from every page. */
	const ledger = async (filters: Record<string, string> = {}) => {
		const found: SourceRow[] = [];
		let cursor: string | null = null;
		let total: number;
		do {
			const query = new URLSearchParams({
				view: "ref",
				mode: "sources",
				...filters,
				...(cursor && { cursor }),
			});
			const page = refBook.parse(await get(`relationships/book?${query}`));
			found.push(...page.groups.flatMap(({ rows }) => rows));
			({ total, next_cursor: cursor } = page);
		} while (cursor);
		assert.equal(found.length, total, "the total covers every page");
		return found;
	};
	const listed = async (source: string) => {
		const [row, ...more] = (await ledger()).filter(
			({ party }) => party.id === source,
		);
		assert.ok(row && !more.length, "the source is listed once");
		return row;
	};
	/** One source's counts, which its row and its account must agree on. */
	const counts = async (source: string) => {
		const { body } = await decide(source);
		assert.deepEqual((await listed(source)).counts, body.source.counts);
		return body.source.counts;
	};
	const coverage = async (
		excluded: { people?: readonly string[]; firms?: readonly string[] } = {},
	) => {
		const query = new URLSearchParams({ view: "team", mode: "coverage" });
		for (const person of excluded.people ?? [])
			query.append("exclude_people", person);
		for (const firm of excluded.firms ?? [])
			query.append("exclude_firms", firm);
		return coverageBook.parse(await get(`relationships/book?${query}`));
	};
	const review = async (cursor: string | null = null, user: User = "joe") => {
		const query = new URLSearchParams({
			mode: "origins",
			...(cursor && { cursor }),
		});
		return originReviewPage.parse(
			await get(`relationships/review?${query}`, user),
		);
	};
	const readEvidence = async (record: string, user: User = "joe") =>
		evidence.parse(await get(`relationships/evidence/${record}`, user));

	const send = (command: string, body: object, user: User = "joe") =>
		door.save({ user }, `relationships/${command}`, {
			idempotency_key: randomUUID(),
			...body,
		});
	const saved = async (...given: Parameters<typeof send>) => {
		const [status, answer] = await send(...given);
		assert.equal(status, 200, `${given[0]}: ${JSON.stringify(answer)}`);
		return commandReceipt.parse(answer);
	};
	const answerOrigin = async (
		deal_id: string,
		answer: { kind: OriginKind; source_party_id?: string },
	) => {
		const { body } = recordDecisions.parse(
			await get(
				`relationships/decision?view=team&node=deal:${deal_id}&context=deal&form=record`,
			),
		);
		assert.ok(body.context === "deal");
		await saved("deal-origin", {
			deal_id,
			version: body.origin.version,
			...answer,
		});
	};
	const referred = (deal_id: string, source_party_id: string = SOURCE) =>
		answerOrigin(deal_id, { kind: "referred", source_party_id });
	/** What `outcome` sends for the source, from the account the page showed. */
	const outcomeBody = async (answer: OutcomeAnswer, happened_on = day(0)) => ({
		party_id: SOURCE,
		happened_on,
		...answer,
		version: (await decide()).body.outcome_version,
	});
	const offSystem = async (off_system: boolean) => {
		const { off_system_version: version } = (await decide()).body;
		assert.ok(version, "a vendor can be marked off the system");
		return { party_id: SOURCE, off_system, version };
	};

	/** The client wants names, hears each batch and chooses. */
	const staffed = async (
		deal_id: string,
		batches: readonly (readonly string[])[],
		provider_party_id: string,
	) => {
		const seat = { deal_id, service: "lender" } as const;
		const { version } = teamDecisions.parse(
			await get(
				`relationships/decision?view=team&node=deal:${deal_id}&context=deal&service=lender`,
			),
		);
		const answer: SeatAnswerCommand["answer"] = "wants_names";
		let current = await saved("seat-answer", { ...seat, answer, version });
		for (const provider_party_ids of batches)
			current = await saved("seat-offer", {
				...seat,
				provider_party_ids,
				version: current.version,
			});
		await saved("seat-choice", {
			...seat,
			provider_party_id,
			version: current.version,
		});
	};

	return {
		...door,
		answerOrigin,
		count,
		counts,
		coverage,
		decide,
		ledger,
		listed,
		offSystem,
		outcomeBody,
		readEvidence,
		referred,
		review,
		rows,
		saved,
		seed,
		send,
		staffed,
	};
}

/** The months that hold a mark, with their marks. */
const marksOf = ({ strip }: RefBody) =>
	Object.fromEntries(
		strip.flatMap(({ month, marks }) =>
			marks.length ? [[month, marks.toSorted()]] : [],
		),
	);
const summaryOf = ({ strip }: RefBody, month: string) =>
	strip.find((shown) => shown.month === month)?.summary ?? "";
const thanks = (
	deal_id: string,
	milestone: "opened" | "closed" = "opened",
): OutcomeAnswer => ({ kind: "thanked", deal_id, milestone });
/** Each thank-you the brief still asks for. */
const thanksDue = ({ brief }: RefBody) =>
	brief.lines
		.filter(({ kind }) => kind === "thank")
		.flatMap(({ chips }) => chips.map(({ outcome }) => outcome));

test("3.1 the strip is this Central month and the 23 before it, oldest first", async (t) => {
	const drawn = stripTo("2026-12");
	assert.deepEqual([drawn[0], drawn.at(-1)], ["2025-01", "2026-12"]);

	const { decide } = await world(t);
	const { body } = await decide();
	assert.equal(body.strip.length, 24);
	assert.deepEqual(
		body.strip.map(({ month }) => month),
		stripTo(thisMonth),
	);
	for (const { month, marks, summary } of body.strip) {
		assert.deepEqual(marks, [], month);
		assert.match(summary, /\S/, `${month} in words`);
	}
	assert.deepEqual((await decide(SOURCE, "vendor", "dell")).body, body);
});

test("3.2 two events in a month share a mark, and a backfilled one is marked when it happened", async (t) => {
	const { decide, outcomeBody, referred, saved } = await world(
		t,
		deal(D1, "Deal One", C1, { opened: `${monthsAgo(10)}-15` }) +
			call(SOURCE, noon(`${monthsAgo(2)}-10`)) +
			call(SOURCE, noon(`${monthsAgo(2)}-20`)) +
			// Half past eleven at night on a month's last Central day is the next month in UTC.
			call(
				SOURCE,
				`('${monthsAgo(4)}-01'::timestamp - interval '30 minutes') at time zone 'America/Chicago'`,
			),
	);
	await referred(D1);
	await saved("outcome", await outcomeBody(thanks(D1), `${monthsAgo(9)}-15`));

	const { body } = await decide();
	assert.deepEqual(marksOf(body), {
		[monthsAgo(10)]: ["referral"],
		[monthsAgo(9)]: ["outcome"],
		[monthsAgo(5)]: ["contact"],
		[monthsAgo(2)]: ["contact"],
	});
	assert.match(summaryOf(body, monthsAgo(2)), /\b(2|two)\b/i);
});

test("3.3 a name offered twice on one seat and then chosen counts once in each", async (t) => {
	const { count, counts, decide, staffed } = await world(
		t,
		F1_LENDERS +
			lender(CASEY, "Casey", F2) +
			D1_FIXTURE +
			lenderStep(D1) +
			deal(D2, "Deal Two", C2) +
			lenderStep(D2),
	);
	await staffed(D1, [[AVERY, BLAKE], [AVERY]], AVERY);
	// This client chose a name nobody offered them.
	await staffed(D2, [[BLAKE]], CASEY);
	assert.equal(await count("deal_service_offer", `deal_id = '${D1}'`), 2);

	const none = { referred: 0, to_confirm: 0 };
	assert.deepEqual(await counts(AVERY), { offered: 1, chosen: 1, ...none });
	assert.deepEqual(await counts(BLAKE), { offered: 2, chosen: 0, ...none });
	assert.deepEqual((await decide(CASEY)).body.source.counts, {
		offered: 0,
		chosen: 0,
		...none,
	});
	assert.deepEqual(
		marksOf((await decide(AVERY)).body),
		{ [thisMonth]: ["offer"] },
		"offers and a choice share one mark",
	);
});

test("§4.4 a source's referred and to-confirm deals are counted apart, over every deal", async (t) => {
	const { answerOrigin, counts, ledger, referred } = await world(
		t,
		`${D1_FIXTURE} ${deal(D2, "Deal Two", C2, { opened: day(-900) })}
		${client(C3, "Client Three")} ${deal(D3, "Deal Three", C3)}
		${client(C4, "Client Four")} ${deal(D4, "Deal Four", C4)}
		update party set referred_by_party_id = '${SOURCE}' where id in ('${C3}', '${C4}');`,
	);
	await referred(D1);
	await referred(D2);
	await answerOrigin(D4, { kind: "direct" });
	assert.deepEqual(await counts(SOURCE), {
		offered: 0,
		chosen: 0,
		referred: 2,
		to_confirm: 1,
	});
	const asked = await ledger({ q: "Source Example", kind: "vendor" });
	assert.deepEqual(
		asked.map(({ party }) => party.id),
		[SOURCE],
	);
	assert.deepEqual(await ledger({ q: "Source Example", owner: "dell" }), []);
});

/** Every node in the order it is shown. */
const nodesOf = (node: LineageNode): LineageNode[] => [
	node,
	...node.children.flatMap(nodesOf),
];

test("3.4 a referral chain that returns to its source stops there and credits each deal once", async (t) => {
	const { count, decide, listed, referred, seed } = await world(
		t,
		`${asClient(SOURCE)} ${D1_FIXTURE}
		${deal(D2, "Deal Two", C2)} ${deal(D3, "Deal Three", SOURCE)}`,
	);
	await referred(D1, SOURCE);
	await referred(D2, C1);
	await referred(D3, C2);

	const source = { id: SOURCE, name: "Source Example" };
	const x = { id: C1, name: "Client One Example" };
	const y = { id: C2, name: "Client Two Example" };
	const { lineage } = (await decide()).body;
	assert.deepEqual(lineage, {
		credited_deals: 3,
		root: {
			party: source,
			repeated: false,
			deals: [{ id: D1, name: "Example Deal One", client: x }],
			children: [
				{
					party: x,
					repeated: false,
					deals: [{ id: D2, name: "Example Deal Two", client: y }],
					children: [
						{
							party: y,
							repeated: false,
							deals: [{ id: D3, name: "Example Deal Three", client: source }],
							children: [
								{ party: source, repeated: true, deals: [], children: [] },
							],
						},
					],
				},
			],
		},
	});

	// The source also sent the last client straight to us, so two branches reach them.
	await seed(deal(D4, "Deal Four", C2));
	await referred(D4, SOURCE);
	const twice = (await decide()).body.lineage;
	const nodes = nodesOf(twice.root);
	const first = nodes.filter(({ repeated }) => !repeated);
	assert.deepEqual(first.map(({ party }) => party.id).sort(), [SOURCE, C1, C2]);
	assert.deepEqual(
		nodes.flatMap(({ deals }) => deals.map(({ id }) => id)).sort(),
		[D1, D2, D3, D4],
	);
	for (const node of nodes.filter(({ repeated }) => repeated))
		assert.deepEqual([node.deals, node.children], [[], []], node.party.name);
	assert.equal(twice.credited_deals, 4);

	// A client can be a source without becoming a vendor.
	assert.equal((await listed(SOURCE)).counts.referred, 2);
	assert.partialDeepStrictEqual(await listed(C1), {
		kind: "client",
		level: null,
		counts: { referred: 1 },
	});
	assert.equal((await decide(C1, "client")).body.off_system_version, null);
	assert.equal(
		await count("party_role", `party_id = '${C1}' and role = 'vendor'`),
		0,
	);
});

// The drawing fixes three lines and not what prompts a reply or a check-in, so the source has every
// kind of evidence for each: dated offers, introductions both ways, a promise and an old call.
test("3.5 five things to say become three lines, one of each kind", async (t) => {
	const step = id(71);
	const { decide, referred } = await world(
		t,
		`${deal(D1, "Deal One", C1, { opened: day(-60) })} ${closed(D1)}
		${deal(D2, "Deal Two", C2, { opened: day(-20) })}
		${client(C3, "Client Three")} ${deal(D3, "Deal Three", C3)}
		update party set referred_by_party_id = '${SOURCE}' where id = '${C3}';
		${lead(LEAD, "Lead One")} ${lead(OTHER_LEAD, "Lead Two")}
		${call(SOURCE, noon(day(-200)))}
		update party_role set seeking = 'Example dental clients' where party_id = '${SOURCE}' and role = 'vendor';
		insert into party_link (kind, party_id, other_party_id, started_on, recipient_user_id) values
			('can_introduce', '${SOURCE}', '${LEAD}', '${day(-10)}', '${JOE}'),
			('can_introduce', '${SOURCE}', '${OTHER_LEAD}', '${day(-12)}', '${JOE}');
		insert into introduction (vendor_id, made_by, introduced_by_user_id, introduced_party_id, introduced_on) values
			('${SOURCE}', 'vendor', null, '${OTHER_LEAD}', '${day(-8)}'),
			('${SOURCE}', 'team', '${JOE}', '${LEAD}', '${day(-9)}');
		insert into next_step (id, what, owner_party_id, party_id, purpose, resolution, done_at) values
			('${step}', 'Ask the example source', '${JOE}', '${SOURCE}', 'follow_up', 'done', now());
		insert into connector_ask (connector_party_id, target_party_id, requested_by_user_id, assigned_to_user_id,
				basis, next_step_id, response, answered_at)
			values ('${SOURCE}', '${LEAD}', '${JOE}', '${JOE}', 'offer', '${step}', 'will_introduce', now());`,
	);
	await referred(D1);
	await referred(D2);

	const { brief } = (await decide()).body;
	const lines = new Map(brief.lines.map((line) => [line.kind, line]));
	assert.equal(brief.lines.length, 3);
	assert.deepEqual([...lines.keys()].sort(), ["check_in", "reply", "thank"]);
	for (const { kind, text } of brief.lines) assert.match(text, /\S/, kind);

	const thank = lines.get("thank");
	assert.ok(thank?.chips.length, "a thank-you can be recorded");
	for (const { outcome } of thank.chips)
		assert.ok(
			outcome.kind === "thanked" && [D1, D2].includes(outcome.deal_id),
			"only a deal this source originated",
		);
	const replies = (lines.get("reply")?.chips ?? []).flatMap(({ outcome }) =>
		outcome.kind === "thanked" ? [] : [outcome],
	);
	assert.deepEqual(replies.map(({ kind }) => kind).sort(), [
		"interested",
		"not_now",
	]);
	const about = new Set(replies.map(({ about_party_id }) => about_party_id));
	assert.equal(about.size, 1, "both answers are about the same party");
	assert.ok(!about.has(SOURCE));
	assert.equal(brief.off_system, false);
	assert.deepEqual(
		(await decide(SOURCE, "vendor", "dell")).body.brief,
		brief,
		"both partners read the same brief",
	);
});

test("3.6 thanking twice for one deal's opening saves one row, and the line disappears", async (t) => {
	const { count, decide, outcomeBody, referred, rows, saved, seed, send } =
		await world(t, D1_FIXTURE);
	await referred(D1);
	assert.deepEqual(thanksDue((await decide()).body), [thanks(D1)]);

	const body = await outcomeBody(thanks(D1));
	const receipt = await saved("outcome", body);
	const thanked = (await decide()).body;
	assert.equal(thanked.outcome_version, receipt.version);
	assert.notEqual(thanked.outcome_version, body.version);
	assert.deepEqual(thanksDue(thanked), []);
	assert.equal(thanked.outcomes.length, 1);
	assert.partialDeepStrictEqual(thanked.outcomes[0], {
		kind: "thanked",
		deal: { id: D1 },
		milestone: "opened",
		happened_on: day(0),
		partner: "joe",
	});

	const [stale, refused] = await send("outcome", body, "dell");
	assert.equal(stale, 409, JSON.stringify(refused));
	assert.partialDeepStrictEqual(refused, {
		error: "version_conflict",
		current_version: receipt.version,
	});
	const [again, answer] = await send(
		"outcome",
		await outcomeBody(thanks(D1)),
		"dell",
	);
	assert.ok([200, 409].includes(again), `${again}: ${JSON.stringify(answer)}`);
	const [row, ...more] = await rows("referral_outcome");
	assert.deepEqual(more, []);
	assert.partialDeepStrictEqual(row, {
		party_id: SOURCE,
		kind: "thanked",
		deal_id: D1,
		milestone: "opened",
		about_party_id: null,
	});
	assert.deepEqual(thanksDue((await decide()).body), []);

	// Closing the deal is a second thing to thank them for, once, even when both partners do.
	await seed(closed(D1));
	const closing = thanks(D1, "closed");
	assert.deepEqual(thanksDue((await decide()).body), [closing]);
	const both = await outcomeBody(closing);
	const answers = await Promise.all([
		send("outcome", both, "joe"),
		send("outcome", both, "dell"),
	]);
	const statuses = answers.map(([status]) => status).sort();
	assert.equal(statuses[0], 200, JSON.stringify(answers));
	assert.ok([200, 409].includes(statuses[1] ?? 0), JSON.stringify(answers));
	assert.equal(await count("referral_outcome", "milestone = 'closed'"), 1);
	assert.equal(await count("referral_outcome"), 2);
	assert.deepEqual(thanksDue((await decide()).body), []);
});

const CONTACT_WORDING = /\blast\b[^.]*\bcontact|\bno (shared )?contact\b/i;

test("3.7 a vendor off the system says so instead of a last contact, and nothing reaches Home", async (t) => {
	const { count, decide, listed, offSystem, rows, saved } = await world(
		t,
		call(SOURCE, noon(day(-60))),
	);
	const before = await listed(SOURCE);
	assert.partialDeepStrictEqual(before, {
		off_system: false,
		last_contact_on: day(-60),
	});
	assert.doesNotMatch(before.sentence, /off the system/i);
	const words = async () => {
		const { headline, reason, limit, facts, body } = await decide();
		return [
			headline,
			reason,
			limit,
			...[...facts, ...body.brief.lines].map(({ text }) => text),
		].join(". ");
	};
	assert.doesNotMatch(await words(), /off the system/i);

	const receipt = await saved("off-system", await offSystem(true));
	const after = await listed(SOURCE);
	assert.equal(after.off_system, true);
	assert.match(after.sentence, /In touch in person/);
	assert.doesNotMatch(after.sentence, CONTACT_WORDING);
	const { body } = await decide();
	assert.equal(body.off_system_version, receipt.version);
	assert.equal(body.source.off_system, true);
	assert.equal(body.brief.off_system, true);
	assert.match(await words(), /In touch in person/);
	assert.doesNotMatch(await words(), CONTACT_WORDING);
	assert.equal(await count("next_step"), 0);
	assert.deepEqual(
		(await rows("party_role", "off_system")).map(({ party_id, role }) => [
			party_id,
			role,
		]),
		[[SOURCE, "vendor"]],
	);

	await saved("off-system", await offSystem(false), "dell");
	assert.deepEqual(await listed(SOURCE), before);
	assert.equal((await decide()).body.brief.off_system, false);
	assert.equal(await count("next_step"), 0);
});

test("3.8 leaving out a firm counts the seats it alone could fill apart from one already empty", async (t) => {
	const { count, coverage, seed } = await world(
		t,
		`${F1_LENDERS}
		${client(C3, "Client Three")} ${client(C4, "Client Four")} ${client(C5, "Client Five")}
		${D1_FIXTURE} ${deal(D2, "Deal Two", C2)} ${deal(D3, "Deal Three", C3)}
		${deal(D4, "Deal Four", C4, { market: FAR_MARKET })} ${deal(D5, "Deal Five", C5)}
		${[D1, D2, D3, D4, D5].map(lenderStep).join("")}
		insert into deal_service_answer (deal_id, service, client_party_id, answer, answered_on) values
			('${D2}', 'lender', '${C2}', 'wants_names', '${day(-1)}'),
			('${D5}', 'lender', '${C5}', 'declined', '${day(-1)}');`,
	);
	const statuses = ({ impact }: Awaited<ReturnType<typeof coverage>>) =>
		impact.deals.map(({ deal, status }) => [deal.id, status]);
	const empty = [D4, "already_empty"];
	const changes = await count("change");

	const whole = await coverage();
	assert.partialDeepStrictEqual(whole.impact, { lost: 0, already_empty: 1 });
	assert.deepEqual(statuses(whole), [empty]);
	assert.deepEqual(whole.firms, [
		{
			firm: { id: F1, name: "F1 Example" },
			seats_dependent: 3,
			seats_lost_if_excluded: 3,
			deals_dependent: 3,
			deals_lost_if_excluded: 3,
		},
	]);
	assert.equal(whole.total, 1);

	const without = await coverage({ firms: [F1] });
	assert.partialDeepStrictEqual(without.impact, { lost: 3, already_empty: 1 });
	const lost = without.impact.deals.filter(({ status }) => status === "lost");
	assert.deepEqual(lost.map(({ deal }) => deal.id).sort(), [D1, D2, D3]);
	assert.deepEqual(statuses(without).at(-1), empty, "lost seats come first");
	assert.equal(without.impact.deals.length, 4);
	assert.partialDeepStrictEqual(
		lost.find(({ deal }) => deal.id === D1),
		{
			deal: { id: D1, name: "Example Deal One" },
			service: "lender",
			client: { id: C1 },
			market: { id: MARKET },
			due_on: day(6),
		},
	);

	const oneLeft = await coverage({ people: [AVERY] });
	assert.equal(oneLeft.impact.lost, 0);
	const nobody = await coverage({ people: [AVERY, BLAKE] });
	assert.equal(nobody.impact.lost, 3);
	assert.deepEqual(await coverage(), whole);
	assert.equal(await count("change"), changes, "nothing is saved");
	assert.equal(await count("save_receipt"), 0);

	await seed(lender(CASEY, "Casey", F2));
	const covered = await coverage({ firms: [F1] });
	assert.partialDeepStrictEqual(covered.impact, { lost: 0, already_empty: 1 });
	const firms = (await coverage()).firms.map((row) => [
		row.firm.id,
		row.seats_dependent,
		row.seats_lost_if_excluded,
	]);
	assert.deepEqual(firms.sort(), [
		[F1, 3, 0],
		[F2, 3, 0],
	]);
});

test("3.9 a skipped deal returns when the review starts again, and unknown answers without resolving", async (t) => {
	const { count, review, saved } = await world(
		t,
		`${client(C3, "Client Three")}
		${D1_FIXTURE} ${deal(D2, "Deal Two", C2)} ${deal(D3, "Deal Three", C3)}`,
	);
	const itemOf = ({ item }: OriginReviewPage) => {
		assert.ok(item, "a deal to review");
		assert.equal(item.origin.kind, "unanswered");
		assert.deepEqual(item.origin.deal, item.deal);
		return item;
	};
	/** Every deal a review shows when each one is skipped. */
	const skipped = async () => {
		const seen: string[] = [];
		let cursor: string | null = null;
		do {
			const page: OriginReviewPage = await review(cursor);
			if (page.item) seen.push(page.item.deal.id);
			cursor = page.next_cursor;
		} while (cursor);
		return seen;
	};

	const start = await review();
	const none = { total: 3, answered: 0, resolved: 0, remaining: 3 };
	assert.partialDeepStrictEqual(start, none);
	const first = itemOf(start);
	assert.ok(start.next_cursor, "the first deal can be skipped");
	const next = await review(start.next_cursor);
	assert.partialDeepStrictEqual(next, none);
	const second = itemOf(next);
	assert.notEqual(second.deal.id, first.deal.id);
	assert.deepEqual((await skipped()).toSorted(), [D1, D2, D3]);
	assert.deepEqual(await review(), start, "the skipped deal returns");
	assert.deepEqual(await review(null, "dell"), start);
	assert.equal(await count("deal_origin"), 0);
	assert.equal(await count("save_receipt"), 0);

	await saved("deal-origin", {
		deal_id: second.deal.id,
		kind: "unknown" satisfies OriginKind,
		version: second.origin.version,
	});
	const after = await review();
	assert.partialDeepStrictEqual(after, {
		total: 3,
		answered: 1,
		resolved: 0,
		remaining: 2,
	});
	assert.deepEqual(itemOf(after), first);
	const left = await skipped();
	assert.equal(left.length, 2);
	assert.ok(!left.includes(second.deal.id), "an answered deal is not asked");
});

test("a later reply about one party replaces the earlier one and creates nothing else", async (t) => {
	const { count, decide, outcomeBody, rows, saved } = await world(
		t,
		`${lead(LEAD, "Lead One")}
		insert into party_link (kind, party_id, other_party_id, started_on, recipient_user_id)
			values ('can_introduce', '${SOURCE}', '${LEAD}', '${day(-10)}', '${JOE}');`,
	);
	const roles = await rows("party_role");
	const reply = (kind: "interested" | "not_now") =>
		outcomeBody({ kind, about_party_id: LEAD });
	await saved("outcome", await reply("interested"), "joe");
	await saved("outcome", await reply("not_now"), "dell");

	const { outcomes } = (await decide()).body;
	assert.equal(outcomes.length, 1);
	assert.partialDeepStrictEqual(outcomes[0], {
		kind: "not_now",
		about: { id: LEAD },
	});
	assert.equal(await count("referral_outcome"), 1);
	for (const table of ["introduction", "deal_origin", "next_step"])
		assert.equal(await count(table), 0, table);
	assert.deepEqual(await rows("party_role"), roles);
});

test("a recorded outcome shows its evidence to both partners", async (t) => {
	const { decide, outcomeBody, readEvidence, referred, request, saved } =
		await world(t, D1_FIXTURE);
	await referred(D1);
	await saved("outcome", await outcomeBody(thanks(D1), day(-3)));
	const [outcome] = (await decide()).body.outcomes;
	assert.ok(outcome);
	const record = `outcome:${outcome.id}`;
	const found = await readEvidence(record);
	assert.partialDeepStrictEqual(found, {
		id: record,
		on: day(-3),
		precision: "day",
		trust: "recorded",
		partner: "joe",
	});
	assert.match(found.sentence, /Source Example|Example Deal One/);
	assert.deepEqual(await readEvidence(record, "dell"), found);

	const missing = await request(
		{ user: "joe" },
		`relationships/evidence/outcome:${randomUUID()}`,
		{ method: "GET" },
	);
	assert.equal(missing.status, 404);
	assert.partialDeepStrictEqual(await missing.json(), { error: "not_found" });
});

test("each save sent twice answers the same and lands once", async (t) => {
	const { count, offSystem, outcomeBody, referred, saved } = await world(
		t,
		D1_FIXTURE,
	);
	await referred(D1);
	const twice = async (command: string, body: object) => {
		const keyed = { ...body, idempotency_key: randomUUID() };
		const first = await saved(command, keyed);
		assert.equal(first.replayed, undefined, command);
		const changes = await count("change");
		assert.deepEqual(await saved(command, keyed), { ...first, replayed: true });
		assert.equal(await count("change"), changes, command);
	};
	await twice("outcome", await outcomeBody(thanks(D1)));
	assert.equal(await count("referral_outcome"), 1);
	await twice("off-system", await offSystem(true));
	assert.equal(await count("party_role", "off_system"), 1);
});

const appOrigin = "https://app.example.test";

test("a read-only session records no outcome and marks nobody off the system", async (t) => {
	const { count, db, readerUrl, writerUrl } = await world(
		t,
		D1_FIXTURE + call(SOURCE, noon(day(-60)), CALL),
	);
	await db.query(await readSchema("partner-auth.sql"));
	const [token, csrf, secret] = [randomUUID(), randomUUID(), randomUUID()];
	await db.query(`insert into doctorcre_auth."user"
			(id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
		values ('joe', '${JOE}', 'Joe Example', 'joe@example.test', true, now(), now());
		insert into doctorcre_auth.account
			(id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
		values ('joe', 'joe', 'google', 'joe', now(), now());
		insert into doctorcre_auth.session
			(id, "userId", token, origin, "csrfToken", "googleAuthenticatedAt", "createdAt", "expiresAt", "updatedAt", read_only)
		values ('${token}', 'joe', '${token}', '${appOrigin}', '${csrf}', now(), now(), now() + interval '15 minutes', now(), true)`);
	const signature = createHmac("sha256", secret).update(token).digest("base64");
	const adminUrl = new URL(writerUrl);
	adminUrl.username = "postgres";
	const facts = {
		idempotency_key: randomUUID(),
		version: "a".repeat(64),
		party_id: SOURCE,
	};
	for (const [command, body] of [
		["outcome", { ...thanks(D1), happened_on: day(0) }],
		[
			"outcome",
			{ kind: "interested", about_party_id: C1, happened_on: day(0) },
		],
		["off-system", { off_system: true }],
	] as const) {
		const response = await partnerApp.request(
			`${appOrigin}/api/engine/relationships/${command}`,
			{
				method: "POST",
				headers: {
					cookie: `__Host-doctorcre_session=${encodeURIComponent(`${token}.${signature}`)}`,
					origin: appOrigin,
					"sec-fetch-site": "same-origin",
					"x-carr-csrf": csrf,
				},
				body: JSON.stringify({ ...facts, ...body }),
			},
			{
				PARTNER_APP_ORIGIN: appOrigin,
				PARTNER_AUTH_SECRET: secret,
				PARTNER_AUTH_DATABASE: { connectionString: adminUrl.href },
				DATABASE: { connectionString: readerUrl },
				DATABASE_WRITER: { connectionString: writerUrl },
			},
		);
		assert.equal(response.status, 403, command);
		assert.deepEqual(await response.json(), { error: "read_only_session" });
	}
	for (const table of ["referral_outcome", "save_receipt"])
		assert.equal(await count(table), 0, table);
	assert.equal(await count("party_role", "off_system"), 0);
});
