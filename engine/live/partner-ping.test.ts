import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { sql } from "kysely";
import { docLinkOwnerTransaction, issueDocLink } from "../doc-link.ts";
import { savePartnerAsk } from "../home-inbox-reviews-updates.ts";
import { nextTransaction } from "../next-connection.ts";
import { doorTest } from "../test-door.ts";
import worker from "../worker.ts";
import { livePublishContext } from "./publish.ts";
import { channelTest } from "./test-channel.ts";

const { db, setup, cleanup, request, writerUrl } = doorTest();
const joe = randomUUID();
const dell = randomUUID();
const deal = randomUUID();

before(async () => {
	await setup();
	await db.query(`begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${joe}', 'person', 'Example A'), ('${dell}', 'person', 'Example B');
		insert into app_user (id, slug, is_account_partner) values ('${joe}', 'joe', true), ('${dell}', 'dell', true);
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example Deal', '${joe}');
		commit;`);
});
after(cleanup);

test("a committed assignment or confirmed mention reaches only the recipient's Mac and replays there", async (t) => {
	const channel = channelTest(t);
	const bindings = { LIVE_CHANNEL: { getByName: () => channel } };
	const mac = async (owner: string) => {
		const { credential } = await docLinkOwnerTransaction(
			writerUrl,
			owner,
			(tx) => issueDocLink(tx, owner),
		);
		return (path: string, headers?: HeadersInit) =>
			worker.request(
				`https://engine.example.test/api/engine/doc/link/${path}`,
				{
					headers: { Authorization: `Bearer ${credential}`, ...headers },
				},
				{ ...bindings, DATABASE_WRITER: { connectionString: writerUrl } },
			);
	};
	const authorMac = await mac(joe);
	const recipientMac = await mac(dell);
	const upgrade = { Upgrade: "websocket" };
	assert.equal((await authorMac("live", upgrade)).status, 101);
	const [, author] = channel.lastPair();
	assert.equal((await recipientMac("live", upgrade)).status, 101);
	const [, recipient] = channel.lastPair();
	assert.ok(author && recipient);
	const log = t.mock.method(console, "warn", () => {});
	const attached = recipient.attachment;
	channel.message(recipient, '{"readiness":"synthetic-private-frame"');
	assert.deepEqual(recipient.attachment, attached);
	assert.equal(log.mock.callCount(), 1);
	assert.doesNotMatch(
		JSON.stringify(log.mock.calls[0]?.arguments),
		/synthetic-private-frame/,
	);
	const opening = recipient.frames[0];
	assert.ok(opening && typeof opening === "object" && "epoch" in opening);
	const cursor = `${opening.epoch}:0`;
	const save = async (route: string, body: object) => {
		const response = await request(
			{ user: "joe" },
			route,
			{
				method: "POST",
				body: JSON.stringify(body),
			},
			bindings,
		);
		assert.equal(response.status, 201);
		return response.json<{ partner_ask_id?: string }>();
	};
	const step = {
		idempotency_key: randomUUID(),
		deal_id: deal,
		what: "Review the example plan",
		owner_party_id: dell,
	};
	const assigned = (await save("next-steps", step)).partner_ask_id;
	assert.equal((await save("next-steps", step)).partner_ask_id, assigned);
	const note = {
		kind: "note",
		target: { kind: "deal", id: deal },
		summary: "Can you check the example plan?",
	};
	const mentioned = (
		await save("activities", {
			...note,
			idempotency_key: randomUUID(),
			addressed_partner_id: dell,
		})
	).partner_ask_id;
	await save("activities", { ...note, idempotency_key: randomUUID() });
	assert.ok(assigned && mentioned);
	assert.partialDeepStrictEqual(recipient.frames.slice(1), [
		{ type: "notice", topic: "partner_ping", version: null, id: assigned },
		{ type: "notice", topic: "partner_ping", version: null, id: mentioned },
	]);
	// The author's own Mac may still be woken for Doc triage of the note.
	const pings = (frames: unknown[] = []) =>
		frames.filter(
			(frame) =>
				typeof frame === "object" &&
				frame !== null &&
				"topic" in frame &&
				frame.topic === "partner_ping",
		);
	assert.deepEqual(pings(author.frames), []);

	const read = await recipientMac(`partner-pings/${mentioned}`);
	assert.equal(read.status, 200);
	assert.equal(read.headers.get("Cache-Control"), "no-store");
	assert.deepEqual(await read.json(), {
		kind: "note",
		author: "Joe",
		message: note.summary,
		subtitle: "Example Deal",
	});
	assert.equal((await authorMac(`partner-pings/${mentioned}`)).status, 404);
	assert.equal(
		(await recipientMac(`partner-pings/${mentioned}`, { Cookie: "example=1" }))
			.status,
		401,
	);

	assert.equal(
		(await recipientMac(`live?after=${encodeURIComponent(cursor)}`, upgrade))
			.status,
		101,
	);
	const [, replay] = channel.lastPair();
	assert.deepEqual(replay?.frames.slice(0, -1), recipient.frames.slice(1));
	assert.equal(
		(await authorMac(`live?after=${encodeURIComponent(cursor)}`, upgrade))
			.status,
		101,
	);
	assert.deepEqual(pings(channel.lastPair()[1]?.frames), []);
});

test("an ask rolled back to a savepoint emits no ping", async () => {
	const batches: unknown[] = [];
	const binding = {
		getByName: () => ({
			async fetch(request: Request) {
				batches.push(await request.json());
				return new Response(null, { status: 204 });
			},
		}),
	};
	await livePublishContext.run({ LIVE_CHANNEL: binding }, () =>
		nextTransaction(writerUrl, "save", async (tx) => {
			await sql`select set_config('engine.user_id', ${joe}, true)`.execute(tx);
			await sql`savepoint discard_ask`.execute(tx);
			const id = randomUUID();
			await sql`insert into activity (id, kind, summary, happened_at)
				values (${id}, 'note', 'Discard this question', now())`.execute(tx);
			await sql`insert into activity_about (activity_id, deal_id)
				values (${id}, ${deal})`.execute(tx);
			await savePartnerAsk(tx, { kind: "deal", id: deal }, dell, {
				kind: "note",
				activity_id: id,
			});
			await sql`rollback to savepoint discard_ask`.execute(tx);
		}),
	);
	assert.deepEqual(batches, []);
});
