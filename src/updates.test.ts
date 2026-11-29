import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { isArguments } from "./save-door.ts";
import { doorTest } from "./test-door.ts";

const { db, setup, cleanup, request, save } = doorTest();
const owner = randomUUID();
const other = randomUUID();
const deal = randomUUID();
const alex = { user: "joe" };
const blair = { user: "dell" };
const older = randomUUID();
const newer = randomUUID();
const read = randomUUID();
const dropped = randomUUID();
const theirs = randomUUID();
const atMidnight = randomUUID();
const shared = randomUUID();
const previousDay = randomUUID();
const nextDay = randomUUID();
const filedByPartner = randomUUID();
const copied = randomUUID();
const note = randomUUID();

before(async () => {
	await setup();
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values ('${owner}', 'person', 'Alex Example'), ('${other}', 'person', 'Blair Example');
		insert into app_user (id, slug) values ('${owner}', '${alex.user}'), ('${other}', '${blair.user}');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Dental', '${owner}');
		insert into home_update (id, user_id, deal_id, what, checklist_item_ref, due_on, created_at, read_at) values
			('${older}', '${owner}', '${deal}', 'Review the survey', 'survey/item', '2001-02-01', '2001-01-01T15:00Z', null),
			('${newer}', '${owner}', '${deal}', 'Sign the lease', 'lease/item', '2001-02-02', '2001-01-03T15:00Z', null),
			('${read}', '${owner}', '${deal}', 'Order the keys', 'keys/item', '2001-02-03', '2001-01-02T15:00Z', '2001-01-02T16:00Z'),
			('${dropped}', '${owner}', '${deal}', 'Old reminder', 'old/item', '2001-02-04', '2001-01-04T15:00Z', null),
			('${theirs}', '${other}', '${deal}', 'Not for Alex', 'other/item', '2001-02-05', '2001-01-05T15:00Z', null);
		insert into home_mark (user_id, home_update_id, disposition, drop_reason)
			values ('${owner}', '${dropped}', 'dropped', 'Handled elsewhere');
		insert into activity (id, kind, happened_at)
		select id, 'email', '2026-03-01T15:00Z'
		from unnest(array['${atMidnight}', '${shared}', '${previousDay}', '${nextDay}', '${filedByPartner}', '${copied}']::uuid[]) id;
		insert into email (activity_id, message_id, sender, sender_name, subject, body)
		select id, id::text, 'sender@example.test', 'Casey Example', 'Survey', 'Survey attached.'
		from activity where kind = 'email';
		insert into email_mailbox (activity_id, user_id)
		select activity_id, '${owner}' from email;
		insert into email_mailbox (activity_id, user_id) values ('${shared}', '${other}');
		insert into activity_about (activity_id, party_id)
		select activity_id, '${owner}' from email;
		insert into activity_about (activity_id, deal_id) values ('${copied}', '${deal}');
		select set_config('engine.job', '', true), set_config('engine.user_id', '${owner}', true);
		insert into activity_about (activity_id, deal_id) values ('${filedByPartner}', '${deal}');
		select set_config('engine.job', 'mail_capture', true);
		insert into activity (id, kind, happened_at) values ('${note}', 'note', '2026-03-01T15:00Z');
		insert into activity_about (activity_id, deal_id)
		select id, '${deal}' from unnest(array['${atMidnight}', '${shared}', '${previousDay}', '${nextDay}', '${note}']::uuid[]) id;
		set constraints all immediate;
		alter table change disable trigger stamp_change;
		update change c set changed_at = f.filed_at::timestamptz
		from (values
			('${previousDay}', '2026-03-08T05:59:59.999999Z'),
			('${atMidnight}', '2026-03-08T06:00:00Z'),
			('${shared}', '2026-03-09T04:59:59.999999Z'),
			('${nextDay}', '2026-03-09T05:00:00Z'),
			('${filedByPartner}', '2026-03-08T15:00:00Z'),
			('${copied}', '2026-03-08T15:00:00Z'),
			('${note}', '2026-03-08T15:00:00Z')
		) f(activity_id, filed_at)
		where c.table_name = 'activity_about' and c.record ->> 'activity_id' = f.activity_id;
		alter table change enable trigger stamp_change;
		commit;`);
});
after(cleanup);

async function list(caller: typeof alex) {
	const response = await request(caller, "updates", { method: "GET" });
	assert.equal(response.status, 200);
	const body: unknown = await response.json();
	assert.ok(isArguments(body) && Array.isArray(body.updates));
	return {
		unread_count: body.unread_count,
		updates: body.updates.filter(isArguments),
	};
}

test("Updates lists the partner's own updates newest first with read state", async () => {
	const { unread_count, updates } = await list(alex);
	assert.equal(unread_count, 2);
	assert.deepEqual(
		updates.map(({ source_id, unseen, read_at }) => ({
			source_id,
			unseen,
			read_at,
		})),
		[
			{ source_id: newer, unseen: true, read_at: null },
			{ source_id: read, unseen: false, read_at: "2001-01-02T16:00:00.000Z" },
			{ source_id: older, unseen: true, read_at: null },
		],
	);
	assert.partialDeepStrictEqual(updates[0], {
		item_id: `notification:${newer}`,
		kind: "update",
		context_label: "Example Dental",
		open_url: `/deals?deal=${deal}`,
	});
	assert.match(String(updates[1]?.base_version), /:done$/);
	assert.deepEqual(
		(await list(blair)).updates.map((update) => update.source_id),
		[theirs],
	);
});

test("Automatic deal filings follow the selected Central day and the partner's mailbox", async () => {
	const path = "updates/filings?day=2026-03-08";
	const [status, answer] = await save(alex, path, {}, "GET");
	assert.equal(status, 200);
	assert.equal(answer.day, "2026-03-08");
	assert.ok(Array.isArray(answer.filings));
	const filings = answer.filings.filter(isArguments);
	assert.deepEqual(
		filings.map((filing) => filing.activity_id),
		[shared, atMidnight],
	);
	assert.partialDeepStrictEqual(filings[1], {
		filed_at: "2026-03-08T06:00:00.000Z",
		deal_id: deal,
		deal_name: "Example Dental",
		sender: "sender@example.test",
		sender_name: "Casey Example",
		subject: "Survey",
	});
	assert.match(String(filings[1]?.change_id), /^\d+$/);
	assert.equal(new Set(filings.map((filing) => filing.change_id)).size, 2);
	assert.deepEqual(await save(blair, path, {}, "GET"), [
		200,
		{ day: "2026-03-08", filings: [filings[0]] },
	]);
});

test("Filing review returns an empty valid day and refuses invalid days", async () => {
	assert.deepEqual(
		await save(alex, "updates/filings?day=2026-02-28", {}, "GET"),
		[200, { day: "2026-02-28", filings: [] }],
	);
	for (const query of [
		"",
		"?day=2026-02-29",
		"?day=0000-01-01",
		"?day=2026-03-08&day=2026-03-09",
	]) {
		const [status, answer] = await save(
			alex,
			`updates/filings${query}`,
			{},
			"GET",
		);
		assert.equal(status, 400);
		assert.partialDeepStrictEqual(answer, {
			error: "invalid_field_value",
			fields: ["day"],
		});
	}
});

test("Marking updates read is idempotent and keeps the first read time", async () => {
	const idempotency_key = randomUUID();
	const [status, answer] = await save(alex, "updates/read", {
		idempotency_key,
		update_ids: [older, read],
	});
	assert.equal(status, 200);
	assert.equal(answer.unread_count, 1);
	assert.ok(Array.isArray(answer.updates));
	const times = new Map(
		answer.updates.filter(isArguments).map((u) => [u.id, u.read_at]),
	);
	assert.equal(times.get(read), "2001-01-02T16:00:00.000Z");
	assert.ok(typeof times.get(older) === "string");

	const [, replay] = await save(alex, "updates/read", {
		idempotency_key,
		update_ids: [read, older],
	});
	assert.equal(replay.replayed, true);
	const [again, fresh] = await save(alex, "updates/read", {
		idempotency_key: randomUUID(),
		update_ids: [older],
	});
	assert.equal(again, 200);
	assert.deepEqual(fresh.updates, [{ id: older, read_at: times.get(older) }]);
	assert.equal((await list(alex)).unread_count, 1);
});

test("A partner cannot mark another partner's update read", async () => {
	const [status, answer] = await save(alex, "updates/read", {
		idempotency_key: randomUUID(),
		update_ids: [newer, theirs],
	});
	assert.equal(status, 404);
	assert.equal(answer.error, "not_found");
	const { rows } = await db.query(
		`select id from home_update where id in ('${newer}', '${theirs}') and read_at is not null`,
	);
	assert.deepEqual(rows, []);
	const [invalid] = await save(alex, "updates/read", {
		idempotency_key: randomUUID(),
		update_ids: [],
	});
	assert.equal(invalid, 400);
});
