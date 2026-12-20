import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { readNextBoardWithHeadline } from "../deals/next-board.ts";
import { selectOpenClientDeals } from "../deals/next-read.ts";
import { readDocMetric } from "../doc-ontology.ts";
import { nextPartnerRead, nextTransaction } from "../next-connection.ts";
import { doorTest } from "../test-door.ts";
import worker from "../worker.ts";
import { readDocPublication } from "./connections.ts";
import { openDealsScope } from "./open-deals.ts";

const { db, setup, cleanup, save, readerUrl, writerUrl } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const joe = { user: "joe" };
const dell = { user: "dell" };
const definitionDoor = "ontology/definitions/open_deals";
const countDoor = "ontology/metrics/open_deals";
const centralDay = async () =>
	(
		await db.query<{ today: string }>(
			"select (now() at time zone 'America/Chicago')::date::text as today",
		)
	).rows[0]?.today;

before(async () => {
	await setup();
	try {
		await db.query(`
		begin; set local engine.job = 'old_system';
		insert into role values ('client', 'Client'), ('client_contact', 'Client contact'),
			('national_account', 'National account');
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into phase (slug, label) values ('pending', 'Prospective Client'), ('Research', 'Research'),
			('closed', 'Closed'), ('unplaced', 'Example unplaced');
		insert into party (id, kind, name, how_found) values
			('${id(1)}', 'person', 'Example Partner One', null),
			('${id(2)}', 'person', 'Example Partner Two', null),
			('${id(3)}', 'company', 'Example Local Client', 'referral'),
			('${id(4)}', 'company', 'Example National Location', 'referral'),
			('${id(5)}', 'company', 'Example National Brand', null);
		insert into app_user (id, slug, is_account_partner) values ('${id(1)}', 'joe', true), ('${id(2)}', 'dell', true);
		set local engine.job = ''; set local engine.user_id = '${id(1)}';
		insert into party_role (party_id, role) values
			('${id(3)}', 'client'), ('${id(4)}', 'client'), ('${id(5)}', 'national_account');
		insert into client (party_id) values ('${id(3)}'), ('${id(4)}');
		insert into national_account (party_id) values ('${id(5)}');
		insert into client_brand (location_id, brand_id, started_on)
			values ('${id(4)}', '${id(5)}', '2020-01-01');
		insert into deal (id, name, owner_user_id, created_at, parking_reason, needs_attention) values
			('${id(10)}', 'Example one', '${id(1)}', '2020-01-01', null, true),
			('${id(11)}', 'Example two', '${id(2)}', '2020-01-01', null, false),
			('${id(12)}', 'Example unplaced', '${id(1)}', '2020-01-01', null, false),
			('${id(13)}', 'Example parked', '${id(1)}', '2020-01-01', 'client_paused', false),
			('${id(14)}', 'Example national', '${id(2)}', '2020-01-01', null, false),
			('${id(15)}', 'Example clientless', '${id(1)}', '2020-01-01', null, false),
			('${id(16)}', 'Example ended', '${id(1)}', '2020-01-01', null, false),
			('${id(17)}', 'Example invoiced', '${id(1)}', '2020-01-01', null, false),
			('${id(18)}', 'Example future unplaced', '${id(1)}', '2999-01-01', null, false);
		insert into deal_party (deal_id, party_id, role)
			select id, case when id = '${id(14)}' then '${id(4)}'::uuid else '${id(3)}'::uuid end, 'client'
			from deal where id <> '${id(15)}';
		insert into deal_party (deal_id, party_id, role) values ('${id(15)}', '${id(1)}', 'client_contact');
		insert into deal_phase_change (deal_id, phase, happened_at)
			select id, case when id in ('${id(12)}', '${id(13)}', '${id(18)}') then 'unplaced'
				when id = '${id(16)}' then 'closed' when id = '${id(11)}' then 'Research' else 'pending' end,
				'2020-01-02' from deal;
		insert into imported_deal_invoiced (deal_id, invoiced_on) values ('${id(17)}', '2020-01-03');
		insert into next_step (deal_id, owner_party_id, what, due_on)
			values ('${id(10)}', '${id(1)}', 'Example follow-up', '2020-01-10');
		commit;
		`);
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
});

after(cleanup);

test("Local Deals, Home and National Accounts reproduce their open and parked counts", async () => {
	const cases = [
		{
			surface: "local_deals",
			count: 2,
			parked: 1,
			scope: { owner: "all", shortcut: "all" },
			params: "",
		},
		{
			surface: "local_deals",
			count: 1,
			parked: 1,
			scope: { owner: "joe", shortcut: "all" },
			params: "&owner=joe",
		},
		{
			surface: "local_deals",
			count: 1,
			parked: 0,
			scope: { owner: "dell", shortcut: "all" },
			params: "&owner=dell",
		},
		{
			surface: "local_deals",
			count: 1,
			parked: 0,
			scope: { owner: "all", shortcut: "flagged" },
			params: "&shortcut=flagged",
		},
		{
			surface: "local_deals",
			count: 1,
			parked: 1,
			scope: { owner: "all", shortcut: "no-next-step" },
			params: "&shortcut=no-next-step",
		},
		{ surface: "home", count: 3, parked: 1, scope: {}, params: "" },
		{
			surface: "national_accounts",
			count: 1,
			parked: 0,
			scope: { account_client_id: null },
			params: "",
		},
		{
			surface: "national_accounts",
			count: 1,
			parked: 0,
			scope: { account_client_id: id(5) },
			params: `&account_client_id=${id(5)}`,
		},
		{
			surface: "national_accounts",
			count: 0,
			parked: 0,
			scope: { account_client_id: id(3) },
			params: `&account_client_id=${id(3)}`,
		},
	];
	const dayBefore = await centralDay();
	const publication = await nextTransaction(
		writerUrl,
		"job",
		readDocPublication,
	);
	const definition = publication?.metric;
	assert.ok(definition);
	for (const { surface, count, parked, scope, params } of cases) {
		const [status, { business_day, ...answer }] = await save(
			dell,
			`${countDoor}?surface=${surface}${params}`,
			{},
			"GET",
		);
		assert.equal(status, 200, `${surface}${params}`);
		assert.deepEqual(
			answer,
			{
				key: "open_deals",
				revision: 1,
				surface,
				scope,
				count,
				parked_count: parked,
				unit: "deals",
			},
			`${surface}${params}`,
		);
		assert.ok(
			typeof business_day === "string" &&
				(business_day === dayBefore || business_day === (await centralDay())),
		);
		const input = openDealsScope.parse({ surface, ...scope });
		const doc: Awaited<ReturnType<typeof readDocMetric>> =
			await nextPartnerRead(
				readerUrl,
				"dell",
				(db): ReturnType<typeof readDocMetric> =>
					readDocMetric(db, definition, "open_deals", input),
			);
		if (
			surface === "national_accounts" &&
			"account_client_id" in scope &&
			scope.account_client_id === id(3)
		) {
			assert.equal(doc, undefined);
		} else {
			assert.ok(doc);
			const { definition_pin, ...metric } = doc.metric;
			assert.equal(definition_pin.version, 1);
			assert.deepEqual(metric, { ...answer, business_day });
		}
	}
});

test("both partners can open the published definition and its sources", async () => {
	const [status, first] = await save(joe, definitionDoor, {}, "GET");
	assert.equal(status, 200);
	assert.equal(first.key, "open_deals");
	assert.equal(first.label, "Open deals");
	assert.equal(first.revision, 1);
	assert.equal(first.release, "open-deals-1");
	assert.equal(first.unit, "deals");
	assert.match(String(first.definition), /has a client.*invoice date/);
	assert.match(
		JSON.stringify(first.scope_definitions),
		/seven open phase columns/,
	);
	assert.match(JSON.stringify(first.sources), /open_deals\.v1/);
	assert.deepEqual(await save(dell, definitionDoor, {}, "GET"), [200, first]);
	const response = await worker.request(
		`https://engine.example.test/api/engine/${definitionDoor}`,
	);
	assert.equal(response.status, 401);
	const [otherStatus] = await save(
		{ user: "example_nonpartner" },
		definitionDoor,
		{},
		"GET",
	);
	assert.equal(otherStatus, 403);
});

test("the count refuses scope inputs the selected screen does not use", async () => {
	for (const query of [
		"surface=home&owner=joe",
		"surface=local_deals&owner=joe&owner=dell",
		"surface=national_accounts&account_client_id=bad-id",
	]) {
		const [status] = await save(joe, `${countDoor}?${query}`, {}, "GET");
		assert.equal(status, 400, query);
	}
});

test("both reads report unavailable when no definition is active", async () => {
	await db.query(
		"update ontology_release set active = false where key = 'open-deals-1'",
	);
	try {
		const [definition] = await save(joe, definitionDoor, {}, "GET");
		const [count] = await save(joe, `${countDoor}?surface=home`, {}, "GET");
		assert.deepEqual([definition, count], [503, 503]);
	} finally {
		await db.query(
			"update ontology_release set active = true where key = 'open-deals-1'",
		);
	}
});

test("every scope excludes imported terminal phases from both counts", async () => {
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into phase (slug, label) values ('Closed', 'Example imported closed'),
			('DEAD', 'Example imported dead'), ('Invoiced', 'Example imported invoiced');
		insert into imported_deal_board (deal_id, phase, phase_at)
			values ('${id(13)}', 'Closed', '2020-01-02'),
				('${id(10)}', 'DEAD', '2020-01-02'),
				('${id(14)}', 'Invoiced', '2020-01-02');
		commit;
	`);
	try {
		const counts = await Promise.all(
			["local_deals", "home", "national_accounts"].map(async (surface) => {
				const [status, result] = await save(
					joe,
					`${countDoor}?surface=${surface}`,
					{},
					"GET",
				);
				assert.equal(status, 200);
				return [result.count, result.parked_count];
			}),
		);
		assert.deepEqual(counts, [
			[1, 0],
			[2, 0],
			[0, 0],
		]);
		const { board, headline } = await nextPartnerRead(readerUrl, "joe", (db) =>
			readNextBoardWithHeadline(db, {
				partner: "joe",
				workspace: "team",
				account_client_id: null,
			}),
		);
		assert.deepEqual(headline, { count: 1, parked_count: 0 });
		assert.equal(board.accounts[0]?.open_deals, 0);
		const open = await nextPartnerRead(readerUrl, "joe", (db) =>
			selectOpenClientDeals(db).execute(),
		);
		assert.deepEqual(
			open.map(({ id }) => id),
			[id(11)],
		);
	} finally {
		await db.query(`
			begin;
			set local engine.job = 'old_system';
			delete from imported_deal_board where phase in ('Closed', 'DEAD', 'Invoiced');
			delete from phase where slug in ('Closed', 'DEAD', 'Invoiced');
			commit;
		`);
	}
});

test("a future release cannot replace the definition the partners can read today", async () => {
	try {
		await assert.rejects(
			db.query(`
			begin;
			insert into ontology_release (key, effective_on) values ('future-release',
				(now() at time zone 'America/Chicago')::date + 1);
			insert into ontology_release_revision (release_key, kind, key, version)
				select 'future-release', kind, key, version from ontology_release_revision where release_key = 'open-deals-1';
			update ontology_release set active = false where key = 'open-deals-1';
			update ontology_release set active = true where key = 'future-release';
		`),
			{ code: "23514" },
		);
	} finally {
		await db.query("rollback");
	}
	const [definitionStatus, definition] = await save(
		joe,
		definitionDoor,
		{},
		"GET",
	);
	assert.equal(definitionStatus, 200);
	assert.equal(definition.release, "open-deals-1");
	const [countStatus, count] = await save(
		dell,
		`${countDoor}?surface=local_deals`,
		{},
		"GET",
	);
	assert.equal(countStatus, 200);
	assert.deepEqual(
		[count.revision, count.count, count.parked_count],
		[1, 2, 1],
	);
});
