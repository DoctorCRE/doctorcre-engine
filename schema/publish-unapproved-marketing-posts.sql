-- Allow unapproved passing marketing posts to schedule and publish unless a partner objects or pauses,
-- and forbid quality- or AI-flagged posts from ever scheduling or publishing (#3766).
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

drop trigger if exists post_approved_before_scheduled on post;
drop trigger if exists post_approved_before_scheduled on post_text;
drop function if exists post_approved_before_scheduled();

create or replace function post_flagged_never_scheduled() returns trigger
language plpgsql as $$
begin
	if new.status in ('scheduled', 'publishing', 'published')
		and new.approval_reasons && array['quality_warning', 'ai_detector_warning'] then
		raise exception 'a post flagged for quality or AI writing never schedules or publishes'
			using errcode = 'check_violation', constraint = 'post_flagged_never_scheduled';
	end if;
	return new;
end $$;

drop trigger if exists post_flagged_never_scheduled on post;
create trigger post_flagged_never_scheduled before insert or update of status, approval_reasons on post
	for each row when (new.status in ('scheduled', 'publishing', 'published'))
	execute function post_flagged_never_scheduled();

commit;
