import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";

const target = "a".repeat(40);
const later = "b".repeat(40);
const earlier = "c".repeat(40);
const list = "/actions/workflows/deploy.yml/runs?";
const compare = (head: string) => `/compare/${target}...${head}`;
const deployJobs = (id: number, conclusion: string, attempt = 1) => ({
	path: `/actions/runs/${id}/attempts/${attempt}/jobs`,
	body: {
		jobs: [
			{
				name: "deploy",
				steps: [{ name: "Deploy Durable Object migrations", conclusion }],
			},
		],
	},
});
const run = (
	head_sha: string,
	sequence: number,
	conclusion: string | null,
	status = "completed",
) => ({
	id: sequence,
	run_attempt: 1,
	head_sha,
	status,
	conclusion,
	created_at: new Date(sequence * 1_000).toISOString(),
	run_started_at: new Date(sequence * 1_000).toISOString(),
});
const deploys = (...workflow_runs: ReturnType<typeof run>[]) => ({
	workflow_runs,
});

type Reply = {
	path: string;
	body?: unknown;
	status?: number;
	offline?: true;
	visibleAfterMs?: number;
};

function production(replies: Reply[], wait = "0") {
	const preload = `
		import { createRequire, syncBuiltinESMExports } from "node:module";
		const timers = createRequire(process.cwd() + "/test.js")("node:timers/promises");
		let now = 0;
		timers.setTimeout = async (ms) => { now += ms; };
		syncBuiltinESMExports();
		Object.defineProperty(globalThis, "performance", { value: { now: () => now } });
		const replies = ${JSON.stringify(replies)};
		let unexpected = false;
		globalThis.fetch = async (url) => {
			const next = replies[0];
			if (!next || !url.startsWith("https://api.github.com/repos/DoctorCRE/doctorcre-engine" + next.path)) {
				unexpected = true;
				throw new Error("Unexpected request: " + url);
			}
			if (now < next.visibleAfterMs) return Response.json({ workflow_runs: [] });
			replies.shift();
			if (next.offline) throw new TypeError("Network unavailable");
			return Response.json(next.body ?? null, { status: next.status ?? 200 });
		};
		process.on("exit", () => {
			if (unexpected || replies.length) process.exitCode = 99;
		});
	`;
	const result = spawnSync(
		process.execPath,
		[
			"--import",
			`data:text/javascript,${encodeURIComponent(preload)}`,
			fileURLToPath(
				new URL("../.foreman/production-check.ts", import.meta.url),
			),
			target,
			wait,
		],
		{ encoding: "utf8", timeout: 5_000 },
	);
	if (result.error) throw result.error;
	return result;
}

test("a stalled final TLS read exits within the wrapper grace", async () => {
	const server = createServer();
	const sockets = new Set<import("node:net").Socket>();
	server.on("connection", (socket) => {
		sockets.add(socket);
		socket.on("close", () => sockets.delete(socket));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	assert.ok(address && typeof address !== "string");
	const preload = `
		let calls = 0;
		Object.defineProperty(globalThis, "performance", { value: { now: () => calls++ === 0 ? 0 : 1000 } });
		const realFetch = globalThis.fetch;
		globalThis.fetch = (url, options) => realFetch("https://127.0.0.1:${address.port}", options);
	`;
	try {
		const child = spawn(process.execPath, [
			"--import",
			`data:text/javascript,${encodeURIComponent(preload)}`,
			fileURLToPath(
				new URL("../.foreman/production-check.ts", import.meta.url),
			),
			target,
			"1",
		]);
		const timer = setTimeout(() => child.kill(), 5_000);
		const [code, signal] = await new Promise<
			[number | null, NodeJS.Signals | null]
		>((resolve, reject) => {
			child.on("error", reject);
			child.on("exit", (code, signal) => resolve([code, signal]));
		});
		clearTimeout(timer);
		assert.equal(signal, null, "child exceeded the five-second grace");
		assert.equal(code, 3);
	} finally {
		for (const socket of sockets) socket.destroy();
		await new Promise<void>((resolve, reject) =>
			server.close((error) => (error ? reject(error) : resolve())),
		);
	}
});

test("Foreman cannot confirm deployment when GitHub rate-limits either request or the network fails", () => {
	const cases: { replies: Reply[]; diagnostic: RegExp }[] = [
		{ replies: [{ path: list, status: 403 }], diagnostic: /403/ },
		{
			replies: [
				{ path: list, body: deploys(run(later, 2, "success")) },
				{ path: compare(later), status: 429 },
			],
			diagnostic: /429/,
		},
		{
			replies: [{ path: list, offline: true }],
			diagnostic: /Network unavailable/,
		},
	];
	for (const { replies, diagnostic } of cases) {
		const result = production(replies);
		assert.equal(result.status, 3, result.stderr);
		assert.match(result.stderr, diagnostic);
	}
});

test("transient GitHub failures are retried until a deploy succeeds", () => {
	const result = production(
		[
			{ path: list, offline: true },
			{ path: list, status: 503 },
			{ path: list, body: deploys(run(target, 1, "success")) },
		],
		"20",
	);
	assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("failed samples through the deadline leave deployment unconfirmed", () => {
	const result = production(
		[
			{ path: list, offline: true },
			{ path: list, body: { workflow_runs: "invalid" } },
			{ path: list, status: 503 },
		],
		"20",
	);
	assert.equal(result.status, 3, result.stdout + result.stderr);
});

test("a concluded failed deploy after an unusual comparison exits 1", () => {
	const result = production(
		[
			{ path: list, body: deploys(run(later, 1, "success")) },
			{ path: compare(later), body: { status: "unknown" } },
			{ path: list, body: deploys(run(target, 2, "failure")) },
			deployJobs(2, "skipped"),
		],
		"10",
	);
	assert.equal(result.status, 1, result.stdout + result.stderr);
});

test("a failed descendant leaves the target's successful deploy confirmed", () => {
	const result = production([
		{
			path: list,
			body: deploys(run(later, 2, "failure"), run(target, 1, "success")),
		},
		{ path: compare(later), body: { status: "ahead" } },
	]);
	assert.equal(result.status, 0, result.stdout + result.stderr);
	assert.match(result.stdout, new RegExp(`passed for ${target}`, "u"));
});

test("a failed predecessor leaves a merge with no visible deploy unconfirmed", () => {
	const result = production([
		{ path: list, body: deploys(run(earlier, 1, "failure")) },
		{ path: compare(earlier), body: { status: "behind" } },
	]);
	assert.equal(result.status, 3, result.stdout + result.stderr);
});

test("a failed deploy for the exact merge requests a revert", () => {
	const result = production(
		[
			{ path: list, body: deploys(run(earlier, 1, "failure")) },
			{ path: compare(earlier), body: { status: "behind" } },
			{ path: list, body: deploys(run(target, 2, "failure")) },
			deployJobs(2, "skipped"),
		],
		"11",
	);
	assert.equal(result.status, 1, result.stdout + result.stderr);
	assert.ok(result.stderr.includes(target));
});

test("a failed or timed-out direct deploy calls for forward-only recovery", () => {
	for (const conclusion of ["failure", "timed_out"]) {
		const failedAttempt = { ...run(later, 2, conclusion), run_attempt: 2 };
		const result = production([
			{ path: list, body: deploys(failedAttempt) },
			{ path: compare(later), body: { status: "ahead" } },
			deployJobs(2, "failure", 2),
		]);
		assert.equal(result.status, 3, result.stdout + result.stderr);
		assert.match(result.stderr, /forward only.*do not revert/i);
	}
});

test("the target's failed direct deploy calls for forward-only recovery after a descendant fails", () => {
	const result = production([
		{
			path: list,
			body: deploys(run(later, 2, "failure"), run(target, 1, "failure")),
		},
		{ path: compare(later), body: { status: "ahead" } },
		deployJobs(1, "failure"),
	]);
	assert.equal(result.status, 3, result.stdout + result.stderr);
	assert.match(
		result.stderr,
		/forward only: do not revert; turn the live channel setting off and fix forward/u,
	);
});

test("unavailable deploy steps leave a failed deploy unconfirmed", () => {
	const result = production([
		{ path: list, body: deploys(run(target, 2, "failure")) },
		{ path: deployJobs(2, "skipped").path, status: 403 },
	]);
	assert.equal(result.status, 3, result.stdout + result.stderr);
	assert.match(result.stderr, /403/);
});

test("an unavailable comparison leaves a failed deploy unconfirmed", () => {
	const result = production([
		{ path: list, body: deploys(run(later, 2, "failure")) },
		{ path: compare(later), status: 404 },
	]);
	assert.equal(result.status, 3, result.stdout + result.stderr);
});

test("a restarted older workflow can put an older commit back in production", () => {
	const restarted = {
		...run(earlier, 3, "success"),
		created_at: new Date(0).toISOString(),
	};
	const result = production([
		{ path: list, body: deploys(run(target, 2, "success"), restarted) },
		{ path: compare(earlier), body: { status: "behind" } },
	]);
	assert.equal(result.status, 3, result.stdout + result.stderr);
});

test("a successful merge deploy confirms while a descendant is queued", () => {
	const result = production([
		{
			path: list,
			body: deploys(run(later, 2, null, "queued"), run(target, 1, "success")),
		},
	]);
	assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("an unavailable queued deploy comparison leaves an older failure unconfirmed", () => {
	const result = production([
		{
			path: list,
			body: deploys(run(later, 2, null, "queued"), run(target, 1, "failure")),
		},
		{ path: compare(later), status: 404 },
	]);
	assert.equal(result.status, 3, result.stdout + result.stderr);
	assert.match(result.stderr, /404/);
});

test("a successful descendant confirms while another deploy is queued", () => {
	const result = production([
		{
			path: list,
			body: deploys(
				run("d".repeat(40), 3, null, "queued"),
				run(later, 2, "success"),
			),
		},
		{ path: compare(later), body: { status: "ahead" } },
	]);
	assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("invalid arguments leave deployment unconfirmed", () => {
	assert.equal(production([], "invalid").status, 3);
});

test("a successful merge deploy that appears just before the deadline confirms", () => {
	const result = production(
		[
			{
				path: list,
				body: deploys(run(target, 181, "success")),
				visibleAfterMs: 181_000,
			},
		],
		"190",
	);
	assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("Foreman's contract allows two deploys and leaves time for the check to exit", async () => {
	const contract = await readFile(
		new URL("../.foreman/contract.yaml", import.meta.url),
		"utf8",
	);
	const productionCheck = contract.split("\nproduction_check:\n")[1];
	const wait = productionCheck?.match(
		/command: node \.foreman\/production-check\.ts "\$1" (\d+)/u,
	)?.[1];
	const timeout = productionCheck?.match(/timeout_seconds: (\d+)/u)?.[1];
	assert.ok(wait && timeout);
	const result = production(
		[
			{
				path: list,
				body: deploys(run(target, 180, "success")),
				visibleAfterMs: 180_000,
			},
		],
		wait,
	);
	assert.equal(result.status, 0, result.stdout + result.stderr);
	assert.ok(Number(timeout) >= Number(wait) + 5);
});

test("a later success can supersede a cancelled deploy", () => {
	const cancelled = run(target, 2, "cancelled");
	const olderSuccess = run(target, 1, "success");
	const result = production(
		[
			{ path: list, body: deploys(cancelled, olderSuccess) },
			{
				path: list,
				body: deploys(run(later, 3, "success"), cancelled, olderSuccess),
			},
			{ path: compare(later), body: { status: "ahead" } },
		],
		"11",
	);
	assert.equal(result.status, 0, result.stdout + result.stderr);
});

for (const signal of ["SIGTERM", "SIGINT"] as const) {
	test(`a Foreman mutation restores the source on ${signal}`, async (t) => {
		const cwd = await mkdtemp(join(tmpdir(), "engine-foreman-"));
		t.after(() => rm(cwd, { recursive: true, force: true }));
		await mkdir(join(cwd, "src"));
		const file = join(cwd, "src/example.ts");
		const original = "export function answer() {\n\treturn 42;\n}\n";
		await writeFile(file, original);
		await writeFile(
			join(cwd, "src/example.test.ts"),
			`
			import { answer } from "./example.ts";
			import { readFileSync, writeFileSync } from "node:fs";
			if (answer() !== 42) {
				writeFileSync("observed-mutation", readFileSync("src/example.ts"));
				process.kill(process.ppid, ${JSON.stringify(signal)});
			}
		`,
		);
		const result = spawnSync(
			process.execPath,
			[fileURLToPath(new URL("../.foreman/mutate.ts", import.meta.url))],
			{
				cwd,
				encoding: "utf8",
				env: { ...process.env, NODE_OPTIONS: "--test-isolation=none" },
				input: "src/example.ts:2\n",
				timeout: 5_000,
			},
		);
		if (result.error) throw result.error;
		assert.match(
			await readFile(join(cwd, "observed-mutation"), "utf8"),
			/return undefined;/,
		);
		assert.equal(await readFile(file, "utf8"), original);
		assert.equal(result.status, signal === "SIGINT" ? 130 : 143, result.stderr);
	});
}
