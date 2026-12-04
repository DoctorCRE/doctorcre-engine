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
		max(happened_at) filter (where phase = 'closed') as last_closed_at,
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
			and latest.happened_at = latest.changed_at) as seeded
) basis
cross join lateral (
	select case when basis.overlay then imported.phase else latest.phase end as phase,
		case when basis.overlay then imported.outcome when latest.phase = 'dead' then 'lost'
			when latest.phase in ('closed', 'invoiced') and p.last_closed_at is not null then 'won' end as outcome,
		case when basis.overlay then imported.closed_on
			when latest.phase = 'dead' then (latest.happened_at at time zone 'America/Chicago')::date
			when latest.phase in ('closed', 'invoiced') then (p.last_closed_at at time zone 'America/Chicago')::date
		end as closed_on
) state;

grant select on deal_state to engine, engine_reader;

create or replace function deal_step_evidence(wanted_deal uuid)
returns table (todo_key text, source_kind text, source_id text, occurred_on date, detail text)
language sql stable security definer
begin atomic
	with payments as (
		select id, amount, invoiced_on, received_on from commission_payment where deal_id = wanted_deal
	), paid as (
		select p.id, p.received_on, count(*) over () as installment_count
		from payments p
		where exists (
			select from commission c where c.deal_id = wanted_deal and c.gross = (select sum(amount) from payments)
		) and not exists (
			select from payments unpaid where received_on is null or not isfinite(received_on)
		)
	), leases as (
		select l.id, l.lease_id, l.executed_on, l.expiration_on, doc.name
		from current_lease l join document doc on doc.id = l.document_id
		where l.deal_id = wanted_deal
	), tours as (
		select t.id, t.planned_on, t.completed_activity_id from tour_plan t
		where t.deal_id = wanted_deal and t.cancelled_at is null
	)
	select evidence.todo_key, evidence.source_kind, evidence.source_id, evidence.occurred_on, evidence.detail
	from (
		select 'executed_lease', 'current_lease', l.id::text, l.executed_on, l.name
		from leases l where isfinite(l.executed_on)
		union all
		select 'expiration_recorded', 'current_lease', l.id::text,
			(select (min(v.created_at) at time zone 'America/Chicago')::date from lease_version v where v.lease_id = l.lease_id),
			l.name
		from leases l where isfinite(l.expiration_on)
		union all
		select 'invoice_recorded', 'deal_invoice', 'imported:' || i.deal_id, i.invoiced_on, 'Imported invoice date'
		from imported_deal_invoiced i where i.deal_id = wanted_deal and isfinite(i.invoiced_on)
		union all
		select 'invoice_recorded', 'deal_invoice', p.id::text, p.invoiced_on, 'Installment invoice'
		from payments p where isfinite(p.invoiced_on)
		union all
		select 'commission_received', 'commission_payment', p.id::text, p.received_on,
			case when p.installment_count = 1 then 'Commission payment received'
				else p.installment_count || ' commission payments received' end
		from paid p
		union all
		select 'plan_tour_route', 'tour_plan', t.id::text, t.planned_on, 'Tour route planned'
		from tours t where exists (select from tour_stop s where s.tour_plan_id = t.id)
		union all
		select 'tour_notes', 'tour_activity', a.id::text,
			(a.happened_at at time zone 'America/Chicago')::date, 'Tour completed'
		from tours t join activity a on a.id = t.completed_activity_id
		where exists (select from activity_about ab where ab.activity_id = a.id and ab.deal_id = wanted_deal)
		union all
		select case when exists (select from deal_party dp where dp.deal_id = wanted_deal
				and dp.party_id = i.vendor_id and dp.role = 'lender')
			then 'introduce_lenders' else 'vendor_introductions' end,
			'introduction', i.id::text, i.introduced_on, 'Introduction confirmed'
		from introduction i where i.deal_id = wanted_deal and i.confirmed
		union all
		select 'business_terms', 'offer_round', o.id::text,
			(o.offered_at at time zone 'America/Chicago')::date, 'Accepted offer round'
		from offer o where o.deal_id = wanted_deal and o.status = 'accepted'
	) evidence(todo_key, source_kind, source_id, occurred_on, detail)
	order by evidence.todo_key, evidence.occurred_on nulls last, evidence.source_kind, evidence.source_id;
end;

revoke all on function deal_step_evidence(uuid) from public;
grant execute on function deal_step_evidence(uuid) to engine, engine_reader;

create or replace function workflow_plan_for_deal(wanted_deal uuid) returns jsonb
language sql stable security definer
begin atomic
	select jsonb_build_object(
		'id', w.id, 'version', r.version, 'selector', w.selector, 'deal_kind', w.deal_kind,
		'forecast_kind', case when w.selector = 'renewal' then 'renewal' else w.deal_kind end,
		'state', case when not cutover.active then 'approval_pending'
			when r.version is not null then 'current'
			when exists (select from knowledge_revision past where past.item_id = w.id
				and past.status in ('approved', 'retired') and past.effective_on <= knowledge_business_day())
			then 'unavailable' else 'approval_pending' end,
		'steps', case when r.version is null then '[]'::jsonb else (select coalesce(jsonb_agg(jsonb_build_object(
			'todo_key', s.todo_key, 'phase', s.phase, 'position', s.position, 'label', s.label,
			'completion_mode', todo.completion_mode,
			'track', s.track,
			'notes', case when knowledge_partner() is not null then s.notes end,
			'skipped', p.skip_reason is not null,
			'skip_reason', case when knowledge_partner() is not null then p.skip_reason end,
			'finished_on', (p.completed_at at time zone 'America/Chicago')::date,
			'skip_by', attribution.skip_by,
			'checked_by', coalesce(checker.slug, attribution.checked_by),
			'legacy_attestation', p.completed_at is not null and todo.completion_mode = 'evidence' and completion.id is null,
			'settled', coalesce(p.settled, false))
			order by array_position(array['pending', 'research', 'site_selection', 'negotiation', 'legal',
				'due_diligence', 'closing', 'closed'], s.phase), s.position), '[]')
		from workflow_steps_for_deal(wanted_deal) selected
		join playbook_step s on (s.workflow_id, s.version, s.todo_key) =
			(selected.workflow_id, selected.version, selected.todo_key)
		join todo on todo.key = s.todo_key
		left join deal_todo_progress p on (p.deal_id, p.todo_key) = (wanted_deal, s.todo_key)
		left join playbook_completion completion on knowledge_partner() is not null and
			(completion.deal_id, completion.todo_key, completion.completed_at) = (p.deal_id, p.todo_key, p.completed_at)
		left join app_user checker on checker.id = completion.changed_by_user_id
		left join lateral (
			select (array_agg(u.slug order by c.id desc) filter (where c.new_value ->> 'skip_reason' = p.skip_reason))[1] as skip_by,
				(array_agg(coalesce(u.slug, c.changed_by_job) order by c.id desc)
					filter (where (c.new_value ->> 'completed_at')::timestamptz = p.completed_at))[1] as checked_by
			from change c left join app_user u on u.id = c.changed_by_user_id
			where knowledge_partner() is not null and (p.skip_reason is not null or p.completed_at is not null)
				and c.table_name = 'deal_todo_progress'
				and c.record = jsonb_build_object('deal_id', p.deal_id, 'todo_key', p.todo_key)
		) attribution on true) end
	)
	from workflow_for_deal(wanted_deal) w
	cross join (select workflow_calendar_active() as active) cutover
	left join lateral current_knowledge_revision(w.id) r on cutover.active;
end;

alter function workflow_plan_for_deal(uuid) set search_path = pg_catalog, next, pg_temp;
alter function deal_step_evidence(uuid) set search_path = pg_catalog, next, pg_temp;

commit;
