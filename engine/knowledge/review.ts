import { Hono } from "hono";
import { type Expression, sql, type Transaction } from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import type {
	PlaybookGate,
	PlaybookResource,
	PlaybookRole,
} from "../../shared/deal-playbook.ts";
import type {
	KnowledgeList,
	KnowledgeRevision,
	KnowledgeRevisionDetail,
	KnowledgeRevisionKey,
} from "../../shared/knowledge.ts";
import { answerNextRead, checkFields, Refusal, refuse } from "../answer.ts";
import { isCalendarDate } from "../calendar-date.ts";
import { sqlState } from "../failure.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import type { DatabaseEnv } from "../reader.ts";
import { fit, isStoredText, isUuid } from "../request-shape.ts";
import { SaveRefusal } from "../save.ts";

export function knowledgeSources(
	db: Transaction<DB>,
	item: Expression<string>,
	version: Expression<number>,
) {
	return db
		.selectFrom("knowledge_source as source")
		.select([
			"source.id",
			"source.locator",
			"source.document_id",
			"source.activity_id",
			"source.deal_id",
			sql<string | null>`source.observed_on::text`.as("observed_on"),
		])
		.where("source.item_id", "=", item)
		.where("source.version", "=", version)
		.orderBy("source.observed_on", (ob) => ob.desc().nullsLast())
		.orderBy("source.id");
}

// Shared evidence is a source every partner can open, whatever the viewer sees.
export const sourceUnshared = sql<boolean>`exists (
	select from app_user u where u.is_account_partner
		and not knowledge_source_accessible_to(u.id, source.activity_id, source.document_id, source.deal_id)
)`;

async function sharedEvidenceMissing(
	tx: Transaction<DB>,
	{ item_id, version }: KnowledgeRevisionKey,
) {
	const {
		rows: [check],
	} = await sql<{ missing: boolean }>`
		select item.private_to_user_id is null and (
			not exists (select from knowledge_source source
				where (source.item_id, source.version) = (${item_id}::uuid, ${version}))
			or exists (select from knowledge_source source
				where (source.item_id, source.version) = (${item_id}::uuid, ${version}) and ${sourceUnshared})
		) as missing
		from knowledge_item item where item.id = ${item_id}::uuid
	`.execute(tx);
	return check?.missing === true;
}

export type Categorized = Pick<
	KnowledgeRevision,
	"kind" | "measure" | "vendor_party_id" | "loan_program"
> & {
	topics: readonly { topic: string }[];
	scopes: readonly {
		practice_type?: string | null;
		deal_kind?: string | null;
		market_id?: string | null;
	}[];
};
type KnowledgeCategory = {
	category_group: string;
	subcategory: string | null;
};

const label = (slug: string) =>
	slug.charAt(0).toUpperCase() + slug.slice(1).replaceAll("_", " ");
const labelOf = (slug: string | null | undefined) =>
	slug ? label(slug) : null;

const vendorTopics = new Set(["vendor_relationships", "financing"]);
const verticalTopics = new Set(["vertical_guide"]);
const dealTopics = new Set([
	"deal_workflow",
	"deal_follow_up",
	"site_selection",
	"negotiation",
	"lease_terms",
	"purchase_and_ground_up",
	"legal_and_due_diligence",
]);
const marketMeasures = new Set([
	"asking_rent",
	"vacant_area",
	"practice_count",
	"population",
	"households",
	"median_household_income",
	"age_band_population",
]);
const dealItemLabels: Record<string, string> = {
	workflow: "Workflows",
	playbook: "Playbooks",
};

export function knowledgeCategoryOf(row: Categorized): KnowledgeCategory {
	const topics = row.topics.map(({ topic }) => topic);
	const topicIn = (set: Set<string>) => labelOf(topics.find((t) => set.has(t)));
	const scoped = (field: "practice_type" | "deal_kind" | "market_id") =>
		row.scopes.find((scope) => scope[field])?.[field] ?? null;
	const vendorTopic = topicIn(vendorTopics);
	if (row.kind === "lender_term" || row.vendor_party_id || vendorTopic)
		return {
			category_group: "Vendor",
			subcategory:
				row.loan_program ??
				(row.kind === "lender_term" ? "Lender terms" : vendorTopic),
		};
	const vertical = labelOf(scoped("practice_type")) ?? topicIn(verticalTopics);
	if (vertical)
		return { category_group: "Healthcare verticals", subcategory: vertical };
	const marketing = topics.some((t) => t.startsWith("marketing_"));
	const deal =
		labelOf(scoped("deal_kind")) ??
		(marketing ? undefined : dealItemLabels[row.kind]) ??
		topicIn(dealTopics);
	if (deal) return { category_group: "Deal analysis", subcategory: deal };
	if (
		row.kind === "market_observation" ||
		scoped("market_id") ||
		(row.measure && marketMeasures.has(row.measure))
	)
		return {
			category_group: "Markets",
			subcategory: labelOf(row.measure) ?? labelOf(topics[0]),
		};
	return {
		category_group: labelOf(topics[0]) ?? label(row.kind),
		subcategory: null,
	};
}

const withCategory = <T extends Categorized>(row: T) => ({
	...row,
	...knowledgeCategoryOf(row),
});

const reviewInterval = sql`r.last_checked_on + case
	when i.kind = 'lender_term' or r.measure in ('asking_rent', 'vacant_area') then 90
	else 365 end`;
const due = sql`least(${reviewInterval}, r.expires_on)`;

const filters = [
	"topic",
	"kind",
	"status",
	"workflow_id",
	"source_id",
	"deal_kind",
	"practice_type",
	"practice_stage",
] as const;
type Filter = (typeof filters)[number];

function reviewFilters(params: URLSearchParams) {
	const invalid = checkFields(params, filters);
	if (invalid) return invalid;
	for (const field of filters) {
		const values = params.getAll(field);
		const valid = field.endsWith("_id") ? isUuid : isStoredText;
		if (values.length > 1 || (values.length === 1 && !valid(values[0])))
			return new Refusal(400, "invalid_field_value", { fields: [field] });
	}
	return params;
}

function reviewRows(
	db: Transaction<DB>,
	filter?: URLSearchParams,
	exact = false,
) {
	const value = (field: Filter) => filter?.get(field) ?? null;
	return db
		.selectFrom("knowledge_revision as r")
		.innerJoin("knowledge_item as i", "i.id", "r.item_id")
		.leftJoin("workflow as w", "w.id", "r.item_id")
		.leftJoin("app_user as editor", "editor.id", "r.changed_by_user_id")
		.leftJoin("app_user as approver", "approver.id", "r.approved_by_user_id")
		.select([
			"r.item_id",
			"r.version",
			"i.kind",
			sql<boolean>`i.private_to_user_id is not null`.as("private"),
			"r.title",
			"r.notes",
			"r.status",
			"r.measure",
			"r.unit",
			"r.amount",
			"r.upper_amount",
			"r.denominator",
			"r.denominator_unit",
			"r.age_band",
			"r.vendor_party_id",
			"r.loan_program",
			"r.gate_on",
			...(exact
				? [
						sql<Omit<PlaybookGate, "kind">[]>`r.playbook_gates`.as(
							"playbook_gates",
						),
					]
				: []),
			"approver.slug as approved_by",
			"r.approved_at",
			"editor.slug as changed_by",
			"r.changed_by_job",
			"r.changed_at",
			sql<string | null>`r.effective_on::text`.as("effective_on"),
			sql<string | null>`r.last_checked_on::text`.as("last_checked_on"),
			sql<string | null>`r.expires_on::text`.as("expires_on"),
			sql<boolean>`r.status = 'approved' and r.version is not distinct from (
				select latest.version from knowledge_revision latest
				where latest.item_id = r.item_id and latest.status in ('approved', 'retired')
					and latest.effective_on <= knowledge_business_day()
				order by latest.version desc limit 1
			)`.as("current"),
			sql<
				string | null
			>`case when r.status = 'approved' then (${due})::text end`.as("due_on"),
			sql<
				string[]
			>`case when r.status <> 'approved' then '{}'::text[] else array_remove(array[
				case when r.expires_on <= knowledge_business_day() then 'expired' end,
				case when ${reviewInterval} <= knowledge_business_day() then 'check_due' end,
				case when exists (select from knowledge_scope s where (s.item_id, s.version) = (r.item_id, r.version)
					and s.market_city is not null and not market_town_current(s.market_id, s.market_city))
					then 'town_retired' end,
				case when exists (
					select from knowledge_scope s join deal d on d.id = s.deal_id
					left join lateral (
						select p.phase, p.happened_at from deal_phase_change p
						where p.deal_id = d.id order by p.happened_at desc limit 1
					) latest_phase on true
					left join imported_deal_board imported_phase on imported_phase.deal_id = d.id
						and imported_phase.phase is not null
						and imported_phase.phase_at is not distinct from latest_phase.happened_at
					where (s.item_id, s.version) = (r.item_id, r.version)
					and (s.deal_kind is not null and d.kind is distinct from s.deal_kind
						or s.phase is not null and coalesce(imported_phase.phase, latest_phase.phase) is distinct from s.phase
						or not knowledge_deal_geography_matches(d.id, s.market_id, s.market_city)
						or num_nonnulls(s.workflow_id, s.todo_key) > 0 and not exists (
							select from workflow_steps_for_deal(d.id) step
							where (s.workflow_id is null or s.workflow_id = step.workflow_id)
								and (s.todo_key is null or s.todo_key = step.todo_key)
						)
						or num_nonnulls(s.client_party_id, s.practice_type, s.practice_stage) > 0 and not exists (
							select from deal_party dp
							join party_role pr on (pr.party_id, pr.role) = (dp.party_id, 'client')
							left join client_vertical cv on cv.party_id = dp.party_id
							left join practice_type pt on pt.label = cv.vertical
							where dp.deal_id = d.id and dp.role = 'client'
								and (s.client_party_id is null or s.client_party_id = dp.party_id)
								and (s.practice_type is null or s.practice_type = pt.slug)
								and (s.practice_stage is null or s.practice_stage = pr.practice_stage)
						))
				) then 'deal_scope_changed' end
			], null) end`.as("stale_reasons"),
		])
		.select((eb) => [
			jsonArrayFrom(
				eb
					.selectFrom("playbook_step as step")
					.select([
						"step.todo_key",
						"step.phase",
						"step.position",
						"step.label",
						"step.common",
						"step.notes",
						...(exact
							? [
									sql<PlaybookRole>`step.owner_role`.as("owner_role"),
									sql<
										"main" | "alongside" | "after_close" | "conditional"
									>`step.track`.as("track"),
									sql<string[]>`step.subtasks`.as("subtasks"),
									sql<string[]>`step.coaching`.as("coaching"),
									sql<PlaybookResource[]>`step.resources`.as("resources"),
								]
							: []),
					])
					.whereRef("step.workflow_id", "=", "r.item_id")
					.whereRef("step.version", "=", "r.version")
					.orderBy(sql`array_position(array['pending', 'research', 'site_selection', 'negotiation',
						'legal', 'due_diligence', 'closing', 'closed'], step.phase)`)
					.orderBy("step.position"),
			).as("steps"),
			jsonArrayFrom(
				knowledgeSources(db, eb.ref("r.item_id"), eb.ref("r.version")),
			).as("sources"),
			jsonArrayFrom(
				eb
					.selectFrom("knowledge_revision_topic as t")
					.select("t.topic")
					.whereRef("t.item_id", "=", "r.item_id")
					.whereRef("t.version", "=", "r.version")
					.orderBy("t.topic"),
			).as("topics"),
			sql<string[]>`array(
				select s.supersedes_item_id::text from knowledge_supersession s
				where (s.item_id, s.version) = (r.item_id, r.version)
				order by s.supersedes_item_id
			)`.as("supersedes"),
			jsonArrayFrom(
				eb
					.selectFrom("knowledge_scope as s")
					.select([
						"s.id",
						"s.deal_kind",
						"s.practice_type",
						"s.practice_stage",
						"s.market_id",
						"s.market_city",
						"s.client_party_id",
						"s.deal_id",
						"s.workflow_id",
						"s.todo_key",
						"s.phase",
						"s.concept",
					])
					.whereRef("s.item_id", "=", "r.item_id")
					.whereRef("s.version", "=", "r.version")
					.orderBy("s.id"),
			).as("scopes"),
		])
		.where(sql<boolean>`
			(${value("kind")}::text is null or i.kind = ${value("kind")})
			and (${value("status")}::text is null or r.status = ${value("status")})
			and (${value("topic")}::text is null or exists (
				select from knowledge_revision_topic t
				where (t.item_id, t.version, t.topic) = (r.item_id, r.version, ${value("topic")})
			))
			and ((${value("source_id")}::uuid is null and r.status not in ('approved', 'retired', 'reference')) or exists (
				select from knowledge_source source where (source.item_id, source.version) = (r.item_id, r.version)
					and (${value("source_id")}::uuid is null or source.id = ${value("source_id")}::uuid)
			))
			and ((${value("workflow_id")}::uuid is null or w.id = ${value("workflow_id")}::uuid)
				and (${value("deal_kind")}::text is null or w.deal_kind = ${value("deal_kind")})
				and ${value("practice_type")}::text is null and ${value("practice_stage")}::text is null
				or exists (
					select from knowledge_scope s where (s.item_id, s.version) = (r.item_id, r.version)
						and (${value("workflow_id")}::uuid is null or coalesce(s.workflow_id, w.id) = ${value("workflow_id")}::uuid)
						and (${value("deal_kind")}::text is null or coalesce(s.deal_kind, w.deal_kind) = ${value("deal_kind")})
						and (${value("practice_type")}::text is null or s.practice_type = ${value("practice_type")})
						and (${value("practice_stage")}::text is null or s.practice_stage = ${value("practice_stage")})
				)
			)
		`);
}

export function staleRevisions(db: Transaction<DB>) {
	return db
		.selectFrom(reviewRows(db).as("review"))
		.where("review.current", "=", true)
		.where(sql<boolean>`cardinality(review.stale_reasons) > 0`);
}

type StaleTarget =
	| { item_id: string; version: number }
	| {
			property_id: string;
			market_id: string;
			city: string;
			source_locator: string;
	  };

const townDue = sql`t.last_checked_on + 365`;
const townReasons = sql<string[]>`array_remove(array[
	case when ${townDue} <= knowledge_business_day() then 'check_due' end,
	case when not property_town_current(t) then 'geography_changed' end
], null)`;

function staleTowns(db: Transaction<DB>) {
	return db.selectFrom("property_market_city as t").where(sql<boolean>`
		${townDue} <= knowledge_business_day() or not property_town_current(t)
	`);
}

export function staleKnowledgeSources(db: Transaction<DB>) {
	const revisions = staleRevisions(db)
		.innerJoin("knowledge_revision as r", (join) =>
			join
				.onRef("r.item_id", "=", "review.item_id")
				.onRef("r.version", "=", "review.version"),
		)
		.select([
			"r.home_review_id as id",
			sql
				.lit<"knowledge_revision" | "town_confirmation">("knowledge_revision")
				.as("kind"),
			sql<string>`r.version::text`.as("source_version"),
			sql<string>`r.changed_at::text`.as("activity_at"),
			"review.title",
			"review.last_checked_on",
			"review.due_on",
			"review.stale_reasons",
			sql<StaleTarget>`jsonb_build_object(
				'item_id', r.item_id, 'version', r.version)`.as("target"),
		]);
	const towns = staleTowns(db)
		.innerJoin("property as p", "p.id", "t.property_id")
		.select([
			"t.home_review_id as id",
			sql
				.lit<"knowledge_revision" | "town_confirmation">("town_confirmation")
				.as("kind"),
			sql<string>`(extract(epoch from t.changed_at) * 1000000)::bigint::text`.as(
				"source_version",
			),
			sql<string>`t.changed_at::text`.as("activity_at"),
			sql<string>`coalesce(p.name, p.address)`.as("title"),
			sql<string>`t.last_checked_on::text`.as("last_checked_on"),
			sql<string>`(${townDue})::text`.as("due_on"),
			townReasons.as("stale_reasons"),
			sql<StaleTarget>`jsonb_build_object(
				'property_id', t.property_id, 'market_id', t.market_id, 'city', t.city,
				'source_locator', t.source_locator)`.as("target"),
		]);
	return db.selectFrom(revisions.as("r")).selectAll().unionAll(towns);
}

const transitions = {
	submit: { from: "draft", to: "proposed" },
	reference: { from: "draft", to: "reference" },
	approve: { from: "proposed", to: "approved" },
	decline: { from: "proposed", to: "declined" },
	retire: { from: "proposed", to: "retired" },
} as const;
const isDecision = (value: unknown): value is keyof typeof transitions =>
	typeof value === "string" && Object.hasOwn(transitions, value);

function revisionKey(item_id: string, rawVersion: string) {
	const version = Number(rawVersion);
	return isUuid(item_id) &&
		/^[1-9]\d*$/.test(rawVersion) &&
		version <= 2147483647
		? { item_id, version }
		: new Refusal(404, "not_found");
}

const isBusinessDate = (value: unknown): value is string =>
	isCalendarDate(value) && !value.startsWith("0000-");
const dates = { effective_on: isBusinessDate, last_checked_on: isBusinessDate };
const decisionShape = { idempotency_key: isUuid, decision: isDecision };
const revisionPath = "/knowledge/:item/:version";

export const knowledgeReview = new Hono<DatabaseEnv & NextSaveEnv>()
	.get("/knowledge", async (c) => {
		const filter = reviewFilters(new URL(c.req.url).searchParams);
		if (filter instanceof Refusal) return refuse(c, filter);
		return answerNextRead(
			c,
			"read-knowledge",
			async (db) =>
				({
					revisions: (
						await reviewRows(db, filter)
							.orderBy("r.title")
							.orderBy("r.item_id")
							.orderBy("r.version", "desc")
							.execute()
					).map(withCategory),
				}) satisfies KnowledgeList,
		);
	})
	.get("/knowledge/stale", async (c) => {
		const invalid = checkFields(new URL(c.req.url).searchParams, []);
		if (invalid) return refuse(c, invalid);
		return answerNextRead(
			c,
			"read-knowledge",
			async (db) =>
				({
					revisions: (
						await staleRevisions(db)
							.selectAll("review")
							.orderBy("due_on")
							.orderBy("item_id")
							.execute()
					).map(withCategory),
					town_confirmations: await staleTowns(db)
						.select([
							"t.property_id",
							"t.market_id",
							"t.city",
							"t.source_locator",
							sql<string>`t.observed_on::text`.as("observed_on"),
							sql<string>`t.last_checked_on::text`.as("last_checked_on"),
							sql<string>`(${townDue})::text`.as("due_on"),
							townReasons.as("stale_reasons"),
						])
						.orderBy("t.last_checked_on")
						.orderBy("t.property_id")
						.orderBy("t.market_id")
						.execute(),
				}) satisfies KnowledgeList,
		);
	})
	.get(revisionPath, async (c) => {
		const key = revisionKey(c.req.param("item"), c.req.param("version"));
		if (key instanceof Refusal) return refuse(c, key);
		const invalid = checkFields(new URL(c.req.url).searchParams, []);
		if (invalid) return refuse(c, invalid);
		return answerNextRead(c, "read-knowledge", async (db) => {
			const revision = await reviewRows(db, undefined, true)
				.select(
					sql<number>`(select max(latest.version) from knowledge_revision latest
					where latest.item_id = r.item_id)`.as("latest_version"),
				)
				.where("r.item_id", "=", key.item_id)
				.where("r.version", "=", key.version)
				.executeTakeFirst();
			return revision
				? ({
						revision: withCategory(revision),
					} satisfies KnowledgeRevisionDetail)
				: new Refusal(404, "not_found");
		});
	})
	.post(`${revisionPath}/decision`, async (c) => {
		if (!c.get("stamp")?.user)
			return refuse(c, new Refusal(403, "AUTHORIZATION_REFUSED"));
		const key = revisionKey(c.req.param("item"), c.req.param("version"));
		if (key instanceof Refusal) return refuse(c, key);
		return answerNextSave(
			c,
			"decide-knowledge-revision",
			(body) => {
				if (body.decision === "approve" || body.decision === "retire") {
					const parsed = fit(body, { ...decisionShape, ...dates }, [
						"idempotency_key",
						"decision",
						"effective_on",
						"last_checked_on",
					]);
					return parsed instanceof Refusal ? parsed : { ...key, ...parsed };
				}
				const parsed = fit(body, decisionShape, [
					"idempotency_key",
					"decision",
				]);
				return parsed instanceof Refusal
					? parsed
					: {
							...key,
							...parsed,
							effective_on: null,
							last_checked_on: null,
						};
			},
			async (tx, request) => {
				const saved = await tx
					.selectFrom("knowledge_revision")
					.select("status")
					.where("item_id", "=", request.item_id)
					.where("version", "=", request.version)
					.executeTakeFirst();
				if (!saved) throw new SaveRefusal(new Refusal(404, "not_found"));
				const { from, to } = transitions[request.decision];
				const conflict = () =>
					new SaveRefusal(new Refusal(409, "version_conflict"));
				if (saved.status !== from) throw conflict();
				if (
					request.decision === "approve" &&
					(await sharedEvidenceMissing(tx, request))
				)
					throw new SaveRefusal(
						new Refusal(422, "knowledge_source_unavailable"),
					);
				await sql`select decide_knowledge_revision(
				${request.item_id}::uuid, ${request.version}, ${from}, ${to},
				${request.effective_on}::date, ${request.last_checked_on}::date
			)`
					.execute(tx)
					.catch((error: unknown) => {
						if (sqlState(error) === "P0002") throw conflict();
						throw error;
					});
				return { ...key, status: to };
			},
			200,
			undefined,
			{ knowledgeItemId: key.item_id },
		);
	});
