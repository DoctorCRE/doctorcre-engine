begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table if not exists census_county (
	county_fips county_fips primary key,
	name text not null,
	state text not null check (state ~ '^[A-Z]{2}$')
);

alter table party add column if not exists county_fips county_fips references census_county;

create or replace function clear_party_county_on_city_change() returns trigger
language plpgsql as $$
begin
	if old.city is distinct from new.city and old.county_fips = new.county_fips then
		new.county_fips := null;
	end if;
	return new;
end $$;
revoke execute on function clear_party_county_on_city_change() from public;

create or replace trigger clear_party_county_on_city_change before update of city on party
	for each row execute function clear_party_county_on_city_change();

grant select on census_county to engine, engine_reader;

commit;
