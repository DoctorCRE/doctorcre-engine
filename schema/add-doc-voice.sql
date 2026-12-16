begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table if not exists doc_voice_curator (
	singleton boolean primary key default true check (singleton),
	user_id uuid not null,
	partner boolean generated always as (true) stored,
	foreign key (user_id, partner) references app_user (id, is_account_partner)
);
create table if not exists doc_voice_private (
	id uuid primary key default gen_random_uuid(),
	owner_user_id uuid not null default knowledge_partner(),
	activity_id uuid not null,
	audience text not null check (audience in ('client','vendor','lead','internal','other')),
	purpose text not null check (purpose in ('first','reply','follow_up','correction')),
	sample text not null check (sample ~ '\S' and char_length(sample) <= 1200),
	unique (owner_user_id, activity_id),
	foreign key (activity_id, owner_user_id) references email_mailbox (activity_id, user_id)
	  on delete cascade
);
create table if not exists doc_voice_house (
	id uuid primary key default gen_random_uuid(),
	kind text not null check (kind in ('example','profile')),
	audience text check (audience in ('client','vendor','lead','internal','other')),
	purpose text check (purpose in ('first','reply','follow_up','correction')),
	sample text not null check (sample ~ '\S' and char_length(sample) <= 1200),
	check ((kind = 'example' and audience is not null and purpose is not null)
	    or (kind = 'profile' and audience is null and purpose is null))
);
create unique index if not exists doc_voice_one_profile on doc_voice_house (kind) where kind = 'profile';

alter table doc_voice_curator enable row level security;
alter table doc_voice_private enable row level security;
alter table doc_voice_house enable row level security;
revoke all on doc_voice_curator, doc_voice_private, doc_voice_house from public, engine_reader, engine;
grant select on doc_voice_curator to engine;
grant select, delete on doc_voice_private, doc_voice_house to engine;
grant insert (activity_id, audience, purpose, sample) on doc_voice_private to engine;
grant insert (kind, audience, purpose, sample) on doc_voice_house to engine;

drop policy if exists curator_self on doc_voice_curator;
create policy curator_self on doc_voice_curator for select to engine
	using (user_id = knowledge_partner());
drop policy if exists own_examples on doc_voice_private;
create policy own_examples on doc_voice_private to engine
	using (owner_user_id = knowledge_partner())
	with check (owner_user_id = knowledge_partner());
drop policy if exists partner_style on doc_voice_house;
create policy partner_style on doc_voice_house for select to engine
	using (knowledge_partner() is not null);
drop policy if exists publish_style on doc_voice_house;
create policy publish_style on doc_voice_house for insert to engine
	with check (exists (select from doc_voice_curator where user_id = knowledge_partner()));
drop policy if exists withdraw_style on doc_voice_house;
create policy withdraw_style on doc_voice_house for delete to engine
	using (exists (select from doc_voice_curator where user_id = knowledge_partner()));
commit;
