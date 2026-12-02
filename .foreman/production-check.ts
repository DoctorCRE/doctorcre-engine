import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";

const api = "https://api.github.com/repos/DoctorCRE/doctorcre-engine";
const deployRuns =
	"actions/workflows/deploy.yml/runs?branch=main&event=push&per_page=100";
const shaPattern = /^[a-f0-9]{40}$/u;

type Get = (path: string, accept?: string) => Promise<Response>;

function isSha(value: unknown): value is string {
	return typeof value === "string" && shaPattern.test(value);
}

function isObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function object(value: unknown): Record<string, unknown> {
	assert(isObject(value), "Expected a JSON object");
	return value;
}

function array(value: unknown): unknown[] {
	assert(Array.isArray(value), "Expected a JSON array");
	return value;
}

function readComparison(value: unknown) {
	const { status, ahead_by, commits, files } = object(value);
	assert(
		status === "ahead" ||
			status === "identical" ||
			status === "behind" ||
			status === "diverged",
		"Invalid GitHub comparison status",
	);
	return { status, ahead_by, commits, files };
}

function readMigrations(text: string) {
	// Keep quoted strings intact while removing JSONC comments and trailing commas.
	const withoutComments = text.replace(
		/("(?:\\[\s\S]|[^"\\])*")|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/gu,
		(_, string) => string ?? " ",
	);
	const json = withoutComments.replace(
		/("(?:\\[\s\S]|[^"\\])*")|(?<=[^ \t\r\n,[{:])[ \t\r\n]*,(?=[ \t\r\n]*[}\]])/gu,
		(_, string) => string ?? "",
	);
	const config = object(
		JSON.parse(json, (key, value: unknown) => {
			// Wrangler's JSONC parser can read migration fields through this key.
			assert(key !== "__proto__", "Ambiguous __proto__ key in Wrangler config");
			return value;
		}),
	);
	const env = config.env == null ? {} : object(config.env);
	const staging = env.staging == null ? {} : object(env.staging);
	const production = array(config.migrations ?? []);
	return [production, array(staging.migrations ?? production)];
}

function printForwardOnly(error: (message: string) => void) {
	error(
		"Recovery is forward only: do not revert; turn the live channel setting off and fix forward.",
	);
}

async function readRuns(response: Response) {
	return array(object(await response.json()).workflow_runs).map((value) => {
		const { head_sha, status, conclusion, created_at, run_started_at } =
			object(value);
		assert(
			isSha(head_sha) &&
				typeof status === "string" &&
				(conclusion === null || typeof conclusion === "string") &&
				typeof created_at === "string" &&
				(run_started_at === null || typeof run_started_at === "string"),
			"Invalid GitHub deploy run",
		);
		return { head_sha, status, conclusion, created_at, run_started_at };
	});
}

async function lastSuccessfulHead(get: Get) {
	let latest: Awaited<ReturnType<typeof readRuns>>[number] | undefined;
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
	const range = readComparison(await comparison.json());
	const commits = array(range.commits).map((commit) => {
		const { sha } = object(commit);
		assert(isSha(sha), "Invalid GitHub comparison commit");
		return sha;
	});
	if (
		range.status !== "ahead" ||
		range.ahead_by !== commits.length ||
		commits.at(-1) !== target
	)
		throw new Error(
			"Could not verify the commit range since the last successful deploy",
		);

	const files = range.files;
	// The compare file list only shows the net change across the range.
	if (
		commits.length === 1 &&
		Array.isArray(files) &&
		files.length < 300 &&
		files.every(
			(file) =>
				typeof file === "object" &&
				file !== null &&
				"filename" in file &&
				typeof file.filename === "string" &&
				file.filename !== "wrangler.jsonc" &&
				!(
					"previous_filename" in file &&
					file.previous_filename === "wrangler.jsonc"
				),
		)
	)
		return false;

	const migrations = async (commit: string) => {
		const response = await get(
			`contents/wrangler.jsonc?ref=${commit}`,
			"application/vnd.github.raw+json",
		);
		return readMigrations(await response.text());
	};
	const baseline = await migrations(base);
	for (const sha of commits.toReversed()) {
		if (!isDeepStrictEqual(baseline, await migrations(sha))) return true;
	}
	return false;
}

export async function checkProduction(
	commit: string | undefined,
	wait: string | undefined,
	{
		now = () => performance.now(),
		sleep = delay,
		fetch = globalThis.fetch,
		log = console.log,
		error = console.error,
		token = (process.env.GH_TOKEN || process.env.GITHUB_TOKEN || "").trim(),
	}: {
		now?: () => number;
		sleep?: (ms: number) => Promise<void>;
		fetch?: typeof globalThis.fetch;
		log?: (message: string) => void;
		error?: (message: unknown) => void;
		token?: string;
	} = {},
) {
	if (
		!isSha(commit) ||
		!wait ||
		!/^\d+$/u.test(wait) ||
		!Number.isSafeInteger(Number(wait))
	) {
		error("Expected a full commit SHA and a wait in seconds");
		printForwardOnly(error);
		return 3;
	}
	const waitSeconds = Number(wait);
	const deadline = now() + waitSeconds * 1_000;
	let requestDeadline = deadline;
	const compared = new Map<string, boolean>();
	const get: Get = async (path, accept) => {
		const budget =
			waitSeconds === 0
				? 5_000
				: Math.ceil(Math.min(5_000, requestDeadline - now()));
		if (budget < 1) throw new Error("Deploy confirmation timed out");
		const headers: Record<string, string> = {
			Accept: accept ?? "application/vnd.github+json",
		};
		if (token) headers.Authorization = `Bearer ${token}`;
		const response = await fetch(`${api}/${path}`, {
			headers,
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
		const { status } = readComparison(await response.json());
		const contains = status === "ahead" || status === "identical";
		compared.set(head, contains);
		return contains;
	};
	const confirm = (head: string) => {
		log(`Deploy and live health check passed for ${head}`);
		return 0;
	};

	for (;;) {
		const finalSample = now() >= deadline;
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
					error(
						`Latest deploy for ${deployed?.head_sha} concluded ${deployed?.conclusion}`,
					);
				if (await hasMigration(get, commit)) {
					printForwardOnly(error);
					return 3;
				}
				if (failed) return 1;
			}
		} catch (cause) {
			error(cause instanceof Error ? cause.message : cause);
			if (finalSample) printForwardOnly(error);
		}
		if (finalSample) break;
		const remaining = deadline - now();
		if (remaining > 0) await sleep(Math.min(10_000, Math.ceil(remaining)));
	}
	log(`No successful deploy includes ${commit} yet`);
	return 3;
}

if (import.meta.main) {
	const [, , commit, wait] = process.argv;
	process.exit(await checkProduction(commit, wait));
}
