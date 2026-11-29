begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table if not exists doc_preference_key (
	key text primary key check (key ~ '^[a-z][a-z_]{0,63}$'),
	label text not null check (label ~ '\S'),
	scope text not null check (scope in ('personal', 'team')),
	default_value text not null,
	unique (key, scope)
);

create table if not exists doc_preference_option (
	key text not null references doc_preference_key,
	value text not null check (value ~ '^[a-z][a-z_]{0,63}$'),
	label text not null check (label ~ '\S'),
	position integer not null check (position > 0),
	primary key (key, value),
	unique (key, position)
);

do $$
begin
	if not exists (
		select from pg_constraint where conrelid = 'doc_preference_key'::regclass
			and conname = 'doc_preference_key_default_option'
	) then
		alter table doc_preference_key add constraint doc_preference_key_default_option
			foreign key (key, default_value) references doc_preference_option
			deferrable initially deferred;
	end if;
end $$;

create table if not exists doc_preference (
	id uuid primary key default gen_random_uuid(),
	key text not null,
	scope text not null,
	owner_user_id uuid,
	is_account_partner boolean not null generated always as (true) stored,
	value text not null,
	changed_by_user_id uuid not null default nullif(current_setting('engine.user_id', true), '')::uuid,
	updated_at timestamptz not null default statement_timestamp(),
	unique nulls not distinct (key, owner_user_id),
	foreign key (key, scope) references doc_preference_key (key, scope),
	foreign key (owner_user_id, is_account_partner) references app_user (id, is_account_partner),
	foreign key (changed_by_user_id, is_account_partner) references app_user (id, is_account_partner),
	foreign key (key, value) references doc_preference_option (key, value),
	check ((owner_user_id is null) = (scope = 'team'))
);

alter table doc_preference enable row level security;
drop policy if exists doc_preference_partner on doc_preference;
create policy doc_preference_partner on doc_preference to engine using (
	nullif(current_setting('engine.job', true), '') is null
	and exists (
		select from app_user actor
		where actor.id = nullif(current_setting('engine.user_id', true), '')::uuid
			and actor.is_account_partner
			and (owner_user_id is null or actor.id = owner_user_id)
	)
)
with check (
	nullif(current_setting('engine.job', true), '') is null
	and changed_by_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and (owner_user_id is null or owner_user_id = changed_by_user_id)
);
revoke all on doc_preference_key, doc_preference_option, doc_preference from public, engine_reader;
grant select on doc_preference_key, doc_preference_option to engine;
grant select, insert, delete on doc_preference to engine;
grant update (value, updated_at, changed_by_user_id) on doc_preference to engine;

insert into doc_preference_key (key, label, scope, default_value) values
	('draft_length', 'Draft length', 'personal', 'standard'),
	('deal_comparison_format', 'Deal comparison format', 'team', 'side_by_side_table')
on conflict do nothing;

insert into doc_preference_option (key, value, label, position) values
	('draft_length', 'standard', 'Standard', 1),
	('draft_length', 'short', 'Short', 2),
	('draft_length', 'detailed', 'Detailed', 3),
	('deal_comparison_format', 'side_by_side_table', 'Side-by-side table', 1),
	('deal_comparison_format', 'one_section_per_deal', 'One section per deal', 2)
on conflict do nothing;

-- Catalog bindings generated from the installed preference tables by scripts/ontology-catalog.ts.
do $$
begin
	if exists (select from ontology_release where key = 'doc-preferences-s7') then return; end if;
	perform set_config('engine.job', 'publisher', true);
	perform set_config('engine.user_id', '', true);

	create temp table doc_preference_catalog on commit drop as
	select *, case kind
		when 'table' then 'concept'
		when 'column' then 'attribute'
		when 'foreign_key' then 'relationship'
		else 'rule'
	end as revision_kind,
	case when kind = 'table' then split_part(object, '.', 2)
		else concat_ws(':', kind, object, name) end as revision_key
	from jsonb_to_recordset($doc_preference_catalog$[
{"kind":"column","object":"next.doc_preference","name":"changed_by_user_id","binding":{"type":"uuid","required":true}},
{"kind":"column","object":"next.doc_preference","name":"id","binding":{"type":"uuid","required":true}},
{"kind":"column","object":"next.doc_preference","name":"is_account_partner","binding":{"type":"boolean","required":true}},
{"kind":"column","object":"next.doc_preference","name":"key","binding":{"type":"text","required":true}},
{"kind":"column","object":"next.doc_preference","name":"owner_user_id","binding":{"type":"uuid","required":false}},
{"kind":"column","object":"next.doc_preference","name":"scope","binding":{"type":"text","required":true}},
{"kind":"column","object":"next.doc_preference","name":"updated_at","binding":{"type":"timestamp with time zone","required":true}},
{"kind":"column","object":"next.doc_preference","name":"value","binding":{"type":"text","required":true}},
{"kind":"column","object":"next.doc_preference_key","name":"default_value","binding":{"type":"text","required":true}},
{"kind":"column","object":"next.doc_preference_key","name":"key","binding":{"type":"text","required":true}},
{"kind":"column","object":"next.doc_preference_key","name":"label","binding":{"type":"text","required":true}},
{"kind":"column","object":"next.doc_preference_key","name":"scope","binding":{"type":"text","required":true}},
{"kind":"column","object":"next.doc_preference_option","name":"key","binding":{"type":"text","required":true}},
{"kind":"column","object":"next.doc_preference_option","name":"label","binding":{"type":"text","required":true}},
{"kind":"column","object":"next.doc_preference_option","name":"position","binding":{"type":"integer","required":true}},
{"kind":"column","object":"next.doc_preference_option","name":"value","binding":{"type":"text","required":true}},
{"kind":"column_privilege","object":"next.doc_preference","name":"changed_by_user_id:engine","binding":{"role":"engine","column":"changed_by_user_id","privileges":["UPDATE"]}},
{"kind":"column_privilege","object":"next.doc_preference","name":"updated_at:engine","binding":{"role":"engine","column":"updated_at","privileges":["UPDATE"]}},
{"kind":"column_privilege","object":"next.doc_preference","name":"value:engine","binding":{"role":"engine","column":"value","privileges":["UPDATE"]}},
{"kind":"constraint","object":"next.doc_preference","name":"doc_preference_check","binding":{"type":"c","columns":["owner_user_id","scope"],"definition":"CHECK (((owner_user_id IS NULL) = (scope = 'team'::text)))"}},
{"kind":"constraint","object":"next.doc_preference","name":"doc_preference_key_owner_user_id_key","binding":{"type":"u","columns":["key","owner_user_id"],"definition":"UNIQUE NULLS NOT DISTINCT (key, owner_user_id)"}},
{"kind":"constraint","object":"next.doc_preference","name":"doc_preference_pkey","binding":{"type":"p","columns":["id"],"definition":"PRIMARY KEY (id)"}},
{"kind":"constraint","object":"next.doc_preference_key","name":"doc_preference_key_key_check","binding":{"type":"c","columns":["key"],"definition":"CHECK ((key ~ '^[a-z][a-z_]{0,63}$'::text))"}},
{"kind":"constraint","object":"next.doc_preference_key","name":"doc_preference_key_key_scope_key","binding":{"type":"u","columns":["key","scope"],"definition":"UNIQUE (key, scope)"}},
{"kind":"constraint","object":"next.doc_preference_key","name":"doc_preference_key_label_check","binding":{"type":"c","columns":["label"],"definition":"CHECK ((label ~ '\\S'::text))"}},
{"kind":"constraint","object":"next.doc_preference_key","name":"doc_preference_key_pkey","binding":{"type":"p","columns":["key"],"definition":"PRIMARY KEY (key)"}},
{"kind":"constraint","object":"next.doc_preference_key","name":"doc_preference_key_scope_check","binding":{"type":"c","columns":["scope"],"definition":"CHECK ((scope = ANY (ARRAY['personal'::text, 'team'::text])))"}},
{"kind":"constraint","object":"next.doc_preference_option","name":"doc_preference_option_key_position_key","binding":{"type":"u","columns":["key","position"],"definition":"UNIQUE (key, \"position\")"}},
{"kind":"constraint","object":"next.doc_preference_option","name":"doc_preference_option_label_check","binding":{"type":"c","columns":["label"],"definition":"CHECK ((label ~ '\\S'::text))"}},
{"kind":"constraint","object":"next.doc_preference_option","name":"doc_preference_option_pkey","binding":{"type":"p","columns":["key","value"],"definition":"PRIMARY KEY (key, value)"}},
{"kind":"constraint","object":"next.doc_preference_option","name":"doc_preference_option_position_check","binding":{"type":"c","columns":["position"],"definition":"CHECK ((\"position\" > 0))"}},
{"kind":"constraint","object":"next.doc_preference_option","name":"doc_preference_option_value_check","binding":{"type":"c","columns":["value"],"definition":"CHECK ((value ~ '^[a-z][a-z_]{0,63}$'::text))"}},
{"kind":"foreign_key","object":"next.doc_preference","name":"doc_preference_changed_by_user_id_is_account_partner_fkey","binding":{"type":"f","target":"next.app_user","columns":["changed_by_user_id","is_account_partner"],"minimum":1,"definition":"FOREIGN KEY (changed_by_user_id, is_account_partner) REFERENCES next.app_user(id, is_account_partner)"}},
{"kind":"foreign_key","object":"next.doc_preference","name":"doc_preference_key_scope_fkey","binding":{"type":"f","target":"next.doc_preference_key","columns":["key","scope"],"minimum":1,"definition":"FOREIGN KEY (key, scope) REFERENCES next.doc_preference_key(key, scope)"}},
{"kind":"foreign_key","object":"next.doc_preference","name":"doc_preference_key_value_fkey","binding":{"type":"f","target":"next.doc_preference_option","columns":["key","value"],"minimum":1,"definition":"FOREIGN KEY (key, value) REFERENCES next.doc_preference_option(key, value)"}},
{"kind":"foreign_key","object":"next.doc_preference","name":"doc_preference_owner_user_id_is_account_partner_fkey","binding":{"type":"f","target":"next.app_user","columns":["owner_user_id","is_account_partner"],"minimum":0,"definition":"FOREIGN KEY (owner_user_id, is_account_partner) REFERENCES next.app_user(id, is_account_partner)"}},
{"kind":"foreign_key","object":"next.doc_preference_key","name":"doc_preference_key_default_option","binding":{"type":"f","target":"next.doc_preference_option","columns":["key","default_value"],"minimum":1,"definition":"FOREIGN KEY (key, default_value) REFERENCES next.doc_preference_option(key, value) DEFERRABLE INITIALLY DEFERRED"}},
{"kind":"foreign_key","object":"next.doc_preference_option","name":"doc_preference_option_key_fkey","binding":{"type":"f","target":"next.doc_preference_key","columns":["key"],"minimum":1,"definition":"FOREIGN KEY (key) REFERENCES next.doc_preference_key(key)"}},
{"kind":"generated","object":"next.doc_preference","name":"is_account_partner","binding":{"column":"is_account_partner","storage":"s","expression":"true"}},
{"kind":"required","object":"next.doc_preference","name":"changed_by_user_id","binding":{"column":"changed_by_user_id"}},
{"kind":"required","object":"next.doc_preference","name":"id","binding":{"column":"id"}},
{"kind":"required","object":"next.doc_preference","name":"is_account_partner","binding":{"column":"is_account_partner"}},
{"kind":"required","object":"next.doc_preference","name":"key","binding":{"column":"key"}},
{"kind":"required","object":"next.doc_preference","name":"scope","binding":{"column":"scope"}},
{"kind":"required","object":"next.doc_preference","name":"updated_at","binding":{"column":"updated_at"}},
{"kind":"required","object":"next.doc_preference","name":"value","binding":{"column":"value"}},
{"kind":"required","object":"next.doc_preference_key","name":"default_value","binding":{"column":"default_value"}},
{"kind":"required","object":"next.doc_preference_key","name":"key","binding":{"column":"key"}},
{"kind":"required","object":"next.doc_preference_key","name":"label","binding":{"column":"label"}},
{"kind":"required","object":"next.doc_preference_key","name":"scope","binding":{"column":"scope"}},
{"kind":"required","object":"next.doc_preference_option","name":"key","binding":{"column":"key"}},
{"kind":"required","object":"next.doc_preference_option","name":"label","binding":{"column":"label"}},
{"kind":"required","object":"next.doc_preference_option","name":"position","binding":{"column":"position"}},
{"kind":"required","object":"next.doc_preference_option","name":"value","binding":{"column":"value"}},
{"kind":"row_policy","object":"next.doc_preference","name":"doc_preference_partner","binding":{"check":"((NULLIF(current_setting('engine.job'::text, true), ''::text) IS NULL) AND (changed_by_user_id = (NULLIF(current_setting('engine.user_id'::text, true), ''::text))::uuid) AND ((owner_user_id IS NULL) OR (owner_user_id = changed_by_user_id)))","roles":["engine"],"using":"((NULLIF(current_setting('engine.job'::text, true), ''::text) IS NULL) AND (EXISTS ( SELECT\n   FROM next.app_user actor\n  WHERE ((actor.id = (NULLIF(current_setting('engine.user_id'::text, true), ''::text))::uuid) AND actor.is_account_partner AND ((doc_preference.owner_user_id IS NULL) OR (actor.id = doc_preference.owner_user_id))))))","command":"*","permissive":true}},
{"kind":"row_security","object":"next.doc_preference","name":"","binding":{"forced":false,"enabled":true}},
{"kind":"table","object":"next.doc_preference","name":"","binding":{"identity":["id"]}},
{"kind":"table","object":"next.doc_preference_key","name":"","binding":{"identity":["key"]}},
{"kind":"table","object":"next.doc_preference_option","name":"","binding":{"identity":["key","value"]}},
{"kind":"table_privilege","object":"next.doc_preference","name":"engine","binding":{"privileges":["DELETE","INSERT","SELECT"]}},
{"kind":"table_privilege","object":"next.doc_preference_key","name":"engine","binding":{"privileges":["SELECT"]}},
{"kind":"table_privilege","object":"next.doc_preference_option","name":"engine","binding":{"privileges":["SELECT"]}}
	]$doc_preference_catalog$) as entry(kind text, object text, name text, binding jsonb);

	insert into ontology_item (kind, key)
	select revision_kind, revision_key from doc_preference_catalog;
	insert into ontology_revision (kind, key, version, label, definition, reason, effective_on)
	select revision_kind, revision_key, 1,
		case when kind = 'table' then initcap(replace(revision_key, '_', ' '))
			else initcap(replace(kind, '_', ' ')) || ' ' || coalesce(nullif(name, ''), object) end,
		'Catalog ' || replace(kind, '_', ' ') || ' for ' || object || '.',
		'Doc preferences (#1539).', date '2026-11-28'
	from doc_preference_catalog;
	insert into ontology_source (kind, key, version, source_kind, reference)
	select revision_kind, revision_key, 1, 'schema', concat_ws(':', object, kind, name)
	from doc_preference_catalog;

	insert into ontology_concept (key, version, visibility)
	select revision_key, 1, 'internal' from doc_preference_catalog where kind = 'table';
	insert into ontology_storage (key, version, storage_object, storage_kind, identity_columns)
	select revision_key, 1, object, 'table', array(select jsonb_array_elements_text(binding->'identity'))
	from doc_preference_catalog where kind = 'table';
	insert into ontology_attribute (key, version, owner_kind, owner_key, storage_object, source_field, value_type, empty_meaning)
	select revision_key, 1, 'concept', split_part(object, '.', 2), object, name, binding->>'type',
		case when (binding->>'required')::boolean then 'A value is required.' else 'No value is recorded.' end
	from doc_preference_catalog where kind = 'column';
	insert into ontology_relationship (key, version, source_key, target_key, direction,
		minimum, maximum, owning_object, enforcement_object, binding)
	select revision_key, 1, split_part(object, '.', 2), split_part(binding->>'target', '.', 2),
		'forward', (binding->>'minimum')::integer, 1, object, name, binding
	from doc_preference_catalog where kind = 'foreign_key';
	insert into ontology_rule (key, version, owning_object, enforcement_object, binding)
	select revision_key, 1, object, name, binding
	from doc_preference_catalog where kind not in ('table', 'column', 'foreign_key');

	update ontology_revision r set status = 'proposed'
	from doc_preference_catalog c where (r.kind, r.key, r.version) = (c.revision_kind, c.revision_key, 1);
	insert into ontology_release (key, effective_on) values ('doc-preferences-s7', date '2026-11-28');
end $$;

commit;
