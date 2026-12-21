begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

-- A partner can undo an applied receipt; it stays recorded so the nightly job never applies it again.
alter table payment_receipt_email drop constraint if exists payment_receipt_email_status_check,
	add constraint payment_receipt_email_status_check check (status in ('captured', 'applied', 'attached', 'undone'));
alter table payment_receipt_email drop constraint if exists payment_receipt_email_status_whole,
	add constraint payment_receipt_email_status_whole check (
		(status = 'captured' and deal_id is null and application_id is null)
		or (status = 'applied' and deal_id is not null and payment_id is not null and application_id is null)
		or (status = 'attached' and deal_id is not null and payment_id is not null)
		or status = 'undone');
alter table payment_receipt_email add column if not exists created_payment boolean not null default false
	constraint payment_receipt_email_created_payment_applied check (not created_payment or status in ('applied', 'undone'));
create unique index if not exists payment_receipt_email_one_application on payment_receipt_email (payment_id)
	where status = 'applied';
grant update (created_payment) on payment_receipt_email to engine;
commit;
