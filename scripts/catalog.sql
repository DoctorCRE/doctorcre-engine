WITH namespaces AS (
  SELECT oid, nspname, nspowner FROM pg_namespace
  WHERE nspname IN (CASE WHEN $1 THEN 'next' ELSE 'public' END,
    CASE WHEN $1 THEN 'next_partner' ELSE 'ops' END)
), relations AS (
  SELECT c.oid, CASE WHEN $1 THEN format('%I.%I',n.nspname,c.relname)
    ELSE n.nspname || '.' || c.relname END AS name, c.relkind,
    c.relrowsecurity, c.relforcerowsecurity, c.relowner, c.reloptions, n.nspowner
  FROM pg_class c JOIN namespaces n ON n.oid=c.relnamespace
  WHERE c.relkind IN ('r','p','v','m','S')
    AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid='pg_class'::regclass
      AND d.objid=c.oid AND d.deptype='e')
)
SELECT name, jsonb_build_object(
  'kind', relkind, 'rls', relrowsecurity, 'force_rls', relforcerowsecurity,
  -- The disposable loader owns its schemas. Dedicated projection roles must match by name.
  'view_owner', CASE WHEN $1 AND relkind IN ('v','m') AND relowner<>nspowner
    THEN pg_get_userbyid(relowner) END,
  'columns', (SELECT jsonb_agg(jsonb_build_array(a.attname,
    format_type(a.atttypid,a.atttypmod), a.attnotnull, a.attidentity, a.attgenerated,
    pg_get_expr(d.adbin,d.adrelid), co.collname) ORDER BY a.attnum)
    FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
    LEFT JOIN pg_collation co ON co.oid=a.attcollation
    WHERE a.attrelid=r.oid AND a.attnum>0 AND NOT a.attisdropped),
  -- The legacy snapshot only carries triggers whose functions are in public.
  'constraints', (SELECT jsonb_agg(jsonb_build_array(conname,pg_get_constraintdef(c.oid)) ORDER BY conname)
    FROM pg_constraint c WHERE conrelid=r.oid AND ($1 OR contype<>'t' OR EXISTS (SELECT 1
      FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE t.tgconstraint=c.oid AND n.nspname='public'))),
  -- Foreign key trigger names contain local OIDs. Compare the enforcement actions instead.
  'foreign_key_triggers', CASE WHEN $1 THEN (
    SELECT jsonb_agg(jsonb_build_array(c.conname, t.tgfoid::regproc::text, t.tgenabled)
      ORDER BY c.conname, t.tgfoid::regproc::text, t.tgenabled)
    FROM pg_constraint c JOIN pg_trigger t ON t.tgconstraint=c.oid
    WHERE c.conrelid=r.oid AND c.contype='f' AND t.tgisinternal
  ) END,
  'indexes', (SELECT jsonb_agg(CASE WHEN $1 THEN jsonb_build_array(pg_get_indexdef(indexrelid),indisvalid)
    ELSE to_jsonb(pg_get_indexdef(indexrelid)) END ORDER BY indexrelid::regclass::text)
    FROM pg_index WHERE indrelid=r.oid),
  'triggers', (SELECT jsonb_agg(jsonb_build_array(pg_get_triggerdef(t.oid),tgenabled) ORDER BY tgname)
    FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE tgrelid=r.oid AND NOT tgisinternal AND ($1 OR n.nspname='public')),
  'policies', (SELECT jsonb_agg(jsonb_build_array(polname,polcmd,polpermissive,
    -- The fresh loader assigns owner-only policies to its local database owner.
    CASE WHEN $1 THEN to_jsonb(ARRAY(
      SELECT CASE
        WHEN roleid=0 THEN jsonb_build_array('public')
        WHEN roleid=r.relowner THEN jsonb_build_array('owner')
        ELSE jsonb_build_array('role',pg_get_userbyid(roleid))
      END FROM unnest(polroles) AS roleid ORDER BY 1
    )) ELSE (SELECT to_jsonb(array_agg(rolname ORDER BY rolname)) FROM pg_roles WHERE oid=ANY(polroles)) END,
    pg_get_expr(polqual,polrelid),pg_get_expr(polwithcheck,polrelid)) ORDER BY polname)
    FROM pg_policy WHERE polrelid=r.oid),
  'view', CASE WHEN relkind IN ('v','m') THEN pg_get_viewdef(r.oid) END,
  'view_options', CASE WHEN $1 AND relkind IN ('v','m')
    THEN ARRAY(SELECT option FROM unnest(r.reloptions) AS option ORDER BY option) END,
  'sequence', (SELECT jsonb_build_array(seqtypid::regtype::text,seqstart,seqincrement,
    seqmax,seqmin,seqcache,seqcycle) FROM pg_sequence WHERE seqrelid=r.oid)
)::text AS definition FROM relations r
UNION ALL
SELECT CASE WHEN $1 THEN format('%I.%I(%s)',n.nspname,p.proname,oidvectortypes(p.proargtypes))
  ELSE n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' END,
  CASE WHEN $1 THEN jsonb_build_array(pg_get_functiondef(p.oid),
    CASE WHEN p.prosecdef AND p.proowner<>n.nspowner THEN pg_get_userbyid(p.proowner) END)::text
    ELSE pg_get_functiondef(p.oid) END
FROM pg_proc p JOIN namespaces n ON n.oid=p.pronamespace
WHERE ($1 OR n.nspname='public') AND p.prokind IN ('f','p')
  AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid='pg_proc'::regclass
    AND d.objid=p.oid AND d.deptype='e')
UNION ALL
SELECT format('enum %I.%I',n.nspname,t.typname),
  (SELECT jsonb_agg(enumlabel ORDER BY enumsortorder) FROM pg_enum WHERE enumtypid=t.oid)::text
FROM pg_type t JOIN namespaces n ON n.oid=t.typnamespace
WHERE $1 AND t.typtype='e'
  AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid='pg_type'::regclass
    AND d.objid=t.oid AND d.deptype='e')
UNION ALL
SELECT format('domain %I.%I',n.nspname,t.typname), jsonb_build_object(
  'kind', 'domain', 'type', format_type(t.typbasetype,t.typtypmod),
  'collation', t.typcollation::regcollation::text, 'not_null', t.typnotnull,
  'default', pg_get_expr(t.typdefaultbin,0),
  'constraints', (SELECT jsonb_agg(jsonb_build_array(conname,pg_get_constraintdef(c.oid)) ORDER BY conname)
    FROM pg_constraint c WHERE contypid=t.oid)
)::text
FROM pg_type t JOIN namespaces n ON n.oid=t.typnamespace
WHERE $1 AND t.typtype='d'
  AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid='pg_type'::regclass
    AND d.objid=t.oid AND d.deptype='e')
ORDER BY name
