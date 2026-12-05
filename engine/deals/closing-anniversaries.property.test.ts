import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { doorTest } from "../test-door.ts";

const options = { seed: 20261205, numRuns: 25 };
const user = { user: "example-partner" };
const partner = "00000000-0000-4000-8000-000000000001";
const client = "00000000-0000-4000-8000-000000000002";
const deal = "00000000-0000-4000-8000-000000000003";
const day = 86_400_000;

const leapAnniversary = (year: number) =>
	Date.UTC(year, 1, year % 4 === 0 ? 29 : 28);
const isoDay = (at: number) => new Date(at).toISOString().slice(0, 10);

test("a leap-day closing crosses between the upcoming and next anniversary at 30 days", async (t) => {
	const { db, setup, cleanup, save } = doorTest();
	await setup();
	t.after(cleanup);
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into role values ('client', 'Client');
		insert into how_found values ('referral', 'Referral');
		insert into phase values ('closed', 'Closed');
		insert into party (id, kind, name, how_found) values
			('${partner}', 'person', 'Example Partner', null),
			('${client}', 'company', 'Example Client', 'referral');
		insert into app_user (id, slug) values ('${partner}', '${user.user}');
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Purchase', '${partner}');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${client}', 'client');
		insert into imported_deal_board (deal_id, phase, outcome, closed_on)
			values ('${deal}', 'closed', 'won', '2020-02-29');
		commit;
	`);
	t.mock.timers.enable({ apis: ["Date"], now: 0 });
	await fc.assert(
		fc.asyncProperty(
			fc.integer({ min: 2021, max: 2098 }),
			fc.constantFrom(-1, 0, 1, 29, 30, 31),
			async (year, daysUntil) => {
				const anniversary = leapAnniversary(year);
				t.mock.timers.setTime(anniversary - daysUntil * day + 28 * 3_600_000);
				const listed = daysUntil >= 0 && daysUntil <= 30;
				const nextYear = Number(daysUntil <= 30);
				const [status, upcoming] = await save(
					user,
					"closing-anniversaries",
					{},
					"GET",
				);
				assert.equal(status, 200);
				assert.ok(Array.isArray(upcoming));
				assert.equal(upcoming.length, Number(listed));
				if (listed) {
					assert.partialDeepStrictEqual(upcoming, [
						{
							deal_id: deal,
							anniversary_on: isoDay(anniversary),
							years: year - 2020,
							days_until: daysUntil,
						},
					]);
				}
				assert.deepEqual(
					await save(user, "closing-anniversaries/next", {}, "GET"),
					[
						200,
						{ next_anniversary_on: isoDay(leapAnniversary(year + nextYear)) },
					],
				);
			},
		),
		options,
	);
});
