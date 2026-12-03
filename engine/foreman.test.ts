import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import {
	copyFile,
	mkdir,
	mkdtemp,
	mkdtempDisposable,
	readFile,
	realpath,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { checkEnginePush as checkProduction } from "../.foreman/production-check.ts";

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

function comparedRange(
	commits: string[],
	files?: { filename: string; previous_filename?: string }[],
): Reply {
	return {
		path: baselineComparison,
		body: {
			status: "ahead",
			ahead_by: commits.length,
			commits: commits.map((sha) => ({ sha })),
			files,
		},
	};
}

function baselineAndRange(...commits: string[]): Reply[] {
	return [
		successfulDeploys(deploys(run(earlier, 1, "success"))),
		comparedRange(commits),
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

type ProductionResult = {
	status: number | null;
	stdout: string;
	stderr: string;
};

async function production(
	replies: Reply[],
	wait = "0",
): Promise<ProductionResult> {
	let now = 0;
	let stdout = "";
	let stderr = "";
	let unexpected: Error | undefined;
	const status = await checkProduction(target, wait, {
		now: () => now,
		async sleep(ms) {
			now += ms;
		},
		async fetch(url) {
			const next = replies[0];
			if (
				!next ||
				url !==
					`https://api.github.com/repos/DoctorCRE/doctorcre-engine${next.path}`
			) {
				unexpected = new Error(`Unexpected request: ${url}`);
				throw unexpected;
			}
			if (next.visibleAfterMs !== undefined && now < next.visibleAfterMs)
				return Response.json({ workflow_runs: [] });
			replies.shift();
			if (next.offline) throw new TypeError("Network unavailable");
			const init = {
				status: next.status ?? 200,
				...(next.headers && { headers: next.headers }),
			};
			return next.text === undefined
				? Response.json(next.body ?? null, init)
				: new Response(next.text, init);
		},
		log(message) {
			stdout += `${message}\n`;
		},
		error(message) {
			stderr += `${message}\n`;
		},
		token: "",
	});
	if (unexpected) throw unexpected;
	assert.equal(replies.length, 0, "The check consumed all scripted replies");
	return { status, stdout, stderr };
}

async function isolatedProduction(
	tempDirectory: string,
	replies: Pick<Reply, "path" | "body" | "text" | "headers">[],
): Promise<ProductionResult> {
	await using checkout = await mkdtempDisposable(
		join(await realpath(tempDirectory), "foreman-production-"),
	);
	const script = join(checkout.path, "production-check.mts");
	await copyFile(
		new URL("../.foreman/production-check.ts", import.meta.url),
		script,
	);
	const preload = `
		const replies = ${JSON.stringify(replies)};
		globalThis.fetch = async (url) => {
			const reply = replies.shift();
			if (!reply || url !== "https://api.github.com/repos/DoctorCRE/doctorcre-engine" + reply.path)
				process.exit(99);
			const init = { headers: reply.headers };
			return reply.text === undefined
				? Response.json(reply.body, init)
				: new Response(reply.text, init);
		};
		process.on("exit", () => {
			if (replies.length) process.exitCode = 99;
		});
	`;
	return await new Promise<ProductionResult>((resolve, reject) => {
		execFile(
			"env",
			[
				"-i",
				`PATH=${process.env.PATH ?? ""}`,
				process.execPath,
				"--permission",
				`--allow-fs-read=${checkout.path}`,
				"--import",
				`data:text/javascript,${encodeURIComponent(preload)}`,
				"--input-type=module",
				"--eval",
				`const {checkEnginePush} = await import(${JSON.stringify(pathToFileURL(script).href)}); process.exit(await checkEnginePush("${target}", "0"));`,
			],
			{
				cwd: checkout.path,
				encoding: "utf8",
				timeout: 5_000,
			},
			(error, stdout, stderr) => {
				if (!error) {
					resolve({ status: 0, stdout, stderr });
					return;
				}
				if (typeof error.code === "number") {
					resolve({ status: error.code, stdout, stderr });
					return;
				}
				reject(error);
			},
		);
	});
}

function assertForwardOnly(result: ProductionResult) {
	assert.equal(result.status, 3, result.stdout + result.stderr);
	assert.match(result.stderr, forwardOnly);
}

describe("Foreman checks", { concurrency: 4 }, () => {
	test("the isolated production check runs from a symlinked temp directory", async () => {
		await using scratch = await mkdtempDisposable(
			join(tmpdir(), "foreman-temp-"),
		);
		const linked = join(scratch.path, "linked");
		await mkdir(join(scratch.path, "actual"));
		await symlink("actual", linked, "dir");
		const result = await isolatedProduction(linked, [
			{ path: list, body: deploys(run(target, 1, "success")) },
		]);
		assert.equal(result.status, 0, result.stdout + result.stderr);
	});

	test("the isolated production check requests a revert with exit code 1", async () => {
		const result = await isolatedProduction(tmpdir(), [
			{ path: list, body: deploys(run(target, 2, "failure")) },
			...ordinaryRange(),
		]);
		assert.equal(result.status, 1, result.stdout + result.stderr);
	});

	test("a stalled final TLS read exits within the wrapper grace", async () => {
		const server = createServer();
		const sockets = new Set<import("node:net").Socket>();
		await new Promise<void>((resolve) =>
			server.listen(0, "127.0.0.1", resolve),
		);
		const address = server.address();
		assert.ok(address && typeof address !== "string");
		const preload = `
		let calls = 0;
		Object.defineProperty(globalThis, "performance", { value: { now: () => calls++ === 0 ? 0 : 1000 } });
		const realFetch = globalThis.fetch;
		globalThis.fetch = (url, options) => realFetch("https://127.0.0.1:${address.port}", options);
	`;
		let watchdog: NodeJS.Timeout | undefined;
		try {
			const child = spawn(process.execPath, [
				"--import",
				`data:text/javascript,${encodeURIComponent(preload)}`,
				"--input-type=module",
				"--eval",
				`const {checkEnginePush} = await import(${JSON.stringify(new URL("../.foreman/production-check.ts", import.meta.url).href)}); process.exit(await checkEnginePush("${target}", "1"));`,
			]);
			let stderr = "";
			child.stderr.setEncoding("utf8").on("data", (chunk) => {
				stderr += chunk;
			});
			let sawTlsHandshake = false;
			watchdog = setTimeout(() => child.kill("SIGKILL"), 15_000);
			const tlsHandshakeRecord = 0x16;
			server.on("connection", (socket) => {
				sockets.add(socket);
				socket.on("close", () => sockets.delete(socket));
				socket.once("data", (chunk: Buffer) => {
					if (sawTlsHandshake || chunk[0] !== tlsHandshakeRecord) return;
					sawTlsHandshake = true;
					clearTimeout(watchdog);
					watchdog = setTimeout(() => child.kill("SIGKILL"), 5_000);
				});
			});
			const [code, signal] = await new Promise<
				[number | null, NodeJS.Signals | null]
			>((resolve, reject) => {
				child.on("error", reject);
				child.on("close", (code, signal) => resolve([code, signal]));
			});
			assert.ok(
				sawTlsHandshake,
				`TLS fixture did not receive a handshake from the child\n${stderr}`,
			);
			assert.equal(signal, null, "child exceeded the five-second grace");
			assert.equal(code, 3);
			assert.match(stderr, forwardOnly);
		} finally {
			clearTimeout(watchdog);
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
			successfulDeploys(deploys(run(earlier, 1, "success"))),
			comparedRange([middle, target], [{ filename: "engine/worker.ts" }]),
			{ path: configPath(earlier), text: unchangedConfig },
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
			comparedRange([target]),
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
			[
				...baselineAndRange(target),
				{ path: configPath(target), text: '{ "migrations": [/* empty */,] }' },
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

	for (const [name, config, expectedExit] of [
		["malformed migration list", '{"__proto__":{"migrations":{}}}', 3],
		[
			"empty migration lists",
			'{"migrations":[],"env":{"staging":{"migrations":[]}}}',
			1,
		],
		[
			"migration under __proto__",
			'{"__proto__":{"migrations":[{"tag":"v1","new_sqlite_classes":["LiveChannel"]}]}}',
			3,
		],
	] as const) {
		test(`a failed deploy with ${name} exits ${expectedExit}`, async () => {
			const result = await production([
				{ path: list, body: deploys(run(target, 2, "failure")) },
				...migrationRange(config),
			]);
			assert.equal(result.status, expectedExit, result.stdout + result.stderr);
			if (expectedExit === 3) assert.match(result.stderr, forwardOnly);
			else assert.doesNotMatch(result.stderr, forwardOnly);
		});
	}

	test("JSONC syntax inside migration strings is preserved", async () => {
		const baseline = '{ "migrations": [{ "tag": "v1 // old,]" }] }';
		const changed =
			'{ "migrations": [{ "tag": "v1 // new,]" }, /* tagged */] }';
		assertForwardOnly(
			await production([
				{ path: list, body: deploys(run(target, 2, "failure")) },
				successfulDeploys(deploys(run(earlier, 1, "success"))),
				comparedRange([target]),
				{ path: configPath(earlier), text: baseline },
				{ path: configPath(target), text: changed },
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
			comparedRange([target]),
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

	test("Foreman's contract installs jq for the Engine deploy script", async () => {
		const contract = await readFile(
			new URL("../.foreman/contract.yaml", import.meta.url),
			"utf8",
		);
		const setup = contract.split("\nsetup:\n")[1]?.split("\nstart:\n")[0] ?? "";
		assert.match(
			setup,
			/\bapt-get install -y --no-install-recommends(?: [a-z0-9-]+)* jq(?=\s|$)/u,
		);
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

	test("Foreman production check skips wrangler.jsonc fetches when compare files omit it", async () => {
		const result = await production([
			{ path: list, body: deploys(run(target, 1, "failure")) },
			successfulDeploys(deploys(run(earlier, 1, "success"))),
			{
				path: baselineComparison,
				body: {
					status: "ahead",
					ahead_by: 1,
					commits: [{ sha: target }],
					files: [{ filename: "engine/worker.ts" }],
				},
			},
		]);
		assert.equal(result.status, 1, result.stdout + result.stderr);
		assert.doesNotMatch(result.stdout + result.stderr, forwardOnly);
	});

	test("Foreman checks for migrations when wrangler.jsonc is renamed", async () => {
		const result = await production([
			{ path: list, body: deploys(run(target, 2, "failure")) },
			successfulDeploys(deploys(run(earlier, 1, "success"))),
			comparedRange(
				[target],
				[{ filename: "worker.jsonc", previous_filename: "wrangler.jsonc" }],
			),
			{ path: configPath(earlier), text: stagingMigration },
			{ path: configPath(target), status: 404 },
		]);
		assertForwardOnly(result);
	});

	for (const signal of ["SIGTERM", "SIGINT"] as const) {
		test(`a Foreman mutation restores the source on ${signal}`, async (t) => {
			const cwd = await mkdtemp(join(tmpdir(), "engine-foreman-"));
			t.after(() => rm(cwd, { recursive: true, force: true }));
			await mkdir(join(cwd, "engine"));
			const file = join(cwd, "engine/example.ts");
			const original = "export function answer() {\n\treturn 42;\n}\n";
			await writeFile(file, original);
			await writeFile(
				join(cwd, "engine/example.test.ts"),
				`
			import { answer } from "./example.ts";
			import { readFileSync, writeFileSync } from "node:fs";
			if (answer() !== 42) {
				writeFileSync("observed-mutation", readFileSync("engine/example.ts"));
				process.kill(process.ppid, ${JSON.stringify(signal)});
			}
		`,
			);
			const result = await new Promise<ProductionResult>((resolve, reject) => {
				const child = spawn(
					process.execPath,
					[fileURLToPath(new URL("../.foreman/mutate.ts", import.meta.url))],
					{
						cwd,
						env: { ...process.env, NODE_OPTIONS: "--test-isolation=none" },
					},
				);
				let stdout = "";
				let stderr = "";
				child.stdout.setEncoding("utf8").on("data", (chunk) => {
					stdout += chunk;
				});
				child.stderr.setEncoding("utf8").on("data", (chunk) => {
					stderr += chunk;
				});
				const timer = setTimeout(() => child.kill(), 5_000);
				child.on("error", (error) => {
					clearTimeout(timer);
					reject(error);
				});
				child.on("close", (status) => {
					clearTimeout(timer);
					resolve({ status, stdout, stderr });
				});
				child.stdin.end("engine/example.ts:2\n");
			});
			assert.match(
				await readFile(join(cwd, "observed-mutation"), "utf8"),
				/return undefined;/,
			);
			assert.equal(await readFile(file, "utf8"), original);
			assert.equal(
				result.status,
				signal === "SIGINT" ? 130 : 143,
				result.stderr,
			);
		});
	}
});
