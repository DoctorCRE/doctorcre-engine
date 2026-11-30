import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { nextDealDetailQuery } from "./deals/next-detail.ts";
import {
	planChecklist,
	resolvedWorkflowOverride,
	type WorkflowOverride,
	workflowPlanOf,
} from "./deals/plan-read.ts";
import {
	accessibleRevisionSources,
	dealKnowledgeTraits,
	matchingKnowledgeTraits,
	type SourcedRevision,
	sourcedRevisionFields,
} from "./knowledge/market.ts";
import type { DB } from "./next-database.d.ts";
import { sortedHash } from "./save.ts";
import { UUID } from "./uuid.ts";

const key = z
	.string()
	.regex(/^[a-z][a-z0-9_]*$/)
	.max(100);
export const knowledgeFilters = z.strictObject({
	topic: key.optional(),
	deal_kind: key.optional(),
	practice_type: key.optional(),
	deal_id: z
		.string()
		.regex(UUID)
		.transform((id) => id.toLowerCase())
		.optional(),
});
type Filters = z.infer<typeof knowledgeFilters>;
type Workflow = Extract<
	NonNullable<Awaited<ReturnType<typeof workflowFor>>>,
	{ state: "current" }
>;
type Revision = SourcedRevision & {
	topics: string[];
	rank: number[];
	vendor_party_id: string | null;
	loan_program: string | null;
	overrides: (WorkflowOverride & { todo_key: string })[];
};
type RevisionKey = Pick<Revision, "item_id" | "version">;
export type KnowledgeEvidence = {
	label: string;
	href: string;
} & (
	| { ref: { kind: "knowledge"; id: string }; version: number }
	| { ref: { kind: "knowledge_source"; id: string } }
);
export type GuidancePage = { signature: string; after: RevisionKey };

export const knowledgeKey = (id: string, version: number) =>
	`knowledge:${id}:${version}`;

async function workflowFor(db: Transaction<DB>, deal: string) {
	const record = await db
		.selectFrom("deal")
		.select((eb) => workflowPlanOf(eb.ref("id")).as("workflow"))
		.where("id", "=", deal)
		.executeTakeFirst();
	return record?.workflow;
}

async function validFilters(db: Transaction<DB>, f: Filters) {
	const {
		rows: [result],
	} = await sql<{ valid: boolean }>`
		select (${f.topic ?? null}::text is null or exists (select from knowledge_topic where slug = ${f.topic ?? null}))
		and (${f.deal_kind ?? null}::text is null or exists (select from deal_kind where slug = ${f.deal_kind ?? null}))
		and (${f.practice_type ?? null}::text is null or exists (select from practice_type where slug = ${f.practice_type ?? null}))
		and (${f.deal_id ?? null}::uuid is null or exists (
			select from (${dealKnowledgeTraits(sql.val(f.deal_id ?? null))}) traits
			where (${f.deal_kind ?? null}::text is null or traits.deal_kind is null or traits.deal_kind = ${f.deal_kind ?? null})
				and (${f.practice_type ?? null}::text is null or traits.practice_type is null or traits.practice_type = ${f.practice_type ?? null})
		)) as valid
	`.execute(db);
	return result?.valid ?? false;
}

async function matchingRevisions(
	db: Transaction<DB>,
	filters: Filters,
	workflow: Workflow | null,
	playbook: boolean,
) {
	const {
		topic = null,
		deal_kind = null,
		practice_type = null,
		deal_id = null,
	} = filters;
	const traits = deal_id
		? dealKnowledgeTraits(sql.val(deal_id))
		: sql`select null::uuid as deal_id, ${deal_kind}::text as deal_kind,
			null::uuid as client_party_id, ${practice_type}::text as practice_type, null::text as practice_stage`;
	const matches = sql`${matchingKnowledgeTraits()}
		and (num_nonnulls(s.workflow_id, s.todo_key) = 0 or exists (
			select from workflow_steps_for_deal(traits.deal_id) step
			where (s.workflow_id is null or s.workflow_id = step.workflow_id)
				and (s.todo_key is null or s.todo_key = step.todo_key)
		))
		and (s.market_city is null or market_town_current(s.market_id, s.market_city))
		and knowledge_deal_geography_matches(traits.deal_id, s.market_id, s.market_city)`;
	const overrides =
		workflow && !playbook
			? sql`(select coalesce(jsonb_agg(to_jsonb(exception) ||
			jsonb_build_object('todo_key', placement.todo_key) order by placement.todo_key), '[]')
			from (
				select distinct s.todo_key from knowledge_scope s
				where (s.item_id, s.version) = (r.item_id, r.version)
					and s.todo_key is not null and ${matches}
			) placement
			cross join lateral (${resolvedWorkflowOverride(sql.ref("placement.todo_key"))}) exception)`
			: sql`'[]'::jsonb`;
	const { rows } = await sql<{
		revision: Revision | null;
		needs_review: boolean;
	}>`
		select case when scope.rank is not null or not exists (
			select from knowledge_scope s where (s.item_id, s.version) = (r.item_id, r.version)
		) then to_jsonb(revision) end as revision,
		exists (
			select from knowledge_scope s where (s.item_id, s.version) = (r.item_id, r.version)
				and s.deal_id = traits.deal_id and (${matches}) is not true
		) as needs_review
		from knowledge_item i
		cross join lateral current_knowledge_revision(i.id) r
		cross join lateral (${accessibleRevisionSources}) source
		cross join (${traits}) traits
		cross join lateral (
			select array_agg(t.topic order by t.topic collate "C") as topics from knowledge_revision_topic t
			where (t.item_id, t.version) = (r.item_id, r.version)
				and (${topic}::text is null or t.topic = ${topic})
			having count(*) > 0
		) topics
		left join lateral (
			select array[(s.deal_id is not null)::int, (s.client_party_id is not null)::int,
				(s.practice_type is not null)::int, (s.practice_stage is not null)::int,
				(s.market_city is not null)::int, (s.market_id is not null)::int,
				(s.deal_kind is not null)::int] as rank
			from knowledge_scope s where (s.item_id, s.version) = (r.item_id, r.version) and ${matches}
			order by rank desc limit 1
		) scope on true
		cross join lateral (
			select ${sourcedRevisionFields}, topics.topics, r.vendor_party_id, r.loan_program,
				coalesce(scope.rank, array[0,0,0,0,0,0,0]) as rank, ${overrides} as overrides
		) revision
		where case when ${playbook} then i.kind = 'playbook'
			else i.kind not in ('playbook', 'workflow', 'lesson') end
		order by topics.topics[1] collate "C", r.title collate "C", r.item_id
	`.execute(db);
	return {
		items: rows.flatMap(({ revision }) => (revision ? [revision] : [])),
		scope_needs_review: rows.some(({ needs_review }) => needs_review),
	};
}

function evidenceFor({
	item_id,
	version,
	title,
}: Pick<Revision, "item_id" | "version" | "title">): KnowledgeEvidence {
	return {
		ref: { kind: "knowledge", id: item_id },
		label: title,
		href: `/api/engine/knowledge/${item_id}/${version}`,
		version,
	};
}

function withEvidence(
	{ rank: _rank, overrides: _overrides, ...revision }: Revision,
	remember: (record: KnowledgeEvidence) => unknown,
) {
	return {
		...revision,
		sources: rememberSources(revision, remember),
		evidence_label: revision.freshness.stale
			? "stale_approved_knowledge"
			: "approved_knowledge",
		evidence: remember(evidenceFor(revision)),
	};
}

function rememberSources(
	revision: Pick<Revision, "item_id" | "version" | "title" | "sources">,
	remember: (record: KnowledgeEvidence) => unknown,
) {
	const { href } = evidenceFor(revision);
	return revision.sources.map((source, index) => ({
		...source,
		evidence: remember({
			ref: { kind: "knowledge_source", id: source.id },
			label: `${revision.title} · source${revision.sources.length > 1 ? ` ${index + 1}` : ""}${source.observed_on ? ` from ${source.observed_on}` : ""}`,
			href,
		}),
	}));
}

async function exactWorkflow(
	db: Transaction<DB>,
	deal: string,
	workflow: Workflow,
	topic: string | null,
	remember: (record: KnowledgeEvidence) => unknown,
) {
	const {
		rows: [revision],
	} = await sql<{
		item_id: string;
		version: number;
		title: string;
		notes: string | null;
		sources: SourcedRevision["sources"];
	}>`
		select r.item_id, r.version, r.title, r.notes, source.sources from current_knowledge_revision(${workflow.id}::uuid) r
		cross join lateral (${accessibleRevisionSources}) source
		where r.version = ${workflow.version} and (${topic}::text is null or exists (
			select from knowledge_revision_topic t where (t.item_id, t.version, t.topic) =
				(r.item_id, r.version, ${topic})
		))
	`.execute(db);
	if (!revision) return null;
	const record = await nextDealDetailQuery(db, deal).executeTakeFirst();
	if (!record) return null;
	const checklist = planChecklist({ ...record, workflow });
	const progress = new Map(
		checklist.phases.flatMap(({ items }) =>
			items.map((item) => [item.id, item]),
		),
	);
	return {
		...revision,
		sources: rememberSources(revision, remember),
		evidence_label: "approved_workflow",
		evidence: remember(evidenceFor(revision)),
		steps: workflow.steps.map((step) => ({
			...step,
			status: progress.get(step.todo_key)?.status,
			finished_on: progress.get(step.todo_key)?.finished_on ?? step.finished_on,
		})),
	};
}

const rankOf = (item: Revision) => item.rank.join("");

export async function readDocKnowledge(
	db: Transaction<DB>,
	filters: Filters,
	query:
		| { kind: "playbook"; playbook_id?: string }
		| {
				kind: "guidance";
				cursor?: string;
				pages: Record<string, GuidancePage>;
		  },
	remember: (record: KnowledgeEvidence) => unknown,
) {
	if (
		(!filters.topic &&
			!filters.deal_id &&
			!filters.deal_kind &&
			!filters.practice_type) ||
		!(await validFilters(db, filters))
	)
		return {
			status:
				query.kind === "guidance" && query.cursor ? "restart" : "unavailable",
		};

	const deal = filters.deal_id;
	const selected = deal ? await workflowFor(db, deal) : null;
	const workflow = selected?.state === "current" ? selected : null;
	const { items, scope_needs_review } = await matchingRevisions(
		db,
		filters,
		workflow,
		query.kind === "playbook",
	);

	if (query.kind === "guidance") {
		const signature = sortedHash({ filters, items, scope_needs_review });
		const page = query.cursor ? query.pages[query.cursor] : undefined;
		const after = page
			? items.findIndex(
					({ item_id, version }) =>
						item_id === page.after.item_id && version === page.after.version,
				)
			: -1;
		if (query.cursor && (page?.signature !== signature || after < 0))
			return { status: "restart" };
		const visible = items.slice(after + 1, after + 11);
		const last = visible.at(-1);
		const next_cursor =
			last && items.length > after + 11 ? crypto.randomUUID() : null;
		if (next_cursor && last)
			query.pages[next_cursor] = {
				signature,
				after: { item_id: last.item_id, version: last.version },
			};
		return {
			guidance: visible.map((row) => ({
				...withEvidence(row, remember),
				...(deal && {
					overrides: row.overrides.map((override) => ({
						...override,
						evidence_label: "partner_override" as const,
					})),
				}),
			})),
			next_cursor,
			scope_needs_review,
		};
	}

	const byTopic = new Map<string, Revision[]>();
	for (const item of items)
		for (const topic of item.topics)
			byTopic.set(topic, [...(byTopic.get(topic) ?? []), item]);
	const topics = [...byTopic.keys()].sort();
	const topMatches = topics.slice(0, 10).map((topic) => {
		const group = byTopic.get(topic) ?? [];
		const rank = group.map(rankOf).sort().at(-1);
		return { topic, top: group.filter((item) => rankOf(item) === rank) };
	});
	const choice = query.playbook_id;
	if (
		choice &&
		!topMatches.some(({ top }) => top.some(({ item_id }) => item_id === choice))
	)
		return { status: "unavailable" };
	return {
		playbooks: topMatches.map(({ topic, top }) => {
			const chosen = choice
				? top.find(({ item_id }) => item_id === choice)
				: undefined;
			const item = chosen ?? (top.length === 1 ? top[0] : undefined);
			return item
				? { topic, playbook: withEvidence(item, remember) }
				: {
						topic,
						choices: top.map(({ item_id, version, title }) => ({
							item_id,
							version,
							title,
						})),
					};
		}),
		narrow: topics.length > 10,
		workflow_state: selected?.state ?? null,
		workflow:
			deal && workflow
				? await exactWorkflow(
						db,
						deal,
						workflow,
						filters.topic ?? null,
						remember,
					)
				: null,
		scope_needs_review,
	};
}
