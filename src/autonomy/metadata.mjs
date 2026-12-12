// @ts-check
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { replaceFile } from '../codemap/checkpoint.mjs';

// Only a pre-authorized local service/login profile can enable this adapter.
// No connection string, application row, dynamic identifier or model-authored SQL.
const postgres = `
SELECT json_build_object('schema', c.table_schema, 'table', c.table_name, 'column', c.column_name, 'type', c.data_type,
  'index', ix.relname, 'position', p.n, 'primary', i.indisprimary, 'target', ft.relname, 'targetSchema', ns.nspname, 'targetColumn', fa.attname)
FROM information_schema.columns c
JOIN pg_namespace n ON n.nspname=c.table_schema
JOIN pg_class t ON t.relnamespace=n.oid AND t.relname=c.table_name
LEFT JOIN pg_index i ON i.indrelid=t.oid AND c.ordinal_position=ANY(i.indkey)
LEFT JOIN pg_class ix ON ix.oid=i.indexrelid
LEFT JOIN LATERAL unnest(i.indkey) WITH ORDINALITY p(att,n) ON p.att=c.ordinal_position
LEFT JOIN pg_constraint f ON f.conrelid=t.oid AND f.contype='f' AND c.ordinal_position=ANY(f.conkey)
LEFT JOIN pg_class ft ON ft.oid=f.confrelid
LEFT JOIN pg_namespace ns ON ns.oid=ft.relnamespace
LEFT JOIN pg_attribute fa ON fa.attrelid=ft.oid AND fa.attnum=f.confkey[array_position(f.conkey,c.ordinal_position::smallint)]
WHERE c.table_schema NOT IN ('pg_catalog','information_schema') AND c.table_schema NOT LIKE 'pg_toast%'
ORDER BY  c.table_schema,c.table_name,c.ordinal_position,ix.relname,ft.relname LIMIT 50001`;
const mysql = `SELECT JSON_OBJECT('schema',c.table_schema,'table',c.table_name,'column',c.column_name,'type',c.data_type,
  'index',s.index_name,'position',s.seq_in_index,'primary',s.index_name='PRIMARY','target',k.referenced_table_name,
  'targetSchema',k.referenced_table_schema,'targetColumn',k.referenced_column_name)
FROM information_schema.columns c
LEFT JOIN information_schema.statistics s USING (table_schema,table_name,column_name)
LEFT JOIN information_schema.key_column_usage k ON k.table_schema=c.table_schema AND k.table_name=c.table_name
  AND k.column_name=c.column_name AND k.referenced_table_name IS NOT NULL
WHERE c.table_schema=DATABASE() ORDER BY c.table_name,c.ordinal_position,s.index_name,k.referenced_table_name LIMIT 50001`;

/** @param {string} text @param {string} system */
export function metadataSnapshot(text, system) {
  const rows = text.trim().split(/\r?\n/);
  if (!text.trim() || rows.length > 50000) throw new Error('Metadata empty or over budget');
  const tables = new Map(),
    columns = new Map(),
    indexes = new Map(),
    relations = new Map();
  for (const line of rows) {
    const r = JSON.parse(line);
    for (const name of [r.schema, r.table, r.column, r.type]) {
      if (typeof name !== 'string' || !name || name.length > 160 || /[<>\x00-\x1f]/.test(name))
        throw new Error('Invalid catalog identifier');
    }
    const key = JSON.stringify([r.schema, r.table]);
    const col = { TABLE_SCHEMA: r.schema, TABLE_NAME: r.table, COLUMN_NAME: r.column };
    tables.set(key, { TABLE_SCHEMA: r.schema, TABLE_NAME: r.table });
    columns.set(key + r.column, { ...col, DATA_TYPE: r.type });
    if (r.index)
      indexes.set(JSON.stringify([key, r.column, r.index]), {
        ...col,
        INDEX_NAME: r.primary ? 'PRIMARY' : r.index,
        SEQ_IN_INDEX: r.position,
      });
    if (r.target) {
      const rel = {
        fromSchema: r.schema,
        fromTable: r.table,
        foreignKey: r.column,
        toSchema: r.targetSchema,
        toTable: r.target,
        toColumn: r.targetColumn,
        type: 'FOREIGN_KEY',
        file: 'information_schema',
      };
      relations.set(JSON.stringify(rel), rel);
    }
  }
  return {
    system,
    tables: [...tables.values()],
    columns: [...columns.values()],
    indexes: [...indexes.values()],
    relations: [...relations.values()],
  };
}

/** @param {string} dir @param {NodeJS.ProcessEnv} [env] @param {AbortSignal} [signal] */
export async function collectMetadata(dir, env = process.env, signal) {
  const pg = env.AITEST_PG_SERVICE;
  const profile = pg || env.AITEST_MYSQL_LOGIN_PATH;
  if (!profile) return { status: 'offline' };
  const db = env.AITEST_MYSQL_DATABASE;
  if (![profile, ...(!pg ? [db] : [])].every((v) => v && /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,100}$/.test(v)))
    return { status: 'invalid-profile' };
  const args = pg
    ? ['-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1', '-c', postgres]
    : ['--login-path=' + profile, '--database=' + db, '--batch', '--skip-column-names', '--raw', '-e', mysql];
  const res = await promisify(execFile)(pg ? 'psql' : 'mysql', args, {
    signal,
    encoding: 'utf8',
    timeout: 15000,
    maxBuffer: 16 * 1024 * 1024,
    env: {
      PATH: env.PATH,
      HOME: env.HOME,
      SystemRoot: env.SystemRoot,
      APPDATA: env.APPDATA,
      PGSERVICE: pg,
      PGSERVICEFILE: env.PGSERVICEFILE,
      PGOPTIONS: '-c default_transaction_read_only=on',
    },
  }).catch(() => null);
  signal?.throwIfAborted();
  try {
    if (!res) return { status: 'unavailable' };
    const snapshot = metadataSnapshot(res.stdout, pg ? 'PostgreSQL' : 'MySQL');
    const schemaPath = path.join(dir, 'catalog.json');
    replaceFile(schemaPath, JSON.stringify(snapshot));
    return { status: 'synced', schemaPath, tables: snapshot.tables.length };
  } catch {
    return { status: 'invalid-or-incomplete' };
  }
}
