begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

do $$
begin
	if not exists (
		select from pg_constraint where conrelid = 'doc_skill_session'::regclass
			and conname = 'doc_skill_session_vendor'
	) then
		alter table doc_skill_session
			add column vendor_id uuid,
			add column vendor_role text generated always as ('vendor') stored,
			drop constraint doc_skill_session_record,
			drop constraint doc_skill_session_exact,
			add constraint doc_skill_session_vendor foreign key (vendor_id, vendor_role)
				references party_role (party_id, role) on delete cascade,
			add constraint doc_skill_session_record check (
				num_nonnulls(deal_id, lead_id, vendor_id) = 1 and (
					(skill in ('client_website', 'requirement_email', 'compare_lois') and deal_id is not null)
					or (skill = 'lead_outreach' and lead_id is not null)
					or (skill = 'vendor_outreach' and vendor_id is not null)
				)
			),
			add constraint doc_skill_session_exact unique nulls not distinct (owner_user_id, skill, deal_id, lead_id, vendor_id);
	end if;
end;
$$;

grant insert (vendor_id) on doc_skill_session to engine;

alter table doc_skill_session
	alter constraint doc_skill_session_lead deferrable initially immediate,
	alter constraint doc_skill_session_vendor deferrable initially immediate;

create or replace function vendor_outreach_session(wanted_vendor uuid)
returns table (conversation_id uuid, state text, completed_at text)
language sql stable security definer
begin atomic
	select s.conversation_id,
		case when t.state in ('queued', 'working', 'waiting') then 'working'
			when t.state = 'answered' and t.position = s.completed_position then 'done'
			when t.answer ->> 'kind' = 'clarification'
				or (t.confirmation_key is null and jsonb_typeof(t.answer -> 'proposal') = 'object')
				then 'needs_input'
			else 'idle'
		end,
		case when t.state = 'answered' and t.position = s.completed_position
			then to_jsonb(s.completed_at) #>> '{}' end
	from doc_skill_session s
	join lateral (
		select t.state, t.position, t.answer, t.confirmation_key
		from doc_turn t
		where t.conversation_id = s.conversation_id and t.owner_user_id = s.owner_user_id
			and not t.cancelled_while_waiting
			and not coalesce(t.context ? 'second_opinion_of', false)
			and not coalesce(t.context @> '{"standing_job":true}'::jsonb, false)
		order by t.position desc limit 1
	) t on true
	where s.vendor_id = wanted_vendor and s.skill = 'vendor_outreach'
		and s.owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
		and nullif(current_setting('engine.job', true), '') is null;
end;
revoke all on function vendor_outreach_session(uuid) from public;
grant execute on function vendor_outreach_session(uuid) to engine, engine_reader;

commit;
