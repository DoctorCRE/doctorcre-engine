begin;
set local lock_timeout = '1s';
set local search_path = next, pg_catalog;

create or replace function email_about_a_record() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	wanted uuid := case tg_table_name when 'email' then new.activity_id else old.activity_id end;
begin
	if exists (select from email where activity_id = wanted)
		and not exists (select from activity_about where activity_id = wanted)
		and not exists (
			select from email e where e.activity_id = wanted
				and (exists (select from invoice_mailbox im where im.address = e.sender)
					or exists (select from payment_receipt_mailbox pm where pm.address = e.sender))
		)
		and not exists (
			select from reply_draft_sent_capture c
			join reply_draft_release r using (mailbox_user_id)
			join email e on e.activity_id = c.email_activity_id
			where c.email_activity_id = wanted
				and r.doc_email_draft_id is not null and r.dispatched_at is not null
				and e.subject = r.manifest ->> 'subject'
				and (select array_agg(array[er.kind, er.address::text] order by er.position)
					from email_recipient er where er.activity_id = wanted)
					= array[array['to', r.manifest ->> 'to']]
		) then
		raise check_violation using message = 'an email needs a record, a trusted accounting sender, or a private Doc Sent observation',
			constraint = 'email_about_a_record';
	end if;
	return null;
end $$;

revoke execute on function email_about_a_record() from public;

commit;
