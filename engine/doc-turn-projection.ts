import {
	type RawBuilder,
	type Selectable,
	sql,
	type Transaction,
} from "kysely";
import type { Refusal } from "./answer.ts";
import type { JsonObject } from "./database.d.ts";
import {
	type DocumentClauseContext,
	documentClauseContext,
	isClauseCommentsUnavailable,
	type ProjectedClauseDraftComment,
	projectClauseDraftCommentsList,
	projectDocumentClauseContext,
	projectDocumentClauseContexts,
	type StoredClauseDraftContext,
	storedClauseDraftContext,
	type validateDocumentClauseContext,
} from "./deals/document-comments.ts";
import type { readDebriefReview } from "./doc-debrief.ts";
import { withoutKnowledgeDraftContext } from "./doc-knowledge-draft.ts";
import {
	type EmailQuoteContext,
	emailQuoteContext,
	projectEmailQuoteContext,
	projectEmailQuoteContexts,
	type validateEmailQuoteContext,
} from "./doc-mail.ts";
import {
	needsDocEvidenceAccess,
	projectDocEvidence,
} from "./doc-reply-evidence.ts";
import type { DB } from "./next-database.d.ts";
import { isArguments } from "./save-door.ts";

type DocTransaction = Transaction<DB>;
type Turn = Pick<Selectable<DB["doc_turn"]>, "id" | "context" | "answer"> & {
	confirmation: JsonObject | null;
};

type DocTurnProjectorPorts = {
	reject: (
		status: Refusal["status"],
		error: Refusal["error"],
		fields?: string[],
	) => never;
	actingUser: RawBuilder<string>;
	readDebriefReview: typeof readDebriefReview;
	validateEmailQuoteContext: typeof validateEmailQuoteContext;
	validateDocumentClauseContext: typeof validateDocumentClauseContext;
};

export function withoutCapabilities<T>(context: T) {
	const value = withoutKnowledgeDraftContext(context);
	if (
		!isArguments(value) ||
		!("debrief" in value || "email_workbench" in value)
	)
		return value;
	const { debrief: _debrief, email_workbench: _workbench, ...rest } = value;
	return rest;
}

export function projectKnowledgeDraft<
	T extends Pick<Turn, "answer" | "confirmation">,
>(turn: T, compatible: boolean): T {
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

export function opinionContext(context: Turn["context"]) {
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function withholdClauseProposal(answer: unknown) {
	if (!isPlainRecord(answer) || !isPlainRecord(answer.proposal)) return answer;
	const { subject: _subject, body: _body, ...proposal } = answer.proposal;
	return { ...answer, proposal: { ...proposal, unavailable: true as const } };
}

export function projectClauseEmailCard<
	T extends { subject: string; body: string },
>(card: T, comments: ProjectedClauseDraftComment[] | undefined) {
	if (!comments) return card;
	if (isClauseCommentsUnavailable(comments)) {
		const { subject: _subject, body: _body, ...rest } = card;
		return { ...rest, unavailable: true as const, comments };
	}
	return { ...card, comments };
}

export function publicTurn<T extends Pick<Turn, "context">>(turn: T): T {
	if (!isArguments(turn.context) || !("email_workbench" in turn.context))
		return turn;
	const { email_workbench: _internal, ...context } = turn.context;
	return { ...turn, context };
}

function applyProjectedContexts<T extends Pick<Turn, "context">>(
	turns: T[],
	matches: { index: number }[],
	projected: Turn["context"][],
) {
	for (const [i, { index }] of matches.entries()) {
		const turn = turns[index];
		if (turn) turns[index] = { ...turn, context: projected[i] ?? turn.context };
	}
}

export function createDocTurnProjector({
	reject,
	actingUser,
	readDebriefReview,
	validateEmailQuoteContext,
	validateDocumentClauseContext,
}: DocTurnProjectorPorts) {
	async function projectDebrief<
		T extends Pick<Turn, "id" | "answer" | "confirmation">,
	>(tx: DocTransaction, turn: T, enabled = false): Promise<T> {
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

	async function requireEmailQuote(
		tx: DocTransaction,
		quote: EmailQuoteContext,
	) {
		const result = await validateEmailQuoteContext(tx, actingUser, quote);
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
				context: await projectEmailQuoteContext(tx, actingUser, quote),
			};
		const clause = documentClauseContext.safeParse(turn.context).data;
		if (clause)
			return {
				...turn,
				context: await projectDocumentClauseContext(tx, clause),
			};
		const clauseDraft = storedClauseDraftContext.safeParse(turn.context).data;
		if (clauseDraft) {
			const [comments] = await projectClauseDraftCommentsList(tx, [
				clauseDraft,
			]);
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
		} = await sql<{ id: string }>`select ${actingUser} as id`.execute(tx);
		if (!actor?.id) return reject(404, "not_found");
		return actor.id;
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
		const clauseDrafts: { index: number; draft: StoredClauseDraftContext }[] =
			[];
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
		const clauseDraftComments = new Map<
			string,
			ProjectedClauseDraftComment[]
		>();
		if (!quoted.length && !claused.length && !clauseDrafts.length)
			return { turns, clauseDraftComments };
		const next = [...turns];
		if (quoted.length) {
			const projected = await projectEmailQuoteContexts(
				tx,
				actingUser,
				quoted.map(({ quote }) => quote),
			);
			applyProjectedContexts(next, quoted, projected);
		}
		if (claused.length) {
			const projected = await projectDocumentClauseContexts(
				tx,
				claused.map(({ clause }) => clause),
			);
			applyProjectedContexts(next, claused, projected);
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

	return {
		projectDebrief,
		requireEmailQuote,
		requireDocumentClause,
		projectTurnContext,
		projectTurnContexts,
		ownerIdForProjection,
	};
}
