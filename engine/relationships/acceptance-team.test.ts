import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { z } from "zod";
import {
	commandReceipt,
	decisionOf,
	evidence,
	type Service,
} from "../../shared/relationships-core.ts";
import type { OriginKind } from "../../shared/relationships-origin.ts";
import { recordBody } from "../../shared/relationships-record.ts";
import {
	type SeatRow,
	teamBody,
	teamBook,
} from "../../shared/relationships-team.ts";
import { type PortalBindings, routePortal } from "../client-portal/router.ts";
import { cookieNames, randomToken } from "../client-portal/session.ts";
import { nextPartnerRead } from "../next-connection.ts";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { partnerApp } from "../worker.ts";
import { readOriginCounts } from "./origin.ts";

// The traces pre-registered in the Relationships drawing, §4.1 and §4.2, by number.
// Their fixture day is December 24, 2026 Central. PostgreSQL's current_date cannot be
// pinned, so each date keeps its distance from that day and is counted from today.
const centralDay = new Intl.DateTimeFormat("en-CA", {
	timeZone: "America/Chicago",
}).format(Date.now());
const day = (offset: number) =>
	new Date(Date.parse(centralDay) + offset * 86_400_000)
		.toISOString()
		.slice(0, 10);

const id = (n: number) =>
	`40000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [JOE, DELL, MARKET, TERRITORY] = [id(1), id(2), id(3), id(4)] as const;
const [F1, F2, F3] = [id(11), id(12), id(13)] as const;
const [AVERY, BLAKE, CASEY, DREW, EMERY, FINLEY, TRAN] = [
	id(21),
	id(22),
	id(23),
	id(24),
	id(25),
	id(26),
	id(27),
] as const;
const [SOURCE, LEAD] = [id(31), id(32)] as const;
const [C1, C2] = [id(41), id(42)] as const;
const [D1, D2] = [id(51), id(52)] as const;

const FOUR_TABLES = [
	"deal_origin",
	"deal_service_answer",
	"deal_service_offer",
	"deal_service_offer_name",
] as const;

const person = (party: string, name: string, howFound?: string) =>
	`insert into party (id, kind, name, how_found) values
		('${party}', 'person', '${name} Example', ${howFound ? `'${howFound}'` : "null"});`;
const client = (party: string, name: string) => `
	${person(party, name, "referral")}
	insert into party_role (party_id, role) values ('${party}', 'client');
	insert into client (party_id, owner_user_id) values ('${party}', '${JOE}');`;
const vendor = (party: string) =>
	`insert into party_role (party_id, role, owner_user_id) values ('${party}', 'vendor', '${JOE}');`;
// A lender a partner has verified in the fixture market.
const lender = (party: string) => `
	${vendor(party)}
	insert into party_role (party_id, role) values ('${party}', 'lender');
	insert into party_territory (id, party_id, territory_id) values ('${party}', '${party}', '${TERRITORY}');
	insert into party_territory_review (party_territory_id, has_office, source, reviewed_by_user_id, reviewed_at)
		values ('${party}', true, 'Example partner review', '${JOE}', now());`;
const deal = (
	record: string,
	name: string,
	clientParty: string,
	market: string | null = MARKET,
) => `
	insert into deal (id, name, kind, owner_user_id, market_id, created_at) values
		('${record}', 'Example ${name}', 'purchase', '${JOE}', ${market ? `'${market}'` : "null"}, '${day(-30)}');
	insert into deal_party (deal_id, party_id, role) values ('${record}', '${clientParty}', 'client');
	insert into deal_phase_change (deal_id, phase, happened_at) values ('${record}', 'research', '${day(-30)}');`;
const lenderSteps = (record: string) => `
	insert into deal_plan_date (deal_id, todo, target_on) values
		('${record}', 'financing_prework', '${day(6)}'), ('${record}', 'introduce_lenders', '${day(12)}');`;

const FIXTURE = `
	set engine.user_id = '${JOE}';
	insert into party (id, kind, name) values
		('${JOE}', 'person', 'Joe Example'), ('${DELL}', 'person', 'Dell Example'),
		('${F1}', 'company', 'F1 Example'), ('${F2}', 'company', 'F2 Example'), ('${F3}', 'company', 'F3 Example');
	insert into app_user (id, slug, is_account_partner) values ('${JOE}', 'joe', true), ('${DELL}', 'dell', true);
	insert into party_email (party_id, address, label) values
		('${JOE}', 'joe@example.test', 'work'), ('${DELL}', 'dell@example.test', 'work');
	insert into role (slug, label) values ('client', 'Client'), ('lead', 'Lead'), ('vendor', 'Vendor');
	insert into role (slug, label, category_of) select service, initcap(service), 'vendor'
		from unnest(array['lender', 'attorney', 'contractor', 'title', 'inspector']) service;
	insert into how_found (slug, label) values ('referral', 'Referral');
	insert into phase (slug, label) select phase, initcap(phase)
		from unnest(array['research', 'site_selection', 'negotiation', 'legal', 'closing', 'closed']) phase;
	insert into deal_kind (slug, label) values ('purchase', 'Purchase'), ('lease', 'Lease'), ('other', 'Other');
	insert into market (id, name) values ('${MARKET}', 'Example Market');
	insert into market_county (market_id, county_fips) values ('${MARKET}', '01001');
	insert into territory (id, name) values ('${TERRITORY}', 'Example Territory');
	insert into territory_piece (territory_id, market_id) values ('${TERRITORY}', '${MARKET}');

	select seed_knowledge_workflows();
	insert into todo (key, completion_mode) values ('introduce_lenders', 'evidence');
	insert into playbook_step (workflow_id, version, todo_key, phase, position, label, common)
		select id, 1, 'introduce_lenders', 'research', 99, 'Introduce lenders', true from workflow where deal_kind = 'purchase';
	select decide_knowledge_revision(id, 1, 'draft', 'proposed', null, null) from workflow;
	select decide_knowledge_revision(id, 1, 'proposed', 'approved', '2000-01-01', '2000-01-01') from workflow;

	${person(AVERY, "Avery")} ${person(BLAKE, "Blake")} ${person(CASEY, "Casey")}
	${person(DREW, "Drew")} ${person(EMERY, "Emery")} ${person(FINLEY, "Finley")}
	${[AVERY, BLAKE, CASEY, DREW, EMERY, FINLEY].map(lender).join("")}
	insert into party_company (person_id, company_id, started_on, ended_on) values
		('${AVERY}', '${F1}', null, null),
		('${BLAKE}', '${F1}', null, null), ('${BLAKE}', '${F2}', '${day(-700)}', '${day(0)}'),
		('${CASEY}', '${F2}', null, null),
		('${DREW}', '${F1}', '${day(8)}', null),
		('${EMERY}', '${F1}', null, null), ('${EMERY}', '${F2}', null, null),
		('${FINLEY}', '${F3}', null, null);
	insert into do_not_contact (party_id, reason) values ('${F3}', 'Example hold');
	${client(C1, "Client One")} ${client(C2, "Client Two")}`;
const D1_FIXTURE = deal(D1, "Deal One", C1) + lenderSteps(D1);
const SOURCE_FIXTURE = person(SOURCE, "Source") + vendor(SOURCE);

type User = "joe" | "dell";
type Named = { name: string };
const names = (rows: readonly Named[]) =>
	rows.map(({ name }) => name.replace(" Example", ""));
const teamDecision = decisionOf(teamBody);
const recordDecision = decisionOf(recordBody);
const vendorRecord = z.object({
	record: z.object({
		relationship: z.object({ deals_referred: z.number() }),
	}),
});
const network = z.object({
	referrals: z.array(z.object({ node_id: z.string(), deals: z.number() })),
	relationship_outcomes: z.object({ referrals: z.array(z.unknown()) }),
});

async function world(t: TestContext, extra = "") {
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	const seed = (statements: string) => door.db.query(statements);
	await seed(FIXTURE + extra);

	const get = async (path: string, user: User = "joe") => {
		const response = await door.request({ user }, path, { method: "GET" });
		const text = await response.text();
		assert.equal(response.status, 200, `${path}: ${text}`);
		return text;
	};
	const count = async (table: string, where = "true") => {
		const { rows } = await door.db.query<{ count: number }>(
			`select count(*)::int as count from ${table} where ${where}`,
		);
		return rows[0]?.count;
	};

	/** Every seat on one deal, from every page of the book. */
	const bookSeats = async (record: string) => {
		const seats: SeatRow[] = [];
		let cursor: string | null = null;
		do {
			const page = teamBook.parse(
				JSON.parse(
					await get(
						`relationships/book?view=team&mode=seats${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
					),
				),
			);
			seats.push(...page.groups.flatMap(({ rows }) => rows));
			cursor = page.next_cursor;
		} while (cursor);
		return seats.filter((seat) => seat.deal.id === record);
	};
	const seatDecision = async (
		record = D1,
		excluded: { people?: string; firms?: string } = {},
	) => {
		const query = new URLSearchParams({
			view: "team",
			node: `deal:${record}`,
			context: "deal",
			service: "lender" satisfies Service,
			...(excluded.people && { exclude_people: excluded.people }),
			...(excluded.firms && { exclude_firms: excluded.firms }),
		});
		return teamDecision.parse(
			JSON.parse(await get(`relationships/decision?${query}`)),
		);
	};
	const candidates = async (...given: Parameters<typeof seatDecision>) => {
		const { body } = await seatDecision(...given);
		assert.ok(body.candidates, "the seat compares candidates");
		return body.candidates;
	};
	const comparison = async (excluded: Parameters<typeof seatDecision>[1]) => {
		const found = await candidates(D1, excluded);
		return {
			counts: [found.people, found.known_firms, found.uncertain],
			shown: names(found.shown),
			rest: names(found.rest),
			check_first: names(found.check_first),
		};
	};
	const record = async <Context extends "client" | "vendor" | "lead" | "deal">(
		context: Context,
		party: string,
		user: User = "joe",
	) => {
		const view = { client: "team", vendor: "ref", lead: "intro", deal: "team" };
		const text = await get(
			`relationships/decision?view=${view[context]}&node=${context === "deal" ? "deal" : "party"}:${party}&context=${context}&form=record`,
			user,
		);
		const decision = recordDecision.parse(JSON.parse(text));
		const body = decision.body;
		assert.ok(isContext(body, context), `the ${context} record's own body`);
		return { ...decision, body, text };
	};
	const readEvidence = async (record: string, user: User = "joe") =>
		evidence.parse(
			JSON.parse(await get(`relationships/evidence/${record}`, user)),
		);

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
	const seat = { deal_id: D1, service: "lender" };
	const wantsNames = async () =>
		saved("seat-answer", {
			...seat,
			answer: "wants_names",
			version: (await seatDecision()).version,
		});
	const offer = async (provider_party_ids: string[], version: string) =>
		saved("seat-offer", { ...seat, provider_party_ids, version });
	const choose = async (provider_party_id: string, version: string) =>
		saved("seat-choice", { ...seat, provider_party_id, version });
	/** Trace 1.8: the client wants names, hears two and picks a third. */
	const chosenSeat = async () => {
		const asked = await wantsNames();
		const offered = await offer([AVERY, BLAKE], asked.version);
		await choose(CASEY, offered.version);
	};

	const sendOrigin = async (
		record_id: string,
		answer: {
			kind: OriginKind;
			source_party_id?: string;
			introduction_id?: string;
		},
	) => {
		const { body } = await record("deal", record_id);
		return send("deal-origin", {
			deal_id: record_id,
			version: body.origin.version,
			...answer,
		});
	};
	const answerOrigin = async (...given: Parameters<typeof sendOrigin>) => {
		const [status, answer] = await sendOrigin(...given);
		assert.equal(status, 200, JSON.stringify(answer));
	};
	/** One source's credit from the network, the vendor's own record and the database view. */
	const credit = async (source: string) => {
		const { referrals } = network.parse(
			JSON.parse(await get("relationships?contract=relationship-network.v1")),
		);
		const { record: vendorOf } = vendorRecord.parse(
			JSON.parse(await get(`vendors/${source}?contract=vendor-directory.v2`)),
		);
		const { rows } = await door.db.query<{ deals: number }>(
			"select deals_it_introduced::int as deals from vendor_track_record where party_id = $1",
			[source],
		);
		return [
			referrals.find(({ node_id }) => node_id === `party:${source}`)?.deals ??
				0,
			vendorOf.relationship.deals_referred,
			rows[0]?.deals,
		];
	};
	return {
		...door,
		answerOrigin,
		bookSeats,
		candidates,
		choose,
		chosenSeat,
		comparison,
		count,
		credit,
		get,
		offer,
		readEvidence,
		record,
		saved,
		seat,
		seatDecision,
		seed,
		send,
		sendOrigin,
		wantsNames,
	};
}

type RecordBody = z.infer<typeof recordBody>;
function isContext<Context extends RecordBody["context"]>(
	body: RecordBody,
	context: Context,
): body is Extract<RecordBody, { context: Context }> {
	return body.context === context;
}

test("1.1 two lender steps on one deal make one open seat, due at the earlier one", async (t) => {
	const { bookSeats, seatDecision } = await world(t, D1_FIXTURE);
	const expected = {
		service: "lender",
		state: "open",
		due_on: day(6),
		steps: 2,
		provider: null,
	};
	const seats = await bookSeats(D1);
	assert.equal(seats.length, 1);
	assert.partialDeepStrictEqual(seats[0], expected);
	const { body } = await seatDecision();
	assert.partialDeepStrictEqual(body.seat, expected);
	assert.equal(body.seats.length, 1);
});

test("1.2 a deal with no market keeps its seat and puts every candidate in Check first", async (t) => {
	const { bookSeats, candidates } = await world(
		t,
		deal(D2, "Deal Two", C2, null) + lenderSteps(D2),
	);
	const seats = await bookSeats(D2);
	assert.equal(seats.length, 1);
	assert.partialDeepStrictEqual(seats[0], {
		service: "lender",
		state: "open",
		market: null,
		steps: 2,
	});
	const found = await candidates(D2);
	assert.deepEqual(names(found.check_first), [
		"Avery",
		"Blake",
		"Casey",
		"Drew",
		"Emery",
	]);
	assert.ok(found.check_first.every(({ missing }) => missing.length > 0));
	assert.deepEqual([found.people, found.shown, found.rest], [0, [], []]);
});

const unfiltered = {
	counts: [5, 2, 2],
	shown: ["Avery", "Blake", "Casey"],
	rest: ["Drew", "Emery"],
	check_first: [],
};

test("1.3 lender candidates count people and firms, and a held firm's lender is absent", async (t) => {
	const { candidates, comparison } = await world(t, D1_FIXTURE);
	assert.deepEqual(await comparison({}), unfiltered);
	const { shown, rest } = await candidates();
	assert.deepEqual(
		[...shown, ...rest].map(({ firms }) => names(firms).sort()),
		[["F1"], ["F1"], ["F2"], [], ["F1", "F2"]],
	);
});

for (const [trace, excluded, expected] of [
	[
		"1.4 leaving out Avery brings Drew into the first three",
		{ people: AVERY },
		{
			counts: [4, 2, 2],
			shown: ["Blake", "Casey", "Drew"],
			rest: ["Emery"],
			check_first: [],
		},
	],
	[
		"1.5 leaving out firm F1 also removes Emery, who is at F2 too",
		{ firms: F1 },
		{ counts: [2, 1, 1], shown: ["Casey", "Drew"], rest: [], check_first: [] },
	],
	[
		"1.6 leaving out firm F2 keeps Blake, whose time there is over",
		{ firms: F2 },
		{
			counts: [3, 1, 1],
			shown: ["Avery", "Blake", "Drew"],
			rest: [],
			check_first: [],
		},
	],
] as const)
	test(trace, async (t) => {
		const { comparison, count } = await world(t, D1_FIXTURE);
		assert.deepEqual(await comparison(excluded), expected);
		assert.equal(await count("save_receipt"), 0);
	});

test("1.7 fifty referred deals and weekly calls do not move Drew up", async (t) => {
	const { comparison } = await world(
		t,
		`${D1_FIXTURE}
		insert into deal (id, name, owner_user_id, market_id)
			select md5('referred' || n)::uuid, 'Example Referred ' || n, '${JOE}', '${MARKET}' from generate_series(1, 50) n;
		insert into deal_party (deal_id, party_id, role)
			select md5('referred' || n)::uuid, '${C2}', 'client' from generate_series(1, 50) n;
		insert into deal_origin (deal_id, kind, client_party_id, source_party_id)
			select md5('referred' || n)::uuid, 'referred', '${C2}', '${DREW}' from generate_series(1, 50) n;
		insert into activity (id, kind, happened_at, summary)
			select md5('call' || n)::uuid, 'call', now() - n * interval '1 week', 'Example call' from generate_series(1, 52) n;
		insert into activity_about (activity_id, party_id)
			select md5('call' || n)::uuid, '${DREW}' from generate_series(1, 52) n;`,
	);
	assert.deepEqual(await comparison({}), unfiltered);
});

test("1.8 an answer, an offer and a choice of someone else each move the seat once", async (t) => {
	const { choose, count, offer, readEvidence, seatDecision, wantsNames } =
		await world(t, D1_FIXTURE);
	const state = async () => (await seatDecision()).body.seat?.state;

	const asked = await wantsNames();
	assert.equal(await state(), "wants_names");
	const offered = await offer([AVERY, BLAKE], asked.version);
	assert.equal(await state(), "names_offered");
	const chosen = await choose(CASEY, offered.version);

	const { body, version } = await seatDecision();
	assert.equal(version, chosen.version);
	assert.partialDeepStrictEqual(body.seat, {
		state: "chosen",
		provider: { id: CASEY },
	});
	assert.deepEqual(
		body.roster
			.filter(({ role }) => role === "lender")
			.map((member) => member.id),
		[CASEY],
	);
	assert.deepEqual(
		body.offers.map((batch) => names(batch.names)),
		[["Avery", "Blake"]],
	);
	assert.equal(await count("introduction"), 0);
	assert.equal(await count("deal_origin"), 0);

	const [batch] = body.offers;
	assert.ok(batch);
	for (const record of [`seat:${D1}:lender`, `offer:${batch.id}`])
		assert.equal((await readEvidence(record)).id, record);
});

test("1.9 the chosen provider leaving the roster returns the seat to names offered", async (t) => {
	const { chosenSeat, save, seatDecision } = await world(t, D1_FIXTURE);
	await chosenSeat();
	const [status, answer] = await save(
		{ user: "joe" },
		`deals/${D1}/parties/remove`,
		{ idempotency_key: randomUUID(), party_id: CASEY, role: "lender" },
	);
	assert.equal(status, 200, JSON.stringify(answer));
	assert.partialDeepStrictEqual((await seatDecision()).body.seat, {
		state: "names_offered",
		provider: null,
	});
});

test("1.10 a new client opens the seat again and keeps the old answer and offer", async (t) => {
	const { chosenSeat, count, seatDecision, seed } = await world(t, D1_FIXTURE);
	await chosenSeat();
	await seed(
		`update deal_party set party_id = '${C2}' where deal_id = '${D1}' and role = 'client';`,
	);
	assert.partialDeepStrictEqual((await seatDecision()).body.seat, {
		state: "open",
		client: { id: C2 },
		provider: null,
	});
	const former = `deal_id = '${D1}' and client_party_id = '${C1}'`;
	assert.equal(await count("deal_service_answer", former), 1);
	assert.equal(await count("deal_service_offer", former), 1);
	assert.equal(await count("deal_service_offer_name"), 2);
});

test("1.11 four names, an offer before any answer and a held firm's lender are refused", async (t) => {
	const { count, seat, seatDecision, send, wantsNames } = await world(
		t,
		D1_FIXTURE,
	);
	const { version } = await seatDecision();
	const refusal = async (provider_party_ids: string[], current = version) => {
		const [status, answer] = await send("seat-offer", {
			...seat,
			provider_party_ids,
			version: current,
		});
		return { status, ...answer };
	};
	assert.partialDeepStrictEqual(await refusal([AVERY, BLAKE, CASEY, DREW]), {
		status: 400,
		error: "invalid_field_value",
	});
	assert.partialDeepStrictEqual(await refusal([AVERY]), {
		status: 409,
		error: "version_conflict",
		current_version: version,
	});
	const asked = await wantsNames();
	assert.partialDeepStrictEqual(await refusal([FINLEY], asked.version), {
		status: 422,
		error: "provider_ineligible",
		party_id: FINLEY,
	});
	assert.equal(await count("deal_service_offer"), 0);
});

test("1.12 two partners choosing from one version save one choice", async (t) => {
	const { count, seat, seatDecision, send, wantsNames } = await world(
		t,
		D1_FIXTURE,
	);
	const { version } = await wantsNames();
	const answers = await Promise.all([
		send("seat-choice", { ...seat, provider_party_id: AVERY, version }, "joe"),
		send("seat-choice", { ...seat, provider_party_id: CASEY, version }, "dell"),
	]);
	const [won, lost] = answers.toSorted(([a], [b]) => a - b);
	assert.ok(won && lost);
	assert.deepEqual([won[0], lost[0]], [200, 409], JSON.stringify(answers));
	const receipt = commandReceipt.parse(won[1]);
	assert.partialDeepStrictEqual(lost[1], {
		error: "version_conflict",
		current_version: receipt.version,
	});
	assert.equal(await count("deal_party", "role = 'lender'"), 1);
	assert.equal(
		(await seatDecision()).body.seat?.provider?.id,
		answers[0]?.[0] === 200 ? AVERY : CASEY,
	);
});

test("1.13 the same save sent twice answers the same and lands once", async (t) => {
	const { count, saved, seat, wantsNames } = await world(t, D1_FIXTURE);
	const { version } = await wantsNames();
	const body = {
		...seat,
		idempotency_key: randomUUID(),
		provider_party_ids: [AVERY, BLAKE],
		version,
	};
	const first = await saved("seat-offer", body);
	assert.equal(first.replayed, undefined);
	assert.deepEqual(await saved("seat-offer", body), {
		...first,
		replayed: true,
	});
	assert.equal(await count("deal_service_offer"), 1);
	assert.equal(await count("deal_service_offer_name"), 2);
});

const appOrigin = "https://app.example.test";

test("1.14 a read-only session saves no answer, offer, choice or origin", async (t) => {
	const { count, db, readerUrl, seat, writerUrl } = await world(t, D1_FIXTURE);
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
	const facts = { idempotency_key: randomUUID(), version: "a".repeat(64) };
	for (const [command, body] of [
		["seat-answer", { ...seat, answer: "wants_names" }],
		["seat-offer", { ...seat, provider_party_ids: [AVERY] }],
		["seat-choice", { ...seat, provider_party_id: AVERY }],
		["deal-origin", { deal_id: D1, kind: "direct" }],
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
	for (const table of [...FOUR_TABLES, "save_receipt"])
		assert.equal(await count(table), 0, table);
});

const clients = [0, 1, 2, 3, 4, 5, 6].map((n) => id(60 + n));
const deals = [0, 1, 2, 3, 4, 5, 6].map((n) => id(70 + n));

/** Trace 1.15's seven deals, answered through the command. The third returns the first one's client. */
async function sevenDeals(t: TestContext) {
	const [first, second, , fourth, fifth, sixth, later] = clients;
	assert.ok(first && second && fourth && fifth && sixth && later);
	const clientOf = [first, second, first, fourth, fifth, sixth, C1];
	const made = await world(
		t,
		SOURCE_FIXTURE +
			clients.map((party, n) => client(party, `Client ${n + 3}`)).join("") +
			deals
				.map((record, n) => deal(record, `Deal ${n + 1}`, clientOf[n] ?? C1))
				.join("") +
			deals
				.map(
					(record, n) =>
						`update deal set created_at = '${day(n - 20)}' where id = '${record}';`,
				)
				.join(""),
	);
	const referred = { kind: "referred", source_party_id: SOURCE } as const;
	const answers = [
		referred,
		referred,
		{ kind: "returning" },
		{ kind: "direct" },
		{ kind: "unknown" },
		null,
		referred,
	] as const;
	for (const [n, answer] of answers.entries()) {
		const record = deals[n];
		if (answer && record) await made.answerOrigin(record, answer);
	}
	await made.seed(
		`update deal_party set party_id = '${later}' where deal_id = '${deals[6]}' and role = 'client';`,
	);
	return made;
}

test("1.15 seven deals count answered, resolved and credited origins apart", async (t) => {
	const { readEvidence, readerUrl, record } = await sevenDeals(t);
	assert.partialDeepStrictEqual(
		await nextPartnerRead(readerUrl, "joe", (tx) =>
			readOriginCounts(tx, SOURCE),
		),
		{ total: 7, answered: 5, resolved: 4, credited: 2 },
	);
	assert.equal((await record("vendor", SOURCE)).body.credit.credited, 2);
	const [referred, , , , , , former] = deals;
	assert.ok(referred && former);
	assert.equal(
		(await record("deal", former)).body.origin.kind,
		"unanswered" satisfies OriginKind,
	);
	assert.equal(
		(await readEvidence(`origin:${referred}`)).id,
		`origin:${referred}`,
	);
});

test("1.16 the network, the vendor's record and the view credit the same two deals", async (t) => {
	const { credit } = await sevenDeals(t);
	assert.deepEqual(await credit(SOURCE), [2, 2, 2]);
});

test("1.17 a client's recorded referrer earns no credit and has three deals to confirm", async (t) => {
	const { credit, record } = await world(
		t,
		SOURCE_FIXTURE +
			deals
				.slice(0, 3)
				.map((record, n) => deal(record, `Deal ${n + 1}`, C1))
				.join("") +
			`update party set referred_by_party_id = '${SOURCE}' where id = '${C1}';`,
	);
	assert.deepEqual((await record("vendor", SOURCE)).body.credit, {
		credited: 0,
		to_confirm: 3,
	});
	assert.deepEqual(await credit(SOURCE), [0, 0, 0]);
});

test("1.18 a first deal cannot return, a client cannot refer themselves, and a citation must match", async (t) => {
	const [confirmed, otherDeal, unconfirmed, message] = [
		id(81),
		id(82),
		id(83),
		id(84),
	];
	const { answerOrigin, count, record, sendOrigin } = await world(
		t,
		`${SOURCE_FIXTURE} ${D1_FIXTURE} ${deal(D2, "Deal Two", C2)}
		insert into activity (id, kind, happened_at) values ('${message}', 'email', '${day(-5)}');
		insert into email (activity_id, message_id, sender, subject, body) values
			('${message}', '<example-introduction@example.test>', 'source@example.test', 'Example introduction', 'Meet Client One.');
		insert into activity_about (activity_id, deal_id) values ('${message}', '${D1}');
		insert into email_mailbox (activity_id, user_id) values ('${message}', '${JOE}');
		insert into doc_judgment_job (id, owner_user_id, activity_id, idempotency_key, kind)
			values ('${message}', '${JOE}', '${message}', '${message}', 'introduction');
		insert into introduction (id, vendor_id, made_by, introduced_party_id, deal_id, introduced_on, confirmed, source_job_id) values
			('${confirmed}', '${SOURCE}', 'vendor', '${C1}', '${D1}', '${day(-9)}', true, null),
			('${otherDeal}', '${SOURCE}', 'vendor', '${C2}', '${D2}', '${day(-9)}', true, null),
			('${unconfirmed}', '${SOURCE}', 'vendor', '${C1}', '${D1}', '${day(-5)}', false, '${message}');`,
	);
	const [returning, noEarlierDeal] = await sendOrigin(D1, {
		kind: "returning",
	});
	assert.equal(returning, 422);
	assert.equal(noEarlierDeal.error, "returning_needs_earlier_deal");

	const [ownSource] = await sendOrigin(D1, {
		kind: "referred",
		source_party_id: C1,
	});
	assert.equal(ownSource, 422);

	const cite = (introduction_id: string) =>
		({ kind: "referred", source_party_id: SOURCE, introduction_id }) as const;
	for (const introduction of [otherDeal, unconfirmed]) {
		const [status, answer] = await sendOrigin(D1, cite(introduction));
		assert.equal(status, 422, introduction);
		assert.equal(answer.error, "invalid_introduction_citation");
	}
	assert.equal(await count("deal_origin"), 0);

	await answerOrigin(D1, cite(confirmed));
	assert.partialDeepStrictEqual((await record("deal", D1)).body.origin, {
		kind: "referred",
		source: { id: SOURCE },
		introduction_id: confirmed,
	});
});

test("1.19 merging the chosen lender into another on the same seat keeps one of each", async (t) => {
	const { choose, count, offer, seatDecision, seed, wantsNames } = await world(
		t,
		D1_FIXTURE,
	);
	const asked = await wantsNames();
	const offered = await offer([AVERY, CASEY], asked.version);
	await choose(AVERY, offered.version);
	// A merge of two people reviewed in one territory is refused until one review is settled.
	await seed(`
		delete from party_territory_review where party_territory_id = '${AVERY}';
		insert into deal_party (deal_id, party_id, role) values ('${D1}', '${CASEY}', 'lender');
		select merge_party('${AVERY}', '${CASEY}');`);
	const { body } = await seatDecision();
	assert.partialDeepStrictEqual(body.seat, {
		state: "chosen",
		provider: { id: CASEY },
	});
	assert.deepEqual(
		body.offers.map((batch) => names(batch.names)),
		[["Casey"]],
	);
	assert.equal(await count("deal_party", "role = 'lender'"), 1);
});

test("1.20 merging a source into the client it referred disputes the origin and removes the credit", async (t) => {
	const { answerOrigin, credit, record, seed } = await world(
		t,
		SOURCE_FIXTURE + D1_FIXTURE,
	);
	await answerOrigin(D1, { kind: "referred", source_party_id: SOURCE });
	assert.deepEqual(await credit(SOURCE), [1, 1, 1]);
	await seed(`select merge_party('${SOURCE}', '${C1}');`);
	assert.partialDeepStrictEqual((await record("deal", D1)).body.origin, {
		kind: "disputed",
		source: null,
	});
	assert.deepEqual(await credit(C1), [0, 0, 0]);
	assert.equal((await record("vendor", C1)).body.credit.credited, 0);
});

test("1.21 one person's client and vendor records differ, and they are never their own lender", async (t) => {
	const { candidates, record } = await world(
		t,
		D1_FIXTURE +
			client(TRAN, "Tran") +
			lender(TRAN) +
			deal(D2, "Deal Two", TRAN) +
			lenderSteps(D2),
	);
	const [asClient, asVendor] = [
		await record("client", TRAN),
		await record("vendor", TRAN),
	];
	assert.deepEqual(
		[asClient.subject, asVendor.subject],
		[
			{ kind: "party", id: TRAN, context: "client" },
			{ kind: "party", id: TRAN, context: "vendor" },
		],
	);
	assert.notDeepEqual(asClient.body, asVendor.body);

	const offered = async (deal_id: string) => {
		const { shown, rest, check_first } = await candidates(deal_id);
		return names([...shown, ...rest, ...check_first]);
	};
	assert.ok(
		(await offered(D1)).includes("Tran"),
		"a lender on someone else's deal",
	);
	assert.deepEqual(await offered(D2), [
		"Avery",
		"Blake",
		"Casey",
		"Drew",
		"Emery",
	]);
});

// Dell filed the first message to the lead. The replies match only by address.
test("1.22 both partners read the same bytes about Dell's mail with a lead", async (t) => {
	const lead = "lead@example.test";
	const dell = "dell@example.test";
	const messages = [
		{ activity: id(91), on: day(-23), from: dell, to: lead },
		{ activity: id(92), on: day(-22), from: lead, to: dell },
		{ activity: id(93), on: day(-21), from: lead, to: dell },
	];
	const { get, record } = await world(
		t,
		`${person(LEAD, "Lead", "referral")}
		insert into stage (role, slug, label) values ('lead', 'new', 'New');
		insert into party_role (party_id, role, stage, owner_user_id) values ('${LEAD}', 'lead', 'new', '${JOE}');
		insert into party_email (party_id, address, label) values ('${LEAD}', '${lead}', 'work');
		set engine.user_id = '${DELL}';
		set engine.job = 'mail_capture';
		${messages
			.map(
				({ activity, on, from, to }) => `
				insert into activity (id, kind, happened_at) values ('${activity}', 'email', '${on}T18:00:00Z');
				insert into email (activity_id, message_id, sender, subject, body) values
					('${activity}', '<${activity}@example.test>', '${from}', 'Example subject', 'Example body');
				insert into email_recipient (activity_id, position, address, kind) values ('${activity}', 0, '${to}', 'to');
				insert into email_mailbox (activity_id, user_id) values ('${activity}', '${DELL}');`,
			)
			.join("")}
		insert into activity_about (activity_id, party_id) values ('${id(91)}', '${LEAD}');`,
	);
	const [asJoe, asDell] = [
		await record("lead", LEAD, "joe"),
		await record("lead", LEAD, "dell"),
	];
	assert.equal(asJoe.text, asDell.text);
	const contact = `contact:${id(93)}`;
	assert.deepEqual(asJoe.body.contact, {
		id: contact,
		kind: "email",
		on: day(-21),
		direction: "from_them",
		partner: "dell",
		count: 3,
	});
	const evidencePath = `relationships/evidence/${contact}`;
	assert.equal(await get(evidencePath, "joe"), await get(evidencePath, "dell"));
});

test("1.23 an outcome with one contributor shows its number, and one with none is unknown", async (t) => {
	const meeting = id(95);
	const { get } = await world(
		t,
		`${SOURCE_FIXTURE} ${D1_FIXTURE}
		insert into introduction (vendor_id, made_by, introduced_party_id, deal_id, introduced_on)
			values ('${SOURCE}', 'vendor', '${C1}', '${D1}', '${day(-20)}');
		insert into activity (id, kind, happened_at) values ('${meeting}', 'meeting', '${day(-10)}T18:00:00Z');
		insert into activity_about (activity_id, deal_id, party_id) values
			('${meeting}', '${D1}', null), ('${meeting}', null, '${C1}');`,
	);
	const { relationship_outcomes } = network.parse(
		JSON.parse(await get("relationships?contract=relationship-network.v1")),
	);
	assert.deepEqual(relationship_outcomes.referrals, [
		{
			direction: "inbound",
			introductions: 1,
			meetings: 1,
			engagements: "unknown",
			wins: "unknown",
			collected_receipts: "unknown",
		},
	]);
});

test("1.24 portal roles are denied the four tables, and portal and share links cannot reach Relationships", async (t) => {
	const { db, readerUrl, request, writerUrl } = await world(t, D1_FIXTURE);
	for (const role of [
		"client_portal",
		"client_portal_preview",
		"portal_projection_owner",
		"engine_client_portal",
	])
		for (const table of FOUR_TABLES)
			for (const statement of [
				`select * from next.${table}`,
				`insert into next.${table} default values`,
				`update next.${table} set changed_at = now()`,
				`delete from next.${table}`,
			]) {
				await db.query(`begin; set local role ${role}`);
				await assert.rejects(
					db.query(statement),
					{ code: "42501", message: /^permission denied for / },
					`${role}: ${statement}`,
				);
				await db.query("rollback");
			}

	const portalOrigin = "https://client.example.test";
	const portalUrl = new URL(writerUrl);
	portalUrl.username = "engine_client_portal";
	const portalEnv = {
		CLIENT_PORTAL_ORIGIN: portalOrigin,
		CLIENT_PORTAL_DATABASE: { connectionString: portalUrl.href },
		PORTAL_SESSION_SECRET: randomToken(32),
		PARTNER_APP_ORIGIN: appOrigin,
	} as PortalBindings;
	const cookie = `${cookieNames.client}=${randomToken(32)}; ${cookieNames.preview}=${randomToken(32)}`;
	const partnerEnv = {
		PARTNER_APP_ORIGIN: appOrigin,
		PARTNER_AUTH_SECRET: randomUUID(),
		PARTNER_AUTH_DATABASE: { connectionString: writerUrl },
		DATABASE: { connectionString: readerUrl },
		DATABASE_WRITER: { connectionString: writerUrl },
	};
	const doors = {
		portal: (path: string, method: string) =>
			routePortal(
				new Request(`${portalOrigin}${path}`, { method, headers: { cookie } }),
				portalEnv,
				() => {},
			),
		app: async (path: string, method: string) =>
			partnerApp.request(
				`${appOrigin}${path}`,
				{ method, headers: { cookie } },
				partnerEnv,
			),
		job: (path: string, method: string) =>
			request({ job: "mail_capture" }, path, { method }),
	};
	const reads = [
		"book?view=team&mode=seats",
		`decision?view=team&node=deal:${D1}&context=deal`,
		`evidence/origin:${D1}`,
	];
	const writes = ["seat-answer", "seat-offer", "seat-choice", "deal-origin"];
	for (const [method, paths] of [
		["GET", reads],
		["POST", writes],
	] as const)
		for (const path of paths) {
			const route = `/api/engine/relationships/${path}`;
			assert.equal((await doors.portal(route, method)).status, 404, path);
			assert.equal(
				(await doors.portal(`/preview${route}`, method)).status,
				method === "GET" ? 404 : 403,
				path,
			);
			assert.equal((await doors.app(route, method)).status, 401, path);
			assert.equal(
				(await doors.job(`/jobs/relationships/${path}`, method)).status,
				404,
				path,
			);
		}
});
