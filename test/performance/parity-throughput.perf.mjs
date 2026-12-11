import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import test from 'node:test';
import { runCli } from '../../src/cli.mjs';
import { runParityCore } from '../../src/parity.mjs';
import { createMixedParityCorpus, startDualTargetServer } from '../fixtures/parity-targets.mjs';

// A separate suffix keeps this SLA out of the concurrent coverage batch. Both
// npm test and test:parity-perf explicitly run it in five fresh, serial processes.
// No warmup, retry, load-based skip, or configurable budget is allowed here.
test('cold parity executes 100 mixed JSON/SSE samples at concurrency 8 in < 1000ms', async (t) => {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'aitest-parity-perf-'));
  t.after(() => fs.rmSync(target, { recursive: true, force: true }));
  const baseline = await startDualTargetServer('baseline');
  t.after(() => baseline.close());
  const candidate = await startDualTargetServer('baseline');
  t.after(() => candidate.close());

  assert.equal(await runCli(['init', '--name', 'parity-perf', '--target', target, '--skip-install', '--loop', 'none']), 0);
  const qaDir = path.join(target, 'qa');
  fs.writeFileSync(path.join(qaDir, '.env'),
    `TEST_ENV=local\nTEST_BASE_URL=${candidate.url}\nTEST_ALLOWED_HOSTS=127.0.0.1,localhost\n`, 'utf8');
  fs.mkdirSync(path.join(qaDir, 'corpus'), { recursive: true });
  fs.writeFileSync(path.join(qaDir, 'corpus', 'sanitized-requests.jsonl'),
    createMixedParityCorpus().map((sample) => JSON.stringify(sample)).join('\n') + '\n', 'utf8');

  const loopDelay = monitorEventLoopDelay({ resolution: 10 });
  loopDelay.enable();
  t.after(() => loopDelay.disable());
  // Arm only the diagnostic sampler. No HTTP or Parity request is prewarmed.
  await new Promise((resolve) => setImmediate(resolve));
  const cpuStart = process.cpuUsage();
  const usageStart = process.resourceUsage();
  const loopStart = performance.eventLoopUtilization();
  const callStart = performance.now();

  const result = await runParityCore({
    target,
    baselineUrl: baseline.url,
    candidateUrl: candidate.url,
    concurrency: 8,
  });

  const callWallMs = performance.now() - callStart;
  const cpu = process.cpuUsage(cpuStart);
  const usage = process.resourceUsage();
  const loop = performance.eventLoopUtilization(loopStart);
  loopDelay.disable();
  const round = (value) => Number(value.toFixed(2));
  // Record measurements before asserting, so a failing run retains its evidence.
  // CPU/loop measurements cover the runParityCore call; the SLA retains the
  // original executeParitySuite elapsedMs scope, excluding final report writes.
  t.diagnostic('[Parity Performance] ' + JSON.stringify({
    trial: process.env.AITEST_PARITY_PERF_TRIAL || 'standalone',
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cpuModel: os.cpus()[0]?.model || 'unknown',
    visibleCpus: os.cpus().length,
    availableParallelism: os.availableParallelism(),
    coverageEnabled: Boolean(process.env.NODE_V8_COVERAGE)
      || process.execArgv.includes('--experimental-test-coverage')
      || /(?:^|\s)--experimental-test-coverage(?:\s|$)/.test(process.env.NODE_OPTIONS || ''),
    sampleConcurrency: 8,
    expectedSamples: 100,
    elapsedMs: result.elapsedMs,
    callWallMs: round(callWallMs),
    callCpuMs: round((cpu.user + cpu.system) / 1000),
    eventLoopUtilization: round(loop.utilization),
    eventLoopDelayP95Ms: loopDelay.count ? round(loopDelay.percentile(95) / 1e6) : null,
    eventLoopDelayMaxMs: loopDelay.count ? round(loopDelay.max / 1e6) : null,
    involuntaryContextSwitches: usage.involuntaryContextSwitches - usageStart.involuntaryContextSwitches,
    baselineRequests: baseline.getRequestCounts(),
    candidateRequests: candidate.getRequestCounts(),
  }));

  assert.equal(result.ok, true, result.error || 'Parity must match all samples');
  assert.equal(result.totalSamples, 100);
  assert.equal(result.matchedSamples, 100);
  assert.equal(result.mismatchedSamples, 0);
  assert.equal(result.parityPct, 100);
  assert.deepEqual(baseline.getRequestCounts(), { total: 100, json: 80, sse: 20 });
  assert.deepEqual(candidate.getRequestCounts(), { total: 100, json: 80, sse: 20 });
  assert.ok(Number.isFinite(result.elapsedMs) && result.elapsedMs >= 0, 'Parity must report a valid duration');
  assert.ok(result.elapsedMs < 1000,
    `Expected 100 mixed JSON+SSE parity samples < 1000ms, took ${result.elapsedMs}ms`);
  t.diagnostic('[Parity SLA PASS] samples=100 concurrency=8 budgetMs=1000');
});
