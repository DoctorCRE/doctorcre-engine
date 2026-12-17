import type { TestContext } from "node:test";
import { LiveChannel } from "./channel.ts";
import type { ChannelState } from "./core.ts";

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

export function channelTest(
	t: TestContext,
	overrides?: {
		LIVE_DOOR: Partial<
			ConstructorParameters<typeof LiveChannel>[1]["LIVE_DOOR"]
		>;
	},
) {
	const env = {
		LIVE_DOOR: {
			due: async () => false,
			phonePush: async () => {},
			dueReplies: async () => ({ notices: [], nextReadyAt: undefined }),
			callAccess: async () => null,
			...overrides?.LIVE_DOOR,
		},
	};
	const sockets = new Map<FakeSocket, string[]>();
	const pairs: FakeSocket[] = [];
	const values = new Map<string, string>();
	const autoResponses: { request: string; response: string }[] = [];
	let writes = 0;
	const kv = {
		get<T>(key: string): T | undefined {
			const entry = values.get(key);
			return entry === undefined ? undefined : JSON.parse(entry);
		},
		put<T>(key: string, value: T) {
			writes++;
			values.set(key, JSON.stringify(value));
		},
	};
	let alarmAt: number | null = null;
	const background: Promise<unknown>[] = [];
	const context = {
		waitUntil(promise: Promise<unknown>) {
			background.push(promise);
		},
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
			constructor(body?: BodyInit | null, init?: ResponseInit) {
				super(body, init?.status === 101 ? { ...init, status: 200 } : init);
				if (init?.status === 101) {
					Object.defineProperties(this, {
						status: { value: 101 },
						webSocket: { value: init.webSocket },
					});
				}
			}
		},
	);
	let channel = new LiveChannel(context, env);
	return {
		context,
		autoResponses,
		seed: (state: ChannelState) => kv.put("channel", state),
		alarmAt: () => alarmAt,
		writes: () => writes,
		stored: () => JSON.stringify([...values]),
		async settleBackground() {
			await Promise.all(background.splice(0));
		},
		wake() {
			channel = new LiveChannel(context, env);
		},
		fetch: (request: Request) => channel.fetch(request),
		message: (socket: FakeSocket, message: string | ArrayBuffer) =>
			channel.webSocketMessage(socket, message),
		close: (socket: FakeSocket) => channel.webSocketClose(socket),
		lastPair: () => pairs.slice(-2),
		alarm() {
			alarmAt = null;
			return channel.alarm();
		},
	};
}
