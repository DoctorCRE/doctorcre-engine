begin;
set local search_path = next, public;

create function valid_playbook_resources(resources jsonb) returns boolean
language sql immutable
begin atomic
	select case when jsonb_typeof(resources) = 'array' then not exists (
		select from jsonb_array_elements(resources) as resource
		where jsonb_typeof(resource) <> 'object'
			or jsonb_typeof(resource -> 'title') is distinct from 'string'
			or resource ->> 'title' !~ '\S'
			or (resource ? 'guidance' and jsonb_typeof(resource -> 'guidance') <> 'string')
			or (resource ? 'template_key' and (jsonb_typeof(resource -> 'template_key') <> 'string'
				or resource ->> 'template_key' !~ '^[a-z][a-z0-9_]*$'))
			or (resource ? 'href' and (jsonb_typeof(resource -> 'href') <> 'string'
				or resource ->> 'href' !~ '^https://[^[:space:]]+$'))
	) else false end;
end;

revoke all on function valid_playbook_resources(jsonb) from public;
grant execute on function valid_playbook_resources(jsonb) to engine;

alter table playbook_step
	add column owner_role text not null default 'partner'
		check (owner_role in ('partner', 'client', 'counsel', 'vendor', 'lender', 'accounting')),
	add column track text not null default 'main'
		check (track in ('main', 'alongside', 'conditional') or track = 'after_close' and phase = 'closed'),
	add column subtasks text[] not null default '{}'
		check (cardinality(subtasks) = 0 or coalesce(array_ndims(subtasks), 0) = 1 and valid_evidence_locators(subtasks)),
	add column coaching text[] not null default '{}'
		check (cardinality(coaching) = 0 or coalesce(array_ndims(coaching), 0) = 1 and valid_evidence_locators(coaching)),
	add column resources jsonb not null default '[]'
		check (valid_playbook_resources(resources));

grant insert (owner_role, track, subtasks, coaching, resources) on playbook_step to engine;
grant update (owner_role, track, subtasks, coaching, resources) on playbook_step to engine;
grant execute on function valid_evidence_locators(text[]) to engine;
grant execute on function workflow_baseline(), workflow_for_deal(uuid) to engine_reader;

create function valid_playbook_proofs(proofs jsonb) returns boolean
language sql immutable
begin atomic
	select case when jsonb_typeof(proofs) = 'array' then not exists (
		select from jsonb_array_elements(proofs) as proof
		where jsonb_typeof(proof) <> 'object'
			or jsonb_typeof(proof -> 'label') is distinct from 'string'
			or proof ->> 'label' !~ '\S'
			or case when jsonb_typeof(proof -> 'todo_keys') = 'array' then exists (
				select from jsonb_array_elements(proof -> 'todo_keys') as key
				where jsonb_typeof(key) <> 'string' or key #>> '{}' !~ '^[a-z][a-z0-9_]*$'
			) else true end
	) else false end;
end;

revoke all on function valid_playbook_proofs(jsonb) from public;
grant execute on function valid_playbook_proofs(jsonb) to engine;

create function valid_playbook_gates(gates jsonb) returns boolean
language sql immutable
begin atomic
	select case when jsonb_typeof(gates) = 'array' then
		not exists (
			select from jsonb_array_elements(gates) gate
			where jsonb_typeof(gate) <> 'object'
				or coalesce(gate ->> 'key', '') !~ '^[a-z][a-z0-9_]*$'
				or jsonb_typeof(gate -> 'key') is distinct from 'string'
				or coalesce(gate ->> 'label', '') !~ '\S' or jsonb_typeof(gate -> 'label') is distinct from 'string'
				or jsonb_typeof(gate -> 'target_phase') is distinct from 'string'
				or coalesce(gate ->> 'target_phase', '') not in
					('research', 'site_selection', 'negotiation', 'legal', 'due_diligence', 'closing', 'closed')
				or valid_playbook_proofs(gate -> 'all_of') is distinct from true
				or valid_playbook_proofs(gate -> 'any_of') is distinct from true
				or (gate -> 'all_of', gate -> 'any_of') = ('[]'::jsonb, '[]'::jsonb)
		) and jsonb_array_length(gates) = (select count(distinct gate ->> 'key') from jsonb_array_elements(gates) gate)
	else false end;
end;

create function guard_playbook_gates() returns trigger
language plpgsql as $$
begin
	if (new.playbook_gates <> '[]' and not exists (select from workflow where id = new.item_id))
		or (tg_op = 'UPDATE' and old.status <> 'draft' and old.playbook_gates is distinct from new.playbook_gates) then
		raise exception 'Advisories belong to a workflow draft' using errcode = 'check_violation';
	end if;
	return new;
end $$;

revoke all on function valid_playbook_gates(jsonb), guard_playbook_gates() from public;
grant execute on function valid_playbook_gates(jsonb) to engine;

alter table knowledge_revision add column playbook_gates jsonb not null default '[]'
	check (valid_playbook_gates(playbook_gates));
create trigger guard_playbook_gates before insert or update of playbook_gates on knowledge_revision
	for each row execute function guard_playbook_gates();
grant insert (playbook_gates), update (playbook_gates) on knowledge_revision to engine;

create or replace function workflow_steps_for_deal(wanted_deal uuid)
returns table (workflow_id uuid, version integer, selector text, template_state text,
	phase text, "position" integer, todo_key text, label text)
language sql stable security definer set search_path = pg_catalog, next, pg_temp
begin atomic
	with subject as (
		select d.id, w.id as workflow_id, w.selector, client.party_id as client_id,
			pt.slug as practice_type, role.practice_stage
		from deal d
		cross join lateral workflow_for_deal(d.id) w
		left join deal_party client on client.deal_id = d.id and client.role = 'client'
		left join party_role role on role.party_id = client.party_id and role.role = 'client'
		left join client_vertical cv on cv.party_id = client.party_id
		left join practice_type pt on pt.label = cv.vertical
		where d.id = wanted_deal
	)
	select s.workflow_id, r.version, s.selector,
		case when s.selector = 'fallback' then 'deal_type_unknown' else 'current' end,
		p.phase, p.position, p.todo_key, p.label
	from subject s cross join lateral current_knowledge_revision(s.workflow_id) r
	join playbook_step p on (p.workflow_id, p.version) = (s.workflow_id, r.version)
	where p.track in ('main', 'alongside') and (p.common or exists (select from knowledge_scope scope
		where (scope.item_id, scope.version, scope.todo_key) = (p.workflow_id, p.version, p.todo_key)
			and (scope.client_party_id is null or scope.client_party_id = s.client_id)
			and (scope.deal_id is null or scope.deal_id = s.id)
			and (scope.practice_type is null or scope.practice_type = s.practice_type)
			and (scope.practice_stage is null or scope.practice_stage = s.practice_stage)))
	order by array_position(array['pending', 'research', 'site_selection', 'negotiation', 'legal',
		'due_diligence', 'closing', 'closed'], p.phase), p.position;
end;

commit;
