import { type RawBuilder, sql, type Transaction } from "kysely";
import { z } from "zod";
import type {
	DocContinuityEvidence,
	DocObservation,
	DocSourceRef,
	DocWorkingState,
} from "./doc-continuity.ts";
import type { docContinuityPrefix, recentDocTurns } from "./doc-history.ts";
import type { DocChoice, DocProvider } from "./doc-models.ts";
import { docHistoryLimit, docLinkPromptBoundary } from "./doc-prompt.ts";
import type { comparisonContext } from "./doc-reads.ts";
import type { DocClaimState } from "./doc-tools.ts";
import type { DB } from "./next-database.d.ts";
import { isArguments } from "./save-door.ts";

export type Owner = string | RawBuilder<string>;

type NativeProvider = "claude" | "codex";
type DocHistory = Awaited<ReturnType<typeof recentDocTurns>>;
export function omitDebriefLines(history: DocHistory) {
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
export type LegacyDispatch = {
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

type NativeClaim = {
	provider: NativeProvider;
	link_hash: string;
	prompt_boundary: string;
	reuse?: Reuse;
	fallback_sources: DocObservation[];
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
		native?: NativeClaim;
	};
};

type ClaimTurn = {
	id: string;
	conversation_id: string;
	owner_user_id: string;
	has_question_files: boolean;
	context: unknown;
};
export type TurnRunner = {
	writer?: string | undefined;
	mac: boolean;
	continuity: boolean;
	boundary: string;
};

type ContinuityReaders = {
	comparisonContext: typeof comparisonContext;
	docContinuityPrefix: typeof docContinuityPrefix;
	sources: Pick<
		typeof import("./doc-continuity.ts"),
		| "docContextRefs"
		| "docSourceKey"
		| "docWorkingSource"
		| "hasDocSource"
		| "parseProviderSources"
		| "projectDocWorkingState"
		| "unionDocObservations"
		| "visibleDocSources"
	>;
};

export const continuityStorage = sql<{ installed: boolean }>`
	select to_regclass('next.doc_provider_thread') is not null as installed
`;
export const linkHash = sql<
	string | null
>`nullif(current_setting('engine.doc_link_hash', true), '')`;
export const nativeSessionId = z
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

async function reusableProviderThread(
	tx: Transaction<DB>,
	{ owner_user_id: owner, conversation_id }: ClaimTurn,
	prefix: Awaited<ReturnType<typeof docContinuityPrefix>> | null,
	native: NativeClaim,
	incomplete: DocContinuityEvidence["incomplete"],
	{
		docSourceKey,
		hasDocSource,
		parseProviderSources,
		visibleDocSources,
	}: ContinuityReaders["sources"],
) {
	const { provider } = native;
	const { turns = [], parent_id, complete } = prefix ?? {};
	const own = await getProviderThread(tx, owner, conversation_id, provider);
	const prior = turns.at(-1);
	const parent =
		!own && parent_id && complete && prefix?.last_answered_by === provider
			? await getProviderThread(tx, owner, parent_id, provider)
			: undefined;
	const candidate = own ?? parent;
	if (!candidate) return;
	const candidateChat = own ? conversation_id : parent_id;
	if (!candidateChat) return;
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
		return;
	}
	if (
		prefix?.last_answered_by !== provider ||
		incomplete ||
		cursor < 0 ||
		(parent && prior?.id !== candidate.last_synced_turn_id)
	)
		return;

	const reuse: Reuse = {
		mode: own ? "resume" : "fork",
		conversation_id: candidateChat,
		native_session_id: candidate.native_session_id,
	};
	return { reuse, delta: turns.slice(cursor + 1), sources };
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
	{
		comparisonContext,
		sources: { docContextRefs, hasDocSource, visibleDocSources },
	}: ContinuityReaders,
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

export async function planDocContinuity(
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
	readers: ContinuityReaders,
): Promise<{
	dispatch: DocContinuityDispatch;
	continuity: NonNullable<DocTurnClaimState["continuity"]>;
}> {
	const { owner_user_id: owner } = turn;
	const {
		docContinuityPrefix,
		sources: {
			docSourceKey,
			docWorkingSource,
			projectDocWorkingState,
			unionDocObservations,
		},
	} = readers;
	const prefix = opinion ? null : await docContinuityPrefix(tx, owner, turn);
	const { turns = [] } = prefix ?? {};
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
	const native: NativeClaim = {
		provider,
		link_hash: link.hash,
		prompt_boundary: runner.boundary,
		fallback_sources: freshSources,
	};
	continuity.native = native;
	const thread = await reusableProviderThread(
		tx,
		turn,
		prefix,
		native,
		continuity.evidence.incomplete,
		readers.sources,
	);
	if (!thread) return fresh;
	const { reuse, delta, sources } = thread;
	native.reuse = reuse;
	continuity.inherited = unionDocObservations(
		sources,
		...delta.map(({ observed }) => observed ?? []),
		projectedRefs,
	);
	return {
		dispatch: {
			...claim,
			mode: reuse.mode,
			native_session_id: reuse.native_session_id,
			delta_turns: pairs(delta),
			fallback_history: history,
		},
		continuity,
	};
}
