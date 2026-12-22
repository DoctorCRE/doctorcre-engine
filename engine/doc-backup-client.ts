import type {
	CallToolRequestParams,
	CallToolResult,
	Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

const maxToolRounds = 4;
const maxOutputTokens = 4096;
const maxTimeoutMs = 45_000;

const count = z.int().nonnegative().nullable().catch(null);
const reportedUsage = z.object({
	input_tokens: count,
	cache_read_input_tokens: count,
	cache_creation_input_tokens: count,
	output_tokens: count,
});

const responseUsage = z.object({ usage: reportedUsage });
const unknownUsage = reportedUsage.parse({});

type RoundOutcome =
	| "ok"
	| "credit_exhausted"
	| "rate_limited"
	| "timeout"
	| "http_error"
	| "invalid_response"
	| "output_limit"
	| "tool_limit"
	| "request_failed"
	| "aborted";

type ToolCall = Required<Pick<CallToolRequestParams, "name" | "arguments">> & {
	id: string;
};

type ToolRunner = (
	call: ToolCall,
	signal: AbortSignal,
) => CallToolResult | Promise<CallToolResult>;

type BackupTool = Pick<Tool, "name" | "description" | "inputSchema">;
type MessagesTool = {
	name: string;
	description?: string;
	input_schema: BackupTool["inputSchema"];
	cache_control?: { type: "ephemeral" };
};

type UserMessage = { role: "user"; content: string };
type ToolResultBlock = {
	type: "tool_result";
	tool_use_id: string;
	content: z.infer<typeof textBlock>[];
	is_error?: boolean;
};
type Message =
	| UserMessage
	| { role: "assistant"; content: z.infer<typeof responseSchema>["content"] }
	| { role: "user"; content: ToolResultBlock[] };

type BackupRequest = {
	apiKey: string;
	model: string;
	system: string;
	messages: readonly UserMessage[];
	tools: readonly BackupTool[];
	timeoutMs: number;
	runTool: ToolRunner;
	fetch?: typeof globalThis.fetch;
};

type BackupResult =
	| { kind: "answer"; text: string; toolCalls: ToolCall[] }
	| { kind: "credits_exhausted"; beforeTools: boolean }
	| { kind: "failed"; reason: string };

const textBlock = z.object({ type: z.literal("text"), text: z.string() });
const thinkingBlock = z.looseObject({
	type: z.literal("thinking"),
	thinking: z.string(),
	signature: z.string(),
});
const toolBlock = z.object({
	type: z.literal("tool_use"),
	id: z.string().min(1),
	name: z.string().min(1),
	input: z.record(z.string(), z.unknown()),
});
const responseSchema = z.object({
	type: z.literal("message"),
	role: z.literal("assistant"),
	stop_reason: z.string(),
	content: z.array(
		z.discriminatedUnion("type", [textBlock, thinkingBlock, toolBlock]),
	),
	usage: z.object({ output_tokens: z.int().nonnegative() }),
});
const depletedCreditMessage =
	"Your credit balance is too low to access the Anthropic API.";
const creditErrorSchema = z.object({
	error: z.object({
		type: z.literal("invalid_request_error"),
		message: z
			.string()
			.refine((message) => message.startsWith(depletedCreditMessage)),
	}),
});

function failed(reason: string): BackupResult {
	return { kind: "failed", reason };
}

async function exchange(
	request: BackupRequest,
	signal: AbortSignal,
): Promise<BackupResult> {
	const fetchFn = request.fetch ?? globalThis.fetch;
	const tools = request.tools.map<MessagesTool>(
		({ name, description, inputSchema }, index) => ({
			name,
			...(description === undefined ? {} : { description }),
			input_schema: inputSchema,
			...(index === request.tools.length - 1 && {
				cache_control: { type: "ephemeral" },
			}),
		}),
	);
	const messages: Message[] = [...request.messages];
	const correlation_id = crypto.randomUUID();
	const toolCalls: ToolCall[] = [];
	let remainingTokens = maxOutputTokens;

	for (let round = 0; round <= maxToolRounds; round++) {
		signal.throwIfAborted();
		let raw: unknown;
		const start = performance.now();
		function observe(outcome: RoundOutcome, response = raw) {
			if (signal.aborted && outcome !== "timeout") return;
			console.info(
				JSON.stringify({
					event: "doc_usage",
					correlation_id,
					job: tools.length ? "chat" : "judgment",
					provider: "claude",
					model: /^claude-[a-z0-9.-]{1,80}$/.test(request.model)
						? request.model
						: null,
					mode: "backup",
					round: round + 1,
					outcome,
					elapsed_ms: Math.round(performance.now() - start),
					...(responseUsage.safeParse(response).data?.usage ?? unknownUsage),
				}),
			);
		}
		const timedOut = () => observe("timeout");
		signal.addEventListener("abort", timedOut);
		try {
			const response = await fetchFn("https://api.anthropic.com/v1/messages", {
				method: "POST",
				redirect: "manual",
				signal,
				headers: {
					"content-type": "application/json",
					accept: "application/json",
					authorization: `Bearer ${request.apiKey}`,
					"anthropic-version": "2023-06-01",
				},
				body: JSON.stringify({
					model: request.model,
					system: [
						{
							type: "text",
							text: request.system,
							cache_control: { type: "ephemeral" },
						},
					],
					messages,
					tools,
					max_tokens: remainingTokens,
				}),
			});
			if (!response.ok) {
				const errorBody: unknown = await response.json().catch(() => undefined);
				signal.throwIfAborted();
				// Anthropic reports depleted credits as a generic 400 with this message.
				if (
					response.status === 400 &&
					creditErrorSchema.safeParse(errorBody).success
				) {
					observe("credit_exhausted", errorBody);
					return {
						kind: "credits_exhausted",
						beforeTools: toolCalls.length === 0,
					};
				}
				observe(
					response.status === 429
						? "rate_limited"
						: response.status === 408
							? "timeout"
							: "http_error",
					errorBody,
				);
				return failed(`Claude returned HTTP ${response.status}`);
			}
			raw = await response.json();
		} catch (error) {
			signal.throwIfAborted();
			if (error instanceof SyntaxError) {
				observe("invalid_response");
				return failed("Malformed Claude response");
			}
			if (error instanceof DOMException && error.name === "TimeoutError")
				observe("timeout");
			else if (error instanceof DOMException && error.name === "AbortError")
				observe("aborted");
			else observe("request_failed");
			return failed("Claude request failed");
		} finally {
			signal.removeEventListener("abort", timedOut);
		}
		function rejected(
			reason: string,
			outcome: RoundOutcome = "invalid_response",
		) {
			observe(outcome);
			return failed(reason);
		}
		const parsed = responseSchema.safeParse(raw);
		if (!parsed.success) return rejected("Malformed Claude response");
		const { content, stop_reason, usage } = parsed.data;
		remainingTokens -= usage.output_tokens;
		if (remainingTokens < 0 || stop_reason === "max_tokens") {
			return rejected("Output token limit reached", "output_limit");
		}
		const calls = content.filter((block) => block.type === "tool_use");
		if (stop_reason === "end_turn" && calls.length === 0) {
			const text = content
				.map((block) => (block.type === "text" ? block.text : ""))
				.join("");
			if (!text.trim()) return rejected("Claude returned no answer");
			observe("ok");
			return { kind: "answer", text, toolCalls };
		}
		if (stop_reason !== "tool_use" || calls.length === 0) {
			return rejected("Claude did not complete the answer");
		}
		if (round === maxToolRounds)
			return rejected("Tool round limit reached", "tool_limit");
		if (remainingTokens === 0)
			return rejected("Output token limit reached", "output_limit");
		if (calls.some(({ name }) => !tools.some((tool) => tool.name === name))) {
			return rejected("Claude requested an unlisted tool");
		}
		observe("ok");

		const results: ToolResultBlock[] = [];
		for (const { id, name, input } of calls) {
			signal.throwIfAborted();
			const call = { id, name, arguments: input };
			const result = await request.runTool(call, signal);
			if (!result.content.every((block) => block.type === "text")) {
				return failed("Doc tool returned non-text content");
			}
			toolCalls.push(call);
			results.push({
				type: "tool_result",
				tool_use_id: id,
				content: result.content.map(({ type, text }) => ({ type, text })),
				...(result.isError === undefined ? {} : { is_error: result.isError }),
			});
		}
		messages.push(
			{ role: "assistant", content },
			{ role: "user", content: results },
		);
	}
	return failed("Tool round limit reached");
}

export async function askDocBackup(
	request: BackupRequest,
): Promise<BackupResult> {
	if (!request.apiKey.trim() || !request.model.trim()) {
		return failed("Claude key or model is missing");
	}
	const timeoutMs = Math.min(request.timeoutMs, maxTimeoutMs);
	if (!(timeoutMs > 0)) return failed("Claude request timed out");

	const controller = new AbortController();
	const deadline = Promise.withResolvers<never>();
	const timeout = setTimeout(() => {
		controller.abort();
		deadline.reject(controller.signal.reason);
	}, timeoutMs);

	try {
		return await Promise.race([
			exchange(request, controller.signal),
			deadline.promise,
		]);
	} catch {
		if (controller.signal.aborted) return failed("Claude request timed out");
		return failed("Doc backup exchange failed");
	} finally {
		clearTimeout(timeout);
	}
}
