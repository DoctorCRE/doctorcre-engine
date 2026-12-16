import { type RawBuilder, sql, type Transaction } from "kysely";
import type { JsonObject } from "./database.d.ts";
import {
	type DocObservation,
	docAnswerRefs,
	docContextRefs,
	hasDocSource,
	parseDocObservations,
	unionDocObservations,
	visibleDocSources,
} from "./doc-continuity.ts";
import { withoutKnowledgeDraftContext } from "./doc-knowledge-draft.ts";
import { hideMailAnswerReviewLinks } from "./doc-mail.ts";
import { preferenceAnswer } from "./doc-preferences.ts";
import { docHistoryLimit } from "./doc-prompt.ts";
import {
	docEvidenceAccess,
	hasReplyBasis,
	needsDocEvidenceAccess,
	stripPrivateDocEvidence,
} from "./doc-reply-evidence.ts";
import type { DB } from "./next-database.d.ts";
import { ACTING_USER } from "./next-save.ts";
import { isArguments } from "./save-door.ts";

type DocTransaction = Transaction<DB>;

// Each ancestor contributes only the turns before the question replaced by its child.
export const branchHistory = (
	id: string | RawBuilder<unknown>,
) => sql`with recursive branch(chat_id, before_position, fork) as (
	select id, null::integer, forked_from_turn_id from doc_conversation
	where id = ${id} and owner_user_id = ${ACTING_USER}
	union all
	select c.id, anchor.position, c.forked_from_turn_id
	from branch b join doc_turn anchor on anchor.id = b.fork
	join doc_conversation c on c.id = anchor.conversation_id and c.owner_user_id = anchor.owner_user_id
	where c.owner_user_id = ${ACTING_USER}
)`;

export const branchTurnFilter = sql`t.owner_user_id = ${ACTING_USER} and not t.cancelled_while_waiting
	and (b.before_position is null or t.position < b.before_position)`;

export const turnsOnBranch = sql`from branch b join doc_turn t on t.conversation_id = b.chat_id
	where ${branchTurnFilter}`;

type PriorTurn = { question: string; answer: JsonObject };
type StoredPriorTurn = PriorTurn & { context: unknown; share_sources: unknown };

function priorTurnBindings(
	turn: StoredPriorTurn,
	captured: DocObservation[] | null,
) {
	const context = docContextRefs(withoutKnowledgeDraftContext(turn.context));
	const sources = turn.answer.sources;
	const delivered = docAnswerRefs(
		Array.isArray(sources)
			? sources.filter((source) => !isArguments(source) || !source.definition)
			: sources,
	);
	return captured && context && delivered
		? unionDocObservations(captured, context, delivered)
		: null;
}

async function firstUnsafePriorTurn(
	tx: DocTransaction,
	owner: string,
	bindings: (DocObservation[] | null)[],
	turns: StoredPriorTurn[],
) {
	const visible = await visibleDocSources(
		tx,
		owner,
		unionDocObservations(bindings.flatMap((refs) => refs ?? [])),
	);
	for (const [index, refs] of bindings.entries()) {
		const turn = turns[index];
		if (!refs?.every((source) => hasDocSource(visible, source))) return index;
		if (
			turn &&
			needsDocEvidenceAccess(turn.answer) &&
			!(await docEvidenceAccess(tx, owner, turn)).safe
		)
			return index;
	}
	return -1;
}

// Home exchanges reach the first live claim separately as read-only evidence.
const liveHistory = sql`${turnsOnBranch}
	and t.state = 'answered' and not t.has_question_files
	and not coalesce(t.context ?| array['second_opinion_of', 'home_note'], false)`;

export async function recentDocTurns(
	tx: DocTransaction,
	owner: string,
	conversation: string,
	position: number,
) {
	const { rows } = await sql<StoredPriorTurn>`${branchHistory(conversation)}
		select question, answer - 'answered_model' as answer, t.context,
			to_jsonb(t) -> 'share_sources' as share_sources ${liveHistory}
		and position < ${position} order by position`.execute(tx);
	const bindings = rows.map((turn) =>
		priorTurnBindings(turn, parseDocObservations(turn.share_sources)),
	);
	const unsafe = await firstUnsafePriorTurn(tx, owner, bindings, rows);
	const prefix = unsafe < 0 ? rows : rows.slice(0, unsafe);
	return prefix.slice(-docHistoryLimit).map(({ question, answer }) => ({
		question,
		answer: hideMailAnswerReviewLinks(stripPrivateDocEvidence(answer)),
	}));
}

type ContinuityTurn = {
	id: string;
	conversation_id: string;
	position: number;
	answered_by: string | null;
	working_state: unknown;
	continuity_sources_complete: boolean;
} & StoredPriorTurn;

export async function docContinuityPrefix(
	tx: DocTransaction,
	owner: string,
	turn: { conversation_id: string; id: string },
) {
	const {
		rows: [current],
	} = await sql<{
		position: number;
		parent_id: string | null;
	}>`
		select t.position, anchor.conversation_id as parent_id
		from doc_turn t join doc_conversation c on (c.id, c.owner_user_id) = (t.conversation_id, t.owner_user_id)
		left join doc_turn anchor on (anchor.id, anchor.owner_user_id) = (c.forked_from_turn_id, c.owner_user_id)
		where t.id = ${turn.id} and t.conversation_id = ${turn.conversation_id}
			and t.owner_user_id = ${owner} and t.owner_user_id = ${ACTING_USER}
	`.execute(tx);
	if (!current) throw new Error("Doc continuity requires an owned turn");
	const { rows } =
		await sql<ContinuityTurn>`${branchHistory(turn.conversation_id)}
		select t.id, t.conversation_id, t.position, to_jsonb(t) ->> 'answered_by' as answered_by, t.working_state,
			t.share_sources, t.continuity_sources_complete, t.context, t.question, t.answer - 'answered_model' as answer
		${liveHistory}
		and t.position < ${current.position}
		and not coalesce(t.context @> '{"standing_job":true}'::jsonb, false)
		order by t.position
	`.execute(tx);
	const candidates = rows.map((candidate) => {
		const captured = candidate.continuity_sources_complete
			? parseDocObservations(candidate.share_sources)
			: candidate.answered_by === null &&
					preferenceAnswer.safeParse(candidate.answer).success
				? []
				: null;
		return {
			...candidate,
			answer: hideMailAnswerReviewLinks(
				stripPrivateDocEvidence(candidate.answer),
			),
			observed: priorTurnBindings(candidate, captured),
		};
	});
	const unsafe = await firstUnsafePriorTurn(
		tx,
		owner,
		candidates.map(({ observed }) => observed),
		rows,
	);
	return {
		parent_id: current.parent_id,
		last_answered_by: rows.at(-1)?.answered_by ?? null,
		turns: unsafe < 0 ? candidates : candidates.slice(0, unsafe),
		complete: unsafe < 0,
		reply_basis_turns: new Set(
			rows.filter(({ answer }) => hasReplyBasis(answer)).map(({ id }) => id),
		),
	};
}
