begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table if not exists doc_approval_request (
	id uuid primary key default gen_random_uuid(),
	owner_user_id uuid not null,
	turn_id uuid not null,
	claim_id uuid not null,
	capability text not null check (capability in ('file_write', 'command_execution', 'external_change')),
	target text not null check (length(btrim(target)) between 1 and 2048),
	limits text not null check (length(btrim(limits)) between 1 and 2048),
	decision text check (decision in ('approve', 'deny')),
	unique (id, owner_user_id, decision),
	foreign key (turn_id, owner_user_id) references doc_turn (id, owner_user_id) on delete cascade
);

alter table doc_approval_request add column if not exists file_binding jsonb;

create unique index if not exists doc_approval_one_pending
	on doc_approval_request (turn_id, claim_id) where decision is null;

create table if not exists doc_grant (
	id uuid primary key,
	owner_user_id uuid not null,
	decision text not null generated always as ('approve') stored,
	revoked_at timestamptz,
	foreign key (id, owner_user_id, decision)
		references doc_approval_request (id, owner_user_id, decision) on delete cascade
);

alter table doc_approval_request enable row level security;
alter table doc_grant enable row level security;
drop policy if exists doc_approval_owner on doc_approval_request;
drop policy if exists doc_grant_owner on doc_grant;
create policy doc_approval_owner on doc_approval_request to engine using (
	nullif(current_setting('engine.job', true), '') is null
	and owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
);
create policy doc_grant_owner on doc_grant to engine using (
	nullif(current_setting('engine.job', true), '') is null
	and owner_user_id = nullif(current_setting('engine.user_id', true), '')::uuid
);
revoke all on doc_approval_request, doc_grant from public, engine_reader;
grant select, insert on doc_approval_request to engine;
grant select on doc_grant to engine;
grant update (decision) on doc_approval_request to engine;
grant insert on doc_grant to engine;
grant update (revoked_at) on doc_grant to engine;

-- Catalog bindings generated from the installed approval tables by scripts/ontology-catalog.ts.
do $$
begin
	if exists (select from ontology_release where key = 'doc-approvals-s3') then return; end if;
	perform set_config('engine.job', 'publisher', true);
	perform set_config('engine.user_id', '', true);

	create temp table doc_approval_catalog on commit drop as
	select *, case kind
		when 'table' then 'concept'
		when 'column' then 'attribute'
		when 'foreign_key' then 'relationship'
		else 'rule'
	end as revision_kind,
	case when kind = 'table' then split_part(object, '.', 2)
		else concat_ws(':', kind, object, name) end as revision_key
	from jsonb_to_recordset($doc_approval_catalog$[
{"kind":"column","object":"next.doc_approval_request","name":"capability","binding":{"type":"text","required":true}},
{"kind":"column","object":"next.doc_approval_request","name":"claim_id","binding":{"type":"uuid","required":true}},
{"kind":"column","object":"next.doc_approval_request","name":"decision","binding":{"type":"text","required":false}},
{"kind":"column","object":"next.doc_approval_request","name":"file_binding","binding":{"type":"jsonb","required":false}},
{"kind":"column","object":"next.doc_approval_request","name":"id","binding":{"type":"uuid","required":true}},
{"kind":"column","object":"next.doc_approval_request","name":"limits","binding":{"type":"text","required":true}},
{"kind":"column","object":"next.doc_approval_request","name":"owner_user_id","binding":{"type":"uuid","required":true}},
{"kind":"column","object":"next.doc_approval_request","name":"target","binding":{"type":"text","required":true}},
{"kind":"column","object":"next.doc_approval_request","name":"turn_id","binding":{"type":"uuid","required":true}},
{"kind":"column","object":"next.doc_grant","name":"decision","binding":{"type":"text","required":true}},
{"kind":"column","object":"next.doc_grant","name":"id","binding":{"type":"uuid","required":true}},
{"kind":"column","object":"next.doc_grant","name":"owner_user_id","binding":{"type":"uuid","required":true}},
{"kind":"column","object":"next.doc_grant","name":"revoked_at","binding":{"type":"timestamp with time zone","required":false}},
{"kind":"column_privilege","object":"next.doc_approval_request","name":"decision:engine","binding":{"role":"engine","column":"decision","privileges":["UPDATE"]}},
{"kind":"column_privilege","object":"next.doc_grant","name":"revoked_at:engine","binding":{"role":"engine","column":"revoked_at","privileges":["UPDATE"]}},
{"kind":"constraint","object":"next.doc_approval_request","name":"doc_approval_request_capability_check","binding":{"type":"c","columns":["capability"],"definition":"CHECK ((capability = ANY (ARRAY['file_write'::text, 'command_execution'::text, 'external_change'::text])))"}},
{"kind":"constraint","object":"next.doc_approval_request","name":"doc_approval_request_decision_check","binding":{"type":"c","columns":["decision"],"definition":"CHECK ((decision = ANY (ARRAY['approve'::text, 'deny'::text])))"}},
{"kind":"constraint","object":"next.doc_approval_request","name":"doc_approval_request_id_owner_user_id_decision_key","binding":{"type":"u","columns":["id","owner_user_id","decision"],"definition":"UNIQUE (id, owner_user_id, decision)"}},
{"kind":"constraint","object":"next.doc_approval_request","name":"doc_approval_request_limits_check","binding":{"type":"c","columns":["limits"],"definition":"CHECK (((length(btrim(limits)) >= 1) AND (length(btrim(limits)) <= 2048)))"}},
{"kind":"constraint","object":"next.doc_approval_request","name":"doc_approval_request_pkey","binding":{"type":"p","columns":["id"],"definition":"PRIMARY KEY (id)"}},
{"kind":"constraint","object":"next.doc_approval_request","name":"doc_approval_request_target_check","binding":{"type":"c","columns":["target"],"definition":"CHECK (((length(btrim(target)) >= 1) AND (length(btrim(target)) <= 2048)))"}},
{"kind":"constraint","object":"next.doc_grant","name":"doc_grant_pkey","binding":{"type":"p","columns":["id"],"definition":"PRIMARY KEY (id)"}},
{"kind":"foreign_key","object":"next.doc_approval_request","name":"doc_approval_request_turn_id_owner_user_id_fkey","binding":{"type":"f","target":"next.doc_turn","columns":["turn_id","owner_user_id"],"minimum":1,"definition":"FOREIGN KEY (turn_id, owner_user_id) REFERENCES next.doc_turn(id, owner_user_id) ON DELETE CASCADE"}},
{"kind":"foreign_key","object":"next.doc_grant","name":"doc_grant_id_owner_user_id_decision_fkey","binding":{"type":"f","target":"next.doc_approval_request","columns":["id","owner_user_id","decision"],"minimum":1,"definition":"FOREIGN KEY (id, owner_user_id, decision) REFERENCES next.doc_approval_request(id, owner_user_id, decision) ON DELETE CASCADE"}},
{"kind":"generated","object":"next.doc_grant","name":"decision","binding":{"column":"decision","storage":"s","expression":"'approve'::text"}},
{"kind":"required","object":"next.doc_approval_request","name":"capability","binding":{"column":"capability"}},
{"kind":"required","object":"next.doc_approval_request","name":"claim_id","binding":{"column":"claim_id"}},
{"kind":"required","object":"next.doc_approval_request","name":"id","binding":{"column":"id"}},
{"kind":"required","object":"next.doc_approval_request","name":"limits","binding":{"column":"limits"}},
{"kind":"required","object":"next.doc_approval_request","name":"owner_user_id","binding":{"column":"owner_user_id"}},
{"kind":"required","object":"next.doc_approval_request","name":"target","binding":{"column":"target"}},
{"kind":"required","object":"next.doc_approval_request","name":"turn_id","binding":{"column":"turn_id"}},
{"kind":"required","object":"next.doc_grant","name":"decision","binding":{"column":"decision"}},
{"kind":"required","object":"next.doc_grant","name":"id","binding":{"column":"id"}},
{"kind":"required","object":"next.doc_grant","name":"owner_user_id","binding":{"column":"owner_user_id"}},
{"kind":"row_policy","object":"next.doc_approval_request","name":"doc_approval_owner","binding":{"roles":["engine"],"using":"((NULLIF(current_setting('engine.job'::text, true), ''::text) IS NULL) AND (owner_user_id = (NULLIF(current_setting('engine.user_id'::text, true), ''::text))::uuid))","command":"*","permissive":true}},
{"kind":"row_policy","object":"next.doc_grant","name":"doc_grant_owner","binding":{"roles":["engine"],"using":"((NULLIF(current_setting('engine.job'::text, true), ''::text) IS NULL) AND (owner_user_id = (NULLIF(current_setting('engine.user_id'::text, true), ''::text))::uuid))","command":"*","permissive":true}},
{"kind":"row_security","object":"next.doc_approval_request","name":"","binding":{"forced":false,"enabled":true}},
{"kind":"row_security","object":"next.doc_grant","name":"","binding":{"forced":false,"enabled":true}},
{"kind":"table","object":"next.doc_approval_request","name":"","binding":{"identity":["id"]}},
{"kind":"table","object":"next.doc_grant","name":"","binding":{"identity":["id"]}},
{"kind":"table_privilege","object":"next.doc_approval_request","name":"engine","binding":{"privileges":["INSERT","SELECT"]}},
{"kind":"table_privilege","object":"next.doc_grant","name":"engine","binding":{"privileges":["INSERT","SELECT"]}},
{"kind":"unique_index","object":"next.doc_approval_request","name":"doc_approval_one_pending","binding":{"definition":"CREATE UNIQUE INDEX doc_approval_one_pending ON next.doc_approval_request USING btree (turn_id, claim_id) WHERE (decision IS NULL)"}}
	]$doc_approval_catalog$) as entry(kind text, object text, name text, binding jsonb);

	insert into ontology_item (kind, key)
	select revision_kind, revision_key from doc_approval_catalog;
	insert into ontology_revision (kind, key, version, label, definition, reason, effective_on)
	select revision_kind, revision_key, 1,
		case when kind = 'table' then initcap(replace(revision_key, '_', ' '))
			else initcap(replace(kind, '_', ' ')) || ' ' || coalesce(nullif(name, ''), object) end,
		'Catalog ' || replace(kind, '_', ' ') || ' for ' || object || '.',
		'Doc approval requests and grants (S3).', date '2026-11-28'
	from doc_approval_catalog;
	insert into ontology_source (kind, key, version, source_kind, reference)
	select revision_kind, revision_key, 1, 'schema', concat_ws(':', object, kind, name)
	from doc_approval_catalog;

	insert into ontology_concept (key, version, visibility)
	select revision_key, 1, 'internal' from doc_approval_catalog where kind = 'table';
	insert into ontology_storage (key, version, storage_object, storage_kind, identity_columns)
	select revision_key, 1, object, 'table', array(select jsonb_array_elements_text(binding->'identity'))
	from doc_approval_catalog where kind = 'table';
	insert into ontology_attribute (key, version, owner_kind, owner_key, storage_object, source_field, value_type, empty_meaning)
	select revision_key, 1, 'concept', split_part(object, '.', 2), object, name, binding->>'type',
		case when (binding->>'required')::boolean then 'A value is required.' else 'No value is recorded.' end
	from doc_approval_catalog where kind = 'column';
	insert into ontology_relationship (key, version, source_key, target_key, direction,
		minimum, maximum, owning_object, enforcement_object, binding)
	select revision_key, 1, split_part(object, '.', 2), split_part(binding->>'target', '.', 2),
		'forward', (binding->>'minimum')::integer, 1, object, name, binding
	from doc_approval_catalog where kind = 'foreign_key';
	insert into ontology_rule (key, version, owning_object, enforcement_object, binding)
	select revision_key, 1, object, name, binding
	from doc_approval_catalog where kind not in ('table', 'column', 'foreign_key');

	update ontology_revision r set status = 'proposed'
	from doc_approval_catalog c where (r.kind, r.key, r.version) = (c.revision_kind, c.revision_key, 1);
	insert into ontology_release (key, effective_on) values ('doc-approvals-s3', date '2026-11-28');
end $$;

commit;
