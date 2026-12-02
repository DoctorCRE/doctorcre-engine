import { type ChildProcess, execFile } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, URL } from "node:url";
import { z } from "zod";
import {
	type DocChoice,
	type DocModel,
	docEffort,
	docModel,
} from "../src/doc-models.ts";

export type LinkOutcome = (
	| { kind: "answered"; answer: Record<string, unknown> }
	| { kind: "failed" | "signed_out" }
	| { kind: "startup_failed"; reason?: string }
	| { kind: "plan_limited"; resetsAt: number | undefined }
) & { readinessIssue?: string };

type SignInStatus =
	| "ready"
	| "signed_out"
	| "personal_plan_required"
	| undefined;

export type DiagramTool = { binary: string; out: string };

export type ModelTask = {
	input: string;
	prompt: string;
	allowTools: boolean;
	chat?: {
		url: string;
		claimId: string;
		credential: string;
		diagrams?: DiagramTool;
	};
	beforePrompt?: () => Promise<boolean>;
	remainingTime?: () => number;
	model?: DocChoice["model"];
	effort?: DocChoice["effort"];
	reportModels?: (models: DocModel[]) => void;
	signal?: AbortSignal;
	onProgress?: (text: string) => void;
};

type Backend = {
	signIn: (binary: string, allowTools: boolean) => Promise<SignInStatus>;
	run: (
		binary: string,
		timeout: number,
		task: ModelTask,
	) => Promise<LinkOutcome>;
	personalPlanMessage: string;
	settingsMessage: string;
	policyMessage: string;
	models?: (binary: string) => Promise<DocModel[]>;
};

const docTools = [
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
const diagramTools = ["format_guide", "template", "check", "describe", "draw"];

function diagramServer({ binary, out }: DiagramTool) {
	return { command: binary, args: ["mcp", "--out", out] };
}

export function readJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

const fields = z.record(z.string(), z.unknown());
type CliResult = { ok: boolean; stdout: string; stderr: string };

function childEnvironment() {
	const env = { ...process.env };
	const allowed = new Set(["HOME", "LOGNAME", "PATH", "TMPDIR", "USER"]);
	for (const name of Object.keys(env)) if (!allowed.has(name)) delete env[name];
	return env;
}

function runCli(
	binary: string,
	args: string[],
	timeout: number,
	{
		input,
		env,
		cwd,
		signal,
		onLine,
	}: {
		input?: string | ((child: ChildProcess) => void) | undefined;
		env: NodeJS.ProcessEnv;
		cwd?: string;
		signal?: AbortSignal;
		onLine?: (line: string) => void;
	},
) {
	return new Promise<CliResult>((resolve) => {
		const child = execFile(
			binary,
			args,
			{
				cwd,
				env,
				timeout,
				signal,
				killSignal: "SIGKILL",
				maxBuffer: 2 * 1024 * 1024,
			},
			(error, stdout, stderr) => resolve({ ok: !error, stdout, stderr }),
		);
		child.stdin?.on("error", () => {});
		if (onLine && child.stdout)
			createInterface({ input: child.stdout }).on("line", onLine);
		if (typeof input === "function") input(child);
		else child.stdin?.end(input);
	});
}

export const ownClaudePlanMessage = "Doc needs your own Claude plan.";

const sessionSettings = JSON.stringify({
	disableAllHooks: true,
	disableClaudeAiConnectors: true,
});
const authStatus = z.object({
	loggedIn: z.boolean(),
	authMethod: z.string(),
	subscriptionType: z.unknown().optional(),
});
const personalPlan = z.enum(["pro", "max", "ultra"]);
const rateLimit = z.object({
	status: z.literal("rejected"),
	resetsAt: z.number().optional(),
});

function partialAnswer(json: string) {
	const complete = fields.safeParse(readJson(json)).data?.text;
	if (typeof complete === "string") return complete;
	// Match only the leading answer text field, skipping the kind when it arrives first.
	const prefix =
		/^\s*\{\s*(?:"kind"\s*:\s*"(?:answer|clarification|refusal)"\s*,\s*)?"text"\s*:\s*"/.exec(
			json,
		);
	if (!prefix) return;
	const escaped = /^(?:[^"\\]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*/.exec(
		json.slice(prefix[0].length),
	)?.[0];
	if (escaped) {
		const decoded = readJson(`"${escaped}"`);
		if (typeof decoded === "string") return decoded;
	}
}

const claudeStream = z.object({
	type: z.literal("stream_event"),
	parent_tool_use_id: z.null().optional(),
	event: z.discriminatedUnion("type", [
		z.object({ type: z.literal("message_start") }),
		z.object({
			type: z.literal("content_block_delta"),
			delta: z.object({ type: z.literal("text_delta"), text: z.string() }),
		}),
	]),
});

function claudeProgress(report: (text: string) => void) {
	let raw = "";
	return (line: string) => {
		const event = claudeStream.safeParse(readJson(line)).data?.event;
		if (!event) return;
		if (event.type === "message_start") raw = "";
		else {
			raw = (raw + event.delta.text).slice(0, 100_000);
			const text = partialAnswer(raw);
			if (text !== undefined) report(text);
		}
	};
}

async function runClaude(
	binary: string,
	timeout: number,
	allowTools: boolean,
	task?: ModelTask,
) {
	const args = ["--no-session-persistence"];
	if (!allowTools)
		args.push(
			"--setting-sources",
			"",
			"--settings",
			sessionSettings,
			"--no-chrome",
			"--disable-slash-commands",
			"--strict-mcp-config",
			"--permission-mode",
			"dontAsk",
		);
	if (task) {
		args.push(
			"-p",
			"--output-format",
			"stream-json",
			"--verbose",
			...(task.chat ? ["--input-format", "stream-json"] : []),
			...(allowTools ? [] : ["--tools", ""]),
			"--mcp-config",
			JSON.stringify({
				mcpServers: task.chat
					? {
							doc: {
								type: "http",
								url: task.chat.url,
								headers: {
									Authorization: `Bearer \${DOC_LINK_CREDENTIAL}`,
									"Doc-Claim-Id": task.chat.claimId,
								},
							},
							...(task.chat.diagrams && {
								"open-diagram": {
									type: "stdio",
									...diagramServer(task.chat.diagrams),
									// Claude hands stdio servers its own environment; this one needs no engine credential.
									env: { DOC_LINK_CREDENTIAL: "" },
								},
							}),
						}
					: {},
			}),
			...(task.chat
				? [
						"--allowedTools",
						[
							...docTools.map((name) => `mcp__doc__${name}`),
							...(task.chat.diagrams
								? diagramTools.map((name) => `mcp__open-diagram__${name}`)
								: []),
						].join(","),
					]
				: []),
			"--system-prompt",
			task.prompt,
		);
		if (task.model) args.push("--model", task.model);
		if (task.effort) args.push("--effort", task.effort);
		if (task.onProgress) args.push("--include-partial-messages");
	} else {
		args.push("auth", "status");
	}
	let released = !task?.chat;
	const result = await runCli(binary, args, timeout, {
		...(task?.signal && { signal: task.signal }),
		...(task?.onProgress && { onLine: claudeProgress(task.onProgress) }),
		...(allowTools || task?.chat ? { cwd: homedir() } : {}),
		input: task?.chat
			? (child) =>
					gateClaudeChat(child, task, () => {
						released = true;
					})
			: task?.input,
		env: {
			...childEnvironment(),
			...(allowTools ? {} : { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1" }),
			...(task?.chat ? { DOC_LINK_CREDENTIAL: task.chat.credential } : {}),
		},
	});
	return { ...result, released };
}

export async function signInStatus(
	claude: string,
	allowTools = true,
): Promise<SignInStatus> {
	const { ok, stdout } = await runClaude(claude, 5_000, allowTools);
	const auth = authStatus.safeParse(readJson(stdout));
	if (!auth.success) return undefined;
	if (!auth.data.loggedIn || auth.data.authMethod !== "claude.ai")
		return "signed_out";
	if (!ok) return undefined;
	return personalPlan.safeParse(auth.data.subscriptionType).success
		? "ready"
		: "personal_plan_required";
}

const docMcpIssue =
	"Doc could not connect to its tools. Check the engine connection, then rerun setup.";
const mcpConnection = z.object({ name: z.string(), status: z.string() });
const mcpConnections = z.array(mcpConnection);
const claudeModels = z.array(
	z.object({
		value: z.string(),
		displayName: z.string(),
		supportedEffortLevels: z.array(z.string()).optional(),
	}),
);
const controlReply = z.object({
	type: z.literal("control_response"),
	response: z.object({
		request_id: z.string(),
		subtype: z.string(),
		response: z
			.object({
				mcpServers: mcpConnections.optional(),
				models: z.unknown().optional(),
			})
			.optional(),
	}),
});

function gateClaudeChat(
	child: ChildProcess,
	task: ModelTask,
	release: () => void,
) {
	if (!child.stdout || !child.stdin) return;
	const { stdin } = child;
	const lines = createInterface({ input: child.stdout });
	const command = (id: string, subtype: string) => {
		if (!stdin.destroyed && !stdin.writableEnded)
			stdin.write(
				`${JSON.stringify({ type: "control_request", request_id: id, request: { subtype } })}\n`,
			);
	};
	const fail = () => child.kill("SIGKILL");
	const onLine = (line: string) => {
		const response = controlReply.safeParse(readJson(line)).data?.response;
		if (response?.request_id === "doc-init") {
			if (response.subtype === "success") {
				const models = claudeModels.safeParse(response.response?.models).data;
				if (models)
					task.reportModels?.(
						models.flatMap((model) =>
							pickerModel(
								model.value,
								model.displayName,
								model.supportedEffortLevels ?? [],
							),
						),
					);
				command("doc-mcp", "mcp_status");
			} else fail();
		}
		if (response?.request_id !== "doc-mcp") return;
		const status = response.response?.mcpServers?.find(
			({ name }) => name === "doc",
		)?.status;
		if (status === "pending") {
			setTimeout(() => command("doc-mcp", "mcp_status"), 100).unref();
			return;
		}
		lines.off("line", onLine);
		if (response.subtype !== "success" || status !== "connected") {
			fail();
			return;
		}
		void (async () => {
			if (task.beforePrompt && !(await task.beforePrompt())) {
				fail();
				return;
			}
			if (stdin.destroyed || stdin.writableEnded) return;
			release();
			stdin.end(
				`${JSON.stringify({
					type: "user",
					message: { role: "user", content: task.input },
					parent_tool_use_id: null,
				})}\n`,
			);
		})().catch(fail);
	};
	lines.on("line", onLine);
	command("doc-init", "initialize");
}

function claudeOutcome(
	{ ok, stdout, released }: CliResult & { released: boolean },
	needsDoc: boolean,
): LinkOutcome {
	if (!released) return { kind: "startup_failed", reason: docMcpIssue };
	let blocker: LinkOutcome | undefined;
	let completed: Record<string, unknown> | undefined;
	let initialized = false;
	let readinessIssue: string | undefined;
	for (const line of stdout.split("\n")) {
		const event = fields.safeParse(readJson(line)).data;
		if (!event) continue;
		if (event.type === "system" && event.subtype === "init") {
			initialized = true;
			if (
				needsDoc &&
				!mcpConnections
					.safeParse(event.mcp_servers)
					.data?.some(
						({ name, status }) => name === "doc" && status === "connected",
					)
			)
				readinessIssue = docMcpIssue;
		}
		if (event.type === "rate_limit_event") {
			const limit = rateLimit.safeParse(event.rate_limit_info).data;
			if (limit) blocker = { kind: "plan_limited", resetsAt: limit.resetsAt };
		}
		if (event.type === "assistant" && event.error === "authentication_failed")
			blocker = { kind: "signed_out" };
		if (event.type === "result") completed = event;
	}
	if (
		ok &&
		completed?.subtype === "success" &&
		completed.is_error === false &&
		typeof completed.result === "string"
	) {
		const answer = fields.safeParse(readJson(completed.result)).data;
		if (answer)
			return {
				kind: "answered",
				answer,
				...(readinessIssue && { readinessIssue }),
			};
	}
	if (blocker) return blocker;
	if (completed?.api_error_status === 401) return { kind: "signed_out" };
	if (
		completed?.is_error === true &&
		typeof completed.result === "string" &&
		/^(?:Not logged in\b|Invalid API key\b).*\/login/i.test(completed.result)
	)
		return { kind: "signed_out" };
	if (!needsDoc && !initialized && !ok) return { kind: "startup_failed" };
	return { kind: "failed", ...(readinessIssue && { readinessIssue }) };
}

export function codexHome() {
	return process.env.CODEX_HOME
		? resolve(process.env.CODEX_HOME)
		: join(homedir(), ".codex");
}

// Review the tool surface against the new release before adding a version.
export const codexVersion = "0.172.0";
const codexAuthConfig = [
	"-c",
	'model_provider="openai"',
	"-c",
	'cli_auth_credentials_store="auto"',
];
const codexIsolationConfig = [
	"-c",
	'approval_policy="never"',
	"-c",
	"project_doc_max_bytes=0",
	"-c",
	"skills.include_instructions=false",
	"-c",
	"skills.bundled.enabled=false",
	"-c",
	"analytics.enabled=false",
	"-c",
	'web_search="disabled"',
	"-c",
	"tools.experimental_request_user_input.enabled=false",
	"--disable",
	"goals",
	"--disable",
	"image_generation",
	"--disable",
	"shell_tool",
	"--disable",
	"apps",
	"--disable",
	"plugins",
	"--disable",
	"hooks",
	"--disable",
	"plugin_hooks",
	"--disable",
	"multi_agent",
	"--disable",
	"multi_agent_v2",
	"--disable",
	"code_mode",
	"--disable",
	"code_mode_only",
	"--disable",
	"view_image",
	"--disable",
	"tool_suggest",
	"--disable",
	"tool_search",
	"--disable",
	"sqlite",
];
const codexCatalog = fileURLToPath(
	new URL("./doc-link-codex-model.json", import.meta.url),
);

const isolatedCodexModel = z.object({
	slug: z.string().min(1),
	shell_type: z.literal("disabled"),
	apply_patch_tool_type: z.null(),
	experimental_supported_tools: z.array(z.never()).length(0),
});
const isolatedCodexCatalog = z.object({
	models: z.array(isolatedCodexModel).min(1),
});

export async function isCodexCatalogValid(path = codexCatalog) {
	try {
		if (!(await lstat(path)).isFile()) return false;
		const parsed = readJson(await readFile(path, "utf8"));
		return isolatedCodexCatalog.safeParse(parsed).success;
	} catch {
		return false;
	}
}

function codexEnvironment(home = codexHome()) {
	return { ...childEnvironment(), CODEX_HOME: home, TZ: "UTC" };
}

const codexAccount = z.object({
	id: z.literal(2),
	result: z.object({
		requiresOpenaiAuth: z.literal(true),
		account: z
			.object({
				type: z.literal("chatgpt"),
				planType: z.string(),
			})
			.nullable(),
	}),
});
const personalChatGptPlan = z.enum([
	"free",
	"go",
	"plus",
	"pro",
	"prolite",
	"promax",
]);

function pickerModel(id: string, label: string, values: string[]): DocModel[] {
	const efforts = docEffort.options.filter((effort) => values.includes(effort));
	const model = docModel.safeParse({ id, label, efforts }).data;
	return model ? [model] : [];
}

function codexRequest<T>(
	binary: string,
	env: NodeJS.ProcessEnv,
	request: { method: string; params: object },
	schema: z.ZodType<T>,
	config: readonly string[] = [],
): Promise<T | undefined> {
	return new Promise((resolve) => {
		const child = execFile(
			binary,
			[
				"app-server",
				...codexAuthConfig,
				...codexIsolationConfig,
				...config,
				"--listen",
				"stdio://",
			],
			{
				cwd: "/",
				env,
				timeout: 5_000,
				killSignal: "SIGKILL",
				maxBuffer: 2 * 1024 * 1024,
			},
			() => resolve(undefined),
		);
		if (!child.stdout) return;
		const lines = createInterface({ input: child.stdout });
		lines.on("line", (line) => {
			const response = schema.safeParse(readJson(line)).data;
			if (!response) return;
			resolve(response);
			lines.close();
			child.kill("SIGKILL");
		});
		child.stdin
			?.on("error", () => {})
			.write(
				[
					JSON.stringify({
						id: 1,
						method: "initialize",
						params: {
							clientInfo: { name: "doctorcre_doc", version: "1" },
						},
					}),
					JSON.stringify({ method: "initialized" }),
					JSON.stringify({
						id: 2,
						...request,
					}),
					"",
				].join("\n"),
			);
	});
}

const codexModels = z.object({
	id: z.literal(2),
	result: z.object({
		data: z.array(
			z.object({
				model: z.string(),
				displayName: z.string(),
				supportedReasoningEfforts: z.array(
					z.object({ reasoningEffort: z.string() }),
				),
			}),
		),
	}),
});

async function listCodexModels(binary: string) {
	const response = await codexRequest(
		binary,
		codexEnvironment(),
		{
			method: "model/list",
			params: { limit: 32, includeHidden: false },
		},
		codexModels,
		["-c", `model_catalog_json=${JSON.stringify(codexCatalog)}`],
	);
	return (
		response?.result.data.flatMap((model) =>
			pickerModel(
				model.model,
				model.displayName,
				model.supportedReasoningEfforts.map(
					({ reasoningEffort }) => reasoningEffort,
				),
			),
		) ?? []
	);
}

function parseSemver(text: string): [number, number, number] | undefined {
	const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(text);
	if (!match) return undefined;
	return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function isSupportedCodexVersion(stdout: string) {
	const match =
		/^codex-cli (\d+\.\d+\.\d+)(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(
			stdout.trim(),
		);
	if (!match?.[1]) return false;
	const actual = parseSemver(match[1]);
	const minimum = parseSemver(codexVersion);
	if (!actual || !minimum) return false;
	for (let i = 0; i < 3; i++) {
		const a = actual[i] ?? 0;
		const m = minimum[i] ?? 0;
		if (a !== m) return a > m;
	}
	return true;
}

export async function checkCodexSignIn(
	binary: string,
	home?: string,
): Promise<SignInStatus | "wrong_version"> {
	const env = codexEnvironment(home);
	const version = await runCli(binary, ["--version"], 5_000, { env, cwd: "/" });
	if (!version.ok || !isSupportedCodexVersion(version.stdout))
		return "wrong_version";
	const status = await runCli(
		binary,
		["login", "status", ...codexAuthConfig, ...codexIsolationConfig],
		5_000,
		{ env, cwd: "/" },
	);
	const lines = status.stderr.split("\n").map((line) => line.trim());
	if (lines.includes("Not logged in")) return "signed_out";
	if (!status.ok) return undefined;
	if (!lines.includes("Logged in using ChatGPT"))
		return "personal_plan_required";
	const response = await codexRequest(
		binary,
		env,
		{
			method: "account/read",
			params: { refreshToken: false },
		},
		codexAccount,
	);
	if (!response) return undefined;
	const { account } = response.result;
	if (!account) return "signed_out";
	return personalChatGptPlan.safeParse(account.planType).success
		? "ready"
		: "personal_plan_required";
}

const codexMessage = z.object({
	type: z.literal("agent_message"),
	text: z.string(),
});
export function codexReset(message: string, nowMs = Date.now()) {
	const time =
		/try again at (?:(\w{3} \d{1,2})(?:st|nd|rd|th), (\d{4}) )?(\d{1,2}:\d{2} [AP]M)\.$/i.exec(
			message,
		);
	if (!time) return undefined;
	const day = time[1]
		? `${time[1]}, ${time[2]}`
		: new Date(nowMs).toISOString().slice(0, 10);
	let milliseconds = Date.parse(`${day} ${time[3]} UTC`);
	if (!Number.isFinite(milliseconds)) return undefined;
	if (!time[1] && milliseconds <= nowMs) milliseconds += 86_400_000;
	return milliseconds / 1_000;
}

function codexOutcome({ ok, stdout, stderr }: CliResult): LinkOutcome {
	let started = false;
	let completed = false;
	let finalMessage: string | undefined;
	for (const line of stdout.split("\n")) {
		const event = fields.safeParse(readJson(line)).data;
		if (!event) continue;
		if (event.type === "thread.started") started = true;
		if (event.type === "item.completed") {
			const message = codexMessage.safeParse(event.item).data;
			if (message) finalMessage = message.text;
		}
		if (event.type === "turn.completed") completed = true;
		if (event.type === "turn.failed") {
			const message = fields.safeParse(event.error).data?.message;
			if (typeof message === "string") {
				if (/^You[’']ve hit your usage limit\b/.test(message))
					return { kind: "plan_limited", resetsAt: codexReset(message) };
				if (
					/^Your access token could not be refreshed\b|^unexpected status 401\b/i.test(
						message,
					)
				)
					return { kind: "signed_out" };
			}
			break;
		}
	}
	const answer =
		completed && ok && finalMessage !== undefined
			? fields.safeParse(readJson(finalMessage)).data
			: undefined;
	if (answer) return { kind: "answered", answer };
	if (/required MCP servers failed to initialize/i.test(stderr))
		return { kind: "startup_failed", reason: docMcpIssue };
	return { kind: !ok && !started ? "startup_failed" : "failed" };
}

function codexProgress(report: (text: string) => void) {
	return (line: string) => {
		const event = fields.safeParse(readJson(line)).data;
		if (event?.type !== "item.completed" && event?.type !== "item.updated")
			return;
		const message = codexMessage.safeParse(event.item).data;
		const text = message && partialAnswer(message.text);
		if (text !== undefined) report(text);
	};
}

async function runCodex(binary: string, timeout: number, task: ModelTask) {
	const env = codexEnvironment();
	const args = [
		"exec",
		"--json",
		"--ephemeral",
		"--skip-git-repo-check",
		...codexAuthConfig,
		"-c",
		'forced_login_method="chatgpt"',
		"-c",
		`developer_instructions=${JSON.stringify(task.prompt)}`,
	];
	if (task.model) args.push("--model", task.model);
	if (task.effort)
		args.push("-c", `model_reasoning_effort=${JSON.stringify(task.effort)}`);
	if (!task.allowTools)
		args.push(
			"--ignore-user-config",
			"--ignore-rules",
			"--strict-config",
			"--sandbox",
			"read-only",
			...codexIsolationConfig,
			"-c",
			`model_catalog_json=${JSON.stringify(codexCatalog)}`,
		);
	if (task.chat) {
		const { url, claimId, credential, diagrams } = task.chat;
		args.push(
			"-c",
			`mcp_servers.doc={url=${JSON.stringify(url)}, required=true, bearer_token_env_var="DOC_LINK_CREDENTIAL", http_headers={"Doc-Claim-Id"=${JSON.stringify(claimId)}}, enabled_tools=${JSON.stringify(docTools)}}`,
		);
		if (diagrams) {
			const { command, args: serverArgs } = diagramServer(diagrams);
			args.push(
				"-c",
				`mcp_servers.open-diagram={command=${JSON.stringify(command)}, args=${JSON.stringify(serverArgs)}, required=false, enabled_tools=${JSON.stringify(diagramTools)}}`,
			);
		}
		Object.assign(env, { DOC_LINK_CREDENTIAL: credential });
	} else if (!task.allowTools) {
		args.push("-c", "mcp_servers={}");
	}
	const ready = !task.beforePrompt || (await task.beforePrompt());
	const remaining = task.remainingTime?.() ?? timeout;
	if (remaining <= 0) return { kind: "failed" } as const;
	if (!ready) return { kind: "startup_failed", reason: docMcpIssue } as const;
	const outcome = codexOutcome(
		await runCli(binary, [...args, "-"], remaining, {
			cwd: task.allowTools || task.chat ? homedir() : "/",
			env,
			input: task.input,
			...(task.signal && { signal: task.signal }),
			...(task.onProgress && { onLine: codexProgress(task.onProgress) }),
		}),
	);
	if (task.beforePrompt && outcome.kind === "startup_failed")
		return {
			kind: "failed",
			readinessIssue: outcome.reason ?? docMcpIssue,
		} as const;
	return outcome;
}

export const backends = {
	claude: {
		signIn: signInStatus,
		run: async (binary, timeout, task) =>
			claudeOutcome(
				await runClaude(binary, timeout, task.allowTools, task),
				Boolean(task.chat),
			),
		personalPlanMessage: ownClaudePlanMessage,
		settingsMessage: "Check your Claude Code settings, then rerun setup.",
		policyMessage: "Doc link needs a Mac without managed Claude Code settings.",
	},
	codex: {
		signIn: async (binary) => {
			const status = await checkCodexSignIn(binary);
			return status === "wrong_version" ? undefined : status;
		},
		run: runCodex,
		models: listCodexModels,
		personalPlanMessage: "Doc needs your own ChatGPT plan.",
		settingsMessage:
			"Codex could not check your settings. Fix or reset them, then rerun setup.",
		policyMessage:
			"Mail judgment needs a Mac without managed Codex settings or Codex home instructions.",
	},
} satisfies Record<string, Backend>;
