import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import * as live from "./core.ts";
import { type DealPresenceLease, updateDealPresence } from "./deal-presence.ts";

class FakeSocket implements live.LiveSocket {
	readonly received: live.ServerMessage[] = [];
	failSend = false;
	send(raw: string) {
		if (this.failSend) throw new Error("closed");
		const msg: live.ServerMessage = JSON.parse(raw);
		this.received.push(msg);
	}
}

const tabs: live.Audience = { kind: "tabs" };
const msg = (
	topic: string,
	id: string,
	version: number | null,
	audience: live.Audience = tabs,
): live.NoticeInput => ({ topic, id, version, audience });

function harness(startMs = 1_700_000_000_000) {
	let clock = startMs;
	const state = live.createChannelState("ep-1");
	const reg = new Map<live.LiveSocket, readonly live.SocketTag[]>();
	const hub: live.SocketHub = {
		getWebSockets: (tag) =>
			[...reg.entries()]
				.filter(([, t]) => !tag || t.includes(tag))
				.map(([ws]) => ws),
		getTags: (ws) => reg.get(ws) ?? [],
	};
	const add = (tags: readonly live.SocketTag[]) => {
		const ws = new FakeSocket();
		reg.set(ws, tags);
		return ws;
	};
	return {
		state,
		add,
		now: () => clock,
		advance: (ms: number) => (clock += ms),
		publish: (...list: live.NoticeInput[]) =>
			live.publishNotices(state, hub, list, clock),
		connect: (ws: live.LiveSocket, after?: string | null) =>
			live.connectSocket(state, hub, ws, clock, after),
		alarm: (target = state) => live.runAlarm(target, hub, clock),
	};
}

test("tag routing isolates tabs, per-user tabs, Macs, jobs and broken sockets", (t) => {
	const log = t.mock.method(console, "warn", () => {});
	const h = harness();
	const tabA = h.add(live.tabTags("u-a", "s-1"));
	h.add(live.tabTags("u-a", "s-2")).failSend = true;
	const tabB = h.add(live.tabTags("u-b", "s-3"));
	const macA = h.add(live.macTags("u-a", "l-1"));
	const outbox = h.add(live.jobTags("outlook-outbox"));

	h.publish(
		msg("deal", "d-1", 10),
		msg("doc_turn", "t-1", null, { kind: "user_tabs", userId: "u-a" }),
		msg("doc_work", "w-1", null, { kind: "user_mac", userId: "u-a" }),
		msg("reply_delivery", "r-1", 11, { kind: "job", slug: "outlook-outbox" }),
	);
	const topics = (ws: FakeSocket) =>
		ws.received.map((m) => (m.type === "notice" ? m.topic : m.type));
	assert.deepEqual(topics(tabA), ["deal", "doc_turn"]);
	assert.deepEqual(topics(tabB), ["deal"]);
	assert.deepEqual(topics(macA), ["doc_work"]);
	assert.deepEqual(topics(outbox), ["reply_delivery"]);
	assert.equal(log.mock.callCount(), 2);
	assert.doesNotMatch(
		JSON.stringify(log.mock.calls.map((call) => call.arguments)),
		/d-1|t-1/,
	);
});

const firstDeal = "00000000-0000-4000-8000-000000000001";
const secondDeal = "00000000-0000-4000-8000-000000000002";
const refusedDeal = "00000000-0000-4000-8000-000000000003";
const syntheticPresenceFrame = z.discriminatedUnion("type", [
	z.strictObject({ type: z.literal("deal_view"), dealId: z.uuid().nullable() }),
	z.strictObject({ type: z.literal("deal_presence_heartbeat") }),
]);

function presenceHarness() {
	const h = harness(0);
	const leases = new Map<live.LiveSocket, DealPresenceLease>();
	const signedIn = new Map<
		FakeSocket,
		{
			partner: "joe" | "dell";
			session: string;
			heartbeatAt: number;
			allowed: ReadonlySet<string>;
		}
	>();
	const apply = (event: Parameters<typeof updateDealPresence>[1]) =>
		updateDealPresence(leases, event, h.now());
	function receive(socket: FakeSocket, raw: unknown) {
		const tab = signedIn.get(socket);
		const frame = syntheticPresenceFrame.safeParse(raw);
		if (!tab || !frame.success) return "refused";
		if (frame.data.type === "deal_presence_heartbeat") {
			tab.heartbeatAt = h.now();
			apply({ kind: "heartbeat", socket });
		} else {
			const { dealId } = frame.data;
			if (dealId === null || !tab.allowed.has(dealId)) {
				apply({ kind: "leave", socket });
				if (dealId !== null) return "refused";
			} else {
				apply({
					kind: "view",
					socket,
					dealId,
					partner: tab.partner,
					session: tab.session,
					heartbeatAt: tab.heartbeatAt,
				});
			}
		}
		return "accepted";
	}
	return {
		...h,
		tab(
			partner: "joe" | "dell",
			session: string,
			{
				after,
				allowed = [firstDeal, secondDeal],
			}: {
				after?: string;
				allowed?: string[];
			} = {},
		) {
			const socket = h.add(live.tabTags(partner, session));
			signedIn.set(socket, {
				partner,
				session,
				heartbeatAt: h.now(),
				allowed: new Set(allowed),
			});
			h.connect(socket, after);
			return socket;
		},
		receive,
		view: (socket: FakeSocket, dealId: string | null) =>
			receive(socket, { type: "deal_view", dealId }),
		heartbeat: (socket: FakeSocket) =>
			receive(socket, { type: "deal_presence_heartbeat" }),
		close(socket: FakeSocket) {
			signedIn.delete(socket);
			apply({ kind: "leave", socket });
		},
		signOut(session: string) {
			for (const [socket, tab] of signedIn)
				if (tab.session === session) signedIn.delete(socket);
			apply({ kind: "sign_out", session });
		},
		expire: () => apply({ kind: "expire" }),
	};
}

const presenceFrames = (socket: FakeSocket) =>
	socket.received.filter((frame) => frame.type === "deal_presence");
const presence = (dealId: string, ...partners: ("joe" | "dell")[]) => ({
	type: "deal_presence",
	dealId,
	partners,
});

test("visible tabs receive only other partners on the exact deal and count each partner once", () => {
	const h = presenceHarness();
	const joe = h.tab("joe", "s-joe");
	const dell = h.tab("dell", "s-dell");
	const secondDell = h.tab("dell", "s-dell");
	const mac = h.add(live.macTags("dell", "l-dell"));
	assert.equal(h.view(joe, firstDeal), "accepted");
	assert.deepEqual(presenceFrames(joe), [presence(firstDeal)]);
	assert.deepEqual(presenceFrames(dell), []);
	assert.equal(h.view(mac, firstDeal), "refused");

	h.view(dell, firstDeal);
	h.view(secondDell, firstDeal);
	assert.deepEqual(presenceFrames(dell), [presence(firstDeal, "joe")]);
	assert.deepEqual(presenceFrames(secondDell), [presence(firstDeal, "joe")]);
	assert.deepEqual(presenceFrames(joe), [
		presence(firstDeal),
		presence(firstDeal, "dell"),
	]);

	h.view(dell, null);
	assert.equal(presenceFrames(joe).length, 2);
	h.view(secondDell, secondDeal);
	assert.deepEqual(presenceFrames(joe).at(-1), presence(firstDeal));
	assert.deepEqual(presenceFrames(secondDell).at(-1), presence(secondDeal));
	assert.deepEqual(presenceFrames(mac), []);
});

test("refused or forged declarations cannot expose a deal or retain the prior view", () => {
	const h = presenceHarness();
	const joe = h.tab("joe", "s-joe");
	const dell = h.tab("dell", "s-dell", { allowed: [firstDeal] });
	h.view(joe, firstDeal);
	assert.equal(
		h.receive(dell, { type: "deal_view", dealId: firstDeal, partner: "joe" }),
		"refused",
	);
	assert.equal(h.view(dell, "bad-id"), "refused");
	assert.deepEqual(presenceFrames(dell), []);
	assert.deepEqual(presenceFrames(joe), [presence(firstDeal)]);

	h.view(dell, firstDeal);
	assert.equal(h.view(dell, refusedDeal), "refused");
	assert.deepEqual(presenceFrames(dell), [presence(firstDeal, "joe")]);
	assert.deepEqual(presenceFrames(joe), [
		presence(firstDeal),
		presence(firstDeal, "dell"),
		presence(firstDeal),
	]);
	h.view(joe, secondDeal);
	assert.equal(h.view(dell, secondDeal), "refused");
	assert.deepEqual(presenceFrames(joe).at(-1), presence(secondDeal));
	assert.equal(presenceFrames(dell).length, 1);
});

test("closing a connection or signing out a session removes its view", () => {
	const h = presenceHarness();
	const joe = h.tab("joe", "s-joe");
	const dell = h.tab("dell", "s-dell");
	const anotherSession = h.tab("dell", "s-other");
	const sameSession = h.tab("dell", "s-dell");
	for (const tab of [joe, dell, anotherSession, sameSession])
		h.view(tab, firstDeal);

	h.signOut("s-dell");
	assert.equal(h.view(dell, firstDeal), "refused");
	assert.equal(h.view(sameSession, firstDeal), "refused");
	assert.equal(presenceFrames(joe).length, 2);
	h.close(anotherSession);
	assert.equal(h.heartbeat(anotherSession), "refused");
	assert.deepEqual(presenceFrames(joe).at(-1), presence(firstDeal));
});

test("the last authenticated heartbeat sets expiry and a lost tab cannot revive a view", () => {
	const h = presenceHarness();
	const joe = h.tab("joe", "s-joe");
	const dell = h.tab("dell", "s-dell");
	h.view(joe, firstDeal);
	h.view(dell, secondDeal);
	h.advance(30_000);
	h.heartbeat(dell);
	h.advance(20_000);
	h.heartbeat(joe);
	h.view(dell, firstDeal);
	assert.deepEqual(presenceFrames(joe).at(-1), presence(firstDeal, "dell"));

	h.advance(39_999);
	assert.equal(h.expire(), 90_000);
	assert.deepEqual(presenceFrames(joe).at(-1), presence(firstDeal, "dell"));
	h.advance(1);
	assert.equal(h.expire(), 110_000);
	assert.deepEqual(presenceFrames(joe).at(-1), presence(firstDeal));
	const received = presenceFrames(dell).length;
	h.view(dell, secondDeal);
	assert.equal(presenceFrames(dell).length, received);
	h.heartbeat(dell);
	assert.deepEqual(presenceFrames(joe).at(-1), presence(firstDeal));
	h.advance(20_000);
	assert.equal(h.expire(), null);
});

test("reconnect reads current presence separately from stored notices and replay", () => {
	const h = presenceHarness();
	const joe = h.tab("joe", "s-joe");
	const dell = h.tab("dell", "s-dell");
	h.publish(msg("deal", firstDeal, 1));
	const recorded = structuredClone(h.state);
	h.view(joe, firstDeal);
	h.view(dell, firstDeal);
	h.close(dell);
	const reconnected = h.tab("dell", "s-dell", { after: "ep-1:0" });
	assert.deepEqual(reconnected.received, [
		{ type: "notice", seq: 1, topic: "deal", id: firstDeal, version: 1 },
		{ type: "hello", epoch: "ep-1", seq: 1 },
	]);
	h.view(reconnected, secondDeal);
	assert.deepEqual(presenceFrames(reconnected), [presence(secondDeal)]);
	h.view(reconnected, firstDeal);
	assert.deepEqual(
		presenceFrames(reconnected).at(-1),
		presence(firstDeal, "joe"),
	);
	assert.deepEqual(h.state, recorded);
});

test("connect sends hello, replays deduplicated filtered notices, and resets on epoch or gap", () => {
	const h = harness();
	const tabA = h.add(live.tabTags("u-a", "s-1"));
	h.connect(tabA);
	assert.deepEqual(tabA.received, [{ type: "hello", epoch: "ep-1", seq: 0 }]);

	h.publish(
		msg("deal", "d-1", 1),
		msg("home_mark", "m-b", 2, { kind: "user_tabs", userId: "u-b" }),
	);
	h.advance(live.MERGE_WINDOW_MS);
	h.publish(msg("lead", "l-1", 3), msg("deal", "d-1", 4));

	const ws = h.add(live.tabTags("u-a", "s-2"));
	h.connect(ws, "ep-1:1");
	assert.deepEqual(ws.received, [
		{ type: "notice", seq: 3, topic: "lead", id: "l-1", version: 3 },
		{ type: "notice", seq: 4, topic: "deal", id: "d-1", version: 4 },
		{ type: "hello", epoch: "ep-1", seq: 4 },
	]);
	for (const bad of ["ep-other:1", "ep-1:99", "bad", ":1", "ep-1:-1"]) {
		const s = h.add(live.tabTags("u-a", "s-bad"));
		h.connect(s, bad);
		assert.deepEqual(
			s.received,
			[{ type: "reset", epoch: "ep-1", seq: 4 }],
			bad,
		);
	}
	assert.deepEqual(live.parseCursor("a:b:42"), { epoch: "a:b", seq: 42 });
});

test("24-hour and 2,000-notice limits prune history and reset only when evicted notices were missed", () => {
	const h = harness();
	const total = live.MAX_REPLAY_NOTICES + 5;
	for (let i = 1; i <= total; i++) h.publish(msg("deal", `d-${i}`, i));
	const connect = (after: string) => {
		const ws = h.add(live.tabTags("u-a", "s"));
		h.connect(ws, after);
		return ws.received;
	};
	const reset = [{ type: "reset", epoch: "ep-1", seq: total }];
	const hello = { type: "hello", epoch: "ep-1", seq: total };
	assert.deepEqual(connect("ep-1:4"), reset);
	const ok = connect("ep-1:5");
	assert.equal(ok.length, live.MAX_REPLAY_NOTICES + 1);
	assert.equal(ok[0]?.type, "notice");
	assert.deepEqual(ok.at(-1), hello);

	h.advance(live.REPLAY_WINDOW_MS + 1);
	assert.deepEqual(connect(`ep-1:${total - 1}`), reset);
	assert.deepEqual(connect(`ep-1:${total}`), [hello]);
});

test("once-a-second merge sends first notice at once and delivers the last notice at the flush", () => {
	const h = harness(10_000);
	const tab = h.add(live.tabTags("u-a", "s-1"));
	const first = h.publish(msg("doc_turn", "t-1", 1), msg("doc_turn", "t-1", 2));
	assert.equal(first.nextAlarm, null);
	assert.deepEqual(tab.received, [
		{ type: "notice", seq: 1, topic: "doc_turn", id: "t-1", version: 2 },
	]);

	h.advance(200);
	h.publish(msg("doc_turn", "t-1", 3));
	h.advance(300);
	const held = h.publish(msg("doc_turn", "t-1", 4));
	assert.deepEqual([held.nextAlarm, tab.received.length], [11_000, 1]);

	// Reload from JSON to prove the last notice survives eviction before the flush.
	const restored: live.ChannelState = JSON.parse(JSON.stringify(h.state));
	h.advance(500);
	const flushed = h.alarm(restored);
	assert.equal(flushed.nextAlarm, null);
	assert.deepEqual(flushed.flushed, [
		{ seq: 2, topic: "doc_turn", id: "t-1", version: 4 },
	]);
	assert.deepEqual(tab.received, [
		{ type: "notice", seq: 1, topic: "doc_turn", id: "t-1", version: 2 },
		{ type: "notice", seq: 2, topic: "doc_turn", id: "t-1", version: 4 },
	]);
});

test("batch, pending and replay merges keep a common deal scope or broaden it", () => {
	const h = harness();
	const tab = h.add(live.tabTags("u-a", "s-1"));
	const activity = msg("activity", "a-1", 1);
	const first = { ...activity, deal_id: firstDeal };
	const second = { ...activity, deal_id: secondDeal };
	const frame = (seq: number, deal_id: string | null) => ({
		type: "notice",
		seq,
		topic: "activity",
		id: "a-1",
		version: 1,
		deal_id,
	});

	h.publish(first, first);
	h.publish(first);
	h.publish(second);
	h.advance(live.MERGE_WINDOW_MS);
	h.alarm();
	assert.deepEqual(tab.received, [frame(1, firstDeal), frame(2, null)]);

	h.advance(live.MERGE_WINDOW_MS);
	h.publish(activity, second);
	assert.deepEqual(tab.received.at(-1), frame(3, null));

	h.advance(live.MERGE_WINDOW_MS);
	h.publish(first);
	h.advance(live.MERGE_WINDOW_MS);
	h.publish(second);
	const replay = h.add(live.tabTags("u-a", "s-2"));
	h.connect(replay, "ep-1:3");
	assert.deepEqual(replay.received[0], frame(5, null));
});

test("due-time table picks the earliest alarm across flush, day and work items", () => {
	const h = harness(20_000);
	const tab = h.add(live.tabTags("u-a", "s-1"));
	const addDue = (e: live.DueEntry) => live.scheduleDue(h.state, e);
	const backup: live.DueEntry = {
		key: "backup:u-a",
		kind: "backup",
		queue: "turn",
		workId: "w-1",
		userId: "u-a",
		dueAt: 25_000,
	};
	const retry: live.DueEntry = {
		key: "retry:u-a",
		kind: "credit_retry",
		dueAt: 26_000,
	};
	const claim: live.DueEntry = {
		key: "claim:w-1",
		kind: "claim_expiry",
		queue: "turn",
		userId: "u-a",
		workId: "w-1",
		dueAt: 22_000,
	};
	assert.equal(addDue(backup), 25_000);
	assert.equal(addDue(retry), 25_000);
	assert.equal(addDue(claim), 22_000);
	assert.equal(
		addDue({ key: "day", kind: "day", day: "2026-11-26", dueAt: 30_000 }),
		22_000,
	);

	h.publish(msg("deal", "d-a", 1));
	h.advance(200);
	h.publish(msg("deal", "d-b", 1));
	h.advance(100);
	h.publish(msg("deal", "d-b", 2), msg("deal", "d-a", 2));
	assert.equal(live.nextAlarmAt(h.state.due), 21_000);

	h.advance(700);
	const f1 = h.alarm();
	assert.deepEqual(
		[f1.flushed.map((n) => [n.id, n.version]), f1.nextAlarm],
		[[["d-a", 2]], 21_200],
	);
	h.advance(200);
	const f2 = h.alarm();
	assert.deepEqual(
		[f2.flushed.map((n) => [n.id, n.version]), f2.nextAlarm],
		[[["d-b", 2]], 22_000],
	);
	h.advance(800);
	assert.deepEqual(h.alarm(), {
		dueItems: [claim],
		flushed: [],
		nextAlarm: 25_000,
	});

	h.advance(8_000);
	const final = h.alarm();
	assert.deepEqual(final.dueItems, [backup, retry]);
	assert.deepEqual(final.flushed, [
		{ seq: 5, topic: "day", id: "2026-11-26", version: null },
	]);
	assert.equal(final.nextAlarm, null);
	assert.equal(tab.received.at(-1)?.type, "notice");
});
