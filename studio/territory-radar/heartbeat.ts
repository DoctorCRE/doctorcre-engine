import { execFileSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const JOB_NAME = /^[a-z0-9][a-z0-9_.-]{0,79}$/;
const FAILURE_KIND = /^[A-Za-z0-9_.:-]{1,80}$/;
const COMMIT_SHA = /^[0-9a-f]{7,40}$/;
const HEARTBEAT_ACTOR = "job_health";

export const heartbeatPayloadSchema = z
	.strictObject({
		job_name: z.string().regex(JOB_NAME),
		outcome: z.enum(["ok", "failed"]),
		failure_kind: z.string().regex(FAILURE_KIND).optional(),
		commit_sha: z.string().regex(COMMIT_SHA).optional(),
		expected_interval_minutes: z.int().min(1).max(43_200).optional(),
		started_at: z.iso.datetime({ offset: true }),
		finished_at: z.iso.datetime({ offset: true }),
	})
	.refine(({ outcome, failure_kind }) => outcome === "failed" || !failure_kind)
	.refine(
		({ started_at, finished_at }) =>
			Date.parse(started_at) <= Date.parse(finished_at),
	);

export type HeartbeatPayload = z.infer<typeof heartbeatPayloadSchema>;

export function sanitizeFailureKind(raw: unknown): string {
	return typeof raw === "string" && FAILURE_KIND.test(raw) ? raw : "unknown";
}

export function failureKindFor(error: unknown): string {
	if (
		typeof error === "object" &&
		error !== null &&
		"code" in error &&
		typeof error.code === "string" &&
		FAILURE_KIND.test(error.code)
	)
		return error.code;
	if (error instanceof Error && FAILURE_KIND.test(error.name))
		return error.name;
	return "unknown";
}

const defaultRepoDir = dirname(fileURLToPath(import.meta.url));
const commitCache = new Map<string, string | undefined>();

type GitExec = (
	file: string,
	args: readonly string[],
	options: {
		encoding: "utf8";
		timeout: number;
		stdio: ["ignore", "pipe", "ignore"];
	},
) => string;

export function resolveCommitSha(
	repoDir = defaultRepoDir,
	exec?: GitExec,
): string | undefined {
	if (!exec && commitCache.has(repoDir)) return commitCache.get(repoDir);
	let sha: string | undefined;
	try {
		const run = exec ?? execFileSync;
		const output = String(
			run("git", ["-C", repoDir, "rev-parse", "HEAD"], {
				encoding: "utf8",
				timeout: 2_000,
				stdio: ["ignore", "pipe", "ignore"],
			}),
		)
			.trim()
			.toLowerCase();
		if (COMMIT_SHA.test(output)) sha = output;
	} catch {
		sha = undefined;
	}
	if (!exec) commitCache.set(repoDir, sha);
	return sha;
}

export function buildHeartbeatPayload({
	jobName,
	outcome,
	failureKind,
	commitSha,
	expectedIntervalMinutes,
	startedAt,
	finishedAt,
}: {
	jobName: string;
	outcome: "ok" | "failed";
	failureKind?: string | undefined;
	commitSha?: string | undefined;
	expectedIntervalMinutes?: number | undefined;
	startedAt: Date;
	finishedAt: Date;
}): HeartbeatPayload {
	const startedMs = startedAt.getTime();
	const finished =
		finishedAt.getTime() < startedMs ? new Date(startedMs) : finishedAt;
	const normalizedSha = commitSha?.trim().toLowerCase();
	return heartbeatPayloadSchema.parse({
		job_name: jobName,
		outcome,
		...(outcome === "failed" && {
			failure_kind: sanitizeFailureKind(failureKind),
		}),
		...(normalizedSha &&
			COMMIT_SHA.test(normalizedSha) && { commit_sha: normalizedSha }),
		...(expectedIntervalMinutes !== undefined &&
			Number.isInteger(expectedIntervalMinutes) &&
			expectedIntervalMinutes >= 1 &&
			expectedIntervalMinutes <= 43_200 && {
				expected_interval_minutes: expectedIntervalMinutes,
			}),
		started_at: startedAt.toISOString(),
		finished_at: finished.toISOString(),
	});
}

export type ReportJobHeartbeatOptions = {
	env: Record<string, string | undefined>;
	jobName: string;
	outcome: "ok" | "failed";
	failureKind?: string | undefined;
	expectedIntervalMinutes?: number | undefined;
	startedAt?: Date | undefined;
	finishedAt?: Date | undefined;
	forUser?: string | undefined;
	commitSha?: string | undefined;
	fetcher?: typeof fetch | undefined;
	now?: (() => number) | undefined;
	warn?: ((...args: unknown[]) => void) | undefined;
};

function heartbeatEndpoint(env: Record<string, string | undefined>) {
	const rawOrigin = env.ENGINE_ORIGIN ?? env.ENGINE_URL;
	const clientId = env.ENGINE_ACCESS_CLIENT_ID;
	const clientSecret = env.ENGINE_ACCESS_CLIENT_SECRET;
	if (!rawOrigin || !clientId || !clientSecret) return null;
	const origin = new URL(rawOrigin);
	if (origin.protocol !== "https:") return null;
	return {
		url: new URL("/jobs/heartbeat", origin),
		clientId,
		clientSecret,
	};
}

export async function reportJobHeartbeat({
	env,
	jobName,
	outcome,
	failureKind,
	expectedIntervalMinutes,
	startedAt,
	finishedAt,
	forUser,
	commitSha,
	fetcher = fetch,
	now = Date.now,
	warn = console.warn,
}: ReportJobHeartbeatOptions): Promise<boolean> {
	try {
		const endpoint = heartbeatEndpoint(env);
		if (!endpoint) {
			warn(`heartbeat skipped for ${jobName}: missing_credentials`);
			return false;
		}
		const finished = finishedAt ?? new Date(now());
		const started = startedAt ?? finished;
		const payload = buildHeartbeatPayload({
			jobName,
			outcome,
			failureKind,
			commitSha: commitSha ?? resolveCommitSha(),
			expectedIntervalMinutes,
			startedAt: started,
			finishedAt: finished,
		});
		const headers: Record<string, string> = {
			"CF-Access-Client-Id": endpoint.clientId,
			"CF-Access-Client-Secret": endpoint.clientSecret,
			"Engine-Job": HEARTBEAT_ACTOR,
			"Content-Type": "application/json",
		};
		const owner = forUser?.trim();
		if (owner) headers["Engine-For-User"] = owner;
		const response = await fetcher(endpoint.url, {
			method: "POST",
			headers,
			body: JSON.stringify(payload),
			redirect: "manual",
			signal: AbortSignal.timeout(15_000),
		});
		await response.body?.cancel();
		if (response.ok) return true;
		warn(`heartbeat failed for ${jobName}: HTTP_${response.status}`);
		return false;
	} catch (error) {
		warn(`heartbeat failed for ${jobName}: ${failureKindFor(error)}`);
		return false;
	}
}

export async function withJobHeartbeat<T>(
	{
		env,
		jobName,
		expectedIntervalMinutes,
		forUser,
		reportHeartbeat = reportJobHeartbeat,
		now = Date.now,
		classifyResult,
	}: {
		env: Record<string, string | undefined>;
		jobName: string;
		expectedIntervalMinutes?: number | undefined;
		forUser?: string | undefined;
		reportHeartbeat?: typeof reportJobHeartbeat | undefined;
		now?: (() => number) | undefined;
		classifyResult?: ((result: T) => string | undefined) | undefined;
	},
	work: () => Promise<T>,
): Promise<T> {
	const startedAt = new Date(now());
	try {
		const result = await work();
		const failureKind = classifyResult?.(result);
		await reportHeartbeat({
			env,
			jobName,
			outcome: failureKind ? "failed" : "ok",
			...(failureKind && { failureKind }),
			...(expectedIntervalMinutes !== undefined && { expectedIntervalMinutes }),
			...(forUser && { forUser }),
			startedAt,
			finishedAt: new Date(now()),
		});
		return result;
	} catch (error) {
		await reportHeartbeat({
			env,
			jobName,
			outcome: "failed",
			failureKind: failureKindFor(error),
			...(expectedIntervalMinutes !== undefined && { expectedIntervalMinutes }),
			...(forUser && { forUser }),
			startedAt,
			finishedAt: new Date(now()),
		});
		throw error;
	}
}
