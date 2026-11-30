import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { senderLabel } from "../home-email-thread.ts";
import { nextPartnerRead } from "../next-connection.ts";
import { asText } from "../reader.ts";
import { doorTest } from "../test-door.ts";
import { dealEmailSummary } from "./side-panel-comm.ts";

const { db, readerUrl, setup, cleanup, request } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const alex = id(1);
const casey = id(2);
const deal = id(3);
const first = id(4);
const second = id(5);
const noText = id(6);
const unclaimed = id(7);

before(async () => {
	await setup();
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${alex}', 'person', 'Alex Example'), ('${casey}', 'person', 'Casey Example');
		insert into app_user (id, slug) values ('${alex}', 'alex'), ('${casey}', 'casey');
		insert into deal_kind (slug, label) values ('lease', 'Lease');
		insert into deal (id, name, kind, owner_user_id)
			values ('${deal}', 'Example Suite', 'lease', '${alex}');
		insert into activity (id, kind, happened_at) values
			('${first}', 'email', '2026-01-10T16:00:00Z'),
			('${second}', 'email', '2026-01-11T16:00:00Z'),
			('${noText}', 'email', '2026-01-12T16:00:00Z'),
			('${unclaimed}', 'email', '2026-01-13T16:00:00Z');
		insert into email (activity_id, message_id, sender, sender_name, subject, body) values
			('${first}', 'first@example.test', 'pat@example.test', 'Pat Example', 'Tour times', 'Example body one'),
			('${second}', 'second@example.test', 'sam@example.test', null, 'Sample plan', 'Example body two'),
			('${noText}', 'third@example.test', 'sam@example.test', null, 'Plan received', 'Example body three'),
			('${unclaimed}', 'fourth@example.test', 'sam@example.test', null, 'Sample update', 'Example body four');
		insert into activity_about (activity_id, deal_id)
			select activity_id, '${deal}' from email;
		insert into email_mailbox (activity_id, user_id) values
			('${first}', '${alex}'), ('${second}', '${casey}'), ('${noText}', '${alex}');
		insert into email_summary (activity_id, source_activity_id, source_hash, generator_version, status, text, provenance, recorded_at)
			values ('${first}', '${first}', 'sha256:' || repeat('a', 64), 'example.v1', 'available',
				'Older tour times.', '{}', '2026-01-10'),
			('${first}', '${first}', 'sha256:' || repeat('b', 64), 'example.v1', 'available',
				'Pat offered two times.', '{}', '2026-01-11'),
			('${second}', '${second}', 'sha256:' || repeat('c', 64), 'example.v1', 'available',
				'Sam sent a plan.', '{}', '2026-01-12'),
			('${unclaimed}', '${unclaimed}', 'sha256:' || repeat('d', 64), 'example.v1', 'available',
				'Sam sent an update.', '{}', '2026-01-13');
		commit;`);
});

after(async () => {
	await db.query("rollback");
	await cleanup();
});

const metadata = [
	{
		activity_id: unclaimed,
		kind: "email",
		sender: "sam@example.test",
		sender_name: null,
		happened_at: "2026-01-13T16:00:00+00:00",
		subject: "Sample update",
	},
	{
		activity_id: noText,
		kind: "email",
		sender: "sam@example.test",
		sender_name: null,
		happened_at: "2026-01-12T16:00:00+00:00",
		subject: "Plan received",
	},
	{
		activity_id: second,
		kind: "email",
		sender: "sam@example.test",
		sender_name: null,
		happened_at: "2026-01-11T16:00:00+00:00",
		subject: "Sample plan",
	},
	{
		activity_id: first,
		kind: "email",
		sender: "pat@example.test",
		sender_name: "Pat Example",
		happened_at: "2026-01-10T16:00:00+00:00",
		subject: "Tour times",
	},
];

function filedEmailProjection(partner: string, attributed = true) {
	return nextPartnerRead(readerUrl, partner, async (tx, viewer) => {
		assert.ok(viewer);
		return tx
			.selectFrom("activity_about as ab")
			.innerJoin("activity as a", "a.id", "ab.activity_id")
			.innerJoin("email as e", "e.activity_id", "a.id")
			.where("ab.deal_id", "=", deal)
			.select(["e.activity_id", "a.kind", "e.sender", "e.subject"])
			.select((eb) => [
				senderLabel("e", false).as("sender_name"),
				asText(eb.ref("a.happened_at")).as("happened_at"),
				dealEmailSummary(
					eb.ref("e.activity_id"),
					attributed ? viewer : undefined,
				).as("summary"),
			])
			.orderBy("a.happened_at", "desc")
			.execute();
	});
}

test("both partners keep filed email metadata and see current text only in their mailbox", async () => {
	for (const { partner, allowed, summary } of [
		{ partner: "alex", allowed: first, summary: "Pat offered two times." },
		{ partner: "casey", allowed: second, summary: "Sam sent a plan." },
	]) {
		assert.deepEqual(
			await filedEmailProjection(partner),
			metadata.map((email) => ({
				...email,
				summary: email.activity_id === allowed ? summary : null,
			})),
		);
	}
});

test("a read without an attributed viewer has no saved text", async () => {
	assert.deepEqual(
		await filedEmailProjection("alex", false),
		metadata.map((email) => ({ ...email, summary: null })),
	);
});

test("the signed-in deal read refuses an unrecognized viewer", async () => {
	const response = await request(
		{ user: "example-outsider" },
		`deals/${deal}`,
		{ method: "GET" },
		{ DEALS_READ_SCHEMA: "next" },
	);
	assert.equal(response.status, 422);
	const body = await response.json();
	assert.ok(body && typeof body === "object" && "error" in body);
	assert.equal(body.error, "unauthenticated");
});
