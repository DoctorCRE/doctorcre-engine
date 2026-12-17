import { type LiveSocket, safeSend } from "./core.ts";

export const LEASE_MS = 60_000;
type Partner = "joe" | "dell";

export type DealPresenceLease = {
	readonly dealId: string;
	readonly partner: Partner;
	readonly session: string;
	readonly expiresAt: number;
};

export type DealPresenceSnapshot = {
	readonly type: "deal_presence";
	readonly dealId: string;
	readonly partners: readonly [] | readonly [Partner];
};

type DealPresenceEvent =
	| (Omit<DealPresenceLease, "expiresAt"> & {
			readonly kind: "view";
			readonly socket: LiveSocket;
			readonly heartbeatAt: number;
	  })
	| { readonly kind: "leave" | "heartbeat"; readonly socket: LiveSocket }
	| { readonly kind: "sign_out"; readonly session: string }
	| { readonly kind: "expire" };

export function updateDealPresence(
	leases: Map<LiveSocket, DealPresenceLease>,
	event: DealPresenceEvent,
	now: number,
): number | null {
	const before = partnersByDeal(leases.values());
	for (const [socket, lease] of leases) {
		if (
			lease.expiresAt <= now ||
			((event.kind === "leave" || event.kind === "view") &&
				event.socket === socket) ||
			(event.kind === "sign_out" && event.session === lease.session)
		)
			leases.delete(socket);
	}

	if (event.kind === "view") {
		const { socket, dealId, partner, session, heartbeatAt } = event;
		const expiresAt = heartbeatAt + LEASE_MS;
		if (expiresAt > now)
			leases.set(socket, { dealId, partner, session, expiresAt });
	}
	if (event.kind === "heartbeat") {
		const lease = leases.get(event.socket);
		if (lease)
			leases.set(event.socket, { ...lease, expiresAt: now + LEASE_MS });
	}

	const after = partnersByDeal(leases.values());
	let nextExpiry: number | null = null;
	for (const [socket, { dealId, partner, expiresAt }] of leases) {
		nextExpiry =
			nextExpiry === null ? expiresAt : Math.min(nextExpiry, expiresAt);
		const other = partner === "joe" ? "dell" : "joe";
		const present = after.get(dealId)?.has(other) ?? false;
		const wasPresent = before.get(dealId)?.has(other) ?? false;
		if (
			(event.kind === "view" && event.socket === socket) ||
			present !== wasPresent
		)
			safeSend(socket, {
				type: "deal_presence",
				dealId,
				partners: present ? [other] : [],
			});
	}
	return nextExpiry;
}

function partnersByDeal(leases: Iterable<DealPresenceLease>) {
	const deals = new Map<string, Set<Partner>>();
	for (const { dealId, partner } of leases) {
		const partners = deals.get(dealId);
		if (partners) partners.add(partner);
		else deals.set(dealId, new Set([partner]));
	}
	return deals;
}
