import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, mock, test as nodeTest } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { isMainThread, parentPort, Worker } from "node:worker_threads";

const target = "a".repeat(40);
const later = "b".repeat(40);
const earlier = "c".repeat(40);
const middle = "d".repeat(40);
const list =
	"/actions/workflows/deploy.yml/runs?branch=main&event=push&per_page=100";
const compare = (head: string) => `/compare/${target}...${head}`;
const baselineComparison = `/compare/${earlier}...${target}`;
const configPath = (sha: string) => `/contents/wrangler.jsonc?ref=${sha}`;
const forwardOnly =
	/forward only: do not revert; turn the live channel setting off and fix forward/u;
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
	text?: string;
	headers?: Record<string, string>;
	status?: number;
	offline?: true;
	visibleAfterMs?: number;
};

function successfulDeploys(
	runs: ReturnType<typeof deploys>,
	page = 1,
	hasNext = false,
): Reply {
	return {
		path: `${list}&status=success&page=${page}`,
		body: runs,
		headers: hasNext ? { link: '<next>; rel="next"' } : {},
	};
}

const unchangedConfig = '{ "name": "previous", "migrations": [] }';
const stagingMigration = `{
	// Wrangler accepts comments and trailing commas.
	"env": { "staging": { "migrations": [{ "tag": "v1", "new_sqlite_classes": ["LiveChannel"] }] } },
}`;

function comparedRange(...commits: string[]): Reply {
	return {
		path: baselineComparison,
		body: {
			status: "ahead",
			ahead_by: commits.length,
			commits: commits.map((sha) => ({ sha })),
		},
	};
}

function baselineAndRange(...commits: string[]): Reply[] {
	return [
		successfulDeploys(deploys(run(earlier, 1, "success"))),
		comparedRange(...commits),
		{ path: configPath(earlier), text: unchangedConfig },
	];
}

const ordinaryRange = () => [
	...baselineAndRange(target),
	{ path: configPath(target), text: '{ "name": "updated" }' },
];
const migrationRange = (config = stagingMigration) => [
	...baselineAndRange(target),
	{ path: configPath(target), text: config },
];

const timers: typeof import("node:timers/promises") = createRequire(
	import.meta.url,
)("node:timers/promises");

const productionScript = new URL(
	"../.foreman/production-check.ts",
	import.meta.url,
);
const test = isMainThread ? nodeTest : () => undefined;
type Scenario = { replies: Reply[]; wait: string };
let productionWorker: Worker | undefined;
let invocation = 0;

if (parentPort) {
	const port = parentPort;
	port.on("message", async (scenario: Scenario) => {
		port.postMessage(await runProduction(scenario));
	});
} else {
	after(async () => {
		await productionWorker?.terminate();
	});
}

async function production(replies: Reply[], wait = "0") {
	productionWorker ??= new Worker(new URL(import.meta.url));
	const worker = productionWorker;
	// The CLI's mocked delays can keep its microtask queue busy past the deadline.
	const signal = AbortSignal.timeout(5_000);
	try {
		const scenario: Scenario = { replies, wait };
		worker.postMessage(scenario);
		const [result]: Awaited<ReturnType<typeof runProduction>>[] = await once(
			worker,
			"message",
			{ signal },
		);
		assert.ok(result);
		return result;
	} catch (error) {
		productionWorker = undefined;
		await worker.terminate();
		if (signal.aborted)
			throw new Error("Production check exceeded five seconds");
		throw error;
	}
}

function capture(stream: NodeJS.WriteStream, chunks: Buffer[]) {
	mock.method(
		stream,
		"write",
		(
			chunk: string | Uint8Array,
			encoding?: BufferEncoding | ((error?: Error | null) => void),
			callback?: (error?: Error | null) => void,
		) => {
			chunks.push(
				typeof chunk === "string"
					? Buffer.from(
							chunk,
							typeof encoding === "string" ? encoding : undefined,
						)
					: Buffer.from(chunk),
			);
			const done = typeof encoding === "function" ? encoding : callback;
			if (done) process.nextTick(done);
			return true;
		},
	);
}

async function runProduction({ replies, wait }: Scenario) {
	const url = new URL(productionScript);
	// Re-evaluate the CLI entry point and reuse Wrangler's module cache.
	url.searchParams.set("case", String(++invocation));
	const stdout: Buffer[] = [];
	const stderr: Buffer[] = [];
	const expected = [...replies];
	const exited = Symbol("process.exit");
	let unexpected: string | undefined;
	let status: number | undefined;
	let now = 0;

	try {
		capture(process.stdout, stdout);
		capture(process.stderr, stderr);
		mock.property(process, "argv", [
			process.execPath,
			url.pathname,
			target,
			wait,
		]);
		mock.method(process, "exit", (code: number) => {
			status = code;
			throw exited;
		});
		mock.method(performance, "now", () => now);
		mock.method(timers, "setTimeout", async (ms: number) => {
			now += ms;
		});
		syncBuiltinESMExports();
		mock.method(globalThis, "fetch", async (request: unknown) => {
			const next = expected[0];
			if (
				!next ||
				request !==
					`https://api.github.com/repos/DoctorCRE/doctorcre-engine${next.path}`
			) {
				unexpected = String(request);
				throw new Error(`Unexpected request: ${unexpected}`);
			}
			if (next.visibleAfterMs !== undefined && now < next.visibleAfterMs)
				return Response.json({ workflow_runs: [] });
			expected.shift();
			if (next.offline) throw new TypeError("Network unavailable");
			const init: ResponseInit = { status: next.status ?? 200 };
			if (next.headers) init.headers = next.headers;
			return next.text === undefined
				? Response.json(next.body ?? null, init)
				: new Response(next.text, init);
		});
		await import(url.href);
	} catch (error) {
		if (error !== exited) throw error;
	} finally {
		mock.reset();
		syncBuiltinESMExports();
	}
	assert.equal(unexpected, undefined);
	assert.deepEqual(expected, []);
	assert.notEqual(status, undefined, "production check did not exit");
	return {
		status,
		stdout: Buffer.concat(stdout).toString(),
		stderr: Buffer.concat(stderr).toString(),
	};
}

function assertForwardOnly(result: Awaited<ReturnType<typeof production>>) {
	assert.equal(result.status, 3, result.stdout + result.stderr);
	assert.match(result.stderr, forwardOnly);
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
			fileURLToPath(productionScript),
			target,
			"1",
		]);
		let stderr = "";
		child.stderr.setEncoding("utf8").on("data", (chunk) => {
			stderr += chunk;
		});
		const timer = setTimeout(() => child.kill(), 5_000);
		const [code, signal] = await new Promise<
			[number | null, NodeJS.Signals | null]
		>((resolve, reject) => {
			child.on("error", reject);
			child.on("close", (code, signal) => resolve([code, signal]));
		});
		clearTimeout(timer);
		assert.equal(signal, null, "child exceeded the five-second grace");
		assert.equal(code, 3);
		assert.match(stderr, forwardOnly);
	} finally {
		for (const socket of sockets) socket.destroy();
		await new Promise<void>((resolve, reject) =>
			server.close((error) => (error ? reject(error) : resolve())),
		);
	}
});

test("Foreman cannot confirm deployment when GitHub rate-limits either request or the network fails", async () => {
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
		const result = await production(replies);
		assertForwardOnly(result);
		assert.match(result.stderr, diagnostic);
	}
});

test("transient GitHub failures are retried until a deploy succeeds", async () => {
	const result = await production(
		[
			{ path: list, offline: true },
			{ path: list, status: 503 },
			{ path: list, body: deploys(run(target, 1, "success")) },
		],
		"20",
	);
	assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("failed samples through the deadline leave deployment unconfirmed", async () => {
	const result = await production(
		[
			{ path: list, offline: true },
			{ path: list, body: { workflow_runs: "invalid" } },
			{ path: list, status: 503 },
		],
		"20",
	);
	assertForwardOnly(result);
});

test("a concluded failed deploy after an unusual comparison exits 1", async () => {
	const result = await production(
		[
			{ path: list, body: deploys(run(later, 1, "success")) },
			{ path: compare(later), body: { status: "unknown" } },
			{ path: list, body: deploys(run(target, 2, "failure")) },
			...ordinaryRange(),
		],
		"10",
	);
	assert.equal(result.status, 1, result.stdout + result.stderr);
});

test("a failed descendant leaves the target's successful deploy confirmed", async () => {
	const result = await production([
		{
			path: list,
			body: deploys(run(later, 2, "failure"), run(target, 1, "success")),
		},
		{ path: compare(later), body: { status: "ahead" } },
	]);
	assert.equal(result.status, 0, result.stdout + result.stderr);
	assert.match(result.stdout, new RegExp(`passed for ${target}`, "u"));
});

test("a failed predecessor leaves a merge with no visible deploy unconfirmed", async () => {
	const result = await production([
		{ path: list, body: deploys(run(earlier, 1, "failure")) },
		{ path: compare(earlier), body: { status: "behind" } },
		successfulDeploys(deploys()),
	]);
	assertForwardOnly(result);
});

test("a failed deploy for the exact merge requests a revert", async () => {
	const result = await production(
		[
			{ path: list, body: deploys(run(earlier, 1, "failure")) },
			{ path: compare(earlier), body: { status: "behind" } },
			{ path: list, body: deploys(run(target, 2, "failure")) },
			...ordinaryRange(),
		],
		"11",
	);
	assert.equal(result.status, 1, result.stdout + result.stderr);
	assert.ok(result.stderr.includes(target));
});

test("a cancelled ordinary deploy halts without forward-only advice", async () => {
	const result = await production([
		{
			path: list,
			body: deploys(run(target, 2, "cancelled"), run(earlier, 1, "success")),
		},
		...ordinaryRange(),
	]);
	assert.equal(result.status, 3, result.stdout + result.stderr);
	assert.doesNotMatch(result.stderr, forwardOnly);
});

test("a failed or timed-out direct deploy calls for forward-only recovery", async () => {
	const productionMigration =
		'{ "migrations": [{ "tag": "v1", "new_sqlite_classes": ["LiveChannel"] }], "env": { "staging": { "migrations": [] } } }';
	for (const [conclusion, config] of [
		["failure", productionMigration],
		["timed_out", stagingMigration],
	] as const) {
		const failedAttempt = { ...run(later, 2, conclusion), run_attempt: 2 };
		const result = await production([
			{ path: list, body: deploys(failedAttempt) },
			{ path: compare(later), body: { status: "ahead" } },
			...migrationRange(config),
		]);
		assertForwardOnly(result);
	}
});

test("the target's failed direct deploy calls for forward-only recovery after a descendant fails", async () => {
	const result = await production([
		{
			path: list,
			body: deploys(run(later, 2, "failure"), run(target, 1, "failure")),
		},
		{ path: compare(later), body: { status: "ahead" } },
		...migrationRange(),
	]);
	assertForwardOnly(result);
});

test("a descendant can apply a migration after the target stops in setup", async () => {
	const result = await production([
		{
			path: list,
			body: deploys(
				run(later, 4, "failure"),
				run(middle, 3, "failure"),
				run(target, 2, "failure"),
				run(earlier, 1, "success"),
			),
		},
		{ path: compare(later), body: { status: "ahead" } },
		...migrationRange(),
	]);
	assertForwardOnly(result);
});

test("a retry that stops in setup can follow an attempt that applied a migration", async () => {
	const result = await production([
		{
			path: list,
			body: deploys(
				{ ...run(target, 2, "failure"), run_attempt: 2 },
				run(earlier, 1, "success"),
			),
		},
		...migrationRange(),
	]);
	assertForwardOnly(result);
});

test("a cancelled descendant leaves a failed migration forward only", async () => {
	const result = await production([
		{
			path: list,
			body: deploys(
				run(later, 3, "cancelled"),
				run(target, 2, "failure"),
				run(earlier, 1, "success"),
			),
		},
		...migrationRange(),
	]);
	assertForwardOnly(result);
});

test("a migration in an intermediate commit blocks a revert after the target removes it", async () => {
	const result = await production([
		{ path: list, body: deploys(run(target, 2, "failure")) },
		...baselineAndRange(middle, target),
		{ path: configPath(target), text: unchangedConfig },
		{ path: configPath(middle), text: stagingMigration },
	]);
	assertForwardOnly(result);
});

test("a restarted success on a later results page sets the migration baseline", async () => {
	const result = await production([
		{ path: list, body: deploys(run(target, 4, "failure")) },
		successfulDeploys(deploys(run(middle, 2, "success")), 1, true),
		successfulDeploys(
			deploys({
				...run(earlier, 3, "success"),
				created_at: new Date(0).toISOString(),
			}),
			2,
		),
		comparedRange(target),
		{ path: configPath(earlier), text: stagingMigration },
		{ path: configPath(target), text: stagingMigration },
	]);
	assert.equal(result.status, 1, result.stdout + result.stderr);
});

test("a missing baseline or unreadable config blocks a revert", async () => {
	const cases: Reply[][] = [
		[successfulDeploys(deploys())],
		[...baselineAndRange(target), { path: configPath(target), status: 404 }],
		[
			...baselineAndRange(target),
			{ path: configPath(target), text: "{ broken" },
		],
	];
	for (const replies of cases)
		assertForwardOnly(
			await production([
				{ path: list, body: deploys(run(target, 2, "failure")) },
				...replies,
			]),
		);
});

test("an incomplete commit range blocks a revert", async () => {
	const result = await production([
		{ path: list, body: deploys(run(target, 2, "failure")) },
		successfulDeploys(deploys(run(earlier, 1, "success"))),
		{
			path: baselineComparison,
			body: { status: "ahead", ahead_by: 2, commits: [{ sha: target }] },
		},
	]);
	assertForwardOnly(result);
});

test("an unavailable comparison leaves a failed deploy unconfirmed", async () => {
	const result = await production([
		{ path: list, body: deploys(run(later, 2, "failure")) },
		{ path: compare(later), status: 404 },
	]);
	assertForwardOnly(result);
});

test("a restarted older workflow can put an older commit back in production", async () => {
	const restarted = {
		...run(earlier, 3, "success"),
		created_at: new Date(0).toISOString(),
	};
	const result = await production([
		{ path: list, body: deploys(run(target, 2, "success"), restarted) },
		{ path: compare(earlier), body: { status: "behind" } },
		successfulDeploys(deploys(restarted, run(target, 2, "success"))),
		comparedRange(target),
		{ path: configPath(earlier), text: unchangedConfig },
		{ path: configPath(target), text: unchangedConfig },
	]);
	assert.equal(result.status, 3, result.stdout + result.stderr);
	assert.doesNotMatch(result.stderr, forwardOnly);
});

test("a successful merge deploy confirms while a descendant is queued", async () => {
	const result = await production([
		{
			path: list,
			body: deploys(run(later, 2, null, "queued"), run(target, 1, "success")),
		},
	]);
	assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("an unavailable queued deploy comparison leaves an older failure unconfirmed", async () => {
	const result = await production([
		{
			path: list,
			body: deploys(run(later, 2, null, "queued"), run(target, 1, "failure")),
		},
		{ path: compare(later), status: 404 },
	]);
	assertForwardOnly(result);
	assert.match(result.stderr, /404/);
});

test("a successful descendant confirms while another deploy is queued", async () => {
	const result = await production([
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

test("invalid arguments leave deployment unconfirmed", async () => {
	assertForwardOnly(await production([], "invalid"));
});

test("a successful merge deploy that appears just before the deadline confirms", async () => {
	const result = await production(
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
	const result = await production(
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

test("a later success can supersede a cancelled deploy", async () => {
	const cancelled = run(target, 2, "cancelled");
	const olderSuccess = run(target, 1, "success");
	const result = await production(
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
