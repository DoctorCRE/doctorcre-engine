import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { type TestContext, test } from "node:test";
import { Hono } from "hono";
import type { NextSaveEnv } from "../next-door.ts";
import { copyTest } from "../test-copy.ts";
import { weeklyCalls } from "../weekly-call/session.ts";
import { channelTest } from "./test-channel.ts";

const now = 1_900_000_000_000;
const id = (n: number) =>
	`00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const call = id(101);
const otherCall = id(102);
const [clinic, dental, foreign] = [id(11), id(12), id(13)];
const users = { joe: id(1), dell: id(2) };
type Partner = keyof typeof users;
type Access = { partner: string; deal_ids: string[] } | null;
type Frame = Record<string, unknown> & { type?: string };
type TabOptions = { session?: string; partner?: string | null };
type Socket = NonNullable<
	ReturnType<ReturnType<typeof channelTest>["lastPair"]>[number]
>;

function deferred<T>() {
	let resolve: (value: T) => void = () => {};
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

function presence(
	t: TestContext,
	callAccess?: (partner: string, callId: string) => Promise<Access>,
) {
	t.mock.timers.enable({ apis: ["Date"], now });
	const lookups: string[] = [];
	const channel = channelTest(t, {
		LIVE_DOOR: {
			callAccess(partner: string, callId: string) {
				lookups.push(`${partner}:${callId}`);
				if (callAccess) return callAccess(partner, callId);
				return Promise.resolve(
					callId === call ? { partner, deal_ids: [clinic, dental] } : null,
				);
			},
		},
	});
	let sessions = 0;
	const send = (socket: Socket, frame: object) =>
		channel.message(socket, JSON.stringify(frame));
	return {
		...channel,
		lookups,
		send,
		async tab(
			partner: Partner,
			{
				session = (++sessions).toString(16).padStart(64, "0"),
				partner: header = partner,
			}: TabOptions = {},
		) {
			const headers: Record<string, string> = {
				Upgrade: "websocket",
				"x-live-user": users[partner],
				"x-live-session": session,
				"x-live-expiry": String(now + 10 * 60_000),
			};
			if (header !== null) headers["x-live-partner"] = header;
			const response = await channel.fetch(
				new Request("https://live-channel.internal/tab", { headers }),
			);
			assert.equal(response.status, 101);
			const [, socket] = channel.lastPair();
			assert.ok(socket);
			return socket;
		},
		// A tab sends its focus right behind its join, before access is confirmed.
		async join(socket: Socket, focus?: { dealId: string; field: string }) {
			const joining = send(socket, { type: "call_join", sessionId: call });
			if (focus)
				await send(socket, { type: "call_focus", sessionId: call, ...focus });
			await joining;
		},
		pointer: (socket: Socket, dealId = clinic, sessionId = call) =>
			send(socket, {
				type: "call_pointer",
				sessionId,
				dealId,
				anchor: "note",
				x: 0.25,
				y: 0.5,
			}),
		signOut: (session: string) =>
			channel.fetch(
				new Request("https://live-channel.internal/session", {
					method: "DELETE",
					headers: {
						"x-live-session": session,
						"x-live-expiry": String(now + 10 * 60_000),
					},
				}),
			),
	};
}

const frames = (socket: Socket, type?: string): Frame[] =>
	socket.frames.filter(
		(frame): frame is Frame =>
			typeof frame === "object" &&
			frame !== null &&
			(!type || ("type" in frame && frame.type === type)),
	);
const lastPeers = (socket: Socket) => frames(socket, "call_presence").at(-1);
const peers = (...list: [Partner, string | null, string | null][]) => ({
	type: "call_presence",
	sessionId: call,
	peers: list.map(([partner, dealId, field]) => ({ partner, dealId, field })),
});
const pointerFrom = (partner: Partner, at: number) => ({
	type: "call_pointer",
	partner,
	sessionId: call,
	dealId: clinic,
	anchor: "note",
	x: 0.25,
	y: 0.5,
	at,
});
const setTime = (t: TestContext, at: number) => t.mock.timers.setTime(at);

test("a motion burst from duplicate tabs reaches the other partner at most every 60 ms without reads, writes or replay", async (t) => {
	const h = presence(t);
	const joeTabs = [await h.tab("joe"), await h.tab("joe")];
	const [joeFirst, joeSecond] = joeTabs;
	const dell = await h.tab("dell");
	const macResponse = await h.fetch(
		new Request("https://live-channel.internal/mac", {
			headers: {
				Upgrade: "websocket",
				"x-live-user": users.joe,
				"x-live-link": "c".repeat(64),
			},
		}),
	);
	const [, mac] = h.lastPair();
	const jobResponse = await h.fetch(
		new Request("https://live-channel.internal/job", {
			headers: { Upgrade: "websocket", "x-live-job": "capture" },
		}),
	);
	const [, job] = h.lastPair();
	assert.equal(macResponse.status, 101);
	assert.equal(jobResponse.status, 101);
	assert.ok(joeFirst && joeSecond && mac && job);
	await h.send(mac, { type: "readiness", readiness: "ready" });
	await h.join(joeFirst, { dealId: clinic, field: "row" });
	await h.join(joeSecond);
	await h.join(dell, { dealId: dental, field: "note" });
	for (const tab of joeTabs)
		assert.deepEqual(lastPeers(tab), peers(["dell", dental, "note"]));
	assert.deepEqual(lastPeers(dell), peers(["joe", clinic, "row"]));

	const lookups = h.lookups.length;
	const writes = h.writes();
	const alarmAt = h.alarmAt();
	const stored = h.stored();
	const sent = [mac, job, dell, ...joeTabs].map(
		(socket) => socket.frames.length,
	);
	const received: Frame[] = [];
	for (const [offset, tab] of [
		[0, joeFirst],
		[10, joeSecond],
		[30, joeFirst],
		[59, joeSecond],
		[60, joeFirst],
		[61, joeSecond],
		[119, joeFirst],
		[120, joeSecond],
	] as const) {
		setTime(t, now + offset);
		const before = frames(dell).length;
		await h.pointer(tab);
		for (const frame of frames(dell).slice(before))
			received.push({ ...frame, at: offset });
	}
	assert.deepEqual(received, [
		pointerFrom("joe", 0),
		pointerFrom("joe", 60),
		pointerFrom("joe", 120),
	]);
	await h.pointer(dell);
	for (const tab of joeTabs) {
		assert.equal(frames(tab, "call_pointer").length, 1);
		assert.equal(frames(tab, "call_pointer")[0]?.partner, "dell");
	}
	assert.equal(h.lookups.length, lookups, "no read per move");
	assert.equal(h.writes(), writes, "no stored cursor");
	assert.equal(h.stored(), stored);
	assert.equal(h.alarmAt(), alarmAt);
	assert.deepEqual(
		[mac, job].map((socket) => socket.frames.length),
		sent.slice(0, 2),
	);
	assert.deepEqual(mac.attachment, {
		userId: users.joe,
		readiness: "ready",
	});
	assert.deepEqual(h.autoResponses, [{ request: "ping", response: "pong" }]);

	const notice = { topic: "deal", id: clinic, version: 3 };
	const publish = await h.fetch(
		new Request("https://live-channel.internal/publish", {
			method: "POST",
			body: JSON.stringify({
				notices: [{ ...notice, audience: { kind: "tabs" } }],
			}),
		}),
	);
	assert.equal(publish.status, 204);
	assert.deepEqual(frames(dell, "notice"), [
		{ type: "notice", seq: 1, ...notice },
	]);
});

test("refused, foreign and stale call frames never show a pointer or focus", async (t) => {
	let held: ReturnType<typeof deferred<Access>> | undefined;
	let hold = false;
	const h = presence(t, (partner, callId) => {
		if (callId !== call) return Promise.resolve(null);
		// Each side checks its own deals: Dell may see a deal Joe may not.
		const deal_ids =
			partner === "dell" ? [clinic, dental, foreign] : [clinic, dental];
		if (!hold) return Promise.resolve({ partner, deal_ids });
		hold = false;
		held = deferred<Access>();
		return held.promise;
	});
	const dell = await h.tab("dell");
	await h.join(dell);
	const readOnly = await h.tab("joe", { partner: null });
	const stranger = await h.tab("joe", { partner: "casey" });
	for (const socket of [readOnly, stranger]) await h.join(socket);
	assert.deepEqual(
		h.lookups,
		[`dell:${call}`],
		"no access read without a writable partner",
	);

	const joeSession = "f".repeat(64);
	const joe = await h.tab("joe", { session: joeSession });
	await h.pointer(joe);
	await h.message(joe, "not json");
	await h.message(joe, new ArrayBuffer(2));
	await h.message(
		joe,
		JSON.stringify({
			type: "call_join",
			sessionId: call,
			extra: "x".repeat(600),
		}),
	);
	await h.message(
		joe,
		JSON.stringify({ type: "call_join", sessionId: "not-a-call" }),
	);
	assert.deepEqual(frames(dell, "call_pointer"), [], "pre-join motion dropped");
	assert.equal(h.lookups.length, 1, "malformed and binary frames read nothing");

	hold = true;
	const joining = h.join(joe, { dealId: clinic, field: "row" });
	await h.signOut(joeSession);
	held?.resolve({ partner: "joe", deal_ids: [clinic, dental] });
	await joining;
	assert.equal(joe.closed?.code, 1000);
	assert.ok(
		frames(dell, "call_presence").every(
			(frame) => JSON.stringify(frame.peers) === "[]",
		),
		"signed out mid-join",
	);

	const joeAgain = await h.tab("joe");
	await h.join(joeAgain, { dealId: clinic, field: "row" });
	assert.deepEqual(lastPeers(dell), peers(["joe", clinic, "row"]));
	await h.send(joeAgain, {
		type: "call_focus",
		sessionId: call,
		dealId: foreign,
		field: "row",
	});
	await h.pointer(joeAgain, foreign);
	await h.pointer(joeAgain, clinic, otherCall);
	assert.deepEqual(lastPeers(dell), peers(["joe", clinic, "row"]));
	assert.deepEqual(frames(dell, "call_pointer"), [], "foreign row and session");
	await h.send(joeAgain, { type: "call_join", sessionId: otherCall });
	assert.deepEqual(frames(joeAgain, "call_closed"), [
		{ type: "call_closed", sessionId: otherCall },
	]);

	await h.join(joeAgain);
	hold = true;
	const renewing = h.send(joeAgain, { type: "call_renew", sessionId: call });
	await h.send(joeAgain, { type: "call_leave", sessionId: call });
	assert.deepEqual(lastPeers(dell), peers());
	held?.resolve({ partner: "joe", deal_ids: [clinic, dental] });
	await renewing;
	assert.deepEqual(lastPeers(dell), peers(), "stale renewal ignored");
	for (const socket of [readOnly, stranger])
		assert.deepEqual(
			frames(socket).filter(({ type }) => type?.startsWith("call_")),
			[],
		);
});

test("a hidden or closed tab clears its pointer and a rejoin restores focus only", async (t) => {
	const h = presence(t);
	const joe = await h.tab("joe");
	const dell = await h.tab("dell");
	await h.join(joe, { dealId: clinic, field: "note" });
	await h.join(dell);
	await h.pointer(joe);
	assert.equal(frames(dell, "call_pointer").length, 1);

	await h.send(joe, { type: "call_clear", sessionId: call });
	assert.deepEqual(frames(dell, "call_clear"), [
		{ type: "call_clear", sessionId: call, partner: "joe" },
	]);
	await h.send(joe, { type: "call_leave", sessionId: call });
	assert.deepEqual(lastPeers(dell), peers());
	setTime(t, now + 100);
	await h.pointer(joe);
	await h.join(joe, { dealId: dental, field: "next_step" });
	assert.deepEqual(lastPeers(dell), peers(["joe", dental, "next_step"]));
	assert.equal(frames(dell, "call_pointer").length, 1, "no restored pointer");

	await h.close(joe);
	joe.readyState = WebSocket.CLOSED;
	assert.deepEqual(lastPeers(dell), peers());

	const quiet = await h.tab("joe");
	await h.join(quiet, { dealId: clinic, field: "row" });
	setTime(t, now + 20_100);
	await h.send(quiet, { type: "call_renew", sessionId: call });
	setTime(t, now + 50_000);
	await h.send(dell, { type: "call_renew", sessionId: call });
	assert.equal(h.alarmAt(), now + 20_100 + 60_000);
	setTime(t, now + 100 + 80_000);
	await h.alarm();
	assert.deepEqual(lastPeers(dell), peers(), "a lease expires without a close");
	assert.equal(quiet.readyState, WebSocket.OPEN);
});

for (const waking of ["a tab frame", "an alarm"] as const) {
	test(`after hibernation ${waking} resyncs both partners once and restores each other's focus`, async (t) => {
		const h = presence(t);
		const joe = await h.tab("joe");
		const dell = await h.tab("dell");
		const home = await h.tab("dell", { partner: null });
		await h.join(joe, { dealId: clinic, field: "row" });
		await h.join(dell, { dealId: dental, field: "note" });
		await h.pointer(joe);
		const before = [joe, dell].map((socket) => socket.frames.length);
		const stored = h.stored();
		h.wake();
		setTime(t, now + 5_000);
		if (waking === "an alarm") await h.alarm();
		else await h.pointer(joe);
		const after = (socket: Socket, index: number) =>
			socket.frames.slice(before[index]) as Frame[];
		assert.deepEqual(after(joe, 0), [{ type: "call_resync" }]);
		assert.deepEqual(after(dell, 1), [{ type: "call_resync" }]);
		assert.deepEqual(
			frames(home, "call_resync"),
			[],
			"read-only tabs are not asked",
		);

		await h.join(joe, { dealId: clinic, field: "row" });
		assert.deepEqual(
			after(joe, 0),
			[{ type: "call_resync" }],
			"no partial list while Dell returns",
		);
		setTime(t, now + 6_000);
		await h.join(dell, { dealId: dental, field: "note" });
		assert.deepEqual(after(joe, 0).slice(1), [peers(["dell", dental, "note"])]);
		assert.deepEqual(after(dell, 1).slice(1), [peers(["joe", clinic, "row"])]);
		await h.alarm();
		for (const [index, socket] of [joe, dell].entries())
			assert.ok(
				after(socket, index).every(
					({ type, peers }) =>
						type === "call_resync" ||
						(type === "call_presence" &&
							Array.isArray(peers) &&
							peers.length === 1),
				),
				"no empty list, flicker or restored pointer",
			);
		assert.equal(
			h.stored(),
			stored,
			"no stored cursor, focus or replay change",
		);
		for (const socket of [joe, dell])
			assert.doesNotMatch(
				JSON.stringify(socket.attachment),
				/dealId|focus|call/,
			);
	});
}

for (const absent of ["hidden", "signed out"] as const) {
	test(`after hibernation a ${absent} peer never returns or outlives its lease`, async (t) => {
		const h = presence(t);
		const dellSession = "d".repeat(64);
		const joe = await h.tab("joe");
		const dell = await h.tab("dell", { session: dellSession });
		await h.join(joe, { dealId: clinic, field: "row" });
		await h.join(dell, { dealId: dental, field: "note" });
		const joined = joe.frames.length;
		h.wake();
		setTime(t, now + 5_000);
		await h.alarm();
		await h.join(joe, { dealId: clinic, field: "row" });
		if (absent === "signed out") {
			await h.signOut(dellSession);
			await h.join(dell, { dealId: dental, field: "note" });
			assert.equal(h.lookups.at(-1), `joe:${call}`, "no unauthorized return");
		}
		const shown = () =>
			(joe.frames.slice(joined) as Frame[]).filter(
				({ type }) => type === "call_presence",
			);
		if (absent === "hidden") {
			assert.deepEqual(shown(), [], "the displayed peer waits for its lease");
			setTime(t, now + 45_000);
			await h.send(joe, { type: "call_renew", sessionId: call });
			assert.deepEqual(shown(), [], "a renewal keeps holding the list");
			assert.equal(h.alarmAt(), now + 5_000 + 60_000);
			setTime(t, now + 65_000);
			await h.alarm();
		}
		assert.deepEqual(shown(), [peers()]);
		assert.equal(frames(joe, "call_pointer").length, 0);
	});
}

test("the real Engine access check admits only the open call's partners and deals", async (t) => {
	const hooks = registerHooks({
		resolve(specifier, context, nextResolve) {
			if (specifier === "cloudflare:workers")
				return {
					url: "data:text/javascript,export class WorkerEntrypoint { constructor(_ctx, env) { this.env = env } }",
					shortCircuit: true,
				};
			return nextResolve(specifier, context);
		},
	});
	t.after(() => hooks.deregister());
	const database = copyTest();
	t.after(database.cleanup);
	await database.setup();
	await database.db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into role values ('client', 'Client');
		insert into how_found (slug, label) values ('referral', 'Referral');
		insert into phase (slug, label) values ('research', 'Research');
		insert into party (id, kind, name) values ('${users.joe}', 'person', 'Example Partner One'),
			('${users.dell}', 'person', 'Example Partner Two'), ('${id(3)}', 'person', 'Example Assistant'),
			('${id(4)}', 'company', 'Example Client');
		update party set how_found = 'referral' where id = '${id(4)}';
		insert into app_user (id, slug, is_account_partner) values
			('${users.joe}', 'joe', true), ('${users.dell}', 'dell', true), ('${id(3)}', 'casey', false);
		set local engine.job = ''; set local engine.user_id = '${users.joe}';
		insert into party_role (party_id, role) values ('${id(4)}', 'client');
		insert into client (party_id) values ('${id(4)}');
		insert into deal (id, name, owner_user_id, created_at) values
			('${clinic}', 'Example Clinic', '${users.joe}', '2026-01-05'), ('${dental}', 'Example Dental', '${users.dell}', '2026-01-05');
		insert into deal_party (deal_id, party_id, role) select id, '${id(4)}', 'client' from deal;
		alter table deal_phase_change disable trigger stamp_change;
		insert into deal_phase_change (deal_id, phase, happened_at, changed_at, changed_by_user_id)
			select id, 'research', created_at, created_at, '${users.joe}' from deal;
		alter table deal_phase_change enable trigger stamp_change;
		commit;
	`);
	const env = {
		DATABASE_WRITER: { connectionString: database.connectionString },
	};
	const app = new Hono<NextSaveEnv>()
		.use("*", async (c, next) => {
			c.set("stamp", { user: "joe" });
			await next();
		})
		.route("/", weeklyCalls);
	const week = "2026-12-14";
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2026-12-16T18:00:00Z"),
	});
	const started = await app.request(
		"/weekly-calls",
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ idempotency_key: id(201), week_of: week }),
		},
		env,
	);
	assert.equal(started.status, 201);
	const opened: { id: string } = await started.json();
	const { LiveDoor } = await import("../worker-entry.ts");
	const door: unknown = Reflect.construct(LiveDoor, [undefined, env]);
	assert.ok(door instanceof LiveDoor);
	const access = await door.callAccess("dell", opened.id);
	assert.deepEqual(
		{ ...access, deal_ids: [...(access?.deal_ids ?? [])].sort() },
		{ partner: "dell", deal_ids: [clinic, dental] },
	);
	assert.equal(await door.callAccess("casey", opened.id), null);
	assert.equal(await door.callAccess("joe", otherCall), null);

	const channel = channelTest(t, {
		LIVE_DOOR: {
			callAccess: (partner, callId) => door.callAccess(partner, callId),
		},
	});
	const connect = async (partner: Partner, session: string) => {
		const response = await channel.fetch(
			new Request("https://live-channel.internal/tab", {
				headers: {
					Upgrade: "websocket",
					"x-live-user": users[partner],
					"x-live-partner": partner,
					"x-live-session": session,
					"x-live-expiry": String(Date.now() + 60 * 60_000),
				},
			}),
		);
		assert.equal(response.status, 101);
		const [, socket] = channel.lastPair();
		assert.ok(socket);
		await channel.message(
			socket,
			JSON.stringify({ type: "call_join", sessionId: opened.id }),
		);
		return socket;
	};
	const joe = await connect("joe", "a".repeat(64));
	const dell = await connect("dell", "b".repeat(64));
	await channel.message(
		dell,
		JSON.stringify({
			type: "call_focus",
			sessionId: opened.id,
			dealId: dental,
			field: "note",
		}),
	);
	assert.deepEqual(joe.frames.at(-1), {
		type: "call_presence",
		sessionId: opened.id,
		peers: [{ partner: "dell", dealId: dental, field: "note" }],
	});
});
