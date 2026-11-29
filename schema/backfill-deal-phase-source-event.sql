begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;
lock table deal_phase_change in access exclusive mode;

-- Use the same event and reason rules as copy-deals.sql. Count same-time events before comparing their values.
create temp table phase_source_match on commit drop as
with old_phase as (
	select e.id, e.subject_id as deal_id, e.occurred_at as happened_at, e.recorded_at as changed_at,
		case when e.field = 'outcome' then 'dead' else e.new_value ->> 'phase' end as phase,
		coalesce(case when e.human_quote ~ '\S' then e.human_quote end,
			case when e.agent_rationale ~ '\S' then e.agent_rationale end,
			case when d.outcome = 'lost' and (e.field = 'outcome' or e.new_value ->> 'phase' = 'dead')
				then 'not recorded before this system' end) as reason,
		a.*, count(*) over (partition by e.subject_id, e.occurred_at) as same_time_events
	from public.event e join deal_phase_change c on (c.deal_id, c.happened_at) = (e.subject_id, e.occurred_at)
	left join public.deal d on d.id = e.subject_id
	cross join lateral copy_event_attribution(e.actor_id, e.id) a
	where c.source_event_id is null and e.subject_type = 'deal'
		and (e.field = 'phase' and e.old_value ->> 'phase' is distinct from e.new_value ->> 'phase'
			or e.field = 'outcome' and e.new_value ->> 'outcome' = 'lost')
)
select p.deal_id, p.happened_at, p.id as source_event_id,
	p.same_time_events > 1
		or (p.changed_at, p.changed_by_user_id, p.changed_by_job, p.changed_for_user_id)
			is distinct from (c.changed_at, c.changed_by_user_id, c.changed_by_job, c.changed_for_user_id)
		or (r.source_event_id is not null and r.source_event_id <> p.id)
		or exists (select from deal_phase_change s where (s.deal_id, s.source_event_id) = (p.deal_id, p.id))
		as ambiguous
from old_phase p join deal_phase_change c using (deal_id, happened_at)
left join imported_automatic_phase_move r using (deal_id, happened_at)
where (p.phase, p.reason) is not distinct from (c.phase, c.reason);

do $$
declare
	ambiguous_rows integer;
begin
	select count(distinct (deal_id, happened_at)) into ambiguous_rows from phase_source_match where ambiguous;
	if ambiguous_rows > 0 then
		raise exception 'ambiguous deal phase source for % rows', ambiguous_rows;
	end if;
	if exists (select from phase_source_match) then
		-- Restoring evidence leaves the original stamp and history alone, and the phase itself did not move.
		alter table deal_phase_change disable trigger stamp_change, disable trigger record_change,
			disable trigger zz_lock_county_mutation;
		update deal_phase_change c set source_event_id = m.source_event_id
		from phase_source_match m where (c.deal_id, c.happened_at) = (m.deal_id, m.happened_at);
		alter table deal_phase_change enable trigger stamp_change, enable trigger record_change,
			enable trigger zz_lock_county_mutation;
	end if;
end $$;

select (select count(*)::int from phase_source_match) as updated,
	count(source_event_id)::int as with_source, count(*)::int - count(source_event_id)::int as without_source
from deal_phase_change;

commit;
