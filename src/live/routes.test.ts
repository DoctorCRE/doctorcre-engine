import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { test } from "node:test";
import { withPartnerAuth } from "../partner-auth.ts";
import { copyTest, readSchema } from "../test-copy.ts";
import { partnerApp } from "../worker.ts";

const appOrigin = "https://app.example.test";
const liveURL = `${appOrigin}/api/engine/live`;
const upgrade = { Upgrade: "websocket", Origin: appOrigin };

test("partner live door requires the exact browser Origin and a WebSocket upgrade", async () => {
	const env = { PARTNER_APP_ORIGIN: appOrigin };
	for (const headers of [
		{ Upgrade: "websocket" },
		{ ...upgrade, Origin: `${appOrigin}.example.test` },
		{ ...upgrade, Origin: `${appOrigin}/` },
	]) {
		const response = await partnerApp.request(liveURL, { headers }, env);
		assert.equal(response.status, 403);
	}
	const response = await partnerApp.request(
		liveURL,
		{ headers: { Origin: appOrigin } },
		env,
	);
	assert.equal(response.status, 426);
});

test("the partner live door forwards a verified session and sign-out closes it after revocation", async (t) => {
	const { db, setup, cleanup, connectionString } = copyTest();
	await setup();
	t.after(cleanup);
	await db.query(await readSchema("partner-auth.sql"));
	const userId = "00000000-0000-4000-8000-000000000001";
	await db.query(
		`begin;
		 select set_config('engine.job', 'old_system', true);
		 insert into next.party (id, kind, name) values ('${userId}', 'person', 'Example Partner');
		 insert into next.app_user (id, slug) values ('${userId}', 'joe');
		 insert into doctorcre_auth."user"
		 (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
		 values ('fixture', '${userId}', 'Example Partner', 'fixture@example.test', true, now(), now());
		 insert into doctorcre_auth.account
		 (id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
		 values ('fixture', 'fixture', 'google', 'fixture', now(), now());
		 commit;`,
	);
	const secret = randomBytes(32).toString("hex");
	const config = { appOrigin, connectionString, secret };
	const authBindings = {
		PARTNER_APP_ORIGIN: appOrigin,
		PARTNER_AUTH_DATABASE: { connectionString },
		PARTNER_AUTH_SECRET: secret,
	};
	const makeSession = async () => {
		const session = await withPartnerAuth(config, async ({ auth }) =>
			(await auth.$context).internalAdapter.createSession("fixture"),
		);
		const signature = createHmac("sha256", secret)
			.update(session.token)
			.digest("base64");
		const headers = new Headers({
			...upgrade,
			Cookie: `__Host-doctorcre_session=${encodeURIComponent(`${session.token}.${signature}`)}`,
		});
		const resolved = await withPartnerAuth(config, ({ resolveSession }) =>
			resolveSession({ origin: appOrigin, headers }),
		);
		assert.ok(resolved);
		return { session, headers, csrfToken: resolved.csrfToken };
	};
	const { session, headers, csrfToken } = await makeSession();
	const calls: Request[] = [];
	let revokedAtClose = false;
	const env = {
		...authBindings,
		LIVE_CHANNEL: {
			getByName(name: string) {
				assert.equal(name, "partners");
				return {
					async fetch(request: Request) {
						calls.push(request);
						if (request.method === "DELETE") {
							const revoked = await withPartnerAuth(
								config,
								({ resolveSession }) =>
									resolveSession({ origin: appOrigin, headers }),
							);
							revokedAtClose = revoked === null;
						}
						return new Response(null, { status: 204 });
					},
				};
			},
		},
	};
	const connect = (headers: HeadersInit) =>
		partnerApp.request(
			`${liveURL}?after=epoch%3A7&ignored=example`,
			{ headers },
			env,
		);
	assert.equal((await connect(upgrade)).status, 401);
	assert.equal(calls.length, 0);
	for (const [name, value] of [
		["x-live-user", "forged-user"],
		["x-live-session", "forged-session"],
		["x-live-expiry", "1"],
	] as const)
		headers.set(name, value);
	assert.equal((await connect(headers)).status, 204);
	const [connected] = calls;
	assert.ok(connected);
	const sessionHash = createHash("sha256").update(session.id).digest("hex");
	assert.equal(new URL(connected.url).search, "?after=epoch%3A7");
	assert.deepEqual(Object.fromEntries(connected.headers), {
		upgrade: "websocket",
		"x-live-user": userId,
		"x-live-session": sessionHash,
		"x-live-expiry": String(session.expiresAt.getTime()),
	});
	const signOut = (
		headers: Headers,
		csrfToken: string,
		bindings = authBindings,
	) => {
		const proof = new Headers(headers);
		proof.set("Sec-Fetch-Site", "same-origin");
		proof.set("x-carr-csrf", csrfToken);
		return partnerApp.request(
			`${appOrigin}/auth/signout`,
			{ method: "POST", headers: proof },
			bindings,
		);
	};
	assert.equal((await signOut(headers, "wrong-proof", env)).status, 403);
	assert.equal(calls.length, 1);
	const response = await signOut(headers, csrfToken, env);
	assert.equal(response.status, 303);
	assert.equal(revokedAtClose, true);
	assert.match(response.headers.get("Set-Cookie") ?? "", /Max-Age=0/);
	const closed = calls[1];
	assert.equal(closed?.method, "DELETE");
	assert.equal(closed?.headers.get("x-live-session"), sessionHash);
	assert.equal(
		closed?.headers.get("x-live-expiry"),
		String(session.expiresAt.getTime()),
	);
	assert.equal((await connect(headers)).status, 401);
	const another = await makeSession();
	assert.equal((await signOut(another.headers, another.csrfToken)).status, 303);
});
