-- Run after approval of both migration hashes and the practice type mapping.
do $$
declare
	approver uuid;
	approved_count integer;
begin
	perform set_config('lock_timeout', '1s', true);
	perform set_config('search_path', 'next, pg_temp', true);
	if exists (select from ontology_release where key = 'client-practice-types-1' and published_at is not null) then
		return;
	end if;
	if not exists (select from ontology_release where key = 'doc-approvals-s3' and active for update) then
		raise check_violation using message = 'Publish Doc approvals before client practice types';
	end if;

	select id into strict approver from app_user where slug = 'joe' and is_account_partner;
	perform set_config('engine.user_id', approver::text, true);

	with approved as (
		update ontology_revision set status = 'approved'
		where reason = 'Client practice types (#1561).' and status = 'proposed' and version = 1
			and (key = 'practice_type'
				or key ~ '^[^:]+:next[.]practice_type:'
				or key = 'foreign_key:next.client_vertical:client_vertical_listed_type')
		returning kind, key, version
	)
	insert into ontology_release_revision (release_key, kind, key, version)
		select 'client-practice-types-1', kind, key, version from approved;
	get diagnostics approved_count = row_count;
	if approved_count <> 14 then
		raise check_violation using message = 'Client practice type approval requires the 14 proposed catalog revisions';
	end if;

	insert into ontology_release_revision (release_key, kind, key, version)
		select 'client-practice-types-1', kind, key, version
		from ontology_release_revision where release_key = 'doc-approvals-s3';
	update ontology_release set active = false where key = 'doc-approvals-s3';
	update ontology_release set active = true where key = 'client-practice-types-1';
end $$;
