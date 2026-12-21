begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

-- 01-P1 / 13-F1 / 13-F6: each Engine scheduled job and Mac job's latest run, with recent runs, for System health and Joe's stopped-job email.
insert into job (slug, label) values ('job_health', 'Job health') on conflict (slug) do nothing;

create table if not exists job_health (
	id uuid primary key default gen_random_uuid(),
	job_name text not null check (job_name ~ '^[a-z0-9][a-z0-9_.-]{0,79}$'),
	source text not null check (source in ('engine_cron', 'mac_job')),
	owner_user_id uuid references app_user (id),
	last_started_at timestamptz not null check (isfinite(last_started_at)),
	last_finished_at timestamptz not null check (isfinite(last_finished_at) and last_finished_at >= last_started_at),
	last_ok_at timestamptz check (last_ok_at is null or isfinite(last_ok_at)),
	last_outcome text not null check (last_outcome in ('ok', 'failed')),
	-- failureKind() tokens only: a SQLSTATE or an error class name, never a message.
	last_failure_kind text check (last_failure_kind ~ '^[A-Za-z0-9_.:-]{1,80}$'),
	consecutive_failures integer not null default 0 check (consecutive_failures >= 0),
	commit_sha text check (commit_sha ~ '^[0-9a-f]{7,40}$'),
	expected_interval_minutes integer check (expected_interval_minutes > 0 and expected_interval_minutes <= 43200),
	alert_open boolean not null default false,
	last_alerted_at timestamptz check (last_alerted_at is null or isfinite(last_alerted_at)),
	updated_at timestamptz not null default now() check (isfinite(updated_at)),
	unique nulls not distinct (job_name, owner_user_id),
	constraint job_health_failure_evidence check ((last_outcome = 'failed') = (last_failure_kind is not null)),
	constraint job_health_failure_count check ((last_outcome = 'failed') = (consecutive_failures > 0))
);

create table if not exists job_run (
	id uuid primary key default gen_random_uuid(),
	job_name text not null check (job_name ~ '^[a-z0-9][a-z0-9_.-]{0,79}$'),
	source text not null check (source in ('engine_cron', 'mac_job')),
	owner_user_id uuid references app_user (id),
	started_at timestamptz not null check (isfinite(started_at)),
	finished_at timestamptz not null check (isfinite(finished_at) and finished_at >= started_at),
	outcome text not null check (outcome in ('ok', 'failed')),
	failure_kind text check (failure_kind ~ '^[A-Za-z0-9_.:-]{1,80}$'),
	commit_sha text check (commit_sha ~ '^[0-9a-f]{7,40}$'),
	unique nulls not distinct (job_name, owner_user_id, started_at),
	constraint job_run_failure_evidence check ((outcome = 'failed') = (failure_kind is not null))
);
create index if not exists job_run_recent on job_run (job_name, started_at desc);

alter table job_health enable row level security;
alter table job_run enable row level security;
drop policy if exists job_health_read on job_health;
create policy job_health_read on job_health for select to engine, engine_reader using (true);
drop policy if exists job_health_job_insert on job_health;
create policy job_health_job_insert on job_health for insert to engine
	with check (nullif(current_setting('engine.job', true), '') is not null);
drop policy if exists job_health_job_update on job_health;
create policy job_health_job_update on job_health for update to engine
	using (nullif(current_setting('engine.job', true), '') is not null);
drop policy if exists job_run_read on job_run;
create policy job_run_read on job_run for select to engine, engine_reader using (true);
drop policy if exists job_run_job_insert on job_run;
create policy job_run_job_insert on job_run for insert to engine
	with check (nullif(current_setting('engine.job', true), '') is not null);
drop policy if exists job_run_job_prune on job_run;
create policy job_run_job_prune on job_run for delete to engine
	using (nullif(current_setting('engine.job', true), '') is not null);
revoke all on job_health, job_run from public;
grant select on job_health, job_run to engine, engine_reader;
grant insert on job_health, job_run to engine;
grant update (source, last_started_at, last_finished_at, last_ok_at, last_outcome,
	last_failure_kind, consecutive_failures, commit_sha, expected_interval_minutes, alert_open,
	last_alerted_at, updated_at) on job_health to engine;
grant delete on job_run to engine;

commit;
