// @ts-check
import { compareCodeUnit, normalizeRepoFilePath, parseLineRange, sanitizeGraphMetadataText } from './cbm-response.mjs';

export { compareCodeUnit, extractCypherRows, normalizeRepoFilePath, sanitizeGraphMetadataText } from './cbm-response.mjs';

const JAVA_OBJECT_METHODS = new Set(['getClass', 'equals', 'hashCode', 'toString', 'clone', 'wait', 'notify', 'notifyAll']);
const IGNORED_INFRA_CLIENT_RE = /(?:Obs|Oss|S3|File|Ftp|Sftp|Mail|Sms|Minio|Local|Redis|Cache|Http)Client\.java$/i;
const FRAMEWORK_HUB_RE = /(?:\/framework\/|(?:BaseMapper|BaseDao|BaseService|BaseController|CrudRepository|JpaRepository|IService)[A-Za-z0-9_]*\.java$)/i;
const moduleKeyOf = (/** @type {string} */ f) => {
  const segs = String(f || '').split('/').filter(Boolean);
  const srcIdx = segs.indexOf('src');
  if (srcIdx === 0) return 'src';
  if (srcIdx > 0) return segs.slice(0, Math.min(srcIdx, 2)).join('/');
  return segs.length >= 2 ? `${segs[0]}/${segs[1]}` : segs[0] || '';
};

/**
 * @typedef {{ id: string; name: string; kind: string; file: string; startLine: number; endLine: number; exported?: boolean }} NormalizedGraphSymbol
 * @typedef {{ fromId: string; toId: string; fromFile: string; toFile: string; kind: string; confidence: number }} NormalizedCallEdge
 * @typedef {{ controllerFile: string; controllerMethod: string; httpMethod?: string; routePath?: string; serviceMethods: string[]; mapperMethods: string[]; tables: string[]; crossServiceTargets: string[] }} NormalizedControllerChain
 * @typedef {{ clean: boolean; complete?: boolean; parsePartialFiles: string[]; skippedFiles: string[]; unresolvedRatio: number }} GraphCoverage
 * @typedef {{ meta: { provider: string; version: string | null; binarySha256: string | null; mode: 'enriched' | 'builtin-fallback'; degradedReason?: string; coverage: GraphCoverage }; symbols: NormalizedGraphSymbol[]; callEdges: NormalizedCallEdge[]; controllerChains: NormalizedControllerChain[]; fileSymbols: Record<string, { symbols: string[]; outboundCalls: string[]; inboundCallers: string[] }> }} NormalizedGraphSnapshot
 */

/**
 * Normalizes CBM `check_index_coverage` and `index_repository` diagnostics into canonical coverage telemetry.
 * @param {any} rawCoverage
 * @param {any} [rawIndexResult]
 * @param {string} [repoPrefix]
 */
export function normalizeCoverageReport(rawCoverage, rawIndexResult = null, repoPrefix = '') {
  /** @type {Set<string>} */
  const parsePartialSet = new Set();
  /** @type {Set<string>} */
  const skippedSet = new Set();
  const metadata = rawCoverage?.metadata;
  let complete = Boolean(rawCoverage && typeof rawCoverage === 'object' && (
    Array.isArray(rawCoverage.scopes) || Array.isArray(rawCoverage.paths) ||
    Array.isArray(rawCoverage.parsePartialFiles) || Array.isArray(rawCoverage.parse_partial_files)
  )) && !rawCoverage?.path_has_more && metadata?.generation_matches !== false
    && metadata?.hash_records_complete !== false
    && (!metadata?.recording_status || metadata.recording_status === 'complete');
  const addList = (/** @type {unknown} */ items, /** @type {Set<string>} */ target) => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      const p = typeof item === 'string' ? item : item && typeof item === 'object' ? /** @type {any} */ (item).path || /** @type {any} */ (item).file || /** @type {any} */ (item).file_path : '';
      const norm = normalizeRepoFilePath(p, '', repoPrefix);
      if (norm) target.add(norm);
    }
  };

  if (rawCoverage && typeof rawCoverage === 'object') {
    addList(rawCoverage.parsePartialFiles || rawCoverage.parse_partial_files, parsePartialSet);
    addList(rawCoverage.skippedFiles || rawCoverage.skipped_files, skippedSet);
    const inspectEntry = (/** @type {any} */ entry) => {
      if (!entry || typeof entry !== 'object') return;
      const st = String(entry.kind || entry.status || '').toLowerCase();
      const fp = normalizeRepoFilePath(entry.path || entry.requested_path || entry.file || entry.file_path, '', repoPrefix);
      if (!fp) return;
      if (st.includes('partial') || st.includes('unusable') || st.includes('error')) parsePartialSet.add(fp);
      else if (st.includes('skip') || st.includes('ignored') || st.includes('missing') || st.includes('not_indexed')) skippedSet.add(fp);
    };
    for (const entry of Array.isArray(rawCoverage.paths) ? rawCoverage.paths : []) inspectEntry(entry);
    for (const sc of Array.isArray(rawCoverage.scopes) ? rawCoverage.scopes : []) {
      if (sc?.truncated || sc?.total > (sc?.entries?.length ?? 0)) complete = false;
      for (const entry of Array.isArray(sc?.entries) ? sc.entries : []) inspectEntry(entry);
    }
  }

  let totalFiles = 0;
  let reportedPartialCount = 0;
  let reportedSkippedCount = 0;
  if (rawIndexResult && typeof rawIndexResult === 'object') {
    totalFiles = Number(rawIndexResult.files_indexed || rawIndexResult.filesIndexed || 0);
    reportedPartialCount = Number(rawIndexResult.parse_partial_count ?? rawIndexResult.parse_partial?.count ?? 0)
      + Number(rawIndexResult.parse_unusable_count ?? rawIndexResult.parse_unusable?.count ?? 0);
    reportedSkippedCount = Number(rawIndexResult.skipped_count ?? rawIndexResult.skipped?.count ?? 0)
      + Number(rawIndexResult.not_indexed_files_count ?? rawIndexResult.not_indexed_files?.count ?? rawIndexResult.ignored_files_total ?? 0)
      + Number(rawIndexResult.excluded?.count ?? 0);
    addList(rawIndexResult.parse_partial_files, parsePartialSet);
    addList(rawIndexResult.parse_partial?.files, parsePartialSet);
    addList(rawIndexResult.parse_unusable?.files, parsePartialSet);
    addList(rawIndexResult.skipped_files, skippedSet);
    addList(rawIndexResult.skipped?.files, skippedSet);
    addList(rawIndexResult.excluded?.dirs, skippedSet);
    addList(rawIndexResult.not_indexed_files?.files, skippedSet);
  }

  const parsePartialFiles = [...parsePartialSet].sort(compareCodeUnit);
  const skippedFiles = [...skippedSet].sort(compareCodeUnit);
  const partialCount = Math.max(reportedPartialCount, parsePartialFiles.length);
  const skippedCount = Math.max(reportedSkippedCount, skippedFiles.length);
  complete &&= partialCount === parsePartialFiles.length && skippedCount === skippedFiles.length
    && String(rawIndexResult?.status || '').toLowerCase() !== 'degraded';
  const denom = Math.max(1, totalFiles || parsePartialFiles.length + skippedFiles.length);
  const rawRatio =
    typeof rawCoverage?.unresolvedRatio === 'number'
      ? rawCoverage.unresolvedRatio
      : typeof rawCoverage?.unresolved_ratio === 'number'
        ? rawCoverage.unresolved_ratio
        : totalFiles > 0
          ? Number(((partialCount + skippedCount) / denom).toFixed(4))
          : (partialCount + skippedCount) / denom;
  return {
    clean: complete && partialCount === 0,
    complete,
    parsePartialFiles,
    skippedFiles,
    unresolvedRatio: Math.min(1, Math.max(0, Number.isFinite(rawRatio) ? rawRatio : 0)),
  };
}

/**
 * Synthesizes Java Controller -> Service/Impl -> Mapper/Feign call chains from normalized symbols and edges.
 * @param {NormalizedGraphSymbol[]} symbols
 * @param {NormalizedCallEdge[]} callEdges
 * @param {Map<string, { httpMethod?: string, routePath?: string }>} routeMetaBySymbol
 * @returns {NormalizedControllerChain[]}
 */
function buildControllerChains(symbols, callEdges, routeMetaBySymbol) {
  /** @type {Map<string, NormalizedGraphSymbol>} */
  const symById = new Map(symbols.map((s) => [s.id, s]));
  /** @type {Map<string, NormalizedCallEdge[]>} */
  const outByFrom = new Map();
  /** @type {Map<string, string[]>} */
  const implsByInterface = new Map();
  /** @type {Map<string, string[]>} */
  const overrideImplsByIfaceMethod = new Map();
  for (const edge of callEdges) {
    if (edge.kind === 'OVERRIDE') {
      const ov = overrideImplsByIfaceMethod.get(edge.toId) || [];
      if (!ov.includes(edge.fromId)) ov.push(edge.fromId);
      overrideImplsByIfaceMethod.set(edge.toId, ov);
      continue;
    }
    if (edge.kind === 'IMPLEMENTS') {
      const impls = implsByInterface.get(edge.toId) || [];
      impls.push(edge.fromId);
      implsByInterface.set(edge.toId, impls);
    }
    const out = outByFrom.get(edge.fromId) || [];
    out.push(edge);
    outByFrom.set(edge.fromId, out);
  }

  /** @type {NormalizedControllerChain[]} */
  const chains = [];
  for (const ctrl of symbols) {
    if (!/(?:Controller|Endpoint|Resource)\.(?:java|kt|ts|js)$/i.test(ctrl.file)) continue;
    if (ctrl.kind !== 'Method' && ctrl.kind !== 'Function') continue;
    /** @type {Set<string>} */
    const services = new Set();
    /** @type {Set<string>} */
    const mappers = new Set();
    /** @type {Set<string>} */
    const crossService = new Set();
    /** @type {Set<string>} */
    const visited = new Set([ctrl.id]);
    const queue = [{ id: ctrl.id, depth: 0 }];

    const ctrlMod = moduleKeyOf(ctrl.file);
    while (queue.length > 0) {
      const cur = queue.shift();
      if (!cur || cur.depth >= 4) continue;
      for (const edge of outByFrom.get(cur.id) || []) {
        const fromFile = edge.fromFile || symById.get(cur.id)?.file || '';
        const targetFile = edge.toFile || symById.get(edge.toId)?.file || '';
        if (targetFile && FRAMEWORK_HUB_RE.test(targetFile)) continue;
        if (edge.kind === 'CALLS' && edge.confidence < 0.5 && fromFile && targetFile && moduleKeyOf(fromFile) !== moduleKeyOf(targetFile)) continue;
        const isCrossService = edge.kind === 'HTTP_CALLS' || (/(?:Feign|Client|Rpc|Api)\.java$/i.test(targetFile) && !IGNORED_INFRA_CLIENT_RE.test(targetFile));
        if (isCrossService) { crossService.add(edge.toId); continue; }
        const sameCtrlMod = !ctrlMod || !targetFile || moduleKeyOf(targetFile) === ctrlMod;
        if (/(?:Mapper|Dao|Repository)\.(?:java|xml)$/i.test(targetFile)) { if (sameCtrlMod) mappers.add(edge.toId); }
        else if (/(?:Service|Manager|Handler|Biz)(?:Impl)?\.java$/i.test(targetFile)) services.add(edge.toId);
        if (!visited.has(edge.toId)) {
          visited.add(edge.toId); queue.push({ id: edge.toId, depth: cur.depth + 1 });
          const ovImpls = overrideImplsByIfaceMethod.get(edge.toId) || [];
          if (ovImpls.length <= 4) {
            for (const ovImpl of ovImpls) {
              const ovFile = symById.get(ovImpl)?.file || (ovImpl.includes('#') ? ovImpl.split('#')[0] : '');
              if ((ovFile && FRAMEWORK_HUB_RE.test(ovFile)) || visited.has(ovImpl)) continue;
              visited.add(ovImpl); services.add(ovImpl); queue.push({ id: ovImpl, depth: cur.depth + 1 });
            }
          }
          const sep = edge.toId.includes('#') ? '#' : '.';
          const idx = edge.toId.lastIndexOf(sep);
          const implClasses = idx > 0 ? implsByInterface.get(edge.toId.slice(0, idx)) || [] : [];
          if (idx > 0 && implClasses.length <= 4) {
            const method = edge.toId.slice(idx + 1);
            for (const implClass of implClasses) {
              const implMethod = `${implClass.includes('#') ? implClass.split('#')[0] : implClass}${sep}${method}`;
              if (symById.has(implMethod) && !visited.has(implMethod)) { visited.add(implMethod); services.add(implMethod); queue.push({ id: implMethod, depth: cur.depth + 1 }); }
            }
          }
        }
      }
    }

    const routeMeta = routeMetaBySymbol.get(ctrl.id) || routeMetaBySymbol.get(`${ctrl.file}#${ctrl.name}`);
    if (services.size > 0 || mappers.size > 0 || crossService.size > 0 || routeMeta) {
      chains.push({
        controllerFile: ctrl.file,
        controllerMethod: ctrl.name,
        ...(routeMeta?.httpMethod ? { httpMethod: routeMeta.httpMethod } : {}),
        ...(routeMeta?.routePath ? { routePath: routeMeta.routePath } : {}),
        serviceMethods: [...services].sort(compareCodeUnit),
        mapperMethods: [...mappers].sort(compareCodeUnit),
        tables: [],
        crossServiceTargets: [...crossService].sort(compareCodeUnit),
      });
    }
  }
  return chains.sort((a, b) => compareCodeUnit(a.controllerFile, b.controllerFile) || compareCodeUnit(a.controllerMethod, b.controllerMethod));
}

/**
 * Normalizes raw CBM query responses into a deterministic, sanitized `NormalizedGraphSnapshot`.
 * @param {{ provider?: string; version?: string | null; binarySha256?: string | null; rawSymbols?: Array<Record<string, any>>; rawEdges?: Array<Record<string, any>>; rawRoutes?: Array<Record<string, any>>; coverage?: GraphCoverage; repoRoot?: string; repoPrefix?: string }} input
 * @returns {NormalizedGraphSnapshot}
 */
export function normalizeCbmGraphSnapshot(input) {
  const repoRoot = input.repoRoot || '';
  const repoPrefix = input.repoPrefix || '';
  /** @type {Map<string, NormalizedGraphSymbol>} */
  const symbolMap = new Map();

  for (const row of input.rawSymbols || []) {
    if (!row || typeof row !== 'object') continue;
    const file = normalizeRepoFilePath(row.file || row.file_path || row.path, repoRoot, repoPrefix);
    const rawName = sanitizeGraphMetadataText(row.name || '', 160);
    const rawId = sanitizeGraphMetadataText(row.id || row.qualified_name || row.qn, 256);
    const id = rawId || (file && rawName ? `${file}#${rawName}` : '');
    if (!id || !file) continue;
    const startLine = Math.max(0, Number.parseInt(String(row.startLine ?? row.start_line ?? 0), 10) || 0);
    const endLine = Math.max(startLine, Number.parseInt(String(row.endLine ?? row.end_line ?? startLine), 10) || startLine);
    symbolMap.set(id, {
      id,
      name: rawName || sanitizeGraphMetadataText(id.split(/[.:/#]/).pop(), 160),
      kind: sanitizeGraphMetadataText(row.kind || row.label || 'Symbol', 64),
      file,
      startLine,
      endLine,
      ...(typeof row.exported === 'boolean' ? { exported: row.exported } : {}),
    });
  }
  const symbols = [...symbolMap.values()].sort(
    (a, b) => compareCodeUnit(a.file, b.file) || a.startLine - b.startLine || compareCodeUnit(a.id, b.id)
  );

  /** @type {Map<string, NormalizedCallEdge>} */
  const edgeMap = new Map();
  /** @type {Map<string, { httpMethod?: string, routePath?: string }>} */
  const routeMeta = new Map();
  for (const row of input.rawEdges || []) {
    if (!row || typeof row !== 'object') continue;
    const kind = sanitizeGraphMetadataText(row.kind || row.type || 'CALLS', 64).toUpperCase();
    const rawConf = row.confidence !== undefined && row.confidence !== null && row.confidence !== '' ? Number(row.confidence) : NaN;
    const strategy = String(row.strategy || '').trim().toLowerCase();
    const fromFile = normalizeRepoFilePath(row.fromFile || row.from_file, repoRoot, repoPrefix);
    const toFile = normalizeRepoFilePath(row.toFile || row.to_file, repoRoot, repoPrefix);
    const fromName = sanitizeGraphMetadataText(row.fromName || row.from_name || '', 160);
    const toName = sanitizeGraphMetadataText(row.toName || row.to_name || '', 160);
    const fromId = sanitizeGraphMetadataText(row.fromId || row.from_id || row.source || row.from, 256) || (fromFile && fromName ? `${fromFile}#${fromName}` : '');
    const toId = sanitizeGraphMetadataText(row.toId || row.to_id || row.target || row.to, 256) || (toFile && toName ? `${toFile}#${toName}` : '');
    // Keep unique_name mapper calls (>=0.35) & high-conf Spring field suffix_match (>=0.5), drop low-conf noise & Object.*
    if (kind === 'CALLS' && Number.isFinite(rawConf)) {
      const targetShort = toName || (toId ? toId.split(/[.#:/]/).pop() || '' : '');
      if (rawConf < 0.35) continue;
      if (strategy === 'suffix_match' && rawConf < 0.5) continue;
      if (JAVA_OBJECT_METHODS.has(targetShort) && rawConf < 0.7) continue;
    }
    if (kind === 'HANDLES' && fromId && (toName || toId)) {
      const rp = sanitizeGraphMetadataText(row.routePath || row.path || toName || toId, 240);
      if (rp.startsWith('/')) routeMeta.set(fromId, { httpMethod: sanitizeGraphMetadataText(row.httpMethod || row.method, 16).toUpperCase() || undefined, routePath: rp });
      continue;
    }
    if (!fromId || !toId) continue;
    const key = `${fromId}\0${toId}\0${kind}`;
    if (edgeMap.has(key)) continue;
    edgeMap.set(key, {
      fromId,
      toId,
      fromFile: fromFile || symbolMap.get(fromId)?.file || '',
      toFile: toFile || symbolMap.get(toId)?.file || '',
      kind,
      confidence: Number.isFinite(rawConf) ? Math.min(1, Math.max(0, Number(rawConf.toFixed(3)))) : 0.9,
    });
  }
  const callEdges = [...edgeMap.values()].sort(
    (a, b) =>
      compareCodeUnit(a.fromFile, b.fromFile) || compareCodeUnit(a.fromId, b.fromId) ||
      compareCodeUnit(a.toFile, b.toFile) || compareCodeUnit(a.toId, b.toId) || compareCodeUnit(a.kind, b.kind)
  );

  for (const row of input.rawRoutes || []) {
    if (!row || typeof row !== 'object') continue;
    const rFile = normalizeRepoFilePath(row.file || row.file_path, repoRoot, repoPrefix);
    const rName = sanitizeGraphMetadataText(row.name || '', 160);
    const symId = sanitizeGraphMetadataText(row.symbolId || row.id || row.qualified_name, 256) || (rFile && rName ? `${rFile}#${rName}` : '');
    if (!symId) continue;
    routeMeta.set(symId, {
      httpMethod: sanitizeGraphMetadataText(row.httpMethod || row.method, 16).toUpperCase() || undefined,
      routePath: sanitizeGraphMetadataText(row.routePath || row.path || (rName.startsWith('/') ? rName : ''), 240) || undefined,
    });
  }

  /** @type {Map<string, { symbols: Set<string>, outboundCalls: Set<string>, inboundCallers: Set<string> }>} */
  const fileMap = new Map();
  const ensure = (/** @type {string} */ f) => {
    let e = fileMap.get(f);
    if (!e) { e = { symbols: new Set(), outboundCalls: new Set(), inboundCallers: new Set() }; fileMap.set(f, e); }
    return e;
  };
  for (const s of symbols) ensure(s.file).symbols.add(s.id);
  for (const e of callEdges) {
    if (e.fromFile) ensure(e.fromFile).outboundCalls.add(e.toId);
    if (e.toFile) ensure(e.toFile).inboundCallers.add(e.fromId);
  }
  /** @type {Record<string, { symbols: string[], outboundCalls: string[], inboundCallers: string[] }>} */
  const fileSymbols = {};
  for (const fk of [...fileMap.keys()].sort(compareCodeUnit)) {
    const entry = fileMap.get(fk);
    if (entry) {
      fileSymbols[fk] = {
        symbols: [...entry.symbols].sort(compareCodeUnit),
        outboundCalls: [...entry.outboundCalls].sort(compareCodeUnit),
        inboundCallers: [...entry.inboundCallers].sort(compareCodeUnit),
      };
    }
  }

  const baseCov = input.coverage || { clean: true, parsePartialFiles: [], skippedFiles: [], unresolvedRatio: 0 };
  const gapCnt = (baseCov.parsePartialFiles?.length || 0) + (baseCov.skippedFiles?.length || 0);
  const coverage = baseCov.unresolvedRatio >= 1 && fileMap.size > gapCnt
    ? { ...baseCov, unresolvedRatio: Number((gapCnt / Math.max(1, fileMap.size)).toFixed(4)) }
    : baseCov;
  return {
    meta: { provider: input.provider || 'codebase-memory-mcp', version: input.version ?? null, binarySha256: input.binarySha256 ?? null, mode: 'enriched', coverage },
    symbols, callEdges, controllerChains: buildControllerChains(symbols, callEdges, routeMeta), fileSymbols,
  };
}

/** Produces a deterministic empty `builtin-fallback` `NormalizedGraphSnapshot`. @param {string} degradedReason @param {{ provider?: string, version?: string | null, binarySha256?: string | null }} [meta] @returns {NormalizedGraphSnapshot} */
export function createFallbackGraphSnapshot(degradedReason, meta = {}) {
  return {
    meta: {
      provider: meta.provider || 'codebase-memory-mcp', version: meta.version ?? null, binarySha256: meta.binarySha256 ?? null,
      mode: 'builtin-fallback', degradedReason: sanitizeGraphMetadataText(degradedReason, 320) || 'external-engine-unavailable',
      coverage: { clean: false, parsePartialFiles: [], skippedFiles: [], unresolvedRatio: 1 },
    },
    symbols: [], callEdges: [], controllerChains: [], fileSymbols: {},
  };
}
