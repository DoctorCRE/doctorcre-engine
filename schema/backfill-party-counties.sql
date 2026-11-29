-- Apply after seed-census-counties.sql, with approval for this file's SHA-256.
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;
select set_config('engine.job', 'old_system', true), set_config('engine.user_id', '', true);

create temp table party_county_candidates on commit drop as
select p.id, p.city, array_agg(c.county_fips::text order by c.county_fips) as county_codes
from party p
join outside_id o on o.party_id = p.id and o.source = 'old_system' and o.value = p.id::text
join public.party old on old.id = p.id and old.merged_into is null and old.deleted_at is null
join census_county c on lower(c.name) = lower(btrim(old.county)) and c.state = upper(btrim(old.state))
where p.county_fips is null
	and p.city is not distinct from nullif(regexp_replace(old.city, '^\s+|\s+$', '', 'g'), '')
group by p.id;

do $$
declare
	ambiguous text;
begin
	select string_agg(format('%s: %s', id, array_to_string(county_codes, ', ')), E'\n' order by id)
	into ambiguous from pg_temp.party_county_candidates where cardinality(county_codes) > 1;
	if ambiguous is not null then
		raise check_violation using message = 'Ambiguous county matches for mapped parties', detail = ambiguous;
	end if;
end $$;

with updated as (
	update party p set county_fips = c.county_codes[1]
	from pg_temp.party_county_candidates c
	where p.id = c.id and p.county_fips is null and p.city is not distinct from c.city
	returning p.id
)
select count(*) as parties_filled from updated;

commit;
