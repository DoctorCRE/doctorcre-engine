begin;
set local search_path = next, pg_temp;

insert into job (slug, label) values ('morning_digest', 'Morning summary')
on conflict (slug) do nothing;

create table if not exists morning_digest_preference (
	user_id uuid primary key references app_user,
	is_account_partner boolean not null generated always as (true) stored,
	created_at timestamptz not null default now(),
	enabled boolean not null default false,
	delivery_time time not null default time '07:30'
		constraint morning_digest_delivery_time_morning check (delivery_time < time '12:00'),
	effective_from timestamptz,
	revision integer not null default 1 check (revision >= 1),
	foreign key (user_id, is_account_partner) references app_user (id, is_account_partner)
);

alter table morning_digest_preference enable row level security;
drop policy if exists morning_digest_preference_read on morning_digest_preference;
create policy morning_digest_preference_read on morning_digest_preference for select to engine using (
	current_setting('engine.job', true) = 'morning_digest'
	or (
		user_id = nullif(current_setting('engine.user_id', true), '')::uuid
		and nullif(current_setting('engine.job', true), '') is null
	)
);
drop policy if exists morning_digest_preference_reader on morning_digest_preference;
create policy morning_digest_preference_reader on morning_digest_preference for select to engine_reader using (
	user_id = nullif(current_setting('engine.user_id', true), '')::uuid
);
drop policy if exists morning_digest_preference_insert on morning_digest_preference;
create policy morning_digest_preference_insert on morning_digest_preference for insert to engine with check (
	user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
drop policy if exists morning_digest_preference_update on morning_digest_preference;
create policy morning_digest_preference_update on morning_digest_preference for update to engine using (
	user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
) with check (
	user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);

revoke all on morning_digest_preference from public, engine_reader;
grant select on morning_digest_preference to engine, engine_reader;
grant insert (
	user_id, enabled, delivery_time, effective_from
) on morning_digest_preference to engine;
grant update (
	enabled, delivery_time, effective_from, revision
) on morning_digest_preference to engine;

create table if not exists morning_digest_delivery (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	user_id uuid not null references app_user,
	is_account_partner boolean not null generated always as (true) stored,
	summary_on date not null,
	scheduled_for timestamptz not null,
	dedupe_key text not null unique check (dedupe_key ~ '\S'),
	push_state text not null default 'pending'
		check (push_state in ('pending', 'retry_ready', 'reserved', 'delivered', 'skipped', 'cancelled')),
	push_reserved_at timestamptz,
	push_delivered_at timestamptz,
	push_attempt_count integer not null default 0 check (push_attempt_count >= 0),
	push_payload jsonb,
	push_error text check (push_error is null or push_error ~ '\S'),
	foreign key (user_id, is_account_partner) references app_user (id, is_account_partner),
	constraint morning_digest_delivery_day unique (user_id, summary_on),
	constraint morning_digest_delivery_push_reserved check (
		(push_state in ('reserved', 'delivered') and push_reserved_at is not null and push_payload is not null and push_attempt_count >= 1)
		or (push_state = 'retry_ready' and push_reserved_at is null and push_delivered_at is null and push_payload is not null and push_attempt_count >= 1)
		or (push_state in ('pending', 'skipped', 'cancelled') and push_reserved_at is null and push_delivered_at is null)
	),
	constraint morning_digest_delivery_push_delivered check (
		(push_state = 'delivered') = (push_delivered_at is not null)
	)
);

create index if not exists morning_digest_delivery_pending
	on morning_digest_delivery (summary_on, scheduled_for, id)
	where push_state in ('pending', 'retry_ready', 'reserved');

alter table morning_digest_delivery enable row level security;
drop policy if exists morning_digest_delivery_job on morning_digest_delivery;
create policy morning_digest_delivery_job on morning_digest_delivery to engine using (
	current_setting('engine.job', true) = 'morning_digest'
) with check (
	current_setting('engine.job', true) = 'morning_digest'
);
drop policy if exists morning_digest_delivery_reader on morning_digest_delivery;
create policy morning_digest_delivery_reader on morning_digest_delivery for select to engine_reader using (
	user_id = nullif(current_setting('engine.user_id', true), '')::uuid
);

revoke all on morning_digest_delivery from public, engine_reader;
grant select on morning_digest_delivery to engine, engine_reader;
grant insert (
	user_id, summary_on, scheduled_for, dedupe_key
) on morning_digest_delivery to engine;
grant update (
	push_state, push_reserved_at, push_delivered_at, push_attempt_count, push_payload, push_error
) on morning_digest_delivery to engine;

commit;
