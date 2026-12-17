import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHmac, randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { Hono } from "hono";
import { sql } from "kysely";
import { answer, answerNextRead } from "./answer.ts";
import { nextPartnerRead, nextTransaction } from "./next-connection.ts";
import { withPartnerAuth } from "./partner-auth.ts";
import { type DatabaseEnv, readSnapshot } from "./reader.ts";
import {
	formatServerTiming,
	getServerTimingStore,
	recordDbTiming,
	runWithServerTiming,
	suppressServerTiming,
} from "./server-timing.ts";
import { copyTest, readSchema } from "./test-copy.ts";
import worker, { partnerApp } from "./worker.ts";

const APP_ORIGIN = "https://app.example.test";
const USER_ID = "00000000-0000-4000-8000-000000000001";

function parseTiming(header: string | null) {
	assert.ok(header, "Expected Server-Timing header");
	const entries = header.split(",").map((part) => part.trim());
	const metrics = new Map<string, number>();
	for (const entry of entries) {
		const match = /^([a-z0-9_-]+);dur=(\d+(?:\.\d+)?)$/i.exec(entry);
		assert.ok(
			match?.[1] && match[2],
			`Malformed Server-Timing entry: ${entry}`,
		);
		const name = match[1].toLowerCase();
		assert.equal(
			metrics.has(name),
			false,
			`Duplicate metric ${name}: ${header}`,
		);
		metrics.set(name, Number(match[2]));
	}
	return metrics;
}

describe("server-timing context and formatting", () => {
	test("recordDbTiming and suppressServerTiming are no-ops outside a request", () => {
		assert.equal(getServerTimingStore(), undefined);
		recordDbTiming(12.5);
		suppressServerTiming();
		assert.equal(getServerTimingStore(), undefined);
	});

	test("formatServerTiming formats db and total metrics and omits db when no DB work occurred", () => {
		assert.equal(
			formatServerTiming({ startedAt: 100, dbMs: undefined }, 114.26),
			"total;dur=14.3",
		);
		assert.equal(
			formatServerTiming({ startedAt: 100, dbMs: 5.24 }, 114.26),
			"db;dur=5.2, total;dur=14.3",
		);
		assert.equal(
			formatServerTiming({ startedAt: 100, dbMs: 0 }, 100.01),
			"db;dur=0, total;dur=0",
		);
		assert.equal(
			formatServerTiming({ startedAt: 200, dbMs: undefined }, 195),
			"total;dur=0",
		);
	});

	test("formatServerTiming merges existing headers without duplicating db or total", () => {
		assert.equal(
			formatServerTiming({ startedAt: 100, dbMs: 5.5 }, 110, "db;dur=4.1"),
			"db;dur=4.1, total;dur=10",
		);
		assert.equal(
			formatServerTiming({ startedAt: 100, dbMs: 5.5 }, 110, "cache;desc=hit"),
			"cache;desc=hit, db;dur=5.5, total;dur=10",
		);
		assert.equal(
			formatServerTiming({ startedAt: 100, dbMs: 5.5 }, 110, "mydb;dur=1"),
			"mydb;dur=1, db;dur=5.5, total;dur=10",
		);
		assert.equal(
			formatServerTiming(
				{ startedAt: 100, dbMs: 5.5 },
				110,
				"db;dur=5.5, total;dur=10",
			),
			"db;dur=5.5, total;dur=10",
		);
	});

	test("concurrent requests isolate accumulated dbMs and suppression", async () => {
		const firstRecorded = Promise.withResolvers<void>();
		const secondSuppressed = Promise.withResolvers<void>();
		const [first, second] = await Promise.all([
			runWithServerTiming(
				async (store) => {
					recordDbTiming(4.2);
					firstRecorded.resolve();
					await secondSuppressed.promise;
					recordDbTiming(3.3);
					return { ...store };
				},
				() => 10,
			),
			runWithServerTiming(
				async (store) => {
					await firstRecorded.promise;
					suppressServerTiming();
					secondSuppressed.resolve();
					return { ...store };
				},
				() => 20,
			),
		]);
		assert.deepEqual(first, { startedAt: 10, dbMs: 7.5, suppressed: false });
		assert.deepEqual(second, {
			startedAt: 20,
			dbMs: undefined,
			suppressed: true,
		});
	});
});

describe("worker routes without database work", () => {
	test("health and not-found routes emit total;dur without spurious db;dur", async () => {
		const health = await worker.request(
			"/health",
			{},
			{ CF_VERSION_METADATA: { id: "example-version" } },
		);
		assert.equal(health.status, 200);
		const healthMetrics = parseTiming(health.headers.get("Server-Timing"));
		assert.equal(healthMetrics.has("db"), false);
		assert.equal(healthMetrics.has("total"), true);

		const missing = await worker.request("/nope");
		assert.equal(missing.status, 404);
		const missingMetrics = parseTiming(missing.headers.get("Server-Timing"));
		assert.equal(missingMetrics.has("db"), false);
		assert.equal(missingMetrics.has("total"), true);
	});
});

describe("Server-Timing on database routes, suppression, and upgrade responses", () => {
	const { db, setup, cleanup, connectionString } = copyTest();
	const secret = randomBytes(32).toString("hex");
	let cookie = "";

	before(async () => {
		await setup();
		await db.query(await readSchema("partner-auth.sql"));
		await db.query(
			`begin;
			 select set_config('engine.job', 'old_system', true);
			 insert into next.party (id, kind, name)
			 values ('${USER_ID}', 'person', 'Example Partner');
			 insert into next.app_user (id, slug, is_account_partner)
			 values ('${USER_ID}', 'joe', true);
			 insert into doctorcre_auth."user"
			 (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
			 values ('fixture', '${USER_ID}', 'Example Partner', 'fixture@example.test', true, now(), now());
			 insert into doctorcre_auth.account
			 (id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
			 values ('fixture', 'fixture', 'google', 'fixture', now(), now());
			 commit;`,
		);
		const session = await withPartnerAuth(
			{ appOrigin: APP_ORIGIN, connectionString, secret },
			async ({ auth }) =>
				(await auth.$context).internalAdapter.createSession("fixture"),
		);
		const signature = createHmac("sha256", secret)
			.update(session.token)
			.digest("base64");
		cookie = `__Host-doctorcre_session=${encodeURIComponent(`${session.token}.${signature}`)}`;
	});

	after(cleanup);

	const env = () => ({
		PARTNER_APP_ORIGIN: APP_ORIGIN,
		PARTNER_AUTH_DATABASE: { connectionString },
		PARTNER_AUTH_SECRET: secret,
		DATABASE: { connectionString },
		DATABASE_WRITER: { connectionString },
	});

	test("readSnapshot and nextTransaction record DB timing inside a timing context", async () => {
		const snapshotStore = await runWithServerTiming(async (store) => {
			await readSnapshot(connectionString, (tx) => sql`select 1`.execute(tx));
			return { ...store };
		});
		assert.equal(typeof snapshotStore.dbMs, "number");
		assert.ok((snapshotStore.dbMs ?? -1) >= 0);

		const txStore = await runWithServerTiming(async (store) => {
			await nextTransaction(connectionString, "job", (tx) =>
				sql`select 1`.execute(tx),
			);
			return { ...store };
		});
		assert.equal(typeof txStore.dbMs, "number");
		assert.ok((txStore.dbMs ?? -1) >= 0);

		const readStore = await runWithServerTiming(async (store) => {
			await nextPartnerRead(connectionString, "joe", (tx) =>
				sql`select 1`.execute(tx),
			);
			return { ...store };
		});
		assert.equal(typeof readStore.dbMs, "number");
		assert.ok((readStore.dbMs ?? -1) >= 0);
	});

	test("non-answerRead routes emit both db;dur and total;dur in one header", async () => {
		for (const path of ["/api/engine/clients", "/api/engine/doc/handled"]) {
			const response = await partnerApp.request(
				`${APP_ORIGIN}${path}`,
				{ headers: { Cookie: cookie } },
				env(),
			);
			assert.equal(response.status, 200, path);
			const metrics = parseTiming(response.headers.get("Server-Timing"));
			assert.equal(metrics.has("db"), true, `${path} missing db`);
			assert.equal(metrics.has("total"), true, `${path} missing total`);
			assert.ok(
				(metrics.get("db") ?? Infinity) <= (metrics.get("total") ?? -1) + 0.1,
				`${path} db exceeded total: ${response.headers.get("Server-Timing")}`,
			);
		}
	});

	test("answerRead routes emit a single Server-Timing header without double-counting db;dur", async (t) => {
		let tick = 1000;
		t.mock.method(performance, "now", () => {
			tick += 10;
			return tick;
		});

		const response = await partnerApp.request(
			`${APP_ORIGIN}/api/engine/home/today`,
			{ headers: { Cookie: cookie } },
			env(),
		);
		assert.equal(response.status, 200);
		const header = response.headers.get("Server-Timing");
		assert.match(
			header ?? "",
			/^db;dur=\d+(?:\.\d+)?, total;dur=\d+(?:\.\d+)?$/,
		);
		const metrics = parseTiming(header);
		assert.equal(metrics.get("db"), 10);
		assert.ok((metrics.get("total") ?? 0) > (metrics.get("db") ?? 0));
	});

	test("answerRead outside workerRouter still emits db;dur and suppresses when timing is false", async () => {
		const router = new Hono<DatabaseEnv>();
		router.use("*", async (c, next) => {
			c.set("partner", { slug: "joe", display: "Joe" });
			await next();
		});
		router.get("/default", (c) =>
			answerNextRead(c, "read-updates", async () => ({ ok: true })),
		);
		router.get("/legacy", (c) =>
			answer(c, "read-updates", async () => ({ ok: true })),
		);
		router.get("/suppressed", (c) =>
			answerNextRead(c, "resolve-action-link", async () => ({ ok: true }), {
				timing: false,
			}),
		);

		const resDefault = await router.request("/default", {}, env());
		assert.equal(resDefault.status, 200);
		assert.match(resDefault.headers.get("Server-Timing") ?? "", /^db;dur=\d/);

		const resLegacy = await router.request("/legacy", {}, env());
		assert.equal(resLegacy.status, 422);
		assert.match(resLegacy.headers.get("Server-Timing") ?? "", /^db;dur=\d/);

		const resSuppressed = await router.request("/suppressed", {}, env());
		assert.equal(resSuppressed.status, 200);
		assert.equal(resSuppressed.headers.get("Server-Timing"), null);

		const suppressedStore = await runWithServerTiming(async (store) => {
			const res = await router.request("/suppressed", {}, env());
			assert.equal(res.status, 200);
			assert.equal(res.headers.get("Server-Timing"), null);
			return { ...store };
		});
		assert.equal(suppressedStore.suppressed, true);
	});

	test("action-links suppresses Server-Timing for both malformed and DB-backed lookups", async () => {
		for (const ref of [
			"al1_!",
			`al1_${Buffer.from(`ld:${USER_ID}`).toString("base64url")}`,
		]) {
			const response = await partnerApp.request(
				`${APP_ORIGIN}/api/engine/action-links/${ref}`,
				{ headers: { Cookie: cookie } },
				env(),
			);
			assert.equal(response.status, 404, ref);
			assert.equal(response.headers.get("Server-Timing"), null, ref);
		}
	});

	test("WebSocket 101 upgrade responses stay untouched without crashing on immutable headers", async () => {
		for (const immutable of [false, true]) {
			const headers = new Headers({
				"Cache-Control": "private, no-store",
			});
			let mutated = false;
			if (immutable) {
				headers.set = () => {
					mutated = true;
					throw new TypeError("Headers are immutable");
				};
				headers.append = () => {
					mutated = true;
					throw new TypeError("Headers are immutable");
				};
			}
			const upgradeResponse = {
				status: 101,
				headers,
				body: null,
				bodyUsed: false,
			} as unknown as Response;

			const response = await partnerApp.request(
				`${APP_ORIGIN}/api/engine/live`,
				{
					headers: {
						Cookie: cookie,
						Origin: APP_ORIGIN,
						Upgrade: "websocket",
					},
				},
				{
					...env(),
					LIVE_CHANNEL: {
						getByName: () => ({
							fetch: async () => upgradeResponse,
						}),
					},
				},
			);
			assert.equal(response.status, 101);
			assert.equal(response.headers.get("Server-Timing"), null);
			assert.equal(mutated, false);
		}
	});

	test("immutable non-101 responses safely attach Server-Timing without throwing", async () => {
		const response = await partnerApp.request(
			`${APP_ORIGIN}/api/engine/live`,
			{
				headers: {
					Cookie: cookie,
					Origin: APP_ORIGIN,
					Upgrade: "websocket",
				},
			},
			{
				...env(),
				LIVE_CHANNEL: {
					getByName: () => ({
						fetch: async () => Response.redirect(`${APP_ORIGIN}/next`, 302),
					}),
				},
			},
		);
		assert.equal(response.status, 302);
		assert.equal(response.headers.get("Location"), `${APP_ORIGIN}/next`);
		const metrics = parseTiming(response.headers.get("Server-Timing"));
		assert.equal(metrics.has("total"), true);
	});
});
