import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { copyTest } from "../../test-copy.ts";
import { enrollContact } from "./sharing.ts";

test("SH-1 enrollment takes only the deal's client contacts and one mailbox per contact", async (t) => {
	const { db, setup, cleanup, connectionString } = copyTest();
	await setup();
	t.after(cleanup);
	const [owner, deal, contact, other, vendor, email, sharedOther, vendorEmail] =
		[
			randomUUID(),
			randomUUID(),
			randomUUID(),
			randomUUID(),
			randomUUID(),
			randomUUID(),
			randomUUID(),
			randomUUID(),
		];
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example Broker'), ('${contact}', 'person', 'Example Contact'),
			('${other}', 'person', 'Example Partner Contact'), ('${vendor}', 'person', 'Example Vendor');
		insert into app_user (id, slug) values ('${owner}', 'partner_a');
		insert into role (slug, label) values ('client_contact', 'Client contact'), ('vendor', 'Vendor');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${owner}');
		insert into deal_party (deal_id, party_id, role) values
			('${deal}', '${contact}', 'client_contact'), ('${deal}', '${other}', 'client_contact'),
			('${deal}', '${vendor}', 'vendor');
		insert into party_email (id, party_id, address, label) values
			('${email}', '${contact}', 'shared@example.test', 'work'),
			('${sharedOther}', '${other}', 'shared@example.test', 'work'),
			('${vendorEmail}', '${vendor}', 'vendor@example.test', 'work');
		commit;
	`);
	const stamp = { connection: connectionString, deal, user: owner };
	assert.equal(await enrollContact(stamp, vendor, vendorEmail), "not_found");
	assert.equal(await enrollContact(stamp, contact, vendorEmail), "not_found");
	assert.equal(await enrollContact(stamp, contact, email), "enrolled");
	assert.equal(await enrollContact(stamp, other, sharedOther), "mailbox_taken");
	const { rows } = await db.query(
		`select party_id, deal_party_role, enrolled_by from portal_enrollment where revoked_at is null`,
	);
	assert.deepEqual(rows, [
		{
			party_id: contact,
			deal_party_role: "client_contact",
			enrolled_by: owner,
		},
	]);
});
