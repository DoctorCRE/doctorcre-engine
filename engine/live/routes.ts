import { type Context, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import { Refusal, refuse } from "../answer.ts";
import { failureKind } from "../failure.ts";
import { nextTransaction } from "../next-connection.ts";
import type { NextSaveEnv } from "../next-door.ts";
import { stampNextSave } from "../next-save.ts";
import {
	type PartnerSessionEnv,
	requirePartnerSession,
	sessionUnavailable,
} from "../partner-session.ts";
import { SaveRefusal } from "../save.ts";
import { sessionRefusals } from "../session.ts";
import { isWebSocketUpgrade, jobSlugHeader, tabHeaders } from "./channel.ts";
import { parseCursor } from "./core.ts";
import { type LiveChannelBinding, tabSessionHeaders } from "./session.ts";

const replayCursor = z
	.tuple([z.string().refine((value) => parseCursor(value) !== null)])
	.optional();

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

export async function connectPartnerTab(
	c: Context<PartnerSessionEnv>,
): Promise<Response> {
	const cursor = replayCursor.safeParse(c.req.queries("after"));
	if (!cursor.success) return c.json({ error: "invalid_cursor" }, 400);
	const stub = c.env.LIVE_CHANNEL?.getByName("partners");
	if (!stub)
		return sessionUnavailable(c, "live-channel", "LiveChannelUnavailable");
	const session = c.get("partnerSession");
	const url = new URL("https://live-channel.internal/tab");
	if (cursor.data) url.searchParams.set("after", cursor.data[0]);
	return stub.fetch(
		new Request(url, {
			headers: {
				Upgrade: "websocket",
				[tabHeaders.user]: session.appUserId,
				...tabSessionHeaders(session),
				...(!session.readOnly && { [tabHeaders.partner]: session.actor.slug }),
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

type JobLiveEnv = NextSaveEnv & {
	Bindings: { LIVE_CHANNEL?: LiveChannelBinding };
};

export const jobLive = new Hono<JobLiveEnv>().get("/live", async (c) => {
	if (c.req.method !== "GET" || !isWebSocketUpgrade(c.req.raw))
		return c.body(null, 426, { Upgrade: "websocket" });
	const stamp = c.get("stamp");
	if (!stamp.job) return refuse(c, new Refusal(403, "unknown_job"));
	const cursor = replayCursor.safeParse(c.req.queries("after"));
	if (!cursor.success) return c.json({ error: "invalid_cursor" }, 400);
	const { DATABASE_WRITER, LIVE_CHANNEL } = c.env;
	if (!DATABASE_WRITER || !LIVE_CHANNEL)
		return refuse(c, new Refusal(503, "database_unavailable"));
	try {
		await nextTransaction(DATABASE_WRITER.connectionString, "job", (tx) =>
			stampNextSave(tx, stamp),
		);
	} catch (error) {
		if (error instanceof SaveRefusal) return refuse(c, error.refusal);
		console.warn("live job lookup failed:", failureKind(error));
		return refuse(c, new Refusal(503, "database_unavailable"));
	}
	const url = new URL("https://live-channel.internal/job");
	if (cursor.data) url.searchParams.set("after", cursor.data[0]);
	return LIVE_CHANNEL.getByName("partners").fetch(
		new Request(url, {
			headers: { Upgrade: "websocket", [jobSlugHeader]: stamp.job },
		}),
	);
});
