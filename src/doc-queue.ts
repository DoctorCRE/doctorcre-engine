import { type RawBuilder, sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	filingDestination,
	saveFilingJudgment,
} from "./activity/filing-judgment.ts";
import {
	introductionMail,
	saveIntroductions,
	validateIntroductions,
} from "./activity/introduction-judgment.ts";
import type { JsonObject } from "./database.d.ts";
import {
	documentClauseContext,
	projectDocumentClauseContext,
} from "./deals/document-comments.ts";
import { recentDocTurns } from "./doc.ts";
import { claimedQuestionFiles } from "./doc-attachments.ts";
import { claimChildJob, docChildStorage } from "./doc-child-jobs.ts";
import {
	applyDocEmailRevision,
	docEmailContext,
	docEmailRevisionInput,
	saveDocEmailResult,
} from "./doc-email.ts";
import type { judgmentClaimSchema } from "./doc-judgment-prompt.ts";
import { withoutKnowledgeDraftContext } from "./doc-knowledge-draft.ts";
import {
	type DocWorkKind,
	type DocWorkReadiness,
	docLinkState,
	readLiveMacGrace,
	recordDocPoll,
} from "./doc-link.ts";
import { emailQuoteContext, projectEmailQuoteContext } from "./doc-mail.ts";
import {
	type DocCatalog,
	type DocChoice,
	type DocChoices,
	type DocProvider,
	docChoice,
	secondOpinionChoice,
} from "./doc-models.ts";
import {
	proposeDocPreference,
	readDocClaimPreferences,
} from "./doc-preferences.ts";
import { catchUpContext, comparisonContext } from "./doc-reads.ts";
import {
	type DocSkillUpdateKind,
	saveDocSkillUpdate,
} from "./doc-skill-updates.ts";
import {
	DocAnswerRefusal,
	type DocClaimState,
	DocVisualRefusal,
	validateDocAnswerAsync,
} from "./doc-tools.ts";
import {
	recordDocClaim,
	recordDocTurnChange,
	recordDocWorkReady,
} from "./live/doc-notices.ts";
import type { LiveChannelBinding } from "./live/session.ts";
import { backupGraceMinutes } from "./live/timers.ts";
import type { DB } from "./next-database.d.ts";

const clearClaim = { claim_id: null, claim_until: null, claim_state: null };
const clearJudgmentClaim = {
	claim_id: null,
	claim_until: null,
	claim_source_hash: null,
};
const initialClaim = {
	reads: 0,
	knowledge_reads: 0,
	sources: {},
} satisfies DocClaimState;
const unexpired = sql<boolean>`claim_until > clock_timestamp()`;
const released = sql<boolean>`coalesce(claim_state @> '{"prompt_released":true}'::jsonb, false)`;
const unreleased = sql<boolean>`coalesce(claim_state @> '{"prompt_released":false}'::jsonb, false)`;
const standingRun = sql<boolean>`coalesce(context @> '{"standing_job":true}'::jsonb, false)`;
const opinionTurn = sql<boolean>`coalesce(context ? 'second_opinion_of', false)`;
const cancelRequested = sql<boolean>`claim_state @> '{"cancel_requested":true}'::jsonb`;
const leaseEnd = sql<string>`clock_timestamp() + interval '60 seconds'`;
const claimUntilText = sql<string>`to_jsonb(claim_until) #>> '{}'`.as(
	"claim_until",
);
const sourceHash = sql`sha256(convert_to(jsonb_build_array(e.subject, e.body)::text, 'UTF8'))`;
const judgmentStorage = sql<{ installed: boolean }>`
	select to_regclass('next.doc_judgment_job') is not null as installed
`;

type ChatClaimChoice = { choice: DocChoices; run_with: DocChoice };

async function claimDocTurn(
	tx: Transaction<DB>,
	eligible: RawBuilder<boolean>,
	mac: boolean,
	model?: ChatClaimChoice,
	opinionContext?: JsonObject,
) {
	const claim_id = crypto.randomUUID();
	const comparison = comparisonContext.safeParse(opinionContext).data;
	const claimed = await tx
		.updateTable("doc_turn")
		.set({
			state: "working",
			claim_id,
			claim_until: leaseEnd,
			claim_state: {
				...initialClaim,
				...(mac && { prompt_released: false }),
				...(model && {
					provider: model.run_with.provider,
					run_with: model.run_with,
				}),
				...(comparison && { comparison: comparison.records }),
			},
		})
		.where(eligible)
		.returning([
			"id",
			"conversation_id",
			"position",
			"has_question_files",
			"owner_user_id",
			"question",
			"context",
			claimUntilText,
		])
		.executeTakeFirst();
	if (!claimed) return null;
	const {
		conversation_id,
		claim_until,
		has_question_files,
		owner_user_id,
		...turn
	} = claimed;
	const attachments =
		has_question_files && mac
			? await claimedQuestionFiles(tx, turn.id, claim_id)
			: [];
	if (has_question_files && !attachments.length) {
		await tx
			.updateTable("doc_turn")
			.set({ state: "failed", ...clearClaim })
			.where("id", "=", turn.id)
			.execute();
		recordDocTurnChange(tx, turn.id, "failed");
		await promoteWaiting(tx, owner_user_id, [conversation_id]);
		return null;
	}
	const history = opinionContext
		? []
		: await recentDocTurns(tx, conversation_id, turn.position);
	const preference_details = await readDocClaimPreferences(tx);
	const context = withoutKnowledgeDraftContext(turn.context);
	const revision = docEmailContext.safeParse(context).data;
	const emailQuote = emailQuoteContext.safeParse(context).data;
	const documentClause = documentClauseContext.safeParse(context).data;
	const input = revision
		? {
				...turn,
				context: {
					...revision,
					email_revision: await docEmailRevisionInput(
						tx,
						revision.email_revision,
					),
				},
			}
		: emailQuote
			? {
					...turn,
					context: await projectEmailQuoteContext(
						tx,
						owner_user_id,
						emailQuote,
						{ includeHref: false },
					),
				}
			: documentClause
				? {
						...turn,
						context: await projectDocumentClauseContext(tx, documentClause),
					}
				: turn;
	const opinionQuote = emailQuoteContext.safeParse(opinionContext).data;
	const opinionClause = documentClauseContext.safeParse(opinionContext).data;
	const claimedOpinionContext = opinionQuote
		? await projectEmailQuoteContext(tx, owner_user_id, opinionQuote, {
				includeHref: false,
			})
		: opinionClause
			? await projectDocumentClauseContext(tx, opinionClause)
			: opinionContext;
	recordDocTurnChange(tx, turn.id, "working");
	recordDocClaim(tx, "turn", turn.id, claim_until);
	return {
		kind: "turn" as const,
		claim_id,
		claim_until,
		conversation_id,
		turn: claimedOpinionContext
			? {
					...turn,
					context: {
						...claimedOpinionContext,
						instruction:
							"Give an independent informational answer using current reads. Do not propose or make a save.",
					},
				}
			: attachments.length
				? { ...input, attachments }
				: input,
		history,
		preference_details,
		...model,
	};
}

type JudgmentKind = z.infer<typeof judgmentClaimSchema>["kind"];
type JudgmentInput = {
	kind: JudgmentKind;
	activity_id: string;
	subject: string;
	body: string;
	destinations: z.infer<typeof filingDestination>[];
};

const judgmentInput = sql`j.kind, j.activity_id, e.subject, e.body,
	coalesce((select jsonb_agg(jsonb_build_object(
		'kind', case when deal_id is null then 'vendor' else 'deal' end,
		'id', coalesce(deal_id, vendor_id)
	) order by position) from doc_judgment_destination where job_id = j.id), '[]') as destinations`;

const mail = ["email_summary", "email_filing"] satisfies JudgmentKind[];
// Optional jobs require a capable Mac on the partner's plan. Keep suffixes in their established order.
const optionalMacWork = [
	["split", "email_split"],
	["introduction", "introduction"],
] as const satisfies readonly [string, JudgmentKind][];
const macPrefix = "mac_with_";
type MacRunner = "mac" | `${typeof macPrefix}${string}`;

export function macRunner(asked: ReadonlySet<string>): MacRunner {
	if (!asked.has("judgment")) return "mac";
	const suffix = optionalMacWork
		.filter(([, kind]) => asked.has(kind))
		.map(([name]) => name)
		.join("_and_");
	return `${macPrefix}${suffix || "judgment"}`;
}

type Owner = string | RawBuilder<string>;

export async function lockDocQueue(tx: Transaction<DB>, owner: Owner) {
	await sql`select pg_advisory_xact_lock(hashtextextended('doc queue ' || ${owner}::uuid::text, 0))`.execute(
		tx,
	);
}

async function promoteWaiting(
	tx: Transaction<DB>,
	owner: Owner,
	conversations: string[],
) {
	if (!conversations.length) return;
	const waiting = await tx
		.selectFrom("doc_turn")
		.select([
			"id",
			"question",
			"context",
			"has_question_files",
			standingRun.as("standing_run"),
		])
		.where("owner_user_id", "=", owner)
		.where("conversation_id", "in", conversations)
		.where("state", "=", "waiting")
		.execute();
	for (const {
		id,
		question,
		context,
		has_question_files,
		standing_run,
	} of waiting) {
		const answer =
			has_question_files ||
			standing_run ||
			emailQuoteContext.safeParse(withoutKnowledgeDraftContext(context))
				.success ||
			documentClauseContext.safeParse(withoutKnowledgeDraftContext(context))
				.success
				? null
				: await proposeDocPreference(tx, question);
		await tx
			.updateTable("doc_turn")
			.set(
				answer
					? { state: "answered", answer, answered_by: null }
					: { state: "queued" },
			)
			.where("id", "=", id)
			.execute();
		recordDocTurnChange(tx, id, answer ? "answered" : "queued");
	}
}

const expiredTurns = (owner: Owner) => sql<boolean>`
	owner_user_id = ${owner} and state = 'working' and not ${unexpired}
`;

export async function expireDocTurns(tx: Transaction<DB>, owner: Owner) {
	const expired = await tx
		.selectFrom("doc_turn")
		.select("id")
		.where(expiredTurns(owner))
		.limit(1)
		.executeTakeFirst();
	if (!expired) return;
	await lockDocQueue(tx, owner);
	await settleExpiredDocTurns(tx, owner);
}

async function settleExpiredDocTurns(tx: Transaction<DB>, owner: Owner) {
	const settled = await tx
		.updateTable("doc_turn")
		.set({
			state: sql`case when ${cancelRequested} then 'cancelled'
				when ${unreleased} and not has_question_files
				then 'queued' else 'failed' end`,
			...clearClaim,
		})
		.where(expiredTurns(owner))
		.returning(["id", "conversation_id", "state"])
		.execute();
	for (const { id, state } of settled) recordDocTurnChange(tx, id, state);
	await promoteWaiting(
		tx,
		owner,
		settled
			.filter(({ state }) => state !== "queued")
			.map(({ conversation_id }) => conversation_id),
	);
}

type WorkRouting = {
	choice: DocChoices;
	catalog: DocCatalog;
	run_with: DocChoice | null;
	mail: DocChoice | null;
};

type ClaimOptions = {
	readiness?: DocWorkReadiness;
	routing?: WorkRouting | undefined;
	acceptsQuestionFiles?: boolean;
	liveChannel?: LiveChannelBinding | undefined;
};

export async function claimDocWork(
	tx: Transaction<DB>,
	owner: string,
	runner: MacRunner | "backup" | "backup_mail",
	options?: ClaimOptions,
) {
	const claim = await claimWork(tx, owner, runner, options);
	return "retryAfter" in claim ? null : claim;
}

async function claimWork(
	tx: Transaction<DB>,
	owner: string,
	runner: MacRunner | "backup" | "backup_mail",
	{
		readiness,
		routing,
		acceptsQuestionFiles = false,
		liveChannel,
	}: ClaimOptions = {},
) {
	await lockDocQueue(tx, owner);
	await settleExpiredDocTurns(tx, owner);
	const opinions = new Map<
		string,
		{ run_with: DocChoice; context: JsonObject }
	>();
	if (routing && runner !== "backup" && runner !== "backup_mail") {
		const { rows } = await sql<{
			id: string;
			model: unknown;
			context: JsonObject;
		}>`
			select id, context -> 'opinion_model' as model,
				context - 'second_opinion_of' - 'opinion_model' as context
			from doc_turn
			where owner_user_id = ${owner} and state = 'queued' and ${opinionTurn}
		`.execute(tx);
		for (const row of rows) {
			const requested = docChoice.safeParse(row.model).data;
			const selected =
				requested && secondOpinionChoice(null, requested, routing.catalog);
			if (selected)
				opinions.set(row.id, { run_with: selected, context: row.context });
		}
	}
	const backup = runner === "backup" || runner === "backup_mail";
	// Read socket readiness once before the row lock. A later recovery leaves one backup answer and a 204 for the Mac.
	const grace =
		backup && liveChannel
			? await readLiveMacGrace(tx, owner, liveChannel)
			: undefined;
	const eligible = (queuedAt: RawBuilder<unknown>, kind: DocWorkKind) =>
		backup
			? sql`${queuedAt} <= statement_timestamp() - ${backupGraceMinutes} * interval '1 minute'
				or (select status from ${docLinkState(owner, kind, grace)} link) <> 'ready'`
			: sql`${readiness === undefined || readiness[kind] === "ready"}::boolean`;
	const suffixes = runner.startsWith(macPrefix)
		? runner.slice(macPrefix.length).split("_and_")
		: [];
	const kinds =
		runner === "mac" || runner === "backup"
			? []
			: [
					...mail,
					...optionalMacWork
						.filter(([name]) => suffixes.includes(name))
						.map(([, kind]) => kind),
				];
	const turnQueuedAt = sql`coalesce(requeued_at, created_at)`;
	const allowsFiles =
		acceptsQuestionFiles &&
		runner !== "backup" &&
		runner !== "backup_mail" &&
		(!routing ||
			routing.run_with?.provider === "claude" ||
			routing.run_with?.provider === "codex");
	const canClaimTurn = sql`(not has_question_files or (${allowsFiles}::boolean
		and nullif(current_setting('engine.doc_link_hash', true), '') is not null))
		and (not ${standingRun} or ${runner !== "backup" && runner !== "backup_mail"}::boolean)
		and (case when ${opinionTurn} then id = any(${[...opinions.keys()]}::uuid[])
		else (${eligible(turnQueuedAt, "chat")}) end)`;
	const mailQueuedAt = sql`created_at`;
	// Turns still run before the separate judgment storage migration.
	const {
		rows: [storage],
	} = await judgmentStorage.execute(tx);
	const mailQueue = storage?.installed
		? sql`
		union all
		select 'mail', kind, id, created_at, state, claim_id, claim_until,
			(${eligible(mailQueuedAt, "mail")}) as eligible from doc_judgment_job
		where owner_user_id = ${owner} and state in ('queued', 'working')
	`
		: sql``;
	while (true) {
		// A chat still working after settlement may have expired before this statement.
		const {
			rows: [candidate],
		} = await sql<
			| {
					queue: "turn" | "mail";
					id: string;
					state: "queued" | "working";
					claim_id: string | null;
					claim_until: string | null;
			  }
			| { queue: null; retry_after: number | null }
		>`
			with pending as (
				select 'turn' as queue, null as kind, id, created_at, state, claim_id, claim_until,
					(state = 'queued' and ${canClaimTurn}) as eligible from doc_turn
				where owner_user_id = ${owner} and state in ('queued', 'working')
				${mailQueue}
			), blocked as (
				select max(claim_until) as until from pending
				where claim_until > statement_timestamp() or (queue = 'turn' and state = 'working')
			), candidate as (
				select queue, id, state, claim_id, claim_until::text from pending
				where eligible and (queue = 'turn' or kind = any(${kinds}::text[]))
				  and (select until from blocked) is null
				order by queue <> 'turn', created_at, id
				limit 1
			)
			select queue, id, state, claim_id, claim_until, null::int as retry_after from candidate
			union all
			select null, null, null, null, null,
				case when until <= statement_timestamp() then 1
					when isfinite(until)
					then least(60, ceil(extract(epoch from until - statement_timestamp())))::int
				end
			from blocked where until is not null
		`.execute(tx);
		if (!candidate) return { retryAfter: null };
		if (candidate.queue === null) return { retryAfter: candidate.retry_after };
		if (candidate.queue === "turn" && runner === "backup_mail")
			return { retryAfter: null };

		const table = candidate.queue === "turn" ? "doc_turn" : "doc_judgment_job";
		// The guarded write needs a fresh snapshot after any wait for the row lock.
		const locked = await tx
			.selectFrom(table)
			.select("id")
			.where("id", "=", candidate.id)
			.where("owner_user_id", "=", owner)
			.forNoKeyUpdate()
			.executeTakeFirst();
		if (!locked) continue;

		const stillEligible = (condition: RawBuilder<unknown>) => sql<boolean>`
			id = ${candidate.id} and owner_user_id = ${owner}
			and state in ('queued', 'working') and state = ${candidate.state}
			and claim_id is not distinct from ${candidate.claim_id}::uuid
			and claim_until is not distinct from ${candidate.claim_until}::timestamptz
			and (claim_until is null or claim_until <= clock_timestamp())
			and (${condition})
		`;
		if (candidate.queue === "turn") {
			const opinion = opinions.get(candidate.id);
			const runWith = opinion?.run_with ?? routing?.run_with;
			const turn = await claimDocTurn(
				tx,
				stillEligible(canClaimTurn),
				runner !== "backup",
				routing && runWith
					? { choice: routing.choice, run_with: runWith }
					: undefined,
				opinion?.context,
			);
			if (turn) return turn;
			continue;
		}

		const {
			rows: [job],
		} = await sql<
			Omit<JudgmentInput, "subject" | "body"> &
				({ subject: string; body: string } | { subject: null; body: null }) & {
					claim_source_hash: Buffer;
				}
		>`
			select ${judgmentInput}, ${sourceHash} as claim_source_hash
			from doc_judgment_job j left join email e using (activity_id)
			where j.id = ${candidate.id} and j.owner_user_id = ${owner}
		`.execute(tx);
		if (!job) continue;
		const { kind, destinations, activity_id, subject, body } = job;
		const payload =
			kind === "introduction"
				? await introductionMail(tx, activity_id).then(
						(context) => context && { kind, context },
					)
				: kind === "email_filing"
					? { kind, destinations }
					: { kind };
		const valid =
			payload &&
			subject !== null &&
			(kind === "email_filing") === Boolean(destinations.length);
		const claim_id = crypto.randomUUID();
		const claimed = await tx
			.updateTable("doc_judgment_job")
			.where(stillEligible(eligible(mailQueuedAt, "mail")))
			.set(
				valid
					? {
							state: "working",
							claim_id,
							claim_until: leaseEnd,
							claim_source_hash: job.claim_source_hash,
						}
					: { state: "failed", ...clearJudgmentClaim },
			)
			.returning(claimUntilText)
			.executeTakeFirst();
		if (!valid || !claimed) continue;
		recordDocClaim(tx, "mail", candidate.id, claimed.claim_until);
		return {
			activity_id,
			subject,
			body,
			claim_id,
			...claimed,
			...payload,
			...(routing?.mail && { run_with: routing.mail }),
		};
	}
}

export async function claimMacDocWork(
	tx: Transaction<DB>,
	owner: string,
	asked: ReadonlySet<string>,
	readiness: DocWorkReadiness,
	reader?: string,
	routing?: WorkRouting,
) {
	const ordinary = await claimWork(tx, owner, macRunner(asked), {
		readiness,
		routing,
		acceptsQuestionFiles: asked.has("question_files"),
	});
	if (!("retryAfter" in ordinary)) return { work: ordinary };
	if (!reader || !asked.has("lead_children") || readiness.chat !== "ready")
		return ordinary;
	const {
		rows: [storage],
	} = await docChildStorage.execute(tx);
	if (!storage?.installed) return ordinary;
	const model = routing?.run_with && {
		choice: routing.choice,
		run_with: routing.run_with,
	};
	const child = await claimChildJob(tx, owner, reader, model || undefined);
	return child ? { work: child } : ordinary;
}

const judgmentOutcome = z.discriminatedUnion("kind", [
	z.strictObject({ kind: z.literal("answered"), result: z.unknown() }),
	z.strictObject({
		kind: z.enum(["failed", "startup_failed", "signed_out", "plan_limited"]),
	}),
]);
const text = z
	.string()
	.trim()
	.min(1)
	.refine((value) => value.isWellFormed() && !value.includes("\0"));
const quote = z
	.string()
	.min(1)
	.refine((value) => value.isWellFormed() && !value.includes("\0"));
const summaryResult = z.strictObject({
	summary: text.refine((value) => [...value].length <= 300),
	action_title: text.refine((value) => [...value].length <= 90).nullable(),
	quote,
});
const filingResult = z.strictObject({
	facts: z.array(
		z.strictObject({ destination: filingDestination, text, quote }),
	),
});

const splitResult = z.strictObject({ authored: z.array(text) });

// The sender's paragraphs must appear in the body in order; the rest of the body is the earlier text.
function splitBody(body: string, paragraphs: string[]) {
	const rest: string[] = [];
	let at = 0;
	for (const paragraph of paragraphs) {
		const start = body.indexOf(paragraph, at);
		if (start < 0) return undefined;
		rest.push(body.slice(at, start));
		at = start + paragraph.length;
	}
	rest.push(body.slice(at));
	return {
		authored: paragraphs.join("\n\n"),
		history: rest
			.map((part) => part.trim())
			.filter(Boolean)
			.join("\n\n"),
	};
}

async function validateJudgment(
	tx: Transaction<DB>,
	outcome: unknown,
	work: JudgmentInput,
) {
	const quotesEmail = (quote: string) =>
		work.body.includes(quote) || work.subject.includes(quote);
	if (work.kind === "introduction") {
		const context = await introductionMail(tx, work.activity_id);
		return context && validateIntroductions(outcome, context, quotesEmail);
	}
	if (work.kind === "email_split") {
		const result = splitResult.safeParse(outcome).data;
		return result && splitBody(work.body, result.authored);
	}
	if (work.kind === "email_summary") {
		const result = summaryResult.safeParse(outcome).data;
		return result && quotesEmail(result.quote) ? result : undefined;
	}
	const result = filingResult.safeParse(outcome).data;
	if (
		new Set(
			result?.facts
				.filter(({ destination }) => destination.kind === "deal")
				.map(({ destination }) => destination.id),
		).size > 1
	)
		return undefined;
	return result?.facts.every(
		({ destination, quote }) =>
			work.destinations.some(
				({ kind, id }) => kind === destination.kind && id === destination.id,
			) && quotesEmail(quote),
	)
		? result
		: undefined;
}

export async function finishDocJudgment(
	tx: Transaction<DB>,
	owner: string,
	claim_id: string,
	payload: unknown,
) {
	const { data: outcome } = judgmentOutcome.safeParse(payload);
	return outcome ? saveDocJudgment(tx, owner, claim_id, outcome) : 400;
}

export async function saveDocJudgment(
	tx: Transaction<DB>,
	owner: string,
	claim_id: string,
	outcome: z.infer<typeof judgmentOutcome> | { kind: "queued" },
) {
	const {
		rows: [storage],
	} = await judgmentStorage.execute(tx);
	if (!storage?.installed) return 404;
	const {
		rows: [job],
	} = await sql<
		JudgmentInput & {
			id: string;
			source_hash: string;
			message_id: string | null;
		}
	>`
		select j.id, e.message_id, 'sha256:' || encode(j.claim_source_hash, 'hex') as source_hash,
			${judgmentInput}
		from doc_judgment_job j join email e using (activity_id)
		where j.owner_user_id = ${owner} and j.claim_id = ${claim_id} and ${unexpired}
		  and (j.claim_source_hash = ${sourceHash} or ${outcome.kind} <> 'answered')
	`.execute(tx);
	if (!job) return 404;
	const result =
		outcome.kind === "answered"
			? await validateJudgment(tx, outcome.result, job)
			: null;
	if (result === undefined) {
		if (job.kind === "email_filing") await saveFilingJudgment(tx, job, []);
		return 422;
	}

	const summary = result && "summary" in result ? result : null;
	const split = result && "authored" in result ? result : null;
	if (summary)
		await sql`select pg_advisory_xact_lock(hashtextextended(${`email summary ${job.activity_id}`}, 0))`.execute(
			tx,
		);

	const { kind } = outcome;
	const blocked =
		kind === "startup_failed" ||
		kind === "signed_out" ||
		kind === "plan_limited";
	const state = blocked ? "queued" : kind;
	const saved = await tx
		.updateTable("doc_judgment_job")
		.set({
			state,
			...clearJudgmentClaim,
			result,
		})
		.where("id", "=", job.id)
		.where("claim_id", "=", claim_id)
		.where(unexpired)
		.where(sql<boolean>`(${kind} <> 'answered' or exists (
			select 1 from email e
			where e.activity_id = doc_judgment_job.activity_id and ${sourceHash} = claim_source_hash
		))`)
		.executeTakeFirst();
	if (!saved.numUpdatedRows) return 404;
	if (state === "queued") recordDocWorkReady(tx, job.id, "mail");
	if (job.kind === "email_filing" && state !== "queued")
		await saveFilingJudgment(
			tx,
			job,
			result && "facts" in result ? result.facts : [],
		);
	if (result && "introductions" in result)
		await saveIntroductions(tx, job.id, result);
	if (summary || split)
		await sql`select set_config('engine.job', 'mail_capture', true)`.execute(
			tx,
		);
	if (split)
		await tx
			.updateTable("email")
			.set(split)
			.where("activity_id", "=", job.activity_id)
			.where("authored", "is", null)
			.execute();
	if (summary) {
		await sql`
			select record_email_summary(${job.activity_id}, ${job.source_hash}, 'doc-link.email-summary.v1',
				'available', ${summary.summary}, jsonb_build_object(
					'action_title', ${summary.action_title}::text, 'quote', ${summary.quote}::text,
					'job_id', ${job.id}::uuid, 'job', 'mail_capture'
				), clock_timestamp())
			where not exists (select from email_current_summary where activity_id = ${job.activity_id})
		`.execute(tx);
	}
	if (blocked)
		await recordDocPoll(tx, owner, {
			mail: kind === "startup_failed" ? null : kind,
		});
	return 204;
}

type DocResult = {
	claim_id: string;
	provider?: DocProvider;
	resets_at?: string | null;
} & (
	| { kind: "answered"; answer: unknown; answered_by?: "backup" }
	| { kind: "backup_credit_refused" | "cancelled" }
	| { kind: "failed" | "startup_failed" | "signed_out" | "plan_limited" }
);

export async function startDocTurn(
	tx: Transaction<DB>,
	owner: string,
	claimId: string,
) {
	const saved = await tx
		.updateTable("doc_turn")
		// File approvals require prompt_released=true. A read-only prompt
		// removes the unreleased marker so its lease still expires as a failure.
		.set({
			claim_state: sql`case when ${opinionTurn} then claim_state - 'prompt_released'
				else claim_state || '{"prompt_released":true}'::jsonb end`,
		})
		.where("claim_id", "=", claimId)
		.where("owner_user_id", "=", owner)
		.where("state", "=", "working")
		.where(sql<boolean>`not ${cancelRequested}`)
		.where(
			sql<boolean>`(case when ${opinionTurn} then ${unreleased} else not ${released} end)
				and claim_until > clock_timestamp() + interval '15 seconds'`,
		)
		.executeTakeFirst();
	return saved.numUpdatedRows ? 204 : 404;
}

export async function stopDocTurn(
	tx: Transaction<DB>,
	owner: Owner,
	id: string,
) {
	const turn = await tx
		.selectFrom("doc_turn")
		.select(["state", "conversation_id"])
		.where("id", "=", id)
		.where("owner_user_id", "=", owner)
		.forNoKeyUpdate()
		.executeTakeFirst();
	if (!turn) return "not_found";
	switch (turn.state) {
		case "answered":
		case "failed":
			return "turn_finished";
		case "cancelled":
			return "ok";
		case "working": {
			const saved = await tx
				.updateTable("doc_turn")
				.set({
					claim_state: sql`claim_state || '{"cancel_requested":true}'::jsonb`,
				})
				.where("id", "=", id)
				.where("owner_user_id", "=", owner)
				.where(sql<boolean>`not ${cancelRequested}`)
				.executeTakeFirst();
			if (saved.numUpdatedRows) recordDocTurnChange(tx, id, "working");
			return "ok";
		}
	}
	await tx
		.updateTable("doc_turn")
		.set({
			state: "cancelled",
			...clearClaim,
			cancelled_while_waiting: turn.state === "waiting",
		})
		.where("id", "=", id)
		.where("owner_user_id", "=", owner)
		.execute();
	recordDocTurnChange(tx, id, "cancelled");
	if (turn.state === "queued")
		await promoteWaiting(tx, owner, [turn.conversation_id]);
	return "ok";
}

export async function saveDocProgress(
	tx: Transaction<DB>,
	owner: string,
	claimId: string,
	text: string,
) {
	const saved = await tx
		.updateTable("doc_turn")
		.set({
			claim_state: sql`case when ${cancelRequested} then claim_state
			else claim_state || jsonb_build_object('progress', jsonb_build_object(
				'text', left(${text}::text, 8000), 'step', claim_state ->> 'step'
			)) end`,
		})
		.where("owner_user_id", "=", owner)
		.where("claim_id", "=", claimId)
		.where("state", "=", "working")
		.where(unexpired)
		.returning([
			"id",
			sql<boolean>`coalesce(${cancelRequested}, false)`.as("cancel"),
		])
		.executeTakeFirst();
	if (!saved) return;
	if (!saved.cancel) recordDocTurnChange(tx, saved.id, "working");
	return { cancel: saved.cancel };
}

export async function finishDocTurn(
	tx: Transaction<DB>,
	owner: string,
	result: DocResult,
) {
	const { kind, claim_id } = result;
	await lockDocQueue(tx, owner);
	const {
		rows: [turn],
	} = await sql<{
		id: string;
		conversation_id: string;
		claim_state: DocClaimState & { run_with?: DocChoice };
		context: unknown;
		question: string;
		read_only: boolean;
		has_question_files: boolean;
		cancel_requested: boolean | null;
	}>`
		with locked as (
			select id, conversation_id, claim_state, claim_until, context, question, has_question_files from doc_turn
			where owner_user_id = ${owner} and claim_id = ${claim_id} and state = 'working'
			for update
		)
		select id, conversation_id, claim_state, context, question, has_question_files, ${cancelRequested} as cancel_requested,
			${opinionTurn} as read_only
		from locked where ${unexpired}
	`.execute(tx);
	if (!turn) return 404;
	if ((kind === "cancelled") !== Boolean(turn.cancel_requested)) return 404;
	const { provider, run_with } = turn.claim_state;
	if (kind !== "cancelled" && provider !== result.provider) return 422;

	let answer: JsonObject | RawBuilder<JsonObject> | null = null;
	let proposal: unknown;
	let update: DocSkillUpdateKind | undefined;
	if (kind === "answered") {
		const comparison = comparisonContext.safeParse(
			withoutKnowledgeDraftContext(turn.context),
		).data;
		if (comparison) turn.claim_state.comparison = comparison.records;
		try {
			const tour = catchUpContext.safeParse(turn.context).data;
			const validated = await validateDocAnswerAsync(
				tx,
				result.answer,
				turn.claim_state,
				{
					question: turn.question,
					context: turn.context,
					tourDeal: tour?.id,
					readOnly: turn.read_only,
				},
			);
			proposal = validated.proposal;
			if (!turn.read_only) {
				if (validated.kind === "clarification") update = "doc_skill_question";
				if (validated.kind === "answer" && proposal === null)
					update = "doc_skill_result";
			}
			const attributed = run_with
				? { ...validated, answered_model: run_with }
				: validated;
			answer =
				"stops" in validated
					? sql<JsonObject>`${JSON.stringify(attributed)}::jsonb ||
					jsonb_build_object('tour_saved_at', clock_timestamp())`
					: "artifact" in validated
						? sql<JsonObject>`${JSON.stringify(attributed)}::jsonb ||
							jsonb_build_object('skill_preview_saved_at', clock_timestamp())`
						: attributed;
		} catch (error) {
			if (
				error instanceof DocVisualRefusal ||
				error instanceof DocAnswerRefusal
			)
				throw error;
			return 422;
		}
	}
	const blocked =
		kind === "startup_failed" ||
		kind === "signed_out" ||
		kind === "plan_limited";
	const state =
		kind === "backup_credit_refused" ||
		(blocked &&
			!turn.read_only &&
			!turn.has_question_files &&
			!turn.claim_state.prompt_released)
			? "queued"
			: blocked
				? "failed"
				: kind;
	const answeredBy = kind === "answered" && (result.answered_by ?? provider);
	const saved = await tx
		.updateTable("doc_turn")
		.set({
			state,
			...clearClaim,
			answer,
			...(answeredBy && { answered_by: answeredBy }),
		})
		.where("id", "=", turn.id)
		.where("owner_user_id", "=", owner)
		.where(unexpired)
		.executeTakeFirst();
	if (!saved.numUpdatedRows) return 404;
	recordDocTurnChange(tx, turn.id, state);
	if (state !== "queued")
		await promoteWaiting(tx, owner, [turn.conversation_id]);
	if (state === "answered") {
		await saveDocEmailResult(tx, turn, proposal);
		const current = await applyDocEmailRevision(tx, turn, proposal);
		if (!current)
			await tx
				.updateTable("doc_turn")
				.set({
					answer: {
						kind: "answer",
						text: "The email draft changed. Reopen the card to revise its current version.",
						sources: [],
						proposal: null,
						...(run_with && { answered_model: run_with }),
					},
				})
				.where("id", "=", turn.id)
				.execute();
		if (current && update)
			await saveDocSkillUpdate(tx, update, { turn_id: turn.id, owner });
		const revisions = Object.values(turn.claim_state.sources).flatMap(
			(source) =>
				source.ref.kind === "knowledge" && "version" in source
					? [
							{
								turn_id: turn.id,
								item_id: source.ref.id,
								version: source.version,
							},
						]
					: [],
		);
		if (revisions.length)
			await tx.insertInto("doc_knowledge_revision").values(revisions).execute();
	}
	if (provider && blocked)
		await tx
			.updateTable("doc_link_provider")
			.set({
				readiness: kind === "startup_failed" ? null : kind,
				unavailable_reason: null,
				resets_at: result.resets_at ?? null,
				checked_at: sql`clock_timestamp()`,
			})
			.where("owner_user_id", "=", owner)
			.where("provider", "=", provider)
			.execute();
	else if (blocked && !provider)
		await recordDocPoll(tx, owner, {
			chat: kind === "startup_failed" ? null : kind,
		});
	return 204;
}
