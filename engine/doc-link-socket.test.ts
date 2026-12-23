import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempDisposable } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { connectDocSocket, runDocLink } from "../scripts/doc-link.ts";
import { backends } from "../scripts/doc-link-backends.ts";
import type { DocLinkReadiness } from "./doc-link.ts";
import { type DocLiveReady, docCatalogReport } from "./doc-models.ts";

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
	answerPings = true;

	open(hello: object | null = { type: "hello", epoch: "test", seq: 0 }) {
		this.readyState = 1;
		this.dispatchEvent(new Event("open"));
		if (hello) this.receive(hello);
	}

	receive(frame: object) {
		this.receiveText(JSON.stringify(frame));
	}

	receiveText(data: string) {
		this.dispatchEvent(new MessageEvent("message", { data }));
	}

	send(message: string) {
		assert.equal(this.readyState, 1);
		this.sent.push(message);
		if (message === "ping" && this.answerPings) this.receiveText("pong");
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
	config: Parameters<typeof runDocLink>[0] = {
		engine,
		credential,
		claude: "/synthetic/claude",
	},
	notify?: (notification: { message: string }) => Promise<void>,
) {
	t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 0 });
	let signIn: "ready" | "signed_out" | undefined = "ready";
	t.mock.method(backends.claude, "signIn", async () => signIn);
	t.mock.method(backends.claude, "run", async () => ({
		kind: "answered",
		answer: { ready: true },
	}));
	const sockets: FakeSocket[] = [];
	const upgrades: { url: string; headers: Record<string, string> }[] = [];
	const claims: Request[] = [];
	const results: Request[] = [];
	const pings: Request[] = [];
	const notifications: object[] = [];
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
			const path = new URL(request.url).pathname;
			if (path.endsWith("/work/claim")) return Response.json({ claim: null });
			if (path.startsWith("/api/engine/doc/link/partner-pings/")) {
				assert.equal(request.method, "GET");
				pings.push(request);
				return reply(request);
			}
			assert.equal(request.method, "POST");
			if (path === "/api/engine/doc/link/claim") claims.push(request);
			else {
				assert.equal(path, "/api/engine/doc/link/result");
				results.push(request);
			}
			return reply(request);
		},
		live: {
			signal: stop.signal,
			async notify(notification: { message: string }) {
				await notify?.(notification);
				notifications.push(notification);
			},
			connect(url: string, headers: Record<string, string>) {
				upgrades.push({ url, headers });
				const socket = new FakeSocket();
				sockets.push(socket);
				return socket;
			},
		},
	};
	const run = runDocLink(config, runtime);
	t.after(async () => {
		stop.abort();
		await run;
	});
	return {
		sockets,
		upgrades,
		claims,
		results,
		pings,
		notifications,
		retries: () => retries,
		stop,
		run,
		readiness(value: "ready" | "signed_out" | null) {
			signIn = value ?? undefined;
		},
		async advance(ms: number) {
			t.mock.timers.tick(ms);
			await setImmediate();
		},
	};
}

function readinessFrame(
	readiness: DocLinkReadiness,
	ready: DocLiveReady = readiness === "ready" ? ["claude", "mail"] : [],
) {
	return JSON.stringify({ type: "readiness", readiness, ready });
}

test("Node opens the Doc socket only with the exact bearer header", async () => {
	const expected = `Bearer ${credential}`;
	await using server = createServer();
	let received: string[] | undefined;
	server.on("upgrade", (request, socket) => {
		received = request.headersDistinct.authorization;
		if (request.headers.authorization !== expected) {
			socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n");
			return;
		}
		const accept = createHash("sha1")
			.update(
				`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`,
			)
			.digest("base64");
		socket.end(
			`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
		);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	assert.ok(address && typeof address === "object");
	const url = `ws://127.0.0.1:${address.port}/api/engine/doc/link/live`;
	for (const authorization of [expected, undefined, "Bearer wrong"]) {
		const socket = connectDocSocket(
			url,
			authorization ? { Authorization: authorization } : {},
		);
		const outcome = await new Promise<string>((resolve) => {
			socket.addEventListener("open", () => resolve("open"));
			socket.addEventListener("error", () => resolve("error"));
		});
		assert.deepEqual(received, authorization ? [authorization] : undefined);
		assert.equal(outcome, authorization === expected ? "open" : "error");
		if (outcome === "error") assert.equal(socket.readyState, WebSocket.CLOSED);
	}
});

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

test("a batch without a Doc work notice leaves the Mac idle", async (t) => {
	const link = start(t);
	const [socket] = link.sockets;
	assert.ok(socket);
	socket.open();
	await setImmediate();
	assert.equal(link.claims.length, 1);
	socket.receive({ type: "batch", notices: [{ topic: "doc_turn" }] });
	await setImmediate();
	assert.equal(link.claims.length, 1);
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
	assert.equal(link.claims.length, 1);
	socket.close();
	await link.advance(1_000);
	const replacement = link.sockets[1];
	assert.ok(replacement);
	replacement.open();
	await setImmediate();
	assert.deepEqual(replacement.sent, [readinessFrame("signed_out")]);
	assert.equal(link.claims.length, 2);
});

test("an idle retry reports a changed failure reason to the Engine", async (t) => {
	const link = start(t);
	const [socket] = link.sockets;
	assert.ok(socket);
	const timeout = "The sign-in check timed out after 5 seconds.";
	const exited = "The sign-in check ended with an error.";
	let reason = timeout;
	t.mock.method(backends.claude, "signIn", async () => ({ reason }));
	t.mock.method(console, "error", () => {});
	socket.open();
	await setImmediate();
	assert.equal(link.claims.length, 1);

	reason = exited;
	await link.advance(30_000);
	await link.advance(30_000);

	const reports = await Promise.all(
		link.claims.map(async (request) =>
			docCatalogReport.parse(await request.json()),
		),
	);
	assert.deepEqual(
		reports.map(({ providers }) => [
			providers[0]?.readiness,
			providers[0]?.unavailable_reason,
		]),
		[
			[null, timeout],
			[null, exited],
		],
	);
	assert.deepEqual(socket.sent, ["ping", "ping"]);
});

for (const { unready, checkAfter } of [
	{ unready: "signed_out", checkAfter: 30_000 },
	{ unready: null, checkAfter: 30_000 },
] satisfies { unready: "signed_out" | null; checkAfter: number }[]) {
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

test("reconnect delays cap at a minute and restart at one second after a verified pong", async (t) => {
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
	await link.advance(30_000);
	assert.equal(socket.sent.at(-1), "ping");
	socket.close();
	await link.advance(999);
	assert.equal(link.sockets.length, delays.length + 1);
	await link.advance(1);
	assert.equal(link.sockets.length, delays.length + 2);
});

test("opening and receiving unsolicited pongs does not reset backoff on a flapping socket", async (t) => {
	const link = start(t);
	for (const [index, delay] of [1_000, 2_000, 4_000].entries()) {
		const socket = link.sockets[index];
		assert.ok(socket);
		socket.open();
		socket.receiveText("pong");
		socket.close();
		await link.advance(delay - 1);
		assert.equal(link.sockets.length, index + 1);
		await link.advance(1);
		assert.equal(link.sockets.length, index + 2);
	}
});

test("a socket missing a pong closes and reconnects without an external close", async (t) => {
	const link = start(t);
	const [socket] = link.sockets;
	assert.ok(socket);
	socket.answerPings = false;
	socket.open();
	await setImmediate();
	await link.advance(30_000);
	assert.equal(socket.sent.at(-1), "ping");
	await link.advance(29_999);
	assert.equal(socket.closes, 0);
	await link.advance(1);
	assert.equal(socket.closes, 1);
	assert.deepEqual(socket.sent, [readinessFrame("ready"), "ping"]);
	await link.advance(999);
	assert.equal(link.sockets.length, 1);
	await link.advance(1);
	const replacement = link.sockets[1];
	assert.ok(replacement);
	replacement.open();
	await setImmediate();
	assert.equal(link.claims.length, 2);
});

test("mail recovery wakes the drain while default chat stays ready", async (t) => {
	const link = start(t);
	let mailReady = false;
	const signIn: typeof backends.claude.signIn = async (_binary, tools) =>
		tools || mailReady ? "ready" : "signed_out";
	t.mock.method(backends.claude, "signIn", signIn);
	const [socket] = link.sockets;
	assert.ok(socket);
	socket.open();
	await setImmediate();
	assert.equal(link.claims.length, 1);
	assert.doesNotMatch(
		link.claims[0]?.headers.get("Doc-Link-Work") ?? "",
		/judgment/,
	);

	mailReady = true;
	await link.advance(30_000);
	assert.equal(link.claims.length, 2);
	assert.match(link.claims[1]?.headers.get("Doc-Link-Work") ?? "", /judgment/);
	assert.deepEqual(socket.sent, [
		readinessFrame("ready", ["claude"]),
		"ping",
		readinessFrame("ready"),
	]);
	await link.advance(300_000);
	assert.equal(link.claims.length, 2);
});

test("alternate chat recovery wakes the drain while default chat stays ready", async (t) => {
	await using codexHome = await mkdtempDisposable(join(tmpdir(), "doc-codex-"));
	const initialClaim = Promise.withResolvers<void>();
	const recoveredClaim = Promise.withResolvers<void>();
	let codexReady = false;
	const link = start(
		t,
		() => {
			if (codexReady) recoveredClaim.resolve();
			else initialClaim.resolve();
			return empty();
		},
		{
			engine,
			credential,
			default_backend: "claude",
			codex_home: codexHome.path,
			backends: [
				{ backend: "claude", binary: "/synthetic/claude" },
				{ backend: "codex", binary: "/synthetic/codex" },
			],
		},
	);
	t.mock.method(backends.codex, "signIn", async () =>
		codexReady ? "ready" : "signed_out",
	);
	t.mock.method(backends.codex, "models", async () => []);
	t.mock.method(backends.codex, "run", async () => {
		return { kind: "answered", answer: { ready: true } };
	});
	const [socket] = link.sockets;
	assert.ok(socket);
	socket.open();
	await initialClaim.promise;
	assert.equal(link.claims.length, 1);
	const [initial] = link.claims;
	assert.ok(initial);
	assert.equal(
		docCatalogReport.parse(await initial.json()).providers[1]?.readiness,
		"signed_out",
	);

	codexReady = true;
	await link.advance(30_000);
	await recoveredClaim.promise;
	assert.equal(link.claims.length, 2);
	const recovered = link.claims[1];
	assert.ok(recovered);
	assert.equal(
		docCatalogReport.parse(await recovered.json()).providers[1]?.readiness,
		"ready",
	);
	assert.deepEqual(socket.sent, [
		readinessFrame("ready"),
		"ping",
		readinessFrame("ready", ["claude", "codex", "mail"]),
	]);
});

for (const delayed of ["response", "body"]) {
	test(`shutdown discards a successful claim when its ${delayed} arrives late`, async (t) => {
		const active = Promise.withResolvers<Response>();
		const body = Promise.withResolvers<unknown>();
		t.after(() => {
			active.resolve(empty());
			body.resolve(undefined);
		});
		const link = start(t, ({ url }) =>
			url.endsWith("/claim") ? active.promise : empty(),
		);
		const model = t.mock.method(backends.claude, "run", async () => ({
			kind: "answered",
			answer: { ready: true },
		}));
		const [socket] = link.sockets;
		assert.ok(socket);
		socket.open();
		await setImmediate();
		assert.equal(link.claims.length, 1);
		const probes = model.mock.callCount();
		const response = turnClaim();
		if (delayed === "body") {
			const read = t.mock.method(response, "json", () => body.promise);
			active.resolve(response);
			await setImmediate();
			assert.equal(read.mock.callCount(), 1);
		}
		link.stop.abort();
		active.resolve(response);
		body.resolve(await turnClaim().json());
		await link.run;
		assert.equal(model.mock.callCount(), probes);
		assert.equal(link.results.length, 0);
	});
}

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

test("partner pings display once across socket replay without waking the Doc claim loop", async (t) => {
	const secondId = "22222222-2222-4222-8222-222222222222";
	const link = start(t, (request) => {
		if (request.url.endsWith(turnId))
			return Response.json({
				kind: "note",
				author: "Joe",
				message: "Can you check the example plan?",
				subtitle: "Example Deal",
			});
		if (request.url.endsWith(secondId))
			return Response.json({
				kind: "assignment",
				author: "Dell",
				message: "Review the example plan",
				subtitle: "Example Deal",
			});
		return empty();
	});
	const [socket] = link.sockets;
	assert.ok(socket);
	socket.open();
	await setImmediate();
	const ping = {
		type: "notice",
		topic: "partner_ping",
		id: turnId,
		version: null,
		seq: 1,
	};
	socket.receive(ping);
	socket.receive({ ...ping, seq: 2 });
	await setImmediate();
	assert.deepEqual(link.notifications, [
		{
			title: "❓ Note from Joe — needs your answer",
			subtitle: "Example Deal",
			message: "Can you check the example plan?",
		},
	]);
	assert.equal(link.pings.length, 1);
	assert.equal(
		link.pings[0]?.headers.get("Authorization"),
		`Bearer ${credential}`,
	);
	assert.equal(link.claims.length, 1);

	socket.close();
	await link.advance(1_000);
	assert.equal(
		new URL(link.upgrades[1]?.url ?? engine).searchParams.get("after"),
		"test:2",
	);
	const reopened = link.sockets[1];
	assert.ok(reopened);
	reopened.open(null);
	reopened.receive({ ...ping, seq: 3 });
	reopened.receive({ ...ping, id: secondId, seq: 4 });
	reopened.receive({ type: "hello", epoch: "test", seq: 4 });
	await setImmediate();
	assert.equal(link.notifications.length, 2);
	assert.deepEqual(link.notifications[1], {
		title: "ℹ️ Next step from Dell — FYI",
		subtitle: "Example Deal",
		message: "Review the example plan",
	});
	assert.equal(link.pings.length, 2);
	assert.equal(link.claims.length, 2);
});

test("a failed partner ping read reconnects from the last handled notice", async (t) => {
	let attempts = 0;
	const link = start(t, (request) => {
		if (!request.url.endsWith(turnId)) return empty();
		if (++attempts === 1) return new Response(null, { status: 503 });
		return Response.json({
			kind: "note",
			author: "Dell",
			message: "FYI the example plan is ready",
			subtitle: "Example Deal",
		});
	});
	const [socket] = link.sockets;
	assert.ok(socket);
	socket.open();
	await setImmediate();
	const ping = {
		type: "notice",
		topic: "partner_ping",
		id: turnId,
		version: null,
		seq: 1,
	};
	socket.receive(ping);
	await setImmediate();
	assert.equal(socket.closes, 1);
	assert.deepEqual(link.notifications, []);
	await link.advance(1_000);
	assert.equal(
		new URL(link.upgrades[1]?.url ?? engine).searchParams.get("after"),
		"test:0",
	);
	const reopened = link.sockets[1];
	assert.ok(reopened);
	reopened.open(null);
	reopened.receive(ping);
	reopened.receive({ type: "hello", epoch: "test", seq: 1 });
	await setImmediate();
	assert.deepEqual(link.notifications, [
		{
			title: "ℹ️ Note from Dell — FYI",
			subtitle: "Example Deal",
			message: "FYI the example plan is ready",
		},
	]);
	assert.equal(attempts, 2);
});

test("a rejected notifier keeps the Doc socket open and lets the next banner through", async (t) => {
	const warning = t.mock.method(console, "warn", () => {});
	const nextId = "22222222-2222-4222-8222-222222222222";
	const link = start(
		t,
		(request) => {
			if (!request.url.includes("/partner-pings/")) return empty();
			return Response.json({
				kind: "assignment",
				author: "Joe",
				message: request.url.endsWith(turnId)
					? "Example failed banner"
					: "Example next banner",
				subtitle: "",
			});
		},
		undefined,
		async ({ message }) => {
			if (message === "Example failed banner") throw new Error(message);
		},
	);
	const [socket] = link.sockets;
	assert.ok(socket);
	socket.open();
	await setImmediate();
	const ping = {
		type: "notice",
		topic: "partner_ping",
		id: turnId,
		version: null,
		seq: 1,
	};
	socket.receive(ping);
	socket.receive({ ...ping, seq: 2 });
	socket.receive({ ...ping, id: nextId, seq: 3 });
	socket.receive({ ...docWork, seq: 4 });
	await setImmediate();
	assert.equal(socket.closes, 0);
	assert.equal(link.claims.length, 2);
	assert.equal(link.pings.length, 2);
	assert.partialDeepStrictEqual(link.notifications, [
		{ message: "Example next banner" },
	]);
	assert.equal(warning.mock.callCount(), 1);
	assert.doesNotMatch(
		JSON.stringify(warning.mock.calls[0]?.arguments),
		/Example failed banner/,
	);

	socket.close();
	await link.advance(1_000);
	assert.equal(
		new URL(link.upgrades[1]?.url ?? engine).searchParams.get("after"),
		"test:4",
	);
});

for (const { status, reconnects } of [
	{ status: 403, reconnects: false },
	{ status: 503, reconnects: true },
]) {
	test(`a persistent partner ping read failure (${status}) leaves later banners deliverable`, async (t) => {
		const warning = t.mock.method(console, "warn", () => {});
		const nextId = "22222222-2222-4222-8222-222222222222";
		const link = start(t, (request) => {
			if (request.url.endsWith(turnId)) return new Response(null, { status });
			if (!request.url.endsWith(nextId)) return empty();
			return Response.json({
				kind: "note",
				author: "Joe",
				message: "Example next banner",
				subtitle: "",
			});
		});
		const [socket] = link.sockets;
		assert.ok(socket);
		socket.open();
		await setImmediate();
		const ping = {
			type: "notice",
			topic: "partner_ping",
			id: turnId,
			version: null,
			seq: 1,
		};
		socket.receive(ping);
		await setImmediate();
		assert.equal(socket.closes, Number(reconnects));
		let current = socket;
		if (reconnects) {
			await link.advance(1_000);
			const replacement = link.sockets[1];
			assert.ok(replacement);
			current = replacement;
			current.open(null);
			current.receive(ping);
			current.receive({ type: "hello", epoch: "test", seq: 1 });
		}
		current.receive({ ...ping, seq: 2 });
		current.receive({ ...ping, id: nextId, seq: 3 });
		await setImmediate();
		assert.equal(current.closes, 0);
		assert.equal(link.pings.length, 2 + Number(reconnects));
		assert.partialDeepStrictEqual(link.notifications, [
			{ message: "Example next banner" },
		]);
		assert.equal(warning.mock.callCount(), 1);
	});
}
