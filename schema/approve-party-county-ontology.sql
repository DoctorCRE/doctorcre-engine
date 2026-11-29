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

	with approved as (
		update ontology_revision set status = 'approved'
		where reason = 'Party county (#1370).' and status = 'proposed' and version = 1
			and (key = 'census_county' or key ~ '^[^:]+:next[.]census_county:'
				or key in ('column:next.party:county_fips', 'foreign_key:next.party:party_county_fips_fkey'))
		returning kind, key, version
	)
	insert into ontology_release_revision (release_key, kind, key, version)
		select 'party-county-1', kind, key, version from approved;
	get diagnostics approved_count = row_count;
	if approved_count <> 13 then
		raise check_violation using message = 'Party county approval requires the 13 proposed catalog revisions';
	end if;

	insert into ontology_release_revision (release_key, kind, key, version)
		select 'party-county-1', kind, key, version from ontology_release_revision where release_key = prior_release;
	update ontology_release set active = false where key = prior_release;
	update ontology_release set active = true where key = 'party-county-1';
end $$;
