import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import { connectPartnerTab } from "./live/routes.ts";
import type { PartnerSession } from "./partner-auth.ts";
import {
	type PartnerSessionEnv,
	partnerRevokeOtherSessions,
	partnerRevokeSession,
	partnerSessions,
	partnerSignOut,
	requirePartnerSession,
} from "./partner-session.ts";

const SECRET = "SELECT secret_token FROM example_session";
const SECRET_COOKIE = "__Host-doctorcre_session=secret-fixture-cookie";

const fixtureSession: PartnerSession = {
	id: "session-fixture-1",
	appUserId: "00000000-0000-4000-8000-000000000001",
	actor: { slug: "fixture-partner", display: "Fixture Partner" },
	csrfToken: "fixture-csrf-token",
	expiresAt: new Date("2030-01-01T00:00:00.000Z"),
	googleAuthenticatedAt: new Date("2029-12-31T23:55:00.000Z"),
	lastSeenAt: null,
	readOnly: false,
};

function brokenSessionEnv(error: unknown): PartnerSessionEnv["Bindings"] {
	return {
		PARTNER_APP_ORIGIN: "https://app.example.test",
		PARTNER_AUTH_SECRET: "fixture-secret",
		get PARTNER_AUTH_DATABASE(): { connectionString: string } {
			throw error;
		},
	};
}

function assertFailureLog(
	calls: readonly { arguments: unknown[] }[],
	expected: Record<string, unknown>,
	forbidden: readonly string[],
) {
	assert.equal(calls.length, 1);
	const [call] = calls;
	assert(call);
	assert.equal(call.arguments.length, 1);
	const [line] = call.arguments;
	assert(typeof line === "string");
	for (const value of forbidden) assert.ok(!line.includes(value), value);
	assert.deepEqual(JSON.parse(line), { event: "engine_failure", ...expected });
}

async function assertInternalError503(
	response: Response,
	forbidden: readonly string[],
) {
	assert.equal(response.status, 503);
	assert.equal(response.headers.get("Cache-Control"), "no-store");
	const text = await response.text();
	for (const value of forbidden) assert.ok(!text.includes(value), value);
	const body: unknown = JSON.parse(text);
	assert(body && typeof body === "object" && "correlation_id" in body);
	const correlation_id = body.correlation_id;
	assert(typeof correlation_id === "string");
	assert.match(correlation_id, /^[\da-f-]{36}$/);
	assert.deepEqual(body, { error: "internal_error", correlation_id });
	return correlation_id;
}

function partnerSessionRouter() {
	const router = new Hono<PartnerSessionEnv>();
	router.use("/api/engine/*", requirePartnerSession);
	router.get("/api/engine/whoami", (c) => c.json({ ok: true }));
	router.use("/auth/*", async (c, next) => {
		c.set("partner", fixtureSession.actor);
		c.set("partnerSession", fixtureSession);
		await next();
	});
	router.get("/auth/sessions", partnerSessions);
	router.post("/auth/sessions/:id/revoke", partnerRevokeSession);
	router.post("/auth/sessions/revoke-others", partnerRevokeOtherSessions);
	router.post("/auth/signout", partnerSignOut);
	return router;
}

for (const { method, requestPath, routePattern, verb } of [
	{
		method: "GET",
		requestPath: "/api/engine/whoami?token=secret-query",
		routePattern: "/api/engine/*",
		verb: "partner-session",
	},
	{
		method: "GET",
		requestPath: "/auth/sessions?token=secret-query",
		routePattern: "/auth/sessions",
		verb: "partner-sessions",
	},
	{
		method: "POST",
		requestPath: "/auth/sessions/secret-session-id/revoke?token=secret-query",
		routePattern: "/auth/sessions/:id/revoke",
		verb: "partner-revoke-session",
	},
	{
		method: "POST",
		requestPath: "/auth/sessions/revoke-others?token=secret-query",
		routePattern: "/auth/sessions/revoke-others",
		verb: "partner-revoke-other-sessions",
	},
	{
		method: "POST",
		requestPath: "/auth/signout?token=secret-query",
		routePattern: "/auth/signout",
		verb: "partner-sign-out",
	},
] as const) {
	test(`${verb} 503 logs one engine_failure with matching correlation_id and safe kind`, async (t) => {
		const warnings = t.mock.method(console, "warn", () => {});
		const errors = t.mock.method(console, "error", () => {});
		const thrown = Object.assign(new Error(SECRET), { code: "08006" });
		const router = partnerSessionRouter();
		const response = await router.request(
			`https://app.example.test${requestPath}`,
			{ method, headers: { Cookie: SECRET_COOKIE } },
			brokenSessionEnv(thrown),
		);
		const forbidden = [
			SECRET,
			"secret-fixture-cookie",
			"secret-query",
			"secret-session-id",
		];
		const correlation_id = await assertInternalError503(response, forbidden);
		if (verb === "partner-sign-out")
			assert.equal(response.headers.get("Set-Cookie"), null);
		assert.equal(errors.mock.callCount(), 0);
		assertFailureLog(
			warnings.mock.calls,
			{
				correlation_id,
				status: 503,
				error: "internal_error",
				method,
				path: routePattern,
				verb,
				kind: "08006",
			},
			forbidden,
		);
	});
}

test("requirePartnerSession 503 falls back to Error kind when session config is missing", async (t) => {
	const warnings = t.mock.method(console, "warn", () => {});
	const errors = t.mock.method(console, "error", () => {});
	const router = new Hono<PartnerSessionEnv>().get(
		"/auth/session",
		requirePartnerSession,
		(c) => c.json({ ok: true }),
	);
	const response = await router.request(
		"https://app.example.test/auth/session",
		{ headers: { Cookie: SECRET_COOKIE } },
		{},
	);
	const correlation_id = await assertInternalError503(response, [
		"secret-fixture-cookie",
	]);
	assert.equal(errors.mock.callCount(), 0);
	assertFailureLog(
		warnings.mock.calls,
		{
			correlation_id,
			status: 503,
			error: "internal_error",
			method: "GET",
			path: "/auth/session",
			verb: "partner-session",
			kind: "Error",
		},
		["secret-fixture-cookie"],
	);
});

test("connectPartnerTab 503 logs one engine_failure when LIVE_CHANNEL is absent", async (t) => {
	const warnings = t.mock.method(console, "warn", () => {});
	const errors = t.mock.method(console, "error", () => {});
	const router = new Hono<PartnerSessionEnv>().get(
		"/api/engine/live",
		connectPartnerTab,
	);
	const response = await router.request(
		"https://app.example.test/api/engine/live?token=secret-query",
		{ headers: { Cookie: SECRET_COOKIE } },
		{},
	);
	const forbidden = ["secret-fixture-cookie", "secret-query"];
	const correlation_id = await assertInternalError503(response, forbidden);
	assert.equal(errors.mock.callCount(), 0);
	assertFailureLog(
		warnings.mock.calls,
		{
			correlation_id,
			status: 503,
			error: "internal_error",
			method: "GET",
			path: "/api/engine/live",
			verb: "live-channel",
			kind: "LiveChannelUnavailable",
		},
		forbidden,
	);
});

test("requirePartnerSession 503 normalizes wildcard route to unmatched", async (t) => {
	const warnings = t.mock.method(console, "warn", () => {});
	const router = new Hono<PartnerSessionEnv>().all("*", requirePartnerSession);
	const response = await router.request(
		"https://app.example.test/secret-path?token=secret-query",
		{},
		{},
	);
	const forbidden = ["secret-path", "secret-query"];
	const correlation_id = await assertInternalError503(response, forbidden);
	assertFailureLog(
		warnings.mock.calls,
		{
			correlation_id,
			status: 503,
			error: "internal_error",
			method: "GET",
			path: "unmatched",
			verb: "partner-session",
			kind: "Error",
		},
		forbidden,
	);
});
