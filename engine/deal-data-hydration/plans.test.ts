import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import {
	applyReviewed,
	type Build,
	dryRun,
	prepareHydration,
} from "../../scripts/deal-data-hydration.ts";
import { hydrationFixture } from "./reconcile.test.ts";

test("a planned tour needs every mapped stop and replays the ordered itinerary", async (t) => {
	const { db, fixture, deal, property, missing } = await hydrationFixture(t);
	const first = randomUUID();
	const second = randomUUID();
	const seedProperty = (id: string) =>
		fixture.db.query(`begin; set local engine.job = 'old_system';
		insert into property (id, address) values ('${id}', 'Example Property');
		insert into deal_property (deal_id,property_id) values ('${deal}','${id}'); commit`);
	await seedProperty(property);
	const tour = {
		kind: "tour",
		deal,
		id: first,
		source: { kind: "reviewed_itinerary", record: first, revision: "snapshot" },
		vacancy: "new itinerary",
		approved: "partner confirmed",
		plannedOn: "2031-05-18",
		start: "10:00",
		timeZone: "America/Chicago",
		notes: null,
		stops: [
			{ property, start: "10:00" },
			{ property: missing, start: "11:00" },
		],
	};
	const build: Build = {
		manifest: {
			sourceSnapshot: "snapshot",
			destination: fixture.database,
			businessDate: "2031-05-06",
			deals: [deal],
			facts: [tour],
		},
		sourceDigest: second,
		revision: "checked-head",
		prepare: prepareHydration(async () => null),
		preflight: async () => {},
	};
	const blocked = await dryRun(db, build);
	assert.deepEqual(
		blocked.candidates.map(({ state }) => state),
		["unresolved", "unresolved", "unresolved"],
	);
	assert.deepEqual(await applyReviewed(db, build, blocked), []);
	await seedProperty(missing);
	const reviewed = await dryRun(db, build);
	assert.deepEqual(
		reviewed.candidates.map(({ state }) => state),
		["insert", "insert", "insert"],
	);
	assert.equal(
		(await applyReviewed(db, build, reviewed))[0]?.status,
		"committed",
	);
	assert.deepEqual(
		(
			await fixture.db.query(
				"select property_id, position from tour_stop order by position",
			)
		).rows,
		[
			{ property_id: property, position: 1 },
			{ property_id: missing, position: 2 },
		],
	);
	assert.equal(
		(await applyReviewed(db, build, reviewed))[0]?.status,
		"already_committed",
	);
});
