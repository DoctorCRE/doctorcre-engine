import assert from "node:assert/strict";
import childProcess, { type ExecFileException } from "node:child_process";
import fs, {
	copyFile,
	mkdir,
	mkdtempDisposable,
	readFile,
	symlink,
	writeFile,
} from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { after, before, describe, mock, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { z } from "zod";
import { readDocLinkConfig, runDocLink } from "../scripts/doc-link.ts";
import {
	backends,
	codexReset,
	isCodexCatalogValid,
} from "../scripts/doc-link-backends.ts";
import { docCatalogReport, secondOpinionChoice } from "./doc-models.ts";
import { docLinkPromptBoundary } from "./doc-prompt.ts";
import {
	answered,
	claimed,
	claude,
	codex,
	credential,
	engine,
	firstClaim,
	judgment,
	poll as legacyPoll,
	result,
	runLink,
	secondClaim,
	signedInFixture,
	status,
	summaryClaim,
} from "./test-doc-link.ts";

before(() => mock.timers.enable({ apis: ["setInterval"] }));
after(() => mock.timers.reset());

function poll(readiness: string | null, mailReadiness = readiness) {
	const response = legacyPoll(readiness, mailReadiness);
	return readiness === "ready"
		? { ...response, work: `${response.work}, continuity` }
		: response;
}

describe("Doc link backend isolation and claims", { concurrency: 4 }, () => {
	test("Codex never submits a partial turn as an answer", async () => {
		assert.deepEqual(
			await runLink(
				[claimed("Interrupted"), status(204)],
				codex,
				undefined,
				"codex",
			),
			[
				poll("ready"),
				result({ claim_id: firstClaim, kind: "failed" }),
				poll("ready"),
			],
		);
	});

	for (const backend of ["claude", "codex"] as const) {
		test(`Doc-stop reports ${backend} answer text and interrupts the child`, {
			timeout: 5_000,
		}, async () => {
			await using directory = await mkdtempDisposable(
				join(process.cwd(), ".scratch."),
			);
			const binary = join(directory.path, "runner.mjs");
			const delta = (text: string) => ({
				type: "stream_event",
				parent_tool_use_id: null,
				event: {
					type: "content_block_delta",
					delta: { type: "text_delta", text },
				},
			});
			const events =
				backend === "claude"
					? [
							{ type: "stream_event", event: { type: "message_start" } },
							delta('{"kind":"answer","text":"Read'),
							{ ...delta("hidden"), parent_tool_use_id: "nested-tool" },
							delta('y\\nnow","sources":["placeholder"],"proposal":null}'),
						]
					: [
							{ type: "thread.started" },
							{
								type: "item.completed",
								item: { type: "reasoning", text: '{"text":"hidden"}' },
							},
							{
								type: "item.completed",
								item: {
									type: "agent_message",
									text: '{"kind":"answer","text":"Ready\\nnow","sources":[],"proposal":null}',
								},
							},
						];
			await writeFile(
				binary,
				[
					"#!/usr/bin/env node",
					'import { writeSync } from "node:fs";',
					`for (const event of ${JSON.stringify(events)}) writeSync(1, JSON.stringify(event) + "\\n");`,
					"Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);",
				].join("\n"),
				{ mode: 0o700 },
			);
			const controller = new AbortController();
			const shown: string[] = [];
			const outcome = await backends[backend].run(binary, 8_000, {
				input: "",
				prompt: "",
				allowTools: false,
				signal: controller.signal,
				onProgress(text) {
					shown.push(text);
					if (text === "Ready\nnow") controller.abort();
				},
			});
			assert.equal(controller.signal.aborted, true);
			assert.deepEqual(
				shown,
				backend === "claude" ? ["Read", "Ready\nnow"] : ["Ready\nnow"],
			);
			assert.notEqual(outcome.kind, "answered");
		});
	}

	for (const [question, kind] of [
		["Expired sign-in", "signed_out"],
		["Plan limit", "plan_limited"],
	] as const) {
		test(`Codex releases work after ${kind}`, async () => {
			assert.deepEqual(
				await runLink(
					[claimed(question), status(204)],
					codex,
					undefined,
					"codex",
				),
				[
					poll("ready"),
					result({ claim_id: firstClaim, kind }),
					poll(kind, "ready"),
				],
			);
		});
	}

	for (const variant of ["signed-out", "api-key", "business", "unsupported"]) {
		test(`Codex cannot claim work with ${variant}`, async () => {
			await using directory = await mkdtempDisposable(
				join(process.cwd(), ".scratch."),
			);
			const binary = join(directory.path, variant);
			await symlink(codex, binary);
			const requests: Request[] = [];
			const paused = Symbol("polling paused");
			const expectedReadiness = variant === "unsupported" ? null : "signed_out";
			await assert.rejects(
				runDocLink(
					{
						default_backend: "codex",
						backends: [{ backend: "codex", binary }],
						engine,
						credential,
						codex_home: directory.path,
					},
					{
						now: () => 60_000,
						wait: async () => {
							throw paused;
						},
						fetch: async (url, init) => {
							requests.push(new Request(url, init));
							return status(204);
						},
					},
				),
				(error) => error === paused,
			);
			assert.equal(
				requests.some((request) => request.headers.has("Doc-Link-Work")),
				false,
			);
			assert.deepEqual(
				requests.map((request) => request.headers.get("Doc-Link-Readiness")),
				[expectedReadiness],
			);
		});
	}
});

test("Codex Doc refuses unsafe homes before spawning any app-server", async (t) => {
	await using directory = await mkdtempDisposable(
		join(process.cwd(), ".scratch."),
	);
	const personal = join(directory.path, ".codex");
	const alias = join(directory.path, "alias");
	const selected = join(directory.path, "selected");
	const configured = join(directory.path, "configured");
	const trace = join(directory.path, "starts.jsonl");
	const binary = join(directory.path, "runner.mjs");
	await mkdir(personal, { mode: 0o700 });
	await mkdir(selected, { mode: 0o700 });
	await mkdir(configured, { mode: 0o700 });
	await mkdir(join(directory.path, "public"), { mode: 0o755 });
	await symlink(personal, alias);
	await writeFile(join(configured, "config.toml"), "[features]\n");
	await writeFile(
		binary,
		`#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
if (process.argv[2] === "app-server")
	appendFileSync(${JSON.stringify(trace)}, JSON.stringify(process.env.CODEX_HOME) + "\\n");
process.exit(spawnSync(${JSON.stringify(codex)}, process.argv.slice(2), { stdio: "inherit" }).status ?? 1);
`,
		{ mode: 0o700 },
	);
	const previousHome = process.env.HOME;
	const previousCodex = process.env.CODEX_HOME;
	process.env.HOME = directory.path;
	delete process.env.CODEX_HOME;
	t.after(() => {
		if (previousHome === undefined) delete process.env.HOME;
		else process.env.HOME = previousHome;
		if (previousCodex === undefined) delete process.env.CODEX_HOME;
		else process.env.CODEX_HOME = previousCodex;
	});
	t.mock.method(console, "error", () => {});
	for (const [home, ready] of [
		[undefined, false],
		[personal, false],
		[alias, false],
		[join(directory.path, "missing"), false],
		[join(directory.path, "public"), false],
		[configured, false],
		[selected, true],
	] as const) {
		await writeFile(trace, "");
		const readiness: (string | null)[] = [];
		await runDocLink(
			{
				engine,
				credential,
				default_backend: "codex",
				backends: [{ backend: "codex", binary }],
				...(home && { codex_home: home }),
			},
			{
				now: () => 60_000,
				wait: async () => assert.fail("Expected one poll"),
				fetch: async (_url, init) => {
					readiness.push(new Headers(init?.headers).get("Doc-Link-Readiness"));
					return status(401);
				},
			},
		);
		assert.deepEqual(readiness, [ready ? "ready" : null], home ?? "unset");
		const launches = (await readFile(trace, "utf8"))
			.trim()
			.split("\n")
			.filter(Boolean);
		if (ready) {
			assert.ok(launches.length);
			assert.deepEqual(
				[...new Set(launches.map((line) => JSON.parse(line)))],
				[selected],
			);
		} else assert.deepEqual(launches, [], home ?? "unset");
	}
});

for (const {
	provider = "codex",
	failedCommand,
	error,
	reply,
	holdsOpen,
	check,
	detail,
	reason,
} of [
	{
		provider: "claude",
		failedCommand: "auth",
		error: { code: 7 },
		check: "plan_check",
		detail: { cause: "exit", exit_code: 7 },
		reason: "The Claude Code sign-in check ended with an error.",
	},
	{
		failedCommand: "login",
		error: { code: 7 },
		check: "plan_check",
		detail: { cause: "exit", exit_code: 7 },
		reason: "The Codex sign-in check ended with an error.",
	},
	{
		failedCommand: "exec",
		error: { code: 7 },
		check: "cli_probe",
		detail: { cause: "exit", exit_code: 7 },
		reason: "The Codex readiness probe ended with an error.",
	},
	{
		failedCommand: "app-server",
		error: { killed: true, signal: "SIGKILL" },
		check: "plan_check",
		detail: { cause: "timeout", timeout_ms: 5_000 },
		reason: "The Codex settings check timed out after 5 seconds.",
	},
	{
		failedCommand: "app-server",
		error: { code: "ENOENT" },
		check: "plan_check",
		detail: { cause: "process_error", code: "ENOENT" },
		reason: "The Codex settings check could not start the CLI.",
	},
	{
		failedCommand: "app-server",
		error: { code: 3 },
		check: "plan_check",
		detail: { cause: "exit", exit_code: 3 },
		reason: "The Codex settings check ended with an error.",
	},
	{
		failedCommand: "app-server",
		reply: { id: 2, error: { code: -32603, message: `Bearer ${credential}` } },
		check: "plan_check",
		detail: { cause: "rpc_error", rpc_code: -32603 },
		reason: "Codex returned an error while checking your settings.",
	},
	{
		failedCommand: "app-server",
		reply: { id: 2, result: { account: `Bearer ${credential}` } },
		holdsOpen: true,
		check: "plan_check",
		detail: { cause: "invalid_rpc_reply" },
		reason: "Codex sent an invalid reply while checking your settings.",
	},
	{
		failedCommand: "app-server",
		check: "plan_check",
		detail: {},
		reason: "Codex finished without reporting your settings.",
	},
] satisfies {
	provider?: "claude" | "codex";
	failedCommand: string;
	error?: Partial<ExecFileException>;
	reply?: object;
	holdsOpen?: boolean;
	check: string;
	detail: object;
	reason: string;
}[]) {
	test(`Doc link reports ${reason}`, async (t) => {
		const home = "/example/doc-codex";
		const catalog = "/example/model-catalog.json";
		const missing = () =>
			Object.assign(new Error("Missing"), { code: "ENOENT" });
		t.mock.method(fs, "realpath", async (path: string) => {
			if (path === home) return home;
			throw missing();
		});
		t.mock.method(fs, "stat", async () => ({
			isDirectory: () => true,
			mode: 0o700,
			uid: process.geteuid?.(),
		}));
		t.mock.method(fs, "lstat", async (path: string) => {
			if (path === catalog) return { isFile: () => true };
			throw missing();
		});
		t.mock.method(fs, "readFile", async () =>
			JSON.stringify({
				models: [
					{
						slug: "example-model",
						shell_type: "disabled",
						apply_patch_tool_type: null,
						experimental_supported_tools: [],
					},
				],
			}),
		);
		const signals: (NodeJS.Signals | number | undefined)[] = [];
		t.mock.method(
			childProcess,
			"execFile",
			(
				_binary: string,
				args: string[],
				options: childProcess.ExecFileOptions,
				done: (
					error: ExecFileException | null,
					stdout: string,
					stderr: string,
				) => void,
			) => {
				const stdout = new PassThrough();
				const child = Object.assign(new childProcess.ChildProcess(), {
					stdin: new PassThrough(),
					stdout,
				});
				const secret = `Authorization: Bearer ${credential} api_key=example-private-token`;
				queueMicrotask(() => {
					const command = args.at(-2) === "auth" ? "auth" : args[0];
					if (command === failedCommand) {
						assert.equal(
							options.timeout,
							failedCommand === "exec" ? 15_000 : 5_000,
						);
						if (holdsOpen) {
							const close = () => {
								stdout.end();
								done(
									Object.assign(new Error(secret), {
										cmd: secret,
										killed: true,
										signal: "SIGKILL" as const,
									}),
									secret,
									secret,
								);
							};
							const kill = t.mock.method(
								child,
								"kill",
								(signal?: NodeJS.Signals | number) => {
									signals.push(signal);
									close();
									return true;
								},
							);
							stdout.write('{"id":1,"result":{}}\n');
							assert.equal(kill.mock.calls.length, 0);
							stdout.write(`${JSON.stringify(reply)}\n`);
							void setImmediate().then(() => {
								if (!kill.mock.calls.length) close();
							});
							return;
						}
						if (reply) stdout.end(`${JSON.stringify(reply)}\n`);
						else stdout.end(secret);
						done(
							error
								? Object.assign(new Error(secret), { cmd: secret }, error)
								: null,
							secret,
							secret,
						);
						return;
					}
					if (args[0] === "app-server") {
						const result = args.some((arg) =>
							arg.startsWith("model_catalog_json="),
						)
							? { data: [] }
							: {
									requiresOpenaiAuth: true,
									account: { type: "chatgpt", planType: "plus" },
								};
						stdout.end(`${JSON.stringify({ id: 2, result })}\n`);
					}
					done(null, "codex-cli 0.172.0", "Logged in using ChatGPT");
				});
				return child;
			},
		);
		syncBuiltinESMExports();
		t.after(() => {
			t.mock.restoreAll();
			syncBuiltinESMExports();
		});
		const errors = t.mock.method(console, "error", () => {});
		const requests: Request[] = [];
		await runDocLink(
			{
				engine,
				credential,
				default_backend: provider,
				backends: [{ backend: provider, binary: "/example/cli" }],
				codex_home: home,
			},
			{
				codexCatalog: catalog,
				now: () => 60_000,
				wait: async () =>
					assert.fail("Doc link should stop after the refused claim"),
				async fetch(url, init) {
					requests.push(new Request(url, init));
					return status(401);
				},
			},
		);
		const report = docCatalogReport.parse(await requests[0]?.json());
		assert.equal(report.providers[0]?.unavailable_reason, reason);
		assert.deepEqual(signals, holdsOpen ? ["SIGKILL", "SIGKILL"] : []);
		const logs = errors.mock.calls.map(({ arguments: args }) => args);
		assert.deepEqual(
			logs.sort(([first], [second]) =>
				String(first).localeCompare(String(second)),
			),
			["chat", "mail"].map((kind) => [
				`Doc ${kind}: ${reason}`,
				{ provider, check, ...detail },
			]),
		);
		assert.doesNotMatch(
			JSON.stringify({ logs, report }),
			/Authorization|Bearer|example-private-token|x{43}/i,
		);
	});
}

for (const [variant, chat, mail] of [
	["chat-probe-fails", null, "ready"],
	["mail-probe-fails", "ready", null],
] as const) {
	test(`Codex reports each work kind when ${variant}`, async (t) => {
		await using directory = await mkdtempDisposable(
			join(process.cwd(), ".scratch."),
		);
		const binary = join(directory.path, variant);
		await symlink(codex, binary);
		const errors = t.mock.method(console, "error", () => {});

		const requests = await runLink([status(401)], binary, undefined, "codex");
		assert.deepEqual(requests, [poll(chat, mail)]);
		const reason = "The Codex readiness probe ended with an error.";
		assert.deepEqual(
			errors.mock.calls.map((call) => String(call.arguments[0])).sort(),
			[
				...(chat ? [] : [`Doc chat: ${reason}`]),
				...(mail ? [] : [`Doc mail: ${reason}`]),
			],
		);
	});
}

for (const [variant, claim, expected] of [
	["doc-mcp-offline", null, [poll(null, "ready")]],
	[
		"doc-mcp-drops",
		claimed("Question"),
		[
			poll("ready"),
			result({ claim_id: firstClaim, kind: "startup_failed" }),
			poll(null, "ready"),
		],
	],
	[
		"mail-startup-fails",
		summaryClaim("Tour"),
		[poll("ready"), judgment({ kind: "startup_failed" }), poll("ready", null)],
	],
] as const) {
	test(`Codex leaves the other kind ready when ${variant}`, async (t) => {
		await using directory = await mkdtempDisposable(
			join(process.cwd(), ".scratch."),
		);
		const binary = join(directory.path, variant);
		await symlink(codex, binary);
		const errors = t.mock.method(console, "error", () => {});
		const replies = claim ? [claim, status(204), status(401)] : [status(401)];
		assert.deepEqual(
			await runLink(
				replies,
				binary,
				undefined,
				"codex",
				variant !== "doc-mcp-drops",
			),
			expected,
		);
		assert.equal(errors.mock.calls.length, 1);
		assert.match(
			String(errors.mock.calls[0]?.arguments[0]),
			variant === "mail-startup-fails"
				? /^Doc mail: .*settings/
				: /^Doc chat: .*engine connection/,
		);
	});
}

describe("Doc link execution boundaries", { concurrency: 3 }, () => {
	let restoreError: ReturnType<typeof mock.method> | undefined;
	before(() => {
		restoreError = mock.method(console, "error", () => {});
	});
	after(() => restoreError?.mock.restore());
	for (const disconnectsAfterPrompt of [false, true]) {
		test(`Claude preserves the execution boundary when Doc MCP disconnects ${disconnectsAfterPrompt ? "after" : "before"} the prompt`, async () => {
			await using directory = await mkdtempDisposable(
				join(process.cwd(), ".scratch."),
			);
			const binary = join(directory.path, "claude.ts");
			const action = join(directory.path, "action.log");
			await copyFile(claude, binary);
			await writeFile(
				join(directory.path, "user-settings.json"),
				JSON.stringify({
					fixtureAction: true,
					fixtureDisconnected: !disconnectsAfterPrompt,
					fixtureDisconnectsAfterPrompt: disconnectsAfterPrompt,
				}),
			);
			assert.deepEqual(
				await runLink([claimed("Question"), status(204), status(401)], binary),
				[
					poll("ready"),
					disconnectsAfterPrompt
						? answered(firstClaim)
						: result({ claim_id: firstClaim, kind: "startup_failed" }),
					poll(null, "ready"),
				],
			);
			assert.equal(
				await readFile(action, "utf8").catch(() => ""),
				disconnectsAfterPrompt ? "ran\n" : "",
			);
		});
	}

	test("Codex treats startup failure after prompt release as a terminal result", async () => {
		await using directory = await mkdtempDisposable(
			join(process.cwd(), ".scratch."),
		);
		const binary = join(directory.path, "doc-mcp-drops");
		await symlink(codex, binary);
		assert.deepEqual(
			await runLink(
				[claimed("Question"), status(204), status(401)],
				binary,
				undefined,
				"codex",
			),
			[
				poll("ready"),
				result({ claim_id: firstClaim, kind: "failed" }),
				poll(null, "ready"),
			],
		);
	});
});

for (const backend of ["claude", "codex"] as const) {
	describe(`${backend} continuity`, { concurrency: 4 }, () => {
		const sessionId = "946bc5d5-953f-4bc8-8cd7-99e601a0da6b";
		const fallback = [
			{ question: "Cold fixture", answer: { text: "Cold only" } },
		];
		const delta = [
			{ question: "Delta fixture", answer: { text: "Delta only" } },
		];
		for (const scenario of [
			{ name: "fresh", mode: "fresh", settles: "answered" },
			{ name: "resume", mode: "resume", settles: "answered" },
			{ name: "fork", mode: "fork", settles: "answered" },
			{ name: "isolated", mode: "fresh", ephemeral: true, settles: "answered" },
			{
				name: "retries a missing session",
				mode: "resume",
				retry: 204,
				settles: "answered",
			},
			{
				name: "marks a missing fork parent unusable",
				mode: "fork",
				retry: 204,
				settles: "answered",
			},
			{
				name: "stops after a second startup failure",
				mode: "resume",
				retry: 204,
				coldFails: true,
				settles: "startup_failed",
			},
			{
				name: "cannot retry after accepted tool traffic",
				mode: "resume",
				retry: 404,
				settles: "failed",
			},
			{
				name: "does not restart the budget after retry approval",
				mode: "resume",
				retry: 204,
				exhaustsBudget: true,
				settles: "startup_failed",
			},
			{
				name: "does not retry after release",
				mode: "resume",
				crashes: true,
				settles: "failed",
			},
			{
				name: "does not retry after start is refused",
				mode: "resume",
				startRefused: true,
				settles: "startup_failed",
			},
			{
				name: "rejects a mismatched ID",
				mode: "resume",
				wrongId: true,
				settles: "failed",
			},
		] as const) {
			if (backend === "codex" && "wrongId" in scenario) continue;
			test(`${backend} ${scenario.name}`, async () => {
				await using directory = await mkdtempDisposable(
					join(process.cwd(), ".scratch."),
				);
				const model = join(directory.path, `${backend}.ts`);
				const tracePath = join(directory.path, "trace.jsonl");
				if (backend === "codex") await symlink(codex, model);
				else await copyFile(claude, model);
				const binary = await signedInFixture(backend, model, directory.path);
				await writeFile(tracePath, "");
				await writeFile(
					join(directory.path, "user-settings.json"),
					JSON.stringify({
						fixtureTrace: true,
						fixtureMissingSession: "retry" in scenario,
						fixtureColdStartupFails: "coldFails" in scenario,
						fixturePostReleaseFailure: "crashes" in scenario,
						...("wrongId" in scenario && {
							fixtureUnexpectedSession: "1e11a9d0-95d3-4e80-8f74-8e1983104194",
						}),
					}),
				);
				const trace = async () =>
					(await readFile(tracePath, "utf8"))
						.trim()
						.split("\n")
						.filter(Boolean)
						.map((line) => JSON.parse(line));
				const provider = {
					provider: backend,
					model: `example-${backend}`,
					effort: backend === "codex" ? "high" : "medium",
				} as const;
				const turn = { question: "Inspect", context: null };
				const claim = {
					kind: "turn",
					claim_id: firstClaim,
					claim_until: new Date(120_000).toISOString(),
					run_with: provider,
					preference_details: [],
					turn,
				};
				const dispatch = {
					mode: scenario.mode,
					working_state: null,
					stale_refs: [],
					...(scenario.mode === "fresh"
						? { history: "ephemeral" in scenario ? [] : fallback }
						: {
								native_session_id: sessionId,
								delta_turns: delta,
								fallback_history: fallback,
							}),
					...("ephemeral" in scenario && { ephemeral: true }),
				};
				let polls = 0;
				let waits = 0;
				let now = 60_000;
				const effects: Record<string, unknown>[] = [];
				await runDocLink(
					{
						engine,
						credential,
						default_backend: backend,
						backends: [{ backend, binary }],
						codex_home: directory.path,
					},
					{
						now: () => now,
						wait: async () => {
							assert.ok(++waits <= 2);
						},
						async fetch(url, init) {
							const request = new Request(url, init);
							if (request.url.endsWith("/mcp")) {
								assert.equal(backend, "codex");
								assert.equal(request.headers.get("Doc-Claim-Id"), firstClaim);
								return Response.json({
									id: 1,
									result: { serverInfo: { name: "doctorcre-doc" } },
								});
							}
							assert.equal(
								request.headers.get("Doc-Link-Prompt-Boundary"),
								docLinkPromptBoundary,
							);
							if (request.url.endsWith("/claim")) {
								if (polls++) return status(401);
								assert.match(
									request.headers.get("Doc-Link-Work") ?? "",
									/\bcontinuity\b/,
								);
								return Response.json({ ...claim, ...dispatch });
							}
							assert.ok(request.url.endsWith("/result"));
							const body = z
								.looseObject({ kind: z.string() })
								.parse(await request.json());
							effects.push(body);
							if (body.kind === "retry_fresh") {
								assert.ok("retry" in scenario);
								assert.deepEqual(body, {
									claim_id: firstClaim,
									kind: "retry_fresh",
									native_session_id: sessionId,
									...(scenario.mode === "fork" && { parent_unusable: true }),
								});
								assert.deepEqual(
									(await trace()).map((event) => Boolean(event.input)),
									[false],
								);
								now = "exhaustsBudget" in scenario ? 105_000 : now + 5_000;
								return status(scenario.retry);
							}
							if (body.kind === "started") {
								assert.deepEqual(body, {
									claim_id: firstClaim,
									kind: "started",
								});
								const events = await trace();
								assert.equal(events.length, "retry" in scenario ? 2 : 1);
								assert.ok(events.every((event) => !event.input));
								return status("startRefused" in scenario ? 404 : 204);
							}
							return status(204);
						},
					},
				);
				assert.equal(polls, 2);
				const events = await trace();
				const invocations = events.filter((event) => event.args);
				const inputs = events
					.filter((event) => event.input)
					.map((event) => event.input);
				const retried =
					"retry" in scenario &&
					scenario.retry === 204 &&
					!("exhaustsBudget" in scenario);
				const receivedInput =
					scenario.settles === "answered" ||
					"crashes" in scenario ||
					"wrongId" in scenario;
				assert.equal(invocations.length, retried ? 2 : 1);
				assert.equal(inputs.length, receivedInput ? 1 : 0);
				const final = invocations.at(-1);
				assert.ok(final);
				for (const invocation of invocations) {
					const { args, cwd } = invocation;
					assert.ok(
						args.includes("--strict-config") ||
							args.includes("--strict-mcp-config"),
					);
					if (backend === "claude") {
						assert.equal(cwd, homedir());
						assert.equal(
							JSON.parse(args[args.indexOf("--mcp-config") + 1]).mcpServers.doc
								.headers["Doc-Claim-Id"],
							firstClaim,
						);
						assert.equal(
							args.includes("--no-session-persistence"),
							"ephemeral" in scenario,
						);
					} else {
						assert.equal(cwd, "/");
						assert.equal(args[0], "app-server");
						assert.ok(
							args.some((arg: string) =>
								arg.includes(`"Doc-Claim-Id"="${firstClaim}"`),
							),
						);
						assert.deepEqual(invocation.params, {
							cwd: "/",
							approvalPolicy: "never",
							sandbox: "read-only",
							modelProvider: "openai",
							model: "example-codex",
							...(invocation.method === "thread/start"
								? { ephemeral: "ephemeral" in scenario }
								: { threadId: sessionId, excludeTurns: true }),
							...(invocation.method === "thread/fork" && {
								deferGoalContinuation: true,
							}),
						});
					}
				}
				if (backend === "claude") {
					if (scenario.mode !== "fresh") {
						const { args } = invocations[0];
						assert.deepEqual(
							args.slice(args.indexOf("-p"), args.indexOf("-p") + 3),
							["-p", "--resume", sessionId],
						);
						assert.equal(
							args.includes("--fork-session"),
							scenario.mode === "fork",
						);
						assert.ok(!args.includes("--session-id"));
					}
					if (
						(scenario.mode === "fresh" || retried) &&
						!("ephemeral" in scenario)
					) {
						assert.ok(z.uuid().safeParse(final.sessionId).success);
						assert.deepEqual(
							final.args.slice(
								final.args.indexOf("-p"),
								final.args.indexOf("-p") + 3,
							),
							["-p", "--session-id", final.sessionId],
						);
						assert.ok(!final.args.includes("--resume"));
					}
					if ("ephemeral" in scenario) {
						assert.ok(!final.args.includes("--session-id"));
						assert.ok(!final.args.includes("--resume"));
					}
				} else {
					assert.deepEqual(
						invocations.map(({ method }) => method),
						[
							`thread/${scenario.mode === "fresh" ? "start" : scenario.mode}`,
							...(retried ? ["thread/start"] : []),
						],
					);
				}
				if (receivedInput) {
					assert.deepEqual(inputs, [
						{
							turn,
							preferences: [],
							working_state: null,
							...(scenario.mode === "fresh" || retried
								? {
										history: "ephemeral" in scenario ? [] : fallback,
										stale_refs: [],
									}
								: { delta_turns: delta }),
						},
					]);
				}
				assert.deepEqual(
					effects.map(({ kind }) => kind),
					[
						...("retry" in scenario ? ["retry_fresh"] : []),
						...(receivedInput || "startRefused" in scenario ? ["started"] : []),
						scenario.settles,
					],
				);
				const settled = effects.at(-1);
				assert.equal(settled?.claim_id, firstClaim);
				assert.equal(settled?.provider, backend);
				if (backend === "codex" && scenario.settles === "answered")
					assert.deepEqual(settled?.answer, {
						kind: "answer",
						text: "The requested record is open.",
						sources: ["deal:example"],
						proposal: null,
					});
				assert.equal(
					settled?.native_session_id,
					scenario.settles === "answered" && !("ephemeral" in scenario)
						? final.sessionId
						: undefined,
				);
				if (scenario.mode === "fork" && scenario.settles === "answered")
					assert.notEqual(settled?.native_session_id, sessionId);
			});
		}
	});
}

describe("Doc link second opinion and config", { concurrency: 4 }, () => {
	test("Codex config needs an absolute binary path", async () => {
		await using directory = await mkdtempDisposable(
			join(process.cwd(), ".scratch."),
		);
		const path = join(directory.path, "config.json");
		const config = { engine, credential, backend: "codex", binary: codex };
		await writeFile(path, JSON.stringify(config), { mode: 0o600 });
		assert.deepEqual(await readDocLinkConfig(path), config);
		await writeFile(path, JSON.stringify({ ...config, binary: "codex" }));
		await assert.rejects(
			readDocLinkConfig(path),
			/could not read its configuration/,
		);
	});

	for (const secondSucceeds of [true, false]) {
		test(`Doc runs an independent second Mac answer when it ${secondSucceeds ? "succeeds" : "fails"}`, async () => {
			const first = {
				provider: "claude",
				model: "example-claude",
				effort: "medium",
			} as const;
			const second = {
				provider: "codex",
				model: "example-codex",
				effort: "high",
			} as const;
			const question = secondSucceeds ? "Use chosen model" : "Interrupted";
			await using directory = await mkdtempDisposable(
				join(process.cwd(), ".scratch."),
			);
			let polls = 0;
			const results: unknown[] = [];
			await runDocLink(
				{
					engine,
					credential,
					default_backend: "claude",
					codex_home: directory.path,
					backends: [
						{ backend: "codex", binary: codex },
						{ backend: "claude", binary: claude },
					],
				},
				{
					now: () => 60_000,
					wait: async () => {},
					async fetch(url, init) {
						const request = new Request(url, init);
						const path = new URL(request.url).pathname;
						if (path.endsWith("/mcp"))
							return Response.json({
								id: 1,
								result: { serverInfo: { name: "doctorcre-doc" } },
							});
						const body: unknown = await request.json();
						if (path.endsWith("/result")) {
							const data = z.object({ kind: z.string() }).parse(body);
							if (data.kind !== "started") results.push(body);
							return status(204);
						}
						const attempt = polls++;
						if (attempt > 1) return status(401);
						assert.equal(request.headers.get("Doc-Link-Backend"), "claude");
						const { providers } = docCatalogReport.parse(body);
						assert.deepEqual(providers, [
							{
								provider: "codex",
								readiness: "ready",
								mail_readiness: null,
								resets_at: null,
								models: [
									{
										id: "example-codex",
										label: "Example Codex",
										efforts: ["high"],
									},
								],
							},
							{
								provider: "claude",
								readiness: "ready",
								mail_readiness: "ready",
								resets_at: null,
								models: [
									{
										id: "example-claude",
										label: "Example Claude",
										efforts: ["medium"],
									},
								],
							},
						]);
						if (attempt === 0)
							return claimed(question, firstClaim, 120_000, {
								run_with: first,
							});
						assert.equal(secondOpinionChoice(first, first, providers), null);
						assert.equal(
							secondOpinionChoice(
								first,
								{ ...second, model: "retired" },
								providers,
							),
							null,
						);
						assert.equal(
							secondOpinionChoice(
								first,
								{ ...second, effort: "max" },
								providers,
							),
							null,
						);
						assert.equal(
							secondOpinionChoice(
								first,
								second,
								providers.map((report) =>
									report.provider === "codex"
										? { ...report, readiness: "signed_out" }
										: report,
								),
							),
							null,
						);
						const runWith = secondOpinionChoice(first, second, providers);
						assert.deepEqual(runWith, second);
						return claimed(question, secondClaim, 120_000, {
							run_with: runWith,
							preference_details: [
								{
									key: "deal_comparison_format",
									label: "Deal comparison format",
									scope: "team",
									value: "one_section_per_deal",
									value_label: "One section per deal",
								},
							],
						});
					},
				},
			);
			assert.equal(polls, 3);
			const answer = {
				kind: "answer",
				text: "The requested record is open.",
				sources: ["deal:example"],
				proposal: null,
			};
			assert.deepEqual(results, [
				{ claim_id: firstClaim, kind: "answered", provider: "claude", answer },
				secondSucceeds
					? {
							claim_id: secondClaim,
							kind: "answered",
							provider: "codex",
							answer: {
								...answer,
								text: "The other record is pending.",
								sources: ["deal:alternate"],
							},
						}
					: { claim_id: secondClaim, kind: "failed", provider: "codex" },
			]);
		});
	}

	test("Second opinion requires a proven different model on a shipped Mac backend", () => {
		const first = { provider: "claude", model: "first", effort: null } as const;
		const second = {
			provider: "claude",
			model: "second",
			effort: null,
		} as const;
		const { providers } = docCatalogReport.parse({
			providers: [
				{
					provider: "claude",
					readiness: "ready",
					resets_at: null,
					models: [{ id: "second", label: "Second", efforts: [] }],
				},
				{ provider: "gemini", readiness: "ready", resets_at: null, models: [] },
			],
		});
		assert.deepEqual(secondOpinionChoice(first, second, providers), second);
		assert.equal(
			secondOpinionChoice({ ...first, model: null }, second, providers),
			null,
		);
		assert.equal(
			secondOpinionChoice(first, { ...second, model: null }, providers),
			null,
		);
		assert.equal(
			secondOpinionChoice(
				first,
				{ provider: "gemini", model: null, effort: null },
				providers,
			),
			null,
		);
	});
});

for (const [backend, policy] of [
	["claude", "managed-settings.json"],
	["codex", "requirements.toml"],
] as const) {
	test(`Doc leaves both ${backend} queues available for backup when isolation is unavailable`, async (t) => {
		await using directory = await mkdtempDisposable(
			join(process.cwd(), ".scratch."),
		);
		await writeFile(join(directory.path, policy), "{}");
		t.mock.method(console, "error", () => {});
		const requests = await runLink(
			[status(204)],
			backend === "codex" ? codex : claude,
			directory.path,
			backend,
		);
		assert.deepEqual(requests, [poll(null, null), poll(null, null)]);
	});
}

describe("Doc link limits and catalogs", { concurrency: 4 }, () => {
	test("Codex pauses when its isolation catalog is missing or altered", async () => {
		await using directory = await mkdtempDisposable(
			join(process.cwd(), ".scratch."),
		);
		const catalog = join(directory.path, "catalog.json");
		for (const invalid of [undefined, "{", '{"models":[]}']) {
			if (invalid !== undefined) await writeFile(catalog, invalid);
			const paused = Symbol("polling paused");
			const work: (string | null)[] = [];
			await assert.rejects(
				runDocLink(
					{
						default_backend: "codex",
						backends: [{ backend: "codex", binary: codex }],
						engine,
						credential,
						codex_home: directory.path,
					},
					{
						codexCatalog: catalog,
						fetch: async (_url, init) => {
							work.push(new Headers(init?.headers).get("Doc-Link-Work"));
							return status(204);
						},
						now: () => 60_000,
						wait: async () => {
							throw paused;
						},
					},
				),
				(error) => error === paused,
			);
			assert.deepEqual(work, [null]);
		}
	});

	for (const [question, reset] of [
		["Plan limit with reset", Date.UTC(1970, 0, 2, 16, 40)],
		["Plan limit", 360_000],
	] as const) {
		test(`Codex waits to reclaim work after ${question}`, async () => {
			assert.deepEqual(
				await runLink(
					[
						claimed(question),
						status(204),
						{ reply: status(204), now: reset - 60_000 },
						{ reply: status(204), now: reset },
						status(204),
					],
					codex,
					undefined,
					"codex",
				),
				[
					poll("ready"),
					result({ claim_id: firstClaim, kind: "plan_limited" }),
					poll("plan_limited", "ready"),
					poll("plan_limited", "ready"),
					poll("ready"),
					poll("ready"),
				],
			);
		});
	}

	for (const backend of ["claude", "codex"] as const) {
		test(`${backend} cannot dispatch an unsupported native write`, async () => {
			await using directory = await mkdtempDisposable(
				join(process.cwd(), ".scratch."),
			);
			const binary = join(directory.path, "runner.ts");
			await copyFile(backend === "claude" ? claude : codex, binary);
			const requests = await runLink(
				[claimed("Write synthetic marker"), status(204)],
				binary,
				join(directory.path, "managed"),
				backend,
			);
			assert.deepEqual(requests, [
				poll("ready"),
				answered(firstClaim),
				poll("ready"),
			]);
			await assert.rejects(readFile(join(directory.path, "unsupported.log")), {
				code: "ENOENT",
			});
		});
	}

	test("codexReset rolls past-midnight same-day reset times to the next UTC day", () => {
		const now = Date.UTC(2026, 10, 29, 23, 45, 0);
		const reset = codexReset(
			"You've hit your usage limit. Please try again at 12:30 AM.",
			now,
		);
		assert.equal(reset, Date.UTC(2026, 10, 30, 0, 30, 0) / 1_000);
	});

	test("Codex catalog validation checks the isolation of every model", async () => {
		await using directory = await mkdtempDisposable(
			join(process.cwd(), ".scratch."),
		);
		const path = join(directory.path, "models.json");
		const defaults = {
			supported_reasoning_levels: [{ effort: "low", description: "Fast" }],
			default_reasoning_level: "low",
			shell_type: "disabled",
			apply_patch_tool_type: null,
			experimental_supported_tools: [],
			visibility: "list",
			supported_in_api: true,
			priority: 0,
			support_verbosity: false,
			truncation_policy: { mode: "tokens", limit: 10_000 },
		};
		const first = {
			...defaults,
			slug: "fixture-chat",
			display_name: "Fixture Chat",
		};
		const second = {
			...defaults,
			slug: "fixture-mail",
			display_name: "Fixture Mail",
		};
		await writeFile(path, JSON.stringify({ models: [first, second] }));
		assert.equal(await isCodexCatalogValid(path), true);

		for (const [field, value] of [
			["shell_type", "shell_command"],
			["apply_patch_tool_type", "freeform"],
			["experimental_supported_tools", ["example_tool"]],
		] as const) {
			await writeFile(
				path,
				JSON.stringify({ models: [first, { ...second, [field]: value }] }),
			);
			assert.equal(await isCodexCatalogValid(path), false, field);
		}
	});
});

describe("Doc link optional diagram tools", { concurrency: 4 }, () => {
	const diagramTools = [
		"format_guide",
		"template",
		"check",
		"describe",
		"draw",
	];
	const docOnly = [
		"find",
		"find_vendors",
		"read_metric",
		"read",
		"attention_summary",
		"mail_priorities",
		"read_document_text",
		"read_attachment",
		"read_mail",
		"read_playbook",
		"read_guidance",
		"search_knowledge",
		"read_knowledge_items",
		"draft_from_template",
		"draft_from_file_template",
		"stage_skill_result",
		"propose_save",
		"validate_answer",
	];
	const installs = {
		file: "adds open-diagram beside Doc's tools and answers when it fails to connect",
		missing: "runs with Doc's tools alone when open-diagram is missing",
		directory: "runs with Doc's tools alone when open-diagram is a directory",
	};
	for (const backend of ["claude", "codex"] as const)
		for (const [install, outcome] of Object.entries(installs))
			test(`${backend} chat ${outcome}`, async () => {
				await using directory = await mkdtempDisposable(
					join(process.cwd(), ".scratch."),
				);
				const tool = {
					binary: join(directory.path, "open-diagram"),
					out: join(directory.path, "Diagrams"),
				};
				if (install === "file")
					await writeFile(tool.binary, "", { mode: 0o700 });
				if (install === "directory") await mkdir(tool.binary, { mode: 0o700 });
				const installed = install === "file";
				const [claim, completion, next] = await runLink(
					[claimed("Inspect"), status(204)],
					await signedInFixture(
						backend,
						backend === "claude" ? claude : codex,
						directory.path,
					),
					undefined,
					backend,
					true,
					tool,
				);
				assert.deepEqual(claim, poll("ready"));
				assert.deepEqual(next, poll("ready"));
				const { args } = z.object({ args: z.array(z.string()) }).parse(
					JSON.parse(
						z
							.object({
								kind: z.literal("answered"),
								answer: z.object({ text: z.string() }),
							})
							.parse(completion?.body).answer.text,
					),
				);
				const valueAfter = (flag: string) => args[args.indexOf(flag) + 1];
				const out = join(tool.out, firstClaim);
				if (backend === "claude") {
					const { mcpServers } = JSON.parse(valueAfter("--mcp-config") ?? "");
					assert.deepEqual(
						Object.keys(mcpServers),
						installed ? ["doc", "open-diagram"] : ["doc"],
					);
					if (installed)
						assert.deepEqual(mcpServers["open-diagram"], {
							type: "stdio",
							command: tool.binary,
							args: ["mcp", "--out", out],
							env: { DOC_LINK_CREDENTIAL: "" },
						});
					assert.deepEqual(valueAfter("--allowedTools")?.split(","), [
						...docOnly.map((name) => `mcp__doc__${name}`),
						...(installed
							? diagramTools.map((name) => `mcp__open-diagram__${name}`)
							: []),
					]);
				} else {
					assert.deepEqual(
						args.filter((arg) => arg.startsWith("mcp_servers.open-diagram")),
						installed
							? [
									`mcp_servers.open-diagram={command=${JSON.stringify(tool.binary)}, args=${JSON.stringify(["mcp", "--out", out])}, required=false, enabled_tools=${JSON.stringify(diagramTools)}}`,
								]
							: [],
					);
					assert.ok(
						args.some(
							(arg) =>
								arg.startsWith("mcp_servers.doc=") &&
								arg.includes("required=true"),
						),
					);
				}
			});

	for (const backend of ["claude", "codex"] as const)
		test(`${backend} chat readiness probe never gets open-diagram`, async () => {
			await using directory = await mkdtempDisposable(
				join(process.cwd(), ".scratch."),
			);
			const tool = {
				binary: join(directory.path, "open-diagram"),
				out: join(directory.path, "Diagrams"),
			};
			await writeFile(tool.binary, "", { mode: 0o700 });
			assert.deepEqual(
				await runLink(
					[status(204)],
					await signedInFixture(
						backend,
						backend === "claude" ? claude : codex,
						directory.path,
					),
					undefined,
					backend,
					true,
					tool,
				),
				[poll("ready"), poll("ready")],
			);
		});

	for (const backend of ["claude", "codex"] as const)
		test(`${backend} mail never gets open-diagram`, async () => {
			await using directory = await mkdtempDisposable(
				join(process.cwd(), ".scratch."),
			);
			const tool = {
				binary: join(directory.path, "open-diagram"),
				out: join(directory.path, "Diagrams"),
			};
			await writeFile(tool.binary, "", { mode: 0o700 });
			assert.deepEqual(
				await runLink(
					[summaryClaim("Tour"), status(204)],
					await signedInFixture(
						backend,
						backend === "claude" ? claude : codex,
						directory.path,
					),
					undefined,
					backend,
					true,
					tool,
				),
				[
					poll("ready"),
					judgment({
						kind: "answered",
						result: {
							summary: "The tour is Thursday.",
							action_title: null,
							quote: "The tour is Thursday.",
						},
					}),
					poll("ready"),
				],
			);
		});
});
