-- A partner can undo an applied receipt; it stays recorded so the nightly job never applies it again.
create unique index concurrently if not exists payment_receipt_email_one_application
	on next.payment_receipt_email (payment_id) where status = 'applied';

begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;
alter table payment_receipt_email drop constraint if exists payment_receipt_email_status_check,
	add constraint payment_receipt_email_status_check
		check (status in ('captured', 'applied', 'attached', 'undone')) not valid;
alter table payment_receipt_email drop constraint if exists payment_receipt_email_status_whole,
	add constraint payment_receipt_email_status_whole check (
		(status = 'captured' and deal_id is null and application_id is null)
		or (status = 'applied' and deal_id is not null and payment_id is not null and application_id is null)
		or (status = 'attached' and deal_id is not null and payment_id is not null)
		or status = 'undone') not valid;
alter table payment_receipt_email add column if not exists created_payment boolean not null default false;
alter table payment_receipt_email drop constraint if exists payment_receipt_email_created_payment_applied,
	add constraint payment_receipt_email_created_payment_applied
		check (not created_payment or status in ('applied', 'undone')) not valid;
grant update (created_payment) on payment_receipt_email to engine;
-- A receipt applied before the flag existed created its installment in the same save.
set local engine.job = 'lead_stage';
update payment_receipt_email r set created_payment = true
where r.status = 'applied' and not r.created_payment and exists (
	select from change applied join change inserted on inserted.saved_in = applied.saved_in
	where applied.table_name = 'payment_receipt_email' and applied.record = jsonb_build_object('id', r.id)
		and applied.action = 'update' and applied.new_value ->> 'status' = 'applied'
		and inserted.table_name = 'commission_payment' and inserted.record = jsonb_build_object('id', r.payment_id)
		and inserted.action = 'insert' and inserted.changed_by_job = 'lead_stage');

-- Removing an installment detaches its undone invoices, which keep their deal.
alter table invoice_email drop constraint if exists invoice_email_target_whole,
	add constraint invoice_email_target_whole check ((deal_id is null) = (payment_id is null)
		or (status in ('undone', 'attached') and deal_id is not null)) not valid;
create or replace function invoice_email_transition() returns trigger
language plpgsql as $$
declare
	latest deal_phase_change;
	payment commission_payment;
	acting_job text := nullif(current_setting('engine.job', true), '');
	direct_user boolean := nullif(current_setting('engine.user_id', true), '') is not null
		and acting_job is null;
begin
	if old.status in ('undone', 'attached') and new.status = old.status and new.deal_id = old.deal_id
		and new.payment_id is null and old.payment_id is not null and (old.status = 'undone'
			or exists (select from invoice_email where id = old.application_id and status = 'undone')) then
		return new;
	end if;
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

alter table next.payment_receipt_email validate constraint payment_receipt_email_status_check;
alter table next.payment_receipt_email validate constraint payment_receipt_email_status_whole;
alter table next.payment_receipt_email validate constraint payment_receipt_email_created_payment_applied;
alter table next.invoice_email validate constraint invoice_email_target_whole;
