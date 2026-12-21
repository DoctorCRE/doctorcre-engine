import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { Context } from "hono";
import worker from "../worker.ts";
import type { NoticeInput } from "./core.ts";
import { livePublishContext, publishLiveNotices } from "./publish.ts";
import type { LiveChannelBinding } from "./session.ts";

const notices: NoticeInput[] = [
	{
		topic: "doc_turn",
		id: "example-turn",
		version: null,
		audience: { kind: "user_tabs", userId: "example-partner" },
	},
];

const envFor = (
	fetch: ReturnType<LiveChannelBinding["getByName"]>["fetch"],
) => ({
	LIVE_CHANNEL: { getByName: () => ({ fetch }) },
});

test("retries refused and thrown publishes with capped jitter and logs exhaustion", async (t) => {
	const requests: Request[] = [];
	const env = envFor(async (request) => {
		requests.push(request);
		if (requests.length === 2) throw new TypeError("Example binding failure");
		return new Response(null, { status: 503 });
	});
	const sleep = t.mock.fn(async (_ms: number) => {});
	const log = t.mock.method(console, "error", () => {});

	await publishLiveNotices(env, notices, undefined, undefined, {
		attempts: 6,
		random: () => 0.999,
		sleep,
	});

	assert.equal(requests.length, 6);
	assert.deepEqual(
		sleep.mock.calls.map(({ arguments: [ms] }) => ms),
		[99, 199, 399, 799, 999],
	);
	for (const request of requests) {
		assert.equal(request.method, "POST");
		assert.deepEqual(await request.json(), { notices });
	}
	assert.deepEqual(
		log.mock.calls.map((call) => call.arguments),
		[
			[
				{
					event: "live_publish_failed",
					attempts: 6,
					notice_count: 1,
					status: 503,
				},
			],
		],
	);
});

test("aborts the timed-out request and stops retrying at the first success", async (t) => {
	const deadline = t.mock.method(AbortSignal, "timeout", (_ms: number) => {
		const controller = new AbortController();
		deadlines.push(controller);
		return controller.signal;
	});
	const deadlines: AbortController[] = [];
	const signals: AbortSignal[] = [];
	const payloads: unknown[] = [];
	const env = envFor(async (request) => {
		signals.push(request.signal);
		payloads.push(await request.json());
		if (signals.length > 1) return new Response(null, { status: 202 });
		const pending = Promise.withResolvers<Response>();
		request.signal.addEventListener(
			"abort",
			() => pending.reject(request.signal.reason),
			{ once: true },
		);
		const first = deadlines[0];
		if (!first) throw new Error("Publish supplied no deadline");
		first.abort(new DOMException("Example deadline", "TimeoutError"));
		return pending.promise;
	});
	const sleep = t.mock.fn(async (_ms: number) => {});
	const log = t.mock.method(console, "error", () => {});

	await publishLiveNotices(env, [], 5_000, 9_000, {
		random: () => 0.4,
		sleep,
		timeoutMs: 1_234,
	});

	assert.deepEqual(
		deadline.mock.calls.map((call) => call.arguments),
		[[1_234], [1_234]],
	);
	assert.equal(signals.length, 2);
	assert.notEqual(signals[0], signals[1]);
	assert.deepEqual(
		signals.map((signal) => signal.aborted),
		[true, false],
	);
	assert.deepEqual(
		sleep.mock.calls.map((call) => call.arguments),
		[[40]],
	);
	assert.deepEqual(payloads, [
		{ notices: [], replyDueAt: 5_000, phonePushDueAt: 9_000 },
		{ notices: [], replyDueAt: 5_000, phonePushDueAt: 9_000 },
	]);
	assert.equal(log.mock.callCount(), 0);
});

function requestContext() {
	const tasks: Promise<unknown>[] = [];
	const ctx = {
		props: {},
		passThroughOnException() {},
		waitUntil(task: Promise<unknown>) {
			assert.equal(this, ctx);
			tasks.push(task);
		},
	};
	return { ctx, tasks };
}

test("worker fetch exposes its execution context to live publishing when supplied", async () => {
	const { ctx, tasks } = requestContext();
	const work = Promise.resolve();
	const { LIVE_CHANNEL } = envFor(async () => new Response());
	const env = Object.freeze({
		LIVE_CHANNEL,
		get CF_VERSION_METADATA() {
			const live = livePublishContext.getStore();
			assert.equal(live?.LIVE_CHANNEL, LIVE_CHANNEL);
			live?.waitUntil?.(work);
			return { id: "example-version" };
		},
	});
	const request = new Request("https://engine.example.test/health");

	assert.equal((await worker.fetch(request, env)).status, 200);
	assert.deepEqual(tasks, []);
	assert.equal((await worker.fetch(request, env, ctx)).status, 200);
	assert.deepEqual(tasks, [work]);
});

test("a request that does not publish leaves the live channel binding unopened", async () => {
	const { ctx } = requestContext();
	const env = {
		CF_VERSION_METADATA: { id: "example-version" },
		get LIVE_CHANNEL(): never {
			throw new Error("The health check opened the live channel");
		},
	};
	const request = new Request("https://engine.example.test/health");
	assert.equal((await worker.fetch(request, env, ctx)).status, 200);
});

test("worker fetch reports unexpected execution context errors", async (t) => {
	t.mock.getter(Context.prototype, "executionCtx", () => {
		throw new TypeError("Example execution context failure");
	});
	t.mock.method(console, "warn", () => {});
	const { ctx } = requestContext();
	const request = new Request("https://engine.example.test/health");
	const env = { CF_VERSION_METADATA: { id: "example-version" } };

	assert.equal((await worker.fetch(request, env, ctx)).status, 500);
});

test("the partner portal fetch exposes its execution context to live publishing", async (t) => {
	const hooks = registerHooks({
		resolve(specifier, context, nextResolve) {
			if (specifier === "cloudflare:workers")
				return {
					url: "data:text/javascript,export class WorkerEntrypoint {}",
					shortCircuit: true,
				};
			return nextResolve(specifier, context);
		},
	});
	t.after(() => hooks.deregister());
	const { default: entry } = await import("../worker-entry.ts");
	const { ctx, tasks } = requestContext();
	const work = Promise.resolve();
	const { LIVE_CHANNEL } = envFor(async () => new Response());
	const origin = "https://app.example.test";
	const env = Object.freeze({
		CF_VERSION_METADATA: { id: "example-version" },
		LIVE_CHANNEL,
		APP_DOOR_KEY: "example-door",
		PARTNER_APP_ORIGIN: origin,
		PARTNER_AUTH_DATABASE: { connectionString: "unused" },
		get PARTNER_AUTH_SECRET() {
			const live = livePublishContext.getStore();
			assert.equal(live?.LIVE_CHANNEL, LIVE_CHANNEL);
			live?.waitUntil?.(work);
			return "example-signing-value".repeat(2);
		},
	});
	const request = new Request(`${origin}/auth/signout`, {
		method: "POST",
		headers: { "x-doctorcre-door": env.APP_DOOR_KEY },
	});

	assert.equal((await entry.fetch(request, env)).status, 401);
	assert.deepEqual(tasks, []);
	assert.equal((await entry.fetch(request, env, ctx)).status, 401);
	assert.deepEqual(tasks, [work]);
});
