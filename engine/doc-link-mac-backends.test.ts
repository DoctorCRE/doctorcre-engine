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
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { after, before, describe, mock, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { runDocLink } from "../scripts/doc-link.ts";
import { backends } from "../scripts/doc-link-backends.ts";
import { docCatalogReport } from "./doc-models.ts";
import { registerDocTools } from "./doc-tools.ts";
import {
	answered,
	claimed,
	claude,
	codex,
	credential,
	engine,
	firstClaim,
	judgment,
	managedSettingsIn,
	continuityPoll as poll,
	result,
	runLink,
	signedInFixture,
	status,
	summaryClaim,
} from "./test-doc-link.ts";

before(() => mock.timers.enable({ apis: ["setInterval"] }));
after(() => mock.timers.reset());

const formatAnswer = {
	kind: "answer",
	text: "The fixture record is open.",
	sources: [],
	proposal: null,
};
const rawAnswer = JSON.stringify(formatAnswer);
const fencedAnswer = `  \`\`\`json\n${rawAnswer}\n\`\`\`\n`;
const plainAnswer = "Private fixture reply.";

async function registeredTools(context: object) {
	const server = new McpServer({ name: "doc", version: "1" });
	const client = new Client({ name: "fixture", version: "1" });
	const [link, engine] = InMemoryTransport.createLinkedPair();
	const unused = () =>
		assert.fail("Listing tools must not read records or files");
	try {
		registerDocTools(server, {
			context,
			deal: firstClaim,
			turnId: firstClaim,
			partner: "joe",
			partnerId: firstClaim,
			draft: undefined,
			state: { reads: 0, sources: {} },
			timeout: null,
			readConnection: "",
			ownerDb: {} as NonNullable<
				Parameters<typeof registerDocTools>[1]["ownerDb"]
			>,
			templateBindings: {
				DEAL_DOCUMENTS: {
					head: unused,
					get: unused,
					put: unused,
					delete: unused,
				},
			},
		});
		await server.connect(engine);
		await client.connect(link);
		return (await client.listTools()).tools.map(({ name }) => name);
	} finally {
		await client.close();
		await server.close();
	}
}

test("Codex enables exactly the registered Doc reads and actions for each chat", async () => {
	await using directory = await mkdtempDisposable(
		join(tmpdir(), "doc-config-"),
	);
	const binary = join(directory.path, "codex");
	await writeFile(
		binary,
		`#!/usr/bin/env node
const text = JSON.stringify({ args: process.argv.slice(2) });
console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text } }));
console.log(JSON.stringify({ type: "turn.completed" }));
`,
		{ mode: 0o700 },
	);
	async function config(localFiling?: boolean) {
		const outcome = await backends.codex.run(binary, 10_000, {
			allowTools: localFiling !== undefined,
			prompt: "Fixture",
			input: "{}",
			...(localFiling !== undefined && {
				chat: { url: engine, claimId: firstClaim, credential, localFiling },
			}),
		});
		assert.equal(outcome.kind, "answered");
		return z.array(z.string()).parse(outcome.answer.args);
	}
	async function enabled(localFiling: boolean) {
		const server = (await config(localFiling)).find((arg) =>
			arg.startsWith("mcp_servers.doc="),
		);
		const names = server?.match(/enabled_tools=(\[.*\])/u)?.[1];
		assert.ok(names);
		return z.array(z.string()).parse(JSON.parse(names));
	}
	const allowed = await enabled(false);
	const ordinary = await registeredTools({});
	const debrief = await registeredTools({
		kind: "deal",
		id: firstClaim,
		debrief: true,
	});
	const opinion = await registeredTools({ second_opinion_of: firstClaim });
	assert.deepEqual(
		[ordinary.length, debrief.length, opinion.length],
		[28, 29, 25],
	);
	assert.deepEqual(
		opinion,
		ordinary.filter(
			(name) =>
				![
					"draft_from_template",
					"draft_from_file_template",
					"propose_save",
				].includes(name),
		),
	);
	const registered = [ordinary, debrief, opinion];
	for (const names of registered)
		assert.ok(names.includes("list_calendar_meetings"));
	assert.deepEqual(
		registered.map((tools) => tools.filter((name) => allowed.includes(name))),
		registered,
	);
	assert.ok(!ordinary.includes("read_attachment"));
	assert.ok(!allowed.includes("propose_local_file"));
	assert.deepEqual(await enabled(true), [...allowed, "propose_local_file"]);
	const isolated = await config();
	assert.deepEqual(
		isolated.filter((arg) => arg.startsWith("mcp_servers")),
		["mcp_servers={}"],
	);
	assert.deepEqual(
		ordinary.filter((name) => isolated.includes(name)),
		[],
	);
});

for (const scenario of [
	{
		backend: "claude",
		name: "accepts fenced JSON",
		reply: fencedAnswer,
		runs: 1,
	},
	{
		backend: "codex",
		name: "accepts fenced JSON",
		reply: fencedAnswer,
		runs: 1,
	},
	{
		backend: "claude",
		name: "corrects prose",
		reply: plainAnswer,
		runs: 2,
	},
	{ backend: "codex", name: "corrects prose", reply: plainAnswer, runs: 2 },
	{
		backend: "claude",
		name: "stops when the correction also returns prose",
		reply: `${plainAnswer}\n${fencedAnswer}`,
		runs: 2,
		fails: true,
	},
	{
		backend: "claude",
		name: "corrects from the turn input when fresh reports a different session",
		reply: plainAnswer,
		runs: 2,
		mismatchedId: true,
	},
	{
		backend: "claude",
		name: "shares the correction budget with a 422 refusal",
		reply: plainAnswer,
		runs: 2,
		refused: true,
	},
] as const) {
	test(`Doc link ${scenario.backend} ${scenario.name}`, async (t) => {
		await using directory = await mkdtempDisposable(
			join(process.cwd(), ".scratch."),
		);
		const { backend } = scenario;
		const model = join(directory.path, `${backend}.ts`);
		if (backend === "claude") await copyFile(claude, model);
		else await symlink(codex, model);
		const binary = await signedInFixture(backend, model, directory.path);
		await writeFile(
			join(directory.path, "user-settings.json"),
			JSON.stringify({
				fixtureTrace: true,
				fixtureReply: scenario.reply,
				fixtureCorrectionReply: "fails" in scenario ? plainAnswer : rawAnswer,
				...("mismatchedId" in scenario && {
					fixtureUnexpectedSession: "wrong-session",
				}),
			}),
		);
		const log = t.mock.method(console, "error", () => {});
		const question = "Private fixture question";
		const completions: unknown[] = [];
		let claimedTurn = false;
		let waits = 0;
		await runDocLink(
			{
				engine,
				credential,
				default_backend: backend,
				backends: [{ backend, binary }],
				codex_home: directory.path,
			},
			{
				managedSettings: managedSettingsIn(join(directory.path, "managed")),
				now: () => 60_000,
				wait: async () => {
					assert.ok(++waits <= 2);
				},
				async fetch(url, init) {
					const request = new Request(url, init);
					if (request.url.endsWith("/claim")) {
						if (claimedTurn) return status(401);
						claimedTurn = true;
						return Response.json({
							...z.looseObject({}).parse(await claimed(question).json()),
							mode: "fresh",
							working_state: null,
							stale_refs: [],
						});
					}
					if (request.url.endsWith("/mcp")) {
						assert.equal(request.headers.get("Doc-Claim-Id"), firstClaim);
						return Response.json({
							id: 1,
							result: { serverInfo: { name: "doctorcre-doc" } },
						});
					}
					assert.ok(request.url.endsWith("/result"));
					const body = z
						.looseObject({ kind: z.string() })
						.parse(await request.json());
					completions.push(body);
					if (body.kind === "answered" && "refused" in scenario)
						return Response.json(
							{ status: 422, fields: ["visuals.0"] },
							{ status: 422 },
						);
					return status(204);
				},
			},
		);
		const trace = (await readFile(join(directory.path, "trace.jsonl"), "utf8"))
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		const invocations = trace.filter((event) => event.args);
		const inputs = trace
			.filter((event) => event.input)
			.map((event) => event.input);
		assert.equal(invocations.length, scenario.runs);
		assert.equal(inputs.length, scenario.runs);
		const sessionId = invocations[0].sessionId;
		if (scenario.runs === 2) {
			assert.match(
				inputs[1].correction.instruction,
				/return only .*JSON answer object/i,
			);
			if ("mismatchedId" in scenario) {
				assert.ok(invocations[1].args.includes("--no-session-persistence"));
				assert.ok(!invocations[1].args.includes("--resume"));
				assert.deepEqual(inputs[1].turn, inputs[0].turn);
			} else {
				assert.deepEqual(Object.keys(inputs[1]), ["correction"]);
				assert.match(
					inputs[1].correction.instruction,
					/without repeating tool calls/i,
				);
				if (backend === "claude")
					assert.ok(
						invocations[1].args.some(
							(arg: string, index: number, args: string[]) =>
								arg === "--resume" && args[index + 1] === sessionId,
						),
					);
				else {
					assert.equal(invocations[1].method, "thread/resume");
					assert.equal(invocations[1].params.threadId, sessionId);
				}
			}
		}
		assert.deepEqual(completions, [
			{ claim_id: firstClaim, kind: "started" },
			...("fails" in scenario
				? []
				: [
						{
							claim_id: firstClaim,
							kind: "answered",
							answer: formatAnswer,
							...(!("mismatchedId" in scenario) && {
								native_session_id: sessionId,
							}),
						},
					]),
			...("fails" in scenario || "refused" in scenario
				? [{ claim_id: firstClaim, kind: "failed" }]
				: []),
		]);
		assert.deepEqual(
			log.mock.calls.map(({ arguments: args }) => args),
			"fails" in scenario ? [["Doc link claude: invalid_json_output"]] : [],
		);
	});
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

test("Codex Doc uses the normal home for chat and refuses unsafe homes for mail", async (t) => {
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
	await mkdir(join(directory.path, "public"));
	// A restrictive umask would otherwise turn this unsafe fixture into a private home.
	await fs.chmod(join(directory.path, "public"), 0o755);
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
	for (const [home, mailReady] of [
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
		const mailReadiness: (string | null)[] = [];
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
					const headers = new Headers(init?.headers);
					readiness.push(headers.get("Doc-Link-Readiness"));
					mailReadiness.push(
						JSON.parse(headers.get("Doc-Link-Work-Readiness") ?? "null")
							?.mail ?? null,
					);
					return status(401);
				},
			},
		);
		assert.deepEqual(readiness, ["ready"], home ?? "unset");
		assert.deepEqual(
			mailReadiness,
			[mailReady ? "ready" : null],
			home ?? "unset",
		);
		const launches = (await readFile(trace, "utf8"))
			.trim()
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line));
		assert.deepEqual(
			[...new Set(launches)].sort(),
			(mailReady ? [personal, selected] : [personal]).sort(),
			home ?? "unset",
		);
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
				const stdin = new PassThrough();
				const stdout = new PassThrough();
				const child = Object.assign(new childProcess.ChildProcess(), {
					stdin,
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
						const requestText = String(stdin.read() ?? "");
						const result = requestText.includes('"model/list"')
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

describe("Doc attaches images to a tool-free run", () => {
	const images = [
		{ name: "original.png", contentType: "image/png", bytes: [1, 2, 3] },
		{ name: "annotated.jpg", contentType: "image/jpeg", bytes: [4, 5] },
	] as const;
	const prompt = "Fixture redraw instructions";
	const input = "Fixture redraw context";

	async function invoke(backend: "claude" | "codex", attach: boolean) {
		await using directory = await mkdtempDisposable(
			join(tmpdir(), "doc-images-"),
		);
		const capture = join(directory.path, "capture.json");
		const binary = join(directory.path, backend);
		await writeFile(
			binary,
			`#!/usr/bin/env node
const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(capture)}, JSON.stringify({ args: process.argv.slice(2), stdin: fs.readFileSync(0, "utf8") }));
const answer = ${JSON.stringify(rawAnswer)};
const events = ${backend === "claude"} ? [{ type: "result", subtype: "success", is_error: false, result: answer }] : [{ type: "thread.started" }, { type: "item.completed", item: { type: "agent_message", text: answer } }, { type: "turn.completed" }];
for (const event of events) process.stdout.write(JSON.stringify(event) + "\\n");
`,
			{ mode: 0o700 },
		);
		const attached = await Promise.all(
			images.map(async ({ name, contentType, bytes }) => {
				const path = join(directory.path, name);
				await writeFile(path, Buffer.from(bytes));
				return { path, contentType };
			}),
		);
		const outcome = await backends[backend].run(binary, 10_000, {
			allowTools: false,
			prompt,
			input,
			...(attach && { images: attached }),
		});
		assert.deepEqual(outcome, { kind: "answered", answer: formatAnswer });
		const { args, stdin } = z
			.object({ args: z.array(z.string()), stdin: z.string() })
			.parse(JSON.parse(await readFile(capture, "utf8")));
		return { args, stdin, paths: attached.map(({ path }) => path) };
	}

	test("Claude sends both images before the text as one stream-json message, with tools still off", async () => {
		const { args, stdin } = await invoke("claude", true);
		assert.ok(args.includes("-p"));
		assert.equal(args[args.indexOf("--input-format") + 1], "stream-json");
		assert.equal(args[args.indexOf("--output-format") + 1], "stream-json");
		assert.equal(args[args.indexOf("--tools") + 1], "");
		assert.equal(args[args.indexOf("--system-prompt") + 1], prompt);
		assert.ok(!args.includes("--allowedTools"));
		assert.deepEqual(JSON.parse(stdin), {
			type: "user",
			message: {
				role: "user",
				content: [
					...images.map(({ contentType, bytes }) => ({
						type: "image",
						source: {
							type: "base64",
							media_type: contentType,
							data: Buffer.from(bytes).toString("base64"),
						},
					})),
					{ type: "text", text: input },
				],
			},
			parent_tool_use_id: null,
		});
	});

	test("Claude keeps plain text input without images", async () => {
		const { args, stdin } = await invoke("claude", false);
		assert.ok(!args.includes("--input-format"));
		assert.equal(args[args.indexOf("--tools") + 1], "");
		assert.equal(stdin, input);
	});

	test("Codex attaches each image before the stdin prompt, with the sandbox and image viewer still off", async () => {
		const { args, stdin, paths } = await invoke("codex", true);
		assert.deepEqual(args.slice(-3), [
			...paths.map((path) => `--image=${path}`),
			"-",
		]);
		assert.equal(args[args.indexOf("--sandbox") + 1], "read-only");
		assert.equal(args[args.indexOf("view_image") - 1], "--disable");
		assert.equal(stdin, input);
	});

	test("Codex keeps its arguments without images", async () => {
		const { args, stdin } = await invoke("codex", false);
		assert.equal(args.at(-1), "-");
		assert.ok(!args.some((arg) => arg.startsWith("--image")));
		assert.equal(args[args.indexOf("--sandbox") + 1], "read-only");
		assert.equal(stdin, input);
	});
});

test("Isolated Codex substitutes the verified catalog model while interactive Codex passes the chosen model", async () => {
	await using directory = await mkdtempDisposable(
		join(tmpdir(), "doc-codex-model-"),
	);
	const capture = join(directory.path, "capture.json");
	const binary = join(directory.path, "codex");
	await writeFile(
		binary,
		`#!/usr/bin/env node
const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(capture)}, JSON.stringify({ args: process.argv.slice(2) }));
const answer = ${JSON.stringify(rawAnswer)};
for (const event of [
	{ type: "thread.started" },
	{ type: "item.completed", item: { type: "agent_message", text: answer } },
	{ type: "turn.completed" },
]) process.stdout.write(JSON.stringify(event) + "\\n");
`,
		{ mode: 0o700 },
	);
	const customModel = "example-custom-codex";

	const isolatedOutcome = await backends.codex.run(binary, 10_000, {
		allowTools: false,
		prompt: "Isolated prompt",
		input: "Isolated input",
		model: customModel,
		codexHome: directory.path,
	});
	assert.deepEqual(isolatedOutcome, { kind: "answered", answer: formatAnswer });
	const isolatedArgs = z
		.object({ args: z.array(z.string()) })
		.parse(JSON.parse(await readFile(capture, "utf8"))).args;
	assert.equal(
		isolatedArgs[isolatedArgs.indexOf("--model") + 1],
		"gpt-6.2-sol",
	);
	assert.ok(isolatedArgs.some((arg) => arg.startsWith("model_catalog_json=")));

	const interactiveOutcome = await backends.codex.run(binary, 10_000, {
		allowTools: true,
		prompt: "Interactive prompt",
		input: "Interactive input",
		model: customModel,
		codexHome: directory.path,
	});
	assert.deepEqual(interactiveOutcome, {
		kind: "answered",
		answer: formatAnswer,
	});
	const interactiveArgs = z
		.object({ args: z.array(z.string()) })
		.parse(JSON.parse(await readFile(capture, "utf8"))).args;
	assert.equal(
		interactiveArgs[interactiveArgs.indexOf("--model") + 1],
		customModel,
	);
	assert.ok(
		!interactiveArgs.some((arg) => arg.startsWith("model_catalog_json=")),
	);
});
