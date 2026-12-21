begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create or replace function current_and_future_observation_markets(wanted_item uuid default null) returns setof uuid
language sql stable
begin atomic
	with timeline as (
		select r.*, lead(effective_on) over (partition by r.item_id order by r.version) as next_day
		from knowledge_revision r join knowledge_item i on i.id = r.item_id and i.kind = 'market_observation'
		where r.status in ('approved', 'retired') and (wanted_item is null or r.item_id = wanted_item)
	)
	select distinct s.market_id
	from timeline r join knowledge_scope s using (item_id, version)
	where r.status = 'approved' and (r.next_day is null or r.next_day > greatest(r.effective_on, knowledge_business_day()));
end;

alter function current_and_future_observation_markets(uuid) set search_path = pg_catalog, next, pg_temp;
revoke all on function current_and_future_observation_markets(uuid) from public;

drop policy if exists snapshot_pin_prepare on playbook_snapshot_revision;
create policy snapshot_pin_prepare on playbook_snapshot_revision for insert to engine with check (
	exists (select from playbook_snapshot p where p.id = snapshot_id and p.released_at is null
		and p.prepared_by_user_id = knowledge_partner() and p.xmin = pg_current_xact_id()::xid)
	and exists (select from knowledge_item i
		cross join lateral current_knowledge_revision(i.id) r
		where i.private_to_user_id is null and (r.item_id, r.version) =
			(playbook_snapshot_revision.item_id, playbook_snapshot_revision.version))
);

create or replace function workflow_steps_for_deal(wanted_deal uuid)
returns table (workflow_id uuid, version integer, selector text, template_state text,
	phase text, "position" integer, todo_key text, label text)
language sql stable security definer
begin atomic
	with subject as materialized (
		select d.id, w.id as workflow_id, w.selector, client.party_id as client_id,
			pt.slug as practice_type, role.practice_stage, r.version
		from deal d
		cross join lateral workflow_for_deal(d.id) w
		cross join lateral current_knowledge_revision(w.id) r
		left join deal_party client on client.deal_id = d.id and client.role = 'client'
		left join party_role role on role.party_id = client.party_id and role.role = 'client'
		left join client_vertical cv on cv.party_id = client.party_id
		left join practice_type pt on pt.label = cv.vertical
		where d.id = wanted_deal
	)
	select s.workflow_id, s.version, s.selector,
		case when s.selector = 'fallback' then 'deal_type_unknown' else 'current' end,
		p.phase, p.position, p.todo_key, p.label
	from subject s
	join playbook_step p on (p.workflow_id, p.version) = (s.workflow_id, s.version)
	where p.track in ('main', 'alongside') and (p.common or exists (select from knowledge_scope scope
		where (scope.item_id, scope.version, scope.todo_key) = (p.workflow_id, p.version, p.todo_key)
			and (scope.client_party_id is null or scope.client_party_id = s.client_id)
			and (scope.deal_id is null or scope.deal_id = s.id)
			and (scope.practice_type is null or scope.practice_type = s.practice_type)
			and (scope.practice_stage is null or scope.practice_stage = s.practice_stage)))
	order by array_position(array['pending', 'research', 'site_selection', 'negotiation', 'legal',
		'due_diligence', 'closing', 'closed'], p.phase), p.position;
end;

alter function workflow_steps_for_deal(uuid) set search_path = pg_catalog, next, pg_temp;
revoke all on function workflow_steps_for_deal(uuid) from public;
grant execute on function workflow_steps_for_deal(uuid) to engine, engine_reader;

commit;
