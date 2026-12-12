// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { redactSecrets } from '../core/redact.mjs';
import { sanitizeUntrustedCodeMetadata } from '../mcp-hub/auditor.mjs';
import { extractShardingBase, extractSqlDdlDetails } from './data-extractor.mjs';

const TIME_COL_RE = /(?:(?:^|_)(?:time|date|at|timestamp)|^(?:create|update|delete|add|reg|register|login|pay|sign|check|start|end)time)$/i;
const TENANT_COL_RE = /^(?:tenant_id|school_id)$/i;

/**
 * @typedef {{ name: string, type: string, nullable?: string, comment: string, key?: string }} SnapshotColumnMeta
 * @typedef {{
 *   schema: string, table: string, system: string, engine?: string, comment: string,
 *   tableRows?: number | null, tenantKey: string | null, timeColumns: string[],
 *   primaryKey: string[], indexedColumns: string[], indexLeadColumns: string[], columns: SnapshotColumnMeta[],
 *   shardingBase: string | null
 * }} SchemaSnapshotTable
 * @typedef {{
 *   sourcePath: string, format: string, systems: string[], tables: SchemaSnapshotTable[],
 *   ddlRelations: import('./data-extractor.mjs').ExtractedRelation[], warnings: string[]
 * }} LoadedSchemaSnapshot
 * @typedef {{
 *   id: string, name: string, description: string, sqlHint: string,
 *   targetTables: string[], excludeTables: string[], filters: string[], caveats: string[]
 * }} SemanticMetricDef
 * @typedef {{
 *   exists: boolean, sourcePath: string | null, metrics: SemanticMetricDef[],
 *   tableOverrides: Record<string, { role?: string, reason?: string, filterHint?: string, system?: string, description?: string }>,
 *   excludedActors: Array<{ name: string, role?: string, reason: string, filterField?: string }>,
 *   caveats: Array<{ id: string, severity: string, title: string, description: string, relatedTables: string[], relatedEnums: string[] }>,
 *   warnings: string[]
 * }} LoadedSemanticRules
 */

/** @param {unknown} raw @param {number} [maxLen] @returns {string} */
function cleanText(raw, maxLen = 220) {
  const s = sanitizeUntrustedCodeMetadata(redactSecrets(String(raw ?? ''))).replace(/\s+/g, ' ').trim();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

/** @param {string} schema @param {string} table @returns {string} */
function tableKey(schema, table) {
  return `${String(schema || 'default').toLowerCase()}.${String(table || '').toLowerCase()}`;
}

/**
 * Normalizes a single system bucket (`{ tables, columns, indexes }`) from `information_schema` JSON dumps.
 * @param {string} sysLabel
 * @param {Record<string, any>} bucket
 * @returns {SchemaSnapshotTable[]}
 */
function normalizeInfoSchemaBucket(sysLabel, bucket) {
  const rawTables = Array.isArray(bucket?.tables) ? bucket.tables : [];
  const rawCols = Array.isArray(bucket?.columns) ? bucket.columns : [];
  const rawIdxs = Array.isArray(bucket?.indexes) ? bucket.indexes : [];
  const system = cleanText(bucket?.system || sysLabel || 'DB', 24).toUpperCase();
  const bucketSchema = cleanText(bucket?.schema ?? bucket?.database ?? bucket?.TABLE_SCHEMA ?? '', 80);

  // Some exports (e.g. single-database MySQL dumps) omit TABLE_SCHEMA on table rows while column/index
  // rows carry it; recover it per table so columns, indexes, tenant keys, and time columns still join.
  /** @type {Map<string, Set<string>>} */
  const schemasByTable = new Map();
  for (const row of [...rawCols, ...rawIdxs]) {
    const s = cleanText(row?.TABLE_SCHEMA ?? row?.table_schema ?? row?.schema ?? '', 80);
    const t = cleanText(row?.TABLE_NAME ?? row?.table_name ?? row?.table ?? '', 120).toLowerCase();
    if (!s || !t) continue;
    const set = schemasByTable.get(t) || new Set();
    set.add(s);
    schemasByTable.set(t, set);
  }
  /** @param {any} row @param {string} table @returns {string} */
  const resolveSchema = (row, table) => {
    const explicit = cleanText(row?.TABLE_SCHEMA ?? row?.table_schema ?? row?.schema ?? '', 80);
    if (explicit) return explicit;
    if (bucketSchema) return bucketSchema;
    const hinted = schemasByTable.get(String(table || '').toLowerCase());
    return hinted && hinted.size === 1 ? [...hinted][0] : 'default';
  };

  /** @type {Map<string, SnapshotColumnMeta[]>} */
  const colsByKey = new Map();
  for (const c of rawCols) {
    const schema = resolveSchema(c, c.TABLE_NAME ?? c.table_name ?? c.table ?? '');
    const table = cleanText(c.TABLE_NAME ?? c.table_name ?? c.table ?? '', 120);
    const name = cleanText(c.COLUMN_NAME ?? c.column_name ?? c.name ?? '', 100);
    if (!table || !name) continue;
    const key = tableKey(schema, table);
    const list = colsByKey.get(key) || [];
    list.push({
      name,
      type: cleanText(c.COLUMN_TYPE ?? c.column_type ?? c.DATA_TYPE ?? c.data_type ?? c.type ?? '', 60),
      nullable: cleanText(c.IS_NULLABLE ?? c.is_nullable ?? c.nullable ?? '', 10),
      comment: cleanText(c.COLUMN_COMMENT ?? c.column_comment ?? c.comment ?? '', 180),
      key: cleanText(c.COLUMN_KEY ?? c.column_key ?? c.key ?? '', 16),
    });
    colsByKey.set(key, list);
  }

  /** @type {Map<string, { pk: Set<string>, idx: Set<string>, lead: Set<string>, seenIdx: Set<string> }>} */
  const idxByKey = new Map();
  for (const idx of rawIdxs) {
    const schema = resolveSchema(idx, idx.TABLE_NAME ?? idx.table_name ?? idx.table ?? '');
    const table = cleanText(idx.TABLE_NAME ?? idx.table_name ?? idx.table ?? '', 120);
    const idxName = cleanText(idx.INDEX_NAME ?? idx.index_name ?? idx.indexName ?? '', 80);
    const single = cleanText(idx.COLUMN_NAME ?? idx.column_name ?? idx.columnName ?? '', 100);
    // GROUP_CONCAT-style exports carry the ordered column list in one row (`idx_cols: "tenant_id,create_time"`).
    const listRaw = idx.idx_cols ?? idx.IDX_COLS ?? idx.index_columns ?? idx.columns ?? idx.COLUMNS ?? null;
    const cols = single
      ? [single]
      : (Array.isArray(listRaw) ? listRaw : String(listRaw ?? '').split(','))
          .map((/** @type {unknown} */ c) => cleanText(String(c ?? '').replace(/`/g, '').replace(/\(\d+\)$/, ''), 100))
          .filter(Boolean);
    if (!table || cols.length === 0) continue;
    const key = tableKey(schema, table);
    const cur = idxByKey.get(key) || { pk: new Set(), idx: new Set(), lead: new Set(), seenIdx: new Set() };
    const seq = Number(idx.SEQ_IN_INDEX ?? idx.seq_in_index ?? NaN);
    const isLead = single ? (Number.isFinite(seq) ? seq === 1 : !cur.seenIdx.has(idxName)) : true;
    if (isLead) cur.lead.add(cols[0]);
    if (idxName) cur.seenIdx.add(idxName);
    for (const col of cols) {
      if (idxName.toUpperCase() === 'PRIMARY') cur.pk.add(col);
      cur.idx.add(col);
    }
    idxByKey.set(key, cur);
  }

  /** @type {SchemaSnapshotTable[]} */
  const out = [];
  for (const t of rawTables) {
    const table = cleanText(t.TABLE_NAME ?? t.table_name ?? t.table ?? t.name ?? '', 120);
    const schema = resolveSchema(t, table);
    if (!table) continue;
    const k = tableKey(schema, table);
    const inlineCols = Array.isArray(t.columns)
      ? t.columns.map((/** @type {any} */ c) => ({
          name: cleanText(c.name ?? c.COLUMN_NAME ?? '', 100),
          type: cleanText(c.type ?? c.COLUMN_TYPE ?? '', 60),
          nullable: cleanText(c.nullable ?? c.IS_NULLABLE ?? '', 10),
          comment: cleanText(c.comment ?? c.COLUMN_COMMENT ?? '', 180),
          key: cleanText(c.key ?? c.COLUMN_KEY ?? '', 16),
        })).filter((/** @type {any} */ c) => c.name)
      : [];
    const columns = colsByKey.get(k) || inlineCols;
    const idxInfo = idxByKey.get(k);
    const pkCols = new Set(idxInfo ? idxInfo.pk : []);
    for (const c of columns) if (c.key?.toUpperCase() === 'PRI') pkCols.add(c.name);
    const tenantCol = columns.find((/** @type {any} */ c) => TENANT_COL_RE.test(c.name))?.name || null;
    const timeColumns = [...new Set(columns.filter((/** @type {any} */ c) => TIME_COL_RE.test(c.name)).map((/** @type {any} */ c) => c.name))];
    const rowsRaw = t.TABLE_ROWS ?? t.table_rows ?? t.tableRows ?? null;
    const tableRows = typeof rowsRaw === 'number' ? rowsRaw : Number.isFinite(Number(rowsRaw)) && rowsRaw !== null && rowsRaw !== '' ? Number(rowsRaw) : null;
    out.push({
      schema,
      table,
      system,
      engine: cleanText(t.ENGINE ?? t.engine ?? '', 40),
      comment: cleanText(t.TABLE_COMMENT ?? t.table_comment ?? t.comment ?? '', 200),
      tableRows,
      tenantKey: tenantCol,
      timeColumns,
      primaryKey: [...pkCols],
      indexedColumns: idxInfo ? [...idxInfo.idx] : [],
      indexLeadColumns: idxInfo ? [...idxInfo.lead] : [],
      columns,
      shardingBase: extractShardingBase(table),
    });
  }
  return out;
}

/**
 * Loads an external database schema snapshot (multi-system `information_schema` JSON, single-system JSON, `{ schemas }`, or `.sql` DDL).
 * @param {string | null | undefined} schemaPath
 * @returns {LoadedSchemaSnapshot | null}
 */
export function loadSchemaSnapshot(schemaPath) {
  if (!schemaPath || !String(schemaPath).trim()) return null;
  const resolved = path.resolve(String(schemaPath));
  if (!fs.existsSync(resolved)) {
    return { sourcePath: resolved, format: 'missing', systems: [], tables: [], ddlRelations: [], warnings: [`Schema file not found: ${resolved}`] };
  }
  const ext = path.extname(resolved).toLowerCase();
  const raw = fs.readFileSync(resolved, 'utf8');
  if (ext === '.sql') {
    const ddl = extractSqlDdlDetails(path.basename(resolved), raw);
    const tables = ddl.dataEntities.map((e) => ({
      schema: e.schema || 'default',
      table: e.table,
      system: 'SQL',
      engine: '',
      comment: e.comment || '',
      tableRows: null,
      tenantKey: e.tenantKey || null,
      timeColumns: e.timeColumns || [],
      primaryKey: [],
      indexedColumns: [],
      indexLeadColumns: [],
      columns: (e.columns || []).map((/** @type {any} */ c) => ({ name: c.name, type: c.type, comment: c.comment || '' })),
      shardingBase: e.shardingBase || null,
    }));
    return { sourcePath: resolved, format: 'sql-ddl', systems: tables.length ? ['SQL'] : [], tables, ddlRelations: ddl.relations, warnings: [] };
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { sourcePath: resolved, format: 'invalid-json', systems: [], tables: [], ddlRelations: [], warnings: [`Invalid schema JSON (${path.basename(resolved)}): ${msg}`] };
  }
  if (!parsed || typeof parsed !== 'object') {
    return { sourcePath: resolved, format: 'invalid-json', systems: [], tables: [], ddlRelations: [], warnings: ['Schema JSON root must be an object.'] };
  }

  /** @type {SchemaSnapshotTable[]} */
  const tables = [];
  let format = 'single-system-json';
  if (Array.isArray(parsed.tables)) {
    tables.push(...normalizeInfoSchemaBucket(parsed.system || 'DB', parsed));
  } else if (Array.isArray(parsed.schemas)) {
    format = 'schemas-array-json';
    for (const s of parsed.schemas) {
      if (!s || typeof s !== 'object') continue;
      const bucket = {
        system: s.system || 'DB',
        tables: (Array.isArray(s.tables) ? s.tables : []).map((/** @type {any} */ t) => ({ ...t, schema: t.schema || s.name || 'default' })),
        columns: Array.isArray(s.columns) ? s.columns : [],
        indexes: Array.isArray(s.indexes) ? s.indexes : [],
      };
      tables.push(...normalizeInfoSchemaBucket(bucket.system, bucket));
    }
  } else {
    format = 'multi-system-json';
    for (const [sysKey, bucket] of Object.entries(parsed)) {
      if (!bucket || typeof bucket !== 'object' || !Array.isArray(bucket.tables)) continue;
      tables.push(...normalizeInfoSchemaBucket(sysKey, bucket));
    }
  }
  const systems = [...new Set(tables.map((t) => t.system).filter(Boolean))];
  const ddlRelations = (Array.isArray(parsed.relations) ? parsed.relations : []).slice(0,50000)
    .filter((/** @type {any} */ r)=>r?.type==='FOREIGN_KEY' && ['fromTable','toTable','foreignKey'].every(k=>typeof r[k]==='string' && r[k]))
    .map((/** @type {any} */ r)=>({type:'FOREIGN_KEY',file:path.basename(resolved),fromSchema:cleanText(r.fromSchema||'',100),
      toSchema:cleanText(r.toSchema||'',100),fromTable:cleanText(r.fromTable,120),toTable:cleanText(r.toTable,120),
      foreignKey:cleanText(r.foreignKey,120),toColumn:cleanText(r.toColumn||'',120)}));
  return { sourcePath: resolved, format, systems, tables, ddlRelations, warnings: [] };
}

/**
 * Loads optional semantic-layer rules (Wren-MDL / MetricFlow-inspired metrics, table overrides, excluded actors, and caveats).
 * @param {string | null | undefined} explicitPath
 * @param {string | null | undefined} qaDir
 * @returns {LoadedSemanticRules}
 */
export function loadSemanticRules(explicitPath, qaDir) {
  const defaultPath = qaDir ? path.join(qaDir, 'knowledge', 'semantic-rules.json') : null;
  const candidate = explicitPath ? path.resolve(String(explicitPath)) : defaultPath && fs.existsSync(defaultPath) ? defaultPath : null;
  if (!candidate || !fs.existsSync(candidate)) {
    const warnings = explicitPath ? [`Semantic rules file not found: ${path.resolve(String(explicitPath))}`] : [];
    return { exists: false, sourcePath: candidate, metrics: [], tableOverrides: {}, excludedActors: [], caveats: [], warnings };
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(candidate, 'utf8'));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { exists: false, sourcePath: candidate, metrics: [], tableOverrides: {}, excludedActors: [], caveats: [], warnings: [`Invalid semantic rules JSON: ${msg}`] };
  }
  const metrics = (Array.isArray(parsed?.metrics) ? parsed.metrics : []).map((/** @type {any} */ m, /** @type {number} */ idx) => ({
    id: cleanText(m.id || `metric-${idx + 1}`, 80),
    name: cleanText(m.name || m.id || `Metric ${idx + 1}`, 120),
    description: cleanText(m.description || '', 240),
    sqlHint: cleanText(m.sqlHint || m.expression || '', 400),
    targetTables: Array.isArray(m.targetTables) ? m.targetTables.map((/** @type {any} */ t) => cleanText(t, 120)).filter(Boolean) : [],
    excludeTables: Array.isArray(m.excludeTables) ? m.excludeTables.map((/** @type {any} */ t) => cleanText(t, 120)).filter(Boolean) : [],
    filters: Array.isArray(m.filters) ? m.filters.map((/** @type {any} */ f) => cleanText(f, 200)).filter(Boolean) : [],
    caveats: Array.isArray(m.caveats) ? m.caveats.map((/** @type {any} */ c) => cleanText(c, 220)).filter(Boolean) : [],
  }));
  /** @type {LoadedSemanticRules['tableOverrides']} */
  const tableOverrides = {};
  if (parsed?.tableOverrides && typeof parsed.tableOverrides === 'object') {
    for (const [k, v] of Object.entries(parsed.tableOverrides)) {
      if (!v || typeof v !== 'object') continue;
      tableOverrides[cleanText(k, 140)] = {
        ...(v.role ? { role: cleanText(v.role, 60) } : {}),
        ...(v.reason ? { reason: cleanText(v.reason, 200) } : {}),
        ...(v.filterHint ? { filterHint: cleanText(v.filterHint, 200) } : {}),
        ...(v.system ? { system: cleanText(v.system, 30) } : {}),
        ...(v.description ? { description: cleanText(v.description, 200) } : {}),
      };
    }
  }
  const excludedActors = (Array.isArray(parsed?.excludedActors) ? parsed.excludedActors : []).map((/** @type {any} */ a) => ({
    name: cleanText(a.name || a.id || '', 120),
    ...(a.role ? { role: cleanText(a.role, 60) } : {}),
    reason: cleanText(a.reason || '', 200),
    ...(a.filterField ? { filterField: cleanText(a.filterField, 80) } : {}),
  })).filter((/** @type {any} */ a) => a.name);
  const caveats = (Array.isArray(parsed?.caveats) ? parsed.caveats : []).map((/** @type {any} */ c, /** @type {number} */ idx) => ({
    id: cleanText(c.id || `caveat-${idx + 1}`, 80),
    severity: cleanText(c.severity || 'WARN', 16).toUpperCase(),
    title: cleanText(c.title || '', 140),
    description: cleanText(c.description || '', 280),
    relatedTables: Array.isArray(c.relatedTables) ? c.relatedTables.map((/** @type {any} */ t) => cleanText(t, 120)).filter(Boolean) : [],
    relatedEnums: Array.isArray(c.relatedEnums) ? c.relatedEnums.map((/** @type {any} */ e) => cleanText(e, 120)).filter(Boolean) : [],
  }));
  return { exists: true, sourcePath: candidate, metrics, tableOverrides, excludedActors, caveats, warnings: [] };
}
