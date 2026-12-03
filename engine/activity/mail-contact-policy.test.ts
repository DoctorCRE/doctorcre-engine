import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup, save } = doorTest();

before(setup);
after(cleanup);

test("mail capture blocks a legacy recipient after a blank-reason hold is reconciled", async () => {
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
		values ('do_not_contact', 'Example hold', false, 10);
		insert into public.party (id, kind, name, email, contact_state, contact_state_reason, created_by, updated_by)
		values ('${recipient}', 'person', 'Example Recipient', '${email}', 'do_not_contact', ' ', '${partner}', '${partner}');
		${copy}`);
	const report = await db.query("select * from not_copied where old_id = $1", [
		recipient,
	]);
	await db.query("commit");
	assert.deepEqual(report.rows, [
		{
			old_id: recipient,
			field: "contact_state",
			value: "do_not_contact",
			reason: "do not contact without a reason",
		},
	]);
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
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into next.do_not_contact (party_id, reason)
		values ('${recipient}', 'Example recipient asked to stop');
		commit;`);
	assert.deepEqual(await save(caller, route, input), [
		200,
		{ recipients: [{ email, blocked: true }] },
	]);
});
