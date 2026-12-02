import assert from "node:assert/strict";
import {
	copyFile,
	mkdir,
	mkdtempDisposable,
	readFile,
	symlink,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { after, before, describe, mock, test } from "node:test";
import { z } from "zod";
import { readDocLinkConfig, runDocLink } from "../scripts/doc-link.ts";
import {
	backends,
	codexReset,
	isCodexCatalogValid,
} from "../scripts/doc-link-backends.ts";
import { docCatalogReport, secondOpinionChoice } from "./doc-models.ts";
import {
	answered,
	claimed,
	claude,
	codex,
	credential,
	engine,
	firstClaim,
	judgment,
	poll,
	result,
	runLink,
	secondClaim,
	status,
	summaryClaim,
} from "./test-doc-link.ts";

before(() => mock.timers.enable({ apis: ["setInterval"] }));
after(() => mock.timers.reset());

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
					{ backend: "codex", binary, engine, credential },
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

for (const [variant, chat, mail] of [
	["chat-probe-fails", null, "ready"],
	["mail-probe-fails", "ready", null],
	["malformed-config", null, null],
] as const) {
	test(`Codex reports each work kind when ${variant}`, async (t) => {
		await using directory = await mkdtempDisposable(
			join(process.cwd(), ".scratch."),
		);
		const binary = join(directory.path, variant);
		await symlink(codex, binary);
		const errors = t.mock.method(console, "error", () => {});
		if (variant === "malformed-config") {
			await writeFile(join(directory.path, "config.toml"), "[features\n");
			const previous = process.env.CODEX_HOME;
			process.env.CODEX_HOME = directory.path;
			t.after(() => {
				if (previous === undefined) delete process.env.CODEX_HOME;
				else process.env.CODEX_HOME = previous;
			});
		}
		const requests = await runLink([status(401)], binary, undefined, "codex");
		assert.deepEqual(requests, [poll(chat, mail)]);
		const reason =
			"Codex could not check your settings. Fix or reset them, then rerun setup.";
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
			let polls = 0;
			const results: unknown[] = [];
			await runDocLink(
				{
					engine,
					credential,
					default_backend: "claude",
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
					{ backend: "codex", binary: codex, engine, credential },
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
		"read",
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
					backend === "claude" ? claude : codex,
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
					backend === "claude" ? claude : codex,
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
					backend === "claude" ? claude : codex,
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
