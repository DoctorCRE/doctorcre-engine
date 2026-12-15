import { type RawBuilder, sql, type Transaction } from "kysely";
import {
	QUIET_FOLLOW_UPS_VERSION,
	type QuietFollowUp,
	type QuietFollowUpCadence,
	type QuietFollowUps,
} from "../../shared/leads.ts";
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
) => sql`with open_steps as materialized (
		select n.party_id,
			min(n.due_on) filter (where hint.party_id is not null and edited.record is null) as next_action_date,
			bool_or(hint.party_id is null or edited.record is not null) as has_regular_step
		from (${openPartySteps()}) n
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

export async function readQuietFollowUps(
	db: Transaction<DB>,
	cadence: QuietFollowUpCadence,
	ownerSlug: string | null,
) {
	const { rows } = await sql<Required<QuietFollowUp>>`
	select d.subject_type, d.subject_id, d.party_id, d.ref, d.name, d.owner_id,
		to_char(d.anchor_on, 'YYYY-MM-DD') as anchor_on,
		case when d.last_contact_on is null then 'created_at' else 'last_contact' end as basis,
		to_char(d.last_contact_on, 'YYYY-MM-DD') as last_contact_on,
		d.next_action_date, d.client_id, d.interval_days,
		to_char(d.due_on, 'YYYY-MM-DD') as due_on, d.owner,
		${today} - d.due_on as days_overdue, contact.last_contact_kind, contact.last_contact_summary
	from (${dueQuietSubjects(cadence, ownerSlug)}) d
	left join lateral (${lastContactSummary(sql.ref("d.party_id"))}) contact on true
	order by d.due_on, d.subject_type, d.subject_id
		limit ${LIMIT + 1}`.execute(db);
	if (rows.length > LIMIT) return { error: "limit_exceeded" } as const;
	return {
		schema_version: QUIET_FOLLOW_UPS_VERSION,
		cadence,
		proposals: rows.map((row) => ({
			...row,
			last_contact_summary: contactSummary(row),
		})),
		sent: false,
		tasks_created: false,
	} satisfies QuietFollowUps;
}
