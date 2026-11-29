-- Run after review and approval of this file and the proposed revisions.
-- Set engine.user_id to the approving partner for this session.
do $$
declare
	prior_release text;
	approved_count integer;
begin
	perform set_config('lock_timeout', '1s', true);
	perform set_config('search_path', 'next, pg_temp', true);
	if exists (select from ontology_release where key = 'party-county-1' and published_at is not null) then
		return;
	end if;
	select key into strict prior_release from ontology_release where active for update;

	with expected (kind, key, version) as (values
		('attribute', 'column:next.census_county:county_fips', 1),
		('attribute', 'column:next.census_county:name', 1),
		('attribute', 'column:next.census_county:state', 1),
		('attribute', 'column:next.party:county_fips', 1),
		('concept', 'census_county', 1),
		('relationship', 'foreign_key:next.party:party_county_fips_fkey', 1),
		('rule', 'constraint:next.census_county:census_county_pkey', 1),
		('rule', 'constraint:next.census_county:census_county_state_check', 1),
		('rule', 'required:next.census_county:county_fips', 1),
		('rule', 'required:next.census_county:name', 1),
		('rule', 'required:next.census_county:state', 1),
		('rule', 'table_privilege:next.census_county:engine', 1),
		('rule', 'table_privilege:next.census_county:engine_reader', 1),
		('rule', 'trigger:next.party:clear_party_county_on_city_change', 1)
	), approved as (
		update ontology_revision r set status = 'approved' from expected e
		where (r.kind, r.key, r.version) = (e.kind, e.key, e.version)
			and r.reason = 'Party county (#1370).' and r.status = 'proposed'
		returning r.kind, r.key, r.version
	)
	insert into ontology_release_revision (release_key, kind, key, version)
		select 'party-county-1', kind, key, version from approved;
	get diagnostics approved_count = row_count;
	if approved_count <> 14 then
		raise check_violation using message = 'Party county approval requires all 14 reviewed catalog revisions';
	end if;

	insert into ontology_release_revision (release_key, kind, key, version)
		select 'party-county-1', kind, key, version from ontology_release_revision where release_key = prior_release;
	update ontology_release set active = false where key = prior_release;
	update ontology_release set active = true where key = 'party-county-1';
end $$;
