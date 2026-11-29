-- The Clients practice type list and the one-time cleanup of copied labels (#1561).
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

lock table client_vertical in share row exclusive mode;

create table practice_type (
	slug text primary key,
	label text not null unique check (label = regexp_replace(label, '^\s+|\s+$', '', 'g') and label ~ '\S'),
	healthcare boolean not null
);

create unique index practice_type_label_casefold on practice_type (lower(label));

insert into practice_type (slug, label, healthcare) values
	('behavioral_health', 'Behavioral health', true),
	('cardiology', 'Cardiology', true),
	('chiropractic', 'Chiropractic', true),
	('dental', 'Dental', true),
	('dermatology', 'Dermatology', true),
	('healthcare', 'Healthcare', true),
	('nephrology', 'Nephrology', true),
	('occupational_therapy', 'Occupational therapy', true),
	('optometry', 'Optometry', true),
	('oral_surgery', 'Oral surgery', true),
	('orthodontics', 'Orthodontics', true),
	('other', 'Other', false),
	('physical_therapy', 'Physical therapy', true),
	('primary_care', 'Primary care', true),
	('urgent_care', 'Urgent care', true),
	('veterinary', 'Veterinary', true),
	('wound_care', 'Wound care', true);

create function copied_practice_type(raw text) returns text
language sql stable strict
begin atomic
	with normalized as (
		select lower(regexp_replace(regexp_replace(raw, '^\s+|\s+$', '', 'g'), '\s+', ' ', 'g')) as name
	), mapped as (
		select case
			when name in ('dentistry', 'dental (subtype tbd)', 'dental — endodontics',
				'general dentist', 'general dentistry', 'pediatric dentistry') then 'dental'
			when name = 'chiro' then 'chiropractic'
			when name = 'cosmetic dermatology' then 'dermatology'
			when name in ('direct primary care (family medicine)', 'family medicine') then 'primary care'
			when name = 'interventional cardiology' then 'cardiology'
			when name = 'mental health / counseling' then 'behavioral health'
			when name = 'mobile wound care' then 'wound care'
			when name = 'ortho' then 'orthodontics'
			when name = 'phys therapy' then 'physical therapy'
			when name = 'vet' then 'veterinary'
			when name = 'medical' then 'healthcare'
			when name in ('banking', 'fitness', 'special needs daycare', 'music education',
				'industrial / wholesale distribution') then 'other'
			-- Hash the exact normalized aliases that include private notes.
			else case sha256(convert_to(name, 'UTF8'))
				when '\x31337aefaf84c276aff0621de72174afa31ffa89493f3d5a85d9b2697af36b2f'::bytea then 'dental'
				when '\x5ecc7438d0768f31094f2167cf386929fb59b5fc7ca871434c606e1083f516f6'::bytea then 'healthcare'
				else nullif(name, 'other')
			end
		end as name
		from normalized
	)
	select p.label from mapped join practice_type p on lower(p.label) = mapped.name;
end;

revoke execute on function copied_practice_type(text) from public;

grant select on practice_type to engine, engine_reader;

insert into job (slug, label) values ('client_practice_type_cleanup', 'Client practice type cleanup');
set local engine.job = 'client_practice_type_cleanup';
set local engine.user_id = '';

delete from client_vertical where copied_practice_type(vertical) is null;

with mapped as materialized (
	select party_id, copied_practice_type(vertical) as label from client_vertical
)
update client_vertical v set vertical = mapped.label
from mapped
where v.party_id = mapped.party_id and mapped.label is not null and v.vertical <> mapped.label;

alter table client_vertical add constraint client_vertical_listed_type
	foreign key (vertical) references practice_type (label);

-- Catalog bindings generated from the installed practice type schema by scripts/ontology-catalog.ts.
do $$
begin
	perform set_config('engine.job', 'publisher', true);
	perform set_config('engine.user_id', '', true);

	create temp table client_practice_type_catalog on commit drop as
	select *, case kind
		when 'table' then 'concept'
		when 'column' then 'attribute'
		when 'foreign_key' then 'relationship'
		else 'rule'
	end as revision_kind,
	case when kind = 'table' then split_part(object, '.', 2)
		else concat_ws(':', kind, object, name) end as revision_key
	from jsonb_to_recordset($client_practice_type_catalog$[
{"kind":"column","object":"next.practice_type","name":"healthcare","binding":{"type":"boolean","required":true}},
{"kind":"column","object":"next.practice_type","name":"label","binding":{"type":"text","required":true}},
{"kind":"column","object":"next.practice_type","name":"slug","binding":{"type":"text","required":true}},
{"kind":"constraint","object":"next.practice_type","name":"practice_type_label_check","binding":{"type":"c","columns":["label"],"definition":"CHECK (((label = regexp_replace(label, '^\\s+|\\s+$'::text, ''::text, 'g'::text)) AND (label ~ '\\S'::text)))"}},
{"kind":"constraint","object":"next.practice_type","name":"practice_type_label_key","binding":{"type":"u","columns":["label"],"definition":"UNIQUE (label)"}},
{"kind":"constraint","object":"next.practice_type","name":"practice_type_pkey","binding":{"type":"p","columns":["slug"],"definition":"PRIMARY KEY (slug)"}},
{"kind":"foreign_key","object":"next.client_vertical","name":"client_vertical_listed_type","binding":{"type":"f","target":"next.practice_type","columns":["vertical"],"minimum":1,"definition":"FOREIGN KEY (vertical) REFERENCES next.practice_type(label)"}},
{"kind":"required","object":"next.practice_type","name":"healthcare","binding":{"column":"healthcare"}},
{"kind":"required","object":"next.practice_type","name":"label","binding":{"column":"label"}},
{"kind":"required","object":"next.practice_type","name":"slug","binding":{"column":"slug"}},
{"kind":"table","object":"next.practice_type","name":"","binding":{"identity":["slug"]}},
{"kind":"table_privilege","object":"next.practice_type","name":"engine","binding":{"privileges":["SELECT"]}},
{"kind":"table_privilege","object":"next.practice_type","name":"engine_reader","binding":{"privileges":["SELECT"]}},
{"kind":"unique_index","object":"next.practice_type","name":"practice_type_label_casefold","binding":{"definition":"CREATE UNIQUE INDEX practice_type_label_casefold ON next.practice_type USING btree (lower(label))"}}
	]$client_practice_type_catalog$) as entry(kind text, object text, name text, binding jsonb);

	insert into ontology_item (kind, key)
	select revision_kind, revision_key from client_practice_type_catalog;
	insert into ontology_revision (kind, key, version, label, definition, reason, effective_on)
	select revision_kind, revision_key, 1,
		case when kind = 'table' then initcap(replace(revision_key, '_', ' '))
			else initcap(replace(kind, '_', ' ')) || ' ' || coalesce(nullif(name, ''), object) end,
		case kind
			when 'table' then 'The list of client practice types and whether each is healthcare.'
			when 'foreign_key' then 'Every recorded client practice type uses a listed label.'
			else 'Catalog ' || replace(kind, '_', ' ') || ' for ' || object || '.'
		end,
		'Client practice types (#1561).', date '2026-11-28'
	from client_practice_type_catalog;
	insert into ontology_source (kind, key, version, source_kind, reference)
	select revision_kind, revision_key, 1, 'schema', concat_ws(':', object, kind, name)
	from client_practice_type_catalog;

	insert into ontology_concept (key, version, visibility)
	select revision_key, 1, 'internal' from client_practice_type_catalog where kind = 'table';
	insert into ontology_storage (key, version, storage_object, storage_kind, identity_columns)
	select revision_key, 1, object, 'table', array(select jsonb_array_elements_text(binding->'identity'))
	from client_practice_type_catalog where kind = 'table';
	insert into ontology_attribute (key, version, owner_kind, owner_key, storage_object, source_field, value_type, empty_meaning)
	select revision_key, 1, 'concept', split_part(object, '.', 2), object, name, binding->>'type',
		case when (binding->>'required')::boolean then 'A value is required.' else 'No value is recorded.' end
	from client_practice_type_catalog where kind = 'column';
	insert into ontology_relationship (key, version, source_key, target_key, direction,
		minimum, maximum, owning_object, enforcement_object, binding)
	select revision_key, 1, split_part(object, '.', 2), split_part(binding->>'target', '.', 2),
		'forward', (binding->>'minimum')::integer, 1, object, name, binding
	from client_practice_type_catalog where kind = 'foreign_key';
	insert into ontology_rule (key, version, owning_object, enforcement_object, binding)
	select revision_key, 1, object, name, binding
	from client_practice_type_catalog where kind not in ('table', 'column', 'foreign_key');

	update ontology_revision r set status = 'proposed'
	from client_practice_type_catalog c where (r.kind, r.key, r.version) = (c.revision_kind, c.revision_key, 1);
	insert into ontology_release (key, effective_on) values ('client-practice-types-1', date '2026-11-28');
end $$;

commit;
