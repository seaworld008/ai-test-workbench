import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createBrowserPropertyMonitor } from '../../src/explore/browser-properties.mjs';
import { TOOL_REGISTRY } from '../../src/mcp/registry.mjs';
import { hasPlaywrightChromium } from '../fixtures/playwright-env.mjs';

const cli = fileURLToPath(new URL('../../tools/aitest.mjs', import.meta.url));
const modules = fileURLToPath(new URL('../../templates/playwright-qa/node_modules', import.meta.url));
const exec = promisify(execFile);

async function initWorkspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aitw-properties-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await exec(process.execPath, [cli, 'init', '--target', dir, '--name', 'property-fixture', '--skip-install', '--loop', 'none']);
  return dir;
}

async function explore(dir, ...args) {
  const cmd = [cli, 'explore', '--target', dir, '--json', ...args];
  let output;
  try {
    output = { ...(await exec(process.execPath, cmd)), code: 0 };
  } catch (error) {
    output = error;
  }
  const result = JSON.parse(output.stdout);
  assert.equal(result.exitCode, output.code);
  assert.equal(result.data.exitCode, result.exitCode);
  assert.equal(result.data.ok, result.ok);
  return result;
}

test('incomplete live coverage is inconclusive and a witnessed violation dominates later successes', () => {
  const monitor = createBrowserPropertyMonitor('live');
  assert.equal(monitor.finish(0).status, 'inconclusive');
  monitor.documentResponse('http://localhost/', 200);
  assert.equal(monitor.finish(0).status, 'inconclusive');
  monitor.navigationFailed();
  assert.equal(monitor.finish(1).status, 'inconclusive');
  monitor.documentResponse('http://localhost/missing?private=value', 404);
  monitor.documentResponse('http://localhost/again', 503);
  monitor.documentResponse('http://localhost/', 200);
  const result = monitor.finish(2);
  assert.equal(result.status, 'violated');
  assert.equal(result.failedNavigations, 1);
  assert.equal(result.checks[0].violations, 2);
  assert.deepEqual(result.checks[0].firstViolation, { event: 2, path: '/missing', httpStatus: 404 });
});

test('imported snapshots cannot satisfy a live property check, including through the MCP option', async (t) => {
  const dir = await initWorkspace(t);
  const input = path.join(dir, 'import.json');
  fs.writeFileSync(input, JSON.stringify({
    baseURL: 'http://127.0.0.1', pages: [{ route: '/' }],
    browserProperties: { source: 'live', status: 'satisfied' },
  }));
  const tool = TOOL_REGISTRY.find((entry) => entry.name === 'aitest_explore');
  assert.equal(tool.inputSchema.properties.checkProperties.type, 'boolean');
  assert.ok(tool.buildCliArgs({ checkProperties: true }, dir, 'en').includes('--check-properties'));
  const args = ['--import-topology', input, '--dry-run'];
  assert.equal((await explore(dir, ...args)).exitCode, 0);
  const result = await explore(dir, ...args, '--check-properties');
  assert.equal(result.exitCode, 2);
  assert.equal(result.outcome, 'blocked');
  assert.equal(result.data.browserProperties.status, 'inconclusive');
  assert.equal(result.data.browserProperties.source, 'import');
});

test('real Chromium distinguishes main documents, subframes, API errors and uncaught page errors', async (t) => {
  if (!hasPlaywrightChromium(modules)) return t.skip('Chromium is unavailable');
  const dir = await initWorkspace(t);
  fs.symlinkSync(modules, path.join(dir, 'qa', 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  const server = http.createServer((req, res) => {
    const route = new URL(req.url, 'http://localhost').pathname;
    res.setHeader('Content-Type', 'text/html');
    if (route === '/broken') {
      res.statusCode = 503;
      res.end('<main>Unavailable</main><script>setTimeout(() => { throw Error("private error detail") }, 0)</script>');
    } else if (route === '/clean') {
      res.end('<main>Healthy</main><iframe src="/child"></iframe><script>fetch("/api"); console.error("handled warning")</script>');
    } else {
      res.writeHead(404);
      res.end('Missing');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const args = ['--base-url', base, '--max-pages', '1', '--no-explore-portals'];
  const clean = await explore(dir, ...args, '--entry-path', '/clean', '--check-properties', '--dry-run');
  assert.equal(clean.exitCode, 0);
  assert.equal(clean.data.browserProperties.status, 'satisfied');
  assert.equal(clean.data.browserProperties.documentResponses, 1);
  const brokenArgs = [...args, '--entry-path', '/broken?token=private-value'];
  const advisory = await explore(dir, ...brokenArgs, '--dry-run');
  assert.equal(advisory.exitCode, 0);
  assert.equal(advisory.data.browserProperties.status, 'violated');
  const broken = await explore(dir, ...brokenArgs, '--check-properties');
  assert.equal(broken.exitCode, 1);
  assert.equal(broken.outcome, 'fail');
  const properties = broken.data.browserProperties;
  assert.deepEqual(properties.checks.map((p) => p.violations), [1, 1]);
  assert.deepEqual(properties.checks.map((p) => p.firstViolation.path), ['/broken', '/broken']);
  assert.equal(properties.checks[0].firstViolation.httpStatus, 503);
  assert.doesNotMatch(JSON.stringify(properties), /private/);
  const topology = JSON.parse(fs.readFileSync(broken.data.topologyPath, 'utf8'));
  assert.deepEqual(topology.browserProperties, properties);
  assert.match(fs.readFileSync(broken.data.defectsReportPath, 'utf8'), /noDocumentHttpErrors.*503/);
  const id = broken.data.snapshotId;
  const traceFile = broken.data.failureTracePath;
  const original = fs.readFileSync(traceFile, 'utf8');
  assert.doesNotMatch(original, /broken|token|private|localhost|127\.0\.0\.1/);
  assert.equal(broken.data.failureTraceInfo.complete, true);

  // Disable the target and verify replay works in a fresh CLI process.
  await new Promise((resolve) => server.close(resolve));
  const replay = await explore(dir, '--replay-trace', id);
  assert.equal(replay.exitCode, 0);
  assert.equal(replay.data.source, 'offline-replay');
  assert.deepEqual(replay.data.events.map((e) => e.kind), ['document', 'page-error']);
  const shrinkArgs = ['--replay-trace', id, '--minimize-property', 'noUncaughtPageErrors'];
  const preview = await explore(dir, ...shrinkArgs, '--dry-run');
  assert.equal(preview.data.outputPath, undefined);
  const small = await explore(dir, ...shrinkArgs);
  assert.equal(small.exitCode, 0);
  assert.equal(small.data.observedEvents, 2);
  assert.deepEqual(small.data.events, [replay.data.events[1]]);
  assert.equal(small.data.findings.noDocumentHttpErrors.count, 0);
  assert.equal(small.data.findings.noUncaughtPageErrors.firstEvent, properties.checks[1].firstViolation.event);
  assert.deepEqual((await explore(dir, '--replay-trace', small.data.traceId)).data.events, small.data.events);
  assert.equal(fs.readFileSync(traceFile, 'utf8'), original);
  const liveGate = await explore(dir, '--replay-trace', id, '--check-properties');
  assert.equal(liveGate.exitCode, 2);
});
