import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import {
	createCipheriv,
	createDecipheriv,
	createHash,
	randomBytes,
} from "node:crypto";
import { type TestContext, test } from "node:test";
import { Hono } from "hono";
import type { SessionEnv } from "../session.ts";
import { copyTest, useFixturePartners } from "../test-copy.ts";
import { partnerApi } from "../worker.ts";

const partnerA = {
	id: "00000000-0000-4000-8000-000000000091",
	slug: "partner_a",
	name: "Example Partner A",
	kind: "person",
};
const partnerB = {
	id: "00000000-0000-4000-8000-000000000092",
	slug: "partner_b",
	name: "Example Partner B",
	kind: "person",
};
const company = {
	id: "00000000-0000-4000-8000-000000000093",
	slug: null,
	name: "Example Brokerage",
	kind: "company",
};
const linkedinA = "00000000-0000-4000-8000-000000000101";
const linkedinB = "00000000-0000-4000-8000-000000000102";
const instagram = "00000000-0000-4000-8000-000000000103";
const x = "00000000-0000-4000-8000-000000000104";
const facebook = "00000000-0000-4000-8000-000000000105";
const linkedinCompany = "00000000-0000-4000-8000-000000000106";
const missing = "00000000-0000-4000-8000-000000000199";
const key = "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA=";
const state = "ZXhhbXBsZS1zdGF0ZS1mb3ItcGFydG5lci1hLTAwMDE";
const scopesLinkedin = ["openid", "profile", "w_member_social"];
const scopesMeta = [
	"pages_show_list",
	"pages_read_engagement",
	"pages_manage_posts",
	"instagram_basic",
	"instagram_content_publish",
	"business_management",
];
const scopesX = [
	"tweet.read",
	"tweet.write",
	"users.read",
	"media.write",
	"offline.access",
];
const cutover = "2027-01-04T06:00:00+00:00";
const instagramCutover = "2027-01-11T06:00:00+00:00";
const accounts = "/marketing/accounts";
const connect = (id: string) => `${accounts}/${id}/connect`;
const disconnect = (id: string) => `${accounts}/${id}/disconnect`;
const callback = (
	provider: string,
	query = `code=example-code&state=${state}`,
) => `/marketing/sign-in/${provider}/callback?${query}`;
const tokenKey = (id: string) => `social_token:${id}`;
const stateKey = (value: string) =>
	`sign_in_state:${createHash("sha256").update(value).digest("hex")}`;

function memoryKV() {
	const values = new Map<string, string>();
	const prefixes: (string | undefined)[] = [];
	const kv = {
		get: async (name: string) => values.get(name) ?? null,
		put: async (name: string, value: string) => {
			values.set(name, value);
		},
		delete: async (name: string) => {
			values.delete(name);
		},
		list: async (options?: { prefix?: string }) => {
			prefixes.push(options?.prefix);
			return {
				keys: [...values.keys()]
					.filter((name) => name.startsWith(options?.prefix ?? ""))
					.map((name) => ({ name })),
				list_complete: true,
				cacheStatus: null,
			};
		},
	};
	return { values, prefixes, kv };
}

function seedState(
	values: Map<string, string>,
	stateValue: string,
	record: {
		social_account_id: string;
		user_id: string;
		provider: string;
		code_verifier: string | null;
		expires_at: string;
	},
) {
	const name = stateKey(stateValue);
	const iv = randomBytes(12);
	const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "base64"), iv);
	cipher.setAAD(Buffer.from(name));
	const ciphertext = Buffer.concat([
		cipher.update(JSON.stringify(record)),
		cipher.final(),
		cipher.getAuthTag(),
	]);
	values.set(
		name,
		`v1.${iv.toString("base64url")}.${ciphertext.toString("base64url")}`,
	);
}

type Bindings = {
	DATABASE?: { connectionString: string };
	DATABASE_WRITER?: { connectionString: string };
	SOCIAL_TOKENS?: ReturnType<typeof memoryKV>["kv"];
	SOCIAL_TOKEN_KEY?: string;
	PARTNER_APP_ORIGIN?: string;
	LINKEDIN_CLIENT_ID?: string;
	LINKEDIN_CLIENT_SECRET?: string;
	META_APP_ID?: string;
	META_APP_SECRET?: string;
	X_CLIENT_ID?: string;
	X_CLIENT_SECRET?: string;
};

type Api = SessionEnv & { Bindings: Bindings };
const routerModule = "./sign-in.ts";

async function requests() {
	const app = new Hono<Api>();
	app.use("*", async (c, next) => {
		const slug = c.req.header("x-fixture-partner") ?? partnerA.slug;
		c.set("partner", {
			slug,
			display: slug === partnerB.slug ? partnerB.name : partnerA.name,
		});
		await next();
	});
	try {
		const { socialSignIn } = (await import(routerModule)) as {
			socialSignIn: Hono<Api>;
		};
		app.route("/api/engine", socialSignIn);
	} catch (error) {
		if (
			!(error instanceof Error) ||
			!("code" in error) ||
			error.code !== "ERR_MODULE_NOT_FOUND" ||
			!error.message.includes("/marketing/sign-in.ts'")
		)
			throw error;
		app.route("/", partnerApi);
	}
	return (route: string, env: Bindings, method = "GET", slug = partnerA.slug) =>
		app.request(
			`https://engine.example.test/api/engine${route}`,
			{
				method,
				headers: { "x-fixture-partner": slug },
			},
			env,
		);
}

async function fixture(t: TestContext) {
	const { db, setup, cleanup, connectionString } = copyTest();
	await setup();
	t.after(cleanup);
	await useFixturePartners(db);
	await db.query(`
		set engine.job = 'intake';
		insert into party (id, kind, name) values
			('${partnerA.id}', 'person', '${partnerA.name}'),
			('${partnerB.id}', 'person', '${partnerB.name}'),
			('${company.id}', 'company', '${company.name}');
		insert into app_user (id, slug) values
			('${partnerA.id}', '${partnerA.slug}'), ('${partnerB.id}', '${partnerB.slug}');
		insert into social_account (id, platform, handle, owner_party_id, platform_account_id, engine_publishes_from) values
			('${instagram}', 'instagram', 'example_brokerage', '${company.id}', '17840000000000001', '${instagramCutover}'),
			('${linkedinB}', 'linkedin', 'example-partner-b', '${partnerB.id}', 'example-member-b', null),
			('${x}', 'x', 'partner_a_x', '${partnerA.id}', '1700000000000000001', '${cutover}'),
			('${linkedinA}', 'linkedin', 'example-partner-a', '${partnerA.id}', null, '${cutover}'),
			('${facebook}', 'facebook', 'example-brokerage', '${company.id}', '100000000000001', null),
			('${linkedinCompany}', 'linkedin', 'Alpha-Brokerage', '${company.id}', 'example-brokerage', null);
	`);
	const { values, prefixes, kv } = memoryKV();
	const database = { connectionString };
	const env = {
		DATABASE: database,
		DATABASE_WRITER: database,
		SOCIAL_TOKENS: kv,
		SOCIAL_TOKEN_KEY: key,
		PARTNER_APP_ORIGIN: "https://app.example.test",
		LINKEDIN_CLIENT_ID: "example-linkedin-client",
		LINKEDIN_CLIENT_SECRET: "example-linkedin-secret",
		META_APP_ID: "example-meta-client",
		META_APP_SECRET: "example-meta-secret",
		X_CLIENT_ID: "example-x-client",
		X_CLIENT_SECRET: "example-x-secret",
	} satisfies Bindings;
	return { db, env, values, prefixes };
}

async function refuses(response: Response, status: number, error: string) {
	assert.equal(response.status, status, error);
	assert.deepEqual(await response.json().catch(() => null), { error });
}

function redirects(response: Response, outcome: string) {
	assert.equal(response.status, 302, outcome);
	assert.equal(
		response.headers.get("Location"),
		`/marketing?tab=accounts&sign_in=${outcome}`,
	);
}

function mockLinkedin(
	t: TestContext,
	options: {
		profile?: string;
		scopes?: string[];
		failed?: boolean;
		beforeFetch?: () => Promise<void>;
	} = {},
) {
	return t.mock.method(
		globalThis,
		"fetch",
		async (...args: Parameters<typeof fetch>) => {
			await options.beforeFetch?.();
			const request = new Request(...args);
			if (request.url === "https://www.linkedin.com/oauth/v2/accessToken") {
				assert.equal(request.method, "POST");
				const form = new URLSearchParams(await request.text());
				assert.equal(form.get("grant_type"), "authorization_code");
				assert.equal(form.get("code"), "example-code");
				return options.failed
					? Response.json(
							{
								error: "invalid_grant",
								private_detail: "example-provider-detail",
							},
							{ status: 400 },
						)
					: Response.json({
							access_token: "example-linkedin-access",
							token_type: "Bearer",
							expires_in: 5_184_000,
							scope: (options.scopes ?? scopesLinkedin).join(" "),
						});
			}
			assert.equal(request.url, "https://api.linkedin.com/v2/userinfo");
			assert.equal(
				request.headers.get("Authorization"),
				"Bearer example-linkedin-access",
			);
			return Response.json({ sub: options.profile ?? "example-member-a" });
		},
	);
}

function mockMeta(t: TestContext) {
	return t.mock.method(
		globalThis,
		"fetch",
		async (...args: Parameters<typeof fetch>) => {
			const request = new Request(...args);
			const url = new URL(request.url);
			assert.equal(url.origin, "https://graph.facebook.com");
			switch (url.pathname.replace(/^\/v25\.0/, "")) {
				case "/oauth/access_token": {
					const form =
						request.method === "GET"
							? url.searchParams
							: new URLSearchParams(await request.text());
					if (form.get("grant_type") === "fb_exchange_token") {
						assert.equal(form.get("fb_exchange_token"), "example-meta-short");
						return Response.json({
							access_token: "example-meta-long",
							token_type: "bearer",
							expires_in: 5_184_000,
							scope: scopesMeta.join(","),
						});
					}
					assert.equal(form.get("code"), "example-code");
					return Response.json({
						access_token: "example-meta-short",
						token_type: "bearer",
						expires_in: 3600,
						scope: scopesMeta.join(","),
					});
				}
				case "/debug_token":
					return Response.json({
						data: { is_valid: true, scopes: scopesMeta },
					});
				case "/me/permissions":
					return Response.json({
						data: scopesMeta.map((permission) => ({
							permission,
							status: "granted",
						})),
					});
				case "/me/accounts":
					assert.deepEqual(url.searchParams.get("fields")?.split(",").sort(), [
						"access_token",
						"id",
						"instagram_business_account",
					]);
					return Response.json({
						data: [
							{
								id: "100000000000009",
								access_token: "example-other-page",
								instagram_business_account: { id: "17840000000000009" },
							},
							{
								id: "100000000000001",
								access_token: "example-meta-page",
								instagram_business_account: { id: "17840000000000001" },
							},
						],
					});
				default:
					assert.fail(`Unexpected Meta endpoint: ${url.pathname}`);
			}
		},
	);
}

test("social account routes refuse invalid inputs, missing bindings and unauthorized partners in order", async (t) => {
	const request = await requests();
	const noBindingReads = new Proxy(
		{},
		{
			get: (_target, property) =>
				assert.fail(`Invalid request read binding ${String(property)}`),
		},
	);
	await refuses(
		await request(callback("tiktok"), noBindingReads),
		404,
		"not_found",
	);
	await refuses(
		await request(callback("tiktok", "code=example-code"), noBindingReads),
		404,
		"not_found",
	);
	await refuses(
		await request(callback("x", "code=example-code"), noBindingReads),
		400,
		"invalid_state",
	);
	await refuses(
		await request(
			callback("x", "code=example-code&state=too-short"),
			noBindingReads,
		),
		400,
		"invalid_state",
	);
	await refuses(
		await request(
			callback("x", `code=example-code&state=!${state.slice(1)}`),
			noBindingReads,
		),
		400,
		"invalid_state",
	);
	await refuses(
		await request(connect("not-a-uuid"), noBindingReads),
		404,
		"not_found",
	);
	await refuses(
		await request(disconnect("not-a-uuid"), noBindingReads, "POST"),
		404,
		"not_found",
	);

	const { env, values } = await fixture(t);
	const noPartner = "example-missing-partner";
	await refuses(
		await request(accounts, {}, "GET", noPartner),
		503,
		"database_unavailable",
	);
	await refuses(
		await request(accounts, { DATABASE: env.DATABASE }, "GET", noPartner),
		503,
		"social_sign_in_unavailable",
	);
	await refuses(
		await request(accounts, env, "GET", noPartner),
		422,
		"unauthenticated",
	);

	for (const [path, method, database] of [
		[connect(x), "GET", "DATABASE_WRITER"],
		[callback("x"), "GET", "DATABASE_WRITER"],
		[disconnect(x), "POST", "DATABASE"],
	] as const) {
		for (const binding of [
			database,
			"SOCIAL_TOKENS",
			"SOCIAL_TOKEN_KEY",
		] as const) {
			const incomplete: Bindings = { ...env };
			delete incomplete[binding];
			await refuses(
				await request(path, incomplete, method, noPartner),
				503,
				"social_sign_in_unavailable",
			);
		}
		await refuses(
			await request(path, env, method, noPartner),
			422,
			"unauthenticated",
		);
	}
	const noLinkedinClient: Bindings = { ...env };
	delete noLinkedinClient.LINKEDIN_CLIENT_ID;
	const noLinkedinSecret: Bindings = { ...env };
	delete noLinkedinSecret.LINKEDIN_CLIENT_SECRET;
	await refuses(
		await request(connect(missing), noLinkedinClient),
		404,
		"not_found",
	);
	await refuses(
		await request(connect(linkedinB), noLinkedinClient),
		403,
		"not_your_account",
	);
	await refuses(
		await request(connect(linkedinA), noLinkedinClient),
		503,
		"social_sign_in_unavailable",
	);
	await refuses(
		await request(connect(linkedinA), noLinkedinSecret),
		503,
		"social_sign_in_unavailable",
	);
	await refuses(
		await request(disconnect(missing), env, "POST"),
		404,
		"not_found",
	);
	await refuses(
		await request(disconnect(linkedinB), env, "POST"),
		403,
		"not_your_account",
	);

	await refuses(await request(callback("x"), env), 400, "invalid_state");
	values.set(stateKey(state), "v1.invalid");
	await refuses(await request(callback("x"), env), 400, "invalid_state");
	assert.equal(values.has(stateKey(state)), false);

	const valid = {
		social_account_id: linkedinA,
		user_id: partnerA.id,
		provider: "linkedin",
		code_verifier: null,
		expires_at: new Date(Date.now() + 600_000).toISOString(),
	};
	const denied = `error=access_denied&state=${state}`;
	for (const record of [
		{ ...valid, expires_at: new Date(0).toISOString() },
		{ ...valid, provider: "x" },
		{ ...valid, user_id: partnerB.id },
	]) {
		seedState(values, state, record);
		await refuses(
			await request(callback("linkedin", denied), env),
			400,
			"invalid_state",
		);
		assert.equal(values.has(stateKey(state)), false);
	}
	seedState(values, state, valid);
	redirects(await request(callback("linkedin", denied), env), "cancelled");
	assert.equal(values.has(stateKey(state)), false);

	const failure = mockLinkedin(t, { failed: true });
	try {
		seedState(values, state, valid);
		redirects(await request(callback("linkedin"), env), "failed");
		assert.equal(failure.mock.callCount(), 1);
	} finally {
		failure.mock.restore();
	}
	const insufficient = mockLinkedin(t, { scopes: ["openid", "profile"] });
	seedState(values, state, valid);
	redirects(await request(callback("linkedin"), env), "missing_permission");
	assert.equal(insufficient.mock.callCount(), 1);
	assert.equal(values.size, 0);
});

function readSealedToken(values: Map<string, string>, id: string): unknown {
	const name = tokenKey(id);
	const value = values.get(name);
	assert.ok(value, `Expected a token at ${name}`);
	assert.match(value, /^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$/);
	const [, nonce, payload] = value.split(".");
	assert.ok(nonce && payload);
	const encrypted = Buffer.from(payload, "base64url");
	const decipher = createDecipheriv(
		"aes-256-gcm",
		Buffer.from(key, "base64"),
		Buffer.from(nonce, "base64url"),
	);
	decipher.setAAD(Buffer.from(name));
	decipher.setAuthTag(encrypted.subarray(-16));
	return JSON.parse(
		Buffer.concat([
			decipher.update(encrypted.subarray(0, -16)),
			decipher.final(),
		]).toString("utf8"),
	);
}

test("a callback consumes its state, seals the matching account token and connects both linked Meta accounts", async (t) => {
	const request = await requests();
	const { db, env, values } = await fixture(t);
	const clock = Math.floor(Date.now() / 1000) * 1000;
	t.mock.timers.enable({ apis: ["Date"], now: clock });
	const expiresAt = new Date(clock + 5_184_000_000).toISOString();
	const stateRecord = {
		social_account_id: linkedinA,
		user_id: partnerA.id,
		provider: "linkedin",
		code_verifier: null,
		expires_at: new Date(clock + 600_000).toISOString(),
	};
	const signIns = async () => {
		const { rows } = await db.query(`
			select social_account_id, platform_account_id, signed_in_by_user_id,
				expires_at, scopes
			from social_sign_in order by social_account_id, signed_in_at
		`);
		return rows;
	};
	const storedId = async () => {
		const { rows } = await db.query<{ platform_account_id: string | null }>(
			"select platform_account_id from social_account where id = $1",
			[linkedinA],
		);
		return rows[0]?.platform_account_id;
	};

	assert.equal(await storedId(), null);
	seedState(values, state, stateRecord);
	const linkedin = mockLinkedin(t, {
		beforeFetch: async () => {
			const result = await db.query(`
				select pid from pg_stat_activity
				where datname = current_database() and state = 'idle in transaction'
			`);
			assert.deepEqual(
				result.rows,
				[],
				"provider calls run outside a database transaction",
			);
		},
	});
	try {
		redirects(await request(callback("linkedin"), env), "connected");
		await refuses(
			await request(callback("linkedin"), env),
			400,
			"invalid_state",
		);
		assert.equal(
			linkedin.mock.callCount(),
			2,
			"replay must not contact LinkedIn again",
		);
	} finally {
		linkedin.mock.restore();
	}
	assert.equal(values.has(stateKey(state)), false);
	assert.deepEqual([...values.keys()], [tokenKey(linkedinA)]);
	const opened = readSealedToken(values, linkedinA);
	assert.ok(
		opened && typeof opened === "object" && "access_expires_at" in opened,
	);
	const { access_expires_at, ...claims } = opened;
	assert.ok(typeof access_expires_at === "string");
	assert.equal(Date.parse(access_expires_at), Date.parse(expiresAt));
	assert.deepEqual(claims, {
		provider: "linkedin",
		access_token: "example-linkedin-access",
		refresh_token: null,
		refresh_expires_at: null,
		scopes: scopesLinkedin,
		platform_account_id: "example-member-a",
		long_posts: false,
	});
	assert.equal(await storedId(), "example-member-a");
	const linkedInHistory = [
		{
			social_account_id: linkedinA,
			platform_account_id: "example-member-a",
			signed_in_by_user_id: partnerA.id,
			expires_at: new Date(expiresAt),
			scopes: scopesLinkedin,
		},
	];
	assert.deepEqual(await signIns(), linkedInHistory);

	const wrongState = Buffer.alloc(32, 2).toString("base64url");
	seedState(values, wrongState, stateRecord);
	const saved = values.get(tokenKey(linkedinA));
	const mismatch = mockLinkedin(t, { profile: "example-different-member" });
	try {
		redirects(
			await request(
				callback("linkedin", `code=example-code&state=${wrongState}`),
				env,
			),
			"wrong_account",
		);
	} finally {
		mismatch.mock.restore();
	}
	assert.equal(await storedId(), "example-member-a");
	assert.deepEqual(await signIns(), linkedInHistory);
	assert.deepEqual([...values], [[tokenKey(linkedinA), saved]]);

	const metaState = Buffer.alloc(32, 3).toString("base64url");
	seedState(values, metaState, {
		...stateRecord,
		provider: "meta",
		social_account_id: facebook,
	});
	mockMeta(t);
	redirects(
		await request(
			callback("meta", `code=example-code&state=${metaState}`),
			env,
		),
		"connected",
	);
	assert.deepEqual([...values.keys()].sort(), [
		tokenKey(linkedinA),
		tokenKey(instagram),
		tokenKey(facebook),
	]);
	const metaAccounts = [
		[instagram, "17840000000000001"],
		[facebook, "100000000000001"],
	] as const;
	for (const [id, platformId] of metaAccounts) {
		assert.deepEqual(readSealedToken(values, id), {
			provider: "meta",
			access_token: "example-meta-page",
			refresh_token: null,
			access_expires_at: null,
			refresh_expires_at: null,
			scopes: scopesMeta,
			platform_account_id: platformId,
			long_posts: false,
		});
	}
	assert.deepEqual(await signIns(), [
		...linkedInHistory,
		...metaAccounts.map(([id, platformId]) => ({
			social_account_id: id,
			platform_account_id: platformId,
			signed_in_by_user_id: partnerA.id,
			expires_at: null,
			scopes: scopesMeta,
		})),
	]);
});

test("accounts list the newest sign-in, expiry state, publisher and permissions without token data", async (t) => {
	const request = await requests();
	const { db, env, values, prefixes } = await fixture(t);
	const clock = Math.floor(Date.now() / 1000) * 1000;
	t.mock.timers.enable({ apis: ["Date"], now: clock });
	const day = 86_400_000;
	const timestamp = (days: number) =>
		new Date(clock + days * day).toISOString().replace(".000Z", "+00:00");
	const newest = timestamp(-2);
	const expired = timestamp(0);
	const expiring = timestamp(10);
	const connected = timestamp(30);
	await db.query(
		"update social_account set platform_account_id = 'example-member-a' where id = $1",
		[linkedinA],
	);
	await db.query(
		`
		insert into social_sign_in (social_account_id, platform_account_id, signed_in_by_user_id, signed_in_at, expires_at, scopes) values
			($1, 'example-member-a', $7, $9, $12, $13),
			($1, 'example-member-a', $8, $10, $11, array['openid']),
			($2, 'example-member-b', $8, $9, $14, $13),
			($3, 'example-brokerage', $8, $9, $11, $13),
			($4, '100000000000001', $8, $9, null, $15),
			($5, '17840000000000001', $7, $9, null, $15),
			($6, '1700000000000000001', $7, $9, null, $16)
	`,
		[
			linkedinA,
			linkedinB,
			linkedinCompany,
			facebook,
			instagram,
			x,
			partnerA.id,
			partnerB.id,
			newest,
			timestamp(-60),
			expired,
			connected,
			scopesLinkedin,
			expiring,
			scopesMeta,
			scopesX,
		],
	);
	for (const id of [linkedinA, linkedinB, linkedinCompany, facebook, x]) {
		values.set(tokenKey(id), "v1.example-opaque-sealed-value");
	}
	values.set(stateKey(state), "v1.example-unrelated-sign-in-state");

	const a = { slug: partnerA.slug, name: partnerA.name };
	const b = { slug: partnerB.slug, name: partnerB.name };
	const row = (
		id: string,
		platform: string,
		handle: string,
		owner: typeof company | typeof partnerA,
		direct_from: string | null,
		can_connect: boolean,
		connection: {
			state: string;
			signed_in_at: string | null;
			expires_at: string | null;
			signed_in_by: typeof a | null;
			scopes: string[];
		},
	) => ({
		id,
		platform,
		handle,
		owner,
		publisher: { direct_from },
		connection,
		can_connect,
	});
	const signedIn = (
		state: string,
		expires_at: string | null,
		signed_in_by: typeof a,
		scopes: string[],
	) => ({ state, signed_in_at: newest, expires_at, signed_in_by, scopes });
	const expected = [
		row(
			linkedinCompany,
			"linkedin",
			"Alpha-Brokerage",
			company,
			null,
			true,
			signedIn("expired", expired, b, scopesLinkedin),
		),
		row(
			linkedinA,
			"linkedin",
			"example-partner-a",
			partnerA,
			cutover,
			true,
			signedIn("connected", connected, a, scopesLinkedin),
		),
		row(
			linkedinB,
			"linkedin",
			"example-partner-b",
			partnerB,
			null,
			false,
			signedIn("expiring", expiring, b, scopesLinkedin),
		),
		row(
			facebook,
			"facebook",
			"example-brokerage",
			company,
			null,
			true,
			signedIn("connected", null, b, scopesMeta),
		),
		row(
			instagram,
			"instagram",
			"example_brokerage",
			company,
			instagramCutover,
			true,
			{
				state: "not_connected",
				signed_in_at: null,
				expires_at: null,
				signed_in_by: null,
				scopes: [],
			},
		),
		row(
			x,
			"x",
			"partner_a_x",
			partnerA,
			cutover,
			true,
			signedIn("connected", null, a, scopesX),
		),
	];

	const response = await request(accounts, env);
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), { accounts: expected });
	assert.deepEqual(prefixes, ["social_token:"]);

	const responseForB = await request(accounts, env, "GET", partnerB.slug);
	assert.equal(responseForB.status, 200);
	assert.deepEqual(await responseForB.json(), {
		accounts: expected.map((account) => ({
			...account,
			can_connect: account.owner.id !== partnerA.id,
		})),
	});
});

test("disconnect is idempotent, preserves sign-in history and never removes another partner's token", async (t) => {
	const request = await requests();
	const { db, env, values } = await fixture(t);
	await db.query(
		`
		insert into social_sign_in (social_account_id, platform_account_id, signed_in_by_user_id, scopes)
		values ($1, '1700000000000000001', $2, $3)
	`,
		[x, partnerA.id, scopesX],
	);
	values.set(tokenKey(x), "v1.example-own-sealed-token");
	values.set(tokenKey(linkedinB), "v1.example-other-sealed-token");
	const history = () =>
		db.query(
			"select * from social_sign_in order by social_account_id, signed_in_at",
		);
	const before = (await history()).rows;
	const provider = t.mock.method(globalThis, "fetch", async () => {
		assert.fail("Disconnect must not call a provider");
	});
	for (let attempt = 0; attempt < 2; attempt++) {
		const response = await request(disconnect(x), env, "POST");
		assert.equal(response.status, 200);
		assert.deepEqual(await response.json(), { disconnected: true });
		assert.equal(values.has(tokenKey(x)), false);
	}
	await refuses(
		await request(disconnect(linkedinB), env, "POST"),
		403,
		"not_your_account",
	);
	assert.deepEqual(
		[...values],
		[[tokenKey(linkedinB), "v1.example-other-sealed-token"]],
	);
	assert.deepEqual((await history()).rows, before);
	assert.equal(provider.mock.callCount(), 0);
});
