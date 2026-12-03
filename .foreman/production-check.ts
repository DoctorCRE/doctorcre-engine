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

export async function checkEnginePush(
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

const combinedRuns = deployRuns.replace("event=push", "event=workflow_run");
const appOrigin = "https://app.doctorcre.com";
const engineOrigin = "https://doctorcre-engine.joe-bookout-carr-us.workers.dev";
const versionPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;

type Options = NonNullable<Parameters<typeof checkEnginePush>[2]>;
type Attempt = {
	id: number;
	attempt: number;
	source: string;
	started: string;
	completed: boolean;
	conclusion: unknown;
};

async function readAttempts(response: Response): Promise<Attempt[]> {
	return array(object(await response.json()).workflow_runs)
		.flatMap((value) => {
			const run = object(value);
			if (run.event !== "workflow_run" || run.head_branch !== "main") return [];
			const [, source] =
				/^deploy ([a-f0-9]{40})$/u.exec(String(run.display_title)) ?? [];
			if (!source) return [];
			const {
				id,
				run_attempt,
				run_started_at,
				created_at,
				status,
				conclusion,
			} = run;
			const started = run_started_at ?? created_at;
			assert(typeof id === "number" && Number.isSafeInteger(id) && id > 0);
			assert(
				typeof run_attempt === "number" &&
					Number.isSafeInteger(run_attempt) &&
					run_attempt > 0,
			);
			assert(typeof started === "string" && typeof status === "string");
			return [
				{
					id,
					attempt: run_attempt,
					source,
					started,
					completed: status === "completed",
					conclusion,
				},
			];
		})
		.sort(
			(left, right) =>
				right.started.localeCompare(left.started) || right.id - left.id,
		);
}

type Result =
	| {
			kind: "verified";
			source: string;
			engineVersion: string;
			appVersion: string;
			alreadyLive: boolean;
	  }
	| {
			kind:
				| "skipped"
				| "partial"
				| "migration"
				| "failed"
				| "blocked"
				| "pending"
				| "irrelevant";
	  };

async function inspectAttempt(get: Get, run: Attempt): Promise<Result> {
	const route = `actions/runs/${run.id}/attempts/${run.attempt}/jobs?per_page=100`;
	const jobs = array(object(await (await get(route)).json()).jobs).map(object);
	const publish = jobs.find((job) => job.name === "Publish Workers");
	const selection = jobs.find((job) => job.name === "Select checked source");
	const steps = (value: unknown) =>
		value == null ? [] : array(value).map(object);
	const selected = steps(selection?.steps);
	const published = steps(publish?.steps);
	const succeeded = (name: string) =>
		published.some(
			(step) => step.name === name && step.conclusion === "success",
		);
	if (
		selected.some(
			(step) =>
				step.name === "Superseded without deploying" &&
				step.conclusion === "success",
		)
	) {
		return { kind: "skipped" };
	}
	if (selection?.conclusion === "skipped") return { kind: "irrelevant" };
	const pair = published.find(
		(step) =>
			step.conclusion === "success" &&
			String(step.name).startsWith("Both Workers verified "),
	);
	const [, , , engineVersion, appVersion, extra] = String(pair?.name).split(
		" ",
	);
	if (
		run.conclusion === "success" &&
		publish?.conclusion === "success" &&
		succeeded("Engine production verified") &&
		succeeded("Verify App production") &&
		succeeded("Run production Chromium smoke") &&
		!extra &&
		typeof engineVersion === "string" &&
		typeof appVersion === "string" &&
		versionPattern.test(engineVersion) &&
		versionPattern.test(appVersion)
	) {
		return {
			kind: "verified",
			source: run.source,
			engineVersion,
			appVersion,
			alreadyLive: succeeded("App production was already live"),
		};
	}
	if (
		published.some(
			(step) =>
				(step.name === "Deploy Engine staging migrations" ||
					step.name === "Deploy Engine production migrations") &&
				["success", "failure", "cancelled", "timed_out"].includes(
					String(step.conclusion),
				),
		)
	) {
		return { kind: "migration" };
	}
	if (succeeded("Engine production verified")) return { kind: "partial" };
	if (["failure", "timed_out"].includes(String(run.conclusion))) {
		const stageFailed = published.some(
			(step) =>
				[
					"Deploy Engine staging",
					"Deploy Engine production",
					"Deploy App staging",
					"Verify App staging",
				].includes(String(step.name)) &&
				["failure", "timed_out"].includes(String(step.conclusion)),
		);
		return { kind: stageFailed ? "failed" : "blocked" };
	}
	return { kind: "pending" };
}

export async function checkProduction(
	commit: string | undefined,
	wait: string | undefined,
	options: Options = {},
) {
	const {
		now = () => performance.now(),
		sleep = delay,
		fetch = globalThis.fetch,
		log = console.log,
		error = console.error,
		token = (process.env.GH_TOKEN || process.env.GITHUB_TOKEN || "").trim(),
	} = options;
	if (
		!isSha(commit) ||
		!wait ||
		!/^\d+$/u.test(wait) ||
		!Number.isSafeInteger(Number(wait))
	) {
		error("Expected a full commit SHA and a wait in seconds");
		return 3;
	}
	const seconds = Number(wait);
	const deadline = now() + seconds * 1_000;
	let requestDeadline = deadline;
	const request = async (url: string, headers: Record<string, string>) => {
		const budget = Math.ceil(Math.min(5_000, requestDeadline - now()));
		if (budget < 1) throw new Error("Deploy confirmation timed out");
		const response = await fetch(url, {
			headers,
			signal: AbortSignal.timeout(budget),
			redirect: "error",
		});
		if (!response.ok)
			throw new Error(
				`${new URL(url).pathname} returned HTTP ${response.status}`,
			);
		return response;
	};
	const get: Get = (path, accept = "application/vnd.github+json") =>
		request(`${api}/${path}`, {
			Accept: accept,
			...(token && { Authorization: `Bearer ${token}` }),
		});

	const comparisons = new Map<string, boolean>();
	const includesCommit = async (source: string) => {
		if (source === commit) return true;
		const cached = comparisons.get(source);
		if (cached !== undefined) return cached;
		const { status } = readComparison(
			await (await get(`compare/${commit}...${source}`)).json(),
		);
		const includes = status === "ahead" || status === "identical";
		comparisons.set(source, includes);
		return includes;
	};
	const inspected = new Map<string, Result>();
	const evidence = async (run: Attempt) => {
		const key = `${run.id}/${run.attempt}`;
		const cached = inspected.get(key);
		if (cached) return cached;
		const result = await inspectAttempt(get, run);
		inspected.set(key, result);
		return result;
	};
	const livePair = async () => {
		const [engine, app] = await Promise.all([
			request(`${engineOrigin}/health`, { "Cache-Control": "no-cache" }).then(
				async (res) => object(await res.json()),
			),
			request(`${appOrigin}/app-release`, {
				"Cache-Control": "no-cache",
				"x-doctorcre-release-reader": "1",
			}).then(async (res) => object(await res.json())),
		]);
		if (
			engine.ok !== true ||
			!versionPattern.test(String(engine.version)) ||
			app.service !== "doctorcre-app" ||
			app.environment !== "production" ||
			!isSha(app.source_commit) ||
			!versionPattern.test(String(app.provider_version_id))
		) {
			throw new Error(
				"Both production Workers must report healthy release identities",
			);
		}
		return {
			engine: engine.release,
			app: app.source_commit,
			engineVersion: engine.version,
			appVersion: app.provider_version_id,
		};
	};

	for (;;) {
		const finalSample = now() >= deadline;
		if (finalSample) requestDeadline = now() + 15_000;
		try {
			const attempts = await readAttempts(await get(combinedRuns));
			let pending = false;
			let latest: Result = { kind: "irrelevant" };
			let latestSource: string | undefined;
			let live: Awaited<ReturnType<typeof livePair>> | undefined;
			let migration = false;
			for (const run of attempts) {
				if (!(await includesCommit(run.source))) continue;
				if (!run.completed) {
					pending = true;
					continue;
				}
				const seen = await evidence(run);
				if (seen.kind === "irrelevant") continue;
				if (latest.kind === "irrelevant") {
					latest = seen;
					latestSource = run.source;
				}
				if (seen.kind === "migration") migration = true;
				if (seen.kind !== "verified" && run.attempt > 1) {
					const previous = await evidence({ ...run, attempt: run.attempt - 1 });
					if (previous.kind === "migration") migration = true;
				}
				if (seen.kind === "verified") {
					live ??= await livePair();
					if (
						live.engine === seen.source &&
						live.app === seen.source &&
						live.engineVersion === seen.engineVersion &&
						live.appVersion === seen.appVersion
					) {
						log(
							`Engine and App production verified at ${seen.source}${seen.alreadyLive ? " (App already live)" : ""}`,
						);
						return 0;
					}
					if (latest.kind === "verified" && live.engine !== live.app)
						latest = { kind: "partial" };
					if (live.engine !== live.app) break;
				}
			}

			if (migration && (!pending || finalSample)) {
				printForwardOnly(error);
				return 3;
			}
			if (latest.kind === "failed" && !pending && latestSource === commit) {
				error("Combined deploy failed before Engine production verification");
				return 1;
			}
			if (finalSample) {
				if (latest.kind === "partial")
					error(
						"Partial deploy: Engine production verified, App production unconfirmed",
					);
				if (latest.kind === "skipped")
					log("Superseded deploy skipped without publishing both Workers");
				if (latest.kind === "blocked")
					error(
						"Combined deployment failed before a Worker deployment leg was verified",
					);
				if (latest.kind === "irrelevant" && !pending) {
					const legacy = await checkEnginePush(commit, "0", {
						...options,
						fetch: (input, init) => {
							const budget = Math.ceil(requestDeadline - now());
							if (budget < 1) throw new Error("Deploy confirmation timed out");
							const signal = AbortSignal.timeout(budget);
							return fetch(input, {
								...init,
								signal: init?.signal
									? AbortSignal.any([signal, init.signal])
									: signal,
							});
						},
					});
					if (legacy === 1) return 1;
					if (legacy === 0) log("Legacy push deploy verified Engine only");
				}
				break;
			}
		} catch (cause) {
			error(cause instanceof Error ? cause.message : cause);
		}
		if (finalSample) break;
		const remaining = deadline - now();
		if (remaining > 0) await sleep(Math.min(90_000, Math.ceil(remaining)));
	}
	log(`No verified production pair includes ${commit} yet`);
	return 3;
}

if (import.meta.main) {
	const [, , commit, wait] = process.argv;
	process.exit(await checkProduction(commit, wait));
}
