// @ts-check
import path from 'node:path';
import { resolveQaDirectory } from './agents.mjs';
import { buildCommandResult, emitCommandResult } from './core/outcome.mjs';
import { WORKBENCH_VERSION } from './core/version.mjs';
import {
  createRoutePatternMatcher,
  indexQaSpecs,
  indexRepositoriesSource,
  indexRepositorySource,
  listCodeMapAdapters,
  matchRuntimeRouteToPattern,
  normalizeRoutePath,
  registerCodeMapAdapter,
  unregisterCodeMapAdapter,
} from './codemap/adapters.mjs';
import { buildLivingDataAtlas, generateDataAtlasMarkdown } from './codemap/data-atlas.mjs';
import { generateDataAtlasHtml } from './codemap/atlas-viewer.mjs';
import { mergeLivingCodeMap, migrateCodeMapSchema } from './codemap/merger.mjs';
import {
  getGraphProvider,
  listGraphProviders,
  queryGraphComposite,
  registerGraphProvider,
  resolveGraphSnapshot,
  unregisterGraphProvider,
} from './codemap/providers/registry.mjs';
import { generateLivingSystemMapMarkdown, syncImpactMapFromCodeMap } from './codemap/reporter.mjs';
import { loadSchemaSnapshot, loadSemanticRules } from './codemap/schema-ingest.mjs';
import { buildCompositeCodeMapQuery, resolveCodeMapInputs, syncLivingCodeMap } from './codemap/sync.mjs';
import { computeBlastRadius, generateBlastRadiusMarkdown } from './codemap/blast-radius.mjs';
import { assessMapFreshness, buildMapEvolution, buildMapSnapshot, collectRepoRevisions, diffMapSnapshots, generateMapChangelogMarkdown } from './codemap/evolution.mjs';
import { buildFeatureMap, deriveFeatureModule, extractControllerDocs, generateFeatureMapMarkdown } from './codemap/feature-map.mjs';
import {
  buildMetricsCookbook,
  buildSuggestedSemanticRules,
  generateMetricsCookbookMarkdown,
  isReadOnlySelectSql,
  matchMetricQuestion,
  parseQuestionWindow,
  renderRecipeSql,
} from './codemap/metric-cookbook.mjs';
import { generateOnboardingMarkdown } from './codemap/onboarding.mjs';

export {
  assessMapFreshness,
  buildCompositeCodeMapQuery,
  buildFeatureMap,
  buildLivingDataAtlas,
  buildMapEvolution,
  buildMapSnapshot,
  buildMetricsCookbook,
  buildSuggestedSemanticRules,
  collectRepoRevisions,
  computeBlastRadius,
  deriveFeatureModule,
  diffMapSnapshots,
  extractControllerDocs,
  generateBlastRadiusMarkdown,
  generateFeatureMapMarkdown,
  generateMapChangelogMarkdown,
  generateMetricsCookbookMarkdown,
  generateOnboardingMarkdown,
  isReadOnlySelectSql,
  matchMetricQuestion,
  parseQuestionWindow,
  renderRecipeSql,
  createRoutePatternMatcher,
  generateDataAtlasHtml,
  generateDataAtlasMarkdown,
  generateLivingSystemMapMarkdown,
  getGraphProvider,
  indexQaSpecs,
  indexRepositoriesSource,
  indexRepositorySource,
  listCodeMapAdapters,
  listGraphProviders,
  loadSchemaSnapshot,
  loadSemanticRules,
  matchRuntimeRouteToPattern,
  mergeLivingCodeMap,
  migrateCodeMapSchema,
  normalizeRoutePath,
  queryGraphComposite,
  registerCodeMapAdapter,
  registerGraphProvider,
  resolveCodeMapInputs,
  resolveGraphSnapshot,
  syncImpactMapFromCodeMap,
  syncLivingCodeMap,
  unregisterCodeMapAdapter,
  unregisterGraphProvider,
};

/**
 * CLI handler for `aitw map` (CodeMap v5 + Graph Impact Index + optional composite query).
 * @param {{
 *   lang?: string,
 *   target?: string,
 *   qaDir?: string,
 *   repo?: string | string[],
 *   repos?: string[],
 *   maxScanFiles?: number,
 *   engine?: string,
 *   query?: string,
 *   flow?: string,
 *   ask?: string,
 *   blast?: string,
 *   schemaPath?: string,
 *   semanticRulesPath?: string,
 *   noHtml?: boolean,
 *   noSyncImpact?: boolean,
 *   force?: boolean,
 *   dryRun?: boolean,
 *   json?: boolean,
 * }} [options]
 * @returns {Promise<number>}
 */
export async function runMapCommand(options = {}) {
  const lang = options.lang === 'zh' ? 'zh' : 'en';
  const asJson = Boolean(options.json);
  /** @param {string} msg @param {{ exitCode?: 1 | 64, blockerKind?: string | null, recoverySteps?: string[], nextRecommendedActions?: string[] }} [meta] */
  const failMap = (msg, meta = {}) => {
    if (!asJson) console.error(msg);
    return emitCommandResult(
      buildCommandResult({
        tool: 'map',
        outcome: 'fail',
        ok: false,
        exitCode: meta.exitCode ?? 1,
        recoverable: true,
        blockerKind: meta.blockerKind ?? null,
        recoverySteps: meta.recoverySteps || [],
        nextRecommendedActions: meta.nextRecommendedActions || meta.recoverySteps || [],
        summary: msg,
        data: { error: msg },
      }),
      { asJson, compatSpreadData: false }
    );
  };
  if (options.maxScanFiles !== undefined && (!Number.isSafeInteger(options.maxScanFiles) || options.maxScanFiles < 1)) {
    return failMap(lang === 'zh' ? '--max-scan-files 必须是正整数' : '--max-scan-files must be a positive integer', {
      exitCode: 64,
      blockerKind: 'USAGE_ERROR',
    });
  }
  if (!options.target) {
    return failMap(lang === 'zh' ? '缺少 --target 参数' : 'Missing --target option', {
      blockerKind: 'USAGE_ERROR',
      recoverySteps: [
        lang === 'zh'
          ? `请传入 --target <业务仓库路径>: npx ai-test-workbench@${WORKBENCH_VERSION} map --target <repo>`
          : `Pass --target <repo-path>: npx ai-test-workbench@${WORKBENCH_VERSION} map --target <repo>`,
      ],
      nextRecommendedActions: ['Run "aitw map --target <repo-path> --json".'],
    });
  }

  const resolvedTarget = path.resolve(options.target);
  const qaDir = resolveQaDirectory(resolvedTarget, options.qaDir);
  if (!qaDir) {
    return failMap(lang === 'zh' ? `未找到 QA 目录: ${options.target}` : `QA directory not found: ${options.target}`, {
      blockerKind: 'WORKSPACE_NOT_INITIALIZED',
      recoverySteps: [
        lang === 'zh'
          ? `请先初始化 QA 工作区: npx ai-test-workbench@${WORKBENCH_VERSION} init --target "${resolvedTarget}"`
          : `Initialize QA workspace first: npx ai-test-workbench@${WORKBENCH_VERSION} init --target "${resolvedTarget}"`,
      ],
      nextRecommendedActions: [`Run "aitw init --target ${resolvedTarget}" or call aitest_bootstrap(target) before "aitw map".`],
    });
  }

  const out = await syncLivingCodeMap(qaDir, {
    lang,
    repo: options.repo,
    repos: options.repos,
    maxScanFiles: options.maxScanFiles,
    engine: options.engine,
    query: options.query,
    flow: options.flow,
    ask: options.ask,
    blast: options.blast,
    schemaPath: options.schemaPath,
    semanticRulesPath: options.semanticRulesPath,
    noHtml: Boolean(options.noHtml),
    syncImpact: !options.noSyncImpact,
    refreshStale: true,
    skipWriteIfUnchanged: options.force ? false : true,
    force: Boolean(options.force),
  });

  if (!options.json) {
    for (const w of out.warnings || []) console.warn(`[CodeMap WARN] ${w}`);
    const ge = out.graphEngine || { provider: 'builtin', mode: 'builtin-fallback' };
    const ds = out.dataAtlasSummary;
    console.log(
      lang === 'zh'
        ? `\n[CodeMap v5] 活体代码知识图谱已更新至 Revision #${out.revision} (引擎=${ge.provider}/${ge.mode})。共 ${out.coverage.totalRoutes} 条活跃路由，关联用例 ${out.coverage.coveredRoutes} 条 (${out.coverage.coveragePct}%)，API ${out.apisCount} 个，调用链 ${out.serviceChainsCount} 条，数据实体 ${ds?.totalEntities ?? 0} 个，开放缺陷 ${out.openDefects} 项。`
        : `\n[CodeMap v5] Living Code Map updated to Revision #${out.revision} (engine=${ge.provider}/${ge.mode}). ${out.coverage.coveredRoutes}/${out.coverage.totalRoutes} active routes linked to specs (${out.coverage.coveragePct}%), ${out.apisCount} APIs, ${out.serviceChainsCount} service chains, ${ds?.totalEntities ?? 0} data entities, ${out.openDefects} open defect(s).`
    );
    console.log(`  JSON Knowledge : ${out.codeMapPath}`);
    console.log(`  System Map MD  : ${out.systemMapMdPath}`);
    console.log(`  Graph Index    : ${out.graphImpactIndexPath}`);
    if (out.dataAtlasPath) console.log(`  Data Atlas     : ${out.dataAtlasPath}`);
    if (out.dataAtlasMdPath) console.log(`  Data Atlas MD  : ${out.dataAtlasMdPath}`);
    if (out.atlasViewerPath) console.log(`  Atlas Viewer   : ${out.atlasViewerPath}`);
    if (out.featureMapMdPath) console.log(`  Feature Map MD : ${out.featureMapMdPath}`);
    if (out.dataFlowPath) console.log(`  Data Flow JSON : ${out.dataFlowPath}`);
    if (out.dataFlowMdPath) console.log(`  Data Flow MD   : ${out.dataFlowMdPath}`);
    if (out.projectViewerPath) console.log(`  Project Viewer : ${out.projectViewerPath}`);
    if (out.flowQuery) {
      console.log(`  Flow: status=${out.flowQuery.status} methods=${out.flowQuery.methods.length} edges=${out.flowQuery.edges.length}`);
    }
    if (out.metricsCookbookMdPath) console.log(`  Metrics MD     : ${out.metricsCookbookMdPath}`);
    if (out.onboardingMdPath) console.log(`  Onboarding MD  : ${out.onboardingMdPath}`);
    if (out.featureMapSummary) {
      const fs0 = out.featureMapSummary;
      console.log(`  Features       : ${fs0.features} (P0 ${fs0.byTier.P0}, P1 ${fs0.byTier.P1}, linked specs ${fs0.testedFeatures}, unlinked P0 ${fs0.untestedP0})`);
    }
    if (out.freshness && out.freshness.status !== 'fresh') console.log(`  Freshness      : ${out.freshness.status} — ${out.freshness.advice}`);
    if (out.askResult) {
      console.log(`  Ask("${out.askResult.question}"): ${out.askResult.matches.length} recipe(s), window=${out.askResult.window.label || 'default'}`);
      for (const m of out.askResult.matches.slice(0, 3)) console.log(`\n-- [${m.recipeId}] ${lang === 'zh' ? m.title.zh : m.title.en} (confidence=${m.confidence})\n${m.sql}`);
    }
    if (out.blastResult) {
      const br = out.blastResult;
      console.log(`  Blast(${br.targets.join(', ')}): risk=${br.risk.level} match=${br.matchStatus} regression=${br.recommendedMode} apis=${br.counts.apis} routes=${br.counts.routes} features=${br.counts.features} (without specs ${br.counts.untestedFeatures}) tables=${br.counts.tables}`);
      if (br.displayTruncated) console.log(`    Display limited: ${br.displayReasons.join(', ')}`);
      for (const r of br.risk.reasons) console.log(`    - ${r}`);
      for (const e of br.entryPoints) console.log(`    - ${e.kind} ${e.id} L${e.line || '?'}`);
    }
    if (out.queryResult) {
      console.log(
        `  Composite Query("${out.queryResult.query}"): routes=${out.queryResult.matchedRoutes.length}, apis=${out.queryResult.matchedApis.length}, chains=${out.queryResult.matchedServiceChains.length}, entities=${out.queryResult.matchedEntities?.length ?? 0}, enums=${out.queryResult.matchedEnums?.length ?? 0}, warnings=${out.queryResult.queryWarnings?.length ?? 0}, symbols=${out.queryResult.symbols.length}`
      );
    }
  }
  return emitCommandResult(
    buildCommandResult({
      tool: 'map',
      outcome: 'pass',
      ok: true,
      exitCode: 0,
      summary: `Living Code Map v5 synced rev #${out.revision} (${out.coverage.coveredRoutes}/${out.coverage.totalRoutes} routes linked to specs, ${out.coverage.coveragePct}%, engine=${out.graphEngine?.mode || 'builtin-fallback'})`
        + (out.blastResult ? ` Blast risk=${out.blastResult.risk.level} match=${out.blastResult.matchStatus} regression=${out.blastResult.recommendedMode}` : ''),
      nextRecommendedActions: out.blastResult?.nextActions,
      data: out,
    }),
    { asJson: Boolean(options.json) }
  );
}
