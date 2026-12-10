begin;
set local lock_timeout = '1s';
set local search_path = next, pg_catalog;

-- Payment receipt evidence comes from mail; only an applied receipt dates a payment.
create table if not exists payment_receipt_mailbox (
	address email_address primary key,
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	constraint payment_receipt_mailbox_changed_by_a_user_or_a_job
		check (num_nonnulls(changed_by_user_id, changed_by_job) = 1
			and (changed_by_job is not null or changed_for_user_id is null))
);

create table if not exists payment_receipt_email (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	evidence_ref text not null unique check (evidence_ref ~ '\S'),
	sender email_address not null,
	deal_or_client_name text not null check (deal_or_client_name ~ '\S'),
	amount numeric(14,2) not null check (amount > 0),
	occurred_at timestamptz not null,
	-- The sender's calendar date can differ from the date in UTC.
	email_date date not null,
	status text not null default 'captured' check (status in ('captured', 'applied', 'attached')),
	deal_id uuid references deal,
	payment_id uuid,
	application_id uuid references payment_receipt_email,
	foreign key (payment_id, deal_id) references commission_payment (id, deal_id),
	constraint payment_receipt_email_date_matches_time check (isfinite(occurred_at) and isfinite(email_date)
		and abs(email_date - (occurred_at at time zone 'UTC')::date) <= 1),
	constraint payment_receipt_email_target_whole check ((deal_id is null) = (payment_id is null)),
	constraint payment_receipt_email_status_whole check (
		(status = 'captured' and deal_id is null and application_id is null)
		or (status = 'applied' and deal_id is not null and payment_id is not null and application_id is null)
		or (status = 'attached' and deal_id is not null and payment_id is not null)),
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	constraint payment_receipt_email_changed_by_a_user_or_a_job
		check (num_nonnulls(changed_by_user_id, changed_by_job) = 1
			and (changed_by_job is not null or changed_for_user_id is null))
);

create index if not exists payment_receipt_email_queue on payment_receipt_email (status, occurred_at, id)
	where status = 'captured';

create or replace function payment_receipt_email_target(evidence payment_receipt_email)
returns table (deal_id uuid, payment_id uuid)
language sql stable as $$
	with eligible_receipt as (
		select invoice_name(evidence.deal_or_client_name) as name
		where exists (select from payment_receipt_mailbox where address = evidence.sender)
			and evidence.occurred_at <= clock_timestamp() and evidence.email_date <= current_date
	),
	deal_candidates as (
		select d.id, rank() over (order by (invoice_name(d.name) = e.name) desc) as priority
		from eligible_receipt e cross join deal d
		where invoice_name(d.name) = e.name
			or right(invoice_name(d.name), length(e.name) + 3) = ' - ' || e.name
			or exists (
				select from deal_party dp join party p on p.id = dp.party_id
				where dp.deal_id = d.id and dp.role = 'client' and invoice_name(p.name) = e.name)
	),
	matched_deal as (
		select (array_agg(id))[1] as id from deal_candidates where priority = 1 having count(*) = 1
	),
	payment_candidates as (
		select p.deal_id, p.id, rank() over (order by (p.received_on is null) desc) as priority
		from matched_deal d join commission_payment p on p.deal_id = d.id
		where p.amount = evidence.amount
			and (p.received_on = evidence.email_date
				or (p.received_on is null and p.invoiced_on <= evidence.email_date))
	)
	select p.deal_id, (array_agg(p.id))[1] from payment_candidates p
	where p.priority = 1 group by p.deal_id having count(*) = 1
	union all
	select d.id, null::uuid from matched_deal d
	where not exists (select from commission_payment p where p.deal_id = d.id)
		and exists (select from deal_invoiced di where di.deal_id = d.id and di.invoiced_on <= evidence.email_date)
$$;

create or replace trigger stamp_change before insert or update on payment_receipt_mailbox
	for each row execute function stamp_change();
create or replace trigger record_change after insert or update or delete on payment_receipt_mailbox
	for each row execute function record_change('address');

create or replace trigger stamp_change before insert or update on payment_receipt_email
	for each row execute function stamp_change();
create or replace trigger record_change after insert or update or delete on payment_receipt_email
	for each row execute function record_change('id');

-- The owner manages trusted senders; the Engine captures facts and records the application separately.
grant select on payment_receipt_mailbox, payment_receipt_email to engine, engine_reader;
revoke insert, update, delete on payment_receipt_mailbox, payment_receipt_email from engine;
grant insert (id, created_at, evidence_ref, sender, deal_or_client_name, amount, occurred_at, email_date)
	on payment_receipt_email to engine;
grant update (status, deal_id, payment_id, application_id) on payment_receipt_email to engine;
revoke execute on function payment_receipt_email_target(payment_receipt_email) from public;
grant execute on function payment_receipt_email_target(payment_receipt_email) to engine, engine_reader;

commit;
