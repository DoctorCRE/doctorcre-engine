import { z } from "zod";
import { parseCallTabMessage } from "../../shared/live.ts";
import { docLiveReady, docReadiness } from "../doc-models.ts";
import { failureKind } from "../failure.ts";
import type { LiveDoor } from "../worker-entry.ts";
import { type CallPartner, CallPresence } from "./call-presence.ts";
import {
	type ChannelState,
	connectSocket,
	createChannelState,
	jobTags,
	type LiveSocket,
	macLinkTag,
	macTags,
	type NoticeInput,
	nextAlarmAt,
	publishNotices,
	type ReplyDue,
	runAlarm,
	scheduleDue,
	tabTags,
	type WorkDue,
} from "./core.ts";
import { minuteMs, nextCentralDay, timerRequests } from "./timers.ts";

export const tabHeaders = {
	user: "x-live-user",
	session: "x-live-session",
	expiry: "x-live-expiry",
	partner: "x-live-partner",
};
export const macHeaders = {
	user: tabHeaders.user,
	link: "x-live-link",
	readiness: "x-live-mac-readiness",
	ready: "x-live-mac-ready-for",
};
export const jobSlugHeader = "x-live-job";

export function isWebSocketUpgrade(request: Request) {
	return request.headers.get("Upgrade")?.toLowerCase() === "websocket";
}

type LiveChannelEnv = {
	LIVE_DOOR: Pick<LiveDoor, "due" | "dueReplies" | "phonePush" | "callAccess">;
};
type ChannelSocket = Pick<
	WebSocket,
	"close" | "readyState" | "deserializeAttachment" | "serializeAttachment"
> &
	LiveSocket;
type ChannelContext = Pick<
	DurableObjectState,
	"setWebSocketAutoResponse" | "waitUntil"
> & {
	acceptWebSocket(socket: ChannelSocket, tags: string[]): void;
	getWebSockets(tag?: string): readonly ChannelSocket[];
	getTags(socket: ChannelSocket): readonly string[];
	storage: Pick<DurableObjectStorage, "setAlarm" | "deleteAlarm"> & {
		kv: Pick<SyncKvStorage, "get" | "put">;
	};
};

const callPartner = z.enum(["joe", "dell"]) satisfies z.ZodType<CallPartner>;
// Only a writable partner session carries a partner, so only it may join a call.
const tabAttachment = z.object({
	userId: z.guid(),
	sessionExpiresAt: z.int().positive(),
	partner: callPartner.optional(),
});
const jobAttachment = z.object({ jobSlug: z.string().min(1) });
const credentialHash = z.string().regex(/^[a-f0-9]{64}$/);
const session = tabAttachment.pick({ sessionExpiresAt: true }).extend({
	hash: credentialHash,
});
const macAttachment = z.object({
	userId: z.guid(),
	readiness: docReadiness.nullable(),
	ready: docLiveReady.optional(),
});
const macReadinessMessage = z.strictObject({
	type: z.literal("readiness"),
	readiness: docReadiness,
});
const macWorkReadinessMessage = z.strictObject({
	type: z.literal("readiness"),
	readiness: docReadiness.nullable(),
	ready: docLiveReady,
});

const noticeBatch = z.object({
	replyDueAt: z.int().nonnegative().optional(),
	phonePushDueAt: z.int().nonnegative().optional(),
	notices: z.array(
		z
			.object({
				topic: z.string().min(1),
				id: z.string().min(1),
				version: z.int().positive().nullable(),
				deal_id: z.string().nullable().optional(),
				audience: z.discriminatedUnion("kind", [
					z.object({ kind: z.literal("tabs") }),
					z.object({ kind: z.literal("user_tabs"), userId: z.guid() }),
					z.object({ kind: z.literal("user_mac"), userId: z.guid() }),
					z.object({ kind: z.literal("job"), slug: z.string().min(1) }),
				]),
			})
			.transform(({ deal_id, ...notice }) =>
				deal_id === undefined ? notice : { ...notice, deal_id },
			) satisfies z.ZodType<NoticeInput>,
	),
});

type RevokedSessions = Record<string, number>;

function scheduleReply(state: ChannelState, readyAt: number) {
	const pending = state.due.reply_delivery;
	if (pending && pending.dueAt <= readyAt) return;
	scheduleDue(state, {
		key: "reply_delivery",
		kind: "reply_delivery",
		dueAt: readyAt,
		readyAt,
	});
}

const replyRetryKey = ({ readyAt }: ReplyDue) => `reply_delivery:${readyAt}`;

export class LiveChannel {
	readonly #ctx: ChannelContext;
	readonly #door: LiveChannelEnv["LIVE_DOOR"];
	readonly #calls: CallPresence<ChannelSocket>;
	#workRetryAt: number | undefined;
	readonly #openSockets = {
		getWebSockets: (tag?: string) =>
			this.#ctx
				.getWebSockets(tag)
				.filter((socket) => socket.readyState === WebSocket.OPEN),
		getTags: (socket: ChannelSocket) => this.#ctx.getTags(socket),
	};

	constructor(ctx: ChannelContext, env: LiveChannelEnv) {
		this.#ctx = ctx;
		this.#door = env.LIVE_DOOR;
		this.#calls = new CallPresence(
			(partner, callId) => this.#door.callAccess(partner, callId),
			callMember,
		);
		ctx.setWebSocketAutoResponse(
			new WebSocketRequestResponsePair("ping", "pong"),
		);
	}

	async fetch(request: Request) {
		const { pathname, searchParams } = new URL(request.url);
		if (pathname === "/timers" && request.method === "POST")
			return this.#schedule(request);
		if (pathname === "/mac")
			return this.#mac(request, searchParams.get("after"));
		if (pathname === "/publish" && request.method === "POST")
			return this.#publish(request);
		if (pathname === "/job") {
			if (request.method !== "GET" || !isWebSocketUpgrade(request))
				return new Response(null, { status: 426 });
			const job = jobAttachment.safeParse({
				jobSlug: request.headers.get(jobSlugHeader),
			});
			if (!job.success) return new Response(null, { status: 400 });
			return this.#connect(
				jobTags(job.data.jobSlug),
				job.data,
				searchParams.get("after"),
			);
		}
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
			await this.#armAlarm(now);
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
		const partner = callPartner.safeParse(
			request.headers.get(tabHeaders.partner),
		);
		const tab = tabAttachment.safeParse({
			userId: request.headers.get(tabHeaders.user),
			sessionExpiresAt,
			...(partner.success && { partner: partner.data }),
		});
		if (!tab.success) return new Response(null, { status: 400 });
		const response = this.#connect(
			tabTags(tab.data.userId, hash),
			tab.data,
			searchParams.get("after"),
		);
		await this.#armAlarm(now);
		return response;
	}

	#mac(request: Request, after: string | null) {
		const link = credentialHash.safeParse(request.headers.get(macHeaders.link));
		if (!link.success) return new Response(null, { status: 400 });
		const tag = macLinkTag(link.data);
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
				.filter((socket) => socket.readyState === WebSocket.OPEN);
			if (!open.length) return new Response(null, { status: 404 });
			const reports = open.flatMap((socket) => {
				const mac = macAttachment.safeParse(socket.deserializeAttachment());
				return mac.success ? [mac.data] : [];
			});
			const readiness = reports.some(({ readiness }) => readiness === "ready")
				? "ready"
				: reports.find(({ readiness }) => readiness)?.readiness;
			const detailed = reports.filter(({ ready }) => ready !== undefined);
			const ready = new Set(detailed.flatMap(({ ready }) => ready ?? []));
			const headers = new Headers();
			if (readiness) headers.set(macHeaders.readiness, readiness);
			if (detailed.length) headers.set(macHeaders.ready, [...ready].join(","));
			return new Response(null, {
				status: 204,
				headers,
			});
		}
		if (request.method !== "GET" || !isWebSocketUpgrade(request))
			return new Response(null, { status: 426 });
		if (kv.get<boolean>(revokedKey)) return new Response(null, { status: 401 });
		const mac = macAttachment.safeParse({
			userId: request.headers.get(macHeaders.user),
			readiness: null,
		});
		if (!mac.success) return new Response(null, { status: 400 });
		return this.#connect(macTags(mac.data.userId, link.data), mac.data, after);
	}

	#connect(
		tags: string[],
		attachment:
			| z.infer<typeof tabAttachment>
			| z.infer<typeof macAttachment>
			| z.infer<typeof jobAttachment>,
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
		connectSocket(state, this.#openSockets, socket, Date.now(), after);
		if (!saved || state.evictedSeq !== evictedSeq) kv.put("channel", state);
		return new Response(null, {
			status: 101,
			webSocket: pair[0],
			headers: { "Cache-Control": "no-store" },
		});
	}

	async #publish(request: Request) {
		const batch = noticeBatch.safeParse(await request.json().catch(() => null));
		if (!batch.success) return new Response(null, { status: 400 });
		const now = Date.now();
		const tabAlarmAt = this.#expireTabs(now);
		const { kv } = this.#ctx.storage;
		const state =
			kv.get<ChannelState>("channel") ??
			createChannelState(crypto.randomUUID());
		if (batch.data.replyDueAt !== undefined)
			scheduleReply(state, batch.data.replyDueAt);
		const pushDueAt = batch.data.phonePushDueAt;
		if (
			pushDueAt !== undefined &&
			(state.due.phone_push?.dueAt ?? Infinity) > pushDueAt
		)
			scheduleDue(state, {
				key: "phone_push",
				kind: "phone_push",
				dueAt: pushDueAt,
			});
		publishNotices(state, this.#openSockets, batch.data.notices, now);
		kv.put("channel", state);
		await this.#armAlarm(now, tabAlarmAt);
		return new Response(null, { status: 204 });
	}

	async #schedule(request: Request) {
		const batch = timerRequests.safeParse(
			await request.json().catch(() => null),
		);
		if (!batch.success) return new Response(null, { status: 400 });
		const { kv } = this.#ctx.storage;
		const state =
			kv.get<ChannelState>("channel") ??
			createChannelState(crypto.randomUUID());
		for (const timer of batch.data) {
			const key =
				timer.kind === "sweep"
					? `sweep:${timer.dueAt}`
					: `${timer.kind}:${timer.queue}:${timer.workId}:${timer.dueAt}`;
			scheduleDue(state, { ...timer, key });
		}
		kv.put("channel", state);
		await this.#armAlarm(Date.now());
		return new Response(null, { status: 204 });
	}

	async alarm() {
		const now = Date.now();
		this.#calls.wake(this.#ctx.getWebSockets("tab"), now);
		const tabAlarmAt = this.#expireTabs(now);
		const retryAt = now + minuteMs;
		if (this.#workRetryAt !== undefined && this.#workRetryAt <= now)
			this.#workRetryAt = retryAt;
		const { kv } = this.#ctx.storage;
		const state = kv.get<ChannelState>("channel");
		const { dueItems, flushed } = state
			? runAlarm(state, this.#openSockets, now, this.#workRetryAt)
			: { dueItems: [], flushed: [] };
		const cooling = state?.due.credit_retry !== undefined;
		const expiries: WorkDue[] = [];
		const replies: ReplyDue[] = [];
		const backup: WorkDue[] = [];
		let phonePushDue = false;
		if (state && (dueItems.length || flushed.length)) {
			// Keep a durable retry until the Worker acknowledges the batch.
			for (const item of dueItems) {
				if (item.kind === "phone_push") {
					phonePushDue = true;
				} else if (item.kind === "reply_delivery") {
					replies.push(item);
					// Leave the next deadline free for approvals during the read.
					scheduleDue(state, {
						...item,
						key: replyRetryKey(item),
						dueAt: retryAt,
					});
				} else {
					(item.kind === "claim_expiry" ? expiries : backup).push(item);
					scheduleDue(state, { ...item, dueAt: retryAt });
				}
			}
			kv.put("channel", state);
		}
		if (!dueItems.length) return this.#armAlarm(now, tabAlarmAt);

		if (backup.length) this.#workRetryAt = retryAt;
		try {
			await this.#armAlarm(now, tabAlarmAt);
		} catch (error) {
			if (backup.length) this.#workRetryAt = undefined;
			throw error;
		}
		if (phonePushDue)
			this.#ctx.waitUntil(
				this.#door
					.phonePush()
					.catch((error: unknown) =>
						console.warn("live_phone_push_failed", failureKind(error)),
					),
			);
		if (expiries.length)
			this.#ctx.waitUntil(this.#dispatchDue(expiries, retryAt, "expire"));
		if (replies.length)
			this.#ctx.waitUntil(this.#dispatchReplies(replies, now, retryAt));
		if (backup.length)
			this.#ctx.waitUntil(
				this.#dispatchDue(backup, retryAt, cooling ? "cooldown" : "backup"),
			);
	}

	async #dispatchReplies(items: ReplyDue[], now: number, retryAt: number) {
		const { kv } = this.#ctx.storage;
		try {
			const from = Math.min(...items.map(({ readyAt }) => readyAt));
			const { notices, nextReadyAt } = await this.#door.dueReplies(from, now);
			const state = kv.get<ChannelState>("channel");
			if (!state) return;
			for (const item of items) {
				const key = replyRetryKey(item);
				if (state.due[key]?.dueAt === retryAt) delete state.due[key];
			}
			if (nextReadyAt !== undefined) scheduleReply(state, nextReadyAt);
			publishNotices(state, this.#openSockets, notices, Date.now());
			kv.put("channel", state);
			await this.#armAlarm(Date.now());
		} catch (error) {
			console.warn("live_reply_due_failed", failureKind(error));
		}
	}

	async #dispatchDue(
		items: WorkDue[],
		retryAt: number,
		mode: "expire" | "cooldown" | "backup",
	) {
		const { kv } = this.#ctx.storage;
		try {
			const exhausted = await this.#door.due(items, mode === "backup");
			const current =
				kv.get<ChannelState>("channel") ??
				createChannelState(crypto.randomUUID());
			for (const item of items) {
				if (current.due[item.key]?.dueAt !== retryAt) continue;
				delete current.due[item.key];
				if (item.kind === "claim_expiry" && item.queue !== "child")
					scheduleDue(current, {
						...item,
						queue: item.queue,
						kind: "claim_pickup",
					});
			}
			if (exhausted)
				scheduleDue(current, {
					kind: "credit_retry",
					key: "credit_retry",
					dueAt: Date.now() + minuteMs,
				});
			kv.put("channel", current);
		} catch (error) {
			console.warn("live_due_failed", failureKind(error));
		}
		if (mode !== "expire") this.#workRetryAt = undefined;
		await this.#armAlarm(Date.now()).catch((error: unknown) =>
			console.warn("live_alarm_rearm_failed", failureKind(error)),
		);
	}

	async #armAlarm(now: number, tabAlarmAt = this.#expireTabs(now)) {
		const { storage } = this.#ctx;
		const state =
			storage.kv.get<ChannelState>("channel") ??
			createChannelState(crypto.randomUUID());
		if (!state.due.day) {
			scheduleDue(state, { key: "day", kind: "day", ...nextCentralDay(now) });
			storage.kv.put("channel", state);
		}
		let next = Math.min(
			tabAlarmAt,
			nextAlarmAt(state.due, this.#workRetryAt) ?? Infinity,
		);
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
		if (next === Infinity) await storage.deleteAlarm();
		else await storage.setAlarm(next);
	}

	#expireTabs(now: number) {
		let next = Infinity;
		for (const socket of this.#ctx.getWebSockets("tab")) {
			if (socket.readyState !== WebSocket.OPEN) continue;
			const expiry = tabExpiry(socket);
			if (expiry <= now) socket.close(1008, "Session expired");
			else next = Math.min(next, expiry);
		}
		return Math.min(next, this.#calls.sweep(now));
	}

	async webSocketMessage(socket: ChannelSocket, message: string | ArrayBuffer) {
		const tags = this.#ctx.getTags(socket);
		const now = Date.now();
		this.#calls.wake(this.#ctx.getWebSockets("tab"), now);
		if (tags.includes("mac")) {
			if (socket.readyState === WebSocket.OPEN)
				setMacReadiness(socket, message);
			return;
		}
		if (!tags.includes("tab")) return;
		if (tabExpiry(socket) <= now) return this.#armAlarm(now);
		const call = parseCallTabMessage(message);
		if (call && (await this.#calls.receive(socket, call, now)))
			await this.#armAlarm(Date.now());
	}

	webSocketClose(socket: ChannelSocket) {
		this.#calls.drop(socket, Date.now());
		return this.#armAlarm(Date.now());
	}

	webSocketError(socket: ChannelSocket) {
		if (socket.readyState === WebSocket.OPEN)
			socket.close(1011, "WebSocket error");
		this.#calls.drop(socket, Date.now());
		return this.#armAlarm(Date.now());
	}
}

function callMember(socket: ChannelSocket, now: number) {
	if (socket.readyState !== WebSocket.OPEN) return;
	const tab = tabAttachment.safeParse(socket.deserializeAttachment());
	if (tab.success && tab.data.sessionExpiresAt > now) return tab.data.partner;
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
	} catch (error) {
		if (!(error instanceof SyntaxError)) throw error;
		console.warn("Malformed live Mac readiness message", {
			kind: "SyntaxError",
		});
		return;
	}
	const update =
		macWorkReadinessMessage.safeParse(input).data ??
		macReadinessMessage.safeParse(input).data;
	const mac = macAttachment.safeParse(socket.deserializeAttachment());
	if (update && mac.success)
		socket.serializeAttachment({
			userId: mac.data.userId,
			readiness: update.readiness,
			...("ready" in update && { ready: update.ready }),
		});
}
