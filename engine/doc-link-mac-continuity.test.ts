import assert from "node:assert/strict";
import {
	copyFile,
	mkdtempDisposable,
	readFile,
	symlink,
	writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, mock, test } from "node:test";
import { z } from "zod";
import { readDocLinkConfig, runDocLink } from "../scripts/doc-link.ts";
import { backends, type ModelTask } from "../scripts/doc-link-backends.ts";
import { docCatalogReport, secondOpinionChoice } from "./doc-models.ts";
import { docLinkPromptBoundary } from "./doc-prompt.ts";
import {
	claimed,
	claude,
	codex,
	context,
	continuityPoll,
	credential,
	engine,
	firstClaim,
	runLink,
	secondClaim,
	signedInFixture,
	status,
} from "./test-doc-link.ts";

before(() => mock.timers.enable({ apis: ["setInterval"] }));
after(() => mock.timers.reset());

const sessionId = "946bc5d5-953f-4bc8-8cd7-99e601a0da6b";
const privateAnswer = { text: "Private answer" };
const reply = JSON.stringify(privateAnswer);
const counts = {
	input_tokens: 30,
	cache_read_input_tokens: 70,
	cache_creation_input_tokens: 0,
	output_tokens: 14,
};
const missing = {
	input_tokens: null,
	cache_read_input_tokens: null,
	cache_creation_input_tokens: null,
	output_tokens: null,
};

async function replay(
	provider: "claude" | "codex",
	events: object[],
	input: object,
	session?: "ephemeral" | "resume" | "fork",
) {
	await using directory = await mkdtempDisposable(join(tmpdir(), "doc-usage-"));
	const binary = join(directory.path, `${provider}.cjs`);
	await writeFile(
		binary,
		`#!/usr/bin/env node
const send = event => console.log(JSON.stringify(event));
const play = () => ${JSON.stringify(events)}.forEach(send);
if (!process.argv.includes("app-server")) play();
else require("node:readline").createInterface({input: process.stdin}).on("line", line => {
	const {id} = JSON.parse(line);
	if (id === 1) send({id, result:{}});
	if (id === 2) send({id, result:{ thread:{id:"private-thread",ephemeral:${session === "ephemeral"}}, cwd:"/private/path", approvalPolicy:"never", modelProvider:"openai",sandbox:{type:"dangerFullAccess"} }});
	if (id === 3) {
		send({id, result:{turn:{id:"private-turn"}}});
		play();
	}
});
`,
		{ mode: 0o700 },
	);
	const task: ModelTask = {
		prompt: "Private prompt",
		input: JSON.stringify(input),
		allowTools: Boolean(session),
		...(session && {
			chat: { url: engine, claimId: firstClaim, credential },
			nativeSession:
				session === "ephemeral"
					? { mode: session }
					: {
							mode: session,
							id: session === "fork" ? sessionId : "private-thread",
						},
			beforePrompt: async () => true,
		}),
	};
	return await backends[provider].run(binary, 10_000, task);
}

for (const mode of ["resume", "fork"] as const) {
	const ids = { threadId: "private-thread", turnId: "private-turn" };
	const inputs = {
		inputTokens: 100,
		cachedInputTokens: 70,
		cacheWriteInputTokens: 0,
	};
	const update = (outputTokens: number) => ({
		method: "thread/tokenUsage/updated",
		params: {
			...ids,
			tokenUsage: {
				total: { ...inputs, outputTokens: 80 },
				last: { ...inputs, outputTokens },
			},
		},
	});
	const limited = {
		method: "turn/completed",
		params: {
			...ids,
			turn: {
				id: ids.turnId,
				status: "failed",
				error: { message: "You've hit your usage limit." },
			},
		},
	};

	test(`Codex ${mode} leaves usage unknown when a plan limit replays stored tokens before a response`, async (t) => {
		const log = t.mock.method(console, "warn", () => {});
		const result = await replay("codex", [update(20), limited], {}, mode);
		assert.equal(result.kind, "plan_limited");
		const [row] = log.mock.calls;
		assert.ok(row);
		assert.partialDeepStrictEqual(JSON.parse(row.arguments[0]), {
			outcome: "plan_limited",
			...missing,
		});
	});

	test(`Codex ${mode} keeps Doc tool usage when the follow-up hits a plan limit before any text`, async (t) => {
		const log = t.mock.method(console, "warn", () => {});
		const item = {
			type: "mcpToolCall",
			server: "doc",
			tool: "find",
			status: "completed",
		};
		const tool = { method: "item/completed", params: { ...ids, item } };
		const events = [tool, update(7), limited];
		const result = await replay("codex", events, {}, mode);
		assert.equal(result.kind, "plan_limited");
		const [row] = log.mock.calls;
		assert.ok(row);
		assert.partialDeepStrictEqual(JSON.parse(row.arguments[0]), {
			outcome: "plan_limited",
			...counts,
			output_tokens: 7,
		});
	});

	test(`Codex ${mode} counts a single usage update when the model answers`, async (t) => {
		const log = t.mock.method(console, "warn", () => {});
		const message = {
			method: "item/completed",
			params: { ...ids, item: { type: "agentMessage", text: reply } },
		};
		const turn = { id: ids.turnId, status: "completed" };
		const finish = { method: "turn/completed", params: { ...ids, turn } };
		const events = [update(20), message, finish];
		const result = await replay("codex", events, {}, mode);
		assert.equal(result.kind, "answered");
		const [row] = log.mock.calls;
		assert.ok(row);
		assert.partialDeepStrictEqual(JSON.parse(row.arguments[0]), {
			...counts,
			output_tokens: 20,
		});
	});
}

test("Mac CLI logs a single disjoint total per launch without exposing the conversation", async (t) => {
	const log = t.mock.method(console, "warn", () => {});
	const answered = { kind: "answered", answer: privateAnswer };
	const stream = [
		{
			type: "stream_event",
			event: {
				type: "message_start",
				message: { id: "private-id", usage: { ...counts, output_tokens: 1 } },
			},
		},
		{
			type: "stream_event",
			event: { type: "message_delta", usage: { output_tokens: 14 } },
		},
		{ type: "assistant", message: { id: "private-id", usage: counts } },
	];
	const result = {
		type: "result",
		subtype: "success",
		is_error: false,
		result: reply,
	};
	const terminal = {
		...result,
		usage: { ...counts, output_tokens: 22, private: reply },
	};
	const rewrite = {
		subject: "Private",
		body: reply,
		instruction: "Private",
		draft_length: "short",
	};
	assert.deepEqual(
		await replay("claude", [...stream, ...stream, terminal, terminal], rewrite),
		answered,
	);
	assert.deepEqual(
		await replay(
			"claude",
			[
				...stream,
				...stream,
				{ type: "assistant", message: { id: "next", usage: counts } },
				result,
			],
			{
				job: { id: firstClaim },
				lead: {},
			},
		),
		answered,
	);
	const message = {
		type: "item.completed",
		item: { type: "agent_message", text: reply },
	};
	const completed = {
		type: "turn.completed",
		usage: {
			input_tokens: 100,
			cached_input_tokens: 70,
			output_tokens: 14,
			reasoning_output_tokens: 8,
		},
	};
	assert.deepEqual(
		await replay("codex", [message, completed, completed], {
			subject: "Private",
			body: reply,
		}),
		answered,
	);
	assert.deepEqual(
		await replay("codex", [message, { type: "turn.completed" }], rewrite),
		answered,
	);
	const ids = { threadId: "private-thread", turnId: "private-turn" };
	const total = {
		inputTokens: 100,
		cachedInputTokens: 70,
		cacheWriteInputTokens: 0,
		outputTokens: 14,
		reasoningOutputTokens: 8,
	};
	const update = (
		outputTokens: number,
		lastOutput: number,
		turnId = ids.turnId,
	) => ({
		method: "thread/tokenUsage/updated",
		params: {
			...ids,
			turnId,
			tokenUsage: {
				total: { ...total, outputTokens },
				last: { ...total, outputTokens: lastOutput },
			},
		},
	});
	const finish = {
		method: "turn/completed",
		params: { ...ids, turn: { id: ids.turnId, status: "completed" } },
	};
	const events = [
		update(11, 6),
		update(11, 6),
		update(14, 3),
		update(14, 3),
		update(999, 4, "other"),
		{
			method: "item/completed",
			params: { ...ids, item: { type: "agentMessage", text: reply } },
		},
		finish,
		finish,
	];
	assert.deepEqual(await replay("codex", events, {}, "ephemeral"), answered);
	for (const mode of ["resume", "fork"] as const) {
		assert.deepEqual(await replay("codex", events, {}, mode), {
			...answered,
			nativeSessionId: ids.threadId,
		});
	}
	assert.deepEqual(
		await replay(
			"claude",
			[{ ...result, is_error: true, result: "Private failure" }],
			rewrite,
		),
		{ kind: "failed" },
	);
	const idsSeen = new Set();
	const rows = log.mock.calls.map(({ arguments: args }) => {
		assert.equal(args.length, 1);
		const { correlation_id, elapsed_ms, ...data } = JSON.parse(args[0]);
		assert.match(correlation_id, /^[a-f0-9-]{36}$/);
		idsSeen.add(correlation_id);
		assert.ok(Number.isSafeInteger(elapsed_ms) && elapsed_ms >= 0);
		return data;
	});
	const base = {
		event: "doc_usage",
		mode: "cli",
		model: null,
		effort: null,
		first_progress_ms: null,
		outcome: "ok",
	};
	assert.deepEqual(rows, [
		{
			...base,
			provider: "claude",
			job: "rewrite",
			...counts,
			output_tokens: 22,
		},
		{
			...base,
			provider: "claude",
			job: "child",
			...counts,
			input_tokens: 60,
			cache_read_input_tokens: 140,
			output_tokens: 28,
		},
		{
			...base,
			provider: "codex",
			job: "judgment",
			...counts,
			cache_creation_input_tokens: null,
		},
		{ ...base, provider: "codex", job: "rewrite", ...missing },
		{ ...base, provider: "codex", job: "chat", ...counts },
		{ ...base, provider: "codex", job: "chat", ...counts, output_tokens: 9 },
		{ ...base, provider: "codex", job: "chat", ...counts, output_tokens: 9 },
		{
			...base,
			provider: "claude",
			job: "rewrite",
			...missing,
			outcome: "failed",
		},
	]);
	assert.equal(idsSeen.size, rows.length);
});

const fallback = Array.from({ length: 12 }, (_, i) => ({
	question: `Cold fixture ${i}`,
	answer: { text: `Cold only ${i}` },
}));

test("The Mac rejects oversized history and incomplete resume claims before model startup", async () => {
	await using directory = await mkdtempDisposable(
		join(process.cwd(), ".scratch."),
	);
	const model = join(directory.path, "claude.ts");
	await copyFile(claude, model);
	const binary = await signedInFixture("claude", model, directory.path);
	const trace = join(directory.path, "trace.jsonl");
	await writeFile(trace, "");
	await writeFile(
		join(directory.path, "user-settings.json"),
		JSON.stringify({ fixtureTrace: true }),
	);
	const { history, ...base } = z
		.looseObject({ history: z.tuple([z.json()]) })
		.parse(await claimed("Inspect").json());
	const oversized = [...fallback, ...history];
	const fresh = { ...base, mode: "fresh", working_state: null, stale_refs: [] };
	const resume = {
		...fresh,
		mode: "resume",
		native_session_id: sessionId,
		delta_turns: [],
	};
	const invalid = [
		{ ...base, history: oversized },
		{ ...fresh, history: oversized },
		resume,
		{ ...resume, fallback_history: oversized },
		{
			...resume,
			mode: "fork",
			delta_turns: oversized,
			fallback_history: fallback,
		},
	];
	const requests = await runLink(
		[...invalid.map((claim) => Response.json(claim)), status(401)],
		binary,
	);
	assert.deepEqual(
		requests,
		Array.from({ length: invalid.length + 1 }, () => continuityPoll("ready")),
	);
	assert.equal(await readFile(trace, "utf8"), "");
});

for (const backend of ["claude", "codex"] as const) {
	describe(`${backend} continuity`, { concurrency: 4 }, () => {
		const delta = Array.from({ length: 12 }, (_, i) => ({
			question: `Delta fixture ${i}`,
			answer: { text: `Delta only ${i}` },
		}));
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
					stale_refs: scenario.mode === "fresh" ? [] : [`deal:${context.id}`],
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
					assert.equal(cwd, homedir());
					if (backend === "claude") {
						assert.ok(!args.includes("--strict-mcp-config"));
						assert.ok(!args.includes("--tools"));
						assert.ok(!args.includes("--allowedTools"));
						assert.equal(
							args[args.indexOf("--permission-mode") + 1],
							"bypassPermissions",
						);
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
						assert.equal(args[0], "app-server");
						assert.ok(!args.includes("--strict-config"));
						assert.ok(!args.includes("--disable"));
						assert.ok(
							args.some(
								(arg: string, index: number) =>
									arg === "-c" &&
									args[index + 1] === 'sandbox_mode="danger-full-access"',
							),
						);
						assert.ok(
							args.some((arg: string) =>
								arg.includes(`"Doc-Claim-Id"="${firstClaim}"`),
							),
						);
						assert.deepEqual(invocation.params, {
							cwd: homedir(),
							approvalPolicy: "never",
							sandbox: "danger-full-access",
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
							stale_refs: dispatch.stale_refs,
							...(scenario.mode === "fresh" || retried
								? {
										history: "ephemeral" in scenario ? [] : fallback,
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
						if (path.endsWith("/progress"))
							return Response.json({ cancel: false });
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
