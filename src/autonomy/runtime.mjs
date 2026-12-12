// @ts-check
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { runProcess, killProcessTree, resolveNpmCliPath } from '../core/proc.mjs';
import { isLoopbackHttpUrl, validateWebServerEnv } from '../core/runtime-config.mjs';
import { REPO_ROOT } from '../core/version.mjs';
import { buildPlaywrightChildEnv } from '../runner/env-and-failures.mjs';
import { buildSafeChildEnv } from '../jobs/workspace-lock.mjs';
import { evaluateTargetSafety } from '../origin-guard.mjs';
import { readRecord, replaceFile } from '../codemap/checkpoint.mjs';
import { fingerprint } from './planner.mjs';

/** @param {string} url @param {AbortSignal} signal */
async function healthy(url, signal) {
  try {
    const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.any([signal, AbortSignal.timeout(2000)]) });
    await r.body?.cancel();
    return r.status >= 200 && r.status < 400;
  } catch {
    return false;
  }
}

/** Split literal arguments, retaining quoted paths and empty arguments without invoking a shell.
 * @param {string} text */
export function startupArgv(text) {
  const args = [];
  let token = '',
    quote = '',
    started = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (!quote && /\s/.test(ch)) {
      if (started) args.push(token);
      token = '';
      started = false;
      continue;
    }
    started = true;
    if (ch === quote) quote = '';
    else if (!quote && (ch === "'" || ch === '"')) quote = ch;
    else if (ch === '\\' && quote !== "'" && (text[i + 1] === '"' || (!quote && /\s/.test(text[i + 1] || '')))) token += text[++i];
    else token += ch;
  }
  if (quote || (!started && !args.length)) throw Error('Invalid server command quoting');
  if (started) args.push(token);
  return args;
}

/** Run only validated loopback startup commands, with no model-supplied command strings.
 * @param {string} target @param {string} url @param {any} runtime @param {AbortSignal} signal */
export async function ensureServer(target, url, runtime, signal) {
  const ws = runtime?.webServer;
  const health = new URL(runtime?.healthPath || '/', url);
  if (health.origin !== new URL(url).origin) throw Error('Invalid health origin');
  if (await healthy(health.href, signal)) return () => {};
  signal.throwIfAborted();
  if (!ws || !isLoopbackHttpUrl(url) || new URL(ws.url).origin !== health.origin) throw Error('Server unreachable');
  const [cmd, ...args] = startupArgv(String(ws.command));
  if (!['npm', 'yarn', 'pnpm', 'node', 'bun', 'python', 'python3', 'go'].includes(cmd)) throw Error('Unsupported startup command');
  const configured = validateWebServerEnv(ws.env);
  if (!configured.ok) throw Error(configured.errors.join(' '));
  const inherited = buildPlaywrightChildEnv(process.env);
  const npmCli = cmd === 'npm' ? resolveNpmCliPath() : null;
  const child = spawn(npmCli ? process.execPath : cmd, npmCli ? [npmCli, ...args] : args, {
    cwd: path.resolve(target, ws.cwd || '.'),
    // Apply the application schema to explicit settings and the credential filter only to inheritance.
    env: { ...inherited, ...configured.env },
    shell: false,
    windowsHide: true,
    detached: process.platform !== 'win32',
    stdio: 'ignore',
  });
  let failed = false;
  child.once('error', () => {
    failed = true;
  });
  const close = () => {
    if (child.pid && child.exitCode === null) killProcessTree(child.pid);
  };
  try {
    const deadline = Date.now() + ws.timeoutMs;
    while (!failed && child.exitCode === null && Date.now() < deadline) {
      signal.throwIfAborted();
      if (await healthy(health.href, signal)) return close;
      await delay(500, undefined, { signal });
    }
    throw Error('Server startup failed');
  } catch (e) {
    close();
    throw e;
  }
}

/** A trusted test-environment manager creates a disposable app origin for this cycle.
 * The recovery journal is written BEFORE allocation. Never follow a URL from the journal.
 * @param {string} directory @param {string} id @param {NodeJS.ProcessEnv} env */
export function sandboxLease(directory, id, env) {
  const journal = path.join(directory, 'cleanup.json');
  const manager = process.env.AITEST_SANDBOX_URL;
  const policy = evaluateTargetSafety(env);
  const permitted =
    manager &&
    policy.ok &&
    policy.allowMutation &&
    env.TEST_ALLOW_MUTATION === '1' &&
    (isLoopbackHttpUrl(manager) || manager.startsWith('https://')) &&
    !new URL(manager).username &&
    !new URL(manager).password;
  /** @param {string} method @param {string} key @param {AbortSignal} [signal] */
  const send = (method, key, signal = undefined) => {
    if (!manager || !/^[a-f0-9-]{36}$/.test(key)) throw Error('Invalid sandbox lease');
    return fetch(new URL('./leases/' + key, manager.replace(/\/?$/, '/')), {
      method,
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000),
      headers: process.env.AITEST_SANDBOX_TOKEN ? { authorization: 'Bearer ' + process.env.AITEST_SANDBOX_TOKEN } : {},
    });
  };
  const cleanup = async () => {
    if (!fs.existsSync(journal)) return;
    const pending = readRecord(journal);
    if (!manager || !pending || pending.manager !== fingerprint(manager)) throw Error('Pending sandbox cleanup');
    const response = await send('DELETE', pending.id);
    if ((!response.ok && response.status !== 404) || (await send('GET', pending.id)).status !== 404)
      throw Error('Cleanup unconfirmed');
    fs.unlinkSync(journal);
  };
  return {
    cleanup,
    /** @param {AbortSignal} [signal] */
    async allocate(signal) {
      if (!permitted || !manager) return null;
      replaceFile(journal, JSON.stringify({ manager: fingerprint(manager), id }));
      const allocation = await send('PUT', id, signal);
      if (!allocation.ok) throw Error('Cannot allocate sandbox');
      const lease = await allocation.json();
      const url = new URL(lease.baseURL);
      if (
        lease.id !== id ||
        lease.isolated !== true ||
        lease.cleanup !== true ||
        lease.externalEffects !== false ||
        lease.production !== false ||
        url.href !== url.origin + '/' ||
        (env.TEST_BASE_URL && new URL(env.TEST_BASE_URL).origin === url.origin) ||
        !evaluateTargetSafety({ ...env, TEST_BASE_URL: url.origin }).ok
      )
        throw Error('Isolation not confirmed');
      return url.origin;
    },
  };
}

/** @param {string} qa @param {string} url @param {number} pages @param {AbortSignal} signal */
export async function exploreLive(qa, url, pages, signal) {
  const old = readRecord(path.join(qa, 'reports/system-topology.json'));
  const env = buildSafeChildEnv(process.env);
  if (process.env.AITEST_INTERNAL_ATLAS_ROOTS) env.AITEST_INTERNAL_ATLAS_ROOTS = process.env.AITEST_INTERNAL_ATLAS_ROOTS;
  delete env.AITEST_RESULT_FILE;
  const res = await runProcess(
    process.execPath,
    [
      path.join(REPO_ROOT, 'tools/aitest.mjs'),
      'explore',
      '--target',
      qa,
      '--base-url',
      url,
      '--max-pages',
      String(pages),
      '--check-properties',
      '--probe-scroll',
      '--json',
    ],
    { env, timeoutMs: 180000, signal }
  );
  signal.throwIfAborted();
  const topology = readRecord(path.join(qa, 'reports/system-topology.json'));
  if (!topology?.snapshotId || old?.snapshotId === topology.snapshotId || topology.browserProperties?.source !== 'live')
    throw Error('No new live observation');
  return { topology, exitCode: res.code };
}
