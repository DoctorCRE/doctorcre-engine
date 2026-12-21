import { createHash, randomBytes } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod";
import { Refusal, refuse } from "./answer.ts";
import { accessDoor } from "./compare-door.ts";
import { failureKind } from "./failure.ts";
import { type JobAccessEnv, jobStamp } from "./next-door.ts";
import { SESSION_COOKIE, withPartnerAuth } from "./partner-auth.ts";
import { appReturn } from "./partner-google.ts";
import { type PartnerSessionEnv, sessionConfig } from "./partner-session.ts";
import { equalTokens, sessionRefusals } from "./session.ts";
import type { QueryPool } from "./test-pool.ts";

const job = "agent_verify";
// Issue #3132 covers Joe's view only.
const partner = "joe";
const redeemPath = "/auth/agent-verify";
const codePrefix = "agent-verify:";
const codeShape = /^[A-Za-z0-9_-]{43}$/;
const CODE_MS = 60 * 1000;
const SESSION_SECONDS = 30 * 60;
const userAgent = "DoctorCRE Automated Verification (read-only)";
const mintRequest = z.strictObject({
	partner_slug: z.string().min(1).max(64).default(partner),
	return_to: z.string().max(2048).default("/"),
});

export type AgentVerifyAccessEnv = {
	Bindings: {
		AGENT_VERIFY_ACCESS_AUD?: string;
		AGENT_VERIFY_ACCESS_CLIENT_ID?: string;
	};
};

type MintEnv = JobAccessEnv & PartnerSessionEnv & AgentVerifyAccessEnv;

// Only the code's digest is stored, so a database read cannot open a session.
const codeId = (code: string) =>
	codePrefix + createHash("sha256").update(code).digest("base64url");

async function mintCode(
	pool: QueryPool,
	appOrigin: string,
	partnerSlug: string,
	returnTo: string,
) {
	const now = new Date();
	const expiresAt = new Date(now.getTime() + CODE_MS);
	const code = randomBytes(32).toString("base64url");
	const { rowCount } = await pool.query(
		`with partner as (
			select auth_user_id from doctorcre_auth.partner where slug = $2
		), swept as (
			delete from doctorcre_auth.verification
			where starts_with(id, $6) and "expiresAt" <= $4
		)
		insert into doctorcre_auth.verification (id, identifier, value, "expiresAt", "createdAt", "updatedAt")
		select $1, $1, json_build_object('auth_user_id', auth_user_id, 'return_to', $3::text, 'origin', $5::text)::text,
			$7, $4, $4
		from partner`,
		[
			codeId(code),
			partnerSlug,
			returnTo,
			now,
			appOrigin,
			codePrefix,
			expiresAt,
		],
	);
	return rowCount === 1 ? { code, expiresAt } : undefined;
}

async function redeemCode(pool: QueryPool, appOrigin: string, code: string) {
	const now = new Date();
	const token = randomBytes(32).toString("base64url");
	// Spending the code and opening the session in one statement lets only one redemption win.
	const { rows } = await pool.query<{ return_to: string }>(
		`with spent as (
			delete from doctorcre_auth.verification
			where id = $1 and "expiresAt" > $4
			returning value::jsonb as value
		), opened as (
			insert into doctorcre_auth.session (id, "userId", token, origin, "csrfToken",
				"googleAuthenticatedAt", "createdAt", "expiresAt", "updatedAt", "userAgent", last_seen_at, read_only)
			select $2, p.auth_user_id, $3, $5, $6, $4, $4, $7, $4, $8, $4, true
			from spent join doctorcre_auth.partner p on p.auth_user_id = spent.value->>'auth_user_id'
			where spent.value->>'origin' = $5
			returning id
		)
		select spent.value->>'return_to' as return_to from spent, opened`,
		[
			codeId(code),
			crypto.randomUUID(),
			token,
			now,
			appOrigin,
			crypto.randomUUID(),
			new Date(now.getTime() + SESSION_SECONDS * 1000),
			userAgent,
		],
	);
	const returnTo = rows[0]?.return_to;
	return returnTo === undefined ? undefined : { returnTo, token };
}

// Better Auth reads the session cookie as the token and its signature.
async function sessionCookie(token: string, secret: string) {
	const { makeSignature } = await import("better-auth/crypto");
	const value = encodeURIComponent(
		`${token}.${await makeSignature(token, secret)}`,
	);
	return `${SESSION_COOKIE}=${value}; Path=/; Max-Age=${SESSION_SECONDS}; Secure; HttpOnly; SameSite=Lax`;
}

const invalidField = (field: string) =>
	new Refusal(422, "invalid_field_value", { field });

export const agentVerifyMint = new Hono<MintEnv>().post(
	"/agent-verify-session",
	accessDoor(
		"jobs",
		(env: MintEnv["Bindings"]) =>
			env.AGENT_VERIFY_ACCESS_AUD || env.JOBS_ACCESS_AUD,
	),
	jobStamp,
	async (c) => {
		if (c.get("stamp").job !== job)
			return refuse(c, new Refusal(403, "unknown_job"));
		const verifier = c.env.AGENT_VERIFY_ACCESS_CLIENT_ID?.trim();
		if (!verifier) return c.json({ error: "agent_verify_unconfigured" }, 503);
		const principal = c.get("accessPrincipal");
		if (!principal || !(await equalTokens(verifier, principal)))
			return c.json(sessionRefusals[403](), 403);
		const input = mintRequest.safeParse(
			await c.req.json().catch(() => undefined),
		);
		if (!input.success) return refuse(c, new Refusal(400, "invalid_json"));
		try {
			const config = sessionConfig(c.env);
			const target = appReturn(input.data.return_to, config.appOrigin);
			if (!target) return refuse(c, invalidField("return_to"));
			if (input.data.partner_slug !== partner)
				return refuse(c, invalidField("partner_slug"));
			const minted = await withPartnerAuth(config, ({ pool }) =>
				mintCode(
					pool,
					config.appOrigin,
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
		} catch (error) {
			console.warn("agent verification mint failed:", failureKind(error));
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
				? await withPartnerAuth(config, ({ pool }) =>
						redeemCode(pool, config.appOrigin, code),
					)
				: undefined;
			const target = redeemed && appReturn(redeemed.returnTo, config.appOrigin);
			if (!redeemed || !target) return answer(401, "sign_in_required");
			headers.set(
				"Set-Cookie",
				await sessionCookie(redeemed.token, config.secret),
			);
			headers.set("Location", target.href);
			return new Response(null, { status: 303, headers });
		} catch (error) {
			console.warn("agent verification sign-in failed:", failureKind(error));
			return answer(503, "sign_in_unavailable");
		}
	},
);
