begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table if not exists doc_action_policy (
	action_kind text primary key constraint doc_action_policy_configurable check (action_kind in ('filing', 'next_step')),
	locked_choice text constraint doc_action_policy_choice check (locked_choice in ('current_rules', 'always_ask'))
);
insert into doc_action_policy (action_kind) values ('filing'), ('next_step') on conflict (action_kind) do nothing;

create table if not exists doc_action_preference (
	owner_user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	action_kind text not null references doc_action_policy,
	choice text not null constraint doc_action_preference_choice check (choice in ('current_rules', 'always_ask')),
	primary key (owner_user_id, action_kind),
	foreign key (owner_user_id, is_account_partner) references app_user (id, is_account_partner)
);

alter table doc_action_policy enable row level security;
alter table doc_action_preference enable row level security;
drop policy if exists doc_action_policy_read on doc_action_policy;
create policy doc_action_policy_read on doc_action_policy for select to engine using (
	nullif(current_setting('engine.job', true), '') is null
	and exists (select from app_user where
		id = nullif(current_setting('engine.user_id', true), '')::uuid and is_account_partner)
);
drop policy if exists doc_action_policy_owner on doc_action_policy;
create policy doc_action_policy_owner on doc_action_policy for update to engine using (
	nullif(current_setting('engine.job', true), '') is null
	and exists (select from app_user where
		id = nullif(current_setting('engine.user_id', true), '')::uuid and is_account_partner and slug = 'joe')
);
drop policy if exists doc_action_preference_owner on doc_action_preference;
create policy doc_action_preference_owner on doc_action_preference to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
revoke all on doc_action_policy, doc_action_preference from public, engine_reader;
grant select on doc_action_policy, doc_action_preference to engine;
grant update (locked_choice) on doc_action_policy to engine;
grant insert (owner_user_id, action_kind, choice), update (choice), delete on doc_action_preference to engine;

commit;
