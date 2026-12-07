import assert from "node:assert/strict";
import test from "node:test";
import type { MonitorState } from "./monitor.ts";
import worker, { UptimeLedger } from "./worker.ts";

const MINUTE = 60_000;
const NOON = Date.UTC(2026, 0, 2, 18);
const APP = "https://app.example.test";
const ENGINE = "https://engine.example.test";
const JOBS = "https://jobs.example.test";
const PING = "https://hc-ping.com/00000000-0000-4000-8000-000000000001";
const publicConfig = {
	APP_ORIGIN: APP,
	APP_ENVIRONMENT: "production",
	ENGINE_ORIGIN: ENGINE,
};
const CADENCE = "/jobs/cadence?collection=next_steps&status=open&limit=1";
const release = {
	service: "doctorcre-app",
	environment: "production",
	source_commit: "a".repeat(40),
	provider_version_id: "00000000-0000-4000-8000-000000000002",
	route_contract: { schema: "doctorcre-app-routes.v1", version: "1.2.3" },
};

function fixture(start = NOON) {
	let now = start;
	let stored: MonitorState | undefined;
	const calls: string[] = [];
	const pings: string[] = [];
	const attempts: string[] = [];
	const unexpected: string[] = [];
	const upstream = {
		app: Response.json(release),
		health: Response.json({ ok: true, version: "engine-version" }),
		jobs: Response.json({ items: [], next_cursor: null }),
		alertUnavailable: false,
	};
	const config = {
		...publicConfig,
		ENGINE_JOBS_ORIGIN: JOBS,
		ENGINE_ACCESS_CLIENT_ID: "fixture-id",
		ENGINE_ACCESS_CLIENT_SECRET: "fixture-secret",
		UPTIME_HEALTHCHECKS_PING_URL: PING,
	};
	const fetcher: typeof fetch = async (input, init) => {
		const request = new Request(input, init);
		const url = new URL(request.url);
		calls.push(request.url);
		if (request.redirect !== "manual") unexpected.push("followed redirects");
		if (url.origin !== JOBS && request.headers.has("CF-Access-Client-Secret"))
			unexpected.push("forwarded the Engine secret");
		switch (request.url) {
			case `${APP}/app-release`:
				return upstream.app.clone();
			case `${ENGINE}/health`:
				return upstream.health.clone();
			case `${JOBS}${CADENCE}`:
				if (
					request.method !== "GET" ||
					request.headers.get("CF-Access-Client-Id") !== "fixture-id" ||
					request.headers.get("CF-Access-Client-Secret") !== "fixture-secret" ||
					request.headers.get("Engine-Job") !== "cadence"
				) {
					unexpected.push("wrong authenticated request");
					return new Response(null, { status: 401 });
				}
				return upstream.jobs.clone();
			case PING:
			case `${PING}/fail`: {
				if (request.method !== "POST") unexpected.push("wrong ping method");
				const body = await request.text();
				attempts.push(body);
				if (upstream.alertUnavailable)
					return new Response("Unavailable", { status: 503 });
				pings.push(body);
				return new Response("OK");
			}
			default:
				unexpected.push(request.url);
				return new Response(null, { status: 404 });
		}
	};
	const newLedger = () =>
		new UptimeLedger(
			{
				storage: {
					get: async () => structuredClone(stored),
					put: async (_key, state) => {
						stored = structuredClone(state);
					},
				},
			},
			config,
			{ fetcher, now: () => now },
		);
	let ledger = newLedger();
	const env = { ...config, UPTIME_LEDGER: { getByName: () => ledger } };
	return {
		upstream,
		calls,
		pings,
		attempts,
		unexpected,
		restart: () => {
			ledger = newLedger();
		},
		setTime: (time: number) => {
			now = time;
		},
		tick: (minute: number) => {
			now = start + minute * MINUTE;
			return worker.scheduled({ scheduledTime: now }, env);
		},
		request: (path: string, method = "GET") =>
			worker.fetch(
				new Request(`https://uptime.example.test${path}`, { method }),
				env,
			),
	};
}

test("the scheduled Worker accepts the supported App release and authenticated Engine read", async () => {
	const f = fixture();
	assert.equal((await f.request("/healthz")).status, 503);
	assert.equal((await f.request("/tick", "POST")).status, 404);
	assert.equal((await f.request("/unknown")).status, 404);
	await f.tick(0);
	await f.tick(0);
	const response = await f.request("/healthz");
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("cache-control"), "no-store");
	const body = await response.json<{
		checks: { name: string; reason: string }[];
	}>();
	assert.deepEqual(
		body.checks.map(({ name, reason }) => [name, reason]),
		[
			["app-release", "ok"],
			["engine-health", "ok"],
			["engine-jobs", "ok"],
		],
	);
	assert.deepEqual(
		f.calls.sort(),
		[
			`${APP}/app-release`,
			`${ENGINE}/health`,
			`${JOBS}${CADENCE}`,
			PING,
		].sort(),
	);
	assert.deepEqual(f.unexpected, []);
	f.setTime(NOON + 3 * MINUTE);
	assert.equal((await f.request("/healthz")).status, 503);
});

test("healthy ticks check both public endpoints every minute and jobs every 15 minutes", async () => {
	const f = fixture();
	for (let minute = 0; minute <= 15; minute++) {
		const before = f.calls.length;
		await f.tick(minute);
		const boundary = minute % 15 === 0;
		const expected = [`${APP}/app-release`, `${ENGINE}/health`, PING];
		if (boundary) expected.push(`${JOBS}${CADENCE}`);
		assert.deepEqual(f.calls.slice(before).sort(), expected.sort());
		const response = await f.request("/healthz");
		assert.equal(response.status, 200);
		const { checks } = await response.json<{
			checks: MonitorState["checks"];
		}>();
		assert.deepEqual(
			checks.find(({ name }) => name === "engine-jobs"),
			{
				name: "engine-jobs",
				ok: boundary ? true : null,
				reason: boundary ? "ok" : "skipped_cadence_interval",
			},
		);
	}
});

test("a cadence failure is rechecked each minute until immediate recovery", async () => {
	const f = fixture(NOON - 15 * MINUTE);
	await f.tick(0);
	f.upstream.jobs = new Response(null, { status: 503 });
	for (const minute of [15, 16, 17]) {
		const before = f.calls.length;
		await f.tick(minute);
		assert.ok(f.calls.slice(before).includes(`${JOBS}${CADENCE}`));
		assert.equal(
			f.pings.filter((body) => body.startsWith("DOWN")).length,
			Number(minute === 17),
		);
	}
	assert.match(f.pings.at(-1) ?? "", /DOWN.*engine-jobs=http_503/);
	f.upstream.jobs = Response.json({ items: [], next_cursor: null });
	await f.tick(18);
	assert.match(f.pings.at(-1) ?? "", /^RECOVERED/);
	assert.equal((await f.request("/healthz")).status, 200);
	const before = f.calls.length;
	await f.tick(19);
	assert.ok(!f.calls.slice(before).includes(`${JOBS}${CADENCE}`));
});

test("a public-only incident recovers between cadence probes", async () => {
	const f = fixture();
	await f.tick(0);
	f.upstream.health = new Response(null, { status: 503 });
	for (const minute of [13, 14, 15]) await f.tick(minute);
	assert.match(f.pings.at(-1) ?? "", /^DOWN/);
	f.upstream.health = Response.json({ ok: true, version: "engine-version" });
	const before = f.calls.length;
	await f.tick(16);
	assert.ok(!f.calls.slice(before).includes(`${JOBS}${CADENCE}`));
	assert.match(f.pings.at(-1) ?? "", /^RECOVERED/);
	assert.equal((await f.request("/healthz")).status, 200);
});

for (const { name, trip, reason } of [
	{
		name: "app-release",
		trip: (f: ReturnType<typeof fixture>) => {
			f.upstream.app = Response.json({
				...release,
				route_contract: { schema: "wrong", version: "1.2.3" },
			});
		},
		reason: "wrong_shape",
	},
	{
		name: "engine-health",
		trip: (f: ReturnType<typeof fixture>) => {
			f.upstream.health = new Response(null, { status: 503 });
		},
		reason: "http_503",
	},
	{
		name: "engine-jobs",
		trip: (f: ReturnType<typeof fixture>) => {
			f.upstream.jobs = Response.redirect(
				"https://old-service.example.test/login",
			);
		},
		reason: "http_302",
	},
]) {
	test(`${name} sends one outage alert after three failing minutes`, async () => {
		const f = fixture();
		trip(f);
		await f.tick(0);
		await f.tick(1);
		await f.tick(1);
		assert.equal(f.calls.filter((call) => call === `${PING}/fail`).length, 0);
		await f.tick(2);
		await f.tick(3);
		assert.equal(f.calls.filter((call) => call === `${PING}/fail`).length, 1);
		assert.match(f.pings.at(-1) ?? "", new RegExp(`DOWN.*${name}=${reason}`));
		assert.equal((await f.request("/healthz")).status, 503);
		assert.deepEqual(f.unexpected, []);
	});
}

test("App and Engine identity fields are checked independently", async () => {
	const f = fixture();
	for (const [minute, change] of [
		{ source_commit: "invalid" },
		{ provider_version_id: "" },
		{ environment: "staging" },
	].entries()) {
		f.upstream.app = Response.json({ ...release, ...change });
		await f.tick(minute);
		const response = await f.request("/healthz");
		const status = await response.json<{
			checks: { name: string; reason: string }[];
		}>();
		assert.equal(
			status.checks.find((check) => check.name === "app-release")?.reason,
			"wrong_shape",
		);
	}
	f.upstream.app = Response.json(release);
	f.upstream.health = Response.json({ ok: true, version: "" });
	f.upstream.jobs = Response.json({ items: [] });
	await f.tick(15);
	const response = await f.request("/healthz");
	const status = await response.json<{ checks: { reason: string }[] }>();
	assert.deepEqual(
		status.checks.map((check) => check.reason),
		["ok", "wrong_shape", "wrong_shape"],
	);
	assert.deepEqual(f.unexpected, []);
});

test("a missed minute resets the failure streak before an incident opens", async () => {
	const f = fixture();
	f.upstream.health = new Response(null, { status: 503 });
	for (const minute of [0, 1, 3, 4]) await f.tick(minute);
	assert.ok(f.pings.every((body) => !body.startsWith("DOWN")));
	await f.tick(5);
	assert.equal(f.pings.filter((body) => body.startsWith("DOWN")).length, 1);
	assert.deepEqual(f.unexpected, []);
});

test("retry and recovery settle the same incident after a restart and repeated ticks", async () => {
	const f = fixture();
	f.upstream.app = Response.json({
		...release,
		source_commit: "bad",
		provider_version_id: null,
	});
	await f.tick(0);
	await f.tick(1);
	f.upstream.alertUnavailable = true;
	await f.tick(2);
	const outage = await (await f.request("/healthz")).json<{
		active_incident: string;
		pending_alerts: number;
	}>();
	assert.ok(outage.active_incident);
	assert.equal(outage.pending_alerts, 1);
	f.restart();
	f.upstream.alertUnavailable = false;
	await Promise.all([f.tick(2), f.tick(2)]);
	await f.tick(1);
	assert.equal(f.attempts.filter((body) => body.startsWith("DOWN")).length, 2);
	assert.equal(f.pings.filter((body) => body.startsWith("DOWN")).length, 1);
	assert.equal(f.calls.filter((url) => url === `${APP}/app-release`).length, 3);

	f.upstream.app = Response.json(release);
	f.upstream.alertUnavailable = true;
	await f.tick(3);
	assert.equal((await f.request("/healthz")).status, 503);
	f.restart();
	f.upstream.alertUnavailable = false;
	await Promise.all([f.tick(3), f.tick(3)]);

	const recovered = await f.request("/healthz");
	assert.equal(recovered.status, 200);
	const health = await recovered.json<{
		active_incident: string | null;
		pending_alerts: number;
		last_incident: { id: string; phase: string };
	}>();
	assert.equal(health.active_incident, null);
	assert.equal(health.pending_alerts, 0);
	assert.equal(health.last_incident.id, outage.active_incident);
	assert.equal(health.last_incident.phase, "closed");
	const notices = f.pings.filter((body) => /^(DOWN|RECOVERED)/.test(body));
	assert.equal(notices.length, 2);
	assert.ok(notices.every((body) => body.includes(outage.active_incident)));
	assert.deepEqual(f.unexpected, []);
});

test("a renewed outage after rejected recovery keeps the original incident", async () => {
	const f = fixture();
	f.upstream.health = new Response(null, { status: 503 });
	for (const minute of [0, 1, 2]) await f.tick(minute);
	const { active_incident: id } = await (await f.request("/healthz")).json<{
		active_incident: string;
	}>();
	assert.ok(id);

	f.upstream.health = Response.json({ ok: true, version: "engine-version" });
	f.upstream.alertUnavailable = true;
	await f.tick(3);
	assert.match(f.attempts.at(-1) ?? "", /^RECOVERED/);
	f.upstream.alertUnavailable = false;
	f.upstream.health = new Response(null, { status: 503 });
	for (const minute of [4, 5, 6]) await f.tick(minute);

	const outage = await f.request("/healthz");
	assert.equal(outage.status, 503);
	const state = await outage.json<{ active_incident: string }>();
	assert.equal(state.active_incident, id);
	assert.equal(f.pings.filter((body) => body.startsWith("DOWN")).length, 1);

	f.upstream.health = Response.json({ ok: true, version: "engine-version" });
	await f.tick(7);
	const recovery = await f.request("/healthz");
	assert.equal(recovery.status, 200);
	assert.deepEqual(
		(await recovery.json<{ last_incident: unknown }>()).last_incident,
		{ id, phase: "closed" },
	);
	const notices = f.pings.filter((body) => /^(DOWN|RECOVERED)/.test(body));
	assert.equal(notices.length, 2);
	assert.ok(notices.every((body) => body.includes(id)));
	assert.match(notices[1] ?? "", /Recovered 2026-01-02T18:07:00\.000Z/);
	assert.deepEqual(f.unexpected, []);
});

for (const renewedFailure of [true, false]) {
	test(
		renewedFailure
			? "a skipped Engine read cannot clear a renewed failure after rejected recovery"
			: "the quiet window defers retrying a rejected recovery until a complete sample",
		async () => {
			const f = fixture(Date.UTC(2026, 0, 2, 6, 55));
			f.upstream.jobs = new Response(null, { status: 503 });
			for (const minute of [0, 1, 2]) await f.tick(minute);
			const { active_incident: id } = await (await f.request("/healthz")).json<{
				active_incident: string;
			}>();
			assert.ok(id);

			f.upstream.jobs = Response.json({ items: [], next_cursor: null });
			f.upstream.alertUnavailable = true;
			await f.tick(3);
			assert.match(f.attempts.at(-1) ?? "", /^RECOVERED/);
			f.upstream.alertUnavailable = false;
			if (renewedFailure) {
				f.upstream.jobs = new Response(null, { status: 503 });
				await f.tick(4);
			}

			await f.tick(5);
			const outage = await f.request("/healthz");
			assert.equal(outage.status, 503);
			const state = await outage.json<{ active_incident: string }>();
			assert.equal(state.active_incident, id);
			assert.equal(
				f.attempts.filter((body) => body.startsWith("RECOVERED")).length,
				1,
			);

			f.upstream.jobs = Response.json({ items: [], next_cursor: null });
			await f.tick(305);
			assert.equal((await f.request("/healthz")).status, 200);
			const notices = f.pings.filter((body) => /^(DOWN|RECOVERED)/.test(body));
			assert.equal(notices.length, 2);
			assert.ok(notices.every((body) => body.includes(id)));
			assert.deepEqual(f.unexpected, []);
		},
	);
}

test("the quiet window skips only the database probe and waits for a complete recovery", async () => {
	const f = fixture(Date.UTC(2026, 0, 2, 6, 57));
	f.upstream.jobs = new Response(null, { status: 503 });
	await f.tick(0);
	await f.tick(1);
	await f.tick(2);
	f.upstream.jobs = Response.json({ items: [], next_cursor: null });
	await f.tick(3);
	const outage = await f.request("/healthz");
	assert.equal(outage.status, 503);
	const state = await outage.json<{ last_incident: { phase: string } }>();
	assert.equal(state.last_incident.phase, "open");
	assert.equal(
		f.calls.filter((call) => call === `${JOBS}${CADENCE}`).length,
		3,
	);
	assert.equal(f.calls.filter((call) => call === `${ENGINE}/health`).length, 4);
	assert.equal(
		f.pings.filter((body) => body.startsWith("RECOVERED")).length,
		0,
	);
	await f.tick(303);
	assert.equal((await f.request("/healthz")).status, 200);
	assert.equal(
		f.pings.filter((body) => body.startsWith("RECOVERED")).length,
		1,
	);
	assert.deepEqual(f.unexpected, []);
});

test("ledger requests have deadlines and health reads honor caller cancellation", async (t) => {
	const deadlines: AbortController[] = [];
	t.mock.method(AbortSignal, "timeout", (ms: number) => {
		assert.ok(ms > 0 && ms < MINUTE);
		const deadline = new AbortController();
		deadlines.push(deadline);
		return deadline.signal;
	});
	const caller = new AbortController();
	const signals: AbortSignal[] = [];
	const UPTIME_LEDGER = {
		getByName: () => ({
			async fetch(input: Request) {
				signals.push(input.signal);
				return new Response(null, { status: 204 });
			},
		}),
	};
	const env = { ...publicConfig, UPTIME_LEDGER };
	await worker.scheduled({ scheduledTime: NOON }, env);
	await worker.fetch(
		new Request("https://uptime.example.test/healthz", {
			signal: caller.signal,
		}),
		env,
	);
	assert.equal(deadlines.length, 2);
	deadlines[0]?.abort(new DOMException("deadline", "TimeoutError"));
	assert.equal(signals[0]?.reason?.name, "TimeoutError");
	assert.equal(signals[1]?.aborted, false);
	caller.abort();
	assert.equal(signals[1]?.reason?.name, "AbortError");
	await worker.fetch(new Request("https://uptime.example.test/healthz"), env);
	deadlines[2]?.abort(new DOMException("deadline", "TimeoutError"));
	assert.equal(signals[2]?.reason?.name, "TimeoutError");
});

test("a tick storage failure is reported and does not poison subsequent ticks", async (t) => {
	const log = t.mock.method(console, "error", () => {});
	const storageError = new Error("synthetic private storage details");
	let fail = true;
	const ledger = new UptimeLedger(
		{
			storage: {
				async get() {
					if (fail) throw storageError;
					return undefined;
				},
				async put() {},
			},
		},
		publicConfig,
		{ fetcher: async () => new Response(null, { status: 503 }) },
	);
	const env = { ...publicConfig, UPTIME_LEDGER: { getByName: () => ledger } };
	await assert.rejects(
		worker.scheduled({ scheduledTime: NOON }, env),
		storageError,
	);
	assert.equal(log.mock.callCount(), 1);
	assert.doesNotMatch(
		JSON.stringify(log.mock.calls[0]?.arguments),
		/synthetic private/,
	);
	fail = false;
	await worker.scheduled({ scheduledTime: NOON + MINUTE }, env);
});
