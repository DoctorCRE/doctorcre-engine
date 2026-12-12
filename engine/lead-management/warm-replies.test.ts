import assert from "node:assert/strict";
import { test } from "node:test";
import { nextPartnerRead } from "../next-connection.ts";
import { copyTest } from "../test-copy.ts";
import { partnerWarmReplies } from "./warm-replies.ts";

const owner = "00000000-0000-4000-8000-000000000231";
const other = "00000000-0000-4000-8000-000000000232";
const party = "00000000-0000-4000-8000-000000000233";
const sequence = "00000000-0000-4000-8000-000000000234";

test("receipt activity at or before the reply leaves the owner's card visible", async (t) => {
	const database = copyTest();
	t.after(database.cleanup);
	await database.setup();
	await database.db.query(`
		set engine.job = 'lead_outreach';
		insert into party (id, name, kind) values
			('${owner}', 'Example Partner', 'person'), ('${other}', 'Other Partner', 'person'), ('${party}', 'Example Replier', 'person');
		insert into app_user (id, slug, is_account_partner) values
			('${owner}', 'example_partner', true), ('${other}', 'other_partner', true);
		insert into lead_sequence (id, slug, name, play_category) values ('${sequence}', 'warm-example', 'Example Sequence', 'associate');
		with enrollment as (
			insert into lead_sequence_enrollment (sequence_id, party_id, owner_user_id, recipient_email, batch_id, status, stopped_at)
			values ('${sequence}', '${party}', '${owner}', 'replier@example.test', gen_random_uuid(), 'stopped_reply', '2026-12-10T12:00Z')
			returning id
		)
		insert into lead_outreach_send (enrollment_id, step_order, owner_user_id, recipient_email, subject, body,
			scheduled_for, status, body_sha256, sent_at, sent_item_id)
		select id, 1, '${owner}', 'replier@example.test', 'Example', 'Example', '2026-12-10T11:00Z',
			'sent', repeat('a', 64), '2026-12-10T12:00Z', 'example-sent' from enrollment;
		with contact as (
			insert into activity (kind, happened_at, from_party_id, summary) values
				('note', '2026-12-10T12:00Z', '${owner}', 'Outreach email sent: Example'),
				('note', '2026-12-10T13:00Z', '${other}', 'Other partner followed up') returning id
		)
		insert into activity_about (activity_id, party_id) select id, '${party}' from contact;
	`);
	const read = (slug: string, userId: string) =>
		nextPartnerRead(database.connectionString, slug, (tx) =>
			partnerWarmReplies(tx, userId, 10, "2026-12-11T12:00:00Z"),
		);
	const replies = await read("example_partner", owner);
	assert.equal(replies.length, 1);
	assert.partialDeepStrictEqual(replies[0], {
		party_id: party,
		touch: 1,
		open_url: `/leads/${party}`,
	});
	assert.deepEqual(await read("other_partner", other), []);
	await database.db.query(`
		set engine.job = '';
		set engine.user_id = '${owner}';
		with contact as (
			insert into activity (kind, happened_at, from_party_id, summary)
			values ('note', '2026-12-10T14:00Z', '${owner}', 'Followed up') returning id
		)
		insert into activity_about (activity_id, party_id) select id, '${party}' from contact
	`);
	assert.deepEqual(await read("example_partner", owner), []);
});
