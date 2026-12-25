\set ON_ERROR_STOP on
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

-- Who an offer to introduce was made to. Null when nobody recorded it.
alter table party_link add column if not exists recipient_user_id uuid references app_user;
alter table party_link drop constraint if exists party_link_recipient_of_an_offer,
	add constraint party_link_recipient_of_an_offer check (recipient_user_id is null or kind = 'can_introduce') not valid;
alter table party_link validate constraint party_link_recipient_of_an_offer;
grant update (recipient_user_id) on party_link to engine;

-- One question to a connector about one target. The Home step holds the work, and a connector has one open ask across both partners.
create table if not exists connector_ask (
	id uuid primary key default gen_random_uuid(),
	created_at timestamptz not null default now(),
	connector_party_id uuid not null references party,
	target_party_id uuid not null references party,
	requested_by_user_id uuid not null references app_user,
	assigned_to_user_id uuid not null references app_user,
	basis text not null check (basis in ('offer', 'recheck', 'acquaintance', 'roster')),
	party_link_id uuid references party_link on delete set null,
	next_step_id uuid not null unique references next_step,
	response text check (response in ('will_introduce', 'use_my_name', 'not_now', 'doesnt_know', 'step_closed')),
	answered_at timestamptz,
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	constraint connector_ask_changed_by_a_user_or_a_job check (
		num_nonnulls(changed_by_user_id, changed_by_job) = 1 and (changed_by_job is not null or changed_for_user_id is null)),
	constraint connector_ask_two_parties check (connector_party_id <> target_party_id),
	constraint connector_ask_answer_has_a_time check ((response is null) = (answered_at is null))
);
create unique index if not exists connector_ask_one_open on connector_ask (connector_party_id) where response is null;
create index if not exists connector_ask_by_target on connector_ask (target_party_id);
create or replace trigger stamp_change before insert or update on connector_ask
	for each row execute function stamp_change();
create or replace trigger record_change after insert or update or delete on connector_ask
	for each row execute function record_change('id');

-- A step ended anywhere closes its ask. An answer is saved before its step ends, and reopening a step never reopens the ask.
create or replace function close_connector_ask() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	update connector_ask set response = 'step_closed', answered_at = now()
	where next_step_id = new.id and response is null;
	return null;
end $$;
revoke execute on function close_connector_ask() from public;
create or replace trigger close_connector_ask after update on next_step
	for each row when (old.resolution is null and new.resolution is not null) execute function close_connector_ask();

-- A connector's leave to use their name once, with one target, by one partner.
create table if not exists name_permission (
	id uuid primary key default gen_random_uuid(),
	ask_id uuid not null references connector_ask on delete cascade,
	connector_party_id uuid not null references party,
	target_party_id uuid not null references party,
	granted_to_user_id uuid not null references app_user,
	channel text not null check (channel in ('call', 'text', 'email', 'in_person')),
	granted_on date not null,
	-- The first day the name can no longer be used.
	expires_on date not null,
	used_at timestamptz,
	revoked_at timestamptz,
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	constraint name_permission_changed_by_a_user_or_a_job check (
		num_nonnulls(changed_by_user_id, changed_by_job) = 1 and (changed_by_job is not null or changed_for_user_id is null)),
	constraint name_permission_two_parties check (connector_party_id <> target_party_id),
	constraint name_permission_lasts_at_most_60_days check (expires_on > granted_on and expires_on <= granted_on + 60),
	constraint name_permission_ends_once check (num_nonnulls(used_at, revoked_at) <= 1)
);
create unique index if not exists name_permission_one_live on name_permission
	(connector_party_id, target_party_id, granted_to_user_id) where used_at is null and revoked_at is null;
create or replace trigger stamp_change before insert or update on name_permission
	for each row execute function stamp_change();
create or replace trigger record_change after insert or update or delete on name_permission
	for each row execute function record_change('id');

create or replace function name_permission_ends_for_good() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	raise exception 'a used or revoked permission never comes back'
		using errcode = 'check_violation', constraint = 'name_permission_ends_for_good';
end $$;
revoke execute on function name_permission_ends_for_good() from public;
create or replace trigger name_permission_ends_for_good before update on name_permission
	for each row when ((old.used_at is not null and new.used_at is distinct from old.used_at)
		or (old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at))
	execute function name_permission_ends_for_good();

-- A dismissed introduction stays dismissed when a later job finds the same one in the same email.
create table if not exists introduction_dismissal (
	activity_id uuid not null references activity,
	vendor_id uuid not null references party,
	introduced_party_id uuid not null references party,
	made_by text not null check (made_by in ('vendor', 'team', 'client')),
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	constraint introduction_dismissal_changed_by_a_user_or_a_job check (
		num_nonnulls(changed_by_user_id, changed_by_job) = 1 and (changed_by_job is not null or changed_for_user_id is null)),
	primary key (activity_id, vendor_id, introduced_party_id, made_by),
	constraint introduction_dismissal_two_parties check (vendor_id <> introduced_party_id)
);
create or replace trigger stamp_change before insert or update on introduction_dismissal
	for each row execute function stamp_change();
create or replace trigger record_change after insert or update or delete on introduction_dismissal
	for each row execute function record_change('activity_id', 'vendor_id', 'introduced_party_id', 'made_by');

-- Both partners review introductions found in either mailbox (owner ruling, 2026-12-24).
drop policy if exists doc_judgment_shared_introduction on doc_judgment_job;
create policy doc_judgment_shared_introduction on doc_judgment_job for select to engine
	using (kind = 'introduction' and state = 'answered' and knowledge_partner() is not null);

-- Runs when merge_party records the merge, before it deduplicates or repoints anything.
create or replace function merge_connector() returns trigger
language plpgsql security definer set search_path = pg_catalog, next, pg_temp as $$
begin
	-- The ask goes or closes before its step ends, so close_connector_ask finds nothing to close.
	with gone as (
		delete from connector_ask
		where (connector_party_id, target_party_id) in ((new.id, new.survivor_id), (new.survivor_id, new.id))
		returning next_step_id
	)
	update next_step s set resolution = 'cancelled', resolved_at = now(), resolution_reason = 'The two records were merged'
	from gone where s.id = gone.next_step_id and s.status = 'open';
	with closed as (
		update connector_ask d set response = 'step_closed', answered_at = now()
		where d.connector_party_id = new.id and d.response is null
			and exists (select from connector_ask s where s.connector_party_id = new.survivor_id and s.response is null)
		returning next_step_id
	)
	update next_step s set resolution = 'cancelled', resolved_at = now(), resolution_reason = 'The two records were merged'
	from closed where s.id = closed.next_step_id and s.status = 'open';
	-- Of two live permissions that become one, the later to expire stays, so an expired one never ends a usable one.
	update name_permission ended set revoked_at = now()
	from name_permission d join name_permission s on s.granted_to_user_id = d.granted_to_user_id
		and s.connector_party_id = case d.connector_party_id when new.id then new.survivor_id else d.connector_party_id end
		and s.target_party_id = case d.target_party_id when new.id then new.survivor_id else d.target_party_id end
	where new.id in (d.connector_party_id, d.target_party_id) and d.used_at is null and d.revoked_at is null
		and s.used_at is null and s.revoked_at is null
		and ended.id = case when d.expires_on > s.expires_on then s.id else d.id end;
	delete from introduction_dismissal
	where (vendor_id, introduced_party_id) in ((new.id, new.survivor_id), (new.survivor_id, new.id));
	delete from introduction_dismissal d using introduction_dismissal s
	where new.id in (d.vendor_id, d.introduced_party_id) and s.activity_id = d.activity_id and s.made_by = d.made_by
		and s.vendor_id = case d.vendor_id when new.id then new.survivor_id else d.vendor_id end
		and s.introduced_party_id = case d.introduced_party_id when new.id then new.survivor_id else d.introduced_party_id end;
	return null;
end $$;
revoke execute on function merge_connector() from public;
create or replace trigger merge_connector after insert on merged_party
	for each row execute function merge_connector();

grant select on connector_ask, name_permission, introduction_dismissal to engine, engine_reader;
grant insert, update (response, answered_at) on connector_ask to engine;
grant insert, update (used_at, revoked_at) on name_permission to engine;
grant insert, delete on introduction_dismissal to engine;

commit;
