import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { PostgresDialect } from "kysely";
import pg from "pg";
import { borrowTestPool, type QueryPool, useTestPool } from "./test-pool.ts";

let betterAuthModules:
	| Promise<
			readonly [typeof import("better-auth"), typeof import("better-auth/api")]
	  >
	| undefined;
function loadBetterAuth() {
	betterAuthModules ??= Promise.all([
		import("better-auth"),
		import("better-auth/api"),
	]);
	return betterAuthModules;
}

const SESSION_SECONDS = 30 * 24 * 60 * 60;
const IDLE_MS = 7 * 24 * 60 * 60 * 1000;
const LAST_SEEN_REFRESH_MS = 5 * 60 * 1000;
export const SESSION_COOKIE = "__Host-doctorcre_session";

type PartnerAuthConfig = {
	connectionString: string;
	appOrigin: string;
	secret: string;
	google?: { clientId: string; clientSecret: string };
};

type GoogleFlow = {
	startingSessionId: string | undefined;
	reauth?: { sessionId: string; returnURL: string; authUserId?: string };
};

async function partnerAuth(
	pool: QueryPool,
	{ appOrigin, secret, google }: PartnerAuthConfig,
	flow: GoogleFlow,
) {
	const [
		{ betterAuth },
		{ addOAuthServerContext, createAuthMiddleware, getOAuthState },
	] = await loadBetterAuth();
	return betterAuth({
		baseURL: appOrigin,
		basePath: "/auth",
		secret,
		database: {
			dialect: new PostgresDialect({ pool }),
			type: "postgres",
			schemaName: "doctorcre_auth",
		},
		logger: { disabled: true },
		hooks: {
			before: createAuthMiddleware(async ({ path }) => {
				if (path === "/sign-in/social" && flow.startingSessionId)
					await addOAuthServerContext({
						sessionId: flow.startingSessionId,
						appOrigin,
					});
			}),
		},
		socialProviders: google
			? {
					google: {
						...google,
						prompt: "select_account",
						accessType: "online",
						includeGrantedScopes: false,
						disableSignUp: true,
					},
				}
			: {},
		emailAndPassword: { enabled: false, disableSignUp: true },
		user: {
			validateUserInfo: async ({ source }) => {
				const profile = source.oauth?.profile;
				// The ID token comes from Google's HTTPS code exchange using PKCE.
				if (
					!google ||
					(source.action !== "sign-in" && source.action !== "link-account") ||
					source.oauth?.providerId !== "google" ||
					profile?.email_verified !== true ||
					(profile.iss !== "https://accounts.google.com" &&
						profile.iss !== "accounts.google.com") ||
					profile.aud !== google.clientId ||
					(profile.azp !== undefined && profile.azp !== google.clientId) ||
					typeof profile.exp !== "number" ||
					profile.exp * 1000 <= Date.now()
				) {
					return { error: "google_identity_required" };
				}
				if (source.action === "link-account" && !googleOwnsEmail(profile))
					return { error: "google_identity_required" };
				const state = await getOAuthState();
				if (!state || !(await claimGoogleReturn(pool, state)))
					return { error: "state_already_used" };
				const original = state.serverContext;
				if (original) {
					if (
						typeof original.sessionId !== "string" ||
						original.appOrigin !== appOrigin
					)
						return { error: "state_mismatch" };
					flow.reauth = {
						sessionId: original.sessionId,
						returnURL: state.callbackURL,
					};
				}
			},
			additionalFields: {
				partnerUserId: {
					type: "string",
					fieldName: "partner_user_id",
					input: false,
					returned: false,
				},
			},
		},
		account: {
			// A provisioned partner without a Google account links one on a verified sign-in; the database allows one.
			accountLinking: { enabled: true },
			storeAccountCookie: false,
			updateAccountOnSignIn: false,
		},
		advanced: {
			// Better Auth otherwise adds __Secure- in front of our __Host- name.
			useSecureCookies: false,
			defaultCookieAttributes: { secure: true },
			cookies: {
				session_token: { name: SESSION_COOKIE },
				state: { name: "__Host-doctorcre_oauth_state" },
			},
			// Per-request instances must not introspect PostgreSQL catalogs on every auth check.
			database: { joins: true, validateSchema: false },
		},
		session: {
			expiresIn: SESSION_SECONDS,
			disableSessionRefresh: true,
			cookieCache: { enabled: false },
			additionalFields: {
				origin: { type: "string", input: false },
				csrfToken: { type: "string", input: false },
				googleAuthenticatedAt: { type: "date", input: false },
				lastSeenAt: {
					type: "date",
					fieldName: "last_seen_at",
					input: false,
					required: false,
				},
				readOnly: {
					type: "boolean",
					fieldName: "read_only",
					input: false,
					defaultValue: false,
				},
			},
		},
		databaseHooks: {
			account: {
				create: {
					before: async () => ({
						data: { accessToken: null, refreshToken: null, idToken: null },
					}),
				},
			},
			session: {
				create: {
					before: async (session) => {
						if (!(await findPartner(pool, session.userId))) return false;
						if (flow.reauth) {
							// Reauthentication proves identity without issuing another session.
							flow.reauth.authUserId = session.userId;
							return false;
						}
						return {
							data: {
								origin: appOrigin,
								csrfToken: crypto.randomUUID(),
								googleAuthenticatedAt: session.createdAt,
								lastSeenAt: session.createdAt,
							},
						};
					},
				},
			},
		},
	});
}

// Google vouches for who owns an address only for Gmail and the domains it hosts.
function googleOwnsEmail({ email, hd }: { email?: unknown; hd?: unknown }) {
	if (typeof email !== "string") return false;
	const domain = email.slice(email.lastIndexOf("@") + 1).toLowerCase();
	return (
		domain === "gmail.com" ||
		(typeof hd === "string" && hd.toLowerCase() === domain)
	);
}

async function claimGoogleReturn(
	pool: QueryPool,
	{ codeVerifier, expiresAt }: { codeVerifier: string; expiresAt: number },
) {
	// Better Auth checks and deletes state separately, so only one return may issue a session.
	const now = new Date();
	if (now.getTime() >= expiresAt) return false;
	const id = `google-used:${createHash("sha256").update(codeVerifier).digest("hex")}`;
	const { rowCount } = await pool.query(
		`insert into doctorcre_auth.verification (id, identifier, value, "expiresAt", "createdAt", "updatedAt")
		 values ($1, $1, '', $2, $3, $3)
		 on conflict (id) do nothing`,
		[id, new Date(expiresAt), now],
	);
	return rowCount === 1;
}

type Partner = { app_user_id: string; slug: string; display: string };
type PartnerAuth = Awaited<ReturnType<typeof partnerAuth>>;
type SessionConfig = Omit<PartnerAuthConfig, "google">;
// Only callers that refuse writes themselves may accept a read-only session.
type SessionRequest = {
	origin: string;
	headers: Headers;
	allowReadOnly?: true;
};

const idleCutoff = (now: Date) => new Date(now.getTime() - IDLE_MS);

async function refreshSession(
	pool: QueryPool,
	appOrigin: string,
	{ sessionId, authUserId }: { sessionId: string; authUserId: string },
) {
	const { rowCount } = await pool.query(
		`update doctorcre_auth.session
		 set "googleAuthenticatedAt" = greatest("googleAuthenticatedAt", $4),
		     "updatedAt" = greatest("updatedAt", $4),
		     last_seen_at = greatest(last_seen_at, $4)
		 where id = $1 and "userId" = $2 and origin = $3 and "expiresAt" > $4
		   and exists (select from doctorcre_auth.partner where auth_user_id = $2)`,
		[sessionId, authUserId, appOrigin, new Date()],
	);
	return rowCount === 1;
}

async function findPartner(pool: QueryPool, authUserId: string) {
	const { rows } = await pool.query<Partner>(
		"select app_user_id, slug, display from doctorcre_auth.partner where auth_user_id = $1",
		[authUserId],
	);
	return rows[0];
}

// Better Auth signs the session cookie as the token and its HMAC-SHA256 in base64.
export function signSessionToken(token: string, secret: string) {
	return createHmac("sha256", secret).update(token).digest("base64");
}

// Reads the cookie as Better Auth does: the first one named wins, URL-decoded only when it holds "%".
function sessionCookie(header: string | null) {
	for (const pair of header?.split(";") ?? []) {
		const split = pair.indexOf("=");
		if (split === -1 || pair.slice(0, split).trim() !== SESSION_COOKIE)
			continue;
		const raw = pair.slice(split + 1).trim();
		const value = raw.startsWith('"') ? raw.slice(1, -1) : raw;
		try {
			return value.includes("%") ? decodeURIComponent(value) : value;
		} catch {
			return value;
		}
	}
}

function signedSessionToken(headers: Headers, secret: string) {
	const value = sessionCookie(headers.get("cookie")) ?? "";
	const split = value.lastIndexOf(".");
	if (split < 1) return;
	const token = value.slice(0, split);
	const encoder = new TextEncoder();
	const given = encoder.encode(value.slice(split + 1));
	const expected = encoder.encode(signSessionToken(token, secret));
	if (given.length === expected.length && timingSafeEqual(given, expected))
		return token;
}

export type PartnerSession = {
	id: string;
	appUserId: string;
	actor: { slug: string; display: string };
	csrfToken: string;
	googleAuthenticatedAt: Date;
	expiresAt: Date;
	lastSeenAt: Date | null;
	readOnly: boolean;
};

async function resolveSession(
	pool: QueryPool,
	appOrigin: string,
	secret: string,
	{ origin, headers, allowReadOnly }: SessionRequest,
): Promise<PartnerSession | null> {
	if (origin !== appOrigin) return null;
	const token = signedSessionToken(headers, secret);
	if (!token) return null;
	const now = new Date();
	const { rows } = await pool.query<
		Omit<PartnerSession, "actor"> & PartnerSession["actor"]
	>(
		`select s.id, p.app_user_id as "appUserId", p.slug, p.display, s."csrfToken",
		        s."googleAuthenticatedAt", s."expiresAt", s.last_seen_at as "lastSeenAt", s.read_only as "readOnly"
		 from doctorcre_auth.session s
		 join doctorcre_auth.partner p on p.auth_user_id = s."userId"
		 where s.token = $1 and s.origin = $2 and s."expiresAt" > $3
		   and coalesce(s.last_seen_at, s."createdAt") > $4 and ($5 or not s.read_only)
		 limit 1`,
		[token, origin, now, idleCutoff(now), allowReadOnly === true],
	);
	const row = rows[0];
	if (!row) return null;
	const { slug, display, ...session } = row;
	return { ...session, actor: { slug, display } };
}

async function noteSessionUse(
	pool: QueryPool,
	{ id, lastSeenAt }: Pick<PartnerSession, "id" | "lastSeenAt">,
) {
	const now = new Date();
	const cutoff = new Date(now.getTime() - LAST_SEEN_REFRESH_MS);
	if (lastSeenAt && lastSeenAt > cutoff) return;
	await pool.query(
		`update doctorcre_auth.session set last_seen_at = $2
		 where id = $1 and "expiresAt" > $2
		   and (last_seen_at is null or last_seen_at <= $3)`,
		[id, now, cutoff],
	);
}

const browsers: ReadonlyArray<readonly [RegExp, string]> = [
	[/\bEdg(?:A|iOS)?\//, "Edge"],
	[/\b(?:Firefox|FxiOS)\//, "Firefox"],
	[/\b(?:Chrome|CriOS)\//, "Chrome"],
	[/\bVersion\/.*\bSafari\//, "Safari"],
];
const devices: ReadonlyArray<readonly [RegExp, string]> = [
	[/\biPhone\b/, "iPhone"],
	[/\biPad\b/, "iPad"],
	[/\bAndroid\b/, "Android"],
	[/\bWindows\b/, "Windows"],
	[/\bMacintosh\b/, "Mac"],
	[/\bCrOS\b/, "Chromebook"],
	[/\bLinux\b/, "Linux"],
];

function deviceLabel(userAgent: string | null) {
	const agent = userAgent ?? "";
	const browser = browsers.find(([pattern]) => pattern.test(agent))?.[1];
	const device = devices.find(([pattern]) => pattern.test(agent))?.[1];
	if (browser && device) return `${browser} on ${device}`;
	return browser ?? device ?? "Unknown device";
}

type SessionListRow = {
	id: string;
	read_only: boolean;
	user_agent: string | null;
	last_seen_at: Date | null;
	signed_in_at: Date;
	current: boolean;
};

async function listSessions(
	pool: QueryPool,
	origin: string,
	currentId: string,
) {
	const now = new Date();
	const { rows } = await pool.query<SessionListRow>(
		`select listed.id, listed.read_only, listed."userAgent" as user_agent, listed.last_seen_at,
		        listed."createdAt" as signed_in_at, listed.id = caller.id as current
		 from doctorcre_auth.session caller
		 join doctorcre_auth.session listed
		   on listed."userId" = caller."userId" and listed.origin = caller.origin
		 where caller.id = $1 and caller.origin = $2
		   and caller."expiresAt" > $3 and listed."expiresAt" > $3
		   and coalesce(caller.last_seen_at, caller."createdAt") > $4
		   and coalesce(listed.last_seen_at, listed."createdAt") > $4
		 order by listed.last_seen_at desc nulls last, listed."createdAt" desc, listed.id`,
		[currentId, origin, now, idleCutoff(now)],
	);
	return rows.map(
		({ id, read_only, user_agent, last_seen_at, signed_in_at, current }) => ({
			id,
			label: read_only
				? "Automated verification (read-only)"
				: deviceLabel(user_agent),
			last_seen_at: last_seen_at?.toISOString() ?? null,
			signed_in_at: signed_in_at.toISOString(),
			current,
		}),
	);
}

export type SessionToRevoke = Pick<PartnerSession, "id" | "expiresAt">;
type CloseLiveSession = (session: SessionToRevoke) => Promise<void>;

async function revokeSessions(
	pool: QueryPool,
	origin: string,
	sessions: SessionToRevoke[],
	closeLiveSession: CloseLiveSession,
) {
	if (sessions.length === 0) return;
	for (const session of sessions) await closeLiveSession(session);
	await pool.query(
		"delete from doctorcre_auth.session where id = any($1) and origin = $2",
		[sessions.map(({ id }) => id), origin],
	);
}

async function revokeChosenSession(
	pool: QueryPool,
	origin: string,
	currentId: string,
	chosenId: string,
	closeLiveSession: CloseLiveSession,
) {
	const { rows } = await pool.query<SessionToRevoke & { owned: boolean }>(
		`select target.id, target."expiresAt",
		        target."userId" = caller."userId" and target.origin = caller.origin as owned
		 from doctorcre_auth.session target cross join doctorcre_auth.session caller
		 where target.id = $2 and caller.id = $1 and caller.origin = $3
		   and caller."expiresAt" > $4`,
		[currentId, chosenId, origin, new Date()],
	);
	if (rows[0]?.owned === false) return "refused";
	await revokeSessions(pool, origin, rows, closeLiveSession);
	return "revoked";
}

async function revokeOtherSessions(
	pool: QueryPool,
	origin: string,
	currentId: string,
	closeLiveSession: CloseLiveSession,
) {
	const { rows } = await pool.query<SessionToRevoke>(
		`select target.id, target."expiresAt"
		 from doctorcre_auth.session target cross join doctorcre_auth.session caller
		 where caller.id = $1 and caller.origin = $2 and caller."expiresAt" > $3
		   and target."userId" = caller."userId" and target.origin = caller.origin
		   and target.id <> caller.id`,
		[currentId, origin, new Date()],
	);
	await revokeSessions(pool, origin, rows, closeLiveSession);
}

function sessionStore(pool: QueryPool, { appOrigin, secret }: SessionConfig) {
	return {
		pool,
		resolveSession: async (input: SessionRequest) => {
			try {
				return await resolveSession(pool, appOrigin, secret, input);
			} catch {
				throw new Error("Partner session store unavailable");
			}
		},
		noteSessionUse: (session: PartnerSession) => noteSessionUse(pool, session),
		listSessions: (currentId: string) =>
			listSessions(pool, appOrigin, currentId),
		revokeChosenSession: (
			currentId: string,
			chosenId: string,
			closeLiveSession: CloseLiveSession,
		) =>
			revokeChosenSession(
				pool,
				appOrigin,
				currentId,
				chosenId,
				closeLiveSession,
			),
		revokeOtherSessions: (
			currentId: string,
			closeLiveSession: CloseLiveSession,
		) => revokeOtherSessions(pool, appOrigin, currentId, closeLiveSession),
		revokeSession: (
			session: SessionToRevoke,
			closeLiveSession: CloseLiveSession,
		) => revokeSessions(pool, appOrigin, [session], closeLiveSession),
	};
}

export async function withPartnerSession<T>(
	config: SessionConfig,
	run: (store: ReturnType<typeof sessionStore>) => Promise<T>,
): Promise<T> {
	const { secret } = config;
	if (
		typeof secret !== "string" ||
		secret.trim().length < 32 ||
		secret === "better-auth-secret-12345678901234567890"
	)
		throw new Error(
			"Partner auth requires a signing secret of at least 32 characters",
		);

	const configured = new URL(config.appOrigin);
	if (
		configured.protocol !== "https:" ||
		configured.origin !== config.appOrigin
	)
		throw new Error("Partner auth requires an HTTPS app origin");

	const pool: QueryPool = useTestPool()
		? borrowTestPool("default", config.connectionString)
		: new pg.Pool({
				connectionString: config.connectionString,
				max: 1,
			});
	try {
		return await run(sessionStore(pool, config));
	} finally {
		await pool.end();
	}
}

export function withPartnerAuth<T>(
	config: PartnerAuthConfig,
	run: (
		request: ReturnType<typeof sessionStore> & {
			auth: PartnerAuth;
			startGoogle: (
				callbackURL: string,
				sessionId?: string,
			) => Promise<{ headers: Headers; response: { url: string | undefined } }>;
			completeGoogle: (
				request: Request,
			) => Promise<{ response: Response; reauthReturn?: string }>;
		},
	) => Promise<T>,
): Promise<T> {
	return withPartnerSession(config, async (store) => {
		const { pool } = store;
		const flow: GoogleFlow = { startingSessionId: undefined };
		const auth = await partnerAuth(pool, config, flow);
		return run({
			...store,
			auth,
			startGoogle: (callbackURL, sessionId) => {
				flow.startingSessionId = sessionId;
				return auth.api.signInSocial({
					body: { provider: "google", callbackURL },
					headers: new Headers({ origin: config.appOrigin }),
					returnHeaders: true,
				});
			},
			completeGoogle: async (request) => {
				const response = await auth.handler(request);
				const reauth = flow.reauth;
				if (!reauth?.authUserId || response.status >= 500) return { response };
				const { sessionId, authUserId, returnURL } = reauth;
				const current = await resolveSession(
					pool,
					config.appOrigin,
					config.secret,
					{ origin: new URL(request.url).origin, headers: request.headers },
				);
				if (
					current?.id === sessionId &&
					(await refreshSession(pool, config.appOrigin, {
						sessionId,
						authUserId,
					}))
				)
					return { response, reauthReturn: returnURL };
				return { response };
			},
		});
	});
}
