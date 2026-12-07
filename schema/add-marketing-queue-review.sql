-- Let partners pause posts, reschedule them and ask for slides to be redrawn (#2397).
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

-- A partner can pause a post or ask for a slide to be redrawn; either keeps it drafted until a partner approves it again.
alter table post add column if not exists paused_at timestamptz;
do $$ begin
	if not exists (select from pg_constraint where conrelid = 'post'::regclass and conname = 'post_paused_is_drafted') then
		alter table post add constraint post_paused_is_drafted check (paused_at is null or status = 'drafted');
	end if;
end $$;

create table if not exists post_visual_revision (
	id uuid primary key default gen_random_uuid(),
	post_id uuid not null,
	position smallint not null,
	document_id uuid not null references document,
	status text not null default 'open' check (status in ('open', 'resolved')),
	note text check (note ~ '\S'),
	annotations jsonb not null default '[]'
		check (jsonb_typeof(annotations) = 'array' and jsonb_array_length(annotations) <= 30),
	replaced_document_id uuid references document,
	requested_by_user_id uuid not null references app_user,
	requested_at timestamptz not null default now(),
	resolved_at timestamptz,
	changed_by_user_id uuid references app_user,
	changed_by_job text references job,
	changed_for_user_id uuid references app_user,
	changed_at timestamptz not null,
	constraint post_visual_revision_says_what check (note is not null or jsonb_array_length(annotations) > 0),
	constraint post_visual_revision_resolved_at check ((status = 'resolved') = (resolved_at is not null)),
	constraint post_visual_revision_replacement_resolves check (replaced_document_id is null or status = 'resolved'),
	constraint post_visual_revision_changed_by_a_user_or_a_job check (num_nonnulls(changed_by_user_id, changed_by_job) = 1
		and (changed_by_job is not null or changed_for_user_id is null)),
	foreign key (post_id, position) references post_media
);

create unique index if not exists post_visual_revision_one_open on post_visual_revision (post_id, position) where status = 'open';
create index if not exists post_visual_revision_post_time on post_visual_revision (post_id, requested_at desc);

create or replace trigger stamp_change before insert or update on post_visual_revision
	for each row execute function stamp_change();
create or replace trigger record_change after insert or update or delete on post_visual_revision
	for each row execute function record_change('id');

create or replace function post_visual_revision_holds_post() returns trigger
language plpgsql as $$
declare
	held uuid;
begin
	if tg_table_name = 'post' then
		held := new.id;
	else
		held := new.post_id;
	end if;
	if exists (select from post p where p.id = held and p.status in ('scheduled', 'publishing', 'published')
		and exists (select from post_visual_revision r where r.post_id = p.id and r.status = 'open')) then
		raise exception 'a post with an open visual revision stays drafted'
			using errcode = 'check_violation', constraint = 'post_visual_revision_holds_post';
	end if;
	return null;
end $$;

drop trigger if exists post_visual_revision_holds_post on post;
create constraint trigger post_visual_revision_holds_post after insert or update on post
	deferrable initially deferred for each row when (new.status in ('scheduled', 'publishing', 'published'))
	execute function post_visual_revision_holds_post();
drop trigger if exists post_visual_revision_holds_post on post_visual_revision;
create constraint trigger post_visual_revision_holds_post after insert or update on post_visual_revision
	deferrable initially deferred for each row when (new.status = 'open')
	execute function post_visual_revision_holds_post();

grant update (paused_at, scheduled_at) on post to engine;
grant update (document_id, content_type) on post_media to engine;
grant delete on post_handoff to engine;
grant select, insert, delete on post_visual_revision to engine;
grant update (document_id, status, note, annotations, replaced_document_id, requested_by_user_id, requested_at, resolved_at)
	on post_visual_revision to engine;
grant select on post_visual_revision to engine_reader;

create or replace function post_status_moves() returns trigger
language plpgsql as $$
begin
	if not (case tg_op
		when 'INSERT' then new.status not in ('publishing', 'cancelled')
		else old.status = new.status
			or old.status = 'drafted' and new.status in ('scheduled', 'cancelled')
			or old.status = 'scheduled' and (new.status in ('publishing', 'cancelled')
				or new.status = 'drafted' and (cardinality(new.approval_reasons) > 0 or new.paused_at is not null
					or exists (select from post_visual_revision where post_id = new.id and status = 'open')))
			or old.status = 'publishing' and new.status in ('published', 'failed')
	end) then
		raise exception 'post status cannot move from its previous state'
			using errcode = 'check_violation', constraint = 'post_status_moves';
	end if;
	return new;
end $$;

drop trigger if exists post_engine_publishes_from on post;
create trigger post_engine_publishes_from before insert or update of status, external_publisher, scheduled_at on post
	for each row when (new.external_publisher is null and new.status in ('scheduled', 'publishing')) execute function post_engine_publishes_from();

drop trigger if exists post_rotation on post_media;
create constraint trigger post_rotation after insert or update of document_id on post_media
	deferrable initially deferred for each row execute function post_rotation();

commit;
