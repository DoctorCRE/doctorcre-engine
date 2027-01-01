import { type Expression, sql, type Transaction } from "kysely";
import { docExclusionWorkKinds } from "../shared/doc-exclusion-rules.ts";
import type { DocEventKind } from "../shared/doc-work.ts";
import { isoMillis } from "./answer.ts";
import { autoReply } from "./commitments.ts";
import { activeOpenDeal, partnerAddress } from "./deals/attention.ts";
import { currentDateSource } from "./deals/date-review.ts";
import { selectDateCriticalDates } from "./deals/date-warnings.ts";
import { leaseCandidateOf, leaseReadingsOf } from "./deals/lease-candidate.ts";
import { docRunCeilings } from "./doc-run-ceilings.ts";
import { type QuietSource, quietEvents } from "./follow-up-queue.ts";
import { outreachFollowupDraftEvents } from "./lead-management/outreach-followup.ts";
import { responseOwners } from "./marketing/inquiries/policy.ts";
import type { DB } from "./next-database.d.ts";
import { isOpenOrdinaryStep, isOrdinaryStep } from "./ordinary-step.ts";
import { leadRadarDueAt } from "./source-health.ts";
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
		| "territory_radar_source"
		| "weekly_call_input"
		| "lead_outreach_send";
	record_id: string;
	source_version: string;
	expires_at: string | null;
};
export const DAILY_DOC_WORK_CAP = 20;
export const DAILY_OUTREACH_FOLLOWUP_CAP = 20;
export const DAILY_EMAIL_FILED_CAP = 20;

const dailyAllowance = sql`case when kind in ('outreach_followup_draft', 'email_filed')
	then kind else 'general' end`;

const INTERACTIVE_EVENT_KINDS: readonly DocEvent["kind"][] = [
	"deal_note_added",
	"weekly_call",
	"weekly_update",
];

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
		| "daily_cap_reached"
		| "excluded"
		| "queued";
};

// What a partner's exclusion rule can name about an event: its kind, its deal and its email's sender.
const exclusionSubjects = sql`
	select 'work_kind', i.kind
	union all select 'deal', i.record_id::text where i.record_kind = 'deal'
	union all select 'deal', ab.deal_id::text from activity_about ab
		where i.record_kind = 'activity' and ab.activity_id = i.record_id and ab.deal_id is not null
	union all select 'deal', cd.deal_id::text from critical_date cd
		where i.record_kind = 'critical_date' and cd.id = i.record_id
	union all select 'deal', f.deal_id::text from document f
		where i.record_kind = 'document' and f.id = i.record_id and f.deal_id is not null
	union all select 'deal', p.deal_id::text from portal_upload p
		where i.record_kind = 'portal_upload' and p.id = i.record_id
	union all select sender.scope, sender.value from email e
		cross join lateral (values ('sender_email', e.sender),
			('sender_domain', split_part(e.sender, '@', 2))) sender(scope, value)
		where i.record_kind = 'activity' and e.activity_id = i.record_id
`;

export function docEventChangeId(
	table: Expression<unknown>,
	id: Expression<unknown>,
	before?: Expression<unknown>,
) {
	return sql`(
		select c.id::text from change c
		where ((c.table_name = case ${table} when 'email' then 'activity' else ${table} end
				and c.record = jsonb_build_object('id', ${id}))
			or (${table} in ('activity', 'email') and c.table_name = 'email'
				and c.record = jsonb_build_object('activity_id', ${id})))
		${before ? sql`and c.changed_at <= ${before}` : sql``}
		order by c.id desc limit 1
	)`;
}

// One occurrence per sealed input and per prepared copy revision; SQL checks both keys.
export const weeklyCallEvent = (input: {
	id: string;
	consented_by_user_id: string;
	content_sha256: string;
	expires_at: string;
}): DocEvent => ({
	occurrence_key: `weekly_call:${input.id}`,
	kind: "weekly_call",
	owner_user_id: input.consented_by_user_id,
	record_kind: "weekly_call_input",
	record_id: input.id,
	source_version: input.content_sha256,
	expires_at: input.expires_at,
});

export const weeklyUpdateEvent = (update: {
	id: string;
	owner_user_id: string;
	deal_id: string;
	basis_digest: string;
}): DocEvent => ({
	occurrence_key: `weekly_update:${update.id}`,
	kind: "weekly_update",
	owner_user_id: update.owner_user_id,
	record_kind: "deal",
	record_id: update.deal_id,
	source_version: update.basis_digest,
	expires_at: null,
});

// The note's author triages it once per linked deal; the claim reads the deal from the key.
export const dealNoteEvent = (note: {
	activity_id: string;
	deal_id: string;
	owner_user_id: string;
	source_version: string;
}): DocEvent => ({
	occurrence_key: `deal_note:${note.activity_id}:${note.deal_id}`,
	kind: "deal_note_added",
	owner_user_id: note.owner_user_id,
	record_kind: "activity",
	record_id: note.activity_id,
	source_version: note.source_version,
	expires_at: null,
});

export const portalUploadVersion = (alias: string) => sql`md5(jsonb_build_array(
	${sql.ref(alias + ".state")}, ${sql.ref(alias + ".document_id")}, ${sql.ref(alias + ".review_note")}
)::text)`;

export const collectorRecordId = (
	table: Expression<unknown>,
	id: Expression<unknown>,
) =>
	sql`overlay(overlay(md5(${table} || ':' || ${id}) placing '8' from 13) placing '8' from 17)::uuid`;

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
		with local_day as (
			select (${now.toISOString()}::timestamptz at time zone 'America/Chicago')::date as today
		), day_bounds as (
			select today::timestamp at time zone 'America/Chicago' as start_at,
				(today + 1)::timestamp at time zone 'America/Chicago' as end_at
			from local_day
		), rejected as (
			select * from doc_work where state = 'rejected' and reject_reason in ('already_handled', 'too_early')
		), inputs as (
			select * from jsonb_to_recordset(${JSON.stringify(inputs)}::jsonb) as i(
				position int, occurrence_key text, kind text, owner_user_id uuid, record_kind text, record_id uuid,
				source_version text, expires_at timestamptz, setting text, run_seconds int, spend_cents int
			)
		), matched_rules as (
			select i.position, r.id as rule_id
			from inputs i cross join lateral (${exclusionSubjects}) subject(scope, value)
			join doc_exclusion_rule r on r.owner_user_id = i.owner_user_id and r.revoked_at is null
				and (r.scope, r.match_value) = (subject.scope, subject.value)
			where i.kind = any(${Object.keys(docExclusionWorkKinds)}::text[])
		), candidates as (
			select i.*, ${dailyAllowance} as allowance, case
				when row_number() over (partition by i.occurrence_key order by position) > 1
					or exists (select * from doc_event where occurrence_key = i.occurrence_key) then 'already_recorded'
				when i.setting = 'switched_off' then 'switched_off'
				when i.expires_at <= ${now.toISOString()}::timestamptz then 'moment_passed'
				-- New quiet spells share the deal version even when the mail changed.
				when i.kind <> 'deal_quiet' and exists (
					select from doc_event e join rejected w on w.event_id = e.id
					where (e.owner_user_id, e.record_kind, e.record_id, e.kind, e.source_version) =
						(i.owner_user_id, i.record_kind, i.record_id, i.kind, i.source_version)
						and case when w.reject_reason = 'too_early' and i.kind = 'date_ahead'
							then split_part(i.occurrence_key, ':', -1)::int >= split_part(e.occurrence_key, ':', -1)::int
							else true end
				) then 'suppressed'
				when exists (select from matched_rules m where m.position = i.position) then 'excluded'
			end as refusal
			from inputs i
		), daily_used as (
			select e.owner_user_id,
				${dailyAllowance} as allowance,
				count(*)::int as queued_today
			from doc_event e cross join day_bounds b
			where e.owner_user_id in (select distinct owner_user_id from candidates)
				and e.job_id is not null
				and e.detected_at >= b.start_at
				and e.detected_at < b.end_at
				and e.kind <> all(${INTERACTIVE_EVENT_KINDS}::text[])
			group by e.owner_user_id, 2
		), capped as (
			select c.*, case
				when c.refusal is not null then c.refusal
				when c.setting is distinct from 'kind_paused'
					and c.kind <> all(${INTERACTIVE_EVENT_KINDS}::text[])
					and coalesce(u.queued_today, 0) + sum(
						case
							when c.refusal is null
								and c.setting is distinct from 'kind_paused'
								and c.kind <> all(${INTERACTIVE_EVENT_KINDS}::text[])
							then 1 else 0
						end
					) over (
						partition by c.owner_user_id, c.allowance
						order by c.position
						rows between unbounded preceding and current row
					) > case
						when c.allowance = 'outreach_followup_draft' then ${DAILY_OUTREACH_FOLLOWUP_CAP}::int
						when c.allowance = 'email_filed' then ${DAILY_EMAIL_FILED_CAP}::int
						else ${DAILY_DOC_WORK_CAP}::int
					end
				then 'daily_cap_reached'
			end as final_refusal
			from candidates c
			left join daily_used u
				on u.owner_user_id = c.owner_user_id
				and u.allowance = c.allowance
		), recorded as (
			-- An excluded occurrence is recorded without work so each one counts once against its rule.
			insert into doc_event (occurrence_key, kind, owner_user_id, record_kind, record_id,
				source_version, detected_at, expires_at, job_id)
			select occurrence_key, kind, owner_user_id, record_kind, record_id,
				source_version, ${now.toISOString()}, expires_at,
				case when final_refusal is null and setting is distinct from 'kind_paused' then gen_random_uuid() end
			from capped where final_refusal is null or final_refusal = 'excluded' order by occurrence_key
			on conflict (occurrence_key) do nothing
			returning id, occurrence_key, job_id, owner_user_id, expires_at, kind, record_id
		), replaced as (
			update doc_work w set state = 'expired', claim_id = null, claim_until = null
			from recorded fresh join doc_event prior on prior.kind = fresh.kind
			where fresh.job_id is not null and w.event_id = prior.id and w.state in ('queued', 'working', 'ready')
				and ((fresh.kind = 'deal_quiet' and prior.record_id = fresh.record_id)
					or (fresh.kind = 'email_unanswered'
						and split_part(prior.occurrence_key, ':', -1) = split_part(fresh.occurrence_key, ':', -1)
						and exists (
							select from email before_mail join email after_mail using (conversation_id)
							where before_mail.activity_id = prior.record_id and after_mail.activity_id = fresh.record_id
						)))
		), hits as (
			update doc_exclusion_rule r set hit_count = r.hit_count + h.hits, last_matched_at = ${now.toISOString()}
			from (
				select m.rule_id, count(*)::int as hits
				from matched_rules m join capped c using (position) join recorded e using (occurrence_key)
				where c.final_refusal = 'excluded'
				group by m.rule_id
			) h
			where r.id = h.rule_id
		), queued as (
			insert into doc_work (id, event_id, owner_user_id, run_ceiling_seconds, spend_ceiling_cents, expires_at)
			select e.job_id, e.id, e.owner_user_id, c.run_seconds, c.spend_cents, e.expires_at
			from recorded e join capped c using (occurrence_key)
			where c.final_refusal is null and e.job_id is not null
		)
		select occurrence_key, coalesce(nullif(c.final_refusal, 'excluded'), case
			when e.id is null then 'already_recorded'
			when c.final_refusal = 'excluded' then 'excluded'
			when e.job_id is null then 'kind_paused'
			else 'queued' end) as result
		from capped c left join recorded e using (occurrence_key)
		order by c.position limit ${inputs.length}
	`.execute(tx);
	return rows;
}

const missingSteps = sql`
	select 'deal_no_next_step:' || d.id || ':' ||
			to_char(coalesce(s.closed, d.created_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
		'deal_no_next_step', d.owner_user_id, 'deal', d.id, null::timestamptz, d.id::text,
		coalesce(array_position(
			array['closing', 'due_diligence', 'legal', 'negotiation', 'site_selection', 'research', 'pending'],
			state.phase
		), 8)
	from deal d join deal_state state on state.deal_id = d.id cross join clock
	left join lateral (
		select max(coalesce(done_at, resolved_at)) as closed from next_step
		where deal_id = d.id and ${isOrdinaryStep()} and status <> 'open'
	) s on true
	where ${activeOpenDeal} and coalesce(s.closed, d.created_at) < clock.two_days
		and not exists (
			select from next_step
			where deal_id = d.id and ${isOpenOrdinaryStep()} and due_on is not null
		)
`;

export const threadSubject = (column: string) =>
	sql`regexp_replace(lower(btrim(regexp_replace(${sql.ref(column)}, '[[:space:]]+', ' ', 'g'))), '^(?:(?:re|fw|fwd) *: *)+', '')`;

// The last partner reply separates unanswered bursts. Keep the deal last for the claim.
const unanswered = sql`
	select occurrence_key, 'email_unanswered', owner_user_id, 'activity', activity_id, null
	from (
	select distinct on (occurrence_key)
		'email_unanswered:' || case when holder.deal_id is null then e.activity_id::text
			else concat_ws(':', coalesce(e.conversation_id, e.activity_id::text),
				case when e.conversation_id is not null then answered.id end, holder.deal_id) end as occurrence_key,
		holder.owner_user_id, e.activity_id, a.happened_at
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
		where ab.activity_id = e.activity_id and (d.id is not null or c.party_id is not null and not exists (
			select from activity_about direct where direct.activity_id = e.activity_id and direct.deal_id is not null
		))
	) holder
	join email_mailbox m on m.activity_id = e.activity_id and m.user_id = holder.owner_user_id
	left join lateral (
		select ra.id, ra.happened_at from (
			select activity_id from email where conversation_id = e.conversation_id
			union all
			select r.activity_id from email_recipient r join activity_about ab using (activity_id)
			where e.conversation_id is null and r.address = e.sender and r.kind = 'to'
				and (ab.deal_id = holder.deal_id or ab.party_id = holder.party_id)
		) thread
		join email reply using (activity_id) join activity ra on ra.id = reply.activity_id
		join email_mailbox rm on rm.activity_id = reply.activity_id and rm.user_id = m.user_id
		where ${partnerAddress("reply.sender")} and not ${autoReply("reply")}
			and (e.conversation_id is not null
				or nullif(${threadSubject("e.subject")}, '') = ${threadSubject("reply.subject")})
		order by ra.happened_at desc, ra.id desc limit 1
	) answered on true
	where a.happened_at >= (clock.today - 14)::timestamp at time zone 'America/Chicago'
		and holder.owner_user_id = any(audience.partners)
		and not ${partnerAddress("e.sender")} and not ${autoReply("e")}
		and (answered.id is null or answered.happened_at <= a.happened_at)
	order by occurrence_key, a.happened_at desc, e.activity_id desc
	) latest cross join clock where happened_at < clock.one_day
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

async function signedPdfIds(tx: Tx) {
	const { rows } = await sql<{
		document_id: string;
		sha256: string;
		pages: string[];
	}>`
		select f.id as document_id, f.sha256, pdf.pages
		from document f
		cross join lateral (
			select x.pages, x.status from document_extraction x
			where x.document_id = f.id and x.deal_id = f.deal_id and x.method = 'pdf_text'
			order by x.extracted_at desc, x.id desc limit 1
		) pdf
		where f.kind in ('lease', 'amendment', 'loi') and f.content_type = 'application/pdf'
			and pdf.status = 'produced'
			and not exists (select from doc_event where occurrence_key = 'signed_document_filed:' || f.id)
	`.execute(tx);
	return rows
		.filter(
			(row) =>
				leaseCandidateOf({
					...row,
					readings: leaseReadingsOf(row.pages),
				}).executed,
		)
		.map(({ document_id }) => document_id);
}

export async function sweepDocEvents(
	tx: Tx,
	now: Date,
	quiet: QuietSource[],
	setting?: DocEventSetting,
) {
	const pairs = await developmentPairs(tx);
	const signed = await signedPdfIds(tx);
	const openDates = selectDateCriticalDates(
		tx,
		sql<string>`(${now.toISOString()}::timestamptz at time zone 'America/Chicago')::date`,
	)
		.where("cd.status", "=", "open")
		.where(currentDateSource)
		.select(["cd.id", "cd.kind", "cd.due_on", "d.owner_user_id"]);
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
				'date_ahead' as kind, cd.owner_user_id, 'critical_date' as record_kind, cd.id as record_id,
				cd.due_on::timestamp at time zone 'America/Chicago' as expires_at
			from (${openDates}) cd cross join clock
			where (cd.due_on - clock.today in (30, 7)
				or cd.kind = 'option_notice' and cd.due_on - clock.today in (180, 90))
			union all ${unanswered}
			union all
			select 'email_filed:' || e.activity_id || ':' || d.id, 'email_filed', d.owner_user_id, 'activity', e.activity_id, null
			from activity_about ab join deal d on d.id = ab.deal_id
			join email e on e.activity_id = ab.activity_id
			join email_mailbox m on m.activity_id = ab.activity_id and m.user_id = d.owner_user_id
			cross join local_day
			where ab.created_at between local_day.instant - interval '1 day' and local_day.instant
				and not ${autoReply("e")}
			union all
			select 'signed_document_filed:' || f.id, 'signed_document_filed', d.owner_user_id, 'document', f.id, null
			from document f join deal d on d.id = f.deal_id
			where f.kind = 'signed_representation_agreement' or f.id = any(${signed}::uuid[])
				or (f.kind in ('lease', 'amendment') and exists (
					select from lease_version v where v.document_id = f.id and isfinite(v.executed_on)))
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
			select occurrence_key, 'deal_quiet', owner_user_id, 'deal', deal_id, null::timestamptz
			from (${quietEvents(quiet)}) quiet
			union all ${outreachFollowupDraftEvents}
		), candidates as (
			select sources.*, record_id::text as fallback_version, null::int as phase_rank from sources
			union all ${missingSteps}
			union all
			select 'portal_upload:' || p.id, 'portal_upload', d.owner_user_id, 'portal_upload', p.id, null,
				${portalUploadVersion("p")}, null::int
			from portal_upload p join deal d on d.id = p.deal_id
			union all
			select 'collector_failed:' || s.id || ':' || ${isoMillis(sql`s.last_ok_at`)}, 'collector_failed',
				(select id from account_partner), s.record_kind, ${collectorRecordId(sql.ref("s.record_kind"), sql.ref("s.id"))},
				null, ${isoMillis(sql.ref("s.last_ok_at"))}, null::int
			from (
				select id, last_ok_at, 'lead_radar_source' as record_kind,
					${leadRadarDueAt} as due_at
				from lead_radar_source where enabled
				union all
				select id, last_ok_at, 'territory_radar_source', last_ok_at + interval '7 days'
				from territory_radar_source where enabled
			) s cross join local_day
			where s.due_at < local_day.instant
		)
		select s.occurrence_key, s.kind, s.owner_user_id, s.record_kind, s.record_id, s.expires_at,
			coalesce(${docEventChangeId(sql.ref("s.record_kind"), sql.ref("s.record_id"))}, s.fallback_version) as source_version
		from candidates s join app_user u on u.id = s.owner_user_id and u.is_account_partner
		where s.kind = 'deal_quiet' or not exists (select from doc_event e where e.occurrence_key = s.occurrence_key)
		order by s.kind = 'email_filed', case
			when s.kind = 'deal_no_next_step'
				then 'deal_no_next_step:' || lpad(s.phase_rank::text, 2, '0') || ':' || s.occurrence_key
			else s.occurrence_key
		end
	`.execute(tx);
	return recordDocEvents(tx, rows, now, setting);
}
