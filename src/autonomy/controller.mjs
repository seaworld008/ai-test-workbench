// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { buildCommandResult, emitCommandResult } from '../core/outcome.mjs';
import { isPidAlive } from '../core/proc.mjs';
import { acquireDiskLock } from '../core/disk-lock.mjs';
import { redactSecrets, redactStructuredValue } from '../core/redact.mjs';
import { isPathWithinRoot } from '../mcp/security.mjs';
import { withWorkspaceWriteLock } from '../jobs/workspace-lock.mjs';
import { mapReadiness, readRecord, replaceFile } from '../codemap/checkpoint.mjs';
import { resolveImpactRepos } from '../impact/java-support.mjs';
import { runCycle } from './cycle.mjs';

/** @param {Record<string,any>} options */
function workspace(options) {
  const target = fs.realpathSync(options.target);
  const qa = path.resolve(target, options.qaDir || 'qa');
  if (qa === target || !isPathWithinRoot(qa, target) || path.dirname(qa) !== target)
    throw Error('Expected an isolated project subdirectory');
  const dir = path.join(qa, '.aitest/jobs/autonomy');
  for (const sub of [
    qa,
    path.join(qa, '.aitest'),
    path.join(qa, '.aitest/jobs'),
    dir,
    path.join(qa, 'reports'),
    path.join(qa, 'knowledge'),
    path.join(qa, 'tests'),
  ]) {
    if (fs.lstatSync(sub, { throwIfNoEntry: false })?.isSymbolicLink() || !isPathWithinRoot(sub, target))
      throw Error('Unsafe project path');
  }
  return { target, qa, dir, owner: path.join(dir, 'worker.json'), stop: path.join(dir, 'stop.json') };
}

/** @param {Record<string,any>} options @param {boolean} [watch] */
export async function operate(options, watch = false) {
  const { target, qa, dir, owner, stop } = workspace(options);
  const status = readRecord(owner);
  const active = status && isPidAlive(status.pid);
  const action = options.action || 'run';
  if (options.jobId && options.jobId !== status?.jobId) throw Error('Unknown autonomous job');
  if (['status', 'stop'].includes(action)) {
    if (active && action === 'stop') replaceFile(stop, JSON.stringify({ jobId: status.jobId }));
    return {
      exitCode: 0,
      jobId: status?.jobId,
      status: active ? (action === 'stop' ? 'stopping' : 'running') : 'stopped',
      last: readRecord(path.join(dir, 'checkpoint.json')),
    };
  }
  if (!['start', 'resume', 'run'].includes(action)) return { exitCode: 64, message: 'Expected start, run, resume, status or stop' };
  if (active)
    return { exitCode: action === 'run' ? 2 : 0, jobId: status.jobId, status: 'running', message: 'Workspace already active' };
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (action === 'start' && !watch) {
    const jobId = 'auto_' + randomUUID();
    const child = spawn(process.execPath, [fileURLToPath(new URL('./worker.mjs', import.meta.url))], {
      env: {
        ...process.env,
        AITEST_RESULT_FILE: undefined,
        AITEST_WORKER_OPTIONS: JSON.stringify({ ...options, jobId: undefined, ownerId: jobId }),
      },
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      shell: false,
    });
    await new Promise((resolve, reject) => {
      child.once('spawn', () => resolve(true));
      child.once('error', reject);
    });
    child.unref();
    for (let i = 0; i < 100; i++) {
      const state = readRecord(owner);
      if (state?.jobId === jobId && state.pid === child.pid) return { exitCode: 0, jobId, status: 'running' };
      if (!child.pid || !isPidAlive(child.pid)) break;
      await delay(50);
    }
    throw Error('Could not start autonomous worker');
  }
  const lease = await acquireDiskLock(dir, 500);
  if (!lease.ok) throw Error('Another controller owns this project');
  const jobId = options.ownerId || 'auto_' + randomUUID();
  const abort = new AbortController();
  const cancel = () => abort.abort();
  process.once('SIGTERM', cancel);
  process.once('SIGINT', cancel);
  const timer = setInterval(() => {
    if (readRecord(stop)?.jobId === jobId) cancel();
  }, 500);
  let latest;
  try {
    replaceFile(owner, JSON.stringify({ jobId, pid: process.pid }));
    do {
      const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(Math.min(options.budgetMs || 900000, 2700000))]);
      const execute = () => runCycle({ ...options, target, qa, dir, signal, resume: watch || action === 'resume' });
      latest = await (process.env.AITEST_MCP_CHILD === '1' && !watch
        ? execute()
        : withWorkspaceWriteLock(qa, execute, 15000, { toolName: 'autonomy', jobId }, signal));
      if (!watch || abort.signal.aborted) break;
      const next = Date.now() + (latest.exitCode === 2 || latest.ai?.failure ? 60000 : 86400000);
      let dirty = 0;
      while (!abort.signal.aborted && Date.now() < next) {
        await delay(2500, undefined, { signal: abort.signal }).catch(() => {});
        if (abort.signal.aborted) break;
        const fresh = mapReadiness(qa, resolveImpactRepos(target, qa));
        dirty =
          fresh.status === 'stale' || fresh.reason === 'qa-inputs-changed' || fresh.reason === 'schema-or-rules-changed'
            ? dirty + 1
            : 0;
        if (dirty >= 2) break;
      }
      options.full = Date.now() >= next && latest.exitCode !== 2;
      delete options.hostPlan; // Host priority IDs belong only to the current set of candidates.
    } while (!abort.signal.aborted);
    return { ...latest, jobId };
  } finally {
    clearInterval(timer);
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
    replaceFile(owner, JSON.stringify({ jobId, pid: 0 }));
    lease.release();
  }
}

/** @param {Record<string,any>} options */
export async function runAutoCommand(options) {
  let data;
  try {
    if (options.plan) options.hostPlan = JSON.parse(options.plan);
    data = redactStructuredValue(/** @type {Record<string,any>} */ (await operate(options)));
  } catch (e) {
    data = { exitCode: 2, blockerKind: 'autonomy', message: redactSecrets(e instanceof Error ? e.message : 'Unknown error') };
  }
  const code = data.exitCode ?? 2;
  const summary =
    'Autonomy ' + (data.phase || data.status || 'blocked') + ' ' + (data.verdict || '') + ' ' + (data.message || data.jobId || '');
  if (!options.json) console.log(summary);
  return emitCommandResult(
    buildCommandResult({ tool: 'auto', ok: code === 0, exitCode: code, summary, blockerKind: data.blockerKind, data }),
    { asJson: !!options.json, compatSpreadData: false }
  );
}
