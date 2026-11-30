begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table if not exists doc_standing_job (
	id uuid primary key default gen_random_uuid(),
	owner_user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	instruction text not null check (instruction ~ '\S' and char_length(instruction) <= 4000),
	schedule_kind text not null,
	start_on date,
	weekday_mask smallint,
	local_time time not null check (local_time < '24:00' and extract(second from local_time) = 0),
	schedule_from timestamptz not null,
	conversation_id uuid,
	paused boolean not null,
	version integer not null default 1 check (version > 0),
	unique (id, owner_user_id),
	constraint doc_standing_job_schedule check (
		(schedule_kind = 'once' and start_on is not null and isfinite(start_on)
			and start_on between date '0001-01-01' and date '9999-12-31' and weekday_mask is null)
		or (schedule_kind = 'weekly' and start_on is null and weekday_mask is not null and weekday_mask between 1 and 127)
	),
	foreign key (owner_user_id, is_account_partner) references app_user (id, is_account_partner),
	constraint doc_standing_job_owner_chat foreign key (conversation_id, owner_user_id)
		references doc_conversation (id, owner_user_id)
);

create table if not exists doc_standing_occurrence (
	id uuid primary key default gen_random_uuid(),
	run_order bigint generated always as identity,
	job_id uuid not null,
	owner_user_id uuid not null,
	job_version integer not null check (job_version > 0),
	instruction text not null check (instruction ~ '\S' and char_length(instruction) <= 4000),
	conversation_id uuid,
	scheduled_for timestamptz,
	manual_key uuid,
	skipped integer not null check (skipped >= 0),
	queued_at timestamptz not null,
	finished_at timestamptz,
	result_conversation_id uuid,
	turn_id uuid unique,
	unique (job_id, scheduled_for),
	unique (job_id, manual_key),
	constraint doc_standing_occurrence_origin check (
		(scheduled_for is not null and manual_key is null)
		or (scheduled_for is null and manual_key is not null and skipped = 0)
	),
	constraint doc_standing_occurrence_result check (
		result_conversation_id is null or
		(finished_at is not null and (conversation_id is null or result_conversation_id = conversation_id))
	),
	foreign key (turn_id, owner_user_id) references doc_turn (id, owner_user_id) on delete cascade,
	foreign key (job_id, owner_user_id) references doc_standing_job (id, owner_user_id) on delete cascade,
	foreign key (conversation_id, owner_user_id) references doc_conversation (id, owner_user_id),
	foreign key (result_conversation_id, owner_user_id) references doc_conversation (id, owner_user_id)
);
create unique index if not exists doc_standing_occurrence_one_active on doc_standing_occurrence (job_id) where finished_at is null;
create index if not exists doc_standing_occurrence_latest on doc_standing_occurrence (job_id, run_order desc);

alter table doc_standing_job enable row level security;
alter table doc_standing_occurrence enable row level security;
drop policy if exists doc_standing_job_owner on doc_standing_job;
create policy doc_standing_job_owner on doc_standing_job to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
drop policy if exists doc_standing_occurrence_owner on doc_standing_occurrence;
create policy doc_standing_occurrence_owner on doc_standing_occurrence to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
revoke all on doc_standing_job, doc_standing_occurrence from public, engine_reader;
grant select, insert on doc_standing_job, doc_standing_occurrence to engine;
grant delete on doc_standing_job to engine;
grant update (instruction, schedule_kind, start_on, weekday_mask, local_time, schedule_from, conversation_id, paused, version)
	on doc_standing_job to engine;
grant update (finished_at, result_conversation_id, turn_id) on doc_standing_occurrence to engine;

create or replace function settle_doc_standing_turn() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	update doc_standing_occurrence
	set finished_at = clock_timestamp(),
		result_conversation_id = case when new.state = 'answered' then new.conversation_id end
	where turn_id = new.id and owner_user_id = new.owner_user_id and finished_at is null;
	return null;
end $$;
revoke all on function settle_doc_standing_turn() from public;
drop trigger if exists settle_doc_standing_turn on doc_turn;
create trigger settle_doc_standing_turn after update of state on doc_turn
	for each row when (old.state is distinct from new.state and new.state in ('answered', 'failed', 'cancelled')
		and new.context @> '{"standing_job":true}'::jsonb)
	execute function settle_doc_standing_turn();

commit;
