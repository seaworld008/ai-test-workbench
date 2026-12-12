// @ts-check
import path from 'node:path';
import { redactSecrets } from '../core/redact.mjs';

/** @param {unknown} s */
const lower = (s) =>
  String(s || '')
    .trim()
    .toLowerCase();
/** @param {unknown} s */
const clean = (s) => redactSecrets(String(s || '').replace(/[\x00-\x1f<>]/g, ' ')).slice(0, 250);

/** Resolve aliases only when they identify one entity. Preserve ambiguous edges for discovery.
 * @param {any[]} entities @param {any[]} links
 */
export function resolveRelations(entities, links) {
  /** @type {Map<string, Set<string>>} */
  const aliases = new Map();
  for (const entity of entities) {
    for (const name of [entity.id, entity.table, entity.shardingBase, ...(entity.classNames || [])]) {
      if (!name) continue;
      const key = lower(name);
      if (!aliases.has(key)) aliases.set(key, new Set());
      aliases.get(key)?.add(entity.id);
    }
  }
  /** @param {string} name @param {string} [schema] */
  function resolve(name, schema) {
    const ids = aliases.get(lower(schema ? schema + '.' + name : name));
    return ids?.size === 1 ? [...ids][0] : null;
  }
  return links.map((r) => {
    const fromId = resolve(r.fromTable, r.fromSchema);
    const toId = resolve(r.toTable, r.toSchema);
    const explicit = ['FOREIGN_KEY', 'ORM_RELATION', 'belongsTo', 'hasOne', 'hasMany'].includes(r.type);
    return { ...r, fromId, toId, evidence: !fromId || !toId ? 'ambiguous' : explicit ? 'declared' : 'inferred' };
  });
}

/** Resolve a method against real graph IDs, retaining controller + verb instead of widening to a file.
 * @param {string} file @param {string} method @param {any} index @param {Array<[string, any]>} apis
 */
export function endpointsForMethod(file, method, index, apis) {
  const direct = apis.filter(([, a]) => a.controllerFile === file && a.controllerMethod === method).map(([k]) => k);
  const seen = new Set();
  const queue = [
    file + '#' + method,
    ...(index?.fileSymbols?.[file] || []).filter((/** @type {any} */ s) => s.name === method).map((/** @type {any} */ s) => s.id),
  ];
  const bridges = index?.crossModuleBridges || {};
  let partial = false;
  for (let i = 0; i < queue.length; i++) {
    const key = queue[i];
    if (seen.has(key)) continue;
    if (key === '*HIGH_FAN_IN*' || seen.size >= 512) {
      partial = true;
      break;
    }
    seen.add(key);
    for (const ep of index?.controllerEndpoints?.[key] || []) {
      for (const [k, a] of apis) {
        if (a.path === ep.path && (a.method === ep.method || ep.method === 'ANY')) direct.push(k);
      }
    }
    for (const map of [index?.symbolCallers, bridges.mybatisToMapper, bridges.implToFeign, bridges.feignToImpl]) {
      for (const other of map?.[key] || []) if (!seen.has(other)) queue.push(other);
    }
  }
  return { keys: [...new Set(direct)], partial };
}

/** Build a bounded view, never use display limits for test selection.
 * @param {any} cm @param {any} atlas @param {Set<string>} directKeys @param {Set<string>} tables
 */
export function relatedOperations(cm, atlas, directKeys, tables) {
  const touched = new Set([...tables].map(lower));
  const declared = new Set();
  const inferred = new Set();
  const edges = [];
  for (const r of atlas?.relationships || []) {
    const left = [r.fromId, r.fromTable].some((t) => t && touched.has(lower(t)));
    const right = [r.toId, r.toTable].some((t) => t && touched.has(lower(t)));
    if (!left && !right) continue;
    const neighbor = left ? r.toTable : r.fromTable;
    const kind = r.evidence || 'ambiguous';
    (kind === 'declared' ? declared : inferred).add(lower(neighbor));
    edges.push({
      from: clean(r.fromId || r.fromTable),
      to: clean(r.toId || r.toTable),
      kind,
      relation: clean(r.type),
      source: clean(r.file),
      column: clean(r.foreignKey),
    });
  }
  const candidates = [];
  const paths = [];
  const missing = [];
  for (const [api, a] of Object.entries(cm.apis || {})) {
    const links = (a.linkedDbTables || []).map(lower);
    const kind = directKeys.has(api)
      ? 'direct'
      : links.some((/** @type {string} */ t) => declared.has(t))
        ? 'declared'
        : links.some((/** @type {string} */ t) => inferred.has(t))
          ? 'inferred'
          : null;
    if (!kind) continue;
    const specs = [
      ...new Set([
        ...(a.coveringSpecs || []),
        ...(a.linkedRoutes || []).flatMap((/** @type {string} */ r) => cm.routes?.[r]?.coveringSpecs || []),
      ]),
    ];
    if (!specs.length) missing.push(clean(api));
    for (const spec of specs) candidates.push({ spec: String(spec), via: 'data-' + kind + ': ' + clean(api) });
    paths.push({
      api: clean(api),
      kind,
      handler: clean([a.controllerFile, a.controllerMethod].filter(Boolean).join('#')),
      routes: (a.linkedRoutes || []).slice(0, 12).map(clean),
      tables: links.slice(0, 24),
      specs: specs.slice(0, 20).map(clean),
    });
  }
  return { paths, edges, missing, candidates };
}

/** @param {string[]} files @param {any} cm @param {any} atlas */
export function impactLinks(files, cm, atlas) {
  const targets = new Set(files.map((f) => path.posix.normalize(f.replaceAll('\\', '/'))));
  const keys = new Set();
  const tables = new Set();
  for (const e of atlas?.entities || [])
    if (e.codeFiles?.some((/** @type {string} */ f) => targets.has(f))) tables.add(lower(e.table));
  for (const ch of cm?.serviceChains || []) {
    if (
      [
        ch.viewFile,
        ch.frontendApiFile,
        ch.controllerFile,
        ...(ch.serviceFiles || []),
        ...(ch.mapperFiles || []),
        ...(ch.xmlFiles || []),
        ...(ch.feignFiles || []),
      ].some((f) => targets.has(f))
    ) {
      keys.add(ch.apiMethod + ' ' + ch.apiPath);
      for (const t of ch.dbTables || []) tables.add(lower(t));
    }
  }
  for (const [k, a] of Object.entries(cm?.apis || {})) {
    if (targets.has(a.controllerFile) || a.frontendApiFiles?.some((/** @type {string} */ f) => targets.has(f))) {
      keys.add(k);
      for (const t of a.linkedDbTables || []) tables.add(lower(t));
    }
  }
  for (const [k, a] of Object.entries(cm?.apis || {})) {
    if (a.linkedDbTables?.some((/** @type {string} */ t) => tables.has(lower(t)))) keys.add(k);
  }
  return relatedOperations(cm || {}, atlas, keys, tables);
}

/** Tables mentioned by separate statements are not evidence of a join.
 * @param {any[]} links */
export function* statementJoins(links) {
  for (const link of links) {
    for (const statement of link.statements || []) {
      const tables = [...new Set((statement.tables || []).filter(Boolean))];
      for (const table of tables.slice(1, 6)) {
        yield { fromTable: String(tables[0]), toTable: String(table), foreignKey: '', type: 'MYBATIS_JOIN',
          file: link.file || '', statement: statement.id };
      }
    }
  }
}
