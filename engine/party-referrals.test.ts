import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { copyTest } from "./test-copy.ts";

const { db, setup, cleanup } = copyTest();
before(setup);
after(cleanup);

test("party referrals require a different party and a recorded referral source", async () => {
	const [client, referrer] = Array.from({ length: 2 }, randomUUID);
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into how_found values ('referral', 'Referral'), ('inbound', 'Inbound');
		insert into party (id, kind, name, how_found) values
			('${client}', 'person', 'Example Client', 'referral'),
			('${referrer}', 'person', 'Example Referrer', null);
		commit;
	`);
	for (const [party, source, rule] of [
		[client, "referral", "party_referred_by_not_self"],
		[referrer, "inbound", "party_referred_by_has_referral_source"],
		[referrer, null, "party_referred_by_has_referral_source"],
	] as const) {
		await db.query("begin; set local engine.job = 'old_system'");
		try {
			await assert.rejects(
				db.query(
					"update party set how_found = $1, referred_by_party_id = $2 where id = $3",
					[source, party, client],
				),
				{ constraint: rule },
			);
		} finally {
			await db.query("rollback");
		}
	}
});

test("party merges repoint clients, preserve valid referral sources and remove mutual self-links", async () => {
	const [source, duplicate, survivor, client, mutual] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
	] as const;
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into how_found values ('referral', 'Referral') on conflict do nothing;
		insert into party (id, kind, name, how_found) values
			('${source}', 'person', 'Example Source', null),
			('${duplicate}', 'person', 'Example Duplicate', 'referral'),
			('${survivor}', 'person', 'Example Survivor', null),
			('${client}', 'person', 'Example Client', 'referral'),
			('${mutual}', 'person', 'Example Mutual Referrer', 'referral');
		update party set referred_by_party_id = '${source}' where id = '${duplicate}';
		update party set referred_by_party_id = '${duplicate}' where id = '${client}';
		select merge_party('${duplicate}', '${survivor}');
		commit;
	`);
	const referrer = async (id: string) =>
		(
			await db.query(
				"select how_found, referred_by_party_id from party where id = $1",
				[id],
			)
		).rows[0];
	assert.deepEqual(await referrer(survivor), {
		how_found: "referral",
		referred_by_party_id: source,
	});
	assert.deepEqual(await referrer(client), {
		how_found: "referral",
		referred_by_party_id: survivor,
	});
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		update party set referred_by_party_id = '${survivor}' where id = '${mutual}';
		update party set referred_by_party_id = '${mutual}' where id = '${survivor}';
		select merge_party('${mutual}', '${survivor}');
		commit;
	`);
	assert.deepEqual(await referrer(survivor), {
		how_found: "referral",
		referred_by_party_id: null,
	});
});
