import assert from "node:assert/strict";
import { test } from "node:test";
import app, { partnerApi, partnerApp } from "./worker.ts";

function brokenBinding(): never {
	throw new TypeError("SELECT private_note FROM example_deal");
}

for (const { router, pathname, path, env } of [
	{
		router: app,
		pathname: "/health",
		path: "/health",
		env: {
			get CF_VERSION_METADATA() {
				return brokenBinding();
			},
		},
	},
	{
		router: app,
		pathname: "/go/abc1234",
		path: "/go/:code",
		env: {
			get DATABASE_WRITER() {
				return brokenBinding();
			},
		},
	},
	{
		router: partnerApp,
		pathname: "/auth/login",
		path: "/auth/login",
		env: {
			get PARTNER_APP_ORIGIN() {
				return brokenBinding();
			},
		},
	},
	{
		router: partnerApi,
		pathname: "/api/engine/whoami",
		path: "/api/engine/*",
		env: {},
	},
]) {
	test(`an uncaught failure at ${pathname} returns and logs the same reference`, async (t) => {
		const warnings = t.mock.method(console, "warn", () => {});
		const errors = t.mock.method(console, "error", () => {});
		const response = await router.request(
			`${pathname}?token=secret&name=Example`,
			{ headers: { Cookie: "__Host-example_session=made-up-session" } },
			env,
		);
		assert.equal(response.status, 500);
		assert.equal(response.headers.get("Cache-Control"), "no-store");
		assert.match(
			response.headers.get("Content-Type") ?? "",
			/^application\/json\b/,
		);
		const body = await response.json();
		assert(body && typeof body === "object" && "correlation_id" in body);
		const { correlation_id } = body;
		assert(typeof correlation_id === "string");
		assert.match(correlation_id, /^[\da-f-]{36}$/);
		const error = "unhandled_verb_failure";
		assert.deepEqual(body, {
			error,
			correlation_id,
			hint: "The operation failed. Quote the correlation_id when reporting it.",
		});
		assert.equal(errors.mock.callCount(), 0);
		assert.equal(warnings.mock.callCount(), 1);
		const [call] = warnings.mock.calls;
		assert(call);
		assert.equal(call.arguments.length, 1);
		const [line] = call.arguments;
		assert(typeof line === "string");
		assert.deepEqual(JSON.parse(line), {
			event: "engine_failure",
			correlation_id,
			status: 500,
			error,
			method: "GET",
			path,
			kind: "TypeError",
		});
	});
}

test("an unknown path answers the old not-found body", async () => {
	const res = await app.request("/nope");
	assert.deepEqual(
		[res.status, await res.text()],
		[404, '{"error":"not_found"}'],
	);
});

test("Doc link accepts request bodies up to 512 KiB before authentication", async (t) => {
	const warnings = t.mock.method(console, "warn", () => {});
	const errors = t.mock.method(console, "error", () => {});
	for (const [bytes, status] of [
		[65_537, 401],
		[524_288, 401],
		[524_289, 413],
	] as const) {
		const response = await app.request("/api/engine/doc/link/claim", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify("a".repeat(bytes - 2)),
		});
		assert.equal(response.status, status, `${bytes} bytes`);
		if (status === 413) {
			assert.equal(await response.text(), "");
			assert.equal(response.headers.get("Cache-Control"), "no-store");
		}
	}
	assert.equal(warnings.mock.callCount(), 0);
	assert.equal(errors.mock.callCount(), 0);
});

const ORIGIN = "https://app.example.test";
const ask = (path: string, method = "GET", env: object = {}) =>
	app.request(
		`${ORIGIN}/api/engine/${path}`,
		{ method, headers: { Cookie: "__Host-dealroom_session=made-up-session" } },
		env,
	);

test("public partner routes refuse requests", async () => {
	for (const path of ["whoami", "%63lients", "knowledge/workflow-overrides"]) {
		const response = await ask(path);
		assert.equal(response.status, 401, path);
		assert.deepEqual(await response.json(), {
			error: "unauthorized",
			state: "sign_in_required",
		});
	}
});

test("the retired comparison route no longer consults Access or CARR", async () => {
	const response = await app.request("/compare/joe/old/mcp/example");
	assert.equal(response.status, 404);
});

test("a legacy cookie cannot reach the public partner API", async () => {
	let lookups = 0;
	const response = await ask("whoami", "GET", {
		CARR: {
			fetch: async () => {
				lookups++;
				return Response.json({
					actor: { slug: "joe", display: "Joe" },
					csrf_token: "example",
				});
			},
		},
	});
	assert.equal(response.status, 401);
	assert.equal(response.headers.get("Cache-Control"), "no-store");
	assert.equal(lookups, 0);
});
