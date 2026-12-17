import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { sql } from "kysely";
import { connect } from "../reader.ts";
import { copyTest } from "../test-copy.ts";
import { boardUnansweredSql } from "./next-board.ts";

const options = { seed: 20261205, numRuns: 25 };
const day = 86_400_000;
const monday = Date.UTC(2026, 0, 5);
const deal = "00000000-0000-4000-8000-000000000001";
const sender = "00000000-0000-4000-8000-000000000002";
const email = "00000000-0000-4000-8000-000000000003";

test("unanswered deal mail falls due two working days after its Chicago date", async (t) => {
	const { db, connectionString, setup, cleanup } = copyTest();
	await setup();
	t.after(cleanup);
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into role values ('client_contact', 'Client contact');
		insert into party (id, kind, name) values ('${sender}', 'person', 'Example Contact');
		insert into app_user (id, slug) values ('${sender}', 'example-owner');
		insert into party_email (party_id, address, label, is_primary)
			values ('${sender}', 'contact@example.test', 'work', true);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Lease', '${sender}');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${sender}', 'client_contact');
		insert into activity (id, kind, happened_at) values ('${email}', 'email', '2026-01-05T12:00:00Z');
		insert into email (activity_id, message_id, sender, subject, body)
			values ('${email}', 'message@example.test', 'contact@example.test', 'Example tour', 'Can we tour the site?');
		insert into activity_about (activity_id, deal_id) values ('${email}', '${deal}');
		insert into email_mailbox values ('${email}', '${sender}');
		commit;
	`);
	const query = connect(connectionString);
	try {
		await query.transaction().execute(async (tx) => {
			await sql`set local search_path = next`.execute(tx);
			await fc.assert(
				fc.asyncProperty(
					fc.integer({ min: 0, max: 51 }),
					fc.constantFrom(
						[0, 2],
						[1, 2],
						[2, 2],
						[3, 4],
						[4, 4],
						[5, 3],
						[6, 2],
					),
					async (weeks, [weekday, dueIn]) => {
						const sentOn = monday + (weeks * 7 + weekday) * day;
						const happenedAt = new Date(sentOn + 28 * 3_600_000).toISOString();
						const due = new Date(sentOn + dueIn * day)
							.toISOString()
							.slice(0, 10);
						const { rows } = await sql<{ due: string }>`
							with board_activities (deal_id, id, happened_at, kind) as (
								values (${deal}::uuid, ${email}::uuid, ${happenedAt}::timestamptz, 'email')
							),
							board_active_open (deal_id) as (
								values (${deal}::uuid)
							)
							select due::text from ${boardUnansweredSql} waiting
						`.execute(tx);
						assert.deepEqual(rows, [{ due }]);
					},
				),
				options,
			);
		});
	} finally {
		await query.destroy();
	}
});
