import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

const api = "https://api.github.com/repos/DoctorCRE/doctorcre-engine";
const deployRuns =
	"actions/workflows/deploy.yml/runs?branch=main&event=push&per_page=100";
const shaPattern = /^[a-f0-9]{40}$/u;
const sha = z.string().regex(shaPattern);
const runsResponse = z.object({
	workflow_runs: z.array(
		z.object({
			head_sha: sha,
			status: z.string(),
			conclusion: z.string().nullable(),
			created_at: z.string(),
			run_started_at: z.string().nullable(),
		}),
	),
});
const compareStatus = z.object({
	status: z.enum(["ahead", "identical", "behind", "diverged"]),
});
const commitRange = compareStatus.extend({
	ahead_by: z.number().int().nonnegative(),
	commits: z.array(z.object({ sha })),
});
const migrationList = z.object({ migrations: z.array(z.unknown()).nullish() });
const migrationConfig = migrationList.extend({
	env: z.object({ staging: migrationList.nullish() }).nullish(),
});

type Get = (path: string, accept?: string) => Promise<Response>;

function printForwardOnly() {
	console.error(
		"Recovery is forward only: do not revert; turn the live channel setting off and fix forward.",
	);
}

async function readRuns(response: Response) {
	return runsResponse.parse(await response.json()).workflow_runs;
}

async function lastSuccessfulHead(get: Get) {
	let latest: z.infer<typeof runsResponse>["workflow_runs"][number] | undefined;
	for (let page = 1; ; page++) {
		const response = await get(`${deployRuns}&status=success&page=${page}`);
		for (const run of await readRuns(response)) {
			if (
				!latest ||
				(run.run_started_at ?? "") >= (latest.run_started_at ?? "")
			)
				latest = run;
		}
		if (!response.headers.get("link")?.includes('rel="next"')) break;
	}
	if (!latest) throw new Error("No successful deploy config found");
	return latest.head_sha;
}

async function hasMigration(get: Get, target: string) {
	const base = await lastSuccessfulHead(get);
	const comparison = await get(`compare/${base}...${target}`);
	const range = commitRange.parse(await comparison.json());
	if (
		range.status !== "ahead" ||
		range.ahead_by !== range.commits.length ||
		range.commits.at(-1)?.sha !== target
	)
		throw new Error(
			"Could not verify the commit range since the last successful deploy",
		);

	const { experimental_readRawConfig } = await import("wrangler");
	await using scratch = await mkdtempDisposable(
		join(tmpdir(), "foreman-config-"),
	);
	const config = join(scratch.path, "wrangler.jsonc");
	const migrations = async (commit: string) => {
		const response = await get(
			`contents/wrangler.jsonc?ref=${commit}`,
			"application/vnd.github.raw+json",
		);
		await writeFile(config, await response.text());
		const raw = migrationConfig.parse(
			experimental_readRawConfig({ config }).rawConfig,
		);
		const production = raw.migrations ?? [];
		return [production, raw.env?.staging?.migrations ?? production];
	};
	const baseline = await migrations(base);
	for (const { sha } of range.commits.toReversed()) {
		if (!isDeepStrictEqual(baseline, await migrations(sha))) return true;
	}
	return false;
}

async function check(commit: string, waitSeconds: number) {
	const deadline = performance.now() + waitSeconds * 1_000;
	let requestDeadline = deadline;
	const compared = new Map<string, boolean>();
	const get: Get = async (path, accept) => {
		const budget =
			waitSeconds === 0
				? 5_000
				: Math.ceil(Math.min(5_000, requestDeadline - performance.now()));
		if (budget < 1) throw new Error("Deploy confirmation timed out");
		const response = await fetch(`${api}/${path}`, {
			headers: { Accept: accept ?? "application/vnd.github+json" },
			signal: AbortSignal.timeout(budget),
		});
		if (!response.ok)
			throw new Error(`GitHub ${path} returned HTTP ${response.status}`);
		return response;
	};
	const includesCommit = async (head: string) => {
		if (commit === head) return true;
		const cached = compared.get(head);
		if (cached !== undefined) return cached;
		const response = await get(`compare/${commit}...${head}`);
		const { status } = compareStatus.parse(await response.json());
		const contains = status === "ahead" || status === "identical";
		compared.set(head, contains);
		return contains;
	};
	const confirm = (head: string) => {
		console.log(`Deploy and live health check passed for ${head}`);
		return 0;
	};

	for (;;) {
		const finalSample = performance.now() >= deadline;
		// Leave one second of the wrapper's grace period for the process to exit.
		if (finalSample) requestDeadline = deadline + 4_000;
		try {
			const runs = await readRuns(await get(deployRuns));
			runs.sort((left, right) =>
				(right.run_started_at ?? right.created_at).localeCompare(
					left.run_started_at ?? left.created_at,
				),
			);
			const completed = runs.findIndex((run) => run.status === "completed");
			const deployed = runs[completed];
			if (
				deployed?.conclusion === "success" &&
				(await includesCommit(deployed.head_sha))
			)
				return confirm(deployed.head_sha);
			let failed = false;
			if (
				(deployed?.conclusion === "failure" ||
					deployed?.conclusion === "timed_out") &&
				(await includesCommit(deployed.head_sha))
			) {
				const targetDeploy = runs.find(
					(run) => run.head_sha === commit && run.status === "completed",
				);
				if (targetDeploy?.conclusion === "success") return confirm(commit);
				const newer = runs.slice(0, completed);
				failed =
					!newer.some((run) => run.head_sha === commit) &&
					!(
						await Promise.all(newer.map((run) => includesCommit(run.head_sha)))
					).some(Boolean);
			}
			if (failed || finalSample) {
				if (failed)
					console.error(
						`Latest deploy for ${deployed?.head_sha} concluded ${deployed?.conclusion}`,
					);
				if (await hasMigration(get, commit)) {
					printForwardOnly();
					return 3;
				}
				if (failed) return 1;
			}
		} catch (error) {
			console.error(error instanceof Error ? error.message : error);
			if (finalSample) printForwardOnly();
		}
		if (finalSample) break;
		const remaining = deadline - performance.now();
		if (remaining > 0) await delay(Math.min(10_000, Math.ceil(remaining)));
	}
	console.log(`No successful deploy includes ${commit} yet`);
	return 3;
}

const [, , commit, wait] = process.argv;
if (
	!commit ||
	!shaPattern.test(commit) ||
	!wait ||
	!/^\d+$/u.test(wait) ||
	!Number.isSafeInteger(Number(wait))
) {
	console.error("Expected a full commit SHA and a wait in seconds");
	printForwardOnly();
	process.exit(3);
}
process.exit(await check(commit, Number(wait)));
