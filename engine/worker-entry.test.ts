import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { type TestContext, test } from "node:test";
import { INTERNAL_DOOR_ORIGIN } from "./app-door.ts";
import type { NoticeInput, WorkDue } from "./live/core.ts";
import type { CallAccess } from "./weekly-call/session.ts";

const DOOR_HEADER = "x-doctorcre-door";
const DOOR_KEY = "made-up-placed-internal-key-0123456789abcdef";

const workerEntrypointStub =
	"data:text/javascript,export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }";

type EntryModule = typeof import("./worker-entry.ts");
type FetchContext = NonNullable<Parameters<EntryModule["default"]["fetch"]>[2]>;

const ctx: FetchContext = {
	waitUntil() {},
	passThroughOnException() {},
	props: {},
};

const fakeLiveChannel = {
	getByName: () => ({
		fetch: async () => new Response(null, { status: 204 }),
	}),
};

type StubState = {
	calls: Array<{
		name: string;
		args: unknown[];
		liveStore: { hasChannel: boolean; hasWaitUntil: boolean } | null;
	}>;
	dueRepliesResult: { notices: NoticeInput[]; nextReadyAt: number | undefined };
	dueResult: boolean;
	callAccessResult: CallAccess | null;
	macGoneResult: boolean;
	throwIn: Set<string>;
};

async function loadStubbedEntry(t: TestContext, query: string) {
	const entryUrl = new URL(`./worker-entry.ts${query}`, import.meta.url);
	const livePublishUrl = new URL("./live/publish.ts", import.meta.url).href;
	const stubSource = `
		import { livePublishContext } from ${JSON.stringify(livePublishUrl)};
		export const state = {
			calls: [],
			dueRepliesResult: { notices: [], nextReadyAt: undefined },
			dueResult: false,
			callAccessResult: null,
			macGoneResult: false,
			throwIn: new Set(),
		};
		function record(name, args) {
			const store = livePublishContext.getStore();
			state.calls.push({
				name,
				args,
				liveStore: store
					? { hasChannel: Boolean(store.LIVE_CHANNEL), hasWaitUntil: Boolean(store.waitUntil) }
					: null,
			});
			if (state.throwIn.has(name)) throw new Error(\`stub failure in \${name}\`);
		}
		export const runReviewClose = async (...args) => record("runReviewClose", args);
		export const runPublisher = async (...args) => record("runPublisher", args);
		export const runDirectPublisher = async (...args) => record("runDirectPublisher", args);
		export const runPaidAds = async (...args) => record("runPaidAds", args);
		export const runMetaSync = async (...args) => record("runMetaSync", args);
		export const dispatchDocBackup = async (...args) => record("dispatchDocBackup", args);
		export const dispatchDueDocBackup = async (...args) => {
			record("dispatchDueDocBackup", args);
			return state.dueResult;
		};
		export const dispatchClaudeBackup = async (...args) => {
			record("dispatchClaudeBackup", args);
			return state.macGoneResult;
		};
		export const reconcileReplyDeadline = async (...args) => record("reconcileReplyDeadline", args);
		export const dueReplyDelivery = async (...args) => {
			record("dueReplyDelivery", args);
			return state.dueRepliesResult;
		};
		export const dispatchStandingJobs = async (...args) => record("dispatchStandingJobs", args);
		export const cleanQuestionFiles = async (...args) => record("cleanQuestionFiles", args);
		export const wakePhonePush = async (...args) => record("wakePhonePush", args);
		export const runContractDateWarnings = async (...args) => record("runContractDateWarnings", args);
		export const runMorningDigest = async (...args) => record("runMorningDigest", args);
		export const runTerritoryRadar = async (...args) => record("runTerritoryRadar", args);
		export const buildDailyDocBriefs = async (...args) => record("buildDailyDocBriefs", args);
		export const buildWeeklyDocLists = async (...args) => record("buildWeeklyDocLists", args);
		export const runPhonePushAlarm = async (...args) => record("runPhonePushAlarm", args);
		export const weeklyCallAccess = async (...args) => {
			record("weeklyCallAccess", args);
			return state.callAccessResult;
		};
		export const checkDocQueues = async () => {};
		export const retryFailedJudgments = async () => {};
		export const checkStoppedJobsAndAlert = async (...args) => record("checkStoppedJobsAndAlert", args);
		export const runTrackedJob = async (_writer, _spec, job) => job();
		export const phonePushConfig = async () => null;
		export const scheduledAlertSenders = () => ({});
		export const runNextSave = async (...args) => record("runNextSave", args);
		export const queueChecklistReminders = async () => {};
		export const proposeWorkflowSuggestions = async () => {};
		export const sweepDealAttentionAlerts = async () => {};
		export const admitPhonePush = async () => {};
		export const nextTransaction = async () => {};
	`;
	const stubUrl = `data:text/javascript,${encodeURIComponent(stubSource)}`;
	const stubbedSpecifiers = new Set([
		"./marketing/review-close.ts",
		"./marketing/bridge.ts",
		"./marketing/direct-publisher.ts",
		"./marketing/ads/guard.ts",
		"./marketing/meta-sync.ts",
		"./doc-backup.ts",
		"./live/reply-delivery.ts",
		"./doc.ts",
		"./doc-attachments.ts",
		"./doc-skill-push.ts",
		"./deals/date-warnings.ts",
		"./morning-digest.ts",
		"./territory-radar/delivery.ts",
		"./doc-brief.ts",
		"./opportunities/doc-weekly.ts",
		"./phone-push/alarm.ts",
		"./weekly-call/session.ts",
		"./doc-queue-judgment.ts",
		"./job-health.ts",
		"./phone-push/web-push.ts",
		"./phone-push/scheduled.ts",
		"./next-save.ts",
		"./deals/notification-reads.ts",
		"./deals/workflow-suggestions.ts",
		"./deals/attention-alerts.ts",
		"./phone-push/outbox.ts",
		"./next-connection.ts",
	]);

	const hooks = registerHooks({
		resolve(specifier, context, nextResolve) {
			if (specifier === "cloudflare:workers")
				return { url: workerEntrypointStub, shortCircuit: true };
			if (
				context.parentURL === entryUrl.href &&
				stubbedSpecifiers.has(specifier)
			)
				return { url: stubUrl, shortCircuit: true };
			return nextResolve(specifier, context);
		},
	});
	t.after(() => hooks.deregister());
	const { state }: { state: StubState } = await import(stubUrl);
	const mod: EntryModule = await import(entryUrl.href);
	return { ...mod, state };
}

test("scheduled forwards through PLACED_ENGINE without recursing, propagates errors, and falls back when unbound", async (t) => {
	t.mock.method(console, "warn", () => {});
	const { default: entry, state } = await loadStubbedEntry(t, "?scheduled");
	const scheduledTime = Date.parse("2026-01-02T18:00:00Z");

	const seenRequests: Array<{
		url: string;
		method: string;
		doorHeader: string | null;
	}> = [];
	const env: Record<string, unknown> = {
		APP_DOOR_KEY: DOOR_KEY,
		LIVE_CHANNEL: fakeLiveChannel,
		PLACED_ENGINE: {
			fetch(request: Request) {
				seenRequests.push({
					url: request.url,
					method: request.method,
					doorHeader: request.headers.get(DOOR_HEADER),
				});
				return entry.fetch(request, env, ctx);
			},
		},
	};

	let noRetryCalled = 0;
	await entry.scheduled(
		{
			scheduledTime,
			cron: "*/15 * * * *",
			noRetry() {
				noRetryCalled++;
			},
		},
		env,
	);

	assert.equal(noRetryCalled, 1);
	assert.deepEqual(seenRequests, [
		{
			url: `${INTERNAL_DOOR_ORIGIN}/_internal/scheduled`,
			method: "POST",
			doorHeader: DOOR_KEY,
		},
	]);
	const reviewCall = state.calls.find((c) => c.name === "runReviewClose");
	assert.ok(reviewCall, "scheduled work ran inside placed fetch");
	assert.deepEqual(reviewCall.liveStore, {
		hasChannel: true,
		hasWaitUntil: false,
	});
	assert.ok(
		reviewCall.args[1] instanceof Date &&
			reviewCall.args[1].getTime() === scheduledTime,
	);

	await assert.rejects(async () => {
		await entry.scheduled(
			{ scheduledTime, cron: "*/15 * * * *", noRetry() {} },
			{
				APP_DOOR_KEY: DOOR_KEY,
				PLACED_ENGINE: {
					fetch: async () => new Response("boom", { status: 503 }),
				},
			},
		);
	}, /503/);

	for (const fallbackEnv of [
		{ LIVE_CHANNEL: fakeLiveChannel },
		{
			APP_DOOR_KEY: "   ",
			LIVE_CHANNEL: fakeLiveChannel,
			PLACED_ENGINE: {
				fetch: async () => {
					throw new Error("should not call PLACED_ENGINE with blank key");
				},
			},
		},
	]) {
		state.calls.length = 0;
		await entry.scheduled(
			{ scheduledTime, cron: "*/15 * * * *", noRetry() {} },
			fallbackEnv,
		);
		assert.ok(state.calls.some((c) => c.name === "runReviewClose"));
	}
});

test("LiveDoor callbacks forward through PLACED_ENGINE, round-trip values, propagate errors, and fall back when unbound", async (t) => {
	t.mock.method(console, "warn", () => {});
	const {
		default: entry,
		LiveDoor,
		state,
	} = await loadStubbedEntry(t, "?live-door");

	const seenRequests: Array<{
		url: string;
		method: string;
		doorHeader: string | null;
	}> = [];
	const env: Record<string, unknown> = {
		APP_DOOR_KEY: DOOR_KEY,
		DATABASE_WRITER: { connectionString: "postgres://example.invalid/db" },
		LIVE_CHANNEL: fakeLiveChannel,
		PLACED_ENGINE: {
			fetch(request: Request) {
				seenRequests.push({
					url: request.url,
					method: request.method,
					doorHeader: request.headers.get(DOOR_HEADER),
				});
				return entry.fetch(request, env, ctx);
			},
		},
	};
	const door: unknown = Reflect.construct(LiveDoor, [ctx, env]);
	assert.ok(door instanceof LiveDoor);

	const replyNotice: NoticeInput = {
		topic: "reply_delivery",
		id: "00000000-0000-4000-8000-000000000001",
		version: 42,
		audience: { kind: "job", slug: "outlook-outbox" },
	};
	state.dueRepliesResult = {
		notices: [replyNotice],
		nextReadyAt: 1_700_000_999,
	};
	const repliesWithNext = await door.dueReplies(1_700_000_000, 1_700_000_500);
	assert.deepEqual(repliesWithNext, {
		notices: [replyNotice],
		nextReadyAt: 1_700_000_999,
	});
	assert.equal(seenRequests.length, 1);
	assert.equal(
		seenRequests[0]?.url,
		`${INTERNAL_DOOR_ORIGIN}/_internal/live/due-replies`,
	);
	assert.equal(seenRequests[0]?.doorHeader, DOOR_KEY);
	assert.deepEqual(state.calls.at(-1)?.args, [
		"postgres://example.invalid/db",
		1_700_000_000,
		1_700_000_500,
	]);

	seenRequests.length = 0;
	state.dueRepliesResult = { notices: [], nextReadyAt: undefined };
	const repliesWithoutNext = await door.dueReplies(
		1_700_000_100,
		1_700_000_200,
	);
	assert.deepEqual(repliesWithoutNext, { notices: [], nextReadyAt: undefined });
	assert.equal(seenRequests.length, 1);

	seenRequests.length = 0;
	state.calls.length = 0;
	state.dueResult = true;
	const workItems: WorkDue[] = [
		{
			key: "backup:turn:w1:100",
			kind: "backup",
			queue: "turn",
			userId: "00000000-0000-4000-8000-000000000010",
			workId: "00000000-0000-4000-8000-000000000020",
			dueAt: 100,
		},
		{
			key: "claim_expiry:child:w2:200",
			kind: "claim_expiry",
			queue: "child",
			userId: "00000000-0000-4000-8000-000000000010",
			workId: "00000000-0000-4000-8000-000000000021",
			dueAt: 200,
		},
		{
			key: "claim_pickup:mail:w3:300",
			kind: "claim_pickup",
			queue: "mail",
			userId: "00000000-0000-4000-8000-000000000010",
			workId: "00000000-0000-4000-8000-000000000022",
			dueAt: 300,
		},
		{ key: "sweep:400", kind: "sweep", dueAt: 400 },
		{ key: "credit_retry", kind: "credit_retry", dueAt: 500 },
	];
	assert.equal(await door.due(workItems, true), true);
	assert.equal(seenRequests.length, 1);
	assert.equal(
		seenRequests[0]?.url,
		`${INTERNAL_DOOR_ORIGIN}/_internal/live/due`,
	);
	assert.deepEqual(state.calls.at(-1)?.args.slice(1), [workItems, true]);
	assert.deepEqual(state.calls.at(-1)?.liveStore, {
		hasChannel: true,
		hasWaitUntil: false,
	});

	seenRequests.length = 0;
	state.calls.length = 0;
	assert.equal(await door.phonePush(), undefined);
	assert.equal(seenRequests.length, 1);
	assert.equal(
		seenRequests[0]?.url,
		`${INTERNAL_DOOR_ORIGIN}/_internal/live/phone-push`,
	);
	assert.equal(state.calls.at(-1)?.name, "runPhonePushAlarm");
	assert.deepEqual(state.calls.at(-1)?.liveStore, {
		hasChannel: true,
		hasWaitUntil: false,
	});

	seenRequests.length = 0;
	state.callAccessResult = {
		partner: "joe",
		deal_ids: ["00000000-0000-4000-8000-000000000030"],
	};
	assert.deepEqual(
		await door.callAccess("joe", "00000000-0000-4000-8000-000000000040"),
		state.callAccessResult,
	);
	assert.equal(seenRequests.length, 1);
	assert.equal(
		seenRequests[0]?.url,
		`${INTERNAL_DOOR_ORIGIN}/_internal/live/call-access`,
	);
	assert.deepEqual(state.calls.at(-1)?.args, [
		"postgres://example.invalid/db",
		"joe",
		"00000000-0000-4000-8000-000000000040",
	]);

	seenRequests.length = 0;
	state.callAccessResult = null;
	assert.equal(
		await door.callAccess("dell", "00000000-0000-4000-8000-000000000041"),
		null,
	);
	assert.equal(seenRequests.length, 1);

	seenRequests.length = 0;
	state.calls.length = 0;
	state.macGoneResult = true;
	assert.equal(
		await door.macGone("00000000-0000-4000-8000-000000000010"),
		true,
	);
	assert.equal(seenRequests.length, 1);
	assert.equal(
		seenRequests[0]?.url,
		`${INTERNAL_DOOR_ORIGIN}/_internal/live/mac-gone`,
	);
	assert.deepEqual(state.calls.at(-1)?.args[1], {
		owners: ["00000000-0000-4000-8000-000000000010"],
	});
	assert.deepEqual(state.calls.at(-1)?.liveStore, {
		hasChannel: true,
		hasWaitUntil: false,
	});

	const failingDoor: unknown = Reflect.construct(LiveDoor, [
		ctx,
		{
			APP_DOOR_KEY: DOOR_KEY,
			PLACED_ENGINE: {
				fetch: async () => new Response("failed", { status: 502 }),
			},
		},
	]);
	assert.ok(failingDoor instanceof LiveDoor);
	await assert.rejects(() => failingDoor.dueReplies(1, 2), /502/);
	await assert.rejects(() => failingDoor.due([], false), /502/);
	await assert.rejects(() => failingDoor.phonePush(), /502/);
	await assert.rejects(() => failingDoor.callAccess("joe", "c1"), /502/);
	await assert.rejects(() => failingDoor.macGone("u1"), /502/);

	const invalidJsonDoor: unknown = Reflect.construct(LiveDoor, [
		ctx,
		{
			APP_DOOR_KEY: DOOR_KEY,
			PLACED_ENGINE: {
				fetch: async () => Response.json({ ok: true, result: "not-a-boolean" }),
			},
		},
	]);
	assert.ok(invalidJsonDoor instanceof LiveDoor);
	await assert.rejects(() => invalidJsonDoor.due([], false), /invalid JSON/);

	state.throwIn.add("dueReplyDelivery");
	await assert.rejects(() => door.dueReplies(1, 2), /500/);
	state.throwIn.clear();

	const directDoor: unknown = Reflect.construct(LiveDoor, [
		ctx,
		{
			DATABASE_WRITER: { connectionString: "postgres://example.invalid/db" },
			LIVE_CHANNEL: fakeLiveChannel,
		},
	]);
	assert.ok(directDoor instanceof LiveDoor);
	state.dueRepliesResult = { notices: [], nextReadyAt: 555 };
	state.dueResult = false;
	state.callAccessResult = { partner: "dell", deal_ids: [] };
	state.macGoneResult = false;
	assert.deepEqual(await directDoor.dueReplies(10, 20), {
		notices: [],
		nextReadyAt: 555,
	});
	assert.equal(await directDoor.due([], false), false);
	assert.equal(await directDoor.phonePush(), undefined);
	assert.deepEqual(await directDoor.callAccess("dell", "call-1"), {
		partner: "dell",
		deal_ids: [],
	});
	assert.equal(await directDoor.macGone("user-1"), false);
});

test("internal placed routes return 404 on unknown paths, 405 on non-POST, and 400 on malformed payloads", async (t) => {
	const { default: entry } = await loadStubbedEntry(t, "?internal-http");
	const env = { APP_DOOR_KEY: DOOR_KEY };
	const authHeaders = {
		[DOOR_HEADER]: DOOR_KEY,
		"content-type": "application/json",
	};

	const unknown = await entry.fetch(
		new Request(`${INTERNAL_DOOR_ORIGIN}/_internal/nope`, {
			method: "POST",
			headers: authHeaders,
			body: "{}",
		}),
		env,
		ctx,
	);
	assert.equal(unknown.status, 404);

	for (const path of [
		"/_internal/scheduled",
		"/_internal/live/due-replies",
		"/_internal/live/due",
		"/_internal/live/phone-push",
		"/_internal/live/call-access",
		"/_internal/live/mac-gone",
	]) {
		const wrongMethod = await entry.fetch(
			new Request(`${INTERNAL_DOOR_ORIGIN}${path}`, {
				method: "GET",
				headers: { [DOOR_HEADER]: DOOR_KEY },
			}),
			env,
			ctx,
		);
		assert.equal(wrongMethod.status, 405, path);
		assert.equal(wrongMethod.headers.get("Allow"), "POST", path);
	}

	for (const [path, body] of [
		["/_internal/scheduled", "not-json"],
		["/_internal/scheduled", JSON.stringify({})],
		[
			"/_internal/scheduled",
			JSON.stringify({ scheduledTime: "2026-01-01", extra: true }),
		],
		["/_internal/live/due-replies", JSON.stringify({ from: 1 })],
		[
			"/_internal/live/due",
			JSON.stringify({ items: "bad", allowBackup: true }),
		],
		["/_internal/live/phone-push", JSON.stringify({ extra: 1 })],
		[
			"/_internal/live/call-access",
			JSON.stringify({ partner: 123, callId: "a" }),
		],
		["/_internal/live/mac-gone", JSON.stringify({ userId: 42 })],
	] as const) {
		const bad = await entry.fetch(
			new Request(`${INTERNAL_DOOR_ORIGIN}${path}`, {
				method: "POST",
				headers: authHeaders,
				body,
			}),
			env,
			ctx,
		);
		assert.equal(bad.status, 400, `${path} ${body}`);
	}
});
