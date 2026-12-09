import { createHash } from "node:crypto";
import type { SessionToRevoke } from "../partner-auth.ts";
import { tabHeaders } from "./channel.ts";

export type LiveChannelBinding = {
	getByName(name: "partners"): {
		fetch: (request: Request) => Promise<Response>;
	};
};

export function tabSessionHeaders(session: SessionToRevoke) {
	return {
		[tabHeaders.session]: createHash("sha256").update(session.id).digest("hex"),
		[tabHeaders.expiry]: String(session.expiresAt.getTime()),
	};
}

export async function revokeLiveSession(
	binding: LiveChannelBinding | undefined,
	session: SessionToRevoke,
) {
	if (!binding) return;
	const response = await binding.getByName("partners").fetch(
		new Request("https://live-channel.internal/session", {
			method: "DELETE",
			signal: AbortSignal.timeout(5_000),
			headers: tabSessionHeaders(session),
		}),
	);
	if (!response.ok) throw new Error("Live session revocation unavailable");
}
