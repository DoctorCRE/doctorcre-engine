import assert from "node:assert/strict";
import { test } from "node:test";
import app from "./worker.ts";

test("an unknown path answers the old not-found body", async () => {
	const res = await app.request("/nope");
	assert.deepEqual(
		[res.status, await res.text()],
		[404, '{"error":"not_found"}'],
	);
});

test("Doc link accepts request bodies up to 512 KiB before authentication", async () => {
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
	}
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
