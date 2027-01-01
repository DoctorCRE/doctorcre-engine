import { docLiveReady, docReadiness } from "../doc-models.ts";
import { macHeaders } from "./channel.ts";
import type { LiveChannelBinding } from "./session.ts";

const macDoor = "https://live-channel.internal/mac";

export function connectLiveMac(
	binding: LiveChannelBinding,
	userId: string,
	linkId: string,
	after?: string,
) {
	const url = new URL(macDoor);
	if (after !== undefined) url.searchParams.set("after", after);
	return binding.getByName("partners").fetch(
		new Request(url, {
			headers: {
				Upgrade: "websocket",
				[macHeaders.user]: userId,
				[macHeaders.link]: linkId,
			},
		}),
	);
}

export async function revokeLiveMac(
	binding: LiveChannelBinding,
	linkId: string,
) {
	const response = await binding.getByName("partners").fetch(
		new Request(macDoor, {
			method: "DELETE",
			signal: AbortSignal.timeout(5_000),
			headers: { [macHeaders.link]: linkId },
		}),
	);
	if (response.status !== 204)
		throw new Error("Live Doc link revocation unavailable");
}

async function readLiveMac(binding: LiveChannelBinding, linkId: string) {
	const response = await binding.getByName("partners").fetch(
		new Request(macDoor, {
			method: "HEAD",
			signal: AbortSignal.timeout(5_000),
			headers: { [macHeaders.link]: linkId },
		}),
	);
	if (response.status === 404) return null;
	if (response.status !== 204)
		throw new Error("Live Doc link presence unavailable");
	return response;
}

export async function liveMacPresent(
	binding: LiveChannelBinding,
	linkId: string,
) {
	return (await readLiveMac(binding, linkId)) !== null;
}

export async function liveMacReadiness(
	binding: LiveChannelBinding,
	linkId: string,
) {
	const response = await readLiveMac(binding, linkId);
	if (!response) return null;
	const ready = response.headers.get(macHeaders.ready);
	return {
		readiness: docReadiness.safeParse(
			response.headers.get(macHeaders.readiness),
		).data,
		ready:
			ready == null
				? undefined
				: docLiveReady.safeParse(ready ? ready.split(",") : []).data,
	};
}
