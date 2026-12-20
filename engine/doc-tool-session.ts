import { AsyncLocalStorage } from "node:async_hooks";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type {
	JSONRPCRequest,
	RequestId,
} from "@modelcontextprotocol/sdk/types.js";
import { sql, type Transaction } from "kysely";
import type { Json } from "./database.d.ts";
import { draftContext } from "./doc-confirmation.ts";
import { withoutKnowledgeDraftContext } from "./doc-knowledge-draft.ts";
import type { DocTurnClaimState } from "./doc-queue.ts";
import { comparisonContext } from "./doc-reads.ts";
import type { DocSkillBindings } from "./doc-skill-results.ts";
import {
	docToolException,
	isDocSecondOpinion,
	registerDocTools,
} from "./doc-tools.ts";
import type { DB } from "./next-database.d.ts";
import { sortedHash } from "./save.ts";
import { isArguments } from "./save-door.ts";
import { isUuid } from "./uuid.ts";

const available = sql<boolean>`claim_until > clock_timestamp() + interval '15 seconds'`;

export type DocToolUnavailable = "denied_or_expired" | "cancelled";
type DocToolMode = "local" | "backup";
export type DocToolOutcome =
	| DocToolUnavailable
	| "ok"
	| "empty"
	| "expected_absence"
	| "refusal"
	| "limit_exhausted"
	| "malformed"
	| "exception"
	| "transport_or_timeout"
	| "unknown";

type Invocation = {
	request: JSONRPCRequest;
	tool: string | null;
	start: number;
	invoked: boolean;
	outcome?: DocToolOutcome;
	done?: true;
};
const invocation = new AsyncLocalStorage<Invocation>();

export function markDocToolOutcome(outcome: DocToolOutcome) {
	const call = invocation.getStore();
	if (call) call.outcome = outcome;
}

export function docToolObserver(mode: DocToolMode) {
	const correlation_id = crypto.randomUUID();
	return (
		tool: string | null,
		outcome: DocToolOutcome,
		start: number,
		output_bytes = 0,
	) =>
		console.info(
			JSON.stringify({
				event: "doc_tool_call",
				correlation_id,
				mode,
				tool,
				outcome,
				elapsed_ms: Math.round(performance.now() - start),
				output_bytes,
			}),
		);
}

async function observeToolCalls(server: McpServer, mode: DocToolMode) {
	const { CallToolRequestSchema, CancelledNotificationSchema, ErrorCode } =
		await import("@modelcontextprotocol/sdk/types.js");
	const observe = docToolObserver(mode);
	const names = new Set<string>();
	// MCP turns input validation and thrown callbacks into the same error result.
	const register = server.registerTool.bind(server);
	server.registerTool = (name, config, callback) => {
		names.add(name);
		return register(
			name,
			config,
			new Proxy(callback, {
				async apply(run, receiver, args) {
					const call = invocation.getStore();
					if (call) call.invoked = true;
					try {
						return await Reflect.apply(run, receiver, args);
					} catch (error) {
						if (call) call.outcome ??= docToolException(error);
						throw error;
					}
				},
			}),
		);
	};

	const connect = server.connect.bind(server);
	server.connect = async (transport) => {
		await connect(transport);
		const pending = new Map<RequestId, Invocation>();
		function finish(call: Invocation, outcome: DocToolOutcome, bytes = 0) {
			if (call.done) return;
			call.done = true;
			if (pending.get(call.request.id) === call)
				pending.delete(call.request.id);
			observe(call.tool, outcome, call.start, bytes);
		}
		const receive = transport.onmessage;
		transport.onmessage = (message, extra) => {
			if (
				"method" in message &&
				message.method === "tools/call" &&
				"id" in message
			) {
				const name = message.params?.name;
				const call: Invocation = {
					request: message,
					tool: typeof name === "string" && names.has(name) ? name : null,
					start: performance.now(),
					invoked: false,
				};
				pending.set(message.id, call);
				invocation.run(call, () => receive?.(message, extra));
				return;
			}
			if ("method" in message && message.method === "notifications/cancelled") {
				const params =
					CancelledNotificationSchema.safeParse(message).data?.params;
				const call =
					params?.requestId === undefined
						? undefined
						: pending.get(params.requestId);
				if (call)
					finish(
						call,
						// The backup client aborts in-flight tool calls when its exchange deadline expires.
						(mode === "backup" && params?.reason?.startsWith("AbortError:")) ||
							params?.reason?.startsWith("TimeoutError:") ||
							params?.reason ===
								`MCP error ${ErrorCode.RequestTimeout}: Request timed out`
							? "transport_or_timeout"
							: "cancelled",
					);
			}
			receive?.(message, extra);
		};

		const send = transport.send.bind(transport);
		transport.send = async (message, options) => {
			const call = invocation.getStore();
			if (!call || !("id" in message) || message.id !== call.request.id)
				return send(message, options);
			try {
				await send(message, options);
			} catch (error) {
				finish(call, "transport_or_timeout");
				throw error;
			}
			if ("error" in message) {
				const code = message.error.code;
				const outcome =
					code === ErrorCode.InvalidParams ||
					code === ErrorCode.InvalidRequest ||
					!CallToolRequestSchema.safeParse(call.request).success
						? "malformed"
						: "unknown";
				finish(call, outcome, Buffer.byteLength(JSON.stringify(message.error)));
			} else if ("result" in message) {
				const result = message.result;
				const outcome =
					call.outcome ??
					(result.isError ? (call.invoked ? "unknown" : "malformed") : "ok");
				finish(call, outcome, Buffer.byteLength(JSON.stringify(result)));
			}
		};
		const close = transport.onclose;
		transport.onclose = () => {
			for (const call of pending.values()) finish(call, "transport_or_timeout");
			close?.();
		};
	};
}

export async function withDocTools<T>(
	tx: Transaction<DB>,
	owner: string,
	claim: string,
	readConnection: string,
	mode: DocToolMode,
	run: (
		server: McpServer,
		timeout: number,
		turn: {
			hasQuestionFiles: boolean;
			readOnly: boolean;
			markToolCall: (() => void) | undefined;
		},
	) => Promise<T>,
	skillBindings?: DocSkillBindings,
	templateBindings?: Pick<DocSkillBindings, "DEAL_DOCUMENTS">,
	onUnavailable?: (outcome: DocToolUnavailable) => void | Promise<void>,
	portalOrigin?: string,
) {
	const {
		rows: [turn],
	} = await sql<{
		id: string;
		position: number;
		state: DocTurnClaimState;
		partner: string;
		timeout: number;
		has_question_files: boolean;
		context: Json;
		question: string;
		unavailable: DocToolUnavailable | null;
	}>`
	with locked as (
		select t.id, t.position, claim_state, claim_until, t.context, t.question, t.has_question_files, u.slug
		from doc_turn t join app_user u on u.id = t.owner_user_id
		where t.owner_user_id = ${owner} and t.claim_id = ${claim} and t.state = 'working'
		for update of t
	)
	select id, position, claim_state as state, slug as partner, context, question, has_question_files,
		case when claim_state @> '{"cancel_requested":true}'::jsonb then 'cancelled'
			when context ? 'home_note' or context ? 'email_workbench' then 'denied_or_expired'
			when (${available} and not (claim_state @> '{"cancel_requested":true}'::jsonb)) is not true then 'denied_or_expired'
		end as unavailable,
		case when ${available}
			then least(45000, ceil(extract(epoch from claim_until - clock_timestamp()) * 1000) - 15000)::int
			else 0 end as timeout
from locked limit 1
`.execute(tx);
	if (!turn || turn.unavailable || turn.timeout <= 0) {
		await onUnavailable?.(turn?.unavailable ?? "denied_or_expired");
		return;
	}
	// Load the SDK after Wrangler's bundled Zod constructors have initialized.
	const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
	const server = new McpServer({ name: "doctorcre-doc", version: "1.0.0" });
	await observeToolCalls(server, mode);
	const beforeHash = sortedHash(turn.state);
	const contextWithoutCapability = withoutKnowledgeDraftContext(turn.context);
	const {
		second_opinion_of: _originalTurn,
		opinion_model: _opinionModel,
		...sourceContext
	} = isArguments(contextWithoutCapability) ? contextWithoutCapability : {};
	if (!turn.state.comparison) {
		const picked = comparisonContext.safeParse(sourceContext).data;
		if (picked) turn.state.comparison = picked.records;
	}
	const context =
		isArguments(turn.context) && isUuid(turn.context.id)
			? turn.context
			: undefined;
	if (context?.kind === "email" && isUuid(context.id))
		turn.state.reply_email = context.id;
	const filingProposal =
		context?.kind === "email" &&
		context.workflow === "email_filing" &&
		isUuid(context.proposal_id)
			? context.proposal_id
			: undefined;
	if (filingProposal) turn.state.filing = true;
	registerDocTools(
		server,
		{
			...turn,
			ownerDb: tx,
			turnId: turn.id,
			...(skillBindings && { skillBindings }),
			...(templateBindings && { templateBindings }),
			...(portalOrigin !== undefined && { portalOrigin }),
			partnerId: owner,
			filingProposal,
			draft: draftContext.safeParse(sourceContext).data,
			vendor:
				context?.kind === "vendor" &&
				context.skill === "vendor_outreach" &&
				isUuid(context.id)
					? context.id
					: undefined,
			deal:
				isArguments(turn.context) &&
				turn.context.kind === "deal" &&
				isUuid(turn.context.id)
					? turn.context.id
					: undefined,
			readConnection,
		},
		markDocToolOutcome,
	);
	try {
		const markToolCall =
			turn.state.prompt_released === false &&
			turn.state.continuity?.native?.reuse
				? () => {
						turn.state.mcp_used = true;
					}
				: undefined;
		const result = await run(server, turn.timeout, {
			hasQuestionFiles: turn.has_question_files,
			readOnly: isDocSecondOpinion(turn.context),
			markToolCall,
		});
		if (sortedHash(turn.state) !== beforeHash) {
			const saved = await tx
				.updateTable("doc_turn")
				.set({ claim_state: turn.state })
				.where("claim_id", "=", claim)
				.where("owner_user_id", "=", owner)
				.where(available)
				.executeTakeFirst();
			if (!saved.numUpdatedRows) return;
		}
		return result;
	} finally {
		await server.close();
	}
}
