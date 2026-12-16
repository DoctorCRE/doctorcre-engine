import { type RawBuilder, sql, type Transaction } from "kysely";
import {
	QUIET_FOLLOW_UPS_VERSION,
	type QuietFollowUp,
	type QuietFollowUpCadence,
	type QuietFollowUps,
} from "../../shared/leads.ts";
import type { OpportunityCheckIn } from "../../shared/opportunities.ts";
import { practiceContactHeld } from "../contact-holds.ts";
import { homeContact } from "../home-contact.ts";
import { homeDay, visibleLeadReminder } from "../home-steps.ts";
import type { DB } from "../next-database.d.ts";
import { held, isProspect, offeredContact } from "../prospect-eligibility.ts";
import {
	agendaReader,
	bookedVendorVisits,
} from "../vendors/meetings-calendar.ts";
import {
	chicagoDay,
	contactSummary,
	copiedLeadIdentity,
	lastContactSummary,
	lastRecordedContacts,
	openPartySteps,
	vendorIsQuiet,
} from "./follow-up-reads.ts";

export const DEFAULT_CADENCE: QuietFollowUpCadence = {
	lead_days: 45,
	vendor_days: 90,
};

const LIMIT = 1000;
const OPEN_STAGES = [
	"new",
	"qualified",
	"outreach_active",
	"engaged",
	"nurture",
];

const today = chicagoDay(sql`now()`);

export const dueQuietSubjects = (
	cadence: QuietFollowUpCadence,
	ownerSlug: string | null,
	scope: "all" | "lead" = "all",
	homeOwner?: RawBuilder<unknown>,
	steps = openPartySteps(),
) => sql`with open_steps as materialized (
		select n.party_id,
			min(n.due_on) filter (where hint.party_id is not null and edited.record is null) as next_action_date,
			bool_or(hint.party_id is null or edited.record is not null) as has_regular_step
		from (${steps}) n
		-- Only an untouched copied date overrides lead cadence.
		left join outside_id hint on hint.party_id = n.party_id and hint.source = 'old_system_lead'
			and n.id = md5('old_system:lead:' || hint.value || ':follow_up')::uuid
		left join (
			select distinct record from change where table_name = 'next_step' and action = 'update'
		) edited on hint.party_id is not null and edited.record = jsonb_build_object('id', n.id)
		group by n.party_id
	), subjects as (
		select r.role as subject_type, coalesce(legacy.value, p.id::text) as subject_id, p.id as party_id,
			coalesce(legacy.registry_ref, vendor.ref, legacy.value, p.id::text) as ref,
			p.name, r.owner_user_id as owner_id, u.slug as owner, null::uuid as client_id,
			(r.created_at at time zone 'America/Chicago')::date as created_on,
			(recorded.happened_at at time zone 'America/Chicago')::date as last_contact_on,
			steps.next_action_date,
			case r.role when 'lead' then ${cadence.lead_days}::int else ${cadence.vendor_days}::int end as interval_days
		from party_role r
		join party p on p.id = r.party_id
		left join app_user u on u.id = r.owner_user_id
		left join (${lastRecordedContacts}) recorded on recorded.party_id = p.id
		left join open_steps steps on steps.party_id = p.id
		left join lateral (${copiedLeadIdentity(sql.ref("p.id"))}) legacy on r.role = 'lead'
		left join lateral (
			select min(value) as ref from outside_id
			where party_id = p.id and source = 'old_system_ref' and value like 'V-%'
		) vendor on r.role = 'vendor'
		where (${ownerSlug}::text is null or u.slug = ${ownerSlug}::text)
			${scope === "lead" ? sql`and r.role = 'lead'` : sql``}
			and ((r.role = 'lead' and r.stage = any(${OPEN_STAGES}::text[])
				and ${isProspect(sql.ref("p.id"))}
				-- A fresh inbound request already has its own callback cadence.
				and p.id not in (select i.party_id from marketing_inquiry i where i.party_id is not null
					and i.received_at between now() - interval '15 days' and now())
				${
					homeOwner
						? sql`and (r.owner_user_id is null or (p.id, r.owner_user_id) not in (
						select s.party_id, s.owner_party_id
						from next_step s
						join app_user u on u.id = s.owner_party_id and u.is_account_partner
						left join home_mark m on m.user_id = s.owner_party_id and m.item_id = s.id
							and m.item_kind = 'next_step'
						where s.status = 'open' and isfinite(s.due_on)
							and s.party_id is not null and s.owner_party_id is not null
							and (s.hold_until is null or s.hold_until <= ${homeDay})
							and m.disposition is distinct from 'dropped'
							and (m.snoozed_until is null or m.snoozed_until <= now())
							and ${visibleLeadReminder()}
					))`
						: sql`and steps.has_regular_step is not true`
				})
			${
				scope === "all"
					? sql`or (r.role = 'vendor' and not ${held(sql.ref("p.id"))}
				and ${vendorIsQuiet("r", "recorded", cadence.vendor_days, sql`steps.party_id is not null`)}
				and p.id not in (select vendor_id from (${bookedVendorVisits(homeOwner ?? agendaReader)}) visits))`
					: sql``
			})
	), due as (
		select s.*, coalesce(last_contact_on, created_on) as anchor_on,
			coalesce(next_action_date, coalesce(last_contact_on, created_on) + interval_days) as due_on
		from subjects s
	)
	select * from due where due_on <= ${today}`;

// Summaries are looked up after the limit, so only shown rows pay for them.
export const partnerQuietFollowUps = (userId: string, limit: number) =>
	sql`select coalesce(jsonb_agg(to_jsonb(q) order by q.due_on, q.subject_type, q.subject_id), '[]'::jsonb)
	from (
		select d.*, ${offeredContact(homeContact(sql.ref("d.party_id"), today))} as contact, contact.last_contact_kind, contact.last_contact_summary,
			d.subject_type = 'vendor' and exists (select from party_role r where r.party_id = d.party_id
				and r.role = 'vendor' and r.relationship_level >= 2) as established
		from (
			select d.subject_type, d.subject_id, d.party_id, d.name, d.owner,
				to_char(d.last_contact_on, 'YYYY-MM-DD') as last_contact_on,
				${today} - d.due_on as days_overdue, to_char(d.due_on, 'YYYY-MM-DD') as due_on
			from (${dueQuietSubjects(DEFAULT_CADENCE, null, "all", sql`${userId}::uuid`)}) d
			where d.owner_id = ${userId}::uuid
			order by d.due_on, d.subject_type, d.subject_id
			limit ${limit}
		) d
		left join lateral (${lastContactSummary(sql.ref("d.party_id"))}) contact on true
	) q`;

const checkInList = (
	viewer: RawBuilder<unknown>,
	at: RawBuilder<unknown>,
	days: number,
) => sql`
	with pending_steps as (${openPartySteps()}),
	client_deals as (
		select party_id, deal_id from deal_party where role = 'client'
	), past_clients as (
		select c.* from client c where exists (
			select from client_deals dp join deal_state ds using (deal_id)
			where dp.party_id = c.party_id and ds.cohort = 'closed_won'
		)
	), check_in_parties as (
		select party_id, c.party_id as client_id, v.disposition,
			case when c.party_id is null then v.owner_user_id else c.owner_user_id end as owner_id,
			coalesce(c.created_at, v.created_at) as created_at
		from past_clients c full join (select * from party_role where role = 'vendor') v using (party_id)
		where c.party_id is not null or v.refers_business or v.party_id in (
			select vendor_id from introduction where confirmed and made_by = 'vendor'
		)
	), visible as (
		select * from check_in_parties where owner_id is null or owner_id = ${viewer}
	), filed as (
		select party_id, activity_id from activity_about where party_id in (select party_id from visible)
		union all
		select dp.party_id, link.activity_id
		from visible v join client_deals dp on dp.party_id = v.client_id
		join activity_about link on link.deal_id = dp.deal_id
	), contacts as (
		select link.party_id, a.happened_at, a.id as activity_id,
			case when a.kind = 'note' then 'text' else a.kind end as kind
		from filed link join activity a on a.id = link.activity_id
		where (a.kind in ('call', 'meeting', 'email') or a.reached)
			and (a.kind <> 'email' or not exists (select from email_mailbox m where m.activity_id = a.id)
				or exists (select from email_mailbox m where m.activity_id = a.id and m.user_id = ${viewer}))
		union all
		select i.party_id, r.recorded_at, null, r.action
		from marketing_inquiry i join marketing_inquiry_response r on r.inquiry_id = i.id
		where i.party_id in (select party_id from visible)
			and r.action in ('call', 'email', 'text', 'reached', 'replied')
	), latest as (
		select distinct on (party_id) * from contacts where happened_at <= ${at}
		order by party_id, happened_at desc, activity_id desc, kind
	), eligible as (
		select p.id as party_id, p.name, c.owner_id, c.client_id,
			${chicagoDay(sql.ref("c.created_at"))} as created_on,
			${chicagoDay(sql.ref("contact.happened_at"))} as last_contact_on,
			contact.kind as last_contact_kind, contact.activity_id
		from visible c join party p on p.id = c.party_id
		left join latest contact on contact.party_id = p.id
		where c.disposition is null and not ${practiceContactHeld(sql.ref("p.id"))}
			and not exists (select from merged_party m where m.id = p.id)
			and not exists (select from deal_party dp join deal_state ds using (deal_id)
				where dp.party_id = p.id and dp.role in ('client', 'client_contact') and ds.cohort = 'open')
			and (c.client_id is not null or (
				p.id not in (select party_id from pending_steps)
				and p.id not in (select vendor_id from (${bookedVendorVisits(viewer)}) visits)
			))
	), check_ins as (
		select e.*, coalesce(last_contact_on, created_on) as anchor_on,
			coalesce(last_contact_on, created_on) + ${days}::int as due_on,
			case when client_id is null then 'Referral source' else 'Past client' end ||
			case when last_contact_on is null then ' — no contact logged'
				when last_contact_on = ${chicagoDay(at)} - 1 then ' — no contact in 1 day'
				else ' — no contact in ' || (${chicagoDay(at)} - last_contact_on) || ' days' end as reason
		from eligible e
		where coalesce(last_contact_on, created_on) + ${days}::int <= ${chicagoDay(at)}
	)`;

export const weeklyCheckIns = (
	viewer: string,
	at: string,
) => sql<OpportunityCheckIn>`
	${checkInList(sql`${viewer}::uuid`, sql`${at}::timestamptz`, DEFAULT_CADENCE.vendor_days)}
	select party_id as id, name, reason, last_contact_on::text,
		case when client_id is null then '/vendors?record=' else '/clients?record=' end || party_id as href
	from check_ins order by due_on, party_id`;

export async function readQuietFollowUps(
	db: Transaction<DB>,
	cadence: QuietFollowUpCadence,
	ownerSlug: string | null,
) {
	const { rows } = await sql<
		Required<Omit<QuietFollowUp, "reason">> & { reason: string | null }
	>`
	${checkInList(agendaReader, sql`now()`, cadence.vendor_days)}
	select d.subject_type, d.subject_id, d.party_id, d.ref, d.name, d.owner_id,
		to_char(d.anchor_on, 'YYYY-MM-DD') as anchor_on,
		case when d.last_contact_on is null then 'created_at' else 'last_contact' end as basis,
		to_char(d.last_contact_on, 'YYYY-MM-DD') as last_contact_on,
		d.next_action_date, d.client_id, d.interval_days,
		to_char(d.due_on, 'YYYY-MM-DD') as due_on, d.owner,
		${today} - d.due_on as days_overdue, contact.last_contact_kind, contact.last_contact_summary, null::text as reason
	from (${dueQuietSubjects(cadence, ownerSlug, "all", undefined, sql`select * from pending_steps`)}) d
	left join lateral (${lastContactSummary(sql.ref("d.party_id"))}) contact on true
	where d.subject_type <> 'vendor' or d.party_id not in (
		select party_id from client union all select party_id from check_in_parties
	)
	union all
	select case when d.client_id is null then 'referral_source' else 'past_client' end,
		d.party_id::text, d.party_id, d.party_id::text, d.name, d.owner_id, d.anchor_on::text,
		case when d.last_contact_on is null then 'created_at' else 'last_contact' end,
		d.last_contact_on::text, null, d.client_id, ${cadence.vendor_days}::int,
		d.due_on::text, u.slug, ${today} - d.due_on, d.last_contact_kind,
		left(coalesce(nullif(btrim(regexp_replace(a.summary, '[[:space:]]+', ' ', 'g')), ''), e.subject), 320), d.reason
	from check_ins d
	left join app_user u on u.id = d.owner_id
	left join activity a on a.id = d.activity_id
	left join email e on e.activity_id = d.activity_id
	where (${ownerSlug}::text is null or u.slug = ${ownerSlug}::text)
	order by due_on, subject_type, subject_id
		limit ${LIMIT + 1}`.execute(db);
	if (rows.length > LIMIT) return { error: "limit_exceeded" } as const;
	return {
		schema_version: QUIET_FOLLOW_UPS_VERSION,
		cadence,
		proposals: rows.map(({ reason, ...row }) => ({
			...row,
			...(reason && { reason }),
			last_contact_summary: contactSummary(row),
		})),
		sent: false,
		tasks_created: false,
	} satisfies QuietFollowUps;
}
