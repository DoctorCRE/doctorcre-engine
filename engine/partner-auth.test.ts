import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { type TestContext, test } from "node:test";
import { exportJWK, generateKeyPair, SignJWT, UnsecuredJWT } from "jose";
import pg from "pg";
import { z } from "zod";
import {
	signSessionToken,
	withPartnerAuth,
	withPartnerSession,
} from "./partner-auth.ts";
import { isArguments } from "./save-door.ts";
import { copyTest, readSchema } from "./test-copy.ts";

const appOrigin = "https://app.example.test";
const secret = randomBytes(32).toString("hex");
const issuedAt = new Date("2030-01-01T00:00:00Z");
const expiresAt = new Date("2030-01-31T00:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const IDLE_MS = 7 * DAY_MS;
function identity(
	id: string,
	slug: string,
	display: string,
	accountPartner = true,
) {
	return { id, slug, display, appUserId: randomUUID(), accountPartner };
}
const first = identity("one", "joe", "Example One");
const second = identity("two", "dell", "Example Two");
const third = identity("three", "sam", "Example Three");
const other = identity("other", "other", "Example Other", false);

function sessionHeaders(token: string) {
	const signature = createHmac("sha256", secret).update(token).digest("base64");
	return new Headers({
		cookie: `__Host-doctorcre_session=${encodeURIComponent(`${token}.${signature}`)}`,
	});
}

test("requires an explicit signing secret and an HTTPS app origin", async () => {
	const config = { connectionString: "", appOrigin, secret: "" };
	for (const invalid of [
		"",
		" ".repeat(32),
		"short",
		"better-auth-secret-12345678901234567890",
	]) {
		await assert.rejects(
			withPartnerAuth(
				{ ...config, secret: invalid },
				({ auth }) => auth.$context,
			),
			/Partner auth requires a signing secret/,
		);
		await assert.rejects(
			withPartnerSession({ ...config, secret: invalid }, async () => {}),
			/Partner auth requires a signing secret/,
		);
	}
	for (const invalid of ["http://app.example.test", `${appOrigin}/`]) {
		await assert.rejects(
			withPartnerSession(
				{ ...config, appOrigin: invalid, secret },
				async () => {},
			),
			/Partner auth requires an HTTPS app origin/,
		);
	}
});

test("signs session tokens exactly as Better Auth does", async () => {
	const { makeSignature } = await import("better-auth/crypto");
	for (const token of ["", "a", "token.with.dots", "tök\u00e9n", randomUUID()])
		for (const key of [secret, "\u00e9".repeat(40)])
			assert.equal(
				signSessionToken(token, key),
				await makeSignature(token, key),
			);
});

test("partner sessions in PostgreSQL", async (t) => {
	const { db, setup, cleanup, connectionString } = copyTest();
	const role = `auth_${randomUUID().replaceAll("-", "")}`;
	const url = new URL(connectionString);
	url.username = role;
	const config = { connectionString: url.href, appOrigin, secret };
	const resolve = (headers: Headers, origin = appOrigin) =>
		withPartnerAuth(config, ({ resolveSession }) =>
			resolveSession({ origin, headers }),
		);
	const issue = (id: string, origin = appOrigin) =>
		withPartnerAuth({ ...config, appOrigin: origin }, async ({ auth }) =>
			(await auth.$context).internalAdapter.createSession(id),
		);
	const lastUse = (id: string, at: Date | null) =>
		db.query(
			"update doctorcre_auth.session set last_seen_at = $2 where id = $1",
			[id, at],
		);
	const addIdentity = (id: string, appUserId: string) =>
		db.query(
			`insert into doctorcre_auth."user"
				(id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
				values ($1, $2, 'Example Auth User', $1 || '@example.test', true, $3, $3)`,
			[id, appUserId, issuedAt],
		);

	await setup();
	try {
		const migration = await readSchema("partner-auth.sql");
		await t.test("migration backs off under write contention", async () => {
			const writer = new pg.Client({ connectionString });
			await writer.connect();
			try {
				await writer.query("begin; lock next.app_user in row exclusive mode");
				await db.query("set statement_timeout = '4s'");
				await assert.rejects(db.query(migration), { code: "55P03" });
			} finally {
				await db.query("rollback; reset statement_timeout");
				await writer.end();
			}
		});
		await db.query(migration);
		await db.query(`create role ${role} login in role engine_partner_auth`);
		for (const { id, appUserId, slug, display, accountPartner } of [
			first,
			second,
			third,
			other,
		]) {
			await db.query("begin");
			await db.query("select set_config('engine.user_id', $1, true)", [
				appUserId,
			]);
			await db.query(
				"insert into next.party (id, kind, name) values ($1, 'person', $2)",
				[appUserId, display],
			);
			await db.query(
				"insert into next.app_user (id, slug, is_account_partner) values ($1, $2, $3)",
				[appUserId, slug, accountPartner],
			);
			await db.query("commit");
			await addIdentity(id, appUserId);
			await db.query(
				`insert into doctorcre_auth.account
					(id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
					values ($1, $1, 'google', $2, $3, $3)`,
				[id, `subject-${id}`, issuedAt],
			);
		}

		t.beforeEach((sub) =>
			sub.mock.timers.enable({ apis: ["Date"], now: issuedAt }),
		);

		await t.test(
			"last-use migration preserves sessions and matches fresh schema",
			async () => {
				const upgrade = await readSchema("add-partner-session-last-seen.sql");
				const column = async () =>
					(
						await db.query(`
					select format_type(atttypid, atttypmod) as type,
					       not attnotnull as nullable, atthasdef as has_default, attacl::text as grants
					from pg_attribute
					where attrelid = 'doctorcre_auth.session'::regclass
					  and attname = 'last_seen_at' and not attisdropped
				`)
					).rows;
				const fresh = await column();
				assert.partialDeepStrictEqual(fresh, [
					{
						type: "timestamp with time zone",
						nullable: true,
						has_default: false,
					},
				]);
				const session = await issue(first.id);
				const row = async () =>
					(
						await db.query<{ session: Record<string, unknown> }>(
							"select to_jsonb(s) as session from doctorcre_auth.session s where id = $1",
							[session.id],
						)
					).rows;
				try {
					await db.query(
						"alter table doctorcre_auth.session drop column last_seen_at",
					);
					const [legacy] = await row();
					assert.ok(legacy);
					for (let attempt = 0; attempt < 2; attempt++) {
						await db.query(upgrade);
						assert.deepEqual(await column(), fresh);
						assert.deepEqual(await row(), [
							{
								session: { ...legacy.session, last_seen_at: null },
							},
						]);
					}
				} finally {
					await db.query("rollback");
					await db.query("delete from doctorcre_auth.session where id = $1", [
						session.id,
					]);
				}
			},
		);
		await t.test(
			"read-only migration is repeatable, matches fresh schema and cannot be upgraded",
			async () => {
				const upgrade = await readSchema("add-agent-verify-session.sql");
				const shape = async () =>
					(
						await db.query(`
					select format_type(atttypid, atttypmod) as type, attnotnull as required,
					       pg_get_expr(adbin, adrelid) as fallback, attacl::text as grants,
					       (select pg_get_constraintdef(oid) from pg_constraint
					        where conrelid = attrelid and conname = 'session_read_only_short') as rule,
					       has_column_privilege('engine_partner_auth', attrelid, attnum, 'UPDATE') as upgradable
					from pg_attribute left join pg_attrdef on adrelid = attrelid and adnum = attnum
					where attrelid = 'doctorcre_auth.session'::regclass
					  and attname = 'read_only' and not attisdropped
				`)
					).rows;
				const fresh = await shape();
				assert.deepEqual(fresh, [
					{
						type: "boolean",
						required: true,
						fallback: "false",
						grants: null,
						rule: 'CHECK (((NOT read_only) OR ("expiresAt" <= ("createdAt" + \'00:30:00\'::interval))))',
						upgradable: false,
					},
				]);
				const session = await issue(first.id);
				try {
					await db.query(`begin;
						alter table doctorcre_auth.session drop constraint session_read_only_short;
						alter table doctorcre_auth.session drop column read_only`);
					for (let attempt = 0; attempt < 2; attempt++) {
						await db.query(upgrade);
						assert.deepEqual(await shape(), fresh);
					}
					const { rows } = await db.query(
						"select read_only from doctorcre_auth.session where id = $1",
						[session.id],
					);
					assert.deepEqual(rows, [{ read_only: false }]);
					await assert.rejects(
						db.query(
							`update doctorcre_auth.session set read_only = true,
								"expiresAt" = "createdAt" + interval '30 minutes 1 second' where id = $1`,
							[session.id],
						),
						{ code: "23514", constraint: "session_read_only_short" },
					);
				} finally {
					await db.query("rollback");
					await db.query("delete from doctorcre_auth.session where id = $1", [
						session.id,
					]);
				}
				await db.query(`begin; set local role ${role}`);
				try {
					await assert.rejects(
						db.query(
							"update doctorcre_auth.session set read_only = false where id = $1",
							[session.id],
						),
						{ code: "42501" },
					);
				} finally {
					await db.query("rollback");
				}
			},
		);
		await t.test(
			"Google sign-in through the named app binding",
			async (sub) => {
				const hooks = registerHooks({
					resolve(specifier, context, nextResolve) {
						if (specifier !== "cloudflare:workers")
							return nextResolve(specifier, context);
						return {
							url: "data:text/javascript,export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env } }",
							shortCircuit: true,
						};
					},
				});
				sub.after(() => hooks.deregister());
				const { PartnerApp, default: publicWorker } = await import(
					"./worker-entry.ts"
				);
				const env = {
					PARTNER_APP_ORIGIN: appOrigin,
					PARTNER_AUTH_DATABASE: { connectionString: config.connectionString },
					PARTNER_AUTH_SECRET: secret,
					PARTNER_GOOGLE_CLIENT_ID: "fixture-client",
					PARTNER_GOOGLE_CLIENT_SECRET: randomBytes(32).toString("hex"),
				};
				const entrypoint: unknown = Reflect.construct(PartnerApp, [
					undefined,
					env,
				]);
				assert.ok(entrypoint instanceof PartnerApp);
				const binding = entrypoint;
				const login = `${appOrigin}/auth/login`;
				const callback = `${appOrigin}/auth/callback/google`;
				const sessionCookie = "__Host-doctorcre_session";
				const cookiePair = (cookie: string) => cookie.split(";", 1)[0] ?? "";
				function cookieFrom(response: Response, name: string) {
					const cookie = response.headers
						.getSetCookie()
						.find((value) => value.startsWith(`${name}=`));
					assert.ok(cookie);
					return cookie;
				}
				function assertCookieFlags(cookie: string, persistent: boolean) {
					assert.match(cookie, /; Path=\//i);
					assert.match(cookie, /; Secure/i);
					assert.match(cookie, /; HttpOnly/i);
					assert.match(cookie, /; SameSite=Lax/i);
					assert.doesNotMatch(cookie, /; Domain=/i);
					assert.match(
						cookie,
						persistent
							? /; Max-Age=2592000(?:;|$)/i
							: /; Max-Age=[1-9]\d{1,2}(?:;|$)/i,
					);
				}
				let challenge: string | null;
				let exchanges = 0;
				sub.mock.method(
					globalThis,
					"fetch",
					async (input: string | URL | Request, init?: RequestInit) => {
						const request = new Request(input, init);
						assert.equal(request.url, "https://oauth2.googleapis.com/token");
						assert.equal(request.method, "POST");
						const body = new URLSearchParams(await request.text());
						assert.equal(body.get("redirect_uri"), callback);
						assert.equal(
							createHash("sha256")
								.update(body.get("code_verifier") ?? "")
								.digest("base64url"),
							challenge,
						);
						exchanges++;
						const code = body.get("code");
						const subjects: Record<string, string> = {
							unknown: "unprovisioned",
							ineligible: "subject-other",
							"different-account": "subject-two",
							"first-link": "subject-two",
							"unverified-link": "subject-two",
							"another-subject": "subject-new",
							"outside-domain": "subject-two",
						};
						const subject = subjects[code ?? ""] ?? "subject-one";
						const profile = {
							sub: subject,
							email:
								subject === "subject-one"
									? "one@example.test"
									: "two@example.test",
							email_verified: !code?.startsWith("unverified"),
							...(code === "outside-domain" ? {} : { hd: "example.test" }),
							name: "Example One",
						};
						const id_token = new UnsecuredJWT(profile)
							.setIssuer("https://accounts.google.com")
							.setAudience(
								code === "wrong-audience"
									? "another-client"
									: env.PARTNER_GOOGLE_CLIENT_ID,
							)
							.setExpirationTime(Math.floor(Date.now() / 1000) + 300)
							.encode();
						return Response.json({
							id_token,
							access_token: "fixture-access-token",
							token_type: "Bearer",
							expires_in: 300,
						});
					},
				);
				async function start(returnTo: string, browser?: Headers) {
					const request = new URL(
						browser ? "/auth/reauth" : "/auth/login",
						appOrigin,
					);
					request.searchParams.set("return_to", returnTo);
					const response = await binding.fetch(
						new Request(request, { headers: new Headers(browser) }),
					);
					assert.equal(response.status, 302);
					assert.equal(response.headers.get("cache-control"), "no-store");
					const authorize = new URL(response.headers.get("location") ?? "");
					assert.equal(authorize.origin, "https://accounts.google.com");
					assert.equal(authorize.searchParams.get("prompt"), "select_account");
					assert.equal(authorize.searchParams.get("redirect_uri"), callback);
					assert.equal(
						authorize.searchParams.get("code_challenge_method"),
						"S256",
					);
					assert.deepEqual(
						authorize.searchParams.get("scope")?.split(" ").sort(),
						["email", "openid", "profile"],
					);
					challenge = authorize.searchParams.get("code_challenge");
					assert.ok(challenge);
					const state = authorize.searchParams.get("state");
					assert.ok(state);
					const cookie = cookieFrom(response, "__Host-doctorcre_oauth_state");
					assertCookieFlags(cookie, false);
					return { state, cookie: cookiePair(cookie) };
				}
				function complete(
					{ state, cookie }: Awaited<ReturnType<typeof start>>,
					code = "verified",
					browser?: Headers,
				) {
					const url = new URL(callback);
					url.search = new URLSearchParams({
						state,
						...(code === "cancel" ? { error: "access_denied" } : { code }),
						return_to: "https://outside.example.test",
					}).toString();
					const cookies = [browser?.get("cookie"), cookie].filter(Boolean);
					return binding.fetch(
						new Request(url, {
							headers: {
								cookie: cookies.join("; "),
								"Sec-Fetch-Site": "cross-site",
							},
						}),
					);
				}
				const count = async () =>
					(await db.query("select id from doctorcre_auth.session")).rows.length;
				const initialSessions = await count();
				const assertRefused = (response: Response) => {
					assert.equal(response.status, 401);
					assert.equal(response.headers.get("cache-control"), "no-store");
					assert.ok(
						response.headers
							.getSetCookie()
							.every((cookie) => !cookie.startsWith(`${sessionCookie}=`)),
					);
				};

				assert.equal((await publicWorker.request(login)).status, 404);
				assert.equal((await publicWorker.request(callback)).status, 404);
				assert.equal(
					(
						await binding.fetch(
							new Request("https://worker.example.test/auth/login"),
						)
					).status,
					404,
				);
				const path = "/deals.html?deal=example#notes";
				const flow = await start(path);
				assertRefused(await complete({ ...flow, state: "wrong-state" }));
				assertRefused(await complete({ ...flow, cookie: "" }));
				assert.equal(exchanges, 0);
				assert.equal(await count(), initialSessions);
				const signedIn = await complete(flow);
				assert.equal(signedIn.status, 302);
				assert.equal(signedIn.headers.get("cache-control"), "no-store");
				assert.equal(signedIn.headers.get("location"), `${appOrigin}${path}`);
				assert.equal(signedIn.headers.getSetCookie().length, 2);
				assert.match(
					cookieFrom(signedIn, "__Host-doctorcre_oauth_state"),
					/; Max-Age=0/i,
				);
				const persistent = cookieFrom(signedIn, sessionCookie);
				assertCookieFlags(persistent, true);
				const recovered = await resolve(
					new Headers({ cookie: cookiePair(persistent) }),
				);
				assert.equal(recovered?.appUserId, first.appUserId);
				assert.deepEqual(recovered.expiresAt, expiresAt);
				assertRefused(await complete(flow));
				assert.equal(exchanges, 1);

				for (const code of [
					"unverified",
					"unknown",
					"ineligible",
					"wrong-audience",
				]) {
					assertRefused(await complete(await start("/"), code));
				}
				assert.equal(await count(), initialSessions + 1);
				for (const path of [
					"https://outside.example.test",
					"//outside.example.test",
					"/\\outside.example.test",
				]) {
					const response = await complete(await start(path));
					assert.equal(response.status, 302);
					assert.equal(response.headers.get("location"), `${appOrigin}/`);
				}
				const concurrent = await start("/");
				const results = await Promise.all([
					complete(concurrent, "first"),
					complete(concurrent, "second"),
				]);
				assert.deepEqual(
					results.map((response) => response.status).sort(),
					[302, 401],
				);
				assert.equal(await count(), initialSessions + 5);

				sub.mock.timers.reset();
				await sub.test(
					"a provisioned partner links a first Google account once",
					async () => {
						const accounts = () =>
							db.query<{ accountId: string }>(
								`select "accountId" from doctorcre_auth.account where "userId" = $1`,
								[second.id],
							);
						await db.query(
							`delete from doctorcre_auth.account where "userId" = $1`,
							[second.id],
						);
						assertRefused(await complete(await start("/"), "unverified-link"));
						assertRefused(await complete(await start("/"), "outside-domain"));
						assert.equal((await accounts()).rows.length, 0);
						const linked = await complete(await start("/"), "first-link");
						assert.equal(linked.status, 302);
						const session = await resolve(
							new Headers({
								cookie: cookiePair(cookieFrom(linked, sessionCookie)),
							}),
						);
						assert.equal(session?.appUserId, second.appUserId);
						assert.deepEqual(
							(
								await db.query(
									`select "accessToken", "refreshToken", "idToken" from doctorcre_auth.account where "userId" = $1`,
									[second.id],
								)
							).rows,
							[{ accessToken: null, refreshToken: null, idToken: null }],
						);
						assertRefused(await complete(await start("/"), "another-subject"));
						assert.deepEqual(
							(await accounts()).rows.map(({ accountId }) => accountId),
							["subject-two"],
						);
					},
				);

				async function staleSession(reauth: TestContext) {
					reauth.mock.timers.setTime(issuedAt.getTime());
					const session = await issue(first.id);
					const browser = sessionHeaders(session.token);
					reauth.mock.timers.tick(600_000);
					const stored = await resolve(browser);
					assert.ok(stored);
					return { browser, csrfToken: stored.csrfToken };
				}
				async function assertFreshness(
					browser: Headers,
					reauthRequired: boolean,
				) {
					const status = await binding.fetch(
						new Request(`${appOrigin}/auth/session`, { headers: browser }),
					);
					assert.equal(status.status, 200);
					assert.partialDeepStrictEqual(await status.json(), {
						reauth_required: reauthRequired,
					});
				}
				await sub.test(
					"reauth without a session redirects to login with the local return path",
					async () => {
						const response = await binding.fetch(
							new Request(`${appOrigin}/auth/reauth?return_to=%2Fcalendar`),
						);
						assert.equal(response.status, 302);
						assert.equal(
							response.headers.get("location"),
							`${login}?return_to=%2Fcalendar`,
						);
					},
				);
				await sub.test(
					"reauth refreshes the same session for exactly ten minutes and refuses replay",
					async (reauth) => {
						const { browser } = await staleSession(reauth);
						const sessions = await count();
						await assertFreshness(browser, true);
						const original = await resolve(browser);
						const flow = await start(path, browser);
						const refreshed = await complete(flow, "verified", browser);
						assert.equal(refreshed.status, 302);
						assert.equal(
							refreshed.headers.get("location"),
							`${appOrigin}${path}`,
						);
						assert.match(
							cookieFrom(refreshed, "__Host-doctorcre_oauth_state"),
							/; Max-Age=0/i,
						);
						assert.equal(refreshed.headers.getSetCookie().length, 1);
						assert.equal(await count(), sessions);
						assert.deepEqual(await resolve(browser), {
							...original,
							googleAuthenticatedAt: new Date(),
						});
						reauth.mock.timers.tick(599_999);
						await assertFreshness(browser, false);
						reauth.mock.timers.tick(1);
						await assertFreshness(browser, true);
						assertRefused(await complete(flow, "verified", browser));
						await assertFreshness(browser, true);
					},
				);
				for (const code of ["different-account", "cancel"]) {
					await sub.test(
						`reauth leaves freshness alone on ${code}`,
						async (reauth) => {
							const { browser } = await staleSession(reauth);
							const sessions = await count();
							assertRefused(
								await complete(await start(path, browser), code, browser),
							);
							await assertFreshness(browser, true);
							assert.equal(await count(), sessions);
						},
					);
				}
				await sub.test(
					"reauth requires the original browser session",
					async (reauth) => {
						const { browser } = await staleSession(reauth);
						const { browser: other } = await staleSession(reauth);
						assertRefused(
							await complete(await start(path, browser), "verified", other),
						);
						await assertFreshness(browser, true);
						await assertFreshness(other, true);
					},
				);
				await sub.test(
					"an idle sign-in signs in again instead of confirming",
					async (reauth) => {
						const { browser } = await staleSession(reauth);
						reauth.mock.timers.tick(IDLE_MS);
						const response = await binding.fetch(
							new Request(`${appOrigin}/auth/reauth?return_to=%2Fsettings`, {
								headers: browser,
							}),
						);
						assert.equal(response.status, 302);
						assert.equal(
							response.headers.get("location"),
							`${login}?return_to=%2Fsettings`,
						);
					},
				);
				await sub.test(
					"confirming with Google counts as use of the sign-in",
					async (reauth) => {
						const { browser } = await staleSession(reauth);
						reauth.mock.timers.tick(IDLE_MS - 600_001);
						const confirmed = await complete(
							await start("/settings", browser),
							"verified",
							browser,
						);
						assert.equal(confirmed.status, 302);
						assert.deepEqual((await resolve(browser))?.lastSeenAt, new Date());
					},
				);
				await sub.test(
					"a confirmation started before the idle limit cannot finish after it",
					async (reauth) => {
						const { browser } = await staleSession(reauth);
						reauth.mock.timers.tick(IDLE_MS - 600_001);
						const flow = await start("/settings", browser);
						reauth.mock.timers.tick(1);
						assertRefused(await complete(flow, "verified", browser));
					},
				);
				await sub.test(
					"sign-out during reauth leaves no session for a late callback",
					async (reauth) => {
						const { browser, csrfToken } = await staleSession(reauth);
						const flow = await start(path, browser);
						const sessions = await count();
						const headers = new Headers(browser);
						headers.set("Origin", appOrigin);
						headers.set("Sec-Fetch-Site", "same-origin");
						headers.set("x-carr-csrf", csrfToken);
						const signedOut = await binding.fetch(
							new Request(`${appOrigin}/auth/signout`, {
								method: "POST",
								headers,
							}),
						);
						assert.equal(signedOut.status, 303);
						assertRefused(await complete(flow, "verified", browser));
						assert.equal(await resolve(browser), null);
						assert.equal(await count(), sessions - 1);
					},
				);
				await sub.test(
					"a stale sign-in confirms with Google before signing out other devices",
					async (reauth) => {
						const { browser, csrfToken } = await staleSession(reauth);
						const headers = new Headers(browser);
						headers.set("Origin", appOrigin);
						headers.set("Sec-Fetch-Site", "same-origin");
						headers.set("x-carr-csrf", csrfToken);
						const revokeOthers = () =>
							binding.fetch(
								new Request(`${appOrigin}/auth/sessions/revoke-others`, {
									method: "POST",
									headers,
								}),
							);
						const refused = await revokeOthers();
						assert.equal(refused.status, 403);
						assert.equal(refused.headers.get("cache-control"), "no-store");
						assert.deepEqual(await refused.json(), {
							error: "reauth_required",
							reauth_url: "/auth/reauth?return_to=%2Fsettings",
						});
						const confirmed = await complete(
							await start("/settings", browser),
							"verified",
							browser,
						);
						assert.equal(confirmed.status, 302);
						assert.equal((await revokeOthers()).status, 204);
					},
				);
			},
		);
		await t.test(
			"resolves all flagged partners and checks origin",
			async () => {
				for (const { id, appUserId, slug, display } of [first, second, third]) {
					const session = await issue(id);
					const resolved = await resolve(sessionHeaders(session.token));
					assert.ok(resolved?.csrfToken);
					assert.deepEqual(resolved, {
						id: session.id,
						appUserId,
						actor: { slug, display },
						csrfToken: resolved.csrfToken,
						googleAuthenticatedAt: issuedAt,
						expiresAt,
						lastSeenAt: issuedAt,
						readOnly: false,
					});
				}
				const elsewhere = "https://other.example.test";
				const session = await issue(first.id, elsewhere);
				const headers = sessionHeaders(session.token);
				assert.equal(await resolve(headers), null);
				assert.equal(await resolve(headers, elsewhere), null);
			},
		);

		await t.test("refuses unknown and ineligible users", async () => {
			await assert.rejects(addIdentity("unknown", randomUUID()), {
				code: "23503",
			});
			assert.equal(await resolve(sessionHeaders("unknown-token")), null);
			assert.equal(Boolean(await issue(other.id)), false);
			const sessions = await db.query(
				'select id from doctorcre_auth.session where "userId" = $1',
				[other.id],
			);
			assert.equal(sessions.rowCount, 0);
		});
		await t.test("requires unique subjects and partner links", async () => {
			await assert.rejects(
				db.query(
					`update doctorcre_auth.account set "accountId" = 'subject-one' where "userId" = 'two'`,
				),
				{ code: "23505" },
			);
			await assert.rejects(addIdentity("duplicate", first.appUserId), {
				code: "23505",
			});
		});

		await t.test(
			"ordinary use never extends the 30-day lifetime",
			async (sub) => {
				const session = await issue(first.id);
				const headers = sessionHeaders(session.token);
				await lastUse(session.id, new Date(expiresAt.getTime() - 60_000));
				sub.mock.timers.setTime(expiresAt.getTime() - 1);
				assert.deepEqual((await resolve(headers))?.expiresAt, expiresAt);
				sub.mock.timers.setTime(expiresAt.getTime());
				assert.equal(await resolve(headers), null);
				sub.mock.timers.tick(1);
				assert.equal(await resolve(headers), null);
			},
		);

		await t.test("ends a sign-in unused for seven days", async (sub) => {
			const active = await issue(first.id);
			const idle = await issue(first.id);
			const legacy = await issue(first.id);
			sub.mock.timers.setTime(issuedAt.getTime() + 20 * DAY_MS);
			await lastUse(active.id, new Date(Date.now() - IDLE_MS + 1));
			await lastUse(idle.id, new Date(Date.now() - IDLE_MS));
			await lastUse(legacy.id, null);
			assert.equal(
				(await resolve(sessionHeaders(active.token)))?.id,
				active.id,
			);
			assert.equal(await resolve(sessionHeaders(idle.token)), null);
			assert.equal(await resolve(sessionHeaders(legacy.token)), null);
			const listed = (id: string) =>
				withPartnerAuth(config, ({ listSessions }) => listSessions(id));
			const ids = (await listed(active.id)).map(({ id }) => id);
			assert.ok(ids.includes(active.id));
			assert.ok(!ids.includes(idle.id));
			assert.ok(!ids.includes(legacy.id));
			assert.deepEqual(await listed(idle.id), []);
			const recentLegacy = await issue(first.id);
			await lastUse(recentLegacy.id, null);
			assert.ok(await resolve(sessionHeaders(recentLegacy.token)));
		});

		await t.test("revokes only the ended session immediately", async () => {
			const revoked = await issue(second.id);
			const surviving = await issue(second.id);
			const headers = sessionHeaders(revoked.token);
			assert.ok(await resolve(headers));
			await withPartnerAuth(config, async ({ auth }) => {
				await (await auth.$context).internalAdapter.deleteSession(
					revoked.token,
				);
			});
			assert.equal(await resolve(headers), null);
			assert.ok(await resolve(sessionHeaders(surviving.token)));
		});

		await t.test("partner routes through the app binding", async (routes) => {
			// The inherited hook supplies a fresh clock to each route test.
			routes.mock.timers.reset();
			const hooks = registerHooks({
				resolve(specifier, context, nextResolve) {
					if (specifier === "cloudflare:workers") {
						return {
							url: "data:text/javascript,export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env } }",
							shortCircuit: true,
						};
					}
					return nextResolve(specifier, context);
				},
			});
			routes.after(() => hooks.deregister());
			const { default: worker, PartnerApp } = await import("./worker-entry.ts");
			const writer = `${role}_writer`;
			routes.after(async () => {
				await db.query(`rollback; drop role if exists ${writer}`);
			});
			await db.query(`begin; set local engine.job = 'old_system';
				create role ${writer} login in role engine;
				insert into role (slug, label) values ('lead', 'Lead');
				insert into stage (role, slug, label) values ('lead', 'opportunity', 'Opportunity');
				insert into how_found (slug, label) values ('referral', 'Referral');
				commit;`);
			const writerUrl = new URL(connectionString);
			writerUrl.username = writer;
			const env = {
				PARTNER_APP_ORIGIN: appOrigin,
				PARTNER_AUTH_DATABASE: { connectionString: config.connectionString },
				PARTNER_AUTH_SECRET: secret,
				DATABASE_WRITER: { connectionString: writerUrl.href },
			};
			const bind = (bindings: object = env) => {
				const binding: unknown = Reflect.construct(PartnerApp, [
					undefined,
					bindings,
				]);
				assert.ok(binding instanceof PartnerApp);
				return binding;
			};
			const binding = bind();
			const statusPath = "/auth/session";
			const whoamiPath = "/api/engine/whoami";
			const paths = [statusPath, whoamiPath];
			const forged = {
				"Engine-For-User": second.slug,
				"Engine-Job": "agent",
				"X-Forwarded-User": second.slug,
			};
			const browserSession = async (partner = first, origin = appOrigin) => {
				const session = await issue(partner.id, origin);
				const headers = sessionHeaders(session.token);
				for (const [name, value] of Object.entries(forged))
					headers.set(name, value);
				const stored = await withPartnerAuth(
					{ ...config, appOrigin: origin },
					({ resolveSession }) => resolveSession({ origin, headers }),
				);
				assert.ok(stored);
				return { id: session.id, headers, csrfToken: stored.csrfToken };
			};
			const request = (
				path: string,
				headers: HeadersInit,
				origin = appOrigin,
			) => new Request(origin + path, { headers });
			const read = (path: string, headers: HeadersInit, origin = appOrigin) =>
				binding.fetch(request(path, headers, origin));
			const publicRead = (path: string, headers: HeadersInit) =>
				worker.fetch(
					request(path, headers, "https://engine.example.test"),
					env,
				);
			const check = (response: Response, status: number) => {
				assert.equal(response.status, status);
				assert.equal(response.headers.get("Cache-Control"), "no-store");
			};
			const proofs = (headers: Headers, token: string) => {
				const proved = new Headers(headers);
				proved.set("Origin", appOrigin);
				proved.set("Sec-Fetch-Site", "same-origin");
				proved.set("x-carr-csrf", token);
				return proved;
			};
			const save = (headers: Headers) =>
				binding.fetch(
					new Request(`${appOrigin}/api/engine/prospects`, {
						method: "POST",
						headers,
						body: JSON.stringify({
							idempotency_key: randomUUID(),
							name: "Example Prospect",
							kind: "company",
							how_found: "referral",
							note: "Example note",
						}),
					}),
				);
			const signOut = (headers: Headers) =>
				binding.fetch(
					new Request(`${appOrigin}/auth/signout`, { method: "POST", headers }),
				);

			await routes.test(
				"Doc question uploads and standing jobs require the partner's write proof",
				async () => {
					const session = await browserSession();
					const body = {
						instruction: "Review the fictional agenda",
						schedule: { kind: "weekly", weekdays: [1], time: "08:30" },
						destination: { kind: "new_chat" },
						paused: true,
					};
					const jobs = "/api/engine/doc/standing-jobs";
					const submit = (
						path: string,
						headers: HeadersInit,
						input: BodyInit,
					) =>
						binding.fetch(
							new Request(appOrigin + path, {
								method: "POST",
								headers,
								body: input,
							}),
						);
					check(await read(jobs, {}), 401);
					check(await submit(jobs, session.headers, JSON.stringify(body)), 403);
					const headers = proofs(session.headers, session.csrfToken);
					check(await submit(jobs, headers, JSON.stringify(body)), 201);
					assert.partialDeepStrictEqual(
						await (await read(jobs, headers)).json(),
						{ jobs: [body] },
					);

					const form = new FormData();
					form.set(
						"ask",
						JSON.stringify({
							idempotency_key: randomUUID(),
							question: "Review the fictional file",
						}),
					);
					form.set(
						"files",
						new Blob(["text"], { type: "text/plain" }),
						"example.txt",
					);
					const ask = "/api/engine/doc/turns";
					check(await submit(ask, session.headers, form), 403);
					check(await submit(ask, headers, form), 422);
				},
			);

			await routes.test(
				"browser failure reports need a signed-in partner's write proof",
				async (sub) => {
					const logged = sub.mock.method(console, "warn", () => {});
					const session = await browserSession();
					const post = (headers: HeadersInit) =>
						binding.fetch(
							new Request(`${appOrigin}/api/engine/browser-failures`, {
								method: "POST",
								headers,
								body: JSON.stringify({
									kind: "runtime",
									name: "Error",
									route: "/",
								}),
							}),
						);
					check(await post({}), 401);
					check(await post(session.headers), 403);
					assert.equal(logged.mock.callCount(), 0);
					check(await post(proofs(session.headers, session.csrfToken)), 204);
					assert.equal(logged.mock.callCount(), 1);
				},
			);

			const sessionsPath = "/auth/sessions";
			const elsewhere = "https://other.example.test";
			await routes.test(
				"lists active sign-ins for this partner and app origin",
				async (sub) => {
					check(await read(sessionsPath, {}), 401);
					const expired = await browserSession();
					sub.mock.timers.setTime(expiresAt.getTime() + 1);
					const signedIn = new Date();
					const older = await browserSession();
					await browserSession(second);
					await browserSession(first, elsewhere);
					sub.mock.timers.tick(60_000);
					const current = await browserSession();
					const legacy = await browserSession();
					const currentSignIn = new Date();
					await db.query(
						`update doctorcre_auth.session
					 set "userAgent" = $2, "ipAddress" = '192.0.2.1' where id = $1`,
						[
							current.id,
							"Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Safari/604.1",
						],
					);
					await db.query(
						'update doctorcre_auth.session set "userAgent" = $2 where id = $1',
						[
							older.id,
							"Mozilla/5.0 (Android 15; Mobile; rv:128.0) Gecko/128.0 Firefox/128.0",
						],
					);
					await db.query(
						"update doctorcre_auth.session set last_seen_at = null where id = $1",
						[legacy.id],
					);

					const listed = await read(sessionsPath, current.headers);
					check(listed, 200);
					assert.deepEqual(await listed.json(), {
						sessions: [
							{
								id: current.id,
								label: "Safari on iPhone",
								last_seen_at: currentSignIn.toISOString(),
								signed_in_at: currentSignIn.toISOString(),
								current: true,
							},
							{
								id: older.id,
								label: "Firefox on Android",
								last_seen_at: signedIn.toISOString(),
								signed_in_at: signedIn.toISOString(),
								current: false,
							},
							{
								id: legacy.id,
								label: "Unknown device",
								last_seen_at: null,
								signed_in_at: currentSignIn.toISOString(),
								current: false,
							},
						],
					});
					check(await read(sessionsPath, current.headers, elsewhere), 401);
					check(await read(sessionsPath, expired.headers), 401);
					assert.equal(
						(await publicRead(sessionsPath, current.headers)).status,
						404,
					);
				},
			);

			await routes.test(
				"bounds last use and keeps it separate from freshness and expiry",
				async (sub) => {
					const current = await browserSession();
					const stored = async () =>
						(
							await db.query(
								'select last_seen_at, "googleAuthenticatedAt", "expiresAt", "updatedAt" from doctorcre_auth.session where id = $1',
								[current.id],
							)
						).rows[0];
					const initial = {
						last_seen_at: issuedAt,
						googleAuthenticatedAt: issuedAt,
						expiresAt,
						updatedAt: issuedAt,
					};
					check(await read(sessionsPath, current.headers), 200);
					assert.deepEqual(await stored(), initial);
					sub.mock.timers.tick(299_999);
					check(await read(whoamiPath, current.headers), 200);
					assert.deepEqual(await stored(), initial);
					sub.mock.timers.tick(1);
					check(await save(current.headers), 403);
					assert.deepEqual(await stored(), initial);
					check(await save(proofs(current.headers, current.csrfToken)), 201);
					assert.deepEqual(await stored(), {
						...initial,
						last_seen_at: new Date(),
					});
					await db.query(
						"update doctorcre_auth.session set last_seen_at = null where id = $1",
						[current.id],
					);
					sub.mock.timers.tick(300_000);
					const status = await read(statusPath, current.headers);
					check(status, 200);
					assert.partialDeepStrictEqual(await status.json(), {
						reauth_required: true,
					});
					assert.deepEqual(await stored(), {
						...initial,
						last_seen_at: new Date(),
					});
					sub.mock.timers.setTime(expiresAt.getTime());
					check(await read(sessionsPath, current.headers), 401);
				},
			);

			await routes.test(
				"revokes only chosen sign-ins with proof and allows safe retries",
				async () => {
					const current = await browserSession();
					const chosen = await browserSession();
					const sibling = await browserSession();
					const foreign = await browserSession(second);
					const crossOrigin = await browserSession(first, elsewhere);
					const crossOriginBinding = bind({
						...env,
						PARTNER_APP_ORIGIN: elsewhere,
					});
					const revoke = (path: string, headers: Headers, origin = appOrigin) =>
						binding.fetch(
							new Request(origin + sessionsPath + path, {
								method: "POST",
								headers,
							}),
						);
					const one = `/${encodeURIComponent(chosen.id)}/revoke`;
					const others = "/revoke-others";
					const proved = proofs(current.headers, current.csrfToken);
					for (const path of [one, others]) {
						check(await revoke(path, new Headers()), 401);
						check(await revoke(path, proved, elsewhere), 401);
						for (const [header, wrong] of Object.entries({
							Origin: elsewhere,
							"Sec-Fetch-Site": "same-site",
							"x-carr-csrf": chosen.csrfToken,
						})) {
							const invalid = new Headers(proved);
							invalid.delete(header);
							check(await revoke(path, invalid), 403);
							invalid.set(header, wrong);
							check(await revoke(path, invalid), 403);
						}
						check(await read(whoamiPath, chosen.headers), 200);
						check(await read(whoamiPath, sibling.headers), 200);
					}
					for (const { id } of [foreign, crossOrigin]) {
						check(
							await revoke(`/${encodeURIComponent(id)}/revoke`, proved),
							404,
						);
					}
					check(await revoke(one, proved), 204);
					check(await revoke(one, proved), 204);
					check(await read(whoamiPath, chosen.headers), 401);
					check(await save(proofs(chosen.headers, chosen.csrfToken)), 401);
					check(await read(whoamiPath, sibling.headers), 200);
					check(await revoke(others, proved), 204);
					check(await revoke(others, proved), 204);
					check(await read(whoamiPath, sibling.headers), 401);
					check(await save(proofs(sibling.headers, sibling.csrfToken)), 401);
					check(await read(whoamiPath, current.headers), 200);
					check(await read(whoamiPath, foreign.headers), 200);
					check(
						await crossOriginBinding.fetch(
							request(whoamiPath, crossOrigin.headers, elsewhere),
						),
						200,
					);
				},
			);

			await routes.test(
				"security changes need a Google sign-in within ten minutes",
				async (sub) => {
					const current = await browserSession();
					const chosen = await browserSession();
					await browserSession();
					const proved = proofs(current.headers, current.csrfToken);
					const post = (path: string) =>
						binding.fetch(
							new Request(appOrigin + path, {
								method: "POST",
								headers: proved,
							}),
						);
					const one = `${sessionsPath}/${encodeURIComponent(chosen.id)}/revoke`;
					const others = `${sessionsPath}/revoke-others`;
					sub.mock.timers.tick(600_000);
					for (const path of [one, others, "/api/engine/doc/link"]) {
						const refused = await post(path);
						check(refused, 403);
						assert.deepEqual(await refused.json(), {
							error: "reauth_required",
							reauth_url: "/auth/reauth?return_to=%2Fsettings",
						});
					}
					check(await read(whoamiPath, chosen.headers), 200);
					check(await save(proved), 201);
					const sendNow = await post(
						`/api/engine/reply-drafts/${randomUUID()}/send-now`,
					);
					assert.notEqual(sendNow.status, 403);
					await db.query(
						'update doctorcre_auth.session set "googleAuthenticatedAt" = $2 where id = $1',
						[current.id, new Date(Date.now() - 599_999)],
					);
					check(await post(one), 204);
					check(await post(others), 204);
					check(await read(whoamiPath, chosen.headers), 401);
				},
			);

			await routes.test(
				"a sign-in unused for seven days is refused and unlisted",
				async (sub) => {
					const current = await browserSession();
					const idle = await browserSession();
					sub.mock.timers.tick(IDLE_MS - 1);
					check(await read(whoamiPath, current.headers), 200);
					const listed = await read(sessionsPath, current.headers);
					check(listed, 200);
					const listedIds = async (response: Response) =>
						z
							.object({ sessions: z.array(z.object({ id: z.string() })) })
							.parse(await response.json())
							.sessions.map(({ id }) => id);
					assert.ok((await listedIds(listed)).includes(idle.id));
					sub.mock.timers.tick(1);
					check(await read(whoamiPath, idle.headers), 401);
					check(await read(sessionsPath, idle.headers), 401);
					const relisted = await read(sessionsPath, current.headers);
					check(relisted, 200);
					assert.ok(!(await listedIds(relisted)).includes(idle.id));
				},
			);

			for (const partner of [first, second]) {
				await routes.test(`reads and saves as ${partner.display}`, async () => {
					const { headers, csrfToken } = await browserSession(partner);
					const actor = { slug: partner.slug, display: partner.display };
					const status = await read(statusPath, headers);
					check(status, 200);
					assert.deepEqual(await status.json(), {
						actor,
						csrf_token: csrfToken,
						read_only: false,
						reauth_required: false,
						reauth_url: "/auth/reauth?return_to=/",
					});
					const whoami = await read(whoamiPath, headers);
					check(whoami, 200);
					assert.deepEqual(await whoami.json(), actor);
					const saved = await save(proofs(headers, csrfToken));
					check(saved, 201);
					const answer = await saved.json();
					assert.ok(isArguments(answer));
					const { rows } = await db.query(
						"select changed_by_user_id from activity where id = $1",
						[answer.activity_id],
					);
					assert.deepEqual(rows, [{ changed_by_user_id: partner.appUserId }]);
				});
			}

			await routes.test(
				"Doc is app-only and requires session write proofs",
				async () => {
					const { headers, csrfToken } = await browserSession();
					const path = "/api/engine/doc/conversations";
					check(await read(path, {}), 401);
					assert.equal(
						(
							await publicRead(path, {
								Cookie: "__Host-dealroom_session=example",
							})
						).status,
						401,
					);
					const ask = (headers: Headers) =>
						binding.fetch(
							new Request(`${appOrigin}/api/engine/doc/turns`, {
								method: "POST",
								headers,
								body: JSON.stringify({
									idempotency_key: randomUUID(),
									question: "What should I review?",
								}),
							}),
						);
					for (const proof of ["Origin", "Sec-Fetch-Site", "x-carr-csrf"]) {
						const incomplete = proofs(headers, csrfToken);
						incomplete.delete(proof);
						check(await ask(incomplete), 403);
					}
					const response = await ask(proofs(headers, csrfToken));
					check(response, 202);
					const result = await response.json();
					assert.ok(isArguments(result));
					assert.ok(isArguments(result.turn));
					assert.equal(result.turn.state, "queued");
					assert.equal(
						result.turn.waiting_reason,
						"Doc isn't set up on your Mac yet.",
					);
					const chat = `${path}/${result.conversation_id}`;
					check(await read(chat, headers), 200);
					const other = await browserSession(second);
					check(await read(chat, other.headers), 404);
				},
			);

			await routes.test(
				"requires each same-origin write proof from this session",
				async () => {
					const { headers, csrfToken } = await browserSession();
					const other = await browserSession(second);
					for (const [header, wrong] of Object.entries({
						Origin: "https://other.example.test",
						"Sec-Fetch-Site": "same-site",
						"x-carr-csrf": other.csrfToken,
					})) {
						const proved = proofs(headers, csrfToken);
						proved.delete(header);
						check(await save(proved), 403);
						proved.set(header, wrong);
						check(await save(proved), 403);
					}
				},
			);

			await routes.test(
				"refuses absent, expired, and wrong-origin sessions",
				async (sub) => {
					const { headers } = await browserSession();
					for (const path of paths) {
						check(await read(path, forged), 401);
						check(await read(path, headers, "https://other.example.test"), 401);
					}
					sub.mock.timers.setTime(expiresAt.getTime());
					for (const path of paths) check(await read(path, headers), 401);
				},
			);

			await routes.test(
				"session status reports freshness at ten minutes",
				async (sub) => {
					const { headers } = await browserSession();
					sub.mock.timers.tick(599_999);
					const fresh = await read(statusPath, headers);
					assert.partialDeepStrictEqual(await fresh.json(), {
						reauth_required: false,
					});
					sub.mock.timers.tick(1);
					const stale = await read(statusPath, headers);
					assert.partialDeepStrictEqual(await stale.json(), {
						reauth_required: true,
					});
				},
			);

			await routes.test(
				"auth store failure is unavailable even with a legacy cookie",
				async () => {
					const broken = bind({
						...env,
						PARTNER_AUTH_DATABASE: { connectionString: writerUrl.href },
					});
					const { headers } = await browserSession();
					headers.set(
						"Cookie",
						`${headers.get("Cookie")}; __Host-dealroom_session=legacy`,
					);
					for (const path of paths)
						check(await broken.fetch(request(path, headers)), 503);
				},
			);

			await routes.test(
				"sign-out revokes only the current session",
				async () => {
					const { headers, csrfToken } = await browserSession();
					const separate = await browserSession();
					const proved = proofs(headers, csrfToken);
					for (const name of ["Origin", "Sec-Fetch-Site", "x-carr-csrf"]) {
						const incomplete = new Headers(proved);
						incomplete.delete(name);
						check(await signOut(incomplete), 403);
						check(await read(statusPath, headers), 200);
					}
					const response = await signOut(proved);
					check(response, 303);
					assert.equal(response.headers.get("Location"), "/");
					assert.deepEqual(response.headers.getSetCookie(), [
						"__Host-doctorcre_session=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax",
					]);
					check(await read(statusPath, headers), 401);
					check(await read(whoamiPath, headers), 401);
					check(await read(statusPath, separate.headers), 200);
				},
			);

			await routes.test(
				"sign-out returns 503 if the session cannot be revoked",
				async () => {
					const { headers, csrfToken } = await browserSession();
					await db.query(
						"revoke delete on doctorcre_auth.session from engine_partner_auth",
					);
					try {
						const response = await signOut(proofs(headers, csrfToken));
						check(response, 503);
						assert.deepEqual(response.headers.getSetCookie(), []);
						assert.equal(response.headers.has("Location"), false);
						check(await read(statusPath, headers), 200);
					} finally {
						await db.query(
							"grant delete on doctorcre_auth.session to engine_partner_auth",
						);
					}
				},
			);

			await routes.test(
				"automated verification opens a short read-only partner view",
				async (sub) => {
					const team = "https://example-team.cloudflareaccess.com";
					const audience = "example-jobs-audience";
					const keys = await generateKeyPair("RS256", { extractable: true });
					const jwk = { ...(await exportJWK(keys.publicKey)), kid: "example" };
					sub.mock.method(globalThis, "fetch", async () =>
						Response.json({ keys: [jwk] }),
					);
					const verifier = "example-verifier.access";
					const jobEnv = {
						...env,
						ACCESS_TEAM_DOMAIN: team,
						JOBS_ACCESS_AUD: audience,
						AGENT_VERIFY_ACCESS_CLIENT_ID: verifier,
					};
					const studio = async (
						job?: string,
						principal: string | null = verifier,
						tokenAudience = audience,
					) => ({
						"Cf-Access-Jwt-Assertion": await new SignJWT(
							principal === null ? {} : { common_name: principal },
						)
							.setProtectedHeader({ alg: "RS256", kid: "example" })
							.setIssuer(team)
							.setAudience(tokenAudience)
							.setExpirationTime("5 minutes")
							.sign(keys.privateKey),
						...(job && { "Engine-Job": job }),
					});
					const mint = async (
						body: object,
						headers?: Record<string, string>,
						bindings: object = jobEnv,
					) =>
						worker.fetch(
							new Request(
								"https://engine.example.test/jobs/agent-verify-session",
								{
									method: "POST",
									headers: headers ?? (await studio("agent_verify")),
									body: JSON.stringify(body),
								},
							),
							bindings,
						);
					const minted = async (body: object = {}) => {
						const response = await mint(body);
						check(response, 201);
						const answer = z
							.strictObject({ url: z.url(), expires_at: z.iso.datetime() })
							.parse(await response.json());
						assert.equal(
							answer.expires_at,
							new Date(Date.now() + 60_000).toISOString(),
						);
						const url = new URL(answer.url);
						assert.equal(
							url.origin + url.pathname,
							`${appOrigin}/auth/agent-verify`,
						);
						return url.pathname + url.search;
					};
					const redeem = (path: string, origin = appOrigin) =>
						binding.fetch(new Request(origin + path));
					const openView = async (body: object = {}) => {
						const response = await redeem(await minted(body));
						check(response, 303);
						const cookie = response.headers.getSetCookie();
						assert.equal(cookie.length, 1);
						const headers = new Headers({
							cookie: (cookie[0] ?? "").split(";", 1)[0] ?? "",
						});
						const status = await read(statusPath, headers);
						check(status, 200);
						const { csrf_token } = z
							.object({ csrf_token: z.string() })
							.parse(await status.json());
						return { response, headers, proved: proofs(headers, csrf_token) };
					};

					check(await mint({}, {}), 401);
					check(await mint({}, await studio()), 403);
					const otherJob = await mint({}, await studio("agent"));
					check(otherJob, 403);
					assert.partialDeepStrictEqual(await otherJob.json(), {
						error: "unknown_job",
					});
					for (const principal of ["another-job.access", "", null]) {
						const refused = await mint(
							{},
							await studio("agent_verify", principal),
						);
						check(refused, 403);
						assert.deepEqual(await refused.json(), { error: "forbidden" });
					}
					for (const unset of [undefined, " "]) {
						const refused = await mint({}, undefined, {
							...jobEnv,
							AGENT_VERIFY_ACCESS_CLIENT_ID: unset,
						});
						check(refused, 503);
						assert.deepEqual(await refused.json(), {
							error: "agent_verify_unconfigured",
						});
					}
					for (const return_to of [
						"//evil.example.test",
						"https://evil.example.test/",
						"/\\evil.example.test",
						"deals",
					]) {
						const refused = await mint({ return_to });
						check(refused, 422);
						assert.partialDeepStrictEqual(await refused.json(), {
							field: "return_to",
						});
					}
					for (const partner_slug of ["nobody", other.slug, second.slug])
						check(await mint({ partner_slug }), 422);
					check(await mint({ partner_slug: first.slug }), 201);
					const verifyAudience = "example-verification-audience";
					check(
						await mint(
							{},
							await studio("agent_verify", verifier, verifyAudience),
							{
								...jobEnv,
								AGENT_VERIFY_ACCESS_AUD: verifyAudience,
								JOBS_PRINCIPAL_ALLOWLIST: JSON.stringify({
									[verifier]: { jobs: ["agent_verify"] },
								}),
							},
						),
						201,
					);
					check(await mint({ role: "admin" }), 400);
					assert.equal(
						(await publicRead("/auth/agent-verify?code=x", {})).status,
						404,
					);

					const link = await minted({ return_to: "/deals?view=open#top" });
					const code = new URL(link, appOrigin).searchParams.get("code") ?? "";
					const { rows: stored } = await db.query<{
						id: string;
						value: string;
					}>(
						"select id, value from doctorcre_auth.verification where starts_with(id, 'agent-verify:')",
					);
					assert.ok(
						stored.some(
							({ id }) =>
								id ===
								`agent-verify:${createHash("sha256").update(code).digest("base64url")}`,
						),
					);
					assert.ok(!stored.some(({ value }) => value.includes(code)));
					check(await redeem(link, elsewhere), 404);
					const [first303, raced] = await Promise.all([
						redeem(link),
						redeem(link),
					]);
					const opened = [first303, raced].filter(
						({ status }) => status === 303,
					);
					assert.equal(opened.length, 1);
					const won = opened[0];
					assert.ok(won);
					assert.equal(
						won.headers.get("Location"),
						`${appOrigin}/deals?view=open#top`,
					);
					assert.equal(won.headers.get("Referrer-Policy"), "no-referrer");
					assert.equal(won.headers.get("Cache-Control"), "no-store");
					const [cookie] = won.headers.getSetCookie();
					assert.match(
						cookie ?? "",
						/^__Host-doctorcre_session=[^;]+; Path=\/; Max-Age=1800; Secure; HttpOnly; SameSite=Lax$/,
					);
					for (const refused of [
						first303 === won ? raced : first303,
						await redeem(link),
						await redeem("/auth/agent-verify?code=short"),
						await redeem("/auth/agent-verify"),
					]) {
						check(refused, 401);
						assert.deepEqual(refused.headers.getSetCookie(), []);
					}

					const late = await minted();
					sub.mock.timers.tick(60_000);
					check(await redeem(late), 401);
					const onTime = await minted();
					sub.mock.timers.tick(59_999);
					check(await redeem(onTime), 303);

					const { headers, proved } = await openView();
					assert.partialDeepStrictEqual(
						await (await read(statusPath, headers)).json(),
						{
							actor: { slug: first.slug, display: first.display },
							read_only: true,
						},
					);
					check(await read(whoamiPath, headers), 200);
					check(await read("/api/engine/doc/standing-jobs", headers), 200);
					assert.equal(
						(
							await binding.fetch(
								new Request(appOrigin + whoamiPath, {
									method: "HEAD",
									headers,
								}),
							)
						).status,
						200,
					);
					for (const [method, path] of [
						["POST", "/api/engine/prospects"],
						["PUT", "/api/engine/doc/standing-jobs"],
						["PATCH", "/api/engine/preferences"],
						["DELETE", "/api/engine/doc/standing-jobs/example"],
						["POST", "/api/engine/claude/decision"],
						["POST", "/auth/sessions/revoke-others"],
						["POST", "/api/engine/deals/example/client-portal/preview"],
						["POST", "/api/engine/browser-failures"],
					] as const) {
						const refused = await binding.fetch(
							new Request(appOrigin + path, {
								method,
								headers: proved,
								body: "{}",
							}),
						);
						check(refused, 403);
						assert.deepEqual(await refused.json(), {
							error: "read_only_session",
						});
					}
					assert.equal(
						await withPartnerAuth(config, ({ resolveSession }) =>
							resolveSession({ origin: appOrigin, headers }),
						),
						null,
					);

					const partnerRun = await browserSession();
					const partnerProof = proofs(partnerRun.headers, partnerRun.csrfToken);
					const tokenCalls: string[] = [];
					const recorder = new Proxy(
						{},
						{
							get: (_, name) => () => {
								tokenCalls.push(String(name));
								return Promise.resolve(null);
							},
						},
					);
					const socialBinding = bind({
						...env,
						SOCIAL_TOKENS: recorder,
						SOCIAL_TOKEN_KEY: randomBytes(32).toString("base64url"),
					});
					for (const path of [
						`/api/engine/marketing/accounts/${randomUUID()}/connect`,
						"/api/engine/marketing/sign-in/x/callback?state=example&code=example",
					]) {
						const reached = await read(path, partnerRun.headers);
						assert.notEqual(reached.status, 404, path);
						assert.notEqual(reached.status, 403, path);
						for (const method of ["GET", "HEAD"]) {
							const refused = await socialBinding.fetch(
								new Request(appOrigin + path, { method, headers }),
							);
							check(refused, 403);
							if (method === "GET")
								assert.deepEqual(await refused.json(), {
									error: "read_only_session",
								});
						}
					}
					assert.deepEqual(tokenCalls, []);

					const asked = await binding.fetch(
						new Request(`${appOrigin}/api/engine/doc/turns`, {
							method: "POST",
							headers: partnerProof,
							body: JSON.stringify({
								idempotency_key: randomUUID(),
								question: "Summarize the fictional record.",
							}),
						}),
					);
					check(asked, 202);
					const { conversation_id, turn } = z
						.object({
							conversation_id: z.string(),
							turn: z.object({ id: z.string() }),
						})
						.parse(await asked.json());
					await db.query(
						`begin; set local engine.job = 'old_system';
						update doc_turn set state = 'working', claim_id = gen_random_uuid(),
							claim_until = '-infinity', claim_state = '{"prompt_released":false}'
						where id = '${turn.id}'; commit;`,
					);
					const turnRow = async () =>
						(
							await db.query(
								"select state, claim_id is not null as claimed from doc_turn where id = $1",
								[turn.id],
							)
						).rows;
					const chat = `/api/engine/doc/conversations/${conversation_id}`;
					for (const path of ["/api/engine/doc/conversations", chat])
						check(await read(path, headers), 200);
					assert.deepEqual(await turnRow(), [
						{ state: "working", claimed: true },
					]);
					check(await read(chat, partnerRun.headers), 200);
					assert.deepEqual(await turnRow(), [
						{ state: "queued", claimed: false },
					]);

					const prospect = await binding.fetch(
						new Request(`${appOrigin}/api/engine/prospects`, {
							method: "POST",
							headers: partnerProof,
							body: JSON.stringify({
								idempotency_key: randomUUID(),
								name: "Example Visit Prospect",
								kind: "company",
								how_found: "referral",
							}),
						}),
					);
					check(prospect, 201);
					const { party_id } = z
						.object({ party_id: z.string() })
						.parse(await prospect.json());
					const visits = `/api/engine/records/lead/${party_id}/visits`;
					const reader = `${role}_reader`;
					await db.query(`create role ${reader} login in role engine_reader`);
					sub.after(() => db.query(`drop role ${reader}`));
					const readerUrl = new URL(connectionString);
					readerUrl.username = reader;
					const visitBinding = bind({
						...env,
						DATABASE: { connectionString: readerUrl.href },
					});
					const receipts = async () =>
						(
							await db.query(
								"select count(*)::int as count from record_visit_snapshot where user_id = $1",
								[first.appUserId],
							)
						).rows;
					const before = await receipts();
					const glimpse = await visitBinding.fetch(request(visits, headers));
					check(glimpse, 200);
					const seen = await glimpse.json();
					assert.partialDeepStrictEqual(seen, {
						record_kind: "lead",
						record_id: party_id,
					});
					z.object({ snapshot_receipt: z.string().min(43) }).parse(seen);
					assert.deepEqual(await receipts(), before);
					check(
						await visitBinding.fetch(request(visits, partnerRun.headers)),
						200,
					);
					assert.notDeepEqual(await receipts(), before);
					const reauth = await bind({
						...env,
						PARTNER_GOOGLE_CLIENT_ID: "fixture-client",
						PARTNER_GOOGLE_CLIENT_SECRET: randomBytes(32).toString("hex"),
					}).fetch(request("/auth/reauth?return_to=/deals", headers));
					assert.equal(reauth.status, 302);
					assert.equal(
						reauth.headers.get("Location"),
						`${appOrigin}/auth/login?return_to=%2Fdeals`,
					);

					const owner = await browserSession();
					const sessionList = z.object({
						sessions: z.array(z.object({ id: z.string(), label: z.string() })),
					});
					const beforeExtra = sessionList.parse(
						await (await read(sessionsPath, owner.headers)).json(),
					).sessions;
					assert.equal(
						beforeExtra.some(
							({ label }) => label === "Automated verification (read-only)",
						),
						false,
					);
					await openView();
					const afterExtra = sessionList.parse(
						await (await read(sessionsPath, owner.headers)).json(),
					).sessions;
					assert.equal(afterExtra.length, beforeExtra.length);
					const fromReadOnly = sessionList.parse(
						await (await read(sessionsPath, headers)).json(),
					).sessions;
					assert.equal(fromReadOnly.length, beforeExtra.length);
					assert.equal(
						fromReadOnly.some(
							({ label }) => label === "Automated verification (read-only)",
						),
						false,
					);
					check(
						await binding.fetch(
							new Request(`${appOrigin}${sessionsPath}/revoke-others`, {
								method: "POST",
								headers: proofs(owner.headers, owner.csrfToken),
							}),
						),
						204,
					);
					check(await read(statusPath, headers), 401);
					check(await read(statusPath, owner.headers), 200);

					const signedOut = await openView();
					check(await signOut(signedOut.proved), 303);
					check(await read(statusPath, signedOut.headers), 401);
					const expiring = await openView();
					sub.mock.timers.tick(30 * 60 * 1000);
					check(await read(statusPath, expiring.headers), 401);
				},
			);

			await routes.test(
				"public dispatch refuses both partner cookie formats",
				async () => {
					const { headers } = await browserSession(second);
					assert.equal((await publicRead(statusPath, headers)).status, 404);
					check(await publicRead(whoamiPath, headers), 401);
					headers.set("Cookie", "__Host-dealroom_session=legacy");
					const legacy = await publicRead(whoamiPath, headers);
					check(legacy, 401);
					assert.equal((await read("/jobs/deals", headers)).status, 404);
				},
			);
		});

		await t.test("auth login stays within the auth store", async () => {
			const audit = await readSchema("partner-auth-permissions.sql");
			await db.query("begin");
			try {
				await db.query(`set local role ${role}`);
				assert.deepEqual((await db.query(audit)).rows, []);
				await db.query("reset role");

				await db.query(`grant select (slug) on public.actor to ${role}`);
				await db.query(
					`grant update ("accountId"), insert (password) on doctorcre_auth.account to ${role};
					grant truncate on doctorcre_auth.session to ${role};
					grant update (value) on doctorcre_auth.verification to ${role} with grant option`,
				);
				await db.query(
					"revoke delete on doctorcre_auth.session from engine_partner_auth",
				);
				await db.query(`set local role ${role}`);
				const { rows } = await db.query<{ finding: string }>(audit);
				assert.deepEqual(rows.map(({ finding }) => finding).sort(), [
					"missing DELETE on doctorcre_auth.session",
					"public.actor",
					"unexpected INSERT on doctorcre_auth.account.password",
					"unexpected TRUNCATE on doctorcre_auth.session",
					"unexpected UPDATE WITH GRANT OPTION on doctorcre_auth.verification.value",
					'unexpected UPDATE on doctorcre_auth.account."accountId"',
				]);
			} finally {
				await db.query("rollback");
			}
		});

		await t.test(
			"reads the session cookie as Better Auth does, in at most one query",
			async (sub) => {
				const queries: string[] = [];
				const original = pg.Client.prototype.query;
				sub.mock.method(
					pg.Client.prototype,
					"query",
					function (this: pg.Client, ...args: unknown[]) {
						const [sql] = args;
						const text =
							typeof sql === "string"
								? sql
								: z.object({ text: z.string() }).parse(sql).text;
						// The shared test pool resets each connection it takes back.
						if (text !== "DISCARD ALL") queries.push(text);
						return Reflect.apply(original, this, args);
					},
				);
				const counted = (
					headers: Headers,
					{ origin = appOrigin, allowReadOnly = false } = {},
				) =>
					withPartnerSession(config, async ({ resolveSession }) => {
						queries.length = 0;
						const resolved = await resolveSession({
							origin,
							headers,
							...(allowReadOnly && { allowReadOnly }),
						});
						return { resolved, queries: [...queries] };
					});
				const insertSession = async (
					userId: string,
					token: string,
					readOnly = false,
				) => {
					const id = randomUUID();
					await db.query(
						`insert into doctorcre_auth.session (id, "userId", token, origin, "csrfToken",
							"googleAuthenticatedAt", "createdAt", "updatedAt", last_seen_at, "expiresAt", read_only)
						 values ($1, $2, $3, $4, $5, $6, $6, $6, $6, $7, $8)`,
						[
							id,
							userId,
							token,
							appOrigin,
							randomUUID(),
							issuedAt,
							readOnly ? new Date(issuedAt.getTime() + 30 * 60_000) : expiresAt,
							readOnly,
						],
					);
					return id;
				};
				const sign = (token: string, key = secret) =>
					createHmac("sha256", key).update(token).digest("base64");
				let token = "fixture-token-0";
				// A signature with both "+" and "/" covers every character URL encoding changes.
				for (let n = 1; !/\+.*\/|\/.*\+/.test(sign(token)); n++)
					token = `fixture-token-${n}`;
				const id = await insertSession(first.id, token);
				const signature = sign(token);
				const signed = `${token}.${signature}`;
				const flipped = `${signature[0] === "A" ? "B" : "A"}${signature.slice(1)}`;
				const name = "__Host-doctorcre_session";
				const cookies: ReadonlyArray<readonly [string | null, boolean]> = [
					[null, false],
					["theme=dark", false],
					[`${name}=${encodeURIComponent(signed)}`, true],
					[`${name}=${signed}`, true],
					[`${name}=${signed.replaceAll("=", "%3D")}`, true],
					[`${name}="${encodeURIComponent(signed)}"`, true],
					[` theme=dark ;  ${name} = ${encodeURIComponent(signed)} `, true],
					[`${name}=${encodeURIComponent(signed)}; ${name}=${token}`, true],
					[`${name}=${token}; ${name}=${encodeURIComponent(signed)}`, false],
					[`${name}=`, false],
					[`${name}=${token}`, false],
					[`${name}=${token}.`, false],
					[`${name}=.${signature}`, false],
					[`${name}=${encodeURIComponent(`${token}.${flipped}`)}`, false],
					[`${name}=${encodeURIComponent(signed.slice(0, -2))}`, false],
					[`${name}=${encodeURIComponent(signed.slice(0, -1))}`, false],
					[`${name}=${token}.${"!".repeat(43)}=`, false],
					[
						`${name}=${encodeURIComponent(`${token}.${sign(token, randomBytes(32).toString("hex"))}`)}`,
						false,
					],
					[`${name}=${encodeURIComponent(`${token}x.${signature}`)}`, false],
					[`${name}=${encodeURIComponent(signed)}%E0%A4%A`, false],
					[`x${name}=${encodeURIComponent(signed)}`, false],
				];
				for (const [cookie, expected] of cookies) {
					const headers = new Headers(cookie === null ? {} : { cookie });
					const { resolved, queries: ran } = await counted(headers);
					assert.equal(resolved?.id, expected ? id : undefined, String(cookie));
					assert.equal(ran.length, expected ? 1 : 0, String(cookie));
					const betterAuth = await withPartnerAuth(config, ({ auth }) =>
						auth.api.getSession({ headers }),
					);
					assert.equal(betterAuth?.session.id, resolved?.id, String(cookie));
				}
				const [query] = (await counted(sessionHeaders(token))).queries;
				assert.doesNotMatch(query ?? "", /pg_catalog|pg_attribute/);
				const betterAuthImports: string[] = [];
				const hooks = registerHooks({
					resolve(specifier, context, nextResolve) {
						if (!/^better-auth(?:\/|$)/.test(specifier))
							return nextResolve(specifier, context);
						betterAuthImports.push(specifier);
						throw new Error(`Session lookup imported ${specifier}`);
					},
				});
				try {
					// A fresh module instance has not cached Better Auth from earlier tests.
					const cold: typeof import("./partner-auth.ts") = await import(
						`./partner-auth.ts?cold=${randomUUID()}`
					);
					const coldLookup = await cold.withPartnerSession(
						config,
						async ({ resolveSession }) => {
							queries.length = 0;
							const resolved = await resolveSession({
								origin: appOrigin,
								headers: sessionHeaders(token),
							});
							return { resolved, queries: [...queries] };
						},
					);
					assert.equal(coldLookup.resolved?.id, id);
					assert.equal(coldLookup.queries.length, 1);
				} finally {
					hooks.deregister();
				}
				assert.deepEqual(betterAuthImports, []);
				const dotted = "fixture.dotted.token";
				const dottedId = await insertSession(first.id, dotted);
				assert.equal(
					(await counted(sessionHeaders(dotted))).resolved?.id,
					dottedId,
				);
				const offline = new URL(config.connectionString);
				offline.port = "1";
				await assert.rejects(
					withPartnerSession(
						{ ...config, connectionString: offline.href },
						({ resolveSession }) =>
							resolveSession({
								origin: appOrigin,
								headers: sessionHeaders(token),
							}),
					),
					{ message: "Partner session store unavailable" },
				);

				const refused = async (headers: Headers, origin = appOrigin) => {
					const { resolved, queries: ran } = await counted(headers, { origin });
					assert.equal(resolved, null);
					return ran.length;
				};
				const headers = sessionHeaders(token);
				assert.equal(await refused(headers, "https://other.example.test"), 0);
				const elsewhere = await issue(first.id, "https://other.example.test");
				assert.equal(await refused(sessionHeaders(elsewhere.token)), 1);
				const unprovisioned = randomUUID();
				await insertSession(other.id, unprovisioned);
				assert.equal(await refused(sessionHeaders(unprovisioned)), 1);
				const watcher = randomUUID();
				const watcherId = await insertSession(first.id, watcher, true);
				assert.equal(await refused(sessionHeaders(watcher)), 1);
				assert.deepEqual(
					(await counted(sessionHeaders(watcher), { allowReadOnly: true }))
						.resolved,
					{
						id: watcherId,
						appUserId: first.appUserId,
						actor: { slug: first.slug, display: first.display },
						csrfToken: (
							await db.query<{ csrfToken: string }>(
								'select "csrfToken" from doctorcre_auth.session where id = $1',
								[watcherId],
							)
						).rows[0]?.csrfToken,
						googleAuthenticatedAt: issuedAt,
						expiresAt: new Date(issuedAt.getTime() + 30 * 60_000),
						lastSeenAt: issuedAt,
						readOnly: true,
					},
				);
				sub.mock.timers.setTime(issuedAt.getTime() + IDLE_MS);
				assert.equal(await refused(headers), 1);
				await lastUse(id, new Date(expiresAt.getTime() - 1));
				sub.mock.timers.setTime(expiresAt.getTime() - 1);
				assert.equal((await counted(headers)).resolved?.id, id);
				sub.mock.timers.setTime(expiresAt.getTime());
				assert.equal(await refused(headers), 1);
			},
		);
		await t.test("existing legacy receipt trigger still runs", async () => {
			await db.query(`
				with actor as (
					insert into public.actor (slug, kind, display_name) values ('fixture', 'human', 'Example Actor')
					returning id
				)
				insert into public.tool_call (idempotency_key, verb, actor_id, request_hash, response, created_at)
				select 'fixture-receipt', 'fixture', id, 'old', '{}', now() - interval '31 days' from actor;
				grant insert on public.tool_call to engine_reader;
				grant select on public.actor to engine_reader;
			`);
			await db.query("set role engine_reader");
			try {
				const receipt = await db.query(`
						insert into public.tool_call (idempotency_key, verb, actor_id, request_hash, response)
						select 'fixture-receipt', 'fixture', id, 'new', '{}' from public.actor where slug = 'fixture'
					`);
				assert.equal(receipt.rowCount, 1);
				await assert.rejects(db.query("select * from doctorcre_auth.session"), {
					code: "42501",
				});
			} finally {
				await db.query("reset role");
			}
		});
	} finally {
		await db.query(`drop role if exists ${role}`);
		await cleanup();
	}
});
