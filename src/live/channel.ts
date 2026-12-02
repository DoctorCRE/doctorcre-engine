import { z } from "zod";
import {
	type ChannelState,
	connectSocket,
	createChannelState,
	type LiveSocket,
	tabTags,
} from "./core.ts";

export const tabHeaders = {
	user: "x-live-user",
	session: "x-live-session",
	expiry: "x-live-expiry",
};

export function isWebSocketUpgrade(request: Request) {
	return request.headers.get("Upgrade")?.toLowerCase() === "websocket";
}

type LiveChannelEnv = { LIVE_DOOR?: Service };
type TabSocket = Pick<
	WebSocket,
	"close" | "readyState" | "deserializeAttachment"
> &
	LiveSocket;
type ChannelContext = Pick<DurableObjectState, "setWebSocketAutoResponse"> & {
	acceptWebSocket(socket: TabSocket, tags: string[]): void;
	getWebSockets(tag?: string): readonly TabSocket[];
	getTags(socket: TabSocket): readonly string[];
	storage: Pick<DurableObjectStorage, "setAlarm" | "deleteAlarm"> & {
		kv: Pick<SyncKvStorage, "get" | "put">;
	};
};

const attachment = z.object({
	userId: z.guid(),
	sessionExpiresAt: z.int().positive(),
});
const session = attachment.pick({ sessionExpiresAt: true }).extend({
	hash: z.string().regex(/^[a-f0-9]{64}$/),
});

type RevokedSessions = Record<string, number>;

export class LiveChannel {
	readonly #ctx: ChannelContext;

	constructor(ctx: ChannelContext, _env: LiveChannelEnv) {
		this.#ctx = ctx;
		ctx.setWebSocketAutoResponse(
			new WebSocketRequestResponsePair("ping", "pong"),
		);
	}

	async fetch(request: Request) {
		const { pathname, searchParams } = new URL(request.url);
		if (pathname !== "/tab" && pathname !== "/session")
			return new Response(null, { status: 404 });
		const identity = session.safeParse({
			hash: request.headers.get(tabHeaders.session),
			sessionExpiresAt: Number(request.headers.get(tabHeaders.expiry)),
		});
		if (!identity.success) return new Response(null, { status: 400 });
		const { hash, sessionExpiresAt } = identity.data;
		const now = Date.now();
		const { kv } = this.#ctx.storage;
		const revoked = kv.get<RevokedSessions>("revoked-sessions") ?? {};

		if (pathname === "/session" && request.method === "DELETE") {
			// An upgrade may already have passed the session check in the Worker.
			if (sessionExpiresAt > now) {
				revoked[hash] = Math.max(revoked[hash] ?? 0, sessionExpiresAt);
				kv.put("revoked-sessions", revoked);
			}
			for (const socket of this.#ctx.getWebSockets(`session:${hash}`)) {
				if (socket.readyState === WebSocket.OPEN)
					socket.close(1000, "Signed out");
			}
			await this.alarm();
			return new Response(null, { status: 204 });
		}

		if (
			pathname !== "/tab" ||
			request.method !== "GET" ||
			!isWebSocketUpgrade(request)
		)
			return new Response(null, { status: 426 });
		if (sessionExpiresAt <= now || (revoked[hash] ?? 0) > now)
			return new Response(null, { status: 401 });
		const tab = attachment.safeParse({
			userId: request.headers.get(tabHeaders.user),
			sessionExpiresAt,
		});
		if (!tab.success) return new Response(null, { status: 400 });

		const pair = new WebSocketPair();
		const socket = pair[1];
		this.#ctx.acceptWebSocket(socket, tabTags(tab.data.userId, hash));
		socket.serializeAttachment(tab.data);
		const saved = kv.get<ChannelState>("channel");
		const state = saved ?? createChannelState(crypto.randomUUID());
		const evictedSeq = state.evictedSeq;
		connectSocket(state, this.#ctx, socket, now, searchParams.get("after"));
		if (!saved || state.evictedSeq !== evictedSeq) kv.put("channel", state);
		await this.alarm();
		return new Response(null, {
			status: 101,
			webSocket: pair[0],
			headers: { "Cache-Control": "no-store" },
		});
	}

	async alarm() {
		const now = Date.now();
		const { storage } = this.#ctx;
		let next = Infinity;
		const revoked = storage.kv.get<RevokedSessions>("revoked-sessions");
		if (revoked) {
			let changed = false;
			for (const [hash, expiry] of Object.entries(revoked)) {
				if (expiry <= now) {
					delete revoked[hash];
					changed = true;
				} else next = Math.min(next, expiry);
			}
			if (changed) storage.kv.put("revoked-sessions", revoked);
		}
		for (const socket of this.#ctx.getWebSockets("tab")) {
			if (socket.readyState !== WebSocket.OPEN) continue;
			const expiry = tabExpiry(socket);
			if (expiry <= now) socket.close(1008, "Session expired");
			else next = Math.min(next, expiry);
		}
		if (next === Infinity) await storage.deleteAlarm();
		else await storage.setAlarm(next);
	}

	webSocketMessage(socket: TabSocket) {
		if (tabExpiry(socket) <= Date.now()) return this.alarm();
	}

	webSocketClose() {
		return this.alarm();
	}

	webSocketError(socket: TabSocket) {
		if (socket.readyState === WebSocket.OPEN)
			socket.close(1011, "WebSocket error");
		return this.alarm();
	}
}

function tabExpiry(socket: TabSocket) {
	const tab = attachment.safeParse(socket.deserializeAttachment());
	return tab.success ? tab.data.sessionExpiresAt : 0;
}
