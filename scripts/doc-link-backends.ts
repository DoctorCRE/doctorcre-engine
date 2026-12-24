import {
	type ChildProcess,
	type ExecFileException,
	execFile,
} from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, readFile, realpath, stat } from "node:fs/promises";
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
} from "../engine/doc-models.ts";
import { docLinkManagedCodexReason } from "../shared/doc.ts";

export type LinkOutcome = (
	| {
			kind: "answered";
			answer: Record<string, unknown>;
			nativeSessionId?: string;
	  }
	| { kind: "invalid_output"; nativeSessionId?: string }
	| { kind: "failed" | "signed_out" }
	| { kind: "startup_failed"; reason?: string; parentUnusable?: true }
	| { kind: "plan_limited"; resetsAt: number | undefined }
) & { readinessIssue?: string; processFailure?: ProcessFailure };

type ProcessFailure =
	| { cause: "timeout"; timeout_ms: number }
	| { cause: "exit"; exit_code: number }
	| { cause: "signal"; signal: NodeJS.Signals }
	| { cause: "process_error"; code?: string };

export type CheckFailure = {
	reason: string;
	diagnostic?:
		| ProcessFailure
		| { cause: "rpc_error"; rpc_code: number }
		| { cause: "invalid_rpc_reply" };
};

type SignInStatus =
	| "ready"
	| "signed_out"
	| "personal_plan_required"
	| CheckFailure
	| undefined;

export type DiagramTool = { binary: string; out: string };

export const nativeSessionId = z
	.string()
	.min(1)
	.max(256)
	.regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);

type NativeSession =
	| { mode: "fresh" | "ephemeral" }
	| { mode: "resume" | "fork"; id: string };

type ModelImage = {
	path: string;
	contentType: "image/jpeg" | "image/png" | "image/webp";
};

export type ModelTask = {
	input: string;
	prompt: string;
	allowTools: boolean;
	homeNote?: true;
	codexCatalog?: string;
	images?: readonly ModelImage[];
	chat?: {
		url: string;
		claimId: string;
		credential: string;
		diagrams?: DiagramTool;
		localFiling?: boolean;
	};
	nativeSession?: NativeSession;
	codexHome?: string;
	beforePrompt?: () => Promise<boolean>;
	remainingTime?: () => number;
	model?: DocChoice["model"];
	effort?: DocChoice["effort"];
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
	models: (
		binary: string,
		home?: string,
		allowTools?: boolean,
	) => Promise<DocModel[]>;
};

const docTools = [
	"find",
	"find_vendors",
	"read_metric",
	"read",
	"attention_summary",
	"mail_priorities",
	"search_mail",
	"read_document_text",
	"find_documents",
	"read_attachment",
	"read_mail",
	"read_playbook",
	"read_guidance",
	"search_territory_radar",
	"search_lead_reservoir",
	"list_deals",
	"list_critical_dates",
	"list_calendar_meetings",
	"list_leases_ending",
	"list_lease_decisions",
	"list_weekly_opportunities",
	"read_opportunity",
	"list_unpaid_invoices",
	"read_debrief",
	"search_knowledge",
	"read_knowledge_items",
	"draft_from_template",
	"draft_from_file_template",
	"stage_skill_result",
	"propose_save",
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
// Sign-in and settings checks start a CLI; on a busy Mac 5 seconds marked ready plans unavailable.
const planCheckTimeout = 15_000;

function count(value: unknown) {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
		? value
		: null;
}

function claudeCounts(value?: unknown) {
	const usage = fields.safeParse(value).data;
	return {
		input_tokens: count(usage?.input_tokens),
		cache_read_input_tokens: count(usage?.cache_read_input_tokens),
		cache_creation_input_tokens: count(usage?.cache_creation_input_tokens),
		output_tokens: count(usage?.output_tokens),
	};
}

type Counts = ReturnType<typeof claudeCounts>;
type CliTurn = { model: ModelTask["model"]; usage: Counts };

function combine(left: Counts, right: Counts, sign: 1 | -1) {
	function calculate(key: keyof Counts) {
		const a = left[key];
		const b = right[key];
		return a === null || b === null ? null : count(a + sign * b);
	}
	return {
		input_tokens: calculate("input_tokens"),
		cache_read_input_tokens: calculate("cache_read_input_tokens"),
		cache_creation_input_tokens: calculate("cache_creation_input_tokens"),
		output_tokens: calculate("output_tokens"),
	};
}

function codexCounts(value: unknown): Counts {
	const usage = fields.safeParse(value).data;
	const input = count(usage?.input_tokens ?? usage?.inputTokens);
	const cached = count(usage?.cached_input_tokens ?? usage?.cachedInputTokens);
	const written = count(
		usage?.cache_write_input_tokens ?? usage?.cacheWriteInputTokens,
	);
	return {
		input_tokens:
			input === null || cached === null
				? null
				: count(input - cached - (written ?? 0)),
		cache_read_input_tokens: cached,
		cache_creation_input_tokens: written,
		output_tokens: count(usage?.output_tokens ?? usage?.outputTokens),
	};
}

function cliJob(task: ModelTask) {
	if (task.chat) return "chat";
	const input = fields.safeParse(readJson(task.input)).data;
	if (input?.event) return "background";
	if (input?.job) return "child";
	if (input?.instruction !== undefined) return "rewrite";
	return "judgment";
}

function observedRun(
	provider: "claude" | "codex",
	run: (
		binary: string,
		timeout: number,
		task: ModelTask,
		turn: CliTurn,
	) => Promise<LinkOutcome>,
): Backend["run"] {
	return async (binary, timeout, task) => {
		const started = performance.now();
		const turn: CliTurn = { model: task.model, usage: claudeCounts() };
		let firstProgress: number | null = null;
		const report = task.onProgress;
		const progress = (text: string) => {
			firstProgress ??= Math.round(performance.now() - started);
			report?.(text);
		};
		let result: LinkOutcome | undefined;
		try {
			result = await run(
				binary,
				timeout,
				report ? { ...task, onProgress: progress } : task,
				turn,
			);
			return result;
		} finally {
			const outcome = task.signal?.aborted
				? "aborted"
				: result?.processFailure?.cause === "timeout"
					? "timeout"
					: result?.kind === "answered"
						? "ok"
						: (result?.kind ?? "failed");
			console.warn(
				JSON.stringify({
					event: "doc_usage",
					mode: "cli",
					correlation_id: randomUUID(),
					job: cliJob(task),
					provider,
					model:
						turn.model &&
						/^(?:gpt-|claude-|o[1-9])[a-z0-9.-]{1,80}$/.test(turn.model)
							? turn.model
							: null,
					effort: task.effort ?? null,
					outcome,
					elapsed_ms: Math.round(performance.now() - started),
					first_progress_ms: firstProgress,
					...turn.usage,
				}),
			);
		}
	};
}

function readAnswer(text: string) {
	const trimmed = text.trim();
	const fence =
		/^(`{3,}|~{3,})(?:json)?[ \t]*\r?\n([\s\S]*)\r?\n[ \t]*\1$/i.exec(trimmed);
	return fields.safeParse(readJson(fence?.[2] ?? trimmed)).data;
}

type CliResult = { stdout: string; stderr: string } & (
	| { ok: true }
	| { ok: false; failure: ProcessFailure }
);

function processFailure(
	error: ExecFileException,
	timeout: number,
): ProcessFailure {
	if (typeof error.code === "number")
		return { cause: "exit", exit_code: error.code };
	if (typeof error.code === "string")
		return { cause: "process_error", code: error.code };
	if (error.signal === "SIGKILL" && error.killed)
		return { cause: "timeout", timeout_ms: timeout };
	if (error.signal) return { cause: "signal", signal: error.signal };
	return { cause: "process_error" };
}

function cliCheckFailure(
	check: string,
	diagnostic: ProcessFailure,
): CheckFailure {
	let reason: string;
	switch (diagnostic.cause) {
		case "timeout":
			reason = `${check} timed out after ${diagnostic.timeout_ms / 1_000} seconds.`;
			break;
		case "exit":
			reason = `${check} ended with an error.`;
			break;
		case "signal":
			reason = `${check} stopped unexpectedly.`;
			break;
		case "process_error":
			reason =
				diagnostic.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
					? `${check} produced too much output.`
					: `${check} could not start the CLI.`;
			break;
	}
	return { reason, diagnostic };
}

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
			(error, stdout, stderr) =>
				resolve(
					error
						? {
								ok: false,
								failure: processFailure(error, timeout),
								stdout,
								stderr,
							}
						: { ok: true, stdout, stderr },
				),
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

function modelProgress(
	task: ModelTask,
	chat: (report: (text: string) => void) => (line: string) => void,
) {
	const report = task.onProgress;
	if (!report) return {};
	if (cliJob(task) !== "background") return { onLine: chat(report) };
	return {
		onLine(line: string) {
			const event = fields.safeParse(readJson(line)).data;
			if (
				event?.type === "stream_event" ||
				event?.type === "item.updated" ||
				event?.type === "item.completed" ||
				event?.type === "item.started"
			)
				report("");
		},
	};
}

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

async function claudeImageMessage(text: string, images: readonly ModelImage[]) {
	const content = [
		...(await Promise.all(
			images.map(async ({ path, contentType }) => ({
				type: "image",
				source: {
					type: "base64",
					media_type: contentType,
					data: (await readFile(path)).toString("base64"),
				},
			})),
		)),
		{ type: "text", text },
	];
	return `${JSON.stringify({
		type: "user",
		message: { role: "user", content },
		parent_tool_use_id: null,
	})}\n`;
}

async function runClaude(
	binary: string,
	timeout: number,
	allowTools: boolean,
	task?: ModelTask,
) {
	const session =
		task?.nativeSession?.mode === "ephemeral" ? undefined : task?.nativeSession;
	const freshId = session?.mode === "fresh" ? randomUUID() : undefined;
	const images = task && !task.chat ? (task.images ?? []) : [];
	const args = session ? [] : ["--no-session-persistence"];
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
			...(allowTools ? ["--permission-mode", "bypassPermissions"] : []),
			"-p",
			...(freshId ? ["--session-id", freshId] : []),
			...(session && "id" in session
				? [
						"--resume",
						session.id,
						...(session.mode === "fork" ? ["--fork-session"] : []),
					]
				: []),
			"--output-format",
			"stream-json",
			"--verbose",
			...(task.chat || images.length ? ["--input-format", "stream-json"] : []),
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
			...(!allowTools && task.chat
				? [
						"--allowedTools",
						[
							...docTools.map((name) => `mcp__doc__${name}`),
							...(task.chat.localFiling
								? ["mcp__doc__propose_local_file"]
								: []),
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
	let gateRejected = false;
	const result = await runCli(binary, args, timeout, {
		...(task?.signal && { signal: task.signal }),
		...(task && modelProgress(task, claudeProgress)),
		cwd: allowTools || task?.chat ? homedir() : "/",
		input: task?.chat
			? (child) =>
					gateClaudeChat(
						child,
						task,
						() => {
							released = true;
						},
						() => {
							gateRejected = true;
							child.kill("SIGKILL");
						},
					)
			: images.length && task
				? await claudeImageMessage(task.input, images)
				: task?.input,
		env: {
			...childEnvironment(),
			...(allowTools ? {} : { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1" }),
			...(task?.chat ? { DOC_LINK_CREDENTIAL: task.chat.credential } : {}),
		},
	});
	return { ...result, released, gateRejected, freshId };
}

export async function signInStatus(
	claude: string,
	allowTools = true,
): Promise<SignInStatus> {
	const result = await runClaude(claude, planCheckTimeout, allowTools);
	const auth = authStatus.safeParse(readJson(result.stdout)).data;
	if (auth && (!auth.loggedIn || auth.authMethod !== "claude.ai"))
		return "signed_out";
	if (!result.ok)
		return cliCheckFailure("The Claude Code sign-in check", result.failure);
	if (!auth)
		return { reason: "Claude Code did not report its sign-in status." };
	return personalPlan.safeParse(auth.subscriptionType).success
		? "ready"
		: "personal_plan_required";
}

const docMcpIssue =
	"Doc could not connect to its tools. Check the engine connection, then rerun setup.";
const claudeUnavailableIssue =
	"Claude is overloaded or unavailable right now. Doc will check again shortly.";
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

const claudeInitialize = `${JSON.stringify({
	type: "control_request",
	request_id: "doc-init",
	request: { subtype: "initialize" },
})}\n`;

function initializedModels(line: string): DocModel[] | undefined {
	const response = controlReply.safeParse(readJson(line)).data?.response;
	if (response?.request_id !== "doc-init") return;
	const models =
		response.subtype === "success"
			? claudeModels.safeParse(response.response?.models).data
			: undefined;
	return (
		models?.flatMap((model) =>
			pickerModel(
				model.value,
				model.displayName,
				model.supportedEffortLevels ?? [],
			),
		) ?? []
	);
}

// The initialize handshake lists models without starting a model turn.
async function listClaudeModels(binary: string) {
	let models: DocModel[] = [];
	await runCli(
		binary,
		[
			"-p",
			"--no-session-persistence",
			"--settings",
			sessionSettings,
			"--strict-mcp-config",
			"--mcp-config",
			JSON.stringify({ mcpServers: {} }),
			"--tools",
			"",
			"--disable-slash-commands",
			"--input-format",
			"stream-json",
			"--output-format",
			"stream-json",
			"--verbose",
		],
		15_000,
		{
			cwd: homedir(),
			env: childEnvironment(),
			input: (child) => {
				if (!child.stdout) return;
				createInterface({ input: child.stdout }).on("line", (line) => {
					const listed = initializedModels(line);
					if (!listed) return;
					models = listed;
					child.stdin?.end();
				});
				child.stdin?.write(claudeInitialize);
			},
		},
	);
	return models;
}

function gateClaudeChat(
	child: ChildProcess,
	task: ModelTask,
	release: () => void,
	fail: () => void,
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
	const onLine = (line: string) => {
		const response = controlReply.safeParse(readJson(line)).data?.response;
		if (response?.request_id === "doc-init") {
			if (response.subtype === "success") command("doc-mcp", "mcp_status");
			else fail();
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
	result: Awaited<ReturnType<typeof runClaude>>,
	{ chat, homeNote, nativeSession: session }: ModelTask,
	turn: CliTurn,
): LinkOutcome {
	const { ok, stdout, stderr, released, gateRejected, freshId } = result;
	if (!released)
		return {
			kind: "startup_failed",
			reason: docMcpIssue,
			...(!ok && !gateRejected && { processFailure: result.failure }),
			...(session?.mode === "fork" &&
				stderr.includes(
					`No conversation found with session ID: ${session.id}`,
				) && {
					parentUnusable: true,
				}),
		};
	let blocker: LinkOutcome | undefined;
	let completed: Record<string, unknown> | undefined;
	let initialized = false;
	let sessionId: string | undefined;
	let readinessIssue: string | undefined;
	const messages = new Map<string, Counts>();
	let current = "";
	for (const line of stdout.split("\n")) {
		const event = fields.safeParse(readJson(line)).data;
		if (!event) continue;
		if (event.type === "assistant" || event.type === "stream_event") {
			const frame =
				event.type === "assistant" ? event : fields.safeParse(event.event).data;
			const message = fields.safeParse(frame?.message).data;
			if (typeof message?.id === "string") current = message.id;
			if (message?.usage) messages.set(current, claudeCounts(message.usage));
			if (frame?.type === "message_delta" && frame.usage) {
				const previous = messages.get(current);
				const delta = fields.safeParse(frame.usage).data;
				messages.set(current, claudeCounts({ ...previous, ...delta }));
			}
		}
		if (!initialized && event.type === "system" && event.subtype === "init") {
			initialized = true;
			if (typeof event.model === "string") turn.model = event.model;
			sessionId = nativeSessionId.safeParse(event.session_id).data;
			if (
				chat &&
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
	if (completed?.usage) turn.usage = claudeCounts(completed.usage);
	else if (messages.size)
		turn.usage = [...messages.values()].reduce((sum, next) =>
			combine(sum, next, 1),
		);
	if (
		ok &&
		completed?.subtype === "success" &&
		completed.is_error === false &&
		typeof completed.result === "string"
	) {
		const answer = readAnswer(completed.result);
		const persistent = session && session.mode !== "ephemeral";
		const validSessionId =
			persistent &&
			sessionId &&
			(session.mode !== "fresh" || sessionId === freshId) &&
			(session.mode !== "resume" || sessionId === session.id) &&
			(session.mode !== "fork" || sessionId !== session.id)
				? sessionId
				: undefined;
		if (answer) {
			if (persistent && !validSessionId) return { kind: "failed" };
			return {
				kind: "answered",
				answer,
				...(validSessionId && { nativeSessionId: validSessionId }),
				...(readinessIssue && { readinessIssue }),
			};
		}
		if ((chat || homeNote) && !blocker && completed.result.trim())
			return {
				kind: "invalid_output",
				...(validSessionId && { nativeSessionId: validSessionId }),
				...(readinessIssue && { readinessIssue }),
			};
	}
	if (blocker) return blocker;
	if (completed?.api_error_status === 401) return { kind: "signed_out" };
	if (
		completed?.is_error === true &&
		typeof completed.api_error_status === "number" &&
		completed.api_error_status >= 500
	)
		return { kind: "failed", readinessIssue: claudeUnavailableIssue };
	if (
		completed?.is_error === true &&
		typeof completed.result === "string" &&
		/^(?:Not logged in\b|Invalid API key\b).*\/login/i.test(completed.result)
	)
		return { kind: "signed_out" };
	return {
		kind: !chat && !initialized && !ok ? "startup_failed" : "failed",
		...(!ok && { processFailure: result.failure }),
		...(readinessIssue && { readinessIssue }),
	};
}

function codexHome() {
	return process.env.CODEX_HOME
		? resolve(process.env.CODEX_HOME)
		: join(homedir(), ".codex");
}

async function sameDirectory(first: string, second: string) {
	const resolvedFirst = resolve(first);
	const resolvedSecond = resolve(second);
	if (resolvedFirst === resolvedSecond) return true;
	try {
		const [canonicalFirst, canonicalSecond] = await Promise.all([
			realpath(resolvedFirst),
			realpath(resolvedSecond),
		]);
		if (canonicalFirst === canonicalSecond) return true;
		const [infoFirst, infoSecond] = await Promise.all([
			stat(canonicalFirst),
			stat(canonicalSecond),
		]);
		return infoFirst.dev === infoSecond.dev && infoFirst.ino === infoSecond.ino;
	} catch (error) {
		if (error instanceof Error && "code" in error) return false;
		throw error;
	}
}

async function interactiveCodexHome(configuredIsolatedHome?: string) {
	const personal = join(homedir(), ".codex");
	const envHome = process.env.CODEX_HOME;
	if (!envHome) return personal;
	if (
		configuredIsolatedHome &&
		(await sameDirectory(envHome, configuredIsolatedHome))
	)
		return personal;
	return resolve(envHome);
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

async function readIsolatedCodexCatalog(path = codexCatalog) {
	try {
		if (!(await lstat(path)).isFile()) return undefined;
		const parsed = readJson(await readFile(path, "utf8"));
		return isolatedCodexCatalog.safeParse(parsed).data;
	} catch (error) {
		if (error instanceof Error && "code" in error) return undefined;
		throw error;
	}
}

export async function isCodexCatalogValid(path = codexCatalog) {
	return (await readIsolatedCodexCatalog(path)) !== undefined;
}

export async function hasIsolatedCodexModel(
	model: ModelTask["model"],
	path = codexCatalog,
) {
	const catalog = await readIsolatedCodexCatalog(path);
	return catalog?.models.some(({ slug }) => slug === model) ?? false;
}

async function isolatedCodexModelSlug(model: ModelTask["model"]) {
	if (!model) return undefined;
	const catalog = await readIsolatedCodexCatalog();
	if (!catalog) return model;
	const slugs = catalog.models.map(({ slug }) => slug);
	return slugs.includes(model) ? model : slugs[0];
}

function codexEnvironment(home = codexHome()) {
	return { ...childEnvironment(), CODEX_HOME: home, TZ: "UTC" };
}

export const codexHomeIssue =
	"Use a dedicated Codex home for Doc without config.toml, rules, or home instructions.";

export function isMissingFile(error: unknown) {
	return error instanceof Error && "code" in error && error.code === "ENOENT";
}

export async function isolatedCodexHome(home = process.env.CODEX_HOME) {
	if (!home) return;
	try {
		const directory = await realpath(resolve(home));
		const info = await stat(directory);
		if (
			!info.isDirectory() ||
			info.uid !== process.geteuid?.() ||
			info.mode & 0o077
		)
			return;
		const personal = join(homedir(), ".codex");
		try {
			const canonicalPersonal = await realpath(personal);
			const personalInfo = await stat(canonicalPersonal);
			if (
				directory === canonicalPersonal ||
				(info.dev === personalInfo.dev && info.ino === personalInfo.ino)
			)
				return;
		} catch (error) {
			if (!isMissingFile(error)) return;
		}
		for (const path of [
			"config.toml",
			"rules",
			"AGENTS.md",
			"AGENTS.override.md",
		]) {
			try {
				await lstat(join(directory, path));
				return;
			} catch (error) {
				if (!isMissingFile(error)) return;
			}
		}
		return directory;
	} catch {
		return;
	}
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

const codexRequestError = z.object({
	id: z.union([z.literal(1), z.literal(2)]),
	error: z.object({ code: z.number().int() }),
});

function codexRequest<T>(
	binary: string,
	env: NodeJS.ProcessEnv,
	request: { method: string; params: object },
	schema: z.ZodType<T>,
	config: readonly string[] = [],
	isolated = true,
): Promise<{ response: T } | { failure: CheckFailure }> {
	return new Promise((resolve) => {
		const child = execFile(
			binary,
			[
				"app-server",
				...codexAuthConfig,
				...(isolated ? codexIsolationConfig : []),
				...config,
				"--listen",
				"stdio://",
			],
			{
				cwd: isolated ? "/" : homedir(),
				env,
				timeout: planCheckTimeout,
				killSignal: "SIGKILL",
				maxBuffer: 2 * 1024 * 1024,
			},
			(error) =>
				resolve({
					failure: error
						? cliCheckFailure(
								"The Codex settings check",
								processFailure(error, planCheckTimeout),
							)
						: { reason: "Codex finished without reporting your settings." },
				}),
		);
		if (!child.stdout) return;
		const lines = createInterface({ input: child.stdout });
		lines.on("line", (line) => {
			const value = fields.safeParse(readJson(line)).data;
			if (!value || "method" in value) return;
			const error = codexRequestError.safeParse(value).data?.error;
			const response = schema.safeParse(value);
			if (error && !("result" in value))
				resolve({
					failure: {
						reason: "Codex returned an error while checking your settings.",
						diagnostic: { cause: "rpc_error", rpc_code: error.code },
					},
				});
			else if (response.success && !("error" in value))
				resolve({ response: response.data });
			else if (value.id === 2)
				resolve({
					failure: {
						reason: "Codex sent an invalid reply while checking your settings.",
						diagnostic: { cause: "invalid_rpc_reply" },
					},
				});
			else return;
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

async function listCodexModels(
	binary: string,
	home?: string,
	allowTools = false,
) {
	const isolated = !allowTools;
	const resolvedHome = allowTools ? await interactiveCodexHome(home) : home;
	const result = await codexRequest(
		binary,
		codexEnvironment(resolvedHome),
		{
			method: "model/list",
			params: { limit: 32, includeHidden: false },
		},
		codexModels,
		isolated
			? ["-c", `model_catalog_json=${JSON.stringify(codexCatalog)}`]
			: [],
		isolated,
	);
	if ("failure" in result) return [];
	return result.response.result.data.flatMap((model) =>
		pickerModel(
			model.model,
			model.displayName,
			model.supportedReasoningEfforts.map(
				({ reasoningEffort }) => reasoningEffort,
			),
		),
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
	home: string | undefined,
	allowTools = false,
): Promise<SignInStatus | "wrong_version" | "invalid_home"> {
	const resolvedHome = allowTools
		? await interactiveCodexHome(home)
		: await isolatedCodexHome(home);
	if (!allowTools && !resolvedHome) return "invalid_home";
	const env = codexEnvironment(resolvedHome);
	const cwd = allowTools ? homedir() : "/";
	const version = await runCli(binary, ["--version"], planCheckTimeout, {
		env,
		cwd,
	});
	if (!version.ok)
		return cliCheckFailure("The Codex version check", version.failure);
	if (!isSupportedCodexVersion(version.stdout)) return "wrong_version";
	const status = await runCli(
		binary,
		[
			"login",
			"status",
			...codexAuthConfig,
			...(allowTools ? [] : codexIsolationConfig),
		],
		planCheckTimeout,
		{ env, cwd },
	);
	const lines = status.stderr.split("\n").map((line) => line.trim());
	if (lines.includes("Not logged in")) return "signed_out";
	if (!status.ok)
		return cliCheckFailure("The Codex sign-in check", status.failure);
	if (!lines.includes("Logged in using ChatGPT"))
		return "personal_plan_required";
	const result = await codexRequest(
		binary,
		env,
		{
			method: "account/read",
			params: { refreshToken: false },
		},
		codexAccount,
		[],
		!allowTools,
	);
	if ("failure" in result) return result.failure;
	const { account } = result.response.result;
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

function codexOutcome(
	result: CliResult,
	structured: boolean,
	turn: CliTurn,
): LinkOutcome {
	const { ok, stdout, stderr } = result;
	let started = false;
	let completed = false;
	let finalMessage: string | undefined;
	for (const line of stdout.split("\n")) {
		const event = fields.safeParse(readJson(line)).data;
		if (!event) continue;
		if (
			event.usage &&
			(event.type === "turn.completed" ||
				event.type === "turn.failed" ||
				event.type === "turn.updated")
		)
			turn.usage = codexCounts(event.usage);
		if (event.type === "thread.started") started = true;
		if (event.type === "item.completed") {
			const message = codexMessage.safeParse(event.item).data;
			if (message) finalMessage = message.text;
		}
		if (event.type === "turn.completed") completed = true;
		if (event.type === "turn.failed") {
			const message = fields.safeParse(event.error).data?.message;
			const failure = codexTurnFailure(message);
			if (failure.kind !== "failed") return failure;
			break;
		}
	}
	const text = completed && ok ? finalMessage : undefined;
	const answer = text === undefined ? undefined : readAnswer(text);
	if (answer) return { kind: "answered", answer };
	if (/required MCP servers failed to initialize/i.test(stderr))
		return { kind: "startup_failed", reason: docMcpIssue };
	if (structured && text?.trim()) return { kind: "invalid_output" };
	return {
		kind: !ok && !started ? "startup_failed" : "failed",
		...(!ok && { processFailure: result.failure }),
	};
}

function codexTurnFailure(message: unknown): LinkOutcome {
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
	return { kind: "failed" };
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

function codexRunConfig(task: ModelTask, env: NodeJS.ProcessEnv) {
	const args = [
		...codexAuthConfig,
		"-c",
		'forced_login_method="chatgpt"',
		"-c",
		`developer_instructions=${JSON.stringify(task.prompt)}`,
	];
	if (task.effort)
		args.push("-c", `model_reasoning_effort=${JSON.stringify(task.effort)}`);
	if (!task.allowTools)
		args.push(
			"--strict-config",
			...codexIsolationConfig,
			"-c",
			`model_catalog_json=${JSON.stringify(task.codexCatalog ?? codexCatalog)}`,
		);
	if (task.chat) {
		const { url, claimId, credential, diagrams, localFiling } = task.chat;
		args.push(
			"-c",
			`mcp_servers.doc={url=${JSON.stringify(url)}, required=true, bearer_token_env_var="DOC_LINK_CREDENTIAL", http_headers={"Doc-Claim-Id"=${JSON.stringify(claimId)}}, enabled_tools=${JSON.stringify(localFiling ? [...docTools, "propose_local_file"] : docTools)}}`,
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
	return args;
}

async function resolveCodexTask(task: ModelTask) {
	const home = task.allowTools
		? await interactiveCodexHome(task.codexHome)
		: task.chat || task.homeNote
			? await isolatedCodexHome(task.codexHome)
			: task.codexHome;
	const model =
		task.allowTools || task.homeNote
			? task.model
			: await isolatedCodexModelSlug(task.model);
	return { home, model };
}

async function runCodex(
	binary: string,
	timeout: number,
	task: ModelTask,
	turn: CliTurn,
) {
	if (task.nativeSession)
		return runCodexChat(binary, timeout, task, task.nativeSession, turn);
	const { home, model } = await resolveCodexTask(task);
	turn.model = model;
	if (!task.allowTools && (task.chat || task.homeNote) && !home)
		return { kind: "startup_failed", reason: codexHomeIssue } as const;
	const env = codexEnvironment(home);
	const args = [
		"exec",
		"--json",
		"--ephemeral",
		"--skip-git-repo-check",
		...codexRunConfig(task, env),
		...(model ? ["--model", model] : []),
		...(task.allowTools
			? ["--sandbox", "danger-full-access", "-c", 'approval_policy="never"']
			: ["--ignore-user-config", "--ignore-rules", "--sandbox", "read-only"]),
	];
	const ready = !task.beforePrompt || (await task.beforePrompt());
	const remaining = task.remainingTime?.() ?? timeout;
	if (remaining <= 0 || task.signal?.aborted)
		return { kind: "failed" } as const;
	if (!ready) return { kind: "startup_failed", reason: docMcpIssue } as const;
	const outcome = codexOutcome(
		await runCli(
			binary,
			[
				...args,
				// Codex's variadic -i would take the trailing "-" as another image.
				...(task.images ?? []).map(({ path }) => `--image=${path}`),
				"-",
			],
			remaining,
			{
				cwd: task.allowTools || task.chat ? homedir() : "/",
				env,
				input: task.input,
				...(task.signal && { signal: task.signal }),
				...modelProgress(task, codexProgress),
			},
		),
		Boolean(task.chat || task.homeNote),
		turn,
	);
	if (task.beforePrompt && outcome.kind === "startup_failed")
		return {
			kind: "failed",
			readinessIssue: outcome.reason ?? docMcpIssue,
		} as const;
	return outcome;
}

const codexIsolatedChatThread = z.object({
	thread: z.object({ id: nativeSessionId, ephemeral: z.boolean() }),
	model: z.unknown().optional(),
	cwd: z.literal("/"),
	approvalPolicy: z.literal("never"),
	modelProvider: z.literal("openai"),
	instructionSources: z.array(z.never()).length(0),
	sandbox: z.object({
		type: z.literal("readOnly"),
		networkAccess: z.literal(false),
	}),
});
const codexInteractiveChatThread = z.object({
	thread: z.object({ id: nativeSessionId, ephemeral: z.boolean() }),
	model: z.unknown().optional(),
	cwd: z.string().min(1),
	approvalPolicy: z.literal("never"),
	modelProvider: z.literal("openai"),
	instructionSources: z.array(z.unknown()).optional(),
	sandbox: z.object({
		type: z.literal("dangerFullAccess"),
	}),
});
const codexTurnStart = z.object({ turn: z.object({ id: z.string().min(1) }) });
const codexChatResponse = z.discriminatedUnion("type", [
	z.object({ type: z.literal("agentMessage"), text: z.string() }),
	z.object({ type: z.literal("mcpToolCall") }),
]);

async function runCodexChat(
	binary: string,
	timeout: number,
	task: ModelTask,
	session: NativeSession,
	observation: CliTurn,
): Promise<LinkOutcome> {
	if (!task.chat || !task.beforePrompt) return { kind: "startup_failed" };
	const { home, model } = await resolveCodexTask(task);
	observation.model = model;
	if (!task.allowTools && !home)
		return { kind: "startup_failed", reason: codexHomeIssue };
	const env = codexEnvironment(home);
	const remaining = task.remainingTime?.() ?? timeout;
	if (remaining <= 0 || task.signal?.aborted) return { kind: "failed" };

	const cwd = task.allowTools ? homedir() : "/";
	const sandbox = task.allowTools ? "danger-full-access" : "read-only";
	const threadSchema = task.allowTools
		? codexInteractiveChatThread
		: codexIsolatedChatThread;
	const ephemeral = session.mode === "ephemeral";
	const reuse = "id" in session;
	const method = reuse ? `thread/${session.mode}` : "thread/start";
	const params = {
		cwd,
		approvalPolicy: "never",
		sandbox,
		modelProvider: "openai",
		...(model && { model }),
		...(reuse ? { threadId: session.id, excludeTurns: true } : { ephemeral }),
		...(session.mode === "fork" && { deferGoalContinuation: true }),
	};
	Object.assign(env, {
		CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED: "1",
	});
	let outcome: LinkOutcome | undefined;
	let startupFailure: LinkOutcome = { kind: "startup_failed" };
	let released = false;
	const result = await runCli(
		binary,
		[
			"app-server",
			...codexRunConfig(task, env),
			"-c",
			`sandbox_mode=${JSON.stringify(sandbox)}`,
			"--listen",
			"stdio://",
		],
		remaining,
		{
			cwd,
			env,
			...(task.signal && { signal: task.signal }),
			input: (child) => {
				if (!child.stdout || !child.stdin) return;
				const { stdin } = child;
				const lines = createInterface({ input: child.stdout });
				const send = (message: object) => {
					if (stdin.destroyed || stdin.writableEnded || child.exitCode !== null)
						return false;
					stdin.write(`${JSON.stringify(message)}\n`);
					return true;
				};
				const finish = () => {
					lines.close();
					stdin.end();
				};
				const stop = () => child.kill("SIGKILL");
				let threadId: string | undefined;
				let turnId: string | undefined;
				let prior: Counts | undefined;
				let inferredUsage: Counts | undefined;
				let response: z.infer<typeof codexChatResponse> | undefined;
				let partial = "";
				let partialItem: unknown;
				const beforePrompt = task.beforePrompt;
				lines.on("line", (line) => {
					const event = fields.safeParse(readJson(line)).data;
					if (!event) return;
					if (event.method && event.id !== undefined) {
						stop();
						return;
					}
					if (event.id === 1) {
						if (!event.result || event.error) return finish();
						send({ method: "initialized" });
						send({ id: 2, method, params });
						return;
					}
					if (event.id === 2) {
						if (threadId) return;
						const opened = threadSchema.safeParse(event.result).data;
						if (!opened) {
							const message = fields.safeParse(event.error).data?.message;
							if (typeof message === "string") {
								if (
									session.mode === "fork" &&
									message.includes(
										`no rollout found for thread id ${session.id}`,
									)
								)
									startupFailure = {
										kind: "startup_failed",
										parentUnusable: true,
									};
								if (/required MCP servers failed to initialize/i.test(message))
									startupFailure = {
										kind: "startup_failed",
										reason: docMcpIssue,
									};
							}
							return finish();
						}
						const { id } = opened.thread;
						if (typeof opened.model === "string")
							observation.model = opened.model;
						if (
							opened.thread.ephemeral !== ephemeral ||
							(session.mode === "resume" && id !== session.id) ||
							(session.mode === "fork" && id === session.id)
						)
							return finish();
						threadId = id;
						void (async () => {
							if (!(await beforePrompt?.()) || task.signal?.aborted)
								return finish();
							released = send({
								id: 3,
								method: "turn/start",
								params: {
									threadId: id,
									input: [
										{ type: "text", text: task.input, text_elements: [] },
									],
								},
							});
						})().catch(stop);
						return;
					}
					if (event.id === 3) {
						turnId = codexTurnStart.safeParse(event.result).data?.turn.id;
						if (!turnId) {
							outcome = codexTurnFailure(
								fields.safeParse(event.error).data?.message,
							);
							finish();
						}
						return;
					}
					const notice = fields.safeParse(event.params).data;
					if (!threadId || !turnId || notice?.threadId !== threadId) return;
					if (event.method === "turn/completed") {
						const turn = fields.safeParse(notice.turn).data;
						if (turn?.id !== turnId) return;
						// A plan limit can replay the previous response's usage under this turn ID.
						if (
							inferredUsage &&
							(turn.status === "completed" || response || partial)
						)
							observation.usage = inferredUsage;
						const text =
							response?.type === "agentMessage" ? response.text : undefined;
						const sessionFields = !ephemeral && { nativeSessionId: threadId };
						const answer =
							turn.status === "completed" && text !== undefined
								? readAnswer(text)
								: undefined;
						if (answer)
							outcome = { kind: "answered", answer, ...sessionFields };
						else if (turn.status === "completed" && text?.trim())
							outcome = { kind: "invalid_output", ...sessionFields };
						else
							outcome = codexTurnFailure(
								fields.safeParse(turn.error).data?.message,
							);
						finish();
						return;
					}
					if (notice.turnId !== turnId) return;
					if (event.method === "thread/tokenUsage/updated") {
						const snapshot = fields.safeParse(notice.tokenUsage).data;
						if (!snapshot?.total) return;
						const total = codexCounts(snapshot.total);
						// Resumed and forked threads include older turns in the cumulative total.
						if (reuse) {
							prior ??= combine(total, codexCounts(snapshot.last), -1);
							inferredUsage = combine(total, prior, -1);
						} else observation.usage = total;
					}
					if (event.method === "item/completed") {
						const item = codexChatResponse.safeParse(notice.item).data;
						if (!item) return;
						if (item.type === "mcpToolCall") {
							response ??= item;
							return;
						}
						response = item;
						const progress = partialAnswer(item.text);
						if (progress !== undefined) task.onProgress?.(progress);
					}
					if (
						event.method === "item/agentMessage/delta" &&
						typeof notice.delta === "string"
					) {
						if (partialItem !== notice.itemId) partial = "";
						partialItem = notice.itemId;
						partial = (partial + notice.delta).slice(0, 100_000);
						const progress = partialAnswer(partial);
						if (progress !== undefined) task.onProgress?.(progress);
					}
				});
				send({
					id: 1,
					method: "initialize",
					params: {
						clientInfo: { name: "doctorcre_doc", version: "1" },
					},
				});
			},
		},
	);
	if (result.ok && outcome) return outcome;
	return released ? { kind: "failed" } : startupFailure;
}

export const backends = {
	claude: {
		signIn: signInStatus,
		run: observedRun("claude", async (binary, timeout, task, turn) =>
			claudeOutcome(
				await runClaude(binary, timeout, task.allowTools, task),
				task,
				turn,
			),
		),
		models: listClaudeModels,
		personalPlanMessage: ownClaudePlanMessage,
		settingsMessage: "Check your Claude Code settings, then rerun setup.",
		policyMessage: "Doc link needs a Mac without managed Claude Code settings.",
	},
	codex: {
		signIn: async (binary, allowTools, home?: string) => {
			const status = await checkCodexSignIn(binary, home, allowTools);
			if (status === "wrong_version")
				return {
					reason: `Doc needs Codex CLI version ${codexVersion} or newer.`,
				};
			if (status === "invalid_home") return { reason: codexHomeIssue };
			return status;
		},
		run: observedRun("codex", runCodex),
		models: listCodexModels,
		personalPlanMessage: "Doc needs your own ChatGPT plan.",
		settingsMessage:
			"Codex could not check your settings. Fix or reset them, then rerun setup.",
		policyMessage: docLinkManagedCodexReason,
	},
} satisfies Record<string, Backend>;
