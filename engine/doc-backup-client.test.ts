import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath, URL } from "node:url";
import { createTestHarness } from "wrangler";
import { askDocBackup } from "./doc-backup-client.ts";

const inputSchema = { type: "object" as const };
const readSchema = {
	type: "object" as const,
	properties: { source: { type: "string" } },
	required: ["source"],
	additionalProperties: false,
};
const request = {
	apiKey: "fake-key",
	model: "claude-sonnet-5-5",
	system: "You are Doc.",
	messages: [{ role: "user", content: "Find the record." }] as const,
	tools: [
		{
			name: "read",
			description: "Read a synthetic record.",
			inputSchema: readSchema,
		},
		{ name: "find", inputSchema },
		{ name: "propose_save", inputSchema },
	],
	timeoutMs: 30_000,
	runTool: () => {
		throw new Error("Unexpected tool call");
	},
};
const answer = { type: "text", text: "I found it." };
const answered = { kind: "answer", text: answer.text, toolCalls: [] };
const thinking = {
	type: "thinking",
	thinking: "I should check the records.",
	signature: "synthetic-opaque-signature",
};
const use = {
	type: "tool_use",
	id: "toolu_find",
	name: "find",
	input: { query: "Example" },
};
const failure = (reason: string) => ({ kind: "failed", reason });
const expectedPayload = {
	model: request.model,
	system: [
		{
			type: "text",
			text: request.system,
			cache_control: { type: "ephemeral" },
		},
	],
	messages: request.messages,
	max_tokens: 4096,
	tools: [
		{
			name: "read",
			description: "Read a synthetic record.",
			input_schema: readSchema,
		},
		{ name: "find", input_schema: inputSchema },
		{
			name: "propose_save",
			input_schema: inputSchema,
			cache_control: { type: "ephemeral" },
		},
	],
};

function message(
	content: unknown[],
	stop_reason = "end_turn",
	tokens = 20,
	usage = {},
) {
	return Response.json({
		type: "message",
		role: "assistant",
		stop_reason,
		content,
		usage: { output_tokens: tokens, ...usage },
	});
}

function endpoint(...responses: Response[]) {
	const requests: unknown[] = [];
	const fetch: typeof globalThis.fetch = async (input, init) => {
		const outgoing = new Request(input, init);
		assert.equal(outgoing.url, "https://api.anthropic.com/v1/messages");
		assert.equal(outgoing.method, "POST");
		assert.equal(
			outgoing.headers.get("authorization"),
			`Bearer ${request.apiKey}`,
		);
		requests.push(await outgoing.json());
		const response = responses.shift();
		assert.ok(response, "Unexpected API request");
		return response;
	};
	return {
		fetch,
		requests,
		ask: (
			runTool: Parameters<typeof askDocBackup>[0]["runTool"] = request.runTool,
		) => askDocBackup({ ...request, fetch, runTool }),
	};
}

function observations(t: TestContext) {
	const log = t.mock.method(console, "info", () => {});
	return () =>
		log.mock.calls.map(({ arguments: args }) => {
			assert.equal(args.length, 1);
			const { correlation_id, elapsed_ms, ...data } = JSON.parse(args[0]);
			assert.match(correlation_id, /^[a-f0-9-]{36}$/);
			assert.ok(Number.isSafeInteger(elapsed_ms) && elapsed_ms >= 0);
			return { correlation_id, data };
		});
}

const observation = {
	event: "doc_usage",
	mode: "backup",
	provider: "claude",
	model: request.model,
	job: "chat",
	round: 1,
	outcome: "ok",
	input_tokens: null,
	cache_read_input_tokens: null,
	cache_creation_input_tokens: null,
	output_tokens: null,
};

test("backup reports only disjoint usage per HTTP round and starts a new exchange for a correction", async (t) => {
	const logs = observations(t);
	const usage = {
		input_tokens: 13,
		cache_read_input_tokens: 29,
		cache_creation_input_tokens: 7,
	};
	const second = { ...use, id: "toolu_second" };
	const { ask, fetch, requests } = endpoint(
		message([thinking, use], "tool_use", 100, {
			...usage,
			reasoning_tokens: 25,
			extra: "private",
		}),
		message([second], "tool_use", 61, {
			input_tokens: 5,
			cache_read_input_tokens: 0,
		}),
		message([answer], "end_turn", 42),
		message([answer], "end_turn", 17, usage),
	);
	assert.deepEqual(await ask(() => ({ content: [] })), {
		...answered,
		toolCalls: [use, second].map(({ id, name, input }) => ({
			id,
			name,
			arguments: input,
		})),
	});
	assert.deepEqual(
		await askDocBackup({
			...request,
			fetch,
			messages: [
				{ role: "user", content: JSON.stringify({ correction: { answer } }) },
			],
		}),
		answered,
	);
	assert.deepEqual(
		requests.map((body) => {
			assert.ok(body && typeof body === "object" && "max_tokens" in body);
			return body.max_tokens;
		}),
		[4096, 3996, 3935, 4096],
	);
	assert.ok(
		JSON.stringify(requests[2]).includes(JSON.stringify([thinking, use])),
	);
	const rows = logs();
	const total = (key: keyof typeof usage | "output_tokens") =>
		rows.reduce((sum, { data }) => sum + (data[key] ?? 0), 0);
	assert.deepEqual(
		[
			total("input_tokens"),
			total("cache_read_input_tokens"),
			total("cache_creation_input_tokens"),
			total("output_tokens"),
		],
		[31, 58, 14, 220],
	);
	assert.deepEqual(
		rows.map((row) => row.data),
		[
			{ ...observation, ...usage, output_tokens: 100 },
			{
				...observation,
				round: 2,
				input_tokens: 5,
				cache_read_input_tokens: 0,
				output_tokens: 61,
			},
			{ ...observation, round: 3, output_tokens: 42 },
			{ ...observation, ...usage, output_tokens: 17 },
		],
	);
	assert.equal(
		new Set(rows.slice(0, 3).map((row) => row.correlation_id)).size,
		1,
	);
	assert.notEqual(rows[0]?.correlation_id, rows[3]?.correlation_id);
});

test("backup reports bounded failures even without usage or a valid response", async (t) => {
	const logs = observations(t);
	const { fetch } = endpoint(
		Response.json(
			{
				error: {
					type: "invalid_request_error",
					message:
						"Your credit balance is too low to access the Anthropic API. private",
				},
			},
			{ status: 400 },
		),
		Response.json(
			{ error: { message: "private" }, usage: { input_tokens: 3 } },
			{ status: 429 },
		),
		new Response("private", { status: 408 }),
		new Response("private", { status: 503 }),
		Response.json({
			role: "assistant",
			content: [answer],
			usage: { input_tokens: 5 },
		}),
	);
	for (const expected of [
		{ kind: "credits_exhausted", beforeTools: true },
		failure("Claude returned HTTP 429"),
		failure("Claude returned HTTP 408"),
		failure("Claude returned HTTP 503"),
		failure("Malformed Claude response"),
	]) {
		assert.deepEqual(
			await askDocBackup({
				...request,
				fetch,
				tools: [],
				model: "/private/model",
			}),
			expected,
		);
	}
	const failed = { ...observation, job: "judgment", model: null };
	assert.deepEqual(
		logs().map((row) => row.data),
		[
			{ ...failed, outcome: "credit_exhausted" },
			{ ...failed, outcome: "rate_limited", input_tokens: 3 },
			{ ...failed, outcome: "timeout" },
			{ ...failed, outcome: "http_error" },
			{ ...failed, outcome: "invalid_response", input_tokens: 5 },
		],
	);
});

test("backup reports fetch failures by transport outcome", async (t) => {
	const logs = observations(t);
	for (const error of [
		new TypeError("Network unavailable"),
		new DOMException("Fetch cancelled", "AbortError"),
		new DOMException("Fetch timed out", "TimeoutError"),
	]) {
		const result = await askDocBackup({
			...request,
			fetch: async () => {
				throw error;
			},
		});
		assert.deepEqual(result, failure("Claude request failed"));
	}
	assert.deepEqual(
		logs().map((row) => row.data),
		[
			{ ...observation, outcome: "request_failed" },
			{ ...observation, outcome: "aborted" },
			{ ...observation, outcome: "timeout" },
		],
	);
});

test("sends the Messages headers through the default fetch", async (t) => {
	let outgoing: Request | undefined;
	t.mock.method(
		globalThis,
		"fetch",
		(input: RequestInfo, init?: RequestInit) => {
			outgoing = new Request(input, init);
			return Promise.resolve(message([answer]));
		},
	);
	assert.deepEqual(await askDocBackup(request), answered);
	assert.ok(outgoing);
	assert.equal(outgoing.headers.get("anthropic-version"), "2023-06-01");
	assert.equal(outgoing.headers.get("content-type"), "application/json");
	assert.equal(outgoing.headers.get("accept"), "application/json");
	assert.equal(
		outgoing.headers.get("authorization"),
		`Bearer ${request.apiKey}`,
	);
	assert.equal(outgoing.headers.get("x-api-key"), null);
});

test("caches the stable system block and only the final tool in request order", async () => {
	const { requests, ask } = endpoint(message([answer]));
	assert.deepEqual(await ask(), answered);
	assert.deepEqual(requests, [expectedPayload]);
});

test("caches only the system block when the request has no tools", async () => {
	const { requests, fetch } = endpoint(message([answer]));
	assert.deepEqual(
		await askDocBackup({ ...request, fetch, tools: [] }),
		answered,
	);
	assert.deepEqual(requests, [{ ...expectedPayload, tools: [] }]);
});

test("continues with the assistant tool call and its MCP result", async () => {
	const { requests, ask } = endpoint(
		message([use], "tool_use", 100),
		message([answer]),
	);
	const call = { id: use.id, name: use.name, arguments: use.input };
	const content = [{ type: "text" as const, text: "No matching record" }];
	const result = await ask((received) => {
		assert.deepEqual(received, call);
		return { content, isError: true };
	});
	assert.deepEqual(result, { ...answered, toolCalls: [call] });
	const tool_result = {
		type: "tool_result",
		tool_use_id: use.id,
		content,
		is_error: true,
	};
	assert.deepEqual(requests, [
		expectedPayload,
		{
			...expectedPayload,
			max_tokens: 3996,
			messages: [
				...request.messages,
				{ role: "assistant", content: [use] },
				{ role: "user", content: [tool_result] },
			],
		},
	]);
});

test("returns only answer text after signed thinking", async () => {
	const { ask } = endpoint(message([thinking, answer]));
	assert.deepEqual(await ask(), answered);
});

test("replays signed thinking unchanged before the tool call", async () => {
	const { requests, ask } = endpoint(
		message([thinking, use], "tool_use"),
		message([answer]),
	);
	const call = { id: use.id, name: use.name, arguments: use.input };
	assert.deepEqual(await ask(() => ({ content: [] })), {
		...answered,
		toolCalls: [call],
	});
	const payload = requests[1];
	assert.ok(payload && typeof payload === "object" && "messages" in payload);
	assert.deepEqual(payload.messages, [
		...request.messages,
		{ role: "assistant", content: [thinking, use] },
		{
			role: "user",
			content: [{ type: "tool_result", tool_use_id: use.id, content: [] }],
		},
	]);
});

test("stops at the round cap before running another tool", async () => {
	const { requests, ask } = endpoint(
		...Array.from({ length: 5 }, (_, round) =>
			message([{ ...use, id: `toolu_${round}` }], "tool_use"),
		),
	);
	let calls = 0;
	const result = await ask(() => {
		calls++;
		return { content: [] };
	});
	assert.deepEqual(result, failure("Tool round limit reached"));
	assert.equal(requests.length, 5);
	assert.equal(calls, 4);
});

test("stops before running tools when the output budget is spent", async (t) => {
	const logs = observations(t);
	const { requests, ask } = endpoint(message([use], "tool_use", 4096));
	assert.deepEqual(await ask(), failure("Output token limit reached"));
	assert.equal(requests.length, 1);
	assert.deepEqual(
		logs().map((row) => row.data),
		[{ ...observation, outcome: "output_limit", output_tokens: 4096 }],
	);
});

for (const status of [200, 408]) {
	test(`aborts a stalled HTTP ${status} response body at the deadline`, async (t) => {
		const logs = observations(t);
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const started = Promise.withResolvers<AbortSignal>();
		const result = askDocBackup({
			...request,
			fetch: async (_input, init) => {
				const signal = init?.signal;
				assert.ok(signal);
				const body = new ReadableStream({
					start(controller) {
						signal.onabort = () => controller.error(signal.reason);
					},
				});
				started.resolve(signal);
				return new Response(body, {
					status,
					headers: { "content-type": "application/json" },
				});
			},
		});
		const signal = await started.promise;
		t.mock.timers.tick(30_000);
		assert.deepEqual(await result, failure("Claude request timed out"));
		assert.equal(signal.aborted, true);
		await setImmediate();
		assert.deepEqual(
			logs().map((row) => row.data),
			[{ ...observation, outcome: "timeout" }],
		);
	});
}

test("accepts a 35-second answer within the caller's model window", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const started = Promise.withResolvers<void>();
	const result = askDocBackup({
		...request,
		timeoutMs: 40_000,
		fetch: () =>
			new Promise((resolve) => {
				setTimeout(() => resolve(message([answer])), 35_000);
				started.resolve();
			}),
	});
	await started.promise;
	t.mock.timers.tick(35_000);
	assert.deepEqual(await result, answered);
});

test("caps the caller's model window at 45 seconds", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const started = Promise.withResolvers<AbortSignal>();
	const result = askDocBackup({
		...request,
		timeoutMs: 60_000,
		fetch: async (_input, init) => {
			const signal = init?.signal;
			assert.ok(signal);
			started.resolve(signal);
			return new Promise((_, reject) => {
				signal.addEventListener("abort", () => reject(signal.reason));
			});
		},
	});
	const signal = await started.promise;
	t.mock.timers.tick(44_999);
	assert.equal(signal.aborted, false);
	t.mock.timers.tick(1);
	assert.equal(signal.aborted, true);
	assert.deepEqual(await result, failure("Claude request timed out"));
});

test("sends no request when the caller has no model time left", async () => {
	let requests = 0;
	const result = await askDocBackup({
		...request,
		timeoutMs: 0,
		fetch: async () => {
			requests++;
			return message([answer]);
		},
	});
	assert.deepEqual(result, failure("Claude request timed out"));
	assert.equal(requests, 0);
});

test("distinguishes depleted credits and never retries HTTP errors", async () => {
	const creditMessage =
		"Your credit balance is too low to access the Anthropic API.";
	for (const [status, type, message, kind] of [
		[400, "invalid_request_error", creditMessage, "credits_exhausted"],
		[400, "invalid_request_error", "Unknown model", "failed"],
		[402, "invalid_request_error", creditMessage, "failed"],
		[402, "billing_error", "Payment information unavailable", "failed"],
		[503, "overloaded_error", "Service unavailable", "failed"],
	] as const) {
		const body = { type: "error", error: { type, message } };
		const { ask, requests } = endpoint(Response.json(body, { status }));
		assert.equal((await ask()).kind, kind);
		assert.equal(requests.length, 1);
	}
});

test("rejects malformed success bodies", async (t) => {
	const logs = observations(t);
	for (const response of [
		new Response("broken JSON", {
			headers: { "content-type": "application/json" },
		}),
		message([{ type: "text", text: false }]),
	]) {
		const { ask } = endpoint(response);
		assert.deepEqual(await ask(), failure("Malformed Claude response"));
	}
	assert.deepEqual(
		logs().map((row) => row.data),
		[
			{ ...observation, outcome: "invalid_response" },
			{ ...observation, outcome: "invalid_response", output_tokens: 20 },
		],
	);
});

test("workerd sends the Messages request and refuses redirects", async (t) => {
	const worker = createTestHarness({
		workers: [
			{
				config: {
					name: "doc-backup-smoke",
					main: fileURLToPath(
						new URL("./fixtures/doc-backup-worker.ts", import.meta.url),
					),
					compatibility_date: "2026-11-11",
					compatibility_flags: ["nodejs_compat"],
					send_metrics: false,
				},
			},
		],
	});
	t.after(() => worker.close());
	await worker.listen();
	assert.deepEqual(await (await worker.fetch("/")).json(), {
		result: { kind: "answer", text: "Backup answered.", toolCalls: [] },
		requests: 1,
	});
	assert.deepEqual(await (await worker.fetch("/redirect")).json(), {
		result: failure("Claude returned HTTP 302"),
		requests: 1,
	});
});
