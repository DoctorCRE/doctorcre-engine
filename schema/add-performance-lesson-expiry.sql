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
		if partner is null or owner_id is not null or cardinality(locators) < 2 then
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

-- Marketing Brain ranks each channel's mature posts from the same day-7 readings.
grant execute on function post_day_7(timestamptz) to engine_reader;

commit;
