import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import { browserFailures } from "./browser-failures.ts";
import type { PartnerSessionEnv } from "./partner-session.ts";

type TestBindings = { CF_VERSION_METADATA?: { id: string; tag?: string } };

function signedInRouter() {
	const router = new Hono<
		PartnerSessionEnv & {
			Bindings: PartnerSessionEnv["Bindings"] & TestBindings;
		}
	>();
	router.use("*", async (c, next) => {
		c.set("partner", { slug: "joe", display: "Joe" });
		await next();
	});
	return router.route("/api/engine", browserFailures);
}

const report = (body: unknown, env?: TestBindings) =>
	signedInRouter().request(
		"https://app.example.test/api/engine/browser-failures",
		{
			method: "POST",
			headers: {
				"content-type": "application/json",
				cookie: "__Host-doctorcre_session=secret-cookie",
			},
			body: typeof body === "string" ? body : JSON.stringify(body),
		},
		env,
	);

test("a safe browser failure logs one structured line with only its safe fields", async (t) => {
	const warnings = t.mock.method(console, "warn", () => {});
	const response = await report(
		{
			kind: "boundary",
			name: "TypeError",
			area: "date-reminder-settings",
			route: "/settings",
			status: 503,
		},
		{
			CF_VERSION_METADATA: {
				id: "01234567-89ab-4def-8123-456789abcdef",
				tag: "production-cec543e31115",
			},
		},
	);

	assert.equal(response.status, 204);
	assert.equal(await response.text(), "");
	assert.equal(warnings.mock.callCount(), 1);
	const [line] = warnings.mock.calls[0]?.arguments ?? [];
	assert.equal(typeof line, "string");
	assert.doesNotMatch(String(line), /secret-cookie/);
	assert.deepEqual(JSON.parse(String(line)), {
		event: "browser_failure",
		partner: "joe",
		kind: "boundary",
		name: "TypeError",
		area: "date-reminder-settings",
		route: "/settings",
		status: 503,
		release: "production-cec543e31115",
	});
});

test("a minimal runtime failure needs only kind, name and route", async (t) => {
	const warnings = t.mock.method(console, "warn", () => {});
	const response = await report({
		kind: "runtime",
		name: "Error",
		route: "/",
	});

	assert.equal(response.status, 204);
	assert.deepEqual(JSON.parse(String(warnings.mock.calls[0]?.arguments[0])), {
		event: "browser_failure",
		partner: "joe",
		kind: "runtime",
		name: "Error",
		route: "/",
	});
});

for (const [label, metadata, expectedRelease] of [
	[
		"prefers CF_VERSION_METADATA.tag over id",
		{
			id: "01234567-89ab-4def-8123-456789abcdef",
			tag: "production-cec543e31115",
		},
		"production-cec543e31115",
	],
	[
		"falls back to CF_VERSION_METADATA.id when tag is omitted",
		{ id: "01234567-89ab-4def-8123-456789abcdef" },
		"01234567-89ab-4def-8123-456789abcdef",
	],
	[
		"falls back to CF_VERSION_METADATA.id when tag is blank",
		{ id: "01234567-89ab-4def-8123-456789abcdef", tag: " \t" },
		"01234567-89ab-4def-8123-456789abcdef",
	],
	["omits release when CF_VERSION_METADATA is unset", undefined, undefined],
] as const) {
	test(`stamps release from server metadata: ${label}`, async (t) => {
		const warnings = t.mock.method(console, "warn", () => {});
		const response = await report(
			{
				kind: "runtime",
				name: "Error",
				route: "/deals",
			},
			metadata ? { CF_VERSION_METADATA: metadata } : undefined,
		);

		assert.equal(response.status, 204);
		const logged = JSON.parse(String(warnings.mock.calls[0]?.arguments[0]));
		if (expectedRelease === undefined) {
			assert.equal("release" in logged, false);
		} else {
			assert.equal(logged.release, expectedRelease);
		}
	});
}

for (const [label, body] of [
	[
		"an unknown field",
		{
			kind: "app",
			name: "Error",
			route: "/deals",
			message: "Synthetic Client 555-0100",
		},
	],
	[
		"an unknown error name",
		{ kind: "app", name: "LeakyRecordError", route: "/deals" },
	],
	[
		"a free-text area",
		{
			kind: "app",
			name: "Error",
			route: "/deals",
			area: "Could not save Synthetic Client",
		},
	],
	[
		"a route with a query",
		{ kind: "runtime", name: "Error", route: "/deals?deal=secret" },
	],
	[
		"a nested route",
		{
			kind: "runtime",
			name: "Error",
			route: "/deals/00000000-0000-4000-8000-000000000001",
		},
	],
	[
		"a record ID as the route",
		{
			kind: "runtime",
			name: "Error",
			route: "/00000000-0000-4000-8000-000000000001",
		},
	],
	[
		"a record ID as the area",
		{
			kind: "boundary",
			name: "Error",
			route: "/deals",
			area: "00000000-0000-4000-8000-000000000001",
		},
	],
	[
		"an area that embeds a record ID",
		{
			kind: "app",
			name: "Error",
			route: "/deals",
			area: "load-deal-00000000000040008000000000000001",
		},
	],
	[
		"a prefixed record ID as the route",
		{ kind: "runtime", name: "Error", route: "/d-1a2b3c4d" },
	],
	[
		"a long number as the area",
		{ kind: "app", name: "Error", route: "/deals", area: "deal-1234567" },
	],
	[
		"an oversized route",
		{ kind: "runtime", name: "Error", route: `/${"a".repeat(41)}` },
	],
	[
		"an out-of-range status",
		{ kind: "app", name: "Error", route: "/deals", status: 99 },
	],
	[
		"a fractional status",
		{ kind: "app", name: "Error", route: "/deals", status: 404.5 },
	],
	["an unknown kind", { kind: "console", name: "Error", route: "/deals" }],
	["a missing route", { kind: "runtime", name: "Error" }],
	[
		"an embedded prefixed record ID in the area",
		{
			kind: "app",
			name: "Error",
			route: "/deals",
			area: "could-not-load-d-1a2b3c-details",
		},
	],
	[
		"an unrecognized area label",
		{ kind: "app", name: "Error", route: "/deals", area: "unknown-area-slug" },
	],
	[
		"an unrecognized route",
		{ kind: "runtime", name: "Error", route: "/unknown-screen" },
	],
	[
		"a client-supplied deal UUID as release",
		{
			kind: "runtime",
			name: "Error",
			route: "/deals",
			release: "00000000-0000-4000-8000-000000000001",
		},
	],
	[
		"a client-supplied release tag",
		{
			kind: "runtime",
			name: "Error",
			route: "/deals",
			release: "production-cec543e31115",
		},
	],
	[
		"a client-supplied commit SHA as release",
		{
			kind: "runtime",
			name: "Error",
			route: "/deals",
			release: "0123456789abcdef0123456789abcdef01234567",
		},
	],
	[
		"a record-derived release slug",
		{
			kind: "runtime",
			name: "Error",
			route: "/deals",
			release: "acme-clinic-lease",
		},
	],
	["malformed JSON", "{not json"],
] as const) {
	test(`refuses ${label} with 400 and logs nothing`, async (t) => {
		const warnings = t.mock.method(console, "warn", () => {});
		const response = await report(body, {
			CF_VERSION_METADATA: { id: "server-version", tag: "production-server" },
		});

		assert.equal(response.status, 400);
		assert.doesNotMatch(
			await response.text(),
			/Synthetic Client|555-0100|secret/,
		);
		assert.equal(warnings.mock.callCount(), 0);
	});
}
