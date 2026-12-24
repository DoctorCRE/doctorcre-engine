import assert from "node:assert/strict";
import { test } from "node:test";
import { runCli as runLeadRadarCli } from "../lead-radar/runtime.ts";
import { runCli as runMarketingCli } from "../marketing/runtime.ts";
import {
	buildHeartbeatPayload,
	failureKindFor,
	heartbeatPayloadSchema,
	reportJobHeartbeat,
	resolveCommitSha,
	sanitizeFailureKind,
} from "./heartbeat.ts";
import { runCli as runTerritoryRadarCli } from "./runtime.ts";

const env = {
	ENGINE_ORIGIN: "https://engine.example.test",
	ENGINE_ACCESS_CLIENT_ID: "fixture-id",
	ENGINE_ACCESS_CLIENT_SECRET: "fixture-secret",
};
const startMs = Date.parse("2026-12-20T12:00:00.000Z");
const endMs = Date.parse("2026-12-20T12:00:15.000Z");
const privateText =
	"Example Clinic at 12 Example Street refused owner@example.test";

test("reportJobHeartbeat posts valid ok payload, omits failure_kind, and validates against Engine schema", async () => {
	const requests: { url: string; headers: Headers; body: unknown }[] = [];
	const ok = await reportJobHeartbeat({
		env,
		jobName: "territory_radar_collector",
		outcome: "ok",
		failureKind: "ShouldBeOmitted",
		expectedIntervalMinutes: 10_080,
		startedAt: new Date(startMs),
		finishedAt: new Date(endMs),
		commitSha: "abc1234def",
		fetcher: async (input, init) => {
			requests.push({
				url: String(input),
				headers: new Headers(init?.headers),
				body: JSON.parse(String(init?.body)),
			});
			return Response.json({ recorded: true });
		},
	});
	assert.equal(ok, true);
	assert.equal(requests.length, 1);
	const [req] = requests;
	assert.ok(req);
	assert.equal(req.url, "https://engine.example.test/jobs/heartbeat");
	assert.equal(req.headers.get("CF-Access-Client-Id"), "fixture-id");
	assert.equal(req.headers.get("CF-Access-Client-Secret"), "fixture-secret");
	assert.equal(req.headers.get("Engine-Job"), "job_health");
	assert.equal(req.headers.get("Engine-For-User"), null);
	assert.equal(req.headers.get("Content-Type"), "application/json");

	const parsed = heartbeatPayloadSchema.parse(req.body);
	assert.deepEqual(parsed, {
		job_name: "territory_radar_collector",
		outcome: "ok",
		commit_sha: "abc1234def",
		expected_interval_minutes: 10_080,
		started_at: new Date(startMs).toISOString(),
		finished_at: new Date(endMs).toISOString(),
	});
	assert.equal("failure_kind" in (req.body as Record<string, unknown>), false);
});

test("reportJobHeartbeat supports ENGINE_URL fallback and partner-scoped Engine-For-User header", async () => {
	const headersSeen: Headers[] = [];
	const ok = await reportJobHeartbeat({
		env: {
			ENGINE_URL: "https://engine.example.test/",
			ENGINE_ACCESS_CLIENT_ID: "fixture-id",
			ENGINE_ACCESS_CLIENT_SECRET: "fixture-secret",
		},
		jobName: "marketing_linkedin",
		outcome: "ok",
		expectedIntervalMinutes: 1_440,
		forUser: "joe",
		startedAt: new Date(startMs),
		finishedAt: new Date(endMs),
		commitSha: "0123456789abcdef",
		fetcher: async (input, init) => {
			assert.equal(String(input), "https://engine.example.test/jobs/heartbeat");
			headersSeen.push(new Headers(init?.headers));
			return Response.json({ recorded: true });
		},
	});
	assert.equal(ok, true);
	assert.equal(headersSeen[0]?.get("Engine-Job"), "job_health");
	assert.equal(headersSeen[0]?.get("Engine-For-User"), "joe");
});

test("failure_kind sanitization strips business text and clamps out-of-order timestamps", () => {
	assert.equal(sanitizeFailureKind("ECONNRESET"), "ECONNRESET");
	assert.equal(sanitizeFailureKind("HTTP_503"), "HTTP_503");
	assert.equal(sanitizeFailureKind(privateText), "unknown");
	assert.equal(sanitizeFailureKind("owner@example.test"), "unknown");
	assert.equal(sanitizeFailureKind("x".repeat(81)), "unknown");
	assert.equal(sanitizeFailureKind(""), "unknown");
	assert.equal(sanitizeFailureKind(undefined), "unknown");

	assert.equal(failureKindFor(new TypeError(privateText)), "TypeError");
	assert.equal(
		failureKindFor(Object.assign(new Error(privateText), { code: "57P01" })),
		"57P01",
	);
	assert.equal(
		failureKindFor(
			Object.assign(new Error(privateText), { code: privateText }),
		),
		"Error",
	);
	assert.equal(failureKindFor(privateText), "unknown");

	const payload = buildHeartbeatPayload({
		jobName: "lead_radar_daily",
		outcome: "failed",
		failureKind: privateText,
		commitSha: "not-a-sha",
		expectedIntervalMinutes: 2_880,
		startedAt: new Date(endMs),
		finishedAt: new Date(startMs),
	});
	const parsed = heartbeatPayloadSchema.parse(payload);
	assert.equal(parsed.failure_kind, "unknown");
	assert.equal(parsed.commit_sha, undefined);
	assert.equal(parsed.started_at, new Date(endMs).toISOString());
	assert.equal(parsed.finished_at, new Date(endMs).toISOString());
	assert.doesNotMatch(JSON.stringify(parsed), /Example/);
});

test("resolveCommitSha reads current checkout and returns undefined when git fails or returns invalid text", () => {
	const sha = resolveCommitSha();
	assert.ok(sha);
	assert.match(sha, /^[0-9a-f]{7,40}$/);

	const missing = resolveCommitSha(process.cwd(), () => {
		throw new Error("git missing");
	});
	assert.equal(missing, undefined);

	const invalid = resolveCommitSha(process.cwd(), () => "not-a-commit\n");
	assert.equal(invalid, undefined);
});

test("reportJobHeartbeat never throws on network outage, HTTP 503, or missing env", async () => {
	const warnings: unknown[][] = [];
	const warn = (...args: unknown[]) => {
		warnings.push(args);
	};

	const netResult = await reportJobHeartbeat({
		env,
		jobName: "lead_radar_weekly",
		outcome: "ok",
		startedAt: new Date(startMs),
		finishedAt: new Date(endMs),
		commitSha: "abc1234",
		warn,
		fetcher: async () => {
			throw Object.assign(new Error(privateText), { code: "ECONNREFUSED" });
		},
	});
	assert.equal(netResult, false);

	const httpResult = await reportJobHeartbeat({
		env,
		jobName: "lead_radar_weekly",
		outcome: "ok",
		startedAt: new Date(startMs),
		finishedAt: new Date(endMs),
		commitSha: "abc1234",
		warn,
		fetcher: async () => new Response("down", { status: 503 }),
	});
	assert.equal(httpResult, false);

	const envResult = await reportJobHeartbeat({
		env: {},
		jobName: "lead_radar_weekly",
		outcome: "ok",
		startedAt: new Date(startMs),
		finishedAt: new Date(endMs),
		commitSha: "abc1234",
		warn,
	});
	assert.equal(envResult, false);
	assert.equal(warnings.length, 3);
	assert.doesNotMatch(JSON.stringify(warnings), /Example|fixture-secret/);
});

test("territory-radar CLI reports distinct job_name on ok and failed weekly runs", async () => {
	const reported: {
		jobName: string;
		outcome: string;
		failureKind?: string | undefined;
		expectedIntervalMinutes?: number | undefined;
	}[] = [];
	const stdout: string[] = [];

	await runTerritoryRadarCli(["weekly"], {
		env,
		now: () => startMs,
		runWeeklyFn: async () => ({
			schema_version: "territory-radar-receipt.v1",
			run_id: "00000000-0000-4000-8000-000000000001",
			items_new: 1,
			items_updated: 0,
			stage_changes: 0,
			replayed: false,
		}),
		runEditionFn: async () => ({
			edition: "skipped",
			reason: "editor_not_configured",
		}),
		write: (line) => {
			stdout.push(line);
		},
		reportHeartbeat: async (options) => {
			reported.push(options);
			return true;
		},
	});
	assert.equal(reported.length, 1);
	assert.deepEqual(reported[0]?.jobName, "territory_radar_collector");
	assert.deepEqual(reported[0]?.outcome, "ok");
	assert.deepEqual(reported[0]?.expectedIntervalMinutes, 10_080);
	assert.equal(stdout.length, 1);

	await assert.rejects(
		runTerritoryRadarCli(["weekly"], {
			env,
			now: () => startMs,
			runWeeklyFn: async () => {
				throw new TypeError(privateText);
			},
			runEditionFn: async () => ({
				edition: "skipped",
				reason: "editor_not_configured",
			}),
			reportHeartbeat: async (options) => {
				reported.push(options);
				return true;
			},
		}),
		/Example Clinic/,
	);
	assert.equal(reported.length, 2);
	assert.equal(reported[1]?.outcome, "failed");
	assert.equal(reported[1]?.failureKind, "TypeError");
});

test("lead-radar CLI reports cadence-matched daily and weekly heartbeats", async () => {
	const reported: {
		jobName: string;
		outcome: string;
		failureKind?: string | undefined;
		expectedIntervalMinutes?: number | undefined;
	}[] = [];

	await runLeadRadarCli(["daily"], {
		env,
		now: () => startMs,
		runDailyFn: async () => {},
		reportHeartbeat: async (options) => {
			reported.push(options);
			return true;
		},
	});
	await assert.rejects(
		runLeadRadarCli(["weekly"], {
			env,
			now: () => startMs,
			runWeeklyFn: async () => {
				throw new AggregateError([new Error(privateText)], "Lead Radar failed");
			},
			reportHeartbeat: async (options) => {
				reported.push(options);
				return true;
			},
		}),
		/Lead Radar failed/,
	);

	assert.equal(reported.length, 2);
	assert.equal(reported[0]?.jobName, "lead_radar_daily");
	assert.equal(reported[0]?.outcome, "ok");
	assert.equal(reported[0]?.expectedIntervalMinutes, 2_880);
	assert.equal(reported[1]?.jobName, "lead_radar_weekly");
	assert.equal(reported[1]?.outcome, "failed");
	assert.equal(reported[1]?.failureKind, "AggregateError");
	assert.equal(reported[1]?.expectedIntervalMinutes, 10_080);
});

test("marketing CLI reports weekly, revisions, and partner-scoped linkedin heartbeats", async () => {
	const reported: {
		jobName: string;
		outcome: string;
		failureKind?: string | undefined;
		expectedIntervalMinutes?: number | undefined;
		forUser?: string | undefined;
	}[] = [];
	const exitCodes: number[] = [];

	await runMarketingCli(["linkedin", "dell"], {
		env,
		now: () => startMs,
		collectLinkedInFn: async () => ({ outcome: "ok", posts_read: 0 }),
		reportHeartbeat: async (options) => {
			reported.push(options);
			return true;
		},
	});
	await runMarketingCli(["weekly", "/tmp/plan.json"], {
		env,
		now: () => startMs,
		readPlan: async () => ({}),
		runWeeklyPlanFn: async () => [
			{
				slot_id: "00000000-0000-4000-8000-000000000001",
				social_account_id: "00000000-0000-4000-8000-000000000002",
				scheduled_at: "2026-12-21T14:00:00Z",
				findings: ["quality"],
			},
		],
		writeStderr: () => {},
		setExitCode: (code) => {
			exitCodes.push(code);
		},
		reportHeartbeat: async (options) => {
			reported.push(options);
			return true;
		},
	});
	await runMarketingCli(["revisions", "/tmp/plan.json"], {
		env,
		now: () => startMs,
		readPlan: async () => ({}),
		runRevisionsPlanFn: async () => ({
			processed: 0,
			replaced: 0,
			failed: [],
			paused: [],
		}),
		writeStderr: () => {},
		setExitCode: (code) => {
			exitCodes.push(code);
		},
		reportHeartbeat: async (options) => {
			reported.push(options);
			return true;
		},
	});

	assert.equal(reported.length, 3);
	assert.equal(reported[0]?.jobName, "marketing_linkedin");
	assert.equal(reported[0]?.outcome, "ok");
	assert.equal(reported[0]?.expectedIntervalMinutes, 1_440);
	assert.equal(reported[0]?.forUser, "dell");

	assert.equal(reported[1]?.jobName, "marketing_weekly");
	assert.equal(reported[1]?.outcome, "failed");
	assert.equal(reported[1]?.failureKind, "skipped_slots");
	assert.equal(reported[1]?.expectedIntervalMinutes, 10_080);
	assert.deepEqual(exitCodes, [1]);

	assert.equal(reported[2]?.jobName, "marketing_revisions");
	assert.equal(reported[2]?.outcome, "ok");
	assert.equal(reported[2]?.expectedIntervalMinutes, 15);
});

test("a LinkedIn run that stops on Chrome or sign-in reports failed", async () => {
	const reported: Parameters<typeof reportJobHeartbeat>[0][] = [];
	await runMarketingCli(["linkedin", "dell"], {
		env,
		now: () => startMs,
		collectLinkedInFn: async () => ({ outcome: "failed", posts_read: 0 }),
		reportHeartbeat: async (options) => {
			reported.push(options);
			return true;
		},
	});
	await runMarketingCli(["linkedin"], {
		env,
		now: () => startMs,
		collectLinkedInFn: async () => ({
			outcome: "needs_sign_in",
			posts_read: 0,
		}),
		reportHeartbeat: async (options) => {
			reported.push(options);
			return true;
		},
	});
	assert.deepEqual(
		reported.map(({ jobName, outcome, failureKind }) => ({
			jobName,
			outcome,
			failureKind,
		})),
		[
			{
				jobName: "marketing_linkedin",
				outcome: "failed",
				failureKind: "linkedin_failed",
			},
			{
				jobName: "marketing_linkedin",
				outcome: "failed",
				failureKind: "linkedin_needs_sign_in",
			},
		],
	);
});
