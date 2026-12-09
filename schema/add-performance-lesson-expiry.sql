-- Rank Marketing Brain posts per channel and let a partner propose a guarded, expiring performance lesson (#2447).
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create or replace function check_knowledge_measure(item_kind text, r knowledge_revision) returns void
language plpgsql as $$
begin
	if item_kind not in ('rule_of_thumb', 'market_observation', 'lender_term') then
		-- A generated lesson may expire so a stale tactic stops guiding posts on its own.
		if num_nonnulls(r.measure, r.unit, r.amount, r.upper_amount, r.denominator, r.denominator_unit,
			r.age_band, r.vendor_party_id, r.loan_program) = 0 and (r.expires_on is null or item_kind = 'lesson') then
			return;
		end if;
	elsif r.amount is not null and valid_knowledge_amounts(r.measure, r.amount, r.upper_amount, r.denominator)
		and (r.measure = 'age_band_population' and r.age_band in ('0_17','18_34','35_54','55_64','65_plus')
			or r.measure <> 'age_band_population' and r.age_band is null)
		and (r.measure = 'vacant_area' and r.denominator_unit = 'square_feet'
			or r.measure <> 'vacant_area' and r.denominator_unit is null)
		and (case item_kind
			when 'rule_of_thumb' then
				(r.measure, r.unit) = ('space_per_operatory', 'square_feet_per_operatory')
				and num_nonnulls(r.vendor_party_id, r.loan_program, r.expires_on) = 0
			when 'market_observation' then
				(r.measure, r.unit) in (('asking_rent', 'usd_per_square_foot_per_year'),
					('vacant_area', 'square_feet'), ('practice_count', 'practice_locations'),
					('population', 'people'), ('households', 'households'),
					('median_household_income', 'usd'), ('age_band_population', 'people'))
				and num_nonnulls(r.vendor_party_id, r.loan_program, r.expires_on) = 0
			when 'lender_term' then
				(r.measure, r.unit) in (('loan_amount', 'usd'), ('loan_term', 'months'),
					('ltv', 'fraction'), ('minimum_dscr', 'ratio'))
				and num_nonnulls(r.vendor_party_id, r.loan_program) = 2
				and (r.expires_on is null or r.effective_on is null or r.expires_on > r.effective_on)
			end) then
		return;
	end if;
	raise exception 'Knowledge measure, unit, or value is invalid' using errcode = 'check_violation';
end $$;

do $$ begin
	execute format('alter function check_knowledge_measure(text,knowledge_revision) set search_path = pg_catalog, %I, pg_temp',
		current_schema());
end $$;
revoke execute on function check_knowledge_measure(text,knowledge_revision) from public;

create or replace function propose_marketing_lesson(owner_id uuid, lesson_key text, lesson_title text, lesson_notes text, locators text[])
returns void language plpgsql security definer as $$
declare
	partner uuid := knowledge_partner();
	item_key text := 'marketing:generated:' || lesson_key || ':' || coalesce(owner_id::text, 'shared');
	item uuid;
	prior knowledge_revision;
	proposal integer;
	-- A performance lesson's tactic goes stale: paid after 60 days, organic after 90, macro or attribution after 180.
	expires date := knowledge_business_day() + case split_part(lesson_key, ':', 3)
		when 'paid' then 60 when 'organic' then 90 when 'macro' then 180 end;
begin
	if lesson_key = 'edit' then
		if partner is null or owner_id is distinct from partner or cardinality(locators) <> 1
			or not exists (
				select from post_review r
				where r.outcome = 'edited' and r.changed_by_user_id = partner
					and locators[1] = 'post:' || r.post_id || '/v' || r.text_version
			) then
			raise exception 'Marketing edit lesson requires its partner review' using errcode = 'insufficient_privilege';
		end if;
	elsif lesson_key ~ '^detector:[0-9]{4}-[0-9]{2}-[0-9]{2}:[a-f0-9]{64}$' then
		if current_setting('engine.job', true) is distinct from 'review_close' or cardinality(locators) < 2 then
			raise exception 'Marketing detector lesson requires the weekly sweep' using errcode = 'insufficient_privilege';
		end if;
	elsif lesson_key ~ '^performance:(linkedin|instagram|facebook|x):(paid|organic|macro):[a-f0-9]{64}$' then
		if partner is null or owner_id is not null or coalesce(cardinality(locators), 0) < 2 then
			raise exception 'Marketing performance lesson requires a partner and a shared cohort'
				using errcode = 'insufficient_privilege';
		end if;
	else
		raise exception 'Unknown marketing lesson key' using errcode = 'invalid_parameter_value';
	end if;

	perform pg_advisory_xact_lock(hashtextextended(item_key, 0));
	select item_id into item from knowledge_revision where import_key = item_key || ':1';
	if item is not null then
		if lesson_key <> 'edit' or exists (
			select from knowledge_source where item_id = item and locator = any(locators)
		) then
			return;
		end if;
		select * into prior from knowledge_revision where item_id = item order by version desc limit 1 for update;
	else
		insert into knowledge_item (kind, private_to_user_id) values ('lesson', owner_id) returning id into item;
	end if;

	if prior.status = 'proposed' then
		update knowledge_revision set notes = notes || E'\n\n' || lesson_notes
		where (item_id, version) = (item, prior.version);
		proposal := prior.version;
	else
		proposal := coalesce(prior.version, 0) + 1;
		insert into knowledge_revision (item_id, version, title, notes, import_key, expires_on)
		values (item, proposal, lesson_title, lesson_notes, item_key || ':' || proposal, expires);
		insert into knowledge_revision_topic (item_id, version, topic)
		values (item, proposal, case when owner_id is null then 'marketing_learning' else 'marketing_voice' end);
	end if;
	insert into knowledge_source (item_id, version, locator)
	select item, proposal, locator from unnest(locators) source(locator);
	if prior.status is distinct from 'proposed' then
		update knowledge_revision set status = 'proposed' where (item_id, version) = (item, proposal);
	end if;
end $$;

do $$ begin
	execute format(
		'alter function propose_marketing_lesson(uuid,text,text,text,text[]) set search_path = pg_catalog, %I, pg_temp',
		current_schema()
	);
end $$;

-- An expired lesson stops feeding Studio drafting.
create or replace function marketing_week(owner_user_id uuid, week_start date) returns jsonb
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
		select k.*, r.version, r.title, r.notes, r.status, r.changed_at, r.expires_on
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
					and (r.expires_on is null or r.expires_on > knowledge_business_day())
					and r.changed_at >= b.as_of - interval '672 hours' and r.changed_at <= b.as_of),
			'edits', (select coalesce(jsonb_agg(e order by e.changed_at desc, e.post_id, e.text_version), '[]') from edits e),
			'cancellations', (select coalesce(jsonb_agg(jsonb_build_object('post_id', id, 'reason', reason)
				order by scheduled_at, id), '[]') from recent where status = 'cancelled'),
			'recurring_detector_findings', (select coalesce(jsonb_agg(f order by f.posts desc, f.finding), '[]')
				from recurring_findings f)
		),
		'demand', jsonb_build_object(
			'links', (select coalesce(jsonb_agg((to_jsonb(l) - 'offer') || jsonb_build_object('human_clicks', (
				select count(*) from link_click c where c.code = l.code and not c.is_bot
					and c.clicked_at >= b.as_of - interval '720 hours' and c.clicked_at <= b.as_of
			)) order by l.code), '[]') from tracked_link l),
			'attributions', (select coalesce(jsonb_agg(a order by a.post_id, a.party_id), '[]') from marketing_attribution a),
			'inquiries', (select coalesce(jsonb_agg(jsonb_build_object(
				'link_code', i.link_code, 'post_id', i.post_id, 'ad_id', l.ad_id,
				'outcome', i.outcome, 'received_at', i.received_at
			) order by i.received_at, i.id), '[]')
			from marketing_inquiry i join tracked_link l on l.code = i.link_code
			where i.received_at >= b.starts_at and i.received_at < b.ends_at)
		),
		'stale_sources', (
			select coalesce(jsonb_agg(source order by source), '[]')
			from (values ('meta_insights'), ('linkedin_chrome')) s(source)
			where not exists (select from metric_sync m where m.source = s.source and m.outcome in ('ok', 'partial')
				and (m.owner_party_id is null or (s.source = 'linkedin_chrome' and m.owner_party_id = owner_user_id))
				and m.finished_at >= b.as_of - interval '48 hours' and m.finished_at <= b.as_of)
		)
	) from bounds b
	where owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
		or current_setting('engine.job', true) = 'intake';
$$;

do $$ begin
	execute format('alter function marketing_week(uuid,date) set search_path = pg_catalog, %I, pg_temp', current_schema());
end $$;

-- Marketing Brain ranks each channel's mature posts from the same day-7 readings.
grant execute on function post_day_7(timestamptz) to engine_reader;

commit;
