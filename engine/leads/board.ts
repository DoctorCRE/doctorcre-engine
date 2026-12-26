import { type RawBuilder, sql, type Transaction } from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import {
	CONTACT_FRESHNESS_DAYS,
	EVIDENCE_LIMIT,
	LEAD_CALL_LIST_VERSION,
	LEAD_STAGE_ORDER,
	LEAD_TIMING_CONTRACT,
	LEAD_WORKSPACE_VERSION,
	type LeadCallList,
	type LeadContactInputs,
	type LeadFinding,
	type LeadGroup,
	type LeadHandlingAdvice,
	type LeadWorkspace,
	type LeadWorkspaceRow,
	leadCallRadarSource,
	type NextLeadWorkspace,
	type NextLeadWorkspaceRow,
} from "../../shared/leads.ts";
import {
	type InsightSubjectKey,
	insightSubjectKey,
} from "../../shared/record-insight.ts";
import { contactHolds, refusedPhone } from "../contact-holds.ts";
import type { DB as NextDB } from "../next-database.d.ts";
import {
	type LocalContextMeta,
	readRecordInsights,
} from "../record-insights/read.ts";
import { leadGroupFilter } from "./counts.ts";
import {
	copiedLeadIdentities,
	openPartySteps,
	recordedContactDates,
} from "./follow-up-reads.ts";
import { isServable } from "./opportunity-timing.ts";
import { reachability } from "./reachability.ts";
import {
	buildOwnerLeadSuggestions,
	centralDay,
	type LeadSuggestionInsights,
	type SuggestionLead,
} from "./suggestions.ts";
import { leadVersions } from "./versions.ts";

const CONTACTABLE_STATES = new Set(["active", "nurture"]);
const DEAL_OBJECTIVE = "Coordinate with linked client and deal first.";
const OPEN_OBJECTIVES = new Map([
	["new", "Verify identity and identify real estate decisions."],
	["qualified", "Confirm decision timing, decision makers and introduction."],
	["outreach_active", "Follow agreed step. Give reason to respond."],
	["engaged", "Confirm requirements and agree the next decision."],
	["nurture_drip", "Follow up when requested with relevant information."],
	["opportunity", DEAL_OBJECTIVE],
	["active_deal", DEAL_OBJECTIVE],
]);
const CLOSED_OBJECTIVES = new Map([
	["closed_won", "Closed won. Coordinate follow-up with owner."],
	["closed_lost", "Closed lost. Check close record before outreach."],
]);
const DISCOVERY = [
	"What has the practice already tried?",
	"What constraints and timing are firm?",
	"Who approves the decision?",
	"What would make the practice stop?",
	"What would success look like in 90 days?",
];

function advise<Lead extends LeadWorkspaceRow>(lead: Lead) {
	const contact_eligible = CONTACTABLE_STATES.has(lead.contact_state);
	const open = OPEN_OBJECTIVES.get(lead.stage);
	const closed = CLOSED_OBJECTIVES.get(lead.stage);
	const hold: LeadHandlingAdvice["strategy"]["hold"] = !contact_eligible
		? { reason: "contact_ineligible" }
		: !open && !closed
			? { reason: "unsupported_stage" }
			: null;
	return {
		...lead,
		contact_eligible,
		handling_advice: hold
			? "Hold outreach pending owner's restriction or stage review."
			: (closed ?? "Research record before drafting outreach."),
		strategy: {
			basis: "stage_based_guidance",
			hold,
			objective: hold ? "Resolve the hold before outreach." : (closed ?? open),
			discovery: DISCOVERY,
			decision_window: lead.est_lease_event,
			confidence: lead.event_confidence || "unrecorded",
			next_step: hold
				? "Ask owner to review the hold."
				: lead.next_action_date
					? `Follow up on ${lead.next_action_date}.`
					: "Agree next step and date. Confirm consent.",
			channel: "Draft for partner using verified contact route.",
			risk: "Verify personal circumstances, intent and lease expiry.",
			sent: false,
		},
	} satisfies LeadHandlingAdvice;
}

type Row<Lead extends LeadWorkspaceRow = LeadWorkspaceRow> = {
	lead: Lead;
	findings: LeadFinding[];
	contact: LeadContactInputs;
};

// The old projection threw on bad timing at once but on a limit only after an
// await, so bad timing on any lead beat a limit on an earlier one.
function refusal(rows: Row[]) {
	if (!rows.every(({ lead }) => isServable(lead.opportunity_timing)))
		return "invalid_lead_opportunity_timing";
	for (const { findings, contact } of rows) {
		if (findings.length > EVIDENCE_LIMIT)
			return "research_evidence_limit_exceeded";
		if (contact.activities.length > EVIDENCE_LIMIT)
			return "contact_evidence_limit_exceeded";
	}
	return null;
}

type InquirySummary = {
	id: string;
	received_at: string;
	offer_label: string;
	paid: boolean;
	seen: boolean;
};

export type NextLeadBoardRow = Row<
	NextLeadWorkspaceRow &
		Pick<SuggestionLead, "last_outbound_kind" | "last_outbound_at"> & {
			inquiry: InquirySummary | null;
			new_inquiry: boolean;
		}
> & {
	contact_restricted?: boolean;
};

// Several matching markets place a lead nowhere.
const singleMarket = sql`case when count(*) = 1
	then jsonb_build_object('id', min(id::text), 'name', min(name)) end`;

export const currentLeadPractice = sql`(
	select distinct on (pc.person_id) pc.person_id, company.name
	from party_company pc join party company on company.id = pc.company_id
	where pc.ended_on is null
	order by pc.person_id, pc.started_on desc nulls last, company.id
)`;

export const leadSpecialty = sql`(
	select distinct on (ps.person_id) ps.person_id, sp.label
	from party_specialty ps join specialty sp on sp.slug = ps.specialty
	order by ps.person_id, sp.slug
)`;

// A city match outranks a county match, even when the city match is a tie.
const leadMarket = sql`case when by_city.city_key is null then by_county.market else by_city.market end as market`;

function leadSuggestionJoins(partyId?: RawBuilder<unknown>) {
	return sql`
		from party_role r join party p on p.id = r.party_id
		join stage s on s.role = r.role and s.slug = r.stage
		left join app_user u on u.id = r.owner_user_id
		left join (select distinct party_id from holds where party_id is not null) dnc on dnc.party_id = p.id
		left join (${recordedContactDates(partyId)}) recorded on recorded.party_id = p.id
		left join (
			select party_id, min(due_on) as next_action_date
			from (${openPartySteps(partyId)}) open_steps group by party_id
		) steps on steps.party_id = p.id
		left join (${copiedLeadIdentities}) legacy on legacy.party_id = p.id
		left join ${currentLeadPractice} practice on practice.person_id = p.id
		left join (
			select city_key, ${singleMarket} as market from (
				select lower(btrim(name)) as city_key, id, name from market
				union
				select lower(c.city), m.id, m.name from market_city c join market m on m.id = c.market_id
			) places group by city_key
		) by_city on by_city.city_key = lower(btrim(p.city))
		left join (
			select county_fips, ${singleMarket} as market from (
				select c.county_fips, m.id, m.name from market_county c join market m on m.id = c.market_id
			) places group by county_fips
		) by_county on by_county.county_fips = p.county_fips
		left join ${leadSpecialty} specialty on specialty.person_id = p.id
		left join lead_email_attention attention on attention.party_id = p.id
			and attention.acknowledged_at is null
		-- An email lead someone already reached must not get a second first introduction.
		left join (
			select distinct on (link.party_id) link.party_id, a.kind, a.happened_at
			from lead_email_attention pending
			join activity_about link on link.party_id = pending.party_id
			join activity a on a.id = link.activity_id
			where pending.acknowledged_at is null
				${partyId ? sql`and pending.party_id = ${partyId}` : sql``}
				and (a.kind in ('call', 'meeting') or a.kind = 'email' and (a.changed_by_job = 'lead_outreach'
					or a.from_party_id in (select id from app_user)))
				and a.happened_at <= now()
			order by link.party_id, a.happened_at desc, a.id desc
		) outbound on outbound.party_id = p.id
		left join (
			select distinct on (i.party_id) i.party_id,
				jsonb_build_object('id', i.id, 'received_at', i.received_at, 'offer_label', o.label,
					'paid', l.ad_id is not null, 'seen', seen.seen_at is not null) as inquiry
			from marketing_inquiry i join inquiry_offer o on o.slug = i.offer
			join tracked_link l on l.code = i.link_code
			left join marketing_inquiry_seen seen on seen.inquiry_id = i.id
			order by i.party_id, i.received_at desc, i.id desc
		) latest on latest.party_id = p.id
		left join (
			select distinct i.party_id from marketing_inquiry i
			where not exists (select from marketing_inquiry_seen seen where seen.inquiry_id = i.id)
		) unseen on unseen.party_id = p.id`;
}

function leadContactRoutes(partyId?: RawBuilder<unknown>) {
	return sql`
		left join party_email email on email.party_id = b.party_id and email.is_primary
		left join (
			select party_id,
				max(concat(number, ' x' || extension)) filter (where is_primary) as phone,
				(array_agg(concat(number, ' x' || extension) order by is_primary desc, created_at desc, id) filter (where label = 'mobile'))[1] as cell,
				jsonb_agg(
					jsonb_build_object(
						'number', concat(number, ' x' || extension),
						'label', label,
						'is_primary', is_primary
					)
					order by is_primary desc, created_at, id
				) as phones,
				bool_or(${refusedPhone(sql.ref("number"))}) as refused_phone
			from party_phone
			${partyId ? sql`where party_id = ${partyId}` : sql``}
			group by party_id
		) phones on phones.party_id = b.party_id`;
}

const leadSuggestionFields = sql`
		coalesce(legacy.value, p.id::text) as id, p.id as party_id, p.name,
		practice.name as practice_name, p.city, ${leadMarket},
		specialty.label as specialty, r.changed_at as updated_at,
		case when r.stage = 'nurture' then 'nurture_drip' else r.stage end as stage,
		s.label as stage_label, u.slug as owner,
		attention.party_id is not null as new_from_email,
		outbound.kind as last_outbound_kind, outbound.happened_at as last_outbound_at,
		latest.inquiry, unseen.party_id is not null as new_inquiry,
		dnc.party_id is not null as do_not_contact,
		r.estimated_lease_on as est_lease_event,
		steps.next_action_date, recorded.happened_at as last_touch`;

// Every lead fact is joined from one grouped read of its table, never a
// subquery per lead.
export function nextLeadBoardRows(
	partyId?: RawBuilder<unknown>,
	group?: LeadGroup,
) {
	return sql<NextLeadBoardRow>`
		with holds as materialized (${contactHolds}),
		board as (
			select ${leadSuggestionFields}, p.name as entity_name,
				case when p.kind = 'person' then p.name end as doctor_name,
				r.created_at, array_position(${LEAD_STAGE_ORDER}::text[], r.stage) as stage_sort,
				r.lane, r.segment,
				r.lease_estimate_confidence as event_confidence,
				case when u.is_account_partner and u.slug in ('joe', 'dell')
					and lower(split_part(btrim(owner.name), ' ', 1)) = u.slug
					then initcap(u.slug) else owner.name end as owner_label,
				versions.base_version,
				versions.base_version::text as revision,
				case when dnc.party_id is null then 'active' else 'do_not_contact' end as contact_state,
				client.party_id is not null as is_client,
				exists (select from deal_party d where d.party_id = p.id
					and d.role in ('client', 'client_contact')) as is_deal,
				false as suppressed,
				case when client.party_id is null and r.lead_client_id is null
					and dnc.party_id is null then coalesce(matches.items, '[]') else '[]' end as possible_clients,
				null as score, null as score_reason, null as last_stage_move,
				null as state, null as county, legacy.registry_ref, null as prospect_client_id,
				null as prospect_client_version, null as prospect_engagement_status,
				coalesce(client.party_id, r.lead_client_id) as client_id,
				coalesce(client.party_id, r.lead_client_id) is not null as linked_client,
				jsonb_build_object('contract', ${sql.lit(LEAD_TIMING_CONTRACT)}, 'record_added_at', r.created_at,
					'status', 'unknown', 'events', '[]'::jsonb) as opportunity_timing
			${leadSuggestionJoins(partyId)}
			left join (${leadVersions(partyId)}) versions on versions.party_id = p.id::text
			left join party owner on owner.id = u.id
			left join client on client.party_id = p.id
			-- A lead that is not itself a client never matches its own party.
			left join (
				select lower(btrim(cp.name)) as name_key,
					jsonb_agg(jsonb_build_object('client_id', cp.id, 'name', cp.name) order by cp.id) as items
				from client match join party cp on cp.id = match.party_id group by 1
			) matches on matches.name_key = lower(btrim(p.name))
				and client.party_id is null and r.lead_client_id is null and dnc.party_id is null
			where ${group ? leadGroupFilter(group) : sql`r.role = 'lead'`}
				${partyId ? sql`and r.party_id = ${partyId}` : sql``}
		),
		-- Each lead keeps one contact past the limit so an overflow can refuse the board.
		contacts as (
			select lead_id, jsonb_agg(to_jsonb(contact) - 'n'
				order by contact.occurred_at desc, contact.id) as items
			from (
				select a.id, b.id as lead_id, a.kind, a.reached as connected,
					a.happened_at as occurred_at, coalesce(a.changed_by_job, u.slug) as source, null as detail,
					row_number() over (partition by b.id order by a.happened_at desc, a.id) as n
				from board b join activity_about link on link.party_id = b.party_id
				join activity a on a.id = link.activity_id
				left join app_user u on u.id = a.changed_by_user_id
				where a.kind in ('email', 'call', 'meeting')
					and a.happened_at >= greatest(b.created_at, now() - make_interval(days => ${CONTACT_FRESHNESS_DAYS}))
					and a.happened_at <= now()
			) contact
			where n <= ${EVIDENCE_LIMIT + 1} group by lead_id
		)
		select to_jsonb(b) || jsonb_build_object('phones', coalesce(phones.phones, '[]'::jsonb)) as lead,
			'[]'::jsonb as findings,
			jsonb_build_object('party_id', b.party_id, 'created_at', b.created_at,
				'email', email.address, 'phone', phones.phone, 'cell', phones.cell,
				'activities', coalesce(contacts.items, '[]')) as contact,
			(b.do_not_contact or held_email.party_id is not null or coalesce(phones.refused_phone, false)) as contact_restricted
		from board b
		${leadContactRoutes(partyId)}
		left join (
			select distinct e.party_id from party_email e join holds h on h.address = e.address
			${partyId ? sql`where e.party_id = ${partyId}` : sql``}
		) held_email on held_email.party_id = b.party_id
		left join contacts on contacts.lead_id = b.id
		order by b.stage_sort, b.name, b.id`;
}

export async function readNextLeadBoard(
	db: Transaction<NextDB>,
	group?: LeadGroup,
	viewer?: string,
	asOf = new Date().toISOString(),
) {
	const { rows } = await nextLeadBoardRows(undefined, group).execute(db);
	return nextLeadWorkspace(db, rows, viewer, asOf);
}

async function readLeadInsights(
	db: Transaction<NextDB>,
	leads: readonly Pick<SuggestionLead, "party_id">[],
	viewer: string | undefined,
	asOf: string,
): Promise<LeadSuggestionInsights | undefined> {
	if (viewer === undefined) return undefined;
	const localContextMeta = new Map<InsightSubjectKey, LocalContextMeta>();
	const winners = await readRecordInsights(
		db,
		viewer,
		leads.map(({ party_id }) => ({ kind: "lead", id: party_id })),
		asOf,
		localContextMeta,
	);
	return { winners, localContextMeta };
}

type CallListInputs = {
	lead: Omit<SuggestionLead, "contact_eligible" | "reachability">;
	email: string | null;
	phone: string | null;
	cell: string | null;
};

export async function readNextLeadCallList(
	db: Transaction<NextDB>,
	actorSlug: string,
	viewer?: string,
	asOf = new Date().toISOString(),
) {
	const { rows } = await sql<CallListInputs>`
		with holds as materialized (${contactHolds}),
		eligible_leads as (
			select ${leadSuggestionFields},
				exists (select from deal_party d where d.party_id = p.id
					and d.role in ('client', 'client_contact')) as is_deal
			${leadSuggestionJoins()}
			where r.role = 'lead'
				and coalesce(u.slug, ${actorSlug}) = ${actorSlug}
				and dnc.party_id is null
				and r.stage <> 'active_deal' and r.lead_client_id is null
				and not exists (select from client where client.party_id = p.id)
		)
		select to_jsonb(b) as lead, email.address as email, phones.phone as phone, phones.cell as cell
		from eligible_leads b
		${leadContactRoutes()}
		left join (
			select distinct e.party_id from party_email e join holds h on h.address = e.address
		) held_email on held_email.party_id = b.party_id
		where held_email.party_id is null and not coalesce(phones.refused_phone, false)
	`.execute(db);
	const contacts = new Map(rows.map((row) => [row.lead.id, row]));
	// The board ranks on saved contact routes. This read needs no contact history or revision hashes.
	const inputs = rows.map(
		({ lead, email, phone, cell }): SuggestionLead => ({
			...lead,
			contact_eligible: !lead.do_not_contact,
			reachability: {
				classification: "research",
				source_inputs: { email, phone, cell },
			},
		}),
	);
	const targets = buildOwnerLeadSuggestions(
		inputs,
		await readLeadInsights(db, inputs, viewer, asOf),
		centralDay(asOf),
	).slice(0, 10);
	return {
		schema_version: LEAD_CALL_LIST_VERSION,
		items: targets.map(
			({ market, stage_label: _label, owner, radar_signal, ...target }) => {
				const contact = contacts.get(target.lead_id);
				const source = leadCallRadarSource(radar_signal?.source_url);
				return {
					...target,
					market_name: market,
					state: null,
					owner_slug: owner,
					email: contact?.email ?? null,
					phone: contact?.cell ?? contact?.phone ?? null,
					radar_signal:
						source && radar_signal
							? { title: radar_signal.title, source_url: source }
							: null,
					href: `/leads?view=calls&lead=${encodeURIComponent(target.lead_id)}`,
				};
			},
		),
	} satisfies LeadCallList;
}

export async function nextLeadWorkspace(
	db: Transaction<NextDB>,
	rows: NextLeadBoardRow[],
	viewer?: string,
	asOf = new Date().toISOString(),
) {
	const result = await readLeadWorkspace(db, rows, viewer, asOf);
	return "workspace" in result ? result.workspace : result;
}

export async function readLeadWorkspace(
	db: Transaction<NextDB>,
	rows: NextLeadBoardRow[],
	viewer: string | undefined,
	asOf: string,
) {
	const board = await leadBoard(rows, asOf);
	if (board.error) return { error: board.error } as const;
	const { markets } = await db
		.selectNoFrom(
			jsonArrayFrom(
				db
					.selectFrom("market")
					.select(["id", "name"])
					.orderBy("name")
					.orderBy("id"),
			).as("markets"),
		)
		.executeTakeFirstOrThrow();
	const insights = await readLeadInsights(db, board.leads, viewer, asOf);
	const restricted = new Set(
		rows
			.filter((row) => row.contact_restricted)
			.map((row) => row.lead.party_id),
	);
	const counts = Map.groupBy(board.leads, (lead) => lead.market?.id);
	const workspace = {
		...board,
		leads: board.leads.map((lead) => {
			const insight = insights?.winners.get(
				insightSubjectKey({ kind: "lead", id: lead.party_id }),
			);
			return insight ? { ...lead, insight_source_id: insight.source_id } : lead;
		}),
		market_counts: markets.map((market) => ({
			...market,
			count: counts.get(market.id)?.length ?? 0,
		})),
		suggested_targets: buildOwnerLeadSuggestions(
			board.leads.filter((lead) => !restricted.has(lead.party_id)),
			insights,
			centralDay(asOf),
		),
	} satisfies NextLeadWorkspace;
	return { workspace, insights };
}

async function leadBoard<Lead extends LeadWorkspaceRow>(
	rows: Row<Lead>[],
	asOf: string,
) {
	const error = refusal(rows);
	if (error) return { error } as const;
	const now = Date.parse(asOf);
	return {
		schema_version: LEAD_WORKSPACE_VERSION,
		generated_at: asOf,
		leads: await Promise.all(
			rows.map(async ({ lead, findings, contact }) => {
				const advised = advise(lead);
				return {
					...advised,
					reachability: await reachability(advised, findings, contact, now),
				};
			}),
		),
		last_search_at: null,
		search_run_coverage: "unavailable",
	} satisfies LeadWorkspace;
}
