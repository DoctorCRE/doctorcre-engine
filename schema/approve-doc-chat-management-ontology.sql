-- Set engine.user_id to the partner who approved the exact migrations.
do $$
declare
	prior_release text;
	approved_count integer;
begin
	perform set_config('lock_timeout', '1s', true);
	perform set_config('search_path', 'next, pg_temp', true);
	if exists (select from ontology_release where key = 'doc-chat-management-1' and published_at is not null) then
		return;
	end if;
	select key into strict prior_release from ontology_release where active for update;

	with expected (kind, key) as (values
		('attribute', 'column:next.doc_conversation:archived_at'),
		('attribute', 'column:next.doc_conversation:pinned_at'),
		('attribute', 'column:next.doc_conversation:seen_at'),
		('attribute', 'column:next.doc_conversation:title'),
		('attribute', 'column:next.doc_turn:answered_at'),
		('rule', 'column_privilege:next.doc_conversation:archived_at:engine'),
		('rule', 'column_privilege:next.doc_conversation:pinned_at:engine'),
		('rule', 'column_privilege:next.doc_conversation:seen_at:engine'),
		('rule', 'column_privilege:next.doc_conversation:title:engine'),
		('rule', 'constraint:next.doc_conversation:doc_conversation_title'),
		('rule', 'trigger:next.doc_turn:stamp_doc_turn_answer')
	), approved as (
		update ontology_revision r set status = 'approved' from expected e
		where (r.kind, r.key, r.version) = (e.kind, e.key, 1)
			and r.reason = 'Doc chat management (#2322).' and r.status = 'proposed'
		returning r.kind, r.key, r.version
	)
	insert into ontology_release_revision (release_key, kind, key, version)
		select 'doc-chat-management-1', kind, key, version from approved;
	get diagnostics approved_count = row_count;
	if approved_count <> 11 then
		raise check_violation using message = 'Doc chat management approval requires all 11 reviewed catalog revisions';
	end if;

	insert into ontology_release_revision (release_key, kind, key, version)
		select 'doc-chat-management-1', kind, key, version from ontology_release_revision where release_key = prior_release;
	update ontology_release set active = false where key = prior_release;
	update ontology_release set active = true where key = 'doc-chat-management-1';
end $$;
