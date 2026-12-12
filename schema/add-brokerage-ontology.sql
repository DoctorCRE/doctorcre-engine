-- Install the brokerage ontology, derived deal postures, supersession, lesson citation RLS,
-- shared-chat knowledge visibility, and company document templates (#1818). Safe to rerun.
begin;
set local lock_timeout = '1s';
set local search_path = next, pg_temp;

create extension if not exists pg_trgm with schema public;

create table if not exists knowledge_concept (
	slug text primary key check (slug ~ '^[a-z][a-z0-9_]*$'),
	label text not null unique check (btrim(label) = label and label <> '' and label ~ '\S'),
	definition text not null check (definition ~ '\S'),
	kind text not null check (kind in ('term', 'posture', 'clause', 'calculation', 'document_type'))
);

create table if not exists knowledge_concept_synonym (
	alias text primary key check (alias = lower(btrim(alias)) and alias <> '' and alias ~ '\S'),
	concept text not null references knowledge_concept (slug)
);
create index if not exists knowledge_concept_synonym_concept on knowledge_concept_synonym (concept);
create index if not exists knowledge_concept_synonym_trgm
	on knowledge_concept_synonym using gin (alias public.gin_trgm_ops);

create table if not exists company_document_template (
	key text primary key check (key ~ '^[a-z][a-z0-9_]*$'),
	name text not null check (btrim(name) = name and name <> '' and name ~ '\S'),
	file_name text not null check (file_name ~ '^[^/\\]+\.(docx|xlsx)$'),
	format text not null check (format in ('docx', 'xlsx')),
	role text not null check (role in (
		'loi', 'rfp', 'comparison_grid', 'financial_model', 'checklist',
		'clause_library', 'letter', 'agreement', 'intake', 'other'
	)),
	r2_key text not null,
	sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
	bytes integer not null check (bytes > 0),
	phase text references phase (slug)
		constraint company_document_template_phase_check check (phase in (
			'pending', 'research', 'site_selection', 'negotiation', 'legal', 'due_diligence', 'closing', 'closed'
		)),
	deal_kind text references deal_kind (slug),
	todo_key text references todo (key),
	schema_spec jsonb not null default '{}'::jsonb check (jsonb_typeof(schema_spec) = 'object'),
	retired_on date check (isfinite(retired_on)),
	constraint company_document_template_format_extension
		check (right(file_name, length(format) + 1) = '.' || format),
	constraint company_document_template_r2_key
		check (r2_key = 'company-templates/' || sha256)
);
create index if not exists company_document_template_phase_kind
	on company_document_template (phase, deal_kind) where retired_on is null;
create index if not exists company_document_template_todo
	on company_document_template (todo_key) where todo_key is not null;

create table if not exists knowledge_concept_link (
	id uuid primary key default gen_random_uuid(),
	concept text not null references knowledge_concept (slug),
	knowledge_item_id uuid references knowledge_item (id),
	email_template_key text references email_template (key),
	document_template_key text references company_document_template (key),
	enforcement text not null check (enforcement in ('advisory', 'mandatory_read', 'mandatory_template')),
	constraint knowledge_concept_link_one_target
		check (num_nonnulls(knowledge_item_id, email_template_key, document_template_key) = 1),
	constraint knowledge_concept_link_enforcement_target
		check (
			(enforcement <> 'mandatory_read' or knowledge_item_id is not null)
			and (enforcement <> 'mandatory_template' or knowledge_item_id is null)
		),
	constraint knowledge_concept_link_unique
		unique nulls not distinct (concept, knowledge_item_id, email_template_key, document_template_key)
);
create index if not exists knowledge_concept_link_concept on knowledge_concept_link (concept);
create index if not exists knowledge_concept_link_knowledge_item
	on knowledge_concept_link (knowledge_item_id) where knowledge_item_id is not null;
create index if not exists knowledge_concept_link_email_template
	on knowledge_concept_link (email_template_key) where email_template_key is not null;
create index if not exists knowledge_concept_link_document_template
	on knowledge_concept_link (document_template_key) where document_template_key is not null;

create table if not exists knowledge_supersession (
	item_id uuid not null,
	version integer not null,
	supersedes_item_id uuid not null references knowledge_item (id),
	primary key (item_id, version, supersedes_item_id),
	foreign key (item_id, version) references knowledge_revision (item_id, version),
	constraint knowledge_supersession_not_self check (item_id <> supersedes_item_id)
);
create index if not exists knowledge_supersession_superseded on knowledge_supersession (supersedes_item_id);

alter table knowledge_revision
	add column if not exists gate_on text[] not null default '{}'::text[];
alter table knowledge_revision
	add column if not exists search_vector tsvector generated always as (
		setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
		setweight(to_tsvector('english', coalesce(notes, '')), 'B')
	) stored;

do $$
begin
	if not exists (
		select from pg_constraint
		where conrelid = 'knowledge_revision'::regclass and conname = 'knowledge_revision_gate_on_check'
	) then
		alter table knowledge_revision add constraint knowledge_revision_gate_on_check check (
			coalesce(array_ndims(gate_on), 0) <= 1
			and array_position(gate_on, null) is null
			and gate_on <@ array['advisory', 'email_draft', 'save_plan', 'deal_save', 'document_draft']::text[]
		);
	end if;
end $$;

create index if not exists knowledge_revision_search_idx on knowledge_revision using gin (search_vector);
create index if not exists knowledge_revision_title_trgm_idx
	on knowledge_revision using gin (title public.gin_trgm_ops);
create index if not exists knowledge_revision_gate_on_idx
	on knowledge_revision using gin (gate_on) where cardinality(gate_on) > 0;

alter table knowledge_scope
	add column if not exists phase text references phase (slug),
	add column if not exists concept text references knowledge_concept (slug);

do $$
declare
	existing_name text;
begin
	if not exists (
		select from pg_constraint
		where conrelid = 'knowledge_scope'::regclass and conname = 'knowledge_scope_phase_check'
	) then
		alter table knowledge_scope add constraint knowledge_scope_phase_check check (phase in (
			'pending', 'research', 'site_selection', 'negotiation', 'legal', 'due_diligence', 'closing', 'closed'
		));
	end if;

	-- The original selector constraints were unnamed.
	for existing_name in
		select conname from pg_constraint
		where conrelid = 'knowledge_scope'::regclass
			and contype = 'c'
			and pg_get_constraintdef(oid) = 'CHECK ((num_nonnulls(deal_kind, practice_type, practice_stage, '
				|| 'market_id, client_party_id, deal_id, workflow_id, todo_key) > 0))'
	loop
		execute format('alter table knowledge_scope drop constraint %I', existing_name);
	end loop;
	if not exists (
		select from pg_constraint
		where conrelid = 'knowledge_scope'::regclass and conname = 'knowledge_scope_has_selector'
	) then
		alter table knowledge_scope add constraint knowledge_scope_has_selector check (
			num_nonnulls(deal_kind, practice_type, practice_stage, market_id, client_party_id,
				deal_id, workflow_id, todo_key, phase, concept) > 0
		);
	end if;

	for existing_name in
		select conname from pg_constraint
		where conrelid = 'knowledge_scope'::regclass
			and contype = 'u'
			and pg_get_constraintdef(oid) = 'UNIQUE NULLS NOT DISTINCT (item_id, version, deal_kind, '
				|| 'practice_type, practice_stage, market_id, market_city, client_party_id, deal_id, workflow_id, todo_key)'
	loop
		execute format('alter table knowledge_scope drop constraint %I', existing_name);
	end loop;
	if not exists (
		select from pg_constraint
		where conrelid = 'knowledge_scope'::regclass and conname = 'knowledge_scope_unique_selectors'
	) then
		alter table knowledge_scope add constraint knowledge_scope_unique_selectors
			unique nulls not distinct (item_id, version, deal_kind, practice_type, practice_stage,
				market_id, market_city, client_party_id, deal_id, workflow_id, todo_key, phase, concept);
	end if;
end $$;

create index if not exists knowledge_scope_phase on knowledge_scope (phase) where phase is not null;
create index if not exists knowledge_scope_concept on knowledge_scope (concept) where concept is not null;

do $$
declare
	tbl regclass;
	tbl_name text;
	keys text;
begin
	foreach tbl in array array[
		'knowledge_concept'::regclass,
		'knowledge_concept_synonym'::regclass,
		'company_document_template'::regclass,
		'knowledge_concept_link'::regclass,
		'knowledge_supersession'::regclass
	] loop
		select relname into tbl_name from pg_class where oid = tbl;
		execute format('alter table %1$s
			add column if not exists changed_by_user_id uuid references app_user,
			add column if not exists changed_by_job text references job,
			add column if not exists changed_for_user_id uuid references app_user,
			add column if not exists changed_at timestamptz not null', tbl);
		if not exists (
			select from pg_constraint
			where conrelid = tbl and conname = tbl_name || '_changed_by_a_user_or_a_job'
		) then
			execute format('alter table %1$s add constraint %2$I check (
				num_nonnulls(changed_by_user_id, changed_by_job) = 1
				and (changed_by_job is not null or changed_for_user_id is null)
			)', tbl, tbl_name || '_changed_by_a_user_or_a_job');
		end if;
		execute format('create or replace trigger stamp_change before insert or update on %s
			for each row execute function stamp_change()', tbl);
		select string_agg(quote_literal(a.attname), ', ' order by k.pos) into keys
		from pg_index i cross join lateral unnest(i.indkey) with ordinality k(attnum, pos)
		join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
		where i.indrelid = tbl and i.indisprimary;
		execute format('create or replace trigger record_change after insert or update or delete on %s
			for each row execute function record_change(%s)', tbl, keys);
		execute format('alter table %1$s enable row level security;
			alter table %1$s force row level security;
			drop policy if exists knowledge_owner on %1$s;
			create policy knowledge_owner on %1$s to %2$I using (true)', tbl, current_user);
	end loop;
end $$;

create or replace function guard_knowledge_revision() returns trigger
language plpgsql security definer as $$
declare
	partner uuid := knowledge_partner();
	copying boolean := new.import_key is not null and knowledge_owner_copy();
	item knowledge_item;
	latest integer;
begin
	select * into item from knowledge_item where id = new.item_id for update;
	if tg_op = 'UPDATE' and new.vendor_party_id is distinct from old.vendor_party_id
		and new.vendor_party_id = merge_survivor(old.vendor_party_id)
		and (to_jsonb(new) - array['vendor_party_id', 'approver_is_partner', 'search_vector']) =
			(to_jsonb(old) - array['vendor_party_id', 'approver_is_partner', 'search_vector']) then
		return new;
	end if;
	if not found or (item.private_to_user_id is not null and item.private_to_user_id is distinct from partner
		and not copying) then
		raise exception 'Knowledge item unavailable' using errcode = 'no_data_found';
	end if;
	if cardinality(new.gate_on) > 0 and item.kind <> 'company_rule' then
		raise exception 'Only company rules may set gate_on' using errcode = 'check_violation';
	end if;
	perform check_knowledge_measure(item.kind, new);
	if tg_op = 'UPDATE' and new.status in ('approved', 'retired') then
		perform lock_knowledge_scope_markets(new.item_id);
	end if;
	select version into latest from knowledge_revision where item_id = new.item_id order by version desc limit 1;
	if tg_op = 'INSERT' then
		if new.status <> 'draft' or (new.version is not null and new.version <> coalesce(latest, 0) + 1) then
			raise exception 'Knowledge revisions start as the next draft' using errcode = 'check_violation';
		end if;
		if exists (
			select from knowledge_revision where (item_id, version) = (new.item_id, latest)
				and (status = 'proposed' or status = 'draft' and partner is null)
		) then
			raise exception 'Knowledge item already has a pending revision' using errcode = 'unique_violation';
		end if;
		new.version := coalesce(latest, 0) + 1;
		new.approved_by_user_id := null;
		new.approved_at := null;
		return new;
	end if;

	if old.version <> latest then
		raise exception 'Knowledge revision is stale' using errcode = 'no_data_found';
	end if;
	if (new.item_id, new.version, new.import_key) is distinct from (old.item_id, old.version, old.import_key)
		or old.status not in ('draft', 'proposed') then
		raise exception 'Knowledge revision is sealed or stale' using errcode = 'check_violation';
	end if;
	if old.status = 'proposed' and (new.title, new.notes, new.measure, new.unit, new.amount, new.upper_amount, new.denominator,
		new.denominator_unit, new.age_band, new.vendor_party_id, new.loan_program, new.expires_on, new.gate_on)
		is distinct from (old.title, old.notes, old.measure, old.unit, old.amount, old.upper_amount,
			old.denominator, old.denominator_unit, old.age_band, old.vendor_party_id, old.loan_program, old.expires_on, old.gate_on) then
		raise exception 'Knowledge proposal content is sealed' using errcode = 'check_violation';
	end if;
	if copying and old.status = 'draft' and new.status = 'reference' then
		return new;
	end if;
	if new.status <> old.status and (partner is null or not (
		old.status = 'draft' and ((item.kind = 'lesson' and new.status = 'reference')
			or (item.kind <> 'lesson' and new.status = 'proposed'))
		or old.status = 'proposed' and (new.status in ('approved', 'declined')
			or (new.status = 'retired' and item.kind <> 'workflow'))
	)) or (old.status = 'proposed' and new.status = 'proposed') then
		raise exception 'Knowledge transition requires an eligible revision and a direct partner'
			using errcode = 'check_violation';
	end if;

	new.approved_by_user_id := case when new.status in ('approved', 'retired') then partner end;
	new.approved_at := case when new.status in ('approved', 'retired') then statement_timestamp() end;
	return new;
end $$;

create or replace function check_knowledge_revision() returns trigger
language plpgsql security definer as $$
declare
	item_kind text;
	prior_date date;
begin
	select kind into item_kind from knowledge_item where id = new.item_id;
	if cardinality(new.gate_on) > 0 and item_kind <> 'company_rule' then
		raise exception 'Only company rules may set gate_on' using errcode = 'check_violation';
	end if;
	if (item_kind in ('doctrine', 'playbook', 'lesson', 'company_rule', 'procedure', 'rubric')
		or new.status = 'retired') and new.notes is null then
		raise exception 'Knowledge revision needs notes' using errcode = 'check_violation';
	end if;
	if item_kind = 'company_rule' and new.status in ('proposed', 'approved') and not exists (
		select from knowledge_scope where (item_id, version) = (new.item_id, new.version)
	) then
		raise exception 'Company rule needs a scope' using errcode = 'check_violation';
	end if;
	if new.status in ('approved', 'retired') then
		if item_kind = 'lesson' then
			raise exception 'Knowledge kind cannot be approved' using errcode = 'check_violation';
		end if;
		if not exists (select from knowledge_revision_topic where (item_id, version) = (new.item_id, new.version)) then
			raise exception 'Knowledge revision needs a topic' using errcode = 'check_violation';
		end if;
		if new.last_checked_on > (new.approved_at at time zone 'America/Chicago')::date
			or not exists (select from knowledge_source where (item_id, version) = (new.item_id, new.version))
			or exists (select from knowledge_source where (item_id, version) = (new.item_id, new.version)
				and observed_on > new.last_checked_on) then
			raise exception 'Knowledge revision needs a source checked by approval' using errcode = 'check_violation';
		end if;
		if new.status = 'approved' then
			perform check_knowledge_scope_approval(new.item_id, new.version, new.measure, item_kind);
		end if;
		if item_kind = 'market_observation' then
			perform check_observation_counties(new.item_id);
		end if;
		select max(effective_on) into prior_date from knowledge_revision
		where item_id = new.item_id and version < new.version and status in ('approved', 'retired');
		if new.effective_on < prior_date or (new.status = 'retired' and prior_date is null) then
			raise exception 'Knowledge effective dates must follow the revision chain' using errcode = 'check_violation';
		end if;
	end if;
	return null;
end $$;

create or replace function guard_knowledge_child() returns trigger
language plpgsql security definer as $$
declare
	item knowledge_item;
	parent_id uuid;
	parent_version integer;
	retained_client uuid;
begin
	if tg_table_name = 'playbook_step' then
		parent_id := case when tg_op = 'INSERT' then new.workflow_id else old.workflow_id end;
	else
		parent_id := case when tg_op = 'INSERT' then new.item_id else old.item_id end;
	end if;
	parent_version := case when tg_op = 'INSERT' then new.version else old.version end;

	if tg_table_name = 'knowledge_supersession' and tg_op <> 'DELETE' then
		perform from knowledge_item where id in (parent_id, new.supersedes_item_id) order by id for update;
	end if;
	select * into item from knowledge_item where id = parent_id for update;
	if not found then
		raise exception 'Knowledge draft unavailable' using errcode = 'no_data_found';
	end if;
	if tg_table_name = 'knowledge_scope' and tg_op <> 'INSERT' then
		retained_client := merge_survivor(old.client_party_id);
		if retained_client is not null and (tg_op = 'DELETE' or (
			new.client_party_id = retained_client
			and to_jsonb(new) - array['client_party_id', 'client_role'] = to_jsonb(old) - array['client_party_id', 'client_role']
		)) then
			return case when tg_op = 'DELETE' then old else new end;
		end if;
	end if;
	if not exists (
		select from knowledge_revision where (item_id, version, status) = (parent_id, parent_version, 'draft')
		and version = (select max(r.version) from knowledge_revision r where r.item_id = parent_id)
		and (item.private_to_user_id is null or item.private_to_user_id = knowledge_partner()
			or import_key is not null and knowledge_owner_copy())
	) then
		raise exception 'Knowledge draft unavailable' using errcode = 'no_data_found';
	end if;
	if tg_op = 'UPDATE' then
		if tg_table_name = 'playbook_step' then
			if new.workflow_id <> parent_id then
				raise exception 'Knowledge step stays on its workflow' using errcode = 'check_violation';
			end if;
		elsif new.item_id <> parent_id then
			raise exception 'Knowledge child stays on its item' using errcode = 'check_violation';
		end if;
		if new.version <> parent_version then
			raise exception 'Knowledge child stays on its version' using errcode = 'check_violation';
		end if;
	end if;
	return case when tg_op = 'DELETE' then old else new end;
end $$;

create or replace trigger guard_knowledge_child before insert or update or delete on knowledge_supersession
	for each row execute function guard_knowledge_child();

create or replace function guard_knowledge_supersession() returns trigger
language plpgsql security definer as $$
declare
	owning_owner uuid;
	target_owner uuid;
begin
	perform pg_advisory_xact_lock(hashtextextended('knowledge_supersession', 0));
	perform from knowledge_item where id in (new.item_id, new.supersedes_item_id) order by id for update;
	select private_to_user_id into owning_owner from knowledge_item where id = new.item_id;
	select private_to_user_id into target_owner from knowledge_item where id = new.supersedes_item_id;
	if not found then
		raise exception 'Superseded knowledge item does not exist'
			using errcode = 'foreign_key_violation', constraint = 'knowledge_supersession_supersedes_item_id_fkey';
	end if;
	if owning_owner is distinct from target_owner then
		raise exception 'Knowledge supersession cannot cross privacy boundaries'
			using errcode = 'check_violation', constraint = 'knowledge_supersession_privacy';
	end if;
	if current_setting('transaction_isolation') = 'repeatable read' then
		raise exception 'knowledge supersession writes require read committed or serializable isolation'
			using errcode = '40001';
	end if;
	if exists (
		with recursive reach(id) as (
			select new.supersedes_item_id
			union
			select s.supersedes_item_id
			from reach r
			join knowledge_supersession s on s.item_id = r.id
				and not (tg_op = 'UPDATE' and (s.item_id, s.version, s.supersedes_item_id) =
					(old.item_id, old.version, old.supersedes_item_id))
		)
		select from reach where id = new.item_id
	) then
		raise exception 'Knowledge supersession cannot form a cycle'
			using errcode = 'check_violation', constraint = 'knowledge_supersession_acyclic';
	end if;
	return new;
end $$;

create or replace trigger guard_knowledge_supersession before insert or update on knowledge_supersession
	for each row execute function guard_knowledge_supersession();

create or replace function check_knowledge_scope_approval(wanted_item uuid, wanted_version integer, metric text, item_kind text)
returns void language plpgsql as $$
begin
	if exists (
		select from knowledge_scope s where (s.item_id, s.version) = (wanted_item, wanted_version)
		and (s.market_city is not null and not market_town_current(s.market_id, s.market_city)
			or s.deal_id is not null and not knowledge_deal_geography_matches(s.deal_id, s.market_id, s.market_city))
	) then
		raise exception 'Knowledge scope requires matching current geography' using errcode = 'check_violation';
	end if;
	if item_kind <> 'market_observation' then return; end if;
	if not exists (
		select from knowledge_scope where (item_id, version) = (wanted_item, wanted_version) and market_id is not null
	) or exists (
		select from knowledge_scope where (item_id, version) = (wanted_item, wanted_version) and market_id is null
	) or not exists (
		select from knowledge_source where (item_id, version) = (wanted_item, wanted_version) and observed_on is not null
	) then
		raise exception 'Market observation requires only market scopes and a dated source' using errcode = 'check_violation';
	end if;
	if metric in ('practice_count', 'population', 'households', 'median_household_income', 'age_band_population')
		and (
			(select count(*) from knowledge_scope where (item_id, version) = (wanted_item, wanted_version)) <> 1
			or exists (
				select from knowledge_scope where (item_id, version) = (wanted_item, wanted_version)
				and ((practice_type is not null) <> (metric = 'practice_count') or
					num_nonnulls(deal_kind, practice_stage, client_party_id, deal_id, workflow_id, todo_key, phase, concept) > 0)
			)
			or (select count(distinct observed_on) from knowledge_source
				where (item_id, version) = (wanted_item, wanted_version)) <> 1
		) then
		raise exception 'Market measure requires one geography, its own category, and one observation date'
			using errcode = 'check_violation';
	end if;
end $$;

create or replace function guard_knowledge_scope() returns trigger
language plpgsql security definer as $$
declare
	is_client_merge boolean := tg_op = 'UPDATE' and new.client_party_id is not null
		and merge_survivor(old.client_party_id) = new.client_party_id;
begin
	if new.deal_id is not null and not knowledge_deal_geography_matches(new.deal_id, new.market_id, new.market_city) then
		-- A merge changes only the client, even if later corrections made the geography stale.
		if not is_client_merge then
			raise exception 'Knowledge scope geography does not match the deal' using errcode = 'check_violation';
		end if;
	end if;
	if new.deal_id is not null and (
		new.client_party_id is not null and not exists (select from deal_party
			where deal_id = new.deal_id and role = 'client' and party_id = new.client_party_id)
		or (not is_client_merge and new.deal_kind is not null
			and not exists (select from deal where id = new.deal_id and kind = new.deal_kind))
		or (not is_client_merge and new.phase is not null and not exists (
			select from deal d
			left join lateral (
				select p.phase, p.happened_at from deal_phase_change p
				where p.deal_id = d.id order by p.happened_at desc limit 1
			) latest on true
			left join imported_deal_board imported on imported.deal_id = d.id
				and imported.phase is not null and imported.phase_at is not distinct from latest.happened_at
			where d.id = new.deal_id and coalesce(imported.phase, latest.phase) = new.phase
		))
	) then
		raise exception 'Knowledge scope selectors do not match the deal' using errcode = 'check_violation';
	end if;
	if exists (select from workflow w where w.id = new.item_id) and (
		num_nonnulls(new.workflow_id, new.deal_kind, new.market_id, new.phase, new.concept) <> 0
		or num_nonnulls(new.practice_type, new.practice_stage, new.client_party_id, new.deal_id) = 0
		or not exists (select from playbook_step s where (s.workflow_id, s.version, s.todo_key) =
			(new.item_id, new.version, new.todo_key) and not s.common)
	) then
		raise exception 'Workflow scope must select an added placement' using errcode = 'check_violation';
	end if;
	return new;
end $$;

create or replace function merge_knowledge_client() returns trigger
language plpgsql as $$
declare
	survivor uuid;
	link record;
begin
	if not pg_has_role((select relowner from pg_class where oid = tg_relid), 'USAGE') then
		return case when tg_op = 'DELETE' then old else new end;
	end if;
	survivor := merge_survivor(old.party_id);
	if survivor is null then
		return case when tg_op = 'DELETE' then old else new end;
	end if;
	perform from party_role where party_id = survivor and role = 'client' for update;
	if tg_op = 'DELETE' then
		if exists (select from party_role where party_id = survivor and role = 'client'
			and practice_stage <> old.practice_stage) then
			raise exception 'Settle the different practice stages before merging'
				using errcode = 'check_violation', constraint = 'merge_party_practice_stages';
		end if;
		update party_role set practice_stage = old.practice_stage
		where party_id = survivor and role = 'client' and practice_stage is null and old.practice_stage is not null;
	end if;
	perform merge_playbook_overrides(old.party_id, survivor);
	if not exists (select from knowledge_scope where client_party_id = old.party_id) then
		return case when tg_op = 'DELETE' then old else new end;
	end if;
	perform from knowledge_scope where client_party_id in (old.party_id, survivor) order by id for update;
	-- A scope naming both the client and the deal must see the deal's survivor first.
	update deal_party set party_id = survivor where party_id = old.party_id and role = 'client';
	for link in
		select d.id as discarded, s.id as retained from knowledge_scope d join knowledge_scope s
		on (d.item_id, d.version, d.deal_kind, d.practice_type, d.practice_stage, d.market_id, d.market_city,
			d.deal_id, d.workflow_id, d.todo_key, d.phase, d.concept) is not distinct from
			(s.item_id, s.version, s.deal_kind, s.practice_type, s.practice_stage, s.market_id, s.market_city,
			s.deal_id, s.workflow_id, s.todo_key, s.phase, s.concept)
		where d.client_party_id = old.party_id and s.client_party_id = survivor
	loop
		delete from knowledge_scope where id = link.discarded;
		update change set coalesced_into = jsonb_build_object('id', link.retained)
		where table_name = 'knowledge_scope' and action = 'delete' and merge_of = old.party_id
			and record = jsonb_build_object('id', link.discarded);
	end loop;
	update knowledge_scope set client_party_id = survivor where client_party_id = old.party_id;
	return case when tg_op = 'DELETE' then old else new end;
end $$;

create or replace function draft_workflow_knowledge(kind text, revision jsonb, sources jsonb, scopes jsonb, topics text[])
returns table (item_id uuid, version integer)
language plpgsql security definer as $$
declare
	saved_item uuid;
	saved_version integer;
begin
	if current_setting('engine.job', true) is distinct from 'workflow_suggestions' or kind = 'workflow' then
		raise exception 'Workflow knowledge draft unavailable' using errcode = 'insufficient_privilege';
	end if;
	if coalesce(jsonb_array_length(sources), 0) = 0 or exists (
		select from jsonb_populate_recordset(null::knowledge_source, sources) s
		where not knowledge_source_accessible(s.activity_id, s.document_id)
	) then
		raise exception 'Workflow knowledge draft needs shared sources' using errcode = 'check_violation';
	end if;

	perform set_config('engine.job', 'workflow_knowledge_draft', true);
	insert into knowledge_item (kind) values (kind) returning id into saved_item;
	insert into knowledge_revision as saved (item_id, title, notes, measure, unit, amount, upper_amount, denominator,
		denominator_unit, age_band, vendor_party_id, loan_program, expires_on, gate_on)
	select saved_item, r.title, r.notes, r.measure, r.unit, r.amount, r.upper_amount, r.denominator,
		r.denominator_unit, r.age_band, r.vendor_party_id, r.loan_program, r.expires_on, coalesce(r.gate_on, '{}'::text[])
	from jsonb_populate_record(null::knowledge_revision, revision) r
	returning saved.version into saved_version;
	insert into knowledge_source (item_id, version, locator, observed_on, document_id, activity_id, deal_id)
	select saved_item, saved_version, s.locator, s.observed_on, s.document_id, s.activity_id, s.deal_id
	from jsonb_populate_recordset(null::knowledge_source, sources) s;
	insert into knowledge_scope (item_id, version, deal_kind, practice_type, practice_stage, market_id,
		market_city, client_party_id, deal_id, workflow_id, todo_key, phase, concept)
	select saved_item, saved_version, s.deal_kind, s.practice_type, s.practice_stage, s.market_id,
		s.market_city, s.client_party_id, s.deal_id, s.workflow_id, s.todo_key, s.phase, s.concept
	from jsonb_populate_recordset(null::knowledge_scope, scopes) s;
	insert into knowledge_revision_topic (item_id, version, topic)
	select saved_item, saved_version, topic from unnest(topics) topic;
	perform set_config('engine.job', 'workflow_suggestions', true);
	return query select saved_item, saved_version;
end $$;

create or replace function knowledge_source_accessible_to(
	viewer uuid,
	source_activity uuid,
	source_document uuid,
	source_deal uuid
) returns boolean
language sql stable as $$
	select viewer is not null
		and exists (select from app_user u where u.id = viewer and u.is_account_partner)
		and (source_deal is null or exists (select from deal d where d.id = source_deal))
		and (
			source_activity is null
			or (
				exists (select from activity a where a.id = source_activity)
				and (
					not exists (select from email e where e.activity_id = source_activity)
					or exists (select from email_mailbox m where m.activity_id = source_activity and m.user_id = viewer)
				)
			)
		)
		and (
			source_document is null
			or exists (
				select from document d where d.id = source_document and (
					d.deal_id is not null
					or exists (select from party_document pd where pd.document_id = d.id)
					or (
						not exists (select from email_document ed where ed.document_id = d.id)
						and not exists (select from reply_draft_document dd where dd.document_id = d.id)
					)
					or exists (
						select from email_document ed
						join email_mailbox m on m.activity_id = ed.email_activity_id
						where ed.document_id = d.id and m.user_id = viewer
					)
					or exists (
						select from reply_draft_document dd
						join reply_draft r on r.id = dd.reply_draft_id
						where dd.document_id = d.id and r.owner_user_id = viewer
					)
				)
			)
		);
$$;

create or replace function live_knowledge_revision(wanted_item uuid, on_day date default knowledge_business_day())
returns setof knowledge_revision
language sql stable as $$
	select r.* from current_knowledge_revision(wanted_item, on_day) r
	where not exists (
		select from knowledge_supersession s
		cross join lateral current_knowledge_revision(s.item_id, on_day) newer
		where s.supersedes_item_id = wanted_item
			and newer.version = s.version
	);
$$;

create or replace function deal_active_concepts(wanted_deal uuid)
returns table (concept text, label text, kind text, matched_by text)
language sql stable as $$
	with target_deal as (
		select d.id, d.kind, d.reason, d.renews_lease_id
		from deal d
		where d.id = wanted_deal and knowledge_partner() is not null
	),
	deal_clients as (
		select dp.party_id as client_party_id
		from target_deal t
		join deal_party dp on dp.deal_id = t.id and dp.role = 'client'
	),
	candidate_properties as (
		select dp.property_id
		from target_deal t
		join deal_property dp on dp.deal_id = t.id
		union
		select o.property_id
		from target_deal t
		join offer o on o.deal_id = t.id
	),
	active_properties as (
		select count(*)::int as total
		from target_deal t
		join candidate_properties cp on true
		where not exists (
			select from offer a where a.deal_id = t.id and a.status = 'accepted'
		)
		and coalesce((
			select o.status from offer o
			where o.deal_id = t.id and o.property_id = cp.property_id
			order by o.round desc, o.offered_at desc, o.id desc limit 1
		), 'open') not in ('rejected', 'withdrawn')
	),
	haystacks as (
		select lower(btrim(raw.val)) as haystack
		from (
			select brand.name as val
			from deal_clients dc
			join client_brand cb on cb.location_id = dc.client_party_id
				and (cb.started_on is null or cb.started_on <= knowledge_business_day())
				and (cb.ended_on is null or cb.ended_on > knowledge_business_day())
			join party brand on brand.id = cb.brand_id
			union all
			select p.how_found_detail
			from deal_clients dc
			join party p on p.id = dc.client_party_id
			where p.how_found_detail is not null
			union all
			select vp.name
			from target_deal t
			join introduction i on i.deal_id = t.id and i.confirmed
			join party vp on vp.id = i.vendor_id
			union all
			select p.name
			from target_deal t
			join deal_party dp on dp.deal_id = t.id and dp.role <> 'client'
			join party p on p.id = dp.party_id
		) raw
		where raw.val is not null and btrim(raw.val) <> ''
	),
	matched(concept, matched_by) as (
		select 'competing_leverage'::text, 'structural'::text
		from active_properties
		where total >= 2
		union all
		select 'cash_deal_cya'::text, 'structural'::text
		from target_deal t
		where t.kind = 'purchase'
			and not exists (
				select from deal_party dp where dp.deal_id = t.id and dp.role = 'lender'
			)
		union all
		select 'renewal_posture'::text, 'structural'::text
		from target_deal t
		where t.reason = 'renewal' or t.renews_lease_id is not null
		union all
		select 'de_novo_startup'::text, 'structural'::text
		from target_deal t
		where t.reason = 'start_up'
			or exists (
				select from deal_clients dc
				join party_role pr on (pr.party_id, pr.role) = (dc.client_party_id, 'client')
				where pr.practice_stage in ('starting', 'pre_opening', 'start_up', 'de_novo')
			)
		union all
		select syn.concept, 'synonym'::text
		from haystacks h
		join knowledge_concept_synonym syn on (
			h.haystack = syn.alias
			or (
				btrim(regexp_replace(syn.alias, '[^a-z0-9]+', ' ', 'g')) <> ''
				and (' ' || btrim(regexp_replace(h.haystack, '[^a-z0-9]+', ' ', 'g')) || ' ')
					like ('% ' || btrim(regexp_replace(syn.alias, '[^a-z0-9]+', ' ', 'g')) || ' %')
			)
		)
		join knowledge_concept c on c.slug = syn.concept and c.kind = 'posture'
	)
	select distinct on (c.slug collate "C")
		c.slug as concept,
		c.label,
		c.kind,
		m.matched_by
	from matched m
	join knowledge_concept c on c.slug = m.concept
	order by c.slug collate "C", (m.matched_by = 'structural') desc;
$$;

create or replace function remember_doc_share_sources() returns trigger
language plpgsql set search_path = pg_catalog, next, pg_temp as $$
begin
	if new.state = 'working' then
		if new.claim_id = old.claim_id and old.share_sources is null then
			return new;
		end if;
		-- A batch may have removed a source before the claim was stored.
		if (
			coalesce((new.claim_state ->> 'reads')::int, 0) - coalesce((old.claim_state ->> 'reads')::int, 0) +
			coalesce((new.claim_state ->> 'knowledge_reads')::int, 0) - coalesce((old.claim_state ->> 'knowledge_reads')::int, 0)
		) > 1 and new.claim_id = old.claim_id then
			new.share_sources := null;
			return new;
		end if;
		select coalesce(jsonb_agg(distinct ref), '[]'::jsonb) into new.share_sources
		from (
			select value as ref from jsonb_array_elements(
				case when new.claim_id = old.claim_id then coalesce(old.share_sources, '[]'::jsonb)
					else '[]'::jsonb end)
			union all
			select case
				when source ? 'version' and source #>> '{ref,kind}' = 'knowledge'
					then (source -> 'ref') || jsonb_build_object('version', source -> 'version')
				else coalesce(source -> 'ref', 'null'::jsonb) end
				from jsonb_each(new.claim_state -> 'sources') as seen(key, source)
			union all
			select value from jsonb_array_elements(new.claim_state -> 'observed_knowledge')
			union all
			select jsonb_build_object('kind', 'mail_priority_review', 'id', new.owner_user_id)
				where new.claim_state @> '{"saw_mail_priority_review":true}'::jsonb
			union all
			-- An email read can also return other messages from the owner's thread.
			select jsonb_build_object('kind', 'email', 'id', related.activity_id)
			from jsonb_each(new.claim_state -> 'sources') as seen(key, source)
			join email e on e.activity_id::text = source #>> '{ref,id}'
			join email related on related.conversation_id = e.conversation_id
			join email_mailbox m on (m.activity_id, m.user_id) = (related.activity_id, new.owner_user_id)
			where source #>> '{ref,kind}' = 'email'
		) sources;
	elsif new.state <> 'answered' then
		new.share_sources := null;
	end if;
	return new;
end $$;

create or replace function doc_share_visible_turns(history jsonb, recipient uuid)
returns jsonb language sql stable set search_path = pg_catalog, next, pg_temp as $$
	select coalesce(jsonb_agg(turn order by position) filter (where safe_prefix), '[]'::jsonb)
	from (
		select turn, position, bool_and(
			case when jsonb_typeof(turn -> 'evidence') = 'array' then not exists (
				select from jsonb_array_elements(turn -> 'evidence') evidence
				cross join lateral (
					select evidence ->> 'kind' as kind,
						case when pg_input_is_valid(evidence ->> 'id', 'uuid')
							then (evidence ->> 'id')::uuid end as id
				) ref
				where not case kind
					when 'deal' then exists (select from deal where deal.id = ref.id)
					when 'client' then exists (select from client where party_id = ref.id)
					when 'lead' then exists (
						select from party_role r where party_id = ref.id and role = 'lead'
						and stage not in ('active_deal', 'closed_won') and lead_client_id is null
						and not exists (select from client where party_id = ref.id)
						and not exists (select from deal_party where party_id = ref.id and role in ('client', 'client_contact'))
					)
					when 'contact' then exists (
						select from party_company pc join client c on c.party_id = pc.company_id
						where pc.person_id = ref.id and (pc.started_on is null or pc.started_on <= current_date)
						and (pc.ended_on is null or pc.ended_on > current_date)
					)
					when 'email' then exists (
						select from email_mailbox where activity_id = ref.id and user_id = recipient
					)
					when 'knowledge' then exists (
						select from knowledge_item i
						join knowledge_revision r on r.item_id = i.id
						where i.id = ref.id
							and (i.private_to_user_id is null or i.private_to_user_id = recipient)
							and r.status in ('approved', 'reference')
							and (
								not (evidence ? 'version')
								or (
									pg_input_is_valid(evidence ->> 'version', 'integer')
									and r.version = (evidence ->> 'version')::integer
								)
							)
							and exists (
								select from knowledge_source s
								where (s.item_id, s.version) = (r.item_id, r.version)
									and knowledge_source_accessible_to(recipient, s.activity_id, s.document_id, s.deal_id)
							)
					)
					when 'knowledge_source' then exists (
						select from knowledge_source s
						join knowledge_item i on i.id = s.item_id
						join knowledge_revision r on (r.item_id, r.version) = (s.item_id, s.version)
						where s.id = ref.id
							and (i.private_to_user_id is null or i.private_to_user_id = recipient)
							and r.status in ('approved', 'reference')
							and knowledge_source_accessible_to(recipient, s.activity_id, s.document_id, s.deal_id)
					)
					else false end
			) else false end
		) over (order by position rows unbounded preceding) as safe_prefix
		from jsonb_array_elements(history) with ordinality as ordered(turn, position)
	) checked;
$$;

drop policy if exists exclude_knowledge_change on change;
create policy exclude_knowledge_change on change for select to engine using (
	table_name not in ('knowledge_item', 'knowledge_revision', 'knowledge_source', 'knowledge_topic', 'knowledge_revision_topic',
		'knowledge_scope', 'knowledge_concept', 'knowledge_concept_synonym', 'knowledge_concept_link', 'knowledge_supersession',
		'company_document_template', 'workflow', 'todo', 'playbook_step', 'property_market_city', 'deal_town_history',
		'deal_town_history_agent', 'deal_todo_progress', 'playbook_completion', 'playbook_override')
	and (table_name <> 'home_mark' or coalesce(record ->> 'item_kind', '') not in ('knowledge_revision', 'town_confirmation')
		or record ->> 'user_id' = knowledge_partner()::text)
);

create or replace function protect_knowledge_history() returns void
language sql as $$
create or replace view next_partner.change with (security_barrier = true) as
	select c.id, c.table_name, c.record, c.action,
		case when c.table_name = 'home_update' then c.old_value - 'what' else c.old_value end as old_value,
		case when c.table_name = 'home_update' then c.new_value - 'what' else c.new_value end as new_value,
		c.merge_of, c.changed_by_user_id, c.changed_by_job, c.changed_for_user_id, c.changed_at
	from change c
	where case
	when c.table_name = 'lead_stage_move' then exists (
		select from lead_stage_move m left join next_partner.activity a on a.id = m.activity_id
		where m.id = (c.record ->> 'id')::uuid and (m.activity_id is null or a.id is not null))
	when c.table_name = 'home_update' then exists (
		select from next_partner.home_update u where u.id = (c.record ->> 'id')::uuid)
	when c.table_name = 'home_mark' and c.record ->> 'item_kind' in ('knowledge_revision', 'town_confirmation')
		then c.record ->> 'user_id' = current_setting('engine.user_id', true)
			and nullif(current_setting('engine.job', true), '') is null
	else c.table_name not in ('knowledge_item', 'knowledge_revision', 'knowledge_source', 'knowledge_topic', 'knowledge_revision_topic',
		'knowledge_scope', 'knowledge_concept', 'knowledge_concept_synonym', 'knowledge_concept_link', 'knowledge_supersession',
		'company_document_template', 'workflow', 'todo', 'playbook_step', 'property_market_city', 'deal_town_history',
		'deal_town_history_agent', 'deal_todo_progress', 'playbook_completion', 'playbook_override') end;
$$;

do $$
declare
	routine regprocedure;
begin
	foreach routine in array array[
		'guard_knowledge_revision()'::regprocedure,
		'check_knowledge_revision()'::regprocedure,
		'guard_knowledge_child()'::regprocedure,
		'guard_knowledge_supersession()'::regprocedure,
		'check_knowledge_scope_approval(uuid,integer,text,text)'::regprocedure,
		'guard_knowledge_scope()'::regprocedure,
		'merge_knowledge_client()'::regprocedure,
		'draft_workflow_knowledge(text,jsonb,jsonb,jsonb,text[])'::regprocedure,
		'knowledge_source_accessible_to(uuid,uuid,uuid,uuid)'::regprocedure,
		'live_knowledge_revision(uuid,date)'::regprocedure,
		'deal_active_concepts(uuid)'::regprocedure,
		'protect_knowledge_history()'::regprocedure
	] loop
		execute format('alter function %s set search_path = pg_catalog, %I, pg_temp', routine, current_schema());
		execute format('revoke execute on function %s from public', routine);
	end loop;
end $$;

select protect_knowledge_history();

drop policy if exists doc_knowledge_owner on doc_knowledge_revision;
create policy doc_knowledge_owner on doc_knowledge_revision to engine using (
	exists (select from doc_turn t where t.id = turn_id and t.state = 'answered')
	and exists (select from knowledge_revision r where (r.item_id, r.version) =
		(doc_knowledge_revision.item_id, doc_knowledge_revision.version)
		and r.status in ('approved', 'reference')
		and exists (select from knowledge_item i where i.id = r.item_id))
);

drop policy if exists knowledge_partner_access on knowledge_concept;
create policy knowledge_partner_access on knowledge_concept for select to engine, engine_reader using (
	knowledge_partner() is not null
);
drop policy if exists knowledge_partner_access on knowledge_concept_synonym;
create policy knowledge_partner_access on knowledge_concept_synonym for select to engine, engine_reader using (
	knowledge_partner() is not null
);
drop policy if exists knowledge_partner_access on company_document_template;
create policy knowledge_partner_access on company_document_template for select to engine, engine_reader using (
	knowledge_partner() is not null
);
drop policy if exists knowledge_partner_access on knowledge_concept_link;
create policy knowledge_partner_access on knowledge_concept_link for select to engine, engine_reader using (
	knowledge_partner() is not null
	and (knowledge_item_id is null or exists (select from knowledge_item i where i.id = knowledge_item_id))
);
drop policy if exists knowledge_partner_access on knowledge_supersession;
create policy knowledge_partner_access on knowledge_supersession to engine, engine_reader using (
	knowledge_partner() is not null
	and exists (select from knowledge_item i where i.id = item_id)
	and exists (select from knowledge_item s where s.id = supersedes_item_id)
);

revoke all on knowledge_concept, knowledge_concept_synonym, company_document_template,
	knowledge_concept_link, knowledge_supersession from public;
grant select on knowledge_concept, knowledge_concept_synonym, company_document_template,
	knowledge_concept_link, knowledge_supersession to engine, engine_reader;
grant insert (item_id, version, supersedes_item_id) on knowledge_supersession to engine;
grant delete on knowledge_supersession to engine;
grant insert (gate_on), update (gate_on) on knowledge_revision to engine;
grant insert (phase, concept), update (phase, concept) on knowledge_scope to engine;

revoke all on function remember_doc_share_sources(), doc_share_visible_turns(jsonb, uuid) from public;
grant execute on function doc_share_visible_turns(jsonb, uuid) to engine;
grant execute on function draft_workflow_knowledge(text,jsonb,jsonb,jsonb,text[]) to engine;
grant execute on function live_knowledge_revision(uuid, date),
	knowledge_source_accessible_to(uuid, uuid, uuid, uuid),
	deal_active_concepts(uuid) to engine, engine_reader;

do $$
declare
	actor text := coalesce(current_setting('engine.user_id', true), '');
	acting_job text := coalesce(current_setting('engine.job', true), '');
begin
	perform set_config('engine.user_id', '', true);
	perform set_config('engine.job', 'old_system', true);
	insert into knowledge_concept (slug, label, definition, kind) values
		('competing_leverage', 'Competing leverage',
			'Two or more active property options give negotiating leverage across landlords or sellers.', 'posture'),
		('cash_deal_cya', 'Cash purchase protection',
			'Purchase transaction with no financing lender recorded on the deal.', 'posture'),
		('renewal_posture', 'Lease renewal posture',
			'Renewal deal or deal linked to an existing lease being renewed.', 'posture'),
		('de_novo_startup', 'De novo start-up',
			'First-location or start-up practice transaction.', 'posture')
	on conflict (slug) do nothing;
	perform set_config('engine.user_id', actor, true);
	perform set_config('engine.job', acting_job, true);
end $$;

commit;
