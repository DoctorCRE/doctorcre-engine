-- Run after the approving partner signs off on both migration hashes.
do $$
declare
	approver uuid;
	prior_release text;
	approved_count integer;
begin
	perform set_config('lock_timeout', '1s', true);
	perform set_config('search_path', 'next, pg_temp', true);
	if exists (select from ontology_release where key = 'doc-model-choice-1' and published_at is not null) then
		return;
	end if;

	select id into strict approver from app_user where slug = 'joe' and is_account_partner;
	perform set_config('engine.user_id', approver::text, true);
	select key into strict prior_release from ontology_release where active;

	update ontology_revision set status = 'approved'
		where reason = 'Doc model choice (#1507)' and status = 'proposed'
		and ((version = 1 and (key in ('doc_model_choice', 'doc_link_provider')
			or key ~ '^[^:]+:next\.(doc_model_choice|doc_link_provider):'))
			or (version = 2 and key in ('constraint:next.doc_turn:doc_turn_answered_by', 'column:next.doc_turn:answered_by')));
	get diagnostics approved_count = row_count;
	if approved_count <> 64 then
		raise check_violation using message = 'Model choice approval requires the 64 proposed catalog revisions';
	end if;

	insert into ontology_release_revision (release_key, kind, key, version)
		select 'doc-model-choice-1', prior.kind, prior.key, prior.version
		from ontology_release_revision prior
		where prior.release_key = prior_release and prior.key <> 'required:next.doc_turn:answered_by'
		and not exists (
			select from ontology_revision r where (r.kind, r.key) = (prior.kind, prior.key)
				and r.reason = 'Doc model choice (#1507)'
		)
		union all
		select 'doc-model-choice-1', kind, key, version from ontology_revision
		where reason = 'Doc model choice (#1507)' and decided_by_user_id = approver;
	update ontology_release set active = false where key = prior_release;
	update ontology_release set active = true where key = 'doc-model-choice-1';
end $$;
