begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

alter table design_template
	add column if not exists format text,
	add column if not exists document_id uuid references document,
	add column if not exists introduced_on date,
	add column if not exists retired_on date,
	add column if not exists is_approved boolean not null default false;

do $$
declare invalid uuid[];
begin
	select array_agg(id order by id) into invalid from (
		select t.id from design_template t left join post p on p.design_template_id = t.id
		where t.format is null group by t.id having count(distinct p.format) <> 1
	) missing_or_mixed;
	if invalid is not null then
		raise exception 'cannot infer one format for design templates: %', invalid;
	end if;
end $$;

alter table design_template disable trigger stamp_change, disable trigger record_change;
update design_template t set format = historical.format
from (select design_template_id, min(format) as format from post group by design_template_id) historical
where historical.design_template_id = t.id and t.format is null;
update design_template set introduced_on = (created_at at time zone 'America/Chicago')::date where introduced_on is null;
alter table design_template enable trigger stamp_change, enable trigger record_change;

alter table design_template
	alter column format set not null,
	alter column introduced_on set not null,
	alter column introduced_on set default ((now() at time zone 'America/Chicago')::date),
	drop constraint if exists design_template_format_check,
	drop constraint if exists design_template_retired_after_introduced,
	add constraint design_template_format_check check (format in ('text', 'photo', 'photo_set', 'document', 'video')),
	add constraint design_template_retired_after_introduced check (retired_on >= introduced_on);

alter table idea
	add column if not exists builds_on_idea_id uuid references idea,
	add column if not exists what_changed text,
	add column if not exists is_exploration boolean;
alter table idea disable trigger stamp_change, disable trigger record_change;
update idea set is_exploration = true where is_exploration is null;
alter table idea enable trigger stamp_change, enable trigger record_change;
alter table idea
	alter column is_exploration set not null,
	alter column is_exploration set default false,
	drop constraint if exists idea_lineage,
	add constraint idea_lineage check (is_exploration or
		(builds_on_idea_id is not null and builds_on_idea_id <> id and coalesce(what_changed ~ '\S', false)));

create table if not exists idea_scope (
	idea_id uuid not null references idea,
	practice_type text references practice_type,
	practice_stage text references practice_stage,
	market_id uuid references market,
	check (num_nonnulls(practice_type, practice_stage, market_id) = 1),
	unique nulls not distinct (idea_id, practice_type, practice_stage, market_id)
);

create table if not exists idea_source (
	idea_id uuid not null references idea,
	item_id uuid references knowledge_item,
	spike_key text check (spike_key ~ '\S'),
	check (num_nonnulls(item_id, spike_key) = 1),
	unique nulls not distinct (idea_id, item_id, spike_key)
);

alter table post
	add column if not exists approval_reasons text[] not null default '{}',
	add column if not exists approval_mode text generated always as (
		case when cardinality(approval_reasons) = 0 then 'auto_window' else 'explicit_required' end
	) stored,
	add column if not exists rotation_override_note text,
	add column if not exists external_publisher text check (external_publisher = 'blotato'),

	drop constraint if exists post_status_check,
	drop constraint if exists post_approval_reason_values,
	drop constraint if exists post_rotation_override_note,
	add constraint post_status_check check (status in ('drafted', 'scheduled', 'publishing', 'published', 'failed', 'cancelled')),
	add constraint post_approval_reason_values check (
		coalesce(array_ndims(approval_reasons), 0) <= 1
		and array_position(approval_reasons, null) is null
		and approval_reasons <@ array['new_template', 'video', 'rotation_override', 'quality_warning', 'ai_detector_warning']
	),
	add constraint post_rotation_override_note check (
		case when 'rotation_override' = any(approval_reasons)
			then coalesce(rotation_override_note ~ '\S', false)
			else rotation_override_note is null end
	);

alter table post_review
	drop constraint if exists post_review_outcome_check,
	drop constraint if exists post_review_text_version_check,
	drop constraint if exists post_review_edit_names_its_text,
	drop constraint if exists post_review_post_id_text_version_key,
	drop constraint if exists post_review_post_id_outcome_text_version_key,
	add constraint post_review_outcome_check check (
		outcome in ('edited', 'cancelled', 'no_response') or outcome = 'approved' and text_version is not null),
	add constraint post_review_text_version_check
		check (text_version >= 1 and (outcome <> 'edited' or text_version > 1)),
	add constraint post_review_edit_names_its_text check (outcome = 'approved' or (outcome = 'edited') = (text_version is not null)),
	add unique (post_id, outcome, text_version);
drop index if exists post_review_once;
create unique index post_review_once on post_review (post_id, outcome) where outcome in ('cancelled', 'no_response');

create or replace function post_final() returns trigger
language plpgsql as $$
begin
	if to_jsonb(new) - 'approval_mode' = to_jsonb(old) - 'approval_mode' then
		return new;
	end if;
	raise exception 'a published, failed or cancelled post never changes'
		using errcode = 'check_violation', constraint = 'post_final';
end $$;

create or replace function post_status_moves() returns trigger
language plpgsql as $$
begin
	if not (case tg_op
		when 'INSERT' then new.status not in ('publishing', 'cancelled')
		else old.status = new.status
			or old.status = 'drafted' and new.status in ('scheduled', 'cancelled')
			or old.status = 'scheduled' and (new.status in ('publishing', 'cancelled')
				or new.status = 'drafted' and cardinality(new.approval_reasons) > 0)
			or old.status = 'publishing' and new.status in ('published', 'failed')
	end) then
		raise exception 'post status cannot move from its previous state'
			using errcode = 'check_violation', constraint = 'post_status_moves';
	end if;
	return new;
end $$;

create or replace function post_engine_publishes_from() returns trigger
language plpgsql as $$
begin
	-- Shared, so the account's engine_publishes_from cannot move until this save ends.
	perform from social_account
	where id = new.social_account_id and engine_publishes_from <= new.scheduled_at
	for share;
	if not found then
		raise exception 'the engine holds only posts scheduled from its account''s engine_publishes_from'
			using errcode = 'check_violation', constraint = 'post_engine_publishes_from';
	end if;
	return new;
end $$;

create or replace function post_text_before_review_closes() returns trigger
language plpgsql as $$
begin
	perform from post
	where id = new.post_id and status in ('drafted', 'scheduled') and now() < scheduled_at - interval '1 hour'
	for update;
	if not found then
		raise exception 'a post''s text is edited only while it is drafted or scheduled, until review closes an hour before its time'
			using errcode = 'check_violation', constraint = 'post_text_before_review_closes';
	end if;
	return new;
end $$;

create or replace function post_media_instagram_jpeg() returns trigger
language plpgsql as $$
begin
	if new.format in ('photo', 'photo_set') and new.content_type <> 'image/jpeg'
		and exists (select from post where id = new.post_id and platform = 'instagram') then
		raise exception 'Instagram photos must be JPEG'
			using errcode = 'check_violation', constraint = 'post_media_instagram_jpeg';
	end if;
	return new;
end $$;

create or replace function post_review_in_window() returns trigger
language plpgsql as $$
declare
	reviewed post;
begin
	-- Held, so an edit and the job writing no_response take turns on one post.
	select * into reviewed from post where id = new.post_id for update;
	if (new.outcome = 'no_response') <> (now() >= reviewed.scheduled_at - interval '1 hour')
		or new.outcome <> 'approved' and exists (select from post_review
			where post_id = new.post_id and outcome <> 'approved' and (outcome = 'no_response') <> (new.outcome = 'no_response')) then
		raise exception 'edits and cancels come before review closes, an hour before the post, and no_response at its close, alone'
			using errcode = 'check_violation', constraint = 'post_review_in_window';
	end if;
	if new.outcome = 'cancelled' and reviewed.status <> 'cancelled'
		or new.outcome = 'no_response' and reviewed.status <> 'scheduled' then
		raise exception 'a cancel is of a cancelled post, and no_response of a scheduled one'
			using errcode = 'check_violation', constraint = 'post_review_matches_the_post';
	end if;
	return new;
end $$;

drop trigger if exists post_final on post;
create trigger post_final before update on post
	for each row when (old.status in ('published', 'failed', 'cancelled'))
	execute function post_final();

drop trigger if exists post_engine_publishes_from on post;
create trigger post_engine_publishes_from before insert or update of status, external_publisher on post
	for each row when (new.external_publisher is null and new.status in ('scheduled', 'publishing')) execute function post_engine_publishes_from();

drop trigger if exists post_media_instagram_jpeg on post_media;
create trigger post_media_instagram_jpeg before insert or update on post_media
	for each row execute function post_media_instagram_jpeg();

create or replace function idea_source_approved() returns trigger
language plpgsql security definer as $$
declare
	wanted uuid;
	owner_id uuid;
begin
	if tg_table_name = 'post' then
		select owner_party_id into owner_id from social_account where id = new.social_account_id;
	end if;
	wanted := new.idea_id;
	if exists (
		select from idea_source s join knowledge_item k on k.id = s.item_id
		where s.idea_id = wanted and (
			not exists (select from knowledge_revision r where r.item_id = k.id and r.status = 'approved')
			or tg_table_name = 'post' and k.private_to_user_id is not null
				and k.private_to_user_id is distinct from owner_id
				and k.private_to_user_id is distinct from nullif(current_setting('engine.user_id', true), '')::uuid
		)
	) then
		raise exception 'the idea source must be approved and visible to the post owner'
			using errcode = 'check_violation', constraint = 'idea_source_approved';
	end if;
	return null;
end $$;

do $$ begin
	execute format('alter function idea_source_approved() set search_path = pg_catalog, %I, pg_temp', current_schema());
end $$;
revoke execute on function idea_source_approved() from public;

drop trigger if exists idea_source_approved on idea_source;
create constraint trigger idea_source_approved after insert on idea_source
	deferrable initially deferred for each row execute function idea_source_approved();
drop trigger if exists idea_source_approved on post;
create constraint trigger idea_source_approved after insert on post
	deferrable initially deferred for each row when (new.idea_id is not null and new.status in ('drafted', 'scheduled'))
	execute function idea_source_approved();

create or replace function post_review_approved_by_partner() returns trigger
language plpgsql as $$
begin
	if new.text_version is not null and not exists (
		select from app_user u
		join post p on p.id = new.post_id
		join social_account a on a.id = p.social_account_id
		join party owner on owner.id = a.owner_party_id
		where u.id = nullif(current_setting('engine.user_id', true), '')::uuid
			and u.is_account_partner and nullif(current_setting('engine.job', true), '') is null
			and (owner.id = u.id or owner.kind = 'company')
	) then
		raise exception 'only an account partner can approve a post'
			using errcode = 'check_violation', constraint = 'post_review_approved_by_partner';
	end if;
	return new;
end $$;

drop trigger if exists post_review_approved_by_partner on post_review;
create trigger post_review_approved_by_partner before insert on post_review
	for each row when (new.outcome = 'approved') execute function post_review_approved_by_partner();

create table if not exists post_quality_check (
	post_id uuid not null,
	text_version smallint not null,
	check_kind text not null check (check_kind in (
		'writing_lint', 'compliance_firewall', 'ai_writing_detector', 'visual_layout', 'ai_image_detector', 'visual_critic')),
	provider text not null check (provider ~ '\S'),
	attempt smallint not null check (attempt between 1 and 3),
	result text not null check (result in ('passed', 'flagged', 'not_scored_short')),
	score numeric check (score between 0 and 1),
	threshold numeric check (threshold between 0 and 1),
	word_count integer check (word_count >= 0),
	findings jsonb not null default '[]',
	primary key (post_id, text_version, check_kind, attempt),
	foreign key (post_id, text_version) references post_text,
	constraint post_quality_check_result check (
		(result <> 'not_scored_short' or check_kind = 'ai_writing_detector' and score is null)
		and (score is null or threshold is not null and (result = 'flagged') = (score > threshold))
		and (check_kind <> 'ai_writing_detector' or (
			word_count is not null and (word_count < 40) = (result = 'not_scored_short')
			and (score is null) = (result = 'not_scored_short')
		))
	)
);

create table if not exists rotation_rule (
	id smallint primary key,
	description text not null
);

insert into rotation_rule (id, description) values
	(1, 'Allow at least 21 days between uses of a template on the same account'),
	(2, 'Use a format at most twice per account per Central calendar week'),
	(3, 'Use an image on only one channel per Central calendar week'),
	(4, 'Run an idea on at most two channels per Central calendar week'),
	(5, 'Use different hooks on consecutive posts on the same account'),
	(6, 'Use a source at most three times, spanning at least two Central calendar weeks on the third use'),
	(7, 'Use at least one template introduced in the last 60 days each week'),
	(8, 'Plan at least 20 percent exploration posts each week')
on conflict (id) do nothing;

create or replace function post_rotation_conflicts(post_id uuid) returns table (rule_id smallint)
language sql stable
as $$
	with active as (
		select p.*, i.hook, date_trunc('week', p.scheduled_at at time zone 'America/Chicago') as week
		from post p left join idea i on i.id = p.idea_id where p.status not in ('cancelled', 'failed')
	), candidate as (
		select * from active where id = $1
	), week_posts as (
		select a.* from active a cross join candidate c where a.week = c.week
	), neighbors as (
		(select a.hook from active a cross join candidate c
			where a.social_account_id = c.social_account_id and (a.scheduled_at, a.id) < (c.scheduled_at, c.id)
			order by a.scheduled_at desc, a.id desc limit 1)
		union all
		(select a.hook from active a cross join candidate c
			where a.social_account_id = c.social_account_id and (a.scheduled_at, a.id) > (c.scheduled_at, c.id)
			order by a.scheduled_at, a.id limit 1)
	)
	select r.id from rotation_rule r cross join candidate c
	where case r.id
		when 1 then exists (
			select from active a where a.id <> c.id and a.social_account_id = c.social_account_id
				and a.design_template_id = c.design_template_id
				and a.scheduled_at > c.scheduled_at - interval '504 hours'
				and a.scheduled_at < c.scheduled_at + interval '504 hours')
		when 2 then (select count(*) from week_posts a where a.social_account_id = c.social_account_id and a.format = c.format) > 2
		when 3 then exists (
			select from post_media m join post_media other using (document_id)
			join week_posts a on a.id = other.post_id and a.platform <> c.platform
			where m.post_id = c.id and m.content_type in ('image/jpeg', 'image/png'))
		when 4 then (select count(distinct a.platform) from week_posts a where a.idea_id = c.idea_id) > 2
		when 5 then exists (select from neighbors n where n.hook = c.hook)
		when 6 then exists (
			select from idea_source wanted
			join idea_source used on (used.item_id is not null and used.item_id = wanted.item_id)
				or (used.spike_key is not null and used.spike_key = wanted.spike_key)
			join active a on a.idea_id = used.idea_id
			where wanted.idea_id = c.idea_id
			group by wanted.item_id, wanted.spike_key
			having count(*) > 3 or count(*) = 3 and count(distinct a.week) = 1)
		else false end
	order by r.id
$$;

create or replace function post_rotation() returns trigger
language plpgsql as $$
declare
	saved post;
	rules smallint[];
	lock_key bigint;
begin
	if tg_table_name = 'post' then
		select * into saved from post where id = new.id;
	else
		select * into saved from post where id = new.post_id;
	end if;
	if saved.status in ('cancelled', 'failed') or (tg_table_name = 'post_media' and saved.status = 'published') then
		return null;
	end if;

	-- Shared documents and sources can collide across different accounts and ideas.
	for lock_key in
		select distinct hashtextextended(key, 0) from (
			select 'marketing account ' || saved.social_account_id as key
			union all select 'marketing idea ' || saved.idea_id where saved.idea_id is not null
			union all select 'marketing image ' || document_id from post_media
				where post_id = saved.id and content_type in ('image/jpeg', 'image/png')
			union all select 'marketing source ' || coalesce(item_id::text, 'spike ' || spike_key)
				from idea_source where idea_id = saved.idea_id
		) keys order by 1
	loop
		perform pg_advisory_xact_lock(lock_key);
	end loop;

	if not ('rotation_override' = any(saved.approval_reasons)) then
		select array_agg(rule_id order by rule_id) into rules from post_rotation_conflicts(saved.id);
		if rules is not null then
			raise exception 'post exceeds a rotation limit'
				using errcode = 'check_violation', constraint = 'post_rotation', detail = array_to_json(rules)::text;
		end if;
	end if;
	return null;
end $$;

drop trigger if exists post_rotation on post;
create constraint trigger post_rotation after insert on post
	deferrable initially deferred for each row when (new.status in ('drafted', 'scheduled'))
	execute function post_rotation();
drop trigger if exists post_rotation on post_media;
create constraint trigger post_rotation after insert on post_media
	deferrable initially deferred for each row execute function post_rotation();

create or replace function post_latest_quality_checks(wanted uuid) returns setof post_quality_check
language sql stable
begin atomic
	select distinct on (check_kind) q.* from post_quality_check q
	where post_id = wanted and text_version = 1 order by check_kind, attempt desc;
end;

create or replace function post_approval_reasons() returns trigger
language plpgsql as $$
declare
	saved post;
	template design_template;
begin
	if tg_table_name = 'post' then
		select * into saved from post where id = new.id;
	else
		select * into saved from post where id = new.post_id;
	end if;
	select * into template from design_template where id = saved.design_template_id;
	if template.retired_on <= (now() at time zone 'America/Chicago')::date then
		raise exception 'the design template is retired'
			using errcode = 'check_violation', constraint = 'post_template_retired';
	end if;
	if (saved.format = 'video' and not ('video' = any(saved.approval_reasons)))
		or (not template.is_approved and not ('new_template' = any(saved.approval_reasons)))
		or exists (
			select from post_latest_quality_checks(saved.id)
			where result = 'flagged' and not (
				case when check_kind = 'ai_writing_detector' then 'ai_detector_warning' else 'quality_warning' end
				= any(saved.approval_reasons))
		) then
		raise exception 'the post is missing a required approval reason'
			using errcode = 'check_violation', constraint = 'post_approval_reasons';
	end if;
	return null;
end $$;

drop trigger if exists post_approval_reasons on post;
create constraint trigger post_approval_reasons after insert on post
	deferrable initially deferred for each row when (new.status in ('drafted', 'scheduled'))
	execute function post_approval_reasons();
drop trigger if exists post_approval_reasons on post_quality_check;
create constraint trigger post_approval_reasons after insert on post_quality_check
	deferrable initially deferred for each row when (new.text_version = 1)
	execute function post_approval_reasons();

create or replace function post_checked_before_auto() returns trigger
language plpgsql as $$
declare
	saved post;
	required text[] := array['writing_lint', 'compliance_firewall', 'ai_writing_detector'];
begin
	if tg_table_name = 'post' then
		select * into saved from post where id = new.id;
	else
		select * into saved from post where id = new.post_id;
	end if;
	if saved.approval_mode = 'auto_window' and saved.status not in ('failed', 'cancelled')
		and (tg_table_name = 'post' or saved.status <> 'published') then
		if exists (select from post_media where post_id = saved.id) then
			required := required || array['visual_layout', 'visual_critic'];
		end if;
		if exists (
			select unnest(required) except
			select check_kind from post_latest_quality_checks(saved.id) where result in ('passed', 'not_scored_short')
		) then
			raise exception 'the automatic approval window requires passing quality checks'
				using errcode = 'check_violation', constraint = 'post_checked_before_auto';
		end if;
	end if;
	return null;
end $$;

drop trigger if exists post_checked_before_auto on post;
create constraint trigger post_checked_before_auto after insert on post
	deferrable initially deferred for each row when (new.status in ('drafted', 'scheduled'))
	execute function post_checked_before_auto();
drop trigger if exists post_checked_before_auto on post_media;
create constraint trigger post_checked_before_auto after insert on post_media
	deferrable initially deferred for each row execute function post_checked_before_auto();

create or replace function post_approved_before_scheduled() returns trigger
language plpgsql as $$
declare
	saved post;
begin
	if tg_table_name = 'post' then
		select * into saved from post where id = new.id;
	else
		select * into saved from post where id = new.post_id;
	end if;
	if saved.status in ('scheduled', 'publishing', 'published') and saved.approval_mode = 'explicit_required'
		and not exists (select from post_review r
			where r.post_id = saved.id and r.outcome = 'approved'
				and r.text_version = (select max(version) from post_text where post_id = saved.id)) then
		raise exception 'the latest post text needs a partner approval'
			using errcode = 'check_violation', constraint = 'post_approved_before_scheduled';
	end if;
	return null;
end $$;

drop trigger if exists post_approved_before_scheduled on post;
create constraint trigger post_approved_before_scheduled after insert or update on post
	deferrable initially deferred for each row when (new.status in ('scheduled', 'publishing') and new.approval_mode = 'explicit_required')
	execute function post_approved_before_scheduled();
drop trigger if exists post_approved_before_scheduled on post_text;
create constraint trigger post_approved_before_scheduled after insert on post_text
	deferrable initially deferred for each row execute function post_approved_before_scheduled();

grant select, insert on idea_scope, idea_source, post_quality_check to engine;
grant select on rotation_rule to engine, engine_reader;
grant select on idea_scope, idea_source, post_quality_check to engine_reader;
grant update (is_approved) on design_template to engine;
grant execute on function post_rotation_conflicts(uuid) to engine, engine_reader;
grant execute on function post_latest_quality_checks(uuid) to engine;

alter table knowledge_revision drop constraint knowledge_revision_gate_on_check;
alter table knowledge_revision add constraint knowledge_revision_gate_on_check check (
	coalesce(array_ndims(gate_on), 0) <= 1
	and array_position(gate_on, null) is null
	and gate_on <@ array['advisory', 'email_draft', 'save_plan', 'deal_save', 'document_draft', 'marketing_post']::text[]
);
select set_config('engine.job', 'old_system', true);
insert into knowledge_topic (slug, label) values
	('marketing_voice', 'Marketing voice'), ('marketing_playbook', 'Marketing playbook'),
		('marketing_claims', 'Marketing claims'), ('marketing_visuals', 'Marketing visuals'),
		('marketing_learning', 'Marketing learning')
on conflict (slug) do nothing;

commit;
