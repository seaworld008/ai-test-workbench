// @ts-check
import { createRoutePatternMatcher, normalizeRoutePath } from '../codemap/adapters.mjs';
import { sanitizeUntrustedDomText } from './safety.mjs';

/**
 * Extracts normalized pathname and stripped gateway suffixes for cross-layer API matching.
 * @param {string} rawEndpoint
 * @returns {{ fullPath: string, suffixCandidates: string[] }}
 */
function normalizeApiCandidates(rawEndpoint) {
  const noMethod = String(rawEndpoint || '')
    .trim()
    .replace(/^(?:GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)\s+/i, '');
  let pathname = noMethod;
  try {
    pathname = new URL(noMethod, 'http://placeholder.local').pathname;
  } catch {
    pathname = noMethod.split('?')[0];
  }
  const clean = normalizeRoutePath(pathname);
  const candidates = [clean];
  for (const prefix of ['/admin-api/platform-api', '/admin-api', '/platform-api', '/api']) {
    if (clean.startsWith(`${prefix}/`) && clean.length > prefix.length + 1) {
      candidates.push(clean.slice(prefix.length));
    }
  }
  return { fullPath: clean, suffixCandidates: [...new Set(candidates)] };
}

/**
 * Reconciles live runtime `explore` topology against a Living CodeMap v5 index (Static <-> Runtime):
 * computes frontend route coverage, backend/frontend API coverage, and broken lazy module hints.
 * Returns `null` when no valid `codeMap` is available.
 * @param {any} topology
 * @param {any} codeMap
 */
export function reconcileExploreWithCodeMap(topology, codeMap) {
  if (!codeMap || typeof codeMap !== 'object') return null;

  const routeMap = codeMap.routes && typeof codeMap.routes === 'object' ? codeMap.routes : {};
  const staticRouteEntries = Object.entries(routeMap).filter(
    ([, rec]) => rec && (rec.source === 'static' || rec.source === 'hybrid' || Boolean(rec.frontendFile))
  );
  const staticRoutes = staticRouteEntries.map(([r]) => normalizeRoutePath(r));
  const matchStaticRoute = createRoutePatternMatcher(staticRoutes);

  const runtimeRoutes = [
    ...new Set(
      (topology?.pages || [])
        .map((/** @type {any} */ p) => normalizeRoutePath(String(p?.route || '')))
        .filter((/** @type {string} */ r) => r && r !== '/')
    ),
  ];

  /** @type {Set<string>} */
  const matchedStaticRouteSet = new Set();
  /** @type {string[]} */
  const runtimeOnlyRoutes = [];

  for (const rt of runtimeRoutes) {
    const matched = matchStaticRoute(rt);
    if (staticRoutes.includes(matched)) {
      matchedStaticRouteSet.add(matched);
    } else {
      runtimeOnlyRoutes.push(rt);
    }
  }

  const staticUncoveredRoutes = staticRoutes.filter((r) => !matchedStaticRouteSet.has(r));
  const routeCoveragePct =
    staticRoutes.length > 0 ? Math.round((matchedStaticRouteSet.size / staticRoutes.length) * 1000) / 10 : null;

  const apiMap = codeMap.apis && typeof codeMap.apis === 'object' ? codeMap.apis : {};
  const staticApiKeys = Object.keys(apiMap);
  /** @type {Map<string, string[]>} */
  const staticBySuffix = new Map();
  for (const k of staticApiKeys) {
    const cands = normalizeApiCandidates(k);
    for (const suf of cands.suffixCandidates) {
      let arr = staticBySuffix.get(suf);
      if (!arr) {
        arr = [];
        staticBySuffix.set(suf, arr);
      }
      arr.push(k);
    }
  }

  const runtimeEndpoints = [
    ...new Set(
      (topology?.endpoints || [])
        .map((/** @type {any} */ ep) => String(ep?.method || 'ANY').toUpperCase() + ' ' + normalizeApiCandidates(ep?.endpoint || '').fullPath)
        .filter((/** @type {string} */ p) => p && p !== '/')
    ),
  ];

  /** @type {Set<string>} */
  const matchedStaticApiSet = new Set();
  /** @type {string[]} */
  const runtimeOnlyApis = [];

  for (const ep of runtimeEndpoints) {
    const [verb, endpoint] = ep.split(' ');
    const { suffixCandidates } = normalizeApiCandidates(endpoint);
    /** @type {string[]} */
    let hits = [];
    for (const suf of suffixCandidates) {
      const m = staticBySuffix.get(suf);
      if (m && m.length > 0) hits.push(...m.filter(k => verb === 'ANY' || k.startsWith(verb + ' ') || k.startsWith('ANY ') || !k.includes(' ')));
    }
    if (hits.length > 0) {
      for (const h of hits) matchedStaticApiSet.add(h);
    } else {
      runtimeOnlyApis.push(endpoint);
    }
  }

  const staticUncoveredApis = staticApiKeys.filter((k) => !matchedStaticApiSet.has(k));
  const apiCoveragePct =
    staticApiKeys.length > 0 ? Math.round((matchedStaticApiSet.size / staticApiKeys.length) * 1000) / 10 : null;

  const staticFiles = staticRouteEntries
    .map(([, rec]) => String(rec?.frontendFile || '').replace(/\\/g, '/'))
    .filter(Boolean);

  /** @type {Array<{ route: string, moduleSpecifier: string, matchedStaticFile: string | null, status: 'missing-in-static' | 'matched-file-present' }>} */
  const brokenModuleDiagnostics = [];
  /** @type {Set<string>} */
  const seenModDiag = new Set();

  const inspectMsg = (/** @type {string} */ route, /** @type {string} */ msg) => {
    const m = String(msg || '').match(/Cannot find module ['"]([^'"]+)['"]/i);
    if (!m) return;
    const modSpec = m[1].replace(/\/{2,}/g, '/').replace(/^\.\//, '');
    const key = `${route}::${modSpec}`;
    if (seenModDiag.has(key)) return;
    seenModDiag.add(key);
    const hitFile = staticFiles.find((f) => f.includes(modSpec.replace(/\.(?:vue|jsx?|tsx?)$/, ''))) || null;
    brokenModuleDiagnostics.push({
      route,
      moduleSpecifier: sanitizeUntrustedDomText(m[1]),
      matchedStaticFile: hitFile,
      status: hitFile ? 'matched-file-present' : 'missing-in-static',
    });
  };

  for (const p of topology?.pages || []) {
    for (const errMsg of p?.pageErrors || []) inspectMsg(String(p?.route || '/'), errMsg);
  }
  for (const c of topology?.consoleErrors || []) {
    const r = typeof c === 'string' ? '/' : String(c?.route || '/');
    const msg = typeof c === 'string' ? c : String(c?.message || c || '');
    inspectMsg(r, msg);
  }
  for (const br of topology?.brokenRoutes || []) {
    inspectMsg(String(br?.route || '/'), String(br?.reason || ''));
  }

  return {
    staticRoutesTotal: staticRoutes.length,
    runtimeRoutesTotal: runtimeRoutes.length,
    matchedRoutesCount: matchedStaticRouteSet.size,
    routeCoveragePct,
    runtimeOnlyRoutes: runtimeOnlyRoutes.slice(0, 40),
    staticUncoveredRoutesCount: staticUncoveredRoutes.length,
    staticUncoveredRoutes: staticUncoveredRoutes.slice(0, 40),
    staticApisTotal: staticApiKeys.length,
    runtimeApisTotal: runtimeEndpoints.length,
    matchedApisCount: matchedStaticApiSet.size,
    apiCoveragePct,
    runtimeOnlyApis: runtimeOnlyApis.slice(0, 40),
    staticUncoveredApisCount: staticUncoveredApis.length,
    staticUncoveredApis: staticUncoveredApis.slice(0, 40),
    brokenModuleDiagnostics,
  };
}

/**
 * Renders Static <-> Runtime Reconciliation Markdown summary for `system-overview.md`.
 * @param {ReturnType<typeof reconcileExploreWithCodeMap>} rec
 * @param {string} [lang]
 */
export function renderReconciliationMarkdown(rec, lang = 'zh') {
  if (!rec) return '';
  const isZh = lang === 'zh';
  const lines = [
    isZh ? '## 7. 源码图谱 ↔ 运行时动态双向对账 (Static ↔ Runtime)' : '## 7. Static CodeMap <-> Runtime Reconciliation',
    '',
    isZh
      ? `- **前端路由覆盖率**：已命中 \`${rec.matchedRoutesCount} / ${rec.staticRoutesTotal}\` 条静态路由（\`${rec.routeCoveragePct ?? '-'}%\`）；仅运行时发现路由 \`${rec.runtimeOnlyRoutes.length}\` 条（常见为后端动态下发菜单），静态未触达路由 \`${rec.staticUncoveredRoutesCount}\` 条。`
      : `- **Frontend Route Coverage**: Matched \`${rec.matchedRoutesCount} / ${rec.staticRoutesTotal}\` static routes (\`${rec.routeCoveragePct ?? '-'}%\`); runtime-only routes \`${rec.runtimeOnlyRoutes.length}\` (typically backend-driven menus); unvisited static routes \`${rec.staticUncoveredRoutesCount}\`.`,
    isZh
      ? `- **API 端点覆盖率**：已命中 \`${rec.matchedApisCount} / ${rec.staticApisTotal}\` 个静态 API（\`${rec.apiCoveragePct ?? '-'}%\`），运行时独有端点 \`${rec.runtimeOnlyApis.length}\` 个，静态未触发端点 \`${rec.staticUncoveredApisCount}\` 个。`
      : `- **API Endpoint Coverage**: Matched \`${rec.matchedApisCount} / ${rec.staticApisTotal}\` static APIs (\`${rec.apiCoveragePct ?? '-'}%\`); runtime-only APIs \`${rec.runtimeOnlyApis.length}\`; unvisited static APIs \`${rec.staticUncoveredApisCount}\`.`,
  ];

  if (rec.brokenModuleDiagnostics.length > 0) {
    lines.push(
      isZh ? '- **运行时缺模块 ↔ 源码对照**：' : '- **Missing Lazy Module Diagnostics**:'
    );
    for (const d of rec.brokenModuleDiagnostics) {
      lines.push(
        `  - \`${d.route}\` -> \`${d.moduleSpecifier}\` (${d.matchedStaticFile ? `source: ${d.matchedStaticFile}` : 'not found in static frontend files'})`
      );
    }
  }

  lines.push('');
  return lines.join('\n');
}
