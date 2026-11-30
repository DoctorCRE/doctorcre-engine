begin;
set local search_path = next, pg_temp;

alter table home_update
	alter column deal_id drop not null,
	add column if not exists lead_id uuid,
	add column if not exists vendor_id uuid,
	add column if not exists doc_conversation_id uuid,
	add column if not exists doc_turn_id uuid,
	add column if not exists doc_child_job_id uuid,
	add column if not exists event_key uuid,
	add column if not exists lead_role text generated always as ('lead') stored,
	add column if not exists vendor_role text generated always as ('vendor') stored;

do $$ begin
	if not exists (select from pg_constraint where conrelid = 'home_update'::regclass
			and conname = 'home_update_target') then
		alter table home_update
			drop constraint home_update_kind_check,
			add constraint home_update_kind_check check (kind in ('update', 'tour_feedback', 'doc_skill_question', 'doc_skill_result')),
			add constraint home_update_target check (
				(kind in ('update', 'tour_feedback') and deal_id is not null
					and num_nonnulls(lead_id, vendor_id, doc_conversation_id, doc_turn_id, doc_child_job_id, event_key) = 0)
				or (kind in ('doc_skill_question', 'doc_skill_result')
					and num_nonnulls(deal_id, lead_id, vendor_id) = 1
					and doc_conversation_id is not null and doc_turn_id is not null and event_key is not null
					and (case when doc_child_job_id is null then event_key = doc_turn_id else lead_id is not null end))
			),
			add constraint home_update_lead foreign key (lead_id, lead_role)
				references party_role (party_id, role) on delete cascade,
			add constraint home_update_vendor foreign key (vendor_id, vendor_role)
				references party_role (party_id, role) on delete cascade,
			add constraint home_update_doc_turn foreign key (doc_turn_id, user_id, doc_conversation_id)
				references doc_turn (id, owner_user_id, conversation_id) on delete cascade,
			add constraint home_update_doc_child foreign key (doc_child_job_id, user_id, doc_conversation_id, doc_turn_id, lead_id)
				references doc_child_job (id, owner_user_id, conversation_id, parent_turn_id, lead_id) on delete cascade,
			add constraint home_update_event_key unique (user_id, event_key);
	end if;
end $$;

alter table home_update enable row level security;
drop policy if exists home_update_engine on home_update;
create policy home_update_engine on home_update to engine using (
	event_key is null or (
		user_id = nullif(current_setting('engine.user_id', true), '')::uuid
		and nullif(current_setting('engine.job', true), '') is null
	)
);

create or replace view next_partner.home_update with (security_barrier = true) as
	select visible.* from home_update u left join next_step s on s.deal_id = u.deal_id
		and 'deal-item:' || s.id = u.checklist_item_ref
	cross join lateral jsonb_populate_record(u, jsonb_build_object('what',
		case when u.checklist_item_ref like 'deal-item:%' and s.id is null
			then 'A deal checklist item is due. Open the deal checklist for details.'
			else u.what end)) visible
	where u.user_id = nullif(current_setting('engine.user_id', true), '')::uuid;

create table if not exists doc_skill_push_event (
	user_id uuid not null,
	event_key uuid not null,
	reserved_at timestamptz,
	primary key (user_id, event_key),
	foreign key (user_id, event_key) references home_update (user_id, event_key) on delete cascade
);

create index if not exists doc_skill_push_event_pending on doc_skill_push_event (user_id, event_key)
	where reserved_at is null;

alter table doc_skill_push_event enable row level security;
drop policy if exists doc_skill_push_event_owner on doc_skill_push_event;
create policy doc_skill_push_event_owner on doc_skill_push_event to engine using (
	user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
revoke all on doc_skill_push_event from public, engine_reader;
grant select, insert on doc_skill_push_event to engine;
grant update (reserved_at) on doc_skill_push_event to engine;

create or replace function admit_doc_skill_push() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if new.doc_child_job_id is not null then
		if not exists (
			select from doc_child_job j where j.id = new.doc_child_job_id and j.claim_id = new.event_key
				and j.state = case new.kind when 'doc_skill_question' then 'needs_answer' else 'ready' end
		) then
			raise check_violation using constraint = 'home_update_doc_event';
		end if;
	elsif not exists (
		select from doc_skill_session s
		join doc_turn t on t.conversation_id = s.conversation_id and t.owner_user_id = s.owner_user_id
		where t.id = new.doc_turn_id and t.owner_user_id = new.user_id
			and t.state = 'answered'
			and t.answer ->> 'kind' = case new.kind when 'doc_skill_question' then 'clarification' else 'answer' end
			and s.deal_id is not distinct from new.deal_id
			and s.lead_id is not distinct from new.lead_id
			and s.vendor_id is not distinct from new.vendor_id
	) then
		raise check_violation using constraint = 'home_update_doc_event';
	end if;

	insert into doc_skill_push_event (user_id, event_key) values (new.user_id, new.event_key);
	return new;
end $$;
revoke all on function admit_doc_skill_push() from public;

drop trigger if exists admit_doc_skill_push on home_update;
create trigger admit_doc_skill_push after insert on home_update
	for each row when (new.event_key is not null) execute function admit_doc_skill_push();

commit;
