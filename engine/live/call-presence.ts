import type { CallHubMessage, CallTabMessage } from "../../shared/live.ts";
import { failureKind } from "../failure.ts";
import { type LiveSocket, safeSend } from "./core.ts";
import { LEASE_MS } from "./deal-presence.ts";

export const MOTION_MS = 60;
export type CallPartner = "joe" | "dell";
export type CallAccess = { readonly deal_ids: readonly string[] } | null;
type Message<T extends CallTabMessage["type"]> = Extract<
	CallTabMessage,
	{ type: T }
>;
type Peer = Extract<CallHubMessage, { type: "call_presence" }>["peers"][number];
type Focus = Omit<Peer, "partner">;

type Lease = {
	readonly callId: string;
	readonly partner: CallPartner;
	readonly deals: ReadonlySet<string>;
	readonly expiresAt: number;
	focus: Focus;
	focusedAt: number;
};
type Attempt = { readonly callId: string; focus?: Focus };
type Awaiting = { readonly partner: CallPartner; readonly until: number };

const away: Focus = { dealId: null, field: null };
const allowed = (focus: Focus, deals: ReadonlySet<string>) =>
	focus.dealId === null || deals.has(focus.dealId) ? focus : away;

// Leases live only in memory: hibernation drops them and surviving tabs rejoin.
export class CallPresence<S extends LiveSocket> {
	readonly #authorize: (
		partner: CallPartner,
		callId: string,
	) => Promise<CallAccess>;
	readonly #member: (socket: S, now: number) => CallPartner | undefined;
	readonly #leases = new Map<S, Lease>();
	readonly #attempts = new Map<S, Attempt>();
	readonly #awaiting = new Map<S, Awaiting>();
	readonly #motionAt = new Map<string, number>();
	#woken = false;

	constructor(
		authorize: (partner: CallPartner, callId: string) => Promise<CallAccess>,
		member: (socket: S, now: number) => CallPartner | undefined,
	) {
		this.#authorize = authorize;
		this.#member = member;
	}

	// A wake asks surviving partner tabs to rejoin; it grants and extends nothing.
	wake(sockets: Iterable<S>, now: number) {
		if (this.#woken) return;
		this.#woken = true;
		for (const socket of sockets) {
			const partner = this.#member(socket, now);
			if (!partner) continue;
			this.#awaiting.set(socket, { partner, until: now + LEASE_MS });
			safeSend(socket, { type: "call_resync" });
		}
	}

	// Answers whether lease deadlines may have changed.
	async receive(socket: S, message: CallTabMessage, now: number) {
		const partner = this.#member(socket, now);
		if (!partner) return false;
		switch (message.type) {
			case "call_join":
			case "call_renew":
				return this.#join(socket, partner, message.sessionId);
			case "call_leave":
				return this.#leave(socket, message.sessionId, now);
			case "call_focus":
				this.#focus(socket, message, now);
				return false;
			case "call_pointer":
				this.#point(socket, message, now);
				return false;
			case "call_clear":
				this.#clear(socket, message, now);
				return false;
		}
	}

	drop(socket: S, now: number) {
		this.#attempts.delete(socket);
		const leased = this.#leases.delete(socket);
		if (this.#awaiting.delete(socket) || leased) this.#publish(now);
	}

	// Expires leases and unanswered resyncs; answers the next deadline.
	sweep(now: number) {
		let changed = false;
		let next = Infinity;
		const keep = (socket: S, at: number) => {
			if (at > now && this.#member(socket, now)) {
				next = Math.min(next, at);
				return true;
			}
			changed = true;
			return false;
		};
		for (const [socket, { expiresAt }] of this.#leases)
			if (!keep(socket, expiresAt)) this.#leases.delete(socket);
		for (const [socket, { until }] of this.#awaiting)
			if (!keep(socket, until)) this.#awaiting.delete(socket);
		if (changed) this.#publish(now);
		return next;
	}

	async #join(socket: S, partner: CallPartner, callId: string) {
		if (this.#attempts.get(socket)?.callId === callId) return false;
		const attempt: Attempt = { callId };
		this.#attempts.set(socket, attempt);
		let access: CallAccess;
		try {
			access = await this.#authorize(partner, callId);
		} catch (error) {
			console.warn("live_call_access_failed", failureKind(error));
			if (this.#attempts.get(socket) === attempt) this.#attempts.delete(socket);
			return false;
		}
		const now = Date.now();
		if (this.#attempts.get(socket) !== attempt) return false;
		this.#attempts.delete(socket);
		if (this.#member(socket, now) !== partner) return false;
		this.#awaiting.delete(socket);
		const previous = this.#leases.get(socket);
		if (!access) {
			this.#leases.delete(socket);
			safeSend(socket, { type: "call_closed", sessionId: callId });
		} else {
			const deals = new Set(access.deal_ids);
			const kept = previous?.callId === callId ? previous : undefined;
			this.#leases.set(socket, {
				callId,
				partner,
				deals,
				expiresAt: now + LEASE_MS,
				focus: allowed(attempt.focus ?? kept?.focus ?? away, deals),
				focusedAt: attempt.focus ? now : (kept?.focusedAt ?? now),
			});
		}
		this.#publish(now);
		return true;
	}

	#leave(socket: S, callId: string, now: number) {
		if (this.#attempts.get(socket)?.callId === callId)
			this.#attempts.delete(socket);
		if (this.#leases.get(socket)?.callId !== callId) return false;
		this.drop(socket, now);
		return true;
	}

	#focus(
		socket: S,
		{ sessionId, dealId, field }: Message<"call_focus">,
		now: number,
	) {
		const focus = { dealId, field };
		const lease = this.#live(socket, sessionId, now);
		if (!lease) {
			const attempt = this.#attempts.get(socket);
			if (attempt?.callId === sessionId) attempt.focus = focus;
			return;
		}
		if (allowed(focus, lease.deals) !== focus) return;
		lease.focus = focus;
		lease.focusedAt = now;
		this.#publish(now);
	}

	#point(socket: S, message: Message<"call_pointer">, now: number) {
		const lease = this.#live(socket, message.sessionId, now);
		if (!lease?.deals.has(message.dealId)) return;
		const key = `${lease.callId}\0${lease.partner}`;
		if (now < (this.#motionAt.get(key) ?? -Infinity) + MOTION_MS) return;
		this.#motionAt.set(key, now);
		const frame = { ...message, partner: lease.partner };
		for (const [peer, { deals }] of this.#others(lease, now))
			if (deals.has(message.dealId)) safeSend(peer, frame);
	}

	#clear(socket: S, { sessionId }: Message<"call_clear">, now: number) {
		const lease = this.#live(socket, sessionId, now);
		if (!lease) return;
		const { partner } = lease;
		for (const [peer] of this.#others(lease, now))
			safeSend(peer, { type: "call_clear", sessionId, partner });
	}

	#live(socket: S, callId: string, now: number) {
		const lease = this.#leases.get(socket);
		if (
			lease?.callId === callId &&
			lease.expiresAt > now &&
			this.#member(socket, now) === lease.partner
		)
			return lease;
	}

	#others(lease: Lease, now: number) {
		return [...this.#leases].filter(
			([socket, other]) =>
				other.partner !== lease.partner &&
				this.#live(socket, lease.callId, now) === other,
		);
	}

	// Each tab sees the other partners' latest focus; a partner still returning from a wake is held, not dropped.
	#publish(now: number) {
		for (const [socket, lease] of this.#leases) {
			if (this.#live(socket, lease.callId, now) !== lease) continue;
			const latest = new Map<CallPartner, Lease>();
			for (const [, other] of this.#others(lease, now)) {
				const shown = latest.get(other.partner);
				if (!shown || other.focusedAt > shown.focusedAt)
					latest.set(other.partner, other);
			}
			const returning = [...this.#awaiting].some(
				([waiting, { partner, until }]) =>
					partner !== lease.partner &&
					!latest.has(partner) &&
					until > now &&
					this.#member(waiting, now) === partner,
			);
			if (returning) continue;
			safeSend(socket, {
				type: "call_presence",
				sessionId: lease.callId,
				peers: [...latest.values()].map(({ partner, focus }) => ({
					partner,
					...allowed(focus, lease.deals),
				})),
			});
		}
	}
}
