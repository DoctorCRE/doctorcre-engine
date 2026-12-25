import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import pg from "pg";
import { answerNextSave, type NextSaveEnv } from "./next-door.ts";

const SECRET = "SELECT secret_token FROM example_save";
const VERB = "save-example-note";
const ROUTE = "/deals/:id/notes";
const REQUEST_PATH = "/deals/secret-deal-id/notes?token=secret-query";

function saveRouter() {
	const router = new Hono<NextSaveEnv>();
	router.post(ROUTE, (c) => {
		c.set("stamp", { user: "fixture-partner" });
		return answerNextSave(
			c,
			VERB,
			(body) => body,
			async () => ({ ok: true }),
		);
	});
	return router;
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

test("answerNextSave 503 database failure logs one engine_failure with matching header, body, verb and kind", async (t) => {
	const warnings = t.mock.method(console, "warn", () => {});
	const errors = t.mock.method(console, "error", () => {});
	const connect = t.mock.method(pg.Pool.prototype, "connect", async () => {
		throw Object.assign(new Error(SECRET), { code: "08006" });
	});
	const givenId = "283AC897-C1B6-4CBA-AEE5-196BC1150222";
	const response = await saveRouter().request(
		REQUEST_PATH,
		{
			method: "POST",
			headers: { "x-correlation-id": givenId },
			body: JSON.stringify({ note: "Example" }),
		},
		{
			DATABASE_WRITER: {
				connectionString: "postgres://example.test/fixture",
			},
		},
	);
	assert.equal(response.status, 503);
	assert.equal(connect.mock.callCount(), 1);
	const headerId = response.headers.get("x-correlation-id");
	assert.equal(headerId, givenId.toLowerCase());
	const text = await response.text();
	const forbidden = [SECRET, "secret-deal-id", "secret-query"];
	for (const value of forbidden) assert.ok(!text.includes(value), value);
	const body: unknown = JSON.parse(text);
	assert.deepEqual(body, {
		error: "database_unavailable",
		correlation_id: headerId,
		hint: "The operation failed. Quote the correlation_id when reporting it.",
		verb: VERB,
	});
	assert.equal(errors.mock.callCount(), 0);
	assertFailureLog(
		warnings.mock.calls,
		{
			correlation_id: headerId,
			status: 503,
			error: "database_unavailable",
			method: "POST",
			path: ROUTE,
			verb: VERB,
			kind: "08006",
		},
		forbidden,
	);
});

test("answerNextSave 503 when DATABASE_WRITER is absent logs one engine_failure with matching correlation_id", async (t) => {
	const warnings = t.mock.method(console, "warn", () => {});
	const errors = t.mock.method(console, "error", () => {});
	const response = await saveRouter().request(
		REQUEST_PATH,
		{
			method: "POST",
			headers: { "x-correlation-id": "not-a-uuid" },
			body: JSON.stringify({ note: "Example" }),
		},
		{},
	);
	assert.equal(response.status, 503);
	const headerId = response.headers.get("x-correlation-id");
	assert(typeof headerId === "string");
	assert.match(headerId, /^[\da-f-]{36}$/);
	const body: unknown = await response.json();
	assert.deepEqual(body, {
		error: "database_unavailable",
		correlation_id: headerId,
		hint: "The operation failed. Quote the correlation_id when reporting it.",
		verb: VERB,
	});
	assert.equal(errors.mock.callCount(), 0);
	assertFailureLog(
		warnings.mock.calls,
		{
			correlation_id: headerId,
			status: 503,
			error: "database_unavailable",
			method: "POST",
			path: ROUTE,
			verb: VERB,
			kind: "unknown",
		},
		["not-a-uuid", "secret-deal-id", "secret-query"],
	);
});

for (const [constraint, status, refusal] of [
	[
		"deal_origin_introduction_matches_referral",
		422,
		"invalid_introduction_citation",
	],
	["name_permission_ends_for_good", 409, "permission_ended"],
] as const)
	test(`answerNextSave names ${refusal} when ${constraint} refuses`, async (t) => {
		t.mock.method(pg.Pool.prototype, "connect", async () => {
			const error = new pg.DatabaseError(SECRET, SECRET.length, "error");
			error.code = "23514";
			error.constraint = constraint;
			throw error;
		});
		const response = await saveRouter().request(
			REQUEST_PATH,
			{ method: "POST", body: JSON.stringify({ note: "Example" }) },
			{
				DATABASE_WRITER: {
					connectionString: "postgres://example.test/fixture",
				},
			},
		);
		assert.equal(response.status, status);
		assert.partialDeepStrictEqual(await response.json(), { error: refusal });
	});

test("answerNextSave 422 constraint refusal keeps one save failed warning and emits no engine_failure", async (t) => {
	const warnings = t.mock.method(console, "warn", () => {});
	const errors = t.mock.method(console, "error", () => {});
	t.mock.method(pg.Pool.prototype, "connect", async () => {
		const error = new pg.DatabaseError(SECRET, SECRET.length, "error");
		error.code = "23503";
		error.constraint = "example_note_deal_fkey";
		throw error;
	});
	const response = await saveRouter().request(
		REQUEST_PATH,
		{
			method: "POST",
			body: JSON.stringify({ note: "Example" }),
		},
		{
			DATABASE_WRITER: {
				connectionString: "postgres://example.test/fixture",
			},
		},
	);
	assert.equal(response.status, 422);
	const headerId = response.headers.get("x-correlation-id");
	assert(typeof headerId === "string");
	assert.match(headerId, /^[\da-f-]{36}$/);
	const body: unknown = await response.json();
	assert.deepEqual(body, {
		error: "database_refused_the_statement",
		correlation_id: headerId,
		hint: "The operation could not be completed. Quote the correlation_id when reporting it.",
		rule: "example_note_deal_fkey",
	});
	assert.equal(errors.mock.callCount(), 0);
	assert.deepEqual(
		warnings.mock.calls.map((call) => call.arguments),
		[["save failed:", headerId, "23503"]],
	);
});
