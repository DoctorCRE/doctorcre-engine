import { z } from "zod";
import { docReadiness } from "../doc-models.ts";
import {
	type ChannelState,
	connectSocket,
	createChannelState,
	type LiveSocket,
	macTags,
	tabTags,
} from "./core.ts";

export const tabHeaders = {
	user: "x-live-user",
	session: "x-live-session",
	expiry: "x-live-expiry",
};
export const macHeaders = { user: tabHeaders.user, link: "x-live-link" };

export function isWebSocketUpgrade(request: Request) {
	return request.headers.get("Upgrade")?.toLowerCase() === "websocket";
}

type LiveChannelEnv = { LIVE_DOOR?: Service };
type ChannelSocket = Pick<
	WebSocket,
	"close" | "readyState" | "deserializeAttachment" | "serializeAttachment"
> &
	LiveSocket;
type ChannelContext = Pick<DurableObjectState, "setWebSocketAutoResponse"> & {
	acceptWebSocket(socket: ChannelSocket, tags: string[]): void;
	getWebSockets(tag?: string): readonly ChannelSocket[];
	getTags(socket: ChannelSocket): readonly string[];
	storage: Pick<DurableObjectStorage, "setAlarm" | "deleteAlarm"> & {
		kv: Pick<SyncKvStorage, "get" | "put">;
	};
};

const tabAttachment = z.object({
	userId: z.guid(),
	sessionExpiresAt: z.int().positive(),
});
const credentialHash = z.string().regex(/^[a-f0-9]{64}$/);
const session = tabAttachment.pick({ sessionExpiresAt: true }).extend({
	hash: credentialHash,
});
const macAttachment = z.object({
	userId: z.guid(),
	readiness: docReadiness.nullable(),
});
const macReadinessMessage = z.strictObject({
	type: z.literal("readiness"),
	readiness: docReadiness,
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
		if (pathname === "/mac") return this.#mac(request);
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
		const tab = tabAttachment.safeParse({
			userId: request.headers.get(tabHeaders.user),
			sessionExpiresAt,
		});
		if (!tab.success) return new Response(null, { status: 400 });

		const response = this.#connect(
			tabTags(tab.data.userId, hash),
			tab.data,
			searchParams.get("after"),
		);
		await this.alarm();
		return response;
	}

	#mac(request: Request) {
		const link = credentialHash.safeParse(request.headers.get(macHeaders.link));
		if (!link.success) return new Response(null, { status: 400 });
		const tag = `mac:${link.data}`;
		const { kv } = this.#ctx.storage;
		const revokedKey = `revoked-${tag}`;
		if (request.method === "DELETE") {
			// A failed fetch can leave an authorized upgrade in flight.
			kv.put(revokedKey, true);
			for (const socket of this.#ctx.getWebSockets(tag)) {
				if (socket.readyState === WebSocket.OPEN)
					socket.close(1000, "Doc link ended");
			}
			return new Response(null, { status: 204 });
		}
		if (request.method === "HEAD") {
			const open = this.#ctx
				.getWebSockets(tag)
				.some((socket) => socket.readyState === WebSocket.OPEN);
			return new Response(null, { status: open ? 204 : 404 });
		}
		if (request.method !== "GET" || !isWebSocketUpgrade(request))
			return new Response(null, { status: 426 });
		if (kv.get<boolean>(revokedKey)) return new Response(null, { status: 401 });
		const mac = macAttachment.safeParse({
			userId: request.headers.get(macHeaders.user),
			readiness: null,
		});
		if (!mac.success) return new Response(null, { status: 400 });
		const { userId } = mac.data;
		return this.#connect(
			[...macTags(userId, link.data), tag, `user:${userId}:mac`],
			mac.data,
		);
	}

	#connect(
		tags: string[],
		attachment: z.infer<typeof tabAttachment> | z.infer<typeof macAttachment>,
		after?: string | null,
	) {
		const pair = new WebSocketPair();
		const socket = pair[1];
		this.#ctx.acceptWebSocket(socket, tags);
		socket.serializeAttachment(attachment);
		const { kv } = this.#ctx.storage;
		const saved = kv.get<ChannelState>("channel");
		const state = saved ?? createChannelState(crypto.randomUUID());
		const evictedSeq = state.evictedSeq;
		connectSocket(state, this.#ctx, socket, Date.now(), after);
		if (!saved || state.evictedSeq !== evictedSeq) kv.put("channel", state);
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

	webSocketMessage(socket: ChannelSocket, message: string | ArrayBuffer) {
		if (this.#ctx.getTags(socket).includes("mac")) {
			if (socket.readyState === WebSocket.OPEN)
				setMacReadiness(socket, message);
			return;
		}
		if (tabExpiry(socket) <= Date.now()) return this.alarm();
	}

	webSocketClose() {
		return this.alarm();
	}

	webSocketError(socket: ChannelSocket) {
		if (socket.readyState === WebSocket.OPEN)
			socket.close(1011, "WebSocket error");
		return this.alarm();
	}
}

function tabExpiry(socket: ChannelSocket) {
	const tab = tabAttachment.safeParse(socket.deserializeAttachment());
	return tab.success ? tab.data.sessionExpiresAt : 0;
}

function setMacReadiness(socket: ChannelSocket, message: string | ArrayBuffer) {
	if (typeof message !== "string" || message.length > 128) return;
	let input: unknown;
	try {
		input = JSON.parse(message);
	} catch {
		return;
	}
	const update = macReadinessMessage.safeParse(input);
	const mac = macAttachment.safeParse(socket.deserializeAttachment());
	if (update.success && mac.success)
		socket.serializeAttachment({
			...mac.data,
			readiness: update.data.readiness,
		});
}
