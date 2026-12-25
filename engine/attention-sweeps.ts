import { type RawBuilder, sql, type Transaction } from "kysely";
import { openDealExists } from "./deals/next-read.ts";
import {
	decisionPosition,
	decisionSource,
	repliedFromOutlook,
	sourceInMailbox,
} from "./home-email-thread.ts";
import {
	dateReminderRef,
	homeUpdateDealEligible,
} from "./home-inbox-reviews-updates.ts";
import { nextTransaction, setNextReadViewer } from "./next-connection.ts";
import type { DB } from "./next-database.d.ts";
import {
	askedProposalCurrent,
	pendingProposalReviewEligible,
} from "./proposal-review-eligibility.ts";
import { partyMapUrl } from "./relationships/party-link.ts";
import { searchableLead } from "./search/records.ts";
import { partnerAnsweredAfter } from "./superseded-prompts.ts";

export const defaultSweepTimes = ["08:00", "12:30", "16:30"];
export type AttentionTier = 1 | 2;

type ReleaseSource = {
	kind: "proposal" | "reply_draft" | "home_update";
	id: string;
	tier: AttentionTier;
};

export function lockAttentionPreferences(tx: Transaction<DB>, partner: string) {
	return sql`select pg_advisory_xact_lock(hashtextextended('user_preference:' || ${partner}, 0))`.execute(
		tx,
	);
}

async function nextAttentionSweepAt(
	tx: Transaction<DB>,
	partner: string,
	at: Date,
) {
	await lockAttentionPreferences(tx, partner);
	const {
		rows: [window],
	} = await sql<{ held: boolean; window_at: string | null }>`
		select held,
			case when held then next_attention_sweep(${partner}::uuid, ${at.toISOString()}::timestamptz)::text end as window_at
		from (
			select coalesce((select sweep_holds_enabled from user_preference where user_id = ${partner}::uuid), false) as held
		) preference
	`.execute(tx);
	if (!window?.held) return null;
	if (!window.window_at) throw new Error("Attention sweep window unavailable");
	return new Date(window.window_at).toISOString();
}

export async function assignAttentionRelease(
	tx: Transaction<DB>,
	partner: string,
	source: ReleaseSource,
	at: Date,
) {
	const release =
		source.tier === 2 && source.kind !== "home_update"
			? await nextAttentionSweepAt(tx, partner, at)
			: null;
	const unseenWhenImmediate =
		release === null && source.tier === 2 && source.kind !== "home_update";
	const {
		rows: [stamp],
	} = await sql<{ job: string | null }>`
		select nullif(current_setting('engine.job', true), '') as job
	`.execute(tx);
	const producerJob = stamp?.job;
	if (producerJob && producerJob !== "morning_digest") {
		// Stage 0 grants cross-partner assignment writes to the digest job.
		await sql`select set_config('engine.job', 'morning_digest', true)`.execute(
			tx,
		);
	}
	await sql`
		insert into attention_release_assignment (
			recipient_id, source_kind, source_id, tier, release_at, unseen_when_immediate
		)
		values (
			${partner}::uuid, ${source.kind}, ${source.id}::uuid, ${source.tier},
			${release}::timestamptz, ${unseenWhenImmediate}
		)
		on conflict (recipient_id, source_kind, source_id) do nothing
	`.execute(tx);
	if (producerJob && producerJob !== "morning_digest") {
		await sql`select set_config('engine.job', ${producerJob}, true)`.execute(
			tx,
		);
	}
}

export async function assignProposalRelease(
	tx: Transaction<DB>,
	proposal: { id: string; ball_user_id: string | null; created_at: string },
) {
	if (!proposal.ball_user_id) return;
	await assignAttentionRelease(
		tx,
		proposal.ball_user_id,
		{ kind: "proposal", id: proposal.id, tier: 2 },
		new Date(proposal.created_at),
	);
}

export function attentionQuietAt(clock: RawBuilder<unknown>) {
	return sql`(p.quiet_from is not null and case
		when p.quiet_from < p.quiet_until then ${clock} >= p.quiet_from and ${clock} < p.quiet_until
		else ${clock} >= p.quiet_from or ${clock} < p.quiet_until
	end)`;
}

// Run as the Doc owner so the job cannot classify or inspect another partner's source.
export async function stageDocPushEvents(
	tx: Transaction<DB>,
	partner: string,
	at: Date,
	{ locked = false }: { locked?: boolean } = {},
) {
	if (!locked) await lockAttentionPreferences(tx, partner);
	await sql`
		with pending as (
			select e.event_key, p.quiet_from, p.quiet_until,
				coalesce(p.time_zone::text, 'America/Chicago') as zone,
				coalesce(p.sweep_times[1], time '08:00') as morning,
				local.stamped_at,
				coalesce(${attentionQuietAt(sql`local.stamped_at::time`)}, false) as accrued_quiet
			from doc_skill_push_event e join home_update u using (user_id, event_key)
			left join user_preference p on p.user_id = e.user_id
			cross join lateral (
				select u.created_at at time zone coalesce(p.time_zone::text, 'America/Chicago') as stamped_at
			) local
			where e.user_id = ${partner}::uuid and e.reserved_at is null
				and not e.sweep_exempt and e.sweep_window_at is null
				and u.created_at <= ${at.toISOString()}::timestamptz
		), quiet_interval as (
			select *,
				(stamped_at::date + (stamped_at::time >= quiet_until)::int + quiet_until)
					at time zone zone as quiet_end_at,
				(stamped_at::date - (quiet_from > quiet_until and stamped_at::time < quiet_until)::int + quiet_from)
					at time zone zone as quiet_start_at
			from pending
		), morning as (
			select *, case when accrued_quiet then
				case when first_window < quiet_start_at then attention_sweep_window(central_day + 1, morning)
					else first_window end
			end as window_at
			from quiet_interval
			cross join lateral (select (quiet_end_at at time zone 'America/Chicago')::date as central_day) day
			cross join lateral (select attention_sweep_window(central_day, morning) as first_window) first
		)
		update doc_skill_push_event e set
			sweep_exempt = not g.accrued_quiet,
			sweep_window_at = g.window_at,
			sweep_deliver_after = case when g.window_at is not null then greatest(g.window_at, g.quiet_end_at) end
		from morning g
		where e.user_id = ${partner}::uuid and e.event_key = g.event_key and e.reserved_at is null
			and not e.sweep_exempt and e.sweep_window_at is null
	`.execute(tx);
}

// Uses owner-scoped Doc RLS and stable event keys, including a child claim that may have changed.
export function currentDocPushSource(tx: Transaction<DB>, at: string) {
	return sql`
		${attentionMarkAllows(sql.ref("u.user_id"), sql`'home_update'`, sql.ref("u.id"), sql`${at}::timestamptz`)}
		and (u.deal_id is null or ${openDealExists(tx, sql.ref("u.deal_id"), { activeOnly: true })})
		and (u.lead_id is null or exists (select from party_role r where r.party_id = u.lead_id and ${searchableLead}))
		and case when u.doc_child_job_id is not null then exists (
			select from doc_child_job j where j.id = u.doc_child_job_id
				and j.owner_user_id = u.user_id and j.claim_id = u.event_key
				and j.state = case u.kind when 'doc_skill_question' then 'needs_answer' else 'ready' end
		) else exists (
			select from doc_turn t join doc_skill_session s using (conversation_id, owner_user_id)
			where t.id = u.doc_turn_id and t.owner_user_id = u.user_id and t.state = 'answered'
				and t.answer ->> 'kind' = case u.kind when 'doc_skill_question' then 'clarification' else 'answer' end
				and (u.kind <> 'doc_skill_result' or jsonb_typeof(t.answer -> 'proposal') is distinct from 'object'
					or t.position = s.completed_position)
				and (u.kind <> 'doc_skill_question' or not exists (
					select from doc_turn newer where newer.conversation_id = t.conversation_id
						and newer.owner_user_id = t.owner_user_id and newer.position > t.position
						and newer.state <> 'cancelled'
				))
		) end`;
}

function attentionMarkAllows(
	partner: RawBuilder<unknown>,
	kind: RawBuilder<unknown>,
	id: RawBuilder<unknown>,
	at: RawBuilder<unknown>,
) {
	return sql`not exists (
		select from home_mark m where (m.user_id, m.item_kind, m.item_id) = (${partner}, ${kind}, ${id})
			and (m.disposition = 'dropped' or m.snoozed_until > ${at})
	)`;
}

export function attentionReleaseAllows(
	partner: string,
	kind: "proposal" | "reply_draft",
	id: RawBuilder<unknown>,
	at: string,
) {
	return sql`(not exists (
		select from attention_release_assignment a
		where (a.recipient_id, a.source_kind, a.source_id) = (${partner}::uuid, ${kind}, ${id})
			and a.release_at > ${at}::timestamptz
	)
	${
		kind === "proposal"
			? sql`or exists (
		select from partner_ask ask where ask.proposal_id = ${id}
			and ask.recipient_id = ${partner}::uuid and ask.resolved_at is null
	)`
			: sql``
	})`;
}

export function actionRequiredReplies(partner: string, at: string) {
	return sql`
		select r.id, r.revision
		from reply_draft r join reply_draft_release release
			on release.draft_id = r.id and release.approved_revision = r.revision
		where r.owner_user_id = ${partner}::uuid and r.created_at <= ${at}::timestamptz
			and ((r.status = 'approved' and release.review_required_at <= ${at}::timestamptz)
				or (r.status in ('approved', 'failed') and release.outcome = 'failed' and release.failed_at <= ${at}::timestamptz))
			and (${repliedFromOutlook}) is not true
			and ${sourceInMailbox(sql.ref("r.email_activity_id"), partner, { requireMailbox: true })}
			and ${attentionMarkAllows(sql.ref("r.owner_user_id"), sql`'reply_draft'`, sql.ref("r.id"), sql`${at}::timestamptz`)}
	`;
}

export type ReleasedAttentionItem = {
	source_kind:
		| ReleaseSource["kind"]
		| "partner_ask"
		| "doc_child_job"
		| "doc_note";
	open_url: string | null;
	proposal_id: string | null;
	routing_revision: string | null;
	source_id: string;
	item_id: string;
	tier: AttentionTier;
	release_at: string | null;
	created_at: string;
	unseen: boolean;
};

// Eligible work saved by the old Worker during pre-apply has no assignment and is already released.
export function releasedAttentionRows(
	tx: Transaction<DB>,
	partner: string,
	at: string,
	tier?: AttentionTier,
) {
	return sql<ReleasedAttentionItem>`
		with assignments as (
			select a.* from attention_release_assignment a
			where a.recipient_id = ${partner}::uuid
		), released as (
			-- Home shows only the newest copy of a decision, so a snoozed or asked one never releases the copy behind it.
			select 'proposal' as source_kind, pr.id as source_id, 'suggestion:' || pr.id as item_id, coalesce(pr.tier, 2) as tier,
				pr.release_at, pr.created_at,
				(pr.release_at is not null or coalesce(pr.unseen_when_immediate, false) or pr.tier is not distinct from 1) as unseen,
				'/api/engine/proposals/' || pr.id as open_url, pr.id as proposal_id, pr.routing_revision::text as routing_revision
			from (
				select pr.id, pr.deal_id, pr.created_at, r.ball_user_id, r.routing_revision, a.tier, a.release_at, a.unseen_when_immediate,
					${decisionPosition("pr", decisionSource("pr"))} as position
				from attention_proposal_routes() r
				join proposal pr on pr.id = r.proposal_id
				left join assignments a on a.source_kind = 'proposal' and pr.id = a.source_id
				where pr.status = 'pending' and pr.created_at <= ${at}::timestamptz
					and r.ball_user_id = ${partner}::uuid
					and (a.release_at is null or a.release_at <= ${at}::timestamptz)
					and (a.source_id is not null or pr.kind <> 'workflow_step')
					and ${pendingProposalReviewEligible("pr")}
			) pr
			where pr.position = 1
				and ${attentionMarkAllows(sql.ref("pr.ball_user_id"), sql`'proposal'`, sql.ref("pr.id"), sql`${at}::timestamptz`)}
				and (pr.deal_id is null or ${openDealExists(tx, sql.ref("pr.deal_id"), { activeOnly: true })})
				and not exists (
				select from partner_ask ask where ask.proposal_id = pr.id and ask.recipient_id = pr.ball_user_id
					and ask.resolved_at is null
			)
			union all
			select 'reply_draft', r.id, 'reply_draft:' || r.id, case
				when blocked.id is not null then 1 else 2 end,
				case when blocked.id is null then a.release_at end,
				r.created_at, (blocked.id is not null or a.release_at is not null or coalesce(a.unseen_when_immediate, false)), '/api/engine/home/cards/reply_draft:' || r.id, null, null
			from reply_draft r
			left join assignments a on a.source_kind = 'reply_draft' and r.id = a.source_id
			left join (${actionRequiredReplies(partner, at)}) blocked on blocked.id = r.id
			where r.owner_user_id = ${partner}::uuid and r.created_at <= ${at}::timestamptz
				and ${sourceInMailbox(sql.ref("r.email_activity_id"), partner, { requireMailbox: true })}
				and ${attentionMarkAllows(sql.ref("r.owner_user_id"), sql`'reply_draft'`, sql.ref("r.id"), sql`${at}::timestamptz`)}
				and (blocked.id is not null or r.status = 'pending' and coalesce(a.tier, 2) = 2
					and not ${partnerAnsweredAfter(sql.ref("r.email_activity_id"))}
					and (a.release_at is null or a.release_at <= ${at}::timestamptz))
			union all
			select a.source_kind, a.source_id, 'notification:' || u.id, a.tier,
				u.held_until, u.created_at, u.read_at is null, null, null, null
			from assignments a
			join next_partner.home_update u on a.source_kind = 'home_update' and u.id = a.source_id
				and u.user_id = a.recipient_id
			where (u.held_until is null or u.held_until <= ${at}::timestamptz)
				and u.event_key is null
				and ${attentionMarkAllows(sql.ref("a.recipient_id"), sql.ref("a.source_kind"), sql.ref("a.source_id"), sql`${at}::timestamptz`)}
				and (u.deal_id is null or ${homeUpdateDealEligible(tx)})
				and (not (${dateReminderRef}) or exists (
					select from critical_date cd join deal d on d.id = cd.deal_id
					where cd.deal_id = u.deal_id and d.owner_user_id = u.user_id and cd.status = 'open'
						and cd.due_on = u.due_on
						and cd.due_on - (${at}::timestamptz at time zone 'America/Chicago')::date between 0 and 3
						and u.checklist_item_ref in ('critical-date:' || cd.id,
							'contract-date-warning:' || cd.id || ':' || split_part(u.checklist_item_ref, ':', 3))
				))
			union all
			select 'partner_ask', a.id, 'partner_ask:' || a.id, 1,
				null, a.created_at, a.first_read_at is null,
				case
					when a.proposal_id is not null then '/api/engine/home/cards/suggestion:' || a.proposal_id
					when a.deal_id is not null then '/deals?deal=' || a.deal_id
					when a.target_kind = 'lead' then '/leads?lead=' || a.party_id
					when a.party_id is not null then ${partyMapUrl(sql.ref("a.party_id"))}
				end, a.proposal_id, route.routing_revision::text
			from partner_ask a
			left join attention_proposal_routes() route on route.proposal_id = a.proposal_id and route.ball_user_id = a.recipient_id
			where a.recipient_id = ${partner}::uuid and a.resolved_at is null
				and a.created_at <= ${at}::timestamptz
				and (a.proposal_id is null or ${attentionMarkAllows(sql.ref("a.recipient_id"), sql`'proposal'`, sql.ref("a.proposal_id"), sql`${at}::timestamptz`)})
				and (a.proposal_id is null or ${askedProposalCurrent(sql.ref("a.proposal_id"))})
				and (a.step_id is null or (
					${attentionMarkAllows(sql.ref("a.recipient_id"), sql`'next_step'`, sql.ref("a.step_id"), sql`${at}::timestamptz`)}
					and ${attentionMarkAllows(sql.ref("a.recipient_id"), sql`'call_follow_up'`, sql.ref("a.step_id"), sql`${at}::timestamptz`)}
				))

		)
		select source_kind, source_id, item_id, tier, release_at::text,
			to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_at, unseen, open_url, proposal_id, routing_revision
		from released
		${tier ? sql`where tier = ${tier}` : sql``}
		order by created_at desc, source_id
	`;
}

export async function readReleasedAttention(
	tx: Transaction<DB>,
	partner: string,
	at: string,
	tier?: AttentionTier,
) {
	return (await releasedAttentionRows(tx, partner, at, tier).execute(tx)).rows;
}

export function actionableDocFailures(partner: string, at: string) {
	return sql<ReleasedAttentionItem>`
		select 'doc_child_job' as source_kind, j.id as source_id, 'doc_child_job:' || j.id as item_id,
				1::smallint as tier, null::timestamptz as release_at, true as unseen,
				'/doc-chats?chat=' || j.conversation_id || '&turn=' || j.parent_turn_id || '&child_job=' || j.id as open_url,
				null::uuid as proposal_id, null::text as routing_revision, to_char(j.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_at
			from doc_child_job j join app_user actor on actor.id = j.owner_user_id and actor.is_account_partner
			where j.owner_user_id = ${partner}::uuid and j.state = 'failed' and j.created_at <= ${at}::timestamptz
				and exists (select from party_role r where r.party_id = j.lead_id and ${searchableLead})
				and not exists (select from doc_child_job retry where retry.retry_of = j.id)
	`;
}

export function visibleAttention(
	items: ReleasedAttentionItem[],
	cleared: ReadonlySet<string>,
) {
	return items.filter(
		(item) =>
			!cleared.has(
				item.proposal_id ? `suggestion:${item.proposal_id}` : item.item_id,
			),
	);
}

export function readActionableDocAttention(
	writer: string,
	partner: string,
	at: string,
) {
	return nextTransaction(writer, "job", async (tx) => {
		await setNextReadViewer(tx, partner);
		return actionableDocAttention(tx, partner, at);
	});
}

export type DocAttention = Awaited<ReturnType<typeof actionableDocAttention>>;

// Runs under the partner's owner session, which Doc work and notes require.
export async function actionableDocAttention(
	tx: Transaction<DB>,
	partner: string,
	at: string,
) {
	const { rows } = await sql<ReleasedAttentionItem>`
		select 'home_update' as source_kind, u.id as source_id, 'notification:' || u.id as item_id,
			1::smallint as tier, null as release_at, u.read_at is null as unseen,
			null as open_url, null as proposal_id, null as routing_revision,
			to_char(u.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_at
		from home_update u join app_user actor on actor.id = u.user_id and actor.is_account_partner
		where u.user_id = ${partner}::uuid and u.kind = 'doc_skill_question' and u.created_at <= ${at}::timestamptz
			and ${currentDocPushSource(tx, at)}
		union all
		${actionableDocFailures(partner, at)}
	`.execute(tx);
	const { homeNotes, objective } = await import("./home-doc-notes.ts");
	const { notes, notices } = await homeNotes(tx, at);
	for (const {
		doc_note: { conversation_id, turn_id },
		created_at,
	} of notices) {
		rows.push({
			item_id: `doc_note:${turn_id}`,
			source_id: turn_id,
			created_at,
			source_kind: "doc_note",
			tier: 1,
			open_url: `/doc-chats?chat=${conversation_id}&turn=${turn_id}`,
			release_at: null,
			unseen: true,
			proposal_id: null,
			routing_revision: null,
		});
	}
	const cleared = new Set(notes.cleared.map(objective));
	return {
		rows: visibleAttention(rows, cleared),
		notes,
		cleared,
		notices: new Map(
			notices.map(({ doc_note }) => [doc_note.turn_id, doc_note]),
		),
	};
}

export function attentionSweepCard(items: readonly ReleasedAttentionItem[]) {
	const active = items
		.filter((item) => item.tier === 2 && item.release_at && item.unseen)
		.map((item) => ({
			...item,
			scheduled_at: new Date(item.release_at ?? "").toISOString(),
		}))
		.sort((a, b) => b.scheduled_at.localeCompare(a.scheduled_at));
	const scheduled_at = active[0]?.scheduled_at;
	if (!scheduled_at) return null;
	const item_ids = [
		...new Set(
			active
				.filter((item) => item.scheduled_at === scheduled_at)
				.map((item) => item.item_id),
		),
	];
	return {
		scheduled_at,
		label: "Sweep",
		item_count: item_ids.length,
		item_ids,
	};
}

export type AttentionSweepPush = {
	user_id: string;
	event_key: string;
	kind: "attention_sweep";
	title: "Morning Sweep" | "Sweep";
	open_url: "/";
	window_at: string;
	item_count: number;
};

export function lockAttentionDelivery(tx: Transaction<DB>) {
	return sql`select pg_advisory_xact_lock(hashtextextended('morning_digest:attention_delivery', 0))`.execute(
		tx,
	);
}

export async function reserveDueAttentionSweep(
	tx: Transaction<DB>,
	partner: string,
	now: Date,
	summaryId?: string,
): Promise<AttentionSweepPush | null> {
	const at = now.toISOString();
	await lockAttentionPreferences(tx, partner);
	const {
		rows: [preference],
	} = await sql<{ push: boolean; quiet: boolean }>`
		select coalesce(p.push_to_device, false) as push,
			coalesce(${attentionQuietAt(sql`(${at}::timestamptz at time zone p.time_zone::text)::time`)}, false) as quiet
		from app_user u left join user_preference p on p.user_id = u.id
		where u.id = ${partner}::uuid and u.is_account_partner
	`.execute(tx);
	if (!preference || (preference.push && preference.quiet)) return null;

	// The job sees reservations, while only the signed-in owner can read the Doc source states.
	await sql`select set_config('engine.user_id', ${partner}, true), set_config('engine.job', '', true)`.execute(
		tx,
	);
	await stageDocPushEvents(tx, partner, now, { locked: true });
	const released = await readReleasedAttention(tx, partner, at, 2);
	const { rows: docs } = await sql<{
		window_at: string;
		ready: boolean;
		eligible: number;
	}>`
		select e.sweep_window_at::text as window_at,
			max(e.sweep_deliver_after) <= ${at}::timestamptz as ready,
			count(*) filter (where u.read_at is null and ${currentDocPushSource(tx, at)})::int as eligible
		from doc_skill_push_event e join home_update u using (user_id, event_key)
		where e.user_id = ${partner}::uuid and e.reserved_at is null
			and e.sweep_window_at <= ${at}::timestamptz
		group by e.sweep_window_at
	`.execute(tx);
	await sql`select set_config('engine.user_id', '', true), set_config('engine.job', 'morning_digest', true)`.execute(
		tx,
	);
	await sql`
		update doc_skill_push_event e set reserved_at = ${at}::timestamptz
		from attention_sweep_delivery d
		where e.user_id = ${partner}::uuid and (d.user_id, d.window_at) = (e.user_id, e.sweep_window_at)
			and e.reserved_at is null and e.sweep_deliver_after <= ${at}::timestamptz
	`.execute(tx);

	const windows = new Map<
		string,
		{ doc: number; items: Set<string>; ready: boolean }
	>();
	for (const doc of docs) {
		windows.set(new Date(doc.window_at).toISOString(), {
			doc: doc.eligible,
			ready: doc.ready,
			items: new Set(),
		});
	}
	for (const item of released) {
		if (!item.release_at || !item.unseen) continue;
		const window = new Date(item.release_at).toISOString();
		const entry = windows.get(window) ?? {
			doc: 0,
			ready: true,
			items: new Set<string>(),
		};
		entry.items.add(item.item_id);
		windows.set(window, entry);
	}

	const readyWindows = [...windows]
		.filter(([, entry]) => entry.ready)
		.map(([window]) => window);
	if (!readyWindows.length) return null;
	const { rows: pending } = await sql<{ window_at: string }>`
		select ready.window_at::text as window_at
		from unnest(${readyWindows}::timestamptz[]) as ready(window_at)
		where not exists (select from attention_sweep_delivery d
			where d.user_id = ${partner}::uuid and d.window_at = ready.window_at)
		order by ready.window_at
	`.execute(tx);
	for (const row of pending) {
		const window = new Date(row.window_at).toISOString();
		const entry = windows.get(window);
		if (!entry?.ready) continue;
		const item_count = preference.push ? entry.doc + entry.items.size : 0;
		if (summaryId && item_count === 0) continue;
		const {
			rows: [reservation],
		} = await sql<{ claimed: boolean }>`
			select reserve_attention_sweep(${partner}::uuid, ${window}::timestamptz, ${at}::timestamptz,
				${summaryId ?? null}::uuid) as claimed
		`.execute(tx);
		if (!reservation?.claimed) continue;
		await sql`
			update doc_skill_push_event set reserved_at = ${at}::timestamptz
			where user_id = ${partner}::uuid and sweep_window_at = ${window}::timestamptz
				and reserved_at is null and sweep_deliver_after <= ${at}::timestamptz
		`.execute(tx);
		if (item_count === 0) continue;
		return {
			user_id: partner,
			event_key: `attention-sweep:${partner}:${window}`,
			kind: "attention_sweep",
			title: docs.some(
				(doc) => new Date(doc.window_at).toISOString() === window,
			)
				? "Morning Sweep"
				: "Sweep",
			open_url: "/",
			window_at: window,
			item_count,
		};
	}
	return null;
}
