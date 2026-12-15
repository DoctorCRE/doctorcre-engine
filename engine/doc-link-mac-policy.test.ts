import assert from "node:assert/strict";
import {
	copyFile,
	mkdir,
	mkdtempDisposable,
	readFile,
	realpath,
	writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { after, before, describe, mock, test } from "node:test";
import { z } from "zod";
import { runDocLink } from "../scripts/doc-link.ts";
import {
	codexReset,
	isCodexCatalogValid,
} from "../scripts/doc-link-backends.ts";
import {
	answered,
	claimed,
	claude,
	codex,
	credential,
	engine,
	firstClaim,
	judgment,
	continuityPoll as poll,
	result,
	runLink,
	signedInFixture,
	status,
	summaryClaim,
} from "./test-doc-link.ts";

before(() => mock.timers.enable({ apis: ["setInterval"] }));
after(() => mock.timers.reset());

for (const [backend, policy] of [
	["claude", "managed-settings.json"],
	["codex", "requirements.toml"],
] as const) {
	test(`Doc keeps ${backend} chat ready and pauses mail when isolation is unavailable`, async (t) => {
		await using directory = await mkdtempDisposable(
			join(process.cwd(), ".scratch."),
		);
		await writeFile(join(directory.path, policy), "{}");
		t.mock.method(console, "error", () => {});
		const requests = await runLink(
			[claimed("Question"), status(204)],
			backend === "codex" ? codex : claude,
			directory.path,
			backend,
		);
		assert.deepEqual(requests, [
			poll("ready", null, false),
			answered(firstClaim),
			poll("ready", null, false),
		]);
	});
}

describe("Doc link limits and catalogs", { concurrency: 4 }, () => {
	test("Codex pauses mail when its isolation catalog is missing or altered while keeping chat ready", async (t) => {
		await using directory = await mkdtempDisposable(
			join(process.cwd(), ".scratch."),
		);
		t.mock.method(console, "error", () => {});
		const catalog = join(directory.path, "catalog.json");
		for (const invalid of [undefined, "{", '{"models":[]}']) {
			if (invalid !== undefined) await writeFile(catalog, invalid);
			const paused = Symbol("polling paused");
			const work: (string | null)[] = [];
			const readiness: (string | null)[] = [];
			const mailReadiness: (string | null)[] = [];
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
							const headers = new Headers(init?.headers);
							work.push(headers.get("Doc-Link-Work"));
							readiness.push(headers.get("Doc-Link-Readiness"));
							mailReadiness.push(
								JSON.parse(headers.get("Doc-Link-Work-Readiness") ?? "null")
									?.mail ?? null,
							);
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
			assert.deepEqual(readiness, ["ready"]);
			assert.deepEqual(mailReadiness, [null]);
			assert.deepEqual(work, ["lead_children, question_files, continuity"]);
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
		test(`${backend} unattended mail cannot dispatch an unsupported native write`, async () => {
			await using directory = await mkdtempDisposable(
				join(process.cwd(), ".scratch."),
			);
			const binary = join(directory.path, "runner.ts");
			await copyFile(backend === "claude" ? claude : codex, binary);
			const requests = await runLink(
				[summaryClaim("Write synthetic marker"), status(204)],
				binary,
				join(directory.path, "managed"),
				backend,
			);
			assert.deepEqual(requests, [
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
			]);
			await assert.rejects(readFile(join(directory.path, "unsupported.log")), {
				code: "ENOENT",
			});
		});

		test(`${backend} interactive chat runs un-sandboxed with full Mac access while mail stays isolated`, async () => {
			await using directory = await mkdtempDisposable(
				join(process.cwd(), ".scratch."),
			);
			const binary = await signedInFixture(
				backend,
				backend === "claude" ? claude : codex,
				directory.path,
			);
			const [, chatCompletion, , mailCompletion] = await runLink(
				[
					claimed("Inspect"),
					status(204),
					summaryClaim("Inspect mail"),
					status(204),
				],
				binary,
				join(directory.path, "managed"),
				backend,
			);
			const chatObserved = JSON.parse(
				z
					.object({
						kind: z.literal("answered"),
						answer: z.object({ text: z.string() }),
					})
					.parse(chatCompletion?.body).answer.text,
			);
			const mailObserved = JSON.parse(
				z
					.object({
						kind: z.literal("judgment"),
						outcome: z.object({
							kind: z.literal("answered"),
							result: z.object({ summary: z.string() }),
						}),
					})
					.parse(mailCompletion?.body).outcome.result.summary,
			);
			assert.equal(chatObserved.cwd, homedir());
			assert.equal(mailObserved.cwd, "/");
			if (backend === "claude") {
				assert.equal(
					chatObserved.args[chatObserved.args.indexOf("--permission-mode") + 1],
					"bypassPermissions",
				);
				assert.ok(!chatObserved.args.includes("--tools"));
				assert.ok(!chatObserved.args.includes("--strict-mcp-config"));
				assert.ok(!chatObserved.args.includes("--allowedTools"));
				assert.equal(chatObserved.disableClaudeMds, undefined);
				assert.equal(
					mailObserved.args[mailObserved.args.indexOf("--permission-mode") + 1],
					"dontAsk",
				);
				assert.equal(
					mailObserved.args[mailObserved.args.indexOf("--tools") + 1],
					"",
				);
				assert.ok(mailObserved.args.includes("--strict-mcp-config"));
				assert.equal(mailObserved.disableClaudeMds, "1");
			} else {
				const normalCodexHome = process.env.CODEX_HOME
					? process.env.CODEX_HOME
					: join(homedir(), ".codex");
				assert.equal(chatObserved.codexHome, normalCodexHome);
				assert.equal(
					chatObserved.args[chatObserved.args.indexOf("--sandbox") + 1],
					"danger-full-access",
				);
				assert.ok(!chatObserved.args.includes("--strict-config"));
				assert.ok(!chatObserved.args.includes("--ignore-user-config"));
				assert.ok(!chatObserved.args.includes("--ignore-rules"));
				assert.ok(!chatObserved.args.includes("--disable"));
				assert.ok(
					chatObserved.args.some((arg: string) =>
						arg.startsWith("mcp_servers.doc="),
					),
				);
				assert.notEqual(mailObserved.codexHome, normalCodexHome);
				assert.equal(
					mailObserved.args[mailObserved.args.indexOf("--sandbox") + 1],
					"read-only",
				);
				assert.ok(mailObserved.args.includes("--strict-config"));
				assert.ok(mailObserved.args.includes("--ignore-user-config"));
				assert.ok(mailObserved.args.includes("--ignore-rules"));
				assert.ok(mailObserved.args.includes("mcp_servers={}"));
			}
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
	const installs = {
		file: "adds open-diagram beside Doc's tools and answers when it fails to connect",
		opinion: "omits diagram output on a read-only second opinion",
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
				if (install === "file" || install === "opinion")
					await writeFile(tool.binary, "", { mode: 0o700 });
				if (install === "directory") await mkdir(tool.binary, { mode: 0o700 });
				const installed = install === "file";
				const turn = claimed("Inspect");
				const [claim, completion, next] = await runLink(
					[
						install === "opinion"
							? Response.json({
									...z.looseObject({}).parse(await turn.json()),
									read_only: true,
								})
							: turn,
						status(204),
					],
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
					assert.ok(!args.includes("--allowedTools"));
					assert.ok(!args.includes("--strict-mcp-config"));
					assert.equal(valueAfter("--permission-mode"), "bypassPermissions");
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

test("Codex interactive chat uses ~/.codex when LaunchAgent sets CODEX_HOME to the isolated home", async (t) => {
	await using directory = await mkdtempDisposable(
		join(process.cwd(), ".scratch."),
	);
	const isolatedHome = join(directory.path, "doc-codex");
	await mkdir(isolatedHome, { mode: 0o700 });
	const canonicalIsolated = await realpath(isolatedHome);
	const previousCodexHome = process.env.CODEX_HOME;
	process.env.CODEX_HOME = isolatedHome;
	t.after(() => {
		if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
		else process.env.CODEX_HOME = previousCodexHome;
	});
	const binary = await signedInFixture("codex", codex, directory.path);
	const replies = [
		claimed("Inspect"),
		status(204),
		summaryClaim("Inspect mail"),
		status(204),
	];
	const results: unknown[] = [];
	await runDocLink(
		{
			engine,
			credential,
			default_backend: "codex",
			backends: [{ backend: "codex", binary }],
			codex_home: isolatedHome,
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
				if (path.endsWith("/result")) {
					const body: unknown = await request.json();
					if (!z.object({ kind: z.literal("started") }).safeParse(body).success)
						results.push(body);
					return status(204);
				}
				return replies.shift() ?? status(401);
			},
		},
	);
	const chatObserved = JSON.parse(
		z
			.object({
				kind: z.literal("answered"),
				answer: z.object({ text: z.string() }),
			})
			.parse(results[0]).answer.text,
	);
	const mailObserved = JSON.parse(
		z
			.object({
				kind: z.literal("judgment"),
				outcome: z.object({
					kind: z.literal("answered"),
					result: z.object({ summary: z.string() }),
				}),
			})
			.parse(results[1]).outcome.result.summary,
	);
	assert.equal(chatObserved.codexHome, join(homedir(), ".codex"));
	assert.equal(mailObserved.codexHome, canonicalIsolated);
});
