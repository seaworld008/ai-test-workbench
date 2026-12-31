// @ts-check
import path from 'node:path';
import { redactSecrets } from '../core/redact.mjs';
import { buildCallerLookup } from './blast-resolver.mjs';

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
  const { keys, partial } = buildCallerLookup(index, apis).resolve(file, method);
  return { keys, partial };
}

/** Build a bounded view, never use display limits for test selection.
 * @param {any} cm @param {any} atlas @param {Set<string>} directKeys @param {Set<string>} tables
 * @param {Set<string>} [sharedKeys] @param {Set<string>} [businessSpecs]
 */
export function relatedOperations(cm, atlas, directKeys, tables, sharedKeys = new Set(), businessSpecs) {
  const touched = new Set([...tables].map(lower));
  const declared = new Set();
  const inferred = new Set();
  const ambiguous = new Set();
  const edges = [];
  for (const r of atlas?.relationships || []) {
    const left = [r.fromId, r.fromTable].some((t) => t && touched.has(lower(t)));
    const right = [r.toId, r.toTable].some((t) => t && touched.has(lower(t)));
    if (!left && !right) continue;
    const neighbor = left ? r.toTable : r.fromTable;
    const kind = r.evidence || 'ambiguous';
    (kind === 'declared' ? declared : kind === 'inferred' ? inferred : ambiguous).add(lower(neighbor));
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
      : sharedKeys.has(api) ? 'shared-table'
      : links.some((/** @type {string} */ t) => declared.has(t))
        ? 'declared'
        : links.some((/** @type {string} */ t) => inferred.has(t))
          ? 'inferred'
          : links.some((/** @type {string} */ t) => ambiguous.has(t)) ? 'ambiguous' : null;
    if (!kind) continue;
    const specs = [
      ...new Set([
        ...(a.coveringSpecs || []),
        ...(a.linkedRoutes || []).flatMap((/** @type {string} */ r) =>
          businessSpecs ? cm.routes?.[r]?.uiSpecs ?? cm.routes?.[r]?.coveringSpecs ?? [] : cm.routes?.[r]?.coveringSpecs || []),
      ]),
    ].filter(sp => !businessSpecs || businessSpecs.has(sp));
    for (const spec of specs) candidates.push({ spec: String(spec), via: 'data-' + kind + ': ' + clean(api) });
    paths.push({
      api: clean(api),
      kind,
      handler: clean([a.controllerFile, a.controllerMethod].filter(Boolean).join('#')),
      line: Number(a.controllerLine) || null,
      evidence: kind === 'direct' ? a.backendEvidence || 'UNKNOWN' : kind === 'declared' ? 'C' : 'D',
      partial: Boolean(a.partial),
      routes: (a.linkedRoutes || []).slice(0, 12).map(clean),
      tables: links.slice(0, 24),
      specs: specs.slice(0, 20).map(clean),
    });
  }
  // Sort the complete set before bounding the presentation. Test candidates stay unbounded.
  const order = ['direct', 'declared', 'shared-table', 'inferred', 'ambiguous'];
  paths.sort((a,b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.api.localeCompare(b.api, 'en'));
  edges.sort((a,b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.source.localeCompare(b.source, 'en'));
  for (const p of paths) if (!p.specs.length) missing.push(p.api);
  return { paths, edges, missing, candidates };
}

/** @param {string[]} files @param {any} cm @param {any} atlas @param {Iterable<string>} [callerApis] @param {Set<string>} [businessSpecs] */
export function impactLinks(files, cm, atlas, callerApis = [], businessSpecs) {
  const targets = new Set(files.map((f) => path.posix.normalize(f.replaceAll('\\', '/'))));
  const callers = new Set(callerApis);
  const keys = new Set(callers);
  // A reverse witness establishes the caller, not ownership of its other
  // tables. Only expand from the changed code or its own entry points.
  const expandTables = (/** @type {string} */ key, /** @type {any} */ api) =>
    !callers.has(key) || targets.has(api.controllerFile) || targets.has(api.viewFile) || targets.has(api.frontendApiFile);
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
      const key=ch.apiMethod + ' ' + ch.apiPath;
      keys.add(key);
      if(expandTables(key,ch))for (const t of ch.methodTables || ch.dbTables || []) tables.add(lower(t));
    }
  }
  for (const [k, a] of Object.entries(cm?.apis || {})) {
    if (keys.has(k) || targets.has(a.controllerFile) || a.frontendApiFiles?.some((/** @type {string} */ f) => targets.has(f))) {
      keys.add(k);
      if(expandTables(k,a))for (const t of a.linkedDbTables || []) tables.add(lower(t));
    }
  }
  // Sharing a table is useful for ordering a regression queue. It does not
  // establish a call, even when the peer has a directly resolved controller.
  const sharedKeys = new Set();
  for (const [k, a] of Object.entries(cm?.apis || {})) {
    if (a.linkedDbTables?.some((/** @type {string} */ t) => tables.has(lower(t)))) sharedKeys.add(k);
  }
  return relatedOperations(cm || {}, atlas, keys, tables, sharedKeys, businessSpecs);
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
