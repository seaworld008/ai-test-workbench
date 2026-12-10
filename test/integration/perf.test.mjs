import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { startDemoServer } from '../../examples/demo-webapp/server.mjs';
import { runCli } from '../../src/cli.mjs';
import { hasPlaywrightChromium } from '../fixtures/playwright-env.mjs';
import { computeLatencyPercentiles, evaluatePerfBudget, runPerfCommand } from '../../src/perf.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKBENCH_ROOT = path.resolve(__dirname, '..', '..');
const TEMPLATE_MODULES = path.join(WORKBENCH_ROOT, 'templates', 'playwright-qa', 'node_modules');

test('computeLatencyPercentiles computes accurate P50/P90/P95/P99/avg stats', () => {
  const stats = computeLatencyPercentiles([10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
  assert.equal(stats.count, 10);
  assert.equal(stats.minMs, 10);
  assert.equal(stats.p50Ms, 50);
  assert.equal(stats.p90Ms, 90);
  assert.equal(stats.p95Ms, 100);
  assert.equal(stats.maxMs, 100);
  assert.equal(stats.avgMs, 55);
});

test('evaluatePerfBudget flags TTFB, duplicate API waterfalls, and API P95 SLO violations', () => {
  const okEval = evaluatePerfBudget({
    browserMetrics: [{ route: '/', ttfbMs: 120, fcpMs: 300, cls: 0.01, domNodes: 400, duplicateApisCount: 0 }],
    apiBenchmark: { totalRequests: 10, p95Ms: 85, p99Ms: 95, errorRate: 0 },
  });
  assert.equal(okEval.ok, true);

  const badEval = evaluatePerfBudget(
    {
      browserMetrics: [{ route: '/slow', ttfbMs: 2200, duplicateApisCount: 3 }],
      apiBenchmark: { totalRequests: 10, p95Ms: 1800, p99Ms: 2100, errorRate: 0 },
    },
    { browser: { maxTtfbMs: 1500, maxDuplicateApisPerRoute: 1 }, api: { maxP95Ms: 1500 } }
  );
  assert.equal(badEval.ok, false);
  assert.equal(badEval.violations.length, 3);
});

test('runPerfCommand blocks production targets cleanly before launching load or browser', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aitest-perf-prod-'));
  try {
    await runCli(['init', '--name', 'perf-prod', '--target', tmpDir, '--skip-install', '--loop', 'none']);
    fs.writeFileSync(
      path.join(tmpDir, 'qa', '.env'),
      'TEST_ENV=production\nTEST_BASE_URL=https://prod.example.com\nTEST_ALLOWED_HOSTS=prod.example.com\n',
      'utf8'
    );
    const code = await runPerfCommand({ target: tmpDir, lang: 'en' });
    assert.equal(code, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CLI `perf --mode api` benchmarks local demo server and writes perf-report.json + perf-summary.md', async () => {
  const demo = await startDemoServer({ port: 0, host: '127.0.0.1' });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aitest-perf-api-'));
  try {
    await runCli(['init', '--name', 'perf-demo', '--target', tmpDir, '--skip-install', '--loop', 'none']);
    fs.writeFileSync(
      path.join(tmpDir, 'qa', '.env'),
      `TEST_ENV=local\nTEST_BASE_URL=${demo.baseURL}\nTEST_ALLOWED_HOSTS=127.0.0.1,localhost\nREQUIRE_TEST_TARGET=1\n`,
      'utf8'
    );

    const code = await runCli([
      'perf',
      '--target',
      tmpDir,
      '--base-url',
      demo.baseURL,
      '--mode',
      'api',
      '--endpoint',
      '/api/courses',
      '--concurrency',
      '2',
      '--iterations',
      '6',
      '--enforce-budget',
      '--lang',
      'en',
    ]);
    assert.equal(code, 0);

    const reportPath = path.join(tmpDir, 'qa', 'reports', 'perf-report.json');
    const summaryPath = path.join(tmpDir, 'qa', 'reports', 'perf-summary.md');
    assert.equal(fs.existsSync(reportPath), true);
    assert.equal(fs.existsSync(summaryPath), true);

    const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    assert.equal(report.apiBenchmark.totalRequests, 6);
    assert.equal(report.budgetPassed, true);
  } finally {
    await demo.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CLI `perf --mode browser` captures real non-null LCP via PerformanceObserver (P-01 regression lock)', async (t) => {
  if (!hasPlaywrightChromium(TEMPLATE_MODULES)) {
    t.skip('Playwright Chromium binary not installed in this environment');
    return;
  }

  const demo = await startDemoServer({ port: 0, host: '127.0.0.1' });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aitest-perf-lcp-'));
  try {
    await runCli(['init', '--name', 'perf-lcp', '--target', tmpDir, '--skip-install', '--loop', 'none']);
    fs.symlinkSync(TEMPLATE_MODULES, path.join(tmpDir, 'qa', 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    fs.writeFileSync(
      path.join(tmpDir, 'qa', '.env'),
      `TEST_ENV=local\nTEST_BASE_URL=${demo.baseURL}\nTEST_ALLOWED_HOSTS=127.0.0.1,localhost\nREQUIRE_TEST_TARGET=1\n`,
      'utf8'
    );

    const code = await runCli([
      'perf',
      '--target',
      tmpDir,
      '--base-url',
      demo.baseURL,
      '--mode',
      'browser',
      '--routes',
      '/',
      '--samples',
      '2',
      '--enforce-budget',
      '--lang',
      'en',
    ]);
    assert.equal(code, 0);

    const report = JSON.parse(fs.readFileSync(path.join(tmpDir, 'qa', 'reports', 'perf-report.json'), 'utf8'));
    assert.equal(report.browserMetrics.length, 1);
    const rootMetrics = report.browserMetrics[0];
    assert.equal(typeof rootMetrics.lcpMs, 'number', 'LCP must be a real number captured via PerformanceObserver, never null');
    assert.ok(rootMetrics.lcpMs >= 0);
    assert.equal(typeof rootMetrics.cls, 'number');
    assert.ok('inpMs' in rootMetrics, 'PerformanceObserver report must track INP field (inpMs)');
    assert.ok(rootMetrics.inpMs === null || (typeof rootMetrics.inpMs === 'number' && rootMetrics.inpMs >= 0));
    assert.ok(typeof rootMetrics.domNodes === 'number' && rootMetrics.domNodes > 0);
  } finally {
    await demo.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CLI `perf --mode browser` fails the budget when the target route is not reached (SPA /login redirect, HTTP 404)', async (t) => {
  if (!hasPlaywrightChromium(TEMPLATE_MODULES)) {
    t.skip('Playwright Chromium binary not installed in this environment');
    return;
  }
  const server = http.createServer((req, res) => {
    const route = new URL(req.url || '/', 'http://localhost').pathname;
    res.setHeader('Content-Type', 'text/html');
    if (route === '/missing') {
      res.statusCode = 404;
      res.end('<!doctype html><title>Not found</title><h1>Not found</h1>');
      return;
    }
    const redirect = route === '/orders' ? "<script>history.replaceState(null, '', '/login')</script>" : '';
    res.end(`<!doctype html><title>App</title>${redirect}<h1>${route === '/orders' ? 'Sign in' : 'Home'}</h1>`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const address = /** @type {import('node:net').AddressInfo} */ (server.address());
  const baseURL = `http://127.0.0.1:${address.port}`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aitest-perf-arrival-'));
  try {
    await runCli(['init', '--name', 'perf-arrival', '--target', tmpDir, '--skip-install', '--loop', 'none']);
    fs.symlinkSync(TEMPLATE_MODULES, path.join(tmpDir, 'qa', 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    fs.writeFileSync(
      path.join(tmpDir, 'qa', '.env'),
      `TEST_ENV=local\nTEST_BASE_URL=${baseURL}\nTEST_ALLOWED_HOSTS=127.0.0.1,localhost\nREQUIRE_TEST_TARGET=1\n`,
      'utf8'
    );
    const reportPath = path.join(tmpDir, 'qa', 'reports', 'perf-report.json');
    const perf = (/** @type {string} */ routes) =>
      runCli(['perf', '--target', tmpDir, '--base-url', baseURL, '--mode', 'browser', '--routes', routes, '--samples', '1', '--enforce-budget', '--lang', 'en']);

    assert.equal(await perf('/orders,/missing'), 1);
    const failed = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    assert.equal(failed.budgetPassed, false);
    const byRoute = Object.fromEntries(failed.browserMetrics.map((/** @type {any} */ m) => [m.route, m]));
    assert.equal(byRoute['/orders'].navigation.failedSamples, 1);
    assert.match(byRoute['/orders'].navigation.firstFailure, /\/login/);
    assert.equal(byRoute['/missing'].navigation.httpStatus, 404);
    assert.match(byRoute['/missing'].navigation.firstFailure, /HTTP 404/);
    assert.equal(failed.violations.filter((/** @type {string} */ v) => v.startsWith('[Measurement]')).length, 2);

    assert.equal(await perf('/'), 0);
    const passed = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    assert.equal(passed.budgetPassed, true);
    assert.equal(passed.browserMetrics[0].navigation.failedSamples, 0);
  } finally {
    await new Promise((resolve) => server.close(() => resolve(undefined)));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('perf keeps its verdict and reports when the Living Code Map sync fails afterwards', async () => {
  const demo = await startDemoServer({ port: 0, host: '127.0.0.1' });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aitest-perf-codemap-'));
  try {
    await runCli(['init', '--name', 'perf-codemap', '--target', tmpDir, '--skip-install', '--loop', 'none']);
    const qaDir = path.join(tmpDir, 'qa');
    fs.writeFileSync(
      path.join(qaDir, '.env'),
      `TEST_ENV=local\nTEST_BASE_URL=${demo.baseURL}\nTEST_ALLOWED_HOSTS=127.0.0.1,localhost\nREQUIRE_TEST_TARGET=1\n`,
      'utf8'
    );
    const knowledge = path.join(qaDir, 'knowledge');
    fs.mkdirSync(knowledge, { recursive: true });
    fs.writeFileSync(path.join(knowledge, 'code-map.json'), '{}\n', 'utf8');
    fs.rmSync(path.join(knowledge, 'SYSTEM_MAP.md'), { recursive: true, force: true });
    fs.mkdirSync(path.join(knowledge, 'SYSTEM_MAP.md'));

    const lines = [];
    const origLog = console.log;
    console.log = (/** @type {unknown[]} */ ...args) => lines.push(args.join(' '));
    let code;
    try {
      code = await runPerfCommand({
        target: tmpDir,
        baseUrl: demo.baseURL,
        mode: 'api',
        endpoint: '/api/courses',
        concurrency: 1,
        iterations: 2,
        enforceBudget: true,
        json: true,
        lang: 'en',
      });
    } finally {
      console.log = origLog;
    }
    assert.equal(code, 0);
    const result = JSON.parse(lines.join('\n'));
    assert.equal(result.ok, true);
    assert.equal(typeof result.data.codeMapSyncError, 'string');
    assert.match(result.nextRecommendedActions.join(' '), /code-map/);
    assert.equal(fs.existsSync(path.join(qaDir, 'reports', 'perf-report.json')), true);
    assert.equal(fs.existsSync(path.join(qaDir, 'reports', 'perf-summary.md')), true);
  } finally {
    await demo.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
