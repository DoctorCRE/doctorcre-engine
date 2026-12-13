begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table if not exists doc_watch (
	id uuid primary key default gen_random_uuid(),
	owner_user_id uuid not null,
	is_account_partner boolean not null generated always as (true) stored,
	target text not null check (char_length(target) between 1 and 200),
	settings jsonb not null check (jsonb_typeof(settings) = 'object'),
	version integer not null default 1 check (version > 0),
	paused boolean not null default false,
	ended boolean not null default false,
	snoozed_until timestamptz,
	doc_only boolean not null default false,
	note text check (note ~ '\S' and char_length(note) <= 4000),
	note_revision text check (note_revision ~ '^[0-9a-f]{64}$'),
	revision text check (revision ~ '^[0-9a-f]{64}$'),
	checked_at timestamptz,
	history jsonb not null default '[]'::jsonb
		check (jsonb_typeof(history) = 'array' and jsonb_array_length(history) <= 12),
	constraint doc_watch_target check ((settings -> 'key') is not distinct from to_jsonb(target)),
	constraint doc_watch_note check ((note is null) = (note_revision is null)),
	foreign key (owner_user_id, is_account_partner) references app_user (id, is_account_partner)
);
create unique index if not exists doc_watch_active on doc_watch (owner_user_id, target) where not ended;

alter table doc_watch enable row level security;
drop policy if exists doc_watch_owner on doc_watch;
create policy doc_watch_owner on doc_watch to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
revoke all on doc_watch from public, engine_reader;
grant select, insert on doc_watch to engine;
grant update (version, paused, ended, snoozed_until, doc_only, note, note_revision, revision, checked_at, history)
	on doc_watch to engine;
commit;
