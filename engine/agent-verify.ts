import { Hono } from "hono";
import { z } from "zod";
import { Refusal, refuse } from "./answer.ts";
import type { NextSaveEnv } from "./next-door.ts";
import {
	SESSION_COOKIE,
	VERIFY_SESSION_SECONDS,
	withPartnerAuth,
} from "./partner-auth.ts";
import { appReturn } from "./partner-google.ts";
import { type PartnerSessionEnv, sessionConfig } from "./partner-session.ts";

const job = "agent_verify";
const redeemPath = "/auth/agent-verify";
const codeShape = /^[A-Za-z0-9_-]{43}$/;
const mintRequest = z.strictObject({
	partner_slug: z.string().min(1).max(64).default("joe"),
	return_to: z.string().max(2048).default("/"),
});

type MintEnv = NextSaveEnv & { Bindings: PartnerSessionEnv["Bindings"] };

async function readMint(request: Request) {
	const text = await request.text();
	try {
		return mintRequest.safeParse(text ? JSON.parse(text) : {});
	} catch {
		return undefined;
	}
}

const invalidField = (field: string) =>
	new Refusal(422, "invalid_field_value", { field });

export const agentVerifyMint = new Hono<MintEnv>().post(
	"/agent-verify-session",
	async (c) => {
		if (c.get("stamp").job !== job)
			return refuse(c, new Refusal(403, "unknown_job"));
		const input = await readMint(c.req.raw);
		if (!input?.success) return refuse(c, new Refusal(400, "invalid_json"));
		try {
			const config = sessionConfig(c.env);
			const target = appReturn(input.data.return_to, config.appOrigin);
			if (!target) return refuse(c, invalidField("return_to"));
			const minted = await withPartnerAuth(config, ({ mintVerification }) =>
				mintVerification(
					input.data.partner_slug,
					target.pathname + target.search + target.hash,
				),
			);
			if (!minted) return refuse(c, invalidField("partner_slug"));
			const url = new URL(redeemPath, config.appOrigin);
			url.searchParams.set("code", minted.code);
			return c.json(
				{ url: url.href, expires_at: minted.expiresAt.toISOString() },
				201,
			);
		} catch {
			return refuse(c, new Refusal(503, "database_unavailable"));
		}
	},
);

export const agentVerifyRedemption = new Hono<PartnerSessionEnv>().get(
	redeemPath,
	async (c) => {
		const headers = new Headers({
			"Cache-Control": "no-store",
			"Referrer-Policy": "no-referrer",
		});
		const answer = (status: 401 | 404 | 503, error: string) =>
			Response.json({ error }, { status, headers });
		if (c.req.method !== "GET") {
			headers.set("Allow", "GET");
			return new Response(null, { status: 405, headers });
		}
		const code = c.req.query("code") ?? "";
		try {
			const config = sessionConfig(c.env);
			if (new URL(c.req.url).origin !== config.appOrigin)
				return answer(404, "not_found");
			const redeemed = codeShape.test(code)
				? await withPartnerAuth(config, ({ redeemVerification }) =>
						redeemVerification(code),
					)
				: undefined;
			const target = redeemed && appReturn(redeemed.returnTo, config.appOrigin);
			if (!redeemed || !target) return answer(401, "sign_in_required");
			headers.set(
				"Set-Cookie",
				`${SESSION_COOKIE}=${redeemed.cookie}; Path=/; Max-Age=${VERIFY_SESSION_SECONDS}; Secure; HttpOnly; SameSite=Lax`,
			);
			headers.set("Location", target.href);
			return new Response(null, { status: 303, headers });
		} catch {
			return answer(503, "sign_in_unavailable");
		}
	},
);
