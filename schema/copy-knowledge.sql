-- Load the approved offline inventory into pg_temp.knowledge_inventory_input before running this owner copy.
begin;
set local search_path = next, pg_temp;
set local engine.job = 'old_system';
set local engine.user_id = '';

create temporary table knowledge_inventory (
	source_key text primary key check (source_key ~ '\S'),
	source_locator text not null check (source_locator ~ '\S'),
	source_record jsonb not null,
	disposition text not null check (disposition in ('copied', 'represented', 'archived', 'unresolved')),
	destinations jsonb check (jsonb_typeof(destinations) = 'array'),
	represented_item_id uuid,
	represented_version integer,
	reason text check (reason ~ '\S'),
	check ((disposition = 'copied') = (destinations is not null)
		and num_nonnulls(represented_item_id, represented_version) = case when disposition = 'represented' then 2 else 0 end
		and (disposition not in ('archived', 'unresolved') or reason is not null))
) on commit drop;

insert into pg_temp.knowledge_inventory
select entry.* from pg_temp.knowledge_inventory_input input
cross join lateral jsonb_to_recordset(input.document) as entry(
	source_key text, source_locator text, source_record jsonb, disposition text, destinations jsonb,
	represented_item_id uuid, represented_version integer, reason text
);

create temporary table knowledge_copy_report on commit drop as
select i.*, 'knowledge:' || to_jsonb(source_key)::text || ':' as key_prefix,
	encode(sha256(convert_to(jsonb_build_array(source_locator, source_record)::text, 'UTF8')), 'hex')
		as source_fingerprint,
	encode(sha256(convert_to(jsonb_build_array(source_locator, source_record, destinations)::text, 'UTF8')), 'hex')
		as copy_fingerprint
from pg_temp.knowledge_inventory i;

create temporary table knowledge_copy_target (
	source_key text not null,
	child_key text not null check (child_key ~ '\S'),
	item_id uuid not null,
	version integer not null,
	copied boolean not null,
	historical boolean not null,
	primary key (source_key, child_key)
) on commit drop;

lock table knowledge_revision in share row exclusive mode;
set constraints knowledge_scope_client_party_id_client_role_fkey immediate;

do $$ begin
	if not exists (select from pg_temp.knowledge_copy_report) then
		raise exception 'Load the approved knowledge inventory first';
	end if;
	if exists (
		select from pg_temp.knowledge_copy_report i join knowledge_revision r
			on starts_with(r.import_key, i.key_prefix)
		where i.disposition <> 'copied'
			or not starts_with(r.import_key, i.key_prefix || i.copy_fingerprint || ':')
	) then
		raise exception 'Source content changed under a copied knowledge key' using errcode = 'check_violation';
	end if;
	if exists (
		select from pg_temp.knowledge_copy_report i join knowledge_import_reconciliation r using (source_key)
		where r.source_fingerprint <> i.source_fingerprint
	) then
		raise exception 'Source content changed under a reconciled knowledge key' using errcode = 'check_violation';
	end if;
end $$;

alter table knowledge_item disable trigger stamp_change;
alter table knowledge_revision disable trigger stamp_change;
alter table knowledge_source disable trigger stamp_change;
alter table knowledge_scope disable trigger stamp_change;
alter table knowledge_revision_topic disable trigger stamp_change;
alter table knowledge_concept disable trigger stamp_change;
alter table knowledge_concept_synonym disable trigger stamp_change;
alter table knowledge_concept_link disable trigger stamp_change;
alter table knowledge_supersession disable trigger stamp_change;

do $$ begin
	if to_regclass('pg_temp.knowledge_ontology_input') is null then
		return;
	end if;
	insert into knowledge_concept as saved (slug, label, definition, kind, changed_at, changed_by_job)
	select concept.*, transaction_timestamp(), 'old_system'
	from pg_temp.knowledge_ontology_input input
	cross join lateral jsonb_to_recordset(input.document -> 'concepts') as concept(
		slug text, label text, definition text, kind text
	)
	on conflict (slug) do update set label = excluded.label, definition = excluded.definition, kind = excluded.kind,
		changed_at = excluded.changed_at, changed_by_user_id = null, changed_by_job = excluded.changed_by_job, changed_for_user_id = null
	where (saved.label, saved.definition, saved.kind) is distinct from (excluded.label, excluded.definition, excluded.kind);

	insert into knowledge_concept_synonym as saved (alias, concept, changed_at, changed_by_job)
	select synonym.*, transaction_timestamp(), 'old_system'
	from pg_temp.knowledge_ontology_input input
	cross join lateral jsonb_to_recordset(input.document -> 'synonyms') as synonym(alias text, concept text)
	on conflict (alias) do update set concept = excluded.concept,
		changed_at = excluded.changed_at, changed_by_user_id = null, changed_by_job = excluded.changed_by_job, changed_for_user_id = null
	where saved.concept is distinct from excluded.concept;

	insert into knowledge_concept_link as saved (concept, email_template_key, document_template_key, enforcement,
		changed_at, changed_by_job)
	select link.*, transaction_timestamp(), 'old_system'
	from pg_temp.knowledge_ontology_input input
	cross join lateral jsonb_to_recordset(input.document -> 'template_links') as link(
		concept text, email_template_key text, document_template_key text, enforcement text
	)
	on conflict on constraint knowledge_concept_link_unique do update set enforcement = excluded.enforcement,
		changed_at = excluded.changed_at, changed_by_user_id = null, changed_by_job = excluded.changed_by_job, changed_for_user_id = null
	where saved.enforcement is distinct from excluded.enforcement;
end $$;

do $$
declare
	i record;
	d record;
	saved_item uuid;
	saved_version integer;
	destination_key text;
	first_copy boolean;
	historical boolean;
	who uuid;
	acting_job text;
	sponsor uuid;
	saved_at timestamptz;
	refusal text;
begin
	update pg_temp.knowledge_copy_report report set disposition = 'unresolved', reason = 'Represented revision is unavailable'
	where report.disposition = 'represented' and not exists (
		select from knowledge_revision r where (r.item_id, r.version) = (report.represented_item_id, report.represented_version)
	);
	for i in select * from pg_temp.knowledge_copy_report where disposition = 'copied' order by source_key loop
		begin
			if jsonb_array_length(i.destinations) = 0 then
				raise exception 'Copied inventory entry needs a destination' using errcode = 'check_violation';
			end if;
			for d in
				select * from jsonb_to_recordset(i.destinations) as destination(
					child_key text, kind text, visibility text, private_to_user_id uuid, title text, notes text,
					historical boolean, observed_on date, effective_on date, last_checked_on date,
					author_id uuid, event_id uuid, changed_at timestamptz, topics text[], scopes jsonb, sources jsonb,
					measure text, unit text, amount numeric, upper_amount numeric, denominator numeric,
					denominator_unit text, age_band text, vendor_party_id uuid, loan_program text, expires_on date,
					gate_on text[], concept_links jsonb
				)
			loop
				destination_key := i.key_prefix || i.copy_fingerprint || ':' || to_jsonb(d.child_key)::text;
				historical := coalesce(d.historical, false) or d.kind = 'lesson';
				select item_id, version into saved_item, saved_version
				from knowledge_revision where import_key = destination_key;
				first_copy := not found;
				if first_copy then
					if d.visibility is null or d.visibility not in ('private', 'shared')
						or (d.visibility = 'private') <> (d.private_to_user_id is not null)
						or d.kind = 'workflow'
						or (d.kind in ('company_rule', 'procedure', 'rubric', 'doctrine', 'playbook', 'lesson') and d.notes is null)
						or d.changed_at is not null and not isfinite(d.changed_at)
					then
						raise exception 'Resolve ownership, kind, notes and dates before copying' using errcode = 'check_violation';
					end if;
					select author.id, coalesce(a.changed_by_job, case when author.id is null then 'old_system' end), sponsor_user.id
					into who, acting_job, sponsor
					from copy_event_attribution(d.author_id, d.event_id) a
					left join app_user author on author.id = a.changed_by_user_id
					left join app_user sponsor_user on sponsor_user.id = a.changed_for_user_id;
					saved_at := coalesce(d.changed_at, transaction_timestamp());

					insert into knowledge_item (kind, private_to_user_id, changed_at, changed_by_user_id, changed_by_job, changed_for_user_id)
					values (d.kind, d.private_to_user_id, saved_at, who, acting_job, sponsor) returning id into saved_item;
					insert into knowledge_revision (item_id, title, notes, effective_on, last_checked_on, import_key,
						measure, unit, amount, upper_amount, denominator, denominator_unit, age_band, vendor_party_id,
						loan_program, expires_on, gate_on, changed_at, changed_by_user_id, changed_by_job, changed_for_user_id)
					values (saved_item, d.title, d.notes, d.effective_on, d.last_checked_on, destination_key,
						d.measure, d.unit, d.amount, d.upper_amount, d.denominator, d.denominator_unit, d.age_band,
						d.vendor_party_id, d.loan_program, d.expires_on, coalesce(d.gate_on, '{}'), saved_at, who, acting_job, sponsor)
					returning version into saved_version;
					-- A locator would let shared chat cite a source the recipient cannot read.
					insert into knowledge_source (item_id, version, locator, observed_on,
						changed_at, changed_by_user_id, changed_by_job, changed_for_user_id)
					select saved_item, saved_version, i.source_locator, d.observed_on, saved_at, who, acting_job, sponsor
					where not exists (
						select from jsonb_to_recordset(d.sources) as s(document_id uuid, activity_id uuid, deal_id uuid)
						where num_nonnulls(s.document_id, s.activity_id, s.deal_id) > 0
					);
					insert into knowledge_source (item_id, version, locator, observed_on, document_id, activity_id, deal_id,
						changed_at, changed_by_user_id, changed_by_job, changed_for_user_id)
					select saved_item, saved_version, s.locator,
						coalesce(s.observed_on, case when s.locator is null then d.observed_on end),
						s.document_id, s.activity_id, s.deal_id,
						saved_at, who, acting_job, sponsor
					from jsonb_to_recordset(d.sources) as s(locator text, observed_on date, document_id uuid, activity_id uuid, deal_id uuid);
					insert into knowledge_scope (item_id, version, deal_kind, practice_type, practice_stage, market_id,
						market_city, client_party_id, deal_id, workflow_id, todo_key, phase, concept,
						changed_at, changed_by_user_id, changed_by_job, changed_for_user_id)
					select saved_item, saved_version, s.deal_kind, s.practice_type, s.practice_stage, s.market_id,
						s.market_city, s.client_party_id, s.deal_id, s.workflow_id, s.todo_key, s.phase, s.concept,
						saved_at, who, acting_job, sponsor
					from jsonb_to_recordset(d.scopes) as s(deal_kind text, practice_type text, practice_stage text,
						market_id uuid, market_city text, client_party_id uuid, deal_id uuid, workflow_id uuid, todo_key text,
						phase text, concept text);
					if d.kind = 'company_rule' and not found then
						raise exception 'A copied company rule needs a reviewed scope' using errcode = 'check_violation';
					end if;
					insert into knowledge_revision_topic (item_id, version, topic,
						changed_at, changed_by_user_id, changed_by_job, changed_for_user_id)
					select saved_item, saved_version, topic, saved_at, who, acting_job, sponsor from unnest(d.topics) topic;
					insert into knowledge_concept_link (concept, knowledge_item_id, enforcement,
						changed_at, changed_by_user_id, changed_by_job, changed_for_user_id)
					select link.concept, saved_item, link.enforcement, saved_at, who, acting_job, sponsor
					from jsonb_to_recordset(d.concept_links) as link(concept text, enforcement text)
					on conflict on constraint knowledge_concept_link_unique do nothing;
					if not historical then
						perform check_knowledge_scope_approval(saved_item, saved_version, d.measure, d.kind);
					end if;
				end if;
				insert into pg_temp.knowledge_copy_target
				values (i.source_key, d.child_key, saved_item, saved_version, first_copy, historical);
			end loop;
		exception when integrity_constraint_violation or data_exception then
			get stacked diagnostics refusal = message_text;
			update pg_temp.knowledge_copy_report set disposition = 'unresolved', reason = refusal
			where source_key = i.source_key;
		end;
	end loop;
end $$;

create temporary table knowledge_copy_edge on commit drop as
select t.item_id, t.version,
	case when jsonb_typeof(ref.target) = 'string' then (ref.target #>> '{}')::uuid
		else coalesce(copied.item_id, existing.item_id) end as supersedes_item_id
from pg_temp.knowledge_copy_target t
join pg_temp.knowledge_copy_report i using (source_key)
cross join lateral jsonb_to_recordset(i.destinations) as d(child_key text, supersedes jsonb)
cross join lateral jsonb_array_elements(d.supersedes) as ref(target)
left join pg_temp.knowledge_copy_target copied
	on (copied.source_key, copied.child_key) = (ref.target ->> 'source_key', ref.target ->> 'child_key')
left join knowledge_revision existing on copied.item_id is null
	and starts_with(existing.import_key, 'knowledge:' || to_jsonb(ref.target ->> 'source_key')::text || ':')
	and right(existing.import_key, length(to_jsonb(ref.target ->> 'child_key')::text) + 1)
		= ':' || to_jsonb(ref.target ->> 'child_key')::text
where t.copied and d.child_key = t.child_key;

create index on pg_temp.knowledge_copy_edge (item_id);

do $$ begin
	if exists (select from pg_temp.knowledge_copy_edge where supersedes_item_id is null) then
		raise exception 'A superseded knowledge destination is unavailable' using errcode = 'foreign_key_violation';
	end if;
	while exists (select from pg_temp.knowledge_copy_edge) loop
		with ready as (
			delete from pg_temp.knowledge_copy_edge e
			where not exists (select from pg_temp.knowledge_copy_edge pending where pending.item_id = e.supersedes_item_id)
			returning item_id, version, supersedes_item_id
		)
		insert into knowledge_supersession (item_id, version, supersedes_item_id,
			changed_at, changed_by_user_id, changed_by_job, changed_for_user_id)
		select e.item_id, e.version, e.supersedes_item_id,
			r.changed_at, r.changed_by_user_id, r.changed_by_job, r.changed_for_user_id
		from ready e join knowledge_revision r using (item_id, version)
		on conflict do nothing;
		if not found then
			raise exception 'Knowledge supersession cannot form a cycle'
				using errcode = 'check_violation', constraint = 'knowledge_supersession_acyclic';
		end if;
	end loop;
end $$;

insert into knowledge_import_reconciliation as saved (source_key, source_fingerprint, disposition)
select source_key, source_fingerprint, disposition from pg_temp.knowledge_copy_report
where disposition <> 'copied'
on conflict (source_key) do update set disposition = excluded.disposition
where saved.disposition <> excluded.disposition;

delete from knowledge_import_reconciliation saved using pg_temp.knowledge_copy_report report
where saved.source_key = report.source_key and report.disposition = 'copied';

update knowledge_revision r set status = 'reference'
from pg_temp.knowledge_copy_target t where (r.item_id, r.version) = (t.item_id, t.version)
	and t.copied and t.historical;
set constraints all immediate;
alter table knowledge_item enable trigger stamp_change;
alter table knowledge_revision enable trigger stamp_change;
alter table knowledge_source enable trigger stamp_change;
alter table knowledge_scope enable trigger stamp_change;
alter table knowledge_revision_topic enable trigger stamp_change;
alter table knowledge_concept enable trigger stamp_change;
alter table knowledge_concept_synonym enable trigger stamp_change;
alter table knowledge_concept_link enable trigger stamp_change;
alter table knowledge_supersession enable trigger stamp_change;

select disposition, count(*)::integer as source_count
from pg_temp.knowledge_copy_report group by disposition order by disposition;

select i.source_key, i.source_locator,
	case when i.disposition = 'copied' then i.copy_fingerprint else i.source_fingerprint end as source_fingerprint,
	i.disposition, i.reason,
	t.child_key, coalesce(t.item_id, i.represented_item_id) as item_id,
	coalesce(t.version, i.represented_version) as version, coalesce(t.copied, false) as copied
from pg_temp.knowledge_copy_report i left join pg_temp.knowledge_copy_target t using (source_key)
order by i.source_key, t.child_key;

commit;
