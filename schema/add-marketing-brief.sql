begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

do $$
declare
	acting_job text := coalesce(current_setting('engine.job', true), '');
	acting_user text := coalesce(current_setting('engine.user_id', true), '');
begin
	perform set_config('engine.job', 'old_system', true), set_config('engine.user_id', '', true);
	insert into how_found (slug, label) values ('marketing_post', 'Marketing post') on conflict do nothing;
	perform set_config('engine.job', acting_job, true), set_config('engine.user_id', acting_user, true);
end $$;

create table tracked_link (
	code text primary key check (code ~ '^[a-z0-9]{7}$'),
	post_id uuid not null references post,
	destination text not null check (destination ~ '^https://[^[:space:]]+$'),
	unique (code, post_id)
);

create table link_click (
	code text not null references tracked_link,
	clicked_at timestamptz not null default now(),
	is_bot boolean not null
);

create index link_click_code_time on link_click (code, clicked_at);

create table marketing_attribution (
	party_id uuid primary key references party,
	post_id uuid not null references post,
	how text not null check (how in ('tracked_link', 'lead_said', 'partner_judgment')),
	link_code text,
	check ((how = 'tracked_link') = (link_code is not null)),
	constraint marketing_attribution_link_not_for_post foreign key (link_code, post_id)
		references tracked_link (code, post_id)
);

create function marketing_attribution_party_found_by_post() returns trigger
language plpgsql as $$
begin
	if not exists (select from party where id = new.party_id and how_found = 'marketing_post' for share) then
		raise exception 'a marketing attribution names a party found by a marketing post'
			using errcode = 'check_violation', constraint = 'marketing_attribution_party_found_by_post';
	end if;
	return new;
end $$;

create constraint trigger marketing_attribution_party_found_by_post after insert or update on marketing_attribution
	deferrable initially deferred for each row execute function marketing_attribution_party_found_by_post();

grant select, insert on tracked_link, link_click, marketing_attribution to engine;
grant select on tracked_link, link_click, marketing_attribution to engine_reader;

-- Select a reading separately for each reported metric, including explicit reasons and missing readings.
create function post_day_7(as_of timestamptz)
returns table (id uuid, social_account_id uuid, idea_id uuid, design_template_id uuid, platform text,
	published_at timestamptz, metric text, value bigint, taken_at timestamptz, not_measured_reason text, source text)
language sql stable
begin atomic
	select p.id, p.social_account_id, p.idea_id, p.design_template_id, p.platform, p.published_at, r.metric,
		m.value, m.taken_at, m.not_measured_reason, m.source
	from post p
	join platform_metric r on r.platform = p.platform and r.reported_since <= p.published_at
	left join lateral (
		select m.value, m.taken_at, m.not_measured_reason, m.source
		from measurement m
		where m.post_id = p.id and m.metric = r.metric
			and m.taken_at <= p.published_at + interval '168 hours'
		order by m.taken_at desc, (m.source = 'entered_by_hand') desc, m.value is null, m.source
		limit 1
	) m on true
	where p.published_at + interval '168 hours' <= as_of;
end;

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
			select coalesce(jsonb_agg(to_jsonb(a) || jsonb_build_object(
				'posts', r.posts, 'best', r.best - 'social_account_id', 'worst', r.worst - 'social_account_id'
			) order by a.platform, a.handle), '[]')
			from social_account a join ranked r on r.social_account_id = a.id
		)
	);
end;

create function marketing_day_7_averages(as_of timestamptz) returns jsonb
language sql stable
begin atomic
	with compared as (
		select id, idea_id, design_template_id, platform,
			sum(value) filter (where metric in ('reactions', 'comments', 'shares', 'saves'))
				/ max(value) filter (where metric = 'views') as engagement_per_view
		from post_day_7(as_of)
		group by id, idea_id, design_template_id, platform
		having count(value) = count(*) and max(value) filter (where metric = 'views') > 0
	), by_platform as (
		select dimension.kind, dimension.id, p.platform, count(*) as posts, sum(engagement_per_view) as engagement
		from compared p
		cross join lateral (values ('ideas', p.idea_id), ('templates', p.design_template_id)) dimension(kind, id)
		where dimension.id is not null
		group by dimension.kind, dimension.id, p.platform
	), averages as (
		select kind, id, sum(posts) as posts, round(sum(engagement) / sum(posts), 4) as engagement_per_view,
			jsonb_object_agg(platform, posts) as platform_post_counts
		from by_platform group by kind, id
	)
	select jsonb_build_object(
		'ideas', coalesce(jsonb_agg(to_jsonb(a) - 'kind' - 'id' || jsonb_build_object('idea_id', id) order by id)
			filter (where kind = 'ideas'), '[]'),
		'templates', coalesce(jsonb_agg(to_jsonb(a) - 'kind' - 'id' || jsonb_build_object('design_template_id', id) order by id)
			filter (where kind = 'templates'), '[]')
	) from averages a;
end;

create function marketing_week(owner_user_id uuid, week_start date) returns jsonb
language sql stable security definer as $$
	with bounds as (
		select week_start::timestamp at time zone 'America/Chicago' as starts_at,
			(week_start + 7)::timestamp at time zone 'America/Chicago' as ends_at,
			(week_start - 7)::timestamp at time zone 'America/Chicago' as last_week_at,
			(week_start - 28)::timestamp at time zone 'America/Chicago' as four_weeks_at,
			now() as as_of
	), active as (
		select p.* from post p where status not in ('cancelled', 'failed')
	), planned as (
		select p.* from active p cross join bounds b where p.scheduled_at >= b.starts_at and p.scheduled_at < b.ends_at
	), recent as (
		select p.* from post p cross join bounds b
		where p.scheduled_at >= b.four_weeks_at and p.scheduled_at < least(b.as_of, b.ends_at)
	), last_week as (
		select p.id, p.social_account_id, p.idea_id, p.design_template_id, p.platform, p.format,
			p.scheduled_at, p.published_at, p.status, p.reason
		from post p cross join bounds b where p.scheduled_at >= b.last_week_at and p.scheduled_at < b.starts_at
	), weekly_readings as (
		select d.id, jsonb_object_agg(d.metric, jsonb_build_object(
			'value', d.value, 'not_measured_reason', d.not_measured_reason, 'taken_at', d.taken_at, 'source', d.source
		)) as readings
		from bounds b cross join lateral post_day_7(b.as_of) d join last_week p on p.id = d.id
		group by d.id
	), template_locks as (
		select p.id as post_id, p.social_account_id, p.design_template_id, p.scheduled_at,
			p.scheduled_at - interval '504 hours' as locked_after, p.scheduled_at + interval '504 hours' as locked_until
		from active p cross join bounds b where p.design_template_id is not null
			and p.scheduled_at > b.starts_at - interval '504 hours' and p.scheduled_at < b.ends_at + interval '504 hours'
	), format_locks as (
		select social_account_id, format from planned group by social_account_id, format having count(*) >= 2
	), image_locks as (
		select distinct m.document_id, p.platform from planned p join post_media m on m.post_id = p.id
		where m.content_type in ('image/jpeg', 'image/png')
	), idea_locks as (
		select idea_id, array_agg(distinct platform order by platform) as platforms
		from planned where idea_id is not null group by idea_id having count(distinct platform) >= 2
	), hook_locks as (
		select p.id as post_id, p.social_account_id, p.scheduled_at, i.hook
		from (
			select id, social_account_id, scheduled_at, idea_id from planned
			union all
			(select distinct on (p.social_account_id) p.id, p.social_account_id, p.scheduled_at, p.idea_id
				from active p cross join bounds b where p.scheduled_at < b.starts_at
				order by p.social_account_id, p.scheduled_at desc, p.id desc)
			union all
			(select distinct on (p.social_account_id) p.id, p.social_account_id, p.scheduled_at, p.idea_id
				from active p cross join bounds b where p.scheduled_at >= b.ends_at
				order by p.social_account_id, p.scheduled_at, p.id)
		) p left join idea i on i.id = p.idea_id
	), source_usage as (
		select s.item_id, s.spike_key, count(*) as posts,
			count(*) filter (where p.scheduled_at >= b.starts_at and p.scheduled_at < b.ends_at) as week_posts,
			count(distinct date_trunc('week', p.scheduled_at at time zone 'America/Chicago')) as weeks
		from active p join idea_source s on s.idea_id = p.idea_id cross join bounds b
		group by s.item_id, s.spike_key
	), weekly_targets as (
		select count(*) as posts,
			count(*) filter (where t.introduced_on between
				(p.scheduled_at at time zone 'America/Chicago')::date - 60
				and (p.scheduled_at at time zone 'America/Chicago')::date) as recent_template_posts,
			count(*) filter (where i.is_exploration) as exploration_posts
		from planned p left join design_template t on t.id = p.design_template_id left join idea i on i.id = p.idea_id
	), covered as (
		select s.practice_type, s.practice_stage, s.market_id from post p
		join idea_scope s on s.idea_id = p.idea_id cross join bounds b
		where p.published_at >= b.four_weeks_at and p.published_at < b.starts_at
	), visible_knowledge as (
		select i.id as item_id, i.kind, i.private_to_user_id
		from knowledge_item i where i.private_to_user_id is null or i.private_to_user_id = owner_user_id
	), current_revisions as (
		select distinct on (r.item_id) r.item_id, r.version, r.status, r.expires_on
		from visible_knowledge k join knowledge_revision r using (item_id)
		where r.status in ('approved', 'retired') and r.effective_on <= week_start
		order by r.item_id, r.version desc
	), live_revisions as (
		select r.item_id, r.version from current_revisions r
		where r.status = 'approved' and (r.expires_on is null or r.expires_on > week_start)
			and exists (select from knowledge_source s where (s.item_id, s.version) = (r.item_id, r.version)
				and knowledge_source_accessible_to(owner_user_id, s.activity_id, s.document_id, s.deal_id))
	), marketing_revisions as (
		select k.*, r.version, r.title, r.notes, r.status, r.changed_at
		from visible_knowledge k join knowledge_revision r using (item_id)
		where exists (
			select from knowledge_revision_topic t where (t.item_id, t.version) = (r.item_id, r.version)
			and t.topic in ('marketing_voice', 'marketing_playbook', 'marketing_claims', 'marketing_visuals', 'marketing_learning')
		)
	), edits as (
		select r.post_id, r.text_version, r.changed_at, before.body as before, after.body as after
		from post_review r
		join post_text before on (before.post_id, before.version) = (r.post_id, r.text_version - 1)
		join post_text after on (after.post_id, after.version) = (r.post_id, r.text_version)
		cross join bounds b
		where r.outcome = 'edited' and r.changed_by_user_id = owner_user_id
			and r.changed_at >= b.as_of - interval '672 hours' and r.changed_at <= b.as_of
	), recurring_findings as (
		select f.finding, count(distinct q.post_id) as posts
		from recent p join social_account a on a.id = p.social_account_id
		join party account_owner on account_owner.id = a.owner_party_id
		join post_quality_check q on q.post_id = p.id
		cross join lateral jsonb_array_elements(case jsonb_typeof(q.findings)
			when 'array' then q.findings else '[]' end) f(finding)
		where q.check_kind = 'ai_writing_detector' and q.result = 'flagged'
			and (account_owner.kind = 'company' or a.owner_party_id = owner_user_id)
		group by f.finding having count(distinct q.post_id) > 1
	)
	select jsonb_build_object(
		'posts', (select coalesce(jsonb_agg(to_jsonb(p) || jsonb_build_object('day_7', d.readings)
			order by p.scheduled_at, p.id), '[]')
			from last_week p left join weekly_readings d using (id)),
		'day_7', posts_at_day_7(b.as_of) || marketing_day_7_averages(b.as_of),
		'rotation', jsonb_build_object(
			'locks', (
				select jsonb_agg(jsonb_build_object('rule_id', r.id, 'description', r.description, 'locked', coalesce(
					case r.id
						when 1 then (select jsonb_agg(l order by social_account_id, design_template_id, scheduled_at, post_id) from template_locks l)
						when 2 then (select jsonb_agg(l order by social_account_id, format) from format_locks l)
						when 3 then (select jsonb_agg(l order by document_id, platform) from image_locks l)
						when 4 then (select jsonb_agg(l order by idea_id) from idea_locks l)
						when 5 then (select jsonb_agg(l order by social_account_id, scheduled_at, post_id) from hook_locks l where hook is not null)
						when 6 then (select jsonb_agg(l order by item_id, spike_key) from source_usage l where posts >= 3 or week_posts = 2)
					end, '[]')) order by r.id) from rotation_rule r where r.id <= 6
			),
			'fatigued_templates', (select coalesce(jsonb_agg(id order by id), '[]')
				from (select distinct design_template_id as id from template_locks where scheduled_at < b.starts_at) t),
			'targets', (
				select jsonb_build_array(
					jsonb_build_object('rule_id', 7, 'target', 1, 'posts', recent_template_posts,
						'met', recent_template_posts >= 1),
					jsonb_build_object('rule_id', 8, 'target', 0.20, 'posts', exploration_posts, 'total_posts', posts,
						'actual', round(exploration_posts::numeric / nullif(posts, 0), 4),
						'met', exploration_posts::numeric / nullif(posts, 0) >= 0.20)
				) from weekly_targets
			)
		),
		'cold', jsonb_build_object(
			'practice_types', (select coalesce(jsonb_agg(slug order by slug), '[]') from practice_type t
				where not exists (select from covered c where c.practice_type = t.slug)),
			'practice_stages', (select coalesce(jsonb_agg(slug order by slug), '[]') from practice_stage t
				where not exists (select from covered c where c.practice_stage = t.slug)),
			'markets', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name, id), '[]') from market t
				where not exists (select from covered c where c.market_id = t.id))
		),
		'fuel', (select coalesce(jsonb_agg(r order by r.item_id, r.version), '[]') from marketing_revisions r
			join live_revisions approved using (item_id, version)
			where not exists (select from knowledge_supersession s join live_revisions replacement using (item_id, version)
				where s.supersedes_item_id = r.item_id)
			and not exists (select from idea_source s where s.item_id = r.item_id)),
		'lessons', jsonb_build_object(
			'revisions', (select coalesce(jsonb_agg(r order by r.changed_at desc, r.item_id, r.version), '[]')
				from marketing_revisions r where r.kind = 'lesson' and r.status in ('proposed', 'approved')
					and r.changed_at >= b.as_of - interval '672 hours' and r.changed_at <= b.as_of),
			'edits', (select coalesce(jsonb_agg(e order by e.changed_at desc, e.post_id, e.text_version), '[]') from edits e),
			'cancellations', (select coalesce(jsonb_agg(jsonb_build_object('post_id', id, 'reason', reason)
				order by scheduled_at, id), '[]') from recent where status = 'cancelled'),
			'recurring_detector_findings', (select coalesce(jsonb_agg(f order by f.posts desc, f.finding), '[]')
				from recurring_findings f)
		),
		'demand', jsonb_build_object(
			'links', (select coalesce(jsonb_agg(to_jsonb(l) || jsonb_build_object('human_clicks', (
				select count(*) from link_click c where c.code = l.code and not c.is_bot
					and c.clicked_at >= b.as_of - interval '720 hours' and c.clicked_at <= b.as_of
			)) order by l.code), '[]') from tracked_link l),
			'attributions', (select coalesce(jsonb_agg(a order by a.post_id, a.party_id), '[]') from marketing_attribution a)
		),
		'stale_sources', (
			select coalesce(jsonb_agg(source order by source), '[]')
			from (values ('meta_insights'), ('linkedin_chrome')) s(source)
			where not exists (select from metric_sync m where m.source = s.source and m.outcome in ('ok', 'partial')
				and m.finished_at >= b.as_of - interval '48 hours' and m.finished_at <= b.as_of)
		)
	) from bounds b
	where owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
		or current_setting('engine.job', true) = 'intake';
$$;

do $$
begin
	execute format('alter function marketing_week(uuid,date) set search_path = pg_catalog, %I, pg_temp', current_schema());
	execute format('alter function marketing_attribution_party_found_by_post() set search_path = pg_catalog, %I, pg_temp', current_schema());
end $$;

revoke execute on function marketing_week(uuid,date), marketing_attribution_party_found_by_post() from public;
grant execute on function marketing_week(uuid,date) to engine, engine_reader;
commit;
