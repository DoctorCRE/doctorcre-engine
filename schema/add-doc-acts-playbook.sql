begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

-- Decision 5 / 03-P1: completing accepted workflow_step steps ticks deal_todo_progress,
-- and background doc_work can mark unambiguous playbook steps done under Doc handled with Undo.
alter table proposal drop constraint if exists proposal_merged_step_decided,
	add constraint proposal_merged_step_decided check (merged_step_id is null or
		(kind in ('next_step', 'workflow_step') and status = 'accepted')) not valid;

create or replace function tick_workflow_step_progress(p_step_id uuid) returns void
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	completed next_step%rowtype;
begin
	select * into completed from next_step
	where id = p_step_id and resolution = 'done' and done_at is not null;
	if not found or completed.deal_id is null then return; end if;
	perform from deal where id = completed.deal_id for no key update;
	insert into deal_todo_progress (deal_id, todo_key, completed_at)
	select distinct completed.deal_id, p.todo_key, completed.done_at
	from proposal p
	where p.deal_id = completed.deal_id
		and p.kind = 'workflow_step'
		and p.status = 'accepted'
		and p.todo_key is not null
		and (p.id = p_step_id or p.merged_step_id = p_step_id)
	order by p.todo_key
	on conflict (deal_id, todo_key) do update
		set completed_at = coalesce(deal_todo_progress.completed_at, excluded.completed_at)
		where deal_todo_progress.completed_at is null
			and deal_todo_progress.skip_reason is null;
end $$;
revoke all on function tick_workflow_step_progress(uuid) from public;
grant execute on function tick_workflow_step_progress(uuid) to engine;

create or replace function complete_next_step(step_id uuid, completed_at timestamptz, reason text, outcome text) returns void
language plpgsql as $$
declare
	completed next_step%rowtype;
	successor_id uuid;
	next_due date;
begin
	perform from deal d join next_step s on s.deal_id = d.id where s.id = step_id for no key update of d;
	update next_step set resolution = 'done', done_at = completed_at, resolution_reason = reason,
		completion_outcome = outcome
	where id = step_id and status = 'open'
	returning * into completed;
	if not found then
		raise exception 'the occurrence has already ended'
			using errcode = 'check_violation', constraint = 'next_step_completion_open';
	end if;
	if completed.deal_id is not null then
		perform tick_workflow_step_progress(step_id);
	end if;
	if completed.repeat_cadence is null then return; end if;

	next_due := next_step_repeat_due(completed.repeat_anchor_on,
		greatest(completed.due_on, (completed_at at time zone 'America/Chicago')::date), completed.repeat_cadence);
	insert into next_step (created_at, what, owner_party_id, due_on, deal_id, party_id, property_id,
		repeat_cadence, repeat_anchor_on, repeat_predecessor_id, purpose)
	values (clock_timestamp(), completed.what, completed.owner_party_id, next_due,
		completed.deal_id, completed.party_id, completed.property_id,
		completed.repeat_cadence, completed.repeat_anchor_on, completed.id, completed.purpose)
	returning id into successor_id;

	insert into activity (id, kind, happened_at, summary)
	values (successor_id, 'note', completed_at, 'Next repeating step due ' || to_char(next_due, 'YYYY-MM-DD') || ': ' || completed.what);
	insert into activity_about (activity_id, deal_id, party_id, property_id)
	values (successor_id, completed.deal_id, completed.party_id, completed.property_id);
end $$;

create or replace function write_auto_deal_todo_result(p_deal_id uuid, p_todo_key text, p_result_summary text,
	p_result_detail text, p_completed_at timestamptz)
returns table (deal_id uuid, todo_key text, status text, completed boolean)
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	acting_job text := nullif(current_setting('engine.job', true), '');
	applicable boolean;
	progress deal_todo_progress;
begin
	if acting_job not in ('mail_capture', 'doc_work') or acting_job is null
		or nullif(current_setting('engine.user_id', true), '') is not null then
		raise insufficient_privilege using message = 'only unattended mail capture or doc work can record an automatic to-do result';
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
	perform set_config('engine.job', acting_job, true);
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
revoke execute on function write_auto_deal_todo_result(uuid, text, text, text, timestamptz) from public;
grant execute on function write_auto_deal_todo_result(uuid, text, text, text, timestamptz) to engine;

create table if not exists doc_handled_playbook_step (
	id uuid primary key default gen_random_uuid(),
	doc_work_id uuid not null references doc_work (id),
	owner_user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	deal_id uuid not null references deal (id),
	todo_key text not null references todo (key),
	completed_at timestamptz not null check (isfinite(completed_at)),
	result_summary text not null check (result_summary ~ '\S' and char_length(result_summary) <= 300),
	result_detail text not null check (result_detail ~ '\S' and char_length(result_detail) <= 2000),
	source_activity_id uuid references activity (id),
	handled_at timestamptz not null default now() check (isfinite(handled_at)),
	undone_at timestamptz check (undone_at is null or isfinite(undone_at)),
	undone_by_user_id uuid references app_user (id),
	foreign key (owner_user_id, is_account_partner) references app_user (id, is_account_partner),
	foreign key (deal_id, todo_key) references deal_todo_progress (deal_id, todo_key),
	unique (doc_work_id, deal_id, todo_key),
	constraint doc_handled_playbook_step_undone check ((undone_at is null) = (undone_by_user_id is null))
);
create index if not exists doc_handled_playbook_step_owner on doc_handled_playbook_step (owner_user_id, handled_at desc, id desc);
create index if not exists doc_handled_playbook_step_progress on doc_handled_playbook_step (deal_id, todo_key);

alter table doc_handled_playbook_step enable row level security;
drop policy if exists doc_handled_playbook_step_owner on doc_handled_playbook_step;
create policy doc_handled_playbook_step_owner on doc_handled_playbook_step
	for select to engine, engine_reader
	using (owner_user_id = knowledge_partner());
drop policy if exists doc_handled_playbook_step_job_read on doc_handled_playbook_step;
create policy doc_handled_playbook_step_job_read on doc_handled_playbook_step
	for select to engine
	using (current_setting('engine.job', true) = 'doc_work');
drop policy if exists doc_handled_playbook_step_job on doc_handled_playbook_step;
create policy doc_handled_playbook_step_job on doc_handled_playbook_step
	for insert to engine
	with check (
		current_setting('engine.job', true) = 'doc_work'
		and undone_at is null
		and undone_by_user_id is null
		and exists (
			select from doc_work w
			where w.id = doc_handled_playbook_step.doc_work_id
				and w.owner_user_id = doc_handled_playbook_step.owner_user_id
				and w.state = 'working'
		)
	);
revoke all on doc_handled_playbook_step from public, engine_reader;
grant select on doc_handled_playbook_step to engine, engine_reader;
grant insert on doc_handled_playbook_step to engine;

create or replace function undo_doc_handled_playbook_step(p_id uuid)
returns text
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
declare
	partner uuid := knowledge_partner();
	handled doc_handled_playbook_step;
	progress deal_todo_progress;
begin
	if partner is null then
		raise insufficient_privilege using message = 'only a direct partner can undo a handled playbook step';
	end if;
	select * into handled from doc_handled_playbook_step
	where id = p_id and owner_user_id = partner;
	if not found then
		return 'not_found';
	end if;
	perform from deal where id = handled.deal_id for no key update;
	select * into handled from doc_handled_playbook_step
	where id = p_id and owner_user_id = partner for update;
	if not found then
		return 'not_found';
	end if;
	if handled.undone_at is not null then
		return 'already_undone';
	end if;
	select * into progress from deal_todo_progress
	where (deal_id, todo_key) = (handled.deal_id, handled.todo_key) for update;
	if not found
		or progress.completed_at is distinct from handled.completed_at
		or progress.skip_reason is not null
		or progress.result_summary is distinct from handled.result_summary
		or progress.result_detail is distinct from handled.result_detail
		or progress.changed_by_user_id is not null
		or progress.changed_by_job is distinct from 'doc_work' then
		return 'version_conflict';
	end if;
	update deal_todo_progress
	set completed_at = null, result_summary = null, result_detail = null
	where (deal_id, todo_key) = (handled.deal_id, handled.todo_key);
	update doc_handled_playbook_step
	set undone_at = now(), undone_by_user_id = partner
	where id = p_id;
	return 'undone';
end $$;
revoke all on function undo_doc_handled_playbook_step(uuid) from public;
grant execute on function undo_doc_handled_playbook_step(uuid) to engine;

alter table doc_preference_signal drop constraint if exists doc_preference_signal_source,
	add constraint doc_preference_signal_source check (
		case when signal in ('rejected_work', 'edited_before_approve') then
			job_kind is not null and source_action_id ~ ('^' || signal || '/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
		else job_kind is null and case
			when signal in ('shorter_drafts_for', 'shorter_drafts_against') then
				source_action_id ~ '^(reply|doc_email|daily)/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})?$'
			when signal = 'rewrite_kept' then
				source_action_id ~ '^(reply|doc_email|daily)/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
			when signal in ('drop_reply', 'drop_reply_too_short') then
				source_action_id ~ '^drop_reply/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*$'
			when signal = 'drop_step' then source_action_id ~ '^drop_step/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*$'
			when signal in ('drop_proposal', 'daily_skip', 'undo_playbook_step') then source_action_id ~ ('^' || signal || '/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
			when signal in ('drop_mark', 'undo_mail_link') then source_action_id ~ ('^' || signal || '/[1-9][0-9]*$')
			else false
		end end
	) not valid;
commit;

alter table next.proposal validate constraint proposal_merged_step_decided;
alter table next.doc_preference_signal validate constraint doc_preference_signal_source;
