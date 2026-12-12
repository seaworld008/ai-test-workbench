import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const testDir = path.join(rootDir, 'test');

/**
 * Recursively discovers all `*.test.mjs` files under `test/` (unit/, integration/, adversarial/).
 * @param {string} dir
 * @param {string[]} [acc]
 * @returns {string[]}
 */
function collectTestFiles(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTestFiles(full, acc);
    } else if (entry.isFile() && entry.name.endsWith('.test.mjs')) {
      acc.push(full);
    }
  }
  return acc;
}

let skipCoverage = false;
let testConcurrency;
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === '--no-coverage') {
    skipCoverage = true;
  } else if (arg === '--test-concurrency' || arg.startsWith('--test-concurrency=')) {
    const value = arg === '--test-concurrency' ? args[++i] : arg.slice('--test-concurrency='.length);
    if (!value || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1 || testConcurrency !== undefined) {
      console.error('[Tests] --test-concurrency requires one positive integer and may only be specified once.');
      process.exit(2);
    }
    testConcurrency = Number(value);
  } else {
    console.error(`[Tests] Unknown argument: ${arg}. Supported: --no-coverage, --test-concurrency <positive integer>.`);
    process.exit(2);
  }
}

const testFiles = collectTestFiles(testDir).sort();
const minLines = Number(process.env.AITEST_MIN_LINE_COVERAGE || 80);

const nodeArgs = ['--test'];
if (testConcurrency !== undefined) nodeArgs.push(`--test-concurrency=${testConcurrency}`);
if (!skipCoverage) {
  nodeArgs.push(
    '--experimental-test-coverage',
    '--test-coverage-include=src/**/*.mjs',
    `--test-coverage-lines=${minLines}`
  );
}
nodeArgs.push(...testFiles);

const res = spawnSync(process.execPath, nodeArgs, {
  cwd: rootDir,
  stdio: 'inherit',
  shell: false,
  windowsHide: true,
});

if (res.error) console.error(`[Tests] Functional test process failed: ${res.error.message}`);
if (res.status !== 0) process.exit(typeof res.status === 'number' ? res.status : 1);

// The complete functional suite still owns the single aggregate coverage gate.
// Only after it exits can the wall-clock SLA run without competing test files.
console.log('[Tests] Functional phase passed; running the required isolated Parity performance gate.');
const perf = spawnSync(process.execPath, [path.join(__dirname, 'run-parity-performance.mjs')], {
  cwd: rootDir,
  stdio: 'inherit',
  shell: false,
  windowsHide: true,
});
if (perf.error) console.error(`[Tests] Parity performance process failed: ${perf.error.message}`);
process.exit(typeof perf.status === 'number' ? perf.status : 1);
