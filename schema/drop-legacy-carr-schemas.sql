-- Drop archived legacy CARR schemas, non-extension public objects, legacy
-- next.copy_* migration helpers, and retired roles (Owner Ruling 9 / #3889).
-- Safe to run repeatedly under a non-superuser CREATEROLE owner (neondb_owner).
begin;
set local lock_timeout = '5s';

-- 1. Drop the 12 explicit retired legacy next.copy_* migration helper functions
--    matching exact argument signatures, without CASCADE.
do $$
declare
	drop_list text;
begin
	with retired(proname, argtypes) as (
		values
			('copy_action_end', ''),
			('copy_activity_event', ''),
			('copy_activity_link', ''),
			('copy_attribution', 'text, uuid, uuid, text'),
			('copy_automation_note_step', 'text, uuid'),
			('copy_capture_summary', 'uuid, boolean'),
			('copy_email_mailboxes', ''),
			('copy_event_attribution', 'uuid, uuid'),
			('copy_next_step_event', ''),
			('copy_note_text', 'text, boolean'),
			('copy_outside_id', 'text, text'),
			('copy_unspecified_market', 'text')
	)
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
	join retired r
		on r.proname = p.proname
		and r.argtypes = oidvectortypes(p.proargtypes)
	where n.nspname = 'next'
		and p.prokind = 'f'
		and pg_get_userbyid(p.proowner) <> 'cloud_admin'
		and pg_get_userbyid(p.proowner) not like 'neon\_%' escape '\'
		and not exists (
			select 1
			from pg_depend d
			where d.classid = 'pg_proc'::regclass
				and d.objid = p.oid
				and d.deptype = 'e'
		);

	-- Dropping all 12 in one statement resolves internal
	-- copy_attribution -> copy_event_attribution dependencies without CASCADE.
	if drop_list is not null then
		execute 'drop function ' || drop_list;
	end if;
end $$;

-- 2. Snapshot all protected active objects (next, next_partner, doctorcre_auth),
--    installed extensions + extension members, and platform-owned public objects
--    before any cascading drops run.
create temp table _drop_carr_protected_classes on commit drop as
select c.oid, pg_describe_object('pg_class'::regclass, c.oid, 0) as obj_desc
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname in ('next', 'next_partner', 'doctorcre_auth');

create temp table _drop_carr_protected_procs on commit drop as
select p.oid, pg_describe_object('pg_proc'::regclass, p.oid, 0) as obj_desc
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('next', 'next_partner', 'doctorcre_auth');

create temp table _drop_carr_protected_types on commit drop as
select t.oid, pg_describe_object('pg_type'::regclass, t.oid, 0) as obj_desc
from pg_type t
join pg_namespace n on n.oid = t.typnamespace
where n.nspname in ('next', 'next_partner', 'doctorcre_auth');

create temp table _drop_carr_protected_triggers on commit drop as
select tg.oid, pg_describe_object('pg_trigger'::regclass, tg.oid, 0) as obj_desc
from pg_trigger tg
join pg_class c on c.oid = tg.tgrelid
join pg_namespace n on n.oid = c.relnamespace
where n.nspname in ('next', 'next_partner', 'doctorcre_auth');

create temp table _drop_carr_extensions on commit drop as
select e.oid, e.extname
from pg_extension e;

create temp table _drop_carr_ext_members on commit drop as
select distinct
	d.classid,
	d.objid,
	d.refobjid,
	pg_describe_object(d.classid, d.objid, 0) as obj_desc
from pg_depend d
where d.deptype = 'e';

create temp table _drop_carr_platform_public_classes on commit drop as
select c.oid, pg_describe_object('pg_class'::regclass, c.oid, 0) as obj_desc
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
	and (
		pg_get_userbyid(c.relowner) = 'cloud_admin'
		or pg_get_userbyid(c.relowner) like 'neon\_%' escape '\'
		or pg_get_userbyid(c.relowner) like 'pg\_%' escape '\'
	);

create temp table _drop_carr_platform_public_procs on commit drop as
select p.oid, pg_describe_object('pg_proc'::regclass, p.oid, 0) as obj_desc
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
	and (
		pg_get_userbyid(p.proowner) = 'cloud_admin'
		or pg_get_userbyid(p.proowner) like 'neon\_%' escape '\'
		or pg_get_userbyid(p.proowner) like 'pg\_%' escape '\'
	);

create temp table _drop_carr_platform_public_types on commit drop as
select t.oid, pg_describe_object('pg_type'::regclass, t.oid, 0) as obj_desc
from pg_type t
join pg_namespace n on n.oid = t.typnamespace
where n.nspname = 'public'
	and (
		pg_get_userbyid(t.typowner) = 'cloud_admin'
		or pg_get_userbyid(t.typowner) like 'neon\_%' escape '\'
		or pg_get_userbyid(t.typowner) like 'pg\_%' escape '\'
	);

create temp table _drop_carr_protected_attrdefs on commit drop as
select
	ad.oid,
	ad.adrelid,
	ad.adnum,
	pg_describe_object('pg_attrdef'::regclass, ad.oid, 0) as obj_desc
from pg_attrdef ad
where ad.adrelid in (
	select oid from pg_temp._drop_carr_protected_classes
	union all
	select oid from pg_temp._drop_carr_platform_public_classes
);

create temp table _drop_carr_protected_constraints on commit drop as
select
	con.oid,
	con.conrelid,
	con.contypid,
	pg_describe_object('pg_constraint'::regclass, con.oid, 0) as obj_desc
from pg_constraint con
where (
	con.conrelid <> 0
	and con.conrelid in (
		select oid from pg_temp._drop_carr_protected_classes
		union all
		select oid from pg_temp._drop_carr_platform_public_classes
	)
) or (
	con.contypid <> 0
	and con.contypid in (
		select oid from pg_temp._drop_carr_protected_types
		union all
		select oid from pg_temp._drop_carr_platform_public_types
	)
);

-- Pre-cleaned quoted routine bodies for all active protected routines and
-- non-extension platform-owned public routines.
create temp table _drop_carr_protected_bodies on commit drop as
select
	pg_describe_object('pg_proc'::regclass, p.oid, 0) as routine_desc,
	regexp_replace(
		regexp_replace(p.prosrc, '/\*.*?\*/', ' ', 'g'),
		'--[^\n]*',
		' ',
		'g'
	) as cleaned_src
from pg_proc p
where (
	p.oid in (select oid from pg_temp._drop_carr_protected_procs)
	or (
		p.oid in (select oid from pg_temp._drop_carr_platform_public_procs)
		and not exists (
			select 1
			from pg_depend d
			where d.classid = 'pg_proc'::regclass
				and d.objid = p.oid
				and d.deptype = 'e'
		)
	)
)
	and p.prosrc is not null
	and p.prosrc <> '';

-- Capture all legacy non-extension, non-platform public target names before
-- DROP SCHEMA ops CASCADE can cascade-remove ops-backed bridge views in public.
create temp table _drop_carr_legacy_public_names on commit drop as
with public_ns as (
	select oid from pg_namespace where nspname = 'public'
)
select lower(c.relname) as obj_name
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
union
select lower(p.proname)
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
union
select lower(t.typname)
from pg_type t
join public_ns ns on ns.oid = t.typnamespace
where pg_get_userbyid(t.typowner) <> 'cloud_admin'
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
	);

-- Indexed directed cascade-propagation edges built from pg_depend + view rules.
-- Forward edges follow normal/auto/internal/extension dependents; reverse
-- internal and ON SELECT rewrite edges model PostgreSQL's owning-object drop.
create temp table _drop_carr_dep_edges (
	src_classid oid not null,
	src_objid oid not null,
	dst_classid oid not null,
	dst_objid oid not null,
	primary key (src_classid, src_objid, dst_classid, dst_objid)
) on commit drop;

-- 3. Refuse if any extension resides in ops, if any protected/platform/extension
--    object transitively depends on ops, or if any active routine body references
--    an ops object, then drop ops.
do $$
declare
	ext record;
	dep record;
	body_ref record;
begin
	if to_regnamespace('ops') is null then
		return;
	end if;

	select e.extname
	into ext
	from pg_extension e
	where e.extnamespace = to_regnamespace('ops')
	limit 1;

	if found then
		raise exception 'Refusing to drop schema ops: extension % is installed in schema ops',
			ext.extname;
	end if;

	truncate pg_temp._drop_carr_dep_edges;
	insert into pg_temp._drop_carr_dep_edges (src_classid, src_objid, dst_classid, dst_objid)
	select d.refclassid, d.refobjid, d.classid, d.objid
	from pg_depend d
	where d.deptype in ('n', 'a', 'i', 'e')
	union
	select d.classid, d.objid, d.refclassid, d.refobjid
	from pg_depend d
	where d.deptype = 'i'
		and d.refclassid not in ('pg_namespace'::regclass, 'pg_extension'::regclass)
	union
	select 'pg_rewrite'::regclass, r.oid, 'pg_class'::regclass, r.ev_class
	from pg_rewrite r
	where r.ev_type = '1';

	with recursive protected_ns as (
		select oid
		from pg_namespace
		where nspname in ('next', 'next_partner', 'doctorcre_auth')
	),
	guarded_objs as (
		select 'pg_class'::regclass as classid, oid as objid from pg_temp._drop_carr_protected_classes
		union all
		select 'pg_proc'::regclass, oid from pg_temp._drop_carr_protected_procs
		union all
		select 'pg_type'::regclass, oid from pg_temp._drop_carr_protected_types
		union all
		select 'pg_trigger'::regclass, oid from pg_temp._drop_carr_protected_triggers
		union all
		select 'pg_rewrite'::regclass, r.oid
		from pg_rewrite r
		join pg_class c on c.oid = r.ev_class
		join protected_ns ns on ns.oid = c.relnamespace
		union all
		select 'pg_constraint'::regclass, oid from pg_temp._drop_carr_protected_constraints
		union all
		select 'pg_attrdef'::regclass, oid from pg_temp._drop_carr_protected_attrdefs
		union all
		select 'pg_policy'::regclass, pol.oid
		from pg_policy pol
		join pg_class c on c.oid = pol.polrelid
		join protected_ns ns on ns.oid = c.relnamespace
		union all
		select 'pg_statistic_ext'::regclass, stx.oid
		from pg_statistic_ext stx join protected_ns ns on ns.oid = stx.stxnamespace
		union all
		select 'pg_extension'::regclass, oid from pg_temp._drop_carr_extensions
		union all
		select classid, objid from pg_temp._drop_carr_ext_members
		union all
		select 'pg_class'::regclass, oid from pg_temp._drop_carr_platform_public_classes
		union all
		select 'pg_rewrite'::regclass, r.oid
		from pg_rewrite r
		join pg_temp._drop_carr_platform_public_classes pc on pc.oid = r.ev_class
		union all
		select 'pg_proc'::regclass, oid from pg_temp._drop_carr_platform_public_procs
		union all
		select 'pg_type'::regclass, oid from pg_temp._drop_carr_platform_public_types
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
	),
	cascade_closure(classid, objid) as (
		select classid, objid from ops_objs
		union
		select e.dst_classid, e.dst_objid
		from cascade_closure cc
		join pg_temp._drop_carr_dep_edges e
			on e.src_classid = cc.classid
			and e.src_objid = cc.objid
	)
	select pg_describe_object(g.classid, g.objid, 0) as dependent_obj
	into dep
	from cascade_closure cc
	join guarded_objs g on g.classid = cc.classid and g.objid = cc.objid
	limit 1;

	if found then
		raise exception 'Refusing to drop schema ops: protected object % transitively depends on ops',
			dep.dependent_obj;
	end if;

	-- Scan quoted SQL/PLpgSQL protected routine bodies for references to ops objects.
	with ops_names as (
		select lower(c.relname) as obj_name
		from pg_class c
		join pg_namespace n on n.oid = c.relnamespace
		where n.nspname = 'ops'
		union
		select lower(p.proname)
		from pg_proc p
		join pg_namespace n on n.oid = p.pronamespace
		where n.nspname = 'ops'
		union
		select lower(t.typname)
		from pg_type t
		join pg_namespace n on n.oid = t.typnamespace
		where n.nspname = 'ops'
	)
	select
		ab.routine_desc,
		coalesce(m[1], m[2]) as target_name
	into body_ref
	from pg_temp._drop_carr_protected_bodies ab
	cross join lateral regexp_matches(
		ab.cleaned_src,
		'(?:^|[^a-z0-9_$"])(?:"ops"|ops)\s*\.\s*(?:"([^"]+)"|([a-z_][a-z0-9_$]*))',
		'gi'
	) as m
	join ops_names on ops_names.obj_name = lower(coalesce(m[1], m[2]))
	limit 1;

	if found then
		raise exception 'Refusing to drop schema ops: protected routine % references ops.% in its body',
			body_ref.routine_desc, body_ref.target_name;
	end if;
end $$;

-- Scan quoted SQL/PLpgSQL protected routine bodies against all pre-drop legacy
-- public target names BEFORE DROP SCHEMA ops CASCADE runs.
do $$
declare
	body_ref record;
begin
	select
		ab.routine_desc,
		coalesce(m[1], m[2]) as target_name
	into body_ref
	from pg_temp._drop_carr_protected_bodies ab
	cross join lateral regexp_matches(
		ab.cleaned_src,
		'(?:^|[^a-z0-9_$"])(?:"public"|public)\s*\.\s*(?:"([^"]+)"|([a-z_][a-z0-9_$]*))',
		'gi'
	) as m
	join pg_temp._drop_carr_legacy_public_names pdn on pdn.obj_name = lower(coalesce(m[1], m[2]))
	limit 1;

	if found then
		raise exception 'Refusing to drop public objects: protected routine % references public.% in its body',
			body_ref.routine_desc, body_ref.target_name;
	end if;
end $$;

drop schema if exists ops cascade;

-- 4. Refuse if any protected/platform/extension object transitively depends on a
--    non-extension public user object, or if an active routine body references one,
--    then drop all non-extension, non-platform user objects in public.
do $$
declare
	dep record;
	obj record;
begin
	truncate pg_temp._drop_carr_dep_edges;
	insert into pg_temp._drop_carr_dep_edges (src_classid, src_objid, dst_classid, dst_objid)
	select d.refclassid, d.refobjid, d.classid, d.objid
	from pg_depend d
	where d.deptype in ('n', 'a', 'i', 'e')
	union
	select d.classid, d.objid, d.refclassid, d.refobjid
	from pg_depend d
	where d.deptype = 'i'
		and d.refclassid not in ('pg_namespace'::regclass, 'pg_extension'::regclass)
	union
	select 'pg_rewrite'::regclass, r.oid, 'pg_class'::regclass, r.ev_class
	from pg_rewrite r
	where r.ev_type = '1';

	with recursive protected_ns as (
		select oid
		from pg_namespace
		where nspname in ('next', 'next_partner', 'doctorcre_auth')
	),
	guarded_objs as (
		select 'pg_class'::regclass as classid, oid as objid from pg_temp._drop_carr_protected_classes
		union all
		select 'pg_proc'::regclass, oid from pg_temp._drop_carr_protected_procs
		union all
		select 'pg_type'::regclass, oid from pg_temp._drop_carr_protected_types
		union all
		select 'pg_trigger'::regclass, oid from pg_temp._drop_carr_protected_triggers
		union all
		select 'pg_rewrite'::regclass, r.oid
		from pg_rewrite r
		join pg_class c on c.oid = r.ev_class
		join protected_ns ns on ns.oid = c.relnamespace
		union all
		select 'pg_constraint'::regclass, oid from pg_temp._drop_carr_protected_constraints
		union all
		select 'pg_attrdef'::regclass, oid from pg_temp._drop_carr_protected_attrdefs
		union all
		select 'pg_policy'::regclass, pol.oid
		from pg_policy pol
		join pg_class c on c.oid = pol.polrelid
		join protected_ns ns on ns.oid = c.relnamespace
		union all
		select 'pg_statistic_ext'::regclass, stx.oid
		from pg_statistic_ext stx join protected_ns ns on ns.oid = stx.stxnamespace
		union all
		select 'pg_extension'::regclass, oid from pg_temp._drop_carr_extensions
		union all
		select classid, objid from pg_temp._drop_carr_ext_members
		union all
		select 'pg_class'::regclass, oid from pg_temp._drop_carr_platform_public_classes
		union all
		select 'pg_rewrite'::regclass, r.oid
		from pg_rewrite r
		join pg_temp._drop_carr_platform_public_classes pc on pc.oid = r.ev_class
		union all
		select 'pg_proc'::regclass, oid from pg_temp._drop_carr_platform_public_procs
		union all
		select 'pg_type'::regclass, oid from pg_temp._drop_carr_platform_public_types
	),
	public_ns as (
		select oid from pg_namespace where nspname = 'public'
	),
	public_drop_targets as (
		select 'pg_class'::regclass as classid, c.oid as objid, c.relname::text as obj_name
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
		select 'pg_proc'::regclass, p.oid, p.proname::text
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
		select 'pg_type'::regclass, t.oid, t.typname::text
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
	),
	cascade_closure(classid, objid) as (
		select classid, objid from public_drop_targets
		union
		select e.dst_classid, e.dst_objid
		from cascade_closure cc
		join pg_temp._drop_carr_dep_edges e
			on e.src_classid = cc.classid
			and e.src_objid = cc.objid
	)
	select pg_describe_object(g.classid, g.objid, 0) as dependent_obj
	into dep
	from cascade_closure cc
	join guarded_objs g on g.classid = cc.classid and g.objid = cc.objid
	limit 1;

	if found then
		raise exception 'Refusing to drop public objects: protected object % transitively depends on a legacy public object',
			dep.dependent_obj;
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

-- 5. Revoke legacy CREATE and object/default privileges on schema public.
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
end $$;

-- 6. Safely retire ONLY allowlisted legacy roles after verifying zero ownership
--    or policy references in protected schemas.
do $$
declare
	protected_roles constant text[] := array[
		'cloud_admin',
		'token_roles', -- Neon platform system role; neondb_owner lacks ADMIN OPTION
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
			'dot_reader'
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

-- 7. Post-drop & post-retirement verification gate before COMMIT:
--    100% of snapshotted active objects, installed extensions, extension members,
--    and platform-owned public objects must still exist, and every active
--    DoctorCRE role must retain effective USAGE on schema public.
do $$
declare
	missing record;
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
		'doctorcre_backup',
		'neondb_owner'
	];
	missing_role text;
begin
	select s.obj_desc into missing
	from pg_temp._drop_carr_protected_classes s
	where not exists (select 1 from pg_class c where c.oid = s.oid)
	limit 1;
	if found then
		raise exception 'Refusing to commit: protected relation % was dropped by cascade',
			missing.obj_desc;
	end if;

	select s.obj_desc into missing
	from pg_temp._drop_carr_protected_procs s
	where not exists (select 1 from pg_proc p where p.oid = s.oid)
	limit 1;
	if found then
		raise exception 'Refusing to commit: protected routine % was dropped by cascade',
			missing.obj_desc;
	end if;

	select s.obj_desc into missing
	from pg_temp._drop_carr_protected_types s
	where not exists (select 1 from pg_type t where t.oid = s.oid)
	limit 1;
	if found then
		raise exception 'Refusing to commit: protected type % was dropped by cascade',
			missing.obj_desc;
	end if;

	select s.obj_desc into missing
	from pg_temp._drop_carr_protected_triggers s
	where not exists (select 1 from pg_trigger tg where tg.oid = s.oid)
	limit 1;
	if found then
		raise exception 'Refusing to commit: protected trigger % was dropped by cascade',
			missing.obj_desc;
	end if;

	select s.extname as obj_desc into missing
	from pg_temp._drop_carr_extensions s
	where not exists (select 1 from pg_extension e where e.oid = s.oid)
	limit 1;
	if found then
		raise exception 'Refusing to commit: extension % was dropped by cascade',
			missing.obj_desc;
	end if;

	select s.obj_desc into missing
	from pg_temp._drop_carr_ext_members s
	where not exists (
		select 1 from pg_depend d
		where d.classid = s.classid
			and d.objid = s.objid
			and d.refobjid = s.refobjid
			and d.deptype = 'e'
	)
	limit 1;
	if found then
		raise exception 'Refusing to commit: extension member % was dropped by cascade',
			missing.obj_desc;
	end if;

	select s.obj_desc into missing
	from pg_temp._drop_carr_platform_public_classes s
	where not exists (select 1 from pg_class c where c.oid = s.oid)
	limit 1;
	if found then
		raise exception 'Refusing to commit: platform public relation % was dropped by cascade',
			missing.obj_desc;
	end if;

	select s.obj_desc into missing
	from pg_temp._drop_carr_platform_public_procs s
	where not exists (select 1 from pg_proc p where p.oid = s.oid)
	limit 1;
	if found then
		raise exception 'Refusing to commit: platform public routine % was dropped by cascade',
			missing.obj_desc;
	end if;

	select s.obj_desc into missing
	from pg_temp._drop_carr_platform_public_types s
	where not exists (select 1 from pg_type t where t.oid = s.oid)
	limit 1;
	if found then
		raise exception 'Refusing to commit: platform public type % was dropped by cascade',
			missing.obj_desc;
	end if;

	select s.obj_desc into missing
	from pg_temp._drop_carr_protected_attrdefs s
	where not exists (
		select 1
		from pg_attrdef ad
		where ad.oid = s.oid
			and ad.adrelid = s.adrelid
			and ad.adnum = s.adnum
	)
	limit 1;
	if found then
		raise exception 'Refusing to commit: protected column default % was dropped by cascade',
			missing.obj_desc;
	end if;

	select s.obj_desc into missing
	from pg_temp._drop_carr_protected_constraints s
	where not exists (
		select 1
		from pg_constraint con
		where con.oid = s.oid
			and con.conrelid = s.conrelid
			and con.contypid = s.contypid
	)
	limit 1;
	if found then
		raise exception 'Refusing to commit: protected constraint % was dropped by cascade',
			missing.obj_desc;
	end if;

	select rolname into missing_role
	from pg_roles
	where rolname = any (active_roles)
		and not has_schema_privilege(rolname, 'public', 'USAGE')
	order by rolname
	limit 1;
	if found then
		raise exception 'Refusing to commit: active role % lacks USAGE on schema public after retiring legacy roles',
			missing_role;
	end if;
end $$;

commit;
