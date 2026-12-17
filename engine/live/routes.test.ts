import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { test } from "node:test";
import { withPartnerAuth } from "../partner-auth.ts";
import { copyTest, readSchema } from "../test-copy.ts";
import { partnerApp } from "../worker.ts";
import { revokeLiveSession } from "./session.ts";
import { channelTest } from "./test-channel.ts";

const appOrigin = "https://app.example.test";
const liveURL = `${appOrigin}/api/engine/live`;
const upgrade = { Upgrade: "websocket", Origin: appOrigin };

test("partner live door requires the exact browser Origin and a WebSocket upgrade", async () => {
	const env = { PARTNER_APP_ORIGIN: appOrigin };
	for (const headers of [
		{ Upgrade: "websocket" },
		{ ...upgrade, Origin: `${appOrigin}.example.test` },
		{ ...upgrade, Origin: `${appOrigin}/` },
	]) {
		const response = await partnerApp.request(liveURL, { headers }, env);
		assert.equal(response.status, 403);
	}
	const response = await partnerApp.request(
		liveURL,
		{ headers: { Origin: appOrigin } },
		env,
	);
	assert.equal(response.status, 426);
});

test("live revocation passes a deadline to the channel", async (t) => {
	const deadline = new AbortController();
	t.mock.method(AbortSignal, "timeout", (ms: number) => {
		assert.ok(ms > 0 && ms <= 5_000);
		return deadline.signal;
	});
	const binding = {
		getByName: () => ({
			async fetch(request: Request) {
				deadline.abort(new DOMException("deadline", "TimeoutError"));
				request.signal.throwIfAborted();
				return new Response(null, { status: 204 });
			},
		}),
	};
	await assert.rejects(
		revokeLiveSession(binding, { id: "fixture", expiresAt: new Date(0) }),
		{ name: "TimeoutError" },
	);
});

test("partner live upgrades and session revocation", async (t) => {
	const { db, setup, cleanup, connectionString } = copyTest();
	await setup();
	t.after(cleanup);
	await db.query(await readSchema("partner-auth.sql"));
	const userId = "00000000-0000-4000-8000-000000000001";
	const otherUserId = "00000000-0000-4000-8000-000000000002";
	await db.query(
		`begin;
		 select set_config('engine.job', 'old_system', true);
		 insert into next.party (id, kind, name) values ('${userId}', 'person', 'Example Partner'), ('${otherUserId}', 'person', 'Other Partner');
		 insert into next.app_user (id, slug, is_account_partner) values ('${userId}', 'joe', true), ('${otherUserId}', 'dell', true);
		 insert into doctorcre_auth."user"
		 (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
		 values ('fixture', '${userId}', 'Example Partner', 'fixture@example.test', true, now(), now()),
		        ('other', '${otherUserId}', 'Other Partner', 'other@example.test', true, now(), now());
		 insert into doctorcre_auth.account
		 (id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
		 values ('fixture', 'fixture', 'google', 'fixture', now(), now()), ('other', 'other', 'google', 'other', now(), now());
		 commit;`,
	);
	const secret = randomBytes(32).toString("hex");
	const config = { appOrigin, connectionString, secret };
	const authBindings = {
		PARTNER_APP_ORIGIN: appOrigin,
		PARTNER_AUTH_DATABASE: { connectionString },
		PARTNER_AUTH_SECRET: secret,
	};
	const makeSession = async (authUser = "fixture") => {
		const session = await withPartnerAuth(config, async ({ auth }) =>
			(await auth.$context).internalAdapter.createSession(authUser),
		);
		const signature = createHmac("sha256", secret)
			.update(session.token)
			.digest("base64");
		const headers = new Headers({
			...upgrade,
			Cookie: `__Host-doctorcre_session=${encodeURIComponent(`${session.token}.${signature}`)}`,
		});
		const resolved = await withPartnerAuth(config, ({ resolveSession }) =>
			resolveSession({ origin: appOrigin, headers }),
		);
		assert.ok(resolved);
		return { session, headers, csrfToken: resolved.csrfToken };
	};
	for (const action of [
		"sign-out",
		"revoke device",
		"revoke other devices",
	] as const) {
		await t.test(
			`${action} closes only the targeted sockets and can be retried`,
			async (t) => {
				t.after(() => db.query("delete from doctorcre_auth.session"));
				const caller = await makeSession();
				const chosen = action === "sign-out" ? caller : await makeSession();
				const sibling = await makeSession();
				const otherPartner = await makeSession("other");
				const channel = channelTest(t);
				const upgrades: Request[] = [];
				let revocationsBeforeFailure =
					action === "revoke other devices" ? 1 : 0;
				let channelUnavailable = true;
				let observeRetry = async () => {};
				const env = {
					...authBindings,
					LIVE_CHANNEL: {
						getByName(name: string) {
							assert.equal(name, "partners");
							return {
								async fetch(request: Request) {
									if (request.method === "GET") upgrades.push(request);
									if (request.method === "DELETE") {
										if (
											channelUnavailable &&
											revocationsBeforeFailure-- === 0
										) {
											if (action === "sign-out")
												throw new Error("Channel unavailable");
											return new Response(null, { status: 500 });
										}
										if (!channelUnavailable) await observeRetry();
									}
									return channel.fetch(request);
								},
							};
						},
					},
				};
				const connect = (headers: HeadersInit) =>
					partnerApp.request(
						`${liveURL}?after=epoch%3A7&ignored=example`,
						{ headers },
						env,
					);
				const openTab = async (headers: Headers) => {
					assert.equal((await connect(headers)).status, 101);
					const [, socket] = channel.lastPair();
					const request = upgrades.at(-1);
					assert.ok(socket && request);
					return { socket, request, headers };
				};
				assert.equal((await connect(upgrade)).status, 401);
				assert.equal(upgrades.length, 0);
				for (const name of ["x-live-user", "x-live-session", "x-live-expiry"])
					chosen.headers.set(name, "forged");
				const malformed = await partnerApp.request(
					`${liveURL}?after=invalid`,
					{ headers: chosen.headers },
					env,
				);
				assert.equal(malformed.status, 400);
				assert.equal(upgrades.length, 0);
				const target = await openTab(chosen.headers);
				assert.equal(new URL(target.request.url).search, "?after=epoch%3A7");
				assert.deepEqual(Object.fromEntries(target.request.headers), {
					upgrade: "websocket",
					"x-live-user": userId,
					"x-live-session": createHash("sha256")
						.update(chosen.session.id)
						.digest("hex"),
					"x-live-expiry": String(chosen.session.expiresAt.getTime()),
					"x-live-partner": "joe",
				});
				const siblingTab = await openTab(sibling.headers);
				const ended =
					action === "revoke other devices" ? [target, siblingTab] : [target];
				const kept = [await openTab(otherPartner.headers)];
				if (action !== "sign-out") kept.push(await openTab(caller.headers));
				if (action !== "revoke other devices") kept.push(siblingTab);

				const path = {
					"sign-out": "/auth/signout",
					"revoke device": `/auth/sessions/${encodeURIComponent(chosen.session.id)}/revoke`,
					"revoke other devices": "/auth/sessions/revoke-others",
				}[action];
				const revoke = (csrfToken: string) => {
					const headers = new Headers(caller.headers);
					headers.set("Sec-Fetch-Site", "same-origin");
					headers.set("x-carr-csrf", csrfToken);
					return partnerApp.request(
						`${appOrigin}${path}`,
						{ method: "POST", headers },
						env,
					);
				};
				const sessionStatus = async (headers: Headers) =>
					(
						await partnerApp.request(
							`${appOrigin}/auth/session`,
							{ headers },
							env,
						)
					).status;

				assert.equal((await revoke("wrong-proof")).status, 403);
				const failed = await revoke(caller.csrfToken);
				assert.equal(failed.status, 503);
				assert.equal(failed.headers.get("Set-Cookie"), null);
				assert.ok(
					ended.some(({ socket }) => socket.readyState === WebSocket.OPEN),
				);
				for (const { headers } of ended)
					assert.equal(await sessionStatus(headers), 200);

				if (action === "revoke other devices") {
					observeRetry = async () => {
						observeRetry = async () => {};
						const newDevice = await makeSession();
						kept.push(await openTab(newDevice.headers));
					};
				}
				channelUnavailable = false;
				const response = await revoke(caller.csrfToken);
				assert.equal(response.status, action === "sign-out" ? 303 : 204);
				if (action === "sign-out")
					assert.match(response.headers.get("Set-Cookie") ?? "", /Max-Age=0/);
				channel.wake();
				for (const { socket, request, headers } of ended) {
					assert.equal(socket.closed?.code, 1000);
					assert.equal(await sessionStatus(headers), 401);
					assert.equal((await connect(headers)).status, 401);
					assert.equal((await channel.fetch(request)).status, 401);
				}
				for (const { socket, headers } of kept) {
					assert.equal(socket.readyState, WebSocket.OPEN);
					assert.equal(await sessionStatus(headers), 200);
				}
			},
		);
	}

	await t.test(
		"a read-only session's tab cannot join a weekly call",
		async (t) => {
			t.after(() => db.query("delete from doctorcre_auth.session"));
			const lookups: string[] = [];
			const channel = channelTest(t, {
				LIVE_DOOR: {
					async callAccess(partner, callId) {
						lookups.push(partner);
						return { partner, deal_ids: [callId] };
					},
				},
			});
			const env = {
				...authBindings,
				LIVE_CHANNEL: { getByName: () => ({ fetch: channel.fetch }) },
			};
			const viewer = await makeSession();
			await db.query(
				`update doctorcre_auth.session set read_only = true,
				"expiresAt" = "createdAt" + interval '30 minutes' where token = $1`,
				[viewer.session.token],
			);
			const writer = await makeSession("other");
			for (const { headers } of [viewer, writer]) {
				const response = await partnerApp.request(liveURL, { headers }, env);
				assert.equal(response.status, 101);
				const [, socket] = channel.lastPair();
				assert.ok(socket);
				await channel.message(
					socket,
					JSON.stringify({ type: "call_join", sessionId: userId }),
				);
			}
			assert.deepEqual(lookups, ["dell"]);
		},
	);
});
