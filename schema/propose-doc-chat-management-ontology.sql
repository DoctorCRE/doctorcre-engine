begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

do $$
begin
	if exists (select from ontology_release where key = 'doc-chat-management-1') then
		return;
	end if;
	perform set_config('engine.job', 'publisher', true);
	perform set_config('engine.user_id', '', true);

	create temp table doc_chat_management_catalog on commit drop as
	select *, case when kind = 'column' then 'attribute' else 'rule' end as revision_kind,
		concat_ws(':', kind, object, name) as revision_key
	from jsonb_to_recordset($doc_chat_management_catalog$[
{"kind":"column","object":"next.doc_conversation","name":"archived_at","binding":{"type":"timestamp with time zone"},"definition":"When the partner archived this chat.","empty_meaning":"The chat is active."},
{"kind":"column","object":"next.doc_conversation","name":"pinned_at","binding":{"type":"timestamp with time zone"},"definition":"When the partner pinned this chat.","empty_meaning":"The chat is unpinned."},
{"kind":"column","object":"next.doc_conversation","name":"seen_at","binding":{"type":"timestamp with time zone"},"definition":"Answers through this time count as seen.","empty_meaning":"The chat's answers count as unread."},
{"kind":"column","object":"next.doc_conversation","name":"title","binding":{"type":"text"},"definition":"The title the partner gave this chat.","empty_meaning":"The title comes from the first question."},
{"kind":"column","object":"next.doc_turn","name":"answered_at","binding":{"type":"timestamp with time zone"},"definition":"When Doc answered this turn.","empty_meaning":"The turn has no answer or predates answer timestamps."},
{"kind":"column_privilege","object":"next.doc_conversation","name":"archived_at:engine","binding":{"role":"engine","column":"archived_at","privileges":["UPDATE"]},"definition":"The Engine can archive and restore the partner's chat."},
{"kind":"column_privilege","object":"next.doc_conversation","name":"pinned_at:engine","binding":{"role":"engine","column":"pinned_at","privileges":["UPDATE"]},"definition":"The Engine can pin and unpin the partner's chat."},
{"kind":"column_privilege","object":"next.doc_conversation","name":"seen_at:engine","binding":{"role":"engine","column":"seen_at","privileges":["UPDATE"]},"definition":"The Engine can mark the partner's chat seen or unread."},
{"kind":"column_privilege","object":"next.doc_conversation","name":"title:engine","binding":{"role":"engine","column":"title","privileges":["UPDATE"]},"definition":"The Engine can rename the partner's chat."},
{"kind":"constraint","object":"next.doc_conversation","name":"doc_conversation_title","binding":{"type":"c","columns":["title"],"definition":"CHECK ((((length(btrim(title)) >= 1) AND (length(btrim(title)) <= 120)) AND (title = btrim(title))))"},"definition":"A custom title has 1 to 120 characters with no leading or trailing spaces."},
{"kind":"trigger","object":"next.doc_turn","name":"stamp_doc_turn_answer","binding":{"enabled":"O","definition":"CREATE TRIGGER stamp_doc_turn_answer BEFORE INSERT OR UPDATE OF state ON next.doc_turn FOR EACH ROW EXECUTE FUNCTION next.stamp_doc_turn_answer()"},"definition":"Doc records the answer time when a turn becomes answered."}
	]$doc_chat_management_catalog$) as entry(kind text, object text, name text, binding jsonb,
		definition text, empty_meaning text);

	insert into ontology_item (kind, key)
		select revision_kind, revision_key from doc_chat_management_catalog;
	insert into ontology_revision (kind, key, version, label, definition, reason, effective_on)
		select revision_kind, revision_key, 1, initcap(replace(name, '_', ' ')),
			definition, 'Doc chat management (#2322).', date '2026-12-07'
		from doc_chat_management_catalog;
	insert into ontology_source (kind, key, version, source_kind, reference)
		select revision_kind, revision_key, 1, 'schema', concat_ws(':', object, kind, name)
		from doc_chat_management_catalog;
	insert into ontology_attribute (key, version, owner_kind, owner_key, storage_object, source_field, value_type, empty_meaning)
		select revision_key, 1, 'concept', split_part(object, '.', 2), object, name, binding->>'type', empty_meaning
		from doc_chat_management_catalog where revision_kind = 'attribute';
	insert into ontology_rule (key, version, owning_object, enforcement_object, binding)
		select revision_key, 1, object, name, binding from doc_chat_management_catalog where revision_kind = 'rule';

	update ontology_revision r set status = 'proposed'
		from doc_chat_management_catalog c
		where (r.kind, r.key, r.version) = (c.revision_kind, c.revision_key, 1);
	insert into ontology_release (key, effective_on) values ('doc-chat-management-1', date '2026-12-07');
end $$;

commit;
