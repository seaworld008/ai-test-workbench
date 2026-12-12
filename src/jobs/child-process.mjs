// @ts-check
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { redactSecrets, redactStructuredValue } from '../core/redact.mjs';
import { BARE_JSON_LINE_RE, buildSafeChildEnv, createBoundedBuffer, emitJobProgressNotification, readFramedSubprocessResult } from './workspace-lock.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AITEST_BIN = path.resolve(__dirname, '..', '..', 'tools', 'aitest.mjs');

/**
 * @param {{ toolName: string; cliArgs: string[]; atlasRoots?: string[]; onProgress?: ((info: { progress: number, message: string }) => void) | null; customCommand?: { command: string; args: string[] } | null }} spec
 * @param {Record<string, any>} jobRecord
 * @param {number} maxOutputBytes
 * @param {AbortSignal} signal
 */
export function runJobChild(spec, jobRecord, maxOutputBytes, signal) {
  const { jobId } = jobRecord;
  // The IPC temp dir is created lazily only after a global slot + workspace lock are
  // held, so queued jobs do not accumulate temp dirs while waiting.
  /** @type {string | null} */
  let ipcDir = null;
  const cleanupIpc = () => {
    if (!ipcDir) return;
    try {
      fs.rmSync(ipcDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failure
    }
    ipcDir = null;
  };
  return new Promise((resolve) => {
    signal.throwIfAborted();

    ipcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aitest-ipc-'));
    const resultFilePath = path.join(ipcDir, `${jobId}.result.json`);
    const stdoutBuf = createBoundedBuffer(maxOutputBytes);
    const stderrBuf = createBoundedBuffer(maxOutputBytes);

    const cmd = spec.customCommand ? spec.customCommand.command : process.execPath;
    const cmdArgs = spec.customCommand ? spec.customCommand.args : [AITEST_BIN, ...spec.cliArgs];

    const env = buildSafeChildEnv(process.env, spec.customCommand ? undefined : resultFilePath);
    // These are controller-only inputs. Target and Playwright subprocesses use separate allowlists.
    if (!spec.customCommand && spec.cliArgs?.[0]==='auto') {
      for (const key of ['AITEST_AI_BASE_URL','AITEST_AI_MODEL','AITEST_AI_FORMAT','AITEST_AI_API_KEY','AITEST_PG_SERVICE','PGSERVICEFILE',
        'AITEST_MYSQL_LOGIN_PATH','AITEST_MYSQL_DATABASE','AITEST_SANDBOX_URL','AITEST_SANDBOX_TOKEN']) {
        if (process.env[key]) env[key]=process.env[key];
      }
    }
    delete env.AITEST_INTERNAL_ATLAS_ROOTS;
    if (!spec.customCommand && spec.atlasRoots) env.AITEST_INTERNAL_ATLAS_ROOTS = JSON.stringify(spec.atlasRoots);
    const child = spawn(cmd, cmdArgs, {
      cwd: process.cwd(),
      env,
      shell: false,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    jobRecord.pid = child.pid || null;
    emitJobProgressNotification(jobRecord, spec.onProgress, { progress: 0, message: jobRecord.lastMessage });

    child.stdout?.setEncoding('utf8').on('data', (/** @type {string} */ text) => {
      stdoutBuf.append(text);
      const lines = text
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && !BARE_JSON_LINE_RE.test(s));
      if (lines.length > 0) {
        jobRecord.progressLines += lines.length;
        jobRecord.lastMessage = redactSecrets(lines[lines.length - 1]).slice(0, 180);
        emitJobProgressNotification(jobRecord, spec.onProgress, {
          progress: jobRecord.progressLines,
          message: jobRecord.lastMessage,
        });
      }
    });

    child.stderr?.setEncoding('utf8').on('data', (/** @type {string} */ text) => {
      stderrBuf.append(text);
    });

    child.on('error', (err) => {
      stderrBuf.append(`\n${err.message}`);
      jobRecord.stderr = redactSecrets(stderrBuf.toString());
      jobRecord.exitCode = 1;
      jobRecord.status = 'failed';
      jobRecord.finishedAt = new Date().toISOString();
      resolve(jobRecord);
    });

    child.on('close', (code) => {
      if (jobRecord.status !== 'running') return;
      jobRecord.finishedAt = new Date().toISOString();
      if (jobRecord.cancelling && !jobRecord.timedOut) jobRecord.cancelled = true;
      jobRecord.exitCode = jobRecord.timedOut ? 124 : jobRecord.cancelled ? 130 : typeof code === 'number' ? code : 1;

      const rawStdout = stdoutBuf.toString();
      const rawParsed = readFramedSubprocessResult(spec.customCommand ? null : resultFilePath, rawStdout);
      jobRecord.parsedData = rawParsed !== null ? redactStructuredValue(rawParsed) : null;
      jobRecord.stdout = redactSecrets(rawStdout);
      jobRecord.rawStdout = '';
      jobRecord.stderr = redactSecrets(stderrBuf.toString());

      jobRecord.status = jobRecord.cancelled
        ? 'cancelled'
        : jobRecord.timedOut
          ? 'timed_out'
          : jobRecord.exitCode === 0
            ? 'succeeded'
            : 'failed';

      if (!jobRecord.cancelled) {
        emitJobProgressNotification(jobRecord, spec.onProgress, {
          progress: jobRecord.progressLines + 1,
          message: `${spec.toolName} ${jobRecord.status} (exitCode=${jobRecord.exitCode})`,
        });
      }
      resolve(jobRecord);
    });
  }).finally(cleanupIpc);
}
