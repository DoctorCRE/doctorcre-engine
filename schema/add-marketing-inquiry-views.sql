begin;
set local search_path = next, pg_catalog;

alter table marketing_inquiry add column if not exists practice_type text
	check (practice_type in ('dental', 'medical', 'veterinary', 'optometry', 'physical_therapy', 'other'));
alter table marketing_inquiry add column if not exists brief_opt_in boolean not null default false;

create table if not exists inquiry_page_view (
	id uuid primary key default gen_random_uuid(),
	link_code text references tracked_link (code),
	viewed_at timestamptz not null default now(),
	is_bot boolean not null default false
);

alter table inquiry_page_view alter column link_code drop not null;

create index if not exists inquiry_page_view_human_time
	on inquiry_page_view (viewed_at, link_code) where not is_bot;

grant select on inquiry_page_view to engine, engine_reader;
grant insert on inquiry_page_view to engine;

commit;
