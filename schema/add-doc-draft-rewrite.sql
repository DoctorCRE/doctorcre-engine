begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table if not exists doc_draft_rewrite (
	id uuid primary key,
	owner_user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	created_at timestamptz not null default now(),
	target jsonb not null,
	input jsonb not null,
	state text not null check (state in ('queued', 'working', 'answered', 'failed')),
	claim_id uuid unique,
	claim_until timestamptz,
	result jsonb,
	foreign key (owner_user_id, is_account_partner) references app_user (id, is_account_partner),
	constraint doc_draft_rewrite_target check ((
		target->>'kind' = 'reply'
		and jsonb_typeof(target->'draft_id') = 'string'
		and (target->>'draft_id')::uuid is not null
		and jsonb_typeof(target->'version') = 'number'
		and (target->>'version')::integer > 0
		and target - array['kind', 'draft_id', 'version'] = '{}'
	) is true),
	constraint doc_draft_rewrite_input check ((
		jsonb_typeof(input->'subject') = 'string' and jsonb_typeof(input->'body') = 'string'
		and jsonb_typeof(input->'instruction') = 'string'
		and input - array['subject', 'body', 'instruction'] = '{}'
	) is true),
	constraint doc_draft_rewrite_lease check (
		(state = 'working') = (claim_id is not null) and (state = 'working') = (claim_until is not null)
	),
	constraint doc_draft_rewrite_result check (
		(state = 'answered') = (result is not null) and (result is null or (
			jsonb_typeof(result->'subject') = 'string' and jsonb_typeof(result->'body') = 'string'
			and result - array['subject', 'body'] = '{}'
		) is true)
	)
);
create index if not exists doc_draft_rewrite_active on doc_draft_rewrite (owner_user_id, created_at desc)
	where state in ('queued', 'working');

alter table doc_draft_rewrite enable row level security;
drop policy if exists doc_draft_rewrite_owner on doc_draft_rewrite;
create policy doc_draft_rewrite_owner on doc_draft_rewrite to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
revoke all on doc_draft_rewrite from public, engine_reader;
grant select, insert, delete on doc_draft_rewrite to engine;
grant update (state, claim_id, claim_until, result) on doc_draft_rewrite to engine;
commit;
