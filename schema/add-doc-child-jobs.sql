begin;
set local search_path = next, pg_temp;

create unique index if not exists doc_turn_child_parent on doc_turn (id, owner_user_id, conversation_id);

create table if not exists doc_child_job (
	id uuid primary key default gen_random_uuid(),
	owner_user_id uuid not null,
	conversation_id uuid not null,
	parent_turn_id uuid not null,
	lead_id uuid not null references party on delete cascade,
	queue_position integer not null check (queue_position > 0),
	created_at timestamptz not null default clock_timestamp(),
	idempotency_key uuid not null,
	retry_of uuid unique,
	prompt text not null check (prompt ~ '\S' and char_length(prompt) <= 4000),
	state text not null default 'queued',
	queue_slot integer check (queue_slot between 1 and 5),
	claim_id uuid unique,
	claim_until timestamptz,
	clarification jsonb,
	result_text text check (result_text ~ '\S' and char_length(result_text) <= 8000),
	result_href text generated always as (
		case when state = 'ready' then '/api/engine/doc/child-jobs/' || id::text end
	) stored,
	working_slot smallint check (working_slot in (1, 2)),
	unique (owner_user_id, idempotency_key),
	unique (conversation_id, queue_position),
	unique (owner_user_id, queue_slot),
	unique (id, owner_user_id, conversation_id, parent_turn_id, lead_id),
	foreign key (parent_turn_id, owner_user_id, conversation_id)
		references doc_turn (id, owner_user_id, conversation_id) on delete cascade,
	foreign key (retry_of, owner_user_id, conversation_id, parent_turn_id, lead_id)
		references doc_child_job (id, owner_user_id, conversation_id, parent_turn_id, lead_id),
	check (retry_of is distinct from id),
	check (state in ('queued', 'working', 'needs_answer', 'ready', 'failed', 'cancelled')),
	check ((state in ('queued', 'working', 'needs_answer')) = (queue_slot is not null)),
	check ((state = 'working') = (claim_until is not null)),
	constraint doc_child_job_working_has_slot check ((state = 'working') = (working_slot is not null)),
	check ((state in ('working', 'needs_answer', 'ready', 'failed')) = (claim_id is not null)),
	check ((state = 'ready') = (result_text is not null)),
	check (state <> 'needs_answer' or coalesce(jsonb_typeof(clarification -> 'question') = 'string'
		and clarification ->> 'answer' is null, false))
);
create index if not exists doc_child_job_pending on doc_child_job (owner_user_id, created_at, conversation_id, queue_position)
	where queue_slot is not null;
create unique index if not exists doc_child_job_working_slot on doc_child_job (owner_user_id, working_slot)
	where state = 'working';
create index if not exists doc_child_job_ready_lead on doc_child_job (lead_id, owner_user_id, queue_position)
	where state = 'ready';

alter table doc_child_job enable row level security;
drop policy if exists doc_child_job_owner on doc_child_job;
create policy doc_child_job_owner on doc_child_job to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
drop policy if exists doc_child_job_ready_owner on doc_child_job;
create policy doc_child_job_ready_owner on doc_child_job for select to engine_reader using (
	state = 'ready' and owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
revoke all on doc_child_job from public, engine_reader;
grant select, insert on doc_child_job to engine;
grant update (state, queue_slot, claim_id, claim_until, clarification, result_text, working_slot) on doc_child_job to engine;
grant select (id, lead_id, owner_user_id, queue_position, state, result_text, result_href) on doc_child_job to engine_reader;

commit;
