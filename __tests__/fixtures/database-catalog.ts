/** Runs one query and returns its rows. */
export type RunQuery = <Row>(text: string) => Promise<Row[]>

const USER_SCHEMA = `n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'`

/**
 * Everything a migration can define, one line for each thing: relations,
 * columns with their positions (dropped ones too), constraints, indexes,
 * enums, sequences, functions, triggers, extensions and comments. Two
 * databases that went through the same migrations give the same lines.
 */
const CATALOG = `
  SELECT 'schema' AS kind, n.nspname::text AS name, coalesce(n.nspacl::text, '') AS definition
  FROM pg_namespace n WHERE ${USER_SCHEMA}
  UNION ALL
  SELECT 'relation', n.nspname || '.' || c.relname,
    concat_ws(' ', c.relkind, c.relpersistence, c.relreplident, c.relrowsecurity, c.relispartition,
      c.reloptions::text, c.relacl::text,
      CASE WHEN c.relkind IN ('v', 'm') THEN pg_get_viewdef(c.oid) END)
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${USER_SCHEMA}
  UNION ALL
  SELECT 'column', n.nspname || '.' || c.relname || '.' || lpad(a.attnum::text, 4, '0'),
    concat_ws(' ', a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, a.attidentity,
      a.attgenerated, a.attisdropped, a.attstorage, l.collname, pg_get_expr(d.adbin, d.adrelid))
  FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
  LEFT JOIN pg_collation l ON l.oid = a.attcollation
  WHERE a.attnum > 0 AND ${USER_SCHEMA}
  UNION ALL
  SELECT 'constraint', n.nspname || '.' || c.relname || '.' || k.conname,
    concat_ws(' ', k.contype, k.condeferrable, k.condeferred, k.convalidated, pg_get_constraintdef(k.oid))
  FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE ${USER_SCHEMA}
  UNION ALL
  SELECT 'index', n.nspname || '.' || c.relname,
    concat_ws(' ', i.indisunique, i.indisprimary, i.indisvalid, i.indisready, pg_get_indexdef(i.indexrelid))
  FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE ${USER_SCHEMA}
  UNION ALL
  SELECT 'type', n.nspname || '.' || t.typname,
    concat_ws(' ', t.typtype, t.typnotnull, format_type(t.typbasetype, t.typtypmod),
      (SELECT string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid = t.oid))
  FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE t.typtype <> 'b' AND ${USER_SCHEMA}
  UNION ALL
  SELECT 'sequence', n.nspname || '.' || c.relname,
    concat_ws(' ', s.seqstart, s.seqincrement, s.seqmin, s.seqmax, s.seqcache, s.seqcycle)
  FROM pg_sequence s JOIN pg_class c ON c.oid = s.seqrelid JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE ${USER_SCHEMA}
  UNION ALL
  SELECT 'function', p.oid::regprocedure::text, pg_get_functiondef(p.oid)
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE p.prokind IN ('f', 'p') AND ${USER_SCHEMA}
    AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  UNION ALL
  SELECT 'trigger', n.nspname || '.' || c.relname || '.' || t.tgname, concat_ws(' ', t.tgenabled, pg_get_triggerdef(t.oid))
  FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE NOT t.tgisinternal AND ${USER_SCHEMA}
  UNION ALL
  SELECT 'rule', n.nspname || '.' || c.relname || '.' || r.rulename, pg_get_ruledef(r.oid)
  FROM pg_rewrite r JOIN pg_class c ON c.oid = r.ev_class JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE r.rulename <> '_RETURN' AND ${USER_SCHEMA}
  UNION ALL
  SELECT 'extension', x.extname::text, concat_ws(' ', x.extversion, x.extnamespace::regnamespace)
  FROM pg_extension x
  UNION ALL
  SELECT 'comment', concat_ws(' ', d.classoid::regclass, coalesce(c.relname, d.objoid::text), d.objsubid), d.description
  FROM pg_description d JOIN pg_class c ON c.oid = d.objoid AND d.classoid = 'pg_class'::regclass
  JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${USER_SCHEMA}`

export async function readCatalog(query: RunQuery): Promise<string[]> {
  const rows = await query<{ kind: string; name: string; definition: string }>(
    CATALOG
  )
  return rows
    .map(({ kind, name, definition }) => `${kind} ${name}: ${definition}`)
    .sort()
}
