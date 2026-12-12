// @ts-check
import crypto from 'node:crypto';
import { SCHEMA_VERSIONS } from '../core/version.mjs';
import { resolveRelations } from './lineage.mjs';
import { classifyTableActivityRole, extractShardingBase } from './data-extractor.mjs';

const MAX_HISTORY_ENTRIES = 30;
const SOFT_DELETE_COLS = ['deleted', 'is_deleted', 'is_delete', 'is_del', 'del_flag', 'delete_flag', 'delete_status', 'deletetime', 'delete_time', 'deleted_at'];
const ABSTRACT_BASE_RE = /(?:^base_d_o$|^tenant_base_d_o$|^model$)/i;

/** @param {unknown} v @returns {string} */
const lc = (v) => String(v ?? '').trim().toLowerCase();

/** @param {string} schema @param {string} table @returns {string} */
const fullKey = (schema, table) => `${lc(schema) || 'default'}.${lc(table)}`;

/** @param {unknown} sys @param {unknown} file @returns {string} */
function inferSystemFromMeta(sys, file) {
  if (sys) return String(sys).toUpperCase();
  const f = lc(file);
  if (f.endsWith('.php')) return 'PHP';
  if (f.endsWith('.java') || f.endsWith('.kt') || f.endsWith('.xml')) return 'JAVA';
  if (f.endsWith('.py')) return 'PYTHON';
  if (f.endsWith('.ts') || f.endsWith('.js') || f.endsWith('.prisma')) return 'NODE';
  return 'APP';
}

/** @param {any} sourceIndex @returns {Map<string, Set<string>>} */
function buildCronWriterIndex(sourceIndex) {
  /** @type {Map<string, Set<string>>} */
  const mapperToTables = new Map();
  for (const m of sourceIndex?.mybatisMappers || []) {
    const base = lc(String(m.namespace || '').split('.').pop());
    if (!base) continue;
    const set = mapperToTables.get(base) || new Set();
    for (const t of m.tables || []) set.add(lc(t));
    mapperToTables.set(base, set);
  }
  /** @type {Map<string, Set<string>>} */
  const cronWriters = new Map();
  for (const job of sourceIndex?.scheduledJobs || []) {
    const label = `${job.className}${job.jobNames?.length ? `(${job.jobNames.slice(0, 2).join(',')})` : ''}`;
    for (const mp of job.mapperTypes || []) {
      const tbls = mapperToTables.get(lc(mp));
      if (!tbls) continue;
      for (const tbl of tbls) {
        const cur = cronWriters.get(tbl) || new Set();
        cur.add(label);
        cronWriters.set(tbl, cur);
      }
    }
  }
  return cronWriters;
}

/**
 * Computes schema drift between code entities, external DB snapshot, and previous Data Atlas.
 * @param {Map<string, any>} entityMap
 * @param {import('./schema-ingest.mjs').LoadedSchemaSnapshot | null} snapshot
 * @param {Record<string, any> | null} previousAtlas
 */
function computeSchemaDrift(entityMap, snapshot, previousAtlas) {
  const entities = [...entityMap.values()];
  const allSnapTables = new Set(entities.filter((e) => e.inSchemaSnapshot).map((e) => lc(e.table)));
  const allSnapBases = new Set(entities.filter((e) => e.inSchemaSnapshot && e.shardingBase).map((e) => lc(e.shardingBase)));

  /** @type {string[]} */
  const missingInDb = [];
  /** @type {Array<{ table: string, schema: string, missingColumns: string[] }>} */
  const columnMismatches = [];
  if (snapshot && snapshot.tables.length > 0) {
    for (const ent of entities) {
      const tLow = lc(ent.table);
      if (ent.inCode && !ent.inSchemaSnapshot && !ABSTRACT_BASE_RE.test(tLow) && !allSnapTables.has(tLow) && !allSnapBases.has(tLow)) {
        missingInDb.push(ent.table);
      }
      if (ent.inSchemaSnapshot && ent.codeColumns?.length && ent.dbColumnNames?.size) {
        const extra = ent.codeColumns.filter((/** @type {string} */ c) => !ent.dbColumnNames.has(lc(c)));
        if (extra.length > 0) columnMismatches.push({ table: ent.table, schema: ent.schema, missingColumns: extra.slice(0, 12) });
      }
    }
  }
  const undocumented = entities.filter((e) => e.inSchemaSnapshot && !e.inCode).map((e) => `${e.schema}.${e.table}`);

  const prevKeys = new Set((previousAtlas?.entities || []).map((/** @type {any} */ e) => fullKey(e.schema, e.table)));
  const curKeys = new Set(entityMap.keys());
  const addedTables = previousAtlas ? [...curKeys].filter((k) => !prevKeys.has(k)) : [];
  const removedTables = previousAtlas ? [...prevKeys].filter((k) => !curKeys.has(k)) : [];

  return {
    hasSnapshot: Boolean(snapshot && snapshot.tables.length > 0),
    missingInDbCount: missingInDb.length,
    missingInDbSample: [...new Set(missingInDb)].slice(0, 40),
    undocumentedInCodeCount: undocumented.length,
    undocumentedInCodeSample: undocumented.slice(0, 40),
    columnMismatches: columnMismatches.slice(0, 40),
    addedSinceLastRun: addedTables.slice(0, 40),
    removedSinceLastRun: removedTables.slice(0, 40),
  };
}

/**
 * Fuses multi-language code entities, ORM relations, domain enums, `@Scheduled`/`@XxlJob` writers,
 * optional external schema snapshots, and semantic rules into the Living Data Atlas (`v1`).
 * @param {{
 *   sourceIndex: any,
 *   codeMap?: any,
 *   schemaSnapshot?: import('./schema-ingest.mjs').LoadedSchemaSnapshot | null,
 *   semanticRules?: import('./schema-ingest.mjs').LoadedSemanticRules | null,
 *   previousAtlas?: Record<string, any> | null,
 *   nowIso?: string
 * }} input
 */
export function buildLivingDataAtlas(input) {
  const { sourceIndex, codeMap = null, schemaSnapshot = null, semanticRules = null, previousAtlas = null } = input;
  const nowIso = input.nowIso || new Date().toISOString();
  const cronWritersByTable = buildCronWriterIndex(sourceIndex);

  /** @type {Map<string, any>} */
  const entityMap = new Map();
  /** @type {Map<string, string[]>} */
  const keysByTable = new Map();
  /** @type {Map<string, string[]>} */
  const keysByShardBase = new Map();

  const registerKey = (/** @type {string} */ k, /** @type {string} */ tbl, /** @type {string | null} */ shardBase) => {
    const tList = keysByTable.get(lc(tbl)) || [];
    if (!tList.includes(k)) tList.push(k);
    keysByTable.set(lc(tbl), tList);
    if (shardBase) {
      const sList = keysByShardBase.get(lc(shardBase)) || [];
      if (!sList.includes(k)) sList.push(k);
      keysByShardBase.set(lc(shardBase), sList);
    }
  };

  for (const st of schemaSnapshot?.tables || []) {
    const key = fullKey(st.schema, st.table);
    const k = entityMap.has(key) && entityMap.get(key).system !== st.system ? lc(st.system) + ':' + key : key;
    entityMap.set(k, {
      id: k,
      schema: st.schema,
      table: st.table,
      system: st.system || 'DB',
      inSchemaSnapshot: true,
      inCode: false,
      sources: ['schema-snapshot'],
      codeFiles: [],
      classNames: [],
      dataSource: '',
      comment: st.comment || '',
      tableRows: st.tableRows ?? null,
      tenantKey: st.tenantKey || null,
      softDeleteColumn: SOFT_DELETE_COLS.map((n) => st.columns.find((c) => lc(c.name) === n)).find(Boolean)?.name || null,
      timeColumns: [...(st.timeColumns || [])],
      primaryKey: [...(st.primaryKey || [])],
      indexedColumns: [...(st.indexedColumns || [])],
      indexLeadColumns: [...(st.indexLeadColumns || [])],
      foreignKeyHints: [],
      shardingBase: st.shardingBase || null,
      columns: st.columns.map((c) => ({ name: c.name, type: c.type, comment: c.comment || '' })),
      codeColumns: [],
      dbColumnNames: new Set(st.columns.map((c) => lc(c.name))),
    });
    registerKey(k, st.table, st.shardingBase || null);
  }

  const mergeCodeEntity = (/** @type {any} */ de, /** @type {boolean} */ rich) => {
    const tbl = String(de.table || '').trim();
    if (!tbl || ABSTRACT_BASE_RE.test(tbl)) return;
    const tLow = lc(tbl);
    const sys = inferSystemFromMeta(de.system, de.file);
    let candidateKeys = de.schema ? [fullKey(de.schema, tbl)] : keysByTable.get(tLow) || keysByShardBase.get(tLow) || [];
    const sysMatched = candidateKeys.filter((k) => entityMap.get(k)?.system === sys);
    if (sysMatched.length > 0) candidateKeys = sysMatched;
    if (candidateKeys.length === 0) candidateKeys = [fullKey(de.schema || sys.toLowerCase(), tbl)];

    for (const k of candidateKeys) {
      let cur = entityMap.get(k);
      if (!cur) {
        cur = {
          id: k,
          schema: de.schema || sys.toLowerCase(),
          table: tbl,
          system: sys,
          inSchemaSnapshot: false,
          inCode: true,
          sources: [],
          codeFiles: [],
          classNames: [],
          dataSource: '',
          comment: '',
          tableRows: null,
          tenantKey: null,
          softDeleteColumn: null,
          timeColumns: [],
          primaryKey: [],
          indexedColumns: [], indexLeadColumns: [],
          foreignKeyHints: [],
          shardingBase: de.shardingBase || extractShardingBase(tbl),
          columns: [],
          codeColumns: [],
          dbColumnNames: new Set(),
        };
        entityMap.set(k, cur);
        registerKey(k, tbl, cur.shardingBase);
      }
      cur.inCode = true;
      if (de.source && !cur.sources.includes(de.source)) cur.sources.push(de.source);
      if (de.file && !cur.codeFiles.includes(de.file)) cur.codeFiles.push(de.file);
      if (de.className && !cur.classNames.includes(de.className)) cur.classNames.push(de.className);
      if (de.dataSource && !cur.dataSource) cur.dataSource = de.dataSource;
      if (de.comment && !cur.comment) cur.comment = de.comment;
      if (de.tenantKey && !cur.tenantKey) cur.tenantKey = de.tenantKey;
      if (de.softDeleteColumn && !cur.softDeleteColumn) cur.softDeleteColumn = de.softDeleteColumn;
      for (const tc of de.timeColumns || []) if (!cur.timeColumns.includes(tc)) cur.timeColumns.push(tc);
      for (const fk of de.foreignKeyHints || []) if (!cur.foreignKeyHints.includes(fk)) cur.foreignKeyHints.push(fk);
      if (rich && Array.isArray(de.columns)) {
        for (const col of de.columns) {
          if (!cur.codeColumns.includes(col.name)) cur.codeColumns.push(col.name);
          const existing = cur.columns.find((/** @type {any} */ c) => lc(c.name) === lc(col.name));
          if (existing) {
            if (!existing.comment && col.comment) existing.comment = col.comment;
          } else if (!cur.inSchemaSnapshot) {
            cur.columns.push({ name: col.name, type: col.type || '', comment: col.comment || '' });
          }
        }
      }
    }
  };

  for (const de of sourceIndex?.dataEntities || []) mergeCodeEntity(de, true);
  for (const rawEnt of sourceIndex?.dbEntities || []) {
    mergeCodeEntity({ table: rawEnt.table, file: rawEnt.file, source: rawEnt.source }, false);
  }

  /** @type {Map<string, string[]>} */
  const apiRefsByTable = new Map();
  const apiEntries = Array.isArray(codeMap?.apis) ? codeMap.apis : Object.values(codeMap?.apis || {});
  for (const api of apiEntries) {
    const pathLabel = `${api?.method || 'ANY'} ${api?.path || ''}`.trim();
    for (const t of api?.linkedDbTables || api?.dbTables || api?.tables || []) {
      const k = lc(t);
      const list = apiRefsByTable.get(k) || [];
      if (pathLabel && !list.includes(pathLabel)) list.push(pathLabel);
      apiRefsByTable.set(k, list);
    }
  }

  const overrides = semanticRules?.tableOverrides || {};
  const finalEntities = [...entityMap.values()]
    .map((e) => {
      const tLow = lc(e.table);
      const baseLow = e.shardingBase ? lc(e.shardingBase) : '';
      const cronWrittenBy = [...new Set([...(cronWritersByTable.get(tLow) || []), ...(baseLow ? cronWritersByTable.get(baseLow) || [] : [])])];
      const cls = classifyTableActivityRole({
        table: e.table,
        schema: e.schema,
        columns: e.columns.map((/** @type {any} */ c) => c.name),
        tenantKey: e.tenantKey,
        timeColumns: e.timeColumns,
        cronWrittenBy,
        tableOverrides: overrides,
      });
      const ovDesc = overrides[`${e.schema}.${e.table}`]?.description || overrides[e.table]?.description || '';
      const apiRefs = [...new Set([...(apiRefsByTable.get(tLow) || []), ...(baseLow ? apiRefsByTable.get(baseLow) || [] : [])])];
      return {
        id: e.id,
        schema: e.schema,
        table: e.table,
        system: e.system,
        inSchemaSnapshot: e.inSchemaSnapshot,
        inCode: e.inCode,
        operationalRole: cls.role,
        roleReason: cls.reason,
        filterHint: cls.filterHint,
        comment: ovDesc || e.comment,
        tableRows: e.tableRows,
        dataSource: e.dataSource || undefined,
        tenantKey: e.tenantKey,
        softDeleteColumn: e.softDeleteColumn,
        timeColumns: e.timeColumns,
        primaryKey: e.primaryKey,
        indexedColumns: e.indexedColumns.slice(0, 20),
        indexLeadColumns: (e.indexLeadColumns || []).slice(0, 20),
        foreignKeyHints: e.foreignKeyHints.slice(0, 20),
        shardingBase: e.shardingBase,
        sources: e.sources,
        classNames: e.classNames.slice(0, 6),
        codeFiles: e.codeFiles.slice(0, 8),
        cronWrittenBy,
        referencedByApiCount: apiRefs.length,
        sampleApis: apiRefs.slice(0, 5),
        columnsCount: e.columns.length,
        columns: e.columns.slice(0, 60),
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));

  /** @type {Map<string, any>} */
  const relMap = new Map();
  const addRel = (/** @type {any} */ r) => {
    if (!r.fromTable || !r.toTable || lc(r.fromTable) === lc(r.toTable)) return;
    const key = [r.fromSchema, r.toSchema, r.file, r.statement].join("|") + `${lc(r.fromTable)}|${lc(r.toTable)}|${lc(r.foreignKey)}|${r.type}`;
    if (!relMap.has(key)) relMap.set(key, r);
  };
  for (const r of [...(sourceIndex?.ormRelations || []), ...(schemaSnapshot?.ddlRelations || [])]) addRel(r);
  for (const ent of finalEntities) {
    if (ent.shardingBase) {
      addRel({ fromTable: ent.table, toTable: ent.shardingBase, foreignKey: '', type: 'SHARD_OF', file: ent.codeFiles[0] || '' });
    }
  }
  for (const link of sourceIndex?.mybatisXmlLinks || []) {
    for (const statement of link.statements || []) {
    const tbls = [...new Set((statement.tables || []).filter(Boolean))];
    if (tbls.length >= 2) {
      for (let i = 1; i < Math.min(tbls.length, 6); i += 1) {
        addRel({ fromTable: String(tbls[0]), toTable: String(tbls[i]), foreignKey: '', type: 'MYBATIS_JOIN', file: link.file || '', statement: statement.id });
      }
    }
  }
  }
  const byPhpSuffix = new Map();
  for (const e of finalEntities) {
    if (e.system === 'PHP' && lc(e.table).includes('_')) {
      byPhpSuffix.set(lc(e.table).replace(/^[a-z0-9]+_/, ''), e.table);
    }
  }
  for (const e of finalEntities) {
    if (e.system !== 'JAVA') continue;
    const suffix = lc(e.table).replace(/^(?:teach|user|system|pay|activity|onlineclass|moments|venue|library)_/, '');
    const phpMatch = byPhpSuffix.get(suffix);
    if (phpMatch && lc(phpMatch) !== lc(e.table)) {
      addRel({ fromTable: e.table, toTable: phpMatch, foreignKey: e.tenantKey || 'school_id', type: 'CROSS_SYSTEM_BRIDGE', file: '' });
    }
  }

  /** @type {Map<string, any>} */
  const enumMap = new Map();
  for (const en of sourceIndex?.domainEnums || []) {
    const k = `${en.system}|${en.name}|${en.file}`;
    if (!enumMap.has(k)) enumMap.set(k, en);
  }
  const enums = [...enumMap.values()].sort((a, b) => a.name.localeCompare(b.name));

  /** @type {any[]} */
  const caveats = [...(semanticRules?.caveats || [])];
  /** @type {Map<string, any>} */
  const enumCaveatByKey = new Map();
  for (const en of enums) {
    for (const c of en.caveats || []) {
      const key = `${String(en.name).toLowerCase()}|${c}`;
      const existing = enumCaveatByKey.get(key);
      if (existing) {
        existing.occurrences += 1;
        if (en.file && existing.files.length < 5 && !existing.files.includes(en.file)) existing.files.push(en.file);
        continue;
      }
      const entry = {
        id: `enum-${en.name}`, severity: 'HIGH', title: `Enum value trap: ${en.name}`, description: c,
        relatedTables: [], relatedEnums: [en.name], occurrences: 1, files: en.file ? [en.file] : [],
      };
      enumCaveatByKey.set(key, entry);
      caveats.push(entry);
    }
  }
  const cronMixed = finalEntities.filter((e) => e.operationalRole === 'ACTIVITY_SIGNAL_PRIMARY' && e.cronWrittenBy.length > 0);
  if (cronMixed.length > 0) {
    caveats.push({
      id: 'cron-touched-primary-tables',
      severity: 'WARN',
      title: `${cronMixed.length} primary activity table(s) also written by scheduled jobs`,
      description: 'Filter real user activity status/create_time instead of raw MAX(update_time) on cron-touched tables.',
      relatedTables: cronMixed.slice(0, 12).map((e) => e.table),
      relatedEnums: [],
    });
  }
  const shardedCount = finalEntities.filter((e) => e.shardingBase).length;
  if (shardedCount > 0) {
    caveats.push({
      id: 'sharded-tables-detected',
      severity: 'INFO',
      title: `${shardedCount} sharded/partitioned table(s) detected`,
      description: 'Use shard suffix routing or UNION ALL across yearly/term shards before computing tenant totals.',
      relatedTables: finalEntities.filter((e) => e.shardingBase).slice(0, 8).map((e) => e.table),
      relatedEnums: [],
    });
  }

  const relationships = resolveRelations(finalEntities, [...relMap.values()]);
  const schemaDrift = computeSchemaDrift(entityMap, schemaSnapshot, previousAtlas);
  const roleCounts = finalEntities.reduce((acc, e) => {
    acc[e.operationalRole] = (acc[e.operationalRole] || 0) + 1;
    return acc;
  }, /** @type {Record<string, number>} */ ({}));
  const systems = [...new Set(finalEntities.map((e) => e.system).filter(Boolean))].sort();
  const fpPayload = JSON.stringify({
    entities: finalEntities,
    relationships,
    enums,
    semanticRules,
    caveats,
    scheduledJobCount: (sourceIndex?.scheduledJobs?.length || 0) + (sourceIndex?.xxlJobs?.length || 0),
  });
  const contentFingerprint = crypto.createHash('sha256').update(fpPayload).digest('hex');
  const prevHistory = Array.isArray(previousAtlas?.evolutionHistory) ? previousAtlas.evolutionHistory : [];
  const changed = previousAtlas?.contentFingerprint !== contentFingerprint;
  const evolutionHistory = changed
    ? [
        ...prevHistory,
        {
          timestamp: nowIso,
          fingerprint: contentFingerprint.slice(0, 12),
          entityCount: finalEntities.length,
          enumCount: enums.length,
          relationshipCount: relationships.length,
          addedTablesCount: schemaDrift.addedSinceLastRun.length,
          removedTablesCount: schemaDrift.removedSinceLastRun.length,
        },
      ].slice(-MAX_HISTORY_ENTRIES)
    : prevHistory;

  return {
    schemaVersion: SCHEMA_VERSIONS.dataAtlas,
    generatedAt: nowIso,
    contentFingerprint,
    summary: {
      systems,
      totalEntities: finalEntities.length,
      schemaBackedEntities: finalEntities.filter((e) => e.inSchemaSnapshot).length,
      codeBackedEntities: finalEntities.filter((e) => e.inCode).length,
      totalEnums: enums.length,
      totalRelationships: relationships.length,
      scheduledJobCount: (sourceIndex?.scheduledJobs?.length || 0) + (sourceIndex?.xxlJobs?.length || 0),
      semanticMetricsCount: semanticRules?.metrics?.length || 0,
      caveatCount: caveats.length,
      roleCounts,
    },
    entities: finalEntities,
    enums,
    relationships,
    semanticLayer: {
      configured: Boolean(semanticRules?.exists),
      metrics: semanticRules?.metrics || [],
      excludedActors: semanticRules?.excludedActors || [],
      caveats,
    },
    schemaDrift,
    evolutionHistory,
  };
}

export { generateDataAtlasMarkdown } from './atlas-viewer.mjs';
