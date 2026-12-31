// @ts-check
import { redactSecrets } from '../core/redact.mjs';
import {flowSelector} from './flow-search.mjs';
import { sanitizeUntrustedCodeMetadata } from '../mcp-hub/auditor.mjs';

/** @param {unknown} val @param {number} [maxLen] @returns {string} */
function cleanMeta(val, maxLen = 260) {
  const s = sanitizeUntrustedCodeMetadata(redactSecrets(String(val ?? ''))).replace(/\s+/g, ' ').trim();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

/**
 * Queries entities, domain enums, relationships, semantic metrics, caveats, and safety warnings
 * from an optional Living Data Atlas (`v1`).
 * @param {string} needle
 * @param {Record<string, any> | null} dataAtlas
 */
function queryDataAtlasSlice(needle, dataAtlas) {
  if (!dataAtlas || !needle) {
    return {
      matchedEntities: [],
      matchedEnums: [],
      matchedRelationships: [],
      matchedMetrics: [],
      matchedCaveats: [],
      queryWarnings: /** @type {string[]} */ ([]),
    };
  }
  /** @param {unknown} v */
  const hit = (v) => String(v ?? '').toLowerCase().includes(needle);

  const matchedEntities = (Array.isArray(dataAtlas.entities) ? dataAtlas.entities : [])
    .filter((e) =>
      hit(e.id) ||
      hit(e.table) ||
      hit(e.schema) ||
      hit(e.comment) ||
      hit(e.operationalRole) ||
      (e.classNames || []).some(hit) ||
      (e.columns || []).some((/** @type {any} */ c) => hit(c.name) || hit(c.comment))
    )
    .slice(0, 20)
    .map((e) => ({
      id: cleanMeta(e.id, 180),
      schema: cleanMeta(e.schema, 80),
      table: cleanMeta(e.table, 120),
      system: cleanMeta(e.system, 24),
      operationalRole: cleanMeta(e.operationalRole, 48),
      roleReason: cleanMeta(e.roleReason, 200),
      ...(e.filterHint ? { filterHint: cleanMeta(e.filterHint, 200) } : {}),
      tenantKey: e.tenantKey ? cleanMeta(e.tenantKey, 60) : null,
      softDeleteColumn: e.softDeleteColumn ? cleanMeta(e.softDeleteColumn, 60) : null,
      timeColumns: (e.timeColumns || []).slice(0, 8).map((/** @type {string} */ c) => cleanMeta(c, 60)),
      shardingBase: e.shardingBase ? cleanMeta(e.shardingBase, 100) : null,
      cronWrittenBy: (e.cronWrittenBy || []).slice(0, 6).map((/** @type {string} */ j) => cleanMeta(j, 80)),
      comment: cleanMeta(e.comment, 200),
      columnsCount: Number(e.columnsCount || 0),
      matchingColumns: (e.columns || [])
        .filter((/** @type {any} */ c) => hit(c.name) || hit(c.comment) || hit(e.table))
        .slice(0, 15)
        .map((/** @type {any} */ c) => ({
          name: cleanMeta(c.name, 80),
          type: cleanMeta(c.type, 50),
          comment: cleanMeta(c.comment, 140),
        })),
      sampleApis: (e.sampleApis || []).slice(0, 5).map((/** @type {string} */ a) => cleanMeta(a, 180)),
    }));

  const matchedTableSet = new Set(matchedEntities.map((e) => e.table.toLowerCase()));

  const matchedEnums = (Array.isArray(dataAtlas.enums) ? dataAtlas.enums : [])
    .filter(
      (en) =>
        hit(en.name) ||
        hit(en.dictType) ||
        hit(en.comment) ||
        (en.entries || []).some((/** @type {any} */ x) => hit(x.name) || hit(x.label) || hit(x.code))
    )
    .slice(0, 15)
    .map((en) => ({
      name: cleanMeta(en.name, 120),
      dictType: cleanMeta(en.dictType, 80),
      system: cleanMeta(en.system, 24),
      file: cleanMeta(en.file, 260),
      comment: cleanMeta(en.comment, 180),
      entries: (en.entries || []).slice(0, 20),
      caveats: (en.caveats || []).slice(0, 6).map((/** @type {string} */ c) => cleanMeta(c, 220)),
    }));

  const matchedEnumSet = new Set(matchedEnums.map((e) => e.name.toLowerCase()));

  const matchedRelationships = (Array.isArray(dataAtlas.relationships) ? dataAtlas.relationships : [])
    .filter(
      (r) =>
        hit(r.fromTable) ||
        hit(r.toTable) ||
        hit(r.foreignKey) ||
        hit(r.type) ||
        matchedTableSet.has(String(r.fromTable || '').toLowerCase()) ||
        matchedTableSet.has(String(r.toTable || '').toLowerCase())
    )
    .slice(0, 25);

  const matchedMetrics = (Array.isArray(dataAtlas.semanticLayer?.metrics) ? dataAtlas.semanticLayer.metrics : [])
    .filter(
      (/** @type {any} */ m) =>
        hit(m.id) ||
        hit(m.name) ||
        hit(m.description) ||
        hit(m.sqlHint) ||
        (m.targetTables || []).some((/** @type {string} */ t) => hit(t) || matchedTableSet.has(t.toLowerCase()))
    )
    .slice(0, 10);

  const matchedCaveats = (Array.isArray(dataAtlas.semanticLayer?.caveats) ? dataAtlas.semanticLayer.caveats : [])
    .filter(
      (/** @type {any} */ c) =>
        hit(c.id) ||
        hit(c.title) ||
        hit(c.description) ||
        (c.relatedTables || []).some((/** @type {string} */ t) => hit(t) || matchedTableSet.has(t.toLowerCase())) ||
        (c.relatedEnums || []).some((/** @type {string} */ en) => hit(en) || matchedEnumSet.has(en.toLowerCase()))
    )
    .slice(0, 15);

  /** @type {Set<string>} */
  const warnings = new Set();
  for (const e of matchedEntities) {
    if (e.operationalRole === 'CRON_SNAPSHOT_EXCLUDE') {
      warnings.add(`EXCLUDE_FROM_ACTIVE_SIGNAL: '${e.schema}.${e.table}' (${e.roleReason})`);
    } else if (e.filterHint) {
      warnings.add(`Table '${e.table}': ${e.filterHint}`);
    }
  }
  for (const en of matchedEnums) {
    for (const c of en.caveats || []) warnings.add(`${en.name}: ${c}`);
  }
  for (const c of matchedCaveats) {
    if (c.severity === 'HIGH' || c.severity === 'WARN') warnings.add(`[${c.severity}] ${c.title}: ${c.description}`);
  }

  return {
    matchedEntities,
    matchedEnums,
    matchedRelationships,
    matchedMetrics,
    matchedCaveats,
    queryWarnings: [...warnings].slice(0, 20),
  };
}

/**
 * Builds a bounded, sanitized 1-call composite full-stack + data + semantic query view over
 * merged `codeMap`, `graphImpactIndex`, optional live CBM results, and optional `dataAtlas`.
 * @param {string} rawQuery
 * @param {Record<string, any>} codeMap
 * @param {Record<string, any>} graphIndex
 * @param {Record<string, any> | null} [liveQueryRes]
 * @param {Record<string, any> | null} [dataAtlas]
 * @param {Record<string, any> | null} [featureMap]
 */
export function buildCompositeCodeMapQuery(rawQuery, codeMap, graphIndex, liveQueryRes = null, dataAtlas = null, featureMap = null) {
  const query = cleanMeta(rawQuery, 160);
  const needle = query.toLowerCase();
  if (!needle) {
    return {
      query: '', mode: 'builtin-fallback', matchedRoutes: [], matchedApis: [], matchedServiceChains: [],
      matchedFeatures: [], matchedEntities: [], matchedEnums: [], matchedRelationships: [], matchedMetrics: [], matchedCaveats: [], queryWarnings: [],
      symbols: [], hotspots: [], callers: {}, callees: {}, truncated: false,
    };
  }

  /** @param {unknown} v */
  const hit = (v) => String(v ?? '').toLowerCase().includes(needle);

  const matchedRoutes = Object.values(codeMap?.routes || {})
    .filter((r) => !r.stale && (hit(r.route) || hit(r.frontendFile) || (r.linkedApis || []).some(hit) || (r.linkedBackendFiles || []).some(hit) || (r.linkedDbTables || []).some(hit)))
    .slice(0, 15)
    .map((r) => ({
      route: cleanMeta(r.route, 200),
      frontendFile: r.frontendFile ? cleanMeta(r.frontendFile, 260) : null,
      linkedApis: (r.linkedApis || []).slice(0, 8).map((/** @type {string} */ a) => cleanMeta(a, 200)),
      linkedBackendFiles: (r.linkedBackendFiles || []).slice(0, 6).map((/** @type {string} */ b) => cleanMeta(b, 260)),
      linkedDbTables: (r.linkedDbTables || []).slice(0, 8).map((/** @type {string} */ t) => cleanMeta(t, 120)),
      coveringSpecs: (r.coveringSpecs || []).slice(0, 8).map((/** @type {string} */ s) => cleanMeta(s, 260)),
    }));

  const matchedApis = Object.entries(codeMap?.apis || {})
    .filter(([k, api]) => hit(k) || hit(api?.path) || hit(api?.controllerFile) || hit(api?.controllerMethod) || (api?.frontendApiFiles || []).some(hit) || (api?.frontendFnNames || []).some(hit) || (api?.linkedDbTables || []).some(hit))
    .slice(0, 20)
    .map(([key, api]) => ({
      key: cleanMeta(key, 240),
      method: cleanMeta(api?.method || 'ANY', 16),
      path: cleanMeta(api?.path || '', 200),
      controllerFile: api?.controllerFile ? cleanMeta(api.controllerFile, 260) : null,
      controllerMethod: api?.controllerMethod ? cleanMeta(api.controllerMethod, 120) : null,
      frontendApiFiles: (api?.frontendApiFiles || []).slice(0, 6).map((/** @type {string} */ f) => cleanMeta(f, 260)),
      frontendFnNames: (api?.frontendFnNames || []).slice(0, 8).map((/** @type {string} */ fn) => cleanMeta(fn, 120)),
      linkedRoutes: (api?.linkedRoutes || []).slice(0, 8).map((/** @type {string} */ rt) => cleanMeta(rt, 200)),
      linkedDbTables: (api?.linkedDbTables || []).slice(0, 8).map((/** @type {string} */ tb) => cleanMeta(tb, 120)),
    }));

  const matchedServiceChains = (Array.isArray(codeMap?.serviceChains) ? codeMap.serviceChains : [])
    .filter((ch) =>
      hit(ch.route) || hit(ch.viewFile) || hit(ch.apiPath) || hit(ch.apiFnName) ||
      hit(ch.controllerFile) || hit(ch.controllerMethod) ||
      (ch.serviceFiles || []).some(hit) || (ch.feignFiles || []).some(hit) || (ch.dbTables || []).some(hit)
    )
    .slice(0, 15)
    .map((ch) => ({
      route: cleanMeta(ch.route, 200),
      viewFile: ch.viewFile ? cleanMeta(ch.viewFile, 260) : null,
      apiMethod: cleanMeta(ch.apiMethod || 'ANY', 16),
      apiPath: cleanMeta(ch.apiPath, 200),
      apiFnName: ch.apiFnName ? cleanMeta(ch.apiFnName, 120) : null,
      controllerFile: ch.controllerFile ? cleanMeta(ch.controllerFile, 260) : null,
      controllerMethod: ch.controllerMethod ? cleanMeta(ch.controllerMethod, 120) : null,
      serviceFiles: (ch.serviceFiles || []).slice(0, 6).map((/** @type {string} */ s) => cleanMeta(s, 260)),
      feignFiles: (ch.feignFiles || []).slice(0, 6).map((/** @type {string} */ f) => cleanMeta(f, 260)),
      dbTables: (ch.dbTables || []).slice(0, 8).map((/** @type {string} */ t) => cleanMeta(t, 120)),
      coveringSpecs: (ch.coveringSpecs || []).slice(0, 6).map((/** @type {string} */ s) => cleanMeta(s, 260)),
    }));

  /** @type {Array<{ id: string, name: string, kind: string, file: string, startLine: number, inDegree: number, outDegree: number }>} */
  const symbols = [];
  /** @type {Set<string>} */
  const seenSym = new Set();
  if (liveQueryRes?.ok && Array.isArray(liveQueryRes.symbols)) {
    for (const s of liveQueryRes.symbols.slice(0, 20)) {
      const id = cleanMeta(s?.id, 200);
      if (!id || seenSym.has(id)) continue;
      seenSym.add(id);
      symbols.push({
        id, name: cleanMeta(s?.name, 120), kind: cleanMeta(s?.kind || 'Symbol', 48),
        file: cleanMeta(s?.file, 260), startLine: Math.max(0, Number(s?.startLine || 0)),
        inDegree: Math.max(0, Number(s?.inDegree || 0)), outDegree: Math.max(0, Number(s?.outDegree || 0)),
      });
    }
  }
  const callersMap = graphIndex?.symbolCallers || {};
  const selector=flowSelector(query);
  for (const [file, list] of Object.entries(graphIndex?.fileSymbols || {})) {
    for (const sym of Array.isArray(list) ? list : []) {
      if (symbols.length >= 25) break;
      const rawSid = String(sym?.id || (sym?.name ? `${file}#${sym.name}` : ''));
      if (selector.method ? !selector.accepts(rawSid,[],sym.className) : !hit(rawSid) && !hit(sym?.name) && !hit(file)) continue;
      const id = cleanMeta(rawSid, 200);
      if (!id || seenSym.has(id)) continue;
      seenSym.add(id);
      symbols.push({
        id, name: cleanMeta(sym.name, 120), kind: cleanMeta(sym.kind || 'Symbol', 48),
        file: cleanMeta(file, 260), startLine: Math.max(0, Number(sym.startLine || 0)),
        inDegree: Array.isArray(callersMap[rawSid]) ? callersMap[rawSid].length : 0, outDegree: 0,
      });
    }
  }

  const hotspots = (liveQueryRes?.ok && Array.isArray(liveQueryRes.hotspots) && liveQueryRes.hotspots.length > 0
    ? liveQueryRes.hotspots.slice(0, 5).map((/** @type {any} */ h) => ({
        id: cleanMeta(h?.id, 200), name: cleanMeta(h?.name, 120), kind: cleanMeta(h?.kind, 48),
        file: cleanMeta(h?.file, 260), startLine: Math.max(0, Number(h?.startLine || 0)),
        inDegree: Math.max(0, Number(h?.inDegree || 0)), outDegree: Math.max(0, Number(h?.outDegree || 0)),
      }))
    : symbols.slice(0, 5));

  /** @type {Record<string, Array<{ id: string, file: string, hop: number, kind: string }>>} */
  const callers = {};
  /** @type {Record<string, Array<{ id: string, file: string, hop: number, kind: string }>>} */
  const callees = {};
  if (liveQueryRes?.ok) {
    for (const [k, arr] of Object.entries(liveQueryRes.callers || {})) {
      callers[cleanMeta(k, 200)] = (Array.isArray(arr) ? arr : []).slice(0, 15).map((/** @type {any} */ c) => ({
        id: cleanMeta(c?.id, 200), file: cleanMeta(c?.file, 260), hop: Math.max(1, Number(c?.hop || 1)), kind: cleanMeta(c?.kind || 'CALLS', 32),
      }));
    }
    for (const [k, arr] of Object.entries(liveQueryRes.callees || {})) {
      callees[cleanMeta(k, 200)] = (Array.isArray(arr) ? arr : []).slice(0, 15).map((/** @type {any} */ c) => ({
        id: cleanMeta(c?.id, 200), file: cleanMeta(c?.file, 260), hop: Math.max(1, Number(c?.hop || 1)), kind: cleanMeta(c?.kind || 'CALLS', 32),
      }));
    }
  }
  for (const spot of hotspots) {
    if (!callers[spot.id] && Array.isArray(callersMap[spot.id])) {
      callers[spot.id] = callersMap[spot.id].slice(0, 15).map((/** @type {string} */ cid) => ({
        id: cleanMeta(cid, 200), file: cleanMeta(cid.includes('#') ? cid.split('#')[0] : '', 260), hop: 1, kind: 'CALLS',
      }));
    }
  }

  const atlasSlice = queryDataAtlasSlice(needle, dataAtlas);
  const actions=(featureMap?.actions||[]).filter((/** @type {any} */ a)=>selector.method?
    selector.accepts(a.method,[]):hit(a.title)||hit(a.api)||hit(a.method)||a.routes.some(hit)||a.tables.some(hit));
  const matchedFeatures = (Array.isArray(featureMap?.features) ? featureMap.features : [])
    .filter((/** @type {any} */ f) => hit(f.name) || hit(f.id) || hit(f.controllerFile) || (f.operations || []).some((/** @type {any} */ o) => hit(o.title)) || (f.tables || []).some((/** @type {any} */ t) => hit(t.table)))
    .sort((/** @type {any} */ a, /** @type {any} */ b) => Number(hit(b.name)) - Number(hit(a.name)) || b.criticality.score - a.criticality.score)
    .slice(0, 15)
    .map((/** @type {any} */ f) => ({
      id: cleanMeta(f.id, 200),
      name: cleanMeta(f.name, 120),
      module: cleanMeta(f.module, 80),
      tier: cleanMeta(f.criticality?.tier, 4),
      score: Number(f.criticality?.score || 0),
      tested: Boolean(f.tested),
      apiCount: Number(f.apiCount || 0),
      controllerFile: cleanMeta(f.controllerFile, 260),
      operations: (f.operations || []).filter((/** @type {any} */ o) => o.title && (hit(o.title) || hit(f.name))).slice(0, 8).map((/** @type {any} */ o) => ({ api: cleanMeta(o.api, 200), title: cleanMeta(o.title, 120), write: Boolean(o.write) })),
      tables: (f.tables || []).slice(0, 8).map((/** @type {any} */ t) => cleanMeta(t.table, 120)),
    }));
  return {
    query,
    actionCount:actions.length,matchedActions:actions.slice(0,20).map((/** @type {any} */ a)=>({
      api:a.api,title:cleanMeta(a.title),method:a.method,line:a.line,routes:a.routes.slice(0,8),evidence:a.evidence,
    })),
    mode: liveQueryRes?.ok ? 'enriched' : String(codeMap?.meta?.graphEngine?.mode || 'builtin-fallback'),
    matchedRoutes,
    matchedApis,
    matchedServiceChains,
    matchedFeatures,
    ...atlasSlice,
    symbols: symbols.slice(0, 20),
    hotspots,
    callers,
    callees,
    truncated: Boolean(liveQueryRes?.truncated || symbols.length > 20 || actions.length>20),
  };
}
