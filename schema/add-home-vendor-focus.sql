begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table if not exists home_vendor_focus (
	user_id uuid not null references app_user(id),
	day date not null check (isfinite(day)),
	kind text not null,
	first_id uuid,
	second_id uuid,
	choice text not null,
	unique nulls not distinct (user_id, day, kind, first_id, second_id),
	constraint home_vendor_focus_choice_shape check (
		(kind = 'day' and first_id is null and second_id is null and choice in ('exit', 'wrap'))
		or (kind = 'meeting' and first_id is not null and second_id is null and choice in ('skip', 'invited'))
		or (kind = 'intro' and first_id is not null and second_id is not null and first_id < second_id
			and choice in ('skip', 'not_fit', 'introduced'))
		or (kind = 'quiet' and first_id is not null and second_id is null and choice = 'followed_up')
	)
);

create unique index if not exists home_vendor_focus_permanent_intro
	on home_vendor_focus (user_id, first_id, second_id)
	where kind = 'intro' and choice in ('not_fit', 'introduced');

alter table home_vendor_focus enable row level security;
alter table home_vendor_focus force row level security;

drop policy if exists home_vendor_focus_read on home_vendor_focus;
create policy home_vendor_focus_read on home_vendor_focus for select to engine
	using (user_id = knowledge_partner());
drop policy if exists home_vendor_focus_add on home_vendor_focus;
create policy home_vendor_focus_add on home_vendor_focus for insert to engine
	with check (user_id = knowledge_partner());
drop policy if exists home_vendor_focus_wrap on home_vendor_focus;
create policy home_vendor_focus_wrap on home_vendor_focus for update to engine
	using (user_id = knowledge_partner() and kind = 'day' and choice = 'exit')
	with check (user_id = knowledge_partner() and kind = 'day' and choice = 'wrap');

grant select, insert, update (choice) on home_vendor_focus to engine;
commit;
