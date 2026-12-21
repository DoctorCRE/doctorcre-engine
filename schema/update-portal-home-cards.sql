-- Run as the owner: psql -X -v ON_ERROR_STOP=1 -f schema/update-portal-home-cards.sql
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table home_update drop constraint home_update_checklist_due_date,
	add constraint home_update_checklist_due_date check (
		((checklist_item_ref is null or checklist_item_ref like 'client-portal:%') = (due_on is null))
		and (kind = 'update' or checklist_item_ref is null)
	) not valid;

create or replace function portal_log_activity(wanted_deal uuid, contact uuid, notice_kind text, subject_id uuid, detail text)
returns uuid language plpgsql set search_path = next, pg_temp as $$
declare
	entry_id uuid;
	summary text := case notice_kind
		when 'message' then 'New client portal message'
		when 'upload' then 'A client uploaded a requested file'
	end;
	client_name text := coalesce((
		select nullif(btrim(portal_clip_text(name, 80)), '') from party where id = contact
	), 'A client');
	preview text := portal_clip_text(detail, 160);
begin
	perform set_config('engine.user_id', '', true);
	perform set_config('engine.job', 'client_portal', true);
	insert into activity (kind, happened_at, from_party_id, summary)
	values ('note', statement_timestamp(), contact, summary) returning id into entry_id;
	insert into activity_about (activity_id, deal_id) values (entry_id, wanted_deal);
	insert into home_update (user_id, deal_id, what, checklist_item_ref)
	select u.id, wanted_deal,
		case notice_kind
			when 'message' then concat(client_name, ' sent a portal message',
				case when preview is not null then format(': "%s"', preview) end)
			when 'upload' then format('%s uploaded %s', client_name, preview)
		end,
		'client-portal:' || notice_kind || ':' || subject_id
	from app_user u
	where u.is_account_partner
	order by u.id;
	return entry_id;
end $$;
revoke execute on function portal_log_activity(uuid, uuid, text, uuid, text) from public;

create or replace function portal_record_upload(wanted_session text, wanted_request uuid, wanted_attempt uuid,
	wanted_quarantine_key text, wanted_bytes integer, wanted_sha256 text, wanted_mime text)
returns table (upload_id uuid, activity_id uuid, deal_id uuid, owner_user_id uuid, created boolean)
language plpgsql security definer set search_path = next, pg_temp as $$
declare
	request portal_document_request;
	saved portal_upload;
	entry_id uuid;
	new_upload boolean := false;
begin
	select r.* into request from portal_document_request r where r.id = wanted_request;
	if not found or portal_write_party(wanted_session, request.deal_id) is distinct from request.party_id then return; end if;

	select r.* into request from portal_document_request r
	where (r.id, r.deal_id, r.party_id) = (wanted_request, request.deal_id, request.party_id) for update;
	if not found then return; end if;

	select u.* into saved from portal_upload u where (u.request_id, u.attempt) = (request.id, wanted_attempt);
	if found then
		if (saved.quarantine_key, saved.bytes, saved.sha256, saved.mime)
			is distinct from (wanted_quarantine_key, wanted_bytes, wanted_sha256, wanted_mime) then return; end if;
	else
		if request.state <> 'requested' or not coalesce(wanted_mime = any(request.accepted_types), false) then return; end if;
		saved.id := gen_random_uuid();
		entry_id := portal_log_activity(request.deal_id, request.party_id, 'upload', saved.id, request.label);
		insert into portal_upload (id, request_id, deal_id, uploaded_by, attempt, quarantine_key, bytes, sha256, mime, state, activity_id)
		values (saved.id, request.id, request.deal_id, request.party_id, wanted_attempt, wanted_quarantine_key, wanted_bytes,
			wanted_sha256, wanted_mime, 'in_review', entry_id) returning * into saved;
		update portal_document_request set state = 'in_review', review_note = null where id = request.id;
		new_upload := true;
	end if;
	return query select saved.id, saved.activity_id, d.id, d.owner_user_id, new_upload
		from deal d where d.id = request.deal_id;
end $$;

create or replace function portal_send_message(wanted_session text, wanted_deal uuid, message_body text, wanted_key uuid)
returns table (message_id uuid, activity_id uuid, deal_id uuid, owner_user_id uuid, sent_at timestamptz, created boolean)
language plpgsql security definer set search_path = next, pg_temp as $$
declare
	contact uuid := portal_write_party(wanted_session, wanted_deal);
	saved portal_message;
	entry_id uuid;
	new_message boolean := false;
begin
	if contact is null then return; end if;
	perform pg_advisory_xact_lock(hashtextextended(concat('portal message ', wanted_deal, ' ', contact, ' ', wanted_key), 0));
	select m.* into saved from portal_message m
	where (m.deal_id, m.author_party_id, m.idempotency_key) = (wanted_deal, contact, wanted_key);
	if not found then
		saved.id := gen_random_uuid();
		entry_id := portal_log_activity(wanted_deal, contact, 'message', saved.id,
			btrim(split_part(ltrim(message_body, E' \t\r\n'), E'\n', 1), E' \t\r'));
		insert into portal_message (id, deal_id, author_party_id, body, idempotency_key, activity_id)
		values (saved.id, wanted_deal, contact, message_body, wanted_key, entry_id) returning * into saved;
		new_message := true;
	end if;
	return query select saved.id, saved.activity_id, d.id, d.owner_user_id, saved.sent_at, new_message
		from deal d where d.id = wanted_deal;
end $$;

drop function if exists portal_log_activity(uuid, uuid, text);

commit;

begin;
set local lock_timeout = '1s';
alter table next.home_update validate constraint home_update_checklist_due_date;
commit;
