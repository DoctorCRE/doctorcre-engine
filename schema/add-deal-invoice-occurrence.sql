begin;
set local search_path = next, pg_temp;

create or replace function commission_adds_up() returns trigger
language plpgsql as $$
begin
	perform pg_advisory_xact_lock(hashtextextended('commission ' || new.deal_id, 0));
	if (select sum(p.amount) > min(m.gross)
			from commission m join commission_payment p using (deal_id) where m.deal_id = new.deal_id) then
		raise exception 'payments never add up to more than the gross'
			using errcode = 'check_violation', constraint = 'commission_payments_within_gross';
	end if;
	if (select sum(share) > 1 from commission_share where deal_id = new.deal_id) then
		raise exception 'the others never take more than the whole commission'
			using errcode = 'check_violation', constraint = 'commission_shares_within_whole';
	end if;
	return null;
end $$;

create or replace view commission_split as
with closed as (
	select d.id as deal_id, row_number() over (partition by d.owner_user_id order by last.happened_at, d.id) as number
	from deal d cross join lateral (
		select phase, happened_at from deal_phase_change where deal_id = d.id order by happened_at desc limit 1
	) last
	where last.phase = 'closed'
),
users as (
	select m.deal_id, d.owner_user_id, ladder.partner_user_id,
		coalesce(m.closing_share, (
			select t.closing_share from commission_tier t
			where t.user_id = d.owner_user_id and t.from_deal <= closed.number order by t.from_deal desc limit 1
		)) as closing_share,
		1 - coalesce((select sum(share) from commission_share where deal_id = m.deal_id), 0) as left_share
	from commission m
	join deal d on d.id = m.deal_id
	join lateral (select partner_user_id from commission_tier where user_id = d.owner_user_id limit 1) ladder on true
	left join closed using (deal_id)
),
parts as (
	select s.deal_id, s.party_id, s.kind, s.share, 0 as part, s.id
	from commission_share s join users u on u.deal_id = s.deal_id
	union all
	select deal_id, owner_user_id, 'closing_user', left_share * closing_share, 1, null from users
	union all
	select deal_id, partner_user_id, 'partner', left_share * (1 - closing_share), 2, null from users
)
-- Each amount is the cents its running share adds, so none is negative and together they are the gross.
select p.deal_id, p.party_id, p.kind, p.share,
	round(m.gross * sum(p.share) over running, 2) - round(m.gross * (sum(p.share) over running - p.share), 2) as amount
from parts p join commission m using (deal_id)
window running as (partition by p.deal_id order by p.part, p.id);

create table if not exists deal_invoice (
	id uuid primary key default gen_random_uuid(),
	deal_id uuid not null references deal,
	invoiced_on date not null,
	source_kind text not null check (source_kind in ('imported', 'installment')),
	source_ref text not null check (source_ref ~ '\S'),
	payment_id uuid,
	recorded_at timestamptz not null default now(),
	unique (source_kind, source_ref),
	unique (payment_id),
	foreign key (payment_id, deal_id) references commission_payment (id, deal_id)
);

create index if not exists deal_invoice_deal_day on deal_invoice (deal_id, invoiced_on);

create or replace function check_deal_invoice_payment_day() returns trigger
language plpgsql as $$
begin
	if exists (
		select from deal_invoice i join commission_payment p on (p.id, p.deal_id) = (i.payment_id, i.deal_id)
		where i.id = new.id and i.invoiced_on is distinct from p.invoiced_on
	) then
		raise exception 'an invoice occurrence keeps its installment invoice day'
			using errcode = 'check_violation', constraint = 'deal_invoice_payment_day';
	end if;
	return null;
end $$;

do $$ begin
	execute format('alter function check_deal_invoice_payment_day set search_path = %I, pg_temp', current_schema());
end $$;
revoke execute on function check_deal_invoice_payment_day from public;

drop trigger if exists deal_invoice_payment_day on deal_invoice;
create constraint trigger deal_invoice_payment_day after insert or update on deal_invoice
	initially deferred for each row execute function check_deal_invoice_payment_day();

create or replace view deal_invoiced as
select deal_id, min(invoiced_on) as invoiced_on
from deal_invoice
group by deal_id;

create or replace function sync_deal_invoice() returns trigger
language plpgsql security definer as $$
declare
	target_deal uuid := case when tg_op = 'DELETE' then old.deal_id else new.deal_id end;
	imported_id uuid;
begin
	-- Source rows can arrive in either order. The deal's existing name row serializes their pairing.
	perform from deal_open_name where deal_id = target_deal for update;
	if tg_table_name = 'imported_deal_invoiced' then
		update deal_invoice set source_kind = 'imported', source_ref = 'imported:' || target_deal
		where id = (
			select id from deal_invoice where deal_id = target_deal
				and invoiced_on = new.invoiced_on and source_kind = 'installment'
			order by recorded_at, source_ref limit 1
		);
		if not found then
			insert into deal_invoice (deal_id, invoiced_on, source_kind, source_ref)
			values (target_deal, new.invoiced_on, 'imported', 'imported:' || target_deal);
		end if;
		return null;
	end if;

	if tg_op = 'DELETE' or new.invoiced_on is null then
		update deal_invoice set payment_id = null where payment_id = old.id and source_kind = 'imported';
		delete from deal_invoice where payment_id = old.id and source_kind = 'installment';
		return old;
	end if;

	update deal_invoice set payment_id = null
	where payment_id = new.id and source_kind = 'imported' and invoiced_on <> new.invoiced_on;
	select id into imported_id from deal_invoice where deal_id = target_deal
		and source_kind = 'imported' and payment_id is null and invoiced_on = new.invoiced_on;
	if imported_id is not null then
		delete from deal_invoice where payment_id = new.id and source_kind = 'installment';
		update deal_invoice set payment_id = new.id where id = imported_id;
	else
		insert into deal_invoice (deal_id, invoiced_on, source_kind, source_ref, payment_id)
		values (target_deal, new.invoiced_on, 'installment', new.id::text, new.id)
		on conflict (payment_id) do update set invoiced_on = excluded.invoiced_on;
	end if;
	return null;
end $$;

do $$ begin
	execute format('alter function sync_deal_invoice set search_path = %I, pg_temp', current_schema());
end $$;
revoke execute on function sync_deal_invoice from public;

create or replace trigger sync_deal_invoice after insert on imported_deal_invoiced
	for each row execute function sync_deal_invoice();
create or replace trigger sync_deal_invoice_on_insert after insert on commission_payment
	for each row when (new.invoiced_on is not null) execute function sync_deal_invoice();
create or replace trigger sync_deal_invoice_on_change after update of invoiced_on on commission_payment
	for each row when (old.invoiced_on is distinct from new.invoiced_on) execute function sync_deal_invoice();
create or replace trigger sync_deal_invoice_on_delete before delete on commission_payment
	for each row when (old.invoiced_on is not null) execute function sync_deal_invoice();

-- Installing the source triggers takes the write locks before the backfill reads.
insert into deal_invoice (deal_id, invoiced_on, source_kind, source_ref, payment_id)
select i.deal_id, i.invoiced_on, 'imported', 'imported:' || i.deal_id, p.id
from imported_deal_invoiced i
left join lateral (
	select p.id from commission_payment p
	where p.deal_id = i.deal_id and p.invoiced_on = i.invoiced_on
	order by p.created_at, p.id limit 1
) p on true
on conflict do nothing;

insert into deal_invoice (deal_id, invoiced_on, source_kind, source_ref, payment_id)
select deal_id, invoiced_on, 'installment', id::text, id
from commission_payment where invoiced_on is not null
on conflict do nothing;

create or replace function invoice_email_target(evidence invoice_email)
returns table (deal_id uuid, payment_id uuid)
language sql stable as $$
	with matched_deal as (
		select (array_agg(d.id))[1] as id from deal d
		where invoice_name(d.name) = invoice_name(evidence.deal_name)
			and (evidence.client_name is not null or evidence.property_address is not null)
			and (evidence.client_name is null or exists (
				select from deal_party dp join party p on p.id = dp.party_id
				where dp.deal_id = d.id and dp.role = 'client' and invoice_name(p.name) = invoice_name(evidence.client_name)))
			and (evidence.property_address is null or exists (
				select from deal_property dp join property p on p.id = dp.property_id
				where dp.deal_id = d.id and invoice_name(p.address) = invoice_name(evidence.property_address)))
		having count(*) = 1
	)
	select d.id, (array_agg(p.id))[1] from matched_deal d
	join commission_payment p on p.deal_id = d.id
	where (p.invoiced_on is null or p.invoiced_on = evidence.email_date)
		and exists (select from invoice_mailbox where address = evidence.sender)
		and evidence.occurred_at <= clock_timestamp() and evidence.email_date <= current_date
		and exists (select from deal_phase_change ph where ph.deal_id = d.id)
	group by d.id having count(*) = 1
$$;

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
	) evidence(todo_key, source_kind, source_id, occurred_on, detail)
	order by evidence.todo_key, evidence.occurred_on nulls last, evidence.source_kind, evidence.source_id;
end;

alter function deal_step_evidence(uuid) set search_path = pg_catalog, next, pg_temp;
revoke insert on deal_invoice from engine;
grant select on deal_invoice to engine, engine_reader;

commit;
