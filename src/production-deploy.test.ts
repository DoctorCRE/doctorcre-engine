import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { checkProduction } from "../.foreman/production-check.ts";

const engine = "https://doctorcre-engine.joe-bookout-carr-us.workers.dev";
const app = "https://app.doctorcre.com";
const version = "00000000-0000-4000-8000-000000000001";
const list =
	"actions/workflows/deploy.yml/runs?branch=main&event=workflow_run&per_page=100";
const pushList = list.replace("workflow_run", "push");
const deploy = (
	source: string,
	id = 10,
	conclusion = "success",
	status = "completed",
) => ({
	id,
	run_attempt: 1,
	event: "workflow_run",
	head_branch: "main",
	head_sha: "f".repeat(40),
	display_title: `deploy ${source}`,
	status,
	conclusion,
	created_at: `2000-01-01T00:00:${id}Z`,
	run_started_at: `2000-01-01T00:00:${id}Z`,
});
const step = (name: string, conclusion = "success") => ({ name, conclusion });
const verified = [
	step("Engine production verified"),
	step("Verify App production"),
	step("Run production Chromium smoke"),
	step(`Both Workers verified ${version} ${version}`),
];

function gitHistory(t: { after: (cleanup: () => void) => void }) {
	const cwd = mkdtempSync(join(tmpdir(), "doctorcre-foreman-case-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const git = (...args: string[]) =>
		execFileSync("git", args, {
			cwd,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
		}).trim();
	git("init", "-b", "main");
	const commit = (message: string) => {
		git(
			"-c",
			"user.name=Fixture",
			"-c",
			"user.email=fixture@example.invalid",
			"-c",
			"commit.gpgSign=false",
			"commit",
			"--allow-empty",
			"-m",
			message,
		);
		return git("rev-parse", "HEAD");
	};
	const target = commit("Target");
	const later = commit("Descendant");
	const includes = (older: string, newer: string) =>
		spawnSync("git", ["merge-base", "--is-ancestor", older, newer], { cwd })
			.status === 0;
	return { target, later, includes };
}

type Attempt = ReturnType<typeof deploy>;
type Settings = {
	runs?: Attempt[];
	publish?: Record<number, ReturnType<typeof step>[]>;
	select?: Record<number, ReturnType<typeof step>[]>;
	legacy?: Record<string, unknown>[];
	liveEngine?: string;
	liveApp?: string;
	appVersion?: string;
	failedRead?: string;
};

async function observe(
	history: ReturnType<typeof gitHistory>,
	{
		runs = [deploy(history.target)],
		publish = { 10: verified },
		select = {},
		legacy = [],
		liveEngine = history.target,
		liveApp = history.target,
		appVersion = version,
		failedRead,
	}: Settings = {},
) {
	const transcript: string[] = [];
	const requests: string[] = [];
	const unexpected: string[] = [];
	const status = await checkProduction(history.target, "0", {
		fetch: async (input, init) => {
			const url = new URL(String(input));
			const headers = new Headers(init?.headers);
			if (url.hostname !== "api.github.com" && headers.has("authorization"))
				unexpected.push("GitHub token sent to a Worker");
			const path = (url.pathname + url.search).replace(
				"/repos/DoctorCRE/doctorcre-engine/",
				"",
			);
			requests.push(path);
			if (path === failedRead)
				return new Response("Unavailable", { status: 503 });
			if (url.origin === engine)
				return Response.json({ ok: true, version, release: liveEngine });
			if (url.origin === app)
				return Response.json({
					service: "doctorcre-app",
					environment: "production",
					source_commit: liveApp,
					provider_version_id: appVersion,
				});
			if (path === list) return Response.json({ workflow_runs: runs });
			if (path === pushList) return Response.json({ workflow_runs: legacy });
			if (path === `${pushList}&status=success&page=1`)
				return Response.json({ workflow_runs: [] });
			const attempt =
				/^actions\/runs\/(\d+)\/attempts\/1\/jobs\?per_page=100$/u.exec(path);
			if (attempt) {
				const id = Number(attempt[1]);
				return Response.json({
					jobs: [
						{
							name: "Select checked source",
							conclusion: "success",
							steps: select[id] ?? [],
						},
						...(publish[id]
							? [
									{
										name: "Publish Workers",
										conclusion: runs.find((run) => run.id === id)?.conclusion,
										steps: publish[id],
									},
								]
							: []),
					],
				});
			}
			const compare = /^compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})$/u.exec(
				path,
			);
			if (compare?.[1] && compare[2]) {
				return Response.json({
					status: history.includes(compare[1], compare[2])
						? "ahead"
						: "diverged",
				});
			}
			unexpected.push(path);
			return new Response("Unexpected request", { status: 500 });
		},
		now: () => 0,
		sleep: async () => assert.fail("Immediate sampling must never sleep"),
		token: "synthetic-token",
		log: (line) => transcript.push(line),
		error: (line) => transcript.push(String(line)),
	});
	assert.deepEqual(unexpected, []);
	return { status, requests, transcript: transcript.join("\n") };
}

test("Foreman confirms an exact checked and live pair despite workflow_run head_sha pointing elsewhere", async (t) => {
	const history = gitHistory(t);
	const result = await observe(history);
	assert.equal(result.status, 0, result.transcript);
	assert.match(result.transcript, new RegExp(history.target));
	assert.ok(
		result.requests.includes("/health") &&
			result.requests.includes("/app-release"),
	);
});

test("Foreman confirms a verified descendant via real ancestry", async (t) => {
	const history = gitHistory(t);
	const result = await observe(history, {
		runs: [deploy(history.later)],
		liveEngine: history.later,
		liveApp: history.later,
	});
	assert.equal(result.status, 0, result.transcript);
	assert.ok(
		result.requests.includes(`compare/${history.target}...${history.later}`),
	);
});

test("Foreman reports an explicit superseded run without treating its success as publication", async (t) => {
	const history = gitHistory(t);
	const result = await observe(history, {
		select: { 10: [step("Superseded without deploying")] },
		publish: {},
	});
	assert.equal(result.status, 3);
	assert.match(result.transcript, /Superseded deploy skipped/u);
	assert.ok(!result.requests.includes("/app-release"));
});

test("a superseded attempt does not hide a healthy descendant", async (t) => {
	const history = gitHistory(t);
	const result = await observe(history, {
		runs: [deploy(history.target, 11), deploy(history.later)],
		select: { 11: [step("Superseded without deploying")] },
		liveEngine: history.later,
		liveApp: history.later,
	});
	assert.equal(result.status, 0, result.transcript);
});

test("an App production failure after healthy Engine is partial and cannot trigger a Foreman revert", async (t) => {
	const history = gitHistory(t);
	const result = await observe(history, {
		runs: [deploy(history.target, 10, "failure")],
		publish: {
			10: [
				step("Engine production verified"),
				step("Verify App production", "failure"),
			],
		},
	});
	assert.equal(result.status, 3);
	assert.match(result.transcript, /Partial deploy/u);
});

test("an interrupted Durable Object migration is forward only", async (t) => {
	const history = gitHistory(t);
	const result = await observe(history, {
		runs: [deploy(history.target, 10, "failure")],
		publish: { 10: [step("Deploy Engine production migrations", "failure")] },
	});
	assert.equal(result.status, 3);
	assert.match(result.transcript, /forward only/u);
});

test("an ordinary checked commit failure before Engine production is reported", async (t) => {
	const history = gitHistory(t);
	const result = await observe(history, {
		runs: [deploy(history.target, 10, "failure")],
		publish: { 10: [step("Deploy Engine staging", "failure")] },
	});
	assert.equal(result.status, 1);
	assert.match(result.transcript, /Combined deploy failed/u);
});

test("a verified App no-op can still prove both Workers live", async (t) => {
	const history = gitHistory(t);
	const result = await observe(history, {
		publish: { 10: [...verified, step("App production was already live")] },
	});
	assert.equal(result.status, 0, result.transcript);
	assert.match(result.transcript, /App already live/u);
});

test("a green workflow with different live Engine and App sources cannot confirm the pair", async (t) => {
	const history = gitHistory(t);
	const result = await observe(history, { liveEngine: history.later });
	assert.equal(result.status, 3);
	assert.match(result.transcript, /Partial deploy/u);
});

test("a queued deploy exits 3 and an Engine-only legacy success cannot confirm both Workers", async (t) => {
	const history = gitHistory(t);
	assert.equal(
		(
			await observe(history, {
				runs: [deploy(history.target, 10, "", "queued")],
			})
		).status,
		3,
	);
	const result = await observe(history, {
		runs: [],
		legacy: [
			{ ...deploy(history.target), head_sha: history.target, event: "push" },
		],
	});
	assert.equal(result.status, 3);
	assert.match(result.transcript, /Legacy push deploy verified Engine only/u);
});

test("public live probe failures leave a green workflow unconfirmed", async (t) => {
	const history = gitHistory(t);
	const result = await observe(history, { failedRead: "/app-release" });
	assert.equal(result.status, 3);
	assert.match(result.transcript, /503/u);
});

test("matching source tags with a different live version cannot confirm smoke evidence", async (t) => {
	const history = gitHistory(t);
	const result = await observe(history, {
		appVersion: "00000000-0000-4000-8000-000000000002",
	});
	assert.equal(result.status, 3, result.transcript);
});
