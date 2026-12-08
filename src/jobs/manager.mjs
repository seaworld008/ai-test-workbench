// @ts-check
import crypto from 'node:crypto';
import { killProcessTree, killProcessTreeAsync } from '../core/proc.mjs';
import { runJobChild } from './child-process.mjs';
import {
  DEFAULT_MAX_CONCURRENT_JOBS,
  DEFAULT_SYNC_BUDGET_MS,
  MAX_JOB_OUTPUT_BYTES,
  appendBoundedBuffer,
  buildJobFailureEnvelope,
  buildSafeChildEnv,
  createBoundedBuffer,
  formatJobWaitResult,
  withWorkspaceWriteLock,
} from './workspace-lock.mjs';

export {
  DEFAULT_MAX_CONCURRENT_JOBS,
  DEFAULT_SYNC_BUDGET_MS,
  MAX_JOB_OUTPUT_BYTES,
  appendBoundedBuffer,
  buildSafeChildEnv,
  createBoundedBuffer,
  withWorkspaceWriteLock,
};

export const DEFAULT_MAX_QUEUED_JOBS = 32;

/**
 * Hardened child-process MCP Job Manager (`M-01`, `M-05`, `M-07`, `M-09`, `M-12`, `M-13`, `WU-02`).
 */
export class McpJobManager {
  /**
   * @param {{ maxConcurrentJobs?: number, maxQueuedJobs?: number, maxOutputBytes?: number, lockTimeoutMs?: number }} [options]
   */
  constructor(options = {}) {
    /** @type {Map<string, any>} */
    this.jobs = new Map();
    /** @type {Map<string, string>} */
    this.requestToJob = new Map();
    this.maxConcurrentJobs = options.maxConcurrentJobs ?? DEFAULT_MAX_CONCURRENT_JOBS;
    this.maxQueuedJobs = options.maxQueuedJobs ?? DEFAULT_MAX_QUEUED_JOBS;
    this.maxOutputBytes = options.maxOutputBytes ?? MAX_JOB_OUTPUT_BYTES;
    this.lockTimeoutMs = options.lockTimeoutMs ?? 15_000;
    this.activeChildren = 0;
    this.admittedJobs = 0;
    /** @type {Array<() => void>} */
    this.waitQueue = [];
  }

  /** @param {string | number} requestId @param {string | null} [sessionId] */
  _makeRequestKey(requestId, sessionId = 'default') {
    return `${sessionId || 'default'}:${String(requestId)}`;
  }

  /** @param {AbortSignal} signal */
  async _acquireSlot(signal) {
    signal.throwIfAborted();
    if (this.activeChildren < this.maxConcurrentJobs) {
      this.activeChildren += 1;
      return;
    }
    await new Promise((resolve, reject) => {
      const grant = () => {
        signal.removeEventListener('abort', abort);
        resolve(null);
      };
      const abort = () => {
        const index = this.waitQueue.indexOf(grant);
        if (index !== -1) this.waitQueue.splice(index, 1);
        reject(signal.reason);
      };
      this.waitQueue.push(grant);
      signal.addEventListener('abort', abort, { once: true });
    });
  }

  _releaseSlot() {
    const next = this.waitQueue.shift();
    if (next) next();
    else this.activeChildren -= 1;
  }

  pruneOldJobs(maxJobs = 64) {
    if (this.jobs.size <= maxJobs) return;
    for (const [id, j] of this.jobs.entries()) {
      if (j.status !== 'running') {
        this.jobs.delete(id);
        if (this.jobs.size <= maxJobs) break;
      }
    }
  }

  /**
   * Terminates all currently running child process trees (used on MCP server shutdown, `M-07`).
   */
  killAll() {
    let killed = 0;
    for (const j of this.jobs.values()) {
      if (j.status === 'running') {
        if (this.cancelByJobId(j.jobId).killedPid) killed += 1;
      }
    }
    return killed;
  }

  /**
   * Spawns `node tools/aitest.mjs ...cliArgs` in an isolated child process with framed IPC.
   * @param {{
   *   toolName: string,
   *   cliArgs: string[],
   *   atlasRoots?: string[],
   *   workspaceLockKey?: string | null,
   *   requestId?: string | number | null,
   *   sessionId?: string | null,
   *   syncBudgetMs?: number,
   *   forceAsync?: boolean,
   *   timeoutMs?: number,
   *   onProgress?: ((info: { progress: number, message: string }) => void) | null,
   *   customCommand?: { command: string, args: string[] } | null
   * }} spec
   */
  async executeOrBackground(spec) {
    this.pruneOldJobs();
    const jobId = `job_${crypto.randomBytes(8).toString('hex')}`;
    const ownerSessionId = spec.sessionId || 'default';
    const startedAt = new Date().toISOString();
    const syncBudgetMs =
      spec.syncBudgetMs !== undefined
        ? Number(spec.syncBudgetMs)
        : Number(process.env.AITEST_MCP_SYNC_BUDGET_MS || DEFAULT_SYNC_BUDGET_MS);
    const timeoutMs = spec.timeoutMs ?? 45 * 60_000;
    const abortController = new AbortController();
    const { signal } = abortController;

    /** @type {any} */
    const jobRecord = {
      jobId,
      ownerSessionId,
      tool: spec.toolName,
      status: 'running',
      startedAt,
      finishedAt: null,
      pid: null,
      exitCode: null,
      progressLines: 0,
      progressActive: true,
      progressListeners: /** @type {Set<(info: { progress: number, message: string }) => void>} */ (new Set()),
      lastMessage: `Starting ${spec.toolName}`,
      rawStdout: '',
      stdout: '',
      stderr: '',
      parsedData: null,
      cancelling: false,
      abortController,
      cancelled: false,
      timedOut: false,
      completionPromise: null,
    };

    this.jobs.set(jobId, jobRecord);
    const reqKey =
      spec.requestId !== undefined && spec.requestId !== null
        ? this._makeRequestKey(spec.requestId, ownerSessionId)
        : null;
    if (reqKey) {
      this.requestToJob.set(reqKey, jobId);
    }

    // Overall timeout starts at enqueue (covering queue + lock wait), not at spawn.
    let overallTimer = timeoutMs > 0
      ? setTimeout(() => {
          if (jobRecord.status !== 'running' || jobRecord.cancelling) return;
          jobRecord.timedOut = true;
          jobRecord.cancelling = true;
          jobRecord.progressActive = false;
          abortController.abort();
          if (jobRecord.pid) killProcessTree(jobRecord.pid);
        }, timeoutMs)
      : null;
    if (overallTimer && typeof overallTimer.unref === 'function') overallTimer.unref();
    const clearOverallTimer = () => {
      if (overallTimer) {
        clearTimeout(overallTimer);
        overallTimer = null;
      }
    };

    const runPromise = (async () => {
      if (this.admittedJobs >= this.maxConcurrentJobs + this.maxQueuedJobs) {
        throw Object.assign(new Error(`[Job Queue Full] Too many outstanding MCP jobs. Retry after running jobs finish.`), {
          code: 'JOB_QUEUE_FULL',
        });
      }
      this.admittedJobs += 1;
      try {
        // Lock waiters must not consume child slots needed by other workspaces.
        return await withWorkspaceWriteLock(
          spec.workspaceLockKey || null,
          async () => {
            await this._acquireSlot(signal);
            try {
              return await runJobChild(spec, jobRecord, this.maxOutputBytes, signal);
            } finally {
              this._releaseSlot();
            }
          },
          this.lockTimeoutMs,
          { toolName: spec.toolName, jobId },
          signal
        );
      } finally {
        this.admittedJobs -= 1;
      }
    })().catch((err) => {
      if (jobRecord.cancelling) {
        jobRecord.cancelled = !jobRecord.timedOut;
        jobRecord.finishedAt = new Date().toISOString();
        jobRecord.exitCode = jobRecord.timedOut ? 124 : 130;
        jobRecord.status = jobRecord.timedOut ? 'timed_out' : 'cancelled';
        return jobRecord;
      }
      const built = buildJobFailureEnvelope(spec.toolName, err);
      jobRecord.finishedAt = new Date().toISOString();
      jobRecord.exitCode = built.exitCode;
      jobRecord.status = 'failed';
      jobRecord.lastMessage = built.lastMessage;
      jobRecord.parsedData = built.parsedData;
      return jobRecord;
    }).finally(() => {
      if (reqKey && this.requestToJob.get(reqKey) === jobId) this.requestToJob.delete(reqKey);
    });

    runPromise.then(clearOverallTimer, clearOverallTimer);
    jobRecord.completionPromise = runPromise;

    if (spec.forceAsync) {
      await Promise.resolve();
      if (jobRecord.status !== 'running') return { backgrounded: false, job: jobRecord };
      jobRecord.progressActive = false;
      return { backgrounded: true, job: this.getPublicStatus(jobId, ownerSessionId) };
    }

    let budgetTimer = null;
    const raceWinner = await Promise.race([
      jobRecord.completionPromise.then(() => 'completed'),
      new Promise((resolve) => {
        budgetTimer = setTimeout(() => resolve('backgrounded'), Math.max(25, syncBudgetMs));
      }),
    ]);
    if (budgetTimer) clearTimeout(budgetTimer);

    if (raceWinner === 'backgrounded' && jobRecord.status === 'running') {
      jobRecord.progressActive = false;
      return { backgrounded: true, job: this.getPublicStatus(jobId, ownerSessionId) };
    }

    return { backgrounded: false, job: jobRecord };
  }

  /** @param {string} jobId @param {string | null} [callerSessionId] */
  _getOwnedJob(jobId, callerSessionId = null) {
    const j = this.jobs.get(jobId);
    if (!j) return null;
    if (callerSessionId && j.ownerSessionId && j.ownerSessionId !== callerSessionId) {
      return null;
    }
    return j;
  }

  /** @param {string} jobId @param {string | null} [callerSessionId] */
  getPublicStatus(jobId, callerSessionId = null) {
    const j = this._getOwnedJob(jobId, callerSessionId);
    if (!j) return null;
    return {
      jobId: j.jobId,
      tool: j.tool,
      status: j.status,
      pid: j.pid,
      startedAt: j.startedAt,
      finishedAt: j.finishedAt,
      exitCode: j.exitCode,
      progressLines: j.progressLines,
      lastMessage: j.lastMessage,
    };
  }

  /**
   * @param {string} jobId
   * @param {number} [waitMs]
   * @param {string | null} [callerSessionId]
   * @param {{ onProgress?: ((info: { progress: number, message: string }) => void) | null }} [options]
   */
  async waitForResult(jobId, waitMs = 0, callerSessionId = null, options = {}) {
    const j = this._getOwnedJob(jobId, callerSessionId);
    if (!j) return null;
    if (j.status === 'running' && waitMs > 0 && j.completionPromise) {
      const listener = typeof options?.onProgress === 'function' ? options.onProgress : null;
      if (listener) {
        j.progressListeners.add(listener);
        try {
          listener({ progress: j.progressLines, message: j.lastMessage });
        } catch {
          // ignore initial progress delivery error
        }
      }
      let timer = null;
      try {
        await Promise.race([
          j.completionPromise,
          new Promise((resolve) => {
            timer = setTimeout(resolve, Math.min(60_000, waitMs));
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
        if (listener) j.progressListeners.delete(listener);
      }
    }
    return formatJobWaitResult(j, this.getPublicStatus(jobId, callerSessionId));
  }

  /** @param {string} jobId @param {string | null} [callerSessionId] */
  cancelByJobId(jobId, callerSessionId = null) {
    const j = this._getOwnedJob(jobId, callerSessionId);
    if (!j) return { found: false, cancelled: false };
    if (j.status !== 'running' || j.cancelling) {
      return { found: true, cancelled: false, status: j.status };
    }
    j.cancelling = true;
    j.progressActive = false;
    j.abortController.abort();
    if (j.pid) {
      killProcessTree(j.pid, { graceMs: 5000 });
    }
    return { found: true, cancelled: true, jobId, status: j.status, killedPid: j.pid };
  }

  /** @param {string} jobId @param {string | null} [callerSessionId] */
  async cancelByJobIdAndWait(jobId, callerSessionId = null) {
    const res = this.cancelByJobId(jobId, callerSessionId);
    if (!res.found || !res.cancelled) return res;
    const j = this._getOwnedJob(jobId, callerSessionId);
    if (!j) return res;
    if (j.pid) {
      await killProcessTreeAsync(j.pid, { graceMs: 5000 });
    }
    if (j.completionPromise) {
      await Promise.race([
        j.completionPromise,
        new Promise((resolve) => setTimeout(resolve, 1500)),
      ]);
    }
    return { found: true, cancelled: true, jobId, status: j.status, killedPid: j.pid };
  }

  /**
   * Cancels every running job owned by a session (used when an HTTP/SSE session ends or expires).
   * @param {string | null} sessionId
   * @returns {{ found: number, cancelled: number }}
   */
  cancelBySession(sessionId) {
    const sid = sessionId || 'default';
    let found = 0;
    let cancelled = 0;
    for (const j of this.jobs.values()) {
      if (j.ownerSessionId !== sid || j.status !== 'running') continue;
      found += 1;
      if (this.cancelByJobId(j.jobId, sid).cancelled) cancelled += 1;
    }
    return { found, cancelled };
  }

  /** @param {string | number} requestId @param {string | null} [callerSessionId] */
  cancelByRequestId(requestId, callerSessionId = 'default') {
    const scopedKey = this._makeRequestKey(requestId, callerSessionId);
    const jobId = this.requestToJob.get(scopedKey);
    if (!jobId) return { found: false, cancelled: false };
    return this.cancelByJobId(jobId, callerSessionId);
  }
}

export const defaultJobManager = new McpJobManager();
