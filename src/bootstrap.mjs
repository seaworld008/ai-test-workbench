// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { resolveQaDirectory, syncOfficialAgents } from './agents.mjs';
import { buildCommandResult, emitCommandResult } from './core/outcome.mjs';
import { isLoopbackHttpUrl, loadRuntimeConfig, validateRuntimeConfig } from './core/runtime-config.mjs';
import { resolvePlaywrightCli } from './core/playwright-resolve.mjs';
import { runNpm, runPlaywright } from './core/proc.mjs';
import { detectProjectStack, inferStackRuntimeDefaults, runInit } from './init.mjs';
import { openTrustContext, resolveDefaultDiffBase, resolveGitHeadSha, writeSignedBaselineRef } from './kernel/gate-kernel.mjs';
import { loadMergedQaEnv } from './origin-guard.mjs';

/**
 * Infers a loopback `aitest.runtime.json` specification from host repository files
 * using the declarative `STACK_DESCRIPTORS` and `detectPackageManager` registries.
 * @param {string} repoDir
 * @param {{ baseUrl?: string, healthPath?: string, port?: number }} [options]
 */
export function inferRuntimeConfigForRepo(repoDir, options = {}) {
  const stacks = fs.existsSync(repoDir) ? detectProjectStack(repoDir) : ['Generic Web'];
  const defaults = fs.existsSync(repoDir)
    ? inferStackRuntimeDefaults(repoDir)
    : { stack: 'Generic Web', stacks: ['Generic Web'], packageManager: 'npm', defaultPort: 3000, healthPath: '/', command: null };

  const command = defaults.command;
  const defaultPort = options.port || defaults.defaultPort || 3000;
  const healthPath = options.healthPath || defaults.healthPath || '/';

  const resolvedBaseUrl = options.baseUrl && isLoopbackHttpUrl(options.baseUrl)
    ? options.baseUrl.replace(/\/+$/, '')
    : command
      ? `http://127.0.0.1:${defaultPort}`
      : null;

  return {
    schemaVersion: 1,
    stack: stacks[0] || defaults.stack || 'Generic Web',
    baseURL: resolvedBaseUrl,
    healthPath,
    ...(command && resolvedBaseUrl
      ? {
          webServer: {
            command,
            cwd: '.',
            url: resolvedBaseUrl,
            port: defaultPort,
            timeoutMs: 45_000,
            reuseExistingServer: true,
          },
        }
      : {}),
  };
}

/**
 * Probes an HTTP endpoint up to `timeoutMs` cleanly.
 * @param {string} urlStr
 * @param {number} [timeoutMs]
 * @param {AbortSignal} [signal]
 */
async function probeHttpEndpoint(urlStr, timeoutMs = 2000, signal = undefined) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(urlStr, { method: 'GET', redirect: 'manual', signal: signal ? AbortSignal.any([signal, ac.signal]) : ac.signal });
    return { reachable: true, status: res.status };
  } catch (err) {
    return { reachable: false, status: null, error: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One-call idempotent workspace bootstrapper (`WU-04`):
 * 1) Initializes `<repo>/qa` if missing
 * 2) Sniffs stack & writes validated loopback-only `qa/aitest.runtime.json` if absent
 * 3) Installs `qa/node_modules` & Chromium (unless skipped)
 * 4) Probes local loopback server & performs optional loopback API auth warmup
 * 5) Records `.aitest/baseline-ref` when absent
 *
 * @param {Record<string, any>} [options]
 */
export async function bootstrapWorkspaceCore(options = {}) {
  options.signal?.throwIfAborted();
  const lang = options.lang === 'zh' ? 'zh' : 'en';
  const target = options.target ? path.resolve(options.target) : null;
  if (!target) {
    return {
      ok: false,
      exitCode: 64,
      outcome: /** @type {const} */ ('usage'),
      blockerKind: 'MISSING_TARGET',
      recoverable: true,
      recoverySteps: ['Pass --target <repo-path>.'],
      summary: 'Missing --target <repo-path>',
      data: { error: 'Missing --target' },
    };
  }

  if (options.baseUrl && !isLoopbackHttpUrl(options.baseUrl)) {
    return { ok: false, exitCode: 2, outcome: /** @type {const} */ ('blocked'), blockerKind: 'NON_LOOPBACK_RUNTIME',
      recoverable: true, recoverySteps: ['Use a loopback base URL.'], summary: 'Bootstrap requires a loopback base URL.', data: { target } };
  }
  let qaDir = resolveQaDirectory(target, options.qaDir);
  // A requested new QA subdirectory takes precedence over a host Playwright config at the root.
  if (options.qaDir && qaDir === target && path.resolve(target, options.qaDir) !== target) qaDir = null;
  if (options.dryRun) {
    const qa = qaDir || path.resolve(target, options.qaDir || 'qa');
    const existing = loadRuntimeConfig(qa);
    const inferred = existing.exists && !options.force ? existing.config : inferRuntimeConfigForRepo(qaDir === target ? path.dirname(target) : target, options);
    const errors = existing.exists && !existing.ok ? existing.errors : validateRuntimeConfig(inferred).errors;
    return { ok: !errors.length, exitCode: errors.length ? 2 : 0, outcome: /** @type {'pass'|'blocked'} */ (errors.length ? 'blocked' : 'pass'),
      blockerKind: errors.length ? 'INVALID_RUNTIME_CONFIG' : null, recoverable: true, recoverySteps: errors,
      summary: errors[0] || 'Bootstrap preview', data: { dryRun: true, target, qaDir: qa, runtimeConfig: inferred } };
  }
  if (!qaDir) {
    const initCode = await runInit({
      target,
      qaDir: options.qaDir,
      preset: options.preset || 'generic',
      skipInstall: true,
      skipBrowser: true,
      loop: 'none',
      lang,
      json: true,
      nested: true,
    });
    qaDir = resolveQaDirectory(target, options.qaDir);
    if (initCode !== 0 || !qaDir) {
      return {
        ok: false,
        exitCode: initCode || 2,
        outcome: /** @type {const} */ ('blocked'),
        blockerKind: 'INIT_FAILED',
        recoverable: true,
        recoverySteps: ['Inspect target directory permissions or resolve existing root playwright.config.ts conflict.'],
        summary: `Bootstrap init failed for ${target}`,
        data: { target, initCode },
      };
    }
  }

  const repoDir = path.resolve(qaDir) === target ? path.dirname(qaDir) : target;

  // Validate or generate qa/aitest.runtime.json
  const existingRuntime = loadRuntimeConfig(qaDir);
  let runtimeConfig = existingRuntime.config;
  if (existingRuntime.exists && !existingRuntime.ok) {
    return {
      ok: false,
      exitCode: 2,
      outcome: /** @type {const} */ ('blocked'),
      blockerKind: 'INVALID_RUNTIME_CONFIG',
      recoverable: true,
      recoverySteps: ['Fix or regenerate qa/aitest.runtime.json with valid loopback URLs.'],
      summary: existingRuntime.errors[0],
      data: { qaDir, errors: existingRuntime.errors },
    };
  }
  if (!existingRuntime.exists || options.force) {
    const inferred = inferRuntimeConfigForRepo(repoDir, {
      baseUrl: options.baseUrl,
      healthPath: options.healthPath,
      port: options.port ? Number(options.port) : undefined,
    });
    const validated = validateRuntimeConfig(inferred);
    if (!validated.ok) {
      return {
        ok: false,
        exitCode: 2,
        outcome: /** @type {const} */ ('blocked'),
        blockerKind: 'NON_LOOPBACK_RUNTIME',
        recoverable: false,
        recoverySteps: ['Ensure bootstrap --base-url targets http://127.0.0.1:<port> or http://localhost:<port>.'],
        summary: validated.errors[0],
        data: { qaDir, errors: validated.errors },
      };
    }
    runtimeConfig = validated.config;
    fs.writeFileSync(existingRuntime.path, JSON.stringify(inferred, null, 2) + '\n', 'utf8');
  }

  options.signal?.throwIfAborted();
  // Install Playwright dependencies & Chromium if needed
  const installEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(?:AITEST_(?:AI_|SANDBOX_|HMAC_|MCP_|RESULT_FILE)|E2E_|ACTIONS_ID_TOKEN_|GITHUB_TOKEN|GH_TOKEN)/i.test(key)));
  let depsReady = Boolean(resolvePlaywrightCli(qaDir));
  if (!depsReady && !options.skipInstall) {
    const hasLock = fs.existsSync(path.join(qaDir, 'package-lock.json'));
    const npmRes = await runNpm(
      hasLock ? ['ci', '--include=dev', '--no-audit', '--no-fund'] : ['install', '--include=dev', '--no-audit', '--no-fund'],
      { cwd: qaDir, inheritStdio: false, env: installEnv, timeoutMs: 180000, signal: options.signal }
    );
    options.signal?.throwIfAborted();
    if (npmRes.code !== 0) {
      return {
        ok: false,
        exitCode: 2,
        outcome: /** @type {const} */ ('blocked'),
        blockerKind: 'dependency-install-failed',
        recoverable: true,
        recoverySteps: [`Run "cd qa && npm install" or check npm registry connectivity.`],
        summary: 'Failed to install Playwright dependencies inside qa/.',
        data: { qaDir, stderr: npmRes.stderr.slice(0, 1000) },
      };
    }
    depsReady = Boolean(resolvePlaywrightCli(qaDir));
  }

  if (depsReady && !options.skipInstall && !options.skipBrowser) {
    const brRes = await runPlaywright(qaDir, ['install', 'chromium'], { inheritStdio: false, env: installEnv, timeoutMs: 180000, signal: options.signal });
    options.signal?.throwIfAborted();
    if (brRes.code !== 0) {
      return {
        ok: false,
        exitCode: 2,
        outcome: /** @type {const} */ ('blocked'),
        blockerKind: 'browser-install-failed',
        recoverable: true,
        recoverySteps: ['Run "npx playwright install chromium" inside qa/.'],
        summary: 'Chromium browser installation failed during bootstrap.',
        data: { qaDir },
      };
    }
  }

  const loops = String(options.loop || 'none').split(',').map(loop => loop.trim().toLowerCase()).filter(loop => loop && loop !== 'none');
  const agents = depsReady && !options.skipInstall && loops.length
    ? await syncOfficialAgents(qaDir, { loops, lang, preserveSeed: true }) : null;

  // Record HMAC-signed .aitest/baseline-ref if missing in a git repository
  const baselineRefPath = path.join(qaDir, '.aitest', 'baseline-ref');
  let baselineRef = null;
  if (!fs.existsSync(baselineRefPath)) {
    const baseInfo = resolveDefaultDiffBase(repoDir);
    const sha = baseInfo.isGitRepo ? baseInfo.sha || resolveGitHeadSha(repoDir) : null;
    if (sha && sha !== 'nogit') {
      baselineRef = sha;
      const bootTrust = openTrustContext({ qaDir, repoDir, createKeyIfMissing: true });
      writeSignedBaselineRef(qaDir, {
        baselineRef: sha,
        strategy: baseInfo.strategy,
        repoDir,
        trustContext: bootTrust,
      });
    }
  } else {
    try {
      baselineRef = JSON.parse(fs.readFileSync(baselineRefPath, 'utf8')).baselineRef || null;
    } catch {
      baselineRef = null;
    }
  }

  // Probe target server if configured
  const mergedEnv = loadMergedQaEnv(qaDir);
  const probeBaseUrl = options.baseUrl || mergedEnv.TEST_BASE_URL || runtimeConfig?.baseURL || null;
  let serverReachable = false;
  if (probeBaseUrl && isLoopbackHttpUrl(probeBaseUrl)) {
    const probeUrl = new URL(runtimeConfig?.healthPath || '/', probeBaseUrl).toString();
    if (new URL(probeUrl).origin === new URL(probeBaseUrl).origin) {
      const probe = await probeHttpEndpoint(probeUrl, 1500, options.signal);
      options.signal?.throwIfAborted();
      serverReachable = probe.reachable;
    }
  }

  const canAutoBootWebServer = Boolean(runtimeConfig?.webServer?.command);
  const needsDependency = !depsReady;
  const blocked = needsDependency && !options.skipInstall;

  return {
    ok: !blocked,
    exitCode: blocked ? 2 : 0,
    outcome: /** @type {'pass' | 'blocked'} */ (blocked ? 'blocked' : 'pass'),
    blockerKind: needsDependency ? 'playwright-missing' : null,
    recoverable: true,
    recoverySteps: needsDependency
      ? [`Run bootstrap without --skip-install or execute "npm --prefix ${path.basename(qaDir)} ci".`]
      : !serverReachable && !canAutoBootWebServer && !probeBaseUrl
        ? ['Pass --base-url http://127.0.0.1:<port> or configure webServer in qa/aitest.runtime.json.']
        : [],
    summary: `Bootstrapped ${qaDir} (deps=${depsReady ? 'ready' : 'missing'}, runtimeConfig=${runtimeConfig?.webServer ? 'webServer' : runtimeConfig?.baseURL ? 'baseURL' : 'none'}, serverReachable=${serverReachable})`,
    data: {
      target: repoDir,
      qaDir,
      runtimeConfigPath: existingRuntime.path,
      runtimeConfig,
      dependenciesReady: depsReady,
      agentsSynced: agents?.results || [],
      serverReachable,
      canAutoBootWebServer,
      baselineRef,
      loopbackCrudEnabled: Boolean(probeBaseUrl && isLoopbackHttpUrl(probeBaseUrl)),
    },
  };
}

/**
 * CLI handler for `bootstrap`.
 * @param {Record<string, any>} [options]
 */
export async function runBootstrapCommand(options = {}) {
  const res = await bootstrapWorkspaceCore(options);
  if (!options.json) {
    if (!res.ok) console.error(`[Bootstrap BLOCKED] ${res.summary}`);
    else console.log(`[Bootstrap OK] ${res.summary}`);
    for (const s of res.recoverySteps || []) {
      console.log(`  Recovery: ${s}`);
    }
  }
  return emitCommandResult(
    buildCommandResult({
      tool: 'bootstrap',
      outcome: res.outcome,
      ok: res.ok,
      exitCode: res.exitCode,
      summary: res.summary,
      recoverable: res.recoverable,
      blockerKind: res.blockerKind,
      recoverySteps: res.recoverySteps,
      data: res.data,
    }),
    { asJson: Boolean(options.json) }
  );
}
