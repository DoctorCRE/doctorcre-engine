import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { routePath } from "hono/route";
import { failureKind } from "./failure.ts";
import { type LiveChannelBinding, revokeLiveSession } from "./live/session.ts";
import {
	type PartnerSession,
	SESSION_COOKIE,
	withPartnerAuth,
} from "./partner-auth.ts";
import { hasWriteProof, sessionRefusals } from "./session.ts";

const FRESHNESS_MS = 10 * 60 * 1000;

export type PartnerSessionEnv = {
	Bindings: {
		LIVE_CHANNEL?: LiveChannelBinding;
		PARTNER_APP_ORIGIN?: string;
		PARTNER_AUTH_DATABASE?: { connectionString: string };
		PARTNER_AUTH_SECRET?: string;
	};
	Variables: {
		partner: PartnerSession["actor"];
		partnerSession: PartnerSession;
	};
};

export function sessionConfig(env: PartnerSessionEnv["Bindings"]) {
	const appOrigin = env.PARTNER_APP_ORIGIN;
	const connectionString = env.PARTNER_AUTH_DATABASE?.connectionString;
	const secret = env.PARTNER_AUTH_SECRET;
	if (!appOrigin || !connectionString || !secret)
		throw new Error("Partner session configuration unavailable");
	return { appOrigin, connectionString, secret };
}

// These reads start or finish a social sign-in, which saves state and tokens.
const signInSteps = [
	/\/marketing\/accounts\/[^/]+\/connect\/?$/,
	/\/marketing\/sign-in\/[^/]+\/callback\/?$/,
];

// A read-only session may read anything and may end itself, nothing more.
function readOnlyAllows({ method, url }: Request) {
	const { pathname } = new URL(url);
	if (method === "POST") return pathname === "/auth/signout";
	return (
		(method === "GET" || method === "HEAD") &&
		!signInSteps.some((step) => step.test(pathname))
	);
}

function checkAppSession(c: Context<PartnerSessionEnv>) {
	const request = c.req.raw;
	const origin = new URL(request.url).origin;
	return withPartnerAuth<PartnerSession | 401 | 403 | "read_only">(
		sessionConfig(c.env),
		async ({ resolveSession, noteSessionUse }) => {
			const session = await resolveSession({
				origin,
				headers: request.headers,
				allowReadOnly: true,
			});
			if (!session) return 401;
			if (session.readOnly && !readOnlyAllows(request)) return "read_only";
			if (!(await hasWriteProof(request, origin, session.csrfToken)))
				return 403;
			await noteSessionUse(session);
			return session;
		},
	);
}

export function sessionUnavailable(
	c: Context,
	verb: string,
	kind: string,
): Response {
	const body = sessionRefusals[503]();
	const route = routePath(c);
	console.warn(
		JSON.stringify({
			event: "engine_failure",
			correlation_id: body.correlation_id,
			status: 503,
			error: body.error,
			method: c.req.method,
			path: !route || route === "*" || route === "/*" ? "unmatched" : route,
			verb,
			kind,
		}),
	);
	c.header("Cache-Control", "no-store");
	return c.json(body, 503);
}

export const requirePartnerSession = createMiddleware<PartnerSessionEnv>(
	async (c, next) => {
		c.header("Cache-Control", "no-store");
		let session: Awaited<ReturnType<typeof checkAppSession>>;
		try {
			session = await checkAppSession(c);
		} catch (error) {
			return sessionUnavailable(c, "partner-session", failureKind(error));
		}
		if (session === "read_only")
			return c.json({ error: "read_only_session" }, 403);
		if (typeof session === "number")
			return c.json(sessionRefusals[session](), session);
		c.set("partner", session.actor);
		c.set("partnerSession", session);
		await next();
		if (c.res.headers.get("Cache-Control") !== "private, no-store")
			c.header("Cache-Control", "no-store");
	},
);

function isSessionFresh({
	googleAuthenticatedAt,
}: Pick<PartnerSession, "googleAuthenticatedAt">) {
	return Date.now() - googleAuthenticatedAt.getTime() < FRESHNESS_MS;
}

// Runs after requirePartnerSession, for changes that need a recent Google sign-in.
export function requireFreshPartnerSession(returnTo: string) {
	return createMiddleware<PartnerSessionEnv>(async (c, next) => {
		if (isSessionFresh(c.get("partnerSession"))) return next();
		return c.json(
			{
				error: "reauth_required",
				reauth_url: `/auth/reauth?return_to=${encodeURIComponent(returnTo)}`,
			},
			403,
			{ "Cache-Control": "no-store" },
		);
	});
}

export function partnerSessionStatus(c: Context<PartnerSessionEnv>) {
	const { actor, csrfToken, googleAuthenticatedAt, readOnly } =
		c.get("partnerSession");
	return c.json({
		actor,
		csrf_token: csrfToken,
		read_only: readOnly,
		reauth_required: !isSessionFresh({ googleAuthenticatedAt }),
		reauth_url: "/auth/reauth?return_to=/",
	});
}

export async function partnerSessions(c: Context<PartnerSessionEnv>) {
	try {
		const sessions = await withPartnerAuth(
			sessionConfig(c.env),
			({ listSessions }) => listSessions(c.get("partnerSession").id),
		);
		return c.json({ sessions });
	} catch (error) {
		return sessionUnavailable(c, "partner-sessions", failureKind(error));
	}
}

export async function partnerRevokeSession(
	c: Context<PartnerSessionEnv, "/auth/sessions/:id/revoke">,
) {
	try {
		const result = await withPartnerAuth(
			sessionConfig(c.env),
			({ revokeChosenSession }) =>
				revokeChosenSession(
					c.get("partnerSession").id,
					c.req.param("id"),
					revokeLiveSession.bind(null, c.env.LIVE_CHANNEL),
				),
		);
		if (result === "refused") return c.json({ error: "not_found" }, 404);
		return c.body(null, 204);
	} catch (error) {
		return sessionUnavailable(c, "partner-revoke-session", failureKind(error));
	}
}

export async function partnerRevokeOtherSessions(
	c: Context<PartnerSessionEnv>,
) {
	try {
		await withPartnerAuth(sessionConfig(c.env), ({ revokeOtherSessions }) =>
			revokeOtherSessions(
				c.get("partnerSession").id,
				revokeLiveSession.bind(null, c.env.LIVE_CHANNEL),
			),
		);
		return c.body(null, 204);
	} catch (error) {
		return sessionUnavailable(
			c,
			"partner-revoke-other-sessions",
			failureKind(error),
		);
	}
}

export async function partnerSignOut(c: Context<PartnerSessionEnv>) {
	try {
		await withPartnerAuth(sessionConfig(c.env), ({ revokeSession }) =>
			revokeSession(
				c.get("partnerSession"),
				revokeLiveSession.bind(null, c.env.LIVE_CHANNEL),
			),
		);
	} catch (error) {
		return sessionUnavailable(c, "partner-sign-out", failureKind(error));
	}
	c.header(
		"Set-Cookie",
		`${SESSION_COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax`,
	);
	return c.redirect("/", 303);
}
