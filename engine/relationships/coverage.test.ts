import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import {
	type CoverageBook,
	type CoverageBookQuery,
	coverageBook,
} from "../../shared/relationships-coverage.ts";
import { Refusal } from "../answer.ts";
import { readWithPlans } from "../test-read-plan.ts";
import { readCoverageBook } from "./coverage.ts";
import {
	avery,
	blake,
	casey,
	client,
	deal,
	dell,
	drew,
	emery,
	f1,
	f2,
	finley,
	id,
	joe,
	market,
	noClientDeal,
	otherDeal,
	teamScenario,
	tran,
} from "./team.test-support.ts";

const [thirdDeal, legalDeal] = [id(41), id(42)] as const;
const first = { id: f1, name: "First Firm" };
const second = { id: f2, name: "Second Firm" };

async function coverageScenario(t: TestContext) {
	const scenario = await teamScenario(t);
	const read = (query: Partial<CoverageBookQuery> = {}) =>
		scenario.read((db) =>
			readCoverageBook(db, { view: "team", mode: "coverage", ...query }),
		);
	const book = async (query?: Partial<CoverageBookQuery>) => {
		const answer = await read(query);
		assert.ok(!(answer instanceof Refusal));
		assert.deepEqual(coverageBook.parse(answer), answer);
		return answer;
	};
	const openPurchase = (purchase: string, name: string) =>
		scenario.seed(`
			insert into deal (id,name,kind,owner_user_id,market_id) values
				('${purchase}','${name}','purchase','${dell}','${market}');
			insert into deal_party (deal_id,party_id,role) values ('${purchase}','${client}','client');
			insert into deal_phase_change (deal_id,phase,happened_at) values ('${purchase}','research','2025-01-01')`);
	const keepOnly = (...people: string[]) =>
		scenario.seed(`delete from party_role where role='lender'
			and party_id not in (${people.map((person) => `'${person}'`).join()})`);
	return { ...scenario, read, book, openPurchase, keepOnly };
}

const rowsOf = ({ firms }: CoverageBook) =>
	firms.map((row) => [
		row.firm,
		row.seats_dependent,
		row.seats_lost_if_excluded,
	]);
const statuses = ({ impact }: CoverageBook) =>
	impact.deals.map((seat) => [seat.deal.id, seat.status]);
const tally = ({ impact: { lost, already_empty } }: CoverageBook) => [
	lost,
	already_empty,
];

test("leaving out the only firm loses its three seats, never the one already empty, and saves nothing", async (t) => {
	const { book, openPurchase, keepOnly, db } = await coverageScenario(t);
	await openPurchase(thirdDeal, "Example Third Purchase");
	await keepOnly(avery, blake);
	const saved = async () =>
		(await db.query("select count(*)::int as changes from change")).rows;
	const before = await saved();

	const all = await book();
	assert.deepEqual(rowsOf(all), [[first, 3, 3]]);
	assert.equal(all.total, 1);
	assert.deepEqual(tally(all), [0, 1]);
	assert.deepEqual(statuses(all), [[otherDeal, "already_empty"]]);

	const without = await book({ exclude_firms: [f1] });
	assert.deepEqual(tally(without), [3, 1]);
	assert.deepEqual(statuses(without), [
		[deal, "lost"],
		[thirdDeal, "lost"],
		[noClientDeal, "lost"],
		[otherDeal, "already_empty"],
	]);
	assert.deepEqual(without.impact.deals[0], {
		deal: { id: deal, name: "Example Purchase" },
		service: "lender",
		client: { id: tran, name: "Example Tran" },
		market: { id: market, name: "Example Market" },
		due_on: "2026-12-30",
		status: "lost",
	});
	assert.deepEqual(rowsOf(without), [[first, 3, 3]]);
	assert.deepEqual(await saved(), before);
});

test("leaving out a firm leaves out everyone who belongs to it today, whatever else they belong to", async (t) => {
	const { book, keepOnly } = await coverageScenario(t);
	await keepOnly(avery, emery);
	const all = await book();
	assert.deepEqual(rowsOf(all), [
		[first, 2, 2],
		[second, 2, 0],
	]);

	const withoutFirst = await book({ exclude_firms: [f1] });
	assert.deepEqual(tally(withoutFirst), [2, 1]);
	assert.deepEqual(rowsOf(withoutFirst), [
		[first, 2, 2],
		[second, 0, 0],
	]);

	const withoutSecond = await book({ exclude_firms: [f2] });
	assert.deepEqual(tally(withoutSecond), [0, 1]);
	const withoutBoth = await book({ exclude_firms: [f1, f2] });
	assert.deepEqual(tally(withoutBoth), [2, 1]);
	assert.equal(withoutBoth.total, 2);
});

test("a firm's row counts what leaving it out adds to the people and firms already left out", async (t) => {
	const { book, keepOnly } = await coverageScenario(t);
	assert.deepEqual(rowsOf(await book()), [
		[first, 2, 0],
		[second, 2, 0],
	]);
	const withoutBoth = { exclude_firms: [f1, f2] };
	assert.deepEqual(tally(await book(withoutBoth)), [0, 1]);
	assert.deepEqual(
		tally(await book({ ...withoutBoth, exclude_people: [drew, tran] })),
		[2, 1],
	);

	await keepOnly(avery, casey);
	assert.deepEqual(rowsOf(await book({ exclude_people: [avery] })), [
		[second, 2, 2],
		[first, 0, 0],
	]);
	assert.deepEqual(rowsOf(await book({ exclude_firms: [f2] })), [
		[first, 2, 2],
		[second, 2, 0],
	]);
	assert.deepEqual(
		tally(await book({ exclude_people: [avery], exclude_firms: [f2] })),
		[2, 1],
	);
});

test("the firm whose absence loses the most seats comes first, then the one most seats rely on", async (t) => {
	const { book, openPurchase, seed } = await coverageScenario(t);
	await openPurchase(legalDeal, "Example Legal Purchase");
	await seed(`insert into market_county (market_id,county_fips) values ('${market}','37119');
		insert into deal_phase_change (deal_id,phase,happened_at) values ('${legalDeal}','legal','2025-02-01');
		update party_role set role='attorney' where party_id='${casey}' and role='lender';
		delete from party_company where person_id='${emery}' and company_id='${f2}'`);
	assert.deepEqual(rowsOf(await book()), [
		[second, 1, 1],
		[first, 3, 0],
	]);
	await seed(`insert into party_role (party_id,role) values
		('${casey}','lender'), ('${drew}','attorney')`);
	const ranked = await book();
	assert.deepEqual(rowsOf(ranked), [
		[second, 4, 0],
		[first, 3, 0],
	]);
	assert.partialDeepStrictEqual(ranked.firms[0], {
		deals_dependent: 3,
		deals_lost_if_excluded: 0,
	});
});

test("an id leaves the same firm out in either case", async (t) => {
	const { book, keepOnly, seed } = await coverageScenario(t);
	await keepOnly(avery);
	const lettered = "abcdef00-0000-4000-8000-000000000001";
	await seed(`insert into party (id,kind,name,how_found) values ('${lettered}','company','Example Lettered Firm','example');
		update party_company set company_id='${lettered}' where person_id='${avery}'`);
	for (const given of [lettered, lettered.toUpperCase()]) {
		const without = await book({ exclude_firms: [given] });
		assert.deepEqual(tally(without), [2, 1]);
		assert.equal(without.firms[0]?.seats_lost_if_excluded, 2);
	}
});

test("held, avoided, paused and unverified people cover nothing, and a client never covers their own seat", async (t) => {
	const { book, keepOnly, seed } = await coverageScenario(t);
	await keepOnly(finley, blake, casey, emery, tran);
	await seed(`
		update party_role set disposition='avoid',disposition_reason='Example hold' where party_id='${blake}' and role='vendor';
		insert into party_role (party_id,role) values ('${casey}','client');
		insert into client (party_id,status) values ('${casey}','paused');
		delete from party_territory_review where party_territory_id in
			(select id from party_territory where party_id='${emery}')`);
	assert.deepEqual(statuses(await book()), [
		[deal, "already_empty"],
		[otherDeal, "already_empty"],
	]);
	assert.deepEqual(statuses(await book({ exclude_people: [tran] })), [
		[noClientDeal, "lost"],
		[deal, "already_empty"],
		[otherDeal, "already_empty"],
	]);
});

test("only a seat still waiting for a provider counts", async (t) => {
	const { book, seed } = await coverageScenario(t);
	const answer = (values: string) =>
		seed(`delete from deal_service_offer; delete from deal_service_answer;
			insert into deal_service_answer (deal_id,service,client_party_id,answered_on,answer,provider_party_id)
				values ('${deal}','lender','${tran}','2026-01-01',${values})`);
	const dependent = async () => (await book()).firms[0]?.seats_dependent;
	await answer("'wants_names',null");
	assert.equal(await dependent(), 2);
	await seed(`insert into deal_service_offer (deal_id,service,client_party_id,offered_by_user_id,offered_on)
		values ('${deal}','lender','${tran}','${joe}','2026-01-01')`);
	assert.equal(await dependent(), 2);
	await answer("'has_own',null");
	assert.equal(await dependent(), 1);
	await answer("'declined',null");
	assert.equal(await dependent(), 1);
	await seed(
		`insert into deal_party (deal_id,party_id,role) values ('${deal}','${avery}','lender')`,
	);
	await answer(`'wants_names','${avery}'`);
	assert.equal(await dependent(), 1);
});

test("service and owner choose the seats", async (t) => {
	const { book, openPurchase, seed } = await coverageScenario(t);
	await openPurchase(legalDeal, "Example Legal Purchase");
	await seed(`insert into market_county (market_id,county_fips) values ('${market}','37119');
		insert into deal_phase_change (deal_id,phase,happened_at) values ('${legalDeal}','legal','2025-02-01');
		insert into party_role (party_id,role) values ('${casey}','attorney')`);
	const attorney = await book({ kind: "attorney" });
	assert.deepEqual(rowsOf(attorney), [[second, 1, 1]]);
	assert.deepEqual(
		(await book({ kind: "attorney", exclude_firms: [f2] })).impact.deals.map(
			(seat) => [seat.deal.id, seat.service, seat.status],
		),
		[[legalDeal, "attorney", "lost"]],
	);
	const joes = await book({ owner: "joe", exclude_firms: [f1, f2] });
	assert.deepEqual(joes.firms[0]?.seats_dependent, 1);
	assert.deepEqual(tally(joes), [0, 0]);
	assert.deepEqual(statuses(await book({ owner: "dell", kind: "lender" })), [
		[otherDeal, "already_empty"],
	]);
});

test("a search finds seats by deal or client, and firms by their own name or their people's", async (t) => {
	const { book, keepOnly } = await coverageScenario(t);
	await keepOnly(avery, emery, drew);
	for (const [q, firms, empty] of [
		[
			"example purchase",
			[
				[first, 1],
				[second, 1],
			],
			0,
		],
		[
			"example TRAN",
			[
				[first, 1],
				[second, 1],
			],
			0,
		],
		["second purchase", [], 1],
		["second firm", [[second, 2]], 0],
		["avery", [[first, 2]], 0],
		["drew", [], 0],
		["nobody", [], 0],
	] as const) {
		const found = await book({ q });
		assert.deepEqual(
			found.firms.map((row) => [row.firm, row.seats_dependent]),
			firms,
			q,
		);
		assert.equal(found.total, firms.length, q);
		assert.equal(found.impact.already_empty, empty, q);
	}
	const everyone = [avery, emery, drew];
	for (const q of ["second firm", "drew"])
		assert.deepEqual(
			tally(await book({ q, exclude_people: everyone })),
			[2, 0],
			q,
		);
});

test("the firm list pages through every firm once, with one total", async (t) => {
	const { book, read, seed } = await coverageScenario(t);
	await seed(`
		insert into party (id,kind,name,how_found)
			select ('43500000-0000-4000-9000-' || lpad(n::text, 12, '0'))::uuid, 'company', 'Example Firm ' || n % 5, 'example'
			from generate_series(1,55) n;
		insert into party_company (person_id,company_id)
			select '${avery}', id from party where name like 'Example Firm %'`);
	const pages: CoverageBook[] = [];
	let cursor: string | undefined;
	do {
		const page = await book({ cursor });
		pages.push(page);
		cursor = page.next_cursor ?? undefined;
	} while (cursor);
	assert.deepEqual(
		pages.map(({ firms, total }) => [firms.length, total]),
		[
			[50, 57],
			[7, 57],
		],
	);
	const listed = pages.flatMap(({ firms }) =>
		firms.map(({ firm }) => `${firm.name} ${firm.id}`),
	);
	assert.deepEqual(listed, [...new Set(listed)].sort());

	for (const given of ["example", "[1]", `[0,0,"Example","example"]`]) {
		const answer = await read({ cursor: given });
		assert.ok(answer instanceof Refusal);
		assert.equal(answer.status, 400);
	}
});

test("Coverage preserves firms, exclusions, affected seats and cursors at 20 and 40 seats with bounded reads", async (t) => {
	const { keepOnly, readerUrl, seed } = await coverageScenario(t);
	await keepOnly(avery, finley);
	await seed(`
		insert into deal_phase_change (deal_id,phase,happened_at)
			select id,'closed','2025-02-01' from deal;
		insert into deal (id,name,kind,owner_user_id,market_id)
			select ('43500000-0000-4000-8000-' || lpad((100+n)::text,12,'0'))::uuid,
				'Scaled Purchase ' || lpad(n::text,2,'0'), 'purchase',
				case when n <= 20 then '${joe}'::uuid else '${dell}'::uuid end,
				case when n not in (20,40) then '${market}'::uuid end
			from generate_series(1,40) n;
		insert into deal_phase_change (deal_id,phase,happened_at)
			select id,'research','2025-01-01' from deal where name like 'Scaled Purchase %';
		insert into imported_deal_board (deal_id,city)
			values ('${id(120)}','  Example Outside Place  '), ('${id(140)}','Market unspecified in source');
		insert into party (id,kind,name,how_found)
			select ('43500000-0000-4000-8000-' || lpad((200+n)::text,12,'0'))::uuid,
				'company','Scale Firm ' || lpad(n::text,2,'0'),'example'
			from generate_series(1,55) n;
		insert into party_company (person_id,company_id)
			select '${avery}',id from party where name like 'Scale Firm %';
		delete from party_territory_review where party_territory_id in
			(select id from party_territory where party_id='${avery}');
		insert into deal (id,name,market_id,owner_user_id)
			values ('${id(300)}','Example Comparable Purchase','${market}','${joe}');
		insert into deal_party (deal_id,party_id,role)
			values ('${id(300)}','${avery}','lender');
	`);

	const counts: number[] = [];
	for (const [size, owner] of [
		[20, "joe"],
		[40, undefined],
	] as const) {
		const query = {
			view: "team",
			mode: "coverage",
			q: "Scaled Purchase",
			owner,
		} as const;
		const book = async (filters: Partial<CoverageBookQuery> = {}) => {
			const { result, queries } = await readWithPlans(
				readerUrl,
				joe,
				(db) => readCoverageBook(db, { ...query, ...filters }),
				() => false,
			);
			counts.push(queries.length);
			return coverageBook.parse(result);
		};
		const page = await book();
		assert.equal(page.total, 56);
		const covered = size - size / 20;
		assert.equal(
			page.next_cursor,
			JSON.stringify([-covered, -covered, "Scale Firm 49", id(249)]),
		);
		const next = await book({ cursor: page.next_cursor ?? undefined });
		assert.equal(next.total, page.total);
		assert.equal(next.next_cursor, null);
		assert.deepEqual(
			rowsOf({ ...page, firms: [...page.firms, ...next.firms] }),
			[
				[first, covered, covered],
				...Array.from({ length: 55 }, (_, i) => [
					{
						id: id(201 + i),
						name: `Scale Firm ${String(i + 1).padStart(2, "0")}`,
					},
					covered,
					covered,
				]),
			],
		);
		const excluded = await book({ exclude_firms: [f1] });
		assert.deepEqual(tally(excluded), [covered, size / 20]);
		assert.deepEqual(statuses(excluded), [
			...Array.from({ length: size }, (_, i) => 101 + i)
				.filter((n) => n % 20 !== 0)
				.map((n) => [id(n), "lost"]),
			...Array.from({ length: size / 20 }, (_, i) => [
				id(120 + 20 * i),
				"already_empty",
			]),
		]);
		assert.deepEqual(
			excluded.impact.deals
				.filter(({ status }) => status === "already_empty")
				.map(({ imported_place }) => imported_place),
			size === 20
				? ["Example Outside Place"]
				: ["Example Outside Place", undefined],
		);
	}
	assert.ok(
		counts.every((count) => count === counts[0] && count <= 6),
		`Coverage driver calls: ${counts}`,
	);
});
