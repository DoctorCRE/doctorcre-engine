-- Per-partner record visit watermarks and acknowledged change sets (#1668).
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table if not exists record_seen (
	user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	record_kind text not null check (record_kind in ('deal', 'lead', 'client', 'vendor')),
	record_id uuid not null,
	last_seen_change_id bigint not null default 0 check (last_seen_change_id >= 0),
	last_seen_at timestamptz not null default now(),
	baseline_established_at timestamptz not null default now(),
	primary key (user_id, record_kind, record_id),
	constraint record_seen_partner_fk foreign key (user_id, is_account_partner)
		references app_user (id, is_account_partner),
	constraint record_seen_times_ordered check (last_seen_at >= baseline_established_at)
);

create table if not exists record_seen_change (
	user_id uuid not null,
	record_kind text not null check (record_kind in ('deal', 'lead', 'client', 'vendor')),
	record_id uuid not null,
	change_source text not null check (change_source in ('change', 'imported')),
	change_key text not null check (change_key ~ '\S'),
	acknowledged_at timestamptz not null default now(),
	primary key (user_id, record_kind, record_id, change_source, change_key),
	constraint record_seen_change_visit_fk foreign key (user_id, record_kind, record_id)
		references record_seen (user_id, record_kind, record_id),
	constraint record_seen_change_key_shape check (
		(change_source = 'change' and change_key ~ '^[1-9][0-9]{0,18}$')
		or (change_source = 'imported'
			and change_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
	)
);

create or replace function record_seen_monotonic() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
	if new.last_seen_change_id < old.last_seen_change_id then
		raise exception 'record visit watermark cannot move backward'
			using errcode = 'check_violation', constraint = 'record_seen_monotonic';
	end if;
	if new.last_seen_at < old.last_seen_at then
		raise exception 'record visit time cannot move backward'
			using errcode = 'check_violation', constraint = 'record_seen_monotonic';
	end if;
	if new.baseline_established_at is distinct from old.baseline_established_at then
		raise exception 'record visit baseline time cannot change'
			using errcode = 'check_violation', constraint = 'record_seen_baseline_immutable';
	end if;
	return new;
end $$;
revoke execute on function record_seen_monotonic() from public;

create or replace trigger record_seen_monotonic before update on record_seen
	for each row execute function record_seen_monotonic();

alter table record_seen enable row level security;
drop policy if exists record_seen_partner_read on record_seen;
create policy record_seen_partner_read on record_seen for select to engine, engine_reader
	using (user_id = knowledge_partner());
drop policy if exists record_seen_partner_insert on record_seen;
create policy record_seen_partner_insert on record_seen for insert to engine
	with check (user_id = knowledge_partner());
drop policy if exists record_seen_partner_update on record_seen;
create policy record_seen_partner_update on record_seen for update to engine
	using (user_id = knowledge_partner())
	with check (user_id = knowledge_partner());

alter table record_seen_change enable row level security;
drop policy if exists record_seen_change_partner_read on record_seen_change;
create policy record_seen_change_partner_read on record_seen_change for select to engine, engine_reader
	using (user_id = knowledge_partner());
drop policy if exists record_seen_change_partner_insert on record_seen_change;
create policy record_seen_change_partner_insert on record_seen_change for insert to engine
	with check (user_id = knowledge_partner());

revoke all on record_seen, record_seen_change from public;
grant select on record_seen, record_seen_change to engine, engine_reader;
grant insert (user_id, record_kind, record_id, last_seen_change_id, last_seen_at, baseline_established_at)
	on record_seen to engine;
grant update (last_seen_change_id, last_seen_at) on record_seen to engine;
grant insert (user_id, record_kind, record_id, change_source, change_key)
	on record_seen_change to engine;

commit;
