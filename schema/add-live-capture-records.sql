begin;
set local lock_timeout = '5s';
set local search_path = next, pg_temp;

create table if not exists calendar_occurrence (
	user_id uuid not null references app_user,
	key text not null check (key ~ '^[a-f0-9]{16}$'),
	revision integer not null check (revision >= 1),
	status text not null check (status in ('scheduled', 'moved', 'cancelled')),
	starts_at timestamptz not null,
	ends_at timestamptz not null,
	observed_at timestamptz not null,
	primary key (user_id, key),
	check (ends_at >= starts_at)
);

grant select, insert on calendar_occurrence to engine;
grant update (revision, status, starts_at, ends_at, observed_at) on calendar_occurrence to engine;
grant select on calendar_occurrence to engine_reader;

create table if not exists call_purpose (
	activity_id uuid not null,
	activity_kind text generated always as ('call') stored,
	deal_id uuid not null references deal,
	todo_key text not null references todo,
	participant_party_ids uuid[] not null check (cardinality(participant_party_ids) >= 1),
	primary key (activity_id, deal_id, todo_key),
	foreign key (activity_id, activity_kind) references activity (id, kind)
);

grant insert on call_purpose to engine;
grant select on call_purpose to engine_reader;

drop policy if exists call_capture_todo_read on todo;
create policy call_capture_todo_read on todo for select to engine using (
	current_setting('engine.job', true) = 'call_capture'
	and exists (
		select from app_user
		where id = nullif(current_setting('engine.user_id', true), '')::uuid and is_account_partner
	)
);

create or replace function propose_critical_dates(wanted uuid) returns void
language sql
begin atomic
	insert into critical_date (deal_id, kind, due_on, source, lease_version_id, option_number)
	select wanted, dates.kind, dates.due_on, 'Signed lease', l.id, null
	from current_lease l cross join lateral (values
		('lease_end', l.expiration_on), ('rent_start', l.rent_starts_on),
		('lease_commencement', l.commencement_on)
	) dates(kind, due_on)
	where dates.due_on is not null and (
		l.deal_id = wanted or (dates.kind = 'lease_end'
			and l.lease_id = (select renews_lease_id from deal where id = wanted))
	)
	on conflict do nothing;
	insert into critical_date (deal_id, kind, due_on, source, lease_version_id, option_number)
	select wanted, 'option_notice', o.notice_on, 'Signed lease option', l.id, o.number
	from current_lease l join lease_option o on o.lease_version_id = l.id where l.deal_id = wanted or l.lease_id = (select renews_lease_id from deal where id = wanted)
	on conflict do nothing;
	insert into critical_date (deal_id, kind, due_on, source, offer_id)
	select deal_id, 'loi_expiry', expires_on, 'Offer round', id from offer
	where deal_id = wanted and expires_on is not null and status = 'open'
	on conflict do nothing;
end;

revoke all on function propose_critical_dates(uuid) from public;
grant execute on function propose_critical_dates(uuid) to engine;

create or replace function deal_step_evidence(wanted_deal uuid)
returns table (todo_key text, source_kind text, source_id text, occurred_on date, detail text)
language sql stable security definer
begin atomic
	with payments as (
		select id, amount, received_on from commission_payment where deal_id = wanted_deal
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
		select 'invoice_recorded', 'deal_invoice',
			case when i.payment_id is not null then i.payment_id::text else i.source_ref end, i.invoiced_on,
			case i.source_kind when 'imported' then 'Imported invoice date' else 'Installment invoice' end
		from deal_invoice i where i.deal_id = wanted_deal and isfinite(i.invoiced_on)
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
		union all
		select cp.todo_key, 'call_report', cp.activity_id::text,
			(a.happened_at at time zone 'America/Chicago')::date, 'Call with consent and a named purpose'
		from call_purpose cp join activity a on a.id = cp.activity_id
		where cp.deal_id = wanted_deal
			and exists (select from activity_about ab where ab.activity_id = cp.activity_id and ab.deal_id = cp.deal_id)
	) evidence(todo_key, source_kind, source_id, occurred_on, detail)
	order by evidence.todo_key, evidence.occurred_on nulls last, evidence.source_kind, evidence.source_id;
end;

alter function deal_step_evidence(uuid) set search_path = pg_catalog, next, pg_temp;
revoke all on function deal_step_evidence(uuid) from public;
grant execute on function deal_step_evidence(uuid) to engine, engine_reader;

commit;
