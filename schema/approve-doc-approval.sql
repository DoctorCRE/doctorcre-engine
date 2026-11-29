-- Run after approval of the batch migration hashes and publication of Doc preferences.
do $$
declare
	approver uuid;
	approved_count integer;
begin
	perform set_config('lock_timeout', '1s', true);
	perform set_config('search_path', 'next, pg_temp', true);
	if exists (select from ontology_release where key = 'doc-approvals-s3' and published_at is not null) then
		return;
	end if;
	if not exists (select from ontology_release where key = 'doc-preferences-s7' and active) then
		raise check_violation using message = 'Publish the Doc preferences successor before Doc approvals';
	end if;

	select id into strict approver from app_user where slug = 'joe' and is_account_partner;
	perform set_config('engine.user_id', approver::text, true);

	with approved as (
		update ontology_revision set status = 'approved'
		where reason = 'Doc approval requests and grants (S3).' and status = 'proposed' and version = 1
			and (key in ('doc_approval_request', 'doc_grant')
				or key ~ '^[^:]+:next[.]doc_(approval_request|grant):')
		returning kind, key, version
	)
	insert into ontology_release_revision (release_key, kind, key, version)
		select 'doc-approvals-s3', kind, key, version from approved;
	get diagnostics approved_count = row_count;
	if approved_count <> 44 then
		raise check_violation using message = 'Doc approvals require the exact proposed catalog revisions';
	end if;

	insert into ontology_release_revision (release_key, kind, key, version)
		select 'doc-approvals-s3', kind, key, version
		from ontology_release_revision where release_key = 'doc-preferences-s7';
	update ontology_release set active = false where key = 'doc-preferences-s7';
	update ontology_release set active = true where key = 'doc-approvals-s3';
end $$;
