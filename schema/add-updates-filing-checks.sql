begin;
set local search_path = next, pg_temp;

create table if not exists updates_filing_check (
	change_id bigint not null references change,
	user_id uuid not null references app_user,
	checked_at timestamptz not null default now(),
	primary key (change_id, user_id)
);

alter table updates_filing_check enable row level security;
drop policy if exists updates_filing_check_partner on updates_filing_check;
create policy updates_filing_check_partner on updates_filing_check for select to engine, engine_reader
	using (user_id = knowledge_partner());
drop policy if exists updates_filing_check_write on updates_filing_check;
create policy updates_filing_check_write on updates_filing_check for insert to engine
	with check (user_id = knowledge_partner());

grant select on updates_filing_check to engine, engine_reader;
grant insert (change_id, user_id) on updates_filing_check to engine;

commit;
