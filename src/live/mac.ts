import { macHeaders } from "./channel.ts";
import type { LiveChannelBinding } from "./session.ts";

const macDoor = "https://live-channel.internal/mac";

export function connectLiveMac(
	binding: LiveChannelBinding,
	userId: string,
	linkId: string,
) {
	return binding.getByName("partners").fetch(
		new Request(macDoor, {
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
			headers: { [macHeaders.link]: linkId },
		}),
	);
	if (response.status !== 204)
		throw new Error("Live Doc link revocation unavailable");
}

export async function liveMacPresent(
	binding: LiveChannelBinding,
	linkId: string,
) {
	const response = await binding.getByName("partners").fetch(
		new Request(macDoor, {
			method: "HEAD",
			headers: { [macHeaders.link]: linkId },
		}),
	);
	if (response.status === 404) return false;
	if (response.status !== 204)
		throw new Error("Live Doc link presence unavailable");
	return true;
}
