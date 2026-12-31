// @ts-check
/**
 * @typedef {import('./component-uses.mjs').ApiSite} ApiSite
 * @typedef {import('./component-uses.mjs').ComponentUse} ComponentUse
 * @typedef {{ key:string, route:string|null, viewFile:string|null, site:ApiSite|null, through:string, evidence:'B'|'C'|'D', viewLine:number|null }} ComponentLink
 */
const COMPONENT = /\.(?:vue|[jt]sx|svelte|astro)$/i;

/**
 * Join component calls independently of the router. Never cross-join list of
 * filenames with list of exported names; a source site owns both values.
 * @param {{componentUses?:Record<string,ComponentUse[]>,frontendApiCalls?:ApiSite[]}} source
 * @param {Record<string,any>} routes
 * @param {Map<string,ApiSite[]>} routeSites
 * @param {(path:string)=>string[]} keysFor
 * @returns {Generator<ComponentLink>}
 */
export function* componentLinks(source, routes, routeSites, keysFor) {
  /** @type {Map<string,ApiSite[]>} */
  const calls = new Map();
  /** @type {Map<string, string[]>} */
  const byFile = new Map();
  const used = new Set();
  for (const entry of Object.values(routes)) {
    if (!entry.frontendFile || entry.stale) continue;
    const siblings = byFile.get(entry.frontendFile) || [];
    siblings.push(entry.route);
    byFile.set(entry.frontendFile, siblings);
  }
  /** @param {ApiSite} site */
  const matching = site => keysFor(site.path).filter(key =>
    !site.method || /^(?:ANY|REQUEST|FETCH)$/i.test(site.method) ||
    key.startsWith(site.method.toUpperCase() + ' ') || key.startsWith('ANY '));
  /** @param {string} viewFile @param {ApiSite} site @param {ComponentUse} [use] @returns {Generator<ComponentLink>} */
  function* direct(viewFile, site, use) {
    const keys = matching(site);
    for (const key of keys) {
      if (keys.length > 1 && /^(?:ANY|FETCH|REQUEST)$/i.test(key.split(' ')[0])) continue;
      for (const route of byFile.get(viewFile) || [null]) {
        if (route) used.add(route + '|' + key);
        yield { key, route, viewFile, site, through: site.fnName==='data-source' ? 'data-source' : site.helperFnName ? 'local-helper' : use?.through || 'inline',
          evidence: keys.length > 1 ? 'D' : (site.helperFnName || use?.through === 'reference') ? 'C' : 'B',
          viewLine: use?.line || site.line || null };
      }
    }
  }
  for (const site of source.frontendApiCalls || []) {
    if (!site.file || !site.path) continue;
    if (COMPONENT.test(site.file) || site.fnName==='data-source') yield* direct(site.file, site);
    if (!site.fnName) continue;
    const spec = site.file + '#' + site.fnName;
    const group = calls.get(spec) || [];
    group.push(site);
    calls.set(spec, group);
  }
  for (const [viewFile, uses] of Object.entries(source.componentUses || {})) {
    if (!COMPONENT.test(viewFile)) continue;
    for (const use of uses) {
      if (use.through === 'unused') continue;
      for (const site of calls.get(use.target + '#' + use.symbol) || []) yield* direct(viewFile, site, use);
    }
  }
  for (const entry of Object.values(routes)) {
    if (entry.stale) continue;
    const viewFile = entry.frontendFile || null;
    const route = entry.route;
    const scoped = new Set();
    for (const site of routeSites.get(route) || []) {
      scoped.add(site.path);
      for (const key of matching(site)) {
        if (used.has(route + '|' + key)) continue;
        yield { key, route, viewFile, site,
          through: site.unattributed ? 'unattributed-request' : 'transitive-import',
          evidence: site.unattributed ? 'D' : 'C', viewLine: null };
      }
    }
    for (const raw of entry.linkedApis || []) {
      if (scoped.has(raw)) continue;
      const verb = raw.match(/^(GET|POST|PUT|PATCH|HEAD|OPTIONS|DELETE)\s+/i)?.[1]?.toUpperCase();
      for (const key of keysFor(raw)) {
        if (verb && !key.startsWith(verb + ' ') && !key.startsWith('ANY ')) continue;
        if (used.has(route + '|' + key)) continue;
        yield { key, route, viewFile, site: null, through: 'route-path', evidence: 'D', viewLine: null };
      }
    }
  }
}
