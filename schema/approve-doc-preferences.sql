-- Run after approval of the batch migration hashes and publication of model choice.
do $$
declare
	approver uuid;
	approved_count integer;
begin
	perform set_config('lock_timeout', '1s', true);
	perform set_config('search_path', 'next, pg_temp', true);
	if exists (select from ontology_release where key = 'doc-preferences-s7' and published_at is not null) then
		return;
	end if;
	if not exists (select from ontology_release where key = 'doc-model-choice-1' and active) then
		raise check_violation using message = 'Publish the model choice successor before Doc preferences';
	end if;

	select id into strict approver from app_user where slug = 'joe' and is_account_partner;
	perform set_config('engine.user_id', approver::text, true);

	with approved as (
		update ontology_revision set status = 'approved'
		where reason = 'Doc preferences (#1539).' and status = 'proposed' and version = 1
			and (key in ('doc_preference', 'doc_preference_key', 'doc_preference_option')
				or key ~ '^[^:]+:next[.]doc_preference(_key|_option)?:')
		returning kind, key, version
	)
	insert into ontology_release_revision (release_key, kind, key, version)
		select 'doc-preferences-s7', kind, key, version from approved;
	get diagnostics approved_count = row_count;
	if approved_count <> 62 then
		raise check_violation using message = 'Doc preferences approval requires the 62 proposed catalog revisions';
	end if;

	insert into ontology_release_revision (release_key, kind, key, version)
		select 'doc-preferences-s7', kind, key, version
		from ontology_release_revision where release_key = 'doc-model-choice-1';
	update ontology_release set active = false where key = 'doc-model-choice-1';
	update ontology_release set active = true where key = 'doc-preferences-s7';
end $$;
