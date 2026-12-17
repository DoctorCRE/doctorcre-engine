import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
	type RawBuilder,
	type Selectable,
	sql,
	type Transaction,
} from "kysely";
import { z } from "zod";
import type {
	DocConversation,
	DocConversationDetail,
	DocConversationList,
	DocForkOrigin,
	DocStandingJob,
	DocStandingJobOccurrence,
	DocTurn,
	DocWorkflowList,
} from "../shared/doc.ts";
import type { Compose } from "../shared/doc-writing.ts";
import {
	answerNextRead,
	Refusal,
	refuse,
	unregisteredFields,
} from "./answer.ts";
import type { JsonObject } from "./database.d.ts";
import {
	type DocumentClauseContext,
	documentClauseContext,
	isClauseCommentsUnavailable,
	type ProjectedClauseDraftComment,
	projectClauseDraftCommentsList,
	projectClauseEmailDraftComments,
	projectDocumentClauseContext,
	projectDocumentClauseContexts,
	type StoredClauseDraftContext,
	storedClauseDraftContext,
	validateDocumentClauseContext,
} from "./deals/document-comments.ts";
import {
	processInboundDecision,
	reconcileInbound,
} from "./deals/inbound-decision.ts";
import { reconcileNudges } from "./deals/nudge.ts";
import {
	decideDocApproval,
	pendingDocApprovals,
	readDocGrants,
	revokeDocGrant,
} from "./doc-approval.ts";
import {
	fileQuestionFiles,
	parseQuestionFiles,
	questionUploadLimit,
	type StagedQuestionFiles,
	withStagedQuestionFiles,
} from "./doc-attachments.ts";
import {
	addChildJobs,
	changeChildJob,
	listChildJobs,
	readChildJob,
} from "./doc-child-jobs.ts";
import { childAnswer, childBatch, childRetry } from "./doc-child-protocol.ts";
import { compose, offerReply, prepareComposition } from "./doc-compose.ts";
import {
	confirmDocSave,
	draftContext,
	draftReference,
	requirePendingDocDraft,
	undoDocSave,
} from "./doc-confirmation.ts";
import { withDecisionMail } from "./doc-deal-decisions.ts";
import { prepareDealEmail } from "./doc-deal-mail.ts";
import { debriefDraft, debriefUndo, readDebriefReview } from "./doc-debrief.ts";
import { cleanRewrites } from "./doc-draft-rewrites.ts";
import {
	changeDocEmail,
	docEmailContext,
	readDocEmailCard,
	readDocEmailCards,
	requireDocEmailRevision,
} from "./doc-email.ts";
import { destinations, emailRecord, targetRef } from "./doc-email-draft.ts";
import { docFilingRetry, docFilingStart } from "./doc-file-binding.ts";
import {
	branchHistory,
	branchTurnFilter,
	turnsOnBranch,
} from "./doc-history.ts";
import { withoutKnowledgeDraftContext } from "./doc-knowledge-draft.ts";
import { askDocWorkflows, readDocWorkflows } from "./doc-launches.ts";
import {
	type DocLinkBackend,
	type DocReadinessCode,
	docLinkOwnerTransaction,
	docLinkPresence,
	docLinkState,
} from "./doc-link.ts";
import {
	downloadDocLocalFiling,
	readDocLocalFilingIds,
	readDocLocalStatus,
	retryDocLocalFiling,
	startDocTemplateFiling,
} from "./doc-local-filing.ts";
import {
	type EmailQuoteContext,
	emailQuoteContext,
	projectEmailQuoteContext,
	projectEmailQuoteContexts,
	readCanonicalDocMail,
	validateEmailQuoteContext,
} from "./doc-mail.ts";
import {
	type DocProvider,
	docChoice,
	secondOpinionChoice,
} from "./doc-models.ts";
import { readDocOntologyPin } from "./doc-ontology.ts";
import { playbookChoiceField } from "./doc-playbook-choice.ts";
import { proposeDocPreference } from "./doc-preferences.ts";
import { isHomeDocTurn } from "./doc-prompt.ts";
import {
	discardDocReuse,
	expireDocTurns,
	lockDocQueue,
	readClaimContextAccess,
	stopDocTurn,
} from "./doc-queue.ts";
import {
	catchUpContext,
	comparisonContext,
	describeDocMatches,
	findDocRecords,
	prepareDocShareTurn,
	projectedShare,
	readDocRecordPick,
	readSavedDealTour,
	tourAskContext,
} from "./doc-reads.ts";
import {
	needsDocEvidenceAccess,
	projectDocEvidence,
} from "./doc-reply-evidence.ts";
import {
	type DocSkillBindings,
	openDocSkillArtifact,
} from "./doc-skill-results.ts";
import {
	listStandingJobs,
	readStandingJob,
	reserveStandingJob,
	saveStandingJob,
} from "./doc-standing-jobs.ts";
import { taskGuidance } from "./doc-task-guidance.ts";
import { readTemplateReview } from "./doc-template-review.ts";
import { changeWatch, readWatches, watchChoices } from "./doc-watches.ts";
import { failureKind } from "./failure.ts";
import {
	bindHomeCommand,
	docWaitingReason,
	homeCommand,
} from "./home-doc-notes.ts";
import { DocNotices, recordDocTurnChange } from "./live/doc-notices.ts";
import type { LiveChannelBinding } from "./live/session.ts";
import {
	nextPartnerRead,
	nextTransaction,
	setNextReadViewer,
} from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import { type NextSaveEnv, userStamp } from "./next-door.ts";
import { ACTING_USER, saveNextChange, stampNextSave } from "./next-save.ts";
import { definitionIdentity } from "./ontology/connections.ts";
import type { PartnerSession } from "./partner-auth.ts";
import type { PartnerSessionEnv } from "./partner-session.ts";
import type { DatabaseEnv } from "./reader.ts";
import { isStoredText } from "./request-shape.ts";
import {
	idempotencyKey,
	SaveRefusal,
	sortedHash,
	type WriterEnv,
} from "./save.ts";
import { isArguments } from "./save-door.ts";
import { isUuid } from "./uuid.ts";
import {
	bindWeeklyTurn,
	isWeeklyConversation,
	lockWeeklyCopy,
	type WeeklyComposition,
	weeklyCompose,
	weeklyContext,
	weeklyWriting,
} from "./weekly-call/composition.ts";
import {
	checkVendorOutreachRecipient,
	readVendorOutreach,
	vendorOutreachReadiness,
	vendorOutreachSession,
	vendorOutreachSource,
} from "./vendors/read.ts";

type DocEnv = WriterEnv & {
	Variables: Partial<NextSaveEnv["Variables"]>;
} & PartnerSessionEnv &
	DatabaseEnv & { Bindings: DocSkillBindings };
type DocTransaction = Transaction<DB>;

function reject(
	status: Refusal["status"],
	error: Refusal["error"],
	fields?: string[],
): never {
	throw new SaveRefusal(new Refusal(status, error, fields && { fields }));
}

class DocTurnConflict extends Error {
	readonly code: "turn_waiting" | "turn_started" | "turn_finished";

	constructor(code: DocTurnConflict["code"]) {
		super(code);
		this.code = code;
	}
}

const contextId = z
	.string()
	.refine(isUuid)
	.transform((id) => id.toLowerCase());
const recordContext = z.strictObject({
	kind: z.enum(["deal", "lead", "client", "email"]),
	id: contextId,
	...playbookChoiceField,
});
const dealDocumentSkill = z.strictObject({
	kind: z.literal("deal"),
	id: contextId,
	skill: z.enum(["client_website", "requirement_email", "compare_lois"]),
	...playbookChoiceField,
});
const leadDocumentSkill = z.strictObject({
	kind: z.literal("lead"),
	id: contextId,
	skill: z.literal("lead_outreach"),
	...playbookChoiceField,
});
const docSkillContext = z.union([
	catchUpContext,
	dealDocumentSkill,
	leadDocumentSkill,
	z.strictObject({
		kind: z.literal("vendor"),
		id: contextId,
		skill: z.literal("vendor_outreach"),
		...playbookChoiceField,
	}),
]);
const documents = z
	.array(
		z.strictObject({
			document_id: contextId,
			extraction_id: contextId.nullable(),
			name: z
				.string()
				.refine((name) => isStoredText(name) && name.isWellFormed()),
		}),
	)
	.min(1)
	.max(40);
const turnSkillContext = z.union([
	docEmailContext,
	docSkillContext,
	dealDocumentSkill.extend({ documents }),
	leadDocumentSkill.extend({ documents }),
]);
const askContext = z.union([
	recordContext.extend({
		kind: z.literal("deal"),
		workflow: z.literal("deal_follow_up"),
	}),
	recordContext.extend({
		kind: z.literal("email"),
		workflow: z.literal("email_reply"),
	}),
	recordContext.extend({
		kind: z.literal("email"),
		workflow: z.literal("email_filing"),
		proposal_id: contextId,
	}),
	draftReference.extend({ id: contextId }),
	comparisonContext,
	tourAskContext,
	emailQuoteContext,
	documentClauseContext,
	recordContext,
	turnSkillContext,
]);

type DocSkillContext = z.infer<typeof docSkillContext>;
const skillTitles = {
	catch_me_up: "Catch me up",
	client_website: "Build client website",
	requirement_email: "Draft requirement email",
	compare_lois: "Compare LOIs",
	lead_outreach: "Reach out",
	vendor_outreach: "Draft email",
} satisfies Record<DocSkillContext["skill"], string>;

// A prepared clause-comments email starts a chat on its own skill, outside the skill sessions.
const clauseCommentsSkill = storedClauseDraftContext.shape.skill.value;
const isChatSkill = (name: string) =>
	name === clauseCommentsSkill || Object.hasOwn(skillTitles, name);

const workflowQuery = z
	.strictObject({
		q: z
			.tuple([
				z
					.string()
					.max(200)
					.refine((q) => !q.includes("\0") && q.isWellFormed()),
			])
			.optional(),
		kind: z.tuple([z.enum(["workflow", "playbook"])]).optional(),
		record_kind: z
			.tuple([z.enum(["deal", "lead", "vendor", "email"])])
			.optional(),
		record_id: z.tuple([contextId]).optional(),
		skill: z.tuple([z.string().refine(isChatSkill)]).optional(),
	})
	.refine(({ record_kind, record_id }) => !record_kind === !record_id)
	.refine(({ record_id, skill }) => record_id || !skill);

async function listDocWorkflows(c: Context<DocEnv>) {
	const parsed = workflowQuery.safeParse(c.req.queries());
	if (!parsed.success) return reject(400, "invalid_field_value");
	const connection = c.env.DATABASE?.connectionString;
	if (!connection) return reject(503, "database_unavailable");
	const { q, kind, record_kind, record_id, skill } = parsed.data;
	const text = q?.[0];
	const pattern = text ? `%${text.replace(/([\\%_])/g, "\\$1")}%` : null;
	const record =
		record_kind && record_id
			? { kind: record_kind[0], id: record_id[0] }
			: null;
	const workflows = await nextPartnerRead(
		connection,
		c.get("partner").slug,
		async (db, owner) => {
			if (!owner) return reject(422, "unauthenticated");
			const read = await readDocWorkflows(db, owner, {
				pattern,
				kind: kind?.[0] ?? null,
				record,
			});
			if (!read) return reject(422, "unauthenticated");
			return askDocWorkflows(read, record, !!skill);
		},
	);
	return c.json({ workflows } satisfies DocWorkflowList);
}

const reviewQuery = z.strictObject({ deal_id: z.tuple([contextId]) });

function templatePrerequisites(c: Context<DocEnv>) {
	c.header("Cache-Control", "no-store");
	const parsed = reviewQuery.safeParse(c.req.queries());
	if (!parsed.success) return reject(400, "invalid_field_value");
	const [id] = parsed.data.deal_id;
	return answerNextRead(c, "read-knowledge", async (db, userId) => {
		const { rows } =
			await sql`select 1 where knowledge_partner() = ${userId}::uuid`.execute(
				db,
			);
		if (!rows.length) return new Refusal(422, "unauthenticated");
		if (!(await readDocRecordPick(db, { kind: "deal", id })))
			return new Refusal(404, "not_found");
		return readTemplateReview(db, id);
	});
}

const optedIn = z.literal("1");

type Ask = {
	files?: Awaited<ReturnType<typeof parseQuestionFiles>>;
	key: string;
	knowledgeDraft?: boolean;
	debrief?: boolean;
	edit?: HistoricalEdit;
	args: {
		question: string;
		conversation_id?: string;
		context?: z.infer<typeof askContext>;
	};
};

type HistoricalEdit = {
	turn_id: string;
	review_token?: string;
};

function docQuestion(value: unknown) {
	if (value === undefined) return reject(400, "missing_required", ["question"]);
	const question = typeof value === "string" ? value.trim() : "";
	if (
		!question ||
		[...question].length > 4000 ||
		question.includes("\0") ||
		!question.isWellFormed()
	)
		return reject(400, "invalid_field_value", ["question"]);
	return question;
}

async function parseAsk(
	c: Context<DocEnv>,
	edit?: { conversation: string; turn: string },
): Promise<Ask> {
	const form =
		!edit &&
		/^multipart\/form-data(?:;|$)/i.test(c.req.header("Content-Type") ?? "")
			? await c.req.formData().catch(() => reject(400, "invalid_json"))
			: undefined;
	const rawAsk = form?.get("ask");
	if (
		form &&
		(typeof rawAsk !== "string" ||
			form.getAll("ask").length !== 1 ||
			[...form.keys()].some((key) => key !== "ask" && key !== "files"))
	)
		return reject(400, "invalid_json");
	let body: unknown;
	try {
		body = typeof rawAsk === "string" ? JSON.parse(rawAsk) : await c.req.json();
	} catch {
		return reject(400, "invalid_json");
	}
	if (!isArguments(body)) return reject(400, "invalid_json");
	const extra = unregisteredFields(Object.keys(body), [
		"idempotency_key",
		"question",
		edit ? "review_token" : "conversation_id",
		"context",
	]);
	if (extra) throw new SaveRefusal(extra);
	const key = idempotencyKey(body).toLowerCase();
	const question = docQuestion(body.question);
	const { context, review_token } = body;
	const conversation_id = edit?.conversation ?? body.conversation_id;
	if (
		edit &&
		review_token !== undefined &&
		(typeof review_token !== "string" || !/^[a-f0-9]{64}$/.test(review_token))
	)
		return reject(400, "invalid_field_value", ["review_token"]);
	const historical = edit && {
		turn_id: edit.turn.toLowerCase(),
		...(typeof review_token === "string" && { review_token }),
	};
	if (conversation_id !== undefined && !isUuid(conversation_id))
		return reject(400, "invalid_field_value", ["conversation_id"]);
	const args = {
		question,
		...(conversation_id !== undefined && {
			conversation_id: conversation_id.toLowerCase(),
		}),
	};
	const files = form && (await parseQuestionFiles(form));
	const request = {
		key,
		args,
		debrief: optedIn.safeParse(c.req.query("debrief")).success,
		knowledgeDraft: optedIn.safeParse(c.req.query("knowledge_draft")).success,
		...(files && { files }),
		...(historical && { edit: historical }),
	};
	if (context === undefined) return request;
	const parsed = askContext.safeParse(context);
	if (!parsed.success) return reject(400, "invalid_field_value", ["context"]);
	if (
		"email_revision" in parsed.data &&
		isArguments(context) &&
		Object.keys(context).some((field) => !Object.hasOwn(parsed.data, field))
	)
		return reject(400, "invalid_field_value", ["context"]);
	return { ...request, args: { ...args, context: parsed.data } };
}

type Conversation = Required<DocConversation> & {
	custom_title: string | null;
	pinned_at: string | null;
	archived_at: string | null;
	last_message_at: string;
	state: "working" | "waiting_ok" | null;
};
type Turn = Pick<
	Selectable<DB["doc_turn"]>,
	| "id"
	| "created_at"
	| "position"
	| "question"
	| "has_question_files"
	| "context"
	| "answer"
	| "idempotency_key"
> &
	Required<Pick<DocTurn, "state" | "waiting_reason" | "draft_review">> & {
		answered_by: DocProvider | "mac" | "backup" | null;
		answered_model: NonNullable<DocTurn["answered_model"]> | null;
		second_opinion_of: NonNullable<DocTurn["second_opinion_of"]> | null;
		confirmation: JsonObject | null;
		waiting_reason_code: DocReadinessCode | null;
		waiting_provider: DocProvider | null;
		waiting_resets_at: NonNullable<DocTurn["waiting_resets_at"]> | null;
		failure_reason: NonNullable<DocTurn["failure_reason"]> | null;
		progress: NonNullable<DocTurn["progress"]> | null;
		backend: DocLinkBackend | null;
	};

function withoutCapabilities<T>(context: T) {
	const value = withoutKnowledgeDraftContext(context);
	if (
		!isArguments(value) ||
		!("debrief" in value || "email_workbench" in value)
	)
		return value;
	const { debrief: _debrief, email_workbench: _workbench, ...rest } = value;
	return rest;
}
async function projectDebrief(
	tx: DocTransaction,
	turn: Turn,
	enabled = false,
): Promise<Turn> {
	const { answer, confirmation } = turn;
	if (
		!isArguments(answer) ||
		!isArguments(answer.proposal) ||
		answer.proposal.kind !== "debrief"
	)
		return turn;
	if (!enabled)
		return {
			...turn,
			answer: { ...answer, proposal: null },
			confirmation: null,
		};
	if (!confirmation) return turn;
	const review = await readDebriefReview(tx, turn.id);
	return {
		...turn,
		...review,
		...("undone" in review.confirmation && {
			answer: { ...answer, proposal: null },
		}),
	};
}

function projectKnowledgeDraft(turn: Turn, compatible: boolean): Turn {
	if (compatible) return turn;
	const { answer, confirmation } = turn;
	return {
		...turn,
		answer:
			isArguments(answer) &&
			isArguments(answer.proposal) &&
			answer.proposal.kind === "knowledge_draft"
				? { ...answer, proposal: null }
				: answer,
		confirmation:
			confirmation?.kind === "knowledge_draft" ? null : confirmation,
	};
}

function reservedTurnResponse(
	c: Context<DocEnv>,
	{ conversation_id, turn }: { conversation_id: string; turn: Turn },
	compatible = false,
) {
	return c.json(
		{ conversation_id, turn: projectKnowledgeDraft(turn, compatible) },
		turn.state === "answered" ? 200 : 202,
	);
}

const latestTurn = (
	conversation: string | RawBuilder<unknown>,
) => sql`select id, created_at, state, answer from doc_turn
	where conversation_id = ${conversation} and owner_user_id = ${ACTING_USER}
		and not cancelled_while_waiting
	order by position desc limit 1`;

const firstTurn = sql`select id, question from doc_turn
	where conversation_id = c.id and owner_user_id = c.owner_user_id
	order by position limit 1`;

const conversationTitleLength = 80;
const chatManagementFields = sql`c.title as custom_title,
	to_jsonb(c.pinned_at) #>> '{}' as pinned_at,
	to_jsonb(c.archived_at) #>> '{}' as archived_at`;
const conversationTitle = sql`coalesce(c.title, left(first.question, ${conversationTitleLength})) as title`;
const conversationFields = sql`c.id, to_jsonb(c.created_at) #>> '{}' as created_at,
		${conversationTitle}, ${chatManagementFields},
		to_jsonb(c.seen_at) #>> '{}' as seen_at,
		to_jsonb(latest.created_at) #>> '{}' as last_message_at,
		case when latest.state in ('queued', 'working', 'waiting') then 'working'
			when latest.answer ->> 'kind' = 'clarification' or exists (
				${branchHistory(sql`c.id`)}
				select ${turnsOnBranch}
				and t.confirmation_key is null and jsonb_typeof(t.answer -> 'proposal') = 'object')
			then 'waiting_ok'
		end as state`;

const conversationRows = sql`from doc_conversation c
	cross join lateral (${firstTurn}) first
	cross join lateral (${latestTurn(sql`c.id`)}) latest
	where c.owner_user_id = ${ACTING_USER}`;

const queued = sql`t.state = 'queued'`;

// Evaluate docLinkState once per query and cross-join it onto every projected turn row.
const actingLink = sql`link as materialized (select * from ${docLinkState(ACTING_USER)} l)`;
const turnFields = sql`t.id, to_jsonb(t.created_at) #>> '{}' as created_at, t.position, t.question,
	t.has_question_files,
	nullif(t.context - 'home_note' - 'second_opinion_of' - 'opinion_model' - 'knowledge_draft' - 'debrief', '{}'::jsonb) as context,
	t.answer - 'home_effect' - 'answered_model' - 'guidance_digest' - 'undo' as answer, t.idempotency_key,
	t.context ->> 'second_opinion_of' as second_opinion_of,
	t.answer -> 'answered_model' as answered_model,
	case when t.state = 'answered' then case when to_jsonb(t) ? 'answered_by'
		then to_jsonb(t) ->> 'answered_by' else 'mac' end end as answered_by,
	t.state,
	case when t.state = 'working' then t.claim_state -> 'progress' end as progress,
	case when t.state = 'failed' then 'Doc lost this turn; ask again' end as failure_reason,
	case when ${queued} then ${docWaitingReason} end as waiting_reason,
	case when ${queued} then link.readiness_code end as waiting_reason_code,
	case when ${queued} then coalesce(t.context #>> '{opinion_model,provider}',
		link.provider) end as waiting_provider,
	case when ${queued} then case when link.status = 'plan_limited' then link.resets_at end end as waiting_resets_at,
	link.backend,
	(select case when result ->> 'kind' = 'save_plan'
		then jsonb_set(result, '{lines}', (
			select jsonb_agg(
				case when exists (
					select from save_receipt undo
					where undo.idempotency_key = (line #>> '{undo,idempotency_key}')::uuid
						and undo.verb = 'doc-save-plan-undo'
						and undo.knowledge_user_id = t.owner_user_id
				)
					then line || '{"undone":true}'::jsonb else line end order by position)
			from jsonb_array_elements(result -> 'lines') with ordinality lines(line, position)
		)) else result end
	from (select answer -> 'result' as result from save_receipt where idempotency_key = t.confirmation_key) confirmed)
	as confirmation,
	case when not (t.context ? 'second_opinion_of') and t.context ->> 'kind' = 'reply_draft'
		and pg_input_is_valid(t.context ->> 'id', 'uuid')
		and jsonb_typeof(t.context -> 'version') = 'number'
	then jsonb_build_object(
		${sql.lit("draft_id" satisfies keyof NonNullable<DocTurn["draft_review"]>)}, t.context -> 'id',
		${sql.lit("version" satisfies keyof NonNullable<DocTurn["draft_review"]>)}, t.context -> 'version',
		${sql.lit("current" satisfies keyof NonNullable<DocTurn["draft_review"]>)}, coalesce((
			select case when to_jsonb(d.revision) = t.context -> 'version' then 'pending_same' else 'changed' end
			from reply_draft d join email_mailbox m on (m.activity_id, m.user_id) = (d.email_activity_id, d.owner_user_id)
			where d.id = (t.context ->> 'id')::uuid and d.status = 'pending'
				and d.owner_user_id = t.owner_user_id
				and t.context @> jsonb_build_object('activity_id', m.activity_id, 'mailbox_user_id', m.user_id)
		), 'gone')
	) end as draft_review`;

const chatPageSize = 30;
const chatTitle = z.strictObject({
	title: z
		.string()
		.trim()
		.refine((title) => [...title].length <= 120 && !title.includes("\0"))
		.transform((title) => title || null)
		.nullable(),
});

function changeChat<T>(
	shape: z.ZodType<T>,
	set: (body: T) => RawBuilder<unknown>,
) {
	return async (c: Context<DocEnv>) => {
		const id = c.req.param("id");
		if (!isUuid(id)) return reject(404, "not_found");
		const body: unknown = await c.req.json().catch(() => null);
		if (!isArguments(body)) return reject(400, "invalid_json");
		const parsed = shape.safeParse(body);
		if (!parsed.success)
			return reject(
				400,
				"invalid_field_value",
				parsed.error.issues.flatMap((issue) =>
					issue.code === "unrecognized_keys"
						? issue.keys
						: issue.path.map(String),
				),
			);
		return c.json(
			await transact(c, async (tx) => {
				const {
					rows: [chat],
				} = await sql<{ id: string; turn_id: string | null }>`
						update doc_conversation c set ${set(parsed.data)}
						where c.id = ${id} and c.owner_user_id = ${ACTING_USER}
						returning c.id, (select id from (${latestTurn(sql`c.id`)}) latest) as turn_id
					`.execute(tx);
				if (!chat) return reject(404, "not_found");
				if (chat.turn_id) recordDocTurnChange(tx, chat.turn_id);
				return { id: chat.id };
			}),
		);
	};
}

// A search hit carries into each fork that keeps the matching turn.
const chatSearch = (pattern: string) => sql`
	matching_turns(chat_id, position) as (
		select conversation_id, position from doc_turn
		where owner_user_id = ${ACTING_USER} and state <> 'cancelled'
			and (question ilike ${pattern} or answer ->> 'text' ilike ${pattern})
		union
		select child.id, m.position
		from matching_turns m
		join doc_turn anchor on anchor.conversation_id = m.chat_id and anchor.position > m.position
		join doc_conversation child on child.forked_from_turn_id = anchor.id
			and child.owner_user_id = anchor.owner_user_id
		where child.owner_user_id = ${ACTING_USER}
	),
	matching_chats(id) as (
		select chat_id from matching_turns
		union
		select id from doc_conversation where owner_user_id = ${ACTING_USER} and title ilike ${pattern}
	),`;

function chatVisibility(session: PartnerSession, id: RawBuilder<unknown>) {
	return session?.readOnly
		? sql`and not exists (
				${branchHistory(id)}
				select ${turnsOnBranch} and t.context ? 'home_note'
			)`
		: sql``;
}

async function chatCursor(
	tx: DocTransaction,
	before: string,
	visibility: RawBuilder<unknown>,
) {
	if (!isUuid(before)) return reject(404, "not_found");
	const {
		rows: [anchor],
	} = await sql<{ created_at: string; pinned_at: string | null }>`
		select latest.created_at::text as created_at, c.pinned_at::text as pinned_at
		from doc_conversation c
		cross join lateral (${latestTurn(sql`c.id`)}) latest
		where c.owner_user_id = ${ACTING_USER} and c.id = ${before} ${visibility}
	`.execute(tx);
	if (!anchor) return reject(404, "not_found");
	return sql`and (
		chat.pinned_at is not null, coalesce(chat.pinned_at, '-infinity'), latest.created_at, chat.id
	) < (
		${anchor.pinned_at !== null}, ${anchor.pinned_at ?? "-infinity"}::timestamptz,
		${anchor.created_at}::timestamptz, ${before}::uuid
	)`;
}

async function listChats(
	tx: DocTransaction,
	{
		before,
		ids: requestedIds,
		archived,
		q,
	}: Record<string, string | undefined>,
	session: PartnerSession,
): Promise<
	DocConversationList & {
		conversations: (Conversation & { unseen: boolean })[];
	}
> {
	const ids = requestedIds?.split(",");
	if (
		ids &&
		(ids.length > chatPageSize ||
			ids.some((id) => !isUuid(id)) ||
			before !== undefined)
	)
		return reject(400, "invalid_field_value", ["ids"]);
	const query = q?.trim();
	if (query && ([...query].length > 200 || query.includes("\0")))
		return reject(400, "invalid_field_value", ["q"]);
	const pattern = query && `%${query.replace(/[\\%_]/g, "\\$&")}%`;
	const selected = ids
		? sql`and chat.id = any(${ids}::uuid[])`
		: archived === "1" || archived === "true"
			? sql`and chat.archived_at is not null`
			: sql`and chat.archived_at is null`;
	const cursor =
		before === undefined
			? sql``
			: await chatCursor(tx, before, chatVisibility(session, sql`c.id`));
	// Limit conversations to the visible page before computing titles and branch status.
	const { rows } = await sql<Conversation & { unseen: boolean }>`
		with recursive ${pattern ? chatSearch(pattern) : sql``} page as materialized (
			select chat.id, chat.owner_user_id, chat.created_at, chat.forked_from_turn_id,
				chat.title, chat.pinned_at, chat.archived_at, chat.seen_at,
				latest.created_at as latest_created_at,
				latest.state as latest_state,
				latest.answer as latest_answer
			from doc_conversation chat
			cross join lateral (${latestTurn(sql`chat.id`)}) latest
			where chat.owner_user_id = ${ACTING_USER} ${cursor} ${selected}
				${chatVisibility(session, sql`chat.id`)}
				${pattern ? sql`and chat.id in (select id from matching_chats)` : sql``}
			order by chat.pinned_at desc nulls last, latest.created_at desc, chat.id desc
			limit ${chatPageSize + 1}
		),
		branch(root_id, chat_id, before_position, fork) as (
			select id, id, null::integer, forked_from_turn_id
			from page
			union all
			select b.root_id, c.id, anchor.position, c.forked_from_turn_id
			from branch b
			join doc_turn anchor on anchor.id = b.fork
			join doc_conversation c on c.id = anchor.conversation_id
			where b.fork is not null and c.owner_user_id = ${ACTING_USER}
		),
		branch_status as (
			select b.root_id as id, max(coalesce(t.answered_at, t.created_at)) as latest_answered_at,
				bool_or(t.confirmation_key is null and jsonb_typeof(t.answer -> 'proposal') = 'object') as waiting_ok
			from branch b
			join doc_turn t on t.conversation_id = b.chat_id
			where ${branchTurnFilter} and t.state = 'answered'
			group by b.root_id
		)
		select c.id, to_jsonb(c.created_at) #>> '{}' as created_at,
			${conversationTitle}, ${chatManagementFields},
			to_jsonb(c.latest_created_at) #>> '{}' as last_message_at,
			b.latest_answered_at is not null and
				(c.seen_at is null or b.latest_answered_at > c.seen_at) as unseen,
			case when c.latest_state in ('queued', 'working', 'waiting') then 'working'
				when c.latest_answer ->> 'kind' = 'clarification' or b.waiting_ok then 'waiting_ok'
			end as state
		from page c
		cross join lateral (${firstTurn}) first
		left join branch_status b on b.id = c.id
		order by c.pinned_at desc nulls last, c.latest_created_at desc, c.id desc
	`.execute(tx);
	return {
		conversations: rows.slice(0, chatPageSize),
		next_before: rows[chatPageSize]
			? (rows[chatPageSize - 1]?.id ?? null)
			: null,
	};
}

async function lockChat(tx: DocTransaction, id: string) {
	const { rows } = await sql`select id from doc_conversation
		where id = ${id} and owner_user_id = ${ACTING_USER} for no key update`.execute(
		tx,
	);
	if (!rows.length) reject(404, "not_found");
}

const turnInChat = (id: string) => sql`from doc_turn t
	where t.conversation_id = ${id} and t.owner_user_id = ${ACTING_USER}`;

async function requestSecondOpinion(c: Context<DocEnv>, id: string) {
	if (!isUuid(id)) return reject(404, "not_found");
	const body: unknown = await c.req.json().catch(() => null);
	if (!isArguments(body)) return reject(400, "invalid_json");
	const writes = ["action", "actions", "proposal"].filter((key) =>
		Object.hasOwn(body, key),
	);
	if (writes.length) return reject(422, "invalid_field_value", writes);
	const extra = unregisteredFields(Object.keys(body), [
		"idempotency_key",
		"model",
	]);
	if (extra) throw new SaveRefusal(extra);
	const key = idempotencyKey(body).toLowerCase();
	const requested = docChoice.safeParse(body.model).data;
	if (!requested) return reject(422, "invalid_field_value", ["model"]);
	const sourceId = id.toLowerCase();
	const result = await transactWithExpiry(c, async (tx) => {
		await lockDocQueue(tx, ACTING_USER);
		const requestHash = sortedHash({
			second_opinion_of: sourceId,
			model: requested,
		});
		const {
			rows: [prior],
		} = await sql<Turn & { conversation_id: string; request_hash: string }>`
			with ${actingLink}
			select ${turnFields}, t.conversation_id, t.request_hash
			from doc_turn t cross join link
			where t.owner_user_id = ${ACTING_USER} and t.idempotency_key = ${key}
		`.execute(tx);
		if (prior) {
			const { conversation_id, request_hash, ...turn } = prior;
			if (request_hash !== requestHash) return reject(409, "key_reuse");
			return { conversation_id, turn: await projectTurnContext(tx, turn) };
		}
		const {
			rows: [source],
		} = await sql<
			Pick<
				Turn,
				"state" | "answered_by" | "answered_model" | "context" | "question"
			> & { conversation_id: string; owner_user_id: string }
		>`
			select t.conversation_id, t.owner_user_id, t.state, t.question,
				case when t.context ? 'second_opinion_of'
					then nullif(t.context - 'second_opinion_of' - 'opinion_model', '{}'::jsonb)
					else t.context end as context,
				t.answer -> 'answered_model' as answered_model,
				case when t.state = 'answered' then case when to_jsonb(t) ? 'answered_by'
					then to_jsonb(t) ->> 'answered_by' else 'mac' end end as answered_by
			from doc_turn t
			where t.owner_user_id = ${ACTING_USER} and t.id = ${sourceId}
		`.execute(tx);
		if (!source || (await isWeeklyConversation(tx, source.conversation_id)))
			return reject(404, "not_found");
		if (
			source.state !== "answered" ||
			!source.answered_by ||
			source.answered_by === "mac"
		)
			return reject(409, "turn_in_progress");
		const { conversation_id, owner_user_id } = source;
		const link = await docLinkPresence(tx, owner_user_id);
		const first = source.answered_model ?? {
			provider: source.answered_by,
			model: null,
		};
		const model =
			link.connected && secondOpinionChoice(first, requested, link.providers);
		if (!model) return reject(422, "invalid_field_value", ["model"]);
		await lockChat(tx, conversation_id);
		const {
			rows: [queue],
		} = await sql<{ position: number; busy: boolean }>`
			select coalesce(max(position), 0) + 1 as position,
				coalesce(bool_or(state in ('queued', 'working', 'waiting')), false) as busy
			from doc_turn where owner_user_id = ${ACTING_USER} and conversation_id = ${conversation_id}
		`.execute(tx);
		if (!queue || queue.busy) return reject(409, "turn_in_progress");
		const context = {
			...opinionContext(source.context),
			second_opinion_of: sourceId,
			opinion_model: model,
		};
		const {
			rows: [turn],
		} = await sql<Turn>`
			with t as (
				insert into doc_turn
					(conversation_id, owner_user_id, position, idempotency_key, request_hash, question, context, state)
				values (${conversation_id}, ${ACTING_USER}, ${queue.position}, ${key},
					${requestHash}, ${source.question}, ${context}, 'queued')
				returning *
			), ${actingLink}
			select ${turnFields} from t cross join link`.execute(tx);
		if (!turn) throw new Error("Doc reservation returned no turn");
		recordDocTurnChange(tx, turn.id, "queued");
		return { conversation_id, turn: await projectTurnContext(tx, turn) };
	});
	return c.json(result, result.turn.state === "answered" ? 200 : 202);
}

function opinionContext(context: Turn["context"]) {
	if (!isArguments(context)) return null;
	const {
		home_note: _homeNote,
		tour_evidence: _tourEvidence,
		knowledge_draft: _knowledgeDraft,
		debrief: _debrief,
		...current
	} = context;
	return current;
}

async function requireEmailQuote(tx: DocTransaction, quote: EmailQuoteContext) {
	const result = await validateEmailQuoteContext(tx, ACTING_USER, quote);
	if (result === "not_found") reject(404, "not_found");
	if (result === "span_mismatch")
		reject(422, "invalid_field_value", ["context.quote"]);
}

async function requireDocumentClause(
	tx: DocTransaction,
	clause: DocumentClauseContext,
) {
	const result = await validateDocumentClauseContext(tx, clause);
	if (result === "not_found") reject(404, "not_found");
	if (result === "hash_mismatch")
		reject(422, "invalid_field_value", ["context.clause.content_hash"]);
	if (result === "page_mismatch")
		reject(422, "invalid_field_value", ["context.clause.page"]);
	if (result === "range_mismatch")
		reject(422, "invalid_field_value", ["context.clause.range"]);
	if (result === "quote_mismatch")
		reject(422, "invalid_field_value", ["context.clause.quote"]);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function withholdClauseProposal(answer: unknown) {
	if (!isPlainRecord(answer) || !isPlainRecord(answer.proposal)) return answer;
	const { subject: _subject, body: _body, ...proposal } = answer.proposal;
	return { ...answer, proposal: { ...proposal, unavailable: true as const } };
}

function projectClauseEmailCard<T extends { subject: string; body: string }>(
	card: T,
	comments: ProjectedClauseDraftComment[] | undefined,
) {
	if (!comments) return card;
	if (isClauseCommentsUnavailable(comments)) {
		const { subject: _subject, body: _body, ...rest } = card;
		return { ...rest, unavailable: true as const, comments };
	}
	return { ...card, comments };
}

function publicTurn<T extends Pick<Turn, "context">>(turn: T): T {
	if (!isArguments(turn.context) || !("email_workbench" in turn.context))
		return turn;
	const { email_workbench: _internal, ...context } = turn.context;
	return { ...turn, context };
}
async function projectTurnContext<
	T extends Pick<Turn, "id" | "context" | "answer" | "confirmation">,
>(tx: DocTransaction, rawTurn: T, owner?: string): Promise<T> {
	const turn = needsDocEvidenceAccess(rawTurn.answer)
		? await projectDocEvidence(
				tx,
				owner ?? (await ownerIdForProjection(tx)),
				rawTurn,
			)
		: rawTurn;
	const quote = emailQuoteContext.safeParse(turn.context).data;
	if (quote)
		return {
			...turn,
			context: await projectEmailQuoteContext(tx, ACTING_USER, quote),
		};
	const clause = documentClauseContext.safeParse(turn.context).data;
	if (clause)
		return {
			...turn,
			context: await projectDocumentClauseContext(tx, clause),
		};
	const clauseDraft = storedClauseDraftContext.safeParse(turn.context).data;
	if (clauseDraft) {
		const [comments] = await projectClauseDraftCommentsList(tx, [clauseDraft]);
		const projected = comments ?? [];
		return {
			...turn,
			context: { ...clauseDraft, comments: projected },
			...(isClauseCommentsUnavailable(projected) &&
				"answer" in turn && { answer: withholdClauseProposal(turn.answer) }),
		};
	}
	return publicTurn(turn);
}

async function ownerIdForProjection(tx: DocTransaction) {
	const {
		rows: [actor],
	} = await sql<{ id: string }>`select ${ACTING_USER} as id`.execute(tx);
	if (!actor?.id) return reject(404, "not_found");
	return actor.id;
}

async function playbookChoices(tx: DocTransaction, turn: Turn | undefined) {
	if (
		!turn?.context ||
		turn.second_opinion_of ||
		!isArguments(turn.answer) ||
		turn.answer.kind !== "clarification"
	)
		return;
	const access = await readClaimContextAccess(
		tx,
		await ownerIdForProjection(tx),
		turn.context,
	);
	if (!access.complete) return;
	const task = await taskGuidance(tx, turn.context);
	if (task?.status !== "ambiguous") return;
	return [
		...new Map(
			task.choices.map(({ item_id, version, title }) => [
				item_id,
				{ item_id, version, title },
			]),
		).values(),
	];
}

async function projectTurnContexts<
	T extends Pick<Turn, "id" | "context" | "answer" | "confirmation">,
>(
	tx: DocTransaction,
	turns: T[],
): Promise<{
	turns: T[];
	clauseDraftComments: Map<string, ProjectedClauseDraftComment[]>;
}> {
	if (turns.some(({ answer }) => needsDocEvidenceAccess(answer))) {
		const owner = await ownerIdForProjection(tx);
		turns = await Promise.all(
			turns.map((turn) => projectDocEvidence(tx, owner, turn)),
		);
	}
	turns = turns.map(publicTurn);
	const quoted: { index: number; quote: EmailQuoteContext }[] = [];
	const claused: { index: number; clause: DocumentClauseContext }[] = [];
	const clauseDrafts: { index: number; draft: StoredClauseDraftContext }[] = [];
	for (const [index, turn] of turns.entries()) {
		const quote = emailQuoteContext.safeParse(turn.context).data;
		if (quote) {
			quoted.push({ index, quote });
			continue;
		}
		const clause = documentClauseContext.safeParse(turn.context).data;
		if (clause) {
			claused.push({ index, clause });
			continue;
		}
		const clauseDraft = storedClauseDraftContext.safeParse(turn.context).data;
		if (clauseDraft) clauseDrafts.push({ index, draft: clauseDraft });
	}
	const clauseDraftComments = new Map<string, ProjectedClauseDraftComment[]>();
	if (!quoted.length && !claused.length && !clauseDrafts.length)
		return { turns, clauseDraftComments };
	const next = [...turns];
	if (quoted.length) {
		const projected = await projectEmailQuoteContexts(
			tx,
			ACTING_USER,
			quoted.map(({ quote }) => quote),
		);
		for (const [i, { index }] of quoted.entries()) {
			const turn = next[index];
			if (turn)
				next[index] = { ...turn, context: projected[i] ?? turn.context };
		}
	}
	if (claused.length) {
		const projected = await projectDocumentClauseContexts(
			tx,
			claused.map(({ clause }) => clause),
		);
		for (const [i, { index }] of claused.entries()) {
			const turn = next[index];
			if (turn)
				next[index] = { ...turn, context: projected[i] ?? turn.context };
		}
	}
	if (clauseDrafts.length) {
		const projected = await projectClauseDraftCommentsList(
			tx,
			clauseDrafts.map(({ draft }) => draft),
		);
		for (const [i, { index, draft }] of clauseDrafts.entries()) {
			const turn = next[index];
			if (!turn) continue;
			const comments = projected[i] ?? [];
			clauseDraftComments.set(turn.id, comments);
			next[index] = {
				...turn,
				context: { ...draft, comments },
				...(isClauseCommentsUnavailable(comments) && {
					answer: withholdClauseProposal(turn.answer),
				}),
			};
		}
	}
	return { turns: next, clauseDraftComments };
}

type BranchTurn = Pick<Turn, "id" | "position" | "state" | "context">;

async function forkChat(
	tx: DocTransaction,
	conversation: string,
	edit: HistoricalEdit,
	key: string,
	requestHash: string,
) {
	const {
		rows: [anchor],
	} = await sql<BranchTurn>`${branchHistory(conversation)}
		select t.id, t.position, t.state, nullif(t.context-'home_note','{}'::jsonb) as context ${turnsOnBranch}
		and t.id = ${edit.turn_id}`.execute(tx);
	if (!anchor) return reject(404, "not_found");
	if (
		anchor.state !== "answered" &&
		anchor.state !== "failed" &&
		anchor.state !== "cancelled"
	)
		return reject(409, "turn_in_progress");

	const { rows: later } = await sql<{
		id: string;
		question: string;
		state: Turn["state"];
		claim_id: string | null;
		claim_state: Parameters<typeof discardDocReuse>[2];
		confirmation_key: string | null;
		requeued_at: string | null;
		cancel_requested: boolean | null;
	}>`select t.id, t.question, t.state, t.claim_id, t.claim_state, t.confirmation_key, t.requeued_at::text,
		t.claim_state @> '{"cancel_requested":true}' as cancel_requested
		${turnInChat(conversation)} and t.position > ${anchor.position}
		order by t.position for no key update of t`.execute(tx);
	const pending = later
		.filter(
			({ state }) =>
				state === "queued" || state === "working" || state === "waiting",
		)
		.map(({ id, question, state }) => ({ id, question, state }));
	const review_token = sortedHash({ key, requestHash, later });
	const changed =
		edit.review_token !== undefined && edit.review_token !== review_token;
	if (changed || (pending.length && edit.review_token === undefined))
		throw new SaveRefusal(
			new Refusal(409, changed ? "version_conflict" : "turn_in_progress", {
				review_token,
				pending_turns: pending,
			}),
		);

	if (pending.length) {
		for (const { state, claim_state } of later) {
			if (state === "working")
				await discardDocReuse(tx, ACTING_USER, claim_state);
		}
		await sql`update doc_turn set state = 'cancelled', cancelled_while_waiting = state = 'waiting',
			claim_id = null, claim_until = null, claim_state = null
			where owner_user_id = ${ACTING_USER} and id = any(${pending.map(({ id }) => id)}::uuid[])`.execute(
			tx,
		);
		for (const { id } of pending) recordDocTurnChange(tx, id, "cancelled");
	}

	const branch = await tx
		.insertInto("doc_conversation")
		.values({
			owner_user_id: ACTING_USER,
			forked_from_turn_id: anchor.id,
			forked_from_conversation_id: conversation,
		})
		.returning("id")
		.executeTakeFirstOrThrow();
	return { id: branch.id, anchor };
}

async function lockReservation(tx: DocTransaction, key: string) {
	await lockDocQueue(tx, ACTING_USER);
	await sql`select pg_advisory_xact_lock(hashtextextended(
		'doc:' || ${ACTING_USER}::text || ':' || ${key}, 0))`.execute(tx);
	return tx
		.selectFrom("doc_turn")
		.select(["id", "conversation_id", "request_hash"])
		.where("owner_user_id", "=", ACTING_USER)
		.where("idempotency_key", "=", key)
		.executeTakeFirst();
}

async function reserveHome(
	tx: DocTransaction,
	command: z.infer<typeof homeCommand>,
	conversation_id: string,
	turn_id: string,
) {
	const key = command.idempotency_key;
	if (await lockReservation(tx, key)) reject(409, "key_reuse");
	if (command.action !== "leave") await lockChat(tx, conversation_id);
	const { binding, question } = await bindHomeCommand(tx, command);
	if (command.action === "leave")
		await tx
			.insertInto("doc_conversation")
			.values({ id: conversation_id, owner_user_id: ACTING_USER })
			.execute();
	await tx
		.insertInto("doc_turn")
		.values({
			id: turn_id,
			conversation_id,
			owner_user_id: ACTING_USER,
			position: nextPosition(conversation_id),
			idempotency_key: key,
			request_hash: sortedHash({ mode: "home-doc-note", command, binding }),
			question,
			context: { home_note: binding },
			state: "queued",
		})
		.execute();
	recordDocTurnChange(tx, turn_id, "queued");
}

async function submitHomeNote(c: Context<DocEnv>) {
	const params = new URL(c.req.url).searchParams;
	if (
		!c.get("partner") ||
		c.get("partnerSession")?.readOnly ||
		c.get("stamp")?.job ||
		c.req.header("Engine-Job") !== undefined ||
		params.has("cover")
	)
		return reject(403, "AUTHORIZATION_REFUSED");
	if (
		!/^application\/json(?:;|$)/i.test(c.req.header("Content-Type") ?? "") ||
		params.size
	)
		return reject(400, "invalid_json");
	const body: unknown = await c.req.json().catch(() => null);
	const parsed = homeCommand.safeParse(body);
	if (!parsed.success) return reject(400, "invalid_field_value");
	const command = parsed.data;
	if (command.action !== "retry")
		command.question = docQuestion(command.question);
	const result = await transact(c, async (tx) => {
		const { rows } =
			await sql`select 1 where knowledge_partner() is not null`.execute(tx);
		if (!rows.length) return reject(403, "AUTHORIZATION_REFUSED");
		const conversation_id =
			command.action === "leave"
				? crypto.randomUUID()
				: command.conversation_id;
		const turn_id = crypto.randomUUID();
		// A different partner's receipt is invisible under RLS. Let its unique key win before checking the source.
		return saveNextChange(
			tx,
			{
				verb: "home-doc-note",
				args: command,
				stamp: { user: c.get("partner").slug },
				partnerReceipt: true,
			},
			async () => ({ conversation_id, turn_id }),
			async (tx, receipt) => {
				if (!receipt.replayed)
					await reserveHome(tx, command, conversation_id, turn_id);
				return receipt;
			},
		);
	});
	return c.json(result, 202);
}

const compositionTitles = {
	email: "Reply draft",
	deal: "New email",
	lead: "New email",
	vendor: "New email",
	weekly_update: "Weekly update",
} as const;

// One turn per weekly copy: a retry reopens it, never a second draft.
async function reserveWeekly(tx: DocTransaction, request: WeeklyComposition) {
	await lockDocQueue(tx, ACTING_USER);
	const owner = await ownerIdForProjection(tx);
	const copy = await lockWeeklyCopy(tx, owner, request.target.id);
	if (!copy) return reject(404, "not_found");
	if (!copy.turn_id) {
		const reserved = await reserve(
			tx,
			{ key: request.idempotency_key, args: { question: request.instruction } },
			{ composition: request },
		);
		await bindWeeklyTurn(tx, request.target.id, reserved.turn.id);
		return reserved;
	}
	const {
		rows: [bound],
	} = await sql<{
		conversation_id: string;
		state: string;
		context: unknown;
		question: string;
	}>`select conversation_id, state, context, question from doc_turn
		where id = ${copy.turn_id} and owner_user_id = ${ACTING_USER} for update`.execute(
		tx,
	);
	const context = weeklyContext.safeParse(bound?.context).data;
	if (!bound || !context) return reject(404, "not_found");
	if (bound.state === "failed") {
		const { basis, revision, facts } = context.email_workbench;
		const current = await weeklyWriting(
			tx,
			owner,
			{ id: context.id, revision, facts },
			bound.question,
		);
		if (
			current instanceof Refusal ||
			current.clarify ||
			current.basis !== basis
		)
			return reject(409, "draft_changed");
		await sql`update doc_turn set state = 'queued'
			where id = ${copy.turn_id} and owner_user_id = ${ACTING_USER}`.execute(
			tx,
		);
		recordDocTurnChange(tx, copy.turn_id, "queued");
	}
	return {
		conversation_id: bound.conversation_id,
		turn: await projectTurnContext(
			tx,
			await reservedTurn(tx, bound.conversation_id, copy.turn_id),
		),
	};
}

const nextPosition = (conversation_id: string) => sql<number>`(
	select coalesce(max(position), 0) + 1 from doc_turn
	where conversation_id = ${conversation_id} and owner_user_id = ${ACTING_USER}
)`;

async function reservedTurn(
	tx: DocTransaction,
	conversation_id: string,
	id: string,
) {
	const {
		rows: [turn],
	} = await sql<Turn>`with ${actingLink}
			select ${turnFields}
			from doc_turn t cross join link
			where t.conversation_id = ${conversation_id} and t.owner_user_id = ${ACTING_USER}
				and t.id = ${id}`.execute(tx);
	if (!turn) return reject(404, "not_found");

	return turn;
}

async function reserve(
	tx: DocTransaction,
	{ key, args, edit, files, knowledgeDraft, debrief }: Ask,
	{
		skillLaunch,
		staged,
		standing = false,
		composition,
	}: {
		composition?: Compose | WeeklyComposition;
		skillLaunch?: "button" | "composer";
		staged?: StagedQuestionFiles | undefined;
		standing?: boolean;
	} = {},
) {
	const request_hash = sortedHash(
		composition ??
			(skillLaunch === "button"
				? { context: args.context, conversation_id: args.conversation_id }
				: edit
					? { ...args, edit_from: edit.turn_id }
					: files
						? { ...args, files: files.map(({ metadata }) => metadata) }
						: args),
	);
	const prior = await lockReservation(tx, key);
	if (prior && prior.request_hash !== request_hash) reject(409, "key_reuse");

	const existing = prior?.conversation_id ?? args.conversation_id;
	if (existing) await lockChat(tx, existing);
	if (!prior && existing && (await isWeeklyConversation(tx, existing)))
		reject(400, "invalid_field_value", ["conversation_id"]);
	const fork =
		existing && edit && !prior
			? await forkChat(tx, existing, edit, key, request_hash)
			: undefined;
	const conversation_id =
		fork?.id ??
		existing ??
		(
			await tx
				.insertInto("doc_conversation")
				.values({
					owner_user_id: ACTING_USER,
					...(composition && {
						title: compositionTitles[composition.target.kind],
					}),
				})
				.returning("id")
				.executeTakeFirstOrThrow()
		).id;
	const {
		rows: [latest],
	} = await sql<
		Pick<Turn, "id" | "state" | "second_opinion_of" | "context"> & {
			session_vendor_id: string | null;
		}
	>`select t.id, t.state,
		t.context ->> 'second_opinion_of' as second_opinion_of,
		case when t.context ? 'second_opinion_of'
			then nullif(t.context - 'second_opinion_of' - 'opinion_model', '{}'::jsonb)
			else t.context end as context,
		(select s.vendor_id from doc_skill_session s
			where s.conversation_id = t.conversation_id and s.owner_user_id = t.owner_user_id
				and s.skill = 'vendor_outreach') as session_vendor_id
		${turnInChat(conversation_id)}
		and not t.cancelled_while_waiting order by t.position desc limit 1`.execute(
		tx,
	);
	if (prior) {
		const turn = await reservedTurn(tx, conversation_id, prior.id);
		if (
			composition ||
			turn.state !== "failed" ||
			skillLaunch === "button" ||
			files
		)
			return {
				conversation_id,
				turn: await projectDebrief(
					tx,
					await projectTurnContext(tx, turn),
					debrief,
				),
			};
		if (latest?.id !== turn.id) reject(409, "turn_superseded");
		const bound = draftContext.safeParse(turn.context).data;
		if (bound) await requirePendingDocDraft(tx, bound);
		const revision = docEmailContext.safeParse(turn.context).data;
		if (revision) await requireDocEmailRevision(tx, revision, conversation_id);
		const emailQuote = emailQuoteContext.safeParse(turn.context).data;
		if (emailQuote) await requireEmailQuote(tx, emailQuote);
		const documentClause = documentClauseContext.safeParse(turn.context).data;
		if (documentClause) await requireDocumentClause(tx, documentClause);
		const queued = await sql<Turn>`
			with t as (
				update doc_turn set state = 'queued'
				where id = ${turn.id} and owner_user_id = ${ACTING_USER}
				returning *
			), ${actingLink}
			select ${turnFields} from t cross join link`.execute(tx);
		if (!queued.rows[0]) throw new Error("Doc retry returned no turn");
		recordDocTurnChange(tx, turn.id, "queued");
		return {
			conversation_id,
			turn: await projectTurnContext(tx, queued.rows[0]),
		};
	}

	const active = latest?.state === "working" || latest?.state === "queued";
	if (active && isHomeDocTurn(latest.context)) reject(409, "turn_in_progress");
	if (skillLaunch && (active || latest?.state === "waiting"))
		reject(409, "turn_in_progress");
	if (latest?.state === "waiting") throw new DocTurnConflict("turn_waiting");
	if (args.context?.kind === "comparison") {
		for (const pick of args.context.records) {
			if (!(await readDocRecordPick(tx, pick))) reject(404, "not_found");
		}
	}
	const requested = draftReference.safeParse(args.context).data;
	const {
		rows: [previousAsk],
	} = latest?.second_opinion_of
		? await sql<
				Pick<Turn, "context">
			>`select t.context ${turnInChat(conversation_id)}
			and not t.cancelled_while_waiting and not coalesce(t.context ? 'second_opinion_of', false)
			order by t.position desc limit 1`.execute(tx)
		: { rows: [latest] };
	const previousTurn = standing ? undefined : (fork?.anchor ?? previousAsk);
	const previous = draftContext.safeParse(
		withoutCapabilities(previousTurn?.context),
	).data;
	const previousRevision = docEmailContext.safeParse(
		previousTurn?.context,
	).data;
	const skill: z.infer<typeof turnSkillContext> | undefined =
		!standing && latest?.session_vendor_id
			? {
					kind: "vendor",
					id: latest.session_vendor_id,
					skill: "vendor_outreach",
				}
			: previousRevision
				? (await skillSessionStatus(tx, previousRevision)).conversation_id ===
					conversation_id
					? previousRevision
					: undefined
				: turnSkillContext.safeParse(previousTurn?.context).data;
	const requestedSkill =
		args.context && "skill" in args.context ? args.context : undefined;
	const revision = docEmailContext.safeParse(args.context).data;
	if (revision && fork) reject(404, "not_found");
	const revisionDraft = revision
		? await requireDocEmailRevision(tx, revision, conversation_id)
		: undefined;
	const planRevision = Boolean(revisionDraft?.plan_line_key);
	if (
		args.context &&
		!skillLaunch &&
		!planRevision &&
		(skill || requestedSkill) &&
		(!skill ||
			requestedSkill?.kind !== skill.kind ||
			requestedSkill.id !== skill.id ||
			requestedSkill.skill !== skill.skill)
	)
		reject(400, "invalid_field_value", ["context"]);
	const inheritedSkill = skill && {
		kind: skill.kind,
		id: skill.id,
		skill: skill.skill,
	};
	let context = standing
		? { standing_job: true }
		: (args.context ?? inheritedSkill ?? null);
	const ref = requested ?? (planRevision ? undefined : previous);
	if (ref) {
		if (
			previousTurn &&
			(!previous || (args.context && requested?.id !== previous.id))
		)
			reject(400, "invalid_field_value", ["context"]);
		const { id, activity_id, mailbox_user_id, revision } =
			await requirePendingDocDraft(tx, {
				id: ref.id,
				version: requested?.version,
			});
		const bound = {
			kind: ref.kind,
			id,
			...(requested?.playbook_choice && {
				playbook_choice: requested.playbook_choice,
			}),
			activity_id,
			mailbox_user_id,
			version: revision,
		};
		context = bound;
	}
	const emailQuote = emailQuoteContext.safeParse(context).data;
	if (emailQuote) await requireEmailQuote(tx, emailQuote);
	const documentClause = documentClauseContext.safeParse(context).data;
	if (documentClause) await requireDocumentClause(tx, documentClause);
	const tourAsk = tourAskContext.safeParse(context).data;
	const stop = tourAsk
		? (
				await readSavedDealTour(tx, tourAsk.id, tourAsk.tour_turn_id)
			)?.stops.find(({ kind }) => kind === tourAsk.tour_stop)
		: undefined;
	if (tourAsk && !stop) reject(404, "not_found");
	const boundContext = stop
		? {
				...stop.ask_about_this,
				tour_evidence: {
					kind: stop.kind,
					text: stop.text,
					sources: stop.sources,
				},
			}
		: context;
	const capableContext =
		knowledgeDraft &&
		!standing &&
		!skillLaunch &&
		!(boundContext && "skill" in boundContext)
			? { ...boundContext, knowledge_draft: true }
			: boundContext;
	const prepared = composition
		? await prepareComposition(tx, await ownerIdForProjection(tx), composition)
		: undefined;
	const turnContext = prepared
		? prepared.context
		: debrief &&
				args.context?.kind === "deal" &&
				recordContext.safeParse(args.context).success &&
				!skillLaunch &&
				!standing
			? { ...capableContext, debrief: true }
			: capableContext;
	const answer = prepared
		? prepared.answer
		: active || revision || files || standing || emailQuote || documentClause
			? null
			: await proposeDocPreference(tx, args.question);
	const state = active ? "waiting" : answer ? "answered" : "queued";
	const position = fork?.anchor.position ?? nextPosition(conversation_id);
	const {
		rows: [turn],
	} = await sql<Turn>`
		with t as (
			insert into doc_turn
				(conversation_id, owner_user_id, position, idempotency_key, request_hash, question, context, state, answer, has_question_files
					${answer ? sql`, answered_by` : sql``})
			values (${conversation_id}, ${ACTING_USER}, ${position}, ${key},
				${request_hash}, ${args.question}, ${turnContext}, ${state}, ${answer}, ${Boolean(files)}
				${answer ? sql`, null` : sql``})
			returning *
		), ${actingLink}
		select ${turnFields} from t cross join link`.execute(tx);
	if (!turn) throw new Error("Doc reservation returned no turn");
	if (files) {
		if (!staged) return reject(503, "database_unavailable");
		await fileQuestionFiles(tx, turn.id, staged);
	}
	recordDocTurnChange(tx, turn.id, state);
	return { conversation_id, turn: await projectTurnContext(tx, turn) };
}

type SkillStatus = {
	conversation_id: string | null;
	state: "not_started" | "working" | "waiting_on_you" | "done";
	completed_at: string | null;
};

async function skillSessionStatus(
	tx: DocTransaction,
	context: DocSkillContext,
) {
	if (context.kind === "vendor") return vendorOutreachSession(tx, context.id);
	const {
		rows: [row],
	} = await sql<SkillStatus>`
		select s.conversation_id,
			case when t.state in ('queued', 'working', 'waiting') then 'working'
				when t.state = 'answered' and completed.at is not null then 'done'
				when t.answer ->> 'kind' = 'clarification'
					or (t.confirmation_key is null and jsonb_typeof(t.answer -> 'proposal') = 'object')
				then 'waiting_on_you'
				else 'not_started'
			end as state,
			case when t.state = 'answered' then completed.at end as completed_at
		from doc_skill_session s
		join lateral (
			select t.state, t.position, t.answer, t.confirmation_key
			from doc_turn t where t.conversation_id = s.conversation_id
				and t.owner_user_id = s.owner_user_id and not t.cancelled_while_waiting
				and not coalesce(t.context ? 'second_opinion_of', false)
				and not coalesce(t.context @> '{"standing_job":true}'::jsonb, false)
			order by t.position desc limit 1
		) t on true
		cross join lateral (select coalesce(
			t.answer ->> 'tour_saved_at',
			t.answer ->> 'skill_preview_saved_at',
			case when t.position = s.completed_position then to_jsonb(s.completed_at) #>> '{}' end
		) as at) completed
		where s.owner_user_id = ${ACTING_USER} and s.skill = ${context.skill}
			and ${sql.ref(context.kind === "deal" ? "s.deal_id" : "s.lead_id")} = ${context.id}
	`.execute(tx);
	return (
		row ?? { conversation_id: null, state: "not_started", completed_at: null }
	);
}

function lockSkillSession(tx: DocTransaction, { skill, id }: DocSkillContext) {
	return sql`select pg_advisory_xact_lock(hashtextextended(
		'doc-skill:' || ${ACTING_USER}::text || ':' || ${skill} || ':' || ${id}, 0))`.execute(
		tx,
	);
}

async function createSkillConversation(
	tx: DocTransaction,
	{ kind, id, skill }: DocSkillContext,
) {
	const { id: conversation } = await tx
		.insertInto("doc_conversation")
		.values({ owner_user_id: ACTING_USER })
		.returning("id")
		.executeTakeFirstOrThrow();
	await sql`insert into doc_skill_session (conversation_id, owner_user_id, skill, deal_id, lead_id, vendor_id)
		values (${conversation}, ${ACTING_USER}, ${skill},
			${kind === "deal" ? id : null}, ${kind === "lead" ? id : null},
			${kind === "vendor" ? id : null})`.execute(tx);
	return conversation;
}

async function launchSkill(
	tx: DocTransaction,
	context: DocSkillContext,
	launch: { key: string; rerun: boolean; question?: string },
) {
	const current = await skillSessionStatus(tx, context);
	if (current.conversation_id && !launch.rerun) return current;
	const conversation_id =
		current.conversation_id ?? (await createSkillConversation(tx, context));
	const question =
		launch.question ?? `${skillTitles[context.skill]} for this ${context.kind}`;
	await reserve(
		tx,
		{ key: launch.key, args: { question, conversation_id, context } },
		{ skillLaunch: "button" },
	);
	return skillSessionStatus(tx, context);
}

async function reserveComposerTurn(
	tx: DocTransaction,
	request: Ask,
	staged?: StagedQuestionFiles,
) {
	const skill =
		!request.args.conversation_id &&
		docSkillContext.safeParse(request.args.context).data;
	if (!skill) return reserve(tx, request, { staged });

	await lockSkillSession(tx, skill);
	if (skill.kind === "vendor") {
		const vendor = await readVendorOutreach(tx, skill.id);
		if (!vendor) return reject(404, "not_found");
		const { readiness, hold_reason } = vendorOutreachReadiness(vendor);
		if (readiness !== "ready")
			throw new SaveRefusal(
				new Refusal(409, "target_changed", { readiness, hold_reason }),
			);
	} else if (!(await readDocRecordPick(tx, skill))) {
		return reject(404, "not_found");
	}
	const current = await skillSessionStatus(tx, skill);
	const conversation_id =
		current.conversation_id ?? (await createSkillConversation(tx, skill));
	return reserve(
		tx,
		{ ...request, args: { ...request.args, conversation_id } },
		{ staged, skillLaunch: "composer" },
	);
}

async function skillSession(c: Context<DocEnv>, start: boolean) {
	const parsed = docSkillContext.safeParse(c.req.param());
	if (!parsed.success)
		return reject(400, "invalid_field_value", ["skill", "kind", "id"]);
	const context = parsed.data;
	let launch: { key: string; rerun: boolean } | undefined;
	if (start) {
		const body: unknown = await c.req.json().catch(() => null);
		if (!isArguments(body)) return reject(400, "invalid_json");
		const extra = unregisteredFields(Object.keys(body), [
			"idempotency_key",
			"rerun",
		]);
		if (extra) throw new SaveRefusal(extra);
		if (body.rerun !== undefined && typeof body.rerun !== "boolean")
			return reject(400, "invalid_field_value", ["rerun"]);
		launch = {
			key: idempotencyKey(body).toLowerCase(),
			rerun: body.rerun === true,
		};
	}
	return c.json(
		await transactWithExpiry(c, async (tx) => {
			if (launch) await lockSkillSession(tx, context);
			if (context.kind === "vendor") {
				const vendor = await readVendorOutreach(tx, context.id);
				if (!vendor) return reject(404, "not_found");
				const { readiness, hold_reason, eligible_contacts } =
					vendorOutreachReadiness(vendor);
				if (launch && readiness !== "ready")
					throw new SaveRefusal(
						new Refusal(409, "target_changed", { readiness, hold_reason }),
					);
				const title = [...`Email to ${vendor.name}`]
					.slice(0, conversationTitleLength)
					.join("");
				return {
					skill: context.skill,
					title,
					record: vendorOutreachSource(vendor),
					readiness,
					hold_reason,
					eligible_contacts,
					...(launch
						? await launchSkill(tx, context, { ...launch, question: title })
						: await vendorOutreachSession(tx, context.id)),
				};
			}
			const record = await readDocRecordPick(tx, context);
			if (!record) return reject(404, "not_found");
			const status = launch
				? await launchSkill(tx, context, launch)
				: await skillSessionStatus(tx, context);
			return {
				skill: context.skill,
				title: `${skillTitles[context.skill]} for ${record.label}`,
				record,
				...status,
				...(context.skill === "catch_me_up" && {
					tour: await readSavedDealTour(tx, context.id),
				}),
			};
		}),
	);
}

const vendorRecipient = z.strictObject({
	contact_id: contextId,
	email: z.string().trim().toLowerCase().min(1).max(320),
});

async function recheckVendorRecipient(c: Context<DocEnv>, id: string) {
	const vendor = contextId.safeParse(id);
	if (!vendor.success) return reject(404, "not_found");
	const parsed = vendorRecipient.safeParse(
		await c.req.json().catch(() => null),
	);
	if (!parsed.success)
		return reject(400, "invalid_field_value", ["contact_id", "email"]);
	const result = await transact(c, (tx) =>
		checkVendorOutreachRecipient(tx, vendor.data, parsed.data),
	);
	if (result === "vendor_not_found") return reject(404, "not_found");
	if (result === "ineligible")
		return reject(400, "invalid_field_value", ["contact_id", "email"]);
	if (result.readiness === "blocked")
		throw new SaveRefusal(new Refusal(409, "target_changed", result));
	return c.json(result);
}

function transactWithExpiry<T>(
	c: Context<DocEnv>,
	action: (tx: DocTransaction) => Promise<T>,
) {
	return transact(c, async (tx) => {
		await expireDocTurns(tx, ACTING_USER);
		return action(tx);
	});
}

const rollback = new Error("Read-only view rolled back");

// A read-only session sees what the partner would, but nothing it reads commits.
async function viewOnly<T>(
	connection: string,
	action: (tx: DocTransaction) => Promise<T>,
) {
	const box: { view?: { value: T } } = {};
	await nextTransaction(connection, "save", async (tx) => {
		box.view = { value: await action(tx) };
		throw rollback;
	}).catch((error: unknown) => {
		if (error !== rollback) throw error;
	});
	if (!box.view) throw new Error("Read-only view returned nothing");
	return box.view.value;
}

function transact<T>(
	c: Context<DocEnv>,
	action: (tx: DocTransaction) => Promise<T>,
) {
	const writer = c.env.DATABASE_WRITER;
	if (!writer) return reject(503, "database_unavailable");
	const stamped = async (tx: DocTransaction) => {
		await stampNextSave(tx, { user: c.get("partner").slug });
		return action(tx);
	};
	if (c.get("partnerSession")?.readOnly)
		return viewOnly(writer.connectionString, stamped);
	const live = new DocNotices(c.env.LIVE_CHANNEL);
	return live.afterCommit(
		nextTransaction(writer.connectionString, "save", live.watch(stamped)),
	);
}

const shareRecipient = z.strictObject({ recipient_user_id: contextId });
const shareReview = z.strictObject({
	review_token: z.string().regex(/^[a-f0-9]{64}$/),
});
const createShare = shareRecipient.extend(shareReview.shape);

async function shareRequest<T>(c: Context<DocEnv>, shape: z.ZodType<T>) {
	const body: unknown = await c.req.json().catch(() => null);
	if (!isArguments(body)) return reject(400, "invalid_json");
	const parsed = shape.safeParse(body);
	if (!parsed.success)
		return reject(
			422,
			"invalid_field_value",
			parsed.error.issues
				.map(({ path }) => path.join("."))
				.filter(Boolean)
				.concat(
					parsed.error.issues.flatMap((issue) =>
						issue.code === "unrecognized_keys" ? issue.keys : [],
					),
				),
		);
	return parsed.data;
}

function shareView(
	id: string,
	recipient: string | null,
	{ turns: projected, withheld_turn_count }: z.infer<typeof projectedShare>,
) {
	const turns = projected.map(({ view }) => view);
	return {
		read_only: true as const,
		turns,
		withheld_turn_count,
		review_token: sortedHash({
			id: id.toLowerCase(),
			recipient,
			turns,
			withheld_turn_count,
		}),
	};
}

async function projectCitedShareMail(
	tx: DocTransaction,
	approved: z.infer<typeof projectedShare>,
	recipient: string,
) {
	const checked = new Map<string, boolean>();
	for (const [index, { view }] of approved.turns.entries()) {
		for (const { ref } of view.answer.sources) {
			if (ref.kind !== "email") continue;
			if (!checked.has(ref.id))
				checked.set(
					ref.id,
					Boolean(await readCanonicalDocMail(tx, recipient, ref.id)),
				);
			if (!checked.get(ref.id))
				return {
					turns: approved.turns.slice(0, index),
					withheld_turn_count:
						approved.withheld_turn_count + approved.turns.length - index,
				};
		}
	}
	return approved;
}

async function shareList(c: Context<DocEnv>, conversation?: string) {
	if (conversation !== undefined && !isUuid(conversation))
		return reject(404, "not_found");
	return c.json(
		await transact(c, async (tx) => {
			if (conversation === undefined) {
				const { rows: shares } = await sql<{
					share_id: string;
					created_at: string;
				}>`
				select id as share_id, to_jsonb(created_at) #>> '{}' as created_at
				from doc_chat_share where recipient_user_id = ${ACTING_USER} and revoked_at is null
				order by created_at desc, id desc`.execute(tx);
				return { shares };
			}
			await lockChat(tx, conversation);
			const [{ rows: recipients }, { rows: shares }] = [
				await sql<{ id: string; name: string }>`
				select u.id, p.name from app_user u join party p on p.id = u.id
				where u.is_account_partner and u.id <> ${ACTING_USER} order by p.name, u.id`.execute(
					tx,
				),
				await sql<{
					share_id: string;
					recipient_user_id: string;
					created_at: string;
				}>`
				select id as share_id, recipient_user_id, to_jsonb(created_at) #>> '{}' as created_at
				from doc_chat_share where conversation_id = ${conversation}
					and owner_user_id = ${ACTING_USER} and revoked_at is null
				order by created_at desc, id desc`.execute(tx),
			];
			return { recipients, shares };
		}),
	);
}

async function previewOrCreateShare(
	c: Context<DocEnv>,
	id: string,
	create: boolean,
) {
	if (!isUuid(id)) return reject(404, "not_found");
	const request = create
		? await shareRequest(c, createShare)
		: await shareRequest(c, shareRecipient);
	return transact(c, async (tx) => {
		await lockChat(tx, id);
		if (await isWeeklyConversation(tx, id)) return reject(404, "not_found");
		const recipient = await tx
			.selectFrom("app_user")
			.select(["id", ACTING_USER.as("sender")])
			.where("id", "=", request.recipient_user_id)
			.where("id", "<>", ACTING_USER)
			.where("is_account_partner", "=", true)
			.executeTakeFirst();
		if (!recipient)
			return reject(422, "invalid_field_value", ["recipient_user_id"]);
		const { rows } = await sql<
			Parameters<typeof prepareDocShareTurn>[0] & { private_home: boolean }
		>`${branchHistory(id)}, home as (
				select min(t.position) as first_private ${turnsOnBranch} and t.context ? 'home_note'
			)
			select coalesce(t.position >= (select first_private from home), false) as private_home,
				t.id, to_jsonb(t.created_at) #>> '{}' as created_at, t.question,
				t.answer, t.context, t.share_sources, t.has_question_files,
				to_jsonb(t) @> '{"continuity_sources_complete":true}'::jsonb as continuity_sources_complete ${turnsOnBranch}
			and t.state = 'answered' and not coalesce(t.context ? 'second_opinion_of', false)
			order by t.position`.execute(tx);
		const history = JSON.stringify(
			rows
				.filter((turn) => !turn.private_home)
				.map((turn) =>
					prepareDocShareTurn({
						...turn,
						context: withoutCapabilities(turn.context),
					}),
				),
		);
		const {
			rows: [projection],
		} = await sql`
			select turns, ${rows.length}::integer - jsonb_array_length(turns) as withheld_turn_count
			from doc_share_visible_turns_v2(${history}::jsonb, ${recipient.id}::uuid) as turns
		`.execute(tx);
		let approved = projectedShare.parse(projection);
		if (
			approved.turns.some(({ view }) =>
				view.answer.sources.some(({ ref }) => ref.kind === "email"),
			)
		) {
			await setNextReadViewer(tx, recipient.id);
			approved = await projectCitedShareMail(tx, approved, recipient.id);
			await setNextReadViewer(tx, recipient.sender);
		}
		const view = shareView(id, recipient.id, approved);
		if (!("review_token" in request)) return c.json(view);
		if (request.review_token !== view.review_token)
			return reject(409, "version_conflict");
		if (!approved.turns.length)
			return reject(422, "invalid_field_value", ["review_token"]);
		const {
			rows: [share],
		} = await sql<{ share_id: string }>`
			insert into doc_chat_share (conversation_id, owner_user_id, recipient_user_id,
				approved_history, withheld_turn_count)
			values (${id}, ${ACTING_USER}, ${recipient.id}, ${JSON.stringify(approved.turns)}::jsonb,
				${approved.withheld_turn_count})
			returning id as share_id
		`.execute(tx);
		if (!share) throw new Error("Doc chat share insert returned no row");
		return c.json(share, 201);
	});
}

async function readOrContinueShare(
	c: Context<DocEnv>,
	id: string,
	continuation: boolean,
) {
	if (!isUuid(id)) return reject(404, "not_found");
	const request = continuation && (await shareRequest(c, shareReview));
	return transact(c, async (tx) => {
		const {
			rows: [share],
		} = await sql<{
			recipient: string;
		}>`select *, ${ACTING_USER} as recipient from read_doc_chat_share_v2(${id}::uuid)`.execute(
			tx,
		);
		if (!share) return reject(404, "not_found");
		const approved = await projectCitedShareMail(
			tx,
			projectedShare.parse(share),
			share.recipient,
		);
		const view = shareView(id, null, approved);
		if (!request) return c.json(view);
		if (request.review_token !== view.review_token || !approved.turns.length)
			return reject(409, "version_conflict");
		const { id: conversation_id } = await tx
			.insertInto("doc_conversation")
			.values({ owner_user_id: ACTING_USER })
			.returning("id")
			.executeTakeFirstOrThrow();
		await sql`
			insert into doc_turn (conversation_id, owner_user_id, position, idempotency_key,
				request_hash, question, state, answer, share_sources, answered_by, continuity_sources_complete)
			select ${conversation_id}, ${ACTING_USER}, position, gen_random_uuid(),
				${view.review_token}, turn #>> '{view,question}', 'answered',
				turn #> '{view,answer}', turn -> 'evidence', null,
				turn @> '{"continuity_sources_complete":true}'::jsonb
			from jsonb_array_elements(${JSON.stringify(approved.turns)}::jsonb)
				with ordinality as history(turn, position)
		`.execute(tx);
		return c.json({ conversation_id }, 201);
	});
}

async function revokeShare(c: Context<DocEnv>, id: string) {
	if (!isUuid(id)) return reject(404, "not_found");
	await shareRequest(c, z.strictObject({}));
	const share = await transact(c, async (tx) => {
		await sql`update doc_chat_share set revoked_at = clock_timestamp()
			where id = ${id} and owner_user_id = ${ACTING_USER} and revoked_at is null`.execute(
			tx,
		);
		const {
			rows: [share],
		} = await sql<{ share_id: string; revoked_at: string }>`
			select id as share_id, to_jsonb(revoked_at) #>> '{}' as revoked_at from doc_chat_share
			where id = ${id} and owner_user_id = ${ACTING_USER}`.execute(tx);
		if (!share) return reject(404, "not_found");
		return share;
	});
	return c.json(share);
}

type WaitingAsk = Pick<
	Selectable<DB["doc_turn"]>,
	"conversation_id" | "context" | "question" | "request_hash"
>;

function editedQuestionHash(turn: WaitingAsk, question: string) {
	const args = {
		conversation_id: turn.conversation_id,
		question: turn.question,
	};
	if (sortedHash(args) === turn.request_hash)
		return sortedHash({ ...args, question });
	// Saved context can be inherited or expanded from a draft reference.
	const storedContext = withoutCapabilities(turn.context);
	const draft = draftContext.safeParse(storedContext).data;
	const context = draft ? draftReference.strip().parse(draft) : storedContext;
	const explicit = { ...args, context };
	if (sortedHash(explicit) !== turn.request_hash)
		throw new Error("Waiting Doc question has inconsistent request arguments");
	return sortedHash({ ...explicit, question });
}

async function changeTurn(
	c: Context<DocEnv>,
	id: string,
	action: "cancel" | "question",
) {
	if (!isUuid(id)) return reject(404, "not_found");
	const body: unknown = await c.req.json().catch(() => null);
	if (!isArguments(body)) return reject(400, "invalid_json");
	const extra = unregisteredFields(
		Object.keys(body),
		action === "question" ? ["question"] : [],
	);
	if (extra) throw new SaveRefusal(extra);
	const question =
		action === "question" ? docQuestion(body.question) : undefined;
	const turn = await transact(c, async (tx) => {
		await lockDocQueue(tx, ACTING_USER);
		const target = sql`t.id = ${id} and t.owner_user_id = ${ACTING_USER}`;
		if (question !== undefined) {
			const {
				rows: [current],
			} = await sql<
				WaitingAsk &
					Pick<Turn, "state"> & {
						has_question_files: boolean;
						standing_job: boolean | null;
					}
			>`select t.state, t.conversation_id,
					t.context, t.question, t.request_hash, t.has_question_files,
					t.context @> '{"standing_job":true}'::jsonb as standing_job
				from doc_turn t where ${target}`.execute(tx);
			if (!current) return reject(404, "not_found");
			if (
				current.state !== "waiting" ||
				current.has_question_files ||
				current.standing_job
			)
				throw new DocTurnConflict("turn_started");
			const requestHash = editedQuestionHash(current, question);
			await sql`update doc_turn as t set question = ${question}, request_hash = ${requestHash}
					where ${target}`.execute(tx);
			if (question !== current.question)
				recordDocTurnChange(tx, id.toLowerCase());
		} else {
			const status = await stopDocTurn(tx, ACTING_USER, id);
			if (status === "not_found") return reject(404, "not_found");
			if (status === "turn_finished") throw new DocTurnConflict(status);
		}
		const {
			rows: [saved],
		} = await sql<Turn>`with ${actingLink}
				select ${turnFields}
				from doc_turn t cross join link where ${target}`.execute(tx);
		return saved ? projectTurnContext(tx, saved) : reject(404, "not_found");
	});
	return c.json({ turn });
}

async function queueStandingJob(
	tx: DocTransaction,
	id: string,
	now: string,
	manualKey?: string,
) {
	await lockDocQueue(tx, ACTING_USER);
	const reserved = await reserveStandingJob(tx, id, now, manualKey);
	if (reserved.kind !== "reserved") return reserved;
	const { occurrence } = reserved;
	const { turn } = await reserve(
		tx,
		{
			key: occurrence.id,
			args: {
				question: occurrence.instruction,
				...(occurrence.destination.kind === "existing_chat" && {
					conversation_id: occurrence.destination.conversation_id,
				}),
			},
		},
		{ standing: true },
	);
	await tx
		.updateTable("doc_standing_occurrence")
		.set({ turn_id: turn.id })
		.where("id", "=", occurrence.id)
		.execute();
	return reserved;
}

export function dispatchStandingJobs(
	connection: string,
	scheduledTime: number,
	binding?: LiveChannelBinding,
) {
	return withDecisionMail(async () => {
		const now = new Date(scheduledTime).toISOString();
		const owners = await nextTransaction(connection, "job", (tx) =>
			tx
				.selectFrom("app_user")
				.select("id")
				.where("is_account_partner", "=", true)
				.execute(),
		);
		for (const { id: owner } of owners)
			await refreshOwnerJobs(connection, owner, now, binding);
	});
}
async function refreshOwnerJobs(
	connection: string,
	owner: string,
	now: string,
	binding?: LiveChannelBinding,
) {
	await docLinkOwnerTransaction(connection, owner, (tx) =>
		readWatches(tx, now, true),
	).catch((error: unknown) => {
		console.warn("Doc watch refresh failed:", failureKind(error));
	});
	const keys = await docLinkOwnerTransaction(connection, owner, (tx) =>
		reconcileInbound(tx, owner),
	);
	for (const key of keys)
		await docLinkOwnerTransaction(connection, owner, (tx) =>
			processInboundDecision(tx, owner, key, prepareDealEmail),
		);
	await reconcileNudges(connection, owner, now, prepareDealEmail);
	const jobs = await docLinkOwnerTransaction(connection, owner, async (tx) => {
		await cleanRewrites(tx, owner);
		return tx
			.selectFrom("doc_standing_job")
			.select("id")
			.where("paused", "=", false)
			.orderBy("id")
			.execute();
	});
	for (const { id } of jobs) {
		try {
			const live = new DocNotices(binding);
			await live.afterCommit(
				docLinkOwnerTransaction(
					connection,
					owner,
					live.watch(async (tx) => {
						await expireDocTurns(tx, owner);
						await queueStandingJob(tx, id, now);
					}),
				),
			);
		} catch (error) {
			if (!(error instanceof DocTurnConflict))
				console.warn("Doc standing job failed:", failureKind(error));
		}
	}
}

const jobVersion = z.number().int().min(1).max(2_147_483_647);
const deleteStandingInput = z.strictObject({ version: jobVersion });
const runStandingInput = z.strictObject({ idempotency_key: contextId });

async function changeStandingJob(c: Context<DocEnv>, rawId?: string) {
	const id = rawId === undefined ? undefined : contextId.safeParse(rawId).data;
	if (rawId !== undefined && id === undefined) return reject(404, "not_found");
	const body: unknown = await c.req.json().catch(() => null);
	if (!isArguments(body)) return reject(400, "invalid_json");
	const { version, ...rest } = body;
	const revision = jobVersion.safeParse(version).data;
	if (id && revision === undefined)
		return reject(422, "invalid_field_value", ["version"]);
	const result = await transactWithExpiry(c, (tx) =>
		saveStandingJob(
			tx,
			id ? rest : body,
			new Date().toISOString(),
			id && revision !== undefined ? { id, version: revision } : undefined,
		),
	);
	switch (result.kind) {
		case "saved":
			return c.json(
				{ job: result.job satisfies DocStandingJob },
				id ? 200 : 201,
			);
		case "invalid":
			return reject(422, "invalid_field_value");
		case "not_found":
			return reject(404, "not_found");
		case "version_conflict":
			return reject(409, "version_conflict");
	}
}

export function docRoutes() {
	return new Hono<DocEnv>()
		.onError((error, c) => {
			if (error instanceof DocTurnConflict)
				return c.json({ error: error.code }, 409);
			if (error instanceof SaveRefusal) return refuse(c, error.refusal);
			console.warn("Doc database operation failed:", failureKind(error));
			return refuse(c, new Refusal(503, "database_unavailable"));
		})
		.get("/watches", async (c) => {
			const decisions = z
				.literal("decisions")
				.safeParse(c.req.query("view")).success;
			const now = new Date().toISOString();
			const result = await transact(c, async (tx) => ({
				items: await readWatches(tx, now, false, decisions),
				choices: optedIn.safeParse(c.req.query("choose")).success
					? await watchChoices(tx, now, decisions)
					: [],
			}));
			return c.json(result, 200, { "Cache-Control": "private, no-store" });
		})
		.post("/watches", async (c) => {
			const input: unknown = await c.req.json().catch(() => null);
			const ok = await transact(c, (tx) =>
				changeWatch(tx, input, new Date().toISOString()),
			);
			return ok ? c.json({ ok: true }) : reject(409, "version_conflict");
		})
		.get("/standing-jobs", async (c) =>
			c.json({
				jobs: (await transact(c, (tx) =>
					listStandingJobs(tx),
				)) satisfies DocStandingJob[],
			}),
		)
		.post("/standing-jobs", (c) => changeStandingJob(c))
		.post("/standing-jobs/:id", (c) => changeStandingJob(c, c.req.param("id")))
		.delete("/standing-jobs/:id", async (c) => {
			const id = c.req.param("id");
			if (!isUuid(id)) return reject(404, "not_found");
			const { version } = await shareRequest(c, deleteStandingInput);
			return transact(c, async (tx) => {
				const deleted = await tx
					.deleteFrom("doc_standing_job")
					.where("id", "=", id)
					.where("version", "=", version)
					.executeTakeFirst();
				if (deleted.numDeletedRows) return c.body(null, 204);
				if (await readStandingJob(tx, id))
					return reject(409, "version_conflict");
				return reject(404, "not_found");
			});
		})
		.post("/standing-jobs/:id/run-now", async (c) => {
			const id = c.req.param("id");
			if (!isUuid(id)) return reject(404, "not_found");
			const { idempotency_key } = await shareRequest(c, runStandingInput);
			const result = await transactWithExpiry(c, (tx) =>
				queueStandingJob(tx, id, new Date().toISOString(), idempotency_key),
			);
			if (result.kind === "reserved" || result.kind === "replayed")
				return c.json(
					{ occurrence: result.occurrence satisfies DocStandingJobOccurrence },
					result.kind === "reserved" ? 202 : 200,
				);
			if (result.kind === "not_found") return reject(404, "not_found");
			return reject(409, "turn_in_progress");
		})
		.get("/records", (c) => {
			const query = c.req.query("query")?.trim();
			if (!query) return reject(400, "missing_required", ["query"]);
			if ([...query].length > 200 || query.includes("\0"))
				return reject(400, "invalid_field_value", ["query"]);
			return answerNextRead(c, "find", async (tx) => {
				const matches = await findDocRecords(tx, query, "all");
				return {
					records: await describeDocMatches(tx, matches, true, {
						includePartyCounts: false,
					}),
				};
			});
		})
		.get("/conversations", async (c) =>
			c.json(
				await transactWithExpiry(c, (tx) =>
					listChats(tx, c.req.query(), c.get("partnerSession")),
				),
			),
		)
		.get("/conversations/:id", async (c) => {
			const id = c.req.param("id");
			const compatible = optedIn.safeParse(
				c.req.query("knowledge_draft"),
			).success;
			const debrief = optedIn.safeParse(c.req.query("debrief")).success;
			if (!isUuid(id)) return reject(404, "not_found");
			return c.json(
				await transactWithExpiry(c, async (tx) => {
					const {
						rows: [chat],
					} = await sql<
						Conversation & {
							forked_from: DocForkOrigin | null;
							seen_at: string | null;
						}
					>`select ${conversationFields},
						case when c.forked_from_turn_id is not null then jsonb_build_object(
							'conversation_id', c.forked_from_conversation_id,
							'turn_id', c.forked_from_turn_id, 'revised_turn_id', first.id)
						end as forked_from
						${conversationRows} and c.id = ${id}
						${chatVisibility(c.get("partnerSession"), sql`c.id`)}`.execute(tx);
					if (!chat) return reject(404, "not_found");
					const { forked_from, ...conversation } = chat;
					const { rows: turns } = await sql<
						Turn & { is_home: boolean }
					>`${branchHistory(id)}, ${actingLink}
						select ${turnFields}, t.context ? 'home_note' as is_home
						from branch b join doc_turn t on t.conversation_id = b.chat_id
						cross join link
						where ${branchTurnFilter}
						order by t.position`.execute(tx);
					const child_jobs = await listChildJobs(tx, id);
					const approvals = turns.some((turn) => turn.state === "working")
						? await pendingDocApprovals(tx, id)
						: undefined;
					const filingIds = await readDocLocalFilingIds(
						tx,
						turns.map(({ id }) => id),
					);
					const emailDrafts = await readDocEmailCards(
						tx,
						turns.map((turn) => turn.id),
					);
					const { turns: projectedTurns, clauseDraftComments } =
						await projectTurnContexts(
							tx,
							turns.map(({ is_home, ...t }) =>
								is_home ? { ...t, home_note: true as const } : t,
							),
						);
					const visible: Turn[] = [];
					for (const turn of projectedTurns)
						visible.push(await projectDebrief(tx, turn, debrief));
					const latest = visible.at(-1);
					const choices = await playbookChoices(tx, latest);
					return {
						conversation,
						child_jobs,
						forked_from,
						turns: visible.map((turn) => {
							const approval = approvals?.get(turn.id);
							const rawEmailDraft = emailDrafts.get(turn.id);
							const email_draft = rawEmailDraft
								? projectClauseEmailCard(
										rawEmailDraft,
										clauseDraftComments.get(turn.id),
									)
								: undefined;
							return {
								...projectKnowledgeDraft(turn, compatible),
								...(rawEmailDraft?.unavailable && {
									answer: isArguments(turn.answer)
										? { ...turn.answer, proposal: null }
										: null,
									evidence_unavailable: "source" as const,
								}),
								...(turn === latest &&
									choices && { playbook_choices: choices }),
								...(approval && { approval }),
								local_filing_id: filingIds.get(turn.id),
								...(email_draft && { email_draft }),
							};
						}),
					} satisfies DocConversationDetail;
				}),
			);
		})
		.post(
			"/conversations/:id/title",
			changeChat(chatTitle, ({ title }) => sql`title = ${title}`),
		)
		.post(
			"/conversations/:id/pin",
			changeChat(
				z.strictObject({ pinned: z.boolean() }),
				({ pinned }) =>
					sql`pinned_at = case when ${pinned} then coalesce(pinned_at, now()) end`,
			),
		)
		.post(
			"/conversations/:id/archive",
			changeChat(
				z.strictObject({ archived: z.boolean() }),
				({ archived }) =>
					sql`archived_at = case when ${archived} then coalesce(archived_at, now()) end`,
			),
		)
		.post(
			"/conversations/:id/seen",
			changeChat(
				z.strictObject({ unseen: z.boolean().optional() }),
				({ unseen = false }) =>
					sql`seen_at = case when not ${unseen} then greatest(seen_at, clock_timestamp()) end`,
			),
		)
		.post("/conversations/:id/turns/:turn/child-jobs", async (c) => {
			const { id, turn } = c.req.param();
			if (!isUuid(id) || !isUuid(turn)) return reject(404, "not_found");
			const request = await shareRequest(c, childBatch);
			return c.json(
				await transact(c, (tx) =>
					addChildJobs(tx, id.toLowerCase(), turn.toLowerCase(), request),
				),
				202,
			);
		})
		.get("/child-jobs/:id", async (c) => {
			const id = c.req.param("id");
			if (!isUuid(id)) return reject(404, "not_found");
			return c.json(await transact(c, (tx) => readChildJob(tx, id)));
		})
		.post("/child-jobs/:id/answer", async (c) => {
			const id = c.req.param("id");
			if (!isUuid(id)) return reject(404, "not_found");
			const request = await shareRequest(c, childAnswer);
			return c.json(
				await transact(c, (tx) =>
					changeChildJob(tx, id, { kind: "answer", ...request }),
				),
				202,
			);
		})
		.post("/child-jobs/:id/retry", async (c) => {
			const id = c.req.param("id");
			if (!isUuid(id)) return reject(404, "not_found");
			const request = await shareRequest(c, childRetry);
			return c.json(
				await transact(c, (tx) =>
					changeChildJob(tx, id, { kind: "retry", ...request }),
				),
				202,
			);
		})
		.post("/child-jobs/:id/cancel", async (c) => {
			const id = c.req.param("id");
			if (!isUuid(id)) return reject(404, "not_found");
			await shareRequest(c, z.strictObject({}));
			return c.json(
				await transact(c, (tx) => changeChildJob(tx, id, { kind: "cancel" })),
			);
		})
		.get("/email-drafts/:id", async (c) => {
			const id = c.req.param("id");
			if (!isUuid(id)) return reject(404, "not_found");
			return c.json(
				await transact(c, async (tx) => {
					const card = await readDocEmailCard(tx, id);
					const comments = await projectClauseEmailDraftComments(tx, id);
					return projectClauseEmailCard(card, comments);
				}),
			);
		})
		.post("/email-drafts/:id/edit", userStamp, changeDocEmail("edit"))
		.post("/email-drafts/:id/approval", userStamp, changeDocEmail("approve"))
		.get("/conversations/:id/shares", (c) => shareList(c, c.req.param("id")))
		.get("/shares", (c) => shareList(c))
		.post("/conversations/:id/shares/preview", (c) =>
			previewOrCreateShare(c, c.req.param("id"), false),
		)
		.post("/conversations/:id/shares", (c) =>
			previewOrCreateShare(c, c.req.param("id"), true),
		)
		.get("/shares/:id", (c) => readOrContinueShare(c, c.req.param("id"), false))
		.post("/shares/:id/continue", (c) =>
			readOrContinueShare(c, c.req.param("id"), true),
		)
		.post("/shares/:id/revoke", (c) => revokeShare(c, c.req.param("id")))
		.get("/workflows", listDocWorkflows)
		.get("/workflows/prerequisites", templatePrerequisites)
		.get("/skill-sessions/:kind/:id/:skill", (c) => skillSession(c, false))
		.post("/skill-sessions/:kind/:id/:skill", (c) => skillSession(c, true))
		.post("/skill-sessions/vendor/:id/vendor_outreach/recipient", (c) =>
			recheckVendorRecipient(c, c.req.param("id")),
		)
		.post("/home-notes", submitHomeNote)
		.use("/email-compositions/*", async (c, next) => {
			c.header("Cache-Control", "no-store");
			const session = c.get("partnerSession");
			const params = new URL(c.req.url).searchParams;
			if (
				params.has("cover") ||
				c.get("stamp")?.job ||
				c.req.header("Engine-Job") !== undefined ||
				session?.readOnly ||
				(session && session.actor.slug !== c.get("partner").slug)
			)
				return reject(403, "AUTHORIZATION_REFUSED");
			if (params.size) return reject(400, "invalid_field_value");
			await next();
		})
		.get("/email-compositions/:kind/:id/recipients", async (c) => {
			const ref = targetRef.safeParse(c.req.param()).data;
			if (!ref) return reject(400, "invalid_field_value");
			return c.json(
				await transact(c, async (tx) => {
					const record = await emailRecord(
						tx,
						await ownerIdForProjection(tx),
						ref,
					);
					if (!record) return reject(404, "not_found");
					return destinations(record);
				}),
			);
		})
		.get("/email-compositions/:id", async (c) => {
			const id = c.req.param("id");
			if (!isUuid(id)) return reject(400, "invalid_field_value");
			return c.json(
				await transact(c, async (tx) =>
					offerReply(tx, await ownerIdForProjection(tx), id.toLowerCase()),
				),
			);
		})
		.post("/email-compositions", async (c) => {
			const body: unknown = await c.req.json().catch(() => null);
			const weekly = weeklyCompose.safeParse(body).data;
			const composition = weekly ?? compose.safeParse(body).data;
			if (!composition) return reject(400, "invalid_field_value");
			const { replayed, ...result } = await transact(c, async (tx) => {
				// Retain only IDs outside Doc. A replay must recheck access to the answer.
				const receipt = await saveNextChange(
					tx,
					{
						verb: "doc-email-composition",
						args: composition,
						stamp: { user: c.get("partner").slug },
						partnerReceipt: true,
					},
					async (tx) => {
						const { conversation_id, turn } = weekly
							? await reserveWeekly(tx, weekly)
							: await reserve(
									tx,
									{
										key: composition.idempotency_key,
										args: { question: composition.instruction },
									},
									{ composition },
								);
						return { conversation_id, turn_id: turn.id };
					},
				);
				const { conversation_id, turn_id } = receipt;
				const { target } = composition;
				if (receipt.replayed && target.kind === "weekly_update") {
					const copy = await lockWeeklyCopy(
						tx,
						await ownerIdForProjection(tx),
						target.id,
					);
					if (!copy || copy.turn_id !== turn_id)
						return reject(409, "draft_changed");
				} else if (
					receipt.replayed &&
					target.kind !== "email" &&
					target.kind !== "weekly_update"
				) {
					const record = await emailRecord(
						tx,
						await ownerIdForProjection(tx),
						target,
					);
					if (!record) return reject(404, "not_found");
					if (!record.contacts.some((c) => c.address === target.recipient))
						return reject(409, "draft_changed");
				}
				if (!isUuid(conversation_id) || !isUuid(turn_id))
					return reject(404, "not_found");
				const turn = await reservedTurn(tx, conversation_id, turn_id);
				return {
					conversation_id,
					turn: await projectTurnContext(tx, turn),
					replayed: receipt.replayed === true,
				};
			});
			return c.json(
				result,
				replayed && result.turn.state === "answered" ? 200 : 202,
			);
		})
		.post(
			"/turns",
			bodyLimit({
				maxSize: questionUploadLimit,
				onError: (c) => c.json({ error: "too_large" }, 413),
			}),
			async (c) => {
				const request = await parseAsk(c);
				const bucket = c.env.DEAL_DOCUMENTS;
				const result = request.files
					? await withStagedQuestionFiles(
							bucket ?? reject(503, "database_unavailable"),
							request.files,
							(staged) =>
								transactWithExpiry(c, (tx) =>
									reserveComposerTurn(tx, request, staged),
								),
						)
					: await transactWithExpiry(c, (tx) =>
							reserveComposerTurn(tx, request),
						);
				return reservedTurnResponse(c, result, request.knowledgeDraft);
			},
		)
		.post("/turns/:id/second-opinion", (c) =>
			requestSecondOpinion(c, c.req.param("id")),
		)
		.post("/turns/:id/cancel", (c) =>
			changeTurn(c, c.req.param("id"), "cancel"),
		)
		.post("/turns/:id/question", (c) =>
			changeTurn(c, c.req.param("id"), "question"),
		)
		.post("/conversations/:id/turns/:turn/edit", async (c) => {
			const { id: conversation, turn } = c.req.param();
			if (!isUuid(conversation) || !isUuid(turn))
				return reject(404, "not_found");
			const request = await parseAsk(c, { conversation, turn });
			// Reads and claims expire leases separately so a refused review never hashes a rolled-back requeue.
			const result = await transact(c, (tx) => reserve(tx, request));
			return reservedTurnResponse(c, result, request.knowledgeDraft);
		})
		.get("/turns/:id/ontology/:release/:kind/:key/:version", async (c) => {
			const { id, release, kind, key, version } = c.req.param();
			const pin = definitionIdentity.safeParse({
				release_key: release,
				kind,
				key,
				version: Number(version),
			}).data;
			if (!isUuid(id) || !pin || !/^[1-9]\d*$/.test(version))
				return reject(404, "not_found");
			const connection = c.env.DATABASE?.connectionString;
			if (!connection) return reject(503, "database_unavailable");
			const definition = await transact(c, (tx) =>
				nextPartnerRead(connection, c.get("partner").slug, (reader, owner) =>
					owner
						? readDocOntologyPin(tx, reader, id, pin)
						: Promise.resolve(undefined),
				),
			);
			if (!definition) return reject(404, "not_found");
			return c.json({ definition });
		})
		.post("/turns/:id/local-filing", async (c) => {
			const id = c.req.param("id");
			if (!isUuid(id)) return reject(404, "not_found");
			const input = await shareRequest(c, docFilingStart);
			return c.json(
				await startDocTemplateFiling(
					(run) => transact(c, run),
					c.env,
					id,
					input,
				),
				201,
			);
		})
		.get("/local-filing/:id", async (c) => {
			const id = c.req.param("id");
			if (!isUuid(id)) return reject(404, "not_found");
			return c.json(
				await transact(c, (tx) =>
					readDocLocalStatus(tx, id, c.env.LIVE_CHANNEL),
				),
			);
		})
		.post("/local-filing/:id/retry", async (c) => {
			const id = c.req.param("id");
			if (!isUuid(id)) return reject(404, "not_found");
			const input = await shareRequest(c, docFilingRetry);
			return c.json(
				await transact(c, (tx) =>
					retryDocLocalFiling(tx, id, c.env.LIVE_CHANNEL, input.path),
				),
			);
		})
		.get("/local-filing/:id/download", (c) => {
			const id = c.req.param("id");
			if (!isUuid(id)) return reject(404, "not_found");
			return downloadDocLocalFiling((run) => transact(c, run), c.env, id);
		})
		.get("/turns/:id/skill-artifact/:sha256", userStamp, openDocSkillArtifact)
		.post(
			"/turns/:id/debrief/:line/draft",
			userStamp,
			debriefDraft(prepareDealEmail),
		)
		.post("/turns/:id/debrief/undo", userStamp, debriefUndo)
		.post("/turns/:id/confirmation", userStamp, confirmDocSave)
		.post("/turns/:id/confirmation/:line/undo", userStamp, undoDocSave)
		.post("/approvals/:id/decision", userStamp, decideDocApproval)
		.get("/grants", async (c) =>
			c.json({ grants: await transactWithExpiry(c, readDocGrants) }),
		)
		.post("/grants/:id/revoke", userStamp, revokeDocGrant);
}
