-- Catalog bindings for add-party-county.sql from scripts/ontology-catalog.ts.
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

do $$
begin
	if exists (select from ontology_release where key = 'party-county-1') then
		return;
	end if;
	perform set_config('engine.job', 'publisher', true);
	perform set_config('engine.user_id', '', true);

	create temp table party_county_catalog on commit drop as
	select *, case kind
		when 'table' then 'concept'
		when 'column' then 'attribute'
		when 'foreign_key' then 'relationship'
		else 'rule'
	end as revision_kind,
	case when kind = 'table' then split_part(object, '.', 2)
		else concat_ws(':', kind, object, name) end as revision_key
	from jsonb_to_recordset($party_county_catalog$[
{"kind":"column","object":"next.census_county","name":"county_fips","binding":{"type":"next.county_fips","required":true}},
{"kind":"column","object":"next.census_county","name":"name","binding":{"type":"text","required":true}},
{"kind":"column","object":"next.census_county","name":"state","binding":{"type":"text","required":true}},
{"kind":"column","object":"next.party","name":"county_fips","binding":{"type":"next.county_fips","required":false}},
{"kind":"constraint","object":"next.census_county","name":"census_county_pkey","binding":{"type":"p","columns":["county_fips"],"definition":"PRIMARY KEY (county_fips)"}},
{"kind":"constraint","object":"next.census_county","name":"census_county_state_check","binding":{"type":"c","columns":["state"],"definition":"CHECK ((state ~ '^[A-Z]{2}$'::text))"}},
{"kind":"foreign_key","object":"next.party","name":"party_county_fips_fkey","binding":{"type":"f","target":"next.census_county","columns":["county_fips"],"minimum":0,"definition":"FOREIGN KEY (county_fips) REFERENCES next.census_county(county_fips)"}},
{"kind":"required","object":"next.census_county","name":"county_fips","binding":{"column":"county_fips"}},
{"kind":"required","object":"next.census_county","name":"name","binding":{"column":"name"}},
{"kind":"required","object":"next.census_county","name":"state","binding":{"column":"state"}},
{"kind":"table","object":"next.census_county","name":"","binding":{"identity":["county_fips"]}},
{"kind":"table_privilege","object":"next.census_county","name":"engine","binding":{"privileges":["SELECT"]}},
{"kind":"table_privilege","object":"next.census_county","name":"engine_reader","binding":{"privileges":["SELECT"]}},
{"kind":"trigger","object":"next.party","name":"clear_party_county_on_city_change","binding":{"enabled":"O","definition":"CREATE TRIGGER clear_party_county_on_city_change BEFORE UPDATE OF city ON next.party FOR EACH ROW EXECUTE FUNCTION next.clear_party_county_on_city_change()"}}
	]$party_county_catalog$) as entry(kind text, object text, name text, binding jsonb);

	insert into ontology_item (kind, key)
	select revision_kind, revision_key from party_county_catalog;
	insert into ontology_revision (kind, key, version, label, definition, reason, effective_on)
	select revision_kind, revision_key, 1,
		case when kind = 'table' then initcap(replace(revision_key, '_', ' '))
			else initcap(replace(kind, '_', ' ')) || ' ' || coalesce(nullif(name, ''), object) end,
		case kind
			when 'table' then 'The Census list of counties, county equivalents and their state postal abbreviations.'
			when 'foreign_key' then 'The recorded party county is verified against the Census list.'
			when 'trigger' then 'A changed city clears the old county unless the save records a different county.'
			else 'Catalog ' || replace(kind, '_', ' ') || ' for ' || object || '.'
		end,
		'Party county (#1370).', date '2026-11-29'
	from party_county_catalog;
	insert into ontology_source (kind, key, version, source_kind, reference)
	select revision_kind, revision_key, 1, 'schema', concat_ws(':', object, kind, name)
	from party_county_catalog;

	insert into ontology_concept (key, version, visibility)
	select revision_key, 1, 'internal' from party_county_catalog where kind = 'table';
	insert into ontology_storage (key, version, storage_object, storage_kind, identity_columns)
	select revision_key, 1, object, 'table', array(select jsonb_array_elements_text(binding->'identity'))
	from party_county_catalog where kind = 'table';
	insert into ontology_attribute (key, version, owner_kind, owner_key, storage_object, source_field, value_type, empty_meaning)
	select revision_key, 1, 'concept', split_part(object, '.', 2), object, name, binding->>'type',
		case when (binding->>'required')::boolean then 'A value is required.' else 'No value is recorded.' end
	from party_county_catalog where kind = 'column';
	insert into ontology_relationship (key, version, source_key, target_key, direction,
		minimum, maximum, owning_object, enforcement_object, binding)
	select revision_key, 1, split_part(object, '.', 2), split_part(binding->>'target', '.', 2),
		'forward', (binding->>'minimum')::integer, 1, object, name, binding
	from party_county_catalog where kind = 'foreign_key';
	insert into ontology_rule (key, version, owning_object, enforcement_object, binding)
	select revision_key, 1, object, name, binding
	from party_county_catalog where kind not in ('table', 'column', 'foreign_key');

	update ontology_revision r set status = 'proposed'
	from party_county_catalog c where (r.kind, r.key, r.version) = (c.revision_kind, c.revision_key, 1);
	insert into ontology_release (key, effective_on) values ('party-county-1', date '2026-11-29');
end $$;

commit;
