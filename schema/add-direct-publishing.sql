begin;

set local search_path = next, pg_temp;

alter table social_account
	add column x_owned_by_partner boolean generated always as (case when platform = 'x' then true end) stored,
	add constraint social_account_x_personal foreign key (owner_party_id, x_owned_by_partner)
		references app_user (id, is_account_partner) not valid;

alter table post
	add column x_reply_to text,
	add constraint post_x_reply_to_check check (x_reply_to ~ '^[0-9]{1,19}$') not valid,
	add constraint post_reply_only_on_x check (x_reply_to is null or platform = 'x') not valid;

delete from platform_format where (platform, format) = ('x', 'video');
insert into platform_format values ('facebook', 'photo_set');

alter table post_handoff drop constraint post_handoff_action_check,
	add constraint post_handoff_action_check check (action in ('submit', 'cancel', 'prepare')) not valid;

create table brand_term (
	term text primary key check (term ~ '^\S(.*\S)?$' and char_length(term) <= 80)
);

grant select on brand_term to engine, engine_reader;

create function post_blotato_before_engine_publishes_from() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
declare
	cut_over timestamptz;
begin
	-- Lock the account even before it cuts over, so its time cannot move until this save ends.
	select engine_publishes_from into cut_over from social_account where id = new.social_account_id for share;
	if new.scheduled_at >= cut_over then
		raise exception 'Blotato holds only posts scheduled before the account cuts over'
			using errcode = 'check_violation', constraint = 'post_blotato_before_engine_publishes_from';
	end if;
	return new;
end $$;

create trigger post_blotato_before_engine_publishes_from
	before insert or update of status, external_publisher, scheduled_at, social_account_id on post
	for each row when (new.external_publisher = 'blotato' and new.status in ('drafted', 'scheduled', 'publishing'))
	execute function post_blotato_before_engine_publishes_from();

create function social_account_one_publisher() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if exists (
		select from post
		where social_account_id = new.id and status in ('drafted', 'scheduled', 'publishing')
		and case when external_publisher = 'blotato' then scheduled_at >= new.engine_publishes_from
			else new.engine_publishes_from is null or scheduled_at < new.engine_publishes_from end
	) then
		raise exception 'live posts would be assigned to the wrong publisher at the new cut-over'
			using errcode = 'check_violation', constraint = 'social_account_one_publisher';
	end if;
	return new;
end $$;

create trigger social_account_one_publisher before update of engine_publishes_from on social_account
	for each row execute function social_account_one_publisher();

create or replace function posts_at_day_7(as_of timestamptz) returns jsonb
language sql stable
begin atomic
	with compared as (
		select id, social_account_id, idea_id, design_template_id, published_at,
			sum(value) filter (where metric <> 'views') / max(value) filter (where metric = 'views')
				as engagement_per_view,
			-- The oldest reading used: under 168 shows the post was judged before day 7.
			round(extract(epoch from min(taken_at) - published_at) / 3600, 1) as reading_age_hours
		from post_day_7(as_of)
		where metric in ('views', 'reactions', 'comments', 'shares', 'saves')
		group by id, social_account_id, idea_id, design_template_id, published_at
		-- A reported metric missing or not measured at day 7 leaves the post out; it never counts as zero.
		having count(value) = count(*) and max(value) filter (where metric = 'views') > 0
	),
	ranked as (
		select social_account_id, count(*) as posts,
			jsonb_agg(c order by engagement_per_view desc, id) -> 0 as best,
			jsonb_agg(c order by engagement_per_view, id) -> 0 as worst
		from (
			select id, social_account_id, published_at, idea_id, design_template_id,
				round(engagement_per_view, 4) as engagement_per_view, reading_age_hours
			from compared
		) c
		group by social_account_id
	)
	select jsonb_build_object(
		'accounts', (
			select coalesce(jsonb_agg(to_jsonb(a) - 'x_owned_by_partner' || jsonb_build_object(
				'posts', r.posts, 'best', r.best - 'social_account_id', 'worst', r.worst - 'social_account_id'
			) order by a.platform, a.handle), '[]')
			from social_account a join ranked r on r.social_account_id = a.id
		)
	);
end;

commit;

alter table next.social_account validate constraint social_account_x_personal;
alter table next.post validate constraint post_x_reply_to_check, validate constraint post_reply_only_on_x;
alter table next.post_handoff validate constraint post_handoff_action_check;
