// @ts-check
import path from 'node:path';
import { formatMapBrief } from './codemap/map-brief.mjs';
import {agentAnswer,comparison,readComparison} from './codemap/map-answer.mjs';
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
 *   flows?:string[], rescan?:string[], rescanProfile?:string, brief?:boolean, readOnly?:boolean, incremental?:boolean,
 *   limit?:number, offset?:number, comparePath?:string,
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

  const flows=options.flows||[options.flow || (options.brief?(options.blast||options.query):'') || ''].filter(Boolean);
  const {limit=options.brief?3:80,offset=0}=options;
  if(!Number.isSafeInteger(limit)||limit<1||limit>80||!Number.isSafeInteger(offset)||offset<0||
    flows.length>32||flows.some(s=>!s.trim()||s.length>512)||options.readOnly&&(options.force||options.incremental||options.rescanProfile||options.rescan?.length)){
    return failMap('Use 1–80 for limit, a non-negative offset and up to 32 flow terms. Read-only excludes force/rescan/incremental.',
      {exitCode:64,blockerKind:'USAGE_ERROR'});
  }
  let baseline;
  if(options.comparePath){
    try{baseline=readComparison(options.comparePath);}
    catch{return failMap('Use an accessible map-snapshot.json (up to 64 MiB).',{blockerKind:'INVALID_SNAPSHOT'});}
  }
  let out;
  try{
  out = await syncLivingCodeMap(qaDir, {
    workspaceRoot: resolvedTarget,
    lang,
    repo: options.repo,
    repos: options.repos,
    maxScanFiles: options.maxScanFiles,
    engine: options.engine,
    query: options.query,
    flows,limit,offset,readOnly:options.readOnly,rescan:options.rescan,rescanProfile:options.rescanProfile,brief:options.brief,incremental:options.incremental,
    ask: options.ask,
    blast: options.blast,
    schemaPath: options.schemaPath,
    semanticRulesPath: options.semanticRulesPath,
    noHtml: Boolean(options.noHtml||options.readOnly),
    syncImpact: !options.noSyncImpact,
    refreshStale: true,
    skipWriteIfUnchanged: options.force ? false : true,
    force: Boolean(options.force),
  });
  if(baseline)out={...out,comparison:comparison(baseline,out,flows,options.limit,offset)};
  }catch(err){
    const reason=err instanceof Error?err.message:'';
    if(/^(STALE_INDEX|INDEX_ROOT_MISMATCH|INDEX_UNAVAILABLE)$/.test(reason))
      return failMap('Read-only map unavailable. Verify the source roots and refresh the index.',{
        blockerKind:reason,recoverySteps:['aitw map --target "'+resolvedTarget+'" --force --json']});
    if(reason.includes('--rescan'))return failMap(reason,{exitCode:64,blockerKind:'USAGE_ERROR'});
    throw err;
  }

  if (!options.json) {
    for (const w of out.warnings || []) console.warn(`[CodeMap WARN] ${w}`);
    console.log(formatMapBrief(out,lang));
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
  const data=agentAnswer(out,options);
  return emitCommandResult(
    buildCommandResult({
      tool: 'map',
      outcome: 'pass',
      ok: true,
      exitCode: 0,
      summary: options.brief ? 'Static map #'+out.revision+' · businessExecuted='+out.flowSummary.businessExecuted :
        `Living Code Map v5 synced rev #${out.revision} (${out.coverage.coveredRoutes}/${out.coverage.totalRoutes} routes linked to specs, ${out.coverage.coveragePct}%, engine=${data.assessment.selection})`
        + (out.flowQuery ? ` Flow ${out.flowQuery.status} seeds=${out.flowQuery.seedCount} truncated=${out.flowQuery.displayTruncated}` : '')
        + (out.blastResult ? ` Blast risk=${out.blastResult.risk.level} match=${out.blastResult.matchStatus} regression=${out.blastResult.recommendedMode}` : ''),
      nextRecommendedActions: out.blastResult?.nextActions,
      data,
    }),
    { asJson: Boolean(options.json), compatSpreadData: !options.brief, compact:options.brief }
  );
}
