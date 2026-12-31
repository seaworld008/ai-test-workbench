// @ts-check
import { getExecutionSummary } from './execution-summary.mjs';
import {answerFlows,queryView,readQueryView} from './query-view.mjs';
import { hasCompleteMap, inputDigests, mapReadiness, preserveMap, publishMap, qaInputs, readRecord as readJsonOptional, replaceFile } from './checkpoint.mjs';
import { acquireDiskLock } from '../core/disk-lock.mjs';
import { detectMultiRepoRoots } from './spec-indexer.mjs';
import { isPathWithinRoot } from '../mcp/security.mjs';
import { normalizeRescan } from './scan-coverage.mjs';
import {openSourceCache} from './source-cache.mjs';
import { buildDataFlow, flowMarkdown } from './data-flow.mjs';
import { projectHtml } from './project-viewer.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SCHEMA_VERSIONS } from '../core/version.mjs';
import { buildLabeledRepoRoots, collectSpringAutoConfigRegistry } from '../impact/global-infra-guard.mjs';
import { canonicalAtlasInput } from '../mcp/security.mjs';
import { buildGraphImpactIndex, loadGraphImpactIndex } from '../impact/graph-index.mjs';
import { serializeGraphImpactIndex } from '../impact/graph-index-codec.mjs';
import { indexQaSpecs, indexRepositoriesSource } from './adapters.mjs';
import { generateDataAtlasHtml } from './atlas-viewer.mjs';
import { computeBlastRadius } from './blast-radius.mjs';
import { buildLivingDataAtlas, generateDataAtlasMarkdown } from './data-atlas.mjs';
import { assessMapFreshness, buildMapEvolution, buildMapSnapshot, collectRepoRevisions, generateMapChangelogMarkdown } from './evolution.mjs';
import { buildFeatureMap, generateFeatureMapMarkdown } from './feature-map.mjs';
import { mergeLivingCodeMap } from './merger.mjs';
import { buildMetricsCookbook, buildSuggestedSemanticRules, generateMetricsCookbookMarkdown, matchMetricQuestion } from './metric-cookbook.mjs';
import { generateOnboardingMarkdown } from './onboarding.mjs';
import { compatibleGraphCache, queryGraphComposite, resolveGraphSnapshot } from './providers/registry.mjs';
import { buildCompositeCodeMapQuery } from './query.mjs';
import { generateLivingSystemMapMarkdown, syncImpactMapFromCodeMap } from './reporter.mjs';
import { loadSchemaSnapshot, loadSemanticRules } from './schema-ingest.mjs';
import { resolveCodeMapInputs, buildLabeledRepoSpecs } from './sync-inputs.mjs';

export { buildCompositeCodeMapQuery, resolveCodeMapInputs };

/** @param {any[]} revisions */
function repoInfo(revisions){
  return revisions.map(r=>({repo:r.label,commit:r.head,branch:r.branch,dirtyFiles:r.dirtyFiles}));
}

/** @param {string} filePath @param {string} expected */
function matchesFileContent(filePath, expected) {
  try {
    return fs.readFileSync(filePath, 'utf8') === expected;
  } catch {
    return false;
  }
}

/**
 * Synchronizes Living Code Map v5 + Living Data & Semantic Atlas v1 under `<qaDir>/knowledge/`.
 * @param {string} qaDir
 * @param {{
 *   lang?: string,
 *   repoDir?: string, workspaceRoot?: string,
 *   repo?: string | string[],
 *   repos?: string[],
 *   maxScanFiles?: number,
 *   rescan?: string[], rescanProfile?: string,
 *   incremental?: boolean,
 *   apiPrefixes?: string[],
 *   engine?: 'auto' | 'builtin' | 'codebase-memory-mcp' | string,
 *   query?: string,
 *   providerId?: string,
 *   providerCtx?: Record<string, any>,
 *   strictEngine?: boolean,
 *   graphSnapshot?: import('./providers/cbm-normalizer.mjs').NormalizedGraphSnapshot | null,
 *   skipWriteIfUnchanged?: boolean,
 *   syncImpact?: boolean | 'force',
 *   force?: boolean, refreshStale?: boolean,
 *   atlasRoots?: string[],
 *   schemaPath?: string,
 *   semanticRulesPath?: string,
 *   noHtml?: boolean,
 *   flow?: string,
 *   flows?: string[], limit?: number, offset?: number, readOnly?: boolean, brief?: boolean,
 *   ask?: string,
 *   blast?: string,
 * }} [options]
 */
export async function syncLivingCodeMap(qaDir, options = {}) {
  const knowledgeDir = path.join(qaDir, 'knowledge');
  if (!isPathWithinRoot(knowledgeDir,qaDir) || fs.lstatSync(knowledgeDir,{throwIfNoEntry:false})?.isSymbolicLink()) throw new Error('Invalid knowledge root');
  if(!options.readOnly)fs.mkdirSync(knowledgeDir, {recursive:true});
  const lock = options.readOnly ? {ok:/** @type {const} */(true),release(){}} : await acquireDiskLock(knowledgeDir);
  if (!lock.ok) throw new Error(lock.reason);
  try {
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
  const dataFlowPath = path.join(knowledgeDir,'data-flow.json');
  const dataFlowMdPath = path.join(knowledgeDir,'DATA_FLOW.md');
  const projectViewerPath = path.join(knowledgeDir,'project-viewer.html');
  const terms=[...new Set([options.flow,...(options.flows||[])].map(s=>s?.trim()||'').filter(Boolean))];
  const flowStr=terms[0]||'';
  const v690Paths = {
    dataFlowPath, dataFlowMdPath, ...(options.noHtml ? {} : {projectViewerPath,atlasViewerPath}),
    featureMapPath,
    featureMapMdPath: path.join(knowledgeDir, 'FEATURE_MAP.md'),
    metricsCookbookPath: cookbookPath,
    metricsCookbookMdPath: path.join(knowledgeDir, 'METRICS_COOKBOOK.md'),
    suggestedSemanticRulesPath: path.join(knowledgeDir, 'semantic-rules.suggested.json'),
    mapEvolutionPath: evolutionPath,
    mapChangelogMdPath: path.join(knowledgeDir, 'MAP_CHANGELOG.md'),
    onboardingMdPath: path.join(knowledgeDir, 'ONBOARDING.md'),
  };

  const published=options.readOnly?readQueryView(qaDir,terms,options):null;
  const existingMap = published ? published.codeMap : readJsonOptional(codeMapPath);
  const lang = (options.lang ?? existingMap?.meta?.presentation?.lang) === 'zh' ? 'zh' : 'en';
  const existingAtlas = published ? published.atlas : readJsonOptional(dataAtlasPath);
  const { workspaceRoot, sourceRepos, maxScanFiles, apiPrefixes, engine, codeMapConfig, schemaPath, semanticRulesPath } = resolveCodeMapInputs(
    qaDir,
    existingMap,
    /** @type {any} */ (options)
  );
  const providerCtx = { qaDir, ...(codeMapConfig.externalEngine || {}), ...(options.providerCtx || {}) };
  const queryStr = typeof options.query === 'string' ? options.query.trim() : '';
  const askStr = typeof options.ask === 'string' ? options.ask.trim() : '';
  const blastStr = typeof options.blast === 'string' ? options.blast.trim() : '';
  const sameRepos =
    JSON.stringify(sourceRepos.map((r) => path.resolve(r))) ===
      JSON.stringify((existingMap?.meta?.sourceRepos || []).map((/** @type {string} */ r) => path.resolve(r)));
  const prior=existingMap?.meta?.scanCoverage;
  const rescanProfile=options.rescanProfile ?? (sameRepos&&!options.rescan?prior?.rescanProfile:undefined) ?? 'standard';
  const rescan=normalizeRescan(options.rescan ?? (sameRepos ? prior?.rescan : []),rescanProfile);
  const existingFeatureMap = published ? published.featureMap : readJsonOptional(featureMapPath);
  const existingCookbook = published ? published.cookbook : readJsonOptional(cookbookPath);
  const existingEvolution = published ? published.evolution : readJsonOptional(evolutionPath);
  // Re-use the schema snapshot / semantic rules of the previous sync so an unattended `aitw map` keeps data fidelity.
  const prevInputs = sameRepos ? existingEvolution?.inputs || {} : {};
  const reusable = (/** @type {unknown} */ p) => (typeof p === 'string' && p && fs.existsSync(p) ? p : '');
  const selectedSchema = schemaPath || reusable(prevInputs.schemaPath);
  const selectedRules = semanticRulesPath || reusable(prevInputs.semanticRulesPath);
  const defaultRules = path.join(qaDir, 'knowledge', 'semantic-rules.json');
  const boundedRoots = process.env.AITEST_INTERNAL_ATLAS_ROOTS;
  let roots = options.atlasRoots;
  if (roots === undefined && boundedRoots !== undefined) {
    try {
      roots = JSON.parse(boundedRoots);
    } catch {
      throw new Error('Invalid internal workspace roots for Atlas inputs.');
    }
  }
  if (roots !== undefined && (!Array.isArray(roots) || !roots.every((root) => typeof root === 'string'))) {
    throw new Error('Invalid internal workspace roots for Atlas inputs.');
  }
  const effectiveSchemaPath = roots && selectedSchema
    ? canonicalAtlasInput(selectedSchema, qaDir, roots) : selectedSchema;
  const effectiveRulesPath = roots && (selectedRules || fs.existsSync(defaultRules))
    ? canonicalAtlasInput(selectedRules || defaultRules, qaDir, roots) : selectedRules;
  const outside=(/** @type {string} */ repo)=>roots&&!roots.some(root=>isPathWithinRoot(repo,root));
  if(sourceRepos.some(outside))throw new Error('Repo outside workspace');
  const children = sourceRepos.length === 1 ? detectMultiRepoRoots(sourceRepos[0]) : [];
  const scanRoots = children.length >= 2 ? children : sourceRepos;
  if(children.some(outside))throw new Error('Repo outside workspace');
  const deps = published ? [] : inputDigests([effectiveSchemaPath, effectiveRulesPath].filter(p => p && fs.existsSync(p)));
  const qaDigest = published ? '' : qaInputs(qaDir);
  const schemaSnapshot = loadSchemaSnapshot(effectiveSchemaPath);
  // When bounded, no unvalidated fallback can reach the loader.
  const semanticRules = loadSemanticRules(effectiveRulesPath, roots ? null : qaDir);
  const inputFingerprint = crypto.createHash('sha256')
    .update(JSON.stringify([schemaSnapshot, semanticRules])).digest('hex');
  const sameAtlasInputs = prevInputs.fingerprint === inputFingerprint;
  const presentation = {lang, html:!options.noHtml, version:1};
  const previousView = existingMap?.meta?.presentation;
  const reuseView = sameRepos && prior?.version===1 && (options.readOnly||(!prior.failed && !prior.directoryFailures)) &&
    (prior.rescanProfile||'standard')===rescanProfile && JSON.stringify(prior.rescan)===JSON.stringify(rescan) &&
    previousView?.version === presentation.version && (options.readOnly||previousView.lang === lang) &&
    (options.readOnly || options.noHtml || (previousView.html && fs.existsSync(atlasViewerPath) && fs.existsSync(projectViewerPath))) &&
    fs.existsSync(dataFlowMdPath) && existingMap.meta.maxScanFiles === maxScanFiles &&
    JSON.stringify(existingMap.meta.apiPrefixes || []) === JSON.stringify(apiPrefixes);

  // Fast-path cached --query / --ask / --blast (~1-2s instead of a full re-index) when artifacts exist and !force
  if (
    reuseView && !options.incremental && (options.readOnly || queryStr || askStr || blastStr || flowStr) && !options.force && !options.graphSnapshot && sameRepos && sameAtlasInputs &&
    (published || (options.refreshStale ? mapReadiness(qaDir,scanRoots,roots).status === 'fresh' : hasCompleteMap(qaDir))) &&
    existingMap?.schemaVersion === SCHEMA_VERSIONS.codeMap && fs.existsSync(graphImpactIndexPath) &&
    existingFeatureMap?.schemaVersion === SCHEMA_VERSIONS.featureMap && existingCookbook?.schemaVersion === SCHEMA_VERSIONS.metricsCookbook
  ) {
    const cachedIdx = published ? published.graphIndex : loadGraphImpactIndex(qaDir).index;
    const savedFlow = published ? published.flow : flowStr ? readJsonOptional(dataFlowPath) : null;
    const flowSummary = savedFlow?.summary || existingMap.flowSummary;
    const execution = getExecutionSummary(qaDir,existingMap,indexQaSpecs(qaDir),undefined,workspaceRoot);
    if ((cachedIdx || (published && !queryStr && !blastStr)) && flowSummary && (!flowStr || savedFlow?.schemaVersion === 1) &&
        !(engine==='builtin'&&existingMap.meta.graphEngine?.degradedReason!=='builtin-engine-requested') &&
        (options.readOnly&&!options.engine || compatibleGraphCache(existingMap.meta?.graphEngine,engine,providerCtx)) &&
        JSON.stringify(existingMap.execution)===JSON.stringify(execution)) {
      const liveQueryRes = !options.readOnly && queryStr && engine !== 'builtin' && existingMap.meta?.graphEngine?.mode === 'enriched'
        ? await queryGraphComposite(queryStr, buildLabeledRepoSpecs(sourceRepos), { engine, providerId: options.providerId, ctx: providerCtx })
        : null;
      const queryResult = queryStr ? buildCompositeCodeMapQuery(queryStr, existingMap, cachedIdx, liveQueryRes, existingAtlas, existingFeatureMap) : null;
      const askResult = askStr ? matchMetricQuestion(askStr, existingCookbook) : null;

      const answers=answerFlows(savedFlow,existingFeatureMap,terms,options);
      const freshness = published ? published.freshness(scanRoots,roots,existingMap.updatedAt) : assessMapFreshness(
        existingEvolution?.latestRevisions || [],
        collectRepoRevisions(scanRoots, { excludePaths: [qaDir] }),
        { builtAt: existingMap.updatedAt || null }
      );
      const blastResult = blastStr ? computeBlastRadius(blastStr, { codeMap: existingMap, graphIndex: cachedIdx, featureMap: existingFeatureMap, dataAtlas: existingAtlas, freshness }) : null;
      if(published&&freshness.status!=='fresh')throw new Error('STALE_INDEX');
      published?.checkCurrent();
      return {
        flowSummary, findingsCount:flowSummary.findings, scanCoverage:prior,
        ...answers,
        repos:repoInfo(existingEvolution.latestRevisions), snapshotPath,
        codeMapPath, systemMapMdPath, graphImpactIndexPath, dataAtlasPath, dataAtlasMdPath, ...v690Paths,
        revision: existingMap.revision, unchanged: true, freshness,
        featureMapSummary: existingFeatureMap.summary || null, metricsCookbookSummary: existingCookbook.summary || null,
        ...(askResult ? { askResult } : {}), ...(blastResult ? { blastResult } : {}),
        truncated: Boolean(existingMap.meta?.truncated), warnings: existingMap.sourceSummary?.warnings || [],
        coverage: existingMap.coverage, graphEngine: existingMap.meta?.graphEngine || null,
        dataAtlasSummary: existingAtlas?.summary || existingMap.dataAtlasSummary || null,
        apisCount: published?.counts?.apisCount ?? Object.keys(existingMap.apis || {}).length,
        serviceChainsCount: published?.counts?.serviceChainsCount ?? existingMap.serviceChains?.length ?? 0,
        crossServiceBridges: existingMap.crossServiceBridges || {}, impactSync: { manualRulesCount: 0, autoRulesCount: 0 },
        openDefects: published?.counts?.openDefects ?? (existingMap.defects || []).filter((/** @type {any} */ d) => d.status === 'open').length, queryResult,
      };
    }
  }

  if(options.readOnly)throw new Error(!sameRepos?'INDEX_ROOT_MISMATCH':!prior?'INDEX_UNAVAILABLE':'STALE_INDEX');
  const scanStart = collectRepoRevisions(scanRoots, {excludePaths:[qaDir]});
  const cache=options.incremental?openSourceCache(qaDir,scanRoots,options.force):null;
  const sourceIndex = indexRepositoriesSource(sourceRepos, { maxScanFiles, apiPrefixes, rescan,rescanProfile,cache:cache||undefined });
  const effectiveRepos = Array.isArray(sourceIndex.repos) && sourceIndex.repos.length > 0 ? sourceIndex.repos : sourceRepos;
  const repoSpecs = buildLabeledRepoSpecs(effectiveRepos);

  const normalizedGraphSnapshot = options.graphSnapshot
    ? options.graphSnapshot
    : await resolveGraphSnapshot(repoSpecs, { engine, providerId: options.providerId, strict: Boolean(options.strictEngine), ctx: providerCtx });

  const specIndex = indexQaSpecs(qaDir);
  const topology = readJsonOptional(path.join(qaDir, 'reports', 'system-topology.json'));
  /** @type {any} */ let resultsJson = null;
  const execution = getExecutionSummary(qaDir,{meta:{sourceRepos}},specIndex,raw=>{ resultsJson=raw; },workspaceRoot);
  const perfReport = readJsonOptional(path.join(qaDir, 'reports', 'perf-report.json'));

  const nextMap = mergeLivingCodeMap(sameRepos || !existingMap?.meta?.sourceRepos?.length ? existingMap : {revision:existingMap?.revision}, {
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

  /** @type {any} */ (nextMap.meta).presentation = presentation;
  /** @type {any} */ (nextMap).execution = {...execution,linkedRoutes:nextMap.coverage.coveredRoutes};
  const springAutoReg = collectSpringAutoConfigRegistry(buildLabeledRepoRoots(effectiveRepos), sourceIndex.javaFileInfos);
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
    previousAtlas: sameRepos ? existingAtlas : null,
  });
  if(springAutoReg.issues?.length)nextMap.sourceSummary.warnings.push('Incomplete Spring configuration analysis. Use full regression.');
  const combinedWarnings = [...(nextMap.sourceSummary.warnings || []), ...(schemaSnapshot?.warnings || []), ...(semanticRules.warnings || [])];
  /** @type {any} */ (nextMap).dataAtlasSummary = nextAtlas.summary;

  const nowIso = new Date().toISOString();
  const revisions = collectRepoRevisions(effectiveRepos, { excludePaths: [qaDir] });
  if (JSON.stringify(scanStart) !== JSON.stringify(revisions) || qaInputs(qaDir) !== qaDigest) throw new Error('Workspace changed during map scan');
  const featureMap = buildFeatureMap({ codeMap: nextMap, backendFileTexts: sourceIndex.backendFileTexts, dataAtlas: nextAtlas, nowIso, phpGraph:sourceIndex.phpGraph });
  const flow = buildDataFlow(sourceIndex,nextMap,featureMap,nextAtlas,specIndex);
  /** @type {any} */ (nextMap).flowSummary = flow.summary;
  /** @type {any} */ (nextMap).flowFingerprint = flow.fingerprint;
  const cookbook = buildMetricsCookbook(nextAtlas, { semanticRules, nowIso });
  const askResult = askStr ? matchMetricQuestion(askStr, cookbook) : null;
  const blastResult = blastStr ? computeBlastRadius(blastStr, { codeMap: nextMap, graphIndex: graphImpactIndex, featureMap, dataAtlas: nextAtlas }) : null;
  const sameHeads = JSON.stringify(existingEvolution?.latestRevisions)===JSON.stringify(revisions);

  let queryResult = null;
  if (queryStr) {
    const liveQueryRes =
      normalizedGraphSnapshot?.meta?.mode === 'enriched'
        ? await queryGraphComposite(queryStr, repoSpecs, { engine, providerId: options.providerId, ctx: providerCtx })
        : null;
    queryResult = buildCompositeCodeMapQuery(queryStr, nextMap, graphImpactIndex, liveQueryRes, nextAtlas, featureMap);
  }
  const v690Extras = {
    ...(cache?{incremental:cache.stats}:{}),
    scanCoverage:sourceIndex.scanCoverage,
    flowSummary:flow.summary,findingsCount:flow.findings.length,
    ...answerFlows(flow,featureMap,terms,options),repos:repoInfo(revisions),snapshotPath,
    featureMapSummary: featureMap.summary,
    metricsCookbookSummary: cookbook.summary,
    ...(askResult ? { askResult } : {}),
    ...(blastResult ? { blastResult } : {}),
  };

  const serializedGraphIndex = serializeGraphImpactIndex(graphImpactIndex) + '\n';
  const canSkipWrite =
    Boolean(options.skipWriteIfUnchanged) && fs.existsSync(path.join(knowledgeDir,'sync-state.json')) &&
    (options.refreshStale ? mapReadiness(qaDir,scanRoots,roots).status === 'fresh' : hasCompleteMap(qaDir)) &&
    !options.force &&
    existingMap?.schemaVersion === nextMap.schemaVersion &&
    JSON.stringify(existingMap.execution)===JSON.stringify(/** @type {any} */(nextMap).execution) &&
    existingMap?.contentFingerprint === nextMap.contentFingerprint &&
    existingAtlas?.schemaVersion === nextAtlas.schemaVersion &&
    existingAtlas?.contentFingerprint === nextAtlas.contentFingerprint &&
    fs.existsSync(dataAtlasMdPath) &&
    reuseView &&
    existingFeatureMap?.contentFingerprint === featureMap.contentFingerprint &&
    existingCookbook?.contentFingerprint === cookbook.contentFingerprint &&
    fs.existsSync(v690Paths.onboardingMdPath) &&
    readJsonOptional(path.join(knowledgeDir,'sync-state.json'))?.qa===qaDigest &&
    existingMap.flowFingerprint === flow.fingerprint &&
    sameHeads && sameAtlasInputs && JSON.stringify(prior)===JSON.stringify(sourceIndex.scanCoverage) &&
    JSON.stringify(existingMap.meta.graphEngine)===JSON.stringify(nextMap.meta.graphEngine) &&
    matchesFileContent(graphImpactIndexPath, serializedGraphIndex);

  if (canSkipWrite) {
    cache?.publish();
    return {
      codeMapPath, systemMapMdPath, graphImpactIndexPath, dataAtlasPath, dataAtlasMdPath, ...v690Paths,
      revision: existingMap.revision, unchanged: true, ...v690Extras,
      freshness: assessMapFreshness(existingEvolution?.latestRevisions || [], revisions, { builtAt: existingMap.updatedAt || null }),
      truncated: Boolean(nextMap.meta.truncated), warnings: combinedWarnings, coverage: existingMap.coverage,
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
  preserveMap(knowledgeDir);
  replaceFile(codeMapPath, JSON.stringify(nextMap, null, 2) + '\n');
  replaceFile(systemMapMdPath, generateLivingSystemMapMarkdown(nextMap, lang));
  replaceFile(graphImpactIndexPath, serializedGraphIndex);
  replaceFile(dataAtlasPath, JSON.stringify(nextAtlas, null, 2) + '\n');
  replaceFile(dataFlowPath,JSON.stringify(flow)+'\n');
  replaceFile(dataFlowMdPath,flowMarkdown(flow,lang));
  if (!options.noHtml) replaceFile(projectViewerPath,projectHtml(flow,nextMap,featureMap,nextAtlas,lang,
    repoSpecs.map(r=>[r.label,path.relative(knowledgeDir,r.path).replaceAll('\\','/')])));
  replaceFile(dataAtlasMdPath, generateDataAtlasMarkdown(nextAtlas, lang));
  if (!options.noHtml) {
    replaceFile(atlasViewerPath, generateDataAtlasHtml(nextAtlas, nextMap));
  }
  replaceFile(featureMapPath, JSON.stringify(featureMap, null, 2) + '\n');
  replaceFile(v690Paths.featureMapMdPath, generateFeatureMapMarkdown(featureMap, lang));
  replaceFile(cookbookPath, JSON.stringify(cookbook, null, 2) + '\n');
  replaceFile(v690Paths.metricsCookbookMdPath, generateMetricsCookbookMarkdown(cookbook, lang));
  replaceFile(v690Paths.suggestedSemanticRulesPath, JSON.stringify(buildSuggestedSemanticRules(cookbook, nextAtlas), null, 2) + '\n');
  const nextSnapshot = buildMapSnapshot({ codeMap: nextMap, dataAtlas: nextAtlas, featureMap, revisions, nowIso, flow });
  const evolution = {
    ...buildMapEvolution(existingEvolution, readJsonOptional(snapshotPath), nextSnapshot),
    queryView:queryView(nextMap,featureMap,cookbook,graphImpactIndex),
    inputs: { schemaPath: effectiveSchemaPath || null, semanticRulesPath: selectedRules ? effectiveRulesPath : null, fingerprint: inputFingerprint },
  };
  replaceFile(snapshotPath, JSON.stringify(nextSnapshot) + '\n');
  replaceFile(evolutionPath, JSON.stringify(evolution, null, 2) + '\n');
  replaceFile(v690Paths.mapChangelogMdPath, generateMapChangelogMarkdown(evolution, lang));
  replaceFile(v690Paths.onboardingMdPath, generateOnboardingMarkdown({ codeMap: nextMap, featureMap, dataAtlas: nextAtlas, cookbook, evolution, lang }));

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

  publishMap(qaDir, nextMap, deps, qaDigest);
  cache?.publish();
  return {
    codeMapPath, systemMapMdPath, graphImpactIndexPath, dataAtlasPath, dataAtlasMdPath,
    revision: nextMap.revision, unchanged: false,
    truncated: Boolean(nextMap.meta.truncated), warnings: combinedWarnings, coverage: nextMap.coverage,
    graphEngine: nextMap.meta.graphEngine, dataAtlasSummary: nextAtlas.summary,
    apisCount: Object.keys(nextMap.apis || {}).length,
    serviceChainsCount: (nextMap.serviceChains || []).length, crossServiceBridges: nextMap.crossServiceBridges,
    impactSync, openDefects: nextMap.defects.filter((d) => d.status === 'open').length,
    ...v690Paths, ...v690Extras,
    freshness: assessMapFreshness(revisions, revisions, { builtAt: nowIso }),
    evolution: { changed: evolution.changed, latest: evolution.history[0] ? { at: evolution.history[0].at, baseline: evolution.history[0].baseline, totals: evolution.history[0].totals, repoChanges: evolution.history[0].repoChanges, apisAdded: evolution.history[0].apis.addedCount, apisRemoved: evolution.history[0].apis.removedCount } : null },
    ...(queryResult ? { queryResult } : {}),
  };
  } finally { lock.release(); }
}
