-- Install private turn pins after add-ontology.sql (#1889).
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create table if not exists doc_ontology_revision (
	turn_id uuid not null references doc_turn on delete cascade,
	release_key text not null,
	kind text not null check (kind in ('concept', 'relationship', 'metric')),
	key text not null,
	version integer not null,
	access_binding jsonb not null check (jsonb_typeof(access_binding) = 'array'),
	primary key (turn_id, release_key, kind, key, version)
);
alter table doc_ontology_revision enable row level security;
drop policy if exists doc_ontology_owner on doc_ontology_revision;
create policy doc_ontology_owner on doc_ontology_revision to engine using (
	exists (select from doc_turn t where t.id = turn_id and t.state = 'answered')
);
grant select, insert on doc_ontology_revision to engine;

do $$
begin
	if to_regclass('next.doc_ontology_revision') is null then return; end if;
	if not exists (select from pg_constraint where conrelid = 'next.ontology_release_revision'::regclass
		and conname = 'ontology_release_revision_exact_member') then
		alter table ontology_release_revision add constraint ontology_release_revision_exact_member
			unique (release_key, kind, key, version);
	end if;
	if not exists (select from pg_constraint where conrelid = 'next.doc_ontology_revision'::regclass
		and conname = 'doc_ontology_exact_member') then
		alter table doc_ontology_revision add constraint doc_ontology_exact_member
			foreign key (release_key, kind, key, version)
			references ontology_release_revision (release_key, kind, key, version);
	end if;
end $$;

commit;
