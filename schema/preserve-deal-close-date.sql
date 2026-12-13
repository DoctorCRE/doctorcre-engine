begin;
set local search_path = next, pg_temp;

create or replace view deal_state as
with history as (
	select pc as event, pc.deal_id, pc.phase, pc.happened_at,
		pc.source_event_id is not null or pc.changed_by_job is not distinct from 'old_system' as imported,
		lead(pc.phase) over (partition by pc.deal_id order by pc.happened_at desc) as prior_phase
	from deal_phase_change pc
), phases as (
	select deal_id, array_agg(event order by happened_at desc) as events,
		max(happened_at) filter (where phase = 'closed' and phase is distinct from prior_phase) as last_closed_at,
		max(happened_at) filter (where phase not in ('closed', 'invoiced')) as last_open_or_lost_at,
		max(happened_at) filter (where phase is distinct from prior_phase) as entered_at,
		max(happened_at) filter (where phase is distinct from prior_phase and imported) as imported_entry_at,
		count(*) = 1 as only_event
	from history group by deal_id
)
select d.id as deal_id, state.phase, state.outcome, state.closed_on, invoice.invoiced_on,
	case when state.outcome = 'lost' then 'lost'
		when state.outcome is null and state.closed_on is null and invoice.invoiced_on is null
			and (state.phase is null or state.phase not in ('closed', 'invoiced', 'dead')) then 'open'
		else 'closed_won' end as cohort,
	d.parking_reason is not null as parked,
	case when basis.overlay or latest.source_event_id is not null or latest.changed_by_job = 'old_system'
		then 'imported' else 'native' end as phase_source,
	case when not basis.seeded then (case when basis.overlay then imported.phase_at else p.entered_at end
		at time zone 'America/Chicago')::date end as phase_entered_on,
	case when basis.seeded then 'seeded_unknown'
		when basis.overlay or p.entered_at = p.imported_entry_at then 'imported_history'
		else 'recorded_move' end as phase_entry_basis,
	p.events as phase_events
from deal d
left join phases p on p.deal_id = d.id
left join deal_invoiced invoice on invoice.deal_id = d.id
left join imported_deal_board imported on imported.deal_id = d.id
cross join lateral (
	select (p.events[1]).phase as phase, (p.events[1]).happened_at as happened_at,
		(p.events[1]).changed_at as changed_at, (p.events[1]).changed_by_job as changed_by_job,
		(p.events[1]).source_event_id as source_event_id
) latest
cross join lateral (
	select imported.phase is not null and imported.phase_at is not distinct from latest.happened_at as overlay,
		latest.happened_at is null or (p.only_event and latest.changed_by_job is not distinct from 'old_system'
			and latest.happened_at = latest.changed_at and latest.source_event_id is null) as seeded
) basis
cross join lateral (
	select case when basis.overlay then imported.phase else latest.phase end as phase,
		case when basis.overlay then imported.outcome when latest.phase = 'dead' then 'lost'
			when latest.phase in ('closed', 'invoiced') and p.last_closed_at is not null then 'won' end as outcome,
		case when basis.overlay then imported.closed_on
			when latest.phase = 'closed' and imported.phase = 'closed'
				and imported.phase_at >= p.last_closed_at and imported.outcome is distinct from 'lost'
				then imported.closed_on
			when latest.phase in ('closed', 'invoiced') and imported.phase = 'invoiced'
				and imported.closed_on is not null and imported.outcome is distinct from 'lost'
				and coalesce(p.last_open_or_lost_at, '-infinity') <= imported.phase_at
				then imported.closed_on
			when latest.phase = 'dead' then (latest.happened_at at time zone 'America/Chicago')::date
			when latest.phase in ('closed', 'invoiced') then (p.last_closed_at at time zone 'America/Chicago')::date
		end as closed_on
) state;

commit;
