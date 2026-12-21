import { sql, type Transaction } from "kysely";
import { visibleProposalDetail } from "../home-inbox-review.ts";
import { setNextReadViewer } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { admitPhonePush } from "./outbox.ts";

type Watch = { userId: string; dealId: string; now: Date };
const dealWatchJob = "deal_watch";

async function lockWatches(tx: Transaction<DB>, userId: string) {
	await sql`select pg_advisory_xact_lock(hashtextextended('deal-watch:' || ${userId}::uuid::text, 0))`.execute(
		tx,
	);
}

export async function setDealWatch(
	tx: Transaction<DB>,
	{
		userId,
		dealId,
		now,
		state,
		includeSelf = true,
	}: Watch & {
		state: "watching" | "paused" | "removed";
		includeSelf?: boolean;
	},
) {
	await lockWatches(tx, userId);
	await sql`
		insert into deal_watch_subscription (user_id, deal_id, state, include_self, material_floor, floor_snapshot)
		values (${userId}::uuid, ${dealId}::uuid, ${state}, ${includeSelf}, ${now.toISOString()}::timestamptz, pg_current_snapshot())
		on conflict (user_id, deal_id) do update set
			(state, include_self, material_floor, floor_snapshot) = (excluded.state, excluded.include_self,
				excluded.material_floor, excluded.floor_snapshot)
		where (deal_watch_subscription.state, deal_watch_subscription.include_self)
			is distinct from (excluded.state, excluded.include_self)
	`.execute(tx);
}

export function evaluateDealWatchQuery(userId: string, now: Date) {
	return sql<{ deal_id: string; update_id: string }>`
		with position as materialized (
			select saved.snapshot, saved.material_floor, saved.catch_up_after
			from deal_watch_cursor saved where saved.user_id = ${userId}::uuid
		), fields(table_name, material) as (values
			('deal', array['owner_user_id', 'parking_reason']),
			('deal_phase_change', array['phase']),
			('next_step', array['status','owner_party_id','due_on','item_title','done_at']),
			('critical_date', array['status','kind','due_on']),
			('proposal', array['next_step_id','keeps_deal_date','decided_at']),
			('lease_version', array['version','executed_on','expiration_on']),
			('lease_option', array['kind','notice_on'])
		), candidate_ids as (
			select c.id from position p join change c on c.saved_in >= pg_snapshot_xmax(p.snapshot)
			where c.action <> 'erase' and c.table_name in (
				'deal','deal_phase_change','next_step','critical_date','proposal','lease_version','lease_option')
			union
			select c.id from position p join change c
				on c.saved_in = any(array(select pg_snapshot_xip(p.snapshot)))
			where c.action <> 'erase' and c.table_name in (
				'deal','deal_phase_change','next_step','critical_date','proposal','lease_version','lease_option')
			union
			select c.id from position p join change c on c.changed_at >= p.catch_up_after
				and c.changed_at > p.material_floor
			-- Keep the overlap during cutover, including history without a transaction ID.
		), changes as (
			select c.*, case c.table_name
				when 'deal' then (c.record ->> 'id')::uuid
				when 'deal_phase_change' then (c.record ->> 'deal_id')::uuid
				when 'next_step' then case when c.action = 'delete' then (c.old_value ->> 'deal_id')::uuid else ns.deal_id end
				when 'critical_date' then coalesce(cd.deal_id, case when cd.kind = 'option_notice' then l.deal_id end)
				when 'proposal' then case when ${visibleProposalDetail(userId)} then p.deal_id end
				else l.deal_id end as watched_deal
			from candidate_ids ids
			cross join lateral (select * from change c0 where c0.id = ids.id offset 0) c
			join fields f using (table_name)
			left join next_step ns on c.table_name = 'next_step' and ns.id = (c.record ->> 'id')::uuid
			left join critical_date cd on c.table_name = 'critical_date' and cd.id = (c.record ->> 'id')::uuid
			left join proposal p on c.table_name = 'proposal' and p.kind = 'next_step_done' and p.id = (c.record ->> 'id')::uuid
			left join activity a on a.id = p.activity_id
			left join next_step step on step.id = p.next_step_id
			left join lease_version lv on lv.id = case c.table_name when 'lease_version' then (c.record ->> 'id')::uuid
				when 'lease_option' then (c.record ->> 'lease_version_id')::uuid else cd.lease_version_id end
			left join lease l on l.id = lv.lease_id
			where c.action <> 'erase' and c.changed_by_job is distinct from 'old_system'
				and (c.table_name <> 'deal_phase_change' or c.action = 'insert')
				and exists (
					select from unnest(f.material) field
					where nullif(c.new_value -> field,'null'::jsonb) is distinct from
						nullif(case when c.table_name = 'deal_phase_change' then (
							select to_jsonb(prior.phase) from deal_phase_change prior
							where prior.deal_id = (c.record ->> 'deal_id')::uuid
								and prior.happened_at < (c.record ->> 'happened_at')::timestamptz
							order by prior.happened_at desc limit 1
						) else c.old_value -> field end,'null'::jsonb)
				)
		), fresh as (
			select d.id as deal_id, 'engine:' || c.id as source_key
			from changes c join deal d on d.id = c.watched_deal
			cross join position pos
			left join deal_watch_subscription w on w.user_id = ${userId}::uuid and w.deal_id = d.id
			where coalesce(w.state, 'watching') = 'watching'
				and (coalesce(w.include_self, true) or (
					c.changed_by_user_id is distinct from ${userId}::uuid
					and c.changed_for_user_id is distinct from ${userId}::uuid))
				-- An open transaction's audit timestamp can predate the cutover.
				and (
					(c.saved_in is not null and not pg_visible_in_snapshot(c.saved_in, pos.snapshot)
						and (w.floor_snapshot is null or not pg_visible_in_snapshot(c.saved_in, w.floor_snapshot)))
					or (c.changed_at >= pos.catch_up_after
						and c.changed_at > greatest(w.material_floor, pos.material_floor))
				)
				and not exists (select from deal_watch_delivery r where r.user_id = ${userId}::uuid
					and (r.deal_id, r.source_key) = (d.id, 'engine:' || c.id))
		), stamped as (
			select set_config('engine.job', ${dealWatchJob}, true)
		), updates as (
			insert into home_update (user_id, deal_id, what)
			select ${userId}::uuid, deal_id,
				case when count(*) = 1 then 'A watched deal changed.' else 'A watched deal has changes to review.' end
			from fresh cross join stamped group by deal_id returning id, deal_id
		), receipts as (
			insert into deal_watch_delivery (user_id, deal_id, source_key, update_id)
			select ${userId}::uuid, f.deal_id, f.source_key, u.id from fresh f join updates u using (deal_id)
		), advance as (
			insert into deal_watch_cursor (user_id, snapshot, material_floor)
			values (${userId}::uuid, pg_current_snapshot(), ${now.toISOString()}::timestamptz)
			on conflict (user_id) do update set snapshot = excluded.snapshot, catch_up_after = null
		)
		select deal_id, id as update_id from updates
	`;
}

export async function evaluateDealWatches(
	tx: Transaction<DB>,
	options: {
		userId: string;
		origin: string;
		keyVersion: string;
		now: Date;
	},
) {
	const { userId, origin, keyVersion, now } = options;
	await lockWatches(tx, userId);
	await setNextReadViewer(tx, userId);
	const { rows } = await evaluateDealWatchQuery(userId, now).execute(tx);
	for (const { update_id } of rows) {
		await admitPhonePush(
			tx,
			{ id: update_id, userId, targetRef: null, updateId: update_id },
			origin,
			keyVersion,
			now,
		);
	}
	return rows.length;
}
