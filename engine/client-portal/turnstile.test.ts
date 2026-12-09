import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyTurnstile } from "./turnstile.ts";

const hostname = "go.example.test";
const input = {
	secret: "fixture-secret",
	token: "fixture-token",
	ip: "192.0.2.41",
	hostname,
	nonce: "fixture-nonce",
};
const proof = {
	success: true,
	hostname,
	action: "marketing_inquiry",
	cdata: "fixture-nonce",
};

function siteverify(answer: Response) {
	return async (_url: Parameters<typeof fetch>[0], _init?: RequestInit) =>
		answer.clone();
}

test("Turnstile checks success, hostname, action and cdata with a five-second deadline", async (t) => {
	const timeout = t.mock.method(AbortSignal, "timeout");
	const send = t.mock.fn(siteverify(Response.json(proof)));
	const idempotencyKey = "00000000-0000-4000-8000-000000000777";
	assert.equal(
		await verifyTurnstile(
			{ ...input, action: "marketing_inquiry", idempotencyKey },
			send,
		),
		true,
	);
	assert.deepEqual(
		timeout.mock.calls.map(({ arguments: args }) => args),
		[[5_000]],
	);
	const [url, init] = send.mock.calls[0]?.arguments ?? [];
	assert.equal(
		url,
		"https://challenges.cloudflare.com/turnstile/v0/siteverify",
	);
	const body = new URLSearchParams(String(init?.body));
	assert.deepEqual(
		[
			body.get("secret"),
			body.get("response"),
			body.get("remoteip"),
			body.get("idempotency_key"),
		],
		["fixture-secret", "fixture-token", "192.0.2.41", idempotencyKey],
	);
	assert.equal(init?.signal, timeout.mock.calls[0]?.result);
});

test("Turnstile refuses any proof that differs from the expected widget", async (t) => {
	t.mock.method(console, "warn", () => {});
	const refused = [
		{ ...proof, success: false },
		{ ...proof, hostname: "client.example.test" },
		{ ...proof, action: "portal_magic_link" },
		{ ...proof, cdata: "other-nonce" },
		{ ...proof, action: undefined },
	];
	for (const answer of refused)
		assert.equal(
			await verifyTurnstile(
				{ ...input, action: "marketing_inquiry" },
				siteverify(Response.json(answer)),
			),
			false,
			JSON.stringify(answer),
		);
	assert.equal(
		await verifyTurnstile(
			{ ...input, action: "marketing_inquiry" },
			siteverify(Response.json(proof, { status: 500 })),
		),
		false,
	);
	assert.equal(
		await verifyTurnstile(
			{ ...input, action: "marketing_inquiry" },
			siteverify(new Response("not json")),
		),
		false,
	);
});

test("Turnstile keeps the portal's sign-in action when none is named", async () => {
	const portal = { ...proof, action: "portal_magic_link" };
	assert.equal(
		await verifyTurnstile(input, siteverify(Response.json(portal))),
		true,
	);
	assert.equal(
		await verifyTurnstile(input, siteverify(Response.json(proof))),
		false,
	);
});
