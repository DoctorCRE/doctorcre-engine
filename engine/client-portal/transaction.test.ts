import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { sql } from "kysely";
import { copyTest } from "../test-copy.ts";
import { portalTransaction } from "./transaction.ts";

test("portalTransaction scopes the selected role and session to the callback and rolls back failed saves", async (t) => {
	const { db, setup, cleanup, connectionString } = copyTest();
	t.after(cleanup);
	await setup();

	const url = new URL(connectionString);
	url.username = "engine_client_portal";
	url.password = "";
	const connection = url.href;
	const [party, email, deal] = [randomUUID(), randomUUID(), randomUUID()];
	const session = createHash("sha256").update(randomUUID()).digest("hex");
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${party}', 'person', 'Example Contact');
		insert into app_user (id, slug) values ('${party}', 'fixture_user');
		insert into party_email (id, party_id, address, label)
			values ('${email}', '${party}', 'fixture-contact@example.test', 'work');
		insert into role (slug, label) values ('client_contact', 'Client contact');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${party}');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${party}', 'client_contact');
		insert into portal_contact (party_id, email_id) values ('${party}', '${email}');
		insert into portal_enrollment (party_id, deal_id, deal_party_role, enrolled_by)
			values ('${party}', '${deal}', 'client_contact', '${party}');
		insert into portal_session (digest, kind, party_id, email_id, expires_at)
			values ('${session}', 'client', '${party}', '${email}', now() + interval '7 hours');
		commit;
	`);

	const aborted = new Error("abort portal save");
	await assert.rejects(
		portalTransaction(connection, "client", session, async (tx) => {
			assert.deepEqual(
				(
					await sql`select current_user as role, session_user as login, portal_session_party() as party`.execute(
						tx,
					)
				).rows,
				[{ role: "client_portal", login: "engine_client_portal", party }],
			);
			await tx
				.insertInto("portal_message_seen")
				.values({ deal_id: deal, party_id: party })
				.execute();
			throw aborted;
		}),
		aborted,
	);
	await portalTransaction(connection, "client", session, async (tx) => {
		assert.deepEqual(
			await tx.selectFrom("portal_message_seen").selectAll().execute(),
			[],
		);
	});
	await portalTransaction(connection, "client", null, async (tx) => {
		assert.deepEqual(
			await tx.selectFrom("portal_deals").selectAll().execute(),
			[],
		);
	});
	await portalTransaction(connection, "preview", session, async (tx) => {
		assert.deepEqual(
			(
				await sql`select current_user as role, current_setting('transaction_read_only') as read_only`.execute(
					tx,
				)
			).rows,
			[{ role: "client_portal_preview", read_only: "on" }],
		);
		assert.deepEqual(
			await tx.selectFrom("portal_deals").selectAll().execute(),
			[],
		);
	});
});
