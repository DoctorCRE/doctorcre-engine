import { type Expression, sql, type Transaction } from "kysely";
import {
	jsonArrayFrom,
	jsonBuildObject,
	jsonObjectFrom,
} from "kysely/helpers/postgres";
import {
	type CommissionShareKind,
	DEAL_ITEMS_VERSION,
	DEAL_TIMELINE_VERSION,
	type DealCorrespondence,
	type DealNoteOrigin,
	type DealRequirements,
	hasThumbnail,
	type NextDealChangeEvent,
	type NextDealTimeline,
	type PlanSectionOnOpen,
} from "../../shared/deals.ts";
import type {
	DocumentExtraction,
	DocumentText,
	DocumentTextRequest,
} from "../../shared/documents.ts";
import { filingReviewNeeded } from "../activity/filing-evidence.ts";
import { isoMillis } from "../answer.ts";
import { commissionVersion } from "../commission-splits.ts";
import {
	decisionPosition,
	mailGroup,
	readHomeEmailThread,
	senderLabel,
	sendOutcome,
	sourceInMailbox,
} from "../home-email-thread.ts";
import {
	currentEmailSummary,
	emailSuggestionTitle,
	savedEmailAction,
} from "../home-email-title.ts";
import {
	authorizedProposalRoutes,
	readHomeReviewCards,
} from "../home-inbox-review.ts";
import { type StepItem, stepCopy, stepItemFields } from "../home-steps.ts";
import type { DB, JsonObject } from "../next-database.d.ts";
import {
	nameOldRecords,
	readOldRecordNames,
	recordLinks,
} from "../old-record-names.ts";
import { isOpenOrdinaryStep, isOrdinaryStep } from "../ordinary-step.ts";
import { asText } from "../reader.ts";
import { readDealRecordInsight } from "../record-insights/deals.ts";
import { activeOpenDeal, unansweredDealMail } from "./attention.ts";
import { checklistType } from "./checklist.ts";
import { closingRoomApplies, readClosingRoom } from "./closing-room.ts";
import {
	contractReviewApplies,
	readContractReview,
} from "./contract-review.ts";
import { buildDealSummaryBrief, noteDigests } from "./deal-summary.ts";
import {
	type IntakeRecords,
	intakePrepFor,
	intakeRecordsOf,
} from "./intake-prep.ts";
import { invoiceOf } from "./invoice.ts";
import {
	dealContextOf,
	dealRadarMatches,
	linkLeadResearch,
} from "./lead-context.ts";
import {
	checkInNextStep,
	clientWebsiteOf,
	isOpenBoardDeal,
	type NextDate,
	parkingNoteForDisplay,
	selectNextDealsWithFacts,
} from "./next-board.ts";
import {
	commissionsOf,
	criticalDatesOf,
	currentLeaseOf,
	hasWorkflowReferencesOf,
	ownDatesOf,
	phaseSpansOf,
	planForRead,
	planVersionOf,
	seededWithoutMove,
	stepEvidenceOf,
	stepsOf,
	typicalLengthsOf,
	workflowForRead,
	workflowGuidanceOf,
} from "./plan-read.ts";
import { dealEmailSummary } from "./side-panel-comm.ts";
import { spaceNeedSizeOrder } from "./space-needs.ts";
import { workflowSuggestionStep } from "./workflow-suggestion-read.ts";

const HISTORY_CAP = 500;

type TodoHistoryEntry = {
	todo_key: string;
	action: "completed" | "reopened" | "skipped";
	actor: string;
	changed_at: string;
	reason: string | null;
};

type PropertySuite = {
	label: string | null;
	floor: number | null;
	area_sf: number | null;
	area_basis: string | null;
	condition: string | null;
};

type PropertyContact = {
	party_id: string;
	name: string;
	kind: string;
	source: string;
	email: string | null;
	phone: string | null;
};

type PropertyWebsiteFacts = {
	size_sf: number | null;
	rate: string | null;
};

type PropertyTourPlanNotes = {
	tour_id: string;
	planned_on: string;
	planned_start_time: string | null;
	notes: string | null;
};

type ImportedDealEvent = Omit<
	NextDealChangeEvent,
	"activity_id" | "old_value" | "new_value"
> & {
	occurred_at: string;
	imported: true;
	old_value: JsonObject | null;
	new_value: JsonObject | null;
};

const dealPhoneOf = (db: Transaction<DB>, party: Expression<string | null>) =>
	db
		.selectFrom("party_phone")
		.select(sql<string>`concat(number, ' x' || extension)`.as("number"))
		.where("party_id", "=", party)
		.orderBy("is_primary", "desc")
		.orderBy("created_at", "desc")
		.orderBy("id", "desc")
		.limit(1);

const dealEmailOf = (db: Transaction<DB>, party: Expression<string | null>) =>
	db
		.selectFrom("party_email")
		.select("address")
		.where("party_id", "=", party)
		.orderBy("is_primary", "desc")
		.orderBy("created_at", "desc")
		.orderBy("id", "desc")
		.limit(1);

const unansweredEmail = (userId: string) => sql<{
	activity_id: string;
	happened_at: string;
	draft_id: string | null;
} | null>`case when ${activeOpenDeal} then (
	select json_build_object('activity_id', waiting.activity_id,
		'happened_at', waiting.happened_at, 'draft_id', (
			select draft.id from reply_draft draft
			where draft.email_activity_id = waiting.activity_id
				and draft.owner_user_id = ${userId} and draft.status = 'pending'
			order by draft.id limit 1
		))
	from (${unansweredDealMail}) waiting
	where waiting.due <= (now() at time zone 'America/Chicago')::date
		and ${sourceInMailbox(sql.ref("waiting.activity_id"), userId, { requireMailbox: true })}
	order by waiting.due, waiting.happened_at, waiting.activity_id
	limit 1
) end`;

export function nextDealDetailQuery(
	db: Transaction<DB>,
	deal: string,
	userId?: string,
	overview = false,
	portalOrigin?: string | null,
) {
	return selectNextDealsWithFacts(db)
		.crossJoinLateral(workflowForRead(sql.ref("d.id")))
		.select((eb) => [
			sql
				.lit<typeof DEAL_TIMELINE_VERSION>(DEAL_TIMELINE_VERSION)
				.as("schema_version"),
			sql
				.lit<typeof DEAL_ITEMS_VERSION>(DEAL_ITEMS_VERSION)
				.as("item_schema_version"),
			"d.id as deal_id",
			"d.closed_value",
			"d.renews_lease_id",
			jsonObjectFrom(
				eb
					.selectFrom("lease as source")
					.innerJoin("property as p", "p.id", "source.property_id")
					.leftJoin("current_lease as terms", "terms.lease_id", "source.id")
					.select(["p.address", "terms.expiration_on"])
					.whereRef("source.id", "=", "d.renews_lease_id"),
			).as("renews_lease"),
			clientWebsiteOf(eb.ref("d.id"), eb.ref("c.party_id"), portalOrigin).as(
				"client_portal_url",
			),
			dealPhoneOf(db, eb.ref("c.party_id")).as("client_phone"),
			dealEmailOf(db, eb.ref("c.party_id")).as("client_email"),
			eb
				.selectFrom("phase")
				.select("label")
				.whereRef("slug", "=", "state.phase")
				.as("phase_label"),
			jsonObjectFrom(
				eb
					.selectFrom("space_need as n")
					.select((eb) => [
						eb.ref("n.min_sf").$castTo<number | null>().as("min_sf"),
						eb.ref("n.max_sf").$castTo<number | null>().as("max_sf"),
					])
					.whereRef("n.deal_id", "=", "d.id")
					.orderBy(spaceNeedSizeOrder)
					.limit(1),
			).as("target_size"),
			eb
				.selectFrom("commission")
				.select(sql<number | null>`expected::float8`.as("expected"))
				.whereRef("deal_id", "=", "d.id")
				.as("estimated_fee"),
			jsonObjectFrom(
				eb
					.selectFrom("commission as m")
					.whereRef("m.deal_id", "=", "d.id")
					.select((eb) => [
						asText(sql.ref("m.gross")).as("gross"),
						asText(sql.ref("m.expected")).as("expected"),
						asText(sql.ref("m.fee_rate")).as("fee_rate"),
						asText(sql.ref("m.closing_share")).as("closing_share"),
						asText(sql.ref("m.agent_share")).as("agent_share"),
						commissionVersion(eb.ref("d.id")).as("base_version"),
						jsonArrayFrom(
							eb
								.selectFrom("commission_share as s")
								.innerJoin("party as recipient", "recipient.id", "s.party_id")
								.whereRef("s.deal_id", "=", "m.deal_id")
								.select([
									"s.id",
									"s.party_id",
									sql<CommissionShareKind>`s.kind`.as("kind"),
									"recipient.name",
									sql<string>`s.share::text`.as("share"),
								])
								.orderBy("recipient.name")
								.orderBy("s.kind")
								.orderBy("s.created_at")
								.orderBy("s.id"),
						).as("shares"),
					]),
			).as("commission"),
			jsonArrayFrom(
				eb
					.selectFrom("commission_split as s")
					.innerJoin("party as recipient", "recipient.id", "s.party_id")
					.whereRef("s.deal_id", "=", "d.id")
					.select([
						"recipient.id as party_id",
						"recipient.name",
						sql<string>`s.kind`.as("kind"),
						asText(sql.ref("s.share")).as("share"),
						asText(sql.ref("s.amount")).as("amount"),
					])
					.orderBy(
						sql`case s.kind when 'closing_user' then 1 when 'partner' then 2 when 'closing_brokerage' then 3 else 0 end`,
					),
			).as("commission_split"),
			asText(sql`(now() at time zone 'America/Chicago')::date`)
				.$notNull()
				.as("today"),
			jsonArrayFrom(commissionsOf(db, eb.ref("d.id"))).as("commissions"),
			...(overview && userId
				? [unansweredEmail(userId).as("unanswered_email")]
				: []),
			jsonArrayFrom(
				eb
					.selectFrom("deal_property as dp")
					.innerJoin("property as p", "p.id", "dp.property_id")
					.leftJoinLateral(
						(query) =>
							query
								.selectFrom("tour_plan as tour")
								.innerJoin(
									"activity as visit",
									"visit.id",
									"tour.completed_activity_id",
								)
								.innerJoin(
									"activity_about as visited",
									"visited.activity_id",
									"visit.id",
								)
								.select(["visit.happened_at", "tour.id as tour_id"])
								.whereRef("tour.deal_id", "=", "dp.deal_id")
								.whereRef("visited.property_id", "=", "dp.property_id")
								.where("tour.cancelled_at", "is", null)
								.orderBy("visit.happened_at", "desc")
								.limit(1)
								.as("latest_visit"),
						(join) => join.onTrue(),
					)
					.select((eb) => [
						"p.id",
						"p.name",
						"p.address",
						...(overview && userId
							? ([
									"p.building_class",
									"p.building_type",
									"p.year_built",
									"p.stories",
									sql<number | null>`p.latitude::float8`.as("latitude"),
									sql<number | null>`p.longitude::float8`.as("longitude"),
									"latest_visit.tour_id as last_tour_id",
									sql<boolean>`exists (
							select from deal_client_website_published_contents website
							cross join lateral jsonb_array_elements(website.properties) item
							where website.deal_id = dp.deal_id and item->>'property_id' = p.id::text
								and item->>'photo_url' is not null
						)`.as("has_photo"),
									sql<PropertySuite[]>`coalesce((
							select json_agg(json_build_object(
								'label', s.label,
								'floor', s.floor,
								'area_sf', s.area_sf::float8,
								'area_basis', s.area_basis,
								'condition', s.condition
							) order by s.label, s.id)
							from suite s
							where s.property_id = p.id
						), '[]'::json)`.as("suites"),
									sql<PropertyContact[]>`coalesce((
							select json_agg(json_build_object(
								'party_id', bo.party_id,
								'name', contact.name,
								'kind', bo.kind,
								'source', bo.source,
								'email', (
									select pe.address from party_email pe
									where pe.party_id = bo.party_id
									order by pe.is_primary desc, (pe.label = 'work') desc, pe.created_at desc, pe.id desc
									limit 1
								),
								'phone', (
									select concat(pp.number, ' x' || pp.extension) from party_phone pp
									where pp.party_id = bo.party_id
									order by pp.is_primary desc, pp.created_at desc, pp.id desc
									limit 1
								)
							) order by case bo.kind
								when 'listing_agent' then 1
								when 'landlord_rep' then 2
								when 'property_manager' then 3
								when 'owner' then 4
								else 5
							end, contact.name, bo.id)
							from building_ownership bo
							join party contact on contact.id = bo.party_id
							where bo.property_id = p.id
								and (bo.ended_on is null or bo.ended_on >= current_date)
								and bo.kind in ('listing_agent', 'landlord_rep', 'owner', 'property_manager')
						), '[]'::json)`.as("contacts"),
									sql<PropertyWebsiteFacts | null>`(
							select json_build_object(
								'size_sf', item -> 'size_sf',
								'rate', item ->> 'rate'
							)
							from deal_client_website_published_contents website
							cross join lateral jsonb_array_elements(website.properties) item
							where website.deal_id = dp.deal_id
								and item ->> 'property_id' = p.id::text
							order by website.published_at desc nulls last, website.revision desc
							limit 1
						)`.as("website_facts"),
									sql<PropertyTourPlanNotes | null>`(
							select json_build_object(
								'tour_id', tp.id,
								'planned_on', tp.planned_on::text,
								'planned_start_time', coalesce(ts.planned_start_time, tp.planned_start_time),
								'notes', tp.notes
							)
							from tour_stop ts
							join tour_plan tp on tp.id = ts.tour_plan_id
							where tp.deal_id = dp.deal_id
								and ts.property_id = p.id
								and tp.cancelled_at is null
							order by tp.planned_on desc, tp.created_at desc, tp.id desc, ts.position
							limit 1
						)`.as("tour_plan_notes"),
									sql<string[]>`array(
							select note.summary from activity_about link
							join activity note on note.id = link.activity_id
							join activity_about filed on filed.activity_id = note.id
							where link.property_id = p.id and filed.deal_id = dp.deal_id
								and note.kind = 'note' and note.summary is not null
							order by note.happened_at desc, note.id desc limit 50
						)`.as("notes"),
									sql<string[]>`array(
							select feedback.what from home_update feedback
							where feedback.deal_id = dp.deal_id and feedback.property_id = p.id
								and feedback.user_id = ${userId} and feedback.kind = 'tour_feedback'
							order by feedback.created_at desc, feedback.id desc limit 50
						)`.as("tour_feedback"),
									sql`(
							select json_build_object(
								'version', terms.version, 'executed_on', terms.executed_on,
								'commencement_on', terms.commencement_on, 'expiration_on', terms.expiration_on,
								'rent_per_sf_yr', terms.rent_per_sf_yr, 'nnn_per_sf_yr', terms.nnn_per_sf_yr,
								'term_months', terms.term_months, 'ti_per_sf', terms.ti_per_sf,
								'free_rent_months', terms.free_rent_months, 'escalation_pct', terms.escalation_pct,
								'rent_starts_on', terms.rent_starts_on, 'rent_days_after_delivery', terms.rent_days_after_delivery,
								'expense_structure', terms.expense_structure, 'other_terms', terms.other_terms)
							from lease agreement join current_lease terms on terms.lease_id = agreement.id
							where (agreement.deal_id, agreement.property_id) = (dp.deal_id, p.id)
						)`.as("lease_terms"),
								] as const)
							: []),
						eb("latest_visit.happened_at", "is not", null)
							.$castTo<boolean>()
							.as("toured"),
						isoMillis(eb.ref("latest_visit.happened_at"))
							.$castTo<string | null>()
							.as("toured_at"),
					])
					.whereRef("dp.deal_id", "=", "d.id")
					.orderBy("p.address")
					.orderBy("p.id"),
			).as("properties"),
			jsonArrayFrom(
				stepsOf(db, eb.ref("d.id"))
					.innerJoin(
						sql<{
							id: string;
							step_items: StepItem[];
						}>`next_partner.next_step_items`.as("items"),
						"items.id",
						"s.id",
					)
					.select(["s.repeat_cadence", "s.purpose", "items.step_items"]),
			).as("next_actions"),
			phaseSpansOf(eb.ref("d.id")).as("phase_spans"),
			typicalLengthsOf(
				eb.ref("selected_workflow.workflow"),
				eb.ref("d.kind"),
			).as("typical_lengths"),
			stepEvidenceOf(eb.ref("d.id")).as("step_evidence"),
			ownDatesOf(eb.ref("d.id")).as("own_dates"),
			planVersionOf(eb.ref("d.id")).as("plan_version"),
			"selected_workflow.workflow",
			sql<TodoHistoryEntry[]>`deal_todo_history(d.id)`.as("todo_history"),
			jsonArrayFrom(
				selectDealParties(db, eb.ref("d.id"))
					.select((eb) => [
						"dp.role",
						"p.name",
						"u.slug as actor",
						"dp.party_id",
						dealPhoneOf(db, eb.ref("dp.party_id")).as("phone"),
						dealEmailOf(db, eb.ref("dp.party_id")).as("email"),
					])
					.where("dp.role", "<>", "client"),
			).as("participants"),
			jsonArrayFrom(
				activityHistoryOf(db, eb.ref("d.id"))
					.where("a.kind", "<>", "note")
					.select((eb) => [
						"a.summary",
						asText(eb.ref("a.happened_at")).as("occurred_at"),
					]),
			).as("activities"),
			jsonArrayFrom(
				activityHistoryOf(db, eb.ref("d.id"))
					.where("a.kind", "=", "note")
					.select((eb) => [
						"a.summary as text",
						asText(eb.ref("a.happened_at")).as("created_at"),
						sql<DealNoteOrigin>`case
							-- The partner view cannot push JSONB equality into the index.
							when jsonb_build_object('id', a.id) in (
								select c.record from change c
								where c.table_name = 'activity'
									and c.action = 'insert' and c.changed_by_job = 'old_system'
							) then 'ai_import'
							when a.changed_by_user_id is not null then 'partner'
							when a.changed_by_job in ('agent', 'old_system') then 'ai_import'
							else 'system'
						end`.as("origin"),
					]),
			).as("thread"),
			correspondenceOf(eb.ref("d.id"), userId).as("correspondence"),
			jsonArrayFrom(criticalDatesOf(db, eb.ref("d.id"))).as("critical_dates"),
			jsonArrayFrom(documentsOf(db, eb.ref("d.id"))).as("documents"),
			jsonArrayFrom(offersOf(db, eb.ref("d.id"))).as("offers"),
			jsonArrayFrom(emailFollowUpsOf(db, eb.ref("d.id"))).as(
				"email_follow_ups",
			),
			jsonArrayFrom(
				eb
					.selectFrom("workflow_suggestion as suggestion")
					.select((eb) => [
						"suggestion.id as proposal_id",
						"suggestion.todo_key",
						"suggestion.what",
						"suggestion.evidence",
						asText(eb.ref("suggestion.due_on")).as("due_on"),
					])
					.whereRef("suggestion.deal_id", "=", "d.id")
					.where("suggestion.status", "=", "pending")
					.orderBy("suggestion.created_at")
					.orderBy("suggestion.id"),
			).as("workflow_suggestions"),
			jsonObjectFrom(currentLeaseOf(db, eb.ref("d.id"))).as("lease"),
			sql<
				ImportedDealEvent[]
			>`coalesce((select events from deal_imported_history h where h.deal_id = d.id), '[]')`.as(
				"imported_deal_history",
			),
			sql<
				NextDealChangeEvent[]
			>`(select coalesce(json_agg(e order by recorded_at desc, id desc), '[]') from (
				select c.id::text, coalesce((c.source_event ->> 'recorded_at')::timestamptz, c.changed_at) as recorded_at,
					coalesce(u.slug, c.changed_by_job) as actor,
					c.source_event ->> 'verb' as verb, c.source_event ->> 'field' as field,
					${copiedDealEditValue("old_value")} as old_value, ${copiedDealEditValue("new_value")} as new_value,
					case when c.table_name = 'activity' then c.record ->> 'id' end as activity_id
				from (
					select c.* from imported_change c
					where c.table_name = 'deal' and c.record = jsonb_build_object('id', d.id)
					union all
					select c.* from activity_about ab join imported_change c
						on c.table_name = 'activity' and c.record = jsonb_build_object('id', ab.activity_id)
					where ab.deal_id = d.id and c.source_event ->> 'verb' = 'add-deal-note'
						and c.source_event ->> 'subject_id' = d.id::text
				) c left join app_user u on u.id = c.changed_by_user_id
				union all
				select p.deal_id || ':phase:' || (to_jsonb(p.happened_at) #>> '{}'),
					p.changed_at, coalesce(u.slug, p.changed_by_job), 'move-phase',
					'phase', null::jsonb, to_jsonb(p.phase), null::text
				from deal_phase_change p left join app_user u on u.id = p.changed_by_user_id
				where p.deal_id = d.id and not ${seededWithoutMove}
				union all
				select c.id || ':' || edit.key, c.changed_at, coalesce(u.slug, c.changed_by_job), 'update-deal',
					case edit.key
						when 'owner_user_id' then 'owner'
						when 'market_id' then 'market'
						when 'needs_attention' then 'attention'
						when 'closed_value' then 'won_value'
						else edit.key
					end,
					${dealEditValue("c.old_value")}, ${dealEditValue("c.new_value")}, null::text
				from change c left join app_user u on u.id = c.changed_by_user_id
				cross join lateral (
					select key from jsonb_object_keys(c.new_value) as fields(key)
					where key not in ('parking_reason', 'parking_note', 'parked_at', 'parked_by_user_id', 'parked_automatically')
					union all
					select 'operating_state' where c.new_value ?| array['parking_reason', 'parking_note']
				) edit
				where c.table_name = 'deal' and c.record = jsonb_build_object('id', d.id) and c.action = 'update'
				union all
				select c.id::text, c.changed_at, u.slug, 'complete-action', 'status',
					to_jsonb('open'::text), jsonb_build_object('status', 'done', 'next_step_id', s.id,
						'completion_outcome', c.new_value -> 'completion_outcome'), null::text
				from next_step s join change c
					on c.table_name = 'next_step' and c.record = jsonb_build_object('id', s.id)
				join app_user u on u.id = c.changed_by_user_id
				where s.deal_id = d.id and ${isOrdinaryStep("s")} and c.action = 'update'
					and c.old_value @> '{"resolution":null}' and c.new_value @> '{"resolution":"done"}'
				union all
				select c.id::text, c.changed_at, coalesce(u.slug, c.changed_by_job), 'cancel-tour',
					'cancelled_at', c.old_value -> 'cancelled_at', c.new_value -> 'cancelled_at', null::text
				from change c
				left join app_user u on u.id = c.changed_by_user_id
				where c.table_name = 'tour_plan'
					and exists (select from tour_plan tp where tp.deal_id = d.id and tp.cancelled_at is not null)
					and c.record = any(array(
						select jsonb_build_object('id', tp.id)
						from tour_plan tp
						where tp.deal_id = d.id and tp.cancelled_at is not null
					))
					and c.action = 'update' and c.new_value ->> 'cancelled_at' is not null
				order by recorded_at desc, id desc limit ${HISTORY_CAP}
			) e)`.as("events"),
		])
		.where("d.id", "=", deal);
}

export async function readNextDealDocumentText(
	db: Transaction<DB>,
	{
		deal,
		document,
		extraction,
	}: { deal: string; document: string } & Partial<DocumentTextRequest>,
): Promise<DocumentText | DocumentExtraction | null> {
	const extractionId = extraction?.id ?? null;
	const file = await nextDealDetailQuery(db, deal)
		.clearSelect()
		.innerJoin("document as doc", "doc.deal_id", "d.id")
		.where("doc.id", "=", document)
		.leftJoinLateral(
			(eb) => {
				const produced = eb
					.selectFrom("document_extraction as text")
					.select(["text.id", "text.pages"])
					.whereRef("text.document_id", "=", "doc.id")
					.where("text.status", "=", "produced")
					.orderBy("text.extracted_at", "desc")
					.orderBy("text.id", "desc")
					.limit(1);
				return (
					extractionId === null
						? produced
						: produced.where("text.id", "=", extractionId)
				).as("selected");
			},
			(join) => join.onTrue(),
		)
		.select((eb) => [
			"doc.id as document_id",
			eb.ref("doc.sha256").$notNull().as("content_hash"),
			"selected.id as extraction_id",
			"selected.pages",
		])
		.executeTakeFirst();
	if (!file || (extractionId !== null && file.extraction_id === null))
		return null;
	const pages = file.pages ?? [];
	return extraction
		? ({ ...file, pages } satisfies DocumentExtraction)
		: { pages };
}

export async function readNextDealEmailThread(
	db: Transaction<DB>,
	userId: string,
	{ deal, email }: { deal: string; email: string },
) {
	const filed = await db
		.selectFrom(
			dealCorrespondenceActivityIds(sql`${deal}::uuid`, userId).as("eligible"),
		)
		.innerJoin("email as e", "e.activity_id", "eligible.activity_id")
		.select("e.activity_id")
		.where("eligible.activity_id", "=", email)
		.executeTakeFirst();
	if (!filed) return null;
	const { thread } = await readHomeEmailThread(db, userId, email);
	return { thread };
}

type WorkflowSuggestionContext = {
	eligible: boolean;
	today: string;
	proposals: Parameters<typeof workflowSuggestionStep>[0]["proposals"];
};

type ProposalBallHolder = {
	proposal_id: string;
	user_id: string;
	display_name: string;
	routing_revision: string;
};

const proposalBallHolders = (deal: Expression<string>) => sql<
	ProposalBallHolder[]
>`(select coalesce(json_agg(json_build_object('proposal_id', route.proposal_id,
		'user_id', route.ball_user_id, 'display_name', route.ball_display_name,
		'routing_revision', route.routing_revision) order by route.proposal_id), '[]')
	from ${authorizedProposalRoutes} route where route.deal_id = ${deal})`;

const notFound = { error: "not_found" } as const;

// Only the signed-in page builds intake prep.
const intakeRecords = (signedIn: boolean) =>
	(signedIn
		? intakeRecordsOf(sql.ref("detail.id"))
		: sql<IntakeRecords | null>`null`
	).as("intake_records");

export async function readNextDealDetail(
	db: Transaction<DB>,
	deal: string,
	userId?: string,
	portalOrigin?: string | null,
) {
	const read = await readDealTimeline(db, deal, userId, false, portalOrigin);
	return read?.timeline ?? notFound;
}

const sectionsOnOpen = (
	deal: Parameters<typeof closingRoomApplies>[0],
): PlanSectionOnOpen[] => [
	...(contractReviewApplies(deal) ? (["contract_review"] as const) : []),
	...(closingRoomApplies(deal) ? (["closing_room"] as const) : []),
];

/** An App that opts in reads the contract review and closing room on their own routes. */
export async function readNextDealPage(
	db: Transaction<DB>,
	deal: string,
	userId: string,
	portalOrigin?: string | null,
	deferSections = false,
) {
	const read = await readDealTimeline(db, deal, userId, true, portalOrigin);
	if (!read) return notFound;
	const sections_on_open = deferSections ? sectionsOnOpen(read.timeline) : [];
	const review =
		!deferSections && (await readContractReview(db, userId, read.timeline));
	const closing =
		!deferSections && (await readClosingRoom(db, userId, read.timeline));
	const { target_move_in_on } = read.timeline.vitals;
	const intake = intakePrepFor(
		{ ...read.timeline, target_move_in_on },
		read.intake,
	);
	const need = read.intake?.need;
	const requirements =
		need &&
		!need.from_vendor &&
		({
			name: need.name,
			min_sf: need.min_sf,
			max_sf: need.max_sf,
			space_type: need.space_type,
			market_id: need.market_id,
			max_rate_sf_yr: need.max_rate_sf_yr,
			must_haves: need.must_haves,
			target_move_in_on,
		} satisfies DealRequirements);
	const asOf = new Date().toISOString();
	const insight = await readDealRecordInsight(
		db,
		userId,
		deal,
		asOf,
		read.context?.insight_scope,
		read.context?.radar,
	);
	const before_deal = linkLeadResearch(read.context?.history ?? null);
	const radar_matches = dealRadarMatches(
		read.context?.radar ?? null,
		insight?.kind === "local_context"
			? insight.evidence.radar_item_id
			: undefined,
	);
	const page = {
		...read.timeline,
		...(before_deal && { before_deal }),
		...(radar_matches.length && { radar_matches }),
		...(insight && { insight }),
		plan: {
			...read.timeline.plan,
			...(review && { contract_review: review }),
			...(closing && { closing_room: closing }),
			...(sections_on_open.length && { sections_on_open }),
			...(intake && { intake_prep: intake }),
			...(requirements && { requirements }),
		},
		proposal_ball_holders: read.holders,
		proposal_titles: read.titles,
	};
	return page satisfies NextDealTimeline;
}

export async function readNextDealContractReview(
	db: Transaction<DB>,
	deal: string,
	userId: string,
) {
	const read = await readDealTimeline(db, deal, userId, false);
	return (
		read && {
			contract_review:
				(await readContractReview(db, userId, read.timeline)) ?? null,
		}
	);
}

export async function readNextDealClosingRoom(
	db: Transaction<DB>,
	deal: string,
	userId: string,
) {
	const read = await readDealTimeline(db, deal, userId, false);
	return (
		read && {
			closing_room: (await readClosingRoom(db, userId, read.timeline)) ?? null,
		}
	);
}

type Routed = { proposal_id: string | null };

// The Deal page shows only the proposals whose ball the viewer holds.
function viewerProposals<F extends Routed, W extends Routed>(
	proposals: { email_follow_ups: F[]; workflow_suggestions: W[] },
	holders: ProposalBallHolder[],
	viewer: string | undefined,
) {
	const actions = new Map(
		holders
			.filter(({ user_id }) => user_id === viewer)
			.map((route) => [
				route.proposal_id,
				{
					ball_user_id: route.user_id,
					ball_display_name: route.display_name,
					routing_revision: route.routing_revision,
				},
			]),
	);
	const project = <T extends Routed>(rows: T[]) =>
		rows.flatMap((proposal) => {
			if (!proposal.proposal_id) return [proposal];
			const route = actions.get(proposal.proposal_id);
			return route ? [{ ...proposal, ...route }] : [];
		});
	return {
		email_follow_ups: project(proposals.email_follow_ups),
		workflow_suggestions: project(proposals.workflow_suggestions),
	};
}

function proposalTitles(
	holders: readonly ProposalBallHolder[],
	rows: readonly {
		proposal_id: string | null;
		title?: string;
		what: string | null;
	}[],
) {
	const authorized = new Set(holders.map(({ proposal_id }) => proposal_id));
	return Object.fromEntries(
		rows.flatMap(({ proposal_id, what, title }) => {
			const text = what || title;
			return proposal_id && text && authorized.has(proposal_id)
				? [[proposal_id, text] as const]
				: [];
		}),
	);
}

const confirmedDeadline = (date: NextDate | null) =>
	date?.status === "open" ? date : null;

function homeTitleActivityIds(
	followUps: readonly {
		proposal_id: string | null;
		what: string | null;
		email: { activity_id: string };
	}[],
	holders: readonly ProposalBallHolder[],
	viewer: string | undefined,
	withHolders: boolean,
) {
	if (!withHolders)
		return [...new Set(followUps.map(({ email }) => email.activity_id))];
	const viewedIds = new Set(
		holders
			.filter(({ user_id }) => user_id === viewer)
			.map(({ proposal_id }) => proposal_id),
	);
	const authorizedIds = new Set(holders.map(({ proposal_id }) => proposal_id));
	return [
		...new Set(
			followUps
				.filter(
					({ proposal_id, what }) =>
						!proposal_id ||
						viewedIds.has(proposal_id) ||
						(!what && authorizedIds.has(proposal_id)),
				)
				.map(({ email }) => email.activity_id),
		),
	];
}

async function readDealTimeline(
	db: Transaction<DB>,
	deal: string,
	userId: string | undefined,
	withHolders: boolean,
	portalOrigin?: string | null,
) {
	const record = await db
		.with(
			(cte) => cte("detail").materialized(),
			() =>
				nextDealDetailQuery(db, deal, userId, withHolders, portalOrigin).select(
					(eb) => [
						"d.created_at as context_opened_at",
						sql<
							string | null
						>`(select closing.market_id from knowledge_deal_closings(d.id) closing
					order by closing.closed_on desc, closing.close_phase_at desc nulls last,
						closing.confirmed_at desc, closing.id desc limit 1)`.as(
							"closing_market_id",
						),
						jsonObjectFrom(
							eb
								.selectFrom("playbook_snapshot as snapshot")
								.innerJoin(
									"app_user as releaser",
									"releaser.id",
									"snapshot.released_by_user_id",
								)
								.select((eb) => [
									"snapshot.id as snapshot_id",
									eb.ref("snapshot.released_at").$notNull().as("released_at"),
									"releaser.slug as released_by",
								])
								.whereRef("snapshot.deal_id", "=", "d.id")
								.where("snapshot.released_at", "is not", null)
								.orderBy("snapshot.released_at", "desc")
								.orderBy("snapshot.id", "desc")
								.limit(1),
						).as("latest_released"),
					],
				),
		)
		.selectFrom("detail")
		.selectAll("detail")
		.select([
			sql<
				ReturnType<typeof workflowGuidanceOf> extends Expression<infer T>
					? T
					: never
			>`case when detail.workflow ->> 'state' = 'current' then ${workflowGuidanceOf(
				sql.ref("detail.id"),
				sql<string>`detail.workflow ->> 'id'`,
				sql<
					string[]
				>`array(select step ->> 'todo_key' from jsonb_array_elements(detail.workflow -> 'steps') step)`,
				"steps",
			)} else '[]'::jsonb end`.as("workflow_guidance"),
			sql<boolean>`case when detail.workflow ->> 'state' = 'current' then ${hasWorkflowReferencesOf(
				sql.ref("detail.id"),
				sql<string>`detail.workflow ->> 'id'`,
			)} else false end`.as("has_reference_guidance"),
			sql<WorkflowSuggestionContext | null>`case when exists (
				select from json_array_elements(detail.workflow_suggestions) ws
				where ws ->> 'todo_key' is not null
			) then jsonb_build_object(
				'eligible', (${isOpenBoardDeal}) and detail.operating_state = 'active'
					and not exists (select from next_step s
						where s.deal_id = detail.id and ${isOpenOrdinaryStep("s")})
					and not exists (select from proposal p
						where p.deal_id = detail.id and p.status = 'pending' and p.kind = 'next_step'),
				'today', knowledge_business_day()::text,
				'proposals', coalesce((
					select jsonb_agg(jsonb_build_object(
						'id', ws.id, 'todo_key', ws.todo_key, 'what', ws.what, 'status', ws.status
					))
					from workflow_suggestion ws
					where ws.deal_id = detail.id
				), '[]'::jsonb)
			) end`.as("workflow_suggestion_context"),
			(withHolders
				? proposalBallHolders(sql.ref("detail.id"))
				: sql<ProposalBallHolder[]>`'[]'::json`
			).as("proposal_ball_holders"),
			intakeRecords(withHolders),
			dealContextOf(
				sql.ref("detail.id"),
				sql.ref("detail.context_opened_at"),
				withHolders,
				userId,
			).as("lead_context"),
		])
		.executeTakeFirst();
	if (!record) return null;
	const {
		today,
		phase_label,
		target_size,
		estimated_fee,
		commission,
		commission_split,
		commissions,
		critical_dates,
		email_follow_ups,
		typical_lengths,
		own_dates,
		plan_version,
		todo_history,
		workflow,
		step_evidence,
		workflow_guidance,
		has_reference_guidance,
		workflow_suggestion_context,
		workflow_suggestions,
		latest_released,
		proposal_ball_holders,
		intake_records,
		context_opened_at: _,
		lead_context,
		...detail
	} = record;
	const {
		plan,
		attention,
		checklist,
		critical_dates: labeledDates,
	} = planForRead(
		{
			...detail,
			step_evidence,
			critical_dates,
			steps: detail.next_actions,
			lengths: typical_lengths,
			own_dates,
			today,
			workflow,
		},
		detail.cohort === "open" && !detail.parked,
	);
	const suggested = workflow_suggestion_context
		? workflowSuggestionStep({
				...detail,
				workflow,
				step_evidence,
				...workflow_suggestion_context,
			})
		: null;
	const guidanceByTodo = Map.groupBy(
		workflow_guidance,
		({ todo_key }) => todo_key,
	);
	const workflowRevision = guidanceByTodo
		.get(null)
		?.find(({ kind }) => kind === "workflow");
	const workflowChecklist =
		workflowRevision && checklist.workflow
			? {
					...checklist,
					workflow: {
						...checklist.workflow,
						notes: workflowRevision.notes,
						sources: workflowRevision.sources,
					},
					has_reference_guidance,
					phases: checklist.phases.map((phase) => ({
						...phase,
						items: phase.items.map((item) => ({
							...item,
							guidance: guidanceByTodo.get(item.id) ?? [],
						})),
					})),
				}
			: checklist;
	const emailActivityIds = homeTitleActivityIds(
		email_follow_ups,
		proposal_ball_holders,
		userId,
		withHolders,
	);
	const cards =
		userId && emailActivityIds.length
			? await readHomeReviewCards(db, userId, null, true, {
					kind: "email_sources",
					activityIds: emailActivityIds,
				})
			: [];
	const homeTitles = new Map(
		cards.flatMap(({ source_activity, title }) =>
			source_activity?.kind === "email"
				? [[source_activity.id, title] as const]
				: [],
		),
	);
	const names = await readOldRecordNames(db, [
		detail.next_step,
		...detail.thread.map(({ text }) => text),
		...detail.activities.map(({ summary }) => summary),
		...detail.next_actions.flatMap(({ description, title }) => [
			description,
			title,
		]),
	]);
	const named = (text: string | null) => text && nameOldRecords(text, names);
	const timeline = {
		...checkInNextStep(names)(detail),
		vitals: {
			target_size_min_sf: target_size?.min_sf ?? null,
			target_size_max_sf: target_size?.max_sf ?? null,
			target_move_in_on: own_dates.move_in ?? null,
			estimated_fee,
		},
		market:
			detail.market === "Market unspecified in source" ? null : detail.market,
		attention,
		client_copy: {
			latest_released: latest_released && {
				...latest_released,
				released_at: new Date(latest_released.released_at).toISOString(),
			},
		},
		workflow_suggestions: workflow_suggestions
			.filter(
				({ todo_key }) => todo_key === null || todo_key === suggested?.todo,
			)
			.map(({ todo_key: _, ...proposal }) => proposal),
		properties: rankDealProperties(detail.properties, {
			offers: detail.offers,
			correspondence: detail.correspondence,
			thread: detail.thread,
			activities: detail.activities,
		}),
		thread: detail.thread.map((note) => ({ ...note, text: named(note.text) })),
		activities: detail.activities.map((activity) => ({
			...activity,
			summary: named(activity.summary),
		})),
		record_links: recordLinks(names),
		next_actions: detail.next_actions.map((step) => {
			const { title, instruction } = stepCopy(
				{
					what: nameOldRecords(step.description, names),
					item_title: named(step.title),
				},
				names,
			);
			return {
				...step,
				...stepItemFields(step.step_items),
				display_title: title,
				display_instruction: instruction,
			};
		}),
		email_follow_ups: email_follow_ups.map(
			({ email_action_title, email_sender, decision_label, ...followUp }) => ({
				...followUp,
				title:
					homeTitles.get(followUp.email.activity_id) ??
					emailSuggestionTitle({
						kind: followUp.kind,
						email_action_title,
						email_sender,
						context_label: detail.name,
						decision_label,
					}),
			}),
		),
		documents: detail.documents.map((document) => ({
			...document,
			thumbnail_url: hasThumbnail(document.content_type)
				? `/api/engine/documents/${encodeURIComponent(document.id)}`
				: null,
		})),
		critical_dates: labeledDates,
		commission,
		commission_split,
		invoice: invoiceOf({
			type: checklistType(detail),
			lease_executed_on: detail.lease?.executed_on ?? null,
			closed_on: detail.closed_on,
			payments: commissions,
		}),
		plan: {
			own_dates: workflow
				? Object.fromEntries(
						checklist.phases.flatMap((phase) =>
							phase.items.flatMap(({ id }) =>
								own_dates[id] ? [[id, own_dates[id]]] : [],
							),
						),
					)
				: own_dates,
			todo_history,
			base_version: plan_version,
			...plan,
			...(checklist.workflow && { workflow: checklist.workflow }),
		},
		checklist: workflowChecklist,
	};
	// Without a viewer, follow-ups stay unprojected and can carry another
	// partner's private mailbox text, so the summary reads none of them.
	const viewed = withHolders
		? viewerProposals(timeline, proposal_ball_holders, userId)
		: null;
	const deal_summary = buildDealSummaryBrief({
		...detail,
		...timeline,
		next_critical_date: confirmedDeadline(detail.next_critical_date),
		email_follow_ups: viewed?.email_follow_ups ?? [],
		today,
		phase_label,
		holders: proposal_ball_holders,
		signal_times: [
			...detail.correspondence.map(({ happened_at }) => happened_at),
			...detail.activities.map(({ occurred_at }) => occurred_at),
			...detail.thread.map(({ created_at }) => created_at),
			...detail.events.map(({ recorded_at }) => recorded_at),
			...detail.next_actions.map(({ updated_at }) => updated_at),
			...timeline.offers.map(({ offered_at }) => offered_at),
			...timeline.documents.map(({ prepared_at }) => prepared_at),
			detail.parked_at,
			detail.closed_on,
			detail.invoiced_on,
			detail.phase_entered_on,
		],
	});
	return {
		timeline: {
			...timeline,
			...viewed,
			deal_summary,
			stand_summary: deal_summary?.narrative ?? null,
			note_digests: noteDigests(timeline.thread),
		} satisfies NextDealTimeline,
		holders: proposal_ball_holders,
		titles: proposalTitles(proposal_ball_holders, [
			...timeline.email_follow_ups,
			...timeline.workflow_suggestions,
		]),
		intake: intake_records,
		context: lead_context,
	};
}

type Mention = { at: string | null; text: string | null };

type RankedProperty = {
	id: string;
	name: string | null;
	address: string;
	toured_at: string | null;
};

type PropertyEvidence = {
	offers: {
		property_id: string;
		status: string | null;
		offered_at: string | null;
	}[];
	correspondence: DealCorrespondence[];
	thread: { text: string | null; created_at: string | null }[];
	activities: { summary: string | null; occurred_at: string | null }[];
};

const LIVE_OFFERS = new Set(["open", "countered", "accepted"]);
const DEAD_OFFERS = new Set(["rejected", "withdrawn"]);
const RULED_OUT =
	/\b(?:pass(?:ed|ing)? on|ruled out|off the table|no longer (?:available|an option|in play)|leased (?:to (?:another|someone)|elsewhere)|not a fit|eliminated|rejected|declined|dead)\b/i;
const IN_PLAY =
	/\b(?:second (?:visit|tour|look)|tour(?:ed|ing)?|visit(?:ed)?|site walk|proposals?|floor ?plans?|lease (?:review|draft)|LOI|letter of intent|counter(?:ed)?|interested|shortlist(?:ed)?)\b/i;
const PIECES = /[.;!?\n]+/;
const CLAUSE_BREAK = /,|\b(?:but|while|whereas)\b/i;
const STANDING_RANK = { live: 0, quiet: 1, ruled_out: 2 } as const;

type Verdict = { at: number; live: boolean };
type Clause = { at: string | null; text: string };

/**
 * Orders a deal's properties so those still in play lead and those passed on,
 * rejected or leased elsewhere trail, using only what the read already holds.
 * The newest offer, tour, meeting or mention of a property decides its standing.
 */
export function rankDealProperties<P extends RankedProperty>(
	properties: P[],
	evidence: PropertyEvidence,
): P[] {
	const mentions: Mention[] = [
		...evidence.correspondence.map((entry) => ({
			at: entry.happened_at,
			text:
				entry.kind === "email"
					? `${entry.subject}\n${entry.summary ?? ""}`
					: entry.title,
		})),
		...evidence.thread.map(({ text, created_at }) => ({
			at: created_at,
			text,
		})),
		...evidence.activities.map(({ summary, occurred_at }) => ({
			at: occurred_at,
			text: summary,
		})),
	];
	const clauses = propertyClauses(properties, mentions);
	const ranked = properties.map((property, index) => {
		const verdicts = propertyVerdicts(property, evidence, clauses[index] ?? []);
		const latest = verdicts.reduce<Verdict | null>(
			(best, next) =>
				!best || next.at > best.at || (next.at === best.at && !next.live)
					? next
					: best,
			null,
		);
		const standing = !latest ? "quiet" : latest.live ? "live" : "ruled_out";
		return { property, rank: STANDING_RANK[standing], at: latest?.at ?? 0 };
	});
	return ranked
		.sort(
			(a, b) =>
				a.rank - b.rank ||
				b.at - a.at ||
				(a.property.name ?? a.property.address).localeCompare(
					b.property.name ?? b.property.address,
				) ||
				a.property.id.localeCompare(b.property.id),
		)
		.map(({ property }) => property);
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function nameMatcher({ name, address }: RankedProperty) {
	const names = [name, address.split(",")[0]]
		.map((entry) => entry?.trim() ?? "")
		.filter((entry) => entry.length >= 4)
		.map(escaped);
	return names.length
		? new RegExp(`(?<![a-z0-9])(?:${names.join("|")})(?![a-z0-9])`, "gi")
		: null;
}

// Each property gets its own part of a sentence: a comma or "but" between
// two property mentions ends the first one's clause, while the commas after
// a lone address ("100 Example Way, Austin, TX") do not.
function propertyClauses(
	properties: RankedProperty[],
	mentions: Mention[],
): Clause[][] {
	const matchers = properties.map(nameMatcher);
	const clauses = properties.map((): Clause[] => []);
	for (const { at, text } of mentions)
		for (const piece of (text ?? "").split(PIECES)) {
			const hits = matchers
				.flatMap((matcher, owner) =>
					matcher
						? [...piece.matchAll(matcher)].map((hit) => ({
								owner,
								start: hit.index,
								end: hit.index + hit[0].length,
							}))
						: [],
				)
				.sort((a, b) => a.start - b.start);
			let from = 0;
			let owners = new Set<number>();
			hits.forEach((hit, index) => {
				owners.add(hit.owner);
				const next = hits[index + 1];
				const gap = next
					? piece.slice(hit.end, next.start).search(CLAUSE_BREAK)
					: -1;
				if (next && gap < 0) return;
				const to = next ? hit.end + gap : piece.length;
				for (const owner of owners)
					clauses[owner]?.push({ at, text: piece.slice(from, to) });
				from = to;
				owners = new Set();
			});
		}
	return clauses;
}

function propertyVerdicts(
	property: RankedProperty,
	{ offers, correspondence }: PropertyEvidence,
	clauses: Clause[],
): Verdict[] {
	const verdict = (time: string | null, live: boolean) => {
		const at = time ? Date.parse(time) : Number.NaN;
		return Number.isNaN(at) ? [] : [{ at, live }];
	};
	return [
		...verdict(property.toured_at, true),
		...offers.flatMap(({ property_id, status, offered_at }) =>
			property_id !== property.id || !status
				? []
				: LIVE_OFFERS.has(status)
					? verdict(offered_at, true)
					: DEAD_OFFERS.has(status)
						? verdict(offered_at, false)
						: [],
		),
		...correspondence.flatMap((entry) =>
			entry.kind === "meeting" &&
			entry.properties?.some(({ id }) => id === property.id)
				? verdict(entry.happened_at, true)
				: [],
		),
		...clauses.flatMap(({ at, text }) =>
			RULED_OUT.test(text)
				? verdict(at, false)
				: IN_PLAY.test(text)
					? verdict(at, true)
					: [],
		),
	];
}
const dealCorrespondenceActivityIds = (
	deal: Expression<string>,
	userId: string | undefined,
) => sql<{
	activity_id: string;
}>`(
	select ab.activity_id from activity_about ab where ab.deal_id = ${deal}
	union all
	select ab.activity_id
	from deal_party client
	join activity_about ab on ab.party_id = client.party_id
	join activity a on a.id = ab.activity_id
	join deal opened_deal on opened_deal.id = client.deal_id
	where client.deal_id = ${deal} and client.role = 'client'
		and (a.kind <> 'email' or a.happened_at >= opened_deal.created_at or ${
			userId === undefined
				? sql`false`
				: sourceInMailbox(sql.ref("ab.activity_id"), userId, {
						requireMailbox: true,
					})
		})
		and not exists (
			select from deal_party other
			where other.party_id = client.party_id and other.role = 'client' and other.deal_id <> ${deal}
		)
		and not exists (
			select from activity_about other
			where other.activity_id = ab.activity_id and other.deal_id is not null and other.deal_id <> ${deal}
		)
		and not exists (
			select from change removed
			where removed.table_name = 'activity_about' and removed.action = 'delete'
				and removed.changed_by_user_id is not null
				-- The delete record carries the old deal ID and can use change_record_deal.
				and removed.record->>'deal_id' = ${deal}::text
				and removed.old_value->>'activity_id' = ab.activity_id::text
				and removed.old_value @> jsonb_build_object('deal_id', ${deal})
		)
)`;

const correspondenceOf = (
	deal: Expression<string>,
	userId: string | undefined,
) => sql<DealCorrespondence[]>`(
	with entries as materialized (
		select a.id, a.kind, a.happened_at, a.summary,
			e.activity_id, e.sender, e.sender_name, e.subject
		from activity a
		left join email e on e.activity_id = a.id
		where a.id in (select activity_id from ${dealCorrespondenceActivityIds(deal, userId)} eligible)
			and (a.kind = 'meeting' or e.activity_id is not null)
		order by a.happened_at desc, a.id desc
		limit ${HISTORY_CAP}
	)
	select coalesce(jsonb_agg(
		jsonb_build_object('activity_id', e.id, 'kind', e.kind, 'happened_at', e.happened_at)
		|| case when e.kind = 'meeting' then jsonb_build_object('title',
			nullif(btrim(split_part(replace(e.summary, chr(13), ''), E'\\n\\n', 1), E' \\t\\n'), ''))
			|| coalesce((
				select jsonb_build_object('properties', jsonb_agg(
					jsonb_build_object('id', p.id, 'name', p.name, 'address', p.address)
					order by p.address, p.id))
				from activity_about visited join property p on p.id = visited.property_id
				where visited.activity_id = e.id having count(*) > 0
			), '{}')
		else jsonb_build_object('sender', e.sender, 'sender_name', ${senderLabel("e", false)}, 'subject', e.subject,
			'summary', ${dealEmailSummary(sql.ref("e.activity_id"), userId)})
			|| ${
				userId !== undefined
					? sql`case when sent.send_outcome is not null then jsonb_build_object('send_outcome', sent.send_outcome) else '{}'::jsonb end`
					: sql`'{}'::jsonb`
			}
		end
		order by e.happened_at desc, e.id desc
	), '[]')
	from entries e
	${
		userId !== undefined
			? sql`left join (
				select release.email_activity_id, jsonb_agg(${sendOutcome()}) -> 0 as send_outcome
				from reply_draft_release release
				where release.mailbox_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
					and release.outcome = 'confirmed_sent'
					and release.email_activity_id in (select activity_id from entries where activity_id is not null)
				group by release.email_activity_id
				having count(*) = 1
			) sent on sent.email_activity_id = e.activity_id`
			: sql``
	}
)`;

function copiedDealEditValue(side: "old_value" | "new_value") {
	const value = sql`c.source_event -> ${sql.lit(side)}`;
	const parking = sql`${value} -> 'operating_state'`;
	return sql`case when c.source_event ->> 'field' = 'operating_state' and ${parking} is not null
		then jsonb_strip_nulls(jsonb_build_object(
			'state', ${parking} -> 'state',
			'reason', ${parking} -> 'reason',
			'note', ${parkingNoteForDisplay(sql`${parking} ->> 'note'`)}
		))
		else ${value}
	end`;
}

function dealEditValue(column: "c.old_value" | "c.new_value") {
	const value = sql.ref(column);
	return sql`case edit.key
		when 'owner_user_id' then to_jsonb((select slug from app_user where id = (${value} ->> edit.key)::uuid))
		when 'market_id' then to_jsonb((select name from market where id = (${value} ->> edit.key)::uuid))
		when 'operating_state' then jsonb_strip_nulls(jsonb_build_object(
			'state', case when ${value} -> 'parking_reason' = 'null'::jsonb then 'active' else 'parked' end,
			'reason', ${value} -> 'parking_reason',
			'note', ${parkingNoteForDisplay(sql`${value} ->> 'parking_note'`)}
		))
		else ${value} -> edit.key
	end`;
}

const documentsOf = (db: Transaction<DB>, deal: Expression<string>) =>
	db
		.selectFrom("document as doc")
		.leftJoin("app_user as by", "by.id", "doc.changed_by_user_id")
		.select((eb) => [
			"doc.id",
			"doc.name",
			"doc.kind",
			"doc.note",
			"doc.version",
			"doc.supersedes_id",
			eb.ref("doc.bytes").$castTo<number>().as("bytes"),
			"doc.content_type",
			eb.fn.coalesce("by.slug", "doc.changed_by_job").as("actor"),
			asText(eb.ref("doc.created_at")).as("prepared_at"),
		])
		.where("doc.deal_id", "=", deal)
		.orderBy("doc.created_at", "desc")
		.orderBy("doc.id");

const offersOf = (db: Transaction<DB>, deal: Expression<string>) =>
	db
		.selectFrom("offer as o")
		.leftJoin("party as sender", "sender.id", "o.from_party_id")
		.leftJoin("role as sender_role", "sender_role.slug", "o.from_role")
		.select((eb) => [
			"o.id",
			"o.deal_id",
			"o.property_id",
			"o.round",
			"o.answers_round",
			"o.from_party_id",
			"sender.name as from_party_name",
			"o.from_role",
			"sender_role.label as from_role_label",
			"o.offered_at",
			"o.expires_on",
			"o.status",
			eb.ref("o.rent_per_sf_yr").$castTo<number | null>().as("rent_per_sf_yr"),
			eb.ref("o.nnn_per_sf_yr").$castTo<number | null>().as("nnn_per_sf_yr"),
			"o.term_months",
			eb.ref("o.ti_per_sf").$castTo<number | null>().as("ti_per_sf"),
			eb
				.ref("o.free_rent_months")
				.$castTo<number | null>()
				.as("free_rent_months"),
			eb.ref("o.escalation_pct").$castTo<number | null>().as("escalation_pct"),
			"o.commencement_on",
			"o.commencement_days_after_delivery",
			"o.other_terms",
			"o.submarket_condition",
			jsonArrayFrom(
				eb
					.selectFrom("offer_document as link")
					.innerJoin("document as source", "source.id", "link.document_id")
					.select(["source.id as document_id", "source.version"])
					.whereRef("link.offer_id", "=", "o.id")
					.whereRef("source.deal_id", "=", "o.deal_id")
					.orderBy("source.name")
					.orderBy("source.id"),
			).as("documents"),
			jsonArrayFrom(
				eb
					.selectFrom("offer_claim as claim")
					.innerJoin("claim_type as ct", "ct.slug", "claim.claim_type")
					.select((eb) => [
						"claim.claim_type",
						"ct.label as claim_type_label",
						eb
							.ref("claim.floor_rent_per_sf_yr")
							.$castTo<number | null>()
							.as("floor_rent_per_sf_yr"),
						"claim.quote",
						"claim.note",
					])
					.whereRef("claim.offer_id", "=", "o.id")
					.orderBy("claim.claim_type"),
			).as("claims"),
		])
		.where("o.deal_id", "=", deal)
		.orderBy("o.round");

const dealEmailFollowUpKinds = [
	"next_step",
	"file_to_deal",
	"phase_move",
] as const;

const emailFollowUpsOf = (db: Transaction<DB>, deal: Expression<string>) =>
	db
		.selectFrom((eb) =>
			eb
				.selectFrom("proposal as p")
				.innerJoin("email as e", "e.activity_id", "p.activity_id")
				.select(["p.id", decisionPosition("p", mailGroup).as("position")])
				.where("p.deal_id", "=", deal)
				.where("p.status", "=", "pending")
				.where("p.kind", "in", dealEmailFollowUpKinds)
				.where((eb) =>
					eb.or([
						eb("p.kind", "<>", "file_to_deal"),
						filingReviewNeeded(eb.ref("p.activity_id"), eb.ref("p.deal_id")),
					]),
				)
				.as("shown"),
		)
		.innerJoin("proposal as p", "p.id", "shown.id")
		.innerJoin("email as e", "e.activity_id", "p.activity_id")
		.innerJoin("activity as a", "a.id", "e.activity_id")
		.leftJoin("app_user as o", "o.id", "p.owner_party_id")
		.leftJoin("phase", "phase.slug", "p.to_phase")
		.leftJoinLateral(
			(eb) => currentEmailSummary(eb.ref("e.activity_id")).as("summary"),
			(join) => join.onTrue(),
		)
		.select((eb) => [
			"p.id as proposal_id",
			"p.kind",
			"phase.label as decision_label",
			savedEmailAction.as("email_action_title"),
			senderLabel("e").as("email_sender"),
			"p.deal_id",
			"p.evidence",
			"p.what",
			"o.slug as owner",
			asText(eb.ref("p.due_on")).as("due_on"),
			"p.from_phase",
			"p.to_phase",
			jsonBuildObject({
				activity_id: eb.ref("e.activity_id"),
				sender: eb.ref("e.sender"),
				sender_name: senderLabel("e", false),
				subject: eb.ref("e.subject"),
				happened_at: asText(eb.ref("a.happened_at")),
				summary: eb.ref("a.summary"),
			}).as("email"),
		])
		.$narrowType<{ kind: (typeof dealEmailFollowUpKinds)[number] }>()
		// Repeating the deal filter lets the proposal index drive the join.
		.where("p.deal_id", "=", deal)
		.where("shown.position", "=", 1)
		.orderBy("p.created_at", "desc")
		.orderBy("p.id");

export const selectDealParties = (
	db: Transaction<DB>,
	deal: Expression<string>,
) =>
	db
		.selectFrom("deal_party as dp")
		.innerJoin("party as p", "p.id", "dp.party_id")
		.leftJoin("app_user as u", "u.id", "dp.party_id")
		.where("dp.deal_id", "=", deal)
		.orderBy("dp.role")
		.orderBy("p.name");

const activityHistoryOf = (db: Transaction<DB>, deal: Expression<string>) =>
	db
		.selectFrom("activity as a")
		.innerJoin("activity_about as ab", "ab.activity_id", "a.id")
		.leftJoin("app_user as by", "by.id", "a.changed_by_user_id")
		.select((eb) => [
			"a.id",
			"a.kind",
			eb.fn.coalesce("by.slug", "a.changed_by_job").as("actor"),
		])
		.where("ab.deal_id", "=", deal)
		.orderBy("a.happened_at", "desc")
		.orderBy("a.id", "desc")
		.limit(HISTORY_CAP);
