import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import { readNextDealDetail } from "../deals/next-detail.ts";
import { nextPartnerRead } from "../next-connection.ts";
import type { DatabaseEnv } from "../reader.ts";
import { doorTest } from "../test-door.ts";
import { everythingAboutMarket, marketKnowledge } from "./market.ts";

const { db, setup, cleanup, readerUrl } = doorTest();
const joe = randomUUID();
const dell = randomUUID();
const metro = randomUUID();
const otherMetro = randomUUID();
const emptyMetro = randomUUID();
const open = randomUUID();
const unresolved = randomUUID();
const closed = randomUUID();
const lost = randomUUID();
const property = randomUUID();
const otherProperty = randomUUID();
const agent = randomUUID();
const otherAgent = randomUUID();
const offer = randomUUID();
const document = randomUUID();
const currentTown = "Example Oak";
const retiredTown = "Example Elm";
const checked = "2000-01-01";

async function observe(
	title: string,
	city: string | null,
	measure: "practice_count" | "population" | "asking_rent",
	unit: string,
	amount: number,
	category: string | null = null,
	privateTo: string | null = null,
) {
	const id = randomUUID();
	await db.query(
		"insert into knowledge_item (id, kind, private_to_user_id) values ($1, 'market_observation', $2)",
		[id, privateTo],
	);
	await db.query(
		"insert into knowledge_revision (item_id, title, measure, unit, amount) values ($1, $2, $3, $4, $5)",
		[id, title, measure, unit, amount],
	);
	await db.query(
		"insert into knowledge_scope (item_id, version, market_id, market_city, practice_type) values ($1, 1, $2, $3, $4)",
		[id, metro, city, category],
	);
	await db.query(
		"insert into knowledge_source (item_id, version, locator, observed_on) values ($1, 1, 'Example observation evidence', $2)",
		[id, checked],
	);
	await db.query(
		"insert into knowledge_revision_topic (item_id, version, topic) values ($1, 1, 'deal_workflow')",
		[id],
	);
	await db.query(
		"select decide_knowledge_revision($1, 1, 'draft', 'proposed', null, null)",
		[id],
	);
	await db.query(
		"select decide_knowledge_revision($1, 1, 'proposed', 'approved', $2, $2)",
		[id, checked],
	);
	return id;
}

before(async () => {
	await setup();
	await db.query(`
		set engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example Joe'), ('${dell}', 'person', 'Example Dell'),
			('${agent}', 'person', 'Example Agent'), ('${otherAgent}', 'person', 'Example Unattributed Agent');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into role (slug, label) values ('listing_agent', 'Listing agent');
		insert into phase (slug, label) values ('research', 'Research'), ('closed', 'Closed'), ('dead', 'Lost');
		insert into market (id, name) values
			('${metro}', 'Example Metro'), ('${otherMetro}', 'Example Other Metro'), ('${emptyMetro}', 'Example Empty Metro');
		insert into market_county (market_id, county_fips) values ('${metro}', '01001'), ('${otherMetro}', '01003');
		insert into market_city (market_id, city) values
			('${metro}', '${currentTown}'), ('${metro}', '${retiredTown}'), ('${metro}', 'Example Pine');
		insert into practice_type (slug, label, healthcare) values ('example_dental', 'Example Dental', true), ('example_vision', 'Example Vision', true);
		insert into property (id, address, county_fips) values
			('${property}', 'Example Building', '01001'), ('${otherProperty}', 'Example Unverified Building', '01001');
		insert into deal (id, name, market_id, owner_user_id) values
			('${open}', 'Example Open', '${metro}', '${joe}'),
			('${unresolved}', 'Example Unknown', '${metro}', '${joe}'),
			('${closed}', 'Example Closed', '${otherMetro}', '${joe}'),
			('${lost}', 'Example Lost', '${metro}', '${joe}');
		insert into deal_property (deal_id, property_id) values
			('${open}', '${property}'), ('${unresolved}', '${property}'), ('${unresolved}', '${otherProperty}'),
			('${closed}', '${property}'), ('${closed}', '${otherProperty}');
		insert into deal_party (deal_id, party_id, role) values
			('${closed}', '${agent}', 'listing_agent'), ('${closed}', '${otherAgent}', 'listing_agent');
		insert into deal_phase_change (deal_id, phase, reason, happened_at) values
			('${closed}', 'closed', null, '2000-01-02T12:00:00Z'),
			('${lost}', 'dead', 'Example loss', '2000-01-02T12:00:00Z');
		insert into offer (id, deal_id, property_id, round, from_party_id, from_role, offered_at, status, rent_per_sf_yr)
			values ('${offer}', '${closed}', '${property}', 1, '${agent}', 'listing_agent',
				'2000-01-01T12:00:00Z', 'accepted', 23);
		insert into document (id, name, r2_key) values ('${document}', 'Example closing offer.pdf', 'example-closing-offer');
		insert into offer_document (offer_id, document_id) values ('${offer}', '${document}');
		set engine.job = '';
		set engine.user_id = '${joe}';
		insert into property_market_city (property_id, market_id, city, source_locator,
			observed_on, last_checked_on, confirmed_address, confirmed_county_fips)
			values ('${property}', '${metro}', '${currentTown}', 'Example town confirmation',
				'${checked}', '${checked}', 'Example Building', '01001'),
				('${otherProperty}', '${metro}', '${currentTown}', 'Example prior town confirmation',
				'${checked}', '${checked}', 'Example Unverified Building', '01001');
		update property set address = 'Example Corrected Building' where id = '${otherProperty}';
		select confirm_deal_town('${closed}', '${property}', '${metro}', '${retiredTown}', '01001',
			'2000-01-02', '2000-01-02T12:00:00Z', null, 'example-closing-offer', null,
			'[{"party_id":"${agent}","evidence_locators":["Example transaction evidence"]}]');
		select confirm_deal_town('${closed}', '${otherProperty}', '${metro}', 'Example Pine', '01001',
			'2000-01-02', '2000-01-02T12:00:00Z', null, 'Example secondary closing evidence', null, '[]');
	`);
	await observe(
		"Example metro zero",
		null,
		"practice_count",
		"practice_locations",
		0,
		"example_dental",
	);
	await observe(
		"Example metro count",
		null,
		"practice_count",
		"practice_locations",
		12,
		"example_vision",
	);
	await observe(
		"Example town count",
		currentTown,
		"practice_count",
		"practice_locations",
		2,
		"example_dental",
	);
	await observe(
		"Example town rent",
		currentTown,
		"asking_rent",
		"usd_per_square_foot_per_year",
		27,
	);
	await observe(
		"Example past population",
		retiredTown,
		"population",
		"people",
		125,
	);
	await observe(
		"Example private rent",
		null,
		"asking_rent",
		"usd_per_square_foot_per_year",
		42,
		null,
		joe,
	);
	await db.query(
		"update market_city set retired_on = knowledge_business_day() where (market_id, city) = ($1, $2)",
		[metro, retiredTown],
	);
});
after(cleanup);

const read = async (
	request: Parameters<typeof everythingAboutMarket>[1],
	viewer = "dell",
) =>
	nextPartnerRead(readerUrl, viewer, (tx) =>
		everythingAboutMarket(tx, request),
	);

test("the exact market door returns null for unknown keys and does not fold town case", async () => {
	const app = new Hono<DatabaseEnv>();
	app.use(async (c, next) => {
		c.set("partner", { slug: "dell", display: "Dell" });
		await next();
	});
	app.route("/", marketKnowledge);
	const response = await app.request(
		`/markets/${metro}/knowledge?market_city=${encodeURIComponent(currentTown.toLowerCase())}`,
		{},
		{
			DATABASE: { connectionString: readerUrl },
			CARR: { fetch: async () => new Response() },
		},
	);
	assert.equal(response.status, 200);
	assert.equal(await response.json(), null);
	assert.equal(await read({ market_id: randomUUID() }), null);
	assert.equal(await read({ market_id: metro, deal_id: randomUUID() }), null);
	assert.equal(await read({ market_id: otherMetro, deal_id: closed }), null);
	assert.equal(await read({ market_id: metro }, "missing"), null);
	const empty = await read({ market_id: emptyMetro });
	assert.ok(empty);
	assert.deepEqual(
		[
			empty.towns,
			empty.deals,
			empty.participants,
			empty.rents,
			empty.observations,
		],
		[[], [], [], [], []],
	);
});

test("market browsing keeps accessible categories, sourced zeroes and dates", async () => {
	const result = await read({ market_id: metro });
	assert.ok(result);
	assert.deepEqual(result.counties, ["01001"]);
	assert.deepEqual(
		result.towns.map((town) => town.city),
		[currentTown, "Example Pine"],
	);
	assert.equal(result.deal_count, 4);
	assert.equal(result.deals.find((deal) => deal.id === lost)?.state, "other");
	assert.deepEqual(
		result.observations.map((row) => [
			row.market_city,
			row.measure,
			row.practice_type,
			row.amount,
		]),
		[
			[null, "practice_count", "example_dental", "0"],
			[null, "practice_count", "example_vision", "12"],
			[currentTown, "asking_rent", null, "27"],
			[currentTown, "practice_count", "example_dental", "2"],
		],
	);
	assert.deepEqual(result.observations[0]?.freshness, {
		due_on: "2000-12-31",
		stale: true,
	});
	assert.deepEqual(result.observations[2]?.freshness, {
		due_on: "2000-03-31",
		stale: true,
	});
	assert.equal(result.observations[2]?.sources[0]?.observed_on, checked);
	assert.deepEqual(
		result.coverage.find(({ market_city }) => market_city === "Example Pine"),
		{ market_city: "Example Pine", observations: "unknown" },
	);
	assert.ok(
		(await read({ market_id: metro }, "joe"))?.observations.some(
			(row) => row.title === "Example private rent",
		),
	);
});

test("deal geography separates inferred town, unresolved metro and sealed closing choices", async () => {
	const inferred = await read({ market_id: metro, deal_id: open });
	assert.equal(inferred?.town?.city, currentTown);
	assert.deepEqual(
		inferred?.deals.map((deal) => deal.id),
		[open],
	);
	assert.deepEqual(inferred?.rents, []);
	assert.deepEqual(
		inferred?.observations
			.filter((row) => row.market_city === null)
			.map((row) => row.amount),
		["0", "12"],
	);
	const unknown = await read({ market_id: metro, deal_id: unresolved });
	assert.equal(unknown?.town, null);
	assert.deepEqual(unknown?.town_choices, []);
	assert.ok(unknown?.observations.every((row) => row.market_city === null));
	assert.equal(
		await read({
			market_id: metro,
			deal_id: unresolved,
			market_city: currentTown,
		}),
		null,
	);

	const completed = await read({ market_id: metro, deal_id: closed });
	assert.equal(completed?.town, null);
	assert.deepEqual(
		completed?.town_choices.map(({ city }) => city),
		[retiredTown, "Example Pine"],
	);
	const retired = await read({
		market_id: metro,
		market_city: retiredTown,
		deal_id: closed,
	});
	assert.deepEqual(
		retired?.deals.map(({ id, state }) => [id, state]),
		[[closed, "completed"]],
	);
	assert.deepEqual(
		retired?.participants.map(({ party_id, verified_towns }) => [
			party_id,
			verified_towns,
		]),
		[
			[agent, [retiredTown]],
			[otherAgent, []],
		],
	);
	assert.deepEqual(retired?.verified_listing_agents, [
		{
			party_id: agent,
			name: "Example Agent",
			market_city: retiredTown,
			completed_deals: 1,
		},
	]);
	assert.deepEqual(
		retired?.rents.map(({ id, market_city, documents }) => [
			id,
			market_city,
			documents[0]?.id,
		]),
		[[offer, retiredTown, document]],
	);
	assert.deepEqual(
		retired?.observations
			.filter((row) => row.market_city === retiredTown)
			.map(({ amount, historical }) => [amount, historical]),
		[["125", true]],
	);
});

test("deal detail links a closed deal to its sealed market", async () => {
	const dealDetail = (id: string) =>
		nextPartnerRead(readerUrl, "joe", (tx) => readNextDealDetail(tx, id));
	const closedDetail = await dealDetail(closed);
	assert.ok(!("error" in closedDetail));
	assert.equal(closedDetail.closing_market_id, metro);
	assert.equal(
		(await read({ market_id: closedDetail.closing_market_id, deal_id: closed }))
			?.market.id,
		metro,
	);
	assert.partialDeepStrictEqual(await dealDetail(open), {
		closing_market_id: null,
	});
});
