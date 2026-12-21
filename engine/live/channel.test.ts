import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { createChannelState, publishNotices } from "./core.ts";
import { channelTest } from "./test-channel.ts";

const now = 1_900_000_000_000;
const user = "00000000-0000-4000-8000-000000000001";
const sameSession = "a".repeat(64);
const otherSession = "b".repeat(64);
type ConnectOptions = { session?: string; expires?: number; after?: string };

function harness(t: TestContext) {
	t.mock.timers.enable({ apis: ["Date"], now });
	const channel = channelTest(t);
	return {
		...channel,
		async connect({
			session = sameSession,
			expires = now + 1000,
			after,
		}: ConnectOptions = {}) {
			const url = new URL("https://live-channel.internal/tab");
			if (after !== undefined) url.searchParams.set("after", after);
			const response = await channel.fetch(
				new Request(url, {
					headers: {
						Upgrade: "websocket",
						"x-live-user": user,
						"x-live-session": session,
						"x-live-expiry": String(expires),
					},
				}),
			);
			return response;
		},
		async tab(options?: ConnectOptions) {
			const response = await this.connect(options);
			assert.equal(response.status, 101);
			const [client, socket] = channel.lastPair();
			assert.equal(response.webSocket, client);
			assert.ok(socket);
			return socket;
		},
		publish: (notices: unknown) =>
			channel.fetch(
				new Request("https://live-channel.internal/publish", {
					method: "POST",
					body: JSON.stringify({ notices }),
				}),
			),
		signOut: (session = sameSession) =>
			channel.fetch(
				new Request("https://live-channel.internal/session", {
					method: "DELETE",
					headers: {
						"x-live-session": session,
						"x-live-expiry": String(now + 1000),
					},
				}),
			),
	};
}

test("upgrade uses hibernation tags, a minimal attachment and automatic ping/pong", async (t) => {
	const h = harness(t);
	const first = await h.tab();
	assert.deepEqual(h.autoResponses, [{ request: "ping", response: "pong" }]);
	assert.deepEqual(h.context.getTags(first), [
		"tab",
		`user:${user}`,
		`session:${sameSession}`,
	]);
	assert.deepEqual(first.attachment, {
		userId: user,
		sessionExpiresAt: now + 1000,
	});
	const [hello] = first.frames;
	assert.partialDeepStrictEqual(hello, { type: "hello", seq: 0 });
	assert.ok(
		typeof hello === "object" &&
			hello &&
			"epoch" in hello &&
			typeof hello.epoch === "string" &&
			hello.epoch,
	);
	h.wake();
	assert.deepEqual((await h.tab()).frames, [hello]);
});

test("a reconnect replays matching notices then says hello, or resets an invalid cursor", async (t) => {
	const h = harness(t);
	const state = createChannelState("saved-epoch");
	publishNotices(
		state,
		h.context,
		[
			{ topic: "deal", id: "deal-1", version: 4, audience: { kind: "tabs" } },
			{
				topic: "home_mark",
				id: "mark-2",
				version: 5,
				audience: { kind: "user_tabs", userId: "someone-else" },
			},
		],
		now,
	);
	h.seed(state);
	h.wake();
	assert.deepEqual((await h.tab({ after: "saved-epoch:0" })).frames, [
		{ type: "notice", seq: 1, topic: "deal", id: "deal-1", version: 4 },
		{ type: "hello", epoch: "saved-epoch", seq: 2 },
	]);
	assert.deepEqual((await h.tab({ after: "different-epoch:0" })).frames, [
		{ type: "reset", epoch: "saved-epoch", seq: 2 },
	]);
});

test("internal publishes validate notices, persist them and flush the last version after wake", async (t) => {
	const h = harness(t);
	const tab = await h.tab({ expires: now + 2000 });
	const notice = {
		topic: "deal",
		id: "deal-1",
		version: 4,
		audience: { kind: "tabs" },
	};
	assert.equal(
		(await h.publish([{ ...notice, audience: { kind: "unknown" } }])).status,
		400,
	);
	assert.equal((await h.publish([notice])).status, 204);
	assert.deepEqual(tab.frames[1], {
		type: "notice",
		seq: 1,
		topic: "deal",
		id: "deal-1",
		version: 4,
	});
	assert.equal((await h.publish([{ ...notice, version: 5 }])).status, 204);
	assert.equal(h.alarmAt(), now + 1000);
	assert.equal(tab.frames.length, 2);
	h.wake();
	t.mock.timers.setTime(now + 1000);
	await h.alarm();
	assert.deepEqual(tab.frames[2], {
		type: "notice",
		seq: 2,
		topic: "deal",
		id: "deal-1",
		version: 5,
	});
});

test("deal scope survives an internal publish and replay after wake", async (t) => {
	const h = harness(t);
	const first = await h.tab();
	const hello = first.frames[0];
	assert.ok(hello && typeof hello === "object" && "epoch" in hello);
	const notice = {
		topic: "next_step",
		id: "step-1",
		version: 4,
		deal_id: "00000000-0000-4000-8000-000000000002",
	};
	const audience = { kind: "tabs" };
	assert.equal(
		(await h.publish([{ ...notice, audience, deal_id: 42 }])).status,
		400,
	);
	assert.equal((await h.publish([{ ...notice, audience }])).status, 204);
	const frame = { type: "notice", seq: 1, ...notice };
	assert.deepEqual(first.frames[1], frame);
	h.wake();
	assert.deepEqual((await h.tab({ after: `${hello.epoch}:0` })).frames, [
		frame,
		{ ...hello, seq: 1 },
	]);
});

test("a publish after session expiry skips the expired tab before its alarm runs", async (t) => {
	const h = harness(t);
	const expired = await h.tab();
	const active = await h.tab({ session: otherSession, expires: now + 2000 });
	t.mock.timers.setTime(now + 1001);
	assert.equal(expired.readyState, WebSocket.OPEN);
	const notice = { topic: "deal", id: "deal-1", version: 4 };
	assert.equal(
		(await h.publish([{ ...notice, audience: { kind: "tabs" } }])).status,
		204,
	);
	assert.equal(expired.closed?.code, 1008);
	assert.equal(expired.frames.length, 1);
	assert.deepEqual(active.frames[1], { type: "notice", seq: 1, ...notice });
});

test("a pending notice due at session expiry skips the expired tab", async (t) => {
	const h = harness(t);
	const expiring = await h.tab();
	const active = await h.tab({ session: otherSession, expires: now + 2000 });
	const notice = { topic: "home_mark", id: "mark-1", version: 4 };
	const audience = { kind: "user_tabs", userId: user };
	assert.equal((await h.publish([{ ...notice, audience }])).status, 204);
	assert.equal(
		(await h.publish([{ ...notice, version: 5, audience }])).status,
		204,
	);
	assert.equal(h.alarmAt(), now + 1000);
	h.wake();
	t.mock.timers.setTime(now + 1000);
	await h.alarm();
	assert.equal(expiring.closed?.code, 1008);
	assert.equal(expiring.frames.length, 2);
	assert.deepEqual(active.frames[2], {
		type: "notice",
		seq: 2,
		...notice,
		version: 5,
	});
});

test("an idle tab expires at its session deadline even after hibernation", async (t) => {
	const h = harness(t);
	const first = await h.tab();
	const later = await h.tab({ session: otherSession, expires: now + 2000 });
	assert.equal(h.alarmAt(), now + 1000);
	h.wake();
	t.mock.timers.setTime(now + 999);
	await h.alarm();
	assert.equal(first.readyState, WebSocket.OPEN);
	assert.equal(h.alarmAt(), now + 1000);
	t.mock.timers.setTime(now + 1000);
	await h.alarm();
	assert.equal(first.closed?.code, 1008);
	assert.equal(later.readyState, WebSocket.OPEN);
	assert.equal(h.alarmAt(), now + 2000);
	assert.equal((await h.connect()).status, 401);
	t.mock.timers.setTime(now + 2000);
	await h.alarm();
	assert.equal(later.closed?.code, 1008);
	assert.equal(h.alarmAt(), Date.parse("2030-03-18T05:00:00Z"));
});

test("sign-out closes only the matching session and refuses a late upgrade", async (t) => {
	const h = harness(t);
	const tabs = [await h.tab(), await h.tab()];
	const other = await h.tab({ session: otherSession });
	assert.equal((await h.signOut()).status, 204);
	assert.deepEqual(
		tabs.map((tab) => tab.closed?.code),
		[1000, 1000],
	);
	assert.equal(other.closed, undefined);
	h.wake();
	assert.equal((await h.connect()).status, 401);
	assert.equal(other.closed, undefined);
});
