import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { doorTest } from "../test-door.ts";

const { db, setup, cleanup, request } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const joe = { user: "joe" };
const dell = { user: "dell" };
const vendor = id(10);
const otherVendor = id(11);
const mergedVendor = id(12);
const deletedVendor = id(13);
const nonVendor = id(14);
const inbound = id(20);
const reply = id(21);
const foreign = id(22);
const call = id(23);

before(async () => {
	await setup();
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${id(1)}', 'person', 'Example Joe'), ('${id(2)}', 'person', 'Example Dell'),
			('${vendor}', 'company', 'Example Surveyor'), ('${otherVendor}', 'company', 'Example Builder'),
			('${deletedVendor}', 'company', 'Example Deleted Vendor'), ('${nonVendor}', 'company', 'Example Tenant');
		insert into app_user (id, slug, is_account_partner) values ('${id(1)}', 'joe', true), ('${id(2)}', 'dell', true);
		insert into role (slug, label) values ('vendor', 'Vendor');
		insert into party_role (party_id, role) values
			('${vendor}', 'vendor'), ('${otherVendor}', 'vendor'), ('${deletedVendor}', 'vendor');
		insert into merged_party (id, survivor_id) values ('${mergedVendor}', '${vendor}');
		delete from party_role where party_id = '${deletedVendor}';
		delete from party where id = '${deletedVendor}';
		insert into activity (id, kind, happened_at, from_party_id) values
			('${inbound}', 'email', '2026-11-02T15:00:00Z', '${vendor}'),
			('${reply}', 'email', '2026-11-03T15:00:00Z', '${id(1)}'),
			('${foreign}', 'email', '2026-11-04T15:00:00Z', '${otherVendor}'),
			('${call}', 'call', '2026-11-05T15:00:00Z', '${vendor}');
		insert into email (activity_id, message_id, conversation_id, sender, sender_name, subject, body, authored, history) values
			('${inbound}', 'survey@example.test', 'survey thread', 'vendor@example.test', 'Example Surveyor',
				'Survey', 'Can you review the survey?', null, null),
			('${reply}', 'review@example.test', 'survey thread', 'joe@example.test', 'Example Joe',
				'Re: Survey', E'I reviewed the survey.\\n\\nCan you review the survey?',
				'I reviewed the survey.', 'Can you review the survey?'),
			('${foreign}', 'build@example.test', null, 'builder@example.test', 'Example Builder',
				'Build', 'Here is the estimate.', null, null);
		insert into email_mailbox (activity_id, user_id) values
			('${inbound}', '${id(1)}'), ('${reply}', '${id(1)}'), ('${foreign}', '${id(1)}'),
			('${inbound}', '${id(2)}');
		insert into activity_about (activity_id, party_id) values
			('${inbound}', '${nonVendor}'), ('${reply}', '${vendor}'),
			('${reply}', '${nonVendor}'), ('${foreign}', '${otherVendor}');
		insert into activity (kind, happened_at, from_party_id)
		select 'call', day, '${vendor}'
		from generate_series('2026-11-06'::date, '2026-11-26'::date, interval '1 day') as day;
		commit;`);
});

after(async () => {
	await db.query("rollback");
	await cleanup();
});

const path = (vendorId: string, activityId: string) =>
	`vendors/${vendorId}/emails/${activityId}`;

test("both ways of filing open a vendor's full mailbox thread beyond the latest 20 activities", async () => {
	for (const email of [inbound, reply]) {
		const response = await request(joe, path(vendor, email), {});
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), {
			subject: email === inbound ? "Survey" : "Re: Survey",
			thread: [
				{
					activity_id: inbound,
					sender_name: "Example Surveyor",
					happened_at: "2026-11-02T15:00:00.000Z",
					body: "Can you review the survey?",
					folded: null,
				},
				{
					activity_id: reply,
					sender_name: "Example Joe",
					happened_at: "2026-11-03T15:00:00.000Z",
					body: "I reviewed the survey.",
					folded: "Can you review the survey?",
				},
			],
		});
	}
});

test("a partner without the filed source in their mailbox sees an empty thread", async () => {
	const response = await request(dell, path(vendor, reply), {});
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { thread: [] });
});

test("a partner with the source in their mailbox sees only their copies", async () => {
	const response = await request(dell, path(vendor, inbound), {});
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), {
		subject: "Survey",
		thread: [
			{
				activity_id: inbound,
				sender_name: "Example Surveyor",
				happened_at: "2026-11-02T15:00:00.000Z",
				body: "Can you review the survey?",
				folded: null,
			},
		],
	});
});

for (const [reason, vendorId, email] of [
	["an email filed elsewhere", vendor, foreign],
	["a call", vendor, call],
	["an unknown vendor", id(99), reply],
	["a merged vendor", mergedVendor, reply],
	["a deleted vendor", deletedVendor, reply],
	["a party without a vendor role", nonVendor, reply],
	["a malformed vendor ID", "not-a-uuid", reply],
	["a malformed email ID", vendor, "not-a-uuid"],
] satisfies [string, string, string][]) {
	test(`${reason} returns not found for the vendor email read`, async () => {
		const response = await request(joe, path(vendorId, email), {});
		assert.equal(response.status, 404);
		assert.partialDeepStrictEqual(await response.json(), {
			error: "not_found",
		});
	});
}

test("a vendor email cannot be read without a signed-in session", async () => {
	const response = await request(joe, path(vendor, reply), {
		headers: { Cookie: "" },
	});
	assert.equal(response.status, 401);
});
