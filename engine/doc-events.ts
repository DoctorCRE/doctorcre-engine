import { sql, type Transaction } from "kysely";
import type { DocEventKind } from "../shared/doc-work.ts";
import { isoMillis } from "./answer.ts";
import { autoReply } from "./commitments.ts";
import { activeOpenDeal, partnerAddress } from "./deals/attention.ts";
import { docRunCeilings } from "./doc-run-ceilings.ts";
import { responseOwners } from "./marketing/inquiries/policy.ts";
import type { DB } from "./next-database.d.ts";
import {
	type MatchInputs,
	radarMatchInputs,
	radarStoryReads,
} from "./territory-radar/match-read.ts";
import { activeRadar } from "./territory-radar/noise.ts";

type Tx = Transaction<DB>;
type DocEvent = {
	occurrence_key: string;
	kind: Exclude<DocEventKind, "weekly_practice_list">;
	owner_user_id: string;
	record_kind:
		| "deal"
		| "critical_date"
		| "activity"
		| "document"
		| "party"
		| "portal_upload"
		| "marketing_inquiry"
		| "lead_radar_source"
		| "territory_radar_source";
	record_id: string;
	source_version: string;
	expires_at: string | null;
};
type Setting = "switched_off" | "kind_paused";
export type DocEventSetting = (
	owner: string,
	kind: DocEvent["kind"],
) => Setting | undefined;
export type DocEventOutcome = {
	occurrence_key: string;
	result:
		| Setting
		| "moment_passed"
		| "suppressed"
		| "already_recorded"
		| "queued";
};

// The deferred event -> job foreign key lets one statement publish both links.
export async function recordDocEvents(
	tx: Tx,
	events: DocEvent[],
	now: Date,
	setting?: DocEventSetting,
) {
	if (!events.length) return [];
	const inputs = events.map((event, position) => ({
		position,
		...event,
		setting: setting?.(event.owner_user_id, event.kind),
		run_seconds: Math.max(1200, docRunCeilings[event.kind].runCeilingSeconds),
		spend_cents: docRunCeilings[event.kind].spendCeilingCents,
	}));
	const { rows } = await sql<DocEventOutcome>`
		with rejected as (
			select * from doc_work where state = 'rejected' and reject_reason in ('already_handled', 'too_early')
		), candidates as (
			select i.*, case
				when row_number() over (partition by i.occurrence_key order by position) > 1
					or exists (select * from doc_event where occurrence_key = i.occurrence_key) then 'already_recorded'
				when i.setting = 'switched_off' then 'switched_off'
				when i.expires_at <= ${now.toISOString()}::timestamptz then 'moment_passed'
				when exists (
					select from doc_event e join rejected w on w.event_id = e.id
					where (e.owner_user_id, e.record_kind, e.record_id, e.kind, e.source_version) =
						(i.owner_user_id, i.record_kind, i.record_id, i.kind, i.source_version)
						and case when w.reject_reason = 'too_early' and i.kind = 'date_ahead'
							then split_part(i.occurrence_key, ':', -1)::int >= split_part(e.occurrence_key, ':', -1)::int
							else true end
				) then 'suppressed'
			end as refusal
			from jsonb_to_recordset(${JSON.stringify(inputs)}::jsonb) as i(
				position int, occurrence_key text, kind text, owner_user_id uuid, record_kind text, record_id uuid,
				source_version text, expires_at timestamptz, setting text, run_seconds int, spend_cents int
			)
		), recorded as (
			insert into doc_event (occurrence_key, kind, owner_user_id, record_kind, record_id,
				source_version, detected_at, expires_at, job_id)
			select occurrence_key, kind, owner_user_id, record_kind, record_id,
				source_version, ${now.toISOString()}, expires_at,
				case when setting is distinct from 'kind_paused' then gen_random_uuid() end
			from candidates where refusal is null order by occurrence_key
			on conflict (occurrence_key) do nothing
			returning id, occurrence_key, job_id, owner_user_id, expires_at
		), queued as (
			insert into doc_work (id, event_id, owner_user_id, run_ceiling_seconds, spend_ceiling_cents, expires_at)
			select e.job_id, e.id, e.owner_user_id, c.run_seconds, c.spend_cents, e.expires_at
			from recorded e join candidates c using (occurrence_key)
			where c.refusal is null and e.job_id is not null
		)
		select occurrence_key, coalesce(c.refusal, case
			when e.id is null then 'already_recorded'
			when e.job_id is null then 'kind_paused'
			else 'queued' end) as result
		from candidates c left join recorded e using (occurrence_key)
		order by c.position limit ${inputs.length}
	`.execute(tx);
	return rows;
}

const missingSteps = sql`
	select 'deal_no_next_step:' || d.id || ':' ||
			to_char(coalesce(s.closed, d.created_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
		'deal_no_next_step', d.owner_user_id, 'deal', d.id, null
	from deal d join deal_state state on state.deal_id = d.id cross join clock
	left join lateral (
		select max(coalesce(done_at, resolved_at)) as closed from next_step
		where deal_id = d.id and item_title is null and status <> 'open'
	) s on true
	where ${activeOpenDeal} and coalesce(s.closed, d.created_at) < clock.two_days
		and not exists (select from next_step where deal_id = d.id and item_title is null and status = 'open')
`;

const threadSubject = (column: string) =>
	sql`regexp_replace(lower(btrim(regexp_replace(${sql.ref(column)}, '[[:space:]]+', ' ', 'g'))), '^(?:(?:re|fw|fwd) *: *)+', '')`;

const unanswered = sql`
	select 'email_unanswered:' || e.activity_id, 'email_unanswered', holder.owner_user_id,
		'activity', e.activity_id, null
	from email e join activity a on a.id = e.activity_id cross join clock
	cross join lateral (
		select array_agg(distinct u.id) as partners from email_recipient r
		join party_email pe on pe.address = r.address
		join app_user u on u.id = pe.party_id and u.is_account_partner
		where r.activity_id = e.activity_id and r.kind = 'to'
	) audience
	cross join lateral (
		select coalesce(d.owner_user_id, case when cardinality(audience.partners) = 1 then audience.partners[1] end,
			c.owner_user_id) as owner_user_id, ab.deal_id, ab.party_id
		from activity_about ab left join deal d on d.id = ab.deal_id left join client c on c.party_id = ab.party_id
		where ab.activity_id = e.activity_id and (d.id is not null or c.party_id is not null)
		order by d.id, c.party_id limit 1
	) holder
	join email_mailbox m on m.activity_id = e.activity_id and m.user_id = holder.owner_user_id
	where a.happened_at < clock.one_day and holder.owner_user_id = any(audience.partners)
		and not ${partnerAddress("e.sender")} and not ${autoReply("e")}
		and not exists (
			select from (
				select activity_id from email where conversation_id = e.conversation_id
				union all
				select r.activity_id from email_recipient r join activity_about ab using (activity_id)
				where e.conversation_id is null and r.address = e.sender and r.kind = 'to'
					and (ab.deal_id = holder.deal_id or ab.party_id = holder.party_id)
			) thread
			join email reply using (activity_id) join activity ra on ra.id = reply.activity_id
			join email_mailbox rm on rm.activity_id = reply.activity_id and rm.user_id = m.user_id
			where ra.happened_at > a.happened_at and ${partnerAddress("reply.sender")} and not ${autoReply("reply")}
				and (e.conversation_id is not null
					or nullif(${threadSubject("e.subject")}, '') = ${threadSubject("reply.subject")})
		)
`;

async function developmentPairs(tx: Tx) {
	const {
		rows: [inputs],
	} = await sql<MatchInputs>`
		with radar_scope as (select i.* from territory_radar_item i where ${activeRadar})
		select ${radarMatchInputs} limit 1
	`.execute(tx);
	if (!inputs) return [];
	return Array.from(
		radarStoryReads(inputs),
		([item, story]) =>
			story.live_matches?.targets
				.filter((target) => target.kind !== "lead")
				.map((target) => ({ item, deal: target.id })) ?? [],
	).flat();
}

type QuietSource = { deal_id: string; activity_id: string };
export async function sweepDocEvents(
	tx: Tx,
	now: Date,
	quiet: QuietSource[],
	setting?: DocEventSetting,
) {
	const pairs = await developmentPairs(tx);
	// Count backwards from Central midnight so weekends and DST never add a business day.
	const { rows } = await sql<DocEvent>`
		with local_day as (
			select instant, (instant at time zone 'America/Chicago')::date as today
			from (values (${now.toISOString()}::timestamptz)) as wall_clock(instant)
		), account_partner as (
			select id from app_user where is_account_partner order by created_at, id limit 1
		), clock as (
			select today, max(day)::timestamp at time zone 'America/Chicago' as one_day,
				min(day)::timestamp at time zone 'America/Chicago' as two_days
			from local_day cross join lateral (
				select today - n as day from generate_series(0, 3) n
				where extract(isodow from today - n) < 6 order by n limit 2
			) weekdays group by today
		), sources as (
			select 'date_ahead:' || cd.id || ':' || cd.due_on || ':' || (cd.due_on - clock.today) as occurrence_key,
				'date_ahead' as kind, d.owner_user_id, 'critical_date' as record_kind, cd.id as record_id,
				cd.due_on::timestamp at time zone 'America/Chicago' as expires_at
			from critical_date cd join deal d on d.id = cd.deal_id cross join clock
			where cd.status = 'open' and (cd.due_on - clock.today in (30, 7)
				or cd.kind = 'option_notice' and cd.due_on - clock.today in (180, 90))
			union all ${missingSteps}
			union all ${unanswered}
			union all
			select 'signed_document_filed:' || f.id, 'signed_document_filed', d.owner_user_id, 'document', f.id, null
			from document f join deal d on d.id = f.deal_id
			where f.kind in ('lease', 'amendment', 'loi', 'signed_representation_agreement')
			union all
			select 'call_finished:' || a.id, 'call_finished', holder.owner_user_id, 'activity', a.id, null
			from activity a
			cross join lateral (
				select coalesce(d.owner_user_id, c.owner_user_id, a.call_owner_user_id) as owner_user_id
				from activity_about ab left join deal d on d.id = ab.deal_id
				left join client c on c.party_id = ab.party_id
				where ab.activity_id = a.id and (d.id is not null or c.party_id is not null)
				order by d.id, c.owner_user_id nulls last, c.party_id limit 1
			) holder
			where a.kind = 'call' and a.summary ~ '\\S'
			union all
			select 'portal_upload:' || p.id, 'portal_upload', d.owner_user_id, 'portal_upload', p.id, null
			from portal_upload p join deal d on d.id = p.deal_id
			union all
			select 'website_inquiry:' || i.id, 'website_inquiry',
				coalesce(owners.id, account_owner.id, (select id from account_partner)),
				'marketing_inquiry', i.id, null
			from marketing_inquiry i
			join post p on p.id = i.post_id join social_account account on account.id = p.social_account_id
			left join app_user account_owner on account_owner.id = account.owner_party_id and account_owner.is_account_partner
			${responseOwners}
			where not owners.conflict
			union all
			select distinct 'development_match:' || m.item || ':' || target.id,
				'development_match', target.owner_user_id, target.record_kind, target.id, null::timestamptz
			from jsonb_to_recordset(${JSON.stringify(pairs)}::jsonb) m(item uuid, deal uuid)
			join deal d on d.id = m.deal join deal_state state on state.deal_id = d.id
			left join lease_ending l on l.deal_id = d.id
			left join client c on c.party_id = l.party_id
			cross join lateral (
				select d.id, d.owner_user_id, 'deal' where ${activeOpenDeal}
				union all
				select c.party_id, c.owner_user_id, 'party' where state.cohort = 'closed_won'
			) target(id, owner_user_id, record_kind)
			union all
			select distinct 'deal_quiet:' || d.id || ':' || q.activity_id, 'deal_quiet', d.owner_user_id,
				'deal', d.id, null::timestamptz
			from jsonb_to_recordset(${JSON.stringify(quiet)}::jsonb) q(deal_id uuid, activity_id uuid)
			join deal d on d.id = q.deal_id join activity a on a.id = q.activity_id
			where a.kind <> 'email' or exists (
				select from email_mailbox where activity_id = a.id and user_id = d.owner_user_id
			)
		), candidates as (
			select sources.*, record_id::text as fallback_version from sources
			union all
			select 'collector_failed:' || s.id || ':' || ${isoMillis(sql`s.last_ok_at`)}, 'collector_failed',
				(select id from account_partner), s.record_kind,
				overlay(overlay(md5(s.record_kind || ':' || s.id) placing '8' from 13) placing '8' from 17)::uuid, null, ${isoMillis(sql`s.last_ok_at`)}
			from (
				select id, last_ok_at, 'lead_radar_source' as record_kind,
					case cadence when 'daily' then interval '1 day' when 'weekly' then interval '7 days'
						when 'quarterly' then interval '3 months' end as cadence
				from lead_radar_source where enabled
				union all
				select id, last_ok_at, 'territory_radar_source', interval '7 days'
				from territory_radar_source where enabled
			) s cross join local_day
			where s.last_ok_at + s.cadence < local_day.instant
		)
		select s.occurrence_key, s.kind, s.owner_user_id, s.record_kind, s.record_id, s.expires_at,
			coalesce((select max(id)::text from change where table_name = s.record_kind
				and record = jsonb_build_object('id', s.record_id)), s.fallback_version) as source_version
		from candidates s join app_user u on u.id = s.owner_user_id and u.is_account_partner
		where s.kind = 'deal_quiet' or not exists (select from doc_event e where e.occurrence_key = s.occurrence_key)
	`.execute(tx);
	return recordDocEvents(tx, rows, now, setting);
}
