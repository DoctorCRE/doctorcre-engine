import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, test } from "node:test";
import { nextPartnerRead } from "../next-connection.ts";
import { doorTest } from "../test-door.ts";
import { readWithPlans } from "../test-read-plan.ts";
import worker from "../test-worker.ts";
import {
	activityFindQuery,
	decodeActivityFindCursor,
	readDealActivityMatches,
	readDealActivityMatchSource,
} from "./activity-find.ts";

const { db, setup, cleanup, readerUrl, request } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const deal = id(10);
const otherDeal = id(11);
const older = id(20);
const foreign = id(21);
const elsewhere = id(22);
const editedNote = id(23);
const call = id(24);
const changedEmail = id(25);
const repeated = id(26);
const padded = id(27);
const imported = id(28);
const splitCopy = id(29);
const earlierText = "📌 Allowance first. allowance again.";
const displayedHistory = "📌 Clearance first. clearance again.";
const changedText = "The allowance has a new amount.";
const splitMessage = "Current reply";
const splitHistory = "📌 Inspection Monday.";

before(async () => {
	await setup();
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		insert into party (id, kind, name) values
			('${id(1)}', 'person', 'Example Partner One'), ('${id(2)}', 'person', 'Example Partner Two');
		insert into app_user (id, slug, is_account_partner) values ('${id(1)}', 'joe', true), ('${id(2)}', 'dell', true);
		insert into deal (id, name, owner_user_id) values
			('${deal}', 'Example Lease', '${id(1)}'), ('${otherDeal}', 'Example Purchase', '${id(2)}');
		insert into activity (id, kind, happened_at, summary) values
			('${older}', 'email', '2026-11-02T15:00:00Z', null),
			('${foreign}', 'email', '2026-11-03T15:00:00Z', null),
			('${elsewhere}', 'email', '2026-11-04T15:00:00Z', null),
			('${editedNote}', 'note', '2026-11-05T15:00:00Z', 'Original note'),
			('${call}', 'call', '2026-11-06T15:00:00Z', 'Example call 100%_confirmed'),
			('${changedEmail}', 'email', '2026-11-07T15:00:00Z', null),
			('${repeated}', 'note', '2026-11-08T15:00:00Z', repeat('sample ', 23)),
			('${padded}', 'email', '2026-11-09T15:00:00Z', null),
			('${imported}', 'email', '2026-11-10T15:00:00Z', null),
			('${splitCopy}', 'email', '2026-11-10T15:00:00Z', null);
		update activity set summary = 'Edited note on the survey' where id = '${editedNote}';
		insert into email (activity_id, message_id, conversation_id, sender, subject, body, authored, history) values
			('${older}', 'older@example.test', 'example conversation', 'sender@example.test', 'Example',
			 'Unsupported raw body copy', 'Recent reply', '${earlierText}'),
			('${foreign}', 'foreign@example.test', 'example conversation', 'sender@example.test', 'Example',
			 'Foreign-copy allowance', null, null),
			('${elsewhere}', 'elsewhere@example.test', 'example conversation', 'sender@example.test', 'Example',
			 'Other-deal allowance', null, null),
			('${changedEmail}', 'changed@example.test', null, 'sender@example.test', 'Example',
			 '${changedText}', null, null),
			('${padded}', 'padded@example.test', null, 'sender@example.test', 'Example',
			 'Stored full message', 'Recent reply', '\n  ${displayedHistory}\u00a0\ufeff\r\n');
		insert into email (activity_id, message_id, conversation_id, sender, subject, body, authored, history, imported) values
			('${imported}', null, 'inspection thread', 'sender@example.test', 'Inspection',
			 '${splitMessage}\n\n${splitHistory}', null, null, true),
			('${splitCopy}', 'inspection@example.test', 'inspection thread', 'sender@example.test', 'Inspection',
			 '${splitMessage} ${splitHistory}', '${splitMessage}', '\n${splitHistory}\n', false);
		insert into email_mailbox (activity_id, user_id) values
			('${older}', '${id(1)}'), ('${foreign}', '${id(2)}'), ('${elsewhere}', '${id(1)}'),
			('${changedEmail}', '${id(1)}'), ('${padded}', '${id(1)}'),
			('${imported}', '${id(1)}'), ('${imported}', '${id(2)}'), ('${splitCopy}', '${id(1)}');
		insert into activity_about (activity_id, deal_id) values
			('${older}', '${deal}'), ('${foreign}', '${deal}'), ('${elsewhere}', '${otherDeal}'),
			('${editedNote}', '${deal}'), ('${call}', '${deal}'), ('${changedEmail}', '${deal}'),
			('${repeated}', '${deal}'), ('${padded}', '${deal}'),
			('${imported}', '${deal}'), ('${imported}', '${otherDeal}'), ('${splitCopy}', '${deal}');
		with newer as (
			insert into activity (kind, happened_at, summary)
			select 'note', '2026-11-08T15:00:00Z'::timestamptz, case when n <= 20 then 'Paginate allowance' else 'Newer note' end
			from generate_series(1, 501) n returning id
		)
		insert into activity_about (activity_id, deal_id) select id, '${deal}' from newer;
		commit;`);
});
after(cleanup);

function find(query: string, cursor?: string, caller = "joe") {
	return nextPartnerRead(readerUrl, caller, async (db, user) => {
		assert.ok(user);
		const decoded =
			cursor === undefined ? null : decodeActivityFindCursor(cursor);
		if (cursor !== undefined) assert.ok(decoded);
		return readDealActivityMatches(db, user, {
			deal,
			query: activityFindQuery.parse(query),
			cursor: decoded,
		});
	});
}

function open(activity: string, caller = "joe") {
	return nextPartnerRead(readerUrl, caller, async (db, user) => {
		assert.ok(user);
		return readDealActivityMatchSource(db, user, { deal, activity });
	});
}

test("Find pages past newer rows and locates both occurrences in the exact authorized earlier text", async () => {
	const first = await find("  ALLOWANCE ");
	assert.ok(first?.next_cursor);
	assert.equal(first.matches.length, 20);
	assert.ok(first.matches.every(({ kind }) => kind === "note"));

	const second = await find("allowance", first.next_cursor);
	assert.ok(second);
	assert.equal(second.next_cursor, null);
	assert.deepEqual(
		second.matches.map(({ activity_id, kind }) => [activity_id, kind]),
		[
			[changedEmail, "email"],
			[older, "email"],
			[older, "email"],
		],
	);
	const earlier = second.matches.filter(
		({ activity_id }) => activity_id === older,
	);
	assert.deepEqual(
		earlier.map(({ match }) => [
			match.field,
			match.occurrence,
			match.offset,
			match.length,
		]),
		[
			["earlier_text", 1, 2, 9],
			["earlier_text", 2, 19, 9],
		],
	);
	assert.ok(
		earlier.every(
			({ happened_at, excerpt }) =>
				happened_at === "2026-11-02T15:00:00.000Z" && excerpt === earlierText,
		),
	);
	const exact = await open(older);
	assert.ok(exact);
	assert.equal(exact.activity_id, older);
	assert.deepEqual(
		exact.fields.find(({ field }) => field === "earlier_text"),
		{
			field: "earlier_text",
			text: earlierText,
			revision: earlier[1]?.match.revision,
		},
	);
	const response = await request(
		{ user: "joe" },
		`deals/${deal}/emails/${older}`,
		{},
	);
	assert.equal(response.status, 200);
	assert.partialDeepStrictEqual(await response.json(), {
		thread: [{ activity_id: older, folded: earlierText }],
	});
});

test("Find offsets, excerpts and revisions use the filed thread's displayed earlier text", async () => {
	const joe = { user: "joe" };
	const [found, exact, filed] = await Promise.all([
		request(joe, `deals/${deal}/activity/find?query=clearance`, {}),
		request(joe, `deals/${deal}/activity/${padded}`, {}),
		request(joe, `deals/${deal}/emails/${padded}`, {}),
	]);
	for (const response of [found, exact, filed])
		assert.equal(response.status, 200);

	const revision = createHash("sha256").update(displayedHistory).digest("hex");
	assert.partialDeepStrictEqual(await filed.json(), {
		thread: [{ activity_id: padded, folded: displayedHistory }],
	});
	assert.deepEqual(await found.json(), {
		matches: [2, 19].map((offset, index) => ({
			activity_id: padded,
			kind: "email",
			happened_at: "2026-11-09T15:00:00.000Z",
			excerpt: displayedHistory,
			match: {
				field: "earlier_text",
				occurrence: index + 1,
				offset,
				length: 9,
				revision,
			},
		})),
		next_cursor: null,
	});
	assert.partialDeepStrictEqual(await exact.json(), {
		fields: [{ field: "earlier_text", text: displayedHistory, revision }],
	});
});

test("a conversation does not confer access to another mailbox or attribution to the selected deal", async () => {
	for (const marker of ["Foreign-copy", "Other-deal", "Unsupported raw body"]) {
		assert.deepEqual(await find(marker), { matches: [], next_cursor: null });
	}
	assert.equal(await open(foreign), null);
	assert.equal(await open(elsewhere), null);
	assert.equal(await open(older, "dell"), null);
	const permitted = await find("Foreign-copy", undefined, "dell");
	assert.deepEqual(
		permitted?.matches.map(({ activity_id }) => activity_id),
		[foreign],
	);
});

test("Find and exact-open use the split copy displayed by the filed thread", async () => {
	const joe = { user: "joe" };
	const [filed, found, exact, suppressed] = await Promise.all([
		request(joe, `deals/${deal}/emails/${imported}`, {}),
		request(joe, `deals/${deal}/activity/find?query=inspection`, {}),
		request(joe, `deals/${deal}/activity/${splitCopy}`, {}),
		request(joe, `deals/${deal}/activity/${imported}`, {}),
	]);
	for (const response of [filed, found, exact])
		assert.equal(response.status, 200);
	assert.partialDeepStrictEqual(await filed.json(), {
		thread: [
			{ activity_id: splitCopy, body: splitMessage, folded: splitHistory },
		],
	});
	const revision = createHash("sha256").update(splitHistory).digest("hex");
	assert.deepEqual(await found.json(), {
		matches: [
			{
				activity_id: splitCopy,
				kind: "email",
				happened_at: "2026-11-10T15:00:00.000Z",
				excerpt: splitHistory,
				match: {
					field: "earlier_text",
					occurrence: 1,
					offset: 2,
					length: 10,
					revision,
				},
			},
		],
		next_cursor: null,
	});
	assert.partialDeepStrictEqual(await exact.json(), {
		activity_id: splitCopy,
		fields: [
			{ field: "message", text: splitMessage },
			{ field: "earlier_text", text: splitHistory, revision },
		],
	});
	assert.equal(suppressed.status, 404);
	assert.partialDeepStrictEqual(await suppressed.json(), {
		error: "not_found",
	});
});

test("a split copy respects the viewer's mailbox and the selected deal filing", async () => {
	const joe = { user: "joe" };
	const dell = { user: "dell" };
	const [otherFound, otherExact, dellFound, dellExact, dellSplit] =
		await Promise.all([
			request(joe, `deals/${otherDeal}/activity/find?query=inspection`, {}),
			request(joe, `deals/${otherDeal}/activity/${splitCopy}`, {}),
			request(dell, `deals/${deal}/activity/find?query=inspection`, {}),
			request(dell, `deals/${deal}/activity/${imported}`, {}),
			request(dell, `deals/${deal}/activity/${splitCopy}`, {}),
		]);
	assert.equal(otherFound.status, 200);
	assert.deepEqual(await otherFound.json(), { matches: [], next_cursor: null });
	assert.equal(otherExact.status, 404);
	assert.equal(dellFound.status, 200);
	assert.partialDeepStrictEqual(await dellFound.json(), {
		matches: [{ activity_id: imported, match: { field: "message" } }],
	});
	assert.equal(dellExact.status, 200);
	assert.equal(dellSplit.status, 404);
});

test("pagination resumes within the same field and bounds the excerpt", async () => {
	const first = await find("sample");
	assert.ok(first?.next_cursor);
	assert.equal(first.matches.at(-1)?.match.occurrence, 20);
	const last = await find("sample", first.next_cursor);
	assert.ok(last);
	assert.equal(last.next_cursor, null);
	assert.deepEqual(
		last.matches.map(({ activity_id, match }) => [
			activity_id,
			match.occurrence,
			match.offset,
		]),
		[
			[repeated, 21, 140],
			[repeated, 22, 147],
			[repeated, 23, 154],
		],
	);
	assert.equal(first.matches[10]?.excerpt.length, 126);
});

test("Find uses an edited note and literal call text", async () => {
	assert.deepEqual(await find("Original note"), {
		matches: [],
		next_cursor: null,
	});
	for (const [query, activity, kind] of [
		["edited note", editedNote, "note"],
		["100%_confirmed", call, "call"],
	] as const) {
		const found = await find(query);
		assert.deepEqual(
			found?.matches.map(({ activity_id, kind }) => [activity_id, kind]),
			[[activity, kind]],
		);
	}
	assert.deepEqual(await find("100%_missing"), {
		matches: [],
		next_cursor: null,
	});
	assert.deepEqual(await find("%%%"), { matches: [], next_cursor: null });
});

test("an exact hit opens its current body and the field revision changes after an edit", async () => {
	const result = await find("new amount");
	const hit = result?.matches[0];
	assert.ok(hit);
	assert.equal(hit.activity_id, changedEmail);
	await db.query(`begin; select set_config('engine.job', 'old_system', true);
		update email set body = 'The allowance is final.' where activity_id = '${changedEmail}';
		commit;`);
	const current = await open(changedEmail);
	const field = current?.fields.find(({ field }) => field === hit.match.field);
	assert.ok(field);
	assert.equal(field.text, "The allowance is final.");
	assert.notEqual(field.revision, hit.match.revision);
});

test("the query is trimmed and bounded before reaching the search", () => {
	assert.equal(activityFindQuery.parse("  example  "), "example");
	for (const query of ["  ", "x".repeat(121), "before\0after"]) {
		assert.equal(activityFindQuery.safeParse(query).success, false);
	}
});

test("signed-in Activity Find mounts the scoped results and exact source reads", async () => {
	const findPath = `deals/${deal}/activity/find`;
	const sourcePath = (activity: string) => `deals/${deal}/activity/${activity}`;
	const joe = { user: "joe" };
	const found = await request(joe, `${findPath}?query=paginated%20missing`, {});
	assert.equal(found.status, 200);
	assert.deepEqual(await found.json(), { matches: [], next_cursor: null });
	const first = await find("allowance");
	assert.ok(first?.next_cursor);
	const following = await request(
		joe,
		`${findPath}?query=allowance&cursor=${first.next_cursor}`,
		{},
	);
	assert.equal(following.status, 200);
	assert.deepEqual(
		await following.json(),
		await find("allowance", first.next_cursor),
	);
	const exact = await request(joe, sourcePath(older), {});
	assert.equal(exact.status, 200);
	assert.deepEqual(await exact.json(), await open(older));
	for (const activity of [foreign, elsewhere, "invalid-id"]) {
		const response = await request(joe, sourcePath(activity), {});
		assert.equal(response.status, 404);
		assert.partialDeepStrictEqual(await response.json(), {
			error: "not_found",
		});
	}
	assert.equal(
		(await request(joe, findPath, { headers: { Cookie: "" } })).status,
		401,
	);
});

test("the Activity Find door refuses missing, repeated, overlong and invalid pagination arguments", async () => {
	for (const [query, field, error] of [
		["", "query", "missing_required"],
		["?query=%20", "query", "invalid_field_value"],
		["?query=one&query=two", "query", "invalid_field_value"],
		[`?query=${"x".repeat(121)}`, "query", "invalid_field_value"],
		["?query=one&cursor=invalid", "cursor", "invalid_field_value"],
		["?query=one&cursor=&cursor=invalid", "cursor", "invalid_field_value"],
	] as const) {
		const response = await request(
			{ user: "joe" },
			`deals/${deal}/activity/find${query}`,
			{},
		);
		assert.equal(response.status, 400);
		assert.partialDeepStrictEqual(await response.json(), {
			error,
			fields: [field],
		});
	}
});

test("an unavailable search answers with a refusal rather than empty matches", async () => {
	const response = await worker.request(
		`https://engine.example.test/api/engine/deals/${deal}/activity/find?query=allowance`,
		{ headers: { Cookie: "__Host-example_session=example" } },
		{
			TEST_SESSION: {
				fetch: async () =>
					Response.json({
						actor: { slug: "joe", display: "Joe" },
						csrf_token: "example",
					}),
			},
		},
	);
	assert.equal(response.status, 503);
	assert.partialDeepStrictEqual(await response.json(), {
		error: "unhandled_verb_failure",
	});
});

test("Activity Find batches duplicate conversation lookups in constant queries regardless of conversation count", async () => {
	const batchDeal = id(80);
	await db.query(`begin;
		set local engine.job = 'old_system';
		insert into deal (id, name, owner_user_id) values ('${batchDeal}', 'Example Batch Find Deal', '${id(1)}');
		commit;`);
	const keptIds: string[] = [];
	const droppedIds: string[] = [];
	for (let n = 1; n <= 5; n++) {
		const importedCopy = id(800 + n * 2);
		const splitCopyId = id(800 + n * 2 + 1);
		keptIds.push(splitCopyId);
		droppedIds.push(importedCopy);
		await db.query(`begin;
			set local engine.job = 'old_system';
			insert into activity (id, kind, happened_at) values
				('${importedCopy}', 'email', '2026-11-${String(10 + n).padStart(2, "0")}T12:00:00Z'),
				('${splitCopyId}', 'email', '2026-11-${String(10 + n).padStart(2, "0")}T12:00:00Z');
			insert into email (activity_id, message_id, conversation_id, sender, subject, body, authored, history, imported) values
				('${importedCopy}', null, 'batch-conv-${n}', 'sender@example.test', 'Batch subject ${n}',
				 'Batch current ${n}\n\nBatchmarker ${n}', null, null, true),
				('${splitCopyId}', '<batch-${n}@example.test>', 'batch-conv-${n}', 'sender@example.test', 'Batch subject ${n}',
				 'Batch current ${n} Batchmarker ${n}', 'Batch current ${n}', 'Batchmarker ${n}', false);
			insert into email_mailbox (activity_id, user_id) values
				('${importedCopy}', '${id(1)}'), ('${splitCopyId}', '${id(1)}');
			insert into activity_about (activity_id, deal_id) values
				('${importedCopy}', '${batchDeal}'), ('${splitCopyId}', '${batchDeal}');
			commit;`);
	}

	const found = await readWithPlans(
		readerUrl,
		id(1),
		(tx) =>
			readDealActivityMatches(tx, id(1), {
				deal: batchDeal,
				query: "batchmarker",
				cursor: null,
			}),
		() => false,
	);
	assert.ok(
		found.queries.length <= 2,
		`expected <= 2 queries across 5 duplicate conversations, got ${found.queries.length}`,
	);
	assert.deepEqual(
		found.result?.matches.map(({ activity_id }) => activity_id).sort(),
		keptIds.slice().sort(),
	);

	const [firstKept] = keptIds;
	assert.ok(firstKept);
	const sourceRead = await readWithPlans(
		readerUrl,
		id(1),
		(tx) =>
			readDealActivityMatchSource(tx, id(1), {
				deal: batchDeal,
				activity: firstKept,
			}),
		() => false,
	);
	assert.ok(
		sourceRead.queries.length <= 2,
		`expected <= 2 queries for exact match source, got ${sourceRead.queries.length}`,
	);
	assert.equal(sourceRead.result?.activity_id, firstKept);

	const [firstDropped] = droppedIds;
	assert.ok(firstDropped);
	const suppressedRead = await readWithPlans(
		readerUrl,
		id(1),
		(tx) =>
			readDealActivityMatchSource(tx, id(1), {
				deal: batchDeal,
				activity: firstDropped,
			}),
		() => false,
	);
	assert.equal(suppressedRead.result, null);

	const missingDeal = await readWithPlans(
		readerUrl,
		id(1),
		(tx) =>
			readDealActivityMatches(tx, id(1), {
				deal: id(999),
				query: "batchmarker",
				cursor: null,
			}),
		() => false,
	);
	assert.equal(missingDeal.result, null);
	assert.equal(missingDeal.queries.length, 1);
});
