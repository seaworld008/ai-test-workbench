import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function makeRunnerFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aitest-runner-regression-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ['scripts', 'src', 'test/integration', 'test/performance']) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  }
  for (const script of ['run-unit-tests.mjs', 'run-parity-performance.mjs']) {
    const source = path.join(ROOT, 'scripts', script);
    if (fs.existsSync(source)) fs.copyFileSync(source, path.join(root, 'scripts', script));
  }
  fs.writeFileSync(path.join(root, 'src/probe.mjs'), 'export const observed = 1;\n');
  const record = `
import fs from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
function record(event) {
  fs.appendFileSync(process.env.AITEST_RUNNER_FIXTURE_LOG, JSON.stringify({
    event, pid: process.pid, trial: process.env.AITEST_PARITY_PERF_TRIAL,
    execArgv: process.execArgv,
  }) + '\\n');
}
`;
  fs.writeFileSync(path.join(root, 'test/integration/functional.test.mjs'), `${record}
import { observed } from '../../src/probe.mjs';
test('fixture functional gate', async () => {
  record('functional-start');
  assert.equal(observed, 1);
  await new Promise(setImmediate);
  assert.notEqual(process.env.AITEST_RUNNER_FIXTURE_FAIL_FUNCTIONAL, '1');
  record('functional-end');
});
`);
  fs.writeFileSync(path.join(root, 'test/performance/parity-throughput.perf.mjs'), `${record}
test('fixture performance gate', (t) => {
  record('performance');
  assert.notEqual(process.env.AITEST_PARITY_PERF_TRIAL, process.env.AITEST_RUNNER_FIXTURE_FAIL_TRIAL);
  t.diagnostic('[Parity SLA PASS] samples=100 concurrency=8 budgetMs=1000');
});
`);
  const logPath = path.join(root, 'events.jsonl');
  return {
    root,
    run(args = [], overrides = {}, script = 'run-unit-tests.mjs') {
      const env = { ...process.env, AITEST_MIN_LINE_COVERAGE: '80', AITEST_RUNNER_FIXTURE_LOG: logPath, ...overrides };
      // These are fresh test fixtures, not children of the enclosing node:test run.
      // Do not feed temporary source files into that run's coverage directory.
      delete env.NODE_TEST_CONTEXT;
      delete env.NODE_V8_COVERAGE;
      return spawnSync(process.execPath, [path.join(root, 'scripts', script), ...args], {
        cwd: root, env, encoding: 'utf8', shell: false, windowsHide: true, timeout: 30_000,
      });
    },
    events() {
      return fs.existsSync(logPath)
        ? fs.readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
        : [];
    },
  };
}

function failureOutput(result) {
  return `status=${result.status}, signal=${result.signal}\n${result.stdout}\n${result.stderr}`;
}

test('npm test runner finishes the functional phase before five fresh performance processes, even without coverage', (t) => {
  const fixture = makeRunnerFixture(t);
  const result = fixture.run(['--no-coverage']);
  assert.equal(result.status, 0, failureOutput(result));
  const events = fixture.events();
  assert.deepEqual(events.map((entry) => entry.event), [
    'functional-start', 'functional-end', ...Array(5).fill('performance'),
  ]);
  const trials = events.filter((entry) => entry.event === 'performance');
  assert.deepEqual(trials.map((entry) => entry.trial), ['1', '2', '3', '4', '5']);
  assert.equal(new Set(trials.map((entry) => entry.pid)).size, 5, 'Every trial needs a fresh process');
});

test('npm test runner preserves coverage and still requires the isolated performance phase', (t) => {
  const fixture = makeRunnerFixture(t);
  const result = fixture.run();
  assert.equal(result.status, 0, failureOutput(result));
  assert.match(result.stdout, /coverage report/);
  assert.equal(fixture.events().filter((entry) => entry.event === 'performance').length, 5);
});

test('a functional failure prevents the performance phase and remains a nonzero exit', (t) => {
  const fixture = makeRunnerFixture(t);
  const result = fixture.run(['--no-coverage'], { AITEST_RUNNER_FIXTURE_FAIL_FUNCTIONAL: '1' });
  assert.notEqual(result.status, 0, failureOutput(result));
  assert.deepEqual(fixture.events().map((entry) => entry.event), ['functional-start']);
});

test('a coverage failure prevents the performance phase and preserves the 80 percent gate', (t) => {
  const fixture = makeRunnerFixture(t);
  fs.appendFileSync(path.join(fixture.root, 'src/probe.mjs'), `
export function uncalled() {
  let value = 0;
${Array(40).fill('  value += 1;').join('\n')}
  return value;
}
`);
  const result = fixture.run();
  assert.notEqual(result.status, 0, failureOutput(result));
  assert.match(`${result.stdout}\n${result.stderr}`, /coverage.*80|80.*coverage/i);
  assert.equal(fixture.events().filter((entry) => entry.event === 'performance').length, 0);
});

test('a failed performance trial makes the whole pipeline fail without retrying later trials', (t) => {
  const fixture = makeRunnerFixture(t);
  const result = fixture.run(['--no-coverage'], { AITEST_RUNNER_FIXTURE_FAIL_TRIAL: '2' });
  assert.notEqual(result.status, 0, failureOutput(result));
  assert.deepEqual(fixture.events().filter((entry) => entry.event === 'performance').map((entry) => entry.trial), ['1', '2']);
});

test('a missing performance entry cannot turn npm test green', (t) => {
  const fixture = makeRunnerFixture(t);
  fs.rmSync(path.join(fixture.root, 'test/performance/parity-throughput.perf.mjs'));
  const result = fixture.run(['--no-coverage']);
  assert.notEqual(result.status, 0, failureOutput(result));
  assert.match(`${result.stdout}\n${result.stderr}`, /parity-throughput\.perf\.mjs/);
});

test('an empty performance file cannot pass through Node file-level success', (t) => {
  const fixture = makeRunnerFixture(t);
  fs.writeFileSync(path.join(fixture.root, 'test/performance/parity-throughput.perf.mjs'), '');
  const result = fixture.run(['--no-coverage']);
  assert.notEqual(result.status, 0, failureOutput(result));
  assert.doesNotMatch(result.stdout, /Cold trial 2\/5/);
});

test('skipped and todo performance tests fail even if an early completion marker is printed', (t) => {
  for (const option of ['skip', 'todo']) {
    const fixture = makeRunnerFixture(t);
    fs.writeFileSync(path.join(fixture.root, 'test/performance/parity-throughput.perf.mjs'), `
import test from 'node:test';
console.log('[Parity SLA PASS] samples=100 concurrency=8 budgetMs=1000');
test('nonexecuted performance gate', { ${option}: true }, () => {});
`);
    const result = fixture.run([], {}, 'run-parity-performance.mjs');
    assert.notEqual(result.status, 0, `${option}\n${failureOutput(result)}`);
    assert.doesNotMatch(result.stdout, /Cold trial 2\/5/);
  }
});

test('an inherited test-name filter cannot silently exclude the performance gate', (t) => {
  const fixture = makeRunnerFixture(t);
  const result = fixture.run([], {
    NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --test-name-pattern=unmatched-parity-test`,
  }, 'run-parity-performance.mjs');
  assert.notEqual(result.status, 0, failureOutput(result));
  assert.deepEqual(fixture.events(), []);
  assert.doesNotMatch(result.stdout, /Cold trial 2\/5/);
});

test('the standalone performance entry runs the same five required trials', (t) => {
  const fixture = makeRunnerFixture(t);
  const result = fixture.run([], {}, 'run-parity-performance.mjs');
  assert.equal(result.status, 0, failureOutput(result));
  assert.deepEqual(fixture.events().map((entry) => entry.trial), ['1', '2', '3', '4', '5']);
});

test('both supported file-concurrency forms reach the functional Node test process', (t) => {
  for (const args of [['--test-concurrency=4'], ['--test-concurrency', '4']]) {
    const fixture = makeRunnerFixture(t);
    const result = fixture.run(['--no-coverage', ...args]);
    assert.equal(result.status, 0, failureOutput(result));
    const functional = fixture.events().find((entry) => entry.event === 'functional-start');
    assert.ok(functional?.execArgv.includes('--test-concurrency=4'), 'Requested concurrency must not be silently ignored');
    assert.equal(fixture.events().filter((entry) => entry.event === 'performance').length, 5);
  }
});

test('invalid or unknown test-runner arguments fail before starting any test', (t) => {
  for (const args of [
    ['--test-concurrency=0'], ['--test-concurrency=-1'], ['--test-concurrency=1.5'],
    ['--test-concurrency=Infinity'], ['--test-concurrency'], ['--test-concurrency='],
    ['--test-concurency=4'], ['--test-name-pattern=does-not-exist'],
  ]) {
    const fixture = makeRunnerFixture(t);
    const result = fixture.run(['--no-coverage', ...args]);
    assert.notEqual(result.status, 0, `${args.join(' ')}\n${failureOutput(result)}`);
    assert.deepEqual(fixture.events(), [], `${args.join(' ')} must fail before tests start`);
  }
});
