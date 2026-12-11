begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table deal_todo_progress
	add column if not exists result_summary text,
	add column if not exists result_detail text;

do $$ begin
	if not exists (select from pg_constraint where conrelid = 'deal_todo_progress'::regclass
		and conname = 'deal_todo_progress_result_summary_check') then
		alter table deal_todo_progress add constraint deal_todo_progress_result_summary_check
			check (result_summary is null or result_summary ~ '\S');
	end if;
	if not exists (select from pg_constraint where conrelid = 'deal_todo_progress'::regclass
		and conname = 'deal_todo_progress_result_detail_check') then
		alter table deal_todo_progress add constraint deal_todo_progress_result_detail_check
			check (result_detail is null or result_detail ~ '\S');
	end if;
end $$;

create or replace function write_deal_todo_result(wanted_deal uuid, wanted_todo text, summary text, detail text) returns void
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
begin
	perform from deal where id = wanted_deal for no key update;
	if knowledge_partner() is null or not exists (
		select from workflow_steps_for_deal(wanted_deal) w where w.todo_key = wanted_todo
	) then
		raise exception 'A direct partner must record the result of an applicable to-do' using errcode = 'check_violation';
	end if;
	insert into deal_todo_progress (deal_id, todo_key, result_summary, result_detail)
	values (wanted_deal, wanted_todo, summary, detail)
	on conflict (deal_id, todo_key) do update
	set result_summary = excluded.result_summary, result_detail = excluded.result_detail;
end $$;

create or replace function workflow_plan_for_deal(wanted_deal uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog, next, pg_temp
begin atomic
	select jsonb_build_object(
		'id', w.id, 'version', r.version, 'selector', w.selector, 'deal_kind', w.deal_kind,
		'forecast_kind', case when w.selector = 'renewal' then 'renewal' else w.deal_kind end,
		'state', case when not cutover.active then 'approval_pending'
			when r.version is not null then 'current'
			when exists (select from knowledge_revision past where past.item_id = w.id
				and past.status in ('approved', 'retired') and past.effective_on <= knowledge_business_day())
			then 'unavailable' else 'approval_pending' end,
		'steps', case when r.version is null then '[]'::jsonb else (select coalesce(jsonb_agg(jsonb_build_object(
			'todo_key', s.todo_key, 'phase', s.phase, 'position', s.position, 'label', s.label,
			'completion_mode', todo.completion_mode,
			'track', s.track,
			'notes', case when knowledge_partner() is not null then s.notes end,
			'skipped', p.skip_reason is not null,
			'skip_reason', case when knowledge_partner() is not null then p.skip_reason end,
			'result_summary', case when knowledge_partner() is not null then p.result_summary end,
			'result_detail', case when knowledge_partner() is not null then p.result_detail end,
			'result_by', attribution.result_by,
			'result_at', attribution.result_at,
			'finished_on', (p.completed_at at time zone 'America/Chicago')::date,
			'skip_by', checks.skip_by,
			'checked_by', coalesce(checker.slug, checks.checked_by),
			'legacy_attestation', p.completed_at is not null and todo.completion_mode = 'evidence' and completion.id is null,
			'settled', coalesce(p.settled, false))
			order by array_position(array['pending', 'research', 'site_selection', 'negotiation', 'legal',
				'due_diligence', 'closing', 'closed'], s.phase), s.position), '[]')
		from workflow_steps_for_deal(wanted_deal) selected
		join playbook_step s on (s.workflow_id, s.version, s.todo_key) =
			(selected.workflow_id, selected.version, selected.todo_key)
		join todo on todo.key = s.todo_key
		left join deal_todo_progress p on (p.deal_id, p.todo_key) = (wanted_deal, s.todo_key)
		left join playbook_completion completion on knowledge_partner() is not null and
			(completion.deal_id, completion.todo_key, completion.completed_at) = (p.deal_id, p.todo_key, p.completed_at)
		left join app_user checker on checker.id = completion.changed_by_user_id
		left join lateral (
			select (array_agg(u.slug order by c.id desc) filter (where c.new_value ->> 'skip_reason' = p.skip_reason))[1] as skip_by,
				(array_agg(coalesce(u.slug, c.changed_by_job) order by c.id desc)
					filter (where (c.new_value ->> 'completed_at')::timestamptz = p.completed_at))[1] as checked_by
			from change c left join app_user u on u.id = c.changed_by_user_id
			where knowledge_partner() is not null and (p.skip_reason is not null or p.completed_at is not null)
				and c.table_name = 'deal_todo_progress'
				and c.record = jsonb_build_object('deal_id', p.deal_id, 'todo_key', p.todo_key)
		) checks on true
		left join lateral (
			select coalesce(u.slug, c.changed_by_job) as result_by, c.changed_at as result_at
			from change c left join app_user u on u.id = c.changed_by_user_id
			where knowledge_partner() is not null and (p.result_summary is not null or p.result_detail is not null)
				and c.table_name = 'deal_todo_progress'
				and c.record = jsonb_build_object('deal_id', p.deal_id, 'todo_key', p.todo_key)
				and (c.new_value ->> 'result_summary' is not null or c.new_value ->> 'result_detail' is not null)
			order by c.id desc limit 1
		) attribution on true) end
	)
	from workflow_for_deal(wanted_deal) w
	cross join (select workflow_calendar_active() as active) cutover
	left join lateral current_knowledge_revision(w.id) r on cutover.active;
end;

revoke all on function write_deal_todo_result(uuid, text, text, text) from public;
grant execute on function write_deal_todo_result(uuid, text, text, text) to engine;
revoke all on function workflow_plan_for_deal(uuid) from public;
grant execute on function workflow_plan_for_deal(uuid) to engine, engine_reader;

commit;
