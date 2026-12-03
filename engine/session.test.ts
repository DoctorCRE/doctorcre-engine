import assert from "node:assert/strict";
import { test } from "node:test";
import { hasWriteProof } from "./session.ts";

test("safe methods need no write proof and mutations require the app origin, fetch site and CSRF token", async () => {
	const origin = "https://app.example.test";
	const token = "example-token";
	const headers = {
		origin,
		"sec-fetch-site": "same-origin",
		"x-carr-csrf": token,
	};
	for (const method of ["GET", "HEAD"])
		assert.equal(
			await hasWriteProof(new Request(origin, { method }), origin, token),
			true,
		);
	for (const [changed, expected] of [
		[{}, true],
		[{ origin: "https://elsewhere.example.test" }, false],
		[{ "sec-fetch-site": "same-site" }, false],
		[{ "x-carr-csrf": "a-different-token" }, false],
		[{ "x-carr-csrf": "" }, false],
	] as const) {
		const request = new Request(origin, {
			method: "POST",
			headers: { ...headers, ...changed },
		});
		assert.equal(await hasWriteProof(request, origin, token), expected);
	}
});
