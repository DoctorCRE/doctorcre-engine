-- Set engine.user_id to the partner who approved the exact migrations.
do $$
declare
	prior_release text;
	approved_count integer;
begin
	perform set_config('lock_timeout', '1s', true);
	perform set_config('search_path', 'next, pg_temp', true);
	if exists (select from ontology_release where key = 'account-partner-flag-1' and published_at is not null) then
		return;
	end if;
	select key into strict prior_release from ontology_release where active for update;

	with expected (kind, key, version) as (values
		('attribute', 'column:next.app_user:is_account_partner', 2),
		('rule', 'required:next.app_user:is_account_partner', 1)
	), approved as (
		update ontology_revision r set status = 'approved' from expected e
		where (r.kind, r.key, r.version) = (e.kind, e.key, e.version)
			and r.reason = 'Account partner flag (#2135).' and r.status = 'proposed'
		returning r.kind, r.key, r.version
	)
	insert into ontology_release_revision (release_key, kind, key, version)
		select 'account-partner-flag-1', kind, key, version from approved;
	get diagnostics approved_count = row_count;
	if approved_count <> 2 then
		raise check_violation using message = 'Account partner flag approval requires both reviewed catalog revisions';
	end if;

	insert into ontology_release_revision (release_key, kind, key, version)
		select 'account-partner-flag-1', kind, key, version
		from ontology_release_revision
		where release_key = prior_release and key not in (
			'column:next.app_user:is_account_partner', 'generated:next.app_user:is_account_partner'
		);
	update ontology_release set active = false where key = prior_release;
	update ontology_release set active = true where key = 'account-partner-flag-1';
end $$;
