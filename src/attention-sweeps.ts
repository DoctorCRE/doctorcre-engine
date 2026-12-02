import { sql, type Transaction } from "kysely";
import type { DB } from "./next-database.d.ts";

const PUSH_COLLAPSE_THRESHOLD = 25;

type UrgentKind = "urgent" | "critical_date" | "direct_handoff";
export type AttentionPushKind = UrgentKind | "deal_sweep" | "morning_sweep";

type SweepEvent = {
	source_id: string;
	tier: 2 | 3;
	digest_due: boolean;
	quiet: boolean;
};

type QueuedEvent = { user_id: string; opted_in: boolean; in_quiet: boolean } & (
	| (SweepEvent & { event_kind: "deal_activity" | "low_priority" })
	| { source_id: string; tier: 1; event_kind: UrgentKind }
);

export function groupSweep(events: SweepEvent[]) {
	const collapse =
		events.length > PUSH_COLLAPSE_THRESHOLD ||
		events.some((event) => event.quiet);
	return {
		kind: collapse ? ("morning_sweep" as const) : ("deal_sweep" as const),
		events: collapse
			? events
			: events.filter((event) => event.tier === 2 || event.digest_due),
	};
}

const quietEnd = (instant: ReturnType<typeof sql>) => sql`
	attention_quiet_end(${instant}, p.time_zone::text, p.quiet_from, p.quiet_until)`;

export const attentionBacklog = (now: string) => sql`
	(select count(*) > ${PUSH_COLLAPSE_THRESHOLD} or coalesce(bool_or(${quietEnd(sql`e.occurred_at`)} is not null), false)
	from attention_push_event e
	where e.user_id = d.user_id and e.tier > 1 and e.occurred_at <= ${now}::timestamptz)`;

async function queueAttentionDelivery(
	tx: Transaction<DB>,
	now: string,
	kind: AttentionPushKind,
	userId: string,
	events: { source_id: string }[],
) {
	if (events.length === 0) return;
	const { rows: consumed } = await removeAttentionEvents(tx, userId, events);
	const first = consumed[0];
	if (!first) return;
	const count = consumed.length;
	const merged =
		kind === "morning_sweep" &&
		(
			await sql`
			update morning_digest_delivery d set attention_kind = ${kind},
				attention_count = ${count}, scheduled_for = ${now}::timestamptz
			from morning_digest_preference pref
			cross join lateral (
				select ${now}::timestamptz at time zone 'America/Chicago' as local_now
			) clock
			where d.user_id = ${userId}::uuid and pref.user_id = d.user_id and pref.enabled
				and d.summary_on = clock.local_now::date and clock.local_now::time < time '12:00'
				and (d.summary_on + pref.delivery_time) at time zone 'America/Chicago' <= ${now}::timestamptz
				and (pref.effective_from is null or (d.summary_on + pref.delivery_time)
					at time zone 'America/Chicago' >= pref.effective_from)
				and d.push_state = 'pending' and d.attention_kind is null
		`.execute(tx)
		).numAffectedRows === 1n;
	if (!merged) {
		await sql`
			insert into morning_digest_delivery (user_id, scheduled_for, dedupe_key, attention_kind, attention_count)
			values (${userId}, ${now}::timestamptz, ${`attention:${userId}:${first.source_id}`}, ${kind}, ${count})
			on conflict (dedupe_key) do nothing
		`.execute(tx);
	}
}

function removeAttentionEvents(
	tx: Transaction<DB>,
	userId: string,
	events: { source_id: string }[],
) {
	return sql<{ source_id: string }>`
		delete from attention_push_event
		where user_id = ${userId}::uuid and source_id = any(${events.map((event) => event.source_id)}::uuid[])
		returning source_id
	`.execute(tx);
}

export async function sweepAttentionPushes(tx: Transaction<DB>, now: string) {
	// Move the whole group to a durable delivery in one transaction, even across overlapping ticks.
	await sql`
		select pg_advisory_xact_lock(hashtextextended('attention_sweeps', 0));
		delete from attention_push_event e
		using home_mark m
		where m.user_id = e.user_id and m.home_update_id = e.source_id
			and m.disposition = 'dropped'
	`.execute(tx);
	const { rows } = await sql<QueuedEvent>`
		select e.source_id, e.user_id, e.event_kind, e.tier,
			coalesce(p.push_to_device and u.is_account_partner, false) as opted_in,
			(${quietEnd(sql`${now}::timestamptz`)} is not null) as in_quiet,
			(${quietEnd(sql`e.occurred_at`)} is not null or schedule.regular_at > schedule.nominal_at) as quiet,
			schedule.digest_at <= ${now}::timestamptz as digest_due
		from attention_push_event e
		join app_user u on u.id = e.user_id
		left join user_preference p on p.user_id = e.user_id
		cross join lateral (
			select (e.occurred_at at time zone 'America/Chicago')::date as day
		) local
		left join lateral (
			select min(release_at) as regular_at, min(slot_at) as nominal_at,
				min(release_at) filter (where slots.position = 1) as digest_at
			from unnest(p.sweep_slots) with ordinality as slots(slot, position)
			cross join generate_series(-1, 1) as days(offset_days)
			cross join lateral (
				select ((local.day + days.offset_days) + slots.slot::time) at time zone 'America/Chicago' as slot_at
			) slot
			cross join lateral (
				select coalesce(${quietEnd(sql`slot_at`)}, slot_at) as release_at
			) release
			where release_at >= e.occurred_at
		) schedule on e.tier > 1
		where e.occurred_at <= ${now}::timestamptz
			and (e.tier = 1 or schedule.regular_at <= ${now}::timestamptz or not p.push_to_device)
		order by e.user_id, e.occurred_at, e.source_id
	`.execute(tx);

	for (const [userId, events] of Object.entries(
		Object.groupBy(rows, (row) => row.user_id),
	)) {
		if (!events?.length) continue;
		const [first] = events;
		if (!first?.opted_in) {
			await removeAttentionEvents(tx, userId, events);
			continue;
		}
		const regular: SweepEvent[] = [];
		for (const event of events) {
			if (event.tier === 1) {
				await queueAttentionDelivery(tx, now, event.event_kind, userId, [
					event,
				]);
			} else if (!event.in_quiet) {
				regular.push(event);
			}
		}
		const batch = groupSweep(regular);
		await queueAttentionDelivery(tx, now, batch.kind, userId, batch.events);
	}
}
