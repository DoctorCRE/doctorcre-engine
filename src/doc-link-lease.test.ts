import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { Hono } from "hono";
import { type CompiledQuery, PostgresDriver } from "kysely";
import { runDocLink } from "../scripts/doc-link.ts";
import { backends } from "../scripts/doc-link-backends.ts";
import { claimDocLink, completeDocLink } from "./doc-link-routes.ts";
import { connectLiveMac } from "./live/mac.ts";
import { channelTest } from "./live/test-channel.ts";
import {
	askDoc,
	backupEnv,
	chatTurn,
	claim,
	client,
	complete,
	db,
	expire,
	issue,
	owner,
	poll,
	question,
	queueMailJudgment,
	reply,
	tick,
} from "./test-doc.ts";

const engine = "https://engine.example.test";
const mac = new Hono()
	.post("/api/engine/doc/link/claim", claimDocLink)
	.post("/api/engine/doc/link/result", completeDocLink);

for (const kind of ["chat", "mail"] as const) {
	test(`a connected Mac claims a queued turn after an earlier ${kind} lease expires`, async (t) => {
		const credential = await issue(owner);
		let expireLease: () => Promise<unknown>;
		if (kind === "chat") {
			const previous = await askDoc();
			const active = await claim(credential);
			assert.equal(
				(
					await complete(credential, {
						kind: "started",
						claim_id: active.claim_id,
					})
				).status,
				204,
			);
			expireLease = () => expire(previous.turn.id);
		} else {
			const job = await queueMailJudgment();
			assert.equal((await poll(credential, "ready", "judgment")).status, 200);
			expireLease = () =>
				db.query(
					"update doc_judgment_job set claim_until = '-infinity' where id = $1",
					[job.id],
				);
		}
		const queued = await client()("/turns", 202, {
			...question,
			idempotency_key: randomUUID(),
		});
		t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
		t.mock.method(backends.claude, "signIn", async () => "ready");
		t.mock.method(backends.claude, "run", async () => ({
			kind: "answered",
			answer: { ready: true },
		}));
		const stop = new AbortController();
		const events = new EventTarget();
		const socket = Object.assign(events, {
			readyState: WebSocket.OPEN,
			close() {
				this.readyState = WebSocket.CLOSED;
			},
			send(frame: string) {
				if (frame === "ping")
					events.dispatchEvent(new MessageEvent("message", { data: "pong" }));
			},
		});
		const first = Promise.withResolvers<Response>();
		const second = Promise.withResolvers<Response>();
		let claims = 0;
		const run = runDocLink(
			{ engine, credential, claude: "/synthetic/claude" },
			{
				now: Date.now,
				wait: async () =>
					assert.fail("An accepted claim should not need an HTTP retry"),
				fetch: async (url, init) => {
					const request = new Request(url, init);
					const call = request.url.endsWith("/claim") ? ++claims : 0;
					const response = await mac.request(request, undefined, backupEnv);
					if (call === 1) first.resolve(response.clone());
					if (call === 2) {
						second.resolve(response.clone());
						stop.abort();
					}
					return response;
				},
				live: { signal: stop.signal, connect: () => socket },
			},
		);
		t.after(async () => {
			stop.abort();
			await run;
		});
		socket.dispatchEvent(new Event("open"));
		assert.equal((await first.promise).status, 204);
		await setImmediate();
		await expireLease();
		t.mock.timers.tick(60_000);
		await setImmediate();
		assert.equal(claims, 2, "The lease timer wakes the idle Mac");
		const claimed = await second.promise;
		assert.equal(claimed.status, 200);
		assert.partialDeepStrictEqual(await claimed.json(), {
			kind: "turn",
			turn: { id: queued.turn.id },
		});
	});
}

test("an unreleased chat lease expiring after settlement still wakes the Mac", async (t) => {
	const credential = await issue(owner);
	const previous = await askDoc();
	await claim(credential);
	let expired = false;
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
					const result = await execute<Row>(query);
					if (
						!expired &&
						query.sql.startsWith('update "doc_turn"') &&
						query.sql.includes('"conversation_id", "state"')
					) {
						await db.query(
							"update doc_turn set claim_until = clock_timestamp() where id = $1",
							[previous.turn.id],
						);
						expired = true;
					}
					return result;
				},
			);
			return connection;
		},
	);
	const blocked = await poll(credential);
	assert.ok(expired, "The lease expired between settlement and selection");
	assert.equal(blocked.status, 204);
	assert.equal(blocked.headers.get("Retry-After"), "1");
	assert.equal((await claim(credential)).turn.id, previous.turn.id);
});

for (const kind of ["fallback chat", "mail"] as const) {
	test(`a signed-out default chat does not take the grace period from ready ${kind}`, async (t) => {
		const credential = await issue(owner);
		const mail = kind === "mail";
		if (!mail)
			await db.query(
				"insert into doc_model_choice (owner_user_id, first_provider, second_provider) values ($1, 'claude', 'codex')",
				[owner],
			);
		const report = await mac.request(
			"/api/engine/doc/link/claim",
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${credential}`,
					"Doc-Link-Prompt-Boundary": "4",
					"Doc-Link-Backend": "claude",
				},
				body: JSON.stringify({
					providers: [
						{
							provider: "claude",
							readiness: "signed_out",
							mail_readiness: mail ? "ready" : null,
							resets_at: null,
							models: [],
						},
						{
							provider: "codex",
							readiness: mail ? null : "ready",
							resets_at: null,
							models: [],
						},
					],
				}),
			},
			backupEnv,
		);
		assert.equal(report.status, 204);
		await db.query(
			"update doc_link set last_seen_at = clock_timestamp() - interval '31 seconds' where owner_user_id = $1",
			[owner],
		);
		const channel = channelTest(t);
		const LIVE_CHANNEL = { getByName: () => ({ fetch: channel.fetch }) };
		const linkId = createHash("sha256").update(credential).digest("hex");
		assert.equal(
			(await connectLiveMac(LIVE_CHANNEL, owner, linkId)).status,
			101,
		);
		const [, socket] = channel.lastPair();
		assert.ok(socket);
		await channel.message(
			socket,
			JSON.stringify({ type: "readiness", readiness: "signed_out" }),
		);
		if (mail) await queueMailJudgment();
		else await askDoc();
		const model = t.mock.method(globalThis, "fetch", async () => reply());
		const env = { ...backupEnv, LIVE_CHANNEL };
		await tick(env);
		assert.equal(
			model.mock.callCount(),
			0,
			"A scalar report describes default chat only",
		);
		await channel.message(
			socket,
			JSON.stringify({
				type: "readiness",
				readiness: "signed_out",
				ready: [mail ? "mail" : "codex"],
			}),
		);
		await tick(env);
		assert.equal(model.mock.callCount(), 0);
	});
}

for (const readiness of [
	"ready",
	"signed_out",
	"plan_limited",
	"disconnected",
] as const) {
	test(`prepaid backup honors the Mac grace period based on a ${readiness} socket`, async (t) => {
		const credential = await issue(owner);
		assert.equal((await poll(credential)).status, 204);
		const channel = channelTest(t);
		const LIVE_CHANNEL = { getByName: () => ({ fetch: channel.fetch }) };
		if (readiness !== "disconnected") {
			const linkId = createHash("sha256").update(credential).digest("hex");
			assert.equal(
				(await connectLiveMac(LIVE_CHANNEL, owner, linkId)).status,
				101,
			);
			const [, socket] = channel.lastPair();
			assert.ok(socket);
			await channel.message(
				socket,
				JSON.stringify({ type: "readiness", readiness }),
			);
		}
		if (readiness === "ready" || readiness === "disconnected")
			await db.query(
				"update doc_link set last_seen_at = clock_timestamp() - interval '31 seconds' where owner_user_id = $1",
				[owner],
			);
		const { conversation_id, turn } = await askDoc();
		const model = t.mock.method(globalThis, "fetch", async () => reply());
		const env = { ...backupEnv, LIVE_CHANNEL };
		await tick(env);
		if (readiness === "ready") {
			assert.equal(model.mock.callCount(), 0);
			assert.equal((await chatTurn(conversation_id))?.state, "queued");
			await db.query(
				"update doc_turn set created_at = clock_timestamp() - interval '2 minutes' where id = $1",
				[turn.id],
			);
			await tick(env);
		}
		assert.equal(model.mock.callCount(), 1);
		assert.equal((await chatTurn(conversation_id))?.answered_by, "backup");
	});
}
