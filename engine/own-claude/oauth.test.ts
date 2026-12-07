import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { z } from "zod";
import { withPartnerAuth } from "../partner-auth.ts";
import { copyTest, readSchema } from "../test-copy.ts";

const issuer = "https://app.example.test";
const engine = "https://engine.example.test";
const resource = `${engine}/mcp`;
const metadata = "/.well-known/oauth-protected-resource/mcp";
const discovery = "/.well-known/oauth-authorization-server";
const authorize = "/auth/oauth2/authorize";
const exchange = "/auth/oauth2/token";
const revoke = "/auth/oauth2/revoke";
const connections = "/auth/claude-connections";
const web = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const native = "https://claude.ai/oauth/claude-code-client-metadata";
const callback = "https://claude.ai/api/mcp/auth_callback";
const secret = randomBytes(32).toString("hex");
const verifier = "x".repeat(43);
const challenge = createHash("sha256").update(verifier).digest("base64url");
const day = 86_400_000;

function form(params: Record<string, string>) {
	return { method: "POST", body: new URLSearchParams(params) };
}

function location(response: Response, status = 303) {
	assert.equal(response.status, status);
	const value = response.headers.get("Location");
	assert.ok(value);
	return new URL(value, issuer);
}

test("Own Claude through the Worker doors", async (t) => {
	const hook = registerHooks({
		resolve(specifier, context, nextResolve) {
			if (specifier !== "cloudflare:workers")
				return nextResolve(specifier, context);
			return {
				url: "data:text/javascript,export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env } }",
				shortCircuit: true,
			};
		},
	});
	t.after(() => hook.deregister());
	const { PartnerApp, default: worker } = await import("../worker-entry.ts");
	const { db, setup, cleanup, connectionString } = copyTest();
	await setup();
	t.after(cleanup);
	const {
		rows: [clock],
	} = await db.query<{ at: Date }>("select statement_timestamp() as at");
	assert.ok(clock);
	const start = clock.at.getTime();
	const role = `claude_${randomUUID().replaceAll("-", "")}`;
	await db.query(await readSchema("partner-auth.sql"));
	await db.query(`create role ${role} login in role engine_partner_auth`);
	t.after(async () => {
		const { asAdmin } = await import("../../scripts/test-database.ts");
		await asAdmin(`drop role ${role}`);
	});
	const url = new URL(connectionString);
	url.username = role;
	const env = {
		PARTNER_APP_ORIGIN: issuer,
		PARTNER_AUTH_DATABASE: { connectionString: url.href },
		PARTNER_AUTH_SECRET: secret,
		OWN_CLAUDE_RESOURCE: resource,
		OWN_CLAUDE_WEB_CLIENT_ID: "fixture-web-client",
		OWN_CLAUDE_WEB_CLIENT_SECRET: secret,
		OWN_CLAUDE_CODE_CLIENT_ID: "fixture-native-client",
		ACCESS_TEAM_DOMAIN: "https://access.example.test",
		JOBS_ACCESS_AUD: "fixture-jobs",
		ENGINE_ENVIRONMENT: "staging" as const,
	};
	const binding: unknown = Reflect.construct(PartnerApp, [undefined, env]);
	assert.ok(binding instanceof PartnerApp);
	const app = (path: string, init?: RequestInit) =>
		binding.fetch(new Request(new URL(path, issuer), init));
	const publicFetch = (path: string, init?: RequestInit) =>
		worker.fetch(new Request(new URL(path, engine), init), env);
	const partnerId = randomUUID();
	await db.query("begin");
	await db.query("select set_config('engine.user_id', $1, true)", [partnerId]);
	await db.query(
		"insert into next.party(id, kind, name) values ($1, 'person', 'Example Partner')",
		[partnerId],
	);
	await db.query(
		"insert into next.app_user(id, slug, is_account_partner) values ($1, 'joe', true)",
		[partnerId],
	);
	await db.query(
		`insert into doctorcre_auth."user" (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
		 values ('fixture-user', $1, 'Example Auth User', 'example@example.test', true, $2, $2);
		`.trim(),
		[partnerId, new Date(start)],
	);
	await db.query(
		`insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
		 values ('fixture-account', 'fixture-user', 'google', 'fixture-subject', $1, $1)`,
		[new Date(start)],
	);
	await db.query("commit");

	const issueSession = async () => {
		const session = await withPartnerAuth(
			{ appOrigin: issuer, secret, connectionString: url.href },
			async ({ auth }) =>
				(await auth.$context).internalAdapter.createSession("fixture-user"),
		);
		const signature = createHmac("sha256", secret)
			.update(session.token)
			.digest("base64");
		return {
			cookie: `__Host-doctorcre_session=${encodeURIComponent(`${session.token}.${signature}`)}`,
			csrf: z.object({ csrfToken: z.string() }).parse(session).csrfToken,
		};
	};
	type Session = Awaited<ReturnType<typeof issueSession>>;
	const authPath = (overrides?: Record<string, string>) =>
		`${authorize}?${new URLSearchParams({
			response_type: "code",
			client_id: web,
			redirect_uri: callback,
			resource,
			scope: "mcp:read mcp:propose offline_access",
			state: "fixture-state",
			code_challenge: challenge,
			code_challenge_method: "S256",
			...overrides,
		})}`;
	const entry = async (
		session?: Session,
		overrides?: Record<string, string>,
	) => {
		const response = await app(authPath(overrides), {
			headers: session ? { cookie: session.cookie } : {},
		});
		const target = location(response);
		const [browserCookie] = response.headers.getSetCookie();
		assert.ok(browserCookie);
		assert.match(browserCookie, /^__Host-doctorcre_claude=[\w-]{43};/);
		assert.match(
			browserCookie,
			/; Max-Age=600; Secure; HttpOnly; SameSite=Lax/,
		);
		assert.doesNotMatch(browserCookie, /Domain=/i);
		return { target, browser: browserCookie.split(";")[0] ?? "" };
	};
	const consent = (
		path: string,
		browser: string,
		session?: Session,
		accept?: boolean,
		overrides?: HeadersInit,
	) => {
		const headers = new Headers({
			cookie: [browser, session?.cookie].filter(Boolean).join("; "),
			...(accept !== undefined && {
				origin: issuer,
				"sec-fetch-site": "same-origin",
				"x-carr-csrf": session?.csrf ?? "",
				"content-type": "application/json",
			}),
		});
		for (const [name, value] of new Headers(overrides))
			headers.set(name, value);
		return app(path, {
			headers,
			...(accept !== undefined && {
				method: "POST",
				body: JSON.stringify({ accept }),
			}),
		});
	};
	const approve = async (session: Session, scope?: string) => {
		const { target, browser } = await entry(
			session,
			scope === undefined ? undefined : { scope },
		);
		const result = location(
			await consent(target.pathname, browser, session, true),
		);
		assert.equal(result.origin + result.pathname, callback);
		assert.equal(result.searchParams.get("state"), "fixture-state");
		assert.equal(result.searchParams.get("iss"), issuer);
		const code = result.searchParams.get("code");
		assert.ok(code);
		return code;
	};
	const swap = (code: string, overrides?: Record<string, string>) =>
		app(
			exchange,
			form({
				grant_type: "authorization_code",
				code,
				client_id: web,
				code_verifier: verifier,
				redirect_uri: callback,
				resource,
				...overrides,
			}),
		);
	const rotate = (token: string, overrides?: Record<string, string>) =>
		app(
			exchange,
			form({
				grant_type: "refresh_token",
				refresh_token: token,
				client_id: web,
				resource,
				...overrides,
			}),
		);
	const tokens = async (response: Response) => {
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.equal(response.headers.get("pragma"), "no-cache");
		return z
			.object({
				access_token: z.string().regex(/^[\w-]{43}$/),
				token_type: z.literal("Bearer"),
				refresh_token: z
					.string()
					.regex(/^[\w-]{43}$/)
					.optional(),
				expires_in: z.number().int(),
				scope: z.string(),
			})
			.parse(await response.json());
	};
	const connect = async (session: Session, scope?: string) =>
		tokens(await swap(await approve(session, scope)));
	const mcp = (token: string, method = "initialize", id = 1, href = resource) =>
		publicFetch(href, {
			method: "POST",
			headers: {
				authorization: `Bearer ${token}`,
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id,
				method,
				...(method === "initialize" && {
					params: {
						protocolVersion: "2025-11-25",
						capabilities: {},
						clientInfo: { name: "fixture", version: "1" },
					},
				}),
			}),
		});
	const proof = (session: Session) => ({
		cookie: session.cookie,
		origin: issuer,
		"sec-fetch-site": "same-origin",
		"x-carr-csrf": session.csrf,
	});
	t.beforeEach((sub) => sub.mock.timers.enable({ apis: ["Date"], now: start }));

	await t.test(
		"advertises the exact resource and issuer at separate doors",
		async () => {
			const resourceResponse = await publicFetch(metadata);
			assert.equal(resourceResponse.status, 200);
			assert.deepEqual(await resourceResponse.json(), {
				resource,
				authorization_servers: [issuer],
				scopes_supported: ["mcp:read", "mcp:propose", "offline_access"],
			});
			const issuerResponse = await app(discovery);
			assert.equal(issuerResponse.status, 200);
			assert.partialDeepStrictEqual(await issuerResponse.json(), {
				issuer,
				authorization_endpoint: issuer + authorize,
				token_endpoint: issuer + exchange,
				revocation_endpoint: issuer + revoke,
				code_challenge_methods_supported: ["S256"],
				client_id_metadata_document_supported: true,
			});
			const response = await publicFetch("/mcp");
			assert.equal(response.status, 401);
			assert.equal(
				response.headers.get("www-authenticate"),
				`Bearer resource_metadata="${engine}${metadata}"`,
			);
			for (const path of [discovery, authorize, exchange, revoke, connections])
				assert.equal((await publicFetch(path)).status, 404);
			assert.equal(
				(await app(`https://elsewhere.example.test${discovery}`)).status,
				404,
			);
			assert.equal(
				(await app("/auth/oauth2/register", { method: "POST" })).status,
				404,
			);
			assert.equal((await app(exchange)).status, 405);
			assert.equal((await app(authPath(), { method: "HEAD" })).status, 405);
			assert.equal(
				(await app(exchange, { method: "POST", body: "{}" })).status,
				400,
			);
			assert.equal(
				(
					await app(exchange, {
						method: "POST",
						body: new URLSearchParams(
							"grant_type=refresh_token&grant_type=authorization_code",
						),
					})
				).status,
				400,
			);
		},
	);

	await t.test(
		"vets clients and callbacks before making a continuation",
		async () => {
			for (const fields of [
				{ redirect_uri: "https://elsewhere.example.test/callback" },
				{ client_id: "https://elsewhere.example.test/metadata" },
				{ resource: "https://staging.example.test/mcp" },
				{ code_challenge_method: "plain" },
				{ scope: "mcp:read mcp:read" },
				{ scope: "api:write" },
				{ client_id: native, redirect_uri: "http://localhost:8765/other" },
				{
					client_id: native,
					redirect_uri: "http://localhost.evil.example.test:8765/callback",
				},
				{ client_id: native, redirect_uri: "http://LOCALHOST:8765/callback" },
			]) {
				const response = await app(authPath(fields));
				assert.equal(response.status, 400);
				assert.equal(response.headers.get("location"), null);
				assert.equal(response.headers.get("set-cookie"), null);
			}
			assert.equal((await app(`${authPath()}&state=duplicate`)).status, 400);
			const registeredNative = await entry(undefined, {
				client_id: "fixture-native-client",
				redirect_uri: "http://localhost:8765/callback",
			});
			assert.equal(registeredNative.target.pathname, "/auth/login");
			const wrongNativeHost = await app(
				authPath({
					client_id: "fixture-native-client",
					redirect_uri: "http://127.0.0.1:8765/callback",
				}),
			);
			assert.equal(wrongNativeHost.status, 400);
			for (const host of ["localhost", "127.0.0.1"]) {
				const { target } = await entry(undefined, {
					client_id: native,
					redirect_uri: `http://${host}:37486/callback`,
				});
				assert.equal(target.pathname, "/auth/login");
			}
		},
	);

	await t.test(
		"resumes after sign-in and consumes a decline once",
		async () => {
			const { target, browser } = await entry();
			assert.equal(target.pathname, "/auth/login");
			const resume = target.searchParams.get("return_to");
			assert.match(resume ?? "", /^\/claude\/resume\/[\w-]{43}$/);
			assert.ok(resume);
			assert.equal((await consent(resume, browser)).status, 401);
			const session = await issueSession();
			const resumed = location(await consent(resume, browser, session));
			const response = await consent(resumed.pathname, browser, session);
			assert.deepEqual(await response.json(), {
				partner: "Example Partner",
				client: "Claude",
				scopes: ["mcp:read", "mcp:propose", "offline_access"],
				csrf_token: session.csrf,
			});
			for (const header of ["origin", "sec-fetch-site", "x-carr-csrf"]) {
				assert.equal(
					(
						await consent(resumed.pathname, browser, session, true, {
							[header]: "",
						})
					).status,
					403,
				);
			}
			const declined = location(
				await consent(resumed.pathname, browser, session, false),
			);
			assert.equal(declined.searchParams.get("error"), "access_denied");
			assert.equal(declined.searchParams.get("iss"), issuer);
			assert.equal(declined.searchParams.get("state"), "fixture-state");
			assert.equal(declined.searchParams.get("code"), null);
			assert.equal(
				(await consent(resumed.pathname, browser, session, true)).status,
				400,
			);
		},
	);

	await t.test(
		"refuses different browsers and sessions, and ends consent on logout",
		async () => {
			const session = await issueSession();
			const other = await issueSession();
			const { target, browser } = await entry(session);
			for (const response of [
				await consent(
					target.pathname,
					`__Host-doctorcre_claude=${"q".repeat(43)}`,
					session,
					true,
				),
				await consent(target.pathname, browser, other, true),
			]) {
				assert.equal(response.status, 400);
				assert.equal(response.headers.get("location"), null);
			}
			assert.equal(
				(
					await app("/auth/signout", {
						method: "POST",
						headers: proof(session),
					})
				).status,
				303,
			);
			assert.equal(
				(await consent(target.pathname, browser, session, true)).status,
				401,
			);
		},
	);

	await t.test(
		"enforces continuation and code deadlines independently",
		async (sub) => {
			const session = await issueSession();
			const expired = await entry(session);
			const valid = await entry(session);
			sub.mock.timers.setTime(start + 599_999);
			const response = await consent(
				valid.target.pathname,
				valid.browser,
				session,
				true,
				{ accept: "application/json" },
			);
			assert.equal(response.status, 200);
			const callback = z
				.object({ redirect_to: z.url() })
				.parse(await response.json());
			const issued = new URL(callback.redirect_to);
			const code = issued.searchParams.get("code");
			assert.ok(code);
			sub.mock.timers.setTime(start + 600_000);
			assert.equal(
				(await consent(expired.target.pathname, expired.browser, session, true))
					.status,
				400,
			);
			const next = await approve(session);
			sub.mock.timers.setTime(start + 659_998);
			assert.equal((await swap(code)).status, 200);
			sub.mock.timers.setTime(start + 660_000);
			assert.equal((await swap(next)).status, 400);
		},
	);

	await t.test(
		"binds the code to client, verifier, resource and exact callback, with one concurrent winner",
		async () => {
			const session = await issueSession();
			const { target, browser } = await entry(session);
			const approved = await Promise.all([
				consent(target.pathname, browser, session, true),
				consent(target.pathname, browser, session, true),
			]);
			assert.deepEqual(
				approved.map((response) => response.status).sort(),
				[303, 400],
			);
			const code = location(
				approved.find((response) => response.status === 303) ??
					Response.error(),
			).searchParams.get("code");
			assert.ok(code);
			for (const fields of [
				{ client_id: native },
				{ code_verifier: "y".repeat(43) },
				{ redirect_uri: `${callback}?other=1` },
				{ resource: "https://staging.example.test/mcp" },
			])
				assert.equal((await swap(code, fields)).status, 400);
			const responses = await Promise.all([swap(code), swap(code)]);
			assert.deepEqual(
				responses.map((response) => response.status).sort(),
				[200, 400],
			);
		},
	);

	await t.test(
		"accepts the configured Claude web client only with its token endpoint proof",
		async () => {
			const session = await issueSession();
			const { target, browser } = await entry(session, {
				client_id: "fixture-web-client",
			});
			const code = location(
				await consent(target.pathname, browser, session, true),
			).searchParams.get("code");
			assert.ok(code);
			assert.equal(
				(await swap(code, { client_id: "fixture-web-client" })).status,
				401,
			);
			assert.equal(
				(
					await swap(code, {
						client_id: "fixture-web-client",
						client_secret: secret,
					})
				).status,
				200,
			);
		},
	);

	await t.test(
		"requires a live audience-bound, scoped bearer on every Streamable HTTP request",
		async (sub) => {
			const session = await issueSession();
			const access = await connect(session, "mcp:read");
			assert.equal(access.expires_in, 300);
			assert.equal(access.refresh_token, undefined);
			assert.equal((await mcp(access.access_token)).status, 200);
			assert.equal(
				(
					await mcp(
						access.access_token,
						"tools/list",
						2,
						"https://other.example.test/mcp",
					)
				).status,
				404,
			);
			const insufficient = await connect(session, "offline_access");
			const denied = await mcp(insufficient.access_token);
			assert.equal(denied.status, 403);
			assert.match(
				denied.headers.get("www-authenticate") ?? "",
				/error="insufficient_scope", scope="mcp:read"/,
			);
			const bearer = { authorization: `Bearer ${access.access_token}` };
			assert.equal(
				(await app("/api/engine/whoami", { headers: bearer })).status,
				401,
			);
			assert.equal(
				(await publicFetch("/api/engine/whoami", { headers: bearer })).status,
				401,
			);
			assert.equal(
				(
					await publicFetch("/jobs/sign-in-rehearsal/prepare", {
						method: "POST",
						headers: {
							...bearer,
							"Cf-Access-Jwt-Assertion": access.access_token,
						},
					})
				).status,
				401,
			);
			const otherResource = "https://other.example.test/mcp";
			for (const override of [
				{ PARTNER_APP_ORIGIN: "https://other-app.example.test" },
				{ OWN_CLAUDE_RESOURCE: otherResource },
			]) {
				const response = await worker.fetch(
					new Request(override.OWN_CLAUDE_RESOURCE ?? resource, {
						headers: bearer,
					}),
					{ ...env, ...override },
				);
				assert.equal(response.status, 401);
			}
			sub.mock.timers.setTime(start + 299_999);
			assert.equal(
				(await mcp(access.access_token, "tools/list", 2)).status,
				200,
			);
			sub.mock.timers.setTime(start + 300_000);
			assert.equal(
				(await mcp(access.access_token, "tools/list", 3)).status,
				401,
			);
		},
	);

	await t.test(
		"concurrent refresh reuse invalidates even an initialized connection and leaves a second grant live",
		async () => {
			const session = await issueSession();
			const first = await connect(session);
			const second = await connect(session);
			assert.ok(first.refresh_token);
			assert.equal((await mcp(first.access_token)).status, 200);
			assert.equal((await mcp(second.access_token)).status, 200);
			assert.equal(
				(await rotate(first.refresh_token, { client_id: native })).status,
				400,
			);
			assert.equal(
				(
					await rotate(first.refresh_token, {
						resource: "https://staging.example.test/mcp",
					})
				).status,
				400,
			);
			const responses = await Promise.all([
				rotate(first.refresh_token),
				rotate(first.refresh_token),
			]);
			assert.deepEqual(
				responses.map((response) => response.status).sort(),
				[200, 400],
			);
			const winner = await tokens(
				responses.find((response) => response.status === 200) ??
					Response.error(),
			);
			assert.notEqual(winner.refresh_token, first.refresh_token);
			assert.equal(
				(await mcp(first.access_token, "tools/list", 2)).status,
				401,
			);
			assert.equal(
				(await mcp(winner.access_token, "tools/list", 3)).status,
				401,
			);
			assert.equal(
				(await mcp(second.access_token, "tools/list", 4)).status,
				200,
			);
		},
	);

	await t.test(
		"refresh reuse revokes a grant issued ahead of the revoking worker's clock",
		async (sub) => {
			const {
				rows: [clock],
			} = await db.query<{ at: Date }>(
				"select statement_timestamp() + interval '5 minutes' as at",
			);
			assert.ok(clock);
			const ahead = clock.at.getTime();
			sub.mock.timers.setTime(ahead);
			const grant = await connect(await issueSession());
			assert.ok(grant.refresh_token);
			const rotated = await tokens(await rotate(grant.refresh_token));
			sub.mock.timers.setTime(start);
			assert.equal((await rotate(grant.refresh_token)).status, 400);
			const { rows } = await db.query(
				`select g.revoked_at = g.created_at as clamped
			from doctorcre_auth.claude_grant g join doctorcre_auth.claude_token t on t.grant_id = g.id
			where t.digest = $1`,
				[createHash("sha256").update(grant.refresh_token).digest("base64url")],
			);
			assert.deepEqual(rows, [{ clamped: true }]);
			sub.mock.timers.setTime(ahead);
			assert.equal((await mcp(rotated.access_token)).status, 401);
		},
	);

	await t.test(
		"refresh reuse stamps revocation with the database clock when the worker is behind",
		async (sub) => {
			const creationTime = start - 5 * 60_000;
			sub.mock.timers.setTime(creationTime);
			const grant = await connect(await issueSession());
			assert.ok(grant.refresh_token);
			await tokens(await rotate(grant.refresh_token));
			const reuseTime = new Date(creationTime + 1_000);
			sub.mock.timers.setTime(reuseTime.getTime());

			const {
				rows: [beforeDbNow],
			} = await db.query<{ at: string }>("select now()::text as at");
			const reuse = await rotate(grant.refresh_token);
			const {
				rows: [afterDbNow],
			} = await db.query<{ at: string }>("select now()::text as at");
			assert.equal(reuse.status, 400);
			assert.ok(beforeDbNow && afterDbNow);

			const { rows } = await db.query(
				`select g.revoked_at between $2::timestamptz and $3::timestamptz as within_db_window,
				        g.revoked_at > g.created_at as after_creation,
				        g.revoked_at > $4::timestamptz as after_worker_time
				 from doctorcre_auth.claude_grant g join doctorcre_auth.claude_token t on t.grant_id = g.id
				 where t.digest = $1`,
				[
					createHash("sha256").update(grant.refresh_token).digest("base64url"),
					beforeDbNow.at,
					afterDbNow.at,
					reuseTime,
				],
			);
			assert.deepEqual(rows, [
				{
					within_db_window: true,
					after_creation: true,
					after_worker_time: true,
				},
			]);
		},
	);

	await t.test(
		"clamps late rotation to the absolute 30-day deadline",
		async (sub) => {
			const session = await issueSession();
			const grant = await connect(session);
			assert.ok(grant.refresh_token);
			sub.mock.timers.setTime(start + 30 * day - 1_000);
			const late = await tokens(await rotate(grant.refresh_token));
			assert.equal(late.expires_in, 1);
			assert.ok(late.refresh_token);
			sub.mock.timers.setTime(start + 30 * day - 1);
			assert.equal((await mcp(late.access_token)).status, 200);
			sub.mock.timers.setTime(start + 30 * day);
			assert.equal((await mcp(late.access_token)).status, 401);
			assert.equal((await rotate(late.refresh_token)).status, 400);
		},
	);

	await t.test(
		"uses app proofs for one connection, and app sign-out preserves a second grant",
		async () => {
			const session = await issueSession();
			const initial = await app(connections, {
				headers: { cookie: session.cookie },
			});
			assert.equal(initial.status, 200);
			const connectionList = z.object({
				connections: z.array(z.object({ id: z.uuid(), client: z.string() })),
			});
			const existing = connectionList.parse(await initial.json()).connections;
			const first = await connect(session, "mcp:read");
			const second = await connect(session, "mcp:read");
			const response = await app(connections, {
				headers: { cookie: session.cookie },
			});
			assert.equal(response.status, 200);
			const list = connectionList.parse(await response.json()).connections;
			const [firstRow, secondRow] = list.filter(
				({ id }) => !existing.some((row) => row.id === id),
			);
			assert.ok(firstRow && secondRow);
			const revokePath = `${connections}/${firstRow.id}/revoke`;
			assert.equal(
				(
					await app(revokePath, {
						method: "POST",
						headers: { cookie: session.cookie },
					})
				).status,
				403,
			);
			assert.equal(
				(await app(revokePath, { method: "POST", headers: proof(session) }))
					.status,
				204,
			);
			const statuses = [
				(await mcp(first.access_token)).status,
				(await mcp(second.access_token)).status,
			];
			assert.deepEqual(statuses.toSorted(), [200, 401]);
			assert.equal(
				(
					await app("/auth/signout", {
						method: "POST",
						headers: proof(session),
					})
				).status,
				303,
			);
			assert.equal(
				(await app(connections, { headers: { cookie: session.cookie } }))
					.status,
				401,
			);
			const surviving = statuses[0] === 200 ? first : second;
			assert.equal((await mcp(surviving.access_token)).status, 200);
			assert.equal(
				(
					await app(
						revoke,
						form({ token: surviving.access_token, client_id: native }),
					)
				).status,
				200,
			);
			assert.equal((await mcp(surviving.access_token)).status, 200);
			assert.equal(
				(
					await app(
						revoke,
						form({ token: surviving.access_token, client_id: web }),
					)
				).status,
				200,
			);
			assert.equal((await mcp(surviving.access_token)).status, 401);
		},
	);

	await t.test(
		"rechecks partner eligibility on reads and refresh",
		async () => {
			const session = await issueSession();
			const issued = await connect(session);
			assert.ok(issued.refresh_token);
			await db.query(
				"update next.app_user set is_account_partner = false where id = $1",
				[partnerId],
			);
			try {
				assert.equal((await mcp(issued.access_token)).status, 401);
				assert.equal((await rotate(issued.refresh_token)).status, 400);
			} finally {
				await db.query(
					"update next.app_user set is_account_partner = true where id = $1",
					[partnerId],
				);
			}
		},
	);
});
