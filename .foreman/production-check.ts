import { setTimeout as delay } from "node:timers/promises";

const api = "https://api.github.com/repos/DoctorCRE/doctorcre-engine";
const shaPattern = /^[a-f0-9]{40}$/u;

type DeployRun = {
	id: number;
	run_attempt: number;
	head_sha: string;
	status: string;
	conclusion: string | null;
	created_at: string;
	run_started_at: string | null;
};

function isRun(run: unknown): run is DeployRun {
	return (
		typeof run === "object" &&
		run !== null &&
		"id" in run &&
		typeof run.id === "number" &&
		Number.isSafeInteger(run.id) &&
		"run_attempt" in run &&
		typeof run.run_attempt === "number" &&
		Number.isSafeInteger(run.run_attempt) &&
		"head_sha" in run &&
		typeof run.head_sha === "string" &&
		shaPattern.test(run.head_sha) &&
		"status" in run &&
		typeof run.status === "string" &&
		"conclusion" in run &&
		(typeof run.conclusion === "string" || run.conclusion === null) &&
		"created_at" in run &&
		typeof run.created_at === "string" &&
		"run_started_at" in run &&
		(typeof run.run_started_at === "string" || run.run_started_at === null)
	);
}

async function readRuns(response: Response) {
	if (!response.ok)
		throw new Error(`GitHub deploy runs returned HTTP ${response.status}`);
	const body: unknown = await response.json();
	const runs =
		typeof body === "object" && body !== null && "workflow_runs" in body
			? body.workflow_runs
			: undefined;
	if (!Array.isArray(runs) || !runs.every(isRun))
		throw new Error("GitHub returned an invalid deploy run list");
	// GitHub lists runs by creation time, including runs restarted later.
	return runs.sort((left, right) =>
		(right.run_started_at ?? right.created_at).localeCompare(
			left.run_started_at ?? left.created_at,
		),
	);
}

async function ranDirectDeploy(response: Response) {
	if (!response.ok)
		throw new Error(`GitHub deploy jobs returned HTTP ${response.status}`);
	const body: unknown = await response.json();
	const jobs =
		typeof body === "object" && body !== null && "jobs" in body
			? body.jobs
			: undefined;
	const deploy = Array.isArray(jobs)
		? jobs.find(
				(job: unknown) =>
					typeof job === "object" &&
					job !== null &&
					"name" in job &&
					job.name === "deploy",
			)
		: undefined;
	if (!deploy || !("steps" in deploy) || !Array.isArray(deploy.steps))
		throw new Error("GitHub returned no deploy steps for this attempt");
	const migration = deploy.steps.find(
		(step: unknown) =>
			typeof step === "object" &&
			step !== null &&
			"name" in step &&
			step.name === "Deploy Durable Object migrations",
	);
	return (
		migration !== undefined &&
		(!("conclusion" in migration) || migration.conclusion !== "skipped")
	);
}

async function check(commit: string, waitSeconds: number) {
	const deadline = performance.now() + waitSeconds * 1_000;
	let requestDeadline = deadline;
	const compared = new Map<string, boolean>();
	const get = (path: string) => {
		const budget =
			waitSeconds === 0
				? 5_000
				: Math.ceil(Math.min(5_000, requestDeadline - performance.now()));
		if (budget < 1) throw new Error("Deploy confirmation timed out");
		return fetch(`${api}/${path}`, { signal: AbortSignal.timeout(budget) });
	};
	const ranDirect = async (run: DeployRun) =>
		ranDirectDeploy(
			await get(`actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`),
		);
	const includesCommit = async (head: string) => {
		if (commit === head) return true;
		const cached = compared.get(head);
		if (cached !== undefined) return cached;
		const response = await get(`compare/${commit}...${head}`);
		if (!response.ok)
			throw new Error(`GitHub compare returned HTTP ${response.status}`);
		const body: unknown = await response.json();
		const status =
			typeof body === "object" && body !== null && "status" in body
				? body.status
				: undefined;
		const contains = status === "ahead" || status === "identical";
		if (!contains && status !== "behind" && status !== "diverged")
			throw new Error("GitHub returned an unknown compare status");
		compared.set(head, contains);
		return contains;
	};
	for (;;) {
		const finalSample = performance.now() >= deadline;
		// Leave one second of the wrapper's grace period for the process to exit.
		if (finalSample) requestDeadline = deadline + 4_000;
		try {
			const runs = await readRuns(
				await get(
					"actions/workflows/deploy.yml/runs?branch=main&event=push&per_page=100",
				),
			);
			const completed = runs.findIndex((run) => run.status === "completed");
			const deployed = runs[completed];
			if (
				deployed?.conclusion === "success" &&
				(await includesCommit(deployed.head_sha))
			) {
				console.log(
					`Deploy and live health check passed for ${deployed.head_sha}`,
				);
				return 0;
			}
			if (
				(deployed?.conclusion === "failure" ||
					deployed?.conclusion === "timed_out") &&
				(await includesCommit(deployed.head_sha))
			) {
				const targetDeploy = runs.find(
					(run) => run.head_sha === commit && run.status === "completed",
				);
				if (targetDeploy?.conclusion === "success") {
					console.log(`Deploy and live health check passed for ${commit}`);
					return 0;
				}
				const newer = runs.slice(0, completed);
				const pending =
					newer.some((run) => run.head_sha === commit) ||
					(
						await Promise.all(newer.map((run) => includesCommit(run.head_sha)))
					).some(Boolean);
				if (!pending) {
					console.error(
						`Latest deploy for ${deployed.head_sha} concluded ${deployed.conclusion}`,
					);
					if (
						(targetDeploy &&
							targetDeploy !== deployed &&
							(await ranDirect(targetDeploy))) ||
						(await ranDirect(deployed))
					) {
						console.error(
							"Recovery is forward only: do not revert; turn the live channel setting off and fix forward.",
						);
						return 3;
					}
					return 1;
				}
			}
		} catch (error) {
			console.error(error instanceof Error ? error.message : error);
		}
		if (finalSample) break;
		const remaining = deadline - performance.now();
		if (remaining > 0) await delay(Math.min(10_000, Math.ceil(remaining)));
	}
	console.log(`No successful deploy includes ${commit} yet`);
	return 3;
}

const [, , commit, wait] = process.argv;
let verdict = 3;
if (
	!commit ||
	!shaPattern.test(commit) ||
	!wait ||
	!/^\d+$/u.test(wait) ||
	!Number.isSafeInteger(Number(wait))
) {
	console.error("Expected a full commit SHA and a wait in seconds");
	verdict = 3;
} else {
	try {
		verdict = await check(commit, Number(wait));
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		verdict = 3;
	}
}

process.exit(verdict);
