-- Drop archived legacy CARR schemas, non-extension public objects, legacy
-- next.copy_* migration helpers, and retired roles (Owner Ruling 9 / #3889).
-- Safe to run repeatedly under a non-superuser CREATEROLE owner (neondb_owner).
begin;
set local lock_timeout = '5s';

-- 1. Drop the 12 explicit retired legacy next.copy_* migration helper functions.
do $$
declare
	drop_list text;
begin
	select string_agg(
		format(
			'%I.%I(%s)',
			n.nspname,
			p.proname,
			pg_get_function_identity_arguments(p.oid)
		),
		', ' order by p.proname, p.oid
	)
	into drop_list
	from pg_proc p
	join pg_namespace n on n.oid = p.pronamespace
	where n.nspname = 'next'
		and p.prokind = 'f'
		and p.proname = any (array[
			'copy_action_end',
			'copy_activity_event',
			'copy_activity_link',
			'copy_attribution',
			'copy_automation_note_step',
			'copy_capture_summary',
			'copy_email_mailboxes',
			'copy_event_attribution',
			'copy_next_step_event',
			'copy_note_text',
			'copy_outside_id',
			'copy_unspecified_market'
		])
		and pg_get_userbyid(p.proowner) <> 'cloud_admin'
		and pg_get_userbyid(p.proowner) not like 'neon\_%' escape '\'
		and not exists (
			select 1
			from pg_depend d
			where d.classid = 'pg_proc'::regclass
				and d.objid = p.oid
				and d.deptype = 'e'
		);

	-- Dropping all matching overloads in one statement resolves internal
	-- copy_attribution -> copy_event_attribution dependencies without CASCADE.
	if drop_list is not null then
		execute 'drop function ' || drop_list;
	end if;
end $$;

-- 2. Refuse if any protected schema object depends on ops, then drop ops.
do $$
declare
	dep record;
begin
	if to_regnamespace('ops') is null then
		return;
	end if;

	with protected_ns as (
		select oid
		from pg_namespace
		where nspname in ('next', 'next_partner', 'doctorcre_auth')
	),
	protected_objs as (
		select 'pg_class'::regclass as classid, c.oid as objid
		from pg_class c join protected_ns ns on ns.oid = c.relnamespace
		union all
		select 'pg_rewrite'::regclass, r.oid
		from pg_rewrite r
		join pg_class c on c.oid = r.ev_class
		join protected_ns ns on ns.oid = c.relnamespace
		union all
		select 'pg_proc'::regclass, p.oid
		from pg_proc p join protected_ns ns on ns.oid = p.pronamespace
		union all
		select 'pg_trigger'::regclass, t.oid
		from pg_trigger t
		join pg_class c on c.oid = t.tgrelid
		join protected_ns ns on ns.oid = c.relnamespace
		union all
		select 'pg_constraint'::regclass, con.oid
		from pg_constraint con join protected_ns ns on ns.oid = con.connamespace
		union all
		select 'pg_attrdef'::regclass, ad.oid
		from pg_attrdef ad
		join pg_class c on c.oid = ad.adrelid
		join protected_ns ns on ns.oid = c.relnamespace
		union all
		select 'pg_policy'::regclass, pol.oid
		from pg_policy pol
		join pg_class c on c.oid = pol.polrelid
		join protected_ns ns on ns.oid = c.relnamespace
		union all
		select 'pg_type'::regclass, ty.oid
		from pg_type ty join protected_ns ns on ns.oid = ty.typnamespace
		union all
		select 'pg_statistic_ext'::regclass, stx.oid
		from pg_statistic_ext stx join protected_ns ns on ns.oid = stx.stxnamespace
	),
	ops_ns as (
		select oid from pg_namespace where nspname = 'ops'
	),
	ops_objs as (
		select 'pg_namespace'::regclass as classid, oid as objid from ops_ns
		union all
		select 'pg_class'::regclass, c.oid from pg_class c join ops_ns ns on ns.oid = c.relnamespace
		union all
		select 'pg_proc'::regclass, p.oid from pg_proc p join ops_ns ns on ns.oid = p.pronamespace
		union all
		select 'pg_type'::regclass, t.oid from pg_type t join ops_ns ns on ns.oid = t.typnamespace
		union all
		select 'pg_operator'::regclass, o.oid from pg_operator o join ops_ns ns on ns.oid = o.oprnamespace
		union all
		select 'pg_opclass'::regclass, o.oid from pg_opclass o join ops_ns ns on ns.oid = o.opcnamespace
		union all
		select 'pg_opfamily'::regclass, o.oid from pg_opfamily o join ops_ns ns on ns.oid = o.opfnamespace
		union all
		select 'pg_collation'::regclass, o.oid from pg_collation o join ops_ns ns on ns.oid = o.collnamespace
		union all
		select 'pg_conversion'::regclass, o.oid from pg_conversion o join ops_ns ns on ns.oid = o.connamespace
		union all
		select 'pg_ts_config'::regclass, o.oid from pg_ts_config o join ops_ns ns on ns.oid = o.cfgnamespace
		union all
		select 'pg_ts_dict'::regclass, o.oid from pg_ts_dict o join ops_ns ns on ns.oid = o.dictnamespace
		union all
		select 'pg_ts_parser'::regclass, o.oid from pg_ts_parser o join ops_ns ns on ns.oid = o.prsnamespace
		union all
		select 'pg_ts_template'::regclass, o.oid from pg_ts_template o join ops_ns ns on ns.oid = o.tmplnamespace
	)
	select
		pg_describe_object(d.classid, d.objid, d.objsubid) as dependent_obj,
		pg_describe_object(d.refclassid, d.refobjid, d.refobjsubid) as target_obj
	into dep
	from pg_depend d
	join protected_objs po on po.classid = d.classid and po.objid = d.objid
	join ops_objs oo on oo.classid = d.refclassid and oo.objid = d.refobjid
	where d.deptype in ('n', 'a', 'i')
	limit 1;

	if found then
		raise exception 'Refusing to drop schema ops: protected object % depends on %',
			dep.dependent_obj, dep.target_obj;
	end if;
end $$;

drop schema if exists ops cascade;

-- 3. Refuse if any protected schema object depends on a non-extension public
--    user object, then drop all non-extension, non-platform user objects in public.
do $$
declare
	dep record;
	obj record;
begin
	with protected_ns as (
		select oid
		from pg_namespace
		where nspname in ('next', 'next_partner', 'doctorcre_auth')
	),
	protected_objs as (
		select 'pg_class'::regclass as classid, c.oid as objid
		from pg_class c join protected_ns ns on ns.oid = c.relnamespace
		union all
		select 'pg_rewrite'::regclass, r.oid
		from pg_rewrite r
		join pg_class c on c.oid = r.ev_class
		join protected_ns ns on ns.oid = c.relnamespace
		union all
		select 'pg_proc'::regclass, p.oid
		from pg_proc p join protected_ns ns on ns.oid = p.pronamespace
		union all
		select 'pg_trigger'::regclass, t.oid
		from pg_trigger t
		join pg_class c on c.oid = t.tgrelid
		join protected_ns ns on ns.oid = c.relnamespace
		union all
		select 'pg_constraint'::regclass, con.oid
		from pg_constraint con join protected_ns ns on ns.oid = con.connamespace
		union all
		select 'pg_attrdef'::regclass, ad.oid
		from pg_attrdef ad
		join pg_class c on c.oid = ad.adrelid
		join protected_ns ns on ns.oid = c.relnamespace
		union all
		select 'pg_policy'::regclass, pol.oid
		from pg_policy pol
		join pg_class c on c.oid = pol.polrelid
		join protected_ns ns on ns.oid = c.relnamespace
		union all
		select 'pg_type'::regclass, ty.oid
		from pg_type ty join protected_ns ns on ns.oid = ty.typnamespace
		union all
		select 'pg_statistic_ext'::regclass, stx.oid
		from pg_statistic_ext stx join protected_ns ns on ns.oid = stx.stxnamespace
	),
	public_ns as (
		select oid from pg_namespace where nspname = 'public'
	),
	public_drop_targets as (
		select 'pg_class'::regclass as classid, c.oid as objid
		from pg_class c
		join public_ns ns on ns.oid = c.relnamespace
		where c.relkind in ('r', 'p', 'f', 'v', 'm', 'S', 'c')
			and pg_get_userbyid(c.relowner) <> 'cloud_admin'
			and pg_get_userbyid(c.relowner) not like 'neon\_%' escape '\'
			and pg_get_userbyid(c.relowner) not like 'pg\_%' escape '\'
			and not exists (
				select 1 from pg_depend d
				where d.classid = 'pg_class'::regclass
					and d.objid = c.oid
					and d.deptype = 'e'
			)
			and not exists (
				select 1
				from pg_depend d1
				join pg_depend d2
					on d2.classid = d1.refclassid
					and d2.objid = d1.refobjid
					and d2.deptype = 'e'
				where d1.classid = 'pg_class'::regclass
					and d1.objid = c.oid
					and d1.deptype in ('i', 'a')
			)
		union all
		select 'pg_proc'::regclass, p.oid
		from pg_proc p
		join public_ns ns on ns.oid = p.pronamespace
		where pg_get_userbyid(p.proowner) <> 'cloud_admin'
			and pg_get_userbyid(p.proowner) not like 'neon\_%' escape '\'
			and pg_get_userbyid(p.proowner) not like 'pg\_%' escape '\'
			and not exists (
				select 1 from pg_depend d
				where d.classid = 'pg_proc'::regclass
					and d.objid = p.oid
					and d.deptype = 'e'
			)
		union all
		select 'pg_type'::regclass, t.oid
		from pg_type t
		join public_ns ns on ns.oid = t.typnamespace
		where pg_get_userbyid(t.typowner) <> 'cloud_admin'
			and pg_get_userbyid(t.typowner) not like 'neon\_%' escape '\'
			and pg_get_userbyid(t.typowner) not like 'pg\_%' escape '\'
			and not exists (
				select 1 from pg_depend d
				where d.classid = 'pg_type'::regclass
					and d.objid = t.oid
					and d.deptype = 'e'
			)
			and not exists (
				select 1 from pg_depend d
				where d.classid = 'pg_type'::regclass
					and d.objid = t.typelem
					and d.deptype = 'e'
			)
			and not exists (
				select 1 from pg_depend d
				where d.classid = 'pg_class'::regclass
					and d.objid = t.typrelid
					and d.deptype = 'e'
			)
			and not exists (
				select 1
				from pg_depend d1
				join pg_depend d2
					on d2.classid = d1.refclassid
					and d2.objid = d1.refobjid
					and d2.deptype = 'e'
				where d1.classid = 'pg_type'::regclass
					and d1.objid = t.oid
					and d1.deptype in ('i', 'a')
			)
	)
	select
		pg_describe_object(d.classid, d.objid, d.objsubid) as dependent_obj,
		pg_describe_object(d.refclassid, d.refobjid, d.refobjsubid) as target_obj
	into dep
	from pg_depend d
	join protected_objs po on po.classid = d.classid and po.objid = d.objid
	join public_drop_targets pt on pt.classid = d.refclassid and pt.objid = d.refobjid
	where d.deptype in ('n', 'a', 'i')
	limit 1;

	if found then
		raise exception 'Refusing to drop public objects: protected object % depends on %',
			dep.dependent_obj, dep.target_obj;
	end if;

	-- Views and materialized views first.
	for obj in
		select c.relname, c.relkind
		from pg_class c
		join pg_namespace n on n.oid = c.relnamespace
		where n.nspname = 'public'
			and c.relkind in ('v', 'm')
			and pg_get_userbyid(c.relowner) <> 'cloud_admin'
			and pg_get_userbyid(c.relowner) not like 'neon\_%' escape '\'
			and pg_get_userbyid(c.relowner) not like 'pg\_%' escape '\'
			and not exists (
				select 1 from pg_depend d
				where d.classid = 'pg_class'::regclass
					and d.objid = c.oid
					and d.deptype = 'e'
			)
		order by case c.relkind when 'v' then 0 else 1 end, c.relname
	loop
		if obj.relkind = 'v' then
			execute format('drop view if exists public.%I cascade', obj.relname);
		else
			execute format('drop materialized view if exists public.%I cascade', obj.relname);
		end if;
	end loop;

	-- Partitioned tables, regular tables, and foreign tables.
	for obj in
		select c.relname, c.relkind
		from pg_class c
		join pg_namespace n on n.oid = c.relnamespace
		where n.nspname = 'public'
			and c.relkind in ('p', 'r', 'f')
			and pg_get_userbyid(c.relowner) <> 'cloud_admin'
			and pg_get_userbyid(c.relowner) not like 'neon\_%' escape '\'
			and pg_get_userbyid(c.relowner) not like 'pg\_%' escape '\'
			and not exists (
				select 1 from pg_depend d
				where d.classid = 'pg_class'::regclass
					and d.objid = c.oid
					and d.deptype = 'e'
			)
		order by case c.relkind when 'p' then 0 when 'r' then 1 else 2 end, c.relname
	loop
		if obj.relkind = 'f' then
			execute format('drop foreign table if exists public.%I cascade', obj.relname);
		else
			execute format('drop table if exists public.%I cascade', obj.relname);
		end if;
	end loop;

	-- Remaining non-extension sequences.
	for obj in
		select c.relname
		from pg_class c
		join pg_namespace n on n.oid = c.relnamespace
		where n.nspname = 'public'
			and c.relkind = 'S'
			and pg_get_userbyid(c.relowner) <> 'cloud_admin'
			and pg_get_userbyid(c.relowner) not like 'neon\_%' escape '\'
			and pg_get_userbyid(c.relowner) not like 'pg\_%' escape '\'
			and not exists (
				select 1 from pg_depend d
				where d.classid = 'pg_class'::regclass
					and d.objid = c.oid
					and d.deptype = 'e'
			)
			and not exists (
				select 1
				from pg_depend d1
				join pg_depend d2
					on d2.classid = d1.refclassid
					and d2.objid = d1.refobjid
					and d2.deptype = 'e'
				where d1.classid = 'pg_class'::regclass
					and d1.objid = c.oid
					and d1.deptype in ('i', 'a')
			)
		order by c.relname
	loop
		execute format('drop sequence if exists public.%I cascade', obj.relname);
	end loop;

	-- Non-extension functions, procedures, and aggregates (queried fresh after tables
	-- so functions taking dropped table row types are already gone).
	for obj in
		select
			p.proname,
			p.prokind,
			pg_get_function_identity_arguments(p.oid) as identity_args
		from pg_proc p
		join pg_namespace n on n.oid = p.pronamespace
		where n.nspname = 'public'
			and pg_get_userbyid(p.proowner) <> 'cloud_admin'
			and pg_get_userbyid(p.proowner) not like 'neon\_%' escape '\'
			and pg_get_userbyid(p.proowner) not like 'pg\_%' escape '\'
			and not exists (
				select 1 from pg_depend d
				where d.classid = 'pg_proc'::regclass
					and d.objid = p.oid
					and d.deptype = 'e'
			)
		order by p.proname, p.oid
	loop
		if obj.prokind = 'p' then
			execute format('drop procedure if exists public.%I(%s) cascade', obj.proname, obj.identity_args);
		elsif obj.prokind = 'a' then
			execute format('drop aggregate if exists public.%I(%s) cascade', obj.proname, obj.identity_args);
		else
			execute format('drop function if exists public.%I(%s) cascade', obj.proname, obj.identity_args);
		end if;
	end loop;

	-- Non-extension standalone user domains, enums, composite types, and ranges.
	for obj in
		select t.typname, t.typtype
		from pg_type t
		join pg_namespace n on n.oid = t.typnamespace
		where n.nspname = 'public'
			and pg_get_userbyid(t.typowner) <> 'cloud_admin'
			and pg_get_userbyid(t.typowner) not like 'neon\_%' escape '\'
			and pg_get_userbyid(t.typowner) not like 'pg\_%' escape '\'
			and (
				t.typtype in ('d', 'e', 'r')
				or (t.typtype = 'c' and exists (
					select 1 from pg_class c where c.oid = t.typrelid and c.relkind = 'c'
				))
			)
			and not exists (
				select 1 from pg_depend d
				where d.classid = 'pg_type'::regclass
					and d.objid = t.oid
					and d.deptype = 'e'
			)
			and not exists (
				select 1 from pg_depend d
				where d.classid = 'pg_class'::regclass
					and d.objid = t.typrelid
					and d.deptype = 'e'
			)
			and not exists (
				select 1
				from pg_depend d1
				join pg_depend d2
					on d2.classid = d1.refclassid
					and d2.objid = d1.refobjid
					and d2.deptype = 'e'
				where d1.classid = 'pg_type'::regclass
					and d1.objid = t.oid
					and d1.deptype in ('i', 'a')
			)
		order by case t.typtype when 'd' then 0 else 1 end, t.typname
	loop
		if obj.typtype = 'd' then
			execute format('drop domain if exists public.%I cascade', obj.typname);
		else
			execute format('drop type if exists public.%I cascade', obj.typname);
		end if;
	end loop;
end $$;

-- 4. Revoke legacy privileges on schema public while keeping USAGE intact for active roles.
do $$
declare
	r record;
	active_roles constant text[] := array[
		'engine',
		'engine_reader',
		'engine_business_reader',
		'engine_business_writer',
		'engine_client_portal',
		'engine_doc_share',
		'engine_partner_auth',
		'engine_partner_auth_login',
		'client_portal',
		'client_portal_preview',
		'portal_projection_owner',
		'doctorcre_backup'
	];
	business_roles constant text[] := array[
		'engine_business_reader',
		'engine_business_writer'
	];
	obj_clause text;
begin
	revoke create on schema public from public;

	for r in
		select rolname
		from pg_roles
		where rolname = any (active_roles)
			and rolname <> (select pg_get_userbyid(nspowner) from pg_namespace where nspname = 'public')
		order by rolname
	loop
		execute format('revoke create on schema public from %I', r.rolname);
	end loop;

	-- Revoke any remaining explicit grants on non-platform public objects from legacy business roles.
	for r in
		select distinct
			c.relname,
			c.relkind,
			pg_get_userbyid(a.grantee) as grantee
		from pg_class c
		join pg_namespace n on n.oid = c.relnamespace
		cross join lateral (
			select grantee from aclexplode(c.relacl)
			union
			select aa.grantee
			from pg_attribute att
			cross join lateral aclexplode(att.attacl) aa
			where att.attrelid = c.oid and att.attacl is not null
		) a
		where n.nspname = 'public'
			and c.relkind in ('r', 'p', 'f', 'v', 'm', 'S')
			and pg_get_userbyid(c.relowner) <> 'cloud_admin'
			and pg_get_userbyid(c.relowner) not like 'neon\_%' escape '\'
			and pg_get_userbyid(c.relowner) not like 'pg\_%' escape '\'
			and a.grantee <> 0
			and pg_get_userbyid(a.grantee) = any (business_roles)
		order by c.relname, grantee
	loop
		if r.relkind = 'S' then
			execute format('revoke all on sequence public.%I from %I', r.relname, r.grantee);
		else
			execute format('revoke all on table public.%I from %I', r.relname, r.grantee);
		end if;
	end loop;

	for r in
		select distinct
			p.proname,
			p.prokind,
			pg_get_function_identity_arguments(p.oid) as identity_args,
			pg_get_userbyid(a.grantee) as grantee
		from pg_proc p
		join pg_namespace n on n.oid = p.pronamespace
		cross join lateral aclexplode(p.proacl) a
		where n.nspname = 'public'
			and p.proacl is not null
			and pg_get_userbyid(p.proowner) <> 'cloud_admin'
			and pg_get_userbyid(p.proowner) not like 'neon\_%' escape '\'
			and pg_get_userbyid(p.proowner) not like 'pg\_%' escape '\'
			and a.grantee <> 0
			and pg_get_userbyid(a.grantee) = any (business_roles)
		order by p.proname, grantee
	loop
		if r.prokind = 'p' then
			execute format('revoke all on procedure public.%I(%s) from %I', r.proname, r.identity_args, r.grantee);
		elsif r.prokind = 'a' then
			execute format('revoke all on aggregate public.%I(%s) from %I', r.proname, r.identity_args, r.grantee);
		else
			execute format('revoke all on function public.%I(%s) from %I', r.proname, r.identity_args, r.grantee);
		end if;
	end loop;

	for r in
		select distinct
			pg_get_userbyid(d.defaclrole) as grantor_role,
			d.defaclobjtype,
			pg_get_userbyid(a.grantee) as grantee
		from pg_default_acl d
		join pg_namespace n on n.oid = d.defaclnamespace
		cross join lateral aclexplode(d.defaclacl) a
		where n.nspname = 'public'
			and a.grantee <> 0
			and pg_get_userbyid(a.grantee) = any (business_roles)
		order by grantor_role, d.defaclobjtype, grantee
	loop
		obj_clause := case r.defaclobjtype
			when 'r' then 'tables'
			when 'S' then 'sequences'
			when 'f' then 'functions'
			when 'T' then 'types'
			when 'n' then 'schemas'
			else null
		end;
		if obj_clause is not null then
			execute format(
				'alter default privileges for role %I in schema public revoke all on %s from %I',
				r.grantor_role,
				obj_clause,
				r.grantee
			);
		end if;
	end loop;

	-- Ensure every existing active role keeps USAGE on public for extensions.
	for r in
		select rolname
		from pg_roles
		where rolname = any (active_roles)
		order by rolname
	loop
		if not has_schema_privilege(r.rolname, 'public', 'USAGE') then
			execute format('grant usage on schema public to %I', r.rolname);
		end if;
	end loop;
end $$;

-- 5. Safely retire ONLY allowlisted legacy roles after verifying zero ownership
--    or policy references in protected schemas.
do $$
declare
	protected_roles constant text[] := array[
		'cloud_admin',
		'neondb_owner',
		'postgres',
		'engine',
		'engine_reader',
		'engine_business_reader',
		'engine_business_writer',
		'engine_client_portal',
		'engine_doc_share',
		'engine_partner_auth',
		'engine_partner_auth_login',
		'client_portal',
		'client_portal_preview',
		'portal_projection_owner',
		'doctorcre_backup'
	];
	legacy_oids oid[];
	legacy_names text[];
	owned record;
	r record;
	schema_clause text;
	obj_clause text;
	grantee_clause text;
	target_name text;
begin
	select array_agg(oid order by rolname), array_agg(rolname::text order by rolname)
	into legacy_oids, legacy_names
	from pg_roles
	where (
		rolname like 'carr\_%' escape '\'
		or rolname in (
			'app_reader',
			'app_writer',
			'app_exporter_local',
			'dot_reader',
			'token_roles'
		)
	)
	and not rolsuper
	and rolname not like 'pg\_%' escape '\'
	and rolname not like 'neon\_%' escape '\'
	and rolname <> all (protected_roles);

	if legacy_oids is null or cardinality(legacy_oids) = 0 then
		return;
	end if;

	-- Assert zero objects in next, next_partner, or doctorcre_auth are owned by any legacy role.
	with protected_ns as (
		select oid, nspname, nspowner
		from pg_namespace
		where nspname in ('next', 'next_partner', 'doctorcre_auth')
	),
	protected_owners as (
		select nspowner as owner_oid, format('schema %I', nspname) as obj_desc from protected_ns
		union all
		select c.relowner, format('relation %I.%I', ns.nspname, c.relname)
		from pg_class c join protected_ns ns on ns.oid = c.relnamespace
		union all
		select p.proowner, format('routine %I.%I(%s)', ns.nspname, p.proname, pg_get_function_identity_arguments(p.oid))
		from pg_proc p join protected_ns ns on ns.oid = p.pronamespace
		union all
		select t.typowner, format('type %I.%I', ns.nspname, t.typname)
		from pg_type t join protected_ns ns on ns.oid = t.typnamespace
		union all
		select o.oprowner, format('operator %I.%s', ns.nspname, o.oprname)
		from pg_operator o join protected_ns ns on ns.oid = o.oprnamespace
		union all
		select o.opcowner, format('opclass %I.%I', ns.nspname, o.opcname)
		from pg_opclass o join protected_ns ns on ns.oid = o.opcnamespace
		union all
		select o.opfowner, format('opfamily %I.%I', ns.nspname, o.opfname)
		from pg_opfamily o join protected_ns ns on ns.oid = o.opfnamespace
		union all
		select o.collowner, format('collation %I.%I', ns.nspname, o.collname)
		from pg_collation o join protected_ns ns on ns.oid = o.collnamespace
		union all
		select o.conowner, format('conversion %I.%I', ns.nspname, o.conname)
		from pg_conversion o join protected_ns ns on ns.oid = o.connamespace
		union all
		select o.cfgowner, format('text search configuration %I.%I', ns.nspname, o.cfgname)
		from pg_ts_config o join protected_ns ns on ns.oid = o.cfgnamespace
		union all
		select o.dictowner, format('text search dictionary %I.%I', ns.nspname, o.dictname)
		from pg_ts_dict o join protected_ns ns on ns.oid = o.dictnamespace
		union all
		select o.stxowner, format('statistics %I.%I', ns.nspname, o.stxname)
		from pg_statistic_ext o join protected_ns ns on ns.oid = o.stxnamespace
	)
	select pg_get_userbyid(owner_oid) as role_name, obj_desc
	into owned
	from protected_owners
	where owner_oid = any (legacy_oids)
	limit 1;

	if found then
		raise exception 'Refusing to drop legacy role %: owns protected object %',
			owned.role_name, owned.obj_desc;
	end if;

	-- Assert zero RLS policies in protected schemas reference any legacy role.
	select pg_get_userbyid(pol_role) as role_name,
		format('policy %I on %I.%I', pol.polname, n.nspname, c.relname) as obj_desc
	into owned
	from pg_policy pol
	join pg_class c on c.oid = pol.polrelid
	join pg_namespace n on n.oid = c.relnamespace
	cross join lateral unnest(pol.polroles) as pol_role
	where n.nspname in ('next', 'next_partner', 'doctorcre_auth')
		and pol_role = any (legacy_oids)
	limit 1;

	if found then
		raise exception 'Refusing to drop legacy role %: referenced by protected %',
			owned.role_name, owned.obj_desc;
	end if;

	-- Revoke pg_default_acl entries across all schemas (and global defaclnamespace = 0)
	-- where either defaclrole or grantee is a retired legacy role.
	for r in
		select distinct
			d.defaclrole,
			pg_get_userbyid(d.defaclrole) as grantor_role,
			n.nspname,
			d.defaclobjtype,
			a.grantee,
			case when a.grantee = 0 then null else pg_get_userbyid(a.grantee) end as grantee_role
		from pg_default_acl d
		left join pg_namespace n on n.oid = d.defaclnamespace
		cross join lateral aclexplode(d.defaclacl) a
		where d.defaclrole = any (legacy_oids)
			or a.grantee = any (legacy_oids)
		order by grantor_role, n.nspname nulls first, d.defaclobjtype, grantee_role nulls first
	loop
		obj_clause := case r.defaclobjtype
			when 'r' then 'tables'
			when 'S' then 'sequences'
			when 'f' then 'functions'
			when 'T' then 'types'
			when 'n' then 'schemas'
			else null
		end;
		if obj_clause is null then
			continue;
		end if;
		if r.defaclrole = any (legacy_oids) and not pg_has_role(current_user, r.defaclrole, 'SET') then
			execute format('grant %I to %I', r.grantor_role, current_user);
		end if;
		schema_clause := case when r.nspname is null then '' else format(' in schema %I', r.nspname) end;
		grantee_clause := case when r.grantee = 0 then 'public' else format('%I', r.grantee_role) end;
		execute format(
			'alter default privileges for role %I%s revoke all on %s from %s',
			r.grantor_role,
			schema_clause,
			obj_clause,
			grantee_clause
		);
	end loop;

	-- Revoke database privileges held by legacy roles on the current database.
	for r in
		select distinct pg_get_userbyid(a.grantee) as grantee
		from pg_database db
		cross join lateral aclexplode(db.datacl) a
		where db.datname = current_database()
			and db.datacl is not null
			and a.grantee = any (legacy_oids)
		order by grantee
	loop
		execute format('revoke all on database %I from %I', current_database(), r.grantee);
	end loop;

	-- Revoke schema privileges held by legacy roles.
	for r in
		select distinct n.nspname, pg_get_userbyid(a.grantee) as grantee
		from pg_namespace n
		cross join lateral aclexplode(n.nspacl) a
		where n.nspacl is not null
			and pg_get_userbyid(n.nspowner) <> 'cloud_admin'
			and pg_get_userbyid(n.nspowner) not like 'neon\_%' escape '\'
			and a.grantee = any (legacy_oids)
		order by n.nspname, grantee
	loop
		execute format('revoke all on schema %I from %I', r.nspname, r.grantee);
	end loop;

	-- Revoke table/view/matview/foreign-table (and column) and sequence privileges held by legacy roles.
	for r in
		select distinct
			n.nspname,
			c.relname,
			c.relkind,
			pg_get_userbyid(a.grantee) as grantee
		from pg_class c
		join pg_namespace n on n.oid = c.relnamespace
		cross join lateral (
			select grantee from aclexplode(c.relacl)
			union
			select aa.grantee
			from pg_attribute att
			cross join lateral aclexplode(att.attacl) aa
			where att.attrelid = c.oid and att.attacl is not null
		) a
		where c.relkind in ('r', 'p', 'f', 'v', 'm', 'S')
			and pg_get_userbyid(c.relowner) <> 'cloud_admin'
			and pg_get_userbyid(c.relowner) not like 'neon\_%' escape '\'
			and pg_get_userbyid(c.relowner) not like 'pg\_%' escape '\'
			and a.grantee = any (legacy_oids)
		order by n.nspname, c.relname, grantee
	loop
		if r.relkind = 'S' then
			execute format('revoke all on sequence %I.%I from %I', r.nspname, r.relname, r.grantee);
		else
			execute format('revoke all on table %I.%I from %I', r.nspname, r.relname, r.grantee);
		end if;
	end loop;

	-- Revoke routine privileges held by legacy roles.
	for r in
		select distinct
			n.nspname,
			p.proname,
			p.prokind,
			pg_get_function_identity_arguments(p.oid) as identity_args,
			pg_get_userbyid(a.grantee) as grantee
		from pg_proc p
		join pg_namespace n on n.oid = p.pronamespace
		cross join lateral aclexplode(p.proacl) a
		where p.proacl is not null
			and pg_get_userbyid(p.proowner) <> 'cloud_admin'
			and pg_get_userbyid(p.proowner) not like 'neon\_%' escape '\'
			and pg_get_userbyid(p.proowner) not like 'pg\_%' escape '\'
			and a.grantee = any (legacy_oids)
		order by n.nspname, p.proname, grantee
	loop
		if r.prokind = 'p' then
			execute format('revoke all on procedure %I.%I(%s) from %I', r.nspname, r.proname, r.identity_args, r.grantee);
		elsif r.prokind = 'a' then
			execute format('revoke all on aggregate %I.%I(%s) from %I', r.nspname, r.proname, r.identity_args, r.grantee);
		else
			execute format('revoke all on function %I.%I(%s) from %I', r.nspname, r.proname, r.identity_args, r.grantee);
		end if;
	end loop;

	-- Revoke type privileges held by legacy roles.
	for r in
		select distinct n.nspname, t.typname, pg_get_userbyid(a.grantee) as grantee
		from pg_type t
		join pg_namespace n on n.oid = t.typnamespace
		cross join lateral aclexplode(t.typacl) a
		where t.typacl is not null
			and pg_get_userbyid(t.typowner) <> 'cloud_admin'
			and pg_get_userbyid(t.typowner) not like 'neon\_%' escape '\'
			and pg_get_userbyid(t.typowner) not like 'pg\_%' escape '\'
			and a.grantee = any (legacy_oids)
		order by n.nspname, t.typname, grantee
	loop
		execute format('revoke all on type %I.%I from %I', r.nspname, r.typname, r.grantee);
	end loop;

	-- Revoke language privileges held by legacy roles.
	for r in
		select distinct l.lanname, pg_get_userbyid(a.grantee) as grantee
		from pg_language l
		cross join lateral aclexplode(l.lanacl) a
		where l.lanacl is not null
			and pg_get_userbyid(l.lanowner) <> 'cloud_admin'
			and pg_get_userbyid(l.lanowner) not like 'neon\_%' escape '\'
			and a.grantee = any (legacy_oids)
		order by l.lanname, grantee
	loop
		execute format('revoke all on language %I from %I', r.lanname, r.grantee);
	end loop;

	-- Revoke role memberships granted BY a legacy role between two other roles,
	-- plus memberships between legacy roles (keeping current_user's ADMIN OPTION
	-- intact until DROP ROLE executes).
	for r in
		select distinct
			pg_get_userbyid(m.roleid) as parent_role,
			pg_get_userbyid(m.member) as member_role,
			pg_get_userbyid(m.grantor) as grantor_role,
			m.grantor = any (legacy_oids) as legacy_grantor
		from pg_auth_members m
		where (
			m.grantor = any (legacy_oids)
			and m.roleid <> all (legacy_oids)
			and m.member <> all (legacy_oids)
		) or (
			m.roleid = any (legacy_oids)
			and m.member = any (legacy_oids)
		)
		order by parent_role, member_role
	loop
		if r.legacy_grantor then
			execute format('revoke %I from %I granted by %I', r.parent_role, r.member_role, r.grantor_role);
		else
			execute format('revoke %I from %I', r.parent_role, r.member_role);
		end if;
	end loop;

	foreach target_name in array legacy_names loop
		execute format('drop role %I', target_name);
	end loop;
end $$;

commit;
