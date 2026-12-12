begin;
set local lock_timeout = '1s';
set local search_path = next, pg_catalog;

-- Exact words stay in the mailbox, separate from the shared progress summary.
create table if not exists deal_todo_mail_proof (
	deal_id uuid not null,
	todo_key text not null,
	workflow_id uuid not null,
	version integer not null,
	activity_id uuid not null references email,
	evidence text not null check (length(evidence) between 10 and 2000),
	completed boolean not null,
	primary key (deal_id, todo_key, activity_id),
	foreign key (deal_id, todo_key) references deal_todo_progress,
	foreign key (workflow_id, version, todo_key) references playbook_step
);
alter table deal_todo_mail_proof enable row level security;
drop policy if exists read_workflow_proof on deal_todo_mail_proof;
create policy read_workflow_proof on deal_todo_mail_proof for select to engine, engine_reader using (
	current_setting('engine.job', true) = 'mail_capture' or exists (
		select from email_mailbox m join activity_about aa on aa.activity_id = m.activity_id
		where m.user_id = knowledge_partner() and m.activity_id = deal_todo_mail_proof.activity_id
			and aa.deal_id = deal_todo_mail_proof.deal_id
	)
);
drop policy if exists capture_workflow_proof on deal_todo_mail_proof;
create policy capture_workflow_proof on deal_todo_mail_proof for insert to engine with check (
	current_setting('engine.job', true) = 'mail_capture' and exists (
		select from email e join activity_about aa on aa.activity_id = e.activity_id
		where e.activity_id = deal_todo_mail_proof.activity_id and aa.deal_id = deal_todo_mail_proof.deal_id
			and (strpos(e.subject, evidence) > 0 or strpos(e.body, evidence) > 0)
	)
);
grant select on deal_todo_mail_proof to engine, engine_reader;
grant insert on deal_todo_mail_proof to engine;

drop function if exists router_deal_workflow_todos(uuid);
create or replace function router_deal_workflow_todos(p_deal_id uuid)
returns table (todo_key text, phase text, label text, completed boolean, skipped boolean,
	partner_edited boolean, result_summary text, workflow_id uuid, version integer)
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
		p.skip_reason is not null, p.changed_by_user_id is not null, p.result_summary, s.workflow_id, s.version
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
	elsif progress.completed_at is not null then
		return query select p_deal_id, p_todo_key, 'completion_preserved'::text, true;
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
