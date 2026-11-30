begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table if not exists doc_skill_session (
	conversation_id uuid primary key,
	owner_user_id uuid not null,
	skill text not null,
	deal_id uuid references deal on delete cascade,
	lead_id uuid,
	lead_role text generated always as ('lead') stored,
	completed_position integer,
	completed_at timestamptz,
	constraint doc_skill_session_completed_turn foreign key (conversation_id, completed_position)
		references doc_turn (conversation_id, position),
	constraint doc_skill_session_completion check ((completed_position is null) = (completed_at is null)),
	constraint doc_skill_session_owner_chat foreign key (conversation_id, owner_user_id)
		references doc_conversation (id, owner_user_id) on delete cascade,
	constraint doc_skill_session_lead foreign key (lead_id, lead_role)
		references party_role (party_id, role) on delete cascade,
	constraint doc_skill_session_record check (
		(skill in ('client_website', 'requirement_email', 'compare_lois') and deal_id is not null and lead_id is null)
		or (skill = 'lead_outreach' and deal_id is null and lead_id is not null)
	),
	constraint doc_skill_session_exact unique nulls not distinct (owner_user_id, skill, deal_id, lead_id)
);

alter table doc_skill_session enable row level security;
drop policy if exists doc_skill_session_owner on doc_skill_session;
create policy doc_skill_session_owner on doc_skill_session to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
revoke all on doc_skill_session from public, engine_reader;
grant select on doc_skill_session to engine;
grant insert (conversation_id, owner_user_id, skill, deal_id, lead_id) on doc_skill_session to engine;
grant update (completed_position, completed_at) on doc_skill_session to engine;

commit;
