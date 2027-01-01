import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { readOntologyCatalog } from "../../scripts/ontology-catalog.ts";
import { copyTest, readSchema } from "../test-copy.ts";
import { doorTest } from "../test-door.ts";
import { mailPreview } from "./first-time-senders.ts";

const { db, setup, cleanup, save } = doorTest();
const first = randomUUID();
const second = randomUUID();
const known = randomUUID();
const joe = { user: "first" };
const dell = { user: "second" };
const capture = (user = "first") => ({ job: "mail_capture", for_user: user });
const mailbox = {
	first: "first@firm.example.test",
	second: "second@firm.example.test",
};

before(async () => {
	await setup();
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${first}', 'person', 'First Partner'), ('${second}', 'person', 'Second Partner'),
			('${known}', 'person', 'Known Contact');
		insert into app_user (id, slug, is_account_partner) values ('${first}', 'first', true), ('${second}', 'second', true);
		insert into party_email (party_id, address, label) values
			('${first}', '${mailbox.first}', 'work'), ('${second}', '${mailbox.second}', 'work'),
			('${known}', 'known@example.test', 'work');
		insert into how_found (slug, label) values ('inbound', 'Inbound');
		insert into role (slug, label) values ('lead', 'Lead');
		insert into stage (role, slug, label) values ('lead', 'opportunity', 'Opportunity');
		commit;
	`);
});
after(cleanup);

type Mail = {
	sender: string;
	recipients?: readonly { address: string; kind: "to" | "cc" }[];
	body?: string;
	user?: "first" | "second";
};

function deliver({ sender, recipients, body = "Hello", user = "first" }: Mail) {
	const message_id = `${randomUUID()}@example.org`;
	return save(capture(user), "activities", {
		idempotency_key: randomUUID(),
		kind: "email",
		happened_at: "2026-05-01T12:00:00Z",
		email: {
			message_id,
			sender,
			sender_name: "Pat Example",
			recipients: recipients ?? [{ address: mailbox[user], kind: "to" }],
			subject: "Looking for clinic space",
			body,
		},
	}).then(([status, receipt]) => ({ status, receipt, message_id }));
}

const senders = (caller = joe) =>
	save(caller, "home/first-time-senders", {}, "GET");

async function filedRows(message_id: string) {
	const { rows } = await db.query(
		"select activity_id from email where message_id = $1",
		[message_id],
	);
	return rows;
}

test("a first-time sender is kept privately and files nothing", async () => {
	const sender = `new-${randomUUID()}@example.org`;
	const authored =
		"We are opening a second clinic and need about 3,000 square feet.";
	const { status, receipt, message_id } = await deliver({
		sender,
		body: `${authored}\n\nOn Monday someone wrote:\n> earlier text`,
	});
	assert.equal(status, 201, JSON.stringify(receipt));
	assert.partialDeepStrictEqual(receipt, {
		activity_id: null,
		about: [],
		first_time_sender: true,
	});
	assert.deepEqual(await filedRows(message_id), []);
	const [, feed] = await senders();
	assert.partialDeepStrictEqual(feed, {
		items: [
			{
				message_id,
				sender,
				sender_name: "Pat Example",
				subject: "Looking for clinic space",
				received_at: "2026-05-01T12:00:00.000Z",
			},
		],
	});
	const item = (feed.items as { message_id: string; preview: string }[]).find(
		(row) => row.message_id === message_id,
	);
	assert.match(item?.preview ?? "", /^We are opening a second clinic/);
});

for (const body of [
	"Just listed: 4,000 SF at 123 Main Street",
	"Dinner Friday at 45 Elm Street?",
]) {
	test(`a new street alone keeps first-time mail private: ${body}`, async () => {
		const { receipt, message_id } = await deliver({
			sender: `new-${randomUUID()}@example.org`,
			body,
		});
		assert.deepEqual(await filedRows(message_id), []);
		assert.equal(receipt.first_time_sender, true);
	});
}

test("the split authored text becomes the preview, flattened and cut to 280 characters", () => {
	assert.equal(mailPreview("  Hi,\n\n  there\t"), "Hi, there");
	const long = mailPreview("word ".repeat(100));
	assert.equal([...long].length, 280);
	assert.ok(long.endsWith("…"));
	assert.equal([...mailPreview("😀".repeat(300))].length, 280);
});

test("the other partner cannot read a partner's first-time senders", async () => {
	const { message_id } = await deliver({
		sender: `private-${randomUUID()}@example.org`,
	});
	const [status, feed] = await senders(dell);
	assert.equal(status, 200);
	assert.ok(
		!(feed.items as { message_id: string }[]).some(
			(row) => row.message_id === message_id,
		),
	);
	await db.query("begin");
	await db.query("set local role engine");
	await db.query(`set local engine.user_id = '${second}'`);
	const { rows } = await db.query(
		"select count(*)::int as visible from first_time_sender_email where message_id = $1",
		[message_id],
	);
	await db.query("rollback");
	assert.deepEqual(rows, [{ visible: 0 }]);
	const [refused] = await save(dell, "home/first-time-senders/not-ours", {
		idempotency_key: randomUUID(),
		message_id,
	});
	assert.equal(refused, 404);
});

test("unreviewed senders remain visible across Central midnight", async () => {
	const [, before] = await senders(dell);
	const fresh = before.count as number;
	const today = await deliver({
		sender: `today-${randomUUID()}@example.org`,
		user: "second",
	});
	const late = await deliver({
		sender: `late-${randomUUID()}@example.org`,
		user: "second",
	});
	const early = await deliver({
		sender: `early-${randomUUID()}@example.org`,
		user: "second",
	});
	await db.query(
		`update first_time_sender_email set recorded_at = case message_id
			when $1 then ((now() at time zone 'America/Chicago')::date::timestamp at time zone 'America/Chicago') - interval '1 minute'
			when $2 then ((now() at time zone 'America/Chicago')::date::timestamp at time zone 'America/Chicago') + interval '1 minute'
		end where message_id in ($1, $2)`,
		[late.message_id, early.message_id],
	);
	const [, after] = await senders(dell);
	const shown = (after.items as { message_id: string }[]).map(
		(row) => row.message_id,
	);
	assert.equal(after.count, fresh + 3);
	assert.ok(shown.includes(today.message_id));
	assert.ok(shown.includes(early.message_id));
	assert.ok(shown.includes(late.message_id));
	const { rows } = await db.query<{ day: string }>(
		"select (now() at time zone 'America/Chicago')::date::text as day",
	);
	assert.equal(after.day, rows[0]?.day);
});

test("senders age out after seven Central days", async () => {
	await db.query(
		`update first_time_sender_email set recorded_at = recorded_at - interval '7 days'
		where mailbox_user_id = '${second}'`,
	);
	const [, feed] = await senders(dell);
	assert.partialDeepStrictEqual(feed, { count: 0, items: [] });
});

test("after Not ours that sender's mail no longer appears", async () => {
	const sender = `vendor-${randomUUID()}@example.org`;
	const one = await deliver({ sender });
	const two = await deliver({ sender });
	const [status, receipt] = await save(
		joe,
		"home/first-time-senders/not-ours",
		{
			idempotency_key: randomUUID(),
			message_id: one.message_id,
		},
	);
	assert.equal(status, 200, JSON.stringify(receipt));
	assert.deepEqual(receipt, {
		message_id: one.message_id,
		sender,
		state: "not_ours",
		party_id: null,
	});
	const later = await deliver({
		sender,
		body: "New listing at 123 Main Street",
	});
	assert.equal(later.status, 201);
	assert.deepEqual(await filedRows(later.message_id), []);
	const [, feed] = await senders();
	const shown = (feed.items as { sender: string }[]).map((row) => row.sender);
	assert.ok(!shown.includes(sender));
	const { rows } = await db.query(
		"select message_id, state from first_time_sender_email where sender = $1 order by message_id",
		[sender],
	);
	assert.deepEqual(
		rows.map((row) => row.state),
		["not_ours", "not_ours", "not_ours"],
	);
	assert.ok(rows.some((row) => row.message_id === two.message_id));
	const [again] = await save(joe, "home/first-time-senders/not-ours", {
		idempotency_key: randomUUID(),
		message_id: two.message_id,
	});
	assert.equal(again, 409);
});

test("Start a lead makes the sender a lead, and later mail files normally", async () => {
	const sender = `doctor-${randomUUID()}@example.org`;
	const { message_id } = await deliver({ sender });
	const [status, receipt] = await save(joe, "home/first-time-senders/lead", {
		idempotency_key: randomUUID(),
		message_id,
		name: "  Pat Example  ",
	});
	assert.equal(status, 201, JSON.stringify(receipt));
	assert.partialDeepStrictEqual(receipt, { message_id, sender, state: "kept" });
	const party = receipt.party_id as string;
	const { rows } = await db.query(
		`select p.name, p.how_found, r.stage, e.address from party p
		join party_role r on r.party_id = p.id and r.role = 'lead'
		join party_email e on e.party_id = p.id where p.id = $1`,
		[party],
	);
	assert.deepEqual(rows, [
		{
			name: "Pat Example",
			how_found: "inbound",
			stage: "opportunity",
			address: sender,
		},
	]);
	const [, feed] = await senders();
	assert.ok(
		!(feed.items as { sender: string }[]).some((row) => row.sender === sender),
	);
	const [decided] = await save(joe, "home/first-time-senders/not-ours", {
		idempotency_key: randomUUID(),
		message_id,
	});
	assert.equal(decided, 409, "a kept email cannot be marked Not ours");
	const later = await deliver({ sender });
	assert.equal(later.status, 201);
	assert.equal(typeof later.receipt.activity_id, "string");
	assert.deepEqual(later.receipt.about, [{ party_id: party }]);
	assert.equal(later.receipt.first_time_sender, undefined);
});

test("Start a lead is refused when the address already belongs to a contact", async () => {
	const sender = `twice-${randomUUID()}@example.org`;
	const { message_id } = await deliver({ sender });
	await db.query(
		`begin; set local engine.job = 'old_system';
		insert into party_email (party_id, address, label) values ('${known}', '${sender}', 'work'); commit;`,
	);
	const [status, refusal] = await save(joe, "home/first-time-senders/lead", {
		idempotency_key: randomUUID(),
		message_id,
		name: "Pat Example",
	});
	assert.equal(status, 409);
	assert.partialDeepStrictEqual(refusal, {
		error: "sender_known",
		party_id: known,
	});
});

for (const [name, mail] of [
	["a no-reply sender", { sender: "no-reply@clinic-news.example.test" }],
	["a newsletter platform", { sender: "editor@example.substack.com" }],
	["a campaign subdomain", { sender: "hello@news.example.test" }],
	[
		"a security gateway quarantine digest",
		{ sender: "notice@example.barracudanetworks.com" },
	],
	["a hosted mail filter notice", { sender: "notice@example.mimecast.com" }],
	["a quarantine notice", { sender: "quarantine@example.test" }],
	["a system digest", { sender: "salesforceadmin@example.test" }],
	["a campaign", { sender: "emails@pro.example.test" }],
	["a listing blast", { sender: "eblasts@example.test" }],
	["a search alert", { sender: "updates@search.example.test" }],
	["a spam digest", { sender: "digest@example.test" }],
	[
		"mail that does not address the partner",
		{
			sender: "list-member@example.test",
			recipients: [{ address: "list@example.test", kind: "to" as const }],
		},
	],
	["a blind copy", { sender: "blind@example.test", recipients: [] }],
	[
		"a blind-copied listing",
		{
			sender: "listing@example.test",
			recipients: [],
			body: "Just listed at 123 Main Street",
		},
	],
] as const) {
	test(`bulk mail stays off the line: ${name}`, async () => {
		const { status, receipt, message_id } = await deliver(mail);
		assert.equal(status, 422, JSON.stringify(receipt));
		assert.equal(receipt.error, "about_nothing");
		const { rows } = await db.query(
			"select from first_time_sender_email where message_id = $1",
			[message_id],
		);
		assert.equal(rows.length, 0);
	});
}

test("a partner's own mail to a stranger is not a first-time sender", async () => {
	const { receipt, message_id } = await deliver({
		sender: mailbox.first,
		recipients: [
			{ address: `stranger-${randomUUID()}@example.org`, kind: "to" },
		],
	});
	assert.equal(receipt.first_time_sender, undefined);
	const { rows } = await db.query(
		"select from first_time_sender_email where message_id = $1",
		[message_id],
	);
	assert.equal(rows.length, 0);
});

test("the migration replays with the fresh table, policies, grants and indexes", async (t) => {
	const legacy = copyTest();
	await legacy.setup();
	t.after(legacy.cleanup);
	await legacy.db.query("set search_path=pg_catalog");
	const describe = async () => ({
		catalog: (await readOntologyCatalog(legacy.db)).filter(({ object }) =>
			object.startsWith("next.first_time_sender_email"),
		),
		indexes: (
			await legacy.db.query(
				"select indexdef from pg_indexes where schemaname='next' and tablename='first_time_sender_email' order by indexname",
			)
		).rows,
	});
	const fresh = await describe();
	assert.ok(fresh.catalog.length);
	await legacy.db.query("drop table next.first_time_sender_email");
	const migration = await readSchema("add-first-time-senders.sql");
	await legacy.db.query(migration);
	await legacy.db.query(migration);
	assert.deepEqual(await describe(), fresh);
});
