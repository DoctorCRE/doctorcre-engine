begin;
set local lock_timeout = '1s';
set local search_path = next, pg_catalog;

create or replace view commission_split as
with closed as (
	select d.id as deal_id, row_number() over (partition by d.owner_user_id
		order by coalesce(imported.closed_on::timestamp at time zone 'America/Chicago', closure.happened_at), d.id) as number
	from deal d
	left join imported_deal_board imported on imported.deal_id = d.id
		and imported.phase = 'invoiced' and imported.outcome = 'won' and imported.closed_on is not null
		and not exists (
			select from deal_phase_change where deal_id = d.id and phase not in ('closed', 'invoiced')
				and happened_at > coalesce(imported.phase_at, '-infinity')
		)
	left join lateral (
		select happened_at from deal_phase_change where deal_id = d.id and phase <> 'closed'
		order by happened_at desc limit 1
	) last_nonclosed on true
	left join lateral (
		select happened_at from deal_phase_change where deal_id = d.id and phase = 'closed'
			and (last_nonclosed.happened_at is null or happened_at > last_nonclosed.happened_at)
		order by happened_at limit 1
	) closure on true
	where imported.closed_on is not null or closure.happened_at is not null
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

create or replace function invoice_email_transition() returns trigger
language plpgsql as $$
declare
	latest deal_phase_change;
	payment commission_payment;
	acting_job text := nullif(current_setting('engine.job', true), '');
	direct_user boolean := nullif(current_setting('engine.user_id', true), '') is not null
		and acting_job is null;
begin
	if old.status <> 'captured' and (new.deal_id, new.payment_id) is distinct from (old.deal_id, old.payment_id) then
		raise exception 'an applied invoice keeps its target' using errcode = 'check_violation', constraint = 'invoice_email_keeps_target';
	end if;
	if old.status = 'captured' and new.status = 'captured' then return new; end if;
	if not (old.status = 'captured' and new.status = 'applied' or old.status = 'applied' and new.status = 'undone' and direct_user) then
		raise exception 'an invoice applies once and only a user undoes it' using errcode = 'check_violation', constraint = 'invoice_email_status_moves';
	end if;
	if new.status = 'applied' and not direct_user and acting_job is distinct from 'lead_stage' then
		raise exception 'only the lead stages job applies invoices automatically'
			using errcode = 'check_violation', constraint = 'invoice_email_apply_job';
	end if;
	-- FOR UPDATE conflicts with the phase foreign key's KEY SHARE, so every phase writer takes turns with undo.
	perform from deal where id = new.deal_id for update;
	select * into latest from deal_phase_change where deal_id = new.deal_id order by happened_at desc limit 1;
	select * into payment from commission_payment where id = new.payment_id for update;
	if new.status = 'applied' then
		if new.deal_id is null then
			raise exception 'an invoice needs its payment' using errcode = 'check_violation', constraint = 'invoice_email_needs_payment';
		end if;
		if latest.happened_at is null then
			raise exception 'an invoice needs the previous phase for undo' using errcode = 'check_violation', constraint = 'invoice_email_needs_prior_phase';
		end if;
		if not direct_user and not exists (
			select from invoice_email_target(new) target
			where target.deal_id = new.deal_id and target.payment_id = new.payment_id
		) then
			raise exception 'a doubtful invoice waits for a user' using errcode = 'check_violation', constraint = 'invoice_email_needs_user';
		end if;
		select id into new.application_id from invoice_email
		where deal_id = new.deal_id and payment_id = new.payment_id and email_date = new.email_date
			and status in ('applied', 'undone');
		if found then
			new.status := 'attached';
			return new;
		end if;
		new.prior_phase_at := latest.happened_at;
		new.prior_invoiced_on := payment.invoiced_on;
		new.applied_phase_at := greatest(clock_timestamp(), latest.happened_at + interval '1 microsecond');
		insert into deal_phase_change (deal_id, happened_at, phase, reason)
		values (new.deal_id, new.applied_phase_at, 'closed', 'Invoice received');
		update commission_payment set invoiced_on = new.email_date where id = new.payment_id;
		select max(id) into new.payment_change_id from change where table_name = 'commission_payment'
			and record = jsonb_build_object('id', new.payment_id) and (new_value ? 'invoiced_on');
	else
		if payment.received_on is not null then
			raise exception 'a received payment prevents undo' using errcode = 'check_violation', constraint = 'invoice_email_undo_unpaid';
		end if;
		if latest.happened_at is distinct from old.applied_phase_at
			or old.payment_change_id is distinct from (select max(id) from change where table_name = 'commission_payment'
				and record = jsonb_build_object('id', new.payment_id) and new_value ? 'invoiced_on') then
			raise exception 'newer work prevents undo' using errcode = 'check_violation', constraint = 'invoice_email_undo_current';
		end if;
		insert into deal_phase_change (deal_id, happened_at, phase, reason)
		-- A copied Invoiced snapshot can supersede the last recorded phase at that instant.
		select prior.deal_id, greatest(clock_timestamp(), latest.happened_at + interval '1 microsecond'),
			coalesce(imported.phase, prior.phase), 'Invoice close undone'
		from deal_phase_change prior
		left join imported_deal_board imported on imported.deal_id = prior.deal_id and imported.phase_at = prior.happened_at
			and imported.phase = 'invoiced' and imported.outcome = 'won' and imported.closed_on is not null
		where prior.deal_id = old.deal_id and prior.happened_at = old.prior_phase_at;
		update commission_payment set invoiced_on = old.prior_invoiced_on where id = old.payment_id;
	end if;
	return new;
end $$;

commit;
