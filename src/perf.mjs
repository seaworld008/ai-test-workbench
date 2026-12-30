// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { resolveQaDirectory } from './agents.mjs';
import { syncLivingCodeMap } from './codemap.mjs';
import { loadWorkbenchConfig } from './core/config.mjs';
import { buildCommandResult, emitCommandResult } from './core/outcome.mjs';
import { loadRuntimeConfig } from './core/runtime-config.mjs';
import {
  DEFAULT_BLOCKED_ENDPOINTS,
  checkOutgoingRequestSafety,
  compileBlockedEndpointRules,
  evaluateTargetSafety,
  loadMergedQaEnv,
  parseLowerCsvList,
} from './origin-guard.mjs';
import {
  DEFAULT_BUDGET,
  buildPerfMarkdown,
  computeLatencyPercentiles,
  evaluatePerfBudget,
  resolvePerfTargetRoutes,
} from './perf/budget.mjs';
import { runBrowserPerfProfile, runReadOnlyApiBenchmark } from './perf/collectors.mjs';
import { runSseStreamBenchmark } from './perf/streaming.mjs';

export { computeLatencyPercentiles, evaluatePerfBudget, runBrowserPerfProfile, runSseStreamBenchmark };

/** @param {string} p */
function readJsonSafe(p) {
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

/** @param {Record<string, any>} [options] */
export async function runPerfCommand(options = {}) {
  const lang = options.lang === 'zh' ? 'zh' : 'en';
  const asJson = Boolean(options.json);
  /** @param {number} exitCode @param {string} msg @param {'fail' | 'blocked' | 'usage'} [outcome] */
  const failPerf = (exitCode, msg, outcome = exitCode === 2 ? 'blocked' : exitCode === 64 ? 'usage' : 'fail') => {
    if (!asJson) console.error(msg);
    return emitCommandResult(
      buildCommandResult({
        tool: 'perf',
        outcome,
        ok: false,
        exitCode,
        summary: msg,
        blockerKind: exitCode === 2 ? 'TARGET_OR_CONFIG_BLOCKED' : exitCode === 64 ? 'USAGE_ERROR' : null,
        data: { error: msg },
      }),
      { asJson, compatSpreadData: false }
    );
  };
  if (!options.target) {
    return failPerf(1, lang === 'zh' ? '缺少 --target 参数' : 'Missing --target option');
  }

  const qaDir = resolveQaDirectory(options.target, options.qaDir);
  if (!qaDir) {
    return failPerf(1, lang === 'zh' ? `未找到 QA 目录: ${options.target}` : `QA directory not found: ${options.target}`);
  }

  const wbCfg = loadWorkbenchConfig({ qaDir });
  if (!wbCfg.ok) {
    return failPerf(2, `[Config Blocked] ${wbCfg.errors.join('; ') || 'Invalid workbench config.'}`, 'blocked');
  }
  const runtimeCfgRes = loadRuntimeConfig(qaDir);
  if (!runtimeCfgRes.ok) {
    return failPerf(2, `[Runtime Config Blocked] ${runtimeCfgRes.errors.join('; ') || 'Invalid aitest.runtime.json.'}`, 'blocked');
  }
  /** @type {Record<string, string>} */
  const overrides = {};
  if (options.baseUrl) overrides.TEST_BASE_URL = options.baseUrl;
  const mergedEnv = loadMergedQaEnv(qaDir, { ...process.env, ...overrides });
  if (!mergedEnv.TEST_BASE_URL && runtimeCfgRes.config?.baseURL) {
    mergedEnv.TEST_BASE_URL = runtimeCfgRes.config.baseURL;
  }
  const safety = evaluateTargetSafety(mergedEnv);
  if (!safety.ok || !safety.baseURL) {
    const errs = safety.errors.length > 0 ? safety.errors : ['TEST_BASE_URL is required for perf.'];
    if (!asJson) {
      for (const err of errs) console.error(`[Target Guard Blocked] ${err}`);
    }
    return emitCommandResult(
      buildCommandResult({
        tool: 'perf',
        outcome: 'blocked',
        ok: false,
        exitCode: 2,
        summary: `[Target Guard Blocked] ${errs[0]}`,
        blockerKind: 'TARGET_GUARD_BLOCKED',
        data: { error: errs.join('; '), errors: errs },
      }),
      { asJson, compatSpreadData: false }
    );
  }

  const mode = (options.mode || 'all').toLowerCase();
  if (!['all', 'browser', 'api', 'sse'].includes(mode)) {
    return failPerf(64, `Invalid --mode "${mode}". Use: all | browser | api | sse`, 'usage');
  }

  const existingCm = readJsonSafe(path.join(qaDir, 'knowledge', 'code-map.json'));
  const routes = resolvePerfTargetRoutes(options.routes, existingCm);

  const perfGuardConfig = {
    baseURL: safety.baseURL,
    allowedHosts: safety.allowedHosts,
    allowedOrigins: safety.allowedOrigins,
    deniedOrigins: safety.deniedOrigins,
    extraEgressHosts: safety.extraEgressHosts,
    egressMode: safety.egressMode || 'allowlist',
    blockedRules: compileBlockedEndpointRules(mergedEnv.TEST_BLOCKED_ENDPOINTS ?? DEFAULT_BLOCKED_ENDPOINTS),
    abortThirdPartyHosts: parseLowerCsvList(mergedEnv.TEST_ABORT_THIRD_PARTY_HOSTS ?? ''),
    strictReadonly: true,
  };

  for (const rPath of routes) {
    const resolvedRouteUrl = new URL(rPath, safety.baseURL).toString();
    const rCheck = checkOutgoingRequestSafety('GET', resolvedRouteUrl, perfGuardConfig);
    if (rCheck.blocked) {
      return failPerf(2, `[Target Guard Blocked] Perf route "${rPath}" blocked: ${rCheck.reason}`, 'blocked');
    }
  }

  const concurrency = Math.min(20, Math.max(1, Number(options.concurrency || 4)));
  const iterations = Math.min(200, Math.max(1, Number(options.iterations || (mode === 'sse' ? 5 : 12))));
  const plannedEndpoint = mode === 'all' || mode === 'api' ? options.endpoint || mergedEnv.E2E_API_HEALTH_PATH || '/' : null;
  const plannedSseEndpoint =
    mode === 'sse' || (mode === 'all' && options.sseEndpoint)
      ? options.sseEndpoint || options.endpoint || '/api/stream'
      : null;

  const epUrl = plannedEndpoint ? new URL(plannedEndpoint, safety.baseURL).toString() : null;
  if (epUrl) {
    const epCheck = checkOutgoingRequestSafety('GET', epUrl, perfGuardConfig);
    if (epCheck.blocked) {
      return failPerf(2, `[Target Guard Blocked] Perf endpoint "${plannedEndpoint}" blocked: ${epCheck.reason}`, 'blocked');
    }
  }
  const sseUrl = plannedSseEndpoint ? new URL(plannedSseEndpoint, safety.baseURL).toString() : null;
  if (sseUrl) {
    const sseCheck = checkOutgoingRequestSafety('GET', sseUrl, perfGuardConfig);
    if (sseCheck.blocked) {
      return failPerf(2, `[Target Guard Blocked] Perf SSE endpoint "${plannedSseEndpoint}" blocked: ${sseCheck.reason}`, 'blocked');
    }
  }

  const budgetPath = path.join(qaDir, 'perf-budget.json');
  if (options.dryRun) {
    return emitCommandResult(
      buildCommandResult({
        tool: 'perf',
        outcome: 'pass',
        ok: true,
        exitCode: 0,
        summary: `Dry-run perf plan (mode=${mode}, routes=${routes.length})`,
        data: {
          dryRun: true,
          baseURL: safety.baseURL,
          mode,
          readOnly: true,
          routes: mode === 'api' || mode === 'sse' ? [] : routes,
          endpoint: plannedEndpoint,
          sseEndpoint: plannedSseEndpoint,
          budgetPath,
          budgetConfigured: fs.existsSync(budgetPath),
          budgetPassed: true,
          violations: [],
          browserMetrics: [],
          apiBenchmark: null,
          sseBenchmark: null,
        },
      }),
      { asJson: Boolean(options.json) }
    );
  }

  const browserMetrics =
    mode === 'api' || mode === 'sse'
      ? []
      : await runBrowserPerfProfile(qaDir, safety.baseURL, routes, {
          samples: options.samples,
          throttle: Boolean(options.throttle),
          guardConfig: perfGuardConfig,
        });

  const apiBenchmark = epUrl ? await runReadOnlyApiBenchmark(epUrl, concurrency, iterations, perfGuardConfig) : null;
  const sseBenchmark = sseUrl ? await runSseStreamBenchmark(sseUrl, Math.min(100, iterations), perfGuardConfig) : null;
  const budgetCfg = readJsonSafe(budgetPath) || DEFAULT_BUDGET;
  const prevSnapshots = existingCm?.perfSnapshots || [];
  const lastBaseline = prevSnapshots.length > 0 ? prevSnapshots[prevSnapshots.length - 1] : null;
  const evalOut = evaluatePerfBudget({ browserMetrics, apiBenchmark, sseBenchmark }, budgetCfg, options.checkRegression ? lastBaseline : null);
  if ((mode === 'all' || mode === 'browser') && routes.length > 0 && browserMetrics.length === 0) {
    evalOut.ok = false;
    evalOut.violations.unshift(`[Measurement] No browser route was measured: the playwright package is not installed in ${qaDir}.`);
  }

  const report = {
    baseURL: safety.baseURL,
    measuredAt: new Date().toISOString(),
    mode,
    readOnly: true,
    budgetPassed: evalOut.ok,
    violations: evalOut.violations,
    browserMetrics,
    apiBenchmark,
    sseBenchmark,
  };

  const exitCode = options.enforceBudget && !evalOut.ok ? 1 : 0;
  const reportsDir = path.join(qaDir, 'reports');
  fs.mkdirSync(reportsDir, { recursive: true });
  const jsonPath = path.join(reportsDir, 'perf-report.json');
  const mdPath = path.join(reportsDir, 'perf-summary.md');
  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  fs.writeFileSync(mdPath, buildPerfMarkdown(report, lang), 'utf8');

  let codeMapSyncError = /** @type {string | null} */ (null);
  if (fs.existsSync(path.join(qaDir, 'knowledge', 'code-map.json'))) {
    try {
      await syncLivingCodeMap(qaDir, { workspaceRoot:options.target, lang, engine: 'builtin', syncImpact: false });
    } catch (err) {
      // The measurement is already persisted; a failed map refresh must not hide its verdict.
      codeMapSyncError = String(/** @type {Error} */ (err)?.message || err).slice(0, 240);
    }
  }

  if (!options.json) {
    console.log(
      lang === 'zh'
        ? `\n[Perf] 性能探测完成 (Browser 路由=${browserMetrics.length}, LCP=${browserMetrics[0]?.lcpMs ?? '-'}ms, API P95=${apiBenchmark?.p95Ms ?? '-'}ms, RPS=${apiBenchmark?.rps ?? '-'})`
        : `\n[Perf] Benchmark complete (routes=${browserMetrics.length}, LCP=${browserMetrics[0]?.lcpMs ?? '-'}ms, API P95=${apiBenchmark?.p95Ms ?? '-'}ms, RPS=${apiBenchmark?.rps ?? '-'})`
    );
    console.log(`  Perf JSON    : ${jsonPath}\n  Perf Summary : ${mdPath}`);
    for (const v of evalOut.violations) console.warn(`  [PERF WARN] ${v}`);
    if (codeMapSyncError) console.warn(`  [PERF WARN] Living Code Map sync failed: ${codeMapSyncError}`);
  }

  return emitCommandResult(
    buildCommandResult({
      tool: 'perf',
      outcome: exitCode === 0 ? 'pass' : 'fail',
      ok: exitCode === 0,
      exitCode,
      summary: `Perf benchmark (routes=${browserMetrics.length}, budgetPassed=${evalOut.ok}, LCP=${browserMetrics[0]?.lcpMs ?? '-'}ms, API P95=${apiBenchmark?.p95Ms ?? '-'}ms)`,
      data: { ...report, jsonPath, mdPath, ...(codeMapSyncError ? { codeMapSyncError } : {}) },
      nextRecommendedActions: codeMapSyncError
        ? [`Repair knowledge/code-map.json or re-run aitest_map_sync; the perf snapshot was not recorded in the map (${codeMapSyncError}).`]
        : [],
    }),
    { asJson: Boolean(options.json) }
  );
}
