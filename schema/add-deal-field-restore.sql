begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table if not exists deal_field_restore (
	id uuid primary key default gen_random_uuid(),
	deal_id uuid not null references deal,
	kind text not null check (kind in ('restore', 'undo')),
	source_kind text not null check (source_kind in ('change', 'imported_change', 'multi', 'restore_receipt')),
	source_ref text not null check (source_ref ~ '\S'),
	undoes_restore_id uuid unique,
	undoes_kind text generated always as (case when undoes_restore_id is not null then 'restore' end) stored,
	deal_change_id bigint not null unique references change (id),
	fields jsonb not null check (jsonb_typeof(fields) = 'array' and jsonb_array_length(fields) > 0),
	idempotency_key uuid not null unique,
	actor_user_id uuid not null references app_user,
	created_at timestamptz not null default now(),
	undo_expires_at timestamptz,
	constraint deal_field_restore_target_unique unique (id, deal_id, kind),
	constraint deal_field_restore_undoes_same_deal_restore foreign key (undoes_restore_id, deal_id, undoes_kind)
		references deal_field_restore (id, deal_id, kind),
	constraint deal_field_restore_kind_shape check (
		(kind = 'restore' and undoes_restore_id is null and undo_expires_at is not null and undo_expires_at > created_at
			and source_kind in ('change', 'imported_change', 'multi'))
		or (kind = 'undo' and undoes_restore_id is not null and undo_expires_at is null
			and source_kind = 'restore_receipt')
	)
);

create index if not exists deal_field_restore_deal_created_at
	on deal_field_restore (deal_id, created_at desc, id desc);

alter table deal_field_restore enable row level security;
drop policy if exists deal_field_restore_read on deal_field_restore;
create policy deal_field_restore_read on deal_field_restore
	for select to engine, engine_reader using (true);
drop policy if exists deal_field_restore_insert on deal_field_restore;
create policy deal_field_restore_insert on deal_field_restore
	for insert to engine with check (
		actor_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
		and nullif(current_setting('engine.job', true), '') is null
	);

revoke all on deal_field_restore from public;
grant select on deal_field_restore to engine, engine_reader;
grant insert on deal_field_restore to engine;

commit;
