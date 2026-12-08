// @ts-check
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { loadAndValidateAitestConfigFile } from '../core/config.mjs';
import { SCHEMA_VERSIONS } from '../core/version.mjs';
import { buildLabeledRepoRoots, collectSpringAutoConfigRegistry } from '../impact/global-infra-guard.mjs';
import { canonicalAtlasInput } from '../mcp/security.mjs';
import { buildGraphImpactIndex, loadGraphImpactIndex } from '../impact/graph-index.mjs';
import { serializeGraphImpactIndex } from '../impact/graph-index-codec.mjs';
import { DEFAULT_PER_REPO_SCAN_FILES, indexQaSpecs, indexRepositoriesSource } from './adapters.mjs';
import { generateDataAtlasHtml } from './atlas-viewer.mjs';
import { computeBlastRadius } from './blast-radius.mjs';
import { buildLivingDataAtlas, generateDataAtlasMarkdown } from './data-atlas.mjs';
import { assessMapFreshness, buildMapEvolution, buildMapSnapshot, collectRepoRevisions, generateMapChangelogMarkdown } from './evolution.mjs';
import { buildFeatureMap, generateFeatureMapMarkdown } from './feature-map.mjs';
import { mergeLivingCodeMap } from './merger.mjs';
import { buildMetricsCookbook, buildSuggestedSemanticRules, generateMetricsCookbookMarkdown, matchMetricQuestion } from './metric-cookbook.mjs';
import { generateOnboardingMarkdown } from './onboarding.mjs';
import { queryGraphComposite, resolveGraphSnapshot } from './providers/registry.mjs';
import { buildCompositeCodeMapQuery } from './query.mjs';
import { generateLivingSystemMapMarkdown, syncImpactMapFromCodeMap } from './reporter.mjs';
import { loadSchemaSnapshot, loadSemanticRules } from './schema-ingest.mjs';

export { buildCompositeCodeMapQuery };

/** @param {string} filePath @returns {any} */
function readJsonOptional(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

/** @param {string | null | undefined} raw @param {string} defaultRoot @param {string} qaDir @returns {string} */
function resolveOptionalFile(raw, defaultRoot, qaDir) {
  if (!raw || !String(raw).trim()) return '';
  if (path.isAbsolute(raw)) return raw;
  const s = String(raw).trim();
  if (path.isAbsolute(s)) return s;
  const fromCwd = path.resolve(process.cwd(), s);
  if (fs.existsSync(fromCwd)) return fromCwd;
  const fromParent = path.resolve(defaultRoot, s);
  return fs.existsSync(fromParent) ? fromParent : path.resolve(qaDir, s);
}

/** @param {string | string[] | undefined} raw @param {string} baseDir @returns {string[]} */
function parseRepoEntries(raw, baseDir) {
  if (!raw) return [];
  const items = Array.isArray(raw) ? raw : [raw];
  /** @type {string[]} */
  const out = [];
  for (const item of items) {
    const s = String(item || '').trim();
    if (!s) continue;
    const direct = path.isAbsolute(s) ? s : path.resolve(baseDir, s);
    if (fs.existsSync(direct)) {
      out.push(direct);
    } else if (s.includes(',')) {
      for (const part of s.split(',').map((p) => p.trim()).filter(Boolean)) {
        out.push(path.isAbsolute(part) ? part : path.resolve(baseDir, part));
      }
    } else {
      out.push(direct);
    }
  }
  return [...new Set(out)];
}

/**
 * Builds deterministic `{ path, label }` repo specs matching `indexRepositoriesSource` multi-repo labeling.
 * @param {string[]} repos
 * @returns {Array<{ path: string, label: string }>}
 */
function buildLabeledRepoSpecs(repos) {
  const used = new Set();
  return (repos || []).map((r) => {
    const resolved = path.resolve(r);
    const base = path.basename(resolved) || 'repo';
    let label = base;
    for (let idx = 2; used.has(label); idx += 1) label = `${base}-${idx}`;
    used.add(label);
    return { path: resolved, label };
  });
}

/**
 * Resolves `sourceRepos`, `maxScanFiles`, `apiPrefixes`, and `codeMap` engine config without mutating locked config.
 * @param {string} qaDir
 * @param {any} existingMap
 * @param {{ repoDir?: string, repo?: string | string[], repos?: string[], maxScanFiles?: number, apiPrefixes?: string[], engine?: string }} options
 */
export function resolveCodeMapInputs(qaDir, existingMap, options) {
  const defaultRoot = path.dirname(qaDir);
  const cfgRes = loadAndValidateAitestConfigFile(qaDir);
  const cfg = cfgRes.config;

  const explicitRepos = [
    ...parseRepoEntries(options.repos, process.cwd()),
    ...parseRepoEntries(options.repo, process.cwd()),
    ...parseRepoEntries(options.repoDir, process.cwd()),
  ];
  const cfgRepos = (cfg.sourceRepos || []).map((/** @type {string} */ entry) => {
    if (path.isAbsolute(entry)) return entry;
    const fromParent = path.resolve(defaultRoot, entry);
    return fs.existsSync(fromParent) ? fromParent : path.resolve(qaDir, entry);
  });
  const metaRepos = Array.isArray(existingMap?.meta?.sourceRepos)
    ? existingMap.meta.sourceRepos.filter((/** @type {string} */ p) => typeof p === 'string' && fs.existsSync(p))
    : [];

  const sourceRepos = explicitRepos.length > 0
    ? [...new Set(explicitRepos)]
    : cfgRepos.length > 0
      ? [...new Set(cfgRepos)]
      : metaRepos.length > 0
        ? [...new Set(metaRepos)]
        : [defaultRoot];

  const maxScanFiles = options.maxScanFiles || cfg.maxScanFiles || existingMap?.meta?.maxScanFiles || DEFAULT_PER_REPO_SCAN_FILES;
  const apiPrefixes = [...new Set([...(options.apiPrefixes || []), ...(cfg.apiPrefixes || [])])];
  const codeMapConfig = cfg.codeMap || {};
  const engine = String(options.engine || codeMapConfig.engine || 'auto').trim() || 'auto';
  const schemaPath = resolveOptionalFile(/** @type {any} */ (options).schemaPath || codeMapConfig.schemaPath, defaultRoot, qaDir);
  const semanticRulesPath = resolveOptionalFile(/** @type {any} */ (options).semanticRulesPath || codeMapConfig.semanticRulesPath, defaultRoot, qaDir);
  return { sourceRepos, maxScanFiles, apiPrefixes, engine, codeMapConfig, schemaPath, semanticRulesPath };
}

/**
 * Synchronizes Living Code Map v5 + Living Data & Semantic Atlas v1 under `<qaDir>/knowledge/`.
 * @param {string} qaDir
 * @param {{
 *   lang?: string,
 *   repoDir?: string,
 *   repo?: string | string[],
 *   repos?: string[],
 *   maxScanFiles?: number,
 *   apiPrefixes?: string[],
 *   engine?: 'auto' | 'builtin' | 'codebase-memory-mcp' | string,
 *   query?: string,
 *   providerId?: string,
 *   providerCtx?: Record<string, any>,
 *   strictEngine?: boolean,
 *   graphSnapshot?: import('./providers/cbm-normalizer.mjs').NormalizedGraphSnapshot | null,
 *   skipWriteIfUnchanged?: boolean,
 *   syncImpact?: boolean | 'force',
 *   force?: boolean,
 *   atlasRoots?: string[],
 *   schemaPath?: string,
 *   semanticRulesPath?: string,
 *   noHtml?: boolean,
 *   ask?: string,
 *   blast?: string,
 * }} [options]
 */
export async function syncLivingCodeMap(qaDir, options = {}) {
  const lang = options.lang === 'zh' ? 'zh' : 'en';
  const knowledgeDir = path.join(qaDir, 'knowledge');
  const codeMapPath = path.join(knowledgeDir, 'code-map.json');
  const systemMapMdPath = path.join(knowledgeDir, 'SYSTEM_MAP.md');
  const graphImpactIndexPath = path.join(knowledgeDir, 'graph-impact-index.json');
  const dataAtlasPath = path.join(knowledgeDir, 'data-atlas.json');
  const dataAtlasMdPath = path.join(knowledgeDir, 'DATA_ATLAS.md');
  const atlasViewerPath = path.join(knowledgeDir, 'atlas-viewer.html');
  const featureMapPath = path.join(knowledgeDir, 'feature-map.json');
  const cookbookPath = path.join(knowledgeDir, 'metrics-cookbook.json');
  const evolutionPath = path.join(knowledgeDir, 'map-evolution.json');
  const snapshotPath = path.join(knowledgeDir, 'map-snapshot.json');
  const v690Paths = {
    featureMapPath,
    featureMapMdPath: path.join(knowledgeDir, 'FEATURE_MAP.md'),
    metricsCookbookPath: cookbookPath,
    metricsCookbookMdPath: path.join(knowledgeDir, 'METRICS_COOKBOOK.md'),
    suggestedSemanticRulesPath: path.join(knowledgeDir, 'semantic-rules.suggested.json'),
    mapEvolutionPath: evolutionPath,
    mapChangelogMdPath: path.join(knowledgeDir, 'MAP_CHANGELOG.md'),
    onboardingMdPath: path.join(knowledgeDir, 'ONBOARDING.md'),
  };

  const existingMap = readJsonOptional(codeMapPath);
  const existingAtlas = readJsonOptional(dataAtlasPath);
  const { sourceRepos, maxScanFiles, apiPrefixes, engine, codeMapConfig, schemaPath, semanticRulesPath } = resolveCodeMapInputs(
    qaDir,
    existingMap,
    /** @type {any} */ (options)
  );
  const providerCtx = { qaDir, ...(codeMapConfig.externalEngine || {}), ...(options.providerCtx || {}) };
  const queryStr = typeof options.query === 'string' ? options.query.trim() : '';
  const askStr = typeof options.ask === 'string' ? options.ask.trim() : '';
  const blastStr = typeof options.blast === 'string' ? options.blast.trim() : '';
  const hasExplicitRepos = Boolean(options.repos || options.repo || options.repoDir);
  const sameRepos =
    !hasExplicitRepos ||
    JSON.stringify(sourceRepos.map((r) => path.resolve(r))) ===
      JSON.stringify((existingMap?.meta?.sourceRepos || []).map((/** @type {string} */ r) => path.resolve(r)));
  const existingFeatureMap = readJsonOptional(featureMapPath);
  const existingCookbook = readJsonOptional(cookbookPath);
  const existingEvolution = readJsonOptional(evolutionPath);
  // Re-use the schema snapshot / semantic rules of the previous sync so an unattended `aitw map` keeps data fidelity.
  const prevInputs = existingEvolution?.inputs || {};
  const reusable = (/** @type {unknown} */ p) => (typeof p === 'string' && p && fs.existsSync(p) ? p : '');
  const selectedSchema = schemaPath || reusable(prevInputs.schemaPath);
  const selectedRules = semanticRulesPath || reusable(prevInputs.semanticRulesPath);
  const defaultRules = path.join(qaDir, 'knowledge', 'semantic-rules.json');
  const boundedRoots = process.env.AITEST_INTERNAL_ATLAS_ROOTS;
  const roots = options.atlasRoots ?? (boundedRoots === undefined ? undefined : JSON.parse(boundedRoots));
  if (roots !== undefined && (!Array.isArray(roots) || !roots.every((root) => typeof root === 'string'))) {
    throw new Error('Invalid internal workspace roots for Atlas inputs.');
  }
  const effectiveSchemaPath = roots && selectedSchema
    ? canonicalAtlasInput(selectedSchema, qaDir, roots) : selectedSchema;
  const effectiveRulesPath = roots && (selectedRules || fs.existsSync(defaultRules))
    ? canonicalAtlasInput(selectedRules || defaultRules, qaDir, roots) : selectedRules;
  const schemaSnapshot = loadSchemaSnapshot(effectiveSchemaPath);
  // When bounded, no unvalidated fallback can reach the loader.
  const semanticRules = loadSemanticRules(effectiveRulesPath, roots ? null : qaDir);
  const inputFingerprint = crypto.createHash('sha256')
    .update(JSON.stringify([schemaSnapshot, semanticRules])).digest('hex');
  const sameAtlasInputs = prevInputs.fingerprint === inputFingerprint;

  // Fast-path cached --query / --ask / --blast (~1-2s instead of a full re-index) when artifacts exist and !force
  if (
    (queryStr || askStr || blastStr) && !options.force && !options.graphSnapshot && sameRepos && sameAtlasInputs &&
    existingMap?.schemaVersion === SCHEMA_VERSIONS.codeMap && fs.existsSync(graphImpactIndexPath) &&
    existingFeatureMap?.schemaVersion === SCHEMA_VERSIONS.featureMap && existingCookbook?.schemaVersion === SCHEMA_VERSIONS.metricsCookbook
  ) {
    const cachedIdx = loadGraphImpactIndex(qaDir);
    if (cachedIdx.ok && cachedIdx.index) {
      const liveQueryRes = queryStr && engine !== 'builtin'
        ? await queryGraphComposite(queryStr, buildLabeledRepoSpecs(sourceRepos), { engine, providerId: options.providerId, ctx: providerCtx })
        : null;
      const queryResult = queryStr ? buildCompositeCodeMapQuery(queryStr, existingMap, cachedIdx.index, liveQueryRes, existingAtlas, existingFeatureMap) : null;
      const askResult = askStr ? matchMetricQuestion(askStr, existingCookbook) : null;
      const blastResult = blastStr ? computeBlastRadius(blastStr, { codeMap: existingMap, graphIndex: cachedIdx.index, featureMap: existingFeatureMap, dataAtlas: existingAtlas }) : null;
      const mappedRepoPaths = (existingEvolution?.latestRevisions || []).map((/** @type {any} */ r) => r.path).filter(Boolean);
      const freshness = assessMapFreshness(existingEvolution?.latestRevisions || [], collectRepoRevisions(mappedRepoPaths.length ? mappedRepoPaths : sourceRepos), { builtAt: existingMap.updatedAt || null });
      return {
        codeMapPath, systemMapMdPath, graphImpactIndexPath, dataAtlasPath, dataAtlasMdPath, atlasViewerPath, ...v690Paths,
        revision: existingMap.revision, unchanged: true, freshness,
        featureMapSummary: existingFeatureMap.summary || null, metricsCookbookSummary: existingCookbook.summary || null,
        ...(askResult ? { askResult } : {}), ...(blastResult ? { blastResult } : {}),
        truncated: Boolean(existingMap.meta?.truncated), warnings: existingMap.sourceSummary?.warnings || [],
        coverage: existingMap.coverage, graphEngine: existingMap.meta?.graphEngine || null,
        dataAtlasSummary: existingAtlas?.summary || existingMap.dataAtlasSummary || null,
        apisCount: Object.keys(existingMap.apis || {}).length,
        serviceChainsCount: Array.isArray(existingMap.serviceChains) ? existingMap.serviceChains.length : 0,
        crossServiceBridges: existingMap.crossServiceBridges || {}, impactSync: { manualRulesCount: 0, autoRulesCount: 0 },
        openDefects: (existingMap.defects || []).filter((/** @type {any} */ d) => d.status === 'open').length, queryResult,
      };
    }
  }

  const sourceIndex = indexRepositoriesSource(sourceRepos, { maxScanFiles, apiPrefixes });
  const effectiveRepos = Array.isArray(sourceIndex.repos) && sourceIndex.repos.length > 0 ? sourceIndex.repos : sourceRepos;
  const repoSpecs = buildLabeledRepoSpecs(effectiveRepos);

  const normalizedGraphSnapshot = options.graphSnapshot
    ? options.graphSnapshot
    : await resolveGraphSnapshot(repoSpecs, { engine, providerId: options.providerId, strict: Boolean(options.strictEngine), ctx: providerCtx });

  const specIndex = indexQaSpecs(qaDir);
  const topology = readJsonOptional(path.join(qaDir, 'reports', 'system-topology.json'));
  const resultsJson = readJsonOptional(path.join(qaDir, 'reports', 'results.json'));
  const perfReport = readJsonOptional(path.join(qaDir, 'reports', 'perf-report.json'));

  const nextMap = mergeLivingCodeMap(existingMap, {
    sourceIndex,
    specIndex,
    topology,
    resultsJson,
    perfReport,
    sourceRepos,
    maxScanFiles,
    apiPrefixes,
    normalizedGraphSnapshot,
  });

  const springAutoReg = collectSpringAutoConfigRegistry(buildLabeledRepoRoots(effectiveRepos));
  /** @type {Set<string>} */
  const autoTargets = new Set();
  for (const meta of Object.values(sourceIndex.javaFileInfos || {})) {
    if (!meta?.relFile) continue;
    if (springAutoReg.referencedFqcns.has(meta.fqcn) || (/(?:Filter|Interceptor|Advice|Properties)$/.test(meta.className) && springAutoReg.referencedSimpleNames.has(meta.className))) {
      autoTargets.add(meta.relFile);
    }
  }
  const sourceIndexWithInfra = {
    ...sourceIndex,
    globalInfra: {
      springAutoConfigFiles: [...springAutoReg.autoConfigRelFiles],
      springAutoConfigTargets: [...autoTargets],
      globalFiles: [...springAutoReg.autoConfigRelFiles, ...autoTargets],
    },
  };
  const graphImpactIndex = buildGraphImpactIndex(sourceIndexWithInfra, normalizedGraphSnapshot, nextMap);
  const nextAtlas = buildLivingDataAtlas({
    sourceIndex,
    codeMap: nextMap,
    schemaSnapshot,
    semanticRules,
    previousAtlas: existingAtlas,
  });
  const combinedWarnings = [...(sourceIndex.warnings || []), ...(schemaSnapshot?.warnings || []), ...(semanticRules.warnings || [])];
  /** @type {any} */ (nextMap).dataAtlasSummary = nextAtlas.summary;

  const nowIso = new Date().toISOString();
  const revisions = collectRepoRevisions(effectiveRepos);
  const featureMap = buildFeatureMap({ codeMap: nextMap, backendFileTexts: sourceIndex.backendFileTexts, dataAtlas: nextAtlas, nowIso });
  const cookbook = buildMetricsCookbook(nextAtlas, { semanticRules, nowIso });
  const askResult = askStr ? matchMetricQuestion(askStr, cookbook) : null;
  const blastResult = blastStr ? computeBlastRadius(blastStr, { codeMap: nextMap, graphIndex: graphImpactIndex, featureMap, dataAtlas: nextAtlas }) : null;
  const sameHeads = JSON.stringify((existingEvolution?.latestRevisions || []).map((/** @type {any} */ r) => [r.label, r.head, r.dirtyFiles])) ===
    JSON.stringify(revisions.map((r) => [r.label, r.head, r.dirtyFiles]));

  let queryResult = null;
  if (queryStr) {
    const liveQueryRes =
      normalizedGraphSnapshot?.meta?.mode === 'enriched'
        ? await queryGraphComposite(queryStr, repoSpecs, { engine, providerId: options.providerId, ctx: providerCtx })
        : null;
    queryResult = buildCompositeCodeMapQuery(queryStr, nextMap, graphImpactIndex, liveQueryRes, nextAtlas, featureMap);
  }
  const v690Extras = {
    featureMapSummary: featureMap.summary,
    metricsCookbookSummary: cookbook.summary,
    ...(askResult ? { askResult } : {}),
    ...(blastResult ? { blastResult } : {}),
  };

  const canSkipWrite =
    Boolean(options.skipWriteIfUnchanged) &&
    !options.force &&
    existingMap?.schemaVersion === nextMap.schemaVersion &&
    existingMap?.contentFingerprint === nextMap.contentFingerprint &&
    existingAtlas?.schemaVersion === nextAtlas.schemaVersion &&
    existingAtlas?.contentFingerprint === nextAtlas.contentFingerprint &&
    fs.existsSync(graphImpactIndexPath) &&
    fs.existsSync(dataAtlasMdPath) &&
    (Boolean(options.noHtml) || fs.existsSync(atlasViewerPath)) &&
    existingFeatureMap?.contentFingerprint === featureMap.contentFingerprint &&
    existingCookbook?.contentFingerprint === cookbook.contentFingerprint &&
    fs.existsSync(v690Paths.onboardingMdPath) &&
    sameHeads && sameAtlasInputs;

  if (canSkipWrite) {
    return {
      codeMapPath, systemMapMdPath, graphImpactIndexPath, dataAtlasPath, dataAtlasMdPath, atlasViewerPath, ...v690Paths,
      revision: existingMap.revision, unchanged: true, ...v690Extras,
      freshness: assessMapFreshness(existingEvolution?.latestRevisions || [], revisions, { builtAt: existingMap.updatedAt || null }),
      truncated: Boolean(sourceIndex.truncated), warnings: combinedWarnings, coverage: existingMap.coverage,
      graphEngine: existingMap.meta?.graphEngine || nextMap.meta.graphEngine, dataAtlasSummary: existingAtlas.summary,
      apisCount: Object.keys(existingMap.apis || {}).length,
      serviceChainsCount: Array.isArray(existingMap.serviceChains) ? existingMap.serviceChains.length : 0,
      crossServiceBridges: existingMap.crossServiceBridges || nextMap.crossServiceBridges,
      impactSync: { manualRulesCount: 0, autoRulesCount: 0 },
      openDefects: (existingMap.defects || []).filter((/** @type {any} */ d) => d.status === 'open').length,
      ...(queryResult ? { queryResult } : {}),
    };
  }

  fs.mkdirSync(knowledgeDir, { recursive: true });
  fs.writeFileSync(codeMapPath, JSON.stringify(nextMap, null, 2) + '\n', 'utf8');
  fs.writeFileSync(systemMapMdPath, generateLivingSystemMapMarkdown(nextMap, lang), 'utf8');
  fs.writeFileSync(graphImpactIndexPath, serializeGraphImpactIndex(graphImpactIndex) + '\n', 'utf8');
  fs.writeFileSync(dataAtlasPath, JSON.stringify(nextAtlas, null, 2) + '\n', 'utf8');
  fs.writeFileSync(dataAtlasMdPath, generateDataAtlasMarkdown(nextAtlas, lang), 'utf8');
  if (!options.noHtml) {
    fs.writeFileSync(atlasViewerPath, generateDataAtlasHtml(nextAtlas, nextMap), 'utf8');
  }
  fs.writeFileSync(featureMapPath, JSON.stringify(featureMap, null, 2) + '\n', 'utf8');
  fs.writeFileSync(v690Paths.featureMapMdPath, generateFeatureMapMarkdown(featureMap, lang), 'utf8');
  fs.writeFileSync(cookbookPath, JSON.stringify(cookbook, null, 2) + '\n', 'utf8');
  fs.writeFileSync(v690Paths.metricsCookbookMdPath, generateMetricsCookbookMarkdown(cookbook, lang), 'utf8');
  fs.writeFileSync(v690Paths.suggestedSemanticRulesPath, JSON.stringify(buildSuggestedSemanticRules(cookbook, nextAtlas), null, 2) + '\n', 'utf8');
  const nextSnapshot = buildMapSnapshot({ codeMap: nextMap, dataAtlas: nextAtlas, featureMap, revisions, nowIso });
  const evolution = {
    ...buildMapEvolution(existingEvolution, readJsonOptional(snapshotPath), nextSnapshot),
    inputs: { schemaPath: effectiveSchemaPath || null, semanticRulesPath: selectedRules ? effectiveRulesPath : null, fingerprint: inputFingerprint },
  };
  fs.writeFileSync(snapshotPath, JSON.stringify(nextSnapshot) + '\n', 'utf8');
  fs.writeFileSync(evolutionPath, JSON.stringify(evolution, null, 2) + '\n', 'utf8');
  fs.writeFileSync(v690Paths.mapChangelogMdPath, generateMapChangelogMarkdown(evolution, lang), 'utf8');
  fs.writeFileSync(v690Paths.onboardingMdPath, generateOnboardingMarkdown({ codeMap: nextMap, featureMap, dataAtlas: nextAtlas, cookbook, evolution, lang }), 'utf8');

  /** @type {{ manualRulesCount: number, autoRulesCount: number, mode?: string, suggestedPath?: string, autoImpactPath?: string }} */
  let impactSync = { manualRulesCount: 0, autoRulesCount: 0 };
  if (options.syncImpact !== false) {
    const autoImpactPath = path.join(knowledgeDir, 'impact-map.auto.json');
    const autoOut = syncImpactMapFromCodeMap(autoImpactPath, nextMap);

    const impactPath = path.join(qaDir, 'impact-map.json');
    const lockPath = path.join(qaDir, '.aitest', 'governance.lock');
    let impactLocked = false;
    if (fs.existsSync(lockPath)) {
      try {
        const lockObj = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
        impactLocked = Boolean(lockObj?.files && 'impact-map.json' in lockObj.files);
      } catch {
        impactLocked = true;
      }
    }

    if (impactLocked && options.syncImpact !== 'force') {
      const existing = readJsonOptional(impactPath);
      const manualCount = Array.isArray(existing?.rules) ? existing.rules.filter((/** @type {any} */ r) => !r.autoGenerated).length : 0;
      const suggestedPath = path.join(knowledgeDir, 'impact-map.suggested.json');
      syncImpactMapFromCodeMap(suggestedPath, nextMap);
      impactSync = {
        manualRulesCount: Math.max(manualCount, autoOut.manualRulesCount),
        autoRulesCount: autoOut.autoRulesCount,
        mode: 'auto-union',
        suggestedPath,
        autoImpactPath,
      };
    } else {
      impactSync = { ...syncImpactMapFromCodeMap(impactPath, nextMap), autoImpactPath };
    }
  }

  return {
    codeMapPath, systemMapMdPath, graphImpactIndexPath, dataAtlasPath, dataAtlasMdPath,
    ...(options.noHtml ? {} : { atlasViewerPath }),
    revision: nextMap.revision, unchanged: false,
    truncated: Boolean(sourceIndex.truncated), warnings: combinedWarnings, coverage: nextMap.coverage,
    graphEngine: nextMap.meta.graphEngine, dataAtlasSummary: nextAtlas.summary,
    apisCount: Object.keys(nextMap.apis || {}).length,
    serviceChainsCount: (nextMap.serviceChains || []).length, crossServiceBridges: nextMap.crossServiceBridges,
    impactSync, openDefects: nextMap.defects.filter((d) => d.status === 'open').length,
    ...v690Paths, ...v690Extras,
    freshness: assessMapFreshness(revisions, revisions, { builtAt: nowIso }),
    evolution: { changed: evolution.changed, latest: evolution.history[0] ? { at: evolution.history[0].at, baseline: evolution.history[0].baseline, totals: evolution.history[0].totals, repoChanges: evolution.history[0].repoChanges, apisAdded: evolution.history[0].apis.addedCount, apisRemoved: evolution.history[0].apis.removedCount } : null },
    ...(queryResult ? { queryResult } : {}),
  };
}
