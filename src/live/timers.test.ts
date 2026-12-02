import assert from "node:assert/strict";
import { test } from "node:test";
import { channelTest } from "./test-channel.ts";

const userId = "00000000-0000-4000-8000-000000000001";
const workId = "00000000-0000-4000-8000-000000000002";
const minute = 60_000;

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
	assert.equal(warning.mock.callCount(), 1);
	assert.equal(h.alarmAt(), now + 2);
	t.mock.timers.setTime(now + 2);
	await h.alarm();
	assert.equal(h.alarmAt(), now + 1 + minute);
	t.mock.timers.setTime(now + 1 + minute);
	await h.alarm();
	assert.equal(calls.length, 3);
	assert.equal(h.alarmAt(), Date.parse("2026-03-09T05:00:00Z"));
});
