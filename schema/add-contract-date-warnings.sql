begin;
set local search_path = next, pg_temp;

insert into job (slug, label) values ('contract_date_warnings', 'Contract date warnings')
on conflict (slug) do nothing;

create or replace function valid_warning_offsets(offsets smallint[]) returns boolean
language sql immutable as $$
	select offsets is not null
		and coalesce(array_length(offsets, 1), 0) <= 10
		and not exists (
			select from unnest(offsets) as item(days)
			where item.days is null or item.days < 1 or item.days > 3650
		)
		and not exists (
			select from generate_series(2, coalesce(array_length(offsets, 1), 0)) as idx
			where offsets[idx - 1] <= offsets[idx]
		);
$$;
revoke execute on function valid_warning_offsets(smallint[]) from public;
grant execute on function valid_warning_offsets(smallint[]) to engine, engine_reader;

create table if not exists contract_date_warning_preference (
	user_id uuid primary key references app_user,
	is_account_partner boolean not null generated always as (true) stored,
	created_at timestamptz not null default now(),
	option_notice_offsets smallint[] not null default array[180, 90, 30]::smallint[]
		constraint contract_date_warning_option_notice_offsets check (valid_warning_offsets(option_notice_offsets)),
	lease_end_offsets smallint[] not null default array[365, 180, 90]::smallint[]
		constraint contract_date_warning_lease_end_offsets check (valid_warning_offsets(lease_end_offsets)),
	loi_expiry_offsets smallint[] not null default array[3, 1]::smallint[]
		constraint contract_date_warning_loi_expiry_offsets check (valid_warning_offsets(loi_expiry_offsets)),
	other_offsets smallint[] not null default array[7]::smallint[]
		constraint contract_date_warning_other_offsets check (valid_warning_offsets(other_offsets)),
	delivery_time time not null default time '08:00',
	push_enabled boolean not null default true,
	effective_from timestamptz,
	revision integer not null default 1 check (revision >= 1),
	foreign key (user_id, is_account_partner) references app_user (id, is_account_partner)
);

alter table contract_date_warning_preference enable row level security;
drop policy if exists contract_date_warning_preference_read on contract_date_warning_preference;
create policy contract_date_warning_preference_read on contract_date_warning_preference for select to engine using (
	current_setting('engine.job', true) = 'contract_date_warnings'
	or (
		user_id = nullif(current_setting('engine.user_id', true), '')::uuid
		and nullif(current_setting('engine.job', true), '') is null
	)
);
drop policy if exists contract_date_warning_preference_reader on contract_date_warning_preference;
create policy contract_date_warning_preference_reader on contract_date_warning_preference for select to engine_reader using (
	user_id = nullif(current_setting('engine.user_id', true), '')::uuid
);
drop policy if exists contract_date_warning_preference_insert on contract_date_warning_preference;
create policy contract_date_warning_preference_insert on contract_date_warning_preference for insert to engine with check (
	user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
drop policy if exists contract_date_warning_preference_update on contract_date_warning_preference;
create policy contract_date_warning_preference_update on contract_date_warning_preference for update to engine using (
	user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
) with check (
	user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);

revoke all on contract_date_warning_preference from public, engine_reader;
grant select on contract_date_warning_preference to engine, engine_reader;
grant insert (
	user_id, option_notice_offsets, lease_end_offsets, loi_expiry_offsets, other_offsets,
	delivery_time, push_enabled, effective_from
) on contract_date_warning_preference to engine;
grant update (
	option_notice_offsets, lease_end_offsets, loi_expiry_offsets, other_offsets,
	delivery_time, push_enabled, effective_from, revision
) on contract_date_warning_preference to engine;

create table if not exists contract_date_warning (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	critical_date_id uuid not null references critical_date,
	deal_id uuid not null references deal,
	applicable_due_on date not null,
	offset_days smallint not null check (offset_days between 1 and 3650),
	owner_id uuid not null references app_user,
	warning_on date not null,
	scheduled_for timestamptz not null,
	dedupe_key text not null unique check (dedupe_key ~ '\S'),
	push_state text not null default 'pending'
		check (push_state in ('pending', 'retry_ready', 'reserved', 'delivered', 'skipped', 'cancelled')),
	push_reserved_at timestamptz,
	push_delivered_at timestamptz,
	push_attempt_count integer not null default 0 check (push_attempt_count >= 0),
	push_payload jsonb,
	push_error text check (push_error is null or push_error ~ '\S'),
	constraint contract_date_warning_occurrence unique (critical_date_id, applicable_due_on, offset_days, owner_id),
	constraint contract_date_warning_day check (warning_on = applicable_due_on - offset_days),
	constraint contract_date_warning_push_reserved check (
		(push_state in ('reserved', 'delivered') and push_reserved_at is not null and push_payload is not null and push_attempt_count >= 1)
		or (push_state = 'retry_ready' and push_reserved_at is null and push_delivered_at is null and push_payload is not null and push_attempt_count >= 1)
		or (push_state in ('pending', 'skipped', 'cancelled') and push_reserved_at is null and push_delivered_at is null)
	),
	constraint contract_date_warning_push_delivered check (
		(push_state = 'delivered') = (push_delivered_at is not null)
	)
);

create index if not exists contract_date_warning_pending
	on contract_date_warning (warning_on, scheduled_for, id)
	where push_state in ('pending', 'retry_ready', 'reserved');
create index if not exists contract_date_warning_by_date
	on contract_date_warning (critical_date_id, applicable_due_on, offset_days);

alter table contract_date_warning enable row level security;
drop policy if exists contract_date_warning_job on contract_date_warning;
create policy contract_date_warning_job on contract_date_warning to engine using (
	current_setting('engine.job', true) = 'contract_date_warnings'
) with check (
	current_setting('engine.job', true) = 'contract_date_warnings'
);
drop policy if exists contract_date_warning_reader on contract_date_warning;
create policy contract_date_warning_reader on contract_date_warning for select to engine_reader using (true);

revoke all on contract_date_warning from public, engine_reader;
grant select on contract_date_warning to engine, engine_reader;
grant insert (
	critical_date_id, deal_id, applicable_due_on, offset_days, owner_id,
	warning_on, scheduled_for, dedupe_key
) on contract_date_warning to engine;
grant update (
	push_state, push_reserved_at, push_delivered_at, push_attempt_count, push_payload, push_error
) on contract_date_warning to engine;

commit;
