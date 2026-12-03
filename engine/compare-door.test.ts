import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import app from "./worker.ts";

const TEAM = "https://example.cloudflareaccess.com";
const AUD = "made-up-audience";
const access = await generateKeyPair("RS256", { extractable: true });
const stranger = await generateKeyPair("RS256");

before(() => {
	mock.method(globalThis, "fetch", async (url: string) => {
		assert.equal(url, `${TEAM}/cdn-cgi/access/certs`);
		const key = await exportJWK(access.publicKey);
		return Response.json({ keys: [{ ...key, kid: "made-up-kid" }] });
	});
});
after(() => mock.restoreAll());

type Claims = { iss?: string; aud?: string; exp?: number };
const token = (claims: Claims = {}, key: CryptoKey = access.privateKey) =>
	new SignJWT({})
		.setProtectedHeader({ alg: "RS256", kid: "made-up-kid" })
		.setIssuer(claims.iss ?? TEAM)
		.setAudience(claims.aud ?? AUD)
		.setExpirationTime(claims.exp ?? "5 minutes")
		.sign(key);

const env = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD };

const ask = async (
	path: string,
	env: object,
	init: {
		method?: string;
		jwt?: string;
		headers?: Record<string, string>;
	} = {},
) =>
	app.request(
		`https://engine.example.test/compare/${path}`,
		{
			method: init.method ?? "GET",
			headers: {
				...init.headers,
				...(init.jwt !== "" && {
					"Cf-Access-Jwt-Assertion": init.jwt ?? (await token()),
				}),
			},
		},
		env,
	);

test("a missing, forged, misdirected or expired token is refused", async () => {
	const now = Math.floor(Date.now() / 1000);
	for (const [label, jwt] of [
		["missing", ""],
		["malformed", "not-a-token"],
		["bad signature", await token({}, stranger.privateKey)],
		["wrong audience", await token({ aud: "another-audience" })],
		[
			"wrong issuer",
			await token({ iss: "https://other.cloudflareaccess.com" }),
		],
		["expired", await token({ exp: now - 60 })],
	] as const) {
		const response = await ask("joe/engine/whoami", env, {
			jwt,
			headers: { Cookie: "__Host-dealroom_session=made-up-session" },
		});
		assert.deepEqual(
			[response.status, await response.json()],
			[401, { error: "unauthorized" }],
			label,
		);
	}
});

test("the door stays shut until Access is configured", async () => {
	for (const config of [
		{ ACCESS_AUD: "" },
		{ ACCESS_TEAM_DOMAIN: "" },
		{ ACCESS_TEAM_DOMAIN: "example.cloudflareaccess.com" },
		{ ACCESS_TEAM_DOMAIN: "http://example.cloudflareaccess.com" },
	]) {
		const response = await ask("joe/engine/whoami", {
			...env,
			...config,
		});
		assert.deepEqual(
			[response.status, await response.json()],
			[503, { error: "compare_unconfigured" }],
			JSON.stringify(config),
		);
	}
});

test("no answer from the door may be cached", async () => {
	for (const [path, init] of [
		["joe/engine/whoami", {}],
		["joe/engine/whoami", { jwt: "" }],
		["joe/engine/whoami", { method: "POST" }],
		["bob/engine/whoami", {}],
	] as const) {
		const response = await ask(path, env, init);
		assert.equal(
			response.headers.get("cache-control"),
			"no-store",
			`${path} ${response.status}`,
		);
	}
	const unconfigured = await ask("joe/engine/whoami", {
		...env,
		ACCESS_AUD: "",
	});
	assert.equal(unconfigured.headers.get("cache-control"), "no-store");
});

test("only GET is answered", async () => {
	for (const method of ["POST", "PUT", "DELETE", "HEAD"]) {
		const response = await ask("joe/engine/presence", env, { method });
		assert.equal(response.status, 405, method);
	}
});

test("only the two partners are answered for", async () => {
	for (const path of ["bob/engine/whoami", "j%6fe/engine/whoami"]) {
		const response = await ask(path, env);
		assert.deepEqual(
			[response.status, await response.json()],
			[400, { error: "unknown_partner" }],
			path,
		);
	}
});

test("the engine answers its own routes as the named partner", async () => {
	const response = await ask("dell/engine/whoami", env);
	assert.deepEqual(await response.json(), { slug: "dell", display: "dell" });
	const refused = await ask("dell/engine/deals?workspace=made-up", env);
	assert.match(await refused.text(), /"value_not_in_declared_vocabulary"/);
});

test("the comparison door does not serve vendor email threads", async () => {
	const response = await ask(
		"dell/engine/vendors/00000000-0000-4000-8000-000000000010/emails/00000000-0000-4000-8000-000000000020",
		env,
	);
	assert.equal(response.status, 404);
});

test("old comparison RPC, business and cursor URLs are closed", async () => {
	for (const path of [
		"joe/old/mcp/find",
		"joe/old/api/v1/business/clients",
		"joe/old/pipeline/changes",
	])
		assert.equal((await ask(path, env)).status, 404, path);
});

test("a token for the compare audience does not open the intake door", async () => {
	const env = {
		ACCESS_TEAM_DOMAIN: TEAM,
		ACCESS_AUD: AUD,
		INTAKE_ACCESS_AUD: "made-up-intake-audience",
	};
	const upload = async (claims: Claims) =>
		app.request(
			"https://engine.example.test/intake/media?name=x",
			{
				method: "POST",
				headers: { "Cf-Access-Jwt-Assertion": await token(claims) },
			},
			env,
		);
	assert.equal((await upload({})).status, 401);
	// Past the door, a request with no file is refused by the route.
	assert.equal((await upload({ aud: "made-up-intake-audience" })).status, 411);
});
