import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { Refusal } from "./answer.ts";
import { sqlState } from "./failure.ts";
import {
	createSharedKnowledgeDraft,
	knowledgeDraftFields,
	knowledgeGates,
	knowledgeKind,
} from "./knowledge/drafts.ts";
import type { DB } from "./next-database.d.ts";
import { ACTING_USER } from "./next-save.ts";
import { SaveRefusal } from "./save.ts";
import { isArguments } from "./save-door.ts";

const { gate_on: _revisionGates, ...revisionFields } =
	knowledgeDraftFields.shape.revision.shape;
const revision = z.strictObject(revisionFields);
const draftFields = {
	...knowledgeDraftFields.shape,
	revision,
	gate_on: knowledgeGates.optional(),
	concept_links: z
		.array(
			z.strictObject({
				concept: knowledgeDraftFields.shape.topics.element,
				enforcement: z.enum(["advisory", "mandatory_read"]),
			}),
		)
		.optional(),
};
export const knowledgeDraftProposal = z
	.strictObject({
		kind: z.literal("knowledge_draft"),
		knowledge_kind: knowledgeKind,
		...draftFields,
	})
	.refine(
		(draft) =>
			draft.knowledge_kind === "company_rule" || !draft.gate_on?.length,
		{ path: ["gate_on"] },
	);
export const knowledgeDraftEdits = z
	.strictObject({ ...draftFields, revision: revision.partial() })
	.partial();
export const knowledgeDraftAction = z.enum(["save_draft", "approve_live"]);

type Proposal = z.infer<typeof knowledgeDraftProposal>;
type Action = z.infer<typeof knowledgeDraftAction>;
type Edits = z.infer<typeof knowledgeDraftEdits>;

export function allowsKnowledgeDraft(context: unknown) {
	return (
		isArguments(context) &&
		context.knowledge_draft === true &&
		!Object.hasOwn(context, "second_opinion_of") &&
		!Object.hasOwn(context, "skill")
	);
}

export function withoutKnowledgeDraftContext<T>(context: T) {
	if (!isArguments(context) || !Object.hasOwn(context, "knowledge_draft"))
		return context;
	const { knowledge_draft: _capability, ...record } = context;
	return Object.keys(record).length ? record : null;
}

export async function knowledgeDraftSourcesAvailable(
	tx: Transaction<DB>,
	sources: Proposal["sources"],
	claim?: {
		deals: string[];
		emails: string[];
		documents: string[];
		sources: string[];
	},
) {
	const records = sources.filter(
		(source) => source.activity_id || source.document_id || source.deal_id,
	);
	if (!records.length) return true;
	const {
		rows: [check],
	} = await sql<{ accessible: boolean }>`
		select exists (select from app_user where is_account_partner and id <> ${ACTING_USER})
		and not exists (
			select from jsonb_populate_recordset(null::next.knowledge_source, ${JSON.stringify(records)}::jsonb) s
			where not knowledge_source_accessible_to(${ACTING_USER}, s.activity_id, s.document_id, s.deal_id)
				or exists (
					select from app_user u where u.is_account_partner
						and not knowledge_source_accessible_to(u.id, s.activity_id, s.document_id, s.deal_id)
				)
				${
					claim
						? sql`or not (
					coalesce(s.deal_id = any(${claim.deals}::uuid[]), false)
					or coalesce(s.activity_id = any(${claim.emails}::uuid[]), false)
					or coalesce(s.document_id = any(${claim.documents}::uuid[]), false)
					or exists (
						select from knowledge_source known where known.id = any(${claim.sources}::uuid[])
							and (known.activity_id = s.activity_id or known.document_id = s.document_id or known.deal_id = s.deal_id)
					)
				)`
						: sql``
				}
		) as accessible
	`.execute(tx);
	return check?.accessible === true;
}

export async function saveKnowledgeDraftConfirmation(
	tx: Transaction<DB>,
	proposal: Proposal,
	action: Action,
	edits: Edits | undefined,
) {
	const parsed = knowledgeDraftProposal.safeParse({
		...proposal,
		...edits,
		revision: { ...proposal.revision, ...edits?.revision },
	});
	if (!parsed.success)
		throw new SaveRefusal(
			new Refusal(400, "invalid_field_value", {
				fields: [
					...new Set(parsed.error.issues.map(({ path }) => path.join("."))),
				],
			}),
		);
	const draft = parsed.data;
	if (draft.concept_links?.length)
		throw new SaveRefusal(
			new Refusal(422, "knowledge_concept_links_unavailable"),
		);
	if (draft.knowledge_kind === "lesson" && draft.supersedes_item_ids?.length)
		throw new SaveRefusal(new Refusal(422, "lesson_supersession_unavailable"));
	const {
		rows: [lock],
	} = await sql<{ locked: boolean }>`
		select lock_knowledge_draft_sources(${JSON.stringify(draft.sources)}::jsonb) as locked
	`.execute(tx);
	if (
		!lock?.locked ||
		!(await knowledgeDraftSourcesAvailable(tx, draft.sources))
	)
		throw new SaveRefusal(new Refusal(422, "knowledge_source_unavailable"));

	const { item_id, version } = await createSharedKnowledgeDraft(tx, {
		...draft,
		kind: draft.knowledge_kind,
		revision: { ...draft.revision, gate_on: draft.gate_on },
	});
	const item = {
		kind: proposal.kind,
		item_id,
		version,
		href: `/knowledge?item=${item_id}&version=${version}`,
	};
	if (action === "save_draft") return { ...item, action, status: "draft" };
	const status = draft.knowledge_kind === "lesson" ? "reference" : "approved";
	try {
		if (status === "reference") {
			await sql`select decide_knowledge_revision(${item_id}::uuid, ${version}, 'draft', 'reference')`.execute(
				tx,
			);
		} else {
			await sql`select decide_knowledge_revision(${item_id}::uuid, ${version}, 'draft', 'proposed')`.execute(
				tx,
			);
			await sql`select decide_knowledge_revision(${item_id}::uuid, ${version}, 'proposed', 'approved',
				knowledge_business_day(), knowledge_business_day())`.execute(tx);
		}
	} catch (error) {
		if (sqlState(error) === "P0002")
			throw new SaveRefusal(new Refusal(409, "version_conflict"));
		throw error;
	}
	return { ...item, action, status };
}

export function opportunityLessonDraft(
	item: { id: string; name: string; on: string },
	origin: {
		label: string;
		offer: string | null;
		timing: string | null;
		channel: string | null;
		introducer: string | null;
	},
	trial: {
		deliverable: { delivered: number; replies: number };
		consultation: { delivered: number; replies: number };
		unknown_replies: number;
	},
) {
	const details = [
		origin.introducer,
		origin.offer,
		origin.timing,
		origin.channel,
	]
		.filter(Boolean)
		.join(", ");
	return {
		kind: "knowledge_draft",
		knowledge_kind: "lesson",
		revision: {
			title: `${item.name}: opportunity case note`,
			notes: [
				`Won on ${item.on}. Recorded origin: ${origin.label}${details ? ` (${details})` : ""}.`,
				`In the report period, deliverables drew ${trial.deliverable.replies} replies from ${trial.deliverable.delivered} deliveries, and consultations drew ${trial.consultation.replies} from ${trial.consultation.delivered}. ${trial.unknown_replies} responses have no matching reviewed trial arm in the period.`,
				"One case supports a dated observation. The comparison does not establish why the deal was won.",
			].join("\n\n"),
		},
		sources: [{ deal_id: item.id, observed_on: item.on }],
		scopes: [],
		topics: [],
	} satisfies Proposal;
}
