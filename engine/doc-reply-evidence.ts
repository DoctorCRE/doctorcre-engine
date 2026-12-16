import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { DocTurn } from "../shared/doc.ts";
import type { Json } from "./database.d.ts";
import {
	docAnswerRefs,
	docContextRefs,
	hasDocSource,
	parseDocObservations,
	unionDocObservations,
	visibleDocSources,
} from "./doc-continuity.ts";
import { readCanonicalDocMail, readDocMail } from "./doc-mail.ts";
import {
	deniedOntologyDefinitions,
	ontologyKey,
	ontologyObservations,
} from "./doc-ontology.ts";
import { workbenchMail } from "./doc-writing.ts";
import type { DB } from "./next-database.d.ts";
import { definitionIdentity } from "./ontology/connections.ts";
import { isArguments } from "./save-door.ts";

const recordRef = z.object({ kind: z.string(), id: z.guid() });
const sourceChip = z.object({
	ref: z.union([
		recordRef,
		z.object({ kind: z.literal("ontology"), id: z.string() }),
	]),
	label: z.string(),
	href: z.string(),
	version: z.int().positive().optional(),
	definition: definitionIdentity.optional(),
});
const explanationEvidence = z.union([
	z.strictObject({
		kind: z.literal("ontology"),
		definition: definitionIdentity,
	}),
	z.strictObject({
		kind: z.literal("knowledge"),
		id: z.guid(),
		version: z.int().positive(),
	}),
	z.strictObject({
		kind: z.enum([
			"deal",
			"client",
			"lead",
			"contact",
			"email",
			"vendor",
			"document",
			"reply_draft",
			"knowledge_source",
		]),
		id: z.guid(),
	}),
]);
export const replyBasis = z.strictObject({
	reason: z
		.string()
		.trim()
		.min(1)
		.max(500)
		.refine(
			(reason) =>
				!/[<>\p{Cc}]/u.test(reason) &&
				new Intl.Segmenter("en", { granularity: "sentence" })
					.segment(reason)
					[Symbol.iterator]()
					.next().value?.segment === reason,
		),
	evidence: z.array(explanationEvidence).min(1).max(40),
});
export type ReplyBasis = z.infer<typeof replyBasis>;

const replyProposal = z.object({
	kind: z.literal("reply_draft"),
	target: z.object({ ref: recordRef.extend({ kind: z.literal("email") }) }),
	basis: replyBasis.optional(),
});
const receiptResult = z.object({
	kind: z.literal("reply_draft"),
	id: z.guid(),
	href: z.string(),
	existing: z.boolean(),
});

export function replyTarget(answer: unknown) {
	return isArguments(answer)
		? replyProposal.safeParse(answer.proposal).data?.target.ref.id
		: undefined;
}

export function hasReplyBasis(answer: unknown) {
	return (
		isArguments(answer) &&
		replyProposal.safeParse(answer.proposal).data?.basis !== undefined
	);
}

function evidenceIdentity(item: z.infer<typeof explanationEvidence>) {
	if (item.kind === "ontology") return ontologyKey(item.definition);
	return item.kind === "knowledge"
		? `knowledge:${item.id}:${item.version}`
		: `${item.kind}:${item.id}`;
}

function chipIdentity(chip: z.infer<typeof sourceChip>) {
	return chip.definition
		? ontologyKey(chip.definition)
		: chip.version && chip.ref.kind === "knowledge"
			? `knowledge:${chip.ref.id}:${chip.version}`
			: `${chip.ref.kind}:${chip.ref.id}`;
}

export function validateReplyBasis(
	basis: ReplyBasis,
	targetId: string,
	sources: unknown,
) {
	const chips = z.array(sourceChip).parse(sources);
	const allowed = new Set(chips.map(chipIdentity));
	const unique = [
		...new Map(
			basis.evidence.map((item) => [evidenceIdentity(item), item]),
		).values(),
	];
	if (
		!unique.some((item) => item.kind === "email" && item.id === targetId) ||
		!unique.every((item) => allowed.has(evidenceIdentity(item)))
	)
		return;
	return { reason: basis.reason, evidence: unique };
}

export async function assertDraftReadable(
	db: Transaction<DB>,
	owner: string,
	id: string,
) {
	const {
		rows: [row],
	} = await sql<{ allowed: boolean }>`
		select exists (select from reply_draft d
			join email_mailbox m on (m.activity_id, m.user_id) = (d.email_activity_id, d.owner_user_id)
			where d.id = ${id} and d.owner_user_id = ${owner}) as allowed
	`.execute(db);
	return row?.allowed === true;
}

export async function docEvidenceAccess(
	db: Transaction<DB>,
	owner: string,
	turn: {
		answer: unknown;
		context: unknown;
		share_sources?: unknown;
	},
) {
	const answer = isArguments(turn.answer) ? turn.answer : {};
	const sources = Array.isArray(answer.sources) ? answer.sources : [];
	const ordinary = sources.filter(
		(source) => !isArguments(source) || !source.definition,
	);
	const captured = parseDocObservations(turn.share_sources) ?? [];
	const observed = parseDocObservations(answer.reply_observed) ?? [];
	const context = docContextRefs(turn.context) ?? [];
	const cited = docAnswerRefs(ordinary) ?? [];
	const refs = unionDocObservations(captured, observed, cited, context);
	const available = await visibleDocSources(db, owner, refs);
	const targetId = replyTarget(answer);
	const mailIds = new Set(
		cited.flatMap(({ kind, id }) => (kind === "email" ? [id] : [])),
	);
	if (targetId) mailIds.add(targetId);
	// A reply needs the email's review card; any other cited email only needs to be in the partner's own mailbox.
	const mails = new Map(
		await Promise.all(
			[...mailIds].map(
				async (id) =>
					[
						id,
						id === targetId
							? await (isArguments(turn.context) && turn.context.email_workbench
									? workbenchMail
									: readCanonicalDocMail)(db, owner, id)
							: (
									await readDocMail(db, owner, id, {
										showThread: false,
										searched: true,
									})
								)?.record,
					] as const,
			),
		),
	);
	const ontology = ontologyObservations.safeParse(
		answer.ontology_observed,
	).data;
	const observedKeys = new Set(
		ontology?.map(({ definition }) => ontologyKey(definition)),
	);
	const deniedDefinitions = await deniedOntologyDefinitions(db, ontology ?? []);
	let complete =
		answer.ontology_observed === undefined || Boolean(ontology?.length);
	const allowed = (ref: {
		kind: string;
		id: string;
		version?: number | undefined;
	}) =>
		ref.kind === "email" && mailIds.has(ref.id)
			? Boolean(mails.get(ref.id))
			: hasDocSource(
					available,
					ref.version === undefined
						? { kind: ref.kind, id: ref.id }
						: { kind: ref.kind, id: ref.id, version: ref.version },
				);
	const retained = sources.flatMap((source) => {
		const chip = sourceChip.safeParse(source).data;
		if (isOntologySource(source)) {
			if (
				!chip?.definition ||
				chip.ref.kind !== "ontology" ||
				chip.ref.id !== ontologyKey(chip.definition) ||
				!observedKeys.has(chip.ref.id)
			) {
				complete = false;
				return [];
			}
			return deniedDefinitions.has(chip.ref.id) ? [] : [chip];
		}
		if (!chip) return [];
		if (chip.ref.kind === "email") {
			const mail = mails.get(chip.ref.id);
			return mail ? [mail] : [];
		}
		return allowed({ ...chip.ref, version: chip.version }) ? [chip] : [];
	});
	const target = targetId ? (mails.get(targetId) ?? null) : null;
	const basis = replyProposal.safeParse(answer.proposal).data?.basis;
	if (
		basis?.evidence.some(
			(item) =>
				item.kind === "ontology" &&
				!retained.some((chip) => chipIdentity(chip) === evidenceIdentity(item)),
		)
	)
		complete = false;
	return {
		retained,
		target,
		targetId,
		contextAllowed: context.every(allowed),
		safe:
			complete &&
			refs.every(allowed) &&
			!deniedDefinitions.size &&
			(!targetId || Boolean(target)),
	};
}

export function stripPrivateDocEvidence(answer: Record<string, unknown>) {
	const {
		guidance_digest: _guidance,
		ontology_observed: _ontology,
		reply_observed: _observed,
		...visibleAnswer
	} = answer;
	const proposal =
		isArguments(visibleAnswer.proposal) &&
		visibleAnswer.proposal.kind === "reply_draft"
			? Object.fromEntries(
					Object.entries(visibleAnswer.proposal).filter(
						([key]) => key !== "basis",
					),
				)
			: visibleAnswer.proposal;
	return { ...visibleAnswer, ...(proposal !== undefined && { proposal }) };
}

function isOntologySource(source: unknown) {
	return (
		isArguments(source) &&
		(source.definition !== undefined ||
			(isArguments(source.ref) && source.ref.kind === "ontology"))
	);
}

export function needsDocEvidenceAccess(answer: unknown) {
	return (
		isArguments(answer) &&
		(replyTarget(answer) !== undefined ||
			answer.ontology_observed !== undefined ||
			(Array.isArray(answer.sources) && answer.sources.some(isOntologySource)))
	);
}

export async function projectDocEvidence<
	T extends {
		id: string;
		answer: Json;
		context: Json;
		confirmation: Json | null;
	},
>(
	db: Transaction<DB>,
	owner: string,
	turn: T,
): Promise<T & Pick<DocTurn, "why_doc_acted" | "evidence_unavailable">> {
	if (!isArguments(turn.answer) || !needsDocEvidenceAccess(turn.answer))
		return turn;
	const {
		rows: [stored],
	} = await sql<{
		share_sources: unknown;
		confirmed_at: string | null;
		actor: string | null;
	}>`
		select t.share_sources, to_jsonb(r.created_at) #>> '{}' as confirmed_at, p.name as actor
		from doc_turn t
		left join save_receipt r on r.idempotency_key = t.confirmation_key
			and r.verb = 'doc-confirmation' and r.knowledge_user_id = t.owner_user_id
		left join party p on p.id = t.owner_user_id
		where t.id = ${turn.id} and t.owner_user_id = ${owner}
	`.execute(db);
	const access = await docEvidenceAccess(db, owner, {
		...turn,
		share_sources: stored?.share_sources,
	});
	const candidate = replyProposal.safeParse(turn.answer.proposal).data;
	const receipt = receiptResult.safeParse(turn.confirmation).data;
	const draftAccess = receipt
		? await assertDraftReadable(db, owner, receipt.id)
		: false;
	const { retained, target, safe, contextAllowed, targetId } = access;
	const { basis } = candidate ?? {};
	const refKeys = basis && new Set(basis.evidence.map(evidenceIdentity));
	const evidence = refKeys
		? retained.filter((chip) => refKeys.has(chipIdentity(chip)))
		: [];
	const visible = stripPrivateDocEvidence(turn.answer);
	if (target && isArguments(visible.proposal))
		visible.proposal = { ...visible.proposal, target };
	const why_doc_acted = basis && {
		target,
		evidence,
		reason: safe ? basis.reason : null,
		actor_user_id: receipt && stored?.confirmed_at ? owner : null,
		actor_name: receipt && stored?.confirmed_at ? stored.actor : null,
		confirmed_at: receipt ? (stored?.confirmed_at ?? null) : null,
		outcome: !receipt
			? { kind: "proposed" as const }
			: {
					...(receipt.existing
						? { kind: "existing" as const }
						: { kind: "saved" as const, version: 1 as const }),
					...(draftAccess && { id: receipt.id, href: receipt.href }),
				},
	};
	return {
		...turn,
		context: contextAllowed ? turn.context : null,
		confirmation: receipt && !draftAccess ? null : turn.confirmation,
		answer: safe
			? { ...visible, ...(candidate && { sources: retained }) }
			: {
					kind: turn.answer.kind,
					text: null,
					sources: retained,
					proposal: null,
				},
		...(why_doc_acted && { why_doc_acted }),
		...(!safe && {
			evidence_unavailable: targetId
				? target
					? ("email_evidence" as const)
					: ("source" as const)
				: ("source" as const),
		}),
	};
}
