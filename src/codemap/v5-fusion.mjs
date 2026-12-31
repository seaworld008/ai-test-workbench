// @ts-check
import { redactSecrets } from '../core/redact.mjs';
import { sanitizeUntrustedCodeMetadata } from '../mcp-hub/auditor.mjs';
import { buildJavaDbChainIndex } from './correlator.mjs';
import { componentLinks } from './component-links.mjs';
import { createJavaChainResolver } from './java-graph.mjs';
import { methodGraph } from './php-links.mjs';
import { getStrippedApiCandidates } from './route-api-linker.mjs';
import { normalizeRoutePath } from './route-matcher.mjs';

const MAX_SERVICE_CHAINS = 20000;

/** @param {string} a @param {string} b @returns {number} */
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Sanitizes external graph metadata via both secret redaction and prompt-poisoning neutralization.
 * @param {unknown} raw @param {number} [maxLen] @returns {string}
 */
export function cleanGraphStr(raw, maxLen = 260) {
  const s = sanitizeUntrustedCodeMetadata(redactSecrets(String(raw ?? ''))).replace(/\s+/g, ' ').trim();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

/** @param {unknown} arr @param {number} [maxLen] @returns {string[]} */
function cleanStrList(arr, maxLen = 260) {
  if (!Array.isArray(arr)) return [];
  return [...new Set(arr.map((x) => cleanGraphStr(x, maxLen)).filter(Boolean))].sort(cmp);
}

/**
 * Sanitizes `normalizedGraphSnapshot` metadata and synthesizes `cbmControllerChains` keyed by `controllerFile`,
 * fusing L0 mapper/DO/XML tables whenever CBM chains supply `mapperMethods` without explicit SQL table names.
 * @param {any} snapshot
 * @param {any} sourceIndex
 */
export function prepareExternalGraphSignals(snapshot, sourceIndex) {
  const rawMeta = snapshot?.meta || null;
  const rawCov = rawMeta?.coverage || null;
  const graphEngine = {
    provider: cleanGraphStr(rawMeta?.provider || 'builtin', 80) || 'builtin',
    version: rawMeta?.version ? cleanGraphStr(rawMeta.version, 64) : null,
    binarySha256: rawMeta?.binarySha256 ? cleanGraphStr(rawMeta.binarySha256, 80) : null,
    mode: rawMeta?.mode === 'enriched' ? 'enriched' : 'builtin-fallback',
    ...(rawMeta?.degradedReason ? { degradedReason: cleanGraphStr(rawMeta.degradedReason, 320) } : {}),
    coverage: {
      clean: Boolean(rawCov?.clean),
      ...(typeof rawCov?.complete === 'boolean' ? { complete: rawCov.complete } : {}),
      parsePartialFiles: cleanStrList(rawCov?.parsePartialFiles, 260),
      skippedFiles: cleanStrList(rawCov?.skippedFiles, 260),
      unresolvedRatio: typeof rawCov?.unresolvedRatio === 'number' && Number.isFinite(rawCov.unresolvedRatio) ? rawCov.unresolvedRatio : 0,
    },
  };

  /** @type {Record<string, { tables: string[], serviceMethods: string[], mapperMethods: string[], crossServiceTargets: string[] }>} */
  const cbmControllerChains = {};
  /** @type {Map<string, string>} */
  const cbmMethodByCtrlRoute = new Map();
  const rawChains = Array.isArray(snapshot?.controllerChains) ? snapshot.controllerChains : [];
  if (rawChains.length === 0) return { graphEngine, cbmControllerChains, cbmMethodByCtrlRoute };

  const l0Chain = buildJavaDbChainIndex(sourceIndex.javaFileInfos || {}, sourceIndex.mybatisMappers || [], sourceIndex.dbEntities || [], {
    feignBridges: sourceIndex.feignBridges || [],
  });
  /** @type {Map<string, string>} */
  const symFileById = new Map();
  for (const s of Array.isArray(snapshot?.symbols) ? snapshot.symbols : []) {
    if (s?.id && s?.file) symFileById.set(cleanGraphStr(s.id, 260), cleanGraphStr(s.file, 260));
  }
  /** @type {Map<string, string>} */
  const fqcnToFile = new Map();
  for (const meta of Object.values(sourceIndex.javaFileInfos || {})) {
    if (meta?.fqcn && meta?.relFile) fqcnToFile.set(meta.fqcn, meta.relFile);
  }

  for (const ch of rawChains) {
    const cf = cleanGraphStr(ch?.controllerFile, 260);
    if (!cf) continue;
    const cm = cleanGraphStr(ch?.controllerMethod, 120);
    const rp = ch?.routePath ? normalizeRoutePath(cleanGraphStr(ch.routePath, 200)) : '';
    if (cm) {
      if (rp) cbmMethodByCtrlRoute.set(`${cf}|${rp}`, cm);
      if (!cbmMethodByCtrlRoute.has(cf)) cbmMethodByCtrlRoute.set(cf, cm);
    }
    const acc = cbmControllerChains[cf] || (cbmControllerChains[cf] = { tables: [], serviceMethods: [], mapperMethods: [], crossServiceTargets: [] });
    const tables = new Set([...acc.tables, ...cleanStrList(ch?.tables, 120)]);
    const services = new Set([...acc.serviceMethods, ...cleanStrList(ch?.serviceMethods, 240)]);
    const mappers = new Set([...acc.mapperMethods, ...cleanStrList(ch?.mapperMethods, 240)]);
    const cross = new Set([...acc.crossServiceTargets, ...cleanStrList(ch?.crossServiceTargets, 240)]);
    for (const mm of mappers) {
      const mFile = symFileById.get(mm) || (mm.includes('#') ? mm.split('#')[0] : '') || fqcnToFile.get(mm.includes('.') ? mm.slice(0, mm.lastIndexOf('.')) : mm) || '';
      if (mFile) for (const t of l0Chain.resolveTablesForBackendFile(mFile)) tables.add(t);
    }
    // Preserve L0 controller-scoped MyBatis/DO tables & Feign bridges when CBM call graph emits 0 SQL tables
    if (tables.size === 0 || cross.size === 0) {
      const l0Ctrl = l0Chain.resolveChainForBackendFile(cf);
      if (tables.size === 0) for (const t of l0Ctrl.tables) tables.add(t);
      if (cross.size === 0) for (const cs of l0Ctrl.crossServiceTargets) cross.add(cs);
      if (mappers.size === 0) for (const m of l0Ctrl.mappers) mappers.add(m);
      if (services.size === 0) for (const s of l0Ctrl.services) services.add(s);
    }
    if (tables.size === 0 && mappers.size === 0 && services.size === 0) continue;
    acc.tables = [...tables].sort(cmp);
    acc.serviceMethods = [...services].sort(cmp);
    acc.mapperMethods = [...mappers].sort(cmp);
    acc.crossServiceTargets = [...cross].sort(cmp);
  }
  return { graphEngine, cbmControllerChains, cbmMethodByCtrlRoute };
}

/**
 * Builds normalized CodeMap v5 `apis` dictionary, full-stack `serviceChains[]`, and `crossServiceBridges` summary.
 * @param {any} sourceIndex
 * @param {Record<string, any>} routesObj
 * @param {{ resolveChainForBackendFile: (file: string) => import('./correlator.mjs').ControllerDbChain }} javaDbChain
 * @param {Map<string, Set<string>>} apiToSpecs
 * @param {string[]} gatewayPrefixes
 * @param {Map<string, string>} cbmMethodByCtrlRoute
 * @param {Map<string,import('./component-uses.mjs').ApiSite[]>} [routeSites]
 */
export function buildApisAndServiceChains(sourceIndex, routesObj, javaDbChain, apiToSpecs, gatewayPrefixes, cbmMethodByCtrlRoute, routeSites = new Map()) {
  // Repeated verbs, file paths and actions are common to hundreds of sites.
  // Reuse sanitized results within this merge only, keeping lengths distinct.
  const cleaned=new Map();
  /** @param {string} raw @param {number} [limit] */
  function clean(raw,limit=260){
    if(!raw)return '';
    const key=limit+'|'+raw;
    const prior=cleaned.get(key);
    if(prior!==undefined)return prior;
    const value=cleanGraphStr(raw,limit);
    if(cleaned.size<16384&&raw.length<=512)cleaned.set(key,value);
    return value;
  }
  const resolveMethod = createJavaChainResolver(methodGraph(sourceIndex.phpGraph,sourceIndex.javaGraph));
  const inherited = new Map();
  for(const x of sourceIndex.phpGraph?.inherited||[])inherited.set(x.file+'#'+x.handler,x);
  /** @type {Map<string,any>} */
  const methodChains = new Map();
  const candidates = new Map();
  /** @type {Map<string, { method: string, path: string, controllerFile: string | null, controllerMethod: string | null, frontendApiFiles: Set<string>, frontendFnNames: Set<string>, linkedRoutes: Set<string>, linkedDbTables: Set<string>, crossServiceTargets: Set<string>, coveringSpecs: Set<string> }>} */
  const apiMap = new Map();
  /** @type {Map<string, string[]>} */
  const keysByPath = new Map();

  const ensureApi = (/** @type {string} */ rawMethod, /** @type {string} */ rawPath, /** @type {string | null} */ ctrlFile, /** @type {string | null} */ ctrlMethod) => {
    const method = (clean(rawMethod || 'ANY', 16) || 'ANY').toUpperCase();
    const normPath = normalizeRoutePath(clean(rawPath, 240));
    const key = `${method} ${normPath}`;
    let rec = apiMap.get(key);
    if (!rec) {
      rec = {
        method, path: normPath, controllerFile: ctrlFile, controllerMethod: ctrlMethod,
        frontendApiFiles: new Set(), frontendFnNames: new Set(), linkedRoutes: new Set(),
        linkedDbTables: new Set(), crossServiceTargets: new Set(), coveringSpecs: new Set(),
      };
      apiMap.set(key, rec);
      const list = keysByPath.get(normPath) || [];
      if (!list.includes(key)) list.push(key);
      keysByPath.set(normPath, list);
    } else {
      if (!rec.controllerFile && ctrlFile) rec.controllerFile = ctrlFile;
      if (!rec.controllerMethod && ctrlMethod) rec.controllerMethod = ctrlMethod;
    }
    return rec;
  };

  for (const be of sourceIndex.backendEndpoints || []) {
    if (!be?.path) continue;
    const cf = be.file ? clean(be.file) : null;
    const normP = normalizeRoutePath(be.path);
    const cm = clean(be.handler || be.methodName || (cf ? cbmMethodByCtrlRoute.get(`${cf}|${normP}`) || cbmMethodByCtrlRoute.get(cf) : '') || '', 120) || null;
    const rec = ensureApi(be.method || 'ANY', normP, cf, cm);
    if(cf?.endsWith('.php')&&cm){
      const key=rec.method+' '+rec.path;
      if(!candidates.has(key))candidates.set(key,new Map());
      candidates.get(key).set(cf+'#'+cm,{file:cf,handler:cm});
    }
    for (const ap of be.aliasedPaths || []) {
      const normAp = normalizeRoutePath(cleanGraphStr(ap, 240));
      if (!normAp) continue;
      const list = keysByPath.get(normAp) || [];
      const recKey = `${rec.method} ${rec.path}`;
      if (!list.includes(recKey)) list.push(recKey);
      keysByPath.set(normAp, list);
    }
    if (cf) {
      const binding=inherited.get(cf+'#'+cm);
      const own=cm?resolveMethod(cf,cm):null;
      const inheritedChain=binding&&!own?resolveMethod(binding.sourceFile,binding.sourceMethod):null;
      const method=inheritedChain?{...inheritedChain,controllerLine:null,evidence:'C',partial:true,
        implementation:{file:binding.sourceFile,line:binding.sourceLine,methodId:binding.methodId,signals:binding.signals},
        tables:new Set([...inheritedChain.tables,...binding.signals.map((/** @type {any} */ s)=>s.table)])}:own;
      const controller = javaDbChain.resolveChainForBackendFile(cf);
      const chain = method || (cf.endsWith('.php') && sourceIndex.phpGraph
        ? {tables:[],crossServiceTargets:[]} : controller);
      if (method) methodChains.set(rec.method + ' ' + rec.path, method);
      for (const t of chain.tables) rec.linkedDbTables.add(t);
      for (const cs of chain.crossServiceTargets) rec.crossServiceTargets.add(cs);
      if (method && cbmMethodByCtrlRoute.has(cf)) {
        for (const t of controller.tables) rec.linkedDbTables.add(t);
        for (const cs of controller.crossServiceTargets) rec.crossServiceTargets.add(cs);
      }
    }
  }

  // Keep the legacy API key but refuse to bind a colliding logical route
  // to whichever controller happened to be scanned first.
  for(const [key,owners] of candidates)if(owners.size>1){
    const rec=apiMap.get(key);
    if(rec){
      rec.linkedDbTables.clear();
      rec.controllerFile=null;
      rec.controllerMethod=null;
      methodChains.delete(key);
    }
  }

  /** @param {string} rawApiPath */
  const findMatchingKeys = (rawApiPath) => {
    const clean = normalizeRoutePath(String(rawApiPath || '').replace(/^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ANY)\s+/i, ''));
    const direct = keysByPath.get(clean);
    if (direct && direct.length > 0) return direct;
    // Only ThinkPHP convention handlers are indexed using lowercase actions.
    // Don't make unrelated HTTP routes case-insensitive.
    const convention=keysByPath.get(clean.toLowerCase())?.filter(k=>candidates.has(k));
    if(convention?.length)return convention;
    for (const stripped of getStrippedApiCandidates(clean, gatewayPrefixes)) {
      const hit = keysByPath.get(stripped);
      if (hit && hit.length > 0) return hit;
    }
    return [];
  };

  for (const call of sourceIndex.frontendApiCalls || []) {
    if (!call?.path) continue;
    const normP = normalizeRoutePath(call.path);
    const hits = findMatchingKeys(normP).filter(k => !call.method || call.method === 'ANY' || k.startsWith(call.method.toUpperCase()+' ') || k.startsWith('ANY '));
    const targets = hits.length > 0 ? hits.map((k) => apiMap.get(k)).filter(Boolean) : [ensureApi(call.method || 'ANY', normP, null, null)];
    for (const rec of targets) {
      if (!rec) continue;
      if (call.file) rec.frontendApiFiles.add(clean(call.file));
      if (call.fnName) rec.frontendFnNames.add(clean(call.fnName, 120));
    }
  }

  /** @type {Map<string, string[]>} */
  const xmlByMapper = new Map();
  for (const x of sourceIndex.mybatisXmlLinks || []) {
    if (x?.mapperFile && x?.file) {
      const arr = xmlByMapper.get(x.mapperFile) || [];
      if (!arr.includes(x.file)) arr.push(x.file);
      xmlByMapper.set(x.mapperFile, arr);
    }
  }

  /** @type {Array<Record<string, any>>} */
  const serviceChains = [];
  const seenChain = new Set();
  const chainedControllers = new Set();

  const linkedKeys = new Set();
  let chainsTruncated = false;
  /** @param {string} key @param {import('./component-links.mjs').ComponentLink} [link] */
  function addChain(key, link) {
    const rec = apiMap.get(key);
    if (!rec) return;
    const route = link?.route || null;
    const entry = route ? routesObj[route] : null;
    if (route && entry) {
      rec.linkedRoutes.add(route);
      for (const sp of entry.uiSpecs || entry.coveringSpecs || []) rec.coveringSpecs.add(sp);
    }
    if (!rec.controllerFile) return;
    const site = link?.site;
    const viewFile = link?.viewFile ? clean(link.viewFile) : null;
    const frontendApiFile = site?.file ? clean(site.file) : null;
    const apiFnName = site?.fnName ? clean(site.fnName, 120) : null;
    const id = JSON.stringify([key, route, viewFile, frontendApiFile, apiFnName]);
    if (seenChain.has(id)) return;
    if (serviceChains.length >= MAX_SERVICE_CHAINS) { chainsTruncated = true; return; }
    seenChain.add(id);
    chainedControllers.add(rec.controllerFile);
    linkedKeys.add(key);
    const method = methodChains.get(key);
    const ch = method || javaDbChain.resolveChainForBackendFile(rec.controllerFile);
    // Historical FastAdmin index chains also describe the whole JS table page.
    // Preserve that separate, low-confidence view for consumers of v5.
    const pageScope=rec.controllerFile.endsWith('.php') && !!entry && apiFnName==='index_url';
    const fileScope=rec.controllerFile.endsWith('.php') && !method;
    const legacy=pageScope||fileScope?javaDbChain.resolveChainForBackendFile(rec.controllerFile):null;
    const xmlFiles = method?.xmlFiles || [...new Set(ch.mappers.flatMap((/** @type {string} */ m) => xmlByMapper.get(m) || []))].sort(cmp);
    serviceChains.push({
      route, viewFile, apiMethod: rec.method, apiPath: rec.path, frontendApiFile, apiFnName,
      ...(site?.helperFnName ? {helperFnName:cleanGraphStr(site.helperFnName,120)} : {}),
      evidence: link?.evidence || method?.evidence || 'C', through: link?.through || 'backend-method',
      viewLine: link?.viewLine || null, apiLine: site?.line || null, controllerLine: method?.controllerLine || null,
      backendEvidence: legacy?'D':method?.evidence || 'C', partial: !!legacy || link?.evidence==='D' || (method?.partial ?? true),
      controllerFile: rec.controllerFile, controllerMethod: rec.controllerMethod,
      ...(method?.implementation?{implementation:method.implementation}:{}),
      serviceFiles: [...(legacy||ch).services].sort(cmp), feignFiles: [...ch.crossServiceTargets].sort(cmp),
      mapperFiles: [...(legacy||ch).mappers].sort(cmp), xmlFiles,
      ...(legacy ? {tableScope:'file-candidate',methodTables:[...rec.linkedDbTables].sort(cmp)} : {}),
      dbTables: [...(legacy?.tables||rec.linkedDbTables)].sort(cmp),
      coveringSpecs: [...(entry?.uiSpecs || entry?.coveringSpecs || [])].sort(cmp),
    });
  }

  for (const link of componentLinks(sourceIndex, routesObj, routeSites, findMatchingKeys)) addChain(link.key, link);
  for (const key of methodChains.keys()) if (!linkedKeys.has(key)) addChain(key);

  // Emit 1 representative chain for backend-only PHP controllers (e.g. REST /api controllers) with DB/model links
  /** @type {Map<string, any>} */
  const unlinkedPhpByCtrl = new Map();
  for (const rec of apiMap.values()) {
    const cf = rec.controllerFile;
    if (!cf || !/\.php$/i.test(cf) || chainedControllers.has(cf)) continue;
    const prev = unlinkedPhpByCtrl.get(cf);
    if (!prev || (/\/index$/i.test(rec.path) && !/\/index$/i.test(prev.path)) || (!/\/index$/i.test(prev.path) && cmp(rec.path, prev.path) < 0)) {
      unlinkedPhpByCtrl.set(cf, rec);
    }
  }
  for (const cf of [...unlinkedPhpByCtrl.keys()].sort(cmp)) {
    if (serviceChains.length >= MAX_SERVICE_CHAINS) { chainsTruncated = true; break; }
    const rec = unlinkedPhpByCtrl.get(cf);
    const ch = javaDbChain.resolveChainForBackendFile(cf);
    if (ch.services.length === 0 && ch.mappers.length === 0 && ch.tables.length === 0) continue;
    serviceChains.push({
      route: rec.path,
      viewFile: null,
      apiMethod: rec.method,
      apiPath: rec.path,
      frontendApiFile: null, apiFnName: null, evidence: 'C', through: 'backend-method',
      controllerFile: cf,
      controllerMethod: rec.controllerMethod,
      serviceFiles: [...ch.services].sort(cmp),
      feignFiles: [],
      mapperFiles: [...ch.mappers].sort(cmp),
      xmlFiles: [],
      dbTables: [...new Set(ch.tables)].sort(cmp), tableScope:'file-candidate',methodTables:[],partial:true,backendEvidence:'D',
      coveringSpecs: [...rec.coveringSpecs].sort(cmp),
    });
  }

  for (const rec of apiMap.values()) {
    for (const cand of [rec.path, ...getStrippedApiCandidates(rec.path, gatewayPrefixes)]) {
      const verbs = rec.method === 'ANY' ? ['GET','POST','PUT','PATCH','DELETE','ANY'] : [rec.method,'ANY'];
      for (const key of [cand, ...verbs.map(v => v + ' ' + cand)]) {
        for (const sp of apiToSpecs.get(key) || []) rec.coveringSpecs.add(sp);
      }
    }
  }

  /** @type {Record<string, any>} */
  const apis = {};
  for (const k of [...apiMap.keys()].sort(cmp)) {
    const r = apiMap.get(k);
    if (!r) continue;
    apis[k] = {
      method: r.method,
      path: r.path,
      controllerFile: r.controllerFile,
      controllerMethod: r.controllerMethod,
      ...(methodChains.get(k)?.implementation?{implementation:methodChains.get(k).implementation}:{}),
      ...(candidates.get(k)?.size>1?{handlerCandidates:[...candidates.get(k).values()],partial:true,backendEvidence:'UNKNOWN'}:{}),
      ...(methodChains.has(k) ? { controllerLine: methodChains.get(k).controllerLine, partial: methodChains.get(k).partial, backendEvidence: methodChains.get(k).evidence } : {}),
      frontendApiFiles: [...r.frontendApiFiles].sort(cmp),
      frontendFnNames: [...r.frontendFnNames].sort(cmp),
      linkedRoutes: [...r.linkedRoutes].sort(cmp),
      linkedDbTables: [...r.linkedDbTables].sort(cmp),
      crossServiceTargets: [...r.crossServiceTargets].sort(cmp),
      coveringSpecs: [...r.coveringSpecs].sort(cmp),
    };
  }
  for (const ch of serviceChains) {
    const key = ch.apiMethod + ' ' + ch.apiPath;
    ch.coveringSpecs = [...new Set([...ch.coveringSpecs, ...(apis[key]?.coveringSpecs || [])])].sort(cmp);
  }
  serviceChains.sort((a, b) => cmp(a.route || '', b.route || '') || cmp(a.apiPath, b.apiPath) ||
    cmp(a.apiMethod,b.apiMethod) || cmp(a.viewFile || '', b.viewFile || '') || cmp(a.controllerFile || '', b.controllerFile || ''));

  const crossServiceBridges = {
    feignCount: (sourceIndex.feignBridges || []).length,
    feignLinkedCount: (sourceIndex.feignBridges || []).filter((/** @type {any} */ b) => Boolean(b?.implFile)).length,
    dubboCount: (sourceIndex.dubboServices || []).length,
    mqCount: (sourceIndex.mqEdges || []).length,
    xxlJobCount: (sourceIndex.xxlJobs || []).length,
    mybatisStatementsCount: (sourceIndex.mybatisXmlLinks || []).reduce(
      (/** @type {number} */ sum, /** @type {any} */ x) => sum + (Array.isArray(x?.statements) ? x.statements.length : 0),
      0
    ),
  };

  return { apis, serviceChains, crossServiceBridges, chainsTruncated };
}
