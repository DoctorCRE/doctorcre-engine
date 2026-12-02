import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { LiveChannel } from "./channel.ts";
import { createChannelState, publishNotices } from "./core.ts";

class FakeSocket {
	readonly frames: unknown[] = [];
	attachment: unknown;
	closed: { code: number; reason: string | undefined } | undefined;
	readyState = WebSocket.OPEN;

	send(frame: string) {
		this.frames.push(JSON.parse(frame));
	}
	serializeAttachment(attachment: unknown) {
		this.attachment = structuredClone(attachment);
	}
	deserializeAttachment() {
		return structuredClone(this.attachment);
	}
	close(code = 1000, reason?: string) {
		this.readyState = WebSocket.CLOSING;
		this.closed = { code, reason };
	}
}

function replaceGlobal(t: TestContext, name: string, value: unknown) {
	const previous = Reflect.getOwnPropertyDescriptor(globalThis, name);
	Reflect.defineProperty(globalThis, name, { configurable: true, value });
	t.after(() => {
		if (previous) Reflect.defineProperty(globalThis, name, previous);
		else Reflect.deleteProperty(globalThis, name);
	});
}

const now = 1_900_000_000_000;
const user = "00000000-0000-4000-8000-000000000001";
const sameSession = "a".repeat(64);
const otherSession = "b".repeat(64);
type ConnectOptions = { session?: string; expires?: number; after?: string };

function harness(t: TestContext) {
	t.mock.timers.enable({ apis: ["Date"], now });
	const sockets = new Map<FakeSocket, string[]>();
	const pairs: FakeSocket[] = [];
	const values = new Map<string, string>();
	const autoResponses: { request: string; response: string }[] = [];
	const kv = {
		get<T>(key: string): T | undefined {
			const entry = values.get(key);
			return entry === undefined ? undefined : JSON.parse(entry);
		},
		put<T>(key: string, value: T) {
			values.set(key, JSON.stringify(value));
		},
	};
	let alarmAt: number | null = null;
	const context = {
		storage: {
			kv,
			async setAlarm(at: number | Date) {
				alarmAt = Number(at);
			},
			async deleteAlarm() {
				alarmAt = null;
			},
		},
		acceptWebSocket(socket: FakeSocket, tags: string[]) {
			sockets.set(socket, tags);
		},
		getWebSockets(tag?: string) {
			return [...sockets]
				.filter(([, tags]) => !tag || tags.includes(tag))
				.map(([socket]) => socket);
		},
		getTags: (socket: FakeSocket) => sockets.get(socket) ?? [],
		setWebSocketAutoResponse(pair: { request: string; response: string }) {
			autoResponses.push({ request: pair.request, response: pair.response });
		},
	};
	replaceGlobal(
		t,
		"WebSocketPair",
		class {
			0 = new FakeSocket();
			1 = new FakeSocket();
			constructor() {
				pairs.push(this[0], this[1]);
			}
		},
	);
	replaceGlobal(
		t,
		"WebSocketRequestResponsePair",
		class {
			request: string;
			response: string;
			constructor(request: string, response: string) {
				this.request = request;
				this.response = response;
			}
		},
	);
	replaceGlobal(
		t,
		"Response",
		class extends Response {
			#status: number;
			webSocket: WebSocket | null;
			constructor(body?: BodyInit | null, init?: ResponseInit) {
				super(body, {
					...init,
					status: init?.status === 101 ? 200 : (init?.status ?? 200),
				});
				this.#status = init?.status ?? 200;
				this.webSocket = init?.webSocket ?? null;
			}
			override get status() {
				return this.#status;
			}
		},
	);
	let channel = new LiveChannel(context, {});
	return {
		context,
		autoResponses,
		seed: (state: ReturnType<typeof createChannelState>) =>
			kv.put("channel", state),
		alarmAt: () => alarmAt,
		wake() {
			channel = new LiveChannel(context, {});
		},
		async connect({
			session = sameSession,
			expires = now + 1000,
			after,
		}: ConnectOptions = {}) {
			const url = new URL("https://live-channel.internal/tab");
			if (after !== undefined) url.searchParams.set("after", after);
			const response = await channel.fetch(
				new Request(url, {
					headers: {
						Upgrade: "websocket",
						"x-live-user": user,
						"x-live-session": session,
						"x-live-expiry": String(expires),
					},
				}),
			);
			return response;
		},
		async tab(options?: ConnectOptions) {
			const response = await this.connect(options);
			assert.equal(response.status, 101);
			assert.equal(response.webSocket, pairs.at(-2));
			const socket = pairs.at(-1);
			assert.ok(socket);
			return socket;
		},
		signOut: (session = sameSession) =>
			channel.fetch(
				new Request("https://live-channel.internal/session", {
					method: "DELETE",
					headers: {
						"x-live-session": session,
						"x-live-expiry": String(now + 1000),
					},
				}),
			),
		alarm() {
			alarmAt = null;
			return channel.alarm();
		},
	};
}

test("upgrade uses hibernation tags, a minimal attachment and automatic ping/pong", async (t) => {
	const h = harness(t);
	const first = await h.tab();
	assert.deepEqual(h.autoResponses, [{ request: "ping", response: "pong" }]);
	assert.deepEqual(h.context.getTags(first), [
		"tab",
		`user:${user}`,
		`session:${sameSession}`,
	]);
	assert.deepEqual(first.attachment, {
		userId: user,
		sessionExpiresAt: now + 1000,
	});
	const [hello] = first.frames;
	assert.partialDeepStrictEqual(hello, { type: "hello", seq: 0 });
	assert.ok(
		typeof hello === "object" &&
			hello &&
			"epoch" in hello &&
			typeof hello.epoch === "string" &&
			hello.epoch,
	);
	h.wake();
	assert.deepEqual((await h.tab()).frames, [hello]);
});

test("a reconnect replays matching notices then says hello, or resets an invalid cursor", async (t) => {
	const h = harness(t);
	const state = createChannelState("saved-epoch");
	publishNotices(
		state,
		h.context,
		[
			{ topic: "deal", id: "deal-1", version: 4, audience: { kind: "tabs" } },
			{
				topic: "home_mark",
				id: "mark-2",
				version: 5,
				audience: { kind: "user_tabs", userId: "someone-else" },
			},
		],
		now,
	);
	h.seed(state);
	h.wake();
	assert.deepEqual((await h.tab({ after: "saved-epoch:0" })).frames, [
		{ type: "notice", seq: 1, topic: "deal", id: "deal-1", version: 4 },
		{ type: "hello", epoch: "saved-epoch", seq: 2 },
	]);
	assert.deepEqual((await h.tab({ after: "different-epoch:0" })).frames, [
		{ type: "reset", epoch: "saved-epoch", seq: 2 },
	]);
});

test("an idle tab expires at its session deadline even after hibernation", async (t) => {
	const h = harness(t);
	const first = await h.tab();
	const later = await h.tab({ session: otherSession, expires: now + 2000 });
	assert.equal(h.alarmAt(), now + 1000);
	h.wake();
	t.mock.timers.setTime(now + 999);
	await h.alarm();
	assert.equal(first.readyState, WebSocket.OPEN);
	assert.equal(h.alarmAt(), now + 1000);
	t.mock.timers.setTime(now + 1000);
	await h.alarm();
	assert.equal(first.closed?.code, 1008);
	assert.equal(later.readyState, WebSocket.OPEN);
	assert.equal(h.alarmAt(), now + 2000);
	assert.equal((await h.connect()).status, 401);
	t.mock.timers.setTime(now + 2000);
	await h.alarm();
	assert.equal(later.closed?.code, 1008);
	assert.equal(h.alarmAt(), null);
});

test("sign-out closes only the matching session and refuses a late upgrade", async (t) => {
	const h = harness(t);
	const tabs = [await h.tab(), await h.tab()];
	const other = await h.tab({ session: otherSession });
	assert.equal((await h.signOut()).status, 204);
	assert.deepEqual(
		tabs.map((tab) => tab.closed?.code),
		[1000, 1000],
	);
	assert.equal(other.closed, undefined);
	h.wake();
	assert.equal((await h.connect()).status, 401);
	assert.equal(other.closed, undefined);
});
