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
alter table payment_receipt_email add column if not exists created_payment boolean not null default false
	constraint payment_receipt_email_created_payment_applied check (not created_payment or status in ('applied', 'undone'));
grant update (created_payment) on payment_receipt_email to engine;
commit;

alter table next.payment_receipt_email validate constraint payment_receipt_email_status_check;
alter table next.payment_receipt_email validate constraint payment_receipt_email_status_whole;
