import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { runDocLink } from "../scripts/doc-link.ts";
import { backends } from "../scripts/doc-link-backends.ts";
import type { DocLinkReadiness } from "./doc-link.ts";

const engine = "https://engine.example.test/";
const credential = "a".repeat(43);
const empty = () => new Response(null, { status: 204 });
const docWork = { type: "notice", topic: "doc_work", seq: 1 };
const turnId = "11111111-1111-4111-8111-111111111111";

function turnClaim() {
	return Response.json({
		kind: "turn",
		claim_id: turnId,
		claim_until: new Date(Date.now() + 60_000).toISOString(),
		preference_details: [],
		turn: { question: "Synthetic test question", context: null },
		history: [],
	});
}

class FakeSocket extends EventTarget {
	readyState = 0;
	sent: string[] = [];
	closes = 0;

	open() {
		this.readyState = 1;
		this.dispatchEvent(new Event("open"));
		this.receive({ type: "hello", epoch: "test", seq: 0 });
	}

	receive(frame: object) {
		this.dispatchEvent(
			new MessageEvent("message", { data: JSON.stringify(frame) }),
		);
	}

	send(message: string) {
		assert.equal(this.readyState, 1);
		this.sent.push(message);
	}

	close() {
		this.closes++;
		this.readyState = 3;
		this.dispatchEvent(new Event("close"));
	}

	fail() {
		this.dispatchEvent(new Event("error"));
	}
}

function start(
	t: TestContext,
	reply: (request: Request) => Response | Promise<Response> = empty,
) {
	t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 0 });
	let signIn: "ready" | "signed_out" | undefined = "ready";
	let planLimited = false;
	t.mock.method(backends.claude, "signIn", async () => signIn);
	t.mock.method(backends.claude, "run", async () =>
		planLimited
			? { kind: "plan_limited" }
			: { kind: "answered", answer: { ready: true } },
	);
	const sockets: FakeSocket[] = [];
	const upgrades: { url: string; headers: Record<string, string> }[] = [];
	const claims: Request[] = [];
	const results: Request[] = [];
	let retries = 0;
	const stop = new AbortController();
	const runtime = {
		now: Date.now,
		wait: async () => {
			retries++;
			assert.ok(retries <= 1, "Unexpected request retries");
		},
		fetch: async (url: RequestInfo | URL, init?: RequestInit) => {
			const request = new Request(url, init);
			assert.equal(request.method, "POST");
			const path = new URL(request.url).pathname;
			if (path === "/api/engine/doc/link/claim") claims.push(request);
			else {
				assert.equal(path, "/api/engine/doc/link/result");
				results.push(request);
			}
			return reply(request);
		},
		live: {
			signal: stop.signal,
			connect(url: string, headers: Record<string, string>) {
				upgrades.push({ url, headers });
				const socket = new FakeSocket();
				sockets.push(socket);
				return socket;
			},
		},
	};
	const run = runDocLink(
		{ engine, credential, claude: "/synthetic/claude" },
		runtime,
	);
	t.after(async () => {
		stop.abort();
		await run;
	});
	return {
		sockets,
		upgrades,
		claims,
		results,
		retries: () => retries,
		stop,
		run,
		readiness(value: DocLinkReadiness | null) {
			signIn = value === "plan_limited" ? "ready" : (value ?? undefined);
			planLimited = value === "plan_limited";
		},
		async advance(ms: number) {
			t.mock.timers.tick(ms);
			await setImmediate();
		},
	};
}

function readinessFrame(readiness: DocLinkReadiness) {
	return JSON.stringify({ type: "readiness", readiness });
}

test("the Mac opens an authenticated socket and claims once before going idle", async (t) => {
	const link = start(t);
	assert.deepEqual(link.upgrades, [
		{
			url: "wss://engine.example.test/api/engine/doc/link/live",
			headers: { Authorization: `Bearer ${credential}` },
		},
	]);
	const [socket] = link.sockets;
	assert.ok(socket);
	assert.equal(link.claims.length, 0);
	socket.open();
	await setImmediate();
	assert.equal(link.claims.length, 1);
	assert.equal(link.claims[0]?.headers.get("Doc-Link-Readiness"), "ready");
	assert.deepEqual(socket.sent, [readinessFrame("ready")]);
	socket.receive({ type: "notice", topic: "doc_turn", seq: 2 });
	await link.advance(29_999);
	assert.deepEqual(socket.sent, [readinessFrame("ready")]);
	await link.advance(1);
	assert.equal(socket.sent.at(-1), "ping");
	await link.advance(30_000);
	assert.deepEqual(socket.sent, [readinessFrame("ready"), "ping", "ping"]);
	assert.equal(link.claims.length, 1);
});

test("work notices drain multiple claims and coalesce notices received during a claim", async (t) => {
	const firstWork = Promise.withResolvers<Response>();
	t.after(() => firstWork.resolve(empty()));
	let count = 0;
	const link = start(t, ({ url }) => {
		if (url.endsWith("/result")) return empty();
		count++;
		if (count === 2) return firstWork.promise;
		return empty();
	});
	const [socket] = link.sockets;
	assert.ok(socket);
	socket.open();
	await setImmediate();
	socket.receive(docWork);
	await setImmediate();
	assert.equal(link.claims.length, 2);
	socket.receive(docWork);
	socket.receive(docWork);
	await setImmediate();
	assert.equal(link.claims.length, 2);
	firstWork.resolve(turnClaim());
	await setImmediate();
	assert.equal(link.claims.length, 4);
	assert.deepEqual(await link.results[0]?.json(), {
		claim_id: turnId,
		kind: "answered",
		answer: { ready: true },
	});
});

test("freeing a saturated lead job slot resumes the drain", async (t) => {
	const release = Promise.withResolvers<Response>();
	const secondJob = Promise.withResolvers<void>();
	t.after(() => release.resolve(empty()));
	t.after(() => secondJob.resolve());
	let count = 0;
	const link = start(t, ({ url }) => {
		if (url.endsWith("/result"))
			return link.results.length === 1 ? release.promise : empty();
		if (++count > 2) return empty();
		const id = `${count}1111111-1111-4111-8111-111111111111`;
		return Response.json({
			kind: "lead_child",
			claim_id: id,
			claim_until: new Date(60_000).toISOString(),
			job: { id, lead_id: id, prompt: "Synthetic lead job" },
			lead: {},
			clarification: null,
			preference_details: [],
		});
	});
	let childRuns = 0;
	const runChild: typeof backends.claude.run = async (
		_binary,
		_timeout,
		task,
	) => {
		if (task.input === '{"readiness":true}')
			return { kind: "answered", answer: { ready: true } };
		if (++childRuns === 2) await secondJob.promise;
		return { kind: "answered", answer: { kind: "ready", text: "Done" } };
	};
	t.mock.method(backends.claude, "run", runChild);
	const [socket] = link.sockets;
	assert.ok(socket);
	socket.open();
	await setImmediate();
	assert.equal(link.claims.length, 3);
	assert.doesNotMatch(
		link.claims[2]?.headers.get("Doc-Link-Work") ?? "",
		/lead_children/,
	);
	release.resolve(empty());
	await setImmediate();
	assert.equal(link.claims.length, 4);
	assert.match(
		link.claims[3]?.headers.get("Doc-Link-Work") ?? "",
		/lead_children/,
	);
	secondJob.resolve();
	await setImmediate();
	assert.equal(link.claims.length, 4);
});

test("reset and a batch containing work both wake an idle Mac", async (t) => {
	const link = start(t);
	const [socket] = link.sockets;
	assert.ok(socket);
	socket.open();
	await setImmediate();
	socket.receive({ type: "reset", epoch: "new-test", seq: 1 });
	await setImmediate();
	assert.equal(link.claims.length, 2);
	socket.receive({ type: "batch", notices: [{ topic: "doc_turn" }, docWork] });
	await setImmediate();
	assert.equal(link.claims.length, 3);
});

test("local readiness changes are sent without another claim and replayed on reconnect", async (t) => {
	const link = start(t);
	const [socket] = link.sockets;
	assert.ok(socket);
	socket.open();
	await setImmediate();
	link.readiness("signed_out");
	await link.advance(300_000);
	assert.equal(socket.sent.at(-1), readinessFrame("signed_out"));
	link.readiness("plan_limited");
	await link.advance(30_000);
	assert.equal(socket.sent.at(-1), readinessFrame("plan_limited"));
	assert.equal(link.claims.length, 1);
	socket.close();
	await link.advance(1_000);
	const replacement = link.sockets[1];
	assert.ok(replacement);
	replacement.open();
	await setImmediate();
	assert.deepEqual(replacement.sent, [readinessFrame("plan_limited")]);
	assert.equal(link.claims.length, 2);
});

for (const { unready, checkAfter } of [
	{ unready: "signed_out", checkAfter: 30_000 },
	{ unready: "plan_limited", checkAfter: 300_000 },
	{ unready: null, checkAfter: 30_000 },
] satisfies { unready: DocLinkReadiness | null; checkAfter: number }[]) {
	test(`the Mac drains queued work on recovery from ${unready ?? "unknown readiness"}`, async (t) => {
		let queued = false;
		const link = start(t, (request) => {
			if (!queued || request.headers.get("Doc-Link-Readiness") !== "ready")
				return empty();
			queued = false;
			return turnClaim();
		});
		const [socket] = link.sockets;
		assert.ok(socket);
		link.readiness(unready);
		socket.open();
		await setImmediate();
		assert.equal(link.claims.length, 1);
		queued = true;
		socket.receive(docWork);
		await setImmediate();
		assert.equal(link.claims.length, 2);
		assert.equal(link.results.length, 0);

		link.readiness("ready");
		await link.advance(checkAfter);
		assert.equal(socket.sent.at(-1), readinessFrame("ready"));
		assert.equal(link.claims.length, 4);
		assert.deepEqual(await link.results[0]?.json(), {
			claim_id: turnId,
			kind: "answered",
			answer: { ready: true },
		});
		await link.advance(300_000);
		assert.equal(link.claims.length, 4);
		assert.equal(link.sockets.length, 1);
	});
}

test("reconnect delays cap at a minute and restart at one second after success", async (t) => {
	const link = start(t);
	const delays = [1, 2, 4, 8, 16, 32, 60, 60, 60, 60, 60, 60];
	for (const [index, seconds] of delays.entries()) {
		const socket = link.sockets[index];
		assert.ok(socket);
		socket.fail();
		await link.advance(seconds * 1_000 - 1);
		assert.equal(link.sockets.length, index + 1);
		await link.advance(1);
		assert.equal(link.sockets.length, index + 2);
	}
	assert.equal(link.claims.length, 0);
	const socket = link.sockets.at(-1);
	assert.ok(socket);
	socket.open();
	await setImmediate();
	assert.equal(link.claims.length, 1);
	socket.close();
	await link.advance(999);
	assert.equal(link.sockets.length, delays.length + 1);
	await link.advance(1);
	assert.equal(link.sockets.length, delays.length + 2);
});

test("shutdown closes an open socket and stops claims, pings, and reconnects", async (t) => {
	const active = Promise.withResolvers<Response>();
	t.after(() => active.resolve(empty()));
	const link = start(t, () => active.promise);
	const [socket] = link.sockets;
	assert.ok(socket);
	socket.open();
	await setImmediate();
	assert.equal(link.claims.length, 1);
	socket.receive(docWork);
	link.stop.abort();
	assert.equal(socket.closes, 1);
	active.resolve(empty());
	await link.run;
	await link.advance(300_000);
	assert.equal(link.sockets.length, 1);
	assert.equal(link.claims.length, 1);
	assert.deepEqual(socket.sent, [readinessFrame("ready")]);
});

test("shutdown cancels a reconnect already waiting on backoff", async (t) => {
	const link = start(t);
	const [socket] = link.sockets;
	assert.ok(socket);
	socket.fail();
	link.stop.abort();
	await link.run;
	await link.advance(1_000);
	assert.equal(link.sockets.length, 1);
});

test("a failed claim is retried and a rejected credential ends the runner", async (t) => {
	let count = 0;
	const link = start(
		t,
		() => new Response(null, { status: ++count === 1 ? 503 : 401 }),
	);
	const [socket] = link.sockets;
	assert.ok(socket);
	socket.open();
	await setImmediate();
	assert.equal(link.claims.length, 2);
	assert.equal(link.retries(), 1);
	assert.equal(socket.closes, 1);
	await link.run;
	await link.advance(60_000);
	assert.equal(link.sockets.length, 1);
});
