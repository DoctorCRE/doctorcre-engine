-- Install the published inventory reader; leave its privilege definition proposed (#1547).
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create or replace view next_partner.ontology_connections with (security_barrier = true) as
	select publication.key as release,
		publication.active and not exists (select from ontology_retired_member dead
			join ontology_release_revision m on m.release_key = dead.release_key
			join ontology_relationship r on (r.kind, r.key, r.version) = (m.kind, m.key, m.version)
			where dead.release_key = publication.key and (
				dead.kind = 'relationship' and dead.key = r.key or
				dead.kind = 'rule' and dead.key = r.rule_key or
				dead.kind = 'concept' and dead.key in (r.source_key, r.target_key)
			)) as active,
		coalesce((
			select jsonb_agg(to_jsonb(connection) order by connection.key collate "C", connection.revision)
			from (
				select r.key, r.version as revision, v.label, v.definition, v.status,
					r.source_key, r.target_key, r.direction, r.minimum, r.maximum, r.selector,
					r.rule_key, r.owning_object, r.enforcement_object, r.binding, r.read_key,
					(select jsonb_agg(jsonb_build_object('kind', s.source_kind, 'reference', s.reference)
						order by s.source_kind collate "C", s.reference collate "C")
						from ontology_source s
						where (s.kind, s.key, s.version) = (r.kind, r.key, r.version)) as sources,
					(select jsonb_build_object('key', rule.key, 'revision', rule.version,
						'definition', rv.definition, 'owning_object', rule.owning_object,
						'enforcement_object', rule.enforcement_object, 'binding', rule.binding)
						from ontology_release_revision rm
						join ontology_rule rule using (kind, key, version)
						join ontology_revision rv using (kind, key, version)
						where rm.release_key = publication.key and rule.key = r.rule_key) as required_condition
				from ontology_release_revision member
				join ontology_relationship r using (kind, key, version)
				join ontology_revision v using (kind, key, version)
				where member.release_key = publication.key
			) connection
		), '[]'::jsonb) as relationships
	from ontology_release publication
	where publication.published_at is not null;
grant select on next_partner.ontology_connections to engine_reader;

set local engine.job = 'publisher';
set local engine.user_id = '';
set local engine.for_user_id = '';
do $$
declare
	privilege_key constant text := 'table_privilege:next_partner.ontology_connections:engine_reader';
begin
	if not exists (select from ontology_item where kind = 'rule' and key = privilege_key) then
		insert into ontology_item (kind, key) values ('rule', privilege_key);
		insert into ontology_revision (kind, key, version, label, definition, effective_on)
		values ('rule', privilege_key, 1, 'Read published connections',
			'The partner reader can select connection definitions from published ontology releases.', '2026-11-28');
		insert into ontology_rule (key, version, owning_object, enforcement_object, binding)
		values (privilege_key, 1, 'next_partner.ontology_connections', 'engine_reader', '{"privileges":["SELECT"]}');
		insert into ontology_source (kind, key, version, source_kind, reference)
		values ('rule', privilege_key, 1, 'schema', 'next_partner.ontology_connections');
		update ontology_revision set status = 'proposed' where kind = 'rule' and key = privilege_key and version = 1;
	end if;
end $$;
commit;
