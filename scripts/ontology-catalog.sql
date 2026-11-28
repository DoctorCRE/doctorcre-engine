with relations as (
	select c.*, n.nspname, n.nspname || '.' || c.relname as object
	from pg_class c join pg_namespace n on n.oid = c.relnamespace
	where n.nspname in ('next', 'next_partner') and c.relkind in ('r', 'p', 'v', 'm')
		and not exists (select from pg_depend d
			where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
), tables as (
	select * from relations where nspname = 'next' and relkind in ('r', 'p')
), columns as (
	select c.object, a.attrelid, a.attnum, a.attname, a.attnotnull, a.attacl, a.attgenerated, a.attidentity,
		format_type(a.atttypid, a.atttypmod) as value_type,
		pg_get_expr(ad.adbin, ad.adrelid) as expression
	from relations c join pg_attribute a on a.attrelid = c.oid
	left join pg_attrdef ad on (ad.adrelid, ad.adnum) = (a.attrelid, a.attnum)
	where a.attnum > 0 and not a.attisdropped
), domains as (
	select t.oid, n.nspname || '.' || t.typname as object
	from pg_type t join pg_namespace n on n.oid = t.typnamespace
	where n.nspname = 'next' and t.typtype = 'd'
		and not exists (select from pg_depend d
			where d.classid = 'pg_type'::regclass and d.objid = t.oid and d.deptype = 'e')
), routines as (
	select p.oid, n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as object,
		p.proowner, p.proacl, p.prosecdef, n.oid as namespace
	from pg_proc p join pg_namespace n on n.oid = p.pronamespace
	where n.nspname in ('next', 'next_partner')
		and not exists (select from pg_depend d
			where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
), product_roles as (
	select oid, rolname::text as name from pg_roles where rolname in ('engine', 'engine_reader')
	union all select 0, 'public'
), objects(kind, object, name, binding) as (
	select 'table', t.object, '', jsonb_build_object('identity', coalesce((
		select jsonb_agg(a.attname order by k.position)
		from pg_index i cross join lateral unnest(i.indkey) with ordinality k(attnum, position)
		join columns a on a.attrelid = t.oid and a.attnum = k.attnum
		where i.indrelid = t.oid and i.indisprimary and k.position <= i.indnkeyatts
	), '[]'))
	from tables t
	union all
	select 'column', a.object, a.attname, jsonb_build_object('type', a.value_type, 'required', a.attnotnull)
	from columns a join tables t on t.oid = a.attrelid
	union all
	select 'required', a.object, a.attname, jsonb_build_object('column', a.attname)
	from columns a join tables t on t.oid = a.attrelid where a.attnotnull
	union all
	select 'generated', a.object, a.attname, jsonb_build_object('column', a.attname,
		'storage', a.attgenerated, 'expression', a.expression)
	from columns a join tables t on t.oid = a.attrelid where a.attgenerated <> ''
	union all
	select 'generated_identity', a.object, a.attname, jsonb_build_object('column', a.attname, 'mode', a.attidentity)
	from columns a join tables t on t.oid = a.attrelid where a.attidentity <> ''
	union all
	select case when c.contype = 'f' then 'foreign_key' else 'constraint' end,
		coalesce(t.object, d.object), c.conname,
		jsonb_strip_nulls(jsonb_build_object('type', c.contype, 'definition', pg_get_constraintdef(c.oid),
			'target', target.object,
			'columns', (select jsonb_agg(a.attname order by k.position)
				from unnest(c.conkey) with ordinality k(attnum, position)
				join columns a on a.attrelid = t.oid and a.attnum = k.attnum),
			'minimum', case when c.contype = 'f' then (
				select case when bool_and(a.attnotnull) or c.confmatchtype = 'f' and bool_or(a.attnotnull) then 1 else 0 end
				from columns a where a.attrelid = t.oid and a.attnum = any(c.conkey)
			) end))
	from pg_constraint c left join tables t on t.oid = c.conrelid left join domains d on d.oid = c.contypid
	left join relations target on target.oid = c.confrelid
	where (t.oid is not null or d.oid is not null) and c.contype in ('c', 'f', 'p', 'u', 'x')
	union all
	select 'unique_index', t.object, index.relname, jsonb_build_object('definition', pg_get_indexdef(i.indexrelid))
	from pg_index i join relations t on t.oid = i.indrelid join pg_class index on index.oid = i.indexrelid
	where i.indisunique and not exists (select from pg_constraint c where c.conindid = i.indexrelid and c.conrelid = t.oid
		and c.contype in ('p', 'u', 'x'))
	union all
	select 'trigger', t.object, g.tgname, jsonb_build_object('definition', pg_get_triggerdef(g.oid), 'enabled', g.tgenabled)
	from pg_trigger g join relations t on t.oid = g.tgrelid where not g.tgisinternal
	union all
	select 'rule', t.object, r.rulename, jsonb_build_object('definition', pg_get_ruledef(r.oid), 'enabled', r.ev_enabled)
	from pg_rewrite r join relations t on t.oid = r.ev_class where r.rulename <> '_RETURN'
	union all
	select 'row_policy', t.object, p.polname, jsonb_strip_nulls(jsonb_build_object('command', p.polcmd,
		'permissive', p.polpermissive,
		'roles', (select jsonb_agg(case when role_id = 0 then 'public' else pg_get_userbyid(role_id) end
			order by case when role_id = 0 then 'public' else pg_get_userbyid(role_id) end) from unnest(p.polroles) role_id),
		'using', pg_get_expr(p.polqual, t.oid), 'check', pg_get_expr(p.polwithcheck, t.oid)))
	from pg_policy p join relations t on t.oid = p.polrelid
	union all
	select 'row_security', t.object, '', jsonb_build_object('enabled', t.relrowsecurity, 'forced', t.relforcerowsecurity)
	from relations t where t.relrowsecurity or t.relforcerowsecurity
	union all
	select 'table_privilege', t.object, r.name, jsonb_build_object('privileges', jsonb_agg(p.name order by p.name))
	from relations t cross join product_roles r
	cross join (values ('DELETE'), ('INSERT'), ('MAINTAIN'), ('REFERENCES'), ('SELECT'),
		('TRIGGER'), ('TRUNCATE'), ('UPDATE')) p(name)
	where case when r.oid = 0 then exists (
		select from aclexplode(coalesce(t.relacl, acldefault('r', t.relowner))) a
		where a.grantee = 0 and a.privilege_type = p.name
	) else has_schema_privilege(r.oid, t.relnamespace, 'usage')
		and has_table_privilege(r.oid, t.oid, p.name) end
	group by t.object, r.name
	union all
	select 'column_privilege', a.object, a.attname || ':' || r.name,
		jsonb_build_object('column', a.attname, 'role', r.name, 'privileges', jsonb_agg(p.name order by p.name))
	from columns a join relations t on t.oid = a.attrelid cross join product_roles r
	cross join (values ('INSERT'), ('REFERENCES'), ('SELECT'), ('UPDATE')) p(name)
	where case when r.oid = 0 then exists (
		select from aclexplode(a.attacl) acl where acl.grantee = 0 and acl.privilege_type = p.name
	) else has_schema_privilege(r.oid, t.relnamespace, 'usage')
		and has_column_privilege(r.oid, t.oid, a.attnum, p.name)
		and not has_table_privilege(r.oid, t.oid, p.name) end
	group by a.object, a.attname, r.name
	union all
	select 'function_privilege', p.object, r.name, jsonb_build_object('privilege', 'EXECUTE', 'security_definer', p.prosecdef)
	from routines p cross join product_roles r
	where case when r.oid = 0 then exists (
		select from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
		where a.grantee = 0 and a.privilege_type = 'EXECUTE'
	) else has_schema_privilege(r.oid, p.namespace, 'usage')
		and has_function_privilege(r.oid, p.oid, 'execute') end
)
select kind, object, name, binding from objects order by kind collate "C", object collate "C", name collate "C";
