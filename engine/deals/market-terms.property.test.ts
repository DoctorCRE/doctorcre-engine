import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { doorTest } from "../test-door.ts";

const options = { seed: 20261205, numRuns: 25 };
const user = { user: "example-partner" };
const partner = "00000000-0000-4000-8000-000000000001";
const tenant = "00000000-0000-4000-8000-000000000002";
const property = "00000000-0000-4000-8000-000000000003";
const deal = "00000000-0000-4000-8000-000000000004";
const offers = [
	{ number: 1, recorded_on: "2026-03-02", value: 32.5 },
	{ number: 2, recorded_on: "2026-03-09", value: 31 },
];

test("dated market comparisons include that day's rounds and supersede only with visible rounds", async (t) => {
	const { db, setup, cleanup, save } = doorTest();
	await setup();
	t.after(cleanup);
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into role values ('client', 'Client'), ('landlord', 'Landlord');
		insert into how_found values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values
			('${partner}', 'person', 'Example Landlord', null),
			('${tenant}', 'company', 'Example Tenant', 'referral');
		insert into party_role (party_id, role) values ('${tenant}', 'client');
		insert into app_user (id, slug) values ('${partner}', '${user.user}');
		insert into property (id, address) values ('${property}', '1 Example Road');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Lease', '${partner}');
		insert into deal_property values ('${deal}', '${property}');
		insert into deal_party (deal_id, party_id, role) values
			('${deal}', '${partner}', 'landlord'), ('${deal}', '${tenant}', 'client');
		insert into offer (deal_id, property_id, round, answers_round, from_party_id,
			from_role, offered_at, status, rent_per_sf_yr) values
			('${deal}', '${property}', 1, null, '${partner}', 'landlord',
				'2026-03-03T04:00:00Z', 'countered', 32.5),
			('${deal}', '${property}', 2, 1, '${tenant}', 'client',
				'2026-03-10T04:00:00Z', 'accepted', 31);
		commit;
	`);

	await fc.assert(
		fc.asyncProperty(fc.integer({ min: 1, max: 14 }), async (day) => {
			const cutoff = `2026-03-${String(day).padStart(2, "0")}`;
			const visible = offers
				.filter((offer) => offer.recorded_on <= cutoff)
				.reverse();
			const [status, body] = await save(
				user,
				`market-terms?as_of=${cutoff}`,
				{},
				"GET",
			);
			assert.equal(status, 200);
			assert.ok(Array.isArray(body.rows));
			assert.equal(body.rows.length, visible.length);
			assert.partialDeepStrictEqual(
				body.rows,
				visible.map((offer, index) => ({
					...offer,
					term: "rent_per_sf_yr",
					superseded: index > 0,
				})),
			);
		}),
		options,
	);
});
