import assert from "node:assert/strict";
import { test } from "node:test";
import { readForm } from "./session.ts";

const form = (body: string) =>
	new Request("https://portal.example.test/", {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body,
	});

test("portal forms refuse repeated fields and still accept single values", async () => {
	assert.equal(await readForm(form("nonce=example&nonce=other")), undefined);
	assert.equal(
		(await readForm(form("nonce=example")))?.get("nonce"),
		"example",
	);
});

test("portal form parsing surfaces unexpected body read failures", async (t) => {
	const request = form("nonce=example");
	const failure = new Error("body stream failed");
	t.mock.method(request, "formData", async () => {
		throw failure;
	});
	await assert.rejects(readForm(request), failure);
});
