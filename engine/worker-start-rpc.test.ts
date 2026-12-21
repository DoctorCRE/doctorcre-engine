import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const workerEntrypointStub =
	"data:text/javascript,export class WorkerEntrypoint { constructor(_ctx, env) { this.env = env } }";

test("GET /health reports when ClientWebsiteAccess served the first request", async (t) => {
	const hooks = registerHooks({
		resolve(specifier, context, nextResolve) {
			if (specifier === "cloudflare:workers") {
				return {
					url: workerEntrypointStub,
					shortCircuit: true,
				};
			}
			return nextResolve(specifier, context);
		},
	});
	t.after(() => hooks.deregister());
	t.mock.timers.enable({
		apis: ["Date"],
		now: Date.parse("2026-01-01T00:00:00Z"),
	});
	const { default: app, ClientWebsiteAccess } = await import(
		"./worker-entry.ts"
	);
	const id = "made-up-version-id";
	const tag = "a1b2c3d";
	const env = {
		CF_VERSION_METADATA: { id, tag },
		DATABASE_WRITER: { connectionString: "unused" },
	};
	// The stub only needs the bindings that Cloudflare passes to the entrypoint.
	const rpc: unknown = Reflect.construct(ClientWebsiteAccess, [undefined, env]);
	assert.ok(rpc instanceof ClientWebsiteAccess);

	const startedAt = "2026-01-01T00:01:00.000Z";
	t.mock.timers.setTime(Date.parse(startedAt));
	assert.equal(await rpc.redeemGrant("test-site", "invalid-grant"), false);

	t.mock.timers.setTime(Date.parse("2026-01-01T00:02:00Z"));
	const res = await app.request("/health", {}, env);
	assert.equal(res.status, 200);
	assert.deepEqual(await res.json(), {
		ok: true,
		version: id,
		release: tag,
		started_at: startedAt,
	});
});

test("scheduled waits for review close and runs both publishers and paid ads when any rejects", async (t) => {
	const publisherModules = new Set([
		"./marketing/review-close.ts",
		"./marketing/bridge.ts",
		"./marketing/direct-publisher.ts",
		"./marketing/ads/guard.ts",
	]);
	const entry = new URL("./worker-entry.ts?marketing-cron", import.meta.url);
	const stubs = `data:text/javascript,${encodeURIComponent(`
		export const jobs = {};
		export const runReviewClose = (...args) => jobs.reviewClose(...args);
		export const runPublisher = () => jobs.blotato();
		export const runDirectPublisher = () => jobs.direct();
		export const runPaidAds = (...args) => jobs.paidAds(...args);
	`)}`;
	const hooks = registerHooks({
		resolve(specifier, context, nextResolve) {
			if (specifier === "cloudflare:workers")
				return { url: workerEntrypointStub, shortCircuit: true };
			if (context.parentURL === entry.href && publisherModules.has(specifier))
				return { url: stubs, shortCircuit: true };
			return nextResolve(specifier, context);
		},
	});
	t.after(() => hooks.deregister());
	const {
		jobs,
	}: {
		jobs: {
			reviewClose: (env: object, scheduledAt: Date) => Promise<void>;
			blotato: () => Promise<void>;
			direct: () => Promise<void>;
			paidAds: (env: object, scheduledAt: Date) => Promise<void>;
		};
	} = await import(stubs);
	const { default: app }: typeof import("./worker-entry.ts") = await import(
		entry.href
	);
	const scheduledTime = Date.parse("2026-01-01T00:00:00Z");
	const controller = { scheduledTime, cron: "*/15 * * * *", noRetry() {} };
	const warn = t.mock.method(console, "warn", () => {});
	for (const failing of ["blotato", "direct"] as const) {
		warn.mock.resetCalls();
		const close = Promise.withResolvers<void>();
		const calls: string[] = [];
		jobs.paidAds = async (_, at) => {
			assert.equal(at.getTime(), scheduledTime);
			throw new Error("Example paid ads failure");
		};
		jobs.reviewClose = async (_, at) => {
			assert.equal(at.getTime(), scheduledTime);
			calls.push("review close started");
			await close.promise;
			calls.push("review close finished");
		};
		for (const publisher of ["blotato", "direct"] as const) {
			jobs[publisher] = async () => {
				await Promise.resolve();
				calls.push(publisher);
				if (publisher === failing) throw new Error("Example publisher failure");
			};
		}
		const scheduled = app.scheduled(controller, {});
		await Promise.resolve();
		assert.deepEqual(calls, ["review close started"]);
		close.resolve();
		await scheduled;
		assert.deepEqual(calls.slice(0, 2), [
			"review close started",
			"review close finished",
		]);
		assert.deepEqual(calls.slice(2).sort(), ["blotato", "direct"]);
		assert.deepEqual(
			warn.mock.calls.map(({ arguments: args }) => args[0]).sort(),
			[
				failing === "blotato"
					? "Marketing publisher failed:"
					: "Direct publisher failed:",
				"Paid ads failed:",
			].sort(),
		);
	}
});

test("scheduled keeps the Chicago quiet window and catches up morning lists from 05:30", async (t) => {
	const sweeps = new Map([
		["./doc-backup.ts", "dispatchDocBackup"],
		["./marketing/review-close.ts", "runReviewClose"],
		["./marketing/bridge.ts", "runPublisher"],
		["./marketing/direct-publisher.ts", "runDirectPublisher"],
		["./marketing/meta-sync.ts", "runMetaSync"],
		["./marketing/ads/guard.ts", "runPaidAds"],
		["./live/reply-delivery.ts", "reconcileReplyDeadline"],
		["./doc.ts", "dispatchStandingJobs"],
		["./doc-attachments.ts", "cleanQuestionFiles"],
		["./doc-skill-push.ts", "wakePhonePush"],
		["./deals/date-warnings.ts", "runContractDateWarnings"],
		["./morning-digest.ts", "runMorningDigest"],
		["./territory-radar/delivery.ts", "runTerritoryRadar"],
	]);
	const modules = new Map([
		...sweeps,
		["./doc-brief.ts", "buildDailyDocBriefs"],
		["./opportunities/doc-weekly.ts", "buildWeeklyDocLists"],
	]);
	const entry = new URL("./worker-entry.ts?cron-cadence", import.meta.url);
	const stubs = `data:text/javascript,${encodeURIComponent(`
		export const calls = [];
		${[...modules.values()].map((name) => `export const ${name} = async () => { await new Promise((settle) => setImmediate(settle)); calls.push("${name}"); if ("${name}" === "runTerritoryRadar") throw new Error("Example radar failure"); };`).join("\n")}
		export const dispatchClaudeBackup = () => {};
		export const dispatchDueDocBackup = () => {};
		export const dueReplyDelivery = () => {};
	`)}`;
	const hooks = registerHooks({
		resolve(specifier, context, nextResolve) {
			if (specifier === "cloudflare:workers")
				return { url: workerEntrypointStub, shortCircuit: true };
			if (context.parentURL === entry.href && modules.has(specifier))
				return { url: stubs, shortCircuit: true };
			return nextResolve(specifier, context);
		},
	});
	t.after(() => hooks.deregister());
	const { calls }: { calls: string[] } = await import(stubs);
	const { default: app }: typeof import("./worker-entry.ts") = await import(
		entry.href
	);
	const env = { DATABASE_WRITER: { connectionString: "unused" } };
	const warn = t.mock.method(console, "warn", () => {});
	const daily = ["buildDailyDocBriefs"];
	const monday = [...daily, "buildWeeklyDocLists"];
	const all = [...sweeps.values()];
	for (const [time, runs] of [
		["2026-01-02T09:00:00Z", []], // Friday 03:00 CST
		["2026-01-02T11:15:00Z", []], // Friday 05:15 CST
		["2026-01-02T11:30:00Z", daily], // Friday 05:30 CST
		["2026-07-02T10:45:00Z", daily], // Thursday 05:45 CDT
		["2026-01-02T12:00:00Z", [...all, ...daily]], // Friday 06:00 CST
		["2026-01-03T00:15:00Z", [...all, ...daily]], // Friday 18:15 CST
		["2026-07-02T05:00:00Z", all], // Thursday 00:00 CDT
		["2027-01-04T11:30:00Z", monday], // Monday 05:30 CST
		["2027-01-04T12:15:00Z", [...all, ...monday]], // Monday 06:15 CST
	] as const) {
		calls.length = 0;
		await app.scheduled(
			{ scheduledTime: Date.parse(time), cron: "*/15 * * * *", noRetry() {} },
			env,
		);
		assert.deepEqual(calls.toSorted(), runs.toSorted(), time);
	}
	assert.equal(
		warn.mock.calls.filter(
			({ arguments: [label] }) => label === "Territory Radar failed:",
		).length,
		4,
	);
});
