begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table if not exists census_county (
	county_fips county_fips primary key,
	name text not null,
	state text not null check (state ~ '^[A-Z]{2}$')
);

alter table party add column if not exists county_fips county_fips references census_county;
grant select on census_county to engine, engine_reader;

commit;
