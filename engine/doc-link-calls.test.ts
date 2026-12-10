import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { Hono } from "hono";
import { type CompiledQuery, PostgresDriver } from "kysely";
import pg from "pg";
import { openDocLinkSocket } from "./doc-link-routes.ts";
import {
	askDoc,
	type Claim,
	chatTurn,
	complete,
	connectionString,
	expire,
	issue,
	mac,
	other,
	owner,
	poll,
	refusal,
	waitForBlockedTransaction,
} from "./test-doc.ts";

const socket = new Hono().get("/socket", openDocLinkSocket);
const env = { DATABASE_WRITER: { connectionString } };

function countDriverCalls(t: TestContext) {
	const calls = { count: 0 };
	const acquire = PostgresDriver.prototype.acquireConnection;
	t.mock.method(
		PostgresDriver.prototype,
		"acquireConnection",
		async function (this: PostgresDriver) {
			const connection = await acquire.call(this);
			const execute = connection.executeQuery.bind(connection);
			t.mock.method(
				connection,
				"executeQuery",
				async <Row>(query: CompiledQuery) => {
					calls.count++;
					return execute<Row>(query);
				},
			);
			return connection;
		},
	);
	return async (request: () => Response | Promise<Response>) => {
		calls.count = 0;
		const response = await request();
		return { response, calls: calls.count };
	};
}

const progress = (credential: string, body: object) =>
	mac.request(
		"/progress",
		{
			method: "POST",
			headers: {
				Authorization: `Bearer ${credential}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify(body),
		},
		env,
	);

async function holdLink(
	wait: (observer: pg.Client, holder: number) => Promise<void>,
) {
	const holder = new pg.Client({ connectionString });
	const observer = new pg.Client({ connectionString });
	await Promise.all([holder.connect(), observer.connect()]);
	try {
		await holder.query("begin");
		const { rows } = await holder.query<{ pid: number }>(
			"select pg_backend_pid() as pid from next.doc_link where owner_user_id = $1 for update",
			[owner],
		);
		assert.ok(rows[0]);
		await wait(observer, rows[0].pid);
		return holder;
	} catch (error) {
		await holder.query("rollback");
		throw error;
	} finally {
		await observer.end();
	}
}

test("Mac link requests verify the credential in one statement before the row lock", async (t) => {
	const credential = await issue(owner);
	const measure = countDriverCalls(t);
	const expectCalls = async (
		request: () => Response | Promise<Response>,
		status: number,
		calls: number,
	) => {
		const measured = await measure(request);
		assert.deepEqual(
			[measured.response.status, measured.calls],
			[status, calls],
		);
		return measured.response;
	};
	const authorization = { Authorization: `Bearer ${credential}` };
	await expectCalls(
		() => socket.request("/socket", { headers: authorization }, env),
		426,
		5,
	);
	await expectCalls(() => poll(credential), 204, 10);
	await askDoc();
	const claimed = await expectCalls(() => poll(credential), 200, 22);
	const { claim_id } = await claimed.json<Claim>();
	await expectCalls(
		() => complete(credential, { kind: "started", claim_id }),
		204,
		6,
	);
	await expectCalls(
		() => progress(credential, { claim_id, text: "Reading" }),
		200,
		6,
	);
	await expectCalls(
		() => complete(credential, { kind: "answered", claim_id, answer: refusal }),
		204,
		11,
	);
});

test("an unknown or foreign credential reaches no owner's Doc work", async () => {
	const credential = await issue(owner);
	const foreign = await issue(other);
	const { conversation_id } = await askDoc();
	assert.equal((await poll("A".repeat(43))).status, 401);
	assert.equal((await poll(foreign)).status, 204);
	assert.equal((await chatTurn(conversation_id))?.state, "queued");
	const claimed = await poll(credential);
	assert.equal(claimed.status, 200);
	const { claim_id } = await claimed.json<Claim>();
	assert.equal(
		(await complete(foreign, { kind: "started", claim_id })).status,
		404,
	);
	assert.equal((await progress(foreign, { claim_id, text: "x" })).status, 404);
	assert.equal(
		(await complete(foreign, { kind: "answered", claim_id, answer: refusal }))
			.status,
		404,
	);
	assert.equal(
		(
			await complete(credential, {
				kind: "answered",
				claim_id,
				answer: refusal,
			})
		).status,
		204,
	);
});

test("two Macs on one link wait on the row lock and claim a queued turn once", async () => {
	const credential = await issue(owner);
	const { conversation_id } = await askDoc();
	let polls: Promise<Response>[] = [];
	const holder = await holdLink(async (observer, held) => {
		const first = poll(credential);
		const firstPid = await waitForBlockedTransaction(observer, held);
		polls = [first, poll(credential)];
		await waitForBlockedTransaction(observer, firstPid, "tuple");
	});
	await holder.query("commit");
	await holder.end();
	const [first, second] = await Promise.all(polls);
	assert.deepEqual([first?.status, second?.status], [200, 204]);
	const { claim_id } = await (first as Response).json<Claim>();
	assert.equal((await chatTurn(conversation_id))?.state, "working");
	assert.equal(
		(
			await complete(credential, {
				kind: "answered",
				claim_id,
				answer: refusal,
			})
		).status,
		204,
	);
	assert.equal(
		(
			await complete(credential, {
				kind: "answered",
				claim_id,
				answer: refusal,
			})
		).status,
		404,
	);
	assert.equal((await chatTurn(conversation_id))?.state, "answered");
});

test("a revocation committed while a poll waits on the link refuses that poll", async () => {
	const credential = await issue(owner);
	let waiting: Promise<Response> | undefined;
	const holder = await holdLink(async (observer, held) => {
		waiting = poll(credential);
		await waitForBlockedTransaction(observer, held);
	});
	await holder.query("delete from next.doc_link where owner_user_id = $1", [
		owner,
	]);
	await holder.query("commit");
	await holder.end();
	assert.equal((await waiting)?.status, 401);
	assert.equal((await poll(credential)).status, 401);
});

test("an expired lease is reclaimed and its stale claim and bad bodies change nothing", async () => {
	const credential = await issue(owner);
	const { conversation_id, turn } = await askDoc();
	const first = await poll(credential);
	const stale = (await first.json<Claim>()).claim_id;
	assert.equal(
		(await complete(credential, { kind: "answered", claim_id: stale })).status,
		400,
	);
	assert.equal((await progress(credential, { claim_id: stale })).status, 400);
	assert.equal((await chatTurn(conversation_id))?.state, "working");
	await expire(turn.id);
	const reclaimed = await poll(credential);
	assert.equal(reclaimed.status, 200);
	const fresh = await reclaimed.json<Claim>();
	assert.equal(fresh.turn.id, turn.id);
	assert.notEqual(fresh.claim_id, stale);
	assert.equal(
		(await complete(credential, { kind: "started", claim_id: stale })).status,
		404,
	);
	assert.equal(
		(
			await complete(credential, {
				kind: "answered",
				claim_id: stale,
				answer: refusal,
			})
		).status,
		404,
	);
	assert.equal(
		(
			await complete(credential, {
				kind: "answered",
				claim_id: fresh.claim_id,
				answer: refusal,
			})
		).status,
		204,
	);
});
