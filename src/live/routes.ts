import { type Context, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import {
	type PartnerSessionEnv,
	requirePartnerSession,
} from "../partner-session.ts";
import { sessionRefusals } from "../session.ts";
import { isWebSocketUpgrade, tabHeaders } from "./channel.ts";
import { tabSessionHeaders } from "./session.ts";

const requireLiveUpgrade = createMiddleware<PartnerSessionEnv>(
	async (c, next) => {
		const origin = c.env.PARTNER_APP_ORIGIN;
		if (!origin || c.req.header("Origin") !== origin)
			return c.json(sessionRefusals[403](), 403, {
				"Cache-Control": "no-store",
			});
		if (c.req.method !== "GET" || !isWebSocketUpgrade(c.req.raw))
			return c.body(null, 426, {
				Upgrade: "websocket",
				"Cache-Control": "no-store",
			});
		await next();
	},
);

async function connectPartnerTab(
	c: Context<PartnerSessionEnv>,
): Promise<Response> {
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
				...tabSessionHeaders(session),
			},
		}),
	);
}

export const partnerLive = new Hono<PartnerSessionEnv>().get(
	"/live",
	requireLiveUpgrade,
	requirePartnerSession,
	connectPartnerTab,
);
