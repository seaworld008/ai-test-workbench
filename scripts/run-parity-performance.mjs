import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const entry = path.join(rootDir, 'test', 'performance', 'parity-throughput.perf.mjs');
const trials = 5;
const passMarker = '# [Parity SLA PASS] samples=100 concurrency=8 budgetMs=1000';

function completedPerformanceGate(tap) {
  const lines = tap.split(/\r?\n/);
  if (lines.filter((line) => line === passMarker).length !== 1) return false;
  const expected = { tests: 1, suites: 0, pass: 1, fail: 0, cancelled: 0, skipped: 0, todo: 0 };
  return Object.entries(expected).every(([field, count]) => {
    const matches = lines.filter((line) => line.startsWith(`# ${field} `));
    return matches.length === 1 && matches[0] === `# ${field} ${count}`;
  });
}

if (process.argv.length > 2) {
  console.error('[Parity performance] This gate accepts no overrides: all five cold trials are required.');
  process.exit(2);
}
if (!fs.existsSync(entry)) {
  console.error(`[Parity performance] Required performance entry is missing: ${entry}`);
  process.exit(1);
}

// Each trial starts a new process: no warmup, shared connection pool, retry,
// median-only acceptance, or best-of-five result can conceal a slow trial.
for (let trial = 1; trial <= trials; trial += 1) {
  console.log(`[Parity performance] Cold trial ${trial}/${trials}: 100 samples, request concurrency 8, elapsed < 1000ms.`);
  const result = spawnSync(process.execPath, ['--test', '--test-concurrency=1', '--test-reporter=tap', entry], {
    cwd: rootDir,
    stdio: ['inherit', 'pipe', 'inherit'],
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
    env: { ...process.env, AITEST_PARITY_PERF_TRIAL: String(trial) },
  });
  // Preserve the complete original TAP, including the failed trial's diagnostics.
  if (result.stdout) fs.writeSync(process.stdout.fd, result.stdout);
  if (result.error) console.error(`[Parity performance] Trial ${trial} could not complete: ${result.error.message}`);
  if (result.status !== 0) {
    console.error(`[Parity performance] Trial ${trial} failed; the performance gate failed without retrying.`);
    process.exit(typeof result.status === 'number' ? result.status : 1);
  }
  // Node can exit zero for an empty file, skipped tests, or filtered-out tests.
  // Require both a single successful test and the marker emitted after every SLA assertion.
  if (!completedPerformanceGate(result.stdout || '')) {
    console.error(`[Parity performance] Trial ${trial} did not complete exactly one unskipped SLA test; failing without retrying.`);
    process.exit(1);
  }
}

console.log('[Parity performance] All five cold trials passed.');
