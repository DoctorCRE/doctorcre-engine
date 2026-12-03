import assert from "node:assert/strict";
import { test } from "node:test";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";

for (const { state, reason } of [
	{ state: "do_not_contact", reason: " " },
	{ state: "do_not_contact", reason: null },
	{ state: "paused", reason: null },
]) {
	test(`mail capture blocks a legacy ${state} recipient after a ${reason === null ? "NULL" : "blank"} reason is reconciled`, async (t) => {
		const { db, setup, cleanup, save } = doorTest();
		await setup();
		t.after(cleanup);

		const partner = "00000000-0000-4000-8000-000000000001";
		const recipient = "00000000-0000-4000-8000-000000000002";
		const email = "held-recipient@example.test";
		const caller = { job: "mail_capture", for_user: "example-partner" };
		const input = { emails: [email] };
		const route = "/jobs/mail-contact-policy";
		const copy = await readSchema("copy-parties.sql");
		await db.query(`begin;
			insert into public.actor (id, slug, kind, display_name)
			values ('${partner}', 'example-partner', 'human', 'Example Partner');
			insert into public.contact_state (slug, label, contactable, sort)
			values ('do_not_contact', 'Example stop', false, 10), ('paused', 'Example pause', false, 20);`);
		const {
			rows: [legacy],
		} = await db.query<{ until: string | null }>(
			`insert into public.party (id, kind, name, email, contact_state, contact_state_reason, contact_state_until, created_by, updated_by)
			values ($1, 'person', 'Example Recipient', $2, $3, $4, case when $3 = 'paused' then current_date + 30 end, $5, $5)
			returning contact_state_until::text as until`,
			[recipient, email, state, reason, partner],
		);
		assert.ok(legacy);
		await db.query(copy);
		const report = await db.query(
			"select * from not_copied where old_id = $1",
			[recipient],
		);
		await db.query("commit");
		assert.deepEqual(
			(
				await db.query(
					"select address from next.party_email where party_id = $1",
					[recipient],
				)
			).rows,
			[{ address: email }],
		);
		assert.deepEqual(await save(caller, route, input), [
			200,
			{ recipients: [{ email, blocked: false }] },
		]);
		assert.deepEqual(report.rows, [
			{
				old_id: recipient,
				field: "contact_state",
				value: legacy.until ? `${state} until ${legacy.until}` : state,
				reason: "do not contact without a reason",
			},
		]);
		await db.query("begin; set local engine.job = 'old_system';");
		await db.query(
			`insert into next.do_not_contact (party_id, reason, until_date)
			values ($1, 'Example recipient asked to stop', $2)`,
			[recipient, legacy.until],
		);
		await db.query("commit");
		assert.deepEqual(await save(caller, route, input), [
			200,
			{ recipients: [{ email, blocked: true }] },
		]);
	});
}
