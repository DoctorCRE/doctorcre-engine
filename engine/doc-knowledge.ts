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
import {
	financingBrief,
	matchLenders,
	readFinancingContext,
	withDatedTermsWithheld,
} from "./vendors/financing.ts";

const key = z
	.string()
	.regex(/^[a-z][a-z0-9_]*$/)
	.max(100);
const uuid = z
	.string()
	.regex(UUID)
	.transform((id) => id.toLowerCase());
export const knowledgeFilters = z.strictObject({
	topic: key.optional(),
	deal_kind: key.optional(),
	practice_type: key.optional(),
	deal_id: uuid.optional(),
});
export const knowledgeSearchInput = knowledgeFilters
	.extend({
		query: z.string().trim().min(1).max(200).optional(),
		concept: key.optional(),
		phase: z
			.enum([
				"pending",
				"research",
				"site_selection",
				"negotiation",
				"legal",
				"due_diligence",
				"closing",
				"closed",
			])
			.optional(),
		kinds: z
			.array(
				z.enum([
					"playbook",
					"rule_of_thumb",
					"market_observation",
					"lender_term",
					"company_rule",
					"doctrine",
					"procedure",
					"rubric",
					"lesson",
				]),
			)
			.min(1)
			.max(9)
			.optional(),
		include_lessons: z.boolean().optional(),
	})
	.refine(
		({ query, deal_id, topic, concept, phase, deal_kind, practice_type }) =>
			Boolean(
				query ||
					deal_id ||
					topic ||
					concept ||
					phase ||
					deal_kind ||
					practice_type,
			),
		{ message: "Supply a query, deal, or knowledge filter" },
	);
export const knowledgeItemsInput = z.strictObject({
	item_ids: z
		.array(uuid)
		.min(1)
		.max(3)
		.refine((ids) => new Set(ids).size === ids.length),
	deal_id: uuid.optional(),
});
type Search = z.infer<typeof knowledgeSearchInput>;
type Items = z.infer<typeof knowledgeItemsInput>;
type Filters = z.infer<typeof knowledgeFilters>;
type Workflow = Extract<
	NonNullable<Awaited<ReturnType<typeof workflowFor>>>,
	{ state: "current" }
>;
type Revision = SourcedRevision & {
	approved_at: string | null;
	topics: string[];
	rank: number[];
	vendor_party_id: string | null;
	loan_program: string | null;
	overrides: (WorkflowOverride & { todo_key: string })[];
};
type RevisionKey = Pick<Revision, "item_id" | "version">;
type EvidenceLabel =
	| "approved_knowledge"
	| "stale_approved_knowledge"
	| "dated_lender_snapshot"
	| "historical_lesson";
type EvidenceDetails = {
	evidence_label: EvidenceLabel;
	snapshot_date: string | null;
};
type ReadRevision = Omit<
	SourcedRevision,
	"effective_on" | "last_checked_on" | "freshness"
> & {
	effective_on: string | null;
	last_checked_on: string | null;
	freshness: SourcedRevision["freshness"] | null;
};
export type KnowledgeEvidence = {
	label: string;
	href: string;
} & (
	| ({
			ref: { kind: "knowledge"; id: string };
			version: number;
	  } & Partial<EvidenceDetails>)
	| {
			ref: { kind: "knowledge_source"; id: string };
			parent_knowledge_key: string;
	  }
);
export type GuidancePage = { signature: string; after: RevisionKey };

export const knowledgeKey = (id: string, version: number) =>
	`knowledge:${id}:${version}`;

export const phaseOfDeal = sql`select phase from deal_state where deal_id = traits.deal_id`;

export const matchingDealScope = sql`${matchingKnowledgeTraits()}
	and (num_nonnulls(s.workflow_id, s.todo_key) = 0 or exists (
		select from workflow_steps_for_deal(traits.deal_id) step
		where (s.workflow_id is null or s.workflow_id = step.workflow_id)
			and (s.todo_key is null or s.todo_key = step.todo_key)
	))
	and (s.market_city is null or market_town_current(s.market_id, s.market_city))
	and knowledge_deal_geography_matches(traits.deal_id, s.market_id, s.market_city)`;

export const matchingDealGuidance = sql`${matchingDealScope}
	and (s.phase is null or s.phase = (${phaseOfDeal}))
	and (s.concept is null or exists (
		select from deal_active_concepts(traits.deal_id) active where active.concept = s.concept
	))`;

export const scopeRank = sql`array[(s.deal_id is not null)::int, (s.client_party_id is not null)::int,
	(s.concept is not null)::int, (s.phase is not null)::int, (s.practice_type is not null)::int,
	(s.practice_stage is not null)::int, (s.market_city is not null)::int, (s.market_id is not null)::int,
	(s.deal_kind is not null)::int]`;

const globalScopeRank = sql`array[0,0,0,0,0,0,0,0,0]`;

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
	playbook: boolean | "task",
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
	const overrides =
		workflow && !playbook
			? sql`(select coalesce(jsonb_agg(to_jsonb(exception) ||
			jsonb_build_object('todo_key', placement.todo_key) order by placement.todo_key), '[]')
			from (
				select distinct s.todo_key from knowledge_scope s
				where (s.item_id, s.version) = (r.item_id, r.version)
					and s.todo_key is not null and ${matchingDealGuidance}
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
				and s.deal_id = traits.deal_id and (${matchingDealGuidance}) is not true
		) as needs_review
		from knowledge_item i
		cross join lateral live_knowledge_revision(i.id) r
		cross join lateral (${accessibleRevisionSources}) source
		cross join (${traits}) traits
		cross join lateral (
			select array_agg(t.topic order by t.topic collate "C") as topics from knowledge_revision_topic t
			where (t.item_id, t.version) = (r.item_id, r.version)
				and (${topic}::text is null or t.topic = ${topic} or (
					${playbook === "task" && !!deal_id} and t.topic = 'doc_behavior' and i.kind <> 'playbook'
					and exists (select from knowledge_scope s where (s.item_id, s.version) = (r.item_id, r.version))
				))
			having count(*) > 0
		) topics
		left join lateral (
			select ${scopeRank} as rank
			from knowledge_scope s where (s.item_id, s.version) = (r.item_id, r.version) and ${matchingDealGuidance}
			order by rank desc limit 1
		) scope on true
		cross join lateral (
			select ${sourcedRevisionFields},
				to_char(r.approved_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as approved_at,
				topics.topics, r.vendor_party_id, r.loan_program,
				coalesce(scope.rank, ${globalScopeRank}) as rank, ${overrides} as overrides
		) revision
		where case when ${playbook === "task"} then i.kind in ('playbook', 'company_rule', 'procedure', 'doctrine', 'rubric', 'rule_of_thumb')
			when ${playbook === true} then i.kind = 'playbook'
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
}: Pick<Revision, "item_id" | "version" | "title">) {
	return {
		ref: { kind: "knowledge" as const, id: item_id },
		label: title,
		href: `/api/engine/knowledge/${item_id}/${version}`,
		version,
	};
}

function evidenceDetails(
	revision: Pick<
		ReadRevision,
		"kind" | "observed_on" | "effective_on" | "last_checked_on" | "freshness"
	>,
): EvidenceDetails {
	const { kind, observed_on, effective_on, last_checked_on, freshness } =
		revision;
	if (kind === "lender_term")
		return {
			evidence_label: "dated_lender_snapshot",
			snapshot_date: observed_on ?? last_checked_on ?? effective_on,
		};
	if (kind === "lesson")
		return {
			evidence_label: "historical_lesson",
			snapshot_date: observed_on ?? effective_on,
		};
	if (freshness?.stale)
		return {
			evidence_label: "stale_approved_knowledge",
			snapshot_date: last_checked_on ?? observed_on ?? effective_on,
		};
	return {
		evidence_label: "approved_knowledge",
		snapshot_date: last_checked_on ?? effective_on,
	};
}

function withEvidence(
	{
		rank: _rank,
		overrides: _overrides,
		approved_at: _approved_at,
		...stored
	}: Revision,
	remember: (record: KnowledgeEvidence) => unknown,
) {
	const revision = withDatedTermsWithheld(stored);
	const details = evidenceDetails(revision);
	return {
		...revision,
		sources: rememberSources(revision, remember),
		...details,
		evidence: remember({ ...evidenceFor(revision), ...details }),
	};
}

async function dealFinancing(
	db: Transaction<DB>,
	deal: string,
	remember: (record: KnowledgeEvidence) => unknown,
) {
	const { need, candidates, introductions } = await readFinancingContext(
		db,
		deal,
	);
	const { items } = await matchingRevisions(db, { deal_id: deal }, null, false);
	const terms = items.filter(({ kind }) => kind === "lender_term");
	const brief = financingBrief(
		matchLenders(need, candidates, terms),
		introductions,
	);
	return {
		...brief,
		lenders: brief.lenders.map((lender) => ({
			...lender,
			programs: lender.programs.map((program) => ({
				...program,
				terms: program.terms.map((term) => withEvidence(term, remember)),
			})),
		})),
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
			parent_knowledge_key: knowledgeKey(revision.item_id, revision.version),
		}),
	}));
}

const retrievableRevision = sql`
	select live.* from live_knowledge_revision(i.id) live where i.kind <> 'lesson'
	union all
	select lesson.* from (
		select * from knowledge_revision
		where item_id = i.id and i.kind = 'lesson' and status = 'reference'
		order by version desc limit 1
	) lesson
	where (lesson.expires_on is null or lesson.expires_on > knowledge_business_day())
		and not exists (
			select from knowledge_supersession edge
			cross join lateral current_knowledge_revision(edge.item_id) newer
			where edge.supersedes_item_id = i.id and edge.version = newer.version
		)`;

const activeOverrides = (deal: string | null) => sql`
	select o.id, o.todo_key, o.deal_id, o.client_party_id, o.amount::text, o.upper_amount::text, o.reason,
		case when o.deal_id is null then 'client' else 'deal' end as target,
		'partner_override'::text as evidence_label
	from playbook_override o
	where (o.item_id, o.version) = (r.item_id, r.version) and o.ended_at is null
		and (o.deal_id = ${deal}::uuid or exists (
			select from deal_party dp where dp.deal_id = ${deal}::uuid and dp.role = 'client'
				and dp.party_id = o.client_party_id
		))`;

const nullableFreshness = sql`case when r.last_checked_on is not null then revision.freshness end`;

export async function readKnowledgeItems(
	db: Transaction<DB>,
	{ item_ids, deal_id }: Items,
	remember: (record: KnowledgeEvidence) => unknown,
) {
	const { rows } = await sql<{
		item: ReadRevision & {
			status: "approved" | "reference";
			vendor_party_id: string | null;
			loan_program: string | null;
			gate_on: string[];
			overrides: (WorkflowOverride & {
				id: string;
				todo_key: string;
				deal_id: string | null;
				client_party_id: string | null;
				evidence_label: "partner_override";
			})[];
			supersedes: string[];
		};
	}>`
		select to_jsonb(revision) || jsonb_build_object(
			'freshness', ${nullableFreshness}, 'vendor_party_id', r.vendor_party_id,
			'loan_program', r.loan_program, 'gate_on', r.gate_on, 'status', r.status,
			'overrides', (select coalesce(jsonb_agg(o order by o.todo_key, o.deal_id nulls last, o.id), '[]')
				from (${activeOverrides(deal_id ?? null)}) o),
			'supersedes', array(select edge.supersedes_item_id from knowledge_supersession edge
				where (edge.item_id, edge.version) = (r.item_id, r.version) order by edge.supersedes_item_id)
		) as item
		from unnest(${item_ids}::uuid[]) with ordinality requested(id, position)
		join knowledge_item i on i.id = requested.id
		cross join lateral (${retrievableRevision}) r
		cross join lateral (${accessibleRevisionSources}) source
		cross join lateral (select ${sourcedRevisionFields}) revision
		order by requested.position
	`.execute(db);
	const items = rows.map(({ item: stored }) => {
		const revision = withDatedTermsWithheld(stored);
		const details = evidenceDetails(revision);
		return {
			...revision,
			...details,
			evidence: remember({ ...evidenceFor(revision), ...details }),
			sources: rememberSources(revision, remember),
		};
	});
	return {
		items,
		unavailable_ids: item_ids.filter(
			(id) => !items.some((item) => item.item_id === id),
		),
	};
}

const precedenceTiers = [
	"partner_override",
	"current_carr_standard",
	"dated_snapshot",
	"historical_lesson",
] as const;
const knowledgeOrder = sql`order by tier, specificity desc, relevance desc,
	coalesce(effective_on, observed_on) desc nulls last, approved_at desc nulls last, item_id`;
type SearchRow = Pick<
	ReadRevision,
	| "item_id"
	| "version"
	| "kind"
	| "title"
	| "notes"
	| "effective_on"
	| "last_checked_on"
	| "observed_on"
	| "freshness"
> & {
	tier: 1 | 2 | 3 | 4;
	headline: string | null;
	gate_on: string[];
	concepts: string[];
	peer: RevisionKey & Pick<ReadRevision, "title" | "effective_on">;
};
export type ActiveConcept = {
	concept: string;
	label: string;
	kind: string;
	matched_by: string;
};

export async function searchDocKnowledge(db: Transaction<DB>, filters: Search) {
	const {
		deal_id = null,
		topic = null,
		query = null,
		concept = null,
		phase = null,
		deal_kind = null,
		practice_type = null,
		kinds = null,
		include_lessons = true,
	} = filters;
	const {
		rows: [result],
	} = await sql<{
		valid: boolean;
		active_concepts: ActiveConcept[];
		total_matches: number;
		cards: SearchRow[];
	}>`
		with input as (
			select ${query}::text as query, websearch_to_tsquery('english', ${query}::text) as tsq,
				${concept}::text as concept, ${phase}::text as phase,
				${deal_kind}::text as deal_kind, ${practice_type}::text as practice_type
		), deal_traits as (
			select traits.*, (${phaseOfDeal}) as phase
			from (${dealKnowledgeTraits(sql.val(deal_id))}) traits
		), traits as (
			select deal_id, client_party_id, practice_stage, coalesce(d.phase, input.phase) as phase,
				coalesce(d.deal_kind, input.deal_kind) as deal_kind,
				coalesce(d.practice_type, input.practice_type) as practice_type
			from input left join deal_traits d on true
			where (${deal_id}::uuid is null or d.deal_id is not null)
				and (input.phase is null or d.phase is null or input.phase = d.phase)
				and (input.deal_kind is null or d.deal_kind is null or input.deal_kind = d.deal_kind)
				and (input.practice_type is null or d.practice_type is null or input.practice_type = d.practice_type)
		), active as (
			select * from deal_active_concepts(${deal_id}::uuid)
		), expanded as (
			select concept from active
			union select concept from input where concept is not null
			union select syn.concept from input join knowledge_concept_synonym syn on
				syn.alias = lower(input.query)
				or (
					btrim(regexp_replace(syn.alias, '[^[:alnum:]]+', ' ', 'g')) <> ''
					and strpos(
						' ' || btrim(regexp_replace(lower(input.query), '[^[:alnum:]]+', ' ', 'g')) || ' ',
						' ' || btrim(regexp_replace(syn.alias, '[^[:alnum:]]+', ' ', 'g')) || ' '
					) > 0
				)
				or (length(syn.alias) >= 4 and public.word_similarity(syn.alias, lower(input.query)) >= 0.6)
		), candidates as (
			select r.item_id, r.version, i.kind, r.title, r.notes, r.effective_on, r.last_checked_on,
				r.approved_at, source.observed_on, ${nullableFreshness} as freshness, r.gate_on,
				associated.concepts, coalesce(associated.concepts[1], topics.primary_topic, '') as peer_group,
				case when i.kind = 'lesson' then 4
					when exists (select from (${activeOverrides(deal_id)}) o) then 1
					when i.kind in ('lender_term', 'market_observation') or (revision.freshness ->> 'stale')::boolean then 3
					else 2 end as tier,
				coalesce(scope.rank, ${globalScopeRank}) as specificity,
				coalesce(ts_rank_cd(r.search_vector, input.tsq), 0) + associated.matched::int + relevance.similarity as relevance
			from knowledge_item i
			cross join lateral (${retrievableRevision}) r
			cross join lateral (${accessibleRevisionSources}) source
			cross join lateral (select ${sourcedRevisionFields}) revision
			cross join input
			cross join lateral (
				select min(topic collate "C") as primary_topic, bool_or(topic = ${topic}) as matches_topic
				from knowledge_revision_topic t where (t.item_id, t.version) = (r.item_id, r.version)
			) topics
			left join lateral (
				select ${scopeRank} as rank, array_agg(s.concept) over () as concepts
				from knowledge_scope s where (s.item_id, s.version) = (r.item_id, r.version)
					and (s.concept is null or s.concept in (select concept from expanded))
					and exists (select from traits where ${matchingDealScope} and (s.phase is null or s.phase = traits.phase))
				order by rank desc limit 1
			) scope on true
			cross join lateral (
				select coalesce(array_agg(concept order by concept collate "C"), '{}') as concepts,
					coalesce(bool_or(concept in (select concept from expanded)), false) as matched
				from (
					select concept from unnest(scope.concepts) scoped(concept) where concept is not null
					union select l.concept from knowledge_concept_link l where l.knowledge_item_id = i.id
				) concepts
			) associated
			cross join lateral (select coalesce(public.word_similarity(input.query, r.title), 0) as similarity) relevance
			where i.kind <> 'workflow' and (${include_lessons} or i.kind <> 'lesson')
				and (${kinds}::text[] is null or i.kind = any(${kinds}::text[]))
				and (${topic}::text is null or topics.matches_topic)
				and exists (select from traits)
				and (scope.rank is not null or not exists (
					select from knowledge_scope s where (s.item_id, s.version) = (r.item_id, r.version)
				))
				and ((input.query is null and input.concept is null) or r.search_vector @@ input.tsq
					or relevance.similarity >= 0.35 or associated.matched)
		), top_cards as (
			select candidates.*, count(*) over ()::int as total_matches,
				first_value(jsonb_build_object('item_id', item_id, 'version', version, 'title', title,
					'effective_on', effective_on)) over (partition by peer_group, kind ${knowledgeOrder}) as peer,
				row_number() over (${knowledgeOrder}) as position
			from candidates
			order by position limit 8
		)
		select exists (select from traits) as valid,
			(select coalesce(jsonb_agg(active order by concept collate "C"), '[]') from active) as active_concepts,
			coalesce(max(total_matches), 0) as total_matches,
			coalesce(jsonb_agg(to_jsonb(top_cards) || jsonb_build_object('headline',
				case when numnode(input.tsq) > 0 then ts_headline('english', notes, input.tsq,
					'MaxFragments=1, MaxWords=30, MinWords=8') end
			) order by position), '[]') as cards
		from top_cards cross join input
	`.execute(db);
	if (!result?.valid) return { status: "unavailable" };
	const { cards, active_concepts, total_matches } = result;
	return {
		cards: cards.map(
			({
				item_id,
				version,
				kind,
				title,
				notes,
				effective_on,
				last_checked_on,
				observed_on,
				freshness,
				gate_on,
				concepts,
				tier,
				headline,
				peer,
			}) => {
				const recency_winner = tier !== 4 && item_id === peer.item_id;
				return {
					item_id,
					version,
					kind,
					title,
					precedence_tier: precedenceTiers[tier - 1],
					evidence_label:
						tier === 1
							? "partner_override"
							: evidenceDetails({
									kind,
									observed_on,
									effective_on,
									last_checked_on,
									freshness,
								}).evidence_label,
					headings: (notes ?? "")
						.split(/\r?\n/)
						.flatMap((line) => {
							const heading = /^#{2,}\s+(.+?)\s*#*\s*$/.exec(line)?.[1]?.trim();
							return heading ? [heading] : [];
						})
						.slice(0, 8),
					snippet: (headline ?? notes ?? title)
						.replace(/<\/?b>/g, "")
						.replace(/\s+/g, " ")
						.trim()
						.slice(0, 240),
					effective_on,
					last_checked_on,
					observed_on,
					freshness,
					gate_on,
					concepts,
					recency_winner,
					newer_peer: tier === 4 || recency_winner ? null : peer,
				};
			},
		),
		active_concepts,
		total_matches,
		truncated: total_matches > cards.length,
	};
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
		select r.item_id, r.version, r.title, r.notes, source.sources from live_knowledge_revision(${workflow.id}::uuid) r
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
			finished_on: progress.get(step.todo_key)?.finished_on ?? null,
			settlement: progress.get(step.todo_key)?.settlement,
		})),
	};
}

const rankOf = (item: Revision) => item.rank.join("");
const TASK_GUIDANCE_LIMIT = 5;

function cmpText(a: string, b: string) {
	return a < b ? -1 : a > b ? 1 : 0;
}

function compareTaskGuidance(a: Revision, b: Revision) {
	return (
		cmpText(rankOf(b), rankOf(a)) ||
		Number(b.kind === "playbook") - Number(a.kind === "playbook") ||
		cmpText(b.approved_at ?? "", a.approved_at ?? "") ||
		cmpText(b.last_checked_on ?? "", a.last_checked_on ?? "") ||
		cmpText(a.item_id, b.item_id)
	);
}

export async function readDocStandingGuidance(tx: Transaction<DB>) {
	const {
		rows: [storage],
	} = await sql<{ installed: boolean }>`
		select to_regclass('next.knowledge_item') is not null as installed
	`.execute(tx);
	if (!storage?.installed) return [];

	const { rows } = await sql<{
		item_id: string;
		version: number;
		kind: string;
		title: string;
		notes: string;
	}>`
		select r.item_id, r.version, i.kind, r.title, coalesce(r.notes, '') as notes
		from knowledge_item i
		cross join lateral live_knowledge_revision(i.id) r
		where i.kind in ('company_rule', 'procedure', 'playbook', 'rule_of_thumb')
			and r.last_checked_on + 365 > knowledge_business_day()
			and not exists (
				select from knowledge_scope s where (s.item_id, s.version) = (r.item_id, r.version)
			)
			and exists (
				select from knowledge_revision_topic t
				where (t.item_id, t.version, t.topic) = (r.item_id, r.version, 'doc_behavior')
			)
		order by r.approved_at desc nulls last, r.item_id
		limit 25
	`.execute(tx);
	return rows;
}

export async function readTaskGuidance(
	tx: Transaction<DB>,
	topic: string,
	deal_id?: string,
) {
	const filters = { topic, deal_id };
	const { items, scope_needs_review } = await matchingRevisions(
		tx,
		filters,
		null,
		"task",
	);
	const fresh = items.filter((item) => !item.freshness.stale);
	const bestPlaybook = fresh
		.filter(({ kind }) => kind === "playbook")
		.sort(compareTaskGuidance)[0];
	const selected = fresh
		.filter((item) => item.kind !== "playbook" || item === bestPlaybook)
		.sort(compareTaskGuidance)
		.slice(0, TASK_GUIDANCE_LIMIT);
	const status: "review" | "missing" | "current" = scope_needs_review
		? "review"
		: selected.length
			? "current"
			: "missing";
	return {
		topic,
		deal_id,
		status,
		choices: [] as { item_id: string; version: number; title: string }[],
		guidance: selected.map(
			({
				item_id,
				version,
				title,
				notes,
				kind,
				sources,
				last_checked_on,
				measure,
				amount,
				unit,
			}) => ({
				item_id,
				version,
				title,
				notes,
				kind,
				last_checked_on,
				...(measure && { measure, amount, unit }),
				source_ids: sources.map(({ id }) => id),
			}),
		),
	};
}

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
		const financing =
			deal && filters.topic === "financing" && !query.cursor
				? await dealFinancing(db, deal, remember)
				: null;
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
			financing: financing ?? undefined,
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
