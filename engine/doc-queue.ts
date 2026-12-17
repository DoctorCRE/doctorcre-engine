import { type RawBuilder, sql, type Transaction } from "kysely";
import { z } from "zod";
import type { HomeDocBinding } from "../shared/home-doc-note.ts";
import {
	type About,
	decideAutomaticFiling,
	eligibleMailLinks,
	hasFiledFacts,
	storedSelfNote,
} from "./activity/filing-evidence.ts";
import {
	askWhereToFile,
	filingDestination,
	saveFilingJudgment,
} from "./activity/filing-judgment.ts";
import {
	introductionMail,
	saveIntroductions,
	validateIntroductions,
} from "./activity/introduction-judgment.ts";
import { linkActivity, lockEmail } from "./activity/next-record.ts";
import { Refusal } from "./answer.ts";
import { attempt } from "./calendar/snapshot.ts";
import type { JsonObject } from "./database.d.ts";
import {
	documentClauseContext,
	projectDocumentClauseContext,
} from "./deals/document-comments.ts";
import { readPresentationGuidance } from "./deals/presentation/doc-context.ts";
import { claimedQuestionFiles } from "./doc-attachments.ts";
import { claimChildJob, docChildStorage } from "./doc-child-jobs.ts";
import {
	claimComposition,
	composeAnswer,
	compositionContext,
} from "./doc-compose.ts";
import {
	buildDocWorkingState,
	type DocContinuityEvidence,
	type DocObservation,
	type DocSourceRef,
	type DocWorkingState,
	docContextRefs,
	docSourceKey,
	docWorkingSource,
	hasDocSource,
	isAccountableDocSource,
	parseDocObservations,
	parseProviderSources,
	projectDocWorkingState,
	unionDocObservations,
	visibleDocSources,
} from "./doc-continuity.ts";
import {
	claimRewrite,
	expireRewrites,
	rewriteQueue,
} from "./doc-draft-rewrites.ts";
import {
	applyDocEmailRevision,
	docEmailContext,
	docEmailRevisionInput,
	newDocEmailResult,
	saveDocEmailResult,
} from "./doc-email.ts";
import { docContinuityPrefix, recentDocTurns } from "./doc-history.ts";
import {
	addressedToOthers,
	type judgmentClaimSchema,
	type MailRecipients,
} from "./doc-judgment-prompt.ts";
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
	definitionOnlyEvidence,
	type OntologyObservation,
	ontologyKey,
	saveDocOntologyPins,
} from "./doc-ontology.ts";
import {
	proposeDocPreference,
	readDocClaimPreferences,
} from "./doc-preferences.ts";
import {
	docHistoryLimit,
	docLinkPromptBoundary,
	isHomeDocTurn,
} from "./doc-prompt.ts";
import {
	boundTourAskContext,
	catchUpContext,
	comparisonContext,
} from "./doc-reads.ts";
import { hasReplyBasis } from "./doc-reply-evidence.ts";
import {
	type DocLane,
	docRunCeilings,
	reachedDocCeiling,
} from "./doc-run-ceilings.ts";
import { recordSkill } from "./doc-skill-results.ts";
import {
	type DocSkillUpdateKind,
	saveDocSkillUpdate,
} from "./doc-skill-updates.ts";
import { claimGuidance } from "./doc-task-guidance.ts";
import {
	compositionSources,
	DocAnswerRefusal,
	type DocClaimState,
	DocVisualRefusal,
	parseHomeDocResult,
	validateDocAnswerAsync,
} from "./doc-tools.ts";
import { applyHomeDocAction, type homeDocAction } from "./home-doc-action.ts";
import { lockHomeDocSource, readHomeDocSources } from "./home-doc-source.ts";
import {
	recordDocClaim,
	recordDocTurnChange,
	recordDocWorkReady,
} from "./live/doc-notices.ts";
import type { LiveChannelBinding } from "./live/session.ts";
import { backupGraceMinutes } from "./live/timers.ts";
import type { DB } from "./next-database.d.ts";
import { ACTING_USER } from "./next-save.ts";
import { readDocPublication } from "./ontology/connections.ts";
import { SaveRefusal } from "./save.ts";
import { isArguments } from "./save-door.ts";
import { weeklyContext } from "./weekly-call/composition.ts";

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
const homeTurn = sql<boolean>`coalesce(context ? 'home_note', false)`;
const homeBinding = sql<HomeDocBinding | null>`context -> 'home_note'`;
const homeNow = sql<string>`to_jsonb(statement_timestamp()) #>> '{}'`;
const cancelRequested = sql<boolean>`claim_state @> '{"cancel_requested":true}'::jsonb`;
const leaseEnd = sql<string>`clock_timestamp() + interval '60 seconds'`;
// UUIDv7 preserves the database start time across renewals without counting time in the queue.
const claimStart = sql`uuid_extract_timestamp(claim_id)`;
const runDeadline = (lane: DocWorkKind) =>
	sql`${claimStart} + make_interval(secs => ${docRunCeilings[lane].runCeilingSeconds})`;
const claimUntilText = sql<string>`to_jsonb(claim_until) #>> '{}'`.as(
	"claim_until",
);
const sourceHash = sql`sha256(convert_to(jsonb_build_array(e.subject, e.body)::text, 'UTF8'))`;
const judgmentStorage = sql<{ installed: boolean }>`
	select to_regclass('next.doc_judgment_job') is not null as installed
`;

type ChatClaimChoice = { choice: DocChoices; run_with: DocChoice };
type NativeProvider = "claude" | "codex";
type DocHistory = Awaited<ReturnType<typeof recentDocTurns>>;
function omitDebriefLines(history: DocHistory) {
	for (const turn of history) {
		const proposal = turn.answer.proposal;
		if (isArguments(proposal) && proposal.kind === "debrief")
			turn.answer = { ...turn.answer, proposal: null };
	}
}

/** @public */
export type DocContinuityDispatch = {
	working_state: DocWorkingState | null;
	stale_refs: string[];
} & (
	| { mode: "fresh"; history: DocHistory; ephemeral?: true }
	| {
			mode: "resume" | "fork";
			native_session_id: string;
			delta_turns: DocHistory;
			fallback_history: DocHistory;
			history?: never;
	  }
);
type LegacyDispatch = {
	history: DocHistory;
	mode?: never;
	working_state?: never;
	stale_refs?: never;
};

type Reuse = {
	mode: "resume" | "fork";
	conversation_id: string;
	native_session_id: string;
};

export type DocTurnClaimState = DocClaimState & {
	run_with?: DocChoice;
	continuity?: {
		legacy?: true;
		working_state: DocWorkingState | null;
		stale_refs: string[];
		required_refs: string[];
		selection?: DocSourceRef;
		inherited: DocObservation[];
		evidence: DocContinuityEvidence;
		native?: {
			provider: NativeProvider;
			link_hash: string;
			prompt_boundary: string;
			reuse?: Reuse;
			fallback_sources: DocObservation[];
		};
	};
};

type ClaimTurn = {
	id: string;
	conversation_id: string;
	owner_user_id: string;
	has_question_files: boolean;
	context: unknown;
};
type TurnRunner = {
	writer?: string | undefined;
	mac: boolean;
	continuity: boolean;
	boundary: string;
};

const continuityStorage = sql<{ installed: boolean }>`
	select to_regclass('next.doc_provider_thread') is not null as installed
`;
const linkHash = sql<
	string | null
>`nullif(current_setting('engine.doc_link_hash', true), '')`;
const nativeSessionId = z
	.string()
	.min(1)
	.max(256)
	.regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);

async function getProviderThread(
	tx: Transaction<DB>,
	owner: Owner,
	conversation: string,
	provider: NativeProvider,
) {
	return tx
		.selectFrom("doc_provider_thread")
		.select([
			"native_session_id",
			"last_synced_turn_id",
			"link_credential_hash",
			"prompt_boundary",
			"observed_sources",
			sql<boolean>`expires_at > clock_timestamp()`.as("unexpired"),
		])
		.where("conversation_id", "=", conversation)
		.where("owner_user_id", "=", owner)
		.where("provider", "=", provider)
		.executeTakeFirst();
}

async function deleteProviderThread(
	tx: Transaction<DB>,
	owner: Owner,
	conversation: string,
	provider: NativeProvider,
	nativeSession?: string,
) {
	let remove = tx
		.deleteFrom("doc_provider_thread")
		.where("conversation_id", "=", conversation)
		.where("owner_user_id", "=", owner)
		.where("provider", "=", provider);
	if (nativeSession !== undefined)
		remove = remove.where("native_session_id", "=", nativeSession);
	await remove.execute();
}

export async function discardDocReuse(
	tx: Transaction<DB>,
	owner: Owner,
	state: DocTurnClaimState | null,
	unusableParent = false,
) {
	const native = state?.continuity?.native;
	const reuse = native?.reuse;
	if (reuse && (reuse.mode === "resume" || unusableParent))
		await deleteProviderThread(
			tx,
			owner,
			reuse.conversation_id,
			native.provider,
			reuse.native_session_id,
		);
}

export async function readClaimContextAccess(
	tx: Transaction<DB>,
	owner: string,
	context: unknown,
) {
	const refs = docContextRefs(context);
	const compared = comparisonContext.safeParse(context).data;
	const record = compared ? undefined : refs?.[0];
	const visible = await visibleDocSources(tx, owner, refs ?? []);
	const visibleContext =
		refs?.filter((source) => hasDocSource(visible, source)) ?? [];
	const unavailable =
		refs && visibleContext.length !== refs.length
			? {
					kind: compared?.kind ?? record?.kind ?? "record",
					unavailable: true as const,
				}
			: null;
	return {
		record,
		visibleContext,
		unavailable,
		complete: refs !== null && unavailable === null,
	};
}

async function planDocContinuity(
	tx: Transaction<DB>,
	turn: ClaimTurn,
	runner: TurnRunner,
	provider: DocProvider | undefined,
	opinion: boolean,
	{
		record,
		visibleContext,
		complete: contextComplete,
	}: Awaited<ReturnType<typeof readClaimContextAccess>>,
): Promise<{
	dispatch: DocContinuityDispatch;
	continuity: NonNullable<DocTurnClaimState["continuity"]>;
}> {
	const { owner_user_id: owner, conversation_id } = turn;
	const prefix = opinion ? null : await docContinuityPrefix(tx, owner, turn);
	const { turns = [], parent_id, complete } = prefix ?? {};
	const window = turns.slice(-docHistoryLimit);
	const pairs = (items: typeof turns) =>
		items.map(({ question, answer }) => ({ question, answer }));
	const history = pairs(window);
	const projection = runner.continuity
		? await projectDocWorkingState(
				tx,
				owner,
				turns.findLast(({ working_state }) => working_state != null)
					?.working_state,
				visibleContext,
			)
		: { working_state: null, stale_refs: [], required_refs: [] };
	const { working_state, stale_refs, required_refs } = projection;
	const claim = { working_state, stale_refs };
	const projectedRefs: DocObservation[] = working_state
		? [
				...working_state.active_entities.map(({ kind, id }) => ({ kind, id })),
				...working_state.hypotheses.map(({ kind, id }) => ({ kind, id })),
				...working_state.pending_decisions.flatMap(({ kind, key }) =>
					kind === "draft" ? [{ kind: "doc_email_draft", id: key }] : [],
				),
				...working_state.verified_refs.map(({ kind, id, revision }) => ({
					kind,
					id,
					...("version" in revision && { version: revision.version }),
				})),
			]
		: [];
	const freshSources = unionDocObservations(
		...window.map(({ observed }) => observed ?? []),
		projectedRefs,
	);
	const continuity: NonNullable<DocTurnClaimState["continuity"]> = {
		...claim,
		...(!runner.continuity && { legacy: true }),
		required_refs,
		inherited: freshSources,
		evidence: {
			covered_reads: 0,
			verified: [],
			observed: visibleContext,
			...(!contextComplete && {
				incomplete: true,
			}),
		},
	};
	if (
		record &&
		visibleContext.some((item) => docSourceKey(item) === docSourceKey(record))
	) {
		const { kind, id } = docWorkingSource(record);
		if (kind === "deal" || kind === "party")
			continuity.selection = { kind, id };
	}
	const standing = z
		.object({ standing_job: z.literal(true) })
		.safeParse(turn.context).success;
	// A previous Link can still use fresh history and current read checks without resuming a cached prompt.
	const isolated =
		opinion ||
		standing ||
		turn.has_question_files ||
		runner.boundary !== docLinkPromptBoundary;
	const fresh = {
		dispatch: {
			...claim,
			mode: "fresh" as const,
			history,
			...(isolated && { ephemeral: true as const }),
		},
		continuity,
	};
	if (
		!runner.continuity ||
		!runner.mac ||
		isolated ||
		(provider !== "claude" && provider !== "codex")
	)
		return fresh;

	const {
		rows: [link],
	} = await sql<{ hash: string | null }>`select ${linkHash} as hash`.execute(
		tx,
	);
	if (!link?.hash) return fresh;
	const native: NonNullable<typeof continuity.native> = {
		provider,
		link_hash: link.hash,
		prompt_boundary: runner.boundary,
		fallback_sources: freshSources,
	};
	continuity.native = native;
	const own = await getProviderThread(tx, owner, conversation_id, provider);
	const prior = turns.at(-1);
	const parent =
		!own && parent_id && complete && prefix?.last_answered_by === provider
			? await getProviderThread(tx, owner, parent_id, provider)
			: undefined;
	const candidate = own ?? parent;
	if (!candidate) return fresh;
	const candidateChat = own ? conversation_id : parent_id;
	if (!candidateChat) return fresh;
	const cursor = turns.findIndex(
		({ id, conversation_id }) =>
			id === candidate.last_synced_turn_id && conversation_id === candidateChat,
	);
	const sources = parseProviderSources(candidate.observed_sources);
	const sourceVisibility =
		sources && (await visibleDocSources(tx, owner, sources));
	const sourceKeys = new Set(sources?.map(docSourceKey));
	const cursorSources = turns[cursor]?.observed;
	const invalid =
		!candidate.unexpired ||
		prefix?.reply_basis_turns.has(candidate.last_synced_turn_id) ||
		candidate.link_credential_hash !== native.link_hash ||
		candidate.prompt_boundary !== native.prompt_boundary ||
		!nativeSessionId.safeParse(candidate.native_session_id).success ||
		!sources ||
		!sourceVisibility ||
		!sources.every((source) => hasDocSource(sourceVisibility, source)) ||
		(cursorSources &&
			!cursorSources.every((source) => sourceKeys.has(docSourceKey(source))));
	if (
		invalid ||
		(own &&
			(cursor < 0 || !complete || turns.length - cursor - 1 > docHistoryLimit))
	) {
		await deleteProviderThread(tx, owner, candidateChat, provider);
		return fresh;
	}
	if (
		prefix?.last_answered_by !== provider ||
		continuity.evidence.incomplete ||
		cursor < 0 ||
		(parent && prior?.id !== candidate.last_synced_turn_id)
	)
		return fresh;

	const mode = own ? "resume" : "fork";
	native.reuse = {
		mode,
		conversation_id: candidateChat,
		native_session_id: candidate.native_session_id,
	};
	const delta = turns.slice(cursor + 1);
	continuity.inherited = unionDocObservations(
		sources,
		...delta.map(({ observed }) => observed ?? []),
		projectedRefs,
	);
	return {
		dispatch: {
			...claim,
			mode,
			native_session_id: native.reuse.native_session_id,
			delta_turns: pairs(delta),
			fallback_history: history,
		},
		continuity,
	};
}

type HomeTurnRef = { id: string; conversation_id: string };
type HomeDocSource = Awaited<ReturnType<typeof lockHomeDocSource>>;
type HomeActionKind = z.infer<typeof homeDocAction>["kind"];

async function homeDocExchange(
	tx: Transaction<DB>,
	owner: string,
	turn: HomeTurnRef,
) {
	const { rows } = await sql<{
		instruction: string;
		asked_on: string;
		question: string | null;
		previous: string | null;
	}>`
		with recursive exchange as (
			select id, position, created_at, question, answer, context -> 'home_note' as binding
			from doc_turn where id = ${turn.id} and owner_user_id = ${owner}
			union all
			select p.id, p.position, p.created_at, p.question, p.answer, p.context -> 'home_note'
			from exchange e join doc_turn p on p.owner_user_id = ${owner}
				and p.conversation_id = ${turn.conversation_id} and p.position < e.position
				and p.id::text = e.binding ->> 'previous_turn_id'
				and p.context #>> '{home_note,version}' = e.binding ->> 'version'
		)
		select question as instruction, (created_at at time zone 'America/Chicago')::date::text as asked_on,
			case when answer ->> 'kind' = 'clarification' then answer ->> 'text' end as question,
			binding ->> 'previous_turn_id' as previous
		from exchange order by position
	`.execute(tx);
	const [first] = rows;
	if (!first || first.previous !== null) return null;
	return rows.map(({ instruction, asked_on, question }) => ({
		instruction,
		asked_on,
		...(question && { question }),
	}));
}

async function liveHomeEvidence(
	tx: Transaction<DB>,
	turn: HomeTurnRef & { owner_user_id: string; position: number; now: string },
) {
	if (turn.position === 1) return;
	const {
		rows: [prior],
	} = await sql<{
		id: string;
		state: string;
		binding: Pick<HomeDocBinding, "target" | "version"> | null;
	}>`
		select id, state, coalesce(answer -> 'home_effect', context -> 'home_note') binding
		from doc_turn where owner_user_id = ${turn.owner_user_id} and conversation_id = ${turn.conversation_id}
			and position < ${turn.position}
			and (context ? 'home_note' or (state = 'answered' and not coalesce(context ? 'second_opinion_of', false)))
		order by position desc limit 1
	`.execute(tx);
	if (!prior?.binding || prior.state === "cancelled") return;
	const [source] = await readHomeDocSources(
		tx,
		[prior.binding.target],
		turn.now,
	);
	if (!source || source.binding.version !== prior.binding.version) return;
	const exchange = await homeDocExchange(tx, turn.owner_user_id, {
		id: prior.id,
		conversation_id: turn.conversation_id,
	});
	if (!exchange) return;
	const { target, evidence } = homeDocEvidence(source);
	return { target, evidence, exchange };
}

async function priorDirection(
	tx: Transaction<DB>,
	owner: string,
	version: string,
) {
	const {
		rows: [row],
	} = await sql<{ text: string }>`
		select coalesce(answer #>> '{home_effect,action,text}', answer #>> '{home_effect,action,what}') as text
		from doc_turn where owner_user_id = ${owner} and answer #>> '{home_effect,version}' = ${version}
			and answer #>> '{home_effect,action,kind}' in ('context','reframe')
		order by answered_at desc limit 1
	`.execute(tx);
	return row?.text;
}

function homeDocEvidence(
	source: NonNullable<Awaited<ReturnType<typeof readHomeDocSources>>[number]>,
) {
	const { target, subject, thread_id } = source.binding;
	const allowed_actions: HomeActionKind[] = [];
	if (target.kind === "step") allowed_actions.push("step");
	if (source.proposal === "next_step") allowed_actions.push("reframe");
	if (target.kind === "proposal") allowed_actions.push("dismiss");
	if (target.kind !== "watch" && target.kind !== "reply_draft")
		allowed_actions.push("defer");
	if (source.decision || (thread_id && target.kind !== "watch"))
		allowed_actions.push("watch");
	if (source.watch && source.watch.state !== "paused")
		allowed_actions.push("pause");
	if (
		subject &&
		(subject.kind === "deal" ||
			subject.kind === "lead" ||
			subject.kind === "client")
	)
		allowed_actions.push("note");
	if (target.kind !== "proposal" || source.proposal !== "next_step")
		allowed_actions.push("context");
	return {
		target: { kind: target.kind, subject: subject?.kind ?? null },
		allowed_actions,
		evidence: {
			text: source.text,
			due_on: source.due_on,
			hold_until: source.hold_until,
			...(source.mail && {
				message: {
					subject: source.mail.subject,
					authored: source.mail.authored,
				},
			}),
			...(source.current &&
				target.kind !== "step" && { current_step: source.current.what }),
		},
	};
}

const homeAnswerFields = { sources: [], proposal: null };
const homeSourceChanged = {
	...homeAnswerFields,
	kind: "refusal",
	text: "This changed before Doc could act. Open Ask Doc to review your note.",
};

async function claimDocTurn(
	tx: Transaction<DB>,
	eligible: RawBuilder<boolean>,
	runner: TurnRunner,
	model?: ChatClaimChoice,
	opinionContext?: JsonObject,
) {
	const { mac } = runner;
	const comparison = comparisonContext.safeParse(opinionContext).data;
	const claimed = await tx
		.updateTable("doc_turn")
		.set({
			state: "working",
			claim_id: sql<string>`uuidv7()`,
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
			homeBinding.as("home_note"),
			homeNow.as("now"),
			sql<{ asked_on: string; today: string }>`json_build_object(
				'asked_on', (created_at at time zone 'America/Chicago')::date,
				'today', (now() at time zone 'America/Chicago')::date
			)`.as("calendar"),
			sql<string>`claim_id`.as("claim_id"),
			claimUntilText,
		])
		.executeTakeFirst();
	if (!claimed) return null;
	const {
		conversation_id,
		claim_id,
		claim_until,
		has_question_files,
		owner_user_id,
		calendar,
		home_note,
		now,
		...turn
	} = claimed;
	const composition =
		compositionContext.safeParse(turn.context).data ??
		weeklyContext.safeParse(turn.context).data;
	if (composition) {
		const packet =
			runner.writer && model && !has_question_files
				? await claimComposition(
						tx,
						compositionSources,
						runner.writer,
						owner_user_id,
						composition,
						turn.question,
					)
				: null;
		if (!packet || packet instanceof Refusal || !model) {
			await tx
				.updateTable("doc_turn")
				.set({ state: "failed", ...clearClaim })
				.where("id", "=", turn.id)
				.execute();
			recordDocTurnChange(tx, turn.id, "failed");
			await promoteWaiting(tx, owner_user_id, [conversation_id]);
			return null;
		}
		await tx
			.updateTable("doc_turn")
			.set({
				claim_state: sql`claim_state || ${JSON.stringify(packet.state)}::jsonb`,
			})
			.where("id", "=", turn.id)
			.execute();
		recordDocTurnChange(tx, turn.id, "working");
		recordDocClaim(tx, "turn", turn.id, claim_until);
		return {
			kind: "turn" as const,
			claim_id,
			claim_until,
			run_with: model.run_with,
			writing: packet.writing,
		};
	}
	if (isHomeDocTurn(turn.context)) {
		const exchange =
			home_note && !has_question_files
				? await homeDocExchange(tx, owner_user_id, claimed)
				: null;
		let source: HomeDocSource | undefined;
		try {
			if (home_note && exchange)
				source = await lockHomeDocSource(tx, home_note, now);
		} catch (error) {
			if (!(error instanceof SaveRefusal)) throw error;
		}
		if (!source || !exchange) {
			const state = exchange ? "answered" : "failed";
			await tx
				.updateTable("doc_turn")
				.set({
					state,
					answer: exchange ? homeSourceChanged : null,
					answered_by: null,
					...clearClaim,
				})
				.where("id", "=", turn.id)
				.execute();
			recordDocTurnChange(tx, turn.id, state);
			await promoteWaiting(tx, owner_user_id, [conversation_id]);
			return null;
		}
		recordDocTurnChange(tx, turn.id, "working");
		recordDocClaim(tx, "turn", turn.id, claim_until);
		const dispatch: LegacyDispatch = { history: [] };
		return {
			kind: "turn" as const,
			calendar,
			claim_id,
			claim_until,
			conversation_id,
			turn: {
				...turn,
				context: {
					home_note: {
						...homeDocEvidence(source),
						exchange,
						direction: await priorDirection(
							tx,
							owner_user_id,
							source.binding.version,
						),
					},
				},
			},
			preference_details: [],
			standing_guidance: undefined,
			task_guidance: undefined,
			ontology_publication: undefined,
			...model,
			...dispatch,
		};
	}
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
	const context = withoutKnowledgeDraftContext(turn.context);
	const publication = recordSkill.safeParse(context).success
		? undefined
		: await attempt(tx, () => readDocPublication(tx));
	const ontology_publication = publication?.paths.length
		? publication
		: undefined;
	if (ontology_publication)
		await tx
			.updateTable("doc_turn")
			.set({
				claim_state: sql`claim_state || jsonb_build_object('ontology_publication', ${JSON.stringify(ontology_publication)}::jsonb)`,
			})
			.where("id", "=", turn.id)
			.execute();
	const preference_details = await readDocClaimPreferences(tx);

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
	const modelTurn = claimedOpinionContext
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
			: input;
	let dispatch: DocContinuityDispatch | LegacyDispatch;
	const {
		rows: [storage],
	} = await continuityStorage.execute(tx);
	const hasContinuityPlan = storage?.installed && (runner.continuity || model);
	const claimContext = opinionContext ?? context;
	const legacyDeal =
		!storage?.installed &&
		docContextRefs(claimContext)?.some(({ kind }) => kind === "deal");
	// Tour stops carry saved prose even on legacy claims without a catalog.
	const access =
		hasContinuityPlan ||
		legacyDeal ||
		boundTourAskContext.safeParse(claimContext).success
			? await readClaimContextAccess(tx, owner_user_id, claimContext)
			: null;
	if (access && hasContinuityPlan) {
		const { dispatch: projected, continuity } = await planDocContinuity(
			tx,
			claimed,
			runner,
			model?.run_with.provider,
			Boolean(opinionContext),
			access,
		);
		dispatch = runner.continuity
			? projected
			: { history: projected.history ?? projected.fallback_history };
		await tx
			.updateTable("doc_turn")
			.set({
				claim_state: sql`claim_state || jsonb_build_object('continuity', ${JSON.stringify(continuity)}::jsonb)`,
			})
			.where("id", "=", turn.id)
			.execute();
	} else if (opinionContext) {
		dispatch = { history: [] };
	} else if (storage?.installed) {
		const { turns } = await docContinuityPrefix(tx, owner_user_id, claimed);
		dispatch = {
			history: turns
				.slice(-docHistoryLimit)
				.map(({ question, answer }) => ({ question, answer })),
		};
	} else {
		dispatch = {
			history: access?.unavailable
				? []
				: await recentDocTurns(
						tx,
						owner_user_id,
						conversation_id,
						turn.position,
					),
		};
	}
	if (dispatch.history) omitDebriefLines(dispatch.history);
	else {
		omitDebriefLines(dispatch.delta_turns);
		omitDebriefLines(dispatch.fallback_history);
	}
	const clause = documentClause ?? opinionClause;
	const unavailable =
		access?.unavailable &&
		!emailQuote &&
		!opinionQuote &&
		(!clause ||
			!access.visibleContext.some(
				({ kind, id }) => kind === "deal" && id === clause.id,
			));
	const { packet, digest, observed_knowledge } = await claimGuidance(
		tx,
		unavailable ? null : claimContext,
	);
	const guidance_revisions = [
		...(packet.standing_guidance ?? []),
		...(packet.task_guidance?.guidance ?? []),
	].map(({ item_id, version }) => ({ item_id, version }));
	if (packet.task_guidance || guidance_revisions.length)
		await tx
			.updateTable("doc_turn")
			.set({
				claim_state: sql`claim_state || ${JSON.stringify({ guidance_digest: digest, guidance_revisions, observed_knowledge })}::jsonb`,
			})
			.where("id", "=", turn.id)
			.execute();
	const claimSkill = recordSkill.safeParse(claimContext).data;
	const presentation_guidance =
		!unavailable &&
		claimSkill?.kind === "deal" &&
		claimSkill.skill === "presentation"
			? await readPresentationGuidance({
					dealId: claimSkill.id,
					partnerId: owner_user_id,
					effectiveOn: calendar.today,
				})
			: [];
	const home =
		opinionContext || unavailable
			? undefined
			: await liveHomeEvidence(tx, claimed);
	recordDocTurnChange(tx, turn.id, "working");
	recordDocClaim(tx, "turn", turn.id, claim_until);
	return {
		kind: "turn" as const,
		...(opinionContext && { read_only: true as const }),
		calendar,
		claim_id,
		claim_until,
		conversation_id,
		turn: unavailable
			? { ...modelTurn, context: access.unavailable }
			: home
				? {
						...modelTurn,
						context: {
							...(isArguments(modelTurn.context) ? modelTurn.context : {}),
							home_evidence: home,
						},
					}
				: modelTurn,
		preference_details,
		...packet,
		...(presentation_guidance.length > 0 && { presentation_guidance }),
		...(ontology_publication && { ontology_publication }),
		...model,
		...dispatch,
	};
}

/** @public */
export type DocTurnClaim = Extract<
	Awaited<ReturnType<typeof claimDocTurn>>,
	{ turn: unknown }
>;

type JudgmentKind = z.infer<typeof judgmentClaimSchema>["kind"];
type JudgmentInput = {
	kind: JudgmentKind;
	activity_id: string;
	subject: string;
	body: string;
	destinations: z.infer<typeof filingDestination>[];
	recipients: MailRecipients;
};

const judgmentInput = sql`j.kind, j.activity_id, e.subject, e.body,
	coalesce((select jsonb_agg(jsonb_build_object(
		'kind', case when deal_id is null then 'vendor' else 'deal' end,
		'id', coalesce(deal_id, vendor_id)
	) order by position) from doc_judgment_destination where job_id = j.id), '[]') as destinations,
	(select jsonb_build_object(
		'partner_cc_only', coalesce(bool_or(r.partner) filter (where r.kind = 'cc'), false)
			and not coalesce(bool_or(r.partner) filter (where r.kind = 'to'), false),
		'to_count', count(*) filter (where r.kind = 'to'),
		'sender_is_other_partner', exists (
			select from party_email pe join app_user u on u.id = pe.party_id
			where pe.address = e.sender and u.is_account_partner and u.id <> j.owner_user_id
		)
	) from (
		select er.kind, exists (
			select from party_email pe where pe.party_id = j.owner_user_id and pe.address = er.address
		) as partner
		from email_recipient er where er.activity_id = j.activity_id
	) r) as recipients`;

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
	const expired = await tx
		.selectFrom("doc_turn")
		.select(["id", sql<DocTurnClaimState | null>`claim_state`.as("claim")])
		.where(expiredTurns(owner))
		.forUpdate()
		.execute();
	if (!expired.length) return;
	for (const { claim } of expired) await discardDocReuse(tx, owner, claim);
	const settled = await tx
		.updateTable("doc_turn")
		.set({
			state: sql`case when ${cancelRequested} then 'cancelled'
				when claim_until = ${runDeadline("chat")} then 'failed'
				when ${unreleased} and not has_question_files
				then 'queued' else 'failed' end`,
			...clearClaim,
		})
		.where(
			"id",
			"in",
			expired.map(({ id }) => id),
		)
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
	writer?: string | undefined;
	choice: DocChoices;
	catalog: DocCatalog;
	run_with: DocChoice | null;
	mail: DocChoice | null;
};

type LaneRequest = Exclude<DocLane, "background"> | "any";
type ClaimOptions = {
	lane?: LaneRequest | undefined;
	readiness?: DocWorkReadiness;
	routing?: WorkRouting | undefined;
	acceptsQuestionFiles?: boolean;
	liveChannel?: LiveChannelBinding | undefined;
	continuity?: { boundary: string } | undefined;
	acceptsHomeNotes?: boolean;
};

export async function claimDocWork(
	tx: Transaction<DB>,
	owner: string,
	runner: MacRunner | "backup" | "backup_mail",
	options?: ClaimOptions,
) {
	const claim = await claimWork(tx, owner, runner, options);
	return "retryAfter" in claim ||
		claim.kind === "draft_rewrite" ||
		"writing" in claim
		? null
		: claim;
}

async function claimWork(
	tx: Transaction<DB>,
	owner: string,
	runner: MacRunner | "backup" | "backup_mail",
	{
		lane,
		readiness,
		routing,
		acceptsQuestionFiles = false,
		liveChannel,
		continuity,
		acceptsHomeNotes = false,
	}: ClaimOptions = {},
	rewrite?: {
		choice: DocChoice;
		reader: string | undefined;
		writing: string | undefined;
		composition: boolean;
	},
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
		and (not coalesce(context ? 'email_workbench',false) or ${!!rewrite?.composition}::boolean)
		and (not ${homeTurn} or (${acceptsHomeNotes || runner === "backup"}::boolean and not ${opinionTurn}))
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
	const requested =
		lane === "mail"
			? sql`queue = 'mail'`
			: lane === "chat"
				? sql`queue <> 'mail'`
				: sql`true`;
	while (true) {
		// A chat still working after settlement may have expired before this statement.
		const {
			rows: [candidate],
		} = await sql<
			| {
					queue: "turn" | "mail" | "rewrite";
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
				union all
				${rewriteQueue(owner, !!rewrite, !!rewrite?.writing)}
				${mailQueue}
			), expired_rewrites as (
				${expireRewrites(tx, owner)}
			), blocked as (
				select queue = 'mail' as mail, max(claim_until) as until from pending
				where (${requested}) and (claim_until > statement_timestamp() or (queue = 'turn' and state = 'working'))
				group by (queue = 'mail')
			), candidate as (
				select queue, id, state, claim_id, claim_until::text from pending
				where eligible and (queue <> 'mail' or kind = any(${kinds}::text[]))
				  and (${requested})
				  and not exists (select from blocked where ${lane === undefined}::boolean or mail = (queue = 'mail'))
				order by queue <> 'turn', queue = 'mail', created_at, id
				limit 1
			)
			select queue, id, state, claim_id, claim_until, null::int as retry_after from candidate
			union all
			select null, null, null, null, null,
				case when until <= statement_timestamp() then 1
					when isfinite(until)
					then least(60, ceil(extract(epoch from until - statement_timestamp())))::int
				end
			from (select min(until) as until from blocked) busy
			where until is not null and not exists (select from candidate)
		`.execute(tx);
		if (!candidate) return { retryAfter: null };
		if (candidate.queue === null) return { retryAfter: candidate.retry_after };
		if (candidate.queue === "turn" && runner === "backup_mail")
			return { retryAfter: null };

		if (candidate.queue === "rewrite" && rewrite) {
			const work = await claimRewrite(
				tx,
				candidate.id,
				rewrite.choice,
				rewrite.reader,
				rewrite.writing,
			);
			if (work) return work;
			continue;
		}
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
				{
					mac: runner !== "backup",
					writer: rewrite?.writing,
					continuity: continuity !== undefined,
					boundary: continuity?.boundary ?? docLinkPromptBoundary,
				},
				routing && runWith
					? { choice: routing.choice, run_with: runWith }
					: undefined,
				opinion?.context,
			);
			if (turn) return turn;
			continue;
		}

		if (candidate.state === "working") {
			const failed = await failJudgment(
				tx,
				stillEligible(sql`claim_until = ${runDeadline("mail")}`),
			);
			if (failed) continue;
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
		const { kind, destinations, recipients, activity_id, subject, body } = job;
		const payload =
			kind === "introduction"
				? await introductionMail(tx, activity_id).then(
						(context) => context && { kind, context },
					)
				: kind === "email_filing"
					? { kind, destinations }
					: kind === "email_summary"
						? { kind, recipients }
						: { kind };
		const valid =
			payload &&
			subject !== null &&
			(kind === "email_filing") === Boolean(destinations.length);

		const claimed = await tx
			.updateTable("doc_judgment_job")
			.where(stillEligible(eligible(mailQueuedAt, "mail")))
			.set(
				valid
					? {
							state: "working",
							claim_id: sql<string>`uuidv7()`,
							claim_until: leaseEnd,
							claim_source_hash: job.claim_source_hash,
						}
					: { state: "failed", ...clearJudgmentClaim },
			)
			.returning([sql<string>`claim_id`.as("claim_id"), claimUntilText])
			.executeTakeFirst();
		if (!valid || !claimed) continue;
		recordDocClaim(tx, "mail", candidate.id, claimed.claim_until);
		return {
			activity_id,
			subject,
			body,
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
	boundary: string | undefined,
	reader?: string,
	routing?: WorkRouting,
	lane?: LaneRequest,
) {
	const ordinary = await claimWork(
		tx,
		owner,
		macRunner(asked),
		{
			lane,
			readiness,
			routing,
			acceptsQuestionFiles: asked.has("question_files"),
			acceptsHomeNotes:
				asked.has("home_notes") && !!boundary && !!routing?.run_with,
			continuity:
				boundary && asked.has("continuity") ? { boundary } : undefined,
		},
		asked.has("draft_rewrite") &&
			readiness.chat === "ready" &&
			routing?.run_with &&
			routing.run_with.provider === routing.choice.first.provider
			? {
					choice: routing.run_with,
					reader,
					writing: asked.has("email_writing") ? routing.writer : undefined,
					composition:
						!!routing.writer &&
						asked.has("email_writing") &&
						asked.has("email_composition"),
				}
			: undefined,
	);
	if (!("retryAfter" in ordinary)) return { work: ordinary };
	if (
		(lane !== undefined && lane !== "any") ||
		!reader ||
		!asked.has("lead_children") ||
		readiness.chat !== "ready"
	)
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

export async function renewableMacClaim(
	tx: Transaction<DB>,
	owner: string,
	work: { kind: string; claim_id: string },
) {
	const { kind } = work;
	const isolatedJob = kind === "draft_rewrite" || kind === "lead_child";
	const lane = kind === "turn" || isolatedJob ? "chat" : "mail";
	// The rewrite and child queues issue random IDs. Stamp them before the claim leaves this transaction.
	const stamp = isolatedJob
		? await tx
				.updateTable(
					kind === "draft_rewrite" ? "doc_draft_rewrite" : "doc_child_job",
				)
				.set({ claim_id: sql<string>`uuidv7()` })
				.where("owner_user_id", "=", owner)
				.where("claim_id", "=", work.claim_id)
				.returning("claim_id")
				.executeTakeFirstOrThrow()
		: undefined;
	return {
		...work,
		...stamp,
		...(kind !== "lead_child" && { lane }),
		run_ceiling_seconds: docRunCeilings[lane].runCeilingSeconds,
	};
}

const claimTables = {
	chat: "doc_turn",
	mail: "doc_judgment_job",
	draft_rewrite: "doc_draft_rewrite",
	lead_child: "doc_child_job",
} as const;

export async function renewDocClaim(
	tx: Transaction<DB>,
	owner: string,
	queue: keyof typeof claimTables,
	claim_id: string,
	spent_cents: number,
) {
	const lane = queue === "mail" ? "mail" : "chat";
	const table = claimTables[queue];
	const lost = { error: "claim_lost" } as const;
	await lockDocQueue(tx, owner);
	const deadline = runDeadline(lane);
	const row = await tx
		.selectFrom(table)
		.select([
			"id",
			sql<number>`extract(epoch from clock_timestamp() - ${claimStart})::float8`.as(
				"elapsed",
			),
			unexpired.as("active"),
			sql<boolean>`claim_until = ${deadline}`.as("capped"),
		])
		.where("owner_user_id", "=", owner)
		.where("state", "=", "working")
		.where("claim_id", "=", claim_id)
		.where(sql<boolean>`${claimStart} is not null`)
		.forUpdate()
		.executeTakeFirst();
	if (!row || (!row.active && !row.capped)) return lost;
	if (reachedDocCeiling(lane, row.elapsed, spent_cents)) {
		if (table === "doc_turn") {
			const turn = await tx
				.selectFrom("doc_turn")
				.select([
					"conversation_id",
					sql<DocTurnClaimState>`claim_state`.as("claim"),
				])
				.where("id", "=", row.id)
				.executeTakeFirstOrThrow();
			await discardDocReuse(tx, owner, turn.claim);
			await tx
				.updateTable("doc_turn")
				.set({ state: "failed", ...clearClaim })
				.where("id", "=", row.id)
				.execute();
			recordDocTurnChange(tx, row.id, "failed");
			await promoteWaiting(tx, owner, [turn.conversation_id]);
		} else if (table === "doc_child_job") {
			const child = await tx
				.updateTable(table)
				.set({
					state: "failed",
					claim_until: null,
					working_slot: null,
					queue_slot: null,
				})
				.where("id", "=", row.id)
				.returning("parent_turn_id")
				.executeTakeFirstOrThrow();
			recordDocTurnChange(tx, child.parent_turn_id);
		} else if (table === "doc_judgment_job") {
			await failJudgment(tx, sql<boolean>`claim_id = ${claim_id}`);
		} else {
			await tx
				.updateTable(table)
				.set({ state: "failed", claim_id: null, claim_until: null })
				.where("id", "=", row.id)
				.execute();
		}
		return { error: "ceiling_reached", reason: "ceiling" } as const;
	}
	const renewed = await tx
		.updateTable(table)
		.set({ claim_until: sql<string>`least(${leaseEnd}, ${deadline})` })
		.where("id", "=", row.id)
		.where(unexpired)
		.returning(claimUntilText)
		.executeTakeFirst();
	if (!renewed) return lost;
	if (table !== "doc_draft_rewrite")
		recordDocClaim(
			tx,
			table === "doc_child_job" ? "child" : lane === "mail" ? "mail" : "turn",
			row.id,
			renewed.claim_until,
		);
	return renewed;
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
		if (!result || !quotesEmail(result.quote)) return undefined;
		return addressedToOthers(work.recipients)
			? { ...result, action_title: null }
			: result;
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

export function completeJudgment(
	tx: Transaction<DB>,
	state: "queued" | "answered" | "failed",
	result: JsonObject | null,
) {
	return tx
		.updateTable("doc_judgment_job")
		.set({ state, ...clearJudgmentClaim, result });
}

async function failJudgment(
	tx: Transaction<DB>,
	eligible: RawBuilder<boolean>,
) {
	const failed = await completeJudgment(tx, "failed", null)
		.where("state", "=", "working")
		.where(eligible)
		.returning([
			"id",
			"kind",
			"activity_id",
			sql<
				string | null
			>`(select e.message_id from email e where e.activity_id = doc_judgment_job.activity_id)`.as(
				"message_id",
			),
		])
		.executeTakeFirst();
	if (failed?.kind === "email_filing") {
		await fileWithoutJudgment(tx, failed);
		// The next claim in this poll needs the partner's access.
		await sql`select set_config('engine.job', '', true)`.execute(tx);
	}
	return failed;
}

async function fileWithoutJudgment(
	tx: Transaction<DB>,
	job: { id: string; activity_id: string; message_id: string | null },
) {
	const source = job.activity_id;
	await lockEmail(tx, job.message_id ?? source);
	const sourceId = sql.val(source);
	const {
		rows: [mail],
	} = await sql<{ vendor_filed: boolean; destinations: About[] }>`
		select ${hasFiledFacts(sourceId)} as vendor_filed,
			(select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('deal_id', deal_id, 'party_id', vendor_id)))
				from doc_judgment_destination where job_id = ${job.id}) as destinations
		from activity where id = ${source} and not exists (
			select from lead_email_source where activity_id = ${source}
		)
		and not ${storedSelfNote(sourceId, ACTING_USER)}
		and not ${hasFiledFacts(sourceId, true)} and not exists (
			select from proposal settled where settled.activity_id = ${source}
				and settled.kind in ('file_to_deal', 'possible_new_deal')
				and settled.status in ('accepted', 'dismissed')
		)
	`.execute(tx);
	if (!mail) return;
	let { destinations } = mail;
	await sql`select set_config('engine.job', 'mail_capture', true)`.execute(tx);
	if (destinations.some((d) => "deal_id" in d)) {
		const decision = await decideAutomaticFiling(tx, source, null);
		if (decision.outcome === "file")
			await linkActivity(
				tx,
				source,
				[{ deal_id: decision.dealId }],
				"judgment",
			);
		if (decision.outcome !== "review")
			destinations = destinations.filter((d) => "party_id" in d);
	}
	if (mail.vendor_filed) return;
	const offers = await eligibleMailLinks(tx, source, destinations, true);
	if (!offers.length) return;
	const deal = offers.some((d) => "deal_id" in d);
	const vendor = offers.some((d) => "party_id" in d);
	await askWhereToFile(
		tx,
		source,
		deal && vendor ? "both" : vendor ? "vendor" : "deal",
	);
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
	if (outcome.kind === "failed") {
		const failed = await failJudgment(
			tx,
			sql<boolean>`owner_user_id = ${owner} and claim_id = ${claim_id} and ${unexpired}`,
		);
		return failed ? 204 : 404;
	}
	const {
		rows: [job],
	} = await sql<
		JudgmentInput & {
			id: string;
			source_hash: string;
			message_id: string | null;
			authored: string | null;
			history: string | null;
		}
	>`
		select j.id, e.message_id, e.authored, e.history, 'sha256:' || encode(j.claim_source_hash, 'hex') as source_hash,
			${judgmentInput}
		from doc_judgment_job j join email e using (activity_id)
		where j.owner_user_id = ${owner} and j.claim_id = ${claim_id} and ${unexpired}
		  and (j.claim_source_hash = ${sourceHash} or ${outcome.kind} <> 'answered')
		limit 1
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
	const saved = await completeJudgment(tx, state, result)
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

export type DocResult = {
	claim_id: string;
	provider?: DocProvider;
	resets_at?: string | null;
} & (
	| {
			kind: "answered";
			answer: unknown;
			answered_by?: "backup";
			native_session_id?: string;
	  }
	| { kind: "backup_credit_refused" | "cancelled" }
	| { kind: "failed" | "startup_failed" | "signed_out" | "plan_limited" }
);

/** @public */
export async function retryDocTurnFresh(
	tx: Transaction<DB>,
	owner: string,
	claimId: string,
	failedSessionId: string,
	parentUnusable = false,
): Promise<204 | 404> {
	await lockDocQueue(tx, owner);
	const turn = await tx
		.selectFrom("doc_turn")
		.select(["id", sql<DocTurnClaimState>`claim_state`.as("claim")])
		.where("owner_user_id", "=", owner)
		.where("claim_id", "=", claimId)
		.where("state", "=", "working")
		.where(unreleased)
		.where(sql<boolean>`not ${cancelRequested}`)
		.where(
			sql<boolean>`claim_state #>> '{continuity,native,link_hash}' = ${linkHash}`,
		)
		.where(unexpired)
		.forUpdate()
		.executeTakeFirst();
	const continuity = turn?.claim.continuity;
	const native = continuity?.native;
	if (
		!turn ||
		!continuity ||
		!native?.reuse ||
		native.reuse.native_session_id !== failedSessionId ||
		turn.claim.reads ||
		turn.claim.knowledge_reads ||
		Object.keys(turn.claim.sources).length
	)
		return 404;
	await discardDocReuse(tx, owner, turn.claim, parentUnusable);
	delete native.reuse;
	continuity.inherited = native.fallback_sources;
	await tx
		.updateTable("doc_turn")
		.set({ claim_state: sql`${JSON.stringify(turn.claim)}::jsonb` })
		.where("id", "=", turn.id)
		.execute();
	return 204;
}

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
	text: string | null,
) {
	const {
		rows: [turn],
	} = await sql<{ id: string; cancel: boolean; changed: boolean }>`
		with active as (
			select id, ${cancelRequested} as cancel, claim_state -> 'progress' as previous,
				jsonb_build_object(
					'text', coalesce(left(${text}::text, 8000), claim_state #>> '{progress,text}', ''),
					'step', claim_state ->> 'step'
				) as progress
			from doc_turn
			where owner_user_id = ${owner} and claim_id = ${claimId} and state = 'working' and ${unexpired}
			for no key update
		), saved as (
			update doc_turn t set claim_state = t.claim_state || jsonb_build_object('progress', a.progress)
			from active a where t.id = a.id and not a.cancel
				and coalesce(a.previous, '{"text":"","step":null}'::jsonb) <> a.progress
			returning t.id
		)
		select id, cancel, exists(select from saved) as changed from active
	`.execute(tx);
	if (!turn) return;
	if (turn.changed) recordDocTurnChange(tx, turn.id, "working");
	return { cancel: turn.cancel };
}

const homeEffectText: Record<HomeActionKind, string> = {
	step: "Updated the selected step.",
	reframe: "Saved your direction for the selected suggestion.",
	defer: "Set a return time for the selected card.",
	dismiss: "Dismissed the selected suggestion.",
	watch: "Saved the selected watch.",
	pause: "Paused the selected watch.",
	note: "Saved your note to the selected record.",
	context: "Kept your guidance privately for the selected card.",
};

async function saveHomeDocAnswer(
	tx: Transaction<DB>,
	owner: string,
	turn: HomeTurnRef & { home_note: HomeDocBinding | null; now: string },
	result: ReturnType<typeof parseHomeDocResult>,
	runWith: DocChoice | undefined,
): Promise<JsonObject> {
	let answer: JsonObject;
	try {
		const { home_note, now } = turn;
		const exchange = home_note && (await homeDocExchange(tx, owner, turn));
		if (!home_note || !exchange) return homeSourceChanged;
		if (result.kind === "answer") {
			const effect = await applyHomeDocAction(tx, home_note, {
				turn_id: turn.id,
				instructions: exchange.map(({ instruction }) => instruction),
				action: result.action,
				now,
			});
			answer = {
				...homeAnswerFields,
				kind: "answer",
				text: homeEffectText[effect.action.kind],
				home_effect: effect,
			};
		} else {
			await lockHomeDocSource(tx, home_note, now);
			answer =
				result.kind === "clarification"
					? { ...homeAnswerFields, ...result }
					: {
							...homeAnswerFields,
							kind: "refusal",
							text: "Doc could not apply this instruction from Home. Open Ask Doc or the card's review to continue.",
						};
		}
	} catch (error) {
		if (!(error instanceof SaveRefusal)) throw error;
		await sql`rollback to savepoint doc_answer`.execute(tx);
		answer =
			error.refusal.status === 422
				? {
						...homeAnswerFields,
						kind: "refusal",
						text: "This note does not authorize that change from Home. Open Ask Doc or the card's review to continue.",
					}
				: homeSourceChanged;
	}
	return runWith ? { ...answer, answered_model: runWith } : answer;
}

export async function finishDocTurn(
	tx: Transaction<DB>,
	owner: string,
	result: DocResult,
	boundary = docLinkPromptBoundary,
) {
	const { kind, claim_id } = result;
	await lockDocQueue(tx, owner);
	const {
		rows: [turn],
	} = await sql<{
		id: string;
		conversation_id: string;
		position: number;
		share_sources: unknown;
		claim_state: DocTurnClaimState;
		context: unknown;
		question: string;
		read_only: boolean;
		home_note: HomeDocBinding | null;
		now: string;
		has_question_files: boolean;
		cancel_requested: boolean | null;
	}>`
		with locked as (
			select t.id, t.conversation_id, t.position, to_jsonb(t) -> 'share_sources' as share_sources,
				t.claim_state, t.claim_until, t.context, t.question, t.has_question_files from doc_turn t
			where owner_user_id = ${owner} and claim_id = ${claim_id} and state = 'working'
			for update
		)
		select id, conversation_id, position, share_sources, claim_state, context, question, has_question_files, ${cancelRequested} as cancel_requested,
			${opinionTurn} as read_only, ${homeBinding} as home_note, ${homeNow} as now
		from locked where ${unexpired}
	`.execute(tx);
	if (!turn) return 404;
	if ((kind === "cancelled") !== Boolean(turn.cancel_requested)) return 404;
	const { provider, run_with, continuity } = turn.claim_state;
	if (kind !== "cancelled" && provider !== result.provider) return 422;
	const composition =
		compositionContext.safeParse(turn.context).data ??
		weeklyContext.safeParse(turn.context).data;
	const home = isHomeDocTurn(turn.context);
	if (
		home &&
		kind === "answered" &&
		result.answered_by !== "backup" &&
		turn.claim_state.prompt_released !== true
	)
		return 422;
	const native = continuity?.native;
	const reportedId = kind === "answered" && result.native_session_id;
	if (kind === "answered" && reportedId !== undefined) {
		if (
			!native ||
			native.prompt_boundary !== boundary ||
			result.answered_by === "backup" ||
			!nativeSessionId.safeParse(reportedId).success ||
			turn.claim_state.prompt_released !== true ||
			(native.reuse?.mode === "resume" &&
				reportedId !== native.reuse.native_session_id) ||
			(native.reuse?.mode === "fork" &&
				reportedId === native.reuse.native_session_id)
		)
			return 422;
		const {
			rows: [link],
		} = await sql<{ hash: string | null }>`select ${linkHash} as hash`.execute(
			tx,
		);
		if (link?.hash !== native.link_hash) return 404;
	} else if (kind === "answered" && native?.reuse) {
		return 422;
	}

	let answer: JsonObject | RawBuilder<JsonObject> | null = null;
	let proposal: unknown;
	let homeResult: ReturnType<typeof parseHomeDocResult> | undefined;
	let ontologyPins: OntologyObservation[] = [];
	let update: DocSkillUpdateKind | undefined;
	if (kind === "answered" && home) {
		homeResult = parseHomeDocResult(result.answer);
	} else if (kind === "answered") {
		const comparison = comparisonContext.safeParse(
			withoutKnowledgeDraftContext(turn.context),
		).data;
		if (comparison) turn.claim_state.comparison = comparison.records;
		try {
			const tour = catchUpContext.safeParse(turn.context).data;
			if (
				composition &&
				(!turn.claim_state.prompt_released ||
					result.answered_by ||
					result.native_session_id !== undefined)
			)
				return 422;
			const payload = composition
				? await composeAnswer(
						tx,
						owner,
						composition,
						turn.question,
						turn.claim_state,
						result.answer,
					)
				: result.answer;
			if (payload instanceof Refusal) {
				await tx
					.updateTable("doc_turn")
					.set({ state: "failed", ...clearClaim })
					.where("id", "=", turn.id)
					.execute();
				recordDocTurnChange(tx, turn.id, "failed");
				await promoteWaiting(tx, owner, [turn.conversation_id]);
				return payload.status;
			}
			if (composition && !payload) return 422;
			const validated = await validateDocAnswerAsync(
				tx,
				payload,
				turn.claim_state,
				{
					question: turn.question,
					context: turn.context,
					tourDeal: tour?.id,
					readOnly: turn.read_only,
					turnId: turn.id,
				},
			);
			proposal = validated.proposal;
			const observed = turn.claim_state.ontology_observed ?? [];
			const ontology = [
				...observed,
				...definitionOnlyEvidence(
					turn.claim_state.ontology_publication,
					validated.text,
				)
					.map(({ observation }) => observation)
					.filter(
						({ definition }) =>
							!observed.some(
								(item) =>
									ontologyKey(item.definition) === ontologyKey(definition),
							),
					),
			];
			const cited = new Set(
				validated.sources.flatMap((source) =>
					"definition" in source ? [ontologyKey(source.definition)] : [],
				),
			);
			ontologyPins = ontology.filter(({ definition }) =>
				cited.has(ontologyKey(definition)),
			);
			const withProvenance = {
				...validated,
				...(validated.proposal &&
					turn.claim_state.guidance_digest && {
						guidance_digest: turn.claim_state.guidance_digest,
					}),
				...(ontology.length && { ontology_observed: ontology }),
				...(validated.proposal?.kind === "reply_draft" && {
					reply_observed: unionDocObservations(
						continuity?.evidence.observed ?? [],
						turn.claim_state.observed_knowledge ?? [],
						Object.values(turn.claim_state.sources).map((source) => ({
							...source.ref,
							...(source.ref.kind === "knowledge" &&
								"version" in source && { version: source.version }),
						})),
					),
				}),
			};
			if (!turn.read_only) {
				if (validated.kind === "clarification") update = "doc_skill_question";
				if (validated.kind === "answer" && proposal === null)
					update = "doc_skill_result";
			}
			const attributed = run_with
				? { ...withProvenance, answered_model: run_with }
				: withProvenance;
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
	if (kind === "answered") await sql`savepoint doc_answer`.execute(tx);
	if (homeResult)
		answer = await saveHomeDocAnswer(tx, owner, turn, homeResult, run_with);
	const transcriptAccepted =
		kind === "answered" &&
		!home &&
		(await applyDocEmailRevision(tx, turn, proposal));
	if (kind === "answered" && !home && !transcriptAccepted)
		answer = {
			kind: "answer",
			text: "The email draft changed. Reopen the card to revise its current version.",
			sources: [],
			proposal: null,
			...(run_with && { answered_model: run_with }),
		};
	let workingState: DocWorkingState | undefined;
	let observedSources: DocObservation[] | null = null;
	if (kind === "answered" && continuity && !turn.read_only) {
		const captured = parseDocObservations(turn.share_sources);
		const { evidence } = continuity;
		if (transcriptAccepted && !continuity.legacy) {
			const draft = newDocEmailResult(proposal);
			if (draft) {
				evidence.pending_decisions ??= [];
				evidence.pending_decisions.push({
					kind: "draft",
					key: turn.id,
					resolved_choices: [],
					slot_keys: [],
				});
			}
			const fitted = await buildDocWorkingState(
				tx,
				owner,
				turn.position,
				turn.has_question_files ? null : continuity.working_state,
				continuity.selection,
				evidence,
				draft && turn.id,
			);
			if ("error" in fitted) {
				await sql`rollback to savepoint doc_answer`.execute(tx);
				await sql`release savepoint doc_answer`.execute(tx);
				throw new DocAnswerRefusal(fitted.error, {});
			}
			workingState = fitted.state;
		}
		const counted =
			turn.claim_state.reads + (turn.claim_state.knowledge_reads ?? 0);
		const provenance =
			captured &&
			unionDocObservations(captured, continuity.inherited, evidence.observed);
		observedSources =
			provenance &&
			!evidence.incomplete &&
			evidence.covered_reads === counted &&
			provenance.every(isAccountableDocSource)
				? provenance
				: null;
		// Feed the existing provenance trigger in this transaction, then clear the private lease.
		const storedProvenance = observedSources ?? [
			{ kind: "unknown_inventory", id: owner },
		];
		const privateSources = Object.fromEntries(
			storedProvenance.map((ref, index) => [
				`__continuity_${index}`,
				ref.version === undefined
					? { ref: { kind: ref.kind, id: ref.id } }
					: { ref: { kind: ref.kind, id: ref.id }, version: ref.version },
			]),
		);
		await tx
			.updateTable("doc_turn")
			.set({
				claim_state: sql`claim_state || jsonb_build_object('sources', ${JSON.stringify(privateSources)}::jsonb)`,
			})
			.where("id", "=", turn.id)
			.execute();
	}
	const saveTurn = tx
		.updateTable("doc_turn")
		.set({
			state,
			...clearClaim,
			answer,
			...(workingState !== undefined && {
				working_state: sql`${JSON.stringify(workingState)}::jsonb`,
			}),
			...(observedSources !== null && { continuity_sources_complete: true }),
			...(answeredBy && { answered_by: answeredBy }),
		})
		.where("id", "=", turn.id)
		.where("owner_user_id", "=", owner)
		.where(unexpired);
	const saved = await saveTurn.executeTakeFirst();
	if (kind === "answered") {
		if (!saved.numUpdatedRows)
			await sql`rollback to savepoint doc_answer`.execute(tx);
		await sql`release savepoint doc_answer`.execute(tx);
	}
	if (!saved.numUpdatedRows) return 404;
	recordDocTurnChange(tx, turn.id, state);
	if (state !== "queued")
		await promoteWaiting(tx, owner, [turn.conversation_id]);
	if (state === "answered") {
		if (transcriptAccepted && ontologyPins.length)
			await saveDocOntologyPins(tx, turn.id, ontologyPins);
		if (transcriptAccepted) await saveDocEmailResult(tx, turn, proposal);
		if (transcriptAccepted && update)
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
		for (const revision of turn.claim_state.guidance_revisions ?? [])
			revisions.push({ turn_id: turn.id, ...revision });
		if (revisions.length)
			await tx
				.insertInto("doc_knowledge_revision")
				.values(revisions)
				.onConflict((c) => c.doNothing())
				.execute();
	}
	if (
		native &&
		kind === "answered" &&
		transcriptAccepted &&
		reportedId &&
		observedSources &&
		!hasReplyBasis({ proposal })
	) {
		const observed = unionDocObservations(
			observedSources.map(({ kind, id }) => ({ kind, id })),
		);
		const session = {
			native_session_id: reportedId,
			last_synced_turn_id: turn.id,
			link_credential_hash: native.link_hash,
			prompt_boundary: native.prompt_boundary,
			observed_sources: JSON.stringify(observed),
			expires_at: sql<string>`clock_timestamp() + interval '24 hours'`,
		};
		await tx
			.insertInto("doc_provider_thread")
			.values({
				conversation_id: turn.conversation_id,
				owner_user_id: owner,
				provider: native.provider,
				...session,
			})
			.onConflict((conflict) =>
				conflict.columns(["conversation_id", "provider"]).doUpdateSet(session),
			)
			.execute();
	} else if (native) {
		await discardDocReuse(tx, owner, turn.claim_state);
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
