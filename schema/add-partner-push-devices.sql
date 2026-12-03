begin;
set local lock_timeout = '5s';

select pg_advisory_xact_lock(hashtextextended('next.partner_push_device', 0));

do $$ begin
	if not exists (select from pg_constraint
		where conrelid = 'doctorcre_auth.session'::regclass and conname = 'session_push_identity') then
		alter table doctorcre_auth.session add constraint session_push_identity unique (id, "userId", origin);
	end if;
	if not exists (select from pg_constraint
		where conrelid = 'doctorcre_auth."user"'::regclass and conname = 'user_push_identity') then
		alter table doctorcre_auth."user" add constraint user_push_identity unique (id, partner_user_id);
	end if;
end $$;

create or replace view next.partner_push_session as
select s.id as session_id, s."userId" as auth_user_id, p.app_user_id as user_id,
       s.origin, s."expiresAt" as expires_at
from doctorcre_auth.session s join doctorcre_auth.partner p on p.auth_user_id = s."userId";

create table if not exists next.partner_push_device (
	id uuid primary key default gen_random_uuid(),
	user_id uuid not null,
	session_id text not null,
	auth_user_id text not null,
	origin text not null,
	installation_id uuid not null,
	generation integer not null check (generation > 0),
	state text not null check (state in ('active', 'revoked', 'expired')),
	endpoint text,
	p256dh text,
	auth text,
	key_version text,
	check ((state = 'active' and endpoint is not null and p256dh is not null
		and auth is not null and key_version is not null)
		or (state <> 'active' and num_nonnulls(endpoint, p256dh, auth, key_version) = 0)),
	foreign key (session_id, auth_user_id, origin)
		references doctorcre_auth.session (id, "userId", origin) on delete cascade,
	foreign key (auth_user_id, user_id)
		references doctorcre_auth."user" (id, partner_user_id) on delete cascade,
	unique (session_id, installation_id),
	unique (id, user_id)
);
create unique index if not exists partner_push_endpoint_owner on next.partner_push_device (endpoint) where state = 'active';
create index if not exists partner_push_recipient on next.partner_push_device (user_id, origin) where state = 'active';

create table if not exists next.partner_push_command (
	session_id text not null references doctorcre_auth.session (id) on delete cascade,
	command_id uuid not null,
	fingerprint text not null,
	installation_id uuid not null,
	generation integer not null check (generation > 0),
	state text not null check (state in ('active', 'revoked')),
	primary key (session_id, command_id)
);

create table if not exists next.partner_push_event (
	id uuid not null,
	user_id uuid not null references next.app_user,
	target_ref text check (target_ref ~ '^al1_[A-Za-z0-9_-]{1,120}$'),
	update_id uuid,
	foreign key (update_id, user_id) references next.home_update (id, user_id) on delete cascade,
	primary key (id, user_id)
);

create table if not exists next.partner_push_delivery (
	event_id uuid not null,
	user_id uuid not null,
	device_id uuid not null,
	generation integer not null check (generation > 0),
	attempts integer not null default 0 check (attempts between 0 and 5),
	state text not null default 'pending'
		check (state in ('pending', 'sending', 'accepted', 'failed', 'gone', 'unknown', 'skipped')),
	next_due_at timestamptz,
	check ((state in ('pending', 'sending')) = (next_due_at is not null)),
	check (state in ('pending', 'skipped') or attempts > 0),
	foreign key (event_id, user_id) references next.partner_push_event on delete cascade,
	foreign key (device_id, user_id) references next.partner_push_device (id, user_id) on delete cascade,
	primary key (event_id, device_id)
);
create index if not exists partner_push_due on next.partner_push_delivery (next_due_at)
	where next_due_at is not null;
create index if not exists partner_push_delivery_device on next.partner_push_delivery (device_id, user_id);

create table if not exists next.deal_watch_cursor (
	user_id uuid primary key references next.app_user on delete cascade,
	snapshot pg_snapshot not null,
	material_floor timestamptz not null,
	catch_up_after timestamptz
);
create table if not exists next.deal_watch_subscription (
	user_id uuid not null references next.app_user on delete cascade,
	deal_id uuid not null references next.deal on delete cascade,
	state text not null check (state in ('watching', 'paused', 'removed')),
	include_self boolean not null default true,
	material_floor timestamptz not null,
	floor_snapshot pg_snapshot,
	primary key (user_id, deal_id)
);
create table if not exists next.deal_watch_delivery (
	user_id uuid not null references next.app_user on delete cascade,
	deal_id uuid not null references next.deal on delete cascade,
	source_key text not null check (source_key ~ '\S'),
	update_id uuid,
	foreign key (update_id, user_id) references next.home_update (id, user_id) on delete cascade,
	primary key (user_id, deal_id, source_key)
);

revoke all on next.partner_push_session, next.partner_push_device, next.partner_push_command,
	next.partner_push_event, next.partner_push_delivery, next.deal_watch_cursor,
	next.deal_watch_subscription, next.deal_watch_delivery from public, engine_reader;
grant select on next.partner_push_session to engine;
grant select, insert, update on next.partner_push_device, next.partner_push_delivery,
	next.deal_watch_cursor, next.deal_watch_subscription, next.deal_watch_delivery to engine;
grant select, insert on next.partner_push_event, next.partner_push_command to engine;

commit;
