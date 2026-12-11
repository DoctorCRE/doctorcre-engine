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
			select from email_mailbox m join activity a on a.id = m.activity_id
			where m.activity_id = wanted and a.changed_by_job = 'mail_capture'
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
		raise check_violation using message = 'an email needs a record, a mail capture mailbox binding, a trusted accounting sender, or a private Doc Sent observation',
			constraint = 'email_about_a_record';
	end if;
	return null;
end $$;

revoke execute on function email_about_a_record() from public;

create or replace function router_deal_workflow_todos(p_deal_id uuid)
returns table (todo_key text, phase text, label text, completed boolean, skipped boolean,
	partner_edited boolean, result_summary text)
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	capturing boolean := current_setting('engine.job', true) is not distinct from 'mail_capture';
begin
	if capturing then
		perform set_config('engine.job', 'workflow_suggestions', true);
	elsif knowledge_partner() is null then
		return;
	end if;

	return query
	select s.todo_key, s.phase, s.label, p.completed_at is not null,
		p.skip_reason is not null, p.changed_by_user_id is not null, p.result_summary
	from workflow_steps_for_deal(p_deal_id) s
	left join deal_todo_progress p on (p.deal_id, p.todo_key) = (p_deal_id, s.todo_key)
	order by array_position(array['pending', 'research', 'site_selection', 'negotiation', 'legal',
		'due_diligence', 'closing', 'closed'], s.phase), s.position, s.todo_key;

	if capturing then
		perform set_config('engine.job', 'mail_capture', true);
	end if;
end $$;

create or replace function write_auto_deal_todo_result(p_deal_id uuid, p_todo_key text, p_result_summary text,
	p_result_detail text, p_completed_at timestamptz)
returns table (deal_id uuid, todo_key text, status text, completed boolean)
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	applicable boolean;
	progress deal_todo_progress;
begin
	if current_setting('engine.job', true) is distinct from 'mail_capture'
		or nullif(current_setting('engine.user_id', true), '') is not null then
		raise insufficient_privilege using message = 'only unattended mail capture can record an automatic to-do result';
	end if;
	if (p_result_summary ~ '\S' and char_length(p_result_summary) <= 300
		and p_result_detail ~ '\S' and char_length(p_result_detail) <= 2000) is not true then
		raise check_violation using message = 'automatic to-do results require a summary and detail within their length limits';
	end if;

	perform from deal where id = p_deal_id for update;
	if not found then
		raise no_data_found using message = 'deal not found';
	end if;

	perform set_config('engine.job', 'workflow_suggestions', true);
	select exists (select from workflow_steps_for_deal(p_deal_id) s where s.todo_key = p_todo_key) into applicable;
	perform set_config('engine.job', 'mail_capture', true);
	if not applicable then
		raise check_violation using message = 'automatic results require an applicable to-do',
			constraint = 'deal_todo_progress_applicable';
	end if;

	select p.* into progress from deal_todo_progress p
	where (p.deal_id, p.todo_key) = (p_deal_id, p_todo_key);
	if progress.skip_reason is not null then
		return query select p_deal_id, p_todo_key, 'skipped_preserved'::text, progress.completed_at is not null;
	elsif progress.changed_by_user_id is not null then
		return query select p_deal_id, p_todo_key, 'partner_preserved'::text, progress.completed_at is not null;
	else
		insert into deal_todo_progress as p (deal_id, todo_key, completed_at, result_summary, result_detail)
		values (p_deal_id, p_todo_key, p_completed_at, p_result_summary, p_result_detail)
		on conflict on constraint deal_todo_progress_pkey do update set
			result_summary = excluded.result_summary, result_detail = excluded.result_detail,
			completed_at = coalesce(p.completed_at, excluded.completed_at)
		where p.skip_reason is null and p.changed_by_user_id is null
		returning p.* into progress;
		return query select p_deal_id, p_todo_key, 'saved'::text, progress.completed_at is not null;
	end if;
end $$;

revoke execute on function router_deal_workflow_todos(uuid),
	write_auto_deal_todo_result(uuid, text, text, text, timestamptz) from public;
grant execute on function router_deal_workflow_todos(uuid) to engine, engine_reader;
grant execute on function write_auto_deal_todo_result(uuid, text, text, text, timestamptz) to engine;

commit;
