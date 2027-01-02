import { type Context, Hono } from "hono";
import { type RawBuilder, sql, type Transaction } from "kysely";
import { z } from "zod";
import {
	type DocEventKind,
	type DocWorkClaimPayload,
	type DocWorkFinishPayload,
	type DocWorkItem,
	type DocWorkRetryRequest,
	type DocWorkState,
	type DocWorkStripStatus,
	docWorkClaimMediaType,
	docWorkClaimPayload,
	docWorkClaimRequest,
	docWorkContextHeader,
	docWorkContextVersion,
	docWorkDealContact,
	docWorkDealContactsContextHeader,
	docWorkDealContactsContextVersion,
	docWorkDealFactFill,
	docWorkDealFactsContextHeader,
	docWorkDealFactsContextVersion,
	docWorkDraft,
	docWorkFactsContext,
	docWorkFailure,
	docWorkFinishPayload,
	docWorkList,
	docWorkListWithWeekly,
	docWorkPlaybookCompletion,
	docWorkPlaybookContext,
	docWorkPlaybookContextHeader,
	docWorkPlaybookContextVersion,
	docWorkProposal,
	docWorkProposalContext,
	docWorkProposalContextHeader,
	docWorkRetryRequest,
	docWorkSignalMatchHeader,
	docWorkSignalMatchVersion,
	docWorkV1Context,
	docWorkV2Context,
	docWorkWeeklyMediaType,
} from "../shared/doc-work.ts";
import { weeklyCallFinish } from "../shared/weekly-call.ts";
import { storedSelfNote } from "./activity/filing-evidence.ts";
import { isoMillis, Refusal } from "./answer.ts";
import { contactHolds } from "./contact-holds.ts";
import { partnerAddress } from "./deals/attention.ts";
import {
	linkDealContact,
	lockSourceEmail,
	proposedRoles,
	readDealContactReview,
} from "./doc-deal-contacts.ts";
import { collectorRecordId, portalUploadVersion } from "./doc-events.ts";
import { readDocStandingGuidance, readTaskGuidance } from "./doc-knowledge.ts";
import { withDocLink } from "./doc-link.ts";
import { docLinkCredential } from "./doc-link-routes.ts";
import { recentWorkSignals } from "./doc-preference-learning.ts";
import { readDocClaimPreferences } from "./doc-preferences.ts";
import { readHouseProseGuidance } from "./doc-writing.ts";
import { failureKind, sqlState } from "./failure.ts";
import { partnerName } from "./lead-management/campaigns.ts";
import {
	readOutreachFollowupContext,
	saveOutreachFollowupDraft,
} from "./lead-management/outreach-followup.ts";
import { validateOutreachDraft } from "./lead-management/outreach-text.ts";
import type { DB } from "./next-database.d.ts";
import {
	answerNextSave,
	answerStampedRead,
	type NextSaveEnv,
} from "./next-door.ts";
import { ACTING_USER, saveNextChange, stampNextSave } from "./next-save.ts";
import { isOpenOrdinaryStep } from "./ordinary-step.ts";
import { dealNow, phaseMove } from "./proposals.ts";
import {
	dismissOlderDrafts,
	lockDraftConversation,
	replyEvidence,
} from "./reply-draft-store.ts";
import { SaveRefusal, type WriterEnv } from "./save.ts";
import { replyableSender } from "./superseded-prompts.ts";
import { findClaimedWeeklySource } from "./weekly-call/media.ts";

type Tx = Transaction<DB>;
type WeeklyCallFinishPayload = z.infer<typeof weeklyCallFinish>;
export type DocWorkFinishInput = DocWorkFinishPayload | WeeklyCallFinishPayload;
const job = "doc_work";
const finishVerb = "doc-work-finish";

export function acceptsWeeklyDocWork(accept: string | undefined): boolean {
	if (!accept) return false;
	for (const entry of accept.split(",")) {
		const [rawType = "", ...params] = entry.split(";");
		if (rawType.trim().toLowerCase() !== docWorkWeeklyMediaType) continue;
		const qParam = params
			.map((part) => part.trim())
			.find((part) => /^q\s*=/i.test(part));
		if (!qParam) return true;
		const q = Number(qParam.slice(qParam.indexOf("=") + 1).trim());
		if (Number.isFinite(q) && q > 0) return true;
	}
	return false;
}

function versionForSource(changeVersion: RawBuilder<unknown>) {
	return sql`case e.record_kind
		when 'portal_upload' then coalesce((
			select ${portalUploadVersion("p")} from portal_upload p where p.id = e.record_id
		), 'source_missing')
		when 'lead_radar_source' then coalesce((
			select ${isoMillis(sql.ref("s.last_ok_at"))} from lead_radar_source s
			where ${collectorRecordId(sql.ref("e.record_kind"), sql.ref("s.id"))} = e.record_id
		), 'source_missing')
		when 'territory_radar_source' then coalesce((
			select ${isoMillis(sql.ref("s.last_ok_at"))} from territory_radar_source s
			where ${collectorRecordId(sql.ref("e.record_kind"), sql.ref("s.id"))} = e.record_id
		), 'source_missing')
		when 'weekly_call_input' then coalesce((
			select i.content_sha256 from weekly_call_input i
			where i.id = e.record_id and i.status = 'sealed' and i.expires_at > now()
		), 'source_missing')
		else coalesce(${changeVersion}, e.source_version)
	end`;
}

// An email or activity event can have a newer version on either audit key.
const sourceChangeKeys = sql`(values
	(case e.record_kind when 'email' then 'activity' else e.record_kind end, jsonb_build_object('id', e.record_id)),
	(case when e.record_kind in ('activity', 'email') then 'email' end, jsonb_build_object('activity_id', e.record_id))
) as source(table_name, record)`;

const claimedAt = sql`coalesce(uuid_extract_timestamp(w.claim_id), w.finished_at, now())`;

// The Engine can update only doc_event.job_id. Reconstruct the version at claim
// time from the history that supplied the event's change ID.
export function sourceVersion(atClaim = false) {
	return versionForSource(sql`(
		select max(c.id)::text from change c
		where c.table_name = any(array(select source.table_name from ${sourceChangeKeys}))
			and c.record = jsonb_build_object(case when c.table_name = 'email' then 'activity_id' else 'id' end, e.record_id)
			${atClaim ? sql`and c.changed_at <= ${claimedAt}` : sql``}
	)`);
}

const claimedVersion = sql`case when w.attempts > 0 then ${sourceVersion(true)} else e.source_version end`;

// A concurrent source write can commit after finish with an earlier audit timestamp.
export const finishedVersion = sql`coalesce((
	select r.answer->>'source_version' from save_receipt r
	where r.knowledge_user_id = w.owner_user_id and r.verb = ${finishVerb}
		and r.answer->>'work_id' = w.id::text and r.answer->>'state' = 'ready'
	limit 1
), ${claimedVersion})`;

export const partsOwned = sql<boolean>`(not exists (select from proposal p where p.doc_work_id = w.id and p.status = 'pending'
		and p.ball_user_id is distinct from w.owner_user_id)
	and not exists (select from reply_draft d where d.doc_work_id = w.id and d.status = 'pending'
		and d.owner_user_id <> w.owner_user_id))`;

const eventFacts = sql`
	select e.id as event_id, e.owner_user_id, e.kind, e.record_kind, e.record_id, e.source_version,
		to_jsonb(e.detected_at) as detected_at, to_jsonb(e.expires_at) as expires_at
	from doc_event e where e.owner_user_id = ${ACTING_USER}
`;

export async function queueDocWorkForEvent(
	tx: Tx,
	event: { id: string },
	options: {
		paused?: boolean;
		runCeilingSeconds?: number;
		spendCeilingCents?: number;
	} = {},
) {
	if (options.paused) return { error: "kind_paused" } as const;
	await stampNextSave(tx, { job });
	const {
		rows: [inserted],
	} = await sql<{ id: string; created_at: string }>`
		insert into doc_work (event_id, owner_user_id, lane, expires_at, run_ceiling_seconds, spend_ceiling_cents)
		select id, owner_user_id, 'background', expires_at,
			${options.runCeilingSeconds ?? 1200}, ${options.spendCeilingCents ?? 25}
		from doc_event where id = ${event.id}
		on conflict (event_id) do nothing returning id, created_at
	`.execute(tx);
	if (inserted) {
		await sql`update doc_event set job_id = ${inserted.id} where id = ${event.id}`.execute(
			tx,
		);
		return inserted;
	}
	return tx
		.selectFrom("doc_work")
		.select(["id", "created_at"])
		.where("event_id", "=", event.id)
		.executeTakeFirstOrThrow();
}

// Partner-only preferences and receipts are invisible while the job stamp is set.
async function asJob<T>(tx: Tx, run: () => Promise<T>) {
	await stampNextSave(tx, { job });
	const result = await run();
	await sql`select set_config('engine.job','',true)`.execute(tx);
	return result;
}

const lapseState = sql`case when expires_at <= now() then 'expired' when attempts >= 3 then 'failed' else 'queued' end`;

async function reclaim(tx: Tx, owner: string) {
	await sql`
		update doc_work set state = ${lapseState}, claim_id = null, claim_until = null,
			failure = case when ${lapseState} = 'failed' then 'lapsed_three_attempts' end,
			finished_at = case when ${lapseState} <> 'queued' then now() end
		where owner_user_id = ${owner} and (
			(state = 'working' and claim_until <= now()) or (state = 'queued' and expires_at <= now())
		)
	`.execute(tx);
}

async function takeOldest(
	tx: Tx,
	owner: string,
	supportsWeekly = false,
	supportsOutreachFollowup = false,
	supportsFilings = true,
) {
	// SKIP LOCKED alone lets a competing poll take the second row.
	await sql`select pg_advisory_xact_lock(hashtextextended('doc_work:'||${owner}::text,0))`.execute(
		tx,
	);
	await reclaim(tx, owner);
	const {
		rows: [busy],
	} = await sql`
		select from doc_work where owner_user_id = ${owner} and lane = 'background' and state = 'working' limit 1
	`.execute(tx);
	if (busy) return { error: "lane_busy" } as const;
	const {
		rows: [claim],
	} = await sql<
		Pick<
			DocWorkClaimPayload,
			| "work_id"
			| "claim_id"
			| "claim_until"
			| "run_ceiling_seconds"
			| "spend_ceiling_cents"
			| "title"
			| "why_now"
			| "event"
		>
	>`
		with next_job as (
			select q.id from doc_work q join doc_event e on e.id = q.event_id and e.owner_user_id = q.owner_user_id
			where q.owner_user_id = ${owner} and q.state = 'queued' and q.attempts < 3
				and e.kind <> 'weekly_update'
				${supportsWeekly ? sql`` : sql`and e.kind <> 'weekly_call'`}
				${supportsFilings ? sql`` : sql`and e.kind <> 'email_filed'`}
				${supportsOutreachFollowup ? sql`` : sql`and e.kind <> 'outreach_followup_draft'`}
			order by q.created_at, e.created_at, q.id limit 1 for update of q skip locked
		), claimed as (
			update doc_work w set state = 'working', claim_id = uuidv7(), claim_until = now() + interval '60 seconds',
				attempts = attempts + 1, runner = 'mac', spent_cents = 0, renewed_at = null
			from next_job n where w.id = n.id returning w.*
		)
		select w.id as work_id, w.claim_id, to_jsonb(w.claim_until) as claim_until,
			w.run_ceiling_seconds, w.spend_ceiling_cents, w.title, w.why_now,
			(to_jsonb(e) - 'owner_user_id') || jsonb_build_object('source_version', ${claimedVersion}) as event
		from claimed w join (${eventFacts}) e using (event_id, owner_user_id)
	`.execute(tx);
	return claim ?? { claim: null };
}

function ownedActivity(owner: string, sharedCall: RawBuilder<unknown>) {
	return sql`case a.kind
		when 'email' then exists (select from email_mailbox where activity_id = a.id and user_id = ${owner})
		when 'call' then coalesce(a.call_owner_user_id, a.changed_for_user_id, a.changed_by_user_id) = ${owner}
			or (${sharedCall} and (
				exists (select from deal where id = link.deal_id and owner_user_id = ${owner})
				or exists (select from client where party_id = link.party_id and owner_user_id = ${owner})
			))
		else ${owner}::uuid in (a.changed_for_user_id, a.changed_by_user_id) end`;
}

const draftableEmail = (owner: string) => sql`
	not ${storedSelfNote(sql.ref("e.activity_id"))}
	and not exists (select from (${contactHolds}) h where h.address = coalesce((
		select er.address from email_recipient er
		where er.activity_id = e.activity_id and er.kind = 'to'
			and exists (select from party_email pe where pe.party_id = ${owner} and pe.address = e.sender)
			and not ${partnerAddress("er.address")}
		order by er.position limit 1
	), e.sender))`;

const writtenText = (email: string) =>
	sql`coalesce(nullif(btrim(${sql.ref(`${email}.authored`)}), ''), ${sql.ref(`${email}.body`)})`;

async function readClaimContext(
	tx: Tx,
	owner: string,
	{ event_id, kind, record_kind, record_id }: DocWorkClaimPayload["event"],
) {
	const activityId = ["activity", "email"].includes(record_kind)
		? record_id
		: null;
	const sharedCall = sql`${kind === "call_finished"} and a.id = ${activityId}::uuid`;
	const noteTriage = kind === "deal_note_added";
	const matchedLease =
		kind === "development_match" && record_kind === "party"
			? sql`select (array_agg(l.deal_id))[1] as deal_id, (array_agg(l.property_id))[1] as property_id
				from lease_ending l join deal_state state on state.deal_id = l.deal_id
				where l.party_id = s.party_id and state.cohort = 'closed_won' having count(*) = 1`
			: sql`select null::uuid as deal_id, null::uuid as property_id`;
	const documentExcerpt =
		record_kind === "document"
			? sql`select array_to_string(x.pages, E'\n\n') as text
				from document_extraction x
				where x.document_id = ${record_id} and x.status = 'produced'
				order by x.extracted_at desc, x.id desc limit 1`
			: record_kind === "deal"
				? sql`select array_to_string(x.pages, E'\n\n') as text
					from document f
					join document_extraction x on x.document_id = f.id and x.deal_id = f.deal_id
					where h.resolved_deal_id is not null and f.deal_id = h.resolved_deal_id
						and x.status = 'produced'
						and not exists (select from document s where s.supersedes_id = f.id)
					order by (f.kind in ('lease', 'amendment', 'loi', 'counter')) desc,
						x.extracted_at desc, x.id desc
					limit 1`
				: sql`select null::text as text`;
	const {
		rows: [row],
	} = await sql<{ context: DocWorkClaimPayload["context"] }>`
		with event_deal as (
			select split_part(occurrence_key, ':', -1) as deal_id from doc_event
			where id = ${event_id} and (${noteTriage} or kind = 'email_filed'
				or (kind = 'email_unanswered' and occurrence_key like 'email_unanswered:%:%'))
		), source_activity as (
			select (array_agg(link.deal_id order by (d.owner_user_id = ${owner}) desc, link.deal_id)
					filter (where link.deal_id is not null))[1] as deal_id,
				case when count(link.party_id) = 1 then (array_agg(link.party_id) filter (where link.party_id is not null))[1] end as party_id,
				case when count(link.property_id) = 1 then (array_agg(link.property_id) filter (where link.property_id is not null))[1] end as property_id
			from activity a join activity_about link on link.activity_id = a.id
			left join deal d on d.id = link.deal_id
			where a.id = ${activityId} and ${ownedActivity(owner, sharedCall)}
				and (not exists (select from event_deal) or link.deal_id is null or link.deal_id::text = (select deal_id from event_deal))
		), source as (
			select coalesce(direct.id, cd.deal_id, f.deal_id, u.deal_id, a.deal_id) as deal_id,
				coalesce(p.id, i.party_id, c.promoted_party_id, request.party_id, lease.party_id, a.party_id) as party_id,
				coalesce(lease.property_id, a.property_id) as property_id,
				cd.id as critical_date_id, cd.kind as critical_date_kind, cd.due_on as critical_date_due_on,
				coalesce(c.name, i.practice_name) as practice_name, i.name as inquiry_name, i.note as inquiry_note
			from source_activity a
			left join deal direct on ${record_kind} = 'deal' and direct.id = ${record_id}
			left join critical_date cd on ${record_kind} = 'critical_date' and cd.id = ${record_id}
			left join lease_version version on version.id = cd.lease_version_id
			left join lease on lease.id = version.lease_id
			left join document f on ${record_kind} = 'document' and f.id = ${record_id}
			left join portal_upload u on ${record_kind} = 'portal_upload' and u.id = ${record_id}
			left join portal_document_request request on request.id = u.request_id
			left join party p on ${record_kind} = 'party' and p.id = ${record_id}
			left join marketing_inquiry i on ${record_kind} = 'marketing_inquiry' and i.id = ${record_id}
			left join candidate c on ${record_kind} = 'candidate' and c.id = ${record_id}
		), holding as (
			select s.*, d.id as resolved_deal_id, d.name as deal_name, state.phase as deal_phase,
				p.id as resolved_party_id, p.name as party_name, property.id as resolved_property_id,
				coalesce(property.name, property.address) as property_name
			from source s
			left join lateral (${matchedLease}) matched_lease on true
			left join deal d on d.id = coalesce(s.deal_id, matched_lease.deal_id, (
				select (array_agg(distinct dp.deal_id))[1] from deal_party dp join deal owned on owned.id = dp.deal_id
				where dp.party_id = s.party_id and owned.owner_user_id = ${owner} and not exists (select from event_deal)
				having count(distinct dp.deal_id) = 1
			))
			left join deal_state state on state.deal_id = d.id
			left join party p on p.id = coalesce(s.party_id, (
				select (array_agg(dp.party_id))[1] from deal_party dp where dp.deal_id = d.id and dp.role in ('client_contact', 'client')
				group by dp.role having count(*) = 1 order by (dp.role = 'client_contact') desc limit 1
			))
			left join property on property.id = coalesce(s.property_id, matched_lease.property_id, (
				select (array_agg(dp.property_id))[1] from deal_property dp where dp.deal_id = d.id having count(*) = 1
			))
		), linked as materialized (
			select a.id, a.kind, a.happened_at, a.summary, link.deal_id, link.party_id, link.property_id
			from holding h cross join lateral (
				select activity_id, deal_id, party_id, property_id from activity_about
				where activity_id = ${activityId} and (deal_id is null or deal_id = h.resolved_deal_id)
				union all
				select activity_id, deal_id, party_id, property_id from activity_about
				where deal_id = h.resolved_deal_id and activity_id is distinct from ${activityId}::uuid
				union all
				select link.activity_id, link.deal_id, link.party_id, link.property_id from activity_about link
				where link.party_id = h.resolved_party_id and link.activity_id is distinct from ${activityId}::uuid
					and (h.resolved_deal_id is null or (
						not exists (select from deal_party other
							where other.party_id = h.resolved_party_id and other.deal_id <> h.resolved_deal_id)
						and not exists (select from activity_about other
							where other.activity_id = link.activity_id and other.deal_id is not null)
					))
			) link
			join activity a on a.id = link.activity_id
			where ${ownedActivity(owner, sharedCall)}
		), collector as (
			select name, last_ok_at from lead_radar_source s
			where ${record_kind} = 'lead_radar_source' and ${collectorRecordId(sql`'lead_radar_source'`, sql.ref("s.id"))} = ${record_id}
			union all
			select name, last_ok_at from territory_radar_source s
			where ${record_kind} = 'territory_radar_source' and ${collectorRecordId(sql`'territory_radar_source'`, sql.ref("s.id"))} = ${record_id}
		)
		select jsonb_strip_nulls(jsonb_build_object(
			'deal_id', h.resolved_deal_id, 'deal_name', h.deal_name, 'deal_phase', h.deal_phase,
			'party_id', h.resolved_party_id, 'party_name', h.party_name,
			'property_id', h.resolved_property_id, 'property_name', h.property_name,
			'critical_date_id', h.critical_date_id, 'critical_date_kind', h.critical_date_kind,
			'critical_date_due_on', h.critical_date_due_on,
			'latest_activity_id', a.id, 'latest_activity_target', case when a.id is not null then jsonb_build_object(
				'deal_id', a.deal_id, 'party_id', a.party_id, 'property_id', a.property_id) end,
			'latest_email_activity_id', e.id, 'latest_email_subject', e.subject,
			'latest_email_from', e.sender, 'latest_email_at', e.happened_at,
			'latest_email_body', left(e.body, 4000), 'latest_email_body_truncated', length(e.body) > 4000,
			'recent_thread_emails', thread.emails,
			'collector_name', c.name, 'collector_last_ok_at', c.last_ok_at,
			'practice_name', h.practice_name, 'inquiry_name', h.inquiry_name, 'inquiry_note', h.inquiry_note,
			'call_summary', call.summary,
			'note_activity_id', n.id, 'note_summary', n.summary, 'note_happened_at', n.happened_at,
			'note_author_name', n.author_name, 'open_steps', steps.open_steps,
			'open_playbook_steps', playbook.open_playbook_steps,
			'pending_proposals', (
				select jsonb_agg(to_jsonb(p)) from (
					select kind, activity_id, what, to_phase, due_on from proposal p
					where p.deal_id = h.resolved_deal_id and p.status = 'pending'
						and proposal_partner_can_route(p, ${owner}::uuid)
					order by p.created_at desc, p.id limit 10
				) p
			),
			'handled_playbook_steps', (
				select jsonb_agg(todo_key) from (
					select todo_key from doc_handled_playbook_step
					where deal_id = h.resolved_deal_id and owner_user_id = ${owner} and undone_at is null
					order by handled_at desc, id limit 15
				) handled
			),
			'handled_deal_facts', (
				select jsonb_agg(distinct field_name order by field_name) from doc_handled_deal_fact fact
				where deal_id = h.resolved_deal_id and owner_user_id = ${owner} and doc_handled_deal_fact_state(fact) = 'applied'
			),
			'missing_deal_facts', facts.missing_deal_facts, 'deal_fact_options', facts.deal_fact_options,
			'document_excerpt', left(document.text, 4000), 'document_excerpt_truncated', length(document.text) > 4000,
			'upcoming_critical_dates', dates.critical_dates, 'recent_activities', recent.activities
		)) as context
		from holding h left join collector c on true
		left join lateral (
			select a.id, a.summary, a.happened_at, author.name as author_name from activity a
			left join party author on author.id = coalesce(a.changed_for_user_id, a.changed_by_user_id)
			where ${noteTriage} and a.id = ${activityId} and ${owner}::uuid in (a.changed_for_user_id, a.changed_by_user_id)
		) n on true
		left join lateral (
			select jsonb_agg(jsonb_build_object('next_step_id', s.id, 'what', s.what, 'due_on', s.due_on)
				order by s.due_on nulls last, s.id) as open_steps
			from (
				select * from next_step s
				where s.deal_id = h.resolved_deal_id and ${isOpenOrdinaryStep("s")}
				order by s.due_on nulls last, s.id limit 10
			) s
		) steps on true
		left join lateral (
			select jsonb_agg(jsonb_build_object('todo_key', s.todo_key, 'phase', s.phase, 'label', s.label)
				order by s.phase_order, s.position, s.todo_key) as open_playbook_steps
			from (
				select ws.todo_key, ws.phase, ws.label, ws.position,
					array_position(array['pending', 'research', 'site_selection', 'negotiation', 'legal',
						'due_diligence', 'closing', 'closed'], ws.phase) as phase_order
				from workflow_steps_for_deal(h.resolved_deal_id) ws
				left join deal_todo_progress p on (p.deal_id, p.todo_key) = (h.resolved_deal_id, ws.todo_key)
				where h.resolved_deal_id is not null and (${activityId}::uuid is null or h.deal_id is not null)
					and p.completed_at is null and p.skip_reason is null
				order by phase_order, ws.position, ws.todo_key limit 15
			) s
		) playbook on true
		left join lateral (
			select missing.facts as missing_deal_facts, jsonb_build_object(
				'kinds', case when missing.facts ? 'kind' then (
					select jsonb_agg(jsonb_build_object('slug', k.slug, 'label', k.label) order by k.label, k.slug)
					from deal_kind k) end,
				-- A renewal also names the lease it renews, which Doc cannot fill.
				'reasons', case when missing.facts ? 'reason' then (
					select jsonb_agg(jsonb_build_object('slug', r.slug, 'label', r.label) order by r.label, r.slug)
					from deal_reason r where r.slug <> 'renewal') end,
				'markets', case when missing.facts ? 'market_id' then (
					select jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name) order by m.name, m.id)
					from market m) end
			) as deal_fact_options
			from deal d cross join lateral (
				select jsonb_agg(f.field order by f.position) as facts
				from (values (1, 'kind', d.kind is null), (2, 'reason', d.reason is null),
					(3, 'market_id', d.market_id is null), (4, 'closed_value', d.closed_value is null)
				) f (position, field, missing)
				where f.missing
			) missing
			where d.id = h.resolved_deal_id and (${activityId}::uuid is null or h.deal_id is not null) and missing.facts is not null
		) facts on true
		left join lateral (${documentExcerpt}) document on true
		left join lateral (
			select jsonb_agg(jsonb_build_object('critical_date_id', cd.id, 'kind', cd.kind, 'due_on', cd.due_on)
				order by cd.due_on, cd.id) as critical_dates
			from (
				select * from critical_date cd where cd.deal_id = h.resolved_deal_id and cd.status = 'open'
				order by cd.due_on, cd.id limit 6
			) cd
		) dates on true
		left join lateral (
			select jsonb_agg(jsonb_build_object('activity_id', r.id, 'kind', r.kind, 'happened_at', r.happened_at,
				'summary', left(r.summary, 400)) order by r.happened_at, r.id) as activities
			from (
				select distinct on (happened_at, id) id, kind, happened_at, summary from linked
				where kind in ('email', 'call', 'meeting', 'note')
				order by happened_at desc, id desc limit 6
			) r
		) recent on true
		left join lateral (
			select left(l.summary, 2000) as summary from linked l
			where ${kind === "call_finished"} and l.id = ${activityId} and l.kind = 'call' limit 1
		) call on true
		left join lateral (
			select * from linked where kind in ('email', 'call', 'meeting')
			order by (id is not distinct from ${activityId}::uuid) desc,
				happened_at desc, id desc, deal_id, party_id, property_id limit 1
		) a on true
		left join lateral (
			select a.id, e.subject, e.sender, a.happened_at, e.conversation_id, ${writtenText("e")} as body
			from activity a join email e on e.activity_id = a.id
			join email_mailbox m on (m.activity_id, m.user_id) = (e.activity_id, ${owner}::uuid)
			where a.id in (select id from linked where kind = 'email' union select ${activityId}::uuid)
				and ${draftableEmail(owner)}
			order by (a.id is not distinct from ${activityId}::uuid) desc, a.happened_at desc, a.id desc limit 1
		) e on true
		left join lateral (
			select jsonb_agg(jsonb_build_object('activity_id', t.id, 'subject', t.subject, 'sender', t.sender,
				'happened_at', t.happened_at, 'excerpt', left(t.body, 800)) order by t.happened_at, t.id) as emails
			from (
				select a.id, te.subject, te.sender, a.happened_at, ${writtenText("te")} as body
				from email te join activity a on a.id = te.activity_id
				join email_mailbox m on (m.activity_id, m.user_id) = (te.activity_id, ${owner}::uuid)
				where te.conversation_id = e.conversation_id and te.activity_id <> e.id
					and (h.resolved_deal_id is null or te.activity_id in (select id from linked where kind = 'email'))
				order by a.happened_at desc, a.id desc limit 5
			) t
		) thread on true
	`.execute(tx);
	return row?.context ?? {};
}

async function readClaimGuidance(
	tx: Tx,
	{
		latest_email_activity_id,
		deal_id,
		outreach_followup,
	}: DocWorkClaimPayload["context"],
) {
	if (outreach_followup) return readHouseProseGuidance(tx);
	const standing = await readDocStandingGuidance(tx);
	const topic = latest_email_activity_id
		? "email_reply"
		: deal_id && "deal_follow_up";
	if (!topic) return standing;
	const seen = new Set(standing.map(({ item_id }) => item_id));
	const { guidance } = await readTaskGuidance(tx, topic, deal_id);
	return [
		...standing,
		...guidance
			.filter(({ item_id }) => !seen.has(item_id))
			.map(({ item_id, version, kind, title, notes }) => ({
				item_id,
				version,
				kind,
				title,
				notes: notes ?? "",
			})),
	];
}

async function claimedContext(
	tx: Tx,
	owner: string,
	event: DocWorkClaimPayload["event"],
	outreach_followup: DocWorkClaimPayload["context"]["outreach_followup"],
): Promise<DocWorkClaimPayload["context"]> {
	if (event.kind === "weekly_call") return {};
	if (event.kind === "outreach_followup_draft") return { outreach_followup };
	const context = await readClaimContext(tx, owner, event);
	const source = sourceActivityId(event);
	if (!source || !context.deal_id) return context;
	return {
		...context,
		deal_contact_review: await readDealContactReview(
			tx,
			owner,
			source,
			context.deal_id,
		),
	};
}

export async function claimDocWork(
	tx: Tx,
	owner: string,
	runner: "mac" | "backup",
	paused = false,
	supportsWeekly = false,
	supportsOutreachFollowup = false,
	supportsFilings = true,
) {
	if (runner === "backup") return { error: "runner_not_allowed" } as const;
	const preferences = await readDocClaimPreferences(tx);
	if (
		paused ||
		preferences.some(
			(p) =>
				p.scope === "personal" &&
				p.key === "background_work" &&
				p.value === "paused",
		)
	)
		return { error: "kind_paused" } as const;
	let claim = await asJob(tx, () =>
		takeOldest(
			tx,
			owner,
			supportsWeekly,
			supportsOutreachFollowup,
			supportsFilings,
		),
	);
	let weeklySource: DocWorkClaimPayload["weekly_source"];
	let outreachFollowup:
		| DocWorkClaimPayload["context"]["outreach_followup"]
		| undefined;
	while (
		"claim_id" in claim &&
		(claim.event.kind === "weekly_call" ||
			claim.event.kind === "outreach_followup_draft")
	) {
		if (claim.event.kind === "weekly_call") {
			const found = await findClaimedWeeklySource(tx, owner, claim.claim_id);
			if (found) {
				weeklySource = found.source;
				break;
			}
		} else {
			const found = await readOutreachFollowupContext(
				tx,
				owner,
				claim.event.record_id,
			);
			if (found) {
				outreachFollowup = found;
				break;
			}
		}
		const retiredId = claim.work_id;
		await asJob(tx, () =>
			endAttempt(tx, retiredId, "nothing_to_do", {
				why_now: "source_unavailable",
			}),
		);
		claim = await asJob(tx, () =>
			takeOldest(
				tx,
				owner,
				supportsWeekly,
				supportsOutreachFollowup,
				supportsFilings,
			),
		);
	}
	if (!("claim_id" in claim)) return claim;
	const {
		rows: [brief],
	} = await sql<DocWorkClaimPayload["brief"]>`
		select id, on_date::text, body, sources, to_jsonb(built_at) as built_at from doc_brief
		where owner_user_id = ${owner} and on_date = knowledge_business_day()
	`.execute(tx);
	const context = await claimedContext(
		tx,
		owner,
		claim.event,
		outreachFollowup,
	);
	return docWorkClaimPayload.parse({
		...claim,
		context,
		brief: brief ?? null,
		signals: await recentWorkSignals(tx, claim.event.kind, {
			deal_id: context.deal_id,
			sender: context.latest_email_from,
		}),
		preferences,
		guidance: await readClaimGuidance(tx, context),
		tool_policy: {
			book: "read_only",
			proposals: "confirm_first",
			send: false,
			save: false,
		},
		...(weeklySource && { weekly_source: weeklySource }),
	});
}

type LiveClaim = {
	id: string;
	event_id: string;
	kind: DocEventKind;
	record_kind: string;
	record_id: string;
	stale_source: boolean;
	weekly_missing: boolean;
	over_limit: boolean;
	can_retry: boolean;
};
async function liveClaim(
	tx: Tx,
	owner: string,
	claimId: string,
	request: { spentCents: number } | { sourceVersion: string },
) {
	const stale =
		"sourceVersion" in request
			? sql`${request.sourceVersion} <> ${claimedVersion} or ${request.sourceVersion} <> ${sourceVersion()}`
			: sql`false`;
	const weeklyMissing = sql`e.kind = 'weekly_call' and not exists (
		select from weekly_call_input i
		where i.id = e.record_id and i.extraction_work_id = w.id
			and i.status = 'sealed' and i.expires_at > now()
	)`;
	const {
		rows: [claim],
	} = await sql<LiveClaim>`
		select w.id, e.id as event_id, e.kind, e.record_kind, e.record_id,
			(${stale}) as stale_source, (${weeklyMissing}) as weekly_missing,
			w.attempts < 3 and (w.expires_at is null or w.expires_at > now()) as can_retry,
			(now() >= uuid_extract_timestamp(w.claim_id) + make_interval(secs => w.run_ceiling_seconds)
				or greatest(w.spent_cents, ${"spentCents" in request ? request.spentCents : 0}::bigint) > w.spend_ceiling_cents) as over_limit
		from doc_work w join doc_event e on e.id = w.event_id and e.owner_user_id = w.owner_user_id
		where w.owner_user_id = ${owner} and w.claim_id = ${claimId} and w.state = 'working' and w.claim_until > now()
		for update of w
	`.execute(tx);
	return claim;
}

async function endAttempt(
	tx: Tx,
	id: string,
	state: Extract<DocWorkState, "ready" | "queued" | "failed" | "nothing_to_do">,
	result: {
		title?: string;
		why_now?: string | undefined;
		failure?: string;
		failure_detail?: string | undefined;
	} = {},
) {
	const failed =
		result.failure === undefined
			? undefined
			: docWorkFailure(result.failure, result.failure_detail);
	await sql`
		update doc_work set state = ${state}, claim_id = null, claim_until = null,
			finished_at = ${state === "queued" ? null : sql`now()`}, title = ${result.title ?? null},
			why_now = ${result.why_now ?? null}, failure = ${failed?.failure ?? null},
			failure_detail = ${failed?.failure_detail ?? null}
		where id = ${id} and state = 'working'
	`.execute(tx);
}

export function renewDocWork(
	tx: Tx,
	owner: string,
	claimId: string,
	spentCents: number,
) {
	return asJob(tx, async () => {
		const claim = await liveClaim(tx, owner, claimId, { spentCents });
		if (!claim) return { error: "claim_lost" };
		if (claim.weekly_missing) {
			await endAttempt(tx, claim.id, "nothing_to_do", {
				why_now: "source_unavailable",
			});
			return { error: "claim_lost" };
		}
		if (claim.over_limit) {
			await endAttempt(tx, claim.id, "failed", { failure: "ceiling" });
			return { error: "ceiling_reached" };
		}
		const {
			rows: [renewed],
		} = await sql<{ claim_until: string }>`
			update doc_work set claim_until = now() + interval '60 seconds', renewed_at = now(),
				spent_cents = greatest(spent_cents, ${spentCents})
			where claim_id = ${claimId} and owner_user_id = ${owner}
			returning to_jsonb(claim_until) as claim_until
		`.execute(tx);
		return renewed;
	});
}

async function propose(
	tx: Tx,
	owner: string,
	work: string,
	p: z.infer<typeof docWorkProposal>,
) {
	const {
		rows: [source],
	} = await sql<{ kind: string }>`
		select a.kind from activity a join activity_about link on link.activity_id = a.id
		where a.id = ${p.activity_id} and (
			link.deal_id = ${p.deal_id ?? null} or link.party_id = ${p.party_id ?? null} or link.property_id = ${p.property_id ?? null}
		) and ${ownedActivity(
			owner,
			sql`exists (
			select from doc_work w join doc_event e on e.id = w.event_id and e.owner_user_id = w.owner_user_id
			where w.id = ${work} and w.owner_user_id = ${owner}
				and e.kind = 'call_finished' and e.record_kind = 'activity' and e.record_id = a.id
		)`,
		)}
		limit 1
	`.execute(tx);
	if (!source) return false;
	let from: string | null = null;
	if (p.kind === "phase_move") {
		if (!p.deal_id || !p.to_phase) return false;
		const deal = await dealNow(tx, p.deal_id);
		from = deal.phase;
		if (phaseMove(from, deal.kind, p.evidence) !== p.to_phase) return false;
	}
	const row = await tx
		.insertInto("proposal")
		.values({
			...p,
			activity_kind: source.kind,
			ball_user_id: owner,
			owner_party_id: p.kind === "next_step" ? owner : null,
			from_phase: from,
			proposed_by_job: job,
			doc_work_id: work,
			changed_at: sql<string>`now()`,
		})
		.onConflict((c) => c.doNothing())
		.returning("ball_user_id")
		.executeTakeFirst();
	return row?.ball_user_id === owner;
}

async function draftReply(
	tx: Tx,
	owner: string,
	work: string,
	d: z.infer<typeof docWorkDraft>,
) {
	const conversation = await lockDraftConversation(tx, {
		activity_id: d.email_activity_id,
		owner_user_id: owner,
	});
	const {
		rows: [draft],
	} = await sql<{ id: string }>`
		insert into reply_draft (email_activity_id, owner_user_id, proposed_by_job, doc_work_id, evidence, subject, body)
		select e.activity_id, m.user_id, 'doc_work', ${work}, ${d.evidence}, ${d.subject}, ${d.body}
		from email e join email_mailbox m using (activity_id)
		where e.activity_id = ${d.email_activity_id} and m.user_id = ${owner} and ${draftableEmail(owner)}
			and ${replyableSender("e.sender")}
		on conflict do nothing returning id
	`.execute(tx);
	if (!draft) return false;
	const evidence = await replyEvidence(tx, draft.id);
	if (!evidence.source_visible) return false;
	await tx
		.insertInto("reply_draft_review_basis")
		.values({
			draft_id: draft.id,
			review_activity_id: evidence.activity_id,
			review_happened_at: evidence.happened_at,
		})
		.execute();
	if (conversation) await dismissOlderDrafts(tx, owner, conversation);
	return true;
}

async function dealInEventContext(
	tx: Tx,
	owner: string,
	claim: LiveClaim,
	dealId: string,
) {
	const sharedCall = sql`${claim.kind === "call_finished"} and a.id = ${claim.record_id}::uuid`;
	const {
		rows: [direct],
	} = await sql<{ allowed: boolean }>`
		select exists (
			select from deal d where d.id = ${dealId}::uuid and (
				(${claim.record_kind} = 'deal' and ${claim.record_id}::uuid = d.id)
				or (${claim.record_kind} = 'critical_date' and exists (
					select from critical_date cd where cd.id = ${claim.record_id}::uuid and cd.deal_id = d.id
				))
				or (${claim.record_kind} = 'document' and exists (
					select from document f where f.id = ${claim.record_id}::uuid and f.deal_id = d.id
				))
				or (${claim.record_kind} = 'portal_upload' and exists (
					select from portal_upload u where u.id = ${claim.record_id}::uuid and u.deal_id = d.id
				))
				or (${claim.record_kind} in ('activity', 'email') and exists (
					select from activity a join activity_about link on link.activity_id = a.id
					where a.id = ${claim.record_id}::uuid and link.deal_id = d.id
						and ${ownedActivity(owner, sharedCall)}
				))
			)
		) as allowed
	`.execute(tx);
	if (direct?.allowed) return true;
	if (!["party", "marketing_inquiry", "candidate"].includes(claim.record_kind))
		return false;
	return (await claimDeal(tx, owner, claim)) === dealId;
}

// A filing change after the claim can move the source email to another deal than the one Doc was given.
async function claimDeal(tx: Tx, owner: string, claim: LiveClaim) {
	const {
		rows: [refiled],
	} = await sql<{ changed: boolean }>`
		select exists (
			select from doc_work w join change c on c.changed_at >= ${claimedAt}
			where w.id = ${claim.id} and c.table_name = 'activity_about'
				and c.record->>'activity_id' = ${sourceActivityId(claim)}
		) as changed
	`.execute(tx);
	if (refiled?.changed) return undefined;
	return (
		await readClaimContext(tx, owner, {
			event_id: claim.event_id,
			kind: claim.kind,
			record_kind: claim.record_kind,
			record_id: claim.record_id,
			source_version: "",
			detected_at: "",
			expires_at: null,
		})
	).deal_id;
}

// Doc's own acts are unattended doc_work saves, not saves for the partner.
async function unattended<T>(tx: Tx, owner: string, save: () => Promise<T>) {
	await sql`select set_config('engine.user_id', '', true)`.execute(tx);
	const saved = await save();
	await sql`select set_config('engine.user_id', ${owner}, true)`.execute(tx);
	return saved;
}

const sourceActivityId = (
	claim: Pick<LiveClaim, "record_kind" | "record_id">,
) =>
	["activity", "email"].includes(claim.record_kind) ? claim.record_id : null;

async function completePlaybookStep(
	tx: Tx,
	owner: string,
	claim: LiveClaim,
	completion: z.infer<typeof docWorkPlaybookCompletion>,
) {
	const dealId = completion.deal_id.toLowerCase();
	if (!(await dealInEventContext(tx, owner, claim, dealId))) return false;
	const {
		rows: [saved],
	} = await unattended(tx, owner, () =>
		sql<{
			status:
				| "saved"
				| "skipped_preserved"
				| "partner_preserved"
				| "completion_preserved";
			completed: boolean;
			completed_at: string;
		}>`
		with stamp as materialized (select clock_timestamp() as at)
		select r.status, r.completed, s.at::text as completed_at
		from stamp s, next.write_auto_deal_todo_result(
			${dealId}::uuid, ${completion.todo_key}, ${completion.summary}, ${completion.detail}, s.at
		) r
		limit 1
	`.execute(tx),
	);
	if (!saved) return false;
	if (saved.status !== "saved" || !saved.completed) return true;
	await sql`
		insert into doc_handled_playbook_step
			(doc_work_id, owner_user_id, deal_id, todo_key, completed_at, result_summary, result_detail, source_activity_id)
		values (${claim.id}::uuid, ${owner}::uuid, ${dealId}::uuid, ${completion.todo_key},
			${saved.completed_at}::timestamptz, ${completion.summary}, ${completion.detail}, ${sourceActivityId(claim)}::uuid)
		on conflict (doc_work_id, deal_id, todo_key) do nothing
	`.execute(tx);
	return true;
}

type DealFactWrite =
	| { status: "saved"; filled_value: string; display_value: string }
	| { status: "preserved"; filled_value: null; display_value: null };

// Doc saw missing facts only for the claim's own deal, never another deal the email names.
async function fillDealFact(
	tx: Tx,
	owner: string,
	claim: LiveClaim,
	contextDealId: string | undefined,
	fill: z.infer<typeof docWorkDealFactFill>,
) {
	const dealId = fill.deal_id.toLowerCase();
	if (dealId !== contextDealId) return false;
	const {
		rows: [saved],
	} = await unattended(tx, owner, () =>
		sql<DealFactWrite>`
			select status, filled_value, display_value
			from next.write_auto_deal_fact(${dealId}::uuid, ${fill.field}, ${fill.value})
			limit 1
		`.execute(tx),
	);
	if (!saved) return false;
	if (saved.status === "preserved") return true;
	await sql`
		insert into doc_handled_deal_fact
			(doc_work_id, owner_user_id, deal_id, field_name, filled_value, display_value, evidence_summary, source_activity_id)
		values (${claim.id}::uuid, ${owner}::uuid, ${dealId}::uuid, ${fill.field}, ${saved.filled_value},
			${saved.display_value}, ${fill.evidence}, ${sourceActivityId(claim)}::uuid)
		on conflict (doc_work_id, deal_id, field_name) do nothing
	`.execute(tx);
	return true;
}

const keepDocActs = async (
	tx: Tx,
	owner: string,
	claim: LiveClaim,
	{
		playbook_completions = [],
		deal_fact_fills = [],
		deal_contacts = [],
	}: {
		playbook_completions?: unknown[] | undefined;
		deal_fact_fills?: unknown[] | undefined;
		deal_contacts?: unknown[] | undefined;
	},
) => {
	const source = sourceActivityId(claim);
	if (source && deal_contacts.length) await lockSourceEmail(tx, source);
	const contextDealId =
		deal_fact_fills.length ||
		deal_contacts.length ||
		(claim.kind === "email_filed" && playbook_completions.length)
			? await claimDeal(tx, owner, claim)
			: undefined;
	return [
		// First, because every other contact save takes the name and address locks before a deal.
		...(await keepValid(
			tx,
			"deal_contact",
			deal_contacts,
			3,
			docWorkDealContact,
			async (contact) =>
				source !== null &&
				contextDealId !== undefined &&
				proposedRoles(deal_contacts, contact.email) === 1 &&
				linkDealContact(
					tx,
					{ id: claim.id, owner, source, deal: contextDealId },
					contact,
					(save) => unattended(tx, owner, save),
				),
		)),
		...(await keepValid(
			tx,
			"playbook_completion",
			playbook_completions,
			5,
			docWorkPlaybookCompletion,
			async (c) =>
				(claim.kind !== "email_filed" ||
					c.deal_id.toLowerCase() === contextDealId) &&
				completePlaybookStep(tx, owner, claim, c),
		)),
		...(await keepValid(
			tx,
			"deal_fact_fill",
			deal_fact_fills,
			4,
			docWorkDealFactFill,
			(f) => fillDealFact(tx, owner, claim, contextDealId, f),
		)),
	];
};

async function keepPart(tx: Tx, save: () => Promise<boolean>) {
	await sql`savepoint work_part`.execute(tx);
	let accepted = false;
	try {
		accepted = await save();
	} catch (error) {
		if (!/^(22|23)/.test(sqlState(error) ?? "")) throw error;
	}
	if (!accepted) await sql`rollback to savepoint work_part`.execute(tx);
	await sql`release savepoint work_part`.execute(tx);
	return accepted;
}

async function keepValid<T>(
	tx: Tx,
	kind: string,
	parts: unknown[],
	limit: number,
	shape: z.ZodType<T>,
	save: (part: T) => Promise<boolean>,
) {
	const dropped: string[] = [];
	let kept = 0;
	for (const [index, part] of parts.entries()) {
		const parsed = shape.safeParse(part);
		if (kept === limit) dropped.push(`${kind}[${index}]: limit`);
		else if (!parsed.success || !(await keepPart(tx, () => save(parsed.data))))
			dropped.push(`${kind}[${index}]: invalid_result`);
		else kept++;
	}
	return dropped;
}

async function finishOutreachFollowup(
	tx: Tx,
	owner: string,
	claim: LiveClaim,
	ordinary: DocWorkFinishPayload,
) {
	const { id: work_id } = claim;
	if (ordinary.outcome === "failed") {
		await endAttempt(tx, work_id, "failed", ordinary);
		return { work_id, state: "failed", dropped: [] };
	}
	if (ordinary.outcome === "nothing_to_do") {
		await endAttempt(tx, work_id, "nothing_to_do", {
			why_now: ordinary.reason,
		});
		return { work_id, state: "nothing_to_do", dropped: [] };
	}
	if (!ordinary.outreach_followup) {
		await endAttempt(tx, work_id, "failed", { failure: "invalid_result" });
		return {
			work_id,
			state: "failed",
			dropped: ["outreach_followup: missing"],
		};
	}
	const saved = await saveOutreachFollowupDraft(
		tx,
		owner,
		claim.record_id,
		ordinary.outreach_followup,
	);
	if (saved.status !== "saved") {
		await endAttempt(tx, work_id, "nothing_to_do", {
			why_now: "source_unavailable",
		});
		return {
			work_id,
			state: "nothing_to_do",
			outcome: "skipped",
			dropped: [`outreach_followup: ${saved.status}`],
		};
	}
	await endAttempt(tx, work_id, "nothing_to_do", {
		title: ordinary.title,
		why_now: "outreach_followup_drafted",
	});
	return {
		work_id,
		state: "nothing_to_do",
		outcome: "drafted",
		send_id: saved.id,
		body_sha256: saved.body_sha256,
		personalized_at: saved.personalized_at,
		dropped: [],
	};
}

async function finishAttempt(
	tx: Tx,
	owner: string,
	claim: LiveClaim,
	payload: DocWorkFinishInput,
	staleBefore: boolean,
) {
	const { id: work_id } = claim;
	if (claim.over_limit) {
		await endAttempt(tx, work_id, "failed", { failure: "ceiling" });
		return { work_id, error: "ceiling_reached" };
	}
	if (claim.stale_source) {
		if (claim.can_retry && !staleBefore)
			await endAttempt(tx, work_id, "queued");
		else await endAttempt(tx, work_id, "failed", { failure: "stale_source" });
		return { work_id, error: "stale_source" };
	}
	if (claim.kind === "weekly_call") {
		const weekly = weeklyCallFinish.parse(payload);
		if (weekly.outcome === "failed") {
			await endAttempt(tx, work_id, "failed", { failure: weekly.failure });
			return {
				work_id,
				state: "failed",
				outcome: "failed",
				failure: weekly.failure,
				dropped: [],
			};
		}
		await endAttempt(tx, work_id, "nothing_to_do", {
			title: "Weekly call extracted",
			why_now: "extracted",
		});
		return {
			work_id,
			state: "nothing_to_do",
			outcome: "extracted",
			segment_count: weekly.segment_count,
			dropped: [],
		};
	}
	const ordinary = docWorkFinishPayload.parse(payload);
	if (claim.kind === "outreach_followup_draft")
		return finishOutreachFollowup(tx, owner, claim, ordinary);
	const state = ordinary.outcome;
	const dropped: string[] = [];
	switch (ordinary.outcome) {
		case "failed":
			await endAttempt(tx, work_id, state, ordinary);
			break;
		case "nothing_to_do":
			dropped.push(...(await keepDocActs(tx, owner, claim, ordinary)));
			await endAttempt(tx, work_id, state, { why_now: ordinary.reason });
			break;
		case "ready": {
			const { title, why_now, proposals, drafts } = ordinary;
			dropped.push(
				...(await keepValid(
					tx,
					"proposal",
					proposals,
					3,
					docWorkProposal,
					(p) => propose(tx, owner, work_id, p),
				)),
				...(await keepValid(tx, "draft", drafts, 2, docWorkDraft, (d) =>
					draftReply(tx, owner, work_id, d),
				)),
				...(await keepDocActs(tx, owner, claim, ordinary)),
			);
			await endAttempt(tx, work_id, state, { title, why_now });
		}
	}
	return {
		work_id,
		state,
		dropped,
		...(state === "ready" && { source_version: ordinary.source_version }),
	};
}

export async function finishDocWork(
	tx: Tx,
	owner: string,
	claimId: string,
	payload: DocWorkFinishInput,
) {
	const claim = await asJob(tx, () =>
		liveClaim(tx, owner, claimId, { sourceVersion: payload.source_version }),
	);
	if (!claim) {
		const prior = await tx
			.selectFrom("save_receipt")
			.select("answer")
			.where("idempotency_key", "=", claimId)
			.where("verb", "=", finishVerb)
			.where("knowledge_user_id", "=", owner)
			.executeTakeFirst();
		return prior?.answer ?? { error: "claim_lost" };
	}
	if (claim.weekly_missing) {
		await asJob(tx, () =>
			endAttempt(tx, claim.id, "nothing_to_do", {
				why_now: "source_unavailable",
			}),
		);
		return { error: "claim_lost" };
	}
	if (
		claim.kind === "weekly_call"
			? !weeklyCallFinish.safeParse(payload).success
			: !docWorkFinishPayload.safeParse(payload).success
	) {
		return { error: "invalid_result" as const };
	}
	if (claim.kind === "outreach_followup_draft") {
		const parsed = docWorkFinishPayload.parse(payload);
		if (parsed.outcome === "ready") {
			if (!parsed.outreach_followup)
				return { error: "invalid_result" as const };
			const partner = await partnerName(tx, owner);
			if (!validateOutreachDraft(parsed.outreach_followup, partner).ok)
				return { error: "invalid_result" as const };
		}
	}
	const staleBefore =
		claim.stale_source &&
		Boolean(
			await tx
				.selectFrom("save_receipt")
				.select("idempotency_key")
				.where("knowledge_user_id", "=", owner)
				.where("verb", "=", finishVerb)
				.where(
					sql<boolean>`answer->>'work_id'=${claim.id} and answer->>'error'='stale_source'`,
				)
				.executeTakeFirst(),
		);
	return saveNextChange(
		tx,
		{
			stamp: { job },
			verb: finishVerb,
			args: { idempotency_key: claimId, owner, work_id: claim.id },
			partnerReceipt: true,
		},
		() =>
			asJob(tx, () => finishAttempt(tx, owner, claim, payload, staleBefore)),
	);
}

export async function listWork(tx: Tx, includeWeekly = false) {
	const { rows } = await sql<DocWorkItem & { mac_recent: boolean }>`
		with mine as (
			select w.id, w.event_id, w.owner_user_id, w.created_at, w.claim_id, w.attempts, w.title, w.why_now, w.failure, w.finished_at,
				case when state = 'working' and claim_until <= now() then ${lapseState} else state end as current_state
			from doc_work w where owner_user_id = knowledge_partner() and state in ('working','queued','ready','failed')
				and not (state = 'queued' and expires_at is not null and expires_at <= now())
				and not (state = 'failed' and least(coalesce(finished_at, created_at) + interval '48 hours', expires_at) <= now())
		), work as materialized (
			select w.*, e.kind, e.record_kind, e.record_id, e.detected_at, e.expires_at, e.source_version
			from mine w join (${eventFacts}) e using (event_id, owner_user_id)
			where w.current_state <> 'expired'
				${includeWeekly ? sql`` : sql`and e.kind not in ('weekly_call', 'weekly_update', 'outreach_followup_draft')`}
		), change_keys as materialized (
			select e.id, source.table_name, source.record,
				case when e.current_state = 'queued' then 'infinity'::timestamptz
					else coalesce(uuid_extract_timestamp(e.claim_id), e.finished_at, now()) end as cutoff
			from work e
			cross join lateral ${sourceChangeKeys}
			where e.attempts > 0 and source.table_name is not null
				and e.record_kind not in ('portal_upload', 'lead_radar_source', 'territory_radar_source', 'weekly_call_input')
		), history as materialized (
			-- RLS can keep the record comparison out of the index condition. Read each audit table's history once.
			select c.table_name, c.record, c.id, c.changed_at from change c
			where c.table_name = any(array(select distinct table_name from change_keys))
		), versions as (
			select k.id, max(c.id)::text as version from change_keys k
			join history c using (table_name, record)
			where c.changed_at <= k.cutoff
			group by k.id
		), proposals as (
			select p.doc_work_id, array_agg(p.id order by p.id) as ids
			from proposal p join work w on w.id = p.doc_work_id and w.owner_user_id = p.ball_user_id
			where p.status = 'pending'
			group by p.doc_work_id
		), drafts as (
			select d.doc_work_id, array_agg(d.id order by d.id) as ids
			from reply_draft d join work w on w.id = d.doc_work_id and w.owner_user_id = d.owner_user_id
			group by d.doc_work_id
		)
		select e.event_id, e.kind, e.record_kind, e.record_id, e.detected_at, e.expires_at,
			case when e.attempts > 0 then ${versionForSource(sql.ref("v.version"))} else e.source_version end as source_version,
			e.id, e.current_state as state, to_jsonb(e.created_at) as created_at, e.attempts, e.title, e.why_now,
			case when e.current_state = 'failed' then coalesce(e.failure, 'lapsed_three_attempts') end as failure,
			to_jsonb(e.finished_at) as finished_at,
			coalesce(p.ids, '{}'::uuid[]) as proposal_ids, coalesce(d.ids, '{}'::uuid[]) as draft_ids,
			exists(select from doc_link where owner_user_id = knowledge_partner() and last_seen_at > now() - interval '2 minutes') as mac_recent
		from work e left join versions v on v.id = e.id
		left join proposals p on p.doc_work_id = e.id
		left join drafts d on d.doc_work_id = e.id
		order by e.created_at, e.id
	`.execute(tx);
	const items = rows.map(({ mac_recent, ...item }) => item);
	const waiting = rows[0]?.mac_recent
		? []
		: items.filter((item) => item.state === "queued");
	const failed_items = items.filter((item) => item.state === "failed");
	const schema = includeWeekly ? docWorkListWithWeekly : docWorkList;
	return schema.parse({
		items,
		strip: {
			working_count: items.filter((item) => item.state === "working").length,
			waiting_count: waiting.length,
			waiting_since: waiting[0]?.created_at ?? null,
			failed_count: failed_items.length,
			failed_items,
		} satisfies DocWorkStripStatus,
	});
}

async function retryDocWork(tx: Tx, id: string) {
	const { owner } = await tx
		.selectNoFrom(ACTING_USER.as("owner"))
		.executeTakeFirstOrThrow();
	return asJob(tx, async () => {
		await reclaim(tx, owner);
		const {
			rows: [item],
		} = await sql<{ id: string; state: "queued" }>`
			update doc_work set state = 'queued', attempts = 0, failure = null, failure_detail = null, finished_at = null,
				spent_cents = 0, runner = null, renewed_at = null
			where id = ${id} and owner_user_id = ${owner} and state = 'failed'
				and (expires_at is null or expires_at > now())
			returning id, state
		`.execute(tx);
		if (!item) throw new SaveRefusal(new Refusal(404, "not_found"));
		return item;
	});
}

export const docWorkRoutes = new Hono<NextSaveEnv>()
	.get("/work", (c) => {
		c.header("Cache-Control", "private, no-store");
		c.header("Vary", "Accept");
		const includeWeekly = acceptsWeeklyDocWork(c.req.header("Accept"));
		return answerStampedRead(c, (tx) => listWork(tx, includeWeekly), {
			headers: includeWeekly
				? { "Content-Type": docWorkWeeklyMediaType }
				: undefined,
		});
	})
	.post("/work/:id/retry", (c) =>
		answerNextSave<DocWorkRetryRequest & { id: string }>(
			c,
			"doc-work-retry",
			(body) => {
				const parsed = docWorkRetryRequest
					.extend({ id: z.uuid() })
					.safeParse({ ...body, id: c.req.param("id") });
				return parsed.success
					? parsed.data
					: new Refusal(400, "invalid_field_value");
			},
			(tx, r) => retryDocWork(tx, r.id),
			200,
			undefined,
			{ partnerReceipt: true },
		),
	);

async function authorizeDocLink<T>(
	c: Context<WriterEnv>,
	shape: z.ZodType<T>,
	run: (tx: Tx, owner: string, body: T) => Promise<unknown>,
	contentType = "application/json",
) {
	c.header("Cache-Control", "no-store");
	const credential = docLinkCredential(c);
	if (!credential) return c.json({ error: "unauthorized" }, 401);
	const body = shape.safeParse(await c.req.json().catch(() => null));
	if (!body.success) return c.json({ error: "invalid_result" }, 400);
	const connection = c.env.DATABASE_WRITER?.connectionString;
	if (!connection) return c.json({ error: "doc_link_unavailable" }, 503);
	const result = await withDocLink(connection, credential, (tx, owner) =>
		run(tx, owner, body.data),
	);
	if (!result) return c.json({ error: "unauthorized" }, 401);
	if (
		typeof result === "object" &&
		"error" in result &&
		result.error === "invalid_result"
	) {
		return c.json(result, 400, { "Content-Type": contentType });
	}
	return c.json(result, 200, { "Content-Type": contentType });
}

const renewRequest = z.strictObject({
	claim_id: z.uuid(),
	spent_cents: z.int().nonnegative(),
});
const finishRequest = z
	.looseObject({ claim_id: z.uuid() })
	.transform(({ claim_id, ...result }) => ({ claim_id, result }))
	.pipe(
		z.strictObject({
			claim_id: z.uuid(),
			result: z.union([docWorkFinishPayload, weeklyCallFinish]),
		}),
	);

const v1Context = z.object(docWorkV1Context.shape);
const v2Context = z.object(docWorkV2Context.shape);
const playbookContext = z.object(docWorkPlaybookContext.shape);
const factsContext = z.object(docWorkFactsContext.shape);
const proposalContext = z.object(docWorkProposalContext.shape);

export const docWorkLinkRoutes = new Hono<WriterEnv>()
	.onError((error, c) => {
		console.warn("Doc background work unavailable", failureKind(error));
		return c.json({ error: "doc_link_unavailable" }, 503);
	})
	.post("/claim", (c) => {
		const withContext = c.req.header("Accept") === docWorkClaimMediaType;
		const signalMatch =
			c.req.header(docWorkSignalMatchHeader) === docWorkSignalMatchVersion;
		const v2ContextRequested =
			withContext &&
			c.req.header(docWorkContextHeader) === docWorkContextVersion;
		const playbookRequested =
			v2ContextRequested &&
			c.req.header(docWorkPlaybookContextHeader) ===
				docWorkPlaybookContextVersion;
		const fullContext =
			playbookRequested &&
			c.req.header(docWorkDealFactsContextHeader) ===
				docWorkDealFactsContextVersion;
		const proposalsRequested =
			fullContext && c.req.header(docWorkProposalContextHeader) === "1";
		const contactsRequested =
			proposalsRequested &&
			c.req.header(docWorkDealContactsContextHeader) ===
				docWorkDealContactsContextVersion;
		return authorizeDocLink(
			c,
			docWorkClaimRequest,
			async (tx, owner, r) => {
				const claim = await claimDocWork(
					tx,
					owner,
					r.runner,
					r.paused,
					withContext && r.supports.includes("weekly_call"),
					v2ContextRequested && r.supports.includes("outreach_followup_draft"),
					proposalsRequested,
				);
				if (!("claim_id" in claim)) return claim;
				// Older installed links use strict claim schemas.
				const known = signalMatch
					? claim
					: {
							...claim,
							signals: claim.signals.map(
								({ match: _match, ...signal }) => signal,
							),
						};
				if (contactsRequested) return known;
				if (proposalsRequested)
					return { ...known, context: proposalContext.parse(claim.context) };
				if (fullContext)
					return { ...known, context: factsContext.parse(claim.context) };
				if (playbookRequested)
					return { ...known, context: playbookContext.parse(claim.context) };
				if (v2ContextRequested)
					return { ...known, context: v2Context.parse(claim.context) };
				const { context, ...legacy } = known;
				return withContext
					? { ...legacy, context: v1Context.parse(context) }
					: legacy;
			},
			withContext ? docWorkClaimMediaType : undefined,
		);
	})
	.post("/renew", (c) =>
		authorizeDocLink(c, renewRequest, (tx, owner, r) =>
			renewDocWork(tx, owner, r.claim_id, r.spent_cents),
		),
	)
	.post("/finish", (c) =>
		authorizeDocLink(c, finishRequest, (tx, owner, { claim_id, result }) =>
			finishDocWork(tx, owner, claim_id, result),
		),
	);
