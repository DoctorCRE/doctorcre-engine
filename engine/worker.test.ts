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
const signedIn = {
	CARR: {
		fetch: async () =>
			Response.json({
				actor: { slug: "joe", display: "Example Partner" },
				csrf_token: "made-up-csrf",
			}),
	},
};
const ask = (path: string, method = "GET", env: object = signedIn) =>
	app.request(
		`${ORIGIN}/api/engine/${path}`,
		{
			method,
			headers: {
				Cookie: "__Host-dealroom_session=made-up-session",
				Origin: ORIGIN,
				"Sec-Fetch-Site": "same-origin",
				"x-carr-csrf": "made-up-csrf",
			},
		},
		env,
	);

test("the former presence route returns not found", async () => {
	const response = await ask("presence", "POST");
	assert.deepEqual(
		[response.status, await response.json()],
		[404, { error: "not_found" }],
	);
});

test("the workflow saves run behind the partner session", async () => {
	const deal = "00000000-0000-4000-8000-000000000001";
	for (const path of [
		`deals/${deal}/workflow/todos/example/skip`,
		`deals/${deal}/workflow/todos/example/complete`,
		`deals/${deal}/workflow/todos/example/reopen`,
		"knowledge/workflow-overrides",
	]) {
		const signedOut = await ask(path, "POST", {
			CARR: { fetch: async () => new Response(null, { status: 401 }) },
		});
		assert.equal(signedOut.status, 401, path);
		const signedIn = await ask(path, "POST");
		assert.equal(signedIn.status, 400, path);
	}
});

test("the former vendor market route returns not found", async () => {
	const response = await ask("vendor-markets?market=%3C%2Fmarket%3E");
	assert.deepEqual(
		[response.status, await response.json()],
		[404, { error: "not_found" }],
	);
});

test("the former Today and meeting prep routes return not found", async () => {
	for (const path of [
		"today-triage?unknown=value",
		"calendar-meeting-prep?unknown=value",
	]) {
		const response = await ask(path);
		assert.deepEqual(
			[response.status, await response.json()],
			[404, { error: "not_found" }],
			path,
		);
	}
});

// The old door matched the raw path, so an encoded address served nothing.
test("a percent-encoded address answers the old not-found body", async () => {
	const uuid = "00000000-0000-4000-8000-000000000001";
	for (const [method, path] of [
		["GET", "%63lients"],
		["GET", `clients/${uuid.slice(0, -1)}%31`],
		["GET", `%76endors/${uuid}`],
		["GET", "%72elationships"],
		["GET", "%64eals"],
		["GET", "deals%2FExample"],
		["GET", "%64eals/Example%20Deal"],
		["GET", "pipeline/%63hanges"],
		["GET", "%66ind?query=Example"],
		["POST", "pre%73ence"],
	] as const) {
		const response = await ask(path, method);
		assert.deepEqual(
			[response.status, await response.text()],
			[404, '{"error":"not_found"}'],
			`${method} ${path}`,
		);
	}
});

test("a signed-out encoded address is refused before its path is checked", async () => {
	const response = await ask("%63lients", "GET", {
		CARR: { fetch: async () => new Response(null, { status: 401 }) },
	});
	assert.deepEqual(await response.json(), {
		error: "unauthorized",
		state: "sign_in_required",
	});
});
