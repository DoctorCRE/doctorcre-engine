-- Rehearse this file and approve-doc-model-choice.sql together before deploying the S2 engine.
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table if not exists doc_model_choice (
	owner_user_id uuid primary key,
	is_account_partner boolean generated always as (true) stored,
	first_provider text not null check (first_provider in ('claude', 'codex', 'grok', 'gemini')),
	first_model text check (first_model ~ '\S' and char_length(first_model) <= 100 and lower(btrim(first_model)) <> 'default'),
	first_effort text check (first_effort in ('minimal', 'low', 'medium', 'high', 'xhigh', 'max')),
	second_provider text check (second_provider in ('claude', 'codex', 'grok', 'gemini') and second_provider <> first_provider),
	second_model text check (second_model ~ '\S' and char_length(second_model) <= 100 and lower(btrim(second_model)) <> 'default'),
	second_effort text check (second_effort in ('minimal', 'low', 'medium', 'high', 'xhigh', 'max')),
	updated_at timestamptz not null default now(),
	check (second_provider is not null or num_nonnulls(second_model, second_effort) = 0),
	foreign key (owner_user_id, is_account_partner) references app_user (id, is_account_partner)
);

create table if not exists doc_link_provider (
	owner_user_id uuid not null references doc_link on delete cascade,
	provider text not null check (provider in ('claude', 'codex', 'grok', 'gemini')),
	readiness text check (readiness in ('ready', 'signed_out', 'plan_limited')),
	mail_readiness text check (mail_readiness in ('ready', 'signed_out', 'plan_limited')),
	resets_at timestamptz check (resets_at is null or readiness is not distinct from 'plan_limited'),
	checked_at timestamptz not null default now(),
	models jsonb not null check (jsonb_typeof(models) = 'array'),
	primary key (owner_user_id, provider)
);

alter table doc_link_provider add column if not exists unavailable_reason text;

alter table doc_model_choice enable row level security;
alter table doc_link_provider enable row level security;
drop policy if exists doc_model_choice_owner on doc_model_choice;
create policy doc_model_choice_owner on doc_model_choice to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
drop policy if exists doc_link_provider_owner on doc_link_provider;
create policy doc_link_provider_owner on doc_link_provider to engine using (
	owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
	and nullif(current_setting('engine.job', true), '') is null
);
revoke all on doc_model_choice, doc_link_provider from public, engine_reader;
grant select, insert on doc_model_choice to engine;
grant update (first_provider, first_model, first_effort, second_provider, second_model, second_effort, updated_at) on doc_model_choice to engine;
grant select, insert, delete on doc_link_provider to engine;
grant update (readiness, mail_readiness, unavailable_reason, resets_at, checked_at, models) on doc_link_provider to engine;

alter table doc_turn drop constraint if exists doc_turn_answered_by;
update doc_turn set answered_by = 'claude' where answered_by = 'mac';
alter table doc_turn alter column answered_by set default 'claude',
	alter column answered_by drop not null,
	add constraint doc_turn_answered_by check (answered_by in ('claude', 'codex', 'grok', 'gemini', 'backup'));

-- This catalog delta uses the same projection as scripts/ontology-catalog.sql.
create temp table doc_model_catalog_seed on commit drop as
select * from jsonb_to_recordset($doc_model_catalog$[
{"kind":"column","object":"next.doc_link_provider","name":"checked_at","binding":{"type": "timestamp with time zone", "required": true}},
{"kind":"column","object":"next.doc_link_provider","name":"mail_readiness","binding":{"type": "text", "required": false}},
{"kind":"column","object":"next.doc_link_provider","name":"models","binding":{"type": "jsonb", "required": true}},
{"kind":"column","object":"next.doc_link_provider","name":"owner_user_id","binding":{"type": "uuid", "required": true}},
{"kind":"column","object":"next.doc_link_provider","name":"provider","binding":{"type": "text", "required": true}},
{"kind":"column","object":"next.doc_link_provider","name":"readiness","binding":{"type": "text", "required": false}},
{"kind":"column","object":"next.doc_link_provider","name":"resets_at","binding":{"type": "timestamp with time zone", "required": false}},
{"kind":"column","object":"next.doc_link_provider","name":"unavailable_reason","binding":{"type":"text","required":false}},
{"kind":"column","object":"next.doc_turn","name":"answered_by","binding":{"type":"text","required":false}},
{"kind":"column","object":"next.doc_model_choice","name":"first_effort","binding":{"type": "text", "required": false}},
{"kind":"column","object":"next.doc_model_choice","name":"first_model","binding":{"type": "text", "required": false}},
{"kind":"column","object":"next.doc_model_choice","name":"first_provider","binding":{"type": "text", "required": true}},
{"kind":"column","object":"next.doc_model_choice","name":"is_account_partner","binding":{"type": "boolean", "required": false}},
{"kind":"column","object":"next.doc_model_choice","name":"owner_user_id","binding":{"type": "uuid", "required": true}},
{"kind":"column","object":"next.doc_model_choice","name":"second_effort","binding":{"type": "text", "required": false}},
{"kind":"column","object":"next.doc_model_choice","name":"second_model","binding":{"type": "text", "required": false}},
{"kind":"column","object":"next.doc_model_choice","name":"second_provider","binding":{"type": "text", "required": false}},
{"kind":"column","object":"next.doc_model_choice","name":"updated_at","binding":{"type": "timestamp with time zone", "required": true}},
{"kind":"column_privilege","object":"next.doc_link_provider","name":"checked_at:engine","binding":{"role": "engine", "column": "checked_at", "privileges": ["UPDATE"]}},
{"kind":"column_privilege","object":"next.doc_link_provider","name":"mail_readiness:engine","binding":{"role": "engine", "column": "mail_readiness", "privileges": ["UPDATE"]}},
{"kind":"column_privilege","object":"next.doc_link_provider","name":"models:engine","binding":{"role": "engine", "column": "models", "privileges": ["UPDATE"]}},
{"kind":"column_privilege","object":"next.doc_link_provider","name":"readiness:engine","binding":{"role": "engine", "column": "readiness", "privileges": ["UPDATE"]}},
{"kind":"column_privilege","object":"next.doc_link_provider","name":"resets_at:engine","binding":{"role": "engine", "column": "resets_at", "privileges": ["UPDATE"]}},
{"kind":"column_privilege","object":"next.doc_link_provider","name":"unavailable_reason:engine","binding":{"role":"engine","column":"unavailable_reason","privileges":["UPDATE"]}},
{"kind":"column_privilege","object":"next.doc_model_choice","name":"first_effort:engine","binding":{"role": "engine", "column": "first_effort", "privileges": ["UPDATE"]}},
{"kind":"column_privilege","object":"next.doc_model_choice","name":"first_model:engine","binding":{"role": "engine", "column": "first_model", "privileges": ["UPDATE"]}},
{"kind":"column_privilege","object":"next.doc_model_choice","name":"first_provider:engine","binding":{"role": "engine", "column": "first_provider", "privileges": ["UPDATE"]}},
{"kind":"column_privilege","object":"next.doc_model_choice","name":"second_effort:engine","binding":{"role": "engine", "column": "second_effort", "privileges": ["UPDATE"]}},
{"kind":"column_privilege","object":"next.doc_model_choice","name":"second_model:engine","binding":{"role": "engine", "column": "second_model", "privileges": ["UPDATE"]}},
{"kind":"column_privilege","object":"next.doc_model_choice","name":"second_provider:engine","binding":{"role": "engine", "column": "second_provider", "privileges": ["UPDATE"]}},
{"kind":"column_privilege","object":"next.doc_model_choice","name":"updated_at:engine","binding":{"role": "engine", "column": "updated_at", "privileges": ["UPDATE"]}},
{"kind":"constraint","object":"next.doc_link_provider","name":"doc_link_provider_check","binding":{"type": "c", "columns": ["resets_at", "readiness"], "definition": "CHECK (((resets_at IS NULL) OR (NOT (readiness IS DISTINCT FROM 'plan_limited'::text))))"}},
{"kind":"constraint","object":"next.doc_link_provider","name":"doc_link_provider_mail_readiness_check","binding":{"type": "c", "columns": ["mail_readiness"], "definition": "CHECK ((mail_readiness = ANY (ARRAY['ready'::text, 'signed_out'::text, 'plan_limited'::text])))"}},
{"kind":"constraint","object":"next.doc_link_provider","name":"doc_link_provider_models_check","binding":{"type": "c", "columns": ["models"], "definition": "CHECK ((jsonb_typeof(models) = 'array'::text))"}},
{"kind":"constraint","object":"next.doc_link_provider","name":"doc_link_provider_pkey","binding":{"type": "p", "columns": ["owner_user_id", "provider"], "definition": "PRIMARY KEY (owner_user_id, provider)"}},
{"kind":"constraint","object":"next.doc_link_provider","name":"doc_link_provider_provider_check","binding":{"type": "c", "columns": ["provider"], "definition": "CHECK ((provider = ANY (ARRAY['claude'::text, 'codex'::text, 'grok'::text, 'gemini'::text])))"}},
{"kind":"constraint","object":"next.doc_link_provider","name":"doc_link_provider_readiness_check","binding":{"type": "c", "columns": ["readiness"], "definition": "CHECK ((readiness = ANY (ARRAY['ready'::text, 'signed_out'::text, 'plan_limited'::text])))"}},
{"kind":"constraint","object":"next.doc_model_choice","name":"doc_model_choice_check","binding":{"type": "c", "columns": ["second_provider", "first_provider"], "definition": "CHECK (((second_provider = ANY (ARRAY['claude'::text, 'codex'::text, 'grok'::text, 'gemini'::text])) AND (second_provider <> first_provider)))"}},
{"kind":"constraint","object":"next.doc_model_choice","name":"doc_model_choice_check1","binding":{"type": "c", "columns": ["second_provider", "second_model", "second_effort"], "definition": "CHECK (((second_provider IS NOT NULL) OR (num_nonnulls(second_model, second_effort) = 0)))"}},
{"kind":"constraint","object":"next.doc_model_choice","name":"doc_model_choice_first_effort_check","binding":{"type": "c", "columns": ["first_effort"], "definition": "CHECK ((first_effort = ANY (ARRAY['minimal'::text, 'low'::text, 'medium'::text, 'high'::text, 'xhigh'::text, 'max'::text])))"}},
{"kind":"constraint","object":"next.doc_model_choice","name":"doc_model_choice_first_model_check","binding":{"type": "c", "columns": ["first_model"], "definition": "CHECK (((first_model ~ '\\S'::text) AND (char_length(first_model) <= 100) AND (lower(btrim(first_model)) <> 'default'::text)))"}},
{"kind":"constraint","object":"next.doc_model_choice","name":"doc_model_choice_first_provider_check","binding":{"type": "c", "columns": ["first_provider"], "definition": "CHECK ((first_provider = ANY (ARRAY['claude'::text, 'codex'::text, 'grok'::text, 'gemini'::text])))"}},
{"kind":"constraint","object":"next.doc_model_choice","name":"doc_model_choice_pkey","binding":{"type": "p", "columns": ["owner_user_id"], "definition": "PRIMARY KEY (owner_user_id)"}},
{"kind":"constraint","object":"next.doc_model_choice","name":"doc_model_choice_second_effort_check","binding":{"type": "c", "columns": ["second_effort"], "definition": "CHECK ((second_effort = ANY (ARRAY['minimal'::text, 'low'::text, 'medium'::text, 'high'::text, 'xhigh'::text, 'max'::text])))"}},
{"kind":"constraint","object":"next.doc_model_choice","name":"doc_model_choice_second_model_check","binding":{"type": "c", "columns": ["second_model"], "definition": "CHECK (((second_model ~ '\\S'::text) AND (char_length(second_model) <= 100) AND (lower(btrim(second_model)) <> 'default'::text)))"}},
{"kind":"constraint","object":"next.doc_turn","name":"doc_turn_answered_by","binding":{"type": "c", "columns": ["answered_by"], "definition": "CHECK ((answered_by = ANY (ARRAY['claude'::text, 'codex'::text, 'grok'::text, 'gemini'::text, 'backup'::text])))"}},
{"kind":"foreign_key","object":"next.doc_link_provider","name":"doc_link_provider_owner_user_id_fkey","binding":{"type": "f", "target": "next.doc_link", "columns": ["owner_user_id"], "minimum": 1, "definition": "FOREIGN KEY (owner_user_id) REFERENCES next.doc_link(owner_user_id) ON DELETE CASCADE"}},
{"kind":"foreign_key","object":"next.doc_model_choice","name":"doc_model_choice_owner_user_id_is_account_partner_fkey","binding":{"type": "f", "target": "next.app_user", "columns": ["owner_user_id", "is_account_partner"], "minimum": 0, "definition": "FOREIGN KEY (owner_user_id, is_account_partner) REFERENCES next.app_user(id, is_account_partner)"}},
{"kind":"generated","object":"next.doc_model_choice","name":"is_account_partner","binding":{"column": "is_account_partner", "storage": "s", "expression": "true"}},
{"kind":"required","object":"next.doc_link_provider","name":"checked_at","binding":{"column": "checked_at"}},
{"kind":"required","object":"next.doc_link_provider","name":"models","binding":{"column": "models"}},
{"kind":"required","object":"next.doc_link_provider","name":"owner_user_id","binding":{"column": "owner_user_id"}},
{"kind":"required","object":"next.doc_link_provider","name":"provider","binding":{"column": "provider"}},
{"kind":"required","object":"next.doc_model_choice","name":"first_provider","binding":{"column": "first_provider"}},
{"kind":"required","object":"next.doc_model_choice","name":"owner_user_id","binding":{"column": "owner_user_id"}},
{"kind":"required","object":"next.doc_model_choice","name":"updated_at","binding":{"column": "updated_at"}},
{"kind":"row_policy","object":"next.doc_link_provider","name":"doc_link_provider_owner","binding":{"roles": ["engine"], "using": "((owner_user_id = (NULLIF(current_setting('engine.user_id'::text, true), ''::text))::uuid) AND (NULLIF(current_setting('engine.job'::text, true), ''::text) IS NULL))", "command": "*", "permissive": true}},
{"kind":"row_policy","object":"next.doc_model_choice","name":"doc_model_choice_owner","binding":{"roles": ["engine"], "using": "((owner_user_id = (NULLIF(current_setting('engine.user_id'::text, true), ''::text))::uuid) AND (NULLIF(current_setting('engine.job'::text, true), ''::text) IS NULL))", "command": "*", "permissive": true}},
{"kind":"row_security","object":"next.doc_link_provider","name":"","binding":{"forced": false, "enabled": true}},
{"kind":"row_security","object":"next.doc_model_choice","name":"","binding":{"forced": false, "enabled": true}},
{"kind":"table","object":"next.doc_link_provider","name":"","binding":{"identity": ["owner_user_id", "provider"]}},
{"kind":"table","object":"next.doc_model_choice","name":"","binding":{"identity": ["owner_user_id"]}},
{"kind":"table_privilege","object":"next.doc_link_provider","name":"engine","binding":{"privileges": ["DELETE", "INSERT", "SELECT"]}},
{"kind":"table_privilege","object":"next.doc_model_choice","name":"engine","binding":{"privileges": ["INSERT", "SELECT"]}}
]$doc_model_catalog$) as catalog(kind text, object text, name text, binding jsonb);

do $$
begin
	if exists (select from ontology_release where key = 'doc-model-choice-1') then return; end if;
	perform set_config('engine.job', 'publisher', true);
	perform set_config('engine.user_id', '', true);

	create temp table doc_model_revisions on commit drop as
	select s.*,
		case s.kind when 'table' then 'concept' when 'column' then 'attribute'
			when 'foreign_key' then 'relationship' else 'rule' end as revision_kind,
		case when s.kind = 'table' then split_part(s.object, '.', 2)
			else concat_ws(':', s.kind, s.object, s.name) end as key,
		case when s.object = 'next.doc_turn' then 2 else 1 end as version
	from doc_model_catalog_seed s;

	insert into ontology_item (kind, key)
		select revision_kind, key from doc_model_revisions on conflict do nothing;
	insert into ontology_revision (kind, key, version, label, definition, reason, effective_on)
		select revision_kind, key, version, initcap(replace(coalesce(nullif(name, ''), split_part(object, '.', 2)), '_', ' ')),
			'Catalog ' || replace(kind, '_', ' ') || ' for ' || object || '.',
			'Doc model choice (#1507)', date '2026-11-28'
		from doc_model_revisions;
	insert into ontology_source (kind, key, version, source_kind, reference)
		select revision_kind, key, version, 'schema', concat_ws(':', object, kind, name)
		from doc_model_revisions
		union all
		select revision_kind, key, version, 'decision',
			'https://github.com/DoctorCRE/doctorcre-engine/issues/1507'
		from doc_model_revisions
		union all
		select revision_kind, key, version, 'decision',
			'https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/decisions.md'
		from doc_model_revisions;
	insert into ontology_concept (key, version, visibility)
		select key, version, 'internal' from doc_model_revisions where kind = 'table';
	insert into ontology_storage (key, version, storage_object, storage_kind, identity_columns)
		select key, version, object, 'table', array(select jsonb_array_elements_text(binding->'identity'))
		from doc_model_revisions where kind = 'table';
	insert into ontology_attribute (key, version, owner_kind, owner_key, storage_object, source_field, value_type, empty_meaning)
		select key, version, 'concept', split_part(object, '.', 2), object, name, binding->>'type',
			case when (binding->>'required')::boolean then 'A value is required.' else 'No value is recorded.' end
		from doc_model_revisions where kind = 'column';
	insert into ontology_relationship (key, version, source_key, target_key, direction,
		minimum, maximum, owning_object, enforcement_object, binding)
		select key, version, split_part(object, '.', 2), split_part(binding->>'target', '.', 2), 'forward',
			(binding->>'minimum')::integer, 1, object, name, binding
		from doc_model_revisions where kind = 'foreign_key';
	insert into ontology_rule (key, version, owning_object, enforcement_object, binding)
		select key, version, object, name, binding from doc_model_revisions where revision_kind = 'rule';
	update ontology_revision r set status = 'proposed'
		from doc_model_revisions d where (r.kind, r.key, r.version) = (d.revision_kind, d.key, d.version);
	insert into ontology_release (key, effective_on) values ('doc-model-choice-1', date '2026-11-28');
end $$;

commit;
