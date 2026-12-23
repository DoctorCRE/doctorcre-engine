import type { Context } from "hono";
import {
	type RawBuilder,
	type Selectable,
	sql,
	type Transaction,
} from "kysely";
import { z } from "zod";
import type { DocTurn } from "../shared/doc.ts";
import type { Compose } from "../shared/doc-writing.ts";
import { Refusal } from "./answer.ts";
import { documentClauseContext } from "./deals/document-comments.ts";
import {
	fileQuestionFiles,
	type parseQuestionFiles,
	type StagedQuestionFiles,
} from "./doc-attachments.ts";
import { prepareComposition } from "./doc-compose.ts";
import {
	draftContext,
	draftReference,
	requirePendingDocDraft,
} from "./doc-confirmation.ts";
import { docEmailContext, requireDocEmailRevision } from "./doc-email.ts";
import { emailQuoteContext } from "./doc-mail.ts";
import { playbookChoiceField } from "./doc-playbook-choice.ts";
import { proposeDocPreference } from "./doc-preferences.ts";
import { isHomeDocTurn } from "./doc-prompt.ts";
import { lockDocQueue } from "./doc-queue.ts";
import {
	comparisonContext,
	readDocRecordPick,
	readSavedDealTour,
	tourAskContext,
} from "./doc-reads.ts";
import {
	dealDocumentSkill,
	docSkillContext,
	leadDocumentSkill,
	skillSessionStatus,
} from "./doc-skill-sessions.ts";
import {
	type createDocTurnProjector,
	withoutCapabilities,
} from "./doc-turn-projection.ts";
import { bindHomeCommand, homeCommand } from "./home-doc-notes.ts";
import { recordDocTurnChange } from "./live/doc-notices.ts";
import type { DB } from "./next-database.d.ts";
import type { NextSaveEnv } from "./next-door.ts";
import { ACTING_USER, saveNextChange } from "./next-save.ts";
import type { PartnerSessionEnv } from "./partner-session.ts";
import { isStoredText } from "./request-shape.ts";
import { SaveRefusal, sortedHash } from "./save.ts";
import { isUuid } from "./uuid.ts";
import {
	bindWeeklyTurn,
	currentWeekly,
	isWeeklyConversation,
	lockWeeklyCopy,
	type WeeklyComposition,
	weeklyContext,
} from "./weekly-call/composition.ts";

type DocTransaction = Transaction<DB>;
type HomeEnv = PartnerSessionEnv & {
	Variables: Partial<NextSaveEnv["Variables"]>;
};
type TurnContext = Selectable<DB["doc_turn"]>["context"];
type ReservationTurn = Pick<DocTurn, "id" | "state"> & { context: TurnContext };
type Fork = { id: string; anchor: { position: number; context: TurnContext } };
type ReservationOptions = {
	composition?: Compose | WeeklyComposition;
	skillLaunch?: "button" | "composer";
	staged?: StagedQuestionFiles | undefined;
	standing?: boolean;
};
type Reject = (
	status: Refusal["status"],
	error: Refusal["error"],
	fields?: string[],
) => never;

type DocReservationPorts<
	E extends HomeEnv,
	Turn extends ReservationTurn,
> = Pick<
	ReturnType<typeof createDocTurnProjector>,
	"requireEmailQuote" | "requireDocumentClause" | "ownerIdForProjection"
> & {
	reject: Reject;
	transact: <T>(
		c: Context<E>,
		action: (tx: DocTransaction) => Promise<T>,
	) => Promise<T>;
	lockChat: (tx: DocTransaction, id: string) => Promise<void>;
	forkChat: (
		tx: DocTransaction,
		conversation: string,
		edit: HistoricalEdit,
		key: string,
		requestHash: string,
	) => Promise<Fork>;
	actingLink: RawBuilder<unknown>;
	turnFields: RawBuilder<unknown>;
	projectTurnContext: (tx: DocTransaction, turn: Turn) => Promise<Turn>;
	projectDebrief: (
		tx: DocTransaction,
		turn: Turn,
		enabled?: boolean,
	) => Promise<Turn>;
};

export const contextId = z
	.string()
	.refine(isUuid)
	.transform((id) => id.toLowerCase());
const recordContext = z.strictObject({
	kind: z.enum(["deal", "lead", "client", "email"]),
	id: contextId,
	...playbookChoiceField,
});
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
export const askContext = z.union([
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

export type Ask = {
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

export type HistoricalEdit = {
	turn_id: string;
	review_token?: string;
};

export class DocTurnConflict extends Error {
	readonly code: "turn_waiting" | "turn_started" | "turn_finished";

	constructor(code: DocTurnConflict["code"]) {
		super(code);
		this.code = code;
	}
}

const compositionTitles = {
	email: "Reply draft",
	deal: "New email",
	lead: "New email",
	vendor: "New email",
	weekly_update: "Weekly update",
} as const;

export const turnInChat = (id: string) => sql`from doc_turn t
	where t.conversation_id = ${id} and t.owner_user_id = ${ACTING_USER}`;

const nextPosition = (conversation_id: string) => sql<number>`(
	select coalesce(max(position), 0) + 1 from doc_turn
	where conversation_id = ${conversation_id} and owner_user_id = ${ACTING_USER}
)`;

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

type LatestTurn = Pick<ReservationTurn, "id" | "state" | "context"> & {
	second_opinion_of: string | null;
	session_vendor_id: string | null;
};

async function latestReservationTurn(
	tx: DocTransaction,
	conversation_id: string,
) {
	const {
		rows: [latest],
	} = await sql<LatestTurn>`select t.id, t.state,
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
	return latest;
}

async function previousReservationTurn(
	tx: DocTransaction,
	conversation_id: string,
	latest: LatestTurn | undefined,
) {
	const {
		rows: [previousAsk],
	} = latest?.second_opinion_of
		? await sql<
				Pick<ReservationTurn, "context">
			>`select t.context ${turnInChat(conversation_id)}
			and not t.cancelled_while_waiting and not coalesce(t.context ? 'second_opinion_of', false)
			order by t.position desc limit 1`.execute(tx)
		: { rows: [latest] };
	return previousAsk;
}

async function bindTourContext<T>(
	tx: DocTransaction,
	context: T,
	reject: Reject,
) {
	const tourAsk = tourAskContext.safeParse(context).data;
	const stop = tourAsk
		? (
				await readSavedDealTour(tx, tourAsk.id, tourAsk.tour_turn_id)
			)?.stops.find(({ kind }) => kind === tourAsk.tour_stop)
		: undefined;
	if (tourAsk && !stop) reject(404, "not_found");
	return stop
		? {
				...stop.ask_about_this,
				tour_evidence: {
					kind: stop.kind,
					text: stop.text,
					sources: stop.sources,
				},
			}
		: context;
}

function matchesSkill(
	context: NonNullable<Ask["args"]["context"]>,
	skill:
		| Pick<z.infer<typeof turnSkillContext>, "kind" | "id" | "skill">
		| undefined,
) {
	const requested = "skill" in context ? context : undefined;
	if (!skill) return !requested;
	return (
		requested?.kind === skill.kind &&
		requested.id === skill.id &&
		requested.skill === skill.skill
	);
}

function activeTurn(
	latest: LatestTurn | undefined,
	skillLaunch: ReservationOptions["skillLaunch"],
	reject: Reject,
) {
	const active = latest?.state === "working" || latest?.state === "queued";
	if (active && isHomeDocTurn(latest.context)) reject(409, "turn_in_progress");
	if (skillLaunch && (active || latest?.state === "waiting"))
		reject(409, "turn_in_progress");
	if (latest?.state === "waiting") throw new DocTurnConflict("turn_waiting");
	return active;
}

function reservationHashInput(
	{ args, edit, files }: Ask,
	{ composition, skillLaunch }: ReservationOptions,
) {
	if (composition) return composition;
	if (skillLaunch === "button")
		return { context: args.context, conversation_id: args.conversation_id };
	if (edit) return { ...args, edit_from: edit.turn_id };
	if (files) return { ...args, files: files.map(({ metadata }) => metadata) };
	return args;
}

export function createDocReservationHandlers<
	E extends HomeEnv,
	Turn extends ReservationTurn,
>({
	reject,
	transact,
	lockChat,
	forkChat,
	actingLink,
	turnFields,
	projectTurnContext,
	projectDebrief,
	requireEmailQuote,
	requireDocumentClause,
	ownerIdForProjection,
}: DocReservationPorts<E, Turn>) {
	function docQuestion(value: unknown) {
		if (value === undefined)
			return reject(400, "missing_required", ["question"]);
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

	async function submitHomeNote(c: Context<E>) {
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

	// One turn per weekly copy: a retry reopens it, never a second draft.
	async function reserveWeekly(tx: DocTransaction, request: WeeklyComposition) {
		await lockDocQueue(tx, ACTING_USER);
		const owner = await ownerIdForProjection(tx);
		const copy = await lockWeeklyCopy(tx, owner, request.target.id);
		if (!copy) return reject(404, "not_found");
		if (!copy.turn_id) {
			const reserved = await reserve(
				tx,
				{
					key: request.idempotency_key,
					args: { question: request.instruction },
				},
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
			const current = await currentWeekly(tx, owner, context, bound.question);
			if (current instanceof Refusal) throw new SaveRefusal(current);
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

	async function reservationChat(
		tx: DocTransaction,
		{ args, edit, key }: Ask,
		request_hash: string,
		prior: Awaited<ReturnType<typeof lockReservation>>,
		composition: ReservationOptions["composition"],
	) {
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
		return { conversation_id, fork };
	}

	async function replayReservation(
		tx: DocTransaction,
		turn: Turn,
		conversation_id: string,
		latest: LatestTurn | undefined,
		{ files, debrief }: Ask,
		{ composition, skillLaunch }: ReservationOptions,
	) {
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

	async function resolveSkill(
		tx: DocTransaction,
		conversation_id: string,
		vendorId: string | null | undefined,
		previousTurn: { context: TurnContext } | undefined,
	) {
		if (vendorId)
			return {
				kind: "vendor",
				id: vendorId,
				skill: "vendor_outreach",
			} as const;
		const previousRevision = docEmailContext.safeParse(
			previousTurn?.context,
		).data;
		if (previousRevision)
			return (await skillSessionStatus(tx, previousRevision))
				.conversation_id === conversation_id
				? previousRevision
				: undefined;
		return turnSkillContext.safeParse(previousTurn?.context).data;
	}

	async function bindDraftContext(
		tx: DocTransaction,
		explicit: Ask["args"]["context"],
		previousTurn: { context: TurnContext } | undefined,
		planRevision: boolean,
	) {
		const requested = draftReference.safeParse(explicit).data;
		const previous = draftContext.safeParse(
			withoutCapabilities(previousTurn?.context),
		).data;
		const ref = requested ?? (planRevision ? undefined : previous);
		if (!ref) return;
		if (
			previousTurn &&
			(!previous || (explicit && requested?.id !== previous.id))
		)
			reject(400, "invalid_field_value", ["context"]);
		const { id, activity_id, mailbox_user_id, revision } =
			await requirePendingDocDraft(tx, {
				id: ref.id,
				version: requested?.version,
			});
		return {
			kind: ref.kind,
			id,
			...(requested?.playbook_choice && {
				playbook_choice: requested.playbook_choice,
			}),
			activity_id,
			mailbox_user_id,
			version: revision,
		};
	}

	async function reservationContext(
		tx: DocTransaction,
		conversation_id: string,
		{ args }: Ask,
		options: ReservationOptions,
		latest: LatestTurn | undefined,
		fork: Fork | undefined,
	) {
		const { standing = false, skillLaunch } = options;
		if (args.context?.kind === "comparison") {
			for (const pick of args.context.records) {
				if (!(await readDocRecordPick(tx, pick))) reject(404, "not_found");
			}
		}
		const previousAsk = await previousReservationTurn(
			tx,
			conversation_id,
			latest,
		);
		const previousTurn = standing ? undefined : (fork?.anchor ?? previousAsk);
		const skill = await resolveSkill(
			tx,
			conversation_id,
			standing ? undefined : latest?.session_vendor_id,
			previousTurn,
		);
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
			!matchesSkill(args.context, skill)
		)
			reject(400, "invalid_field_value", ["context"]);
		const inheritedSkill = skill && {
			kind: skill.kind,
			id: skill.id,
			skill: skill.skill,
		};
		const context = standing
			? { standing_job: true }
			: (args.context ?? inheritedSkill ?? null);
		const draft = await bindDraftContext(
			tx,
			args.context,
			previousTurn,
			planRevision,
		);
		return { context: draft ?? context, revision };
	}

	async function prepareTurn(
		tx: DocTransaction,
		conversation_id: string,
		request: Ask,
		options: ReservationOptions,
		latest: LatestTurn | undefined,
		fork: Fork | undefined,
	) {
		const { args, files, debrief, knowledgeDraft } = request;
		const { standing = false, skillLaunch, composition } = options;
		const active = activeTurn(latest, skillLaunch, reject);
		const { context, revision } = await reservationContext(
			tx,
			conversation_id,
			request,
			options,
			latest,
			fork,
		);
		const emailQuote = emailQuoteContext.safeParse(context).data;
		if (emailQuote) await requireEmailQuote(tx, emailQuote);
		const documentClause = documentClauseContext.safeParse(context).data;
		if (documentClause) await requireDocumentClause(tx, documentClause);
		const boundContext = await bindTourContext(tx, context, reject);
		const capableContext =
			knowledgeDraft &&
			!standing &&
			!skillLaunch &&
			!(boundContext && "skill" in boundContext)
				? { ...boundContext, knowledge_draft: true }
				: boundContext;
		const prepared = composition
			? await prepareComposition(
					tx,
					await ownerIdForProjection(tx),
					composition,
				)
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
		return { turnContext, answer, state };
	}

	async function reserve(
		tx: DocTransaction,
		request: Ask,
		options: ReservationOptions = {},
	) {
		const { key, args, files } = request;
		const { staged, composition } = options;
		const request_hash = sortedHash(reservationHashInput(request, options));
		const prior = await lockReservation(tx, key);
		if (prior && prior.request_hash !== request_hash) reject(409, "key_reuse");
		const { conversation_id, fork } = await reservationChat(
			tx,
			request,
			request_hash,
			prior,
			composition,
		);
		const latest = await latestReservationTurn(tx, conversation_id);
		if (prior) {
			const turn = await reservedTurn(tx, conversation_id, prior.id);
			return replayReservation(
				tx,
				turn,
				conversation_id,
				latest,
				request,
				options,
			);
		}
		const { turnContext, answer, state } = await prepareTurn(
			tx,
			conversation_id,
			request,
			options,
			latest,
			fork,
		);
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

	return { docQuestion, reserve, reserveWeekly, reservedTurn, submitHomeNote };
}
