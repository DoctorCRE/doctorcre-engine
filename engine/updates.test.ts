import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, test } from "node:test";
import { CompiledQuery, PostgresDriver } from "kysely";
import { readHomeUpdates } from "./home-inbox-reviews-updates.ts";
import { nextPartnerRead } from "./next-connection.ts";
import { isArguments } from "./save-door.ts";
import { workingDocTurn } from "./test-doc-skill-update.ts";
import { doorTest } from "./test-door.ts";

let fixture: ReturnType<typeof doorTest>;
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

beforeEach(async () => {
	fixture = doorTest();
	await fixture.setup();
	await fixture.db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values ('${owner}', 'person', 'Alex Example'), ('${other}', 'person', 'Blair Example');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', '${alex.user}', true), ('${other}', '${blair.user}', true);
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
afterEach(async () => {
	await fixture.db.query("rollback");
	await fixture.cleanup();
});

async function list(caller: typeof alex, query = "") {
	const response = await fixture.request(caller, `updates${query}`, {
		method: "GET",
	});
	assert.equal(response.status, 200);
	const body: unknown = await response.json();
	assert.ok(isArguments(body) && Array.isArray(body.updates));
	return {
		unread_count: body.unread_count,
		next_before: body.next_before,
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

test("The Updates badge uses the signed-in partner's full-feed unread count", async () => {
	for (const [partner, unread] of [
		[alex, 2],
		[blair, 1],
	] as const) {
		const { unread_count } = await list(partner);
		assert.equal(unread_count, unread);
		assert.deepEqual(await fixture.save(partner, "updates/count", {}, "GET"), [
			200,
			{ unread_count },
		]);
	}

	const [status] = await fixture.save(alex, "updates/read-all", {
		idempotency_key: randomUUID(),
	});
	assert.equal(status, 200);
	assert.equal((await list(alex)).unread_count, 0);
	assert.deepEqual(await fixture.save(alex, "updates/count", {}, "GET"), [
		200,
		{ unread_count: 0 },
	]);
	const signedOut = await fixture.request(alex, "updates/count", {
		method: "GET",
		headers: { Cookie: "" },
	});
	assert.equal(signedOut.status, 401);
});

type PlanNode = {
	"Node Type": string;
	"Actual Rows": number;
	"Actual Loops": number;
	"Shared Hit Blocks": number;
	"Shared Read Blocks": number;
	Output?: string[];
	Plans?: PlanNode[];
};

type UpdatesPlan = { "Execution Time": number; Plan: PlanNode };

function versionLookups(node: PlanNode): number[] {
	if (
		node["Node Type"] === "Aggregate" &&
		node.Output?.some((column) => /^max\(change(?:_\d+)?\.id\)$/.test(column))
	)
		return [node["Actual Loops"]];
	return (node.Plans ?? []).flatMap(versionLookups);
}

test("Updates reads history once for the page and the badge runs only the unread count", async (t) => {
	await fixture.db.query(`begin;
		set local engine.job = 'old_system';
		insert into home_update (user_id, deal_id, what)
		select '${owner}', '${deal}', 'Example update' from generate_series(1, 420);
		update home_update set what = 'Revised example update' where what = 'Example update';
		commit;
		analyze;`);

	const queries: CompiledQuery[] = [];
	const acquire = PostgresDriver.prototype.acquireConnection;
	const spy = t.mock.method(
		PostgresDriver.prototype,
		"acquireConnection",
		async function (this: PostgresDriver, ...args: Parameters<typeof acquire>) {
			const connection = await acquire.apply(this, args);
			const execute = connection.executeQuery.bind(connection);
			t.mock.method(
				connection,
				"executeQuery",
				(...args: Parameters<typeof execute>) => {
					queries.push(args[0]);
					return execute(...args);
				},
			);
			return connection;
		},
	);
	function readStatements() {
		const statements = queries.splice(0);
		const viewer = statements.findIndex(({ sql }) =>
			sql.includes("set_config('engine.user_id'"),
		);
		assert.ok(viewer >= 0);
		assert.equal(statements.at(-1)?.sql, "commit");
		return statements.slice(viewer + 1, -1);
	}

	const full = await list(alex);
	assert.equal(full.unread_count, 422);
	assert.equal(full.updates.length, 100);
	const feedStatements = readStatements();
	assert.equal(feedStatements.length, 2);
	assert.deepEqual(await fixture.save(alex, "updates/count", {}, "GET"), [
		200,
		{ unread_count: full.unread_count },
	]);
	const countStatements = readStatements();
	spy.mock.restore();
	assert.deepEqual(
		countStatements.map(({ sql, parameters }) => ({ sql, parameters })),
		feedStatements.slice(1).map(({ sql, parameters }) => ({ sql, parameters })),
	);

	const plans = await nextPartnerRead(
		fixture.readerUrl,
		alex.user,
		async (db) => {
			const plans: UpdatesPlan[] = [];
			for (const { sql, parameters } of [
				...feedStatements,
				...countStatements,
			]) {
				const { rows } = await db.executeQuery<{ "QUERY PLAN": UpdatesPlan[] }>(
					CompiledQuery.raw(
						`explain (analyze, buffers, timing off, verbose, format json) ${sql}`,
						[...parameters],
					),
				);
				const plan = rows[0]?.["QUERY PLAN"][0];
				assert.ok(plan);
				plans.push(plan);
			}
			return plans;
		},
	);
	const [feed, ...counts] = plans;
	assert.ok(feed);
	assert.equal(feed.Plan["Actual Rows"], 101);
	assert.deepEqual(versionLookups(feed.Plan), [1, 1]);
	for (const { Plan } of counts) {
		assert.equal(Plan["Node Type"], "Aggregate");
		assert.equal(Plan["Actual Rows"], 1);
		assert.deepEqual(versionLookups(Plan), []);
	}
	if (process.env.UPDATES_EXPLAIN === "1")
		t.diagnostic(
			JSON.stringify(
				plans.map(({ Plan, "Execution Time": executionMs }) => ({
					node: Plan["Node Type"],
					rows: Plan["Actual Rows"],
					sharedHits: Plan["Shared Hit Blocks"],
					sharedReads: Plan["Shared Read Blocks"],
					versionLookups: versionLookups(Plan),
					executionMs,
				})),
			),
		);
});

test("Automatic deal filings follow the selected Central day and the partner's mailbox", async () => {
	const path = "updates/filings?day=2026-03-08";
	const [status, answer] = await fixture.save(alex, path, {}, "GET");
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
	assert.deepEqual(await fixture.save(blair, path, {}, "GET"), [
		200,
		{
			day: "2026-03-08",
			checked_count: 0,
			total_count: 1,
			filings: [filings[0]],
		},
	]);
});

test("Filing review returns an empty valid day and refuses invalid days", async () => {
	assert.deepEqual(
		await fixture.save(alex, "updates/filings?day=2026-02-28", {}, "GET"),
		[200, { day: "2026-02-28", checked_count: 0, total_count: 0, filings: [] }],
	);
	for (const query of [
		"",
		"?day=2026-02-29",
		"?day=0000-01-01",
		"?day=2026-03-08&day=2026-03-09",
	]) {
		const [status, answer] = await fixture.save(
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
	const [status, answer] = await fixture.save(alex, "updates/read", {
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

	const [, replay] = await fixture.save(alex, "updates/read", {
		idempotency_key,
		update_ids: [read, older],
	});
	assert.equal(replay.replayed, true);
	const [again, fresh] = await fixture.save(alex, "updates/read", {
		idempotency_key: randomUUID(),
		update_ids: [older],
	});
	assert.equal(again, 200);
	assert.deepEqual(fresh.updates, [{ id: older, read_at: times.get(older) }]);
	assert.equal((await list(alex)).unread_count, 1);
});

test("A partner cannot mark another partner's update read", async () => {
	const [status, answer] = await fixture.save(alex, "updates/read", {
		idempotency_key: randomUUID(),
		update_ids: [newer, theirs],
	});
	assert.equal(status, 404);
	assert.equal(answer.error, "not_found");
	const { rows } = await fixture.db.query(
		`select id from home_update where id in ('${newer}', '${theirs}') and read_at is not null`,
	);
	assert.deepEqual(rows, []);
	const [invalid] = await fixture.save(alex, "updates/read", {
		idempotency_key: randomUUID(),
		update_ids: [],
	});
	assert.equal(invalid, 400);
});

test("Tour feedback pages across an exact timestamp tie and Mark all respects scope and cutoff", async () => {
	const building = randomUUID();
	const latest = randomUUID();
	const late = randomUUID();
	const attention = randomUUID();
	const unavailable = randomUUID();
	const held = randomUUID();
	const alreadyRead = randomUUID();
	const theirFeedback = randomUUID();
	await fixture.db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into property (id, address) values ('${building}', '100 Example Way');
		insert into home_update (user_id, deal_id, kind, what, created_at)
		select '${owner}', '${deal}', 'tour_feedback', 'Feedback', '2002-01-01T15:00:00.123456Z'
		from generate_series(1, 405);
		insert into home_update (id, user_id, deal_id, kind, what, property_id, created_at, read_at, held_until) values
			('${latest}', '${owner}', '${deal}', 'tour_feedback', 'Tour comments', '${building}', '2002-01-02T15:00Z', null, null),
			('${alreadyRead}', '${owner}', '${deal}', 'tour_feedback', 'Previously seen', null, '2002-01-02T15:00Z', '2002-01-02T16:00Z', null),
			('${unavailable}', '${owner}', '${deal}', 'tour_feedback', 'Dropped', null, '2002-01-02T15:00Z', null, null),
			('${held}', '${owner}', '${deal}', 'tour_feedback', 'Held', null, '2002-01-02T15:00Z', null, '2099-01-01T00:00Z'),
			('${late}', '${owner}', '${deal}', 'tour_feedback', 'After cutoff', null, '2099-01-01T00:00Z', null, null),
			('${attention}', '${owner}', '${deal}', 'update', 'Deal attention', null, '2002-01-03T15:00Z', null, null),
			('${theirFeedback}', '${other}', '${deal}', 'tour_feedback', 'Their feedback', null, '2002-01-02T15:00Z', '2002-01-02T16:00Z', null);
		update home_update set what = 'Revised tour comments' where id = '${latest}';
		insert into home_mark (user_id, home_update_id, disposition, drop_reason)
			values ('${owner}', '${unavailable}', 'dropped', 'Handled elsewhere');
		insert into home_mark (user_id, home_update_id, disposition, snoozed_until)
			values ('${owner}', '${latest}', 'snoozed', '2099-01-01T00:00Z');
		commit;`);

	const unpagedTourFeedback = (caller: typeof alex, unreadOnly: boolean) =>
		nextPartnerRead(fixture.readerUrl, caller.user, (db, userId) => {
			assert.ok(userId);
			return readHomeUpdates(db, userId, null, "updates", undefined, {
				kind: "tour_feedback",
				unreadOnly,
			});
		});
	const tab = "?tab=tour_feedback&unread_only=true";
	const first = await list(alex, tab);
	const expected = await unpagedTourFeedback(alex, true);
	assert.equal(expected.length, 407);
	let page = first;
	for (let offset = 0; offset < expected.length; offset += 100) {
		const chunk = expected.slice(offset, offset + 100);
		const last = chunk.at(-1);
		assert.ok(last);
		assert.deepEqual(page, {
			unread_count: 407,
			updates: chunk.map(({ page_time: _, ...row }) => row),
			next_before:
				offset + 100 < expected.length
					? `tour_feedback~unread~${last.page_time}~${last.source_id}`
					: null,
		});
		if (typeof page.next_before === "string")
			page = await list(
				alex,
				`${tab}&before=${encodeURIComponent(page.next_before)}`,
			);
	}
	assert.equal(typeof first.next_before, "string");
	assert.equal(
		first.next_before,
		`tour_feedback~unread~2002-01-01T15:00:00.123456Z~${first.updates.at(-1)?.source_id}`,
	);
	const [wrongScope] = await fixture.save(
		alex,
		`updates?tab=asks&unread_only=true&before=${encodeURIComponent(String(first.next_before))}`,
		{},
		"GET",
	);
	assert.equal(wrongScope, 400);
	const tied = expected
		.filter(({ page_time }) => page_time === "2002-01-01T15:00:00.123456Z")
		.map(({ source_id }) => source_id);
	assert.equal(new Set(tied).size, 405);
	assert.deepEqual(tied, tied.toSorted());
	assert.deepEqual(
		expected.slice(0, 2).map(({ source_id }) => source_id),
		[late, latest],
	);
	const {
		rows: [versions],
	} = await fixture.db.query<{
		source: string;
		mark: string;
	}>(
		`
		select max(id) filter (where table_name = 'home_update')::text as source,
			max(id) filter (where table_name = 'home_mark')::text as mark
		from change
		where (table_name = 'home_update' and record ->> 'id' = $1)
			or (table_name = 'home_mark' and record ->> 'item_id' = $1 and record ->> 'item_kind' = 'home_update')
	`,
		[latest],
	);
	assert.ok(versions?.source && versions.mark);
	assert.partialDeepStrictEqual(
		first.updates.find((row) => row.source_id === latest),
		{
			deal_id: deal,
			property_id: building,
			open_url: `/deals?deal=${deal}&property=${building}`,
			source_version: versions.source,
			base_version: `${versions.source}:${versions.mark}:snoozed`,
		},
	);
	const theirUpdates = await list(blair, "?tab=tour_feedback");
	assert.deepEqual(theirUpdates, {
		unread_count: 0,
		next_before: null,
		updates: (await unpagedTourFeedback(blair, false)).map(
			({ page_time: _, ...row }) => row,
		),
	});
	assert.deepEqual(
		theirUpdates.updates.map(({ source_id }) => source_id),
		[theirFeedback],
	);
	assert.deepEqual(await list(blair, tab), {
		unread_count: 0,
		next_before: null,
		updates: [],
	});
	assert.ok(
		(await list(alex)).updates.some((row) => row.source_id === attention),
	);
	assert.deepEqual(await list(alex, "?tab=client_portal&unread_only=true"), {
		...first,
		next_before: first.next_before
			?.toString()
			.replace("tour_feedback~", "client_portal~"),
	});

	const payload = { idempotency_key: randomUUID(), tab: "tour_feedback" };
	const [status, receipt] = await fixture.save(
		alex,
		"updates/read-all",
		payload,
	);
	assert.equal(status, 200);
	assert.equal(receipt.marked_count, 406);
	assert.equal(typeof receipt.cutoff, "string");
	assert.deepEqual(
		(await list(alex, tab)).updates.map((row) => row.source_id),
		[late],
	);
	assert.deepEqual(await fixture.save(alex, "updates/read-all", payload), [
		200,
		{ ...receipt, replayed: true },
	]);
	const { rows } = await fixture.db.query(
		`select id, read_at::text from home_update where id = any($1::uuid[])`,
		[[alreadyRead, unavailable, held, attention, theirs]],
	);
	const readTimes = new Map(rows.map((row) => [row.id, row.read_at]));
	assert.equal(readTimes.get(alreadyRead), "2002-01-02 16:00:00+00");
	for (const id of [unavailable, held, attention, theirs])
		assert.equal(readTimes.get(id), null);

	const [allStatus, markAll] = await fixture.save(alex, "updates/read-all", {
		idempotency_key: randomUUID(),
	});
	assert.equal(allStatus, 200);
	assert.ok(Number(markAll.marked_count) > 0);
	assert.deepEqual(
		(await list(alex, "?unread_only=true")).updates.map((row) => row.source_id),
		[late],
	);
});

test("Client portal Updates includes both notice kinds and tour feedback in an attention tier", async () => {
	const message = randomUUID();
	const upload = randomUUID();
	const feedback = randomUUID();
	await fixture.db.query(`begin;
		set local engine.job = 'old_system';
		insert into home_update (id, user_id, deal_id, kind, what, checklist_item_ref, created_at) values
			('${message}', '${owner}', '${deal}', 'update', 'Example client sent a message', 'client-portal:message:${randomUUID()}', '2001-01-06T15:00Z'),
			('${upload}', '${owner}', '${deal}', 'update', 'Example client uploaded a survey', 'client-portal:upload:${randomUUID()}', '2001-01-07T15:00Z'),
			('${feedback}', '${owner}', '${deal}', 'tour_feedback', 'Example tour feedback', null, '2001-01-08T15:00Z');
		insert into attention_release_assignment (recipient_id, source_kind, source_id, tier)
		select user_id, 'home_update', id, 1 from home_update
		where id in ('${message}', '${upload}', '${feedback}', '${older}');
		commit;`);
	assert.ok(
		(await list(alex, "?attention_tier=1")).updates.some(
			({ source_id }) => source_id === older,
		),
	);
	for (const query of [
		"?tab=client_portal",
		"?tab=client_portal&attention_tier=1",
	]) {
		const page = await list(alex, query);
		assert.equal(page.unread_count, 3);
		assert.deepEqual(
			page.updates.map(({ source_id }) => source_id),
			[feedback, upload, message],
		);
	}
	await fixture.db.query(`begin;
		select set_config('engine.user_id', '${owner}', true);
		update deal set parking_reason = 'client_paused', parked_at = now() where id = '${deal}';
		commit;`);
	assert.deepEqual(
		(await list(alex, "?tab=client_portal")).updates.map(
			({ source_id }) => source_id,
		),
		[feedback, upload, message],
	);
});

test("Asks read for the recipient by notice ID and retain the exact source and resolution", async () => {
	const target = { kind: "deal", id: deal };
	const [noteStatus, ask] = await fixture.save(alex, "activities", {
		idempotency_key: randomUUID(),
		kind: "note",
		summary: "Check the survey",
		target,
		addressed_partner_id: other,
	});
	assert.equal(noteStatus, 201);
	const [stepStatus, step] = await fixture.save(alex, "next-steps", {
		idempotency_key: randomUUID(),
		deal_id: deal,
		what: "Review the assignment",
		owner_party_id: other,
	});
	assert.equal(stepStatus, 201);
	const [counterpartStatus, counterpartAsk] = await fixture.save(
		blair,
		"activities",
		{
			idempotency_key: randomUUID(),
			kind: "note",
			summary: "Confirm the survey",
			target,
			addressed_partner_id: owner,
		},
	);
	assert.equal(counterpartStatus, 201);
	assert.equal((await list(alex, "?tab=asks")).unread_count, 1);
	const immediate = await list(blair, "?attention_tier=1");
	assert.equal(immediate.unread_count, 2);
	assert.deepEqual(
		new Set(immediate.updates.map((row) => row.source_id)),
		new Set([ask.partner_ask_id, step.partner_ask_id]),
	);
	assert.deepEqual(
		(await list(alex, "?attention_tier=1")).updates.map((row) => row.source_id),
		[counterpartAsk.partner_ask_id],
	);
	assert.deepEqual(
		(await list(blair, "?tab=client_portal&attention_tier=1")).updates,
		[],
	);
	const inbox = await list(blair, "?tab=asks");
	assert.equal(inbox.unread_count, 2);
	assert.partialDeepStrictEqual(
		inbox.updates.find((row) => row.source_id === ask.partner_ask_id),
		{
			open_url: `/deals?deal=${deal}&activity=${ask.activity_id}`,
			partner_ask: {
				id: ask.partner_ask_id,
				first_read_at: null,
				resolution: null,
			},
		},
	);
	assert.partialDeepStrictEqual(
		inbox.updates.find((row) => row.source_id === step.partner_ask_id),
		{
			partner_ask: {
				id: step.partner_ask_id,
				destination: { target, next_step_id: step.next_step_id },
			},
		},
	);
	const [marked, markReceipt] = await fixture.save(blair, "updates/read-all", {
		idempotency_key: randomUUID(),
		tab: "asks",
	});
	assert.equal(marked, 200);
	assert.equal(markReceipt.marked_count, 2);
	assert.deepEqual(
		(await list(blair, "?tab=asks&unread_only=true")).updates,
		[],
	);
	assert.deepEqual(
		(await list(alex, "?tab=asks&unread_only=true")).updates.map(
			(row) => row.source_id,
		),
		[counterpartAsk.partner_ask_id],
	);
	const readAsks = await list(blair, "?tab=asks");
	assert.equal(readAsks.unread_count, 0);
	assert.equal(
		readAsks.updates.find((row) => row.source_id === step.partner_ask_id)
			?.section,
		"done",
	);
	const addressed = readAsks.updates.find(
		(row) => row.source_id === ask.partner_ask_id,
	);
	assert.ok(isArguments(addressed?.partner_ask));
	assert.equal(addressed?.section, "inbox");
	assert.equal(addressed.partner_ask.first_read_at, markReceipt.cutoff);
	const [replied, reply] = await fixture.save(
		blair,
		`home/partner-asks/${ask.partner_ask_id}/reply`,
		{
			idempotency_key: randomUUID(),
			target,
			summary: "The survey is current",
		},
	);
	assert.equal(replied, 200);
	assert.equal(reply.first_read_at, markReceipt.cutoff);
	assert.partialDeepStrictEqual(
		(await list(blair, "?tab=asks")).updates.find(
			(row) => row.source_id === ask.partner_ask_id,
		),
		{
			section: "done",
			partner_ask: {
				resolution: reply.resolution,
				destination: reply.destination,
			},
		},
	);
});

test("Ask counts and bulk reads skip dropped assignments across pages", async () => {
	const call = randomUUID();
	const step = randomUUID();
	const droppedNotice = randomUUID();
	await fixture.db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		insert into activity (id, kind, happened_at, call_owner_user_id)
			values ('${call}', 'call', '2002-01-01T00:00Z', '${other}');
		insert into activity_about (activity_id, deal_id) values ('${call}', '${deal}');
		insert into next_step (id, what, owner_party_id, deal_id, call_activity_id, call_evidence_quote)
			values ('${step}', 'Review the assignment', '${other}', '${deal}', '${call}', 'Review the survey');
		insert into partner_ask (id, author_id, recipient_id, target_kind, deal_id, step_id, assignment_change_id)
			select '${droppedNotice}', '${owner}', '${other}', 'deal', '${deal}', '${step}', id
			from change where table_name = 'next_step' and record = jsonb_build_object('id', '${step}'::uuid)
				and action = 'insert';
		insert into home_mark (user_id, call_follow_up_id, disposition, drop_reason)
			values ('${other}', '${step}', 'dropped', 'Handled elsewhere');
		with notes as (
			insert into activity (kind, happened_at, summary)
				select 'note', '2002-01-01T00:00Z', 'Confirm the survey'
				from generate_series(1, 101) returning id
		), links as (
			insert into activity_about (activity_id, deal_id)
				select id, '${deal}' from notes returning activity_id
		)
		insert into partner_ask (id, created_at, author_id, recipient_id, target_kind, deal_id, note_id)
			select gen_random_uuid(), '2002-01-01T00:00:00.123456Z', '${owner}', '${other}', 'deal', '${deal}', activity_id
			from links;
		commit;`);
	const query = "?tab=asks&unread_only=true";
	const first = await list(blair, query);
	assert.equal(first.unread_count, 101);
	assert.equal(first.updates.length, 100);
	assert.equal(typeof first.next_before, "string");
	const last = await list(
		blair,
		`${query}&before=${encodeURIComponent(String(first.next_before))}`,
	);
	assert.equal(last.unread_count, 101);
	assert.equal(last.updates.length, 1);
	assert.equal(last.next_before, null);
	assert.ok(
		[...first.updates, ...last.updates].every(
			(row) => row.source_id !== droppedNotice,
		),
	);
	const [marked, receipt] = await fixture.save(blair, "updates/read-all", {
		idempotency_key: randomUUID(),
	});
	assert.equal(marked, 200);
	assert.equal(receipt.marked_count, 102);
	assert.deepEqual((await list(blair, query)).updates, []);
	const dropped = await fixture.db.query(
		"select first_read_at from partner_ask where id = $1",
		[droppedNotice],
	);
	assert.equal(dropped.rows[0]?.first_read_at, null);
});

test("Filing checks are private, replay the first timestamp and require current mailbox access", async () => {
	const path = "updates/filings?day=2026-03-08";
	const [, initial] = await fixture.save(alex, path, {}, "GET");
	assert.ok(Array.isArray(initial.filings));
	const filings = initial.filings.filter(isArguments);
	const both = filings.find((row) => row.activity_id === shared);
	const mine = filings.find((row) => row.activity_id === atMidnight);
	assert.ok(both && mine);
	assert.equal(both.open_url, `/deals?deal=${deal}&email=${shared}`);
	const review = await fixture.request(
		alex,
		`deals/${deal}/emails/${shared}`,
		{ method: "GET" },
		{},
	);
	assert.equal(review.status, 200);
	const refused = await fixture.request(
		blair,
		`deals/${deal}/emails/${atMidnight}`,
		{ method: "GET" },
		{},
	);
	assert.equal(refused.status, 200);
	assert.deepEqual(await refused.json(), { thread: [] });
	assert.equal(both.checked_at, null);
	const check = `updates/filings/${both.change_id}/check`;
	const [status, checked] = await fixture.save(alex, check, {});
	assert.equal(status, 200);
	assert.equal(checked.change_id, both.change_id);
	assert.equal(typeof checked.checked_at, "string");
	assert.deepEqual(await fixture.save(alex, check, {}), [200, checked]);

	const [, reviewedDay] = await fixture.save(alex, path, {}, "GET");
	assert.partialDeepStrictEqual(reviewedDay, {
		checked_count: 1,
		total_count: 2,
		filings: [{ ...both, checked_at: checked.checked_at }, mine],
	});
	const [, otherDay] = await fixture.save(blair, path, {}, "GET");
	assert.partialDeepStrictEqual(otherDay, {
		checked_count: 0,
		total_count: 1,
		filings: [both],
	});
	assert.equal(
		(
			await fixture.save(blair, `updates/filings/${mine.change_id}/check`, {})
		)[0],
		404,
	);
	assert.equal((await list(alex)).unread_count, 2);
	const [readStatus] = await fixture.save(alex, "updates/read", {
		idempotency_key: randomUUID(),
		update_ids: [newer],
	});
	assert.equal(readStatus, 200);
	assert.deepEqual((await fixture.save(alex, path, {}, "GET"))[1], reviewedDay);
	assert.equal((await list(alex)).unread_count, 1);
	await fixture.db.query(`begin; select set_config('engine.job', 'old_system', true);
		delete from email_mailbox where (activity_id, user_id) = ('${shared}', '${owner}'); commit;`);
	assert.equal((await fixture.save(alex, check, {}))[0], 404);
	const [, afterLoss] = await fixture.save(alex, path, {}, "GET");
	assert.partialDeepStrictEqual(afterLoss, {
		checked_count: 0,
		total_count: 1,
		filings: [mine],
	});
});

test("Doc skill questions and results give only their owner exact, readable Updates", async () => {
	const seen = [];
	for (const kind of ["deal", "lead", "vendor"] as const) {
		for (const event of ["question", "result"] as const) {
			const turn = await workingDocTurn(
				fixture.db,
				fixture.writerUrl,
				owner,
				kind,
			);
			assert.equal(await turn.finish(event), 204);
			assert.equal(await turn.finish(event), 404);
			seen.push({ turn, event });
		}
	}
	const ordinary = await workingDocTurn(fixture.db, fixture.writerUrl, owner);
	assert.equal(await ordinary.finish("result"), 204);
	const rolledBack = await workingDocTurn(
		fixture.db,
		fixture.writerUrl,
		owner,
		"lead",
	);
	await assert.rejects(
		rolledBack.finish("question", true),
		/after settlement 204/,
	);
	const { updates, unread_count } = await list(alex);
	assert.equal(unread_count, 8);
	assert.deepEqual(await fixture.save(alex, "updates/count", {}, "GET"), [
		200,
		{ unread_count },
	]);
	const skillUpdates = updates.filter(({ kind }) =>
		String(kind).startsWith("doc_skill_"),
	);
	assert.equal(skillUpdates.length, 6);
	for (const { turn, event } of seen) {
		const card = skillUpdates.find(({ open_url }) =>
			String(open_url).endsWith(`&turn=${turn.turn_id}`),
		);
		assert.partialDeepStrictEqual(card, {
			kind: `doc_skill_${event}`,
			context_label: turn.label,
			open_url: `/doc-chats?chat=${turn.conversation_id}&turn=${turn.turn_id}`,
			doc_skill: {
				target: turn.target,
				conversation_id: turn.conversation_id,
				turn_id: turn.turn_id,
			},
			unseen: true,
			read_at: null,
		});
	}
	const update_ids = skillUpdates.map(({ source_id }) => source_id);
	assert.deepEqual(
		(await list(blair)).updates.map(({ source_id }) => source_id),
		[theirs],
	);
	assert.equal(
		(
			await fixture.save(blair, "updates/read", {
				idempotency_key: randomUUID(),
				update_ids,
			})
		)[0],
		404,
	);
	assert.deepEqual(
		await fixture.db
			.query(`begin; set local role engine_reader;
			set local engine.user_id = '${other}';
			select id from next_partner.home_update where kind like 'doc_skill_%'; commit`)
			.then((results) => Array.isArray(results) && results[3]?.rows),
		[],
	);
	const [status, answer] = await fixture.save(alex, "updates/read", {
		idempotency_key: randomUUID(),
		update_ids,
	});
	assert.equal(status, 200);
	assert.equal(answer.unread_count, 2);
	assert.equal((await list(alex, "?unread_only=true")).updates.length, 2);
	assert.equal(
		(await list(alex)).updates.filter(({ read_at }) => read_at !== null).length,
		7,
	);
});

test("attention tiers keep compatible paging and bind a cursor to its tier", async () => {
	await fixture.db.query(`begin;
		set local engine.job = 'old_system';
		insert into home_update (user_id, deal_id, what, created_at)
		select '${owner}', '${deal}', 'Decide on the example', '2001-01-03T15:00:00Z'::timestamptz + i * interval '1 microsecond'
		from generate_series(1, 101) i;
		insert into attention_release_assignment (recipient_id, source_kind, source_id, tier)
		select user_id, 'home_update', id, 1 from home_update where what = 'Decide on the example';
		insert into attention_release_assignment (recipient_id, source_kind, source_id, tier)
		values ('${owner}', 'home_update', '${older}', 2);
		commit;`);
	const tier1 = await list(alex, "?attention_tier=1");
	assert.equal(tier1.unread_count, 101);
	assert.equal(tier1.updates.length, 100);
	assert.equal(typeof tier1.next_before, "string");
	const cursor = encodeURIComponent(String(tier1.next_before));
	assert.deepEqual(
		await fixture.save(alex, "updates/count?attention_tier=1", {}, "GET"),
		[200, { unread_count: 101 }],
	);

	const tierPage2 = await list(alex, `?attention_tier=1&before=${cursor}`);
	assert.equal(tierPage2.unread_count, 101);
	assert.equal(tierPage2.updates.length, 1);
	assert.equal(tierPage2.next_before, null);
	assert.deepEqual(
		(await list(alex, "?attention_tier=2")).updates.map(
			({ source_id }) => source_id,
		),
		[older],
	);
	assert.deepEqual((await list(blair, "?attention_tier=1")).updates, []);
	for (const query of ["attention_tier=2", "unread_only=false"]) {
		const [status, body] = await fixture.save(
			alex,
			`updates?${query}&before=${cursor}`,
			{},
			"GET",
		);
		assert.equal(status, 400);
		assert.match(String(body.correlation_id), /^[0-9a-f-]{36}$/);
		assert.deepEqual(body, {
			error: "invalid_field_value",
			correlation_id: body.correlation_id,
			hint: "Check the named fields against the tool's documented input.",
			fields: ["before"],
		});
	}

	const legacy = await list(alex, "?unread_only=false");
	assert.equal(typeof legacy.next_before, "string");
	const legacyPage2 = await list(
		alex,
		`?unread_only=false&before=${encodeURIComponent(String(legacy.next_before))}`,
	);
	assert.ok(legacyPage2.updates.length > 0);
});
