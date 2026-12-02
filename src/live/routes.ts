import { createHash } from "node:crypto";
import { type Context, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import type { PartnerSession } from "../partner-auth.ts";
import {
	type PartnerSessionEnv,
	partnerSignOut,
	requirePartnerSession,
} from "../partner-session.ts";
import { sessionRefusals } from "../session.ts";
import { isWebSocketUpgrade, tabHeaders } from "./channel.ts";

export type LiveEnv = PartnerSessionEnv & {
	Bindings: {
		LIVE_CHANNEL?: {
			getByName(name: "partners"): {
				fetch(request: Request): Promise<Response>;
			};
		};
	};
};

const requireLiveUpgrade = createMiddleware<LiveEnv>(async (c, next) => {
	const origin = c.env.PARTNER_APP_ORIGIN;
	if (!origin || c.req.header("Origin") !== origin)
		return c.json(sessionRefusals[403](), 403, { "Cache-Control": "no-store" });
	if (c.req.method !== "GET" || !isWebSocketUpgrade(c.req.raw))
		return c.body(null, 426, {
			Upgrade: "websocket",
			"Cache-Control": "no-store",
		});
	await next();
});

function sessionHeaders(session: PartnerSession) {
	return {
		[tabHeaders.session]: createHash("sha256").update(session.id).digest("hex"),
		[tabHeaders.expiry]: String(session.expiresAt.getTime()),
	};
}

async function connectPartnerTab(c: Context<LiveEnv>): Promise<Response> {
	const stub = c.env.LIVE_CHANNEL?.getByName("partners");
	if (!stub) return c.json(sessionRefusals[503](), 503);
	const session = c.get("partnerSession");
	const url = new URL("https://live-channel.internal/tab");
	const after = c.req.query("after");
	if (after !== undefined) url.searchParams.set("after", after);
	return stub.fetch(
		new Request(url, {
			headers: {
				Upgrade: "websocket",
				[tabHeaders.user]: session.appUserId,
				...sessionHeaders(session),
			},
		}),
	);
}

export const partnerLive = new Hono<LiveEnv>().get(
	"/live",
	requireLiveUpgrade,
	requirePartnerSession,
	connectPartnerTab,
);

export async function signOutPartnerTab(c: Context<LiveEnv>) {
	const response = await partnerSignOut(c);
	if (response.status !== 303) return response;
	try {
		const closed = await c.env.LIVE_CHANNEL?.getByName("partners").fetch(
			new Request("https://live-channel.internal/session", {
				method: "DELETE",
				headers: sessionHeaders(c.get("partnerSession")),
			}),
		);
		if (closed && !closed.ok) console.warn("Could not close live session");
	} catch {
		console.warn("Could not close live session");
	}
	return response;
}
