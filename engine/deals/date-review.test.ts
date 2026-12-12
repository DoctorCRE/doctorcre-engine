import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { type TestContext, test } from "node:test";
import { sql } from "kysely";
import { nextTransaction } from "../next-connection.ts";
import { doorTest } from "../test-door.ts";
import { readNextCalendarDates } from "./calendar.ts";
import { runContractDateWarnings } from "./date-warnings.ts";
import { criticalDatesOf } from "./plan-read.ts";

async function fixture(t: TestContext) {
	const door = doorTest();
	await door.setup();
	t.after(door.cleanup);
	const { db, save, readerUrl, writerUrl } = door;
	const partner = { user: "example" };
	const owner = randomUUID();
	const party = randomUUID();
	const deal = randomUUID();
	const property = randomUUID();
	const other = randomUUID();
	await db.query(`
		set engine.job = 'old_system';
		insert into phase (slug, label) values ('negotiation', 'Negotiating');
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example Partner'), ('${party}', 'company', 'Example Company');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'example', true);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${owner}');
		insert into deal_phase_change (deal_id, happened_at, phase) values ('${deal}', '2026-01-01T12:00:00Z', 'negotiation');
		insert into role (slug, label) values ('landlord_rep', 'Landlord Representative');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${party}', 'landlord_rep');
		insert into property (id, address) values ('${property}', '1 Example Way'), ('${other}', '2 Example Way');
		insert into deal_property (deal_id, property_id) values ('${deal}', '${property}'), ('${deal}', '${other}');
	`);
	const offer = async (round: number, due: string, building = property) => {
		const id = randomUUID();
		await db.query(`
			insert into offer (id, deal_id, property_id, round, from_party_id, from_role, offered_at, expires_on)
			values ('${id}', '${deal}', '${building}', ${round}, '${party}', 'landlord_rep', now(), '${due}');
			select propose_critical_dates('${deal}');
			select propose_critical_dates('${deal}');
		`);
		const { rows } = await db.query<{ id: string }>(
			"select id from critical_date where offer_id = $1",
			[id],
		);
		assert.equal(rows.length, 1);
		assert.ok(rows[0]);
		return rows[0].id;
	};
	const confirm = (id: string, key: string = randomUUID()) =>
		save(partner, `critical-dates/${id}/confirm`, { idempotency_key: key });
	const drop = (id: string, expected_status?: "proposed" | "open") =>
		save(partner, `critical-dates/${id}/resolve`, {
			expected_status,
			idempotency_key: randomUUID(),
			resolution: "dropped",
			reason: "Reviewed new terms",
		});
	const dates = () =>
		nextTransaction(readerUrl, "read", (tx) =>
			criticalDatesOf(tx, sql.val(deal)).execute(),
		);
	const calendar = () =>
		nextTransaction(readerUrl, "read", (tx) =>
			readNextCalendarDates(tx, owner, "2030-05-08T14:00:00Z"),
		);
	const sweep = () =>
		runContractDateWarnings(
			{ DATABASE_WRITER: { connectionString: writerUrl } },
			new Date("2030-05-08T14:00:00Z"),
		);
	return { db, other, offer, confirm, drop, dates, calendar, sweep };
}

test("the latest offer replaces only an unconfirmed expiry for that property", async (t) => {
	const fx = await fixture(t);
	const old = await fx.offer(1, "2030-05-11");
	const independent = await fx.offer(2, "2001-01-01", fx.other);
	const other = await fx.offer(3, "2030-05-18");
	assert.equal((await fx.confirm(old))[0], 409);
	const dates = await fx.dates();
	assert.partialDeepStrictEqual(
		dates.find((row) => row.id === old),
		{ review_reason: "superseded", source_reference: "Offer round 1" },
	);
	assert.partialDeepStrictEqual(
		dates.find((row) => row.id === independent),
		{ review_reason: "overdue" },
	);
	const calendar = await fx.calendar();
	assert.ok("critical_dates" in calendar);
	assert.deepEqual(
		calendar.critical_dates.map((row) => row.id).sort(),
		[independent, other].sort(),
	);
	assert.equal((await fx.drop(old))[0], 200);
});

test("a newer offer cannot overwrite a confirmed date or replace it without review", async (t) => {
	const fx = await fixture(t);
	const first = await fx.offer(1, "2030-05-10");
	const key = randomUUID();
	const saved = await fx.confirm(first, key);
	assert.equal(saved[0], 200);
	assert.equal((await fx.drop(first, "proposed"))[0], 409);
	const next = await fx.offer(2, "2030-05-11");
	assert.deepEqual(await fx.confirm(first, key), [
		200,
		{ ...saved[1], replayed: true },
	]);
	assert.equal((await fx.confirm(next))[0], 409);
	const dates = await fx.dates();
	assert.partialDeepStrictEqual(
		dates.find((row) => row.id === first),
		{ status: "open", due_on: "2030-05-10", review_reason: "superseded" },
	);
	assert.partialDeepStrictEqual(
		dates.find((row) => row.id === next),
		{ status: "proposed", review_reason: "conflict" },
	);
	assert.equal((await fx.drop(first))[0], 200);
	assert.equal((await fx.confirm(next))[0], 200);
});

test("late confirmation produces one catch-up for the owner and no proposal warning", async (t) => {
	const fx = await fixture(t);
	const id = await fx.offer(1, "2030-05-10");
	await fx.sweep();
	const notices = async () =>
		(await fx.db.query("select checklist_item_ref from home_update")).rows;
	assert.deepEqual(await notices(), []);
	assert.equal((await fx.confirm(id))[0], 200);
	await fx.sweep();
	await fx.sweep();
	assert.deepEqual(await notices(), [
		{ checklist_item_ref: `critical-date:${id}` },
	]);
	assert.equal(
		(await fx.db.query("select id from contract_date_warning")).rowCount,
		0,
	);
});
