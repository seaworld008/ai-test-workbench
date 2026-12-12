// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { redactSecrets, redactStructuredValue } from '../core/redact.mjs';
import { randomUUID } from 'node:crypto';
import { bootstrapWorkspaceCore } from '../bootstrap.mjs';
import { verifyGovernanceLockInQaDir } from '../audit.mjs';
import { verifyChangeCore } from '../verdict.mjs';
import { executeSuiteCore } from '../runner.mjs';
import { inspectBrowserCache } from '../core/browser-cache.mjs';
import { resolvePlaywrightCli } from '../core/playwright-resolve.mjs';
import { loadRuntimeConfig, isLoopbackHttpUrl } from '../core/runtime-config.mjs';
import { evaluateTargetSafety, loadMergedQaEnv } from '../origin-guard.mjs';
import { syncLivingCodeMap } from '../codemap/sync.mjs';
import { mapReadiness, readRecord, replaceFile } from '../codemap/checkpoint.mjs';
import { resolveImpactRepos } from '../impact/java-support.mjs';
import { verifyLedgerBindingInQaDir } from '../kernel/gate/ledger-verify.mjs';
import { flattenPlaywrightResults } from '../core/playwright-results.mjs';
import { computeWorkspaceInputHash } from '../kernel/gate/workspace-hash.mjs';
import { runProcess } from '../core/proc.mjs';
import { buildPlaywrightChildEnv } from '../runner/env-and-failures.mjs';
import { decide, fingerprint, learn } from './planner.mjs';
import { discoverCases, recordKnowledge, stageCases, unstageNewCases } from './cases.mjs';
import { ensureServer, exploreLive, sandboxLease } from './runtime.mjs';
import { collectMetadata } from './metadata.mjs';
import { handleFailures } from './repair.mjs';

/** @param {string} qa @param {string} target @param {string} runId */
function validatedResults(qa, target, runId) {
  const file = path.join(qa, 'reports/results.json');
  const raw = readRecord(file);
  if (!runId || !raw || raw.config?.metadata?.runId !== runId) return [];
  const bound = verifyLedgerBindingInQaDir(qa, file, raw, {
    expectedRunId: runId,
    requireT1Mac: true,
    currentWorktreeHash: computeWorkspaceInputHash(qa, target),
  });
  return bound.ok && bound.trustTier === 'T1' ? flattenPlaywrightResults(raw) : [];
}

/** @param {string} qa @param {string[]} files @param {string} baseUrl @param {AbortSignal} signal */
async function qualify(qa, files, baseUrl, signal) {
  if (!files.length) return true;
  for (const [tool, args] of [
    ['typescript/bin/tsc', ['--noEmit', '-p', 'tsconfig.json']],
    ['eslint/bin/eslint.js', files],
  ]) {
    const check = await runProcess(process.execPath, [path.join(qa, 'node_modules', String(tool)), ...args], {
      cwd: qa,
      env: buildPlaywrightChildEnv(),
      timeoutMs: 60000,
      signal,
    });
    if (check.code !== 0) throw Error('Generated test check failed: ' + tool + ' ' + check.stdout.slice(0, 240));
  }
  const trialPath = '.aitest/jobs/autonomy/trial-' + randomUUID() + '.json';
  const result = await executeSuiteCore({
    target: qa,
    baseUrl,
    suite: 'all',
    allowMutation: false,
    autonomous: true,
    files,
    isolatedResultsPath: trialPath,
    signal,
    retries: 0,
  });
  const trial = readRecord(path.join(qa, trialPath));
  if (!result.ok || !trial) return false;
  const actual = flattenPlaywrightResults(trial);
  return files.every((f) =>
    actual.some(
      (t) =>
        t.status === 'expected' &&
        t.file.replaceAll('\\', '/').replace(/^tests\//, '') === f.replace(/^tests\//, '') &&
        t.specTitle?.includes('REQ-AUTO-' + path.basename(f).slice(5, 21).toUpperCase())
    )
  );
}

/** @param {Record<string,any>} opts */
export async function runCycle(opts) {
  const { target, qa, dir, signal } = opts;
  const cycleId = randomUUID();
  const startedAt = new Date().toISOString();
  const memoryFile = path.join(dir, 'history.json');
  const memory = readRecord(memoryFile) || {};
  const read = (/** @type {string} */ name) => readRecord(path.join(qa, 'knowledge', name + '.json'));
  const prior = read('autonomy');
  const checkpoint = path.join(dir, 'checkpoint.json');
  const previous = readRecord(checkpoint);
  /** @type {Record<string,any>} */
  const report = {
    cycleId,
    startedAt,
    phase: 'bootstrap',
    verdict: 'blocked',
    exitCode: 2,
    trustTier: 'T0',
    mergeGradeGreen: false,
    resumedFrom: opts.resume ? previous?.cycleId : undefined,
    stages: [],
    coverageGaps: [],
  };
  /** @param {string} name */
  function phase(name) {
    signal.throwIfAborted();
    report.phase = name;
    report.stages.push({ name, at: new Date().toISOString() });
    replaceFile(checkpoint, JSON.stringify(report));
  }
  let close = () => {};
  let cleanup = async () => {};
  try {
    phase('bootstrap');
    const lock = path.join(qa, '.aitest/governance.lock');
    if (fs.existsSync(qa) && fs.readdirSync(qa).some((/** @type {string} */ n) => n !== '.aitest') && !fs.existsSync(lock))
      throw Error('Unmanaged QA workspace');
    if (fs.existsSync(lock) && !verifyGovernanceLockInQaDir(qa).ok) throw Error('Governance lock mismatch');
    const ready = !!resolvePlaywrightCli(qa) && inspectBrowserCache(qa).ready;
    const boot = await bootstrapWorkspaceCore({
      target,
      signal,
      qaDir: path.relative(target, qa),
      baseUrl: isLoopbackHttpUrl(opts.baseUrl) ? opts.baseUrl : undefined,
      loop: 'none',
      skipInstall: ready,
      skipBrowser: ready,
      lang: opts.lang,
    });
    if (!boot.ok) throw Error(boot.blockerKind || 'Bootstrap failed');
    const runtime = loadRuntimeConfig(qa).config;
    const env = loadMergedQaEnv(qa);
    const base = opts.baseUrl || env.TEST_BASE_URL || runtime?.baseURL;
    if (base) env.TEST_BASE_URL = base;
    const safety = evaluateTargetSafety(env);
    if (!safety.ok) throw Error('Target blocked by project policy');
    const sandbox = sandboxLease(dir, cycleId, env);
    cleanup = sandbox.cleanup;
    await cleanup();
    phase('map');
    report.metadata = await collectMetadata(dir, process.env, signal);
    signal.throwIfAborted();
    const repos = resolveImpactRepos(target, qa);
    const before = mapReadiness(qa, repos);
    const mapOptions = { lang: opts.lang, refreshStale: true, skipWriteIfUnchanged: true, schemaPath: report.metadata.schemaPath };
    if (before.status !== 'fresh' || report.metadata.schemaPath || opts.full) await syncLivingCodeMap(qa, mapOptions);
    report.initialFreshness = before.status;
    if (!base) throw Error('No live target; static maps retained');
    phase('isolation');
    let isolated = null;
    try {
      isolated = await sandbox.allocate(signal);
    } catch {
      await cleanup();
      report.coverageGaps.push({ kind: 'isolation-not-proven' });
    }
    const baseUrl = isolated || base;
    report.access = isolated ? 'disposable' : 'read-only';
    phase('discover');
    close = await ensureServer(target, baseUrl, runtime, signal);
    if (env.E2E_USERNAME || env.E2E_SESSION_PING_PATH) {
      for (const endpoint of [env.E2E_AUTH_LOGIN_PATH, env.E2E_SESSION_PING_PATH]) {
        if (endpoint && new URL(endpoint, baseUrl).origin !== new URL(baseUrl).origin)
          throw Error('Unexpected authentication origin');
      }
      const auth = await executeSuiteCore({
        target: qa,
        baseUrl,
        suite: 'all',
        allowMutation: false,
        autonomous: true,
        files: ['tests/auth.setup.ts'],
        isolatedResultsPath: '.aitest/jobs/autonomy/auth.json',
        signal,
        retries: 0,
      });
      report.auth = auth.ok ? 'ready' : 'unavailable';
    }
    let live = await exploreLive(qa, baseUrl, opts.maxPages || 30, signal);
    let topology = live.topology;
    report.snapshotId = topology.snapshotId;
    report.arrival = topology.browserProperties.arrival;
    report.propertyStatus = topology.browserProperties.status;
    if (topology.artifactErrors?.length) throw Error('Incomplete exploration artifacts');
    let observations = discoverCases(read('code-map'), topology, read('api-schemas'), read('feature-map'), prior?.tests || {});

    phase('plan');
    const ordered = [...observations.cases].sort((a, b) => (memory[b.id]?.weight || 0) - (memory[a.id]?.weight || 0));
    const plan = await decide(ordered, memory, { hostPlan: opts.hostPlan, signal });
    report.ai = plan.evidence;
    report.modelPending = Boolean(plan.evidence.failure);
    report.autonomyStatus = plan.evidence.mode === 'deterministic' ? 'deterministic-only' : plan.evidence.mode;
    report.actions = plan.actions;
    report.strategy = plan.strategy;
    // A model can request a broader second observation. Explicit caller budgets remain hard caps.
    if (
      plan.strategy === 'explore' &&
      !opts.maxPages &&
      !topology.authRequired &&
      live.exitCode === 0 &&
      (topology.pages.length >= 30 || topology.reconciliation?.staticUncoveredRoutes?.length)
    ) {
      phase('expand');
      live = await exploreLive(qa, baseUrl, 90, signal);
      topology = live.topology;
      report.snapshotId = topology.snapshotId;
      report.arrival = topology.browserProperties.arrival;
      report.propertyStatus = topology.browserProperties.status;
      if (topology.artifactErrors?.length) throw Error('Incomplete expanded observation');
      observations = discoverCases(read('code-map'), topology, read('api-schemas'), read('feature-map'), prior?.tests || {});
      const rank = new Map(plan.ordered.map((c, i) => [c.id, i]));
      plan.ordered = observations.cases.slice().sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
    }
    report.coverageGaps.push(...observations.gaps.slice(0, 100));
    report.discovered = observations.cases.length;
    phase('generate');
    const staged = stageCases(qa, plan.ordered, prior?.tests || {}, 40);
    report.generated = staged.added;
    report.preserved = staged.preserved;
    report.pending = staged.pending;
    let trial = true;
    try {
      phase('qualify');
      trial = await qualify(qa, staged.added, baseUrl, signal);
    } catch (e) {
      unstageNewCases(qa, staged);
      throw e;
    }
    report.trialPassed = trial;
    let fresh = mapReadiness(qa, repos);
    if (staged.added.length || fresh.status !== 'fresh') {
      try {
        await syncLivingCodeMap(qa, mapOptions);
        fresh = mapReadiness(qa, repos);
      } catch {
        report.coverageGaps.push({ kind: 'refresh-failed' });
        fresh = { ...fresh, status: 'unknown' };
      }
    }
    report.freshness = fresh.status;
    const full =
      opts.full ||
      !prior ||
      staged.added.length ||
      staged.preserved.length ||
      isolated ||
      fresh.status !== 'fresh' ||
      plan.strategy !== 'impact';
    const discoveryFailure =
      live.exitCode === 1 ||
      topology.serverErrors?.length > 0 ||
      topology.envelopeErrors?.some((/** @type {any} */ e) => Number(e.code) >= 500);
    const blocker =
      live.exitCode !== 0 && !discoveryFailure
        ? 'inconclusive exploration'
        : topology.authRequired || report.auth === 'unavailable'
          ? 'authentication required'
          : !observations.cases.length
            ? 'no observable operations'
            : staged.pending.length
              ? 'generation budget'
              : null;
    const settings = {
      target,
      baseUrl,
      base: opts.base,
      qaDir: path.relative(target, qa),
      mode: full ? 'full' : 'impact',
      lang: opts.lang,
      allowMutation: Boolean(isolated),
      autonomous: true,
      signal,
      budgetMs: opts.budgetMs,
      discoveryFailure,
      autonomyBlocker: blocker || (!trial ? 'Generated tests did not independently pass' : null),
      aiEvidence: {
        ...plan.evidence,
        cycleId,
        snapshotId: topology.snapshotId,
        mapRevision: read('code-map')?.revision,
        planDigest: fingerprint(plan.ordered.map((c) => c.id)),
      },
    };
    phase('verify');
    let verdict = /** @type {any} */ (await verifyChangeCore(settings));
    if (!verdict.ok && verdict.runId) {
      phase('diagnose');
      const healing = await handleFailures(qa, verdict, baseUrl, !!isolated, signal);
      report.triage = healing.actions;
      if (!isolated && (healing.repaired || (healing.actions.length && healing.actions.every((x) => x.category === 'B')))) {
        try {
          phase('recheck');
          const second = await verifyChangeCore({ ...settings, mode: 'full' });
          signal.throwIfAborted();
          report.previousRun = verdict.runId;
          report.previousVerdict = verdict.verdict;
          verdict = second;
          if (!second.ok) {
            // The recheck owns the latest ledger and may reveal a new product defect.
            if (verdict.runId) {
              const followup = await handleFailures(qa, verdict, baseUrl, true, signal);
              report.recheckTriage = followup.actions;
            }
            healing.rollback();
            report.rolledBack = healing.repaired;
          }
        } catch (e) {
          healing.rollback();
          throw e;
        }
      }
    }
    phase('learn');
    const results = validatedResults(qa, target, verdict.runId);
    if (
      results.length &&
      verdict.gates?.governance === 'pass' &&
      verdict.gates?.static === 'pass' &&
      verdict.gates?.semanticDiff === 'pass'
    ) {
      const next = learn(memory, observations.cases, results, verdict.runId);
      replaceFile(memoryFile, JSON.stringify(next));
      report.learning = next.review;
    }
    report.knowledge = recordKnowledge(qa, observations, staged, verdict, results);
    Object.assign(report, {
      verdict: verdict.verdict,
      exitCode: verdict.exitCode,
      trustTier: verdict.trustTier,
      runId: verdict.runId,
      scope: verdict.scope,
      gates: verdict.gates,
      counts: verdict.counts,
      acceptanceScope: verdict.acceptanceScope,
      blockerKind: blocker || verdict.blockerKind,
      gateErrors: verdict.gateErrors?.slice(0, 6),
    });
    if (verdict.ok && (!results.length || !trial)) throw Error('Missing independent trial or run binding');
    phase('complete');
  } catch (error) {
    report.blockerKind = signal.aborted ? 'cancelled' : report.phase;
    report.message = error instanceof Error ? redactSecrets(error.message).slice(0, 350) : 'Execution blocked';
    report.verdict = 'blocked';
    report.exitCode = 2;
    report.trustTier = 'T0';
  } finally {
    close();
    try {
      await cleanup();
    } catch {
      Object.assign(report, { verdict: 'blocked', exitCode: 2, trustTier: 'T0', blockerKind: 'cleanup-unconfirmed' });
    }
  }
  report.finishedAt = new Date().toISOString();
  Object.assign(report, redactStructuredValue(report));
  replaceFile(checkpoint, JSON.stringify(report));
  replaceFile(path.join(dir, cycleId + '.json'), JSON.stringify(report));
  return report;
}
