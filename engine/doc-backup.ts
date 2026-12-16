import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { sql } from "kysely";
import { askDocBackup } from "./doc-backup-client.ts";
import { docChildStorage, expireDocChildren } from "./doc-child-jobs.ts";
import { judgmentTask } from "./doc-judgment-prompt.ts";
import { docLinkOwnerTransaction } from "./doc-link.ts";
import {
	correctableDocAnswerErrors,
	docLinkPromptBoundary,
	docPrompt,
	docPublicationInput,
	homeDocPrompt,
	homeDocRunInput,
	isHomeDocTurn,
	withDocPublicationInstructions,
} from "./doc-prompt.ts";
import {
	claimDocWork,
	expireDocTurns,
	finishDocTurn,
	lockDocQueue,
	saveDocJudgment,
} from "./doc-queue.ts";
import type { DocSkillBindings } from "./doc-skill-results.ts";
import {
	type DocToolUnavailable,
	docToolObserver,
	withDocTools,
} from "./doc-tool-session.ts";
import { DocAnswerRefusal, DocVisualRefusal } from "./doc-tools.ts";
import { failureKind } from "./failure.ts";
import {
	dispatchFollowUp,
	type FollowUpOpenAiBindings,
} from "./follow-up-openai.ts";
import type { WorkDue } from "./live/core.ts";
import { DocNotices } from "./live/doc-notices.ts";
import type { LiveChannelBinding } from "./live/session.ts";
import { requestTimers } from "./live/timers.ts";
import { nextTransaction } from "./next-connection.ts";
import type { WriterEnv } from "./save.ts";

type TemplateBindings = Pick<DocSkillBindings, "DEAL_DOCUMENTS">;

export type DocBackupBindings = Pick<WriterEnv["Bindings"], "DATABASE"> &
	FollowUpOpenAiBindings &
	TemplateBindings & {
		DOC_BACKUP?: string;
		DOC_BACKUP_API_KEY?: string;
		DOC_BACKUP_MODEL?: string;
		LIVE_CHANNEL?: LiveChannelBinding;
	};

type Claim = NonNullable<Awaited<ReturnType<typeof claimDocWork>>>;
type TurnClaim = Extract<Claim, { kind: "turn" }>;

type BackupConfig = {
	apiKey: string;
	model: string;
	reader: string;
	writer: string;
	live: LiveChannelBinding | undefined;
	templateBindings: TemplateBindings | undefined;
};
const backupPrompt = `${docPrompt}

The backup runner has four tool rounds. Group independent reads in a round, keep dependent calls in order and leave room for validation. Use only the tools listed for this turn. If a needed tool is absent, state what you could verify and what remains unavailable.`;
const noTemplateStorage = `The backup runner cannot fill Word or Excel templates because it has no template storage. Tell the partner when they ask for a filled Word document or Excel workbook.`;
type Correction = (
	| { fields: string[] }
	| { error: string; [key: string]: unknown }
) & {
	answer: unknown;
};
const backupLockTimeout = sql`set local lock_timeout = '1s'`;

function backupOwnerTransaction<T>(
	{ writer, live: binding }: Pick<BackupConfig, "writer" | "live">,
	owner: string,
	run: Parameters<typeof docLinkOwnerTransaction<T>>[2],
) {
	const live = new DocNotices(binding);
	return live.afterCommit(
		docLinkOwnerTransaction(
			writer,
			owner,
			live.watch(async (tx) => {
				await backupLockTimeout.execute(tx);
				return run(tx);
			}),
		),
	);
}

function parseAnswer(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

async function answerTurn(
	config: BackupConfig,
	owner: string,
	{
		claim_id,
		turn,
		calendar,
		history,
		working_state,
		stale_refs,
		preference_details: preferences,
		standing_guidance,
		task_guidance,
		ontology_publication,
	}: TurnClaim,
) {
	const home = isHomeDocTurn(turn.context);
	const { apiKey, model, reader, templateBindings } = config;
	const toolSession = <T>(
		run: (client: Client, timeout: number) => Promise<T>,
		onUnavailable?: (outcome: DocToolUnavailable) => void,
	) =>
		backupOwnerTransaction(config, owner, (tx) =>
			withDocTools(
				tx,
				owner,
				claim_id,
				reader,
				"backup",
				async (server, timeout) => {
					const { Client } = await import(
						"@modelcontextprotocol/sdk/client/index.js"
					);
					const { InMemoryTransport } = await import(
						"@modelcontextprotocol/sdk/inMemory.js"
					);
					const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
					const client = new Client({ name: "doc-backup", version: "1.0.0" });
					await server.connect(serverSide);
					await client.connect(clientSide);
					return run(client, timeout);
				},
				undefined,
				templateBindings,
				onUnavailable,
			),
		);
	const start = performance.now();
	const ask = async (correction?: Correction) => {
		const requestStart = performance.now();
		const session = home
			? await backupOwnerTransaction(config, owner, async (tx) => {
					const {
						rows: [lease],
					} = await sql<{ timeout: number }>`
						with locked as (
							select claim_until, claim_state from doc_turn
							where owner_user_id = ${owner} and claim_id = ${claim_id} and state = 'working'
							for update
						)
						select least(45000, ceil(extract(epoch from claim_until - clock_timestamp()) * 1000) - 15000)::int as timeout
						from locked where not (claim_state @> '{"cancel_requested":true}'::jsonb)
					`.execute(tx);
					return lease && { tools: [], timeout: lease.timeout };
				})
			: await toolSession(async (client, timeout) => ({
					tools: (await client.listTools()).tools,
					timeout,
				}));
		if (!session || session.timeout <= 0) return;
		const now = performance.now();
		return askDocBackup({
			apiKey,
			model,
			system: home
				? homeDocPrompt
				: withDocPublicationInstructions(
						templateBindings
							? backupPrompt
							: `${backupPrompt}\n${noTemplateStorage}`,
					),
			messages: [
				{
					role: "user",
					content: JSON.stringify(
						home
							? { ...homeDocRunInput(turn, calendar), correction }
							: {
									ontology_publication:
										docPublicationInput(ontology_publication),
									turn,
									calendar,
									history,
									working_state,
									...(stale_refs?.length && { stale_refs }),
									preferences,
									...(standing_guidance?.length && { standing_guidance }),
									task_guidance,
									correction,
								},
					),
				},
			],
			tools: session.tools,
			timeoutMs: Math.min(
				session.timeout - (now - requestStart),
				45_000 - (now - start),
			),
			async runTool({ name, arguments: args }, signal) {
				signal.throwIfAborted();
				if (home) throw new Error("Home notes have no tools");
				const started = performance.now();
				const reply = await toolSession(
					(client) =>
						client.callTool({ name, arguments: args }, undefined, { signal }),
					// The backup client checks tool names against the list before calling runTool.
					(outcome) => docToolObserver("backup")(name, outcome, started),
				);
				if (!reply) throw new Error("Doc claim expired");
				const { CallToolResultSchema } = await import(
					"@modelcontextprotocol/sdk/types.js"
				);
				return CallToolResultSchema.parse(reply);
			},
		});
	};
	async function saveAnswer(answer: unknown) {
		try {
			return await backupOwnerTransaction(config, owner, (tx) =>
				finishDocTurn(tx, owner, {
					claim_id,
					kind: "answered",
					answer,
					answered_by: "backup",
				}),
			);
		} catch (error) {
			if (
				error instanceof DocVisualRefusal ||
				error instanceof DocAnswerRefusal
			)
				return error;
			throw error;
		}
	}

	let result = await ask();
	let correction: Correction | undefined;
	try {
		while (result?.kind === "answer") {
			const answer = parseAnswer(result.text);
			const status = await saveAnswer(answer);
			if (status === 422) break;
			if (
				!(
					status instanceof DocVisualRefusal ||
					status instanceof DocAnswerRefusal
				)
			)
				return false;
			if (correction) break;
			if (
				status instanceof DocAnswerRefusal &&
				!correctableDocAnswerErrors.some((error) => error === status.body.error)
			)
				break;
			const { status: _status, ...details } = status.body;
			correction = { ...details, answer };
			result = await ask(correction);
		}
		const kind =
			!correction && result?.kind === "credits_exhausted" && result.beforeTools
				? "backup_credit_refused"
				: "failed";
		await backupOwnerTransaction(config, owner, (tx) =>
			finishDocTurn(tx, owner, { claim_id, kind }),
		);
	} catch (error) {
		console.warn("Doc backup completion failed:", failureKind(error));
	}
	return result?.kind === "credits_exhausted";
}

async function answerMail(
	config: BackupConfig,
	owner: string,
	claim: Exclude<Claim, TurnClaim>,
) {
	const { apiKey, model } = config;
	const { input, prompt } = judgmentTask(claim);
	const result = await askDocBackup({
		apiKey,
		model,
		system: prompt,
		messages: [{ role: "user", content: input }],
		tools: [],
		timeoutMs: Date.parse(claim.claim_until) - Date.now() - 15_000,
		runTool() {
			throw new Error("Mail judgment has no tools");
		},
	});
	const creditsExhausted = result.kind === "credits_exhausted";
	const save = (outcome: Parameters<typeof saveDocJudgment>[3]) =>
		backupOwnerTransaction(config, owner, (tx) =>
			saveDocJudgment(tx, owner, claim.claim_id, outcome),
		);
	try {
		if (result.kind === "answer") {
			const status = await save({
				kind: "answered",
				result: parseAnswer(result.text),
			});
			if (status !== 422) return false;
		}
		await save({ kind: creditsExhausted ? "queued" : "failed" });
	} catch (error) {
		console.warn("Doc backup mail completion failed:", failureKind(error));
	}
	return creditsExhausted;
}

export async function dispatchClaudeBackup(
	env: DocBackupBindings,
	{
		owners: dueOwners,
		retryErrors = false,
	}: {
		owners?: readonly string[];
		retryErrors?: boolean;
	} = {},
) {
	const {
		DOC_BACKUP_API_KEY: apiKey,
		DOC_BACKUP_MODEL: model,
		DATABASE,
		DATABASE_WRITER,
		DEAL_DOCUMENTS,
	} = env;
	if (
		env.DOC_BACKUP !== "true" ||
		!apiKey?.trim() ||
		!model?.trim() ||
		!DATABASE ||
		!DATABASE_WRITER
	)
		return false;
	const writer = DATABASE_WRITER.connectionString;
	const config = {
		apiKey,
		model,
		writer,
		reader: DATABASE.connectionString,
		live: env.LIVE_CHANNEL,
		templateBindings: DEAL_DOCUMENTS ? { DEAL_DOCUMENTS } : undefined,
	};
	const owners =
		dueOwners ??
		(await nextTransaction(writer, "save", async (tx) => {
			await backupLockTimeout.execute(tx);
			return tx
				.selectFrom("app_user")
				.select("id")
				.where("is_account_partner", "=", true)
				.orderBy("id")
				.execute()
				.then((rows) => rows.map(({ id }) => id));
		})) ??
		[];
	const attempted = new Set<string>();
	let dispatchError: unknown;
	for (const runner of ["backup", "backup_mail"] as const) {
		for (const owner of owners) {
			if (attempted.has(owner)) continue;
			try {
				const claim = await backupOwnerTransaction(config, owner, (tx) =>
					claimDocWork(tx, owner, runner, {
						liveChannel: config.live,
						...(runner === "backup" && {
							continuity: { boundary: docLinkPromptBoundary },
						}),
					}),
				);
				if (!claim) continue;
				attempted.add(owner);
				const creditsExhausted =
					claim.kind === "turn"
						? await answerTurn(config, owner, claim)
						: await answerMail(config, owner, claim);
				if (creditsExhausted) return true;
			} catch (error) {
				attempted.add(owner);
				if (retryErrors) dispatchError = error;
				else console.warn("Doc backup dispatch failed:", failureKind(error));
			}
		}
	}
	if (dispatchError) throw dispatchError;
	return false;
}

export async function dispatchDueDocBackup(
	env: DocBackupBindings,
	items: readonly WorkDue[],
	allowBackup: boolean,
) {
	const writer = env.DATABASE_WRITER?.connectionString;
	if (!writer) return false;
	const work = Map.groupBy(
		items.filter((item) => "userId" in item),
		(item) => item.userId,
	);
	const owners = [];
	for (const [owner, timers] of work) {
		const ready = await backupOwnerTransaction(
			{ writer, live: env.LIVE_CHANNEL },
			owner,
			async (tx) => {
				// A timer may fire before the transaction that requested it can commit.
				await lockDocQueue(tx, owner);
				if (
					timers.some(
						(item) => item.kind === "claim_expiry" && item.queue === "child",
					)
				) {
					const storage = await docChildStorage.execute(tx);
					if (storage.rows[0]?.installed) await expireDocChildren(tx, owner);
				}
				if (
					timers.some(
						(item) => item.kind === "claim_expiry" && item.queue === "turn",
					)
				)
					await expireDocTurns(tx, owner);
				if (!allowBackup) return false;

				for (const timer of timers) {
					if (timer.queue === "child") continue;
					const table =
						timer.queue === "turn" ? "doc_turn" : "doc_judgment_job";
					const row = await tx
						.selectFrom(table)
						.select("id")
						.where("id", "=", timer.workId)
						.where("owner_user_id", "=", owner)
						.where((eb) =>
							timer.kind === "backup"
								? eb("state", "in", ["queued", "working"])
								: eb.val(true),
						)
						.executeTakeFirst();
					if (row) return true;
				}
				return false;
			},
		);
		if (ready) owners.push(owner);
	}
	if (!allowBackup) return false;
	if (
		items.some((item) => item.kind === "credit_retry" || item.kind === "sweep")
	)
		return dispatchClaudeBackup(env, { retryErrors: true });
	return dispatchClaudeBackup(env, {
		owners: owners.sort(),
		retryErrors: true,
	});
}

export async function dispatchDocBackup(
	env: DocBackupBindings,
	scheduled = false,
) {
	const [claude, followUp] = await Promise.allSettled([
		scheduled && env.LIVE_CHANNEL
			? requestTimers(env.LIVE_CHANNEL, [{ kind: "sweep", dueAt: Date.now() }])
			: dispatchClaudeBackup(env),
		dispatchFollowUp(env),
	]);
	if (claude.status === "rejected")
		console.warn("Doc backup dispatch failed:", failureKind(claude.reason));
	if (followUp.status === "rejected")
		console.warn(
			"Follow-up draft dispatch failed:",
			failureKind(followUp.reason),
		);
}
