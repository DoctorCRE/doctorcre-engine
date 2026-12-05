import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { type ChannelState, publishNotices } from "./core.ts";
import { liveMacPresent, revokeLiveMac } from "./mac.ts";
import { revokeLiveSession } from "./session.ts";
import { channelTest } from "./test-channel.ts";
import { requestTimers } from "./timers.ts";

const userId = "00000000-0000-4000-8000-000000000001";
const workId = "00000000-0000-4000-8000-000000000002";
const minute = 60_000;

test("live timer, session and Mac requests carry five-second deadlines", async (t) => {
	const reason = new DOMException("fixture deadline", "TimeoutError");
	const signal = AbortSignal.abort(reason);
	const timeout = t.mock.method(AbortSignal, "timeout", () => signal);
	const fetch = t.mock.fn(async (request: Request) => {
		assert.equal(
			request.signal.reason,
			reason,
			`${request.method} ${request.url}`,
		);
		return new Response(null, { status: 204 });
	});
	const binding = { getByName: () => ({ fetch }) };
	await requestTimers(binding, [{ kind: "sweep", dueAt: 0 }]);
	await revokeLiveSession(binding, { id: workId, expiresAt: new Date(0) });
	await revokeLiveMac(binding, workId);
	assert.equal(await liveMacPresent(binding, workId), true);
	assert.equal(fetch.mock.callCount(), 4);
	assert.deepEqual(
		timeout.mock.calls.map(({ arguments: args }) => args),
		[[5_000], [5_000], [5_000], [5_000]],
	);
});

test("day fires exactly once at Central midnight across daylight saving time", async (t) => {
	const midnight = Date.parse("2026-03-08T06:00:00Z");
	t.mock.timers.enable({ apis: ["Date"], now: midnight - 1 });
	const h = channelTest(t);
	const url = "https://live-channel.internal/tab";
	const headers = {
		Upgrade: "websocket",
		"x-live-user": userId,
		"x-live-session": "a".repeat(64),
		"x-live-expiry": String(midnight + 3 * 86_400_000),
	};
	assert.equal((await h.fetch(new Request(url, { headers }))).status, 101);
	const socket = h.lastPair()[1];
	assert.ok(socket);
	assert.equal(h.alarmAt(), midnight);
	h.wake();
	t.mock.timers.setTime(midnight);
	await h.alarm();
	await h.alarm();
	assert.deepEqual(socket.frames.slice(1), [
		{ type: "notice", topic: "day", id: "2026-03-08", version: null, seq: 1 },
	]);
	assert.equal(h.alarmAt(), midnight + 23 * 60 * minute);
	t.mock.timers.setTime(midnight + 23 * 60 * minute);
	await h.alarm();
	assert.deepEqual(socket.frames.at(-1), {
		type: "notice",
		topic: "day",
		id: "2026-03-09",
		version: null,
		seq: 2,
	});
});

test("a failed due call leaves the next alarm armed and the work can retry", async (t) => {
	const now = Date.parse("2026-03-08T12:00:00Z");
	t.mock.timers.enable({ apis: ["Date"], now });
	const warning = t.mock.method(console, "warn", () => {});
	const calls: unknown[] = [];
	const h = channelTest(t, {
		LIVE_DOOR: {
			async due(items: unknown) {
				calls.push(items);
				if (calls.length === 1) throw new Error("transient");
				return false;
			},
		},
	});
	const schedule = (id: string, dueAt: number) =>
		h.fetch(
			new Request("https://live-channel.internal/timers", {
				method: "POST",
				body: JSON.stringify([
					{ kind: "backup", queue: "turn", userId, workId: id, dueAt },
				]),
			}),
		);
	const nextId = "00000000-0000-4000-8000-000000000003";
	assert.equal((await schedule(workId, now + 1)).status, 204);
	assert.equal((await schedule(nextId, now + 2)).status, 204);
	t.mock.timers.setTime(now + 1);
	await h.alarm();
	await h.settleBackground();
	assert.equal(warning.mock.callCount(), 1);
	assert.equal(h.alarmAt(), now + 2);
	t.mock.timers.setTime(now + 2);
	await h.alarm();
	await h.settleBackground();
	assert.equal(h.alarmAt(), now + 1 + minute);
	t.mock.timers.setTime(now + 1 + minute);
	await h.alarm();
	await h.settleBackground();
	assert.equal(calls.length, 3);
	assert.equal(h.alarmAt(), Date.parse("2026-03-09T05:00:00Z"));
});

test("a reply deadline retries after restart and keeps approvals made during the read", async (t) => {
	const start = Date.parse("2026-03-08T12:00:00Z");
	t.mock.timers.enable({ apis: ["Date"], now: start });
	const failed = Promise.withResolvers<never>();
	t.mock.method(console, "warn", () => {});
	const dueReplies = t.mock.fn((from: number, now: number) =>
		from === now && from === start
			? failed.promise
			: Promise.resolve({ notices: [], nextReadyAt: undefined }),
	);
	const h = channelTest(t, { LIVE_DOOR: { dueReplies } });
	const approve = async (replyDueAt: number) => {
		const response = await h.fetch(
			new Request("https://live-channel.internal/publish", {
				method: "POST",
				body: JSON.stringify({ notices: [], replyDueAt }),
			}),
		);
		assert.equal(response.status, 204);
	};
	await approve(start);
	await h.alarm();
	assert.equal(dueReplies.mock.callCount(), 1);
	const second = start + 10_000;
	await approve(second);
	failed.reject(new Error("transient"));
	await h.settleBackground();
	assert.equal(h.alarmAt(), second);
	h.wake();
	t.mock.timers.setTime(second);
	await h.alarm();
	await h.settleBackground();
	assert.equal(h.alarmAt(), start + minute);
	t.mock.timers.setTime(start + minute);
	await h.alarm();
	await h.settleBackground();
	assert.deepEqual(
		dueReplies.mock.calls.map(({ arguments: args }) => args),
		[
			[start, start],
			[second, second],
			[start, start + minute],
		],
	);
	assert.equal(h.alarmAt(), Date.parse("2026-03-09T05:00:00Z"));
});

test("tabs expiring at midnight receive neither the day notice nor a pending flush", async (t) => {
	const midnight = Date.parse("2026-03-08T06:00:00Z");
	t.mock.timers.enable({ apis: ["Date"], now: midnight - 1_000 });
	const h = channelTest(t);
	const expired = await connect(h, "a", midnight);
	const active = await connect(h, "b", midnight + minute);
	queueFlush(h, midnight - 1_000);
	t.mock.timers.setTime(midnight);
	await h.alarm();
	assert.equal(expired.closed?.code, 1008);
	assert.equal(expired.frames.length, 1);
	assert.deepEqual(active.frames.slice(1), [
		{ ...dayFrame, seq: 2 },
		{ ...flushFrame, seq: 3 },
	]);
});

test("a slow backup frees the alarm for a flush, session expiry, and midnight", async (t) => {
	const midnight = Date.parse("2026-03-08T06:00:00Z");
	const start = midnight - 2_000;
	t.mock.timers.enable({ apis: ["Date"], now: start });
	const model = Promise.withResolvers<boolean>();
	const calls: boolean[] = [];
	t.after(() => model.resolve(false));
	const h = channelTest(t, {
		LIVE_DOOR: {
			due(_items, allowBackup) {
				calls.push(allowBackup);
				return calls.length === 1 ? model.promise : Promise.resolve(false);
			},
		},
	});
	const expiresAt = midnight - 500;
	const expired = await connect(h, "a", expiresAt);
	const active = await connect(h, "b", midnight + 2 * minute);
	queueFlush(h, start);
	const schedule = (dueAt: number) =>
		h.fetch(
			new Request("https://live-channel.internal/timers", {
				method: "POST",
				body: JSON.stringify([{ kind: "sweep", dueAt }]),
			}),
		);
	assert.equal((await schedule(start)).status, 204);
	assert.equal((await schedule(start + 100)).status, 204);
	const first = h.alarm();
	assert.equal(
		await Promise.race([
			first.then(() => "alarm returned"),
			setImmediate("model still pending"),
		]),
		"alarm returned",
	);
	assert.deepEqual(calls, [true]);

	const flushAt = start + 1_000;
	assert.equal(h.alarmAt(), flushAt);
	t.mock.timers.setTime(flushAt);
	await h.alarm();
	assert.deepEqual(active.frames.slice(1), [flushFrame]);
	assert.equal(h.alarmAt(), expiresAt);

	t.mock.timers.setTime(expiresAt);
	await h.alarm();
	assert.equal(expired.closed?.code, 1008);
	assert.equal(h.alarmAt(), midnight);

	t.mock.timers.setTime(midnight);
	await h.alarm();
	assert.deepEqual(active.frames.slice(1), [flushFrame, dayFrame]);
	assert.deepEqual(calls, [true]);

	const retryAt = start + minute;
	assert.equal(h.alarmAt(), retryAt);
	t.mock.timers.setTime(retryAt);
	await h.alarm();
	assert.equal(h.alarmAt(), retryAt + minute);
	assert.deepEqual(calls, [true]);

	model.resolve(true);
	await h.settleBackground();
	assert.equal(h.alarmAt(), start + 100);
	await h.alarm();
	await h.settleBackground();
	assert.deepEqual(calls, [true, false]);
	assert.equal(h.alarmAt(), retryAt + minute);
});

const flushFrame = {
	type: "notice",
	topic: "deal",
	id: "fixture-deal",
	version: 2,
	seq: 2,
};
const dayFrame = {
	type: "notice",
	topic: "day",
	id: "2026-03-08",
	version: null,
	seq: 3,
};

async function connect(
	h: ReturnType<typeof channelTest>,
	session: string,
	expiresAt: number,
) {
	const response = await h.fetch(
		new Request("https://live-channel.internal/tab", {
			headers: {
				Upgrade: "websocket",
				"x-live-user": userId,
				"x-live-session": session.repeat(64),
				"x-live-expiry": String(expiresAt),
			},
		}),
	);
	assert.equal(response.status, 101);
	const socket = h.lastPair()[1];
	assert.ok(socket);
	return socket;
}

function queueFlush(h: ReturnType<typeof channelTest>, at: number) {
	const state = h.context.storage.kv.get<ChannelState>("channel");
	assert.ok(state);
	const noSockets = { getWebSockets: () => [], getTags: () => [] };
	const notice = {
		topic: "deal",
		id: "fixture-deal",
		audience: { kind: "tabs" },
	} as const;
	publishNotices(state, noSockets, [{ ...notice, version: 1 }], at);
	publishNotices(state, noSockets, [{ ...notice, version: 2 }], at + 1);
	h.seed(state);
}

test("a claim expires on schedule while another backup is running", async (t) => {
	const start = Date.parse("2026-03-08T12:00:00Z");
	t.mock.timers.enable({ apis: ["Date"], now: start });
	const model = Promise.withResolvers<boolean>();
	const calls: { kinds: string[]; allowBackup: boolean }[] = [];
	t.after(() => model.resolve(false));
	const h = channelTest(t, {
		LIVE_DOOR: {
			due(items, allowBackup) {
				calls.push({ kinds: items.map(({ kind }) => kind), allowBackup });
				return calls.length === 1 ? model.promise : Promise.resolve(false);
			},
		},
	});
	const dueAt = start + 10_000;
	const response = await h.fetch(
		new Request("https://live-channel.internal/timers", {
			method: "POST",
			body: JSON.stringify([
				{ kind: "sweep", dueAt: start },
				{ kind: "claim_expiry", queue: "turn", userId, workId, dueAt },
			]),
		}),
	);
	assert.equal(response.status, 204);
	await h.alarm();
	assert.equal(h.alarmAt(), dueAt);

	t.mock.timers.setTime(dueAt);
	await h.alarm();
	assert.deepEqual(calls, [
		{ kinds: ["sweep"], allowBackup: true },
		{ kinds: ["claim_expiry"], allowBackup: false },
	]);
	await setImmediate();

	t.mock.timers.setTime(start + 45_000);
	model.resolve(false);
	await h.settleBackground();
	assert.equal(h.alarmAt(), dueAt);
	await h.alarm();
	await h.settleBackground();
	assert.deepEqual(calls.slice(2), [
		{ kinds: ["claim_pickup"], allowBackup: true },
	]);
});

test("a committed push wake arms the native phone push drain", async (t) => {
	const phonePush = t.mock.fn(async () => {});
	const channel = channelTest(t, { LIVE_DOOR: { phonePush } });
	const now = Date.now();
	const response = await channel.fetch(
		new Request("https://live-channel.internal/publish", {
			method: "POST",
			body: JSON.stringify({ notices: [], phonePushDueAt: now }),
		}),
	);
	assert.equal(response.status, 204);
	await channel.alarm();
	await channel.settleBackground();
	assert.equal(phonePush.mock.callCount(), 1);
	await channel.alarm();
	await channel.settleBackground();
	assert.equal(phonePush.mock.callCount(), 1);
});
