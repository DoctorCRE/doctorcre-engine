import { setTimeout as delay } from "node:timers/promises";

const api = "https://api.github.com/repos/DoctorCRE/doctorcre-engine";
const shaPattern = /^[a-f0-9]{40}$/u;

async function get(path: string) {
	return fetch(`${api}/${path}`, { signal: AbortSignal.timeout(5_000) });
}

function isRun(
	run: unknown,
): run is { head_sha: string; status: string; conclusion: string | null } {
	return (
		typeof run === "object" &&
		run !== null &&
		"head_sha" in run &&
		typeof run.head_sha === "string" &&
		shaPattern.test(run.head_sha) &&
		"status" in run &&
		typeof run.status === "string" &&
		"conclusion" in run &&
		(typeof run.conclusion === "string" || run.conclusion === null)
	);
}

async function includesCommit(commit: string, deployed: string) {
	if (commit === deployed) return true;
	const response = await get(`compare/${commit}...${deployed}`);
	if (response.status === 404) return false;
	if (!response.ok)
		throw new Error(`GitHub compare returned HTTP ${response.status}`);
	const body: unknown = await response.json();
	const status =
		typeof body === "object" && body !== null && "status" in body
			? body.status
			: undefined;
	if (status === "ahead" || status === "identical") return true;
	if (status === "behind" || status === "diverged") return false;
	throw new Error("GitHub returned an unknown compare status");
}

async function check(commit: string, waitSeconds: number) {
	const deadline = performance.now() + waitSeconds * 1_000;
	let compared: string | undefined;
	for (;;) {
		const response = await get(
			"actions/workflows/deploy.yml/runs?branch=main&event=push&per_page=10",
		);
		if (!response.ok)
			throw new Error(`GitHub deploy runs returned HTTP ${response.status}`);
		const body: unknown = await response.json();
		const runs =
			typeof body === "object" && body !== null && "workflow_runs" in body
				? body.workflow_runs
				: undefined;
		if (!Array.isArray(runs) || !runs.every(isRun))
			throw new Error("GitHub returned an invalid deploy run list");
		const succeeded = (run: (typeof runs)[number]) =>
			run.conclusion === "success";
		const deployed =
			runs.find((run) => succeeded(run) && run.head_sha === commit) ??
			runs.find(succeeded);
		if (deployed && deployed.head_sha !== compared) {
			if (await includesCommit(commit, deployed.head_sha)) {
				console.log(
					`Deploy and live health check passed for ${deployed.head_sha}`,
				);
				return 0;
			}
			compared = deployed.head_sha;
		}
		const requested = runs.find((run) => run.head_sha === commit);
		if (
			requested?.status === "completed" &&
			requested.conclusion !== "cancelled"
		)
			throw new Error(`Deploy for ${commit} concluded ${requested.conclusion}`);
		// Leave time for both GitHub requests if the next poll sees a new deploy.
		const remaining = deadline - performance.now() - 10_000;
		if (remaining <= 0) break;
		await delay(Math.min(10_000, remaining));
	}
	console.log(`No successful deploy includes ${commit} yet`);
	return 3;
}

const [, , commit, wait] = process.argv;
try {
	if (!commit || !shaPattern.test(commit) || !wait || !/^\d+$/u.test(wait))
		throw new Error("Expected a full commit SHA and a wait in seconds");
	process.exitCode = await check(commit, Number(wait));
} catch (error) {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
}
