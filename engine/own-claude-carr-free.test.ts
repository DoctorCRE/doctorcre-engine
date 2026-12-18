import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { type TestContext, test } from "node:test";
import { exportJWK, generateKeyPair, SignJWT, UnsecuredJWT } from "jose";
import { z } from "zod";
import { loadAppWorker } from "./test-app-worker.ts";
import { readSchema } from "./test-copy.ts";
import { doorTest } from "./test-door.ts";

const appWorker = await loadAppWorker();

const issuer = "https://app.example.test";
const engine = "https://engine.example.test";
const resource = `${engine}/mcp`;
const team = "https://access.example.test";
const deepLink = "/deals?deal=example&tab=notes";
const legacyCookie = "__Host-dealroom_session=synthetic-legacy-session";
const clientId = "synthetic-google-client";
const verifier = "v".repeat(43);
const challenge = (value: string) =>
	createHash("sha256").update(value).digest("base64url");

const joe = {
	slug: "joe",
	display: "Joe",
	id: randomUUID(),
	deal: randomUUID(),
};
const dell = {
	slug: "dell",
	display: "Dell",
	id: randomUUID(),
	deal: randomUUID(),
};
const partners = [joe, dell];

function cookie(response: Response, name: string) {
	const value = response.headers
		.getSetCookie()
		.find((s) => s.startsWith(`${name}=`));
	assert.ok(value, `Expected ${name} cookie`);
	const [pair] = value.split(";");
	assert.ok(pair);
	return pair;
}

function sessionToken(cookie: string) {
	const encoded = cookie.slice(cookie.indexOf("=") + 1);
	const [token] = decodeURIComponent(encoded).split(".");
	assert.ok(token);
	return token;
}

function responseStatus(response: Response, status: number) {
	assert.equal(response.status, status);
	assert.equal(response.headers.get("cache-control"), "no-store");
	return response;
}

async function expectResponse(request: Promise<Response>, status: number) {
	return responseStatus(await request, status);
}

function location(response: Response, status: number) {
	const href = responseStatus(response, status).headers.get("location");
	assert.ok(href);
	return new URL(href, issuer);
}

const sessionStatus = z.object({
	actor: z.object({ slug: z.string(), display: z.string() }),
	csrf_token: z.string().min(1),
	reauth_required: z.boolean(),
	reauth_url: z.string().startsWith("/auth/reauth"),
});

async function mountWorkers(t: TestContext) {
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
	t.after(() => hooks.deregister());
	const { PartnerApp, default: engineWorker } = await import(
		"./worker-entry.ts"
	);
	const door = doorTest();
	await door.setup();
	const authRole = `carr_free_${randomUUID().replaceAll("-", "")}`;
	t.after(async () => {
		await door.db.query(`rollback; drop role if exists ${authRole}`);
		await door.cleanup();
	});
	const { db } = door;
	await db.query(await readSchema("partner-auth.sql"));
	const client = randomUUID();
	await db.query(`begin;
		select set_config('engine.job', 'old_system', true);
		create role ${authRole} login in role engine_partner_auth;
		insert into job values ('call_capture', 'Example call capture');
		insert into role (slug, label) values ('client', 'Client');
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into party (id, kind, name, how_found) values ('${client}', 'company', 'Example Client', 'referral');
		insert into party_role (party_id, role) values ('${client}', 'client');
		insert into client (party_id) values ('${client}');
		insert into phase (slug, label) values ('research', 'Research') on conflict do nothing;`);
	for (const { slug, display, id, deal } of partners) {
		await db.query(
			`insert into party (id, kind, name) values ($1, 'person', $2)`,
			[id, display],
		);
		await db.query(
			"insert into app_user (id, slug, is_account_partner) values ($1, $2, true)",
			[id, slug],
		);
		await db.query(
			`insert into doctorcre_auth."user"
			 (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
			 values ($1, $2, $3, $1 || '@example.test', true, now(), now())`,
			[slug, id, display],
		);
		await db.query(
			`insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
			 values ($1, $1, 'google', $1, now(), now())`,
			[slug],
		);
		await db.query(
			"insert into deal (id, name, owner_user_id) values ($1, $2, $3)",
			[deal, `Example ${display} Deal`, id],
		);
		await db.query(
			"insert into deal_party (deal_id, party_id, role) values ($1, $2, 'client')",
			[deal, client],
		);
		await db.query(
			"insert into deal_phase_change (deal_id, phase, happened_at) values ($1, 'research', '2026-01-01')",
			[deal],
		);
	}
	await db.query("commit");

	const authUrl = new URL(door.connectionString);
	authUrl.username = authRole;
	const appCarr = t.mock.fn(async () => {
		throw new Error("App CARR called");
	});
	const engineCarr = t.mock.fn(async () => {
		throw new Error("Engine CARR called");
	});
	const compareCarr = t.mock.fn(async () => {
		throw new Error("Engine CARR_READS called");
	});
	await t.test("the tripwires reject when invoked", async () => {
		await assert.rejects(appCarr(), /App CARR called/);
		await assert.rejects(engineCarr(), /Engine CARR called/);
		await assert.rejects(compareCarr(), /Engine CARR_READS called/);
	});
	for (const spy of [appCarr, engineCarr, compareCarr]) spy.mock.resetCalls();

	const env = {
		PARTNER_APP_ORIGIN: issuer,
		PARTNER_AUTH_DATABASE: { connectionString: authUrl.href },
		PARTNER_AUTH_SECRET: randomBytes(32).toString("hex"),
		PARTNER_GOOGLE_CLIENT_ID: clientId,
		PARTNER_GOOGLE_CLIENT_SECRET: "synthetic-google-secret",
		OWN_CLAUDE_RESOURCE: resource,
		DEALS_READ_SCHEMA: "next",
		DATABASE: { connectionString: door.readerUrl },
		DATABASE_WRITER: { connectionString: door.writerUrl },
		NEXT_DATABASE: { connectionString: door.writerUrl },
		ACCESS_TEAM_DOMAIN: team,
		JOBS_ACCESS_AUD: "synthetic-jobs-audience",
		INTAKE_ACCESS_AUD: "synthetic-intake-audience",
		CARR: { fetch: engineCarr },
		CARR_READS: { read: compareCarr },
	};
	function mount(bindings = env) {
		const named: unknown = Reflect.construct(PartnerApp, [undefined, bindings]);
		assert.ok(named instanceof PartnerApp);
		const appEnv = {
			APP_ENV: "staging",
			GIT_SHA: "0".repeat(40),
			PARTNER_SIGN_IN: "engine",
			PARTNER_APP: named,
			CARR: { fetch: appCarr },
			ENGINE: { fetch: engineCarr },
			ASSETS: { fetch: () => new Response(null) },
		};
		return (path: string, init?: RequestInit) =>
			appWorker.fetch(new Request(new URL(path, issuer), init), appEnv);
	}
	const app = mount();
	const publicFetch = async (path: string, init?: RequestInit) =>
		engineWorker.fetch(new Request(new URL(path, engine), init), env);

	const { privateKey, publicKey } = await generateKeyPair("RS256", {
		extractable: true,
	});
	const kid = "synthetic-key";
	const jwk = { ...(await exportJWK(publicKey)), kid };
	const googleChallenges = new Map<string, string>();
	t.mock.method(
		globalThis,
		"fetch",
		async (input: string | URL | Request, init?: RequestInit) => {
			const request = new Request(input, init);
			if (request.url === `${team}/cdn-cgi/access/certs`)
				return Response.json({ keys: [jwk] });
			assert.equal(request.url, "https://oauth2.googleapis.com/token");
			assert.equal(request.method, "POST");
			const params = new URLSearchParams(await request.text());
			assert.equal(
				params.get("redirect_uri"),
				`${issuer}/auth/callback/google`,
			);
			const code = params.get("code") ?? "";
			const partner = partners.find(({ slug }) => code.startsWith(`${slug}-`));
			assert.ok(partner);
			const expected = googleChallenges.get(code);
			assert.ok(expected);
			assert.equal(challenge(params.get("code_verifier") ?? ""), expected);
			googleChallenges.delete(code);
			const id_token = new UnsecuredJWT({
				sub: partner.slug,
				email: `${partner.slug}@example.test`,
				email_verified: true,
				name: partner.display,
			})
				.setIssuer("https://accounts.google.com")
				.setAudience(clientId)
				.setExpirationTime("5 minutes")
				.encode();
			return Response.json({
				id_token,
				access_token: "synthetic-google-token",
				token_type: "Bearer",
				expires_in: 300,
			});
		},
	);

	function status(session?: string) {
		return app(
			"/auth/session",
			session ? { headers: { cookie: session } } : {},
		);
	}

	async function google(slug: string, route: URL, session?: string) {
		const start = await app(
			route.href,
			session ? { headers: { cookie: session } } : {},
		);
		const auth = location(start, 302);
		assert.equal(auth.origin, "https://accounts.google.com");
		assert.equal(auth.searchParams.get("prompt"), "select_account");
		assert.equal(auth.searchParams.get("code_challenge_method"), "S256");
		const proof = auth.searchParams.get("code_challenge");
		const state = auth.searchParams.get("state");
		assert.ok(proof && state);
		const code = `${slug}-${randomUUID()}`;
		googleChallenges.set(code, proof);
		const flow = cookie(start, "__Host-doctorcre_oauth_state");
		const params = new URLSearchParams({ code, state });
		return app(`/auth/callback/google?${params}`, {
			headers: {
				cookie: [session, flow].filter(Boolean).join("; "),
				"sec-fetch-site": "cross-site",
			},
		});
	}

	async function signIn(slug: string) {
		const login = location(await app(deepLink), 302);
		assert.equal(login.pathname, "/auth/login");
		assert.equal(login.searchParams.get("return_to"), deepLink);
		const signedIn = await google(slug, login);
		assert.equal(location(signedIn, 302).href, issuer + deepLink);
		assert.equal(signedIn.headers.getSetCookie().length, 2);
		assert.ok(
			signedIn.headers
				.getSetCookie()
				.some(
					(value) =>
						value.startsWith("__Host-doctorcre_oauth_state=") &&
						value.includes("Max-Age=0"),
				),
		);
		return cookie(signedIn, "__Host-doctorcre_session");
	}

	const whoami = "/api/engine/whoami";
	const writeHeaders = (session: string, csrf: string) => ({
		cookie: session,
		origin: issuer,
		"sec-fetch-site": "same-origin",
		"x-carr-csrf": csrf,
		"content-type": "application/json",
	});
	const identity = async (session: string) =>
		sessionStatus.parse(
			await (await expectResponse(status(session), 200)).json(),
		);
	function post(path: string, headers: HeadersInit, body?: object) {
		return app(path, {
			method: "POST",
			headers,
			...(body && { body: JSON.stringify(body) }),
		});
	}

	return {
		app,
		publicFetch,
		mount,
		env,
		db,
		authUrl,
		authRole,
		appCarr,
		engineCarr,
		compareCarr,
		signIn,
		google,
		status,
		whoami,
		identity,
		writeHeaders,
		post,
		async accessToken(audience: string) {
			return new SignJWT({})
				.setProtectedHeader({ alg: "RS256", kid })
				.setIssuer(team)
				.setAudience(audience)
				.setExpirationTime("5 minutes")
				.sign(privateKey);
		},
	};
}

test("Partner sign-in and Own Claude through the App and Engine Worker doors", async (t) => {
	const {
		app,
		publicFetch,
		mount,
		env,
		db,
		authUrl,
		authRole,
		appCarr,
		engineCarr,
		compareCarr,
		signIn,
		google,
		status,
		whoami,
		identity,
		writeHeaders,
		post,
		accessToken,
	} = await mountWorkers(t);

	await t.test(
		"signed-out, legacy, and unavailable requests fail closed",
		async () => {
			await expectResponse(status(), 401);
			await expectResponse(app(whoami), 401);
			const old = await expectResponse(status(legacyCookie), 401);
			assert.match(
				old.headers.get("set-cookie") ?? "",
				/^__Host-dealroom_session=;.*Max-Age=0/,
			);
			await expectResponse(
				app(whoami, { headers: { cookie: legacyCookie } }),
				401,
			);
			const invalidAuthUrl = new URL(authUrl);
			invalidAuthUrl.username = `${authRole}_absent`;
			const offline = mount({
				...env,
				PARTNER_AUTH_DATABASE: { connectionString: invalidAuthUrl.href },
			});
			const session = await signIn("joe");
			for (const path of ["/auth/session", whoami, deepLink])
				await expectResponse(
					offline(path, { headers: { cookie: session } }),
					503,
				);
			await expectResponse(
				offline("/auth/signout", {
					method: "POST",
					headers: writeHeaders(session, (await identity(session)).csrf_token),
				}),
				503,
			);
			assert.equal((await identity(session)).actor.slug, "joe");
		},
	);

	for (const { slug, display, id, deal } of partners) {
		await t.test(`${display} signs in and manages sessions`, async () => {
			const session = await signIn(slug);
			const second = await signIn(slug);
			const claims = await identity(session);
			const other = await identity(second);
			assert.deepEqual(claims.actor, { slug, display });
			assert.equal(claims.reauth_required, false);
			assert.notEqual(claims.csrf_token, other.csrf_token);
			const browserHeaders = {
				cookie: session,
				"Engine-For-User": slug === "joe" ? "dell" : "joe",
				"Engine-Job": "agent",
				"X-Forwarded-User": "other",
			};
			assert.deepEqual(
				await (
					await expectResponse(app(whoami, { headers: browserHeaders }), 200)
				).json(),
				claims.actor,
			);
			await expectResponse(
				app(deepLink, { headers: browserHeaders, method: "HEAD" }),
				200,
			);
			await expectResponse(
				publicFetch(whoami, { headers: browserHeaders }),
				401,
			);
			assert.equal(
				(await publicFetch("/auth/session", { headers: browserHeaders }))
					.status,
				404,
			);

			const proof = writeHeaders(session, claims.csrf_token);
			const expired = await signIn(slug);

			await db.query(
				`update doctorcre_auth.session
				set "createdAt" = now() - interval '31 days',
					"googleAuthenticatedAt" = now() - interval '31 days',
					"expiresAt" = now() - interval '1 day'
				where token = $1`,
				[sessionToken(expired)],
			);
			await expectResponse(status(expired), 401);
			await expectResponse(app(whoami, { headers: { cookie: expired } }), 401);

			const note = {
				idempotency_key: randomUUID(),
				kind: "note",
				happened_at: "2026-01-01T12:00:00Z",
				about: [{ deal_id: deal }],
				summary: `Example App note for ${display}`,
			};
			const activity = "/api/engine/activities";
			for (const name of ["origin", "sec-fetch-site", "x-carr-csrf"]) {
				const headers = new Headers(proof);
				headers.delete(name);
				await expectResponse(post(activity, headers, note), 403);
			}
			await expectResponse(
				post(activity, { ...proof, cookie: second }, note),
				403,
			);
			const saved = z
				.object({ activity_id: z.uuid() })
				.parse(
					await (
						await expectResponse(
							post(activity, { ...browserHeaders, ...proof }, note),
							201,
						)
					).json(),
				);
			assert.deepEqual(
				(
					await db.query(
						"select changed_by_user_id from activity where id = $1",
						[saved.activity_id],
					)
				).rows,
				[{ changed_by_user_id: id }],
			);

			await db.query(
				`update doctorcre_auth.session
				set "createdAt" = "createdAt" - interval '10 minutes',
					"googleAuthenticatedAt" = "createdAt" - interval '10 minutes',
					"expiresAt" = "expiresAt" - interval '10 minutes'
				where token = $1`,
				[sessionToken(session)],
			);
			assert.equal((await identity(session)).reauth_required, true);
			const reauth = new URL(claims.reauth_url, issuer);
			reauth.searchParams.set("return_to", deepLink);
			const wrongPartner = slug === "joe" ? dell.slug : joe.slug;
			await expectResponse(google(wrongPartner, reauth, session), 401);
			assert.equal((await identity(session)).reauth_required, true);
			const fresh = await google(slug, reauth, session);
			assert.equal(location(fresh, 302).href, issuer + deepLink);
			assert.ok(
				fresh.headers
					.getSetCookie()
					.every((value) => !value.startsWith("__Host-doctorcre_session=")),
			);
			const refreshed = await identity(session);
			assert.equal(refreshed.reauth_required, false);
			assert.equal(refreshed.csrf_token, claims.csrf_token);

			await expectResponse(post("/auth/signout", { cookie: session }), 403);
			const signedOut = await post("/auth/signout", proof);
			assert.equal(location(signedOut, 303).href, `${issuer}/`);
			assert.match(
				signedOut.headers.get("set-cookie") ?? "",
				/^__Host-doctorcre_session=;.*Max-Age=0/,
			);
			await expectResponse(status(session), 401);
			await expectResponse(app(whoami, { headers: { cookie: session } }), 401);
			assert.deepEqual(await identity(second), other);

			const third = await signIn(slug);
			const listed = await expectResponse(
				app("/auth/sessions", {
					headers: { cookie: third },
				}),
				200,
			);
			const { sessions } = z
				.object({
					sessions: z.array(
						z.object({ id: z.string().min(1), current: z.boolean() }),
					),
				})
				.parse(await listed.json());
			const current = sessions.find((device) => device.current);
			assert.ok(current);
			await expectResponse(
				post(
					`/auth/sessions/${current.id}/revoke`,
					writeHeaders(second, other.csrf_token),
				),
				204,
			);
			await expectResponse(status(third), 401);
			assert.deepEqual(await identity(second), other);
		});
	}

	const jobsPath = `/jobs/call-context?deal_id=${joe.deal}`;
	const intakePath = "/intake/posts?week=2026-01-05";
	const jobs = await accessToken(env.JOBS_ACCESS_AUD);
	const intake = await accessToken(env.INTAKE_ACCESS_AUD);
	const accessHeaders = (token: string) => ({
		"Cf-Access-Jwt-Assertion": token,
		"Engine-Job": "call_capture",
		"Engine-For-User": "joe",
	});
	await t.test(
		"jobs and intake accept only their respective Access audiences",
		async () => {
			const job = await expectResponse(
				publicFetch(jobsPath, { headers: accessHeaders(jobs) }),
				200,
			);
			assert.partialDeepStrictEqual(await job.json(), {
				deals: [{ name: "Example Joe Deal" }],
			});
			const batch = await expectResponse(
				publicFetch(intakePath, { headers: accessHeaders(intake) }),
				200,
			);
			assert.deepEqual(await batch.json(), { posts: [] });
			await expectResponse(
				publicFetch(jobsPath, { headers: accessHeaders(intake) }),
				401,
			);
			await expectResponse(
				publicFetch(intakePath, { headers: accessHeaders(jobs) }),
				401,
			);
		},
	);

	function mcp(
		token: string,
		name: string,
		args: object,
		headers: HeadersInit = {},
	) {
		return publicFetch("/mcp", {
			method: "POST",
			headers: {
				authorization: `Bearer ${token}`,
				accept: "application/json, text/event-stream",
				"content-type": "application/json",
				...headers,
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name, arguments: args },
			}),
		});
	}
	async function tool(token: string, name: string, args: object) {
		return z
			.object({ result: z.object({ structuredContent: z.unknown() }) })
			.parse(await (await expectResponse(mcp(token, name, args), 200)).json())
			.result.structuredContent;
	}

	const claudeClients = [
		{
			name: "claude.ai",
			client_id: "https://claude.ai/oauth/mcp-oauth-client-metadata",
			redirect_uri: "https://claude.ai/api/mcp/auth_callback",
		},
		{
			name: "Claude Code",
			client_id: "https://claude.ai/oauth/claude-code-client-metadata",
			redirect_uri: "http://localhost:8765/callback",
		},
	];
	const claudeCases = partners.flatMap((partner) =>
		claudeClients.map((client) => ({ partner, client })),
	);
	for (const { partner, client } of claudeCases) {
		const { slug, display, id, deal } = partner;
		const { name, client_id, redirect_uri } = client;
		await t.test(`${display} confirms a save from ${name}`, async () => {
			const session = await signIn(slug);
			const proof = writeHeaders(session, (await identity(session)).csrf_token);
			const params = new URLSearchParams({
				response_type: "code",
				client_id,
				redirect_uri,
				resource,
				scope: "mcp:read mcp:propose",
				state: "synthetic-state",
				code_challenge: challenge(verifier),
				code_challenge_method: "S256",
			});
			const authorization = await app(`/auth/oauth2/authorize?${params}`, {
				headers: { cookie: session },
			});
			const consent = location(authorization, 303);
			assert.match(consent.pathname, /^\/claude\/consent\//);
			const flow = cookie(authorization, "__Host-doctorcre_claude");
			const callback = location(
				await post(
					consent.href,
					{ ...proof, cookie: `${session}; ${flow}` },
					{ accept: true },
				),
				303,
			);
			assert.equal(callback.origin + callback.pathname, redirect_uri);
			assert.equal(callback.searchParams.get("state"), "synthetic-state");
			assert.equal(callback.searchParams.get("iss"), issuer);
			const code = callback.searchParams.get("code");
			assert.ok(code);
			const form = (path: string, fields: Record<string, string>) =>
				app(path, { method: "POST", body: new URLSearchParams(fields) });
			const exchange = await form("/auth/oauth2/token", {
				grant_type: "authorization_code",
				code,
				code_verifier: verifier,
				client_id,
				redirect_uri,
				resource,
			});
			const { access_token } = z
				.object({ access_token: z.string().min(1) })
				.parse(await responseStatus(exchange, 200).json());

			const detail = { deal_id: deal };
			const mcpArgs = ["get_deal", detail] as const;
			assert.partialDeepStrictEqual(await tool(access_token, ...mcpArgs), {
				status: "ok",
				deal: { id: deal, name: `Example ${display} Deal` },
			});
			for (const token of [jobs, intake]) {
				await expectResponse(mcp(token, ...mcpArgs, accessHeaders(token)), 401);
				await expectResponse(
					app(whoami, {
						headers: {
							...accessHeaders(token),
							authorization: `Bearer ${token}`,
						},
					}),
					401,
				);
			}
			await expectResponse(mcp("", ...mcpArgs, { cookie: session }), 401);
			await expectResponse(
				app(whoami, {
					headers: { authorization: `Bearer ${access_token}` },
				}),
				401,
			);
			for (const path of [jobsPath, intakePath]) {
				for (const token of [access_token, sessionToken(session)]) {
					await expectResponse(
						publicFetch(path, {
							headers: {
								...accessHeaders(token),
								cookie: session,
								authorization: `Bearer ${token}`,
							},
						}),
						401,
					);
				}
			}

			const text = `Example ${name} note for ${display}`;
			const action = { kind: "add_deal_note", deal_id: deal, text };
			const noteRows = async () =>
				(
					await db.query(
						`select a.id, a.changed_by_user_id from activity a
				join activity_about ab on ab.activity_id = a.id
				where ab.deal_id = $1 and a.summary = $2`,
						[deal, text],
					)
				).rows;
			const { proposal_id } = z
				.object({ status: z.literal("pending"), proposal_id: z.uuid() })
				.parse(
					await tool(access_token, "propose_save", {
						request_id: randomUUID(),
						action,
						evidence: [{ kind: "deal", id: deal }],
					}),
				);
			const review = await expectResponse(
				app(`/api/engine/claude/review/${proposal_id}`, {
					headers: proof,
				}),
				200,
			);
			const { save_key } = z
				.object({ can_decide: z.literal(true), save_key: z.uuid() })
				.parse(await review.json());
			const decision = { proposal_id, save_key, decision: "confirm" };
			const confirm = (headers: HeadersInit) =>
				post("/api/engine/claude/decision", headers, decision);
			await expectResponse(
				confirm({
					...writeHeaders("", "synthetic-csrf"),
					authorization: `Bearer ${access_token}`,
				}),
				401,
			);
			await expectResponse(confirm({ ...proof, "x-carr-csrf": "stale" }), 403);
			assert.deepEqual(await noteRows(), []);
			const result = await expectResponse(confirm(proof), 200);
			const saved = z
				.object({
					status: z.literal("saved"),
					result: z.object({ id: z.uuid() }),
				})
				.parse(await result.json());
			assert.deepEqual(await noteRows(), [
				{ id: saved.result.id, changed_by_user_id: id },
			]);
			assert.deepEqual(
				(
					await db.query(
						"select knowledge_user_id from save_receipt where idempotency_key = $1",
						[save_key],
					)
				).rows,
				[{ knowledge_user_id: id }],
			);

			await expectResponse(
				form("/auth/oauth2/revoke", { token: access_token, client_id }),
				200,
			);
			const revoked = await expectResponse(mcp(access_token, ...mcpArgs), 401);
			assert.match(
				revoked.headers.get("www-authenticate") ?? "",
				/oauth-protected-resource\/mcp/,
			);
		});
	}

	assert.equal(appCarr.mock.callCount(), 0);
	assert.equal(engineCarr.mock.callCount(), 0);
	assert.equal(compareCarr.mock.callCount(), 0);

	await t.test(
		"the public Engine refuses a legacy cookie without calling CARR",
		async () => {
			await expectResponse(
				publicFetch(whoami, { headers: { cookie: legacyCookie } }),
				401,
			);
			assert.equal(engineCarr.mock.callCount(), 0);
			assert.equal(compareCarr.mock.callCount(), 0);
		},
	);
});
