// @ts-check
import { redactSecrets } from '../core/redact.mjs';

/** @param {string} name */
const key = name => name.toLowerCase().replaceAll('\\', '/');
/** @param {string} value */
const bounded = value => redactSecrets(String(value).replace(/[\x00-\x1f<>]/g, ' ')).slice(0, 320);

/** Never interpret a missing method as all methods of its enclosing class.
 * @param {string} token @param {Set<string>} files
 */
export function matchSource(token, files) {
  const [raw, explicit] = token.replace('::','#').split('#');
  const parts = key(raw);
  /** @param {string} s */
  const lookup = s => {
    const exact = [...files].filter(f => key(f) === s);
    if (exact.length) return exact;
    const suffix = [...files].filter(f => key(f).endsWith('/' + s));
    if (suffix.length) return suffix;
    const java = s.replace(/\.java$/, '').replaceAll('.', '/') + '.java';
    return [...files].filter(f => key(f) === java || key(f).endsWith('/' + java) ||
      key(f) === s+'.php' || key(f).endsWith('/'+s+'.php'));
  };
  let matches = lookup(parts);
  let method = explicit;
  if (!matches.length && !explicit && !parts.includes('/') && parts.includes('.')) {
    const i = raw.lastIndexOf('.');
    const java = lookup(parts.slice(0, i)).filter(f => f.endsWith('.java'));
    if (java.length && !/\.java$/i.test(raw)) {
      matches = java;
      method = raw.slice(i + 1);
    }
  }
  // Keep legacy partial path discovery advisory only. Never turn a misspelled method
  // or an unknown bare class into a file match via a substring.
  const fuzzy = !matches.length && method === undefined && /[/.]/.test(parts) && parts.length > 2;
  if (fuzzy) matches = [...files].filter(f => key(f).includes(parts));
  return { files: matches.sort(), method, ambiguous: matches.length > 1 || fuzzy || token.split('#').length > 2 };
}

/** Resolve a Java/XML method or whole class against the reverse call graph. Use per-query
 * traversal budgets even with a hostile or cyclic graph. Never derive HTTP coverage from a job.
 * @param {any} index @param {Array<[string, any]>} apis
 */
export function buildCallerLookup(index, apis) {
  /** @type {Map<string,string[]>} */
  const byHandler = new Map();
  /** @type {Map<string,string[]>} */
  const byPath = new Map();
  /** @param {Map<string,string[]>} map @param {string} id @param {string} api */
  function add(map, id, api) {
    const list = map.get(id) || [];
    list.push(api);
    map.set(id, list);
  }
  for (const [api, a] of apis) {
    if (a.controllerFile && a.controllerMethod) add(byHandler, a.controllerFile + '#' + a.controllerMethod, api);
    if (a.path) add(byPath, a.path, api);
  }
  const bridges = index?.crossModuleBridges || {};
  const gaps = new Set([...(index?.coverage?.parsePartialFiles || []), ...(index?.coverage?.skippedFiles || [])].map(key));
  /** @param {string} filename */
  function inGap(filename) {
    for (let p = key(filename); p; p = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '') if (gaps.has(p)) return true;
    return false;
  }
  let budget = 8192;
  /** @param {string} file @param {string} [method] */
  function resolve(file, method) {
    const syms = (index?.fileSymbols?.[file] || []).filter((/** @type {any} */ s) =>
      method === undefined || s.name === method || s.id === file + '#' + method ||
      (file.endsWith('.php') && key(s.name||'')===key(method)));
    const reasons = new Set();
    if (method && syms.length > 1) reasons.add('overloaded-method');
    if (inGap(file)) reasons.add('coverage-gap');
    const keys = new Set();
    const files = new Set();
    const entries = [];
    /** @type {string[]} */ const queue = [];
    const seen = new Set();
    /** @param {string} id */
    function enqueue(id) {
      if (!id || seen.has(id)) return;
      if (id === '*HIGH_FAN_IN*') { reasons.add('high-fan-in'); return; }
      if (seen.size >= 512 || budget <= 0) { reasons.add('caller-limit'); return; }
      budget--;
      seen.add(id);
      queue.push(id);
    }
    if (method !== undefined) enqueue(file + '#' + method);
    for (const s of syms) enqueue(s.id || file + '#' + s.name);
    for (const id of queue) {
      const split = id.indexOf('#');
      const from = split > 0 ? id.slice(0, split) : '';
      const suffix = id.slice(split);
      if (from) {
        if (inGap(from)) reasons.add('coverage-gap');
        files.add(from);
      }
      for (const api of byHandler.get(id) || []) keys.add(api);
      for (const ep of index?.controllerEndpoints?.[id] || []) {
        for (const api of byPath.get(ep.path) || []) {
          if (ep.method === 'ANY' || api.startsWith(ep.method + ' ') || api.startsWith('ANY ')) keys.add(api);
        }
      }
      for (const e of index?.javaEntries?.[id] || []) {
        entries.push({ id: bounded(id), kind: bounded(e.kind), line: Number(e.line) || null,
          ...(e.operation ? { operation: bounded(e.operation) } : {}),
          ...(e.value ? { value: bounded(e.value) } : {}), evidence: e.evidence || 'C' });
      }
      for (const map of [index?.symbolCallers, bridges.mybatisToMapper, bridges.implToFeign, bridges.feignToImpl]) {
        for (const other of map?.[id] || []) enqueue(other);
      }
      if (from) {
        for (const map of [bridges.implToFeign, bridges.feignToImpl]) {
          for (const other of map?.[from] || []) enqueue(other + suffix);
        }
      }
    }
    const found = syms.length > 0 || keys.size > 0 || entries.length > 0;
    return { keys: [...keys], files, entries, found, reasons, partial: reasons.size > 0 };
  }
  return { resolve, inGap };
}
